/* Rentz (Renț) — computer players.
 * Heuristic bots: they read their hand to pick a contract, then duck / dump in minus games,
 * grab tricks in plus games, and try to unlock their own cards in Rentz.
 */
(function (global) {
  'use strict';
  const R = typeof module !== 'undefined' && module.exports ? require('./engine.js') : global.Rentz;
  const { GAME_BY_ID, isKH, isQ, isD, isTC } = R;

  const clamp = (lo, hi, v) => Math.max(lo, Math.min(hi, v));
  const by = (f) => (a, b) => f(a) - f(b);
  const minBy = (arr, f) => arr.slice().sort(by(f))[0];
  const maxBy = (arr, f) => arr.slice().sort(by(f)).pop();

  function strengthOf(state) {
    const lo = R.lowRank(state.n);
    const span = 14 - lo;
    return (c) => (c.r - lo) / span; // 0 = lowest card in the deck, 1 = Ace
  }

  /** Cards this player has not seen: not in their hand and not yet played. */
  function unseen(state, p) {
    const r = state.round;
    const mine = new Set(r.hands[p].map((c) => c.id));
    const played = new Set(r.played);
    return R.makeDeck(state.n).filter((c) => !mine.has(c.id) && !played.has(c.id));
  }

  /* ---------- choosing a contract ---------- */

  // Each estimate is "points I expect" minus "points an average hand expects", so the bot
  // picks the contract its hand is best suited for rather than always the biggest plus game.
  function contractAdvantage(state, p, id) {
    const n = state.n;
    const hand = state.round.hands[p];
    const st = strengthOf(state);
    const s = hand.reduce((k, c) => k + st(c), 0) / hand.length;
    const f = clamp(0.3, 1.9, 1 + (s - 0.5) * 2.4); // >1 means "I'll win more than my share"
    const has = (sid, rank) => hand.some((c) => c.s === sid && c.r === rank);
    const suit = (sid) => hand.filter((c) => c.s === sid);
    const P = R.PTS;

    switch (id) {
      case 'tricks':
        return (-P.trick * 8 * f) / n + (P.trick * 8) / n;
      case 'diamonds': {
        const d = suit('D');
        const total = hand.length * n / 4;
        let fd = f + 0.25 * d.filter((c) => c.r >= 12).length - 0.12 * d.filter((c) => st(c) < 0.45).length;
        if (d.length === 0) fd -= 0.35;
        fd = clamp(0.2, 2.2, fd);
        return (-P.diamond * total * fd) / n + (P.diamond * total) / n;
      }
      case 'queens': {
        let risk = 0;
        const myQ = hand.filter(isQ);
        for (const q of myQ) {
          const guards = suit(q.s).filter((c) => c.r < 12).length;
          risk += guards >= 3 ? 0.2 : guards === 2 ? 0.35 : guards === 1 ? 0.55 : 0.8;
        }
        risk += ((4 - myQ.length) * f) / n;
        return -P.queen * risk + (P.queen * 4) / n;
      }
      case 'king': {
        let risk;
        if (has('H', 13)) {
          const guards = suit('H').filter((c) => c.r < 13).length;
          risk = guards >= 3 ? 0.3 : guards === 2 ? 0.45 : guards === 1 ? 0.65 : 0.85;
        } else {
          risk = (f / n) * (has('H', 14) ? 1.8 : 1);
        }
        return -P.king * risk + P.king / n;
      }
      case 'totals':
        return ['tricks', 'diamonds', 'queens', 'king'].reduce((k, g) => k + contractAdvantage(state, p, g), 0);
      case 'whist': {
        const aces = hand.filter((c) => c.r === 14).length;
        const fw = clamp(0.3, 2.2, f + 0.12 * aces);
        return (P.whist * 8 * fw) / n - (P.whist * 8) / n;
      }
      case 'ten': {
        let pr;
        if (has('C', 14)) pr = has('C', 10) ? 0.85 : 0.55;
        else if (has('C', 10)) pr = has('C', 13) ? 0.45 : 0.25;
        else pr = (f / n) * 0.9;
        return P.ten * pr - P.ten / n;
      }
      case 'rentz': {
        const a = hand.filter((c) => c.r === state.anchor).length;
        const adj = hand.filter((c) => Math.abs(c.r - state.anchor) === 1).length;
        const lo = R.lowRank(n);
        const ext = hand.filter((c) => c.r === 14 || c.r === lo).length;
        return 35 * (a - 4 / n) + 10 * (adj - 8 / n) - 12 * (ext - 8 / n);
      }
      default:
        return 0;
    }
  }

  function chooseGame(state, p) {
    const options = R.availableGames(state, p);
    return maxBy(options, (id) => contractAdvantage(state, p, id) + Math.random() * 6);
  }

  /* ---------- trick play ---------- */

  function chooseMove(state, p) {
    const r = state.round;
    const g = GAME_BY_ID[r.game];
    const legal = R.legalMoves(state, p);
    if (!legal.length) return null;
    if (g.type === 'shed') return rentzMove(state, p, legal);
    if (legal.length === 1) return legal[0].id;
    return (g.kind === 'minus' ? minusMove : plusMove)(state, p, legal, g);
  }

  /** Would capturing this card cost me points in this contract? */
  function isPenaltyCard(gid, c) {
    if (gid === 'king') return isKH(c);
    if (gid === 'queens') return isQ(c);
    if (gid === 'diamonds') return isD(c);
    if (gid === 'totals') return isKH(c) || isQ(c) || isD(c);
    return false;
  }

  /** How badly I want to get rid of a card (bigger = dump it first). */
  function danger(state, p, gid, c, unseenIds) {
    const st = strengthOf(state);
    let d = st(c) * (gid === 'tricks' || gid === 'totals' ? 10 : 4);
    if (gid === 'king' || gid === 'totals') {
      if (isKH(c)) d += 100;
      if (c.s === 'H' && c.r === 14 && unseenIds.has('H13')) d += 40;
    }
    if (gid === 'queens' || gid === 'totals') {
      if (isQ(c)) d += 60;
      if (c.r > 12 && unseenIds.has(c.s + '12')) d += 20;
    }
    if (gid === 'diamonds' || gid === 'totals') {
      if (isD(c)) d += 10 + st(c) * 20;
    }
    // Short suits are worth emptying so later discards are possible.
    const suitLen = state.round.hands[p].filter((x) => x.s === c.s).length;
    d += suitLen <= 1 ? 3 : suitLen === 2 ? 1.5 : 0;
    return d;
  }

  function minusMove(state, p, legal, g) {
    const r = state.round;
    const n = state.n;
    const un = unseen(state, p);
    const unIds = new Set(un.map((c) => c.id));
    const gid = g.id;

    // Leading
    if (r.trick.length === 0) {
      const iHoldKingOrAce = r.hands[p].some((c) => c.s === 'H' && c.r >= 13);
      return minBy(legal, (c) => {
        const higher = un.filter((x) => x.s === c.s && x.r > c.r).length;
        const lower = un.filter((x) => x.s === c.s && x.r < c.r).length;
        const winRisk = higher === 0 ? 1 : (lower / (lower + higher)) * 0.5;
        let cost = winRisk * (5 + danger(state, p, gid, c, unIds));
        if (isPenaltyCard(gid, c)) cost += 30;
        if ((gid === 'king' || gid === 'totals') && unIds.has('H13') && c.s === 'H' && c.r < 13 && !iHoldKingOrAce) cost -= 3;
        return cost + Math.random() * 0.5;
      }).id;
    }

    const led = r.trick[0].card.s;
    const winning = Math.max(...r.trick.filter((t) => t.card.s === led).map((t) => t.card.r));
    const last = r.trick.length === n - 1;

    // Void in the led suit: throw away the most dangerous card.
    if (legal[0].s !== led) return maxBy(legal, (c) => danger(state, p, gid, c, unIds)).id;

    const under = legal.filter((c) => c.r < winning);
    if (under.length) return maxBy(under, (c) => c.r).id; // duck as high as possible

    // Every card wins for now.
    const safe = legal.filter((c) => !isPenaltyCard(gid, c));
    if (last) return (safe.length ? maxBy(safe, (c) => c.r) : minBy(legal, (c) => c.r)).id;
    return (safe.length ? minBy(safe, (c) => c.r) : minBy(legal, (c) => c.r)).id;
  }

  function plusMove(state, p, legal, g) {
    const r = state.round;
    const n = state.n;
    const un = unseen(state, p);
    const isTen = g.id === 'ten';
    const topOfSuit = (c) => !un.some((x) => x.s === c.s && x.r > c.r);

    if (r.trick.length === 0) {
      const sure = legal.filter(topOfSuit);
      if (isTen) {
        const tc = legal.find(isTC);
        if (tc && topOfSuit(tc)) return tc.id;
        const sureClubs = sure.filter((c) => c.s === 'C');
        if (sureClubs.length && un.some(isTC)) return maxBy(sureClubs, (c) => c.r).id;
        const nonTen = legal.filter((c) => !isTC(c));
        return minBy(nonTen.length ? nonTen : legal, (c) => c.r + (c.s === 'C' ? 3 : 0)).id;
      }
      if (sure.length) return maxBy(sure, (c) => c.r).id;
      return minBy(legal, (c) => c.r).id;
    }

    const led = r.trick[0].card.s;
    const winning = Math.max(...r.trick.filter((t) => t.card.s === led).map((t) => t.card.r));
    const last = r.trick.length === n - 1;

    if (legal[0].s !== led) {
      const keep = legal.filter((c) => !isTC(c));
      return minBy(keep.length ? keep : legal, (c) => c.r).id;
    }

    const winners = legal.filter((c) => c.r > winning);
    const tenInTrick = r.trick.some((t) => isTC(t.card));
    const wantWin = !isTen || tenInTrick || (led === 'C' && un.some(isTC)) || legal.some(isTC);
    if (wantWin && winners.length) {
      if (last) return minBy(winners, (c) => c.r).id;
      const sure = winners.filter(topOfSuit);
      return (sure.length ? minBy(sure, (c) => c.r) : maxBy(winners, (c) => c.r)).id;
    }
    const keep = legal.filter((c) => !isTC(c));
    return minBy(keep.length ? keep : legal, (c) => c.r).id;
  }

  /* ---------- Rentz ---------- */

  function rentzMove(state, p, legal) {
    const r = state.round;
    const un = unseen(state, p);
    const playableCount = (rows, cards) => cards.filter((c) => R.rentzFits(rows, state.anchor, c)).length;
    return maxBy(legal, (c) => {
      const rows = JSON.parse(JSON.stringify(r.rows));
      const row = rows[c.s];
      if (!row) rows[c.s] = { lo: c.r, hi: c.r };
      else if (c.r < row.lo) row.lo = c.r;
      else row.hi = c.r;
      const rest = r.hands[p].filter((x) => x.id !== c.id);
      const mineNow = playableCount(rows, rest);
      const othersBefore = playableCount(r.rows, un);
      const othersAfter = playableCount(rows, un);
      return mineNow * 2 - (othersAfter - othersBefore) + Math.random() * 0.3;
    }).id;
  }

  const api = { chooseGame, chooseMove, contractAdvantage };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.RentzAI = api;
})(typeof window !== 'undefined' ? window : globalThis);
