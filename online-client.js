// Verbindung für Online-Partien: WebRTC-Datenkanäle über PeerJS.
// Das Gerät, das den Raum erstellt, ist der Host. Es hält den Spielstand,
// prüft jeden Zug (room-host.js) und schickt jeder Person nur ihre eigene Ansicht.
import { getCard } from "./game.js";
import { iceServers, peerServer } from "./online-config.js";
import { applyAction, createRoom, joinRoom, leaveRoom, viewFor } from "./room-host.js";

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const PEER_PREFIX = "fraktionen-";
const HOSTED_KEY = "fraktionen-hosted-rooms-v1";
const SEATS_KEY = "fraktionen-seats-v1";
const PING_MS = 4000;
const LOST_MS = 14000;
const CONNECT_TIMEOUT_MS = 15000;
const RETRY_MS = 2500;
const PHASES = ["bidding", "playing", "swap", "trickResult", "roundEnd", "gameEnd"];

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

export async function connectToRoom({ name, code, resume = false }) {
  await loadPeerJs();
  if (!code) return hostRoom(await openNewRoom(name));
  if (!/^[A-HJ-NP-Z2-9]{8}$/.test(code)) {
    throw new Error("Der Zugangscode muss aus 8 gültigen Zeichen bestehen.");
  }
  const hosted = readStore(HOSTED_KEY)[code];
  if (hosted) {
    const release = await holdLock(`fraktionen-host-${code}`);
    if (release) {
      try {
        return hostRoom({ room: hosted, peer: await reopenHostPeer(code), release });
      } catch (error) {
        release();
        throw error;
      }
    }
  }
  return joinAsGuest({ name, code, resume });
}

// ---------- Host ----------

async function openNewRoom(name) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = randomCode();
    const room = createRoom({ code, name, playerKey: randomKey() });
    try {
      const peer = await openPeer(PEER_PREFIX + code);
      return { room, peer, release: await holdLock(`fraktionen-host-${code}`) };
    } catch (error) {
      if (error.type !== "unavailable-id") throw error;
    }
  }
  throw new Error("Es konnte kein freier Zugangscode erstellt werden. Bitte versuche es erneut.");
}

// Nach einem Neuladen kann der Vermittlungsserver die alte Kennung noch kurz belegt halten.
async function reopenHostPeer(code) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await openPeer(PEER_PREFIX + code);
    } catch (error) {
      if (error.type !== "unavailable-id" || attempt >= 10) throw error;
      await wait(RETRY_MS);
    }
  }
}

function hostRoom({ room, peer, release }) {
  const connections = new Map(); // playerKey -> Verbindung
  let listener = null;
  let closed = false;

  const isConnected = (key) => key === room.ownerKey || connections.has(key);
  const handle = {
    code: room.code,
    playerIndex: 0,
    owner: true,
    watch(onUpdate) {
      listener = onUpdate;
      publish();
      return () => { listener = null; };
    },
    start: async () => perform(room.ownerKey, "start"),
    act: async (action, payload) => perform(room.ownerKey, action, payload),
    leave() {
      if (closed) return;
      closed = true;
      for (const conn of connections.values()) {
        send(conn, { type: "closed", message: "Der Raum wurde von der erstellenden Person geschlossen." });
      }
      updateStore(HOSTED_KEY, (rooms) => { delete rooms[room.code]; });
      release?.();
      // Kurz warten, damit die Abschiedsnachricht noch ankommt.
      setTimeout(() => peer.destroy(), 500);
    },
  };

  function save() {
    updateStore(HOSTED_KEY, (rooms) => {
      for (const [code, entry] of Object.entries(rooms)) {
        if (!(entry?.expiresAt > Date.now())) delete rooms[code];
      }
      rooms[room.code] = room;
    });
  }

  function publish() {
    if (closed) return;
    listener?.(readView(viewFor(room, room.ownerKey, isConnected)));
    for (const [key, conn] of connections) {
      send(conn, { type: "view", view: viewFor(room, key, isConnected) });
    }
  }

  function perform(playerKey, action, payload) {
    applyAction(room, playerKey, action, payload);
    save();
    publish();
  }

  function accept(conn) {
    let playerKey = null;
    const drop = () => {
      stopWatchdog();
      if (playerKey && connections.get(playerKey) === conn) {
        connections.delete(playerKey);
        publish();
      }
      conn.close();
    };
    const stopWatchdog = watchConnection(conn, drop);
    conn.on("close", drop);
    conn.on("error", drop);
    conn.on("data", (message) => {
      if (closed || !message || typeof message !== "object") return;
      if (message.type === "hello" && !playerKey) {
        try {
          joinRoom(room, message);
        } catch (error) {
          send(conn, { type: "rejected", message: error.message });
          setTimeout(drop, 500);
          return;
        }
        playerKey = message.playerKey;
        const previous = connections.get(playerKey);
        connections.set(playerKey, conn);
        if (previous) {
          send(previous, { type: "closed", message: "Du bist in einem anderen Fenster beigetreten." });
          setTimeout(() => previous.close(), 500);
        }
        save();
        send(conn, { type: "welcome" });
        publish();
      } else if (message.type === "request" && playerKey && connections.get(playerKey) === conn) {
        let error;
        try {
          perform(playerKey, message.action, message.payload ?? {});
        } catch (reason) {
          error = reason.message || "Dieser Spielzug ist nicht erlaubt.";
        }
        send(conn, { type: "response", id: message.id, error });
      } else if (message.type === "leave" && playerKey) {
        leaveRoom(room, playerKey);
        save();
        drop();
      }
    });
  }

  peer.on("connection", accept);
  // Bestehende Verbindungen laufen ohne Vermittlungsserver weiter, neue brauchen ihn.
  peer.on("disconnected", async () => {
    while (!closed && !peer.destroyed && peer.disconnected) {
      await wait(RETRY_MS);
      if (!closed && !peer.destroyed && peer.disconnected) peer.reconnect();
      await wait(RETRY_MS);
    }
  });
  save();
  return handle;
}

// ---------- Gast ----------

async function joinAsGuest({ name, code, resume }) {
  const seat = await takeSeat({ name, code, resume });
  const pending = new Map();
  let session = null;
  let closed = false;
  let lastView = null;
  let onUpdate = null;
  let onError = null;
  let requestId = 0;

  const handle = {
    code,
    playerIndex: -1,
    owner: false,
    watch(update, error) {
      onUpdate = update;
      onError = error;
      if (lastView) onUpdate(lastView);
      return () => { onUpdate = null; onError = null; };
    },
    start: () => handle.act("start"),
    act(action, payload = {}) {
      if (!session) return Promise.reject(new Error("Die Verbindung zum Host ist unterbrochen."));
      return new Promise((resolve, reject) => {
        requestId += 1;
        pending.set(requestId, { resolve, reject });
        send(session.conn, { type: "request", id: requestId, action, payload });
      });
    },
    leave() {
      if (closed) return;
      closed = true;
      const last = session;
      if (last) send(last.conn, { type: "leave" });
      seat.release?.();
      setTimeout(() => last?.peer.destroy(), 500);
    },
  };

  function finish(message) {
    if (closed) return;
    closed = true;
    seat.release?.();
    session?.peer.destroy();
    const error = new Error(message);
    error.final = true;
    onError?.(error);
  }

  function onMessage(message) {
    if (closed || !message || typeof message !== "object") return;
    if (message.type === "view") {
      lastView = readView(message.view);
      handle.playerIndex = lastView.playerIndex;
      handle.owner = lastView.owner;
      onUpdate?.(lastView);
    } else if (message.type === "response") {
      const request = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) request?.reject(new Error(String(message.error)));
      else request?.resolve();
    } else if (message.type === "closed") {
      finish(String(message.message));
    }
  }

  function rejectPending() {
    for (const request of pending.values()) request.reject(new Error("Die Verbindung zum Host wurde unterbrochen."));
    pending.clear();
  }

  async function onLost() {
    session = null;
    rejectPending();
    if (closed) return;
    onError?.(new Error("Verbindung zum Host verloren. Es wird neu verbunden …"));
    while (!closed && !session) {
      try {
        const next = await openGuestSession({ code, name, playerKey: seat.key, onMessage, onLost });
        if (closed) next.peer.destroy();
        else session = next;
      } catch (error) {
        if (error.rejected) finish(error.message);
        else await wait(RETRY_MS);
      }
    }
  }

  for (let attempt = 0; ; attempt += 1) {
    try {
      session = await openGuestSession({ code, name, playerKey: seat.key, onMessage, onLost });
      break;
    } catch (error) {
      if (error.rejected || attempt >= 2) {
        seat.release?.();
        throw error;
      }
      await wait(RETRY_MS);
    }
  }
  rememberSeat({ code, name, key: seat.key });
  return handle;
}

async function openGuestSession({ code, name, playerKey, onMessage, onLost }) {
  const peer = await openPeer();
  return new Promise((resolve, reject) => {
    let welcomed = false;
    let done = false;
    const end = (error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      stopWatchdog();
      peer.destroy();
      if (welcomed) onLost();
      else reject(error);
    };
    const unreachable = () => new Error("Dieser Raum ist nicht erreichbar. Prüfe den Code und ob das Spiel beim Host geöffnet ist.");
    const timer = setTimeout(() => end(unreachable()), CONNECT_TIMEOUT_MS);
    const conn = peer.connect(PEER_PREFIX + code, { serialization: "json", reliable: true });
    const stopWatchdog = watchConnection(conn, () => { if (welcomed) end(); });
    peer.on("error", (error) => {
      // Nach dem Aufbau wird der Vermittlungsserver nicht mehr gebraucht.
      if (!welcomed) end(error.type === "peer-unavailable" ? unreachable() : friendlyPeerError(error));
    });
    conn.on("open", () => send(conn, { type: "hello", name, playerKey }));
    conn.on("close", () => end(unreachable()));
    conn.on("error", () => end(unreachable()));
    conn.on("data", (message) => {
      if (done) return;
      if (message?.type === "welcome" && !welcomed) {
        welcomed = true;
        clearTimeout(timer);
        resolve({ peer, conn });
      } else if (message?.type === "rejected" && !welcomed) {
        const error = new Error(String(message.message));
        error.rejected = true;
        end(error);
      } else if (welcomed) {
        onMessage(message);
      }
    });
  });
}

// ---------- Verbindung ----------

let peerJs;
function loadPeerJs() {
  peerJs ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = new URL("./vendor/peerjs.min.js", import.meta.url).href;
    script.onload = resolve;
    script.onerror = () => {
      peerJs = null;
      script.remove();
      reject(new Error("Die Online-Funktion konnte nicht geladen werden."));
    };
    document.head.append(script);
  });
  return peerJs;
}

function peerOptions() {
  const options = { debug: 0 };
  // Für Tests am eigenen Rechner: npx peerjs --port 9000, dann die Seite mit ?local=1 öffnen.
  const local = ["localhost", "127.0.0.1"].includes(location.hostname)
    && new URLSearchParams(location.search).get("local") === "1";
  if (local) Object.assign(options, { host: "127.0.0.1", port: 9000, path: "/", secure: false, config: { iceServers: [] } });
  else {
    if (peerServer) Object.assign(options, peerServer);
    if (iceServers) options.config = { iceServers };
  }
  return options;
}

// Für andere Module, die dieselbe Bibliothek und dieselben Server nutzen.
export async function createPeer(id) {
  await loadPeerJs();
  return openPeer(id);
}

function openPeer(id) {
  return new Promise((resolve, reject) => {
    const peer = id ? new window.Peer(id, peerOptions()) : new window.Peer(peerOptions());
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      peer.destroy();
      reject(friendlyPeerError(error));
    };
    const timer = setTimeout(() => fail({ type: "network" }), CONNECT_TIMEOUT_MS);
    peer.on("open", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(peer);
    });
    peer.on("error", fail);
  });
}

function friendlyPeerError(error) {
  const messages = {
    "browser-incompatible": "Dieser Browser unterstützt keine Online-Partien.",
    "unavailable-id": "Dieser Raum ist noch in einem anderen Fenster geöffnet.",
  };
  const result = new Error(messages[error.type] ?? "Der Vermittlungsserver ist nicht erreichbar. Prüfe deine Internetverbindung.");
  result.type = error.type;
  return result;
}

function send(conn, message) {
  if (conn.open) conn.send(message);
}

// Ein geschlossener Tab meldet sich nicht immer ab. Deshalb wird regelmäßig ein Lebenszeichen geschickt.
function watchConnection(conn, onSilent) {
  let lastSeen = Date.now();
  conn.on("data", () => { lastSeen = Date.now(); });
  const timer = setInterval(() => {
    if (Date.now() - lastSeen > LOST_MS) onSilent();
    else send(conn, { type: "ping" });
  }, PING_MS);
  return () => clearInterval(timer);
}

// ---------- Plätze und Speicher auf diesem Gerät ----------

// Ein Platz gehört zu einem geheimen Schlüssel. Die Sperre verhindert, dass zwei
// Tabs desselben Browsers sich denselben Platz gegenseitig wegnehmen.
async function takeSeat({ name, code, resume }) {
  const lower = name.toLocaleLowerCase("de");
  const seats = (readStore(SEATS_KEY)[code]?.seats ?? [])
    .filter((seat) => seat.name.toLocaleLowerCase("de") === lower);
  for (const seat of seats) {
    const release = await holdLock(`fraktionen-seat-${seat.key}`);
    if (release) return { key: seat.key, release };
  }
  if (resume) {
    const error = new Error("Dieser Platz ist schon in einem anderen Fenster geöffnet.");
    error.seatInUse = true;
    throw error;
  }
  const key = randomKey();
  return { key, release: await holdLock(`fraktionen-seat-${key}`) };
}

function rememberSeat({ code, name, key }) {
  updateStore(SEATS_KEY, (rooms) => {
    const now = Date.now();
    for (const [other, entry] of Object.entries(rooms)) {
      if (!(entry?.expiresAt > now)) delete rooms[other];
    }
    const seats = (rooms[code]?.seats ?? []).filter((seat) => seat.key !== key);
    rooms[code] = { expiresAt: now + 72 * 60 * 60 * 1000, seats: [...seats, { name, key }] };
  });
}

// Liefert eine Funktion zum Freigeben oder null, wenn ein anderer Tab die Sperre hält.
function holdLock(name) {
  if (!navigator.locks) return Promise.resolve(() => {});
  return new Promise((resolve) => {
    navigator.locks.request(name, { ifAvailable: true }, (lock) => {
      if (!lock) {
        resolve(null);
        return undefined;
      }
      return new Promise((release) => { resolve(release); });
    });
  });
}

function readStore(key) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? {};
  } catch {
    return {};
  }
}

function updateStore(key, change) {
  const data = readStore(key);
  change(data);
  localStorage.setItem(key, JSON.stringify(data));
}

function randomCode() {
  // 256 ist durch 32 teilbar, die Zeichen sind also gleich wahrscheinlich.
  return [...crypto.getRandomValues(new Uint8Array(8))].map((byte) => CODE_ALPHABET[byte % 32]).join("");
}

function randomKey() {
  return [...crypto.getRandomValues(new Uint8Array(24))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

// ---------- Ansicht prüfen ----------

// Der Host ist ein fremdes Gerät. Seine Daten landen im DOM, deshalb wird hier
// alles auf erwartete Typen gebracht und Karten kommen nur aus der eigenen Definition.
function readView(raw) {
  const int = (value) => (Number.isFinite(value) ? Math.trunc(value) : 0);
  const optionalInt = (value) => (value === null || value === undefined ? null : int(value));
  const text = (value) => String(value ?? "").slice(0, 200);
  const list = (value) => (Array.isArray(value) ? value : []);
  const base = {
    code: text(raw.code),
    playerIndex: int(raw.playerIndex),
    owner: raw.owner === true,
  };
  if (raw.status !== "playing") {
    return {
      ...base,
      status: "waiting",
      players: list(raw.players).map((player) => ({
        id: int(player.id),
        name: text(player.name),
        owner: player.owner === true,
        connected: player.connected === true,
      })),
    };
  }
  const game = raw.game;
  return {
    ...base,
    status: "playing",
    game: {
      round: int(game.round),
      phase: PHASES.includes(game.phase) ? game.phase : "playing",
      starter: int(game.starter),
      turn: int(game.turn),
      bidIndex: int(game.bidIndex),
      trump: text(game.trump),
      nextLeader: int(game.nextLeader),
      message: text(game.message),
      activeSwap: game.activeSwap ? { playerIndex: int(game.activeSwap.playerIndex) } : null,
      trick: list(game.trick)
        .map((play) => ({ card: getCard(play.cardId), playerIndex: int(play.playerIndex) }))
        .filter((play) => play.card),
      history: list(game.history).map((entry) => ({
        round: int(entry.round),
        players: list(entry.players).map((player) => ({
          name: text(player.name),
          bid: int(player.bid),
          tricks: int(player.tricks),
          points: int(player.points),
          score: int(player.score),
        })),
      })),
      players: list(game.players).map((player) => ({
        id: int(player.id),
        name: text(player.name),
        score: int(player.score),
        tricks: int(player.tricks),
        bid: optionalInt(player.bid),
        cardsLeft: int(player.cardsLeft),
        hand: list(player.hand).map((id) => getCard(id)).filter(Boolean),
        connected: player.connected === true,
      })),
    },
  };
}
