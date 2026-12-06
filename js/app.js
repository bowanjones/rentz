/* Rentz (Renț) — game host, menus and online rooms.
 *
 * One device is always the "host": it owns the real game state, runs the bots and the turn
 * timers, and hands every person a view with only their own seat's cards. In a solo game the
 * host is just this page. In an online room the host's page also relays views to friends over
 * PeerJS (WebRTC, no server of our own), and friends send back their taps.
 *
 * Seats vs people: the table has 3–6 seats (one deck can't deal 8 cards to more). Up to 10
 * people can sit in them: several people at one seat play as a team. Teammates see the same
 * hand and suggest cards; the captain (★, rotates every round) makes the final call. Anyone
 * else can watch.
 */
(function () {
  'use strict';
  const R = window.Rentz;
  const AI = window.RentzAI;
  const View = window.RentzView;
  const { esc, toast } = View;
  const $ = (id) => document.getElementById(id);

  const params = new URLSearchParams(location.search);
  // ?dev=name keeps a separate identity/storage per tab, so one browser can test a room alone.
  const NS = 'rentz.' + (params.get('dev') ? params.get('dev').replace(/\W/g, '') + '.' : '');
  const K = { settings: NS + 'settings.v1', stats: NS + 'stats.v1', local: NS + 'save.v2', oldLocal: NS + 'save.v1', host: NS + 'host.v2', guest: NS + 'guest.v1', id: NS + 'client.v1' };

  const BOT_NAMES = ['Ana', 'Mihai', 'Ioana', 'Radu', 'Elena', 'Vlad', 'Sorin', 'Maria'];
  const SPEEDS = { slow: 1000, normal: 650, fast: 320 };
  const MAX_SEATED = 10;
  const MAX_PEOPLE = 16;
  const AWAY_CHOICES = [0, 5, 10, 20, 30, 60];
  const NEXT_ROUND_MS = 15000;
  const PEER_PREFIX = 'rentz-bdi-v1-';
  const PEERJS_URL = 'https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js';

  /* ---------- storage ---------- */
  function loadJSON(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) || fallback; } catch { return fallback; }
  }
  function saveJSON(key, v) {
    try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* private mode */ }
  }
  const settings = Object.assign({
    name: 'You', players: 4, mode: 'full', games: R.GAMES.map((g) => g.id),
    anchor: 11, blindAllowed: true, speed: 'normal', awaySec: 10, roomMode: 'quick'
  }, loadJSON(K.settings, {}));
  const saveSettings = () => saveJSON(K.settings, settings);

  let myId = localStorage.getItem(K.id);
  if (!myId) { myId = Math.random().toString(36).slice(2, 12); localStorage.setItem(K.id, myId); }

  const cleanName = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 14) || 'Player';
  const myName = () => cleanName(settings.name && settings.name !== 'You' ? settings.name : 'Player');

  /* ====================================================================
   * HOST — owns the game. Used for solo games and for hosting a room.
   * ==================================================================== */
  let H = null;          // host state
  let timer = null;
  let cooldown = 0;
  let paused = false;

  function newHost(opts) {
    const n = opts.seats;
    const bots = R.shuffle(BOT_NAMES.slice());
    return {
      gameId: Math.random().toString(36).slice(2, 8),
      online: !!opts.room,
      room: opts.room || null,
      hostId: myId,
      phase: 'lobby',
      cfg: {
        seats: n, mode: opts.mode, games: opts.games, anchor: opts.anchor,
        blindAllowed: opts.blindAllowed, speed: opts.speed, awaySec: opts.awaySec
      },
      seats: Array.from({ length: 6 }, (_, i) => ({ members: [], botName: bots[i], away: false, awayUntil: null, peeked: false, sugg: {}, gsugg: {} })),
      clients: { [myId]: { name: myName(), connected: true } },
      S: null,
      nextAt: null
    };
  }

  const delay = () => SPEEDS[H.cfg.speed] || SPEEDS.normal;
  const seatOf = (cid) => H.seats.findIndex((s, i) => i < H.cfg.seats && s.members.includes(cid));
  const connected = (cid) => !!(H.clients[cid] && H.clients[cid].connected);
  const seatedCount = () => H.seats.slice(0, H.cfg.seats).reduce((k, s) => k + s.members.length, 0);

  function captain(p) {
    const mem = H.seats[p].members;
    if (!mem.length) return null;
    const start = H.S ? H.S.roundIndex % mem.length : 0;
    for (let k = 0; k < mem.length; k++) {
      const id = mem[(start + k) % mem.length];
      if (connected(id)) return id;
    }
    return mem[start % mem.length];
  }
  const isBotSeat = (p) => H.seats[p].members.length === 0;
  const isAbsent = (p) => !isBotSeat(p) && !H.seats[p].members.some(connected);

  function seatName(p) {
    const names = H.seats[p].members.map((id) => H.clients[id] ? H.clients[id].name : 'Player');
    if (!names.length) return H.online ? H.seats[p].botName + ' 🤖' : H.seats[p].botName;
    if (names.length === 1) return names[0];
    if (names.length === 2) return names.join(' & ');
    return names.slice(0, -1).join(', ') + ' & ' + names[names.length - 1];
  }

  function syncNames() {
    // computer players never share a name with a real person (or each other)
    const humans = new Set(Object.values(H.clients).map((c) => c.name.toLowerCase()));
    const used = new Set();
    H.seats.forEach((s, i) => {
      if (i >= H.cfg.seats || s.members.length) return;
      if (humans.has(s.botName.toLowerCase()) || used.has(s.botName)) {
        s.botName = BOT_NAMES.find((b) => !humans.has(b.toLowerCase()) && !used.has(b) && !H.seats.some((x, j) => j < H.cfg.seats && !x.members.length && x.botName === b)) || s.botName;
      }
      used.add(s.botName);
    });
    if (!H.S) return;
    H.S.players.forEach((pl, p) => { pl.name = seatName(p); pl.human = !isBotSeat(p); });
  }

  function startGame() {
    const n = H.cfg.seats;
    H.S = R.newGame({
      players: Array.from({ length: n }, (_, p) => ({ name: seatName(p), human: !isBotSeat(p) })),
      mode: H.cfg.mode, games: H.cfg.games, anchor: H.cfg.anchor, blindAllowed: H.cfg.blindAllowed
    });
    H.gameId = Math.random().toString(36).slice(2, 8);
    H.phase = 'game';
    H.nextAt = null;
    resetSeatRound();
    syncNames();
    View.hidePanel();
    step();
  }

  function resetSeatRound() {
    for (const s of H.seats) { s.peeked = false; s.sugg = {}; s.gsugg = {}; s.awayUntil = null; }
  }

  function afterMove() {
    for (const s of H.seats) { s.awayUntil = null; s.sugg = {}; s.gsugg = {}; }
  }

  function schedule(fn, ms) {
    clearTimeout(timer);
    timer = setTimeout(fn, Math.max(0, ms));
  }

  /** The whole game loop: look at the state, publish it, and schedule what happens next. */
  function step() {
    clearTimeout(timer);
    if (!H) return;
    saveHost();
    publish();
    if (paused || H.phase !== 'game' || !H.S || H.S.over) return;
    const S = H.S;
    const r = S.round;

    if (r.phase === 'choose') {
      const p = r.chooser;
      const botChoose = () => { R.chooseGame(S, AI.chooseGame(S, p), false); afterMove(); step(); };
      if (isBotSeat(p)) return schedule(botChoose, delay() * 1.6);
      if (isAbsent(p)) return awayWait(p, botChoose);
      return;
    }

    if (r.phase === 'done') {
      if (!H.online) return; // solo: wait for the Next button
      if (!H.nextAt) H.nextAt = Date.now() + NEXT_ROUND_MS;
      publish();
      return schedule(nextRound, H.nextAt - Date.now());
    }

    if (r.awaitingResolve) {
      return schedule(() => { R.resolveTrick(S); cooldown = 800; step(); }, delay() * 1.9);
    }

    const p = r.turn;
    const g = R.GAME_BY_ID[r.game];
    const botMove = () => {
      const id = AI.chooseMove(S, p);
      if (id == null) R.pass(S, p); else R.playCard(S, p, id);
      afterMove();
      step();
    };
    const wait = delay() + cooldown;
    cooldown = 0;
    if (isBotSeat(p)) return schedule(botMove, wait);
    if (g.type === 'shed' && R.legalMoves(S, p).length === 0) {
      return schedule(() => { R.pass(S, p); afterMove(); step(); }, delay() * 1.4 + wait - delay());
    }
    if (isAbsent(p)) return awayWait(p, botMove, wait);
  }

  /** Everyone at seat p is offline: give them awaySec to come back, then a bot plays for them. */
  function awayWait(p, fn, minWait = 0) {
    const seat = H.seats[p];
    const sec = H.cfg.awaySec;
    if (seat.away || !sec) {
      seat.away = true;
      return schedule(fn, Math.max(minWait, delay()));
    }
    if (!seat.awayUntil) { seat.awayUntil = Date.now() + sec * 1000; publish(); }
    schedule(() => { seat.away = true; seat.awayUntil = null; fn(); }, seat.awayUntil - Date.now());
  }

  function nextRound() {
    if (!H.S || !H.S.round || H.S.round.phase !== 'done') return;
    R.nextRound(H.S);
    H.nextAt = null;
    resetSeatRound();
    if (H.S.over) recordResult();
    step();
  }

  function recordResult() {
    if (H._recorded === H.gameId) return;
    H._recorded = H.gameId;
    const me = seatOf(myId);
    if (me < 0) return;
    const st = R.standings(H.S);
    const stats = loadJSON(K.stats, { played: 0, won: 0 });
    stats.played++;
    if (st[0].index === me) stats.won++;
    saveJSON(K.stats, stats);
  }

  /** Apply a tap from person cid (this page or a friend). Everything is checked here. */
  function applyAction(cid, msg) {
    if (!H || !msg || typeof msg.t !== 'string') return;
    const isHost = cid === myId;
    const S = H.S;
    const r = S && S.round;
    const p = seatOf(cid);
    switch (msg.t) {
      case 'play': {
        if (!r || r.phase !== 'play' || r.turn !== p || captain(p) !== cid) return;
        if (!R.legalMoves(S, p).some((c) => c.id === msg.card)) return;
        R.playCard(S, p, msg.card);
        afterMove();
        return step();
      }
      case 'suggest': {
        if (!r || p < 0 || typeof msg.card !== 'string') return;
        const s = H.seats[p].sugg;
        if (s[cid] === msg.card) delete s[cid]; else s[cid] = msg.card;
        return publish();
      }
      case 'choose': {
        if (!r || r.phase !== 'choose' || r.chooser !== p || captain(p) !== cid) return;
        if (!R.availableGames(S, p).includes(msg.game)) return;
        R.chooseGame(S, msg.game, H.cfg.blindAllowed && !H.seats[p].peeked);
        H.seats[p].peeked = true;
        afterMove();
        return step();
      }
      case 'gsuggest': {
        if (!r || r.phase !== 'choose' || r.chooser !== p || typeof msg.game !== 'string') return;
        const s = H.seats[p].gsugg;
        if (s[cid] === msg.game) delete s[cid]; else s[cid] = msg.game;
        return publish();
      }
      case 'peek':
        if (p < 0) return;
        H.seats[p].peeked = true;
        return step();
      case 'next':
        if (!isHost && H.online) return;
        return nextRound();
      case 'again':
        if (!isHost) return;
        return startGame();
      case 'menu':
        if (!isHost) return;
        if (H.online) { H.phase = 'lobby'; H.S = null; View.clear(); step(); return showRoom(); }
        H = null; localStorage.removeItem(K.local); View.clear(); return showMenu();
      case 'sit': {
        const to = Number(msg.seat);
        if (!(to === -1 || (Number.isInteger(to) && to >= 0 && to < H.cfg.seats))) return;
        if (to === p) return;
        if (to >= 0 && p < 0 && seatedCount() >= MAX_SEATED) return sendTo(cid, { t: 'note', text: `The table is full (${MAX_SEATED} players). You can watch.` });
        for (const s of H.seats) s.members = s.members.filter((x) => x !== cid);
        if (to >= 0) { H.seats[to].members.push(cid); H.seats[to].away = false; }
        syncNames();
        return step();
      }
      case 'cfg': {
        if (!isHost || H.phase !== 'lobby') return;
        const c = msg.cfg || {};
        if ([3, 4, 5, 6].includes(+c.seats)) {
          H.cfg.seats = +c.seats;
          // anyone at a seat that no longer exists goes to watching
          for (let i = H.cfg.seats; i < 6; i++) H.seats[i].members = [];
          H.cfg.anchor = Math.max(R.lowRank(H.cfg.seats), H.cfg.anchor);
        }
        if (c.mode === 'full' || c.mode === 'quick') H.cfg.mode = c.mode;
        if (AWAY_CHOICES.includes(+c.awaySec)) H.cfg.awaySec = +c.awaySec;
        if (typeof c.blindAllowed === 'boolean') H.cfg.blindAllowed = c.blindAllowed;
        if (SPEEDS[c.speed]) H.cfg.speed = c.speed;
        return step();
      }
      case 'start':
        if (!isHost || H.phase !== 'lobby') return;
        if (!H.seats.slice(0, H.cfg.seats).some((s) => s.members.length)) return toast('Take a seat first (or have a friend sit down)');
        return startGame();
    }
  }

  /** What person cid is allowed to see: their own seat's hand only. */
  function viewFor(cid) {
    const me = seatOf(cid);
    let S2 = null;
    if (H.S) {
      S2 = JSON.parse(JSON.stringify(H.S));
      if (S2.round) S2.round.hands = S2.round.hands.map((h, p) => (p === me ? h : h.map(() => 0)));
    }
    const now = Date.now();
    const n = H.cfg.seats;
    return {
      gameId: H.gameId,
      online: H.online,
      room: H.room,
      phase: H.phase,
      myId: cid,
      isHost: cid === myId,
      me,
      S: S2,
      seats: H.seats.slice(0, n).map((s, p) => {
        const names = (map) => {
          const out = {};
          for (const [id, v] of Object.entries(map)) (out[v] = out[v] || []).push(H.clients[id] ? H.clients[id].name : '?');
          return out;
        };
        return {
          members: s.members.map((id) => ({ id, name: H.clients[id] ? H.clients[id].name : 'Player', connected: connected(id) })),
          botName: s.botName,
          captain: captain(p),
          away: s.away && isAbsent(p),
          timer: s.awayUntil ? s.awayUntil - now : null,
          peeked: s.peeked,
          sugg: p === me ? names(s.sugg) : {},
          gsugg: p === me ? names(s.gsugg) : {}
        };
      }),
      watchers: Object.entries(H.clients)
        .filter(([id, c]) => seatOf(id) < 0 && (c.connected || id === myId))
        .map(([id, c]) => ({ id, name: c.name })),
      cfg: H.cfg,
      nextIn: H.nextAt ? H.nextAt - now : null,
      canNext: cid === myId
    };
  }

  function publish() {
    if (!H) return;
    const v = viewFor(myId);
    lastView = v;
    if (H.phase === 'game' || (H.S && H.phase !== 'lobby')) showGameView(v);
    if (roomOpen) renderRoom(v);
    if (H.online) for (const [cid, conn] of Object.entries(conns)) if (conn.open) safeSend(conn, { t: 'view', v: viewFor(cid) });
  }

  function saveHost() {
    if (!H) return;
    const data = { ...H, clients: Object.fromEntries(Object.entries(H.clients).map(([id, c]) => [id, { name: c.name }])) };
    if (H.online) saveJSON(K.host, data);
    else if (H.S && !H.S.over) saveJSON(K.local, data);
    else localStorage.removeItem(K.local);
  }

  function restoreHost(data) {
    H = data;
    for (const [id, c] of Object.entries(H.clients)) c.connected = id === myId;
    H.clients[myId] = H.clients[myId] || { name: myName(), connected: true };
    H.clients[myId].connected = true;
    H.hostId = myId;
    for (const s of H.seats) { s.awayUntil = null; s.away = false; }
    H.nextAt = null;
  }

  /* ====================================================================
   * Showing views (this page)
   * ==================================================================== */
  let lastView = null;
  let mode = null; // 'local' | 'host' | 'guest'

  function showGameView(v) {
    lastView = v;
    if (v.S && v.S.over) { View.show(v); return; }
    if (v.S && v.S.round) View.show(v);
    updateTopbar();
  }

  function updateTopbar() {
    $('btnRoom').classList.toggle('hidden', mode !== 'host' && mode !== 'guest');
  }

  View.act = (msg) => {
    if (mode === 'guest') return guestSend(msg);
    if (H) applyAction(myId, msg);
  };

  /* ====================================================================
   * Dialogs
   * ==================================================================== */
  let roomOpen = false;

  function openModal(html, wide) {
    if (mode === 'local' && H && H.phase === 'game') { paused = true; clearTimeout(timer); }
    roomOpen = false;
    $('modalBox').innerHTML = html;
    $('modalBox').classList.toggle('wide', !!wide);
    $('modal').classList.remove('hidden');
    const close = $('modalBox').querySelector('[data-close]');
    if (close) close.onclick = closeModal;
  }

  function closeModal() {
    $('modal').classList.add('hidden');
    roomOpen = false;
    if (!mode) return showMenu();
    if (paused) { paused = false; step(); }
  }

  /* ---------- main menu ---------- */
  function showMenu() {
    const localSave = loadJSON(K.local, null);
    const hostSave = loadJSON(K.host, null);
    const guestSave = loadJSON(K.guest, null);
    const stats = loadJSON(K.stats, { played: 0, won: 0 });
    const lo = R.lowRank(settings.players);
    const anchorOpts = [];
    for (let r = lo; r <= 14; r++) anchorOpts.push(`<option value="${r}" ${r === settings.anchor ? 'selected' : ''}>${R.RANK_NAME[r] || R.RANK_LABEL[r]}</option>`);
    const gameChecks = R.GAMES.map((g) => `<label class="check"><input type="checkbox" name="games" value="${g.id}" ${settings.games.includes(g.id) ? 'checked' : ''}> ${esc(g.name)} <em>${esc(g.ro)}</em></label>`).join('');
    const inGame = mode && (mode !== 'local' || (H && H.S && !H.S.over));
    const resumeLocal = !mode && localSave && localSave.S && !localSave.S.over;

    openModal(`
      <div class="menu-head"><div class="logo">Renț</div><p>The Romanian card game of eight contracts</p></div>
      ${inGame ? `<button id="mBack" class="primary block">Back to the ${mode === 'local' ? 'table' : 'room'}</button>` : ''}
      ${resumeLocal ? `<button id="mContinue" class="primary block">Continue your game vs computer <small>(round ${localSave.S.roundIndex + 1}/${localSave.S.totalRounds})</small></button>` : ''}
      ${!mode && hostSave && hostSave.room ? `<button id="mReopen" class="ghost block">Reopen your room ${esc(hostSave.room)}</button>` : ''}
      ${!mode && guestSave && guestSave.room ? `<button id="mRejoin" class="ghost block">Rejoin room ${esc(guestSave.room)}</button>` : ''}
      ${mode === 'host' || mode === 'guest' ? `<button id="mLeave" class="ghost block">${mode === 'host' ? 'Close the room' : 'Leave the room'}</button>` : ''}

      <label class="name-row">Your name <input id="mName" maxlength="14" value="${esc(settings.name === 'You' ? '' : settings.name)}" placeholder="Type your name"></label>

      <section class="menu-sec">
        <h3>Play with friends</h3>
        <p class="muted small">Up to ${MAX_SEATED} people. Seats can be shared as teams, and anyone else can watch.</p>
        <div class="join-row">
          <button id="mCreate" class="primary">Create a room</button>
          <span class="muted">or</span>
          <input id="mCode" maxlength="5" placeholder="CODE" autocapitalize="characters" autocomplete="off">
          <button id="mJoin" class="ghost">Join</button>
        </div>
      </section>

      <section class="menu-sec">
        <h3>Play against the computer</h3>
        <form id="setup" class="setup">
          <div class="row2">
            <label>Players
              <select name="players">${[3, 4, 5, 6].map((k) => `<option value="${k}" ${k === settings.players ? 'selected' : ''}>${k} players (${k * 8}-card deck)</option>`).join('')}</select>
            </label>
            <label>Length
              <select name="mode">
                <option value="full" ${settings.mode === 'full' ? 'selected' : ''}>Full: everyone picks every game</option>
                <option value="quick" ${settings.mode === 'quick' ? 'selected' : ''}>Quick: each game once</option>
              </select>
            </label>
          </div>
          <details><summary>More options</summary>
            <fieldset><legend>Games in play</legend><div class="checks">${gameChecks}</div></fieldset>
            <div class="row2">
              <label>Rentz anchor card <select name="anchor">${anchorOpts.join('')}</select></label>
              <label>Bot speed <select name="speed">${Object.keys(SPEEDS).map((k) => `<option ${k === settings.speed ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
            </div>
            <label class="check inline"><input type="checkbox" name="blind" ${settings.blindAllowed ? 'checked' : ''}> Allow blind choice (×2)</label>
          </details>
          <button class="primary block" type="submit">New game vs computer</button>
        </form>
      </section>
      <p class="muted small center-text">Games played: ${stats.played} · Won: ${stats.won}</p>`, true);

    const nameInput = $('mName');
    nameInput.oninput = () => { settings.name = cleanName(nameInput.value); saveSettings(); };
    const form = $('setup');
    form.players.onchange = () => { readForm(form); showMenu(); };
    form.onsubmit = (e) => {
      e.preventDefault();
      readForm(form);
      if (!settings.games.length) return toast('Pick at least one game');
      const btn = form.querySelector('button[type=submit]');
      const running = (mode === 'local' && H && H.S && !H.S.over) || resumeLocal;
      if ((running || mode === 'host' || mode === 'guest') && !btn.dataset.armed) {
        btn.dataset.armed = '1';
        btn.textContent = mode === 'host' || mode === 'guest' ? 'Tap again to leave the room and start a solo game' : 'Tap again to end the current game and start over';
        btn.classList.add('warn');
        return;
      }
      leaveOnline();
      startLocal();
    };
    const on = (id, fn) => { const b = $(id); if (b) b.onclick = fn; };
    on('mBack', closeModal);
    on('mContinue', () => { paused = false; restoreHost(localSave); mode = 'local'; $('modal').classList.add('hidden'); step(); });
    on('mReopen', () => { if (!requireName()) return; reopenRoom(hostSave); });
    on('mRejoin', () => { if (!requireName()) return; joinRoom(guestSave.room); });
    on('mLeave', () => { leaveOnline(); showMenu(); });
    on('mCreate', () => { if (!requireName()) return; leaveOnline(); createRoom(); });
    on('mJoin', () => {
      const code = $('mCode').value.trim().toUpperCase();
      if (!/^[A-Z0-9]{5}$/.test(code)) return toast('Room codes are 5 letters/numbers');
      if (!requireName()) return;
      leaveOnline();
      joinRoom(code);
    });
  }

  function requireName() {
    if (settings.name && settings.name !== 'You' && settings.name !== 'Player') return true;
    toast('Type your name first so friends know who you are');
    $('mName') && $('mName').focus();
    return false;
  }

  function readForm(form) {
    settings.players = +form.players.value;
    settings.mode = form.mode.value;
    settings.speed = form.speed.value;
    settings.games = [...form.querySelectorAll('input[name=games]:checked')].map((i) => i.value);
    settings.anchor = Math.max(R.lowRank(settings.players), +form.anchor.value || 11);
    settings.blindAllowed = form.blind.checked;
    saveSettings();
  }

  function gamesFromSettings() {
    const ids = R.GAMES.map((g) => g.id).filter((id) => settings.games.includes(id));
    return ids.length ? ids : R.GAMES.map((g) => g.id);
  }

  function startLocal() {
    paused = false;
    mode = 'local';
    paused = false;
    H = newHost({ seats: settings.players, mode: settings.mode, games: gamesFromSettings(), anchor: settings.anchor, blindAllowed: settings.blindAllowed, speed: settings.speed, awaySec: 0 });
    H.clients[myId].name = settings.name === 'You' ? 'You' : myName();
    H.seats[0].members = [myId];
    $('modal').classList.add('hidden');
    startGame();
  }

  /* ---------- the room screen (lobby, and "Room" during a game) ---------- */
  function showRoom() {
    openModal('<div id="roomBody"></div>', true);
    roomOpen = true;
    if (lastView) renderRoom(lastView);
  }

  function renderRoom(v) {
    const body = $('roomBody');
    if (!body || !roomOpen) return;
    const link = location.origin + location.pathname + '?room=' + v.room;
    const host = v.isHost;
    const lobby = v.phase === 'lobby';
    const seatRows = v.seats.map((s, i) => {
      const mine = v.me === i;
      const people = s.members.length
        ? s.members.map((m) => `<span class="person${m.connected ? '' : ' off'}">${m.id === s.captain && s.members.length > 1 ? '★ ' : ''}${esc(m.name)}${m.id === v.myId ? ' (you)' : ''}</span>`).join('')
        : `<span class="person bot">🤖 ${esc(s.botName)} (computer)</span>`;
      const btn = mine ? '<span class="muted small">your seat</span>'
        : `<button class="ghost small-btn" data-sit="${i}">${s.members.length ? 'Join team' : 'Sit here'}</button>`;
      return `<div class="seat-row${mine ? ' mine' : ''}"><b>Seat ${i + 1}</b><div class="people">${people}</div>${btn}</div>`;
    }).join('');
    const watchers = v.watchers.map((w) => `<span class="person">${esc(w.name)}${w.id === v.myId ? ' (you)' : ''}</span>`).join('') || '<span class="muted small">nobody</span>';
    const c = v.cfg;
    const settingsHTML = host && lobby ? `
      <div class="row2 room-cfg">
        <label>Seats at the table
          <select data-cfg="seats">${[3, 4, 5, 6].map((k) => `<option value="${k}" ${k === c.seats ? 'selected' : ''}>${k} seats</option>`).join('')}</select></label>
        <label>Length
          <select data-cfg="mode"><option value="quick" ${c.mode === 'quick' ? 'selected' : ''}>Quick: each game once</option><option value="full" ${c.mode === 'full' ? 'selected' : ''}>Full: everyone picks every game</option></select></label>
        <label>If someone drops out, a bot plays for them after
          <select data-cfg="awaySec">${AWAY_CHOICES.map((k) => `<option value="${k}" ${k === c.awaySec ? 'selected' : ''}>${k ? k + ' seconds' : 'no wait'}</option>`).join('')}</select></label>
        <label>Bot speed
          <select data-cfg="speed">${Object.keys(SPEEDS).map((k) => `<option ${k === c.speed ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
      </div>
      <label class="check inline"><input type="checkbox" data-cfg="blindAllowed" ${c.blindAllowed ? 'checked' : ''}> Allow blind choice (×2)</label>`
      : `<p class="muted small">${c.seats} seats · ${c.mode === 'quick' ? 'each game once' : 'everyone picks every game'} · bot takes over after ${c.awaySec ? c.awaySec + 's' : 'no wait'}</p>`;
    const footer = lobby
      ? (host ? '<button class="primary block" data-room="start">Start the game</button>' : '<p class="center-text muted">Waiting for the host to start…</p>')
      : '<button class="primary block" data-room="close">Back to the table</button>';

    const html = `
      <h2>Room <span class="room-code">${esc(v.room)}</span></h2>
      <div class="share">
        <input readonly value="${esc(link)}" id="roomLink">
        <button class="ghost" data-room="copy">Copy link</button>
        ${navigator.share ? '<button class="ghost" data-room="share">Share…</button>' : ''}
      </div>
      <p class="muted small">Friends can open the link, or go to <b>Menu → Join</b> and type <b>${esc(v.room)}</b>.
      Several people at one seat play as a team: they all see the hand and suggest cards, and the ★ captain (it rotates every round) makes the final call.</p>
      <div class="seat-list">${seatRows}
        <div class="seat-row watch"><b>Watching</b><div class="people">${watchers}</div>${v.me >= 0 ? '<button class="ghost small-btn" data-sit="-1">Watch instead</button>' : ''}</div>
      </div>
      ${settingsHTML}
      ${footer}`;
    if (body._html !== html) {
      const focused = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.cfg : null;
      body._html = html;
      body.innerHTML = html;
      if (focused) { const el = body.querySelector(`[data-cfg="${focused}"]`); if (el) el.focus(); }
    }
  }

  $('modalBox').addEventListener('click', (e) => {
    if (!roomOpen) return;
    const sit = e.target.closest('[data-sit]');
    if (sit) return View.act({ t: 'sit', seat: +sit.dataset.sit });
    const b = e.target.closest('[data-room]');
    if (!b) return;
    const what = b.dataset.room;
    const link = $('roomLink') ? $('roomLink').value : '';
    if (what === 'copy') {
      (navigator.clipboard ? navigator.clipboard.writeText(link) : Promise.reject()).then(
        () => toast('Link copied. Paste it to your friends!'),
        () => { $('roomLink').select(); toast('Select the link and copy it'); });
    }
    if (what === 'share') navigator.share({ title: 'Play Renț with me', text: `Join my Rentz game! Room code ${lastView.room}`, url: link }).catch(() => {});
    if (what === 'start') { closeModal(); View.act({ t: 'start' }); }
    if (what === 'close') closeModal();
  });
  $('modalBox').addEventListener('change', (e) => {
    const el = e.target.closest('[data-cfg]');
    if (!el || !roomOpen) return;
    const key = el.dataset.cfg;
    View.act({ t: 'cfg', cfg: { [key]: el.type === 'checkbox' ? el.checked : el.value } });
  });

  /* ====================================================================
   * Online: PeerJS transport
   * ==================================================================== */
  let peer = null;
  const conns = {};       // host: clientId -> DataConnection
  const lastSeen = {};    // host: clientId -> timestamp
  let hostConn = null;    // guest: connection to the host
  let guestRoom = null;
  let heartbeat = null;
  let retryTimer = null;
  let hostLastSeen = 0;

  function loadPeerJS() {
    if (window.Peer) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = PEERJS_URL;
      s.onload = resolve;
      s.onerror = () => reject(new Error('Could not load the online play library. Are you connected to the internet?'));
      document.head.appendChild(s);
    });
  }

  const safeSend = (conn, msg) => { try { conn.send(msg); } catch { /* closed */ } };
  const sendTo = (cid, msg) => { const c = conns[cid]; if (c && c.open) safeSend(c, msg); };

  function newCode() {
    const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let s = '';
    for (let i = 0; i < 5; i++) s += A[Math.floor(Math.random() * A.length)];
    return s;
  }

  function status(text) {
    const el = $('netStatus');
    el.innerHTML = text || '';
    el.classList.toggle('hidden', !text);
  }

  /* ---------- hosting ---------- */
  function createRoom() {
    paused = false;
    const room = newCode();
    mode = 'host';
    H = newHost({ room, seats: 4, mode: settings.roomMode || 'quick', games: gamesFromSettings(), anchor: 11, blindAllowed: settings.blindAllowed, speed: 'normal', awaySec: settings.awaySec || 10 });
    H.seats[0].members = [myId];
    hostListen(room, () => showRoom());
  }

  function reopenRoom(data) {
    paused = false;
    mode = 'host';
    restoreHost(data);
    H.clients[myId].name = myName();
    syncNames();
    hostListen(H.room, () => { if (H.phase === 'lobby') showRoom(); else { $('modal').classList.add('hidden'); step(); } });
  }

  function hostListen(room, onReady, tries = 0) {
    status(`Opening room <b>${esc(room)}</b>…`);
    loadPeerJS().then(() => {
      peer = new window.Peer(PEER_PREFIX + room, { debug: 0 });
      peer.on('open', () => {
        status('');
        saveHost();
        onReady && onReady();
        onReady = null;
        step();
      });
      peer.on('connection', onGuestConnection);
      peer.on('disconnected', () => { status('Reconnecting to the internet…'); setTimeout(() => peer && !peer.destroyed && peer.reconnect(), 1500); });
      peer.on('error', (e) => {
        if (e.type === 'unavailable-id' && tries < 12) {
          // happens right after a reload: the old connection takes a few seconds to be released
          peer.destroy();
          status(`Reopening room <b>${esc(room)}</b>…`);
          setTimeout(() => hostListen(room, onReady, tries + 1), 2500);
        } else if (e.type === 'network' || e.type === 'server-error' || e.type === 'socket-error') {
          status('Connection problem. Retrying…');
        } else if (e.type !== 'peer-unavailable') {
          toast('Online play error: ' + e.type, 3000);
        }
      });
    }).catch((err) => { status(''); toast(err.message, 4000); mode = null; H = null; showMenu(); });

    clearInterval(heartbeat);
    heartbeat = setInterval(() => {
      if (mode !== 'host' || !H) return;
      const now = Date.now();
      let changed = false;
      for (const [cid, conn] of Object.entries(conns)) {
        if (conn.open) safeSend(conn, { t: 'ping' });
        if (now - (lastSeen[cid] || 0) > 9000 && H.clients[cid] && H.clients[cid].connected) {
          H.clients[cid].connected = false; // phone locked / wifi dropped
          changed = true;
        }
      }
      if (changed) step();
    }, 3000);
  }

  function onGuestConnection(conn) {
    conn.on('data', (msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.t === 'hello') {
        const cid = String(msg.id || '').slice(0, 40);
        if (!cid || cid === myId) return conn.close();
        const known = !!H.clients[cid];
        if (!known && Object.keys(H.clients).length >= MAX_PEOPLE) { safeSend(conn, { t: 'full' }); return setTimeout(() => conn.close(), 500); }
        if (conns[cid] && conns[cid] !== conn) { try { conns[cid].close(); } catch { /* */ } }
        conns[cid] = conn;
        conn._cid = cid;
        lastSeen[cid] = Date.now();
        H.clients[cid] = { name: cleanName(msg.name), connected: true };
        const s = seatOf(cid);
        if (s >= 0) { H.seats[s].away = false; H.seats[s].awayUntil = null; }
        else if (!known && H.phase === 'lobby' && seatedCount() < MAX_SEATED) {
          // new arrivals take the first empty seat; once the table has people everywhere they watch
          const free = H.seats.slice(0, H.cfg.seats).findIndex((x) => !x.members.length);
          if (free >= 0) H.seats[free].members.push(cid);
        }
        syncNames();
        toast(`<b>${esc(H.clients[cid].name)}</b> ${known ? 'is back' : 'joined'}`);
        return step();
      }
      const cid = conn._cid;
      if (!cid || conns[cid] !== conn) return;
      lastSeen[cid] = Date.now();
      if (!H.clients[cid].connected) {
        H.clients[cid].connected = true;
        const s = seatOf(cid);
        if (s >= 0) { H.seats[s].away = false; H.seats[s].awayUntil = null; }
        step();
      }
      if (msg.t === 'ping') return;
      if (msg.t === 'bye') { H.clients[cid].connected = false; return step(); }
      applyAction(cid, msg);
    });
    conn.on('close', () => {
      const cid = conn._cid;
      if (cid && conns[cid] === conn) {
        delete conns[cid];
        if (H && H.clients[cid]) { H.clients[cid].connected = false; step(); }
      }
    });
  }

  /* ---------- joining ---------- */
  function joinRoom(code) {
    paused = false;
    mode = 'guest';
    guestRoom = code;
    saveJSON(K.guest, { room: code, at: Date.now() });
    $('modal').classList.add('hidden');
    status(`Joining room <b>${esc(code)}</b>…`);
    loadPeerJS().then(() => {
      peer = new window.Peer({ debug: 0 });
      peer.on('open', connectToHost);
      peer.on('disconnected', () => setTimeout(() => peer && !peer.destroyed && peer.reconnect(), 1500));
      peer.on('error', (e) => {
        if (e.type === 'peer-unavailable') {
          status(`Can't reach room <b>${esc(code)}</b>. The host may be offline. Retrying… <button class="link" id="netLeave">Leave</button>`);
          $('netLeave').onclick = () => { leaveOnline(); showMenu(); };
          retrySoon(4000);
        } else if (e.type === 'network' || e.type === 'server-error' || e.type === 'socket-error') {
          status('Connection problem. Retrying…');
          retrySoon(3000);
        }
      });
    }).catch((err) => { status(''); toast(err.message, 4000); mode = null; showMenu(); });

    clearInterval(heartbeat);
    heartbeat = setInterval(() => {
      if (mode !== 'guest') return;
      if (hostConn && hostConn.open) safeSend(hostConn, { t: 'ping' });
      if (hostConn && hostConn.open && Date.now() - hostLastSeen > 10000) {
        status('Lost the host. Reconnecting…');
        try { hostConn.close(); } catch { /* */ }
        hostConn = null;
        retrySoon(500);
      }
    }, 3000);
  }

  function retrySoon(ms) {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => { if (mode === 'guest' && peer && !peer.destroyed && !(hostConn && hostConn.open)) connectToHost(); }, ms);
  }

  function connectToHost() {
    if (mode !== 'guest' || !peer || peer.destroyed) return;
    const conn = peer.connect(PEER_PREFIX + guestRoom, { reliable: true, serialization: 'json' });
    conn.on('open', () => {
      hostConn = conn;
      hostLastSeen = Date.now();
      status('');
      safeSend(conn, { t: 'hello', id: myId, name: myName() });
    });
    conn.on('data', (msg) => {
      if (conn !== hostConn || !msg) return;
      hostLastSeen = Date.now();
      if (msg.t === 'view') return onHostView(msg.v);
      if (msg.t === 'note') return toast(esc(msg.text), 3000);
      if (msg.t === 'full') { toast('That room is full', 3000); leaveOnline(); showMenu(); }
    });
    conn.on('close', () => {
      if (conn !== hostConn || mode !== 'guest') return;
      hostConn = null;
      status(`Reconnecting to room <b>${esc(guestRoom)}</b>…`);
      retrySoon(2000);
    });
  }

  let autoRoom = false; // the lobby was opened for us, so close it when the game starts
  function onHostView(v) {
    if (!v || typeof v !== 'object') return;
    v.isHost = false;
    lastView = v;
    updateTopbar();
    if (v.phase === 'lobby') {
      View.clear();
      if (!roomOpen) { showRoom(); autoRoom = true; } else renderRoom(v);
      return;
    }
    if (autoRoom && roomOpen) closeModal();
    autoRoom = false;
    showGameView(v);
    if (roomOpen) renderRoom(v);
  }

  function guestSend(msg) {
    if (hostConn && hostConn.open) safeSend(hostConn, msg);
    else toast('Not connected right now');
  }

  function leaveOnline() {
    clearInterval(heartbeat);
    clearTimeout(retryTimer);
    if (mode === 'guest') {
      if (hostConn && hostConn.open) safeSend(hostConn, { t: 'bye' });
      localStorage.removeItem(K.guest);
    }
    if (mode === 'host') localStorage.removeItem(K.host);
    if (peer) { try { peer.destroy(); } catch { /* */ } }
    peer = null;
    hostConn = null;
    for (const k of Object.keys(conns)) delete conns[k];
    if (mode === 'host' || mode === 'guest') { H = null; mode = null; View.clear(); }
    status('');
    updateTopbar();
  }

  window.addEventListener('pagehide', () => { if (mode === 'guest' && hostConn && hostConn.open) safeSend(hostConn, { t: 'bye' }); });

  /* ====================================================================
   * Top bar & boot
   * ==================================================================== */
  $('btnMenu').onclick = showMenu;
  $('btnRoom').onclick = showRoom;
  $('btnScores').onclick = () => openModal(`<h2>Score sheet</h2>${View.scoresHTML()}<button class="primary block" data-close>Close</button>`, true);
  $('btnRules').onclick = () => {
    const games = R.GAMES.map((g) => `<div class="rule"><span class="gi ${g.kind}">${g.icon}</span><div><b>${esc(g.name)}</b> <em>${esc(g.ro)}</em> <span class="kind ${g.kind}">${g.kind}</span><p>${esc(g.desc)}</p></div></div>`).join('');
    openModal(`<h2>How to play Renț</h2>
      <p>Everyone gets 8 cards from a trimmed deck (7 through Ace with 4 players). Each round, one player (the chooser) picks a mini-game.
      In a <b>full</b> game every player chooses every mini-game once, so with 4 players and 8 games there are 32 rounds. In a <b>quick</b> game each mini-game is played once. The highest total wins.</p>
      <p><b>Trick games:</b> the chooser leads. You must follow the suit that was led if you can; otherwise play anything. There are no trumps. The highest card of the led suit wins the trick, and the winner leads next.</p>
      <p><b>Blind:</b> if allowed, the chooser may pick before looking at their cards. Their score for that round is doubled, good or bad.</p>
      <p><b>Teams (online):</b> people sharing a seat see the same hand. Tap a card to suggest it; the ★ captain makes the final call, and the captain changes every round.</p>
      <div class="rules">${games}</div>
      <button class="primary block" data-close>Got it</button>`, true);
  };
  $('modal').addEventListener('click', (e) => {
    if (e.target !== $('modal')) return;
    if (mode === 'guest' && lastView && lastView.phase === 'lobby') return; // lobby stays up for guests
    if (mode) closeModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && mode && !$('modal').classList.contains('hidden') && !(mode === 'guest' && lastView && lastView.phase === 'lobby')) closeModal();
  });

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  function migrateOldSave() {
    const old = loadJSON(K.oldLocal, null);
    if (!old || !old.S || old.S.over || loadJSON(K.local, null)) return;
    const S = old.S;
    const me = Math.max(0, S.players.findIndex((p) => p.human));
    const h = newHost({ seats: S.n, mode: S.mode, games: S.games, anchor: S.anchor, blindAllowed: S.blindAllowed, speed: settings.speed, awaySec: 0 });
    h.clients[myId].name = S.players[me].name;
    h.seats[me].members = [myId];
    h.seats[me].peeked = !!old.peeked;
    S.players.forEach((p, i) => { if (i !== me) h.seats[i].botName = p.name; });
    h.S = S;
    h.phase = 'game';
    saveJSON(K.local, h);
    localStorage.removeItem(K.oldLocal);
  }

  // Boot: a ?room= link joins that room; otherwise reopen whatever you were doing.
  migrateOldSave();
  const roomParam = (params.get('room') || '').toUpperCase();
  const hostSave = loadJSON(K.host, null);
  const localSave = loadJSON(K.local, null);
  const guestSave = loadJSON(K.guest, null);
  updateTopbar();
  if (/^[A-Z0-9]{5}$/.test(roomParam)) {
    history.replaceState(null, '', location.pathname + (params.get('dev') ? '?dev=' + params.get('dev') : ''));
    if (hostSave && hostSave.room === roomParam) reopenRoom(hostSave);
    else if (settings.name && settings.name !== 'You' && settings.name !== 'Player') joinRoom(roomParam);
    else {
      openModal(`<div class="menu-head"><div class="logo">Renț</div><p>You're invited to room <b>${esc(roomParam)}</b></p></div>
        <label class="name-row">Your name <input id="jName" maxlength="14" placeholder="Type your name"></label>
        <button id="jGo" class="primary block">Join the game</button>`);
      const go = () => {
        const n = cleanName($('jName').value);
        if (n === 'Player' && !$('jName').value.trim()) return toast('Type your name first');
        settings.name = n; saveSettings();
        joinRoom(roomParam);
      };
      $('jGo').onclick = go;
      $('jName').onkeydown = (e) => { if (e.key === 'Enter') go(); };
      $('jName').focus();
    }
  } else if (hostSave && hostSave.room && hostSave.phase === 'game' && hostSave.S && !hostSave.S.over) {
    reopenRoom(hostSave);
    toast(`Reopening your room ${esc(hostSave.room)}…`, 2500);
  } else if (guestSave && guestSave.room && Date.now() - guestSave.at < 6 * 3600 * 1000) {
    joinRoom(guestSave.room);
  } else if (localSave && localSave.S && !localSave.S.over && localSave.S.round) {
    restoreHost(localSave);
    mode = 'local';
    step();
    toast('Welcome back! Your game was restored.', 2200);
  } else {
    showMenu();
  }
})();
