// Raumlogik des Hosts, bewusst ohne Netzwerk und ohne Browser-Funktionen.
// Jede Person wird nur über ihren geheimen playerKey einem Platz zugeordnet.
// Der playerKey darf nie in einer Ansicht für andere stehen.
import {
  continueAfterRound,
  continueAfterTrick,
  createGame,
  playCard,
  submitBid,
  swapCards,
} from "./game.js";

export const ROOM_LIFETIME_MS = 72 * 60 * 60 * 1000;
const MIN_PLAYERS = 3;
const MAX_PLAYERS = 6;

export function readName(value) {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name || name.length > 18) throw new Error("Der Name muss 1 bis 18 Zeichen lang sein.");
  return name;
}

export function createRoom({ code, name, playerKey }) {
  return {
    code,
    ownerKey: playerKey,
    expiresAt: Date.now() + ROOM_LIFETIME_MS,
    players: [{ key: playerKey, name: readName(name) }],
    game: null,
  };
}

export function findPlayer(room, playerKey) {
  return room.players.findIndex((player) => player.key === playerKey);
}

export function joinRoom(room, { name, playerKey }) {
  if (typeof playerKey !== "string" || playerKey.length < 16 || playerKey.length > 200) {
    throw new Error("Ungültige Anmeldung.");
  }
  if (room.expiresAt < Date.now()) throw new Error("Dieser Spielraum ist abgelaufen.");
  const known = findPlayer(room, playerKey);
  if (known >= 0) return known;
  if (room.game) throw new Error("Diese Partie läuft bereits. Nur wer schon mitspielt, kann wieder beitreten.");
  if (room.players.length >= MAX_PLAYERS) throw new Error("Dieser Spielraum ist voll.");
  const newName = readName(name);
  const lower = newName.toLocaleLowerCase("de");
  if (room.players.some((player) => player.name.toLocaleLowerCase("de") === lower)) {
    throw new Error(`Der Name „${newName}“ ist in diesem Raum schon vergeben.`);
  }
  room.players.push({ key: playerKey, name: newName });
  return room.players.length - 1;
}

// Vor dem Start wird der Platz frei. In einer laufenden Partie bleibt er für die Rückkehr erhalten.
export function leaveRoom(room, playerKey) {
  if (room.game || playerKey === room.ownerKey) return;
  room.players = room.players.filter((player) => player.key !== playerKey);
}

export function applyAction(room, playerKey, action, payload = {}) {
  const playerIndex = findPlayer(room, playerKey);
  if (playerIndex < 0) throw new Error("Du gehörst nicht zu diesem Spielraum.");
  const isOwner = playerKey === room.ownerKey;

  if (action === "start") {
    if (!isOwner) throw new Error("Nur die Person, die den Raum erstellt hat, kann das Spiel starten.");
    if (room.game) throw new Error("Das Spiel wurde bereits gestartet.");
    if (room.players.length < MIN_PLAYERS) throw new Error("Zum Starten werden mindestens 3 Personen benötigt.");
    room.game = createGame(room.players.map((player) => player.name));
    return;
  }

  if (!room.game) throw new Error("Diese Partie ist noch nicht gestartet.");
  // Auf einer Kopie arbeiten, damit ein abgelehnter Zug nichts halb verändert.
  const state = structuredClone(room.game);
  if (action === "bid") {
    if (state.bidIndex !== playerIndex) throw new Error("Du bist gerade nicht mit deiner Vorhersage an der Reihe.");
    room.game = submitBid(state, payload.bid);
  } else if (action === "play") {
    room.game = playCard(state, playerIndex, payload.cardId);
  } else if (action === "swap") {
    if (!Number.isInteger(payload.trickIndex)) throw new Error("Bitte wähle eine Karte aus dem Stich.");
    room.game = swapCards(state, playerIndex, payload.trickIndex, payload.handCardId);
  } else if (action === "continue") {
    if (state.nextLeader !== playerIndex) throw new Error("Nur die Person, die den nächsten Stich beginnt, kann fortfahren.");
    room.game = continueAfterTrick(state);
  } else if (action === "next-round") {
    if (!isOwner) throw new Error("Nur die erstellende Person kann die nächste Runde starten.");
    room.game = continueAfterRound(state);
  } else {
    throw new Error("Diese Spielaktion ist unbekannt.");
  }
}

// Alles, was eine bestimmte Person sehen darf. Fremde Handkarten, verdeckte
// Vorhersagen und die playerKeys verlassen das Host-Gerät nicht.
export function viewFor(room, playerKey, isConnected = () => true) {
  const playerIndex = findPlayer(room, playerKey);
  const base = { code: room.code, playerIndex, owner: playerKey === room.ownerKey };
  if (!room.game) {
    return {
      ...base,
      status: "waiting",
      players: room.players.map((player, id) => ({
        id,
        name: player.name,
        owner: player.key === room.ownerKey,
        connected: isConnected(player.key),
      })),
    };
  }
  const state = room.game;
  const bidding = state.phase === "bidding";
  return {
    ...base,
    status: "playing",
    game: {
      round: state.round,
      phase: state.phase,
      starter: state.starter,
      turn: state.turn,
      bidIndex: state.bidIndex,
      trump: state.trump,
      nextLeader: state.nextLeader,
      message: state.message,
      history: state.history,
      activeSwap: state.phase === "swap" ? { playerIndex: state.activeSwap.playerIndex } : null,
      trick: state.trick.map((play) => ({ cardId: play.card.id, playerIndex: play.playerIndex })),
      players: state.players.map((player, index) => ({
        id: index,
        name: player.name,
        score: player.score,
        tricks: player.tricks,
        bid: bidding && index !== playerIndex ? null : player.bid,
        cardsLeft: player.hand.length,
        hand: index === playerIndex ? player.hand.map((card) => card.id) : [],
        connected: isConnected(room.players[index].key),
      })),
    },
  };
}
