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
  '714.4': 'A Saga whose lore counters reach its final chapter is sacrificed once no chapter ability of it is waiting.',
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
  // Keywords come from the card-text reader when it's loaded: it only counts a keyword the card
  // actually has (not "creatures with flying" or "can't block creatures with flying").
  const CF = (typeof window !== 'undefined' && window.CardFx) || null;
  let kwSet = null;
  if (CF && oracle && !/\n\/\/\n/.test(oracle)) { try { kwSet = new Set(CF.keywordsOf({ _level: card._level || 0, name: card.name || '', oracle: card.oracle || card.text || card.oracle_text || card.oracleText || '', typeLine: card.typeLine || card.type_line || card.type || '' })); } catch (e) { kwSet = null; } }
  const kw = (word) => kwSet ? kwSet.has(word) : new RegExp(`\\b${word}\\b`).test(oracle);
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
    hasDecayed: kw('decayed'),
    hasUndying: kw('undying'),
    hasPersist: kw('persist'),
    hasShroud: kw('shroud'),
    hasHexproof: kw('hexproof'),
    hasInfect: kw('infect'),
    hasWither: kw('wither'),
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
  const FD_CHARS = { name: '', typeLine: 'Creature', power: 2, toughness: 2, oracle: '', manaCost: '', colors: '', cmc: 0, faces: null, flipped: false };
  // split, aftermath, fuse, adventure, omen and flip cards print two halves on one face (CR 709, 715, 702.127, 702.102, 710)
  const halvesCache = new Map();
  function splitHalves(c) {
    if (!c || c.faces || !c.name || c.name.indexOf(' // ') < 0) return null;
    const o = String(c.oracle || ''); if (o.indexOf('\n//\n') < 0) return null;
    const key = c.name + '\u0001' + o + '\u0001' + (c.typeLine || '') + '\u0001' + (c.manaCost || '');
    if (halvesCache.has(key)) return halvesCache.get(key);
    const names = c.name.split(' // '), oras = o.split('\n//\n'), types = String(c.typeLine || '').split(' // '), costs = String(c.manaCost || '').split(' // ');
    let out = null;
    if (names.length === 2 && oras.length === 2) {
      const halves = [0, 1].map(i => ({ name: names[i], oracle: oras[i], typeLine: types[i] || types[0] || '', manaCost: costs.length === 2 ? costs[i] : (i === 0 ? costs[0] : '') }));
      const spellT = (h) => /\b(instant|sorcery)\b/i.test(h.typeLine);
      let layout = null;
      if (/\badventure\b/i.test(halves[1].typeLine)) layout = 'adventure';
      else if (/\bomen\b/i.test(halves[1].typeLine)) layout = 'omen';
      else if (spellT(halves[0]) && spellT(halves[1])) layout = /^aftermath\b/im.test(halves[1].oracle) ? 'aftermath' : /^fuse\b/im.test(halves[0].oracle) ? 'fuse' : 'split';
      else if (!/\broom\b/i.test(halves[0].typeLine) && !spellT(halves[0])) layout = 'flip';
      if (layout) out = { layout, halves };
    }
    halvesCache.set(key, out);
    return out;
  }
  function faceOf(c) {
    let f = c;
    if (c.flipped && c.faces && c.faces[1]) f = Object.assign({}, c, c.faces[1]);
    if (!c.faces && c.name && c.name.indexOf(' // ') >= 0) {
      const hs = splitHalves(c);
      if (hs) {
        const k = c.splitHalf != null ? c.splitHalf : (hs.layout === 'flip' ? (c.flipped ? 1 : 0) : (hs.layout === 'adventure' || hs.layout === 'omen') ? 0 : null);
        if (k === 'fused') f = Object.assign({}, f, { name: c.name, typeLine: hs.halves[0].typeLine, manaCost: hs.halves[0].manaCost + hs.halves[1].manaCost, oracle: hs.halves.map(h => h.oracle.split('\n').filter(l => !/^fuse\b/i.test(l)).join('\n')).join('\n') });
        else if (k === 0 || k === 1) f = Object.assign({}, f, hs.halves[k]);
      }
    }
    // a face-down permanent or spell is a 2/2 creature with no name, text, subtypes, color or mana cost (CR 708.2)
    if (c.faceDown && c._fdChars) f = Object.assign({}, c, FD_CHARS);
    if (c && c.uid && !fxOvBusy && typeof fxOverlays === 'function') { const ov = fxOverlays().get(c.uid); if (ov) f = fxApplyOv(f, ov); }
    return f;
  }
  // ── Auras that turn a permanent into something else ──
  // Kenrith's Transformation, Darksteel Mutation, Song of the Dryads, Imprisoned in the Moon.
  // Worked out once per moment, like the other static abilities, and applied through faceOf()
  // so the card's types, text, colors and base P/T all read the new values (CR 613).
  var fxOvCache = null, fxOvBusy = false;
  function fxOverlays() {
    if (fxOvCache) return fxOvCache;
    const map = new Map();
    fxOvCache = map;
    queueMicrotask(() => { fxOvCache = null; });
    const FXL = (typeof window !== 'undefined' && window.CardFx) || null;
    if (!FXL || typeof state === 'undefined' || !state || !state.players) return map;
    fxOvBusy = true;
    try {
      Object.entries(state.players).forEach(([seat, p]) => (p.zones.battlefield || []).forEach(src => {
        if (src.faceDown || !src.attachedTo) return;
        if (src._ov && !isLocalSeat(seat)) { map.set(src.attachedTo, Object.assign({}, map.get(src.attachedTo) || {}, src._ov)); return; }
        const oracle = src.oracle;
        if (!oracle || !/enchanted (?:creature|permanent)/i.test(oracle)) return;
        let a; try { a = FXL.analyze({ name: src.name, oracle, typeLine: src.typeLine || '' }); } catch (e) { return; }
        (a.statics || []).forEach(st => { if (st.overlay && st.status === 'auto') map.set(src.attachedTo, Object.assign({}, map.get(src.attachedTo) || {}, st.overlay)); });
      }));
    } finally { fxOvBusy = false; }
    return map;
  }
  function fxApplyOv(f, ov) {
    const out = Object.assign({}, f);
    const tl = String(f.typeLine || '');
    if (ov.typeLine) {
      const sup = (tl.split(/\s+[—-]\s+/)[0].match(/\b(Legendary|Snow|World)\b/g) || []).join(' ');   // supertypes stay
      out.typeLine = (sup ? sup + ' ' : '') + ov.typeLine;
    } else if (ov.subtypes) out.typeLine = tl.split(/\s+[—-]\s+/)[0] + ' — ' + ov.subtypes;
    if (ov.loseAll) { const t = ov.text || ''; out.oracle = out.oracleText = out.oracle_text = out.text = t; out.keywords = []; out.faces = null; }
    if (ov.pt) { out.power = ov.pt[0]; out.toughness = ov.pt[1]; }
    else if (ov.typeLine && !/creature/i.test(ov.typeLine)) { out.power = null; out.toughness = null; }
    if (ov.colors != null) out.colors = ov.colors;
    if (ov.name) out.name = ov.name;
    return out;
  }
  function basePT(c) {
    const ap = (c.eotFlags && c.eotFlags.pt) || c._ap || (c.earthbent ? [0, 0] : null) || c.permPT;     // a manland's set P/T this turn; an earthbent land is 0/0
    if (ap) return { power: ap[0], toughness: ap[1] };
    // a prototyped permanent has the prototype's P/T (CR 718.3b)
    if (c && c.proto && typeof fxOn === 'function' && fxOn()) { const px = fxOf(c); if (px && px.prototype) return { power: px.prototype.p, toughness: px.prototype.t }; }
    const hn = fxPtHand(c);
    if (hn != null) return { power: hn, toughness: hn };
    const f = faceOf(c);
    const cd = fxCda(c);
    if (cd) return { power: cd.n, toughness: cd.both ? cd.n + (cd.tPlus || 0) : (Number(f.toughness) || 0) };
    // a leveler's band sets its P/T (CR 711.2b)
    if (c && c.uid && c.counters && c.counters.level && typeof fxOn === 'function' && fxOn()) { const lx = fxOf(c); const lp = lx && lx.statics.find(st => st.levelPT); if (lp) return { power: lp.levelPT[0], toughness: lp.levelPT[1] }; }
    if (f.power === null || f.power === undefined || f.toughness === null || f.toughness === undefined) return null;
    return { power: Number(f.power) || 0, toughness: Number(f.toughness) || 0 };
  }
  // "~'s power and toughness are each equal to the number of cards in your hand" (CR 604.3)
  function fxPtHand(c) {
    if (!c || !c.uid || typeof fxOn !== 'function' || !fxOn() || isRemoteUid(c.uid)) return null;
    const fx = fxOf(c);
    if (!fx || !fx.statics.some(st => st.self && st.self.ptHand)) return null;
    const f = findCard(c.uid);
    if (!f || f.zone !== 'battlefield' || !P(f.seat)) return null;
    return P(f.seat).zones.hand.length;
  }
  // "~'s power is equal to the number of creatures you control" (CR 604.3)
  function fxCda(c) {
    if (!c || !c.uid || typeof fxOn !== 'function' || !fxOn() || isRemoteUid(c.uid)) return null;
    const fx = fxOf(c);
    const st = fx && fx.statics.find(s => s.self && s.self.cda);
    if (!st) return null;
    const f = findCard(c.uid);
    if (!f || f.zone !== 'battlefield' || !P(f.seat)) return null;
    // Counting can ask for other cards' power or types, which can ask for this card's CDA again.
    // CR 613 layer 7a: CDAs apply first, so an inner lookup sees the printed value.
    if (fxCda._busy.has(c.uid)) return null;
    fxCda._busy.add(c.uid);
    let n;
    try { n = st.self.cda.gyTypesAll ? fxGyTypes(null, true) : fxCountOf(st.self.cda.cnt, { controller: f.seat, srcUid: c.uid, targets: [], lki: {} }); }
    finally { fxCda._busy.delete(c.uid); }
    return { n: Math.max(0, n || 0), both: st.self.cda.both, tPlus: st.self.cda.tPlus || 0 };
  }
  fxCda._busy = new Set();
  // Theros gods: "as long as your devotion to red is less than five, ~ isn't a creature" (CR 700.5)
  function fxGodAsleep(c) {
    if (!FX || !c || !c.uid || c.faceDown || isRemoteUid(c.uid) || typeof fxOn !== 'function' || !fxOn()) return false;
    const fx = fxOf(c);
    const st = fx && fx.statics.find(s => s.self && s.self.godDevotion);
    if (!st) return false;
    const f = findCard(c.uid);
    if (!f || f.zone !== 'battlefield') return false;
    return (fxCountOf({ devotion: st.self.godDevotion.colors }, { controller: f.seat, targets: [] }) || 0) < st.self.godDevotion.n;
  }
  function effectivePT(c) {
    const b = basePT(c);
    if (!b) return null;
    const pp = c.counters['+1/+1'] || 0, mm = c.counters['-1/-1'] || 0;
    const sb = fxStaticPT(c);
    return { power: b.power + pp - mm + (c.ptMod.p || 0) + sb.p, toughness: b.toughness + pp - mm + (c.ptMod.t || 0) + sb.t, base: b };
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
      ci: (sc.color_identity || sc.colors || []).join(''),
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
  // a player's name as an owner: "Your speed", "Alex's speed", "went to your hand"
  const pposs = (seat, cap) => seat === 'me' ? (cap ? 'Your' : 'your') : pname(seat) + "'s";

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
      attackers: [...state.attackers.entries()], nextUid: state.nextUid, gameOver: state.gameOver, dayNight: state.dayNight || null,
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
    state.gameOver = s.gameOver; state.dayNight = s.dayNight || null;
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
    delete c.hexFromEot; delete c.evadeColorEot; delete c.evadeSeatEot;
    if (c._animOrig) { c.typeLine = c._animOrig.typeLine; c.permPT = c._animOrig.permPT; if (!c.permPT) delete c.permPT; delete c._animOrig; }
    if (c._protoOrig) { Object.assign(c, c._protoOrig); delete c._protoOrig; }
    if (c._treasureOrig) { Object.assign(c, c._treasureOrig); if (!c.permPT) delete c.permPT; delete c._treasureOrig; }
    delete c.proto;
    // a choice made as it entered belongs to that object only (CR 400.7)
    if (c.chosen) { if (c.note) c.note = String(c.note).replace(/\s*Chosen: [^]*$/, '').trim() || undefined; delete c.chosen; }
    delete c.notCreature; delete c.renowned; delete c.warped; delete c.vowNoAtk; delete c._skipUntap; delete c._exertedTurn; delete c.earthbent; delete c.monstrous; delete c._wasAtk; delete c.exileOnLeave; delete c.evoked; delete c.dashed; delete c.blitzed; delete c.escaped; delete c.giftTo; c.kicked = 0;
    c.tapped = false; c.counters = {}; c.ptMod = { p: 0, t: 0 }; c.damage = 0;
    c.attachedTo = null; c.sick = false; c.faceDown = false; c.flipped = false; c.row = null; c.doesntUntap = false; c._fdChars = false; delete c._fdKind; delete c._permKws; delete c.enchantedPlayer;
  }

  // opts: { index, row, toBottom, tapped, faceDown, silent, fromCast }
  function moveCard(uid, toSeat, toZone, opts = {}) {
    // Rain of Riches: remember when a Treasure of yours leaves the battlefield (it's usually sacrificed for mana)
    { const f0 = findCard(uid); if (f0 && f0.zone === 'battlefield' && toZone !== 'battlefield' && /\btreasure\b/i.test(String(f0.card.typeLine || '')) && P(f0.seat)) { const pc = P(f0.seat); pc._trSacTurn = state.turn; pc._trSacSeq = state._fxSeq = (state._fxSeq || 0) + 1; } }
    const loc = findCard(uid);
    if (!loc) return null;
    const c = loc.card;
    const fromZone = loc.zone, fromSeat = loc.seat;
    if (toZone !== 'stack') delete c.splitHalf;
    if (fromZone === 'battlefield' && toZone !== 'battlefield') delete c.harnessed;
    if (fromZone === 'battlefield' && toZone !== 'battlefield' && c.pairedWith) { const pr = cardByUid(c.pairedWith); if (pr && pr.pairedWith === c.uid) delete pr.pairedWith; delete c.pairedWith; }   // soulbond ends (CR 702.95e)
    if (fromZone === 'graveyard' && toZone !== 'graveyard') { delete c.fbGrantTurn; delete c._discTurn; }   // a new object (CR 400.7): granted flashback ends
    if (toZone !== 'stack' && toZone !== 'battlefield' && c._bestowTl) fxBestow(c, false);
    if (toZone !== 'stack' && toZone !== 'battlefield') delete c.mutOnto;
    if (fromZone === 'battlefield' && toZone !== 'battlefield' && c.ringBearer) { delete c.ringBearer; if (P(fromSeat) && P(fromSeat).ringBearer === c.uid) P(fromSeat).ringBearer = null; }
    // Grafdigger's Cage: creature cards in graveyards and libraries can't enter the battlefield
    if (toZone === 'battlefield' && (fromZone === 'graveyard' || fromZone === 'library') && !opts.force && typesOf(c).isCreature) {
      const cage = fxCage('cageEnter');
      if (cage && (fxResolving || !rulesGate(false, `${escapeHtml(cage)}: creature cards in graveyards and libraries can't enter the battlefield.`, '614.1'))) {
        if (fxResolving) advise(`${escapeHtml(cage)} stops ${nm(c)} entering the battlefield.`, 'warning');
        return null;
      }
    }
    // remove from origin
    if (fromZone === 'stack') state.stack.splice(loc.index, 1);
    else P(fromSeat).zones[fromZone].splice(loc.index, 1);
    // an ability on the stack isn't a card: it just stops existing (CR 113.7)
    if (c.isAbility) { state.arrows = state.arrows.filter(a => a.from.uid !== c.uid); requestRender(); return null; }

    // non-battlefield destinations belong to the card's owner when that owner is local
    if (toZone !== 'battlefield' && toZone !== 'stack' && P(c.owner) && !P(c.owner).isRemote) toSeat = c.owner;
    // Whip of Erebos, unearth: "if it would leave the battlefield, exile it instead" (CR 614.1a)
    if (fromZone === 'battlefield' && toZone !== 'battlefield' && toZone !== 'exile' && toZone !== 'stack' && c.exileOnLeave) { toZone = 'exile'; log(`${nm(c)} was exiled instead of leaving the battlefield another way.`); }
    // Rest in Peace, Leyline of the Void: the card is exiled instead (CR 614.1a), so it never "dies"
    let voidCounter = false, selfShuffle = false;
    // Blightsteel Colossus: "shuffle it into its owner's library instead" (CR 614.1a)
    // Magma Spray, Anger of the Gods: "if that creature would die this turn, exile it instead" (CR 614.1a)
    // finality counter: "if a permanent with a finality counter on it would be put into a graveyard from the battlefield, exile it instead" (CR 122.1h)
    if (fromZone === 'battlefield' && toZone === 'graveyard' && c.counters && c.counters.finality > 0) { toZone = 'exile'; log(`${nm(c)} had a finality counter, so it was exiled instead.`); }
    if (fromZone === 'battlefield' && toZone === 'graveyard' && c.eotFlags && c.eotFlags.exileDies && typesOf(c).isCreature) { toZone = 'exile'; log(`${nm(c)} was exiled instead of dying.`); }
    // The Darkness Crystal, Kalitas: an opponent's nontoken creature is exiled instead of dying (CR 614.1a)
    let crystalHit = null;
    if (fromZone === 'battlefield' && toZone === 'graveyard' && !c.isToken && !c.faceDown && FX && fxOn() && typesOf(c).isCreature) {
      crystalHit = fxStaticsWhere(st => !!st.oppDieExile).find(h => h.seat !== fromSeat) || null;
      if (crystalHit) { toZone = 'exile'; log(`${nm(crystalHit.card)}: ${nm(c)} was exiled instead of dying.`); }
    }
    // Valgavoth, Terror Eater: a card its controller didn't control, bound for an opponent's graveyard, is exiled with it instead (CR 614.1a)
    let valgaHit = null;
    if (toZone === 'graveyard' && !c.isToken && !c.faceDown && FX && fxOn()) {
      const ownerSeat = c.owner || toSeat;
      valgaHit = fxStaticsWhere(st => !!st.valgaExile && st.status === 'auto').find(h => h.seat !== ownerSeat && h.seat !== fromSeat && fxOppsOf(h.seat).includes(ownerSeat)) || null;
      if (valgaHit) { toZone = 'exile'; log(`${nm(valgaHit.card)}: ${nm(c)} was exiled instead of going to the graveyard.`); }
    }
    if (fromZone === 'exile' && toZone !== 'exile') delete c._exiledBy;
    // "if this spell would be put into your graveyard, exile it instead": resolving or countered (CR 614.1a)
    if (fromZone === 'stack' && toZone === 'graveyard' && !c.isToken && FX && fxOn() && !c.faceDown) { const fo = fxOf(c); if (fo && fo.spell && fo.spell.exileSelf) { toZone = 'exile'; log(`${nm(c)} was exiled instead of going to the graveyard.`); } }
    // "if ~ would be put into a graveyard from anywhere, exile it instead" (CR 614.1a)
    if (toZone === 'graveyard' && !c.isToken && FX && fxOn() && !c.faceDown) { const fo = fxOf(c); if (fo && fo.statics.some(st => st.selfExile && st.status === 'auto')) { toZone = 'exile'; log(`${nm(c)} was exiled instead of going to the graveyard.`); } }
    if (toZone === 'graveyard' && !c.isToken && FX && fxOn() && !c.faceDown) { const fo = fxOf(c); if (fo && fo.statics.some(st => st.selfShuffle && st.status === 'auto')) { toZone = 'library'; selfShuffle = true; log(`${nm(c)} was revealed and shuffled into its owner's library instead of going to the graveyard.`); } }
    if (toZone === 'graveyard') {
      const red = fxGraveRedirect(c.owner || toSeat);
      if (red) { toZone = 'exile'; voidCounter = red.counter === 'void'; log(`${escapeHtml(red.name)}: ${nm(c)} was exiled instead of going to the graveyard.`); }
    }
    const dest = P(toSeat);

    if (fromZone === 'battlefield' && toZone !== 'battlefield') {
      // everything attached falls off; arrows and combat roles disappear
      c._hadAttached = [];
      Object.values(state.players).forEach(p => p.zones.battlefield.forEach(o => { if (o.attachedTo === c.uid) { c._hadAttached.push(o.uid); o.attachedTo = null; } }));
      state.arrows = state.arrows.filter(a => a.from.uid !== c.uid && a.to.uid !== c.uid);
      c._wasAtk = fxIsAttacking(c, fromSeat);
      // last-known keywords (CR 608.2h): Luminous Broodmoth asks whether it had flying as it died
      try { const t0 = typesOf(c); c._lkiKw = Object.keys(KW_FLAG).filter(k => t0[KW_FLAG[k]]); } catch (e) { c._lkiKw = null; }
      state.attackers.delete(c.uid);
      state.blocks.delete(c.uid);
      // an Aura left attached to nothing goes to its owner's graveyard (CR 704.5m)
      c._hadAttached.forEach(a => { const af = findCard(a); if (af && af.zone === 'battlefield' && isLocalSeat(af.seat) && af.card._bestowTl) { fxBestow(af.card, false); delete af.card.attachedTo; log(`${nm(af.card)} is no longer attached, so it's a creature again.`); return; } if (af && af.zone === 'battlefield' && isLocalSeat(af.seat) && /\baura\b/i.test(faceOf(af.card).typeLine || af.card.typeLine || '')) { moveCard(a, af.card.owner || af.seat, 'graveyard', { silent: true }); log(`${nm(af.card)} went to the graveyard because what it enchanted left the battlefield.`); } });
      // Control Magic left the battlefield: the creature it held goes back (CR 611.2b)
      Object.entries(state.players).forEach(([s2, p2]) => { if (p2.isRemote) return; p2.zones.battlefield.slice().forEach(o => { if (o.borrowed && o.borrowed.aura === c.uid) { fxGiveBack(o, p2); fxDirty(); } }); });
      fxOnLeave(c, fromSeat, toZone);
      resetOnLeave(c);
      if (c._orig) { Object.assign(c, c._orig); delete c._orig; delete c._cloneKws; }   // a copy is itself again off the battlefield (CR 707.2)
      // a merged (mutated) creature leaving: every card in it goes to the same zone, tokens cease to exist (CR 702.140f, 721.3)
      if (c.mut) {
        const parts = c.mut; delete c.mut;
        const own = parts.find(x => x.uid === c.uid);
        if (own) Object.assign(c, own.chars);
        parts.filter(x => x.uid !== c.uid && x.card && !x.card.isToken).forEach(x => {
          const o = x.card; resetOnLeave(o);
          const ow = P(o.owner) && !P(o.owner).isRemote ? o.owner : (isLocalSeat(fromSeat) ? fromSeat : 'me');
          const z = toZone === 'command' && !o.isCommander ? 'graveyard' : toZone;
          P(ow).zones.exile.push(o);
          if (z !== 'exile') moveCard(o.uid, ow, z, { silent: true, toBottom: opts.toBottom });
          log(`${nm(o)} (part of the mutated creature) also went to ${z === 'graveyard' ? 'the graveyard' : z === 'hand' ? 'hand' : z === 'library' ? 'the library' : z}.`);
        });
      }
      if (c.borrowed) {
        const b = c.borrowed; delete c.borrowed;
        if (b.remote) { mpSend('fx', { to: P(b.from) ? P(b.from).mpSeat : null, op: 'giveBack', id: b.id, dest: toZone }); fxDirty(); requestRender(); return null; }
        if (toZone !== 'stack' && P(b.from)) toSeat = b.from;
      }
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
        // daybound: if it's neither day nor night, it becomes day; at night it enters transformed (CR 726.2, 702.145e)
        if (!c.faceDown && fxBound(c, 'daybound')) { if (!state.dayNight) setDayNight('day'); else if (state.dayNight === 'night') { c.flipped = true; } }
        else if (!c.faceDown && fxBound(c, 'nightbound') && !state.dayNight) setDayNight('night');
        if (!c.faceDown) fxSpeedStart(toSeat, c);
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
    if (toZone === 'hand' || toZone === 'graveyard' || toZone === 'library') c.faceDown = false;
    c._fdChars = !!c.faceDown && (toZone === 'battlefield' || toZone === 'stack');
    if (toZone !== 'exile') { delete c.suspended; delete c.plotted; if (toZone !== 'stack') delete c.foretold; }
    if (!c._fdChars) delete c._fdKind;
    if (voidCounter) c.counters.void = (c.counters.void || 0) + 1;
    if (selfShuffle) shuffleLibrary(toSeat, true);
    if (crystalHit && toZone === 'exile') fxCrystalExiled(c, crystalHit);
    if (valgaHit && toZone === 'exile') fxMarkExiledWith(c, valgaHit);

    // "when ~ is put into a graveyard from anywhere" (Eldrazi titans): only its owner's table runs it
    if (toZone === 'graveyard' && fxOn() && isLocalSeat(toSeat) && !c.isToken) { const gfx = fxOf(c); const gt = gfx && (gfx.triggers || []).find(t => (t.event || []).includes('toGraveSelf')); if (gt) queueMicrotask(() => fxPutTrigger(c, toSeat, gt, { name: 'toGraveSelf', seat: toSeat, uid: c.uid }).then(() => { if (state.stack.length) fxAfterStackChange(); }).catch(e => console.warn(e))); }
    if (toZone === 'battlefield' && fromZone !== 'battlefield') fxOnEnter(c, toSeat, fromZone);
    else fxDirty();
    // Syr Konrad, Desecrated Tomb: a card reaching a graveyard from somewhere other than the battlefield, or leaving one
    if (toZone === 'graveyard' && fromZone !== 'battlefield' && fromZone !== 'graveyard') fxEvent('toGyOther', { uid: c.uid, seat: toSeat, typeLine: fxTypeLine(c) });
    if (toZone === 'graveyard' && fromZone !== 'battlefield' && fromZone !== 'graveyard' && !c.isToken && !c.isAbility) fxEvent('cardToGy', { uid: c.uid, seat: toSeat, typeLine: fxTypeLine(c) });
    // Hedge Shredder: cards put into a graveyard from a library (milled, surveilled, discarded from the top)
    if (toZone === 'graveyard' && fromZone === 'library' && !c.isToken && !c.isAbility) fxEvent('libToGy', { uid: c.uid, seat: toSeat, typeLine: fxTypeLine(c) });
    // Laelia: cards put into exile from your library and/or graveyard
    if (toZone === 'exile' && (fromZone === 'library' || fromZone === 'graveyard') && !c.isToken && !c.isAbility) fxEvent('exiledLibGy', { uid: c.uid, seat: fromSeat });
    if (fromZone === 'graveyard' && toZone !== 'graveyard') fxEvent('leftGy', { uid: c.uid, seat: fromSeat, typeLine: fxTypeLine(c) });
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
    // Teferi's Ageless Insight: each draw except your first in your draw step is replaced by two (CR 614.11)
    const insight = !opts.noReplace && typeof fxStaticsWhere === 'function' && state.mode !== 'replay' ? fxStaticsWhere(st => !!st.drawTwoNotFirst).filter(x => x.seat === seat).length : 0;
    if (insight && n > 0) { const dsFirst = state.phase === 'draw' && state.activeSeat === seat && p._dsT !== state.turn ? 1 : 0; n += (n - dsFirst) * (Math.pow(2, insight) - 1); }
    // Narset, Parter of Veils: an opponent's static caps this player at one draw a turn (CR 101.2)
    const capBy = !opts.noReplace && typeof fxStaticsWhere === 'function' && state.mode !== 'replay' ? fxStaticsWhere(st => !!st.drawCapOpp).find(x => x.seat !== seat) : null;
    if (capBy) { const sofar = p._drawT === state.turn ? (p._drawN || 0) : 0; const room = Math.max(0, capBy.st.drawCapOpp - sofar); if (n > room) { log(`${nm(capBy.card)}: ${pname(seat)} can't draw more than one card each turn.`); n = room; } }
    // Notion Thief: each draw but the first in this player's own draw step is skipped, and the Thief's controller draws instead
    if (!opts.noReplace && n > 0 && typeof fxStaticsWhere === 'function' && state.mode !== 'replay') {
      const thief = fxStaticsWhere(st => !!st.notionThief).find(x => x.seat !== seat && P(x.seat) && !P(x.seat).eliminated);
      if (thief) {
        const dsFirst = state.phase === 'draw' && state.activeSeat === seat && p._dsT !== state.turn ? 1 : 0;
        const stolen = Math.max(0, n - dsFirst);
        if (stolen) {
          n -= stolen;
          log(`${nm(thief.card)}: ${pname(seat)} skips ${stolen === 1 ? 'a draw' : stolen + ' draws'}, and ${pname(thief.seat)} draws instead.`);
          if (isLocalSeat(thief.seat)) drawCard(thief.seat, stolen, { noCheckpoint: true });
          else fxRemote({ kind: 'player', seat: thief.seat }, 'draw', { n: stolen });
        }
      }
    }
    for (let i = 0; i < n; i++) {
      if (p.zones.library.length === 0) {
        // Laboratory Maniac: the draw is replaced by a win (CR 614.1a, 104.2b)
        const lab = typeof fxStaticsWhere === 'function' && state.mode !== 'replay' ? fxStaticsWhere(st => !!st.labMan).find(x => x.seat === seat) : null;
        if (lab) { log(`${nm(lab.card)}: ${pname(seat)} would draw from an empty library, and wins the game instead.`); fxWinGame(seat, lab.card.name); break; }
        advise(`${pname(seat)} tried to draw from an empty library.`, 'error', '704.5b');
        // Empty tables and replays have no deck to run out of, so drawing from them is never a loss.
        if (settings.autoSBA && settings.rulesMode !== 'off' && state.mode !== 'replay' && (p.deckSize || 0) > 0) eliminate(seat, 'drew from an empty library', '704.5b');
        break;
      }
      const c = p.zones.library.shift();
      c._drawn = Date.now();
      c._drawnTurn = state.turn;
      p.zones.hand.push(c);
      drawn++;
    }
    if (drawn) {
      // "whenever you draw / an opponent draws a card" (one trigger per card)
      for (let i = 0; i < drawn; i++) { const nth = fxDrawCount(seat); const firstDS = fxDrawStepFirst(seat); fxEvent('draw', { seat, nth, firstDS }); fxEvent('oppDraw', { seat, nth, firstDS }); }
      if (seat === 'me' && state.mode === 'mp' && typeof fxOn === 'function' && fxOn()) mpSend('fx', { op: 'drew', n: drawn });
      playAudioSound('card_draw');
      if (seat === 'me') log(drawn === 1 ? `You drew ${nm(p.zones.hand[p.zones.hand.length - 1])}.` : `You drew ${drawn} cards.`);
      else log(`${pname(seat)} drew ${drawn === 1 ? 'a card' : drawn + ' cards'}.`);
    }
    requestRender();
    return drawn;
  }

  // dredge (CR 702.52): a draw can be replaced by milling N and returning the dredge card to hand.
  // You choose before each draw; dredge isn't a draw, so draw triggers don't fire for it.
  function fxDredgeOptions(seat) {
    if (!FX || typeof fxOn !== 'function' || !fxOn() || settings.rulesMode === 'off' || !fxHuman(seat) || !P(seat)) return [];
    const lib = P(seat).zones.library.length;
    return P(seat).zones.graveyard.map(c => { const f = fxOf(c); const k = f && f.keywords.find(x => x.name === 'dredge' && /^\d+$/.test(String(x.param))); return k && lib >= +k.param ? { card: c, n: +k.param } : null; }).filter(Boolean);
  }
  async function fxDrawOrDredge(seat, n, opts = {}) {
    let left = n;
    while (left > 0) {
      const opt = fxDredgeOptions(seat);
      if (!opt.length) { drawCard(seat, left, opts); return; }
      const v = await ask({ title: 'Draw or dredge?', message: 'Dredge mills cards and returns the dredge card to your hand instead of drawing.', ok: 'Continue', fields: [{ key: 'd', type: 'select', label: 'Instead of drawing', value: '', options: [{ label: 'Draw a card', value: '' }].concat(opt.map((o, i) => ({ label: `Dredge ${o.card.name} (mill ${o.n})`, value: String(i) }))) }] });
      const pick = v && v.d !== '' ? opt[+v.d] : null;
      if (!pick || !findCard(pick.card.uid) || findCard(pick.card.uid).zone !== 'graveyard') { drawCard(seat, 1, opts); left--; continue; }
      fxMillLocal(seat, pick.n);
      moveCard(pick.card.uid, seat, 'hand', { silent: true });
      log(`${pname(seat)} dredged ${nm(pick.card)}: milled ${pick.n} and returned it to hand instead of drawing.`);
      left--;
      requestRender();
    }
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
    // a split or adventure card: choose which half to cast (CR 709.3, 715.3)
    { const hs = splitHalves(c);
      if (hs && c.splitHalf == null && !opts.tapped && !opts.faceDown && hs.layout !== 'flip' && typeof fxOn === 'function' && fxOn()) {
        const H = hs.halves; const lab = (h) => `${h.name}${h.manaCost ? ' ' + h.manaCost : ''}`;
        const options = hs.layout === 'aftermath' ? null : [{ label: lab(H[0]), value: '0' }, { label: lab(H[1]), value: '1' }];
        if (hs.layout === 'fuse') options.push({ label: `Both, fused (${H[0].manaCost}${H[1].manaCost})`, value: 'fused' });
        if (!options) { c.splitHalf = 0; return playFromHand(uid, opts); }
        ask({ title: `Cast ${escapeHtml(c.name)}`, message: hs.layout === 'adventure' ? `Cast the creature, or go on the adventure first: ${escapeHtml(H[1].name)} is exiled as it resolves, and you may cast ${escapeHtml(H[0].name)} from exile later.` : hs.layout === 'omen' ? `Cast the permanent, or the omen: ${escapeHtml(H[1].name)} is shuffled into your library as it resolves.` : 'Choose which half to cast.', fields: [{ key: 'h', type: 'select', label: 'Cast', options, value: '0' }] })
          .then(r => { if (!r || r.h == null) return; const f2 = findCard(uid); if (!f2 || f2.zone !== 'hand') return; f2.card.splitHalf = r.h === 'fused' ? 'fused' : +r.h; playFromHand(uid, opts); const f3 = findCard(uid); if (f3 && f3.zone === 'hand' && !state.fxBusy) delete f3.card.splitHalf; });
        return;
      }
    }
    const t = typesOf(c);
    const p = me();
    if (t.isLand) {
      if (!rulesGate(isMyTurn() && MAIN_PHASES.includes(state.phase) && state.stack.length === 0, `Lands are played during your main phase with an empty stack.`, '305.2')) return;
      if (!rulesGate(p.landsThisTurn < 1, `You've already played a land this turn.`, '305.2')) return;
      checkpoint(`Play ${c.name}`);
      p.landsThisTurn++;
      moveCard(uid, 'me', 'battlefield', opts);
      if (FX) fxEvent('landPlayed', { seat: 'me', uid });
      if (FX && state.mode === 'mp' && fxOn()) mpSend('fx', { op: 'landPlayed' });   // Burgeoning: other tables hear about the land drop
      return;
    }
    const sorcerySpeed = !(t.isInstant || t.hasFlash || fxFlashFor('me', c));
    if (sorcerySpeed && !rulesGate(isMyTurn() && MAIN_PHASES.includes(state.phase) && state.stack.length === 0,
      `${escapeHtml(c.name)} can only be cast at sorcery speed (your main phase, empty stack).`, '307.1')) return;
    if (opts.tapped || opts.faceDown) { checkpoint(`Put ${c.name} onto the battlefield`); moveCard(uid, 'me', 'battlefield', opts); return; }
    if (state.fxBusy) return;
    state.fxBusy = true;
    // CR 601.2: modes, X and targets are chosen as it's cast, then it goes on the stack
    fxCast(c, 'me', { fromZone: 'hand' }).then(ok => { if (ok) fxAfterStackChange(); else { const f = findCard(uid); if (f && f.zone === 'hand') delete f.card.splitHalf; } }).catch(e => console.warn('cast failed', e)).finally(() => { state.fxBusy = false; requestRender(); });
  }

  let autoResolveTimer = null;
  function scheduleAutoResolve() {
    // Solo opponents never respond, so the stack resolves after a beat (Arena pacing).
    if (state.mode === 'mp') return;
    clearTimeout(autoResolveTimer);
    autoResolveTimer = setTimeout(async () => {
      if (!state.stack.length) return;
      // wait while someone is choosing a target, a mode or a card
      if (state.fxBusy || fxResolving || fxFlushing || state.mode2 || document.querySelector('#fx-picker.open, #scry-overlay.open, #dialog-modal.open')) { scheduleAutoResolve(); return; }
      await resolveTopOfStack();
      if (state.stack.length) scheduleAutoResolve();
    }, 1300);
  }
  async function resolveTopOfStack() {
    if (!state.stack.length) { toast('The stack is empty.', 'info'); return; }
    if (fxResolving) return;
    const item = state.stack[state.stack.length - 1];
    if (P(item.controller) && P(item.controller).isRemote) { toast(`Waiting for ${escapeHtml(P(item.controller).name)} to resolve ${escapeHtml(item.card.name)}.`, 'info'); return; }
    fxResolving = true;
    try { await fxResolve(item); } catch (e) { console.warn('resolve failed', e); }
    finally { fxResolving = false; }
    playAudioSound('spell_cast');
    runSBA();
    requestRender();
    if (state.fxHolding && !state.stack.some(s => s.controller === 'me')) fxHold(false);
    if (state.stack.length) fxAfterStackChange();
  }

  // ── Tapping ───────────────────────────────────────────────
  function setTapped(c, val, silent) {
    if (c.tapped === val) return;
    c.tapped = val;
    if (val && typeof fxEvent === 'function') { const f = findCard(c.uid); if (f && f.zone === 'battlefield' && isLocalSeat(f.seat)) { fxEvent('tapped', { uid: c.uid, seat: f.seat }); fxEvent('tappedOther', { uid: c.uid, seat: f.seat, typeLine: fxTypeLine(c), isToken: !!c.isToken }); } }
    if (!val) fxNoteUntap([c]);
    if (!silent) playAudioSound(val ? 'tap' : 'untap');
  }
  // Mesmeric Orb: "whenever a permanent becomes untapped" (CR 701.26b); other players' tables hear about ours
  function fxNoteUntap(cards) {
    if (typeof fxEvent !== 'function' || !fxOn() || !cards || !cards.length) return;
    const local = cards.map(c => ({ c, f: findCard(c.uid) })).filter(x => x.f && x.f.zone === 'battlefield' && isLocalSeat(x.f.seat));
    local.forEach(x => fxEvent('untapped', { uid: x.c.uid, seat: x.f.seat }));
    const mine = local.filter(x => x.f.seat === 'me');
    if (state.mode === 'mp' && mine.length) mpSend('fx', { op: 'untapped', u: mine.slice(0, 60).map(x => String(x.c.uid).slice(0, 40)) });
  }
  function toggleTap(uids) {
    const cards = uids.map(cardByUid).filter(c => c && findCard(c.uid).zone === 'battlefield' && canControl(findCard(c.uid).seat));
    if (!cards.length) return;
    checkpoint(cards.length > 1 ? `Tap ${cards.length} permanents` : `Tap ${cards[0].name}`);
    const target = !cards[0].tapped;
    // Grand Abolisher: tapping an artifact or creature for mana is activating its ability (CR 605.1a)
    if (target && typeof fxAbilityLock === 'function') {
      const locked = cards.filter(c => !c.tapped && !typesOf(c).isLand && fxAbilityLock(findCard(c.uid).seat, c));
      if (locked.length && !rulesGate(false, `${fxAbilityLock(findCard(locked[0].uid).seat, locked[0])} stops you activating abilities of artifacts, creatures and enchantments during its controller's turn, mana abilities included.`, '101.2')) {
        const keep = cards.filter(c => !locked.includes(c)); if (!keep.length) return; cards.length = 0; keep.forEach(c => cards.push(c));
      }
    }
    cards.forEach(c => setTapped(c, target, true));
    // A player tapping a land, or a permanent whose ability adds mana, is tapping it for mana (CR 106.12)
    if (target && typeof fxEvent === 'function') cards.forEach(c => { const f = findCard(c.uid); const o = String(faceOf(c).oracle || c.oracle || '').toLowerCase(); if (f && isLocalSeat(f.seat) && (typesOf(c).isLand || /\{t\}[^:]*: add /.test(o) || fxGrantsMana(c, f.seat))) { fxManaRider(c); fxEvent('tappedMana', { uid: c.uid, seat: f.seat }); fxEvent('tappedManaAny', { uid: c.uid, seat: f.seat, typeLine: faceOf(c).typeLine || c.typeLine }); if (state.mode === 'mp' && f.seat === 'me' && fxOn() && /artifact/i.test(faceOf(c).typeLine || c.typeLine || '')) mpSend('fx', { op: 'manaTapped', u: c.uid, tl: String(faceOf(c).typeLine || c.typeLine || '').slice(0, 80) }); } });
    playAudioSound(target ? 'tap' : 'untap');
    log(`${target ? 'Tapped' : 'Untapped'} ${cards.length === 1 ? nm(cards[0]) : cards.length + ' permanents'}.`);
    requestRender();
  }
  // Jaheira, Cryptolith Rite: another permanent gives this one "{T}: Add ..." (CR 613.1f)
  function fxGrantsMana(c, seat) {
    if (typeof fxOf !== 'function' || !fxOn() || !P(seat)) return false;
    return P(seat).zones.battlefield.some(src => !src.faceDown && ((fxOf(src) || {}).statics || []).some(st => {
      const g = st.grantMana; if (!g) return false;
      if (g.attached) return src.attachedTo === c.uid;
      const t = typesOf(c);
      if (g.each === 'token' && !c.isToken) return false;
      if (g.each !== 'token' && g.each !== 'permanent' && !t['is' + g.each[0].toUpperCase() + g.each.slice(1)]) return false;
      return (g.adj || []).every(a => a === 'nontoken' ? !c.isToken : a === 'token' ? !!c.isToken : true);
    }));
  }
  function untapAll(seat = 'me', silent) {
    if (!silent) checkpoint('Untap all');
    let n = 0; const un = [];
    P(seat).zones.battlefield.forEach(c => {
      if (c._skipUntap) { c._skipUntap = false; return; }
      if (c.tapped && !c.doesntUntap && !typesOf(c).noUntap) { c.tapped = false; n++; un.push(c); }
    });
    fxNoteUntap(un);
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
    if ((p.prot && p.prot.lifeLock) || p.lifeLockTurn === state.turn) { log(`${seat === 'me' ? 'Your' : pname(seat) + "'s"} life total can't change.`); return; }
    // replacement effects on gaining or losing life from game effects, not hand-set totals or paid costs (CR 614.1a, 119.4)
    // Sulfuric Vortex, Erebos, Atarka's Command, Skullcrack: life gain from a game effect is stopped (CR 119.7)
    if (opts.repl && delta > 0 && typeof fxOn === 'function' && fxOn()) {
      const stop = fxStaticsWhere(st => !!st.noGain).find(h => h.st.noGain === 'all' || h.seat !== seat);
      const turnStop = Object.keys(state.players || {}).map(k => [k, P(k)]).find(([k, q]) => q && (q.isRemote ? q.noGainLive : q.noGainTurn === state.turn) && ((q.isRemote ? q.noGainLiveScope : q.noGainScope) === 'all' || k !== seat));
      if (stop) { log(`${nm(stop.card)}: ${pname(seat)} can't gain life.`); return; }
      if (turnStop) { log(`${pname(seat)} can't gain life this turn.`); return; }
    }
    if (opts.repl && typeof fxOn === 'function' && fxOn()) {
      if (delta > 0) fxStaticsWhere(st => !!st.lifeGainPlus).filter(h => h.seat === seat).forEach(h => { delta += h.st.lifeGainPlus; log(`${nm(h.card)}: ${pname(seat)} gains ${h.st.lifeGainPlus} more life.`); });
      if (delta > 0) fxStaticsWhere(st => !!st.lifeGainMult).filter(h => h.seat === seat).forEach(h => { delta *= h.st.lifeGainMult; log(`${nm(h.card)}: ${pname(seat)} gains twice that much life instead.`); });
      else fxStaticsWhere(st => !!st.oppLossMultYourTurn).filter(h => h.seat !== seat && state.activeSeat === h.seat).forEach(h => { delta *= h.st.oppLossMultYourTurn; log(`${nm(h.card)}: ${pname(seat)} loses twice that much life instead.`); });
    }
    if (delta < 0) fxSpeedCheck(seat);
    if (p.isRemote) { mpSendDamage(seat, delta, opts); return; }
    if (!opts.noCheckpoint) checkpoint(`Life ${delta > 0 ? '+' : ''}${delta}`);
    p.life += delta;
    if (delta > 0) { p.gainAmt = (p.gainTurn === state.turn ? p.gainAmt || 0 : 0) + delta; p.gainTurn = state.turn; } else if (delta < 0) p.lossTurn = state.turn;
    // "whenever you gain life", "whenever an opponent loses life" (CR 119.9, 120.3)
    fxEvent(delta > 0 ? 'lifeGain' : 'lifeLoss', { seat, amt: Math.abs(delta) });
    if (seat === 'me' && state.mode === 'mp' && fxOn()) mpSend('fx', { op: 'life', n: delta });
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
    if (P(seat) && qty > 0) P(seat).tokenTurn = state.turn;
    if (!opts.noCheckpoint) checkpoint(`Create ${qty} ${def.name}`);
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
    // Sephiroth, One-Winged Angel: "as this creature transforms into ~, you get an emblem with ..." (CR 712.8)
    if (fxOn()) { const fo = fxOf(c); const seat = fxCtrlOf(c.uid); const te = fo && fo.statics.find(st => st.transformEmblem && st.status === 'auto'); if (te && isLocalSeat(seat)) { const p = P(seat); p.emblems = (p.emblems || []).concat([{ uid: 'emblem' + Math.floor(Math.random() * 1e9), name: (f.name || c.name) + ' emblem', typeLine: 'Emblem', oracle: te.transformEmblem, colors: '' }]); log(`${pname(seat)} got an emblem: "${escapeHtml(te.transformEmblem)}".`); fxDirty(); } }
    playAudioSound('spell_cast');
    requestRender();
  }
  // ── Day and night (CR 726) ──────────────────────────────
  const fxBound = (c, kw) => { if (!FX || !fxOn() || c.faceDown) return false; const fo = fxOf(c); return !!(fo && fo.has && fo.has(kw)); };
  function setDayNight(v, opts = {}) {
    if (v !== 'day' && v !== 'night') return;
    const was = state.dayNight; state.dayNight = v;
    if (was !== v && !opts.silent) { log(`It becomes <strong>${v}</strong>.`); toast(`It's ${v} now.`, 'info', '726'); }
    // daybound permanents transform when night falls; nightbound ones transform back when it's day (CR 702.145)
    state.seats.forEach(seat => { if (!isLocalSeat(seat)) return; P(seat).zones.battlefield.forEach(c => {
      if ((v === 'night' && fxBound(c, 'daybound')) || (v === 'day' && fxBound(c, 'nightbound'))) { c.flipped = !c.flipped; const f = faceOf(c); log(`${escapeHtml(c.name)} transformed to <strong>${escapeHtml(f.name || 'its other face')}</strong>.`); }
    }); });
    fxDirty(); requestRender();
  }
  // at the start of each turn: night if the last turn's player cast no spells, day if they cast two or more (CR 726.3a)
  function dayNightAdvance(prevSeat) {
    if (!state.dayNight) return;
    const e = state.fxCastLog && state.fxCastLog[prevSeat];
    const n = e && e.turn === state.turn ? e.all : 0;
    if (state.dayNight === 'day' && n === 0) setDayNight('night');
    else if (state.dayNight === 'night' && n >= 2) setDayNight('day');
  }
  function toggleFaceDown(uid) {
    const c = cardByUid(uid); if (!c) return;
    checkpoint('Face down');
    const loc = findCard(uid);
    const onBf = !!loc && loc.zone === 'battlefield';
    const was = !!c.faceDown;
    c.faceDown = !c.faceDown;
    c._fdChars = c.faceDown && onBf;
    log(c.faceDown ? 'A permanent was turned face down.' : `${nm(c)} was turned face up.`);
    // morph, megamorph, disguise (CR 702.37e, 702.168d): turning it face up is a special action; "when ~ is turned face up" then triggers
    if (was && onBf && fxOn() && isLocalSeat(loc.seat)) {
      const fx = fxOf(c), up = fxMorphKw(fx);
      if (up) log(`${pname(loc.seat)} paid ${escapeHtml(String(up.param || '').toUpperCase())} to turn ${nm(c)} face up. Tap that much mana.`);
      if (up && up.name === 'megamorph') { c.counters['+1/+1'] = (c.counters['+1/+1'] || 0) + 1; log(`${nm(c)} got a +1/+1 counter (megamorph).`); }
      delete c._fdKind;
      fxDirty();
      fxEvent('turnedUp', { uid: c.uid, seat: loc.seat, card: c });
    }
    requestRender();
  }
  // the morph-style keyword that lets this card be cast face down and turned face up for a cost
  function fxMorphKw(fx) { return fx ? fx.keywords.find(k => (k.name === 'morph' || k.name === 'megamorph' || k.name === 'disguise') && k.param) || null : null; }
  // what this face-down card is when face up (its controller may look at it, CR 708.5)
  function fxFaceUpOf(c) { return fxOf(Object.assign({}, c, { faceDown: false, _fdChars: false })); }
  // casting a card face down as a 2/2 creature spell for {3} (CR 702.37c, 702.168a)
  async function fxCastFaceDown(c, kind) {
    const loc = findCard(c.uid); if (!loc || loc.zone !== 'hand') return;
    if (!rulesGate(isMyTurn() && MAIN_PHASES.includes(state.phase) && state.stack.length === 0, 'A face-down creature spell can only be cast at sorcery speed.', '702.37c')) return;
    if (state.fxBusy) return;
    state.fxBusy = true;
    c.faceDown = true; c._fdChars = true; c._fdKind = kind;
    let ok = false;
    try {
      log(`You cast a card face down for {3}. Tap that much mana.`);
      ok = await fxCast(c, 'me', { fromZone: 'hand', faceDown: true });
      if (ok) fxAfterStackChange();
    } finally {
      state.fxBusy = false;
      if (!ok) { const l = findCard(c.uid); if (l && l.zone === 'hand') { c.faceDown = false; c._fdChars = false; delete c._fdKind; } }
    }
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
  // ascend (CR 702.131): ten or more permanents and a permanent with ascend gives the city's blessing for the rest of the game;
  // an instant or sorcery with ascend checks as it resolves
  function fxBlessCheck(seat, spellAscend) {
    const p = P(seat);
    if (!p || p.blessed || !isLocalSeat(seat) || typeof fxOf !== 'function') return;
    const bf = p.zones.battlefield;
    if (bf.length < 10) return;
    if (!spellAscend && !bf.some(o => { if (o.faceDown) return false; const f = fxOf(o); return !!(f && f.ascend); })) return;
    p.blessed = true;
    log(`${pname(seat)} got the city's blessing.`);
  }
  function checkStateBasedActions() {
    if (!settings.autoSBA || settings.rulesMode === 'off' || !state.started) return;
    if (typeof fxOn === 'function' && fxOn()) Object.keys(state.players).forEach(s => fxBlessCheck(s));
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
        if (FX && fxSagaDone(c)) dying.push([c, '714.4', 'its last chapter is done']);
      });
      dying.forEach(([c, rule, why]) => {
        if (rule !== '704.5f' && rule !== '704.5i' && rule !== '714.4' && fxTryRegen(c)) return;
        moveCard(c.uid, seat, 'graveyard', { silent: true });
        if (rule === '714.4') { log(`${pname(seat)} sacrificed ${nm(c)} after its last chapter.`); fxSacrificed(seat, c); return; }
        advise(`${nm(c)} was put into the graveyard (${why}).`, 'warning', rule);
        toast(`${escapeHtml(c.name)} died — ${why}.`, 'warn', rule, [{ label: 'Undo', fn: undo }]);
      });
      // state triggers (CR 603.8): "when you control no islands, sacrifice ~" goes on the stack once until it resolves
      if (FX && fxOn()) p.zones.battlefield.forEach(c => {
        if (c.faceDown) return;
        const fo = fxOf(c); const st = fo && fo.statics.find(x => x.sacIfNone && x.status === 'auto'); if (!st) return;
        const want = String(st.sacIfNone).toLowerCase();
        const none = !p.zones.battlefield.some(o => new RegExp(`\\b${want}s?\\b`).test(fxTypeLine(o).toLowerCase()));
        if (!none) { delete c._stateSac; return; }
        if (c._stateSac && state.stack.some(it => it.fx && it.fx.srcUid === c.uid && it.fx.stateSac)) return;
        c._stateSac = true;
        const it = fxPushAbility(c, seat, { text: st.text, targets: [], ops: [{ op: 'sacSelf' }], unparsed: [], status: 'auto' }, [], { kindLabel: 'trigger', isTrigger: true });
        if (it && it.fx) it.fx.stateSac = true;
      });
      // Dark Depths (CR 603.8): "when ~ has no ice counters on it, ..." goes on the stack once until it resolves
      if (FX && fxOn()) p.zones.battlefield.forEach(c => {
        if (c.faceDown) return;
        const fo = fxOf(c); const st = fo && fo.statics.find(x => x.stateNoCounters && x.status === 'auto'); if (!st) return;
        if ((c.counters || {})[st.stateNoCounters] > 0) { delete c._stateNoC; return; }
        if (c._stateNoC && state.stack.some(it => it.fx && it.fx.srcUid === c.uid && it.fx.stateNoC)) return;
        c._stateNoC = true;
        const it = fxPushAbility(c, seat, st.effect, [], { kindLabel: 'trigger', isTrigger: true });
        if (it && it.fx) it.fx.stateNoC = true;
      });
      // 704.5j legend rule — the player chooses, so offer the choice instead of guessing
      const legends = {};
      // Sakashima, Mirror Gallery: "the legend rule doesn't apply to permanents you control"
      const noLegend = p.zones.battlefield.some(x => !x.faceDown && ((fxOf(x) || {}).statics || []).some(st => st.noLegendRule && st.status === 'auto'));
      if (!noLegend) p.zones.battlefield.forEach(c => { if (typesOf(c).isLegendary && !c.faceDown && !c.isToken) (legends[c.name] = legends[c.name] || []).push(c); });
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

  // Platinum Angel (CR 104.3, 104.2): a static that says a player can't lose, or that their opponents can't win
  function fxStaticsOn(seat, key) { const p = P(seat); return p && !p.eliminated ? p.zones.battlefield.filter(o => !o.faceDown && ((fxOf(o) || {}).statics || []).some(st => st[key] && st.status === 'auto')) : []; }
  function fxCantLoseBy(seat) {
    if (!fxOn()) return null;
    const own = fxStaticsOn(seat, 'cantLose')[0]; if (own) return own;
    for (const o of fxOppsOf(seat)) { const x = fxStaticsOn(o, 'oppCantLose')[0]; if (x) return x; }
    return null;
  }
  function fxCantWinBy(seat) {
    if (!fxOn()) return null;
    for (const o of fxOppsOf(seat)) { const x = fxStaticsOn(o, 'oppCantWin')[0]; if (x) return x; }
    return null;
  }
  function eliminate(seat, why, rule) {
    const p = P(seat);
    if (!p || p.eliminated) return;
    // a concession always works (CR 104.3a); anything else is stopped by "you can't lose the game"
    if (why !== 'concession' && state.mode !== 'replay') {
      const by = fxCantLoseBy(seat);
      if (by) {
        const note = `${by.uid}:${why}`;
        if (p._cantLoseNote !== note) { p._cantLoseNote = note; advise(`${pname(seat)} would lose (${escapeHtml(why)}), but ${nm(by)} says ${seat === 'me' ? 'you' : 'they'} can't lose the game.`, 'warning', '104.3'); }
        return;
      }
    }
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
  let renderCount = 0;
  function render() {
    renderCount++;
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
    fxDecorate();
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
    e.classList.toggle('back', !!showBack);
    e.classList.toggle('facedown-mine', !!(c.faceDown && !hidden));
    e.classList.toggle('selected', state.selection.has(c.uid));
    e.classList.toggle('attacking', !!(state.attackers.has(c.uid) || (state.incoming && state.incoming.attackers.includes(c.uid)) || (P(ctx.seat) && (P(ctx.seat).attacking || []).some(x => x.uid === c.uid))));
    e.classList.toggle('blocking', state.blocks.has(c.uid));
    e.classList.toggle('sick', !!(ctx.zone === 'battlefield' && c.sick && typesOf(c).isCreature && !c.faceDown));
    e.classList.toggle('token', !!c.isToken);
    e.classList.toggle('dfc', !!(!showBack && hasBackFace(c)));
    e.classList.toggle('is-commander', !!c.isCommander);
    e.classList.toggle('target-candidate', !!state.mode2 && state.mode2.kind !== 'fx' && ctx.zone === 'battlefield');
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
    if (c.mut && ctx.zone === 'battlefield') tags.push(`Mutated: ${c.mut.length} cards`);
    if (c.doesntUntap && ctx.zone === 'battlefield') tags.push("Doesn't untap");
    else if (c._skipUntap && ctx.zone === 'battlefield') tags.push("Won't untap next turn");
    if (c.classLevel > 1 && ctx.zone === 'battlefield') tags.push(`Level ${c.classLevel}`);
    if (c.goaded && c.goaded.length && ctx.zone === 'battlefield') tags.push('Goaded');
    if (c.enchantedPlayer && ctx.zone === 'battlefield' && P(c.enchantedPlayer)) tags.push(`On ${pname(c.enchantedPlayer)}`);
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
      document.body.classList.toggle('cmd-format', !!isCommanderFormat());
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
    seatEl.classList.toggle('active-turn', !!(state.activeSeat === seat && state.started));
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
    if (p.initiative) chipData.push({ k: 'initiative', label: 'Initiative', cls: 'chip-gold' });
    if (p.dungeon && DUNGEONS[p.dungeon.id]) chipData.push({ k: 'dungeon', label: `${DUNGEONS[p.dungeon.id].name.replace(/^Dungeon of the /, '')}: ${DUNGEONS[p.dungeon.id].rooms[p.dungeon.room][0]}`, cls: '' });
    if (p.dungeonsDone) chipData.push({ k: 'dungeonsDone', label: `${p.dungeonsDone} dungeon${p.dungeonsDone === 1 ? '' : 's'} done`, cls: '' });
    if (p.ring) chipData.push({ k: 'ring', label: `Ring ${p.ring}`, cls: p.ring >= 4 ? 'chip-gold' : '' });
    if (p.speed != null) chipData.push({ k: 'speed', label: `Speed ${p.speed}`, cls: p.speed >= 4 ? 'chip-gold' : '' });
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
    plate.classList.toggle('can-edit', !!(canControl(seat) || (state.mode === 'mp' && p.isRemote)));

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
      if (c.row !== 'front' && c.row !== 'back') c.row = defaultRow(c);   // a permanent never goes missing for want of a row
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
    n.classList.toggle('stacked', !!s.stack);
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
      const playable = state.started && (settings.rulesMode === 'off' || (t.isLand ? (isMyTurn() && MAIN_PHASES.includes(state.phase) && me().landsThisTurn < 1) : (t.isInstant || t.hasFlash || fxFlashFor('me', c)) || (isMyTurn() && MAIN_PHASES.includes(state.phase) && !state.stack.length)));
      n.classList.toggle('playable', !!playable);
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
      const sp = document.querySelector(`#stack-cards-container .card[data-uid="${CSS.escape(uid)}"]`);
      if (sp) return sp;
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
    // putting a card from your hand into your graveyard is discarding it (CR 701.8)
    if (srcZone === 'hand' && t.kind === 'graveyard') fxDiscarded('me', uids);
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
    else if (zone === 'command' && canControl(seat)) fxCastFrom(cardByUid(uid), 'command', {});
    else if ((zone === 'graveyard' || zone === 'exile') && node.closest('.zone-viewer') && canControl(seat)) { checkpoint('Return to hand'); moveCard(uid, 'me', 'hand'); }
  }

  // ── Interaction modes (arrow / attach / counter brush) ────
  function setMode(m) {
    const prev = state.mode2;
    state.mode2 = m;
    // leaving a target choice any other way (Esc, right-click, Cancel) cancels the cast
    if (prev && prev.kind === 'fx' && prev._pending && prev !== m) { prev._pending = false; prev.settle(null); }
    document.body.classList.toggle('mode-active', !!m);
    document.body.dataset.mode = m ? m.kind : '';
    const banner = $('#mode-banner');
    if (m && m.kind === 'fx') { banner.style.display = ''; banner.innerHTML = `<span>${modeHint()}</span>${m.upTo ? '<button class="mode-cancel fx-done" data-act="fxDone">Done</button>' : ''}<button class="mode-cancel" data-act="cancelMode">Cancel (Esc)</button>`; }
    else if (m) { banner.style.display = ''; banner.innerHTML = `<span>${modeHint()}</span><button class="mode-cancel" data-act="cancelMode">Done (Esc)</button>`; }
    else banner.style.display = 'none';
    requestRender();
  }
  function modeHint() {
    const m = state.mode2;
    if (!m) return '';
    if (m.kind === 'arrow') return 'Click a card or player to point the arrow at.';
    if (m.kind === 'attach') return `Click the permanent to attach ${escapeHtml(cardByUid(m.uid) ? cardByUid(m.uid).name : 'this card')} to.`;
    if (m.kind === 'counter') return `Counter brush: click a permanent to add a ${escapeHtml(m.key)} counter, right-click to remove one.`;
    if (m.kind === 'fx') return fxModeHint(m);
    return '';
  }
  function handleModeClick(e) {
    const m = state.mode2;
    if (m.kind === 'fx') return fxModeClick(e);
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
        fxDirty();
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
    pv.classList.toggle('two', !!hasBackFace(c));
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
    if (c.mut) right.appendChild(el('div', 'insp-note', `Mutated, top to bottom: ${c.mut.map(x => x.chars.name).join(', ')}`));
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
  // dialog text is plain text: undo any HTML escaping a caller applied, so "Urza's" never shows as "Urza&#039;s"
  const plainText = (t) => String(t == null ? '' : t).replace(/<\/?strong>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, '&');
  function ask({ title, fields = [], ok = 'OK', message = '' }) {
    title = plainText(title); message = plainText(message); ok = plainText(ok);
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
          (f.options || []).forEach(o => { if (typeof o !== 'object' || !o) o = { label: String(o), value: String(o) }; const op = el('option', '', o.label); op.value = o.value; input.appendChild(op); });   // a plain list of words is its own labels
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
    if (!multi) items.push(...fxMenuItems(c, seat));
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
    { const mk = c.faceDown && fxOn() ? fxMorphKw(fxFaceUpOf(c)) : null;
      items.push({ label: c.faceDown ? (mk ? `Turn face up (${mk.name} ${String(mk.param).toUpperCase()})` : 'Turn face up') : 'Turn face down', fn: () => toggleFaceDown(c.uid) }); }
    if (c.attachedTo) items.push({ label: 'Detach', fn: () => { checkpoint('Detach'); c.attachedTo = null; requestRender(); } });
    else items.push({ label: t.isAura ? 'Enchant...' : /\breconfigure\b/i.test(String(faceOf(c).oracle || c.oracle || '')) ? 'Attach manually (no cost)...' : t.isEquipment ? (fxOn() && (fxOf(c) || { activated: [] }).activated.some(a => a.equip) ? 'Attach manually (no cost)...' : 'Equip...') : 'Attach to...', fn: () => setMode({ kind: 'attach', uid: c.uid }) });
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
          { label: typesOf(c).isLand ? 'Play' : 'Cast', kbd: 'Click', fn: () => playFromHand(uid) },
          ...fxHandItems(c),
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
          { label: `Cast commander (tax {${(P(c.owner).cmdTax[c.uid] || 0) * 2}})`, kbd: 'Dbl-click', fn: () => fxCastFrom(c, 'command', {}) },
          { label: 'Reset commander tax', fn: () => { checkpoint('Reset tax'); P(c.owner).cmdTax[c.uid] = 0; requestRender(); } },
          { label: 'Move to', sub: moveSub([uid], seat, 'command') },
          { label: 'Inspect', fn: () => inspectCard(uid) },
        ] : [{ label: 'Inspect', fn: () => inspectCard(uid) }];
      } else if (zone === 'stack') {
        items = canControl(seat) ? [
          { label: 'Resolve', fn: () => { checkpoint('Resolve'); const idx = state.stack.findIndex(s => s.card.uid === uid); const [it] = state.stack.splice(idx, 1); state.stack.push(it); resolveTopOfStack(); } },
          { label: c.isAbility ? 'Remove from the stack' : 'Counter it (to graveyard)', fn: () => { checkpoint('Counter spell'); fxClearArrows(uid); moveCard(uid, seat, 'graveyard'); } },
          { label: 'Return to hand', fn: () => { checkpoint('Stack to hand'); moveCard(uid, seat, 'hand'); } },
          { label: 'Inspect', fn: () => inspectCard(uid) },
        ] : [{ label: 'Inspect', fn: () => inspectCard(uid) }];
      } else {
        items = canControl(seat) ? [
          ...(zone === 'graveyard' ? [...fxExileItems(c, seat, 'graveyard'), ...fxGraveItems(c, seat)] : []),
          ...(zone === 'exile' ? fxExileItems(c, seat) : []),
          { label: 'Move to', sub: moveSub([uid], seat, zone) },
          { label: 'To hand', fn: () => { checkpoint('To hand'); moveCard(uid, seat, 'hand'); } },
          { label: 'To battlefield', fn: () => { checkpoint('To battlefield'); moveCard(uid, seat, 'battlefield'); } },
          { label: 'Inspect', kbd: 'I', fn: () => inspectCard(uid) },
        ] : [...(zone === 'exile' ? fxExileItems(c, seat) : []), { label: 'Inspect', fn: () => inspectCard(uid) }];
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
        ...fxTopItems(seat),
      ];
    }
    const arr = P(seat).zones[zone] || [];
    return [
      { label: `Open ${zone} (${arr.length})`, fn: () => openViewer(seat, zone) },
      ctl && arr.length && zone === 'graveyard' && { label: 'Exile entire graveyard', danger: true, fn: () => { checkpoint('Exile graveyard'); [...arr].forEach(c => moveCard(c.uid, seat, 'exile', { silent: true })); log(`${pposs(seat, true)} graveyard was exiled.`); } },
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
    const onDone = scryState.onDone;
    scryState = null;
    hideOverlay('scry-overlay');
    requestRender();
    if (onDone) onDone();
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
  async function finishMulligan() {
    hideOverlay('mulligan-overlay');
    hidePreview();
    log(`You kept ${me().zones.hand.length} cards.`);
    mullState = null;
    await fxLeylines();
    state.undo = [];
    beginFirstTurn();
  }
  // Leyline of the Void, Leyline of Sanctity: may begin the game on the battlefield (CR 103.6a)
  async function fxLeylines() {
    if (!fxOn()) return;
    const isLey = (c) => { const fx = fxOf(c); return !!(fx && fx.statics.some(s => s.leyline)); };
    for (const [seat, p] of Object.entries(state.players)) {
      if (!isLocalSeat(seat) || p.eliminated) continue;
      for (const c of p.zones.hand.filter(isLey)) {
        if (!p.zones.hand.some(x => x.uid === c.uid)) continue;
        const st = fxOf(c).statics.find(s => s.leyline);
        if (st.notFirst && seat === state.firstSeat) continue;
        const gem = !!st.gemExile;
        if (gem && p.zones.hand.length < 2) continue;
        const go = fxHuman(seat) ? await confirmDialog(c.name, `Begin the game with ${c.name} on the battlefield?${gem ? ' You exile another card from your hand.' : ''}`, 'Put it onto the battlefield') : true;
        if (!go) continue;
        moveCard(c.uid, seat, 'battlefield', { silent: true });
        if (st.luck) { const bc = cardByUid(c.uid); if (bc) bc.counters.luck = (bc.counters.luck || 0) + 1; }
        log(`${pname(seat)} began the game with ${nm(c)} on the battlefield.`);
        if (gem) {
          const pool = p.zones.hand.slice();
          let uid = null;
          if (fxHuman(seat)) { const got = await fxPick({ title: `${c.name}: exile a card from your hand`, cards: pool.map(card => ({ card })), min: 1, max: 1, ok: 'Exile', allowCancel: false }); uid = got && got[0]; }
          if (!uid && pool.length) uid = pool.slice().sort(fxWorst)[0].uid;
          if (uid) { const ex = cardByUid(uid); moveCard(uid, seat, 'exile', { silent: true }); log(`${pname(seat)} exiled ${ex ? nm(ex) : 'a card'} from their hand for ${nm(c)}.`); }
        }
      }
    }
    requestRender();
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
        fxPhaseIn('me');
        if (me().flashSorc != null && me().flashSorc < state.turn) delete me().flashSorc;
        if (me().prot && me().prot.turn < state.turn) { delete me().prot; log('Your protection from everything ended.'); }
        fxEndNextTurnKws('me');
        if (settings.autoUntap) untapAll('me', true);
        me().zones.battlefield.forEach(c => { c.sick = false; });
        me().landsThisTurn = -fxExtraLands('me');
      }
      if (phase === 'draw' && !opts.skipDraw && settings.autoDraw) { const sk = fxSkipDraw('me'); if (sk) log(`${escapeHtml(sk)}: you skip your draw step.`); else if (fxDredgeOptions('me').length) fxDrawOrDredge('me', 1, { noCheckpoint: true }); else drawCard('me', 1, { noCheckpoint: true }); }
      if (phase === 'cleanup') {
        cleanupDamage('me');
        if (me().zones.hand.length > 7 && !fxNoMaxHand('me')) {
          advise(`You have ${me().zones.hand.length} cards in hand — discard down to seven.`, 'warning', '402.2');
          toast(`Discard down to 7 (you have ${me().zones.hand.length}).`, 'warn', '402.2');
        }
      }
    }
    if (phase === 'untap' && state.started) { const ap = P(state.activeSeat); if (ap && ap._tcTurn !== state.turn) { ap._tcTurn = state.turn; ap.turnsBegun = (ap.turnsBegun || 0) + 1; } fxSeedborn(state.activeSeat); }
    if (state.started && isLocalSeat(state.activeSeat)) fxOnPhase(phase, state.activeSeat);
    // every step reaches the table, so "at the beginning of each upkeep" triggers fire for everyone (CR 503.1)
    if (state.started && state.mode === 'mp' && state.activeSeat === 'me') mpSend('phase', { phase, turn: state.turn });
    requestRender();
  }
  // Seedborn Muse: "untap all permanents you control during each other player's untap step" (CR 502.3)
  function fxSeedborn(active) {
    if (!FX || typeof fxOn !== 'function' || !fxOn()) return;
    state.seats.forEach(s => {
      if (s === active || !isLocalSeat(s) || !P(s) || P(s).eliminated) return;
      if (state.mode === 'mp' && s !== 'me') return;
      // Bender's Waterskin: "untap ~ during each other player's untap step"
      P(s).zones.battlefield.forEach(o => { if (o.faceDown || !o.tapped || o.doesntUntap) return; const f = fxOf(o); if (f && f.statics.some(st => st.untapOthers === 'self' && st.status === 'auto') && !typesOf(o).noUntap) { o.tapped = false; fxNoteUntap([o]); log(`${nm(o)} untapped during ${pposs(active, false)} untap step.`); } });
      // every Seedborn-style source: "permanents" untaps all, "artifacts" (Unwinding Clock) only that kind
      const srcs = [];
      P(s).zones.battlefield.forEach(o => { if (o.faceDown) return; const f = fxOf(o); if (f) f.statics.forEach(st => { if (st.seedborn && st.status === 'auto') srcs.push({ o, kind: st.seedborn === true ? null : st.seedborn }); }); });
      srcs.forEach(({ o: src, kind }) => {
        let n = 0;
        P(s).zones.battlefield.forEach(c => { if (c.tapped && !c.doesntUntap && !typesOf(c).noUntap && (!kind || fxMatches(c, kind))) { c.tapped = false; n++; fxNoteUntap([c]); } });
        if (n) log(`${pname(s)} untapped ${n} ${kind ? kind : 'permanent'}${n === 1 ? '' : 's'} with ${nm(src)}.`);
      });
    });
  }
  // "you gain protection from everything" (The One Ring): no damage, no targeting (CR 702.16)
  function fxProtected(seat) { return !!(P(seat) && P(seat).prot); }
  // phasing (CR 702.26): phased-out permanents are treated as though they don't exist, and phase in before their controller untaps
  function fxPhaseIn(seat) {
    const p = P(seat); if (!p || !p.phasedOut || !p.phasedOut.length) return;
    const back = p.phasedOut.splice(0);
    back.forEach(c => p.zones.battlefield.push(c));
    delete p.phasedOut;
    fxDirty();
    log(`${back.length} permanent${back.length === 1 ? '' : 's'} phased in for ${pname(seat)}.`);
  }
  // Orcish Bowmasters: the first card a player draws in their own draw step (CR 504.1)
  function fxDrawStepFirst(seat) {
    const p = P(seat); if (!p) return false;
    const ph = p.isRemote ? (p.phase || state.phase) : state.phase;
    if (ph !== 'draw' || state.activeSeat !== seat || p._dsT === state.turn) return false;
    p._dsT = state.turn;
    return true;
  }
  // War Room: the number of colors in your commanders' color identity
  // your commanders' color identity (CR 903.4): null when you have no commander
  function fxCmdIdentity(seat) {
    const p = P(seat); if (!p) return null;
    const all = Object.values(p.zones).flat().filter(c => c && c.isCommander);
    if (!all.length) return null;
    const out = new Set();
    all.forEach(c => { const own = c.ci != null && c.ci !== '' ? c.ci : String(c.colors || '') + String(c.manaCost || '') + String(c.oracle || ''); String(own).toUpperCase().replace(/[^WUBRG]/g, '').split('').forEach(x => out.add(x)); });
    return out;
  }
  function fxCmdColors(seat) {
    const p = P(seat); if (!p) return 0;
    const all = Object.values(p.zones).flat().filter(c => c && c.isCommander);
    return new Set(all.map(c => String(c.colors || '').replace(/[^WUBRG]/g, '')).join('').split('').filter(Boolean)).size;
  }
  // Propaganda, Ghostly Prison: the total tax to attack a player (CR 508.1h)
  function fxAttackTax(def) {
    const p = P(def); if (!p) return 0;
    const per = (k) => p.zones.battlefield.filter(x => !x.faceDown && new RegExp(`\\b${k}\\b`, 'i').test(faceOf(x).typeLine || '')).length;
    return p.zones.battlefield.reduce((s, o) => { if (o.faceDown) return s; const f = fxOf(o); return s + (f ? f.statics.filter(st => st.attackTax || st.attackTaxPer).reduce((a, st) => a + (st.attackTaxPer ? per(st.attackTaxPer) : st.attackTax), 0) : 0); }, 0);
  }
  // Norn's Annex: Phyrexian symbols owed for each attacker (each is paid with one mana of its color or 2 life, CR 107.4f)
  function fxAttackTaxPhy(def) {
    const p = P(def); if (!p) return [];
    const out = [];
    p.zones.battlefield.forEach(o => { if (o.faceDown) return; ((fxOf(o) || {}).statics || []).forEach(st => { if (st.attackTaxPhy && st.status === 'auto') out.push(st.attackTaxPhy); }); });
    return out;
  }
  // Faeburrow Elder: the number of colors among permanents a player controls
  function fxColorsAmong(seat) {
    const p = P(seat); if (!p) return 0;
    const set = new Set();
    p.zones.battlefield.forEach(o => { if (!o.faceDown) String(faceOf(o).colors || '').replace(/[^WUBRG]/g, '').split('').forEach(x => x && set.add(x)); });
    return set.size;
  }
  // "spells you control can't be countered" (Chimil, Allosaurus Shepherd), "~ can't be countered", Veil of Summer
  function fxUncounterable(card, seat) {
    const tfx = fxOf(card);
    if (tfx && tfx.spell && tfx.spell.uncounterable) return true;
    if (tfx && tfx.statics.some(st => st.selfUncounter)) return true;
    const p = P(seat); if (!p) return false;
    if (p.eotUncounter === state.turn) return true;
    if (card._uncounterTurn === state.turn) return true;   // Mistrise Village: "the next spell you cast this turn"
    const t = typesOf(card), col = String(card.colors || '');
    return p.zones.battlefield.some(o => {
      if (o.faceDown) return false; const f = fxOf(o);
      return f && f.statics.some(st => {
        if (!st.uncounter || st.status !== 'auto') return false;
        const k = st.uncounter.only;
        if (!k) return true;
        const C = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
        if (C[k]) return col.includes(C[k]);
        if (k === 'creature') return !!t.isCreature;
        if (k === 'noncreature') return !t.isCreature;
        if (k === 'instant and sorcery') return !!(t.isInstant || t.isSorcery);
        if (k === 'creature and enchantment') return !!(t.isCreature || t.isEnchantment);   // Destiny Spinner
        if (k === 'artifact and creature') return !!(t.isArtifact || t.isCreature);
        return false;
      });
    });
  }
  function fxDrawCount(seat) { const p = P(seat); if (!p) return 1; if (p._drawT !== state.turn) { p._drawT = state.turn; p._drawN = 0; } p._drawN = (p._drawN || 0) + 1; return p._drawN; }
  function cleanupDamage(seat) {
    // CR 514.2: damage wears off and "until end of turn" effects end — for every local board
    Object.values(state.players).forEach(p => { if (!p.isRemote) p.zones.battlefield.forEach(c => { c.damage = 0; c._deathtouched = false; c.ptMod = { p: 0, t: 0 }; c.eotKws = null; c.eotFlags = null; c.eotTrigs = null; c.regen = 0; if (c._eotTl) { c.typeLine = c._eotTl; c._eotTl = null; } if (c._cloneEOT && c._orig) { const was = c.name; Object.assign(c, c._orig); delete c._orig; delete c._cloneEOT; fxDirty(); log(`${escapeHtml(was)} is ${nm(c)} again.`); } }); });
    fxReturnBorrowed(false);
  }
  // CR 701.15b: a regeneration shield replaces one destruction (not toughness 0 or sacrifice).
  function fxTryRegen(c) {
    // umbra armor (CR 702.89): the Aura is destroyed instead, and the creature's damage is removed
    if (c) { const f = findCard(c.uid); const aura = f && P(f.seat) ? Object.entries(state.players).filter(([st]) => isLocalSeat(st)).flatMap(([, p]) => p.zones.battlefield).find(a => a.attachedTo === c.uid && /\b(?:umbra|totem) armor\b/i.test(String(faceOf(a).oracle || a.oracle || ''))) : null;
      if (aura) { const af = findCard(aura.uid); c.damage = 0; c._deathtouched = false; if (af) moveCard(aura.uid, af.seat, 'graveyard', { silent: true }); log(`${nm(aura)} was destroyed instead of ${nm(c)} (umbra armor).`); toast(`${escapeHtml(aura.name)} saved ${escapeHtml(c.name)}.`, 'info', '702.89'); return true; } }
    if (!c || !(c.regen > 0)) return false;
    c.regen--; c.tapped = true; c.damage = 0; c._deathtouched = false;
    state.attackers && state.attackers.delete && state.attackers.delete(c.uid);
    state.blocks && state.blocks.delete && state.blocks.delete(c.uid);
    log(`${nm(c)} regenerated: tapped, damage removed and out of combat.`);
    toast(`${escapeHtml(c.name)} regenerated.`, 'info', '701.15');
    return true;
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
    state.turn = 1; state.dayNight = null;
    state.myTurnCount = 0;
    state.activeSeat = state.firstSeat;
    advise(`${state.firstSeat === 'me' ? 'You are' : pname(state.firstSeat) + ' is'} on the play. Good luck!`, 'success');
    if (state.firstSeat === 'me') startMyTurn({ skipDraw: state.seats.length === 2 });
    else if (state.mode !== 'mp') runOpponentTurn(state.firstSeat);
    requestRender();
  }

  async function startMyTurn(opts = {}) {
    state.activeSeat = 'me';
    state.myTurnCount++;
    state.attackers.clear();
    setPhase('untap', { silent: true });
    setPhase('upkeep', { silent: true });
    await fxSettle();
    setPhase('draw', { silent: true, skipDraw: opts.skipDraw });
    if (opts.skipDraw) advise('You are on the play and skip your first draw.', 'log', '103.8a');
    await fxSettle();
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
    // additional combat phases that come right after a main phase or a combat, with no main phase between (Full Throttle)
    if (ph === 'main1') { if (fxChainCombat(true)) return; fxUntapAttackedNow(); setPhase('beginCombat', { silent: true }); setPhase('declareAttackers'); log('Combat — declare attackers.'); mpSendPhase(); return; }
    if (ph === 'beginCombat') { setPhase('declareAttackers'); mpSendPhase(); return; }
    if (ph === 'declareAttackers' || ph === 'declareBlockers' || ph === 'combat') { resolveMyCombat(); return; }
    if (ph === 'endCombat') { if (fxAfterCombat()) return; setPhase('main2'); mpSendPhase(); return; }
    if (ph === 'main2' && fxChainCombat()) { state.extraCombat.afterMain2 = true; return; }
    // an additional combat phase followed by an additional main phase (CR 500.8)
    if (ph === 'main2' && state.extraCombat && state.extraCombat.turn === state.turn && state.extraCombat.n > 0) { state.extraCombat.n--; state.extraCombat.done = (state.extraCombat.done || 0) + 1; if (state.extraCombat.untap && state.extraCombat.untap.length) { const us = state.extraCombat.untap.shift(); if (isLocalSeat(us)) { P(us).zones.battlefield.forEach(x => { if (x.tapped && typesOf(x).isCreature) setTapped(x, false); }); log(`${pname(us)} untapped all creatures they control for the additional combat.`); } } fxUntapAttackedNow(); state.attackers.clear(); state.blocks.clear(); setPhase('beginCombat', { silent: true }); setPhase('declareAttackers'); log('Additional combat — declare attackers.'); mpSendPhase(); return; }
    if (ph === 'main2' || ph === 'end' || ph === 'cleanup') { endTurn(); return; }
    const ni = state.phaseIdx + 1;
    setPhase(PHASE_ORDER[ni] || 'main1');
    mpSendPhase();
  }

  // additional combat phases that come right after a main phase or a combat, with no main phase between (Full Throttle, CR 500.8)
  function fxChainCombat(fromMain1) { const ec = state.extraCombat; if (!(ec && ec.turn === state.turn && ec.chain > 0)) return false; if (fromMain1 && !ec.chainAfterCombat) ec.chain++; ec.chainAfterCombat = true; ec.chain--; ec.done = (ec.done || 0) + 1; fxUntapAttackedNow(); state.attackers.clear(); state.blocks.clear(); setPhase('beginCombat', { silent: true }); setPhase('declareAttackers'); log('Additional combat — declare attackers.'); mpSendPhase(); return true; }
  // after a combat ends: start a chained combat, end the turn if the chain began in main phase 2, or go on to main phase 2
  function fxAfterCombat() { const ec = state.extraCombat; if (ec && ec.turn === state.turn && ec.chain > 0 && ec.chainAfterCombat && fxChainCombat()) return true; if (ec && ec.turn === state.turn && ec.afterMain2) { ec.afterMain2 = false; endTurn(); return true; } return false; }

  // Full Throttle: untap every creature that attacked this turn as a combat begins
  function fxUntapAttackedNow() {
    const u = state.fxUntapAttacked; if (!u || u.turn !== state.turn) return;
    let n = 0;
    Object.keys(state.players).forEach(s2 => { if (!isLocalSeat(s2) || !P(s2)) return; P(s2).zones.battlefield.forEach(x => { if (x.tapped && x._attackedTurn === state.turn && typesOf(x).isCreature) { setTapped(x, false); n++; } }); });
    if (n) log(`${escapeHtml(u.name || "It")}: untapped ${n} creature${n === 1 ? '' : 's'} that attacked this turn.`);
  }
  async function endTurn() {
    if (!state.started || !isMyTurn() || state.aiBusy || state.fxEnding) return;
    if (state.stack.length) { toast('Resolve the stack before ending your turn.', 'warn'); return; }
    if (state.attackers.size && ['declareAttackers'].includes(state.phase)) { state.attackers.forEach((s, uid) => { const c = cardByUid(uid); if (c && c._atkTapped) { c.tapped = false; c._atkTapped = false; } }); state.attackers.clear(); }
    checkpoint('End turn');
    setPhase('end', { silent: true });
    state.fxEnding = true;
    try { await fxSettle(); } finally { state.fxEnding = false; }
    if (state.gameOver) return;
    setPhase('cleanup', { silent: true });
    state.arrows = state.arrows.filter(a => a.from.seat !== 'me');
    passTurn();
  }

  function passTurn() {
    // extra turns go most recent first, then the normal order picks up where it left off (CR 500.7)
    let next = null, nextExtra = null;
    while (state.extraTurns && state.extraTurns.length && !next) {
      const x = state.extraTurns.pop(); const xid = (state.extraIds || []).pop() || null; if (!P(x) || P(x).eliminated) continue;
      // Trouble in Pairs: "if an opponent would begin an extra turn, that player skips that turn instead"
      const stop = fxOppsOf(x).map(P).filter(Boolean).flatMap(p => p.zones.battlefield).find(c => !c.faceDown && ((fxOf(c) || {}).statics || []).some(st => st.oppSkipExtra && st.status === 'auto'));
      if (stop) { log(`${nm(stop)}: ${pname(x)} ${x === 'me' ? 'skip' : 'skips'} that extra turn.`); continue; }
      next = x; nextExtra = xid;
    }
    if (next) { if (!state.turnResume) state.turnResume = state.activeSeat; log(`${next === 'me' ? 'You take' : pname(next) + ' takes'} an extra turn.`); }
    else { const from = state.turnResume && P(state.turnResume) ? state.turnResume : state.activeSeat; state.turnResume = null; next = nextAliveSeat(from); }
    const prevSeat = state.activeSeat;
    if (!(P(next) && P(next).isDummy)) { dayNightAdvance(prevSeat); state.turn++; }
    state.activeSeat = next;
    state.curExtraId = nextExtra;
    state.phase = 'untap'; state.phaseIdx = 0;
    playAudioSound('phase_step');
    if (state.mode === 'mp') {
      mpSend('turn', { active: P(next).mpSeat || state.mpMySeat, turn: state.turn, resume: state.turnResume ? (P(state.turnResume).mpSeat || state.mpMySeat) : null, dn: state.dayNight || null });
      if (next === 'me') startMyTurn();
      else { log(`${pposs(next, true)} turn.`); requestRender(); }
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
  // Silent Arbiter and the like: the smallest cap in play on attackers or blockers each combat; 'you' caps count only creatures attacking that player
  function fxCombatLimit(kind, def) {
    const out = { all: Infinity, you: Infinity };
    if (!FX || !fxOn()) return out;
    state.seats.forEach(k => { const q = P(k); if (!q || q.eliminated) return; q.zones.battlefield.forEach(c => { if (c.faceDown) return; const f = fxOf(c); if (!f) return; f.statics.forEach(st => { const L = st.combatLimit; if (!L || L.kind !== kind) return; if (L.you) { if (def === k) out.you = Math.min(out.you, L.n); } else out.all = Math.min(out.all, L.n); }); }); });
    return out;
  }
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
      if (t.cantAttack && !rulesGate(false, `${escapeHtml(c.name)} can't attack.`, '508.1')) return;
    }
    const alive = opponents().filter(o => !o.eliminated);
    let def = targetSeat || (P(state.focusOpp) && !P(state.focusOpp).eliminated ? state.focusOpp : (alive[0] && alive[0].id));
    // Alexios: "can't attack its owner": with no player picked, it goes at an opponent it can attack
    if (!targetSeat && def && t.noAtkOwner && fxVowBlocks(c, def)) { const alt = alive.find(o => !fxVowBlocks(c, o.id)); if (alt) def = alt.id; }
    if (!def) return;
    // Promise of Loyalty: a creature with a vow counter can't attack the player who made it promise (CR 508.1c)
    { const lim = fxCombatLimit('attack', def); const nAll = state.attackers.size + (state.attackers.has(uid) ? 0 : 1); const nYou = [...state.attackers].filter(([u, d]) => d === def && u !== uid).length + 1;
      if (nAll > lim.all && !rulesGate(false, `No more than ${lim.all === 1 ? 'one creature' : lim.all + ' creatures'} can attack each combat.`, '508.1c')) return;
      if (nYou > lim.you && !rulesGate(false, `No more than ${lim.you === 1 ? 'one creature' : lim.you + ' creatures'} can attack ${escapeHtml(pname(def))} each combat.`, '508.1c')) return; }
    { const need = fxAtkUnless(c, def); if (need && !rulesGate(false, `${escapeHtml(c.name)} can't attack unless ${escapeHtml(pname(def))} controls ${/^[aeiou]/.test(need) ? 'an' : 'a'} ${escapeHtml(need)}.`, '508.1c')) return; }
    if (fxVowBlocks(c, def) && !fxAtkUnless(c, def) && !rulesGate(false, t.noAtkOwner && (c.owner || 'me') === def ? `${escapeHtml(c.name)} can't attack its owner.` : `${escapeHtml(c.name)} has a vow counter and can't attack ${escapeHtml(pname(def))}.`, '508.1c')) return;
    state.attackers.set(uid, def);
    if (!t.hasVigilance && !c.tapped) { c.tapped = true; c._atkTapped = true; }
    playAudioSound('combat_hit');
    requestRender();
  }

  // one combat at a time: a second press of the phase button while attack triggers resolve must not declare the attack again
  var combatBusy = false;
  async function resolveMyCombat() {
    if (combatBusy) return;
    combatBusy = true;
    try { await resolveMyCombatNow(); } finally { combatBusy = false; }
  }
  async function resolveMyCombatNow() {
    if (!state.attackers.size) { setPhase('endCombat', { silent: true }); if (fxAfterCombat()) return; setPhase('main2'); log('No attackers — on to main phase 2.'); mpSendPhase(); return; }
    let byDef = {};
    state.attackers.forEach((def, uid) => { (byDef[def] = byDef[def] || []).push(uid); });
    if (fxOn()) for (const d of Object.keys(byDef)) {
      const per = fxAttackTax(d); const phy = fxAttackTaxPhy(d); if (!per && !phy.length) continue;
      const total = per * byDef[d].length;
      if (phy.length) {
        const nPhy = phy.length * byDef[d].length;
        const sym = phy.map(c => `{${c}/P}`).join('');
        const costTxt = `${total ? `{${total}} and ` : ''}${sym} for each of the ${byDef[d].length} creature${byDef[d].length === 1 ? '' : 's'}`;
        const v = await ask({ title: 'Attack tax', message: `Attacking ${d === 'me' ? 'you' : pname(d)} costs ${costTxt}. Each {${phy[0]}/P} is paid with {${phy[0]}} or 2 life. Tap any mana yourself. If you cancel, those creatures don't attack.`, fields: [{ key: 'n', type: 'number', label: `How many of the ${nPhy} do you pay with 2 life?`, value: 0, min: 0, max: nPhy }], ok: 'Pay' });
        if (v) {
          const lifeN = Math.max(0, Math.min(nPhy, parseInt(v.n, 10) || 0));
          if (lifeN) changeLife('me', -2 * lifeN, { source: 'attack tax' });
          log(`${pname('me')} paid ${total ? `{${total}}, ` : ''}${nPhy - lifeN ? `${nPhy - lifeN} white mana` : ''}${nPhy - lifeN && lifeN ? ' and ' : ''}${lifeN ? `${2 * lifeN} life` : ''} to attack ${pname(d)}.`);
          continue;
        }
      } else {
        const yes = await confirmDialog('Attack tax', `Attacking ${d === 'me' ? 'you' : pname(d)} with ${byDef[d].length} creature${byDef[d].length === 1 ? '' : 's'} costs {${total}}. Pay it? Tap the mana yourself. If you don't, those creatures don't attack.`, `Pay {${total}}`);
        if (yes) { log(`${pname('me')} paid {${total}} to attack ${pname(d)}.`); continue; }
      }
      byDef[d].forEach(u => { const c = cardByUid(u); state.attackers.delete(u); if (c && c._atkTapped) { c.tapped = false; c._atkTapped = false; } });
      delete byDef[d];
      log(`${pname('me')} didn't pay, so those creatures don't attack ${pname(d)}.`);
    }
    if (!state.attackers.size) { setPhase('endCombat', { silent: true }); if (fxAfterCombat()) { requestRender(); return; } setPhase('main2'); log('No attackers — on to main phase 2.'); mpSendPhase(); requestRender(); return; }
    fxOnAttack('me', [...state.attackers.keys()], Object.fromEntries(state.attackers));
    await fxSettle();
    // a trigger may have put tokens onto the battlefield attacking (Adeline, Hero of Bladehold)
    byDef = {};
    state.attackers.forEach((def, uid) => { if (cardByUid(uid)) (byDef[def] = byDef[def] || []).push(uid); });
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
      {
        const all = new Map(state.blocks);
        Object.values(remoteBlocks).forEach(rb => { if (rb) rb.forEach((att, blk) => all.set(blk, att)); });
        fxOnBlocks([...state.attackers.keys()], all);
        await fxSettle();
        await fxNinjutsu(all, byDef);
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
    if (fxAfterCombat()) return;
    setPhase('main2');
    mpSendPhase();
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
      if (typesOf(c).cantBlock && !rulesGate(false, `${escapeHtml(c.name)} can't block.`, '509.1')) return;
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
      if (at.isUnblockable && !rulesGate(false, `${escapeHtml(c.name)} can't be blocked.`, '509.1')) return;
      const why = fxEvasion(bc, c);
      if (why && !rulesGate(false, why, '509.1b')) return;
      state.blocks.set(blk, uid);
      state.pendingBlocker = null;
      $$('.card.pending-block').forEach(n => n.classList.remove('pending-block'));
      playAudioSound('card_play');
      requestRender();
    }
  }
  function confirmBlocks() {
    // "~ must be blocked if able" (CR 509.1c): an unblocked one with a creature free to block it breaks the requirement
    if (FX && fxOn()) {
      const blocked = new Set(state.blocks.values());
      const inc = state.incoming || null; const lured = (inc ? inc.attackers : []).filter(u => !inc.targets || inc.targets[u] === 'me').map(cardByUid).filter(a => a && fxMustBeBlocked(a) && !blocked.has(a.uid));
      const idle = (b) => !state.blocks.has(b.uid) || !fxMustBeBlocked(cardByUid(state.blocks.get(b.uid)));
      const miss = lured.find(a => { const able = P('me').zones.battlefield.filter(b => typesOf(b).isCreature && !b.tapped && idle(b) && canBlock(b, a)); return able.length >= (typesOf(a).hasMenace ? 2 : 1); });
      if (miss && !rulesGate(false, `${escapeHtml(miss.name)} must be blocked if able: block it with a creature that can.`, '509.1c')) return;
    }
    // menace: a creature with menace can't be blocked except by two or more creatures (CR 702.110b)
    const count = {};
    state.blocks.forEach(att => { count[att] = (count[att] || 0) + 1; });
    const lone = Object.entries(count).filter(([att, n]) => n === 1 && cardByUid(att) && typesOf(cardByUid(att)).hasMenace).map(([att]) => att);
    if (lone.length && !rulesGate(false, `${escapeHtml(cardByUid(lone[0]).name)} has menace: block it with two or more creatures, or not at all.`, '702.110b')) return;
    // "~ can't be blocked by more than one creature" (CR 509.1c)
    const over = FX && fxOn() ? Object.entries(count).map(([att, n]) => { const a = cardByUid(att); const fo = a && !a.faceDown ? fxOf(a) : null; const st = fo && fo.statics.find(x => x.maxBlockers && x.status === 'auto'); return st && n > st.maxBlockers ? { a, max: st.maxBlockers } : null; }).find(Boolean) : null;
    if (over && !rulesGate(false, `${escapeHtml(over.a.name)} can't be blocked by more than ${over.max === 1 ? 'one creature' : over.max + ' creatures'}.`, '509.1c')) return;
    { const lim = fxCombatLimit('block').all; if (state.blocks.size > lim && !rulesGate(false, `No more than ${lim === 1 ? 'one creature' : lim + ' creatures'} can block each combat.`, '509.1c')) return; }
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
    const seat = Object.keys(state.players).find(k => state.players[k] === p);
    aiManaSources(p).forEach(c => { if (left > 0) { c.tapped = true; left--; if (seat && typeof fxEvent === 'function') { fxManaRider(c); fxEvent('tappedMana', { uid: c.uid, seat }); fxEvent('tappedManaAny', { uid: c.uid, seat, typeLine: faceOf(c).typeLine || c.typeLine }); } } });
  }
  async function aiCast(seat, c, fromZone) {
    const p = P(seat);
    const tax = fromZone === 'command' ? (p.cmdTax[c.uid] || 0) * 2 : 0;
    state._aiAt = `casting ${c.name}`;
    const ok = await fxCast(c, seat, { fromZone });
    if (!ok) { c._aiSkip = state.turn; return; }
    aiTap(p, (c.cmc || 0) + tax);
    requestRender();
    await sleep(900);
    if (state.gameOver) return;
    state._aiAt = `resolving ${c.name}`;
    await fxSettle();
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
        if (FX) fxEvent('landPlayed', { seat, uid: land.uid });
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
      if (cmd && cmd._aiSkip !== state.turn && (cmd.cmc || 0) + (p.cmdTax[cmd.uid] || 0) * 2 <= mana) { await aiCast(seat, cmd, 'command'); continue; }
      const castable = p.zones.hand.filter(c => !typesOf(c).isLand && (c.cmc || 0) <= mana && c._aiSkip !== state.turn && fxCanCast(c, seat))
        .sort((a, b) => (b.cmc || 0) - (a.cmc || 0) || (typesOf(b).isCreature ? 1 : 0) - (typesOf(a).isCreature ? 1 : 0));
      if (!castable.length) break;
      await aiCast(seat, castable[0], 'hand');
    }
  }
  function canBlock(blocker, attacker) {
    const bt = typesOf(blocker), at = typesOf(attacker);
    if (!bt.isCreature || blocker.tapped || bt.cantBlock || at.isUnblockable) return false;
    if (at.hasFlying && !bt.hasFlying && !bt.hasReach) return false;
    if (state.groundNoBlockTurn === state.turn && !bt.hasFlying) return false;
    if (FX && fxOn() && (blocker.cmc || 0) % 2 === 0) { const bs = fxCtrlOf(blocker.uid); if (bs && fxOppsOf(bs).map(P).filter(Boolean).some(p => p.zones.battlefield.some(x => !x.faceDown && ((fxOf(x) || {}).statics || []).some(st => st.oppBlockEven)))) return false; }
    return !fxEvasion(blocker, attacker);
  }
  // evasion beyond flying (CR 702.14 landwalk, 702.36 fear, 702.13 intimidate, 702.28 shadow,
  // 702.31 horsemanship, 702.118 skulk) and "can't be blocked by creatures with power 2 or less".
  // Returns why the block is illegal, or '' when it's fine.
  function fxEvasion(blocker, attacker) {
    if (!FX || !fxOn()) return '';
    const af = fxOf(attacker), bf = fxOf(blocker);
    const akw = new Set(af ? af.keywords.map(k => k.name) : []), bkw = new Set(bf ? bf.keywords.map(k => k.name) : []);
    fxTempKws(attacker).forEach(k => akw.add(k));
    if (FX && !isRemoteUid(attacker.uid)) { const ga = fxGrants().get(attacker.uid); if (ga) ga.kws.forEach(k => akw.add(k)); }
    (attacker.kwWire || []).forEach(k => akw.add(k));
    const an = escapeHtml(faceOf(attacker).name || attacker.name);
    const bcol = String(blocker.colors || ''), acol = String(attacker.colors || '');
    if (attacker.evadeSeatEot && attacker.evadeSeatEot.turn === state.turn) { const bf0 = findCard(blocker.uid); if (bf0 && attacker.evadeSeatEot.seats.includes(bf0.seat)) return `${escapeHtml(attacker.name)} can't be blocked by creatures that player controls this turn.`; }
    if (attacker.evadeColorEot && attacker.evadeColorEot.turn === state.turn && [...attacker.evadeColorEot.colors].some(k => bcol.includes(k))) return `${escapeHtml(attacker.name)} can't be blocked by creatures of that color this turn.`;
    const btl = String(faceOf(blocker).typeLine || blocker.typeLine || '');
    const isArt = /artifact/i.test(btl);
    if (akw.has('fear') && !isArt && !bcol.includes('B')) return `${an} has fear: only artifact or black creatures can block it.`;
    if (akw.has('intimidate') && !isArt && ![...acol].some(x => bcol.includes(x))) return `${an} has intimidate: only artifact creatures or creatures that share a color with it can block it.`;
    if (akw.has('shadow') && !bkw.has('shadow')) return `${an} has shadow: only creatures with shadow can block it.`;
    if (bkw.has('shadow') && !akw.has('shadow')) return `${escapeHtml(blocker.name)} has shadow: it can block only creatures with shadow.`;
    if (akw.has('horsemanship') && !bkw.has('horsemanship')) return `${an} has horsemanship: only creatures with horsemanship can block it.`;
    if (fxProtFrom(attacker, blocker)) return `${an} has protection: ${escapeHtml(faceOf(blocker).name || blocker.name)} can't block it.`;
    const ap = effectivePT(attacker), bp = effectivePT(blocker);
    // Delney: your creatures with power 2 or less can't be blocked by creatures with power 3 or greater
    if (ap && bp && typeof fxStaticsWhere === 'function') { const as2 = fxCtrlOf(attacker.uid); const dl = fxStaticsWhere(st => !!st.evadeBigBlockers).find(x => x.seat === as2 && ap.power <= x.st.evadeBigBlockers.max && bp.power >= x.st.evadeBigBlockers.min); if (dl) return `${an} has power ${ap.power}: ${escapeHtml(dl.card.name)} says creatures with power ${dl.st.evadeBigBlockers.min} or greater can't block it.`; }
    if (attacker.ringBearer && ap && bp && bp.power > ap.power) { const rs = fxCtrlOf(attacker.uid); if (rs && P(rs) && (P(rs).ring || 0) >= 1) return `${an} is the Ring-bearer: creatures with greater power can't block it.`; }
    if (akw.has('skulk') && ap && bp && bp.power > ap.power) return `${an} has skulk: creatures with greater power can't block it.`;
    const dseat = fxCtrlOf(blocker.uid);
    const walk = ['plains', 'island', 'swamp', 'mountain', 'forest'].find(w => akw.has(w + 'walk') && dseat && P(dseat) && P(dseat).zones.battlefield.some(l => new RegExp(`\\b${w}\\b`, 'i').test(faceOf(l).typeLine || l.typeLine || '')));
    if (akw.has('nonbasic landwalk') && dseat && P(dseat) && P(dseat).zones.battlefield.some(l => { const tl = faceOf(l).typeLine || ''; return /\bland\b/i.test(tl) && !/\bbasic\b/i.test(tl); })) return `${an} has nonbasic landwalk: it can't be blocked while you control a nonbasic land.`;
    // Champion of Lambholt: creatures with less power than it can't block its controller's creatures
    { const as = fxCtrlOf(attacker.uid); const ch = as && P(as) ? P(as).zones.battlefield.find(o => !o.faceDown && ((fxOf(o) || {}).statics || []).some(st => st.blockPowLock && st.status === 'auto') && bp && (effectivePT(o) || {}).power > bp.power) : null; if (ch) return `${escapeHtml(faceOf(blocker).name || blocker.name)} has less power than ${nm(ch)}, so it can't block.`; }
    if (walk) return `${an} has ${walk}walk: it can't be blocked while you control a${walk === 'island' ? 'n' : ''} ${walk[0].toUpperCase() + walk.slice(1)}.`;
    for (const st of (af ? af.statics : [])) {
      const s = st.self; if (!s || st.status !== 'auto') continue;
      if (s.evadePowMax != null && bp && bp.power <= s.evadePowMax) return `${an} can't be blocked by creatures with power ${s.evadePowMax} or less.`;
      if (s.evadePowMin != null && bp && bp.power >= s.evadePowMin) return `${an} can't be blocked by creatures with power ${s.evadePowMin} or greater.`;
      if (s.evadeKind) {
        const k = s.evadeKind, cmap = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
        const hit = cmap[k] ? bcol.includes(cmap[k]) : k === 'nontoken' ? !blocker.isToken : new RegExp(`\\b${k}\\b`, 'i').test(btl);
        if (hit) return `${an} can't be blocked by ${k} creatures.`;
      }
    }
    for (const st of (bf ? bf.statics : [])) {
      if (st.self && st.self.blockOnlyFlyers && st.status === 'auto' && !typesOf(attacker).hasFlying) return `${escapeHtml(blocker.name)} can block only creatures with flying.`;
    }
    return '';
  }
  // "~ must be blocked if able" (CR 509.1c)
  function fxMustBeBlocked(a) {
    if (!a || a.faceDown || !FX || !fxOn()) return false;
    const fo = fxOf(a); return !!(fo && fo.statics.some(x => x.mustBeBlocked && x.status === 'auto'));
  }
  function aiChooseBlocks(defSeat, attackerUids, attSeat) {
    const blocks = new Map();
    const dp = P(defSeat);
    const avail = dp.zones.battlefield.filter(c => typesOf(c).isCreature && !c.tapped);
    // blocking requirements first: each attacker that must be blocked gets a blocker that can (two for menace), the sturdiest one
    attackerUids.map(cardByUid).filter(a => a && fxMustBeBlocked(a)).forEach(a => {
      const cands = avail.filter(b => !blocks.has(b.uid) && canBlock(b, a)).sort((x, y) => ((effectivePT(y) || {}).toughness || 0) - ((effectivePT(x) || {}).toughness || 0));
      const need = typesOf(a).hasMenace ? 2 : 1;
      if (cands.length >= need) cands.slice(0, need).forEach(b => blocks.set(b.uid, a.uid));
    });
    if (aiDifficulty() === 'goldfish') return blocks;
    const attackers = attackerUids.map(cardByUid).filter(Boolean).sort((a, b) => ((effectivePT(b) || {}).power || 0) - ((effectivePT(a) || {}).power || 0));
    let incoming = attackers.reduce((s, a) => s + Math.max(0, (effectivePT(a) || {}).power || 0), 0);
    attackers.forEach(a => {
      const apt = effectivePT(a) || { power: 0, toughness: 0 };
      const cands = avail.filter(b => !blocks.has(b.uid) && canBlock(b, a));
      const good = cands.find(b => { const bp = effectivePT(b) || { power: 0, toughness: 0 }; return bp.power >= apt.toughness && bp.toughness > apt.power; })
        || cands.find(b => { const bp = effectivePT(b) || { power: 0, toughness: 0 }; return bp.toughness > apt.power; })
        || (incoming >= dp.life ? cands.sort((x, y) => ((effectivePT(x) || {}).power || 0) - ((effectivePT(y) || {}).power || 0))[0] : null);
      if (good && !typesOf(a).hasMenace) { blocks.set(good.uid, a.uid); incoming -= Math.max(0, apt.power); }
    });
    { const lim = fxCombatLimit('block').all; if (blocks.size > lim) [...blocks.keys()].slice(lim).forEach(k => blocks.delete(k)); }
    return blocks;
  }
  function aiChooseAttackers(seat, def) {
    const p = P(seat), dp = P(def);
    const diff = aiDifficulty();
    if (diff === 'goldfish') return [];
    const able = (c) => { const t = typesOf(c); return t.isCreature && !c.tapped && (!c.sick || t.hasHaste) && !t.hasDefender && !t.cantAttack && !fxVowBlocks(c, def); };
    const must = p.zones.battlefield.filter(c => able(c) && typesOf(c).mustAttack).map(c => c.uid);
    const lim = fxCombatLimit('attack', def); const cap = Math.min(lim.all, lim.you);
    const capIt = (list) => list.length <= cap ? list : list.map(cardByUid).filter(Boolean).sort((x, y) => (must.includes(y.uid) - must.includes(x.uid)) || (((effectivePT(y) || {}).power || 0) - ((effectivePT(x) || {}).power || 0))).slice(0, cap).map(c => c.uid);
    if (must.length) return capIt([...new Set(must.concat(aiChooseAttackersFree(seat, def)))]);
    return capIt(aiChooseAttackersFree(seat, def));
  }
  function aiChooseAttackersFree(seat, def) {
    const p = P(seat), dp = P(def);
    const diff = aiDifficulty();
    const mine = p.zones.battlefield.filter(c => { const t = typesOf(c); return t.isCreature && !c.tapped && (!c.sick || t.hasHaste) && !t.hasDefender && !t.cantAttack && !fxVowBlocks(c, def) && (effectivePT(c) || {}).power > 0; });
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
      const aiUn = [];
      p.zones.battlefield.forEach(c => {
        c.sick = false;
        if (c._skipUntap) { c._skipUntap = false; return; }
        if (!c.doesntUntap && !typesOf(c).noUntap && c.tapped) { c.tapped = false; aiUn.push(c); }
      });
      fxNoteUntap(aiUn);
      p.landsThisTurn = -fxExtraLands(seat);
      fxPhaseIn(seat);
      if (p.prot && p.prot.turn < state.turn) { delete p.prot; log(`${pposs(seat, true)} protection from everything ended.`); }
      fxEndNextTurnKws(seat);
      requestRender();
      await sleep(500);
      setPhase('upkeep', { silent: true });
      await fxSettle();
      setPhase('draw', { silent: true });
      const skip = (state.turn === 1 && state.firstSeat === seat && state.seats.length === 2) || !!fxSkipDraw(seat);
      if (!skip) drawCard(seat, 1, { noCheckpoint: true });
      if (p.eliminated || state.gameOver) return;
      await fxSettle();
      await sleep(450);
      setPhase('main1');
      state._aiAt = 'main1';
      await fxSettle();
      await aiMainPhase(seat, true);
      state._aiAt = 'combat';
      if (state.gameOver) return;

      // combat
      const def = aiPickOpponent(seat);
      if (def) {
        let attackers = aiChooseAttackers(seat, def);
        const tax = fxOn() ? fxAttackTax(def) : 0;
        if (tax && attackers.length) {
          const afford = Math.floor(aiManaSources(p).length / tax);
          if (afford < attackers.length) attackers = attackers.slice(0, afford);
          if (attackers.length) { aiTap(p, tax * attackers.length); log(`${pname(seat)} paid {${tax * attackers.length}} to attack.`); }
        }
        // Norn's Annex: the computer pays each Phyrexian symbol with 2 life while it stays at 10 or more
        const phyN = fxOn() ? fxAttackTaxPhy(def).length : 0;
        if (phyN && attackers.length) {
          const afford = Math.max(0, Math.floor((p.life - 10) / (2 * phyN)));
          if (afford < attackers.length) attackers = attackers.slice(0, afford);
          if (attackers.length) { changeLife(seat, -2 * phyN * attackers.length, { source: 'attack tax' }); log(`${pname(seat)} paid ${2 * phyN * attackers.length} life to attack.`); }
        }
        if (attackers.length) {
          setPhase('declareAttackers');
          attackers.forEach(uid => { const c = cardByUid(uid); if (!typesOf(c).hasVigilance) c.tapped = true; });
          const targets = Object.fromEntries(attackers.map(u => [u, def]));
          advise(`${pname(seat)} attacks ${def === 'me' ? 'you' : pname(def)} with ${attackers.length} creature${attackers.length === 1 ? '' : 's'}.`, 'warning', '508.1');
          playAudioSound('combat_hit');
          fxOnAttack(seat, attackers, targets);
          await fxSettle();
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
          fxOnBlocks(attackers, new Map(state.blocks));
          await fxSettle();
          setPhase('combat');
          const blocks = new Map(state.blocks);
          state.incoming = null;
          resolveCombat(seat, attackers, targets, blocks);
          state.blocks.clear();
          await fxSettle();
          await sleep(900);
        }
      }
      if (state.gameOver) return;
      setPhase('main2');
      state._aiAt = 'main2';
      await aiMainPhase(seat, true);
      state._aiAt = 'end';
      setPhase('end', { silent: true });
      await fxSettle();
      cleanupDamage(seat);
      // AI discards down to seven
      while (p.zones.hand.length > 7 && !fxNoMaxHand(seat)) { const worst = p.zones.hand.slice().sort((a, b) => (typesOf(a).isLand ? -1 : 0) - (typesOf(b).isLand ? -1 : 0))[0]; moveCard(worst.uid, seat, 'graveyard', { silent: true }); }
      await sleep(350);
    } catch (e) {
      // a card the AI can't finish must never leave the table stuck on its turn
      console.warn('AI turn failed', e); state._aiErr = `${state._aiAt}: ${String(e && e.message || e).slice(0, 160)}`;
      log(`${pname(seat)} couldn't finish part of its turn, so it passes.`);
    } finally {
      state.aiBusy = false;
      state.incoming = null;
      state._aiAt = 'done';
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
      fxDone: () => { const m = state.mode2; if (m && m.kind === 'fx' && m._pending) m.resolve('done'); },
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
  //  CARD EFFECTS: card text plays itself
  //  public/card-fx.js reads each card's Oracle text. This section carries it out:
  //  targets are chosen as a spell is cast or an ability goes on the stack (CR 601.2c,
  //  603.3d), effects happen when it resolves (608.2), and triggered abilities go on the
  //  stack above whatever made them trigger (603.3). Anything the reader marks "manual"
  //  stays in the player's hands with a reminder, exactly as before.
  // ════════════════════════════════════════════════════════════
  var FX = (typeof window !== 'undefined' && window.CardFx) || null;
  var KW_FLAG = { flying: 'hasFlying', reach: 'hasReach', deathtouch: 'hasDeathtouch', lifelink: 'hasLifelink', vigilance: 'hasVigilance', haste: 'hasHaste', 'first strike': 'hasFirstStrike', 'double strike': 'hasDoubleStrike', trample: 'hasTrample', indestructible: 'hasIndestructible', menace: 'hasMenace', defender: 'hasDefender', decayed: 'hasDecayed', undying: 'hasUndying', persist: 'hasPersist', shroud: 'hasShroud', hexproof: 'hasHexproof', infect: 'hasInfect', wither: 'hasWither', flash: 'hasFlash' };
  var isRemoteUid = (uid) => String(uid || '').includes(':');
  var isLocalSeat = (seat) => !!(P(seat) && !P(seat).isRemote);
  var fxOn = () => !!FX && settings.rulesMode !== 'off' && settings.autoCards !== false;

  // Blood Moon (CR 305.7): a nonbasic land on the battlefield has only "{T}: Add {R}" while one is out
  const MOON_RE = /(?:^|\n)nonbasic lands are mountains\.?(?:$|\n)/i;
  function fxMoonedLand(c, tl) {
    if (!/\bland\b/i.test(tl) || /\bbasic\b/i.test(tl) || !state || !state.players) return false;
    const ps = Object.values(state.players);
    if (!ps.some(p => p.zones.battlefield.includes(c))) return false;
    return ps.some(p => p.zones.battlefield.some(x => !x.faceDown && x !== c && MOON_RE.test(String((faceOf(x) || {}).oracle || x.oracle || ''))));
  }
  var fxMimicDepth = 0;
  // what's attached to each permanent, worked out once per moment
  let fxAttIdx = null;
  function fxAttachedTo(uid) {
    if (!fxAttIdx) { fxAttIdx = new Map(); queueMicrotask(() => { fxAttIdx = null; }); Object.values(state.players).forEach(p => (p.zones.battlefield || []).forEach(v => { if (v.attachedTo) { const l = fxAttIdx.get(v.attachedTo) || []; l.push(v); fxAttIdx.set(v.attachedTo, l); } })); }
    return fxAttIdx.get(uid) || [];
  }
  function fxHasAttached(c) { return fxAttachedTo(c.uid).length > 0; }
  function fxOf(c) {
    if (!FX || !c || c.faceDown || c.isAbility) return null;
    const f = faceOf(c);
    let oracle = f.oracle != null ? f.oracle : c.oracle;
    if (oracle && /\n\/\/\n/.test(oracle)) return null;          // split and adventure cards stay by hand
    const fxBlank = !oracle;                                          // a creature with no text can still gain abilities (Agatha's Soul Cauldron)
    if (fxBlank && !(c.counters && c.counters['+1/+1'] > 0) && !c.pairedWith && !fxHasAttached(c)) return null;
    let tl0 = f.typeLine || c.typeLine || '';
    if (fxMoonedLand(c, tl0)) { oracle = '({T}: Add {R}.)'; tl0 = 'Land — Mountain'; }
    let a;
    if (fxBlank) a = { coverage: 'full', spell: null, triggers: [], activated: [], statics: [], keywords: [] };
    else try { a = FX.analyze({ name: f.name || c.name, oracle, typeLine: tl0 }); } catch (e) { return null; }
    // a Class has only the abilities of the levels it has reached, and can gain only the next level (CR 716.2)
    if (a && a.classMax) {
      const lv = c.classLevel || 1;
      a = Object.assign({}, a, { triggers: a.triggers.filter(t => (t.level || 1) <= lv), statics: a.statics.filter(st => (st.level || 1) <= lv), activated: a.activated.filter(ab => ab.levelUp ? ab.levelUp === lv + 1 : (ab.level || 1) <= lv) });
    }
    // level up (CR 711.2): only the band the level counters reach applies
    if (a && (a.levelUp || a.station)) {
      const lv = (c.counters && (a.station ? c.counters.charge : c.counters.level)) || 0;
      const on = (x) => !x.lvBand || (lv >= x.lvBand[0] && lv <= x.lvBand[1]);
      a = Object.assign({}, a, { triggers: a.triggers.filter(on), statics: a.statics.filter(on), activated: a.activated.filter(on), keywords: a.keywords.filter(on) });
    }
    // Sieges (CR 614.12): "as ~ enters, choose A or B" turns on only the chosen "• A —" ability
    if (a && a.siegeModes) {
      const ch = String(c.chosen || '').toLowerCase();
      const on = (x) => !x.siege || x.siege === ch;
      a = Object.assign({}, a, { triggers: a.triggers.filter(on), statics: a.statics.filter(on), activated: a.activated.filter(on), keywords: a.keywords.filter(on) });
    }
    // max speed (CR 702.178): these abilities work only while their controller's speed is 4
    if (a && a.maxSpeed) {
      const where = findCard(c.uid); const sp = where && P(where.seat) ? P(where.seat).speed || 0 : 0;
      if (sp < 4) { const on = (x) => !x.maxSpeed; a = Object.assign({}, a, { triggers: a.triggers.filter(on), statics: a.statics.filter(on), activated: a.activated.filter(on), keywords: a.keywords.filter(on) }); }
    }
    // Marvin, Necrotic Ooze: it also has the activated abilities of other creatures (CR 113.6, 607): "~" in them means this permanent
    if (a && a.statics.some(st => st.mimicActs && st.status === 'auto') && fxMimicDepth < 1) {
      const where = findCard(c.uid);
      if (where && where.zone === 'battlefield') {
        const extra = [];
        fxMimicDepth++;
        try {
          a.statics.filter(st => st.mimicActs && st.status === 'auto').forEach(st => {
            const myName = (f.name || c.name || '').toLowerCase();
            const gy = st.mimicActs.from === 'allGraveyards';
            const from = gy ? Object.values(state.players).flatMap(p => p.zones.graveyard) : P(where.seat).zones.battlefield.filter(x => x.uid !== c.uid);
            from.forEach(x => {
              if (gy ? !/creature/i.test(faceOf(x).typeLine || x.typeLine || '') : !typesOf(x).isCreature) return;
              if (st.mimicActs.notSameName && (faceOf(x).name || x.name || '').toLowerCase() === myName) return;
              const xa = fxOf(x); if (!xa) return;
              xa.activated.forEach(ab => { if (ab.kind === 'mana' || ab.kind === 'loyalty' || fxGyAbility(ab)) return; extra.push(Object.assign({}, ab, { mimicFrom: faceOf(x).name || x.name })); });
            });
          });
        } finally { fxMimicDepth--; }
        if (extra.length) a = Object.assign({}, a, { activated: a.activated.concat(extra) });
      }
    }
    // Agatha's Soul Cauldron: a creature you control with a +1/+1 counter has the activated abilities of the creature cards exiled with it (CR 607.2a)
    if (a && fxMimicDepth < 1 && c.counters && c.counters['+1/+1'] > 0) {
      const where = findCard(c.uid);
      if (where && where.zone === 'battlefield' && /creature/i.test(faceOf(c).typeLine || c.typeLine || '')) {
        const srcs = P(where.seat).zones.battlefield.filter(v => !v.faceDown && v.exiledWith && v.exiledWith.length && /activated abilities of all creature cards exiled with/i.test(faceOf(v).oracle || v.oracle || ''));
        const extra = [];
        if (srcs.length) {
          fxMimicDepth++;
          try {
            srcs.forEach(v => {
              if (!((fxOf(v) || {}).statics || []).some(st => st.grantActsExiled && st.status === 'auto')) return;
              v.exiledWith.forEach(u => {
                const ef = findCard(u); if (!ef || ef.zone !== 'exile' || !/creature/i.test(faceOf(ef.card).typeLine || ef.card.typeLine || '')) return;
                const xa = fxOf(ef.card); if (!xa) return;
                xa.activated.forEach(ab => { if (ab.kind === 'loyalty' || fxGyAbility(ab)) return; extra.push(Object.assign({}, ab, { mimicFrom: faceOf(ef.card).name || ef.card.name })); });
              });
            });
          } finally { fxMimicDepth--; }
        }
        if (extra.length) a = Object.assign({}, a, { activated: a.activated.concat(extra) });
      }
    }
    // granted activated abilities: 'equipped creature has "{T}: ..."' and soulbond pairs (CR 113.1a, 702.95c): "~" in them is this creature
    if (a && fxMimicDepth < 1) {
      const where = findCard(c.uid);
      if (where && where.zone === 'battlefield') {
        const extra = [];
        fxMimicDepth++;
        try {
          const pr = c.pairedWith ? fxPartner(c) : null;
          const srcs = [];
          fxAttachedTo(c.uid).forEach(v => { if (!v.faceDown && v.attachedTo === c.uid) srcs.push({ v, who: 'attached' }); });
          if (pr) { srcs.push({ v: c, who: 'paired', self: true }, { v: pr, who: 'paired' }); }
          srcs.forEach(({ v, who, self }) => {
            const vf = self ? a : fxOf(v); if (!vf) return;
            vf.statics.forEach(st => { if (st.status === 'auto' && st.buff && st.buff.who === who && st.buff.acts) st.buff.acts.forEach(ab => extra.push(Object.assign({}, ab, { mimicFrom: faceOf(v).name || v.name }))); });
          });
        } finally { fxMimicDepth--; }
        if (extra.length) a = Object.assign({}, a, { activated: a.activated.concat(extra) });
      }
    }
    if (fxBlank && !(a && a.activated.length)) return null;
    // "as long as ...": a conditional static applies only while its condition holds (CR 611.3a)
    if (a && a.statics.some(st => st.cond)) {
      const where = findCard(c.uid);
      if (where && where.zone === 'battlefield') a = Object.assign({}, a, { statics: a.statics.filter(st => !st.cond || fxStaticOn(st.cond, c, where.seat)) });
    }
    return a;
  }
  var fxCondDepth = 0;
  function fxStaticOn(cond, c, seat) {
    if (fxCondDepth > 0) return false;           // a condition that looks at other conditional statics: leave those off
    fxCondDepth++;
    try { return fxCond(cond, { controller: seat, srcUid: c.uid, targets: [], lki: {} }); } catch (e) { return false; } finally { fxCondDepth--; }
  }

  // ── Static abilities: anthems, equipment, auras, "can't block" ──
  // Worked out once per moment and shared by every typesOf()/effectivePT() call in it.
  // Only cards this browser owns get grants here; another player's cards arrive with
  // their totals already applied by their own browser (see wireCard: kw, sb).
  var fxGrantCache = null;
  function fxDirty() { fxGrantCache = null; fxAttIdx = null; }
  function fxGrants() {
    if (fxGrantCache) return fxGrantCache;
    const map = new Map();
    fxGrantCache = map;                       // set first: typesOf() below must not recurse
    queueMicrotask(fxDirty);
    if (!FX) return map;
    const get = (uid) => { let g = map.get(uid); if (!g) { g = { p: 0, t: 0, kws: new Set(), lose: new Set(), cantAttack: false, cantBlock: false, noUntap: false, unblockable: false }; map.set(uid, g); } return g; };
    const all = [];
    Object.entries(state.players).forEach(([seat, p]) => p.zones.battlefield.forEach(c => all.push({ c, seat })));
    // a noncreature permanent that an effect has made a creature (Cyberdrive Awakener, earthbend, a manland) counts as one here too
    const isCreature = (c) => !c.faceDown && !c.notCreature && !(c.attachedTo && /\breconfigure\b/i.test(String(faceOf(c).oracle || c.oracle || ''))) && (/creature/i.test(faceOf(c).typeLine || c.typeLine || '') || !!(c.eotFlags && c.eotFlags.creature) || !!c.earthbent || !!(c.kwWire && c.kwWire.includes('animated')));
    const addBuff = (g, b) => { g.p += b.p || 0; g.t += b.t || 0; (b.kws || b.k || []).forEach(k => g.kws.add(k)); (b.lose || []).forEach(k => g.lose.add(k)); };
    // emblems are static sources in the command zone (CR 114.4)
    const emb = [];
    Object.entries(state.players).forEach(([seat, p]) => (p.emblems || []).forEach(e => { if (isLocalSeat(seat)) emb.push({ c: e, seat }); }));
    all.concat(emb).forEach(({ c: src, seat }) => {
      if (src.faceDown) return;
      if (!isLocalSeat(seat)) {
        // a remote aura/equipment on one of our creatures, or "creatures your opponents control get -1/-1"
        if (src._ab && src.attachedTo && !isRemoteUid(src.attachedTo)) { const g = get(src.attachedTo); addBuff(g, src._ab); if (src._ab.ca) g.cantAttack = true; if (src._ab.na) g.noAct = true; if (src._ab.cb) g.cantBlock = true; if (src._ab.nu) g.noUntap = true; if (src._ab.ub) g.unblockable = true; if (src._ab.ma) g.mustAttack = true; }
        if (src._th) all.forEach(({ c, seat: s2 }) => { if (s2 !== seat && isLocalSeat(s2) && isCreature(c)) addBuff(get(c.uid), src._th); });
        return;
      }
      const fx = fxOf(src);
      if (!fx) return;
      fx.statics.forEach(st => {
        if (st.status === 'manual' || st.status === 'none') return;
        // before the buff: "gets +2/+0 and is goaded" is one static, and the attached buff below returns early
        if (st.restrict && st.restrict.who === 'attached' && src.attachedTo && !isRemoteUid(src.attachedTo)) {
          const g = get(src.attachedTo);
          if (st.restrict.unblockable) g.unblockable = true;
          if (st.restrict.cantAttack) g.cantAttack = true;
          if (st.restrict.cantBlock) g.cantBlock = true;
          if (st.restrict.noUntap) g.noUntap = true;
          if (st.restrict.noAct) g.noAct = true;
          if (st.restrict.goaded) g.mustAttack = true;
        }
        if (st.buff) {
          const b = st.buff;
          // soulbond: the pair both get it (CR 702.95c)
          if (b.who === 'paired') { const pr = fxPartner(src); if (pr) [src, pr].forEach(x => addBuff(get(x.uid), { p: b.p, t: b.t, kws: b.kws })); return; }
          if (b.who === 'attached') { if (b.ifLegendary && !/legendary/i.test(String((cardByUid(src.attachedTo) || {}).typeLine || ''))) return; if (src.attachedTo && !isRemoteUid(src.attachedTo)) { const g = get(src.attachedTo); if (b.perColors) { const k = fxColorsAmong(seat); if (k) addBuff(g, Object.assign({}, b, { p: b.p * k, t: b.t * k })); } else addBuff(g, b); if (b.protOutsideCmd) { const id = fxCmdIdentity(seat); const out = ['white', 'blue', 'black', 'red', 'green'].filter((n, i) => !(id && id.has('WUBRG'[i]))); if (out.length) g.kws.add('protection from ' + out.join('&from ')); } if (b.per) { const n = fxPerCount(b.per, seat); g.p += b.per.p * n; g.t += b.per.t * n; } if (b.perAttached) { const n = fxAttachedCount(src.attachedTo, b.perAttached.kinds); g.p += b.perAttached.p * n; g.t += b.perAttached.t * n; } } return; }
          const subT = b.subtype === '@chosen' ? String(src.chosen || '').toLowerCase().replace(/[^a-z]/g, '') : b.subtype;
          if (b.subtype === '@chosen' && !subT) return;
          all.forEach(({ c, seat: s2 }) => {
            if (!isLocalSeat(s2) || (!b.perms && !isCreature(c))) return;
            if (b.who === 'mine' && s2 !== seat) return;
            if (b.who === 'theirs' && s2 === seat) return;
            const tl = fxTypeLine(c).toLowerCase();
            if (b.other && c.uid === src.uid && !(b.selfIfSub && new RegExp(`\\b${b.selfIfSub}s?\\b`).test(tl))) return;
            if (subT && !new RegExp(`\\b(?:${subT.split('|').map(x => x.replace(/s$/, '')).join('|')})s?\\b`).test(tl)) return;
            const colC = b.color === '@chosen' ? ({ white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' })[String(src.chosen || '').toLowerCase()] : b.color;
            if (b.color === '@chosen' && !colC) return;
            if (colC && !String(c.colors || '').includes(colC)) return;
            if (b.token && !c.isToken) return;
            if (b.tapped === true && !c.tapped) return;
            if (b.nontoken && c.isToken) return;
            if (b.notColor && String(c.colors || '').includes(b.notColor)) return;
            if (b.notType && new RegExp(`\\b${b.notType}\\b`).test(tl)) return;
            if (b.notSubtype && new RegExp(`\\b${b.notSubtype}s?\\b`).test(tl)) return;
            if (b.withKw) { const pk = detectCardTypes(faceOf(c)); const key = 'has' + b.withKw.replace(/(^| )(\w)/g, (x, y, z) => z.toUpperCase()); if (!pk[key] && !(c.eotKws || []).includes(b.withKw)) return; }   // printed or until end of turn: no loop through other grants
            if (b.tapped === false && c.tapped) return;
            if (b.attacking && !fxIsAttacking(c, s2)) return;
            if (b.withCounter && !(b.withCounter === '*' ? Object.values(c.counters || {}).some(v => v > 0) : (c.counters && c.counters[b.withCounter] > 0))) return;
            if (b.modified && !fxIsModified(c, s2)) return;
            // Banner of Kinship: +1/+1 for each fellowship counter on the source
            // Coat of Arms: +1/+1 for each other creature on the battlefield sharing a creature type with it
            if (b.sharedTypes) { const k = all.filter(o => o.c.uid !== c.uid && isCreature(o.c) && !o.c.faceDown && fxSharesCreatureType(c, o.c)).length; if (!k) return; addBuff(get(c.uid), Object.assign({}, b, { p: b.p * k, t: b.t * k })); return; }
            if (b.perAttack) { const k = c._attackN && c._attackN.turn === state.turn ? c._attackN.n : 0; if (!k) return; addBuff(get(c.uid), Object.assign({}, b, { p: b.p * k, t: b.t * k })); return; }
            if (b.perSrcCounter) { const k = (src.counters || {})[b.perSrcCounter] || 0; if (!k) return; addBuff(get(c.uid), Object.assign({}, b, { p: b.p * k, t: b.t * k })); return; }
            addBuff(get(c.uid), b);
            if (b.unblockable) get(c.uid).unblockable = true;
          });
        }
        if (st.self) {
          const g = get(src.uid);
          if (st.self.cantAttack) g.cantAttack = true;
          if (st.self.cantBlock) g.cantBlock = true;
          if (st.self.cantBlockIfCounter && ((src.counters || {})['+1/+1'] || 0) > 0) g.cantBlock = true;
          if (st.self.unblockable) g.unblockable = true;
          if (st.self.menace) g.kws.add('menace');
          if (st.self.noUntap) g.noUntap = true;
          if (st.self.mustAttack) g.mustAttack = true;
          if (st.self.noSac) g.noSac = true;
          if (st.self.noAtkOwner) g.noAtkOwner = true;
          if (st.self.p || st.self.t) { g.p += st.self.p || 0; g.t += st.self.t || 0; }
          if (st.self.perColors) { const n = fxColorsAmong(seat); g.p += n; g.t += n; }
          if (st.self.perGy && P(seat)) { const pg = st.self.perGy; const n = P(seat).zones.graveyard.filter(o => !pg.kinds || pg.kinds.some(k => new RegExp(`\\b${k}\\b`, 'i').test(faceOf(o).typeLine || o.typeLine || ''))).length; g.p += pg.p * n; g.t += pg.t * n; }
          if (st.self.perLife && P(seat)) { const n = st.self.perLife * (P(seat).life || 0); g.p += n; g.t += n; }
          if (st.self.kws) st.self.kws.forEach(k => g.kws.add(k));
          if (st.self.per) {
            const pr = st.self.per;
            const n = (state.players[seat] ? state.players[seat].zones.battlefield : []).filter(o => !o.faceDown && (!pr.other || o.uid !== src.uid) && new RegExp(`\\b${pr.kind}\\b`, 'i').test(faceOf(o).typeLine || o.typeLine || '')).length;
            g.p += pr.p * n; g.t += pr.t * n;
          }
        }
      });
    });
    // Ashaya: "nontoken creatures you control are Forest lands in addition to their other types"
    all.forEach(({ c: src, seat }) => {
      if (src.faceDown || !isLocalSeat(seat)) return;
      ((fxOf(src) || {}).statics || []).forEach(st => {
        const gt = st.groupType; if (!gt) return;
        P(seat).zones.battlefield.forEach(c => {
          if (!isCreature(c) || (gt.adj.includes('nontoken') && c.isToken) || (gt.other && c.uid === src.uid)) return;
          const g = get(c.uid); (g.addTypes || (g.addTypes = new Set())).add(gt.type); if (gt.sub) (g.addSubs || (g.addSubs = new Set())).add(gt.sub);
        });
      });
    });
    // Anger: from the graveyard, with a Mountain on your side, your creatures have haste
    Object.keys(state.players).forEach(seat => {
      if (!isLocalSeat(seat)) return; const p = P(seat); if (!p) return;
      // Anger (haste), Wonder (flying), Brawn (trample), Filth (swampwalk)
      const gk = new Set();
      p.zones.graveyard.forEach(g => { const f = fxOf(g); if (f) f.statics.forEach(st => { if (st.graveHaste && fxControlsLandType(seat, st.graveHaste)) (st.graveKws || ['haste']).forEach(k => gk.add(k)); }); });
      if (gk.size) p.zones.battlefield.forEach(c => { if (isCreature(c)) gk.forEach(k => get(c.uid).kws.add(k)); });
    });
    return map;
  }
  function fxPerCount(per, seat) { const p = P(seat); return p ? p.zones.battlefield.filter(o => !o.faceDown && new RegExp(`\\b(?:${per.kind})\\b`, 'i').test(faceOf(o).typeLine || o.typeLine || '')).length : 0; }
  function fxControlsLandType(seat, type) {
    const p = P(seat); if (!p) return false;
    const every = p.zones.battlefield.some(o => { const f = fxOf(o); return f && f.statics.some(st => st.allBasicTypes); });
    return p.zones.battlefield.some(o => typesOf(o).isLand && (every || new RegExp(`\\b${type}\\b`, 'i').test(fxTypeLine(o))));
  }
  function fxStaticPT(c) {
    if (!c || !c.uid) return { p: 0, t: 0 };
    if (isRemoteUid(c.uid)) return c._sb ? { p: c._sb[0] || 0, t: c._sb[1] || 0 } : { p: 0, t: 0 };
    const g = fxGrants().get(c.uid);
    return g ? { p: g.p, t: g.t } : { p: 0, t: 0 };
  }
  // what wireCard tells the other players about one of our permanents
  function fxWireSummary(c) {
    const out = {};
    const t = typesOf(c);
    const kws = Object.entries(KW_FLAG).filter(([, f]) => t[f]).map(([k]) => k);
    if (t.cantAttack) kws.push('cantattack');
    if (t.cantBlock) kws.push('cantblock');
    if (t.isUnblockable) kws.push('unblockable');
    if (t.prot) [...new Set(t.prot)].forEach(q => kws.push('prot-' + q));
    if ((c.eotFlags && c.eotFlags.creature) || c.earthbent) kws.push('animated');
    if (c.eotFlags && c.eotFlags.noCombatDmg) kws.push('nocombatdmg');
    if (fxDmgImmune(c)) kws.push('preventalldamage');
    if (fxGodAsleep(c) || c.notCreature) kws.push('noncreature');
    // landwalk from the card itself, a pump or an equipment, so the defending player's browser can check blocks
    { const lw = new Set(fxTempKws(c).filter(k => /walk$/.test(k))); const fo = fxOf(c); if (fo) fo.keywords.forEach(k => /walk$/.test(k.name) && lw.add(k.name)); const g = FX && !isRemoteUid(c.uid) ? fxGrants().get(c.uid) : null; if (g) g.kws.forEach(k => /walk$/.test(k) && lw.add(k)); lw.forEach(k => kws.push(k)); }
    if (kws.length) out.kw = kws.join(',').slice(0, 200);
    const sb = fxStaticPT(c);
    if (sb.p || sb.t) out.sb = [sb.p, sb.t];
    if (c.eotFlags && c.eotFlags.pt) out.ap = c.eotFlags.pt.slice(0, 2); else if (c.earthbent) out.ap = [0, 0];
    else { const hn = fxPtHand(c); if (hn != null) out.ap = [Math.min(99, hn), Math.min(99, hn)]; else if (fxCda(c)) { const b = basePT(c); out.ap = [Math.min(99, b.power), Math.min(99, b.toughness)]; } }
    const fx = fxOf(c);
    if (fx && c.attachedTo && isRemoteUid(c.attachedTo)) {
      const ab = { p: 0, t: 0, k: [] };
      fx.statics.forEach(st => {
        if (st.buff && st.buff.who === 'attached' && !(st.buff.ifLegendary && !/legendary/i.test(String((cardByUid(c.attachedTo) || {}).typeLine || '')))) { ab.p += st.buff.p || 0; ab.t += st.buff.t || 0; ab.k.push(...(st.buff.kws || [])); if (st.buff.per) { const s0 = findCard(c.uid); const n = s0 ? fxPerCount(st.buff.per, s0.seat) : 0; ab.p += st.buff.per.p * n; ab.t += st.buff.per.t * n; } if (st.buff.perAttached) { const n = fxAttachedCount(c.attachedTo, st.buff.perAttached.kinds); ab.p += st.buff.perAttached.p * n; ab.t += st.buff.perAttached.t * n; } }
        if (st.restrict && st.restrict.who === 'attached') { if (st.restrict.goaded) ab.ma = 1; if (st.restrict.cantAttack) ab.ca = 1; if (st.restrict.cantBlock) ab.cb = 1; if (st.restrict.noUntap) ab.nu = 1; if (st.restrict.noAct) ab.na = 1; if (st.restrict.unblockable) ab.ub = 1; }
      });
      if (ab.p || ab.t || ab.k.length || ab.ca || ab.cb || ab.nu || ab.ub || ab.ma) out.ab = ab;
    }
    if (fx && c.attachedTo && isRemoteUid(c.attachedTo)) { const st = fx.statics.find(x => x.overlay && x.status === 'auto'); if (st) out.ov = st.overlay; }
    if (fx) {
      const th = { p: 0, t: 0, k: [] };
      fx.statics.forEach(st => { if (st.buff && st.buff.who === 'theirs') { th.p += st.buff.p || 0; th.t += st.buff.t || 0; th.k.push(...(st.buff.kws || [])); } });
      if (th.p || th.t || th.k.length) out.th = th;
    }
    return out;
  }
  function fxReadWire(c, w) {
    if (typeof w.kw === 'string') c.kwWire = w.kw.slice(0, 200).split(',').map(s => s.trim()).filter(Boolean);
    if (Array.isArray(w.sb)) c._sb = [int(w.sb[0], -99, 99), int(w.sb[1], -99, 99)];
    c._ap = Array.isArray(w.ap) ? [int(w.ap[0], 0, 99), int(w.ap[1], 0, 99)] : null;
    const rb = (b) => b && typeof b === 'object' ? { p: int(b.p, -99, 99), t: int(b.t, -99, 99), k: Array.isArray(b.k) ? b.k.slice(0, 8).map(x => str(x, 80)).filter(fxKwOk) : [], ca: !!b.ca, cb: !!b.cb, nu: !!b.nu, ub: !!b.ub, ma: !!b.ma, na: !!b.na } : null;
    c._ab = rb(w.ab); c._th = rb(w.th);
    const o = w.ov && typeof w.ov === 'object' ? w.ov : null;
    c._ov = o ? { loseAll: !!o.loseAll, pt: Array.isArray(o.pt) ? [int(o.pt[0], 0, 99), int(o.pt[1], 0, 99)] : undefined, colors: typeof o.colors === 'string' && /^[WUBRG]{0,5}$/.test(o.colors) ? o.colors : undefined, typeLine: o.typeLine ? str(o.typeLine, 80) : undefined, subtypes: o.subtypes ? str(o.subtypes, 40) : undefined, text: o.text ? str(o.text, 200) : undefined, name: o.name ? str(o.name, 40) : undefined } : null;
    if (c._ov) Object.keys(c._ov).forEach(k => c._ov[k] === undefined && delete c._ov[k]);
  }
  var fxKwList = (t) => Object.entries(KW_FLAG).filter(([, f]) => t[f]).map(([k]) => k);

  // ── Who is who ───────────────────────────────────────────
  var fxCtrlOf = (uid) => { const f = findCard(uid); return f ? f.seat : null; };
  var fxIsAI = (seat) => !!(P(seat) && P(seat).isAI);
  var fxHuman = (seat) => seat === 'me' || (state.mode !== 'mp' && isLocalSeat(seat) && !fxIsAI(seat) && !P(seat).isDummy);
  var fxOppsOf = (seat) => state.seats.filter(s => s !== seat && P(s) && !P(s).eliminated);
  function fxObjOf(c, seat, zone, forSeat) {
    const t = typesOf(c);
    const pt = effectivePT(c);
    const attacking = state.attackers.has(c.uid) || !!(state.incoming && state.incoming.attackers.includes(c.uid)) || (P(seat) && (P(seat).attacking || []).some(x => x.uid === c.uid));
    const blocking = state.blocks.has(c.uid);
    return { kind: 'card', card: c, types: t, ctrl: seat === forSeat ? 'you' : 'opp', zone, typeLine: fxTypeLine(c), colors: c.colors, power: pt ? pt.power : null, toughness: pt ? pt.toughness : null, mv: c.cmc || 0, kws: fxKwList(t), attacking, blocking, ctrlGy: P(seat) ? P(seat).zones.graveyard.length : 0 };
  }
  // modified: it has a counter on it, or is equipped, or is enchanted by an Aura its controller controls (CR 700.9)
  // every creature type (CR 205.3m), for changelings and Maskwood Nexus: "is every creature type" in every zone (CR 702.73a)
  const FX_ALL_CREATURE_TYPES = 'advisor aetherborn alien ally angel antelope ape archer archon armadillo army artificer assassin assembly-worker astartes atog aurochs avatar azra badger balloon barbarian bard basilisk bat bear beast beaver beeble beholder berserker bird bison blinkmoth boar bringer brushwagg camarid camel capybara caribou carrier cat centaur child chimera citizen cleric clown cockatrice construct coward coyote crab crocodile ctan custodes cyberman cyclops dalek dauthi demigod demon deserter detective devil dinosaur djinn doctor dog dragon drake dreadnought drix drone druid dryad dwarf efreet egg elder eldrazi elemental elephant elf elk employee eye faerie ferret fish flagbearer fox fractal frog fungus gamer gargoyle germ giant gith glimmer gnoll gnome goat goblin god golem gorgon graveborn gremlin griffin guest hag halfling hamster harpy hellion hero hippo hippogriff homarid homunculus horror horse human hydra hyena illusion imp incarnation inkling inquisitor insect jackal jellyfish juggernaut kavu kirin kithkin knight kobold kor kraken lamia lammasu leech leviathan lhurgoyf licid lizard llama manticore masticore mercenary merfolk metathran minion minotaur mite mole monger mongoose monk monkey moonfolk mount mouse mutant myr mystic nautilus necron nephilim nightmare nightstalker ninja noble noggle nomad nymph octopus ogre ooze orb orc orgg otter ouphe ox oyster pangolin peasant pegasus pentavite performer pest phelddagrif phoenix phyrexian pilot pincher pirate plant porcupine possum praetor primarch prism processor rabbit raccoon ranger rat rebel reflection rhino rigger robot rogue sable salamander samurai sand saproling satyr scarecrow scientist scion scorpion scout sculpture serf serpent servo shade shaman shapeshifter shark sheep siren skeleton skunk slith sliver sloth slug snail snake soldier soltari spawn specter spellshaper sphinx spider spike spirit splinter sponge squid squirrel starfish surrakar survivor synth tentacle tetravite thalakos thopter thrull tiefling toy treefolk trilobite triskelavite troll turtle tyranid unicorn vampire varmint vedalken volver wall walrus warlock warrior weasel weird werewolf whale wizard wolf wolverine wombat worm wraith wurm yeti zombie zubera';
  function fxEveryType(c) {
    if (!c) return false;
    const f = faceOf(c); const tl = String(f.typeLine || c.typeLine || '');
    if (!/\b(creature|kindred|tribal)\b/i.test(tl)) return false;
    if (/(^|\n)\s*changeling\b|\bis every creature type\b/i.test(String(f.oracle || c.oracle || '')) || (c.eotKws || []).includes('changeling') || (c.kwWire || []).includes('changeling')) return true;
    // Maskwood Nexus: creatures its controller controls, creature spells they control and creature cards they own are every type
    const at = findCard(c.uid); const seats = new Set([at && at.seat, c.owner].filter(Boolean));
    for (const st of seats) { const p = P(st); if (p && p.zones.battlefield.some(x => !x.faceDown && ((fxOf(x) || {}).statics || []).some(s => s.everyType && s.status !== 'manual'))) return true; }
    return false;
  }
  function fxTypeLine(c) { if (!c) return ''; const tl = String(faceOf(c).typeLine || c.typeLine || '') + fxAddedSubs(c); return fxEveryType(c) ? tl + ' ' + FX_ALL_CREATURE_TYPES : tl; }
  // Brotherhood Regalia: "is an Assassin in addition to its other types" (CR 205.1b)
  function fxAddedSubs(c) {
    if (!c || !c.uid || !fxOn()) return '';
    let add = '';
    { const g = !isRemoteUid(c.uid) && fxGrants().get(c.uid); if (g && (g.addTypes || g.addSubs)) { const tl = String(faceOf(c).typeLine || c.typeLine || ''); (g.addTypes || []).forEach(ty => { if (!new RegExp(`\\b${ty}\\b`, 'i').test(tl)) add += ' ' + ty; }); (g.addSubs || []).forEach(sb => { if (!new RegExp(`\\b${sb}\\b`, 'i').test(tl)) add += ' ' + sb; }); } }
    Object.values(state.players).forEach(p => p.zones.battlefield.forEach(o => { if (o.attachedTo !== c.uid || o.faceDown) return; ((fxOf(o) || {}).statics || []).forEach(st => { if (st.buff && st.buff.addSub && !new RegExp(`\\b${st.buff.addSub}\\b`).test(add)) add += ' ' + st.buff.addSub; }); }));
    return add;
  }
  // creature types of a creature: '*' for a changeling, which has every type (CR 702.73a)
  function fxCreatureSubs(x) { const tl = String(faceOf(x).typeLine || x.typeLine || '') + fxAddedSubs(x); const t = typesOf(x); if (t.kws && t.kws.includes('changeling') || /\bchangeling\b/i.test(faceOf(x).oracle || x.oracle || '')) return '*'; const sub = tl.split(/\s+[—-]\s+/)[1]; return new Set(sub ? sub.toLowerCase().split(/\s+/).filter(Boolean) : []); }
  function fxSharesCreatureType(a, b) { const x = fxCreatureSubs(a), y = fxCreatureSubs(b); if (x === '*') return y === '*' || y.size > 0; if (y === '*') return x.size > 0; return [...y].some(t => x.has(t)); }
  function fxIsModified(c, seat) {
    if (!c) return false;
    if (Object.values(c.counters || {}).some(n => n > 0)) return true;
    return Object.entries(state.players).some(([s2, p]) => p.zones.battlefield.some(o => o.attachedTo === c.uid && (/\bequipment\b/i.test(faceOf(o).typeLine || o.typeLine || '') || (/\baura\b/i.test(faceOf(o).typeLine || o.typeLine || '') && s2 === seat))));
  }
  function fxIsAttacking(c, seat) { return state.attackers.has(c.uid) || !!(state.incoming && state.incoming.attackers.includes(c.uid)) || !!(P(seat) && (P(seat).attacking || []).some(x => x.uid === c.uid)); }
  // Every legal choice for one target spec: [{kind:'card',uid,seat,zone} | {kind:'player',seat}]
  // Veil of Summer: an opponent's source of one of these colors can't target that player or their permanents (CR 702.11d)
  function fxHexFrom(seat, forSeat, srcUid) {
    const p = P(seat); const h = p && p.hexFrom;
    if (!h || h.turn !== state.turn || seat === forSeat || !srcUid) return false;
    if (h.all) return true;
    const src = cardByUid(srcUid); if (!src) return false;
    const cols = String(faceOf(src).colors || src.colors || '');
    return [...String(h.colors || '')].some(k => cols.includes(k));
  }
  // mentor: "target attacking creature with lesser power" compares with the source's power (CR 702.134a)
  function fxSpecNow(spec, srcUid) {
    if (!spec || !spec.powLtSrc) return spec;
    const src = cardByUid(srcUid); const pt = src ? effectivePT(src) : null;
    return Object.assign({}, spec, { powMax: pt && pt.power != null ? +pt.power - 1 : -999 });
  }
  function fxCandidates(spec, forSeat, srcUid, x) {
    const out = [];
    if (!spec) return out;
    spec = fxSpecNow(spec, srcUid);
    Object.entries(state.players).forEach(([seat, p]) => {
      if (p.eliminated) return;
      const hexed = fxHexFrom(seat, forSeat, srcUid);
      if (!fxProtected(seat) && !hexed && !fxPlayerHexproof(seat, forSeat) && FX.targetOk(spec, { kind: 'player', ctrl: seat === forSeat ? 'you' : 'opp' }, x)) out.push({ kind: 'player', seat });
      const zones = spec.orPermNonland ? ['battlefield'] : spec.kinds.includes('spell') ? [] : spec.zone === 'exile' ? ['exile'] : spec.zone === 'graveyard' || spec.kinds.includes('card') ? ['graveyard'] : ['battlefield'];
      const exWith = spec.exiledWith ? ((cardByUid(srcUid) || {}).exiledWith || []) : null;
      zones.forEach(z => (p.zones[z] || []).forEach(c => {
        if (spec.other && c.uid === srcUid) return;
        if (exWith && (!exWith.includes(c.uid) || (isLocalSeat(seat) && isLocalSeat(fxCtrlOf(srcUid) || 'me') && c._exiledBy !== srcUid))) return;   // "exiled with ~": only what this permanent exiled (CR 607.2a)
        if (z === 'battlefield' && srcUid && fxProtFrom(c, cardByUid(srcUid))) return;   // protection: can't be targeted (702.16b)
        if (z === 'battlefield' && hexed) return;
        if (z === 'battlefield' && seat !== forSeat && c.hexFromEot && c.hexFromEot.turn === state.turn && srcUid) { const sc = cardByUid(srcUid); const cols = sc ? String(faceOf(sc).colors || sc.colors || '') : ''; if ([...c.hexFromEot.colors].some(k => cols.includes(k))) return; }   // Skrelv: hexproof from a color (CR 702.11d)
        if (c.faceDown && z === 'battlefield' && !spec.kinds.includes('permanent') && !spec.kinds.includes('creature')) return;
        if (FX.targetOk(spec, fxObjOf(c, seat, z, forSeat), x)) out.push({ kind: 'card', uid: c.uid, seat, zone: z });
      }));
    });
    if (spec.kinds.includes('spell') || spec.kinds.includes('ability')) state.stack.forEach(s => {
      if (s.card.uid === srcUid || (s.ability && !spec.kinds.includes('ability'))) return;
      if (spec.targetsYour && !fxStackTargetsYour(s, forSeat, spec.targetsYour)) return;
      if (FX.targetOk(spec, fxStackObj(s, forSeat), x)) out.push({ kind: 'card', uid: s.card.uid, seat: s.controller, zone: 'stack' });
    });
    return out;
  }
  // Siren Stormtamer: does this spell or ability target you, or a creature you control? (one from another table is taken on trust)
  function fxStackTargetsYour(s, seat, how) {
    const tg = s.fx && s.fx.targets; if (!tg) return !!s.remote || !!(P(s.controller) && P(s.controller).isRemote);
    return tg.some(l => (l || []).some(o => (o.kind === 'player' ? how !== 'creature' && how !== 'permanent' && o.seat === seat : how !== 'you' && (() => { const f = findCard(o.uid); return f && f.zone === 'battlefield' && f.seat === seat && (how === 'permanent' || typesOf(f.card).isCreature); })())));
  }
  // a stack object as targeting sees it: a spell, or an activated or triggered ability (CR 113.1a)
  function fxStackObj(s, forSeat) {
    const o = fxObjOf(s.card, s.controller, 'stack', forSeat);
    if (s.ability || s.card.isAbility) { o.isAbility = true; o.isTrigger = !!s.trigger; }
    return o;
  }
  var fxKey = (o) => o.kind === 'player' ? 'p:' + o.seat : 'c:' + o.uid;
  function fxDescribe(o) {
    if (!o) return 'nothing';
    if (o.kind === 'player') return o.seat === 'me' ? 'you' : pname(o.seat);
    const c = cardByUid(o.uid);
    return c ? nm(c) : 'a card';
  }
  // Is a chosen target still legal as the spell or ability resolves? (CR 608.2b)
  function fxStillLegal(o, spec, forSeat, srcUid, x) {
    spec = fxSpecNow(spec, srcUid);
    if (o.kind === 'player') return !!(P(o.seat) && !P(o.seat).eliminated) && !fxHexFrom(o.seat, forSeat, srcUid) && !fxPlayerHexproof(o.seat, forSeat) && FX.targetOk(spec, { kind: 'player', ctrl: o.seat === forSeat ? 'you' : 'opp' }, x);
    const f = findCard(o.uid);
    if (!f) return false;
    if (f.zone !== o.zone) return false;
    if (f.zone === 'battlefield' && srcUid && fxProtFrom(f.card, cardByUid(srcUid))) return false;
    if (f.zone === 'battlefield' && fxHexFrom(f.seat, forSeat, srcUid)) return false;
    if (f.zone === 'stack') { const it = state.stack.find(s => s.card.uid === o.uid); if (it) return FX.targetOk(spec, fxStackObj(it, forSeat), x); }
    return FX.targetOk(spec, fxObjOf(f.card, f.seat, f.zone, forSeat), x);
  }

  // ── Choosing targets ─────────────────────────────────────
  // The player clicks a glowing card or a player's plate; everything else is dimmed.
  // Graveyard targets open a picker. Esc or Cancel backs out of the whole cast.
  function fxClickTarget(spec, legal, src, label, upTo, chosenSoFar) {
    return new Promise(resolve => {
      const keys = new Set(legal.map(fxKey));
      const m = { kind: 'fx', spec, legal: keys, upTo, label, src: src ? src.uid : null, chosen: new Set((chosenSoFar || []).map(fxKey)), _pending: true, settle: resolve };
      m.resolve = (v) => { if (!m._pending) return; m._pending = false; setMode(null); resolve(v); };
      setMode(m);
    });
  }
  function fxModeHint(m) {
    const who = m.src && cardByUid(m.src) ? escapeHtml(cardByUid(m.src).name) + ': ' : '';
    return `${who}choose ${escapeHtml(m.label)}`;
  }
  function fxModeClick(e) {
    const m = state.mode2;
    const node = e.target.closest('.card');
    const plate = e.target.closest('.plate');
    if (e.target.closest('#mode-banner')) return false;
    let key = null, obj = null;
    if (node && node.dataset.uid) { key = 'c:' + node.dataset.uid; const f = findCard(node.dataset.uid); if (f) obj = { kind: 'card', uid: f.card.uid, seat: f.seat, zone: f.zone }; }
    else if (plate && plate.dataset.seat) { key = 'p:' + plate.dataset.seat; obj = { kind: 'player', seat: plate.dataset.seat }; }
    if (!key) return true;                       // swallow stray clicks while choosing
    if (!m.legal.has(key) || !obj) { toast(`That isn't a legal choice. Choose ${escapeHtml(m.label)}.`, 'warn', '115.1'); return true; }
    if (m.chosen && m.chosen.has(key)) { toast('That one is already chosen.', 'info'); return true; }
    m.resolve(obj);
    return true;
  }
  function fxDecorate() {
    const m = state.mode2 && state.mode2.kind === 'fx' ? state.mode2 : null;
    document.body.classList.toggle('fx-choosing', !!m);
    $$('.card[data-uid]').forEach(n => {
      const on = !!m && m.legal.has('c:' + n.dataset.uid);
      n.classList.toggle('fx-legal', on);
      n.classList.toggle('fx-illegal', !!m && !on && !n.classList.contains('hand-card'));
    });
    $$('.plate[data-seat]').forEach(n => n.classList.toggle('fx-legal', !!m && m.legal.has('p:' + n.dataset.seat)));
  }
  // A grid of cards to pick from: graveyard targets, discards, sacrifices, searches.
  function fxPick({ title, sub = '', cards, min = 1, max = 1, ok = 'Choose', allowCancel = true }) {
    return new Promise(resolve => {
      let ov = document.getElementById('fx-picker');
      if (!ov) {
        ov = el('div', 'arena-modal-overlay fx-picker'); ov.id = 'fx-picker';
        ov.innerHTML = '<div class="arena-modal fx-picker-box"><div class="arena-modal-header"><h3 class="fx-picker-title"></h3></div><div class="fx-picker-sub"></div><div class="fx-picker-grid"></div><div class="modal-foot fx-picker-foot"></div></div>';
        document.body.appendChild(ov);
      }
      ov.querySelector('.fx-picker-title').textContent = title;
      ov.querySelector('.fx-picker-sub').textContent = sub;
      const grid = ov.querySelector('.fx-picker-grid'); grid.textContent = '';
      const chosen = new Set();
      const foot = ov.querySelector('.fx-picker-foot'); foot.textContent = '';
      const okB = el('button', 'arena-btn arena-btn-primary', ok);
      const refresh = () => { okB.disabled = chosen.size < Math.min(min, cards.length) || chosen.size > max; grid.querySelectorAll('.fx-pick').forEach(n => n.classList.toggle('on', chosen.has(n.dataset.uid))); };
      cards.forEach(({ card }) => {
        const b = el('button', 'fx-pick'); b.type = 'button'; b.dataset.uid = card.uid; b.title = card.name;
        const url = imgUrl(card, 'normal');
        if (url) { const img = document.createElement('img'); img.src = url; img.alt = card.name; img.loading = 'lazy'; b.appendChild(img); }
        else b.appendChild(el('span', 'fx-pick-name', card.name));
        b.addEventListener('click', () => {
          if (chosen.has(card.uid)) chosen.delete(card.uid);
          else { if (max === 1) chosen.clear(); if (chosen.size < max) chosen.add(card.uid); }
          refresh();
        });
        b.addEventListener('mouseenter', () => { state.hoverUid = card.uid; });
        grid.appendChild(b);
      });
      const done = (v) => { ov.classList.remove('open'); resolve(v); };
      if (allowCancel) { const cancel = el('button', 'arena-btn arena-btn-ghost', 'Cancel'); cancel.addEventListener('click', () => done(null)); foot.appendChild(cancel); }
      okB.addEventListener('click', () => done([...chosen]));
      foot.appendChild(okB);
      refresh();
      ov.classList.add('open');
    });
  }
  // Pick an AI's target: hurt the opponent's best thing, help its own.
  var FX_HARM = new Set(['damage', 'destroy', 'exile', 'bounce', 'tuck', 'tap', 'freeze', 'counter', 'discard', 'sacrifice', 'mill', 'loseLife', 'fight']);
  function fxHarmful(eff, i) {
    return (eff.ops || []).some(op => {
      const refs = [op.to, op.who, op.a, op.b].filter(Boolean);
      const hits = refs.some(r => r.t === i || r.controllerOf === i || (r.group && r.group.ofT === i));
      if (!hits) return false;
      if (op.op === 'pump') return (op.p || 0) < 0 || (op.t || 0) < 0;
      if (op.op === 'counters') return /^-/.test(op.kind);
      return FX_HARM.has(op.op);
    });
  }
  function fxAutoPick(spec, cands, seat, eff, i, x) {
    if (!cands.length) return null;
    const harm = fxHarmful(eff, i);
    const theirs = cands.filter(o => o.seat !== seat), mine = cands.filter(o => o.seat === seat);
    const pool = harm ? (theirs.length ? theirs : (spec.upTo ? [] : cands)) : (mine.length ? mine : (spec.upTo ? [] : cands));
    if (!pool.length) return null;
    const dmgOp = (eff.ops || []).find(op => op.op === 'damage' && op.to && op.to.t === i);
    const dmg = dmgOp ? fxAmount(dmgOp.amt, { x }) : 0;
    const score = (o) => {
      if (o.kind === 'player') return harm ? (dmgOp ? 3 + (P(o.seat).life <= dmg ? 100 : 0) : 1) : 2;
      const c = cardByUid(o.uid); const pt = c ? effectivePT(c) : null;
      if (o.zone === 'stack') return 10;
      let s = (c && c.cmc) || 0;
      if (pt) s += pt.power;
      if (dmgOp && pt) s += pt.toughness - (c.damage || 0) <= dmg ? 6 : -20;
      return s;
    };
    return pool.slice().sort((a, b) => score(b) - score(a))[0];
  }
  // Choose every target an effect needs. Returns an array (one list per "target" word) or null when cancelled.
  // "if kicked (or the gift was promised), instead ... target X": a target named only in the branch that won't happen isn't chosen (CR 601.2c)
  // Comet Storm: "another target for each time this spell was kicked" (CR 702.33c)
  function fxKickCount(eff, kicked) {
    if (!eff || !(eff.targets || []).some(t => t.count === 'kick1')) return eff;
    return Object.assign({}, eff, { targets: eff.targets.map(t => t.count === 'kick1' ? Object.assign({}, t, { count: 1 + (+kicked || 0) }) : t) });
  }
  function fxKickTargets(eff, kicked) {
    if (!eff || !(eff.targets || []).length) return eff;
    const use = eff.targets.map(() => ({ always: 0, kick: 0, unkick: 0 }));
    const walk = (node, mode) => {
      if (Array.isArray(node)) { node.forEach(n => walk(n, mode)); return; }
      if (!node || typeof node !== 'object') return;
      if (node.op === 'if' && node.cond && Object.keys(node.cond).length === 1 && node.cond.kicked && mode === 'always') {
        walk(node.ops, 'kick'); walk(node.orElse, 'unkick');
        Object.keys(node).forEach(k => { if (k !== 'ops' && k !== 'orElse' && k !== 'cond') walk(node[k], mode); });
        return;
      }
      if (typeof node.t === 'number' && use[node.t]) use[node.t][mode]++;
      Object.keys(node).forEach(k => { if (k !== 't') walk(node[k], mode); });
    };
    walk(eff.ops, 'always');
    const skip = use.map(u => !u.always && (kicked ? (u.unkick && !u.kick) : (u.kick && !u.unkick)));
    if (!skip.some(Boolean)) return eff;
    return Object.assign({}, eff, { targets: eff.targets.map((t, i) => skip[i] ? Object.assign({}, t, { skip: true }) : t) });
  }
  async function fxChooseTargets(eff, src, seat, x) {
    const out = [];
    const specs = eff.targets || [];
    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i];
      if (spec.skip) { out.push([]); continue; }
      // "divided as you choose": each target gets at least 1, so no more targets than damage (CR 601.2d)
      const div = (eff.ops || []).find(o => (o.op === 'damage' || o.op === 'counters') && o.divided && o.to && o.to.t === i);
      let divN = div ? Math.max(0, div.amt && div.amt.x ? (x || 0) : (div.amt && div.amt.n) || 0) : 0;
      // Shatterskull Smashing: "if X is 6 or more, ~ deals twice X damage divided as you choose among them instead"
      if (div && div.amt && div.amt.x && div.amt.twiceAt != null && (x || 0) >= div.amt.twiceAt) divN *= 2;
      // "X target creatures" / "up to X target ...": X was chosen before targets (CR 601.2b, 601.2c)
      let need = spec.count === 'X' ? Math.max(0, x || 0) : spec.count === 'any' ? 99 : spec.count === 'kick1' ? 1 : spec.count || 1;
      // Grasp of Fate: up to one target for each opponent, each controlled by a different opponent
      if (spec.perOpp) need = state.seats.filter(k => k !== seat && P(k) && !P(k).eliminated).length;
      if (div) need = Math.min(need, Math.max(1, divN));
      const list = [];
      for (let k = 0; k < need; k++) {
        const gyOf = (o) => { const f = o.kind === 'card' && findCard(o.uid); return f ? f.seat : null; };
        const cands = fxCandidates(spec, seat, src ? src.uid : null, x).filter(o => !list.some(l => fxKey(l) === fxKey(o)) && (!spec.shareType || !list.length || (() => { const a1 = cardByUid(o.uid), b1 = cardByUid(list[0].uid); return !a1 || !b1 || fxSharesCreatureType(a1, b1); })()) && (!spec.sameGy || !list.length || gyOf(o) === gyOf(list[0])) && (!spec.perOpp || !list.some(l => { const a = findCard(l.uid), b = o.kind === 'card' && findCard(o.uid); return a && b && a.seat === b.seat; })));
        if (!cands.length) {
          if (spec.upTo || k > 0) break;
          if (seat === 'me') toast(`There's nothing to choose for ${escapeHtml(FX.describeTarget(spec))}${src ? ` (${escapeHtml(src.name)})` : ''}.`, 'warn', '601.2c');
          return null;
        }
        let pick;
        if (!fxHuman(seat)) pick = fxAutoPick(spec, cands, seat, eff, i, x);
        // "target opponent" with only one opponent to choose: no click needed (the choice is still a target, CR 115.1)
        else if (!spec.upTo && cands.length === 1 && cands[0].kind === 'player' && spec.kinds.every(k => k === 'opponent' || k === 'player') && (spec.kinds.includes('opponent') || spec.ctrl === 'opp')) { pick = cands[0]; log(`${src ? nm(src) + ' targets' : 'Target:'} ${fxDescribe(pick)}.`); }
        else if (spec.zone === 'graveyard' || (spec.kinds.includes('card') && !spec.kinds.includes('spell'))) {
          const got = await fxPick({ title: `${src ? src.name + ': ' : ''}choose ${FX.describeTarget(spec)}`, cards: cands.map(o => ({ card: cardByUid(o.uid) })), min: spec.upTo ? 0 : 1, max: 1 });
          if (got === null) return null;
          pick = got.length ? cands.find(o => o.uid === got[0]) : null;
        } else {
          const label = FX.describeTarget(spec) + (need > 1 && spec.count !== 'any' ? ` (${k + 1} of ${need})` : (spec.count === 'any' && k > 0 ? ` (${k} chosen)` : ''));
          pick = await fxClickTarget(spec, cands, src, label, spec.upTo || k > 0, list);
          if (pick === null) return null;          // cancelled
          if (pick === 'done') pick = null;
        }
        if (!pick) break;
        list.push(pick);
      }
      if (div && list.length) {
        const even = () => list.forEach((o, j) => { o.amt = Math.floor(divN / list.length) + (j < divN % list.length ? 1 : 0); });
        if (list.length === 1 || !fxHuman(seat)) even();
        else {
          let ok = false;
          for (let tries = 0; tries < 4 && !ok; tries++) {
            const name = (o) => o.kind === 'player' ? pname(o.seat) : nm(cardByUid(o.uid) || { name: 'card' }).replace(/<[^>]*>/g, '');
            const fields = list.map((o, j) => ({ key: 'd' + j, type: 'number', label: name(o), value: Math.floor(divN / list.length) + (j < divN % list.length ? 1 : 0), min: 1, max: divN }));
            const v = await ask({ title: `${src ? src.name + ': ' : ''}divide ${divN} ${div.op === 'counters' ? escapeHtml(div.kind) + ' counters' : 'damage'}`, message: `Give each target at least 1. The total has to be ${divN}.`, fields, ok: 'Done' });
            if (!v) return null;
            const amts = list.map((o, j) => parseInt(v['d' + j], 10) || 0);
            ok = amts.every(a => a >= 1) && amts.reduce((a, b) => a + b, 0) === divN;
            if (ok) list.forEach((o, j) => { o.amt = amts[j]; });
            else toast(`Each target needs at least 1, and the total has to be ${divN}.`, 'warn', '601.2d');
          }
          if (!ok) even();
        }
      }
      out.push(list);
    }
    return out;
  }

  // ── Amounts and references ───────────────────────────────
  function fxAmount(a, ctx) {
    if (typeof a === 'number') return a;
    if (!a) return 0;
    const b = fxAmountBase(a, ctx);
    let v = a.mul != null && b != null ? a.mul * b : b;
    // Wan Shi Tong: "half X, rounded down"
    if (a.half && v != null) v = a.half === 'up' ? Math.ceil(v / 2) : Math.floor(v / 2);
    return a.plus && v != null ? v + a.plus : v;   // "2 plus the sacrificed creature's mana value"
  }
  // a count of things on the table right now ("for each artifact you control", "the number of ...")
  function fxCountOf(a, ctx) {
    const me = P(ctx.controller);
    if (a.count) return a.count.reduce((s, g) => s + fxCardsOf(fxGroup(g, ctx)).length + (g.each === 'opponent' || g.each === 'player' ? fxGroup(g, ctx).length : 0), 0);
    if (a.hand) return me ? me.zones.hand.length : 0;
    if (a.gyCards) return me ? me.zones.graveyard.filter(o => a.gyCards === true || a.gyCards.some(k => k === 'permanent' ? !/\b(instant|sorcery)\b/i.test(faceOf(o).typeLine || o.typeLine || '') : new RegExp(`\\b${k}\\b`, 'i').test(faceOf(o).typeLine || o.typeLine || ''))).length : 0;
    // Arachnogenesis: creatures attacking this player right now
    if (a.attackingYou) {
      const seat = ctx.controller; let n = 0;
      if (state.incoming && Array.isArray(state.incoming.attackers)) n += state.incoming.attackers.filter(u => { const tg = state.incoming.targets && state.incoming.targets[u]; return !tg || tg === seat || (seat === 'me' && tg === 'me'); }).length;
      Object.entries(state.players).forEach(([k, q]) => { if (k === seat) return; (q.attacking || []).forEach(x => { if (x.target === seat && !(state.incoming && state.incoming.attackers.includes(x.uid))) n++; }); });
      return n;
    }
    if (a.sharesTypeAttacking) {
      // other attacking creatures that share a creature type with the one this is about (changelings share every type)
      const c = cardByUid(ctx.evUid); if (!c) return 0;
      return [...state.attackers.keys()].filter(u => u !== c.uid).map(u => cardByUid(u)).filter(Boolean).filter(x => fxSharesCreatureType(c, x)).length;
    }
    if (a.handOf) { const pl = fxRef(a.handOf, ctx).find(o => o.kind === 'player'); const q = pl && P(pl.seat); return q ? (q.isRemote ? q.handCount || 0 : q.zones.hand.length) : 0; }
    if (a.opponents) return fxOppsOf(ctx.controller).length;
    if (a.diedN) return fxDiedThisTurn();
    if (a.colorsAmong) return fxColorsAmong(ctx.controller) * (a.mul != null ? a.mul : 1);   // Chromatic Orrery
    if (a.domain) { const seen = new Set(); (me ? me.zones.battlefield : []).forEach(c => { if (!typesOf(c).isLand) return; const tl = String(faceOf(c).typeLine || c.typeLine || ''); ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'].forEach(b => { if (new RegExp('\\b' + b + '\\b').test(tl)) seen.add(b); }); }); return seen.size; }
    if (a.devotion) { let n = 0; (me ? me.zones.battlefield : []).forEach(c => { if (c.faceDown) return; String(faceOf(c).manaCost || c.manaCost || '').replace(/\{([^}]+)\}/g, (_, s) => { if ([...a.devotion].some(col => s.toUpperCase().includes(col))) n++; return ''; }); }); return n; }
    if (a.topMv) return ctx.topMv || 0;
    if (a.handDiff != null) { const q = P(ctx.controller); return q ? Math.max(0, a.handDiff - (q.isRemote ? q.handCount || 0 : q.zones.hand.length)) : 0; }
    if (a.countersOn) {
      // a card that has left the battlefield keeps the counters it had as it left (last known information, CR 608.2h)
      const f = findCard(ctx.srcUid);
      const pick = (cs) => !cs ? 0 : a.countersOn === '*' ? Object.values(cs).reduce((s, v) => s + (v > 0 ? v : 0), 0) : (cs[a.countersOn] || 0);
      if ((!f || f.zone !== 'battlefield') && ctx.evCounters && (!ctx.evUid || ctx.evUid === ctx.srcUid)) return pick(ctx.evCounters);
      const c = (f && f.card) || (ctx.lki && ctx.lki[ctx.srcUid] && ctx.lki[ctx.srcUid].card); return c ? pick(c.counters) : 0;
    }
    // Summon: Bahamut: the total mana value of a group of permanents
    if (a.sumMv) return a.sumMv.reduce((s, g) => s + fxCardsOf(fxGroup(g, ctx)).reduce((t, o) => { const c = cardByUid(o.uid); return t + (c && !c.faceDown ? (c.cmc || 0) : 0); }, 0), 0);
    if (a.maxTough) return fxCardsOf(fxGroup(a.maxTough, ctx)).reduce((m, o) => { const c = cardByUid(o.uid); const pt = c ? effectivePT(c) : null; return Math.max(m, pt ? pt.toughness : 0); }, 0);
    if (a.maxPower) return fxCardsOf(fxGroup(a.maxPower, ctx)).reduce((m, o) => { const c = cardByUid(o.uid); const pt = c ? effectivePT(c) : null; return Math.max(m, pt ? pt.power : 0); }, 0);
    if (a.mvOf) {
      const o = fxRef(a.mvOf, ctx)[0] || (a.mvOf.t != null && (ctx.targets[a.mvOf.t] || [])[0]);
      const c = o && o.uid ? (cardByUid(o.uid) || (ctx.lki && ctx.lki[o.uid] && ctx.lki[o.uid].card)) : null;
      return c ? (c.cmc || 0) : 0;
    }
    return null;
  }
  function fxAmountBase(a, ctx) {
    if (a.n != null) return a.n === 'X' ? (ctx.x || 0) : a.n;
    if (a.evMv) return ctx.evMv || 0;
    // converge (an ability word, CR 207.2c): the colors of mana the caster said they spent
    if (a.colorsSpent) { const it = cardByUid(ctx.itemUid); return it ? it._convergeN || 0 : 0; }
    if (a.evAmt) return ctx.evAmt || 0;
    if (a.paid) return ctx.paid || 0;
    const cnt = fxCountOf(a, ctx);
    if (cnt != null) return cnt;
    if (a.x) return (ctx.x || 0) * (a.x === -1 ? -1 : 1);
    if (a.sacrificedPower) return ctx.sacPower || 0;
    if (a.sacrificedMv) return ctx.sacMv || 0;
    if (a.destroyedN) return ctx.destroyedN || 0;
    if (a.discNonland) return ctx.discNonland || 0;
    if (a.discN) return ctx.discN || 0;
    if (a.destroyedTough) return ctx.destroyedTough || 0;
    if (a.lastDamage) return ctx.lastDamage || 0;
    if (a.spellsBefore) return Math.max(0, (ctx.castN || 1) - 1);
    if (a.isBefore) return Math.max(0, (ctx.castIS || 1) - 1);   // Thousand-Year Storm: other instants and sorceries cast before it this turn
    if (a.castThisTurn) { const e = (state.fxCastLog || {})[ctx.controller]; return e && e.turn === state.turn ? e.all : 0; }
    if (a.oppsAttacked) return state.fxOppsAttacked && state.fxOppsAttacked.turn === state.turn ? state.fxOppsAttacked.seats.length : 0;
    if (a.otherSpellsCast) { const e = state.fxCastLog && state.fxCastLog[ctx.controller]; return e && e.turn === state.turn ? Math.max(0, e.all - 1) : 0; }
    if (a.lifeLost) return ctx.lifeLost || 0;
    if (a.roll) return ctx.roll || 0;
    if (a.halfLife) return null;                 // per player, see loseLife
    if (a.halfLib) return null;                  // per player, see draw
    const pow = a.powerOf || a.toughnessOf;
    if (pow) {
      const objs = fxRef(pow, ctx);
      const o = objs[0];
      const lk = o && o.uid && ctx.lki && ctx.lki[o.uid];
      if (lk) return a.toughnessOf ? lk.toughness : lk.power;
      const c = o && o.uid ? cardByUid(o.uid) : null;
      const pt = c ? effectivePT(c) : null;
      return pt ? Math.max(0, a.toughnessOf ? pt.toughness : pt.power) : 0;
    }
    return 0;
  }
  // A reference in an effect → the objects it means right now.
  function fxRef(r, ctx) {
    if (!r) return [];
    if (r.t != null) return (ctx.targets[r.t] || []).filter(o => !ctx.illegal || !ctx.illegal.has(fxKey(o)));
    if (r.self) { const f = findCard(ctx.srcUid); return f ? [{ kind: 'card', uid: ctx.srcUid, seat: f.seat, zone: f.zone }] : []; }
    if (r.found) return (ctx.found || []).map(u => { const f = findCard(u); return f ? { kind: 'card', uid: u, seat: f.seat, zone: f.zone } : null; }).filter(Boolean);
    if (r.anyOpp) return fxOppsOf(ctx.controller).map(seat => ({ kind: 'player', seat }));
    if (r.ev) { const f = ctx.evUid && findCard(ctx.evUid); return f ? [{ kind: 'card', uid: ctx.evUid, seat: f.seat, zone: f.zone }] : []; }
    if (r.exiled) return (ctx.exiled || []).map(u => { const f = findCard(u); return f ? { kind: 'card', uid: u, seat: f.seat, zone: f.zone } : null; }).filter(Boolean);
    if (r.created) return (ctx.created || []).map(u => { const f = findCard(u); return f ? { kind: 'card', uid: u, seat: f.seat, zone: f.zone } : null; }).filter(Boolean);
    if (r.giftee) { const g = ctx.giftTo || (cardByUid(ctx.srcUid) || {}).giftTo; return g && P(g) && !P(g).eliminated ? [{ kind: 'player', seat: g }] : []; }
    if (r.you) return [{ kind: 'player', seat: ctx.controller }];
    // Curse of Verbosity: "each opponent attacking that player does the same"
    if (r.attacker) return ctx.attacker && ctx.attacker !== ctx.controller && fxOppsOf(ctx.controller).includes(ctx.attacker) && P(ctx.attacker) && !P(ctx.attacker).eliminated ? [{ kind: 'player', seat: ctx.attacker }] : [];
    if (r.controllerOf != null) {
      return (ctx.targets[r.controllerOf] || []).map(o => {
        if (o.kind === 'player') return { kind: 'player', seat: o.seat };
        const lk = ctx.lki && ctx.lki[o.uid];
        const seat = lk ? lk.seat : fxCtrlOf(o.uid);
        return seat ? { kind: 'player', seat } : null;
      }).filter(Boolean);
    }
    if (r.caster) return ctx.caster ? [{ kind: 'player', seat: ctx.caster }] : [];
    if (r.damagedPlayer) return ctx.damagedPlayer ? [{ kind: 'player', seat: ctx.damagedPlayer }] : [];
    // Kediss: each opponent other than the one that was dealt the damage
    if (r.oppsButDamaged) return Object.keys(state.players).filter(s => s !== ctx.controller && s !== ctx.damagedPlayer && P(s) && !P(s).eliminated && !P(s).isDummy).map(s => ({ kind: 'player', seat: s }));
    // Steel Hellkite: nonland permanents with mana value X whose controllers it dealt combat damage to this turn
    // the creatures tapped to convoke this spell (CR 702.51)
    // "for each of them": every permanent in the batch of events that triggered a "one or more" ability (CR 603.2c)
    // Balefire Dragon: "each creature that player controls" (the player it dealt combat damage to)
    if (r.damagedCreatures) { const d = ctx.damagedPlayer; return d && P(d) ? P(d).zones.battlefield.filter(c => !c.isAbility && typesOf(c).isCreature).map(c => ({ kind: 'card', uid: c.uid, seat: d, zone: 'battlefield' })) : []; }
    if (r.seatList) return r.seatList.filter(s2 => P(s2) && !P(s2).eliminated).map(s2 => ({ kind: 'player', seat: s2 }));
    if (r.uids) return r.uids.map(u => findCard(u)).filter(f => f && f.zone === 'battlefield').map(f => ({ kind: 'card', uid: f.card.uid, seat: f.seat, zone: 'battlefield' }));
    // Hedge Shredder: "put them onto the battlefield": the batch's cards wherever they are now
    if (r.evBatchAny) return (ctx.evBatch || (ctx.evUid ? [ctx.evUid] : [])).map(u => findCard(u)).filter(Boolean).map(f => ({ kind: 'card', uid: f.card.uid, seat: f.seat, zone: f.zone }));
    if (r.evBatch) return (ctx.evBatch || (ctx.evUid ? [ctx.evUid] : [])).map(u => findCard(u)).filter(f => f && f.zone === 'battlefield').map(f => ({ kind: 'card', uid: f.card.uid, seat: f.seat, zone: 'battlefield' }));
    if (r.convoked) { const sc = cardByUid(ctx.srcUid); return ((sc && sc._convoked) || []).map(u => findCard(u)).filter(f => f && f.zone === 'battlefield').map(f => ({ kind: 'card', uid: f.card.uid, seat: f.seat, zone: 'battlefield' })); }
    // Blast Zone: each nonland permanent whose mana value equals the counters the source had as it left (CR 608.2h)
    if (r.mvEqSelfCounters) {
      const n = fxAmount({ countersOn: r.mvEqSelfCounters }, ctx);
      const out = [];
      state.seats.forEach(s => { if (!P(s) || P(s).eliminated) return; P(s).zones.battlefield.forEach(c => { if (c.isAbility || typesOf(c).isLand) return; const mv = c.faceDown ? 0 : (c.cmc || 0); if (mv === n) out.push({ kind: 'card', uid: c.uid, seat: s, zone: 'battlefield' }); }); });
      return out;
    }
    if (r.hellkiteX) {
      const H = state.fxCombatHits && state.fxCombatHits.turn === state.turn ? (state.fxCombatHits.by[ctx.srcUid] || []) : [];
      const out = [];
      H.forEach(s => { if (!P(s)) return; P(s).zones.battlefield.forEach(c => { if (c.isAbility || typesOf(c).isLand) return; const mv = c.faceDown ? 0 : (c.cmc || 0); if (mv === (ctx.x || 0)) out.push({ kind: 'card', uid: c.uid, seat: s, zone: 'battlefield' }); }); });
      return out;
    }
    if (r.defending) return ctx.defending ? [{ kind: 'player', seat: ctx.defending }] : [];
    if (r.attached || r.attachedController) {
      const src = cardByUid(ctx.srcUid);
      const f = src && src.attachedTo ? findCard(src.attachedTo) : null;
      if (!f) return [];
      return r.attached ? [{ kind: 'card', uid: f.card.uid, seat: f.seat, zone: f.zone }] : [{ kind: 'player', seat: f.seat }];
    }
    if (r.group) return fxGroup(r.group, ctx);
    return [];
  }
  function fxGroup(g, ctx) {
    const out = [];
    let seats = state.seats.filter(s => P(s) && !P(s).eliminated);
    if (g.ofPlayer) { const who = ctx[g.ofPlayer]; seats = seats.filter(s => s === who); }
    // "all creatures target player controls" (Naya Charm): only the chosen player's permanents
    if (g.ofT != null) { const ps = ((ctx.targets || [])[g.ofT] || []).filter(o => o.kind === 'player').map(o => o.seat); seats = seats.filter(s => ps.includes(s)); }
    if (g.each === 'opponent' && g.anOpp) { const os = fxOppsOf(ctx.controller); const s1 = ctx.chosenOpp && os.includes(ctx.chosenOpp) ? ctx.chosenOpp : os[0]; return s1 ? [{ kind: 'player', seat: s1 }] : []; }
    if (g.each === 'opponent') return fxOppsOf(ctx.controller).map(seat => ({ kind: 'player', seat }));
    if (g.each === 'player') return seats.map(seat => ({ kind: 'player', seat }));
    const chosenT = String(ctx.chosenType || '').toLowerCase().replace(/[^a-z]/g, '').replace(/ves$/, 'f').replace(/(?<!s)s$/, '');
    if ((g.subtype === '@chosen' || g.notSubtype === '@chosen') && !chosenT) return out;
    const notT = g.notT != null ? (ctx.targets[g.notT] || []).map(o => o.uid) : [];
    const spec = { kinds: [g.each === 'permanent' ? 'permanent' : g.each], adj: g.adj || [], ctrl: g.ctrl || null, subtype: g.subtype === '@chosen' ? chosenT : g.subtype || null, notSubtype: g.notSubtype === '@chosen' ? chosenT : g.notSubtype || null, withCounter: g.withCounter || null, withoutCounter: g.withoutCounter || null, powMax: g.powMax, powMin: g.powMin, touMax: g.touMax, touMin: g.touMin, mvMax: g.mvMax, mvMin: g.mvMin, withKw: g.withKw, withoutKw: g.withoutKw };
    let powT = null;
    if (g.powGtT != null) { const t0 = ((ctx.targets || [])[g.powGtT] || [])[0]; const tc = t0 && t0.uid && cardByUid(t0.uid); if (!tc) return []; powT = (effectivePT(tc) || {}).power || 0; }
    seats.forEach(seat => P(seat).zones.battlefield.forEach(c => {
      if (g.other && c.uid === ctx.srcUid) return;
      if (powT != null && !(((effectivePT(c) || {}).power || 0) > powT)) return;
      if (notT.includes(c.uid)) return;
      if (g.enteredTurn && c._etbTurn !== state.turn) return;
      // Winds of Rath: only creatures with no Aura attached
      if (g.notEnchanted && Object.values(state.players).some(p2 => p2.zones.battlefield.some(o => o.attachedTo === c.uid && /\baura\b/i.test(faceOf(o).typeLine || o.typeLine || '')))) return;
      const obj = fxObjOf(c, seat, 'battlefield', ctx.controller);
      obj.kws = obj.kws.filter(k => k !== 'hexproof' && k !== 'shroud');     // "each" doesn't target
      if (g.andWalkers && obj.types.isPlaneswalker) { out.push({ kind: 'card', uid: c.uid, seat, zone: 'battlefield' }); return; }
      if (FX.targetOk(spec, obj, ctx.x)) out.push({ kind: 'card', uid: c.uid, seat, zone: 'battlefield' });
    }));
    if (g.andPlayers) seats.forEach(seat => { if (!g.ctrl || (g.ctrl === 'you') === (seat === ctx.controller)) out.push({ kind: 'player', seat }); });
    return out;
  }

  // ── Sending an effect to the player who owns the thing ───
  // In a live game each browser only changes its own cards; effects on someone else's
  // cards travel as small 'fx' messages and their browser applies them (with Undo).
  function fxRemote(o, op, data) {
    const seatKey = o.kind === 'player' ? o.seat : fxCtrlOf(o.uid) || o.seat;
    const p = P(seatKey);
    if (!p || !p.isRemote) return false;
    const payload = Object.assign({ to: p.mpSeat, op }, data || {});
    // All Will Be One: counters this table puts on another table's permanent or player
    if (op === 'counters' && fxPutBy && isLocalSeat(fxPutBy) && FX) { const nn = +(data && data.n) || 1; if (nn > 0) fxEvent('counterPut', { putter: fxPutBy, amt: nn }); }
    if (o.kind === 'card') payload.u = String(o.uid).replace(/^\d+:/, '');
    mpSend('fx', payload);
    return true;
  }
  function fxNodeOf(o) {
    if (!o) return null;
    if (o.kind === 'player') return document.querySelector(`.plate[data-seat="${CSS.escape(o.seat)}"]`);
    return document.querySelector(`.bf .card[data-uid="${CSS.escape(o.uid)}"], #stack-cards-container .card[data-uid="${CSS.escape(o.uid)}"]`);
  }
  function fxBeam(ctx, o) {
    const from = fxNodeOf({ kind: 'card', uid: ctx.itemUid || ctx.srcUid }) || fxNodeOf({ kind: 'card', uid: ctx.srcUid });
    const to = fxNodeOf(o);
    if (from && to) drawTargetBeam(from, to);
  }

  // ── The effects themselves ───────────────────────────────
  // Damage from a source (CR 120): players lose life (or get poison from infect), creatures
  // get damage marked (or -1/-1 counters from infect and wither), planeswalkers lose loyalty.
  // a prevention shield on a player or permanent: the next N damage this turn is prevented (CR 615.7). Returns how much it stops.
  function fxShield(holder, n, consume) {
    if (state.fxNoPrevTurn === state.turn) return 0;   // CR 615.12
    const sh = holder && holder.prevShield;
    if (!sh || sh.turn !== state.turn || !(sh.n > 0) || !(n > 0)) return 0;
    const k = Math.min(n, sh.n);
    if (consume) { sh.n -= k; if (!sh.n) delete holder.prevShield; }
    return k;
  }
  // Deflecting Palm: prevent the chosen source's next damage to this player; with reflect, deal that much to the source's controller
  function fxPalmCheck(seat, srcUid, n) {
    const p = P(seat); const sh = p && p.palmShield;
    if (!sh || sh.turn !== state.turn || !srcUid || sh.src !== srcUid || state.fxNoPrevTurn === state.turn || !(n > 0)) return 0;
    delete p.palmShield;
    log(`${escapeHtml(sh.by)}: ${n} damage from ${escapeHtml(sh.srcName)} to ${pname(seat)} was prevented.`);
    if (sh.reflect) {
      const sf = findCard(srcUid); const ctrl = sf ? sf.seat : sh.srcSeat;
      if (ctrl && P(ctrl) && !P(ctrl).eliminated) fxDamage({ kind: 'player', seat: ctrl }, n, { srcUid: sh.palmUid, controller: seat, srcName: sh.by, lki: {} }, null);
    }
    return n;
  }
  // Vigor (CR 615): damage that would be dealt to another creature its controller controls is prevented and becomes +1/+1 counters.
  // Returns how much it prevented; apply false only asks.
  // Iroas: damage to an attacking creature whose controller has the shield is prevented (CR 615)
  // Caduceus, Staff of Hermes: 'has "prevent all damage that would be dealt to this creature"' (CR 615)
  function fxDmgImmune(c) {
    if (!c || !FX || state.fxNoPrevTurn === state.turn) return false;
    if (isRemoteUid(c.uid)) return !!(c.kwWire && c.kwWire.includes('preventalldamage'));
    const g = fxGrants().get(c.uid); return !!(g && g.kws.has('preventalldamage') && !g.lose.has('preventalldamage'));
  }
  function fxGuardAtk(c, seat) {
    if (!c || state.fxNoPrevTurn === state.turn || !fxIsAttacking(c, seat)) return false;
    return fxStaticsWhere(st => st.guardAttackers && st.guardAttackers.all && st.status === 'auto').some(h => String(h.seat) === String(seat));
  }
  function fxDmgToCounters(victim, n, apply) {
    if (!(n > 0) || !victim || !fxOn() || state.fxNoPrevTurn === state.turn) return 0;
    const f = findCard(victim.uid); if (!f || f.zone !== 'battlefield' || !isLocalSeat(f.seat) || !typesOf(victim).isCreature) return 0;
    const hit = fxStaticsWhere(st => !!st.dmgToCounters && st.status === 'auto').find(h => h.seat === f.seat && !(h.st.dmgToCounters.other && h.card.uid === victim.uid));
    if (!hit) return 0;
    if (apply) { log(`${nm(hit.card)}: ${n} damage to ${nm(victim)} was prevented.`); fxCountersLocal(victim, '+1/+1', n); }
    return n;
  }
  function fxAddShield(holder, n) { const sh = holder.prevShield && holder.prevShield.turn === state.turn ? holder.prevShield : { turn: state.turn, n: 0 }; sh.n += n; holder.prevShield = sh; }
  // Obscuring Haze: a creature whose controller is an opponent of a player who cast it this turn deals no damage
  function fxHazed(src, srcSeat) {
    if (!src || state.fxNoPrevTurn === state.turn) return false;
    const f = findCard(src.uid); if (!f || f.zone !== 'battlefield' || !typesOf(f.card).isCreature) return false;
    const sSeat = srcSeat != null ? srcSeat : f.seat;
    return state.seats.some(s => P(s) && P(s).hazeTurn === state.turn && String(s) !== String(sSeat));
  }
  function fxDamage(o, n, ctx, srcTypes) {
    if (n <= 0) return 0;
    if (ctx && ctx.srcUid && fxHazed(cardByUid(ctx.srcUid))) { log(`${n} damage from ${escapeHtml(ctx.srcName || 'a creature')} was prevented.`); return 0; }
    { const vf = o.kind === 'player' ? null : findCard(o.uid); n = fxDmgRepl(n, ctx && ctx.srcUid ? cardByUid(ctx.srcUid) : null, ctx && ctx.controller, o.kind === 'player' ? o.seat : vf ? vf.seat : null, false, o.kind === 'player'); }
    const infect = !!(srcTypes && srcTypes.hasInfect), wither = !!(srcTypes && srcTypes.hasWither), dt = !!(srcTypes && srcTypes.hasDeathtouch);
    if (o.kind === 'player' && fxProtected(o.seat) && state.fxNoPrevTurn !== state.turn) { log(`${n} damage to ${pname(o.seat)} was prevented: protection from everything.`); return 0; }
    fxBeam(ctx, o);
    { const lf = o.kind === 'player' ? (isLocalSeat(o.seat) ? P(o.seat) : null) : (() => { const x = findCard(o.uid); return x && x.zone === 'battlefield' && isLocalSeat(x.seat) ? x.card : null; })();
      const pv = fxShield(lf, n, true);
      if (pv) { log(`${pv} damage to ${o.kind === 'player' ? pname(o.seat) : nm(lf)} was prevented.`); n -= pv; if (!n) return 0; } }
    if (o.kind === 'player' && isLocalSeat(o.seat) && ctx && ctx.srcUid) { n -= fxPalmCheck(o.seat, ctx.srcUid, n); if (!n) return 0; }
    if (o.kind === 'player') {
      if (!isLocalSeat(o.seat)) {
        if (infect) fxRemote(o, 'poison', { n: fxPlayerCounterAmount(n, ctx && ctx.controller) });
        else mpSendDamage(o.seat, -n, { src: ctx && ctx.srcUid });
      } else if (infect) { const pn = fxPlayerCounterAmount(n, ctx && ctx.controller); const p = P(o.seat); p.counters.poison = (p.counters.poison || 0) + pn; log(`${pname(o.seat)} got ${pn} poison counter${pn === 1 ? '' : 's'}.`); floatNumber(fxNodeOf(o), -n); runSBA(); }
      else changeLife(o.seat, -n, { noCheckpoint: true, repl: true });
      if (ctx && ctx.srcUid) fxEvent('dmgPlayer', { uid: ctx.srcUid, seat: ctx.controller, damaged: o.seat, n });
      if (ctx) ctx.dealtPlayer = (ctx.dealtPlayer || 0) + n;   // Play with Fire: "if a player is dealt damage this way"
    } else {
      const f = findCard(o.uid);
      if (!f || f.zone !== 'battlefield') return 0;
      const psrc = ctx && ctx.srcUid ? cardByUid(ctx.srcUid) : null;
      if (psrc && fxProtFrom(f.card, psrc) && state.fxNoPrevTurn !== state.turn) { log(`${n} damage to ${nm(f.card)} was prevented: protection.`); return 0; }   // 702.16e
      if (fxGuardAtk(f.card, f.seat) || fxDmgImmune(f.card)) { log(`${n} damage to ${nm(f.card)} was prevented.`); return 0; }
      if (fxDmgToCounters(f.card, n, true)) return 0;
      if (!isLocalSeat(f.seat)) fxRemote(o, 'damage', { n, dt: dt ? 1 : 0, inf: infect || wither ? 1 : 0 });
      else {
        const c = f.card, t = typesOf(c);
        if (t.isCreature) {
          if (infect || wither) c.counters['-1/-1'] = (c.counters['-1/-1'] || 0) + n;
          else { c.damage = (c.damage || 0) + n; if (dt) c._deathtouched = true; }
        }
        if (t.isPlaneswalker && c.counters.loyalty != null) c.counters.loyalty = Math.max(0, c.counters.loyalty - n);
        if (t.isBattle && c.counters.defense != null) c.counters.defense = Math.max(0, c.counters.defense - n);
        floatNumber(fxNodeOf(o), -n);
        log(`${nm(c)} was dealt ${n} damage.`);
        fxEvent('dealtDmg', { uid: c.uid, seat: f.seat, n, src: ctx && ctx.srcUid, srcSeat: ctx && ctx.controller, card: c });
        runSBA();
      }
    }
    if (srcTypes && srcTypes.hasLifelink) changeLife(ctx.controller, n, { noCheckpoint: true, repl: true });
    // Temple of Power: noncombat damage dealt this turn by red sources each player controlled
    { const sc = ctx && ctx.srcUid ? cardByUid(ctx.srcUid) : null, pc = ctx && P(ctx.controller);
      if (sc && pc && String(faceOf(sc).colors || sc.colors || '').includes('R')) { if (!pc.redNc || pc.redNc.turn !== state.turn) pc.redNc = { turn: state.turn, n: 0 }; pc.redNc.n += n; } }
    ctx.lastDamage = (ctx.lastDamage || 0) + n;
    return n;
  }
  function fxMoveTo(o, zone, opts = {}) {
    const f = findCard(o.uid);
    if (!f) return;
    if (!isLocalSeat(f.seat)) { fxRemote(o, zone === 'graveyard' ? 'destroy' : zone, opts); return; }
    if (zone === 'library') moveCard(o.uid, f.card.owner, 'library', { toBottom: !!opts.bottom });
    else moveCard(o.uid, f.card.owner || f.seat, zone);
  }
  // airbend: a card exiled this way (not a token) may be cast by its owner for {2} rather than its mana cost, for as long as it stays exiled
  function fxAirbent(uid) {
    const f = findCard(uid); if (!f || f.zone !== 'exile' || f.card.isToken || !isLocalSeat(f.seat)) return;
    f.card.playUntil = { turn: state.turn, seat: f.card.owner || f.seat, forever: true, castOnly: true, zone: 'exile', airbend: true };
  }
  // Avatar's Wrath: a "can't cast spells from anywhere but your hand" lock stays until its controller's next turn begins
  function fxHandOnlyLock(seat) {
    const L = state.fxHandOnly || [];
    state.fxHandOnly = L.filter(e => !(state.turn > e.turn && state.activeSeat === e.seat));
    return state.fxHandOnly.find(e => e.seat !== seat) || null;
  }
  function fxCardsOf(objs) { return objs.filter(o => o.kind === 'card'); }
  function fxPlayersOf(objs) { return objs.filter(o => o.kind === 'player'); }

  // A player chooses N cards from their own hand/battlefield (discard, sacrifice).
  async function fxPlayerChooses(seat, cards, n, title, worstFirst) {
    if (!cards.length || n <= 0) return [];
    if (cards.length <= n) return cards.map(c => c.uid);
    if (fxHuman(seat)) {
      const got = await fxPick({ title, cards: cards.map(card => ({ card })), min: n, max: n, ok: 'Confirm', allowCancel: false });
      return got || [];
    }
    return cards.slice().sort(worstFirst).slice(0, n).map(c => c.uid);
  }
  var fxWorst = (a, b) => ((effectivePT(a) || { power: 0 }).power + (a.cmc || 0)) - ((effectivePT(b) || { power: 0 }).power + (b.cmc || 0));
  var FX_COLOR_WORDS = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
  // a permanent's colors now: a color-setting effect first, then its face (CR 105.2)
  function fxHasColor(c, letter) {
    const cs = c && c._ov && typeof c._ov.colors === 'string' ? c._ov.colors : String((c && (faceOf(c).colors || c.colors)) || '');
    return cs.toUpperCase().includes(letter);
  }
  // one effect with a second effect's text added after it: the second one's target numbers move past the first's (splice, CR 702.47b)
  function fxMergeEff(a, b) {
    const off = (a.targets || []).length;
    const shift = (v) => {
      if (Array.isArray(v)) return v.map(shift);
      if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) o[k] = shift(v[k]); if (!('op' in v) && typeof v.t === 'number') o.t = v.t + off; return o; }
      return v;
    };
    return Object.assign({}, a, { targets: (a.targets || []).concat(b.targets || []), ops: (a.ops || []).concat(shift(b.ops || [])), text: [a.text, b.text].filter(Boolean).join('. '), x: a.x || b.x });
  }
  // Mantle of the Ancients: how many Auras and/or Equipment are attached to a permanent, on any side
  function fxAttachedCount(uid, kinds) {
    if (!uid) return 0;
    const re = new RegExp(`\\b(?:${(kinds || ['aura', 'equipment']).join('|')})\\b`, 'i');
    return Object.values(state.players).reduce((n, p) => n + ((p && p.zones && p.zones.battlefield) || []).filter(x => x.attachedTo === uid && re.test(fxTypeLine(x))).length, 0);
  }
  function fxMatches(c, filter) {
    let tl = fxTypeLine(c).toLowerCase();
    if (c.chosen && FX) { const cf = fxOf(c); if (cf && cf.statics.some(s => s.selfChosenType)) tl += ' ' + String(c.chosen).toLowerCase(); }
    const f = String(filter || '').toLowerCase().replace(/ cards?$/, '').trim();
    if (!f || f === 'a' || f === 'card') return true;
    // "basic Swamp, Mountain, or Forest": "basic" covers every choice, not just the first (Riveteers Overlook)
    const alts = f.split(/,? or |, /).map(x => x.trim());
    const lead = /^((?:basic|snow|legendary) )/.exec(alts[0] || '');
    if (lead) for (let i = 1; i < alts.length; i++) if (!alts[i].startsWith(lead[1]) && !/\s/.test(alts[i])) alts[i] = lead[1] + alts[i];
    return alts.some(alt => alt.split(/\s+/).filter(w => !['a', 'an', 'card', 'cards'].includes(w)).every(w => {
      if (w === 'basic') return /\bbasic\b/.test(tl);
      if (w === 'nonland') return !/\bland\b/.test(tl);
      if (w === 'withflash') { const fo = FX && fxOf(c); return !!(fo && fo.keywords.some(k => k.name === 'flash')); }
      // a permanent card is any card that isn't an instant or sorcery (CR 110.4a)
      if (w === 'permanent' || w === 'permanents') return /\b(?:artifact|creature|enchantment|land|planeswalker|battle)\b/.test(tl);
      if (w === 'nonpermanent') return !/\b(?:artifact|creature|enchantment|land|planeswalker|battle)\b/.test(tl);
      if (w === 'noncreature') return !/\bcreature\b/.test(tl);
      // a token copy of a card keeps the card's type line, so ask the card itself (CR 111.1)
      if (w === 'token' || w === 'tokens') return !!c.isToken || /\btoken\b/.test(tl);
      if (w === 'nontoken') return !c.isToken && !/\btoken\b/.test(tl);
      if (w === 'colored') return ['W', 'U', 'B', 'R', 'G'].some(k => fxHasColor(c, k));   // "one or more colors" (CR 105.2)
      if (w === 'colorless') return !['W', 'U', 'B', 'R', 'G'].some(k => fxHasColor(c, k));
      if (FX_COLOR_WORDS[w]) return fxHasColor(c, FX_COLOR_WORDS[w]);
      if (/^non(white|blue|black|red|green)$/.test(w)) return !fxHasColor(c, FX_COLOR_WORDS[w.slice(3)]);
      if (/^non[a-z]{3,}$/.test(w)) return !new RegExp(`\\b${w.slice(3).replace(/s$/, '')}s?\\b`).test(tl);
      return new RegExp(`\\b${w.replace(/s$/, '')}s?\\b`).test(tl);
    }));
  }
  // the seven Role tokens (CR 111.10s)
  var FX_ROLE = (kind) => {
    const k = String(kind || '').toLowerCase();
    const T = { cursed: 'Enchanted creature is 1/1.', monster: 'Enchanted creature gets +1/+1 and has trample.', royal: 'Enchanted creature gets +1/+1 and has ward {1}.', sorcerer: 'Enchanted creature gets +1/+1 and has "Whenever this creature attacks, scry 1."', virtuous: 'Enchanted creature gets +1/+1 for each enchantment you control.', wicked: 'Enchanted creature gets +1/+1.\nWhen this token is put into a graveyard, each opponent loses 1 life.', 'young hero': 'Enchanted creature has "Whenever this creature attacks, if its toughness is 3 or less, put a +1/+1 counter on it."' };
    const name = k.replace(/\b[a-z]/g, ch => ch.toUpperCase()) + ' Role';
    return { name, typeLine: 'Token Enchantment — Aura Role', oracle: 'Enchant creature\n' + (T[k] || ''), colors: '' };
  };
  var FX_NAMED_TOKEN = (name) => TOKEN_PRESETS.find(t => t.name.toLowerCase() === String(name).toLowerCase()) || ({ gold: { name: 'Gold', typeLine: 'Token Artifact — Gold', oracle: 'Sacrifice this artifact: Add one mana of any color.', colors: 'C' }, powerstone: { name: 'Powerstone', typeLine: 'Token Artifact — Powerstone', oracle: '{T}: Add {C}. This mana can\'t be spent to cast a nonartifact spell.', colors: 'C' }, shard: { name: 'Shard', typeLine: 'Token Enchantment — Shard', oracle: '{2}, Sacrifice this enchantment: Scry 1, then draw a card.', colors: 'C' }, junk: { name: 'Junk', typeLine: 'Token Artifact — Junk', oracle: '{T}, Sacrifice this artifact: Exile the top card of your library. You may play that card this turn. Activate only as a sorcery.', colors: 'C' }, incubator: { name: 'Incubator', typeLine: 'Token Artifact — Incubator', oracle: '{2}: Transform this artifact.', colors: 'C' }, lander: { name: 'Lander', typeLine: 'Token Artifact — Lander', oracle: '{2}, {T}, Sacrifice this token: Search your library for a basic land card, put it onto the battlefield tapped, then shuffle.', colors: 'C' } })[String(name).toLowerCase()] || { name: String(name), typeLine: 'Token Artifact — ' + name, colors: 'C' };
  function fxScry(seat, n, kind) {
    return new Promise(resolve => {
      if (!fxHuman(seat)) { resolve(); return; }
      if (!P(seat).zones.library.length) { resolve(); return; }
      startScry(n, kind, seat);
      if (scryState) scryState.onDone = resolve; else resolve();
    });
  }

  var fxPutBy = null;   // who is putting counters right now (Innkeeper's Talent)
  async function fxRunOp(op, ctx) {
    const prevPut = fxPutBy; fxPutBy = ctx && ctx.controller || null;
    try { return await fxRunOp0(op, ctx); } finally { fxPutBy = prevPut; }
  }
  async function fxRunOp0(op, ctx) {
    // backup: "if that's another creature, it gains ..." (CR 702.165a)
    if (op.ifOther && fxCardsOf(fxRef(op.to, ctx)).every(o => o.uid === ctx.srcUid)) return;
    const srcCard = cardByUid(ctx.srcUid) || (ctx.lki && ctx.lki[ctx.srcUid] && ctx.lki[ctx.srcUid].card);
    const srcT = srcCard ? typesOf(srcCard) : null;
    switch (op.op) {
      case 'damage': {
        let n = fxAmount(op.amt, ctx);
        let srcTypes = srcT;
        let dctx = ctx;
        if (op.src && (op.src.t != null || op.src.ev)) {
          // another object deals the damage (Dragon Tempest: "it deals"): its abilities and colors count (CR 120.3)
          const so = fxRef(op.src, ctx)[0]; const sc = so && so.uid ? (cardByUid(so.uid) || (ctx.lki && ctx.lki[so.uid] && ctx.lki[so.uid].card)) : null; if (!sc) return;
          srcTypes = typesOf(sc);
          if (op.src.ev) dctx = Object.assign({}, ctx, { srcUid: sc.uid });
        }
        if (op.trampleExcess && srcTypes && srcTypes.hasTrample) {
          // Ram Through: lethal damage to the creature, the rest to its controller (CR 702.19c)
          const o = fxRef(op.to, ctx)[0]; const tc = o && o.uid ? cardByUid(o.uid) : null;
          if (tc && findCard(tc.uid) && findCard(tc.uid).zone === 'battlefield') {
            const pt = effectivePT(tc) || { toughness: 0 };
            const lethal = srcTypes.hasDeathtouch ? Math.min(1, n) : Math.max(0, Math.min(n, (+pt.toughness || 0) - (tc.damage || 0)));
            fxDamage(o, lethal, dctx, srcTypes);
            if (n - lethal > 0) { const ctl = fxCtrlOf(tc.uid); if (ctl) fxDamage({ kind: 'player', seat: ctl }, n - lethal, dctx, srcTypes); }
            if (dctx !== ctx) { ctx.lastDamage = dctx.lastDamage; ctx.dealtPlayer = dctx.dealtPlayer; }
            return;
          }
        }
        fxRef(op.to, ctx).forEach(o => fxDamage(o, op.divided ? Math.max(0, o.amt || 0) : n, dctx, srcTypes));
        if (dctx !== ctx) { ctx.lastDamage = dctx.lastDamage; ctx.dealtPlayer = dctx.dealtPlayer; }
        return;
      }
      case 'fight': {
        const a = fxRef(op.a, ctx)[0], b = fxRef(op.b, ctx)[0];
        const ca = a && cardByUid(a.uid), cb = b && cardByUid(b.uid);
        if (!ca || !cb || findCard(ca.uid).zone !== 'battlefield' || findCard(cb.uid).zone !== 'battlefield') return;
        const pa = Math.max(0, (effectivePT(ca) || { power: 0 }).power), pb = Math.max(0, (effectivePT(cb) || { power: 0 }).power);
        fxDamage(b, pa, ctx, typesOf(ca)); fxDamage(a, pb, ctx, typesOf(cb));
        return;
      }
      case 'extraTurn': {
        const o = op.to === 'you' ? { kind: 'player', seat: ctx.controller } : (fxCardsOf(fxRef(op.to, ctx)).concat([fxRef(op.to, ctx)]).find(x => x && x.kind === 'player'));
        if (!o || !P(o.seat)) return;
        (state.extraTurns || (state.extraTurns = [])).push(o.seat);
        // each extra turn gets an id, so "that turn's end step" (Final Fortune) finds it
        state.extraSeq = (state.extraSeq || 0) + 1; (state.extraIds || (state.extraIds = [])).push(state.extraSeq); ctx.extraId = state.extraSeq;
        log(`${o.seat === 'me' ? 'You take' : pname(o.seat) + ' takes'} an extra turn after this one.`); return;
      }
      case 'extraCombatUntap':
        if (!state.extraCombat || state.extraCombat.turn !== state.turn) state.extraCombat = { turn: state.turn, n: 0 };
        state.extraCombat.untap = (state.extraCombat.untap || []).concat([ctx.controller]);
        return;
      case 'extraCombat':
        if (!state.extraCombat || state.extraCombat.turn !== state.turn) state.extraCombat = { turn: state.turn, n: 0 };
        // Full Throttle: "after this main phase, there are two additional combat phases" (no main phases between them, CR 500.8)
        if (op.chain) { state.extraCombat.chain = (state.extraCombat.chain || 0) + (op.n || 1); if (COMBAT_PHASES.includes(state.phase)) state.extraCombat.chainAfterCombat = true; log(`${escapeHtml(ctx.srcName || 'It')}: there will be ${op.n > 1 ? op.n + ' additional combat phases' : 'an additional combat phase'} right after this ${COMBAT_PHASES.includes(state.phase) ? 'combat' : 'main'} phase.`); return; }
        state.extraCombat.n += op.n || 1;
        log(`${escapeHtml(ctx.srcName || 'It')}: there will be ${op.n > 1 ? op.n + ' additional combat phases' : 'an additional combat phase'} this turn, after main phase 2 begins.`); return;
      case 'untapAttackedEachCombat':
        // Full Throttle: at the beginning of each combat this turn, untap all creatures that attacked this turn
        state.fxUntapAttacked = { turn: state.turn, seat: ctx.controller, name: ctx.srcName || "It" };
        return;
      case 'emblem': {
        const p = P(ctx.controller); if (!p) return;
        p.emblems = (p.emblems || []).concat([{ uid: 'emblem' + Math.floor(Math.random() * 1e9), name: (ctx.srcName || 'Planeswalker') + ' emblem', typeLine: 'Emblem', oracle: op.text, colors: '' }]);
        log(`${pname(ctx.controller)} got an emblem: "${escapeHtml(op.text)}".`); fxDirty(); return;
      }
      case 'destroy':
        fxCardsOf(fxRef(op.to, ctx)).forEach(o => {
          const c = cardByUid(o.uid); if (!c) return;
          if (op.ifMvMax != null && (c.cmc || 0) > op.ifMvMax) { log(`${nm(c)} has mana value over ${op.ifMvMax}, so it stays.`); return; }
          if (op.ifColor && !String(c.colors || '').includes(op.ifColor)) { log(`${nm(c)} isn't the right color, so nothing happens.`); return; }
          if (isLocalSeat(fxCtrlOf(o.uid)) && typesOf(c).hasIndestructible) { log(`${nm(c)} is indestructible.`); return; }
          fxBeam(ctx, o);
          if (isLocalSeat(fxCtrlOf(o.uid)) && !op.noRegen && fxTryRegen(c)) return;
          // last known information for "you gain life equal to its toughness" (CR 608.2h)
          if (!typesOf(c).hasIndestructible) { ctx.destroyedN = (ctx.destroyedN || 0) + 1; ctx.destroyedTough = Math.max(0, +((effectivePT(c) || {}).toughness) || 0); }
          const dSeat = fxCtrlOf(o.uid);
          fxMoveTo(o, 'graveyard', op.noRegen ? { noRegen: 1 } : {});
          // Terastodon: which controllers had a permanent put into a graveyard this way
          { const nf = findCard(o.uid); if (!isLocalSeat(dSeat) || (nf && nf.zone === 'graveyard')) (ctx.destroyedGy || (ctx.destroyedGy = [])).push(dSeat); }
        });
        return;
      case 'exile': {
        // an exile from a permanent's ability is linked to it (Oblivion Ring, Banishing Light: CR 607.2a, 610.3)
        const sf = ctx.srcUid ? findCard(ctx.srcUid) : null;
        if (op.untilLeaves && (!sf || sf.zone !== 'battlefield')) { log(`${escapeHtml(ctx.srcName || 'The source')} already left the battlefield, so nothing was exiled.`); return; }
        fxCardsOf(fxRef(op.to, ctx)).forEach(o => {
          const f = findCard(o.uid); const from = f ? f.seat : o.seat;
          fxBeam(ctx, o); fxMoveTo(o, 'exile', op.airbend ? { ab: 1 } : {});
          if (op.airbend) fxAirbent(o.uid);
          // Agatha's Soul Cauldron: remember what this permanent exiled (CR 607.2a)
          if (op.markWith && sf && sf.zone === 'battlefield') { const ec = cardByUid(o.uid); const ef = ec && findCard(o.uid); if (ec && ef && ef.zone === 'exile') fxMarkExiledWith(ec, { seat: sf.seat, card: sf.card }); }
          if (sf && sf.zone === 'battlefield' && f && f.zone === 'battlefield') { const L = state.fxLinked || (state.fxLinked = {}); (L[ctx.srcUid] || (L[ctx.srcUid] = [])).push({ uid: o.uid, seat: from, until: !!op.untilLeaves }); }
        });
        return;
      }
      case 'airbend': {
        // Avatar's Wrath: every other creature is airbent (exiled; its owner may cast it for {2}) (CR 701.65)
        const keep = new Set(fxCardsOf(fxRef(op.allBut, ctx)).map(o => o.uid));
        const all = [];
        Object.entries(state.players).forEach(([s, p]) => p.zones.battlefield.forEach(c => { if (!keep.has(c.uid) && typesOf(c).isCreature) all.push({ kind: 'card', uid: c.uid, seat: s }); }));
        all.forEach(o => { fxMoveTo(o, 'exile', { ab: 1 }); fxAirbent(o.uid); });
        log(`${escapeHtml(ctx.srcName)}: ${all.length} creature${all.length === 1 ? ' was' : 's were'} airbent. Each owner may cast them for {2}.`);
        return;
      }
      case 'oppHandOnly': {
        // Avatar's Wrath: until your next turn, your opponents cast spells only from their hands (CR 101.2, 611.2b)
        state.fxHandOnly = (state.fxHandOnly || []).concat([{ seat: ctx.controller, turn: state.turn, name: ctx.srcName }]);
        Object.values(state.players).forEach(pl => { if (pl.isRemote && pl.mpSeat != null) mpSend('fx', { to: pl.mpSeat, op: 'handOnly', by: String(ctx.srcName || '').slice(0, 80) }); });
        log(`${escapeHtml(ctx.srcName)}: until ${pposs(ctx.controller, false)} next turn, ${pposs(ctx.controller, false)} opponents can cast spells only from their hands.`);
        return;
      }
      case 'returnLinked': fxReturnLinked(ctx.srcUid, false); return;
      case 'tokenForRemembered': {
        // Skyclave Apparition: the owner of each card it exiled creates an X/X token, X being that card's mana value (CR 607.2a)
        const L = state.fxLinked && state.fxLinked[ctx.srcUid]; if (!L || !L.length) { log(`${escapeHtml(ctx.srcName || 'It')}: no exiled card, so no token.`); return; }
        const keep = [];
        L.forEach(e => {
          if (e.until) { keep.push(e); return; }
          const f = findCard(e.uid); const card = f && f.card;
          const mv = card && !card.isToken ? (+card.cmc || 0) : 0;
          const owner = (card && card.owner && P(card.owner)) ? card.owner : (f ? f.seat : e.seat);
          const def = { name: op.subtype, typeLine: 'Token Creature — ' + op.subtype, power: String(mv), toughness: String(mv), colors: op.color || '', oracle: '' };
          if (isLocalSeat(owner)) fxMakeTokens(def, 1, owner, { noCheckpoint: true });
          else fxRemote({ kind: 'player', seat: owner }, 'tokens', { n: 1, tapped: 0, named: '', def });
          log(`${escapeHtml(ctx.srcName || 'It')} left the battlefield: ${pname(owner)} ${owner === 'me' ? 'create' : 'creates'} a ${mv}/${mv} ${escapeHtml(op.subtype)} token.`);
        });
        if (keep.length) state.fxLinked[ctx.srcUid] = keep; else delete state.fxLinked[ctx.srcUid];
        requestRender();
        return;
      }
      case 'bounce': case 'toHand': fxCardsOf(fxRef(op.to, ctx)).forEach(o => { const f0 = findCard(o.uid); if (f0 && f0.zone === 'battlefield') ctx.chainSeat = f0.seat; fxBeam(ctx, o); fxMoveTo(o, 'hand'); }); return;
      case 'animate':
        fxCardsOf(fxRef(op.to, ctx)).forEach(o => {
          const c = cardByUid(o.uid); if (!c) return;
          if (op.p != null) {
            // Destiny Spinner: "an X/X Elemental creature", X counted as the ability resolves (CR 608.2h)
            const pp = typeof op.p === 'object' ? fxAmount(op.p, ctx) : op.p, tt = typeof op.t === 'object' ? fxAmount(op.t, ctx) : op.t;
            c.eotFlags = Object.assign({}, c.eotFlags, { creature: true, pt: [pp, tt], noArt: !op.artifact });
            if ((op.subs || []).length) {
              // the new creature types last until the cleanup step too (CR 205.1b)
              if (!c._eotTl) c._eotTl = c.typeLine || '';
              const tl = String(c.typeLine || ''), add = op.subs.map(w => w[0].toUpperCase() + w.slice(1)).filter(w => !new RegExp(`\\b${w}\\b`).test(tl));
              if (add.length) c.typeLine = / — /.test(tl) ? tl + ' ' + add.join(' ') : tl + ' — ' + add.join(' ');
            }
            if ((op.kws || []).length) fxPumpLocal(c, 0, 0, op.kws);
            log(`${nm(c)} became a ${pp}/${tt} creature until end of turn.`);
            return;
          }
          c.eotFlags = Object.assign({}, c.eotFlags, { creature: true }); log(`${nm(c)} became an artifact creature until end of turn.`);
        });
        fxDirty();
        return;
      case 'evadeMostLife': {
        // The Black Gate: choose a player with the most life (or tied); the target can't be blocked by creatures they control this turn
        const live = Object.keys(state.players).filter(s => P(s) && !P(s).eliminated);
        const top = Math.max(...live.map(s => P(s).life));
        const tied = live.filter(s => P(s).life === top);
        let pick = tied[0];
        if (tied.length > 1) {
          if (fxHuman(ctx.controller)) { const v = await ask({ title: `${ctx.srcName}: choose a player with the most life`, ok: 'Choose', fields: [{ key: 'p', type: 'select', label: 'Player', value: tied.find(s => s !== ctx.controller) || tied[0], options: tied.map(s => ({ label: `${pname(s)} (${P(s).life} life)`, value: s })) }] }); pick = (v && v.p) || pick; }
          else pick = tied.find(s => s !== ctx.controller) || tied[0];
        }
        log(`${escapeHtml(ctx.srcName)}: ${pname(ctx.controller)} chose ${pname(pick)}.`);
        fxCardsOf(fxRef(op.to, ctx)).forEach(o => {
          const c = cardByUid(o.uid), f = findCard(o.uid); if (!c || !f || f.zone !== 'battlefield' || !isLocalSeat(f.seat)) return;
          const prev = c.evadeSeatEot && c.evadeSeatEot.turn === state.turn ? c.evadeSeatEot : { seats: [] };
          c.evadeSeatEot = { turn: state.turn, seats: prev.seats.concat([pick]) };
          log(`${nm(c)} can't be blocked by creatures ${pname(pick)} controls this turn.`);
        });
        fxDirty(); return;
      }
      case 'colorWard': {
        // Skrelv, Defector Mite: toxic 1 and hexproof from the chosen color, and creatures of that color can't block it, this turn (CR 702.11d)
        const col = await fxChooseColor(ctx, op);
        const L = ({ white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' })[String(col).toLowerCase()] || 'B';
        fxCardsOf(fxRef(op.to, ctx)).forEach(o => {
          const c = cardByUid(o.uid), f = findCard(o.uid); if (!c || !f || f.zone !== 'battlefield' || !isLocalSeat(f.seat)) return;
          if (op.toxic) c.eotKws = [...(c.eotKws || []), 'toxic ' + op.toxic];
          c.hexFromEot = { turn: state.turn, colors: (c.hexFromEot && c.hexFromEot.turn === state.turn ? c.hexFromEot.colors : '') + L };
          c.evadeColorEot = { turn: state.turn, colors: (c.evadeColorEot && c.evadeColorEot.turn === state.turn ? c.evadeColorEot.colors : '') + L };
          log(`${nm(c)} gains toxic ${op.toxic || 0} and hexproof from ${col} until end of turn, and can't be blocked by ${col} creatures this turn.`);
        });
        fxDirty(); return;
      }
      case 'secretNumbers': {
        // Wheel of Misfortune: each player secretly chooses a number of 0 or greater, then they're revealed together (CR 701.x "secretly choose")
        const seats = state.seats.filter(s2 => P(s2) && !P(s2).eliminated);
        const picks = {};
        for (const s2 of seats) {
          if (isLocalSeat(s2) && fxHuman(s2)) {
            const n = await askNumber(`${ctx.srcName}: secretly choose a number`, 0, 'Your number (0 or greater)', 0, 99); picks[s2] = Math.max(0, parseInt(n, 10) || 0);
          } else if (!isLocalSeat(s2)) {
            const n = await askNumber(`${ctx.srcName}: the number ${pname(s2)} chose`, 0, `${pname(s2)}'s number`, 0, 99); picks[s2] = Math.max(0, parseInt(n, 10) || 0);
          } else {
            // the AI: a small hand wants a new seven, a full hand plays it safe with the lowest
            const hand = P(s2).zones.hand.length;
            picks[s2] = hand >= 5 ? 0 : 1 + Math.floor(Math.random() * 3);
          }
        }
        const vals = seats.map(s2 => picks[s2]);
        const hi = Math.max(...vals), lo = Math.min(...vals);
        log(`${escapeHtml(ctx.srcName)}: ${seats.map(s2 => `${pname(s2)} chose ${picks[s2]}`).join(', ')}.`);
        if (hi > 0) await fxRunOp({ op: 'damage', to: { seatList: seats.filter(s2 => picks[s2] === hi) }, amt: { n: hi } }, ctx);
        const wheelers = seats.filter(s2 => picks[s2] !== lo);
        if (wheelers.length) await fxRunOp({ op: 'wheel', n: 7, seatsOnly: wheelers }, ctx);
        return;
      }
      case 'becomeTreasure': {
        // Vraska, Betrayal's Sting: it's now only a Treasure artifact with the mana ability, until it leaves (CR 205.1a, 613.1d, 613.1f)
        fxCardsOf(fxRef(op.to, ctx)).forEach(o => {
          const c = cardByUid(o.uid), f = findCard(o.uid); if (!c || !f || f.zone !== 'battlefield' || !isLocalSeat(f.seat)) return;
          if (!c._treasureOrig) c._treasureOrig = { typeLine: c.typeLine, type_line: c.type_line, oracle: c.oracle, oracle_text: c.oracle_text, oracleText: c.oracleText, faces: c.faces, flipped: c.flipped, power: c.power, toughness: c.toughness, permPT: c.permPT || null };
          const was = nm(c);
          c.typeLine = 'Artifact — Treasure'; if (c.type_line != null) c.type_line = c.typeLine;
          c.oracle = '{T}, Sacrifice this artifact: Add one mana of any color.'; if (c.oracle_text != null) c.oracle_text = c.oracle; if (c.oracleText != null) c.oracleText = c.oracle;
          c.faces = null; c.flipped = false; c.power = null; c.toughness = null; delete c.permPT;
          if (state.attackers && state.attackers.has(c.uid)) state.attackers.delete(c.uid);   // no longer a creature, so it leaves combat (CR 506.4)
          log(`${was} became a Treasure artifact and lost its other card types and abilities.`);
        });
        fxDirty(); return;
      }
      case 'chooseDestroyRest': {
        // Mount Doom: choose up to N creatures on the battlefield, then destroy every other one (CR 701.8)
        const seat = ctx.controller;
        const pool = Object.keys(state.players).filter(s2 => P(s2) && !P(s2).eliminated).flatMap(s2 => P(s2).zones.battlefield.filter(x => !x.isAbility && fxMatches(x, op.kind || 'creature') && typesOf(x).isCreature !== false).map(card => ({ card, seat: s2 })));
        if (!pool.length) return;
        let keep;
        if (fxHuman(seat)) { keep = await fxPick({ title: `${ctx.srcName}: choose up to ${op.n} creature${op.n === 1 ? '' : 's'} to keep`, sub: 'Every other creature is destroyed.', cards: pool.map(p => ({ card: p.card })), min: 0, max: op.n, ok: 'Keep', allowCancel: false }) || []; }
        else keep = pool.filter(p => p.seat === seat).map(p => p.card).sort((a, b) => fxWorst(b, a)).slice(0, op.n).map(c => c.uid);
        const kept = new Set(keep);
        if (keep.length) log(`${escapeHtml(ctx.srcName)}: ${pname(seat)} chose ${keep.map(u => nm(cardByUid(u))).join(', ')}.`);
        await fxRunOp({ op: 'destroy', to: { uids: pool.filter(p => !kept.has(p.card.uid)).map(p => p.card.uid) } }, ctx);
        return;
      }
      case 'animatePerm': {
        // Tezzeret's emblem: "it becomes a 0/0 Robot artifact creature" with no duration lasts until it leaves (CR 611.2a)
        fxCardsOf(fxRef(op.to, ctx)).forEach(o => {
          const c = cardByUid(o.uid), f = findCard(o.uid); if (!c || !f || f.zone !== 'battlefield' || !isLocalSeat(f.seat)) return;
          if (op.ifNotCreature && typesOf(c).isCreature) return;
          if (!c._animOrig) c._animOrig = { typeLine: c.typeLine, permPT: c.permPT || null };
          const tl = String(c.typeLine || ''); const [sup, sub0] = tl.split(' — ');
          let main = sup; if (op.artifact !== false && !/\bArtifact\b/.test(main)) main += ' Artifact'; if (!/\bCreature\b/.test(main)) main += ' Creature';
          const subs = (sub0 ? sub0.split(' ') : []).concat((op.subs || []).map(w => w[0].toUpperCase() + w.slice(1)).filter(w => !new RegExp(`\\b${w}\\b`).test(sub0 || '')));
          c.typeLine = main.trim() + (subs.length ? ' — ' + subs.join(' ') : '');
          c.permPT = [op.p || 0, op.t || 0];
          log(`${nm(c)} became a ${op.p || 0}/${op.t || 0} ${(op.subs || []).map(w => w[0].toUpperCase() + w.slice(1)).join(' ')} artifact creature.`);
        });
        fxDirty(); return;
      }
      case 'earthbend': {
        // earthbend N (CR 701.66): the land becomes a 0/0 creature with haste that's still a land, gets N +1/+1 counters, and comes back tapped when it dies or is exiled
        const n = fxAmount(op.amt || { n: op.n || 0 }, ctx);
        fxCardsOf(fxRef(op.to, ctx)).forEach(o => {
          const c = cardByUid(o.uid), f = findCard(o.uid); if (!c || !f || f.zone !== 'battlefield' || !isLocalSeat(f.seat)) return;
          c.earthbent = true; c.sick = c.sick || false;
          if (n > 0) fxCountersLocal(c, '+1/+1', n);
          log(`${nm(c)} was earthbent: it's a ${n}/${n} land creature with haste.`);
        });
        fxDirty();
        return;
      }
      case 'tuck': {
        for (const o of fxCardsOf(fxRef(op.to, ctx))) {
          let bottom = !!op.bottom;
          if (op.choose) {
            const f = findCard(o.uid); if (!f) continue;
            if (fxHuman(ctx.controller)) { const v = await ask({ title: `${ctx.srcName}: put ${nm(f.card)} where?`, ok: 'Put it there', fields: [{ key: 'w', type: 'select', label: 'Library', options: [{ label: 'On top', value: 'top' }, { label: 'On the bottom', value: 'bottom' }] }] }); bottom = !v || v.w !== 'top'; }
            else bottom = f.seat !== ctx.controller;
          }
          fxMoveTo(o, 'library', { bottom });
        }
        return;
      }
      case 'reanimate':
        fxCardsOf(fxRef(op.to, ctx)).forEach(o => {
          const f = findCard(o.uid); if (!f) return;
          if (op.fromGrave && f.zone !== 'graveyard') return;
          if (op.withCounter && f.zone !== 'graveyard') return;   // Persist, Broodmoth: only from the graveyard (CR 400.7)
          if (!isLocalSeat(f.seat) && f.zone === 'exile' && op.enterCounter) { fxRemote(o, 'exileGive', { tp: op.tapped ? 1 : 0, ck: op.enterCounter.kind, cn: op.enterCounter.n, by: String(ctx.srcName || '').slice(0, 80) }); return; }
          // It That Betrays: a card an opponent just sacrificed comes onto our battlefield (CR 110.2)
          if (!isLocalSeat(f.seat) && f.zone === 'graveyard' && op.sacTaken) { fxRemote(o, 'graveGive', { tp: op.tapped ? 1 : 0, by: String(ctx.srcName || '').slice(0, 80) }); return; }
          if (!isLocalSeat(f.seat)) { toast(`Put ${nm(f.card)} onto the battlefield by hand: it's in another player's graveyard.`, 'info'); return; }
          // "return it ... transformed": it comes back with its back face up (CR 712.14); a card with no back face stays put (CR 712.14b)
          if (op.transformed) { if (f.card.isToken || !(hasBackFace(f.card) || f.card.sid)) { log(`${nm(f.card)} has no back face, so it stays where it is.`); return; } f.card.flipped = true; }
          // Mantle of the Ancients: "attached to enchanted creature": an Aura or Equipment that can't be attached stays where it is (CR 303.4f)
          let onto = null;
          if (op.attachTo) { onto = fxCardsOf(fxRef(op.attachTo, ctx))[0]; const fo = onto && findCard(onto.uid); if (!fo || fo.zone !== 'battlefield' || !typesOf(fo.card).isCreature) { log(`${nm(f.card)} has nothing to be attached to, so it stays in the graveyard.`); return; } }
          moveCard(o.uid, op.owner ? (f.card.owner || f.seat) : ctx.controller, 'battlefield', { tapped: !!op.tapped });
          if (onto) { const x = cardByUid(o.uid); if (x) { x.attachedTo = onto.uid; fxDirty(); log(`${nm(x)} was attached to ${nm(cardByUid(onto.uid) || onto)}.`); } }
          // Persist: "with a -1/-1 counter on it": it enters with the counter (CR 614.1c, 122.6)
          // The Darkness Crystal: "with two additional +1/+1 counters on it" (CR 122.6)
          if (op.enterCounter) { const x = cardByUid(o.uid); const fx2 = x && findCard(o.uid); if (x && fx2 && fx2.zone === 'battlefield') fxCountersLocal(x, op.enterCounter.kind, op.enterCounter.n); }
          if (op.withCounter) { const x = cardByUid(o.uid); const fx2 = x && findCard(o.uid); if (x && fx2 && fx2.zone === 'battlefield') fxCountersLocal(x, op.withCounter.kind, op.withCounter.n); }
          if (op.transformed) { const x = cardByUid(o.uid); if (x) { x.flipped = true; log(`${escapeHtml(f.card.name)} returned transformed as <strong>${escapeHtml(faceOf(x).name || 'its back face')}</strong>.`); } }
        });
        return;
      case 'counter':
        fxCardsOf(fxRef(op.to, ctx)).forEach(o => {
          const f = findCard(o.uid); if (!f || f.zone !== 'stack') return;
          const tfx = fxOf(f.card);
          if (op.ifColor && !String(f.card.colors || '').includes(op.ifColor)) { log(`${nm(f.card)} isn't the right color, so it isn't countered.`); return; }
          if (fxUncounterable(f.card, f.seat)) { log(`${nm(f.card)} can't be countered.`); return; }
          const n = op.unless === 'X' ? (ctx.x || 0) : op.unless;
          if (n != null) { fxCounterUnless(o, f, n, ctx); return; }
          fxBeam(ctx, o);
          if (!f.card.isAbility) fxEvent('countered', { uid: o.uid, seat: ctx.controller });   // Baral: a spell or ability you control counters a spell
          if (f.card.isAbility && isLocalSeat(f.seat)) { const i = state.stack.findIndex(s => s.card.uid === o.uid); if (i >= 0) state.stack.splice(i, 1); fxClearArrows(o.uid); advise(`${nm(f.card)} was countered.`, 'warning', '701.5'); requestRender(); return; }
          if (!isLocalSeat(f.seat)) fxRemote(o, 'counter', op.exile ? { exile: 1 } : op.libTop ? { top: 1 } : {});
          else { moveCard(o.uid, f.card.owner || f.seat, op.exile ? 'exile' : op.libTop ? 'library' : 'graveyard', op.libTop ? { silent: true, top: true } : { silent: true }); advise(`${nm(f.card)} was countered${op.exile ? ' and exiled' : op.libTop ? ' and put on top of its owner\'s library' : ''}.`, 'warning', '701.5'); }
        });
        return;
      case 'pump': {
        let kws = op.kws || [];
        if (kws.some(k => /the color of your choice/.test(k))) { const orC = kws.some(k => /colorless or from the color of your choice/.test(k)); const col = await fxChooseColor(ctx, op, orC); kws = kws.map(k => k.replace(/colorless or from the color of your choice/g, col).replace(/the color of your choice/g, col)); }
        fxCardsOf(fxRef(op.to, ctx)).forEach(o => {
          const f = findCard(o.uid); if (!f || f.zone !== 'battlefield') return;
          let pv = fxAmount(op.p || 0, ctx), tv = fxAmount(op.t || 0, ctx);
          // CR 701.10d: doubling power gives +X/+0 where X is the power now
          if (op.double) { const cur = effectivePT(f.card); pv = cur.power || 0; tv = op.double === 'pt' ? (cur.toughness || 0) : 0; }
          if (!isLocalSeat(f.seat)) { fxRemote(o, 'pump', { p: pv, t: tv, k: kws }); return; }
          if (op.untilNext) { const ks = kws.filter(fxKwOk); if (ks.length) { const old = f.card.ntKws && f.card.ntKws.seat === ctx.controller ? f.card.ntKws.kws : []; f.card.ntKws = { seat: ctx.controller, turn: state.turn, kws: [...new Set(old.concat(ks))] }; log(`${nm(f.card)} gains ${ks.join(', ')} until ${pname(ctx.controller) === 'You' ? 'your' : 'its controller\'s'} next turn.`); } return; }
          fxPumpLocal(f.card, pv, tv, kws);
        });
        return;
      }
      case 'counters':
        if (op.divided) { fxRef(op.to, ctx).forEach(o => { if (o.kind !== 'card') return; const f = findCard(o.uid); const n = Math.max(0, o.amt || 0); if (!f || f.zone !== 'battlefield' || !n) return; if (!isLocalSeat(f.seat)) { fxRemote(o, 'counters', { kind: op.kind, n }); return; } fxCountersLocal(f.card, op.kind, n); }); return; }
        fxCardsOf(fxRef(op.to, ctx)).forEach(o => {
          const f = findCard(o.uid); if (!f || f.zone !== 'battlefield') return;
          // "double the number of +1/+1 counters on it": put that many more (CR 122.7)
          const n = op.double ? ((f.card.counters || {})[op.kind] || 0) : fxAmount(op.amt, ctx); if (!n) return;
          if (op.ifNone && f.card.counters && (f.card.counters['+1/+1'] || 0) > 0) { log(`${nm(f.card)} already has +1/+1 counters, so it doesn't adapt.`); return; }
          if (!isLocalSeat(f.seat)) { fxRemote(o, 'counters', { kind: op.kind, n }); return; }
          fxCountersLocal(f.card, op.kind, n);
        });
        return;
      case 'removeCounters': {
        // Heartless Act: "remove up to three counters from target creature" (any kinds; the caster picks which)
        for (const o of fxCardsOf(fxRef(op.to, ctx))) {
          const f = findCard(o.uid); if (!f || f.zone !== 'battlefield') continue;
          const have = Object.assign({}, f.card.counters || {}); Object.keys(have).forEach(k => { if (!(have[k] > 0) || (op.kind && k !== op.kind)) delete have[k]; });
          let left = fxAmount(op.amt, ctx) || 0; const plan = {};
          const kinds = () => Object.keys(have).filter(k => have[k] > 0);
          if (fxHuman(ctx.controller) && kinds().length > 1) {
            while (left > 0 && kinds().length) {
              const v = await ask({ title: `${ctx.srcName}: remove a counter from ${nm(f.card)}`, message: `${left} left to remove.`, ok: 'Remove', fields: [{ key: 'k', type: 'select', label: 'Counter', options: kinds().map(k => ({ label: `${k} (${have[k]})`, value: k })).concat(op.upTo ? [{ label: 'Stop here', value: '' }] : []) }] });
              const k = v && v.k; if (!k) break;
              have[k]--; plan[k] = (plan[k] || 0) + 1; left--;
            }
          } else {
            // the AI takes the counters that help it least: an opponent's +1/+1 and loyalty first, its own -1/-1 first
            const mine = f.seat === ctx.controller;
            const order = kinds().sort((a, b) => { const sc = k => mine ? (k === '-1/-1' ? 0 : 2) : (k === '+1/+1' || k === 'loyalty' ? 0 : 1); return sc(a) - sc(b); });
            for (const k of order) { const n = Math.min(left, have[k]); if (n > 0) { plan[k] = n; left -= n; } if (!left) break; }
          }
          if (!Object.keys(plan).length) continue;
          if (!isLocalSeat(f.seat)) { fxRemote(o, 'rmCounters', { plan }); continue; }
          let tot = 0; Object.entries(plan).forEach(([k, n]) => { f.card.counters[k] -= n; if (!f.card.counters[k]) delete f.card.counters[k]; tot += n; });
          log(`${ctx.srcName}: removed ${tot} counter${tot === 1 ? '' : 's'} from ${nm(f.card)}.`);
          runSBA();
        }
        return;
      }
      case 'tap': case 'untap': case 'freeze':
        fxCardsOf(fxRef(op.to, ctx)).forEach(o => {
          const f = findCard(o.uid); if (!f || f.zone !== 'battlefield') return;
          if (!isLocalSeat(f.seat)) { fxRemote(o, op.op, {}); return; }
          fxTapLocal(f.card, op.op);
        });
        return;
      case 'flagEOT':
        fxCardsOf(fxRef(op.to, ctx)).forEach(o => {
          const f = findCard(o.uid); if (!f || f.zone !== 'battlefield') return;
          const say = op.flag === 'noAct' ? "can't have its activated abilities activated this turn" : op.flag === 'noCombatDmg' ? 'deals and is dealt no combat damage this turn' : op.flag === 'exileDies' ? 'will be exiled instead if it would die this turn' : op.flag === 'unblockable' ? "can't be blocked this turn" : "can't block this turn";
          if (!isLocalSeat(f.seat)) { if (op.flag === 'noCombatDmg') { f.card._noCD = state.turn; log(`${nm(f.card)} ${say}.`); } fxRemote(o, 'flag', { flag: op.flag }); return; }
          f.card.eotFlags = Object.assign({}, f.card.eotFlags, { [op.flag]: true });
          log(`${nm(f.card)} ${say}.`);
        });
        return;
      case 'draw':
        for (const o of fxPlayersOf(fxRef(op.who, ctx))) {
          // Peer into the Abyss: half the cards in that player's own library, rounded up
          let n = op.amt && op.amt.halfLib ? Math.ceil((P(o.seat).isRemote ? (P(o.seat).libraryCount || 0) : P(o.seat).zones.library.length) / 2) : fxAmount(op.amt, ctx);
          if (op.may) {
            // "that player may draw": their choice; a remote player is asked on their own screen
            if (!isLocalSeat(o.seat)) { fxRemote(o, 'drawMay', { n, by: str(ctx.srcName, 60) }); continue; }
            if (fxHuman(o.seat)) { const r = await ask({ title: `${escapeHtml(ctx.srcName)}: draw ${n === 1 ? 'a card' : n + ' cards'}?`, ok: 'Continue', fields: [{ key: 'v', type: 'select', label: 'Choice', value: 'y', options: [{ label: 'Draw', value: 'y' }, { label: "Don't draw", value: 'n' }] }] }); if (!r || r.v !== 'y') { log(`${pname(o.seat)} chose not to draw.`); continue; } }
          }
          if (op.upTo && fxHuman(o.seat) && n > 0) { const got = await askNumber(`Draw up to ${n} cards`, n, 'Cards to draw', 0, n); n = Math.max(0, Math.min(n, parseInt(got, 10) || 0)); }
          if (!isLocalSeat(o.seat)) fxRemote(o, 'draw', { n });
          else if (fxDredgeOptions(o.seat).length) await fxDrawOrDredge(o.seat, n, { noCheckpoint: true });
          else drawCard(o.seat, n, { noCheckpoint: true });
        }
        return;
      case 'scapeshift': {
        // "sacrifice any number of lands. search your library for up to that many land cards, put them onto the battlefield tapped"
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const lands = P(seat).zones.battlefield.filter(c => typesOf(c).isLand);
        let uids = [];
        if (fxHuman(seat)) { if (lands.length) uids = (await fxPick({ title: `${escapeHtml(ctx.srcName)}: sacrifice any number of lands`, cards: lands.map(c => ({ card: c })), min: 0, max: lands.length, ok: 'Sacrifice' })) || []; }
        else { const libLands = P(seat).zones.library.filter(c => typesOf(c).isLand).length; uids = lands.slice(0, Math.min(lands.length, libLands)).map(c => c.uid); }
        uids.forEach(u => { const c = cardByUid(u); if (!c) return; moveCard(u, c.owner || seat, 'graveyard', { silent: true }); log(`${pname(seat)} sacrificed ${nm(c)}.`); fxSacrificed(seat, c); });
        if (uids.length) await fxSearchLocal(seat, { filter: 'land' }, 'battlefield', true, uids.length, true);
        else log(`${pname(seat)} sacrificed no lands, so nothing is found.`);
        shuffleLibrary(seat, true);
        return;
      }
      case 'homeward': {
        const n = fxHomewardLocal();
        if (state.mode === 'mp') mpSend('fx', { op: 'homeward' });
        if (!n && state.mode !== 'mp') log('Every creature is already with its owner.');
        return;
      }
      case 'echoDone': { const f = findCard(ctx.srcUid); if (f && f.zone === 'battlefield') f.card.echoDone = true; return; }
      case 'removeFromCombat': {
        // the creature stops attacking or blocking; it deals and is dealt no combat damage (CR 506.4)
        for (const o of fxCardsOf(fxRef(op.to, ctx))) {
          const c = cardByUid(o.uid); if (!c) continue;
          const was = state.attackers.has(o.uid) || state.blocks.has(o.uid);
          state.attackers.delete(o.uid); state.blocks.delete(o.uid);
          state.arrows = (state.arrows || []).filter(a => !(a.from && a.from.uid === o.uid));
          if (was) log(`${nm(c)} was removed from combat.`);
        }
        fxDirty(); requestRender(); return;
      }
      case 'addType': {
        // Liquimetal Torque: a card type is added in front of the type line (CR 205.1b); "until end of turn" goes back at cleanup
        const ty = ['Artifact', 'Enchantment', 'Creature', 'Land'].includes(op.type) ? op.type : null; if (!ty) return;
        for (const o of fxCardsOf(fxRef(op.to, ctx))) {
          const f = findCard(o.uid); if (!f || f.zone !== 'battlefield') continue; const c = f.card;
          const tl = String(c.typeLine || ''); const head = tl.split(/\s[—-]\s/)[0]; if (new RegExp(`\\b${ty}\\b`, 'i').test(head)) continue;
          if (op.eot) { if (!c._eotTl) c._eotTl = tl; } else if (!c._preSubTl) c._preSubTl = tl;
          const lead = (head.match(/^((?:Legendary|Basic|Snow|World|Token|Tribal|Kindred)\s+)*/i) || [''])[0];
          c.typeLine = lead + ty + ' ' + tl.slice(lead.length);
          log(`${nm(c)} is also ${/^[AE]/.test(ty) ? 'an' : 'a'} ${ty.toLowerCase()}${op.eot ? ' until end of turn' : ''}.`);
        }
        fxDirty(); requestRender(); return;
      }
      case 'addSubtype': {
        // Portal to Phyrexia: "it's a Phyrexian in addition to its other types" lasts until it leaves the battlefield
        const sub = String(op.sub || '').replace(/[^A-Za-z' -]/g, '').slice(0, 30); if (!sub) return;
        for (const o of fxCardsOf(fxRef(op.to, ctx))) {
          const f = findCard(o.uid); if (!f || f.zone !== 'battlefield') continue; const c = f.card;
          const tl = String(c.typeLine || ''); if (new RegExp(`\\b${sub}\\b`, 'i').test(tl)) continue;
          if (!c._preSubTl) c._preSubTl = tl;
          c.typeLine = /[—-]/.test(tl) ? `${tl} ${sub}` : `${tl} — ${sub}`;
        }
        fxDirty(); requestRender(); return;
      }
      case 'syphon': {
        // Syphon Mind: each other player with a card discards one, and you draw that many (CR 608.2c)
        let n = 0;
        for (const seat of Object.keys(state.players)) {
          if (seat === ctx.controller) continue; const o = P(seat); if (!o || o.eliminated || !o.zones.hand.length) continue;
          n++;
          if (!isLocalSeat(seat)) fxRemote(o, 'discard', { n: 1, random: 0 }); else await fxDiscardLocal(seat, 1, false);
        }
        if (isLocalSeat(ctx.controller) && n) drawCard(ctx.controller, n, { noCheckpoint: true });
        log(`${escapeHtml(ctx.srcName)}: ${n} card${n === 1 ? '' : 's'} discarded, ${pname(ctx.controller)} drew ${n}.`);
        return;
      }
      case 'discardHand':
        // "discard your hand" (CR 701.8): every card, no choice
        for (const o of fxPlayersOf(fxRef(op.who, ctx))) {
          if (!isLocalSeat(o.seat)) { fxRemote(o, 'discardHand', {}); continue; }
          fxDiscardHandLocal(o.seat);
        }
        return;
      case 'mizzix': {
        // Mizzix's Mastery: exile the instant/sorcery card(s), then copy each and you may cast the copy for free (CR 707.12)
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const isIS = (c) => { const t = typesOf(c); return t.isInstant || t.isSorcery; };
        const cards = (op.each ? P(seat).zones.graveyard.filter(isIS) : fxCardsOf(fxRef(op.to, ctx)).map(o => cardByUid(o.uid)).filter(c => c && (findCard(c.uid) || {}).zone === 'graveyard'));
        if (!cards.length) return;
        cards.forEach(c => moveCard(c.uid, c.owner || seat, 'exile', { silent: true }));
        log(`${escapeHtml(ctx.srcName)}: ${pname(seat)} exiled ${cards.map(c => nm(c)).join(', ')} from ${seat === 'me' ? 'your' : 'their'} graveyard.`);
        for (const orig of cards) {
          const yes = fxHuman(seat) ? await confirmDialog(`${escapeHtml(ctx.srcName)}: cast a copy of ${escapeHtml(orig.name)}`, `Cast a copy of ${escapeHtml(orig.name)} without paying its mana cost?`, 'Cast the copy') : fxCanCast(orig, seat);
          if (!yes) continue;
          const copy = Object.assign(JSON.parse(JSON.stringify(orig)), { uid: 'cp' + (state.nextUid++), owner: seat, isToken: true, isCopy: true, faceDown: false, counters: {}, ptMod: { p: 0, t: 0 } });
          P(seat).zones.hand.push(copy);
          const ok = await fxCast(copy, seat, { fromZone: 'hand', free: true });
          if (!ok) { const h = P(seat).zones.hand, i = h.findIndex(x => x.uid === copy.uid); if (i >= 0) h.splice(i, 1); requestRender(); }
        }
        return;
      }
      case 'beseech': {
        // Beseech the Mirror: tutor face down; if bargained, cast it free when its mana value is small enough; otherwise it goes to hand
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const lib = P(seat).zones.library; if (!lib.length) { shuffleLibrary(seat, true); return; }
        fxEvent('oppSearch', { seat });
        const barg = !!(ctx.kicked || (cardByUid(ctx.srcUid) || {}).kicked);
        const smallOk = (c) => barg && !typesOf(c).isLand && (c.cmc || 0) <= op.mvMax;
        let uid;
        if (fxHuman(seat)) { const got = await fxPick({ title: `${ctx.srcName}: search your library for a card`, sub: barg ? `It was bargained: you may cast the card for free if its mana value is ${op.mvMax} or less.` : 'It goes into your hand.', cards: lib.map(card => ({ card })), min: 1, max: 1, ok: 'Choose' }); uid = got && got[0]; }
        else { const pool = lib.slice().sort((a, b) => (smallOk(b) - smallOk(a)) || ((b.cmc || 0) - (a.cmc || 0))); uid = pool[0] && pool[0].uid; }
        const c = uid && cardByUid(uid);
        if (c) { moveCard(uid, seat, 'exile', { silent: true }); c.faceDown = true; log(`${escapeHtml(ctx.srcName)}: ${pname(seat)} exiled a card face down.`); }
        shuffleLibrary(seat, true);
        if (!c) return;
        let cast = false;
        if (smallOk(c)) {
          const yes = fxHuman(seat) ? await confirmDialog(`${escapeHtml(ctx.srcName)}: cast ${escapeHtml(c.name)}`, `Cast ${escapeHtml(c.name)} without paying its mana cost? If you don't, it goes into your hand.`, 'Cast it') : fxCanCast(c, seat);
          if (yes) { c.faceDown = false; cast = true; await fxCast(c, seat, { fromZone: 'exile', free: true }); }
        }
        if (!cast) { const f = findCard(uid); if (f && f.zone === 'exile') { c.faceDown = false; moveCard(uid, seat, 'hand', { silent: true }); log(`${escapeHtml(ctx.srcName)}: ${pname(seat)} put the exiled card into ${seat === 'me' ? 'your' : 'their'} hand.`); } }
        return;
      }
      case 'harness': {
        // CR 702.183: harnessed stays until the permanent leaves the battlefield
        const c = cardByUid(ctx.srcUid); const f = c && findCard(c.uid);
        if (!c || !f || f.zone !== 'battlefield') return;
        c.harnessed = true; log(`${nm(c)} is harnessed. Its ∞ ability now works.`);
        return;
      }
      case 'conduitCast': {
        // Conduit of Worlds: only if you haven't cast a spell this turn; once you do, no more spells this turn
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const e = (state.fxCastLog || {})[seat];
        if (e && e.turn === state.turn && e.all > 0) { log(`${escapeHtml(ctx.srcName)}: ${pname(seat)} already cast a spell this turn, so the card can't be cast this way.`); return; }
        const o = fxCardsOf(fxRef(op.to, ctx))[0]; const f = o && findCard(o.uid);
        if (!f || f.zone !== 'graveyard' || f.seat !== seat) return;
        if (fxHuman(seat) ? !(await confirmDialog(escapeHtml(ctx.srcName), `Cast ${nm(f.card)} from your graveyard? If you do, you can't cast other spells this turn.`, 'Cast it')) : !fxCanCast(f.card, seat)) return;
        await fxCast(f.card, seat, { fromZone: 'graveyard' });
        const g = findCard(f.card.uid);
        if (!g || g.zone !== 'graveyard') { state.fxNoMoreCasts = { turn: state.turn, seat, name: ctx.srcName }; log(`${pname(seat)} can't cast additional spells this turn.`); }
        return;
      }
      case 'tibalt': {
        // Tibalt's Trickery (CR 608.2c): everything after the counter happens even if the spell can't be countered
        const o = fxCardsOf(fxRef(op.to, ctx))[0]; const f = o && findCard(o.uid);
        if (!f || f.zone !== 'stack') return;
        const who = f.seat, nm0 = f.card.name;
        await fxRunOp0({ op: 'counter', to: op.to }, ctx);
        const n = 1 + Math.floor(Math.random() * 3);
        log(`${escapeHtml(ctx.srcName)}: chose ${n} at random.`);
        if (!isLocalSeat(who)) { advise(`${escapeHtml(ctx.srcName)}: ${pname(who)} mills ${n}, then exiles cards from the top of their library until a nonland card not named ${escapeHtml(nm0)}. They may cast it free, then put the other exiled cards on the bottom in a random order. Ask them to do it.`, 'info'); return; }
        fxMillLocal(who, n);
        const lib = P(who).zones.library; const got = []; let hit = null;
        while (lib.length) { const c = lib[0]; moveCard(c.uid, who, 'exile', { silent: true }); got.push(c); if (!typesOf(c).isLand && c.name !== nm0) { hit = c; break; } }
        if (got.length) log(`${pname(who)} exiled ${got.map(c => nm(c)).join(', ')}.`);
        if (hit) {
          const yes = fxHuman(who) ? await confirmDialog(escapeHtml(ctx.srcName), `Cast ${nm(hit)} without paying its mana cost?`, 'Cast it free') : fxCanCast(hit, who);
          if (yes) { hit.faceDown = false; await fxCast(hit, who, { fromZone: 'exile', free: true }); }
        }
        const rest = got.filter(c => (findCard(c.uid) || {}).zone === 'exile');
        for (let i = rest.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [rest[i], rest[j]] = [rest[j], rest[i]]; }
        rest.forEach(c => moveCard(c.uid, who, 'library', { silent: true, toBottom: true }));
        if (rest.length) log(`${pname(who)} put ${rest.length} exiled card${rest.length === 1 ? '' : 's'} on the bottom of ${who === 'me' ? 'your' : 'their'} library in a random order.`);
        return;
      }
      case 'exileUntilEach': {
        // Etali, Primal Conqueror: each player exiles from the top until a nonland card
        ctx.exiled = [];
        for (const o of fxPlayersOf(fxRef(op.who, ctx))) {
          if (!isLocalSeat(o.seat)) { advise(`${escapeHtml(ctx.srcName)}: ${pname(o.seat)} exiles cards from the top of their library until they exile a nonland card. Ask them to do it, and to hand that card to you if you cast it.`, 'info'); continue; }
          const lib = P(o.seat).zones.library; const got = [];
          while (lib.length) { const c = lib[0]; got.push(c); ctx.exiled.push(c.uid); moveCard(c.uid, o.seat, 'exile', { silent: true }); if (!typesOf(c).isLand) break; }
          if (got.length) log(`${escapeHtml(ctx.srcName)}: ${pname(o.seat)} exiled ${got.map(c => nm(c)).join(', ')} from the top of ${o.seat === 'me' ? 'your' : 'their'} library.`);
        }
        return;
      }
      case 'castExiledFree': {
        // Etali, Primal Storm: any number of the exiled cards, cast for free as this resolves (CR 608.2g)
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const pool = (ctx.exiled || []).map(cardByUid).filter(c => c && (findCard(c.uid) || {}).zone === 'exile' && !typesOf(c).isLand);
        if (!pool.length) return;
        let uids;
        if (fxHuman(seat) && op.one) uids = (await confirmDialog(`${escapeHtml(ctx.srcName)}: cast ${escapeHtml(pool[0].name)}`, `Cast ${escapeHtml(pool[0].name)} from exile without paying its mana cost? If you don't, it stays in exile.`, 'Cast it free')) ? [pool[0].uid] : [];
        else if (fxHuman(seat)) uids = (await fxPick({ title: `${ctx.srcName}: cast any number of these for free`, cards: pool.map(card => ({ card })), min: 0, max: pool.length, ok: 'Cast', allowCancel: true })) || [];
        else uids = pool.filter(c => fxCanCast(c, seat)).map(c => c.uid);
        for (const u of uids) { const c = cardByUid(u); const f = c && findCard(u); if (c && f && f.zone === 'exile') { c.faceDown = false; await fxCast(c, seat, { fromZone: 'exile', free: true }); } }
        return;
      }
      case 'castExiledNow': {
        // Chandra, Torch of Defiance: "you may cast that card" with no time given means now, as this resolves, paying its costs (CR 608.2g). A land can't be cast.
        const seat = ctx.controller; if (!isLocalSeat(seat)) return false;
        const c = (ctx.exiled || []).map(cardByUid).find(x => x && (findCard(x.uid) || {}).zone === 'exile' && !typesOf(x).isLand);
        if (!c) { log(`${escapeHtml(ctx.srcName)}: the exiled card can't be cast.`); return false; }
        if (!fxHuman(seat) && !fxCanCast(c, seat)) return false;
        c.faceDown = false;
        log(`${pname(seat)} cast ${nm(c)} from exile. Tap mana for its cost.`);
        if (await fxCast(c, seat, { fromZone: 'exile' }) === false) return false;
        return true;
      }
      case 'noMaxHandGame': {
        // Sea Gate Restoration: no maximum hand size for the rest of the game
        if (P(ctx.controller)) { P(ctx.controller).noMaxHand = true; log(`${pname(ctx.controller)} ${ctx.controller === 'me' ? 'have' : 'has'} no maximum hand size for the rest of the game.`); }
        return;
      }
      case 'drawHandPlus': {
        // Sea Gate Restoration: as many cards as are in your hand as it resolves, plus one
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        drawCard(seat, P(seat).zones.hand.length + (op.plus || 0), { noCheckpoint: true });
        return;
      }
      case 'braids': {
        // you may sacrifice; each opponent may sacrifice a permanent sharing a type, or loses 2 life and you draw
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const pool = P(seat).zones.battlefield.filter(c => { const t = typesOf(c); return t.isArtifact || t.isCreature || t.isEnchantment || t.isLand || t.isPlaneswalker; });
        if (!pool.length) return;
        let uid = null;
        if (fxHuman(seat)) { const got = await fxPick({ title: `${ctx.srcName}: you may sacrifice an artifact, creature, enchantment, land or planeswalker`, cards: pool.map(card => ({ card })), min: 0, max: 1, ok: 'Sacrifice', allowCancel: true }); uid = got && got[0] || null; }
        else { const tok = pool.filter(c => c.isToken).sort(fxWorst)[0]; uid = tok ? tok.uid : null; }
        if (!uid) return;
        const sc = cardByUid(uid); const tt = typesOf(sc);
        const types = FX_PERM_TYPES.filter(k => tt['is' + k[0].toUpperCase() + k.slice(1)]);
        moveCard(uid, (sc && sc.owner) || seat, 'graveyard', { silent: true }); fxSacrificed(seat, sc);
        log(`${pname(seat)} sacrificed ${nm(sc)} (${escapeHtml(ctx.srcName)}).`);
        for (const o of fxOppsOf(seat)) {
          if (!P(o) || P(o).eliminated) continue;
          if (!isLocalSeat(o)) { fxRemote({ kind: 'player', seat: o }, 'braids', { types, life: op.life }); continue; }
          if (await fxShareSacLocal(o, types, ctx.srcName)) continue;
          P(o).life -= op.life; log(`${pname(o)} didn't sacrifice, so ${o === 'me' ? 'you lose' : 'they lose'} ${op.life} life and ${pname(seat)} ${seat === 'me' ? 'draw' : 'draws'} a card.`); floatNumber(fxNodeOf({ kind: 'player', seat: o }), -op.life);
          drawCard(seat, 1, { noCheckpoint: true });
          runSBA();
        }
        return;
      }
      case 'punish': {
        // Torment of Hailfire: repeat X times; each opponent loses 3 life unless they sacrifice a nonland permanent or discard
        const times = op.times ? fxAmount(op.times, ctx) : 1;
        for (let i = 0; i < times; i++) {
          for (const o of fxPlayersOf(fxRef(op.who, ctx))) {
            if (P(o.seat) && P(o.seat).eliminated) continue;
            const how = { sacKind: op.sacKind === undefined ? 'nonland permanent' : op.sacKind, discard: op.discard === undefined ? true : !!op.discard };
            if (!isLocalSeat(o.seat)) { fxRemote(o, 'punish', { life: op.life, sk: how.sacKind || '', dc: how.discard ? 1 : 0 }); continue; }
            await fxPunishLocal(o.seat, op.life, ctx.srcName, how);
          }
        }
        return;
      }
      case 'discardOrLose':
        // Kroxa: each opponent discards a card; one who didn't discard a nonland card loses life
        for (const o of fxPlayersOf(fxRef(op.who, ctx))) {
          if (!isLocalSeat(o.seat)) { fxRemote(o, 'discardOrLose', { life: op.life }); continue; }
          await fxDiscardOrLoseLocal(o.seat, op.life, ctx.srcName);
        }
        return;
      case 'ifType': {
        // Cling to Dust: what the exiled card was decides which half happens
        const o = fxCardsOf(fxRef(op.to, ctx))[0];
        const c = o && ((ctx.lki[o.uid] && ctx.lki[o.uid].card) || cardByUid(o.uid));
        const where = o && findCard(o.uid);
        if (!c || !where || where.zone !== 'exile') return;
        const yes = fxMatches(c, op.type);
        for (const sub of (yes ? op.then : op.otherwise) || []) await fxRunOp(sub, ctx);
        return;
      }
      case 'ward': {
        // ward (CR 702.21): counter the spell or ability that targeted this unless its controller pays the cost
        const it = state.stack.find(x => x.id === op.item);
        if (!it) { log('The spell or ability that targeted it is already gone.'); return; }
        await fxWardPay(it, op.cost, ctx.srcName);
        return;
      }
      case 'discard':
        for (const o of fxPlayersOf(fxRef(op.who, ctx))) {
          const n = fxAmount(op.amt, ctx);
          if (!isLocalSeat(o.seat)) { fxRemote(o, 'discard', { n, random: op.random ? 1 : 0, kind: op.kind || '' }); continue; }
          const gotD = await fxDiscardLocal(o.seat, n, !!op.random, op.kind || null);
          ctx.discN = (ctx.discN || 0) + (gotD || 0); ctx.discNonland = (ctx.discNonland || 0) + fxLastDiscNonland;
          // "you may discard a card. if you do, ...": nothing discarded means it didn't happen (CR 608.2c)
          if (op.who && op.who.you && !gotD && n > 0) return false;
        }
        return;
      case 'discardUnless': {
        // Thirst for Knowledge: discard N cards unless you discard one card of the kind (the player picks, CR 608.2d)
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const n = fxAmount(op.amt, ctx); const hand = P(seat).zones.hand;
        const has = hand.some(c => fxMatches(c, op.kind));
        let one = false;
        if (has && hand.length > 1) {
          if (fxHuman(seat)) {
            const v = await ask({ title: `${ctx.srcName}: discard`, message: `Discard ${n} cards, or discard one ${op.kind} card instead.`, fields: [{ key: 'd', type: 'select', label: 'Discard', options: [{ label: `One ${op.kind} card`, value: '1' }, { label: `${n} cards`, value: '0' }], value: '1' }], ok: 'Discard' });
            one = !v || v.d === '1';
          } else one = true;
        } else one = has;
        if (one) await fxDiscardLocal(seat, 1, false, op.kind);
        else await fxDiscardLocal(seat, n, false, null);
        return;
      }
      case 'gyAllToBf': {
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const kind = op.kind === 'permanent' ? null : op.kind;
        const back = P(seat).zones.graveyard.filter(c => { const t = typesOf(c); return kind ? fxMatches(c, kind) : (t.isCreature || t.isArtifact || t.isEnchantment || t.isLand || t.isPlaneswalker || t.isBattle); });
        back.forEach(c => moveCard(c.uid, seat, 'battlefield', { silent: true, tapped: !!op.tapped }));
        log(`${pname(seat)} returned ${back.length} ${op.kind} card${back.length === 1 ? '' : 's'} from the graveyard to the battlefield${op.tapped ? ' tapped' : ''}.`);
        return;
      }
      case 'bolster': {
        // CR 701.39a: choose a creature you control with the least toughness among them, then put N +1/+1 counters on it
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const n = fxAmount(op.amt, ctx); if (n <= 0) return;
        const mine = P(seat).zones.battlefield.filter(c => typesOf(c).isCreature);
        if (!mine.length) { log(`${escapeHtml(ctx.srcName)}: bolster found no creature.`); return; }
        const tou = (c) => +((effectivePT(c) || { toughness: 0 }).toughness) || 0;
        const least = Math.min(...mine.map(tou));
        const pool = mine.filter(c => tou(c) === least);
        let uid = pool[0].uid;
        if (pool.length > 1 && fxHuman(seat)) { const got = await fxPick({ title: `${ctx.srcName}: bolster ${n}. Choose a creature with the least toughness`, cards: pool.map(card => ({ card })), min: 1, max: 1, ok: 'Bolster', allowCancel: false }); if (got && got[0]) uid = got[0]; }
        else if (pool.length > 1) uid = pool.slice().sort((a, b) => fxWorst(b, a))[0].uid;
        const f = findCard(uid); if (f && f.zone === 'battlefield') { fxCountersLocal(f.card, '+1/+1', n); log(`${escapeHtml(ctx.srcName)} bolstered ${nm(f.card)}.`); }
        fxDirty(); return;
      }
      case 'vanish': case 'fade': {
        // vanishing: remove a time counter; when the last is removed, sacrifice it (CR 702.63a). fading: remove a fade counter; if you can't, sacrifice it (CR 702.32a)
        const c = cardByUid(ctx.srcUid); const f = c && findCard(c.uid); if (!f || f.zone !== 'battlefield' || !isLocalSeat(f.seat)) return;
        const kind = op.op === 'vanish' ? 'time' : 'fade';
        const had = c.counters[kind] || 0;
        if (op.op === 'fade' && !had) { log(`${nm(c)} has no fade counter to remove, so it's sacrificed.`); await fxRunOp({ op: 'sacSelf' }, ctx); return; }
        if (had) { c.counters[kind] = had - 1; if (!c.counters[kind]) delete c.counters[kind]; log(`Removed a ${kind} counter from ${nm(c)} (${had - 1} left).`); }
        if (op.op === 'vanish' && had === 1) fxPushAbility(c, f.seat, { text: 'when the last time counter is removed from ~, sacrifice it', ops: [{ op: 'sacSelf' }] }, [], { kindLabel: 'trigger' });
        fxDirty(); return;
      }
      case 'renowned': { const c = cardByUid(ctx.srcUid); if (c && findCard(c.uid) && findCard(c.uid).zone === 'battlefield') { c.renowned = true; log(`${nm(c)} is renowned.`); } fxDirty(); return; }
      case 'explore': {
        // CR 701.44a: reveal the top card of your library. A land goes to your hand; otherwise put a +1/+1 counter on the creature, then you may put the card into your graveyard
        const who = fxCardsOf(fxRef(op.to, ctx))[0]; if (!who) return;
        const wf = findCard(who.uid);
        const seat = wf && wf.zone === 'battlefield' ? wf.seat : ctx.controller;
        if (!isLocalSeat(seat)) return;
        const lib = P(seat).zones.library;
        const wc = wf ? wf.card : cardByUid(who.uid);
        const nmW = wc ? nm(wc) : escapeHtml(ctx.srcName);
        if (!lib.length) { log(`${nmW} explored with an empty library.`); if (wf && wf.zone === 'battlefield') fxCountersLocal(wf.card, '+1/+1', 1); fxEvent('explored', { uid: who.uid, seat }); return; }
        const top = lib[0];
        log(`${nmW} explored and revealed ${nm(top)}.`);
        if (typesOf(top).isLand) { moveCard(top.uid, seat, 'hand', { silent: true }); log(`${nm(top)} went to ${pposs(seat, false)} hand.`); }
        else {
          const f2 = findCard(who.uid); if (f2 && f2.zone === 'battlefield' && isLocalSeat(f2.seat)) fxCountersLocal(f2.card, '+1/+1', 1);
          let toGy;
          if (fxHuman(seat)) { const got = await fxPick({ title: `${nmW} explored: put ${top.name} into your graveyard? Skip to leave it on top.`, cards: [{ card: top }], min: 0, max: 1, ok: 'Graveyard' }); toGy = !!(got && got.length); }
          else toGy = (top.cmc || 0) >= 5;
          if (toGy && findCard(top.uid) && findCard(top.uid).zone === 'library') { moveCard(top.uid, seat, 'graveyard', { silent: true }); pulsePile(seat, 'graveyard'); log(`${pname(seat)} put ${nm(top)} into their graveyard.`); }
          else log(`${nm(top)} stayed on top of the library.`);
        }
        fxEvent('explored', { uid: who.uid, seat });
        fxDirty(); return;
      }
      case 'connive': {
        // CR 701.50: draw a card, then discard a card; if a nonland card was discarded, put a +1/+1 counter on the conniving permanent
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        // "each creature that convoked it connives": each one connives in turn (CR 701.50)
        const whoAll = fxCardsOf(fxRef(op.to, ctx));
        const list = op.each ? whoAll : [whoAll[0]];
        for (const who of list) {
          if (op.each && !who) continue;
        // connive N (CR 701.50e): draw N, discard N, a +1/+1 counter for each nonland card discarded; connive 0 still "connives"
        const cn = op.amt ? Math.max(0, fxAmount(op.amt, ctx) || 0) : 1;
        if (cn) drawCard(seat, cn, { noCheckpoint: true });
        const hand = P(seat).zones.hand.slice(); if (!hand.length || !cn) { if (!cn) log(`${escapeHtml(ctx.srcName)} connived 0.`); continue; }
        const uids = await fxPlayerChooses(seat, hand, Math.min(cn, hand.length), `${ctx.srcName} connives: discard ${cn === 1 ? 'a card' : cn + ' cards'}`, (a, b) => (typesOf(b).isLand ? 1 : 0) - (typesOf(a).isLand ? 1 : 0) || (a.cmc || 0) - (b.cmc || 0));
        const dcs = (uids || []).map(u => cardByUid(u)).filter(Boolean); if (!dcs.length) continue;
        const nonland = dcs.filter(dc => !typesOf(dc).isLand).length;
        dcs.forEach(dc => moveCard(dc.uid, seat, 'graveyard', { silent: true })); fxDiscarded(seat, dcs.map(dc => dc.uid)); pulsePile(seat, 'graveyard');
        log(`${escapeHtml(ctx.srcName)} connived${cn > 1 ? ' ' + cn : ''}: ${pname(seat)} drew and discarded ${dcs.map(dc => nm(dc)).join(', ')}.`);
        if (nonland && who) { const f = findCard(who.uid); if (f && f.zone === 'battlefield' && isLocalSeat(f.seat)) fxCountersLocal(f.card, '+1/+1', nonland); }
        }
        return;
      }
      case 'sacAnyDraw': {
        // Sephiroth, One-Winged Angel: sacrifice any number of other creatures, then draw that many
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const pool = P(seat).zones.battlefield.filter(o => (!op.other || o.uid !== ctx.srcUid) && !fxNoSac(o) && fxMatches(o, op.kind || 'creature'));
        if (!pool.length) { log(`${pname(seat)} had nothing to sacrifice to ${escapeHtml(ctx.srcName)}.`); return; }
        let pick;
        if (fxHuman(seat)) pick = await fxPick({ title: `${ctx.srcName}: sacrifice any number of other ${op.kind || 'creature'}s, then draw that many cards`, cards: pool.map(card => ({ card })), min: 0, max: pool.length, ok: 'Sacrifice and draw' }) || [];
        else pick = pool.filter(o => o.isToken && ((effectivePT(o) || {}).power || 0) <= 1).map(o => o.uid);
        let k = 0;
        pick.forEach(u => { const o = cardByUid(u); const f = o && findCard(u); if (!o || !f || f.zone !== 'battlefield' || f.seat !== seat) return; moveCard(u, o.owner || seat, 'graveyard', { silent: true }); fxSacrificed(seat, o); log(`${pname(seat)} sacrificed ${nm(o)}.`); k++; });
        if (k) drawCard(seat, k, { noCheckpoint: true });
        runSBA();
        return;
      }
      case 'rummage': {
        // "discard up to two cards, then draw that many" (Fable of the Mirror-Breaker)
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const hand = P(seat).zones.hand.slice(); if (!hand.length) return;
        const max = Math.min(op.max || 0, hand.length);
        let uids;
        if (fxHuman(seat)) uids = await fxPick({ title: `${ctx.srcName}: discard up to ${max === 1 ? 'one card' : max + ' cards'}, then draw that many`, cards: hand.map(card => ({ card })), min: 0, max, ok: 'Discard and draw' }) || [];
        else { const lands = hand.filter(c => typesOf(c).isLand); uids = lands.slice(1).concat(hand.filter(c => !typesOf(c).isLand && (c.cmc || 0) >= 6)).slice(0, max).map(c => c.uid); }
        uids.forEach(u => { const c = cardByUid(u); moveCard(u, seat, 'graveyard', { silent: true }); if (c) log(`${pname(seat)} discarded ${nm(c)}.`); });
        if (uids.length) { fxDiscarded(seat, uids); drawCard(seat, uids.length, { noCheckpoint: true }); }
        else log(`${pname(seat)} discarded nothing.`);
        return;
      }
      case 'gyToBottom':
        for (const o of fxPlayersOf(fxRef(op.who, ctx))) {
          if (!isLocalSeat(o.seat)) { fxRemote(o, 'gyToBottom', {}); continue; }
          fxGyToBottomLocal(o.seat);
        }
        return;
      case 'basePTAll': {   // Mirror Entity (CR 613.4b): a base P/T set until end of turn, under counters and pumps
        const n = fxAmount(op.amt, ctx);
        P(ctx.controller).zones.battlefield.forEach(c => { if (typesOf(c).isCreature) c.eotFlags = Object.assign({}, c.eotFlags, { pt: [n, n] }); });
        log(`Creatures ${ctx.controller === 'me' ? 'you control' : pname(ctx.controller) + ' controls'} have base power and toughness ${n}/${n} until end of turn.`);
        fxDirty(); requestRender(); return;
      }
      case 'mill':
        for (const o of fxPlayersOf(fxRef(op.who, ctx))) {
          const n = fxAmount(op.amt, ctx);
          if (!isLocalSeat(o.seat)) { fxRemote(o, 'mill', { n }); continue; }
          const got = fxMillLocal(o.seat, n);
          if (o.seat === ctx.controller) ctx.milled = (ctx.milled || []).concat(got);
        }
        return;
      case 'scry': case 'surveil': await fxScry(ctx.controller, fxAmount(op.amt, ctx), op.op); return;
      case 'gainLife': case 'loseLife':
        for (const o of fxPlayersOf(fxRef(op.who, ctx))) {
          let n = op.amt && op.amt.halfLife ? Math.ceil(Math.max(0, P(o.seat).life) / 2) : fxAmount(op.amt, ctx);
          if (!n) continue;
          changeLife(o.seat, op.op === 'gainLife' ? n : -n, { noCheckpoint: true, repl: true });
          if (op.op === 'loseLife') ctx.lifeLost = (ctx.lifeLost || 0) + n;
        }
        return;
      case 'sacrifice': {
        let got = 0;
        for (const o of fxPlayersOf(fxRef(op.who, ctx))) {
          const n = fxAmount(op.amt, ctx);
          if (!isLocalSeat(o.seat)) { fxRemote(o, 'sacrifice', { n, kind: op.kind || 'permanent', orDiscard: op.orDiscard ? 1 : 0, gm: op.greatestMv ? 1 : 0 }); continue; }
          const sacOut = { power: 0 };
          got += (await fxSacrificeLocal(o.seat, n, op.kind || 'permanent', op.orDiscard, { exclude: op.other ? ctx.srcUid : null, out: sacOut, greatestMv: !!op.greatestMv })) || 0;
          if (o.seat === ctx.controller) ctx.sacPower = (ctx.sacPower || 0) + sacOut.power;
        }
        // "sacrifice a creature. if you do, ...": nothing sacrificed means it didn't happen (CR 608.2c)
        if (op.who && op.who.you && !got) return false;
        // exploit: "when ~ exploits a creature" (CR 702.110b)
        if (op.exploit && got) fxEvent('exploits', { uid: ctx.srcUid, seat: ctx.controller });
        return;
      }
      case 'sacAll': {
        // "each player sacrifices all colored permanents they control" (All Is Dust): indestructible doesn't help (CR 701.21a)
        for (const pl of fxPlayersOf(fxRef(op.who, ctx))) {
          if (!isLocalSeat(pl.seat)) { fxRemote(pl, 'sacAll', { kind: op.kind || 'permanent', colored: op.colored ? 1 : 0 }); continue; }
          fxSacAllLocal(pl.seat, op.kind || 'permanent', !!op.colored);
        }
        return;
      }
      case 'keepN': {
        for (const pl of fxPlayersOf(fxRef(op.who, ctx))) {
          if (!isLocalSeat(pl.seat)) { fxRemote(pl, 'keepN', { by: ctx.srcName || '', n: op.n, upTo: op.upTo ? 1 : 0 }); continue; }
          await fxKeepNLocal(pl.seat, op.n, ctx.srcName || 'It', !!op.upTo);
        }
        return;
      }
      case 'keepEachType': {
        for (const pl of fxPlayersOf(fxRef(op.who, ctx))) {
          const kopt = op.types ? { only: !!op.only, counter: op.counter || '', vow: !!op.vow } : null;
          if (!isLocalSeat(pl.seat)) { fxRemote(pl, 'keepEachType', Object.assign({ by: ctx.srcName || '' }, op.types ? { ty: op.types, kopt } : {})); continue; }
          await fxKeepEachTypeLocal(pl.seat, op.types || FX_PERM_TYPES, ctx.srcName || 'It', kopt ? Object.assign({ caster: ctx.controller }, kopt) : null);
        }
        return;
      }
      case 'twister': {
        // Timetwister, Midnight Clock: hand and graveyard shuffled into the library, then draw
        for (const pl of fxPlayersOf(fxRef(op.who, ctx))) {
          if (!isLocalSeat(pl.seat)) { fxRemote(pl, 'twister', { n: op.n }); continue; }
          fxTwisterLocal(pl.seat, op.n);
        }
        return;
      }
      case 'shuffleGraveIn': {
        for (const pl of fxPlayersOf(fxRef(op.who, ctx))) {
          if (!isLocalSeat(pl.seat)) { fxRemote(pl, 'shuffleGraveIn', {}); continue; }
          fxShuffleGraveLocal(pl.seat);
        }
        return;
      }
      case 'sacSelf': { const f = findCard(ctx.srcUid); if (op.unlessEscaped && f && f.card.escaped) { log(`${nm(f.card)} escaped, so it stays.`); return; } if (f && f.zone === 'battlefield' && isLocalSeat(f.seat) && !fxNoSac(f.card)) { moveCard(ctx.srcUid, f.card.owner || f.seat, 'graveyard'); fxSacrificed(f.seat, f.card); } return; }
      case 'tokens': {
        const n = fxAmount(op.amt, ctx);
        if (n <= 0) return;
        const def = op.named ? FX_NAMED_TOKEN(op.named) : Object.assign({}, op.def);
        // Kher Keep: "a token named Kobolds of ~" takes the source's name
        if (def.nameSelf) { const sc = cardByUid(ctx.srcUid) || (ctx.lki && ctx.lki[ctx.srcUid] && ctx.lki[ctx.srcUid].card); def.name = String(def.name).replace(/~/g, String((sc && faceOf(sc).name) || ctx.srcName || 'it').split(',')[0]); delete def.nameSelf; }
        if (op.ptX) { const v = Math.max(0, fxAmount(op.ptX, ctx)); def.power = v; def.toughness = v; }
        const seats = op.who ? fxPlayersOf(fxRef(op.who, ctx)).map(o => o.seat) : [ctx.controller];
        const made = [];
        if (op.attacking && !op.who) {
          // tokens put onto the battlefield attacking (CR 508.4): never declared, so no attack triggers
          const seat = ctx.controller; if (!isLocalSeat(seat)) return;
          const inCombat = seat === 'me' && ['declareAttackers', 'declareBlockers'].includes(state.phase) && state.attackers.size > 0;
          const opps = fxOppsOf(seat).filter(s => P(s) && !P(s).eliminated);
          const defs = op.perOpp ? opps : [state.attackers.get(ctx.srcUid) || [...state.attackers.values()][0] || opps[0]];
          for (const d of defs) {
            const got = fxMakeTokens(def, n, seat, { tapped: true, noCheckpoint: true });
            (Array.isArray(got) ? got : []).forEach(c => { if (!c) return; made.push(c.uid); if (inCombat && d) state.attackers.set(c.uid, d); });
          }
          if (inCombat) log(`${made.length === 1 ? 'The token enters' : 'The tokens enter'} tapped and attacking.`);
          ctx.created = made;
          return;
        }
        for (const seat of seats) {
          if (!isLocalSeat(seat)) { fxRemote({ kind: 'player', seat }, 'tokens', { n, tapped: op.tapped ? 1 : 0, named: op.named || '', def: op.named ? null : { name: def.name, typeLine: def.typeLine, power: def.power, toughness: def.toughness, colors: def.colors, oracle: def.oracle } }); continue; }
          const got = fxMakeTokens(def, n, seat, { tapped: !!op.tapped, noCheckpoint: true });
          (Array.isArray(got) ? got : []).forEach(c => c && made.push(c.uid));
          if (seat !== ctx.controller) log(`${pname(seat)} created ${n === 1 ? (/^[aeiou]/i.test(String(def.name)) ? 'an' : 'a') : n} ${escapeHtml(def.name)} token${n === 1 ? '' : 's'}.`);
        }
        if (!op.who) ctx.created = made;
        return;
      }
      case 'soulbond': {
        // CR 702.95a: "you may pair this creature with another unpaired creature you control"
        const sf = findCard(ctx.srcUid); if (!sf || sf.zone !== 'battlefield' || !isLocalSeat(sf.seat) || fxPartner(sf.card)) return;
        let mate = null;
        if (op.with === 'ev') {
          const ef = ctx.evUid && findCard(ctx.evUid); if (!ef || ef.zone !== 'battlefield' || ef.seat !== sf.seat || fxPartner(ef.card)) return;
          if (fxHuman(sf.seat) && !(await confirmDialog(nm(sf.card).replace(/<[^>]*>/g, ''), `Pair ${sf.card.name} with ${ef.card.name}?`, 'Pair'))) return;
          mate = ef.card;
        } else {
          const cands = fxSoulbondMates(sf.card, sf.seat); if (!cands.length) return;
          if (!fxHuman(sf.seat)) mate = cands.slice().sort((x, y) => ((effectivePT(y) || {}).power || 0) - ((effectivePT(x) || {}).power || 0))[0];
          else { const got = await fxPick({ title: `${sf.card.name}: pair it with another creature you control?`, cards: cands.map(c => ({ card: c })), min: 0, max: 1, ok: 'Pair' }); if (!got || !got.length) return; mate = cands.find(c => c.uid === got[0]); }
        }
        if (!mate) return;
        sf.card.pairedWith = mate.uid; mate.pairedWith = sf.card.uid;
        fxDirty(); log(`${nm(sf.card)} is paired with ${nm(mate)}.`); requestRender();
        return;
      }
      case 'roll': {
        // CR 706.2: a fair roll on the controller's table, shown in the log
        const sides = [4, 6, 8, 10, 12, 20].includes(op.sides) ? op.sides : 20;
        ctx.roll = 1 + Math.floor(Math.random() * sides);
        log(`${pname(ctx.controller)} rolled a d${sides}: ${ctx.roll}.`);
        return;
      }
      case 'extraLand': {
        // an additional land drop this turn (CR 305.2)
        const p = P(ctx.controller); if (!p || !isLocalSeat(ctx.controller)) return;
        p.landsThisTurn = (p.landsThisTurn || 0) - (op.n || 1);
        log(`${pname(ctx.controller)} may play ${op.n > 1 ? op.n : 'an'} additional land${op.n > 1 ? 's' : ''} this turn.`);
        return;
      }
      case 'typeBidding': {
        // Patriarch's Bidding: each player chooses a creature type; each returns every creature card of any chosen type from their graveyard
        const seats = state.seats.filter(s => P(s) && !P(s).eliminated);
        const subsOf = (c) => { const x = fxCreatureSubs(c); return x === '*' ? [] : [...x]; };
        const counts = {};
        seats.forEach(s => P(s).zones.graveyard.filter(c => typesOf(c).isCreature).forEach(c => subsOf(c).forEach(t => { counts[t] = (counts[t] || 0) + 1; })));
        const options = Object.keys(counts).sort((a, b) => counts[b] - counts[a] || a.localeCompare(b)).slice(0, 60);
        const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
        const chosen = {};
        for (const s of seats) {
          const v = await fxDecide(s, { kind: 'pickType', src: ctx.srcName, options },
            () => { const own = {}; P(s).zones.graveyard.filter(c => typesOf(c).isCreature).forEach(c => subsOf(c).forEach(t => { own[t] = (own[t] || 0) + 1; })); const best = Object.keys(own).sort((a, b) => own[b] - own[a])[0]; return best || options[0] || 'human'; },
            () => ask({ title: `${ctx.srcName}: choose a creature type`, message: `${escapeHtml(pname(s))}, every player returns all creature cards of each chosen type from their graveyard to the battlefield.`, fields: [{ key: 't', type: options.length ? 'select' : 'text', label: 'Creature type', options: options.map(t => ({ label: `${cap(t)} (${counts[t]} in graveyards)`, value: t })), value: options[0] || '' }] }).then(v => v ? v.t : null));
          chosen[s] = String(v || '').toLowerCase().trim();
        }
        const types = [...new Set(Object.values(chosen).filter(Boolean))];
        log(`${ctx.srcName}: ${seats.map(s => `${pname(s)} chose ${chosen[s] ? cap(chosen[s]) : 'no type'}`).join(', ')}.`);
        for (const s of seats) {
          if (!isLocalSeat(s)) { fxRemote({ kind: 'player', seat: s }, 'typeBidding', { types }); continue; }
          const back = P(s).zones.graveyard.filter(c => { if (!typesOf(c).isCreature) return false; const x = fxCreatureSubs(c); return x === '*' ? types.length > 0 : types.some(t => x.has(t)); });
          back.forEach(c => moveCard(c.uid, s, 'battlefield', { silent: true }));
          log(`${pname(s)} returned ${back.length} creature card${back.length === 1 ? '' : 's'} to the battlefield${back.length ? ': ' + back.map(nm).join(', ') : ''}.`);
        }
        return;
      }
      case 'secretWheel': {
        // Wheel of Misfortune: every player picks a number in secret, then all are revealed together
        const seats = state.seats.filter(s => P(s) && !P(s).eliminated);
        const text = `Choose a number, 0 or greater. The highest number deals that much damage to each player who chose it. Everyone who didn't choose the lowest number discards their hand and draws seven.`;
        const picks = {};
        for (const s of seats) {
          const v = await fxDecide(s, { kind: 'number', src: ctx.srcName, text },
            () => { const pl = P(s); const hand = pl.zones.hand.length; return hand >= 4 || pl.life <= 5 ? 0 : Math.min(3, Math.max(0, pl.life - 6)); },
            () => ask({ title: `${ctx.srcName}: choose a number`, message: `${escapeHtml(pname(s))}, ${text} Nobody sees your number until everyone has chosen.`, fields: [{ key: 'n', type: 'number', label: 'Your number', value: 0, min: 0, max: 999 }] }).then(v => v ? v.n : 0));
          picks[s] = Math.max(0, Math.floor(+v || 0));
        }
        const vals = seats.map(s => picks[s]), hi = Math.max(...vals), lo = Math.min(...vals);
        log(`${ctx.srcName}: ${seats.map(s => `${pname(s)} chose ${picks[s]}`).join(', ')}.`);
        if (hi > 0) for (const s of seats) if (picks[s] === hi) fxDamage({ kind: 'player', seat: s }, hi, ctx, null);
        const wheelers = seats.filter(s => picks[s] !== lo);
        if (wheelers.length) await fxRunOp0({ op: 'wheel', n: op.n || 7, seatsOnly: wheelers }, ctx);
        else log(`${ctx.srcName}: everyone chose the lowest number, so nobody discards.`);
        return;
      }
      case 'wheel': {
        // each player discards their hand, then draws (Windfall: the greatest number discarded)
        const seats = state.seats.filter(s => P(s) && !P(s).eliminated && (!op.seatsOnly || op.seatsOnly.includes(s)));
        const sizes = seats.map(s => isLocalSeat(s) ? P(s).zones.hand.length : (P(s).handCount != null ? P(s).handCount : P(s).zones.hand.length));
        const n = op.n === 'greatest' ? Math.max(0, ...sizes) : op.n;
        for (const s of seats) {
          if (!isLocalSeat(s)) { fxRemote({ kind: 'player', seat: s }, 'wheel', op.n === 'same' ? { same: 1, delta: op.delta || 0 } : { n }); continue; }
          const hand = P(s).zones.hand.slice();
          hand.forEach(c => moveCard(c.uid, s, 'graveyard', { silent: true }));
          if (hand.length) log(`${pname(s)} discarded ${s === 'me' ? 'your' : 'their'} hand (${hand.length}).`);
          // Dark Deal: each player draws as many as they discarded, minus one
          const dn = op.n === 'same' ? Math.max(0, hand.length + (op.delta || 0)) : n;
          if (dn) drawCard(s, dn, { noCheckpoint: true });
        }
        return;
      }
      case 'livingDeath': {
        const live = state.seats.filter(x => P(x) && !P(x).eliminated);
        live.filter(x => !isLocalSeat(x)).forEach(x => fxRemote({ kind: 'player', seat: x }, 'livingDeath', {}));
        fxLivingDeathLocal(live.filter(x => isLocalSeat(x)));
        return;
      }
      case 'unattach': {
        fxCardsOf(fxRef(op.to, ctx)).forEach(o => { const f = findCard(o.uid); if (!f || f.zone !== 'battlefield' || !isLocalSeat(f.seat) || !f.card.attachedTo) return; f.card.attachedTo = null; log(`${nm(f.card)} was unattached.`); });
        fxDirty(); return;
      }
      case 'attach': {
        const a = fxCardsOf(fxRef(op.src, ctx))[0], b = fxCardsOf(fxRef(op.to, ctx))[0];
        if (!a || !b) return;
        const fa = findCard(a.uid), fb = findCard(b.uid);
        if (!fa || !fb || fa.zone !== 'battlefield' || fb.zone !== 'battlefield' || !isLocalSeat(fa.seat)) return;
        fa.card.attachedTo = b.uid;
        fxDirty();
        log(`${nm(fa.card)} was attached to ${nm(fb.card)}.`);
        return;
      }
      case 'tokenChoice': {
        const names = op.names || [];
        let pick = names[0];
        if (fxHuman(ctx.controller) && names.length > 1) { const r = await ask({ title: `${escapeHtml(ctx.srcName)}: choose a token`, fields: [{ key: 'v', type: 'select', label: 'Token', options: names, value: names[0] }] }); if (r && names.includes(r.v)) pick = r.v; }
        else if (names.includes('Treasure')) pick = 'Treasure';
        const got = fxMakeTokens(FX_NAMED_TOKEN(pick), 1, ctx.controller, { noCheckpoint: true });
        ctx.created = (Array.isArray(got) ? got : []).map(c => c.uid);
        return;
      }
      case 'exileGy':
        for (const o of fxPlayersOf(fxRef(op.who, ctx))) {
          if (!isLocalSeat(o.seat)) { fxRemote(o, 'exileGy', {}); continue; }
          const gy = P(o.seat).zones.graveyard.slice();
          gy.forEach(c => moveCard(c.uid, o.seat, 'exile', { silent: true }));
          log(`${pname(o.seat)} exiled ${gy.length} card${gy.length === 1 ? '' : 's'} from their graveyard.`);
        }
        return;
      case 'untapChoose': {
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const n = fxAmount(op.amt, ctx);
        const pool = P(seat).zones.battlefield.filter(c => c.tapped && (op.kind === 'permanent' || typesOf(c)['is' + op.kind[0].toUpperCase() + op.kind.slice(1)]));
        let uids = pool.slice(0, n).map(c => c.uid);
        if (fxHuman(seat) && pool.length > n) uids = (await fxPick({ title: `Untap up to ${n} ${op.kind}${n === 1 ? '' : 's'}`, cards: pool.map(card => ({ card })), min: 0, max: n, ok: 'Untap', allowCancel: false })) || [];
        uids.forEach(u => { const c = cardByUid(u); if (c) setTapped(c, false, true); });
        if (uids.length) log(`${pname(seat)} untapped ${uids.length} ${op.kind}${uids.length === 1 ? '' : 's'}.`);
        return;
      }
      case 'untapFound':
        if (!fxCond(op.cond, ctx)) return;
        (ctx.found || []).forEach(u => { const c = cardByUid(u); const f = findCard(u); if (c && f && f.zone === 'battlefield' && isLocalSeat(f.seat)) { setTapped(c, false, true); log(`${nm(c)} untapped.`); } });
        return;
      case 'if':
        if (!fxCond(op.cond, ctx)) { if (op.orElse) for (const o of op.orElse) await fxRunOp(o, ctx); return; }
        { let asked = null;
          for (const o of op.ops) {
            if (o.optional && !['unlessPay', 'ifDo', 'playExiled', 'castExiledFree'].includes(o.op) && fxHuman(ctx.controller)) { if (asked == null) asked = await confirmDialog(`${ctx.srcName}`, `Do you want to ${String(fxDescribeOp(o)).replace(/~/g, ctx.srcName)}?`, 'Yes'); if (!asked) continue; }
            await fxRunOp(o, ctx);
          } }
        return;
      case 'ifDo': {
        let yes = true;
        if (op.mandatory) yes = true;
        else if (fxHuman(ctx.controller)) yes = await confirmDialog(ctx.srcName, `Do you want to ${String(op.ask || 'do this').replace(/~/g, ctx.srcName)}?`, 'Yes');
        else if (op.ops.some(o => o.op === 'payMana')) yes = fxCanPayAI(ctx.controller, op.ops.filter(o => o.op === 'payMana').reduce((s, o) => s + (o.n || 0), 0));
        if (yes) {
          let paid = true; for (const o of op.ops) { if (await fxRunOp(o, ctx) === false) { paid = false; break; } }
          // "you may X. if you don't, Y": choosing to but being unable to means you didn't (CR 608.2c)
          if (!paid && op.orElse && (op.optional || op.mandatory)) { for (const o of op.orElse) await fxRunOp(o, ctx); return; }
          if (paid && op.then) for (const o of op.then) await fxRunOp(o, ctx);
          // "when you do": a reflexive trigger goes on the stack now and chooses its own targets (CR 603.12)
          if (paid && op.reflex) {
            const src = cardByUid(ctx.srcUid) || { uid: ctx.srcUid, name: ctx.srcName, colors: '' };
            const tg = await fxChooseTargets(op.reflex, src, ctx.controller, ctx.x || 0);
            if (tg === null && (op.reflex.targets || []).length && !op.reflex.targets.every(t => t.upTo)) advise(`${escapeHtml(ctx.srcName)}'s reflexive trigger had no legal target.`, 'log', '603.3d');
            else fxPushAbility(src, ctx.controller, Object.assign({}, op.reflex, { text: 'When you do, ' + op.reflex.text }), tg || [], { kindLabel: 'trigger', evUid: ctx.evUid || null, x: ctx.x || 0 });
          }
        }
        else if (op.orElse) for (const o of op.orElse) await fxRunOp(o, ctx);
        return;
      }
      case 'notCreature': case 'exileOnLeave':
        fxCardsOf(fxRef(op.to, ctx)).forEach(o => {
          const f = findCard(o.uid); if (!f || f.zone !== 'battlefield' || !isLocalSeat(f.seat)) return;
          f.card[op.op] = true;
          if (op.op === 'notCreature') { f.card.sick = false; state.attackers.delete(f.card.uid); state.blocks.delete(f.card.uid); log(`${nm(f.card)} is an enchantment now, not a creature.`); }
        });
        fxDirty(); return;
      case 'chooseType': {
        const seat = ctx.controller;
        const mine = P(seat).zones.battlefield.filter(c => typesOf(c).isCreature);
        const tally = {};
        mine.forEach(c => { const tl = String(faceOf(c).typeLine || c.typeLine || ''); const sub = tl.split(/\s+[—-]\s+/)[1]; if (sub) sub.split(/\s+/).forEach(w => { if (w) tally[w] = (tally[w] || 0) + 1; }); });
        const best = Object.keys(tally).sort((a, b) => tally[b] - tally[a])[0] || 'Human';
        if (fxHuman(seat)) { const r = await ask({ title: `${ctx.srcName}: choose a creature type`, fields: [{ key: 'v', type: 'text', label: 'Creature type', value: best }] }); ctx.chosenType = (r && String(r.v || '').trim()) || best; }
        else ctx.chosenType = best;
        log(`${pname(seat)} chose ${escapeHtml(ctx.chosenType)} for ${escapeHtml(ctx.srcName)}.`);
        return;
      }
      case 'takeEvCounters': {
        if (op.to) {
          // Resourceful Defense: onto the target, as a put (replacement effects apply, CR 122.6)
          if (!ctx.evCounters) return;
          const tf = fxCardsOf(fxRef(op.to, ctx)).map(o => findCard(o.uid)).find(g => g && g.zone === 'battlefield');
          if (!tf) return;
          tf.card.counters = tf.card.counters || {};
          Object.entries(ctx.evCounters).forEach(([k, v]) => { if (v > 0) { if (isLocalSeat(tf.seat)) fxCountersLocal(tf.card, k, v); else fxRemote({ kind: 'card', uid: tf.card.uid }, 'counters', { kind: k, n: v }); } });
          fxDirty(); requestRender();
          return;
        }
        // The Ozolith: the counters the creature had as it left go on this
        const src = cardByUid(ctx.srcUid), f = findCard(ctx.srcUid); if (!src || !f || f.zone !== 'battlefield' || !ctx.evCounters) return;
        src.counters = src.counters || {};
        const got = [];
        Object.entries(ctx.evCounters).forEach(([k, v]) => { if (v > 0) { src.counters[k] = (src.counters[k] || 0) + v; got.push(`${v} ${k}`); } });
        if (got.length) log(`${escapeHtml(ctx.srcName)} gets ${got.join(', ')} counter${got.length > 1 || !/^1 /.test(got[0]) ? 's' : ''}.`);
        fxDirty(); requestRender();
        return;
      }
      case 'goad': {
        // CR 701.15: goaded until the goader's next turn
        let objs = [];
        if (op.to) objs = fxCardsOf(fxRef(op.to, ctx));
        else if (op.each) {
          const seats = op.each.opp ? Object.keys(state.players).filter(s => s !== ctx.controller && !P(s).eliminated) : fxPlayersOf(fxRef(op.each.who, ctx)).map(o => o.seat);
          seats.forEach(s => P(s) && P(s).zones.battlefield.forEach(c => { if (typesOf(c).isCreature) objs.push({ kind: 'card', uid: c.uid, seat: s }); }));
        }
        objs.forEach(o => {
          const f = findCard(o.uid); if (!f || f.zone !== 'battlefield') return;
          if (!isLocalSeat(f.seat)) { fxRemote(o, 'goad', {}); return; }
          fxGoadLocal(f.card, ctx.controller);
        });
        return;
      }
      case 'coinFlip': {
        // a fair flip (CR 705); everyone at the table sees the result
        ctx.flipWon = Math.random() < 0.5;
        const res = ctx.flipWon ? 'won' : 'lost';
        log(`${ctx.controller === 'me' ? 'You' : pname(ctx.controller)} flipped a coin for ${escapeHtml(ctx.srcName || 'an effect')} and ${res}.`);
        if (state.mode === 'mp' && ctx.controller === 'me') mpSend('roll', { sides: 2, result: ctx.flipWon ? 'win' : 'loss' });
        playAudioSound('dice'); return;
      }
      case 'monstrosity': {
        // if it isn't monstrous, put N +1/+1 counters on it and it becomes monstrous (CR 701.37a)
        const src = ctx.srcUid ? cardByUid(ctx.srcUid) : null; const f = src ? findCard(src.uid) : null;
        if (!src || !f || f.zone !== 'battlefield') return;
        if (src.monstrous) { log(`${nm(src)} is already monstrous.`); return; }
        const n = fxAmount(op.amt, ctx);
        src.monstrous = true;
        if (n) fxCountersLocal(src, '+1/+1', n);
        log(`${nm(src)} became monstrous.`);
        fxEvent('monstrous', { uid: src.uid, seat: f.seat }); requestRender(); return;
      }
      case 'prevShield': {
        const n = fxAmount(op.amt, ctx); if (!n) return;
        const objs = op.to && op.to.you ? [{ kind: 'player', seat: ctx.controller }] : fxRef(op.to, ctx);
        objs.forEach(o => {
          const local = o.kind === 'player' ? isLocalSeat(o.seat) : (() => { const f = findCard(o.uid); return f && isLocalSeat(f.seat); })();
          const holder = o.kind === 'player' ? P(o.seat) : cardByUid(o.uid);
          if (!holder) return;
          if (local) fxAddShield(holder, n); else fxRemote(o, 'shield', { n });
          log(`The next ${n} damage to ${o.kind === 'player' ? pname(o.seat) : nm(holder)} this turn will be prevented.`);
        });
        return;
      }
      case 'classLevel': {
        const src = cardByUid(ctx.srcUid); const loc = src && findCard(src.uid);
        if (!src || !loc || loc.zone !== 'battlefield') return;
        if ((src.classLevel || 1) >= op.n) return;
        src.classLevel = op.n; fxDirty(); requestRender();
        log(`${nm(src)} is now level ${op.n}.`);
        fxEvent('classLevel', { uid: src.uid, seat: loc.seat, n: op.n });
        return;
      }
      case 'becomeCopy': {
        // Thespian's Stage: it becomes a copy of the target, except it keeps this ability (CR 707.9b)
        const src = cardByUid(ctx.srcUid); const o = fxCardsOf(fxRef(op.to, ctx))[0]; const pick = o && cardByUid(o.uid);
        if (!src || !pick || !isLocalSeat(ctx.controller)) return;
        const was = src.name, keepLine = op.keepAbility ? String((src._orig ? src._orig.oracle : src.oracle) || '').split('\n').find(l => /becomes a copy of/i.test(l)) : null;
        const origName = src._orig ? src._orig.name : src.name;
        const keys = ['name', 'sid', 'img', 'imgBack', 'typeLine', 'oracle', 'manaCost', 'cmc', 'power', 'toughness', 'loyalty', 'colors', 'faces', 'flipped'];
        if (!src._orig) { const orig = {}; keys.forEach(k => { orig[k] = src[k]; }); src._orig = orig; }
        const f = faceOf(pick);
        src.name = f.name || pick.name; src.sid = pick.sid; src.img = f.img || pick.img; src.imgBack = null;
        src.typeLine = f.typeLine || pick.typeLine || ''; src.manaCost = f.manaCost || pick.manaCost || ''; src.cmc = pick.cmc || 0;
        src.power = f.power != null ? f.power : pick.power; src.toughness = f.toughness != null ? f.toughness : pick.toughness; src.loyalty = f.loyalty != null ? f.loyalty : pick.loyalty;
        src.colors = pick.colors || ''; src.faces = null; src.flipped = false;
        let orc = f.oracle != null ? f.oracle : (pick.oracle || '');
        if (keepLine) orc = (orc ? orc + '\n' : '') + keepLine.split(origName).join(src.name);
        src.oracle = orc; src.oracleText = orc; src.oracle_text = orc;
        if (op.eot) src._cloneEOT = true;   // Shifting Woodland: it's itself again in the cleanup step (CR 514.2)
        fxDirty(); requestRender();
        log(`${escapeHtml(was)} became a copy of ${nm(pick)}${keepLine ? ' and kept its copy ability' : ''}.`);
        return;
      }
      case 'moveCounter': {
        // Nesting Grounds: one counter of the player's choice moves from the first target to the second
        const fromO = fxCardsOf(fxRef(op.from, ctx))[0], toO = fxCardsOf(fxRef(op.to, ctx))[0];
        const ff = fromO && findCard(fromO.uid), tf = toO && findCard(toO.uid);
        if (!ff || !tf || ff.zone !== 'battlefield' || tf.zone !== 'battlefield' || !isLocalSeat(ff.seat)) return;
        const kinds = Object.keys(ff.card.counters || {}).filter(k => ff.card.counters[k] > 0 && (!op.kind || k === op.kind));
        if (!kinds.length) { if (!op.may) log(`${nm(ff.card)} has no counter to move.`); return; }
        // graft: "you may move a +1/+1 counter"; the computer keeps its counters
        if (op.may) { if (!fxHuman(ctx.controller)) return; if (!(await confirmDialog(ctx.srcName, `Move a ${kinds[0]} counter from ${ff.card.name} onto ${tf.card.name}?`, 'Move'))) return; }
        let kind = kinds[0];
        if (kinds.length > 1 && fxHuman(ctx.controller)) { const r = await ask({ title: `${escapeHtml(ctx.srcName)}: which counter moves?`, fields: [{ key: 'v', type: 'select', label: 'Counter', options: kinds, value: kinds[0] }] }); if (r && kinds.includes(r.v)) kind = r.v; }
        ff.card.counters[kind]--; if (!ff.card.counters[kind]) delete ff.card.counters[kind];
        if (isLocalSeat(tf.seat)) fxCountersLocal(tf.card, kind, 1); else fxRemote(toO, 'counters', { kind, n: 1 });
        log(`${escapeHtml(ctx.srcName)} moved a ${escapeHtml(kind)} counter from ${nm(ff.card)} to ${nm(tf.card)}.`);
        fxDirty(); requestRender();
        return;
      }
      case 'moveCounters': {
        // Resourceful Defense: any number of each kind of counter from the first target onto the second (CR 122.5)
        const a = fxCardsOf(fxRef(op.from, ctx)).map(o => findCard(o.uid)).find(g => g && g.zone === 'battlefield');
        const b = fxCardsOf(fxRef(op.to, ctx)).map(o => findCard(o.uid)).find(g => g && g.zone === 'battlefield');
        if (!a || !b || a.card.uid === b.card.uid || !isLocalSeat(a.seat)) return;
        const kinds = Object.entries(a.card.counters || {}).filter(([, v]) => v > 0);
        for (const [k, have] of kinds) {
          const n0 = fxHuman(ctx.controller) ? await askNumber(`Move how many ${k} counters from ${a.card.name} onto ${b.card.name}?`, have, 'Counters', 0, have) : have;
          const n = Math.max(0, Math.min(have, parseInt(n0, 10) || 0));
          if (!n) continue;
          a.card.counters[k] = have - n; if (!a.card.counters[k]) delete a.card.counters[k];
          if (isLocalSeat(b.seat)) fxCountersLocal(b.card, k, n); else fxRemote({ kind: 'card', uid: b.card.uid }, 'counters', { kind: k, n });
          log(`${pname(ctx.controller)} moved ${n} ${k} counter${n === 1 ? '' : 's'} from ${nm(a.card)} onto ${nm(b.card)}.`);
        }
        fxDirty(); requestRender(); runSBA();
        return;
      }
      case 'moveAllCounters': {
        // The Ozolith: every counter on it moves onto the target creature
        const src = cardByUid(ctx.srcUid); if (!src || !src.counters) return;
        const to = fxCardsOf(fxRef(op.to, ctx)).map(o => findCard(o.uid)).find(g => g && g.zone === 'battlefield');
        if (!to) return;
        const moved = [];
        Object.entries(src.counters).forEach(([k, v]) => { if (v > 0) { to.card.counters = to.card.counters || {}; to.card.counters[k] = (to.card.counters[k] || 0) + v; moved.push(`${v} ${k}`); } });
        src.counters = {};
        if (moved.length) log(`${escapeHtml(ctx.srcName)} moves ${moved.join(', ')} onto ${nm(to.card)}.`);
        fxDirty(); requestRender();
        return;
      }
      case 'nameDig': {
        // Demonic Consultation (CR 201.3): name a card, exile six, then reveal until that name comes up
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const lib = P(seat).zones.library;
        let want = '';
        if (fxHuman(seat)) { const r = await ask({ title: `${ctx.srcName}: choose a card name`, fields: [{ key: 'v', type: 'text', label: 'Card name', value: '' }] }); want = r && String(r.v || '').trim(); }
        else want = (lib[op.skip] || lib[0] || {}).name || '';
        const norm = (x) => String(x || '').toLowerCase().split(' // ')[0].trim();
        const w = norm(want);
        log(`${pname(seat)} named ${escapeHtml(want || 'nothing')} for ${escapeHtml(ctx.srcName)}.`);
        for (let i = 0; i < op.skip && lib.length; i++) moveCard(lib[0].uid, seat, 'exile', { silent: true });
        let found = null, gone = op.skip;
        while (lib.length) { const top = lib[0]; if (w && norm(top.name) === w) { found = top; break; } moveCard(top.uid, seat, 'exile', { silent: true }); gone++; }
        if (found) { moveCard(found.uid, seat, 'hand', { silent: true }); log(`${escapeHtml(ctx.srcName)}: ${pname(seat)} found ${escapeHtml(found.name)} and exiled ${gone} other cards.`); }
        else log(`${escapeHtml(ctx.srcName)}: no card with that name, so ${pname(seat)} exiled ${gone} cards, the rest of the library.`);
        requestRender();
        return;
      }
      case 'grantTrig':
        // "until end of turn, it gains \"whenever this creature ...\"" (CR 611.2a)
        fxCardsOf(fxRef(op.to, ctx)).forEach(o => {
          const x = cardByUid(o.uid); const f = findCard(o.uid); if (!x || !f || f.zone !== 'battlefield' || !isLocalSeat(f.seat)) return;
          const cur = x.eotTrigs && x.eotTrigs.turn === state.turn ? x.eotTrigs.list : [];
          x.eotTrigs = { turn: state.turn, list: cur.concat([op.trig]) };
          log(`${nm(x)} gained an ability until end of turn.`);
        });
        return;
      case 'tapGroupX': {
        // Myr Battlesphere: "you may tap X untapped Myr you control"; X is the number you tap
        const seat = ctx.controller; ctx.x = 0; if (!isLocalSeat(seat)) return;
        const re = new RegExp('\\b' + op.sub + 's?\\b', 'i');
        const pool = P(seat).zones.battlefield.filter(x => !x.tapped && x.uid !== ctx.srcUid && re.test(String(x.typeLine || '')));
        if (!pool.length) { log(`${escapeHtml(ctx.srcName)}: ${pname(seat)} has no untapped ${escapeHtml(op.sub)} to tap.`); return; }
        let uids;
        if (fxHuman(seat)) uids = await fxPick({ title: `${ctx.srcName}: tap any number of untapped ${op.sub}`, sub: 'It gets +1/+0 and deals 1 damage for each one you tap.', cards: pool.map(card => ({ card })), min: 0, max: pool.length, ok: 'Tap them' });
        else uids = pool.map(x => x.uid);
        (uids || []).forEach(u => { const x = cardByUid(u); if (x) setTapped(x, true); });
        ctx.x = (uids || []).length;
        if (ctx.x) log(`${pname(seat)} tapped ${ctx.x} ${escapeHtml(op.sub)} for ${escapeHtml(ctx.srcName)}.`);
        requestRender();
        return;
      }
      case 'digSplit': {
        // Expressive Iteration: look at the top N; each destination in turn takes one of the cards still left
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const lib = P(seat).zones.library;
        let left = lib.slice(0, op.n).map(c => c.uid);
        const said = { hand: 'into your hand', bottom: 'on the bottom of your library', exile: 'into exile' };
        ctx.exiled = [];
        for (const d of op.dests) {
          if (!left.length) break;
          let uid = left[0];
          if (left.length > 1 && fxHuman(seat)) { const got = await fxPick({ title: `${ctx.srcName}: choose the card to put ${said[d]}`, cards: left.map(u => ({ card: cardByUid(u) })).filter(o => o.card), min: 1, max: 1, ok: 'Choose' }); if (got && got[0]) uid = got[0]; }
          left = left.filter(u => u !== uid);
          const c = cardByUid(uid); if (!c) continue;
          if (d === 'hand') { moveCard(uid, seat, 'hand', { silent: true }); log(`${pname(seat)} put a card into ${seat === 'me' ? 'your' : 'their'} hand with ${escapeHtml(ctx.srcName)}.`); }
          else if (d === 'bottom') { moveCard(uid, seat, 'library', { silent: true, toBottom: true }); log(`${pname(seat)} put a card on the bottom of ${seat === 'me' ? 'your' : 'their'} library.`); }
          else { moveCard(uid, seat, 'exile', { silent: true }); ctx.exiled.push(uid); log(`${pname(seat)} exiled ${nm(c)} with ${escapeHtml(ctx.srcName)}.`); }
        }
        requestRender();
        return;
      }
      case 'pactDig': {
        // Tainted Pact: exile one at a time; keep one unless its name repeats, stop at the first repeat
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const lib = P(seat).zones.library, seen = new Set();
        while (lib.length) {
          const top = lib[0], key = String(top.name || '').toLowerCase();
          moveCard(top.uid, seat, 'exile', { silent: true });
          if (seen.has(key)) { log(`${escapeHtml(ctx.srcName)}: ${escapeHtml(top.name)} was exiled a second time, so it stops.`); break; }
          seen.add(key);
          const take = fxHuman(seat) ? await confirmDialog(ctx.srcName, `Put ${top.name} into your hand? (${seen.size} exiled so far)`, 'Take it') : true;
          if (take) { const g = findCard(top.uid); if (g) moveCard(top.uid, seat, 'hand', { silent: true }); log(`${escapeHtml(ctx.srcName)}: ${pname(seat)} put ${escapeHtml(top.name)} into their hand after exiling ${seen.size - 1} cards.`); break; }
        }
        requestRender();
        return;
      }
      case 'selfToLibrary': {
        // "put ~ into its owner's library seventh from the top": the spell leaves the stack instead of going to the graveyard
        const f = findCard(ctx.srcUid); if (!f || f.zone !== 'stack') return;
        const ow = f.card.owner || ctx.controller;
        const n = op.index || 0;
        moveCard(f.card.uid, ow, 'library', { silent: true, index: Math.min(n, P(ow).zones.library.length) });
        log(`${escapeHtml(ctx.srcName)} was put into ${ow === 'me' ? 'your' : pname(ow) + "'s"} library ${['', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh'][n] || (n + 1) + 'th'} from the top.`);
        return;
      }
      case 'shuffleSelfIn': {
        const f = findCard(ctx.srcUid); if (!f || f.zone !== (op.from || 'stack')) return;
        const ow = f.card.owner || ctx.controller;
        moveCard(f.card.uid, ow, 'library', { silent: true }); shuffleLibrary(ow, true);
        log(`${escapeHtml(ctx.srcName)} was shuffled into ${ow === 'me' ? 'your' : pname(ow) + "'s"} library.`);
        return;
      }
      case 'energy': {
        const seat = ctx.controller, n = fxPlayerCounterAmount(op.amt != null ? fxAmount(op.amt, ctx) : op.n, ctx.controller, ctx.controller);
        if (!n || !isLocalSeat(seat)) return;
        const kind = op.kind === 'experience' ? 'experience' : 'energy';
        P(seat).counters[kind] = (P(seat).counters[kind] || 0) + n;
        log(kind === 'energy' ? `${pname(seat)} got ${n} energy (${P(seat).counters.energy} in all).` : `${pname(seat)} got ${n} experience counter${n === 1 ? '' : 's'} (${P(seat).counters[kind]} in all).`); requestRender(); return;
      }
      case 'ifMV': {
        // Meren: compare the target card's mana value (CR 202.3) with a number, then do one half
        const o = fxCardsOf(fxRef(op.to, ctx))[0];
        const c = o && cardByUid(o.uid);
        if (!c) return;
        const lim = op.le && op.le.pCounter ? ((P(ctx.controller).counters || {})[op.le.pCounter] || 0) : fxAmount(op.le, ctx);
        const mv = c.cmc != null ? (c.cmc || 0) : fxManaCount(faceOf(c).manaCost || c.manaCost || '');
        log(`${nm(c)} has mana value ${mv}; the limit is ${lim}.`);
        for (const sub of (mv <= lim ? op.then : op.otherwise) || []) await fxRunOp(sub, ctx);
        return;
      }
      case 'payEnergyAny': {
        const seat = ctx.controller, have = P(seat).counters.energy || 0;
        let n = 0;
        if (have && fxHuman(seat)) n = Math.max(0, Math.min(have, (await askNumber(`${ctx.srcName || 'Pay energy'}: how much energy? (you have ${have})`, have)) || 0));
        else if (have) n = have;
        ctx.paid = n;
        if (n) { P(seat).counters.energy = have - n; if (!P(seat).counters.energy) delete P(seat).counters.energy; log(`${pname(seat)} paid ${n} energy.`); }
        requestRender(); return;
      }
      case 'payEnergy': {
        const seat = ctx.controller, have = P(seat).counters.energy || 0;
        if (have < op.n) { if (fxHuman(seat)) advise(`You need ${op.n} energy, and you have ${have}.`, 'warning', '107.14'); return false; }
        P(seat).counters.energy = have - op.n; if (!P(seat).counters.energy) delete P(seat).counters.energy;
        log(`${pname(seat)} paid ${op.n} energy.`); requestRender(); return;
      }
      case 'payLife': {
        // you can pay life only if your life total is at least that much (CR 119.4)
        const seat = ctx.controller, n = fxAmount(op.amt, ctx);
        if (P(seat).life < n) { if (fxHuman(seat)) advise(`You can't pay ${n} life with ${P(seat).life}.`, 'warning', '119.4'); return false; }
        if (n) changeLife(seat, -n, { noCheckpoint: true });
        return;
      }
      // Role tokens (CR 111.10s): an Aura token attached to the creature; the same player's older Role on it goes to the graveyard (CR 303.7, 704.5y)
      case 'role': {
        const def = FX_ROLE(op.kind);
        for (const r of fxCardsOf(fxRef(op.to, ctx))) {
          const f = findCard(r.uid);
          const o = f && f.card;
          if (!f || f.zone !== 'battlefield' || !typesOf(o).isCreature) continue;
          if (!isLocalSeat(ctx.controller)) continue;
          const made = fxMakeTokens(def, 1, ctx.controller) || [];
          if (!made.length) continue;
          made.forEach(t => { t.attachedTo = o.uid; t.row = 'back'; });
          const keep = made[made.length - 1].uid;
          const roles = P(ctx.controller).zones.battlefield.filter(x => x.attachedTo === o.uid && x.uid !== keep && /\bRole\b/.test(String(x.typeLine || '')));
          roles.forEach(x => { moveCard(x.uid, x.owner || ctx.controller, 'graveyard', { silent: true }); log(`${nm(x)} was put into the graveyard: a creature can have only one Role from each player.`); });
          log(`${escapeHtml(ctx.srcName)}: ${nm(o)} got a ${escapeHtml(def.name)}.`);
        }
        fxDirty(); requestRender(); return;
      }
      // Well of Lost Dreams: "you may pay {X}, where X is up to the life you gained. if you do, draw X cards"
      case 'payXAny': {
        // Electro: "you may pay {X}" (any X); the reflexive trigger that follows uses it
        const seat = ctx.controller;
        if (fxHuman(seat)) { const n = await askNumber(`${ctx.srcName}: pay {X}. Choose X`, 1, 'X', 0, 99); if (n === null) return false; ctx.x = n; log(`${pname(seat)} paid {${n}} for ${escapeHtml(ctx.srcName)}. Tap that much mana.`); }
        else if (isLocalSeat(seat)) { const lands = P(seat).zones.battlefield.filter(c => !c.tapped && typesOf(c).isLand); if (!lands.length) return false; ctx.x = lands.length; lands.forEach(c => { c.tapped = true; }); log(`${pname(seat)} paid {${ctx.x}} for ${escapeHtml(ctx.srcName)}.`); }
        else return false;
        return;
      }
      case 'payXUpTo': {
        const max = Math.max(0, fxAmount(op.max, ctx) || 0); if (!max) return;
        const seat = ctx.controller; let x = 0;
        if (fxHuman(seat)) {
          const r = await ask({ title: `${escapeHtml(ctx.srcName)}: pay {X}?`, message: `X can be up to ${max}. Pick 0 to pay nothing.`, fields: [{ key: 'x', type: 'select', label: 'X', value: String(max), options: Array.from({ length: max + 1 }, (_, i) => ({ label: String(i), value: String(i) })) }], ok: 'Pay' });
          x = r ? Math.min(max, Math.max(0, parseInt(r.x, 10) || 0)) : 0;
          if (x) log(`${pname(seat)} paid {${x}} for ${escapeHtml(ctx.srcName)}. Tap that much mana.`);
        } else if (isLocalSeat(seat)) {
          const lands = P(seat).zones.battlefield.filter(c => !c.tapped && typesOf(c).isLand);
          x = Math.min(max, lands.length);
          lands.slice(0, x).forEach(c => { c.tapped = true; });
          if (x) log(`${pname(seat)} paid {${x}} for ${escapeHtml(ctx.srcName)}.`);
        }
        if (!x) { log(`${pname(seat)} didn't pay for ${escapeHtml(ctx.srcName)}.`); return; }
        const sub = Object.assign({}, ctx, { x });
        for (const o of op.ops || []) await fxRunOp(o, sub);
        return;
      }
      case 'payMana': {
        const seat = ctx.controller;
        if (fxHuman(seat)) { log(`${pname(seat)} paid ${op.cost || '{' + op.n + '}'}. Tap that much mana.`); return; }
        if (!fxCanPayAI(seat, op.n)) return false;
        P(seat).zones.battlefield.filter(c => !c.tapped && typesOf(c).isLand).slice(0, op.n).forEach(c => { c.tapped = true; });
        log(`${pname(seat)} paid {${op.n}}.`);
        return;
      }
      case 'unlessPay': {
        const n = fxAmount(op.mana, ctx) || 0;
        const payers = fxPlayersOf(fxRef(op.payer, ctx));
        const runIt = async () => {
          if (op.optional && fxHuman(ctx.controller)) { const ok = await confirmDialog(ctx.srcName, `${pname(payers[0] ? payers[0].seat : ctx.controller)} didn't pay {${n}}. Do you want to go ahead?`, 'Yes'); if (!ok) return; }
          for (const o of op.ops) await fxRunOp(o, ctx);
          requestRender();
        };
        const payer = payers[0];
        if (!payer || n <= 0) { await runIt(); return; }
        if (!isLocalSeat(payer.seat)) {
          const id = 'u' + (state.nextUid++);
          state.fxUnless = state.fxUnless || {};
          state.fxUnless[id] = { ops: op.ops, optional: !!op.optional, ctx: Object.assign({}, ctx), seat: payer.seat, n };
          fxRemote(payer, 'unlessPay', { n, id, by: ctx.srcName });
          advise(`Waiting for ${pname(payer.seat)} to pay {${n}} for ${escapeHtml(ctx.srcName)}.`, 'info');
          return;
        }
        let pays;
        if (fxIsAI(payer.seat) || !fxHuman(payer.seat)) pays = fxCanPayAI(payer.seat, n);
        else pays = await confirmDialog(ctx.srcName, `Pay {${n}} so ${escapeHtml(ctx.srcName)} doesn't take effect?`, `Pay {${n}}`);
        if (pays) { if (fxIsAI(payer.seat)) P(payer.seat).zones.battlefield.filter(c => !c.tapped && typesOf(c).isLand).slice(0, n).forEach(c => { c.tapped = true; }); log(`${pname(payer.seat)} paid {${n}} for ${escapeHtml(ctx.srcName)}.`); return; }
        log(`${pname(payer.seat)} didn't pay {${n}} for ${escapeHtml(ctx.srcName)}.`);
        await runIt();
        return;
      }
      case 'delayed':
        state.fxDelayed = state.fxDelayed || [];
        state.fxDelayed.push({ when: op.when, text: op.text || null, ops: op.ops, controller: ctx.controller, srcUid: ctx.srcUid, srcName: ctx.srcName, targets: ctx.targets, x: ctx.x, created: (ctx.created || []).slice(), found: (ctx.found || []).slice(), exiled: (ctx.exiled || []).slice(), turn: state.turn, phase: state.phase });
        if (op.when === 'extraEnd') state.fxDelayed[state.fxDelayed.length - 1].extraId = ctx.extraId || null;
        if (op.when === 'combatDamageBy') { const pl = fxPlayersOf(fxRef(op.watch, ctx))[0]; state.fxDelayed[state.fxDelayed.length - 1].watchSeat = pl ? pl.seat : null; }
        if (op.when === 'dies' || op.when === 'combatDamage' || op.when === 'ltb') { const w = fxCardsOf(fxRef(op.watch, ctx))[0]; state.fxDelayed[state.fxDelayed.length - 1].watchUid = w ? w.uid : null; }
        log(`${escapeHtml(ctx.srcName)}: a delayed effect waits for ${{ nextUpkeep: 'the next upkeep', nextEnd: 'the next end step', yourUpkeep: 'your next upkeep', yourEnd: 'your next end step', extraEnd: "the end step of that extra turn", dies: 'that creature to die this turn', anyCreatureDies: 'a creature to die this turn', ltb: 'that token to leave the battlefield', combatDamage: 'that creature to deal combat damage to a player this turn', endCombat: 'end of combat' }[op.when] || 'later'}.`);
        return;
      case 'attachedCopyOr': {
        // Springheart Nantuko: pay to copy the creature it's attached to; if no token was made that way, the fallback token instead
        const me0 = ctx.controller, src = cardByUid(ctx.srcUid);
        const hostF = src && src.attachedTo && findCard(src.attachedTo);
        let made = false;
        if (hostF && hostF.zone === 'battlefield' && hostF.seat === me0 && typesOf(hostF.card).isCreature) {
          const yes = fxHuman(me0) ? await confirmDialog(ctx.srcName, `Pay ${escapeHtml(op.cost.toUpperCase())} to create a token that's a copy of ${nm(hostF.card)}?`, `Pay ${op.cost.toUpperCase()}`) : fxCanPayAI(me0, fxManaCount(op.cost.toUpperCase()));
          if (yes) { const n0 = P(me0).zones.battlefield.length; await fxRunOp0({ op: 'copyToken', to: { attached: true } }, ctx); made = P(me0).zones.battlefield.length > n0; }
        }
        if (!made) for (const o of op.orElse || []) await fxRunOp0(o, ctx);
        return;
      }
      case 'chainCopy': {
        // Chain of Vapor: the bounced permanent's controller may sacrifice a land to copy this spell with a new target
        const s0 = ctx.chainSeat; if (!s0 || !P(s0) || P(s0).eliminated) return;
        if (!state.stack.some(x => x.card.uid === ctx.srcUid)) return;
        if (!P(s0).zones.battlefield.some(c => typesOf(c).isLand)) return;
        if (!isLocalSeat(s0)) { advise(`${escapeHtml(ctx.srcName)}: ${pname(s0)} may sacrifice a land to copy it. They do that by hand.`, 'info'); return; }
        const yes = fxHuman(s0) ? await confirmDialog(ctx.srcName, `Sacrifice a land to copy ${escapeHtml(ctx.srcName)} and choose a new target for the copy?`, 'Sacrifice and copy') : false;
        if (!yes) return;
        const got = await fxSacrificeLocal(s0, 1, 'land');
        if (!got) return;
        await fxCopySpell({ uid: ctx.srcUid }, Object.assign({}, ctx, { controller: s0, newTargetsOp: true }));
        return;
      }
      case 'temptSearch': {
        // Tempt with Discovery: you search; each opponent may; you search once more for each one who did; all who searched shuffle
        const me0 = ctx.controller, base = { op: 'search', amt: { n: 1 }, dest: 'battlefield', tapped: false, filter: op.filter };
        await fxRunOp0(base, ctx);
        let took = 0;
        for (const s of fxOppsOf(me0)) {
          if (!P(s) || P(s).eliminated) continue;
          const text = `Search your library for a ${op.filter} card and put it onto the battlefield? If you do, ${pname(me0) === 'You' ? 'the caster' : pname(me0)} searches for another one.`;
          const yes = await fxDecide(s, { kind: 'yesno', src: ctx.srcName, text: plainText(text), yes: 'Search' }, () => P(s).zones.library.some(x => fxMatches(x, op.filter)), () => confirmDialog(ctx.srcName, `${pname(s)}: ${escapeHtml(text)}`, 'Search'));
          log(`${pname(s)} ${yes ? 'took' : 'declined'} the offer.`);
          if (!yes) continue;
          took++;
          if (isLocalSeat(s)) await fxSearchLocal(s, { filter: op.filter }, 'battlefield', false, 1, true);
          else fxRemote({ kind: 'player', seat: s }, 'search', { filter: op.filter, dest: 'battlefield', n: 1 });
        }
        for (let i = 0; i < took; i++) if (isLocalSeat(me0)) await fxSearchLocal(me0, { filter: op.filter }, 'battlefield', false, 1, true);
        return;
      }
      case 'eachGyReanimate': {
        // Breach the Multiverse: one creature or planeswalker card from each player's graveyard, all under your control
        const me0 = ctx.controller, picked = [];
        for (const sid of state.seats.filter(x => P(x) && !P(x).eliminated)) {
          const pool = P(sid).zones.graveyard.filter(x => fxMatches(x, op.kind));
          if (!pool.length) continue;
          let pick;
          if (fxHuman(me0)) { const got = await fxPick({ title: `${ctx.srcName}: choose a ${op.kind} card in ${sid === 'me' ? 'your' : pname(sid) + "'s"} graveyard`, cards: pool.map(card => ({ card })), min: 1, max: 1, ok: 'Choose', allowCancel: false }); pick = got && got[0]; }
          else pick = pool.slice().sort((a, b) => (b.cmc || 0) - (a.cmc || 0))[0];
          if (pick) picked.push({ uid: pick.uid || pick, seat: sid });
        }
        // they enter at the same time (CR 101.4); a card in another table's graveyard is moved by hand
        for (const pk of picked) {
          const f = findCard(pk.uid); if (!f || f.zone !== 'graveyard') continue;
          if (!isLocalSeat(f.seat)) { toast(`Put ${nm(f.card)} onto the battlefield under your control by hand: it's in another player's graveyard.`, 'info'); continue; }
          moveCard(pk.uid, me0, 'battlefield', {});
        }
        return;
      }
      case 'oppMayTap': {
        // Charismatic Conqueror: the entering permanent's controller may tap it; if they don't, the rest happens
        const t = fxCardsOf(fxRef(op.to, ctx))[0]; const f = t && findCard(t.uid);
        if (!f || f.zone !== 'battlefield') { for (const o of op.else || []) await fxRunOp0(o, ctx); return; }
        if (f.card.tapped) return;
        const who = f.seat, text = `Tap ${f.card.name}? If you don't, ${ctx.srcName}'s controller gets the effect.`;
        const yes = await fxDecide(who, { kind: 'yesno', src: ctx.srcName, text: plainText(text), yes: 'Tap it' }, () => !typesOf(f.card).isCreature, () => confirmDialog(ctx.srcName, `${pname(who)}: ${escapeHtml(text)}`, 'Tap it'));
        log(`${pname(who)} chose ${yes ? `to tap ${nm(f.card)}` : `not to tap ${nm(f.card)}`}.`);
        if (yes) { if (isLocalSeat(who)) fxTapLocal(f.card, 'tap'); else fxRemote(t, 'tap', {}); return; }
        for (const o of op.else || []) await fxRunOp0(o, ctx);
        return;
      }
      case 'oppMayDraw': {
        // Combustible Gearhulk: the opponent chooses; a "no" mills the caster and burns the opponent for the total mana value
        const o = fxPlayersOf(fxRef(op.who, ctx))[0]; if (!o || !P(o.seat)) return;
        const me0 = ctx.controller, opSeat = o.seat;
        const millN = op.millAmt ? fxAmount(op.millAmt, ctx) : op.millBurn;
        const cardsW = op.n === 1 ? 'a card' : `${op.n} cards`;
        const text = `Let ${pname(me0)} draw ${cardsW}? If you don't, they mill ${millN} and ${op.loseLife ? 'you lose life' : `${ctx.srcName} deals damage to you`} equal to the total mana value of those cards.`;
        const yes = await fxDecide(opSeat, { kind: 'yesno', src: ctx.srcName, text: plainText(text), yes: `Let them draw ${op.n}` },
          () => (P(opSeat).life || 0) <= 12,
          () => confirmDialog(ctx.srcName, `${pname(opSeat)}: ${text}`, `Let them draw ${op.n}`));
        log(`${pname(opSeat)} chose to ${yes ? `let ${pname(me0)} draw ${cardsW}` : (op.loseLife ? 'have them mill' : 'take the damage')}.`);
        if (yes) { await fxRunOp0({ op: 'draw', who: { you: true }, amt: { n: op.n } }, ctx); return; }
        if (!isLocalSeat(me0)) return;
        const milled = fxMillLocal(me0, millN);
        const total = milled.reduce((t, u) => { const c = cardByUid(u); return t + (c ? (c.cmc || 0) : 0); }, 0);
        if (total > 0) await fxRunOp0(op.loseLife ? { op: 'loseLife', who: op.who, amt: { n: total } } : { op: 'damage', to: op.who, amt: { n: total } }, ctx);
        else log(`${ctx.srcName}: the milled cards had a total mana value of 0, so ${op.loseLife ? 'no life was lost' : 'it dealt no damage'}.`);
        return;
      }
      case 'dig': await fxDigLocal(op, ctx); return;
      case 'cascade': await fxCascade(op, ctx); return;
      case 'revealUntil': await fxRevealUntil(op, ctx); return;
      case 'rebound': {
        const f = findCard(op.uid);
        if (!f || f.zone !== 'exile' || !isLocalSeat(f.seat)) return;
        const c = f.card, seat = ctx.controller;
        const go = !fxHuman(seat) ? fxCanCast(c, seat) : await confirmDialog(`Rebound: ${escapeHtml(c.name)}`, `Cast ${escapeHtml(c.name)} from exile without paying its mana cost? If you don't, it stays in exile.`, 'Cast it free');
        if (go && await fxCast(c, seat, { fromZone: 'exile', free: true })) log(`${pname(seat)} cast ${nm(c)} from exile with rebound.`);
        return;
      }
      case 'copySpell':
        ctx.newTargetsOp = !!op.newTargets;
        try { for (const o of fxCardsOf(fxRef(op.to, ctx))) await fxCopySpell(o, ctx); } finally { ctx.newTargetsOp = false; }
        return;
      case 'storm':
        for (let i = 0; i < (op.n || 0); i++) {
          if (!state.stack.some(s => s.card.uid === op.uid)) return;
          await fxCopySpell({ uid: op.uid }, ctx);
          const it = ctx.copied;
          if (it && it.fx && it.fx.eff && (it.fx.eff.targets || []).length && fxHuman(ctx.controller) && i === 0 && op.n > 0) {
            if (await confirmDialog('Storm copies', `Choose new targets for the ${op.n} cop${op.n === 1 ? 'y' : 'ies'}?`, 'Choose targets')) ctx._stormRetarget = true;
          }
          if (ctx._stormRetarget && it && it.fx && it.fx.eff && (it.fx.eff.targets || []).length) {
            const tg = await fxChooseTargets(it.fx.eff, it.card, ctx.controller, it.fx.x || 0);
            if (tg) { fxClearArrows(it.card.uid); it.fx.targets = tg; fxArrows(it); }
          }
        }
        requestRender();
        return;
      case 'stormEv': {
        // Thousand-Year Storm: copy the spell that triggered it, once for each instant and sorcery cast before it this turn (CR 707.10)
        const n = fxAmount(op.amt, ctx); if (!n || !ctx.evUid) return;
        log(`${escapeHtml(ctx.srcName)}: copy it ${n} time${n === 1 ? '' : 's'}.`);
        return fxRunOp0({ op: 'storm', uid: ctx.evUid, n }, ctx);
      }
      case 'copyRetarget': {
        const it = ctx.copied;
        if (!it || !it.fx || !it.fx.eff || !(it.fx.eff.targets || []).length || !fxHuman(ctx.controller)) return;
        const tg = await fxChooseTargets(it.fx.eff, it.card, ctx.controller, it.fx.x || 0);
        if (tg) { fxClearArrows(it.card.uid); it.fx.targets = tg; fxArrows(it); log(`The copy of ${nm(it.card)} now targets ${tg.flat().map(fxDescribe).join(', ') || 'nothing'}.`); requestRender(); }
        return;
      }
      case 'enlist': {
        // tap a nonattacking creature you control that could attack (no summoning sickness, or haste); this one gets its power until end of turn
        const me = findCard(ctx.srcUid); if (!me || me.zone !== 'battlefield' || !isLocalSeat(me.seat)) break;
        const pool = P(me.seat).zones.battlefield.filter(o => o.uid !== ctx.srcUid && !o.tapped && !o.faceDown && typesOf(o).isCreature && !fxIsAttacking(o, me.seat) && !(o.sick && !typesOf(o).hasHaste));
        if (!pool.length) break;
        let pick = null;
        if (fxHuman(me.seat)) { const got = await fxPick({ title: `${ctx.srcName}: enlist?`, sub: 'You may tap a creature that isn\'t attacking. This creature gets its power until end of turn.', cards: pool.map(card => ({ card })), min: 0, max: 1, ok: 'Enlist', allowCancel: true }); pick = got && got[0]; }
        else { const best = pool.slice().sort((a, b) => ((effectivePT(b) || {}).power || 0) - ((effectivePT(a) || {}).power || 0))[0]; if (((effectivePT(best) || {}).power || 0) >= 2 && !typesOf(best).hasDefender) pick = best.uid; }
        const e = pick && cardByUid(pick); if (!e) break;
        e.tapped = true;
        const pw = Math.max(0, (effectivePT(e) || {}).power || 0);
        if (pw) await fxRunOp0({ op: 'pump', to: { self: true }, p: pw, t: 0, kws: [] }, ctx);
        log(`${escapeHtml(ctx.srcName)} enlisted ${nm(e)} and gets +${pw}/+0 until end of turn.`);
        requestRender();
        break;
      }
      case 'learn': {
        // no sideboard at this table: offer "discard a card, then draw a card", and leave a Lesson from outside the game to the player
        const seat = ctx.controller; if (!isLocalSeat(seat)) break;
        const hand = P(seat).zones.hand;
        if (!fxHuman(seat)) break;
        const opts = [{ label: 'Discard a card, then draw a card', value: 'rummage' }, { label: 'Put a Lesson from outside the game into my hand (I will do it by hand)', value: 'lesson' }, { label: 'Do nothing', value: 'none' }].filter(o => o.value !== 'rummage' || hand.length);
        const v = await ask({ title: `${ctx.srcName}: learn`, message: 'You may reveal a Lesson card you own from outside the game and put it into your hand, or discard a card to draw a card.', fields: [{ key: 'v', type: 'select', label: 'Learn', options: opts, value: opts[0].value }], ok: 'OK' });
        if (!v || v.v === 'none') break;
        if (v.v === 'lesson') { advise(`${escapeHtml(ctx.srcName)}: put the Lesson card into your hand from outside the game.`, 'info', '701.48'); break; }
        const got = await fxPick({ title: `${ctx.srcName}: discard a card`, cards: hand.map(card => ({ card })), min: 1, max: 1, ok: 'Discard', allowCancel: false });
        const d = got && got[0] && cardByUid(got[0]); if (!d) break;
        moveCard(d.uid, seat, 'graveyard'); log(`${pname(seat)} discarded ${nm(d)} to learn.`);
        fxEvent('discard', { seat, uid: d.uid });
        drawCard(seat, 1, { noCheckpoint: true });
        break;
      }
      case 'populate': {
        // choose a creature token you control and create a copy of it; with none, nothing happens (CR 701.36a-b)
        const pool = P(ctx.controller).zones.battlefield.filter(o => o.isToken && typesOf(o).isCreature && !o.faceDown);
        if (!pool.length) { log(`${escapeHtml(ctx.srcName)}: you control no creature token to populate.`); break; }
        let pick = pool[0].uid;
        if (pool.length > 1) {
          if (fxHuman(ctx.controller)) { const got = await fxPick({ title: `${ctx.srcName}: populate`, sub: 'Choose a creature token you control to copy.', cards: pool.map(card => ({ card })), min: 1, max: 1, ok: 'Copy it', allowCancel: false }); if (got && got[0]) pick = got[0]; }
          else pick = pool.slice().sort((a, b) => ((effectivePT(b) || {}).power || 0) - ((effectivePT(a) || {}).power || 0))[0].uid;
        }
        const saved = ctx.found; ctx.found = [pick];
        await fxRunOp0({ op: 'copyToken', to: { found: true }, amt: { n: 1 } }, ctx);
        ctx.found = saved;
        break;
      }
      case 'copyToken': {
        const made = [];
        fxCardsOf(fxRef(op.to, ctx)).forEach(o => {
          const src = cardByUid(o.uid) || (ctx.lki[o.uid] && ctx.lki[o.uid].card);
          if (!src) return;
          const f = faceOf(src);
          let tl = 'Token ' + String(f.typeLine || src.typeLine || '').replace(/^Token\s+/i, '');
          if (op.notLegendary) tl = tl.replace(/\bLegendary\s+/i, '');
          if (op.legendary && !/\blegendary\b/i.test(tl)) tl = tl.replace(/^Token\s+/i, 'Token Legendary ');   // Adagia: "except it's legendary" (CR 707.9b)
          const def = { name: f.name || src.name, sid: src.sid, img: src.flipped ? null : src.img, faces: src.faces, typeLine: tl, oracle: f.oracle, power: f.power, toughness: f.toughness, loyalty: f.loyalty, colors: src.colors, manaCost: f.manaCost || src.manaCost, cmc: src.cmc };
          // "except it has flying": the copy has that keyword for as long as it exists (CR 707.9b), so it goes into its rules text
          if (op.addKws && op.addKws.length) {
            const kl = op.addKws.map(k => k[0].toUpperCase() + k.slice(1)).join(', ');
            const addTo = o => (o ? kl + '\n' + o : kl);
            def.oracle = addTo(def.oracle);
            if (Array.isArray(def.faces)) def.faces = def.faces.map(fc => Object.assign({}, fc, { oracle: addTo(fc.oracle), typeLine: op.notLegendary ? String(fc.typeLine || '').replace(/\bLegendary\s+/i, '') : fc.typeLine }));
          }
          made.push(...createToken(def, Math.max(1, fxAmount(op.amt, ctx) || 1) * fxTokenMult(ctx.controller), { seat: ctx.controller, noCheckpoint: true }));
        });
        if (op.setPT) made.forEach(c => { c.power = String(op.setPT.p); c.toughness = String(op.setPT.t); });   // offspring: a 1/1 copy (CR 702.175a)
        if (op.haste) made.forEach(c => fxPumpLocal(c, 0, 0, ['haste']));
        if (op.tapped) made.forEach(c => { c.tapped = true; });
        if (op.mustAttackEOT) made.forEach(c => { c.eotFlags = Object.assign({}, c.eotFlags, { mustAttack: true }); });   // encore: it attacks this turn if able
        ctx.created = (ctx.created || []).concat(made.map(c => c.uid));
        return;
      }
      case 'myriad': {
        // CR 702.116a: for each opponent other than the defending player, you may create a token copy tapped and attacking
        // that player (or a planeswalker they control); exile the tokens at end of combat
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const src = cardByUid(ctx.srcUid) || (ctx.lki && ctx.lki[ctx.srcUid] && ctx.lki[ctx.srcUid].card);
        if (!src) return;
        const dv = state.attackers.get(ctx.srcUid);
        const defSeat = dv && P(dv) ? dv : (dv && findCard(dv) ? findCard(dv).seat : null);
        const opps = fxOppsOf(seat).filter(s2 => s2 !== defSeat);
        if (!opps.length) { log(`${escapeHtml(ctx.srcName || 'Myriad')}: there's no other opponent to attack.`); return; }
        const made = [];
        for (const d of opps) {
          if (fxHuman(seat) && !(await confirmDialog(`Myriad: ${escapeHtml(ctx.srcName || src.name)}`, `Create a token copy tapped and attacking ${escapeHtml(pname(d))}? It's exiled at end of combat.`, 'Create it', 'No'))) continue;
          const sub = Object.assign({}, ctx, { created: [] });
          await fxRunOp0({ op: 'copyToken', to: { self: true } }, sub);
          (sub.created || []).forEach(u => { const c = cardByUid(u); if (!c) return; c.tapped = true; made.push(u); if (state.attackers.size) state.attackers.set(u, d); });
        }
        if (!made.length) return;
        log(`${made.length === 1 ? 'The token copy enters' : 'The token copies enter'} tapped and attacking.`);
        ctx.created = (ctx.created || []).concat(made);
        state.fxDelayed = state.fxDelayed || [];
        state.fxDelayed.push({ when: 'endCombat', ops: [{ op: 'exile', to: { created: true } }], controller: seat, srcUid: ctx.srcUid, srcName: ctx.srcName, targets: [], created: made.slice(), found: [], exiled: [], turn: state.turn, phase: state.phase });
        return;
      }
      case 'sacRef':
        fxCardsOf(fxRef(op.to, ctx)).forEach(o => {
          const f = findCard(o.uid);
          if (!f || f.zone !== 'battlefield' || f.seat !== ctx.controller || fxNoSac(f.card)) return;    // you sacrifice only what you control (CR 701.17a)
          moveCard(o.uid, f.card.owner || f.seat, 'graveyard', { silent: true });
          log(`${pname(f.seat)} sacrificed ${nm(f.card)}.`);
          fxSacrificed(f.seat, f.card);
        });
        return;
      case 'flicker':
        for (const o of fxCardsOf(fxRef(op.to, ctx))) {
          const f = findCard(o.uid);
          if (!f || f.zone !== 'battlefield') continue;
          if (!isLocalSeat(f.seat)) { fxRemote(o, 'flicker', { tp: op.tapped ? 1 : 0 }); continue; }
          fxFlickerLocal(f.card, f.seat, op.tapped, op.yours ? ctx.controller : null);
        }
        return;
      case 'fromMilled': {
        // a card from among the cards milled just now, if it's still in the graveyard (CR 400.7)
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const pool = (ctx.milled || []).map(u => findCard(u)).filter(f => f && f.zone === 'graveyard' && f.seat === seat && fxMatches(f.card, op.filter)).map(f => f.card);
        if (!pool.length) { log(`${escapeHtml(ctx.srcName || 'It')}: there's no ${escapeHtml(op.filter || 'card')} card among them.`); return; }
        let uid;
        if (fxHuman(seat)) { const got = await fxPick({ title: `${ctx.srcName ? ctx.srcName + ': ' : ''}put ${/^[aeiou]/.test(op.filter || 'card') ? 'an' : 'a'} ${op.filter ? op.filter + ' ' : ''}card into your hand`, cards: pool.map(card => ({ card })), min: 0, max: 1 }); uid = got && got[0]; }
        else uid = pool.slice().sort((a, b) => (b.cmc || 0) - (a.cmc || 0))[0].uid;
        if (!uid) return;
        moveCard(uid, seat, 'hand', { silent: true });
        log(`${pname(seat)} put <strong>${escapeHtml((cardByUid(uid) || {}).name || 'a card')}</strong> into their hand.`);
        return;
      }
      case 'playTarget': {
        // Emry: a card in your graveyard you may cast this turn; it stays castable only while it stays there
        for (const o of fxRef(op.to, ctx)) {
          const c = cardByUid(o.uid); const f = findCard(o.uid);
          if (!c || !f || f.zone !== 'graveyard') continue;
          c.playUntil = { turn: state.turn, seat: ctx.controller, next: false, nextTurn: null, castOnly: !!op.castOnly, zone: 'graveyard', free: !!op.free, exileAfter: !!op.exileAfter };
          log(`${pname(ctx.controller)} may cast ${nm(c)} from the graveyard this turn.`);
          if (ctx.controller === 'me') toast(`You may cast ${escapeHtml(c.name)} this turn. Open your graveyard and right-click it.`, 'info');
        }
        return;
      }
      case 'castTargetNow': {
        // "you may cast target ... card from your graveyard [without paying its mana cost]": cast it now, while this resolves (CR 608.2g)
        const seat = ctx.controller;
        for (const o of fxRef(op.to, ctx)) {
          const c = cardByUid(o.uid); const f = findCard(o.uid);
          const zn = op.zone || 'graveyard';
          if (!c || !f || f.zone !== zn) continue;
          const how = op.free ? ' without paying its mana cost' : '';
          const after = op.copy ? ' The card itself stays in exile.' : op.exileAfter ? ' It goes to exile instead of your graveyard afterwards.' : '';
          const go = !fxHuman(seat) ? fxCanCast(c, seat) : await confirmDialog(`${escapeHtml(ctx.srcName)}: cast ${escapeHtml(c.name)}`, `Cast ${escapeHtml(c.name)} from ${zn === 'exile' ? 'exile' : 'your graveyard'}${how}?${after}`, op.free ? 'Cast it free' : 'Cast it');
          if (!go) { log(`${pname(seat)} chose not to cast ${nm(c)}.`); continue; }
          if (await fxCast(c, seat, { fromZone: zn, free: !!op.free, flashback: !!op.exileAfter })) log(`${pname(seat)} cast ${nm(c)} from ${zn === 'exile' ? 'exile' : 'the graveyard'} with ${escapeHtml(ctx.srcName)}.`);
        }
        return;
      }
      case 'playExiled': {
        const cards = (ctx.exiled || []).map(cardByUid).filter(Boolean);
        // "until your next end step": it stops when that end step begins; one made during your own end step lasts to the next one
        const skipEnd = op.endStep && state.phase === 'end' && state.activeSeat === ctx.controller ? state.turn : null;
        cards.forEach(c => { c.playUntil = { turn: state.turn, seat: ctx.controller, next: !!op.next, nextTurn: null, endStep: !!op.endStep, skipEnd, castOnly: !!op.castOnly, free: !!op.free, forever: !!op.forever }; });
        if (cards.length) {
          const names = cards.map(c => escapeHtml(c.name)).join(', ');
          const span = op.forever ? 'for as long as it stays exiled' : op.endStep ? 'until their next end step' : op.next ? 'until the end of their next turn' : 'this turn';
          const verb = op.castOnly ? 'cast' : 'play';
          const whose = [...new Set(cards.map(c => (findCard(c.uid) || {}).seat).filter(Boolean))];
          const where = whose.length === 1 && whose[0] !== ctx.controller ? `${pname(whose[0])}'s exile` : 'your exile';
          log(`${pname(ctx.controller)} may ${verb} ${names} ${span}.`);
          if (ctx.controller === 'me') toast(`You may ${verb} ${names} ${span.replace('their', 'your')}. Open ${where} and right-click it.`, 'info');
        }
        return;
      }
      case 'giveControl': {
        // Alexios, Deimos of Kosmos: the upkeep's active player gains control of it, it untaps and gets a +1/+1 counter, and it gains haste
        if (op.to === 'active') {
          const seat = ctx.controller; if (!isLocalSeat(seat)) return;
          const to = ctx.caster || state.activeSeat;
          const loc = findCard(ctx.srcUid);
          if (!loc || loc.zone !== 'battlefield' || loc.seat !== seat || !P(to) || P(to).eliminated) return;
          const c = loc.card;
          if (op.untap) c.tapped = false;
          if (op.counter) { c.counters = Object.assign({}, c.counters); c.counters[op.counter] = (c.counters[op.counter] || 0) + 1; }
          if (to === seat) { if (op.haste) fxPumpLocal(c, 0, 0, ['haste']); log(`${escapeHtml(ctx.srcName)}: ${pname(seat)} kept ${nm(c)}, untapped it and put a +1/+1 counter on it.`); fxDirty(); requestRender(); return; }
          fxPassControl(c, seat, to, !!op.haste);
          log(`${escapeHtml(ctx.srcName)}: ${pname(to)} gained control of ${nm(c)}, untapped it and put a +1/+1 counter on it.`);
          fxDirty(); requestRender();
          return;
        }
        // Wishclaw Talisman: "an opponent gains control of ~" (CR 108.4)
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const opps = fxOppsOf(seat).filter(s2 => P(s2) && !P(s2).eliminated);
        if (!opps.length) return;
        let to = op.to === 'caster' ? (ctx.caster && opps.includes(ctx.caster) ? ctx.caster : null) : opps[0];
        if (!to) return;
        if (op.to !== 'caster' && opps.length > 1 && fxHuman(seat)) { const v = await ask({ title: `${ctx.srcName}: which opponent gains control of it?`, fields: [{ key: 's', type: 'select', label: 'Opponent', options: opps.map(s2 => ({ label: P(s2).name || s2, value: s2 })), value: opps[0] }], ok: 'Give it', allowCancel: false }); if (v && opps.includes(v.s)) to = v.s; }
        const loc = findCard(ctx.srcUid);
        if (!loc || loc.zone !== 'battlefield' || loc.seat !== seat) return;
        const c = loc.card;
        P(seat).zones.battlefield.splice(loc.index, 1);
        state.attackers.delete(c.uid); state.blocks.delete(c.uid);
        if (op.untap) c.tapped = false;
        if (isLocalSeat(to)) { delete c.borrowed; c.sick = true; c.row = defaultRow(c); P(to).zones.battlefield.push(c); }
        else {
          const id = 'g' + (state.nextUid++);
          state.fxLent = state.fxLent || {};
          state.fxLent[id] = { card: c, slot: to };
          mpSend('fx', { to: P(to).mpSeat, op: 'lent', id, given: 1, card: fxCardWire(c) });
        }
        log(`${escapeHtml(ctx.srcName)}: ${pname(to)} gained control of ${nm(c)}.`);
        fxDirty(); requestRender();
        return;
      }
      case 'warpExile': {
        const c = cardByUid(ctx.srcUid); const f = c && findCard(c.uid);
        if (!c || !f || f.zone !== 'battlefield' || !isLocalSeat(f.seat)) return;
        const owner = c.owner || f.seat;
        moveCard(c.uid, owner, 'exile', { silent: true });
        const x = cardByUid(c.uid); if (x) { delete x.warped; x.playUntil = { turn: state.turn + 1, seat: owner, forever: true, castOnly: true }; }
        log(`${nm(c)} was exiled by warp. ${pname(owner)} may cast it from exile on a later turn.`);
        return;
      }
      case 'control': {
        fxCardsOf(fxRef(op.to, ctx)).forEach(o => fxGainControl(o, ctx, op));
        return;
      }
      case 'proliferate': {
        // Tekuthal, Inquiry Dominus: each "proliferate twice instead" doubles it (CR 614.1a, 616.1)
        const dbl = fxStaticsWhere(st => !!st.prolifTwice).filter(h => h.seat === ctx.controller).length;
        for (let i = 0; i < Math.pow(2, Math.min(dbl, 3)); i++) await fxProliferate(ctx);
        return;
      }
      case 'chooseProlif': {
        // Ripples of Potential: any number of your permanents that got a counter this way
        const seat = ctx.controller; ctx.found = [];
        const pool = (ctx.prolif || []).map(u => findCard(u)).filter(f => f && f.zone === 'battlefield' && f.seat === seat).map(f => f.card);
        if (!pool.length || !fxHuman(seat)) return;
        const got = await fxPick({ title: `${ctx.srcName}: choose permanents to phase out`, sub: 'They phase out until your next untap step.', cards: pool.map(card => ({ card })), min: 0, max: pool.length, ok: 'Phase out' });
        ctx.found = got || [];
        return;
      }
      case 'tokensDestroyed': {
        // Terastodon: each permanent's controller gets the tokens (CR 608.2h)
        const per = {}; (ctx.destroyedGy || []).forEach(s2 => { if (s2) per[s2] = (per[s2] || 0) + 1; });
        for (const [s2, k] of Object.entries(per)) await fxRunOp0({ op: 'tokens', amt: { n: k * Math.max(1, fxAmount(op.amt || { n: 1 }, ctx)) }, def: op.def, tapped: op.tapped, who: { seatList: [s2] } }, ctx);
        return;
      }
      case 'gifts': {
        // Gifts Ungiven: search up to N cards with different names, reveal them, an opponent chooses K for the graveyard, the rest go to hand (CR 701.23)
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const lib = P(seat).zones.library;
        let found = [];
        if (fxHuman(seat)) {
          const got = await fxPick({ title: `${ctx.srcName}: search your library for up to ${op.n} cards with different names`, sub: 'Cards with the same name count once.', cards: lib.map(card => ({ card })), min: 0, max: Math.min(op.n, lib.length), ok: 'Reveal' });
          const seen = new Set();
          (got || []).map(u => lib.find(c => c.uid === u)).filter(Boolean).forEach(c => { const k = String(c.name || '').toLowerCase(); if (seen.has(k)) return; seen.add(k); found.push(c); });
          if ((got || []).length > found.length) toast('Cards with the same name were left in your library.', 'warn', '701.23');
        } else {
          const seen = new Set();
          lib.slice().sort((a, b) => (b.cmc || 0) - (a.cmc || 0)).forEach(c => { const k = String(c.name || '').toLowerCase(); if (found.length >= op.n || seen.has(k)) return; seen.add(k); found.push(c); });
        }
        if (!found.length) { shuffleLibrary(seat, true); log(`${pname(seat)} found nothing with ${escapeHtml(ctx.srcName)}.`); return; }
        log(`${pname(seat)} revealed ${found.map(c => nm(c)).join(', ')}.`);
        const oppSeat = (fxPlayersOf(fxRef(op.opp, ctx))[0] || {}).seat || fxOppsOf(seat)[0];
        const k = Math.min(op.k, found.length);
        const wire = (cs) => cs.map(c => ({ n: String(c.name || '').slice(0, 120), s: c.sid || null, t: String(fxTypeLine(c) || '').slice(0, 120) }));
        const val = (c) => typesOf(c).isLand ? 1.5 : (c.cmc || 0) + 1;
        let pickIdx = found.length <= k ? found.map((c, i) => i) : null;
        if (!pickIdx) {
          const ans = await fxDecide(oppSeat, { kind: 'chooseN', src: ctx.srcName, n: k, cards: wire(found), goes: `${P(seat).name}'s graveyard` },
            () => found.map((c, i) => [val(c), i]).sort((a, b) => b[0] - a[0]).slice(0, k).map(x => x[1]),
            async () => { const got = await fxPick({ title: `${ctx.srcName}: choose ${k} for ${pname(seat) === 'You' ? 'your' : pname(seat) + "'s"} graveyard`, sub: 'The rest go to their hand.', cards: found.map(card => ({ card })), min: k, max: k, ok: 'Choose', allowCancel: false }); return (got || []).map(u => found.findIndex(c => c.uid === u)); });
          const idx = [...new Set((Array.isArray(ans) ? ans : []).map(i => parseInt(i)).filter(i => i >= 0 && i < found.length))].slice(0, k);
          pickIdx = idx.length === k ? idx : found.map((c, i) => [val(c), i]).sort((a, b) => b[0] - a[0]).slice(0, k).map(x => x[1]);
        }
        const gy = found.filter((c, i) => pickIdx.includes(i)), hand = found.filter((c, i) => !pickIdx.includes(i));
        gy.forEach(c => moveCard(c.uid, seat, 'graveyard', { silent: true }));
        hand.forEach(c => moveCard(c.uid, seat, 'hand', { silent: true }));
        shuffleLibrary(seat, true);
        log(`${P(oppSeat) ? pname(oppSeat) : 'An opponent'} chose ${gy.map(c => nm(c)).join(', ') || 'nothing'} for the graveyard; ${hand.map(c => nm(c)).join(', ') || 'nothing'} went to ${seat === 'me' ? 'your' : 'their'} hand.`);
        return;
      }
      case 'loseGame': {
        // Final Fortune: the player who set it up loses (CR 104.3a)
        const seat = ctx.controller; if (!isLocalSeat(seat) || state.gameOver) return;
        log(`${escapeHtml(ctx.srcName)}: ${pname(seat)} ${seat === 'me' ? 'lose' : 'loses'} the game.`);
        eliminate(seat, `${ctx.srcName}`, '104.3a');
        return;
      }
      case 'shareKws': {
        // Odric, Lunarch Marshal: each keyword any creature you control has, all of them gain until end of turn (checked as it resolves, CR 608.2h)
        const seat = ctx.controller, mine = (P(seat) ? P(seat).zones.battlefield : []).filter(c => typesOf(c).isCreature);
        const has = (c, k) => { const t = typesOf(c); if (KW_FLAG[k]) return !!t[KW_FLAG[k]]; const f = fxOf(c); return (f ? f.keywords.some(x => x.name === k) : false) || fxTempKws(c).includes(k) || (FX && !isRemoteUid(c.uid) && (((fxGrants().get(c.uid) || {}).kws) || []).includes(k)); };
        const kws = (op.kws || []).filter(k => mine.some(c => has(c, k)));
        if (!kws.length) { log(`${escapeHtml(ctx.srcName)}: no creature you control has any of those abilities.`); return; }
        return fxRunOp0({ op: 'pump', to: { group: { each: 'creature', adj: [], ctrl: 'you' } }, p: 0, t: 0, kws }, ctx);
      }
      case 'payOrLose': {
        // Pact of Negation: pay at your next upkeep, or lose the game (CR 104.3, delayed trigger 603.7)
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const n = fxManaCount(op.mana);
        let paid;
        if (fxHuman(seat)) paid = await confirmDialog(`${ctx.srcName}: pay ${op.mana}`, `Tap ${op.mana} now and press Pay. If you don't pay, you lose the game.`, `Pay ${op.mana}`);
        else { paid = fxCanPayAI(seat, n); if (paid) aiTap(P(seat), n); }
        if (paid) { log(`${pname(seat)} paid ${op.mana} for ${escapeHtml(ctx.srcName)}.`); return; }
        log(`${pname(seat)} didn't pay ${op.mana} for ${escapeHtml(ctx.srcName)}.`);
        eliminate(seat, `you didn't pay for ${ctx.srcName}`, '104.3');
        return;
      }
      case 'saddle': {
        // CR 702.171b: it stays saddled until end of turn or until it leaves the battlefield
        const c = cardByUid(ctx.srcUid); if (!c) return;
        c.eotFlags = Object.assign({}, c.eotFlags, { saddled: true });
        log(`${nm(c)} is saddled until end of turn.`);
        fxDirty();
        return;
      }
      case 'rmCounterOwn': {
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const pool = P(seat).zones.battlefield.filter(c => !c.isAbility && (c.counters || {})[op.kind] > 0 && fxMatches(c, String(op.among || 'creature')) && (!op.other || c.uid !== ctx.srcUid));
        if (!pool.length) { log(`${pname(seat)} has no ${escapeHtml(op.among || 'creature')} with a ${escapeHtml(op.kind)} counter.`); return false; }
        const uids = await fxPlayerChooses(seat, pool, 1, `${ctx.srcName}: remove a ${op.kind} counter from a ${op.among || 'creature'} you control`, (a, b) => (b.counters[op.kind] || 0) - (a.counters[op.kind] || 0));
        const c = uids && uids[0] ? cardByUid(uids[0]) : null;
        if (!c) return false;
        c.counters[op.kind] -= 1; if (!c.counters[op.kind]) delete c.counters[op.kind];
        log(`${pname(seat)} removed a ${escapeHtml(op.kind)} counter from ${nm(c)}.`);
        runSBA();
        return;
      }
      case 'tapOwn': {
        // "tap an untapped creature you control" as a cost inside an effect: nothing to tap means it didn't happen
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const n = op.n || 1;
        const pool = P(seat).zones.battlefield.filter(c => !c.isAbility && !c.tapped && fxMatches(c, String(op.kind || 'creature')) && (!op.other || c.uid !== ctx.srcUid));
        if (pool.length < n) { log(`${pname(seat)} has no untapped ${escapeHtml(op.kind || 'creature')} to tap.`); return false; }
        const uids = await fxPlayerChooses(seat, pool, n, `${ctx.srcName}: tap ${n === 1 ? 'an untapped ' + (op.kind || 'creature') : n + ' untapped ' + (op.kind || 'creature') + 's'} you control`, fxWorst);
        uids.forEach(u => { const c = cardByUid(u); if (c) { setTapped(c, true, true); log(`${pname(seat)} tapped ${nm(c)}.`); } });
        return uids.length >= n ? undefined : false;
      }
      case 'exileGyCard': {
        // "exile a card from your graveyard" as a cost inside an effect
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const n = op.n || 1;
        const pool = P(seat).zones.graveyard.filter(c => !op.kind || fxMatches(c, op.kind));
        if (pool.length < n) { log(`${pname(seat)} has too few ${op.kind ? escapeHtml(op.kind) + ' ' : ''}cards in their graveyard to exile.`); return false; }
        const uids = await fxPlayerChooses(seat, pool, n, `${ctx.srcName}: exile ${n === 1 ? 'a' : n} ${op.kind ? op.kind + ' ' : ''}card${n === 1 ? '' : 's'} from your graveyard`, (a, b) => (a.cmc || 0) - (b.cmc || 0));
        uids.forEach(u => { const c = cardByUid(u); moveCard(u, (c && c.owner) || seat, 'exile', { silent: true }); if (c) log(`${pname(seat)} exiled ${nm(c)} from their graveyard.`); });
        pulsePile(seat, 'exile');
        return uids.length >= n ? undefined : false;
      }
      case 'returnOwn': {
        // bounce lands: "return a land you control to its owner's hand" (not targeted)
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const kind = String(op.kind || 'permanent');
        const pool = P(seat).zones.battlefield.filter(c => !c.isAbility && fxMatches(c, kind) && (!op.untapped || !c.tapped));
        if (!pool.length) return false;
        let pick;
        if (fxHuman(seat)) { const got = await fxPick({ title: `${ctx.srcName}: return a ${kind} you control to its owner's hand`, cards: pool.map(card => ({ card })), min: 1, max: 1, ok: 'Return', allowCancel: false }); pick = got && got[0]; }
        else { const other = pool.filter(c => c.uid !== ctx.srcUid); pick = (other.find(c => c.tapped) || other[0] || pool[0]).uid; }
        const c = pick && cardByUid(pick); if (!c) return;
        moveCard(pick, c.owner || seat, 'hand', { silent: true });
        ctx.returned = (ctx.returned || []).concat([pick]);
        log(`${escapeHtml(ctx.srcName)}: ${pname(seat)} returned ${nm(c)} to ${seat === 'me' ? 'your' : 'their'} hand.`);
        return;
      }
      case 'massReanimate': {
        // Rise of the Dark Realms: every creature card in every graveyard, under your control
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const back = [], away = [];
        state.seats.forEach(s0 => { const p = P(s0); if (!p) return; p.zones.graveyard.filter(c => typesOf(c).isCreature).forEach(c => (isLocalSeat(s0) ? back : away).push({ c, s0 })); });
        back.forEach(({ c }) => moveCard(c.uid, seat, 'battlefield', { silent: true }));
        log(`${escapeHtml(ctx.srcName)}: ${back.length} creature card${back.length === 1 ? '' : 's'} returned to the battlefield under ${seat === 'me' ? 'your' : pname(seat) + "'s"} control${back.length ? ': ' + back.map(x => nm(x.c)).join(', ') : ''}.`);
        if (away.length) toast(`Put the creature cards from other players' graveyards onto your battlefield by hand: ${away.map(x => x.c.name).join(', ')}.`, 'info');
        return;
      }
      case 'fabricate': {
        // fabricate N: counters on it, or N Servos (CR 702.123)
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const self = findCard(ctx.srcUid);
        let servos = !self || self.zone !== 'battlefield';
        if (!servos) {
          if (fxHuman(seat)) { const v = await ask({ title: `${ctx.srcName}: fabricate ${op.n}`, fields: [{ key: 'f', type: 'select', label: 'Choose', options: [{ label: `Put ${op.n} +1/+1 counter${op.n === 1 ? '' : 's'} on it`, value: 'c' }, { label: `Create ${op.n} 1/1 Servo${op.n === 1 ? '' : 's'}`, value: 's' }], value: 'c' }], ok: 'Choose' }); servos = !!(v && v.f === 's'); }
          else servos = op.n >= 2;
        }
        if (servos) await fxRunOp({ op: 'tokens', amt: { n: op.n }, tapped: false, def: { name: 'Servo', power: 1, toughness: 1, colors: 'C', typeLine: 'Token Artifact Creature — Servo', oracle: '' } }, ctx);
        else await fxRunOp({ op: 'counters', to: { self: true }, kind: '+1/+1', amt: { n: op.n } }, ctx);
        return;
      }
      case 'distinctMvReturn': {
        // Agadeem's Awakening: any number of creature cards, each with a different mana value, X or less
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const X = ctx.x || 0;
        const pool = P(seat).zones.graveyard.filter(c => typesOf(c).isCreature && (c.cmc || 0) <= X);
        if (!pool.length) { log(`${escapeHtml(ctx.srcName)}: no creature card with mana value ${X} or less in the graveyard.`); return; }
        let picked;
        if (fxHuman(seat)) { const got = await fxPick({ title: `${ctx.srcName}: return creature cards with different mana values (${X} or less)`, sub: 'Each card you choose needs its own mana value.', cards: pool.map(card => ({ card })), min: 0, max: pool.length, ok: 'Return them' }); picked = pool.filter(c => got && got.includes(c.uid)); }
        else picked = pool.slice().sort((a, b) => (b.cmc || 0) - (a.cmc || 0));
        const seen = new Set(), back = [], dropped = [];
        picked.forEach(c => { const mv = c.cmc || 0; if (seen.has(mv)) dropped.push(c); else { seen.add(mv); back.push(c); } });
        back.forEach(c => moveCard(c.uid, seat, 'battlefield', { silent: true }));
        log(`${escapeHtml(ctx.srcName)}: returned ${back.length ? back.map(nm).join(', ') : 'nothing'}.`);
        if (dropped.length) advise(`${dropped.map(nm).join(', ')} shared a mana value with another chosen card, so it stayed in the graveyard.`, 'log', '601.2c');
        return;
      }
      case 'massReturn': {
        // Sevinne's Reclamation: every permanent card with mana value N or less, all at once
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const back = P(seat).zones.graveyard.filter(c => { const t = typesOf(c);
          if (op.creatureOnly) { if (!t.isCreature) return false; const pw = parseInt(c.power != null ? c.power : 0, 10); return (isNaN(pw) ? 0 : pw) <= op.powMax; }
          return (t.isCreature || t.isArtifact || t.isEnchantment || t.isLand || t.isPlaneswalker || t.isBattle) && (c.cmc || 0) <= op.mvMax; });
        const dest = op.toHand ? 'hand' : 'battlefield';
        back.forEach(c => moveCard(c.uid, seat, dest, { silent: true }));
        log(`${escapeHtml(ctx.srcName)}: ${back.length} card${back.length === 1 ? '' : 's'} returned to ${op.toHand ? 'your hand' : 'the battlefield'}${back.length ? ': ' + back.map(nm).join(', ') : ''}.`);
        return;
      }
      case 'topToHandIf': {
        // Herald's Horn: look at the top card; a creature of the chosen type may go to your hand
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const top = P(seat).zones.library[0]; if (!top) return;
        const src = cardByUid(ctx.srcUid);
        const t = typesOf(top);
        const fits = t.isCreature && (!op.chosen || (src && fxIsChosenType(faceOf(top).typeLine || top.typeLine, src)));
        if (!fits) { if (fxHuman(seat)) toast(`${escapeHtml(ctx.srcName)}: the top card is ${escapeHtml(top.name)}. It stays on top.`, 'info'); return; }
        const take = fxHuman(seat) ? await confirmDialog(ctx.srcName, `The top card is ${escapeHtml(top.name)}. Reveal it and put it into your hand?`, 'Put into hand') : true;
        if (!take) return;
        moveCard(top.uid, seat, 'hand', { silent: true });
        log(`${escapeHtml(ctx.srcName)}: ${pname(seat)} revealed ${nm(top)} and put it into ${seat === 'me' ? 'your' : 'their'} hand.`);
        return;
      }
      case 'selfPing':
        // Rakdos Charm: each creature deals damage to its own controller
        Object.keys(state.players).forEach(seat => {
          const p = P(seat); if (!p || p.eliminated) return;
          p.zones.battlefield.filter(c => typesOf(c).isCreature).forEach(c => {
            const t = typesOf(c);
            // the creature is the source, so its own lifelink goes to its controller (CR 702.15b)
            fxDamage({ kind: 'player', seat }, op.n || 1, Object.assign({}, ctx, { srcUid: c.uid, controller: seat }), isLocalSeat(seat) ? t : Object.assign({}, t, { hasLifelink: false }));
          });
        });
        return;
      case 'mustAttackOpps': {
        // Bident of Thassa (CR 508.1d): each opponent's able creatures attack this turn
        const opps = fxOppsOf(ctx.controller);
        state.fxMustAttack = { turn: state.turn, seats: opps.filter(s => isLocalSeat(s)) };
        opps.filter(s => !isLocalSeat(s)).forEach(s => fxRemote({ kind: 'player', seat: s }, 'mustAttack', {}));
        fxDirty();
        log(`${escapeHtml(ctx.srcName)}: creatures ${ctx.controller === 'me' ? 'your opponents' : 'opponents of ' + pname(ctx.controller)} control attack this turn if able.`);
        return;
      }
      case 'lighthouse': {
        // Arcane Lighthouse: creatures your opponents control lose hexproof and shroud and can't have them this turn
        state.fxLighthouse = { turn: state.turn, seats: fxOppsOf(ctx.controller) };
        fxDirty();
        log(`${escapeHtml(ctx.srcName)}: creatures ${ctx.controller === 'me' ? 'your opponents' : 'opponents of ' + pname(ctx.controller)} control lose hexproof and shroud this turn.`);
        return;
      }
      case 'shadowspear': {
        // permanents your opponents control lose hexproof and indestructible until end of turn
        state.fxShadowspear = { turn: state.turn, seats: fxOppsOf(ctx.controller) };
        fxDirty();
        log(`${escapeHtml(ctx.srcName)}: permanents ${ctx.controller === 'me' ? 'your opponents' : 'opponents of ' + pname(ctx.controller)} control lose hexproof and indestructible this turn.`);
        return;
      }
      case 'chaos':
        for (const o of fxCardsOf(fxRef(op.to, ctx))) {
          const f = findCard(o.uid); if (!f || f.zone !== 'battlefield') continue;
          fxBeam(ctx, o);
          if (!isLocalSeat(f.seat)) { fxRemote(o, 'chaos', {}); continue; }
          log(`${escapeHtml(ctx.srcName)}: ${pname(f.card.owner || f.seat)} ${await fxChaosLocal(f.card)}`);
        }
        return;
      case 'phaseOut': {
        // Teferi's Protection: all permanents you control phase out until your next untap step
        if (op.to) {
          // Clever Concealment: the targets phase out, and what's attached to them goes with them (CR 702.26g)
          const bySeat = {};
          fxCardsOf(fxRef(op.to, ctx)).forEach(o => { const f = findCard(o.uid); if (f && f.zone === 'battlefield' && isLocalSeat(f.seat)) (bySeat[f.seat] = bySeat[f.seat] || []).push(f.card); });
          Object.entries(bySeat).forEach(([seat, cards]) => {
            const p = P(seat); const ids = new Set(cards.map(c => c.uid));
            const out = p.zones.battlefield.filter(c => ids.has(c.uid) || (c.attachedTo && ids.has(c.attachedTo)));
            p.phasedOut = (p.phasedOut || []).concat(out);
            p.zones.battlefield = p.zones.battlefield.filter(c => !out.includes(c));
            out.forEach(c => { state.attackers.delete(c.uid); state.blocks.delete(c.uid); });
            state.arrows = state.arrows.filter(a => !out.some(c => a.from.uid === c.uid || a.to.uid === c.uid));
            log(`${out.map(c => nm(c)).join(', ')} phased out until ${seat === 'me' ? 'your' : pname(seat) + "'s"} next untap step.`);
          });
          fxDirty();
          return;
        }
        const seat = ctx.controller; const p = P(seat); if (!p || !isLocalSeat(seat)) return;
        const out = p.zones.battlefield.filter(c => c.uid !== ctx.srcUid);
        if (!out.length) return;
        p.phasedOut = (p.phasedOut || []).concat(out);
        p.zones.battlefield = p.zones.battlefield.filter(c => !out.includes(c));
        out.forEach(c => { state.attackers.delete(c.uid); state.blocks.delete(c.uid); });
        state.arrows = state.arrows.filter(a => !out.some(c => a.from.uid === c.uid || a.to.uid === c.uid));
        fxDirty();
        log(`${out.length} permanent${out.length === 1 ? '' : 's'} ${seat === 'me' ? 'you control' : 'of ' + pname(seat)} phased out until ${seat === 'me' ? 'your' : 'their'} next untap step.`);
        return;
      }
      case 'retarget':
        // Deflecting Swat, Untimely Malfunction: choose new targets for a spell or ability (CR 115.7)
        for (const o of fxCardsOf(fxRef(op.to, ctx))) {
          const item = state.stack.find(s => s.card.uid === o.uid);
          if (!item) continue;
          const eff = item.fx && item.fx.eff;
          if (op.toSelf) {
            // the new target is this permanent, and only if it's a legal target for that slot (CR 115.7c, 115.7d)
            const me = findCard(ctx.srcUid);
            if (!me || me.zone !== 'battlefield') continue;
            if (!eff || !item.fx.targets || item.fx.modes) { advise(`${escapeHtml(ctx.srcName)}: change the target of ${nm(item.card)} by hand.`, 'info', '115.7'); continue; }
            const tgs = item.fx.targets;
            const filled = tgs.reduce((n, l) => n + (l || []).length, 0);
            if (op.single && filled !== 1) { log(`${nm(item.card)} doesn't have a single target, so its target stays.`); continue; }
            const meKey = 'c:' + ctx.srcUid;
            let done = false;
            for (let i = 0; i < (eff.targets || []).length && !done; i++) {
              const list = tgs[i] || [];
              if (!list.length || list.some(l => fxKey(l) === meKey)) continue;
              if (!fxCandidates(eff.targets[i], item.controller, item.card.uid, item.fx.x || 0).some(o => fxKey(o) === meKey)) continue;
              fxClearArrows(item.card.uid);
              list[0] = { kind: 'card', uid: ctx.srcUid, seat: me.seat, zone: 'battlefield' };
              fxArrows(item); done = true;
            }
            log(done ? `${escapeHtml(ctx.srcName)} is now the target of ${nm(item.card)}.` : `${escapeHtml(ctx.srcName)} can't be a target of ${nm(item.card)}, so its target stays.`);
            continue;
          }
          if (!eff || !(eff.targets || []).length || item.fx.modes) { advise(`${escapeHtml(ctx.srcName)}: change the targets of ${nm(item.card)} by hand.`, 'info', '115.7'); continue; }
          if (op.single && (item.fx.targets || []).reduce((n, l) => n + (l || []).length, 0) !== 1) { log(`${nm(item.card)} doesn't have a single target, so its target stays.`); continue; }
          if (!fxHuman(ctx.controller)) continue;
          const tg = await fxChooseTargets(eff, item.card, ctx.controller, item.fx.x || 0);
          if (!tg) { log(`${nm(item.card)} kept its targets.`); continue; }
          fxClearArrows(item.card.uid);
          item.fx.targets = tg;
          fxArrows(item);
          log(`${escapeHtml(ctx.srcName)}: ${nm(item.card)} has new targets.`);
        }
        return;
      case 'amass': {
        // amass N (CR 701.44): an Army you control gets N +1/+1 counters; make a 0/0 Army first if you have none
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const T = String(op.type || 'Orc').replace(/^\w/, ch => ch.toUpperCase()).replace(/s$/, '');
        let army = P(seat).zones.battlefield.find(x => fxMatches(x, 'army') && typesOf(x).isCreature);
        if (!army) { const got = createToken({ name: `${T} Army`, typeLine: `Token Creature — ${T} Army`, power: 0, toughness: 0, colors: 'B' }, 1, { seat, noCheckpoint: true }); army = got && got[0]; }
        if (army) { fxCountersLocal(army, '+1/+1', op.n || 1); log(`${pname(seat)} amassed ${T}s ${op.n || 1}.`); }
        return;
      }
      case 'manifestDread': {
        // CR 701.62: look at the top two cards, manifest one, put the other into your graveyard
        const seat = ctx.controller; const p = P(seat); if (!p || !isLocalSeat(seat)) return;
        const top = p.zones.library.slice(0, 2);
        if (!top.length) { log(`${pname(seat)} had no cards to manifest.`); return; }
        let keep = top[0].uid;
        if (top.length > 1) {
          if (fxHuman(seat)) { const got = await fxPick({ title: 'Manifest dread: choose the card to put onto the battlefield face down as a 2/2. The other goes to your graveyard.', cards: top.map(card => ({ card })), min: 1, max: 1, ok: 'Manifest', allowCancel: false }); if (got && got[0]) keep = got[0]; }
          else { const cr = top.find(c => typesOf(c).isCreature); keep = (cr || top[0]).uid; }
        }
        const other = top.find(c => c.uid !== keep);
        const k = cardByUid(keep);
        moveCard(keep, seat, 'battlefield', { silent: true, faceDown: true });
        if (k) { k.faceDown = true; k.manifested = true; }
        if (other) moveCard(other.uid, seat, 'graveyard', { silent: true });
        log(`${pname(seat)} manifested dread${other ? `, and ${nm(other)} went to the graveyard` : ''}.`);
        ctx.created = k ? [k.uid] : [];
        fxEvent('manifestDread', { seat });
        return;
      }
      case 'incubate': {
        // CR 701.53: an Incubator token with N +1/+1 counters; {2} transforms it into a 0/0 Phyrexian artifact creature
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const n = Math.max(0, fxAmount(op.amt, ctx));
        const front = { name: 'Incubator', typeLine: 'Token Artifact — Incubator', oracle: '{2}: Transform this artifact.', colors: '' };
        const def = Object.assign({}, front, { faces: [front, { name: 'Phyrexian Token', typeLine: 'Token Artifact Creature — Phyrexian', oracle: '', power: '0', toughness: '0', colors: '' }] });
        const got = fxMakeTokens(def, 1, seat, { noCheckpoint: true });
        const made = [];
        (Array.isArray(got) ? got : []).forEach(c => { if (!c) return; made.push(c.uid); if (n > 0) c.counters['+1/+1'] = (c.counters['+1/+1'] || 0) + n; });
        if (n > 0) log(`The Incubator token has ${n} +1/+1 counter${n === 1 ? '' : 's'} on it.`);
        ctx.created = made;
        return;
      }
      case 'manifest':
        for (const pl of fxPlayersOf(fxRef(op.who, ctx))) {
          if (!isLocalSeat(pl.seat)) { fxRemote(pl, 'manifest', {}); continue; }
          fxManifestLocal(pl.seat);
        }
        return;
      case 'exileFromHand': {
        // Chrome Mox (imprint): exile a card from your hand
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const pool = P(seat).zones.hand.filter(x => fxMatches(x, op.filter) && (op.mvMax == null || (x.cmc || 0) <= op.mvMax));
        if (!pool.length) { log(`${pname(seat)} had no ${escapeHtml(op.filter)} card to exile.`); return; }
        let uid;
        if (fxHuman(seat)) { const got = await fxPick({ title: `${ctx.srcName}: exile a ${op.filter} card${op.mvMax != null ? ` with mana value ${op.mvMax} or less` : ''} from your hand${op.may ? '?' : ''}`, cards: pool.map(card => ({ card })), min: op.may ? 0 : 1, max: 1, ok: 'Exile' }); uid = got && got[0]; }
        else uid = pool.slice().sort((a, b) => (a.cmc || 0) - (b.cmc || 0))[0].uid;
        if (!uid) return;
        const x = cardByUid(uid);
        moveCard(uid, seat, 'exile', { silent: true });
        const src = cardByUid(ctx.srcUid); if (src) src.imprinted = (src.imprinted || []).concat(uid);
        if (x) log(`${pname(seat)} exiled ${nm(x)} with ${escapeHtml(ctx.srcName)}.`);
        ctx.exiled = [uid];
        return;
      }
      case 'castImprintCopy': {
        // Isochron Scepter: copy the imprinted card and you may cast the copy for free (CR 707.12); the copy
        // ceases to exist if it isn't cast, and after it resolves (CR 707.10a, 704.5e)
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const src = cardByUid(ctx.srcUid);
        const orig = ((src && src.imprinted) || []).map(u => findCard(u)).find(f => f && f.zone === 'exile');
        if (!orig) { log(`${escapeHtml(ctx.srcName)} has no exiled card to copy.`); return; }
        if (!fxHuman(seat)) return;
        const copy = Object.assign(JSON.parse(JSON.stringify(orig.card)), { uid: 'cp' + (state.nextUid++), owner: seat, isToken: true, isCopy: true, faceDown: false, counters: {}, ptMod: { p: 0, t: 0 } });
        P(seat).zones.hand.push(copy);
        const ok = await fxCast(copy, seat, { fromZone: 'hand', free: true });
        if (!ok) { const h = P(seat).zones.hand, i = h.findIndex(x => x.uid === copy.uid); if (i >= 0) h.splice(i, 1); requestRender(); }
        return;
      }
      case 'madnessCast': {
        // madness: cast it from exile for its madness cost now, or it goes to the graveyard (CR 702.35a)
        const f = findCard(op.uid); if (!f || f.zone !== 'exile') return;
        const seat = f.seat;
        let cast = false;
        if (fxHuman(seat) && await confirmDialog(`${escapeHtml(f.card.name)}: madness`, `Cast it for its madness cost ${escapeHtml(op.cost)}? Tap that much mana. If you don't, it goes to your graveyard.`, 'Cast it')) cast = await fxCast(f.card, seat, { fromZone: 'exile', madness: true });
        if (!cast) { const g = findCard(op.uid); if (g && g.zone === 'exile') moveCard(op.uid, f.card.owner || seat, 'graveyard', { silent: true }); }
        return;
      }
      case 'suspendTick': {
        // suspend (CR 702.62a): remove a time counter at the beginning of your upkeep; when the last is removed, you may cast it free
        const f = findCard(op.uid); if (!f || f.zone !== 'exile' || !f.card.suspended) return;
        const c = f.card; c.counters.time = Math.max(0, (c.counters.time || 0) - 1);
        log(`${nm(c)} has ${c.counters.time} time counter${c.counters.time === 1 ? '' : 's'} left (suspend).`);
        if (!c.counters.time) { fxPushAbility(c, f.seat, { text: `suspend — the last time counter was removed, so you may cast ${c.name} without paying its mana cost`, ops: [{ op: 'suspendCast', uid: c.uid }], targets: [] }, [], { kindLabel: 'suspend' }); }
        requestRender();
        return;
      }
      case 'suspendCast': {
        const f = findCard(op.uid); if (!f || f.zone !== 'exile') return;
        const c = f.card, seat = f.seat;
        if (!fxHuman(seat) || !(await confirmDialog(`${escapeHtml(c.name)}: suspend`, 'Cast it now without paying its mana cost? If you don\'t, it stays exiled.', 'Cast it'))) return;
        if (typesOf(c).isCreature) c._permKws = ['haste'];    // a creature cast this way has haste (CR 702.62a)
        delete c.suspended; delete c.counters.time;
        if (!(await fxCast(c, seat, { fromZone: 'exile', free: true }))) { delete c._permKws; c.suspended = true; }
        return;
      }
      case 'freeCast': {
        // Rishkar's Expertise: cast a spell from your hand without paying its mana cost
        const seat = ctx.controller; if (!fxHuman(seat)) return;
        const mvMax = op.mvAmt ? fxAmount(op.mvAmt, ctx) : op.mvMax;   // Buster Sword: "less than or equal to that damage"
        const tyOk = x => { if (!op.types) return true; const tl = String((faceOf(x) || x).typeLine || '').toLowerCase(); return op.types.some(t => t === 'noncreature' ? !/\bcreature\b/.test(tl) : t === 'historic' ? /\b(?:artifact|legendary|saga)\b/.test(tl) : new RegExp(`\\b${t}\\b`).test(tl)); };
        const pool = P(seat).zones.hand.filter(x => !typesOf(x).isLand && (x.cmc || 0) <= mvMax && tyOk(x));
        const kindTxt = op.types ? op.types.join(' or ') + ' ' : '';
        if (!pool.length) { toast(`You have no ${kindTxt}spell with mana value ${mvMax} or less in your hand.`, 'info'); return; }
        const got = await fxPick({ title: `${ctx.srcName}: cast a ${kindTxt}spell with mana value ${mvMax} or less for free`, cards: pool.map(card => ({ card })), min: op.may ? 0 : 1, max: 1, ok: 'Cast it' });
        const x = got && got[0] && cardByUid(got[0]);
        if (x) await fxCast(x, seat, { fromZone: 'hand', free: true });
        return;
      }
      case 'hideaway': {
        // hideaway N (CR 702.75): look at the top N, exile one face down, the rest on the bottom in a random order
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const src = cardByUid(ctx.srcUid);
        const top = P(seat).zones.library.slice(0, op.n || 4);
        if (!top.length) return;
        let uid;
        if (fxHuman(seat)) { const got = await fxPick({ title: `${ctx.srcName}: hideaway`, sub: 'Choose a card to exile face down. The rest go on the bottom in a random order.', cards: top.map(card => ({ card })), min: 1, max: 1, ok: 'Exile it', allowCancel: false }); uid = got && got[0]; }
        if (!uid) uid = top.slice().sort((a, b) => (b.cmc || 0) - (a.cmc || 0))[0].uid;
        moveCard(uid, seat, 'exile', { silent: true });
        const hid = cardByUid(uid); if (hid) hid.faceDown = true;
        if (src) src.hideaway = uid;
        top.filter(c => c.uid !== uid).sort(() => Math.random() - 0.5).forEach(c => moveCard(c.uid, seat, 'library', { silent: true, toBottom: true }));
        log(`${pname(seat)} exiled a card face down with ${escapeHtml(ctx.srcName)}.`);
        return;
      }
      case 'playHideaway': {
        const seat = ctx.controller; if (!fxHuman(seat)) return;
        const src = cardByUid(ctx.srcUid) || (ctx.lki && ctx.lki[ctx.srcUid] && ctx.lki[ctx.srcUid].card);
        const hid = src && src.hideaway && cardByUid(src.hideaway);
        const f = hid && findCard(hid.uid);
        if (!hid || !f || f.zone !== 'exile') { toast(`${escapeHtml(ctx.srcName)} has no card exiled with it.`, 'info'); return; }
        if (op.cond && !fxCond(op.cond, ctx)) { toast(`${escapeHtml(ctx.srcName)}: the condition isn't met, so you can't play the exiled card.`, 'info'); return; }
        if (op.condText && !(await confirmDialog(ctx.srcName, `Only if ${escapeHtml(op.condText)}. Is that true right now?`, 'Yes'))) return;
        hid.faceDown = false;
        if (typesOf(hid).isLand) { moveCard(hid.uid, seat, 'battlefield', { silent: true }); log(`${pname(seat)} played ${nm(hid)} from exile.`); return; }
        await fxCast(hid, seat, { fromZone: 'exile', free: true });
        return;
      }
      case 'selfFromHand': {
        // Talon Gates: it goes from your hand onto the battlefield as the ability resolves, if it's still there (CR 400.7)
        const f = findCard(ctx.srcUid);
        if (!f || f.zone !== 'hand' || !isLocalSeat(f.seat)) return;
        moveCard(ctx.srcUid, f.seat, 'battlefield', { tapped: !!op.tapped, silent: true });
        log(`${pname(f.seat)} put ${nm(f.card)} onto the battlefield from ${f.seat === 'me' ? 'your' : 'their'} hand.`);
        return;
      }
      case 'putFromHand': {
        // Growth Spiral: "you may put a land card from your hand onto the battlefield" (not a land drop, CR 305.4)
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        ctx.found = [];
        const mvCap = op.mvMaxEv ? ((cardByUid(ctx.evUid) || {}).cmc || 0) : op.mvMax;
        const pool = P(seat).zones.hand.filter(x => fxMatches(x, op.filter) && (mvCap == null || (x.cmc || 0) <= mvCap));
        if (!pool.length) { if (fxHuman(seat)) toast(`You have no ${escapeHtml(op.filter)} card${op.mvMaxEv ? ` with mana value ${mvCap} or less` : ''} in your hand.`, 'info'); return; }
        // Ghalta: "any number of" (CR 107.1c): choose none, some or all
        if (op.any) {
          let uids;
          const cap = op.upTo != null ? Math.min(op.upTo, pool.length) : pool.length;
          if (fxHuman(seat)) uids = await fxPick({ title: `${ctx.srcName}: put ${op.upTo != null ? `up to ${op.upTo}` : 'any number of'} ${op.filter} cards onto the battlefield`, cards: pool.map(card => ({ card })), min: 0, max: cap, ok: 'Put them onto the battlefield' });
          else uids = pool.slice().sort((a, b) => (b.cmc || 0) - (a.cmc || 0)).slice(0, cap).map(x => x.uid);
          (uids || []).forEach(u => { const x = cardByUid(u); moveCard(u, seat, 'battlefield', { tapped: !!op.tapped, silent: true }); if (x) log(`${pname(seat)} put ${nm(x)} onto the battlefield from ${seat === 'me' ? 'your' : 'their'} hand.`); });
          ctx.found = (uids || []).slice();
          return;
        }
        let uid;
        if (fxHuman(seat)) { const got = await fxPick({ title: `${ctx.srcName}: put a ${op.filter} card onto the battlefield`, cards: pool.map(card => ({ card })), min: 1, max: 1, ok: 'Put it onto the battlefield' }); uid = got && got[0]; }
        else uid = pool.slice().sort((a, b) => (b.cmc || 0) - (a.cmc || 0))[0].uid;
        if (!uid) return;
        const x = cardByUid(uid);
        if (x && op.tagSrc) x._putBy = ctx.srcUid;
        moveCard(uid, seat, 'battlefield', { tapped: !!op.tapped, silent: true });
        if (x) log(`${pname(seat)} put ${nm(x)} onto the battlefield from ${seat === 'me' ? 'your' : 'their'} hand.`);
        ctx.found = [uid];
        return;
      }
      case 'graveToHand': {
        // Takenuma, Satyr Wayfinder: return a card of that kind (no target, chosen on resolution)
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const pool = P(seat).zones.graveyard.filter(x => fxMatches(x, op.filter) && (op.mvMax == null || (x.cmc || 0) <= op.mvMax));
        if (!pool.length) { log(`${pname(seat)} had no ${escapeHtml(op.filter)} card in ${seat === 'me' ? 'your' : 'their'} graveyard.`); return; }
        let uid;
        if (fxHuman(seat) && pool.length > 1) { const got = await fxPick({ title: `${ctx.srcName}: return a ${op.filter} card from your graveyard`, cards: pool.map(card => ({ card })), min: 1, max: 1, ok: 'Return it', allowCancel: false }); uid = got && got[0]; }
        else uid = pool.slice().sort((a, b) => (b.cmc || 0) - (a.cmc || 0))[0].uid;
        if (!uid) return;
        const x = cardByUid(uid);
        moveCard(uid, seat, op.dest === 'battlefield' ? 'battlefield' : 'hand', { tapped: !!op.tapped, silent: true });
        if (x) log(`${pname(seat)} returned ${nm(x)} from ${seat === 'me' ? 'your' : 'their'} graveyard to ${seat === 'me' ? 'your' : 'their'} ${op.dest === 'battlefield' ? 'battlefield' : 'hand'}.`);
        return;
      }
      case 'cmdToHand': {
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const cmd = P(seat).zones.command.slice();
        if (!cmd.length) { log(`${pname(seat)} has no commander in the command zone.`); return; }
        let uid = cmd[0].uid;
        if (cmd.length > 1 && fxHuman(seat)) { const got = await fxPick({ title: `${ctx.srcName}: which commander?`, cards: cmd.map(card => ({ card })), min: 1, max: 1, ok: 'Put it into your hand' }); if (!got || !got.length) return; uid = got[0]; }
        const x = cardByUid(uid);
        moveCard(uid, seat, 'hand', { silent: true });
        if (x) log(`${pname(seat)} put ${nm(x)} into ${seat === 'me' ? 'your' : 'their'} hand from the command zone.`);
        return;
      }
      case 'noGainTurn': {
        const p = P(ctx.controller); if (!p || !isLocalSeat(ctx.controller)) return;
        p.noGainTurn = state.turn; p.noGainScope = op.scope === 'all' ? 'all' : 'opp';
        log(op.scope === 'all' ? 'Players can\'t gain life this turn.' : `${pposs(ctx.controller, true)} opponents can't gain life this turn.`);
        fxDirty();
        return;
      }
      case 'nextCreaturePlus': {
        // a delayed trigger for this turn: the next creature spell you cast enters with an extra +1/+1 counter (CR 603.7)
        const p = P(ctx.controller); if (!p || !isLocalSeat(ctx.controller)) return;
        const cur = p.fxNextCrPlus && p.fxNextCrPlus.turn === state.turn ? p.fxNextCrPlus.n : 0;
        p.fxNextCrPlus = { turn: state.turn, n: cur + (op.n || 1) };
        log(`${pposs(ctx.controller, true)} next creature spell this turn enters with an additional +1/+1 counter.`);
        return;
      }
      case 'lifeLockTurn': {
        // Flare of Fortitude: life can't go up or down this turn, from damage, loss, gain or payment (CR 119.10)
        const p = P(ctx.controller); if (!p || !isLocalSeat(ctx.controller)) return;
        p.lifeLockTurn = state.turn;
        log(`${ctx.controller === 'me' ? 'Your' : pname(ctx.controller) + "'s"} life total can't change this turn.`);
        return;
      }
      case 'protectPlayer': {
        const p = P(ctx.controller); if (!p || !isLocalSeat(ctx.controller)) return;
        p.prot = { turn: state.turn, lifeLock: !!op.lifeLock };
        log(`${pname(ctx.controller)} ${ctx.controller === 'me' ? 'have' : 'has'} protection from everything until ${ctx.controller === 'me' ? 'your' : 'their'} next turn.`);
        fxDirty();
        return;
      }
      case 'sylvan': {
        // Sylvan Library (CR 121.6)
        const seat = ctx.controller; if (!isLocalSeat(seat) || !fxHuman(seat)) return;
        const yes = await confirmDialog(ctx.srcName, 'Draw two additional cards? Then choose two cards you drew this turn: put each back on top of your library, or pay 4 life to keep it.', 'Draw two');
        if (!yes) return;
        drawCard(seat, 2, { noCheckpoint: true });
        const drawn = P(seat).zones.hand.filter(x => x._drawnTurn === state.turn);
        if (!drawn.length) return;
        const two = drawn.length <= 2 ? drawn.map(x => x.uid) : await fxPick({ title: `${ctx.srcName}: choose two cards you drew this turn`, sub: 'For each one, you put it back on top of your library or pay 4 life.', cards: drawn.map(card => ({ card })), min: 2, max: 2, ok: 'Choose', allowCancel: false });
        const back = (await fxPick({ title: `${ctx.srcName}: which go back on top of your library?`, sub: 'You pay 4 life for each one you keep. The last one you pick ends up on top.', cards: (two || []).map(u => ({ card: cardByUid(u) })).filter(x => x.card), min: 0, max: (two || []).length, ok: 'Done', allowCancel: false })) || [];
        back.forEach(u => moveCard(u, seat, 'library', { silent: true, top: true }));
        const keep = (two || []).length - back.length;
        if (keep > 0) changeLife(seat, -4 * keep, { noCheckpoint: true });
        log(`${pname(seat)} put ${back.length} card${back.length === 1 ? '' : 's'} back on top and paid ${4 * keep} life.`);
        return;
      }
      case 'cumUpkeep': {
        // cumulative upkeep (CR 702.24a): add an age counter, then pay for each one or sacrifice it
        const c = cardByUid(ctx.srcUid); const seat = ctx.controller;
        if (!c || !isLocalSeat(seat)) return;
        c.counters.age = (c.counters.age || 0) + 1;
        const n = c.counters.age;
        let paid;
        if (op.pay.life) {
          const total = op.pay.life * n;
          paid = fxHuman(seat) ? await confirmDialog(ctx.srcName, `Pay ${total} life to keep ${escapeHtml(ctx.srcName)}? If you don't, you sacrifice it.`, `Pay ${total} life`) : P(seat).life > total + 5;
          if (paid) changeLife(seat, -total, { noCheckpoint: true });
        } else {
          const total = fxManaCount(String(op.pay.mana).toUpperCase()) * n;
          const sym = Array(n).fill(String(op.pay.mana).toUpperCase()).join('');
          if (fxHuman(seat)) { paid = await confirmDialog(ctx.srcName, `Pay ${sym} to keep ${escapeHtml(ctx.srcName)}? Tap the mana yourself. If you don't, you sacrifice it.`, `Pay ${sym}`); if (paid) log(`${pname(seat)} paid ${sym} for ${nm(c)}. Tap that much mana.`); }
          else { paid = fxCanPayAI(seat, total) && total <= 3; if (paid) { P(seat).zones.battlefield.filter(x => !x.tapped && typesOf(x).isLand).slice(0, total).forEach(x => { x.tapped = true; }); log(`${pname(seat)} paid ${sym} for ${nm(c)}.`); } }
        }
        if (!paid) { log(`${pname(seat)} didn't pay, so ${nm(c)} was sacrificed.`); await fxRunOp({ op: 'sacSelf' }, ctx); }
        return;
      }
      case 'monarch': fxSetMonarch(ctx.controller); return;
      case 'venture': await fxVenture(ctx.controller, !!op.undercity); return;
      case 'initiative': fxTakeInitiative(ctx.controller); return;
      case 'roomNote': advise(`${escapeHtml(op.room || 'Room')}: ${escapeHtml(op.text || '')} Do this by hand.`, 'info', '309.4c'); log(`${escapeHtml(op.room || 'Room')}: ${escapeHtml(op.text || '')}`); return;
      case 'dungeonDone': {
        const p = P(ctx.controller); if (!p) return;
        const nm2 = p.dungeon && DUNGEONS[p.dungeon.id] ? DUNGEONS[p.dungeon.id].name : 'the dungeon';
        p.dungeon = null; p.dungeonsDone = (p.dungeonsDone || 0) + 1;
        log(`${pname(ctx.controller)} completed ${nm2}.`);
        fxMpDungeon(ctx.controller);
        fxEvent('dungeonDone', { seat: ctx.controller });
        requestRender(); return;
      }
      case 'ringSac': { const r = state.fxRingSac && state.fxRingSac.turn === state.turn ? state.fxRingSac : (state.fxRingSac = { turn: state.turn, uids: [] }); if (op.uid && !r.uids.includes(op.uid)) r.uids.push(op.uid); const b = cardByUid(op.uid); if (b) log(`${nm(b)} will be sacrificed at end of combat.`); return; }
      case 'ringTempts': {
        // CR 701.54: you choose a creature you control as your Ring-bearer; the Ring gains its next ability (up to four)
        const seat = ctx.controller; const p = P(seat); if (!p || !isLocalSeat(seat)) return;
        p.ring = Math.min(4, (p.ring || 0) + 1);
        const mine = p.zones.battlefield.filter(x => !x.faceDown && typesOf(x).isCreature);
        let pickU = null;
        if (mine.length === 1) pickU = mine[0].uid;
        else if (mine.length > 1) {
          if (!fxHuman(seat)) { const cur = mine.find(x => x.uid === p.ringBearer); pickU = (cur || mine.slice().sort((x, y) => ((effectivePT(y) || {}).power || 0) - ((effectivePT(x) || {}).power || 0))[0]).uid; }
          else { const ch = await fxPick({ title: 'The Ring tempts you: choose your Ring-bearer', cards: mine.map(card => ({ card })), min: 1, max: 1, ok: 'Choose', allowCancel: false }); pickU = (ch && ch[0]) || (mine.find(x => x.uid === p.ringBearer) || mine[0]).uid; }
        }
        p.zones.battlefield.forEach(x => { if (x.ringBearer) delete x.ringBearer; });
        p.ringBearer = pickU; if (pickU) { const rb = cardByUid(pickU); if (rb) rb.ringBearer = true; }
        const lv = ['', 'it is legendary and creatures with greater power can\'t block it', 'whenever it attacks, you draw a card, then discard a card', 'a creature blocking it is sacrificed at end of combat', 'when it deals combat damage to a player, each opponent loses 3 life'];
        log(`The Ring tempts ${pname(seat)} (${p.ring} of 4)${pickU ? `: ${nm(cardByUid(pickU))} is the Ring-bearer` : ''}. New: ${lv[p.ring]}.`);
        fxEvent('ringTempts', { seat });
        if (pickU) fxEvent('ringBearer', { seat, uid: pickU });   // Call of the Ring: choosing a Ring-bearer (CR 701.54a)
        requestRender(); return;
      }
      case 'speedUp': { const p = P(ctx.controller); if (p && p.speed != null && p.speed < 4) { p.speed += 1; log(`${pposs(ctx.controller, true)} speed increased to ${p.speed}.`); if (p.speed === 4) advise(`${ctx.controller === 'me' ? 'Your' : escapeHtml(p.name) + "'s"} speed is 4: max speed abilities are on.`, 'info', '702.178'); requestRender(); } return; }
      case 'silencePlayer':
        for (const pl of fxPlayersOf(fxRef(op.who, ctx))) {
          state.fxSilenceP = (state.fxSilenceP || []).filter(x => x.turn === state.turn).concat([{ turn: state.turn, seat: pl.seat, name: ctx.srcName }]);
          if (!isLocalSeat(pl.seat)) fxRemote(pl, 'silenceYou', { by: String(ctx.srcName || '').slice(0, 80) });
          log(`${escapeHtml(ctx.srcName)}: ${pname(pl.seat)} can't cast spells this turn.`);
        }
        return;
      case 'untapAttacked': {
        let n = 0;
        Object.keys(state.players).forEach(s2 => { if (!isLocalSeat(s2) || !P(s2)) return; P(s2).zones.battlefield.forEach(x => { if (x.tapped && x._attackedTurn === state.turn && typesOf(x).isCreature) { setTapped(x, false); n++; } }); });
        log(`${escapeHtml(ctx.srcName)}: untapped ${n} creature${n === 1 ? '' : 's'} that attacked this turn.`);
        return;
      }
      case 'noAttacksTurn':
        state.fxNoAttack = { turn: state.turn, name: ctx.srcName };
        Object.values(state.players).forEach(pl => { if (pl.isRemote && pl.mpSeat != null) mpSend('fx', { to: pl.mpSeat, op: 'noAttacks', by: String(ctx.srcName || '').slice(0, 80) }); });
        log(`${escapeHtml(ctx.srcName)}: creatures can't attack this turn.`);
        requestRender();
        return;
      case 'silence':
        state.fxSilence = { turn: state.turn, seat: ctx.controller, name: ctx.srcName, nonCreature: !!op.nonCreature };
        Object.values(state.players).forEach(pl => { if (pl.isRemote && pl.mpSeat != null) mpSend('fx', { to: pl.mpSeat, op: 'silence', by: String(ctx.srcName || '').slice(0, 80), nc: op.nonCreature ? 1 : 0 }); });
        log(`${escapeHtml(ctx.srcName)}: ${pposs(ctx.controller, false)} opponents can't cast ${op.nonCreature ? 'noncreature ' : ''}spells this turn.`);
        return;
      case 'selvalaDraw': {
        // Selvala: checked as it resolves; only a creature with more power than every other creature counts
        const c = ctx.evUid && cardByUid(ctx.evUid);
        const f = c && findCard(c.uid);
        if (!c || !f || f.zone !== 'battlefield') return;
        const pw = (effectivePT(c) || {}).power;
        if (pw == null) return;
        const others = Object.values(state.players).flatMap(p => p.zones.battlefield).filter(o => o.uid !== c.uid && typesOf(o).isCreature);
        if (others.some(o => ((effectivePT(o) || {}).power || 0) >= pw)) { log(`${escapeHtml(ctx.srcName)}: ${nm(c)} doesn't have the greatest power, so no card is drawn.`); return; }
        if (!isLocalSeat(f.seat)) { fxRemote({ kind: 'player', seat: f.seat }, 'draw', { n: 1 }); log(`${escapeHtml(ctx.srcName)}: ${pname(f.seat)} may draw a card for ${nm(c)}.`); return; }
        if (fxHuman(f.seat) && !(await confirmDialog(ctx.srcName, `${c.name} has the greatest power. Draw a card?`, 'Draw'))) return;
        drawCard(f.seat, 1, { noCheckpoint: true });
        return;
      }
      case 'spreadCounters': {
        // Forgotten Ancient: move any number of its counters onto other creatures, one creature at a time
        const src = cardByUid(ctx.srcUid);
        const sf = src && findCard(src.uid);
        if (!src || !sf || sf.zone !== 'battlefield' || !fxHuman(ctx.controller)) return;
        while ((src.counters[op.kind] || 0) > 0) {
          const pool = Object.values(state.players).flatMap(p => p.zones.battlefield).filter(o => o.uid !== src.uid && typesOf(o).isCreature && !o.faceDown);
          if (!pool.length) return;
          const got = await fxPick({ title: `${nm(src)}: move ${op.kind} counters?`, sub: `It has ${src.counters[op.kind]}. Choose a creature, or none to stop.`, cards: pool.map(card => ({ card })), min: 0, max: 1, ok: 'Move counters', allowCancel: false });
          const to = got && got[0] && cardByUid(got[0]);
          if (!to) return;
          const have = src.counters[op.kind] || 0;
          const k = have === 1 ? 1 : await askNumber(`Move how many onto ${to.name}?`, have, 'Counters', 1, have);
          const n = Math.max(0, Math.min(have, parseInt(k, 10) || 0));
          if (!n) return;
          src.counters[op.kind] = have - n; if (!src.counters[op.kind]) delete src.counters[op.kind];
          const tf = findCard(to.uid);
          if (tf && !isLocalSeat(tf.seat)) fxRemote({ kind: 'card', uid: to.uid }, 'counters', { kind: op.kind, n });
          else fxCountersLocal(to, op.kind, n);
          log(`${pname(ctx.controller)} moved ${n} ${op.kind} counter${n === 1 ? '' : 's'} from ${nm(src)} onto ${nm(to)}.`);
          requestRender();
        }
        return;
      }
      case 'flashSorc':
        // Teferi, Time Raveler +1: until your next turn (CR 611.2b)
        if (P(ctx.controller)) { P(ctx.controller).flashSorc = state.turn; log(`${pname(ctx.controller)} may cast sorcery spells as though they had flash until their next turn.`); }
        return;
      case 'flashTurn':
        if (P(ctx.controller)) P(ctx.controller).flashTurn = state.turn;
        log(`${escapeHtml(ctx.srcName)}: ${pname(ctx.controller)} may cast spells as though they had flash this turn.`);
        return;
      case 'uncounterTurn':
        if (P(ctx.controller)) P(ctx.controller).eotUncounter = state.turn;
        log(`${escapeHtml(ctx.srcName)}: spells ${ctx.controller === 'me' ? 'you control' : 'of ' + pname(ctx.controller)} can't be countered this turn.`);
        return;
      case 'uncounterNext':
        if (P(ctx.controller)) P(ctx.controller).nextUncounter = state.turn;
        log(`${escapeHtml(ctx.srcName)}: the next spell ${ctx.controller === 'me' ? 'you cast' : pname(ctx.controller) + ' casts'} this turn can't be countered.`);
        return;
      case 'hexFromTurn': {
        const seat = ctx.controller; if (!P(seat)) return;
        const colors = String(op.colors || '').replace(/[^WUBRG]/g, '');
        P(seat).hexFrom = { turn: state.turn, colors, all: !!op.all };
        if (seat === 'me') mpSend('fx', { op: 'hexFrom', c: colors, a: op.all ? 1 : 0 });
        const W = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' };
        if (op.all) { log(`${escapeHtml(ctx.srcName)}: ${seat === 'me' ? 'you and permanents you control have' : pname(seat) + ' and their permanents have'} hexproof until end of turn.`); return; }
        log(`${escapeHtml(ctx.srcName)}: ${seat === 'me' ? 'you and permanents you control have' : pname(seat) + ' and their permanents have'} hexproof from ${[...colors].map(k => W[k]).join(' and from ')} until end of turn.`);
        return;
      }
      case 'groundNoBlock':
        state.groundNoBlockTurn = state.turn;
        Object.values(state.players).forEach(pl => { if (pl.isRemote && pl.mpSeat != null) mpSend('fx', { to: pl.mpSeat, op: 'groundNoBlock' }); });
        log(`${escapeHtml(ctx.srcName)}: creatures without flying can't block this turn.`);
        return;
      case 'grantFlashbackAll': {
        // Past in Flames: the instant and sorcery cards in the graveyard as it resolves gain flashback this turn (CR 611.2c, 702.34)
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const got = P(seat).zones.graveyard.filter(c => { const t = typesOf(c); return (op.kinds || []).some(k => k === 'instant' ? t.isInstant : k === 'sorcery' ? t.isSorcery : false); });
        got.forEach(c => { c.fbGrantTurn = state.turn; });
        log(`${escapeHtml(ctx.srcName)}: ${got.length} instant and sorcery card${got.length === 1 ? '' : 's'} in ${pposs(seat)} graveyard ${got.length === 1 ? 'has' : 'have'} flashback until end of turn, each for its own mana cost.`);
        requestRender(); return;
      }
      case 'grantFlashback': {
        // Snapcaster Mage: the card has flashback this turn, for its own mana cost (CR 702.34)
        for (const o of fxRef(op.to, ctx)) { const f = o.kind === 'card' ? findCard(o.uid) : null; if (!f || f.zone !== 'graveyard') continue; f.card.fbGrantTurn = state.turn; log(`${nm(f.card)} has flashback until end of turn${faceOf(f.card).manaCost ? ', for ' + escapeHtml(String(faceOf(f.card).manaCost)) : ''}.`); }
        requestRender(); return;
      }
      case 'noPrevent':
        state.fxNoPrevTurn = state.turn;
        Object.values(state.players).forEach(pl => { if (pl.isRemote && pl.mpSeat != null) mpSend('fx', { to: pl.mpSeat, op: 'noPrev' }); });
        log(`${escapeHtml(ctx.srcName)}: damage can't be prevented this turn.`);
        return;
      case 'palmShield': {
        // Deflecting Palm, Circles of Protection: the player picks a source as this resolves; its next damage to them this turn is prevented
        const seat = ctx.controller; const p = P(seat); if (!p) return;
        const colorL = op.color && ({ white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' })[op.color];
        const fitsC = (c) => { if (!op.color) return true; if (op.color === 'artifact') return typesOf(c).isArtifact; const v = faceOf(c).colors || c.colors || ''; return (Array.isArray(v) ? v.join('') : String(v)).includes(colorL); };
        const pool = [];
        state.stack.forEach(it => { if (it && it.card && it.card.uid !== ctx.srcUid && fitsC(it.card)) pool.push({ card: it.card, seat: it.controller }); });
        state.seats.forEach(k => { const q = P(k); if (!q || q.eliminated) return; q.zones.battlefield.forEach(c => { if (fitsC(c)) pool.push({ card: c, seat: k }); }); });
        if (!pool.length) { log(`${escapeHtml(ctx.srcName)}: there is no ${op.color ? op.color + ' ' : ''}source to choose.`); return; }
        let pickUid = null;
        if (fxHuman(seat)) { const got = await fxPick({ title: `${ctx.srcName}: choose a ${op.color ? op.color + ' ' : ''}source`, cards: pool.map(x => ({ card: x.card })), min: 1, max: 1, ok: 'Choose', allowCancel: false }); pickUid = got && got[0]; }
        else { const opp = pool.filter(x => x.seat !== seat); const best = (opp.length ? opp : pool).slice().sort((x, y) => ((+y.card.power || 0) - (+x.card.power || 0)))[0]; pickUid = best && best.card.uid; }
        const ch = pool.find(x => x.card.uid === pickUid); if (!ch) return;
        p.palmShield = { turn: state.turn, src: ch.card.uid, srcName: ch.card.name, srcSeat: ch.seat, by: ctx.srcName, palmUid: ctx.srcUid, reflect: !!op.reflect };
        log(`${escapeHtml(ctx.srcName)}: the next damage ${nm(ch.card)} would deal to ${pname(seat)} this turn will be prevented${op.reflect ? ' and dealt back to its controller' : ''}.`);
        requestRender(); return;
      }
      case 'fogYou':
        // Inkshield, Holy Day for one player: combat damage to this player is prevented this turn (CR 615)
        P(ctx.controller).fogYou = { turn: state.turn, each: op.each || null, src: ctx.srcName };
        log(`${ctx.srcName}: all combat damage that would be dealt to ${pname(ctx.controller) === 'You' ? 'you' : pname(ctx.controller)} this turn will be prevented.`);
        return;
      case 'haze':
        // Obscuring Haze: damage from creatures this player's opponents control is prevented this turn (combat and otherwise)
        P(ctx.controller).hazeTurn = state.turn;
        Object.values(state.players).forEach(pl => { if (pl.isRemote && pl.mpSeat != null) mpSend('fx', { to: pl.mpSeat, op: 'haze' }); });
        log(`${escapeHtml(ctx.srcName)}: all damage that would be dealt this turn by creatures ${ctx.controller === 'me' ? 'your' : `${pname(ctx.controller)}'s`} opponents control is prevented.`);
        return;
      case 'fog':
        { const had = state.fogTurn === state.turn && !(state.fogExcept && state.fogExcept.turn === state.turn);
          state.fogTurn = state.turn;
          if (!op.except) state.fogExcept = null; else if (!had) state.fogExcept = { turn: state.turn, sub: String(op.except).toLowerCase() }; }
        Object.values(state.players).forEach(pl => { if (pl.isRemote && pl.mpSeat != null) mpSend('fx', { to: pl.mpSeat, op: 'fog', ex: op.except || undefined }); });
        log(`${escapeHtml(ctx.srcName)}: all combat damage${op.except ? ' from non-' + escapeHtml(op.except) + ' creatures' : ''} is prevented this turn.`);
        return;
      case 'predation': {
        // Ezuri's Predation: a token for each creature the opponents control, then each token fights a different one of them
        const seat = ctx.controller;
        const foes = []; state.seats.forEach(k => { if (k === seat || !P(k) || P(k).eliminated) return; P(k).zones.battlefield.forEach(c => { if (typesOf(c).isCreature) foes.push(c.uid); }); });
        if (!foes.length) { log(`${escapeHtml(ctx.srcName)}: the opponents control no creatures.`); return; }
        const made = fxMakeTokens(op.def, foes.length, seat) || [];
        const toks = (Array.isArray(made) ? made : []).map(x => typeof x === 'string' ? cardByUid(x) : x).filter(Boolean);
        toks.forEach((t, i) => {
          const fu = foes[i]; const foe = fu && cardByUid(fu); const ff = foe && findCard(fu); const tf = findCard(t.uid);
          if (!foe || !ff || ff.zone !== 'battlefield' || !tf || tf.zone !== 'battlefield') return;
          const pt = Math.max(0, (effectivePT(t) || { power: 0 }).power), pf = Math.max(0, (effectivePT(foe) || { power: 0 }).power);
          fxDamage({ kind: 'card', uid: fu }, pt, Object.assign({}, ctx, { srcUid: t.uid }), typesOf(t));
          fxDamage({ kind: 'card', uid: t.uid }, pf, Object.assign({}, ctx, { srcUid: fu, controller: ff.seat }), typesOf(foe));
          log(`${nm(t)} fought ${nm(foe)}.`);
        });
        return;
      }
      case 'revealTop': {
        for (const pl of fxPlayersOf(fxRef(op.who, ctx))) {
          if (!isLocalSeat(pl.seat)) { fxRemote(pl, 'revealTop', { land: op.ifLand ? 1 : 0, by: ctx.srcName }); continue; }
          fxRevealTopLocal(pl.seat, !!op.ifLand, ctx.srcName);
        }
        return;
      }
      case 'topCard': {
        // look at or reveal the top card of a library, then put it where the card says (CR 401.5)
        for (const pl of fxPlayersOf(fxRef(op.who, ctx))) {
          if (!isLocalSeat(pl.seat)) {
            const id = 'k' + (state.nextUid++);
            state.fxTopAsk = state.fxTopAsk || {};
            state.fxTopAsk[id] = { seat: pl.seat, op, ctx: Object.assign({}, ctx) };
            fxRemote(pl, 'topCard', { id, by: ctx.srcName, look: op.look ? 1 : 0 });
            continue;
          }
          const top = P(pl.seat).zones.library[0];
          if (!top) { log(`${escapeHtml(ctx.srcName)}: ${pname(pl.seat)} has no cards in their library.`); continue; }
          ctx.topMv = top.isToken ? 0 : (faceOf(top).cmc != null ? faceOf(top).cmc : (top.cmc || 0));   // "its mana value" in a later sentence
          // Delver of Secrets: you may reveal it, and a match transforms the source (CR 701.28)
          if (op.revealIf && pl.seat === ctx.controller) {
            const hit = op.revealIf.kind.split(' or ').some(k => fxMatches(top, k.trim()));
            const go = hit && (fxHuman(pl.seat) ? await confirmDialog(escapeHtml(ctx.srcName), `The top card of your library is ${escapeHtml(top.name)}. Reveal it to transform ${escapeHtml(ctx.srcName)}?`, 'Reveal it') : true);
            if (!hit) log(`${escapeHtml(ctx.srcName)}: ${pname(pl.seat)} looked at the top card of their library.`);
            if (go) { log(`${pname(pl.seat)} revealed ${nm(top)} from the top of their library.`); const src = cardByUid(ctx.srcUid); const sf = src && findCard(src.uid); if (src && sf && sf.zone === 'battlefield' && isLocalSeat(fxCtrlOf(src.uid))) toggleFlip(src.uid); }
            continue;
          }
          await fxTopCardDo(pl.seat, top, op, ctx, (dest, tapped) => fxTopCardMove(pl.seat, top.uid, dest, tapped));
        }
        return;
      }
      case 'revealHand': {
        for (const pl of fxPlayersOf(fxRef(op.who, ctx))) {
          if (!isLocalSeat(pl.seat)) {
            const id = 'r' + (state.nextUid++);
            state.fxReveal = state.fxReveal || {};
            state.fxReveal[id] = { seat: pl.seat, choose: op.choose || null, look: !!op.look, ctx: Object.assign({}, ctx) };
            const ch = op.choose || {};
            fxRemote(pl, 'revealHand', { id, by: ctx.srcName, look: op.look ? 1 : 0, ch: op.choose ? 1 : 0, filter: ch.filter || '', mvMax: ch.mvMax, mvMin: ch.mvMin, dest: ch.dest || 'graveyard' });
            advise(`Waiting for ${pname(pl.seat)} to show their hand for ${escapeHtml(ctx.srcName)}.`, 'info');
            continue;
          }
          await fxRevealPick(pl.seat, P(pl.seat).zones.hand.slice(), op, ctx, (card, dest) => moveCard(card.uid, pl.seat, dest, { silent: true }));
        }
        return;
      }
      case 'regen':
        // CR 701.15: the next time it would be destroyed this turn, instead tap it, remove all damage, and remove it from combat.
        fxCardsOf(fxRef(op.to, ctx)).forEach(o => {
          const c = cardByUid(o.uid); if (!c) return;
          if (!isLocalSeat(fxCtrlOf(o.uid))) { fxRemote(o, 'flag', { flag: 'regen' }); return; }
          c.regen = (c.regen || 0) + 1;
          log(`${nm(c)} has a regeneration shield until end of turn.`);
        });
        return;
      case 'bottomDraw': {
        // Valakut Awakening: any number from hand to the bottom, then draw that many plus one
        const seat = ctx.controller; const p = P(seat); if (!p || !isLocalSeat(seat)) return;
        const hand = p.zones.hand.slice();
        let uids = [];
        if (hand.length && fxHuman(seat)) uids = (await fxPick({ title: 'Put any number of cards from your hand on the bottom of your library', sub: `Then you draw that many plus ${op.plus || 0}. The first one you pick goes in first.`, cards: hand.map(card => ({ card })), min: 0, max: hand.length, ok: 'Put on the bottom', allowCancel: false })) || [];
        else if (hand.length) { const lands = hand.filter(c => typesOf(c).isLand); if (lands.length > 2) uids = lands.slice(2).map(c => c.uid); }
        uids.forEach(u => moveCard(u, seat, 'library', { silent: true, toBottom: true }));
        log(`${pname(seat)} put ${uids.length} card${uids.length === 1 ? '' : 's'} from their hand on the bottom of their library.`);
        drawCard(seat, uids.length + (op.plus || 0), { noCheckpoint: true });
        return;
      }
      case 'scrollRack': {
        // Scroll Rack: exile any number from hand face down, put that many from the top into hand, then the exiled ones go on top in any order
        const seat = ctx.controller; const p = P(seat);
        if (!p || !isLocalSeat(seat)) return;
        const hand = p.zones.hand.slice();
        let uids = [];
        if (fxHuman(seat)) { if (hand.length) uids = (await fxPick({ title: `${escapeHtml(ctx.srcName)}: exile any number of cards from your hand face down`, sub: 'You get that many from the top of your library, then these go back on top in the order you choose.', cards: hand.map(card => ({ card })), min: 0, max: hand.length, ok: 'Exile' })) || []; }
        else uids = hand.filter(c => typesOf(c).isLand).slice(1).map(c => c.uid);
        const ex = uids.map(u => cardByUid(u)).filter(Boolean);
        ex.forEach(c => { moveCard(c.uid, seat, 'exile', { silent: true }); c.faceDown = true; });
        const n = ex.length;
        const lib = p.zones.library;
        const got = lib.slice(0, n);
        got.forEach(c => moveCard(c.uid, seat, 'hand', { silent: true }));
        let order = ex;
        if (ex.length > 1 && fxHuman(seat)) { const o = await fxPick({ title: 'Put them on top of your library in any order', sub: 'Pick them in order: the first you pick ends up on top.', cards: ex.map(card => ({ card })), min: ex.length, max: ex.length, ok: 'Put on top', allowCancel: false }); if (o && o.length === ex.length) order = o.map(u => ex.find(c => c.uid === u)).filter(Boolean); }
        order.slice().reverse().forEach(c => { c.faceDown = false; moveCard(c.uid, seat, 'library', { silent: true, top: true }); });
        log(`${pname(seat)} exiled ${n} card${n === 1 ? '' : 's'} from their hand face down, put ${got.length} from the top of their library into their hand, then put the exiled cards on top.`);
        requestRender(); return;
      }
      case 'putBack': {
        const n = fxAmount(op.amt, ctx) || 1;
        const seat = ctx.controller; const p = P(seat);
        if (!p || !isLocalSeat(seat)) return;
        const hand = p.zones.hand.slice();
        if (!hand.length) return false;   // "if you do": with no card to put back, you didn't (CR 608.2c)
        let uids;
        if (fxHuman(seat) && hand.length > n) uids = await fxPick({ title: `Put ${n === 1 ? 'a card' : n + ' cards'} from your hand on ${op.bottom ? 'the bottom' : 'top'} of your library`, sub: op.bottom ? 'They go under the rest of your library.' : 'The last one you pick ends up on top.', cards: hand.map(card => ({ card })), min: n, max: n, ok: 'Put back', allowCancel: false });
        else uids = hand.slice().sort((a, b) => (typesOf(b).isLand ? 1 : 0) - (typesOf(a).isLand ? 1 : 0)).slice(0, n).map(c => c.uid);
        (uids || []).forEach(u => moveCard(u, seat, 'library', op.bottom ? { silent: true, toBottom: true } : { silent: true, top: true }));
        log(`${pname(seat)} put ${(uids || []).length} card${(uids || []).length === 1 ? '' : 's'} on ${op.bottom ? 'the bottom' : 'top'} of their library.`);
        return;
      }
      case 'search': {
        const who = op.who ? fxPlayersOf(fxRef(op.who, ctx)) : [{ kind: 'player', seat: ctx.controller }];
        for (const o of who) {
          const spec = { filter: op.filter, mvMax: op.mvMaxAmt ? fxAmount(op.mvMaxAmt, ctx) : op.mvMax === 'X' ? (ctx.x || 0) : op.mvMax, mvMin: op.mvMinAmt ? fxAmount(op.mvMinAmt, ctx) : op.mvMin === 'X' ? (ctx.x || 0) : op.mvMin, powMax: op.powMax, powMin: op.powMin, touMax: op.touMax, touMin: op.touMin, basicType: op.basicType, alsoGrave: !!op.alsoGrave, costZeroOne: !!op.costZeroOne };
          if (op.shareType && isLocalSeat(o.seat)) {
            const TYPES = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'];
            const cnt = (t) => P(o.seat).zones.library.filter(x => fxMatches(x, 'basic ' + t.toLowerCase())).length;
            const avail = TYPES.filter(t => cnt(t) > 0).sort((a, b) => cnt(b) - cnt(a));
            if (!avail.length) { if (fxHuman(o.seat)) toast('There are no basic lands left in your library.', 'info'); continue; }
            let pick = avail[0];
            if (fxHuman(o.seat) && avail.length > 1) { const r = await ask({ title: `${ctx.srcName}: the two lands share which land type?`, fields: [{ key: 'v', type: 'select', label: 'Land type', options: avail, value: pick }] }); if (!r) continue; pick = avail.includes(r.v) ? r.v : pick; }
            spec.filter = 'basic ' + pick.toLowerCase();
          }
          const n = op.amt && op.amt.x ? (ctx.x || 0) : (fxAmount(op.amt, ctx) || 1);
          if (!isLocalSeat(o.seat)) { fxRemote(o, 'search', { filter: String(op.filter || '').slice(0, 60), mvMax: spec.mvMax, powMax: spec.powMax, powMin: spec.powMin, touMax: spec.touMax, touMin: spec.touMin, basic: op.basicType ? 1 : 0, dest: op.dest, tapped: op.tapped ? 1 : 0, n }); continue; }
          const got = await fxSearchLocal(o.seat, spec, op.dest, !!op.tapped, n, !!op.optional || n > 1, !!op.shuffleFirst);
          if (o.seat === ctx.controller) ctx.found = got;
        }
        return;
      }
      case 'shuffle': {
        if (!op.who) { if (isLocalSeat(ctx.controller)) shuffleLibrary(ctx.controller, true); return; }
        for (const pl of fxPlayersOf(fxRef(op.who, ctx))) { if (isLocalSeat(pl.seat)) shuffleLibrary(pl.seat, true); else fxRemote(pl, 'shuffleLib'); }
        return;
      }
      case 'exileTop': {
        if (op.who) {
          ctx.exiled = [];
          for (const o of fxPlayersOf(fxRef(op.who, ctx))) {
            const k = op.amt && op.amt.halfLib ? Math.ceil((P(o.seat).isRemote ? (P(o.seat).libraryCount || 0) : P(o.seat).zones.library.length) / 2) : op.amt ? Math.max(0, fxAmount(op.amt, ctx)) : 1;
            if (!isLocalSeat(o.seat)) { advise(`${escapeHtml(ctx.srcName)}: ${pname(o.seat)} exiles the top ${k === 1 ? 'card' : `${k} cards`} of their library${op.faceDown ? ' face down' : ''}. Ask them to do it${k === 1 ? ', and to hand it to you if you may play it' : ''}.`, 'info'); continue; }
            const tops = P(o.seat).zones.library.slice(0, k); if (!tops.length) continue;
            for (const top of tops) { ctx.exiled.push(top.uid); moveCard(top.uid, o.seat, 'exile', { silent: true }); if (op.faceDown) top.faceDown = true; }
            log(`${escapeHtml(ctx.srcName)}: ${pname(o.seat)} exiled ${tops.length === 1 ? `${op.faceDown ? 'the top card' : nm(tops[0])} from the top` : `the top ${tops.length} cards`} of ${o.seat === 'me' ? 'your' : 'their'} library.`);
          }
          return;
        }
        const lib = P(ctx.controller).zones.library, n = fxAmount(op.amt, ctx);
        ctx.exiled = lib.slice(0, n).map(c => c.uid);
        lib.slice(0, n).forEach(c => { moveCard(c.uid, ctx.controller, 'exile', { silent: true }); if (op.faceDown) c.faceDown = true; });
        // cards a permanent's ability exiles are "exiled with" it (CR 607.2a)
        { const sf = ctx.srcUid ? findCard(ctx.srcUid) : null; if (sf && sf.zone === 'battlefield' && isLocalSeat(sf.seat)) { sf.card.exiledWith = (sf.card.exiledWith || []).concat(ctx.exiled).slice(-60); ctx.exiled.forEach(u => { const x = cardByUid(u); if (x) x._exiledBy = sf.card.uid; }); } }
        log(`${pname(ctx.controller)} exiled the top ${n} card${n === 1 ? '' : 's'} of ${ctx.controller === 'me' ? 'your' : 'their'} library${op.faceDown ? ' face down' : ''}.`);
        return;
      }
      case 'exiledWithDump': {
        // Valakut Exploration: the cards still exiled with this permanent go to their owners' graveyards
        const src = cardByUid(ctx.srcUid); if (!src) return;
        const still = (src.exiledWith || []).map(u => findCard(u)).filter(f => f && f.zone === 'exile' && isLocalSeat(f.seat) && f.card._exiledBy === src.uid);
        still.forEach(f => moveCard(f.card.uid, f.seat, 'graveyard', { silent: true }));
        src.exiledWith = (src.exiledWith || []).filter(u => !still.some(f => f.card.uid === u));
        const n = still.length;
        if (n) log(`${escapeHtml(ctx.srcName)}: ${n} exiled card${n === 1 ? '' : 's'} went to the graveyard.`);
        if (n && op.dmgEachOpp) state.seats.filter(s => s !== ctx.controller && P(s) && !P(s).eliminated).forEach(s => fxDamage({ kind: 'player', seat: s }, n, ctx, typesOf(src)));
        return;
      }
      case 'winGame': fxWinGame(ctx.controller, ctx.srcName); return;
      case 'voidPlay': {
        // Dauthi Voidwalker: an exiled card an opponent owns with a void counter, free this turn
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const pool = [];
        Object.entries(state.players).forEach(([s, p]) => { if (s === seat || !isLocalSeat(s)) return; p.zones.exile.forEach(c => { if ((c.counters || {}).void > 0 && (c.owner || s) !== seat) pool.push(c); }); });
        const remote = Object.values(state.players).some(p => p.isRemote && p.zones.exile.some(c => (c.counters || {}).void > 0));
        if (!pool.length) { advise(remote ? `${escapeHtml(ctx.srcName)}: the card you choose is on your opponent's side. Ask them to hand it over, then play it without paying its mana cost.` : `${escapeHtml(ctx.srcName)}: no exiled card with a void counter to choose.`, 'info'); return; }
        let pick;
        if (fxHuman(seat)) { const got = await fxPick({ title: `${ctx.srcName}: choose a card with a void counter`, sub: 'You may play it this turn without paying its mana cost.', cards: pool.map(card => ({ card })), min: 1, max: 1, ok: 'Choose', allowCancel: false }); pick = got && got[0] ? cardByUid(got[0]) : null; }
        else pick = pool.slice().sort((a, b) => (b.cmc || 0) - (a.cmc || 0))[0];
        if (!pick) return;
        pick.playUntil = { turn: state.turn, seat, next: false, nextTurn: null, free: true };
        log(`${pname(seat)} chose ${nm(pick)}: they may play it this turn without paying its mana cost.`);
        if (seat === 'me') toast(`You may play ${escapeHtml(pick.name)} this turn for free. Open its owner's exile and right-click it.`, 'info');
        else if (!typesOf(pick).isLand && fxCanCast(pick, seat)) { delete pick.playUntil; await fxCast(pick, seat, { fromZone: 'exile', free: true }); }
        return;
      }
      case 'adNauseam': {
        // Ad Nauseam: reveal, put into hand, lose life equal to its mana value, as many times as you like
        const seat = ctx.controller; if (!isLocalSeat(seat)) return;
        const p = P(seat);
        for (let i = 0; i < 200 && p.zones.library.length && !state.gameOver && !p.eliminated; i++) {
          if (i > 0) {
            let go;
            if (fxHuman(seat)) go = await confirmDialog('Ad Nauseam', `You're at ${p.life} life with ${p.zones.library.length} cards in your library. Reveal another card?`, 'Reveal another');
            else go = p.life > 7 && p.zones.hand.length < 10;
            if (!go) break;
          }
          const c = p.zones.library[0];
          const mv = faceOf(c).cmc != null ? faceOf(c).cmc : (c.cmc || 0);
          moveCard(c.uid, seat, 'hand', { silent: true });
          log(`${pname(seat)} revealed ${nm(c)} (mana value ${mv}) and put it into ${seat === 'me' ? 'your' : 'their'} hand.`);
          if (mv > 0) { p.life -= mv; floatNumber(fxNodeOf({ kind: 'player', seat }), -mv); runSBA(); }
          requestRender();
        }
        return;
      }
      case 'transform': { const c = cardByUid(ctx.srcUid); if (c && isLocalSeat(fxCtrlOf(c.uid))) toggleFlip(c.uid); return; }
      case 'flickerTransform': {
        // exiled, then back as a new object with its back face up (CR 712.14)
        const f = findCard(ctx.srcUid); if (!f || f.zone !== 'battlefield' || !isLocalSeat(f.seat)) return;
        const c = f.card, owner = c.owner || f.seat;
        if (c.isToken || !(hasBackFace(c) || c.sid)) { moveCard(c.uid, owner, 'exile', { silent: true }); log(`${nm(c)} was exiled.`); return; }
        moveCard(c.uid, owner, 'exile', { silent: true });
        const x = cardByUid(c.uid); if (!x) return;
        x.flipped = true;
        moveCard(c.uid, ctx.controller && isLocalSeat(ctx.controller) ? ctx.controller : owner, 'battlefield', { silent: true });
        log(`${escapeHtml(c.name)} was exiled and returned transformed as <strong>${escapeHtml(faceOf(x).name || 'its back face')}</strong>.`);
        return;
      }
      case 'note': advise(escapeHtml(op.text || ''), 'info'); return;
      case 'manaAmt': {
        // Carpet of Flowers: "you may add x mana of any one color", once a turn; the table keeps no mana pool, so the amount is told to the player
        const n = fxAmount(op.amt, ctx), src = cardByUid(ctx.srcUid), seat = ctx.controller;
        if (!(n > 0)) { log(`${ctx.srcName}: X is 0, so no mana was added.`); return; }
        if (op.may && fxHuman(seat) && !(await confirmDialog(ctx.srcName, `Add ${n} mana of any one color now? You can do this once each turn.`, `Add ${n} mana`))) { log(`${pname(seat)} chose not to add mana with ${ctx.srcName} this phase.`); return; }
        if (src) src._manaTurn = state.turn;
        log(`${pname(seat)} ${seat === 'me' ? 'add' : 'adds'} ${n} mana of one color (${escapeHtml(ctx.srcName)}).`);
        if (fxHuman(seat)) toast(`Add ${n} mana of any one color to your mana for this phase.`);
        return;
      }
      case 'mana': if (!op.text) return;          // mana is paid by tapping lands at this table; a fixed amount is told to the player
      // falls through
      case 'manaNote': {                            // Frontier Siege: the table keeps no mana pool, so say what to add
        const src = cardByUid(ctx.srcUid); const mtxt = String(op.text || '').replace(/^add /, '').toUpperCase();
        log(`${pname(ctx.controller)} ${ctx.controller === 'me' ? 'add' : 'adds'} ${escapeHtml(mtxt)}${src ? ` (${nm(src)})` : ''}.`);
        if (fxHuman(ctx.controller)) toast(`Add ${escapeHtml(mtxt)} to your mana ${op.until ? 'until ' + escapeHtml(op.until) : 'for this phase'}.`);
        return;
      }
      case 'poison': {
        const n0 = op.toN ? op.toN : fxAmount(op.amt, ctx); if (!(n0 > 0)) return;
        for (const pl of fxPlayersOf(fxRef(op.who, ctx))) {
          // Vraska, Betrayal's Sting: "if they have fewer than nine, they get the difference"
          const have = P(pl.seat) ? ((P(pl.seat).counters || {}).poison || 0) : 0;
          const n = fxPlayerCounterAmount(op.toN ? op.toN - have : n0, ctx.controller, pl.seat);
          if (!(n > 0)) { if (have >= (op.toN || 0)) log(`${pname(pl.seat)} already ${pl.seat === 'me' ? 'have' : 'has'} ${have} poison counters.`); continue; }
          if (!isLocalSeat(pl.seat)) { fxRemote(pl, 'poison', { n }); continue; }
          const p = P(pl.seat); p.counters.poison = (p.counters.poison || 0) + n;
          log(`${pname(pl.seat)} ${pl.seat === 'me' ? 'get' : 'gets'} ${n} poison counter${n === 1 ? '' : 's'} (${p.counters.poison} in all).`);
        }
        runSBA();
        return;
      }
      default: return;
    }
  }
  // Ephemerate, Cloudshift: exile it, then it returns as a new object (CR 400.7). A token
  // that leaves the battlefield ceases to exist (CR 111.7), and a borrowed card goes home.
  function fxFlickerLocal(c, seat, tapped, toSeat) {
    const owner = c.owner || seat;
    if (c.borrowed) { moveCard(c.uid, owner, 'exile', { silent: true }); log(`${nm(c)} was exiled.`); return; }
    moveCard(c.uid, owner, 'exile', { silent: true });
    if (c.isToken) { log(`${nm(c)} was exiled and ceased to exist.`); return; }
    moveCard(c.uid, toSeat && isLocalSeat(toSeat) ? toSeat : owner, 'battlefield', { silent: true, tapped: !!tapped });
    log(`${nm(c)} was exiled and returned to the battlefield${tapped ? ' tapped' : ''}.`);
  }
  // Cascade (CR 702.85) and discover (CR 701.57): exile cards from the top until a nonland card
  // with a low enough mana value; you may cast it free. The rest go to the bottom in a random order.
  async function fxCascade(op, ctx) {
    const seat = ctx.controller, lib = P(seat).zones.library;
    const lim = op.discover ? (op.max || 0) : (op.mv || 0) - 1;
    const shown = [];
    let hit = null, guard = lib.length;
    while (lib.length && guard-- > 0) {
      const top = lib[0];
      moveCard(top.uid, seat, 'exile', { silent: true });
      shown.push(top);
      if (!typesOf(top).isLand && (top.cmc || 0) <= lim) { hit = top; break; }
    }
    const word = op.discover ? `Discover ${op.max}` : 'Cascade';
    log(`${escapeHtml(ctx.srcName)}: ${word} exiled ${shown.length} card${shown.length === 1 ? '' : 's'}${hit ? ` and found ${nm(hit)}` : ' and found nothing'}.`);
    let used = false;
    if (hit) {
      let cast;
      if (!fxHuman(seat)) cast = fxCanCast(hit, seat);
      else cast = await confirmDialog(`${word}: ${escapeHtml(hit.name)}`, `Cast ${escapeHtml(hit.name)} without paying its mana cost?${op.discover ? ' If you don\'t, it goes to your hand.' : ' If you don\'t, it goes to the bottom with the rest.'}`, 'Cast it free');
      if (cast) {
        const ok = typesOf(hit).isLand ? false : await fxCast(hit, seat, { fromZone: 'exile', free: true });
        if (ok) { used = true; log(`${pname(seat)} cast ${nm(hit)} without paying its mana cost.`); }
      }
      if (!used && op.discover) { moveCard(hit.uid, seat, 'hand', { silent: true }); log(`${pname(seat)} put ${seat === 'me' ? nm(hit) : 'the discovered card'} into their hand.`); used = true; }
    }
    const rest = shown.filter(c => !(used && hit && c.uid === hit.uid));
    for (let i = rest.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [rest[i], rest[j]] = [rest[j], rest[i]]; }
    rest.forEach(c => { const f = findCard(c.uid); if (f && f.zone === 'exile') moveCard(c.uid, seat, 'library', { silent: true, toBottom: true }); });
    if (rest.length) log(`${pname(seat)} put ${rest.length} card${rest.length === 1 ? '' : 's'} on the bottom of their library in a random order.`);
    requestRender();
  }
  // "reveal cards from the top of your library until you reveal a creature card" (CR 701.20): the card found goes
  // to your hand, the battlefield, or is cast free; the rest go to the bottom in a random order or to the graveyard
  async function fxRevealUntil(op, ctx) {
    const seat = ctx.controller; if (!isLocalSeat(seat)) return;
    const lib = P(seat).zones.library;
    const shown = [];
    let hit = null, guard = lib.length;
    while (lib.length && guard-- > 0) {
      const top = lib[0];
      moveCard(top.uid, seat, 'exile', { silent: true });
      shown.push(top);
      if (fxSpecOk(top, op.spec)) { hit = top; break; }
    }
    log(`${escapeHtml(ctx.srcName)}: ${pname(seat)} revealed ${shown.length ? shown.map(c => nm(c)).join(', ') : 'no cards'}${hit ? '' : `, and no ${escapeHtml(op.spec)} card`}.`);
    let used = false;
    if (hit) {
      if (op.dest === 'hand') { moveCard(hit.uid, seat, 'hand', { silent: true }); used = true; log(`${pname(seat)} put ${nm(hit)} into their hand.`); }
      else if (op.dest === 'battlefield') { moveCard(hit.uid, seat, 'battlefield', { silent: true, tapped: !!op.tapped }); used = true; log(`${pname(seat)} put ${nm(hit)} onto the battlefield${op.tapped ? ' tapped' : ''}.`); }
      else if (op.dest === 'cast') {
        const land = typesOf(hit).isLand;
        const go = land ? false : !fxHuman(seat) ? fxCanCast(hit, seat) : await confirmDialog(`${escapeHtml(ctx.srcName)}: ${escapeHtml(hit.name)}`, `Cast ${escapeHtml(hit.name)} without paying its mana cost? If you don't, it goes with the other revealed cards.`, 'Cast it free');
        if (go && await fxCast(hit, seat, { fromZone: 'exile', free: true })) { used = true; log(`${pname(seat)} cast ${nm(hit)} without paying its mana cost.`); }
      }
    }
    const rest = shown.filter(c => !(used && hit && c.uid === hit.uid)).filter(c => { const f = findCard(c.uid); return f && f.zone === 'exile'; });
    if (op.rest === 'graveyard') { rest.forEach(c => moveCard(c.uid, seat, 'graveyard', { silent: true })); if (rest.length) log(`${pname(seat)} put ${rest.length} revealed card${rest.length === 1 ? '' : 's'} into their graveyard.`); }
    else {
      for (let i = rest.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [rest[i], rest[j]] = [rest[j], rest[i]]; }
      rest.forEach(c => moveCard(c.uid, seat, 'library', { silent: true, toBottom: true }));
      if (rest.length) log(`${pname(seat)} put ${rest.length} card${rest.length === 1 ? '' : 's'} on the bottom of their library in a random order.`);
    }
    requestRender();
  }
  // Twincast, Reverberate: a copy of a spell goes on the stack above it (CR 707.10). It keeps the
  // spell's modes, X and targets; it isn't cast, so "whenever you cast" doesn't trigger.
  async function fxCopySpell(o, ctx) {
    const item = state.stack.find(s => s.card.uid === o.uid);
    if (!item) return;
    const src = item.card;
    let fx = item.fx && (item.fx.eff || item.fx.modes) ? item.fx : null;
    let newTargets = false;
    // a creature or other permanent spell with nothing to target (Reflections of Littjara): the copy becomes a token as it resolves (CR 707.10f)
    { const tp = typesOf(src); if (!item.ability && !tp.isInstant && !tp.isSorcery && !(item.fx && item.fx.auraTarget)) {
      const card = Object.assign(JSON.parse(JSON.stringify(src)), { uid: 'cp' + (state.nextUid++), owner: ctx.controller, isToken: true, isCopy: true, counters: {}, ptMod: { p: 0, t: 0 } });
      const it = { id: 's' + (state.nextUid++), card, controller: ctx.controller, at: fxNextAt() };
      if (item.fx) it.fx = Object.assign({}, item.fx, { srcUid: card.uid, copy: true, flashback: false, targets: [] });   // a kicked creature's copy is kicked too (CR 707.10)
      state.stack.push(it); ctx.copied = it;
      log(`${pname(ctx.controller)} copied ${nm(src)}. The copy goes on the stack and enters as a token.`);
      playAudioSound('spell_cast'); requestRender();
      return;
    } }
    if (!fx) {
      // another player's spell: this table can't see the targets they chose, so the copy chooses its own
      const sp = fxOf(src) && fxOf(src).spell;
      if (!sp || sp.status === 'manual' || sp.modal) { advise(`${escapeHtml(ctx.srcName)}: copy ${nm(src)} by hand. Its effect isn't automated here.`, 'info'); return; }
      fx = { eff: sp, targets: [], srcName: faceOf(src).name || src.name, x: 0 };
      newTargets = true;
    }
    const card = Object.assign({}, src, { uid: 'cp' + (state.nextUid++), owner: ctx.controller, isToken: true, isCopy: true, counters: {}, ptMod: { p: 0, t: 0 } });
    const copyFx = Object.assign({}, fx, { srcUid: item.ability ? fx.srcUid : card.uid, caster: null, copy: true, fromZone: null, flashback: false, targets: (fx.targets || []).map(a => a.slice()) });
    if (fx.modeTargets) copyFx.modeTargets = Object.fromEntries(Object.entries(fx.modeTargets).map(([k, v]) => [k, v.map(a => a.slice())]));
    if (copyFx.copy && ctx.newTargetsOp) newTargets = true;
    if (newTargets && (copyFx.eff.targets || []).length) {
      const tg = await fxChooseTargets(copyFx.eff, card, ctx.controller, 0);
      if (tg === null) { advise(`The copy of ${nm(src)} had no targets and wasn't made.`, 'info'); return; }
      copyFx.targets = tg;
    }
    const it = { id: 's' + (state.nextUid++), card, controller: ctx.controller, at: fxNextAt(), fx: copyFx };
    if (item.ability) { it.ability = true; it.trigger = !!item.trigger; card.isToken = false; card.name = 'Copy of ' + src.name; }
    state.stack.push(it);
    fxArrows(it);
    ctx.copied = it;
    log(`${pname(ctx.controller)} copied ${nm(src)}. The copy goes on the stack.`);
    playAudioSound('spell_cast');
    requestRender();
  }
  // Chaos Warp (CR 701.20): its owner shuffles it into their library, then reveals the top card; a permanent card goes onto the battlefield
  async function fxChaosLocal(card) {
    const owner = card.owner || 'me';
    const name = nm(card);
    moveCard(card.uid, owner, 'library', { silent: true });
    shuffleLibrary(owner, true);
    const top = P(owner).zones.library[0];
    if (!top) return `shuffled ${name} into ${owner === 'me' ? 'your' : 'their'} library. The library was empty after that.`;
    const t = typesOf(top);
    const perm = !(t.isInstant || t.isSorcery);
    if (perm) moveCard(top.uid, owner, 'battlefield', { silent: true });
    return `shuffled ${name} into ${owner === 'me' ? 'your' : 'their'} library and revealed ${nm(top)}${perm ? ', which went onto the battlefield' : ''}.`;
  }
  // manifest (CR 701.34): the top card of the library onto the battlefield face down as a 2/2
  function fxManifestLocal(seat) {
    const top = P(seat).zones.library[0];
    if (!top) return false;
    moveCard(top.uid, seat, 'battlefield', { silent: true, faceDown: true });
    top.faceDown = true; top.manifested = true;
    log(`${pname(seat)} manifested the top card of ${seat === 'me' ? 'your' : 'their'} library.`);
    return true;
  }
  // keywords that last until end of turn, or until a player's next turn (Elspeth, Storm Slayer)
  function fxTempKws(c) { return (c.eotKws || []).concat(c.ntKws && c.ntKws.kws ? c.ntKws.kws : [], c._cloneKws || [], c._permKws || []); }
  function fxEndNextTurnKws(seat) { Object.values(state.players).forEach(p => p.zones.battlefield.forEach(c => { if (c.goaded) { c.goaded = c.goaded.filter(g => !(g.by === seat && g.turn < state.turn)); if (!c.goaded.length) c.goaded = null; } if (c.ntKws && c.ntKws.seat === seat && c.ntKws.turn < state.turn) c.ntKws = null; })); }
  function fxPumpLocal(c, p, t, kws) {
    c.ptMod = { p: (c.ptMod.p || 0) + p, t: (c.ptMod.t || 0) + t };
    if (kws && kws.length) c.eotKws = [...new Set([...(c.eotKws || []), ...kws.filter(fxKwOk)])];
    const parts = [];
    if (p || t) parts.push(`${p >= 0 ? '+' : ''}${p}/${t >= 0 ? '+' : ''}${t}`);
    if (kws && kws.length) parts.push(kws.join(', '));
    log(`${nm(c)} gets ${parts.join(' and ')} until end of turn.`);
    const node = fxNodeOf({ kind: 'card', uid: c.uid });
    if (node && (p || t)) floatNumber(node, p || t, (p || t) > 0 ? 'gain' : 'damage');
    runSBA();
  }
  // Doubling Season, Parallel Lives, Hardened Scales (CR 614.1a, 616.1: the most counters for its controller)
  function fxReplStatics(seat) {
    const out = [];
    if (!FX || !P(seat)) return out;
    P(seat).zones.battlefield.forEach(p => { if (p.faceDown) return; const fx = fxOf(p); if (fx) fx.statics.forEach(s => { if (s.repl && s.status === 'auto') out.push(s.repl); }); });
    return out;
  }
  async function fxRiot(c, seat) {
    let haste = false;
    if (fxHuman(seat)) {
      const r = await ask({ title: `${escapeHtml(c.name)}: riot`, fields: [{ key: 'v', type: 'select', label: 'It enters with', options: ['A +1/+1 counter', 'Haste'], value: 'A +1/+1 counter' }] });
      haste = !!(r && r.v === 'Haste');
    } else haste = state.activeSeat === seat && !typesOf(c).hasHaste && MAIN_PHASES.includes(state.phase);
    const x = cardByUid(c.uid); if (!x) return;
    if (haste) { fxPumpLocal(x, 0, 0, ['haste']); log(`${nm(x)} entered with haste (riot).`); }
    else fxCountersLocal(x, '+1/+1', 1);
    requestRender();
  }
  // coven: you control three or more creatures with different powers
  function fxCoven(seat) {
    const pw = new Set();
    (P(seat) ? P(seat).zones.battlefield : []).forEach(c => { if (c.faceDown && !typesOf(c).isCreature) return; if (!typesOf(c).isCreature) return; const e = effectivePT(c); if (e) pw.add(e.power); });
    return pw.size >= 3;
  }
  // Courser of Kruphix, Mystic Forge, Bolas's Citadel (CR 401.5, 601.2): what you may do with the top of your library
  function fxTopPlay(seat) {
    const out = { look: false, reveal: false, lands: false, spells: [], payLife: false, srcs: [] };
    if (!FX || !P(seat) || !fxOn()) return out;
    P(seat).zones.battlefield.forEach(p => {
      const fx = !p.faceDown && fxOf(p); if (!fx) return;
      fx.statics.forEach(st => {
        const t = st.top; if (!t || st.status !== 'auto') return;
        if (t.coven && !fxCoven(seat)) return;   // Augur of Autumn: only with three creatures of different powers
        if (t.attached && !(p.attachedTo && (() => { const f = findCard(p.attachedTo); return f && f.zone === 'battlefield' && typesOf(f.card).isCreature; })())) return;   // The Reality Chip: only while attached to a creature
        if (t.look) out.look = true;
        if (t.reveal) out.reveal = true;
        if (t.lands) out.lands = true;
        if (Array.isArray(t.spells) && t.spells.includes('@chosen')) { if (p.chosen) out.spells.push({ kinds: ['chosen:' + String(p.chosen).toLowerCase()], payLife: false, src: p.name }); }
        else if (t.spells !== false && t.spells !== undefined) out.spells.push({ kinds: t.spells, payLife: !!t.payLife, src: p.name });
        out.srcs.push(p.name);
      });
    });
    return out;
  }
  function fxTopSpellOk(c, kinds) {
    if (!kinds) return true;
    const t = typesOf(c);
    const cols = faceOf(c).colors || c.colors || '';
    const colorless = !(Array.isArray(cols) ? cols.length : String(cols).replace(/[^WUBRG]/g, '').length);
    return kinds.some(k => /^chosen:/.test(k) ? (t.isCreature && fxMatches(c, k.slice(7))) : k === 'colorless' ? colorless : k === 'noncreature' ? !t.isCreature : k === 'nonland' ? true : k === 'historic' ? (t.isArtifact || /legendary|saga/i.test(faceOf(c).typeLine || c.typeLine || '')) : k === 'legendary' ? /legendary/i.test(faceOf(c).typeLine || c.typeLine || '') : !!t['is' + k[0].toUpperCase() + k.slice(1)]);
  }
  function fxTopItems(seat) {
    if (seat !== 'me') return [];
    const tp = fxTopPlay(seat);
    const top = P(seat).zones.library[0];
    if (!top || !(tp.look || tp.reveal || tp.lands || tp.spells.length)) return [];
    const items = [{ sep: true }];
    if (tp.look || tp.reveal || tp.lands || tp.spells.length) items.push({ label: `Look at the top card (${tp.srcs[0]})`, fn: () => openViewer(seat, 'library', { topN: 1 }) });
    const t = typesOf(top);
    if (t.isLand && tp.lands) items.push({ label: `Play ${top.name} from the top`, fn: () => {
      const p = me();
      if (!rulesGate(isMyTurn() && MAIN_PHASES.includes(state.phase) && state.stack.length === 0, 'Lands are played during your main phase with an empty stack.', '305.2')) return;
      if (!rulesGate(p.landsThisTurn < 1, "You've already played a land this turn.", '305.2')) return;
      checkpoint(`Play ${top.name}`); p.landsThisTurn++; moveCard(top.uid, 'me', 'battlefield');
    } });
    if (!t.isLand) {
      const way = tp.spells.find(w => fxTopSpellOk(top, w.kinds) && !w.payLife) || tp.spells.find(w => fxTopSpellOk(top, w.kinds));
      if (way) items.push({ label: way.payLife ? `Cast ${top.name} from the top for ${top.cmc || 0} life` : `Cast ${top.name} from the top`, fn: async () => {
        if (way.payLife) {
          const n = top.cmc || 0;
          if (me().life < n && !rulesGate(false, `You need ${n} life to pay for ${escapeHtml(top.name)}.`, '119.4')) return;
          const before = state.stack.length;
          await fxCastFrom(top, 'library', { free: true });
          if (state.stack.some(x => x.card && x.card.uid === top.uid) || state.stack.length > before) { changeLife('me', -n, { noCheckpoint: true }); log(`You paid ${n} life to cast ${nm(top)} (${escapeHtml(way.src)}).`); }
        } else await fxCastFrom(top, 'library', {});
      } });
    }
    return items;
  }
  function fxExtraLands(seat) {
    if (!FX || !P(seat) || !fxOn()) return 0;
    let n = 0;
    P(seat).zones.battlefield.forEach(p => { const fx = !p.faceDown && fxOf(p); if (fx) fx.statics.forEach(s => { if (s.extraLands && s.status === 'auto') n += s.extraLands; }); });
    // Rites of Flourishing: wherever it is, each player gets the extra land
    Object.values(state.players).forEach(pl => pl.zones.battlefield.forEach(p => { const fx = !p.faceDown && fxOf(p); if (fx) fx.statics.forEach(s => { if (s.extraLandsAll && s.status === 'auto') n += s.extraLandsAll; }); }));
    return n;
  }
  // Academy Manufactor: a Clue, Food or Treasure becomes one of each (CR 614.1a)
  function fxMakeTokens(def, n, seat, opts) {
    const w = String(def && def.name || '').toLowerCase();
    if (['clue', 'food', 'treasure'].includes(w) && fxReplStatics(seat).some(r => r.manufactor)) {
      const out = [];
      ['Clue', 'Food', 'Treasure'].forEach(k => { const got = createToken(FX_NAMED_TOKEN(k), n * fxTokenMult(seat), Object.assign({ seat }, opts)); (Array.isArray(got) ? got : []).forEach(x => out.push(x)); });
      return out;
    }
    // Xorn: one more Treasure each time you would create one or more (CR 614.1a)
    const reps = fxReplStatics(seat);
    const plus = w === 'treasure' && n > 0 ? reps.reduce((a, r) => a + (r.treasurePlus || 0), 0) : 0;
    // Ojer Taq, Deepest Foundation: creature tokens are tripled (CR 614.1a)
    let isCr = def && (/creature/i.test(String(def.typeLine || '')) || def.power != null);
    // Divine Visitation: creature tokens become that many of its tokens instead (CR 614.1a)
    { const as = isCr ? reps.find(r => r.creatureTokenAs) : null; if (as) { def = Object.assign({}, as.creatureTokenAs); isCr = true; } }
    const crMult = isCr ? reps.reduce((m, r) => m * (r.creatureTokenMult || 1), 1) : 1;
    const made = createToken(def, n * fxTokenMult(seat) * crMult + plus, Object.assign({ seat }, opts));
    // Peregrin Took: those tokens plus an additional Food
    const food = n > 0 ? reps.reduce((a, r) => a + (r.foodPlus || 0), 0) : 0;
    let all = made;
    if (food) { const f = createToken(FX_NAMED_TOKEN('Food'), food, Object.assign({ seat }, opts)); if (Array.isArray(made) && Array.isArray(f)) all = made.concat(f); }
    // Stridehangar Automaton: artifact tokens come with an additional 1/1 flying Thopter, once for the whole event
    const th = n > 0 && def && /artifact/i.test(String(def.typeLine || '')) ? reps.reduce((a, r) => a + (r.thopterPlus || 0), 0) : 0;
    if (th && Array.isArray(all) && all.length) {
      const t2 = createToken({ name: 'Thopter', typeLine: 'Token Artifact Creature — Thopter', power: 1, toughness: 1, oracle: 'Flying', colors: 'C' }, th, Object.assign({ seat }, opts));
      if (Array.isArray(t2)) all = all.concat(t2);
    }
    // Chatterfang: plus that many 1/1 green Squirrels, once for the whole event
    const sq = reps.reduce((a, r) => a + (r.squirrelPlus || 0), 0);
    if (sq && Array.isArray(all) && all.length) {
      const s2 = createToken({ name: 'Squirrel', typeLine: 'Token Creature — Squirrel', power: 1, toughness: 1, colors: 'G' }, all.length * sq, Object.assign({ seat }, opts));
      if (Array.isArray(s2)) all = all.concat(s2);
    }
    return all;
  }
  // replacement statics that reach every player (Primal Vigor)
  function fxReplStaticsAll() { const out = []; (state.seats || []).forEach(k => { if (P(k) && !P(k).eliminated) fxReplStatics(k).forEach(r => out.push(r)); }); return out; }
  function fxTokenMult(seat) { return fxReplStatics(seat).reduce((m, r) => m * (r.tokenMult || 1), 1) * fxReplStaticsAll().reduce((m, r) => m * (r.tokenMultAll || 1), 1); }
  function fxCounterAmount(c, kind, n) {
    const f = findCard(c.uid); if (!f || f.zone !== 'battlefield' || n <= 0) return n;
    const reps = fxReplStatics(f.seat);
    const isCr = /creature/i.test(faceOf(c).typeLine || c.typeLine || '');
    const isArt = /artifact/i.test(faceOf(c).typeLine || c.typeLine || '');
    if (kind === '+1/+1') reps.forEach(r => { if (r.plusOneAdd && (isCr || r.perm || (r.artCr && isArt))) n += r.plusOneAdd; });   // Kami of Whispered Hopes: any permanent
    if (kind === '+1/+1' && isCr) reps.forEach(r => { if (r.plusOneMult) n *= r.plusOneMult; });
    if (kind === '+1/+1' && isCr) fxReplStaticsAll().forEach(r => { if (r.plusOneMultAll) n *= r.plusOneMultAll; });
    reps.forEach(r => { if (r.counterMult) n *= r.counterMult; });
    // Lae'zel: counters you put on a creature or planeswalker you control get one more
    if (fxPutBy && fxPutBy === f.seat && (isCr || /planeswalker/i.test(faceOf(c).typeLine || c.typeLine || ''))) reps.forEach(r => { if (r.counterAddYou) n += r.counterAddYou; });
    // Innkeeper's Talent: counters its controller puts, on any permanent
    if (fxPutBy && P(fxPutBy)) fxReplStatics(fxPutBy).forEach(r => { if (r.counterMultYou) n *= r.counterMultYou; });
    // Vorinclex, Monstrous Raider: an opponent puts half that many, rounded down
    n = fxHalfForOpp(n, fxPutBy);
    return n;
  }
  function fxHalfForOpp(n, putter) {
    if (!putter || !P(putter)) return n;
    (state.seats || []).forEach(k => { if (k !== putter && P(k) && !P(k).eliminated) fxReplStatics(k).forEach(r => { if (r.counterHalfOpp) n = Math.floor(n / 2); }); });
    return n;
  }
  // counters put on a player (poison, energy, experience): Vorinclex doubles its controller's and halves an opponent's
  function fxPlayerCounterAmount(n, putter, toSeat) {
    if (!(n > 0) || !putter || !P(putter)) return n;
    if (toSeat && toSeat === putter) fxReplStatics(putter).forEach(r => { if (r.counterAddYou) n += r.counterAddYou; });   // Lae'zel: counters on yourself
    fxReplStatics(putter).forEach(r => { if (r.counterMultYou) n *= r.counterMultYou; });
    n = fxHalfForOpp(n, putter);
    // All Will Be One: each call is one player getting counters from this putter
    if (n > 0 && FX && isLocalSeat(putter)) fxEvent('counterPut', { putter, amt: n });
    return n;
  }
  function fxCountersLocal(c, kind, n) {
    n = fxCounterAmount(c, kind, n);
    if (kind === '+1/+1' && c.counters['-1/-1']) { const k = Math.min(n, c.counters['-1/-1']); c.counters['-1/-1'] -= k; n -= k; if (!c.counters['-1/-1']) delete c.counters['-1/-1']; }   // CR 704.5q
    else if (kind === '-1/-1' && c.counters['+1/+1']) { const k = Math.min(n, c.counters['+1/+1']); c.counters['+1/+1'] -= k; n -= k; if (!c.counters['+1/+1']) delete c.counters['+1/+1']; }
    if (n > 0) c.counters[kind] = (c.counters[kind] || 0) + n;
    log(`${nm(c)} got ${kind} counter${n === 1 ? '' : 's'}.`);
    // Midnight Clock: "when the twelfth glimmer counter is put on ~"
    if (n > 0 && FX) { const f = findCard(c.uid); if (f) fxEvent('counterAdded', { uid: c.uid, seat: f.seat, kind, before: c.counters[kind] - n, after: c.counters[kind], amt: n }); }
    if (n > 0 && FX) { const pb = fxPutBy || fxCtrlOf(c.uid); if (pb && isLocalSeat(pb)) fxEvent('counterPut', { putter: pb, amt: n }); }
    playAudioSound('counter');
    runSBA();
  }
  function fxGoadLocal(c, by) {
    const g = (c.goaded || []).filter(x => x.by !== by);
    g.push({ by, turn: state.turn });
    c.goaded = g; fxDirty(); requestRender();
    log(`${nm(c)} is goaded by ${pname(by)}: it attacks each combat if able, and a player other than ${pname(by)} if able.`);
  }
  function fxTapLocal(c, how) {
    if (how === 'untap') setTapped(c, false);
    else { setTapped(c, true); if (how === 'freeze') c._skipUntap = true; }
    log(`${nm(c)} ${how === 'untap' ? 'untapped' : how === 'freeze' ? "was tapped and won't untap next untap step" : 'was tapped'}.`);
  }
  // kind: "discard a land card", "discard a creature card": only cards of that type can be chosen
  let fxLastDiscNonland = 0;
  async function fxDiscardLocal(seat, n, random, kind) {
    fxLastDiscNonland = 0;
    const hand = P(seat).zones.hand;
    const typeOk = (c) => { if (!kind) return true; const t = typesOf(c); return kind.split(' or ').some(k => { k = k.trim(); if (k === 'nonland') return !t.isLand; const v = t['is' + k[0].toUpperCase() + k.slice(1)]; return v !== undefined ? !!v : new RegExp('\\b' + k + '\\b', 'i').test(fxTypeLine(c)); }); };
    const pool = hand.filter(typeOk);
    if (!pool.length || n <= 0) { if (kind && hand.length && n > 0) log(`${pname(seat)} has no ${escapeHtml(kind)} card to discard.`); return 0; }
    let uids;
    if (random) uids = pool.slice().sort(() => Math.random() - 0.5).slice(0, n).map(c => c.uid);
    else uids = await fxPlayerChooses(seat, pool.slice(), Math.min(n, pool.length), `Discard ${n === 1 ? (kind ? 'a ' + kind + ' card' : 'a card') : n + (kind ? ' ' + kind : '') + ' cards'}`, (a, b) => (typesOf(b).isLand ? 1 : 0) - (typesOf(a).isLand ? 1 : 0) || (a.cmc || 0) - (b.cmc || 0));
    fxLastDiscNonland = uids.filter(u => { const c = cardByUid(u); return c && !typesOf(c).isLand; }).length;
    uids.forEach(u => { const c = cardByUid(u); moveCard(u, seat, 'graveyard', { silent: true }); if (c) log(`${pname(seat)} discarded ${nm(c)}.`); });
    fxDiscarded(seat, uids);
    pulsePile(seat, 'graveyard');
    return uids.length;
  }
  function fxDiscardHandLocal(seat) {
    const hand = P(seat).zones.hand.slice();
    if (!hand.length) { log(`${pname(seat)} had no cards to discard.`); return 0; }
    hand.forEach(c => moveCard(c.uid, seat, 'graveyard', { silent: true }));
    log(`${pname(seat)} discarded ${seat === 'me' ? 'your' : 'their'} hand (${hand.length} card${hand.length === 1 ? '' : 's'}).`);
    fxDiscarded(seat, hand.map(c => c.uid));
    pulsePile(seat, 'graveyard');
    return hand.length;
  }
  async function fxDiscardOrLoseLocal(seat, life, by) {
    const hand = P(seat).zones.hand;
    let nonland = false;
    if (hand.length) {
      const before = new Set(P(seat).zones.graveyard.map(c => c.uid));
      // the computer keeps lands and pitches its cheapest spell only when losing the life would hurt more
      await fxDiscardLocal(seat, 1, false);
      const got = P(seat).zones.graveyard.filter(c => !before.has(c.uid));
      nonland = got.some(c => !typesOf(c).isLand);
    }
    if (!nonland) { P(seat).life -= life; log(`${pname(seat)} didn't discard a nonland card, so ${seat === 'me' ? 'you lose' : 'they lose'} ${life} life (${escapeHtml(by || '')}).`); floatNumber(fxNodeOf({ kind: 'player', seat }), -life); runSBA(); }
  }
  // sunburst (CR 702.44a): only a cast permanent gets counters, one for each color of mana spent. Mana is paid at the table,
  // so the caster says how many colors as they cast it, and it enters with the counters (a 0/0 must not die first)
  async function fxSunburstAsk(c, seat, name) {
    const kind = typesOf(c).isCreature || /creature/i.test(String(faceOf(c).typeLine || c.typeLine || '')) ? '+1/+1' : 'charge';
    const maxN = Math.min(5, Math.max(0, c.cmc || 0));
    if (!fxHuman(seat)) {
      const cols = new Set(); P(seat).zones.battlefield.forEach(o => { if (typesOf(o).isLand) String(o.colorIdentity || o.produces || '').replace(/[^WUBRG]/g, '').split('').forEach(x => cols.add(x)); });
      return Math.min(maxN, cols.size);
    }
    const v = await ask({ title: `${name}: sunburst`, message: `How many colors of mana (white, blue, black, red, green) are you spending to cast it? It enters with that many ${kind} counters.`, fields: [{ key: 'n', type: 'number', label: 'Colors spent', value: maxN, min: 0, max: maxN }], ok: 'Cast' });
    if (!v) return null;
    return Math.max(0, Math.min(maxN, parseInt(v.n, 10) || 0));
  }
  async function fxConvergeAsk(c, seat, name) {
    const maxN = Math.min(5, Math.max(0, c.cmc || 0));
    if (!fxHuman(seat)) {
      const cols = new Set(); P(seat).zones.battlefield.forEach(o => { if (typesOf(o).isLand && !o.tapped) String(o.colorIdentity || o.produces || '').replace(/[^WUBRG]/g, '').split('').forEach(x => cols.add(x)); });
      return Math.min(maxN, cols.size);
    }
    const v = await ask({ title: `${name}: converge`, message: 'How many colors of mana (white, blue, black, red, green) are you spending to cast it?', fields: [{ key: 'n', type: 'number', label: 'Colors spent', value: maxN, min: 0, max: maxN }], ok: 'Cast' });
    if (!v) return null;
    return Math.max(0, Math.min(maxN, parseInt(v.n, 10) || 0));
  }
  function fxSunburstEnter(c) {
    const n = c._wasCast ? (c._sunburstN || 0) : 0; delete c._sunburstN;
    if (!n) { log(`${nm(c)} enters with no sunburst counters${c._wasCast ? '' : " because it wasn't cast"}.`); return; }
    const kind = typesOf(c).isCreature ? '+1/+1' : 'charge';
    c.counters[kind] = (c.counters[kind] || 0) + fxCounterAmount(c, kind, n);
    log(`${nm(c)} entered with ${n} ${escapeHtml(kind)} counter${n === 1 ? '' : 's'} (sunburst).`);
  }
  // unleash (CR 702.98): "you may have this creature enter with a +1/+1 counter on it"
  async function fxUnleash(c, seat) {
    let yes = true;
    if (fxHuman(seat)) {
      const v = await ask({ title: `${nm(c)}: unleash`, message: 'You may have it enter with a +1/+1 counter on it. It can\'t block as long as it has a +1/+1 counter on it.', fields: [{ key: 'u', type: 'select', label: 'Unleash', options: [{ label: 'Enter with a +1/+1 counter', value: '1' }, { label: 'Enter without one', value: '0' }], value: '1' }], ok: 'OK' });
      yes = !!(v && v.u === '1');
    }
    const f = findCard(c.uid); if (!yes || !f || f.zone !== 'battlefield') return;
    c.counters['+1/+1'] = (c.counters['+1/+1'] || 0) + fxCounterAmount(c, '+1/+1', 1);
    log(`${nm(c)} entered with a +1/+1 counter (unleash), so it can't block while it has one.`);
    fxDirty();
  }
  // Braids, Arisen Nightmare: may this opponent sacrifice a permanent sharing a type with the one sacrificed? (true if they did)
  const FX_PERM_TYPES = ['artifact', 'creature', 'enchantment', 'land', 'planeswalker', 'battle'];
  async function fxShareSacLocal(seat, types, by) {
    const p = P(seat); if (!p) return false;
    const pool = p.zones.battlefield.filter(c => { const t = typesOf(c); return types.some(k => t['is' + k[0].toUpperCase() + k.slice(1)]); });
    if (!pool.length) return false;
    let uid = null;
    if (fxHuman(seat)) {
      const got = await fxPick({ title: `${by}: sacrifice a permanent that shares a type (${types.join(', ')}), or lose 2 life and let them draw`, cards: pool.map(card => ({ card })), min: 0, max: 1, ok: 'Sacrifice', allowCancel: true });
      uid = got && got[0] || null;
    } else {
      // the computer gives up a token, or anything when 2 life would be too much
      const cheap = pool.filter(c => c.isToken).sort(fxWorst)[0] || (p.life <= 6 ? pool.slice().sort(fxWorst)[0] : null);
      uid = cheap ? cheap.uid : null;
    }
    if (!uid) return false;
    const c = cardByUid(uid);
    moveCard(uid, (c && c.owner) || seat, 'graveyard', { silent: true }); if (c) { fxSacrificed(seat, c); log(`${pname(seat)} sacrificed ${nm(c)} (${escapeHtml(by)}).`); }
    return true;
  }
  // Liliana, Dreadhorde General -9: the player chooses a permanent they control of each permanent type and sacrifices the rest (CR 701.21)
  // Alexios: "can't be sacrificed" (CR 701.17)
  function fxNoSac(c) { try { return !!(c && typesOf(c).noSac); } catch (e) { return false; } }
  function fxVowBlocks(c, def) { if (c && def && (c.owner || 'me') === def && typesOf(c).noAtkOwner) return true; return !!(c && c.vowNoAtk && c.counters && c.counters.vow > 0 && c.vowNoAtk === def) || !!fxAtkUnless(c, def); }
  // Sea Serpent: "~ can't attack unless defending player controls an Island" (CR 508.1c). Returns the land type it needs, or null
  function fxAtkUnless(c, def) {
    if (!c || !FX || !fxOn() || c.faceDown) return null;
    const fo = fxOf(c); const st = fo && fo.statics.find(x => x.atkUnlessDef && x.status === 'auto'); if (!st) return null;
    const p = P(def); if (!p) return null;
    const want = String(st.atkUnlessDef).toLowerCase().replace(/s$/, '');
    return p.zones.battlefield.some(o => new RegExp(`\\b${want}s?\\b`).test(fxTypeLine(o).toLowerCase())) ? null : want;
  }
  // Archfiend of Depravity: keep up to N creatures, sacrifice the other creatures
  async function fxKeepNLocal(seat, n, by, upTo) {
    const p = P(seat); if (!p) return 0;
    const pool = p.zones.battlefield.filter(c => typesOf(c).isCreature);
    let keep;
    if (pool.length <= n && !upTo) keep = pool.map(c => c.uid);
    else if (fxHuman(seat)) { const got = await fxPick({ title: `${by}: choose ${upTo ? 'up to ' : ''}${n} creature${n === 1 ? '' : 's'} to keep`, sub: 'Every other creature you control is sacrificed.', cards: pool.map(card => ({ card })), min: upTo ? 0 : Math.min(n, pool.length), max: Math.min(n, pool.length), ok: 'Keep', allowCancel: false }); keep = got || pool.slice().sort((a, b) => fxWorst(b, a)).slice(0, n).map(c => c.uid); }
    else keep = pool.slice().sort((a, b) => fxWorst(b, a)).slice(0, n).map(c => c.uid);
    const ks = new Set(keep);
    const gone = pool.filter(c => !ks.has(c.uid));
    gone.forEach(c => { moveCard(c.uid, c.owner || seat, 'graveyard', { silent: true }); fxSacrificed(seat, c); });
    log(`${pname(seat)} kept ${ks.size} creature${ks.size === 1 ? '' : 's'} and sacrificed ${gone.length} (${escapeHtml(by)}).`);
    return gone.length;
  }
  async function fxKeepEachTypeLocal(seat, types, by, opt) {
    const p = P(seat); if (!p) return 0;
    const keep = new Set();
    for (const k of types) {
      const key = 'is' + k[0].toUpperCase() + k.slice(1);
      const pool = p.zones.battlefield.filter(c => typesOf(c)[key]);
      if (!pool.length) continue;
      let uid = null;
      if (pool.length === 1) uid = pool[0].uid;
      else if (fxHuman(seat)) { const got = await fxPick({ title: `${by}: choose ${/^[aeiou]/.test(k) ? 'an' : 'a'} ${k} to keep`, sub: 'Every permanent you don\'t choose for some type is sacrificed.', cards: pool.map(card => ({ card })), min: 1, max: 1, ok: 'Keep', allowCancel: false }); uid = got && got[0] || pool[0].uid; }
      else { const fresh = pool.filter(c => !keep.has(c.uid)); uid = (fresh.length ? fresh : pool).slice().sort((a, b) => fxWorst(b, a))[0].uid; }
      keep.add(uid);
    }
    // "sacrifices the rest" means the rest of the permanents of those types when the card names them (Promise of Loyalty)
    const ofTypes = (c) => types.some(k => typesOf(c)['is' + k[0].toUpperCase() + k.slice(1)]);
    const gone = p.zones.battlefield.filter(c => !keep.has(c.uid) && (!(opt && opt.only) || ofTypes(c)));
    if (opt && opt.counter) keep.forEach(u => { const c = p.zones.battlefield.find(x => x.uid === u); if (!c) return; c.counters = c.counters || {}; c.counters[opt.counter] = (c.counters[opt.counter] || 0) + 1; if (opt.vow && opt.caster) c.vowNoAtk = opt.caster; });
    gone.forEach(c => { moveCard(c.uid, c.owner || seat, 'graveyard', { silent: true }); fxSacrificed(seat, c); });
    log(`${pname(seat)} kept ${keep.size} permanent${keep.size === 1 ? '' : 's'} and sacrificed ${gone.length} (${escapeHtml(by)}).`);
    return gone.length;
  }
  // Torment of Hailfire: lose the life unless they sacrifice a nonland permanent or discard a card (the player chooses)
  async function fxPunishLocal(seat, life, by, how = { sacKind: 'nonland permanent', discard: true }) {
    const p = P(seat); if (!p) return;
    const sk = how.sacKind || '';
    const fits = c => { const t = typesOf(c); return sk === 'nonland permanent' ? !t.isLand : sk === 'creature' ? t.isCreature : sk === 'land' ? t.isLand : sk === 'artifact' ? t.isArtifact : sk === 'enchantment' ? t.isEnchantment : true; };
    const perms = sk ? p.zones.battlefield.filter(fits) : [];
    const opts = [{ label: `Lose ${life} life`, value: 'life' }];
    if (perms.length) opts.push({ label: `Sacrifice a${/^[aeiou]/.test(sk) ? 'n' : ''} ${sk}`, value: 'sac' });
    if (how.discard && p.zones.hand.length) opts.push({ label: 'Discard a card', value: 'discard' });
    const unlessTxt = [sk ? `sacrifice a${/^[aeiou]/.test(sk) ? 'n' : ''} ${sk}` : '', how.discard ? 'discard a card' : ''].filter(Boolean).join(' or ');
    let pick = 'life';
    if (opts.length > 1) {
      if (fxHuman(seat)) { const r = await ask({ title: `${by || 'Punisher'}: lose ${life} life unless you ${unlessTxt}`, ok: 'Choose', fields: [{ key: 'v', type: 'select', label: 'You choose', options: opts, value: opts[1].value }] }); pick = r && opts.some(o => o.value === r.v) ? r.v : 'life'; }
      else pick = p.life > life * 3 ? 'life' : (opts.find(o => o.value === 'discard') || opts.find(o => o.value === 'sac') || opts[0]).value;
    }
    if (pick === 'sac') await fxSacrificeLocal(seat, 1, sk, false);
    else if (pick === 'discard') await fxDiscardLocal(seat, 1, false);
    else { p.life -= life; log(`${pname(seat)} lost ${life} life (${escapeHtml(by || '')}).`); floatNumber(fxNodeOf({ kind: 'player', seat }), -life); runSBA(); }
  }
  // the graveyard goes under the library in a random order (Endurance)
  function fxGyToBottomLocal(seat) {
    const gy = P(seat).zones.graveyard.slice().sort(() => Math.random() - 0.5);
    gy.forEach(c => moveCard(c.uid, seat, 'library', { silent: true, toBottom: true }));
    log(`${pname(seat)} put ${gy.length} card${gy.length === 1 ? '' : 's'} from their graveyard on the bottom of their library.`);
  }
  function fxMillLocal(seat, n) {
    const lib = P(seat).zones.library;
    if (n > 0) fxStaticsWhere(st => st.millPlus && st.status === 'auto').filter(h => h.seat !== seat).forEach(h => { n += h.st.millPlus; log(`${nm(h.card)} adds ${h.st.millPlus} to ${pname(seat)}'s mill.`); });
    const names = [];
    const uids = [];
    for (let i = 0; i < n && lib.length; i++) { const c = lib[0]; names.push(c.name); uids.push(c.uid); moveCard(c.uid, seat, 'graveyard', { silent: true }); }
    if (names.length) log(`${pname(seat)} milled ${names.length}: ${names.map(x => `<strong>${escapeHtml(x)}</strong>`).join(', ')}.`);
    return uids;
  }
  async function fxSacrificeLocal(seat, n, kind, orDiscard, opts = {}) {
    const k = String(kind || 'permanent').replace(/s$/, '');
    // "sacrifice an artifact or creature": either kind will do
    const kOk = (c, kk) => {
      if (/ or /.test(kk) && !/^creature or planeswalker$/.test(kk)) return kk.split(' or ').some(x => kOk(c, x.trim().replace(/s$/, '')));
      return kOne(c, kk);
    };
    let pool = P(seat).zones.battlefield.filter(c => (!opts.exclude || c.uid !== opts.exclude) && !fxNoSac(c) && kOk(c, k));
    // Soul Shatter: only those with the greatest mana value among them qualify
    if (opts.greatestMv && pool.length) { const mvOf = (c) => +(faceOf(c).cmc != null ? faceOf(c).cmc : c.cmc) || 0; const top = Math.max(...pool.map(mvOf)); pool = pool.filter(c => mvOf(c) === top); }
    function kOne(c, k) {
      const t = typesOf(c);
      if (/creature or planeswalker/.test(k)) return t.isCreature || t.isPlaneswalker;
      if (k === 'attacking creature') return t.isCreature && state.attackers.has(c.uid);
      if (k === 'nonland permanent') return !t.isLand;
      if (k === 'permanent') return true;
      if (k === 'nontoken creature') return t.isCreature && !c.isToken;
      if (k === 'token') return !!c.isToken;
      if (k === 'creature token') return t.isCreature && !!c.isToken;   // Sheoldred's Edict
      const tk = t['is' + k[0].toUpperCase() + k.slice(1)];
      if (tk !== undefined) return tk;
      // Food, Clue, Treasure, Blood, Map: by subtype (CR 205.3g)
      return new RegExp('\\b' + k + '\\b', 'i').test(fxTypeLine(c));
    }
    if (!pool.length) { log(`${pname(seat)} has no ${escapeHtml(k)} to sacrifice.`); if (orDiscard) await fxDiscardLocal(seat, 1, false); return 0; }
    const uids = await fxPlayerChooses(seat, pool, Math.min(n, pool.length), `Sacrifice ${n === 1 ? (/^[aeiou]/i.test(String(k)) ? 'an' : 'a') : n} ${k}${n === 1 ? '' : 's'}`, fxWorst);
    uids.forEach(u => { const c = cardByUid(u); if (opts.out && c) { const pt = effectivePT(c); opts.out.power += pt ? Math.max(0, pt.power || 0) : 0; } moveCard(u, (c && c.owner) || seat, 'graveyard', { silent: true }); if (c) log(`${pname(seat)} sacrificed ${nm(c)}.`); fxSacrificed(seat, c); });
    return uids.length;
  }
  // "whenever a player sacrifices a permanent" (Mayhem Devil): one event per permanent (CR 701.17)
  function fxSacAllLocal(seat, kind, colored) {
    const p = P(seat); if (!p) return 0;
    const k = String(kind || '').replace(/ ?permanent$/, ''); const list = p.zones.battlefield.filter(c => !fxNoSac(c) && (!k || fxMatches(c, k)) && (!colored || (!c.faceDown && String(c.colors || '').replace(/[^WUBRG]/g, '').length > 0)));
    list.forEach(c => { moveCard(c.uid, c.owner || seat, 'graveyard'); fxSacrificed(seat, c); });
    if (list.length) log(`${pname(seat)} sacrificed ${list.length} permanent${list.length === 1 ? '' : 's'}.`);
    return list.length;
  }
  function fxTwisterLocal(seat, n) {
    const p = P(seat); if (!p) return;
    const hand = p.zones.hand.slice(), gy = p.zones.graveyard.slice();
    hand.concat(gy).forEach(c => moveCard(c.uid, seat, 'library', { silent: true }));
    shuffleLibrary(seat, true);
    { const yr = seat === 'me' ? 'your' : 'their'; log(`${pname(seat)} shuffled ${yr} hand (${hand.length}) and graveyard (${gy.length}) into ${yr} library.`); }
    drawCard(seat, n, { noCheckpoint: true });
  }
  function fxShuffleGraveLocal(seat) {
    const p = P(seat); if (!p) return;
    const n = p.zones.graveyard.length;
    p.zones.graveyard.slice().forEach(c => moveCard(c.uid, seat, 'library', { silent: true }));
    shuffleLibrary(seat, true);
    const yr = seat === 'me' ? 'your' : 'their';
    log(`${pname(seat)} shuffled ${yr} graveyard (${n} card${n === 1 ? '' : 's'}) into ${yr} library.`);
  }
  // devour N (CR 702.82): sacrifice any number of other creatures as it enters; it gets N +1/+1 counters for each
  async function fxDevour(c, seat, n) {
    if (!isLocalSeat(seat)) return;
    const others = P(seat).zones.battlefield.filter(o => o.uid !== c.uid && typesOf(o).isCreature);
    if (!others.length) return;
    let pick = [];
    if (fxHuman(seat)) pick = (await fxPick({ title: `Devour ${n}: sacrifice any number of other creatures. ${c.name} gets ${n} +1/+1 counter${n === 1 ? '' : 's'} for each one.`, cards: others.map(card => ({ card })), min: 0, max: others.length, ok: 'Sacrifice', allowCancel: false })) || [];
    else pick = others.filter(o => o.isToken && ((effectivePT(o) || {}).power || 0) <= 1).map(o => o.uid);
    let k = 0;
    pick.forEach(u => { const o = cardByUid(u); const f = o && findCard(u); if (!o || !f || f.zone !== 'battlefield' || f.seat !== seat) return; moveCard(u, o.owner || seat, 'graveyard', { silent: true }); fxSacrificed(seat, o); k++; });
    const x = cardByUid(c.uid);
    if (k && x) { x.counters['+1/+1'] = (x.counters['+1/+1'] || 0) + fxCounterAmount(x, '+1/+1', k * n); log(`${pname(seat)} sacrificed ${k} creature${k === 1 ? '' : 's'} to ${nm(x)}'s devour, so it enters with ${k * n} +1/+1 counter${k * n === 1 ? '' : 's'}.`); }
    else log(`${pname(seat)} devoured nothing with ${nm(c)}.`);
  }
  function fxSacrificed(seat, c) {
    const tok = !!(c && c.isToken);
    const sk = c ? (String(c.name || '').toLowerCase() + ' ' + String(faceOf(c).typeLine || c.typeLine || '').toLowerCase()).slice(0, 120) : '';
    if (c) c._sacTurn = state.turn;
    fxEvent('sacrifice', { seat, isToken: tok, sk, uid: c ? c.uid : null });
    if (seat === 'me' && state.mode === 'mp' && fxOn()) mpSend('fx', { op: 'sacd', tok: tok ? 1 : 0, sk, u: c && !tok ? String(c.uid) : null });
  }
  function fxDescribeOp(op) {
    if (op && op.op === 'putFromHand') return `put a${/^[aeiou]/.test(String(op.filter || 'card')) ? 'n' : ''} ${op.filter || 'card'} card${op.mvMaxEv ? ' with equal or lesser mana value' : ''} from your hand onto the battlefield`;
    const words = { draw: 'draw', tokens: 'create the token', search: 'search your library', shuffle: 'shuffle your library', sacrifice: 'sacrifice', destroy: 'destroy it', exile: 'exile it', bounce: 'return it to its owner\'s hand', toHand: 'return it to your hand', tap: 'tap it', untap: 'untap it', counters: 'put the counters on', pump: 'give the bonus', gainLife: 'gain the life', loseLife: 'make them lose life', mill: 'mill', discard: 'discard', reanimate: 'put it onto the battlefield', damage: 'deal the damage', scry: 'scry', surveil: 'surveil', flicker: 'exile it and return it to the battlefield', copyRetarget: 'choose new targets for the copy', copySpell: op.newTargets ? 'copy it and choose new targets for the copy' : 'copy it', copyToken: 'create the copy', proliferate: 'proliferate', control: 'gain control of it', payMana: `pay {${op.n}}` };
    return words[op.op] || 'do this';
  }
  const FX_TOP_DEST = { hand: 'into $ hand', graveyard: 'into $ graveyard', battlefield: 'onto the battlefield', bottom: 'on the bottom of $ library', exile: 'into exile' };
  function fxTopCardMove(seat, uid, dest, tapped) {
    const c = cardByUid(uid); const f = findCard(uid);
    if (!c || !f || f.zone !== 'library' || P(f.seat).zones.library[0] !== c) return false;
    if (dest === 'bottom') moveCard(uid, f.seat, 'library', { toBottom: true, silent: true });
    else if (dest === 'battlefield') moveCard(uid, f.seat, 'battlefield', { tapped: !!tapped, silent: true, force: true });
    else if (FX_TOP_DEST[dest]) moveCard(uid, f.seat, dest, { silent: true });
    else return false;
    return true;
  }
  // seat owns the library; the source's controller looks or sees it revealed, and makes any "may" choice
  async function fxTopCardDo(seat, top, op, ctx, move) {
    const chooser = ctx.controller, human = fxHuman(chooser);
    const own = seat === chooser;
    const whose = own ? (seat === 'me' ? 'your' : 'their') : pposs(seat, false);
    const src = escapeHtml(ctx.srcName);
    if (op.look) log(`${src}: ${pname(chooser)} looked at the top card of ${whose} library.`);
    else log(`${src}: ${pname(seat)} revealed ${nm(top)} from the top of ${seat === 'me' ? 'your' : 'their'} library.`);
    const steps = op.steps || [];
    if (!steps.length) {
      if (human) await fxPick({ title: `${ctx.srcName}: the top card of ${own ? 'your' : pname(seat) + "'s"} library`, sub: '', cards: [{ card: top }], min: 0, max: 0, ok: 'Done', allowCancel: false });
      return;
    }
    let moved = false, asked = false;
    for (const st of steps) {
      if (moved) break;
      if (st.cond && !fxSpecOk(top, st.cond)) continue;
      const where = (FX_TOP_DEST[st.dest] || st.dest).replace('$', own ? (seat === 'me' ? 'your' : 'their') : pname(seat) + "'s") + (st.tapped ? ' tapped' : '');
      if (st.may) {
        let yes;
        if (human) { asked = true; yes = await confirmDialog(ctx.srcName, `The top card of ${own ? 'your' : escapeHtml(pname(seat)) + "'s"} library is ${escapeHtml(top.name)}. Put it ${escapeHtml(where)}?`, 'Put it there'); }
        else yes = st.dest === 'hand' || st.dest === 'battlefield' || (st.dest === 'graveyard' ? !own || typesOf(top).isLand : !own);
        if (!yes) continue;
      }
      if (move(st.dest, st.tapped)) {
        moved = true;
        log(`${src}: ${op.look && (st.dest === 'bottom' || (st.dest === 'hand' && !st.cond)) ? 'the card' : nm(top)} was put ${escapeHtml(where)}.`);
      }
    }
    if (!moved && human && !asked) toast(`${src}: the top card is ${escapeHtml(top.name)}. It stays on top.`, 'info');
  }
  function fxRevealTopLocal(seat, landToHand, by) {
    const top = P(seat).zones.library[0];
    if (!top) { log(`${escapeHtml(by)}: ${pname(seat)} has no library to reveal.`); return; }
    const land = typesOf(top).isLand;
    log(`${escapeHtml(by)}: ${pname(seat)} revealed ${nm(top)} from the top of ${seat === 'me' ? 'your' : 'their'} library${land && landToHand ? ' and put it into ' + (seat === 'me' ? 'your' : 'their') + ' hand' : ''}.`);
    if (land && landToHand) moveCard(top.uid, seat, 'hand', { silent: true });
  }
  // Proliferate (CR 701.27): choose any number of permanents and players with counters; each gets one more of each kind.
  async function fxProliferate(ctx) {
    const seat = ctx.controller;
    const cards = [];
    Object.entries(state.players).forEach(([s, p]) => p.zones.battlefield.forEach(c => { if (c.counters && Object.values(c.counters).some(v => v > 0)) cards.push({ c, s }); }));
    const goodFor = (c, s) => { const ks = Object.keys(c.counters).filter(k => c.counters[k] > 0); const bad = ks.every(k => k === '-1/-1' || k === 'stun' || k === 'time'); return s === seat ? !bad : bad; };
    let chosen;
    if (fxHuman(seat) && cards.length) {
      const got = await fxPick({ title: `${ctx.srcName}: proliferate`, sub: 'Choose the permanents that get another counter of each kind they have. Players are done for you: opponents with poison get one more, and you get more energy or experience.', cards: cards.map(x => ({ card: x.c })), min: 0, max: cards.length, ok: 'Proliferate', allowCancel: false });
      chosen = cards.filter(x => (got || []).includes(x.c.uid));
    } else chosen = cards.filter(x => goodFor(x.c, x.s));
    chosen.forEach(({ c, s }) => Object.keys(c.counters).filter(k => c.counters[k] > 0).forEach(k => {
      if (isLocalSeat(s)) fxCountersLocal(c, k, 1);
      else fxRemote({ kind: 'card', uid: c.uid, seat: s }, 'counters', { kind: k, n: 1 });
    }));
    Object.entries(state.players).forEach(([s, p]) => {
      const cs = p.counters || {};
      if (s !== seat && cs.poison > 0) { if (isLocalSeat(s)) cs.poison++; else fxRemote({ kind: 'player', seat: s }, 'poison', { n: 1 }); if (FX) fxEvent('counterPut', { putter: seat, amt: 1 }); }
      if (s === seat) { let k2 = 0; ['energy', 'experience'].forEach(k => { if (cs[k] > 0) { cs[k]++; k2++; } }); if (k2 && FX) fxEvent('counterPut', { putter: seat, amt: k2 }); }
    });
    ctx.prolif = chosen.filter(x => x.s === seat).map(x => x.c.uid);
    log(`${pname(seat)} proliferated${chosen.length ? ': ' + chosen.map(x => nm(x.c)).join(', ') : ''}.`);
    runSBA();
    requestRender();
  }
  // speed (CR 702.179): starts at 1 with a "start your engines!" permanent; once on each of your turns an opponent's life loss raises it, up to 4
  function fxSpeedStart(seat, c) {
    const p = P(seat); if (!p || p.isRemote || p.speed != null || typeof fxOn !== 'function' || !fxOn()) return;
    if (!/start your engines/i.test(String((faceOf(c) || {}).oracle || c.oracle || ''))) return;
    p.speed = 1; log(`${pposs(seat, true)} speed is 1.`); requestRender();
  }
  function fxSpeedCheck(loser) {
    const a = state.activeSeat; if (!a || a === loser || typeof fxOn !== 'function' || !fxOn() || !isLocalSeat(a)) return;
    const p = P(a); if (!p || p.speed == null || p.speed >= 4 || p.speedTurn === state.turn) return;
    p.speedTurn = state.turn;
    fxPushAbility({ uid: 'speed', name: 'Speed', colors: '' }, a, { ops: [{ op: 'speedUp' }], text: 'Your speed increases by 1.', targets: [] }, [], { kindLabel: 'speed' });
  }
  // The monarch (CR 724): one player at a time; draws at their end step; combat damage takes it.
  function fxSetMonarch(seat) {
    if (!P(seat) || P(seat).monarch) return;
    Object.entries(state.players).forEach(([k, p]) => { p.monarch = k === seat; });
    const m = seat === 'me' ? state.mpMySeat : P(seat).mpSeat;
    Object.values(state.players).forEach(pl => { if (pl.isRemote && pl.mpSeat != null) mpSend('fx', { to: pl.mpSeat, op: 'monarch', m }); });
    log(`${pname(seat)} became the monarch.`);
    advise(`${seat === 'me' ? 'You are' : escapeHtml(P(seat).name) + ' is'} the monarch: draw a card at the beginning of ${seat === 'me' ? 'your' : 'their'} end step.`, 'info', '724.2');
    requestRender();
  }
  // Dungeons (CR 309, 701.49). Venturing moves your marker into a dungeon's top room or on to the next one;
  // each room's ability goes on the stack as you enter it (309.4c). Leaving the bottom room's ability completes the dungeon (309.6, 704.5t).
  var DUNGEONS = {
    lost: { name: 'Lost Mine of Phandelver', rooms: [
      ['Cave Entrance', 'Scry 1.', [1, 2]],
      ['Goblin Lair', 'Create a 1/1 red Goblin creature token.', [3, 4]],
      ['Mine Tunnels', 'Create a Treasure token.', [4, 5]],
      ['Storeroom', 'Put a +1/+1 counter on target creature.', [6]],
      ['Dark Pool', 'Each opponent loses 1 life and you gain 1 life.', [6]],
      ['Fungi Cavern', 'Target creature gets -4/-0 until your next turn.', [6]],
      ['Temple of Dumathoin', 'Draw a card.', []],
    ] },
    mage: { name: 'Dungeon of the Mad Mage', rooms: [
      ['Yawning Portal', 'You gain 1 life.', [1]],
      ['Dungeon Level', 'Scry 1.', [2, 3]],
      ['Goblin Bazaar', 'Create a Treasure token.', [4]],
      ['Twisted Caverns', "Target creature can't attack until your next turn.", [4]],
      ['Lost Level', 'Scry 2.', [5, 6]],
      ['Runestone Caverns', 'Exile the top two cards of your library. You may play them.', [7]],
      ["Muiral's Graveyard", 'Create two 1/1 black Skeleton creature tokens.', [7]],
      ['Deep Mines', 'Scry 3.', [8]],
      ["Mad Wizard's Lair", 'Draw three cards and reveal them. You may cast one of them without paying its mana cost.', []],
    ] },
    tomb: { name: 'Tomb of Annihilation', rooms: [
      ['Trapped Entry', 'Each player loses 1 life.', [1, 2]],
      ['Veils of Fear', 'Each player loses 2 life unless they discard a card.', [3]],
      ['Oubliette', 'Discard a card and sacrifice an artifact, a creature, and a land.', [4]],
      ['Sandfall Cell', 'Each player loses 2 life unless they sacrifice an artifact, a creature, or a land.', [4]],
      ['Cradle of the Death God', 'Create The Atropal, a legendary 4/4 black God Horror creature token with deathtouch.', []],
    ] },
    under: { name: 'Undercity', rooms: [
      ['Secret Entrance', 'Search your library for a basic land card, reveal it, put it into your hand, then shuffle.', [1, 2]],
      ['Forge', 'Put two +1/+1 counters on target creature.', [3, 4]],
      ['Lost Well', 'Scry 2.', [4, 5]],
      ['Trap!', 'Target player loses 5 life.', [6]],
      ['Arena', 'Goad target creature.', [6, 7]],
      ['Stash', 'Create a Treasure token.', [7]],
      ['Archives', 'Draw a card.', [8]],
      ['Catacombs', 'Create a 4/1 black Skeleton creature token with menace.', [8]],
      ['Throne of the Dead Three', 'Reveal the top ten cards of your library. Put a creature card from among them onto the battlefield with three +1/+1 counters on it. It gains hexproof until your next turn. Then shuffle.', []],
    ] },
  };
  // rooms whose text the effect reader doesn't cover: exact ops written here
  var DUNGEON_OPS = {
    'Cradle of the Death God': [{ op: 'tokens', amt: { n: 1 }, tapped: false, def: { name: 'The Atropal', power: 4, toughness: 4, colors: 'B', typeLine: 'Legendary Token Creature — God Horror', oracle: 'Deathtouch' } }],
  };
  function fxRoomEffect(id, i) {
    const D = DUNGEONS[id], r = D.rooms[i];
    if (DUNGEON_OPS[r[0]]) return { targets: [], ops: DUNGEON_OPS[r[0]], text: r[1], status: 'auto' };
    let e = null; try { e = FX && FX.analyze({ name: D.name, oracle: r[1], typeLine: 'Sorcery' }).spell; } catch (err) { e = null; }
    if (e && e.status === 'auto' && (e.ops || []).length) return { targets: e.targets || [], ops: e.ops, text: r[1], status: 'auto' };
    // not automated yet: the room still triggers and resolves, and tells its controller what to do by hand
    return { targets: [], ops: [{ op: 'roomNote', text: r[1], room: r[0] }], text: r[1], status: 'manual' };
  }
  async function fxPushRoom(seat, id, i) {
    const D = DUNGEONS[id], r = D.rooms[i];
    const eff = fxRoomEffect(id, i);
    const last = !r[2].length;
    const ops = last ? eff.ops.concat([{ op: 'dungeonDone', id }]) : eff.ops;
    const src = { uid: 'dungeon-' + seat, name: `${D.name}: ${r[0]}`, colors: '' };
    let tg = [];
    if (eff.targets.length) {
      tg = await fxChooseTargets(eff, src, seat, 0);
      if (tg === null) {
        advise(`${escapeHtml(r[0])} had no legal target, so its ability was removed.`, 'log', '603.3d');
        if (last) await fxRunOp({ op: 'dungeonDone', id }, { controller: seat, srcName: D.name, srcUid: src.uid });
        return;
      }
    }
    fxPushAbility(src, seat, { ops, text: r[1], targets: eff.targets }, tg, { kindLabel: 'room', isTrigger: true });
  }
  async function fxVenture(seat, undercity) {
    const p = P(seat); if (!p || !isLocalSeat(seat)) return;
    let d = p.dungeon && DUNGEONS[p.dungeon.id] ? p.dungeon : null;
    let room = 0;
    if (!d) {
      // "venture into the dungeon" can't choose Undercity (309.2a); "venture into Undercity" always does (701.49c)
      let id = undercity ? 'under' : 'lost';
      if (!undercity && fxHuman(seat)) {
        const r = await ask({ title: 'Venture into the dungeon', message: 'Choose a dungeon. You start in its top room, and that room\'s ability happens now.', fields: [{ key: 'd', label: 'Dungeon', type: 'select', options: ['lost', 'mage', 'tomb'].map(k => ({ label: DUNGEONS[k].name, value: k })), value: 'lost' }], ok: 'Enter' });
        if (r && ['lost', 'mage', 'tomb'].includes(r.d)) id = r.d;
      }
      d = p.dungeon = { id, room: 0 };
      log(`${pname(seat)} ${seat === 'me' ? 'enter' : 'enters'} ${DUNGEONS[id].name}.`);
    } else {
      // already in a dungeon: move on in that one, even when told to venture into Undercity (701.49c)
      const rooms = DUNGEONS[d.id].rooms, nx = rooms[d.room][2];
      if (!nx.length) return;
      room = nx[0];
      if (nx.length > 1 && fxHuman(seat)) {
        const r = await ask({ title: `${DUNGEONS[d.id].name}: choose the next room`, fields: [{ key: 'r', label: 'Room', type: 'select', options: nx.map(k => ({ label: `${rooms[k][0]}: ${rooms[k][1]}`, value: String(k) })), value: String(nx[0]) }], ok: 'Move' });
        if (r && nx.includes(+r.r)) room = +r.r;
      }
      d.room = room;
    }
    const rm = DUNGEONS[d.id].rooms[room];
    log(`${pname(seat)} ${seat === 'me' ? 'move' : 'moves'} into ${rm[0]} (${DUNGEONS[d.id].name}).`);
    fxMpDungeon(seat);
    requestRender();
    await fxPushRoom(seat, d.id, room);
  }
  function fxMpDungeon(seat) {
    const p = P(seat); if (!p) return;
    const m = seat === 'me' ? state.mpMySeat : p.mpSeat;
    Object.values(state.players).forEach(pl => { if (pl.isRemote && pl.mpSeat != null) mpSend('fx', { to: pl.mpSeat, op: 'dungeon', m, d: p.dungeon ? p.dungeon.id : null, r: p.dungeon ? p.dungeon.room : 0, n: p.dungeonsDone || 0, i: p.initiative ? 1 : 0 }); });
  }
  // The initiative (CR 725): one player at a time; taking it and each of that player's upkeeps venture into Undercity;
  // combat damage to that player hands it to the attacker.
  function fxTakeInitiative(seat) {
    if (!P(seat) || !isLocalSeat(seat)) return;
    Object.entries(state.players).forEach(([k, p]) => { p.initiative = k === seat; });
    log(`${pname(seat)} ${seat === 'me' ? 'take' : 'takes'} the initiative.`);
    advise(`${seat === 'me' ? 'You have' : escapeHtml(P(seat).name) + ' has'} the initiative: venture into Undercity now and at the beginning of each of ${seat === 'me' ? 'your' : 'their'} upkeeps. Deal combat damage to that player to take it.`, 'info', '725.2');
    fxMpDungeon(seat);
    fxEvent('initiativeTaken', { seat });
    fxPushAbility({ uid: 'initiative', name: 'The initiative', colors: '' }, seat, { ops: [{ op: 'venture', undercity: true }], text: 'Venture into Undercity.', targets: [] }, [], { kindLabel: 'trigger', isTrigger: true });
    requestRender();
  }
  // Threaten, Act of Treason, Zealous Conscripts: control changes, the card doesn't enter again (CR 110.2, 302.6).
  // a permanent's face as it travels to another player's table (Act of Treason, Wishclaw Talisman)
  function fxCardWire(f) { return { n: f.name, tl: f.typeLine, o: String(f.oracle || f.oracleText || '').slice(0, 1500), mc: f.manaCost || '', cmc: f.cmc || 0, p: f.power, t: f.toughness, l: f.loyalty, cl: f.colors || '', s: f.sid || null, img: f.img || null, c: f.counters, tp: f.tapped ? 1 : 0, k: f.isToken ? 1 : 0, cm: f.isCommander ? 1 : 0 }; }
  function fxGainControl(o, ctx, op) {
    const to = ctx.controller, eot = !!op.eot, un = !!op.untilNext;
    const loc = findCard(o.uid);
    if (!loc || loc.zone !== 'battlefield' || loc.seat === to || !isLocalSeat(to)) return;
    if (!isLocalSeat(loc.seat)) {
      const id = 'g' + (state.nextUid++);
      state.fxLend = state.fxLend || {};
      state.fxLend[id] = { seat: loc.seat, eot, un, untap: !!op.untap, haste: !!op.haste, turn: state.turn, aura: op.aura || null };
      fxRemote({ kind: 'card', uid: o.uid, seat: loc.seat }, 'lend', { id, eot: eot ? 1 : 0, by: ctx.srcName });
      advise(`Taking control of ${nm(loc.card)}…`, 'info');
      return;
    }
    const c = loc.card;
    P(loc.seat).zones.battlefield.splice(loc.index, 1);
    state.attackers.delete(c.uid); state.blocks.delete(c.uid);
    c.borrowed = { from: loc.seat, eot, un, turn: state.turn, aura: op.aura || null };
    c.sick = true;
    c.row = defaultRow(c);
    P(to).zones.battlefield.push(c);
    if (op.untap && c.tapped) { c.tapped = false; fxNoteUntap([c]); }
    log(`${pname(to)} gained control of ${nm(c)}${eot ? ' until end of turn' : un ? ' until the end of their next turn' : ''}.`);
    if (op.haste) fxPumpLocal(c, 0, 0, ['haste']);
    fxDirty(); requestRender();
  }
  // Borrowed permanents go home at end of turn (CR 514.2 ends "until end of turn" effects).
  function fxReturnBorrowed(all) {
    Object.entries(state.players).forEach(([seat, p]) => {
      if (p.isRemote) return;
      p.zones.battlefield.slice().forEach(c => {
        // "until the end of your next turn": the holder's turn that starts after the one it was taken in (CR 611.2)
        if (!c.borrowed || !(all || c.borrowed.eot || (c.borrowed.un && state.activeSeat === seat && state.turn > c.borrowed.turn))) return;
        fxGiveBack(c, p);
      });
    });
    fxDirty();
  }
  // a borrowed permanent goes back to the player it came from (an effect ended, or Control Magic left)
  // Homeward Path: "each player gains control of all creatures they own" (CR 108.4); this table gives back what it borrowed
  function fxHomewardLocal() {
    let n = 0;
    Object.entries(state.players).forEach(([seat, p]) => { if (p.isRemote) return; p.zones.battlefield.slice().forEach(c => { if (c.borrowed && typesOf(c).isCreature && (c.owner || c.borrowed.from) !== seat) { fxGiveBack(c, p); n++; } }); });
    if (n) { fxDirty(); requestRender(); }
    return n;
  }
  // hand a permanent to another player for good, keeping its owner the one who lends it (Alexios): a borrowed one goes back
  // to its owner, who passes it on (so each table always gets it from its owner)
  function fxPassControl(c, seat, to, haste) {
    const p = P(seat); const i = p.zones.battlefield.indexOf(c); if (i < 0) return;
    const b = c.borrowed;
    if (b && b.from === to) { fxGiveBack(c, p, { haste }); return; }
    if (b && b.remote) {
      p.zones.battlefield.splice(i, 1); delete c.borrowed;
      state.attackers.delete(c.uid); state.blocks.delete(c.uid);
      mpSend('fx', { to: P(b.from) ? P(b.from).mpSeat : null, op: 'giveBack', id: b.id, dest: 'battlefield', tp: c.tapped ? 1 : 0, c: c.counters, fwd: P(to) ? P(to).mpSeat : null, h: haste ? 1 : 0 });
      return;
    }
    if (b && !b.remote) { fxGiveBack(c, p, { quiet: true }); return fxPassControl(c, b.from, to, haste); }
    p.zones.battlefield.splice(i, 1);
    state.attackers.delete(c.uid); state.blocks.delete(c.uid);
    if (isLocalSeat(to)) { c.sick = true; c.row = defaultRow(c); c.borrowed = { from: seat, eot: false, turn: state.turn, remote: false }; P(to).zones.battlefield.push(c); if (haste) fxPumpLocal(c, 0, 0, ['haste']); return; }
    const id = 'g' + (state.nextUid++);
    state.fxLent = state.fxLent || {};
    state.fxLent[id] = { card: c, slot: to };
    mpSend('fx', { to: P(to).mpSeat, op: 'lent', id, given: 1, h: haste ? 1 : 0, card: fxCardWire(c) });
  }
  function fxGiveBack(c, p, opts = {}) {
    const b = c.borrowed;
    p.zones.battlefield.splice(p.zones.battlefield.indexOf(c), 1);
    delete c.borrowed;
    state.attackers.delete(c.uid); state.blocks.delete(c.uid);
    Object.values(state.players).forEach(q => q.zones.battlefield.forEach(x => { if (x.attachedTo === c.uid) x.attachedTo = null; }));
    if (b.remote) { mpSend('fx', { to: P(b.from) ? P(b.from).mpSeat : null, op: 'giveBack', id: b.id, dest: 'battlefield', tp: c.tapped ? 1 : 0, c: c.counters, h: opts.haste ? 1 : 0 }); }
    else if (P(b.from)) { c.sick = false; P(b.from).zones.battlefield.push(c); if (opts.haste) fxPumpLocal(c, 0, 0, ['haste']); }
    if (!opts.quiet) log(`${nm(c)} went back to ${pname(b.from)}.`);
  }
  function fxPlayableNow(c) {
    const u = c && c.playUntil;
    if (!u) return false;
    if (u.next && u.nextTurn == null && state.activeSeat === u.seat && state.turn > u.turn) u.nextTurn = state.turn;
    if (state.turn < u.turn) return false;
    if (u.forever) return true;
    if (u.endStep) return !u.ended;
    // "this turn", or "until the end of your next turn": every turn up to and including that one
    return u.next ? (u.nextTurn == null || state.turn <= u.nextTurn) : state.turn === u.turn;
  }
  function fxExileItems(c, seat, zone) {
    zone = zone || 'exile';
    // a foretold card: cast it for its foretell cost on a turn after the one it was foretold (CR 702.143a)
    if (zone === 'exile' && seat === 'me' && c.foretold) {
      if (state.turn <= c.foretold.turn) return [];
      return [{ label: `Cast it for its foretell cost (${c.foretold.cost})`, fn: () => { const fo = c.foretold; c.faceDown = false; log(`${pname('me')} cast a foretold card for ${escapeHtml(fo.cost)}. Tap that much mana.`); fxCastFrom(c, 'exile', { foretold: true }).then(() => { const f = findCard(c.uid); if (f && f.zone === 'exile') { c.faceDown = true; } else delete c.foretold; }); } }];
    }
    // a plotted card: cast it without paying its mana cost as a sorcery on a later turn (CR 702.170d)
    if (zone === 'exile' && seat === 'me' && c.plotted != null) {
      if (state.turn <= c.plotted) return [];
      return [{ label: 'Cast it without paying its mana cost (plotted)', fn: () => {
        if (!rulesGate(isMyTurn() && MAIN_PHASES.includes(state.phase) && state.stack.length === 0, 'A plotted card is cast as a sorcery: your main phase, with an empty stack.', '702.170d')) return;
        const was = c.plotted; delete c.plotted;
        fxCastFrom(c, 'exile', { free: true }).then(() => { const f = findCard(c.uid); if (f && f.zone === 'exile') c.plotted = was; });
      } }];
    }
    const vg = zone === 'exile' && !(c.playUntil && c.playUntil.seat === 'me' && fxPlayableNow(c)) ? fxValgaPerm(c) : null;
    if (vg) {
      if (typesOf(c).isLand) return [{ label: `Play this land (${vg.name})`, fn: () => {
        const p = me();
        if (!rulesGate(isMyTurn() && MAIN_PHASES.includes(state.phase) && state.stack.length === 0, 'Lands are played during your main phase with an empty stack.', '305.2')) return;
        if (!rulesGate(p.landsThisTurn < 1, "You've already played a land this turn.", '305.2')) return;
        checkpoint(`Play ${c.name}`); p.landsThisTurn++; moveCard(c.uid, 'me', 'battlefield');
      } }];
      const n = c.cmc || 0;
      return [{ label: `Cast it for ${n} life (${vg.name})`, fn: async () => {
        if (me().life < n && !rulesGate(false, `You need ${n} life to cast ${escapeHtml(c.name)} this way.`, '119.4')) return;
        const before = state.stack.length;
        await fxCastFrom(c, 'exile', { free: true });
        if (state.stack.some(x => x.card && x.card.uid === c.uid) || state.stack.length > before) { changeLife('me', -n, { noCheckpoint: true }); log(`You paid ${n} life to cast ${nm(c)} (${escapeHtml(vg.name)}).`); }
      } }];
    }
    if (!(seat === 'me' || (c.playUntil && c.playUntil.seat === 'me')) || !fxPlayableNow(c)) return [];
    if ((c.playUntil.zone || 'exile') !== zone) return [];
    if (typesOf(c).isLand && c.playUntil && c.playUntil.castOnly) return [];
    if (typesOf(c).isLand) return [{ label: 'Play this land', fn: () => {
      const p = me();
      if (!rulesGate(isMyTurn() && MAIN_PHASES.includes(state.phase) && state.stack.length === 0, 'Lands are played during your main phase with an empty stack.', '305.2')) return;
      if (!rulesGate(p.landsThisTurn < 1, "You've already played a land this turn.", '305.2')) return;
      checkpoint(`Play ${c.name}`); p.landsThisTurn++; delete c.playUntil; moveCard(c.uid, 'me', 'battlefield');
    } }];
    const free = !!(c.playUntil && c.playUntil.free);
    if (c.playUntil && c.playUntil.airbend) return [{ label: 'Cast it for {2} (airbent)', fn: () => { const was = c.playUntil; delete c.playUntil; log(`${pname('me')} cast ${nm(c)} for {2} (airbent). Tap that much mana.`); fxCastFrom(c, zone, { free: true }).then(() => { const f = findCard(c.uid); if (f && f.zone === zone) c.playUntil = was; }); } }];
    if (c.playUntil && c.playUntil.adventure) { const hs = splitHalves(c); return [{ label: `Cast ${hs ? hs.halves[0].name : 'the creature'} (from its adventure)`, fn: () => { const was = c.playUntil; delete c.playUntil; fxCastFrom(c, zone, {}).then(() => { const f = findCard(c.uid); if (f && f.zone === zone) c.playUntil = was; }); } }]; }
    return [{ label: free ? 'Cast it without paying its mana cost' : 'Cast it (you may play it)', fn: () => { const ex = !!(c.playUntil && c.playUntil.exileAfter); delete c.playUntil; fxCastFrom(c, zone, Object.assign(free ? { free: true } : {}, ex ? { flashback: true } : {})); } }];
  }
  // Thoughtseize, Duress, Gitaxian Probe: show a hand, and the spell's controller may take a card from it.
  async function fxRevealPick(seat, hand, op, ctx, take) {
    const who = pname(seat);
    const verb = op.look ? 'looked at' : 'revealed';
    log(`${escapeHtml(ctx.srcName)}: ${who} ${verb === 'looked at' ? 'had their hand looked at' : 'revealed their hand'}: ${hand.length ? hand.map(c => escapeHtml(c.name)).join(', ') : 'no cards'}.`);
    const ch = op.choose;
    const human = fxHuman(ctx.controller);
    if (!ch) {
      if (human && hand.length) await fxPick({ title: `${ctx.srcName}: ${who}'s hand`, sub: 'This is their whole hand.', cards: hand.map(card => ({ card })), min: 0, max: 0, ok: 'Done', allowCancel: false });
      return;
    }
    const pool = hand.filter(c => fxSpecOk(c, ch));
    if (!pool.length) {
      if (human && hand.length) await fxPick({ title: `${ctx.srcName}: nothing in ${who}'s hand can be chosen`, sub: 'This is their whole hand.', cards: hand.map(card => ({ card })), min: 0, max: 0, ok: 'Done', allowCancel: false });
      log(`${escapeHtml(ctx.srcName)}: ${who} had no card that could be chosen.`);
      return;
    }
    let pick;
    if (human) {
      const others = hand.filter(c => !pool.includes(c)).map(c => c.name);
      const got = await fxPick({ title: `${ctx.srcName}: ${ch.optional ? 'you may choose' : 'choose'} a card from ${who}'s hand`, sub: others.length ? `Also in their hand: ${others.join(', ')}.` : '', cards: pool.map(card => ({ card })), min: ch.optional ? 0 : 1, max: 1, ok: 'Choose', allowCancel: !!ch.optional });
      pick = ch.optional ? pool.find(c => got && c.uid === got[0]) : (pool.find(c => got && c.uid === got[0]) || pool[0]);
      if (!pick) { log(`${escapeHtml(ctx.srcName)}: ${pname(ctx.controller)} chose no card.`); return; }
    } else {
      pick = pool.slice().sort((a, b) => (b.cmc || 0) - (a.cmc || 0))[0];
    }
    const dest = ch.dest === 'exile' ? 'exile' : 'graveyard';
    take(pick, dest);
    log(`${escapeHtml(ctx.srcName)}: ${who} ${dest === 'exile' ? 'exiled' : 'discarded'} ${escapeHtml(pick.name)}.`);
    requestRender();
  }
  function fxSpecOk(c, spec) {
    if (typeof spec === 'string' || !spec) return fxMatches(c, spec);
    if (!fxMatches(c, spec.filter)) return false;
    const mv = c.cmc || 0;
    if (spec.mvMax != null && mv > spec.mvMax) return false;
    if (spec.mvMin != null && mv < spec.mvMin) return false;
    if (spec.powMax != null || spec.powMin != null) { const pw = parseInt(faceOf(c).power != null ? faceOf(c).power : c.power, 10); if (isNaN(pw)) return false; if (spec.powMax != null && pw > spec.powMax) return false; if (spec.powMin != null && pw < spec.powMin) return false; }
    if (spec.touMax != null || spec.touMin != null) { const tg = parseInt(faceOf(c).toughness != null ? faceOf(c).toughness : c.toughness, 10); if (isNaN(tg)) return false; if (spec.touMax != null && tg > spec.touMax) return false; if (spec.touMin != null && tg < spec.touMin) return false; }
    if (spec.basicType && !/\b(plains|island|swamp|mountain|forest)\b/i.test(String(faceOf(c).typeLine || c.typeLine || ''))) return false;
    // Urza's Saga: "mana cost {0} or {1}" is the printed cost, so a card with {X} or no mana cost doesn't count
    if (spec.costZeroOne && !/^(\{0\}|\{1\})$/.test(String(faceOf(c).manaCost || c.manaCost || '').trim())) return false;
    return true;
  }
  async function fxSearchLocal(seat, spec, dest, tapped, n, optional, shuffleFirst) {
    const lib = P(seat).zones.library;
    // Archivist of Oghma: "whenever an opponent searches their library" (the search happens even if nothing is found)
    fxEvent('oppSearch', { seat });
    if (seat === 'me' && state.mode === 'mp' && fxOn()) mpSend('fx', { op: 'searched' });
    const label = String(typeof spec === 'string' ? spec : (spec && spec.filter) || '').replace(/\bwithflash\b/, 'card with flash');
    let pool = lib.filter(c => fxSpecOk(c, spec));
    // Aven Mindcensor: "if an opponent would search a library, that player searches the top four cards of that library instead" (CR 701.19b)
    const censorN = fxOn() ? fxOppsOf(seat).reduce((m, s2) => P(s2).zones.battlefield.reduce((m2, x) => { if (x.faceDown) return m2; const st = ((fxOf(x) || {}).statics || []).find(z => z.searchTopN); return st ? Math.min(m2, st.searchTopN) : m2; }, m), Infinity) : Infinity;
    if (censorN < Infinity) { const top = new Set(lib.slice(0, censorN).map(c => c.uid)); pool = pool.filter(c => top.has(c.uid)); log(`Only the top ${censorN} cards of ${pposs(seat)} library are searched.`); }
    // Finale of Devastation: "search your library and/or graveyard"
    if (spec && spec.alsoGrave) pool = pool.concat(P(seat).zones.graveyard.filter(c => fxSpecOk(c, spec)));
    // Opposition Agent: its controller makes the choices, and every card found is exiled for them to play
    const agentSeat = fxOn() ? fxOppsOf(seat).find(s2 => P(s2).zones.battlefield.some(x => !x.faceDown && ((fxOf(x) || {}).statics || []).some(st => st.oppAgentExile))) : null;
    if (agentSeat) {
      const agentName = 'Opposition Agent';
      let got = [];
      const max = dest === 'split' ? 2 : n;
      if (isLocalSeat(agentSeat) && fxHuman(agentSeat)) { if (pool.length) got = (await fxPick({ title: `${agentName}: you search ${escapeHtml(pname(seat))}'s library for ${max >= 99 ? 'any number of' : 'up to ' + max} ${escapeHtml(label || 'card')}${max === 1 ? '' : 's'}`, sub: 'The cards are exiled, and you may play them for as long as they stay exiled.', cards: pool.map(card => ({ card })), min: 0, max: Math.min(max, pool.length), ok: 'Exile' })) || []; }
      else if (isLocalSeat(agentSeat)) got = pool.slice().sort((a, b) => (b.cmc || 0) - (a.cmc || 0)).slice(0, max).map(c => c.uid);
      else { advise(`${agentName}: ${escapeHtml(pname(agentSeat))} controls this search. Choose what they tell you; the cards you find are exiled, and they may play them.`, 'info'); if (fxHuman(seat) && pool.length) got = (await fxPick({ title: `Search for ${escapeHtml(label || 'card')} (${agentName}: the cards are exiled)`, cards: pool.map(card => ({ card })), min: 0, max: Math.min(max, pool.length), ok: 'Exile' })) || []; }
      got.forEach(u => { const c = cardByUid(u); if (!c) return; moveCard(u, seat, 'exile', { silent: true }); c.playUntil = { turn: state.turn, seat: agentSeat, forever: true, zone: 'exile' }; log(`${agentName}: ${pname(seat)} exiled ${nm(c)}. ${pname(agentSeat)} may play it for as long as it stays exiled.`); });
      if (!got.length) log(`${agentName}: ${pname(seat)} found nothing.`);
      shuffleLibrary(seat, true);
      return [];
    }
    let uids = [];
    if (dest === 'split') n = 2;
    if (!fxHuman(seat)) uids = (spec && spec.alsoGrave ? pool.slice().sort((a, b) => (b.cmc || 0) - (a.cmc || 0)) : pool).slice(0, n).map(c => c.uid);
    else if (pool.length) {
      const got = await fxPick({ title: `Search your library${spec && spec.alsoGrave ? ' and graveyard' : ''} for ${n === 1 ? 'a' : n >= 99 ? 'any number of' : 'up to ' + n} ${label || 'card'}${n === 1 ? '' : 's'}`, sub: `${pool.length} match${pool.length === 1 ? 'es' : ''}.`, cards: pool.map(card => ({ card })), min: optional ? 0 : 1, max: n, ok: 'Take', allowCancel: false });
      uids = got || [];
    } else toast(`No ${escapeHtml(label || 'card')} in your library.`, 'info');
    let toBf = null;
    if (dest === 'split' && uids.length) {
      // Cultivate: one onto the battlefield tapped, the other into your hand
      if (uids.length === 1 || !fxHuman(seat)) toBf = uids[0];
      else { const g = await fxPick({ title: 'Which one goes onto the battlefield tapped?', sub: 'The other goes into your hand.', cards: uids.map(u => ({ card: cardByUid(u) })).filter(x => x.card), min: 1, max: 1, ok: 'Put onto battlefield', allowCancel: false }); toBf = (g && g[0]) || uids[0]; }
    }
    if (dest === 'top' && shuffleFirst) {
      // CR: search, then shuffle, then put that card on top
      const picked = uids.map(u => { const i = lib.findIndex(x => x.uid === u); return i >= 0 ? lib.splice(i, 1)[0] : null; }).filter(Boolean);
      shuffleLibrary(seat, true);
      picked.forEach(x => lib.unshift(x));
      picked.forEach(c => log(`${pname(seat)} searched for ${seat === 'me' ? nm(c) : 'a card'} and put it on top of ${seat === 'me' ? 'your' : 'their'} library.`));
      return picked.map(c => c.uid);
    }
    uids.forEach(u => {
      const c = cardByUid(u);
      const d = dest === 'split' ? (u === toBf ? 'battlefield' : 'hand') : dest === 'landBf' ? (c && typesOf(c).isLand ? 'battlefield' : 'hand') : dest;
      if (d === 'battlefield') moveCard(u, seat, 'battlefield', { tapped: dest === 'split' || dest === 'landBf' ? true : tapped, silent: true });
      else if (d === 'hand') moveCard(u, seat, 'hand', { silent: true });
      else if (d === 'graveyard') moveCard(u, seat, 'graveyard', { silent: true });
      else { const i = lib.findIndex(x => x.uid === u); if (i >= 0) { const [x] = lib.splice(i, 1); lib.unshift(x); } }
      if (c) log(`${pname(seat)} searched for ${d === 'hand' && seat !== 'me' ? 'a card' : nm(c)}${d === 'battlefield' ? ' and put it onto the battlefield' : d === 'hand' ? ' and put it into ' + (seat === 'me' ? 'your' : 'their') + ' hand' : d === 'graveyard' ? ' and put it into ' + (seat === 'me' ? 'your' : 'their') + ' graveyard' : ''}.`);
    });
    if (dest !== 'top') shuffleLibrary(seat, true);
    return uids;
  }
  // Living Death: exile the creature cards in your graveyard, sacrifice your creatures, then return the exiled cards
  // Living Death: every player exiles first, then every player sacrifices, then every player returns what they exiled.
  function fxLivingDeathLocal(seats) {
    seats = [].concat(seats);
    const gys = {}, sacs = {};
    seats.forEach(s => { gys[s] = P(s).zones.graveyard.filter(c => typesOf(c).isCreature).map(c => c.uid); gys[s].forEach(u => moveCard(u, s, 'exile', { silent: true })); });
    seats.forEach(s => { sacs[s] = P(s).zones.battlefield.filter(c => typesOf(c).isCreature && !fxNoSac(c)).slice(); sacs[s].forEach(c => { moveCard(c.uid, c.owner || s, 'graveyard', { silent: true }); fxSacrificed(s, c); }); });
    seats.forEach(s => { gys[s].forEach(u => { const f = findCard(u); if (f && f.zone === 'exile') moveCard(u, s, 'battlefield', { silent: true }); }); log(`${pname(s)} sacrificed ${sacs[s].length} creature${sacs[s].length === 1 ? '' : 's'} and returned ${gys[s].length} from the graveyard.`); });
  }
  function fxManaCount(cost) { let n = 0; String(cost || '').replace(/\{([^}]+)\}/g, (_, s) => { n += /^\d+$/.test(s) ? +s : /^X$/i.test(s) ? 0 : 1; return ''; }); return n; }
  function fxCanPayAI(seat, n) { return P(seat).zones.battlefield.filter(c => !c.tapped && typesOf(c).isLand).length >= n; }
  // a condition in rules text, checked as the effect resolves
  // soulbond (CR 702.95e): paired while both stay creatures on the battlefield under the same player's control
  function fxPartner(c) {
    if (!c || !c.pairedWith) return null;
    const a = findCard(c.uid), b = findCard(c.pairedWith);
    if (!a || !b || a.zone !== 'battlefield' || b.zone !== 'battlefield' || a.seat !== b.seat || b.card.pairedWith !== c.uid) return null;
    const cr = (x) => /creature/i.test(faceOf(x).typeLine || x.typeLine || '') || !!(x.eotFlags && x.eotFlags.creature);
    return cr(a.card) && cr(b.card) ? b.card : null;
  }
  function fxSoulbondMates(src, seat) {
    return (P(seat) ? P(seat).zones.battlefield : []).filter(x => x.uid !== src.uid && !x.faceDown && !fxPartner(x) && /creature/i.test(faceOf(x).typeLine || x.typeLine || ''));
  }
  function fxCond(cond, ctx) {
    if (!cond) return true;
    const p = P(ctx.controller);
    if (cond.count) { const n = cond.count.reduce((s, g) => s + fxCardsOf(fxGroup(g, ctx)).filter(o => !(cond.exceptEv && ctx.evUid && o.uid === ctx.evUid)).length, 0); if (cond.min != null && n < cond.min) return false; if (cond.max != null && n > cond.max) return false; }
    // Sephiroth: "if this is the fourth time this ability has resolved this turn" (counted once as each copy of it resolves)
    if (cond.resolvedNth) {
      if (ctx._resN == null) { if (!state.fxResN || state.fxResN.turn !== state.turn) state.fxResN = { turn: state.turn, by: {} }; const k = ctx.srcUid; ctx._resN = state.fxResN.by[k] = (state.fxResN.by[k] || 0) + 1; }
      if (ctx._resN !== cond.resolvedNth) return false;
    }
    if (cond.exiledWithAny) { const src = cardByUid(ctx.srcUid); if (!src || !(src.exiledWith || []).some(u => { const f = findCard(u); return f && f.zone === 'exile' && f.card._exiledBy === src.uid; })) return false; }
    if (cond.redNcMin != null) { const r = p && p.redNc; if (!r || r.turn !== state.turn || r.n < cond.redNcMin) return false; }
    if (cond.selfSaddled != null) { const c = cardByUid(ctx.srcUid); if (!c || !!(c.eotFlags && c.eotFlags.saddled) !== cond.selfSaddled) return false; }
    if (cond.selfTapped != null) { const c = cardByUid(ctx.srcUid); if (!c || !!c.tapped !== cond.selfTapped) return false; }
    if (cond.soulbond) {
      const sf = findCard(ctx.srcUid); if (!sf || sf.zone !== 'battlefield' || fxPartner(sf.card)) return false;
      if (cond.soulbond === 'self' && !fxSoulbondMates(sf.card, sf.seat).length) return false;
      if (cond.soulbond === 'ev') { const ef = ctx.evUid && findCard(ctx.evUid); if (!ef || ef.zone !== 'battlefield' || ef.seat !== sf.seat || fxPartner(ef.card)) return false; }
    }
    if (cond.evWasCreature && !ctx.evWasCreature) return false;
    if (cond.evNoMana && !ctx.evNoMana) return false;
    if (cond.dealtPlayer && !ctx.dealtPlayer) return false;
    if (cond.flipWon != null && !!ctx.flipWon !== cond.flipWon) return false;
    if (cond.returnedIs) { if (!(ctx.returned || []).some(u => { const x = cardByUid(u); return x && (!cond.other || u !== ctx.srcUid) && fxMatches(x, cond.returnedIs); })) return false; }
    if (cond.exiledIs) { if (!(ctx.exiled || []).some(u => { const x = cardByUid(u); return x && fxMatches(x, cond.exiledIs); })) return false; }
    if (cond.foundIs) { if (!(ctx.found || []).some(u => { const x = cardByUid(u); return x && fxMatches(x, cond.foundIs); })) return false; }
    if (cond.sameNameArtMin) { const n = {}; (p ? p.zones.battlefield : []).forEach(x => { if (typesOf(x).isArtifact) n[x.name] = (n[x.name] || 0) + 1; }); if (!Object.values(n).some(v => v >= cond.sameNameArtMin)) return false; }
    if (cond.yourMain && !(/main/.test(state.phase) && state.activeSeat === ctx.controller)) return false;
    if (cond.yourCombat && !(COMBAT_PHASES.includes(state.phase) && state.activeSeat === ctx.controller)) return false;
    if (cond.firstCombat && state.extraCombat && state.extraCombat.turn === state.turn && state.extraCombat.done) return false;
    if (cond.refSub) { const cs = fxCardsOf(fxRef(cond.refSub.ref, ctx)).map(o => cardByUid(o.uid)).filter(Boolean); const ws = String(cond.refSub.sub).split(' '); if (!cs.length || !cs.every(x => ws.every(w => new RegExp('\\b' + w + 's?\\b', 'i').test(fxTypeLine(x))))) return false; }
    if (cond.castMain && !(/main/.test(state.phase) && state.activeSeat === ctx.controller)) return false;
    if (cond.ctrlCommander && !(p && p.zones.battlefield.some(c => c.isCommander))) return false;
    if (cond.landNamesMin && new Set((p ? p.zones.battlefield : []).filter(c => typesOf(c).isLand).map(c => c.name)).size < cond.landNamesMin) return false;
    if (cond.evCtrlMoreLands) { const f = ctx.evUid ? findCard(ctx.evUid) : null; const who = f ? f.seat : (ctx.evUid ? null : state.activeSeat); const lands = (s) => (P(s) ? P(s).zones.battlefield.filter(c => typesOf(c).isLand).length : 0); if (!who || who === ctx.controller || lands(who) <= lands(ctx.controller)) return false; }
    if (cond.thatMore) { const f = ctx.evUid ? findCard(ctx.evUid) : null; const who = f ? f.seat : state.activeSeat; const cnt = (s) => (P(s) ? P(s).zones.battlefield.filter(c => fxMatches(c, cond.thatMore)).length : 0); if (who === ctx.controller || cnt(who) <= cnt(ctx.controller)) return false; }
    if (cond.evPowMin != null || cond.evPowMax != null) {
      const c = ctx.evUid && (cardByUid(ctx.evUid) || (ctx.lki && ctx.lki[ctx.evUid] && ctx.lki[ctx.evUid].card));
      const pw = c ? (effectivePT(c) || { power: 0 }).power : 0;
      if (cond.evPowMin != null && pw < cond.evPowMin) return false;
      if (cond.evPowMax != null && pw > cond.evPowMax) return false;
    }
    if (cond.evTouMin != null || cond.evTouMax != null) {
      const c = ctx.evUid && (cardByUid(ctx.evUid) || (ctx.lki && ctx.lki[ctx.evUid] && ctx.lki[ctx.evUid].card));
      const tg = c ? (effectivePT(c) || { toughness: 0 }).toughness : 0;
      if (cond.evTouMin != null && tg < cond.evTouMin) return false;
      if (cond.evTouMax != null && tg > cond.evTouMax) return false;
    }
    if (cond.lifeMin != null && (p.life || 0) < cond.lifeMin) return false;
    if (cond.lifeMax != null && (p.life || 0) > cond.lifeMax) return false;
    if (cond.handMin != null && p.zones.hand.length < cond.handMin) return false;
    if (cond.handMax != null && p.zones.hand.length > cond.handMax) return false;
    if (cond.yourTurn != null && (state.activeSeat === ctx.controller) !== cond.yourTurn) return false;
    if (cond.notCasterTurn && ctx.caster && state.activeSeat === ctx.caster) return false;
    if (cond.highestArtMv) {
      // Padeem: you control an artifact whose mana value is the highest (or tied) among all artifacts on the battlefield
      let hi = -1, mine = -1;
      Object.entries(state.players).forEach(([st, p]) => p.zones.battlefield.forEach(o => { if (o.faceDown || !typesOf(o).isArtifact) return; const mv = o.isToken ? 0 : (o.cmc || 0); if (mv > hi) hi = mv; if (st === ctx.controller && mv > mine) mine = mv; }));
      if (mine < 0 || mine < hi) return false;
    }
    if (cond.monarch && !p.monarch) return false;
    if (cond.noSpellsLastTurn) { const ht = (state.fxCastByTurn || {})[state.turn - 1]; if (ht && ht.all > 0) return false; }
    if (cond.playerCastLastTurn) { const ht = (state.fxCastByTurn || {})[state.turn - 1]; if (!ht || !Object.values(ht.by).some(v => v >= cond.playerCastLastTurn)) return false; }
    if (cond.initiative && !p.initiative) return false;
    if (cond.dungeonDone && !(p.dungeonsDone > 0)) return false;
    if (cond.dungeonsMin && !((p.dungeonsDone || 0) >= cond.dungeonsMin)) return false;
    if (cond.gainedLifeTurn && !(p && p.gainTurn === state.turn)) return false;
    if (cond.gainedLifeN && !(p && p.gainTurn === state.turn && (p.gainAmt || 0) >= cond.gainedLifeN)) return false;   // Haliya: "if you've gained 3 or more life this turn"
    if (cond.spentGtPower) { const s = cardByUid(ctx.srcUid); const pt = s ? effectivePT(s) : null; if ((ctx.evSpent || 0) <= (pt ? pt.power : 0)) return false; }
    if (cond.attackingMostLife) { const d = state.attackers.get(ctx.evUid || ctx.srcUid); if (!d || !P(d)) return false; const lives = (state.seats || []).filter(s => P(s) && !P(s).eliminated).map(s => P(s).life || 0); if ((P(d).life || 0) < Math.max(...lives)) return false; }
    if (cond.lostLifeTurn && !(p && p.lossTurn === state.turn)) return false;
    if (cond.blessing != null) { const sc = cardByUid(ctx.srcUid); const sf = sc && fxOf(sc); fxBlessCheck(ctx.controller, !!(sf && sf.ascend)); if (!!(p && p.blessed) !== cond.blessing) return false; }
    if (cond.oppMonarch && !fxOppsOf(ctx.controller).some(s => P(s) && P(s).monarch)) return false;
    // Defense of the Heart: some one opponent controls enough of them
    if (cond.coven && !fxCoven(ctx.controller)) return false;
    if (cond.oppCount) { if (!fxOppsOf(ctx.controller).some(o => fxCardsOf(fxGroup(cond.oppCount, Object.assign({}, ctx, { controller: o }))).length >= (cond.min || 1))) return false; }
    if (cond.oppMoreLands) { const lands = (s) => (P(s) ? P(s).zones.battlefield : []).filter(c => typesOf(c).isLand).length; const mine = lands(ctx.controller); if (!fxOppsOf(ctx.controller).some(s => lands(s) > mine)) return false; }
    if (cond.xMin != null && (ctx.x || 0) < cond.xMin) return false;
    if (cond.geLib && fxAmount(cond.geLib, ctx) < (p ? p.zones.library.length : 0)) return false;
    if (cond.attackedMin != null) { const a = state.fxAttacked; if (!a || a.turn !== state.turn || a.seat !== ctx.controller || a.n < cond.attackedMin) return false; }
    if (cond.uniqueName) {
      // Guardian Project: the creature that entered shares no name with another creature you control or a creature card in your graveyard
      const c = ctx.evUid && cardByUid(ctx.evUid); if (!c) return false;
      const n = String(faceOf(c).name || c.name).toLowerCase(), me = P(ctx.controller);
      const same = (x) => x.uid !== c.uid && String(faceOf(x).name || x.name).toLowerCase() === n && /creature/i.test(faceOf(x).typeLine || x.typeLine || '');
      if (me.zones.battlefield.some(same) || me.zones.graveyard.some(same)) return false;
    }
    if (cond.noMonarch && Object.values(state.players).some(q => q.monarch)) return false;
    if (cond.oppLifeMax != null && !fxOppsOf(ctx.controller).some(s => (P(s).life || 0) <= cond.oppLifeMax)) return false;
    if (cond.selfCounterMin) { const c = cardByUid(ctx.srcUid); if (!c || ((c.counters || {})[cond.selfCounterMin.kind] || 0) < cond.selfCounterMin.n) return false; }
    if (cond.gyMin != null && (!p || p.zones.graveyard.length < cond.gyMin)) return false;
    if (cond.tokenTurn && !(p && p.tokenTurn === state.turn)) return false;
    if (cond.diedTurn && fxDiedThisTurn() < 1) return false;
    if (cond.diedYours && fxDiedBy(ctx.controller) < 1) return false;   // Barrensteppe Siege: a creature died under your control this turn
    if (cond.castISMin != null) { const e = state.fxCastLog && state.fxCastLog[ctx.controller]; if (!e || e.turn !== state.turn || (e.is || 0) < cond.castISMin) return false; }
    if (cond.revolt && !(state.fxLeft && state.fxLeft[ctx.controller] === state.turn)) return false;
    if (cond.gyTypesMin != null && fxGyTypes(p) < cond.gyTypesMin) return false;
    if (cond.destroyedMin && (ctx.destroyedN || 0) < cond.destroyedMin) return false;
    if (cond.oppCastCol && !fxOppsOf(ctx.controller).some(s => { const e = state.fxCastLog && state.fxCastLog[s]; return e && e.turn === state.turn && [...cond.oppCastCol].some(k => String(e.cols || '').includes(k)); })) return false;
    if (cond.oppSpellsMin != null && !fxOppsOf(ctx.controller).some(s => { const e = state.fxCastLog && state.fxCastLog[s]; return e && e.turn === state.turn && e.all >= cond.oppSpellsMin; })) return false;
    if (cond.oppLostMin != null && !fxOppsOf(ctx.controller).some(s => { const e = state.fxLifeLost && state.fxLifeLost[s]; return e && e.turn === state.turn && e.n >= cond.oppLostMin; })) return false;
    if (cond.selfEquipped || cond.selfEnchanted) {
      const c = cardByUid(ctx.srcUid); if (!c) return false;
      const re = cond.selfEquipped ? /\bequipment\b/i : /\baura\b/i;
      if (!Object.values(state.players).some(q => q.zones.battlefield.some(x => x.attachedTo === c.uid && re.test(faceOf(x).typeLine || x.typeLine || '')))) return false;
    }
    if (cond.kicked) { const c = cardByUid(ctx.srcUid); if (!ctx.kicked && !(c && c.kicked)) return false; }
    if (cond.costDiscNonland) { const c = cardByUid(ctx.srcUid); if (!(c && (c.costDisc || []).includes('nonland'))) return false; }
    if (cond.altPaid && !ctx.altPaid) return false;
    if (cond.notRenowned) { const c = cardByUid(ctx.srcUid); if (c && c.renowned) return false; }
    if (cond.castFrom && ctx.fromZone !== cond.castFrom) return false;
    if (cond.srcManaNotTurn) { const c = cardByUid(ctx.srcUid); if (c && c._manaTurn === state.turn) return false; }
    if (cond.notPutByThis) { const c = cardByUid(ctx.evUid); if (c && c._putBy === ctx.srcUid) return false; }
    if (cond.evHadCounters && !(ctx.evCounters && Object.values(ctx.evCounters).some(v => v > 0))) return false;
    if (cond.echoDue) { const c = cardByUid(ctx.srcUid); if (!c || c.echoDone) return false; }
    if (cond.selfHasCounters) { const c = cardByUid(ctx.srcUid); if (!c || !Object.values(c.counters || {}).some(v => v > 0)) return false; }
    if (cond.selfAttacked) { const c = cardByUid(ctx.srcUid); if (!c || c._attackedTurn !== state.turn) return false; }
    // Approach of the Second Sun: another spell with this name was cast earlier this game by this player (CR 201.2)
    if (cond.castNamedBefore) { const pc = P(ctx.controller); const k = String(ctx.srcName || '').toLowerCase(); if (!pc || !pc.castNames || (pc.castNames[k] || 0) < 2) return false; }
    if (cond.evoked) { const c = cardByUid(ctx.srcUid); if (!(c && c.evoked)) return false; }
    if (cond.dashed) { const c = cardByUid(ctx.srcUid); const f = c && findCard(c.uid); if (!(c && c.dashed && f && f.zone === 'battlefield')) return false; }
    if (cond.warped) { const c = cardByUid(ctx.srcUid); const f = c && findCard(c.uid); if (!(c && c.warped && f && f.zone === 'battlefield')) return false; }
    if (cond.blitzed) { const c = cardByUid(ctx.srcUid); const f = c && findCard(c.uid); if (!(c && c.blitzed && f && f.zone === 'battlefield')) return false; }
    if (cond.castIt) { const c = cardByUid(ctx.srcUid); if (!c || !c._wasCast) return false; }
    if (cond.totalPowerMin != null) { const tp = p.zones.battlefield.filter(x => typesOf(x).isCreature).reduce((s, x) => s + Math.max(0, (effectivePT(x) || {}).power || 0), 0); if (tp < cond.totalPowerMin) return false; }
    if (cond.yourLibMax != null && P(ctx.controller) && P(ctx.controller).zones.library.length > cond.yourLibMax) return false;
    if (cond.libMax != null && !state.seats.some(s => P(s) && !P(s).eliminated && (P(s).isRemote ? (P(s).libraryCount != null ? P(s).libraryCount : P(s).zones.library.length) : P(s).zones.library.length) <= cond.libMax)) return false;
    return true;
  }
  // look at / reveal the top N, take some, put the rest somewhere (Impulse, Ponder, Dig Through Time)
  // Fact or Fiction: one player separates the revealed cards into two piles, the other chooses one (CR 700.3)
  async function fxPilesLocal(op, ctx, seat, top) {
    const opps = fxOppsOf(seat).filter(s => P(s) && !P(s).eliminated);
    let opp = opps[0];
    if (opps.length > 1 && fxHuman(seat)) { const v = await ask({ title: `${ctx.srcName}: choose an opponent`, fields: [{ key: 'o', type: 'select', label: 'Opponent', options: opps.map(s => ({ label: P(s).name, value: s })) }], ok: 'Choose' }); if (v && opps.includes(v.o)) opp = v.o; }
    if (!opp) opp = seat;
    const sepSeat = op.piles.sep === 'opp' ? opp : seat, pickSeat = op.piles.pick === 'opp' ? opp : seat;
    const wire = (cs) => cs.map(c => ({ n: String(c.name || '').slice(0, 120), s: c.sid || null, t: String(fxTypeLine(c) || '').slice(0, 120) }));
    const val = (c) => typesOf(c).isLand ? 1.5 : (c.cmc || 0) + 1;
    // separating: the AI puts the best card alone, a person picks pile 1
    const sepIdx = await fxDecide(sepSeat, { kind: 'piles', src: ctx.srcName, cards: wire(top) },
      () => { const best = top.reduce((b, c, i) => val(c) > val(top[b]) ? i : b, 0); return [best]; },
      async () => { const got = await fxPick({ title: `${ctx.srcName}: separate these into two piles${sepSeat !== seat ? ` for ${pname(seat)}` : ''}`, sub: 'The cards you pick make pile 1. The rest make pile 2.', cards: top.map(card => ({ card })), min: 0, max: top.length, ok: 'Make the piles', allowCancel: false }); return (got || []).map(u => top.findIndex(c => c.uid === u)); });
    const idx = new Set((Array.isArray(sepIdx) ? sepIdx : []).map(i => parseInt(i)).filter(i => i >= 0 && i < top.length));
    const pileA = top.filter((c, i) => idx.has(i)), pileB = top.filter((c, i) => !idx.has(i));
    log(`${pname(sepSeat)} separated the cards: pile 1 is ${pileA.map(c => nm(c)).join(', ') || 'empty'}; pile 2 is ${pileB.map(c => nm(c)).join(', ') || 'empty'}.`);
    // choosing: the pile goes to the caster's hand; when an opponent chooses, the AI hands over the weaker pile
    const sum = (p) => p.reduce((t, c) => t + val(c), 0);
    const pick = await fxDecide(pickSeat, { kind: 'pickPile', src: ctx.srcName, a: wire(pileA), b: wire(pileB), goes: pickSeat === seat ? 'your hand' : `${P(seat).name}'s hand` },
      () => { const aBetter = sum(pileA) >= sum(pileB); return pickSeat === seat ? (aBetter ? 0 : 1) : (aBetter ? 1 : 0); },
      async () => { const v = await ask({ title: `${ctx.srcName}: choose a pile for ${pickSeat === seat ? 'your' : pname(seat) + "'s"} hand`, message: 'The other pile goes to the graveyard.', fields: [{ key: 'p', type: 'select', label: 'Pile', options: [{ label: `Pile 1 (${pileA.length}): ${pileA.map(c => c.name).join(', ') || 'empty'}`, value: '0' }, { label: `Pile 2 (${pileB.length}): ${pileB.map(c => c.name).join(', ') || 'empty'}`, value: '1' }] }], ok: 'Choose' }); return v && v.p === '1' ? 1 : 0; });
    const hand = parseInt(pick) === 1 ? pileB : pileA, gy = parseInt(pick) === 1 ? pileA : pileB;
    hand.forEach(c => moveCard(c.uid, seat, 'hand', { silent: true }));
    gy.forEach(c => moveCard(c.uid, seat, 'graveyard', { silent: true }));
    log(`${pname(pickSeat)} chose pile ${parseInt(pick) === 1 ? 2 : 1}: ${pname(seat)} put ${hand.length} card${hand.length === 1 ? '' : 's'} into their hand and ${gy.length} into their graveyard.`);
  }
  async function fxDigLocal(op, ctx) {
    const seat = ctx.controller; if (!isLocalSeat(seat)) return;
    const lib = P(seat).zones.library;
    const n = Math.min(fxAmount(op.n, ctx), lib.length);
    if (n <= 0) return;
    const top = lib.slice(0, n);
    if (op.reveal) log(`${pname(seat)} revealed ${top.map(c => nm(c)).join(', ')}.`);
    if (op.piles) { await fxPilesLocal(op, ctx, seat, top); return; }
    let taken = [];
    if (op.take) {
      const xv = (v) => v === 'X' ? (ctx.x || 0) : v;
      const spec = Object.assign({}, op.take, { mvMax: op.take.mvMaxAmt ? fxAmount(op.take.mvMaxAmt, ctx) : xv(op.take.mvMax), mvMin: xv(op.take.mvMin) });
      const pool = top.filter(c => fxSpecOk(c, spec));
      const want = Math.min(op.take.n, pool.length);
      if (!fxHuman(seat)) taken = pool.slice().sort((a, b) => (b.cmc || 0) - (a.cmc || 0)).slice(0, want).map(c => c.uid);
      else if (pool.length) taken = (await fxPick({ title: op.take.dest === 'hand' ? `Put ${op.take.n === 99 ? 'any number' : (op.take.upTo ? 'up to ' : '') + op.take.n} into your hand` : op.take.dest === 'top' ? `Keep ${(op.take.upTo ? 'up to ' : '') + op.take.n} on top of your library` : op.take.dest === 'exile' ? 'Choose cards to exile' : 'Put onto the battlefield', sub: `From the top ${n} of your library.`, cards: pool.map(card => ({ card })), min: op.take.upTo ? 0 : want, max: op.take.n, ok: 'Take', allowCancel: false })) || [];
      taken.forEach(u => {
        const d = op.take.dest;
        if (d === 'top') return;
        if (d === 'battlefield') moveCard(u, seat, 'battlefield', { tapped: !!op.take.tapped, silent: true });
        else moveCard(u, seat, d === 'exile' ? 'exile' : 'hand', { silent: true });
      });
      // Planar Genesis: "if you don't, put a card from among them into your hand"
      if (!taken.length && op.take.orElse) {
        const oe = op.take.orElse, pool2 = top.filter(c => fxSpecOk(c, oe));
        if (pool2.length) {
          const got = !fxHuman(seat) ? pool2.slice().sort((a, b) => (b.cmc || 0) - (a.cmc || 0)).slice(0, oe.n).map(c => c.uid)
            : ((await fxPick({ title: 'Put one into your hand', cards: pool2.map(card => ({ card })), min: Math.min(oe.n, pool2.length), max: oe.n, ok: 'Take it', allowCancel: false })) || []);
          got.forEach(u => moveCard(u, seat, 'hand', { silent: true }));
          if (got.length) log(`${pname(seat)} put ${got.length} card${got.length === 1 ? '' : 's'} into ${seat === 'me' ? 'your' : 'their'} hand.`);
          taken = got;
        }
      } else if (taken.length && op.take.dest !== 'top') log(`${pname(seat)} put ${taken.length} card${taken.length === 1 ? '' : 's'} ${op.take.dest === 'battlefield' ? 'onto the battlefield' : `into ${seat === 'me' ? 'your' : 'their'} ${op.take.dest === 'exile' ? 'exile' : 'hand'}`}.`);
    }
    let rest = top.filter(c => !taken.includes(c.uid));
    if (!op.take && !op.rest) { if (fxHuman(seat)) await fxPick({ title: `The top ${n} of your library`, sub: 'They stay where they are.', cards: rest.map(card => ({ card })), min: 0, max: 0, ok: 'Done', allowCancel: false }); return; }
    const where = op.rest || 'top';
    if (where === 'graveyard') { rest.forEach(c => moveCard(c.uid, seat, 'graveyard', { silent: true })); if (rest.length) log(`${pname(seat)} put ${rest.length} card${rest.length === 1 ? '' : 's'} into ${seat === 'me' ? 'your' : 'their'} graveyard.`); return; }
    // order matters: let a person choose it, unless the text says random
    if (rest.length > 1 && fxHuman(seat) && !op.random) {
      const order = await fxPick({ title: where === 'top' ? 'Put them back in any order' : 'Put them on the bottom in any order', sub: where === 'top' ? 'Pick them in order: the first you pick ends up on top.' : 'Pick them in order: the first you pick goes deepest.', cards: rest.map(card => ({ card })), min: rest.length, max: rest.length, ok: 'Done', allowCancel: false });
      if (order && order.length === rest.length) rest = order.map(u => rest.find(c => c.uid === u)).filter(Boolean);
    } else if (op.random) rest = rest.sort(() => Math.random() - 0.5);
    rest.forEach(c => { const i = lib.indexOf(c); if (i >= 0) lib.splice(i, 1); });
    if (where === 'top') lib.unshift(...rest);
    else lib.push(...rest.slice().reverse());
    if (op.take && op.take.dest === 'top' && taken.length) {
      const keep = taken.map(u => lib.find(c => c.uid === u)).filter(Boolean);
      keep.forEach(c => lib.splice(lib.indexOf(c), 1));
      lib.unshift(...keep);
      log(`${pname(seat)} put ${keep.length} card${keep.length === 1 ? '' : 's'} back on top of their library.`);
    }
    log(`${pname(seat)} put ${rest.length} card${rest.length === 1 ? '' : 's'} on the ${where === 'top' ? 'top' : 'bottom'} of their library.`);
  }
  function fxCounterUnless(o, f, n, ctx) {
    fxBeam(ctx, o);
    if (!isLocalSeat(f.seat)) { fxRemote(o, 'counterUnless', { n, by: escapeHtml(cardByUid(ctx.srcUid) ? cardByUid(ctx.srcUid).name : 'A spell') }); return; }
    const p = P(f.seat);
    const counterIt = () => { const g = findCard(o.uid); if (g && g.zone === 'stack') { if (!g.card.isAbility) fxEvent('countered', { uid: o.uid, seat: ctx.controller }); moveCard(o.uid, g.card.owner || g.seat, 'graveyard', { silent: true }); advise(`${nm(g.card)} was countered.`, 'warning', '701.5'); } };
    if (fxIsAI(f.seat)) {
      const open = p.zones.battlefield.filter(c => !c.tapped && typesOf(c).isLand);
      if (open.length >= n) { open.slice(0, n).forEach(c => { c.tapped = true; }); advise(`${pname(f.seat)} paid {${n}}.`, 'info'); }
      else counterIt();
      return;
    }
    toast(`${nm(f.card)} is countered unless you pay {${n}}.`, 'warn', '701.5', [
      { label: `Pay {${n}}`, fn: () => { log(`You paid {${n}} for ${nm(f.card)}. Tap that much mana.`); } },
      { label: "Don't pay", fn: counterIt },
    ]);
  }

  // Run one effect (one paragraph of rules text) for a resolving spell or ability.
  async function fxRun(eff, ctx) {
    if (!eff) return;
    // "do this only once each turn": checked as it resolves, and only a yes uses it up
    const onceSrc = eff.doOnce ? cardByUid(ctx.srcUid) : null;
    if (onceSrc && onceSrc._doOnce === state.turn) { log(`${escapeHtml(ctx.srcName)} was already used this turn.`); return; }
    if (eff.optional && fxHuman(ctx.controller)) {
      const yes = await confirmDialog(`${ctx.srcName}`, `Do you want to: ${String(eff.text || '').replace(/~/g, ctx.srcName)}?`, 'Yes');
      if (!yes) return;
    }
    if (onceSrc) onceSrc._doOnce = state.turn;
    // "an opponent ..." (not targeted): the controller chooses one opponent as it resolves
    if (!ctx.chosenOpp && JSON.stringify(eff.ops || []).includes('"anOpp":true')) {
      const opps = fxOppsOf(ctx.controller).filter(s2 => P(s2) && !P(s2).eliminated);
      ctx.chosenOpp = opps[0];
      if (opps.length > 1 && fxHuman(ctx.controller)) { const v = await ask({ title: `${ctx.srcName}: choose an opponent`, fields: [{ key: 's', type: 'select', label: 'Opponent', options: opps.map(s2 => ({ label: P(s2).name || s2, value: s2 })), value: opps[0] }], ok: 'Choose', allowCancel: false }); if (v && opps.includes(v.s)) ctx.chosenOpp = v.s; }
    }
    const asked = {};
    for (const op of eff.ops || []) {
      if (op.optional && op.op !== 'unlessPay' && op.op !== 'ifDo' && op.op !== 'playExiled' && op.op !== 'castExiledFree' && fxHuman(ctx.controller)) {
        const g = op.og != null ? op.og : 'op' + eff.ops.indexOf(op);
        if (asked[g] == null) asked[g] = await confirmDialog(`${ctx.srcName}`, `Do you want to ${String((eff.optTexts && eff.optTexts[op.og]) || fxDescribeOp(op)).replace(/~/g, ctx.srcName)}?`, 'Yes');
        if (!asked[g]) continue;
      }
      try { await fxRunOp(op, ctx); } catch (e) { console.warn('card effect failed', op, e); }
    }
    if (eff.unparsed && eff.unparsed.length && ctx.controller === 'me') advise(`${escapeHtml(ctx.srcName)}: do this part by hand: <em>${escapeHtml(eff.unparsed.join(' ').replace(/~/g, ctx.srcName))}</em>`, 'info');
    requestRender();
  }

  // ── The stack ────────────────────────────────────────────
  // Spells and abilities carry their choices with them: { fx:{eff, targets, x, ...} }.
  var fxOrder = 0;
  var fxNextAt = () => { fxOrder = Math.max(fxOrder, ...state.stack.map(s => s.at || 0)) + 1; return fxOrder; };
  function fxSortStack() { if (state.stack.some(s => s.at)) state.stack.sort((a, b) => (a.at || 0) - (b.at || 0)); }
  function fxPushAbility(src, seat, eff, targets, extra = {}) {
    const f = faceOf(src);
    const card = {
      uid: 'ab' + (state.nextUid++), owner: seat, name: `${f.name || src.name} ${extra.kindLabel || 'ability'}`, sid: src.sid, img: src.flipped ? null : src.img, imgBack: src.imgBack, faces: src.flipped ? src.faces : null, flipped: src.flipped,
      typeLine: 'Ability', oracle: String(eff.text || '').replace(/~/g, f.name || src.name), manaCost: '', cmc: 0, power: null, toughness: null, loyalty: null, colors: src.colors || '',
      isToken: false, isCommander: false, tapped: false, faceDown: false, counters: {}, ptMod: { p: 0, t: 0 }, damage: 0, row: null, attachedTo: null, sick: false, note: '', isAbility: true, hydrated: true,
    };
    const item = { id: 's' + (state.nextUid++), card, controller: seat, at: fxNextAt(), ability: true, trigger: !!(extra.isTrigger || extra.kindLabel === 'trigger'), fx: Object.assign({ eff, targets, srcUid: src.uid, srcName: f.name || src.name, x: 0 }, extra) };
    state.stack.push(item);
    fxArrows(item);
    log(`${nm(card)} goes on the stack.`);
    // "whenever ~ becomes the target of a spell or ability" (CR 603.2): abilities target as they go on the stack too
    { const seen = new Set(); (targets || []).flat().forEach(o => { if (!o || !o.uid || o.kind === 'player' || seen.has(o.uid)) return; seen.add(o.uid); const tf = findCard(o.uid); if (tf && tf.zone === 'battlefield' && isLocalSeat(tf.seat)) fxEvent('targeted', { uid: o.uid, seat, spell: false }); }); }
    playAudioSound('spell_cast');
    requestRender();
    return item;
  }
  function fxArrows(item) {
    if (!item.fx || !item.fx.targets) return;
    item.fx.targets.flat().forEach(o => {
      state.arrows.push({ id: 'a' + (state.nextUid++), from: { seat: item.controller, uid: item.card.uid }, to: o.kind === 'player' ? { seat: o.seat, uid: null } : { seat: o.seat, uid: o.uid }, color: 'violet', fx: true });
    });
  }
  function fxClearArrows(uid) { state.arrows = state.arrows.filter(a => a.from.uid !== uid); }

  // Resolve one stack item (CR 608). Spells with every target gone are removed ("fizzle", 608.2b).
  var fxResolving = false;
  // a copy of a spell ceases to exist when it leaves the stack (CR 707.10a)
  function fxDropCopy(c) { const i = state.stack.findIndex(s => s.card.uid === c.uid); if (i >= 0) state.stack.splice(i, 1); requestRender(); }
  async function fxResolve(item) {
    const c = item.card;
    const fx = item.fx;
    const seat = item.controller;
    const ctx = { srcUid: fx ? fx.srcUid : c.uid, itemUid: c.uid, srcName: fx ? fx.srcName : c.name, controller: seat, targets: fx ? fx.targets || [] : [], x: fx ? fx.x || 0 : 0, sacPower: fx ? fx.sacPower || 0 : 0, sacMv: fx ? fx.sacMv || 0 : 0, caster: fx ? fx.caster : null, damagedPlayer: fx ? fx.damagedPlayer : null, kicked: fx ? fx.kicked || 0 : 0, altPaid: fx ? !!fx.altPaid : false, giftTo: fx ? fx.giftTo || null : null, defending: fx ? fx.defending : null, attacker: fx ? fx.attacker || null : null, created: fx && fx.created ? fx.created.slice() : undefined, found: fx && fx.found ? fx.found.slice() : undefined, exiled: fx && fx.exiled ? fx.exiled.slice() : undefined, evUid: fx ? fx.evUid || null : null, castN: fx ? fx.castN || 0 : 0, castIS: fx ? fx.castIS || 0 : 0, evMv: fx ? fx.evMv || 0 : 0, evSpent: fx ? fx.evSpent : null, evCounters: fx ? fx.evCounters || null : null, evNoMana: fx ? !!fx.evNoMana : false, evWasCreature: fx ? !!fx.evWasCreature : false, evAmt: fx ? fx.evAmt || 0 : 0, evBatch: fx ? fx.evBatch || null : null, fromZone: fx ? fx.fromZone || null : null, lki: {}, illegal: new Set() };
    // last known information for every target (CR 608.2h)
    ctx.targets.flat().forEach(o => { if (o.kind === 'card') { const f = findCard(o.uid); if (f) { const pt = effectivePT(f.card); ctx.lki[o.uid] = { seat: f.seat, power: pt ? Math.max(0, pt.power) : 0, toughness: pt ? pt.toughness : 0, card: f.card }; } } });
    const srcNow = findCard(ctx.srcUid);
    if (srcNow) { const pt = effectivePT(srcNow.card); ctx.lki[ctx.srcUid] = { seat: srcNow.seat, power: pt ? Math.max(0, pt.power) : 0, toughness: pt ? pt.toughness : 0, card: srcNow.card }; }
    const eff = fx && fx.eff;
    let fizzled = false;
    if (eff && eff.targets && eff.targets.length) {
      eff.targets.forEach((spec, i) => (ctx.targets[i] || []).forEach(o => { if (!fxStillLegal(o, spec, seat, ctx.srcUid, ctx.x)) ctx.illegal.add(fxKey(o)); }));
      const all = ctx.targets.flat();
      if (all.length && all.every(o => ctx.illegal.has(fxKey(o)))) fizzled = true;
    }
    if (item.ability) {
      const i = state.stack.indexOf(item); if (i >= 0) state.stack.splice(i, 1);
      fxClearArrows(c.uid);
      if (fizzled) { advise(`${nm(c)} did nothing: its target${ctx.targets.flat().length === 1 ? ' is' : 's are'} gone.`, 'warning', '608.2b'); requestRender(); return; }
      await fxRun(eff, ctx);
      advise(`${nm(c)} resolved.`, 'success');
      return;
    }
    const t = typesOf(c);
    if (t.isInstant || t.isSorcery) {
      if (fizzled) {
        fxClearArrows(c.uid);
        if (c.isCopy) fxDropCopy(c);
        else moveCard(c.uid, c.owner || seat, fx && fx.flashback ? 'exile' : 'graveyard', { silent: true });
        advise(`${nm(c)} was removed from the stack: its target${ctx.targets.flat().length === 1 ? ' is' : 's are'} no longer legal.`, 'warning', '608.2b');
        return;
      }
      if (eff) {
        if (fx.modes) { for (const mi of fx.modes) { const mctx = Object.assign({}, ctx, { targets: (fx.modeTargets || {})[mi] || [] }); await fxRun(fx.modal.effects[mi], mctx); } }
        else await fxRun(eff, ctx);
      }
      fxClearArrows(c.uid);
      const hsr = !c.isCopy && c.splitHalf === 1 ? splitHalves(c) : null;
      if (c.isCopy) fxDropCopy(c);
      // an adventure goes to exile, and its creature may be cast from there later (CR 715.4); an omen is shuffled into its owner's library
      else if (hsr && hsr.layout === 'adventure' && !(fx && fx.flashback) && findCard(c.uid) && findCard(c.uid).zone === 'stack') {
        moveCard(c.uid, c.owner || seat, 'exile', { silent: true });
        c.playUntil = { turn: state.turn, seat: c.owner || seat, forever: true, castOnly: true, adventure: true };
        log(`${nm(c)} went on an adventure. ${(c.owner || seat) === 'me' ? 'You' : pname(c.owner || seat)} may cast ${escapeHtml(hsr.halves[0].name)} from exile.`);
      }
      else if (hsr && hsr.layout === 'omen' && findCard(c.uid) && findCard(c.uid).zone === 'stack') {
        const ow = c.owner || seat; moveCard(c.uid, ow, 'library', { silent: true }); shuffleLibrary(ow, true);
        log(`${escapeHtml(hsr.halves[1].name)} was shuffled into ${ow === 'me' ? 'your' : pname(ow) + "'s"} library.`);
      }
      else if (findCard(c.uid) && findCard(c.uid).zone === 'stack') {
        const back = fx && fx.buyback && !fx.flashback;
        moveCard(c.uid, c.owner || seat, fx && (fx.flashback || fx.rebound) ? 'exile' : back ? 'hand' : 'graveyard', { silent: true });
        if (back) log(`${nm(c)} returned to ${pname(c.owner || seat) === 'You' ? 'your' : 'its owner\'s'} hand (buyback).`);
        if (fx && fx.rebound && !fx.flashback) {
          state.fxDelayed = state.fxDelayed || [];
          state.fxDelayed.push({ when: 'yourUpkeep', ops: [{ op: 'rebound', uid: c.uid }], controller: seat, srcUid: c.uid, srcName: fx.srcName || c.name, targets: [], x: 0, created: [], found: [], exiled: [], turn: state.turn, phase: state.phase });
          log(`${nm(c)} was exiled with rebound. ${seat === 'me' ? 'You' : pname(seat)} may cast it again at the next upkeep.`);
        }
      }
      advise(`${nm(c)} resolved.`, 'success');
      return;
    }
    // a permanent spell enters (CR 608.3); an Aura enters attached to its target
    fxClearArrows(c.uid);
    if (c.isCopy && !(fx && fx.auraTarget)) {
      // a copy of a permanent spell becomes a token as it resolves (CR 707.10f)
      fxDropCopy(c);
      Object.assign(c, { tapped: false, sick: true, damage: 0, attachedTo: null, row: typesOf(c).isCreature ? 'front' : 'back', _enter: Date.now() });
      P(seat).zones.battlefield.push(c);
      fxOnEnter(c, seat, 'stack');
      fxDirty(); requestRender();
      log(`${nm(c)} (a copy) entered as a token.`);
      advise(`${nm(c)} resolved.`, 'success');
      return;
    }
    const cfx0 = fxOf(c);
    const cl = cfx0 && fxOn() ? cfx0.statics.find(st => st.clone && st.status !== 'manual') : null;
    if (cl) { if (cl.clone.mvMaxSpent) { const syms = String(faceOf(c).manaCost || c.manaCost || '').match(/\{[^}]+\}/g) || []; const fixed = syms.reduce((n, y) => /^\{x\}$/i.test(y) ? n : n + (/^\{\d+\}$/.test(y) ? +y.slice(1, -1) : 1), 0); c._spent = fixed + (fx && fx.permX ? (fx.x || 0) : 0); } await fxCloneEnter(c, seat, cl.clone); delete c._spent; }
    if (cfx0 && fxOn() && cfx0.statics.some(st => st.moxDiamond)) {
      // Mox Diamond: discard a land card, or it goes to the graveyard instead (CR 614.1c)
      const lands = P(seat).zones.hand.filter(x => typesOf(x).isLand);
      let pick = null;
      if (lands.length) {
        if (fxHuman(seat)) { const got = await fxPick({ title: `${nm(c)}: discard a land card?`, sub: `If you don't, ${escapeHtml(c.name)} goes to your graveyard.`, cards: lands.map(card => ({ card })), min: 0, max: 1, ok: 'Discard', allowCancel: false }); pick = got && got[0]; }
        else pick = lands[0].uid;
      }
      if (!pick) { moveCard(c.uid, c.owner || seat, 'graveyard', { silent: true }); advise(`${nm(c)} went to the graveyard: no land was discarded.`, 'info', '614.1c'); return; }
      const land = cardByUid(pick);
      moveCard(pick, seat, 'graveyard', { silent: true });
      if (land) log(`${pname(seat)} discarded ${nm(land)} for ${nm(c)}.`);
    }
    if (c.mutOnto) {
      if (await fxMutateResolve(c, seat)) return;
      log(`${nm(c)}'s mutate target is no longer legal, so it enters as a creature on its own.`);
    }
    if (fx && fx.auraTarget && cfx0 && cfx0.statics.some(st => st.animateDead)) {
      // Animate Dead (CR 303.4j): return the card under your control and attach to it
      const o = fx.auraTarget;
      const f = findCard(o.uid);
      if (!f || f.zone !== 'graveyard') { moveCard(c.uid, c.owner || seat, 'graveyard', { silent: true }); advise(`${nm(c)} had nothing to return and went to the graveyard.`, 'warning', '608.3b'); return; }
      if (!isLocalSeat(f.seat)) { moveCard(c.uid, seat, 'battlefield', { silent: true, noTax: true }); toast(`${escapeHtml(c.name)}: return ${nm(f.card)} by hand. It's in another player's graveyard.`, 'info'); return; }
      moveCard(c.uid, seat, 'battlefield', { silent: true, noTax: true });
      moveCard(o.uid, seat, 'battlefield', { silent: true });
      c.attachedTo = o.uid;
      fxDirty();
      log(`${nm(c)} returned ${nm(f.card)} to the battlefield and is attached to it.`);
      advise(`${nm(c)} resolved.`, 'success');
      return;
    }
    if (fx && fx.auraTarget) {
      const o = fx.auraTarget;
      const spec = (fxOf(c) && fxOf(c).enchant) || (c.bestowed ? BESTOW_SPEC : null);
      // a bestowed Aura whose target is gone resolves as a creature (CR 702.103e)
      if (c.bestowed && (!spec || !fxStillLegal(o, spec, seat, c.uid, 0))) { fxBestow(c, false); c._wasCast = true; moveCard(c.uid, seat, 'battlefield', { silent: true, noTax: true }); log(`${nm(c)} had nothing to enchant, so it enters as a creature.`); return; }
      if (!spec || !fxStillLegal(o, spec, seat, c.uid, 0)) { moveCard(c.uid, c.owner || seat, 'graveyard', { silent: true }); advise(`${nm(c)} had nothing to enchant and went to the graveyard.`, 'warning', '608.3b'); return; }
      moveCard(c.uid, seat, 'battlefield', { silent: true, noTax: true });
      // an Aura with enchant player (a Curse) is attached to that player (CR 303.4, 702.5)
      if (o.kind === 'player') c.enchantedPlayer = o.seat; else c.attachedTo = o.uid;
      fxDirty();
      log(`${nm(c)} enters attached to ${fxDescribe(o)}.`);
      // Control Magic: you control what it enchants while it stays attached (CR 613.1b)
      if (o.kind === 'card' && fxOf(c) && fxOf(c).statics.some(st => st.controlAttached && st.status === 'auto')) fxGainControl(o, { controller: seat, srcName: c.name }, { eot: false, aura: c.uid });
    } else { if (fx && fx.permX) c._castX = fx.x || 0; c._wasCast = true; const fdk = c.faceDown && c._fdChars ? c._fdKind : null; moveCard(c.uid, seat, 'battlefield', { silent: true, noTax: true, faceDown: !!(c.faceDown && c._fdChars), row: c.faceDown && c._fdChars ? 'front' : undefined }); if (fdk) c._fdKind = fdk; }
    if (c._clonePlus) { c.counters[c._clonePlus] = (c.counters[c._clonePlus] || 0) + 1; delete c._clonePlus; requestRender(); }
    if (c._cloneEOT === 'haste') { c._cloneEOT = true; fxPumpLocal(c, 0, 0, ['haste']); }
    advise(`${nm(c)} resolved.`, 'success');
  }

  // "you may have ~ enter as a copy of ...": copy the printed values (CR 707.2), keep the original to restore when it leaves
  async function fxCloneEnter(c, seat, spec) {
    const ok = (o) => {
      if (o.uid === c.uid || o.isAbility || o.faceDown) return false;
      const tl = fxTypeLine(o).toLowerCase();
      if (spec.mvMaxSpent && (o.cmc || 0) > (c._spent || 0)) return false;
      if (spec.kind === 'permanent') return true;
      if (spec.kind === 'nonland permanent') return !/\bland\b/.test(tl);
      return spec.kind.split(' or ').some(k => new RegExp(`\\b${k}\\b`).test(tl));
    };
    const pool = [];
    Object.entries(state.players).forEach(([s, p]) => { if (spec.mine && s !== seat) return; p.zones.battlefield.forEach(o => { if (ok(o)) pool.push(o); }); });
    if (!pool.length) { if (fxHuman(seat)) toast(`There's nothing for ${escapeHtml(c.name)} to copy.`, 'info', '707.2'); return; }
    let pick;
    if (fxHuman(seat)) { const got = await fxPick({ title: `${nm(c)}: enter as a copy of a ${spec.kind}${spec.mine ? ' you control' : ''}?`, sub: 'Choose none to have it enter as itself.', cards: pool.map(card => ({ card })), min: 0, max: 1, ok: 'Copy it', allowCancel: false }); pick = got && got[0] && cardByUid(got[0]); }
    else pick = pool.slice().sort((a, b) => (b.cmc || 0) - (a.cmc || 0))[0];
    if (!pick) return;
    const f = faceOf(pick);
    const keys = ['name', 'sid', 'img', 'imgBack', 'typeLine', 'oracle', 'manaCost', 'cmc', 'power', 'toughness', 'loyalty', 'colors', 'faces', 'flipped'];
    const orig = {}; keys.forEach(k => { orig[k] = c[k]; });
    const was = c.name;
    c._orig = orig;
    c.name = f.name || pick.name; c.sid = pick.sid; c.img = f.img || pick.img; c.imgBack = null;
    c.typeLine = f.typeLine || pick.typeLine || ''; c.oracle = f.oracle != null ? f.oracle : (pick.oracle || '');
    c.manaCost = f.manaCost || pick.manaCost || ''; c.cmc = pick.cmc || 0;
    c.power = f.power != null ? f.power : pick.power; c.toughness = f.toughness != null ? f.toughness : pick.toughness;
    c.loyalty = f.loyalty != null ? f.loyalty : pick.loyalty; c.colors = pick.colors || '';
    c.faces = null; c.flipped = false;
    if (spec.addType && !new RegExp(`\\b${spec.addType}\\b`, 'i').test(c.typeLine)) c.typeLine = c.typeLine.replace(/^((?:Legendary |Snow |Basic |World )*)/, `$1${spec.addType} `);
    if (spec.notLegendary) c.typeLine = c.typeLine.replace(/\bLegendary /, '');
    // Chameleon: it keeps its own name; the copied text's own name now means this permanent (CR 201.5)
    if (spec.keepName) { const pn = String(c.name || ''), sh = pn.split(',')[0]; let o = String(c.oracle || ''); if (pn) o = o.split(pn).join(was); if (sh && sh !== pn && sh.length > 2) o = o.split(sh).join(was); c.oracle = o; c.name = was; }
    if (spec.addSub) String(spec.addSub).split(' ').filter(Boolean).forEach(sub => { if (!new RegExp(`\\b${sub}\\b`, 'i').test(c.typeLine)) c.typeLine = /—/.test(c.typeLine) ? c.typeLine + ' ' + sub : c.typeLine + ' — ' + sub; });
    if (spec.addKws && spec.addKws.length) c._cloneKws = spec.addKws.slice();
    if (spec.addOracle) c.oracle = [c.oracle, String(spec.addOracle).slice(0, 300)].filter(Boolean).join('\n');
    // Sakashima: it keeps its own other abilities on top of the copied ones (CR 707.9b)
    if (spec.keepOwn) { const own = String(orig.oracle || '').split('\n').filter(l => l.trim() && !/enter(?: the battlefield)?(?: tapped)? as a copy of/i.test(l)); if (own.length) c.oracle = [c.oracle, ...own].filter(Boolean).join('\n'); }
    if (spec.tapped) c.tapped = true;
    if (spec.eot) c._cloneEOT = spec.haste ? 'haste' : true;
    if (spec.plus) { if (/creature/i.test(c.typeLine)) c._clonePlus = '+1/+1'; else if (/planeswalker/i.test(c.typeLine) && c.loyalty != null) c.loyalty = (+c.loyalty || 0) + 1; }
    fxDirty();
    log(`${escapeHtml(was)} enters as a copy of ${nm(pick)}.`);
  }
  // ── Casting ──────────────────────────────────────────────
  // CR 601.2: announce → modes (b) → X → targets (c) → costs (h) → it's cast, and
  // "whenever you cast" abilities trigger (i). Returns false if the player backed out.
  // bestow (CR 702.103b): while bestowed it's an Aura enchantment with enchant creature, not a creature
  var BESTOW_SPEC = { kinds: ['creature'], ctrl: null, adj: [] };
  // ── mutate (CR 702.140) ───────────────────────────────────
  const MUT_CHARS = ['name', 'sid', 'img', 'imgBack', 'typeLine', 'oracle', 'manaCost', 'cmc', 'power', 'toughness', 'loyalty', 'colors', 'faces', 'isToken', 'tokenParts'];
  function fxMutChars(x) { const o = {}; MUT_CHARS.forEach(k => { o[k] = x[k] == null ? x[k] : structuredClone(x[k]); }); return o; }
  function fxMutateOk(x, c) {
    return !!x && x.uid !== c.uid && !x.isAbility && typesOf(x).isCreature && (x.owner || 'me') === (c.owner || 'me') && !/\bhuman\b/i.test(fxTypeLine(x));
  }
  function fxMutateTargets(c) {
    const out = [];
    Object.entries(state.players).forEach(([s2, p]) => { if (!isLocalSeat(s2)) return; p.zones.battlefield.forEach(x => { if (fxMutateOk(x, c)) out.push(x); }); });
    return out;
  }
  // the merged creature has the top card's characteristics and every component's abilities (CR 702.140e)
  function fxMutateApply(t) {
    const top = t.mut[0].chars;
    MUT_CHARS.forEach(k => { t[k] = top[k] == null ? top[k] : structuredClone(top[k]); });
    t.faces = null;
    t.oracle = t.mut.map(x => { const o = x.chars.oracle || ''; return x.chars.name && x.chars.name !== top.name ? o.split(x.chars.name).join(top.name) : o; }).filter(Boolean).join('\n');
  }
  async function fxMutateResolve(c, seat) {
    const tu = c.mutOnto; delete c.mutOnto;
    const f = findCard(tu);
    // the target must still be a non-Human creature with the same owner (CR 702.140b)
    if (!f || f.zone !== 'battlefield' || !fxMutateOk(f.card, c) || !isLocalSeat(f.seat)) return false;
    const t = f.card;
    let over = true;
    if (fxHuman(seat)) {
      const r = await ask({ title: `${escapeHtml(c.name)} mutates onto ${escapeHtml(t.name)}`, message: 'The card on top gives the name, types, power and toughness. The merged creature has every ability of both, and keeps its counters, Auras and whether it can attack this turn.', fields: [{ key: 'o', type: 'select', label: 'Put it', value: '1', options: [{ label: `Over (it becomes ${c.name})`, value: '1' }, { label: `Under (it stays ${t.name})`, value: '0' }] }], ok: 'Mutate' });
      over = !r || r.o !== '0';
    }
    fxClearArrows(c.uid);
    const loc = findCard(c.uid);
    if (loc && loc.zone === 'stack') state.stack.splice(loc.index, 1); else if (loc) P(loc.seat).zones[loc.zone].splice(loc.index, 1);
    const before = t.name;
    if (!t.mut) t.mut = [{ uid: t.uid, chars: fxMutChars(t) }];
    const part = { uid: c.uid, chars: fxMutChars(c), card: c };
    if (over) t.mut.unshift(part); else t.mut.push(part);
    fxMutateApply(t);
    fxDirty(); requestRender();
    log(`${escapeHtml(c.name)} mutated ${over ? 'onto' : 'under'} ${escapeHtml(before)}. It's now ${nm(t)}, made of ${t.mut.length} cards.`);
    fxEvent('mutated', { uid: t.uid, seat: f.seat });
    advise(`${escapeHtml(c.name)} resolved.`, 'success');
    return true;
  }
  function fxBestow(c, on) {
    if (!c) return;
    if (on && !c._bestowTl) { c._bestowTl = c.typeLine; c.typeLine = 'Enchantment \u2014 Aura'; c.bestowed = true; }
    else if (!on && c._bestowTl) { c.typeLine = c._bestowTl; delete c._bestowTl; delete c.bestowed; }
    if (typeof fxDirty === 'function') fxDirty();
  }
  async function fxCast(c, seat, opts = {}) {
    let fx0 = fxOn() ? fxOf(c) : null;
    const fromHand = (opts.fromZone || (findCard(c.uid) || {}).zone) === 'hand';
    // more than meets the eye: cast it converted, transformed, for its other cost (CR 702.162, 712.14)
    if (fx0 && fx0.mtmte && fromHand && !c.flipped && Array.isArray(c.faces) && c.faces.length > 1 && fxHuman(seat)) {
      const r = await ask({ title: `Cast ${escapeHtml(c.name)}`, message: `Cast it normally, or converted for ${escapeHtml(fx0.mtmte.toUpperCase())}. Converted, it enters as its other face.`, fields: [{ key: 'm', type: 'select', label: 'Cast', options: [{ label: 'Normally', value: '0' }, { label: `Converted (${fx0.mtmte.toUpperCase()})`, value: '1' }], value: '0' }], ok: 'Cast' });
      if (!r) return false;
      if (r.m === '1') { c.flipped = true; fx0 = fxOf(c); log(`${nm(c)} is cast converted for ${escapeHtml(fx0 && fx0.mtmte ? fx0.mtmte.toUpperCase() : 'its other cost')}.`); }
    }
    // prototype: cast it for its prototype cost as a smaller creature with that cost's colors and mana value (CR 702.160, 718.3)
    if (fx0 && fx0.prototype && fromHand && !c.proto && fxHuman(seat)) {
      const pr = fx0.prototype, cost = pr.cost.toUpperCase();
      const r = await ask({ title: `Cast ${escapeHtml(c.name)}`, message: `Cast it normally, or prototyped for ${escapeHtml(cost)} as a ${pr.p}/${pr.t}.`, fields: [{ key: 'p', type: 'select', label: 'Cast', options: [{ label: 'Normally', value: '0' }, { label: `Prototyped (${cost}, ${pr.p}/${pr.t})`, value: '1' }], value: '0' }], ok: 'Cast' });
      if (!r) return false;
      if (r.p === '1') {
        c._protoOrig = { cmc: c.cmc, colors: c.colors, manaCost: c.manaCost };
        c.proto = true; c.manaCost = cost; c.cmc = fxManaCount(cost);
        c.colors = 'WUBRG'.split('').filter(x => cost.includes('{' + x + '}') || new RegExp('\\{' + x + '/|/' + x + '\\}').test(cost)).join('');
        log(`${nm(c)} is cast prototyped for ${escapeHtml(cost)}.`);
      }
    }
    // bestow: choose how to cast it before anything else is announced (CR 601.2b)
    if (fx0 && fx0.bestow && !c._bestowTl && (opts.fromZone || (findCard(c.uid) || {}).zone) === 'hand' && fxHuman(seat)
      && Object.values(state.players).some(p => p.zones.battlefield.some(x => x.uid !== c.uid && typesOf(x).isCreature))) {
      const r = await ask({ title: `Cast ${escapeHtml(c.name)}`, message: `Cast it as a creature, or for its bestow cost ${escapeHtml(fx0.bestow)} as an Aura on a creature. If that creature leaves the battlefield, it becomes a creature again.`, fields: [{ key: 'b', type: 'select', label: 'Cast as', options: [{ label: 'Creature', value: '0' }, { label: `Aura (bestow ${fx0.bestow})`, value: '1' }], value: '0' }] });
      if (!r) return false;
      if (r.b === '1') { fxBestow(c, true); log(`${nm(c)} is cast for its bestow cost ${escapeHtml(fx0.bestow)}.`); }
    }
    // mutate (CR 702.140a): cast it normally, or for its mutate cost targeting a non-Human creature with the same owner
    if (fx0 && fx0.mutate) {
      delete c.mutOnto;
      const cands = fromHand && fxHuman(seat) ? fxMutateTargets(c) : [];
      if (cands.length) {
        const r = await ask({ title: `Cast ${escapeHtml(c.name)}`, message: `Cast it as a creature, or for its mutate cost ${escapeHtml(fx0.mutate)} onto a non-Human creature you own. When it resolves you put it over or under that creature, and they become one creature with every ability of both.`, fields: [{ key: 'm', type: 'select', label: 'Cast as', value: '0', options: [{ label: 'A creature', value: '0' }, { label: `Mutate (${fx0.mutate})`, value: '1' }] }], ok: 'Cast' });
        if (!r) return false;
        if (r.m === '1') {
          const ch = await fxPick({ title: `${escapeHtml(c.name)}: mutate onto which creature?`, sub: 'A non-Human creature you own.', cards: cands.map(card => ({ card })), min: 1, max: 1, ok: 'Target' });
          if (!ch || !ch[0]) return false;
          const tg = cardByUid(ch[0]);
          c.mutOnto = ch[0];
          log(`${nm(c)} is cast for its mutate cost ${escapeHtml(fx0.mutate)}, targeting ${nm(tg)}. Tap that much mana.`);
        }
      }
    }
    const fx = fx0;
    const t = typesOf(c);
    const isSpell = t.isInstant || t.isSorcery;
    const extra = { srcUid: c.uid, srcName: faceOf(c).name || c.name, x: 0, flashback: !!opts.flashback };
    let eff = null;
    if (fx && isSpell && fx.spell && fx.spell.status !== 'manual') eff = fx.spell;
    // Silence, Kutzil, Grand Abolisher: can this player cast a spell right now? (CR 101.2)
    const lock = fxCastLock(seat, c);
    const fromZ = opts.fromZone || ((findCard(c.uid) || {}).zone);
    if ((fromZ === 'graveyard' || fromZ === 'library')) { const cage = fxCage('cageCast'); if (cage) { if (!fxHuman(seat)) return false; if (!rulesGate(false, `${escapeHtml(cage)}: players can't cast spells from graveyards or libraries.`, '601.2')) return false; } }
    if (lock) { if (!fxHuman(seat)) return false; if (!rulesGate(false, `${lock} stops you casting spells right now.`, '101.2')) return false; }
    // Drannith Magistrate: opponents cast only from their hands, so no graveyard, exile, library or command zone (CR 101.2)
    if (fromZ && fromZ !== 'hand' && fromZ !== 'stack') { const hl = fxHandOnlyLock(seat); if (hl) { if (!fxHuman(seat)) return false; if (!rulesGate(false, `${escapeHtml(hl.name)} stops you casting spells from anywhere but your hand until ${escapeHtml(pname(hl.seat))}'s next turn.`, '101.2')) return false; } }
    if (fromZ && fromZ !== 'hand' && fromZ !== 'stack') { const dm = fxOppsOf(seat).map(P).filter(Boolean).flatMap(p => p.zones.battlefield).find(x => !x.faceDown && ((fxOf(x) || {}).statics || []).some(st => st.oppCastHandOnly)); if (dm) { if (!fxHuman(seat)) return false; if (!rulesGate(false, `${nm(dm)} stops you casting spells from anywhere but your hand.`, '101.2')) return false; } }
    // multikicker: any number of times (CR 702.33c)
    if (fx && fx.kicker && fx.multikicker) {
      const cost = fx.kicker.toUpperCase(), per = fxManaCount(cost);
      if (!fxHuman(seat)) { let k = 0; while (k < 10 && fxCanPayAI(seat, (c.cmc || 0) + per * (k + 1))) k++; extra.kicked = k; }
      else { const n = await askNumber(`${extra.srcName}: multikicker ${cost}`, 0, 'Times kicked', 0, 20); if (n === null) return false; extra.kicked = Math.max(0, Math.min(20, parseInt(n, 10) || 0)); }
    }
    // kicker is announced first (CR 601.2b, 702.33)
    else if (fx && fx.kicker) {
      const cost = fx.kicker.toUpperCase();
      if (!fxHuman(seat)) extra.kicked = fxCanPayAI(seat, (c.cmc || 0) + fxManaCount(cost)) ? 1 : 0;
      else {
        const v = fx.offspring ? await ask({ title: `${extra.srcName}: offspring`, message: `Offspring ${cost}. Pay it as you cast this spell, and a 1/1 token copy of it enters with it.`, fields: [{ key: 'k', type: 'select', label: 'Cast', options: [{ label: 'Without offspring', value: '0' }, { label: `With offspring (${cost} more)`, value: '1' }], value: '0' }] }) : await ask({ title: `${extra.srcName}: kicker`, message: `Kicker ${cost}. Pay it as you cast this spell to get its kicked effect.`, fields: [{ key: 'k', type: 'select', label: 'Cast', options: [{ label: 'Without kicker', value: '0' }, { label: `With kicker (${cost} more)`, value: '1' }], value: '0' }], ok: 'Cast' });
        if (!v) return false;
        extra.kicked = v.k === '1' ? 1 : 0;
      }
    }
    // bargain (CR 702.166): sacrifice an artifact, enchantment or token as an additional cost; "if this spell was bargained" reads it like kicked
    if (fx && fx.bargain && !extra.kicked) {
      const pool = (P(seat) ? P(seat).zones.battlefield : []).filter(x => { if (x.uid === c.uid) return false; const t = typesOf(x); return t.isArtifact || t.isEnchantment || x.isToken; });
      if (pool.length && fxHuman(seat)) {
        const v = await ask({ title: `${extra.srcName}: bargain`, message: 'You may sacrifice an artifact, enchantment or token as you cast this spell. If you do, it was bargained.', fields: [{ key: 'b', type: 'select', label: 'Bargain', options: [{ label: "Don't bargain", value: '' }].concat(pool.map(x => ({ label: 'Sacrifice ' + (faceOf(x).name || x.name), value: x.uid }))) }] });
        if (!v) return false;
        const sac = v.b && pool.find(x => x.uid === v.b);
        if (sac) { moveCard(sac.uid, sac.owner || seat, 'graveyard', { silent: true }); fxSacrificed(seat, sac); extra.kicked = 1; log(`${pname(seat)} bargained, sacrificing ${nm(sac)}.`); }
      }
    }
    // casualty N (CR 702.153): you may sacrifice a creature with power N or greater as you cast it; when you do, it's copied
    c._casualty = false;
    if (fx && fx.casualty && fxHuman(seat)) {
      const pool = (P(seat) ? P(seat).zones.battlefield : []).filter(x => x.uid !== c.uid && typesOf(x).isCreature && ((effectivePT(x) || {}).power || 0) >= fx.casualty);
      if (pool.length) {
        const v = await ask({ title: `${extra.srcName}: casualty ${fx.casualty}`, message: `You may sacrifice a creature with power ${fx.casualty} or greater as you cast this spell. If you do, the spell is copied, and you may choose new targets for the copy.`, fields: [{ key: 'b', type: 'select', label: 'Casualty', options: [{ label: "Don't sacrifice", value: '' }].concat(pool.map(x => ({ label: 'Sacrifice ' + (faceOf(x).name || x.name), value: x.uid }))) }] });
        if (!v) return false;
        const sac = v.b && pool.find(x => x.uid === v.b);
        if (sac) { moveCard(sac.uid, sac.owner || seat, 'graveyard', { silent: true }); fxSacrificed(seat, sac); c._casualty = true; log(`${pname(seat)} sacrificed ${nm(sac)} for casualty.`); }
      }
    }
    // Plumb the Forbidden: you may sacrifice any number of creatures as you cast it (CR 601.2h); it's copied once for each
    c._sacCopies = 0;
    if (fx && fx.statics.some(st => st.sacCopies) && fxHuman(seat) && !opts.copy) {
      const pool = (P(seat) ? P(seat).zones.battlefield : []).filter(x => x.uid !== c.uid && typesOf(x).isCreature);
      if (pool.length) {
        const uids = await fxPick({ title: `${extra.srcName}: sacrifice any number of creatures`, sub: 'It is copied once for each creature you sacrifice. You can pick none.', cards: pool.map(card => ({ card })), min: 0, max: pool.length, ok: 'Sacrifice' });
        if (!uids) return false;
        uids.forEach(u => { const x = cardByUid(u); if (!x) return; moveCard(u, x.owner || seat, 'graveyard', { silent: true }); fxSacrificed(seat, x); });
        if (uids.length) { c._sacCopies = uids.length; log(`${pname(seat)} sacrificed ${uids.length} creature${uids.length === 1 ? '' : 's'} to cast ${nm(c)}.`); }
      }
    }
    // gift (CR 702.174): promise it to one opponent as the spell is cast
    if (fx && fx.gift) {
      const opps = fxOppsOf(seat).filter(s => P(s) && !P(s).eliminated);
      if (opps.length) {
        if (!fxHuman(seat)) { extra.kicked = 1; extra.giftTo = opps[0]; }
        else {
          const giftName = String(fx.gift.kind || 'a gift');
          const v = await ask({ title: `${extra.srcName}: gift ${giftName}`, message: `You may promise an opponent ${giftName}. If you do, they get it before the spell's other effects, and you get the promised effect.`, fields: [{ key: 'g', type: 'select', label: 'Gift', options: [{ label: 'No gift', value: '' }].concat(opps.map(o => ({ label: `Promise it to ${o === 'me' ? 'yourself' : (P(o).name || o)}`, value: o }))), value: opps[0] }], ok: 'Cast' });
          if (!v) return false;
          if (v.g && opps.includes(v.g)) { extra.kicked = 1; extra.giftTo = v.g; } else extra.kicked = 0;
        }
        if (extra.giftTo) log(`${pname(seat)} promised ${escapeHtml(fx.gift.kind)} to ${pname(extra.giftTo)}.`);
      }
    }
    c.giftTo = extra.giftTo || null;
    c.kicked = extra.kicked || 0;
    // buyback (CR 702.27): an additional cost; if paid, the spell goes back to its owner's hand as it resolves
    { const bb = fx && isSpell ? fx.keywords.find(k => k.name === 'buyback' && k.param) : null;
      if (bb && fxHuman(seat) && !opts.flashback) { if (await confirmDialog(`${extra.srcName}: buyback`, `Pay buyback ${escapeHtml(String(bb.param).toUpperCase())} as well? If you do, it returns to your hand as it resolves.`, 'Pay buyback')) { extra.buyback = true; log(`${pname(seat)} paid buyback ${escapeHtml(String(bb.param).toUpperCase())} for ${nm(c)}. Tap that much mana too.`); } } }
    // evoke: cast it for its evoke cost, and it's sacrificed when it enters (CR 702.74)
    c.evoked = false;
    if (fx && fx.evoke && !isSpell && (fromZ || 'hand') === 'hand') {
      const ev = fx.evoke;
      const colorOf = (x) => { const v = faceOf(x).colors || x.colors || ''; return Array.isArray(v) ? v.join('') : String(v); };
      const pitch = ev.exileColor ? P(seat).zones.hand.filter(x => x.uid !== c.uid && colorOf(x).includes(ev.exileColor)) : [];
      const can = ev.exileColor ? pitch.length > 0 : true;
      let evoke = false;
      if (can && fxHuman(seat)) {
        const label = ev.exileColor ? `With evoke (exile a ${{ W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' }[ev.exileColor]} card from your hand)` : `With evoke (${ev.cost.toUpperCase()})`;
        const v = await ask({ title: `${extra.srcName}: evoke`, message: "If you evoke it, it's sacrificed when it enters, after its enter abilities trigger.", fields: [{ key: 'e', type: 'select', label: 'Cast', options: [{ label: 'Normally', value: '0' }, { label, value: '1' }], value: '0' }], ok: 'Cast' });
        if (!v) return false;
        evoke = v.e === '1';
      }
      if (evoke && ev.exileColor) {
        const pick = await fxPlayerChooses(seat, pitch, 1, `${extra.srcName}: exile a card to evoke it`, (a, b) => (a.cmc || 0) - (b.cmc || 0));
        if (!pick.length) return false;
        const x = cardByUid(pick[0]); moveCard(pick[0], seat, 'exile', { silent: true });
        if (x) log(`${pname(seat)} exiled ${nm(x)} to evoke ${escapeHtml(extra.srcName)}.`);
      }
      c.evoked = evoke;
    }
    // dash: cast it for its dash cost; it gains haste and goes back to your hand at the next end step (CR 702.109)
    c.dashed = false;
    c.escaped = !!opts.escape;   // CR 702.138c: "escaped" for Uro, Kroxa and "escapes with"
    if (fx && fx.dash && !isSpell && (fromZ || 'hand') === 'hand' && fxHuman(seat)) {
      const v = await ask({ title: `${extra.srcName}: dash`, message: `Dash ${fx.dash.toUpperCase()}: pay this instead of its mana cost. It gains haste, and it returns to your hand at the beginning of the next end step.`, fields: [{ key: 'd', type: 'select', label: 'Cast', options: [{ label: 'Normally', value: '0' }, { label: `With dash (${fx.dash.toUpperCase()})`, value: '1' }], value: '0' }], ok: 'Cast' });
      if (!v) return false;
      c.dashed = v.d === '1';
    }
    c._sunburstN = 0;
    if (fx && !isSpell && fx.statics.some(st => st.sunburst)) { const n = await fxSunburstAsk(c, seat, extra.srcName); if (n == null) return false; c._sunburstN = n; }
    // converge (Painful Truths): mana is paid at the table, so the caster says how many colors they're spending
    c._convergeN = 0;
    if (fx && isSpell && JSON.stringify(fx.spell || '').includes('"colorsSpent":true')) { const n = await fxConvergeAsk(c, seat, extra.srcName); if (n == null) return false; c._convergeN = n; }
    // blitz: cast it for its blitz cost; it has haste and "when it dies, draw a card", and it's sacrificed at the next end step (CR 702.152)
    // warp: cast it from your hand for its warp cost; it's exiled at the next end step and may be cast from exile on a later turn
    c.warped = false;
    if (fx && fx.warp && (fromZ || 'hand') === 'hand' && fxHuman(seat) && !c.dashed) {
      const v = await ask({ title: `${extra.srcName}: warp`, message: `Warp ${fx.warp.toUpperCase()}: pay this instead of its mana cost. It's exiled at the beginning of the next end step, and you may cast it from exile on a later turn.`, fields: [{ key: 'w', type: 'select', label: 'Cast', options: [{ label: 'Normally', value: '0' }, { label: `With warp (${fx.warp.toUpperCase()})`, value: '1' }] }] });
      if (!v) return false;
      c.warped = v.w === '1';
    }
    c.blitzed = false;
    if (fx && fx.blitz && !isSpell && (fromZ || 'hand') === 'hand' && fxHuman(seat) && !c.dashed) {
      const v = await ask({ title: `${extra.srcName}: blitz`, message: `Blitz ${fx.blitz.toUpperCase()}: pay this instead of its mana cost. It gains haste and "When this creature dies, draw a card," and it's sacrificed at the beginning of the next end step.`, fields: [{ key: 'b', type: 'select', label: 'Cast', options: [{ label: 'Normally', value: '0' }, { label: `With blitz (${fx.blitz.toUpperCase()})`, value: '1' }], value: '0' }], ok: 'Cast' });
      if (!v) return false;
      c.blitzed = v.b === '1';
    }
    if (fx && fx.rebound && isSpell && (opts.fromZone || 'hand') === 'hand') extra.rebound = true;   // CR 702.88a
    // overload: pay the overload cost and "target" becomes "each" (CR 702.96)
    if (fx && isSpell && fx.overload) {
      const cost = fx.overload.cost.toUpperCase();
      let over = false;
      if (!fxHuman(seat)) over = fxCanPayAI(seat, fxManaCount(cost)) && /"ctrl":"opp"/.test(JSON.stringify(fx.overload.eff.ops));
      else {
        const v = await ask({ title: `${extra.srcName}: overload`, message: `Overload ${cost}: pay this instead of its mana cost and it affects each one, with no target.`, fields: [{ key: 'o', type: 'select', label: 'Cast', options: [{ label: 'Normally, with a target', value: '0' }, { label: `With overload (${cost})`, value: '1' }], value: '0' }], ok: 'Cast' });
        if (!v) return false;
        over = v.o === '1';
      }
      if (over) { eff = fx.overload.eff; extra.overloaded = true; }
    }
    // "discard a card or pay 3 life": which additional cost you'll pay is announced before targets (CR 601.2b); it's paid at 601.2h
    const addl0 = fx && fx.statics.find(s => s.additionalCost && s.cost && s.status !== 'manual');
    if (addl0 && addl0.cost.or && fxHuman(seat)) {
      const k0 = addl0.cost;
      const can0 = (k) => k.life ? P(seat).life >= 1 : k.discard ? P(seat).zones.hand.filter(x => x.uid !== c.uid).length >= k.discard : true;
      const opts0 = k0.or.map((k, i) => ({ label: k0.labels[i].replace(/^./, ch => ch.toUpperCase()), value: String(i) })).filter((o, i) => can0(k0.or[i]));
      if (opts0.length > 1) {
        const v = await ask({ title: `${extra.srcName}: additional cost`, message: `As an additional cost to cast it, ${escapeHtml(addl0.additionalCost)}.`, fields: [{ key: 'k', type: 'select', label: 'Pay', options: opts0, value: opts0[0].value }], ok: 'Choose' });
        if (!v) return false;
        extra._orPick = +v.k;
      }
    }
    // splice (CR 702.47): reveal spliceable cards from your hand as you cast; their text is added to this spell, and they stay in your hand
    if (eff && !eff.modal && isSpell && fxHuman(seat)) {
      const tl0 = String(faceOf(c).typeLine || c.typeLine || '').toLowerCase();
      const can = P(seat).zones.hand.filter(x => x.uid !== c.uid).filter(x => { const xf = fxOf(x); return xf && xf.splice && (xf.splice.onto === 'arcane' ? /\barcane\b/.test(tl0) : /\b(instant|sorcery)\b/.test(tl0)); });
      for (const x of can) {
        const xf = fxOf(x);
        const v = await ask({ title: `${extra.srcName}: splice`, message: `Splice ${escapeHtml(x.name)} onto it? Pay its splice cost of ${escapeHtml(xf.splice.cost.toUpperCase())} and its text is added to this spell. ${escapeHtml(x.name)} stays in your hand.`, fields: [{ key: 's', type: 'select', label: 'Splice', options: [{ label: "Don't splice", value: '0' }, { label: `Splice ${x.name}`, value: '1' }], value: '0' }] });
        if (!v) return false;
        if (v.s !== '1') continue;
        eff = fxMergeEff(eff, xf.spell);
        extra.spliced = (extra.spliced || []).concat(x.name);
        log(`${pname(seat)} spliced ${nm(x)} onto ${nm(c)}.`);
      }
    }
    // modes
    if (eff && eff.modal) {
      let md = eff.modal;
      const labels = md.effects.map((e2, i) => ({ label: fxModeLabel(c, e2, i, extra.srcName), value: String(i) }));
      const picks = [];
      const cmd2 = md.cmdBoth && P(seat).zones.battlefield.some(x => x.isCommander);
      const need = cmd2 ? 2 : md.choose === 'any' ? labels.length : (md.choose || 1);
      if (cmd2) md = Object.assign({}, md, { upTo: true });
      // entwine (CR 702.42): announced with the modes; paying it chooses every mode
      let entwined = false;
      if (fx && fx.entwine && md.effects.length > 1) {
        const cost = fx.entwine.toUpperCase();
        if (!fxHuman(seat)) entwined = fxCanPayAI(seat, (c.cmc || 0) + fxManaCount(cost)) && md.effects.every(e2 => fxCandidatesOk(e2, seat, c.uid));
        else {
          const v = await ask({ title: `${extra.srcName}: entwine`, message: `Entwine ${cost}. Pay it as you cast this spell to choose all of its modes.`, fields: [{ key: 'k', type: 'select', label: 'Entwine', options: [{ label: 'Choose modes normally', value: '0' }, { label: `Entwine (${cost} more, all modes)`, value: '1' }], value: '0' }] });
          if (!v) return false;
          entwined = v.k === '1';
        }
        extra.entwined = entwined;
      }
      if (entwined) picks.push(...md.effects.map((e2, i) => i));
      else if (!fxHuman(seat)) picks.push(...md.effects.map((e2, i) => i).filter(i => fxCandidatesOk(md.effects[i], seat, c.uid)).slice(0, need));
      else for (let k = 0; k < need; k++) {
        const left = labels.filter(l => !picks.includes(+l.value) || !md.noRepeat);
        const v = await ask({ title: `${extra.srcName}: choose ${need > 1 ? `mode ${k + 1} of ${need}` : 'one'}`, fields: [{ key: 'm', type: 'select', label: 'Mode', options: (md.upTo && k > 0 ? [{ label: 'No more modes', value: '-1' }] : []).concat(left), value: left[0] && left[0].value }], ok: 'Choose' });
        if (!v) return false;
        if (v.m === '-1') break;
        picks.push(+v.m);
      }
      if (!picks.length) return false;
      extra.modes = picks; extra.modal = md; extra.modeTargets = {};
      // a modal spell with {X} in its cost announces X with its modes (CR 601.2b), e.g. Heliod's Intervention
      const mHasX = /\{X\}/i.test(String(faceOf(c).manaCost || c.manaCost || '')) || picks.some(mi => { const e = md.effects[mi] || {}; return e.x || (e.targets || []).some(t => t.count === 'X'); });
      if (mHasX && !extra.x) {
        if (!fxHuman(seat)) extra.x = Math.max(0, P(seat).zones.battlefield.filter(l => typesOf(l).isLand && !l.tapped).length - Math.max(0, (c.cmc || 0)));
        else { const n = await askNumber(`${extra.srcName}: choose X`, 1, 'X', 0, 99); if (n === null) return false; extra.x = n; }
      }
      for (const mi of picks) {
        const tg = await fxChooseTargets(md.effects[mi], c, seat, extra.x || 0);
        if (tg === null) return false;
        extra.modeTargets[mi] = tg;
      }
      extra.eff = { ops: [], targets: [], text: md.text };
      extra.targets = Object.values(extra.modeTargets).flat();
    } else if (eff) {
      // "where X is 2 plus the sacrificed creature's mana value" defines X, so there's nothing to choose unless the cost has {X}
      const xDefined = /\bwhere x is\b|\bx is (?:the|equal to|its|that|your)\b/.test(eff.text || '') && !/\{X\}/i.test(String(faceOf(c).manaCost || c.manaCost || ''));
      if (!xDefined && (eff.x || (eff.targets || []).some(t => t.count === 'X') || /\bx\b/.test(eff.text || ''))) {
        if (!fxHuman(seat)) extra.x = Math.max(0, P(seat).zones.battlefield.filter(l => typesOf(l).isLand && !l.tapped).length - Math.max(0, (c.cmc || 0)));
        else { const n = await askNumber(`${extra.srcName}: choose X`, 1, 'X', 0, 99); if (n === null) return false; extra.x = n; }
      }
      const tg = await fxChooseTargets(fxKickCount(fxKickTargets(eff, !!extra.kicked), extra.kicked || 0), c, seat, extra.x);
      if (tg === null) return false;
      extra.eff = eff; extra.targets = tg;
    }
    // a permanent that "enters with X counters" needs X announced as it's cast (CR 601.2b)
    // ... and so does one whose enters trigger uses X (The Meathook Massacre)
    if (fx && !isSpell && (fx.statics.some(st => (st.entersWith && st.entersWith.n === 'X') || (st.clone && st.clone.mvMaxSpent && /\{X\}/i.test(String(faceOf(c).manaCost || c.manaCost || '')))) || (/\{X\}/i.test(String(faceOf(c).manaCost || c.manaCost || '')) && fx.triggers.some(t => t.event && t.event.includes('etb') && t.effect && t.effect.x)))) {
      if (!fxHuman(seat)) extra.x = Math.max(0, P(seat).zones.battlefield.filter(l => typesOf(l).isLand && !l.tapped).length - Math.max(0, (c.cmc || 0)));
      else { const n = await askNumber(`${extra.srcName}: choose X`, 1, 'X', 0, 99); if (n === null) return false; extra.x = n; }
      extra.permX = true;
    }
    // an Aura targets what it will enchant (CR 303.4a)
    const enchSpec = fx && (fx.enchant || (c.bestowed ? BESTOW_SPEC : null));
    if (fx && t.isAura && enchSpec) {
      const cands = fxCandidates(enchSpec, seat, c.uid, 0);
      if (!cands.length) { if (seat === 'me') toast(`There's nothing for ${escapeHtml(c.name)} to enchant.`, 'warn', '303.4a'); fxBestow(c, false); return false; }
      let pick;
      if (!fxHuman(seat)) pick = fxAutoPick(enchSpec, cands, seat, { ops: fx.statics.some(s => s.restrict || s.overlay) ? [{ op: 'tap', to: { t: 0 } }] : [{ op: 'pump', to: { t: 0 }, p: 1, t: 1 }] }, 0, 0);
      else { pick = await fxClickTarget(enchSpec, cands, c, FX.describeTarget(enchSpec) + ' to enchant', false); if (!pick) { fxBestow(c, false); return false; } }
      extra.auraTarget = pick;
    }
    // additional costs (CR 601.2h): sacrifice, discard, life
    const addl = fx && fx.statics.find(s => s.additionalCost && s.cost && s.status !== 'manual');
    if (addl) {
      let cost = addl.cost;
      if (cost.or) {
        // one of two additional costs (CR 601.2b): the caster picks which to pay
        const can = (k) => k.life ? P(seat).life >= 1 : k.discard ? P(seat).zones.hand.filter(x => x.uid !== c.uid).length >= k.discard : k.sac ? P(seat).zones.battlefield.filter(x => x.uid !== c.uid && !fxNoSac(x) && (k.sac.kind === 'permanent' || fxMatches(x, k.sac.kind))).length >= k.sac.n : true;
        let pick;
        if (extra._orPick != null && can(cost.or[extra._orPick])) pick = extra._orPick;
        else if (!fxHuman(seat)) pick = cost.or.findIndex(k => (k.life ? P(seat).life > k.life + 5 : true) && can(k) && !k.mana); else {
          const opts = cost.or.map((k, i) => ({ label: cost.labels[i].replace(/^./, ch => ch.toUpperCase()), value: String(i) })).filter((o, i) => can(cost.or[i]));
          if (!opts.length) { toast(`You can't pay the additional cost to cast ${escapeHtml(c.name)}.`, 'warn', '601.2h'); return false; }
          const v = await ask({ title: `${extra.srcName}: additional cost`, message: `As an additional cost to cast it, ${escapeHtml(addl.additionalCost)}.`, fields: [{ key: 'k', type: 'select', label: 'Pay', options: opts, value: opts[0].value }], ok: 'Pay' });
          if (!v) return false;
          pick = +v.k;
        }
        if (pick < 0) pick = cost.or.findIndex(can);
        if (pick < 0) return false;
        cost = cost.or[pick];
        if (cost.mana) log(`${pname(seat)} paid ${escapeHtml(cost.mana.toUpperCase())} more to cast ${nm(c)}. Tap that much mana.`);
      }
      if (cost.sac) {
        const pool = P(seat).zones.battlefield.filter(x => x.uid !== c.uid && !fxNoSac(x) && (cost.sac.kind === 'permanent' || fxMatches(x, cost.sac.kind)));
        if (pool.length < cost.sac.n) { if (seat === 'me') toast(`You need to sacrifice ${cost.sac.n} ${escapeHtml(cost.sac.kind)} to cast ${escapeHtml(c.name)}.`, 'warn', '601.2h'); return false; }
        let uids;
        if (!fxHuman(seat)) uids = pool.slice().sort(fxWorst).slice(0, cost.sac.n).map(x => x.uid);
        else { uids = await fxPick({ title: `${extra.srcName}: sacrifice ${cost.sac.n === 1 ? (/^[aeiou]/i.test(cost.sac.kind) ? 'an' : 'a') : cost.sac.n} ${cost.sac.kind}`, cards: pool.map(card => ({ card })), min: cost.sac.n, max: cost.sac.n, ok: 'Sacrifice' }); if (!uids) return false; }
        extra.sacPower = uids.reduce((s, u) => s + Math.max(0, (effectivePT(cardByUid(u)) || { power: 0 }).power), 0);
        extra.sacMv = uids.reduce((s, u) => s + ((cardByUid(u) || {}).cmc || 0), 0);
        extra._sac = uids;
      }
      if (cost.discard) {
        const pool = P(seat).zones.hand.filter(x => x.uid !== c.uid);
        if (pool.length < cost.discard) { if (seat === 'me') toast(`You need to discard ${cost.discard} to cast ${escapeHtml(c.name)}.`, 'warn', '601.2h'); return false; }
        let uids;
        if (!fxHuman(seat)) uids = pool.slice().sort((a, b) => (a.cmc || 0) - (b.cmc || 0)).slice(0, cost.discard).map(x => x.uid);
        else { uids = await fxPick({ title: `${extra.srcName}: discard ${cost.discard === 1 ? 'a card' : cost.discard + ' cards'}`, cards: pool.map(card => ({ card })), min: cost.discard, max: cost.discard, ok: 'Discard' }); if (!uids) return false; }
        extra._discard = uids;
      }
      if (cost.life) extra._life = cost.life;
    }
    // delve (CR 702.66): exile cards from your graveyard as you cast it, each paying for {1}. Mana is paid by hand here, so this only exiles them and remembers what went.
    if (fx && fx.keywords.some(k => k.name === 'delve') && !opts.flashback) {
      const gyc = P(seat).zones.graveyard.filter(x => x.uid !== c.uid);
      const gen = (String(faceOf(c).manaCost || c.manaCost || '').match(/\{(\d+)\}/g) || []).reduce((t, x) => t + parseInt(x.slice(1), 10), 0);
      const mx = Math.min(gyc.length, gen);
      if (mx > 0) {
        let got;
        if (!fxHuman(seat)) got = gyc.slice().sort((a, b) => (/instant|sorcery/i.test(b.typeLine || '') ? 1 : 0) - (/instant|sorcery/i.test(a.typeLine || '') ? 1 : 0)).slice(0, mx).map(x => x.uid);
        else { got = await fxPick({ title: `${extra.srcName}: delve`, sub: `Exile up to ${mx} card${mx === 1 ? '' : 's'} from your graveyard. Each one pays for {1} of the cost, so pay that much less mana.`, cards: gyc.map(card => ({ card })), min: 0, max: mx, ok: 'Exile' }); if (!got) return false; }
        const cards = got.map(u => cardByUid(u)).filter(Boolean);
        c._delveIS = cards.filter(x => /\b(instant|sorcery)\b/i.test(String(x.typeLine || '').split('//')[0])).length;
        c._delveN = cards.length;
        got.forEach(u => moveCard(u, seat, 'exile', { silent: true }));
        if (cards.length) log(`${pname(seat)} delved ${cards.length} card${cards.length === 1 ? '' : 's'} for ${nm(c)}, paying ${cards.length} less mana.`);
      }
    }
    // convoke (CR 702.51) and improvise (CR 702.126): tap your creatures or artifacts as you cast it, each paying for mana. Mana is paid by hand here, so this taps them and remembers which.
    c._convoked = [];
    for (const kw of ['convoke', 'improvise']) {
      if (!(fx && fx.keywords.some(k => k.name === kw)) || !fxHuman(seat) || opts.copy) continue;
      const pool = P(seat).zones.battlefield.filter(x => x.uid !== c.uid && !x.tapped && !x.isAbility && (kw === 'convoke' ? typesOf(x).isCreature : typesOf(x).isArtifact));
      const mv = kw === 'convoke' ? (c.cmc || 0) : (String(faceOf(c).manaCost || c.manaCost || '').match(/\{(\d+)\}/g) || []).reduce((t, x) => t + parseInt(x.slice(1), 10), 0);
      const mx = Math.min(pool.length, Math.max(mv, 0) || pool.length);
      if (!mx) continue;
      const got = await fxPick({ title: `${extra.srcName}: ${kw}`, sub: kw === 'convoke' ? `Tap up to ${mx} untapped creature${mx === 1 ? '' : 's'}. Each one pays for {1} or one mana of its color, so pay that much less mana.` : `Tap up to ${mx} untapped artifact${mx === 1 ? '' : 's'}. Each one pays for {1} of the generic cost, so pay that much less mana.`, cards: pool.map(card => ({ card })), min: 0, max: mx, ok: 'Tap' });
      if (!got) return false;
      got.forEach(u => { const x = cardByUid(u); if (x) setTapped(x, true, true); });
      if (kw === 'convoke') c._convoked = got.slice();
      if (got.length) log(`${pname(seat)} tapped ${got.map(u => nm(cardByUid(u))).join(', ')} to ${kw} ${nm(c)}, paying ${got.length} less mana.`);
    }
    const alt = fx && fx.statics.find(s => s.altCost && s.status === 'auto');
    if (alt && fxHuman(seat) && !opts.flashback && opts.fromZone !== 'graveyard') {
      const a = alt.altCost;
      const cn = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' }[a.exileColor] || '';
      const condOk = !a.cond || (a.cond.notYourTurn ? state.activeSeat !== seat : a.cond.control ? P(seat).zones.battlefield.some(x => fxMatches(x, a.cond.control)) : true);
      if (a.mana && a.tap) {
        // Sephara: pay the mana by hand and tap the named untapped permanents (CR 118.9, 601.2h)
        const kwKey = a.tap.withKw ? 'has' + a.tap.withKw.replace(/(^| )(\w)/g, (x, y, z) => z.toUpperCase()) : null;
        const tp = P(seat).zones.battlefield.filter(x => !x.tapped && !x.faceDown && fxMatches(x, a.tap.what) && (!kwKey || detectCardTypes(faceOf(x))[kwKey] || (x.eotKws || []).includes(a.tap.withKw)));
        const wn = `${a.tap.n} untapped ${a.tap.what}s${a.tap.withKw ? ' with ' + a.tap.withKw : ''}`;
        if (tp.length >= a.tap.n && await confirmDialog(extra.srcName, `Cast it for ${escapeHtml(a.mana.toUpperCase())} and tap ${wn} instead of its mana cost?`, 'Use the alternative cost')) {
          const got = tp.length === a.tap.n ? tp.map(x => x.uid) : await fxPick({ title: `${extra.srcName}: tap ${wn}`, cards: tp.map(card => ({ card })), min: a.tap.n, max: a.tap.n, ok: 'Tap' });
          if (!got || got.length !== a.tap.n) return false;
          got.forEach(u => { const x = cardByUid(u); if (x) setTapped(x, true, true); });
          extra.altPaid = true;
          log(`${pname(seat)} cast ${nm(c)} for ${escapeHtml(a.mana.toUpperCase())}, tapping ${got.map(u => nm(cardByUid(u))).join(', ')}.`);
        }
      } else if (a.mana) {
        // an alternative mana cost: mana is paid by hand at this table, so the cast just records which cost was used
        if (!a.condFx || fxCond(a.condFx, { controller: seat, srcUid: c.uid, targets: [], lki: {} })) {
          const yes = await confirmDialog(extra.srcName, `Cast it for ${escapeHtml(a.mana.toUpperCase())} instead of its mana cost?`, 'Use the alternative cost');
          if (yes) { extra.altPaid = true; log(`${pname(seat)} cast ${nm(c)} for its alternative cost ${escapeHtml(a.mana.toUpperCase())}.`); }
        }
      }
      if (a.sac && condOk) {
        // Fireblast: sacrifice the permanents instead of paying the mana cost; they're sacrificed as the cost is paid (CR 601.2h)
        const sp = P(seat).zones.battlefield.filter(x => !x.faceDown && !fxNoSac(x) && fxMatches(x, a.sac.what));
        const wn = a.sac.what === 'plains' ? 'Plains' : a.sac.what.charAt(0).toUpperCase() + a.sac.what.slice(1) + (a.sac.n === 1 ? '' : 's');
        const verb = a.sac.bounce ? 'return' : 'sacrifice';
        if (sp.length >= a.sac.n && await confirmDialog(extra.srcName, `Cast it without paying its mana cost? You'd ${verb} ${a.sac.n} ${wn}${a.sac.bounce ? ' to your hand' : ''} instead.`, 'Use the alternative cost')) {
          const got = sp.length === a.sac.n ? sp.map(x => x.uid) : await fxPick({ title: `${extra.srcName}: ${verb} ${a.sac.n} ${wn}`, cards: sp.map(card => ({ card })), min: a.sac.n, max: a.sac.n, ok: a.sac.bounce ? 'Return' : 'Sacrifice' });
          if (!got || got.length !== a.sac.n) return false;
          if (a.sac.bounce) got.forEach(u => { const x = cardByUid(u); moveCard(u, (x && x.owner) || seat, 'hand', { silent: true }); if (x) log(`${pname(seat)} returned ${nm(x)} to hand to cast ${escapeHtml(extra.srcName)}.`); });
          else extra._sac = (extra._sac || []).concat(got);
          extra.altPaid = true;
        }
      }
      const pool = a.exileColor ? P(seat).zones.hand.filter(x => x.uid !== c.uid && String(x.colors || '').includes(a.exileColor)) : [];
      if (!a.mana && !a.sac && condOk && (!a.exileColor || pool.length) && (!a.life || P(seat).life >= a.life)) {
        const what = [a.life ? `pay ${a.life} life` : '', a.exileColor ? `exile a ${cn} card from your hand` : ''].filter(Boolean).join(' and ');
        const yes = await confirmDialog(extra.srcName, `Cast it without paying its mana cost? You'd ${what} instead.`, 'Use the alternative cost');
        if (yes) {
          if (a.exileColor) { const got = pool.length === 1 ? [pool[0].uid] : await fxPick({ title: `${extra.srcName}: exile a ${cn} card from your hand`, cards: pool.map(card => ({ card })), min: 1, max: 1, ok: 'Exile' }); if (!got || !got.length) return false; extra._altExile = got[0]; }
          if (a.life) extra._life = (extra._life || 0) + a.life;
          extra.altPaid = true;
        }
      }
    }
    if (opts.fbLife) extra._life = (extra._life || 0) + opts.fbLife;   // Deep Analysis: flashback's life payment
    const lifeCost = fx && fx.statics.find(s => s.addCost && s.addCost.life != null);
    if (lifeCost) extra._life = (extra._life || 0) + (lifeCost.addCost.life === 'X' ? (extra.x || 0) : lifeCost.addCost.life);
    // Terror of the Peaks: spells an opponent casts that target it cost an additional life (CR 601.2f)
    {
      const tgs = [...(extra.targets || []).flat(), extra.auraTarget].filter(o => o && o.kind === 'card');
      for (const o of tgs) {
        const f = findCard(o.uid); if (!f || f.zone !== 'battlefield' || f.seat === seat || f.card.faceDown) continue;
        ((fxOf(f.card) || {}).statics || []).forEach(st => { if (st.targetLifeTax && st.status === 'auto') { extra._life = (extra._life || 0) + st.targetLifeTax; log(`${escapeHtml(extra.srcName)} targets ${nm(f.card)}, so it costs ${st.targetLifeTax} more life.`); } });
      }
    }
    if (extra._life && P(seat).life < extra._life) { if (seat === 'me') toast(`You need ${extra._life} life to cast ${escapeHtml(c.name)}.`, 'warn', '119.4'); return false; }
    // everything is chosen: the spell is cast
    if (seat === 'me') checkpoint(`Cast ${c.name}`);
    (extra._sac || []).forEach(u => { const x = cardByUid(u); moveCard(u, (x && x.owner) || seat, 'graveyard', { silent: true }); if (x) log(`${pname(seat)} sacrificed ${nm(x)}.`); fxSacrificed(seat, x); });
    // Grab the Prize: remember what kind of card paid the additional cost
    c.costDisc = (extra._discard || []).map(u => cardByUid(u)).filter(Boolean).map(x => typesOf(x).isLand ? 'land' : 'nonland');
    (extra._discard || []).forEach(u => moveCard(u, seat, 'graveyard', { silent: true }));
    fxDiscarded(seat, extra._discard);
    if (extra._altExile) { const x = cardByUid(extra._altExile); moveCard(extra._altExile, seat, 'exile', { silent: true }); if (x) log(`${pname(seat)} exiled ${nm(x)} to cast ${nm(c)}.`); }
    if (extra._life) changeLife(seat, -extra._life, { noCheckpoint: true });
    delete extra._sac; delete extra._discard; delete extra._life; delete extra._altExile;
    if (opts.fromZone) extra.fromZone = opts.fromZone;
    moveCard(c.uid, seat, 'stack', { silent: true, fromZone: opts.fromZone });
    const item = state.stack[state.stack.length - 1];
    if (item && item.card.uid === c.uid) {
      item.at = fxNextAt();
      if (extra.eff || extra.auraTarget || extra.flashback || extra.permX || extra.kicked || extra.altPaid || extra.rebound || extra.buyback) { item.fx = extra; if (extra.auraTarget) item.fx.targets = [[extra.auraTarget]]; fxArrows(item); }
    }
    const tgtText = extra.targets && extra.targets.flat().length ? ` targeting ${extra.targets.flat().map(fxDescribe).join(', ')}` : extra.auraTarget ? ` on ${fxDescribe(extra.auraTarget)}` : '';
    advise(`${seat === 'me' ? 'You cast' : pname(seat) + ' casts'} ${nm(c)}${extra.kicked ? (extra.kicked > 1 ? ` kicked ${extra.kicked} times` : ' with kicker') : ''}${extra.overloaded ? ' with overload' : ''}${tgtText}.`, 'info');
    playAudioSound('spell_cast');
    if (fx && isSpell && fx.spell && fx.spell.status === 'manual' && seat === 'me') advise(`${nm(c)}: its effect is done by hand when it resolves.`, 'info');
    // Boromir: was any mana spent to cast it? (a free cast, or a spell with no mana cost and nothing extra paid)
    fxCastTriggers(c, seat, extra.x || 0, !!opts.free || (!(c.cmc || 0) && !extra.kicked && !extra.x), fromHand);
    requestRender();
    return true;
  }
  var fxCandidatesOk = (eff, seat, uid) => (eff.targets || []).every(spec => spec.upTo || spec.count === 'X' || fxCandidates(spec, seat, uid, 0).length);
  // Can this card be cast right now as far as its targets go? (AI uses this before trying.)
  function fxCanCast(c, seat) {
    const fx = fxOf(c);
    if (!fx) return true;
    const t = typesOf(c);
    if ((t.isInstant || t.isSorcery) && fx.spell && fx.spell.status !== 'manual') {
      if (fx.spell.modal) return fx.spell.modal.effects.some(e2 => fxCandidatesOk(e2, seat, c.uid));
      if (fx.spell.ops.some(op => op.op === 'counter')) return false;          // the AI never holds up counterspells
      return fxCandidatesOk(fx.spell, seat, c.uid) || !!(fx.overload && fxCanPayAI(seat, fxManaCount(fx.overload.cost.toUpperCase())));
    }
    if (t.isAura && fx.enchant) return fxCandidates(fx.enchant, seat, c.uid, 0).length > 0;
    return true;
  }

  // ── Triggered abilities (CR 603) ─────────────────────────
  // Events queue up while one action finishes, then each trigger chooses its targets and
  // goes on the stack. Only triggers of cards this browser controls fire here.
  var fxQueue = [];
  var fxFlushing = false;
  function fxEvent(name, data = {}) {
    if (!fxOn() || state.mode === 'replay' || !state.started) return;
    // Bloodchief Ascension: how much life each player lost this turn (CR 119.3)
    if (name === 'lifeLoss' && data.seat) { const L = state.fxLifeLost || (state.fxLifeLost = {}); const e = L[data.seat] && L[data.seat].turn === state.turn ? L[data.seat] : (L[data.seat] = { turn: state.turn, n: 0 }); e.n += data.amt || 0; }
    // bloodthirst: which players were dealt damage this turn (CR 702.54a)
    if (name === 'dmgPlayer' && data.damaged && P(data.damaged)) P(data.damaged).dmgTurn = state.turn;
    fxQueue.push(Object.assign({ name }, data));
    if (!fxFlushing) queueMicrotask(fxFlush);
    // Hunter's Insight: "whenever that creature deals combat damage to a player this turn" fires each time, with the amount (CR 603.7c)
    if (name === 'combatDamagePlayer' && data.uid && state.fxDelayed && state.fxDelayed.length) {
      const fire = state.fxDelayed.filter(d => d.when === 'combatDamage' && d.watchUid === data.uid && d.turn === state.turn && isLocalSeat(d.controller));
      fire.forEach(d => { const src = cardByUid(d.srcUid) || { uid: d.srcUid, name: d.srcName, colors: '' }; fxPushAbility(src, d.controller, { ops: d.ops, text: d.srcName + ': it dealt combat damage', targets: [] }, d.targets, { x: d.x, evAmt: data.n || 0, kindLabel: 'delayed trigger' }); });
      if (fire.length) setTimeout(() => fxAfterStackChange(), 0);
    }
    // Great Train Heist: "whenever a creature you control deals combat damage to that player this turn" (CR 603.7c)
    if (name === 'combatDamagePlayer' && data.damaged && state.fxDelayed && state.fxDelayed.length) {
      const fire = state.fxDelayed.filter(d => d.when === 'combatDamageBy' && d.watchSeat === data.damaged && d.controller === data.seat && d.turn === state.turn && isLocalSeat(d.controller));
      fire.forEach(d => { const src = cardByUid(d.srcUid) || { uid: d.srcUid, name: d.srcName, colors: '' }; fxPushAbility(src, d.controller, { ops: d.ops, text: d.srcName + ': a creature dealt combat damage to that player', targets: [] }, d.targets, { x: d.x, evAmt: data.n || 0, kindLabel: 'delayed trigger' }); });
      if (fire.length) setTimeout(() => fxAfterStackChange(), 0);
    }
    // Ugin, the Ineffable: "when that token leaves the battlefield" (no turn limit, CR 603.7c)
    if (name === 'ltb' && data.uid && state.fxDelayed && state.fxDelayed.length) {
      const fire = state.fxDelayed.filter(d => d.when === 'ltb' && d.watchUid === data.uid && isLocalSeat(d.controller));
      if (fire.length) {
        state.fxDelayed = state.fxDelayed.filter(d => !fire.includes(d));
        fire.forEach(d => { const src = cardByUid(d.srcUid) || { uid: d.srcUid, name: d.srcName, colors: '' }; fxPushAbility(src, d.controller, { ops: d.ops, text: d.srcName + ': that token left the battlefield', targets: [] }, d.targets, { x: d.x, created: d.created, found: d.found, exiled: d.exiled, kindLabel: 'delayed trigger' }); });
        setTimeout(() => fxAfterStackChange(), 0);
      }
    }
    // Massacre Girl: "whenever a creature dies this turn" fires for every creature, all turn (CR 603.7c)
    if (name === 'diesOther' && state.fxDelayed && state.fxDelayed.length && (/creature/i.test(String(data.typeLine || '')) || (data.card && typesOf(data.card).isCreature))) {
      const fire = state.fxDelayed.filter(d => d.when === 'anyCreatureDies' && d.turn === state.turn && isLocalSeat(d.controller));
      fire.forEach(d => { const src = cardByUid(d.srcUid) || { uid: d.srcUid, name: d.srcName, colors: '' }; fxPushAbility(src, d.controller, { ops: d.ops, text: d.srcName + ': a creature died this turn', targets: [] }, d.targets, { x: d.x, kindLabel: 'delayed trigger' }); });
      if (fire.length) setTimeout(() => fxAfterStackChange(), 0);
    }
    // "when that creature dies this turn, ..." (Malakir Rebirth): a delayed trigger watching one creature (CR 603.7c)
    if (name === 'dies' && data.uid && state.fxDelayed && state.fxDelayed.length) {
      const fire = state.fxDelayed.filter(d => d.when === 'dies' && d.watchUid === data.uid && d.turn === state.turn && isLocalSeat(d.controller));
      if (fire.length) {
        state.fxDelayed = state.fxDelayed.filter(d => !fire.includes(d) && !(d.when === 'dies' && d.turn !== state.turn));
        fire.forEach(d => { const src = cardByUid(d.srcUid) || { uid: d.srcUid, name: d.srcName, colors: '' }; fxPushAbility(src, d.controller, { ops: d.ops, text: d.srcName + ': it died this turn', targets: [] }, d.targets, { x: d.x, created: d.created, found: d.found, exiled: d.exiled, kindLabel: 'delayed trigger' }); });
        setTimeout(() => fxAfterStackChange(), 0);
      }
    }
  }
  // Silence, Kutzil, Grand Abolisher (CR 101.2): who stops this player casting a spell right now
  function fxCastLock(seat, card) {
    if (!fxOn()) return null;
    { const nc = state.fxNoMoreCasts; if (nc && nc.turn === state.turn && nc.seat === seat) return escapeHtml(nc.name || 'Conduit of Worlds'); }
    const s = state.fxSilence;
    if (s && s.turn === state.turn && s.seat !== seat && !(s.nonCreature && card && typesOf(card).isCreature)) return escapeHtml(s.name || 'Silence');
    { const sp = (state.fxSilenceP || []).find(x => x.turn === state.turn && x.seat === seat); if (sp) return escapeHtml(sp.name || 'a spell'); }
    // Void Winnower: a spell with an even mana value (an {X} spell is judged by the X chosen, so it isn't stopped here)
    if (card && !/\{x\}/i.test(String((faceOf(card) || {}).manaCost || card.manaCost || '')) && (card.cmc || 0) % 2 === 0) { const vw = fxOppsOf(seat).map(P).filter(Boolean).flatMap(p => p.zones.battlefield).find(x => !x.faceDown && ((fxOf(x) || {}).statics || []).some(st => st.oppCastEven)); if (vw) return nm(vw); }
    // Teferi, Time Raveler: opponents cast only at sorcery speed (CR 307.1)
    if (!(state.activeSeat === seat && MAIN_PHASES.includes(state.phase) && state.stack.length === 0)) { const tf = fxOppsOf(seat).map(P).filter(Boolean).flatMap(p => p.zones.battlefield).find(x => !x.faceDown && ((fxOf(x) || {}).statics || []).some(st => st.oppSorceryOnly)); if (tf) return nm(tf); }
    const act = state.activeSeat;
    if (act == null || act === seat || !P(act)) return null;
    const o = P(act).zones.battlefield.find(x => !x.faceDown && ((fxOf(x) || {}).statics || []).some(st => st.oppCastLock === 'yourTurn' && (!st.whenAttached || x.attachedTo)));
    return o ? nm(o) : null;
  }
  function fxAbilityLock(seat, c) {
    if (!fxOn()) return null;
    const act = state.activeSeat;
    if (act == null || act === seat || !P(act)) return null;
    const t = typesOf(c);
    if (!(t.isArtifact || t.isCreature || t.isEnchantment || t.isPlaneswalker)) return null;
    const pwOnly = t.isPlaneswalker && !(t.isArtifact || t.isCreature || t.isEnchantment);
    const o = P(act).zones.battlefield.find(x => !x.faceDown && ((fxOf(x) || {}).statics || []).some(st => st.oppAbilityLock === 'yourTurn' || (st.oppAbilityLock === 'yourTurnNoPw' && !pwOnly)));
    return o ? nm(o) : null;
  }
  function fxIsChosenType(typeLine, perm) {
    const sub = String(perm.chosen || '').toLowerCase().replace(/[^a-z]/g, '');
    return !!sub && new RegExp(`\\b${sub.replace(/s$/, '')}s?\\b`).test(String(typeLine || '').toLowerCase().replace(/[^a-z ]/g, ' '));
  }
  function fxTriggerMatches(trig, ev, perm, seat) {
    if (!trig.event || !trig.event.includes(ev.name)) return false;
    const f = trig.filter || {};
    switch (ev.name) {
      case 'attack': case 'combatDamagePlayer':
        // "whenever equipped creature attacks / deals combat damage to a player"
        if (trig.attached) return !!perm.attachedTo && perm.attachedTo === ev.uid;
        // Toski: any creature you control; Kutzil: only one whose power is above its base power
        // training: another attacking creature has greater power (CR 702.149a)
        if (f.withGreater) { if (ev.uid !== perm.uid) return false; const mp = (effectivePT(perm) || { power: 0 }).power; return [...state.attackers.keys()].some(u => u !== perm.uid && cardByUid(u) && ((effectivePT(cardByUid(u)) || { power: 0 }).power > mp)); }
        if (trig.anyMine) { if (ev.seat !== seat) return false; if (f.commander && !(cardByUid(ev.uid) || {}).isCommander) return false; if (f.opp && (!ev.damaged || ev.damaged === seat)) return false; if (f.modified && !fxIsModified(cardByUid(ev.uid), seat)) return false; if (f.sub) { const c = cardByUid(ev.uid) || (ev.lki && ev.lki.card); if (!c || !(new RegExp('\\b' + f.sub + '\\b', 'i').test(fxTypeLine(c)) || /\bchangeling\b/i.test(faceOf(c).oracle || ''))) return false; } if (f.pumped) { const c = cardByUid(ev.uid), pt = c && effectivePT(c); if (!pt || !(pt.power > pt.base.power)) return false; } return true; }
        return ev.uid === perm.uid;
      case 'dealtDmg': return ev.uid === perm.uid;
      case 'turnedUp': return ev.uid === perm.uid;
      case 'chapter': return ev.uid === perm.uid && (f.ch || []).includes(ev.n);
      case 'classLevel': return ev.uid === perm.uid && f.lv === ev.n;
      case 'monstrous': return ev.uid === perm.uid;
      case 'mutated': return ev.uid === perm.uid;
      case 'exploits': return ev.uid === perm.uid;
      case 'flanked': return ev.uid === perm.uid;
      case 'tappedOther': { if (f.ctrl === 'you' && ev.seat !== seat) return false; if (f.other && ev.uid === perm.uid) return false; if (f.nontoken && ev.isToken) return false; const c = cardByUid(ev.uid); return !!c && (!f.kind || fxMatches(c, f.kind)); }
      case 'tappedManaAny': { if (f.mine && ev.seat !== seat) return false; if (f.opp && (ev.seat === seat || !fxOppsOf(seat).includes(ev.seat))) return false; if (f.kind && !new RegExp(`\\b${f.kind}\\b`).test(String(ev.typeLine || '').toLowerCase())) return false; return true; }
      case 'etb': case 'dies': case 'ltb': case 'block': case 'blocked': case 'unblocked': case 'tapped': case 'tappedMana': case 'attachedDies': case 'attachedExiled':
        return ev.uid === perm.uid && (!f.attacking || !!ev.wasAttacking);
      case 'untapped': return f.self ? ev.uid === perm.uid : true;
      case 'oppUnblockedYou': return ev.seat === seat && ev.attSeat && ev.attSeat !== seat;
      case 'youCombatDamage': return ev.seat === seat;
      case 'youArtCombatDamage': return ev.seat === seat;
      case 'dmgPlayer':
        if (f.toYou) { if (ev.damaged !== seat) return false; const sc = cardByUid(ev.uid); return !!sc && new RegExp(`\\b${f.srcSub}s?\\b`).test(fxTypeLine(sc).toLowerCase()); }
        if (f.opp && (!ev.damaged || ev.damaged === seat)) return false;
        if (trig.attached) return !!perm.attachedTo && perm.attachedTo === ev.uid;
        return ev.uid === perm.uid;
      case 'exiledLibGy': return ev.seat === seat;
      case 'countered': return ev.seat === seat;
      case 'libToGy': if (ev.seat !== seat) return false; return !f.kind || new RegExp(`\\b${f.kind}\\b`).test(String(ev.typeLine || '').toLowerCase());
      case 'cardToGy': if (f.kind && !new RegExp(`\\b${f.kind}\\b`).test(String(ev.typeLine || '').toLowerCase())) return false; return f.opp ? ev.seat !== seat : ev.seat === seat;
      case 'counterPut': return ev.putter === seat;
      case 'counterAdded': if (f.any) return ev.uid === perm.uid && ev.kind === f.kind && ev.after > ev.before; if (f.mine) { const cc = cardByUid(ev.uid); return ev.seat === seat && (f.anyKind || ev.kind === f.kind) && (!f.creature || !!(cc && typesOf(cc).isCreature)); } return ev.uid === perm.uid && ev.kind === f.kind && ev.before < f.nth && ev.after >= f.nth;
      case 'toGyOther': case 'leftGy': {
        if (ev.name === 'leftGy' && f.gyMine && ev.seat !== seat) return false;
        if (f.kind && !new RegExp(`\\b${f.kind}\\b`).test(String(ev.typeLine || '').toLowerCase())) return false;
        return true;
      }
      case 'etbOther': case 'diesOther': case 'ltbOther': case 'permToGy': {
        if (ev.uid === perm.uid && (f.other || ev.name === 'diesOther' || ev.name === 'ltbOther')) return false;
        if (f.chosen && !fxIsChosenType(ev.typeLine, perm)) return false;
        if (f.ctrl === 'you' && ev.seat !== seat) return false;
        if (f.ctrl === 'opp' && ev.seat === seat) return false;
        if (f.nontoken && ev.isToken) return false;
        if (f.token && !ev.isToken) return false;
        if (f.notDied && ev.died) return false;
        if (f.tapped) { const c = cardByUid(ev.uid); if (!c || !c.tapped) return false; }   // Amulet of Vigor: "enters tapped"
        if (f.untapped) { const c = cardByUid(ev.uid); if (!c || c.tapped) return false; }   // Charismatic Conqueror: "enters untapped"
        if (f.kinds && !f.kinds.some(k => new RegExp(`\\b${k}\\b`).test(String(ev.typeLine || '').toLowerCase()))) return false;
        if (f.attacking && !ev.wasAttacking) return false;   // Kardur: "whenever an attacking creature dies"
        const tl = String(ev.typeLine || '').toLowerCase();
        if (f.kind && !new RegExp(`\\b${f.kind}\\b`).test(tl)) return false;
        if (ev.name === 'diesOther' && !f.kind && !/\bcreature\b/.test(tl)) return false;   // a planeswalker dying is "diesOther" only for triggers that name planeswalkers
        if (f.color) { const c = cardByUid(ev.uid); if (!c || !fxHasColor(c, FX_COLOR_WORDS[f.color])) return false; }
        if (f.colorless) { const c = cardByUid(ev.uid); if (!c || ['W', 'U', 'B', 'R', 'G'].some(l => fxHasColor(c, l))) return false; }
        if (f.kw) { if (ev.lkiKw && ev.name !== 'etbOther') { if (!ev.lkiKw.includes(f.kw)) return false; } else { const c = cardByUid(ev.uid); if (!c || !typesOf(c)['has' + f.kw[0].toUpperCase() + f.kw.slice(1)]) return false; } }
        if (f.noKw) { if (ev.lkiKw && ev.name !== 'etbOther') { if (ev.lkiKw.includes(f.noKw)) return false; } else { const c = cardByUid(ev.uid); if (c && typesOf(c)['has' + f.noKw[0].toUpperCase() + f.noKw.slice(1)]) return false; } }
        if (f.powMin != null) { const c = cardByUid(ev.uid); const pt = c ? effectivePT(c) : null; if (!pt || pt.power < f.powMin) return false; }
        if (f.powMax != null) { const c = cardByUid(ev.uid); const pt = c ? effectivePT(c) : null; if (!pt || pt.power > f.powMax) return false; }
        if (f.mvMax != null || f.mvMin != null) { const c = cardByUid(ev.uid); const mv = c ? (c.cmc || 0) : 0; if (!c || (f.mvMax != null && mv > f.mvMax) || (f.mvMin != null && mv < f.mvMin)) return false; }
        if (f.evolve) { const c = cardByUid(ev.uid), a = c && effectivePT(c), b = effectivePT(perm); if (!a || !b || !(a.power > b.power || a.toughness > b.toughness)) return false; }
        return true;
      }
      case 'cast': case 'oppCast': {
        if (ev.name === 'cast' && ev.seat !== seat) return false;
        if (ev.name === 'oppCast' && ev.seat === seat) return false;
        const ty = ev.types || [];
        if (f.not && ty.includes(f.not)) return false;
        if (f.is && f.is.length && !f.is.some(x => ty.includes(x))) return false;
        if (f.color && !String(ev.cols || '').includes(f.color)) return false;   // K'rrik: "a black spell" (CR 105.2)
        if (f.mvMax != null && (ev.mv || 0) > f.mvMax) return false;
        if (f.mvMin != null && (ev.mv || 0) < f.mvMin) return false;
        if (f.mvLtPower && (ev.mv || 0) >= ((effectivePT(perm) || {}).power || 0)) return false;
        if (f.notHand && !ev.notHand) return false;   // Ghostly Pilferer: cast from anywhere other than their hand
        if (f.chosen && !fxIsChosenType(ev.typeLine, perm)) return false;
        if (f.mvEqCounters && (ev.mv || 0) !== (((perm.counters || {})[f.mvEqCounters]) || 0)) return false;   // Chalice of the Void
        if (f.nth != null && (f.not === 'creature' ? ev.nNon : ev.nAll) !== f.nth) return false;
        return true;
      }
      case 'attackOther': { if (ev.seat !== seat || (f.other && ev.uid === perm.uid)) return false; if (f.kind) { const c = cardByUid(ev.uid); if (!c || !new RegExp(`\\b${f.kind}s?\\b`).test(String(faceOf(c).typeLine || c.typeLine || '').toLowerCase())) return false; } if (f.chosen) { const c = cardByUid(ev.uid); if (!c || !fxIsChosenType(faceOf(c).typeLine || c.typeLine, perm)) return false; } if (f.token || f.powMin != null) { const c = cardByUid(ev.uid); if (!c) return false; if (f.token && !c.isToken) return false; if (f.powMin != null) { const pt = effectivePT(c); if (!pt || pt.power < f.powMin) return false; } } return true; }
      case 'targeted': {
        if (!(ev.uid === perm.uid && (f.ability || ev.spell) && (!f.opp || ev.seat !== seat) && (!f.you || ev.seat === seat))) return false;
        // valiant: only the first time each turn one of your spells or abilities targets it
        if (f.firstEachTurn) { const first = !(perm._tgtYou && perm._tgtYou.turn === state.turn && perm._tgtYou.ev !== ev); if (!perm._tgtYou || perm._tgtYou.turn !== state.turn) perm._tgtYou = { turn: state.turn, ev }; return first && perm._tgtYou.ev === ev; }
        return true;
      }
      case 'youAttack': if (f.anyone) return true; if (f.cursed) return !!perm.enchantedPlayer && ((ev.atSeat || {})[perm.enchantedPlayer] || 0) > 0; if (f.opp) return ev.seat !== seat && ((ev.atSeat || {})[seat] || 0) >= (f.atMin || 1); if (f.alone && !ev.alone) return false; if (f.nonSub && !(ev.uids || []).some(u => { const x = cardByUid(u); return x && !new RegExp(`\\b${f.nonSub}s?\\b`, 'i').test(fxTypeLine(x)); })) return false; return ev.seat === seat;
      case 'draw': if (f.nth != null && ev.nth !== f.nth) return false; return ev.seat === seat;
      case 'lifeGain': case 'discard': case 'cycle': case 'activate': case 'ringBearer': case 'ringTempts': case 'dungeonDone': case 'initiativeTaken': case 'manifestDread': return ev.seat === seat;
      case 'lifeLoss': return f.opp ? ev.seat !== seat : ev.seat === seat;
      case 'landPlayed': return f.opp ? ev.seat !== seat : (ev.seat === seat && !(f.other && ev.uid === perm.uid));
      case 'sacrifice': if (f.token && !ev.isToken) return false; if (f.nontoken && ev.isToken) return false; if (f.opp && (ev.seat === seat || !fxOppsOf(seat).includes(ev.seat))) return false; if (f.sacKind && f.sacKind !== 'permanent' && !new RegExp('\\b' + f.sacKind + '\\b').test(ev.sk || '')) return false; return f.mine ? ev.seat === seat : true;
      case 'oppSearch': return ev.seat !== seat;
      case 'oppDiscard': {
        if (ev.seat === seat) return false;
        if (!f.dType) return true;
        const c = ev.uid ? cardByUid(ev.uid) : null; const t = c ? typesOf(c) : null;
        const cr = t ? !!t.isCreature : !!ev.cr, ld = t ? !!t.isLand : !!ev.ld;
        return f.dType === 'creature' ? cr : f.dType === 'land' ? ld : f.dType === 'nonland' ? !ld : f.dType === 'noncreature' ? !cr : (!cr && !ld);
      }
      case 'oppDraw': if (f.nth != null && ev.nth !== f.nth) return false; if (f.notFirstDraw && ev.firstDS) return false; return ev.seat !== seat;
      case 'upkeep': case 'endStep': case 'beginCombat': case 'main1': case 'main2': case 'drawStep':
        if (trig.cursedActive) return !!perm.enchantedPlayer && ev.active === perm.enchantedPlayer;
        if (trig.oppOnly) return ev.active !== seat;
        return trig.each || ev.active === seat;
      default: return false;
    }
  }
  // triggered abilities an Equipment or Aura gives the creature it's attached to ("equipped creature has \"whenever ...\"")
  function fxGrantedTrigs(perm) {
    if (!perm || !perm.uid) return [];
    const out = [];
    Object.entries(state.players).forEach(([s, p]) => {
      if (!isLocalSeat(s)) return;
      p.zones.battlefield.forEach(a => {
        if (a.attachedTo !== perm.uid || a.faceDown) return;
        const af = fxOf(a); if (!af) return;
        af.statics.forEach(st => { if (st.buff && st.buff.who === 'attached' && st.buff.trigs) out.push(...st.buff.trigs); });
      });
    });
    // soulbond: 'each of those creatures has "whenever ..."' (CR 702.95c)
    { const pr = fxPartner(perm); if (pr) [perm, pr].forEach(src => { const sf = fxOf(src); if (sf) sf.statics.forEach(st => { if (st.buff && st.buff.who === 'paired' && st.buff.trigs && st.status === 'auto') out.push(...st.buff.trigs); }); }); }
    if (perm.eotTrigs && perm.eotTrigs.turn === state.turn) out.push(...perm.eotTrigs.list);   // granted until end of turn (Herd Heirloom)
    return out;
  }
  async function fxFlush() {
    if (fxFlushing) return;
    fxFlushing = true;
    const batchSeen = new Set();            // "whenever one or more ..." triggers once per batch (CR 603.2c)
    try {
      while (fxQueue.length) {
        const ev = fxQueue.shift();
        const found = [];
        const consider = (perm, seat, inGy) => {
          const fx0 = fxOf(perm), granted = inGy ? [] : fxGrantedTrigs(perm);
          const lkiDie = ev.name === 'dies' && ev.uid === perm.uid ? (perm._lkiKw || []).filter(k => k === 'undying' || k === 'persist') : [];
          if (!fx0 && !granted.length && !lkiDie.length) return;
          const fx = fx0 || { triggers: [], keywords: [] };
          fx.triggers.concat(granted).forEach(trig => {
            if (!!inGy !== (trig.zone === 'graveyard')) return;   // a graveyard trigger works only from the graveyard, the rest only from play
            if (trig.ifHarnessed && !perm.harnessed) return;     // ∞ abilities work only once it's harnessed
            if (!fxTriggerMatches(trig, ev, perm, seat)) return;
            if (trig.batch) {
              const k = perm.uid + '\u0001' + trig.text; if (batchSeen.has(k)) return; batchSeen.add(k);
              // the rest of this batch is still queued: remember every permanent in it for "for each of them"
              const more = fxQueue.filter(e2 => e2.name === ev.name && e2.uid && e2.uid !== ev.uid && fxTriggerMatches(trig, e2, perm, seat)).map(e2 => e2.uid);
              found.push({ perm, seat, trig, bev: Object.assign({}, ev, { batchUids: [ev.uid].filter(Boolean).concat(more) }) });
              return;
            }
            found.push({ perm, seat, trig });
          });
          if (ev.name === 'dies' && ev.uid === perm.uid) [...new Set(fx.keywords.map(k => k.name).concat(lkiDie))].map(n => ({ name: n })).forEach(k => {   // undying/persist, printed or granted as it died (CR 702.93, 702.79)
            if (k.name === 'undying' && !ev.plus) found.push({ perm, seat, trig: { text: 'undying', status: 'auto', effect: { targets: [], ops: [{ op: 'reanimate', to: { self: true } }, { op: 'counters', to: { self: true }, kind: '+1/+1', amt: { n: 1 } }], text: 'return it with a +1/+1 counter' } } });
            if (k.name === 'persist' && !ev.minus) found.push({ perm, seat, trig: { text: 'persist', status: 'auto', effect: { targets: [], ops: [{ op: 'reanimate', to: { self: true } }, { op: 'counters', to: { self: true }, kind: '-1/-1', amt: { n: 1 } }], text: 'return it with a -1/-1 counter' } } });
          });
        };
        Object.entries(state.players).forEach(([seat, p]) => {
          if (!isLocalSeat(seat) || p.eliminated) return;
          if (state.mode === 'mp' && seat !== 'me') return;
          p.zones.battlefield.forEach(perm => { if (!perm.faceDown && !(ev.name === 'dies' || ev.name === 'ltb' || ev.name === 'permToGy') || perm.uid !== ev.uid) consider(perm, seat); });
          p.zones.graveyard.forEach(card => { const gf = fxOf(card); if (gf && gf.triggers.some(t => t.zone === 'graveyard')) consider(card, seat, true); });
          (p.emblems || []).forEach(e => consider(e, seat));   // an emblem's triggered abilities work from the command zone (CR 114.4)
        });
        // a creature that just died or left still triggers "when this dies/leaves" (CR 603.10a)
        if ((ev.name === 'dies' || ev.name === 'ltb' || ev.name === 'permToGy') && ev.card && isLocalSeat(ev.seat) && (state.mode !== 'mp' || ev.seat === 'me')) consider(ev.card, ev.seat);
        // Spitemare: the damage triggered it even if the damage then killed it (CR 603.2, 704.3)
        if (ev.name === 'dealtDmg' && ev.card && isLocalSeat(ev.seat) && (state.mode !== 'mp' || ev.seat === 'me')) { const df = findCard(ev.uid); if (!df || df.zone !== 'battlefield') consider(ev.card, ev.seat); }
        // an Aura that went to the graveyard with its creature still sees it die (CR 603.10a)
        if ((ev.name === 'attachedDies' || ev.name === 'attachedExiled') && ev.card && isLocalSeat(ev.seat) && (state.mode !== 'mp' || ev.seat === 'me')) { const af = findCard(ev.uid); if (!af || af.zone !== 'battlefield') consider(ev.card, ev.seat); }
        // the Ring's abilities trigger off your Ring-bearer (CR 701.54c)
        if (ev.name === 'attack' || ev.name === 'combatDamagePlayer' || ev.name === 'block') fxRingTrigs(ev).forEach(x => found.push(x));
        for (const { perm, seat, trig, bev } of found) {
          if (fxTrigSuppressed(ev, seat)) continue;
          await fxPutTrigger(perm, seat, trig, bev || ev);
          for (let k = fxEtbExtra(ev, seat) + fxChosenTrigExtra(perm, seat) + fxEvTrigExtra(ev, seat); k > 0; k--) await fxPutTrigger(perm, seat, trig, bev || ev);
        }
      }
    } finally { fxFlushing = false; }
    if (state.stack.length) fxAfterStackChange();
  }
  function fxRingTrigs(ev) {
    const out = [];
    const rbUid = ev.name === 'block' ? ev.blocking : ev.uid;
    const rb = rbUid && cardByUid(rbUid); if (!rb || !rb.ringBearer) return out;
    const seat = fxCtrlOf(rbUid); const p = seat && P(seat);
    if (!p || !isLocalSeat(seat) || (state.mode === 'mp' && seat !== 'me')) return out;
    const lv = p.ring || 0;
    if (ev.name === 'attack' && lv >= 2) out.push({ perm: rb, seat, trig: { text: 'The Ring: whenever your Ring-bearer attacks, draw a card, then discard a card.', status: 'auto', event: ['attack'], effect: { targets: [], ops: [{ op: 'draw', who: { you: true }, amt: { n: 1 } }, { op: 'discard', who: { you: true }, amt: { n: 1 }, random: false }] } } });
    if (ev.name === 'block' && lv >= 3 && ev.uid) out.push({ perm: rb, seat, trig: { text: "The Ring: whenever your Ring-bearer becomes blocked by a creature, that creature's controller sacrifices it at end of combat.", status: 'auto', event: ['block'], effect: { targets: [], ops: [{ op: 'ringSac', uid: ev.uid }] } } });
    if (ev.name === 'combatDamagePlayer' && lv >= 4) out.push({ perm: rb, seat, trig: { text: 'The Ring: whenever your Ring-bearer deals combat damage to a player, each opponent loses 3 life.', status: 'auto', event: ['combatDamagePlayer'], effect: { targets: [], ops: [{ op: 'loseLife', who: { group: { each: 'opponent' } }, amt: { n: 3 } }] } } });
    return out;
  }
  // end of combat: creatures that blocked a Ring-bearer at level 3 are sacrificed by their controllers
  function fxRingSacNow() {
    const r = state.fxRingSac; if (!r || r.turn !== state.turn || !r.uids.length) return;
    state.fxRingSac = null;
    r.uids.forEach(u => {
      const f = findCard(u); if (!f || f.zone !== 'battlefield') return;
      if (isLocalSeat(f.seat)) { moveCard(u, f.card.owner || f.seat, 'graveyard', { silent: true }); fxSacrificed(f.seat, f.card); log(`${pname(f.seat)} sacrificed ${nm(f.card)} at end of combat (it blocked the Ring-bearer).`); }
      else fxRemote({ kind: 'card', uid: u }, 'sacThis', { why: 'it blocked the Ring-bearer' });
    });
    requestRender();
  }
  // Roaming Throne: a creature of the chosen type has its triggered abilities trigger an additional time (CR 603.2d)
  function fxChosenTrigExtra(perm, seat, onStack) {
    if (!P(seat)) return 0;
    let n = 0;
    // Echoes of Eternity: a colorless spell you control, or another colorless permanent you control
    fxStaticsWhere(st => !!(st.trigDouble && st.trigDouble.colorless)).filter(h => h.seat === seat).forEach(({ card: src }) => { if (!["W", "U", "B", "R", "G"].some(l => fxHasColor(perm, l)) && (onStack || perm.uid !== src.uid)) n++; });
    // Cloud, Midgar Mercenary: while equipped, its triggers and those of Equipment attached to it
    if (!onStack) fxStaticsWhere(st => !!(st.trigDouble && st.trigDouble.selfEquip)).filter(h => h.seat === seat).forEach(({ card: src }) => {
      const isEq = (e) => /equipment/i.test(fxTypeLine(e));
      if (!Object.values(state.players).some(p => (p.zones.battlefield || []).some(e => e.attachedTo === src.uid && isEq(e)))) return;
      if (perm.uid === src.uid || (perm.attachedTo === src.uid && isEq(perm))) n++;
    });
    if (onStack || !typesOf(perm).isCreature) return n;
    P(seat).zones.battlefield.forEach(t => {
      if (!t.chosen || t.faceDown) return;
      const tf = fxOf(t); if (!tf || !tf.statics.some(s => s.trigDoubleChosen)) return;
      if (fxMatches(perm, String(t.chosen))) n++;
    });
    // Annie Joins Up (legendary creatures), Harmonic Prodigy (Shamans, and Wizards other than itself)
    fxStaticsWhere(st => !!st.trigDouble && !st.trigDouble.colorless && !st.trigDouble.selfEquip).filter(h => h.seat === seat).forEach(({ card: src, st }) => {
      const d = st.trigDouble, tl = fxTypeLine(perm).toLowerCase();
      if (d.legendary && typesOf(perm).isLegendary) n++;
      else if (d.powMax != null) { const pt = effectivePT(perm); if (pt && pt.power <= d.powMax) n++; }   // Delney: power 2 or less
      else if (d.types && d.types.some(w => new RegExp(`\\b${w}\\b`).test(tl) && !(w === d.otherOf && perm.uid === src.uid && !d.types.some(v => v !== w && new RegExp(`\\b${v}\\b`).test(tl))))) n++;
    });
    return n;
  }
  // Veyran (your instant or sorcery spells) and Ancient Greenwarden (lands entering): their triggers happen once more (CR 603.2d)
  function fxEvTrigExtra(ev, seat) {
    const hs = fxStaticsWhere(st => !!st.trigDoubleEv).filter(h => h.seat === seat);
    if (!hs.length) return 0;
    let n = 0;
    hs.forEach(({ st }) => {
      const d = st.trigDoubleEv;
      if (d.spell && ev.name === 'cast' && ev.seat === seat && (ev.types || []).some(t => t === 'instant' || t === 'sorcery')) n++;
      else if (d.land && (ev.name === 'etb' || ev.name === 'etbOther')) { const c = cardByUid(ev.uid); if (c && typesOf(c).isLand) n++; }
      else if (d.attack && (ev.name === 'attack' || ev.name === 'attackOther' || ev.name === 'youAttack')) n++;
      else if (d.dies && (ev.name === 'attachedDies' || ((ev.name === 'dies' || ev.name === 'diesOther') && /creature/i.test(String(ev.typeLine || (cardByUid(ev.uid) || {}).typeLine || ''))))) n++;   // Teysa Karlov   // Isshin, Windcrag Siege
    });
    return n;
  }
  // Panharmonicon, Yarok: "that ability triggers an additional time" (CR 603.2d)
  function fxEtbExtra(ev, seat) {
    if (ev.name !== 'etb' && ev.name !== 'etbOther') return 0;
    const c = cardByUid(ev.uid); if (!c) return 0;
    const t = typesOf(c);
    return fxReplStatics(seat).filter(r => r.etbDouble && (r.etbDouble === 'permanent' || t.isArtifact || t.isCreature)).length;
  }
  async function fxPutTrigger(perm, seat, trig, ev) {
    const name = faceOf(perm).name || perm.name;
    if (trig.status === 'manual' || !trig.effect || trig.effect.status === 'manual' && !(trig.effect.ops || []).length) {
      if (fxHuman(seat)) { advise(`${nm(perm)} triggered: <em>${escapeHtml(String(trig.text || '').replace(/~/g, name))}</em> Do this one by hand.`, 'warning'); toast(`${escapeHtml(name)} triggered. Do it by hand: ${escapeHtml(String(trig.text || '').replace(/~/g, name)).slice(0, 160)}`, 'info'); }
      return;
    }
    if (trig.once && perm._onceDone && perm._onceDone[trig.text] === state.turn) return;
    if (trig.ifCond && !fxCond(trig.ifCond, { controller: seat, srcUid: perm.uid, targets: [], evCounters: ev.counters || null, evUid: ev.uid || null, evWasCreature: !!ev.wasCreature, evNoMana: !!ev.noMana, evSpent: ev.spent != null ? ev.spent : (ev.noMana ? 0 : (ev.mv || 0)), x: 0, caster: ev.seat || null })) return;
    if (trig.ifClause && fxHuman(seat)) {
      const yes = await confirmDialog(`${name} triggered`, `Only if ${String(trig.ifClause).replace(/~/g, name)}. Is that true right now?`, 'Yes');
      if (!yes) return;
    }
    // exert (CR 701.43): chosen as the creature attacks; it won't untap during its controller's next untap step
    if (trig.exert) {
      if (trig.exertOnce && perm._exertedTurn === state.turn) return;
      const what = String(trig.text || '').split('. when you do, ')[1];
      const yes = fxHuman(seat) ? await confirmDialog(`Exert ${name}?`, `If you exert ${name}, it won't untap during your next untap step.${what ? ' When you do: ' + what.replace(/~/g, name) + '.' : ''}`, 'Exert') : true;
      if (!yes) return;
      perm._exertedTurn = state.turn; perm._skipUntap = true; fxDirty(); requestRender();
      log(`${nm(perm)} is exerted. It won't untap during its controller's next untap step.`);
      if (!(trig.effect.ops || []).length) return;
    }
    const extra = { evBatch: ev.batchUids || null, evCounters: ev.counters || null, evWasCreature: !!ev.wasCreature, evNoMana: !!ev.noMana, x: (ev.name === 'etb' || ev.name === 'castSelf') && ev.uid === perm.uid ? (ev.x || 0) : 0, castN: ev.nAll || 0, castIS: ev.nIS || 0, evMv: ev.mv || 0, evSpent: ev.spent != null ? ev.spent : (ev.noMana ? 0 : (ev.mv || 0)), evAmt: ev.amt || ev.n || 0, evUid: ev.evTarget || ((ev.name === 'attachedDies' || ev.name === 'attachedExiled') ? ev.dead || null : ev.alone || ev.uid || null), caster: ev.name === 'oppUnblockedYou' ? ev.attSeat || null : trig.filter && trig.filter.cursed ? perm.enchantedPlayer || null : trig.active ? ev.active || null : ev.seat && (ev.name === 'cast' || ev.name === 'oppCast' || ev.name === 'oppDraw' || ev.name === 'draw' || ev.name === 'lifeLoss' || ev.name === 'lifeGain' || ev.name === 'sacrifice' || ev.name === 'diesOther' || ev.name === 'cardToGy' || ev.name === 'etbOther' || ev.name === 'targeted' || ev.name === 'untapped') ? ev.seat : null, damagedPlayer: ev.damaged || null, defending: ev.defending || null, attacker: ev.name === 'youAttack' ? ev.seat || null : null, kindLabel: trig.keyword ? `(${trig.text})` : 'trigger' };
    // Phyrexian Obliterator: "that source's controller"
    if (ev.name === 'dealtDmg' && ev.srcSeat && P(ev.srcSeat)) extra.caster = ev.srcSeat;
    // a modal trigger chooses its modes as it goes on the stack (CR 700.2b)
    if (trig.effect.modal) {
      const picks = await fxChooseModes(trig.effect.modal, perm, seat, name);
      if (!picks || !picks.length) { advise(`${nm(perm)}'s trigger had no mode it could use.`, 'log', '700.2b'); return; }
      trig = Object.assign({}, trig, { effect: fxMergeModes(trig.effect.modal, picks) });
    }
    // Scrap Trawler: "target ... card with lesser mana value" than the card that triggered it
    if ((trig.effect.targets || []).some(t => t.mvLessEv)) trig = Object.assign({}, trig, { effect: Object.assign({}, trig.effect, { targets: trig.effect.targets.map(t => t.mvLessEv ? Object.assign({}, t, { mvMax: (ev.mv || 0) - 1 }) : t) }) });
    const tg = await fxChooseTargets(trig.effect, perm, seat, 0);
    if (tg === null) { if ((trig.effect.targets || []).length) advise(`${nm(perm)}'s trigger had no legal target and was removed.`, 'log', '603.3d'); if (!(trig.effect.targets || []).every(s => s.upTo)) return; }
    if (trig.once) perm._onceDone = Object.assign({}, perm._onceDone, { [trig.text]: state.turn });
    const eff2 = trig.ifCond ? Object.assign({}, trig.effect, { ops: [{ op: 'if', cond: trig.ifCond, ops: trig.effect.ops || [] }] }) : trig.effect;
    extra.isTrigger = true;
    fxPushAbility(perm, seat, eff2, tg || [], extra);
  }
  // choose modes for a modal ability; returns mode indexes, null if cancelled
  async function fxChooseModes(md, src, seat, label) {
    const labels = md.effects.map((e2, i) => ({ label: fxModeLabel(src, e2, i, label), value: String(i) }));
    const need = md.choose === 'any' ? labels.length : (md.choose || 1);
    const used = md.notChosen && src ? (md.notChosen === 'turn' ? (src._modesUsed && src._modesUsed.turn === state.turn ? src._modesUsed.list : []) : (src._modesEver || [])) : [];
    const usable = (i) => !used.includes(i) && md.effects[i].status !== 'manual' && fxCandidatesOk(md.effects[i], seat, src.uid);
    const picks = [];
    const remember = (ps) => { if (md.notChosen && src && ps && ps.length) { if (md.notChosen === 'turn') src._modesUsed = { turn: state.turn, list: used.concat(ps) }; else src._modesEver = used.concat(ps); } return ps; };
    if (!fxHuman(seat)) {
      // AI: modes that hurt it go last
      const order = md.effects.map((e2, i) => i).filter(usable).sort((a, b) => fxModeCost(md.effects[a]) - fxModeCost(md.effects[b]));
      picks.push(...order.slice(0, md.upTo ? Math.min(need, Math.max(1, order.filter(i => fxModeCost(md.effects[i]) <= 1).length)) : need));
      return remember(picks);
    }
    for (let k = 0; k < need; k++) {
      const left = labels.filter(l => !picks.includes(+l.value) && !used.includes(+l.value));
      if (!left.length) break;
      const v = await ask({ title: `${label}: choose ${need > 1 ? `mode ${k + 1}${md.upTo ? '' : ` of ${need}`}` : 'one'}`, fields: [{ key: 'm', type: 'select', label: 'Mode', options: ((md.upTo && k > 0) ? [{ label: 'No more modes', value: '-1' }] : []).concat(left), value: left[0].value }], ok: 'Choose' });
      if (!v) return k ? remember(picks) : null;
      if (v.m === '-1') break;
      if (used.includes(+v.m)) continue;
      picks.push(+v.m);
    }
    return remember(picks);
  }
  function fxModeCost(e) { return (e.ops || []).reduce((s, o) => s + (o.op === 'loseLife' && o.who && o.who.you ? (o.amt && o.amt.n) || 1 : 0), 0); }
  // several chosen modes as one effect: their targets in a row, each mode's target numbers moved along
  function fxMergeModes(md, picks) {
    const out = { targets: [], ops: [], unparsed: [], status: 'auto', text: md.text };
    for (const mi of picks) {
      const e = md.effects[mi]; const off = out.targets.length;
      const shift = (o, isOp) => {
        if (Array.isArray(o)) return o.map(x => shift(x, false));
        if (!o || typeof o !== 'object') return o;
        const r = {}; const op = 'op' in o;
        for (const [k, v] of Object.entries(o)) {
          if (!op && k === 't' && typeof v === 'number') r[k] = v + off;
          else if ((k === 'controllerOf' || k === 'ownerOf') && typeof v === 'number') r[k] = v + off;
          else r[k] = shift(v, false);
        }
        return r;
      };
      out.targets = out.targets.concat(e.targets || []);
      out.ops = out.ops.concat(shift(e.ops || [], true));
      if (e.x) out.x = true;
    }
    return out;
  }
  // how many spells (and noncreature spells) each player has cast this turn, this one included
  function fxCountCast(seat, types, colors) {
    const log = state.fxCastLog || (state.fxCastLog = {});
    const e = log[seat] && log[seat].turn === state.turn ? log[seat] : (log[seat] = { turn: state.turn, all: 0, non: 0, cols: '' });
    e.all++; if (!types.includes('creature')) e.non++; if (types.includes('instant') || types.includes('sorcery')) e.is = (e.is || 0) + 1;
    // every player's spells by turn, for "if no spells were cast last turn" (Innistrad werewolves)
    { const hh = state.fxCastByTurn || (state.fxCastByTurn = {}); const ht = hh[state.turn] || (hh[state.turn] = { all: 0, by: {} }); ht.all++; ht.by[seat] = (ht.by[seat] || 0) + 1; Object.keys(hh).forEach(k => { if (+k < state.turn - 2) delete hh[k]; }); }
    String(colors || '').replace(/[^WUBRG]/g, '').split('').forEach(k => { if (k && !(e.cols || '').includes(k)) e.cols = (e.cols || '') + k; });
    return { nAll: e.all, nNon: types.includes('creature') ? 0 : e.non, nIS: (types.includes('instant') || types.includes('sorcery')) ? (e.is || 0) : 0 };
  }
  function fxCastTriggers(c, seat, x, noMana, fromHand = true) {
    // on the stack, X counts toward mana value (CR 202.3e)
    const mv = (c.cmc || 0) + (x || 0) * (String(faceOf(c).manaCost || c.manaCost || '').match(/\{X\}/gi) || []).length;
    const t = typesOf(c);
    const types = ['creature', 'artifact', 'enchantment', 'instant', 'sorcery', 'planeswalker', 'land', 'battle'].filter(k => t['is' + k[0].toUpperCase() + k.slice(1)]);
    if ((c.colors || '').length > 1) types.push('multicolored');
    if (!String(c.colors || '').replace(/[^WUBRG]/g, '').length) types.push('colorless');
    if (t.isLegendary) types.push('legendary');
    ['aura', 'equipment', 'vehicle'].forEach(s => { if (new RegExp(`\\b${s}\\b`, 'i').test(faceOf(c).typeLine || c.typeLine || '')) types.push(s); });
    // mana spent to cast it (Liberator): the table takes the cost as paid, less creatures tapped for convoke; a free cast spends none
    const spent = noMana ? 0 : Math.max(0, mv - ((c._convoked || []).length));
    const ev = Object.assign({ seat, uid: c.uid, mv, spent, types, typeLine: fxTypeLine(c), cols: String(c.colors || '').replace(/[^WUBRG]/g, ''), noMana: !!noMana, notHand: !fromHand }, fxCountCast(seat, types, c.colors));
    { const pc = P(seat); if (pc && pc.nextUncounter === state.turn) { pc.nextUncounter = null; c._uncounterTurn = state.turn; } }
    { const pc = P(seat); if (pc && pc.fxNextCrPlus && pc.fxNextCrPlus.turn === state.turn && t.isCreature) { pc.fxEnterPlus = { uid: c.uid, turn: state.turn, n: pc.fxNextCrPlus.n }; pc.fxNextCrPlus = null; } }
    // every spell's name is remembered for the rest of the game (Approach of the Second Sun)
    { const pc = P(seat); if (pc) { const k = String(c.name || '').toLowerCase(); pc.castNames = pc.castNames || {}; pc.castNames[k] = (pc.castNames[k] || 0) + 1; } }
    const cfx = fxOn() ? fxOf(c) : null;
    for (let i = 0; cfx && i < (cfx.cascade || 0); i++) fxPushAbility(c, seat, { ops: [{ op: 'cascade', mv: c.cmc || 0 }], targets: [], text: 'Cascade' }, [], { kindLabel: 'cascade trigger' });
    // Rain of Riches (CR 702.85c): each one gives the first spell each turn paid with Treasure mana its own cascade. Mana is tapped by hand, so the caster says whether a Treasure paid
    { const rains = fxOn() ? fxStaticsWhere(st => st.treasureCascade && st.status === 'auto').filter(h => h.seat === seat) : []; const pc = P(seat);
      if (rains.length && !noMana && pc && pc._rainTurn !== state.turn && isLocalSeat(seat)) {
        const hasTr = pc.zones.battlefield.some(o => /\btreasure\b/i.test(fxTypeLine(o)) && !o.tapped) || (pc._trSacTurn === state.turn && (pc._trSacSeq || 0) > (pc._castSeqPrev || 0));
        if (hasTr) (async () => {
          const yes = fxHuman(seat) ? await confirmDialog('Rain of Riches', `Will you spend mana from a Treasure to cast ${nm(c)}? If you do, it has cascade.`, 'Yes, a Treasure pays') : (pc._trSacTurn === state.turn && (pc._trSacSeq || 0) > (pc._castSeqPrev || 0));
          if (!yes || pc._rainTurn === state.turn) return;
          pc._rainTurn = state.turn;
          log(`${pname(seat)} spent Treasure mana on ${nm(c)}, so it has cascade (Rain of Riches).`);
          rains.forEach(() => fxPushAbility(c, seat, { ops: [{ op: 'cascade', mv: c.cmc || 0 }], targets: [], text: 'Cascade' }, [], { kindLabel: 'cascade trigger' }));
          requestRender();
        })().catch(e => console.warn(e));
      }
      if (pc) pc._castSeqPrev = state._fxSeq = (state._fxSeq || 0) + 1; }
    if (c._sacCopies) { const n = c._sacCopies; c._sacCopies = 0; fxPushAbility(c, seat, { ops: [{ op: 'storm', uid: c.uid, n }], targets: [], text: `When you do, copy this spell for each creature sacrificed this way (${n}).` }, [], { kindLabel: 'reflexive trigger', isTrigger: true }); }
    if (c._casualty) { c._casualty = false; fxPushAbility(c, seat, { ops: [{ op: 'storm', uid: c.uid, n: 1 }], targets: [], text: 'Casualty: copy this spell. You may choose new targets for the copy.' }, [], { kindLabel: 'casualty trigger', isTrigger: true }); }
    if (cfx && cfx.storm) {
      // storm: copy it once for each other spell cast this turn, by anyone (CR 702.40)
      const lg = state.fxCastLog || {};
      const n = Object.values(lg).reduce((s, e) => s + (e && e.turn === state.turn ? e.all : 0), 0) - 1;
      if (n > 0) for (let i = 0; i < cfx.storm; i++) fxPushAbility(c, seat, { ops: [{ op: 'storm', uid: c.uid, n }], targets: [], text: `Storm: copy it ${n} time${n === 1 ? '' : 's'}` }, [], { kindLabel: 'storm trigger' });
    }
    // "when you cast this spell" (Kozilek, Emrakul): the trigger goes on the stack above the spell (CR 603.2)
    if (cfx) for (const tr of (cfx.triggers || [])) if ((tr.event || []).includes('castSelf')) { const times = 1 + fxChosenTrigExtra(c, seat, true); for (let k = 0; k < times; k++) fxPutTrigger(c, seat, tr, Object.assign({ name: 'castSelf', x: x || 0 }, ev)).catch(e => console.warn(e)); }
    fxEvent('cast', ev);
    fxEvent('oppCast', ev);
    // "whenever ~ becomes the target of a spell" (Goldspan Dragon): targets were chosen as the spell was cast (CR 601.2c)
    const it = state.stack.find(x => x.card && x.card.uid === c.uid);
    const seen = new Set();
    ((it && it.fx && it.fx.targets) || []).flat().forEach(o => { if (!o || !o.uid || o.kind === 'player' || seen.has(o.uid)) return; seen.add(o.uid); const f = findCard(o.uid); if (f && f.zone === 'battlefield' && isLocalSeat(f.seat)) fxEvent('targeted', { uid: o.uid, seat, spell: true }); });
    if (seat === 'me') mpSend('fx', { op: 'cast', n: String(c.name).slice(0, 80), u: String(c.uid).slice(0, 40), mv, ty: types, co: String(c.colors || '').replace(/[^WUBRG]/g, '').slice(0, 5), nm: noMana ? 1 : 0, nh: fromHand ? 0 : 1 });
  }

  // ── Activated abilities (CR 602) and loyalty abilities (CR 606) ──
  // "{cost}, exile ~ from your graveyard: ..." works only while the card is in your graveyard (CR 602.2, 113.6k)
  function fxGyAbility(ab) { return !!(ab && /(?:~|\bthis card) from your graveyard\b/.test(String(ab.costText || ''))); }
  // Twitching Doll: a mana ability that also puts a counter on its source; tapping it for mana does both (CR 605.3)
  function fxManaRider(c) {
    if (!FX || !fxOn() || !c || c.faceDown) return;
    const fx = fxOf(c); if (!fx) return;
    const ms = fx.activated.filter(ab => ab.kind === 'mana');
    if (ms.length !== 1 || !ms[0].rider || !ms[0].rider.counter) return;
    c.counters = c.counters || {};
    fxCountersLocal(c, ms[0].rider.counter, 1);
    fxDirty();
  }
  // Koma, Arrest: a permanent whose activated abilities can't be activated this turn (or while enchanted)
  function fxNoActivate(c) { if (!c) return false; if (c.eotFlags && c.eotFlags.noAct) return true; const g = fxGrants().get(c.uid); return !!(g && g.noAct); }
  function fxActivatedOf(c) {
    const fx = fxOf(c);
    if (!fx || fxNoActivate(c)) return [];
    return fx.activated.map((ab, i) => ({ ab, i })).filter(({ ab }) => ab.kind !== 'mana' && ab.status !== 'none' && ab.effect && !fxGyAbility(ab) && !(ab.minLore && ((c.counters && c.counters.lore) || 0) < ab.minLore));
  }
  // a mode as the card prints it: its own bullet line from the Oracle text, else the parsed wording with a capital
  function fxModeLabel(c, e2, i, nm) {
    const raw = String(e2.label || e2.text || 'Mode ' + (i + 1)).replace(/~/g, nm).replace(/\.$/, '');
    const key = (t) => String(t).toLowerCase().replace(/this spell|this creature|this permanent/g, '~').split(String(nm || '\u0001').toLowerCase()).join('~').replace(/[^a-z0-9~{}+]/g, '');
    const want = key(String(e2.label || e2.text || '').replace(/~/g, nm));
    const f = c ? faceOf(c) : {}; const oracle = String((c && (f.oracle != null ? f.oracle : c.oracle)) || '');
    for (const line of oracle.split('\n')) { const t = line.replace(/^\s*[•▪●]\s*/, '').trim(); if (want && t && key(t) === want) return t.replace(/\.$/, ''); }
    return raw.charAt(0).toUpperCase() + raw.slice(1);
  }
  function fxAbilityFull(c, ab) {
    { const lu = /^((?:\{[^}]+\})+): put a level counter on ~\. activate only as a sorcery$/.exec(String(ab.text || '')); if (lu) return 'Level up ' + lu[1].toUpperCase(); }
    if (ab.stationAb) return 'Station (tap another creature: charge counters equal to its power)';
    const name = faceOf(c).name || c.name;
    let s = String(ab.text || '').replace(/~/g, name);
    // show the card's own wording (the parser keeps a lower-case copy), matched line by line
    const f = faceOf(c); const oracle = String((f.oracle != null ? f.oracle : c.oracle) || '');
    const norm = (t) => t.toLowerCase().replace(/[−–]/g, '-').replace(/[.\s]+$/, '').trim();
    const want = norm(s);
    if (want) for (const line of oracle.split('\n')) { const n = norm(line); if (n && (n === want || n.startsWith(want))) { s = line.trim().replace(/\.$/, ''); if (norm(s) !== want) s = s.slice(0, want.length); return s; } }
    // looser match: the parser can drop quotes or reword "this creature", so compare letters and digits only
    if (want) { const key = (t) => t.toLowerCase().replace(new RegExp(name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), '~').replace(/this (?:creature|artifact|enchantment|land|permanent|card)/g, '~').replace(/[^a-z0-9~{}]/g, ''); const w = key(s);
      for (const line of oracle.split('\n')) { const k = key(line); if (w.length > 8 && k && (k === w || k.startsWith(w) || w.startsWith(k))) return line.trim().replace(/\.$/, ''); } }
    return s.charAt(0).toUpperCase() + s.slice(1).replace(/\{([a-z0-9\/]+)\}/g, (m, x) => '{' + x.toUpperCase() + '}');
  }
  function fxAbilityLabel(c, ab) {
    if (ab.crew) return `Crew ${ab.cost.crew} (it becomes a creature this turn)`;
    if (ab.saddle) return `Saddle ${ab.cost.crew} (it becomes saddled this turn, as a sorcery)`;
    const s = fxAbilityFull(c, ab);
    if (s.length <= 100) return s; const cut = s.slice(0, 98); const sp = cut.lastIndexOf(' '); return (sp > 70 ? cut.slice(0, sp) : cut).replace(/[,;:\s]+$/, '') + '…';
  }
  function fxAbilityTitle(c, ab) { return ab.crew ? '' : fxAbilityFull(c, ab); }
  async function fxActivate(c, idx) {
    const loc = findCard(c.uid);
    if (!loc || !isLocalSeat(loc.seat)) return;
    const seat = loc.seat;
    const fx = fxOf(c);
    const ab = fx && fx.activated[idx];
    if (!ab) return;
    const cost = ab.cost || {};
    const name = faceOf(c).name || c.name;
    const t = typesOf(c);
    if (fxGyAbility(ab) && !rulesGate(loc.zone === 'graveyard', `${escapeHtml(name)}'s ability works only from your graveyard.`, '113.6k')) return;
    // Forge Anew: "during your turn, you may activate equip abilities any time you could cast an instant"
    const equipFast = ab.equip && state.activeSeat === seat && fxStaticsWhere(st => !!st.equipInstant).some(h => h.seat === seat);
    if (ab.kind === 'loyalty' || (ab.sorcery && !equipFast)) {
      if (!rulesGate(isMyTurn() && MAIN_PHASES.includes(state.phase) && state.stack.length === 0, `${escapeHtml(name)}'s ability can only be activated at sorcery speed.`, ab.kind === 'loyalty' ? '606.3' : '602.5d')) return;
    }
    if (ab.kind === 'loyalty' && c._loyaltyTurn === state.turn && !rulesGate(false, `${escapeHtml(name)} has already used a loyalty ability this turn.`, '606.3')) return;
    // Birgi: creatures you control can boast twice each turn
    const abMax = ab.boast && t.isCreature && typeof fxStaticsWhere === 'function' && fxStaticsWhere(st => !!st.boastTwice).some(x => x.seat === seat) ? 2 : 1;
    if (ab.limitOnce && c._abUsed && c._abUsed[idx] === state.turn && (c._abUsedN && c._abUsedN[idx] || 1) >= abMax && !rulesGate(false, abMax > 1 ? `That ability can only be activated twice each turn.` : `That ability can only be activated once each turn.`, '602.5b')) return;
    if (ab.limitYourTurn && !rulesGate(state.activeSeat === seat, `${escapeHtml(name)}'s ability can only be activated during your turn.`, '602.5b')) return;
    if (ab.limitPhase) {
      // "activate only during your upkeep / during combat / before attackers are declared" (CR 602.5b)
      const ph = state.phase, lp = ab.limitPhase;
      const ok = lp === 'upkeep' ? ph === 'upkeep' : lp === 'preAttack' ? ['untap', 'upkeep', 'draw', 'main1', 'beginCombat'].includes(ph) : lp === 'combat' ? COMBAT_PHASES.includes(ph) : lp === 'preBlock' ? !['declareBlockers', 'combat', 'endCombat', 'main2', 'end', 'cleanup'].includes(ph) : lp === 'oppTurn' ? state.activeSeat !== seat : true;
      const say = { upkeep: 'during your upkeep', preAttack: 'during your turn, before attackers are declared', combat: 'during combat', preBlock: 'before blockers are declared', oppTurn: "during an opponent's turn" }[lp];
      if (!rulesGate(ok, `${escapeHtml(name)}'s ability can only be activated ${say}.`, '602.5b')) return;
    }
    if (ab.limitCond && !ab.limitCond.text && !rulesGate(fxCond(ab.limitCond, { controller: seat, srcUid: c.uid, x: 0 }), `${escapeHtml(name)}: ${escapeHtml(String(ab.limit).replace(/~/g, name))}.`, '602.5b')) return;
    if (ab.limitCond && ab.limitCond.text && fxHuman(seat) && !(await confirmDialog(name, `Activate only if ${ab.limitCond.text}. Is that true now?`, 'Activate'))) return;
    if (ab.reconfigure === 'off' && !rulesGate(!!c.attachedTo, `${escapeHtml(name)} isn't attached to a creature, so there's nothing to unattach.`, '702.151a')) return;
    const abLock = fxAbilityLock(seat, c);
    if (abLock && !rulesGate(false, `${abLock} stops you activating that ability during its controller's turn.`, '101.2')) return;
    if (cost.tap && c.tapped && !rulesGate(false, `${escapeHtml(name)} is already tapped.`, '602.5a')) return;
    if (cost.tap && t.isCreature && c.sick && !t.hasHaste && !fxStaticsWhere(st => !!st.abilityHaste).some(h => h.seat === seat) && !rulesGate(false, `${escapeHtml(name)} has summoning sickness, so it can't use {T} abilities yet.`, '302.6')) return;
    if (cost.untap && !c.tapped && !rulesGate(false, `${escapeHtml(name)} must be tapped to pay {Q}.`, '602.5a')) return;
    if (typeof cost.loyalty === 'number' && cost.loyalty < 0 && (c.counters.loyalty || 0) < -cost.loyalty && !rulesGate(false, `${escapeHtml(name)} doesn't have enough loyalty.`, '606.6')) return;
    if (cost.removeCounters && (c.counters[cost.removeCounters.kind] || 0) < cost.removeCounters.n && !rulesGate(false, `${escapeHtml(name)} doesn't have enough counters.`, '602.5a')) return;
    let x = 0;
    if (cost.loyalty === 'X' || ab.effect.x || /\{x\}/i.test(cost.mana || '')) { const n = await askNumber(`${name}: choose X`, 1, 'X', 0, 99); if (n === null) return; x = n; }
    // a modal ability chooses its modes as it's activated (CR 700.2)
    let abEff = ab.effect;
    if (abEff && abEff.modal) { const picks = await fxChooseModes(abEff.modal, c, seat, name); if (!picks || !picks.length) return; abEff = fxMergeModes(abEff.modal, picks); }
    if (cost.sacSelf && fxNoSac(c)) { toast(`${escapeHtml(name)} can't be sacrificed.`, 'warn', '701.17'); return; }
    const tg = await fxChooseTargets(abEff, c, seat, x);
    if (tg === null) return;
    let discards = [];
    if (cost.discard) {
      const pool = P(seat).zones.hand.filter(h => (!cost.discardKind || (cost.discardKind === 'nonland' ? !typesOf(h).isLand : fxMatches(h, cost.discardKind))) && (!cost.discardMvX || (h.cmc || 0) === x));
      const what = cost.discardMvX ? `card with mana value ${x}` : cost.discardKind ? `${cost.discardKind} card` : 'card';
      if (pool.length < cost.discard) { toast(`You need ${cost.discard === 1 ? (/^[aeiou]/.test(what) ? 'an ' : 'a ') + what : cost.discard + ' ' + what + 's'} in hand to discard.`, 'warn', '602.2b'); return; }
      const got = await fxPick({ title: `${name}: discard ${cost.discard === 1 ? (/^[aeiou]/.test(what) ? 'an ' : 'a ') + what : cost.discard + ' cards'}`, cards: pool.map(card => ({ card })), min: cost.discard, max: cost.discard, ok: 'Discard' });
      if (!got) return;
      discards = got;
    }
    let gyExile = [];
    if (cost.exileGy) {
      const want = cost.exileGy.n || 1, flt = cost.exileGy.filter;
      const pool = P(seat).zones.graveyard.filter(x => !flt || flt.split(' and/or ').some(k => fxMatches(x, k)));
      if (pool.length < want) { toast(`You need ${want} ${flt ? escapeHtml(flt) + ' ' : ''}card${want === 1 ? '' : 's'} in your graveyard to exile.`, 'warn', '118.3'); return; }
      if (fxHuman(seat)) { gyExile = await fxPick({ title: `${name}: exile ${want === 1 ? 'a card' : want + ' cards'} from your graveyard`, cards: pool.map(card => ({ card })), min: want, max: want, ok: 'Exile' }); if (!gyExile) return; }
      else gyExile = pool.slice(0, want).map(x => x.uid);
    }
    let sacPower = 0, sacMv = 0;
    let sacUids = [];
    if (cost.sac && !(cost.sac.n === 'X' && !x)) {
      const pool = P(seat).zones.battlefield.filter(x => (!cost.sac.other || x.uid !== c.uid) && !fxNoSac(x) && (cost.sac.kind === 'permanent' || (cost.sac.kind === 'token' ? x.isToken : cost.sac.kind === 'nonland permanent' ? !typesOf(x).isLand : fxMatches(x, cost.sac.kind))));
      const sn = cost.sac.n === 'X' ? x : (cost.sac.n || 1);
      if (pool.length < sn) { toast(sn === 1 ? `You have no ${escapeHtml(cost.sac.kind)} to ${cost.sac.exile ? 'exile' : 'sacrifice'}.` : `You need ${sn} ${escapeHtml(cost.sac.kind.split(' or ').map(w => w + 's').join(' and/or '))} to ${cost.sac.exile ? 'exile' : 'sacrifice'}, and you have ${pool.length}.`, 'warn', '602.2b'); return; }
      const plural = cost.sac.kind.split(' or ').map(w => w + 's').join(' and/or ');
      if (fxHuman(seat)) { sacUids = await fxPick({ title: sn === 1 ? `${name}: ${cost.sac.exile ? 'exile' : 'sacrifice'} ${/^[aeiou]/.test(cost.sac.kind) ? 'an' : 'a'} ${cost.sac.other ? 'other ' : ''}${cost.sac.kind}` : `${name}: ${cost.sac.exile ? 'exile' : 'sacrifice'} ${sn} ${cost.sac.other ? 'other ' : ''}${plural}`, cards: pool.map(card => ({ card })), min: sn, max: sn, ok: cost.sac.exile ? 'Exile' : 'Sacrifice' }); if (!sacUids || sacUids.length < sn) return; }
      else sacUids = pool.slice().sort(fxWorst).slice(0, sn).map(x => x.uid);
    }
    // crew N: tap any untapped creatures you control with total power N or more (CR 702.122)
    let crewUids = [];
    if (cost.crew) {
      const pool = P(seat).zones.battlefield.filter(x => x.uid !== c.uid && !x.tapped && typesOf(x).isCreature);
      const pw = (x) => { const pt = effectivePT(x); return pt ? Math.max(0, pt.power) : 0; };
      // saddle N works like crew, as a sorcery (CR 702.171)
      const verb = cost.saddle ? 'saddle' : 'crew', Verb = cost.saddle ? 'Saddle' : 'Crew', rule = cost.saddle ? '702.171' : '702.122';
      if (pool.reduce((s, x) => s + pw(x), 0) < cost.crew) { toast(`You need other untapped creatures with total power ${cost.crew} to ${verb} ${escapeHtml(name)}.`, 'warn', rule); return; }
      if (fxHuman(seat)) {
        crewUids = await fxPick({ title: `${name}: ${verb} ${cost.crew}`, sub: `Tap creatures with total power ${cost.crew} or more.`, cards: pool.map(card => ({ card })), min: 1, max: pool.length, ok: Verb });
        if (!crewUids || !crewUids.length) return;
        const tot = crewUids.reduce((s, u) => s + pw(cardByUid(u)), 0);
        if (tot < cost.crew) { toast(`Those creatures have total power ${tot}. ${Verb} ${cost.crew} needs ${cost.crew}.`, 'warn', rule); return; }
      } else {
        let tot = 0;
        for (const x of pool.slice().sort((a, b) => pw(a) - pw(b))) { if (tot >= cost.crew) break; crewUids.push(x.uid); tot += pw(x); }
      }
    }
    // station (CR 702.184): tap another untapped creature you control; its power is how many charge counters go on
    let stationUid = null;
    if (cost.station) {
      const pool = P(seat).zones.battlefield.filter(x => x.uid !== c.uid && !x.tapped && typesOf(x).isCreature);
      const pw = (x) => { const pt = effectivePT(x); return pt ? Math.max(0, pt.power) : 0; };
      if (!pool.length) { toast(`You need another untapped creature to station ${escapeHtml(name)}.`, 'warn', '702.184'); return; }
      if (fxHuman(seat)) { const pk = await fxPick({ title: `${name}: station`, sub: 'Tap another creature. Its power is how many charge counters go on.', cards: pool.map(card => ({ card, note: `power ${pw(card)}` })), min: 1, max: 1, ok: 'Tap it' }); if (!pk || !pk.length) return; stationUid = pk[0]; }
      else stationUid = pool.slice().sort((a, b) => pw(b) - pw(a))[0].uid;
    }
    // The Shire: "tap an untapped creature you control" as a cost; summoning sickness doesn't stop it (CR 302.6)
    let tapOwnUids = [];
    if (cost.tapOwn && typeof cost.tapOwn.n === 'number') {
      const to = cost.tapOwn;
      const pool = P(seat).zones.battlefield.filter(x => !x.tapped && !x.isAbility && (!(to.other || cost.tap) || x.uid !== c.uid) && fxMatches(x, to.kind));
      if (pool.length < to.n) { toast(`You need ${to.n === 1 ? 'an untapped ' + escapeHtml(to.kind) : to.n + ' untapped ' + escapeHtml(to.kind) + 's'} to tap for ${escapeHtml(name)}.`, 'warn', '118.3'); return; }
      if (fxHuman(seat) && pool.length > to.n) { tapOwnUids = await fxPick({ title: `${name}: tap ${to.n === 1 ? 'an untapped ' + to.kind : to.n + ' untapped ' + to.kind + 's'} you control`, cards: pool.map(card => ({ card })), min: to.n, max: to.n, ok: 'Tap' }); if (!tapOwnUids || tapOwnUids.length < to.n) return; }
      else tapOwnUids = pool.slice().sort(fxWorst).slice(0, to.n).map(x => x.uid);
    }
    // Tekuthal: "remove three counters from among other artifacts, creatures, and planeswalkers you control" (CR 118.3)
    let rmAmong = [];
    if (cost.rmAmong) {
      const ra = cost.rmAmong;
      const pool = P(seat).zones.battlefield.filter(x => (!ra.other || x.uid !== c.uid) && ra.kinds.some(k => fxMatches(x, k)) && x.counters && Object.values(x.counters).some(v => v > 0));
      const left = new Map(pool.map(x => [x.uid, Object.assign({}, x.counters)]));
      const total = () => [...left.values()].reduce((s, cs) => s + Object.values(cs).reduce((a, v) => a + Math.max(0, v), 0), 0);
      if (total() < ra.n) { toast(`You need ${ra.n} counters among your other ${escapeHtml(ra.kinds.join('s, ') + 's')} to activate ${escapeHtml(name)}.`, 'warn', '118.3'); return; }
      for (let i = 0; i < ra.n; i++) {
        const has = pool.filter(x => Object.values(left.get(x.uid)).some(v => v > 0));
        let uid, kind;
        if (fxHuman(seat)) {
          const pk = await fxPick({ title: `${name}: remove a counter (${i + 1} of ${ra.n})`, cards: has.map(card => ({ card, note: Object.entries(left.get(card.uid)).filter(([, v]) => v > 0).map(([k, v]) => `${v} ${k}`).join(', ') })), min: 1, max: 1, ok: 'Remove one' });
          if (!pk || !pk.length) return;
          uid = pk[0];
          const kinds = Object.keys(left.get(uid)).filter(k => left.get(uid)[k] > 0);
          kind = kinds[0];
          if (kinds.length > 1) { const v = await ask({ title: `${name}: which counter?`, ok: 'Remove it', fields: [{ key: 'k', type: 'select', label: 'Counter', value: kinds[0], options: kinds.map(k => ({ label: k, value: k })) }] }); if (!v) return; kind = v.k || kinds[0]; }
        } else {
          const best = has.map(x => ({ x, ks: Object.keys(left.get(x.uid)).filter(k => left.get(x.uid)[k] > 0) })).sort((a, b) => (a.x.controller === seat ? 0 : 1) - (b.x.controller === seat ? 0 : 1))[0];
          uid = best.x.uid; kind = best.ks.includes('-1/-1') ? '-1/-1' : best.ks.find(k => k !== '+1/+1' && k !== 'loyalty') || best.ks[0];
        }
        left.get(uid)[kind]--;
        rmAmong.push({ uid, kind });
      }
    }
    if (cost.energy && ((P(seat).counters.energy || 0) < cost.energy)) { toast(`You need ${cost.energy} energy, and you have ${P(seat).counters.energy || 0}.`, 'warn', '107.14'); return; }
    if ((cost.discardSelf || cost.fromHand) && loc.zone !== 'hand') { toast(`${escapeHtml(name)}'s ability is used from your hand.`, 'warn'); return; }
    checkpoint(`Activate ${name}`);
    sacUids.forEach(u => { const x = cardByUid(u); const pt = x ? effectivePT(x) : null; sacPower += pt ? Math.max(0, pt.power) : 0; sacMv += (x && x.cmc) || 0; if (cost.sac.exile) { moveCard(u, (x && x.owner) || seat, 'exile', { silent: true }); if (x) log(`${pname(seat)} exiled ${nm(x)} to pay the cost.`); return; } moveCard(u, (x && x.owner) || seat, 'graveyard', { silent: true }); if (x) log(`${pname(seat)} sacrificed ${nm(x)}.`); fxSacrificed(seat, x); });
    if (cost.discardSelf) { moveCard(c.uid, seat, 'graveyard', { silent: true }); log(`${pname(seat)} discarded ${nm(c)}.`); fxDiscarded(seat, [c.uid]); }
    if (ab.costLess) advise(`${escapeHtml(name)} costs {${ab.costLess.n}} less for each ${escapeHtml(ab.costLess.each)}.`, 'info');
    // pay costs (CR 602.2b)
    if (cost.tap) setTapped(c, true);
    crewUids.forEach(u => { const x = cardByUid(u); if (x) setTapped(x, true); });
    tapOwnUids.forEach(u => { const x = cardByUid(u); if (x) { setTapped(x, true); log(`${pname(seat)} tapped ${nm(x)} to activate ${nm(c)}.`); } });
    if (crewUids.length) log(`${pname(seat)} ${cost.saddle ? 'saddled' : 'crewed'} ${nm(c)} with ${crewUids.map(u => nm(cardByUid(u))).join(', ')}.`);
    if (stationUid) { const x = cardByUid(stationUid); if (x) { const pt = effectivePT(x); sacPower = pt ? Math.max(0, pt.power) : 0; setTapped(x, true); log(`${pname(seat)} tapped ${nm(x)} to station ${nm(c)}.`); } }
    if (cost.untap) setTapped(c, false);
    if (typeof cost.loyalty === 'number') {
      // a + loyalty cost puts loyalty counters: "if you would put" replacements apply (Lae'zel, Vorinclex), "if an effect would put" ones don't (Doubling Season)
      let add = cost.loyalty;
      if (add > 0) { const reps = fxReplStatics(seat); reps.forEach(r => { if (r.counterAddYou) add += r.counterAddYou; }); reps.forEach(r => { if (r.counterMultYou) add *= r.counterMultYou; }); }
      c.counters.loyalty = (c.counters.loyalty || 0) + add;
    }
    if (cost.loyalty === 'X') c.counters.loyalty = (c.counters.loyalty || 0) - x;
    if (ab.kind === 'loyalty') c._loyaltyTurn = state.turn;
    if (ab.limitOnce) { const again = c._abUsed && c._abUsed[idx] === state.turn; c._abUsedN = Object.assign({}, c._abUsedN, { [idx]: again ? ((c._abUsedN && c._abUsedN[idx]) || 1) + 1 : 1 }); c._abUsed = Object.assign({}, c._abUsed, { [idx]: state.turn }); }
    if (cost.putCounters) fxCountersLocal(c, cost.putCounters.kind, cost.putCounters.n);   // Devoted Druid: "put a -1/-1 counter on ~" is part of the cost (CR 118.3)
    if (cost.removeCounters) { c.counters[cost.removeCounters.kind] -= cost.removeCounters.n; if (c.counters[cost.removeCounters.kind] <= 0) delete c.counters[cost.removeCounters.kind]; }
    rmAmong.forEach(({ uid, kind }) => { const x = cardByUid(uid); if (!x || !x.counters) return; x.counters[kind] = (x.counters[kind] || 0) - 1; if (x.counters[kind] <= 0) delete x.counters[kind]; });
    if (rmAmong.length) log(`${pname(seat)} removed ${rmAmong.length} counters (${rmAmong.map(r => r.kind + ' from ' + nm(cardByUid(r.uid))).join(', ')}) to activate ${nm(c)}.`);
    if (cost.life) changeLife(seat, -cost.life, { noCheckpoint: true });
    if (cost.energy) { P(seat).counters.energy = (P(seat).counters.energy || 0) - cost.energy; if (P(seat).counters.energy <= 0) delete P(seat).counters.energy; }
    if (cost.lifeCmdColors) { const n = fxCmdColors(seat); if (n) changeLife(seat, -n, { noCheckpoint: true }); }
    gyExile.forEach(u => moveCard(u, seat, 'exile', { silent: true }));
    if (gyExile.length) log(`${pname(seat)} exiled ${gyExile.length} card${gyExile.length === 1 ? '' : 's'} from ${seat === 'me' ? 'your' : 'their'} graveyard to pay for ${nm(c)}.`);
    discards.forEach(u => moveCard(u, seat, 'graveyard', { silent: true }));
    fxDiscarded(seat, discards);
    const lk = effectivePT(c);
    let sacCounters = null;
    if (cost.sacSelf) { sacPower = lk ? Math.max(0, lk.power) : 0; sacMv = c.cmc || 0; sacCounters = Object.assign({}, c.counters || {}); moveCard(c.uid, c.owner || seat, 'graveyard', { silent: true }); log(`${pname(seat)} sacrificed ${nm(c)}.`); fxSacrificed(seat, c); }
    if (cost.exileSelf) moveCard(c.uid, c.owner || seat, 'exile', { silent: true });
    // Forge Anew: "you may pay {0} rather than pay the equip cost of the first equip ability you activate during each of your turns"
    let equipFree = false;
    if (ab.equip && state.activeSeat === seat) {
      state.fxEquipFirst = state.fxEquipFirst || {};
      if (state.fxEquipFirst[seat] !== state.turn) { state.fxEquipFirst[seat] = state.turn; equipFree = fxStaticsWhere(st => !!st.equipFirstFree).some(h => h.seat === seat); }
    }
    if (equipFree) log(`${nm(c)}: paid {0} instead of ${escapeHtml(String(cost.mana || '').toUpperCase())} for the first equip ability this turn.`);
    else if (cost.mana) log(`${nm(c)}: pay ${escapeHtml(cost.mana.toUpperCase())} (tap your mana).`);
    const item = fxPushAbility(c, seat, abEff, tg, { x, sacPower, sacMv, evCounters: sacCounters || undefined, kindLabel: ab.kind === 'loyalty' ? 'loyalty ability' : 'ability' });
    if (item) fxEvent('activate', { seat, uid: item.card.uid, srcUid: c.uid, loyalty: ab.kind === 'loyalty' });   // Rings of Brighthearth (CR 602.2)
    if (ab.status === 'assist' || ab.status === 'manual' || (ab.effect.unparsed || []).length) advise(`${escapeHtml(name)}: part of this ability is done by hand.`, 'info');
    runSBA();
    fxAfterStackChange();
    return item;
  }
  function fxMenuItems(c, seat) {
    if (!fxOn() || !isLocalSeat(seat) || c.faceDown) return [];
    const items = fxActivatedOf(c).filter(({ ab }) => !(ab.cost && (ab.cost.discardSelf || ab.cost.fromHand))).map(({ ab, i }) => ({ label: (ab.kind === 'loyalty' ? 'Loyalty: ' : 'Activate: ') + fxAbilityLabel(c, ab), title: fxAbilityTitle(c, ab), fn: () => fxActivate(c, i) }));
    return items.length ? [{ section: 'Abilities' }, ...items, { sep: true }] : [];
  }
  function fxHandItems(c) {
    const fx = fxOn() ? fxOf(c) : null;
    if (!fx) return [];
    const items = [];
    const t0 = typesOf(c);
    const castable = () => t0.isInstant || t0.hasFlash || (isMyTurn() && MAIN_PHASES.includes(state.phase) && state.stack.length === 0);
    // suspend N—cost (CR 702.62a): exile it from your hand with N time counters, any time you could cast it
    const sus = fx.keywords.find(k => k.name === 'suspend' && /^(\d+)\s*[—-]\s*(.+)$/.test(String(k.param || '')));
    if (sus) { const [, n, cost] = /^(\d+)\s*[—-]\s*(.+)$/.exec(String(sus.param)); items.push({ label: `Suspend ${n} (${cost.toUpperCase()})`, fn: () => {
      const loc = findCard(c.uid); if (!loc || loc.zone !== 'hand') return;
      if (!rulesGate(castable(), 'You can suspend it only when you could cast it.', '702.62a')) return;
      checkpoint(`Suspend ${c.name}`);
      moveCard(c.uid, loc.seat, 'exile', { silent: true });
      c.suspended = true; c.counters.time = +n;
      log(`${pname(loc.seat)} paid ${escapeHtml(cost.toUpperCase())} and suspended ${nm(c)} with ${n} time counter${+n === 1 ? '' : 's'}. Tap that much mana.`);
      requestRender();
    } }); }
    // foretell (CR 702.143a): during your turn, pay {2} and exile it face down; cast it on a later turn for its foretell cost
    const fore = fx.keywords.find(k => k.name === 'foretell' && k.param);
    if (fore) items.push({ label: 'Foretell ({2})', fn: () => {
      const loc = findCard(c.uid); if (!loc || loc.zone !== 'hand') return;
      if (!rulesGate(isMyTurn(), 'You can foretell a card only during your turn.', '702.143a')) return;
      checkpoint(`Foretell ${c.name}`);
      moveCard(c.uid, loc.seat, 'exile', { silent: true });
      c.faceDown = true; c.foretold = { turn: state.turn, cost: String(fore.param).toUpperCase() };
      log(`${pname(loc.seat)} paid {2} and foretold a card. Tap that much mana.`);
      requestRender();
    } });
    // plot (CR 702.170a): as a sorcery, pay the plot cost and exile it; cast it free as a sorcery on a later turn
    const plot = fx.keywords.find(k => k.name === 'plot' && k.param);
    if (plot) items.push({ label: `Plot (${String(plot.param).toUpperCase()})`, fn: () => {
      const loc = findCard(c.uid); if (!loc || loc.zone !== 'hand') return;
      if (!rulesGate(isMyTurn() && MAIN_PHASES.includes(state.phase) && state.stack.length === 0, 'You can plot a card only as a sorcery: your main phase, with an empty stack.', '702.170a')) return;
      checkpoint(`Plot ${c.name}`);
      moveCard(c.uid, loc.seat, 'exile', { silent: true });
      c.plotted = state.turn;
      log(`${pname(loc.seat)} paid ${escapeHtml(String(plot.param).toUpperCase())} and plotted ${nm(c)}. Tap that much mana.`);
      requestRender();
    } });
    const mk = fxMorphKw(fx);
    if (mk) items.push({ label: `Cast face down (${mk.name}, {3})`, fn: () => fxCastFaceDown(c, mk.name) });
    const cyc = fx.keywords.find(k => k.name === 'cycling' || /cycling$/.test(k.name));
    if (cyc) items.push({ label: `${cyc.find ? cyc.find[0].toUpperCase() + cyc.find.slice(1) + 'cycling' : 'Cycle'}${cyc.param ? ' (' + cyc.param.toUpperCase() + ')' : ''}`, fn: () => fxCycle(c, cyc) });
    fx.activated.forEach((ab, i) => { if (ab.cost && (ab.cost.discardSelf || ab.cost.fromHand) && ab.effect && ab.status !== 'none') items.push({ label: `Activate from hand: ${fxAbilityLabel(c, ab)}`, fn: () => fxActivate(c, i) }); });
    // transmute (CR 702.53): discard it as a sorcery, search for a card with the same mana value
    const tm = fx.keywords.find(k => k.name === 'transmute' && k.status === 'auto');
    if (tm) items.push({ label: `Transmute (${String(tm.param).toUpperCase()})`, fn: () => {
      const loc = findCard(c.uid); if (!loc || loc.zone !== 'hand') return;
      if (!rulesGate(isMyTurn() && MAIN_PHASES.includes(state.phase) && state.stack.length === 0, 'Transmute only as a sorcery: your main phase, with an empty stack.', '702.53a')) return;
      checkpoint(`Transmute ${c.name}`);
      const mv = c.cmc || 0;
      log(`You paid ${escapeHtml(String(tm.param).toUpperCase())} and discarded ${nm(c)} to transmute it. Tap that much mana.`);
      moveCard(c.uid, loc.seat, 'graveyard', { silent: true });
      fxDiscarded(loc.seat, [c.uid]);
      fxPushAbility(c, loc.seat, { text: `search your library for a card with mana value ${mv}, reveal it, put it into your hand, then shuffle`, ops: [{ op: 'search', amt: { n: 1 }, dest: 'hand', tapped: false, filter: 'card', mvMin: mv, mvMax: mv }, { op: 'shuffle' }] });   // the search itself isn't optional (CR 702.53a)
      fxAfterStackChange();
    } });
    return items;
  }
  // ninjutsu (CR 702.49): after blockers are declared, return an unblocked attacker you control to hand and put
  // the ninja onto the battlefield tapped and attacking the same player; commander ninjutsu also works from the command zone
  async function fxNinjutsu(blocks, byDef) {
    if (!fxOn() || !fxHuman('me')) return;
    for (let round = 0; round < 6; round++) {
      const me0 = P('me'); const blocked = new Set([...blocks.values()]);
      const unblocked = [...state.attackers.keys()].filter(u => !blocked.has(u) && (findCard(u) || {}).seat === 'me' && (findCard(u) || {}).zone === 'battlefield');
      if (!unblocked.length) return;
      const ninjas = [];
      const look = (c, zone) => { const fx = fxOf(c); if (!fx) return; const k = fx.keywords.find(k2 => (k2.name === 'ninjutsu' && zone === 'hand') || k2.name === 'commander ninjutsu'); if (k && k.param) ninjas.push({ c, zone, cost: String(k.param).toUpperCase(), kw: k.name }); };
      me0.zones.hand.forEach(c => look(c, 'hand'));
      (me0.zones.command || []).forEach(c => look(c, 'command'));
      if (!ninjas.length) return;
      const v = await ask({ title: 'Ninjutsu', message: 'Blockers are declared. You may return an unblocked attacker to your hand to put a ninja onto the battlefield tapped and attacking.', ok: 'Use ninjutsu', fields: [
        { key: 'n', type: 'select', label: 'Ninja', value: '0', options: ninjas.map((o, i) => ({ label: `${o.c.name} (${o.kw} ${o.cost})`, value: String(i) })) },
        { key: 'a', type: 'select', label: 'Return this attacker', value: '0', options: unblocked.map((u, i) => ({ label: cardByUid(u).name, value: String(i) })) }] });
      if (!v) return;
      const nj = ninjas[+v.n || 0], back = unblocked[+v.a || 0];
      if (!nj || !back || !findCard(nj.c.uid) || !findCard(back)) return;
      const def = state.attackers.get(back);
      checkpoint(`Ninjutsu ${nj.c.name}`);
      log(`${pname('me')} paid ${escapeHtml(nj.cost)} for ${escapeHtml(nj.kw)}. Tap that much mana.`);
      state.attackers.delete(back);
      const bc = cardByUid(back); moveCard(back, (bc && bc.owner) || 'me', 'hand', { silent: true });
      log(`${pname('me')} returned ${nm(bc)} to hand.`);
      moveCard(nj.c.uid, 'me', 'battlefield', { tapped: true, silent: true });
      state.attackers.set(nj.c.uid, def);
      Object.keys(byDef).forEach(d => { byDef[d] = byDef[d].filter(u => u !== back); });
      (byDef[def] = byDef[def] || []).push(nj.c.uid);
      log(`${nm(nj.c)} enters tapped and attacking ${escapeHtml(pname(def))}.`);
      requestRender();
      await fxSettle();
    }
  }
  function fxNoMaxHand(seat) {
    if (!FX || !P(seat)) return false;
    return !!P(seat).noMaxHand || P(seat).zones.battlefield.some(c => { const fx = fxOf(c); return fx && fx.statics.some(s => s.noMaxHand); });
  }
  // a static ability on any permanent on the table: [{card, seat, st}]
  // Damage replacement (CR 614.1a, 616.1): Torbran adds, Fiery Emancipation and Furnace of Rath multiply.
  // The player being dealt damage orders them, so the bonus is added after the multiplying.
  function fxDmgRepl(n, src, srcSeat, toSeat, combat, toPlayer) {
    if (!(n > 0) || !src || !srcSeat || !fxOn()) return n;
    const hits = fxStaticsWhere(st => !!st.dmgRepl && st.status === 'auto');
    if (!hits.length) return n;
    const cols = String(faceOf(src).colors || src.colors || '');
    let mul = 1, add = 0, halves = 0, floor = 0;
    hits.forEach(({ card, seat, st }) => {
      const r = st.dmgRepl;
      if (r.halfMine) { if (toSeat && toSeat === seat) halves++; return; }
      if (r.mine && seat !== srcSeat) return;
      if (r.color && !cols.includes(r.color)) return;
      if (r.creature && (src.isAbility || !typesOf(src).isCreature)) return;
      if (r.oppOnly && (!toSeat || toSeat === seat)) return;
      if (r.playerOnly && !toPlayer) return;
      if (r.noncombat && combat) return;
      if (r.combat && !combat) return;
      // Ojer Axonil: less than its power becomes its power (CR 614.1a)
      if (r.atLeastPower) { const pw = card ? Math.max(0, +(effectivePT(card) || {}).power || 0) : 0; if (pw > floor) floor = pw; return; }
      if (r.mul) mul *= r.mul;
      if (r.add) add += r.add;
    });
    // the player being dealt damage orders the replacements (CR 616.1), so take the order that leaves the least
    const fl = (v) => (floor && v < floor ? floor : v);
    const half = (v) => { for (let i = 0; i < halves; i++) v = Math.floor(v / 2); return v; };
    const outs = [fl(n * mul + add), fl(n) * mul + add, fl(n * mul) + add];
    if (!halves) return Math.min(...outs);
    return Math.min(...outs.map(half), half(n) * mul + add, half(n * mul) + add, fl(half(n)) * mul + add);
  }
  // Torpor Orb, Hushbringer, Elesh Norn: a permanent entering (or a creature dying) doesn't cause abilities to trigger (CR 603.2g)
  function fxTrigSuppressed(ev, trigSeat) {
    const entering = ev.name === 'etb' || ev.name === 'etbOther', dying = ev.name === 'dies' || ev.name === 'diesOther';
    if (!entering && !dying) return false;
    const locks = fxStaticsWhere(st => !!st.etbNoTrig && st.status === 'auto'); if (!locks.length) return false;
    const c = ev.card || cardByUid(ev.uid);
    const isCre = dying ? /creature/i.test(String(ev.typeLine || '')) : !!(c && typesOf(c).isCreature);
    return locks.some(({ seat, st }) => { const n = st.etbNoTrig; if (dying && !n.dying) return false; if (n.creatures && !isCre) return false; if (n.who === 'opp' && trigSeat === seat) return false; return true; });
  }
  function fxStaticsWhere(test) {
    const out = [];
    if (!fxOn()) return out;
    Object.entries(state.players).forEach(([seat, p]) => (p.zones.battlefield || []).forEach(c => {
      if (c.faceDown) return;
      const fx = fxOf(c); if (!fx) return;
      fx.statics.forEach(st => { if (test(st)) out.push({ card: c, seat, st }); });
    }));
    return out;
  }
  // Rest in Peace, Leyline of the Void, Dauthi Voidwalker (CR 614.1a): where a card bound for a graveyard goes instead
  function fxGraveRedirect(ownerSeat) {
    const hit = fxStaticsWhere(st => !!st.graveExile).find(h => h.st.graveExile.who === 'all' || h.seat !== ownerSeat);
    return hit ? { name: hit.card.name, counter: hit.st.graveExile.counter || null } : null;
  }
  // The Darkness Crystal, Kalitas: note the card as exiled with that permanent, then the life or the Zombie (CR 614.1a, 607.2a)
  function fxMarkExiledWith(c, hit) {
    const src = hit.card;
    if (isLocalSeat(hit.seat)) { src.exiledWith = (src.exiledWith || []).concat(c.uid).slice(-60); c._exiledBy = src.uid; }
    else if (P(hit.seat) && P(hit.seat).mpSeat != null) mpSend('fx', { to: P(hit.seat).mpSeat, op: 'exiledWith', src: String(src.uid).replace(/^\d+:/, ''), ux: String(c.uid) });
  }
  // Valgavoth, Terror Eater: during your turn, a card exiled with it can be played; a spell costs life equal to its mana value (CR 118.9)
  function fxValgaPerm(c) {
    if (!c || !FX || !fxOn() || state.activeSeat !== 'me') return null;
    return me().zones.battlefield.find(v => !v.faceDown && (v.exiledWith || []).includes(c.uid) && (c._exiledBy == null || c._exiledBy === v.uid) && ((fxOf(v) || {}).statics || []).some(st => st.playExiledWith && st.status === 'auto')) || null;
  }
  function fxCrystalExiled(c, hit) {
    const st = hit.st.oppDieExile;
    fxMarkExiledWith(c, hit);
    queueMicrotask(() => {
      if (st.gain) changeLife(hit.seat, st.gain, { noCheckpoint: true, repl: true });
      if (st.zombie) {
        const def = { name: 'Zombie', typeLine: 'Token Creature — Zombie', power: 2, toughness: 2, colors: 'B' };
        if (isLocalSeat(hit.seat)) fxMakeTokens(def, 1, hit.seat, { tapped: true, noCheckpoint: true });
        else if (P(hit.seat) && P(hit.seat).mpSeat != null) mpSend('fx', { to: P(hit.seat).mpSeat, op: 'tokens', n: 1, tapped: 1, def: { name: 'Zombie', typeLine: 'Token Creature — Zombie', power: 2, toughness: 2, colors: 'B' } });
      }
    });
  }
  // Necropotence: skip your draw step (CR 614.10)
  function fxSkipDraw(seat) {
    const h = fxStaticsWhere(st => !!st.skipDraw).find(x => x.seat === seat);
    return h ? h.card.name : null;
  }
  // Leyline of Sanctity (CR 702.11c): a player with hexproof can't be the target of an opponent's spell or ability
  function fxPlayerHexproof(seat, bySeat) {
    const h = fxStaticsWhere(st => !!st.playerHexproof).find(x => x.seat === seat);
    if (!h) return false;
    return h.st.playerHexproof === 'shroud' || bySeat !== seat;
  }
  // Grafdigger's Cage
  function fxCage(kind) { const h = fxStaticsWhere(st => !!st[kind])[0]; return h ? h.card.name : null; }
  // a discard, from any cause, for "whenever you discard a card" (Necropotence, Drake Haven)
  function fxDiscarded(seat, uids) {
    (uids || []).forEach(u => { const c = cardByUid(u); if (c) c._discTurn = state.turn; });   // mayhem (CR 702.187)
    (uids || []).forEach(u => { fxEvent('discard', { seat, uid: u }); fxEvent('oppDiscard', { seat, uid: u }); });
    // the other players' permanents watch for it too (Waste Not)
    if (seat === 'me' && state.mode === 'mp' && typeof fxOn === 'function' && fxOn() && (uids || []).length) mpSend('fx', { op: 'discarded', k: (uids || []).slice(0, 20).map(u => { const c = cardByUid(u); const t = c ? typesOf(c) : {}; return (t.isCreature ? 'c' : '') + (t.isLand ? 'l' : ''); }) });
    // madness (CR 702.35): the discarded card is exiled instead, and a trigger lets its owner cast it for its madness cost
    if (!fxOn() || !isLocalSeat(seat)) return;
    (uids || []).forEach(u => {
      const f = findCard(u); if (!f || f.zone !== 'graveyard') return;
      const mad = ((fxOf(f.card) || {}).keywords || []).find(k => k.name === 'madness' && k.param);
      if (!mad) return;
      for (let i = fxQueue.length - 1; i >= 0; i--) if (fxQueue[i].uid === u && /^(cardToGy|permToGy|toGyOther)$/.test(fxQueue[i].name)) fxQueue.splice(i, 1);
      moveCard(u, f.seat, 'exile', { silent: true });
      for (let i = fxQueue.length - 1; i >= 0; i--) if (fxQueue[i].uid === u && fxQueue[i].name === 'leftGy') fxQueue.splice(i, 1);
      log(`${nm(f.card)} was exiled instead (madness).`);
      fxPushAbility(f.card, f.seat, { text: `madness — you may cast ${f.card.name} for ${String(mad.param).toUpperCase()}`, ops: [{ op: 'madnessCast', uid: u, cost: String(mad.param).toUpperCase() }], targets: [] }, [], { kindLabel: 'madness' });
      setTimeout(() => fxAfterStackChange(), 0);
    });
  }
  // Thassa's Oracle, Laboratory Maniac (CR 104.2a): a player wins, so everyone else loses
  function fxWinGame(seat, by) {
    if (state.gameOver) return;
    { const stop = fxCantWinBy(seat); if (stop) { advise(`${pname(seat)} would win with ${escapeHtml(by || 'an effect')}, but ${nm(stop)} says ${seat === 'me' ? 'you' : 'they'} can't win the game.`, 'warning', '104.2'); return; } }
    const src = escapeHtml(by || 'An effect');
    if (seat === 'me') {
      Object.entries(state.players).forEach(([s, p]) => {
        if (s === 'me' || p.eliminated) return;
        if (p.isRemote) { if (p.mpSeat != null) mpSend('fx', { to: p.mpSeat, op: 'lose', by: String(by || '').slice(0, 80) }); }
        else p.eliminated = true;
      });
      state.gameOver = true;
      advise(`You win the game with ${src}.`, 'success', '104.2a');
      playAudioSound('victory');
      showGameOver('Victory', 'You win', `${src} won you the game on turn ${state.turn}.`);
      requestRender();
      return;
    }
    if (isLocalSeat(seat)) eliminate('me', `${pname(seat)} won the game with ${by || 'an effect'}`, '104.2a');
  }
  async function fxChooseOnEnter(c, seat, what, not, modes) {
    let v = null;
    if (what === 'mode' && modes && modes.length) {
      const opts = modes.map(m => m.charAt(0).toUpperCase() + m.slice(1));
      v = fxHuman(seat) ? await ask({ title: `${c.name}: choose one`, message: 'Only the chosen ability works while it stays on the battlefield.', fields: [{ key: 'v', type: 'select', label: 'Choice', options: opts, value: opts[0] }] }).then(r => r && r.v) : opts[0];
      if (!v) v = opts[0];
    }
    const COLORS5 = ['White', 'Blue', 'Black', 'Red', 'Green'].filter(k => !not || k.toLowerCase() !== String(not).toLowerCase());
    if (what === 'mode') { }
    else if (what === 'color') v = fxHuman(seat) ? await ask({ title: `${c.name}: choose a color`, fields: [{ key: 'v', type: 'select', label: 'Color', options: COLORS5, value: COLORS5[0] }] }).then(r => r && r.v) : (COLORS5.includes('Green') ? 'Green' : COLORS5[0]);
    else if (what === 'creature type') {
      const types = {};
      P(seat).zones.library.concat(P(seat).zones.hand, P(seat).zones.battlefield).forEach(x => { const m = /—\s*(.+)$/.exec(faceOf(x).typeLine || x.typeLine || ''); if (m && /creature/i.test(faceOf(x).typeLine || x.typeLine || '')) m[1].split(/\s+/).forEach(t => { types[t] = (types[t] || 0) + 1; }); });
      const best = Object.entries(types).sort((a, b) => b[1] - a[1]).map(([t]) => t);
      if (fxHuman(seat)) { const r = await ask({ title: `${c.name}: choose a creature type`, fields: [{ key: 'v', type: 'text', label: 'Creature type', value: best[0] || 'Human' }] }); v = r && String(r.v || '').trim().slice(0, 30); }
      else v = best[0] || 'Human';
    } else if (what === 'card type') {
      const TYPES = ['Artifact', 'Creature', 'Enchantment', 'Instant', 'Sorcery'];
      if (fxHuman(seat)) v = await ask({ title: `${c.name}: choose a card type`, fields: [{ key: 'v', type: 'select', label: 'Card type', options: TYPES, value: 'Creature' }] }).then(r => r && r.v);
      else { const cnt = {}; P(seat).zones.library.concat(P(seat).zones.hand).forEach(x => TYPES.forEach(t => { if (new RegExp(t, 'i').test(faceOf(x).typeLine || x.typeLine || '')) cnt[t] = (cnt[t] || 0) + 1; })); v = Object.entries(cnt).sort((a, b) => b[1] - a[1]).map(e => e[0])[0] || 'Creature'; }
    } else if (fxHuman(seat)) { const r = await ask({ title: `${c.name}: choose a ${what}`, fields: [{ key: 'v', type: 'text', label: what, value: '' }] }); v = r && String(r.v || '').trim().slice(0, 30); }
    if (!v) return;
    const x = cardByUid(c.uid); if (!x) return;
    x.chosen = v;
    x.note = (x.note ? x.note + ' ' : '') + `Chosen: ${v}`;
    log(`${pname(seat)} chose ${escapeHtml(v)} for ${nm(x)}.`);
    requestRender();
  }
  function fxMuldItems(c, seat) {
    // Muldrotha: during your turn, a land and one permanent spell of each permanent type from your graveyard
    if (seat === 'me' && fxOn() && isMyTurn() && fxStaticsWhere(st => !!st.muldrotha).some(x => x.seat === 'me')) {
      const p = me(); if (!p.muld || p.muld.turn !== state.turn) p.muld = { turn: state.turn, used: [] };
      const t = typesOf(c); const out = [];
      if (t.isLand && !p.muld.used.includes('land')) out.push({ label: 'Play this land (Muldrotha)', fn: () => {
        if (!rulesGate(MAIN_PHASES.includes(state.phase) && state.stack.length === 0, 'Lands are played during your main phase with an empty stack.', '305.2')) return;
        if (!rulesGate(p.landsThisTurn < 1, "You've already played a land this turn.", '305.2')) return;
        checkpoint(`Play ${c.name}`); p.landsThisTurn++; p.muld.used.push('land'); moveCard(c.uid, 'me', 'battlefield');
      } });
      [['artifact', 'isArtifact'], ['creature', 'isCreature'], ['enchantment', 'isEnchantment'], ['planeswalker', 'isPlaneswalker'], ['battle', 'isBattle']].forEach(([ty, k]) => {
        if (!t[k] || t.isLand || p.muld.used.includes(ty)) return;
        out.push({ label: `Cast from your graveyard as your ${ty} (Muldrotha)`, fn: async () => { await fxCastFrom(c, 'graveyard', {}); const f = findCard(c.uid); if (!f || f.zone !== 'graveyard') { p.muld.used.push(ty); log(`You cast ${nm(c)} from your graveyard as your ${ty} for the turn.`); } } });
      });
      return out;
    }
    return [];
  }
  function fxGraveItems(c, seat) { return fxMuldItems(c, seat).concat(fxBroodItems(c, seat), fxGraveItems0(c, seat)); }
  // Exploration Broodship: once during each of your turns per Broodship, a permanent spell from your graveyard, sacrificing a land as an additional cost (CR 601.2f)
  function fxBroodItems(c, seat) {
    if (seat !== 'me' || !fxOn() || !isMyTurn()) return [];
    const t = typesOf(c); if (t.isLand || t.isInstant || t.isSorcery) return [];
    const p = me(); if (!p.brood || p.brood.turn !== state.turn) p.brood = { turn: state.turn, used: [] };
    const src = fxStaticsWhere(st => !!st.gyPermSacLand && st.status === 'auto').find(x => x.seat === 'me' && !p.brood.used.includes(x.card.uid));
    if (!src) return [];
    return [{ label: `Cast from your graveyard, sacrificing a land (${src.card.name})`, fn: async () => {
      if (!rulesGate(p.zones.battlefield.some(x => typesOf(x).isLand && !fxNoSac(x)), `You need a land to sacrifice to cast ${escapeHtml(c.name)} this way.`, '601.2h')) return;
      await fxCastFrom(c, 'graveyard', {});
      const f = findCard(c.uid);
      if (!f || f.zone !== 'graveyard') { p.brood.used.push(src.card.uid); await fxSacrificeLocal('me', 1, 'land'); log(`You cast ${nm(c)} from your graveyard with ${nm(src.card)}.`); }
    } }];
  }
  function fxGraveItems0(c, seat) {
    // aftermath (CR 702.127): the second half is cast only from your graveyard, then exiled
    { const hs = seat === 'me' && fxOn() ? splitHalves(c) : null;
      if (hs && hs.layout === 'aftermath') return [{ label: `Cast ${hs.halves[1].name} (aftermath${hs.halves[1].manaCost ? ', ' + hs.halves[1].manaCost : ''})`, fn: () => { c.splitHalf = 1; fxCastFrom(c, 'graveyard', { flashback: true }).then(() => { const f = findCard(c.uid); if (f && f.zone === 'graveyard') delete c.splitHalf; }); } }]; }
    // Crucible of Worlds, Ramunap Excavator: a land from your graveyard is your land for the turn (CR 305.2)
    if (seat === 'me' && fxOn() && typesOf(c).isLand && fxStaticsWhere(st => !!st.playLandsGy).some(x => x.seat === 'me')) return [{ label: 'Play this land', fn: () => {
      const p = me();
      if (!rulesGate(isMyTurn() && MAIN_PHASES.includes(state.phase) && state.stack.length === 0, 'Lands are played during your main phase with an empty stack.', '305.2')) return;
      if (!rulesGate(p.landsThisTurn < 1, "You've already played a land this turn.", '305.2')) return;
      checkpoint(`Play ${c.name}`); p.landsThisTurn++; moveCard(c.uid, 'me', 'battlefield');
    } }];
    // a card with no rules text (a vanilla creature) can still be granted retrace by Six
    const fx = fxOn() ? (fxOf(c) || { keywords: [], statics: [], activated: [], triggers: [] }) : null;
    if (!fx || seat !== 'me') return [];
    // flashback (CR 702.34) and harmonize (CR 702.180): cast it from your graveyard, then it's exiled
    const fb = fx.keywords.find(k => k.name === 'flashback' || k.name === 'harmonize') || (c.fbGrantTurn === state.turn ? { name: 'flashback', param: String(faceOf(c).manaCost || c.manaCost || '') } : null);
    const items = fb ? [{ label: `Cast with ${fb.name}${fb.param ? ' (' + fb.param.toUpperCase() + ')' : ''}`, fn: () => { if (fb.name === 'harmonize') log(`You may tap an untapped creature you control to pay ${escapeHtml(fb.param.toUpperCase())} for less: {1} less for each point of its power.`); fxCastFrom(c, 'graveyard', fb.life ? { flashback: true, fbLife: fb.life } : { flashback: true }); } }] : [];
    // mayhem (CR 702.187): cast it from your graveyard for its mayhem cost if you discarded it this turn
    { const mh = fx.keywords.find(k => k.name === 'mayhem'); if (mh && c._discTurn === state.turn) items.push({ label: `Cast with mayhem${mh.param ? ' (' + String(mh.param).toUpperCase() + ')' : ''}`, fn: () => { log(`You cast ${nm(c)} with mayhem. Pay ${escapeHtml(String(mh.param || '').toUpperCase())} rather than its mana cost.`); fxCastFrom(c, 'graveyard', { mayhem: true }); } }); }
    fx.activated.forEach((ab, i) => { if (fxGyAbility(ab) && ab.effect && ab.status !== 'none' && ab.kind !== 'mana') items.push({ label: `Activate from graveyard: ${fxAbilityLabel(c, ab)}`, fn: () => fxActivate(c, i) }); });
    // retrace (CR 702.81), and Six granting it to nonland permanent cards during your turn: discard a land card as an extra cost
    const rt = fx.keywords.some(k => k.name === 'retrace') || ((typesOf(c).isInstant || typesOf(c).isSorcery) && (me().emblems || []).some(e => { const ef = fxOf(e); return !!(ef && ef.statics.some(st => st.gyRetraceIS)); })) || (isMyTurn() && !typesOf(c).isLand && !typesOf(c).isInstant && !typesOf(c).isSorcery && fxStaticsWhere(st => !!st.grantRetrace).some(h => h.seat === 'me'));
    if (rt) items.push({ label: 'Cast with retrace (discard a land card)', fn: async () => {
      { const t = typesOf(c); if (!(t.isInstant || t.hasFlash || fxFlashFor('me', c)) && !rulesGate(isMyTurn() && MAIN_PHASES.includes(state.phase) && state.stack.length === 0, `${escapeHtml(c.name)} can only be cast at sorcery speed.`, '307.1')) return; }
      const lands = me().zones.hand.filter(x => typesOf(x).isLand);
      if (!lands.length) { toast('Retrace needs a land card in your hand to discard.', 'warn', '702.81a'); return; }
      const got = await fxPick({ title: `${escapeHtml(c.name)}: discard a land card to cast it from your graveyard`, cards: lands.map(card => ({ card })), min: 1, max: 1, ok: 'Discard' });
      if (!got || !got[0]) return;
      const l = cardByUid(got[0]); moveCard(got[0], 'me', 'graveyard', { silent: true }); fxDiscarded('me', got);
      if (l) log(`You discarded ${nm(l)} to cast ${nm(c)} with retrace.`);
      fxCastFrom(c, 'graveyard', {});
    } });
    // escape (CR 702.138): its own escape cost, or Underworld Breach's (its mana cost plus exiling other cards)
    const esc = fx.keywords.find(k => k.name === 'escape' && k.status === 'auto' && k.exileN);
    if (esc) items.push({ label: `Cast with escape (${String(esc.param).toUpperCase()}, exile ${esc.exileN} other cards)`, fn: () => fxEscape(c, esc.exileN, esc.param) });
    const br = !typesOf(c).isLand ? fxStaticsWhere(st => !!st.breachEscape && st.status === 'auto').find(x => x.seat === 'me') : null;
    if (br) items.push({ label: `Cast with escape from ${br.card.name} (${String(c.manaCost || faceOf(c).manaCost || '{0}').toUpperCase()}, exile ${br.st.breachEscape} other cards)`, fn: () => fxEscape(c, br.st.breachEscape, c.manaCost || faceOf(c).manaCost || '') });
    // unearth (CR 702.84): return it with haste, exile it at the next end step or if it would leave
    const ue = fx.keywords.find(k => k.name === 'unearth' && k.status === 'auto');
    if (ue) items.push({ label: `Unearth (${String(ue.param).toUpperCase()})`, fn: () => {
      if (!rulesGate(isMyTurn() && MAIN_PHASES.includes(state.phase) && state.stack.length === 0, 'Unearth only as a sorcery: your main phase, with an empty stack.', '702.84a')) return;
      checkpoint(`Unearth ${c.name}`);
      log(`You paid ${escapeHtml(String(ue.param).toUpperCase())} to unearth ${nm(c)}. Tap that much mana.`);
      fxPushAbility(c, 'me', { text: 'return ~ from your graveyard to the battlefield. it gains haste. exile it at the beginning of the next end step or if it would leave the battlefield', ops: [{ op: 'reanimate', to: { self: true }, fromGrave: true }, { op: 'pump', to: { self: true }, p: 0, t: 0, kws: ['haste'] }, { op: 'exileOnLeave', to: { self: true } }, { op: 'delayed', when: 'nextEnd', ops: [{ op: 'exile', to: { self: true } }] }] }, [], { kindLabel: 'unearth' });
      fxAfterStackChange();
    } });
    // disturb (CR 702.146): cast it transformed (its back face) from your graveyard; the back face says it's exiled instead of going to a graveyard
    if (fx.disturb && Array.isArray(c.faces) && c.faces.length > 1 && !c.flipped) items.push({ label: `Cast transformed with disturb (${String(fx.disturb).toUpperCase()})`, fn: async () => {
      c.flipped = true;
      await fxCastFrom(c, 'graveyard', { disturb: true });
      const f = findCard(c.uid);
      if (f && f.zone === 'graveyard') c.flipped = false;   // not cast after all
      else log(`You cast ${nm(c)} transformed for its disturb cost ${escapeHtml(String(fx.disturb).toUpperCase())}. Tap that much mana.`);
      requestRender();
    } });
    // encore (CR 702.141): exile it from your graveyard; for each opponent, a token copy with haste that attacks that opponent this turn if able, sacrificed at the next end step
    if (fx.encore) items.push({ label: `Encore (${String(fx.encore).toUpperCase()})`, fn: () => {
      if (!rulesGate(isMyTurn() && MAIN_PHASES.includes(state.phase) && state.stack.length === 0, 'Encore only as a sorcery: your main phase, with an empty stack.', '702.141a')) return;
      checkpoint(`Encore ${c.name}`);
      const n = Math.max(1, fxOppsOf('me').length);
      log(`You paid ${escapeHtml(String(fx.encore).toUpperCase())} and exiled ${nm(c)} for its encore. Tap that much mana.`);
      moveCard(c.uid, 'me', 'exile', { silent: true });
      fxPushAbility(c, 'me', { text: "for each opponent, create a token that's a copy of ~ that attacks that opponent this turn if able. they gain haste. sacrifice them at the beginning of the next end step", ops: [{ op: 'copyToken', to: { self: true }, amt: { n }, haste: true, mustAttackEOT: true }, { op: 'delayed', when: 'nextEnd', ops: [{ op: 'sacRef', to: { created: true } }] }], targets: [] }, [], { kindLabel: 'encore' });
      fxAfterStackChange();
    } });
    // embalm and eternalize (CR 702.128, 702.129): exile it from your graveyard, then a token copy of it enters
    const em = fx.keywords.find(k => (k.name === 'embalm' || k.name === 'eternalize') && k.status === 'auto' && /^(\{[^}]+\})+$/.test(k.param || ''));
    if (em) items.push({ label: `${em.name === 'embalm' ? 'Embalm' : 'Eternalize'} (${String(em.param).toUpperCase()})`, fn: () => {
      if (!rulesGate(isMyTurn() && MAIN_PHASES.includes(state.phase) && state.stack.length === 0, `${em.name === 'embalm' ? 'Embalm' : 'Eternalize'} only as a sorcery: your main phase, with an empty stack.`, em.name === 'embalm' ? '702.128a' : '702.129a')) return;
      checkpoint(`${em.name === 'embalm' ? 'Embalm' : 'Eternalize'} ${c.name}`);
      const f = faceOf(c);
      const tl = String(f.typeLine || '').replace(/^Token\s+/i, '');
      const parts = tl.split(/\s+[—-]\s+/);
      const subs = (parts[1] || '').split(/\s+/).filter(Boolean);
      if (!subs.includes('Zombie')) subs.unshift('Zombie');
      const def = { name: f.name, sid: c.sid, img: c.img, typeLine: 'Token ' + parts[0] + ' — ' + subs.join(' '), oracle: f.oracle || '', power: em.name === 'eternalize' ? 4 : f.power, toughness: em.name === 'eternalize' ? 4 : f.toughness, colors: em.name === 'eternalize' ? 'B' : 'W', manaCost: '', cmc: 0 };
      log(`You paid ${escapeHtml(String(em.param).toUpperCase())} and exiled ${nm(c)} to ${em.name} it. Tap that much mana.`);
      moveCard(c.uid, 'me', 'exile', { silent: true });
      fxPushAbility(c, 'me', { text: `create a token that's a copy of ~, except it's a ${em.name === 'eternalize' ? '4/4 black' : 'white'} zombie with no mana cost`, ops: [{ op: 'tokens', amt: { n: 1 }, def }] });
      fxAfterStackChange();
    } });
    return items;
  }
  function fxCycle(c, k) {
    const loc = findCard(c.uid);
    if (!loc || loc.zone !== 'hand') return;
    checkpoint(`Cycle ${c.name}`);
    moveCard(c.uid, loc.seat, 'graveyard', { silent: true });
    fxDiscarded(loc.seat, [c.uid]);
    fxEvent('cycle', { seat: loc.seat });
    fxCycleSelf(c, loc.seat, k);
    if (k && k.find) {
      // landcycling: search for a land card of that type, reveal it, put it into your hand (CR 702.29e)
      log(`You cycled ${nm(c)} for a ${escapeHtml(k.find)} card.`);
      const basic = /^basic /.test(k.find), w = k.find.replace(/^basic /, '');
      fxSearchLocal(loc.seat, { filter: (basic ? 'basic ' : '') + (w === 'land' ? 'land' : w) }, 'hand', false, 1, true, false);
      return;
    }
    log(`You cycled ${nm(c)}.`);
    drawCard(loc.seat, 1, { noCheckpoint: true });
  }
  // "When you cycle ~" (CR 702.29c): Shark Typhoon's X is what you paid for cycling
  async function fxCycleSelf(c, seat, k) {
    const fx = fxOf(c);
    const trs = fx ? fx.triggers.filter(t => (t.event || []).includes('cycleSelf') && t.effect && t.status !== 'manual') : [];
    if (!trs.length) return;
    let x = 0;
    if (k && /\{x\}/i.test(k.param || '')) {
      if (fxHuman(seat)) { const n = await askNumber(`${c.name}: what did you pay for X?`, 1, 'X', 0, 30); x = n == null ? 0 : n; }
    }
    for (const t of trs) {
      const tg = (t.effect.targets || []).length ? await fxChooseTargets(t.effect, c, seat, x) : [];
      if (tg === null) continue;
      fxPushAbility(c, seat, t.effect, tg || [], { x, kindLabel: 'trigger' });
    }
    fxAfterStackChange();
  }
  // "you may cast spells as though they had flash" (Leyline of Anticipation, Vedalken Orrery, Yeva for creatures)
  function fxFlashFor(seat, c) {
    if (!fxOn() || !P(seat)) return false;
    if (P(seat).flashTurn === state.turn) return true;
    const t = typesOf(c);
    if (P(seat).flashSorc != null && t.isSorcery && (state.turn === P(seat).flashSorc || state.activeSeat !== seat)) return true;
    return P(seat).zones.battlefield.some(p => { const fx = fxOf(p); return fx && fx.statics.some(st => st.flashAll && !(st.flashAll.not === 'creature' && t.isCreature) && (!st.flashAll.kinds || st.flashAll.kinds.some(k => t['is' + k[0].toUpperCase() + k.slice(1)]) || (st.flashAll.orColorless && !t.isLand && !['W', 'U', 'B', 'R', 'G'].some(l => fxHasColor(c, l)))) && (!st.flashAll.subs || st.flashAll.subs.some(k => new RegExp('\\b' + k + '\\b', 'i').test(faceOf(c).typeLine || c.typeLine || '')))); });
  }
  // escape: exile the other cards as part of the cost; nothing is exiled if the cast is called off
  async function fxEscape(c, n, cost) {
    const t = typesOf(c);
    if (!(t.isInstant || t.hasFlash || fxFlashFor('me', c)) && !rulesGate(isMyTurn() && MAIN_PHASES.includes(state.phase) && state.stack.length === 0, `${escapeHtml(c.name)} can only be cast at sorcery speed.`, '307.1')) return;
    if (state.fxBusy) return;
    const others = me().zones.graveyard.filter(x => x.uid !== c.uid);
    if (others.length < n) { toast(`Escape needs ${n} other cards in your graveyard. You have ${others.length}.`, 'warn', '702.138'); return; }
    const pick = await fxPick({ title: `Escape ${c.name}: exile ${n} other card${n === 1 ? '' : 's'} from your graveyard`, sub: `Then pay ${String(cost || '').toUpperCase() || 'its cost'}.`, cards: others.map(card => ({ card })), min: n, max: n, ok: 'Exile and cast' });
    if (!pick || pick.length !== n) return;
    state.fxBusy = true;
    try {
      if (await fxCast(c, 'me', { fromZone: 'graveyard', escape: true, escapeCost: cost })) {
        pick.forEach(u => { const g = findCard(u); if (g && g.zone === 'graveyard') moveCard(u, 'me', 'exile', { silent: true }); });
        log(`You cast ${nm(c)} with escape: pay ${escapeHtml(String(cost || '').toUpperCase())} and exiled ${n} other card${n === 1 ? '' : 's'} from your graveyard.`);
        fxAfterStackChange();
      }
    } finally { state.fxBusy = false; }
  }
  async function fxCastFrom(c, zone, opts) {
    const t = typesOf(c);
    if (!(t.isInstant || t.hasFlash || fxFlashFor('me', c)) && !rulesGate(isMyTurn() && MAIN_PHASES.includes(state.phase) && state.stack.length === 0, `${escapeHtml(c.name)} can only be cast at sorcery speed.`, '307.1')) return;
    if (state.fxBusy) return;
    if (state.viewer) closeViewer();    // casting from a zone you were looking at: show the table so you can pick targets
    state.fxBusy = true;
    try { if (await fxCast(c, 'me', Object.assign({ fromZone: zone }, opts))) fxAfterStackChange(); } finally { state.fxBusy = false; }
  }

  // ── Passing priority, lite ───────────────────────────────
  // Solo: the AI never responds, so the stack resolves after a beat. Live games: your spell
  // resolves on its own after a short window unless another player holds the stack to respond.
  var fxResolveTimer = null, fxArmed = null;
  // ward (CR 702.21): "whenever this permanent becomes the target of a spell or ability an opponent controls,
  // counter it unless that player pays" the cost. Ward on your own table goes on the stack as a trigger; when
  // you target another player's permanent in a live game, you answer its ward here as you cast.
  // total of every toxic instance on a creature (CR 702.164c: they add up)
  function fxToxicN(c) {
    let n = 0;
    const add = (k) => { const m = /^toxic (\d+)$/.exec(String(k || '').trim()); if (m) n += +m[1]; };
    const fo = fxOf(c); if (fo) fo.keywords.forEach(k => { if (k.name === 'toxic' && /^\d+$/.test(String(k.param || ''))) n += +k.param; });
    if (!isRemoteUid(c.uid)) { const g = fxGrants().get(c.uid); if (g) g.kws.forEach(add); }
    fxTempKws(c).forEach(add);
    return n;
  }
  function fxWardCosts(c) {
    const out = [];
    const add = (k) => { const m = /^ward(?:\s*—\s*|\s+)(.+)$/.exec(String(k || '')); if (m) out.push(m[1].trim()); };
    const fo = fxOf(c); if (fo) fo.keywords.forEach(k => { if (k.name === 'ward' && k.param) out.push(String(k.param).trim()); });
    // a disguised face-down permanent has ward {2} (CR 702.168a)
    if (c.faceDown && c._fdChars && c._fdKind === 'disguise') out.push('{2}');
    if (!isRemoteUid(c.uid)) { const g = fxGrants().get(c.uid); if (g) g.kws.forEach(add); }
    fxTempKws(c).forEach(add);
    (c.kwWire || []).forEach(add);
    return [...new Set(out)];
  }
  function fxWardScan() {
    if (!FX || !fxOn()) return;
    state.stack.slice().forEach(it => {
      if (it._ward || !it.fx || !it.fx.targets || !isLocalSeat(it.controller)) return;
      it._ward = true;
      const seen = new Set();
      it.fx.targets.flat().forEach(o => {
        if (!o || o.kind !== 'card' || seen.has(o.uid)) return;
        seen.add(o.uid);
        const f = findCard(o.uid);
        if (!f || f.zone !== 'battlefield' || f.card.faceDown || f.seat === it.controller) return;
        fxWardCosts(f.card).forEach(cost => {
          if (isLocalSeat(f.seat)) {
            fxPushAbility(f.card, f.seat, { text: `ward — counter that spell or ability unless its controller pays ${cost}`, targets: [], ops: [{ op: 'ward', item: it.id, cost }], unparsed: [], status: 'auto' }, [], { kindLabel: 'ward trigger' });
          } else fxWardPay(it, cost, f.card.name);
        });
      });
    });
  }
  async function fxWardPay(it, cost, by) {
    const payer = it.controller;
    const what = nm(it.card);
    const counterIt = () => {
      const i = state.stack.indexOf(it); if (i < 0) return;
      if (!it.ability && fxUncounterable(it.card, payer)) { log(`${what} can't be countered, so ward does nothing.`); return; }
      if (it.ability) { state.stack.splice(i, 1); fxClearArrows(it.card.uid); }
      else { const f = findCard(it.card.uid); if (f && f.zone === 'stack') { moveCard(it.card.uid, it.card.owner || payer, 'graveyard', { silent: true }); fxClearArrows(it.card.uid); } }
      advise(`${what} was countered by ward (${escapeHtml(by)}).`, 'warning', '702.21');
      requestRender();
    };
    const c = String(cost || '').toLowerCase();
    let m;
    if ((m = /^((?:\{[^}]+\})+)$/.exec(c))) {
      const n = fxManaCount(m[1]);
      if (fxIsAI(payer)) {
        const open = P(payer).zones.battlefield.filter(x => !x.tapped && typesOf(x).isLand);
        if (open.length >= n) { open.slice(0, n).forEach(x => { x.tapped = true; }); log(`${pname(payer)} paid ${m[1].toUpperCase()} for ward.`); } else counterIt();
        return;
      }
      const yes = await confirmDialog('Ward', `${by} has ward ${m[1].toUpperCase()}. Pay it or ${it.card.name} is countered. Tap the mana yourself.`, `Pay ${m[1].toUpperCase()}`);
      if (yes) log(`${pname(payer)} paid ${m[1].toUpperCase()} for ward. Tap that much mana.`); else counterIt();
      return;
    }
    if ((m = /^pay (\d+) life$/.exec(c))) {
      const n = +m[1];
      const pay = fxIsAI(payer) ? P(payer).life > n + 4 : await confirmDialog('Ward', `${by} has ward: pay ${n} life or ${it.card.name} is countered.`, `Pay ${n} life`);
      if (pay) { P(payer).life -= n; log(`${pname(payer)} paid ${n} life for ward.`); floatNumber(fxNodeOf({ kind: 'player', seat: payer }), -n); runSBA(); } else counterIt();
      return;
    }
    if (/^discard a card$/.test(c)) {
      if (!P(payer).zones.hand.length) { counterIt(); return; }
      const pay = fxIsAI(payer) ? true : await confirmDialog('Ward', `${by} has ward: discard a card or ${it.card.name} is countered.`, 'Discard a card');
      if (pay) await fxDiscardLocal(payer, 1, false); else counterIt();
      return;
    }
    advise(`${escapeHtml(by)} has ward (${escapeHtml(cost)}). Pay it or counter ${what} by hand.`, 'warning', '702.21');
  }
  function fxAfterStackChange() {
    fxWardScan();
    requestRender(); runSBA();
    if (!state.stack.length) { clearTimeout(fxResolveTimer); fxArmed = null; return; }
    if (state.mode !== 'mp') { scheduleAutoResolve(); return; }
    const top = state.stack[state.stack.length - 1];
    if (!top || top.controller !== 'me' || state.fxHeldBy) { clearTimeout(fxResolveTimer); fxArmed = null; state.fxResolveAt = null; return; }
    if (fxArmed === top.id) return;
    clearTimeout(fxResolveTimer);
    fxArmed = top.id;
    const wait = top.ability ? 2500 : 3500;
    state.fxResolveAt = Date.now() + wait;
    fxResolveTimer = setTimeout(async () => {
      fxArmed = null; state.fxResolveAt = null;
      const now = state.stack[state.stack.length - 1];
      if (now !== top || state.fxHeldBy) return;
      if (state.fxBusy || fxResolving || fxFlushing || document.querySelector('#fx-picker.open, #scry-overlay.open, #dialog-modal.open')) { fxAfterStackChange(); return; }
      await resolveTopOfStack();
    }, wait);
  }
  // Another player's stack changed: offer to hold their spell so you can respond.
  var fxSeenRemoteTop = null;
  function fxRemoteStackChanged(prevTop) {
    const top = state.stack[state.stack.length - 1];
    if (state.fxHeldBy && !state.stack.some(s => s.controller === state.fxHeldBy)) state.fxHeldBy = null;
    if (state.fxHolding && !state.stack.some(s => s.controller === state.fxHolding) && !state.stack.some(s => s.controller === 'me')) state.fxHolding = null;
    if (top && P(top.controller) && P(top.controller).isRemote && top.id !== fxSeenRemoteTop) {
      fxSeenRemoteTop = top.id;
      if (!state.fxHolding) toast(`${escapeHtml(P(top.controller).name)}: ${escapeHtml(top.card.name)} is on the stack and resolves in a few seconds.`, 'info', '117.3', [{ label: 'Hold to respond', fn: () => fxHold(true) }]);
    }
    fxAfterStackChange();
  }
  async function fxSettle(maxMs = 20000) {
    const until = Date.now() + maxMs;
    await sleep(0);
    while (Date.now() < until) {
      if (fxFlushing || state.fxBusy || fxResolving || document.querySelector('#fx-picker.open, #scry-overlay.open, #dialog-modal.open')) { await sleep(150); continue; }
      const top = state.stack[state.stack.length - 1];
      if (!top) return;
      if (!isLocalSeat(top.controller)) return;
      await resolveTopOfStack();
      await sleep(250);
    }
  }

  // ── Live games: applying another player's effect to our cards ──
  function _mpFx(slot, payload) {
    const d = payload.data || {};
    const who = escapeHtml(String(payload.name || (slot && P(slot) ? P(slot).name : 'A player')));
    if (d.op === 'cast') {
      const types = Array.isArray(d.ty) ? d.ty.slice(0, 8).map(x => str(x, 16)) : [];
      const cnt = fxCountCast(slot, types, str(d.co, 5));
      // the spell's uid, when it is on our copy of the stack, so "counter that spell" / "copy that spell" can find it
      const su = str(d.u, 40); const ruid = su && state.stack.some(x => x.card && x.card.uid === su) ? { uid: su } : {};
      const cols = str(d.co, 5).replace(/[^WUBRG]/g, '');
      fxEvent('oppCast', Object.assign({ seat: slot, mv: int(d.mv, 0, 99), types, cols, noMana: !!d.nm, notHand: !!d.nh }, ruid, cnt));
      fxEvent('cast', Object.assign({ seat: slot, mv: int(d.mv, 0, 99), types, cols, noMana: !!d.nm, notHand: !!d.nh }, ruid, cnt));
      return;
    }
    if (d.op === 'hexFrom') {
      // Veil of Summer on their side: they and their permanents have hexproof from these colors this turn (CR 702.11d)
      if (P(slot)) P(slot).hexFrom = { turn: state.turn, colors: str(d.c, 5).replace(/[^WUBRG]/g, ''), all: !!d.a };
      return;
    }
    if (d.op === 'homeward') { fxHomewardLocal(); return; }
    if (d.op === 'discarded') {
      (Array.isArray(d.k) ? d.k.slice(0, 20) : []).forEach(k => { k = String(k || ''); fxEvent('oppDiscard', { seat: slot, cr: k.includes('c'), ld: k.includes('l') }); });
      return;
    }
    if (d.op === 'drew') {
      for (let i = 0, n = int(d.n, 0, 20); i < n; i++) { const nth = fxDrawCount(slot); const firstDS = fxDrawStepFirst(slot); fxEvent('oppDraw', { seat: slot, nth, firstDS }); fxEvent('draw', { seat: slot, nth, firstDS }); }
      return;
    }
    if (d.op === 'life') {
      // another player's life changed: Exquisite Blood and the like see it here
      const n = int(d.n, -999, 999);
      if (n && P(slot)) { if (n > 0) { P(slot).gainAmt = (P(slot).gainTurn === state.turn ? P(slot).gainAmt || 0 : 0) + n; P(slot).gainTurn = state.turn; } else P(slot).lossTurn = state.turn; }
      if (n) fxEvent(n > 0 ? 'lifeGain' : 'lifeLoss', { seat: slot, amt: Math.abs(n) });
      return;
    }
    if (d.op === 'untapped') { (Array.isArray(d.u) ? d.u.slice(0, 60) : []).forEach(u => fxEvent('untapped', { seat: slot, uid: str(u, 40) })); return; }
    if (d.op === 'searched') { fxEvent('oppSearch', { seat: slot }); return; }
    if (d.op === 'landPlayed') { fxEvent('landPlayed', { seat: slot }); return; }
    // Treasure Nabber: another player tapped an artifact for mana (CR 106.12)
    if (d.op === 'manaTapped') { const pre = P(slot) && P(slot).mpSeat != null ? P(slot).mpSeat + ':' : ''; fxEvent('tappedManaAny', { uid: pre + str(String(d.u), 24), seat: slot, typeLine: str(d.tl, 80) }); return; }
    if (d.op === 'sacd') { const pre = P(slot) && P(slot).mpSeat != null ? P(slot).mpSeat + ':' : ''; fxEvent('sacrifice', { seat: slot, isToken: !!d.tok, sk: String(d.sk || '').slice(0, 120), uid: d.u ? pre + str(String(d.u), 24) : null }); return; }
    if (d.op === 'entered' || d.op === 'died') {
      // another player's permanent entered or died: their "whenever a creature an opponent controls ..." work here (CR 603.2)
      const pre = P(slot) && P(slot).mpSeat != null ? P(slot).mpSeat + ':' : '';
      const ev = { uid: pre + str(String(d.u), 24), seat: slot, typeLine: str(d.tl, 80), isToken: !!d.tok };
      if (d.op === 'entered') fxEvent('etbOther', ev); else { if (/creature/i.test(ev.typeLine)) fxNoteDeath(slot); else fxNoteDeath(); fxEvent('permToGy', ev); fxEvent('diesOther', ev); }
      return;
    }
    if (d.op === 'hold') {
      state.fxHeldBy = d.on ? slot : null;
      clearTimeout(state._fxHoldTimer);
      if (d.on) {
        clearTimeout(fxResolveTimer); fxArmed = null; state.fxResolveAt = null;
        toast(`${who} is responding. The stack waits for them.`, 'info');
        state._fxHoldTimer = setTimeout(() => { if (state.fxHeldBy === slot) { state.fxHeldBy = null; fxAfterStackChange(); } }, 90000);
      } else fxAfterStackChange();
      requestRender();
      return;
    }
    if (parseInt(d.to) !== state.mpMySeat) return;
    const u = d.u ? str(String(d.u), 24) : null;
    const loc = u ? findCard(u) : null;
    const card = loc && loc.seat === 'me' ? loc.card : null;
    const done = (text) => { advise(`${who}: ${text}`, 'warning'); toast(`${who}: ${text}`, 'warn', null, [{ label: 'Undo', fn: undo }]); requestRender(); };
    const needCard = ['sacThis', 'unexile', 'goad', 'chaos', 'damage', 'destroy', 'exile', 'flicker', 'hand', 'library', 'pump', 'counters', 'rmCounters', 'tap', 'untap', 'freeze', 'flag', 'counter', 'counterUnless'];
    if (needCard.includes(d.op) && !card) return;
    checkpoint(`${who}'s effect`);
    switch (d.op) {
      case 'damage': {
        let n = int(d.n, 0, 999); if (!n) return;
        if (fxDmgImmune(card)) { log(`${n} damage to ${nm(card)} was prevented.`); requestRender(); return; }
        { const pv = fxShield(card, n, true); if (pv) { n -= pv; log(`${pv} damage to ${nm(card)} was prevented.`); if (!n) { requestRender(); return; } } }
        if (fxDmgToCounters(card, n, true)) { requestRender(); return; }
        const t = typesOf(card);
        if (t.isCreature) { if (d.inf) card.counters['-1/-1'] = (card.counters['-1/-1'] || 0) + n; else { card.damage = (card.damage || 0) + n; if (d.dt) card._deathtouched = true; } }
        if (t.isPlaneswalker && card.counters.loyalty != null) card.counters.loyalty = Math.max(0, card.counters.loyalty - n);
        if (t.isBattle && card.counters.defense != null) card.counters.defense = Math.max(0, card.counters.defense - n);
        floatNumber(fxNodeOf({ kind: 'card', uid: card.uid }), -n);
        fxEvent('dealtDmg', { uid: card.uid, seat: 'me', n, srcSeat: slot, card });
        runSBA();
        done(`${n} damage to ${nm(card)}.`);
        return;
      }
      case 'destroy': if (typesOf(card).hasIndestructible) { done(`tried to destroy ${nm(card)}, but it's indestructible.`); return; } if (!d.noRegen && fxTryRegen(card)) { done(`tried to destroy ${nm(card)}, but it regenerated.`); return; } moveCard(card.uid, card.owner || 'me', 'graveyard', { silent: true }); done(`destroyed ${nm(card)}.`); return;
      case 'exile': moveCard(card.uid, card.owner || 'me', 'exile', { silent: true }); if (d.ab) fxAirbent(card.uid); done(`exiled ${nm(card)}.`); return;
      case 'unexile': if (loc.zone !== 'exile') return; moveCard(card.uid, card.owner || 'me', 'battlefield', { silent: true }); done(`returned ${nm(card)} to the battlefield.`); return;
      case 'flicker': fxFlickerLocal(card, 'me', !!d.tp, null); done(`exiled ${nm(card)} and returned it to the battlefield.`); return;
      case 'hand': moveCard(card.uid, card.owner || 'me', 'hand', { silent: true }); done(`returned ${nm(card)} to your hand.`); return;
      case 'library': moveCard(card.uid, card.owner || 'me', 'library', { silent: true, toBottom: !!d.bottom }); done(`put ${nm(card)} on the ${d.bottom ? 'bottom' : 'top'} of your library.`); return;
      case 'pump': fxPumpLocal(card, int(d.p, -99, 99), int(d.t, -99, 99), Array.isArray(d.k) ? d.k.slice(0, 6).map(x => str(x, 80)).filter(fxKwOk) : []); done(`changed ${nm(card)} until end of turn.`); return;
      case 'goad': fxGoadLocal(card, slot); done(`goaded ${nm(card)}.`); return;
      case 'rmCounters': { const plan = d.plan && typeof d.plan === 'object' ? d.plan : {}; let any = 0; Object.keys(plan).slice(0, 8).forEach(k => { const kind = str(k, 18); const n = Math.min(int(plan[k], 0, 99), (card.counters || {})[kind] || 0); if (!n) return; card.counters[kind] -= n; if (!card.counters[kind]) delete card.counters[kind]; any += n; }); done(`removed ${any} counter${any === 1 ? '' : 's'} from ${nm(card)}.`); runSBA(); return; }
      case 'counters': { const kind = str(d.kind, 18); if (!kind) return; { const pv = fxPutBy; fxPutBy = slot; try { fxCountersLocal(card, kind, int(d.n, 1, 99)); } finally { fxPutBy = pv; } } done(`put ${escapeHtml(kind)} counters on ${nm(card)}.`); return; }
      case 'tap': case 'untap': case 'freeze': fxTapLocal(card, d.op); done(`${d.op === 'untap' ? 'untapped' : 'tapped'} ${nm(card)}.`); return;
      case 'flag': if (d.flag === 'regen') { card.regen = (card.regen || 0) + 1; done(`${nm(card)} has a regeneration shield.`); return; } if (d.flag === 'unblockable' || d.flag === 'cantBlock') { card.eotFlags = Object.assign({}, card.eotFlags, { [d.flag]: true }); done(`${nm(card)} ${d.flag === 'cantBlock' ? "can't block" : "can't be blocked"} this turn.`); } if (d.flag === 'noCombatDmg') { card.eotFlags = Object.assign({}, card.eotFlags, { noCombatDmg: true }); done(`${nm(card)} deals and is dealt no combat damage this turn.`); } if (d.flag === 'noAct') { card.eotFlags = Object.assign({}, card.eotFlags, { noAct: true }); done(`${nm(card)} can't have its activated abilities activated this turn.`); } if (d.flag === 'exileDies') { card.eotFlags = Object.assign({}, card.eotFlags, { exileDies: true }); done(`${nm(card)} will be exiled instead if it would die this turn.`); } return;
      case 'counter': if (loc.zone === 'stack' && fxUncounterable(card, 'me')) { done(`tried to counter ${nm(card)}, but it can't be countered.`); return; } if (loc.zone === 'stack' && card.isAbility) { const i = state.stack.findIndex(s => s.card.uid === card.uid); if (i >= 0) state.stack.splice(i, 1); fxClearArrows(card.uid); done(`countered ${nm(card)}.`); return; } if (loc.zone === 'stack') { moveCard(card.uid, card.owner || 'me', d.exile ? 'exile' : d.top ? 'library' : 'graveyard', d.top ? { silent: true, top: true } : { silent: true }); fxClearArrows(card.uid); done(`countered ${nm(card)}${d.exile ? ' and exiled it' : d.top ? ' and put it on top of its owner\'s library' : ''}.`); } return;
      case 'counterUnless': if (loc.zone === 'stack') { const n = int(d.n, 0, 99); fxCounterUnless({ kind: 'card', uid: card.uid }, loc, n, { srcUid: null }); advise(`${who}'s ${escapeHtml(str(d.by, 80))}: pay {${n}} or ${nm(card)} is countered.`, 'warning'); } return;
      case 'chaos': fxChaosLocal(card).then(t => done(t)); return;
      case 'manifest': { const got = fxManifestLocal('me'); done(got ? 'you manifested the top card of your library.' : 'your library is empty.'); return; }
      case 'mustAttack': { state.fxMustAttack = { turn: state.turn, seats: ['me'] }; fxDirty(); requestRender(); done('your creatures attack this turn if able.'); return; }
      case 'shield': { const n = int(d.n, 0, 99); if (!n) return; if (d.u != null) { if (!card || loc.zone !== 'battlefield') return; fxAddShield(card, n); done(`the next ${n} damage to ${nm(card)} this turn will be prevented.`); } else { fxAddShield(me(), n); done(`the next ${n} damage to you this turn will be prevented.`); } return; }
      case 'poison': { const n = int(d.n, 0, 99); me().counters.poison = (me().counters.poison || 0) + n; runSBA(); done(`${n} poison counter${n === 1 ? '' : 's'} on you.`); return; }
      case 'draw': drawCard('me', int(d.n, 0, 20), { noCheckpoint: true }); done(`you drew ${int(d.n, 0, 20)}.`); return;
      case 'drawMay': { const n = int(d.n, 0, 20); ask({ title: `${who}'s ${escapeHtml(str(d.by, 60))}: draw ${n === 1 ? 'a card' : n + ' cards'}?`, ok: 'Continue', fields: [{ key: 'v', type: 'select', label: 'Choice', value: 'y', options: [{ label: 'Draw', value: 'y' }, { label: "Don't draw", value: 'n' }] }] }).then(r => { if (r && r.v === 'y') { drawCard('me', n, { noCheckpoint: true }); done(`you drew ${n}.`); } else done('you chose not to draw.'); }); return; }
      case 'discard': fxDiscardLocal('me', int(d.n, 0, 20), !!d.random, /^[a-z ]{0,40}$/.test(d.kind || '') && d.kind ? d.kind : null).then(() => done(`you discarded ${int(d.n, 0, 20)}.`)); return;
      case 'discardHand': { const n = fxDiscardHandLocal('me'); done(`you discarded your hand (${n}).`); return; }
      case 'discardOrLose': fxDiscardOrLoseLocal('me', int(d.life, 0, 99), who).then(() => done('you discarded a card.')); return;
      case 'punish': fxPunishLocal('me', int(d.life, 0, 99), who, { sacKind: d.sk === undefined ? 'nonland permanent' : String(d.sk || '').replace(/[^a-z ]/g, '').slice(0, 30), discard: d.dc === undefined ? true : !!d.dc }).then(() => done('you chose how to answer it.')); return;
      case 'braids': { const types = Array.isArray(d.types) ? d.types.filter(t => FX_PERM_TYPES.includes(t)).slice(0, 6) : []; const life = int(d.life, 0, 20); fxShareSacLocal('me', types, who).then(sacd => { if (!sacd) { me().life -= life; floatNumber(fxNodeOf({ kind: 'player', seat: 'me' }), -life); runSBA(); fxRemote({ kind: 'player', seat: slot }, 'draw', { n: 1 }); } done(sacd ? 'you sacrificed a permanent to it.' : `you lost ${life} life and they drew a card.`); }); return; }
      case 'mill': fxMillLocal('me', int(d.n, 0, 60)); done(`you milled ${int(d.n, 0, 60)}.`); return;
      case 'gyToBottom': fxGyToBottomLocal('me'); done('your graveyard went to the bottom of your library.'); return;
      case 'sacAll': { const n = fxSacAllLocal('me', str(d.kind, 40) || 'permanent', !!d.colored); done(`you sacrificed ${n} permanent${n === 1 ? '' : 's'}.`); return; }
      case 'keepN': fxKeepNLocal('me', int(d.n, 0, 20), str(d.by, 80) || 'It', !!d.upTo).then(() => done('you kept some creatures and sacrificed the rest.')); return;
      case 'keepEachType': { const kty = Array.isArray(d.ty) ? d.ty.filter(t => FX_PERM_TYPES.includes(t)).slice(0, 6) : null; const ko = kty && kty.length && d.kopt ? { only: !!d.kopt.only, counter: /^[a-z]{1,16}$/.test(String(d.kopt.counter || '')) ? d.kopt.counter : '', vow: !!d.kopt.vow, caster: slot } : null; fxKeepEachTypeLocal('me', kty && kty.length ? kty : FX_PERM_TYPES, str(d.by, 80) || 'their card', ko).then(n => done(`made you keep one permanent of each type and sacrifice the rest (${n}).`)); return; }
      case 'shuffleGraveIn': fxShuffleGraveLocal('me'); done('you shuffled your graveyard into your library.'); return;
      case 'twister': { const n = int(d.n, 0, 20); fxTwisterLocal('me', n); done(`made you shuffle your hand and graveyard into your library and draw ${n}.`); return; }
      case 'sacThis': moveCard(card.uid, card.owner || 'me', 'graveyard', { silent: true }); fxSacrificed('me', card); done(`you sacrificed ${nm(card)}${d.why ? ' (' + str(d.why, 60) + ')' : ''}.`); return;
      case 'sacrifice': fxSacrificeLocal('me', int(d.n, 0, 20), str(d.kind, 40) || 'permanent', !!d.orDiscard, { greatestMv: !!d.gm }).then(() => done(`you sacrificed.`)); return;
      case 'search': fxSearchLocal('me', { filter: str(d.filter, 60), mvMax: d.mvMax == null ? undefined : int(d.mvMax, 0, 99), powMax: d.powMax == null ? undefined : int(d.powMax, 0, 99), powMin: d.powMin == null ? undefined : int(d.powMin, 0, 99), touMax: d.touMax == null ? undefined : int(d.touMax, 0, 99), touMin: d.touMin == null ? undefined : int(d.touMin, 0, 99), basicType: !!d.basic }, d.dest === 'hand' ? 'hand' : d.dest === 'top' ? 'top' : d.dest === 'graveyard' ? 'graveyard' : d.dest === 'landBf' ? 'landBf' : 'battlefield', !!d.tapped, int(d.n, 1, 5), true).then(() => done('you searched your library.')); return;
      case 'tokens': {
        const n = int(d.n, 1, 20);
        let def;
        if (d.named) def = FX_NAMED_TOKEN(str(d.named, 24));
        else { const x = d.def || {}; def = { name: str(x.name, 40) || 'Token', typeLine: str(x.typeLine, 80) || 'Token Creature', power: x.power == null ? undefined : int(x.power, 0, 99), toughness: x.toughness == null ? undefined : int(x.toughness, 0, 99), colors: str(x.colors, 5).replace(/[^WUBRGC]/g, '') || 'C', oracle: str(x.oracle, 160) }; }
        fxMakeTokens(def, n, 'me', { tapped: !!d.tapped, noCheckpoint: true });
        done(`you created ${n === 1 ? (/^[aeiou]/i.test(String(def.name)) ? 'an' : 'a') : n} ${escapeHtml(def.name)} token${n === 1 ? '' : 's'}.`);
        return;
      }
      case 'wheel': { const hand = me().zones.hand.slice(); const n = d.same ? Math.max(0, hand.length + int(d.delta, -1, 1)) : int(d.n, 0, 60); hand.forEach(c => moveCard(c.uid, 'me', 'graveyard', { silent: true })); drawCard('me', n, { noCheckpoint: true }); done(`made you discard your hand (${hand.length}) and draw ${n}.`); return; }
      case 'livingDeath': { fxLivingDeathLocal('me'); done('ran Living Death on your side.'); return; }
      case 'exileGy': { const gy = me().zones.graveyard.slice(); gy.forEach(c => moveCard(c.uid, 'me', 'exile', { silent: true })); done(`exiled your graveyard (${gy.length} card${gy.length === 1 ? '' : 's'}).`); return; }
      case 'unlessPay': {
        const n = int(d.n, 0, 99), id = str(d.id, 24), by = escapeHtml(str(d.by, 80));
        const reply = (paid) => { mpSend('fx', { to: P(slot) ? P(slot).mpSeat : null, op: paid ? 'unlessPaid' : 'unlessNo', id }); };
        confirmDialog(`${who}'s ${by}`, `Pay {${n}}? If you don't, ${by} takes effect.`, `Pay {${n}}`).then(paid => { if (paid) log(`You paid {${n}} for ${by}. Tap that much mana.`); reply(!!paid); });
        return;
      }
      case 'fog': { const had = state.fogTurn === state.turn && !(state.fogExcept && state.fogExcept.turn === state.turn); state.fogTurn = state.turn; if (!d.ex) state.fogExcept = null; else if (!had) state.fogExcept = { turn: state.turn, sub: String(d.ex).toLowerCase().replace(/[^a-z]/g, '').slice(0, 30) }; } done(`prevented all combat damage${d.ex ? ' from non-' + escapeHtml(String(d.ex).slice(0, 30)) + ' creatures' : ''} this turn.`); return;
      case 'typeBidding': { const types = (Array.isArray(d.types) ? d.types.slice(0, 8) : []).map(t => str(String(t), 30).toLowerCase()); const back = me().zones.graveyard.filter(c => { if (!typesOf(c).isCreature) return false; const x = fxCreatureSubs(c); return x === '*' ? types.length > 0 : types.some(t => x.has(t)); }); back.forEach(c => moveCard(c.uid, 'me', 'battlefield', { silent: true })); done(`returned ${back.length} of your creature cards to the battlefield.`); return; }
      case 'haze': if (P(slot)) P(slot).hazeTurn = state.turn; done("prevented all damage from creatures their opponents control this turn."); return;
      case 'noPrev': state.fxNoPrevTurn = state.turn; done("made damage unpreventable this turn."); return;
      case 'groundNoBlock': state.groundNoBlockTurn = state.turn; done("made creatures without flying unable to block this turn."); return;
      case 'handOnly': state.fxHandOnly = (state.fxHandOnly || []).concat([{ seat: slot, turn: state.turn, name: str(d.by, 80) || 'a spell' }]); done(`until their next turn, you can cast spells only from your hand.`); return;
      case 'silenceYou': state.fxSilenceP = (state.fxSilenceP || []).filter(x => x.turn === state.turn).concat([{ turn: state.turn, seat: 'me', name: str(d.by, 80) || 'a spell' }]); done(`you can't cast spells this turn.`); return;
      case 'noAttacks': state.fxNoAttack = { turn: state.turn, name: str(d.by, 80) || 'a spell' }; done(`creatures can't attack this turn.`); requestRender(); return;
      case 'silence': state.fxSilence = { turn: state.turn, seat: slot, name: str(d.by, 80) || 'Silence', nonCreature: !!d.nc }; done(`you can't cast ${d.nc ? 'noncreature ' : ''}spells this turn.`); return;
      case 'lose': eliminate('me', `${who} won the game with ${str(d.by, 80) || 'an effect'}`, '104.2a'); return;
      case 'monarch': {
        const k = localKeyForSeat(int(d.m, 0, 99));
        if (!k || !P(k)) return;
        Object.entries(state.players).forEach(([kk, p]) => { p.monarch = kk === k; });
        log(`${pname(k)} became the monarch.`); requestRender();
        return;
      }
      case 'dungeon': {
        const k = localKeyForSeat(int(d.m, 0, 99));
        if (!k || !P(k)) return;
        const id = DUNGEONS[d.d] ? d.d : null;
        P(k).dungeon = id ? { id, room: int(d.r, 0, DUNGEONS[id].rooms.length - 1) } : null;
        P(k).dungeonsDone = int(d.n, 0, 99);
        if (d.i) Object.entries(state.players).forEach(([kk, p]) => { p.initiative = kk === k; });
        else if (P(k).initiative) P(k).initiative = false;
        requestRender();
        return;
      }
      case 'shuffleLib': shuffleLibrary('me', true); done('shuffled your library.'); return;
      case 'revealTop': fxRevealTopLocal('me', !!d.land, str(d.by, 80)); done(`revealed the top card of your library.`); return;
      case 'topCard': {
        // another player looks at (or makes you reveal) the top card of your library
        const id = str(d.id, 24), by = escapeHtml(str(d.by, 80));
        const top = me().zones.library[0];
        state.fxTopAsked = state.fxTopAsked || {};
        if (top) state.fxTopAsked[id] = { slot, uid: top.uid };
        if (top && !d.look) log(`${by}: you revealed ${nm(top)} from the top of your library.`);
        mpSend('fx', { to: P(slot) ? P(slot).mpSeat : null, op: 'topShown', id, card: top ? { u: top.uid, n: top.name, t: faceOf(top).typeLine || top.typeLine || '', m: top.cmc || 0, sid: top.sid || null, img: top.img || null } : null });
        done(`${d.look ? 'looked at' : 'saw'} the top card of your library with ${by}.`);
        return;
      }
      case 'topShown': {
        const id = str(d.id, 24);
        const w = state.fxTopAsk && state.fxTopAsk[id];
        if (!w || w.seat !== slot) return;
        delete state.fxTopAsk[id];
        const x = d.card;
        if (!x) { log(`${escapeHtml(w.ctx.srcName)}: ${pname(slot)} has no cards in their library.`); return; }
        const top = { uid: 'rv:' + str(String(x.u), 24), name: str(x.n, 120) || 'Card', typeLine: str(x.t, 120), cmc: int(x.m, 0, 99), sid: x.sid ? str(x.sid, 64) : null, img: x.img && /^https:\/\/[a-z0-9.-]*scryfall\.(?:io|com)\//.test(String(x.img)) ? String(x.img).slice(0, 300) : null, counters: {}, ptMod: {} };
        fxTopCardDo(slot, top, w.op, w.ctx, (dest, tapped) => { mpSend('fx', { to: P(slot) ? P(slot).mpSeat : null, op: 'topTake', id, dest, tapped: tapped ? 1 : 0 }); return true; });
        return;
      }
      case 'topTake': {
        const id = str(d.id, 24);
        const w = state.fxTopAsked && state.fxTopAsked[id];
        if (!w || w.slot !== slot) return;
        delete state.fxTopAsked[id];
        const dest = str(d.dest, 16);
        if (!FX_TOP_DEST[dest]) return;
        if (fxTopCardMove('me', w.uid, dest, !!d.tapped)) done(`put the top card of your library ${(FX_TOP_DEST[dest]).replace('$', 'your')}.`);
        return;
      }
      case 'lend': {
        if (!card || loc.zone !== 'battlefield') return;
        const id = str(d.id, 24);
        me().zones.battlefield.splice(me().zones.battlefield.indexOf(card), 1);
        state.attackers.delete(card.uid); state.blocks.delete(card.uid);
        state.fxLent = state.fxLent || {};
        state.fxLent[id] = { card, slot };
        const f = card;
        const full = fxCardWire(f);
        mpSend('fx', { to: P(slot) ? P(slot).mpSeat : null, op: 'lent', id, card: full });
        done(`took control of ${nm(card)}${d.eot ? ' until end of turn' : ''} with ${escapeHtml(str(d.by, 80))}.`);
        return;
      }
      case 'lent': {
        const id = str(d.id, 24);
        // given: the owner hands it over for good (Wishclaw Talisman); lent: an answer to our own take
        const w = d.given ? { seat: slot, eot: false, turn: state.turn, haste: !!d.h } : state.fxLend && state.fxLend[id];
        if (!w || w.seat !== slot) return;
        if (!d.given) delete state.fxLend[id];
        const x = d.card || {};
        const c = { uid: 'b' + (state.nextUid++), owner: slot, name: str(x.n, 120) || 'Card', sid: UUID_RE.test(x.s || '') ? x.s : null,
          img: x.img && /^https:\/\/[a-z0-9.-]*scryfall\.(io|com)\//i.test(String(x.img)) ? str(x.img, 300) : null, imgBack: null,
          typeLine: str(x.tl, 120), oracle: str(x.o, 1500), manaCost: str(x.mc, 60), cmc: int(x.cmc, 0, 99),
          power: x.p != null ? str(String(x.p), 4) : null, toughness: x.t != null ? str(String(x.t), 4) : null, loyalty: x.l != null ? int(x.l, 0, 99) : null,
          colors: str(x.cl, 5).replace(/[^WUBRGC]/g, ''), faces: null, tokenParts: null, isToken: !!x.k, isCommander: !!x.cm,
          tapped: !!x.tp, faceDown: false, flipped: false, counters: readCounters(x.c), ptMod: { p: 0, t: 0 }, damage: 0, row: null, attachedTo: null, sick: true, note: '', hydrated: true,
          borrowed: { from: slot, eot: w.eot, un: !!w.un, turn: w.turn, remote: true, id, aura: w.aura || null } };
        c.oracleText = c.oracle;
        c.row = defaultRow(c);
        me().zones.battlefield.push(c);
        if (w.aura) { const af = findCard(w.aura); if (af && af.zone === 'battlefield') af.card.attachedTo = c.uid; }
        if (w.untap && c.tapped) { c.tapped = false; fxNoteUntap([c]); }
        log(`You gained control of ${nm(c)}${w.eot ? ' until end of turn' : ''}.`);
        if (w.haste) fxPumpLocal(c, 0, 0, ['haste']);
        // The Darkness Crystal: a card put onto the battlefield from another player's exile enters (CR 603.6a)
        if (d.given && d.enters) fxOnEnter(c, 'me', 'exile');
        fxDirty(); requestRender();
        return;
      }
      case 'exiledWith': {
        const sf = findCard(str(String(d.src || ''), 24));
        if (!sf || sf.seat !== 'me' || !P(slot) || P(slot).mpSeat == null) return;
        sf.card.exiledWith = (sf.card.exiledWith || []).concat(`${P(slot).mpSeat}:${str(String(d.ux || ''), 24)}`).slice(-60);
        fxDirty();
        return;
      }
      case 'exileGive': {
        // The Darkness Crystal: a card in our exile goes onto their battlefield under their control (CR 110.2)
        if (!card || loc.zone !== 'exile' || !typesOf(card).isCreature) return;
        me().zones.exile.splice(me().zones.exile.indexOf(card), 1);
        delete card._exiledBy; card.faceDown = false;
        card.tapped = !!d.tp;
        const k = str(d.ck, 18); if (k && /^[+-]1\/[+-]1$/.test(k)) card.counters = Object.assign({}, card.counters || {}, { [k]: ((card.counters || {})[k] || 0) + int(d.cn, 0, 20) });
        const id = 'g' + (state.nextUid++);
        state.fxLent = state.fxLent || {};
        state.fxLent[id] = { card, slot };
        mpSend('fx', { to: P(slot) ? P(slot).mpSeat : null, op: 'lent', id, given: 1, enters: 1, card: fxCardWire(card) });
        done(`put ${nm(card)} from your exile onto their battlefield with ${escapeHtml(str(d.by, 80))}.`);
        return;
      }
      case 'graveGive': {
        // It That Betrays: a nontoken card we sacrificed this turn goes onto their battlefield under their control (CR 110.2)
        if (!card || loc.zone !== 'graveyard' || card.isToken || card._sacTurn !== state.turn) return;
        me().zones.graveyard.splice(me().zones.graveyard.indexOf(card), 1);
        card.tapped = !!d.tp; card.damage = 0; card.counters = {};
        const id = 'g' + (state.nextUid++);
        state.fxLent = state.fxLent || {};
        state.fxLent[id] = { card, slot };
        mpSend('fx', { to: P(slot) ? P(slot).mpSeat : null, op: 'lent', id, given: 1, enters: 1, card: fxCardWire(card) });
        done(`put ${nm(card)} from your graveyard onto their battlefield with ${escapeHtml(str(d.by, 80))}.`);
        return;
      }
      case 'giveBack': {
        const id = str(d.id, 24);
        const w = state.fxLent && state.fxLent[id];
        if (!w || w.slot !== slot) return;
        delete state.fxLent[id];
        const c = w.card;
        const dest = ['battlefield', 'graveyard', 'exile', 'hand', 'library'].includes(d.dest) ? d.dest : 'graveyard';
        c.damage = 0; c.attachedTo = null; c.ptMod = { p: 0, t: 0 }; c.eotFlags = null; c.eotKws = null; c.ntKws = null; c.classLevel = null; c.goaded = null; c.echoDone = false; c.earthbent = false; if (c._eotTl) { c.typeLine = c._eotTl; c._eotTl = null; } if (c._preSubTl) { c.typeLine = c._preSubTl; c._preSubTl = null; }
        if (dest === 'battlefield') { c.tapped = !!d.tp; c.counters = readCounters(d.c); me().zones.battlefield.push(c);
          // Alexios passed on: it comes back to its owner, who hands it to the next player
          const fs = d.fwd != null ? Object.keys(state.players).find(s2 => P(s2).mpSeat === d.fwd) : null;
          if (fs && fs !== 'me') { fxPassControl(c, 'me', fs, !!d.h); log(`${nm(c)} passed to ${pname(fs)}.`); fxDirty(); requestRender(); return; }
          if (d.h) fxPumpLocal(c, 0, 0, ['haste']); }
        else if (!c.isToken) { c.tapped = false; c.counters = {}; if (dest === 'library') me().zones.library.unshift(c); else me().zones[dest].push(c); }
        done(`${dest === 'battlefield' ? 'gave back' : 'sent'} ${nm(c)}${dest === 'battlefield' ? '' : ' to your ' + dest}.`);
        return;
      }
      case 'revealHand': {
        const id = str(d.id, 24), by = escapeHtml(str(d.by, 80));
        state.fxRevealed = state.fxRevealed || {};
        if (d.ch) state.fxRevealed[id] = { slot, filter: str(d.filter, 60), mvMax: d.mvMax == null ? undefined : int(d.mvMax, 0, 99), mvMin: d.mvMin == null ? undefined : int(d.mvMin, 0, 99), dest: d.dest === 'exile' ? 'exile' : 'graveyard', by };
        const cards = me().zones.hand.slice(0, 40).map(c => ({ u: c.uid, n: c.name, t: faceOf(c).typeLine || c.typeLine || '', m: c.cmc || 0, sid: c.sid || null, img: c.img || null }));
        mpSend('fx', { to: P(slot) ? P(slot).mpSeat : null, op: 'handShown', id, cards });
        done(`${d.look ? 'looked at' : 'saw'} your hand for ${by}.`);
        return;
      }
      case 'handShown': {
        const id = str(d.id, 24);
        const w = state.fxReveal && state.fxReveal[id];
        if (!w || w.seat !== slot) return;
        delete state.fxReveal[id];
        const raw = Array.isArray(d.cards) ? d.cards.slice(0, 40) : [];
        const hand = raw.map(x => ({ uid: 'rv:' + str(String(x.u), 24), ru: str(String(x.u), 24), name: str(x.n, 120) || 'Card', typeLine: str(x.t, 120), cmc: int(x.m, 0, 99), sid: x.sid ? str(x.sid, 64) : null, img: x.img && /^https:\/\/[a-z0-9.-]*scryfall\.(io|com)\//i.test(String(x.img)) ? str(x.img, 300) : null, counters: {} }));
        fxRevealPick(slot, hand, { choose: w.choose, look: w.look }, w.ctx, (card, dest) => { mpSend('fx', { to: P(slot) ? P(slot).mpSeat : null, op: 'revealTake', id, u: card.ru, dest }); });
        return;
      }
      case 'revealTake': {
        const id = str(d.id, 24);
        const w = state.fxRevealed && state.fxRevealed[id];
        if (!w || w.slot !== slot) return;
        delete state.fxRevealed[id];
        if (!card || !loc || loc.zone !== 'hand') return;
        if (!fxSpecOk(card, { filter: w.filter, mvMax: w.mvMax, mvMin: w.mvMin })) return;
        moveCard(card.uid, 'me', w.dest, { silent: true });
        done(`${w.dest === 'exile' ? 'exiled' : 'made you discard'} ${nm(card)} with ${w.by}.`);
        return;
      }
      case 'unlessNo': case 'unlessPaid': {
        const id = str(d.id, 24);
        const w = state.fxUnless && state.fxUnless[id];
        if (!w || w.seat !== slot) return;
        delete state.fxUnless[id];
        if (d.op === 'unlessPaid') { advise(`${who} paid {${w.n}} for ${escapeHtml(w.ctx.srcName)}.`, 'info'); return; }
        (async () => {
          if (w.optional && fxHuman(w.ctx.controller)) { const ok = await confirmDialog(w.ctx.srcName, `${who} didn't pay {${w.n}}. Do you want to go ahead?`, 'Yes'); if (!ok) return; }
          for (const o of w.ops) { try { await fxRunOp(o, w.ctx); } catch (e) { console.warn('card effect failed', o, e); } }
          requestRender();
        })();
        return;
      }
      default: return;
    }
  }
  function fxHold(on) {
    if (on) {
      const top = state.stack[state.stack.length - 1];
      if (!top || isLocalSeat(top.controller)) return;
      state.fxHolding = top.controller;
      mpSend('fx', { op: 'hold', on: 1 });
      toast(`You're holding ${escapeHtml(P(top.controller).name)}'s ${escapeHtml(top.card.name)}. Cast your response, or pass.`, 'info', '117.3', [{ label: 'Pass', fn: () => fxHold(false) }]);
    } else {
      if (!state.fxHolding) return;
      state.fxHolding = null;
      mpSend('fx', { op: 'hold', on: 0 });
    }
    requestRender();
  }

  // ── Hooks the rest of the table calls ────────────────────
  // A permanent entered the battlefield (CR 603.6a, 614.1c/d).
  function fxOnEnter(c, seat, fromZone) {
    fxDirty();
    c._etbTurn = state.turn;
    if (!FX || c.faceDown || c.isAbility || !isLocalSeat(seat)) return;
    const fx = fxOf(c);
    if (fx && fxOn() && typesOf(c).isCreature) {
      // riot (CR 702.136): enters with a +1/+1 counter, or with haste
      const granted = P(seat).zones.battlefield.some(o => { if (o.uid === c.uid || o.faceDown) return false; const of = fxOf(o); return of && of.statics.some(s => s.grantRiot && (!s.grantRiot.nontoken || !c.isToken)); });
      if (fx.riot || granted) fxRiot(c, seat);
    }
    if (fx && fxOn()) {
      fx.statics.forEach(st => {
        if (st.escapeCounters && c.escaped) fxCountersLocal(c, '+1/+1', st.escapeCounters);
        if (st.entersTapped === true) c.tapped = true;
        else if (st.entersTapped === 'shock') {
          const L = st.shockLife || 2;
          c.tapped = true;
          if (fxHuman(seat)) toast(`${escapeHtml(c.name)} entered tapped. You can pay ${L} life to have it enter untapped instead.`, 'info', '614.12', [{ label: `Pay ${L} life`, fn: () => { const x = cardByUid(c.uid); if (!x || x.tapped === false) return; checkpoint(`Pay ${L} life`); x.tapped = false; changeLife(seat, -L, { noCheckpoint: true }); requestRender(); } }]);
        } else if (st.entersTapped && st.entersTapped.reveal) {
          // Choked Estuary: reveal a land of the right type from your hand, or it enters tapped
          const show = P(seat).zones.hand.find(o => st.entersTapped.reveal.some(w => fxMatches(o, w)));
          if (show) log(`${pname(seat)} revealed ${nm(show)} so ${nm(c)} entered untapped.`);
          else c.tapped = true;
        } else if (st.entersTapped === 'ask') {
          c.tapped = true;
          if (fxHuman(seat)) toast(`${escapeHtml(c.name)} entered tapped: ${escapeHtml(String(st.text).replace(/~/g, c.name))}. Untap it if the condition was met.`, 'info', '614.1c', [{ label: 'Untap it', fn: () => { const x = cardByUid(c.uid); if (!x) return; checkpoint('Untap'); x.tapped = false; requestRender(); } }]);
        } else if (st.entersTapped && (st.entersTapped.basicMin || st.entersTapped.otherLandsMin || st.entersTapped.otherLandsMax)) {
          const lands = P(seat).zones.battlefield.filter(o => o.uid !== c.uid && typesOf(o).isLand);
          const e = st.entersTapped;
          if (e.basicMin && lands.filter(o => /\bbasic\b/i.test(faceOf(o).typeLine || o.typeLine || '')).length < e.basicMin) c.tapped = true;
          if (e.otherLandsMin && lands.length < e.otherLandsMin) c.tapped = true;
          if (e.otherLandsMax != null && lands.length > e.otherLandsMax) c.tapped = true;
        } else if (st.entersTapped && st.entersTapped.firstTurns) {
          // Starting Town: untapped only during your own first three turns
          if (!(state.activeSeat === seat && (P(seat).turnsBegun || 0) <= st.entersTapped.firstTurns)) c.tapped = true;
        } else if (st.entersTapped && st.entersTapped.oppsMin) {
          if (state.seats.filter(s => s !== seat && P(s) && !P(s).eliminated).length < st.entersTapped.oppsMin) c.tapped = true;
        } else if (st.entersTapped && st.entersTapped.typeMin) {
          const n = P(seat).zones.battlefield.filter(o => o.uid !== c.uid && fxMatches(o, st.entersTapped.type)).length;
          if (n < st.entersTapped.typeMin) c.tapped = true;
        } else if (st.entersTapped && st.entersTapped.legendaryCreature) {
          if (!P(seat).zones.battlefield.some(o => o.uid !== c.uid && typesOf(o).isCreature && typesOf(o).isLegendary)) c.tapped = true;
        } else if (st.entersTapped && st.entersTapped.unless) {
          const have = P(seat).zones.battlefield.some(o => o.uid !== c.uid && st.entersTapped.unless.some(w => fxMatches(o, w)));
          if (!have) c.tapped = true;
        }
        // Banner of Kinship: a counter for each creature you control of the type chosen as it enters
        const kin = st.countersChosen ? () => { const x = cardByUid(c.uid); if (!x || !x.chosen) return; const n = P(seat).zones.battlefield.filter(o => o.uid !== x.uid && typesOf(o).isCreature && fxMatches(o, String(x.chosen))).length; if (n > 0) { x.counters = x.counters || {}; x.counters[st.countersChosen] = (x.counters[st.countersChosen] || 0) + fxCounterAmount(x, st.countersChosen, n); log(`${nm(x)} entered with ${n} ${st.countersChosen} counter${n === 1 ? '' : 's'}.`); requestRender(); } } : null;
        // Vesuva: a land isn't cast, so its copy choice is made as it's played (CR 707.9)
        if (st.clone && !c._orig && typesOf(c).isLand && st.status !== 'manual') fxCloneEnter(c, seat, st.clone).then(() => requestRender()).catch(e => console.warn(e));
        if (st.chooseOnEnter && !c.chosen) { const pr = fxChooseOnEnter(c, seat, st.chooseOnEnter, st.chooseNot, st.modes); if (kin) pr.then(kin).catch(e => console.warn(e)); }
        else if (kin) kin();
        if (st.devour && !c.faceDown) fxDevour(c, seat, st.devour).then(() => requestRender()).catch(e => console.warn(e));
        if (st.unleash && !c.faceDown) fxUnleash(c, seat).then(() => requestRender()).catch(e => console.warn(e));
        if (st.sunburst && !c.faceDown) fxSunburstEnter(c);
        if (st.entersWith && st.entersWith.kind) {
          const n = (st.entersWith.ifKicked && !c.kicked) || (st.entersWith.oppDamaged && !state.seats.some(s => s !== seat && P(s) && !P(s).eliminated && P(s).dmgTurn === state.turn)) ? 0 : st.entersWith.n === 'X' ? (c._castX || 0) : st.entersWith.n === 'kicked' ? (c.kicked || 0) : st.entersWith.n === 'delveIS' ? (c._delveIS || 0) : st.entersWith.n === 'maxMvExile' ? Object.values(state.players).reduce((mx, p) => Math.max(mx, ...(p.zones.exile || []).map(x => x.faceDown ? 0 : (x.cmc || 0))), 0) : (st.entersWith.n || 0);
          if (n > 0) c.counters[st.entersWith.kind] = (c.counters[st.entersWith.kind] || 0) + fxCounterAmount(c, st.entersWith.kind, n);
        }
      });
    }
    if (fxOn()) {
      // Authority of the Consuls, Blind Obedience: "creatures your opponents control enter tapped" (CR 614.1d)
      const tt = typesOf(c);
      const tapper = state.seats.filter(s => s !== seat && P(s) && !P(s).eliminated).map(s => P(s).zones.battlefield.find(o => { if (o.faceDown) return false; const of = fxOf(o); return of && of.statics.some(st => st.oppEnterTapped && st.oppEnterTapped.some(k => k === 'permanent' || (k === 'nonbasic land' ? tt.isLand && !/\bbasic\b/i.test(faceOf(c).typeLine || c.typeLine || '') : tt['is' + k[0].toUpperCase() + k.slice(1)]))); })).find(Boolean);
      if (tapper && !c.tapped) { c.tapped = true; log(`${nm(c)} entered tapped because of ${nm(tapper)}.`); }
    }
    // Kumano Faces Kakkazan: the creature spell that the delayed trigger saw enters with extra +1/+1 counters
    { const pc = P(seat); if (pc && pc.fxEnterPlus && pc.fxEnterPlus.uid === c.uid && pc.fxEnterPlus.turn === state.turn) { c.counters['+1/+1'] = (c.counters['+1/+1'] || 0) + pc.fxEnterPlus.n; log(`${nm(c)} entered with ${pc.fxEnterPlus.n === 1 ? 'an additional +1/+1 counter' : `${pc.fxEnterPlus.n} additional +1/+1 counters`}.`); pc.fxEnterPlus = null; } }
    // Metallic Mimic, Grumgully: each other creature you control enters with an additional +1/+1 counter (CR 614.1c)
    if (fxOn() && typesOf(c).isCreature && !c.faceDown) P(seat).zones.battlefield.forEach(o => {
      if (o.uid === c.uid || o.faceDown) return; const of = fxOf(o); if (!of) return;
      of.statics.forEach(st => { const e = st.otherEntersPlus; if (!e || st.status !== 'auto') return; if (e.chosen && (!o.chosen || !fxMatches(c, String(o.chosen)))) return; if (e.nonHuman && /\bhuman\b/i.test(faceOf(c).typeLine || c.typeLine || '')) return; c.counters['+1/+1'] = (c.counters['+1/+1'] || 0) + fxCounterAmount(c, '+1/+1', 1); });
    });
    // Spelunking, Amulet of Vigor-style "lands you control enter untapped" (CR 614.1c): it wins over "enters tapped"
    if (fxOn() && c.tapped && typesOf(c).isLand && fxStaticsWhere(st => !!st.landsEnterUntapped).some(h => h.seat === seat)) { c.tapped = false; log(`${nm(c)} entered untapped.`); }
    const castX = c._castX || 0;
    delete c._castX;
    if (state.mode === 'mp' && seat === 'me' && fxOn()) mpSend('fx', { op: 'entered', u: c.uid, tl: String(faceOf(c).typeLine || c.typeLine || '').slice(0, 80), tok: c.isToken ? 1 : 0 });
    fxEvent('etb', { uid: c.uid, seat, x: castX });
    if (fx && fx.sagaMax && fxOn()) fxAddLore(c, seat);
    fxEvent('etbOther', { uid: c.uid, seat, typeLine: fxTypeLine(c), isToken: !!c.isToken });
  }
  // Delirium: how many card types are among the cards in a graveyard (CR 205.2a; a card in a graveyard has only its front face's types)
  function fxGyTypes(p, all) {
    if (!p && !all) return 0;
    const seen = new Set();
    (all ? state.seats.map(k => P(k)).filter(Boolean).flatMap(q => q.zones.graveyard) : p.zones.graveyard).forEach(x => { String(x.typeLine || '').split('//')[0].split(/\s+[—-]\s+/)[0].toLowerCase().split(/\s+/).forEach(w => { if (/^(artifact|battle|creature|enchantment|instant|kindred|tribal|land|planeswalker|sorcery)$/.test(w)) seen.add(w === 'tribal' ? 'kindred' : w); }); });
    return seen.size;
  }
  // Morbid and similar: how many creatures died this turn, on any side (CR 700.4)
  function fxNoteDeath(seat) { if (!state.fxDied || state.fxDied.turn !== state.turn) state.fxDied = { turn: state.turn, n: 0 }; state.fxDied.n++; if (seat) { const by = state.fxDied.by = state.fxDied.by || {}; by[seat] = (by[seat] || 0) + 1; } }
  function fxDiedBy(seat) { return state.fxDied && state.fxDied.turn === state.turn && state.fxDied.by ? state.fxDied.by[seat] || 0 : 0; }
  function fxDiedThisTurn() { return state.fxDied && state.fxDied.turn === state.turn ? state.fxDied.n : 0; }
  // A permanent left the battlefield. "Dies" means it went to a graveyard (CR 700.4).
  // return the cards a permanent exiled "until it leaves" (or with its O-Ring style leave trigger) to the battlefield under their owners' control
  function fxReturnLinked(srcUid, untilOnly) {
    const L = state.fxLinked && state.fxLinked[srcUid]; if (!L || !L.length) return;
    const keep = [];
    L.forEach(e => {
      if (untilOnly && !e.until) { keep.push(e); return; }
      const f = findCard(e.uid);
      if (f && f.zone === 'exile' && isLocalSeat(f.seat)) { moveCard(e.uid, f.card.owner || f.seat, 'battlefield'); log(`${nm(f.card)} returned to the battlefield.`); }
      else if (!f || !isLocalSeat(f.seat)) fxRemote({ kind: 'card', uid: e.uid, seat: e.seat }, 'unexile');
    });
    if (keep.length) state.fxLinked[srcUid] = keep; else delete state.fxLinked[srcUid];
  }
  function fxOnLeave(c, seat, toZone) {
    if (!c.isAbility) { state.fxLeft = state.fxLeft || {}; state.fxLeft[seat] = state.turn; }
    delete c._wasCast;
    if (state.fxLinked && state.fxLinked[c.uid] && isLocalSeat(seat)) { const u = c.uid; setTimeout(() => fxReturnLinked(u, true), 0); }
    if (c.earthbent && (toZone === 'graveyard' || toZone === 'exile') && isLocalSeat(seat)) {
      // earthbend: "when it dies or is exiled, return it to the battlefield tapped" (CR 701.66)
      const uid = c.uid, back = c.owner || seat;
      setTimeout(() => { const g = findCard(uid); if (g && (g.zone === 'graveyard' || g.zone === 'exile')) { moveCard(uid, isLocalSeat(back) ? back : g.seat, 'battlefield', { tapped: true }); log(`${nm(g.card)} returned to the battlefield tapped (earthbend).`); } }, 0);
    }
    if (c.attachedTo && fxOn()) {
      const af = fxOf(c);
      if (af && af.statics.some(st => st.animateDead)) {
        const tgt = c.attachedTo, tc = cardByUid(tgt), tf = findCard(tgt);
        if (tc && tf && tf.zone === 'battlefield' && isLocalSeat(tf.seat)) setTimeout(() => { const g = findCard(tgt); if (g && g.zone === 'battlefield') { moveCard(tgt, tc.owner || g.seat, 'graveyard', { silent: true }); log(`${nm(tc)} was sacrificed because ${nm(c)} left the battlefield.`); requestRender(); } }, 0);
      }
    }
    fxDirty();
    if (!FX || c.isAbility || !isLocalSeat(seat)) return;
    const dies = toZone === 'graveyard';
    const ev = { uid: c.uid, seat, card: c, mv: c.isToken ? 0 : (c.cmc || 0), counters: Object.keys(c.counters || {}).some(k => c.counters[k] > 0) ? Object.assign({}, c.counters) : null, typeLine: fxTypeLine(c), isToken: !!c.isToken, wasCreature: !!typesOf(c).isCreature, wasAttacking: !!c._wasAtk, lkiKw: c._lkiKw || null, plus: !!(c.counters && c.counters['+1/+1']), minus: !!(c.counters && c.counters['-1/-1']) };
    if (c.faceDown) return;
    if (dies && c.blitzed && typesOf(c).isCreature) fxPushAbility(c, seat, { ops: [{ op: 'draw', who: { you: true }, amt: { n: 1 } }], targets: [], unparsed: [], status: 'auto', text: 'Blitz: draw a card' }, [], { kindLabel: 'blitz trigger', isTrigger: true });
    if (dies && typesOf(c).isCreature && state.mode === 'mp' && seat === 'me' && fxOn()) mpSend('fx', { op: 'died', u: c.uid, tl: String(ev.typeLine || '').slice(0, 80), tok: c.isToken ? 1 : 0 });
    if (dies && !c.isToken) fxEvent('cardToGy', { uid: c.uid, seat: c.owner || seat, typeLine: ev.typeLine });
    if (dies) fxEvent('permToGy', ev);
    if (dies && typesOf(c).isCreature) { fxNoteDeath(seat); fxEvent('dies', ev); fxEvent('diesOther', ev); (c._hadAttached || []).forEach(a => { const af = findCard(a); fxEvent('attachedDies', { uid: a, seat: af ? af.seat : seat, dead: c.uid, card: af ? af.card : null }); }); }
    else if (dies) { fxEvent('dies', ev); if (/planeswalker/i.test(String(ev.typeLine || ''))) fxEvent('diesOther', ev); (c._hadAttached || []).forEach(a => { const af = findCard(a); fxEvent('attachedDies', { uid: a, seat: af ? af.seat : seat, dead: c.uid, card: af ? af.card : null }); }); }
    if (toZone === 'exile' && typesOf(c).isCreature) (c._hadAttached || []).forEach(a => { const af = findCard(a); fxEvent('attachedExiled', { uid: a, seat: af ? af.seat : seat, dead: c.uid, card: af ? af.card : null }); });
    delete c._hadAttached;
    ev.died = dies && !!ev.wasCreature;
    fxEvent('ltb', ev); fxEvent('ltbOther', ev);
  }
  // Sagas (CR 714): a lore counter as it enters and as your precombat main phase begins; each one triggers its chapter
  function fxAddLore(c, seat) {
    c.counters = c.counters || {};
    c.counters.lore = (c.counters.lore || 0) + 1;
    log(`${nm(c)} gets a lore counter (chapter ${c.counters.lore}).`);
    fxEvent('chapter', { uid: c.uid, seat, n: c.counters.lore });
    requestRender();
  }
  // CR 714.4: a Saga with lore counters at or past its final chapter is sacrificed once no chapter ability of it waits
  function fxSagaDone(c) {
    if (!fxOn() || c.faceDown) return false;
    const fx = fxOf(c); if (!fx || !fx.sagaMax) return false;
    if ((c.counters && c.counters.lore || 0) < fx.sagaMax) return false;
    if (state.stack.some(s => s.fx && s.fx.srcUid === c.uid)) return false;
    if (fxFlushing || fxQueue.some(e => e.name === 'chapter' && e.uid === c.uid)) return false;
    return true;
  }
  // A step or phase began (CR 503, 504, 505, 507, 513).
  var FX_PHASE_EVENT = { upkeep: 'upkeep', draw: 'drawStep', main1: 'main1', beginCombat: 'beginCombat', main2: 'main2', end: 'endStep' };
  function fxOnPhase(phase, active) {
    const ev = FX_PHASE_EVENT[phase];
    if (phase === 'endCombat' || phase === 'main2' || phase === 'end') fxRingSacNow();
    if (ev) fxEvent(ev, { active });
    if (phase === 'main1' && fxOn() && isLocalSeat(active) && P(active) && (state.mode !== 'mp' || active === 'me')) P(active).zones.battlefield.slice().forEach(c => { if (c.faceDown) return; const f = fxOf(c); if (f && f.sagaMax && c._loreTurn !== state.turn) { c._loreTurn = state.turn; fxAddLore(c, active); } });
    // mark when "your next turn" for cards you may play from exile has come
    P(active) && P(active).zones.exile.forEach(c => { const u = c.playUntil; if (u && u.next && u.nextTurn == null && u.seat === active && state.turn > u.turn) u.nextTurn = state.turn; });
    if (phase === 'end') P(active) && P(active).zones.exile.forEach(c => { const u = c.playUntil; if (u && u.endStep && u.seat === active && u.skipEnd !== state.turn) u.ended = true; });
    // "attacks each combat if able" (CR 508.1d): your able creatures start out declared
    if (phase === 'declareAttackers' && active === 'me' && fxOn()) {
      const must = P('me').zones.battlefield.filter(c => { const t = typesOf(c); return t.isCreature && t.mustAttack && !c.tapped && !(c.sick && !t.hasHaste) && !t.hasDefender && !t.cantAttack && !state.attackers.has(c.uid) && (!t.noAtkOwner || opponents().some(o => !o.eliminated && !fxVowBlocks(c, o.id))); });
      must.forEach(c => toggleAttacker(c.uid));
      if (must.length) advise(`${must.map(nm).join(', ')} ${must.length === 1 ? 'attacks' : 'attack'} this combat if able, so ${must.length === 1 ? 'it is' : 'they are'} already declared.`, 'info', '508.1d');
    }
    if (ev === 'endStep' && P(active) && P(active).monarch && isLocalSeat(active)) {
      fxPushAbility({ uid: 'monarch', name: 'The monarch', colors: '' }, active, { ops: [{ op: 'draw', who: { you: true }, amt: { n: 1 } }], text: 'At the beginning of your end step, draw a card.', targets: [] }, [], { kindLabel: 'draw' });
      fxAfterStackChange();
    }
    if (ev === 'upkeep' && P(active) && P(active).initiative && isLocalSeat(active)) {
      fxPushAbility({ uid: 'initiative', name: 'The initiative', colors: '' }, active, { ops: [{ op: 'venture', undercity: true }], text: 'At the beginning of your upkeep, venture into Undercity.', targets: [] }, [], { kindLabel: 'trigger', isTrigger: true });
      fxAfterStackChange();
    }
    if (ev === 'upkeep' && fxOn() && isLocalSeat(active) && P(active) && (state.mode !== 'mp' || active === 'me')) {
      const sus = P(active).zones.exile.filter(c => c.suspended && (c.counters.time || 0) > 0);
      sus.forEach(c => fxPushAbility(c, active, { text: `suspend — remove a time counter from ${c.name}`, ops: [{ op: 'suspendTick', uid: c.uid }], targets: [] }, [], { kindLabel: 'suspend' }));
      if (sus.length) fxAfterStackChange();
    }
    if ((phase === 'endCombat' || phase === 'main2' || phase === 'end') && state.fxDelayed && state.fxDelayed.some(d => d.when === 'endCombat')) {
      // "at end of combat" (CR 511.2): myriad's token copies; a skipped end of combat step still ends combat
      const fire = state.fxDelayed.filter(d => d.when === 'endCombat' && isLocalSeat(d.controller));
      state.fxDelayed = state.fxDelayed.filter(d => !fire.includes(d));
      fire.forEach(d => {
        const src = cardByUid(d.srcUid) || { uid: d.srcUid, name: d.srcName, colors: '' };
        fxPushAbility(src, d.controller, { ops: d.ops, text: d.srcName + ': ' + (d.text || 'exile the token copies at end of combat'), targets: [] }, [], { created: d.created, kindLabel: 'delayed effect' });
      });
      if (fire.length) fxAfterStackChange();
    }
    if ((ev === 'upkeep' || ev === 'endStep') && state.fxDelayed && state.fxDelayed.length) {
      const fire = state.fxDelayed.filter(d => isLocalSeat(d.controller) && !(d.turn === state.turn && d.phase === phase) && (ev === 'upkeep' ? (d.when === 'nextUpkeep' || (d.when === 'yourUpkeep' && active === d.controller)) : (d.when === 'nextEnd' || (d.when === 'yourEnd' && active === d.controller) || (d.when === 'extraEnd' && d.extraId && state.curExtraId === d.extraId))));
      if (!fire.length) return;
      state.fxDelayed = state.fxDelayed.filter(d => !fire.includes(d));
      fire.forEach(d => {
        const src = cardByUid(d.srcUid) || { uid: d.srcUid, name: d.srcName, colors: '' };
        fxPushAbility(src, d.controller, { ops: d.ops, text: d.srcName + ': delayed effect', targets: [] }, d.targets, { x: d.x, created: d.created, found: d.found, exiled: d.exiled, kindLabel: 'delayed effect' });
      });
      fxAfterStackChange();
    }
  }
  // Attackers were declared (CR 508.1m, 508.3a).
  function fxOnAttack(attSeat, uids, targets) {
    if (!uids.length) return;
    // Mangara: how many attackers are coming at each player or that player's planeswalkers
    const atSeat = {};
    uids.forEach(u => { const d = targets[u]; let s2 = d; if (d && !P(d)) { const f = findCard(d); s2 = f ? f.seat : null; } if (s2) atSeat[s2] = (atSeat[s2] || 0) + 1; });
    fxEvent('youAttack', { seat: attSeat, alone: uids.length === 1 ? uids[0] : null, atSeat, uids: uids.slice() });
    // melee (CR 702.121a): the opponents attacked directly by a creature this combat; a planeswalker or battle isn't its controller
    { const prev = state.fxOppsAttacked && state.fxOppsAttacked.turn === state.turn ? state.fxOppsAttacked.seats : []; const seats = new Set(prev); uids.forEach(u => { const d = targets[u]; if (d && P(d) && d !== attSeat) seats.add(d); }); state.fxOppsAttacked = { turn: state.turn, seats: [...seats] }; }
    const pa = state.fxAttacked;
    state.fxAttacked = { turn: state.turn, seat: attSeat, n: (pa && pa.turn === state.turn && pa.seat === attSeat ? pa.n : 0) + uids.length };
    uids.forEach(u => { const c = cardByUid(u); if (c) { c._attackedTurn = state.turn; c._attackN = { turn: state.turn, n: (c._attackN && c._attackN.turn === state.turn ? c._attackN.n : 0) + 1 }; } });   // boast (CR 702.142a)
    uids.forEach(u => {
      // the defending player is the one attacked, or the controller of the planeswalker or battle attacked (CR 506.2)
      let dp = targets[u]; if (dp && !P(dp)) { const f = findCard(dp); dp = f ? f.seat : null; }
      fxEvent('attack', { uid: u, seat: attSeat, defending: dp });
      fxEvent('attackOther', { uid: u, seat: attSeat, defending: dp });
    });
  }

  // Blockers are declared (CR 509.1i, 509.3): "whenever ~ blocks", "becomes blocked", "attacks and isn't blocked".
  // Each browser sees the same blocks and fires the ones for its own permanents.
  function fxOnBlocks(attackerUids, blocks, defMap) {
    if (!fxOn()) return;
    const blocked = new Set();
    blocks.forEach((att, blk) => {
      if (!attackerUids.includes(att)) return;
      blocked.add(att);
      const f = findCard(blk);
      fxEvent('block', { uid: blk, seat: f ? f.seat : null, blocking: att });
      // flanking: once for each instance on the attacker, unless the blocker has flanking too (CR 702.25a-b)
      const fa = cardByUid(att), fb = f ? f.card : null, xa = fa && fxOf(fa), xb = fb && fxOf(fb);
      if (xa && xa.flanking && !(xb && xb.flanking)) { const fs = findCard(att); for (let i = 0; i < xa.flanking; i++) fxEvent('flanked', { uid: att, seat: fs ? fs.seat : null, evTarget: blk }); }
    });
    attackerUids.forEach(u => {
      const f = findCard(u);
      let dp = null; blocks.forEach((att, blk) => { if (att === u && !dp) { const fb = findCard(blk); dp = fb ? fb.seat : null; } });
      fxEvent(blocked.has(u) ? 'blocked' : 'unblocked', { uid: u, seat: f ? f.seat : null, defending: dp });
    });
    // Coveted Jewel: "whenever one or more creatures an opponent controls attack you and aren't blocked" (once per defending player)
    const unb = new Map();
    attackerUids.forEach(u => {
      if (blocked.has(u)) return;
      const d0 = (defMap && defMap[u]) || state.attackers.get(u);
      if (!d0 || !P(d0)) return;   // attacking a planeswalker or battle is not attacking the player
      const f = findCard(u); const as = f ? f.seat : (state.incoming && state.incoming.seat) || null;
      if (as && as !== d0 && !unb.has(d0)) unb.set(d0, as);
    });
    unb.forEach((as, d0) => fxEvent('oppUnblockedYou', { seat: d0, attSeat: as }));
  }

  // ── Combat damage (CR 510) ───────────────────────────────
  // First strike and double strike get their own damage step (510.4). Damage is worked out
  // on a private copy first, so in a live game both players' browsers reach the same result
  // and each applies only its own half (opts.only 'att' or 'def').
  function resolveCombat(attSeat, attackerUids, targets, blocks, opts = {}) {
    const doAtt = opts.only !== 'def', doDef = opts.only !== 'att';
    const lines = [];
    const byAttacker = {};
    blocks.forEach((att, blk) => { (byAttacker[att] = byAttacker[att] || []).push(blk); });
    const sim = new Map();     // uid -> { dmg, dt, minus } added during this combat
    const simOf = (c) => { let s = sim.get(c.uid); if (!s) { s = { dmg: 0, dt: false, minus: 0 }; sim.set(c.uid, s); } return s; };
    const ptOf = (c) => { const pt = effectivePT(c) || { power: 0, toughness: 0 }; const s = sim.get(c.uid); return { power: pt.power - (s ? s.minus : 0), toughness: pt.toughness - (s ? s.minus : 0) }; };
    const kwOf = (c) => { const t = typesOf(c); return { fs: t.hasFirstStrike || !!(c.counters && c.counters['first strike']), ds: t.hasDoubleStrike || !!(c.counters && c.counters['double strike']), dt: t.hasDeathtouch || !!(c.counters && c.counters.deathtouch), ll: t.hasLifelink || !!(c.counters && c.counters.lifelink), tr: t.hasTrample || !!(c.counters && c.counters.trample), inf: t.hasInfect, wit: t.hasWither, ind: t.hasIndestructible || !!(c.counters && c.counters.indestructible) }; };
    const dead = (c) => {
      const s = sim.get(c.uid); const pt = ptOf(c); const k = kwOf(c);
      if (pt.toughness <= 0) return true;
      if (k.ind) return false;
      const dmg = (c.damage || 0) + (s ? s.dmg : 0);
      return dmg >= pt.toughness || !!(s && s.dt && s.dmg > 0) || (!!c._deathtouched && (c.damage || 0) > 0);
    };
    const attackers = attackerUids.map(cardByUid).filter(Boolean);
    const blockerCards = [...new Set([].concat(...Object.values(byAttacker)))].map(cardByUid).filter(Boolean);
    const all = attackers.concat(blockerCards);
    const firstStep = all.some(c => { const k = kwOf(c); return k.fs || k.ds; });
    const steps = firstStep ? ['first', 'regular'] : ['regular'];
    const dealsIn = (c, step) => { const k = kwOf(c); return step === 'first' ? (k.fs || k.ds) : (!k.fs || k.ds); };
    const blockerSeat = (b) => { const f = findCard(b.uid); return f ? f.seat : null; };

    // one point of combat damage from src to a creature (both halves agree on the copy)
    const fog0 = state.fogTurn === state.turn && state.fxNoPrevTurn !== state.turn;
    const fogEx = fog0 && state.fogExcept && state.fogExcept.turn === state.turn ? state.fogExcept.sub : null;
    // Arachnogenesis: creatures of the excepted type still deal combat damage
    const fogged = (src) => fxHazed(src) || (fog0 && !(fogEx && src && (() => { const subs = fxCreatureSubs(src); return subs === '*' || subs.has(fogEx); })()));
    const fog = fog0 && !fogEx;
    if (fog0) lines.push(fogEx ? `combat damage from non-${fogEx} creatures is prevented this turn` : 'combat damage is prevented this turn');
    // Maze of Ith: this creature neither deals nor is dealt combat damage this turn
    const noCD = (c) => !!c && ((c.eotFlags && c.eotFlags.noCombatDmg) || c._noCD === state.turn || (c.kwWire && c.kwWire.includes('nocombatdmg')));
    const seatOfC = (c) => { const f = c && findCard(c.uid); return f ? f.seat : null; };
    const hitCreature = (src, k, victim, n, apply) => {
      if (n <= 0 || fogged(src)) return false;
      n = fxDmgRepl(n, src, seatOfC(src), seatOfC(victim), true);
      if (isLocalSeat(seatOfC(victim))) { n -= fxShield(victim, n, apply); if (n <= 0) { lines.push(`${nm(src)}'s damage to ${nm(victim)} is prevented`); return false; } }
      // Dolmen Gate: combat damage to the attacking player's attacking creatures is prevented
      if (state.fxNoPrevTurn !== state.turn && String(seatOfC(victim)) === String(attSeat) && fxStaticsWhere(st => st.guardAttackers && st.status === 'auto').some(h => String(h.seat) === String(attSeat))) { lines.push(`${nm(src)}'s damage to ${nm(victim)} is prevented`); return false; }
      if (!noCD(src) && !noCD(victim) && !fxDmgImmune(victim) && !fxProtFrom(victim, src) && fxDmgToCounters(victim, n, apply)) { lines.push(`${nm(src)}'s damage to ${nm(victim)} is prevented and becomes +1/+1 counters`); return false; }
      if (noCD(src) || noCD(victim) || fxDmgImmune(victim)) { lines.push(`${nm(src)}'s damage to ${nm(victim)} is prevented`); return false; }
      if (fxProtFrom(victim, src)) { lines.push(`${nm(src)}'s damage to ${nm(victim)} is prevented by protection`); return false; }
      const s = simOf(victim);
      if (k.inf || k.wit) s.minus += n; else { s.dmg += n; if (k.dt) s.dt = true; }
      if (!apply) return n;
      if (k.inf || k.wit) victim.counters['-1/-1'] = (victim.counters['-1/-1'] || 0) + n;
      else { victim.damage = (victim.damage || 0) + n; if (k.dt) victim._deathtouched = true; }
      if (isLocalSeat(seatOfC(victim))) fxEvent('dealtDmg', { uid: victim.uid, seat: seatOfC(victim), n, src: src.uid, srcSeat: seatOfC(src), card: victim });
      return n;
    };
    const ycd = new Set();
    const hitPlayer = (a, k, def, n) => {
      if (n <= 0 || !P(def) || fogged(a)) return;
      const fy = P(def).fogYou;
      if (fy && fy.turn === state.turn && state.fxNoPrevTurn !== state.turn) {
        lines.push(`${nm(a)}'s damage to ${pname(def)} is prevented`);
        if (fy.each && isLocalSeat(def) && doDef) fxMakeTokens(fy.each, n, def);
        return;
      }
      n = fxDmgRepl(n, a, seatOfC(a), def, true);
      if (noCD(a)) { lines.push(`${nm(a)}'s damage to ${pname(def)} is prevented`); return; }
      if (fxProtected(def)) { lines.push(`${nm(a)}'s damage to ${pname(def)} is prevented`); return; }
      if (isLocalSeat(def)) { const pv = fxShield(P(def), n, true); if (pv) { n -= pv; lines.push(`${pv} of ${nm(a)}'s damage to ${pname(def)} is prevented`); if (n <= 0) return; } }
      if (isLocalSeat(def)) { const pv = fxPalmCheck(def, a.uid, n); if (pv) { n -= pv; lines.push(`${pv} of ${nm(a)}'s damage to ${pname(def)} is prevented`); if (n <= 0) return; } }
      if (doAtt && !ycd.has(def)) { ycd.add(def); fxEvent('youCombatDamage', { seat: attSeat, damaged: def }); }
      // Thopter Spy Network: one or more artifact creatures dealt combat damage to that player
      if (doAtt && !ycd.has('art:' + def) && typesOf(a).isArtifact) { ycd.add('art:' + def); fxEvent('youArtCombatDamage', { seat: attSeat, damaged: def }); }
      if (doAtt && P(def).monarch && isLocalSeat(attSeat)) fxSetMonarch(attSeat);
      if (doAtt && P(def).initiative && isLocalSeat(attSeat) && !ycd.has('ini:' + def)) { ycd.add('ini:' + def); fxTakeInitiative(attSeat); }
      if (doAtt && k.ll) changeLife(attSeat, n, { noCheckpoint: true, repl: true, silentLog: true });
      if (doAtt) { const CH = state.fxCombatHits && state.fxCombatHits.turn === state.turn ? state.fxCombatHits : (state.fxCombatHits = { turn: state.turn, by: {} }); const hb = CH.by[a.uid] || (CH.by[a.uid] = []); if (!hb.includes(def)) hb.push(def);
        fxEvent('combatDamagePlayer', { uid: a.uid, seat: attSeat, damaged: def, n }); fxEvent('dmgPlayer', { uid: a.uid, seat: attSeat, damaged: def, n }); }
      if (!doDef) { lines.push(`${nm(a)} hits ${pname(def)} for ${n}`); return; }
      // the defending half sees the damage too, for its own "deals damage to you" triggers (No Mercy, Mikaeus)
      if (!doAtt) fxEvent('dmgPlayer', { uid: a.uid, seat: attSeat, damaged: def, n });
      // toxic N (CR 702.164): combat damage to a player also gives that player N poison counters
      const tox = fxPlayerCounterAmount(fxToxicN(a), attSeat);
      if (tox > 0) {
        if (isLocalSeat(def)) P(def).counters.poison = (P(def).counters.poison || 0) + tox;
        else fxRemote({ kind: 'player', seat: def }, 'poison', { n: tox });
        lines.push(`${nm(a)}'s toxic gives ${pname(def)} ${tox} poison`);
      }
      if (k.inf) {
        const pn = fxPlayerCounterAmount(n, attSeat);
        if (isLocalSeat(def)) { P(def).counters.poison = (P(def).counters.poison || 0) + pn; }
        else fxRemote({ kind: 'player', seat: def }, 'poison', { n: pn });
        lines.push(`${nm(a)} gives ${pname(def)} ${pn} poison`);
        return;
      }
      changeLife(def, -n, { noCheckpoint: true, repl: true, silentLog: true, cmdFrom: a.isCommander ? attSeat : null });
      lines.push(`${nm(a)} hits ${pname(def)} for ${n}`);
    };

    steps.forEach(step => {
      const events = [];
      attackers.forEach(a => {
        if (dead(a) || !dealsIn(a, step)) return;
        const k = kwOf(a);
        let power = Math.max(0, ptOf(a).power);
        const wasBlocked = !!(byAttacker[a.uid] && byAttacker[a.uid].length);
        const blockers = (byAttacker[a.uid] || []).map(cardByUid).filter(b => b && !dead(b));
        const def = targets[a.uid];
        if (!wasBlocked) { events.push(() => hitPlayer(a, k, def, power)); return; }
        if (!blockers.length) { if (k.tr) events.push(() => hitPlayer(a, k, def, power)); return; }   // CR 509.1h, 702.19e
        blockers.forEach((b, i) => {
          const s = sim.get(b.uid);
          const left = Math.max(0, ptOf(b).toughness - (b.damage || 0) - (s ? s.dmg : 0));
          const need = k.dt ? Math.min(1, left || 1) : left;
          const last = i === blockers.length - 1;
          const assign = last && !k.tr ? power : Math.min(power, need);
          power -= assign;
          if (assign > 0) {
            events.push(() => {
              const hit = hitCreature(a, k, b, assign, doDef);
              if (hit && doAtt && k.ll) changeLife(attSeat, hit, { noCheckpoint: true, repl: true, silentLog: true });
            });
            lines.push(`${nm(a)} deals ${assign} to ${nm(b)}`);
          }
        });
        if (power > 0 && k.tr) { const rest = power; events.push(() => hitPlayer(a, k, def, rest)); }
      });
      blockerCards.forEach(b => {
        if (dead(b) || !dealsIn(b, step)) return;
        const att = cardByUid(blocks.get(b.uid));
        if (!att || dead(att)) return;
        const k = kwOf(b);
        const n = Math.max(0, ptOf(b).power);
        if (n <= 0) return;
        events.push(() => {
          const hit = hitCreature(b, k, att, n, doAtt);
          if (hit && doDef && k.ll) { const bs = blockerSeat(b); if (bs) changeLife(bs, hit, { noCheckpoint: true, repl: true, silentLog: true }); }
        });
        lines.push(`${nm(b)} deals ${n} to ${nm(att)}`);
      });
      events.forEach(fn => fn());          // damage in one step is dealt at the same time (510.2)
    });
    playAudioSound('combat_hit');
    if (lines.length) advise(lines.join(' · ') + '.', 'warning', '510.1');
    requestRender();
    checkStateBasedActions();
  }

  // ── Keywords and statics on a card right now ─────────────
  function fxStationCard(c) {
    if (!c || typeof fxOn !== 'function' || !fxOn() || !/\bstation\b/i.test(String((faceOf(c) || {}).oracle || c.oracle || ''))) return null;
    try { const f = faceOf(c); const a = FX.analyze({ name: f.name || c.name, oracle: f.oracle != null ? f.oracle : c.oracle, typeLine: f.typeLine || c.typeLine || '' }); return a && a.station ? a : null; } catch (e) { return null; }
  }
  function typesOf(c) {
    const t = detectCardTypes(c && c.counters && (c.counters.level || c.counters.charge) ? Object.assign({}, faceOf(c), { _level: fxStationCard(c) ? c.counters.charge || 0 : c.counters.level || 0 }) : faceOf(c));
    if (!c || !c.uid) return t;
    // the Ring, level 1 (CR 701.54c): your Ring-bearer is legendary
    if (c.ringBearer) t.isLegendary = true;
    // reconfigure (CR 702.151b): while attached to a creature, it isn't a creature
    if (c.attachedTo && /\breconfigure\b/i.test(String((faceOf(c) || {}).oracle || c.oracle || ''))) t.isCreature = false;
    // living metal (CR 702.161): during its controller's turn this Vehicle is also an artifact creature
    if (/\bliving metal\b/i.test(String((faceOf(c) || {}).oracle || c.oracle || '')) && typeof fxOn === 'function' && fxOn()) { const f = findCard(c.uid); if (f && f.zone === 'battlefield' && f.seat === state.activeSeat) t.isCreature = true; }
    // station (CR 702.184): a Spacecraft is an artifact creature once it has enough charge counters
    { const sc = fxStationCard(c); if (sc && sc.stationCreature) t.isCreature = ((c.counters && c.counters.charge) || 0) >= sc.stationCreature; }
    if (c.kwWire) c.kwWire.forEach(k => {
      if (KW_FLAG[k]) t[KW_FLAG[k]] = true;
      else if (k === 'cantattack') t.cantAttack = true;
      else if (k === 'cantblock') t.cantBlock = true;
      else if (k === 'unblockable') t.isUnblockable = true;
      else if (k.startsWith('prot-')) (t.prot || (t.prot = [])).push(k.slice(5));
    });
    // keyword counters (CR 122.1b): a flying counter gives flying, and so on
    if (c.counters) Object.keys(c.counters).forEach(k => { if (c.counters[k] > 0) { const kk = k.replace(/-/g, ' '); if (KW_FLAG[kk]) t[KW_FLAG[kk]] = true; } });
    fxTempKws(c).forEach(k => { if (KW_FLAG[k]) t[KW_FLAG[k]] = true; else fxAddProt(t, k); });
    if (c.eotFlags) { if (c.eotFlags.unblockable) t.isUnblockable = true; if (c.eotFlags.cantBlock) t.cantBlock = true; if (c.eotFlags.mustAttack) t.mustAttack = true; if (c.eotFlags.creature) { t.isCreature = true; if (!c.eotFlags.noArt) t.isArtifact = true; } }
    if (c.kwWire && c.kwWire.includes('animated')) t.isCreature = true;
    if (c.earthbent) { t.isCreature = true; t.hasHaste = true; }   // earthbend (CR 701.66): a 0/0 creature with haste that's still a land
    // goaded (CR 701.15b): it attacks each combat if able
    if (c.goaded && c.goaded.length) { t.mustAttack = true; t.goadedBy = c.goaded.map(g => g.by); }
    // Orim's Chant kicked: no creature attacks this turn
    if (state.fxNoAttack && state.fxNoAttack.turn === state.turn && t.isCreature) t.cantAttack = true;
    if (FX && !c.faceDown && !isRemoteUid(c.uid)) {
      const g = fxGrants().get(c.uid);
      if (g) {
        g.kws.forEach(k => { if (KW_FLAG[k]) t[KW_FLAG[k]] = true; else fxAddProt(t, k); });
        if (g.cantAttack) t.cantAttack = true;
        if (g.cantBlock) t.cantBlock = true;
        if (g.noUntap) t.noUntap = true;
        if (g.unblockable) t.isUnblockable = true;
        if (g.mustAttack) t.mustAttack = true; if (g.noSac) t.noSac = true; if (g.noAtkOwner) t.noAtkOwner = true;
        if (g.lose) g.lose.forEach(k => { if (KW_FLAG[k]) t[KW_FLAG[k]] = false; });   // Colossus Hammer: "loses flying"
        if (g.addTypes) g.addTypes.forEach(ty => { t['is' + ty] = true; });
      }
    }
    if (t.hasDecayed) t.cantBlock = true;   // decayed (CR 702.147a)
    if (state.fxMustAttack && state.fxMustAttack.turn === state.turn && t.isCreature) {
      const f = findCard(c.uid);
      if (f && f.zone === 'battlefield' && state.fxMustAttack.seats.includes(f.seat)) t.mustAttack = true;
    }
    if (state.fxShadowspear && state.fxShadowspear.turn === state.turn && (t.hasHexproof || t.hasIndestructible)) {
      const f = findCard(c.uid);
      if (f && f.zone === 'battlefield' && state.fxShadowspear.seats.includes(f.seat)) { t.hasHexproof = false; t.hasIndestructible = false; }
    }
    if (state.fxLighthouse && state.fxLighthouse.turn === state.turn && t.isCreature && (t.hasHexproof || t.hasShroud)) {
      const f = findCard(c.uid);
      if (f && f.zone === 'battlefield' && state.fxLighthouse.seats.includes(f.seat)) { t.hasHexproof = false; t.hasShroud = false; }
    }
    if (FX && !c.faceDown) { const fo = fxOf(c); if (fo) fo.keywords.forEach(k => { if (k.name === 'protection' && k.prot) k.prot.forEach(q => { if (q !== 'choice') (t.prot || (t.prot = [])).push(q); }); }); }
    if (c.protChosen) (t.prot || (t.prot = [])).push(...c.protChosen);
    if (c.chosen && FX && !c.faceDown) { const fo = fxOf(c); const L = ({ white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' })[String(c.chosen).toLowerCase()]; if (L && fo && fo.statics.some(st => st.protChosenColor)) (t.prot || (t.prot = [])).push(L); }
    if (c.kwWire && c.kwWire.includes('noncreature')) t.isCreature = false;
    if (c.notCreature) t.isCreature = false;
    if (t.isCreature && fxGodAsleep(c)) t.isCreature = false;
    if (t.hasDoubleStrike) t.hasFirstStrike = false;
    return t;
  }
  // "the color of your choice": the player picks; the computer picks the color its opponents use most
  async function fxChooseColor(ctx, op, orColorless) {
    const names = Object.assign({ W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' }, orColorless ? { C: 'colorless' } : {});
    const seat = ctx.controller;
    if (fxHuman(seat)) {
      const v = await ask({ title: `${escapeHtml(ctx.srcName || 'Protection')}: choose a color`, fields: [{ key: 'c', type: 'select', label: 'Color', options: Object.values(names).map(n => ({ label: n[0].toUpperCase() + n.slice(1), value: n })), value: 'black' }], ok: 'Choose' });
      const col = v && names[Object.keys(names).find(k => names[k] === v.c)] ? v.c : 'black';
      log(`${pname(seat)} chose ${col}.`);
      return col;
    }
    const tally = Object.assign({ W: 0, U: 0, B: 0, R: 0, G: 0 }, orColorless ? { C: 0 } : {});
    Object.entries(state.players).forEach(([s, p]) => { if (s === seat || p.eliminated) return; p.zones.battlefield.concat(state.stack.filter(x => x.controller === s).map(x => x.card)).forEach(c => { const cs = [...String(c.colors || '')].filter(x => 'WUBRG'.includes(x)); if (orColorless && !cs.length && !typesOf(c).isLand) tally.C++; cs.forEach(x => { if (tally[x] != null) tally[x]++; }); }); });
    const best = Object.keys(tally).sort((a, b) => tally[b] - tally[a])[0];
    log(`${pname(seat)} chose ${names[best]}.`);
    return names[best];
  }
  // "protection from red&from blue" granted by an effect
  function fxAddProt(t, k) {
    if (!FX || !FX.protTokens || !/^protection from /.test(String(k))) return;
    const pr = FX.protTokens(String(k).slice(11));
    if (pr) pr.forEach(q => { if (q !== 'choice') (t.prot || (t.prot = [])).push(q); });
  }
  var fxKwOk = (k) => !!KW_FLAG[k] || /^(?:skulk|fear|intimidate|shadow|horsemanship)$/.test(String(k)) || /^protection from [a-z]+(?:[ &][a-z]+)*$/.test(String(k)) || /^(?:(?:island|swamp|forest|mountain|plains)walk|nonbasic landwalk)$/.test(String(k));
  // Protection (CR 702.16): does this card have protection from that source? (damage, enchanting/equipping, blocking, targeting)
  function fxProtFrom(c, src) {
    if (!c || !src || c.uid === src.uid || !fxOn()) return false;
    const pr = typesOf(c).prot;
    if (!pr || !pr.length) return false;
    const cols = [...String(src.colors || '')].filter(x => 'WUBRG'.includes(x));
    const tl = String(faceOf(src).typeLine || src.typeLine || '').toLowerCase();
    return pr.some(q => q === 'everything' || (q.length === 1 && cols.includes(q)) || (q === 'colorless' && cols.length === 0) || (q === 'multicolored' && cols.length > 1) || (q === 'monocolored' && cols.length === 1)
      || (q === 'creatures' && /creature/.test(tl)) || (q === 'artifacts' && /artifact/.test(tl)) || (q === 'enchantments' && /enchantment/.test(tl))
      || (q.startsWith('sub:') && /creature|kindred|tribal/.test(tl) && new RegExp('\\b' + q.slice(4) + 's?\\b').test(tl.split(/—|-/).slice(1).join(' ')))
      || (q === 'instants' && /instant/.test(tl)) || (q === 'sorceries' && /sorcery/.test(tl)) || (q === 'planeswalkers' && /planeswalker/.test(tl)));
  }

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
    mpSend('damage', { target: p.mpSeat, delta: Math.max(-999, Math.min(999, delta | 0)), cmd: !!opts.cmdFrom, src: opts.src ? String(opts.src).slice(0, 40) : undefined });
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
  // ── Multiplayer questions: a spell asks another player to decide something (piles, "may have you draw") and waits for the answer ──
  const mpAsks = {};
  function mpAsk(seat, q) {
    const seatNum = mpSeatNumOf(seat);
    if (seatNum == null || typeof MP === 'undefined') return Promise.resolve(null);
    return new Promise(resolve => {
      const id = Math.random().toString(36).slice(2, 10);
      const finish = (val) => { const a = mpAsks[id]; if (!a) return; clearTimeout(a.timer); delete mpAsks[id]; state.mpWaitingOn = null; requestRender(); resolve(val); };
      mpAsks[id] = { seat, finish, timer: setTimeout(() => { toast(`${escapeHtml(P(seat).name)} didn't answer in time, so the game chose for them.`, 'warn'); finish(null); }, 90000) };
      state.mpWaitingOn = `Waiting for ${P(seat).name} to decide...`;
      mpSend('ask', Object.assign({}, q, { id, target: seatNum }));
      requestRender();
    });
  }
  const askCards = (arr) => (Array.isArray(arr) ? arr.slice(0, 20) : []).map((c, i) => ({ uid: 'ask' + i, name: str(c && c.n, 120) || 'Card', sid: str(c && c.s, 64) || null, typeLine: str(c && c.t, 120) }));
  async function mpAnswer(slot, attSeatNum, d) {
    const reply = (val) => mpSend('answer', { id: str(String(d.id), 12), to: attSeatNum, val });
    const who = escapeHtml(P(slot) ? P(slot).name : 'A player'), src = escapeHtml(str(d.src, 80) || 'A spell');
    if (d.kind === 'piles') {
      const cards = askCards(d.cards);
      const got = await fxPick({ title: `${src}: separate these into two piles for ${who}`, sub: 'The cards you pick make pile 1. The rest make pile 2.', cards: cards.map(card => ({ card })), min: 0, max: cards.length, ok: 'Make the piles', allowCancel: false });
      reply((got || []).map(u => cards.findIndex(c => c.uid === u)).filter(i => i >= 0));
    } else if (d.kind === 'pickPile') {
      const a = askCards(d.a), b = askCards(d.b);
      const v = await ask({ title: `${src}: choose a pile`, message: `${who} separated the cards. The pile you choose goes to ${escapeHtml(str(d.goes, 40) || 'its hand')}.`, fields: [{ key: 'p', type: 'select', label: 'Pile', options: [{ label: `Pile 1 (${a.length}): ${a.map(c => c.name).join(', ') || 'empty'}`, value: '0' }, { label: `Pile 2 (${b.length}): ${b.map(c => c.name).join(', ') || 'empty'}`, value: '1' }] }], ok: 'Choose' });
      reply(v && v.p === '1' ? 1 : 0);
    } else if (d.kind === 'chooseN') {
      // Gifts Ungiven: an opponent chooses some of the revealed cards
      const cards = askCards(d.cards), k = Math.max(1, Math.min(cards.length, parseInt(d.n) || 1));
      const got = await fxPick({ title: `${src}: choose ${k} for ${escapeHtml(str(d.goes, 60) || 'the graveyard')}`, sub: `${who} revealed these. The rest go to their hand.`, cards: cards.map(card => ({ card })), min: k, max: k, ok: 'Choose', allowCancel: false });
      reply((got || []).map(u => cards.findIndex(c => c.uid === u)).filter(i => i >= 0));
    } else if (d.kind === 'yesno') {
      reply(!!(await confirmDialog(src, escapeHtml(str(d.text, 300)), plainText(str(d.yes, 40) || 'Yes'))));
    } else if (d.kind === 'pickType') {
      // Patriarch's Bidding: a creature type for another player's spell
      const opts = (Array.isArray(d.options) ? d.options.slice(0, 60) : []).map(t => str(String(t), 30));
      const v = await ask({ title: `${src}: choose a creature type`, message: 'Every player returns all creature cards of each chosen type from their graveyard to the battlefield.', fields: [{ key: 't', type: opts.length ? 'select' : 'text', label: 'Creature type', options: opts.map(t => ({ label: t, value: t })), value: opts[0] || '' }] });
      reply(v && v.t ? str(String(v.t), 30) : null);
    } else if (d.kind === 'number') {
      // Wheel of Misfortune: a secret number for another player's spell
      const v = await ask({ title: `${src}: choose a number`, message: `${escapeHtml(str(d.text, 300))} Nobody sees your number until everyone has chosen.`, fields: [{ key: 'n', type: 'number', label: 'Your number', value: 0, min: 0, max: 999 }] });
      reply(Math.max(0, Math.min(999, Math.floor(+(v && v.n) || 0))));
    } else reply(null);
  }
  // who decides: a person at another computer is asked over the network, a person here is asked here, the AI decides for itself
  async function fxDecide(seat, q, aiFn, localFn) {
    const p = P(seat);
    if (p && p.isRemote) { const v = await mpAsk(seat, q); return v == null ? aiFn() : v; }
    if (!p || fxIsAI(seat) || p.isDummy) return aiFn();
    return localFn();
  }
  async function mpDefend(slot, attSeatNum, d) {
    const attackers = (Array.isArray(d.attackers) ? d.attackers.slice(0, 40) : []).map(u => `${attSeatNum}:${str(String(u), 24)}`).filter(u => cardByUid(u));
    const reply = (pairs) => mpSend('blocks', { id: str(String(d.id), 12), to: attSeatNum, pairs });
    if (!attackers.length) { reply([]); return; }
    const targets = Object.fromEntries(attackers.map(u => [u, 'me']));
    state.blocks.clear(); state.pendingBlocker = null;
    state.incoming = { seat: slot, attackers, targets };
    // "whenever an opponent attacks you", Duelist's Heritage: this player's own permanents see the attack (CR 508.3)
    if (typeof fxOn === 'function' && fxOn()) { fxEvent('youAttack', { seat: slot, alone: attackers.length === 1 ? attackers[0] : null, atSeat: { me: attackers.length }, uids: attackers.slice() }); await fxSettle(); }
    state.phase = 'declareBlockers';
    playAudioSound('combat_hit');
    toast(`${escapeHtml(P(slot).name)} is attacking you with ${attackers.length} creature${attackers.length === 1 ? '' : 's'}! Assign blockers, then confirm.`, 'warn', '509.1');
    requestRender();
    await new Promise(r => { blockResolver = r; });
    const blocks = new Map([...state.blocks].filter(([blk, att]) => attackers.includes(att) && cardByUid(blk)));
    state.incoming = null;
    fxOnBlocks(attackers, blocks, targets);
    await fxSettle();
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
    // keywords, anthem/equipment totals and auras on other players' creatures travel with the card
    if (!c.isAbility) { try { Object.assign(o, fxWireSummary(c)); } catch (e) {} }
    if (c.attachedTo && findCard(c.attachedTo)) { const af = findCard(c.attachedTo); if (af.seat !== 'me' && P(af.seat)) o.aw = P(af.seat).mpSeat; }
    if (c.isAbility) o.ab1 = 1;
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
      monarch: m.monarch ? 1 : 0, initiative: m.initiative ? 1 : 0, dungeon: m.dungeon ? { id: m.dungeon.id, room: m.dungeon.room } : null, dungeonsDone: m.dungeonsDone || 0, speed: m.speed != null ? m.speed : null, ring: m.ring || 0, ringBearer: m.ringBearer || null,
      prot: m.prot ? (m.prot.lifeLock ? 2 : 1) : 0,
      noGain: m.noGainTurn === state.turn ? (m.noGainScope === 'all' ? 2 : 1) : 0,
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
      stack: state.stack.filter(s => s.controller === 'me').map(s => Object.assign(wireCard(s.card), s.at ? { at: s.at } : {})),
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
      tapped: !!w.tp, faceDown: !!w.fd, _fdChars: !!w.fd, flipped: !!w.fl,
      counters: readCounters(w.c), ptMod: Array.isArray(w.pm) ? { p: int(w.pm[0]), t: int(w.pm[1]) } : { p: 0, t: 0 },
      damage: int(w.d, 0, 999), row: w.r === 'back' ? 'back' : 'front',
      attachedTo: w.a ? (w.aw != null && parseInt(w.aw) === state.mpMySeat ? str(String(w.a), 24).replace(/^\d+:/, '') : w.aw != null ? `${int(w.aw, 0, 99)}:${str(String(w.a), 24).replace(/^\d+:/, '')}` : `${seatNum}:${str(String(w.a), 24)}`) : null, sick: !!w.sk, note: str(w.nt, 60), doesntUntap: false, hydrated: true,
    };
    if (w.ab1) { c.isAbility = true; c.typeLine = 'Ability'; }
    fxReadWire(c, w);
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
    p.monarch = !!snap.monarch; p.initiative = !!snap.initiative; p.dungeon = snap.dungeon && DUNGEONS[snap.dungeon.id] ? { id: snap.dungeon.id, room: Math.max(0, Math.min(DUNGEONS[snap.dungeon.id].rooms.length - 1, +snap.dungeon.room || 0)) } : null; p.dungeonsDone = Math.max(0, Math.min(99, +snap.dungeonsDone || 0)); p.speed = snap.speed != null ? Math.max(1, Math.min(4, +snap.speed || 1)) : null; p.ring = Math.max(0, Math.min(4, +snap.ring || 0)); p.ringBearer = snap.ringBearer ? String(snap.ringBearer).slice(0, 40).replace(/^\d+:/, '') : null;
    p.prot = snap.prot ? { turn: Infinity, lifeLock: snap.prot === 2 } : null;
    p.noGainLive = !!snap.noGain; p.noGainLiveScope = snap.noGain === 2 ? 'all' : 'opp';
    p.handCount = int(snap.handCount, 0, 999);
    p.libraryCount = int(snap.libraryCount, 0, 999);
    p.deckName = str(snap.deckName, 40);
    p.phase = PHASE_ORDER.includes(snap.phase) ? snap.phase : p.phase;
    p.zones.battlefield = list(snap.battlefield, 150);
    p.zones.battlefield.forEach(x => { if (p.ringBearer && String(x.uid).replace(/^\d+:/, '') === p.ringBearer) x.ringBearer = true; else delete x.ringBearer; });
    p.zones.graveyard = list(snap.graveyard, 60);
    p.zones.exile = list(snap.exile, 40);
    p.zones.command = list(snap.command, 4);
    p.cmdTax = {};
    if (Array.isArray(snap.command)) snap.command.slice(0, 4).forEach(w => { if (w && w.u) p.cmdTax[`${seat}:${str(String(w.u), 24)}`] = int(w.tax, 0, 50); });
    // their spells on the stack
    const prevTop = state.stack[state.stack.length - 1];
    const stk = Array.isArray(snap.stack) ? snap.stack.slice(0, 10) : [];
    state.stack = state.stack.filter(s => s.controller !== slot).concat(stk.map(w => { const c = readCard(w, seat, slot); return c ? { id: 'r' + c.uid, card: c, controller: slot, at: int(w && w.at, 0, 1e9) } : null; }).filter(Boolean));
    fxSortStack();
    fxDirty();
    fxRemoteStackChanged(prevTop);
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
        state.turnResume = d.resume != null ? localKeyForSeat(parseInt(d.resume)) : null;
        if ((d.dn === 'day' || d.dn === 'night') && d.dn !== state.dayNight) setDayNight(d.dn);
        cleanupDamage('me');          // the turn that just ended had its cleanup step (CR 514.2)
        if (key === 'me') { startMyTurn(); toast('Your turn!', 'info'); }
        else { state.activeSeat = key; state.phase = (P(key).phase && P(key).phase !== 'cleanup') ? P(key).phase : 'untap'; log(`${escapeHtml(P(key).name)}'s turn.`); fxSeedborn(key); requestRender(); }
        break;
      }
      case 'phase': {
        if (!slot || !P(slot) || !PHASE_ORDER.includes(d.phase)) break;
        const changed = P(slot).phase !== d.phase;
        P(slot).phase = d.phase;
        // the phase track follows whoever's turn it is
        if (state.activeSeat === slot) { state.phase = d.phase; requestRender(); }
        if (changed && state.activeSeat === slot) { fxOnPhase(d.phase, slot); if (d.phase === 'beginCombat' || d.phase === 'declareAttackers') {} }
        break;
      }
      case 'damage': {
        if (parseInt(d.target) !== state.mpMySeat) return;
        let delta = int(d.delta, -999, 999);
        if (delta < 0) { const pv = fxShield(me(), -delta, true); if (pv) { delta += pv; log(`${pv} damage to you was prevented.`); } }
        if (delta < 0 && d.src) delta += fxPalmCheck('me', String(d.src).slice(0, 40), -delta);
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
      case 'fx': if (slot) _mpFx(slot, payload); break;
      case 'ask': if (slot && parseInt(d.target) === state.mpMySeat) mpAnswer(slot, parseInt(payload.seat), d); break;
      case 'answer': { const a = mpAsks[str(String(d.id), 12)]; if (a && parseInt(d.to) === state.mpMySeat && slot === a.seat) a.finish(d.val); break; }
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
    _state: () => state, _dayAdvance: (seat) => dayNightAdvance(seat || state.activeSeat), _rules: (m) => { const was = settings.rulesMode; if (m) settings.rulesMode = m; return was; }, _renders: () => renderCount, _granted: (u) => { const c = cardByUid(u); return c ? fxGrantedTrigs(c).map(t => t.text) : null; }, executeAITurn, _phase: (ph, seat) => fxOnPhase(ph, seat), _enter: (u, seat) => { const c = cardByUid(u); if (c) fxOnEnter(c, seat, 'hand'); }, _blocks: (atts, pairs) => fxOnBlocks(atts, new Map(pairs)), _aiBlocks: (d, atts) => [...aiChooseBlocks(d, atts)], _discard: (seat, uids) => { uids.forEach(u => moveCard(u, seat, 'graveyard', { silent: true })); fxDiscarded(seat, uids); }, _sbaNow: () => checkStateBasedActions(), _topPlay: (seat) => { const t = fxTopPlay(seat || 'me'); return { look: t.look, lands: t.lands, spells: t.spells.length }; }, _attack: (uids, tgts, seat) => fxOnAttack(seat || 'me', uids, tgts || {}), _ev: (n, d) => fxEvent(n, d || {}), _canBlock: (b, a) => { const x = cardByUid(b), y = cardByUid(a); return x && y ? canBlock(x, y) : 'missing'; }, _vow: (u, def) => fxVowBlocks(cardByUid(u), def), _aiAtk: (seat, def) => aiChooseAttackers(seat, def), _fxCastLock: (s, u) => fxCastLock(s, u ? cardByUid(u) : null), _pt: (c) => effectivePT(c), _cands: (seat, srcUid) => fxCandidates({ kinds: ['creature', 'player'], ctrl: null, adj: [] }, seat, srcUid, 0).map(fxKey), _kws: (u) => { const f = findCard(u); return f ? fxObjOf(f.card, f.seat, f.zone, f.seat).kws : null; }, _pHex: (seat, by) => fxPlayerHexproof(seat, by), _prot: (u) => { const c = cardByUid(u); return c ? (typesOf(c).prot || []) : []; }, _types: (u) => { const c = cardByUid(u); if (!c) return null; const t = typesOf(c), f = faceOf(c); return { flying: !!t.hasFlying, firstStrike: !!t.hasFirstStrike, doubleStrike: !!t.hasDoubleStrike, creature: !!t.isCreature, land: !!t.isLand, artifact: !!t.isArtifact, indestructible: !!t.hasIndestructible, haste: !!t.hasHaste, mustAttack: !!t.mustAttack, cantAttack: !!t.cantAttack, cantBlock: !!t.cantBlock, typeLine: f.typeLine, colors: f.colors, name: f.name, pt: effectivePT(c) }; }, _debug: (u) => { const c = u ? cardByUid(u) : null; const t = c ? typesOf(c) : {}; return { flushing: fxFlushing, queue: fxQueue.length, sba: sbaQueued, combat: combatBusy, mode: state.mode2 ? state.mode2.kind : null, card: c ? { damage: c.damage, pt: effectivePT(c), indestructible: !!t.hasIndestructible, creature: !!t.isCreature, faceDown: !!c.faceDown } : null, bf: Object.fromEntries(Object.entries(state.players).map(([k, p]) => [k, p.zones.battlefield.map(x => x.name).slice(0, 20)])) }; },
  };
})();

// ── Boot ─────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => { Arena.init(); });
