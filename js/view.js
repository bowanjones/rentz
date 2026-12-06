/* Rentz (Renț) — table renderer.
 * Draws whatever "view" it is given: the engine state as one seat sees it (other hands hidden)
 * plus who sits where. The same renderer is used for solo games and online rooms. It never
 * changes the game itself; taps are sent out through View.act(message). */
(function () {
  'use strict';
  const R = window.Rentz;
  const $ = (id) => document.getElementById(id);

  let V = null;   // current view
  let S = null;   // V.S (engine state, masked)

  /* ---------- helpers ---------- */
  const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const fmt = (v) => (v > 0 ? '+' + v : String(v));
  const game = (id) => R.GAME_BY_ID[id];
  const isMe = (p) => V && p === V.me;
  const bottom = () => (V.me >= 0 ? V.me : 0);
  const pname = (p) => (isMe(p) ? 'You' : S.players[p].name);
  const verb = (p, word) => (isMe(p) ? word : word + 's');
  const mySeat = () => (V.me >= 0 ? V.seats[V.me] : null);
  const amCaptain = () => !!(mySeat() && mySeat().captain === V.myId);
  const memberName = (seat, id) => { const m = seat.members.find((x) => x.id === id); return m ? m.name : '?'; };
  const remaining = (ms) => (ms == null ? null : Math.max(0, ms - (Date.now() - V._recv)));

  function cardHTML(c, extra = '', attrs = '') {
    const red = R.isRed(c) ? ' red' : '';
    const rank = R.RANK_LABEL[c.r];
    const sym = R.SUIT_SYMBOL[c.s];
    return `<div class="card${red} ${extra}" data-id="${c.id}" ${attrs} aria-label="${rank} of ${R.SUIT_NAME[c.s]}">
      <span class="corner tl">${rank}<i>${sym}</i></span>
      <span class="pip">${sym}</span>
      <span class="corner br">${rank}<i>${sym}</i></span>
    </div>`;
  }
  const backHTML = (extra = '') => `<div class="card back ${extra}"></div>`;

  function toast(msg, ms = 1800) {
    const t = $('toast');
    t.innerHTML = msg;
    t.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.remove('show'), ms);
  }

  function setHTML(el, html) {
    if (el._html === html) return;
    el._html = html;
    el.innerHTML = html;
  }

  /* ---------- seat layout ---------- */
  const SEAT_POS = {
    3: [[16, 18], [84, 18]],
    4: [[9, 42], [50, 10], [91, 42]],
    5: [[9, 50], [28, 10], [72, 10], [91, 50]],
    6: [[8, 58], [19, 13], [50, 8], [81, 13], [92, 58]]
  };
  function seatPos(p) {
    const k = (p - bottom() + S.n) % S.n;
    if (k === 0) return V.me >= 0 ? [50, 96] : [50, 86];
    const [x, y] = SEAT_POS[S.n][k - 1];
    return window.innerWidth < 640 ? [Math.min(88, Math.max(12, x)), Math.min(y, 10 + Math.abs(50 - x) * 0.4)] : [x, y];
  }

  /* ---------- show a new view ---------- */
  let ev = null; // what we saw last time, to spot events (trick taken, someone went out…)

  function show(nv) {
    V = nv;
    V._recv = Date.now();
    S = V.S;
    if (S && S.over) { ev = null; clearTable(); showGameOverPanel(); return; }
    if (!S || !S.round) { ev = null; clearTable(); return; }
    detectEvents();
    render();
    panels();
  }

  function clearTable() {
    for (const id of ['seats', 'trickArea', 'rentzBoard', 'me', 'hand', 'roundInfo', 'teamNote']) { $(id).innerHTML = ''; $(id)._html = null; $(id)._key = null; }
    hidePanel();
  }

  function detectEvents() {
    const r = S.round;
    const now = { game: V.gameId, round: S.roundIndex, trickNo: r.trickNo, finished: r.finished.length, phase: r.phase };
    if (ev && ev.game === now.game && ev.round === now.round) {
      if (now.trickNo > ev.trickNo && r.lastTrick) popPoints(r.lastTrick.winner, r.lastTrick.pts, COLLECT_MS * 0.4);
      if (r.game && game(r.game).type === 'shed') {
        for (let i = ev.finished; i < now.finished; i++) {
          popPoints(r.finished[i], R.PTS.rentzStep * (S.n - i), (i - ev.finished) * 350, false);
        }
      }
      if (ev.phase === 'choose' && now.phase !== 'choose' && r.game) {
        toast(`<b>${esc(pname(r.chooser))}</b> chose <b>${esc(game(r.game).name)}</b>${r.blind ? ' — blind ×2!' : ''}`);
      }
    }
    ev = now;
  }

  function render() {
    renderInfo();
    renderSeats();
    renderCenter();
    renderMe();
    renderHand();
    document.body.dataset.game = S.round.game || '';
  }

  function renderInfo() {
    const r = S.round;
    const g = r.game ? game(r.game) : null;
    setHTML($('roundInfo'), `
      <span class="round-no">Round ${S.roundIndex + 1}/${S.totalRounds}</span>
      ${g ? `<span class="game-tag ${g.kind}">${esc(g.name)} <em>${esc(g.ro)}</em>${r.blind ? ' <b class="blind">BLIND ×2</b>' : ''}</span>`
          : `<span class="game-tag">${esc(pname(r.chooser))} ${isMe(r.chooser) ? 'choose' : V.seats[r.chooser] && V.seats[r.chooser].members.length > 1 ? 'are choosing' : 'is choosing'}…</span>`}
      ${g && g.type === 'shed' ? `<span class="anchor-tag">Anchor: ${R.RANK_LABEL[S.anchor]}</span>` : ''}`);
  }

  function seatStats(p) {
    const r = S.round;
    if (!r.game) return '';
    const g = game(r.game);
    if (g.type === 'shed') {
      const place = r.finished.indexOf(p);
      return place >= 0 ? `<span class="chip gold">#${place + 1} out</span>` : '';
    }
    const pens = r.taken[p].filter((c) => {
      if (g.id === 'king') return R.isKH(c);
      if (g.id === 'queens') return R.isQ(c);
      if (g.id === 'diamonds') return R.isD(c);
      if (g.id === 'totals') return R.isKH(c) || R.isQ(c) || R.isD(c);
      if (g.id === 'ten') return R.isTC(c);
      return false;
    });
    const MAX = 3;
    const shown = pens.length > MAX + 1 ? pens.slice(-MAX) : pens;
    return `<span class="chip">${r.tricksWon[p]} trick${r.tricksWon[p] === 1 ? '' : 's'}</span>` +
      (shown.length < pens.length ? `<span class="chip">+${pens.length - shown.length}</span>` : '') +
      shown.map((c) => `<span class="chip mini${R.isRed(c) ? ' red' : ''}">${R.label(c)}</span>`).join('');
  }

  /** Connection / autoplay status for a seat (online games). */
  function seatStatus(p) {
    const seat = V.seats[p];
    if (!seat || !seat.members.length) return '';
    const t = remaining(seat.timer);
    if (t != null) return `<span class="chip warn">⏳ ${Math.ceil(t / 1000)}s</span>`;
    if (seat.away) return '<span class="chip">🤖 autoplay</span>';
    if (!seat.members.some((m) => m.connected)) return '<span class="chip">offline</span>';
    return '';
  }

  function teamLine(p) {
    const seat = V.seats[p];
    if (!seat || seat.members.length < 2) return '';
    return `<div class="team">${seat.members.map((m) =>
      `<span class="${m.connected ? '' : 'off'}">${m.id === seat.captain ? '★' : ''}${esc(m.name)}</span>`).join(' · ')}</div>`;
  }

  function shownScore(p) {
    return S.players[p].score - (S.round.phase === 'done' ? pendingPts[p] || 0 : 0);
  }

  function roundPts(p) {
    const r = S.round;
    if (!r.game) return '';
    if (r.phase === 'done') {
      const d = r.deltas[p] - (pendingPts[p] || 0);
      return d ? `<span class="rpts ${d < 0 ? 'neg' : 'pos'}">${fmt(d)}</span>` : '';
    }
    if (game(r.game).type === 'shed') return '';
    const v = r.points[p] - (pendingPts[p] || 0);
    return v ? `<span class="rpts ${v < 0 ? 'neg' : 'pos'}">${fmt(v)}</span>` : '';
  }

  function renderSeats() {
    const r = S.round;
    const box = $('seats');
    const key = S.n + '/' + V.me;
    if (box._key !== key) {
      box._key = key;
      box.innerHTML = '';
      for (let p = 0; p < S.n; p++) {
        if (p === V.me) continue;
        const el = document.createElement('div');
        el.className = 'seat';
        el.dataset.p = p;
        el.innerHTML = '<div class="fan"></div><div class="plate"></div><div class="bubble-slot"></div>';
        box.appendChild(el);
      }
    }
    for (const el of box.children) {
      const p = +el.dataset.p;
      const [x, y] = seatPos(p);
      el.style.left = x + '%';
      el.style.top = y + '%';
      el.classList.toggle('active', (r.turn === p && r.phase === 'play') || (r.phase === 'choose' && r.chooser === p));
      const seat = V.seats[p];
      el.classList.toggle('gone', !!(seat && seat.members.length && !seat.members.some((m) => m.connected)));
      const cards = r.hands[p].length;
      setHTML(el.children[0], Array.from({ length: cards }, (_, i) => `<div class="mini-back" style="--i:${i - (cards - 1) / 2}"></div>`).join(''));
      setHTML(el.children[1], `
        <div class="pname">${esc(S.players[p].name)}${r.chooser === p ? ' <span class="crown" title="Chose this round">♛</span>' : ''}</div>
        ${teamLine(p)}
        <div class="pscore">${shownScore(p)} ${roundPts(p)}</div>
        <div class="pstats">${seatStats(p)}${seatStatus(p)}</div>`);
      const passed = r.phase === 'play' && r.lastAction && r.lastAction.pass && r.lastAction.p === p;
      setHTML(el.children[2], passed ? '<div class="bubble">Pass</div>' : '');
    }
  }

  function renderCenter() {
    const r = S.round;
    const shed = r.game && game(r.game).type === 'shed';
    $('trickArea').classList.toggle('hidden', !!shed);
    $('rentzBoard').classList.toggle('hidden', !shed);
    if (shed) renderRentzBoard();
    else renderTrick();
  }

  /* ---------- trick animations ---------- */
  let lastClickRect = null;
  const COLLECT_MS = 800;
  const pendingPts = {};
  let pops = 0;

  function seatVector(p) {
    const area = $('trickArea').getBoundingClientRect();
    const cx = area.left + area.width / 2;
    const cy = area.top + area.height / 2;
    let rect;
    if (isMe(p)) rect = lastClickRect || $('hand').getBoundingClientRect();
    else {
      const el = $('seats').querySelector(`.seat[data-p="${p}"] .plate`);
      rect = el ? el.getBoundingClientRect() : area;
    }
    return { x: rect.left + rect.width / 2 - cx, y: rect.top + rect.height / 2 - cy };
  }

  function slotOffset(p) {
    const tw = parseFloat(getComputedStyle($('trickArea')).getPropertyValue('--tw')) || 90;
    const th = tw * 1.42;
    const [x, y] = seatPos(p);
    const area = $('trickArea').getBoundingClientRect();
    const a = Math.atan2((y - 50) * area.height, (x - 50) * area.width);
    return { x: Math.cos(a) * tw * 1.2, y: Math.sin(a) * th * 0.66 };
  }

  function scoreEl(p) {
    if (isMe(p)) return $('me').querySelector('.pscore');
    return $('seats').querySelector(`.seat[data-p="${p}"] .pscore`);
  }

  function flashSeat(p) {
    const el = isMe(p) ? $('me') : $('seats').querySelector(`.seat[data-p="${p}"] .plate`);
    if (!el) return;
    el.classList.remove('got');
    void el.offsetWidth;
    el.classList.add('got');
  }

  /** A "+20" / "−60" bubble that pops up mid-table, then flies into p's score. */
  function popPoints(p, v, wait = 0, holdScore = true) {
    if (!v) return;
    if (holdScore) pendingPts[p] = (pendingPts[p] || 0) + v;
    pops++;
    const area = $('trickArea').getBoundingClientRect();
    const sx = area.left + area.width / 2;
    const sy = area.top + area.height / 2;
    const el = document.createElement('div');
    el.className = 'pop ' + (v < 0 ? 'neg' : 'pos');
    el.textContent = fmt(v);
    el.style.left = sx + 'px';
    el.style.top = sy + 'px';
    el.style.opacity = 0;
    document.body.appendChild(el);
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      el.remove();
      pops--;
      if (holdScore) { pendingPts[p] -= v; if (!pendingPts[p]) delete pendingPts[p]; }
      if (S && S.round) {
        render();
        panels();
        const sc = scoreEl(p);
        if (sc) { sc.classList.remove('bump'); void sc.offsetWidth; sc.classList.add('bump'); }
      }
    };
    setTimeout(() => {
      const target = S && S.round && scoreEl(p);
      if (!target || !el.animate) return finish();
      const t = target.getBoundingClientRect();
      const dx = t.left + t.width / 2 - sx;
      const dy = t.top + t.height / 2 - sy;
      const a = el.animate([
        { transform: 'translate(-50%, -50%) scale(.3)', opacity: 0 },
        { transform: 'translate(-50%, -50%) scale(1.2)', opacity: 1, offset: 0.14 },
        { transform: 'translate(-50%, -50%) scale(1)', opacity: 1, offset: 0.5 },
        { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(.4)`, opacity: 0.85 }
      ], { duration: 1250, easing: 'ease-in-out', fill: 'forwards' });
      a.onfinish = finish;
      setTimeout(finish, 1400); // never depend on an animation finishing (background tabs pause them)
    }, wait);
  }

  function renderTrick() {
    const area = $('trickArea');
    const r = S.round;
    const trick = r.phase === 'play' ? r.trick : [];
    const ids = new Set(trick.map((t) => t.card.id));

    const current = [...area.querySelectorAll('.tcard:not(.leaving)')];
    const gone = current.filter((el) => !ids.has(el.dataset.id));
    if (gone.length) {
      const lt = r.lastTrick;
      const won = lt && lt.trick.some((t) => t.card.id === gone[0].dataset.id);
      const to = won ? seatVector(lt.winner) : { x: 0, y: 0 };
      gone.forEach((el, i) => {
        const ox = parseFloat(el.dataset.ox) || 0;
        const oy = parseFloat(el.dataset.oy) || 0;
        el.style.setProperty('--gx', -ox + (i - gone.length / 2) * 6 + 'px');
        el.style.setProperty('--gy', -oy + 'px');
        el.style.setProperty('--tx', to.x - ox + 'px');
        el.style.setProperty('--ty', to.y - oy + 'px');
        el.classList.remove('arriving', 'winning');
        el.classList.add('leaving');
        setTimeout(() => el.remove(), COLLECT_MS + 50);
      });
      if (won) setTimeout(() => flashSeat(lt.winner), COLLECT_MS - 150);
    }

    const w = R.currentTrickWinner(S);
    trick.forEach((t, i) => {
      let el = area.querySelector(`.tcard[data-id="${t.card.id}"]:not(.leaving)`);
      const slot = slotOffset(t.p);
      if (!el) {
        el = document.createElement('div');
        el.className = 'tcard arriving';
        el.dataset.id = t.card.id;
        el.innerHTML = cardHTML(t.card) + `<span class="tname">${esc(pname(t.p))}</span>`;
        const from = seatVector(t.p);
        el.style.setProperty('--fx', from.x - slot.x + 'px');
        el.style.setProperty('--fy', from.y - slot.y + 'px');
        area.appendChild(el);
      }
      el.dataset.ox = slot.x;
      el.dataset.oy = slot.y;
      el.style.left = `calc(50% + ${slot.x}px)`;
      el.style.top = `calc(50% + ${slot.y}px)`;
      el.style.zIndex = i + 1;
      el.classList.toggle('winning', t.p === w);
      el.classList.toggle('lead', i === 0);
    });
    lastClickRect = null;

    const hint = r.phase === 'play' && !trick.length && r.trickNo === 0 ? `${esc(pname(r.leader))} ${verb(r.leader, 'lead')}` : '';
    let hintEl = area.querySelector('.center-hint');
    if (!hintEl) { hintEl = document.createElement('div'); hintEl.className = 'center-hint'; area.appendChild(hintEl); }
    setHTML(hintEl, hint);
  }

  function renderRentzBoard() {
    const r = S.round;
    const lo = R.lowRank(S.n);
    const last = r.lastAction && r.lastAction.card ? r.lastAction.card.id : null;
    setHTML($('rentzBoard'), R.SUITS.map((s) => {
      const row = r.rows[s];
      const red = s === 'H' || s === 'D' ? ' red' : '';
      let cells = '';
      for (let rank = lo; rank <= 14; rank++) {
        const placed = row && rank >= row.lo && rank <= row.hi;
        const c = R.card(s, rank);
        if (placed) cells += cardHTML(c, 'tiny' + (c.id === last ? ' last' : ''));
        else cells += `<div class="slot${rank === S.anchor ? ' anchor' : ''}">${R.RANK_LABEL[rank]}</div>`;
      }
      return `<div class="rrow"><span class="rsuit${red}">${R.SUIT_SYMBOL[s]}</span><div class="rcells">${cells}</div></div>`;
    }).join(''));
  }

  /* ---------- your own row and hand ---------- */
  function renderMe() {
    const r = S.round;
    const note = $('teamNote');
    note.classList.toggle('hidden', !V.online);
    if (V.me < 0) {
      setHTML($('me'), '<span class="pname">👀 Watching</span><span class="muted small">Open <b>Room</b> to take a seat</span>');
      setHTML(note, '');
      $('me').classList.remove('active');
      return;
    }
    const p = V.me;
    const seat = mySeat();
    const ourTurn = (r.phase === 'play' && r.turn === p) || (r.phase === 'choose' && r.chooser === p);
    const label = !ourTurn ? '' : r.phase === 'choose' ? 'Choose a game' : (amCaptain() || seat.members.length < 2 ? 'Your turn' : "Your team's turn");
    setHTML($('me'), `<span class="pname">${esc(S.players[p].name)}${r.chooser === p ? ' <span class="crown">♛</span>' : ''}</span>
      <span class="pscore">${shownScore(p)} ${roundPts(p)}</span>
      <span class="pstats">${seatStats(p)}</span>
      <span class="your-turn${label ? '' : ' off'}">${label || 'Your turn'}</span>`);
    $('me').classList.toggle('active', ourTurn);

    let msg = '';
    if (seat.members.length > 1) {
      msg = amCaptain()
        ? '★ You have the final say this round. Your teammates\' suggestions show on the cards.'
        : `★ <b>${esc(memberName(seat, seat.captain))}</b> has the final say this round. Tap a card to suggest it.`;
    }
    setHTML(note, msg);
  }

  function renderHand() {
    const r = S.round;
    const el = $('hand');
    if (V.me < 0) { setHTML(el, ''); el._key = null; return; }
    const p = V.me;
    const hand = r.hands[p];
    const seat = mySeat();
    const hidden = r.phase === 'choose' && r.chooser === p && S.blindAllowed && !seat.peeked;
    const key = (hidden ? 'B:' : '') + hand.map((c) => c.id).join(',');
    const dealKey = V.gameId + ':' + S.roundIndex;
    const dealt = el._deal !== dealKey;

    if (el._key !== key || dealt) {
      const before = {};
      for (const c of el.children) if (c.dataset.id) before[c.dataset.id] = c.getBoundingClientRect().left;
      el._key = key;
      el._deal = dealKey;
      el._html = null;
      el.innerHTML = hidden ? hand.map(() => backHTML()).join('') : hand.map((c) => cardHTML(c)).join('');
      el.classList.toggle('face-down', hidden);
      if (dealt) {
        [...el.children].forEach((c, i) => { c.classList.add('dealing'); c.style.animationDelay = i * 45 + 'ms'; });
      } else {
        for (const c of el.children) {
          const b = before[c.dataset.id];
          if (b == null) continue;
          const dx = b - c.getBoundingClientRect().left;
          if (!dx) continue;
          c.style.transition = 'none';
          c.style.transform = `translateX(${dx}px)`;
          requestAnimationFrame(() => requestAnimationFrame(() => { c.style.transition = ''; c.style.transform = ''; }));
        }
      }
    }
    if (hidden) {
      if (!el.querySelector('.peek-overlay')) el.insertAdjacentHTML('beforeend', '<button class="peek-overlay">👀 Show my cards</button>');
      return;
    }
    const myTurn = r.phase === 'play' && r.turn === p;
    const legal = myTurn ? new Set(R.legalMoves(S, p).map((c) => c.id)) : null;
    const sugg = seat.sugg || {};
    for (const c of el.querySelectorAll('.card')) {
      const ok = myTurn && legal.has(c.dataset.id);
      c.classList.toggle('playable', ok);
      c.classList.toggle('dim', myTurn && !ok);
      if (ok) { c.tabIndex = 0; c.setAttribute('role', 'button'); } else { c.removeAttribute('tabindex'); c.removeAttribute('role'); }
      const names = sugg[c.dataset.id];
      let tag = c.querySelector('.sugg-tag');
      if (names && names.length) {
        if (!tag) { tag = document.createElement('span'); tag.className = 'sugg-tag'; c.appendChild(tag); }
        tag.textContent = names.join(', ');
        c.classList.add('suggested');
      } else if (tag) { tag.remove(); c.classList.remove('suggested'); }
    }
    // Rentz: nothing fits, the table passes for you.
    if (myTurn && game(r.game).type === 'shed' && !legal.size) {
      const k = dealKey + ':' + r.played.length;
      if (renderHand._passKey !== k) { renderHand._passKey = k; toast('No card fits, so you pass', 1100); }
    }
  }

  function onHandClick(e) {
    if (!V || V.me < 0 || !S || !S.round) return;
    if (e.target.closest('.peek-overlay, .card.back')) return act({ t: 'peek' });
    const el = e.target.closest('.card.playable');
    if (!el) return;
    if (amCaptain() || mySeat().members.length < 2) {
      lastClickRect = el.getBoundingClientRect();
      act({ t: 'play', card: el.dataset.id });
    } else {
      act({ t: 'suggest', card: el.dataset.id });
    }
  }

  /* ---------- panels inside the table ---------- */
  function showPanel(html) {
    setHTML($('panel'), html);
    $('panel').classList.remove('hidden');
  }
  function hidePanel() { $('panel').classList.add('hidden'); setHTML($('panel'), ''); }

  function panels() {
    const r = S.round;
    if (S.over) return showGameOverPanel();
    if (r.phase === 'choose' && r.chooser === V.me) return showChoosePanel();
    if (r.phase === 'done') {
      if (pops) { clearTimeout(panels._t); panels._t = setTimeout(() => S && S.round && S.round.phase === 'done' && panels(), 300); return; }
      return showRoundSummary();
    }
    hidePanel();
  }

  function showChoosePanel() {
    const p = V.me;
    const seat = mySeat();
    const avail = new Set(R.availableGames(S, p));
    const blindOpen = S.blindAllowed && !seat.peeked;
    const gs = seat.gsugg || {};
    const tiles = S.games.map((id) => {
      const g = game(id);
      const ok = avail.has(id);
      const who = gs[id] && gs[id].length ? `<span class="sugg-tag">${esc(gs[id].join(', '))}</span>` : '';
      return `<button class="game-tile ${g.kind}${who ? ' suggested' : ''}" data-game="${id}" ${ok ? '' : 'disabled'}>
        <span class="gi">${g.icon}</span>
        <span class="gn">${esc(g.name)}</span>
        <span class="gro">${esc(g.ro)}</span>
        <span class="gs">${ok ? esc(g.short) : 'already played'}</span>${who}
      </button>`;
    }).join('');
    const captainNote = seat.members.length > 1 && !amCaptain()
      ? `<p class="muted"><b>${esc(memberName(seat, seat.captain))}</b> makes the final pick. Tap a game to suggest it.</p>` : '';
    showPanel(`
      <h2>Choose a game</h2>
      ${captainNote}
      ${blindOpen
        ? `<div class="peek-row"><button class="primary" data-act="peek">👀 Look at my cards</button>
            <span class="muted">…or feeling lucky? Pick a game <b>without looking</b> to play <b class="blind">BLIND ×2</b></span></div>`
        : '<p class="muted">Pick the contract that suits your hand.</p>'}
      <div class="game-grid">${tiles}</div>`);
  }

  function showRoundSummary() {
    const r = S.round;
    const g = game(r.game);
    const order = S.players.map((p, i) => i).sort((a, b) => r.deltas[b] - r.deltas[a]);
    const rows = order.map((p) => `<tr class="${isMe(p) ? 'me-row' : ''}">
      <td>${esc(S.players[p].name)}${p === r.chooser ? ' ♛' : ''}</td>
      <td class="${r.deltas[p] < 0 ? 'neg' : r.deltas[p] > 0 ? 'pos' : ''}">${fmt(r.deltas[p])}</td>
      <td>${S.players[p].score}</td></tr>`).join('');
    const isLast = S.roundIndex + 1 >= S.totalRounds;
    const left = remaining(V.nextIn);
    const countdown = left != null ? `<p class="muted center-text">${isLast ? 'Final results' : 'Next round'} in ${Math.ceil(left / 1000)}s</p>` : '';
    const button = V.canNext
      ? `<button class="primary" data-act="next">${isLast ? 'See final results' : left != null ? 'Start now' : 'Next round'}</button>`
      : (left == null ? '<p class="muted">Waiting for the host…</p>' : '');
    showPanel(`
      <h2>${esc(g.name)} <span class="muted">· ${esc(g.ro)}</span></h2>
      ${r.blind ? `<p class="blind-note">${esc(pname(r.chooser))} played blind, so that score was doubled.</p>` : ''}
      <table class="sum"><thead><tr><th>Player</th><th>Round</th><th>Total</th></tr></thead><tbody>${rows}</tbody></table>
      ${countdown}${button}`);
  }

  function showGameOverPanel() {
    const st = R.standings(S);
    const won = st[0].index === V.me;
    const buttons = V.canNext
      ? `<button class="primary block" data-act="again">Play again</button>
         <button class="ghost block" data-act="menu">${V.online ? 'Back to the room' : 'Change settings'}</button>`
      : '<p class="muted center-text">Waiting for the host to start another game…</p>';
    showPanel(`<h2>${won ? '🏆 You win!' : `${esc(st[0].name)} wins`}</h2>
      <ol class="podium">${st.map((p) => `<li class="${p.index === V.me ? 'me-row' : ''}"><span>${esc(p.name)}</span><b>${p.score}</b></li>`).join('')}</ol>
      <details><summary>Full score sheet</summary>${scoresHTML()}</details>
      ${buttons}`);
  }

  function scoresHTML() {
    if (!S) return '<p class="muted">No game yet.</p>';
    const head = S.players.map((p) => `<th>${esc(p.name)}</th>`).join('');
    const body = S.history.map((hh) => `<tr>
      <td>${hh.round}</td><td>${esc(S.players[hh.chooser].name)}</td>
      <td>${esc(game(hh.game).name)}${hh.blind ? ' <b class="blind">×2</b>' : ''}</td>
      ${hh.deltas.map((d) => `<td class="${d < 0 ? 'neg' : d > 0 ? 'pos' : ''}">${fmt(d)}</td>`).join('')}</tr>`).join('');
    const foot = S.players.map((p) => `<th>${p.score}</th>`).join('');
    let grid = '';
    if (S.mode === 'full') {
      grid = `<h3>Contracts used</h3><div class="scroll"><table class="sheet grid"><thead><tr><th></th>${S.games.map((id) => `<th title="${esc(game(id).name)}">${game(id).icon}</th>`).join('')}</tr></thead><tbody>
        ${S.players.map((p) => `<tr><td>${esc(p.name)}</td>${S.games.map((id) => `<td>${p.chosen.includes(id) ? '✓' : ''}</td>`).join('')}</tr>`).join('')}
      </tbody></table></div>`;
    }
    return `<div class="scroll"><table class="sheet"><thead><tr><th>#</th><th>Chooser</th><th>Game</th>${head}</tr></thead>
      <tbody>${body || `<tr><td colspan="${3 + S.n}" class="muted">No rounds finished yet.</td></tr>`}</tbody>
      <tfoot><tr><th colspan="3">Total</th>${foot}</tr></tfoot></table></div>${grid}`;
  }

  /* ---------- wiring ---------- */
  function act(msg) { if (View.act) View.act(msg); }

  $('hand').addEventListener('click', onHandClick);
  $('hand').addEventListener('animationend', (e) => { e.target.classList.remove('dealing'); e.target.style.animationDelay = ''; });
  $('hand').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onHandClick(e); } });
  $('panel').addEventListener('click', (e) => {
    const b = e.target.closest('[data-act], .game-tile:not([disabled])');
    if (!b) return;
    if (b.dataset.act) return act({ t: b.dataset.act });
    act({ t: amCaptain() || mySeat().members.length < 2 ? 'choose' : 'gsuggest', game: b.dataset.game });
  });
  window.addEventListener('resize', () => { clearTimeout(render._t); render._t = setTimeout(() => S && S.round && render(), 120); });
  // Countdowns (autoplay timers, next round) tick on their own between updates.
  setInterval(() => {
    if (!V || !S || !S.round) return;
    const ticking = V.nextIn != null || V.seats.some((s) => s.timer != null);
    if (!ticking) return;
    renderSeats();
    if (S.round.phase === 'done' && !pops) showRoundSummary();
  }, 500);

  const View = { show, act: null, toast, scoresHTML, esc, current: () => V, hidePanel, clear: () => { V = null; S = null; ev = null; clearTable(); } };
  window.RentzView = View;
})();
