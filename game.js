export const FACTIONS = [
  { id: "glut", name: "Glut", symbol: "▲", color: "flame" },
  { id: "flut", name: "Flut", symbol: "◆", color: "tide" },
  { id: "hain", name: "Hain", symbol: "✿", color: "grove" },
  { id: "sturm", name: "Sturm", symbol: "✦", color: "gale" },
];

const SPECIALS = [
  ...Array.from({ length: 4 }, (_, index) => ({
    id: `sonnenbote-${index + 1}`,
    name: "Sonnenbote",
    kind: "sun",
    symbol: "☼",
    description: "Schlägt alle Karten außer dem Schwarzen Loch.",
  })),
  ...Array.from({ length: 4 }, (_, index) => ({
    id: `nebelbote-${index + 1}`,
    name: "Nebelbote",
    kind: "fog",
    symbol: "☁",
    description: "Verliert gegen jede andere Kartenart.",
  })),
  {
    id: "schwarzes-loch",
    name: "Schwarzes Loch",
    kind: "blackhole",
    symbol: "◉",
    description: "Hebt den Stich auf. Die erste Person damit beginnt erneut.",
  },
  ...Array.from({ length: 3 }, (_, index) => ({
    id: `richtungswechsel-${index + 1}`,
    name: "Richtungswechsel",
    kind: "direction",
    symbol: "↶",
    description: "Die zuletzt ausspielende Person beginnt den nächsten Stich.",
  })),
  ...Array.from({ length: 3 }, (_, index) => ({
    id: `tauschkarte-${index + 1}`,
    name: "Tauschkarte",
    kind: "swap",
    symbol: "⇄",
    description: "Tausche nach dem Stich eine Karte aus dem Stich gegen eine Handkarte.",
  })),
  ...Array.from({ length: 1 }, (_, index) => ({
    id: `trumpffunke-${index + 1}`,
    name: "Trumpffunke",
    kind: "spark",
    symbol: "⚡",
    description: "Trumpf mit Stärke 13. Der Sonnenbote schlägt ihn.",
  })),
];

const CARD_DEFINITIONS = [
  ...FACTIONS.flatMap((faction) =>
    Array.from({ length: 12 }, (_, index) => ({
      id: `${faction.id}-${index + 1}`,
      name: `${faction.name} ${index + 1}`,
      faction: faction.id,
      kind: "number",
      value: index + 1,
      symbol: faction.symbol,
      description: `${faction.name}, Kartenwert ${index + 1}.`,
    })),
  ),
  ...SPECIALS.map((card) => ({
    ...card,
    faction: null,
    value: null,
  })),
];

const EFFECT_REGISTRY = Object.freeze({
  sun: "trickResolution",
  fog: "trickResolution",
  blackhole: "trickResolution",
  direction: "afterTrick",
  swap: "afterTrick",
  spark: "trickResolution",
});

export function validateCardDefinitions(definitions = CARD_DEFINITIONS) {
  const ids = new Set();
  for (const card of definitions) {
    if (!card.id || !card.name || !card.kind || !card.description || !card.symbol) {
      throw new Error("Ungültige Kartendefinition: ID, Name, Art, Symbol und Beschreibung sind erforderlich.");
    }
    if (ids.has(card.id)) throw new Error(`Kartendefinition "${card.id}" ist doppelt.`);
    ids.add(card.id);
    if (card.kind === "number") {
      if (!FACTIONS.some((faction) => faction.id === card.faction) || !Number.isInteger(card.value) || card.value < 1 || card.value > 12) {
        throw new Error(`Ungültige nummerierte Karte "${card.id}".`);
      }
    } else {
      if (card.faction !== null || !Object.hasOwn(EFFECT_REGISTRY, card.kind)) {
        throw new Error(`Ungültige Sonderkarte "${card.id}": Sonderkarten müssen fraktionslos sein und einen registrierten Effekt haben.`);
      }
    }
  }
  return true;
}

validateCardDefinitions();

export function createGame(playerNames) {
  const names = playerNames.map((name) => name.trim()).filter(Boolean);
  if (names.length < 3 || names.length > 6) {
    throw new Error("Ein Spiel braucht 3 bis 6 Personen.");
  }
  if (new Set(names.map((name) => name.toLocaleLowerCase("de"))).size !== names.length) {
    throw new Error("Bitte verwende unterschiedliche Namen.");
  }
  return startRound({
    players: names.map((name, index) => ({
      id: index,
      name,
      score: 0,
      hand: [],
      bid: null,
      tricks: 0,
      history: [],
    })),
    round: 1,
    starter: 0,
    history: [],
  });
}

function makeDeck() {
  return CARD_DEFINITIONS.map((definition) => ({ ...definition }));
}

function shuffle(cards) {
  for (let index = cards.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [cards[index], cards[swapIndex]] = [cards[swapIndex], cards[index]];
  }
  return cards;
}

function startRound(state) {
  const deck = shuffle(makeDeck());
  const players = state.players.map((player) => ({
    ...player,
    hand: [],
    bid: null,
    tricks: 0,
  }));
  for (let cardIndex = 0; cardIndex < state.round; cardIndex += 1) {
    for (const player of players) player.hand.push(deck.pop());
  }
  const trumpCard = deck.pop();
  const trump = trumpCard?.faction
    ? trumpCard.faction
    : FACTIONS[Math.floor(Math.random() * FACTIONS.length)].id;
  return {
    ...state,
    players,
    trump,
    phase: "bidding",
    bidIndex: 0,
    trick: [],
    turn: state.starter,
    nextLeader: state.starter,
    pendingSwaps: [],
    activeSwap: null,
    message: "",
  };
}

export function submitBid(state, bid) {
  if (state.phase !== "bidding") throw new Error("Vorhersagen sind gerade nicht möglich.");
  const player = state.players[state.bidIndex];
  if (!Number.isInteger(bid) || bid < 0 || bid > player.hand.length) {
    throw new Error(`Die Vorhersage muss zwischen 0 und ${player.hand.length} liegen.`);
  }
  player.bid = bid;
  if (state.bidIndex + 1 < state.players.length) {
    state.bidIndex += 1;
    return state;
  }
  state.phase = "playing";
  state.turn = state.starter;
  state.nextLeader = state.starter;
  return state;
}

export function playableCardIds(state, playerIndex = state.turn) {
  const hand = state.players[playerIndex].hand;
  if (state.trick.length === 0) return hand.map((card) => card.id);
  const lead = state.trick[0].card;
  if (lead.kind !== "number") return hand.map((card) => card.id);
  const matching = hand.filter((card) => card.faction === lead.faction);
  return (matching.length ? matching : hand).map((card) => card.id);
}

export function playCard(state, playerIndex, cardId) {
  if (state.phase !== "playing") throw new Error("Es kann gerade keine Karte ausgespielt werden.");
  if (playerIndex !== state.turn) throw new Error("Diese Person ist gerade nicht am Zug.");
  if (!playableCardIds(state, playerIndex).includes(cardId)) {
    const lead = state.trick[0]?.card;
    throw new Error(`Du musst ${lead?.faction ? `eine Karte der Fraktion ${factionName(lead.faction)}` : "eine beliebige Karte"} spielen.`);
  }
  const player = state.players[playerIndex];
  const cardIndex = player.hand.findIndex((card) => card.id === cardId);
  const [card] = player.hand.splice(cardIndex, 1);
  state.trick.push({ card, playerIndex });
  if (state.trick.length < state.players.length) {
    state.turn = (playerIndex + 1) % state.players.length;
    return state;
  }
  resolveTrick(state);
  return state;
}

function resolveTrick(state) {
  const blackhole = state.trick.find((play) => play.card.kind === "blackhole");
  if (blackhole) {
    state.nextLeader = blackhole.playerIndex;
    state.message = `Schwarzes Loch! ${state.players[blackhole.playerIndex].name} beginnt den nächsten Stich.`;
    finishTrick(state, null);
    return;
  }

  const sun = state.trick.find((play) => play.card.kind === "sun");
  let winner;
  if (sun) {
    winner = sun;
  } else {
    const trumpPlays = state.trick.filter(
      ({ card }) => card.kind === "spark" || (card.kind === "number" && card.faction === state.trump),
    );
    if (trumpPlays.length) {
      winner = trumpPlays.reduce((best, play) => {
        const strength = play.card.kind === "spark" ? 13 : play.card.value;
        const bestStrength = best.card.kind === "spark" ? 13 : best.card.value;
        return strength > bestStrength ? play : best;
      });
    } else {
      const hasNumbers = state.trick.some((play) => play.card.kind === "number");
      if (hasNumbers) {
        const lead = state.trick[0].card;
        const candidates = state.trick.filter(({ card }) =>
          card.kind === "number" && (lead.kind !== "number" || card.faction === lead.faction),
        );
        winner = candidates.reduce((best, play) =>
          play.card.value > best.card.value ? play : best,
        );
      } else {
        const nonFog = state.trick.find((play) => play.card.kind !== "fog");
        winner = nonFog ?? state.trick[0];
      }
    }
  }

  const directionChange = state.trick.some((play) => play.card.kind === "direction");
  state.nextLeader = directionChange ? state.trick[state.trick.length - 1].playerIndex : winner.playerIndex;
  state.message = `${state.players[winner.playerIndex].name} gewinnt den Stich.`;
  state.players[winner.playerIndex].tricks += 1;
  state.pendingSwaps = state.trick
    .filter((play) => play.card.kind === "swap")
    .map((play) => play.playerIndex);
  finishTrick(state, winner.playerIndex);
  if (state.pendingSwaps.length) {
    beginNextSwap(state);
  }
}

function finishTrick(state, winnerIndex) {
  state.lastWinner = winnerIndex;
  if (state.players.every((player) => player.hand.length === 0)) {
    state.roundCompleteAfterSwap = true;
    if (state.pendingSwaps.length) return;
    finishRound(state);
    return;
  }
  state.roundCompleteAfterSwap = false;
  state.phase = "trickResult";
}

function beginNextSwap(state) {
  const playerIndex = state.pendingSwaps.shift();
  const availableCards = state.trick.map((play, index) => ({ ...play, trickIndex: index }));
  if (!availableCards.length || state.players[playerIndex].hand.length === 0) {
    if (state.pendingSwaps.length) return beginNextSwap(state);
    if (state.roundCompleteAfterSwap || state.players.every((player) => player.hand.length === 0)) finishRound(state);
    else state.phase = "trickResult";
    return;
  }
  state.activeSwap = { playerIndex, availableCards };
  state.phase = "swap";
}

export function swapCards(state, playerIndex, trickIndex, handCardId) {
  if (state.phase !== "swap" || state.activeSwap?.playerIndex !== playerIndex) {
    throw new Error("Diese Person kann gerade keinen Kartentausch ausführen.");
  }
  const trickCard = state.trick[trickIndex];
  const player = state.players[playerIndex];
  const handIndex = player.hand.findIndex((card) => card.id === handCardId);
  if (!trickCard || handIndex < 0) throw new Error("Bitte wähle eine Karte aus dem Stich und eine aus deiner Hand.");
  const [handCard] = player.hand.splice(handIndex, 1);
  player.hand.push(trickCard.card);
  state.trick[trickIndex] = { ...trickCard, card: handCard };
  state.activeSwap = null;
  if (state.pendingSwaps.length) {
    beginNextSwap(state);
  } else if (state.roundCompleteAfterSwap || state.players.every((entry) => entry.hand.length === 0)) {
    finishRound(state);
  } else {
    state.phase = "trickResult";
  }
  return state;
}

function finishRound(state) {
  for (const player of state.players) {
    const exact = player.bid === player.tricks;
    const points = exact ? 8 + 2 * player.bid : -3 * Math.abs(player.bid - player.tricks);
    player.score += points;
    player.history.push({ bid: player.bid, tricks: player.tricks, points });
  }
  state.history.push({
    round: state.round,
    players: state.players.map((player) => ({
      name: player.name,
      bid: player.bid,
      tricks: player.tricks,
      points: player.history[player.history.length - 1].points,
      score: player.score,
    })),
  });
  state.phase = state.round === 10 ? "gameEnd" : "roundEnd";
}

export function continueAfterTrick(state) {
  if (state.phase !== "trickResult") throw new Error("Es gibt keinen Stich fortzusetzen.");
  state.trick = [];
  state.turn = state.nextLeader;
  state.phase = "playing";
  state.message = "";
  return state;
}

export function continueAfterRound(state) {
  if (state.phase !== "roundEnd") throw new Error("Die Runde ist noch nicht beendet.");
  state.round += 1;
  state.starter = (state.starter + 1) % state.players.length;
  return startRound(state);
}

export function factionName(id) {
  return FACTIONS.find((faction) => faction.id === id)?.name ?? "Unbekannt";
}

export function getCard(cardId) {
  return CARD_DEFINITIONS.find((card) => card.id === cardId);
}

export function getCardDefinitions() {
  return CARD_DEFINITIONS.map((card) => ({ ...card }));
}
