/* Rentz (Renț) — rules engine.
 * Pure game logic, no DOM. Works in the browser (window.Rentz) and in Node (module.exports).
 *
 * Deck scales with the number of players so everyone always gets 8 cards:
 *   3 players: 9–A (24 cards) · 4 players: 7–A (32) · 5 players: 5–A (40) · 6 players: 3–A (48)
 */
(function (global) {
  'use strict';

  const SUITS = ['S', 'H', 'C', 'D'];
  const SUIT_SYMBOL = { S: '♠', H: '♥', C: '♣', D: '♦' };
  const SUIT_NAME = { S: 'Spades', H: 'Hearts', C: 'Clubs', D: 'Diamonds' };
  const RANK_LABEL = { 2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9', 10: '10', 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
  const RANK_NAME = { 11: 'Jack', 12: 'Queen', 13: 'King', 14: 'Ace' };

  // Point values. Change them here to match your table's house rules.
  const PTS = {
    trick: 20,    // Tricks: −20 per trick taken
    queen: 30,    // Queens: −30 per queen
    diamond: 20,  // Diamonds: −20 per diamond
    king: 100,    // King of Hearts: −100
    whist: 20,    // Whist: +20 per trick
    ten: 100,     // Ten of Clubs: +100
    rentzStep: 50 // Rentz: last place gets 50, each place above +50 more (4p: 200/150/100/50)
  };

  const card = (s, r) => ({ s, r, id: s + r });
  const lowRank = (n) => 15 - 2 * n;
  const isRed = (c) => c.s === 'H' || c.s === 'D';
  const label = (c) => RANK_LABEL[c.r] + SUIT_SYMBOL[c.s];
  const count = (cards, f) => cards.reduce((k, c) => k + (f(c) ? 1 : 0), 0);
  const isKH = (c) => c.s === 'H' && c.r === 13;
  const isQ = (c) => c.r === 12;
  const isD = (c) => c.s === 'D';
  const isTC = (c) => c.s === 'C' && c.r === 10;

  function makeDeck(n) {
    const deck = [];
    for (const s of SUITS) for (let r = lowRank(n); r <= 14; r++) deck.push(card(s, r));
    return deck;
  }

  function shuffle(a, rng = Math.random) {
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function sortHand(hand) {
    const order = { S: 0, H: 1, C: 2, D: 3 };
    return hand.sort((a, b) => order[a.s] - order[b.s] || a.r - b.r);
  }

  const kingPts = (cards) => (cards.some(isKH) ? -PTS.king : 0);
  const queenPts = (cards) => -PTS.queen * count(cards, isQ);
  const diamondPts = (cards) => -PTS.diamond * count(cards, isD);

  const GAMES = [
    {
      id: 'king', name: 'King of Hearts', ro: 'Popa Roșu', icon: 'K♥', kind: 'minus', type: 'trick',
      dumpKing: true,
      short: `Don't take the K♥ (−${PTS.king})`,
      desc: `Avoid capturing the King of Hearts (−${PTS.king}). The round ends the moment it is taken. If you can't follow suit and you hold the K♥, you must play it.`,
      trickPoints: kingPts,
      isOver: (r) => r.captured.some(isKH)
    },
    {
      id: 'queens', name: 'Queens', ro: 'Dame', icon: 'Q', kind: 'minus', type: 'trick',
      short: `−${PTS.queen} per Queen`,
      desc: `Avoid capturing Queens: −${PTS.queen} for each one in tricks you win. The round ends when all four are taken.`,
      trickPoints: queenPts,
      isOver: (r) => count(r.captured, isQ) === 4
    },
    {
      id: 'diamonds', name: 'Diamonds', ro: 'Carouri', icon: '♦', kind: 'minus', type: 'trick',
      short: `−${PTS.diamond} per Diamond`,
      desc: `Avoid capturing Diamonds: −${PTS.diamond} for each one in tricks you win. The round ends when all Diamonds are taken.`,
      trickPoints: diamondPts,
      isOver: (r) => count(r.captured, isD) === r.handSize * r.n / 4
    },
    {
      id: 'tricks', name: 'Tricks', ro: 'Levate', icon: '⤓', kind: 'minus', type: 'trick',
      short: `−${PTS.trick} per trick`,
      desc: `Avoid winning tricks: −${PTS.trick} for every trick you take.`,
      trickPoints: () => -PTS.trick,
      isOver: () => false
    },
    {
      id: 'totals', name: 'Totals', ro: 'Totale', icon: 'Σ', kind: 'minus', type: 'trick',
      dumpKing: true,
      short: 'Everything bad at once',
      desc: `Tricks (−${PTS.trick}), Queens (−${PTS.queen}), Diamonds (−${PTS.diamond}) and the King of Hearts (−${PTS.king}) all count. Every trick is played.`,
      trickPoints: (cards) => -PTS.trick + queenPts(cards) + diamondPts(cards) + kingPts(cards),
      isOver: () => false
    },
    {
      id: 'whist', name: 'Whist', ro: 'Whist', icon: '★', kind: 'plus', type: 'trick',
      short: `+${PTS.whist} per trick`,
      desc: `A plus game: win as many tricks as you can, +${PTS.whist} each.`,
      trickPoints: () => PTS.whist,
      isOver: () => false
    },
    {
      id: 'ten', name: 'Ten of Clubs', ro: '10 de Treflă', icon: '10♣', kind: 'plus', type: 'trick',
      short: `Take the 10♣ (+${PTS.ten})`,
      desc: `A plus game: whoever wins the trick containing the Ten of Clubs scores +${PTS.ten}. The round ends when it is taken.`,
      trickPoints: (cards) => (cards.some(isTC) ? PTS.ten : 0),
      isOver: (r) => r.captured.some(isTC)
    },
    {
      id: 'rentz', name: 'Rentz', ro: 'Renț', icon: '⇅', kind: 'plus', type: 'shed',
      short: 'Shed your cards first',
      desc: `Not a trick game. Each suit starts with its anchor card (usually the Jack), then grows one card at a time up toward the Ace and down toward the lowest card. On your turn play one card that fits, or pass only if you can't. Finishing order scores ${[4, 3, 2, 1].map((k) => k * PTS.rentzStep).join(' / ')} with 4 players.`
    }
  ];
  const GAME_BY_ID = Object.fromEntries(GAMES.map((g) => [g.id, g]));

  /* ---------- game lifecycle ---------- */

  function newGame(opts) {
    const n = opts.players.length;
    const games = (opts.games && opts.games.length ? opts.games : GAMES.map((g) => g.id)).filter((id) => GAME_BY_ID[id]);
    const mode = opts.mode === 'quick' ? 'quick' : 'full';
    const anchor = opts.anchor >= lowRank(n) && opts.anchor <= 14 ? opts.anchor : 11;
    const state = {
      version: 1,
      n,
      players: opts.players.map((p) => ({ name: p.name, human: !!p.human, score: 0, chosen: [] })),
      games,
      mode,
      anchor,
      blindAllowed: opts.blindAllowed !== false,
      firstChooser: opts.firstChooser != null ? opts.firstChooser : Math.floor(Math.random() * n),
      roundIndex: 0,
      totalRounds: mode === 'full' ? n * games.length : games.length,
      playedGames: [],
      history: [],
      round: null,
      over: false
    };
    startRound(state);
    return state;
  }

  function chooserFor(state) {
    return (state.firstChooser + state.roundIndex) % state.n;
  }

  function availableGames(state, p) {
    if (state.mode === 'quick') return state.games.filter((id) => !state.playedGames.includes(id));
    return state.games.filter((id) => !state.players[p].chosen.includes(id));
  }

  function startRound(state) {
    const n = state.n;
    const deck = shuffle(makeDeck(n));
    const handSize = deck.length / n;
    const hands = [];
    for (let i = 0; i < n; i++) hands.push(sortHand(deck.slice(i * handSize, (i + 1) * handSize)));
    const chooser = chooserFor(state);
    state.round = {
      n,
      handSize,
      chooser,
      phase: 'choose',
      game: null,
      blind: false,
      hands,
      trick: [],
      awaitingResolve: false,
      leader: chooser,
      turn: chooser,
      trickNo: 0,
      captured: [],
      taken: hands.map(() => []),
      tricksWon: hands.map(() => 0),
      points: hands.map(() => 0),
      played: [],
      lastTrick: null,
      rows: null,
      finished: [],
      lastAction: null,
      deltas: null
    };
  }

  function chooseGame(state, gameId, blind) {
    const r = state.round;
    if (!r || r.phase !== 'choose') throw new Error('Not choosing now');
    if (!availableGames(state, r.chooser).includes(gameId)) throw new Error('Game not available: ' + gameId);
    r.game = gameId;
    r.blind = !!blind && state.blindAllowed;
    r.phase = 'play';
    r.turn = r.leader = r.chooser;
    if (GAME_BY_ID[gameId].type === 'shed') r.rows = { S: null, H: null, C: null, D: null };
  }

  /* ---------- moves ---------- */

  function rentzFits(rows, anchor, c) {
    const row = rows[c.s];
    if (!row) return c.r === anchor;
    return c.r === row.lo - 1 || c.r === row.hi + 1;
  }

  function legalMoves(state, p) {
    const r = state.round;
    if (!r || r.phase !== 'play' || r.turn !== p || r.awaitingResolve) return [];
    const hand = r.hands[p];
    const g = GAME_BY_ID[r.game];
    if (g.type === 'shed') return hand.filter((c) => rentzFits(r.rows, state.anchor, c));
    if (r.trick.length === 0) return hand.slice();
    const led = r.trick[0].card.s;
    const follow = hand.filter((c) => c.s === led);
    if (follow.length) return follow;
    if (g.dumpKing) {
      const kh = hand.find(isKH);
      if (kh) return [kh];
    }
    return hand.slice();
  }

  function nextActive(state, p) {
    const r = state.round;
    for (let k = 1; k <= state.n; k++) {
      const q = (p + k) % state.n;
      if (!r.finished.includes(q)) return q;
    }
    return p;
  }

  function playCard(state, p, cardId) {
    const r = state.round;
    const legal = legalMoves(state, p);
    const c = legal.find((x) => x.id === cardId);
    if (!c) throw new Error(`Illegal move ${cardId} by player ${p}`);
    r.hands[p] = r.hands[p].filter((x) => x.id !== cardId);
    r.played.push(c.id);
    r.lastAction = { p, card: c };
    const g = GAME_BY_ID[r.game];

    if (g.type === 'shed') {
      const row = r.rows[c.s];
      if (!row) r.rows[c.s] = { lo: c.r, hi: c.r };
      else if (c.r < row.lo) row.lo = c.r;
      else row.hi = c.r;
      if (r.hands[p].length === 0) r.finished.push(p);
      if (r.finished.length >= state.n - 1) {
        for (let q = 0; q < state.n; q++) if (!r.finished.includes(q)) r.finished.push(q);
        endRound(state);
      } else {
        r.turn = nextActive(state, p);
      }
      return { card: c };
    }

    r.trick.push({ p, card: c });
    if (r.trick.length === state.n) {
      r.awaitingResolve = true;
      r.turn = null;
    } else {
      r.turn = (p + 1) % state.n;
    }
    return { card: c };
  }

  function pass(state, p) {
    const r = state.round;
    if (GAME_BY_ID[r.game].type !== 'shed' || r.turn !== p) throw new Error('Cannot pass now');
    if (legalMoves(state, p).length) throw new Error('Must play when able');
    r.lastAction = { p, pass: true };
    r.turn = nextActive(state, p);
  }

  function trickWinner(trick) {
    const led = trick[0].card.s;
    let best = trick[0];
    for (const t of trick) if (t.card.s === led && t.card.r > best.card.r) best = t;
    return best.p;
  }

  function resolveTrick(state) {
    const r = state.round;
    if (!r.awaitingResolve) throw new Error('No trick to resolve');
    const g = GAME_BY_ID[r.game];
    const w = trickWinner(r.trick);
    const cards = r.trick.map((t) => t.card);
    const pts = g.trickPoints(cards);
    r.captured.push(...cards);
    r.taken[w].push(...cards);
    r.tricksWon[w]++;
    r.points[w] += pts;
    r.lastTrick = { trick: r.trick, winner: w, pts };
    r.trick = [];
    r.awaitingResolve = false;
    r.trickNo++;
    r.leader = r.turn = w;
    const over = g.isOver(r) || r.hands[w].length === 0;
    if (over) endRound(state);
    return { winner: w, pts, roundOver: over };
  }

  function endRound(state) {
    const r = state.round;
    const g = GAME_BY_ID[r.game];
    let deltas;
    if (g.type === 'shed') {
      deltas = new Array(state.n).fill(0);
      r.finished.forEach((p, place) => { deltas[p] = PTS.rentzStep * (state.n - place); });
    } else {
      deltas = r.points.slice();
    }
    if (r.blind) deltas[r.chooser] *= 2;
    deltas.forEach((d, p) => { state.players[p].score += d; });
    state.players[r.chooser].chosen.push(r.game);
    state.playedGames.push(r.game);
    state.history.push({ round: state.roundIndex + 1, chooser: r.chooser, game: r.game, blind: r.blind, deltas });
    r.deltas = deltas;
    r.phase = 'done';
    r.turn = null;
  }

  function nextRound(state) {
    if (state.round && state.round.phase !== 'done') throw new Error('Round not finished');
    state.roundIndex++;
    if (state.roundIndex >= state.totalRounds) {
      state.over = true;
      state.round = null;
    } else {
      startRound(state);
    }
  }

  function standings(state) {
    return state.players.map((p, i) => ({ ...p, index: i })).sort((a, b) => b.score - a.score);
  }

  /** Who is currently winning the trick on the table (for highlighting). */
  function currentTrickWinner(state) {
    const r = state.round;
    return r && r.trick.length ? trickWinner(r.trick) : null;
  }

  const api = {
    SUITS, SUIT_SYMBOL, SUIT_NAME, RANK_LABEL, RANK_NAME, PTS, GAMES, GAME_BY_ID,
    card, lowRank, isRed, label, count, isKH, isQ, isD, isTC,
    makeDeck, shuffle, sortHand, rentzFits,
    newGame, availableGames, startRound, chooseGame, legalMoves, playCard, pass,
    resolveTrick, nextRound, standings, trickWinner, currentTrickWinner
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.Rentz = api;
})(typeof window !== 'undefined' ? window : globalThis);
