// card-fx.js: reads a card's Oracle text into actions the Grimore table can carry out.
//
// It is a pure parser with no DOM: the same file runs in the browser (window.CardFx) and in
// Node (the card-pool audit and the unit tests). It never guesses. Each ability line is
// labelled with how far the table can do it:
//   auto   the table does it by itself (targets, damage, triggers, and so on)
//   none   nothing to do on this table (mana abilities, cost changes: mana is paid by tapping)
//   assist the table does part of it and tells the players what is left
//   manual the players do it by hand; the table shows the text as a reminder
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CardFx = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ── Words and numbers ────────────────────────────────────
  const NUMS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fifteen: 15, twenty: 20, x: 'X' };
  const NUM = '(a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fifteen|twenty|x|\\d+)';
  const num = (w) => { if (w == null) return 1; if (/^\d+$/.test(w)) return parseInt(w, 10); return NUMS[w] != null ? NUMS[w] : null; };
  const COLORS = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G', colorless: 'C' };

  // ── Keywords ─────────────────────────────────────────────
  // status: what the table does with the keyword. Parameterised keywords match by prefix.
  const KEYWORDS = {
    flying: 'auto', reach: 'auto', deathtouch: 'auto', 'double strike': 'auto', 'first strike': 'auto',
    lifelink: 'auto', trample: 'auto', haste: 'auto', vigilance: 'auto', defender: 'auto',
    indestructible: 'auto', hexproof: 'auto', shroud: 'auto', flash: 'auto', prowess: 'auto',
    menace: 'auto', infect: 'auto', changeling: 'auto', enchant: 'auto', equip: 'auto', cycling: 'auto',
    ward: 'auto', flashback: 'auto', undying: 'auto', persist: 'auto', toxic: 'auto', wither: 'auto',
    convoke: 'none', delve: 'none', improvise: 'none', affinity: 'none', 'split second': 'none',
    devoid: 'none', 'can\'t be countered': 'none',
    protection: 'assist', kicker: 'assist', multikicker: 'assist', exalted: 'assist', landfall: 'auto',
    cascade: 'manual', storm: 'manual', annihilator: 'manual', crew: 'assist', ninjutsu: 'manual',
    madness: 'manual', evoke: 'assist', escape: 'manual', bestow: 'manual', dash: 'assist', unearth: 'assist',
    embalm: 'manual', eternalize: 'manual', mutate: 'manual', morph: 'manual', megamorph: 'manual',
    disguise: 'manual', cloak: 'manual', suspend: 'manual', 'living weapon': 'assist', reconfigure: 'assist',
    fear: 'assist', intimidate: 'assist', shadow: 'assist', horsemanship: 'assist', skulk: 'assist',
    flanking: 'manual', bushido: 'manual', rampage: 'manual', afflict: 'manual', 'battle cry': 'assist',
    mentor: 'manual', riot: 'manual', evolve: 'manual', exploit: 'manual', fabricate: 'manual',
    afterlife: 'auto', training: 'assist', decayed: 'assist', backup: 'manual', bargain: 'manual',
    craft: 'manual', offspring: 'manual', saddle: 'manual', partner: 'none', companion: 'none',
    'umbra armor': 'assist', 'totem armor': 'assist', overload: 'manual', buyback: 'manual', retrace: 'manual',
    jumpstart: 'manual', aftermath: 'manual', entwine: 'manual', replicate: 'manual', splice: 'manual',
    spectacle: 'none', surge: 'none', prowl: 'none', emerge: 'assist', foretell: 'manual',
    plot: 'manual', disturb: 'manual', blitz: 'manual', casualty: 'manual', squad: 'manual', encore: 'manual',
    miracle: 'manual', 'more than meets the eye': 'manual', prototype: 'manual', 'for mirrodin!': 'auto',
    myriad: 'manual', melee: 'manual', provoke: 'manual', rebound: 'manual', haunt: 'manual', soulbond: 'manual',
    extort: 'manual', dethrone: 'manual', renown: 'manual', outlast: 'assist', scavenge: 'manual',
    transmute: 'manual', forecast: 'manual', transfigure: 'manual', echo: 'assist', cumulative: 'manual',
    vanishing: 'manual', fading: 'manual', amplify: 'manual', modular: 'manual', graft: 'manual',
    sunburst: 'manual', bloodthirst: 'manual', dredge: 'manual', 'hidden agenda': 'manual', banding: 'manual',
    phasing: 'manual', islandwalk: 'assist', swampwalk: 'assist', forestwalk: 'assist', mountainwalk: 'assist',
    plainswalk: 'assist', landwalk: 'assist', daybound: 'manual', nightbound: 'manual', ravenous: 'manual',
    compleated: 'none', 'read ahead': 'manual', enlist: 'manual', specialize: 'manual', discover: 'manual',
    gift: 'manual', impending: 'manual', 'job select': 'manual', freerunning: 'manual', ascend: 'manual',
  };
  const KW_NAMES = Object.keys(KEYWORDS).sort((a, b) => b.length - a.length);
  function keywordOf(part) {
    const p = part.trim().replace(/\.$/, '');
    if (!p) return null;
    for (const k of KW_NAMES) {
      if (p === k || p.startsWith(k + ' ') || p.startsWith(k + '—') || p.startsWith(k + ' —')) {
        // "enchant creature", "ward {2}", "protection from red", "equip {1}", "toxic 2"
        const rest = p.slice(k.length).trim();
        if (rest.length > 48) return null;
        if (k === 'flash' && rest) return null; // "flashback" is its own entry
        return { name: k, param: rest.replace(/^—\s*/, ''), status: KEYWORDS[k] };
      }
    }
    return null;
  }
  function keywordLine(line) {
    // A line made only of keywords ("flying, haste", "ward {2}", "protection from black and from red")
    const parts = line.split(/[,;](?![^{]*\})\s*/).map(s => s.trim()).filter(Boolean);
    if (!parts.length) return null;
    const out = [];
    for (const part of parts) { const k = keywordOf(part); if (!k) return null; out.push(k); }
    return out;
  }

  // ── Text normalisation ──────────────────────────────────
  function escRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  function normalise(oracle, name) {
    let t = String(oracle || '').replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/\u2212/g, '-');
    t = t.replace(/\([^()]*\)/g, '').replace(/[ \t]+/g, ' ');
    if (name) {
      const names = [name];
      if (name.includes(', ')) names.push(name.split(', ')[0]);
      const lead = name.split(/\s+(?:of|the)\s+/i)[0];
      if (lead && lead !== name && lead.split(' ').length <= 2 && lead.length >= 4) names.push(lead);
      names.sort((a, b) => b.length - a.length).forEach(n => { t = t.replace(new RegExp(`(^|[^\\w])${escRe(n)}(?![\\w])`, 'g'), '$1~'); });
    }
    t = t.toLowerCase();
    t = t.replace(/\bthis (creature|spell|artifact|enchantment|land|permanent|equipment|aura|vehicle|planeswalker|card|battle|saga|class|siege|token|case|room|attraction|contraption)\b/g, '~');
    return t.split('\n').map(s => s.trim().replace(/\s+\./g, '.')).filter(Boolean);
  }
  function sentences(text) {
    // split on ". " but keep quoted abilities ("...: ...") whole
    const out = []; let buf = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === '"') q = !q;
      buf += ch;
      if (ch === '.' && !q && (i === text.length - 1 || text[i + 1] === ' ')) { out.push(buf.trim().replace(/\.$/, '')); buf = ''; }
    }
    if (buf.trim()) out.push(buf.trim().replace(/\.$/, ''));
    return out.filter(Boolean);
  }

  // ── Targets ──────────────────────────────────────────────
  const ADJ = new Set(['attacking', 'blocking', 'tapped', 'untapped', 'nonland', 'noncreature', 'nonartifact', 'nonenchantment',
    'nonlegendary', 'nontoken', 'legendary', 'basic', 'nonbasic', 'white', 'blue', 'black', 'red', 'green', 'colorless',
    'multicolored', 'monocolored', 'nonwhite', 'nonblue', 'nonblack', 'nonred', 'nongreen', 'snow', 'token', 'nonhuman', 'face-down']);
  // longest first; value = kinds the target may be
  const NOUNS = [
    ['creature, player, or planeswalker', ['creature', 'player', 'planeswalker']],
    ['artifact, enchantment, or planeswalker', ['artifact', 'enchantment', 'planeswalker']],
    ['artifact, creature, or enchantment', ['artifact', 'creature', 'enchantment']],
    ['creature or planeswalker an opponent controls', ['creature', 'planeswalker'], 'opp'],
    ['instant or sorcery spell', ['spell'], null, { spellTypes: ['instant', 'sorcery'] }],
    ['instant or sorcery card', ['card'], null, { cardTypes: ['instant', 'sorcery'] }],
    ['activated or triggered ability', ['ability']],
    ['activated ability', ['ability']], ['triggered ability', ['ability']],
    ['spell or ability', ['ability']],
    ['noncreature spell', ['spell'], null, { notSpellTypes: ['creature'] }],
    ['creature spell', ['spell'], null, { spellTypes: ['creature'] }],
    ['artifact or enchantment spell', ['spell'], null, { spellTypes: ['artifact', 'enchantment'] }],
    ['creature or planeswalker', ['creature', 'planeswalker']],
    ['creature or player', ['creature', 'player']],
    ['player or planeswalker', ['player', 'planeswalker']],
    ['opponent or planeswalker', ['opponent', 'planeswalker']],
    ['artifact or enchantment', ['artifact', 'enchantment']],
    ['artifact or creature', ['artifact', 'creature']],
    ['creature or enchantment', ['creature', 'enchantment']],
    ['creature or vehicle', ['creature', 'vehicle']],
    ['artifact or land', ['artifact', 'land']],
    ['permanent card', ['card'], null, { cardTypes: ['permanent'] }],
    ['creature card', ['card'], null, { cardTypes: ['creature'] }],
    ['artifact card', ['card'], null, { cardTypes: ['artifact'] }],
    ['land card', ['card'], null, { cardTypes: ['land'] }],
    ['planeswalker', ['planeswalker']], ['permanent', ['permanent']], ['creature', ['creature']],
    ['artifact', ['artifact']], ['enchantment', ['enchantment']], ['land', ['land']], ['player', ['player']],
    ['opponent', ['opponent']], ['spell', ['spell']], ['battle', ['battle']], ['card', ['card']],
  ];
  const POST = [
    [/^ you control/, (s) => { s.ctrl = 'you'; }],
    [/^ you don't control/, (s) => { s.ctrl = 'opp'; }],
    [/^ (?:an opponent|your opponents|that player|target opponent|target player|defending player) controls?/, (s) => { s.ctrl = 'opp'; }],
    [/^ you own/, (s) => { s.ctrl = 'you'; }],
    [/^ an opponent owns/, (s) => { s.ctrl = 'opp'; }],
    [/^ with power (\d+) or less/, (s, m) => { s.powMax = +m[1]; }],
    [/^ with power (\d+) or greater/, (s, m) => { s.powMin = +m[1]; }],
    [/^ with toughness (\d+) or less/, (s, m) => { s.touMax = +m[1]; }],
    [/^ with toughness (\d+) or greater/, (s, m) => { s.touMin = +m[1]; }],
    [/^ with mana value (\d+) or less/, (s, m) => { s.mvMax = +m[1]; }],
    [/^ with mana value (\d+) or greater/, (s, m) => { s.mvMin = +m[1]; }],
    [/^ with mana value x or less/, (s) => { s.mvMax = 'X'; }],
    [/^ with flying/, (s) => { s.withKw = 'flying'; }],
    [/^ without flying/, (s) => { s.withoutKw = 'flying'; }],
    [/^ with defender/, (s) => { s.withKw = 'defender'; }],
    [/^ (?:in|from) (?:a|your|an opponent's|target player's|their) graveyard/, (s, m) => { s.zone = 'graveyard'; if (/your/.test(m[0])) s.ctrl = 'you'; if (/opponent/.test(m[0])) s.ctrl = 'opp'; }],
    [/^ (?:that's|that is) attacking or blocking/, (s) => { s.combat = true; }],
    [/^ (?:that's|that is) attacking/, (s) => { s.attacking = true; }],
    [/^ (?:that's|that is) blocking/, (s) => { s.blocking = true; }],
    [/^ that was dealt damage this turn/, (s) => { s.note = 'dealt damage this turn'; }],
  ];
  function readTarget(text, at) {
    // text[at] is just past "target "
    const spec = { kinds: null, ctrl: null, adj: [] };
    let i = at;
    for (;;) {
      const m = /^(\w[\w-]*)(?: or (attacking|blocking))? /.exec(text.slice(i));
      if (!m || !ADJ.has(m[1])) break;
      spec.adj.push(m[1]); if (m[2]) { spec.adj.push(m[2]); spec.adjOr = true; }
      i += m[0].length;
    }
    // creature subtype: "target goblin", "target elf or warrior you control" is rare, handle "target <subtype> creature"
    let rest = text.slice(i);
    let noun = null;
    for (const [w, kinds, ctrl, extra] of NOUNS) {
      const re = new RegExp(`^${escRe(w)}s?\\b`);
      const m = re.exec(rest);
      if (m) { noun = { w, kinds, ctrl, extra, len: m[0].length }; break; }
    }
    if (!noun) {
      const sub = /^([a-z]+) (creature|permanent)s?\b/.exec(rest);
      if (sub && !ADJ.has(sub[1])) { spec.subtype = sub[1]; noun = { kinds: [sub[2]], len: sub[0].length }; }
    }
    if (!noun) return null;
    spec.kinds = noun.kinds.slice();
    if (noun.ctrl) spec.ctrl = noun.ctrl;
    if (noun.extra) Object.assign(spec, noun.extra);
    i += noun.len;
    for (let guard = 0; guard < 4; guard++) {
      const tail = text.slice(i);
      let hit = false;
      for (const [re, fn] of POST) { const m = re.exec(tail); if (m) { fn(spec, m); i += m[0].length; hit = true; break; } }
      if (!hit) break;
    }
    return { spec, end: i };
  }
  // Replace every target phrase in a sentence with @T<n>; returns the specs in order.
  function extractTargets(s, specs) {
    let out = '';
    let i = 0;
    const re = /\b(?:(up to (one|two|three|four|five|x|\d+)|any number of|one or two|one or more|(one|two|three|four|five|\d+)) )?(another |other )?(target|any target)\b/g;
    let m;
    while ((m = re.exec(s))) {
      let spec, end;
      if (m[5] === 'any target') {
        spec = { kinds: ['creature', 'player', 'planeswalker', 'battle'], ctrl: null, adj: [], any: true };
        end = m.index + m[0].length;
      } else {
        const r = readTarget(s, m.index + m[0].length + 1);
        if (!r) { spec = { kinds: null, unknown: true, ctrl: null, adj: [] }; end = m.index + m[0].length; }
        else { spec = r.spec; end = r.end; }
      }
      if (m[2]) { spec.count = num(m[2]); spec.upTo = true; }
      else if (m[1] === 'any number of') { spec.count = 'any'; spec.upTo = true; }
      else if (m[1] === 'one or two') { spec.count = 2; spec.min = 1; }
      else if (m[3]) spec.count = num(m[3]);
      if (m[4]) spec.other = true;
      if (/\beach of $/.test(s.slice(Math.max(0, m.index - 8), m.index))) spec.each = true;
      out += s.slice(i, m.index) + '@t' + specs.length;
      specs.push(spec);
      i = end;
      re.lastIndex = end;
    }
    return out + s.slice(i);
  }

  // ── Groups ("each creature you control", "each opponent") ──
  function readGroup(g) {
    g = g.trim();
    if (/^(each|all) opponents?$|^each opponent$|^your opponents$/.test(g)) return { each: 'opponent' };
    if (/^(each|all) players?$/.test(g)) return { each: 'player' };
    if (/^you$/.test(g)) return 'you';
    const m = /^(?:(?:each|all) )?(other )?((?:non\w+ |tapped |untapped |attacking |blocking |white |blue |black |red |green |colorless |multicolored )*)(creatures?|planeswalkers?|permanents?|artifacts?|enchantments?|lands?|nonland permanents?|creatures? and planeswalkers?|creatures? and each player|creatures? and each planeswalker|other creatures?|permanents)(?: (you control|you don't control|your opponents control|an opponent controls|target player controls|target opponent controls|defending player controls))?( with (?:power|toughness|mana value) \d+ or (?:less|greater)| with flying| without flying)?$/.exec(g);
    if (!m) return null;
    const what = m[3];
    const grp = { each: /planeswalker/.test(what) && !/creature/.test(what) ? 'planeswalker' : /creature/.test(what) ? 'creature' : /artifact/.test(what) ? 'artifact' : /enchantment/.test(what) ? 'enchantment' : /^lands?$/.test(what) ? 'land' : 'permanent', adj: m[2].trim() ? m[2].trim().split(' ') : [] };
    if (/nonland permanent/.test(what)) grp.adj.push('nonland');
    if (m[1] || /^other/.test(what)) grp.other = true;
    if (/and each player/.test(what)) grp.andPlayers = true;
    if (/and (each )?planeswalker/.test(what)) grp.andWalkers = true;
    if (m[4]) grp.ctrl = /you control/.test(m[4]) && !/don't/.test(m[4]) ? 'you' : 'opp';
    if (m[5]) { const r = /(power|toughness|mana value) (\d+) or (less|greater)/.exec(m[5]); if (r) grp[{ power: 'pow', toughness: 'tou', 'mana value': 'mv' }[r[1]] + (r[3] === 'less' ? 'Max' : 'Min')] = +r[2]; if (/with flying/.test(m[5])) grp.withKw = 'flying'; if (/without flying/.test(m[5])) grp.withoutKw = 'flying'; }
    return grp;
  }
  // a reference to an object in an effect: @tN, "it", "~", "you", a group
  function readRef(r, ctx) {
    r = r.trim();
    let m = /^@t(\d+)$/.exec(r);
    if (m) { ctx.last = 'T' + m[1]; return { t: +m[1] }; }
    if (r === '~' || r === 'itself') return { self: true };
    if (ctx.last === 'created' && /^(it|them|that token|those tokens|the token|the tokens|that creature|those creatures)$/.test(r)) return { created: true };
    if (/^(it|that creature|that permanent|that card|the creature|the permanent|them|those creatures|that spell)$/.test(r)) return ctx.last && ctx.last !== 'created' ? (ctx.last === 'self' ? { self: true } : { t: +ctx.last.slice(1) }) : null;
    if (r === 'you') return { you: true };
    if (/^(that player|its controller|that creature's controller|that permanent's controller|its owner|that spell's controller)$/.test(r)) {
      if (ctx.last && ctx.last !== 'self') return { controllerOf: +ctx.last.slice(1) };
      if (r === 'that player' && ctx.thatPlayer) return { [ctx.thatPlayer]: true };
      return null;
    }
    if (r === 'defending player' && ctx.defending) return { defending: true };
    if (/^(enchanted|equipped) creature$/.test(r)) return { attached: true };
    if (/^(enchanted|equipped) creature's controller$/.test(r)) return { attachedController: true };
    const g = readGroup(r);
    if (g === 'you') return { you: true };
    if (g) return { group: g };
    return null;
  }
  function amount(w, ctx) {
    if (w == null) return null;
    const n = num(w);
    if (n === 'X') { ctx.x = true; return { x: true }; }
    if (n != null) return { n };
    return null;
  }
  const KWLIST = '(flying|first strike|double strike|deathtouch|lifelink|trample|haste|vigilance|reach|menace|indestructible|hexproof|shroud|infect|defender)';
  function kwSplit(s) { return s.split(/,? and |, /).map(x => x.trim()).filter(x => new RegExp(`^${KWLIST}$`).test(x)); }

  // ── One clause → ops ─────────────────────────────────────
  // Every pattern runs on a clause whose targets are already @tN placeholders.
  const SUBJ = '(~|it|you|@t\\d+|that creature|that player|each opponent|each player|its controller|target player|enchanted creature|equipped creature)';
  const PATTERNS = [
    // damage
    [new RegExp(`^(?:${SUBJ} )?deals? ${NUM} damage to (.+?)(?: and ${NUM} damage to (.+?))?(?: and (\\d+|x) damage to (.+?))?$`), (m, ctx) => {
      const src = m[1] && m[1] !== '~' && m[1] !== 'it' ? readRef(m[1], ctx) : { self: true };
      const ops = [];
      const add = (a, to) => {
        const parts = to.split(/ and (?=each |@t|you\b|target |that )/);
        for (const p of parts) { const ref = readRef(p.replace(/^to /, ''), ctx); if (!ref) return false; ops.push({ op: 'damage', amt: amount(a, ctx), to: ref, src }); }
        return true;
      };
      if (!add(m[2], m[3])) return null;
      if (m[4] && !add(m[4], m[5])) return null;
      if (m[6] && !add(m[6], m[7])) return null;
      return ops;
    }],
    [new RegExp(`^(?:${SUBJ} )?deals? damage equal to (?:its|~'s|that creature's) power to (.+)$`), (m, ctx) => {
      const src = m[1] && m[1] !== '~' ? readRef(m[1], ctx) : { self: true };
      const to = readRef(m[2], ctx); if (!to || !src) return null;
      return [{ op: 'damage', amt: { powerOf: src }, to, src }];
    }],
    [/^(@t\d+|~) fights? (@t\d+|~|another target creature|up to one target creature)$/, (m, ctx) => {
      const a = readRef(m[1], ctx), b = readRef(m[2], ctx); if (!a || !b) return null;
      return [{ op: 'fight', a, b }];
    }],
    // destroy / exile / bounce
    [/^destroy (.+?)(?:\. (?:it|they) can't be regenerated)?$/, (m, ctx) => { const parts = m[1].split(/ and (?=@t)/); const ops = []; for (const p of parts) { const r = readRef(p, ctx); if (!r) return null; ops.push({ op: 'destroy', to: r }); } return ops; }],
    [/^exile (.+?)(?: until .*)?$/, (m, ctx) => {
      if (/ until /.test(m[0]) || /top|library|hand|from your graveyard$|cards? from/.test(m[1])) return null;
      const parts = m[1].split(/ and (?=@t)/); const ops = []; for (const p of parts) { const r = readRef(p, ctx); if (!r) return null; ops.push({ op: 'exile', to: r }); } return ops;
    }],
    [/^return (.+?) to (?:its|their) owners?'s? hands?$/, (m, ctx) => { const parts = m[1].split(/ and (?=@t)/); const ops = []; for (const p of parts) { const r = readRef(p, ctx); if (!r) return null; ops.push({ op: 'bounce', to: r }); } return ops; }],
    [/^return (@t\d+|~) (?:from your graveyard )?to (?:your|its owner's) hand$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [{ op: 'toHand', to: r }] : null; }],
    [/^return (@t\d+|~) (?:from your graveyard )?to the battlefield(?: under (?:your|its owner's) control)?( tapped)?$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [{ op: 'reanimate', to: r, tapped: !!m[2] }] : null; }],
    [/^put (@t\d+) on (top|the bottom) of (?:its|their) owner's library$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [{ op: 'tuck', to: r, bottom: m[2] !== 'top' }] : null; }],
    [/^(?:@t\d+'s owner|its owner) puts it on (?:the )?(top|bottom) of (?:their|its) library$/, (m, ctx) => ctx.last ? [{ op: 'tuck', to: { t: +ctx.last.slice(1) }, bottom: m[1] !== 'top' }] : null],
    [/^counter (@t\d+)(?: unless its controller pays \{(\d+|x)\})?$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [{ op: 'counter', to: r, unless: m[2] ? (m[2] === 'x' ? 'X' : +m[2]) : null }] : null; }],
    // pump and keywords until end of turn
    [/^(.+?) gets? ([+-]\d+|[+-]x)\/([+-]\d+|[+-]x)(?: and gains? (.+?))? until end of turn$/, (m, ctx) => {
      const to = readRef(m[1], ctx); if (!to) return null;
      const p = m[2].includes('x') ? { x: m[2][0] === '-' ? -1 : 1 } : +m[2];
      const t = m[3].includes('x') ? { x: m[3][0] === '-' ? -1 : 1 } : +m[3];
      if (typeof p === 'object' || typeof t === 'object') ctx.x = true;
      const kws = m[4] ? kwSplit(m[4]) : [];
      if (m[4] && !kws.length) return null;
      return [{ op: 'pump', to, p, t, kws }];
    }],
    [new RegExp(`^(.+?) gains? (.+?) until end of turn$`), (m, ctx) => { const to = readRef(m[1], ctx); const kws = kwSplit(m[2]); return to && kws.length ? [{ op: 'pump', to, p: 0, t: 0, kws }] : null; }],
    // cards
    [new RegExp(`^(?:you )?draws? ${NUM} cards?$`), (m, ctx) => [{ op: 'draw', who: { you: true }, amt: amount(m[1], ctx) }]],
    [new RegExp(`^(@t\\d+|each player|each opponent|that player|its controller) draws? ${NUM} cards?$`), (m, ctx) => { const w = readRef(m[1], ctx); return w ? [{ op: 'draw', who: w, amt: amount(m[2], ctx) }] : null; }],
    [new RegExp(`^(?:you )?draws? ${NUM} cards?, then discards? ${NUM} cards?$`), (m, ctx) => [{ op: 'draw', who: { you: true }, amt: amount(m[1], ctx) }, { op: 'discard', who: { you: true }, amt: amount(m[2], ctx) }]],
    [new RegExp(`^(?:you )?discards? ${NUM} cards?, then draws? ${NUM} cards?$`), (m, ctx) => [{ op: 'discard', who: { you: true }, amt: amount(m[1], ctx) }, { op: 'draw', who: { you: true }, amt: amount(m[2], ctx) }]],
    [new RegExp(`^discards? ${NUM} cards?( at random)?$`), (m, ctx) => [{ op: 'discard', who: { you: true }, amt: amount(m[1], ctx), random: !!m[2] }]],
    [new RegExp(`^(?:you )?put ${NUM} cards? from your hand on top of your library(?: in any order)?$`), (m, ctx) => [{ op: 'putBack', amt: amount(m[1], ctx) }]],
    [/^regenerate (~|@t\d+|it|enchanted creature|equipped creature)$/, (m, ctx) => { const to = readRef(m[1], ctx); return to ? [{ op: 'regen', to }] : null; }],
    [new RegExp(`^(@t\\d+|each player|each opponent|that player|you) discards? ${NUM} cards?( at random)?$`), (m, ctx) => { const w = readRef(m[1], ctx); return w ? [{ op: 'discard', who: w, amt: amount(m[2], ctx), random: !!m[3] }] : null; }],
    [new RegExp(`^(@t\\d+|each player|each opponent|that player|you) mills? ${NUM} cards?$`), (m, ctx) => { const w = readRef(m[1], ctx); return w ? [{ op: 'mill', who: w, amt: amount(m[2], ctx) }] : null; }],
    [new RegExp(`^mill ${NUM} cards?$`), (m, ctx) => [{ op: 'mill', who: { you: true }, amt: amount(m[1], ctx) }]],
    [new RegExp(`^scry ${NUM}$`), (m, ctx) => [{ op: 'scry', amt: amount(m[1], ctx) }]],
    [new RegExp(`^surveil ${NUM}$`), (m, ctx) => [{ op: 'surveil', amt: amount(m[1], ctx) }]],
    // life
    [new RegExp(`^(you|@t\\d+|each player|each opponent|that player|its controller|enchanted creature's controller) (gains?|loses?) ${NUM} life$`), (m, ctx) => { const w = readRef(m[1], ctx); return w ? [{ op: /gain/.test(m[2]) ? 'gainLife' : 'loseLife', who: w, amt: amount(m[3], ctx) }] : null; }],
    [/^(you|its controller|that player|@t\d+) gains? life equal to (?:its|that creature's|the exiled creature's) (power|toughness)$/, (m, ctx) => { const w = readRef(m[1], ctx); return w && ctx.last ? [{ op: 'gainLife', who: w, amt: { [m[2] + 'Of']: { t: +ctx.last.slice(1) } } }] : null; }],
    [/^(each opponent|@t\d+|that player) loses (\w+) life and you gain (\w+) life$/, (m, ctx) => { const w = readRef(m[1], ctx); const a = amount(m[2], ctx), b = amount(m[3], ctx); return w && a && b ? [{ op: 'loseLife', who: w, amt: a }, { op: 'gainLife', who: { you: true }, amt: b }] : null; }],
    [/^(?:~ )?deals damage equal to the sacrificed creature's power to (.+)$/, (m, ctx) => { const to = readRef(m[1], ctx); return to ? [{ op: 'damage', amt: { sacrificedPower: true }, to, src: { self: true } }] : null; }],
    [/^you gain life equal to the damage dealt this way$/, (m, ctx) => [{ op: 'gainLife', who: { you: true }, amt: { lastDamage: true } }]],
    // counters
    [new RegExp(`^put ${NUM} ([+-]1/[+-]1|\\w+) counters? on (.+)$`), (m, ctx) => { const to = readRef(m[3], ctx); return to ? [{ op: 'counters', to, kind: m[2], amt: amount(m[1], ctx) }] : null; }],
    [new RegExp(`^(@t\\d+|~) gets? ${NUM} ([+-]1/[+-]1) counters?$`), (m, ctx) => { const to = readRef(m[1], ctx); return to ? [{ op: 'counters', to, kind: m[3], amt: amount(m[2], ctx) }] : null; }],
    // tap / untap
    [/^(tap|untap) (.+?)(?:\. (?:it|that creature|those creatures) doesn't untap during its controller's next untap step)?$/, (m, ctx) => { const parts = m[2].split(/ and (?=@t)/); const ops = []; for (const p of parts) { const r = readRef(p, ctx); if (!r) return null; ops.push({ op: m[1], to: r }); } return ops; }],
    [/^(@t\d+|it|that creature|those creatures) (?:doesn't|don't) untap during (?:its|their) controller'?s'? next untap step$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [{ op: 'freeze', to: r }] : null; }],
    // sacrifice
    [new RegExp(`^(each opponent|each player|@t\\d+|that player|you) sacrifices? ${NUM} (creatures?|permanents?|artifacts?|enchantments?|lands?|nonland permanents?|creatures? or planeswalkers?|attacking creatures?)(?: (?:they|you) control)?(?: of (?:their|your) choice)?$`), (m, ctx) => { const w = readRef(m[1], ctx); const k = m[3].replace(/s$/, '').replace(/s or /, ' or '); return w ? [{ op: 'sacrifice', who: w, amt: amount(m[2], ctx), kind: k }] : null; }],
    [/^sacrifice ~$/, () => [{ op: 'sacSelf' }]],
    // tokens
    [/^create (.+?) tokens?(?: with (.+?))?(?: that (?:are|is) (?:tapped and )?attacking)?$/, (m, ctx) => {
      const r = readTokens(m[1], m[2]);
      if (!r) return null;
      if (/attacking/.test(m[0])) r.note = 'attacking';
      ctx.last = 'created';
      return [Object.assign({ op: 'tokens' }, r, { amt: r.amt === 'X' ? (ctx.x = true, { x: true }) : { n: r.amt } })];
    }],
    [/^investigate$/, () => [{ op: 'tokens', amt: { n: 1 }, named: 'Clue' }]],
    // library search: the table opens a picker with the matching cards
    [/^search your library for (?:up to (one|two|three|\w+) |a |an )?(.+?) cards?(?:,? reveal (?:it|them))?, put (?:it|that card|them|those cards) (into your hand|onto the battlefield(?: tapped)?|on top of your library)(?:, then shuffle| and the other into your hand, then shuffle)?$/, (m) => {
      const n = m[1] ? num(m[1]) : 1;
      return [{ op: 'search', amt: { n: n === 'X' ? 1 : n }, filter: m[2].replace(/ cards?$/, ''), dest: /battlefield/.test(m[3]) ? 'battlefield' : /hand/.test(m[3]) ? 'hand' : 'top', tapped: /tapped/.test(m[3]) }];
    }],
    [/^(?:then )?shuffle(?: your library)?$/, () => [{ op: 'shuffle' }]],
    [/^(its controller|that player|@t\d+) (?:may )?search(?:es)? their library for (?:a|an) (.+?) cards?, puts? (?:it|that card) onto the battlefield( tapped)?(?:, then shuffles?)?$/, (m, ctx) => { const w = readRef(m[1], ctx); return w ? [{ op: 'search', who: w, amt: { n: 1 }, filter: m[2], dest: 'battlefield', tapped: !!m[3], optional: true }] : null; }],
    [/^destroy (@t\d+) if it has mana value (\d+) or less$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [{ op: 'destroy', to: r, ifMvMax: +m[2] }] : null; }],
    [new RegExp(`^exile the top ${NUM} cards? of your library$`), (m, ctx) => [{ op: 'exileTop', amt: amount(m[1], ctx) }]],
    [/^add (?:\{[^}]+\})+(?: or (?:\{[^}]+\})+)*$|^add (?:one|two|three|x) mana .*$/, () => [{ op: 'mana' }]],
    [/^(@t\d+|you|each player|each opponent) loses? half (?:their|your) life, rounded up$/, (m, ctx) => { const w = readRef(m[1], ctx); return w ? [{ op: 'loseLife', who: w, amt: { halfLife: true } }] : null; }],
    [/^transform ~$/, () => [{ op: 'transform' }]],
    [/^return ~ to its owner's hand$/, () => [{ op: 'bounce', to: { self: true } }]],
    [/^(?:~|it) can't be blocked this turn$/, (m, ctx) => [{ op: 'flagEOT', to: m[0][0] === '~' ? { self: true } : (ctx.last ? { t: +ctx.last.slice(1) } : { self: true }), flag: 'unblockable' }]],
    [/^(@t\d+|~) can't be blocked this turn$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [{ op: 'flagEOT', to: r, flag: 'unblockable' }] : null; }],
    [/^(@t\d+|~|each creature (?:your opponents control|you don't control)|creatures your opponents control) can't block this turn$/, (m, ctx) => { const r = readRef(m[1].replace(/^creatures your/, 'each creature your'), ctx); return r ? [{ op: 'flagEOT', to: r, flag: 'cantBlock' }] : null; }],
    [/^(?:creatures you control|each creature you control) get ([+-]\d+)\/([+-]\d+)(?: and gain (.+?))? until end of turn$/, (m) => [{ op: 'pump', to: { group: { each: 'creature', ctrl: 'you', adj: [] } }, p: +m[1], t: +m[2], kws: m[3] ? kwSplit(m[3]) : [] }]],
    [/^(?:creatures your opponents control|each creature your opponents control) get ([+-]\d+)\/([+-]\d+) until end of turn$/, (m) => [{ op: 'pump', to: { group: { each: 'creature', ctrl: 'opp', adj: [] } }, p: +m[1], t: +m[2], kws: [] }]],
    [/^(?:all |each )?creatures get ([+-]\d+)\/([+-]\d+) until end of turn$/, (m) => [{ op: 'pump', to: { group: { each: 'creature', adj: [] } }, p: +m[1], t: +m[2], kws: [] }]],
  ];
  const TOKEN_NAMED = ['treasure', 'food', 'clue', 'blood', 'map', 'powerstone', 'gold', 'shard', 'incubator', 'junk', 'lander'];
  function readTokens(s, withText) {
    // "two 1/1 white soldier creature tokens", "a treasure token", "a 2/2 black zombie creature token tapped"
    let m = new RegExp(`^${NUM} (tapped )?(?:(legendary) )?(?:(\\d+|x)/(\\d+|x) )?((?:white|blue|black|red|green|colorless)(?:(?:,| and|, and) (?:white|blue|black|red|green))*)? ?((?:[a-z]+ )*?)(artifact creature|enchantment creature|creature|artifact|enchantment)$`).exec(s.replace(/ tokens?$/, ''));
    if (m) {
      const [, amtW, tappedW, legendW, pw, tg, colorW, subW, typeWord] = m;
      const amt = num(amtW);
      const colors = colorW ? colorW.split(/,? and |, /).map(c => COLORS[c.trim()]).filter(Boolean) : [];
      const subtypes = (subW || '').trim();
      const kws = withText ? kwSplit(withText) : [];
      if (withText && !kws.length) return null;
      if (!pw && /creature/.test(typeWord)) return null;
      if (pw === 'x' || tg === 'x') return null;
      const cap = (w) => w.replace(/\b\w/g, c => c.toUpperCase());
      return { amt, tapped: !!tappedW, def: { name: cap(subtypes || typeWord), power: pw != null ? +pw : undefined, toughness: tg != null ? +tg : undefined, colors: colors.join('') || 'C', typeLine: `Token ${legendW ? 'Legendary ' : ''}${cap(typeWord)}${subtypes ? ' — ' + cap(subtypes) : ''}`, oracle: kws.map(cap).join(', ') } };
    }
    m = new RegExp(`^${NUM} (tapped )?(${TOKEN_NAMED.join('|')})$`).exec(s.replace(/ tokens?$/, ''));
    if (m) return { amt: num(m[1]), tapped: !!m[2], named: m[3].replace(/\b\w/, c => c.toUpperCase()) };
    return null;
  }

  // split a sentence into clauses at ", then", "; ", " and " + verb
  const VERB = '(?:you |target |@t\\d+ |it |~ |each |that |its controller |they )?(?:draw|draws|create|put|return|exile|destroy|tap|untap|scry|surveil|gain|gains|lose|loses|search|shuffle|sacrifice|sacrifices|mill|mills|discard|discards|deal|deals|counter|investigate|transform|fight|fights)\\b';
  function clauses(s) {
    return s.split(new RegExp(`(?:,? then |; |,? and (?=${VERB}))`)).map(x => x.trim().replace(/^then /, '')).filter(Boolean);
  }

  // ── An effect: one paragraph of rules text ─────────────
  function parseEffect(text, extra, hint) {
    const ctx = Object.assign({ last: null, x: false }, hint || {});
    const eff = { targets: [], ops: [], unparsed: [], text, optional: false };
    const sents = sentences(text);
    for (let raw of sents) {
      let s = raw.trim();
      if (!s) continue;
      if (/^(?:it|~) can't be countered$/.test(s) || /^this spell can't be countered$/.test(s)) { eff.uncounterable = true; continue; }
      if (/^(?:it|they) can't be regenerated$/.test(s)) { eff.ops.forEach(o => { if (o.op === 'destroy') o.noRegen = true; }); continue; }
      if (/^if ~ was kicked, /.test(s) || /^if this spell was kicked, /.test(s)) { eff.kicked = parseEffect(s.replace(/^if (?:~|this spell) was kicked, /, '')); eff.ops.push({ op: 'note', text: 'Kicked: ' + s.replace(/^if (?:~|this spell) was kicked, /, '') }); continue; }
      let optional = false;
      if (/^you may /.test(s)) { optional = true; s = s.replace(/^you may /, ''); }
      if (/^(if|as long as|unless|for each|where|this ability|activate|spend|cast|you can't|it costs|~ costs|this spell costs)\b/.test(s)) { eff.unparsed.push(raw); continue; }
      const t = extractTargets(s, eff.targets);
      let all = [];
      let ok = true;
      for (const cl of clauses(t)) {
        let hit = null;
        for (const [re, fn] of PATTERNS) { const m = re.exec(cl); if (m) { hit = fn(m, ctx); if (hit) break; } }
        if (!hit) { ok = false; break; }
        all = all.concat(hit);
      }
      if (!ok) { eff.unparsed.push(raw); continue; }
      if (all.length && all.every(o => o.op === 'mana')) { eff.manaOnly = true; continue; }
      if (optional) { all.forEach(o => { o.optional = true; }); }
      eff.ops = eff.ops.concat(all);
    }
    if (ctx.x) eff.x = true;
    if (extra) Object.assign(eff, extra);
    eff.status = eff.manaOnly && !eff.ops.length && !eff.unparsed.length ? 'none' : !eff.ops.length ? 'manual' : eff.unparsed.length ? 'assist' : 'auto';
    if (eff.targets.some(t => t.unknown || (t.kinds && t.kinds.includes('ability')))) eff.status = 'manual';
    return eff;
  }

  // ── Triggers ─────────────────────────────────────────────
  const TRIGGERS = [
    [/^~ enters(?: the battlefield)?(?: or attacks)?$/, (m) => ({ event: /attacks/.test(m[0]) ? ['etb', 'attack'] : ['etb'] })],
    [/^~ enters(?: the battlefield)? or dies$/, () => ({ event: ['etb', 'dies'] })],
    [/^~ dies$|^~ is put into a graveyard from the battlefield$/, () => ({ event: ['dies'] })],
    [/^~ leaves the battlefield$/, () => ({ event: ['ltb'] })],
    [/^~ attacks(?: or blocks)?$/, (m) => ({ event: /blocks/.test(m[0]) ? ['attack', 'block'] : ['attack'] })],
    [/^~ blocks$/, () => ({ event: ['block'] })],
    [/^~ attacks and isn't blocked$/, () => ({ event: ['unblocked'] })],
    [/^~ becomes blocked$/, () => ({ event: ['blocked'] })],
    [/^~ deals combat damage to a player(?: or battle)?$/, () => ({ event: ['combatDamagePlayer'] })],
    [/^~ deals combat damage to an opponent$/, () => ({ event: ['combatDamagePlayer'] })],
    [/^you cast a noncreature spell$/, () => ({ event: ['cast'], filter: { not: 'creature' } })],
    [/^you cast an instant or sorcery spell$/, () => ({ event: ['cast'], filter: { is: ['instant', 'sorcery'] } })],
    [/^you cast a creature spell$/, () => ({ event: ['cast'], filter: { is: ['creature'] } })],
    [/^you cast an? (artifact|enchantment|instant|sorcery|legendary|multicolored|historic|kicked) spell$/, (m) => ({ event: ['cast'], filter: { is: [m[1]] } })],
    [/^you cast a spell$/, () => ({ event: ['cast'], filter: {} })],
    [/^an opponent casts a spell$/, () => ({ event: ['oppCast'], filter: {} })],
    [/^an opponent casts a noncreature spell$/, () => ({ event: ['oppCast'], filter: { not: 'creature' } })],
    [/^a player casts a spell with mana value (\d+) or less$/, (m) => ({ event: ['cast', 'oppCast'], filter: { mvMax: +m[1] } })],
    [/^a player casts a spell$/, () => ({ event: ['cast', 'oppCast'], filter: {} })],
    [/^(another )?(nontoken )?creature you control enters(?: the battlefield)?$/, (m) => ({ event: ['etbOther'], filter: { kind: 'creature', other: !!m[1], nontoken: !!m[2], ctrl: 'you' } })],
    [/^(another )?creature enters(?: the battlefield)?(?: under your control)?$/, (m) => ({ event: ['etbOther'], filter: { kind: 'creature', other: !!m[1], ctrl: /your control/.test(m[0]) ? 'you' : 'you' } })],
    [/^a land you control enters$|^a land enters(?: the battlefield)? under your control$/, () => ({ event: ['etbOther'], filter: { kind: 'land', ctrl: 'you' } })],
    [/^(another )?(nontoken )?creature you control dies$/, (m) => ({ event: ['diesOther'], filter: { kind: 'creature', other: !!m[1], nontoken: !!m[2], ctrl: 'you' } })],
    [/^(another )?creature dies$/, (m) => ({ event: ['diesOther'], filter: { kind: 'creature', other: !!m[1] } })],
    [/^you gain life$/, () => ({ event: ['lifeGain'] })],
    [/^you attack$/, () => ({ event: ['youAttack'] })],
    [/^(another )?creature you control attacks$/, (m) => ({ event: ['attackOther'], filter: { other: !!m[1] } })],
    [/^the beginning of your upkeep$/, () => ({ event: ['upkeep'] })],
    [/^the beginning of each upkeep$/, () => ({ event: ['upkeep'], each: true })],
    [/^the beginning of your end step$|^the beginning of the end step$/, () => ({ event: ['endStep'] })],
    [/^the beginning of each end step$/, () => ({ event: ['endStep'], each: true })],
    [/^the beginning of combat on your turn$/, () => ({ event: ['beginCombat'] })],
    [/^the beginning of your precombat main phase$|^the beginning of your first main phase$/, () => ({ event: ['main1'] })],
    [/^the beginning of your draw step$/, () => ({ event: ['drawStep'] })],
  ];
  function parseTrigger(line) {
    const m = /^(when|whenever|at) (.+?), (.+)$/.exec(line);
    if (!m) return null;
    let cond = m[2], body = m[3], ifClause = null;
    const ifm = /^if (.+?), (.+)$/.exec(body);
    if (ifm) { ifClause = ifm[1]; body = ifm[2]; }
    let trig = null;
    for (const [re, fn] of TRIGGERS) { const mm = re.exec(cond); if (mm) { trig = fn(mm); break; } }
    if (!trig) return { kind: 'trigger', text: line, status: 'manual', cond };
    const hint = trig.event.includes('cast') || trig.event.includes('oppCast') ? { thatPlayer: 'caster' } : trig.event.includes('combatDamagePlayer') ? { thatPlayer: 'damagedPlayer', defending: true } : trig.event.includes('attack') ? { defending: true } : null;
    const eff = parseEffect(body, null, hint);
    const out = Object.assign({ kind: 'trigger', text: line, cond, effect: eff, once: /^this ability triggers only once/.test(body) }, trig);
    if (ifClause) { out.ifClause = ifClause; out.status = eff.status === 'auto' ? 'assist' : eff.status; }
    else out.status = eff.status;
    if (trig.each) out.status = out.status === 'auto' ? 'assist' : out.status;
    return out;
  }

  // ── Activated abilities ─────────────────────────────────
  function parseCost(cost) {
    const c = { tap: false, untap: false, mana: '', sacSelf: false, life: 0, discard: 0, loyalty: null, removeCounters: null, other: [], exileSelf: false };
    const lm = /^([+-]?\d+|[+-]?x)$/.exec(cost.trim());
    if (lm) { c.loyalty = lm[1].toLowerCase() === 'x' || /x/.test(lm[1]) ? 'X' : parseInt(lm[1], 10); return c; }
    for (let part of cost.split(/,\s*/)) {
      part = part.trim();
      if (part === '{t}') c.tap = true;
      else if (part === '{q}') c.untap = true;
      else if (/^(\{[^}]+\})+$/.test(part)) c.mana += part;
      else if (/^sacrifice ~$/.test(part)) c.sacSelf = true;
      else if (/^exile ~ from your graveyard$/.test(part)) c.exileSelf = true;
      else if (/^pay (\d+) life$/.test(part)) c.life = +/(\d+)/.exec(part)[1];
      else if (/^discard (a|one|two) cards?$/.test(part)) c.discard = num(/discard (\w+)/.exec(part)[1]);
      else if (/^discard ~$/.test(part)) c.discardSelf = true;
      else if (/^remove (a|one|two|three|x) ([+-]1\/[+-]1|\w+) counters? from ~$/.test(part)) { const r = /^remove (\w+) (\S+)/.exec(part); c.removeCounters = { n: num(r[1]), kind: r[2] }; }
      else c.other.push(part);
    }
    return c;
  }
  function parseActivated(line) {
    const m = /^((?:\{[^}]+\}|[+-−]?\d+|[+-]?x|[^:"]){1,120}?):\s*(.+)$/.exec(line);
    if (!m) return null;
    const costText = m[1].trim();
    if (/^(choose|when|whenever|at|if|as)\b/.test(costText) || !/(\{|^[+-]?\d+$|^[+-]?x$|sacrifice|discard|pay|remove|exile|tap an untapped)/.test(costText)) return null;
    const cost = parseCost(costText);
    let body = m[2];
    let limit = null;
    const lim = /\.? activate (?:only as a sorcery|only once each turn|only during your turn|only if .+?|this ability only .+?)$/.exec(body);
    if (lim) { limit = lim[0].replace(/^\.? /, ''); body = body.slice(0, lim.index); }
    // mana abilities: nothing for the table to do but tap
    if (/^add \{|^add (one|two|three|x) mana|^add mana|^add an amount of/.test(body)) return { kind: 'mana', text: line, cost, status: 'none' };
    const eff = parseEffect(body);
    let status = eff.status;
    if (cost.other.length && status === 'auto') status = 'assist';
    return { kind: cost.loyalty != null ? 'loyalty' : 'activated', text: line, costText, cost, effect: eff, limit, status, sorcery: /sorcery/.test(limit || '') || cost.loyalty != null };
  }

  // ── Static abilities ────────────────────────────────────
  function parseStatic(line) {
    let m;
    if (/^~ enters(?: the battlefield)? tapped$/.test(line)) return { kind: 'static', text: line, entersTapped: true, status: 'auto' };
    if (/^as ~ enters(?: the battlefield)?, you may pay 2 life\. if you don't, it enters(?: the battlefield)? tapped$/.test(line)) return { kind: 'static', text: line, entersTapped: 'shock', status: 'auto' };
    if ((m = /^~ enters(?: the battlefield)? tapped unless you control an? (\w+)(?: or an? (\w+))?$/.exec(line))) return { kind: 'static', text: line, entersTapped: { unless: [m[1], m[2]].filter(Boolean) }, status: 'auto' };
    if (/^~ enters(?: the battlefield)? tapped unless /.test(line)) return { kind: 'static', text: line, entersTapped: 'ask', status: 'assist' };
    if ((m = /^(?:~ enters(?: the battlefield)? with|~ enters with) (\w+) ([+-]1\/[+-]1|\w+) counters? on it$/.exec(line))) return { kind: 'static', text: line, entersWith: { n: num(m[1]), kind: m[2] }, status: num(m[1]) === 'X' ? 'assist' : 'auto' };
    if ((m = /^(enchanted|equipped) creature gets ([+-]\d+)\/([+-]\d+)(?: and has (.+))?$/.exec(line))) { const kws = m[4] ? kwSplit(m[4]) : []; return { kind: 'static', text: line, buff: { who: 'attached', p: +m[2], t: +m[3], kws }, status: m[4] && !kws.length ? 'assist' : 'auto' }; }
    if ((m = /^(enchanted|equipped) creature has (.+)$/.exec(line))) { const kws = kwSplit(m[2]); return { kind: 'static', text: line, buff: { who: 'attached', p: 0, t: 0, kws }, status: kws.length ? 'auto' : 'manual' }; }
    if (/^enchanted creature can't attack or block(?:, and its activated abilities can't be activated)?$/.test(line)) return { kind: 'static', text: line, restrict: { who: 'attached', cantAttack: true, cantBlock: true }, status: /activated/.test(line) ? 'assist' : 'auto' };
    if (/^enchanted creature can't attack$/.test(line)) return { kind: 'static', text: line, restrict: { who: 'attached', cantAttack: true }, status: 'auto' };
    if (/^enchanted creature can't block$/.test(line)) return { kind: 'static', text: line, restrict: { who: 'attached', cantBlock: true }, status: 'auto' };
    if (/^enchanted creature doesn't untap during its controller's untap step$/.test(line)) return { kind: 'static', text: line, restrict: { who: 'attached', noUntap: true }, status: 'assist' };
    if ((m = /^(other )?((?:[a-z]+ )*?)creatures you control get ([+-]\d+)\/([+-]\d+)(?: and have (.+))?$/.exec(line))) {
      const kws = m[5] ? kwSplit(m[5]) : [];
      const sub = m[2].trim();
      const colorWords = sub.split(' ').filter(w => COLORS[w]);
      if (sub && !colorWords.length && sub.split(' ').length > 1) return null;
      return { kind: 'static', text: line, buff: { who: 'mine', other: !!m[1], subtype: sub && !colorWords.length ? sub : null, color: colorWords.length ? COLORS[colorWords[0]] : null, p: +m[3], t: +m[4], kws }, status: m[5] && !kws.length ? 'assist' : 'auto' };
    }
    if ((m = /^(other )?creatures you control have (.+)$/.exec(line))) { const kws = kwSplit(m[2]); return kws.length ? { kind: 'static', text: line, buff: { who: 'mine', other: !!m[1], p: 0, t: 0, kws }, status: 'auto' } : null; }
    if ((m = /^creatures your opponents control get ([+-]\d+)\/([+-]\d+)$/.exec(line))) return { kind: 'static', text: line, buff: { who: 'theirs', p: +m[1], t: +m[2], kws: [] }, status: 'assist' };
    if (/^~ can't block$/.test(line)) return { kind: 'static', text: line, self: { cantBlock: true }, status: 'auto' };
    if (/^~ can't attack$|^~ can't attack or block$/.test(line)) return { kind: 'static', text: line, self: { cantAttack: true, cantBlock: /block/.test(line) }, status: 'auto' };
    if (/^~ can't be blocked$/.test(line)) return { kind: 'static', text: line, self: { unblockable: true }, status: 'auto' };
    if (/^~ can't be blocked except by two or more creatures$/.test(line)) return { kind: 'static', text: line, self: { menace: true }, status: 'auto' };
    if (/^~ attacks each (?:combat|turn) if able$/.test(line)) return { kind: 'static', text: line, status: 'assist', reminder: true };
    if (/^~ can block only creatures with flying$/.test(line)) return { kind: 'static', text: line, status: 'assist', reminder: true };
    if (/^(?:~|this spell) costs \{|^spells? .* cost \{|^as an additional cost to cast (?:this spell|~)|^~ can't be countered$|^this spell can't be countered$|^you may cast ~ |^flash$/.test(line)) {
      // cost changes and casting permissions: nothing for the table to enforce (mana is paid by tapping)
      if (/^as an additional cost to cast/.test(line)) {
        const add = /additional cost to cast (?:this spell|~), (.+)$/.exec(line);
        const ac = add ? add[1] : '';
        let cost = null, mm;
        if ((mm = new RegExp(`^sacrifice ${NUM} (.+?)$`).exec(ac))) cost = { sac: { n: num(mm[1]), kind: mm[2].replace(/s$/, '') } };
        else if ((mm = new RegExp(`^discard ${NUM} cards?$`).exec(ac))) cost = { discard: num(mm[1]) };
        else if ((mm = /^pay (\d+) life$/.exec(ac))) cost = { life: +mm[1] };
        return { kind: 'static', text: line, additionalCost: ac, cost, status: cost && typeof (cost.sac ? cost.sac.n : 1) === 'number' ? 'auto' : 'manual' };
      }
      return { kind: 'static', text: line, status: 'none' };
    }
    if ((m = /^enchant (.+)$/.exec(line))) return { kind: 'keyword', text: line, status: 'auto', keyword: { name: 'enchant', param: m[1], status: 'auto' } };
    return null;
  }

  // ── Modal spells ───────────────────────────────────────
  function parseModal(lines, i) {
    const head = lines[i];
    const m = /^choose (one|two|three|one or both|one or more|any number|up to (?:one|two|three))(?: that hasn't been chosen)?(?: at random)? ?—?$/.exec(head.replace(/\s*—\s*$/, ' —').replace(/ —$/, ''));
    if (!/^choose (one|two|three|one or both|one or more|any number|up to \w+)\b/.test(head)) return null;
    const modes = [];
    let j = i + 1;
    while (j < lines.length && /^[•▪●]\s*/.test(lines[j])) { modes.push(lines[j].replace(/^[•▪●]\s*/, '')); j++; }
    // modes may also sit on the same line after the dash ("choose one — • a • b")
    if (!modes.length && /•/.test(head)) head.split('•').slice(1).forEach(x => modes.push(x.trim()));
    if (!modes.length) return null;
    const pick = /choose (one|two|three)\b(?! or)/.exec(head);
    const count = pick ? num(pick[1]) : /one or both/.test(head) ? 2 : modes.length;
    const effects = modes.map(t => {
      const named = /^([^—]{1,40}) — (.+)$/.exec(t);
      return parseEffect(named ? named[2] : t, { label: t });
    });
    const status = effects.every(e => e.status === 'auto') ? 'auto' : effects.some(e => e.status !== 'manual') ? 'assist' : 'manual';
    return { node: { kind: 'modal', text: head, choose: count, upTo: !pick, effects, status, noRepeat: true }, next: j };
  }

  // ── The whole card ─────────────────────────────────────
  const cache = new Map();
  function analyze(card) {
    if (!card) return null;
    const name = card.name || '';
    const oracle = card.oracle != null ? card.oracle : (card.oracle_text || card.text || '');
    const typeLine = String(card.typeLine || card.type_line || '').toLowerCase();
    const key = name + '\u0001' + oracle + '\u0001' + typeLine;
    if (cache.has(key)) return cache.get(key);
    const lines = normalise(oracle, name);
    const out = { name, keywords: [], spell: null, triggers: [], activated: [], statics: [], nodes: [], typeLine };
    const isSpell = /\b(instant|sorcery)\b/.test(typeLine);
    const spellParts = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].replace(/\.$/, '');
      // ability words ("landfall — whenever ...", "heroic — whenever ...") just label a trigger
      const aw = /^([a-z' ]{3,30}) — (.+)$/.exec(line);
      const body = aw && !keywordLine(aw[1]) ? aw[2].replace(/\.$/, '') : line;
      const kws = keywordLine(body);
      if (kws) {
        kws.forEach(k => {
          out.keywords.push(k);
          if (k.name === 'prowess') out.triggers.push({ kind: 'trigger', text: 'prowess', event: ['cast'], filter: { not: 'creature' }, effect: { targets: [], ops: [{ op: 'pump', to: { self: true }, p: 1, t: 1, kws: [] }], unparsed: [], status: 'auto' }, status: 'auto', keyword: true });
          if (k.name === 'afterlife') out.triggers.push({ kind: 'trigger', text: 'afterlife', event: ['dies'], effect: { targets: [], ops: [{ op: 'tokens', amt: { n: num(k.param) || 1 }, def: { name: 'Spirit', typeLine: 'Token Creature — Spirit', power: 1, toughness: 1, colors: 'WB', oracle: 'Flying' } }], unparsed: [], status: 'auto' }, status: 'auto', keyword: true });
          out.nodes.push({ kind: 'keyword', text: k.name + (k.param ? ' ' + k.param : ''), status: k.status, keyword: k });
        });
        continue;
      }
      if (/^choose (one|two|three|one or both|one or more|any number|up to)/.test(body)) {
        const r = parseModal(lines, i);
        if (r) { (isSpell ? spellParts : out.nodes).push(r.node); if (!isSpell) out.statics.push(r.node); i = r.next - 1; if (isSpell) out.nodes.push(r.node); continue; }
      }
      if (/^(when|whenever|at) /.test(body)) {
        const t = parseTrigger(body);
        out.triggers.push(t); out.nodes.push(t);
        continue;
      }
      const a = /:/.test(body) && !/^".*"$/.test(body) ? parseActivated(body) : null;
      if (a) { out.activated.push(a); out.nodes.push(a); continue; }
      const st = parseStatic(body);
      if (st) { out.statics.push(st); out.nodes.push(st); continue; }
      if (isSpell) { spellParts.push(body); continue; }
      const n = { kind: 'static', text: body, status: 'manual' };
      out.statics.push(n); out.nodes.push(n);
    }
    if (isSpell) {
      const modal = spellParts.find(p => p && p.kind === 'modal');
      const textParts = spellParts.filter(p => typeof p === 'string');
      if (modal) {
        out.spell = { modal, targets: [], ops: [], unparsed: textParts, status: textParts.length ? (modal.status === 'manual' ? 'manual' : 'assist') : modal.status };
      } else if (textParts.length) {
        out.spell = parseEffect(textParts.join('. '));
        out.nodes.push({ kind: 'spell', text: textParts.join('. '), status: out.spell.status, effect: out.spell });
      }
    }
    // aura: "enchant creature" targets on cast
    const enchant = out.keywords.find(k => k.name === 'enchant');
    if (enchant) {
      const r = readTarget(enchant.param + ' ', 0) || readTarget(enchant.param, 0);
      out.enchant = r ? r.spec : { kinds: ['permanent'], ctrl: null, adj: [] };
    }
    const kwNames = out.keywords.map(k => k.name);
    out.has = (k) => kwNames.includes(k);
    const st = out.nodes.map(n => n.status);
    out.coverage = !out.nodes.length ? 'vanilla' : st.every(s => s === 'auto' || s === 'none') ? 'full' : st.some(s => s === 'auto' || s === 'none' || s === 'assist') ? 'partial' : 'manual';
    if (cache.size > 4000) cache.clear();
    cache.set(key, out);
    return out;
  }

  // keywords printed on the card's own keyword lines (not "creatures you control have flying")
  function keywordsOf(card) {
    const a = analyze(card);
    return a ? a.keywords.map(k => k.name) : [];
  }

  // Can this spec target this object? obj: { kind:'card'|'player', card, types, ctrl:'you'|'opp', zone, kws }
  function targetOk(spec, obj, ctxX) {
    if (!spec || !spec.kinds) return false;
    if (obj.kind === 'player') {
      if (spec.kinds.includes('player')) return !spec.ctrl || (spec.ctrl === 'opp' ? obj.ctrl === 'opp' : obj.ctrl === 'you');
      if (spec.kinds.includes('opponent')) return obj.ctrl === 'opp';
      return false;
    }
    const zone = obj.zone || 'battlefield';
    const t = obj.types || {};
    if (spec.kinds.includes('spell')) {
      if (zone !== 'stack') return false;
      if (spec.spellTypes && !spec.spellTypes.some(x => t['is' + x[0].toUpperCase() + x.slice(1)])) return false;
      if (spec.notSpellTypes && spec.notSpellTypes.some(x => t['is' + x[0].toUpperCase() + x.slice(1)])) return false;
    } else if (spec.kinds.includes('card') || spec.zone === 'graveyard') {
      if (zone !== (spec.zone || 'graveyard')) return false;
      if (spec.cardTypes && !spec.cardTypes.some(x => x === 'permanent' ? !(t.isInstant || t.isSorcery) : t['is' + x[0].toUpperCase() + x.slice(1)])) return false;
      if (!spec.cardTypes && !spec.kinds.includes('card') && !spec.kinds.some(k => t['is' + k[0].toUpperCase() + k.slice(1)])) return false;
    } else {
      if (zone !== 'battlefield') return false;
      const kindOk = spec.kinds.some(k => k === 'permanent' || (k === 'vehicle' ? /vehicle/.test(obj.typeLine || '') : t['is' + k[0].toUpperCase() + k.slice(1)]));
      if (!kindOk) return false;
      if (spec.subtype && !new RegExp(`\\b${spec.subtype}s?\\b`).test(String(obj.typeLine || '').toLowerCase())) return false;
    }
    if (spec.ctrl && obj.ctrl !== spec.ctrl) return false;
    const card = obj.card || {};
    for (const a of spec.adj || []) {
      if (spec.adjOr && (a === 'attacking' || a === 'blocking')) { if (!(obj.attacking || obj.blocking)) return false; continue; }
      if (a === 'attacking' && !obj.attacking) return false;
      if (a === 'blocking' && !obj.blocking) return false;
      if (a === 'tapped' && !card.tapped) return false;
      if (a === 'untapped' && card.tapped) return false;
      if (a === 'token' && !card.isToken) return false;
      if (a === 'nontoken' && card.isToken) return false;
      if (a === 'legendary' && !t.isLegendary) return false;
      if (a === 'nonlegendary' && t.isLegendary) return false;
      if (a === 'basic' && !t.isBasic) return false;
      if (a === 'nonbasic' && t.isBasic) return false;
      if (/^non(land|creature|artifact|enchantment)$/.test(a) && t['is' + a.slice(3)[0].toUpperCase() + a.slice(4)]) return false;
      const col = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
      if (col[a] && !String(obj.colors || '').includes(col[a])) return false;
      if (a.startsWith('non') && col[a.slice(3)] && String(obj.colors || '').includes(col[a.slice(3)])) return false;
      if (a === 'colorless' && obj.colors && obj.colors !== 'C') return false;
    }
    if (spec.combat && !(obj.attacking || obj.blocking)) return false;
    if (spec.attacking && !obj.attacking) return false;
    if (spec.blocking && !obj.blocking) return false;
    const pw = obj.power, tg = obj.toughness, mv = obj.mv;
    if (spec.powMax != null && !(pw != null && pw <= spec.powMax)) return false;
    if (spec.powMin != null && !(pw != null && pw >= spec.powMin)) return false;
    if (spec.touMax != null && !(tg != null && tg <= spec.touMax)) return false;
    if (spec.touMin != null && !(tg != null && tg >= spec.touMin)) return false;
    const mvMax = spec.mvMax === 'X' ? ctxX : spec.mvMax;
    if (mvMax != null && !(mv != null && mv <= mvMax)) return false;
    if (spec.mvMin != null && !(mv != null && mv >= spec.mvMin)) return false;
    const kws = obj.kws || [];
    if (spec.withKw && !kws.includes(spec.withKw)) return false;
    if (spec.withoutKw && kws.includes(spec.withoutKw)) return false;
    // hexproof / shroud stop spells and abilities from targeting (CR 702.11, 702.18)
    if (zone === 'battlefield' && (kws.includes('shroud') || (kws.includes('hexproof') && obj.ctrl === 'opp'))) return false;
    return true;
  }

  function describeTarget(spec) {
    if (!spec) return 'a target';
    if (spec.any) return 'any target (creature, player, planeswalker or battle)';
    const words = [];
    if (spec.upTo) words.push('up to ' + spec.count);
    if (spec.other) words.push('another');
    words.push(...(spec.adj || []));
    if (spec.subtype) words.push(spec.subtype);
    words.push((spec.kinds || ['target']).join(' or '));
    if (spec.ctrl === 'you') words.push('you control');
    if (spec.ctrl === 'opp') words.push('an opponent controls');
    if (spec.zone === 'graveyard') words.push('in a graveyard');
    if (spec.powMax != null) words.push(`with power ${spec.powMax} or less`);
    if (spec.mvMax != null) words.push(`with mana value ${spec.mvMax} or less`);
    if (spec.withKw) words.push('with ' + spec.withKw);
    if (spec.withoutKw) words.push('without ' + spec.withoutKw);
    return words.join(' ');
  }

  return { analyze, keywordsOf, targetOk, describeTarget, parseEffect, normalise, keywordLine, readTokens, KEYWORDS };
});
