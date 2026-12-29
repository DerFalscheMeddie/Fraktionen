import {
  FACTIONS,
  continueAfterRound,
  continueAfterTrick,
  createGame,
  factionName,
  playCard,
  playableCardIds,
  submitBid,
  swapCards,
} from "./game.js";

const STORAGE_KEY = "fraktionen-game-v1";
const ONLINE_STORAGE_KEY = "fraktionen-online-session-v1";
const $ = (selector) => document.querySelector(selector);
const setupScreen = $("#setup-screen");
const gameScreen = $("#game-screen");
const privacyOverlay = $("#privacy-overlay");
const actionArea = $("#action-area");
const toast = $("#toast");
let game = loadGame();
let toastTimer;
let awaitingPrivacy = false;
let selectedSwapCard = null;
let selectedSwapTrickIndex = null;
let isOnline = false;
let onlineRoom = null;
let stopWatchingRoom = null;
let lobbyPlayerCount = 0;

renderPlayerInputs(["Mira", "Jonas", "Alex"]);
$("#add-player").addEventListener("click", addPlayerInput);
$("#setup-form").addEventListener("submit", startNewGame);
$("#new-game").addEventListener("click", confirmNewGame);
$("#privacy-continue").addEventListener("click", dismissPrivacy);
$("#open-online").addEventListener("click", () => $("#online-panel").classList.toggle("hidden"));
$("#create-room").addEventListener("click", () => startOnlineConnection(""));
$("#join-room-form").addEventListener("submit", (event) => {
  event.preventDefault();
  startOnlineConnection($("#room-code-input").value);
});
$("#start-online-game").addEventListener("click", startOnlineGame);
$("#leave-lobby").addEventListener("click", leaveOnlineRoom);
$("#copy-invite").addEventListener("click", copyInvite);
$("#room-code-input").addEventListener("input", (event) => {
  event.target.value = event.target.value.toUpperCase().replace(/[^A-HJ-NP-Z2-9]/g, "").slice(0, 8);
});
const inviteCodeFromUrl = new URLSearchParams(location.search).get("room");
if (inviteCodeFromUrl) {
  $("#online-panel").classList.remove("hidden");
  $("#room-code-input").value = inviteCodeFromUrl.toUpperCase().replace(/[^A-HJ-NP-Z2-9]/g, "").slice(0, 8);
}

if (game) showGame();
restoreOnlineSession();

function renderPlayerInputs(names) {
  const host = $("#player-inputs");
  host.replaceChildren();
  names.forEach((name, index) => {
    const row = document.createElement("label");
    row.className = "player-input-row";
    row.innerHTML = `<span class="player-number">${String(index + 1).padStart(2, "0")}</span>
      <input name="player" maxlength="18" autocomplete="off" required aria-label="Name Person ${index + 1}">
      <button class="remove-player" type="button" aria-label="Person ${index + 1} entfernen" ${names.length <= 3 ? "disabled" : ""}>×</button>`;
    row.querySelector("input").value = name;
    row.querySelector(".remove-player").addEventListener("click", () => {
      if (host.children.length > 3) {
        const values = [...host.querySelectorAll("input")].map((input) => input.value);
        values.splice(index, 1);
        renderPlayerInputs(values);
      }
    });
    host.append(row);
  });
  $("#player-count").textContent = String(names.length);
  $("#add-player").disabled = names.length >= 6;
  $("#add-player").classList.toggle("disabled", names.length >= 6);
  $("#player-count").parentElement.classList.toggle("at-limit", names.length === 6);
}

function addPlayerInput() {
  const values = [...$("#player-inputs").querySelectorAll("input")].map((input) => input.value);
  if (values.length < 6) {
    values.push("");
    renderPlayerInputs(values);
    $("#player-inputs input:last-of-type").focus();
  }
}

function startNewGame(event) {
  event.preventDefault();
  try {
    const names = [...$("#player-inputs").querySelectorAll("input")].map((input) => input.value.trim());
    game = createGame(names);
    saveGame();
    showGame();
  } catch (error) {
    showToast(error.message);
  }
}

function confirmNewGame() {
  if (window.confirm("Möchtest du wirklich ein neues Spiel starten? Der aktuelle Spielstand geht verloren.")) {
    if (isOnline) {
      leaveOnlineRoom();
      return;
    }
    localStorage.removeItem(STORAGE_KEY);
    game = null;
    selectedSwapCard = null;
    gameScreen.classList.add("hidden");
    setupScreen.classList.remove("hidden");
    privacyOverlay.classList.add("hidden");
    renderPlayerInputs(["", "", ""]);
  }
}

function loadGame() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    localStorage.removeItem(STORAGE_KEY);
    return null;
  }
}

function saveGame() {
  if (isOnline) return;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(game));
}

function showGame() {
  setupScreen.classList.add("hidden");
  gameScreen.classList.remove("hidden");
  render();
  if (isOnline) return;
  const activePlayer = game.phase === "bidding"
    ? game.players[game.bidIndex]
    : game.phase === "swap"
      ? game.players[game.activeSwap.playerIndex]
      : game.phase === "playing"
        ? game.players[game.turn]
        : null;
  if (activePlayer) showPrivacy(activePlayer.name);
}

function render() {
  if (!game) return;
  $("#round-indicator").innerHTML = `RUNDE <b>${game.round}</b><span>/ 10</span>`;
  $("#phase-label").textContent = phaseName(game.phase);
  renderScores();
  renderTrump();
  renderSeats();
  renderTrick();
  renderHand();
  renderAction();
  saveGame();
}

async function startOnlineConnection(code, savedName = null) {
  const name = savedName ?? $("#online-name").value.trim();
  if (!name) {
    showOnlineError("Gib zuerst deinen Namen ein.");
    $("#online-name").focus();
    return;
  }
  setOnlineBusy(true);
  showOnlineError("");
  try {
    const module = await import("./online-client.js");
    onlineRoom = await module.connectToRoom({ name, code: code.trim().toUpperCase(), resume: savedName !== null });
    isOnline = true;
    const session = JSON.stringify({ code: onlineRoom.code, name });
    sessionStorage.setItem(ONLINE_STORAGE_KEY, session);
    localStorage.setItem(ONLINE_STORAGE_KEY, session);
    enterOnlineLobby();
    stopWatchingRoom = onlineRoom.watch(updateOnlineView, (error) => {
      if (error.final) {
        leaveOnlineRoom();
        showOnlineError(friendlyOnlineError(error));
      } else {
        showToast(friendlyOnlineError(error));
      }
    });
    const newUrl = new URL(location.href);
    newUrl.searchParams.set("room", onlineRoom.code);
    history.replaceState(null, "", newUrl);
  } catch (error) {
    if (error.seatInUse) return;
    $("#online-panel").classList.remove("hidden");
    showOnlineError(friendlyOnlineError(error));
  } finally {
    setOnlineBusy(false);
  }
}

async function restoreOnlineSession() {
  try {
    // Der eigene Tab geht vor, damit mehrere Tabs im selben Browser getrennte Plätze behalten.
    const saved = JSON.parse(sessionStorage.getItem(ONLINE_STORAGE_KEY) || localStorage.getItem(ONLINE_STORAGE_KEY) || "null");
    if (!saved?.code || !saved?.name) return;
    if (inviteCodeFromUrl && inviteCodeFromUrl.toUpperCase() !== saved.code) return;
    $("#online-name").value = saved.name;
    await startOnlineConnection(saved.code, saved.name);
  } catch {
    localStorage.removeItem(ONLINE_STORAGE_KEY);
  }
}

function enterOnlineLobby() {
  setupScreen.classList.remove("hidden");
  setupScreen.classList.add("online-mode");
  $("#online-lobby").classList.remove("hidden");
  $("#invite-code").textContent = onlineRoom.code;
  renderLobbyPlayers([]);
}

function updateOnlineView(view) {
  if (view.status === "waiting") {
    setupScreen.classList.remove("hidden");
    gameScreen.classList.add("hidden");
    $("#online-lobby").classList.remove("hidden");
    $("#invite-code").textContent = view.code;
    lobbyPlayerCount = view.players.length;
    renderLobbyPlayers(view.players);
    const isOwner = onlineRoom?.owner;
    $("#start-online-game").classList.toggle("hidden", !isOwner);
    $("#start-online-game").disabled = !isOwner || view.players.length < 3;
    $("#lobby-message").textContent = view.players.length < 3
      ? `Noch ${3 - view.players.length} ${3 - view.players.length === 1 ? "Person" : "Personen"} bis zum Spielstart.`
      : isOwner
        ? "Alle bereit? Du kannst das Spiel starten."
        : "Warte, bis die erstellende Person das Spiel startet.";
    return;
  }
  isOnline = true;
  // Eine Auswahl nur verwerfen, wenn der Tausch vorbei ist, nicht bei jeder Aktualisierung.
  if (view.game.phase !== "swap" || view.game.activeSwap?.playerIndex !== game?.activeSwap?.playerIndex) {
    selectedSwapCard = null;
    selectedSwapTrickIndex = null;
  }
  game = view.game;
  setupScreen.classList.add("hidden");
  gameScreen.classList.remove("hidden");
  render();
}

function renderLobbyPlayers(players) {
  const host = $("#lobby-players");
  host.replaceChildren();
  players.forEach((player, index) => {
    const row = document.createElement("div");
    row.className = "lobby-player";
    row.innerHTML = `<span>${String(index + 1).padStart(2, "0")}</span><b>${escapeHtml(player.name)}</b>${player.owner ? "<small>ERSTELLT</small>" : ""}`;
    host.append(row);
  });
}

async function startOnlineGame() {
  if (!onlineRoom) return;
  setOnlineBusy(true);
  showOnlineError("");
  try {
    await onlineRoom.start();
  } catch (error) {
    showOnlineError(friendlyOnlineError(error));
  } finally {
    setOnlineBusy(false);
  }
}

function leaveOnlineRoom() {
  if (stopWatchingRoom) stopWatchingRoom();
  stopWatchingRoom = null;
  onlineRoom?.leave();
  onlineRoom = null;
  lobbyPlayerCount = 0;
  isOnline = false;
  game = null;
  selectedSwapCard = null;
  selectedSwapTrickIndex = null;
  sessionStorage.removeItem(ONLINE_STORAGE_KEY);
  localStorage.removeItem(ONLINE_STORAGE_KEY);
  const url = new URL(location.href);
  url.searchParams.delete("room");
  history.replaceState(null, "", url);
  gameScreen.classList.add("hidden");
  setupScreen.classList.remove("hidden");
  setupScreen.classList.remove("online-mode");
  $("#online-lobby").classList.add("hidden");
  $("#online-panel").classList.remove("hidden");
  showOnlineError("");
}

async function copyInvite() {
  const inviteUrl = new URL(location.href);
  inviteUrl.searchParams.set("room", onlineRoom?.code ?? "");
  try {
    await navigator.clipboard.writeText(`${onlineRoom.code} · ${inviteUrl.toString()}`);
    $("#copy-invite").querySelector("small").textContent = "CODE & LINK KOPIERT";
  } catch {
    showOnlineError("Kopieren nicht möglich. Teile den angezeigten Zugangscode manuell.");
  }
}

function setOnlineBusy(busy) {
  $("#create-room").disabled = busy;
  $("#start-online-game").disabled = busy || lobbyPlayerCount < 3;
  $("#join-room-form button").disabled = busy;
}

function showOnlineError(message) {
  const element = $("#online-error");
  element.textContent = message;
  element.classList.toggle("hidden", !message);
}

function friendlyOnlineError(error) {
  return String(error?.message ?? error);
}

function phaseName(phase) {
  return ({
    bidding: "Vorhersage",
    playing: "Im Spiel",
    swap: "Kartentausch",
    trickResult: "Stich beendet",
    roundEnd: "Runde beendet",
    gameEnd: "Spiel beendet",
  })[phase] ?? "";
}

function renderScores() {
  const list = $("#score-list");
  list.replaceChildren();
  game.players
    .map((player, index) => ({ player, index }))
    .sort((a, b) => b.player.score - a.player.score)
    .forEach(({ player, index }, rank) => {
      const row = document.createElement("div");
      row.className = `score-row ${game.turn === index && game.phase === "playing" ? "is-turn" : ""}`;
      const score = document.createElement("span");
      score.className = "score-rank";
      score.textContent = String(rank + 1).padStart(2, "0");
      const name = document.createElement("span");
      name.className = "score-name";
      name.textContent = player.name;
      const value = document.createElement("strong");
      value.className = "score-value";
      value.textContent = String(player.score);
      row.append(score, name, value);
      list.append(row);
    });

  const latest = game.history[game.history.length - 1];
  const history = $("#round-history");
  history.replaceChildren();
  if (latest) {
    const heading = document.createElement("div");
    heading.className = "history-heading";
    heading.innerHTML = `<span>RUNDE ${latest.round}</span><span>ANS. / ST. / P</span>`;
    history.append(heading);
    for (const player of latest.players) {
      const row = document.createElement("div");
      row.className = "history-row";
      row.innerHTML = `<span>${escapeHtml(player.name)}</span><b>${player.bid} / ${player.tricks} / ${formatPoints(player.points)}</b>`;
      history.append(row);
    }
  }
}

function renderTrump() {
  const faction = FACTIONS.find((entry) => entry.id === game.trump);
  $("#trump-display").innerHTML = `<span class="trump-icon ${faction.color}">${faction.symbol}</span>
    <span><small>TRUMPFFRAKTION</small><b>${faction.name}</b></span>`;
  const current = game.phase === "bidding"
    ? game.players[game.bidIndex]
    : game.phase === "swap"
      ? game.players[game.activeSwap.playerIndex]
      : game.players[game.turn];
  const label = game.phase === "bidding"
    ? "sagt an"
    : game.phase === "swap"
      ? "tauscht Karten"
      : game.phase === "roundEnd"
        ? "hat die Runde beendet"
        : game.phase === "gameEnd"
          ? "hat das Spiel beendet"
          : game.phase === "trickResult"
            ? "hat den Stich beendet"
            : "ist am Zug";
  $("#turn-display").innerHTML = `<span class="status-dot"></span><span><b>${escapeHtml(current?.name ?? "")}</b> ${label}</span>`;
}

function renderSeats() {
  const host = $("#player-seats");
  host.replaceChildren();
  game.players.forEach((player, index) => {
    const seat = document.createElement("div");
    const active = (game.phase === "bidding" && game.bidIndex === index)
      || (game.phase === "playing" && game.turn === index)
      || (game.phase === "swap" && game.activeSwap?.playerIndex === index);
    seat.className = `seat ${active ? "active" : ""} ${player.hand.length === 0 ? "empty-hand" : ""}`;
    const avatar = document.createElement("span");
    avatar.className = "seat-avatar";
    avatar.textContent = player.name.trim().slice(0, 1).toLocaleUpperCase("de");
    const info = document.createElement("span");
    info.className = "seat-info";
    const name = document.createElement("b");
    name.textContent = player.name;
    const detail = document.createElement("small");
    detail.textContent = game.phase === "bidding"
      ? "Ansage verdeckt"
      : game.phase === "playing" || game.phase === "trickResult" || game.phase === "swap"
        ? `${player.tricks} ${player.tricks === 1 ? "Stich" : "Stiche"}${player.bid !== null ? ` · Ansage ${player.bid}` : ""}`
        : `${player.score} Punkte`;
    if (player.connected === false) detail.textContent += " · getrennt";
    info.append(name, detail);
    const cardCount = document.createElement("span");
    cardCount.className = "seat-card-count";
    cardCount.textContent = String(player.cardsLeft ?? player.hand.length);
    seat.append(avatar, info, cardCount);
    host.append(seat);
  });
}

function renderTrick() {
  const host = $("#trick-cards");
  host.replaceChildren();
  game.trick.forEach(({ card, playerIndex }) => {
    const wrapper = document.createElement("div");
    wrapper.className = "played-card";
    const cardEl = createCard(card, "table-card");
    const player = document.createElement("span");
    player.className = "played-by";
    player.textContent = game.players[playerIndex].name;
    wrapper.append(cardEl, player);
    host.append(wrapper);
  });
  const message = $("#table-message");
  message.textContent = game.trick.length ? "" : idleTableText();
  message.classList.toggle("hidden", game.trick.length > 0);
}

function idleTableText() {
  if (game.phase === "bidding") return `${game.players[game.bidIndex].name} ist an der Reihe mit der Vorhersage`;
  if (game.phase === "roundEnd") return "Die Runde ist abgeschlossen";
  if (game.phase === "gameEnd") return "Das Spiel ist entschieden";
  if (game.phase === "trickResult") return game.message;
  if (game.phase === "swap") return `${game.players[game.activeSwap.playerIndex].name} wählt den Tausch`;
  return game.trick.length === 0 ? "Der Tisch wartet auf den ersten Zug" : "";
}

function renderHand() {
  const handHost = $("#hand-cards");
  handHost.replaceChildren();
  const activeIndex = game.phase === "bidding"
    ? game.bidIndex
    : game.phase === "swap"
      ? game.activeSwap.playerIndex
      : game.turn;
  const currentIndex = isOnline ? onlineRoom.playerIndex : activeIndex;
  const isActivePlayer = !isOnline || currentIndex === activeIndex;
  const player = game.players[currentIndex];
  $("#hand-title").textContent = player ? `${player.name}s Hand` : "Hand";
  $("#hand-count").textContent = `${player?.hand.length ?? 0} ${player?.hand.length === 1 ? "KARTE" : "KARTEN"}`;
  if (!player?.hand.length) {
    const empty = document.createElement("p");
    empty.className = "empty-hand-message";
    empty.textContent = game.phase === "roundEnd" || game.phase === "gameEnd"
      ? "Alle Karten dieser Runde wurden gespielt."
      : "Keine Karten auf der Hand.";
    handHost.append(empty);
    return;
  }
  const legalIds = game.phase === "playing" && isActivePlayer ? new Set(playableCardIds(game, currentIndex)) : null;
  player.hand.forEach((card) => {
    const cardEl = createCard(card, "hand-card");
    if (game.phase === "playing" && isActivePlayer) {
      cardEl.type = "button";
      cardEl.disabled = !legalIds.has(card.id);
      cardEl.addEventListener("click", () => handlePlayCard(currentIndex, card.id));
    } else if (game.phase === "swap" && isActivePlayer) {
      cardEl.type = "button";
      cardEl.classList.toggle("chosen", selectedSwapCard === card.id);
      cardEl.addEventListener("click", () => selectSwapHandCard(card.id));
    } else {
      cardEl.classList.add("static-card");
      cardEl.setAttribute("aria-label", `${card.name}, nicht auswählbar`);
    }
    handHost.append(cardEl);
  });
}

function createCard(card, extraClass = "") {
  const faction = FACTIONS.find((entry) => entry.id === card.faction);
  const color = faction?.color ?? `special-${card.kind}`;
  const symbol = faction?.symbol ?? card.symbol;
  const value = card.kind === "number" ? card.value : card.name;
  const cardEl = document.createElement("button");
  cardEl.className = `card ${color} ${extraClass}`;
  cardEl.setAttribute("aria-label", card.kind === "number" ? `${card.name}, Wert ${card.value}` : card.name);
  cardEl.innerHTML = `<span class="card-corner">${symbol}</span><span class="card-value">${value}</span>
    <span class="card-caption">${card.kind === "number" ? faction.name : card.name}</span>`;
  return cardEl;
}

function renderAction() {
  const pendingBid = $("#bid-select")?.value;
  actionArea.replaceChildren();
  const activeIndex = activePlayerIndex();
  if (isOnline && ["bidding", "playing", "swap", "trickResult"].includes(game.phase)
      && activeIndex !== onlineRoom.playerIndex) {
    const waiting = document.createElement("p");
    waiting.className = "action-hint";
    waiting.textContent = `${game.players[activeIndex]?.name ?? "Eine andere Person"} ist gerade am Zug.`;
    actionArea.append(waiting);
    return;
  }
  if (game.phase === "bidding") {
    renderBidAction();
    if (pendingBid !== undefined) $("#bid-select").value = pendingBid;
  } else if (game.phase === "playing") {
    const player = game.players[game.turn];
    const text = document.createElement("p");
    text.className = "action-hint";
    text.textContent = game.trick.length === 0
      ? `${player.name}: Spiele eine Karte aus.`
      : `${player.name}: ${getLeadHint()}`;
    actionArea.append(text);
  } else if (game.phase === "trickResult") {
    const button = makeButton("Nächster Stich", "primary-button", () => {
      if (isOnline) {
        onlineRoom.act("continue").catch((error) => showToast(friendlyOnlineError(error)));
      } else {
        continueAfterTrick(game);
        render();
        showPrivacy(game.players[game.turn].name);
      }
    });
    actionArea.append(button);
  } else if (game.phase === "swap") {
    renderSwapAction();
  } else if (game.phase === "roundEnd") {
    renderRoundSummary();
    if (isOnline && !onlineRoom.owner) {
      const waiting = document.createElement("p");
      waiting.className = "action-hint";
      waiting.textContent = "Warte, bis die erstellende Person die nächste Runde startet.";
      actionArea.append(waiting);
    } else {
      actionArea.append(makeButton("Nächste Runde", "primary-button", () => {
        if (isOnline) {
          onlineRoom.act("next-round").catch((error) => showToast(friendlyOnlineError(error)));
        } else {
          game = continueAfterRound(game);
          selectedSwapCard = null;
          render();
        }
      }));
    }
  } else if (game.phase === "gameEnd") {
    renderGameSummary();
    actionArea.append(makeButton("Neues Spiel", "primary-button", confirmNewGame));
  }
}

function renderBidAction() {
  const player = game.players[game.bidIndex];
  const wrap = document.createElement("div");
  wrap.className = "bid-action";
  const label = document.createElement("label");
  label.htmlFor = "bid-select";
  label.innerHTML = `<span class="eyebrow">Deine Vorhersage</span><b>${escapeHtml(player.name)}, wie viele Stiche holst du?</b>`;
  const controls = document.createElement("div");
  controls.className = "bid-controls";
  const select = document.createElement("select");
  select.id = "bid-select";
  for (let value = 0; value <= game.round; value += 1) {
    const option = document.createElement("option");
    option.value = String(value);
    option.textContent = `${value} ${value === 1 ? "Stich" : "Stiche"}`;
    select.append(option);
  }
  const button = makeButton(game.bidIndex + 1 === game.players.length ? "Ansage aufdecken" : "Ansage sperren", "primary-button", async () => {
    if (isOnline) {
      try {
        await onlineRoom.act("bid", { bid: Number(select.value) });
      } catch (error) {
        showToast(friendlyOnlineError(error));
      }
      return;
    }
    submitBid(game, Number(select.value));
    render();
    if (game.phase === "bidding") showPrivacy(game.players[game.bidIndex].name);
    else if (game.phase === "playing") {
      game.turn = game.starter;
      render();
      showPrivacy(game.players[game.turn].name);
    }
  });
  controls.append(select, button);
  wrap.append(label, controls);
  actionArea.append(wrap);
}

function renderSwapAction() {
  const player = game.players[game.activeSwap.playerIndex];
  const message = document.createElement("p");
  message.className = "action-hint";
  message.textContent = `${player.name}: Wähle eine Karte aus dem Stich, die du nehmen möchtest.`;
  const choices = document.createElement("div");
  choices.className = "swap-choices";
  const availableCards = game.activeSwap.availableCards
    ?? game.trick.map((play, trickIndex) => ({ ...play, trickIndex }));
  availableCards.forEach(({ card, playerIndex, trickIndex }) => {
    const button = createCard(card, "swap-option");
    button.classList.toggle("chosen", selectedSwapTrickIndex === trickIndex);
    button.title = `Von ${game.players[playerIndex].name} gespielt`;
    button.addEventListener("click", () => {
      selectedSwapTrickIndex = trickIndex;
      selectedSwapCard = null;
      render();
    });
    choices.append(button);
  });
  actionArea.append(message, choices);
  if (selectedSwapTrickIndex !== null && selectedSwapCard) {
    const confirm = makeButton("Karte tauschen", "primary-button", async () => {
      if (isOnline) {
        try {
          await onlineRoom.act("swap", { trickIndex: selectedSwapTrickIndex, handCardId: selectedSwapCard });
          selectedSwapCard = null;
          selectedSwapTrickIndex = null;
        } catch (error) {
          showToast(friendlyOnlineError(error));
        }
        return;
      }
      swapCards(game, player.id, selectedSwapTrickIndex, selectedSwapCard);
      selectedSwapCard = null;
      selectedSwapTrickIndex = null;
      render();
      if (game.phase === "swap") showPrivacy(game.players[game.activeSwap.playerIndex].name);
    });
    actionArea.append(confirm);
  } else if (selectedSwapTrickIndex !== null) {
    const instruction = document.createElement("p");
    instruction.className = "action-hint";
    instruction.textContent = "Wähle jetzt eine Karte aus deiner Hand.";
    actionArea.append(instruction);
  }
}

function selectSwapHandCard(cardId) {
  selectedSwapCard = cardId;
  render();
}

function renderRoundSummary() {
  const summary = document.createElement("p");
  summary.className = "action-hint";
  summary.textContent = "Rundenwertung";
  const rows = document.createElement("div");
  rows.className = "round-summary";
  const result = game.history[game.history.length - 1];
  for (const player of result.players) {
    const row = document.createElement("div");
    row.innerHTML = `<span>${escapeHtml(player.name)}</span><span>${player.bid} angesagt · ${player.tricks} Stiche</span><b class="${player.points < 0 ? "negative" : ""}">${formatPoints(player.points)}</b>`;
    rows.append(row);
  }
  actionArea.append(summary, rows);
}

function renderGameSummary() {
  const sorted = [...game.players].sort((a, b) => b.score - a.score);
  const winners = sorted.filter((player) => player.score === sorted[0].score);
  const summary = document.createElement("div");
  summary.className = "game-summary";
  summary.innerHTML = `<p class="eyebrow">Nach zehn Runden</p><h2>${winners.length > 1 ? "Geteilter Sieg" : "Der Sieg geht an"}</h2><strong>${winners.map((player) => escapeHtml(player.name)).join(" &amp; ")}</strong><span>${sorted[0].score} Punkte</span>`;
  actionArea.append(summary);
}

async function handlePlayCard(playerIndex, cardId) {
  try {
    if (isOnline) {
      await onlineRoom.act("play", { cardId });
      return;
    }
    playCard(game, playerIndex, cardId);
    render();
    if (game.phase === "swap") showPrivacy(game.players[game.activeSwap.playerIndex].name);
    else if (game.phase === "playing") showPrivacy(game.players[game.turn].name);
  } catch (error) {
    showToast(error.message);
  }
}

function getLeadHint() {
  const lead = game.trick[0]?.card;
  if (!lead || lead.kind !== "number") return "Du darfst eine beliebige Karte spielen.";
  const hasSuit = game.players[game.turn].hand.some((card) => card.faction === lead.faction);
  return hasSuit
    ? `Du musst ${factionName(lead.faction)} bedienen.`
    : `Du hast keine ${factionName(lead.faction)}-Karte – spiele eine beliebige.`;
}

function makeButton(text, className, onClick) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.textContent = text;
  button.addEventListener("click", onClick);
  return button;
}

function showPrivacy(name) {
  if (isOnline) return;
  awaitingPrivacy = true;
  $("#privacy-title").textContent = `Weitergeben an ${name}`;
  $("#privacy-copy").textContent = "Bitte gib das Gerät weiter, ohne die Karten oder Ansage der vorherigen Person zu zeigen.";
  privacyOverlay.classList.remove("hidden");
  $("#privacy-continue").focus();
}

function activePlayerIndex() {
  if (game.phase === "bidding") return game.bidIndex;
  if (game.phase === "swap") return game.activeSwap?.playerIndex;
  if (game.phase === "trickResult") return game.nextLeader;
  return game.turn;
}

function dismissPrivacy() {
  if (!awaitingPrivacy) return;
  awaitingPrivacy = false;
  privacyOverlay.classList.add("hidden");
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("visible");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove("visible"), 3000);
}

function formatPoints(points) {
  return points > 0 ? `+${points}` : String(points);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}
