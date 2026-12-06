// Plays full bot-only games for every table size to check the engine never gets stuck.
// Run: node test/simulate.js
const R = require('../js/engine.js');
const AI = require('../js/ai.js');

function playGame(n, mode) {
  const players = Array.from({ length: n }, (_, i) => ({ name: 'Bot ' + i }));
  const s = R.newGame({ players, mode });
  let guard = 0;
  while (!s.over) {
    if (++guard > 100000) throw new Error('stuck');
    const r = s.round;
    if (r.phase === 'choose') R.chooseGame(s, AI.chooseGame(s, r.chooser), Math.random() < 0.1);
    else if (r.phase === 'play') {
      if (r.awaitingResolve) { R.resolveTrick(s); continue; }
      const id = AI.chooseMove(s, r.turn);
      if (id == null) R.pass(s, r.turn); else R.playCard(s, r.turn, id);
    } else R.nextRound(s);
  }
  if (s.history.length !== s.totalRounds) throw new Error('round count');
  for (const p of s.players) if (mode === 'full' && p.chosen.length !== s.games.length) throw new Error('chosen');
  return s;
}

const totals = {};
for (const n of [3, 4, 5, 6]) for (const mode of ['full', 'quick']) {
  for (let k = 0; k < 30; k++) {
    const s = playGame(n, mode);
    for (const h of s.history) {
      const sum = h.deltas.reduce((a, b) => a + b, 0);
      (totals[h.game] = totals[h.game] || []).push(h.blind ? null : sum);
    }
  }
  console.log(`ok n=${n} ${mode}`);
}
for (const [g, v] of Object.entries(totals)) {
  const xs = v.filter((x) => x !== null);
  console.log(g.padEnd(9), 'avg round total', (xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(1));
}
