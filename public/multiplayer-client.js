// ── Grimore Live Multiplayer Client (MP) ─────────────────────
// Lobby UI + real-time board sync for human-vs-human pods.
// Pairs with multiplayer.js on the server and the Arena._mp* bridge
// in sandbox.js. Loaded by sandbox.html after socket.io client.

const MP = (() => {
  'use strict';

  let socket = null;
  let pod = null;          // current pod detail (server-authoritative)
  let you = null;          // { seat, isHost }
  let inGame = false;
  let formats = [];        // fetched from server
  let syncTimer = null;
  let lastSnapshotJson = '';
  let lastSnapshotAt = 0;
  let chatOpen = false;
  let lastSaveAt = 0;
  let lastSavedJson = '';

  // ── Resume after a reload or closed tab ───────────────────
  // The server keeps a seat for a few minutes after its socket drops. We keep the seat token
  // and our own private cards (hand, library order) in this browser so a reload can take the
  // seat back with nothing lost.
  const SESSION_KEY = 'grimore.mp.session.v1';
  const SESSION_MAX_AGE_MS = 3 * 60 * 1000;
  function saveSession(force) {
    if (!inGame || !you || !you.rejoinToken || !you.code) return;
    const now = Date.now();
    if (!force && now - lastSaveAt < 1500) return;
    let local = null;
    try { local = typeof Arena._mpExportLocal === 'function' ? Arena._mpExportLocal() : null; } catch (e) { local = null; }
    const json = JSON.stringify(local);
    if (!force && json === lastSavedJson && now - lastSaveAt < 30000) return;
    lastSaveAt = now; lastSavedJson = json;
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify({ code: you.code, token: you.rejoinToken, seat: you.seat, savedAt: now, local }));
    } catch (e) { /* storage full or blocked: rejoin after a drop still works */ }
  }
  function clearSession() {
    lastSavedJson = '';
    try { localStorage.removeItem(SESSION_KEY); } catch (e) {}
  }
  function readSession() {
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      const s = JSON.parse(raw);
      if (!s || !s.code || !s.token || Date.now() - (s.savedAt || 0) > SESSION_MAX_AGE_MS) { clearSession(); return null; }
      return s;
    } catch (e) { clearSession(); return null; }
  }
  function resumeSavedMatch() {
    const saved = readSession();
    if (!saved) return;
    const sock = ensureSocket();
    if (!sock) return;
    const tryRejoin = () => {
      sock.emit('mp:rejoin', { code: saved.code, token: saved.token }, (res) => {
        if (!res || !res.ok) {
          clearSession();
          Arena._mpNotify(`Your last match could not be resumed: ${escapeMp(res && res.error ? res.error : 'it has ended')}.`, 'warning');
          return;
        }
        pod = res.pod; you = res.you; inGame = true;
        const opts = { seats: pod.players.map(p => ({ seat: p.seat, name: p.name })), mySeat: you.seat, format: pod.format };
        injectLobby(); // the chat dock lives in the lobby markup, which a fresh page has not built yet
        try { Arena._mpResume(opts, saved.local, res.snapshots || []); } catch (e) { Arena._mpBegin(opts); }
        document.getElementById('mp-chat-dock').classList.add('active');
        startSync();
        saveSession(true);
      });
    };
    if (sock.connected) tryRejoin(); else sock.once('connect', tryRejoin);
  }

  // ── Socket lifecycle ──────────────────────────────────────
  function ensureSocket() {
    if (socket) return socket;
    if (typeof io === 'undefined') {
      Arena._mpNotify('Multiplayer unavailable: socket.io client failed to load.', 'error');
      return null;
    }
    socket = io();

    socket.on('mp:pod-update', (detail) => {
      pod = detail;
      if (you && pod) {
        const me = pod.players.find(p => p.seat === you.seat);
        if (me) you.isHost = me.isHost;
      }
      renderWaitingRoom();
    });

    socket.on('mp:started', ({ pod: detail, format }) => {
      pod = detail;
      startMatch(format);
    });

    socket.on('mp:state', ({ seat, snapshot }) => {
      if (inGame) Arena._mpApplyRemote(seat, snapshot);
    });

    socket.on('mp:action', (payload) => {
      if (!payload) return;
      if (payload.kind === 'chat') {
        appendChat(payload.name, payload.text);
        // _mpNotify renders through toast()/advise() which use innerHTML, so
        // escape remote-controlled name/text before building the message string.
        if (!chatOpen) Arena._mpNotify(`${escapeMp(payload.name)}: ${escapeMp(payload.text)}`, 'info');
        return;
      }
      // Table actions (turn passing, damage, dice, reveals) — the Arena validates every field.
      if (inGame && typeof Arena._mpOnAction === 'function') Arena._mpOnAction(payload);
    });

    socket.on('mp:player-back', ({ name }) => {
      if (inGame) Arena._mpNotify(`${escapeMp(name)} is back.`, 'info');
    });

    socket.on('mp:player-left', ({ seat, name, reason }) => {
      const msg = reason === 'disconnected' ? 'disconnected from the pod. Their seat is held for 3 minutes.'
        : reason === 'timeout' ? 'did not reconnect and is out of the game.'
        : 'left the pod.';
      Arena._mpNotify(`${escapeMp(name)} ${msg}`, 'warning');
      if (inGame && reason !== 'disconnected' && typeof Arena._mpSeatGone === 'function') Arena._mpSeatGone(seat, reason);
    });

    socket.on('disconnect', () => {
      if (inGame || pod) Arena._mpNotify('Lost connection to the multiplayer server. Reconnecting...', 'warning');
    });

    socket.on('connect', () => {
      // Mid-match reconnect: the server holds our seat for a grace period, so ask to rejoin
      // it with our token instead of becoming a silent ghost.
      if (inGame && you && you.rejoinToken && you.code) {
        socket.emit('mp:rejoin', { code: you.code, token: you.rejoinToken }, (res) => {
          if (res && res.ok) {
            pod = res.pod; you = res.you;
            Arena._mpNotify('Reconnected to your match.', 'info');
            saveSession(true);
          } else {
            inGame = false; pod = null; you = null;
            clearSession();
            showView('mp-view-main');
            Arena._mpNotify(`Could not rejoin: ${res && res.error ? res.error : 'match ended'}.`, 'warning');
          }
        });
        return;
      }
      // Reconnect while only in a lobby (not in-game): the open-lobby seat is gone.
      if (pod && !inGame) {
        pod = null; you = null;
        showView('mp-view-main');
        Arena._mpNotify('Reconnected. Your previous lobby expired - create or join again.', 'warning');
      }
    });

    return socket;
  }

  // ── Lobby UI ──────────────────────────────────────────────
  function injectLobby() {
    if (document.getElementById('mp-lobby-overlay')) return;
    const wrap = document.createElement('div');
    wrap.id = 'mp-lobby-overlay';
    wrap.className = 'arena-modal-overlay';
    wrap.innerHTML = `
      <div class="arena-modal modal-md mp-modal">
        <div class="arena-modal-header">
          <span class="arena-modal-title">LIVE MULTIPLAYER PODS</span>
          <button class="arena-btn arena-btn-ghost btn-xs" onclick="MP.closeLobby()">Close</button>
        </div>
        <div class="modal-content-padding">

          <!-- MAIN VIEW: create / join / browse -->
          <div id="mp-view-main">
            <div class="mp-section">
              <div class="mp-section-title">Create a Pod</div>
              <div class="mp-form-grid">
                <label class="mp-label">Your Name
                  <input id="mp-player-name" class="setup-select mp-input" maxlength="24" placeholder="Planeswalker">
                </label>
                <label class="mp-label">Pod Name
                  <input id="mp-pod-name" class="setup-select mp-input" maxlength="40" placeholder="Friday Night Pod">
                </label>
                <label class="mp-label">Format
                  <select id="mp-format" class="setup-select mp-input" onchange="MP.onFormatChange()"></select>
                </label>
                <label class="mp-label">Players
                  <input id="mp-max-players" class="setup-select mp-input" type="number" min="2" max="4" value="4">
                </label>
                <label class="mp-label">Visibility
                  <select id="mp-visibility" class="setup-select mp-input">
                    <option value="private">Private (code only)</option>
                    <option value="public">Public (listed in lobby)</option>
                  </select>
                </label>
              </div>
              <button class="arena-btn mp-btn-primary" onclick="MP.createPod()">Create Pod</button>
            </div>

            <div class="mp-section">
              <div class="mp-section-title">Join with a Code</div>
              <div class="mp-join-row">
                <input id="mp-join-code" class="setup-select mp-input mp-code-input" maxlength="16" placeholder="FROG-42">
                <button class="arena-btn mp-btn-primary" onclick="MP.joinByCode()">Join</button>
              </div>
            </div>

            <div class="mp-section">
              <div class="mp-section-title-row">
                <span class="mp-section-title">Public Pods</span>
                <button class="arena-btn arena-btn-ghost btn-xs" onclick="MP.refreshList()">Refresh</button>
              </div>
              <div id="mp-public-list" class="mp-public-list">
                <div class="mp-empty">No open public pods right now.</div>
              </div>
            </div>
          </div>

          <!-- WAITING ROOM VIEW -->
          <div id="mp-view-room" style="display:none;">
            <div class="mp-room-header">
              <div>
                <div id="mp-room-name" class="mp-room-title"></div>
                <div id="mp-room-meta" class="mp-room-meta"></div>
              </div>
              <div class="mp-code-badge-wrap">
                <span id="mp-room-code" class="mp-code-badge"></span>
                <button class="arena-btn arena-btn-ghost btn-xs" onclick="MP.copyCode()">Copy Code</button>
              </div>
            </div>
            <div id="mp-room-players" class="mp-players-list"></div>
            <div class="mp-room-actions">
              <button id="mp-start-btn" class="arena-btn mp-btn-primary" onclick="MP.startPod()" style="display:none;">Start Match</button>
              <span id="mp-wait-hint" class="mp-wait-hint">Waiting for the host to start...</span>
              <button class="arena-btn arena-btn-ghost" onclick="MP.leavePod()">Leave Pod</button>
            </div>
          </div>

        </div>
      </div>`;
    document.body.appendChild(wrap);

    // Chat dock (hidden until a match starts)
    const chat = document.createElement('div');
    chat.id = 'mp-chat-dock';
    chat.innerHTML = `
      <button id="mp-chat-toggle" title="Pod chat" onclick="MP.toggleChat()"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/></svg><span>Chat</span><i class="mp-chat-dot"></i></button>
      <div id="mp-chat-panel">
        <div id="mp-chat-log"></div>
        <div class="mp-chat-input-row">
          <input id="mp-chat-input" class="mp-input" maxlength="280" placeholder="Message the pod..."
                 onkeydown="if(event.key==='Enter'){MP.sendChat();}">
          <button class="arena-btn arena-btn-ghost btn-xs" onclick="MP.sendChat()">Send</button>
        </div>
      </div>`;
    document.body.appendChild(chat);
  }

  function showView(id) {
    const main = document.getElementById('mp-view-main');
    const room = document.getElementById('mp-view-room');
    if (main) main.style.display = id === 'mp-view-main' ? '' : 'none';
    if (room) room.style.display = id === 'mp-view-room' ? '' : 'none';
  }

  function openLobby() {
    injectLobby();
    const s = ensureSocket();
    if (!s) return;
    document.getElementById('mp-lobby-overlay').classList.add('open');
    const nameInput = document.getElementById('mp-player-name');
    if (nameInput && !nameInput.value) {
      nameInput.value = localStorage && localStorage.getItem ? (localStorage.getItem('mp-name') || '') : '';
    }
    loadFormats();
    refreshList();
    showView(pod ? 'mp-view-room' : 'mp-view-main');
    if (pod) renderWaitingRoom();
  }

  function closeLobby() {
    const overlay = document.getElementById('mp-lobby-overlay');
    if (overlay) overlay.classList.remove('open');
  }

  function loadFormats() {
    ensureSocket().emit('mp:formats', (res) => {
      if (!res || !res.ok) return;
      formats = res.formats;
      const sel = document.getElementById('mp-format');
      if (!sel) return;
      sel.innerHTML = formats.map(f =>
        `<option value="${f.key}">${f.label} (default ${f.defaultPlayers}P)</option>`
      ).join('');
      onFormatChange();
    });
  }

  function onFormatChange() {
    const sel = document.getElementById('mp-format');
    const num = document.getElementById('mp-max-players');
    const fmt = formats.find(f => f.key === (sel && sel.value));
    if (!fmt || !num) return;
    num.value = fmt.defaultPlayers;
    num.min = fmt.minPlayers;
    num.max = fmt.maxPlayers;
    num.disabled = fmt.minPlayers === fmt.maxPlayers;
  }

  function playerNameOrDefault() {
    const el = document.getElementById('mp-player-name');
    const name = (el && el.value.trim()) || 'Planeswalker';
    try { localStorage.setItem('mp-name', name); } catch (e) {}
    return name;
  }

  function createPod() {
    const opts = {
      playerName: playerNameOrDefault(),
      name: (document.getElementById('mp-pod-name') || {}).value,
      format: (document.getElementById('mp-format') || {}).value,
      maxPlayers: (document.getElementById('mp-max-players') || {}).value,
      visibility: (document.getElementById('mp-visibility') || {}).value,
    };
    ensureSocket().emit('mp:create', opts, (res) => {
      if (!res.ok) return Arena._mpNotify(res.error, 'error');
      pod = res.pod; you = res.you;
      showView('mp-view-room');
      renderWaitingRoom();
    });
  }

  function joinByCode(codeArg) {
    const code = codeArg || (document.getElementById('mp-join-code') || {}).value;
    ensureSocket().emit('mp:join', { code, playerName: playerNameOrDefault() }, (res) => {
      if (!res.ok) return Arena._mpNotify(res.error, 'error');
      pod = res.pod; you = res.you;
      showView('mp-view-room');
      renderWaitingRoom();
    });
  }

  function refreshList() {
    ensureSocket().emit('mp:list', (res) => {
      const box = document.getElementById('mp-public-list');
      if (!box || !res || !res.ok) return;
      if (!res.pods.length) {
        box.innerHTML = '<div class="mp-empty">No open public pods right now.</div>';
        return;
      }
      box.innerHTML = res.pods.map(p => `
        <div class="mp-pod-row">
          <div class="mp-pod-row-info">
            <span class="mp-pod-row-name">${escapeMp(p.name)}</span>
            <span class="mp-pod-row-meta">${escapeMp(p.formatLabel)} - Host: ${escapeMp(p.hostName)} - ${p.playerCount}/${p.maxPlayers}</span>
          </div>
          <button class="arena-btn arena-btn-ghost btn-xs" onclick="MP.joinByCode('${escapeMp(p.code)}')">Join</button>
        </div>`).join('');
    });
  }

  function renderWaitingRoom() {
    if (!pod) return;
    const nameEl = document.getElementById('mp-room-name');
    const metaEl = document.getElementById('mp-room-meta');
    const codeEl = document.getElementById('mp-room-code');
    const listEl = document.getElementById('mp-room-players');
    const startBtn = document.getElementById('mp-start-btn');
    const hint = document.getElementById('mp-wait-hint');
    if (nameEl) nameEl.textContent = pod.name;
    if (metaEl) metaEl.textContent = `${pod.formatLabel} - ${pod.playerCount}/${pod.maxPlayers} players - ${pod.visibility === 'public' ? 'Public' : 'Private'}`;
    if (codeEl) codeEl.textContent = pod.code;
    if (listEl) {
      listEl.innerHTML = pod.players.map(p => `
        <div class="mp-player-row${you && p.seat === you.seat ? ' me' : ''}">
          <span class="mp-seat-badge">Seat ${p.seat}</span>
          <span class="mp-player-name">${escapeMp(p.name)}${you && p.seat === you.seat ? ' (you)' : ''}</span>
          ${p.isHost ? '<span class="mp-host-badge">HOST</span>' : ''}
        </div>`).join('');
    }
    const isHost = you && you.isHost;
    if (startBtn) startBtn.style.display = isHost ? '' : 'none';
    if (hint) hint.style.display = isHost ? 'none' : '';
  }

  function copyCode() {
    if (!pod) return;
    try {
      navigator.clipboard.writeText(pod.code);
      Arena._mpNotify(`Code ${pod.code} copied to clipboard.`, 'success');
    } catch (e) {
      Arena._mpNotify(`Pod code: ${pod.code}`, 'info');
    }
  }

  function leavePod() {
    ensureSocket().emit('mp:leave', () => {});
    pod = null; you = null;
    stopSync();
    inGame = false;
    clearSession();
    showView('mp-view-main');
    refreshList();
  }

  function startPod() {
    ensureSocket().emit('mp:start', (res) => {
      if (res && !res.ok) Arena._mpNotify(res.error, 'error');
    });
  }

  // ── Match start & board sync ──────────────────────────────
  function startMatch(format) {
    inGame = true;
    closeLobby();
    Arena._mpBegin({ seats: pod.players.map(p => ({ seat: p.seat, name: p.name })), mySeat: you.seat, format: (format && format.key) || pod.format });
    document.getElementById('mp-chat-dock').classList.add('active');
    Arena._mpNotify(`Match started: ${escapeMp(pod.name)} (${format ? format.label : pod.formatLabel}). Pick your deck and battle.`, 'success');
    startSync();
    saveSession(true);
  }

  function startSync() {
    stopSync();
    lastSnapshotJson = ''; lastSnapshotAt = 0;
    syncTimer = setInterval(() => {
      if (!inGame || !socket || !socket.connected) return;
      // Nothing goes out while this player is still picking a deck: a board that isn't dealt yet
      // would tell everyone else it is this seat's turn.
      if (!(Arena._state && Arena._state().started)) return;
      let snap;
      try { snap = Arena._mpGetSnapshot(); } catch (e) { return; }
      const json = JSON.stringify(snap);
      // Sent when it changes, and again every few seconds even when it doesn't: a player who was
      // still picking a deck when the last change went out would otherwise see an empty board,
      // hand and library for this seat until this player did something.
      const now = Date.now();
      if (json !== lastSnapshotJson || now - lastSnapshotAt > 2500) {
        lastSnapshotJson = json; lastSnapshotAt = now;
        socket.emit('mp:state', snap);
      }
      saveSession(false);
    }, 400);
  }

  function stopSync() {
    if (syncTimer) { clearInterval(syncTimer); syncTimer = null; }
  }

  // ── Chat ──────────────────────────────────────────────────
  function toggleChat() {
    chatOpen = !chatOpen;
    const panel = document.getElementById('mp-chat-panel');
    if (panel) panel.classList.toggle('open', chatOpen);
    const btn = document.getElementById('mp-chat-toggle');
    if (btn) { btn.classList.toggle('active', chatOpen); if (chatOpen) btn.classList.remove('unread'); }
    const input = document.getElementById('mp-chat-input');
    if (chatOpen && input) input.focus();
  }

  function sendChat() {
    const input = document.getElementById('mp-chat-input');
    const text = input && input.value.trim();
    if (!text) return;
    ensureSocket().emit('mp:action', { kind: 'chat', text });
    appendChat('You', text);
    input.value = '';
  }

  function appendChat(name, text) {
    const log = document.getElementById('mp-chat-log');
    if (!log) return;
    const row = document.createElement('div');
    row.className = 'mp-chat-msg';
    row.innerHTML = `<span class="mp-chat-name">${escapeMp(name)}:</span> ${escapeMp(text)}`;
    log.appendChild(row);
    log.scrollTop = log.scrollHeight;
    const btn = document.getElementById('mp-chat-toggle');
    if (btn && !chatOpen && name !== 'You') btn.classList.add('unread');
  }

  // Non-chat table actions; the server caps payload size and relays to the pod.
  function sendAction(kind, data) {
    if (!inGame || !socket || !socket.connected) return;
    socket.emit('mp:action', { kind: String(kind), data });
  }

  function escapeMp(text) {
    const div = document.createElement('div');
    div.textContent = String(text == null ? '' : text);
    return div.innerHTML;
  }

  // A reload mid-match lands back in the same seat.
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', resumeSavedMatch);
  else setTimeout(resumeSavedMatch, 0);
  // Save one last time when the tab goes away, so the newest hand is kept.
  window.addEventListener('pagehide', () => saveSession(true));

  return {
    openLobby, closeLobby, createPod, joinByCode, refreshList, copyCode,
    leavePod, startPod, onFormatChange, toggleChat, sendChat, sendAction,
  };
})();
