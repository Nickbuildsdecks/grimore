/* ============================================================
   GRIMORE PLAY REALM — sandbox.js
   Tabletop-first MTG battlefield: every zone, free card movement,
   counters, tokens, attachments, arrows, undo, AI opponents,
   rules-assist (CR 704 SBAs) and live multiplayer board sync.
   ============================================================ */

'use strict';

// ── HTML Escape Helper ────────────────────────────────────
function escapeHtml(text) {
  if (typeof text !== 'string') return text == null ? '' : String(text);
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}

// ── MTG Comprehensive Rules Reference ────────────────────────
const MTG_RULES = {
  '103.8a': 'In a two-player game, the player who plays first skips the draw step of their first turn.',
  '116.1': 'Players may cast spells and activate abilities only when they have priority.',
  '302.6': 'A creature can\'t attack unless it has been under its controller\'s control continuously since their most recent turn began.',
  '305.2': 'A player can normally play one land during each of their turns.',
  '307.1': 'Sorceries can only be cast during your main phase when the stack is empty.',
  '402.2': 'Each player has a maximum hand size of seven cards at cleanup.',
  '508.1': 'Attacking creatures are declared during the declare attackers step.',
  '509.1': 'The defending player declares blockers with untapped creatures they control.',
  '510.1': 'Combat damage is assigned and dealt simultaneously.',
  '704.5a': 'If a player has 0 or less life, that player loses the game.',
  '704.5b': 'A player who attempted to draw from an empty library loses the game.',
  '704.5c': 'A player with ten or more poison counters loses the game.',
  '704.5f': 'A creature with toughness 0 or less is put into its owner\'s graveyard.',
  '704.5g': 'A creature with lethal damage marked on it is destroyed.',
  '704.5i': 'A planeswalker with 0 loyalty is put into its owner\'s graveyard.',
  '704.5j': 'Legend rule: if a player controls two or more legendary permanents with the same name, they choose one and the rest go to the graveyard.',
  '903.8': 'Commander tax: casting your commander from the command zone costs {2} more for each previous time.',
  '903.9a': 'If a commander would go to a graveyard or exile, its owner may put it into the command zone instead.',
  '903.10a': 'A player dealt 21 or more combat damage by the same commander loses the game.',
};

// ── Turn structure ────────────────────────────────────────────
const PHASE_ORDER = [
  'untap', 'upkeep', 'draw', 'main1',
  'beginCombat', 'declareAttackers', 'declareBlockers', 'combat', 'endCombat',
  'main2', 'end', 'cleanup'
];
const PHASE_LABELS = {
  untap: 'Untap', upkeep: 'Upkeep', draw: 'Draw', main1: 'Main 1',
  beginCombat: 'Begin Combat', declareAttackers: 'Attackers', declareBlockers: 'Blockers',
  combat: 'Damage', endCombat: 'End Combat', main2: 'Main 2', end: 'End Step', cleanup: 'Cleanup'
};
// Phase-track groups shown on the midline
const PHASE_GROUPS = [
  { key: 'beginning', label: 'Beginning', steps: ['untap', 'upkeep', 'draw'] },
  { key: 'main1', label: 'Main 1', steps: ['main1'] },
  { key: 'combat', label: 'Combat', steps: ['beginCombat', 'declareAttackers', 'declareBlockers', 'combat', 'endCombat'] },
  { key: 'main2', label: 'Main 2', steps: ['main2'] },
  { key: 'ending', label: 'End', steps: ['end', 'cleanup'] },
];
const COMBAT_PHASES = ['beginCombat', 'declareAttackers', 'declareBlockers', 'combat', 'endCombat'];
const MAIN_PHASES = ['main1', 'main2'];

// ── Counter catalogue ───────────────────────────────────────────
const COUNTER_TYPES = [
  { key: '+1/+1', label: '+1/+1', color: '#22c55e' },
  { key: '-1/-1', label: '-1/-1', color: '#ef4444' },
  { key: 'loyalty', label: 'Loyalty', color: '#f59e0b' },
  { key: 'charge', label: 'Charge', color: '#38bdf8' },
  { key: 'shield', label: 'Shield', color: '#a3e635' },
  { key: 'stun', label: 'Stun', color: '#fb923c' },
  { key: 'oil', label: 'Oil', color: '#a855f7' },
  { key: 'lore', label: 'Lore', color: '#e879f9' },
  { key: 'time', label: 'Time', color: '#60a5fa' },
  { key: 'quest', label: 'Quest', color: '#facc15' },
  { key: 'age', label: 'Age', color: '#94a3b8' },
  { key: 'fade', label: 'Fade', color: '#cbd5e1' },
  { key: 'level', label: 'Level', color: '#34d399' },
  { key: 'flying', label: 'Flying', color: '#93c5fd' },
  { key: 'deathtouch', label: 'Deathtouch', color: '#4ade80' },
  { key: 'lifelink', label: 'Lifelink', color: '#fda4af' },
  { key: 'indestructible', label: 'Indestr.', color: '#fde68a' },
];
const COUNTER_COLOR = Object.fromEntries(COUNTER_TYPES.map(c => [c.key, c.color]));

const PLAYER_COUNTERS = [
  { key: 'poison', label: 'Poison' },
  { key: 'energy', label: 'Energy' },
  { key: 'experience', label: 'Experience' },
  { key: 'rad', label: 'Rad' },
  { key: 'tickets', label: 'Tickets' },
];

// ── Token presets (rendered as frames; art from Scryfall when searched) ──
const TOKEN_PRESETS = [
  { name: 'Treasure', typeLine: 'Token Artifact — Treasure', oracle: '{T}, Sacrifice this artifact: Add one mana of any color.', colors: 'C' },
  { name: 'Food', typeLine: 'Token Artifact — Food', oracle: '{2}, {T}, Sacrifice this artifact: You gain 3 life.', colors: 'C' },
  { name: 'Clue', typeLine: 'Token Artifact — Clue', oracle: '{2}, Sacrifice this artifact: Draw a card.', colors: 'C' },
  { name: 'Blood', typeLine: 'Token Artifact — Blood', oracle: '{1}, {T}, Discard a card, Sacrifice this artifact: Draw a card.', colors: 'C' },
  { name: 'Map', typeLine: 'Token Artifact — Map', oracle: '{1}, {T}, Sacrifice this artifact: Target creature you control explores.', colors: 'C' },
  { name: 'Soldier', typeLine: 'Token Creature — Soldier', power: 1, toughness: 1, colors: 'W' },
  { name: 'Spirit', typeLine: 'Token Creature — Spirit', power: 1, toughness: 1, oracle: 'Flying', colors: 'W' },
  { name: 'Human', typeLine: 'Token Creature — Human', power: 1, toughness: 1, colors: 'W' },
  { name: 'Angel', typeLine: 'Token Creature — Angel', power: 4, toughness: 4, oracle: 'Flying', colors: 'W' },
  { name: 'Faerie', typeLine: 'Token Creature — Faerie', power: 1, toughness: 1, oracle: 'Flying', colors: 'U' },
  { name: 'Zombie', typeLine: 'Token Creature — Zombie', power: 2, toughness: 2, colors: 'B' },
  { name: 'Rat', typeLine: 'Token Creature — Rat', power: 1, toughness: 1, colors: 'B' },
  { name: 'Goblin', typeLine: 'Token Creature — Goblin', power: 1, toughness: 1, colors: 'R' },
  { name: 'Dragon', typeLine: 'Token Creature — Dragon', power: 5, toughness: 5, oracle: 'Flying', colors: 'R' },
  { name: 'Saproling', typeLine: 'Token Creature — Saproling', power: 1, toughness: 1, colors: 'G' },
  { name: 'Elf Warrior', typeLine: 'Token Creature — Elf Warrior', power: 1, toughness: 1, colors: 'G' },
  { name: 'Wolf', typeLine: 'Token Creature — Wolf', power: 2, toughness: 2, colors: 'G' },
  { name: 'Beast', typeLine: 'Token Creature — Beast', power: 3, toughness: 3, colors: 'G' },
  { name: 'Insect', typeLine: 'Token Creature — Insect', power: 1, toughness: 1, colors: 'G' },
  { name: 'Thopter', typeLine: 'Token Artifact Creature — Thopter', power: 1, toughness: 1, oracle: 'Flying', colors: 'C' },
  { name: 'Construct', typeLine: 'Token Artifact Creature — Construct', power: 0, toughness: 0, colors: 'C' },
  { name: 'Golem', typeLine: 'Token Artifact Creature — Golem', power: 3, toughness: 3, colors: 'C' },
];

// ── Card Type Detection ──────────────────────────────────────
function detectCardTypes(card) {
  // Card TYPES come from the type line only; keywords from oracle text with word boundaries.
  const typeLine = (card.typeLine || card.type_line || card.type || '').toLowerCase();
  const oracle = (card.oracle || card.text || card.oracle_text || card.oracleText || '').toLowerCase();
  const kw = (word) => new RegExp(`\\b${word}\\b`).test(oracle);
  const doubleStrike = kw('double strike');
  return {
    isCreature: typeLine.includes('creature'),
    isLand: typeLine.includes('land'),
    isInstant: typeLine.includes('instant'),
    isSorcery: typeLine.includes('sorcery'),
    isArtifact: typeLine.includes('artifact'),
    isEnchantment: typeLine.includes('enchantment'),
    isPlaneswalker: typeLine.includes('planeswalker'),
    isBattle: typeLine.includes('battle'),
    isAura: typeLine.includes('aura'),
    isEquipment: typeLine.includes('equipment'),
    isToken: typeLine.includes('token'),
    isBasic: typeLine.includes('basic'),
    hasHaste: kw('haste'),
    hasVigilance: kw('vigilance'),
    hasFlying: kw('flying'),
    hasDeathtouch: kw('deathtouch'),
    hasLifelink: kw('lifelink'),
    hasReach: kw('reach'),
    hasFlash: kw('flash'),
    hasFirstStrike: kw('first strike') && !doubleStrike,
    hasDoubleStrike: doubleStrike,
    hasTrample: kw('trample'),
    hasIndestructible: kw('indestructible'),
    hasMenace: kw('menace'),
    hasDefender: kw('defender'),
    hasShroud: kw('shroud'),
    hasHexproof: kw('hexproof'),
    isLegendary: typeLine.includes('legendary'),
  };
}

// ── Power/Toughness Parser ───────────────────────────────────
function parsePT(card) {
  const pt = card.power_toughness || card.pt || '';
  if (pt && String(pt).includes('/')) {
    const parts = String(pt).split('/');
    return { power: parseInt(parts[0]) || 0, toughness: parseInt(parts[1]) || 0 };
  }
  if (card.power !== undefined && card.power !== null && card.power !== '') {
    return { power: parseInt(card.power) || 0, toughness: parseInt(card.toughness) || 0 };
  }
  return null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ── Main Arena Engine ────────────────────────────────────────
const Arena = (() => {

  // ── tiny DOM helpers ──────────────────────────────────────
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }
  function svgIcon(id, cls) {
    const ns = 'http://www.w3.org/2000/svg';
    const s = document.createElementNS(ns, 'svg');
    if (cls) s.setAttribute('class', cls);
    const u = document.createElementNS(ns, 'use');
    u.setAttribute('href', '#' + id);
    s.appendChild(u);
    return s;
  }
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  // ── Settings (persisted) ──────────────────────────────────
  const SETTINGS_KEY = 'grimore.play.settings.v2';
  const settings = Object.assign({
    sound: true,
    particles: true,
    autoUntap: true,
    autoDraw: true,
    rulesMode: 'assist',      // 'assist' warns, 'strict' blocks, 'off' silent
    cardScale: 1,             // 0.8 – 1.3 multiplier on max card size
    stackIdentical: true,     // group identical lands/tokens into stacks
    clickToPlay: true,        // single-click a hand card plays it
    hoverPreview: true,
    freeMulligan: true,       // first mulligan free in commander formats
    autoSBA: true,
  }, (() => { try { return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}; } catch (e) { return {}; } })());
  function saveSettings() { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (e) {} }

  // ── Game state ────────────────────────────────────────────
  function blankZones() { return { library: [], hand: [], battlefield: [], graveyard: [], exile: [], command: [] }; }
  function makePlayer(id, name, extra) {
    return Object.assign({
      id, name, life: 20, counters: {}, cmdDamage: {}, zones: blankZones(),
      isAI: false, isRemote: false, isDummy: false, eliminated: false,
      landsThisTurn: 0, cmdTax: {}, deckName: '', handCount: 0, libraryCount: 0,
      phase: null, monarch: false, mpSeat: null,
    }, extra || {});
  }

  let state = {
    initialized: false,
    started: false,
    format: 'modern',
    mode: 'solo',               // solo | goldfish | mp | replay
    seats: ['me', 'p2'],        // turn order
    players: { me: makePlayer('me', 'You'), p2: makePlayer('p2', 'Grim (AI)', { isAI: true }) },
    activeSeat: 'me',
    firstSeat: 'me',
    turn: 1,
    myTurnCount: 0,
    phase: 'main1',
    phaseIdx: PHASE_ORDER.indexOf('main1'),
    stack: [],
    arrows: [],                 // { id, from:{seat,uid}, to:{seat,uid|null}, color }
    selection: new Set(),
    undo: [],
    nextUid: 1,
    focusOpp: 'p2',
    gameOver: false,
    attackers: new Map(),       // uid -> defending seat  (my attacks)
    blocks: new Map(),          // my blocker uid -> attacker uid (vs AI attacks)
    incoming: null,             // { seat, attackers:[uid], targets:{uid:seat} } AI attacking me
    aiBusy: false,
    mode2: null,                // interaction mode: { kind:'target'|'attach'|'counter'|'block', ... }
    replay: { active: false, match: null, stepIdx: 0, autoPlay: false, interval: null },
    cmdMatrix: {},
    lastDeck: null, lastOppDecks: [],
    viewer: null,               // { seat, zone, filter, cards (snapshot for 'top N') }
    mpMySeat: null,
    _mpSlotBySeat: {},
  };
  const me = () => state.players.me;
  const P = (seat) => state.players[seat];
  const opponents = () => state.seats.filter(s => s !== 'me').map(s => state.players[s]).filter(Boolean);
  const isCommanderFormat = () => state.format === 'edh' || state.format === 'pod';
  const isMyTurn = () => state.activeSeat === 'me';

  // ── Card model ────────────────────────────────────────────
  // Every card instance on the table is a plain object so the whole table can be
  // snapshotted for undo (structuredClone) and serialised for multiplayer.
  function makeCard(raw, owner) {
    raw = raw || {};
    const pt = parsePT(raw);
    const c = {
      uid: 'c' + (state.nextUid++),
      owner: owner || 'me',
      name: raw.name || raw.card_name || 'Card',
      sid: UUID_RE.test(raw.scryfallId || raw.scryfall_id || raw.sid || '') ? (raw.scryfallId || raw.scryfall_id || raw.sid) : null,
      img: raw.img || null,
      imgBack: raw.imgBack || null,
      typeLine: raw.typeLine || raw.type_line || raw.type || '',
      oracle: raw.oracle || raw.oracle_text || raw.oracleText || raw.text || '',
      manaCost: raw.manaCost || raw.mana_cost || '',
      cmc: Number(raw.cmc) || 0,
      power: pt ? pt.power : null,
      toughness: pt ? pt.toughness : null,
      loyalty: raw.loyalty != null && raw.loyalty !== '' ? parseInt(raw.loyalty) : null,
      colors: raw.colors || '',
      faces: raw.faces || null,
      tokenParts: raw.tokenParts || null,
      isToken: !!(raw.isToken || raw._isToken || /\btoken\b/i.test(raw.typeLine || raw.type_line || '')),
      isCommander: !!(raw.isCommander || raw.is_commander),
      tapped: false, faceDown: false, flipped: false,
      counters: {}, ptMod: { p: 0, t: 0 }, damage: 0,
      row: null, attachedTo: null, sick: false, note: '', doesntUntap: false,
      hydrated: !!raw.hydrated,
    };
    return c;
  }
  const typesOf = (c) => detectCardTypes(faceOf(c));
  function faceOf(c) {
    if (c.flipped && c.faces && c.faces[1]) return Object.assign({}, c, c.faces[1]);
    return c;
  }
  function basePT(c) {
    const f = faceOf(c);
    if (f.power === null || f.power === undefined || f.toughness === null || f.toughness === undefined) return null;
    return { power: Number(f.power) || 0, toughness: Number(f.toughness) || 0 };
  }
  function effectivePT(c) {
    const b = basePT(c);
    if (!b) return null;
    const pp = c.counters['+1/+1'] || 0, mm = c.counters['-1/-1'] || 0;
    return { power: b.power + pp - mm + (c.ptMod.p || 0), toughness: b.toughness + pp - mm + (c.ptMod.t || 0), base: b };
  }
  function defaultRow(c) {
    const t = typesOf(c);
    if (t.isCreature || t.isPlaneswalker || t.isBattle) return 'front';
    return 'back';
  }

  // ── Card images ───────────────────────────────────────────
  // Only well-formed Scryfall UUIDs are ever put into CDN paths: remote pod members
  // control these fields, and a raw string could otherwise break out of the URL.
  function cdnUrl(sid, size, back) {
    if (!sid || !UUID_RE.test(sid)) return null;
    return `https://cards.scryfall.io/${size}/${back ? 'back' : 'front'}/${sid.charAt(0)}/${sid.charAt(1)}/${sid}.jpg`;
  }
  function sizeSwap(url, size) {
    if (!url) return url;
    return url.replace(/\/(small|normal|large|png|art_crop|border_crop)\//, `/${size}/`);
  }
  function imgUrl(c, size = 'normal') {
    if (!c) return null;
    if (c.faceDown) return null;
    if (c.flipped) {
      if (c.faces && c.faces[1] && c.faces[1].img) return sizeSwap(c.faces[1].img, size);
      if (c.imgBack) return sizeSwap(c.imgBack, size);
      if (c.sid) return cdnUrl(c.sid, size, true);
    }
    if (c.img) return sizeSwap(c.img, size);
    if (c.sid) return cdnUrl(c.sid, size, false);
    if (c.isToken && !c.hydrated) return null;      // custom tokens render as a frame
    if (!c.name || c.name === 'Card') return null;
    return `https://api.scryfall.com/cards/named?exact=${encodeURIComponent(c.name)}&format=image&version=${size}`;
  }
  const hasBackFace = (c) => !!((c.faces && c.faces[1]) || c.imgBack);

  // ── Scryfall hydration ────────────────────────────────────
  // Fills in art, oracle text, P/T, loyalty, DFC faces and the tokens a card makes,
  // so user decks (which may only carry a name) play like a real client.
  const CACHE_KEY = 'grimore.play.cardcache.v1';
  let cardCache = (() => { try { return JSON.parse(localStorage.getItem(CACHE_KEY)) || {}; } catch (e) { return {}; } })();
  function persistCache() {
    try {
      const keys = Object.keys(cardCache);
      if (keys.length > 1800) keys.slice(0, keys.length - 1500).forEach(k => delete cardCache[k]);
      localStorage.setItem(CACHE_KEY, JSON.stringify(cardCache));
    } catch (e) {}
  }
  function slimScryfall(sc) {
    const faces = Array.isArray(sc.card_faces) ? sc.card_faces : null;
    const twoImageFaces = faces && faces.length > 1 && faces[0].image_uris;
    const front = twoImageFaces ? faces[0] : sc;
    const d = {
      name: sc.name, sid: sc.id,
      img: (sc.image_uris && sc.image_uris.normal) || (front.image_uris && front.image_uris.normal) || null,
      typeLine: (front.type_line || sc.type_line || ''),
      oracle: front.oracle_text != null ? front.oracle_text : (sc.oracle_text || (faces ? faces.map(f => f.oracle_text).join('\n//\n') : '')),
      manaCost: front.mana_cost != null ? front.mana_cost : (sc.mana_cost || ''),
      cmc: sc.cmc || 0,
      power: front.power != null ? front.power : (sc.power != null ? sc.power : null),
      toughness: front.toughness != null ? front.toughness : (sc.toughness != null ? sc.toughness : null),
      loyalty: front.loyalty != null ? front.loyalty : (sc.loyalty != null ? sc.loyalty : null),
      colors: (sc.colors || sc.color_identity || []).join(''),
      faces: null, tokenParts: null,
    };
    if (twoImageFaces) {
      d.faces = faces.slice(0, 2).map(f => ({
        name: f.name, typeLine: f.type_line || '', oracle: f.oracle_text || '', manaCost: f.mana_cost || '',
        power: f.power != null ? f.power : null, toughness: f.toughness != null ? f.toughness : null,
        loyalty: f.loyalty != null ? f.loyalty : null, img: (f.image_uris && f.image_uris.normal) || null,
      }));
    }
    if (Array.isArray(sc.all_parts)) {
      const toks = sc.all_parts.filter(p => p.component === 'token' || (p.type_line || '').includes('Emblem'));
      if (toks.length) d.tokenParts = toks.map(p => ({ id: p.id, name: p.name, typeLine: p.type_line }));
    }
    return d;
  }
  function applyData(c, d) {
    if (!d) return;
    c.sid = d.sid || c.sid; c.img = d.img || c.img;
    if (d.typeLine) c.typeLine = d.typeLine;
    if (d.oracle) c.oracle = d.oracle;
    if (d.manaCost) c.manaCost = d.manaCost;
    if (d.cmc != null) c.cmc = d.cmc;
    if (d.power != null && d.power !== '') { c.power = parseInt(d.power) || 0; c.toughness = parseInt(d.toughness) || 0; }
    if (d.loyalty != null && d.loyalty !== '') c.loyalty = parseInt(d.loyalty) || 0;
    if (d.colors) c.colors = d.colors;
    c.faces = d.faces || c.faces;
    c.tokenParts = d.tokenParts || c.tokenParts;
    c.hydrated = true;
  }
  const cacheKey = (name) => String(name || '').toLowerCase().trim();
  function allMyCards() {
    const out = [];
    Object.values(state.players).forEach(p => {
      if (p.isRemote) return;
      Object.values(p.zones).forEach(z => z.forEach(c => out.push(c)));
    });
    state.stack.forEach(s => s.card && out.push(s.card));
    return out;
  }
  async function hydrateAll() {
    const cards = allMyCards().filter(c => !c.hydrated && !c.isToken);
    // apply cached first
    cards.forEach(c => { const d = cardCache[cacheKey(c.name)]; if (d) applyData(c, d); });
    const missing = [...new Set(cards.filter(c => !c.hydrated).map(c => c.name))].filter(Boolean);
    if (missing.length) {
      for (let i = 0; i < missing.length; i += 75) {
        const chunk = missing.slice(i, i + 75);
        try {
          const res = await fetch('https://api.scryfall.com/cards/collection', {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
            body: JSON.stringify({ identifiers: chunk.map(n => ({ name: n.split(' // ')[0] })) }),
          });
          if (!res.ok) break;
          const data = await res.json();
          (data.data || []).forEach(sc => {
            const d = slimScryfall(sc);
            cardCache[cacheKey(sc.name)] = d;
            if (sc.name.includes(' // ')) cardCache[cacheKey(sc.name.split(' // ')[0])] = d;
          });
        } catch (e) { break; }
        if (i + 75 < missing.length) await sleep(110);
      }
      persistCache();
      allMyCards().forEach(c => { if (!c.hydrated) { const d = cardCache[cacheKey(c.name)] || cardCache[cacheKey(c.name.split(' // ')[0])]; if (d) applyData(c, d); } });
    }
    // planeswalkers already on the battlefield get starting loyalty once we know it
    allMyCards().forEach(c => { if (c.loyalty != null && typesOf(c).isPlaneswalker && c.counters.loyalty === undefined && c.row) c.counters.loyalty = c.loyalty; });
    requestRender();
    if (state.toolOpen === 'tokens') renderToolPanel();
  }

  // ════════════════════════════════════════════════════════════
  //  FEEDBACK: toasts, game log, audio, particles, beams
  // ════════════════════════════════════════════════════════════
  function toast(msg, type = 'info', ruleId = null, actions = null) {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const t = el('div', `arena-toast toast-${type}`);
    const body = el('div', 'toast-msg');
    body.innerHTML = msg;
    t.appendChild(body);
    if (ruleId) t.appendChild(el('span', 'toast-rule-cite', `CR ${ruleId}`));
    if (actions && actions.length) {
      const row = el('div', 'toast-actions');
      actions.forEach(a => {
        const b = el('button', 'toast-btn', a.label);
        b.addEventListener('click', () => { try { a.fn(); } finally { t.remove(); } });
        row.appendChild(b);
      });
      t.appendChild(row);
    }
    container.appendChild(t);
    while (container.children.length > 5) container.removeChild(container.firstChild);
    const ttl = actions && actions.length ? 7000 : 3800;
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, ttl);
  }

  // Game log + rules advisor feed. Rule citations render as A2UI rule banners.
  function advise(msg, type = 'info', ruleId = null) {
    const feed = document.getElementById('advisor-rules-feed');
    if (!feed) return;
    if (ruleId && window.A2UI) {
      window.A2UI.render({
        type: 'a2ui_widget',
        component: 'A2UIRuleBanner',
        props: { ruleId: `Rule ${ruleId}`, text: String(msg).replace(/<[^>]*>/g, '') + (MTG_RULES[ruleId] ? ' — ' + MTG_RULES[ruleId] : '') }
      }, feed);
    } else {
      const row = el('div', `rules-message ${type}`);
      const stamp = el('span', 'log-turn', `T${state.turn}`);
      row.appendChild(stamp);
      const span = el('span');
      span.innerHTML = msg;
      row.appendChild(span);
      feed.appendChild(row);
    }
    feed.scrollTop = feed.scrollHeight;
    while (feed.children.length > 250) feed.removeChild(feed.firstChild);
    const advisor = document.getElementById('arena-advisor');
    if (advisor && !advisor.classList.contains('open') && (type === 'warning' || type === 'error' || ruleId)) {
      const dot = document.getElementById('advisor-unread-dot');
      if (dot) dot.style.display = 'inline-block';
    }
  }
  const log = (msg) => advise(msg, 'log');
  const nm = (c) => `<strong>${escapeHtml(c && !c.faceDown ? c.name : 'a face-down card')}</strong>`;
  const pname = (seat) => escapeHtml(P(seat) ? (seat === 'me' ? 'You' : P(seat).name) : seat);

  // ── Web Audio synthesizer ──────────────────────────────────
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  let audioCtx = null;
  function playAudioSound(type) {
    if (!settings.sound) return;
    try {
      if (!audioCtx && AudioCtx) audioCtx = new AudioCtx();
      if (!audioCtx) return;
      if (audioCtx.state === 'suspended') audioCtx.resume();
      const now = audioCtx.currentTime;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      const filter = audioCtx.createBiquadFilter();
      filter.type = 'lowpass'; filter.frequency.value = 2400;
      osc.connect(filter); filter.connect(gain); gain.connect(audioCtx.destination);
      const tone = (wave, f0, f1, vol, dur) => {
        osc.type = wave;
        osc.frequency.setValueAtTime(f0, now);
        if (f1) osc.frequency.exponentialRampToValueAtTime(f1, now + dur);
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.exponentialRampToValueAtTime(vol, now + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
        osc.start(now); osc.stop(now + dur + 0.02);
      };
      switch (type) {
        case 'card_draw': tone('triangle', 620, 940, 0.06, 0.09); break;
        case 'card_play': tone('triangle', 420, 680, 0.07, 0.12); break;
        case 'land_play': tone('triangle', 170, 260, 0.11, 0.2); break;
        case 'spell_cast': tone('sawtooth', 240, 720, 0.07, 0.26); break;
        case 'creature_cast': tone('square', 260, 520, 0.06, 0.22); break;
        case 'tap_mana': case 'mana_tap': case 'tap': tone('sine', 700, 520, 0.06, 0.07); break;
        case 'untap': tone('sine', 520, 700, 0.05, 0.07); break;
        case 'combat_hit': tone('sawtooth', 130, 55, 0.16, 0.3); break;
        case 'phase_step': tone('sine', 480, null, 0.035, 0.07); break;
        case 'counter': tone('sine', 880, 990, 0.045, 0.06); break;
        case 'shuffle': tone('triangle', 300, 900, 0.04, 0.25); break;
        case 'dice': tone('square', 900, 300, 0.05, 0.18); break;
        case 'life_gain': tone('sine', 523, 784, 0.09, 0.22); break;
        case 'life_damage': tone('square', 190, 70, 0.1, 0.18); break;
        case 'game_over': tone('sawtooth', 220, 55, 0.18, 0.6); break;
        case 'victory': tone('triangle', 523, 1046, 0.12, 0.55); break;
        default: tone('sine', 440, null, 0.03, 0.05);
      }
    } catch (e) { /* audio is optional */ }
  }

  // ── Ambient particle canvas (magnetic mouse aura) ──────────
  let canvasStop = null;
  function initCanvas() {
    const canvas = document.getElementById('arena-canvas-bg');
    if (!canvas) return;
    if (canvasStop) { canvasStop(); canvasStop = null; }
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!settings.particles || reduce) { canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height); return; }
    const ctx = canvas.getContext('2d');
    let raf;
    const resize = () => { canvas.width = window.innerWidth; canvas.height = window.innerHeight; };
    window.addEventListener('resize', resize);
    resize();
    const MANA_COLORS = ['rgba(245,240,216,0.55)', 'rgba(96,165,250,0.5)', 'rgba(168,85,247,0.55)', 'rgba(248,113,113,0.45)', 'rgba(74,222,128,0.45)'];
    const particles = Array.from({ length: 38 }, (_, i) => ({
      x: Math.random() * window.innerWidth, y: Math.random() * window.innerHeight,
      r: Math.random() * 1.6 + 0.6, vy: -(Math.random() * 0.25 + 0.05), vx: (Math.random() - 0.5) * 0.1,
      color: MANA_COLORS[i % MANA_COLORS.length], phase: Math.random() * Math.PI * 2,
    }));
    let mouseX = -1000, mouseY = -1000;
    const onMouseMove = (e) => { mouseX = e.clientX; mouseY = e.clientY; };
    window.addEventListener('mousemove', onMouseMove);
    function draw(t) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      particles.forEach(p => {
        const dx = mouseX - p.x, dy = mouseY - p.y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist < 160 && dist > 0) { const force = (160 - dist) / 160 * 0.012; p.x += (dx / dist) * force * 10; p.y += (dy / dist) * force * 10; }
        ctx.globalAlpha = 0.25 + 0.2 * Math.sin((t || 0) / 900 + p.phase);
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fillStyle = p.color; ctx.fill();
        p.x += p.vx; p.y += p.vy;
        if (p.y < -10) { p.y = canvas.height + 10; p.x = Math.random() * canvas.width; }
        if (p.x < -10) p.x = canvas.width + 10;
        if (p.x > canvas.width + 10) p.x = -10;
      });
      ctx.globalAlpha = 1;
      raf = requestAnimationFrame(draw);
    }
    raf = requestAnimationFrame(draw);
    canvasStop = () => { cancelAnimationFrame(raf); window.removeEventListener('resize', resize); window.removeEventListener('mousemove', onMouseMove); };
    return canvasStop;
  }

  // ── Visual spell-target beams & combat arrows ──────────────
  // Transient beams (cast/target flashes). Persistent arrows are drawn by renderArrows().
  function drawTargetBeam(sourceEl, targetEl, isCombat = false) {
    const svg = document.getElementById('combat-arrows-svg');
    if (!svg || !sourceEl || !targetEl) return;
    const s = sourceEl.getBoundingClientRect(), t = targetEl.getBoundingClientRect();
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', curvePath(s.left + s.width / 2, s.top + s.height / 2, t.left + t.width / 2, t.top + t.height / 2));
    path.setAttribute('class', isCombat ? 'combat-attack-line' : 'target-beam-line');
    path.setAttribute('marker-end', isCombat ? 'url(#arrowhead-red)' : 'url(#arrowhead-violet)');
    path.dataset.transient = '1';
    svg.appendChild(path);
    setTimeout(() => { if (path.parentNode) path.parentNode.removeChild(path); }, 1600);
  }
  function clearTargetBeams() {
    const svg = document.getElementById('combat-arrows-svg');
    if (!svg) return;
    svg.querySelectorAll('[data-transient]').forEach(l => l.remove());
  }
  function curvePath(x1, y1, x2, y2) {
    const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
    const dx = x2 - x1, dy = y2 - y1;
    const len = Math.sqrt(dx * dx + dy * dy) || 1;
    const bend = Math.min(80, len * 0.18);
    const cx = mx - (dy / len) * bend, cy = my + (dx / len) * bend;
    return `M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`;
  }
  function floatNumber(targetEl, delta, cls) {
    if (!targetEl) return;
    const r = targetEl.getBoundingClientRect();
    const f = el('div', `floating-number ${cls || (delta >= 0 ? 'gain' : 'damage')}`, `${delta > 0 ? '+' : ''}${delta}`);
    f.style.left = `${r.left + r.width / 2}px`;
    f.style.top = `${r.top + r.height / 2}px`;
    document.body.appendChild(f);
    setTimeout(() => f.remove(), 1100);
  }

  // ════════════════════════════════════════════════════════════
  //  UNDO — full-table snapshots of everything this client owns
  // ════════════════════════════════════════════════════════════
  function snapshotLocal() {
    const players = {};
    Object.entries(state.players).forEach(([k, p]) => { if (!p.isRemote) players[k] = p; });
    return structuredClone({
      players, stack: state.stack, arrows: state.arrows.filter(a => a.from.seat === 'me' || !P(a.from.seat) || !P(a.from.seat).isRemote),
      turn: state.turn, phase: state.phase, activeSeat: state.activeSeat, myTurnCount: state.myTurnCount,
      attackers: [...state.attackers.entries()], nextUid: state.nextUid, gameOver: state.gameOver,
    });
  }
  function checkpoint(label) {
    if (!state.started) return;
    state.undo.push({ label, snap: snapshotLocal() });
    if (state.undo.length > 60) state.undo.shift();
  }
  function undo() {
    const entry = state.undo.pop();
    if (!entry) { toast('Nothing to undo.', 'info'); return; }
    const s = entry.snap;
    Object.entries(s.players).forEach(([k, p]) => { state.players[k] = p; });
    state.stack = s.stack;
    const remoteArrows = state.arrows.filter(a => P(a.from.seat) && P(a.from.seat).isRemote);
    state.arrows = s.arrows.concat(remoteArrows);
    state.turn = s.turn; state.phase = s.phase; state.phaseIdx = PHASE_ORDER.indexOf(s.phase);
    state.activeSeat = s.activeSeat; state.myTurnCount = s.myTurnCount;
    state.attackers = new Map(s.attackers); state.nextUid = Math.max(state.nextUid, s.nextUid);
    state.gameOver = s.gameOver;
    state.selection.clear();
    hideOverlay('sandbox-game-over');
    log(`Undid: ${escapeHtml(entry.label)}`);
    toast(`Undid: ${escapeHtml(entry.label)}`, 'info');
    requestRender();
  }

  // ════════════════════════════════════════════════════════════
  //  ZONES — every card movement goes through moveCard()
  // ════════════════════════════════════════════════════════════
  function findCard(uid) {
    uid = String(uid);
    for (const [seat, p] of Object.entries(state.players)) {
      for (const [zone, arr] of Object.entries(p.zones)) {
        const i = arr.findIndex(c => c.uid === uid);
        if (i >= 0) return { card: arr[i], seat, zone, index: i };
      }
    }
    const si = state.stack.findIndex(s => s.card.uid === uid);
    if (si >= 0) return { card: state.stack[si].card, seat: state.stack[si].controller, zone: 'stack', index: si };
    return null;
  }
  const cardByUid = (uid) => { const f = findCard(uid); return f ? f.card : null; };
  function canControl(seat) {
    const p = P(seat);
    if (!p) return false;
    if (p.isRemote) return false;
    if (state.mode === 'mp') return seat === 'me';
    return true; // solo: you may adjust any local board (tabletop freedom)
  }

  function resetOnLeave(c) {
    c.tapped = false; c.counters = {}; c.ptMod = { p: 0, t: 0 }; c.damage = 0;
    c.attachedTo = null; c.sick = false; c.faceDown = false; c.flipped = false; c.row = null; c.doesntUntap = false;
  }

  // opts: { index, row, toBottom, tapped, faceDown, silent, fromCast }
  function moveCard(uid, toSeat, toZone, opts = {}) {
    const loc = findCard(uid);
    if (!loc) return null;
    const c = loc.card;
    const fromZone = loc.zone, fromSeat = loc.seat;
    // remove from origin
    if (fromZone === 'stack') state.stack.splice(loc.index, 1);
    else P(fromSeat).zones[fromZone].splice(loc.index, 1);

    // non-battlefield destinations belong to the card's owner when that owner is local
    if (toZone !== 'battlefield' && toZone !== 'stack' && P(c.owner) && !P(c.owner).isRemote) toSeat = c.owner;
    const dest = P(toSeat);

    if (fromZone === 'battlefield' && toZone !== 'battlefield') {
      // everything attached falls off; arrows and combat roles disappear
      Object.values(state.players).forEach(p => p.zones.battlefield.forEach(o => { if (o.attachedTo === c.uid) o.attachedTo = null; }));
      state.arrows = state.arrows.filter(a => a.from.uid !== c.uid && a.to.uid !== c.uid);
      state.attackers.delete(c.uid);
      state.blocks.delete(c.uid);
      resetOnLeave(c);
    }
    if (toZone !== 'battlefield') state.selection.delete(c.uid);

    // tokens cease to exist outside the battlefield (CR 111.7) — the stack is a brief exception
    if (c.isToken && toZone !== 'battlefield' && toZone !== 'stack') {
      if (!opts.silent) log(`${nm(c)} token left the battlefield and ceased to exist.`);
      requestRender();
      return null;
    }

    // commander tax: leaving the command zone to be cast/put onto the battlefield
    if (fromZone === 'command' && (toZone === 'battlefield' || toZone === 'stack') && !opts.noTax) {
      const ow = P(c.owner) || dest;
      ow.cmdTax[c.uid] = (ow.cmdTax[c.uid] || 0) + 1;
      const paid = (ow.cmdTax[c.uid] - 1) * 2;
      if (!opts.silent) advise(`Cast commander ${nm(c)} (tax paid: {${paid}}). Next cast costs {${paid + 2}} more.`, 'info', '903.8');
    }

    if (toZone === 'stack') {
      state.stack.push({ id: 's' + (state.nextUid++), card: c, controller: toSeat });
    } else if (toZone === 'battlefield') {
      const enteringFresh = fromZone !== 'battlefield';
      if (enteringFresh) {
        c.tapped = !!opts.tapped;
        c.faceDown = !!opts.faceDown;
        const t = typesOf(c);
        c.sick = t.isCreature && !t.hasHaste;
        if (t.isPlaneswalker && c.loyalty != null && c.counters.loyalty === undefined) c.counters.loyalty = c.loyalty;
        c._enter = Date.now();
      }
      c.row = opts.row || (enteringFresh ? defaultRow(c) : c.row) || defaultRow(c);
      const bf = dest.zones.battlefield;
      if (typeof opts.index === 'number') bf.splice(clamp(opts.index, 0, bf.length), 0, c);
      else if (enteringFresh && typesOf(c).isLand) {
        // keep lands grouped at the left of the back row
        let last = -1; bf.forEach((o, i) => { if (o.row === c.row && typesOf(o).isLand) last = i; });
        bf.splice(last + 1, 0, c);
      } else bf.push(c);
    } else if (toZone === 'library') {
      if (opts.toBottom) dest.zones.library.push(c);
      else if (typeof opts.index === 'number') dest.zones.library.splice(opts.index, 0, c);
      else dest.zones.library.unshift(c);
    } else {
      const arr = dest.zones[toZone];
      if (typeof opts.index === 'number') arr.splice(clamp(opts.index, 0, arr.length), 0, c);
      else arr.push(c);
    }

    if (!opts.silent) {
      const zl = { hand: 'hand', battlefield: 'the battlefield', graveyard: 'graveyard', exile: 'exile', library: opts.toBottom ? 'the bottom of the library' : 'the top of the library', command: 'the command zone', stack: 'the stack' };
      if (!(fromZone === 'battlefield' && toZone === 'battlefield')) {
        const hidden = (toZone === 'library' || toZone === 'hand') && fromZone !== 'battlefield' && fromZone !== 'graveyard' && fromZone !== 'exile';
        log(`${hidden && toSeat !== 'me' ? 'A card' : nm(c)} moved ${fromZone !== 'library' ? 'from ' + fromZone + ' ' : ''}to ${zl[toZone] || toZone}.`);
      }
      if (toZone === 'battlefield' && fromZone !== 'battlefield') {
        const t = typesOf(c);
        playAudioSound(t.isLand ? 'land_play' : t.isCreature ? 'creature_cast' : 'card_play');
      } else if (toZone === 'stack') playAudioSound('spell_cast');
      else playAudioSound('card_play');
    }

    // CR 903.9a: offer to redirect a commander to the command zone
    if (c.isCommander && ['graveyard', 'exile', 'hand', 'library'].includes(toZone) && !opts.silent && P(c.owner) && !P(c.owner).isRemote) {
      toast(`${nm(c)} went to ${toZone}. Move it to the command zone?`, 'info', '903.9a', [
        { label: 'Command zone', fn: () => { checkpoint('Commander to command zone'); moveCard(c.uid, c.owner, 'command', { silent: true }); log(`${nm(c)} returned to the command zone.`); requestRender(); } },
      ]);
    }
    requestRender();
    return c;
  }

  // ════════════════════════════════════════════════════════════
  //  CORE ACTIONS
  // ════════════════════════════════════════════════════════════
  function rulesGate(ok, msg, ruleId) {
    // assist: warn but allow · strict: block · off: silent
    if (ok || settings.rulesMode === 'off') return true;
    if (settings.rulesMode === 'strict') { toast(msg, 'warn', ruleId); advise(msg, 'warning', ruleId); return false; }
    toast(msg + ' (allowed — rules assist)', 'warn', ruleId);
    return true;
  }

  function drawCard(seat = 'me', n = 1, opts = {}) {
    if (typeof seat === 'number') { n = seat; seat = 'me'; }
    const p = P(seat);
    if (!p || p.isRemote) return 0;
    if (!opts.noCheckpoint && seat === 'me') checkpoint(n > 1 ? `Draw ${n}` : 'Draw');
    let drawn = 0;
    for (let i = 0; i < n; i++) {
      if (p.zones.library.length === 0) {
        advise(`${pname(seat)} tried to draw from an empty library.`, 'error', '704.5b');
        // Empty tables and replays have no deck to run out of, so drawing from them is never a loss.
        if (settings.autoSBA && settings.rulesMode !== 'off' && state.mode !== 'replay' && (p.deckSize || 0) > 0) eliminate(seat, 'drew from an empty library', '704.5b');
        break;
      }
      const c = p.zones.library.shift();
      c._drawn = Date.now();
      p.zones.hand.push(c);
      drawn++;
    }
    if (drawn) {
      playAudioSound('card_draw');
      if (seat === 'me') log(drawn === 1 ? `You drew ${nm(p.zones.hand[p.zones.hand.length - 1])}.` : `You drew ${drawn} cards.`);
      else log(`${pname(seat)} drew ${drawn === 1 ? 'a card' : drawn + ' cards'}.`);
    }
    requestRender();
    return drawn;
  }

  function shuffleLibrary(seat = 'me', silent) {
    const lib = P(seat).zones.library;
    for (let i = lib.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [lib[i], lib[j]] = [lib[j], lib[i]];
    }
    if (!silent) { log(`${pname(seat)} shuffled ${seat === 'me' ? 'your' : 'their'} library.`); playAudioSound('shuffle'); pulsePile(seat, 'library'); }
    requestRender();
  }
  function millCards(n, seat = 'me', toZone = 'graveyard') {
    checkpoint(`${toZone === 'exile' ? 'Exile top' : 'Mill'} ${n}`);
    const lib = P(seat).zones.library;
    const names = [];
    for (let i = 0; i < n && lib.length; i++) { const c = lib[0]; names.push(c.name); moveCard(c.uid, seat, toZone, { silent: true }); }
    if (names.length) log(`${toZone === 'exile' ? 'Exiled' : 'Milled'} ${names.length}: ${names.map(x => `<strong>${escapeHtml(x)}</strong>`).join(', ')}.`);
    playAudioSound('card_play');
    requestRender();
  }

  // Play a card from hand: lands and permanents go straight to the battlefield
  // (tabletop pace); instants & sorceries go on the stack.
  function playFromHand(uid, opts = {}) {
    const loc = findCard(uid);
    if (!loc || loc.zone !== 'hand' || loc.seat !== 'me') return;
    if (state.gameOver && !state.keepPlaying) { toast('The game is over. Start a rematch or keep playing from the game-over screen.', 'warn'); return; }
    const c = loc.card;
    const t = typesOf(c);
    const p = me();
    if (t.isLand) {
      if (!rulesGate(isMyTurn() && MAIN_PHASES.includes(state.phase) && state.stack.length === 0, `Lands are played during your main phase with an empty stack.`, '305.2')) return;
      if (!rulesGate(p.landsThisTurn < 1, `You've already played a land this turn.`, '305.2')) return;
      checkpoint(`Play ${c.name}`);
      p.landsThisTurn++;
      moveCard(uid, 'me', 'battlefield', opts);
      return;
    }
    const sorcerySpeed = !(t.isInstant || t.hasFlash);
    if (sorcerySpeed && !rulesGate(isMyTurn() && MAIN_PHASES.includes(state.phase) && state.stack.length === 0,
      `${escapeHtml(c.name)} can only be cast at sorcery speed (your main phase, empty stack).`, '307.1')) return;
    checkpoint(`Cast ${c.name}`);
    if (t.isInstant || t.isSorcery || opts.toStack) {
      moveCard(uid, 'me', 'stack');
      advise(`You cast ${nm(c)}.`, 'info');
      scheduleAutoResolve();
    } else {
      moveCard(uid, 'me', 'battlefield', opts);
      advise(`You cast ${nm(c)}.`, 'info');
    }
  }

  let autoResolveTimer = null;
  function scheduleAutoResolve() {
    // Solo opponents never respond, so the stack resolves after a beat (Arena pacing).
    if (state.mode === 'mp') return;
    clearTimeout(autoResolveTimer);
    autoResolveTimer = setTimeout(() => { if (state.stack.length) { resolveTopOfStack(); if (state.stack.length) scheduleAutoResolve(); } }, 1300);
  }
  function resolveTopOfStack() {
    if (!state.stack.length) { toast('The stack is empty.', 'info'); return; }
    const item = state.stack[state.stack.length - 1];
    const c = item.card;
    const t = typesOf(c);
    if (P(item.controller) && P(item.controller).isRemote) return;
    if (t.isInstant || t.isSorcery) moveCard(c.uid, item.controller, 'graveyard', { silent: true });
    else moveCard(c.uid, item.controller, 'battlefield', { silent: true, noTax: true });
    advise(`${nm(c)} resolved.`, 'success');
    playAudioSound('spell_cast');
    runSBA();
  }

  // ── Tapping ───────────────────────────────────────────────
  function setTapped(c, val, silent) {
    if (c.tapped === val) return;
    c.tapped = val;
    if (!silent) playAudioSound(val ? 'tap' : 'untap');
  }
  function toggleTap(uids) {
    const cards = uids.map(cardByUid).filter(c => c && findCard(c.uid).zone === 'battlefield' && canControl(findCard(c.uid).seat));
    if (!cards.length) return;
    checkpoint(cards.length > 1 ? `Tap ${cards.length} permanents` : `Tap ${cards[0].name}`);
    const target = !cards[0].tapped;
    cards.forEach(c => setTapped(c, target, true));
    playAudioSound(target ? 'tap' : 'untap');
    log(`${target ? 'Tapped' : 'Untapped'} ${cards.length === 1 ? nm(cards[0]) : cards.length + ' permanents'}.`);
    requestRender();
  }
  function untapAll(seat = 'me', silent) {
    if (!silent) checkpoint('Untap all');
    let n = 0;
    P(seat).zones.battlefield.forEach(c => { if (c.tapped && !c.doesntUntap) { c.tapped = false; n++; } });
    if (!silent) { log(`Untapped ${n} permanent${n === 1 ? '' : 's'}.`); playAudioSound('untap'); }
    requestRender();
  }

  // ── Counters & P/T ────────────────────────────────────────
  function addCounter(uid, key, n = 1, silent) {
    const c = cardByUid(uid);
    if (!c) return;
    const loc = findCard(uid);
    if (!canControl(loc.seat)) return;
    if (!silent) checkpoint(`${n > 0 ? 'Add' : 'Remove'} ${key} counter`);
    const v = (c.counters[key] || 0) + n;
    if (v <= 0 && key !== 'loyalty') delete c.counters[key]; else c.counters[key] = Math.max(0, v);
    if (!silent) { log(`${n > 0 ? '+' : ''}${n} ${escapeHtml(key)} counter${Math.abs(n) === 1 ? '' : 's'} on ${nm(c)}.`); playAudioSound('counter'); }
    requestRender();
    runSBA();
  }
  function modPT(uid, dp, dt) {
    const c = cardByUid(uid); if (!c) return;
    checkpoint('Modify P/T');
    c.ptMod.p += dp; c.ptMod.t += dt;
    log(`${nm(c)} gets ${dp >= 0 ? '+' : ''}${dp}/${dt >= 0 ? '+' : ''}${dt} until end of turn.`);
    requestRender(); runSBA();
  }
  function markDamage(uid, n) {
    const c = cardByUid(uid); if (!c) return;
    checkpoint('Mark damage');
    c.damage = Math.max(0, (c.damage || 0) + n);
    log(`${nm(c)} has ${c.damage} damage marked.`);
    requestRender(); runSBA();
  }

  // ── Life & player counters ────────────────────────────────
  function changeLife(seat, delta, opts = {}) {
    if (seat === 'player') seat = 'me';
    if (seat === 'opponent') seat = state.focusOpp;
    const p = P(seat);
    if (!p || !delta) return;
    if (p.isRemote) { mpSendDamage(seat, delta, opts); return; }
    if (!opts.noCheckpoint) checkpoint(`Life ${delta > 0 ? '+' : ''}${delta}`);
    p.life += delta;
    if (opts.cmdFrom) {
      p.cmdDamage[opts.cmdFrom] = (p.cmdDamage[opts.cmdFrom] || 0) + Math.abs(delta);
    }
    const plate = document.querySelector(`.plate[data-seat="${seat}"] .plate-life`);
    if (plate) { floatNumber(plate, delta); plate.classList.remove('flash-dmg', 'flash-gain'); void plate.offsetWidth; plate.classList.add(delta < 0 ? 'flash-dmg' : 'flash-gain'); }
    playAudioSound(delta >= 0 ? 'life_gain' : 'life_damage');
    if (!opts.silentLog) log(`${pname(seat)} ${delta < 0 ? 'lost' : 'gained'} ${Math.abs(delta)} life (now ${p.life}).`);
    requestRender();
    runSBA();
  }
  function addPlayerCounter(seat, key, n) {
    const p = P(seat); if (!p || p.isRemote) return;
    checkpoint(`${key} counter`);
    p.counters[key] = Math.max(0, (p.counters[key] || 0) + n);
    if (!p.counters[key]) delete p.counters[key];
    log(`${pname(seat)} ${n > 0 ? 'got' : 'lost'} ${Math.abs(n)} ${escapeHtml(key)} counter${Math.abs(n) === 1 ? '' : 's'}.`);
    playAudioSound('counter');
    requestRender(); runSBA();
  }

  // ── Tokens & copies ───────────────────────────────────────
  function createToken(def, qty = 1, opts = {}) {
    const seat = opts.seat || 'me';
    checkpoint(`Create ${qty} ${def.name}`);
    const made = [];
    for (let i = 0; i < qty; i++) {
      const c = makeCard(Object.assign({}, def, { isToken: true }), seat);
      c.isToken = true;
      c.hydrated = !!(def.sid || def.img);
      if (def.faces) c.faces = def.faces;
      P(seat).zones.library.push(c); // temp home so moveCard can place it
      moveCard(c.uid, seat, 'battlefield', { tapped: !!opts.tapped, silent: true });
      made.push(c);
    }
    log(`${pname(seat)} created ${qty} ${escapeHtml(def.name)} token${qty === 1 ? '' : 's'}${opts.tapped ? ' (tapped)' : ''}.`);
    playAudioSound('creature_cast');
    requestRender();
    return made;
  }
  function tokenCopy(uid) {
    const c = cardByUid(uid); if (!c) return;
    const loc = findCard(uid);
    const f = faceOf(c);
    createToken({ name: f.name, sid: c.sid, img: c.flipped ? null : c.img, faces: c.faces, typeLine: 'Token ' + (f.typeLine || '').replace(/^Token\s+/i, ''), oracle: f.oracle, power: f.power, toughness: f.toughness, loyalty: f.loyalty, colors: c.colors }, 1, { seat: canControl(loc.seat) ? loc.seat : 'me' });
  }

  // ── Card states ───────────────────────────────────────────
  function toggleFlip(uid) {
    const c = cardByUid(uid); if (!c) return;
    if (!hasBackFace(c) && !c.sid) { toast(`No back face is known for ${escapeHtml(c.name)}.`, 'info'); return; }
    checkpoint('Transform');
    c.flipped = !c.flipped;
    const f = faceOf(c);
    log(`${escapeHtml(c.name)} transformed to <strong>${escapeHtml(f.name || 'its back face')}</strong>.`);
    playAudioSound('spell_cast');
    requestRender();
  }
  function toggleFaceDown(uid) {
    const c = cardByUid(uid); if (!c) return;
    checkpoint('Face down');
    c.faceDown = !c.faceDown;
    log(c.faceDown ? 'A permanent was turned face down.' : `${nm(c)} was turned face up.`);
    requestRender();
  }
  function toggleDoesntUntap(uid) {
    const c = cardByUid(uid); if (!c) return;
    checkpoint('Untap lock'); c.doesntUntap = !c.doesntUntap;
    log(`${nm(c)} ${c.doesntUntap ? "won't" : 'will'} untap during untap steps.`);
    requestRender();
  }
  function setNote(uid) {
    const c = cardByUid(uid); if (!c) return;
    ask({ title: `Note on ${c.name}`, fields: [{ key: 'note', type: 'text', label: 'Note (visible on the card)', value: c.note || '', placeholder: 'e.g. Chosen type: Elf' }], ok: 'Save' }).then(v => {
      if (!v) return; checkpoint('Note'); c.note = String(v.note || '').slice(0, 60); requestRender();
    });
  }

  // ── State-based actions (CR 704) ──────────────────────────
  let sbaQueued = false;
  function runSBA() {
    if (sbaQueued) return;
    sbaQueued = true;
    setTimeout(() => { sbaQueued = false; checkStateBasedActions(); }, 0);
  }
  function checkStateBasedActions() {
    if (!settings.autoSBA || settings.rulesMode === 'off' || !state.started) return;
    Object.entries(state.players).forEach(([seat, p]) => {
      if (p.isRemote) return;
      // 704.5f / 704.5g / 704.5i
      const dying = [];
      p.zones.battlefield.forEach(c => {
        const t = typesOf(c);
        if (t.isCreature && !c.faceDown) {
          const pt = effectivePT(c);
          if (pt) {
            if (pt.toughness <= 0) dying.push([c, '704.5f', 'toughness 0 or less']);
            else if (c.damage > 0 && c.damage >= pt.toughness && !t.hasIndestructible && !c.counters.indestructible) dying.push([c, '704.5g', 'lethal damage']);
            else if (c._deathtouched && c.damage > 0 && !t.hasIndestructible) dying.push([c, '704.5h', 'deathtouch damage']);
          }
        }
        if (t.isPlaneswalker && c.counters.loyalty !== undefined && c.counters.loyalty <= 0) dying.push([c, '704.5i', '0 loyalty']);
      });
      dying.forEach(([c, rule, why]) => {
        moveCard(c.uid, seat, 'graveyard', { silent: true });
        advise(`${nm(c)} was put into the graveyard (${why}).`, 'warning', rule);
        toast(`${escapeHtml(c.name)} died — ${why}.`, 'warn', rule, [{ label: 'Undo', fn: undo }]);
      });
      // 704.5j legend rule — the player chooses, so offer the choice instead of guessing
      const legends = {};
      p.zones.battlefield.forEach(c => { if (typesOf(c).isLegendary && !c.faceDown && !c.isToken) (legends[c.name] = legends[c.name] || []).push(c); });
      Object.entries(legends).forEach(([name, copies]) => {
        if (copies.length > 1 && !copies.every(c => c._legendWarned)) {
          copies.forEach(c => { c._legendWarned = true; });
          advise(`Legend rule: ${pname(seat)} control${seat === 'me' ? '' : 's'} ${copies.length} copies of <strong>${escapeHtml(name)}</strong>.`, 'warning', '704.5j');
          if (seat === 'me') toast(`Legend rule: choose one <strong>${escapeHtml(name)}</strong> to keep.`, 'warn', '704.5j', [
            { label: 'Keep newest', fn: () => { checkpoint('Legend rule'); copies.slice(0, -1).forEach(c => moveCard(c.uid, seat, 'graveyard')); } },
            { label: 'Keep oldest', fn: () => { checkpoint('Legend rule'); copies.slice(1).forEach(c => moveCard(c.uid, seat, 'graveyard')); } },
          ]);
          else if (p.isAI) copies.slice(0, -1).forEach(c => moveCard(c.uid, seat, 'graveyard'));
        }
      });
      // player loss conditions
      if (!p.eliminated) {
        if (p.life <= 0) eliminate(seat, '0 or less life', '704.5a');
        else if ((p.counters.poison || 0) >= 10) eliminate(seat, 'ten poison counters', '704.5c');
        else if (Object.values(p.cmdDamage).some(v => v >= 21)) eliminate(seat, '21 commander damage', '903.10a');
      }
    });
  }

  function eliminate(seat, why, rule) {
    const p = P(seat);
    if (!p || p.eliminated) return;
    if (seat === 'me') {
      if (state.gameOver) return;
      state.gameOver = true;
      // Tell the table, so a loss on your own turn passes the turn instead of stalling it.
      if (state.mode === 'mp') mpSend('concede', { why: str(String(why || ''), 40) });
      advise(`You lose — ${escapeHtml(why)}.`, 'error', rule || null);
      playAudioSound('game_over');
      showGameOver('Defeat', 'You lost', `${why.charAt(0).toUpperCase()}${why.slice(1)}.`);
      return;
    }
    p.eliminated = true;
    advise(`${pname(seat)} is out of the game — ${escapeHtml(why)}.`, 'warning', rule || null);
    toast(`${pname(seat)} was eliminated (${escapeHtml(why)}).`, 'warn', rule || null, [{ label: 'Undo', fn: undo }]);
    const alive = opponents().filter(o => !o.eliminated);
    if (!alive.length && state.mode !== 'mp' && !state.gameOver) {
      state.gameOver = true;
      playAudioSound('victory');
      showGameOver('Victory', 'You win', `${opponents().length > 1 ? 'Every opponent has' : pname(seat) + ' has'} been defeated on turn ${state.turn}.`);
    }
    requestRender();
  }
  function showGameOver(kicker, title, sub) {
    $('#go-kicker').textContent = kicker;
    $('#go-title').textContent = title;
    $('#go-sub').textContent = sub || '';
    $('#sandbox-game-over').classList.toggle('defeat', kicker === 'Defeat');
    showOverlay('sandbox-game-over');
  }
  function showOverlay(id) { const o = document.getElementById(id); if (o) o.classList.add('open'); }
  function hideOverlay(id) { const o = document.getElementById(id); if (o) o.classList.remove('open'); }

  // ════════════════════════════════════════════════════════════
  //  RENDERING
  // ════════════════════════════════════════════════════════════
  let renderQueued = false;
  function requestRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => { renderQueued = false; render(); });
  }
  function render() {
    if (!state.initialized) return;
    renderSeats();
    renderHand();
    renderStack();
    renderPhase();
    renderTopbar();
    if (state.viewer) renderViewer();
    layoutAll();
    renderArrows();
    updateZoneCounts();
  }

  // keyed list reconciliation: keeps DOM nodes (and their CSS transitions) alive
  function reconcile(container, items, keyOf, create, update) {
    const existing = new Map();
    Array.from(container.children).forEach(ch => { if (ch.dataset.key) existing.set(ch.dataset.key, ch); });
    let prev = null;
    const seen = new Set();
    items.forEach((item, i) => {
      const key = keyOf(item, i);
      seen.add(key);
      let node = existing.get(key);
      if (!node) { node = create(item, i); node.dataset.key = key; }
      update(node, item, i);
      const want = prev ? prev.nextSibling : container.firstChild;
      if (node !== want) container.insertBefore(node, want);
      prev = node;
    });
    existing.forEach((node, key) => { if (!seen.has(key)) node.remove(); });
  }

  // ── Card element ──────────────────────────────────────────
  function initials(name) {
    // ignore anything in parentheses ("Jimmy (Edgar Markov)" -> "J") and non-letters
    const words = String(name || '').replace(/\(.*?\)/g, ' ').split(/\s+/).map(w => w.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean);
    return (words.slice(0, 2).map(w => w[0]).join('') || '?').toUpperCase();
  }
  function createCardEl() {
    const e = el('div', 'card');
    e.setAttribute('role', 'button');
    const face = el('div', 'card-face');
    const img = el('img', 'card-img');
    img.draggable = false; img.loading = 'lazy'; img.alt = '';
    img.addEventListener('error', () => { e.classList.add('noimg'); });
    img.addEventListener('load', () => { e.classList.remove('noimg'); });
    face.appendChild(img);
    const frame = el('div', 'card-frame');
    frame.innerHTML = '<div class="cf-top"><span class="cf-name"></span><span class="cf-cost"></span></div><div class="cf-art"></div><div class="cf-type"></div><div class="cf-text"></div>';
    face.appendChild(frame);
    e.appendChild(face);
    e.appendChild(el('div', 'card-badges'));
    e.appendChild(el('div', 'card-pt'));
    e.appendChild(el('div', 'card-loy'));
    e.appendChild(el('div', 'card-dmg'));
    e.appendChild(el('div', 'card-note'));
    const sick = el('div', 'card-sick'); sick.appendChild(svgIcon('i-sick')); sick.title = 'Summoning sick';
    e.appendChild(sick);
    e._img = img; e._frame = frame;
    return e;
  }
  const COLOR_TINT = { W: '#f3ead2', U: '#4a90d9', B: '#6b5b7b', R: '#d9534f', G: '#3c9a5f', C: '#9aa4b2' };
  function updateCardEl(e, c, ctx) {
    // ctx: { seat, zone, hidden }
    e.dataset.uid = c.uid;
    e.dataset.zone = ctx.zone;
    e.dataset.seat = ctx.seat;
    const hidden = ctx.hidden || (c.faceDown && ctx.seat !== 'me' && !(P(ctx.seat) && P(ctx.seat).isAI && state.mode !== 'mp'));
    const showBack = hidden || c.faceDown;
    e.classList.toggle('back', showBack);
    e.classList.toggle('facedown-mine', c.faceDown && !hidden);
    e.classList.toggle('selected', state.selection.has(c.uid));
    e.classList.toggle('attacking', state.attackers.has(c.uid) || !!(state.incoming && state.incoming.attackers.includes(c.uid)) || (P(ctx.seat) && (P(ctx.seat).attacking || []).some(x => x.uid === c.uid)));
    e.classList.toggle('blocking', state.blocks.has(c.uid));
    e.classList.toggle('sick', ctx.zone === 'battlefield' && c.sick && typesOf(c).isCreature && !c.faceDown);
    e.classList.toggle('token', !!c.isToken);
    e.classList.toggle('dfc', !showBack && hasBackFace(c));
    e.classList.toggle('is-commander', !!c.isCommander);
    e.classList.toggle('target-candidate', !!state.mode2 && ctx.zone === 'battlefield');
    e.setAttribute('aria-label', showBack ? 'Face-down card' : c.name);
    if (c._enter && Date.now() - c._enter < 700 && !e._entered) { e._entered = true; e.classList.add('entering'); setTimeout(() => e.classList.remove('entering'), 650); }
    if (ctx.zone === 'hand' && c._drawn && Date.now() - c._drawn < 700 && !e._drawnAnim) { e._drawnAnim = true; e.classList.add('drawn'); setTimeout(() => e.classList.remove('drawn'), 600); }

    const url = showBack ? null : imgUrl(c, 'normal');
    if (e._src !== url) {
      e._src = url;
      if (url) { e.classList.add('noimg-pending'); e._img.src = url; e._img.style.display = ''; e.classList.remove('noimg'); }
      else { e._img.removeAttribute('src'); e._img.style.display = 'none'; e.classList.add('noimg'); }
    }
    if (!showBack) {
      const f = faceOf(c);
      const fr = e._frame;
      fr.querySelector('.cf-name').textContent = f.name || c.name;
      fr.querySelector('.cf-cost').textContent = (f.manaCost || '').replace(/[{}]/g, '');
      fr.querySelector('.cf-type').textContent = f.typeLine || (c.isToken ? 'Token' : '');
      fr.querySelector('.cf-text').textContent = f.oracle || '';
      const col = (c.colors || 'C')[0];
      fr.style.setProperty('--tint', COLOR_TINT[col] || COLOR_TINT.C);
    }

    // counters
    const badges = e.querySelector('.card-badges');
    const entries = ctx.zone === 'battlefield' ? Object.entries(c.counters).filter(([k, v]) => k !== 'loyalty' && v) : [];
    const sig = JSON.stringify(entries);
    if (badges._sig !== sig) {
      badges._sig = sig;
      badges.textContent = '';
      entries.forEach(([k, v]) => {
        const b = el('span', 'cbadge');
        b.dataset.counter = k;
        b.style.setProperty('--cc', COUNTER_COLOR[k] || '#a78bfa');
        const isPT = k === '+1/+1' || k === '-1/-1';
        b.textContent = isPT ? `${v}× ${k}` : `${v} ${COUNTER_TYPES.find(t => t.key === k) ? COUNTER_TYPES.find(t => t.key === k).label : k}`;
        b.title = `${v} ${k} counter${v === 1 ? '' : 's'} — click +1, right-click −1`;
        badges.appendChild(b);
      });
    }
    // P/T
    const ptEl = e.querySelector('.card-pt');
    const pt = ctx.zone === 'battlefield' && !showBack ? effectivePT(c) : (c.faceDown && ctx.zone === 'battlefield' ? { power: 2, toughness: 2, base: { power: 2, toughness: 2 } } : null);
    const t = typesOf(c);
    if (pt && (t.isCreature || c.faceDown || c.ptMod.p || c.ptMod.t || c.counters['+1/+1'] || c.counters['-1/-1'])) {
      ptEl.style.display = '';
      ptEl.textContent = `${pt.power}/${pt.toughness}`;
      ptEl.classList.toggle('up', pt.power > pt.base.power || pt.toughness > pt.base.toughness);
      ptEl.classList.toggle('down', pt.power < pt.base.power || pt.toughness < pt.base.toughness);
    } else ptEl.style.display = 'none';
    const loy = e.querySelector('.card-loy');
    if (ctx.zone === 'battlefield' && c.counters.loyalty !== undefined) { loy.style.display = ''; loy.textContent = c.counters.loyalty; }
    else loy.style.display = 'none';
    const dmg = e.querySelector('.card-dmg');
    if (ctx.zone === 'battlefield' && c.damage > 0) { dmg.style.display = ''; dmg.textContent = `${c.damage} dmg`; } else dmg.style.display = 'none';
    const note = e.querySelector('.card-note');
    const tags = [];
    if (c.note) tags.push(c.note);
    if (c.doesntUntap && ctx.zone === 'battlefield') tags.push("Doesn't untap");
    if (ctx.zone === 'command' && P(c.owner)) { const tax = (P(c.owner).cmdTax[c.uid] || 0) * 2; if (tax) tags.push(`Tax +${tax}`); }
    if (tags.length) { note.style.display = ''; note.textContent = tags.join(' · '); } else note.style.display = 'none';
  }

  // ── Seats ────────────────────────────────────────────────
  let seatLayoutKey = '';
  function buildSeat(seat, side) {
    const s = el('div', `seat seat-${side}`);
    s.dataset.seat = seat;
    s.innerHTML = `
      <div class="seat-left">
        <div class="plate" data-seat="${seat}" data-drop="player">
          <div class="plate-top">
            <div class="plate-avatar"></div>
            <div class="plate-id"><div class="plate-name"></div><div class="plate-sub"></div></div>
          </div>
          <div class="plate-life-row">
            <button class="life-btn" data-life="-1" title="Lose 1 life (right-click: -5)"><svg><use href="#i-minus"/></svg></button>
            <div class="plate-life" title="Scroll to adjust">20</div>
            <button class="life-btn" data-life="1" title="Gain 1 life (right-click: +5)"><svg><use href="#i-plus"/></svg></button>
          </div>
          <div class="plate-chips"></div>
          <div class="opp-hand-fan"></div>
        </div>
        <div class="cmd-zone" data-drop="command" data-owner="${seat}">
          <div class="zone-cap">Command</div>
          <div class="cmd-cards"></div>
        </div>
      </div>
      <div class="bf" data-drop="battlefield" data-owner="${seat}">
        <div class="bf-row bf-front" data-row="front" data-owner="${seat}"></div>
        <div class="bf-row bf-back" data-row="back" data-owner="${seat}"></div>
        <div class="bf-empty-hint"></div>
      </div>
      <div class="seat-right">
        <div class="pile pile-library" data-pile="library" data-drop="library" data-owner="${seat}">
          <div class="pile-stack"><div class="pile-card back"></div></div>
          <div class="pile-meta"><span class="pile-label">Library</span><span class="pile-count">0</span></div>
          <div class="lib-halves"><div class="lib-half" data-pos="top">Top</div><div class="lib-half" data-pos="bottom">Bottom</div></div>
        </div>
        <div class="pile pile-graveyard" data-pile="graveyard" data-drop="graveyard" data-owner="${seat}">
          <div class="pile-stack"><div class="pile-top"></div></div>
          <div class="pile-meta"><span class="pile-label">Graveyard</span><span class="pile-count">0</span></div>
        </div>
        <div class="pile pile-exile" data-pile="exile" data-drop="exile" data-owner="${seat}">
          <div class="pile-stack"><div class="pile-top"></div></div>
          <div class="pile-meta"><span class="pile-label">Exile</span><span class="pile-count">0</span></div>
        </div>
      </div>`;
    return s;
  }

  function renderSeats() {
    const oppArea = $('#opp-area'), myArea = $('#my-area');
    const opps = state.seats.filter(s => s !== 'me');
    const key = state.seats.join(',') + '|' + state.format + '|' + state.mode;
    if (key !== seatLayoutKey) {
      seatLayoutKey = key;
      oppArea.textContent = ''; myArea.textContent = '';
      opps.forEach(s => oppArea.appendChild(buildSeat(s, 'opp')));
      myArea.appendChild(buildSeat('me', 'me'));
      oppArea.classList.toggle('multi', opps.length > 1);
      document.body.classList.toggle('cmd-format', isCommanderFormat());
    }
    if (opps.length > 1) {
      oppArea.style.gridTemplateColumns = opps.map(s => s === state.focusOpp ? '1.9fr' : '1fr').join(' ');
    } else oppArea.style.gridTemplateColumns = '';
    $$('.seat', document).forEach(seatEl => updateSeat(seatEl));
  }

  function updateSeat(seatEl) {
    const seat = seatEl.dataset.seat;
    const p = P(seat);
    if (!p) return;
    seatEl.classList.toggle('active-turn', state.activeSeat === seat && state.started);
    seatEl.classList.toggle('focused', state.focusOpp === seat);
    seatEl.classList.toggle('eliminated', !!p.eliminated);
    // plate
    const plate = seatEl.querySelector('.plate');
    plate.querySelector('.plate-avatar').textContent = initials(seat === 'me' ? (p.name || 'You') : p.name);
    plate.querySelector('.plate-name').textContent = seat === 'me' ? (p.name && p.name !== 'You' ? p.name + ' (you)' : 'You') : p.name;
    const handN = p.isRemote ? p.handCount : p.zones.hand.length;
    plate.querySelector('.plate-sub').textContent = p.eliminated ? 'Eliminated' : (state.activeSeat === seat && state.started ? `${PHASE_LABELS[seat === 'me' || !p.isRemote ? state.phase : (p.phase || state.phase)] || ''}` : (p.deckName || (p.isAI ? 'AI opponent' : p.isDummy ? 'Practice dummy' : '')));
    const lifeEl = plate.querySelector('.plate-life');
    if (lifeEl.textContent !== String(p.life)) lifeEl.textContent = p.life;
    lifeEl.classList.toggle('low', p.life <= (state.format === 'modern' || state.format === 'goldfish' ? 5 : 10));
    const chips = plate.querySelector('.plate-chips');
    const chipData = [];
    Object.entries(p.counters).forEach(([k, v]) => { if (v) chipData.push({ k, label: `${v} ${k}`, cls: k === 'poison' ? 'chip-poison' : '' }); });
    Object.entries(p.cmdDamage).forEach(([from, v]) => { if (v) chipData.push({ k: 'cmd:' + from, label: `${v} cmd · ${initials(P(from) ? P(from).name : from)}`, cls: 'chip-cmd' + (v >= 15 ? ' hot' : '') }); });
    if (p.monarch) chipData.push({ k: 'monarch', label: 'Monarch', cls: 'chip-gold' });
    const chipSig = JSON.stringify(chipData);
    if (chips._sig !== chipSig) {
      chips._sig = chipSig; chips.textContent = '';
      chipData.forEach(cd => { const ch = el('span', 'pchip ' + cd.cls, cd.label); ch.dataset.chip = cd.k; chips.appendChild(ch); });
    }
    const fan = plate.querySelector('.opp-hand-fan');
    if (seat !== 'me') {
      const n = Math.min(handN, 10);
      if (fan.childElementCount !== n) { fan.textContent = ''; for (let i = 0; i < n; i++) fan.appendChild(el('span', 'mini-back')); }
      fan.title = `${handN} card${handN === 1 ? '' : 's'} in hand`;
      fan.dataset.count = handN;
    }
    plate.classList.toggle('can-edit', canControl(seat) || (state.mode === 'mp' && p.isRemote));

    // command zone
    const cz = seatEl.querySelector('.cmd-zone');
    cz.style.display = isCommanderFormat() || p.zones.command.length ? '' : 'none';
    reconcile(cz.querySelector('.cmd-cards'), p.zones.command, c => c.uid, createCardEl, (n, c) => updateCardEl(n, c, { seat, zone: 'command' }));

    // piles
    const libN = p.isRemote ? p.libraryCount : p.zones.library.length;
    const lib = seatEl.querySelector('.pile-library');
    lib.querySelector('.pile-count').textContent = libN;
    lib.classList.toggle('empty', libN === 0);
    lib.querySelector('.pile-stack').style.setProperty('--depth', Math.min(6, Math.ceil(libN / 10)));
    ['graveyard', 'exile'].forEach(z => {
      const pileEl = seatEl.querySelector(`.pile-${z}`);
      const arr = p.zones[z];
      pileEl.querySelector('.pile-count').textContent = arr.length;
      pileEl.classList.toggle('empty', arr.length === 0);
      const topWrap = pileEl.querySelector('.pile-top');
      const top = arr[arr.length - 1];
      reconcile(topWrap, top ? [top] : [], c => c.uid, createCardEl, (n, c) => updateCardEl(n, c, { seat, zone: z }));
    });

    // battlefield rows
    const bf = p.zones.battlefield;
    ['front', 'back'].forEach(row => {
      const rowEl = seatEl.querySelector(`.bf-row[data-row="${row}"]`);
      const slots = buildSlots(seat, bf, row);
      reconcile(rowEl, slots, s => s.key, () => { const n = el('div', 'slot'); return n; }, (n, s) => updateSlot(n, s, seat));
    });
    const hint = seatEl.querySelector('.bf-empty-hint');
    hint.textContent = bf.length ? '' : (seat === 'me' ? (state.started ? 'Drag cards here to play them' : '') : '');
  }

  function stackKey(c, seat) {
    const t = typesOf(c);
    if (!(t.isLand || c.isToken)) return null;
    if (state.attackers.has(c.uid) || state.blocks.has(c.uid)) return null;
    if (state.incoming && state.incoming.attackers.includes(c.uid)) return null;
    if (c.note || c.faceDown || c.damage) return null;
    return [c.name, c.sid, c.tapped, c.flipped, c.sick, c.doesntUntap, JSON.stringify(c.counters), c.ptMod.p, c.ptMod.t].join('|');
  }
  function buildSlots(seat, bf, row) {
    const hostIds = new Set(bf.map(c => c.uid));
    const attachMap = {};
    bf.forEach(c => { if (c.attachedTo && hostIds.has(c.attachedTo) && c.attachedTo !== c.uid) (attachMap[c.attachedTo] = attachMap[c.attachedTo] || []).push(c); });
    const slots = [];
    const groups = new Map();
    bf.forEach(c => {
      if (c.row !== row) return;
      if (c.attachedTo && hostIds.has(c.attachedTo) && c.attachedTo !== c.uid) return; // drawn under its host
      const atts = attachMap[c.uid] || [];
      const k = settings.stackIdentical && !atts.length ? stackKey(c, seat) : null;
      if (k) {
        if (groups.has(k)) { groups.get(k).cards.push(c); return; }
        const slot = { key: 'g:' + c.uid, cards: [c], attachments: [], stack: true };
        groups.set(k, slot); slots.push(slot); return;
      }
      slots.push({ key: 'u:' + c.uid, cards: [c], attachments: atts, stack: false });
    });
    slots.forEach(s => { if (s.cards.length < 2) s.stack = false; });
    return slots;
  }
  function updateSlot(n, s, seat) {
    const top = s.cards[s.cards.length - 1];
    n.dataset.uid = top.uid;
    n.classList.toggle('tapped', !!top.tapped);
    n.classList.toggle('stacked', s.stack);
    n.classList.toggle('has-att', s.attachments.length > 0);
    n.style.setProperty('--att', s.attachments.length);
    n.style.setProperty('--layers', s.stack ? Math.min(3, s.cards.length - 1) : 0);
    // children: [attachments..., layers..., main card, count]
    const items = [];
    s.attachments.forEach((a, i) => items.push({ kind: 'att', c: a, i }));
    if (s.stack) for (let i = Math.min(3, s.cards.length - 1); i >= 1; i--) items.push({ kind: 'layer', i, c: s.cards[s.cards.length - 1 - i] });
    items.push({ kind: 'main', c: top });
    if (s.stack) items.push({ kind: 'count', n: s.cards.length });
    reconcile(n, items, it => it.kind === 'count' ? 'count' : it.kind === 'layer' ? 'layer' + it.i : it.c.uid,
      (it) => it.kind === 'count' ? el('div', 'stack-count') : it.kind === 'layer' ? el('div', 'stack-layer') : createCardEl(),
      (node, it) => {
        if (it.kind === 'count') { node.textContent = '×' + it.n; return; }
        if (it.kind === 'layer') { node.style.setProperty('--li', it.i); return; }
        updateCardEl(node, it.c, { seat, zone: 'battlefield' });
        node.classList.toggle('attached', it.kind === 'att');
        if (it.kind === 'att') node.style.setProperty('--ai', it.i + 1);
        else node.style.removeProperty('--ai');
        if (s.stack) node.dataset.stackUids = s.cards.map(c => c.uid).join(','); else delete node.dataset.stackUids;
      });
  }

  // ── Row sizing: cards grow to fill the board and shrink/overlap as it fills ──
  const RATIO = 1.3968; // 88/63
  function layoutAll() {
    $$('.bf-row').forEach(layoutRow);
    layoutHand();
  }
  function layoutRow(rowEl) {
    const slots = Array.from(rowEl.children).filter(c => c.classList.contains('slot'));
    const W = rowEl.clientWidth - 12, H = rowEl.clientHeight - 6;
    if (W <= 0 || H <= 0) return;
    const isFront = rowEl.dataset.row === 'front';
    const compact = rowEl.closest('.opp-area.multi') && !rowEl.closest('.seat.focused');
    const maxW = (isFront ? 176 : 132) * settings.cardScale * (compact ? 0.8 : 1);
    const maxAtt = slots.reduce((m, s) => Math.max(m, parseInt(s.style.getPropertyValue('--att')) || 0), 0);
    const attOff = (k, w) => k * Math.max(10, w * 0.16);
    let w = Math.min(maxW, (H - attOff(maxAtt, 60)) / RATIO);
    const gap = 8;
    const units = slots.map(s => ({ tapped: s.classList.contains('tapped'), layers: parseInt(s.style.getPropertyValue('--layers')) || 0, att: parseInt(s.style.getPropertyValue('--att')) || 0 }));
    const totalAt = (w) => units.reduce((sum, u) => sum + (u.tapped ? w * RATIO : w) + u.layers * 5 + attOff(u.att, w) * 0.6, 0) + gap * Math.max(0, units.length - 1);
    if (units.length && totalAt(w) > W) {
      // solve linear: w * k + c = W
      const k = units.reduce((s, u) => s + (u.tapped ? RATIO : 1) + u.att * 0.16 * 0.6, 0);
      const cst = units.reduce((s, u) => s + u.layers * 5, 0) + gap * (units.length - 1);
      w = (W - cst) / k;
    }
    const minW = compact ? 34 : 52;
    let overlap = 0;
    if (w < minW) {
      w = minW;
      overlap = units.length > 1 ? (W - totalAt(w)) / (units.length - 1) : 0;
    }
    rowEl.style.setProperty('--cw', `${Math.floor(w)}px`);
    rowEl.style.setProperty('--ov', `${Math.min(0, Math.floor(overlap))}px`);
  }
  function layoutHand() {
    const fan = $('#arena-hand');
    if (!fan) return;
    const cards = Array.from(fan.children);
    const n = cards.length;
    const cw = parseFloat(getComputedStyle(fan).getPropertyValue('--hand-cw')) || 150;
    // Keep a margin so the tilted end cards never slide under the left rail or off the edge.
    const pad = Math.round(cw * 0.22);
    const avail = Math.max(cw, fan.clientWidth - pad * 2);
    let step = cw * 0.92;
    if (n > 1 && step * (n - 1) + cw > avail) step = Math.max(26, (avail - cw) / (n - 1));
    const totalW = step * (n - 1) + cw;
    const startX = pad + (avail - totalW) / 2;
    const mid = (n - 1) / 2;
    cards.forEach((c, i) => {
      const off = i - mid;
      const rot = n > 1 ? off * Math.min(3.2, 26 / n) : 0;
      const lift = Math.abs(off) * Math.abs(off) * Math.min(2.6, 20 / Math.max(n, 1));
      c.style.setProperty('--x', `${startX + i * step}px`);
      c.style.setProperty('--rot', `${rot}deg`);
      c.style.setProperty('--lift', `${lift}px`);
      c.style.zIndex = String(10 + i);
    });
  }

  // ── Hand ─────────────────────────────────────────────────
  function renderHand() {
    const fan = $('#arena-hand');
    if (!fan) return;
    const hand = me().zones.hand;
    reconcile(fan, hand, c => c.uid, () => { const e = createCardEl(); e.classList.add('hand-card'); attachTilt(e); return e; }, (n, c) => {
      updateCardEl(n, c, { seat: 'me', zone: 'hand' });
      const t = typesOf(c);
      const playable = state.started && (settings.rulesMode === 'off' || (t.isLand ? (isMyTurn() && MAIN_PHASES.includes(state.phase) && me().landsThisTurn < 1) : (t.isInstant || t.hasFlash) || (isMyTurn() && MAIN_PHASES.includes(state.phase) && !state.stack.length)));
      n.classList.toggle('playable', playable);
    });
    const count = $('#hand-count');
    if (count) count.textContent = hand.length;
  }
  // 3D tilt + foil sheen on hand cards (battlefield cards stay flat for readability)
  function attachTilt(node) {
    node.addEventListener('mousemove', (e) => {
      if (dragState) return;
      const r = node.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
      const face = node.querySelector('.card-face');
      face.style.transform = `perspective(600px) rotateX(${(-y * 14).toFixed(2)}deg) rotateY(${(x * 14).toFixed(2)}deg)`;
      face.style.setProperty('--sx', `${(x + 0.5) * 100}%`);
      face.style.setProperty('--sy', `${(y + 0.5) * 100}%`);
    });
    node.addEventListener('mouseleave', () => { const face = node.querySelector('.card-face'); face.style.transform = ''; });
  }

  // ── Stack ────────────────────────────────────────────────
  function renderStack() {
    const zone = $('#arena-stack-overlay');
    const box = $('#stack-cards-container');
    if (!zone || !box) return;
    zone.classList.toggle('show', state.stack.length > 0 || !!dragState);
    $('#stack-count').textContent = state.stack.length;
    reconcile(box, state.stack, s => s.card.uid, createCardEl, (n, s, i) => {
      updateCardEl(n, s.card, { seat: s.controller, zone: 'stack' });
      n.style.setProperty('--si', state.stack.length - 1 - i);
      n.classList.toggle('stack-top', i === state.stack.length - 1);
    });
    const btn = zone.querySelector('[data-act="resolveTop"]');
    const top = state.stack[state.stack.length - 1];
    if (btn) btn.style.display = top && !(P(top.controller) && P(top.controller).isRemote) ? '' : 'none';
  }
  function renderStackOverlay() { renderStack(); }

  // ── Phase track, turn controls, top bar ───────────────────
  function renderPhase() {
    const track = $('#phase-track');
    if (!track) return;
    const ap = P(state.activeSeat);
    const phase = ap && ap.isRemote ? (ap.phase || 'main1') : state.phase;
    if (!track.childElementCount) {
      PHASE_GROUPS.forEach(g => {
        const grp = el('div', 'ph-group'); grp.dataset.group = g.key;
        g.steps.forEach(st => { const b = el('button', 'ph-step', PHASE_LABELS[st]); b.dataset.phase = st; b.title = `Jump to ${PHASE_LABELS[st]}`; grp.appendChild(b); });
        track.appendChild(grp);
      });
    }
    $$('.ph-step', track).forEach(b => {
      b.classList.toggle('active', b.dataset.phase === phase);
      b.classList.toggle('past', PHASE_ORDER.indexOf(b.dataset.phase) < PHASE_ORDER.indexOf(phase));
      b.classList.toggle('combat', COMBAT_PHASES.includes(b.dataset.phase));
    });
    $$('.ph-group', track).forEach(g => g.classList.toggle('active', !!g.querySelector('.ph-step.active')));
    track.classList.toggle('their-turn', !isMyTurn());

    // turn controls
    const next = $('#btn-pass-phase'), label = $('#tc-next-label'), hint = $('#tc-hint'), end = $('#btn-end-turn');
    const status = $('#midline-status');
    let lbl = 'Next', h = '', disabled = false, stat = '';
    if (!state.started) { lbl = 'Start'; disabled = true; }
    else if (state.incoming) { lbl = state.blocks.size ? `Confirm ${state.blocks.size} block${state.blocks.size === 1 ? '' : 's'}` : 'No blocks'; h = `${escapeHtml(P(state.incoming.seat).name)} is attacking`; stat = 'Click one of your untapped creatures, then the attacker it blocks.'; }
    else if (state.mpWaitingOn) { lbl = 'Blocking...'; disabled = true; h = escapeHtml(state.mpWaitingOn); stat = state.mpWaitingOn; }
    else if (state.aiBusy) { lbl = `${P(state.activeSeat) ? P(state.activeSeat).name : 'Opponent'}...`; disabled = true; h = 'Opponent is playing'; }
    else if (!isMyTurn()) {
      if (state.mode === 'mp') { lbl = 'Waiting'; disabled = true; h = `${escapeHtml(ap ? ap.name : '')}'s turn — ${PHASE_LABELS[phase] || ''}`; }
      else { lbl = 'Resume'; h = ''; }
    } else {
      const ni = state.phaseIdx + 1;
      if (state.phase === 'declareAttackers') {
        lbl = state.attackers.size ? `Attack with ${state.attackers.size}` : 'Skip attack';
        stat = 'Click creatures to declare attackers. Right-click to choose who they attack.';
      } else if (state.phase === 'main1') lbl = 'To combat';
      else if (state.phase === 'main2' || state.phase === 'end') lbl = 'End turn';
      else if (state.phase === 'cleanup') lbl = 'Pass turn';
      else if (ni < PHASE_ORDER.length) lbl = PHASE_LABELS[PHASE_ORDER[ni]];
      h = `Your turn · ${PHASE_LABELS[state.phase]}`;
      if (state.stack.length) { lbl = 'Resolve'; h = 'Spells are on the stack'; }
    }
    if (state.mode2) stat = modeHint();
    if (label) label.textContent = lbl;
    if (next) { next.disabled = disabled; next.classList.toggle('attack', isMyTurn() && state.phase === 'declareAttackers' && state.attackers.size > 0); next.classList.toggle('block', !!state.incoming); }
    // Hide the small End turn button when the main button already says the same thing.
    if (end) end.style.display = state.started && isMyTurn() && !state.incoming && !/^(End|Pass) turn$/.test(lbl) ? '' : 'none';
    if (hint) hint.innerHTML = h;
    if (status) status.textContent = stat;
  }
  function renderTopbar() {
    const tn = $('#turn-num'); if (tn) tn.textContent = state.turn;
    const who = $('#turn-who');
    const ap = P(state.activeSeat);
    if (who) who.textContent = !state.started ? 'Setting up' : isMyTurn() ? 'Your turn' : `${ap ? ap.name : 'Opponent'}'s turn`;
    $('#tbar-turn').classList.toggle('mine', isMyTurn());
    const fmt = { modern: '1v1 Constructed', edh: '1v1 Commander', pod: 'Commander Pod', goldfish: 'Goldfish', replay: 'Replay Theater' };
    const f = $('#tbar-format'); if (f) f.textContent = (state.mode === 'mp' ? 'Live · ' : '') + (fmt[state.format] || state.format);
    const u = document.querySelector('[data-act="undo"]'); if (u) u.disabled = !state.undo.length;
  }
  function updateZoneCounts() { /* counts are rendered per seat; kept for API compatibility */ }

  // ── Arrows (targets, attackers, blockers, attachments across seats) ──
  function centerOf(node) { const r = node.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, r }; }
  function refNode(seat, uid) {
    if (uid) {
      const c = document.querySelector(`.bf [data-uid="${CSS.escape(uid)}"].card:not(.attached), .bf .card[data-uid="${CSS.escape(uid)}"]`);
      if (c) return c;
      const st = document.querySelector(`.card[data-stack-uids*="${CSS.escape(uid)}"]`);
      if (st) return st;
      return null;
    }
    return document.querySelector(`.plate[data-seat="${seat}"]`);
  }
  function renderArrows() {
    const layer = document.getElementById('arrow-layer');
    if (!layer) return;
    layer.textContent = '';
    const ns = 'http://www.w3.org/2000/svg';
    const draw = (fromNode, toNode, cls, marker, arrowId) => {
      if (!fromNode || !toNode) return;
      const a = centerOf(fromNode), b = centerOf(toNode);
      // stop at the target's edge
      const dx = b.x - a.x, dy = b.y - a.y, len = Math.sqrt(dx * dx + dy * dy) || 1;
      const pad = Math.min(b.r.width, b.r.height) * 0.42;
      const ex = b.x - dx / len * pad, ey = b.y - dy / len * pad;
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', curvePath(a.x, a.y, ex, ey));
      path.setAttribute('class', cls);
      path.setAttribute('marker-end', `url(#${marker})`);
      if (arrowId) { path.dataset.arrow = arrowId; }
      layer.appendChild(path);
    };
    state.arrows.forEach(ar => {
      const colorMap = { violet: ['arrow-line', 'arrowhead-violet'], gold: ['arrow-line gold', 'arrowhead-gold'], red: ['arrow-line red', 'arrowhead-red'], cyan: ['arrow-line cyan', 'arrowhead-cyan'] };
      const [cls, mk] = colorMap[ar.color] || colorMap.violet;
      draw(refNode(ar.from.seat, ar.from.uid), refNode(ar.to.seat, ar.to.uid), cls, mk, ar.id);
    });
    state.attackers.forEach((targetSeat, uid) => draw(refNode('me', uid), refNode(targetSeat, null), 'combat-attack-line', 'arrowhead-red'));
    if (state.incoming) state.incoming.attackers.forEach(uid => {
      const blocked = [...state.blocks.values()].includes(uid);
      if (!blocked) draw(refNode(state.incoming.seat, uid), refNode(state.incoming.targets[uid] || 'me', null), 'combat-attack-line', 'arrowhead-red');
    });
    Object.entries(state.players).forEach(([seat, p]) => (p.attacking || []).forEach(a => draw(refNode(seat, a.uid), refNode(a.target, null), 'combat-attack-line', 'arrowhead-red')));
    state.blocks.forEach((attUid, blockerUid) => draw(refNode(null, blockerUid), refNode(null, attUid), 'arrow-line cyan block', 'arrowhead-cyan'));
    // auras/equipment attached across seats
    Object.entries(state.players).forEach(([seat, p]) => p.zones.battlefield.forEach(c => {
      if (c.attachedTo && !p.zones.battlefield.some(h => h.uid === c.attachedTo)) draw(refNode(seat, c.uid), refNode(null, c.attachedTo), 'arrow-line gold attach', 'arrowhead-gold');
    }));
  }
  window.addEventListener('resize', () => requestRender());

  // ════════════════════════════════════════════════════════════
  //  INTERACTION: drag & drop, clicks, selection, modes
  // ════════════════════════════════════════════════════════════
  let dragState = null;
  let marqueeState = null;
  let suppressClickUntil = 0;
  state.hoverUid = null;

  function cardCtx(node) {
    return { uid: node.dataset.uid, zone: node.dataset.zone, seat: node.dataset.seat };
  }

  function onPointerDown(e) {
    if (e.button !== 0) return;
    if (e.target.closest('input, textarea, select, button, .ctx-menu, .tool-panel, .cbadge, .fullscreen-overlay, .arena-modal-overlay, #card-preview')) return;
    hideCtxMenu();
    // drag the top card straight off your library
    const libPile = e.target.closest('.pile-library');
    if (libPile && canControl(libPile.dataset.owner) && !state.mode2 && !state.incoming) {
      const top = P(libPile.dataset.owner).zones.library[0];
      if (top) dragState = { x0: e.clientX, y0: e.clientY, uids: [top.uid], srcZone: 'library', srcSeat: libPile.dataset.owner, node: libPile.querySelector('.pile-card'), started: false, pointerId: e.pointerId, hiddenSrc: true };
      return;
    }
    const node = e.target.closest('.card');
    if (node && node.dataset.uid && !state.mode2 && !state.incoming) {
      const { uid, zone, seat } = cardCtx(node);
      const loc = findCard(uid);
      if (loc && canControl(loc.seat) && zone !== 'stack-ro') {
        let uids = [uid];
        if (zone === 'battlefield' && state.selection.has(uid) && state.selection.size > 1) {
          uids = [...state.selection].filter(u => { const f = findCard(u); return f && f.zone === 'battlefield' && canControl(f.seat); });
        }
        dragState = { x0: e.clientX, y0: e.clientY, uids, srcZone: zone, srcSeat: seat, node, started: false, pointerId: e.pointerId };
      }
      return;
    }
    // marquee selection on my battlefield
    const bf = e.target.closest('.bf');
    if (bf && !node && canControl(bf.dataset.owner) && !state.mode2) {
      marqueeState = { x0: e.clientX, y0: e.clientY, owner: bf.dataset.owner, started: false, additive: e.shiftKey || e.ctrlKey || e.metaKey };
    }
  }

  function onPointerMove(e) {
    if (dragState) {
      const dx = e.clientX - dragState.x0, dy = e.clientY - dragState.y0;
      if (!dragState.started && dx * dx + dy * dy > 36) startDrag(e);
      if (dragState && dragState.started) moveDrag(e);
      return;
    }
    if (marqueeState) {
      const dx = e.clientX - marqueeState.x0, dy = e.clientY - marqueeState.y0;
      if (!marqueeState.started && dx * dx + dy * dy > 64) { marqueeState.started = true; $('#marquee').classList.add('on'); }
      if (marqueeState.started) updateMarquee(e);
    }
  }

  // double-tap detection for touch (iOS Safari does not fire dblclick reliably)
  let lastTap = { uid: null, t: 0 }, lastTouchDbl = 0;
  function onPointerUp(e) {
    if (dragState) {
      const ds = dragState;
      dragState = null;
      if (ds.started) { endDrag(e, ds); suppressClickUntil = Date.now() + 250; return; }
    }
    if (e.pointerType === 'touch' && e.type === 'pointerup') {
      const node = e.target.closest && e.target.closest('.card');
      const uid = node && node.dataset.uid;
      const now = Date.now();
      if (uid && lastTap.uid === uid && now - lastTap.t < 320) {
        lastTap = { uid: null, t: 0 }; lastTouchDbl = now;
        onDblClick({ target: e.target, synthetic: true });
        suppressClickUntil = now + 350;
        return;
      }
      lastTap = { uid, t: now };
    }
    if (marqueeState) {
      const ms = marqueeState; marqueeState = null;
      if (ms.started) { $('#marquee').classList.remove('on'); suppressClickUntil = Date.now() + 250; requestRender(); }
    }
  }

  function startDrag(e) {
    const ds = dragState;
    ds.started = true;
    hidePreview();
    const layer = $('#drag-layer');
    layer.textContent = '';
    const r = ds.node.getBoundingClientRect();
    const ghost = ds.hiddenSrc ? el('div', 'card back') : ds.node.cloneNode(true);
    ghost.classList.remove('selected', 'entering', 'drawn', 'attached');
    ghost.classList.add('drag-ghost');
    const w = Math.max(118, Math.min(170, ds.node.offsetWidth || r.width));
    ghost.style.width = w + 'px';
    ghost.style.height = (w * RATIO) + 'px';
    ghost.style.transform = '';
    const face = ghost.querySelector('.card-face'); if (face) face.style.transform = '';
    ds.ghost = ghost; ds.gw = w;
    if (ds.uids.length > 1) { const b = el('div', 'ghost-count', `${ds.uids.length}`); ghost.appendChild(b); }
    layer.appendChild(ghost);
    ds.uids.forEach(u => $$(`.card[data-uid="${CSS.escape(u)}"]`).forEach(n => n.classList.add('drag-src')));
    document.body.classList.add('dragging');
    renderStack();
    moveDrag(e);
  }
  function moveDrag(e) {
    const ds = dragState;
    ds.ghost.style.left = (e.clientX - ds.gw / 2) + 'px';
    ds.ghost.style.top = (e.clientY - ds.gw * RATIO * 0.42) + 'px';
    const vx = e.clientX - (ds.lastX || e.clientX);
    ds.lastX = e.clientX;
    ds.ghost.style.setProperty('--tilt', `${clamp(vx * 0.8, -12, 12)}deg`);
    const target = dropTargetAt(e.clientX, e.clientY, ds);
    $$('.drop-hot').forEach(n => { if (n !== (target && target.node)) n.classList.remove('drop-hot'); });
    $$('.lib-half.hot').forEach(n => n.classList.remove('hot'));
    $$('.insert-before, .insert-after').forEach(n => n.classList.remove('insert-before', 'insert-after'));
    if (target) {
      target.node.classList.add('drop-hot');
      if (target.libHalf) target.libHalf.classList.add('hot');
      if (target.beforeSlot) target.beforeSlot.classList.add('insert-before');
      else if (target.afterSlot) target.afterSlot.classList.add('insert-after');
    }
  }
  function dropTargetAt(x, y, ds) {
    const hit = document.elementFromPoint(x, y);
    if (!hit) return null;
    const node = hit.closest('[data-drop]');
    if (!node) return null;
    const kind = node.dataset.drop;
    const owner = node.dataset.owner || 'me';
    if (kind === 'player') return null;
    if (kind !== 'stack' && !canControl(owner)) return null;
    const t = { node, kind, owner };
    if (kind === 'battlefield') {
      let rowEl = hit.closest('.bf-row');
      if (!rowEl) {
        const rows = $$('.bf-row', node);
        rowEl = rows.sort((a, b) => Math.abs(centerOf(a).y - y) - Math.abs(centerOf(b).y - y))[0];
      }
      t.row = rowEl ? rowEl.dataset.row : 'front';
      const slots = rowEl ? Array.from(rowEl.children).filter(s => s.classList.contains('slot') && !ds.uids.includes(s.dataset.uid)) : [];
      const before = slots.find(s => { const r = s.getBoundingClientRect(); return x < r.left + r.width / 2; });
      if (before) { t.beforeSlot = before; t.beforeUid = (before.querySelector('.card:not(.attached)') || before).dataset.uid; }
      else if (slots.length) t.afterSlot = slots[slots.length - 1];
    } else if (kind === 'library') {
      const half = hit.closest('.lib-half');
      if (half) { t.libHalf = half; t.toBottom = half.dataset.pos === 'bottom'; }
      else { const r = node.getBoundingClientRect(); t.toBottom = y > r.top + r.height * 0.6; }
    } else if (kind === 'hand') {
      const cards = $$('#arena-hand .card').filter(c => !ds.uids.includes(c.dataset.uid));
      const before = cards.find(c => { const r = c.getBoundingClientRect(); return x < r.left + r.width / 2; });
      t.handIndex = before ? me().zones.hand.findIndex(c => c.uid === before.dataset.uid) : null;
    }
    return t;
  }
  function endDrag(e, ds) {
    $('#drag-layer').textContent = '';
    document.body.classList.remove('dragging');
    $$('.drag-src').forEach(n => n.classList.remove('drag-src'));
    const target = dropTargetAt(e.clientX, e.clientY, ds);
    $$('.drop-hot, .lib-half.hot').forEach(n => n.classList.remove('drop-hot', 'hot'));
    $$('.insert-before, .insert-after').forEach(n => n.classList.remove('insert-before', 'insert-after'));
    if (!target) { requestRender(); return; }
    performDrop(ds.uids, ds.srcZone, target);
  }

  function performDrop(uids, srcZone, t) {
    const first = cardByUid(uids[0]);
    if (!first) return;
    if (t.kind === 'battlefield') {
      const src = findCard(uids[0]);
      if (src.zone === 'hand' && uids.length === 1) {
        // honour the drop position, rules assist still applies
        const idx = t.beforeUid ? P(t.owner).zones.battlefield.findIndex(c => c.uid === t.beforeUid) : undefined;
        if (t.owner === 'me') { playFromHand(uids[0], { row: t.row, index: idx >= 0 ? idx : undefined }); return; }
      }
      checkpoint(uids.length > 1 ? `Move ${uids.length} permanents` : `Move ${first.name}`);
      uids.forEach(uid => {
        const loc = findCard(uid);
        if (!loc) return;
        if (loc.zone === 'battlefield' && loc.seat === t.owner) {
          const bf = P(t.owner).zones.battlefield;
          const c = bf.splice(loc.index, 1)[0];
          c.row = t.row; c.attachedTo = null;
          let idx = t.beforeUid ? bf.findIndex(o => o.uid === t.beforeUid) : -1;
          if (idx < 0) bf.push(c); else bf.splice(idx, 0, c);
        } else {
          let idx = t.beforeUid ? P(t.owner).zones.battlefield.findIndex(o => o.uid === t.beforeUid) : -1;
          moveCard(uid, t.owner, 'battlefield', { row: t.row, index: idx >= 0 ? idx : undefined });
        }
      });
      requestRender();
      return;
    }
    if (t.kind === 'hand') {
      checkpoint(`Move to hand`);
      uids.forEach(uid => {
        const loc = findCard(uid);
        if (loc && loc.zone === 'hand') { const h = me().zones.hand; const c = h.splice(loc.index, 1)[0]; const i = t.handIndex == null ? h.length : (t.handIndex > loc.index ? t.handIndex - 1 : t.handIndex); h.splice(clamp(i, 0, h.length), 0, c); }
        else moveCard(uid, 'me', 'hand', { index: t.handIndex == null ? undefined : t.handIndex });
      });
      requestRender();
      return;
    }
    if (t.kind === 'stack') {
      const loc = findCard(uids[0]);
      if (loc.zone === 'hand') { playFromHand(uids[0], { toStack: true }); return; }
      checkpoint('Put on stack');
      moveCard(uids[0], loc.seat, 'stack');
      return;
    }
    const zoneNames = { library: t.toBottom ? 'bottom of library' : 'top of library', graveyard: 'graveyard', exile: 'exile', command: 'command zone' };
    checkpoint(`${uids.length > 1 ? uids.length + ' cards' : first.name} to ${zoneNames[t.kind]}`);
    uids.forEach(uid => moveCard(uid, t.owner, t.kind, { toBottom: t.toBottom }));
    pulsePile(t.owner, t.kind);
  }
  function pulsePile(seat, zone) {
    const n = document.querySelector(`.seat[data-seat="${seat}"] .pile-${zone}`);
    if (!n) return;
    n.classList.remove('pulse'); void n.offsetWidth; n.classList.add('pulse');
  }

  function updateMarquee(e) {
    const ms = marqueeState;
    const x1 = Math.min(ms.x0, e.clientX), y1 = Math.min(ms.y0, e.clientY), x2 = Math.max(ms.x0, e.clientX), y2 = Math.max(ms.y0, e.clientY);
    const m = $('#marquee');
    m.style.left = x1 + 'px'; m.style.top = y1 + 'px'; m.style.width = (x2 - x1) + 'px'; m.style.height = (y2 - y1) + 'px';
    if (!ms.additive) state.selection.clear();
    $$(`.seat[data-seat="${ms.owner}"] .bf .card`).forEach(n => {
      const r = n.getBoundingClientRect();
      const hit = r.right > x1 && r.left < x2 && r.bottom > y1 && r.top < y2;
      if (hit) { state.selection.add(n.dataset.uid); (n.dataset.stackUids || '').split(',').filter(Boolean).forEach(u => state.selection.add(u)); }
      n.classList.toggle('selected', state.selection.has(n.dataset.uid));
    });
  }

  // ── Clicks ───────────────────────────────────────────────
  function onClick(e) {
    if (Date.now() < suppressClickUntil) return;
    const t = e.target;
    if (t.closest('.ctx-menu')) return;
    const actBtn = t.closest('[data-act]');
    if (actBtn && !actBtn.disabled) { e.preventDefault(); runAct(actBtn.dataset.act, actBtn, e); return; }
    const toolBtn = t.closest('[data-tool]');
    if (toolBtn) { openTool(toolBtn.dataset.tool); return; }
    if (!state.started) return;

    const lifeBtn = t.closest('.life-btn');
    if (lifeBtn) { const seat = lifeBtn.closest('.plate').dataset.seat; changeLife(seat, parseInt(lifeBtn.dataset.life)); return; }
    const badge = t.closest('.cbadge');
    if (badge) { const cardEl = badge.closest('.card'); if (cardEl && canControl(cardEl.dataset.seat)) addCounter(cardEl.dataset.uid, badge.dataset.counter, 1); return; }
    const ph = t.closest('.ph-step');
    if (ph) { jumpToPhase(ph.dataset.phase); return; }

    // interaction modes take the click first
    if (state.mode2 && handleModeClick(e)) return;

    const node = t.closest('.card');
    if (node && node.dataset.uid) {
      const { uid, zone, seat } = cardCtx(node);
      if (state.incoming && zone === 'battlefield') { handleBlockClick(uid, seat); return; }
      if (zone === 'hand') { if (settings.clickToPlay) playFromHand(uid); return; }
      if (zone === 'battlefield') {
        if (seat === 'me' && isMyTurn() && state.phase === 'declareAttackers' && typesOf(cardByUid(uid)).isCreature) { toggleAttacker(uid); return; }
        const stackUids = node.dataset.stackUids ? node.dataset.stackUids.split(',') : [uid];
        if (e.ctrlKey || e.metaKey || e.shiftKey) {
          const on = !state.selection.has(uid);
          stackUids.forEach(u => on ? state.selection.add(u) : state.selection.delete(u));
        } else { state.selection.clear(); stackUids.forEach(u => state.selection.add(u)); }
        requestRender();
        return;
      }
      if (zone === 'graveyard' || zone === 'exile') { if (node.closest('.pile')) { openViewer(seat, zone); return; } }
      return;
    }
    const pile = t.closest('.pile');
    if (pile) {
      const seat = pile.dataset.owner, z = pile.dataset.pile;
      if (z === 'library') { if (seat === 'me' || canControl(seat)) drawCard(seat === 'me' ? 'me' : seat, 1); return; }
      openViewer(seat, z); return;
    }
    const plate = t.closest('.plate');
    if (plate && plate.dataset.seat !== 'me') { if (state.focusOpp !== plate.dataset.seat) { state.focusOpp = plate.dataset.seat; requestRender(); } return; }
    if (!t.closest('.zone-viewer, .tool-panel, .advisor-drawer, .turn-controls, .stack-zone') && state.selection.size) { state.selection.clear(); requestRender(); }
  }

  function onDblClick(e) {
    if (!state.started) return;
    if (!e.synthetic && Date.now() - lastTouchDbl < 600) return; // already handled as a touch double-tap
    const node = e.target.closest('.card');
    if (!node || !node.dataset.uid) return;
    const { uid, zone, seat } = cardCtx(node);
    if (state.mode2 || state.incoming) return;
    if (zone === 'battlefield') {
      if (seat === 'me' && isMyTurn() && state.phase === 'declareAttackers') return;
      if (!canControl(seat)) return;
      const stackUids = node.dataset.stackUids ? node.dataset.stackUids.split(',') : null;
      if (stackUids) {
        // double-click a stack taps/untaps ONE card from it (Arena behaviour for lands)
        const c = cardByUid(uid);
        toggleTap([c.uid]);
        return;
      }
      const targets = state.selection.has(uid) && state.selection.size > 1 ? [...state.selection] : [uid];
      toggleTap(targets);
    } else if (zone === 'hand' && !settings.clickToPlay) playFromHand(uid);
    else if (zone === 'command' && canControl(seat)) { checkpoint('Cast commander'); moveCard(uid, seat, 'battlefield'); }
    else if ((zone === 'graveyard' || zone === 'exile') && node.closest('.zone-viewer') && canControl(seat)) { checkpoint('Return to hand'); moveCard(uid, 'me', 'hand'); }
  }

  // ── Interaction modes (arrow / attach / counter brush) ────
  function setMode(m) {
    state.mode2 = m;
    document.body.classList.toggle('mode-active', !!m);
    document.body.dataset.mode = m ? m.kind : '';
    const banner = $('#mode-banner');
    if (m) { banner.style.display = ''; banner.innerHTML = `<span>${modeHint()}</span><button class="mode-cancel" data-act="cancelMode">Done (Esc)</button>`; }
    else banner.style.display = 'none';
    requestRender();
  }
  function modeHint() {
    const m = state.mode2;
    if (!m) return '';
    if (m.kind === 'arrow') return 'Click a card or player to point the arrow at.';
    if (m.kind === 'attach') return `Click the permanent to attach ${escapeHtml(cardByUid(m.uid) ? cardByUid(m.uid).name : 'this card')} to.`;
    if (m.kind === 'counter') return `Counter brush: click a permanent to add a ${escapeHtml(m.key)} counter, right-click to remove one.`;
    return '';
  }
  function handleModeClick(e) {
    const m = state.mode2;
    const node = e.target.closest('.card');
    const plate = e.target.closest('.plate');
    if (m.kind === 'counter') {
      if (node && node.dataset.zone === 'battlefield') { addCounter(node.dataset.uid, m.key, e.shiftKey ? 5 : 1); return true; }
      return false;
    }
    if (m.kind === 'arrow') {
      if (node && node.dataset.uid) { addArrow(m.from, { seat: node.dataset.seat, uid: node.dataset.uid }); setMode(null); return true; }
      if (plate) { addArrow(m.from, { seat: plate.dataset.seat, uid: null }); setMode(null); return true; }
      return false;
    }
    if (m.kind === 'attach') {
      if (node && node.dataset.zone === 'battlefield' && node.dataset.uid !== m.uid) {
        const c = cardByUid(m.uid);
        checkpoint('Attach');
        c.attachedTo = node.dataset.uid;
        log(`${nm(c)} attached to ${nm(cardByUid(node.dataset.uid))}.`);
        playAudioSound('card_play');
        setMode(null);
        return true;
      }
      return false;
    }
    return false;
  }
  function addArrow(from, to) {
    state.arrows.push({ id: 'a' + (state.nextUid++), from, to, color: from.uid ? 'violet' : 'gold' });
    const fc = from.uid ? cardByUid(from.uid) : null, tc = to.uid ? cardByUid(to.uid) : null;
    log(`${fc ? nm(fc) : pname(from.seat)} → ${tc ? nm(tc) : pname(to.seat)}`);
    playAudioSound('spell_cast');
    requestRender();
  }
  function clearArrows(onlyMine = true) {
    state.arrows = state.arrows.filter(a => onlyMine ? (P(a.from.seat) && P(a.from.seat).isRemote) : false);
    requestRender();
  }

  // ── Hover preview ─────────────────────────────────────────
  let previewTimer = null;
  let previewQuietUid = null;
  function quietPreview(e) {
    const node = e.target && e.target.closest && e.target.closest('.card');
    if (!node || !node.dataset.uid || node.classList.contains('hand-card')) return;
    previewQuietUid = node.dataset.uid; hidePreview();
  }
  function onMouseOver(e) {
    if (dragState && dragState.started) return;
    const node = e.target.closest('.card');
    if (!node || !node.dataset.uid) return;
    state.hoverUid = node.dataset.uid;
    if (!settings.hoverPreview) return;
    // A card that was just clicked (to attack, block, tap or target) shows no preview until the
    // pointer leaves it, so the big picture never covers the creatures the player is choosing.
    if (previewQuietUid === node.dataset.uid) return;
    // hand cards enlarge in place (Arena-style); only double-faced cards also get the side preview
    if (node.classList.contains('hand-card') && !node.classList.contains('dfc')) { clearTimeout(previewTimer); hidePreview(); return; }
    clearTimeout(previewTimer);
    const visible = $('#card-preview').classList.contains('visible');
    previewTimer = setTimeout(() => showPreview(node), visible ? 30 : 260);
  }
  function onMouseOut(e) {
    const node = e.target.closest('.card');
    if (!node) return;
    if (e.relatedTarget && node.contains(e.relatedTarget)) return;
    if (state.hoverUid === node.dataset.uid) state.hoverUid = null;
    if (previewQuietUid === node.dataset.uid) previewQuietUid = null;
    clearTimeout(previewTimer);
    previewTimer = setTimeout(hidePreview, 60);
  }
  function hidePreview() { clearTimeout(previewTimer); const p = $('#card-preview'); if (p) p.classList.remove('visible'); }
  function showPreview(node) {
    const c = cardByUid(node.dataset.uid);
    if (!c || !document.body.contains(node)) return;
    if (node.classList.contains('back') && !node.classList.contains('facedown-mine')) return;
    const pv = $('#card-preview'), faces = $('#cp-faces'), meta = $('#cp-meta');
    faces.textContent = '';
    const addFace = (card, flipped) => {
      const tmp = Object.assign({}, card, { flipped, faceDown: false });
      const box = el('div', 'cp-face');
      const url = imgUrl(tmp, 'large');
      const frame = createCardEl();
      updateCardEl(frame, tmp, { seat: 'me', zone: 'preview' });
      frame.classList.add('cp-card');
      if (url) frame._img.src = url;
      box.appendChild(frame);
      faces.appendChild(box);
    };
    addFace(c, c.flipped);
    if (hasBackFace(c)) addFace(c, !c.flipped);
    // meta: things the printed card can't show
    const lines = [];
    const loc = findCard(c.uid);
    if (loc && loc.zone === 'battlefield') {
      const pt = effectivePT(c);
      if (pt && (pt.power !== pt.base.power || pt.toughness !== pt.base.toughness)) lines.push(`<b>${pt.power}/${pt.toughness}</b> <span class="muted">(base ${pt.base.power}/${pt.base.toughness})</span>`);
      Object.entries(c.counters).forEach(([k, v]) => lines.push(`${v} × ${escapeHtml(k)} counter${v === 1 ? '' : 's'}`));
      if (c.damage) lines.push(`${c.damage} damage marked`);
      if (c.faceDown) lines.push('Face down (2/2, hidden from opponents)');
      if (c.sick && typesOf(c).isCreature) lines.push('Summoning sick');
      if (c.attachedTo) { const h = cardByUid(c.attachedTo); if (h) lines.push(`Attached to <b>${escapeHtml(h.name)}</b>`); }
    }
    if (c.note) lines.push(`Note: ${escapeHtml(c.note)}`);
    if (loc && loc.zone === 'command') lines.push(`Commander tax: {${(P(c.owner).cmdTax[c.uid] || 0) * 2}}`);
    if (c.owner !== (loc && loc.seat) && P(c.owner)) lines.push(`Owner: ${pname(c.owner)}`);
    meta.innerHTML = lines.map(l => `<div>${l}</div>`).join('');
    meta.style.display = lines.length ? '' : 'none';
    pv.classList.toggle('two', hasBackFace(c));
    pv.classList.add('visible');
    const r = node.getBoundingClientRect();
    const pw = pv.offsetWidth, ph = pv.offsetHeight;
    let x, y = clamp(r.top + r.height / 2 - ph / 2, 52, window.innerHeight - ph - 8);
    if (node.dataset.zone === 'hand') {
      // beside the hovered card, never over it
      x = r.right + 14;
      if (x + pw > window.innerWidth - 8) x = r.left - pw - 14;
      if (x < 8) x = clamp(r.left + r.width / 2 - pw / 2, 8, window.innerWidth - pw - 8);
      y = clamp(r.top - ph - 12, 52, window.innerHeight - ph - 8);
    } else {
      // Docked at the edge of the table on the far side from the card, the way Arena shows a
      // close-up: over the life plates or the piles, never over the creatures in play.
      const rail = $('#tool-rail') ? $('#tool-rail').getBoundingClientRect().right : 0;
      x = (r.left + r.width / 2) > window.innerWidth / 2 ? rail + 10 : window.innerWidth - pw - 10;
    }
    pv.style.left = x + 'px'; pv.style.top = y + 'px';
  }

  // ── Inspector ─────────────────────────────────────────────
  function inspectCard(uid) {
    const c = cardByUid(uid);
    if (!c) return;
    hidePreview();
    const body = $('#inspect-body');
    body.textContent = '';
    const left = el('div', 'inspect-art');
    const faceCards = [c.flipped];
    if (hasBackFace(c)) faceCards.push(!c.flipped);
    faceCards.forEach(fl => {
      const tmp = Object.assign({}, c, { flipped: fl, faceDown: false });
      const n = createCardEl(); updateCardEl(n, tmp, { seat: 'me', zone: 'preview' });
      const url = imgUrl(tmp, 'large'); if (url) n._img.src = url;
      n.classList.add('inspect-card');
      left.appendChild(n);
    });
    const right = el('div', 'inspect-info');
    const f = faceOf(c);
    right.appendChild(el('div', 'insp-name', f.name || c.name));
    if (f.manaCost) right.appendChild(el('div', 'insp-cost', f.manaCost));
    right.appendChild(el('div', 'insp-type', f.typeLine || ''));
    const txt = el('div', 'insp-text'); txt.textContent = f.oracle || 'No rules text loaded for this card.'; right.appendChild(txt);
    const pt = effectivePT(c);
    if (pt) right.appendChild(el('div', 'insp-pt', `${pt.power}/${pt.toughness}${pt.power !== pt.base.power || pt.toughness !== pt.base.toughness ? `  (base ${pt.base.power}/${pt.base.toughness})` : ''}`));
    const cnt = Object.entries(c.counters);
    if (cnt.length) right.appendChild(el('div', 'insp-counters', cnt.map(([k, v]) => `${v} ${k}`).join(' · ')));
    if (c.note) right.appendChild(el('div', 'insp-note', `Note: ${c.note}`));
    const links = el('div', 'insp-links');
    const q = encodeURIComponent(c.name);
    const sc = el('a', 'arena-btn arena-btn-ghost btn-xs', 'Scryfall');
    sc.href = c.sid ? `https://scryfall.com/card/${c.sid}` : `https://scryfall.com/search?q=!%22${q}%22`; sc.target = '_blank'; sc.rel = 'noopener';
    const tcg = el('a', 'arena-btn arena-btn-gold btn-xs', 'Buy on TCGplayer');
    tcg.href = `https://partner.tcgplayer.com/xJoE0d?u=${encodeURIComponent('https://www.tcgplayer.com/search/magic/product?productLineName=magic&q=' + c.name)}`;
    tcg.target = '_blank'; tcg.rel = 'noopener';
    links.appendChild(sc); links.appendChild(tcg);
    right.appendChild(links);
    body.appendChild(left); body.appendChild(right);
    showOverlay('inspect-modal');
  }

  // ── Generic dialog ────────────────────────────────────────
  let dialogResolve = null;
  function ask({ title, fields = [], ok = 'OK', message = '' }) {
    return new Promise(resolve => {
      if (dialogResolve) dialogResolve(null);
      dialogResolve = resolve;
      $('#dialog-title').textContent = title;
      const body = $('#dialog-body'); body.textContent = '';
      if (message) body.appendChild(el('p', 'dialog-msg', message));
      fields.forEach((f, i) => {
        const lab = el('label', 'dialog-field');
        lab.appendChild(el('span', '', f.label || ''));
        let input;
        if (f.type === 'select') {
          input = el('select', 'setup-select');
          (f.options || []).forEach(o => { const op = el('option', '', o.label); op.value = o.value; input.appendChild(op); });
          if (f.value !== undefined) input.value = f.value;
        } else if (f.type === 'number') {
          const wrap = el('div', 'num-stepper');
          const minus = el('button', 'step-btn', '−'); minus.type = 'button';
          const plus = el('button', 'step-btn', '+'); plus.type = 'button';
          input = el('input', 'setup-num-input'); input.type = 'number';
          if (f.min !== undefined) input.min = f.min; if (f.max !== undefined) input.max = f.max;
          input.value = f.value !== undefined ? f.value : 1;
          minus.addEventListener('click', () => { input.value = Math.max(f.min !== undefined ? f.min : -999, (parseInt(input.value) || 0) - 1); });
          plus.addEventListener('click', () => { input.value = Math.min(f.max !== undefined ? f.max : 999, (parseInt(input.value) || 0) + 1); });
          wrap.appendChild(minus); wrap.appendChild(input); wrap.appendChild(plus);
          lab.appendChild(wrap);
        } else {
          input = el('input', 'arena-search'); input.type = 'text';
          input.value = f.value || ''; if (f.placeholder) input.placeholder = f.placeholder;
          if (f.maxlength) input.maxLength = f.maxlength;
        }
        input.dataset.key = f.key;
        if (f.type !== 'number') lab.appendChild(input);
        body.appendChild(lab);
        if (i === 0) setTimeout(() => { input.focus(); if (input.select) input.select(); }, 30);
      });
      const foot = $('#dialog-foot'); foot.textContent = '';
      const cancel = el('button', 'arena-btn arena-btn-ghost', 'Cancel');
      const okB = el('button', 'arena-btn arena-btn-primary', ok);
      const finish = (val) => { hideOverlay('dialog-modal'); const r = dialogResolve; dialogResolve = null; if (r) r(val); };
      cancel.addEventListener('click', () => finish(null));
      okB.addEventListener('click', () => {
        const out = {};
        $$('[data-key]', body).forEach(inp => { out[inp.dataset.key] = inp.type === 'number' ? (parseInt(inp.value) || 0) : inp.value; });
        finish(out);
      });
      body.onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); okB.click(); } if (ev.key === 'Escape') finish(null); };
      foot.appendChild(cancel); foot.appendChild(okB);
      showOverlay('dialog-modal');
    });
  }
  const confirmDialog = (title, message, ok = 'OK') => ask({ title, message, ok }).then(v => !!v);
  const askNumber = (title, value = 1, label = 'Amount', min = 0, max = 999) => ask({ title, fields: [{ key: 'n', type: 'number', label, value, min, max }] }).then(v => v ? v.n : null);

  // ════════════════════════════════════════════════════════════
  //  CONTEXT MENUS
  // ════════════════════════════════════════════════════════════
  function hideCtxMenu() { const m = $('#card-ctx-menu'); if (m) { m.style.display = 'none'; m.textContent = ''; } }
  function showMenu(items, x, y, header) {
    const menu = $('#card-ctx-menu');
    menu.textContent = '';
    if (header) {
      const h = el('div', 'ctx-head');
      h.appendChild(el('div', 'ctx-title', header.title));
      if (header.sub) h.appendChild(el('div', 'ctx-sub', header.sub));
      menu.appendChild(h);
    }
    buildMenuItems(menu, items);
    menu.style.display = 'block';
    menu.style.left = '0px'; menu.style.top = '0px';
    const w = menu.offsetWidth, h = menu.offsetHeight;
    menu.style.left = clamp(x, 6, window.innerWidth - w - 6) + 'px';
    menu.style.top = clamp(y, 6, window.innerHeight - h - 6) + 'px';
    menu.classList.toggle('flip-sub', x + w + 220 > window.innerWidth);
    hidePreview();
  }
  function buildMenuItems(container, items) {
    items.filter(Boolean).forEach(it => {
      if (it.sep) { container.appendChild(el('div', 'ctx-sep')); return; }
      if (it.section) { container.appendChild(el('div', 'ctx-section', it.section)); return; }
      const row = el('div', 'ctx-item' + (it.disabled ? ' disabled' : '') + (it.danger ? ' danger' : '') + (it.sub ? ' has-sub' : ''));
      row.setAttribute('role', 'menuitem');
      const lab = el('span', 'ctx-label', it.label);
      if (it.color) { const dot = el('span', 'ctx-dot'); dot.style.background = it.color; row.appendChild(dot); }
      row.appendChild(lab);
      if (it.kbd) row.appendChild(el('span', 'ctx-kbd', it.kbd));
      if (it.checked !== undefined) row.appendChild(el('span', 'ctx-check', it.checked ? 'On' : 'Off'));
      if (it.sub) {
        row.appendChild(svgIcon('i-chevron', 'ctx-chev'));
        const sub = el('div', 'ctx-submenu');
        buildMenuItems(sub, it.sub);
        row.appendChild(sub);
      } else if (!it.disabled && it.fn) {
        row.addEventListener('click', (ev) => { ev.stopPropagation(); hideCtxMenu(); it.fn(); });
      }
      if (it.title) row.title = it.title;
      container.appendChild(row);
    });
  }

  function moveSub(uids, seat, from) {
    const mv = (zone, opts, label) => () => { checkpoint(label); uids.forEach(u => moveCard(u, seat, zone, opts)); pulsePile(seat, zone); };
    return [
      from !== 'hand' && { label: 'Hand', kbd: 'H', fn: mv('hand', {}, 'To hand') },
      from !== 'battlefield' && { label: 'Battlefield', fn: () => { checkpoint('To battlefield'); uids.forEach(u => moveCard(u, 'me' === seat ? 'me' : seat, 'battlefield')); } },
      from !== 'battlefield' && { label: 'Battlefield tapped', fn: () => { checkpoint('To battlefield tapped'); uids.forEach(u => moveCard(u, seat, 'battlefield', { tapped: true })); } },
      from !== 'graveyard' && { label: 'Graveyard', kbd: 'Del', fn: mv('graveyard', {}, 'To graveyard') },
      from !== 'exile' && { label: 'Exile', kbd: 'X', fn: mv('exile', {}, 'Exile') },
      { label: 'Top of library', fn: mv('library', {}, 'To library top') },
      { label: 'Bottom of library', fn: mv('library', { toBottom: true }, 'To library bottom') },
      { label: 'Shuffle into library', fn: () => { checkpoint('Shuffle into library'); uids.forEach(u => moveCard(u, seat, 'library', { silent: true })); shuffleLibrary(seat); } },
      from !== 'command' && cardByUid(uids[0]) && cardByUid(uids[0]).isCommander && { label: 'Command zone', fn: mv('command', {}, 'To command zone') },
      from !== 'command' && !(cardByUid(uids[0]) || {}).isCommander && { label: 'Command zone', fn: mv('command', {}, 'To command zone') },
    ];
  }

  function counterSub(uids) {
    const add = (k, n) => () => { checkpoint('Counters'); uids.forEach(u => addCounter(u, k, n, true)); log(`${n > 0 ? 'Added' : 'Removed'} ${Math.abs(n)} ${escapeHtml(k)} counter${Math.abs(n) === 1 ? '' : 's'}${uids.length > 1 ? ` on ${uids.length} permanents` : ''}.`); playAudioSound('counter'); };
    const c = cardByUid(uids[0]);
    const items = [
      { label: '+1/+1 counter', color: COUNTER_COLOR['+1/+1'], kbd: '+', fn: add('+1/+1', 1) },
      { label: '−1/−1 counter', color: COUNTER_COLOR['-1/-1'], kbd: '−', fn: add('-1/-1', 1) },
    ];
    if (c && (typesOf(c).isPlaneswalker || c.counters.loyalty !== undefined)) {
      items.push({ label: 'Loyalty +1', color: COUNTER_COLOR.loyalty, fn: add('loyalty', 1) });
      items.push({ label: 'Loyalty −1', color: COUNTER_COLOR.loyalty, fn: add('loyalty', -1) });
      items.push({ label: 'Set loyalty...', fn: () => askNumber('Set loyalty', c.counters.loyalty || 0, 'Loyalty').then(n => { if (n == null) return; checkpoint('Set loyalty'); c.counters.loyalty = n; requestRender(); runSBA(); }) });
    }
    items.push({ sep: true });
    COUNTER_TYPES.filter(t => !['+1/+1', '-1/-1', 'loyalty'].includes(t.key)).slice(0, 8).forEach(t => items.push({ label: t.label, color: t.color, fn: add(t.key, 1) }));
    items.push({ label: 'Keyword & other counters', sub: COUNTER_TYPES.slice(11).map(t => ({ label: t.label, color: t.color, fn: add(t.key, 1) })).concat([{ label: 'Custom counter...', fn: () => ask({ title: 'Custom counter', fields: [{ key: 'name', type: 'text', label: 'Counter name', placeholder: 'e.g. Bounty', maxlength: 18 }, { key: 'n', type: 'number', label: 'How many', value: 1, min: 1, max: 99 }] }).then(v => { if (!v || !v.name) return; add(String(v.name).toLowerCase().trim().slice(0, 18), v.n)(); }) }]) });
    const existing = c ? Object.keys(c.counters).filter(k => k !== 'loyalty') : [];
    if (existing.length) {
      items.push({ sep: true });
      existing.forEach(k => items.push({ label: `Remove ${k}`, fn: add(k, -1) }));
      items.push({ label: 'Remove all counters', danger: true, fn: () => { checkpoint('Clear counters'); uids.forEach(u => { const x = cardByUid(u); if (x) { const loy = x.counters.loyalty; x.counters = {}; if (loy !== undefined) x.counters.loyalty = loy; } }); requestRender(); runSBA(); } });
    }
    return items;
  }

  function battlefieldMenu(c, seat, node, e) {
    const t = typesOf(c);
    const mine = canControl(seat);
    const stackUids = node.dataset.stackUids ? node.dataset.stackUids.split(',') : null;
    const multi = state.selection.has(c.uid) && state.selection.size > 1 ? [...state.selection].filter(u => { const f = findCard(u); return f && f.zone === 'battlefield' && canControl(f.seat); }) : null;
    const uids = multi || [c.uid];
    if (!mine) {
      return [
        { label: 'Inspect', kbd: 'I', fn: () => inspectCard(c.uid) },
        { label: 'Point an arrow at this', kbd: 'A', fn: () => addArrow({ seat: 'me', uid: null }, { seat, uid: c.uid }) },
        state.selection.size === 1 && [...state.selection][0] !== c.uid && { label: `Arrow from ${cardByUid([...state.selection][0]) ? cardByUid([...state.selection][0]).name : 'selected'}`, fn: () => addArrow({ seat: 'me', uid: [...state.selection][0] }, { seat, uid: c.uid }) },
      ];
    }
    const items = [];
    if (multi) items.push({ section: `${multi.length} selected` });
    items.push({ label: c.tapped ? 'Untap' : 'Tap', kbd: 'Dbl-click', fn: () => toggleTap(uids) });
    if (stackUids) {
      items.push({ label: `Tap all ${stackUids.length}`, fn: () => { checkpoint('Tap stack'); stackUids.forEach(u => setTapped(cardByUid(u), true, true)); playAudioSound('tap'); requestRender(); } });
      items.push({ label: `Untap all ${stackUids.length}`, fn: () => { checkpoint('Untap stack'); stackUids.forEach(u => setTapped(cardByUid(u), false, true)); playAudioSound('untap'); requestRender(); } });
    }
    if (t.isCreature && seat === 'me' && isMyTurn() && state.started) {
      const opps = opponents().filter(o => !o.eliminated);
      if (state.attackers.has(c.uid)) items.push({ label: 'Remove from combat', fn: () => toggleAttacker(c.uid) });
      else if (opps.length > 1) items.push({ label: 'Attack', sub: opps.map(o => ({ label: o.name, fn: () => toggleAttacker(c.uid, o.id) })) });
      else if (opps.length) items.push({ label: 'Attack', fn: () => toggleAttacker(c.uid, opps[0].id) });
    }
    items.push({ sep: true });
    items.push({ label: 'Counters', sub: counterSub(uids) });
    items.push({ label: 'Power / toughness', sub: [
      { label: '+1/+1 until end of turn', fn: () => uids.forEach(u => modPT(u, 1, 1)) },
      { label: '−1/−1 until end of turn', fn: () => uids.forEach(u => modPT(u, -1, -1)) },
      { label: '+1/+0 until end of turn', fn: () => uids.forEach(u => modPT(u, 1, 0)) },
      { label: 'Set modifier...', fn: () => ask({ title: `Modify ${c.name}`, fields: [{ key: 'p', type: 'number', label: 'Power +/-', value: c.ptMod.p, min: -99, max: 99 }, { key: 't', type: 'number', label: 'Toughness +/-', value: c.ptMod.t, min: -99, max: 99 }] }).then(v => { if (!v) return; checkpoint('Set P/T'); uids.forEach(u => { const x = cardByUid(u); x.ptMod = { p: v.p, t: v.t }; }); requestRender(); runSBA(); }) },
      { sep: true },
      { label: 'Mark damage...', fn: () => askNumber(`Damage to ${c.name}`, 1, 'Damage').then(n => { if (n) uids.forEach(u => markDamage(u, n)); }) },
      c.damage > 0 && { label: 'Clear damage', fn: () => { checkpoint('Clear damage'); c.damage = 0; requestRender(); } },
      (c.ptMod.p || c.ptMod.t) && { label: 'Clear modifiers', fn: () => { checkpoint('Clear modifiers'); uids.forEach(u => { cardByUid(u).ptMod = { p: 0, t: 0 }; }); requestRender(); } },
    ] });
    items.push({ sep: true });
    if (hasBackFace(c)) items.push({ label: c.flipped ? 'Transform to front' : 'Transform', kbd: 'F', fn: () => toggleFlip(c.uid) });
    items.push({ label: c.faceDown ? 'Turn face up' : 'Turn face down', fn: () => toggleFaceDown(c.uid) });
    if (c.attachedTo) items.push({ label: 'Detach', fn: () => { checkpoint('Detach'); c.attachedTo = null; requestRender(); } });
    else items.push({ label: t.isAura ? 'Enchant...' : t.isEquipment ? 'Equip...' : 'Attach to...', fn: () => setMode({ kind: 'attach', uid: c.uid }) });
    items.push({ label: 'Draw arrow from this', kbd: 'A', fn: () => setMode({ kind: 'arrow', from: { seat, uid: c.uid } }) });
    items.push({ label: 'Create token copy', fn: () => tokenCopy(c.uid) });
    items.push({ label: 'Move row', fn: () => { checkpoint('Move row'); uids.forEach(u => { const x = cardByUid(u); x.row = x.row === 'front' ? 'back' : 'front'; }); requestRender(); } });
    items.push({ sep: true });
    items.push({ label: 'Move to', sub: moveSub(uids, seat, 'battlefield') });
    if (stackUids) items.push({ label: `Move all ${stackUids.length} to graveyard`, fn: () => { checkpoint('Stack to graveyard'); stackUids.forEach(u => moveCard(u, seat, 'graveyard', { silent: true })); log(`${stackUids.length} × ${nm(c)} to graveyard.`); } });
    items.push({ label: "Doesn't untap", checked: !!c.doesntUntap, fn: () => toggleDoesntUntap(c.uid) });
    items.push({ label: 'Add note...', fn: () => setNote(c.uid) });
    items.push({ label: 'Inspect', kbd: 'I', fn: () => inspectCard(c.uid) });
    return items;
  }

  function onContextMenu(e) {
    if (e.target.closest('input, textarea')) return;
    if (!e.target.closest('#arena-root, #card-ctx-menu, .card, #zone-viewer')) return;
    e.preventDefault();
    if (!state.started) return;
    // counter brush: right-click removes
    if (state.mode2 && state.mode2.kind === 'counter') {
      const node = e.target.closest('.card');
      if (node && node.dataset.zone === 'battlefield') addCounter(node.dataset.uid, state.mode2.key, -1);
      return;
    }
    if (state.mode2) { setMode(null); return; }
    const badge = e.target.closest('.cbadge');
    if (badge) { const cardEl = badge.closest('.card'); if (cardEl && canControl(cardEl.dataset.seat)) addCounter(cardEl.dataset.uid, badge.dataset.counter, -1); return; }
    const lifeBtn = e.target.closest('.life-btn');
    if (lifeBtn) { changeLife(lifeBtn.closest('.plate').dataset.seat, parseInt(lifeBtn.dataset.life) * 5); return; }
    const arrowPath = e.target.closest('[data-arrow]');
    if (arrowPath) { state.arrows = state.arrows.filter(a => a.id !== arrowPath.dataset.arrow); requestRender(); return; }

    const node = e.target.closest('.card');
    if (node && node.dataset.uid) {
      const { uid, zone, seat } = cardCtx(node);
      const c = cardByUid(uid);
      if (!c) return;
      if (node.classList.contains('back') && !node.classList.contains('facedown-mine') && !canControl(seat)) return;
      const f = faceOf(c);
      const header = { title: c.faceDown && seat !== 'me' ? 'Face-down card' : (f.name || c.name), sub: f.typeLine || '' };
      let items = [];
      if (zone === 'battlefield') items = battlefieldMenu(c, seat, node, e);
      else if (zone === 'hand') {
        items = [
          { label: 'Play', kbd: 'Click', fn: () => playFromHand(uid) },
          { label: 'Cast onto the stack', fn: () => playFromHand(uid, { toStack: true }) },
          { label: 'Put onto battlefield tapped', fn: () => { checkpoint('Play tapped'); moveCard(uid, 'me', 'battlefield', { tapped: true }); } },
          { label: 'Play face down', fn: () => { checkpoint('Play face down'); moveCard(uid, 'me', 'battlefield', { faceDown: true, row: 'front' }); } },
          { sep: true },
          { label: 'Discard', fn: () => { checkpoint('Discard'); moveCard(uid, 'me', 'graveyard'); pulsePile('me', 'graveyard'); } },
          { label: 'Reveal to table', fn: () => revealCards([c]) },
          { label: 'Move to', sub: moveSub([uid], 'me', 'hand') },
          { label: 'Inspect', kbd: 'I', fn: () => inspectCard(uid) },
        ];
      } else if (zone === 'command') {
        items = canControl(seat) ? [
          { label: `Cast commander (tax {${(P(c.owner).cmdTax[c.uid] || 0) * 2}})`, kbd: 'Dbl-click', fn: () => { checkpoint('Cast commander'); moveCard(uid, seat, 'battlefield'); } },
          { label: 'Reset commander tax', fn: () => { checkpoint('Reset tax'); P(c.owner).cmdTax[c.uid] = 0; requestRender(); } },
          { label: 'Move to', sub: moveSub([uid], seat, 'command') },
          { label: 'Inspect', fn: () => inspectCard(uid) },
        ] : [{ label: 'Inspect', fn: () => inspectCard(uid) }];
      } else if (zone === 'stack') {
        items = canControl(seat) ? [
          { label: 'Resolve', fn: () => { checkpoint('Resolve'); const idx = state.stack.findIndex(s => s.card.uid === uid); const [it] = state.stack.splice(idx, 1); state.stack.push(it); resolveTopOfStack(); } },
          { label: 'Counter it (to graveyard)', fn: () => { checkpoint('Counter spell'); moveCard(uid, seat, 'graveyard'); } },
          { label: 'Return to hand', fn: () => { checkpoint('Stack to hand'); moveCard(uid, seat, 'hand'); } },
          { label: 'Inspect', fn: () => inspectCard(uid) },
        ] : [{ label: 'Inspect', fn: () => inspectCard(uid) }];
      } else {
        items = canControl(seat) ? [
          { label: 'Move to', sub: moveSub([uid], seat, zone) },
          { label: 'To hand', fn: () => { checkpoint('To hand'); moveCard(uid, seat, 'hand'); } },
          { label: 'To battlefield', fn: () => { checkpoint('To battlefield'); moveCard(uid, seat, 'battlefield'); } },
          { label: 'Inspect', kbd: 'I', fn: () => inspectCard(uid) },
        ] : [{ label: 'Inspect', fn: () => inspectCard(uid) }];
        if (node.closest('.pile')) items.unshift({ label: `Open ${zone}`, fn: () => openViewer(seat, zone) }, { sep: true });
      }
      showMenu(items, e.clientX, e.clientY, header);
      return;
    }

    const pile = e.target.closest('.pile');
    if (pile) { showMenu(pileMenu(pile.dataset.owner, pile.dataset.pile), e.clientX, e.clientY, { title: pile.dataset.pile[0].toUpperCase() + pile.dataset.pile.slice(1), sub: pname(pile.dataset.owner) }); return; }
    const plate = e.target.closest('.plate');
    if (plate) { showMenu(plateMenu(plate.dataset.seat), e.clientX, e.clientY, { title: P(plate.dataset.seat).name, sub: `${P(plate.dataset.seat).life} life` }); return; }
    const bf = e.target.closest('.bf');
    if (bf && canControl(bf.dataset.owner)) {
      const seat = bf.dataset.owner;
      showMenu([
        { label: 'Untap all', kbd: 'U', fn: () => untapAll(seat) },
        { label: 'Create token...', kbd: 'K', fn: () => openTool('tokens') },
        { label: 'Draw a card', kbd: 'D', fn: () => drawCard(seat) },
        { label: 'Select all', fn: () => { P(seat).zones.battlefield.forEach(c => state.selection.add(c.uid)); requestRender(); } },
        { label: 'Clear my arrows', fn: () => clearArrows(true) },
        { label: settings.stackIdentical ? 'Unstack identical cards' : 'Stack identical lands & tokens', fn: () => { settings.stackIdentical = !settings.stackIdentical; saveSettings(); requestRender(); } },
      ], e.clientX, e.clientY, { title: 'Battlefield', sub: pname(seat) });
      return;
    }
    if (e.target.closest('#hand-zone')) {
      showMenu([
        { label: 'Draw a card', kbd: 'D', fn: () => drawCard('me') },
        { label: 'Sort hand by type', fn: () => { const order = c => { const t = typesOf(c); return t.isLand ? 0 : t.isCreature ? 1 : 2; }; me().zones.hand.sort((a, b) => order(a) - order(b) || (a.cmc || 0) - (b.cmc || 0)); requestRender(); } },
        { label: 'Reveal hand', fn: () => revealCards(me().zones.hand) },
        { label: 'Discard hand', danger: true, fn: () => { checkpoint('Discard hand'); [...me().zones.hand].forEach(c => moveCard(c.uid, 'me', 'graveyard', { silent: true })); log('You discarded your hand.'); } },
        { label: 'Shuffle hand into library', fn: () => { checkpoint('Hand into library'); [...me().zones.hand].forEach(c => moveCard(c.uid, 'me', 'library', { silent: true })); shuffleLibrary('me'); } },
      ], e.clientX, e.clientY, { title: 'Hand', sub: `${me().zones.hand.length} cards` });
    }
  }

  function pileMenu(seat, zone) {
    const ctl = canControl(seat);
    if (zone === 'library') {
      if (!ctl) return [{ label: `${P(seat).isRemote ? P(seat).libraryCount : P(seat).zones.library.length} cards`, disabled: true }];
      return [
        { label: 'Draw', kbd: 'Click', fn: () => drawCard(seat) },
        { label: 'Draw X...', fn: () => askNumber('Draw cards', 2).then(n => n && drawCard(seat, n)) },
        { sep: true },
        { label: 'Scry X...', fn: () => askNumber('Scry', 1).then(n => n && startScry(n, 'scry', seat)) },
        { label: 'Surveil X...', fn: () => askNumber('Surveil', 1).then(n => n && startScry(n, 'surveil', seat)) },
        { label: 'Look at top X...', fn: () => askNumber('Look at the top', 3).then(n => n && openViewer(seat, 'library', { topN: n })) },
        { label: 'Reveal top card', fn: () => { const c = P(seat).zones.library[0]; if (c) revealCards([c]); } },
        { label: 'Mill X...', fn: () => askNumber('Mill', 1).then(n => n && millCards(n, seat)) },
        { label: 'Exile top X...', fn: () => askNumber('Exile from the top', 1).then(n => n && millCards(n, seat, 'exile')) },
        { label: 'Put top card onto battlefield', fn: () => { const c = P(seat).zones.library[0]; if (c) { checkpoint('Top to battlefield'); moveCard(c.uid, seat, 'battlefield'); } } },
        { sep: true },
        { label: 'Search library', kbd: 'Tutor', fn: () => openViewer(seat, 'library', { search: true }) },
        { label: 'Shuffle', kbd: 'S', fn: () => { checkpoint('Shuffle'); shuffleLibrary(seat); } },
      ];
    }
    const arr = P(seat).zones[zone] || [];
    return [
      { label: `Open ${zone} (${arr.length})`, fn: () => openViewer(seat, zone) },
      ctl && arr.length && zone === 'graveyard' && { label: 'Exile entire graveyard', danger: true, fn: () => { checkpoint('Exile graveyard'); [...arr].forEach(c => moveCard(c.uid, seat, 'exile', { silent: true })); log(`${pname(seat)}'s graveyard was exiled.`); } },
      ctl && arr.length && { label: `Shuffle ${zone} into library`, fn: () => { checkpoint('Shuffle into library'); [...arr].forEach(c => moveCard(c.uid, seat, 'library', { silent: true })); shuffleLibrary(seat); } },
      ctl && arr.length && { label: `Return all to hand`, fn: () => { checkpoint('All to hand'); [...arr].forEach(c => moveCard(c.uid, seat, 'hand', { silent: true })); log(`All cards from ${zone} returned to hand.`); } },
    ];
  }

  function plateMenu(seat) {
    const p = P(seat);
    const items = [];
    const lifeItems = [
      { label: 'Lose 1 life', fn: () => changeLife(seat, -1) },
      { label: 'Gain 1 life', fn: () => changeLife(seat, 1) },
      { label: seat === 'me' ? 'Set life...' : 'Deal damage...', fn: () => seat === 'me' || canControl(seat)
        ? askNumber(seat === 'me' ? 'Set life total' : `Set ${p.name}'s life`, p.life, 'Life', -999, 9999).then(n => { if (n != null && n !== p.life) changeLife(seat, n - p.life); })
        : askNumber(`Damage to ${p.name}`, 1, 'Damage').then(n => { if (n) changeLife(seat, -n); }) },
    ];
    items.push(...lifeItems);
    if (canControl(seat)) {
      items.push({ sep: true });
      items.push({ label: 'Player counters', sub: PLAYER_COUNTERS.map(pc => ({ label: `${pc.label} (${p.counters[pc.key] || 0})`, sub: [{ label: '+1', fn: () => addPlayerCounter(seat, pc.key, 1) }, { label: '−1', fn: () => addPlayerCounter(seat, pc.key, -1) }] })) });
      if (isCommanderFormat()) {
        const others = state.seats.filter(s => s !== seat);
        items.push({ label: 'Commander damage taken', sub: others.map(s => ({ label: `From ${P(s).name} (${p.cmdDamage[s] || 0})`, sub: [
          { label: '+1', fn: () => { checkpoint('Cmd damage'); p.cmdDamage[s] = (p.cmdDamage[s] || 0) + 1; requestRender(); runSBA(); } },
          { label: '−1', fn: () => { checkpoint('Cmd damage'); p.cmdDamage[s] = Math.max(0, (p.cmdDamage[s] || 0) - 1); requestRender(); } },
          { label: 'Deal combat damage...', fn: () => askNumber(`Commander damage from ${P(s).name}`, 1).then(n => { if (n) changeLife(seat, -n, { cmdFrom: s }); }) },
        ] })) });
      }
      items.push({ label: p.monarch ? 'Lose the monarch' : 'Become the monarch', fn: () => { checkpoint('Monarch'); Object.values(state.players).forEach(o => { if (!o.isRemote) o.monarch = false; }); p.monarch = !p.monarch ? true : false; log(`${pname(seat)} ${p.monarch ? 'became' : 'is no longer'} the monarch.`); requestRender(); } });
    } else if (state.mode === 'mp' && isCommanderFormat()) {
      items.push({ label: 'Deal commander damage...', fn: () => askNumber(`Commander damage to ${p.name}`, 1).then(n => { if (n) mpSendDamage(seat, -n, { cmdFrom: 'me' }); }) });
    }
    items.push({ sep: true });
    if (seat !== 'me') items.push({ label: 'Point an arrow at this player', fn: () => addArrow({ seat: 'me', uid: null }, { seat, uid: null }) });
    if (seat !== 'me' && state.seats.length > 2) items.push({ label: state.focusOpp === seat ? 'Focused' : 'Focus this board', disabled: state.focusOpp === seat, fn: () => { state.focusOpp = seat; requestRender(); } });
    if (seat !== 'me' && !p.isRemote) items.push({ label: 'View hand', fn: () => openViewer(seat, 'hand') });
    return items;
  }

  // ════════════════════════════════════════════════════════════
  //  ZONE VIEWER (graveyard / exile / library search / top N)
  // ════════════════════════════════════════════════════════════
  function openViewer(seat, zone, opts = {}) {
    if (zone === 'search-library') { zone = 'library'; opts.search = true; }
    if (zone === 'library' && !canControl(seat)) return;
    if (zone === 'library' && opts.search) log(`${pname(seat)} ${seat === 'me' ? 'are' : 'is'} searching ${seat === 'me' ? 'your' : 'their'} library.`);
    state.viewer = { seat, zone, topN: opts.topN || null, search: !!opts.search, filter: '', shuffleOnClose: !!opts.search };
    const s = $('#zone-modal-search'); if (s) s.value = '';
    $('#zone-viewer').classList.add('open');
    $('#zone-viewer').setAttribute('aria-hidden', 'false');
    renderViewer();
  }
  function closeViewer() {
    const v = state.viewer;
    if (!v) return;
    state.viewer = null;
    $('#zone-viewer').classList.remove('open');
    $('#zone-viewer').setAttribute('aria-hidden', 'true');
    if (v.zone === 'library' && v.shuffleOnClose) { shuffleLibrary(v.seat); }
  }
  function renderViewer() {
    const v = state.viewer;
    if (!v) return;
    const p = P(v.seat);
    let cards = (p.zones[v.zone] || []).slice();
    if (v.topN) cards = cards.slice(0, v.topN);
    if (v.zone === 'graveyard' || v.zone === 'exile') cards.reverse(); // newest first
    if (v.search && !v.topN) cards.sort((a, b) => a.name.localeCompare(b.name));
    const q = (v.filter || '').toLowerCase();
    if (q) cards = cards.filter(c => (c.name + ' ' + c.typeLine).toLowerCase().includes(q));
    const titles = { graveyard: 'Graveyard', exile: 'Exile', library: v.topN ? `Top ${v.topN} of library` : 'Library', hand: 'Hand' };
    $('#zone-modal-title').textContent = `${v.seat === 'me' ? 'Your' : p.name + "'s"} ${titles[v.zone] || v.zone}`;
    $('#zv-count').textContent = (p.zones[v.zone] || []).length;
    const actions = $('#zv-actions');
    actions.textContent = '';
    if (v.zone === 'library' && canControl(v.seat)) {
      const lab = el('label', 'zv-toggle');
      const cb = el('input'); cb.type = 'checkbox'; cb.checked = v.shuffleOnClose;
      cb.addEventListener('change', () => { v.shuffleOnClose = cb.checked; });
      lab.appendChild(cb); lab.appendChild(document.createTextNode(' Shuffle when closed'));
      actions.appendChild(lab);
    }
    $('#zv-hint').textContent = canControl(v.seat) ? 'Drag cards onto the table or a pile · double-click returns to hand · right-click for options' : 'Public zone — view only';
    const body = $('#zone-modal-body');
    if (!cards.length) { body.innerHTML = '<div class="zv-empty">No cards here.</div>'; return; }
    const empty = body.querySelector('.zv-empty'); if (empty) empty.remove();
    reconcile(body, cards, c => c.uid, createCardEl, (n, c) => updateCardEl(n, c, { seat: v.seat, zone: v.zone, hidden: false }));
  }
  function filterModalCards(q) { if (state.viewer) { state.viewer.filter = q; renderViewer(); } }
  function openModal(zone) {
    if (zone === 'search-library') return openViewer('me', 'library', { search: true });
    return openViewer('me', zone);
  }
  function closeModal() { closeViewer(); }

  // ── Reveal ────────────────────────────────────────────────
  function revealCards(cards) {
    if (!cards.length) return;
    log(`Revealed: ${cards.map(c => `<strong>${escapeHtml(c.name)}</strong>`).join(', ')}.`);
    toast(`Revealed ${cards.length === 1 ? escapeHtml(cards[0].name) : cards.length + ' cards'} to the table.`, 'info');
    mpSend('reveal', { cards: cards.slice(0, 20).map(c => ({ n: c.name, s: c.sid })) });
  }

  // ── Scry / surveil ───────────────────────────────────────
  let scryState = null;
  function startScry(n, kind = 'scry', seat = 'me') {
    const lib = P(seat).zones.library;
    const top = lib.slice(0, n);
    if (!top.length) return;
    checkpoint(`${kind} ${n}`);
    scryState = { seat, kind, cards: top.map(c => ({ uid: c.uid, dest: 'top' })) };
    $('#scry-title').textContent = `${kind === 'scry' ? 'Scry' : 'Surveil'} ${top.length}`;
    $('#scry-sub').textContent = `Choose where each card goes. Cards kept on top stay in the order shown, left = top.`;
    renderScry();
    showOverlay('scry-overlay');
  }
  function renderScry() {
    const box = $('#scry-cards'); box.textContent = '';
    scryState.cards.forEach((sc, i) => {
      const c = cardByUid(sc.uid);
      const wrap = el('div', 'scry-item dest-' + sc.dest);
      const n = createCardEl(); updateCardEl(n, c, { seat: 'me', zone: 'scry' });
      wrap.appendChild(n);
      const btns = el('div', 'scry-btns');
      const opts = scryState.kind === 'surveil' ? [['top', 'Top'], ['graveyard', 'Graveyard']] : [['top', 'Top'], ['bottom', 'Bottom']];
      opts.forEach(([d, l]) => { const b = el('button', 'scry-btn' + (sc.dest === d ? ' on' : ''), l); b.addEventListener('click', () => { sc.dest = d; renderScry(); }); btns.appendChild(b); });
      const ord = el('div', 'scry-order');
      const lft = el('button', 'scry-move', '‹'); lft.disabled = i === 0; lft.addEventListener('click', () => { const a = scryState.cards; [a[i - 1], a[i]] = [a[i], a[i - 1]]; renderScry(); });
      const rgt = el('button', 'scry-move', '›'); rgt.disabled = i === scryState.cards.length - 1; rgt.addEventListener('click', () => { const a = scryState.cards; [a[i + 1], a[i]] = [a[i], a[i + 1]]; renderScry(); });
      ord.appendChild(lft); ord.appendChild(rgt);
      wrap.appendChild(btns); wrap.appendChild(ord);
      box.appendChild(wrap);
    });
  }
  function finishScry() {
    if (!scryState) return;
    const { seat, cards, kind } = scryState;
    const lib = P(seat).zones.library;
    const picked = cards.map(sc => { const i = lib.findIndex(c => c.uid === sc.uid); return { card: lib.splice(i, 1)[0], dest: sc.dest }; });
    const tops = picked.filter(p => p.dest === 'top').map(p => p.card);
    const bottoms = picked.filter(p => p.dest === 'bottom').map(p => p.card);
    const gys = picked.filter(p => p.dest === 'graveyard').map(p => p.card);
    lib.unshift(...tops);
    lib.push(...bottoms);
    gys.forEach(c => { P(seat).zones.graveyard.push(c); });
    log(`${kind === 'scry' ? 'Scried' : 'Surveilled'} ${cards.length}: ${tops.length} on top, ${bottoms.length + gys.length} to ${kind === 'scry' ? 'the bottom' : 'the graveyard'}.`);
    scryState = null;
    hideOverlay('scry-overlay');
    requestRender();
  }

  // ── Opening hand & London mulligan ────────────────────────
  let mullState = null;
  function startMulligan() {
    mullState = { count: 0, phase: 'decide', bottom: new Set() };
    renderMulligan();
    showOverlay('mulligan-overlay');
  }
  function renderMulligan() {
    const hand = me().zones.hand;
    const freeFirst = settings.freeMulligan && isCommanderFormat();
    const toBottom = Math.max(0, mullState.count - (freeFirst ? 1 : 0));
    $('#mull-title').textContent = mullState.phase === 'decide' ? (mullState.count ? `Mulligan ${mullState.count}` : 'Opening hand') : `Put ${toBottom} card${toBottom === 1 ? '' : 's'} on the bottom`;
    const goesFirst = state.firstSeat === 'me';
    $('#mull-sub').textContent = mullState.phase === 'decide'
      ? `${goesFirst ? 'You are on the play.' : 'You are on the draw.'} ${hand.filter(c => typesOf(c).isLand).length} land${hand.filter(c => typesOf(c).isLand).length === 1 ? '' : 's'} in hand.${freeFirst && mullState.count === 0 ? ' Your first mulligan is free.' : ''}`
      : `Click ${toBottom} card${toBottom === 1 ? '' : 's'} to put on the bottom of your library (${mullState.bottom.size}/${toBottom}).`;
    const box = $('#mull-cards'); box.textContent = '';
    hand.forEach(c => {
      const n = createCardEl(); updateCardEl(n, c, { seat: 'me', zone: 'mulligan' });
      n.classList.toggle('to-bottom', mullState.bottom.has(c.uid));
      if (mullState.phase === 'bottom') n.addEventListener('click', () => {
        if (mullState.bottom.has(c.uid)) mullState.bottom.delete(c.uid);
        else if (mullState.bottom.size < toBottom) mullState.bottom.add(c.uid);
        renderMulligan();
      });
      n.addEventListener('mouseenter', () => { if (settings.hoverPreview) showPreview(n); });
      n.addEventListener('mouseleave', hidePreview);
      box.appendChild(n);
    });
    const actions = $('#mull-actions'); actions.textContent = '';
    if (mullState.phase === 'decide') {
      const mull = el('button', 'arena-btn arena-btn-ghost', 'Mulligan');
      mull.addEventListener('click', () => {
        mullState.count++;
        [...me().zones.hand].forEach(c => moveCard(c.uid, 'me', 'library', { silent: true }));
        shuffleLibrary('me', true);
        drawCard('me', 7, { noCheckpoint: true });
        log(`You took a mulligan (${mullState.count}).`);
        playAudioSound('shuffle');
        renderMulligan();
      });
      const keep = el('button', 'arena-btn arena-btn-primary', 'Keep hand');
      keep.addEventListener('click', () => {
        const need = Math.max(0, mullState.count - (freeFirst ? 1 : 0));
        if (need > 0) { mullState.phase = 'bottom'; renderMulligan(); return; }
        finishMulligan();
      });
      if (hand.length > 0) actions.appendChild(mull);
      actions.appendChild(keep);
    } else {
      const done = el('button', 'arena-btn arena-btn-primary', 'Confirm');
      done.disabled = mullState.bottom.size !== toBottom;
      done.addEventListener('click', () => {
        mullState.bottom.forEach(uid => moveCard(uid, 'me', 'library', { toBottom: true, silent: true }));
        log(`You put ${toBottom} card${toBottom === 1 ? '' : 's'} on the bottom.`);
        finishMulligan();
      });
      actions.appendChild(done);
    }
  }
  function finishMulligan() {
    hideOverlay('mulligan-overlay');
    hidePreview();
    log(`You kept ${me().zones.hand.length} cards.`);
    mullState = null;
    state.undo = [];
    beginFirstTurn();
  }

  // ════════════════════════════════════════════════════════════
  //  TURN ENGINE
  // ════════════════════════════════════════════════════════════
  const nextAliveSeat = (from) => {
    const order = state.seats;
    let i = order.indexOf(from);
    for (let k = 0; k < order.length; k++) {
      i = (i + 1) % order.length;
      const p = P(order[i]);
      if (p && !p.eliminated) return order[i];
    }
    return from;
  };

  function setPhase(phase, opts = {}) {
    state.phase = phase;
    state.phaseIdx = PHASE_ORDER.indexOf(phase);
    if (!opts.silent) playAudioSound('phase_step');
    if (state.activeSeat === 'me') {
      if (phase === 'untap') {
        if (settings.autoUntap) untapAll('me', true);
        me().zones.battlefield.forEach(c => { c.sick = false; });
        me().landsThisTurn = 0;
      }
      if (phase === 'draw' && !opts.skipDraw && settings.autoDraw) drawCard('me', 1, { noCheckpoint: true });
      if (phase === 'cleanup') {
        cleanupDamage('me');
        if (me().zones.hand.length > 7) {
          advise(`You have ${me().zones.hand.length} cards in hand — discard down to seven.`, 'warning', '402.2');
          toast(`Discard down to 7 (you have ${me().zones.hand.length}).`, 'warn', '402.2');
        }
      }
    }
    requestRender();
  }
  function cleanupDamage(seat) {
    // CR 514.2: damage wears off and "until end of turn" effects end — for every local board
    Object.values(state.players).forEach(p => { if (!p.isRemote) p.zones.battlefield.forEach(c => { c.damage = 0; c._deathtouched = false; c.ptMod = { p: 0, t: 0 }; }); });
  }
  function jumpToPhase(phase) {
    if (!state.started) return;
    if (!isMyTurn()) { toast(`It's ${escapeHtml(P(state.activeSeat).name)}'s turn.`, 'info'); return; }
    if (state.phase === 'declareAttackers' && phase !== 'declareAttackers' && state.attackers.size && PHASE_ORDER.indexOf(phase) > state.phaseIdx) { nextPhase(); return; }
    checkpoint(`Jump to ${PHASE_LABELS[phase]}`);
    setPhase(phase);
    log(`Moved to ${PHASE_LABELS[phase]}.`);
    mpSendPhase();
  }

  function beginFirstTurn() {
    state.started = true;
    state.turn = 1;
    state.myTurnCount = 0;
    state.activeSeat = state.firstSeat;
    advise(`${state.firstSeat === 'me' ? 'You are' : pname(state.firstSeat) + ' is'} on the play. Good luck!`, 'success');
    if (state.firstSeat === 'me') startMyTurn({ skipDraw: state.seats.length === 2 });
    else if (state.mode !== 'mp') runOpponentTurn(state.firstSeat);
    requestRender();
  }

  function startMyTurn(opts = {}) {
    state.activeSeat = 'me';
    state.myTurnCount++;
    state.attackers.clear();
    setPhase('untap', { silent: true });
    setPhase('upkeep', { silent: true });
    setPhase('draw', { silent: true, skipDraw: opts.skipDraw });
    if (opts.skipDraw) advise('You are on the play and skip your first draw.', 'log', '103.8a');
    setPhase('main1');
    advise(`<strong>Turn ${state.turn} — your turn.</strong>`, 'success');
    turnBanner('Your turn');
    mpSendPhase();
  }
  function turnBanner(text) {
    const b = el('div', 'turn-banner', text);
    document.body.appendChild(b);
    setTimeout(() => b.remove(), 1500);
  }

  function nextPhase() {
    if (!state.started) return;
    if (state.incoming) { confirmBlocks(); return; }
    if (state.stack.length) { const top = state.stack[state.stack.length - 1]; if (!(P(top.controller) && P(top.controller).isRemote)) { checkpoint('Resolve'); resolveTopOfStack(); } return; }
    if (state.aiBusy) return;
    if (!isMyTurn()) {
      if (state.mode !== 'mp') runOpponentTurn(state.activeSeat); // recover a stalled solo game
      return;
    }
    checkpoint(`Leave ${PHASE_LABELS[state.phase]}`);
    const ph = state.phase;
    if (ph === 'main1') { setPhase('beginCombat', { silent: true }); setPhase('declareAttackers'); log('Combat — declare attackers.'); mpSendPhase(); return; }
    if (ph === 'beginCombat') { setPhase('declareAttackers'); mpSendPhase(); return; }
    if (ph === 'declareAttackers' || ph === 'declareBlockers' || ph === 'combat') { resolveMyCombat(); return; }
    if (ph === 'endCombat') { setPhase('main2'); mpSendPhase(); return; }
    if (ph === 'main2' || ph === 'end' || ph === 'cleanup') { endTurn(); return; }
    const ni = state.phaseIdx + 1;
    setPhase(PHASE_ORDER[ni] || 'main1');
    mpSendPhase();
  }

  function endTurn() {
    if (!state.started || !isMyTurn() || state.aiBusy) return;
    if (state.stack.length) { toast('Resolve the stack before ending your turn.', 'warn'); return; }
    if (state.attackers.size && ['declareAttackers'].includes(state.phase)) { state.attackers.forEach((s, uid) => { const c = cardByUid(uid); if (c && c._atkTapped) { c.tapped = false; c._atkTapped = false; } }); state.attackers.clear(); }
    checkpoint('End turn');
    setPhase('end', { silent: true });
    setPhase('cleanup', { silent: true });
    state.arrows = state.arrows.filter(a => a.from.seat !== 'me');
    passTurn();
  }

  function passTurn() {
    const next = nextAliveSeat(state.activeSeat);
    if (!(P(next) && P(next).isDummy)) state.turn++;
    state.activeSeat = next;
    state.phase = 'untap'; state.phaseIdx = 0;
    playAudioSound('phase_step');
    if (state.mode === 'mp') {
      mpSend('turn', { active: P(next).mpSeat || state.mpMySeat, turn: state.turn });
      if (next === 'me') startMyTurn();
      else { log(`${pname(next)}'s turn.`); requestRender(); }
      return;
    }
    if (next === 'me') startMyTurn();
    else runOpponentTurn(next);
  }

  async function runOpponentTurn(seat) {
    const p = P(seat);
    if (!p || state.gameOver) return;
    if (p.isDummy || state.mode === 'replay') {
      advise(`${pname(seat)} passes.`, 'log');
      await sleep(250);
      state.activeSeat = 'me';
      startMyTurn();
      return;
    }
    if (p.isAI) await runAITurn(seat);
  }

  // ── Combat (your attacks) ─────────────────────────────────
  function toggleAttacker(uid, targetSeat) {
    const c = cardByUid(uid);
    if (!c) return;
    if (!isMyTurn()) return;
    if (!['beginCombat', 'declareAttackers'].includes(state.phase)) {
      if (!rulesGate(false, 'Attackers are declared in the declare attackers step.', '508.1')) return;
      setPhase('declareAttackers');
    }
    if (state.attackers.has(uid) && !targetSeat) {
      state.attackers.delete(uid);
      if (c._atkTapped) { c.tapped = false; c._atkTapped = false; }
      playAudioSound('untap');
      requestRender();
      return;
    }
    const t = typesOf(c);
    if (!state.attackers.has(uid)) {
      if (c.tapped && !rulesGate(false, `${escapeHtml(c.name)} is tapped and can't attack.`, '508.1')) return;
      if (c.sick && !t.hasHaste && !rulesGate(false, `${escapeHtml(c.name)} has summoning sickness.`, '302.6')) return;
      if (t.hasDefender && !rulesGate(false, `${escapeHtml(c.name)} has defender.`, '508.1')) return;
    }
    const alive = opponents().filter(o => !o.eliminated);
    const def = targetSeat || (P(state.focusOpp) && !P(state.focusOpp).eliminated ? state.focusOpp : (alive[0] && alive[0].id));
    if (!def) return;
    state.attackers.set(uid, def);
    if (!t.hasVigilance && !c.tapped) { c.tapped = true; c._atkTapped = true; }
    playAudioSound('combat_hit');
    requestRender();
  }

  async function resolveMyCombat() {
    if (!state.attackers.size) { setPhase('endCombat', { silent: true }); setPhase('main2'); log('No attackers — on to main phase 2.'); mpSendPhase(); return; }
    const byDef = {};
    state.attackers.forEach((def, uid) => { (byDef[def] = byDef[def] || []).push(uid); });
    setPhase('declareBlockers');
    mpSendPhase();
    state.aiBusy = true; requestRender();
    const remoteBlocks = {};
    try {
      for (const [def, uids] of Object.entries(byDef)) {
        const dp = P(def);
        if (dp && dp.isRemote) remoteBlocks[def] = await mpRequestBlocks(def, uids);
        if (dp && dp.isAI) {
          const blocks = aiChooseBlocks(def, uids, 'me');
          blocks.forEach((att, blk) => state.blocks.set(blk, att));
          if (blocks.size) { log(`${pname(def)} blocks with ${blocks.size} creature${blocks.size === 1 ? '' : 's'}.`); requestRender(); await sleep(1100); }
          else log(`${pname(def)} doesn't block.`);
        }
      }
      setPhase('combat');
      for (const [def, uids] of Object.entries(byDef)) {
        const dp = P(def);
        if (dp && dp.isRemote) {
          const targets = Object.fromEntries(uids.map(u => [u, def]));
          const rb = remoteBlocks[def];
          if (rb) {
            rb.forEach((att, blk) => state.blocks.set(blk, att));
            if (rb.size) { log(`${pname(def)} blocks with ${rb.size} creature${rb.size === 1 ? '' : 's'}.`); requestRender(); await sleep(900); }
            else log(`${pname(def)} doesn't block.`);
            resolveCombat('me', uids, targets, rb, { only: 'att' });
            continue;
          }
          const total = uids.reduce((s, u) => s + Math.max(0, (effectivePT(cardByUid(u)) || { power: 0 }).power), 0);
          const cmdPow = uids.filter(u => cardByUid(u).isCommander).reduce((s, u) => s + Math.max(0, (effectivePT(cardByUid(u)) || { power: 0 }).power), 0);
          const v = await ask({ title: `Combat damage to ${dp.name}`, message: 'Subtract anything they blocked. Blocked creatures trade damage on your board by hand.', fields: [{ key: 'dmg', type: 'number', label: 'Damage to player', value: total, min: 0 }, ...(isCommanderFormat() ? [{ key: 'cmd', type: 'number', label: 'Of which commander damage', value: cmdPow, min: 0 }] : [])] });
          if (v && (v.dmg || 0) > 0) {
            if (v.cmd) mpSendDamage(def, -v.cmd, { cmdFrom: 'me' });
            if (v.dmg - (v.cmd || 0) > 0) mpSendDamage(def, -(v.dmg - (v.cmd || 0)), {});
          }
        } else {
          const blocks = new Map([...state.blocks].filter(([, att]) => uids.includes(att)));
          resolveCombat('me', uids, Object.fromEntries(uids.map(u => [u, def])), blocks);
        }
      }
    } finally {
      state.aiBusy = false;
    }
    await sleep(450);
    state.attackers.forEach((s, uid) => { const c = cardByUid(uid); if (c) c._atkTapped = false; });
    state.attackers.clear(); state.blocks.clear();
    setPhase('endCombat', { silent: true });
    setPhase('main2');
    mpSendPhase();
  }

  // Generic simultaneous combat-damage resolver (CR 510). First strike is folded into a
  // single step for pace; deathtouch, trample, lifelink, infect and double strike apply.
  // opts.only: 'att' applies just the attacking player's half (damage to attackers, attacker lifelink);
  // 'def' applies just the defending half (damage to the defender and blockers, blocker lifelink).
  // In multiplayer each client resolves the half it owns so nothing is applied twice.
  function resolveCombat(attSeat, attackerUids, targets, blocks, opts = {}) {
    const doAtt = opts.only !== 'def', doDef = opts.only !== 'att';
    let lines = [];
    const byAttacker = {};
    blocks.forEach((att, blk) => { (byAttacker[att] = byAttacker[att] || []).push(blk); });
    attackerUids.forEach(uid => {
      const a = cardByUid(uid);
      if (!a) return;
      const at = typesOf(a);
      const apt = effectivePT(a) || { power: 0, toughness: 0 };
      const mult = at.hasDoubleStrike ? 2 : 1;
      let power = Math.max(0, apt.power) * mult;
      const blockers = (byAttacker[uid] || []).map(cardByUid).filter(Boolean);
      const def = targets[uid];
      const dmgLife = (n) => {
        if (n <= 0 || !P(def)) return;
        if (doAtt && (at.hasLifelink || a.counters.lifelink)) changeLife(attSeat, n, { noCheckpoint: true, silentLog: true });
        if (!doDef) { lines.push(`${nm(a)} hits ${pname(def)} for ${n}`); return; }
        if (/\binfect\b/i.test(a.oracle || '')) { P(def).counters.poison = (P(def).counters.poison || 0) + n; lines.push(`${nm(a)} gives ${pname(def)} ${n} poison`); return; }
        changeLife(def, -n, { noCheckpoint: true, silentLog: true, cmdFrom: a.isCommander ? attSeat : null });
        lines.push(`${nm(a)} hits ${pname(def)} for ${n}`);
      };
      if (!blockers.length) { dmgLife(power); return; }
      // assign lethal damage to blockers in order, rest tramples over
      blockers.forEach(b => {
        const bpt = effectivePT(b) || { power: 0, toughness: 1 };
        const need = (at.hasDeathtouch || a.counters.deathtouch) ? 1 : Math.max(0, bpt.toughness - (b.damage || 0));
        const assign = blockers.length === 1 && !at.hasTrample ? power : Math.min(power, need);
        if (doDef) {
          b.damage = (b.damage || 0) + assign;
          if (assign > 0 && (at.hasDeathtouch || a.counters.deathtouch)) b._deathtouched = true;
        }
        power -= assign;
        if (doAtt && assign > 0 && (at.hasLifelink || a.counters.lifelink)) changeLife(attSeat, assign, { noCheckpoint: true, silentLog: true });
        const bt = typesOf(b);
        const bpow = Math.max(0, bpt.power) * (bt.hasDoubleStrike ? 2 : 1);
        if (doAtt) {
          a.damage = (a.damage || 0) + bpow;
          if (bpow > 0 && (bt.hasDeathtouch || b.counters.deathtouch)) a._deathtouched = true;
        }
        if (doDef && bpow > 0 && (bt.hasLifelink || b.counters.lifelink)) { const bl = findCard(b.uid); if (bl) changeLife(bl.seat, bpow, { noCheckpoint: true, silentLog: true }); }
        lines.push(`${nm(b)} blocks ${nm(a)}`);
      });
      if (power > 0 && at.hasTrample) dmgLife(power);
    });
    playAudioSound('combat_hit');
    if (lines.length) advise(lines.join(' · ') + '.', 'warning', '510.1');
    requestRender();
    checkStateBasedActions();
  }

  // ── Blocking an AI attack ─────────────────────────────────
  let blockResolver = null;
  function handleBlockClick(uid, seat) {
    const inc = state.incoming;
    const c = cardByUid(uid);
    if (!c) return;
    if (seat === 'me') {
      if (state.blocks.has(uid)) { state.blocks.delete(uid); state.pendingBlocker = null; requestRender(); return; }
      if (!typesOf(c).isCreature || c.tapped) { toast('Only untapped creatures can block.', 'warn', '509.1'); return; }
      state.pendingBlocker = uid;
      $$('.card.pending-block').forEach(n => n.classList.remove('pending-block'));
      $$(`.card[data-uid="${CSS.escape(uid)}"]`).forEach(n => n.classList.add('pending-block'));
      return;
    }
    if (seat === inc.seat && inc.attackers.includes(uid)) {
      const blk = state.pendingBlocker;
      if (!blk) { toast('Select one of your untapped creatures first, then the attacker.', 'info'); return; }
      const bc = cardByUid(blk), at = typesOf(c), bt = typesOf(bc);
      if (at.hasFlying && !bt.hasFlying && !bt.hasReach && !rulesGate(false, `${escapeHtml(c.name)} has flying — it can only be blocked by creatures with flying or reach.`, '509.1')) return;
      state.blocks.set(blk, uid);
      state.pendingBlocker = null;
      $$('.card.pending-block').forEach(n => n.classList.remove('pending-block'));
      playAudioSound('card_play');
      requestRender();
    }
  }
  function confirmBlocks() {
    if (blockResolver) { const r = blockResolver; blockResolver = null; r(); }
  }

  // ════════════════════════════════════════════════════════════
  //  AI OPPONENTS
  // ════════════════════════════════════════════════════════════
  function aiDifficulty() { const s = $('#ai-diff-select'); return s ? s.value : 'tactical'; }
  function aiManaSources(p) {
    return p.zones.battlefield.filter(c => !c.tapped && (typesOf(c).isLand || (/add \{/i.test(c.oracle || '') && typesOf(c).isArtifact)));
  }
  function aiTap(p, n) {
    let left = n;
    aiManaSources(p).forEach(c => { if (left > 0) { c.tapped = true; left--; } });
  }
  async function aiCast(seat, c, fromZone) {
    const p = P(seat);
    const tax = fromZone === 'command' ? (p.cmdTax[c.uid] || 0) * 2 : 0;
    aiTap(p, (c.cmc || 0) + tax);
    moveCard(c.uid, seat, 'stack', { silent: true });
    advise(`${pname(seat)} casts ${nm(c)}.`, 'info');
    playAudioSound('spell_cast');
    requestRender();
    await sleep(900);
    if (state.gameOver) return;
    const t = typesOf(c);
    if (t.isInstant || t.isSorcery) { moveCard(c.uid, seat, 'graveyard', { silent: true }); aiResolveSpellText(seat, c); }
    else { moveCard(c.uid, seat, 'battlefield', { silent: true, noTax: true }); }
    requestRender();
    runSBA();
    await sleep(350);
  }
  function aiPickOpponent(seat) {
    const others = state.seats.filter(s => s !== seat && P(s) && !P(s).eliminated);
    if (!others.length) return null;
    others.sort((a, b) => P(a).life - P(b).life || (a === 'me' ? -1 : 1));
    return others[0];
  }
  function aiResolveSpellText(seat, c) {
    const text = (c.oracle || '').toLowerCase();
    const target = aiPickOpponent(seat);
    const dmg = text.match(/deals (\d+) damage to (any target|target player|each opponent|target opponent|target creature or player|target player or planeswalker)/);
    if (dmg && target) {
      const n = parseInt(dmg[1]);
      if (dmg[2] === 'each opponent') state.seats.filter(s => s !== seat && !P(s).eliminated).forEach(s => changeLife(s, -n, { noCheckpoint: true }));
      else changeLife(target, -n, { noCheckpoint: true });
      return;
    }
    if (/destroy target creature|exile target creature/.test(text) && target) {
      const victims = P(target).zones.battlefield.filter(x => typesOf(x).isCreature).sort((a, b) => ((effectivePT(b) || {}).power || 0) - ((effectivePT(a) || {}).power || 0));
      if (victims[0]) { moveCard(victims[0].uid, target, text.includes('exile target') ? 'exile' : 'graveyard', { silent: true }); advise(`${nm(c)} removes ${nm(victims[0])}.`, 'warning'); }
      return;
    }
    const draw = text.match(/draw (a|two|three|four) cards?/);
    if (draw) drawCard(seat, { a: 1, two: 2, three: 3, four: 4 }[draw[1]], { noCheckpoint: true });
    const gain = text.match(/you gain (\d+) life/);
    if (gain) changeLife(seat, parseInt(gain[1]), { noCheckpoint: true });
  }
  async function aiMainPhase(seat, allowLand) {
    const p = P(seat);
    if (allowLand && p.landsThisTurn < 1) {
      const land = p.zones.hand.find(c => typesOf(c).isLand);
      if (land) {
        p.landsThisTurn++;
        moveCard(land.uid, seat, 'battlefield', { silent: true });
        advise(`${pname(seat)} plays ${nm(land)}.`, 'log');
        playAudioSound('land_play');
        requestRender();
        await sleep(650);
      }
    }
    for (let guard = 0; guard < 8; guard++) {
      if (state.gameOver) return;
      const mana = aiManaSources(p).length;
      const cmd = p.zones.command[0];
      if (cmd && (cmd.cmc || 0) + (p.cmdTax[cmd.uid] || 0) * 2 <= mana) { await aiCast(seat, cmd, 'command'); continue; }
      const castable = p.zones.hand.filter(c => !typesOf(c).isLand && (c.cmc || 0) <= mana)
        .sort((a, b) => (b.cmc || 0) - (a.cmc || 0) || (typesOf(b).isCreature ? 1 : 0) - (typesOf(a).isCreature ? 1 : 0));
      if (!castable.length) break;
      await aiCast(seat, castable[0], 'hand');
    }
  }
  function canBlock(blocker, attacker) {
    const bt = typesOf(blocker), at = typesOf(attacker);
    if (!bt.isCreature || blocker.tapped) return false;
    if (at.hasFlying && !bt.hasFlying && !bt.hasReach) return false;
    return true;
  }
  function aiChooseBlocks(defSeat, attackerUids, attSeat) {
    const blocks = new Map();
    const dp = P(defSeat);
    if (aiDifficulty() === 'goldfish') return blocks;
    const avail = dp.zones.battlefield.filter(c => typesOf(c).isCreature && !c.tapped);
    const attackers = attackerUids.map(cardByUid).filter(Boolean).sort((a, b) => ((effectivePT(b) || {}).power || 0) - ((effectivePT(a) || {}).power || 0));
    let incoming = attackers.reduce((s, a) => s + Math.max(0, (effectivePT(a) || {}).power || 0), 0);
    attackers.forEach(a => {
      const apt = effectivePT(a) || { power: 0, toughness: 0 };
      const cands = avail.filter(b => !blocks.has(b.uid) && canBlock(b, a));
      const good = cands.find(b => { const bp = effectivePT(b) || { power: 0, toughness: 0 }; return bp.power >= apt.toughness && bp.toughness > apt.power; })
        || cands.find(b => { const bp = effectivePT(b) || { power: 0, toughness: 0 }; return bp.toughness > apt.power; })
        || (incoming >= dp.life ? cands.sort((x, y) => ((effectivePT(x) || {}).power || 0) - ((effectivePT(y) || {}).power || 0))[0] : null);
      if (good) { blocks.set(good.uid, a.uid); incoming -= Math.max(0, apt.power); }
    });
    return blocks;
  }
  function aiChooseAttackers(seat, def) {
    const p = P(seat), dp = P(def);
    const diff = aiDifficulty();
    if (diff === 'goldfish') return [];
    const mine = p.zones.battlefield.filter(c => { const t = typesOf(c); return t.isCreature && !c.tapped && !c.sick && !t.hasDefender && (effectivePT(c) || {}).power > 0; });
    const blockers = dp.zones.battlefield.filter(c => typesOf(c).isCreature && !c.tapped);
    const total = mine.reduce((s, c) => s + (effectivePT(c) || {}).power, 0);
    if (total >= dp.life) return mine.map(c => c.uid);                 // lethal: alpha strike
    if (diff === 'pro' && blockers.length <= mine.length) return mine.map(c => c.uid);
    return mine.filter(a => {
      const apt = effectivePT(a);
      return !blockers.some(b => { if (!canBlock(b, a)) return false; const bp = effectivePT(b) || { power: 0, toughness: 0 }; return bp.power >= apt.toughness && bp.toughness > apt.power; });
    }).map(c => c.uid);
  }

  async function runAITurn(seat) {
    const p = P(seat);
    if (!p || p.eliminated || state.gameOver) return;
    state.aiBusy = true;
    state.activeSeat = seat;
    try {
      advise(`<strong>Turn ${state.turn} — ${pname(seat)}.</strong>`, 'warning');
      turnBanner(`${p.name}'s turn`);
      setPhase('untap', { silent: true });
      p.zones.battlefield.forEach(c => { if (!c.doesntUntap) c.tapped = false; c.sick = false; });
      p.landsThisTurn = 0;
      requestRender();
      await sleep(500);
      setPhase('draw', { silent: true });
      const skip = state.turn === 1 && state.firstSeat === seat && state.seats.length === 2;
      if (!skip) drawCard(seat, 1, { noCheckpoint: true });
      if (p.eliminated || state.gameOver) return;
      await sleep(450);
      setPhase('main1');
      await aiMainPhase(seat, true);
      if (state.gameOver) return;

      // combat
      const def = aiPickOpponent(seat);
      if (def) {
        const attackers = aiChooseAttackers(seat, def);
        if (attackers.length) {
          setPhase('declareAttackers');
          attackers.forEach(uid => { const c = cardByUid(uid); if (!typesOf(c).hasVigilance) c.tapped = true; });
          const targets = Object.fromEntries(attackers.map(u => [u, def]));
          advise(`${pname(seat)} attacks ${def === 'me' ? 'you' : pname(def)} with ${attackers.length} creature${attackers.length === 1 ? '' : 's'}.`, 'warning', '508.1');
          playAudioSound('combat_hit');
          state.blocks.clear();
          if (def === 'me') {
            state.incoming = { seat, attackers, targets };
            state.pendingBlocker = null;
            state.aiBusy = false;
            setPhase('declareBlockers');
            toast(`${escapeHtml(p.name)} is attacking! Assign blockers, then confirm.`, 'warn', '509.1');
            await new Promise(r => { blockResolver = r; });
            state.aiBusy = true;
          } else {
            requestRender();
            await sleep(700);
            const blocks = aiChooseBlocks(def, attackers, seat);
            blocks.forEach((att, blk) => state.blocks.set(blk, att));
            setPhase('declareBlockers');
            await sleep(900);
          }
          setPhase('combat');
          const blocks = new Map(state.blocks);
          state.incoming = null;
          resolveCombat(seat, attackers, targets, blocks);
          state.blocks.clear();
          await sleep(900);
        }
      }
      if (state.gameOver) return;
      setPhase('main2');
      await aiMainPhase(seat, true);
      setPhase('end', { silent: true });
      cleanupDamage(seat);
      // AI discards down to seven
      while (p.zones.hand.length > 7) { const worst = p.zones.hand.slice().sort((a, b) => (typesOf(a).isLand ? -1 : 0) - (typesOf(b).isLand ? -1 : 0))[0]; moveCard(worst.uid, seat, 'graveyard', { silent: true }); }
      await sleep(350);
    } finally {
      state.aiBusy = false;
      state.incoming = null;
    }
    if (state.gameOver) { requestRender(); return; }
    passTurn();
  }
  async function executeAITurn() { return runAITurn(state.focusOpp); }

  // ════════════════════════════════════════════════════════════
  //  LEFT TOOL DRAWER
  // ════════════════════════════════════════════════════════════
  state.toolOpen = null;
  const tokenUi = { qty: 1, tapped: false, query: '', results: null, loading: false };
  function openTool(tool) {
    if (state.toolOpen === tool) { closeTool(); return; }
    state.toolOpen = tool;
    $$('.rail-btn').forEach(b => b.classList.toggle('active', b.dataset.tool === tool));
    $('#tool-panel').classList.add('open');
    $('#tool-panel').setAttribute('aria-hidden', 'false');
    document.body.classList.add('tool-open');
    renderToolPanel();
    requestRender();
  }
  function closeTool() {
    state.toolOpen = null;
    $$('.rail-btn').forEach(b => b.classList.remove('active'));
    $('#tool-panel').classList.remove('open');
    $('#tool-panel').setAttribute('aria-hidden', 'true');
    document.body.classList.remove('tool-open');
    requestRender();
  }
  function toolSection(body, title) { const s = el('div', 'tp-section'); if (title) s.appendChild(el('div', 'tp-title', title)); body.appendChild(s); return s; }
  function toolButton(parent, label, fn, cls = '') { const b = el('button', 'tp-btn ' + cls, label); b.addEventListener('click', fn); parent.appendChild(b); return b; }

  function renderToolPanel() {
    const tool = state.toolOpen;
    if (!tool) return;
    const titles = { tokens: 'Tokens', counters: 'Counters', dice: 'Dice & coins', library: 'Library', game: 'Game', settings: 'Table settings' };
    $('#tool-panel-title').textContent = titles[tool] || tool;
    const body = $('#tool-panel-body');
    body.textContent = '';
    if (tool === 'tokens') renderTokenTool(body);
    else if (tool === 'counters') renderCounterTool(body);
    else if (tool === 'dice') renderDiceTool(body);
    else if (tool === 'library') renderLibraryTool(body);
    else if (tool === 'game') renderGameTool(body);
    else if (tool === 'settings') renderSettingsTool(body);
  }

  function tokenTile(def) {
    const tile = el('button', 'token-tile');
    const n = createCardEl();
    updateCardEl(n, Object.assign(makeCardShadow(def)), { seat: 'me', zone: 'tool' });
    tile.appendChild(n);
    const cap = el('div', 'token-cap');
    cap.appendChild(el('span', 'tk-name', def.name));
    const pt = def.power != null && def.power !== '' ? `${def.power}/${def.toughness}` : (def.typeLine || '').replace(/^Token\s+/, '').split('—')[0].trim();
    cap.appendChild(el('span', 'tk-pt', pt));
    tile.appendChild(cap);
    tile.title = `${def.name} — ${def.typeLine || ''}${def.oracle ? '\n' + def.oracle : ''}`;
    tile.addEventListener('click', async () => {
      let d = def;
      if (def.needsFetch) d = await fetchTokenById(def.sid) || def;
      if (!state.started) { toast('Start a game first.', 'info'); return; }
      createToken(d, tokenUi.qty, { tapped: tokenUi.tapped });
    });
    return tile;
  }
  function makeCardShadow(def) {
    // a non-registered card object used only for rendering tiles
    return { uid: 'tile', name: def.name, sid: def.sid || null, img: def.img || null, typeLine: def.typeLine || 'Token', oracle: def.oracle || '', manaCost: '', power: def.power, toughness: def.toughness, colors: def.colors || '', isToken: true, hydrated: !!(def.sid || def.img), counters: {}, ptMod: { p: 0, t: 0 }, faces: null, tapped: false, faceDown: false, flipped: false };
  }
  async function fetchTokenById(id) {
    if (cardCache['id:' + id]) return Object.assign({}, cardCache['id:' + id]);
    try {
      const res = await fetch('https://api.scryfall.com/cards/collection', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifiers: [{ id }] }) });
      if (!res.ok) return null;
      const data = await res.json();
      const sc = (data.data || [])[0];
      if (!sc) return null;
      const d = slimScryfall(sc);
      cardCache['id:' + id] = d; persistCache();
      return Object.assign({}, d);
    } catch (e) { return null; }
  }
  function deckTokens() {
    const seen = new Map();
    allMyCards().forEach(c => { if (c.owner === 'me' && c.tokenParts) c.tokenParts.forEach(tp => { if (!seen.has(tp.id) && !/emblem/i.test(tp.typeLine || '')) seen.set(tp.id, tp); }); });
    return [...seen.values()];
  }
  function renderTokenTool(body) {
    const top = toolSection(body);
    const row = el('div', 'tp-row');
    const search = el('input', 'arena-search'); search.placeholder = 'Search all tokens (e.g. Spirit, Treasure)...'; search.value = tokenUi.query;
    let deb;
    search.addEventListener('input', () => { tokenUi.query = search.value; clearTimeout(deb); deb = setTimeout(searchTokens, 380); });
    row.appendChild(search); top.appendChild(row);
    const opts = el('div', 'tp-row tp-opts');
    const qtyWrap = el('div', 'num-stepper small');
    const minus = el('button', 'step-btn', '−'), plus = el('button', 'step-btn', '+');
    const qty = el('span', 'step-val', String(tokenUi.qty));
    minus.addEventListener('click', () => { tokenUi.qty = Math.max(1, tokenUi.qty - 1); qty.textContent = tokenUi.qty; });
    plus.addEventListener('click', () => { tokenUi.qty = Math.min(50, tokenUi.qty + 1); qty.textContent = tokenUi.qty; });
    qtyWrap.appendChild(minus); qtyWrap.appendChild(qty); qtyWrap.appendChild(plus);
    const ql = el('span', 'tp-label', 'Quantity'); opts.appendChild(ql); opts.appendChild(qtyWrap);
    const tl = el('label', 'tp-check'); const tcb = el('input'); tcb.type = 'checkbox'; tcb.checked = tokenUi.tapped; tcb.addEventListener('change', () => { tokenUi.tapped = tcb.checked; });
    tl.appendChild(tcb); tl.appendChild(document.createTextNode(' Enters tapped'));
    opts.appendChild(tl);
    top.appendChild(opts);

    if (tokenUi.query && (tokenUi.results || tokenUi.loading)) {
      const sec = toolSection(body, tokenUi.loading ? 'Searching Scryfall...' : `Results (${tokenUi.results.length})`);
      const grid = el('div', 'token-grid');
      (tokenUi.results || []).forEach(d => grid.appendChild(tokenTile(d)));
      if (tokenUi.results && !tokenUi.results.length) sec.appendChild(el('div', 'tp-empty', 'No tokens found — try the custom token form below.'));
      sec.appendChild(grid);
    }
    const dt = deckTokens();
    if (dt.length) {
      const sec = toolSection(body, 'Made by your deck');
      const grid = el('div', 'token-grid');
      dt.forEach(tp => grid.appendChild(tokenTile({ name: tp.name, sid: tp.id, typeLine: tp.typeLine, needsFetch: true })));
      sec.appendChild(grid);
    }
    const common = toolSection(body, 'Common tokens');
    const grid = el('div', 'token-grid');
    TOKEN_PRESETS.forEach(d => grid.appendChild(tokenTile(d)));
    common.appendChild(grid);

    const custom = toolSection(body, 'Custom token');
    const form = el('div', 'tp-form');
    form.innerHTML = `
      <input class="arena-search" data-f="name" placeholder="Name (e.g. Golem)" maxlength="40">
      <div class="tp-row"><input class="arena-search" data-f="pt" placeholder="P/T (e.g. 3/3)" maxlength="7"><select class="setup-select" data-f="type"><option>Creature</option><option>Artifact Creature</option><option>Artifact</option><option>Enchantment</option><option>Enchantment Creature</option></select></div>
      <div class="tp-row color-pick">${['W', 'U', 'B', 'R', 'G', 'C'].map(k => `<button type="button" class="color-dot c-${k}" data-color="${k}" title="${k}"></button>`).join('')}</div>
      <input class="arena-search" data-f="text" placeholder="Abilities (e.g. Flying, vigilance)" maxlength="140">`;
    let color = 'C';
    form.querySelectorAll('.color-dot').forEach(b => b.addEventListener('click', () => { color = b.dataset.color; form.querySelectorAll('.color-dot').forEach(x => x.classList.toggle('on', x === b)); }));
    custom.appendChild(form);
    toolButton(custom, 'Create custom token', () => {
      const name = form.querySelector('[data-f="name"]').value.trim();
      if (!name) { toast('Give the token a name.', 'info'); return; }
      const pt = form.querySelector('[data-f="pt"]').value.trim();
      const m = pt.match(/^(-?\d+|\*)\s*\/\s*(-?\d+|\*)$/);
      const type = form.querySelector('[data-f="type"]').value;
      createToken({ name, typeLine: `Token ${type}`, power: m ? (parseInt(m[1]) || 0) : null, toughness: m ? (parseInt(m[2]) || 0) : null, oracle: form.querySelector('[data-f="text"]').value.trim(), colors: color }, tokenUi.qty, { tapped: tokenUi.tapped });
    }, 'primary');
  }
  async function searchTokens() {
    const q = tokenUi.query.trim();
    if (!q) { tokenUi.results = null; renderToolPanel(); return; }
    tokenUi.loading = true; renderToolPanel();
    const input = $('#tool-panel-body input.arena-search');
    try {
      const res = await fetch(`https://api.scryfall.com/cards/search?q=${encodeURIComponent('t:token ' + q)}&unique=art&order=name`);
      const data = res.ok ? await res.json() : { data: [] };
      tokenUi.results = (data.data || []).slice(0, 30).map(slimScryfall);
    } catch (e) {
      // offline: fall back to matching presets so the drawer still works
      tokenUi.results = TOKEN_PRESETS.filter(t => (t.name + t.typeLine).toLowerCase().includes(q.toLowerCase()));
    }
    tokenUi.loading = false;
    renderToolPanel();
    const again = $('#tool-panel-body input.arena-search'); if (again && input) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
  }

  function renderCounterTool(body) {
    const s = toolSection(body, 'Counter brush');
    s.appendChild(el('p', 'tp-help', 'Pick a counter, then click permanents to add it. Right-click removes one, Shift-click adds five. Press Esc when done.'));
    const grid = el('div', 'counter-grid');
    COUNTER_TYPES.forEach(t => {
      const b = el('button', 'counter-pick' + (state.mode2 && state.mode2.kind === 'counter' && state.mode2.key === t.key ? ' on' : ''));
      b.style.setProperty('--cc', t.color);
      b.appendChild(el('span', 'cp-dot'));
      b.appendChild(el('span', '', t.label));
      b.addEventListener('click', () => { setMode({ kind: 'counter', key: t.key }); renderToolPanel(); });
      grid.appendChild(b);
    });
    s.appendChild(grid);
    const bulk = toolSection(body, 'Bulk');
    toolButton(bulk, '+1/+1 on each creature you control', () => { checkpoint('Bulk +1/+1'); me().zones.battlefield.filter(c => typesOf(c).isCreature).forEach(c => addCounter(c.uid, '+1/+1', 1, true)); log('Put a +1/+1 counter on each creature you control.'); playAudioSound('counter'); });
    toolButton(bulk, 'Proliferate (everything you have counters on)', () => { checkpoint('Proliferate'); me().zones.battlefield.forEach(c => Object.keys(c.counters).forEach(k => { if (k !== '-1/-1') c.counters[k]++; })); Object.keys(me().counters).forEach(k => { if (k !== 'poison') me().counters[k]++; }); opponents().forEach(o => { if (!o.isRemote && o.counters.poison) o.counters.poison++; }); log('You proliferated.'); playAudioSound('counter'); requestRender(); runSBA(); });
    toolButton(bulk, 'Remove all counters from selected', () => { checkpoint('Clear counters'); state.selection.forEach(u => { const c = cardByUid(u); if (c) c.counters = {}; }); requestRender(); });
    const pl = toolSection(body, 'Your counters');
    PLAYER_COUNTERS.forEach(pc => {
      const row = el('div', 'tp-row counter-row');
      row.appendChild(el('span', 'tp-label', pc.label));
      const st = el('div', 'num-stepper small');
      const mi = el('button', 'step-btn', '−'), va = el('span', 'step-val', String(me().counters[pc.key] || 0)), pl2 = el('button', 'step-btn', '+');
      mi.addEventListener('click', () => { addPlayerCounter('me', pc.key, -1); va.textContent = me().counters[pc.key] || 0; });
      pl2.addEventListener('click', () => { addPlayerCounter('me', pc.key, 1); va.textContent = me().counters[pc.key] || 0; });
      st.appendChild(mi); st.appendChild(va); st.appendChild(pl2);
      row.appendChild(st); pl.appendChild(row);
    });
  }

  function rollDie(sides) {
    const result = Math.floor(Math.random() * sides) + 1;
    const label = sides === 2 ? (result === 1 ? 'Heads' : 'Tails') : String(result);
    advise(`${sides === 2 ? 'Coin flip' : `Rolled d${sides}`}: <strong>${label}</strong>`, 'info');
    const f = $('#dice-flash');
    f.innerHTML = `<div class="df-kicker">${sides === 2 ? 'Coin flip' : 'd' + sides}</div><div class="df-val">${label}</div>`;
    f.classList.remove('show'); void f.offsetWidth; f.classList.add('show');
    playAudioSound('dice');
    mpSend('roll', { sides, result: label });
    return result;
  }
  function renderDiceTool(body) {
    const s = toolSection(body, 'Roll');
    const grid = el('div', 'dice-grid');
    [[2, 'Coin'], [4, 'd4'], [6, 'd6'], [8, 'd8'], [10, 'd10'], [12, 'd12'], [20, 'd20'], [100, 'd100']].forEach(([n, l]) => { const b = el('button', 'die-btn', l); b.addEventListener('click', () => rollDie(n)); grid.appendChild(b); });
    s.appendChild(grid);
    toolButton(s, 'Custom die...', () => askNumber('Sides', 6, 'Number of sides', 2, 1000).then(n => n && rollDie(n)));
    toolButton(s, 'Random opponent', () => { const alive = opponents().filter(o => !o.eliminated); if (!alive.length) return; const o = alive[Math.floor(Math.random() * alive.length)]; advise(`Random opponent: <strong>${escapeHtml(o.name)}</strong>`, 'info'); toast(`Random opponent: ${escapeHtml(o.name)}`, 'info'); });
  }
  function renderLibraryTool(body) {
    const s = toolSection(body, `Your library · ${me().zones.library.length} cards`);
    const grid = el('div', 'tp-grid2');
    pileMenu('me', 'library').filter(it => it && !it.sep).forEach(it => toolButton(grid, it.label, it.fn));
    s.appendChild(grid);
  }
  function renderGameTool(body) {
    const s = toolSection(body, 'This game');
    toolButton(s, 'Untap all your permanents', () => untapAll('me'));
    toolButton(s, 'Clear your arrows', () => clearArrows(true));
    if (isCommanderFormat()) toolButton(s, 'Commander damage table', openCmdMatrixModal);
    toolButton(s, 'Undo last action (Ctrl+Z)', undo);
    const g = toolSection(body, 'Match');
    if (state.mode !== 'mp') toolButton(g, 'Rematch (same decks)', rematch, 'primary');
    toolButton(g, 'New setup', newGame);
    toolButton(g, 'Replay Theater', openReplayModal);
    if (state.mode === 'mp') toolButton(g, 'Concede', async () => { if (await confirmDialog('Concede this game?', 'Your opponents will be told you conceded.', 'Concede')) _mpConcede(); }, 'danger');
    const st = toolSection(body, 'Turn order');
    const ol = el('ol', 'turn-order');
    state.seats.forEach(sk => { const li = el('li', state.activeSeat === sk ? 'on' : '', `${P(sk).name}${sk === 'me' && P(sk).name !== 'You' ? ' (you)' : ''}${P(sk).eliminated ? ' — out' : ''}`); ol.appendChild(li); });
    st.appendChild(ol);
  }
  function renderSettingsTool(body) {
    const s = toolSection(body, 'Gameplay');
    const toggle = (label, key, after) => {
      const row = el('label', 'tp-toggle');
      row.appendChild(el('span', '', label));
      const cb = el('input'); cb.type = 'checkbox'; cb.checked = !!settings[key];
      cb.addEventListener('change', () => { settings[key] = cb.checked; saveSettings(); if (after) after(); requestRender(); });
      row.appendChild(cb); s.appendChild(row);
    };
    const rm = el('label', 'tp-toggle');
    rm.appendChild(el('span', '', 'Rules assistance'));
    const sel = el('select', 'setup-select');
    [['assist', 'Assist — warn'], ['strict', 'Strict — block'], ['off', 'Off — free play']].forEach(([v, l]) => { const o = el('option', '', l); o.value = v; sel.appendChild(o); });
    sel.value = settings.rulesMode;
    sel.addEventListener('change', () => { settings.rulesMode = sel.value; saveSettings(); requestRender(); });
    rm.appendChild(sel); s.appendChild(rm);
    toggle('Untap automatically', 'autoUntap');
    toggle('Draw automatically', 'autoDraw');
    toggle('Automatic state-based actions', 'autoSBA');
    toggle('Click a hand card to play it', 'clickToPlay');
    toggle('Free first mulligan (Commander)', 'freeMulligan');
    const v = toolSection(body, 'Display');
    const sz = el('label', 'tp-toggle col');
    sz.appendChild(el('span', '', 'Card size'));
    const range = el('input'); range.type = 'range'; range.min = '0.75'; range.max = '1.4'; range.step = '0.05'; range.value = settings.cardScale;
    range.addEventListener('input', () => { settings.cardScale = parseFloat(range.value); saveSettings(); requestRender(); });
    sz.appendChild(range); v.appendChild(sz);
    const tog2 = (label, key, after) => { const row = el('label', 'tp-toggle'); row.appendChild(el('span', '', label)); const cb = el('input'); cb.type = 'checkbox'; cb.checked = !!settings[key]; cb.addEventListener('change', () => { settings[key] = cb.checked; saveSettings(); if (after) after(); requestRender(); }); row.appendChild(cb); v.appendChild(row); };
    tog2('Stack identical lands & tokens', 'stackIdentical');
    tog2('Large preview on hover', 'hoverPreview');
    tog2('Ambient particles', 'particles', initCanvas);
    tog2('Sound effects', 'sound');
  }

  function openCmdMatrixModal() {
    const table = $('#cmd-matrix-table');
    const seats = state.seats;
    let html = `<tr><th>Commander of \\ dealt to</th>${seats.map(s => `<th>${escapeHtml(P(s).name)}</th>`).join('')}</tr>`;
    seats.forEach(att => {
      html += `<tr><th>${escapeHtml(P(att).name)}</th>`;
      seats.forEach(def => {
        if (att === def) html += '<td class="na">—</td>';
        else {
          const v = P(def).cmdDamage[att] || 0;
          html += P(def).isRemote ? `<td>${v} / 21</td>` : `<td><input type="number" min="0" max="99" class="cmd-matrix-input" value="${v}" data-att="${att}" data-def="${def}"> / 21</td>`;
        }
      });
      html += '</tr>';
    });
    table.innerHTML = html;
    table.querySelectorAll('input').forEach(inp => inp.addEventListener('change', () => updateCmdMatrix(inp.dataset.att, inp.dataset.def, inp.value)));
    showOverlay('cmd-matrix-modal');
  }
  function updateCmdMatrix(attackerId, defenderId, val) {
    if (attackerId === 'player') attackerId = 'me';
    if (defenderId === 'player') defenderId = 'me';
    const d = P(defenderId);
    if (!d || d.isRemote) return;
    checkpoint('Commander damage');
    const num = Math.max(0, parseInt(val) || 0);
    d.cmdDamage[attackerId] = num;
    if (num >= 21) toast(`Commander damage lethal (${num}/21).`, 'error', '903.10a');
    requestRender(); runSBA();
  }

  // ════════════════════════════════════════════════════════════
  //  KEYBOARD
  // ════════════════════════════════════════════════════════════
  function closeTopModal() {
    if ($('#dialog-modal').classList.contains('open')) {
      hideOverlay('dialog-modal');
      if (dialogResolve) { const r = dialogResolve; dialogResolve = null; r(null); }
      return true;
    }
    for (const id of ['inspect-modal', 'cmd-matrix-modal', 'replay-select-modal', 'mp-lobby-overlay']) {
      const o = document.getElementById(id);
      if (o && o.classList.contains('open')) { o.classList.remove('open'); return true; }
    }
    return false;
  }
  function initKeyboard() {
    if (window._grimoreKeyboardBound) return;
    window._grimoreKeyboardBound = true;
    document.addEventListener('keydown', (e) => {
      const tag = ((e.target || {}).tagName || '').toUpperCase();
      // Escape always closes the topmost modal, even when focus sits in one of its inputs
      if (e.key === 'Escape' && closeTopModal()) { e.preventDefault(); return; }
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable)) return;
      if ($('#dialog-modal').classList.contains('open')) return;
      const k = e.key;
      const hovered = state.hoverUid;
      const targetsOf = () => (state.selection.size ? [...state.selection] : hovered ? [hovered] : []);
      if (k === 'Escape') {
        hideCtxMenu(); hidePreview();
        if (state.mode2) { setMode(null); renderToolPanel(); return; }
        if ($('#inspect-modal').classList.contains('open')) { hideOverlay('inspect-modal'); return; }
        if (state.viewer) { closeViewer(); return; }
        if (state.toolOpen) { closeTool(); return; }
        if ($('#arena-advisor').classList.contains('open')) { toggleAdvisorDrawer(false); return; }
        if (state.selection.size) { state.selection.clear(); requestRender(); }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (k === 'z' || k === 'Z')) { e.preventDefault(); if (!state.aiBusy) undo(); return; }
      if ((e.ctrlKey || e.metaKey) && (k === 'd' || k === 'D')) { e.preventDefault(); drawCard('me'); return; }
      if (!state.started) return;
      if (k === 'F6' || (k === ' ' && !e.ctrlKey && !e.metaKey)) { e.preventDefault(); nextPhase(); return; }
      if (k === ' ' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); endTurn(); return; }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      switch (k.toLowerCase()) {
        case 'd': drawCard('me'); break;
        case 't': { const t = targetsOf().filter(u => { const f = findCard(u); return f && f.zone === 'battlefield'; }); if (t.length) toggleTap(t); break; }
        case 'u': untapAll('me'); break;
        case 's': checkpoint('Shuffle'); shuffleLibrary('me'); break;
        case 'i': if (hovered) inspectCard(hovered); break;
        case 'f': if (hovered) toggleFlip(hovered); break;
        case 'a': if (hovered) { const f = findCard(hovered); if (f) { if (canControl(f.seat)) setMode({ kind: 'arrow', from: { seat: f.seat, uid: hovered } }); else addArrow({ seat: 'me', uid: null }, { seat: f.seat, uid: hovered }); } } break;
        case 'k': openTool('tokens'); break;
        case 'c': openTool('counters'); break;
        case 'l': toggleAdvisorDrawer(); break;
        case 'e': endTurn(); break;
        case '+': case '=': { const t = targetsOf(); if (t.length) { checkpoint('+1/+1'); t.forEach(u => addCounter(u, '+1/+1', 1, true)); playAudioSound('counter'); } break; }
        case '-': case '_': { const t = targetsOf(); if (t.length) { checkpoint('-1/-1'); t.forEach(u => addCounter(u, '-1/-1', 1, true)); playAudioSound('counter'); } break; }
        case 'delete': case 'backspace': { const t = targetsOf().filter(u => { const f = findCard(u); return f && canControl(f.seat) && f.zone !== 'library'; }); if (t.length) { e.preventDefault(); checkpoint('To graveyard'); t.forEach(u => moveCard(u, findCard(u).seat, 'graveyard')); } break; }
        case 'x': { const t = targetsOf().filter(u => { const f = findCard(u); return f && canControl(f.seat); }); if (t.length) { checkpoint('Exile'); t.forEach(u => moveCard(u, findCard(u).seat, 'exile')); } break; }
        case 'h': { const t = targetsOf().filter(u => { const f = findCard(u); return f && canControl(f.seat) && f.zone !== 'hand'; }); if (t.length) { checkpoint('To hand'); t.forEach(u => moveCard(u, 'me', 'hand')); } break; }
        case 'o': if (focusNextOpponent(e.shiftKey ? -1 : 1)) e.preventDefault(); break;
        case '1': case '2': case '3': case '4': case '5': { if (focusOpponentAt(parseInt(k, 10) - 1)) e.preventDefault(); break; }
        case '?': showHelp(); break;
        default: return;
      }
    });
  }

  // Opponents in seat order, skipping anyone already out of the game.
  function liveOpponents() {
    return state.seats.filter(s => s !== 'me' && P(s) && !P(s).eliminated);
  }
  // O / Shift+O cycles the focused (widened) opponent board in a pod.
  function focusNextOpponent(dir) {
    const opps = liveOpponents();
    if (opps.length < 2) return false;
    const i = opps.indexOf(state.focusOpp);
    state.focusOpp = opps[((i < 0 ? 0 : i + dir) % opps.length + opps.length) % opps.length];
    requestRender();
    return true;
  }
  // 1 to 5 focus that opponent, counted left to right as the seats are laid out.
  function focusOpponentAt(n) {
    const opps = state.seats.filter(s => s !== 'me');
    if (liveOpponents().length < 2 || !opps[n] || !P(opps[n]) || P(opps[n]).eliminated || state.focusOpp === opps[n]) return false;
    state.focusOpp = opps[n];
    requestRender();
    return true;
  }

  function showHelp() {
    $('#dialog-title').textContent = 'Table controls';
    const rows = [
      ['Click hand card', 'Play it (lands & permanents to the battlefield, spells to the stack)'],
      ['Drag anywhere', 'Move cards between hand, battlefield rows, piles, command zone and stack'],
      ['Double-click', 'Tap / untap (one card from a stack)'],
      ['Right-click', 'Every option: counters, P/T, transform, attach, arrows, move to zone'],
      ['Click / drag on board', 'Select · Ctrl/Shift-click to add · drag empty space to box-select'],
      ['Space · F6', 'Next step'], ['Ctrl+Space · E', 'End turn'], ['Ctrl+Z', 'Undo'],
      ['D', 'Draw'], ['T', 'Tap selected / hovered'], ['U', 'Untap all'], ['S', 'Shuffle library'],
      ['+ / −', '+1/+1 or −1/−1 counter on selected / hovered'], ['F', 'Transform hovered card'],
      ['A', 'Draw an arrow from the hovered card'], ['I', 'Inspect hovered card'],
      ['H · X · Del', 'Selected to hand · exile · graveyard'], ['K · C · L', 'Tokens · Counters · Log'],
      ['O · Shift+O · 1 to 5', 'Focus the next or previous opponent, or opponent 1 to 5 (pods)'], ['Esc', 'Cancel / close'],
    ];
    const body = $('#dialog-body');
    body.innerHTML = `<div class="help-grid">${rows.map(([k, v]) => `<kbd>${k}</kbd><span>${v}</span>`).join('')}</div>`;
    const foot = $('#dialog-foot'); foot.textContent = '';
    const ok = el('button', 'arena-btn arena-btn-primary', 'Got it');
    ok.addEventListener('click', () => hideOverlay('dialog-modal'));
    foot.appendChild(ok);
    showOverlay('dialog-modal');
  }

  // ── data-act dispatcher ───────────────────────────────────
  function toggleAdvisorDrawer(forceState) {
    const advisor = document.getElementById('arena-advisor');
    const overlay = document.getElementById('advisor-overlay');
    if (!advisor) return;
    const open = forceState !== undefined ? forceState : !advisor.classList.contains('open');
    advisor.classList.toggle('open', open);
    if (overlay) overlay.classList.toggle('open', open);
    if (open) { const dot = document.getElementById('advisor-unread-dot'); if (dot) dot.style.display = 'none'; }
  }
  function runAct(act) {
    const acts = {
      undo: () => { if (!state.aiBusy) undo(); },
      toggleLog: () => toggleAdvisorDrawer(),
      closeLog: () => toggleAdvisorDrawer(false),
      toggleJudge: () => { toggleAdvisorDrawer(true); setTimeout(() => { const i = $('#ai-query-input'); if (i) i.focus(); }, 50); },
      openHelp: showHelp,
      exitToMain,
      closeTool,
      nextPhase, endTurn,
      resolveTop: () => { checkpoint('Resolve'); resolveTopOfStack(); },
      closeViewer,
      closeInspect: () => hideOverlay('inspect-modal'),
      finishScry,
      goUndo: () => { hideOverlay('sandbox-game-over'); undo(); },
      goKeepPlaying: () => { hideOverlay('sandbox-game-over'); state.keepPlaying = true; },
      rematch, newGame,
      cancelMode: () => { setMode(null); renderToolPanel(); },
    };
    if (acts[act]) acts[act]();
  }

  // ════════════════════════════════════════════════════════════
  //  DECKS, SETUP HUB & MATCH LIFECYCLE
  // ════════════════════════════════════════════════════════════
  let loadedDecksList = { user: [], meta: [] };
  state.selectedPlayerDeck = null;
  state.selectedAIDeck = null;
  state.matchMode = 'modern';

  function expandDeck(cards) {
    const out = [];
    (cards || []).forEach(raw => {
      const qty = Math.max(1, Math.min(99, parseInt(raw.qty || raw.quantity || 1) || 1));
      for (let i = 0; i < qty; i++) out.push(raw);
    });
    return out;
  }
  async function fetchDeckCards(deck) {
    if (!deck) return [];
    if (Array.isArray(deck.cards) && deck.cards.length) return deck.cards;
    if (deck.id) {
      try {
        const res = await fetch(`/api/decks/${encodeURIComponent(deck.id)}/cards`, { credentials: 'include' });
        if (res.ok) { const data = await res.json(); return data.cards || (Array.isArray(data) ? data : []); }
      } catch (e) {}
    }
    return [];
  }

  function selectSetupMode(mode) {
    state.matchMode = mode;
    $$('.mode-card').forEach(c => c.classList.toggle('active', c.dataset.format === mode));
    const lifeInput = $('#starting-life-input');
    if (lifeInput) lifeInput.value = (mode === 'edh' || mode === 'pod') ? 40 : 20;
    document.body.classList.toggle('setup-goldfish', mode === 'goldfish');
    if (mode === 'replay') openReplayModal();
    renderDeckGrid('opp', filteredOppDecks(''));
  }
  function switchGameMode(mode) { selectSetupMode(mode); }
  function setMatchFormat(fmt) { selectSetupMode(fmt); }

  async function loadDecks() {
    const playerGrid = $('#player-deck-grid'), oppGrid = $('#opp-deck-grid');
    if (!playerGrid && !oppGrid) return;
    loadedDecksList = { user: [], meta: [] };
    try {
      const metaRes = await fetch('/api/sandbox/ai-meta-decks');
      if (metaRes.ok && (metaRes.headers.get('content-type') || '').includes('application/json')) {
        const metaData = await metaRes.json();
        if (Array.isArray(metaData.decks)) { metaData.decks.forEach(d => { d._isPreset = true; }); loadedDecksList.meta = metaData.decks; }
      }
    } catch (e) { console.warn('Could not load AI meta decks:', e); }
    try {
      const userRes = await fetch('/api/decks', { credentials: 'include' });
      if (userRes.ok && (userRes.headers.get('content-type') || '').includes('application/json')) {
        const userData = await userRes.json();
        const userDecks = userData.decks || (Array.isArray(userData) ? userData : []);
        // Signed out, the server sends other players' public decks: label them and list the starter decks first.
        const community = userData.signedIn === false;
        userDecks.forEach(d => { d._isPreset = false; d._isCommunity = community; });
        loadedDecksList.user = userDecks;
        loadedDecksList.signedIn = !community;
      }
    } catch (e) { console.warn('Could not load user decks:', e); }
    renderDeckGrid('player', playerDeckList());
    renderDeckGrid('opp', filteredOppDecks(''));
    const all = playerDeckList();
    if (all.length && !state.selectedPlayerDeck) selectPlayerDeck(all[0]);
    if (loadedDecksList.meta.length && !state.selectedAIDeck) selectOpponentDeck(loadedDecksList.meta[0]);
  }
  function playerDeckList() {
    return loadedDecksList.signedIn === false ? [...loadedDecksList.meta, ...loadedDecksList.user] : [...loadedDecksList.user, ...loadedDecksList.meta];
  }
  function filteredOppDecks(q) {
    q = (q || '').toLowerCase();
    const wantCmd = state.matchMode === 'edh' || state.matchMode === 'pod';
    const all = [...loadedDecksList.meta, ...loadedDecksList.user];
    const sorted = all.slice().sort((a, b) => ((b.format === 'edh') === wantCmd) - ((a.format === 'edh') === wantCmd));
    return sorted.filter(d => (d.name || d.deck_name || '').toLowerCase().includes(q) || (d.commander || '').toLowerCase().includes(q));
  }
  function renderDeckGrid(target, decksList) {
    const grid = document.getElementById(target === 'player' ? 'player-deck-grid' : 'opp-deck-grid');
    if (!grid) return;
    if (!decksList.length) { grid.innerHTML = '<div class="loading-decks-text">No decks found. Paste a list into Quick import below.</div>'; return; }
    grid.innerHTML = '';
    decksList.forEach(deck => {
      const tile = el('button', 'deck-select-tile' + (deck._isPreset ? ' preset-deck-item' : ''));
      const dName = deck.name || deck.deck_name || 'Unnamed Deck';
      const count = Array.isArray(deck.cards) ? deck.cards.reduce((s, c) => s + (parseInt(c.qty || c.quantity) || 1), 0) : (deck.card_count || deck.cardCount || '?');
      const sel = target === 'player' ? state.selectedPlayerDeck : state.selectedAIDeck;
      if (sel && (sel === deck || (sel.id && sel.id === deck.id))) tile.classList.add(target === 'player' ? 'selected' : 'selected-cyan');
      const left = el('div', 'tile-left');
      left.appendChild(el('div', 'tile-name', dName));
      left.appendChild(el('div', 'tile-meta', `${count} cards · ${(deck.format || 'MTG').toUpperCase()}${deck.archetype ? ' · ' + deck.archetype : ''}`));
      if (deck.commander) left.appendChild(el('div', 'tile-cmd', deck.commander));
      tile.appendChild(left);
      if (deck._isPreset) tile.appendChild(el('span', 'preset-badge', 'Preset'));
      else if (deck._isCommunity) tile.appendChild(el('span', 'preset-badge', 'Community'));
      tile.addEventListener('click', () => target === 'player' ? selectPlayerDeck(deck) : selectOpponentDeck(deck));
      grid.appendChild(tile);
    });
  }
  function selectPlayerDeck(deck) {
    state.selectedPlayerDeck = deck;
    const label = $('#player-selected-label'); if (label) label.textContent = deck.name || deck.deck_name || 'Selected';
    renderDeckGrid('player', playerDeckList().filter(d => (d.name || d.deck_name || '').toLowerCase().includes(($('#player-deck-search') || {}).value ? $('#player-deck-search').value.toLowerCase() : '')));
  }
  function selectOpponentDeck(deck) {
    state.selectedAIDeck = deck;
    const label = $('#opp-selected-label'); if (label) label.textContent = deck.name || deck.deck_name || 'Selected';
    renderDeckGrid('opp', filteredOppDecks(($('#opp-deck-search') || {}).value || ''));
  }
  function filterPlayerDecks(query) {
    const q = (query || '').toLowerCase().trim();
    renderDeckGrid('player', playerDeckList().filter(d => (d.name || d.deck_name || '').toLowerCase().includes(q) || (d.commander || '').toLowerCase().includes(q)));
  }
  function filterOpponentDecks(query) { renderDeckGrid('opp', filteredOppDecks(query)); }

  function splash(msg) { const s = $('#deck-load-splash'); if (msg === false) { s.style.display = 'none'; return; } s.style.display = 'flex'; $('#splash-msg').textContent = msg; }

  async function launchConfiguredMatch() {
    if (state.matchMode === 'replay') { openReplayModal(); return; }
    if (!state.selectedPlayerDeck) { toast('Select a deck first.', 'error'); return; }
    $('#deck-select-panel').style.display = 'none';
    splash(`Loading ${state.selectedPlayerDeck.name || 'your deck'}...`);
    const myCards = await fetchDeckCards(state.selectedPlayerDeck);
    if (!myCards.length) { splash(false); $('#deck-select-panel').style.display = 'flex'; toast('That deck has no cards.', 'error'); return; }
    const oppDecks = [];
    if (state.mode !== 'mp' && state.matchMode !== 'goldfish') {
      const first = state.selectedAIDeck;
      oppDecks.push({ deck: first, cards: await fetchDeckCards(first) });
      if (state.matchMode === 'pod') {
        const pool = loadedDecksList.meta.filter(d => d !== first && d.format === 'edh');
        const fallback = loadedDecksList.meta.filter(d => d !== first);
        for (let i = 0; i < 2; i++) {
          const d = (pool.length ? pool : fallback)[i % Math.max(1, (pool.length ? pool : fallback).length)] || first;
          oppDecks.push({ deck: d, cards: await fetchDeckCards(d) });
        }
      }
    }
    state.lastDeck = { deck: state.selectedPlayerDeck, cards: myCards };
    state.lastOppDecks = oppDecks;
    setupGame();
  }

  function setupGame() {
    const fmt = state.mode === 'mp' ? state.format : state.matchMode;
    state.format = fmt === 'replay' ? 'pod' : fmt;
    const life = parseInt(($('#starting-life-input') || {}).value) || (isCommanderFormat() ? 40 : 20);
    // fresh table
    state.stack = []; state.arrows = []; state.undo = []; state.selection.clear();
    state.attackers.clear(); state.blocks.clear(); state.incoming = null; state.gameOver = false; state.keepPlaying = false;
    state.turn = 1; state.phase = 'main1'; state.phaseIdx = 3; state.started = false;
    const mine = makePlayer('me', me().name && me().name !== 'You' ? me().name : 'You', { life, deckName: state.lastDeck ? (state.lastDeck.deck.name || state.lastDeck.deck.deck_name || '') : '', mpSeat: state.mpMySeat });
    state.players = { me: mine };
    if (state.mode === 'mp') {
      (state._mpRemoteSeats || []).forEach(rs => { state.players[rs.slot] = makePlayer(rs.slot, rs.name, { isRemote: true, life, mpSeat: rs.seat }); });
      state.seats = state._mpOrder.slice();
    } else if (state.matchMode === 'goldfish') {
      state.players.p2 = makePlayer('p2', 'Goldfish', { isDummy: true, life, deckName: 'Practice dummy' });
      state.seats = ['me', 'p2'];
    } else {
      const keys = ['p2', 'p3', 'p4'];
      state.seats = ['me'];
      state.lastOppDecks.forEach((od, i) => {
        const k = keys[i];
        const nm2 = i === 0 ? 'Grim' : ['Vex', 'Mora'][i - 1];
        state.players[k] = makePlayer(k, `${nm2} (AI)`, { isAI: true, life, deckName: od.deck ? (od.deck.name || '') : '' });
        state.seats.push(k);
      });
    }
    state.focusOpp = state.seats.find(s => s !== 'me') || 'p2';
    // libraries
    const build = (seat, cards) => {
      const p = P(seat);
      const expanded = expandDeck(cards);
      let cmdFound = false;
      expanded.forEach(raw => {
        const c = makeCard(raw, seat);
        if (c.isCommander && isCommanderFormat()) { p.zones.command.push(c); cmdFound = true; }
        else { c.isCommander = false; p.zones.library.push(c); }
      });
      p.deckSize = p.zones.library.length;
      shuffleLibrary(seat, true);
    };
    if (state.lastDeck) build('me', state.lastDeck.cards);
    if (state.mode !== 'mp') state.lastOppDecks.forEach((od, i) => build(['p2', 'p3', 'p4'][i], od.cards));
    // who goes first
    if (state.mode !== 'mp') {
      const pick = ($('#first-player-select') || {}).value || 'random';
      state.firstSeat = pick === 'me' ? 'me' : pick === 'opp' ? state.seats[1] : state.seats[Math.floor(Math.random() * state.seats.length)];
      // rotate turn order so it starts with the first player
      const i = state.seats.indexOf(state.firstSeat);
      if (state.matchMode !== 'goldfish') state.seats = state.seats.slice(i).concat(state.seats.slice(0, i));
      else state.firstSeat = 'me';
    }
    state.activeSeat = state.firstSeat;
    // opening hands
    state.seats.forEach(s => { if (!P(s).isRemote && !P(s).isDummy) drawCard(s, 7, { noCheckpoint: true }); });
    $('#advisor-rules-feed').textContent = '';
    advise(`New game — ${state.seats.map(s => escapeHtml(P(s).name)).join(' vs ')}.`, 'success');
    splash(false);
    $('#deck-select-panel').style.display = 'none';
    document.title = `${mine.deckName || 'Play'} — Grimore Play Realm`;
    seatLayoutKey = '';
    requestRender();
    hydrateAll();
    if (me().zones.hand.length) startMulligan(); else beginFirstTurn();
  }

  function rematch() {
    hideOverlay('sandbox-game-over');
    if (!state.lastDeck) { newGame(); return; }
    setupGame();
  }
  async function newGame() {
    hideOverlay('sandbox-game-over');
    if (state.started && !state.gameOver && state.mode !== 'replay' && !(await confirmDialog('Leave this game?', 'The current game will end and you will return to table setup.', 'Leave game'))) return;
    state.started = false;
    $('#deck-select-panel').style.display = 'flex';
    loadDecks();
  }
  function resetState() { state.started = false; state.players = { me: makePlayer('me', 'You'), p2: makePlayer('p2', 'Opponent', { isDummy: true }) }; state.seats = ['me', 'p2']; requestRender(); }

  function parseDecklist(text) {
    const cards = [];
    let section = 'main';
    text.split('\n').forEach(line => {
      const t = line.trim();
      if (!t || t.startsWith('//') || t.startsWith('#')) return;
      if (/^(sideboard|maybeboard|considering)\b/i.test(t)) { section = 'side'; return; }
      if (/^(commander|commanders)\s*:?\s*$/i.test(t)) { section = 'cmd'; return; }
      if (/^(deck|mainboard|main)\s*:?\s*$/i.test(t)) { section = 'main'; return; }
      if (section === 'side') return;
      const m = t.match(/^(\d+)\s*x?\s+(.+)$/i);
      const qty = m ? parseInt(m[1]) : 1;
      // Markers first ("1 Forest (UND) 89 *F*"), so the set and collector number are at the end when stripped.
      let name = (m ? m[2] : t).replace(/\*F\*|\*E\*|\*CMDR\*|\[.*?\]|#\S+/gi, '').trim().replace(/\s*\([A-Za-z0-9]{2,6}\)\s*[\w\u2605-]*\s*$/, '').trim();
      const isCmd = section === 'cmd' || /\*cmdr\*/i.test(t);
      if (name) cards.push({ name, qty, isCommander: isCmd });
    });
    return cards;
  }
  async function importPastedDecklist() {
    const input = $('#deck-import-text');
    if (!input || !input.value.trim()) { toast('Paste a decklist first.', 'info'); return; }
    const cards = parseDecklist(input.value);
    if (!cards.length) { toast('No cards found in that list.', 'error'); return; }
    const total = cards.reduce((s, c) => s + c.qty, 0);
    if (total >= 90 && !cards.some(c => c.isCommander)) cards[0].isCommander = true;
    if (total >= 90 && state.matchMode === 'modern') selectSetupMode('edh');
    state.selectedPlayerDeck = { name: 'Imported deck', cards, format: total >= 90 ? 'edh' : 'modern' };
    await launchConfiguredMatch();
  }

  function skipDeckSelect() {
    $('#deck-select-panel').style.display = 'none';
    state.lastDeck = { deck: { name: 'Empty table' }, cards: [] };
    state.lastOppDecks = [];
    const prev = state.matchMode; state.matchMode = 'goldfish';
    setupGame();
    state.matchMode = prev;
    advise('Empty table — use the Tokens drawer or import a list to start testing.', 'info');
  }
  function exitToMain() { window.location.href = '/'; }

  // ════════════════════════════════════════════════════════════
  //  REPLAY THEATER
  // ════════════════════════════════════════════════════════════
  async function openReplayModal() {
    const modal = $('#replay-select-modal'), list = $('#replay-modal-list');
    if (!modal || !list) return;
    modal.classList.add('open');
    list.innerHTML = '<div class="loading-decks-text">Loading recorded games...</div>';
    try {
      const res = await fetch('/api/sandbox/replays');
      const data = await res.json();
      if (!data.replays || !data.replays.length) { list.innerHTML = '<div class="loading-decks-text">No replays available.</div>'; return; }
      list.innerHTML = '';
      data.replays.forEach(r => {
        const row = el('button', 'replay-row');
        const info = el('div');
        info.appendChild(el('div', 'tile-name', r.title || ''));
        info.appendChild(el('div', 'tile-meta', `${r.channel || ''} · ${r.format || ''} · ${(r.steps || []).length} steps`));
        row.appendChild(info);
        row.appendChild(el('span', 'preset-badge', 'Load'));
        row.addEventListener('click', () => loadReplayMatch(r.id));
        list.appendChild(row);
      });
    } catch (e) { list.innerHTML = '<div class="loading-decks-text">Failed to load replays.</div>'; }
  }
  async function loadReplayMatch(replayId) {
    $('#replay-select-modal').classList.remove('open');
    try {
      const res = await fetch(`/api/sandbox/replays/${encodeURIComponent(replayId)}`);
      const data = await res.json();
      if (!data.replay) return;
      const r = data.replay;
      state.mode = 'replay'; state.matchMode = 'replay';
      state.lastDeck = { deck: { name: r.title }, cards: [] };
      state.lastOppDecks = [];
      state.matchMode = 'goldfish';
      setupGame();
      state.mode = 'replay'; state.gameOver = false;
      hideOverlay('sandbox-game-over');
      const names = (r.players || []).map(p => `${p.name}${p.commander ? ' (' + p.commander + ')' : ''}`);
      state.format = 'pod';
      state.players = { me: makePlayer('me', names[0] || 'Player 1', { life: 40, isDummy: true }) };
      state.seats = ['me'];
      ['p2', 'p3', 'p4'].forEach((k, i) => { if (names[i + 1]) { state.players[k] = makePlayer(k, names[i + 1], { life: 40, isDummy: true }); state.seats.push(k); } });
      state.focusOpp = 'p2'; state.started = true; state.activeSeat = 'me';
      hideOverlay('mulligan-overlay');
      state.replay = { active: true, match: r, stepIdx: 0, autoPlay: false, interval: null };
      $('#youtube-replay-bar').style.display = 'flex'; document.body.classList.add('replay-mode');
      $('#replay-title').textContent = r.title;
      seatLayoutKey = '';
      applyReplayUpTo(0);
      advise(`Loaded replay: <strong>${escapeHtml(r.title)}</strong>.`, 'success');
    } catch (e) { console.error('Replay load error:', e); }
  }
  function applyReplayUpTo(idx) {
    const r = state.replay.match;
    Object.values(state.players).forEach(p => { p.zones = blankZones(); p.life = 40; p.cmdDamage = {}; });
    const key = (pl) => pl === 'p1' || pl === 'player' ? 'me' : pl;
    let text = '';
    r.steps.slice(0, idx + 1).forEach(step => {
      text = step.text || '';
      if (step.action === 'PLAY_LAND' || step.action === 'CAST_SPELL') {
        const seat = key(step.player);
        if (!P(seat)) return;
        const c = makeCard({ name: step.card || step.commander, type_line: step.action === 'PLAY_LAND' ? 'Land' : (step.typeLine || 'Creature') }, seat);
        c.row = step.action === 'PLAY_LAND' ? 'back' : 'front';
        P(seat).zones.battlefield.push(c);
      } else if (step.action === 'CHANGE_LIFE') {
        const seat = key(step.target); if (P(seat)) P(seat).life += step.amount;
      } else if (step.action === 'DEAL_COMMANDER_DAMAGE') {
        const def = key(step.defender), att = key(step.attacker); if (P(def)) P(def).cmdDamage[att] = step.amount;
      }
    });
    $('#replay-step-info').textContent = `Step ${idx + 1} / ${r.steps.length}`;
    $('#replay-step-text').textContent = text;
    if (text) log(`<strong>[Step ${idx + 1}]</strong> ${escapeHtml(text)}`);
    requestRender();
    hydrateAll();
  }
  function replayNextStep() {
    if (!state.replay.active) return;
    if (state.replay.stepIdx < state.replay.match.steps.length - 1) { state.replay.stepIdx++; applyReplayUpTo(state.replay.stepIdx); }
    else { pauseAutoReplay(); toast('Replay complete.', 'success'); }
  }
  function replayPrevStep() { if (state.replay.active && state.replay.stepIdx > 0) { state.replay.stepIdx--; applyReplayUpTo(state.replay.stepIdx); } }
  function toggleReplayAutoPlay() {
    if (!state.replay.active) return;
    if (state.replay.autoPlay) { pauseAutoReplay(); return; }
    state.replay.autoPlay = true;
    $('#btn-replay-play').textContent = 'Pause';
    state.replay.interval = setInterval(replayNextStep, 1800);
  }
  function pauseAutoReplay() { state.replay.autoPlay = false; if (state.replay.interval) clearInterval(state.replay.interval); const b = $('#btn-replay-play'); if (b) b.textContent = 'Auto play'; }
  function closeReplayEngine() { pauseAutoReplay(); state.replay.active = false; $('#youtube-replay-bar').style.display = 'none'; document.body.classList.remove('replay-mode'); state.mode = 'solo'; state.started = false; newGame(); }

  // ════════════════════════════════════════════════════════════
  //  LIVE MULTIPLAYER BRIDGE (multiplayer-client.js ⇄ Arena)
  // ════════════════════════════════════════════════════════════
  function mpSend(kind, data) {
    if (state.mode !== 'mp' || typeof MP === 'undefined' || typeof MP.sendAction !== 'function') return;
    try { MP.sendAction(kind, data); } catch (e) {}
  }
  function mpSendDamage(seatKey, delta, opts = {}) {
    const p = P(seatKey);
    if (!p || !p.isRemote) return;
    mpSend('damage', { target: p.mpSeat, delta: Math.max(-999, Math.min(999, delta | 0)), cmd: !!opts.cmdFrom });
    const plate = document.querySelector(`.plate[data-seat="${seatKey}"] .plate-life`);
    if (plate) floatNumber(plate, delta);
    log(`You ${delta < 0 ? 'dealt' : 'gave'} ${Math.abs(delta)} ${delta < 0 ? (opts.cmdFrom ? 'commander damage to' : 'damage to') : 'life to'} ${escapeHtml(p.name)}.`);
    playAudioSound(delta < 0 ? 'combat_hit' : 'life_gain');
  }
  // ── Multiplayer blocking: attacker asks, defender answers with block pairs ──
  let mpPendingBlocks = null;
  const mpSeatNumOf = (slot) => { const e = Object.entries(state._mpSlotBySeat || {}).find(([, v]) => v === slot); return e ? parseInt(e[0]) : null; };
  function mpRequestBlocks(def, uids) {
    const seatNum = mpSeatNumOf(def);
    if (seatNum == null || typeof MP === 'undefined') return Promise.resolve(null);
    return new Promise(resolve => {
      const id = Math.random().toString(36).slice(2, 10);
      const finish = (val) => { if (!mpPendingBlocks || mpPendingBlocks.id !== id) return; clearTimeout(mpPendingBlocks.timer); mpPendingBlocks = null; state.mpWaitingOn = null; requestRender(); resolve(val); };
      mpPendingBlocks = { id, def, finish, timer: setTimeout(() => { toast(`${escapeHtml(P(def).name)} didn't answer in time — enter the combat damage yourself.`, 'warn'); finish(null); }, 90000) };
      state.mpWaitingOn = `Waiting for ${P(def).name} to declare blockers...`;
      mpSend('attack', { id, target: seatNum, attackers: uids.slice(0, 40) });
      requestRender();
    });
  }
  async function mpDefend(slot, attSeatNum, d) {
    const attackers = (Array.isArray(d.attackers) ? d.attackers.slice(0, 40) : []).map(u => `${attSeatNum}:${str(String(u), 24)}`).filter(u => cardByUid(u));
    const reply = (pairs) => mpSend('blocks', { id: str(String(d.id), 12), to: attSeatNum, pairs });
    if (!attackers.length) { reply([]); return; }
    const targets = Object.fromEntries(attackers.map(u => [u, 'me']));
    state.blocks.clear(); state.pendingBlocker = null;
    state.incoming = { seat: slot, attackers, targets };
    state.phase = 'declareBlockers';
    playAudioSound('combat_hit');
    toast(`${escapeHtml(P(slot).name)} is attacking you with ${attackers.length} creature${attackers.length === 1 ? '' : 's'}! Assign blockers, then confirm.`, 'warn', '509.1');
    requestRender();
    await new Promise(r => { blockResolver = r; });
    const blocks = new Map([...state.blocks].filter(([blk, att]) => attackers.includes(att) && cardByUid(blk)));
    state.incoming = null;
    reply([...blocks].map(([blk, att]) => [blk, att.slice(att.indexOf(':') + 1)]));
    resolveCombat(slot, attackers, targets, blocks, { only: 'def' });
    state.blocks.clear();
    requestRender();
  }
  function mpSendPhase() { if (state.mode === 'mp' && isMyTurn()) mpSend('phase', { phase: state.phase, turn: state.turn }); }
  const localKeyForSeat = (seatNum) => seatNum === state.mpMySeat ? 'me' : state._mpSlotBySeat[seatNum];

  function _mpBegin(opts) {
    const seats = ((opts && opts.seats) || []).slice().sort((a, b) => a.seat - b.seat);
    state.mode = 'mp';
    state.mpMySeat = opts && opts.mySeat;
    const fmt = opts && opts.format;
    state.format = fmt === 'modern' ? 'modern' : fmt === 'edh' ? 'edh' : 'pod';
    state.matchMode = state.format;
    state._mpSlotBySeat = {};
    state._mpRemoteSeats = [];
    let k = 2;
    seats.forEach(s => {
      if (s.seat === state.mpMySeat) return;
      const slot = 'p' + (k++);
      state._mpSlotBySeat[s.seat] = slot;
      state._mpRemoteSeats.push({ slot, seat: s.seat, name: String(s.name || 'Player').slice(0, 24) });
    });
    const myName = (seats.find(s => s.seat === state.mpMySeat) || {}).name;
    if (myName) me().name = String(myName).slice(0, 24);
    state._mpOrder = seats.map(s => s.seat === state.mpMySeat ? 'me' : state._mpSlotBySeat[s.seat]);
    state.firstSeat = state._mpOrder[0];
    document.body.classList.add('mp-mode');
    selectSetupMode(state.format);
    $('#deck-select-panel').style.display = 'flex';
    advise('Live pod connected. Pick your deck — boards sync in real time.', 'info');
  }

  function wireCard(c) {
    if (c.faceDown) return { u: c.uid, fd: 1, r: c.row, tp: c.tapped ? 1 : 0, c: c.counters, a: c.attachedTo, d: c.damage || 0 };
    const o = { u: c.uid, n: c.name, r: c.row };
    if (c.sid) o.s = c.sid;
    if (c.typeLine) o.tl = c.typeLine.slice(0, 80);
    if (c.power != null) { o.p = c.power; o.t = c.toughness; }
    if (c.loyalty != null) o.l = c.loyalty;
    if (c.tapped) o.tp = 1;
    if (c.flipped) o.fl = 1;
    if (Object.keys(c.counters).length) o.c = c.counters;
    if (c.ptMod.p || c.ptMod.t) o.pm = [c.ptMod.p, c.ptMod.t];
    if (c.damage) o.d = c.damage;
    if (c.attachedTo) o.a = c.attachedTo;
    if (c.isToken) { o.k = 1; if (!c.sid && c.oracle) o.o = c.oracle.slice(0, 120); }
    if (c.isCommander) o.cm = 1;
    if (c.sick) o.sk = 1;
    if (c.note) o.nt = c.note.slice(0, 60);
    if (c.colors) o.cl = String(c.colors).slice(0, 1);
    if (c.faces && c.faces[1] && c.flipped) { o.fn = c.faces[1].name; o.ftl = (c.faces[1].typeLine || '').slice(0, 80); }
    return o;
  }
  function _mpGetSnapshot() {
    const m = me();
    const seatOf = (k) => k === 'me' ? state.mpMySeat : (P(k) ? P(k).mpSeat : null);
    return {
      v: 2,
      life: m.life,
      counters: m.counters,
      poison: m.counters.poison || 0,
      cmdDamage: Object.fromEntries(Object.entries(m.cmdDamage).map(([k, v]) => [seatOf(k), v])),
      monarch: m.monarch ? 1 : 0,
      commander: m.zones.command[0] ? m.zones.command[0].name : null,
      deckName: (m.deckName || '').slice(0, 40),
      handCount: m.zones.hand.length,
      libraryCount: m.zones.library.length,
      graveyardCount: m.zones.graveyard.length,
      turn: state.turn,
      phase: state.phase,
      active: seatOf(state.activeSeat),
      battlefield: m.zones.battlefield.slice(0, 150).map(wireCard),
      graveyard: m.zones.graveyard.slice(-60).map(wireCard),
      exile: m.zones.exile.slice(-40).map(c => wireCard(c)),
      command: m.zones.command.map(c => Object.assign(wireCard(c), { tax: m.cmdTax[c.uid] || 0 })),
      stack: state.stack.filter(s => s.controller === 'me').map(s => wireCard(s.card)),
      attackers: [...state.attackers.entries()].map(([u, t]) => ({ u, ts: seatOf(t) })),
      arrows: state.arrows.filter(a => a.from.seat === 'me').slice(0, 30).map(a => ({ fu: a.from.uid, tu: a.to.uid, ts: seatOf(a.to.seat), tw: a.to.uid && findCard(a.to.uid) ? seatOf(findCard(a.to.uid).seat) : seatOf(a.to.seat), col: a.color })),
    };
  }

  const str = (v, n) => typeof v === 'string' ? v.slice(0, n) : '';
  const int = (v, lo = -999, hi = 9999) => { const x = parseInt(v); return Number.isFinite(x) ? clamp(x, lo, hi) : 0; };
  function readCounters(obj) {
    const out = {};
    if (obj && typeof obj === 'object') Object.entries(obj).slice(0, 12).forEach(([k, v]) => { const key = str(k, 18); if (key) out[key] = int(v, 0, 999); });
    return out;
  }
  function readCard(w, seatNum, slot) {
    if (!w || typeof w !== 'object') return null;
    const uid = `${seatNum}:${str(String(w.u), 24)}`;
    const c = {
      uid, owner: slot, name: w.fd ? 'Face-down card' : (str(w.n, 120) || 'Card'),
      sid: UUID_RE.test(w.s || '') ? w.s : null, img: null, imgBack: null,
      typeLine: str(w.tl, 80), oracle: str(w.o, 120), manaCost: '', cmc: 0,
      power: w.p != null ? int(w.p) : null, toughness: w.t != null ? int(w.t) : null, loyalty: w.l != null ? int(w.l) : null,
      colors: str(w.cl, 1), faces: w.fn ? [null, { name: str(w.fn, 120), typeLine: str(w.ftl, 80), power: null, toughness: null }] : null,
      tokenParts: null, isToken: !!w.k, isCommander: !!w.cm,
      tapped: !!w.tp, faceDown: !!w.fd, flipped: !!w.fl,
      counters: readCounters(w.c), ptMod: Array.isArray(w.pm) ? { p: int(w.pm[0]), t: int(w.pm[1]) } : { p: 0, t: 0 },
      damage: int(w.d, 0, 999), row: w.r === 'back' ? 'back' : 'front',
      attachedTo: w.a ? `${seatNum}:${str(String(w.a), 24)}` : null, sick: !!w.sk, note: str(w.nt, 60), doesntUntap: false, hydrated: true,
    };
    if (c.faces && !c.faces[0]) c.faces[0] = { name: c.name, typeLine: c.typeLine };
    return c;
  }
  function _mpApplyRemote(seat, snap) {
    if (!snap || typeof snap !== 'object' || !state._mpSlotBySeat) return;
    const slot = state._mpSlotBySeat[seat];
    if (!slot || !P(slot)) return;
    const p = P(slot);
    const list = (arr, n) => Array.isArray(arr) ? arr.slice(0, n).map(w => readCard(w, seat, slot)).filter(Boolean) : [];
    p.life = typeof snap.life === 'number' ? int(snap.life) : p.life;
    p.counters = readCounters(snap.counters || (snap.poison ? { poison: snap.poison } : {}));
    p.cmdDamage = {};
    if (snap.cmdDamage && typeof snap.cmdDamage === 'object') Object.entries(snap.cmdDamage).forEach(([sn, v]) => { const k = localKeyForSeat(parseInt(sn)); if (k) p.cmdDamage[k] = int(v, 0, 999); });
    p.monarch = !!snap.monarch;
    p.handCount = int(snap.handCount, 0, 999);
    p.libraryCount = int(snap.libraryCount, 0, 999);
    p.deckName = str(snap.deckName, 40);
    p.phase = PHASE_ORDER.includes(snap.phase) ? snap.phase : p.phase;
    p.zones.battlefield = list(snap.battlefield, 150);
    p.zones.graveyard = list(snap.graveyard, 60);
    p.zones.exile = list(snap.exile, 40);
    p.zones.command = list(snap.command, 4);
    p.cmdTax = {};
    if (Array.isArray(snap.command)) snap.command.slice(0, 4).forEach(w => { if (w && w.u) p.cmdTax[`${seat}:${str(String(w.u), 24)}`] = int(w.tax, 0, 50); });
    // their spells on the stack
    state.stack = state.stack.filter(s => s.controller !== slot).concat(list(snap.stack, 10).map(c => ({ id: 'r' + c.uid, card: c, controller: slot })));
    // their attacks and arrows
    p.attacking = Array.isArray(snap.attackers) ? snap.attackers.slice(0, 60).map(a => ({ uid: `${seat}:${str(String(a.u), 24)}`, target: localKeyForSeat(parseInt(a.ts)) })).filter(a => a.target) : [];
    state.arrows = state.arrows.filter(a => a.from.seat !== slot);
    if (Array.isArray(snap.arrows)) snap.arrows.slice(0, 30).forEach((a, i) => {
      const toKey = localKeyForSeat(parseInt(a.ts));
      const ownerKey = localKeyForSeat(parseInt(a.tw));
      if (!toKey && !ownerKey) return;
      let toUid = null;
      if (a.tu) { const raw = str(String(a.tu), 40); toUid = ownerKey === 'me' ? raw.replace(/^\d+:/, '') : (raw.includes(':') ? raw : `${a.tw}:${raw}`); }
      state.arrows.push({ id: `r${seat}-${i}`, from: { seat: slot, uid: a.fu ? `${seat}:${str(String(a.fu), 24)}` : null }, to: { seat: toKey || ownerKey, uid: toUid }, color: ['violet', 'gold', 'red', 'cyan'].includes(a.col) ? a.col : 'violet' });
    });
    // turn fallback: trust the active player's own view of the turn
    if (snap.active === seat && state.activeSeat !== slot && int(snap.turn) >= state.turn && state.started) { state.activeSeat = slot; state.turn = int(snap.turn); }
    requestRender();
  }

  // A seat leaves the live game for good (concession, left the pod, or never came back).
  // Every client marks it out; if it was that seat's turn, the next live seat in turn
  // order picks the turn up itself so the table never stalls on an empty chair.
  function mpSeatOut(slot, why) {
    if (state.mode !== 'mp' || !slot || slot === 'me' || !P(slot)) return;
    eliminate(slot, why);
    if (state.gameOver) return;
    const alive = opponents().filter(o => !o.eliminated);
    if (!alive.length) {
      state.gameOver = true;
      playAudioSound('victory');
      showGameOver('Victory', 'You win', 'Everyone else has left or conceded.');
      return;
    }
    if (state.activeSeat === slot && nextAliveSeat(slot) === 'me') {
      state.turn++;
      mpSend('turn', { active: state.mpMySeat, turn: state.turn });
      startMyTurn();
      toast('Your turn!', 'info');
    }
  }
  function _mpConcede() { if (state.mode !== 'mp' || state.gameOver) return; eliminate('me', 'concession'); }
  function _mpSeatGone(seatNum, reason) {
    if (state.mode !== 'mp') return;
    const slot = state._mpSlotBySeat[parseInt(seatNum)];
    if (!slot) return;
    mpSeatOut(slot, reason === 'timeout' ? 'did not come back' : 'left the game');
  }
  function _mpOnAction(payload) {
    if (!payload || state.mode !== 'mp') return;
    const slot = state._mpSlotBySeat[payload.seat];
    const who = escapeHtml(String(payload.name || (slot && P(slot) ? P(slot).name : 'A player')));
    const d = payload.data || {};
    switch (payload.kind) {
      case 'turn': {
        const key = localKeyForSeat(parseInt(d.active));
        if (!key) return;
        state.turn = Math.max(state.turn, int(d.turn, 1, 9999));
        if (key === 'me') { startMyTurn(); toast('Your turn!', 'info'); }
        else { state.activeSeat = key; state.phase = (P(key).phase && P(key).phase !== 'cleanup') ? P(key).phase : 'untap'; log(`${escapeHtml(P(key).name)}'s turn.`); requestRender(); }
        break;
      }
      case 'phase': {
        if (!slot || !P(slot) || !PHASE_ORDER.includes(d.phase)) break;
        P(slot).phase = d.phase;
        // the phase track follows whoever's turn it is
        if (state.activeSeat === slot) { state.phase = d.phase; requestRender(); }
        break;
      }
      case 'damage': {
        if (parseInt(d.target) !== state.mpMySeat) return;
        const delta = int(d.delta, -999, 999);
        if (!delta) return;
        changeLife('me', delta, { cmdFrom: d.cmd ? slot : null, silentLog: true });
        advise(`${who} ${delta < 0 ? `dealt you ${-delta} ${d.cmd ? 'commander ' : ''}damage` : `gave you ${delta} life`}.`, delta < 0 ? 'warning' : 'info');
        toast(`${who}: ${delta < 0 ? -delta + (d.cmd ? ' commander' : '') + ' damage to you' : '+' + delta + ' life'}`, delta < 0 ? 'warn' : 'info', null, [{ label: 'Undo', fn: undo }]);
        break;
      }
      case 'roll': advise(`${who} rolled ${escapeHtml(String(d.sides === 2 ? 'a coin' : 'd' + int(d.sides, 2, 1000)))}: <strong>${escapeHtml(str(String(d.result), 12))}</strong>`, 'info'); toast(`${who} rolled ${escapeHtml(str(String(d.result), 12))}`, 'info'); break;
      case 'reveal': { const names = Array.isArray(d.cards) ? d.cards.slice(0, 20).map(c => escapeHtml(str(c && c.n, 120))) : []; if (names.length) { advise(`${who} revealed: <strong>${names.join(', ')}</strong>`, 'info'); toast(`${who} revealed ${names.length === 1 ? names[0] : names.length + ' cards'}`, 'info'); } break; }
      case 'concede': if (slot) mpSeatOut(slot, ['0 or less life', 'ten poison counters', '21 commander damage'].includes(d.why) ? d.why : 'concession'); break;
      case 'attack': if (slot && parseInt(d.target) === state.mpMySeat) mpDefend(slot, parseInt(payload.seat), d); break;
      case 'blocks': {
        if (parseInt(d.to) !== state.mpMySeat || !mpPendingBlocks || String(d.id) !== mpPendingBlocks.id || slot !== mpPendingBlocks.def) break;
        const map = new Map();
        (Array.isArray(d.pairs) ? d.pairs.slice(0, 40) : []).forEach(pr => {
          if (!Array.isArray(pr)) return;
          const blk = `${payload.seat}:${str(String(pr[0]), 24)}`, att = str(String(pr[1]), 24);
          if (cardByUid(blk) && state.attackers.has(att)) map.set(blk, att);
        });
        mpPendingBlocks.finish(map);
        break;
      }
      default: break;
    }
  }
  // ── Resume after a reload or a closed tab ────────────────
  // Your own cards (hand and library order included) live only in this browser, so the
  // multiplayer client saves them with your seat token and hands them back here on rejoin.
  function _mpExportLocal() {
    if (state.mode !== 'mp' || !state.started) return null;
    return {
      v: 1,
      me: me(),
      stack: state.stack.filter(s => s.controller === 'me'),
      turn: state.turn, phase: state.phase, phaseIdx: state.phaseIdx,
      activeSeat: state.activeSeat, firstSeat: state.firstSeat, myTurnCount: state.myTurnCount,
      nextUid: state.nextUid, gameOver: state.gameOver, format: state.format,
      lastDeck: state.lastDeck,
    };
  }
  function _mpResume(opts, saved, snapshots) {
    _mpBegin(opts);
    if (!saved || saved.v !== 1 || !saved.me || !saved.me.zones) return false; // still picking a deck
    const life = isCommanderFormat() ? 40 : 20;
    const mine = Object.assign(makePlayer('me', me().name || 'You', { life }), saved.me, { id: 'me', mpSeat: state.mpMySeat });
    state.players = { me: mine };
    (state._mpRemoteSeats || []).forEach(rs => { state.players[rs.slot] = makePlayer(rs.slot, rs.name, { isRemote: true, life, mpSeat: rs.seat }); });
    state.seats = state._mpOrder.slice();
    state.stack = Array.isArray(saved.stack) ? saved.stack : [];
    state.arrows = []; state.undo = []; state.selection.clear(); state.attackers.clear(); state.blocks.clear(); state.incoming = null;
    state.turn = int(saved.turn, 1); state.phase = PHASE_ORDER.includes(saved.phase) ? saved.phase : 'main1';
    state.phaseIdx = Math.max(0, PHASE_ORDER.indexOf(state.phase));
    state.activeSeat = state.players[saved.activeSeat] ? saved.activeSeat : state.seats[0];
    state.firstSeat = state.players[saved.firstSeat] ? saved.firstSeat : state.seats[0];
    state.myTurnCount = int(saved.myTurnCount, 0);
    state.nextUid = Math.max(state.nextUid, int(saved.nextUid, 1, 1e9));
    state.gameOver = !!saved.gameOver;
    state.lastDeck = saved.lastDeck || null;
    state.focusOpp = state.seats.find(s => s !== 'me') || 'p2';
    (snapshots || []).forEach(x => { if (x && x.snapshot) _mpApplyRemote(x.seat, x.snapshot); });
    // Whoever is furthest along knows whose turn it is now (it may have passed while you were away).
    const latest = (snapshots || []).map(x => x && x.snapshot).filter(Boolean).sort((a, b) => int(b.turn) - int(a.turn))[0];
    if (latest && int(latest.turn) >= state.turn) {
      const k = localKeyForSeat(parseInt(latest.active));
      if (k && state.players[k]) { state.activeSeat = k; state.turn = int(latest.turn); if (k !== 'me' && PHASE_ORDER.includes(latest.phase)) state.phase = latest.phase; }
    }
    state.started = true;
    splash(false);
    $('#deck-select-panel').style.display = 'none';
    document.title = `${mine.deckName || 'Play'} — Grimore Play Realm`;
    seatLayoutKey = '';
    requestRender();
    hydrateAll();
    advise('Back in your game. Your hand, library and board are as you left them.', 'success');
    return true;
  }

  function _mpNotify(msg, type) { toast(msg, type || 'info'); advise(msg, type === 'error' ? 'error' : type === 'warning' ? 'warning' : 'log'); }

  // ── AI rules judge (Grim) ──────────────────────────────────
  async function askAIAdvisor() {
    const input = $('#ai-query-input');
    if (!input || !input.value.trim()) return;
    const query = input.value.trim();
    input.value = '';
    toggleAdvisorDrawer(true);
    advise(`You asked Grim: "<em>${escapeHtml(query)}</em>"`, 'info');
    const bfCards = me().zones.battlefield.map(c => c.name).join(', ');
    const boardContext = `Player battlefield: [${bfCards || 'empty'}]. Phase: ${state.phase}.`;
    try {
      const res = await fetch('/api/sandbox/ai-advisor', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query, boardState: boardContext }) });
      const data = await res.json();
      if (data.answer) advise(`<strong>Grim:</strong> ${escapeHtml(data.answer)}`, 'success', data.ruleCitation || null);
      else if (data.error) advise(`Grim is unavailable: ${escapeHtml(String(data.error))}`, 'warning');
    } catch (err) { advise('Could not reach Grim right now.', 'error'); }
  }

  // ════════════════════════════════════════════════════════════
  //  BOOT
  // ════════════════════════════════════════════════════════════
  function init() {
    if (state.initialized) return;
    state.initialized = true;
    initCanvas();
    initKeyboard();
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('pointermove', onPointerMove);
    document.addEventListener('pointerup', onPointerUp);
    document.addEventListener('pointercancel', onPointerUp);
    document.addEventListener('click', onClick);
    document.addEventListener('dblclick', onDblClick);
    document.addEventListener('contextmenu', onContextMenu);
    document.addEventListener('mouseover', onMouseOver);
    document.addEventListener('pointerdown', quietPreview, true);
    document.addEventListener('mouseout', onMouseOut);
    document.addEventListener('wheel', (e) => {
      const life = e.target.closest('.plate-life');
      if (!life || !state.started) return;
      e.preventDefault();
      changeLife(life.closest('.plate').dataset.seat, e.deltaY < 0 ? 1 : -1);
    }, { passive: false });
    // long-press = right-click on touch screens (Android also fires a native
    // contextmenu, which cancels our timer so the menu only opens once)
    let lp = null, lpX = 0, lpY = 0;
    document.addEventListener('touchstart', (e) => {
      clearTimeout(lp);
      if (e.touches.length !== 1) return;
      const t = e.touches[0]; lpX = t.clientX; lpY = t.clientY;
      const target = e.target;
      lp = setTimeout(() => {
        lp = null;
        if (dragState && dragState.started) return;
        dragState = null; marqueeState = null;
        suppressClickUntil = Date.now() + 700;
        if (navigator.vibrate) navigator.vibrate(12);
        onContextMenu({ target, clientX: lpX, clientY: lpY, preventDefault() {} });
      }, 480);
    }, { passive: true });
    document.addEventListener('touchmove', (e) => {
      const t = e.touches[0];
      if (lp && t && Math.hypot(t.clientX - lpX, t.clientY - lpY) > 10) { clearTimeout(lp); lp = null; }
    }, { passive: true });
    ['touchend', 'touchcancel'].forEach(ev => document.addEventListener(ev, () => { clearTimeout(lp); lp = null; }, { passive: true }));
    // Only a touch long-press needs the click after it swallowed. A mouse right-click must not: it
    // made the next real click (say, picking the creature for Equip... inside 0.7s) do nothing.
    let lastPointerType = 'mouse';
    document.addEventListener('pointerdown', (e) => { lastPointerType = e.pointerType || 'mouse'; }, true);
    document.addEventListener('contextmenu', () => { clearTimeout(lp); lp = null; if (lastPointerType === 'touch') suppressClickUntil = Math.max(suppressClickUntil, Date.now() + 700); }, true);
    document.addEventListener('click', (e) => { if (Date.now() < suppressClickUntil) return; const m = $('#card-ctx-menu'); if (m && m.style.display === 'block' && !m.contains(e.target)) hideCtxMenu(); }, true);
    $$('.arena-modal-overlay, .fullscreen-overlay').forEach(o => o.addEventListener('click', (e) => { if (e.target === o && o.id !== 'mulligan-overlay' && o.id !== 'scry-overlay' && o.id !== 'sandbox-game-over') o.classList.remove('open'); if (e.target === o && o.id === 'dialog-modal' && dialogResolve) { const r = dialogResolve; dialogResolve = null; r(null); } }));
    // placeholder table behind the setup hub
    state.players = { me: makePlayer('me', 'You'), p2: makePlayer('p2', 'Opponent', { isDummy: true }) };
    state.seats = ['me', 'p2'];
    selectSetupMode('modern');
    requestRender();
    loadDecks();
    advise('Grimore Play Realm ready. Press ? for controls.', 'success');
  }

  return {
    init,
    // setup hub
    selectSetupMode, filterPlayerDecks, filterOpponentDecks, selectPlayerDeck, selectOpponentDeck, launchConfiguredMatch,
    switchGameMode, setMatchFormat, importPastedDecklist, skipDeckSelect, exitToMain, newGame, rematch,
    // drawers
    toggleAdvisorDrawer, openTool, closeTool,
    // turn & phase
    passPhase: nextPhase, nextPhase, endTurn, jumpToPhase, setPhase,
    // life & counters
    changeLife, addCounter, addPlayerCounter, openCmdMatrixModal, updateCmdMatrix,
    // cards & zones
    drawCard: () => drawCard('me'), untapAll: () => untapAll('me'), shuffle: () => shuffleLibrary('me'), resolveTopOfStack,
    openModal, closeModal, filterModalCards, openViewer, closeViewer,
    // tokens & dice
    spawnToken: (def) => createToken({ name: def.name, typeLine: 'Token ' + (def.type || 'Creature'), power: def.pt ? parseInt(def.pt) : null, toughness: def.pt ? parseInt(String(def.pt).split('/')[1]) : null, oracle: def.abilities || '' }, 1),
    toggleTokenSpawner: () => openTool('tokens'), rollDie,
    // judge
    askAIAdvisor,
    // replay
    openReplayModal, loadReplayMatch, replayNextStep, replayPrevStep, toggleReplayAutoPlay, closeReplayEngine,
    // undo
    undo,
    // multiplayer bridge
    _mpBegin, _mpGetSnapshot, _mpApplyRemote, _mpNotify, _mpOnAction, _mpSeatGone, _mpConcede, _mpExportLocal, _mpResume,
    // debug / tests
    _state: () => state, executeAITurn,
  };
})();

// ── Boot ─────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => { Arena.init(); });
