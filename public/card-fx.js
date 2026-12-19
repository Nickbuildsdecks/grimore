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
  const NUMS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, x: 'X' };
  const NUM = '(a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|x|\\d+)';
  const num = (w) => { if (w == null) return 1; if (/^\d+$/.test(w)) return parseInt(w, 10); return NUMS[w] != null ? NUMS[w] : null; };
  const COLORS = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G', colorless: 'C' };

  // ── Keywords ─────────────────────────────────────────────
  // status: what the table does with the keyword. Parameterised keywords match by prefix.
  const KEYWORDS = {
    flying: 'auto', reach: 'auto', deathtouch: 'auto', 'double strike': 'auto', 'first strike': 'auto',
    lifelink: 'auto', trample: 'auto', haste: 'auto', vigilance: 'auto', defender: 'auto',
    indestructible: 'auto', hexproof: 'auto', shroud: 'auto', flash: 'auto', prowess: 'auto',
    menace: 'auto', infect: 'auto', changeling: 'auto', enchant: 'auto', equip: 'auto', cycling: 'auto',
    ward: 'auto', flashback: 'auto', harmonize: 'auto', undying: 'auto', persist: 'auto', toxic: 'auto', wither: 'auto',
    convoke: 'auto', delve: 'auto', improvise: 'auto', affinity: 'none', 'split second': 'none',
    devoid: 'none', 'can\'t be countered': 'none',
    hideaway: 'manual', protection: 'assist', kicker: 'assist', multikicker: 'assist', exalted: 'auto', landfall: 'auto',
    cascade: 'manual', storm: 'auto', annihilator: 'auto', firebending: 'auto', mayhem: 'auto', crew: 'assist', ninjutsu: 'auto', 'commander ninjutsu': 'auto',
    madness: 'auto', evoke: 'assist', escape: 'manual', bestow: 'manual', dash: 'assist', unearth: 'assist',
    embalm: 'manual', eternalize: 'manual', mutate: 'manual', morph: 'auto', megamorph: 'auto',
    disguise: 'auto', cloak: 'manual', suspend: 'auto', 'living weapon': 'auto', reconfigure: 'auto',
    fear: 'auto', intimidate: 'auto', shadow: 'auto', horsemanship: 'auto', skulk: 'auto',
    flanking: 'manual', bushido: 'auto', rampage: 'manual', afflict: 'manual', 'battle cry': 'assist',
    mentor: 'manual', riot: 'auto', evolve: 'auto', exploit: 'manual', fabricate: 'manual',
    afterlife: 'auto', training: 'assist', decayed: 'assist', backup: 'manual', bargain: 'manual',
    craft: 'manual', offspring: 'manual', saddle: 'manual', partner: 'none', companion: 'none',
    'umbra armor': 'auto', 'totem armor': 'auto', overload: 'manual', buyback: 'auto', retrace: 'auto',
    jumpstart: 'manual', aftermath: 'manual', entwine: 'manual', replicate: 'manual', splice: 'manual',
    spectacle: 'none', surge: 'none', prowl: 'none', emerge: 'assist', foretell: 'auto',
    plot: 'auto', warp: 'auto', disturb: 'manual', blitz: 'manual', casualty: 'manual', squad: 'manual', encore: 'manual',
    miracle: 'auto', 'more than meets the eye': 'manual', prototype: 'manual', 'for mirrodin!': 'auto', 'living metal': 'manual',
    myriad: 'manual', melee: 'manual', provoke: 'manual', rebound: 'manual', haunt: 'manual', soulbond: 'auto',
    extort: 'manual', dethrone: 'manual', renown: 'manual', outlast: 'assist', scavenge: 'manual',
    transmute: 'manual', forecast: 'manual', transfigure: 'manual', echo: 'assist', cumulative: 'manual',
    vanishing: 'manual', fading: 'manual', devour: 'manual', amplify: 'manual', modular: 'manual', graft: 'manual',
    sunburst: 'manual', bloodthirst: 'manual', dredge: 'auto', 'hidden agenda': 'manual', banding: 'manual',
    phasing: 'manual', islandwalk: 'auto', swampwalk: 'auto', forestwalk: 'auto', mountainwalk: 'auto',
    plainswalk: 'auto', 'nonbasic landwalk': 'auto', landwalk: 'assist', daybound: 'auto', nightbound: 'auto', ravenous: 'manual',
    compleated: 'none', 'read ahead': 'manual', enlist: 'manual', specialize: 'manual', discover: 'manual',
    gift: 'manual', impending: 'manual', 'job select': 'auto', freerunning: 'manual', ascend: 'manual',
    mobilize: 'manual', soulshift: 'manual',
  };
  const KW_NAMES = Object.keys(KEYWORDS).sort((a, b) => b.length - a.length);
  function keywordOf(part) {
    const p = part.trim().replace(/\.$/, '');
    if (!p) return null;
    // landcycling (CR 702.29e): discard it to search for a land card of that type
    const lc = /^(basic )?(plains|island|swamp|mountain|forest|land)cycling (\{[^ ]+\})$/.exec(p);
    const es = /^escape—((?:\{[^}]+\})+), exile (\w+) other cards? from your graveyard$/.exec(p);
    if (es && num(es[2]) != null) return { name: 'escape', param: es[1], exileN: num(es[2]), status: 'auto' };
    // Deep Analysis: "flashback—{1}{u}, pay 3 life"
    const fbl = /^flashback—((?:\{[^}]+\})+), pay (\d+) life$/.exec(p);
    if (fbl) return { name: 'flashback', param: fbl[1], life: +fbl[2], status: 'auto' };
    if (lc) return { name: 'landcycling', param: lc[3], find: (lc[1] ? 'basic ' : '') + lc[2], status: 'auto' };
    // typecycling (CR 702.29e): "wizardcycling {2}" searches for a card of that subtype
    const tc = /^([a-z]+)cycling (\{[^ ]+\})$/.exec(p);
    if (tc && !/^(?:land|basic)$/.test(tc[1])) return { name: 'typecycling', param: tc[2], find: tc[1], status: 'auto' };
    for (const k of KW_NAMES) {
      if (p === k || p.startsWith(k + ' ') || p.startsWith(k + '—') || p.startsWith(k + ' —')) {
        // "enchant creature", "ward {2}", "protection from red", "equip {1}", "toxic 2"
        const rest = p.slice(k.length).trim();
        if (rest.length > 48) return null;
        if (k === 'flash' && rest) return null; // "flashback" is its own entry
        if (k === 'protection') { const pr = protTokens(rest); return { name: k, param: rest, prot: pr, status: pr && !pr.includes('choice') ? 'auto' : 'assist' }; }
        return { name: k, param: rest.replace(/^—\s*/, ''), status: KEYWORDS[k] };
      }
    }
    return null;
  }
  function keywordLine(line) {
    // Silver-Fur Master: "ninjutsu abilities you activate cost {1} less to activate" is a static ability, not the keyword
    if (/^ninjutsu abilities you activate cost/.test(line)) return null;
    // A line made only of keywords ("flying, haste", "ward {2}", "protection from black and from red")
    if (/^(?:escape|flashback)—.*, /.test(line)) { const w = keywordOf(line); return w ? [w] : null; }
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
      if (lead && lead !== name && lead.split(' ').length <= 2 && lead.length >= 3) names.push(lead);
      names.sort((a, b) => b.length - a.length).forEach(n => { t = t.replace(new RegExp(`(^|[^\\w])${escRe(n)}(?![\\w])`, 'g'), '$1~'); });
    }
    t = t.toLowerCase().replace(/\bnon-human\b/g, 'nonhuman');
    // Stuffy Doll, Darksteel Monolith of old: "~ is indestructible" on its own line is the keyword (CR 702.12)
    t = t.replace(/^~ is (indestructible|hexproof|shroud)\.?$/gm, '$1');
    // Wan Shi Tong: "put x +1/+1 counters on him" means the card itself
    t = t.replace(/^(when ~ enters[^.]*?, put (?:a|an|one|two|three|x) [^.]*?counters? on )(?:him|her)\b/gm, '$1~');
    t = t.replace(/\b(discards?) a noncreature, nonland card\b/g, '$1 a noncreature nonland card');
    t = t.replace(/\bsacrifice a (food|treasure|clue|blood|map) token\b/g, 'sacrifice a $1');   // The Cabbage Merchant: a Food token is a Food   // Waste Not: keep the trigger's condition whole
    t = t.replace(/\bsacrifice (~|this enchantment|this artifact|this creature), (search your library)\b/g, 'sacrifice $1. $2');
    t = t.replace(/ and (after this phase, there is an additional combat phase)\b/g, ', then $1');
    // Grenzo, Gonti: mana of any color may pay for the exiled card; this table doesn't restrict mana colors, so the permission changes nothing here
    t = t.replace(/(you may cast that card),? and you may spend mana as though it were mana of any (?:color|type) to cast that spell(?=\.|$)/g, '$1');
    t = t.replace(/(^|\. )for each ([^,.]+? destroyed this way), (?:you )?(create [^.]+? tokens?)(?=\.|$)/g, '$1$3 for each $2');   // Blood Money
    t = t.replace(/\b(sacrifices? an? [a-z]+ with the greatest (?:power|mana value) among [a-z ]+?) that player controls\b/g, '$1 they control');
    // Persistent Constrictor: "they lose 1 life and you put a -1/-1 counter on up to one target creature they control" is two steps
    t = t.replace(/\bthey lose (\d+) life and you put (an? [+-]1\/[+-]1 counter on up to one target creature) they control\b/g, 'that player loses $1 life. put $2 that player controls');   // Crackling Doom   // Hellkite Charger: both steps happen only if you paid   // Defense of the Heart: two steps, no "if you do"
    t = t.replace(/\bthis (creature|spell|artifact|enchantment|land|permanent|equipment|aura|vehicle|planeswalker|card|battle|saga|class|siege|token|case|room|attraction|contraption|spacecraft|planet|emblem)\b/g, '~');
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
      // Nissa, Who Shakes the World: 'you get an emblem with "...." search your library ...' (the quote ends the sentence)
      else if (ch === '"' && !q && text[i - 1] === '.' && text[i + 1] === ' ' && !/^ (?:and|or|as|until|for|where|if(?! x is)|unless|with|instead|to|in|on|this|that|except|it|they|its)\b/.test(text.slice(i + 1, i + 12))) { out.push(buf.trim()); buf = ''; }
    }
    if (buf.trim()) out.push(buf.trim().replace(/\.$/, ''));
    return out.filter(Boolean);
  }

  // ── Targets ──────────────────────────────────────────────
  const ADJ = new Set(['attacking', 'blocking', 'tapped', 'untapped', 'nonland', 'noncreature', 'nonartifact', 'nonenchantment',
    'nonlegendary', 'nonhistoric', 'nontoken', 'legendary', 'basic', 'nonbasic', 'white', 'blue', 'black', 'red', 'green', 'colorless',
    'multicolored', 'monocolored', 'nonwhite', 'nonblue', 'nonblack', 'nonred', 'nongreen', 'snow', 'token', 'nonhuman', 'face-down']);
  // longest first; value = kinds the target may be
  const NOUNS = [
    // Witch's Clinic: "target commander" is a commander on the battlefield (CR 903.3)
    ['commander creature', ['creature'], null, { commander: true }], ['commander', ['permanent'], null, { commander: true }],
    // Return the Favor, Lithoform Engine: an instant or sorcery spell, or any ability on the stack (CR 113.1a)
    ['instant spell, sorcery spell, activated ability, or triggered ability', ['spell', 'ability'], null, { spellTypes: ['instant', 'sorcery'] }],
    ['instant or sorcery spell, activated ability, or triggered ability', ['spell', 'ability'], null, { spellTypes: ['instant', 'sorcery'] }],
    // both types at once: "target artifact creature", "target enchantment creature" (CR 205.2a)
    ['artifact creature', ['creature'], null, { alsoType: 'artifact' }],
    ['enchantment creature', ['creature'], null, { alsoType: 'enchantment' }],
    ['artifact land', ['land'], null, { alsoType: 'artifact' }],
    ['creature or planeswalker card', ['card'], null, { cardTypes: ['creature', 'planeswalker'] }],
    ['artifact or enchantment card', ['card'], null, { cardTypes: ['artifact', 'enchantment'] }],
    ['creature or land card', ['card'], null, { cardTypes: ['creature', 'land'] }],
    ['enchantment card', ['card'], null, { cardTypes: ['enchantment'] }],
    ['planeswalker card', ['card'], null, { cardTypes: ['planeswalker'] }],
    ['instant card', ['card'], null, { cardTypes: ['instant'] }],
    ['sorcery card', ['card'], null, { cardTypes: ['sorcery'] }],
    ['artifact or creature card', ['card'], null, { cardTypes: ['artifact', 'creature'] }],
    // Strix Serenade, Essence Scatter-style lists: a spell of any of these types (CR 115.1)
    ['artifact, creature, enchantment, or planeswalker spell', ['spell'], null, { spellTypes: ['artifact', 'creature', 'enchantment', 'planeswalker'] }],
    ['artifact, creature, or planeswalker spell', ['spell'], null, { spellTypes: ['artifact', 'creature', 'planeswalker'] }],
    ['artifact, creature, or enchantment spell', ['spell'], null, { spellTypes: ['artifact', 'creature', 'enchantment'] }],
    ['creature or planeswalker spell', ['spell'], null, { spellTypes: ['creature', 'planeswalker'] }],
    ['artifact or creature spell', ['spell'], null, { spellTypes: ['artifact', 'creature'] }],
    ['creature or sorcery spell', ['spell'], null, { spellTypes: ['creature', 'sorcery'] }],
    ['instant, sorcery, or planeswalker spell', ['spell'], null, { spellTypes: ['instant', 'sorcery', 'planeswalker'] }],
    ['artifact, creature, enchantment, or planeswalker', ['artifact', 'creature', 'enchantment', 'planeswalker']],
    ['artifact, enchantment, or nonbasic land', ['artifact', 'enchantment', 'land'], null, { landAdj: 'nonbasic' }],
    ['enchantment, instant, or sorcery spell', ['spell'], null, { spellTypes: ['enchantment', 'instant', 'sorcery'] }],
    // Get Lost: "target creature, enchantment, or planeswalker"
    ['creature, enchantment, or planeswalker', ['creature', 'enchantment', 'planeswalker']],
    ['creature, artifact, or planeswalker', ['creature', 'artifact', 'planeswalker']],
    ['artifact, creature, or land', ['artifact', 'creature', 'land']],
    ['artifact, enchantment, or land', ['artifact', 'enchantment', 'land']],
    ['artifacts, creatures, and/or land', ['artifact', 'creature', 'land']],
    ['artifacts and/or creature', ['artifact', 'creature']],
    ['creature, player, or planeswalker', ['creature', 'player', 'planeswalker']],
    ['artifact, enchantment, or planeswalker', ['artifact', 'enchantment', 'planeswalker']],
    ['artifact, creature, or enchantment', ['artifact', 'creature', 'enchantment']],
    ['creature or planeswalker an opponent controls', ['creature', 'planeswalker'], 'opp'],
    ['creatures and/or planeswalker', ['creature', 'planeswalker']], ['creatures and/or player', ['creature', 'player']],
    ['artifact, creature, or planeswalker', ['artifact', 'creature', 'planeswalker']],
    // Arbor Elf: "untap target forest" (a basic land type is a land subtype, CR 205.3i)
    ['plains', ['land'], null, { subtype: 'plains' }], ['island', ['land'], null, { subtype: 'island' }], ['swamp', ['land'], null, { subtype: 'swamp' }],
    ['mountain', ['land'], null, { subtype: 'mountain' }], ['forest', ['land'], null, { subtype: 'forest' }],
    ['instant or sorcery spell', ['spell'], null, { spellTypes: ['instant', 'sorcery'] }],
    // Lithoform Engine: "copy target permanent spell you control" (CR 110.1, 707.10f)
    ['permanent spell', ['spell'], null, { spellTypes: ['creature', 'artifact', 'enchantment', 'planeswalker', 'battle'] }],
    ['instant or sorcery card', ['card'], null, { cardTypes: ['instant', 'sorcery'] }],
    ['instant spell', ['spell'], null, { spellTypes: ['instant'] }], ['sorcery spell', ['spell'], null, { spellTypes: ['sorcery'] }],
    ['artifact spell', ['spell'], null, { spellTypes: ['artifact'] }], ['enchantment spell', ['spell'], null, { spellTypes: ['enchantment'] }],
    ['artifacts and/or enchantments', ['artifact', 'enchantment']],
    ['activated or triggered ability', ['ability']],
    ['activated ability', ['ability'], null, { abilityKind: 'activated' }], ['triggered ability', ['ability'], null, { abilityKind: 'trigger' }],
    // Sink into Stupor, Into the Roil-style: "target spell or nonland permanent" (a spell on the stack, or a nonland permanent)
    ['spell or nonland permanent', ['spell', 'permanent'], null, { orPermNonland: true }],
    ['spell or ability', ['spell', 'ability']], ['spell, activated ability, or triggered ability', ['spell', 'ability']],
    ['noncreature spell', ['spell'], null, { notSpellTypes: ['creature'] }],
    ['creature spell', ['spell'], null, { spellTypes: ['creature'] }],
    ['artifact or enchantment spell', ['spell'], null, { spellTypes: ['artifact', 'enchantment'] }],
    ['creature or planeswalker', ['creature', 'planeswalker']],
    ['creature or player', ['creature', 'player']],
    // Ardenn, Intrepid Archaeologist: "target permanent or player"
    ['permanent or player', ['permanent', 'player']],
    ['player or planeswalker', ['player', 'planeswalker']],
    ['opponent or planeswalker', ['opponent', 'planeswalker']],
    ['artifact or enchantment', ['artifact', 'enchantment']],
    ['artifact or creature', ['artifact', 'creature']],
    ['creature or artifact', ['creature', 'artifact']],
    // Venser, Shaper Savant: "target spell or permanent"
    ['spell or permanent', ['spell', 'permanent']],
    ['creature or enchantment', ['creature', 'enchantment']],
    ['creature or vehicle', ['creature', 'vehicle']],
    ['creature or land', ['creature', 'land']],
    ['artifact, creature, enchantment, or land', ['artifact', 'creature', 'enchantment', 'land']],
    ['opponent, creature an opponent controls, or planeswalker an opponent controls', ['player', 'creature', 'planeswalker'], 'opp'],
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
    // Siren Stormtamer, Spellskite-style: "spell or ability that targets you or a creature you control"
    [/^ that targets (you or a creature you control|you or another creature you control|a creature you control|a permanent you control|you)(?= |$)/, (s, m) => { s.targetsYour = /^you or/.test(m[1]) ? 'youOrCreature' : m[1] === 'you' ? 'you' : m[1] === 'a permanent you control' ? 'permanent' : 'creature'; }],
    // Ugin, the Ineffable: "permanent that's one or more colors"
    [/^ that's one or more colors(?= |$)/, (s) => { s.adj.push('colored'); }],
    [/^ tokens?(?= |$)/, (s) => { if (!s.adj.includes('token')) s.adj.push('token'); }],
    [/^ you control/, (s) => { s.ctrl = 'you'; }],
    [/^ you don't control/, (s) => { s.ctrl = 'opp'; }],
    [/^ (?:an opponent|your opponents|that player|target opponent|target player|defending player) controls?/, (s) => { s.ctrl = 'opp'; }],
    [/^ you own/, (s) => { s.ctrl = 'you'; }],
    [/^ an opponent owns/, (s) => { s.ctrl = 'opp'; }],
    [/^ with lesser power/, (s) => { s.powLtSrc = true; }],
    // Heartless Act: "target creature with no counters on it"
    [/^ with no counters on it/, (s) => { s.noCounters = true; }],
    // Wrathful Red Dragon: "any target that isn't a dragon" (players have no creature types)
    [/^ that isn't an? ([a-z]+)\b/, (s, m) => { s.notSubtype = m[1]; }],
    [/^ with (?:a|one or more) counters? on it/, (s) => { s.withCounter = '*'; }],
    // Cut Down: "target creature with total power and toughness 5 or less"
    [/^ with total power and toughness (\d+) or less/, (s, m) => { s.ptSumMax = +m[1]; }],
    // Warping Wail: "target creature with power or toughness 1 or less"
    [/^ with power or toughness (\d+) or less/, (s, m) => { s.ptEitherMax = +m[1]; }],
    [/^ with power (\d+) or less/, (s, m) => { s.powMax = +m[1]; }],
    [/^ with power (\d+) or greater/, (s, m) => { s.powMin = +m[1]; }],
    [/^ with toughness (\d+) or less/, (s, m) => { s.touMax = +m[1]; }],
    // Scourge of Fleets: "with toughness x or less, where x is the number of islands you control"
    [/^ with toughness x or less/, (s) => { s.touMax = 'X'; }],
    [/^ with power x or less/, (s) => { s.powMax = 'X'; }],
    [/^ with toughness (\d+) or greater/, (s, m) => { s.touMin = +m[1]; }],
    // Drown in the Loch: "with mana value less than or equal to the number of cards in its controller's graveyard"
    [/^ with mana value less than or equal to the number of cards in its controller's graveyard/, (s) => { s.mvLeCtrlGy = true; }],
    // Alesha: "target creature card with mana value less than or equal to ~'s power"
    [/^ with mana value less than or equal to ~'s power/, (s) => { s.mvLeSrcPow = true; }],
    [/^ with mana value (\d+) or less/, (s, m) => { s.mvMax = +m[1]; }],
    [/^ with mana value (\d+) or greater/, (s, m) => { s.mvMin = +m[1]; }],
    [/^ with mana value x or less/, (s) => { s.mvMax = 'X'; }],
    [/^ that has an activated ability with \{t\} in its cost/, (s) => { s.tapAb = true; }],
    // The Mycosynth Gardens: "target nontoken artifact you control with mana value X"
    [/^ with mana value x(?! or)/, (s) => { s.mvMin = 'X'; s.mvMax = 'X'; }],
    [/^ with lesser mana value( than (that|the) (artifact|creature|card|permanent|land|enchantment))?/, (s) => { s.mvLessEv = true; }],
    // Mental Misstep: "target spell with mana value 1"
    [/^ with mana value (\d+)(?! or)/, (s, m) => { s.mvMin = +m[1]; s.mvMax = +m[1]; }],
    [/^ with flying/, (s) => { s.withKw = 'flying'; }],
    [/^ without flying/, (s) => { s.withoutKw = 'flying'; }],
    [/^ with defender/, (s) => { s.withKw = 'defender'; }],
    // Bojuka Bog style hate: "up to two target cards from a single graveyard" (all from one graveyard)
    // The Darkness Crystal: "target creature card exiled with ~": only a card this permanent exiled (CR 607.2a)
    [/^ exiled with ~/, (s) => { s.zone = 'exile'; s.exiledWith = true; }],
    [/^ from a single graveyard/, (s) => { s.zone = 'graveyard'; s.sameGy = true; }],
    [/^ from graveyards/, (s) => { s.zone = 'graveyard'; }],   // Kozilek's Command: "up to two target cards from graveyards"
    [/^ (?:in|from) (?:a|your|an opponent's|target player's|their) graveyard/, (s, m) => { s.zone = 'graveyard'; if (/your/.test(m[0])) s.ctrl = 'you'; if (/opponent/.test(m[0])) s.ctrl = 'opp'; }],
    [/^ (?:that's|that is) attacking or blocking/, (s) => { s.combat = true; }],
    [/^ (?:that's|that is) attacking/, (s) => { s.attacking = true; }],
    [/^ (?:that's|that is) blocking/, (s) => { s.blocking = true; }],
    // Tinder Wall: "target creature it's blocking" (the attacker this creature blocks)
    [/^ (?:it's|~ is) blocking/, (s) => { s.blockedBySrc = true; }],
    [/^ that was dealt damage this turn/, (s) => { s.note = 'dealt damage this turn'; }],
  ];
  function readTarget(text, at) {
    // text[at] is just past "target "
    const spec = { kinds: null, ctrl: null, adj: [] };
    let i = at;
    for (;;) {
      const m = /^(\w[\w-]*)(?: or (attacking|blocking))?,? /.exec(text.slice(i));   // "target nonland, nonartifact permanent"
      if (m && /^non-[a-z]+$/.test(m[1]) && !m[2]) { spec.notSubtype = m[1].slice(4); i += m[0].length; continue; }   // "non-angel creature"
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
    // "target token you control": the adjective is the whole noun
    if (!noun && spec.adj[spec.adj.length - 1] === 'token' && /^(?:you|an opponent|that|$)/.test(rest)) { noun = { kinds: ['permanent'], len: 0 }; i -= 1; rest = text.slice(i); }
    // "target dragon creature card [or ugin planeswalker card]": a subtype of a card type, in a graveyard or a library
    if (!noun) {
      const T = '(creature|planeswalker|artifact|enchantment|land|instant|sorcery)';
      const sc = new RegExp(`^([a-z]+) ${T} cards?\\b(?: or ([a-z]+) ${T} cards?\\b)?`).exec(rest);
      if (sc && !ADJ.has(sc[1]) && !NOUNS.some(n => n[0] === sc[1]) && (!sc[3] || (!ADJ.has(sc[3]) && !NOUNS.some(n => n[0] === sc[3])))) {
        spec.subtype = sc[3] ? sc[1] + '|' + sc[3] : sc[1]; spec.cardTypes = sc[3] && sc[4] !== sc[2] ? [sc[2], sc[4]] : [sc[2]];
        noun = { kinds: ['card'], len: sc[0].length };
      }
      // Bruna, the Fading Light: "target angel or human creature card": either subtype, one card type
      const so = !noun && new RegExp(`^([a-z]+) or ([a-z]+) ${T} cards?\\b`).exec(rest);
      if (so && [so[1], so[2]].every(w => !ADJ.has(w) && !NOUNS.some(n => n[0] === w))) { spec.subtype = so[1] + '|' + so[2]; spec.cardTypes = [so[3]]; noun = { kinds: ['card'], len: so[0].length }; }
    }
    // Mantle of the Ancients: "target aura and/or equipment cards" are cards with either subtype
    if (!noun) {
      const ae = /^(aura|equipment|vehicle|saga) (?:and\/or|or) (aura|equipment|vehicle|saga) cards?\b/.exec(rest);
      if (ae) { spec.subtype = ae[1] + '|' + ae[2]; noun = { kinds: ['card'], len: ae[0].length }; }
    }
    if (!noun) {
      const sub = /^([a-z]+) (creature|permanent)s?\b/.exec(rest);
      if (sub && !ADJ.has(sub[1])) { spec.subtype = sub[1]; noun = { kinds: [sub[2]], len: sub[0].length }; }
      // soulshift: "target spirit card with mana value 4 or less from your graveyard"
      const sc = !noun && /^([a-z]+) cards?\b/.exec(rest);
      if (sc && !ADJ.has(sc[1]) && !NOUNS.some(n => n[0] === sc[1]) && !/^(?:that|the|a|an|this|each|other|another|any)$/.test(sc[1])) { spec.subtype = sc[1]; noun = { kinds: ['card'], len: sc[0].length }; }
    }
    // Swarmyard: "target insect, rat, spider, or squirrel" names creature types only
    if (!noun) {
      const sub = /^([a-z]+)((?:, [a-z]+)*),? or ([a-z]+)\b/.exec(rest);
      const words = sub ? [sub[1]].concat(sub[2].split(', ').filter(Boolean), [sub[3]]) : [];
      if (words.length >= 2 && words.every(w => !ADJ.has(w) && !NOUNS.some(n => n[0] === w || n[0] === w.replace(/s$/, '')) && !/^(?:you|target|player|opponent|card|spell|ability)$/.test(w))) { spec.subtype = words.join('|'); noun = { kinds: ['permanent'], len: sub[0].length }; }
    }
    // Tyrite Sanctum: "target god", "destroy target dragon": a bare subtype names permanents of that subtype (CR 205.3)
    if (!noun) {
      const sb = /^([a-z]+)(?=$|[ ,.;:]|'s\b)/.exec(rest);
      if (sb && !ADJ.has(sb[1]) && !NOUNS.some(n => n[0] === sb[1] || n[0] === sb[1].replace(/s$/, '')) && !/^(?:you|your|target|player|players|opponent|card|cards|spell|spells|ability|abilities|that|the|a|an|this|each|other|another|any|of|with|from|and|or|to|on|in|it|them|x|mode|modes|copy|copies|word|number|amount|type|color|name)$/.test(sb[1]) && !/s$/.test(sb[1])) { spec.subtype = sb[1]; noun = { kinds: ['permanent'], len: sb[0].length }; }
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
    // "divided as you choose among one or two targets": "targets" there means any target
    s = s.replace(/ among (one or two|one, two, or three|any number of) targets\b/g, ' among $1 any target');
    // Haywire Mite: "target noncreature artifact or noncreature enchantment" is one adjective over both nouns
    s = s.replace(/\btarget (non[a-z]+) ([a-z]+) or \1 ([a-z]+)\b/g, 'target $1 $2 or $3');
    // Skyclave Apparition: "target nonland, nontoken permanent" is two adjectives on one noun
    s = s.replace(/\btarget (non[a-z]+), (non[a-z]+) /g, 'target $1 $2 ');
    // Nesting Grounds: "onto a second target permanent" is another, different target
    s = s.replace(/\ba second target\b/g, 'another target');
    // Drakuseth: "each of up to two other targets" are other any-targets
    s = s.replace(/\b(up to (?:one|two|three)) other targets\b/g, '$1 other any target');
    s = s.replace(/\bany other target\b/g, 'other any target');   // Pain for All
    // Crackle with Power: "each of up to x targets" are any-targets too
    s = s.replace(/\b(each of up to (?:one|two|three|four|five|x)) targets\b/g, '$1 any target');
    // earthbend N (CR 701.66): its target is a land you control
    s = s.replace(/\bearthbend (\d+|x)\b(?! onto)/g, 'earthbend $1 onto target land you control');
    let out = '';
    let i = 0;
    const re = /\b(?:(up to (one|two|three|four|five|x|\d+)|any number of|one or two|one, two, or three|one or more|(one|two|three|four|five|x|\d+)) )?(another |other )?(?<!\bsingle )(target|any target)\b(?! of\b)/g;
    let m;
    while ((m = re.exec(s))) {
      let spec, end;
      if (m[5] === 'any target') {
        spec = { kinds: ['creature', 'player', 'planeswalker', 'battle'], ctrl: null, adj: [], any: true };
        end = m.index + m[0].length;
        // Wrathful Red Dragon: "any target that isn't a dragon"
        { const nt = /^ that isn't an? ([a-z]+)\b/.exec(s.slice(end)); if (nt) { spec.notSubtype = nt[1]; end += nt[0].length; } }
      } else {
        const r = readTarget(s, m.index + m[0].length + 1);
        if (!r) { spec = { kinds: null, unknown: true, ctrl: null, adj: [] }; end = m.index + m[0].length; }
        else { spec = r.spec; end = r.end; }
      }
      if (m[2]) { spec.count = num(m[2]); spec.upTo = true; }
      else if (m[1] === 'any number of') { spec.count = 'any'; spec.upTo = true; }
      else if (m[1] === 'one or two') { spec.count = 2; spec.min = 1; }
      else if (m[1] === 'one, two, or three') { spec.count = 3; spec.min = 1; }
      else if (m[3]) spec.count = num(m[3]);
      if (m[4]) spec.other = true;
      if (/\beach of $/.test(s.slice(Math.max(0, m.index - 8), m.index))) spec.each = true;
      // Secret Tunnel: "two target creatures you control that share a creature type" (CR 205.3, checked as the targets are chosen)
      { const sh = /^ that share a creature type\b/.exec(s.slice(end)); if (sh && spec.count) { spec.shareType = true; end += sh[0].length; } }
      // Run Away Together: "two target creatures controlled by different players" (checked as the targets are chosen, like one per opponent)
      { const dp = /^ controlled by different players\b/.exec(s.slice(end)); if (dp && spec.count) { spec.diffCtrl = true; end += dp[0].length; } }
      // Rosie Cotton: "target creature you control other than ~" is another target
      { const ot = /^ other than ~(?![a-z'])/.exec(s.slice(end)); if (ot) { spec.other = true; end += ot[0].length; } }
      out += s.slice(i, m.index) + '@t' + specs.length;
      specs.push(spec);
      i = end;
      re.lastIndex = end;
    }
    return out + s.slice(i);
  }

  // ── Groups ("each creature you control", "each opponent") ──
  const GROUP_NOT_SUB = new Set(['each', 'all', 'other', 'tapped', 'untapped', 'attacking', 'blocking', 'white', 'blue', 'black', 'red', 'green', 'colorless', 'multicolored', 'legendary', 'token', 'the', 'target', 'those', 'these', 'enchanted', 'equipped', 'your', 'that', 'a', 'an', 'another', 'artifact', 'enchantment', 'land', 'creature', 'and', 'or', 'of', 'up', 'to', 'one', 'two', 'three']);
  const TYPE_PLURALS = /^(?:lands|artifacts|creatures|enchantments|planeswalkers|permanents|tokens|cards|spells|battles|equipment|auras|opponents|players|counters|colors|vehicles|sagas|plains|islands|swamps|mountains|forests|instants|sorceries|abilities|others|those|these|this)$/;
  function singular(w) { if (w === 'zombies' || w === 'faeries' || w === 'pixies') return w.slice(0, -1); if (/ves$/.test(w)) return w.replace(/ves$/, 'f'); if (/ies$/.test(w)) return w.replace(/ies$/, 'y'); if (/(?:ss|us)$/.test(w)) return w; return w.replace(/s$/, ''); }
  function readGroup(g) {
    g = g.trim();
    // Sage's Reverie: "aura you control that's attached to a creature"
    if (/^(?:each )?auras? you control (?:that's|that are|that is) attached to (?:a creature|creatures)$/.test(g)) return { each: 'aura', adj: [], ctrl: 'you', attachedCreature: true };
    // For the Common Good: "tokens you control" (any token permanent, CR 111.1)
    { const tm = /^((?:each|all) )?(other )?(creature |artifact )?tokens? (you control|your opponents control|an opponent controls)$/.exec(g); if (tm) { const grp = { each: tm[3] ? tm[3].trim() : 'permanent', adj: ['token'], ctrl: tm[4] === 'you control' ? 'you' : 'opp' }; if (tm[2]) grp.other = true; return grp; } }
    // Massacre Girl: "each creature other than ~" is "each other creature"
    g = g.replace(/^(each|all) (creatures?|permanents?|artifacts?|lands?)( you control| your opponents control)? other than ~$/, '$1 other $2$3');
    let mm, sub = null, wc = null;
    if ((mm = / with (?:an? )?([+-]1\/[+-]1|\w+) counters? on (?:it|them)$/.exec(g))) { wc = mm[1]; g = g.slice(0, mm.index); }
    // Mutational Advantage: "permanents you control with counters on them" (any kind of counter)
    else if ((mm = / with (?:a |one or more )?counters? on (?:it|them)$/.exec(g))) { wc = '*'; g = g.slice(0, mm.index); }
    let woc = null;
    if ((mm = / without (?:an? )?([+-]1\/[+-]1|\w+) counters? on (?:it|them)$/.exec(g))) { woc = mm[1]; g = g.slice(0, mm.index); }
    let et = false;
    // Winds of Rath: "all creatures that aren't enchanted"
    let ne = false;
    if ((mm = / that (?:aren't|are not) enchanted$/.exec(g))) { ne = true; g = g.slice(0, mm.index); }
    if ((mm = / that entered(?: the battlefield)?(?: under your control)? this turn$/.exec(g))) { et = true; g = g.slice(0, mm.index); }
    if ((mm = /^((?:each|all) )?(other )?([a-z]+) (creatures?(?: you control| you don't control| your opponents control| an opponent controls)?)$/.exec(g)) && !GROUP_NOT_SUB.has(mm[3]) && !/^non/.test(mm[3])) { sub = mm[3]; g = (mm[1] || '') + (mm[2] || '') + mm[4]; }
    // Crux of Fate: "all non-dragon creatures"
    let nsub = null;
    if (!sub && (mm = /^((?:each|all) )?(other )?non-([a-z]+) (creatures?(?: you control| you don't control| your opponents control| an opponent controls)?)$/.exec(g)) && !GROUP_NOT_SUB.has(mm[3])) { nsub = mm[3]; g = (mm[1] || '') + (mm[2] || '') + mm[4]; }
    // "Dragons you control", "other Elves you control": a creature type standing alone
    // "Birds, Frogs, Otters, and Rats you control" (Valley Floodcaller): several creature types
    if ((mm = /^((?:each|all) )?(other )?((?:[a-z]+, )*[a-z]+,? and [a-z]+) (you control|your opponents control)$/.exec(g))) {
      const subs = mm[3].split(/,? and |, /).map(x => x.trim());
      if (subs.length >= 2 && subs.every(x => /s$/.test(x) && !GROUP_NOT_SUB.has(x) && !/^non/.test(x) && !TYPE_PLURALS.test(x))) {
        const grp = { each: 'permanent', adj: [], ctrl: mm[4] === 'you control' ? 'you' : 'opp', subtype: subs.map(singular).join('|') };
        if (mm[2]) grp.other = true; if (wc) grp.withCounter = wc; if (woc) grp.withoutCounter = woc; if (et) grp.enteredTurn = true;
        return grp;
      }
    }
    // Lord of the Accursed: "all Zombies" (every player's, CR 205.3m)
    if (!sub && (mm = /^(?:each|all) (other )?([a-z]+s)$/.exec(g)) && !GROUP_NOT_SUB.has(mm[2]) && !/^non/.test(mm[2]) && !TYPE_PLURALS.test(mm[2]) && !/^(?:plains|islands|swamps|mountains|forests|players|opponents|cards|spells|tokens|permanents|creatures)$/.test(mm[2])) {
      const grp = { each: 'permanent', adj: [], subtype: singular(mm[2]) }; if (mm[1]) grp.other = true; if (wc) grp.withCounter = wc; if (woc) grp.withoutCounter = woc; if (et) grp.enteredTurn = true;
      return grp;
    }
    // Carpet of Flowers: "the number of islands target opponent controls"
    if (!sub && (mm = /^((?:each|all) )?([a-z]+) (@t\d+) controls$/.exec(g)) && (/^(?:plains|islands|swamps|mountains|forests)$/.test(mm[2]) || (/s$/.test(mm[2]) && !GROUP_NOT_SUB.has(mm[2]) && !/^non/.test(mm[2]) && !TYPE_PLURALS.test(mm[2])))) {
      return { each: 'permanent', adj: [], subtype: mm[2] === 'plains' ? 'plains' : singular(mm[2]), ofT: +mm[3].slice(2) };
    }
    // Consuming Corruption: "swamps you control" counts lands by basic land type (CR 305.6)
    if (!sub && (mm = /^((?:each|all) )?(other )?([a-z]+) (you control|your opponents control|an opponent controls)$/.exec(g)) && (/^(?:plains|islands|swamps|mountains|forests)$/.test(mm[3]) || (/s$/.test(mm[3]) && !GROUP_NOT_SUB.has(mm[3]) && !/^non/.test(mm[3]) && !TYPE_PLURALS.test(mm[3])))) {
      const grp = { each: 'permanent', adj: [], ctrl: mm[4] === 'you control' ? 'you' : 'opp', subtype: mm[3] === 'plains' ? 'plains' : singular(mm[3]) };
      if (mm[2]) grp.other = true; if (wc) grp.withCounter = wc; if (woc) grp.withoutCounter = woc; if (et) grp.enteredTurn = true;
      return grp;
    }
    // Insidious Roots: "each Plant you control" names one creature type in the singular
    if (!sub && (mm = /^each (other )?([a-z]+) (you control|your opponents control|an opponent controls)$/.exec(g)) && !/s$/.test(mm[2]) && !GROUP_NOT_SUB.has(mm[2]) && !/^non/.test(mm[2]) && !/^(?:creature|land|artifact|enchantment|planeswalker|permanent|token|battle|card|player|opponent|spell|nontoken|basic|snow)$/.test(mm[2])) {
      const grp = { each: 'permanent', adj: [], ctrl: mm[3] === 'you control' ? 'you' : 'opp', subtype: mm[2] };
      if (mm[1]) grp.other = true; if (wc) grp.withCounter = wc; if (woc) grp.withoutCounter = woc; if (et) grp.enteredTurn = true;
      return grp;
    }
    // Dwynen: "attacking elf you control", "attacking elves you control": a state and one creature type
    if (!sub && (mm = /^(?:each )?(other )?(attacking|blocking|tapped|untapped) ([a-z]+) (you control|your opponents control|an opponent controls)$/.exec(g)) && !GROUP_NOT_SUB.has(mm[3]) && !/^non/.test(mm[3]) && !TYPE_PLURALS.test(mm[3]) && !/^(?:creatures?|permanents?|lands?|artifacts?|enchantments?|planeswalkers?|tokens?)$/.test(mm[3])) {
      const grp = { each: 'creature', adj: [mm[2]], ctrl: mm[4] === 'you control' ? 'you' : 'opp', subtype: /s$/.test(mm[3]) ? singular(mm[3]) : mm[3] };
      if (mm[1]) grp.other = true; if (wc) grp.withCounter = wc; if (woc) grp.withoutCounter = woc;
      return grp;
    }
    const grp0 = readGroup0(g);
    if (grp0 && typeof grp0 === 'object' && grp0.adj) { if (ne) grp0.notEnchanted = true; if (sub) grp0.subtype = sub; if (nsub) grp0.notSubtype = nsub; if (wc) grp0.withCounter = wc; if (woc) grp0.withoutCounter = woc; if (et) grp0.enteredTurn = true; }
    else if ((sub || nsub || wc || woc || et || ne) && grp0) return null;
    return grp0;
  }
  function readGroup0(g) {
    g = g.trim().replace(/\b(non[a-z]+), (?=non[a-z]+ )/g, '$1 ');
    g = g.replace(/\b(creature|artifact|enchantment) (tokens?)\b/, (q, a, b) => 'token ' + a + (b === 'tokens' ? 's' : ''));   // Perplexing Test: "all creature tokens"   // "each nonland, nonartifact permanent"
    // Urza's Ruinous Blast: "all nonland permanents that aren't legendary"
    g = g.replace(/\b((?:non\w+ )?)(permanents?|creatures?|artifacts?|enchantments?) that (?:aren't|isn't|are not|is not) (legendary|tokens?)\b/, (q, a, b, c) => `${a}non${c.replace(/s$/, '')} ${b}`);
    g = g.replace(/\bnonland permanents? that(?:'s| are) not historic\b/, (q) => /permanents/.test(q) ? 'nonland nonhistoric permanents' : 'nonland nonhistoric permanent');   // Desynchronization
    if (/^(each|all) opponents?$|^each opponent$|^your opponents$/.test(g)) return { each: 'opponent' };
    if (/^(each|all) players?$/.test(g)) return { each: 'player' };
    if (/^each other player$/.test(g)) return { each: 'opponent' };
    // Baleful Mastery: "an opponent draws two cards": one opponent, chosen as it resolves (not targeted)
    if (/^an opponent$/.test(g)) return { each: 'opponent', anOpp: true };
    if (/^you$/.test(g)) return 'you';
    const m = /^(?:(?:each|all) )?(other )?((?:non\w+ |tapped |untapped |attacking |blocking |white |blue |black |red |green |colorless |multicolored |legendary |token |artifact (?=creatures?\b)|enchantment (?=creatures?\b))*)(creatures?|planeswalkers?|permanents?|artifacts?|enchantments?|lands?|nonland permanents?|creatures? and planeswalkers?|creatures? and each player|creatures? and each planeswalker|other creatures?|permanents)(?: (you control|you don't control|your opponents control|an opponent controls|target player controls|target opponent controls|defending player controls|that player controls|@t\d+ controls))?( with (?:power|toughness|mana value) (?:\d+|x) or (?:less|greater)| with (?:flying|decayed|deathtouch|lifelink|trample|haste|vigilance|reach|menace|defender)| without flying)?$/.exec(g);
    if (!m) return null;
    const what = m[3];
    const grp = { each: /planeswalker/.test(what) && !/creature/.test(what) ? 'planeswalker' : /creature/.test(what) ? 'creature' : /artifact/.test(what) ? 'artifact' : /enchantment/.test(what) ? 'enchantment' : /^lands?$/.test(what) ? 'land' : 'permanent', adj: m[2].trim() ? m[2].trim().split(' ') : [] };
    if (/nonland permanent/.test(what)) grp.adj.push('nonland');
    if (m[1] || /^other/.test(what)) grp.other = true;
    if (/and each player/.test(what)) grp.andPlayers = true;
    if (/and (each )?planeswalker/.test(what)) grp.andWalkers = true;
    if (m[4] === 'that player controls') grp.ctrlThat = true;
    else if (/^@t\d+ controls$/.test(m[4] || '')) grp.ofT = +/\d+/.exec(m[4])[0];
    else if (m[4]) grp.ctrl = /you control/.test(m[4]) && !/don't/.test(m[4]) ? 'you' : 'opp';
    if (m[5]) { const r = /(power|toughness|mana value) (\d+|x) or (less|greater)/.exec(m[5]); if (r) grp[{ power: 'pow', toughness: 'tou', 'mana value': 'mv' }[r[1]] + (r[3] === 'less' ? 'Max' : 'Min')] = r[2] === 'x' ? 'X' : +r[2]; { const wk = / with (flying|decayed|deathtouch|lifelink|trample|haste|vigilance|reach|menace|defender)$/.exec(m[5]); if (wk) grp.withKw = wk[1]; } if (/without flying/.test(m[5])) grp.withoutKw = 'flying'; }
    return grp;
  }
  // a reference to an object in an effect: @tN, "it", "~", "you", a group
  function readRef(r, ctx) {
    r = r.trim();
    let m = /^(?:each of )?@t(\d+)$/.exec(r);
    if (m) { ctx.last = 'T' + m[1]; return { t: +m[1] }; }
    if (r === '~' || r === 'itself') { ctx.last = 'self'; return { self: true }; }
    // Stuffy Doll: "the chosen player" is the player chosen as ~ entered
    if (r === 'the chosen player' || r === 'the chosen opponent') return { chosenPlayer: true };
    if (ctx.last === 'ev' && /^(it|that creature|that permanent|that card|that land|that token|the creature|that artifact)$/.test(r)) return { ev: true };
    if (ctx.last === 'created' && /^(it|them|that token|those tokens|the token|the tokens|that creature|those creatures|they)$/.test(r)) return { created: true };
    if (ctx.last === 'found' && /^(it|them|that land|those lands|that card|those cards|the card|that creature)$/.test(r)) return { found: true };
    if (ctx.last === 'exiled' && /^(it|them|that card|those cards|the exiled card|the exiled cards)$/.test(r)) return { exiled: true };
    if (ctx.lastGroup && /^(?:each of )?(those creatures|those permanents|they)$/.test(r)) return { group: ctx.lastGroup };
    if (ctx.lastGroup && !ctx.last && r === 'them') return { group: ctx.lastGroup };
    // "whenever an opponent draws a card, ~ deals 1 damage to them": with no object named before it, "them" is the player who did it
    if (r === 'them' && ctx.thatPlayer && !ctx.last) return { [ctx.thatPlayer]: true };
    if (/^T\d+$/.test(ctx.last || '') && r === 'they') return { t: +ctx.last.slice(1) };
    if (ctx.last === 'chosenPerm' && /^(it|that creature|that permanent|the chosen (?:creature|permanent|artifact))$/.test(r)) return { chosenPerm: true };
    if (/^(it|that creature|that permanent|that card|the creature|the permanent|them|those creatures|that spell|the chosen cards?|those cards)$/.test(r)) return ctx.last === 'self' ? { self: true } : /^T\d+$/.test(ctx.last || '') ? { t: +ctx.last.slice(1) } : null;
    if (r === 'you') return { you: true };
    if (/^(that player|its controller|that creature's controller|that permanent's controller|that land's controller|that artifact's controller|its owner|that spell's controller|that card's owner|its owner)$/.test(r)) {
      if (/^T\d+$/.test(ctx.last || '')) return { controllerOf: +ctx.last.slice(1) };
      if (r === 'that player' && ctx.thatPlayer) return { [ctx.thatPlayer]: true };
      // Bonecrusher Giant: "that spell's controller" is the player whose spell made the trigger happen
      if (r === "that spell's controller" && ctx.thatPlayer === 'caster') return { caster: true };
      // Mesmeric Orb: "that permanent's controller" is the controller of the permanent that untapped
      if (ctx.permCtrl && /^(that permanent's controller|its controller|that creature's controller)$/.test(r)) return { caster: true };
      return null;
    }
    if (r === 'defending player' && ctx.defending) return { defending: true };
    if (/^(enchanted|equipped) (creature|artifact|permanent|land)$/.test(r)) return { attached: true };
    if (/^(enchanted|equipped) creature's controller$/.test(r)) return { attachedController: true };
    const g = readGroup(r);
    if (g === 'you') return { you: true };
    // "all artifacts that player controls": the player the trigger is about (Hellkite Tyrant)
    if (g && g.ctrlThat) { if (!ctx.thatPlayer) return null; delete g.ctrlThat; g.ofPlayer = ctx.thatPlayer; }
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
  const DIG_KINDS = ['land', 'creature', 'artifact', 'enchantment', 'instant', 'sorcery', 'planeswalker', 'battle'];
  // ── Counts ("the number of artifacts your opponents control", "for each burden counter on ~") ──
  const CTRL_TAIL = /( you control| you don't control| your opponents control| an opponent controls| target player controls| on the battlefield)$/;
  function readGroups(t) {
    t = String(t || '').trim();
    // "blood tokens", "a food token": a predefined token's name is its subtype (CR 111.10)
    t = t.replace(new RegExp(`\\b(${TOKEN_NAMED.join('|')}) tokens?\\b`, 'g'), (q, w) => w + 's');
    let with_ = '';
    const w = / (with (?:power|toughness|mana value) \d+ or (?:less|greater)|with flying|without flying|with (?:an? )?(?:[+-]1\/[+-]1|\w+) counters? on (?:it|them))$/.exec(t);
    if (w) { with_ = ' ' + w[1]; t = t.slice(0, w.index); }
    const m = CTRL_TAIL.exec(t);
    const ctrl = m && m[1] !== ' on the battlefield' ? m[1] : '';
    const base = m ? t.slice(0, m.index) : t;
    const out = [];
    for (const part of base.split(/,? and |, |,? or /)) {
      const g = readGroup(part.trim() + ctrl + with_);
      if (!g || g === 'you' || g.each === 'player' || g.each === 'opponent') return null;
      out.push(g);
    }
    return out.length ? out : null;
  }
  function readCount(t, ctx) {
    t = String(t || '').trim();
    // Endless Ranks of the Dead: "half the number of zombies you control, rounded down"
    { const hm = /^half (the number of .+|your life total|the number of cards in your hand), rounded (down|up)$/.exec(t); if (hm) { const inner = readCount(hm[1], ctx); return inner && typeof inner === 'object' && !inner.half ? Object.assign({}, inner, { half: hm[2] }) : null; } }
    let m;
    // Bloodtithe Harvester: "twice the number of blood tokens you control"
    if ((m = /^twice (.+)$/.exec(t))) { const c = readCount(m[1], ctx); return c ? Object.assign({}, c, { mul: (c.mul != null ? c.mul : 1) * 2 }) : null; }
    if (/^(?:~'s|its) power$/.test(t)) return { powerOf: t[0] === '~' || !ctx.last ? { self: true } : ctx.last === 'self' ? { self: true } : { t: +ctx.last.slice(1) } };
    if (/^the number of cards in your hand$/.test(t)) return { hand: true };
    // Call Forth the Tempest: "the total mana value of other spells you've cast this turn"
    if (/^the total mana value of other spells you've cast this turn$/.test(t)) return { otherSpellsMv: true };
    // Proft's Eidetic Memory: "the number of cards you've drawn this turn minus one" (CR 121.1)
    if ((m = /^the number of cards you've drawn this turn(?: minus (one|two|three|\d+))?$/.exec(t))) { const r = { drewTurn: true }; if (m[1]) r.plus = -num(m[1]); return r; }
    // converge (Painful Truths): the caster says how many colors of mana they spent, as it's cast
    if (/^the number of colors of mana spent to cast (?:this spell|~)$/.test(t)) return { colorsSpent: true };
    // Consuming Aberration: "the number of cards in your opponents' graveyards"
    if (/^the number of cards in your opponents' graveyards$/.test(t)) return { oppGyCards: true };
    // The Water Crystal: "the number of cards in your graveyard"
    if ((m = /^the number of (?:(creature|land|artifact|enchantment|instant|sorcery|permanent|instant and sorcery|instant and\/or sorcery|instant or sorcery) )?cards in your graveyard$/.exec(t))) return { gyCards: m[1] ? m[1].split(/ and\/or | and | or /) : true };
    if ((m = /^the number of cards in (their|that player's|target player's|@t\d+'s) hand$/.exec(t))) { const r = m[1] === 'their' || m[1] === "that player's" ? readRef('that player', ctx) : readRef(m[1].replace(/'s$/, ''), ctx); return r ? { handOf: r } : null; }
    if (/^that spell's mana value$/.test(t)) return { evMv: true };
    // Pantlaza: "discover X, where X is that creature's toughness" (the creature whose entering made the trigger happen)
    if ((m = /^that creature's (power|toughness)$/.exec(t)) && (ctx.last === 'ev' || ctx.evOrSelf)) return { [m[1] === 'power' ? 'powerOf' : 'toughnessOf']: { ev: true } };
    // Quartzwood Crasher: "the amount of damage those creatures dealt to that player"
    if (/^the amount of damage (?:those creatures|they) dealt(?: to that player)?$/.test(t)) return { evAmt: true };
    if ((m = /^the number of ([+-]1\/[+-]1|\w+) counters on ~$/.exec(t))) return { countersOn: m[1] };
    if (/^the number of counters on ~$/.test(t)) return { countersOn: '*' };   // Warden of the Grove: every kind
    // Toph, the Blind Bandit: "the number of +1/+1 counters on lands you control"
    if ((m = /^the number of ([+-]1\/[+-]1|\w+) counters on (.+)$/.exec(t)) && !/~/.test(m[2])) { const gs = readGroups(m[2]); if (gs) return { countersOnGrp: { kind: m[1], groups: gs } }; }
    if (/^the number of opponents you have$/.test(t)) return { opponents: true };
    // Call the Coppercoats: "the number of creatures those opponents control" (the targeted players)
    if ((m = /^the number of (creatures|artifacts|lands|enchantments|permanents) those (?:opponents|players) control$/.exec(t))) return { tgtPlayersPerms: m[1].replace(/s$/, '') };
    // Spymaster's Vault: creatures that died this turn, on any side (CR 700.4)
    if (/^the number of creatures that died this turn$/.test(t)) return { diedN: true };
    // Kutzil's Flanker: "for each creature that left the battlefield under your control this turn"
    if (/^(?:the number of )?creatures? that left the battlefield under your control this turn$/.test(t)) return { leftCrYou: true };
    // Skemfar Shadowsage: "the greatest number of creatures you control that have a creature type in common"
    if (/^the greatest number of creatures you control that have a creature type in common$/.test(t)) return { sharedTypeMax: true };
    if (/^the number of creatures attacking you$/.test(t)) return { attackingYou: true };   // Arachnogenesis
    if (/^the number of (?:creatures|permanents|nonland permanents) destroyed this way$/.test(t)) return { destroyedN: true };
    if (/^the number of basic land types among lands you control$/.test(t)) return { domain: true };
    if ((m = /^your devotion to (white|blue|black|red|green)(?: and (white|blue|black|red|green))?$/.exec(t))) return { devotion: COLORS[m[1]] + (m[2] ? COLORS[m[2]] : '') };
    // Storm Herd: "where x is your life total" (counted as it resolves)
    if (/^your life total$/.test(t)) return { yourLife: true };
    if (/^the sacrificed creature's power$/.test(t)) return { sacrificedPower: true };
    if (/^the sacrificed creature's toughness$/.test(t)) return { sacrificedTough: true };
    // Eldritch Evolution, Birthing Pod: "2 plus the sacrificed creature's mana value"
    if ((m = /^(?:(\d+) plus )?the sacrificed (?:creature|permanent|artifact)'s mana value(?: plus (\d+))?$/.exec(t))) { const r = { sacrificedMv: true }; const k = +(m[1] || m[2] || 0); if (k) r.plus = k; return r; }
    // Summon: Bahamut: "the total mana value of other permanents you control"
    if ((m = /^the total mana value of (.+)$/.exec(t))) { const gs = readGroups(m[1]); return gs ? { sumMv: gs } : null; }
    // Lifestream's Blessing: counted as the spell is cast, not as it resolves
    if (/^the greatest power among creatures you controlled as you cast ~$/.test(t)) return { castMaxPow: true };
    if (/^the amount of life you(?:'ve| have)? gained this turn$/.test(t)) return { gainedAmt: true };
    if ((m = /^the number of (experience|poison) counters you have$/.exec(t))) return { pCounter: m[1] };
    if (/^the number of tokens you(?:'ve| have)? created this turn$/.test(t)) return { tokMadeTurn: true };
    if (/^the amount of excess damage dealt to (?:that creature|it) this way$/.test(t)) return { excessDmg: true };   // Hell to Pay   // Thalisse, Reverent Medium   // Toph, Earthbending Master   // Celestine, the Living Saint
    // One with the Machine: "the greatest mana value among artifacts you control"
    if ((m = /^the greatest mana value among (.+)$/.exec(t))) { const g = readGroup(m[1]); return g && g !== 'you' && g.each !== 'player' ? { maxMv: g } : null; }
    if ((m = /^the greatest power among (.+)$/.exec(t))) { let g = readGroup(m[1]); if (!g) { const gs = readGroups(m[1]); if (gs && gs.length === 1) g = gs[0]; } return g && g !== 'you' && g.each !== 'player' ? { maxPower: g } : null; }
    if ((m = /^the greatest toughness among (.+)$/.exec(t))) { const g = readGroup(m[1]); return g && g !== 'you' && g.each !== 'player' ? { maxTough: g } : null; }
    // Pact of the Serpent: "the number of creatures they control of the chosen type" (they: the targeted player)
    if ((m = /^the number of (creatures|permanents) (you|they|that player) controls? of the chosen type$/.exec(t))) {
      if (!ctx || !ctx.typeChosen) return null;
      const g = { each: m[1].replace(/s$/, ''), adj: [], ctrl: 'you', subtype: '@chosen' };
      if (m[2] !== 'you') { delete g.ctrl; g.ctrlThat = true; }
      return { count: [g] };
    }
    if ((m = /^the number of (.+)$/.exec(t))) { const gs = readGroups(m[1]); return gs ? { count: gs } : null; }
    return null;
  }
  function readEach(t, ctx) {
    t = String(t || '').trim();
    let m;
    if ((m = /^([+-]1\/[+-]1|\w+) counters? on ~$/.exec(t))) return { countersOn: m[1] };
    // Twitching Doll: "for each counter on ~" counts every kind
    if (/^counter on ~$/.test(t)) return { countersOn: '*' };
    if (/^card in your hand$/.test(t)) return { hand: true };
    if ((m = /^(?:(creature|land|artifact|enchantment|instant|sorcery|permanent|instant and sorcery|instant and\/or sorcery|instant or sorcery) )?card in your graveyard$/.exec(t))) return { gyCards: m[1] ? m[1].split(/ and\/or | and | or /) : true };
    if (/^opponent you have$/.test(t)) return { opponents: true };
    // Otharri: "for each experience counter you have" (counters on you, CR 122.1)
    if ((m = /^(experience|poison|energy|rad|ticket) counter you have$/.exec(t))) return { pCounter: m[1] };
    // Chromatic Orrery: "draw a card for each color among permanents you control"
    if (/^color among permanents you control$/.test(t)) return { colorsAmong: true };
    if (/^creature that died this turn$/.test(t)) return { diedN: true };
    if (/^creature that left the battlefield under your control this turn$/.test(t)) return { leftCrYou: true };
    // Fumigate: "you gain 1 life for each creature destroyed this way"
    if (/^(?:creature|permanent|nonland permanent|artifact|land) destroyed this way$/.test(t)) return { destroyedN: true };
    // Blood Money: "for each nontoken creature destroyed this way"
    if (/^nontoken (?:creature|permanent) destroyed this way$/.test(t)) return { destroyedNT: true };
    // Seasoned Pyromancer: "for each nonland card discarded this way"
    if (/^nonland card discarded this way$/.test(t)) return { discNonland: true };
    if (/^card discarded this way$/.test(t)) return { discN: true };
    // Titania's Command: "you gain 1 life for each card exiled this way" after exiling a graveyard
    if (/^card exiled this way$/.test(t)) return { exiledN: true };
    // "for each Elf you control"
    if ((m = /^(other )?([a-z]+) (you control|your opponents control|an opponent controls)$/.exec(t)) && !/s$/.test(m[2]) && !GROUP_NOT_SUB.has(m[2]) && !/^non/.test(m[2]) && !/^(?:land|artifact|creature|enchantment|planeswalker|permanent|token|card|spell|battle|equipment|aura|opponent|player|vehicle|saga|basic|snow|historic|legendary)$/.test(m[2])) {
      const grp = { each: 'permanent', adj: [], ctrl: m[3] === 'you control' ? 'you' : 'opp', subtype: m[2] }; if (m[1]) grp.other = true;
      if (ctx) ctx.lastGroup = grp; return { count: [grp] };
    }
    const gs = readGroups(t);
    if (gs && gs.length === 1 && ctx) ctx.lastGroup = gs[0];
    return gs ? { count: gs } : null;
  }
  // multiply every plain amount in ops by a count ("draw a card for each ...")
  function scaleOps(ops, cnt) {
    for (const o of ops) {
      if (o.amt && o.amt.n != null && typeof o.amt.n === 'number') o.amt = Object.assign({}, cnt, { mul: o.amt.n * (cnt.mul != null ? cnt.mul : 1) });
      else if (o.op === 'pump' && typeof o.p === 'number' && typeof o.t === 'number') { o.p = { mul: o.p, cnt }; o.t = { mul: o.t, cnt }; }
      else return false;
    }
    return true;
  }
  // ── Conditions ("if you control four or more lands", "if ~ is tapped") ──
  function parseCond(t) {
    t = String(t || '').trim();
    // Play with Fire: "if a player is dealt damage this way, scry 1"
    if (/^a player is dealt damage this way$/.test(t)) return { dealtPlayer: true };
    if (/^you sacrificed an? (?:creature|permanent|artifact) this way$/.test(t)) return { youSacd: true };   // Rise of the Witch-king
    // Grab the Prize: the card discarded to pay the additional cost
    if (/^the discarded card wasn't a land card$/.test(t)) return { costDiscNonland: true };
    let m;
    if (/^there are cards exiled with ~$/.test(t)) return { exiledWithAny: true };
    // Temple of Power
    if ((m = /^red sources you controlled dealt (\d+) or more noncombat damage this turn$/.exec(t))) return { redNcMin: +m[1] };
    if (/^it was a creature$/.test(t)) return { evWasCreature: true };
    if (/^it was attacking$/.test(t)) return { evWasAttacking: true };
    if (/^it didn't have decayed$/.test(t)) return { evNotDecayed: true };   // Wilhelt, the Rotcleaver   // Zurgo Stormrender: the token as it last existed
    // Proft's Eidetic Memory: "if you've drawn more than one card this turn"
    if ((m = /^you've drawn (more than one card|two or more cards|three or more cards|four or more cards) this turn$/.exec(t))) return { drewMin: m[1] === 'more than one card' ? 2 : num(m[1].split(' ')[0]) };
    // Vaultborn Tyrant: "when ~ dies, if it's not a token, ..." (the card that died, CR 603.10a)
    if (/^it's not a token$/.test(t)) return { selfNotToken: true };
    if (/^you (?:win|won) the flip$/.test(t)) return { flipWon: true };
    if (/^you lose the flip$|^you lost the flip$/.test(t)) return { flipWon: false };
    if ((m = /^you put an? ([a-z]+) onto the battlefield this way$/.exec(t))) return { foundIs: m[1] };
    // Arid Archway: "if another desert was returned this way"
    if ((m = /^(another )?an? ([a-z]+) was returned this way$|^(another) ([a-z]+) was returned this way$/.exec(t))) return { returnedIs: m[2] || m[4], other: !!(m[1] || m[3]) };
    // Bonehoard Dracosaur: "if you exiled a land card this way"
    if ((m = /^you exiled an? (land|nonland|creature|noncreature|instant|sorcery|artifact|enchantment) card this way$/.exec(t))) return { exiledIs: m[1] };
    if (/^it's the first combat phase of the turn$/.test(t)) return { firstCombat: true };
    // Pyrohemia: "if no creatures are on the battlefield" (every player's battlefield)
    if ((m = /^(?:no (creatures|artifacts|enchantments|planeswalkers) are on the battlefield|there are no (creatures|artifacts|enchantments|planeswalkers) on the battlefield)$/.exec(t))) return { count: [{ each: (m[1] || m[2]).replace(/s$/, ''), adj: [] }], max: 0 };
    if (/^it's your main phase$/.test(t)) return { yourMain: true };
    if (/^it's your combat phase$/.test(t)) return { yourCombat: true };   // Great Train Heist
    // Mechanized Production
    if ((m = new RegExp(`^you control ${NUM} or more artifacts with the same name as one another$`).exec(t))) return { sameNameArtMin: num(m[1]) };
    // Essence Flux: "if it's a spirit, ..." asks about the card the sentence before acted on
    if ((m = /^it's an? (artifact|enchantment|legendary) (creature|artifact|land)$/.exec(t))) return { itSub: m[1] + ' ' + m[2] };
    // Scavenging Ooze: "exile target card from a graveyard. if it was a creature card, ..."
    if ((m = /^it was an? (creature|artifact|enchantment|instant|sorcery|land|planeswalker|permanent) card$/.exec(t))) return { itSub: m[1] };
    if ((m = /^it's an? ([a-z]+)(?: card)?$/.exec(t)) && !/^(?:land|permanent|nonland|token)$/.test(m[1])) return { itSub: m[1] };
    // Blade of the Bloodchief: "if equipped creature is a vampire"
    if ((m = /^(?:equipped|enchanted) creature is an? ([a-z]+)$/.exec(t)) && !/^(?:creature|token|land)$/.test(m[1])) return { refSub: { ref: { attached: true }, sub: m[1] } };
    // Thieving Skydiver: "if that artifact is an equipment"
    if ((m = /^that (?:artifact|permanent|creature) is an? (equipment|aura|vehicle|creature|artifact)$/.exec(t))) return { itSub: m[1] };
    // Arclight Phoenix: "if you've cast three or more instant and sorcery spells this turn"
    { const im = new RegExp(`^you've cast ${NUM} or more instant and(?:/or)? sorcery spells this turn$`).exec(t); if (im) return { castISMin: num(im[1]) }; }
    // Revolt (Fatal Push): a permanent you controlled left the battlefield this turn
    if (/^a permanent you controlled left the battlefield this turn$/.test(t)) return { revolt: true };
    // Delirium (Unholy Heat): four or more card types among cards in your graveyard
    { const dm = new RegExp(`^there are ${NUM} or more card types among cards in your graveyard$`).exec(t); if (dm) return { gyTypesMin: num(dm[1]) }; }
    { const dm = new RegExp(`^there are ${NUM} or more permanent types among cards in your graveyard$`).exec(t); if (dm) return { gyPermTypesMin: num(dm[1]) }; }
    // Morbid (Tragic Slip): any creature, on any side, died this turn
    if (/^(?:a|another) creature died this turn$/.test(t)) return { diedTurn: true };
    // Emeritus of Woe: "if two or more creatures died this turn"
    if ((m = /^(two|three|four|five) or more creatures died this turn$/.exec(t))) return { diedTurnMin: num(m[1]) };
    if (/^a creature died under your control this turn$/.test(t)) return { diedYours: true };
    // addendum: the spell resolves in the main phase it was cast in, so checking the phase now is the same test
    if (/^you cast (?:~|this spell) during your main phase$/.test(t)) return { castMain: true };
    if (/^you control (?:your commander|a commander)$/.test(t)) return { ctrlCommander: true };
    // Agent of Treachery: "if you control three or more permanents you don't own"
    { const no = new RegExp(`^you control ${NUM} or more permanents you don't own$`).exec(t); if (no && typeof num(no[1]) === 'number') return { ctrlNotOwnMin: num(no[1]) }; }
    if ((m = new RegExp(`^there are ${NUM} or more (creatures|artifacts|lands|permanents) on the battlefield$`).exec(t))) return { count: [{ each: m[2].replace(/s$/, ''), adj: [] }], min: num(m[1]) };
    if ((m = new RegExp(`^you control ${NUM} or more lands with different names$`).exec(t))) return { landNamesMin: num(m[1]) };
    // Massacre Girl, Known Killer: "if its toughness was less than 1" (last known information, CR 608.2h)
    if ((m = /^its toughness was less than (\d+)$/.exec(t))) return { evLkiToughMax: +m[1] - 1 };
    if (/^that player controls more lands than you$/.test(t)) return { evCtrlMoreLands: true };
    // Keeper of the Accord: "at the beginning of each opponent's end step, if that player controls more creatures than you"
    if ((m = /^that player controls more (creatures|artifacts|enchantments) than you$/.exec(t))) return { thatMore: m[1].replace(/s$/, '') };
    if (/^no mana was spent to cast (?:it|that spell)$/.test(t)) return { evNoMana: true };
    if ((m = /^(?:its|that creature's) power is (\d+) or (greater|less)$/.exec(t))) return m[2] === 'greater' ? { evPowMin: +m[1] } : { evPowMax: +m[1] };
    // Kitsa, Otterball Elite: "activate only if ~'s power is 3 or greater" (read as it's activated, CR 602.5b)
    if ((m = /^~'s power is (\d+) or (greater|less)$/.exec(t))) return m[2] === 'greater' ? { selfPowMin: +m[1] } : { selfPowMax: +m[1] };
    if ((m = /^(?:its|that creature's) toughness is (\d+) or (greater|less)$/.exec(t))) return m[2] === 'greater' ? { evTouMin: +m[1] } : { evTouMax: +m[1] };
    // Endless Atlas: "you control three or more lands with the same name"
    if ((m = new RegExp(`^you control ${NUM} or more lands with the same name$`).exec(t)) && typeof num(m[1]) === 'number') return { sameNameLandsMin: num(m[1]) };
    if ((m = new RegExp(`^you control (a|an|another|no|${NUM} or more|${NUM} or fewer) (.+)$`).exec(t))) {
      let what = m[4];
      const w = / (with (?:power|toughness|mana value) \d+ or (?:less|greater)|with (?:flying|decayed|deathtouch|lifelink|trample|haste|vigilance|reach|menace|defender))$/.exec(what);
      let tail = '';
      if (w) { tail = ' ' + w[1]; what = what.slice(0, w.index); }
      if (/ you control$|commander|basic land type/.test(what)) return null;
      let g = readGroup(what + ' you control' + tail);
      // "you control no Snakes", "you control a Goblin": a creature type stands alone
      if (!g && !tail && /^[a-z]+$/.test(what) && !/^(?:lands?|artifacts?|creatures?|enchantments?|planeswalkers?|permanents?|tokens?|cards?|spells?|battles?|equipment|auras?)$/.test(what)) {
        const sing = /ves$/.test(what) ? what.replace(/ves$/, 'f') : /(?:ss|us)$/.test(what) ? what : what.replace(/s$/, '');
        g = { each: 'permanent', adj: [], ctrl: 'you', subtype: sing };
      }
      if (!g || g === 'you' || g.each === 'player' || g.each === 'opponent') return null;
      if (m[1] === 'another') g.other = true;
      if (m[1] === 'no') return { count: [g], max: 0 };
      if (m[2]) return { count: [g], min: num(m[2]) };
      if (m[3]) return { count: [g], max: num(m[3]) };
      return { count: [g], min: 1 };
    }
    // Valakut: "if you control at least five other Mountains" (other than the one that entered)
    if ((m = new RegExp(`^you control at least ${NUM} other ([a-z]+)$`).exec(t))) {
      const g = parseCond(`you control ${m[1]} or more ${m[2]}`);
      if (g && g.count) return Object.assign(g, { exceptEv: true });
    }
    if (/^~ is tapped$/.test(t)) return { selfTapped: true };
    // Glint-Horn Buccaneer: "activate only if ~ is attacking"
    if (/^~ is attacking$/.test(t)) return { selfAttacking: true };
    if (/^~ is untapped$/.test(t)) return { selfTapped: false };
    // Righteous Valkyrie: "you have at least 7 life more than your starting life total" (CR 103.4)
    if ((m = new RegExp(`^you have at least ${NUM} life more than your starting life total$`).exec(t))) return { lifeAboveStart: num(m[1]) };
    // Cosmos Elixir: "your life total is greater than your starting life total"
    if (/^your life total is greater than your starting life total$/.test(t)) return { lifeAboveStart: 1 };
    if ((m = /^you have (\d+) or (more|less|fewer) life$/.exec(t))) return m[2] === 'more' ? { lifeMin: +m[1] } : { lifeMax: +m[1] };
    if (/^you have no cards in hand$/.test(t)) return { handMax: 0 };
    if (/^that player has no cards in hand$/.test(t)) return { activeHandMax: 0 };   // Ghirapur Orrery: the player whose upkeep it is
    // Unstoppable Slasher: "if it had no counters on it" (last known information, CR 603.10a)
    if (/^it had no counters on it$/.test(t)) return { lkiNoCounters: true };
    if ((m = new RegExp(`^you have ${NUM} or more cards in (?:your )?hand$`).exec(t))) return { handMin: num(m[1]) };
    if ((m = new RegExp(`^you have ${NUM} or fewer cards in (?:your )?hand$`).exec(t))) return { handMax: num(m[1]) };
    if ((m = new RegExp(`^you have fewer than ${NUM} cards in hand$`).exec(t))) return { handMax: num(m[1]) - 1 };
    // Triskaidekaphile: "you have exactly thirteen cards in your hand"
    if ((m = new RegExp(`^you have exactly ${NUM} cards in (?:your )?hand$`).exec(t)) && typeof num(m[1]) === 'number') return { handMin: num(m[1]), handMax: num(m[1]) };
    if (/^(?:~|it|this spell) was (?:kicked|bargained)$/.test(t)) return { kicked: true };
    if (/^the gift was promised$/.test(t)) return { kicked: true };
    if (/^the gift wasn't promised$/.test(t)) return { notKicked: true };
    if (/^the (?:\{[^}]+\})+ cost was paid$/.test(t)) return { altPaid: true };   // Baleful Mastery
    if (/^(?:~|it) was evoked$/.test(t)) return { evoked: true };
    if (/^(?:~|it|this spell) was cast from (?:a|your) graveyard$/.test(t)) return { castFrom: 'graveyard' };
    if (/^(?:~|it|this spell) was cast from exile$/.test(t)) return { castFrom: 'exile' };
    if (/^(?:~|it|this spell) was cast from your hand$/.test(t)) return { castFrom: 'hand' };   // Transpose
    if (/^you haven't added mana with this ability this turn$/.test(t)) return { srcManaNotTurn: true };
    if (/^you cast it$|^(?:it|~) was cast$/.test(t)) return { castIt: true };   // Wedding Ring: "if it was cast" (CR 603.4)
    // Chainer, Nightmare Adept: "if you didn't cast it from your hand" (the entering creature; an intervening if, CR 603.4)
    if (/^you didn't cast it from your hand$/.test(t)) return { evNotCastHand: true };
    if ((m = /^creatures you control have total power (\d+) or greater$/.exec(t))) return { totalPowerMin: +m[1] };
    if (/^a library has twenty or fewer cards in it$/.test(t)) return { libMax: 20 };
    // Jace, Wielder of Mysteries: "if your library has no cards in it"
    if (/^your library has no cards in it$/.test(t)) return { yourLibMax: 0 };
    if (/^it's your turn$/.test(t)) return { yourTurn: true };
    if ((m = /^you attacked with (two|three|four) or more creatures this turn$/.exec(t))) return { attackedMin: num(m[1]) };
    if (/^you attacked this turn$/.test(t)) return { attackedMin: 1 };
    if (/^the sacrificed creature was legendary$/.test(t)) return { sacLegend: true };
    if (/^(?:~|this creature) attacked this turn$/.test(t)) return { selfAttacked: true };
    // Sephiroth, Fabled SOLDIER: "if this is the fourth time this ability has resolved this turn"
    if ((m = /^this is the (first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth) time this ability has resolved this turn$/.exec(t))) return { resolvedNth: ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'].indexOf(m[1]) + 1 };
    if (/^it had (?:one or more )?counters on it$/.test(t)) return { evHadCounters: true };
    // Nine-Lives Familiar: "if it had a revival counter on it" (last known information, CR 603.10a)
    if ((m = /^it had an? ([a-z]+|[+-]1\/[+-]1) counter on it$/.exec(t))) return { evHadCounter: m[1] };
    if (/^it wasn't put onto the battlefield with this ability$/.test(t)) return { notPutByThis: true };
    if (/^~ has (?:one or more )?counters on it$/.test(t)) return { selfHasCounters: true };
    if (/^an opponent controls more lands than you$/.test(t)) return { oppMoreLands: true };
    // coven: three or more creatures you control with different powers
    if (/^you control three or more creatures with different powers$/.test(t)) return { coven: true };
    // Defense of the Heart: "if an opponent controls three or more creatures": one opponent alone has them
    if ((m = new RegExp(`^an opponent controls (a|an|${NUM} or more) ([a-z ]+?)$`).exec(t))) {
      const g = readGroup(m[3] + ' you control');
      if (g && g !== 'you' && g.each !== 'player' && g.each !== 'opponent') return { oppCount: g, min: m[2] ? num(m[2]) : 1 };
    }
    if (/^x is greater than or equal to the number of cards in your library$/.test(t)) return { xGeLib: true };
    if ((m = /^x is (\d+) or (?:more|greater)$/.exec(t))) return { xMin: +m[1] };
    if (/^it doesn't have the same name as another creature you control or a creature card in your graveyard$/.test(t)) return { uniqueName: true };
    if (/^it's not your turn$/.test(t)) return { yourTurn: false };
    if (/^it(?:'s not| isn't| is not) that player's turn$/.test(t)) return { notCasterTurn: true };
    if (/^you control the artifact with the (?:highest|greatest) mana value or tied for the (?:highest|greatest) mana value$/.test(t)) return { highestArtMv: true };
    if (/^an opponent is the monarch$/.test(t)) return { oppMonarch: true };
    if (/^you(?:'re| are) the monarch$/.test(t)) return { monarch: true };
    // Ocelot Pride, Sanguine Brushstroke-style: "if you gained life this turn", "if you lost life this turn"
    if (/^you gained life this turn$/.test(t)) return { gainedLifeTurn: true };
    if ((m = /^you(?:'ve| have)? gained (\d+) or more life this turn$/.exec(t))) return { gainedLifeN: +m[1] };
    // dethrone, Scourge of the Throne: "it's attacking the player with the most life or tied for most life"
    if (/^it's attacking the player with the most life or tied for most life$/.test(t)) return { attackingMostLife: true };
    // Liberator: "the amount of mana spent to cast that spell is greater than ~'s power"
    if (/^the amount of mana spent to cast that spell is greater than ~'s power$/.test(t)) return { spentGtPower: true };
    if (/^you lost life this turn$/.test(t)) return { lostLifeTurn: true };
    if (/^you have the city's blessing$/.test(t)) return { blessing: true };
    if (/^you don't have the city's blessing$/.test(t)) return { blessing: false };
    if (/^there is no monarch$/.test(t)) return { noMonarch: true };
    if (/^no spells were cast last turn$/.test(t)) return { noSpellsLastTurn: true };
    if ((m = /^a player cast (\w+) or more spells last turn$/.exec(t)) && num(m[1]) != null) return { playerCastLastTurn: num(m[1]) };
    if (/^you(?:'ve| have) completed a dungeon$/.test(t)) return { dungeonDone: true };
    if (/^you(?:'ve| have) completed (\w+) or more dungeons$/.test(t) && num(/^you(?:'ve| have) completed (\w+)/.exec(t)[1]) != null) return { dungeonsMin: num(/^you(?:'ve| have) completed (\w+)/.exec(t)[1]) };
    if (/^you have the initiative$/.test(t)) return { initiative: true };
    if ((m = /^an opponent has (\d+) or less life$/.exec(t))) return { oppLifeMax: +m[1] };
    // corrupted (Skrelv's Hive): "an opponent has three or more poison counters"
    if ((m = new RegExp(`^an opponent has ${NUM} or more poison counters$`).exec(t)) && num(m[1]) != null) return { oppPoisonMin: num(m[1]) };
    if ((m = new RegExp(`^~ has ${NUM} or more ([a-z+\\-/0-9]+) counters on it$`).exec(t)) && num(m[1]) != null) return { selfCounterMin: { kind: m[2], n: num(m[1]) } };
    // Runaway Steam-Kin: "if ~ has fewer than three +1/+1 counters on it" (intervening if, CR 603.4)
    if ((m = new RegExp(`^~ has fewer than ${NUM} ([a-z+\\-/0-9]+) counters on it$`).exec(t)) && num(m[1]) != null) return { selfCounterMax: { kind: m[2], n: num(m[1]) - 1 } };
    // descend (CR 700.11): a permanent card was put into your graveyard from anywhere this turn
    if (/^you descended this turn$/.test(t)) return { descended: true };
    if ((m = new RegExp(`^there are ${NUM} or more ([a-z+\\-/0-9]+) counters on ~$`).exec(t)) && num(m[1]) != null) return { selfCounterMin: { kind: m[2], n: num(m[1]) } };
    if ((m = new RegExp(`^(?:there are ${NUM} or more cards in your graveyard|${NUM} or more cards are in your graveyard)$`).exec(t))) return { gyMin: num(m[1] || m[2]) };
    // Oversold Cemetery: "you have four or more creature cards in your graveyard"
    if ((m = new RegExp(`^(?:you have ${NUM} or more|there are ${NUM} or more) (creature|land|instant|sorcery|artifact|enchantment|instant and/or sorcery|instant or sorcery) cards in your graveyard$`).exec(t))) return { gyMin: num(m[1] || m[2]), gyKind: m[3].replace(' and/or ', ' or ') };
    if (/^~ is equipped$/.test(t)) return { selfEquipped: true };
    if (/^you(?:'ve)? created a token this turn$/.test(t)) return { tokenTurn: true };
    if ((m = new RegExp(`^an opponent cast ${NUM} or more spells this turn$`).exec(t))) return { oppSpellsMin: num(m[1]) };
    if ((m = new RegExp(`^an opponent lost ${NUM} or more life this turn$`).exec(t))) return { oppLostMin: num(m[1]) };
    if (/^an opponent lost life this turn$/.test(t)) return { oppLostMin: 1 };
    // Veil of Summer: "if an opponent has cast a blue or black spell this turn"
    if ((m = /^an opponent has cast an? (white|blue|black|red|green)(?: or (white|blue|black|red|green))? spell this turn$/.exec(t))) { const C = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' }; return { oppCastCol: C[m[1]] + (m[2] ? C[m[2]] : '') }; }
    if (/^~ is enchanted$/.test(t)) return { selfEnchanted: true };
    return null;
  }
  // "you draw a card and gain 3 life", "@t0 sacrifices a creature, discards a card, and loses 3 life":
  // every verb gets the subject again so each clause parses alone
  function carrySubject(t) {
    const m = /^(@t\d+|you|each opponent|each player|that player|its controller|they) (.+)$/.exec(t);
    if (!m) return t;
    const V = '(?:draws?|discards?|sacrifices?|mills?|loses?|gains?|creates?|puts?|returns?|exiles?|shuffles?|searches|scry|scries|surveils?)';
    const qs = []; const body = m[2].replace(/"[^"]*"/g, q => { qs.push(q); return '\u0001' + (qs.length - 1) + '\u0001'; });
    const parts = body.split(new RegExp(`(?:,? and |, )(?=${V} )`)).map(p => p.replace(/\u0001(\d+)\u0001/g, (_, i) => qs[+i]));
    if (parts.length < 2 || !new RegExp(`^${V} `).test(parts[0])) return t;
    return parts.map(p => m[1] + ' ' + p).join(', then ');
  }
  // "if COND, X" and "if COND, X instead": X replaces the sentence before it when the condition holds
  function condOps(cond, text, eff, ctx) {
    // Thassa's Oracle: "if X is ..." means the X a sentence before defined
    if (cond && cond.xGeLib) { if (!ctx.xIsLast) return false; cond = { geLib: Object.assign({}, ctx.xIsLast) }; }
    if (cond && cond.itSub) { const r = readRef('it', ctx); if (!r) return false; cond = { refSub: { ref: r, sub: cond.itSub } }; }
    let t = String(text).trim();
    // Finale of Revelation: "if x is 10 or more, instead shuffle ..., draw x cards, ..."
    if (/^instead /.test(t)) t = t.slice(8) + ' instead';
    const instead = / instead$/.test(t);
    if (instead) t = t.replace(/ instead$/, '');
    // Return to Dust: "you may exile up to one other target ..." is a choice the targets already make (choosing none)
    t = t.replace(/^you may (exile|destroy|return|tap|untap) (up to (?:one|two|three) )/, '$1 $2');
    // "if it was cast from a graveyard, you may copy it": the choice is made as it resolves
    // Primal Amulet: "you may remove those counters and transform it" is one choice, made as it resolves
    { const pa = /^you may remove (?:those|all ([a-z+\-/0-9]+)) counters(?: from (?:it|~))? and transform (?:it|~)$/.exec(t); if (pa && cond && cond.selfCounterMin) t = `you may remove all ${pa[1] || cond.selfCounterMin.kind} counters from ~, then transform ~`; }
    // Blade of the Bloodchief: "if equipped creature is a vampire, put two +1/+1 counters on it instead" (it: the equipped creature)
    if (cond && cond.refSub && cond.refSub.ref && cond.refSub.ref.attached) t = t.replace(/\bon it\b/, 'on equipped creature');
    const may = /^you may /.test(t) && (!/^you may (?:pay|sacrifice|discard|exile|return|tap|remove|put)\b/.test(t) || /^you may remove all [a-z+\-/0-9]+ counters from ~, then transform ~$/.test(t));
    if (may) t = t.replace(/^you may /, '');
    const t2 = extractTargets(t, eff.targets);
    let ops = subOps(t2, ctx);
    // a serial list of acts: "shuffle ..., draw x cards, untap up to five lands, and you have ..."
    if (!ops && /, .+, and /.test(t2)) { const parts = t2.split(/, (?:and )?/); const got = parts.map(p => subOps(p, ctx)); if (got.every(g => g && g.length)) ops = [].concat(...got); }
    if (may && ops && ops.length) ops = ops.map(o => Object.assign({}, o, { optional: true, og: 'c' + eff.ops.length }));
    const prevStart = eff._lastStart != null ? eff._lastStart : eff.ops.length;
    const prev = instead ? eff.ops.slice(prevStart) : [];
    if ((!ops || !ops.length) && instead) {
      // "it deals 4 damage instead": same target as before, new amount
      const m = /^(?:it|~) deals (\d+|x) damage$/.exec(t2);
      const dmg = prev.filter(o => o.op === 'damage');
      if (m && dmg.length === 1) ops = prev.map(o => o.op === 'damage' ? Object.assign({}, o, { amt: amount(m[1], ctx) }) : o);
      // "that creature gets +4/+4 instead"
      const p = /^(?:it|that creature|@t\d+) gets ([+-]\d+)\/([+-]\d+) until end of turn$/.exec(t2);
      const pumps = prev.filter(o => o.op === 'pump');
      if (p && pumps.length === 1) ops = prev.map(o => o.op === 'pump' ? Object.assign({}, o, { p: +p[1], t: +p[2] }) : o);
      // Fatal Push: "destroy that creature if it has mana value 4 or less instead" (same target, new limit)
      const dv = /^destroy (?:that creature|it|@t\d+) if it has mana value (\d+) or less$/.exec(t2);
      const dests = prev.filter(o => o.op === 'destroy' && o.ifMvMax != null);
      if (dv && dests.length === 1) ops = prev.map(o => o === dests[0] ? Object.assign({}, o, { ifMvMax: +dv[1] }) : o);
      // Stubborn Denial: "counter that spell instead" drops the "unless its controller pays" from the counter before it
      const cn = /^counter (?:that spell|it|@t\d+)$/.test(t2) && prev.filter(o => o.op === 'counter');
      if (cn && cn.length === 1 && cn[0].unless != null) ops = prev.map(o => o === cn[0] ? Object.assign({}, o, { unless: null }) : o);
      // Rite of Replication: "create five of those tokens instead"
      const ct = new RegExp(`^create (${NUM}) of those tokens$`).exec(t2);
      const mades = prev.filter(o => o.op === 'copyToken' || o.op === 'tokens');
      if (ct && mades.length === 1) ops = prev.map(o => o === mades[0] ? Object.assign({}, o, { amt: amount(ct[1], ctx) }) : o);
    }
    if (!ops || !ops.length) return false;
    if (instead && prev.length) { eff.ops.splice(prevStart); eff.ops.push({ op: 'if', cond, ops, orElse: prev }); }
    else eff.ops.push({ op: 'if', cond, ops });
    eff._lastStart = eff.ops.length - 1;
    return true;
  }
  // protection (CR 702.16): "protection from red and from blue" is one keyword
  const PROT_Q = '(?:white|blue|black|red|green|each color|everything|creatures|artifacts|enchantments|multicolored|monocolored|instants|sorceries|planeswalkers|colorless or from the color of your choice|colorless|the color of your choice)';
  function singular(w) {
    const irr = { elves: 'elf', dwarves: 'dwarf', wolves: 'wolf', werewolves: 'werewolf', faeries: 'faerie', allies: 'ally', mice: 'mouse', foxes: 'fox', sphinxes: 'sphinx', octopuses: 'octopus', walruses: 'walrus' };
    return irr[w] || w.replace(/s$/, '');
  }
  function protTokens(param) {
    const s = String(param || '').trim().replace(/&from /g, ' and from ');
    if (!/^from /.test(s)) return null;
    const out = [];
    for (const p of s.slice(5).split(/,? and from |, from /)) {
      const q = p.trim();
      if (COLORS[q] && q !== 'colorless') out.push(COLORS[q]);
      else if (q === 'the color of your choice' || q === 'colorless or from the color of your choice') out.push('choice');
      else if (q === 'colorless') out.push('colorless');
      else if (q === 'each color') out.push('W', 'U', 'B', 'R', 'G');
      else if (/^(everything|creatures|artifacts|enchantments|multicolored|monocolored|instants|sorceries|planeswalkers)$/.test(q)) out.push(q);
      else if (/^[a-z]+s$/.test(q) && !/^(lands|spells|permanents|players|abilities|colors|tokens)$/.test(q)) out.push('sub:' + singular(q));
      else return null;
    }
    return out.length ? out : null;
  }
  const KWLIST = `(flying|first strike|double strike|deathtouch|lifelink|trample|haste|vigilance|reach|menace|fear|intimidate|skulk|indestructible|hexproof|shroud|infect|wither|defender|prowess|decayed|undying|persist|changeling|toxic \\d+|annihilator \\d+|bushido \\d+|shadow|horsemanship|ward \\{\\d+\\}|ward—pay \\d+ life|ward—discard a card|nonbasic landwalk|(?:island|swamp|forest|mountain|plains)walk|protection from ${PROT_Q}(?:&from ${PROT_Q})*)`;
  const MYRIAD_TRIG = () => ({ kind: 'trigger', text: 'myriad', event: ['attack'], effect: { targets: [], ops: [{ op: 'myriad' }], unparsed: [], status: 'auto' }, status: 'auto', keyword: true });
  function FIREBEND_TRIG(n) { const t = 'add ' + '{r}'.repeat(n); return { kind: 'trigger', text: 'firebending ' + n, event: ['attack'], effect: { targets: [], ops: [{ op: 'manaNote', text: t, until: 'end of combat' }], unparsed: [], status: 'auto', text: t }, status: 'auto' }; }
  function kwSplit(s, walk) { s = String(s).replace(/protection from ([a-z ]+?)(?:,)? and from /g, (m0, a) => `protection from ${a}&from `).replace(/&from ([a-z ]+?)(?:,)? and from /g, (m0, a) => `&from ${a}&from `);
  // Strict: every part must be a keyword, so "gains flying and gets +2/+2" never silently drops the pump
    const parts = s.split(/,? and |, /).map(x => x.trim()).filter(Boolean); const re = new RegExp(`^${KWLIST}$`); const wk = /^(?:island|swamp|forest|mountain|plains)walk$/; return parts.every(x => re.test(x) || (walk && wk.test(x))) ? parts : []; }

  // ── One clause → ops ─────────────────────────────────────
  // Every pattern runs on a clause whose targets are already @tN placeholders.
  const SUBJ = '(~|it|you|@t\\d+|that creature|that player|each opponent|each player|its controller|target player|enchanted creature|equipped creature)';
  const PATTERNS = [
    // Aggravated Assault, Relentless Assault: one more combat this turn (CR 500.8)
    // with "followed by an additional main phase" the extra combat comes with its own main phase; without it, the combat comes right after this phase (CR 500.8)
    [/^after (?:this|the) (?:main )?phase, there is an additional combat phase followed by an additional main phase$/, () => [{ op: 'extraCombat' }]],
    [/^after (?:this|the) (?:main )?phase, there is an additional combat phase$/, () => [{ op: 'extraCombat', n: 1, chain: true }]],
    [/^there(?:'s| is) an additional combat phase after this phase$/, () => [{ op: 'extraCombat', n: 1, chain: true }]],
    [/^at the beginning of each combat this turn, untap all creatures that attacked this turn$/, () => [{ op: 'untapAttackedEachCombat' }]],
    [/^after (?:this|the) (?:main )?phase, there are (two|three) additional combat phases$/, (m) => [{ op: 'extraCombat', n: num(m[1]), chain: true }]],
    // Great Train Heist: "choose target opponent. whenever a creature you control deals combat damage to that player this turn, create a tapped treasure token" (a delayed trigger, CR 603.7)
    [/^whenever a creature you control deals combat damage to (that player|@t\d+) this turn, (.+)$/, (m, ctx) => { const w = readRef(m[1], ctx); const sub = w && parseEffect(m[2], null, { evAmt: true }); return sub && sub.status === 'auto' && sub.ops.length && !(sub.targets || []).length ? [{ op: 'delayed', when: 'combatDamageBy', watch: w, ops: sub.ops }] : null; }],
    // Time Warp, Temporal Mastery, Nexus of Fate: an extra turn after this one (CR 500.7)
    [/^(?:you )?take an extra turn after this one$/, () => [{ op: 'extraTurn', to: 'you' }]],
    // Teferi, Master of Time: "take two extra turns after this one"
    [/^(?:you )?take two extra turns after this one$/, () => [{ op: 'extraTurn', to: 'you' }, { op: 'extraTurn', to: 'you' }]],
    [/^(@t\d+) takes an extra turn after this one$/, (m, ctx) => { const to = readRef(m[1], ctx); return to ? [{ op: 'extraTurn', to }] : null; }],
    // Moraug: "at the beginning of that combat, untap all creatures you control"
    [/^at the beginning of that combat, untap all creatures you control$/, () => [{ op: 'extraCombatUntap' }]],
    // planeswalker ultimates: "you get an emblem with \"creatures you control get +2/+2 and have flying.\"" (CR 114)
    [/^you get an emblem with "(.+?)\.?"$/, (m) => { const st = parseStatic(m[1]); if (st && (st.status === 'auto' || (st.status === 'none' && st.grantMana)) && st.kind === 'static') return [{ op: 'emblem', text: m[1] }];
      // an emblem with a triggered ability (CR 114.4): it works from the command zone
      if (/^(?:at|whenever|when) /.test(m[1])) { const a = analyze({ name: 'Emblem', typeLine: 'Emblem', oracle: m[1] }); if (a && a.coverage === 'full' && a.triggers.length) return [{ op: 'emblem', text: m[1] }]; }
      return null; }],
    // damage
    [new RegExp(`^(?:${SUBJ} )?deals? ${NUM} damage to (.+?)(?: and ${NUM} damage to (.+?))?(?: and (\\d+|x) damage to (.+?))?$`), (m, ctx) => {
      const src = m[1] === 'it' && ctx.last === 'ev' ? { ev: true } : m[1] && m[1] !== '~' && m[1] !== 'it' ? readRef(m[1], ctx) : { self: true };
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
    [new RegExp(`^(?:${SUBJ} )?deals? damage equal to (its|~'s|that creature's) power to (.+)$`), (m, ctx) => {
      const src = m[1] && m[1] !== '~' ? readRef(m[1], ctx) : { self: true };
      // Terror of the Peaks: "~ deals damage equal to that creature's power" is the entering creature's power
      const pw = m[2] === "that creature's" && (!m[1] || m[1] === '~') ? readRef('that creature', ctx) : m[2] === "~'s" ? { self: true } : src;
      const to = readRef(m[3], ctx); if (!to || !src || !pw) return null;
      return [{ op: 'damage', amt: { powerOf: pw }, to, src }];
    }],
    // Frontier Siege: "you may have it fight target creature you don't control"
    [/^have (@t\d+|~|it|that creature) fight (@t\d+)$/, (m, ctx) => {
      const a = readRef(m[1], ctx), b = readRef(m[2], ctx); if (!a || !b) return null;
      return [{ op: 'fight', a, b }];
    }],
    [/^(@t\d+|~|it) fights? (@t\d+|~|another target creature|up to one target creature)$/, (m, ctx) => {
      const a = readRef(m[1], ctx), b = readRef(m[2], ctx); if (!a || !b) return null;
      return [{ op: 'fight', a, b }];
    }],
    // destroy / exile / bounce
    // Cleansing Nova, Bane of Progress: "destroy all artifacts and enchantments" is one destruction of each kind (CR 701.8)
    [/^(destroy|exile) all (artifacts|creatures|enchantments|planeswalkers|lands|battles)(?:, (artifacts|creatures|enchantments|planeswalkers|lands|battles),)? and (artifacts|creatures|enchantments|planeswalkers|lands|battles)$/, (m) => [m[2], m[3], m[4]].filter(Boolean).map(k => ({ op: m[1], to: { group: { each: k.replace(/s$/, ''), adj: [] } } }))],
    [/^destroy (.+?)(?:\. (?:it|they) can't be regenerated)?$/, (m, ctx) => { const parts = m[1].split(/(?:,? and |, )(?=@t)/); const ops = []; for (const p of parts) { const r = readRef(p, ctx); if (!r) return null; ops.push({ op: 'destroy', to: r }); } return ops; }],
    [/^exile (.+?)(?: until .*)?$/, (m, ctx) => {
      if (/ until /.test(m[0]) || /top|library|hand|from your graveyard$|cards? from/.test(m[1])) return null;
      const parts = m[1].split(/ and (?=@t)/); const ops = []; for (const p of parts) { const r = readRef(p, ctx); if (!r) return null; ops.push({ op: 'exile', to: r }); } return ops;
    }],
    [/^return (.+?) to (?:its|their) owners?'s? hands?$/, (m, ctx) => { const parts = m[1].split(/ and (?=@t)/); const ops = []; for (const p of parts) { const r = readRef(p, ctx); if (!r) return null; ops.push({ op: 'bounce', to: r }); } return ops; }],
    [/^return that card to your hand$/, (m, ctx) => { const r = readRef('that card', ctx); return r ? [{ op: 'toHand', to: r }] : null; }],
    [/^return to your hand (@t\d+)$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [{ op: 'toHand', to: r }] : null; }],
    [/^return (@t\d+|~) (?:from your graveyard )?to (?:your|its owner's) hand$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [{ op: 'toHand', to: r }] : null; }],
    // Colossal Grave-Reaver: "put one of them onto the battlefield" (one of the milled creature cards)
    [/^put one of them onto the battlefield( tapped)?$/, (m, ctx) => ctx.batchEv ? [{ op: 'reanimatePick', kind: ctx.batchKind || null, tapped: !!m[1] }] : null],
    [/^put them onto the battlefield( tapped)?$/, (m, ctx) => ctx.batchEv ? [{ op: 'reanimate', to: { evBatchAny: true }, tapped: !!m[1], fromGrave: true }] : null],
    [/^return that card to the battlefield under your control( tapped)?$/, (m, ctx) => ctx.attachedEv ? [{ op: 'reanimate', to: { ev: true }, tapped: !!m[1] }] : null],
    [/^return (@t\d+) (?:from your graveyard )?to the battlefield tapped and attacking$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [{ op: 'reanimate', to: r, tapped: true, attacking: true }] : null; }],
    [/^return (@t\d+|~) (?:from your graveyard )?to the battlefield(?: under (your|its owner's) control)?( tapped)?$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [Object.assign({ op: 'reanimate', to: r, tapped: !!m[3] }, m[2] && m[2] !== 'your' ? { owner: true } : {})] : null; }],
    // Mantle of the Ancients: "return @t0 to the battlefield attached to enchanted creature" (an Aura put on the battlefield this way doesn't target, CR 303.4f)
    [/^return (@t\d+) (?:from your graveyard )?to the battlefield attached to (enchanted creature|equipped creature)$/, (m, ctx) => { const r = readRef(m[1], ctx), a = readRef(m[2], ctx); return r && a ? [{ op: 'reanimate', to: r, tapped: false, attachTo: a }] : null; }],
    // The Darkness Crystal: "put target creature card exiled with ~ onto the battlefield tapped under your control with two additional +1/+1 counters on it" (CR 122.6)
    [/^put (@t\d+) onto the battlefield( tapped)? under your control(?: with (a|an|one|two|three) (?:additional )?([+-]1\/[+-]1) counters? on it)?$/, (m, ctx) => { const r = readRef(m[1], ctx); const n = m[3] ? num(m[3]) : 0; return r ? [{ op: 'reanimate', to: r, tapped: !!m[2], enterCounter: n ? { kind: m[4], n } : null }] : null; }],
    // It That Betrays: "put that card onto the battlefield under your control" (the card the opponent sacrificed)
    [/^(you may )?put that card (?:from a graveyard )?onto the battlefield under your control( tapped)?$/, (m, ctx) => ctx.last === 'ev' ? [Object.assign({ op: 'reanimate', to: { ev: true }, tapped: !!m[2], fromGrave: true, sacTaken: true }, m[1] ? { optional: true } : {})] : null],
    [/^put (@t\d+) onto the battlefield under your control( tapped)?$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [{ op: 'reanimate', to: r, tapped: !!m[2] }] : null; }],
    // Ojer Taq: "when ~ dies, return it to the battlefield tapped and transformed under its owner's control" (CR 712.14)
    [/^return (it|~) (?:from your graveyard )?to the battlefield( tapped)?(?: and)? transformed under (your|its owner's) control$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [{ op: 'reanimate', to: r, tapped: !!m[2], transformed: true, owner: m[3] !== 'your' }] : null; }],
    [/^return (@t\d+|those cards|them|it|the chosen cards?|that card) (?:from your graveyard )?to the battlefield( tapped)?(?: under (your|its owner's|their owners?'s?) control)?$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [Object.assign({ op: 'reanimate', to: r, tapped: !!m[2] }, m[3] && m[3] !== 'your' ? { owner: true } : {})] : null; }],
    // Persist, Unearth-style returns: "... to the battlefield with a -1/-1 counter on it" (it enters with the counter)
    [/^return (@t\d+|those cards|them|it|that card) (?:from your graveyard )?to the battlefield( tapped)?(?: under (your|its owner's|their owners?'s?) control)? with (a|an|one|two|three) ([+-]1\/[+-]1|[a-z]+) counters? on (?:it|them|each of them)$/, (m, ctx) => { const r = readRef(m[1], ctx); const n = num(m[4]); return r && n ? [{ op: 'reanimate', to: r, tapped: !!m[2], owner: !!m[3] && m[3] !== 'your', withCounter: { kind: m[5], n } }] : null; }],
    [/^exile (@t\d+|each opponent|each player|that player)'s graveyard$|^exile all graveyards$|^exile all cards from (@t\d+)'s graveyard$|^exile (@t\d+)(?:'s?|') graveyards$/, (m, ctx) => { const r = m[1] || m[2] || m[3]; const who = r ? readRef(r, ctx) : { group: { each: 'player' } }; return who ? [{ op: 'exileGy', who }] : null; }],
    [new RegExp(`^untap up to ${NUM} (lands|creatures|permanents|artifacts)$`), (m, ctx) => [{ op: 'untapChoose', amt: amount(m[1], ctx), kind: m[2].replace(/s$/, '') }]],
    // manlands: "~ becomes a 4/4 white and blue Elemental creature with flying until end of turn" (CR 613.4b sets base P/T)
    [/^(?:until end of turn, )?(~|@t\d+) becomes an? (\d+|x)\/(\d+|x) ((?:[a-z]+(?:,| and)? )*?)(artifact )?creature(?: with (.+?))?(?: until end of turn)?$/, (m, ctx) => {
      let w = (m[6] || '').replace(/(?:,? and )?all creature types/, '').trim();
      // Raging Ravine: 'with "whenever this creature attacks, put a +1/+1 counter on it."' (a triggered ability it has until end of turn)
      let trigs = null;
      { const q = /^"([^"]+?)\.?"$/.exec(w); if (q) { const qa = analyze({ name: 'Granted', typeLine: 'Creature', oracle: q[1].replace(/~/g, 'this creature').replace(/^./, ch => ch.toUpperCase()) + '.' }); if (!qa || qa.triggers.length !== 1 || qa.activated.length || qa.statics.length || qa.triggers[0].status !== 'auto') return null; trigs = qa.triggers; w = ''; } }
      const kws = w ? kwSplit(w) : [];
      if (w && kws.length !== w.split(/,? and |, /).filter(Boolean).length) return null;
      const to = m[1] === '~' ? { self: true } : readRef(m[1], ctx); if (!to) return null;
      const pt = (v) => v === 'x' ? { x: 1 } : +v;
      // its creature types ("an Elemental creature"); its colors are the words before them
      const subs = (m[4] || '').replace(/,| and /g, ' ').split(/\s+/).filter(w => w && !/^(white|blue|black|red|green|colorless|legendary)$/.test(w));
      const cols = (m[4] || '').replace(/,| and /g, ' ').split(/\s+/).filter(w => COLORS[w] && w !== 'colorless').map(w => COLORS[w]).join('');
      return [Object.assign({ op: 'animate', to, p: pt(m[2]), t: pt(m[3]), kws, artifact: !!m[5] }, subs.length ? { subs } : {}, trigs ? { trigs } : {}, cols ? { colors: cols } : {})];
    }],
    [/^extra land drop (\d)$/, (m) => [{ op: 'extraLand', n: +m[1] }]],
    [/^wheel (greatest|\d+)$/, (m) => [{ op: 'wheel', n: m[1] === 'greatest' ? 'greatest' : +m[1] }]],
    // Dark Deal: "each player discards all the cards in their hand, then draws that many cards minus one"
    // Glimpse the Impossible: the cards it exiled that are still in exile at the next end step go to the graveyard, then a token for each
    [/^exiledstill graveyard tokens (a .+? token(?: with .+?)?) each$/, (m, ctx) => {
      const tm = /^(a .+? token)(?: with (.+))?$/.exec(m[1]); const r = tm && readTokens(tm[1], tm[2]); if (!r || !r.def || r.amt !== 1) return null;
      ctx.last = 'created';
      return [{ op: 'delayed', when: 'nextEnd', ops: [{ op: 'exiledStill', dest: 'graveyard', then: [{ op: 'tokens', def: r.def, tapped: !!r.tapped, amt: { evAmt: true } }] }] }];
    }],
    // Dragonhawk, Fate's Tempest: 2 damage to each opponent for each of those cards still exiled at your next end step
    [/^at the beginning of your next end step, ~ deals (\d+) damage to each opponent for each of those cards that (?:are|remain) (?:still )?exiled$/, (m) => [{ op: 'delayed', when: 'yourEnd', ops: [{ op: 'exiledStill', then: [{ op: 'damage', amt: { evAmt: true, mul: +m[1] }, to: { group: { each: 'opponent' } }, src: { self: true } }] }] }]],
    [/^wheel may (\d+)$/, (m) => [{ op: 'wheel', n: +m[1], may: true }]],   // Will of the Jeskai: each player may
    [/^wheel same(?: (minus|plus))?$/, (m) => [{ op: 'wheel', n: 'same', delta: m[1] === 'minus' ? -1 : m[1] === 'plus' ? 1 : 0 }]],
    [/^wheel shuffle$/, () => [{ op: 'wheel', n: 'same', delta: 0, shuffle: true }]],   // Winds of Change
    // Thornbite Staff: "you may attach ~ to it" (it: the creature that entered)
    [/^attach ~ to (?:it|that creature)$/, (m, ctx) => ctx.last === 'ev' || ctx.evOrSelf ? [{ op: 'attach', src: { self: true }, to: { ev: true } }] : null],
    // Thieving Skydiver: "attach it to ~" (it: the artifact it targeted)
    [/^attach (?:it|that equipment) to ~$/, (m, ctx) => /^T\d+$/.test(ctx.last || '') ? [{ op: 'attach', src: { t: +ctx.last.slice(1) }, to: { self: true } }] : null],
    [/^attach (~|it|that equipment|that aura|@t\d+) to (@t\d+)$/, (m, ctx) => { const a = /^that /.test(m[1]) ? { ev: true } : m[1] === 'it' ? (ctx.last === 'ev' ? { ev: true } : { self: true }) : readRef(m[1], ctx); const b = readRef(m[2], ctx); return a && b ? [{ op: 'attach', src: a, to: b }] : null; }],
    // Kediss: "it deals that much damage to each other opponent" (the creature that dealt the combat damage)
    [/^(?:it|that creature) deals that much damage to each other opponent$/, () => [{ op: 'damage', amt: { evAmt: true }, to: { oppsButDamaged: true }, src: { ev: true } }]],
    // Balefire Dragon: "it deals that much damage to each creature that player controls"
    [/^(?:it|~) deals that much damage to each creature that player controls$/, () => [{ op: 'damage', amt: { evAmt: true }, to: { damagedCreatures: true } }]],
    // Steel Hellkite: "destroy each nonland permanent with mana value x whose controller was dealt combat damage by ~ this turn"
    // Blast Zone: "destroy each nonland permanent with mana value equal to the number of charge counters on ~"
    [/^destroy each nonland permanent with mana value equal to the number of ([a-z+\-\/0-9]+) counters on ~$/, (m) => [{ op: 'destroy', to: { mvEqSelfCounters: m[1] } }]],
    [/^destroy each nonland permanent with mana value x whose controller was dealt combat damage by ~ this turn$/, () => [{ op: 'destroy', to: { hellkiteX: true } }]],
    // Azorius Charm: "on top or bottom of its owner's library" (the caster picks)
    [/^put (@t\d+) on (?:the )?top or (?:the )?bottom of (?:its|their) owner's library$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [{ op: 'tuck', to: r, choose: true }] : null; }],
    [/^put (@t\d+|~|it) on (top|the bottom) of (?:(?:its|their) owner's|their owners'|your) librar(?:y|ies)(?: in any order)?$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [{ op: 'tuck', to: r, bottom: m[2] !== 'top' }] : null; }],
    // Ardenn, Intrepid Archaeologist: move any of your Auras and Equipment onto one permanent or player
    [/^(?:you may )?attach any number of auras and equipment you control to (@t\d+)$/, (m, ctx) => { const to = readRef(m[1], ctx); return to ? [{ op: 'attachMany', to }] : null; }],
    // Retreat to Coralhelm: "you may tap or untap target creature" (the controller chooses as it resolves)
    [/^(?:you may )?tap or untap (@t\d+)$/, (m, ctx) => { const to = readRef(m[1], ctx); return to ? [{ op: 'tapOrUntap', to }] : null; }],
    // Nissa, Who Shakes the World: "it becomes a 0/0 elemental creature with vigilance and haste that's still a land" (no duration, CR 611.2a)
    [/^(it|@t\d+) becomes an? (\d+)\/(\d+) ([a-z]+) creature with ([a-z ,]+?) that's still a land$/, (m, ctx) => { const to = readRef(m[1], ctx); const kws = kwSplit(m[5]); return to && kws.length ? [{ op: 'animatePerm', to, p: +m[2], t: +m[3], artifact: false, subs: [m[4]], kws }] : null; }],
    // Praetor's Grasp: you search another player's library; the card is exiled face down (CR 701.19)
    [/^search (@t\d+)'s library for (?:a|an) (.+?) and-exile-face-down$/, (m, ctx) => { const who = readRef(m[1], ctx); const f = searchFilter(m[2]); if (!who || !f) return null; ctx.last = 'exiled'; ctx.graspWho = who; return [Object.assign({ op: 'graspSearch', who }, f)]; }],
    [/^(?:then )?that player shuffles$/, (m, ctx) => ctx.graspWho ? [{ op: 'shuffle', who: ctx.graspWho }] : null],
    // Hoarding Broodlord, Praetor's Grasp: "for as long as that card remains exiled, you may (look at it and you may) play it" (CR 611.2)
    [/^for as long as (?:that card|it|the exiled card) remains exiled, you may (?:look at it and you may )?play it$/, (m, ctx) => ctx.last === 'exiled' ? [{ op: 'playExiled', forever: true }] : null],
    // The Scarab God: "create a token that's a copy of it, except it's a 4/4 black zombie" (CR 707.9b)
    [/^create a token that's a copy of (@t\d+|it|~), except it's an? (\d+)\/(\d+) (white|blue|black|red|green) ([a-z]+)$/, (m, ctx) => { const to = readRef(m[1], ctx); if (!to) return null; ctx.last = 'created'; return [{ op: 'copyToken', to, amt: { n: 1 }, setPT: { p: +m[2], t: +m[3] }, colors: COLORS[m[4]], subs: [m[5]] }]; }],
    // Vaultborn Tyrant: "except it's an artifact" (in addition to its other types, CR 707.9b)
    // Wedding Ring: "target opponent creates a token that's a copy of it" (the token is that player's)
    [/^(@t\d+) creates a token that's a copy of (it|~)$/, (m, ctx) => { const who = readRef(m[1], ctx); return who ? [{ op: 'copyToken', to: { self: true }, amt: { n: 1 }, who }] : null; }],
    [/^create a token that's a copy of (@t\d+|it|~), except it's an artifact$/, (m, ctx) => { const to = readRef(m[1], ctx); if (!to) return null; ctx.last = 'created'; return [{ op: 'copyToken', to, amt: { n: 1 }, addTypes: ['artifact'] }]; }],
    [/^(?:@t\d+'s owner|its owner) puts it on (?:the )?(top|bottom) of (?:their|its) library$/, (m, ctx) => ctx.last ? [{ op: 'tuck', to: { t: +ctx.last.slice(1) }, bottom: m[1] !== 'top' }] : null],
    // Repulsive Mutation: "unless its controller pays mana equal to the greatest power among creatures you control" (counted on resolution)
    [/^counter (@t\d+) unless its controller pays mana equal to (.+)$/, (m, ctx) => { const r = readRef(m[1], ctx); const n = readCount(m[2], ctx); return r && n ? [{ op: 'counter', to: r, unless: { amt: n } }] : null; }],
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
    // "those creatures gain flying until your next turn" (Elspeth, Storm Slayer): keywords that last until the controller's next turn begins
    [/^(?!you )(.+?) (?:gains?|have) ([a-z ,]+?) until your next turn$/, (m, ctx) => { const to = readRef(m[1], ctx); const kws = kwSplit(m[2]); return to && kws.length ? [{ op: 'pump', to, p: 0, t: 0, kws, untilNext: true }] : null; }],
    [new RegExp(`^(.+?) gains? (.+?) until end of turn$`), (m, ctx) => { const to = readRef(m[1], ctx); const kws = kwSplit(m[2]); return to && kws.length ? [{ op: 'pump', to, p: 0, t: 0, kws }] : null; }],
    // cards
    [new RegExp(`^(?:you )?draws? ${NUM} cards?$`), (m, ctx) => [{ op: 'draw', who: { you: true }, amt: amount(m[1], ctx) }]],
    // Hydroid Krasis: "you gain half x life and draw half x cards. round down each time"
    [/^gain-draw-half-x down$/, (m, ctx) => { ctx.x = true; return [{ op: 'gainLife', who: { you: true }, amt: { x: true, half: 'down' } }, { op: 'draw', who: { you: true }, amt: { x: true, half: 'down' } }]; }],
    // Fraying Sanity: "enchanted player mills x cards, where x is the number of cards put into their graveyard from anywhere this turn"
    [/^enchanted player mills x cards, where x is the number of cards put into their graveyard from anywhere this turn$/, () => [{ op: 'mill', who: { cursedPlayer: true }, amt: { gyInTurnCursed: true } }]],
    // Farmer Cotton: "create x 1/1 white halfling creature tokens and x food tokens"
    [/^create x (.+? tokens?) and x (.+? tokens?)$/, (m, ctx) => { const a = parseEffect('create x ' + m[1]), b = parseEffect('create x ' + m[2]); if (![a, b].every(e => e && e.ops.length && !(e.unparsed && e.unparsed.length) && e.ops.every(o => o.amt && o.amt.x))) return null; ctx.x = true; return a.ops.concat(b.ops); }],
    // The Goose Mother: "create half x food tokens, rounded up"
    [/^create half x (.+?), rounded (down|up)$/, (m, ctx) => { const sub = parseEffect('create x ' + m[1]); if (!sub || !sub.ops.length || (sub.unparsed && sub.unparsed.length) || !sub.ops.every(o => o.amt && o.amt.x)) return null; ctx.x = true; return sub.ops.map(o => Object.assign({}, o, { amt: Object.assign({}, o.amt, { half: m[2] }) })); }],
    // Wan Shi Tong, Librarian: "draw half x cards, rounded down"
    [/^(?:you )?draw half x cards, rounded (down|up)$/, (m, ctx) => { ctx.x = true; return [{ op: 'draw', who: { you: true }, amt: { x: true, half: m[1] } }]; }],
    [new RegExp(`^(@t\\d+|each player|each opponent|an opponent|that player|its controller) (?:may )?draws? up to ${NUM} cards?$`), (m, ctx) => { const w = readRef(m[1], ctx); return w ? [{ op: 'draw', who: w, amt: amount(m[2], ctx), upTo: true }] : null; }],
    [/^(?:you )?draw cards equal to the result$/, (m, ctx) => ctx.rolled ? [{ op: 'draw', who: { you: true }, amt: { roll: true } }] : null],
    [/^(?:you )?draw cards equal to (.+)$/, (m, ctx) => { const a = readCount(m[1], ctx); return a ? [{ op: 'draw', who: { you: true }, amt: a }] : null; }],
    [new RegExp(`^(@t\\d+|each player|each opponent|an opponent|that player|its controller) draws? ${NUM} cards?$`), (m, ctx) => { const w = readRef(m[1], ctx); return w ? [{ op: 'draw', who: w, amt: amount(m[2], ctx) }] : null; }],
    [new RegExp(`^(?:you )?draws? ${NUM} cards?, then discards? ${NUM} cards?$`), (m, ctx) => [{ op: 'draw', who: { you: true }, amt: amount(m[1], ctx) }, { op: 'discard', who: { you: true }, amt: amount(m[2], ctx) }]],
    [new RegExp(`^(?:you )?discards? ${NUM} cards?, then draws? ${NUM} cards?$`), (m, ctx) => [{ op: 'discard', who: { you: true }, amt: amount(m[1], ctx) }, { op: 'draw', who: { you: true }, amt: amount(m[2], ctx) }]],
    // Syphon Mind: the others each discard one, you draw one for each card that was discarded
    [/^syphon mind$/, () => [{ op: 'syphon' }]],
    // Secret Rendezvous: "you and target opponent each draw three cards"
    [new RegExp(`^you and (@t\\d+) each draw ${NUM} cards?$`), (m, ctx) => { const w = readRef(m[1], ctx); const a = amount(m[2], ctx); return w && a ? [{ op: 'draw', who: { you: true }, amt: a }, { op: 'draw', who: w, amt: a }] : null; }],
    // Reconnaissance, Maze of Ith-style: "remove target attacking creature you control from combat and untap it" (CR 506.4)
    // Smuggler's Share: per-opponent counts of what happened this turn
    [/^draw a card for each opponent who drew (two|three|\d+) or more cards this turn$/, (m) => [{ op: 'draw', who: { you: true }, amt: { oppsDrewMin: num(m[1]) } }]],
    [/^create a (treasure|clue|food) token for each opponent who had (two|three|\d+) or more lands enter the battlefield under their control this turn$/, (m) => [{ op: 'tokens', named: m[1][0].toUpperCase() + m[1].slice(1), tapped: false, amt: { oppsLandsMin: num(m[2]) } }]],
    // Replicating Ring: "remove all night counters from ~"
    [/^remove all ([+-]1\/[+-]1|[a-z]+) counters from (@t\d+|it|that creature|~)$/, (m, ctx) => { const to = readRef(m[2], ctx); return to ? [{ op: 'removeCounters', to, kind: m[1], amt: { n: 1000 } }] : null; }],
    [new RegExp(`^remove (up to )?${NUM} counters? from (@t\\d+|it|that creature|~)$`), (m, ctx) => { const to = readRef(m[3], ctx); return to ? [{ op: 'removeCounters', to, amt: amount(m[2], ctx), upTo: !!m[1] }] : null; }],
    // Dark Depths: "remove an ice counter from ~" names the kind
    [new RegExp(`^remove (up to )?${NUM} ([+\\-]1\\/[+\\-]1|[a-z]+) counters? from (@t\\d+|it|that creature|~)$`), (m, ctx) => { if (/^(?:more|of|all)$/.test(m[3])) return null; const to = readRef(m[4], ctx); return to ? [{ op: 'removeCounters', to, amt: amount(m[2], ctx), upTo: !!m[1], kind: m[3] }] : null; }],
    [/^remove (@t\d+|it|that creature) from combat(?: and untap (?:it|that creature))?$/, (m, ctx) => { const to = readRef(m[1], ctx); if (!to) return null; const out = [{ op: 'removeFromCombat', to }]; if (/ and untap /.test(m[0])) out.push({ op: 'untap', to }); return out; }],
    // Liquimetal Torque, Liquimetal Coating: "target nonland permanent becomes an artifact in addition to its other types until end of turn"
    [/^(it|that creature|that permanent|@t\d+) becomes? an? (artifact|enchantment|creature|land) in addition to its other types( until end of turn)?$/, (m, ctx) => { const to = readRef(m[1], ctx); return to ? [{ op: 'addType', to, type: m[2][0].toUpperCase() + m[2].slice(1), eot: !!m[3] }] : null; }],
    // Breach the Multiverse
    [/^nantuko-copy ((?:\{[^}]+\})+)\|(create .+)$/, (m) => { const e = parseEffect(m[2]); return e && e.status === 'auto' && e.ops.length === 1 ? [{ op: 'attachedCopyOr', cost: m[1], orElse: e.ops }] : null; }],
    [/^chain-copy land$/, () => [{ op: 'chainCopy', sac: 'land' }]],
    [/^tempt-search ([a-z]+)$/, (m) => [{ op: 'temptSearch', filter: m[1] }]],
    [/^tempt-bunnies$/, () => [{ op: 'temptBunnies' }]],
    [/^beseech (\d+)$/, (m) => [{ op: 'beseech', mvMax: +m[1] }]],
    [/^mizzix (@t\d+)$/, (m, ctx) => { const to = readRef(m[1], ctx); return to ? [{ op: 'mizzix', to }] : null; }],
    [/^mizzix each instant or sorcery card from your graveyard$/, () => [{ op: 'mizzix', each: true }]],
    [/^reanimate-one-per-graveyard (creature or planeswalker|creature|artifact or creature|permanent)$/, (m) => [{ op: 'eachGyReanimate', kind: m[1] }]],
    [/^(?:then )?each creature you control becomes an? ([a-z]+) in addition to its other types$/, (m) => /^(?:artifact|creature|enchantment|land|planeswalker)$/.test(m[1]) ? null : [{ op: 'addSubtype', to: { group: { each: 'creature', ctrl: 'you', adj: [] } }, sub: m[1][0].toUpperCase() + m[1].slice(1) }]],
    [/^(it|that creature|@t\d+)(?:'s| is| becomes) an? ([a-z]+) in addition to its other types$/, (m, ctx) => { const to = readRef(m[1], ctx); return to && !/^(?:artifact|creature|enchantment|land|planeswalker)$/.test(m[2]) ? [{ op: 'addSubtype', to, sub: m[2][0].toUpperCase() + m[2].slice(1) }] : null; }],
    // Liliana, Death's Majesty: "that creature is a black zombie in addition to its other colors and types"
    [/^(it|that creature|@t\d+)(?:'s| is| becomes) an? (white|blue|black|red|green) ([a-z]+) in addition to its other colors and types$/, (m, ctx) => { const to = readRef(m[1], ctx); const L = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' }; return to && !/^(?:artifact|creature|enchantment|land|planeswalker)$/.test(m[3]) ? [{ op: 'addSubtype', to, sub: m[3][0].toUpperCase() + m[3].slice(1), color: L[m[2]] }] : null; }],
    // Tataru Taru: you draw, then the targeted opponent chooses whether to draw
    [/^you draw a card and (@t\d+) may draw a card$/, (m, ctx) => { const w = readRef(m[1], ctx); return w ? [{ op: 'draw', who: { you: true }, amt: 1 }, { op: 'draw', who: w, amt: 1, may: true }] : null; }],
    // "discard a land card", "discard an artifact or creature card": a card of that type
    [/^(?:you )?discards? (a|an|one) (land|creature|artifact|enchantment|instant|sorcery|nonland|legendary|instant or sorcery|artifact or creature|creature or land) card$/, (m) => [{ op: 'discard', who: { you: true }, amt: { n: 1 }, random: false, kind: m[2] }]],
    [new RegExp(`^discards? ${NUM} cards?( at random)?$`), (m, ctx) => [{ op: 'discard', who: { you: true }, amt: amount(m[1], ctx), random: !!m[2] }]],
    [new RegExp(`^(?:you )?put ${NUM} cards? from your hand on top of your library(?: in any order)?$`), (m, ctx) => [{ op: 'putBack', amt: amount(m[1], ctx) }]],
    [new RegExp(`^(?:you )?put ${NUM} cards? from your hand on the bottom of your library(?: in any order)?$`), (m, ctx) => [{ op: 'putBack', amt: amount(m[1], ctx), bottom: true }]],
    [/^regenerate (~|@t\d+|it|enchanted creature|equipped creature|each creature you control)$/, (m, ctx) => { const to = readRef(m[1], ctx); return to ? [{ op: 'regen', to }] : null; }],
    [new RegExp(`^(@t\\d+|each player|each opponent|an opponent|that player|you) discards? ${NUM} cards?( at random)?$`), (m, ctx) => { const w = readRef(m[1], ctx); return w ? [{ op: 'discard', who: w, amt: amount(m[2], ctx), random: !!m[3] }] : null; }],
    [new RegExp(`^(@t\\d+|each player|each opponent|an opponent|that player|you|that permanent's controller|its controller) mills? ${NUM} cards?$`), (m, ctx) => { const w = readRef(m[1], ctx); return w ? [{ op: 'mill', who: w, amt: amount(m[2], ctx) }] : null; }],
    [new RegExp(`^mill ${NUM} cards?$`), (m, ctx) => [{ op: 'mill', who: { you: true }, amt: amount(m[1], ctx) }]],
    // Maddening Cacophony: "each opponent mills half their library, rounded up"
    // Singularity Rupture: "... each mill half their library, rounded down"
    [/^(@t\d+|each player|each opponent|that player|target player|target opponent) mills? half (?:of )?their library, rounded (up|down)$/, (m, ctx) => { const w = readRef(m[1], ctx); return w ? [{ op: 'mill', who: w, amt: m[2] === 'down' ? { halfLib: true, down: true } : { halfLib: true } }] : null; }],
    // Altar of Dementia
    // Drown in Dreams: "target player mills twice x cards"
    [/^(@t\d+|you|each opponent|that player) mills? twice x cards$/, (m, ctx) => { const w = readRef(m[1], ctx); ctx.x = true; return w ? [{ op: 'mill', who: w, amt: { x: true, mul: 2 } }] : null; }],
    [/^(@t\d+|you|each opponent|that player) mills? cards equal to (.+)$/, (m, ctx) => { const w = readRef(m[1], ctx), a = readCount(m[2], ctx); return w && a ? [{ op: 'mill', who: w, amt: a }] : null; }],
    // Sanguine Bond, Exquisite Blood: "that much" is the life the event gained or lost
    // Old Gnawbone: "create that many Treasure tokens" (as much as the trigger counted)
    [/^put that many ([a-z+\-/0-9]+) counters on ~$/, (m, ctx) => ctx.evAmt ? [{ op: 'counters', to: { self: true }, kind: m[1], amt: { evAmt: true } }] : null],
    [/^(?:you )?draw that many cards$/, (m, ctx) => ctx.evAmt ? [{ op: 'draw', who: { you: true }, amt: { evAmt: true } }] : null],
    // Pest Infestation: "create twice x ..." is two batches of x
    [/^create twice (x|that many) (.+)$/, (m, ctx) => { const ops = subOps('create ' + m[1] + ' ' + m[2], ctx); return ops && ops.length === 1 && ops[0].op === 'tokens' ? [ops[0], Object.assign({}, ops[0])] : null; }],
    // Urza's Bauble: "look at a card at random in target player's hand"
    [/^look at a card at random in (@t\d+)'s hand$/, (m, ctx) => { const w = readRef(m[1], ctx); return w ? [{ op: 'revealHand', who: w, look: true, random: true }] : null; }],
    // Brokers Ascendancy: "put a +1/+1 counter on each creature you control and a loyalty counter on each planeswalker you control"
    [/^put a \+1\/\+1 counter on each creature you control and a loyalty counter on each planeswalker you control$/, () => [{ op: 'counters', to: { group: { each: 'creature', adj: [], ctrl: 'you' } }, kind: '+1/+1', amt: { n: 1 } }, { op: 'counters', to: { group: { each: 'planeswalker', adj: [], ctrl: 'you' } }, kind: 'loyalty', amt: { n: 1 } }]],
    // Hornet Nest: "create that many 1/1 green insect creature tokens with flying and deathtouch"
    [/^create that many (.+?) tokens?(?: with (.+))?$/, (m, ctx) => { if (!ctx.evAmt) return null; const r = readTokens('a ' + m[1] + ' token', m[2]); if (!r || r.ptX) return null; const o = { op: 'tokens', amt: { evAmt: true }, tapped: !!r.tapped }; if (r.named) o.named = r.named; else o.def = r.def; return [o]; }],
    // Allosaurus Shepherd: "until end of turn, each elf creature you control has base power and toughness 5/5 and becomes a dinosaur in addition to its other creature types"
    [/^(?:until end of turn, )?each ([a-z]+) creature you control has base (?:pt|power and toughness) (\d+)\/(\d+)(?: and becomes an? ([a-z]+) in addition to its other creature types)?(?: until end of turn)?$/, (m) => [Object.assign({ op: 'basePTAll', amt: { n: +m[2] }, amtT: { n: +m[3] }, sub: m[1] }, m[4] ? { addSub: m[4][0].toUpperCase() + m[4].slice(1) } : {})]],
    // Gingerbrute: "~ can't be blocked this turn except by creatures with haste"
    [/^~ can't be blocked this turn except by creatures with haste$/, () => [{ op: 'flagEOT', to: { self: true }, flag: 'blockOnlyHaste' }]],
    // Druid Class: "target land you control becomes a creature with haste and 'this creature's power and toughness are each equal to the number of lands you control.' it's still a land" (no duration: until it leaves, CR 611.2a)
    [/^(@t\d+) becomes a creature with haste and "~'s power and toughness are each equal to the number of lands you control\.?"\.? it's still a land$/, (m, ctx) => { const to = readRef(m[1], ctx); return to ? [{ op: 'animatePerm', to, p: 0, t: 0, artifact: false, landsPT: true }] : null; }],
    // Sword of Truth and Justice: "put a +1/+1 counter on a creature you control" (chosen as it resolves, not targeted)
    [/^put an? ([+\-]1\/[+\-]1|shield|stun|indestructible|deathtouch|flying|lifelink|trample|vigilance|menace|reach|first strike|hexproof) counter on a creature you control$/, (m, ctx) => { if (ctx) ctx.last = 'found'; return [{ op: 'counterOwn', kind: m[1], among: 'creature' }]; }],
    // Breena, the Demagogue: "put two +1/+1 counters on a creature you control"
    [/^put (two|three|four|five) ([+\-]1\/[+\-]1) counters on a creature you control$/, (m, ctx) => { if (ctx) ctx.last = 'found'; return [{ op: 'counterOwn', kind: m[2], among: 'creature', n: { two: 2, three: 3, four: 4, five: 5 }[m[1]] }]; }],
    // Mirror Entity: "until end of turn, creatures you control have base power and toughness X/X"
    [/^(?:until end of turn, )?creatures you control have base pt (x|\d+)\/(x|\d+)(?: until end of turn)?$/, (m, ctx) => m[1] === m[2] ? [{ op: 'basePTAll', amt: amount(m[1], ctx) }] : null],
    [/^(you|@t\d+|each opponent|each player|that player) mills? that many cards$/, (m, ctx) => { if (!ctx.evAmt) return null; const w = readRef(m[1], ctx); return w ? [{ op: 'mill', who: w, amt: { evAmt: true } }] : null; }],
    [/^(you|@t\d+|each opponent|that player) (gains?|loses?) that much life$/, (m, ctx) => { if (!ctx.evAmt) return null; const w = readRef(m[1], ctx); return w ? [{ op: /gain/.test(m[2]) ? 'gainLife' : 'loseLife', who: w, amt: { evAmt: true } }] : null; }],
    [new RegExp(`^scry ${NUM}$`), (m, ctx) => [{ op: 'scry', amt: amount(m[1], ctx) }]],
    // Kozilek's Command: "target player scries x and then draws a card"
    [new RegExp(`^(@t\\d+|that player) scries ${NUM}$`), (m, ctx) => { const who = readRef(m[1], ctx); return who ? [{ op: 'scry', who, amt: amount(m[2], ctx) }] : null; }],
    [new RegExp(`^(@t\\d+|that player) scrydraw ${NUM}$`), (m, ctx) => { const who = readRef(m[1], ctx); return who ? [{ op: 'scry', who, amt: amount(m[2], ctx), thenDraw: 1 }] : null; }],
    // Twinferno: a delayed trigger on your next instant or sorcery spell this turn (CR 603.7)
    [/^when you (?:cast your next|next cast an) instant or sorcery spell this turn, copy that spell$/, () => [{ op: 'nextSpellCopy', is: ['instant', 'sorcery'] }]],   // Sword of Wealth and Power: "when you next cast an ..."
    [new RegExp(`^surveil ${NUM}$`), (m, ctx) => [{ op: 'surveil', amt: amount(m[1], ctx) }]],
    // life
    // Heliod's Intervention: "target player gains twice x life"
    [/^(you|@t\d+|that player|each opponent) (gains?|loses?) twice x life$/, (m, ctx) => { const w = readRef(m[1], ctx); ctx.x = true; return w ? [{ op: /gain/.test(m[2]) ? 'gainLife' : 'loseLife', who: w, amt: { x: true, mul: 2 } }] : null; }],
    [new RegExp(`^(you|@t\\d+|each player|each opponent|that player|defending player|its controller|enchanted creature's controller|that creature's controller) (gains?|loses?) ${NUM} life$`), (m, ctx) => { const w = readRef(m[1], ctx); return w ? [{ op: /gain/.test(m[2]) ? 'gainLife' : 'loseLife', who: w, amt: amount(m[3], ctx) }] : null; }],
    [/^(you|its controller|that player|that creature's controller|that permanent's controller|@t\d+) gains? life equal to (?:its|that creature's|the exiled creature's) (power|toughness)$/, (m, ctx) => { const w = readRef(m[1], ctx); return w && ctx.last ? [{ op: 'gainLife', who: w, amt: { [m[2] + 'Of']: ctx.last === 'ev' ? { ev: true } : ctx.last === 'self' ? { self: true } : { t: +ctx.last.slice(1) } } }] : null; }],
    // poison counters on players (CR 122.1f): "each opponent gets two poison counters", Etali: "they get that many poison counters"
    [new RegExp(`^(you|@t\\d+|each player|each opponent|that player|defending player|they|its controller) gets? (${NUM}|that many) poison counters?$`), (m, ctx) => { const w = readRef(m[1] === 'they' ? 'that player' : m[1], ctx); const a = m[2] === 'that many' ? (ctx.evAmt ? { evAmt: true } : null) : amount(m[2], ctx); return w && a ? [{ op: 'poison', who: w, amt: a }] : null; }],
    // Painful Quandary, Torment-style punishers: "loses N life unless they discard a card / sacrifice a ..."
    [/^(each opponent|each player|@t\d+|that player) loses (\w+) life unless (?:they|that player) (?:(sacrifices? an? (nonland permanent|creature|permanent|artifact|enchantment|land)(?: of their choice)?)(?: or )?)?(discards? (a card|two cards|three cards))?$/, (m, ctx) => { if (!m[3] && !m[5]) return null; const w = readRef(m[1], ctx); const a = amount(m[2], ctx); return w && a && typeof a.n === 'number' ? [Object.assign({ op: 'punish', who: w, life: a.n, sacKind: m[4] || null, discard: !!m[5] }, m[6] && m[6] !== 'a card' ? { discardN: num(m[6].split(' ')[0]) } : {})] : null; }],
    [/^(each opponent|@t\d+|that player|that creature's controller) loses (\w+) life and you gain (\w+) life$/, (m, ctx) => { const w = readRef(m[1], ctx); const a = amount(m[2], ctx), b = amount(m[3], ctx); return w && a && b ? [{ op: 'loseLife', who: w, amt: a }, { op: 'gainLife', who: { you: true }, amt: b }] : null; }],
    [/^(?:~ )?deals damage equal to the sacrificed creature's power to (.+)$/, (m, ctx) => { const to = readRef(m[1], ctx); return to ? [{ op: 'damage', amt: { sacrificedPower: true }, to, src: { self: true } }] : null; }],
    [/^(you|its controller|@t\d+|that player) (gains?|loses?) life equal to (?:its|that permanent's|that card's|that creature's|the exiled card's|the exiled permanent's|the destroyed creature's|that spell's|the sacrificed creature's) mana value$/, (m, ctx) => { const w = readRef(m[1], ctx); const of = ctx.last && ctx.last !== 'self' && ctx.last[0] === 'T' ? { t: +ctx.last.slice(1) } : null; return w && of ? [{ op: /gain/.test(m[2]) ? 'gainLife' : 'loseLife', who: w, amt: { mvOf: of } }] : null; }],
    [/^(you|its controller|@t\d+|that player|each opponent) (gains?|loses?) life equal to (.+)$/, (m, ctx) => { const w = readRef(m[1], ctx); const a = readCount(m[3], ctx); return w && a ? [{ op: /gain/.test(m[2]) ? 'gainLife' : 'loseLife', who: w, amt: a }] : null; }],
    // Sword of War and Peace: "deals damage to that player equal to the number of cards in their hand"
    [/^(?:~ )?deals damage to (that player|@t\d+|each opponent) equal to (the number of .+?)$/, (m, ctx) => { const to = readRef(m[1], ctx); const a = to && readCount(m[2], ctx); return a ? [{ op: 'damage', amt: a, to, src: { self: true } }] : null; }],
    // Generous Plunderer: "it deals damage to defending player equal to the number of artifacts they control"
    [/^(?:~|it) deals damage to defending player equal to the number of (artifacts|creatures|lands|enchantments|permanents) they control$/, (m, ctx) => ctx.defending ? [{ op: 'damage', amt: { permsOf: { defending: true }, kind: m[1].replace(/s$/, '') }, to: { defending: true }, src: { self: true } }] : null],
    [/^(?:~ )?deals damage equal to ((?:twice )?the number of .+?|~'s power|the greatest power among .+?|the total mana value of .+?|that spell's mana value) to (.+)$/, (m, ctx) => { const a = readCount(m[1], ctx); const to = readRef(m[2], ctx); return a && to ? [{ op: 'damage', amt: a, to, src: { self: true } }] : null; }],
    // Call Forth the Tempest: "~ deals damage to each creature your opponents control equal to ..."
    [/^(?:~ )?deals damage to (each [^,]+?) equal to (.+)$/, (m, ctx) => { const a = readCount(m[2], ctx); const to = readRef(m[1], ctx); return a && to && to.group ? [{ op: 'damage', amt: a, to, src: { self: true } }] : null; }],
    [/^you gain life equal to the damage dealt this way$/, (m, ctx) => [{ op: 'gainLife', who: { you: true }, amt: { lastDamage: true } }]],
    // Thoughtseize, Duress: "@t0 reveals their hand. you choose a nonland card from it. that player discards that card"
    // "reveal cards from the top of your library until you reveal a creature card. put that card into your hand and the rest on the bottom of your library in a random order" (CR 701.20)
    [/^reveal cards from the top of your library until you reveal (?:a|an) (nonland|basic land|land|creature|noncreature|artifact|enchantment|instant|sorcery|planeswalker|legendary|instant or sorcery|artifact or creature|creature or planeswalker|nonland, nonlegendary|noncreature, nonland) card$/, (m, ctx) => { const op = { op: 'revealUntil', spec: m[1].replace(/, /, ' ') }; ctx._until = op; return [op]; }],
    // prepare: "this creature becomes prepared", "target creature becomes unprepared" (only a creature with a prepare spell can become prepared)
    [/^(~|it|that creature|@t\d+) becomes (prepared|unprepared)$/, (m, ctx) => { const to = readRef(m[1], ctx); return to ? [{ op: 'prepare', to, un: m[2] === 'unprepared' }] : null; }],
    // Nissa, Resurgent Animist: "reveal cards from the top of your library until you reveal an elf or elemental card" (creature types)
    [/^reveal cards from the top of your library until you reveal (?:a|an) ([a-z]+ or [a-z]+) card$/, (m, ctx) => { const op = { op: 'revealUntil', spec: m[1] }; ctx._until = op; return [op]; }],
    // Open the Way: "reveal cards from the top of your library until you reveal x land cards"
    [new RegExp(`^reveal cards from the top of your library until you reveal ${NUM} (nonland|land|creature|noncreature|artifact|enchantment|instant|sorcery) cards$`), (m, ctx) => { const a = amount(m[1], ctx); if (!a) return null; const op = { op: 'revealUntil', spec: m[2], count: a }; ctx._until = op; return [op]; }],
    [/^x can't be greater than the number of players in the game$/, (m, ctx) => { ctx._xCapPlayers = true; return []; }],
    [/^put those (land|creature|artifact|enchantment|nonland) cards (into your hand|onto the battlefield(?: tapped)?)$/, (m, ctx) => { const u = ctx._until; if (!u || u.dest || !u.count) return null; u.dest = /hand/.test(m[2]) ? 'hand' : 'battlefield'; if (/tapped/.test(m[2])) u.tapped = true; if (ctx._xCapPlayers) u.capPlayers = true; return []; }],
    [/^(?:put (?:that card|it) (into your hand|onto the battlefield(?: tapped)?)|(?:you may )?cast (?:that card|it) without paying its mana cost)(?: and (?:put )?(?:the rest|all other cards revealed this way) (on the bottom of your library in a random order|into your graveyard))?$/, (m, ctx) => { const u = ctx._until; if (!u || u.dest) return null; u.dest = m[1] ? (/hand/.test(m[1]) ? 'hand' : 'battlefield') : 'cast'; if (m[1] && /tapped/.test(m[1])) u.tapped = true; if (m[2]) u.rest = /graveyard/.test(m[2]) ? 'graveyard' : 'bottom'; return []; }],
    [/^put (?:the rest|all other cards revealed this way|the other cards revealed this way|the revealed cards not cast this way|the exiled cards not cast this way)(?: and the rest)? (on the bottom of your library in a random order|into your graveyard)$/, (m, ctx) => { const u = ctx._until; if (!u || !u.dest || u.rest) return null; u.rest = /graveyard/.test(m[1]) ? 'graveyard' : 'bottom'; return []; }],
    [/^(@t\d+|each opponent|target player|target opponent|that player) reveals (?:their|his or her) hand$/, (m, ctx) => { const who = readRef(m[1], ctx); if (!who) return null; const op = { op: 'revealHand', who }; ctx._reveal = op; return [op]; }],
    [/^you (?:may |optionally )?(?:choose|look at) (?:a|an|up to one|one) (.+?) (?:card )?from (?:it|them|among them)(?: with mana value (\d+) or (less|greater))?$/, (m, ctx) => { if (!ctx._reveal) return null; ctx._reveal.choose = { filter: m[1].replace(/ card$/, '').replace(/^(non\w+), (non\w+)$/, '$1 $2') }; if (/^you (?:may|optionally) /.test(m[0])) ctx._reveal.choose.optional = true; if (m[2]) ctx._reveal.choose[m[3] === 'less' ? 'mvMax' : 'mvMin'] = +m[2]; return []; }],
    [/^look at (@t\d+)'s hand$/, (m, ctx) => { const who = readRef(m[1], ctx); return who ? [{ op: 'revealHand', who, look: true }] : null; }],
    [/^you (?:may )?choose a card from it$/, (m, ctx) => { if (!ctx._reveal) return null; ctx._reveal.choose = { filter: 'card' }; return []; }],
    [/^if you do, (?:that player|they) discards? (?:that card|it)$/, (m, ctx) => { if (!ctx._reveal || !ctx._reveal.choose || !ctx._reveal.choose.optional) return null; ctx._reveal.choose.dest = 'graveyard'; return []; }],
    [/^(?:that player|they) discards? (?:that card|it)$/, (m, ctx) => { if (!ctx._reveal || !ctx._reveal.choose) return null; ctx._reveal.choose.dest = 'graveyard'; return []; }],
    [/^exile (?:that card|it)$/, (m, ctx) => { if (!ctx._reveal || !ctx._reveal.choose || ctx._reveal.choose.dest) return null; ctx._reveal.choose.dest = 'exile'; return []; }],
    [/^double the power and toughness of (each creature you control|@t\d+|~|each other creature you control)(?: until end of turn)?$/, (m, ctx) => { const to = readRef(m[1].replace(/^each (other )?creature you control$/, (q, o) => (o ? 'other ' : '') + 'creatures you control'), ctx); return to ? [{ op: 'pump', to, double: 'pt', p: 0, t: 0, kws: [] }] : null; }],
    // Crimson Wisps: "target creature becomes red and gains haste until end of turn" (a color-changing effect, layer 5, CR 613.1e)
    [/^(@t\d+|~|it|that creature) becomes (white|blue|black|red|green|colorless) until end of turn$/, (m, ctx) => {
      const to = readRef(m[1], ctx); if (!to) return null;
      return [{ op: 'overlay', to, ov: { colors: { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G', colorless: '' }[m[2]] }, eot: true }];
    }],
    // Legion Leadership: "double target creature's power"
    // Oko's +1, Turn to Frog, Ovinize, Merfolk Trickster: "loses all abilities" and, often, a new body (CR 613.1d-f, 613.4b)
    // Sudden Spoiling: "creatures target player controls lose all abilities and have base power and toughness 0/2"
    [/^(until end of turn, )?(.+?) (?:loses|lose) all abilities(?: and (?:becomes|become) (an? .+?)| and (?:has|have) base power and toughness (\d+)\/(\d+))?( until end of turn)?$/, (m, ctx) => {
      const to = readRef(m[2], ctx); if (!to) return null;
      let ov = { loseAll: true };
      if (m[3]) { ov = parseOverlay(`enchanted creature loses all abilities and is ${m[3]}`); if (!ov) return null; }
      if (m[4]) ov.pt = [+m[4], +m[5]];
      return [{ op: 'overlay', to, ov, eot: !!(m[1] || m[6]) }];
    }],
    [/^(double|triple) (@t\d+|~)'s power( and toughness)?(?: until end of turn)?$/, (m, ctx) => { const to = readRef(m[2], ctx); return to ? [Object.assign({ op: 'pump', to, double: m[3] ? 'pt' : 'p', p: 0, t: 0, kws: [] }, m[1] === 'triple' ? { triple: true } : {})] : null; }],
    // Two-Handed Axe: "whenever equipped creature attacks, double its power until end of turn" (its: the equipped creature)
    [/^double its power( and toughness)? until end of turn$/, (m, ctx) => ctx.attachedAtk ? [{ op: 'pump', to: { attached: true }, double: m[1] ? 'pt' : 'p', p: 0, t: 0, kws: [] }] : null],
    // Thrakkus the Butcher: "double the power of each dragon you control"
    [/^double the power of (each [a-z]+ you control|@t\d+|~)(?: until end of turn)?$/, (m, ctx) => { const to = readRef(/^each /.test(m[1]) ? m[1].replace(/^each ([a-z]+) you control$/, '$1s you control') : m[1], ctx); return to ? [{ op: 'pump', to, double: 'p', p: 0, t: 0, kws: [] }] : null; }],
    // Season of Gathering: "choose artifact or enchantment. destroy all permanents of the chosen type."
    [/^destroychosen (artifact|creature|enchantment|land|planeswalker) (artifact|creature|enchantment|land|planeswalker)$/, (m) => [{ op: 'destroyChosenType', options: [m[1], m[2]] }]],
    [/^choose a creature type$/, (m, ctx) => { ctx.typeChosen = true; return [{ op: 'chooseType' }]; }],
    // Final Showdown: "choose a creature you control. it gains indestructible until end of turn" (chosen on resolution, not targeted: CR 115.10)
    [/^choose an? (creature|artifact|permanent) you control$/, (m, ctx) => { ctx.last = 'chosenPerm'; return [{ op: 'choosePerm', kind: m[1] }]; }],
    // Whelming Wave: "return all creatures to their owners' hands except for krakens, leviathans, octopuses, and serpents"
    [/^return all creatures to their owners' hands except for ([a-z]+(?:, [a-z]+)*,? and [a-z]+)$/, (m) => [{ op: 'bounce', to: { group: { each: 'creature', adj: [], notSubtype: m[1].split(/,? and |, /).map(w => w.replace(/(?:es|s)$/, '').replace(/^octopus$|^octopu$/, 'octopus')) } } }]],
    [/^return all creatures that aren't of the chosen type to their owners' hands$/, (m, ctx) => ctx.typeChosen ? [{ op: 'bounce', to: { group: { each: 'creature', adj: [], notSubtype: '@chosen' } } }] : null],
    // Crippling Fear: "creatures that aren't of the chosen type get -3/-3 until end of turn"
    [/^(creatures|other creatures) (?:that are|that aren't) of the chosen type get ([+-]\d+)\/([+-]\d+) until end of turn$/, (m, ctx) => ctx.typeChosen ? [{ op: 'pump', to: { group: Object.assign({ each: 'creature', adj: m[1] === 'other creatures' ? ['other'] : [] }, /aren't/.test(m[0]) ? { notSubtype: '@chosen' } : { subtype: '@chosen' }) }, p: +m[2], t: +m[3], kws: [] }] : null],
    [/^destroy all creatures that aren't of the chosen type$/, (m, ctx) => ctx.typeChosen ? [{ op: 'destroy', to: { group: { each: 'creature', adj: [], notSubtype: '@chosen' } } }] : null],
    [/^draw a card for each (permanent|creature) you control of that type$/, (m, ctx) => ctx.typeChosen ? [{ op: 'draw', who: { you: true }, amt: { count: [{ each: m[1], adj: [], ctrl: 'you', subtype: '@chosen' }] } }] : null],
    // adapt N: +1/+1 counters only if it has none (CR 701.46)
    [/^adapt (\d+)$/, (m) => [{ op: 'counters', to: { self: true }, kind: '+1/+1', amt: { n: +m[1] }, ifNone: true }]],
    // the Enduring cycle: "it's an enchantment. (it's not a creature.)"
    [/^it's an enchantment$/, (m, ctx) => { const r = readRef('it', ctx); return r ? [{ op: 'notCreature', to: r }] : null; }],
    // Whip of Erebos, Sneak Attack, Kiki: haste on the creature that just came in
    [/^(it|that creature|the creature) gains haste$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [{ op: 'pump', to: r, p: 0, t: 0, kws: ['haste'] }] : null; }],
    [/^if (it|that creature) would leave the battlefield, exile it instead of putting it anywhere else$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [{ op: 'exileOnLeave', to: r }] : null; }],
    // Chandra's Ignition
    // Kumano Faces Kakkazan II: "when you cast your next creature spell this turn, that creature enters with an additional +1/+1 counter on it"
    [/^when you (?:cast your next creature spell|next cast a creature spell) this turn, that creature enters with an additional \+1\/\+1 counter on it$/, () => [{ op: 'nextCreaturePlus', n: 1 }]],
    // Summon: Fenrir III: "draw a card if you control the creature with the greatest power or tied for the greatest power"
    [/^draw (a card|two cards|three cards) if you control the creature with the greatest power or tied for the greatest power$/, (m) => [{ op: 'if', cond: { youGreatestPower: true }, ops: [{ op: 'draw', who: { you: true }, amt: { n: m[1] === 'a card' ? 1 : m[1] === 'two cards' ? 2 : 3 } }] }]],
    // Kumano Faces Kakkazan, Sweltering Suns-style: "~ deals 1 damage to each opponent and each planeswalker they control"
    // Crackle with Power: "~ deals five times x damage to each of up to x targets"
    [/^(?:~|it) deals (two|three|four|five) times x damage to (?:each of (?:up to (?:one|two|three|four|five|x) )?)?(@t\d+)$/, (m, ctx) => {
      const to = readRef(m[2], ctx); if (!to) return null;
      return [{ op: 'damage', amt: { n: 'X', mul: num(m[1]) }, to, src: { self: true } }];
    }],
    [new RegExp(`^(?:~|it) deals ${NUM} damage to each opponent and each (creature|planeswalker|creature and planeswalker|creature and each planeswalker) they control$`), (m, ctx) => { const amt = amount(m[1], ctx); const kinds = m[2].split(/ and (?:each )?/); return [{ op: 'damage', amt, to: { group: { each: 'opponent' } }, src: { self: true } }].concat(kinds.map(k => ({ op: 'damage', amt, to: { group: { each: k, ctrl: 'opp', adj: [] } }, src: { self: true } }))); }],
    [/^(@t\d+) deals damage equal to its power to each other creature( and each opponent)?$/, (m, ctx) => { const t = +m[1].slice(2); const ops = [{ op: 'damage', amt: { powerOf: { t } }, to: { group: { each: 'creature', adj: [], notT: t } }, src: { t } }]; if (m[2]) ops.push({ op: 'damage', amt: { powerOf: { t } }, to: { group: { each: 'opponent' } }, src: { t } }); return ops; }],
    // Green Sun's Zenith, the Beacons
    [/^shuffle ~ into its owner's library$/, () => [{ op: 'shuffleSelfIn' }]],
    // Wall of Stolen Identity style: "~ can attack this turn as though it didn't have defender" (CR 702.3b)
    [/^(~|it|@t\d+) can attack this turn as though it didn't have defender$/, (m, ctx) => { const r = readRef(m[1] === 'it' && !ctx.last ? '~' : m[1], ctx); return r ? [{ op: 'flagEOT', to: r, flag: 'attackDefender' }] : null; }],
    // Perpetual Timepiece: "shuffle any number of target cards from your graveyard into your library"
    // Lethal Vapors: "you skip your next turn" (CR 500.11)
    [/^(you|@t\d+|that player|each opponent|each other player|each player) skips? (?:your|their) next turn$/, (m, ctx) => { const w = readRef(m[1], ctx); return w ? [{ op: 'skipTurn', who: w }] : null; }],
    [/^shuffle (@t\d+) into your library$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [{ op: 'tuck', to: r }, { op: 'shuffle' }] : null; }],
    // Quandrix Command, Memory's Journey: "target player shuffles up to three target cards from their graveyard into their library"
    [/^(@t\d+) shuffles (@t\d+) into their library$/, (m, ctx) => { const p = readRef(m[1], ctx), r = readRef(m[2], ctx); if (!p || !r || p.t == null) return null; return [{ op: 'tuck', to: r, fromGyOf: p.t }, { op: 'shuffle', who: p }]; }],
    // Elixir of Immortality: it goes to its owner's library, your graveyard to yours, each shuffled (CR 701.24)
    [/^shuffle ~ and your graveyard into their owner's library$/, () => [{ op: 'shuffleSelfIn', from: 'battlefield' }, { op: 'shuffleGraveIn', who: { you: true } }]],
    // Gleaming Splendor, Priest of Forgotten Gods: "two target players each draw a card", "any number of target players each lose 2 life and sacrifice a creature"
    // each verb takes the players as its subject: "@t0 loses 2 life and @t0 sacrifices a creature" (never "you sacrifice")
    [/^(@t\d+) each (.+)$/, (m, ctx) => { const v = s => s.replace(/^(lose|draw|sacrifice|discard|gain|mill)\b/, '$1s'); return subOps(m[1] + ' ' + m[2].split(/ and (?=(?:lose|draw|sacrifice|discard|gain|mill)s?\b)/).map(v).join(' and ' + m[1] + ' '), ctx); }],
    [/^shuffle (?:it|~) into its owner's library$/, (m, ctx) => ctx.selfGy ? [{ op: 'shuffleSelfIn', from: 'graveyard' }] : null],
    [/^you gain life equal to the (?:total )?life lost this way$/, (m, ctx) => [{ op: 'gainLife', who: { you: true }, amt: { lifeLost: true } }]],
    // counters
    // "mill three cards. you may put a land card from among them into your hand" (Six, Satyr Wayfinder)
    [/^(?:put|return) (?:a|an|one|up to one) ((?:[a-z]+ )*?)card from among (?:them|those cards|the milled cards|the cards milled this way) (?:into|to) your hand$/, (m) => [{ op: 'fromMilled', filter: m[1].trim(), dest: 'hand' }]],
    // Smuggler's Surprise: "you may put up to two creature and/or land cards from among the milled cards into your hand"
    [new RegExp(`^(?:you may )?(?:put|return) up to (two|three|four) ((?:[a-z/]+ )*?)cards from among (?:them|those cards|the milled cards|the cards milled this way) (?:into|to) your hand$`), (m) => [{ op: 'fromMilled', filter: m[2].replace(/\band\/or\b/g, 'or').trim(), dest: 'hand', n: num(m[1]) }]],
    // Deepglow Skate: "double the number of each kind of counter on any number of target permanents" (CR 122.7)
    [/^double the number of each kind of counter on (.+)$/, (m, ctx) => { const to = readRef(m[1], ctx); return to ? [{ op: 'counters', to, kind: '*', amt: { n: 1 }, double: true }] : null; }],
    [/^double the number of ([+-]1\/[+-]1|\w+) counters on (.+)$/, (m, ctx) => { const to = readRef(m[2], ctx); return to ? [{ op: 'counters', to, kind: m[1], amt: { n: 1 }, double: true }] : null; }],
    // Guide of Souls: "put two +1/+1 counters and a flying counter on target attacking creature"
    // Gift of the Viper: "put a +1/+1 counter, a reach counter, and a deathtouch counter on target creature"
    [new RegExp(`^put ${NUM} ([+-]1/[+-]1|\\w+) counters?, ${NUM} ([+-]1/[+-]1|\\w+) counters?,? and ${NUM} ([+-]1/[+-]1|\\w+) counters? on (.+)$`), (m, ctx) => { const to = readRef(m[7], ctx); return to && !to.group ? [{ op: 'counters', to, kind: m[2], amt: amount(m[1], ctx) }, { op: 'counters', to, kind: m[4], amt: amount(m[3], ctx) }, { op: 'counters', to, kind: m[6], amt: amount(m[5], ctx) }] : null; }],
    [new RegExp(`^put ${NUM} ([+-]1/[+-]1|\\w+) counters? and ${NUM} ([+-]1/[+-]1|\\w+) counters? on (.+)$`), (m, ctx) => { const to = readRef(m[5], ctx); return to && !to.group ? [{ op: 'counters', to, kind: m[2], amt: amount(m[1], ctx) }, { op: 'counters', to, kind: m[4], amt: amount(m[3], ctx) }] : null; }],
    [new RegExp(`^put ${NUM} ([+-]1/[+-]1|\\w+) counters? on (.+)$`), (m, ctx) => { const to = readRef(m[3].replace(/^each of (@t\d+)$/, '$1'), ctx); if (to && to.group) ctx.lastGroup = to.group; return to ? [{ op: 'counters', to, kind: m[2], amt: amount(m[1], ctx) }] : null; }],
    // Nykthos Paragon: "put that many +1/+1 counters on each creature you control"
    [/^put that many ([+-]1\/[+-]1|\w+) counters on (.+)$/, (m, ctx) => { const to = readRef(m[2], ctx); return to ? [{ op: 'counters', to, kind: m[1], amt: { evAmt: true } }] : null; }],
    [new RegExp(`^(@t\\d+|~) gets? ${NUM} ([+-]1/[+-]1) counters?$`), (m, ctx) => { const to = readRef(m[1], ctx); return to ? [{ op: 'counters', to, kind: m[3], amt: amount(m[2], ctx) }] : null; }],
    // tap / untap
    [/^(tap|untap) (.+?)(?:\. (?:it|that creature|those creatures) doesn't untap during its controller's next untap step)?$/, (m, ctx) => { const parts = m[2].split(/ and (?=@t)/); const ops = []; for (const p of parts) { const r = readRef(p, ctx); if (!r) return null; ops.push({ op: m[1], to: r }); } return ops; }],
    [/^(@t\d+|it|that creature|that land|that permanent|those creatures) (?:doesn't|don't) untap during (?:its|their) controller'?s'? next untap step$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [{ op: 'freeze', to: r }] : null; }],
    // sacrifice
    [/^(?:(you|each player|@t\d+|its owner) )?shuffles? (?:your|their|his or her) graveyard into (?:your|their|his or her) library$/, (m, ctx) => { const w = !m[1] || m[1] === 'its owner' ? { you: true } : readRef(m[1], ctx); return w ? [{ op: 'shuffleGraveIn', who: w }] : null; }],
    // All Is Dust, Bane of Progress-style "sacrifices all X they control" (CR 701.21: sacrifice ignores indestructible)
    [/^(each player|each opponent|you) sacrifices? all (colored permanents|permanents|creatures|artifacts|enchantments|lands|nonland permanents|planeswalkers)(?: they control| you control)?(?: that are one or more colors)?$/, (m, ctx) => { const w = readRef(m[1], ctx); if (!w) return null; const colored = /colored|one or more colors/.test(m[0]); const k = m[2].replace(/^colored /, '').replace(/s$/, '').replace(/^nonland permanent$/, 'nonland permanent'); return [{ op: 'sacAll', who: w, kind: k, colored }]; }],
    [new RegExp(`^(each opponent|each other player|each player|@t\\d+|that player|you) sacrifices? ${NUM} (creatures?|permanents?|artifacts?|enchantments?|lands?|nonland permanents?|creatures? or planeswalkers?|attacking creatures?|nontoken creatures?|creature tokens?|planeswalkers?|creatures? with (?:flying|power \\d+ or (?:greater|less)))(?: (?:they|you) control)?( with the greatest (mana value|power) among (?:creatures and planeswalkers|creatures|permanents|nonland permanents|artifacts) (?:they|that player|you) control)?(?: of (?:their|your) choice)?$`), (m, ctx) => { const w = readRef(m[1], ctx); const k = m[3].replace(/s$/, '').replace(/s or /, ' or ').replace(/^creatures with /, 'creature with '); return w ? [Object.assign({ op: 'sacrifice', who: w, amt: amount(m[2], ctx), kind: k }, m[4] ? (m[5] === 'power' ? { greatestPow: true } : { greatestMv: true }) : {})] : null; }],
    [/^sacrifice ~$/, () => [{ op: 'sacSelf' }]],
    // Uro, Kroxa (CR 702.138c): a permanent that escaped stays
    [/^sacrifice (?:it|~) unless it escaped$/, () => [{ op: 'sacSelf', unlessEscaped: true }]],
    // Wheel of Fortune, Ox of Agonas, Windfall
    [/^(?:(@t\d+|each player|each opponent|that player|you) )?discards? (?:their|your) hands?$/, (m, ctx) => { const w = m[1] ? readRef(m[1], ctx) : { you: true }; return w ? [{ op: 'discardHand', who: w }] : null; }],
    // Kroxa: "each opponent discards a card, then each opponent who didn't discard a nonland card this way loses 3 life"
    [/^kroxa-discard (\d+)$/, (m) => [{ op: 'discardOrLose', who: { group: { each: 'opponent' } }, life: +m[1] }]],
    // Wurmcoil Engine: "create a 3/3 ... token with deathtouch and a 3/3 ... token with lifelink": two different tokens
    [/^create (an? .+? tokens?)(?: with (.+?))? and (an? .+? tokens?)(?: with (.+?))?$/, (m, ctx) => {
      const r1 = readTokens(m[1].replace(/ tokens?$/, ''), m[2]), r2 = readTokens(m[3].replace(/ tokens?$/, ''), m[4]);
      if (!r1 || !r2 || typeof r1.amt !== 'number' || typeof r2.amt !== 'number' || r1.ptX || r2.ptX) return null;
      ctx.last = 'created';
      return [Object.assign({ op: 'tokens' }, r1, { amt: { n: r1.amt } }), Object.assign({ op: 'tokens' }, r2, { amt: { n: r2.amt } })];
    }],
    // Triplicate Titan: "create a 3/3 ... token with flying, a 3/3 ... token with vigilance, and a 3/3 ... token with trample": three different tokens
    [/^create (an? .+? token)(?: with ([a-z ,]+?))?, (an? .+? token)(?: with ([a-z ,]+?))?,? and (an? .+? token)(?: with ([a-z ,]+?))?$/, (m, ctx) => {
      const rs = [[m[1], m[2]], [m[3], m[4]], [m[5], m[6]]].map(([d, w]) => readTokens(d.replace(/ token$/, ''), w));
      if (rs.some(r => !r || typeof r.amt !== 'number' || r.ptX)) return null;
      ctx.last = 'created';
      return rs.map(r => Object.assign({ op: 'tokens' }, r, { amt: { n: r.amt } }));
    }],
    // Kher Keep: "create a 0/1 red kobold creature token named kobolds of ~" ("~" stays the source's name)
    [/^create (.+?) tokens? named ([a-z~][a-z' ~-]*?)(?: with (.+))?$/, (m, ctx) => {
      const r = readTokens(m[1], m[3]); if (!r || !r.def || typeof r.amt !== 'number' || r.ptX) return null;
      ctx.last = 'created';
      return [Object.assign({ op: 'tokens' }, r, { amt: { n: r.amt }, def: Object.assign({}, r.def, { name: m[2].replace(/\b\w+/g, (w, i, str) => str[i - 1] === "'" || (i && /^(of|the|a|an|and|in|on)$/.test(w)) ? w : w[0].toUpperCase() + w.slice(1)), nameSelf: /~/.test(m[2]) || undefined }) })];
    }],
    // tokens
    [/^(?:(its controller|that creature's controller|that permanent's controller|that spell's controller|that land's controller|that player|@t\d+|each opponent|each player|each other player) )?creates? (.+?) tokens?(?: with (.+?))?(?: that(?:'s| are| is) (?:tapped and )?attacking)?$/, (m, ctx) => {
      const r = readTokens(m[2], m[3]);
      if (!r) return null;
      const who = m[1] ? readRef(m[1], ctx) : null;
      if (m[1] && !who) return null;
      if (/attacking$/.test(m[0])) { r.attacking = true; if (/tapped and attacking$/.test(m[0])) r.tapped = true; }
      if (!who) ctx.last = 'created';
      if (r.ptX) ctx.x = true;
      const o = Object.assign({ op: 'tokens' }, r, { amt: r.amt === 'X' ? (ctx.x = true, { x: true }) : { n: r.amt } });
      if (who) o.who = who;
      return [o];
    }],
    // Adeline: one token per opponent, each attacking that player (CR 508.4)
    [/^for each opponent, create (.+?) tokens? (?:that's|that are) tapped and attacking that player$/, (m, ctx) => { const r = readTokens(m[1]); if (!r || typeof r.amt !== 'number') return null; ctx.last = 'created'; return [Object.assign({ op: 'tokens' }, r, { amt: { n: r.amt }, perOpp: true, attacking: true, tapped: true })]; }],
    [/^create (.+?) token tapped and attacking each opponent$/, (m, ctx) => { const r = readTokens(m[1]); if (!r || typeof r.amt !== 'number') return null; ctx.last = 'created'; return [Object.assign({ op: 'tokens' }, r, { amt: { n: r.amt }, perOpp: true, attacking: true, tapped: true })]; }],
    [/^investigate$/, () => [{ op: 'tokens', amt: { n: 1 }, named: 'Clue' }]],
    // Teferi's Puzzle Box
    [/^handcycle (that player|you|each player)$/, (m, ctx) => { const who = m[1] === 'you' ? { you: true } : m[1] === 'each player' ? { each: 'player' } : readRef('that player', ctx); return who ? [{ op: 'handCycle', who }] : null; }],
    [/^bottomdraw (\d+)$/, (m) => [{ op: 'bottomDraw', plus: +m[1] }]],
    [/^put all creature cards from all graveyards onto the battlefield under your control$/, () => [{ op: 'massReanimate', kind: 'creature' }]],
    // Bloodline Bidding: "return all creature cards of the chosen type from your graveyard to the battlefield"
    // Raise the Past: "return all creature cards with mana value 2 or less from your graveyard to the battlefield"
    [/^return all creature cards with mana value (\d+) or less from your graveyard to the battlefield$/, (m) => [{ op: 'massReanimate', kind: 'creature', mine: true, mvMax: +m[1] }]],
    [/^return all creature cards of the chosen type from your graveyard to the battlefield$/, (m, ctx) => ctx.typeChosen ? [{ op: 'massReanimate', kind: 'creature', mine: true, subtype: '@chosen' }] : null],
    [/^exile the top card of each (player|opponent)'s library$/, (m, ctx) => { ctx.last = 'exiled'; return [{ op: 'exileTop', who: { group: { each: m[1] } }, amt: { n: 1 } }]; }],
    [/^exile the top card of each (player|opponent)'s library, then you may cast any number of spells from among (?:(?:the )?cards exiled this way|those cards|them) without paying their mana costs$/, (m) => [{ op: 'exileTop', who: { group: { each: m[1] } }, amt: { n: 1 } }, { op: 'castExiledFree' }]],
    // Consuming Aberration: "each opponent reveals cards from the top of their library until they reveal a land card, then puts those cards into their graveyard"
    [/^(each player|each opponent|target player|target opponent|@t\d+) millsuntilland$/, (m, ctx) => { const who = /^each/.test(m[1]) ? { group: { each: m[1] === 'each player' ? 'player' : 'opponent' } } : readRef(m[1], ctx); return who ? [{ op: 'millUntilLand', who }] : null; }],
    // Etali, Primal Conqueror: "each player exiles cards from the top of their library until they exile a nonland card"
    [/^harness ~$/, () => [{ op: 'harness' }]],
    // Plargg and Nassari: "an opponent chooses a nonland card exiled this way" (that card can't be cast), then "up to two spells from among the other cards"
    [/^an opponent chooses a nonland card exiled this way$/, (m, ctx) => ctx.last === 'exiled' ? [{ op: 'oppChoosesExiled' }] : null],
    [/^(?:you may )?cast up to (two|three) spells from among the other cards exiled this way without paying their mana costs$/, (m, ctx) => ctx.last === 'exiled' ? [{ op: 'castExiledFree', max: num(m[1]) }] : null],
    [/^(each player|each opponent) exiles cards from the top of their library until they exile a nonland card$/, (m, ctx) => { ctx.last = 'exiled'; return [{ op: 'exileUntilEach', who: { group: { each: m[1] === 'each player' ? 'player' : 'opponent' } } }]; }],
    [/^(?:you may )?cast any number of spells from among (?:(?:the )?(?:nonland )?cards exiled this way|those cards|them) without paying their mana costs$/, () => [{ op: 'castExiledFree' }]],
    // "exile the top card of your library. [if it's a nonland card,] you may cast that card without paying its mana cost": now, as this resolves (CR 608.2g); a land stays in exile
    [/^(?:if it's a nonland card, )?(?:you may )?cast (?:that card|it|the exiled card) without paying its mana cost$/, (m, ctx) => ctx.last === 'exiled' ? [{ op: 'castExiledFree', one: true }] : null],
    [/^draw cards equal to the number of cards in your hand plus (one|two|\d+)$/, (m) => [{ op: 'drawHandPlus', plus: num(m[1]) }]],
    [/^you (?:have no|don't have a) maximum hand size for the rest of the game$/, () => [{ op: 'noMaxHandGame' }]],
    [/^braids$/, () => [{ op: 'braids', life: 2 }]],
    [/^punish x (\d+)$/, (m, ctx) => { ctx.x = true; return [{ op: 'punish', who: { group: { each: 'opponent' } }, life: +m[1], times: { x: true } }]; }],
    [new RegExp(`^twister (you|each) ${NUM}$`), (m) => { const n = num(m[2]); if (n == null) return null; return [{ op: 'twister', who: m[1] === 'you' ? { you: true } : { group: { each: 'player' } }, n }]; }],
    [/^living death$/, () => [{ op: 'livingDeath' }]],
    // dice (CR 706)
    [/^roll a d(4|6|8|10|12|20)$/, (m, ctx) => { ctx.rolled = true; return [{ op: 'roll', sides: +m[1] }]; }],
    // Ancient Gold Dragon: "a number of 1/1 blue faerie dragon creature tokens with flying equal to the result"
    [/^(?:you )?create a number of (.+?) tokens(?: with (.+?))? equal to (.+)$/, (m, ctx) => {
      const cnt = m[3] === 'the result' ? (ctx.rolled ? { roll: true } : null) : readCount(m[3], ctx);
      if (!cnt) return null;
      const r = /^(treasure|clue|food|blood|gold|map|powerstone)$/.test(m[1]) && !m[2] ? { named: m[1][0].toUpperCase() + m[1].slice(1) } : readTokens('a ' + m[1] + ' token', m[2]);
      if (!r) return null;
      ctx.last = 'created';
      return [Object.assign({ op: 'tokens' }, r, { amt: cnt })];
    }],
    [/^search your library for (.+?) landbf$/, (m) => { const f = searchFilter(m[1]); return f ? [Object.assign({ op: 'search', amt: { n: 1 }, dest: 'landBf', tapped: true }, f)] : null; }],
    // library search: the table opens a picker with the matching cards
    [/^search your library for (?:up to (one|two|three|four|five|x|\d+) |(any number of) |a |an )?(.+?)(?:,? reveal (?:it|them|those cards|that card))?, (?:and )?put (?:it|that card|them|those cards|(one)) (into your hand|into your graveyard|onto the battlefield(?: tapped)?|on top of your library)( and the other into your hand)?(?:,? then shuffle)?$/, (m, ctx) => {
      const any = !!m[2]; m = [m[0], m[1], m[3], m[4], m[5], m[6]];   // m[2] is "any number of"
      const n = any ? 99 : m[1] ? num(m[1]) : 1;
      const f = searchFilter(m[2]); if (!f) return null;
      if (n === 'X' || f.mvMax === 'X') ctx.x = true;
      ctx.last = 'found';
      const split = !!m[3] || !!m[5];
      if (split && n !== 2) return null;
      const o = Object.assign({ op: 'search', amt: n === 'X' ? { x: true } : { n }, dest: split ? 'split' : /battlefield/.test(m[4]) ? 'battlefield' : /hand/.test(m[4]) ? 'hand' : /graveyard/.test(m[4]) ? 'graveyard' : 'top', tapped: /tapped/.test(m[4]) }, f, any ? { anyNumber: true } : {});
      if (ctx._grave) { o.alsoGrave = true; ctx._grave = false; }
      return [o];
    }],
    // Ugin, Eye of the Storms: "search your library for any number of colorless nonland cards, exile them, then shuffle"
    [/^search your library for (?:(any number of) |up to (one|two|three|four|five) |a |an )?(.+?), exile (?:it|them|that card|those cards)( face down)?(?:,? then shuffle)?$/, (m, ctx) => { const f = searchFilter(m[3]); if (!f) return null; ctx.last = 'exiled'; return [Object.assign({ op: 'search', amt: { n: m[1] ? 99 : m[2] ? num(m[2]) : 1 }, dest: 'exile', tapped: false }, f, m[1] ? { anyNumber: true } : {}, m[4] ? { faceDown: true } : {})]; }],
    // Varragoth, Bloodsky Sire: "target player searches their library for a card, then shuffles and puts that card on top" (that player chooses)
    [/^(@t\d+|them) searches-top$/, (m, ctx) => { const w = readRef(m[1], ctx); return w ? [{ op: 'search', who: w, amt: { n: 1 }, dest: 'top', shuffleFirst: true, filter: 'card' }] : null; }],
    [/^search your library for (?:a|an) (.+?)(?:, reveal it)? and-top$/, (m) => { const f = searchFilter(m[1]); return f ? [Object.assign({ op: 'search', amt: { n: 1 }, dest: 'top', shuffleFirst: true }, f)] : null; }],
    [/^(?:then )?if you control (\w+) or more lands, untap (?:that land|those lands|it)$/, (m) => [{ op: 'untapFound', cond: { count: [{ each: 'land', ctrl: 'you', adj: [] }], min: num(m[1]) } }]],
    [/^(?:then )?shuffle(?: your library)?$/, () => [{ op: 'shuffle' }]],
    [/^(?:then )?(@t\d+|that player|each player|each opponent|its controller|its owner|their controller) shuffles(?: (?:their|his or her) library)?$/, (m, ctx) => { const who = readRef(m[1], ctx); return who ? [{ op: 'shuffle', who }] : null; }],
    // Ripples of Undeath: "pay {1} and 3 life"
    [/^pay ((?:\{(?:\d+|[wubrgc])\})+) and (\d+) life$/, (m, ctx) => { const syms = m[1].match(/\{([^}]+)\}/g).map(x => x.slice(1, -1)); return [{ op: 'payMana', n: syms.reduce((s, x) => s + (/^\d+$/.test(x) ? +x : 1), 0), cost: m[1] }, { op: 'payLife', amt: amount(m[2], ctx) }]; }],
    [/^pay \{(\d+)\}$/, (m) => [{ op: 'payMana', n: +m[1] }]],
    [/^(?:you )?flip a coin$/, () => [{ op: 'coinFlip' }]],
    [/^monstrosity (\d+|x)$/, (m, ctx) => [{ op: 'monstrosity', amt: amount(m[1], ctx) }]],
    // energy counters (CR 107.14, 122.1)
    [/^(?:you )?get ((?:\{e\})+)$/, (m) => [{ op: 'energy', n: m[1].match(/\{e\}/g).length }]],
    // Meren, Mizzix, Daxos: experience counters are counters on you (CR 122.1)
    [new RegExp(`^you get (${NUM}) experience counters?$`), (m, ctx) => [{ op: 'energy', kind: 'experience', amt: amount(m[1], ctx) }]],
    // Guide of Souls: "you gain 1 life and get {e}"
    [/^you gain (\d+) life and get ((?:\{e\})+)$/, (m) => [{ op: 'gainLife', who: { you: true }, amt: { n: +m[1] } }, { op: 'energy', n: m[2].match(/\{e\}/g).length }]],
    [/^(?:you )?get (?:that many|x) \{e\}$/, (m, ctx) => [{ op: 'energy', amt: amount(/that many/.test(m[0]) ? 'that many' : 'x', ctx) }]],
    [/^pay ((?:\{e\})+)$/, (m) => [{ op: 'payEnergy', n: m[1].match(/\{e\}/g).length }]],
    // Harnessed Lightning: "you get {e}{e}{e}, then you may pay any amount of {e}. ~ deals that much damage to that creature"
    [/^(?:you get ((?:\{e\})+), then )?(?:you may )?pay any amount of \{e\}$/, (m, ctx) => { ctx._paidAny = true; return (m[1] ? [{ op: 'energy', n: m[1].match(/\{e\}/g).length }] : []).concat([{ op: 'payEnergyAny' }]); }],
    // "it deals that much damage to any target": as much as the event counted (damage dealt to it, life lost and so on)
    [/^(?:~|it) deals that much damage to (@t\d+|each opponent|that player|you|the chosen player|that creature's controller)$/, (m, ctx) => { if (!ctx.evAmt || ctx._paidAny) return null; const to = readRef(m[1], ctx); return to ? [Object.assign({ op: 'damage', to, amt: { evAmt: true } }, ctx.evSrc && /^it/.test(m[0]) ? { src: { ev: true } } : {})] : null; }],
    [/^(?:~|it) deals that much damage to (@t\d+|that creature|that permanent|that player)$/, (m, ctx) => { if (!ctx._paidAny) return null; const to = readRef(m[1], ctx) || (m[1] === 'that creature' || m[1] === 'that permanent' ? { t: 0 } : null); return to ? [{ op: 'damage', to, amt: { paid: true } }] : null; }],
    [/^pay ((?:\{(?:\d+|[wubrgc]|[wubrg]\/[wubrgp])\})+)$/, (m) => { const syms = m[1].match(/\{([^}]+)\}/g).map(x => x.slice(1, -1)); return [{ op: 'payMana', n: syms.reduce((s, x) => s + (/^\d+$/.test(x) ? +x : 1), 0), cost: m[1].toUpperCase() }]; }],
    [/^(its controller|that player|@t\d+|that land's controller|that creature's controller|that permanent's controller) (?:may )?search(?:es)? their library for (?:a|an) (.+?), puts? (?:it|that card) onto the battlefield( tapped)?(?:, then shuffles?)?$/, (m, ctx) => { const w = readRef(m[1], ctx); const f = searchFilter(m[2]); return w && f ? [Object.assign({ op: 'search', who: w, amt: { n: 1 }, dest: 'battlefield', tapped: !!m[3], optional: true }, f)] : null; }],
    // Field of Ruin: "each player searches their library for a basic land card, puts it onto the battlefield, then shuffles" (the search shuffles)
    [/^(each player|each opponent) eachsearch (an? .+?)( tapped)?$/, (m, ctx) => { const w = readRef(m[1], ctx); const f = searchFilter(m[2]); return w && w.group && f ? [Object.assign({ op: 'search', who: w, amt: { n: 1 }, dest: 'battlefield', tapped: !!m[3] }, f)] : null; }],
    // Pyroblast / Red Elemental Blast style: the color check happens on resolution
    [/^(counter|destroy) (@t\d+) if it's (white|blue|black|red|green)$/, (m, ctx) => { const r = readRef(m[2], ctx); return r ? [{ op: m[1], to: r, ifColor: ({ white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' })[m[3]] }] : null; }],
    [/^destroy (@t\d+) if it has mana value (\d+) or less$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [{ op: 'destroy', to: r, ifMvMax: +m[2] }] : null; }],
    [new RegExp(`^exile the top ${NUM} cards? of your library$`), (m, ctx) => { ctx.last = 'exiled'; return [{ op: 'exileTop', amt: amount(m[1], ctx) }]; }],
    // Ragavan, Gonti: the top card of another player's library
    // Gonti, Lord of Luxury: "look at the top four cards of target opponent's library, exile one of them face down, then put the rest on the bottom of that library in a random order"
    [new RegExp(`^look exile one face down from the top ${NUM} cards of (@t\\d+'s|target opponent's|target player's|that player's|defending player's) library$`), (m, ctx) => { const who = readRef(m[2].replace(/'s$/, ''), ctx); const n = num(m[1]); if (!who || typeof n !== 'number') return null; ctx.last = 'exiled'; return [{ op: 'lookExileOne', who, n, faceDown: true }]; }],
    [/^exile the top card of (that player's|target player's|target opponent's|each opponent's|defending player's) library( face down)?$/, (m, ctx) => { const who = readRef(m[1].replace(/'s$/, ''), ctx); if (!who) return null; ctx.last = 'exiled'; return [{ op: 'exileTop', amt: { n: 1 }, who, faceDown: !!m[2] }]; }],
    [new RegExp(`^(defending player|each opponent|target player|@t\\d+|that player) exiles? the top ${NUM} cards of their library$`), (m, ctx) => { const w = readRef(m[1], ctx); const a = amount(m[2], ctx); return w && a ? [{ op: 'exileTop', who: w, amt: a }] : null; }],
    // Ulamog, the Defiler
    [/^(@t\d+|target opponent|target player|each opponent|that player) exiles (?:the top )?half (?:of )?their library, rounded up$/, (m, ctx) => { const w = readRef(m[1], ctx); return w ? [{ op: 'exileTop', who: w, amt: { halfLib: true } }] : null; }],
    [/^exile the top card of your library( face down)?$/, (m, ctx) => { ctx.last = 'exiled'; return [{ op: 'exileTop', amt: { n: 1 }, faceDown: !!m[1] }]; }],
    // Fire Nation Palace: "target creature you control gains firebending 4 until end of turn"
    [/^(@t\d+|it|that creature|~) gains? firebending (\d+) until end of turn$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [{ op: 'grantTrig', to: r, trig: FIREBEND_TRIG(+m[2]) }] : null; }],
    // Valakut Exploration: "you may play that card for as long as it remains exiled" (CR 611.2)
    // Hostage Taker: "you may cast that card for as long as it remains exiled, and mana of any type can be spent to cast that spell"
    [/^(?:you may )?cast (?:that card|it) for as long as it remains exiled(?:, and (?:you may spend )?mana of any type (?:can be spent|as though it were mana of any type) to cast (?:that spell|it))?$/, (m, ctx) => ctx.last === 'exiled' ? [{ op: 'playExiled', forever: true, castOnly: true }] : null],
    // Druid of Purification: "starting with you, each player may choose an artifact or enchantment you don't control. destroy each permanent chosen this way"
    [/^druid choose destroy$/, () => [{ op: 'eachChooseDestroy', kinds: ['artifact', 'enchantment'] }]],
    [/^vat imprint$/, () => [{ op: 'vatImprint' }]],
    [/^search may bf ([a-z]+)$/, (m) => [{ op: 'searchMayBf', filter: m[1], cond: { oppMoreLands: true }, tapped: true }]],
    // Worldsoul's Rage: "put up to x land cards from your hand and/or graveyard onto the battlefield tapped"
    [new RegExp(`^put up to ${NUM} land cards from your hand and\\/or graveyard onto the battlefield( tapped)?$`), (m, ctx) => { const a = amount(m[1], ctx); return a ? [{ op: 'landsHandGy', amt: a, tapped: !!m[2] }] : null; }],
    // Pain for All: "it deals that much damage to each opponent" (it: the enchanted creature)
    [/^it deals that much damage to each opponent$/, (m, ctx) => ctx.attachedDmg ? [{ op: 'damage', amt: { evAmt: true }, to: { group: { each: 'opponent' } }, src: { attached: true } }] : null],
    // Skyclave Relic: "create two tapped tokens that are copies of ~"
    [new RegExp(`^create ${NUM} tapped tokens? that(?:'s| are) (?:a )?cop(?:y|ies) of (~|@t\\d+|it)$`), (m, ctx) => { const to = readRef(m[2], ctx); if (!to) return null; ctx.last = 'created'; return [{ op: 'copyToken', to, amt: amount(m[1], ctx), tapped: true }]; }],
    // Armored Skyhunter: "if an equipment is put onto the battlefield this way, you may attach it to a creature you control"
    [/^found equipment attach$/, (m, ctx) => ctx.dig ? [{ op: 'attachFoundEquip' }] : null],
    // Zack Fair: "put ~'s counters on that creature and attach an equipment that was attached to ~ to that creature"
    [/^put ~'s counters on that creature and attach an equipment that was attached to ~ to that creature$/, (m, ctx) => /^T\d+$/.test(ctx.last || '') ? [{ op: 'passOn', to: { t: +ctx.last.slice(1) } }] : null],
    [/^punish discard (\d+) x(\d+)$/, (m) => [{ op: 'punish', who: { group: { each: 'opponent' } }, life: +m[1], sacKind: null, discard: true, times: { n: +m[2] } }]],
    [/^vat copy$/, () => [{ op: 'vatCopy' }]],
    // Brainstealer Dragon: "they lose life equal to its mana value" (they: the owner of the permanent that entered)
    [/^(?:they|its owner|that player) loses? life equal to its mana value$/, (m, ctx) => ctx.evOwner ? [{ op: 'loseLife', who: { evOwner: true }, amt: { mvOf: { ev: true } } }] : null],
    // Wound Reflection: each opponent loses as much life as they lost this turn
    [/^each opponent loses life equal to the (?:amount of )?life (?:they|that player) lost this turn$/, () => [{ op: 'loseLife', who: { group: { each: 'opponent' } }, amt: { lostTurn: true } }]],
    [/^(?:you may )?play (?:that card|those cards|it) for as long as (?:it remains|they remain) exiled$/, (m, ctx) => ctx.last === 'exiled' ? [{ op: 'playExiled', forever: true }] : null],
    // Necropotence: the exiled card goes to your hand later
    [/^put (?:it|them|that card|those cards) into your hand$/, (m, ctx) => ctx.last === 'exiled' && !ctx.dig ? [{ op: 'bounce', to: { exiled: true } }] : null],
    // Necropotence's discard trigger, Bojuka-style removal of one card
    [/^exile (it|that card|@t\d+) from (?:your|its owner's|their|that player's) graveyard$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [{ op: 'exile', to: r }] : null; }],
    // Thassa's Oracle (CR 104.2a)
    [/^you win the game$/, () => [{ op: 'winGame' }]],
    // Twenty-Toed Toad: "you win the game if there are twenty or more counters on it or you have twenty or more cards in hand"
    [/^you win the game if there are (\w+) or more counters on (?:it|~) or you have (\w+) or more cards in hand$/, (m) => num(m[1]) != null && num(m[2]) != null ? [{ op: 'winGame', ifAny: { ctrTotalMin: num(m[1]), handMin: num(m[2]) } }] : null],
    // The Skullspore Nexus: a token whose base power and toughness are the total power of the creatures that died
    [/^create an? (.+?) creature token with base power and toughness each equal to the total power of those creatures$/, (m, ctx) => { const r = readTokens('a x/x ' + m[1] + ' creature token'); if (!r || !r.ptX) return null; ctx.last = 'created'; return [Object.assign({ op: 'tokens' }, r, { amt: { n: 1 }, ptX: { batchLkiPow: true } })]; }],
    [new RegExp(`^put (up to ${NUM}|${NUM}) of them on top of your library and the rest on the bottom of your library(?: in (any|a random) order)?$`), (m, ctx) => { if (!ctx.dig) return null; ctx.dig.take = { n: num(m[2] || m[3]), upTo: !!m[2], dest: 'top', filter: 'card' }; ctx.dig.rest = 'bottom'; if (m[4] === 'a random') ctx.dig.random = true; return []; }],
    [new RegExp(`^put (up to ${NUM}|${NUM}) of them on top of your library$`), (m, ctx) => { if (!ctx.dig) return null; ctx.dig.take = { n: num(m[2] || m[3]), upTo: !!m[2], dest: 'top', filter: 'card' }; return []; }],
    [/^ad nauseam$/, () => [{ op: 'adNauseam' }]],
    [/^colossus loop$/, () => [{ op: 'putDrawLoop', filter: 'land', tapped: true }]],
    [/^void play$/, () => [{ op: 'voidPlay' }]],
    [/^scroll rack$/, () => [{ op: 'scrollRack' }]],
    [/^black gate evade (@t\d+)$/, (m, ctx) => { const to = readRef(m[1], ctx); return to ? [{ op: 'evadeMostLife', to }] : null; }],
    [/^skrelv color ward (@t\d+)$/, (m, ctx) => { const to = readRef(m[1], ctx); return to ? [{ op: 'colorWard', to, toxic: 1 }] : null; }],
    // the table keeps no mana pool between steps: mana you add is spent by hand, so keeping it is already the case
    [/^keep mana this turn$/, () => [{ op: 'mana' }]],
    // Cyberdrive Awakener, Rise and Shine: noncreature artifacts become creatures with a base size
    // Hero's Blade, Bladegraft-style: "you may attach ~ to it" (the creature that just entered; no equip cost, CR 301.5c)
    [/^attach ~ to (?:it|that creature)$/, (m, ctx) => ctx.last === 'ev' ? [{ op: 'attach', src: { self: true }, to: { ev: true } }] : null],
    // Tree of Perdition, Tree of Redemption: "exchange target opponent's life total with ~'s toughness" (CR 701.12c: life changes by gaining or losing)
    [/^exchange (@t\d+|your)(?:'s)? life total with ~'s toughness$/, (m, ctx) => { const w = m[1] === 'your' ? { you: true } : readRef(m[1], ctx); return w ? [{ op: 'lifeToughSwap', who: w }] : null; }],
    // Tezzeret the Seeker: "artifacts you control become artifact creatures with base power and toughness 5/5 until end of turn" (every artifact, creatures too)
    [/^artifacts you control become artifact creatures with base (?:pt|power and toughness) (\d+)\/(\d+) until end of turn$/, (m) => [{ op: 'animate', to: { group: { each: 'artifact', ctrl: 'you' } }, p: +m[1], t: +m[2], kws: [], artifact: true }]],
    [/^each noncreature artifact you control becomes a (\d+)\/(\d+) artifact creature until end of turn$/, (m) => [{ op: 'animate', to: { group: { each: 'artifact', adj: ['noncreature'], ctrl: 'you' } }, p: +m[1], t: +m[2], kws: [], artifact: true }]],
    [/^put those counters on ~$/, () => [{ op: 'takeEvCounters' }]],
    // Resourceful Defense: the counters the permanent had as it left go on the target
    [/^put those counters on (@t\d+)$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [{ op: 'takeEvCounters', to: r }] : null; }],
    // Resourceful Defense: "move any number of counters from target permanent you control onto a second target permanent you control"
    [/^move any number of counters from (@t\d+) onto (@t\d+)$/, (m, ctx) => { const a = readRef(m[1], ctx), b = readRef(m[2], ctx); return a && b ? [{ op: 'moveCounters', from: a, to: b }] : null; }],
    [/^move all counters from ~ onto (@t\d+)$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [{ op: 'moveAllCounters', to: r }] : null; }],
    [/^name dig (\d+)$/, (m) => [{ op: 'nameDig', skip: +m[1] }]],
    // Expressive Iteration: three cards, one to hand, one to the bottom, one exiled
    [/^split dig (\d+)$/, (m, ctx) => { ctx.last = 'exiled'; return [{ op: 'digSplit', n: +m[1], dests: ['hand', 'bottom', 'exile'] }]; }],
    // Myr Battlesphere: tap any number of untapped Myr; X is how many you tapped
    [/^battlesphere tap (\w+)$/, (m, ctx) => { ctx.x = true; return [{ op: 'tapGroupX', sub: m[1] }, { op: 'pump', to: { self: true }, p: { x: true }, t: 0 }, { op: 'damage', amt: { x: true }, to: { defending: true }, src: { self: true } }]; }],
    // the real Malakir Rebirth: the creature gains a dies trigger until end of turn, which works as a delayed trigger watching it
    [/^(?:until end of turn, )?(?:that creature|it|(@t\d+)) gains "when (?:~|this creature|it) dies, return it to the battlefield (tapped )?under (your|its owner's) control(?:, then create an? (cursed|monster|royal|sorcerer|virtuous|wicked|young hero) role token attached to it)?\.?"(?: until end of turn)?$/, (m, ctx) => {
      const w = m[1] ? readRef(m[1], ctx) : { t: 0 };
      return w ? [{ op: 'delayed', when: 'dies', watch: w, ops: [{ op: 'reanimate', to: w, fromGrave: true, owner: m[3] !== 'your', tapped: !!m[2] }].concat(m[4] ? [{ op: 'role', kind: m[4], to: w }] : []) }] : null;
    }],
    // Role tokens (CR 111.10s, 303.7): an Aura token with fixed abilities; a player's newest Role on a creature replaces their older one
    [/^create an? (cursed|monster|royal|sorcerer|virtuous|wicked|young hero) role token attached to (@t\d+|it|that creature|~|each creature you control|each other creature you control)$/, (m, ctx) => {
      const w = readRef(m[2], ctx);
      return w ? [{ op: 'role', kind: m[1], to: w }] : null;
    }],
    // Herd Heirloom: "until end of turn, target creature gains trample and \"whenever this creature ...\"" (a granted triggered ability, CR 613.1f)
    // Fake Your Own Death: "target creature gets +2/+0 and gains \"when this creature dies, ...\"" (the pump and the ability share the duration)
    // Vorpal Sword: "until end of turn, ~ gains "whenever equipped creature deals combat damage to a player, that player loses the game.""
    [/^(?:until end of turn, )?(@t\d+|it|that creature|~) (?:gets ([+-]\d+)\/([+-]\d+) and )?gains? (?:(.+?),? and )?"((?:when|whenever|at) [^"]+?)\.?"( until end of turn)?$/, (m, ctx) => {
      if (!/^until end of turn, /.test(m[0]) && !m[6]) return null;
      const r = readRef(m[1], ctx); if (!r) return null;
      const qa = analyze({ name: 'Granted', typeLine: 'Creature', oracle: m[5] + '.' });
      const tr = qa && qa.triggers.length === 1 && qa.triggers[0].status === 'auto' ? qa.triggers[0] : null;
      const kws = m[4] ? kwSplit(m[4].replace(/,$/, '')) : [];
      if (!tr || (m[4] && !kws.length)) return null;
      const p = m[2] ? +m[2] : 0, t = m[3] ? +m[3] : 0;
      return (kws.length || p || t ? [{ op: 'pump', to: r, p, t, kws }] : []).concat([{ op: 'grantTrig', to: r, trig: tr }]);
    }],
    [/^pact dig$/, () => [{ op: 'pactDig' }]],
    [/^agadeem return$/, (m, ctx) => { ctx.x = true; return [{ op: 'distinctMvReturn', kind: 'creature' }]; }],
    [/^secret number wheel$/, () => [{ op: 'secretWheel', n: 7 }]],
    [/^patriarch bidding$/, () => [{ op: 'typeBidding' }]],
    // Angel's Grace: "you can't lose the game this turn and your opponents can't win the game this turn" (CR 104.3)
    // Mirrodin Besieged: "target opponent loses the game"
    [/^(@t\d+|each opponent|that player) loses the game$/, (m, ctx) => { const w = readRef(m[1], ctx); return w ? [{ op: 'playerLoses', who: w }] : null; }],
    [/^you can't lose the game this turn(?: and your opponents can't win the game this turn)?$/, (m) => [{ op: 'cantLoseTurn', oppCantWin: /opponents can't win/.test(m[0]) }]],
    [/^(?:until end of turn, )?damage that would reduce your life total to less than 1 reduces it to 1 instead(?: until end of turn| this turn)?$/, () => [{ op: 'lifeFloorTurn' }]],
    // God-Eternal Oketra: "put it into its owner's library third from the top" (from the graveyard or exile it just went to)
    [/^put (?:it|~) into its owner's library (second|third|fourth|fifth|sixth|seventh) from the top$/, (m, ctx) => ctx.selfMoved ? [{ op: 'selfToLibrary', index: ['second', 'third', 'fourth', 'fifth', 'sixth', 'seventh'].indexOf(m[1]) + 1, fromZones: ['graveyard', 'exile'] }] : null],
    [/^approach sun (\d+)$/, (m) => [{ op: 'if', cond: { castFrom: 'hand', castNamedBefore: true }, ops: [{ op: 'winGame' }], orElse: [{ op: 'selfToLibrary', index: 6 }, { op: 'gainLife', who: { you: true }, amt: { n: +m[1] } }] }]],
    // "you may play that card this turn", "until the end of your next turn, you may play those cards" (CR 611.2)
    [/^(?:play|cast) (?:that card|those cards|them|it|the exiled cards?|(?:the )?cards exiled this way)( without paying (?:its|their) mana costs?)? (?:this turn|until (?:the )?end of (your next )?turn|(until your next end step))( without paying (?:its|their) mana costs?)?$/, (m, ctx) => ctx.last === 'exiled' ? [Object.assign(m[3] ? { op: 'playExiled', endStep: true } : { op: 'playExiled', next: !!m[2] }, /\bcast\b/.test(m[0]) ? { castOnly: true } : {}, m[1] || m[4] ? { free: true } : {})] : null],
    // Tireless Provisioner: "create a food token or a treasure token"
    [/^create an? (food|treasure|clue|blood|map|gold) token or an? (food|treasure|clue|blood|map|gold) token$/, (m) => [{ op: 'tokenChoice', names: [m[1], m[2]].map(w => w[0].toUpperCase() + w.slice(1)) }]],
    [/^(?:until (?:the )?end of (your next )?turn, )?you may (?:play|cast) (?:that card|those cards|them|it|the exiled cards?)( without paying (?:its|their) mana costs?)?(?: this turn| until (?:the )?end of (your next )?turn)?( without paying (?:its|their) mana costs?)?$/, (m, ctx) => ctx.last !== 'exiled' ? null : /^you may cast (?:that card|it)$/.test(m[0]) ? [{ op: 'castExiledNow' }] : [Object.assign({ op: 'playExiled', next: !!(m[1] || m[3]) }, /\bcast\b/.test(m[0]) ? { castOnly: true } : {}, m[2] || m[4] ? { free: true } : {})]],
    // Chandra, Torch of Defiance: "you may cast that card" with no time given: cast it now, as this resolves (CR 608.2g)
    [/^cast (?:that card|the exiled card)$/, (m, ctx) => ctx.last === 'exiled' ? [{ op: 'castExiledNow' }] : null],
    [/^(?:until your next end step, you may (?:play|cast) (?:that card|those cards|them|it|the exiled cards?)|you may (?:play|cast) (?:that card|those cards|them|it|the exiled cards?) until your next end step)$/, (m, ctx) => ctx.last === 'exiled' ? [Object.assign({ op: 'playExiled', endStep: true }, /\bcast\b/.test(m[0]) ? { castOnly: true } : {})] : null],
    [/^proliferate$/, () => [{ op: 'proliferate' }]],
    // Contagion Engine: "proliferate, then proliferate again"
    [/^proliferate again$/, () => [{ op: 'proliferate' }]],
    // Contagion Engine: "proliferate twice"
    [/^proliferate twice$/, () => [{ op: 'proliferate' }, { op: 'proliferate' }]],
    // Fists of Flame: "+1/+0 for each card you've drawn this turn" counts at resolution, after its own draw (CR 608.2h)
    [/^(@t\d+) gains (\w+) and gets \+1\/\+0 for each card you've drawn this turn until end of turn$/, (m, ctx) => { const r = readRef(m[1], ctx); return r && KEYWORDS[m[2]] ? [{ op: 'pump', to: r, p: { drewTurn: true }, t: 0, kws: [m[2]] }] : null; }],
    // Ripples of Potential: "proliferate, then choose any number of permanents you control that had a counter put on them this way. those permanents phase out."
    [/^(?:then )?choose any number of permanents you control that had a counter put on them this way$/, (m, ctx) => { ctx.last = 'found'; return [{ op: 'chooseProlif' }]; }],
    [/^(?:those permanents|those creatures|they) phase out$/, (m, ctx) => ctx.last === 'found' ? [{ op: 'phaseOut', to: { found: true } }] : null],
    [/^gain (\d+|x) life$/, (m, ctx) => [{ op: 'gainLife', who: { you: true }, amt: amount(m[1], ctx) }]],
    // "you may pay 2 life. if you do / when you do, ..."
    [/^pay (\d+|x) life$/, (m, ctx) => [{ op: 'payLife', amt: amount(m[1], ctx) }]],
    // Growth Spiral, Sneak Attack: "put a land card from your hand onto the battlefield"
    // Ghalta, Stampede Tyrant: "put any number of creature cards from your hand onto the battlefield"
    // Flare of Fortitude: "until end of turn, your life total can't change, and permanents you control gain hexproof and indestructible"
    [/^(?:until end of turn, )?your life total can't change(?: this turn| until end of turn)?, and permanents you control gain ((?:hexproof|indestructible|shroud)(?:(?:,|,? and) (?:hexproof|indestructible|shroud))*)(?: until end of turn)?$/, (m) => [{ op: 'lifeLockTurn' }, { op: 'pump', to: { group: { each: 'permanent', adj: [], ctrl: 'you' } }, p: 0, t: 0, kws: m[1].split(/,? and |, /).map(k => k.trim()).filter(Boolean) }]],
    [/^(?:until end of turn, )?your life total can't change(?: this turn| until end of turn)?$/, () => [{ op: 'lifeLockTurn' }]],
    // Archway of Innovation: mana is paid by hand at this table, so improvise or convoke is a reminder (CR 702.126, 702.51)
    [/^the next spell you cast this turn has (improvise|convoke)$/, (m) => [{ op: 'note', text: m[1] === 'improvise' ? 'The next spell you cast this turn has improvise: each artifact you tap pays for {1}.' : 'The next spell you cast this turn has convoke: each creature you tap pays for {1} or one mana of its color.' }]],
    // Ugin, the Spirit Dragon: "put up to seven permanent cards from your hand onto the battlefield"
    [new RegExp(`^put up to ${NUM} (.+?) cards from your hand onto the battlefield( tapped)?$`), (m, ctx) => { const a = amount(m[1], ctx); const f = searchFilter(m[2] + ' card'); if (!f || !a || a.n == null) return null; ctx.last = 'found'; return [Object.assign({ op: 'putFromHand', tapped: !!m[3], any: true, upTo: a.n }, f)]; }],
    // Ugin, the Spirit Dragon: "-X: exile each permanent with mana value X or less that's one or more colors"
    [/^draw-hand-diff (\d+)$/, (m) => [{ op: 'draw', who: { you: true }, amt: { handDiff: +m[1] } }]],
    [/^exile each permanent with mana value x or less that's one or more colors$/, (m, ctx) => { ctx.x = true; return [{ op: 'exile', to: { group: { each: 'permanent', adj: ['colored'], mvMax: 'X' } } }]; }],
    [/^put ~ from your hand onto the battlefield( tapped)?$/, (m) => [{ op: 'selfFromHand', tapped: !!m[1] }]],
    // Derevi: "put ~ onto the battlefield from the command zone" (an ability that works only from the command zone, CR 113.6)
    [/^put ~ onto the battlefield from the command zone$/, () => [{ op: 'selfFromCmd' }]],
    [/^put any number of (.+?) cards from your hand onto the battlefield( tapped)?$/, (m, ctx) => { const f = searchFilter(m[1] + ' card'); if (!f) return null; ctx.last = 'found'; return [Object.assign({ op: 'putFromHand', tapped: !!m[2], any: true }, f)]; }],
    // Kodama of the East Tree: "a permanent card with equal or lesser mana value" than the one that entered
    [/^put an? (.+?) card with equal or lesser mana value from your hand onto the battlefield$/, (m, ctx) => { const f = searchFilter(m[1] + ' card'); if (!f) return null; ctx.last = 'found'; return [Object.assign({ op: 'putFromHand', tapped: false, mvMaxEv: true, tagSrc: true }, f)]; }],
    // Anticausal Vestige: "a permanent card with mana value less than or equal to the number of lands you control"
    [/^put (?:a|an|up to one) (.+?) card with mana value (?:(\d+) or less|less than or equal to (.+?)) from your hand onto the battlefield( tapped)?$/, (m, ctx) => { const f = searchFilter(m[1] + ' card'); if (!f) return null; const cap = m[2] != null ? { mvMax: +m[2] } : (() => { const a = readCount(m[3], ctx); return a ? { mvMaxAmt: a } : null; })(); if (!cap) return null; ctx.last = 'found'; return [Object.assign({ op: 'putFromHand', tapped: !!m[4] }, f, cap)]; }],
    // Ilharg, the Raze-Boar: "put a creature card from your hand onto the battlefield tapped and attacking"
    [/^put an? (.+?) card from your hand onto the battlefield tapped and attacking$/, (m, ctx) => { const f = searchFilter(m[1] + ' card'); if (!f) return null; ctx.last = 'found'; return [Object.assign({ op: 'putFromHand', tapped: true, attacking: true }, f)]; }],
    // Ilharg: "return that creature to your hand at the beginning of the next end step" (only while it's still on the battlefield)
    [/^return (?:that creature|it|that card|those creatures) to (?:your|its owner's|their owners') hands? at the beginning of the next end step$/, (m, ctx) => ctx.last === 'found' ? [{ op: 'delayed', when: 'nextEnd', ops: [{ op: 'bounce', to: { found: true, onBf: true } }] }] : null],
    [/^put (?:a|an|up to one) (.+?) cards? from your hand onto the battlefield( tapped)?$/, (m, ctx) => { const f = searchFilter(m[1] + ' card'); if (!f) return null; ctx.last = 'found'; return [Object.assign({ op: 'putFromHand', tapped: !!m[2] }, f)]; }],
    // Takenuma, Satyr Wayfinder: "return a creature card from your graveyard to your hand" (no target)
    // Lively Dirge: "return up to two creature cards with total mana value 4 or less from your graveyard to the battlefield" (chosen on resolution)
    [/^return (up to )?(two|three|four|five) (.+?) cards( with total mana value (\d+) or less)? from your graveyard to (?:your hand|the battlefield( tapped)?)$/, (m) => { const f = searchFilter(m[3] + ' card'); if (!f) return null; const o = Object.assign({ op: 'graveToHand', dest: /battlefield/.test(m[0]) ? 'battlefield' : 'hand', tapped: !!m[6], n: num(m[2]), upTo: !!m[1] }, f); if (m[4]) o.totalMvMax = +m[5]; return [o]; }],
    // Rise of the Witch-king: "return another permanent card from your graveyard" (not the one just sacrificed)
    // Tyvar, Jubilant Brawler: "you may return a creature card with mana value 2 or less from your graveyard to the battlefield" (chosen on resolution, no target)
    [new RegExp(`^(you may )?return an? (permanent|creature|artifact|enchantment) card with mana value ${NUM} or less from your graveyard to the battlefield$`), (m) => { const f = searchFilter(m[2] + ' card'); const n = num(m[3]); return f && typeof n === 'number' ? [Object.assign({ op: 'graveToHand', dest: 'battlefield', tapped: false, mvMax: n }, m[1] ? { optional: true } : {}, f)] : null; }],
    [/^(you may )?return another (permanent|creature|artifact|enchantment) card from your graveyard to the battlefield$/, (m) => { const f = searchFilter(m[2] + ' card'); return f ? [Object.assign({ op: 'graveToHand', dest: 'battlefield', tapped: false, notSacd: true }, m[1] ? { optional: true } : {}, f)] : null; }],
    [/^return (?:a|an|up to one) (.+?) cards? from your graveyard to (?:your hand|the battlefield( tapped)?)$/, (m, ctx) => { const f = searchFilter(m[1] + ' card'); if (!f) return null; return [Object.assign({ op: 'graveToHand', dest: /battlefield/.test(m[0]) ? 'battlefield' : 'hand', tapped: !!m[2] }, f)]; }],
    // Command Beacon
    // costs paid inside an effect ("you may tap an untapped creature you control. if you do, ...")
    // "remove a +1/+1 counter from a creature you control" as a cost inside an effect (you choose which; nothing to remove means it didn't happen)
    [/^remove (a|an|one) ([+\-]1\/[+\-]1|[a-z]+) counter from (a creature|an artifact|a permanent|a creature or artifact|another creature) you control$/, (m) => [{ op: 'rmCounterOwn', kind: m[2], among: m[3].replace(/^(?:an?|another) /, ''), other: /^another/.test(m[3]) }]],
    [/^tap (an|one|two|three|another) untapped (creature|artifact|land|permanent|artifact or creature|plains|island|swamp|mountain|forest)(?:e?s)? you control$/, (m) => [{ op: 'tapOwn', n: ({ an: 1, one: 1, another: 1, two: 2, three: 3 })[m[1]], kind: m[2], other: m[1] === 'another' }]],
    [/^exile (a|one|two|three|four|five|six|seven|eight|nine|ten) (?:(creature|land|artifact|instant or sorcery|nonland|permanent) )?cards? from your graveyard$/, (m) => [{ op: 'exileGyCard', n: m[1] === 'a' ? 1 : num(m[1]), kind: m[2] || null }]],
    // "sacrifice an artifact or creature", "sacrifice another creature or artifact": either kind will do
    // Wilhelt, the Rotcleaver: "sacrifice a zombie" (one creature type)
    [/^sacrifice (a|an|another) ([a-z]+)$/, (m) => /^(?:artifact|creature|enchantment|land|planeswalker|permanent|token|food|clue|treasure|map|battle|card|nonland)$/.test(m[2]) || GROUP_NOT_SUB.has(m[2]) ? null : [{ op: 'sacrifice', who: { you: true }, amt: { n: 1 }, kind: m[2], other: m[1] === 'another' }]],
    [/^sacrifice (a|an|another) (artifact|creature|enchantment|land|planeswalker) or (artifact|creature|enchantment|land|planeswalker)$/, (m) => [{ op: 'sacrifice', who: { you: true }, amt: { n: 1 }, kind: m[2] + ' or ' + m[3], other: m[1] === 'another' }]],
    [new RegExp(`^sacrifice (a|an|another|one|two|three|four|five|x|\\d+) (creatures?|artifacts?|lands?|permanents?|enchantments?|nonland permanents?|tokens?|foods?|clues?|treasures?|blood tokens?|maps?)$`), (m, ctx) => [{ op: 'sacrifice', who: { you: true }, amt: amount(m[1] === 'another' || m[1] === 'an' ? 'a' : m[1], ctx), kind: m[2].replace(/ tokens?$/, '').replace(/s$/, ''), other: m[1] === 'another' }]],
    [/^horn top$/, () => [{ op: 'topToHandIf', filter: 'creature', chosen: true, optional: true }]],
    // Selvala: the creature that entered must have the greatest power, then its controller may draw
    [/^selvala draw$/, () => [{ op: 'selvalaDraw' }]],
    // Silence
    [/^your opponents can't cast spells this turn$/, () => [{ op: 'silence' }]],
    // Orim's Chant: one target player is silenced; "creatures can't attack this turn" covers every creature
    [/^(@t\d+) can't cast spells this turn$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [{ op: 'silencePlayer', who: r }] : null; }],
    [/^creatures can't attack this turn$/, () => [{ op: 'noAttacksTurn' }]],
    // Archfiend of Depravity: "that player chooses up to two creatures they control, then sacrifices the rest"
    [new RegExp(`^keepn (that player|each player|each opponent) :: (up to )?(${NUM})$`), (m, ctx) => { const who = m[1] === 'that player' ? readRef('that player', ctx) : { group: { each: m[1] === 'each player' ? 'player' : 'opponent' } }; return who ? [{ op: 'keepN', who, n: num(m[3]), kind: 'creature', upTo: !!m[2] }] : null; }],
    // Relentless Assault: the creatures that attacked this turn untap now
    [/^untap all creatures that attacked this turn$/, () => [{ op: 'untapAttacked' }]],
    [/^your opponents can't cast noncreature spells this turn$/, () => [{ op: 'silence', nonCreature: true }]],
    // Forgotten Ancient
    [/^(?:you may )?move any number of \+1\/\+1 counters from ~ onto other creatures$/, () => [{ op: 'spreadCounters', kind: '+1/+1' }]],
    [/^pact pay ((?:\{[^}]+\})+)$/, (m) => [{ op: 'delayed', when: 'yourUpkeep', ops: [{ op: 'payOrLose', mana: m[1].toUpperCase() }] }]],
    // bounce lands: "return a land you control to its owner's hand" (no target)
    // the Invasion Lairs: "return a non-Lair land you control to its owner's hand"
    [/^return an? non-?([a-z]+) land you control to its owner's hand$/, (m) => [{ op: 'returnOwn', kind: 'non' + m[1] + ' land' }]],
    // Public Thoroughfare: "tap an untapped artifact or land you control" (not targeted)
    [/^tap (an?|another) untapped ((?:artifact|creature|land|enchantment)(?: or (?:artifact|creature|land|enchantment))?) you control$/, (m) => [Object.assign({ op: 'tapOwn', kind: m[2] }, m[1] === 'another' ? { other: true } : {})]],
    [/^return (a|an|another) (untapped )?(land|creature|artifact|enchantment|permanent|nonland permanent|plains|island|swamp|mountain|forest) you control to its owner's hand$/, (m) => [Object.assign({ op: 'returnOwn', kind: m[3] }, m[2] ? { untapped: true } : {}, m[1] === 'another' ? { other: true } : {})]],
    // Eerie Ultimatum
    // Malcolm, Alluring Scoundrel: the card discarded by this same ability
    [/^(?:you may )?cast the discarded card without paying its mana cost$/, () => [{ op: 'castDiscarded', free: true }]],
    [/^return any number of permanent cards with different names from your graveyard to the battlefield$/, () => [{ op: 'returnDistinct' }]],
    [/^return all permanent cards with mana value (\d+) or less from your graveyard to the battlefield$/, (m) => [{ op: 'massReturn', mvMax: +m[1] }]],
    // the Ring tempts you (CR 701.54): choose a Ring-bearer, and the Ring gains its next ability
    [/^the ring tempts you$/, () => [{ op: 'ringTempts' }]],
    // Brilliant Restoration: "return all artifact and enchantment cards from your graveyard to the battlefield"
    [/^return all (artifact|enchantment|creature|land|planeswalker) (?:and|or) (artifact|enchantment|creature|land|planeswalker) cards from your graveyard to the battlefield$/, (m) => [{ op: 'massReturn', kinds: [m[1], m[2]] }]],
    [/^return all creature cards with power (\d+) or less from your graveyard to your hand$/, (m) => [{ op: 'massReturn', powMax: +m[1], creatureOnly: true, toHand: true }]],
    [/^you and (@t\d+) each draw a card$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [{ op: 'draw', who: { you: true }, amt: { n: 1 } }, { op: 'draw', who: r, amt: { n: 1 } }] : null; }],
    // Aetherflux Reservoir (current wording): "for each other spell you've cast this turn" counts on resolution (CR 608.2h)
    [/^you gain 1 life for each other spell you've cast this turn$/, () => [{ op: 'gainLife', who: { you: true }, amt: { otherSpellsCast: true } }]],
    // Aetherflux Reservoir: counted as it resolves, this spell included (CR 608.2h)
    [/^you gain 1 life for each spell you've cast this turn$/, () => [{ op: 'gainLife', who: { you: true }, amt: { castThisTurn: true } }]],
    [/^you gain (?:1 life for each (?:other )?spells? you've cast (?:before it this turn|this turn before it)|life equal to the number of (?:other )?spells you've cast (?:before it this turn|this turn before it))$/, () => [{ op: 'gainLife', who: { you: true }, amt: { spellsBefore: true } }]],
    [/^each creature deals 1 damage to its controller$/, () => [{ op: 'selfPing', n: 1 }]],
    // endure (CR 701.63): "~ endures 2" puts N +1/+1 counters on it or creates an N/N white Spirit token
    [new RegExp(`^(~|it|that creature|@t\\d+) endures (${NUM}|x)$`), (m, ctx) => { const to = readRef(m[1], ctx); if (!to) return null; return [{ op: 'endure', to, amt: m[2] === 'x' ? { x: 1 } : amount(m[2], ctx) }]; }],
    // Vengeful Ancestor: "it deals 1 damage to its controller" (the attacking creature is the source)
    [/^(?:it|that creature) deals (\d+) damage to its controller$/, (m) => [{ op: 'selfPing', n: +m[1], ev: true }]],
    // bolster N (CR 701.39): N +1/+1 counters on the creature you control with the least toughness
    [/^bolster (\w+)$/, (m, ctx) => [{ op: 'bolster', amt: amount(m[1], ctx) }]],
    // explore (CR 701.44): reveal the top card; a land goes to hand, otherwise a +1/+1 counter and the card may go to the graveyard
    [/^(~|it|that creature|@t\d+) explores(?:, then (?:it|~) explores again| twice| again)?$/, (m, ctx) => { const r = m[1] === '~' || (m[1] === 'it' && !ctx.last) ? { self: true } : readRef(m[1], ctx); if (!r) return null; const o = { op: 'explore', to: r }; return /then|twice/.test(m[0]) ? [o, Object.assign({}, o)] : [o]; }],
    // connive (CR 701.50): draw, then discard; a nonland discard puts a +1/+1 counter on it
    // connive N (CR 701.50e): Spymaster's Vault
    [new RegExp(`^(~|it|@t\\d+|target creature you control) connives ${NUM}$`), (m, ctx) => { const r = m[1] === '~' || m[1] === 'it' ? { self: true } : readRef(m[1], ctx); const a = amount(m[2], ctx); return r && a ? [{ op: 'connive', to: r, amt: a }] : null; }],
    // Lethal Scheme: each creature tapped to convoke it connives
    [/^each creature that convoked ~ connives$/, () => [{ op: 'connive', to: { convoked: true }, each: true }]],
    [/^(?:(~|it|target creature you control) )?connives?$/, (m, ctx) => { const r = !m[1] || m[1] === '~' || m[1] === 'it' ? { self: true } : readRef(m[1], ctx); return r ? [{ op: 'connive', to: r }] : null; }],
    [/^permanents your opponents control lose hexproof and indestructible until end of turn$/, () => [{ op: 'shadowspear' }]],
    // Arcane Lighthouse
    [/^lighthouse$/, () => [{ op: 'lighthouse' }]],
    [/^creatures your opponents control attack this turn if able$/, () => [{ op: 'mustAttackOpps' }]],
    [/^chaos warp (@t\d+)$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [{ op: 'chaos', to: r }] : null; }],
    // Ratadrabik of Urborg: "create a token that's a copy of that creature, except it's not legendary and it's a 2/2 black zombie in addition to its other colors and types" (CR 707.9b)
    [/^create a token that's a copy of (it|that creature), except it's not legendary and it's a (\d+)\/(\d+) (white|blue|black|red|green) ([a-z]+) in addition to its other colors and types$/, (m, ctx) => { const to = readRef(m[1], ctx); if (!to) return null; ctx.last = 'created'; return [{ op: 'copyToken', to, amt: { n: 1 }, notLegendary: true, setPT: { p: +m[2], t: +m[3] }, addColors: [{ white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' }[m[4]]], addSubs: [m[5]] }]; }],
    // Delina, Wild Mage: 'create a tapped and attacking token that's a copy of that creature, except it's not legendary and it has "at end of combat, exile ~."'
    [/^create (?:a|one) (tapped and attacking )?token that's a copy of (@t\d+|it|that creature)(, except (?:it's not|it isn't) legendary)?(?: and it has "at end of combat, exile (?:~|this creature|this token|it)\.?")?$/, (m, ctx) => { const to = readRef(m[2], ctx); if (!to) return null; const op = { op: 'copyToken', to, amt: { n: 1 } }; if (m[1]) { op.tapped = true; op.attacking = true; } if (m[3]) op.notLegendary = true; if (/at end of combat/.test(m[0])) op.exileEndCombat = true; ctx.last = 'created'; return [op]; }],
    [/^teferi protection$/, () => [{ op: 'protectPlayer', lifeLock: true }, { op: 'phaseOut' }]],
    // Galadriel's Dismissal: "each creature target player controls phases out"
    [/^((?:each|all) .+?) phases? out$/, (m) => { const g = readGroup(m[1]); return g ? [{ op: 'phaseOut', to: { group: g } }] : null; }],
    [/^(@t\d+|it|that creature|~) phases? out$/, (m, ctx) => { const to = readRef(m[1], ctx); return to ? [{ op: 'phaseOut', to }] : null; }],
    // Spellskite, Hydroelectric Specimen: "change the target of target spell or ability to ~" (CR 115.7)
    [/^change (?:the|a) target of (@t\d+)( with a single target)? to ~$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [{ op: 'retarget', to: r, toSelf: true, single: !!m[2] }] : null; }],
    [/^(?:choose new targets for|change the target of) (@t\d+)( with a single target)?$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [Object.assign({ op: 'retarget', to: r }, m[2] ? { single: true } : {})] : null; }],
    [/^(?:then )?amass ([a-z]+) (\d+)$/, (m) => [{ op: 'amass', type: m[1], n: +m[2] }]],
    // Barad-dûr: "amass orcs x"
    [/^(?:then )?amass ([a-z]+) x$/, (m, ctx) => [{ op: 'amass', type: m[1], amt: amount('x', ctx) }]],
    // The Aetherspark: "add ten mana of any one color" outside a mana ability (a loyalty ability)
    [/^add (two|three|four|five|six|seven|eight|nine|ten) mana of any one color$/, (m) => [{ op: 'manaAmt', amt: { n: num(m[1]) }, anyOne: true }]],
    // Jaxis, the Troublemaker: 'it gains haste and "when ~ dies, draw a card."' on the token it just made (like blitz, CR 702.152a)
    [/^(?:it|that token|the token) gains haste and "when (?:~|this token|this creature) dies, draw a card\.?"$/, (m, ctx) => { if (ctx.last !== 'created') return null; return [{ op: 'pump', to: { created: true }, p: 0, t: 0, kws: ['haste'] }, { op: 'diesDraw', to: { created: true } }]; }],
    // Dreadhorde Invasion: "you lose 1 life and amass zombies 1"
    [/^you lose (\d+) life and amass ([a-z]+) (\d+)$/, (m) => [{ op: 'loseLife', who: { you: true }, amt: { n: +m[1] } }, { op: 'amass', type: m[2], n: +m[3] }]],
    [/^(@t\d+|its controller|that player|that creature's controller) manifests the top card of (?:their|your|his or her) library$/, (m, ctx) => { const w = readRef(m[1], ctx); return w ? [{ op: 'manifest', who: w }] : null; }],
    // Isochron Scepter (imprint): "you may exile an instant card with mana value 2 or less from your hand"
    [/^(you may )?exile an? ([a-z, ]+?) card with mana value (\d+) or less from your hand$/, (m, ctx) => { ctx.last = 'exiled'; return [{ op: 'exileFromHand', filter: m[2].replace(/,/g, ''), mvMax: +m[3], may: !!m[1] }]; }],
    // Isochron Scepter: "you may copy the exiled card. if you do, you may cast the copy without paying its mana cost" (CR 707.12)
    [/^(?:you may )?copy the exiled card$/, () => [{ op: 'castImprintCopy' }]],
    [/^(?:if you do, )?(?:you may )?cast the copy without paying its mana cost$/, () => []],
    [/^exile an? ([a-z, ]+?) card from your hand$/, (m, ctx) => { ctx.last = 'exiled'; return [{ op: 'exileFromHand', filter: m[1].replace(/,/g, '') }]; }],
    [/^cast a spell with mana value (\d+) or less from your hand without paying its mana cost$/, (m) => [{ op: 'freeCast', mvMax: +m[1] }]],
    // Electrodominance: "you may cast a spell with mana value x or less from your hand without paying its mana cost"
    [/^(?:you may )?cast a spell with mana value x or less from your hand without paying its mana cost$/, (m) => [{ op: 'freeCast', mvAmt: { n: 'X' }, may: /^you may/.test(m[0]) }]],
    // "you may cast an instant or sorcery spell with mana value 3 or less from your hand without paying its mana cost"
    [/^(?:you may )?cast (?:a|an) ((?:artifact|creature|enchantment|instant|sorcery|planeswalker|battle|noncreature|historic)(?:,? (?:or|and\/or) (?:artifact|creature|enchantment|instant|sorcery|planeswalker|battle))?) spell with mana value (\d+) or less from your hand without paying its mana cost$/, (m) => [{ op: 'freeCast', mvMax: +m[2], types: m[1].split(/,? (?:or|and\/or) /), may: true }]],
    [/^play the exiled card without paying its mana cost(?: if (.+))?$/, (m) => { const c = m[1] ? parseCond(m[1]) : null; return [{ op: 'playHideaway', cond: c, condText: m[1] && !c ? m[1] : null }]; }],
    [/^put your commander into your hand from the command zone$/, () => [{ op: 'cmdToHand' }]],
    // Hellkite Courser: the commander comes in with haste and goes home at the next end step (CR 603.7)
    [/^@courser$/, () => [{ op: 'cmdToBf', haste: true }, { op: 'delayed', when: 'nextEnd', ops: [{ op: 'toCommand', to: { found: true } }] }]],
    // Myriad Landscape: two basics that share a land type
    [/^search your library for up to two basic land cards that share a land type, put them onto the battlefield tapped(?:, then shuffle)?$/, (m, ctx) => { ctx.last = 'found'; return [{ op: 'search', amt: { n: 2 }, dest: 'battlefield', tapped: true, filter: 'basic land', shareType: true }]; }],
    // The One Ring, Teferi's Protection
    [/^you gain protection from everything until your next turn$/, () => [{ op: 'protectPlayer' }]],
    // Atarka's Command, Skullcrack: nobody (or no opponent) can gain life for the rest of the turn
    [/^(your opponents|players) can't gain life this turn$/, (m) => [{ op: 'noGainTurn', scope: m[1] === 'players' ? 'all' : 'opp' }]],
    // Sylvan Library (CR 121.6: cards drawn this turn)
    [/^sylvan library$/, () => [{ op: 'sylvan' }]],
    [/^add .+ for each .+$/, () => [{ op: 'mana' }]],
    [/^discover (\d+)$/, (m) => [{ op: 'cascade', max: +m[1], discover: true }]],
    // Nine-Lives Familiar: "return it to the battlefield with one fewer revival counter on it at the beginning of the next end step" (the count it died with, CR 603.10a)
    [/^return (?:it|~) to the battlefield with one fewer ([a-z]+|[+-]1\/[+-]1) counter on it at the beginning of the next end step$/, (m, ctx) => ctx.last === 'self' || ctx.last == null ? [{ op: 'delayed', when: 'nextEnd', ops: [{ op: 'reanimate', to: { self: true }, tapped: false, owner: false, enterCounter: { kind: m[1], n: { evCounterLess: m[1] } } }] }] : null],
    // Monstrous Vortex: "discover X, where X is that spell's mana value" (the "where" part fills in the amount)
    [/^discover x$/, () => [{ op: 'cascade', amt: { x: 1 }, discover: true }]],
    // Twincast, Reverberate: copy a spell on the stack (CR 707.10)
    // Sevinne's Reclamation: the copy chooses its own targets, since the first ones have already been returned
    [/^copy ~ and (?:you )?may choose (?:a )?new targets? for the copy$/, () => [{ op: 'copySpell', to: { self: true }, newTargets: true }]],
    // Hunter's Insight: "whenever that creature deals combat damage to a player or planeswalker this turn, draw that many cards" (a delayed trigger, CR 603.7)
    [/^whenever (that creature|it|@t\d+) deals combat damage to a player(?: or planeswalker)? this turn, (.+)$/, (m, ctx) => { const w = readRef(m[1], ctx); const sub = w && parseEffect(m[2], null, { evAmt: true }); return sub && sub.status === 'auto' && sub.ops.length && !(sub.targets || []).length ? [{ op: 'delayed', when: 'combatDamage', watch: w, ops: sub.ops }] : null; }],
    // Phyrexian Obliterator: "that source's controller sacrifices that many permanents of their choice"
    [/^that source's controller sacrifices that many (permanents|creatures|lands)(?: of their choice)?$/, (m) => [{ op: 'sacrifice', who: { caster: true }, amt: { evAmt: true }, kind: m[1].replace(/s$/, '') }]],
    // Thirst for Knowledge: "then discard two cards unless you discard an artifact card"
    [new RegExp(`^(?:then )?discard ${NUM} cards unless you discard (?:a|an) (artifact|creature|land|enchantment|instant|sorcery|nonland) card$`), (m, ctx) => [{ op: 'discardUnless', amt: amount(m[1], ctx), kind: m[2] }]],
    // Massacre Girl: "whenever a creature dies this turn, each creature other than ~ gets -1/-1 until end of turn" (a delayed trigger, CR 603.7c)
    [/^whenever a creature dies this turn, (.+)$/, (m, ctx) => { const sub = parseEffect(m[1], null, {}); return sub && sub.status === 'auto' && sub.ops.length && !(sub.targets || []).length ? [{ op: 'delayed', when: 'anyCreatureDies', ops: sub.ops }] : null; }],
    [/^counter (?:that spell|it)$/, (m, ctx) => ctx.castEv ? [{ op: 'counter', to: { ev: true } }] : null],   // Chalice of the Void
    // Thousand-Year Storm: one copy for each other instant and sorcery cast before it this turn
    [/^copy it for each other instant and sorcery spell you've cast before it this turn$/, (m, ctx) => ctx.castEv ? [{ op: 'stormEv', amt: { isBefore: true } }] : null],
    [/^copy (?:it|that spell)( and (?:you )?may choose new targets for the copy)?$/, (m, ctx) => ctx.castEv ? [{ op: 'copySpell', to: { ev: true }, newTargets: !!m[1] }] : null],
    [/^copy (@t\d+)(?: (?:once|twice))?$/, (m, ctx) => { const to = readRef(m[1], ctx); return to ? [{ op: 'copySpell', to }] : null; }],
    [/^(?:you may )?choose new targets for (?:the|that) cop(?:y|ies)$/, () => [{ op: 'copyRetarget' }]],
    [/^copy that ability$/, (m, ctx) => ctx.actEv ? [{ op: 'copySpell', to: { ev: true } }] : null],
    // Kiki-Jiki, Spark Double style token copies (CR 707.2)
    // Ocelot Pride: "for each token you control that entered this turn, create a token that's a copy of it"
    // Renewed Solidarity: "... token you control of the chosen type that entered this turn ..."
    [/^for each (token|creature token|artifact token) you control( of the chosen type)? that entered(?: the battlefield)? this turn, create a token that's a copy of (?:it|that token)$/, (m, ctx) => { ctx.last = 'created'; const g = { each: m[1] === 'creature token' ? 'creature' : m[1] === 'artifact token' ? 'artifact' : 'permanent', adj: ['token'], ctrl: 'you', enteredTurn: true }; if (m[2]) g.subtype = '@chosen'; return [{ op: 'copyToken', to: { group: g }, amt: { n: 1 } }]; }],
    // Second Harvest: "for each token you control, create a token that's a copy of that permanent"
    [/^for each (?:token|creature token|artifact token) you control, create a token that's a copy of that (?:permanent|token|creature)$/, (m, ctx) => { const adj = ['token']; const each = /creature token/.test(m[0]) ? 'creature' : /artifact token/.test(m[0]) ? 'artifact' : 'permanent'; ctx.last = 'created'; return [{ op: 'copyToken', to: { group: { each, adj, ctrl: 'you' } }, amt: { n: 1 } }]; }],
    // Electroduplicate: the copy has haste and a sacrifice trigger of its own (CR 707.9b)
    [/^create a token that's a copy of (@t\d+|it|that creature), except it has haste and ["“]?at the beginning of the end step, sacrifice (?:~|this token|this creature)\.?["”]?$/, (m, ctx) => { const to = readRef(m[1], ctx); if (!to) return null; ctx.last = 'created'; return [{ op: 'copyToken', to, amt: { n: 1 }, addKws: ['haste'], addText: 'At the beginning of the end step, sacrifice this token.' }]; }],
    // Astral Dragon: "create two tokens that are copies of target noncreature permanent, except they're 3/3 dragon creatures in addition to their other types, and they have flying" (CR 707.9b)
    [new RegExp(`^create ${NUM} tokens? that(?:'s| are) (?:a )?cop(?:y|ies) of (@t\\d+|it), except (?:it's an?|they're) (\\d+)\\/(\\d+) ([a-z]+) creatures? in addition to (?:its|their) other types(?:, and (?:it has|they have) (flying|haste|trample|vigilance|reach))?$`), (m, ctx) => { const to = readRef(m[2], ctx); if (!to) return null; ctx.last = 'created'; return [Object.assign({ op: 'copyToken', to, amt: amount(m[1], ctx), addTypes: ['creature'], addSubs: [m[5]], setPT: { p: +m[3], t: +m[4] } }, m[6] ? { addKws: [m[6]] } : {})]; }],
    [new RegExp(`^create (?:${NUM}) tokens? that(?:'s| are) (?:a )?cop(?:y|ies) of (@t\\d+|~|it|that creature|equipped creature|enchanted creature|enchanted artifact|enchanted permanent)(?:, except (?:it|they|the tokens?) (?:has|have) ((?:flying|haste|trample|vigilance|lifelink|deathtouch|menace|reach|first strike|double strike|hexproof|indestructible)(?:(?:,|,? and) (?:flying|haste|trample|vigilance|lifelink|deathtouch|menace|reach|first strike|double strike|hexproof|indestructible))*)(?: and (?:it isn't|they aren't) legendary)?|, except (?:it isn't|they aren't|the tokens? (?:isn't|aren't)) legendary(?: and (?:has|have) haste)?|, except (?:it's|they're) legendary|, except (?:it's an?|they're) (artifact|enchantment)s? in addition to (?:its|their) other types| that's tapped and attacking)?$`), (m, ctx) => { const to = readRef(m[2], ctx); if (!to) return null; const op = { op: 'copyToken', to, amt: amount(m[1], ctx) }; if (m[4]) op.addTypes = [m[4]]; if (/except (?:it's|they're) legendary$/.test(m[0])) op.legendary = true; if (m[3]) op.addKws = m[3].split(/,? and |, /).map(k => k.trim()).filter(Boolean); else if (/haste/.test(m[0])) op.haste = true; if (/(?:isn't|aren't) legendary/.test(m[0])) op.notLegendary = true; ctx.last = 'created'; return [op]; }],
    [/^sacrifice (it|them|that token|those tokens|the token|the tokens|the creature|that creature|that permanent)$/, (m, ctx) => { const r = readRef(m[1], ctx); if (!r) return null; return r.self ? [{ op: 'sacSelf' }] : [{ op: 'sacRef', to: r }]; }],
    // Ephemerate, Cloudshift, Restoration Angel: blink (exile, then back right away)
    [/^flicker (@t\d+|~)(?: and (@t\d+))? under (your|owner)( tapped)?$/, (m, ctx) => { const ops = [m[1], m[2]].filter(Boolean).map(r => readRef(r, ctx)); if (ops.some(x => !x)) return null; return ops.map(to => ({ op: 'flicker', to, tapped: !!m[4], yours: m[3] === 'your' })); }],
    // Endurance: "target player puts all the cards from their graveyard on the bottom of their library in a random order"
    [/^(@t\d+|each player|you) puts? all (?:the )?cards from (?:their|your) graveyard on the bottom of (?:their|your) library in a random order$/, (m, ctx) => { const w = readRef(m[1], ctx); return w ? [{ op: 'gyToBottom', who: w }] : null; }],
    // Shared Animosity: "it gets +1/+0 until end of turn for each other attacking creature that shares a creature type with it"
    [/^(it|that creature) gets \+(\d+)\/\+(\d+) until end of turn for each other attacking creature that shares a creature type with it$/, (m, ctx) => { const to = readRef(m[1], ctx); if (!to) return null; const cnt = { sharesTypeAttacking: true }; return [{ op: 'pump', to, p: +m[2] ? { mul: +m[2], cnt } : 0, t: +m[3] ? { mul: +m[3], cnt } : 0, kws: [] }]; }],
    // Fury, Fire // Ice: "deals N damage divided as you choose among ..." (the split is announced with the targets, CR 601.2d)
    // The Earth Crystal, Biogenic Upgrade: "distribute two +1/+1 counters among one or two target creatures" (split announced with the targets, CR 601.2d)
    [/^~ becomes level (\d+)$/, (m) => [{ op: 'classLevel', n: +m[1] }]],
    // goad (CR 701.15): until the goader's next turn it attacks each combat if able, and a player other than the goader if able
    // Banishing Light, Banisher Priest: exiled until this leaves the battlefield (CR 610.3)
    [/^exile (@t\d+) until ~ leaves the battlefield$/, (m, ctx) => { const to = readRef(m[1], ctx); if (!to) return null; ctx.last = 'exiled'; return [{ op: 'exile', to, untilLeaves: true, track: true }]; }],
    // Oblivion Ring: "when ~ leaves the battlefield, return the exiled card ..." (CR 607.2a: the card exiled by its other ability)
    [/^return the exiled (?:card|cards|permanent|permanents|creature|creatures) to the battlefield under (?:its owner's|their owners'|its owners') control$/, () => [{ op: 'returnLinked' }]],
    [/^earthbend (\d+|x) onto (@t\d+)$/, (m, ctx) => { const to = readRef(m[2], ctx); return to ? [{ op: 'earthbend', n: m[1] === 'x' ? null : +m[1], amt: m[1] === 'x' ? { x: true } : { n: +m[1] }, to }] : null; }],
    [/^(?:then )?(?:you may )?cast a spell from your hand with mana value less than or equal to (that damage|that much damage) without paying its mana cost$/, () => [{ op: 'freeCast', mvAmt: { evAmt: true }, may: true }]],
    [/^goad (@t\d+|it|that creature|~|enchanted creature|equipped creature)$/, (m, ctx) => { const to = readRef(m[1], ctx); return to ? [{ op: 'goad', to }] : null; }],
    [/^goad (?:each|all) (?:other )?creatures? (you don't control|your opponents control|(that player|defending player|@t\d+) controls)$/, (m, ctx) => { if (!m[2]) return [{ op: 'goad', each: { opp: true } }]; const who = readRef(m[2], ctx); return who ? [{ op: 'goad', each: { who } }] : null; }],
    // Sarkhan, Soul Aflame: "you may have ~ become a copy of it until end of turn, except its name is ~ and it's legendary in addition to its other types"
    // Akiri, Fearless Voyager: unattach an Equipment from a creature you control; that creature taps and gains indestructible
    // Brudiclad, Telchor Engineer: "then you may choose a token you control. if you do, each other token you control becomes a copy of that token"
    [/^tokenscopychosen$/, () => [{ op: 'tokensCopy' }]],
    // Overlord of the Hauntwoods: a land token with every basic land type (CR 205.3i, 305.6)
    [/^create a tapped colorless land token named everywhere that is every basic land type$/, () => [{ op: 'tokens', amt: { n: 1 }, tapped: true, def: { name: 'Everywhere', colors: '', typeLine: 'Token Land — Plains Island Swamp Mountain Forest', oracle: '({T}: Add {W}, {U}, {B}, {R}, or {G}.)' } }]],
    // Eladamri, Korvecdal
    [/^revealhandortop$/, () => [{ op: 'revealHandOrTop' }]],
    // Kwain, Itinerant Meddler
    [/^eachmaydraw gain (\d+)$/, (m) => [{ op: 'eachMayDraw', n: 1, gain: +m[1] }]],
    // Single Combat
    [/^keepcpw each player$/, () => [{ op: 'keepN', who: { group: { each: 'player' } }, n: 1, kind: 'creature', pw: true }]],
    [/^players can't cast creature or planeswalker spells until the end of your next turn$/, () => [{ op: 'typeBan', types: ['creature', 'planeswalker'] }]],
    [/^unattachequip tap indestructible$/, () => [{ op: 'unattachEquip', may: true, then: [{ op: 'tap', to: { ev: true } }, { op: 'pump', to: { ev: true }, p: 0, t: 0, kws: ['indestructible'] }] }]],
    [/^copyself legendary (it|that creature)$/, (m, ctx) => { const to = readRef(m[1], ctx); return to ? [{ op: 'becomeCopy', to, eot: true, may: true, keepName: true, legendary: true }] : null; }],
    // Likeness Looter: "~ becomes a copy of target creature card ..., except it has flying and this ability" (CR 707.9b)
    [/^~ keepab(flying|haste|vigilance|trample|lifelink|deathtouch|reach) becomes a copy of (@t\d+)$/, (m, ctx) => { const to = readRef(m[2], ctx); return to ? [{ op: 'becomeCopy', to, keepAbility: true, addKw: m[1] }] : null; }],
    // Saheeli, Sublime Artificer: "target artifact you control becomes a copy of another target artifact or creature you control until end of turn, except it's an artifact in addition to its other types"
    [/^(@t\d+) becomes a copy of (@t\d+) until end of turn, except it's an (artifact|enchantment) in addition to its other types$/, (m, ctx) => { const w = readRef(m[1], ctx), to = readRef(m[2], ctx); return w && to ? [{ op: 'becomeCopy', who: w, to, eot: true, addType: m[3] }] : null; }],
    [/^~ becomes a copy of (@t\d+)(, except it has this ability)?( until end of turn)?$/, (m, ctx) => { const to = readRef(m[1], ctx); return to ? [Object.assign({ op: 'becomeCopy', to, keepAbility: !!m[2] }, m[3] ? { eot: true } : {})] : null; }],
    [/^move an? (?:([+-]\d+\/[+-]\d+) )?counter from (@t\d+) onto (@t\d+)$/, (m, ctx) => { const from = readRef(m[2], ctx), to = readRef(m[3], ctx); return from && to && !m[1] ? [{ op: 'moveCounter', from, to }] : null; }],
    [/^distribute (\w+) ([+-]\d+\/[+-]\d+) counters among (@t\d+)$/, (m, ctx) => { const to = readRef(m[3], ctx); const n = num(m[1]); return to && to.t != null && n ? [{ op: 'counters', kind: m[2], amt: { n }, to, divided: true }] : null; }],
    [/^(~|it|[a-z]+) deals (\d+|x) damage divided as you choose among (@t\d+)$/, (m, ctx) => { const to = readRef(m[3], ctx); return to && to.t != null ? [{ op: 'damage', amt: m[2] === 'x' ? { x: true } : { n: +m[2] }, to, divided: true }] : null; }],
    [/^an opponent gains control of ~$/, () => [{ op: 'giveControl' }]],
    // Oko's −5, Switcheroo, Juxtapose-style swaps: "exchange control of target A and target B" (CR 701.12)
    [/^exchange control of (@t\d+) and (@t\d+)$/, (m, ctx) => { const a = readRef(m[1], ctx), b = readRef(m[2], ctx); return a && b ? [{ op: 'exchangeControl', a, b }] : null; }],
    // Legion Warboss: "that token gains haste until end of turn and attacks this combat if able"
    [/^(?:it|that token|the token|those tokens|they) gains? haste until end of turn and attacks? this combat if able$/, (m, ctx) => ctx.last === 'created' ? [{ op: 'pump', to: { created: true }, p: 0, t: 0, kws: ['haste'] }, { op: 'flagEOT', to: { created: true }, flag: 'mustAttack' }] : null],
    // Howlsquad Heavy: "that token attacks this combat if able" (its haste comes from elsewhere)
    [/^(?:it|that token|the token|those tokens|they) attacks? this combat if able$/, (m, ctx) => ctx.last === 'created' ? [{ op: 'flagEOT', to: { created: true }, flag: 'mustAttack' }] : null],
    // Insurrection: "untap all creatures and gain control of them until end of turn. they gain haste until end of turn."
    [/^untap-and-steal-all-creatures$/, (m, ctx) => { ctx._allCr = true; return [{ op: 'untap', to: { group: { each: 'creature', adj: [], ctrl: 'you' } } }, { op: 'control', to: { group: { each: 'creature', adj: [] } }, eot: true, untap: true, haste: true }]; }],
    [/^they gain haste until end of turn$/, (m, ctx) => ctx._allCr ? [{ op: 'pump', to: { group: { each: 'creature', adj: [], ctrl: 'you' } }, p: 0, t: 0, kws: ['haste'] }] : null],
    // Humble Defector: "target opponent gains control of ~" (CR 108.4)
    [/^(@t\d+) gains control of ~$/, (m, ctx) => { const r = readRef(m[1], ctx); return r && r.t != null ? [{ op: 'giveControl', to: r }] : null; }],
    // Insurrection, Mob Rule: "gain control of all creatures (target opponent controls) until end of turn. untap them. they gain haste"
    [/^gain control of all (.+?) until end of turn$/, (m, ctx) => { const r = readRef('all ' + m[1], ctx); if (!r || !r.group) return null; ctx.lastGroup = r.group; ctx.last = null; return [{ op: 'control', to: r, eot: true }]; }],
    [/^gain control of all (.+)$/, (m, ctx) => { const r = readRef('all ' + m[1], ctx); return r && r.group ? [{ op: 'control', to: r }] : null; }],
    [/^(?:untap (@t\d+) and )?gain control of (@t\d+|it|that creature|that artifact|that permanent)( until end of turn| until the end of your next turn)?$/, (m, ctx) => { const to = readRef(m[2], ctx) || (m[1] && readRef(m[1], ctx)); if (!to) return null; const op = { op: 'control', to, eot: m[3] === ' until end of turn' }; if (m[3] === ' until the end of your next turn') op.untilNext = true; if (m[1]) op.untap = true; return [op]; }],
    [/^you become the monarch$/, () => [{ op: 'monarch' }]],
    [/^incubate (\w+|x)$/, (m) => { const n = m[1] === 'x' ? null : num(m[1]); return m[1] === 'x' ? [{ op: 'incubate', amt: { x: true } }] : n != null ? [{ op: 'incubate', amt: { n } }] : null; }],
    [/^manifest dread$/, () => [{ op: 'manifestDread' }]],
    // populate (CR 701.36): create a token that's a copy of a creature token you control
    [/^populate$/, () => [{ op: 'populate' }]],
    // learn (CR 701.48): a Lesson from outside the game, or discard a card to draw a card; a Lesson is fetched by hand
    [/^learn$/, () => [{ op: 'learn' }]],
    [/^(.+), then populate$/, (m, ctx) => { const ops = subOps(m[1], ctx); return ops && ops.length ? ops.concat([{ op: 'populate' }]) : null; }],
    // dungeons (CR 309, 701.49) and the initiative (CR 725)
    [/^venture into the dungeon$/, () => [{ op: 'venture' }]],
    [/^venture into undercity$/, () => [{ op: 'venture', undercity: true }]],
    [/^(?:you )?take the initiative$/, () => [{ op: 'initiative' }]],
    // Deflecting Palm, Circles of Protection: a one-time shield against one source the player picks (CR 615.7)
    [/^the next time an? (?:(white|blue|black|red|green|artifact) )?source of your choice would deal damage to you this turn, prevent that damage$/, (m) => [{ op: 'palmShield', color: m[1] || null }]],
    [/^prevent all combat damage that would be dealt this turn$/, () => [{ op: 'fog' }]],
    // Obscuring Haze: all damage (combat or not) from the opponents' creatures this turn
    [/^prevent all damage that would be dealt this turn by creatures your opponents control$/, () => [{ op: 'haze' }]],
    // In Garruk's Wake: "destroy all creatures you don't control and all planeswalkers you don't control"
    [/^(destroy|exile) all (.+?) and all (.+)$/, (m, ctx) => { const a = subOps(`${m[1]} all ${m[2]}`, ctx), b = subOps(`${m[1]} all ${m[3]}`, ctx); return a && b && a.length === 1 && b.length === 1 && a[0].to && a[0].to.group && b[0].to && b[0].to.group ? a.concat(b) : null; }],
    // Arachnogenesis: creatures of one type still deal combat damage
    [/^prevent all combat damage that would be dealt this turn by non-([a-z]+) creatures$/, (m) => [{ op: 'fog', except: m[1] }]],
    [/^predation (create .+)$/, (m) => { const sub = parseEffect(m[1], null, {}); const tk = sub && sub.ops.length === 1 && !sub.unparsed.length && sub.ops[0].op === 'tokens' && sub.ops[0].amt && sub.ops[0].amt.n === 1 ? sub.ops[0] : null; return tk ? [{ op: 'predation', def: tk.def }] : null; }],
    [/^prevent all combat damage that would be dealt to you this turn$/, () => [{ op: 'fogYou' }]],
    // Riot Control: all damage to this player, combat or not, is prevented this turn (CR 615)
    [/^prevent all damage that would be dealt to you this turn$/, () => [{ op: 'preventYou' }]],
    // Mutational Advantage: "prevent all damage that would be dealt to those permanents this turn" (CR 615)
    [/^prevent all damage that would be dealt to (@t\d+|~|it|that creature|that permanent|those creatures|those permanents|them) this turn$/, (m, ctx) => { const to = readRef(m[1], ctx); return to ? [{ op: 'prevShield', to, all: true, amt: { n: 1 } }] : null; }],
    // Snapcaster Mage: "@t gains flashback until end of turn. the flashback cost is equal to its mana cost"
    // Past in Flames: every instant and sorcery card in the graveyard when it resolves (CR 611.2c)
    [/^each instant and sorcery card in your graveyard gains flashback until end of turn$/, () => [{ op: 'grantFlashbackAll', kinds: ['instant', 'sorcery'] }]],
    [/^(@t\d+) gains flashback until end of turn$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [{ op: 'grantFlashback', to: r }] : null; }],
    // Stomp, Skullcrack: "damage can't be prevented this turn" (CR 615.12)
    [/^damage can't be prevented this turn$/, () => [{ op: 'noPrevent' }]],
    // a prevention shield (CR 615.7): "prevent the next 3 damage that would be dealt to any target this turn"
    [new RegExp(`^prevent the next ${NUM} damage that would be dealt to (@t\\d+|~|you|it|that creature|each of up to (?:one|two|three) @t\\d+) this turn$`), (m, ctx) => { const to = m[2] === 'you' ? { you: true } : readRef(m[2], ctx); return to ? [{ op: 'prevShield', to, amt: amount(m[1], ctx) }] : null; }],
    // Maze of Ith: one creature neither deals nor is dealt combat damage this turn
    [/^prevent all combat damage that would be dealt to and dealt by (@t\d+|that creature|it) this turn$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [{ op: 'flagEOT', to: r, flag: 'noCombatDmg' }] : null; }],
    [/^spells have flash this turn$/, () => [{ op: 'flashTurn' }]],
    [/^until your next turn, you may cast sorcery spells as though they had flash$/, () => [{ op: 'flashSorc' }]],
    [/^creatures without flying can't block this turn$/, () => [{ op: 'groundNoBlock' }]],
    // Mirri, Weatherlight Duelist: "each opponent can't block with more than one creature this combat"
    [/^each opponent can't block with more than (one|two) creatures? this combat$/, (m) => [{ op: 'blockCapOpp', n: num(m[1]) }]],
    // Veil of Summer, Mistrise Village (CR 101.2)
    [/^spells you control can't be countered this turn$/, () => [{ op: 'uncounterTurn' }]],
    [/^the next spell you cast this turn can't be countered$/, () => [{ op: 'uncounterNext' }]],
    // Veil of Summer: hexproof from colors for you and your permanents (CR 702.11d)
    [/^you and permanents you control gain hexproof until end of turn$/, () => [{ op: 'hexFromTurn', all: true }]],
    [/^you and permanents you control gain hexproof from (white|blue|black|red|green)(?: and from (white|blue|black|red|green))? until end of turn$/, (m) => { const C = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' }; return [{ op: 'hexFromTurn', colors: C[m[1]] + (m[2] ? C[m[2]] : '') }]; }],
    // Goblin Guide, Dark Confidant style: reveal the top card, a land goes to hand
    [/^(defending player|each opponent|@t\d+|you) reveals? the top card of (?:their|your) library$/, (m, ctx) => { const who = readRef(m[1], ctx); if (!who) return null; const op = { op: 'revealTop', who }; ctx._top = op; ctx.last = 'revealedTop'; return [op]; }],
    [/^if it's a land card, (?:that player|you|they) puts? it into (?:their|your) hand$/, (m, ctx) => { if (!ctx._top) return null; ctx._top.ifLand = 'hand'; return []; }],
    [/^add (?:\{[^}]+\})+(?: or (?:\{[^}]+\})+)*$|^add (?:one|two|three|x) mana .*$/, (m) => [/^add (?:\{[^}]+\})+$/.test(m[0]) ? { op: 'mana', text: m[0] } : { op: 'mana' }]],
    // Priest of Forgotten Gods: "you add {B}{B}" mid-ability; the table keeps no mana pool, so it says what to add
    [/^you add ((?:\{[^}]+\})+)$/, (m) => [{ op: 'manaNote', text: 'add ' + m[1] }]],
    [/^scapeshift$/, () => [{ op: 'scapeshift' }]],
    [/^hexproof-modified$/, () => [{ op: 'hexModified' }]],
    // Tasha's Hideous Laughter
    [/^each opponent exiles cards from the top of their library until that player has exiled cards with total mana value (\d+) or greater$/, (m) => [{ op: 'exileUntilMv', n: +m[1] }]],
    [/^(?:it|~) deals damage to each player equal to the number of nonbasic lands that player controls$/, () => [{ op: 'dmgEachNonbasic' }]],   // Sunspine Lynx
    // Beacon of Immortality: "double target player's life total" (they gain life equal to their life total, CR 118.5)
    [/^double (@t\d+|your)(?:'s)? life total$/, (m, ctx) => { const w = m[1] === 'your' ? { you: true } : readRef(m[1], ctx); return w ? [{ op: 'gainLife', who: w, amt: { lifeOf: w } }] : null; }],
    // Shoreline Looter, threshold: "then discard a card unless there are seven or more cards in your graveyard" (checked as it resolves)
    [/^(?:then )?discard a card unless (there are .+ in your graveyard)$/, (m) => { const c = parseCond(m[1]); return c ? [{ op: 'if', cond: c, ops: [], orElse: [{ op: 'discard', who: { you: true }, amt: { n: 1 }, random: false }] }] : null; }],
    // Starfall Invocation: "return a creature card put into your graveyard this way to the battlefield under your control"
    [/^return a creature card put into your graveyard this way to the battlefield under your control$/, () => [{ op: 'returnDestroyedOne' }]],
    [/^each player gains control of all creatures they own$/, () => [{ op: 'homeward' }]],
    [/^(@t\d+|target player) peers into the abyss$/, (m, ctx) => { const w = readRef(m[1], ctx); return w ? [{ op: 'draw', who: w, amt: { halfLib: true } }, { op: 'loseLife', who: w, amt: { halfLife: true } }] : null; }],
    [/^(@t\d+|that player|you|each player|each opponent) loses? half (?:their|your) life, rounded up$/, (m, ctx) => { const w = readRef(m[1], ctx); return w ? [{ op: 'loseLife', who: w, amt: { halfLife: true } }] : null; }],
    // Splendid Reclamation, Living Death-style mass returns from your own graveyard (CR 400.7)
    [/^return all (land|creature|artifact|enchantment|permanent) cards from your graveyard to the battlefield( tapped)?$/, (m, ctx) => { ctx.last = 'gyAll'; return [{ op: 'gyAllToBf', kind: m[1], tapped: !!m[2] }]; }],
    // Wake the Past: "they gain haste until end of turn" (the cards just returned)
    [/^they gain haste until end of turn$/, (m, ctx) => ctx.last === 'gyAll' ? [{ op: 'pump', to: { found: true }, p: 0, t: 0, kws: ['haste'] }] : null],
    [/^transform ~$/, (m, ctx) => { ctx.last = 'self'; return [{ op: 'transform' }]; }],
    // Westvale Abbey: "transform ~, then untap it"
    [/^transform ~, then untap (?:it|~)$/, () => [{ op: 'transform' }, { op: 'untap', to: { self: true } }]],
    // Fable of the Mirror-Breaker: "exile this saga, then return it to the battlefield transformed" (CR 712.14)
    [/^flicker-transform ~$/, () => [{ op: 'flickerTransform' }]],
    [/^return ~ to its owner's hand$/, () => [{ op: 'bounce', to: { self: true } }]],
    [/^(?:~|it) can't be blocked this turn$/, (m, ctx) => [{ op: 'flagEOT', to: m[0][0] === '~' ? { self: true } : (readRef('it', ctx) || { self: true }), flag: 'unblockable' }]],
    // Koma, Cosmos Serpent: "its activated abilities can't be activated this turn" (mana abilities included, CR 605)
    [/^(?:its|that permanent's|that creature's|that artifact's|(@t\d+)'s) activated abilities can't be activated this turn$/, (m, ctx) => { const r = readRef(m[1] || 'it', ctx); return r ? [{ op: 'flagEOT', to: r, flag: 'noAct' }] : null; }],
    [/^(@t\d+|~) can't be blocked this turn$/, (m, ctx) => { const r = readRef(m[1], ctx); return r ? [{ op: 'flagEOT', to: r, flag: 'unblockable' }] : null; }],
    [/^(@t\d+|~|each creature (?:your opponents control|you don't control)|creatures your opponents control) can't block this turn$/, (m, ctx) => { const r = readRef(m[1].replace(/^creatures your/, 'each creature your'), ctx); return r ? [{ op: 'flagEOT', to: r, flag: 'cantBlock' }] : null; }],
    [/^(?:creatures you control|each creature you control) get ([+-]\d+|[+-]x)\/([+-]\d+|[+-]x)(?: and gain (.+?))? until end of turn$/, (m, ctx) => { const kws = m[3] ? kwSplit(m[3]) : []; if (m[3] && !kws.length) return null; return [{ op: 'pump', to: { group: { each: 'creature', ctrl: 'you', adj: [] } }, p: ptv(m[1], ctx), t: ptv(m[2], ctx), kws }]; }],
    [/^(?:creatures your opponents control|each creature your opponents control) get ([+-]\d+|[+-]x)\/([+-]\d+|[+-]x) until end of turn$/, (m, ctx) => [{ op: 'pump', to: { group: { each: 'creature', ctrl: 'opp', adj: [] } }, p: ptv(m[1], ctx), t: ptv(m[2], ctx), kws: [] }]],
    [/^(?:all |each )?(other )?creatures get ([+-]\d+|[+-]x)\/([+-]\d+|[+-]x) until end of turn$/, (m, ctx) => [{ op: 'pump', to: { group: { each: 'creature', adj: [], other: !!m[1] } }, p: ptv(m[2], ctx), t: ptv(m[3], ctx), kws: [] }]],
    [/^(?:permanents|creatures|artifacts) you control gain (.+?) until end of turn$/, (m) => { const kws = kwSplit(m[1]); const w = /^(\w+)/.exec(m[0])[1].replace(/s$/, ''); return kws.length ? [{ op: 'pump', to: { group: { each: w, ctrl: 'you', adj: [] } }, p: 0, t: 0, kws }] : null; }],
    // look at / reveal the top N cards ("dig"): later clauses say what to take and where the rest go
    [new RegExp(`^(look at|reveal) the top ${NUM} cards? of your library$`), (m, ctx) => { const o = { op: 'dig', n: amount(m[2], ctx), reveal: m[1] === 'reveal', take: null, rest: null }; ctx.dig = o; return [o]; }],
    // The Key to the Vault: "look at that many cards from the top of your library"
    [/^(look at|reveal) that many cards from the top of your library$/, (m, ctx) => { if (!ctx.evAmt) return null; const o = { op: 'dig', n: { evAmt: true }, reveal: m[1] === 'reveal', take: null, rest: null }; ctx.dig = o; return [o]; }],
    [/^(?:then )?put them back in any order$/, (m, ctx) => { if (!ctx.dig) return null; ctx.dig.rest = 'top'; return []; }],
    // Explore the Vastlands: "may reveal a land card and/or an instant or sorcery card from among them": up to one of each
    [/^(?:you may )?reveal an? ([a-z]+(?: or [a-z]+)?) card and\/or an? ([a-z]+(?: or [a-z]+)?) card from among them(?: and put (?:the revealed cards|them) into your hand)?$/, (m, ctx) => {
      if (!ctx.dig) return null; const g = (s) => s.split(' or '); const ok = (a) => a.every(w => DIG_KINDS.includes(w));
      if (!ok(g(m[1])) || !ok(g(m[2]))) return null;
      ctx.dig.take = { n: 2, upTo: true, dest: 'hand', tapped: false, filter: 'card', andOr: [g(m[1]), g(m[2])] }; return [];
    }],
    [new RegExp(`^each player looks at the top ${NUM} cards of their library and may reveal an? ([a-z]+(?: or [a-z]+)?) card and\\/or an? ([a-z]+(?: or [a-z]+)?) card from among them$`), (m, ctx) => {
      const g = (s) => s.split(' or '); const ok = (a) => a.every(w => DIG_KINDS.includes(w)); const n = num(m[1]);
      if (typeof n !== 'number' || !ok(g(m[2])) || !ok(g(m[3]))) return null;
      const o = { op: 'digEach', n, andOr: [g(m[2]), g(m[3])] }; ctx.digEach = o; return [o];
    }],
    // Animist's Awakening: "put all land cards from among them onto the battlefield tapped and the rest on the bottom of your library in a random order"
    [/^put all (land|creature|artifact|enchantment|permanent) cards from among them onto the battlefield( tapped)?(?: and the rest on the bottom of your library in a random order)?$/, (m, ctx) => { if (!ctx.dig) return null; const f = searchFilter(m[1] + ' card'); if (!f) return null; ctx.dig.take = Object.assign({ n: 99, all: true, dest: 'battlefield', tapped: !!m[2] }, f); if (/the rest/.test(m[0])) { ctx.dig.rest = 'bottom'; ctx.dig.random = true; } ctx.last = 'found'; return []; }],
    // Animist's Awakening: "untap those lands" (the lands it just put onto the battlefield)
    [/^untap those (lands|creatures|permanents)$/, (m, ctx) => ctx.last === 'found' ? [{ op: 'untap', to: { found: true } }] : null],
    [/^each player puts the cards they revealed this way into their hand(?: and the rest on the bottom of their library in a random order)?$/, (m, ctx) => ctx.digEach ? [] : null],
    [/^(?:and )?(?:put )?the rest on the bottom of their library in a random order$/, (m, ctx) => ctx.digEach ? [] : null],
    [new RegExp(`^(?:you may )?(?:reveal|choose|put|exile) (up to ${NUM}|any number of|${NUM}) (?:(.+?) )?cards?((?: with .+?)?) from among (?:them|those cards|the revealed cards|the cards revealed this way)( into your hand| onto the battlefield(?: tapped)?| and put (?:it|them) (?:into your hand|onto the battlefield(?: tapped)?))?$`), (m, ctx) => {
      if (!ctx.dig) return null;
      const f = m[4] ? searchFilter(m[4] + ' card' + m[5]) : m[5] ? searchFilter('card' + m[5]) : { filter: 'card' }; if (!f) return null;
      const n = m[1] === 'any number of' ? 99 : num(m[2] || m[3]);
      if (n === 'X') return null;
      ctx.dig.take = Object.assign({ n, upTo: !!m[2] || m[1] === 'any number of' || /^you may/.test(m[0]) || !!ctx.mayNow, dest: m[6] ? (/battlefield/.test(m[6]) ? 'battlefield' : 'hand') : 'hand', tapped: /tapped/.test(m[6] || '') }, f);
      if (/^exile/.test(m[0])) { ctx.dig.take.dest = 'exile'; ctx.last = 'exiled'; }
      return [];
    }],
    [new RegExp(`^put (up to ${NUM}|${NUM}) of (?:them|those cards) into your hand$`), (m, ctx) => { if (!ctx.dig) return null; ctx.dig.take = { n: num(m[2] || m[3]), upTo: !!m[2], dest: 'hand', filter: 'card' }; return []; }],
    [/^put (?:it|them|that card|those cards) (into your hand|onto the battlefield( tapped)?)$/, (m, ctx) => { if (!ctx.dig || !ctx.dig.take) return null; ctx.dig.take.dest = /hand/.test(m[1]) ? 'hand' : 'battlefield'; ctx.dig.take.tapped = !!m[2]; return []; }],
    // Genesis Wave: "then put all cards revealed this way that weren't put onto the battlefield into your graveyard"
    [/^(?:then )?put all cards revealed this way that weren't put (?:onto the battlefield|into your hand) into your graveyard$/, (m, ctx) => { if (!ctx.dig || !ctx.dig.take) return null; ctx.dig.rest = 'graveyard'; return []; }],
    [/^(?:and )?(?:put )?the (?:rest|other|others)(?: of those cards| of the cards)? (on the bottom of your library|into your graveyard|on top of your library|back on top of your library)(?: in (any|a random) order)?$/, (m, ctx) => { if (!ctx.dig) return null; ctx.dig.rest = /graveyard/.test(m[1]) ? 'graveyard' : /bottom/.test(m[1]) ? 'bottom' : 'top'; if (m[2] === 'a random') ctx.dig.random = true; return []; }],
    // Malakir Rebirth: "choose target creature" only names the target; the delayed trigger watches it (CR 603.7)
    [/^choose (@t\d+)$/, (m, ctx) => { ctx.last = 'T' + m[1].slice(2); return []; }],
    [/^when (?:that creature|it|(@t\d+)) dies this turn, return (?:it|that card) to the battlefield under (your|its owner's) control$/, (m, ctx) => {
      const w = m[1] ? readRef(m[1], ctx) : { t: 0 };
      return w ? [{ op: 'delayed', when: 'dies', watch: w, ops: [{ op: 'reanimate', to: w, fromGrave: true, owner: m[2] !== 'your' }] }] : null;
    }],
    // effects that wait for a later moment (CR 603.7)
    [/^(.+?) at the beginning of (the next turn's upkeep|the next end step|your next upkeep|your next end step|that player's next end step)$|^at the beginning of (the next turn's upkeep|the next end step|your next upkeep|your next end step), (.+)$/, (m, ctx) => {
      const when = { "the next turn's upkeep": 'nextUpkeep', 'the next end step': 'nextEnd', 'your next upkeep': 'yourUpkeep', 'your next end step': 'yourEnd', "that player's next end step": 'ownerEnd' }[m[2] || m[3]];
      if (when === 'ownerEnd' && !/^T\d+$/.test(ctx.last || '') && ctx.last !== 'exiled') return null;
      const ops = subOps(m[1] || m[4], ctx); return ops && ops.length ? [{ op: 'delayed', when, ops }] : null;
    }],
    [/^at the beginning of your next (?:main phase|precombat main phase|first main phase), add .+$/, () => [{ op: 'mana' }]],
    // "... unless that player pays {1}" (Rhystic Study, Mana Leak-style taxes on another player)
    [/^(.+?) unless (that player|they|its controller|that creature's controller|any player|that spell's controller) pays? \{(\d+|x)\}$/, (m, ctx) => {
      const payer = m[2] === 'they' ? readRef('that player', ctx) : m[2] === 'any player' ? { anyOpp: true } : readRef(m[2], ctx);
      const ops = subOps(m[1], ctx); if (!payer || !ops || !ops.length) return null;
      return [{ op: 'unlessPay', payer, mana: m[3] === 'x' ? (ctx.x = true, { x: true }) : { n: +m[3] }, ops }];
    }],
    // "... for each artifact you control"
    [/^(.+?) for each (.+)$/, (m, ctx) => { const cnt = readEach(m[2], ctx); if (!cnt) return null; const ops = subOps(m[1], ctx); if (!ops || !ops.length || !scaleOps(ops, cnt)) return null; return ops; }],
  ];
  const TOKEN_NAMED = ['treasure', 'food', 'clue', 'blood', 'map', 'powerstone', 'gold', 'shard', 'incubator', 'junk', 'lander'];
  function readTokens(s, withText) {
    // a named token (Dark Depths): "marit lage, a legendary 20/20 black avatar creature" is one token with that name
    { const nmT = /^([a-z][a-z' -]*[a-z]), (a legendary .+)$/.exec(s);
      if (nmT) { const r = readTokens(nmT[2], withText); if (r && r.def && r.amt === 1) { r.def.name = nmT[1].replace(/\b\w/g, ch => ch.toUpperCase()); return r; } return null; } }
    // "two 1/1 white soldier creature tokens", "a treasure token", "a 2/2 black zombie creature token tapped"
    let m = new RegExp(`^${NUM} (tapped )?(?:(legendary) )?(?:(\\d+|x)/(\\d+|x) )?((?:white|blue|black|red|green|colorless)(?:(?:,| and|, and) (?:white|blue|black|red|green))*)? ?((?:[a-z]+ )*?)(artifact creature|enchantment creature|creature|artifact|enchantment)$`).exec(s.replace(/ tokens?$/, ''));
    if (m) {
      const [, amtW, tappedW, legendW, pw, tg, colorW, subW, typeWord] = m;
      const amt = num(amtW);
      const colors = colorW ? colorW.split(/,? and |, /).map(c => COLORS[c.trim()]).filter(Boolean) : [];
      // Replicating Ring: "snow" is a supertype, not a subtype (CR 205.4a)
      const snowW = /^snow\b/.test((subW || '').trim());
      const subtypes = (subW || '').trim().replace(/^snow\b\s*/, '');
      // a token with a quoted ability: "with \"whenever this creature attacks, create a treasure token.\"" (CR 111.4)
      const qm = withText && /^(?:(.+?) and )?["'](.+?)\.?["']$/.exec(withText.trim());
      const quoted = qm ? qm[2].replace(/~/g, 'this creature').replace(/^./, ch => ch.toUpperCase()) + '.' : null;
      const kws = withText ? kwSplit(qm ? (qm[1] || '') : withText, true) : [];
      if (withText && !kws.length && !(qm && !qm[1])) return null;
      if (quoted) { const qa = analyze({ name: 'Token', typeLine: 'Token Creature', oracle: quoted }); if (!qa || qa.coverage !== 'full') return null; }
      if (!pw && /creature/.test(typeWord)) return null;
      // an X/X token: X is counted as the effect resolves
      // Urabrask's Forge: an X/1 token (only the power is X)
      const ptX = (pw === 'x' || tg === 'x') && (pw === 'x' || /^\d+$/.test(pw || '')) && (tg === 'x' || /^\d+$/.test(tg || ''));
      if ((pw === 'x' || tg === 'x') && !ptX) return null;
      const ptXSide = ptX && pw !== tg ? (pw === 'x' ? 'p' : 't') : null;
      const cap = (w) => w.replace(/\b\w/g, c => c.toUpperCase());
      return { amt, tapped: !!tappedW, ptX: ptX ? { x: true } : undefined, ptXSide: ptXSide || undefined, def: { name: cap(subtypes || typeWord), power: ptX && pw === 'x' ? 0 : pw != null ? +pw : undefined, toughness: ptX && tg === 'x' ? 0 : tg != null ? +tg : undefined, colors: colors.join('') || 'C', typeLine: `Token ${legendW ? 'Legendary ' : ''}${snowW ? 'Snow ' : ''}${cap(typeWord)}${subtypes ? ' — ' + cap(subtypes) : ''}`, oracle: kws.map(cap).join(', ') + (quoted ? (kws.length ? '\n' : '') + quoted : '') } };
    }
    m = new RegExp(`^${NUM} (tapped )?(${TOKEN_NAMED.join('|')})$`).exec(s.replace(/ tokens?$/, ''));
    if (m) return { amt: num(m[1]), tapped: !!m[2], named: m[3].replace(/\b\w/, c => c.toUpperCase()) };
    return null;
  }

  // split a sentence into clauses at ", then", "; ", " and " + verb
  const VERB = '(?:you |target |@t\\d+ |it |~ |each |that |its controller |they )?(?:draw|draws|create|put|return|exile|destroy|tap|untap|scry|surveil|gain|gains|lose|loses|search|shuffle|sacrifice|sacrifices|mill|mills|discard|discards|deal|deals|counter|investigate|transform|fight|fights)\\b';
  function clauses(s) {
    s = s.replace(/^(each player|each opponent|target player|target opponent|@t\d+) reveals cards from the top of their library until they reveal a land card, then puts? (?:those|all cards revealed this way|the revealed) cards into their graveyard$/, '$1 millsuntilland');
    s = s.replace(/^search your library for a card, put that card into your hand, discard a card at random, then shuffle$/, 'search your library for a card, put it into your hand, then shuffle; discard a card at random');
    s = s.replace(/,? then shuffle and put (?:that card|it|the card) on top(?: of your library)?$/, ' and-top');
    s = s.replace(/^(@t\d+) searches their library for a card, then shuffles(?:,)? (?:and|then \1) puts that card on top$/, '$1 searches-top');
    // Scheming Symmetry: "each of them searches their library for a card, then shuffles and puts that card on top"
    s = s.replace(/^each of them searches their library for a card, then shuffles(?:,)? (?:and|then each of them) puts that card on top$/, 'them searches-top');
    // Praetor's Grasp: one search-and-exile, kept as one clause
    s = s.replace(/^(search @t\d+'s library for .+?) and exile (?:it|that card) face down$/, '$1 and-exile-face-down');
    // Insight Engine: "put a charge counter on ~, then draw a card for each charge counter on it" (it is ~)
    s = s.replace(/^put (?:a|an) ([a-z]+) counter on ~, then draw a card for each \1 counter on it$/, 'put a $1 counter on ~; draw a card for each $1 counter on ~');
    s = s.replace(/\beach of your opponents\b/g, 'each opponent');
    s = s.replace(/ loses (\w+) life and you gain that much life$/, ' loses $1 life and you gain life equal to the life lost this way');
    s = s.replace(/^untap all creatures and gain control of them until end of turn$/, 'untap-and-steal-all-creatures');   // Insurrection: one act
    // Ghalta and Mavren: "create a tapped and attacking x/x green dinosaur creature token with trample, where x is ..."
    s = s.replace(/^create (an?|one|two|three|four|five|x|\d+) tapped and attacking (.+? tokens?(?: with [^,]+?)?)((?:, where x is .+)?)$/, "create $1 $2 that's tapped and attacking$3");
    // Neoform: "put that card onto the battlefield with an additional +1/+1 counter on it, then shuffle"
    s = s.replace(/^(search your library for .+?), put that card onto the battlefield with an additional \+1\/\+1 counter on it, then shuffle((?:, where x is .+)?)$/, '$1, put that card onto the battlefield, then shuffle$2; put a +1/+1 counter on that card');
    // Alandra, Sky Dreamer: "~ and drakes you control each get +x/+x until end of turn, where x is ..." (~ isn't counted twice)
    s = s.replace(/^~ and (?:other )?([a-z]+s) you control (?:each )?get ([+-][\dx]+\/[+-][\dx]+.*)$/, '~ gets $2; other $1 you control get $2');
    // Suture Priest: "have that player lose 1 life" is that player losing it
    // Kardur: "until your next turn, creatures your opponents control attack each combat if able and attack a player other than you if able" is goad (CR 701.15)
    s = s.replace(/^until your next turn, creatures your opponents control attack each combat if able and attack a player other than you if able$/, 'goad all creatures you don\'t control');
    s = s.replace(/^(you may )?have (that player|@t\d+|each opponent|its controller) (lose|gain|draw|discard|mill) /, (q, may, w, v) => `${may || ''}${w} ${v}s `);
    s = s.replace(/^draw an additional card(?=$|, then )/, 'draw a card');   // Monastery Siege: the draw step's extra card
    s = s.replace(/^(that player|you|each player) draws? an additional card$/, (q, w) => `${w} draw${w === 'you' ? '' : 's'} a card`).replace(/^(that player|you|each player) draws? (two|three) additional cards$/, (q, w, n) => `${w} draw${w === 'you' ? '' : 's'} ${n} cards`);
    // Archfiend of Depravity: choosing and sacrificing the rest is one act
    s = s.replace(/^each player chooses a creature or planeswalker they control,? (?:then|and) sacrifices the rest$/, 'keepcpw each player');
    s = s.replace(/^each player may draw a card, then each player who drew a card this way gains (\d+) life$/, 'eachmaydraw gain $1');
    // "sacrifice another creature you control": you can only sacrifice your own permanents (CR 701.21a)
    s = s.replace(/^((?:you may )?sacrifice (?:a|an|another) (?:creature|artifact|enchantment|land|permanent|nontoken creature|other creature)) you control$/, '$1');
    s = s.replace(new RegExp(`^(that player|each player|each opponent) chooses (up to )?(${NUM}) creatures? they control,? (?:then|and) sacrifices the rest$`), (q, w, u, n) => `keepn ${w} :: ${u || ''}${n}`);
    // Windfall, Wheel of Fortune: discard and draw are one act (the draw count depends on the discard)
    s = s.replace(/^each player discards (?:all the cards in their hand|their hand), then draws that many cards(?: (minus|plus) one)?$/, (q, d) => 'wheel same' + (d ? ' ' + d : ''));
    s = s.replace(/^each player shuffles (?:the cards from |all cards from )?their hand into their library, then draws that many cards$/, 'wheel shuffle');
    s = s.replace(/\btwo times x\b/g, 'twice x');   // Debt to the Deathless: "loses two times x life"
    s = s.replace(/^each player may discard their hand and draw (seven|five|\d+) cards$/, (q, n) => `wheel may ${num(n)}`);
    s = s.replace(/^each player discards their hand, then draws (?:cards equal to the greatest number of cards a player discarded this way|(seven|\d+) cards)$/, (q, n) => `wheel ${n ? num(n) : 'greatest'}`);
    // blink: "exile X, then return it to the battlefield ..." is one act (CR 400.7)
    s = s.replace(/^exile ((?:@t\d+|~)(?: and @t\d+)?), then return (?:it|that card|the exiled card|those cards|them|that creature|the exiled cards) to the battlefield under (its owner's|their owners'|their owner's|your) control( tapped)?$/, (m, a, b, c) => `flicker ${a} under ${b === 'your' ? 'your' : 'owner'}${c || ''}`);
    s = s.replace(/^exile ~, then return it to the battlefield transformed under (your|its owner's) control$/, 'flicker-transform ~');
    s = s.replace(/^(@t\d+|that player) scries ([^\s,]+),? (?:and )?then draws a card$/, '$1 scrydraw $2');   // Kozilek's Command: one op, so a remote player scries before drawing
    s = s.replace(/^each opponent discards a card, then each opponent who didn't discard a nonland card this way loses (\d+) life$/, 'kroxa-discard $1');
    s = s.replace(/ and (it|~) can't be blocked this turn$/, '; $1 can\'t be blocked this turn');
    // Vraska's Fall: "each opponent sacrifices ... and gets a poison counter" keeps the same players for both acts
    s = s.replace(/^(each opponent|each player|target player|target opponent|@t\d+) ((?:sacrifices|discards|loses|mills) .+) and gets (a|an|one|two|three) poison counters?$/, (q, w, a, n) => `${w} ${a}; ${w} gets ${n} poison counter${/^(?:a|an|one)$/.test(n) ? '' : 's'}`);
    s = s.replace(/^(?:until end of turn, )?creatures your opponents control lose hexproof and shroud and can't have hexproof or shroud(?: until end of turn)?$/, 'lighthouse');
    // "two target players each lose 2 life and sacrifice a creature": every verb keeps the players as its subject (Priest of Forgotten Gods)
    { const em = /^(@t\d+) each ((?:lose|draw|sacrifice|discard|gain|mill)\b.*)$/.exec(s); if (em && / and (?:lose|draw|sacrifice|discard|gain|mill)\b/.test(em[2])) s = em[2].split(/,? and (?=(?:lose|draw|sacrifice|discard|gain|mill)\b)/).map(x => em[1] + ' ' + x.replace(/^(lose|draw|sacrifice|discard|gain|mill)\b/, '$1s')).join(', then '); }
    // a quoted ability ("whenever this creature ...") is one piece of text: don't split inside it
    const qs = []; s = s.replace(/"[^"]*"/g, q => { qs.push(q); return '\u0001' + (qs.length - 1) + '\u0001'; });
    const parts = s.split(new RegExp(`(?:,? then |; |(?<!gets? [+-][\\dx]+/[+-][\\dx]+),? and (?=${VERB})|,? and (?=(?:put )?the rest\\b|(?:put )?the others? (?:into your graveyard|on the bottom of your library)\\b)|,? and (?=they (?:gain|get) [^.]* until end of turn$)|,? and (?=(?:you|that player|each opponent|each player|its controller) (?:may )?(?:gain|lose|draw|create|untap|mill|discard|return|search|sacrifice|exile|put|scry|surveil)s? ))`)).map(x => x.trim().replace(/^then /, '').replace(/^you (create|investigate|proliferate|surveil|scry|untap) /, '$1 ').replace(/^they (lose|gain(?! (?:[a-z ,]+ )?until end of turn$)|draw|discard|mill|sacrifice|create)\b/, (q, v) => 'that player ' + v + 's').replace(/^you (investigate|proliferate)$/, '$1')).filter(Boolean);
    return qs.length ? parts.map(p => typeof p === 'string' ? p.replace(/\u0001(\d+)\u0001/g, (_, i) => qs[+i]) : p) : parts;
  }
  function clausesOld(s) {
    return s.split(new RegExp(`(?:,? then |; |,? and (?=${VERB}))`)).map(x => x.trim().replace(/^then /, '')).filter(Boolean);
  }

  // what a library search may find: "basic land card", "creature card with mana value x or less"
  function searchFilter(s) {
    s = String(s || '').trim();
    const o = {};
    let m;
    // Loot: "with mana value less than or equal to the number of lands you control"
    if ((m = / with mana value less than or equal to (the number of .+)$/.exec(s))) { const a = readCount(m[1], { last: null }); if (!a) return null; o.mvMaxAmt = a; s = s.slice(0, m.index); }
    else if ((m = / with (?:mana value|converted mana cost) (\d+|x) or (less|greater)$/.exec(s))) { o[m[2] === 'less' ? 'mvMax' : 'mvMin'] = m[1] === 'x' ? 'X' : +m[1]; s = s.slice(0, m.index); }
    else if ((m = / with (?:mana value|converted mana cost) (?:equal to )?(\d+|x)$/.exec(s))) { o.mvMin = o.mvMax = m[1] === 'x' ? 'X' : +m[1]; s = s.slice(0, m.index); }
    if (/ with mana cost \{0\} or \{1\}$/.test(s)) { o.mvMax = 1; o.costZeroOne = true; s = s.replace(/ with mana cost \{0\} or \{1\}$/, ''); }
    if ((m = / with power (\d+) or (less|greater)$/.exec(s))) { o[m[2] === 'less' ? 'powMax' : 'powMin'] = +m[1]; s = s.slice(0, m.index); }
    if ((m = / with toughness (\d+) or (less|greater)$/.exec(s))) { o[m[2] === 'less' ? 'touMax' : 'touMin'] = +m[1]; s = s.slice(0, m.index); }
    if (/ with a basic land type$/.test(s)) { o.basicType = true; s = s.replace(/ with a basic land type$/, ''); }
    // Waterlogged Teachings: "an instant card or a card with flash"
    if ((m = /^(?:an? )?([a-z]+) card or a card with flash$/.exec(s))) s = m[1] + ' or withflash';
    // Moonsilver Key: "an artifact card with a mana ability or a basic land card"
    if (/^(?:an? )?artifact card with a mana ability or a basic land(?: card)?$/.test(s)) s = 'artifact withmanaab or basic land';
    s = s.replace(/ cards?$/, '').replace(/^(?:a|an) /, '').trim();
    if (/\b(with|named|that|from|of|without|different|which|total)\b/.test(s)) return null;
    o.filter = s || 'card';
    return o;
  }
  // +x/-x in a pump
  function ptv(v, ctx) {
    if (/x/.test(v)) { ctx.x = true; return { x: v[0] === '-' ? -1 : 1 }; }
    return +v;
  }
  // parse a stretch of text (targets already marked) into ops, or null
  function subOps(t, ctx) {
    let all = [];
    for (const cl of clauses(t)) {
      let hit = null;
      for (const [re, fn] of PATTERNS) { const m = re.exec(cl); if (m) { hit = fn(m, ctx); if (hit) break; } }
      if (!hit) return null;
      all = all.concat(hit);
    }
    return all;
  }
  // "where x is ..." : every {x} amount in the ops becomes that count
  function replaceX(ops, cnt) {
    const fix = (v) => (v && typeof v === 'object' && v.x != null && Object.keys(v).length === 1) ? (v.x === -1 ? Object.assign({}, cnt, { mul: -1 * (cnt.mul != null ? cnt.mul : 1) }) : Object.assign({}, cnt))
      // Lifestream's Blessing: "you gain twice x life" in a later sentence
      : (v && typeof v === 'object' && v.x === true && Object.keys(v).length === 2 && typeof v.mul === 'number' && cnt.mul == null) ? Object.assign({}, cnt, { mul: v.mul }) : v;
    for (const o of ops) {
      if (o.amt) o.amt = fix(o.amt);
      if (o.p != null) o.p = fix(o.p);
      if (o.t != null) o.t = fix(o.t);
      if (o.mana && o.mana.x) o.mana = Object.assign({}, cnt);
      if (o.op === 'dig' && o.n) o.n = fix(o.n);
      if (o.ptX) o.ptX = fix(o.ptX);
      if (o.mvMax === 'X') o.mvMaxAmt = Object.assign({}, cnt);
      if (o.mvMin === 'X') o.mvMinAmt = Object.assign({}, cnt);
      // a group's "with toughness x or less" (Scourge of Fleets)
      for (const k of ['to', 'what', 'who', 'from']) { const g = o[k] && o[k].group; if (g) { if (g.touMax === 'X') g.touMaxAmt = Object.assign({}, cnt); if (g.powMax === 'X') g.powMaxAmt = Object.assign({}, cnt); if (g.mvMax === 'X') g.mvMaxAmt = Object.assign({}, cnt); } }
      if (o.ops) replaceX(o.ops, cnt);
      if (o.then) replaceX(o.then, cnt);
    }
  }

  // ── An effect: one paragraph of rules text ─────────────
  function parseEffect(text, extra, hint) {
    const ctx = Object.assign({ last: null, x: false }, hint || {});
    const eff = { targets: [], ops: [], unparsed: [], text, optional: false };
    const sents = sentences(text);
    if (/^you may draw two additional cards\. if you do, choose two cards in your hand drawn this turn\. for each of those cards, pay 4 life or put the card on top of your library$/.test(String(text || '').trim().replace(/\.$/, ''))) sents.splice(0, sents.length, 'sylvan library');
    const whole = String(text || '').trim().replace(/\.$/, '');
    // Settle the Wreckage: "exile all attacking creatures target player controls. that player may search their library for that many basic land cards, put those cards onto the battlefield tapped, then shuffle"
    if (/^exile all attacking creatures target player controls\. that player may search their library for that many basic land cards, put those cards onto the battlefield tapped, then shuffle$/.test(whole)) {
      eff.targets.push({ kinds: ['player'], ctrl: null, adj: [] });
      eff.ops.push({ op: 'exile', to: { group: { each: 'creature', adj: ['attacking'], ofT: 0 } }, countN: true }, { op: 'search', who: { t: 0 }, amt: { exiledN: true }, dest: 'battlefield', tapped: true, filter: 'basic land', optional: true });
      eff.status = 'auto'; return eff;
    }
    // Thickest in the Thicket: "put x +1/+1 counters on target creature, where x is that creature's power" (its power as the ability resolves, CR 608.2h)
    if (/^put x \+1\/\+1 counters on target creature, where x is that creature's power$/.test(whole)) { eff.targets.push({ kinds: ['creature'], ctrl: null, adj: [], count: 1 }); eff.ops.push({ op: 'counters', kind: '+1/+1', amt: { powerOf: { t: 0 } }, to: { t: 0 } }); eff.status = 'auto'; return eff; }
    // Lifeblood Hydra: "you gain life and draw cards equal to its power" (its power as it last existed, CR 608.2h)
    if (/^you gain life and draw cards equal to (?:its|~'s) power$/.test(whole)) { eff.ops.push({ op: 'gainLife', who: { you: true }, amt: { powerOf: { self: true } } }, { op: 'draw', who: { you: true }, amt: { powerOf: { self: true } } }); eff.status = 'auto'; return eff; }
    // Descendants' Path: reveal the top card; a creature card sharing a creature type with your creature may be cast free; otherwise it goes to the bottom
    if (/^reveal the top card of your library\. if it's a creature card that shares a creature type with a creature you control, you may cast it without paying its mana cost\. if you don't cast it, put it on the bottom of your library$/.test(whole)) { eff.ops.push({ op: 'descPath' }); eff.status = 'auto'; return eff; }
    // Fraying Sanity: the enchanted player mills as many cards as were put into their graveyard this turn
    if (/^enchanted player mills x cards, where x is the number of cards put into their graveyard from anywhere this turn$/.test(whole)) { eff.ops.push({ op: 'mill', who: { cursedPlayer: true }, amt: { gyInTurnCursed: true } }); eff.status = 'auto'; return eff; }
    // Gilded Drake: exchange control with up to one opposing creature, or sacrifice it; the ability resolves even if its target became illegal (CR 608.2b exception written on the card)
    if (/^exchange control of ~ and up to one target creature an opponent controls\. if you don't or can't make an exchange, sacrifice ~\. this ability still resolves if its target becomes illegal$/.test(whole)) {
      eff.targets.push({ kinds: ['creature'], ctrl: 'opp', adj: [], count: 1, upTo: true });
      eff.ops.push({ op: 'exchangeControl', a: { self: true }, b: { t: 0 }, sacIfNone: true });
      eff.noFizzle = true; eff.status = 'auto'; return eff;
    }
    // Rampaging Yao Guai: "destroy any number of target artifacts and/or enchantments with total mana value x or less" (the total is checked as targets are chosen, CR 601.2c)
    if (/^destroy any number of target artifacts and\/or enchantments with total mana value x or less$/.test(whole)) {
      eff.targets.push({ kinds: ['artifact', 'enchantment'], ctrl: null, adj: [], count: 'any', upTo: true, totalMvMax: 'X' });
      eff.ops.push({ op: 'destroy', to: { t: 0 } });
      eff.status = 'auto'; return eff;
    }
    // Semester's End: exile your creatures and/or planeswalkers; they return at the next end step with an extra counter (a +1/+1 counter on a creature, a loyalty counter on a planeswalker)
    if (/^exile any number of target creatures and\/or planeswalkers you control\. at the beginning of the next end step, return each of them to the battlefield under its owner's control\. each of them enters with an additional \+1\/\+1 counter on it if it's a creature and an additional loyalty counter on it if it's a planeswalker$/.test(whole)) {
      eff.targets.push({ kinds: ['creature', 'planeswalker'], ctrl: 'you', adj: [], count: 'any', upTo: true });
      eff.ops.push({ op: 'exile', to: { t: 0 } }, { op: 'delayed', when: 'nextEnd', ops: [{ op: 'reanimate', to: { t: 0 }, tapped: false, owner: true, enterCounters: [{ kind: '+1/+1', n: 1, ifType: 'creature' }, { kind: 'loyalty', n: 1, ifType: 'planeswalker' }] }] });
      eff.status = 'auto'; return eff;
    }
    // Expel the Interlopers: "choose a number between 0 and 10. destroy all creatures with power greater than or equal to the chosen number"
    { const ex = /^choose a number between (\d+) and (\d+)\. destroy all creatures with power greater than or equal to the chosen number$/.exec(whole);
      if (ex) { eff.ops.push({ op: 'numberWrath', min: +ex[1], max: +ex[2] }); eff.status = 'auto'; return eff; } }
    // Court of Cunning: "any number of target players each mill two cards. if you're the monarch, each of those players mills ten cards instead"
    { const cc = /^any number of target players each mill (\w+) cards\. if you're the monarch, each of those players mills (\w+) cards instead$/.exec(whole);
      if (cc && num(cc[1]) && num(cc[2])) { eff.targets.push({ kinds: ['player'], ctrl: null, adj: [], count: 'any', upTo: true }); eff.ops.push({ op: 'if', cond: { monarch: true }, ops: [{ op: 'mill', who: { t: 0 }, amt: { n: num(cc[2]) } }], orElse: [{ op: 'mill', who: { t: 0 }, amt: { n: num(cc[1]) } }] }); eff.status = 'auto'; return eff; } }
    // Sacrifice (the spell): "add an amount of {b} equal to the sacrificed creature's mana value" (the table keeps no mana pool, so the amount is told)
    { const am = /^add an amount of \{([wubrgc])\} equal to the sacrificed creature's mana value$/.exec(whole); if (am) { eff.ops.push({ op: 'manaAmt', amt: { sacrificedMv: true }, color: am[1].toUpperCase() }); eff.status = 'auto'; return eff; } }
    // Final Parting: "search your library for two cards. put one into your hand and the other into your graveyard. then shuffle"
    if (/^search your library for two cards\. put one into your hand and the other into your graveyard\. then shuffle$/.test(whole)) { eff.ops.push({ op: 'search', amt: { n: 2 }, dest: 'handGy', filter: 'card' }); eff.status = 'auto'; return eff; }
    // Raging Ravine: '... creature with "whenever this creature attacks, put a +1/+1 counter on it." it's still a land' (the sentence after the quote stays a land)
    for (let si = 0; si < sents.length; si++) sents[si] = sents[si].replace(/^((?:until end of turn, )?~ becomes an? .+ creature with "[^"]+?)\.?" it's still a land$/, '$1."');
    // Momentous Fall: "you draw cards equal to the sacrificed creature's power, then you gain life equal to its toughness"
    for (let si = 0; si < sents.length; si++) { const mf = /^(you draw cards equal to the sacrificed creature's power), then (you gain life equal to) its toughness$/.exec(sents[si]); if (mf) sents.splice(si, 1, mf[1], `${mf[2]} the sacrificed creature's toughness`); }
    // Parasitic Impetus: "whenever enchanted creature attacks, its controller loses 2 life ..." (its: the enchanted creature's)
    if (ctx.attachedAtk) for (let si = 0; si < sents.length; si++) sents[si] = sents[si].replace(/^its controller (loses|gains) /, "enchanted creature's controller $1 ");
    // Thrasios: "scry 1, then reveal the top card of your library"
    for (let si = 0; si < sents.length; si++) { const tr = /^(scry \d+), then (reveal the top card of your library)$/.exec(sents[si]); if (tr) sents.splice(si, 1, tr[1], tr[2]); }
    // Urabrask's Forge: "put an oil counter on ~, then create an x/1 ... token ..., where x is the number of oil counters on ~" (in order, so the new counter is counted)
    for (let si = 0; si < sents.length; si++) { const uf = /^(put an? [a-z]+ counter on ~), then (create .+)$/.exec(sents[si]); if (uf) sents.splice(si, 1, uf[1], uf[2]); }
    // Icon of Ancestry: "you may reveal a creature card of the chosen type from among them and put it into your hand"
    for (let si = 0; si < sents.length; si++) { const r = sents[si].replace(/^(you may reveal an? creature card) of the chosen type (from among them and put it into your hand)$/, '$1 $2'); if (r !== sents[si]) { sents[si] = r; ctx._digChosen = true; } }
    // Replicating Ring: "then if it has eight or more night counters on it, remove all of them and ..." checks ~ after the counter goes on (CR 603.4 doesn't apply: it's part of the effect)
    // Brass's Tunnel-Grinder: "then if there are three or more bore counters on it, remove those counters and transform it"
    for (let si = 1; si < sents.length; si++) sents[si] = sents[si].replace(/^then if there are (\w+) or more ([+-]1\/[+-]1|[a-z]+) counters on it, remove those counters and transform it$/, (q, n, k) => `if ~ has ${n} or more ${k} counters on it, remove all ${k} counters from ~ and transform ~`);
    for (let si = 1; si < sents.length; si++) sents[si] = sents[si].replace(/^then if it has (\w+) or more ([+-]1\/[+-]1|[a-z]+) counters on it, remove all of them and /, (q, n, k) => `if ~ has ${n} or more ${k} counters on it, remove all ${k} counters from ~ and `);
    // Sevinne's Reclamation: a copy of a mass return resolves first and returns the same cards, so the original finds nothing more (CR 707.10)
    if (/^return all permanent cards with mana value \d+ or less from your graveyard to the battlefield\. if (?:~|this spell) was cast from a graveyard, you may copy (?:~|this spell)(?: and may choose a new target for the copy)?$/.test(whole)) sents.splice(1);
    // Conduit of Worlds: cast a permanent card from your graveyard only if it's your first spell this turn, then no more spells this turn
    // Well of Lost Dreams: "you may pay {x}, where x is less than or equal to the amount of life you gained. if you do, draw x cards"
    if (/^you may pay \{x\}, where x is less than or equal to the amount of life you gained\. if you do, draw x cards$/.test(whole)) {
      eff.ops.push({ op: 'payXUpTo', max: { evAmt: true }, ops: [{ op: 'draw', who: { you: true }, amt: { x: true } }] });
      eff.status = 'auto'; return eff;
    }
    if (/^choose target nonland permanent card in your graveyard\. if you haven't cast a spell this turn, you may cast that card\. if you do, you can't cast additional spells this turn$/.test(whole)) {
      eff.targets.push({ kinds: ['card'], ctrl: 'you', adj: ['nonland'], cardTypes: ['permanent'], zone: 'graveyard' });
      eff.ops.push({ op: 'conduitCast', to: { t: 0 } });
      eff.status = 'auto'; return eff;
    }
    // Gifts Ungiven: up to four cards with different names; the opponent picks two for the graveyard (CR 701.23)
    if (/^search your library for up to four cards with different names and reveal them\. target opponent chooses two of those cards\. put the chosen cards into your graveyard and the rest into your hand(?:, then shuffle|\. then shuffle)$/.test(whole)) {
      eff.targets = [{ kinds: ['opponent'], ctrl: null, adj: [] }];
      eff.ops.push({ op: 'gifts', n: 4, k: 2, opp: { t: 0 } }); eff.status = 'auto'; return eff;
    }
    // Season of Weaving: "choose an artifact or creature you control. create a token that's a copy of it" (chosen, not targeted)
    { const cc = /^choose an? ((?:artifact|creature|enchantment|land|nonland permanent|permanent)(?: or (?:artifact|creature|enchantment|land))?) you control\. create a token that's a copy of it$/.exec(whole);
      if (cc) { eff.ops.push({ op: 'chooseCopyToken', kinds: cc[1].replace(/^nonland permanent$/, 'nonland').split(' or ') }); eff.status = 'auto'; return eff; } }
    // Currency Converter: "put a card exiled with ~ into its owner's graveyard. if it's a land card, create ... if it's a nonland card, create ..."
    { const cc = /^put a card exiled with ~ into its owner's graveyard\. if it's a land card, (create [^.]+)\. if it's a nonland card, (create [^.]+)$/.exec(whole);
      const a1 = cc && parseEffect(cc[1], null, {}), a2 = cc && parseEffect(cc[2], null, {});
      if (a1 && a2 && a1.status === 'auto' && a2.status === 'auto' && !a1.targets.length && !a2.targets.length) { eff.ops.push({ op: 'exiledWithToGy', land: a1.ops, nonland: a2.ops }); eff.status = 'auto'; return eff; } }
    // Intuition: three cards (any names); the opponent picks one for your hand, the rest go to your graveyard
    if (/^search your library for three cards and reveal them\. target opponent chooses one(?: of them)?\. put that card into your hand and the rest into your graveyard(?:, then shuffle|\. then shuffle)$/.test(whole)) {
      eff.targets = [{ kinds: ['opponent'], ctrl: null, adj: [] }];
      eff.ops.push({ op: 'gifts', n: 3, k: 1, opp: { t: 0 }, toHand: true, anyNames: true }); eff.status = 'auto'; return eff;
    }
    // Odric, Lunarch Marshal: each listed keyword is shared if any creature you control has it, checked as it resolves (CR 608.2h)
    { const od = /^creatures you control gain ([a-z ]+) until end of turn if a creature you control has \1\. the same is true for ((?:[a-z ]+, )+and [a-z ]+)$/.exec(whole);
      if (od) { const kws = [od[1]].concat(od[2].replace(/, and /, ', ').split(', ').map(x => x.trim())); eff.ops.push({ op: 'shareKws', kws }); eff.status = 'auto'; return eff; } }
    // Fell the Mighty: the target's power is read as it resolves (CR 608.2h)
    if (/^destroy all creatures with power greater than target creature's power$/.test(whole)) {
      eff.targets = [{ kinds: ['creature'], ctrl: null, adj: [] }];
      eff.ops.push({ op: 'destroy', to: { group: { each: 'creature', adj: [], powGtT: 0 } } });
      eff.status = 'auto'; return eff;
    }
    // Comet Storm: one target, plus another for each time it was kicked; each takes X (CR 702.33c, 601.2c)
    if (/^choose any target, then choose another target for each time (?:~|this spell) was kicked\. (?:~|this spell) deals x damage to each of them$/.test(whole)) {
      eff.targets = [{ kinds: ['creature', 'player', 'planeswalker', 'battle'], ctrl: null, adj: [], any: true, count: 'kick1', each: true }];
      eff.ops.push({ op: 'damage', amt: { x: true }, to: { t: 0 }, src: { self: true } });
      eff.x = true; eff.status = 'auto'; return eff;
    }
    // Tibalt's Trickery: counter it, then its controller mills 1-3 at random and casts the next nonland card with another name for free (CR 608.2g)
    if (/^counter target spell\. choose 1, 2, or 3 at random\. its controller mills that many cards, then exiles cards from the top of their library until they exile a nonland card with a different name than that spell\. they may cast that card without paying its mana cost\. then they put the exiled cards on the bottom of their library in a random order$/.test(whole)) {
      eff.targets.push({ kinds: ['spell'], ctrl: null, adj: [] });
      eff.ops.push({ op: 'tibalt', to: { t: 0 } });
      eff.status = 'auto'; return eff;
    }
    // Emry, Lurker of the Loch: "choose target artifact card in your graveyard. you may cast that card this turn" (CR 601.3)
    {
      // Goblin Welder: both targets must still be legal, and the swap is simultaneous (CR 608.2b)
      if (/^choose target artifact a player controls and target artifact card in that player's graveyard\. if both targets are still legal as this ability resolves, that player simultaneously sacrifices the artifact and returns the artifact card to the battlefield$/.test(whole)) {
        eff.targets.push({ kinds: ['artifact'], ctrl: null, adj: [] }, { kinds: ['card'], ctrl: null, adj: [], cardTypes: ['artifact'], zone: 'graveyard' });
        eff.ops.push({ op: 'weld', to: { t: 0 }, gy: { t: 1 } });
        eff.status = 'auto'; return eff;
      }
      const em = /^choose target (artifact|creature|instant|sorcery|enchantment|permanent|instant or sorcery) card in your graveyard\. you may cast (?:that card|it) this turn$/.exec(whole);
      if (em) {
        eff.targets.push({ kinds: ['card'], ctrl: 'you', adj: [], cardTypes: em[1].split(' or '), zone: 'graveyard' });
        eff.ops.push({ op: 'playTarget', to: { t: 0 }, castOnly: true });
        eff.status = 'auto'; return eff;
      }
    }
    // Snapcaster-style casting from your graveyard: "you may cast target instant or sorcery card [with mana value N or less] from your graveyard [this turn] [without paying its mana cost]. if that spell would be put into your graveyard, exile it instead" (CR 601.2, 614.1a)
    {
      const gc = /^(?:you may )?cast target (instant|sorcery|instant or sorcery|creature|artifact|enchantment) card(?: with mana value (\d+) or less)? from your graveyard( this turn)?( without paying its mana cost)?(?:\. if that (?:spell|card) would be put into your graveyard(?: this turn)?, exile it instead)?$/.exec(whole);
      if (gc) {
        const spec = { kinds: ['card'], ctrl: 'you', adj: [], cardTypes: gc[1].split(' or '), zone: 'graveyard' };
        if (gc[2] != null) spec.mvMax = +gc[2];
        eff.targets.push(spec);
        const exile = / exile it instead$/.test(whole);
        if (gc[3]) eff.ops.push({ op: 'playTarget', to: { t: 0 }, castOnly: true, free: !!gc[4], exileAfter: exile });
        else eff.ops.push({ op: 'castTargetNow', to: { t: 0 }, free: !!gc[4], exileAfter: exile });
        eff.status = 'auto'; return eff;
      }
    }
    // Tinybones, the Pickpocket: "you may cast target nonland permanent card from that player's graveyard, and mana of any type can be spent to cast that spell" (that player: the one it dealt combat damage to)
    if (hint && hint.thatPlayer === 'damagedPlayer' && /^you may cast target nonland permanent card from that player's graveyard, and mana of any type can be spent to cast that spell$/.test(whole)) {
      eff.targets.push({ kinds: ['card'], ctrl: null, adj: [], cardTypes: ['artifact', 'creature', 'enchantment', 'planeswalker', 'battle'], zone: 'graveyard', ofDamaged: true });
      eff.ops.push({ op: 'castTargetNow', to: { t: 0 }, free: false, anyMana: true });
      eff.status = 'auto'; return eff;
    }
    // Agatha's Soul Cauldron: "exile target card from a graveyard. when a creature card is exiled this way, X" (a reflexive trigger, CR 603.12)
    {
      const ag = /^exile target card from a graveyard\. when an? (creature|land|artifact|instant|sorcery) card is exiled this way, (.+)$/.exec(whole);
      if (ag) {
        const sub = parseEffect(ag[2]);
        if (sub.status === 'auto' && (sub.ops || []).length) {
          eff.targets.push({ kinds: ['card'], ctrl: null, adj: [], zone: 'graveyard' });
          eff.ops.push({ op: 'exile', to: { t: 0 }, markWith: true }, { op: 'ifType', to: { t: 0 }, type: ag[1], then: [{ op: 'ifDo', ops: [], reflex: Object.assign(sub, { text: ag[2] }), mandatory: true }], otherwise: [] });
          eff.status = 'auto'; return eff;
        }
      }
    }
    // Valakut Exploration: the cards still exiled with it go to the graveyard, and it deals that much damage to each opponent (CR 607.2a)
    if (/^put them into their owners?'s? graveyards?[.,] then ~ deals that much damage to each opponent$/.test(whole)) {
      eff.ops.push({ op: 'exiledWithDump', dmgEachOpp: true }); eff.status = 'auto'; return eff;
    }
    // Meren of Clan Nel Toth: the chosen card's mana value against your experience counters picks battlefield or hand
    if (/^choose target creature card in your graveyard\. if that card's mana value is less than or equal to the number of experience counters you have, return it to the battlefield\. otherwise, put it into your hand$/.test(whole)) {
      eff.targets.push({ kinds: ['card'], ctrl: 'you', adj: [], cardTypes: ['creature'], zone: 'graveyard' });
      eff.ops.push({ op: 'ifMV', to: { t: 0 }, le: { pCounter: 'experience' }, then: [{ op: 'reanimate', to: { t: 0 }, tapped: false }], otherwise: [{ op: 'toHand', to: { t: 0 } }] });
      eff.status = 'auto'; return eff;
    }
    // Cling to Dust: the exiled card's type picks the second half
    {
      const cd = /^target player exiles target card from their graveyard\. if a (creature|land|artifact|instant|sorcery) card was exiled this way, you gain (\d+) life\. otherwise, you draw a card$/.exec(whole);
      if (cd) {
        eff.targets.push({ kinds: ['card'], ctrl: null, adj: [], zone: 'graveyard' });
        eff.ops.push({ op: 'exile', to: { t: 0 } }, { op: 'ifType', to: { t: 0 }, type: cd[1], then: [{ op: 'gainLife', who: { you: true }, amt: { n: +cd[2] } }], otherwise: [{ op: 'draw', who: { you: true }, amt: { n: 1 } }] });
        eff.status = 'auto'; return eff;
      }
    }
    // Electro, Assaulting Battery: "you may pay {x}. when you do, he deals x damage to target player" (a reflexive trigger, CR 603.12)
    {
      const px = /^you may pay \{x\}\. when you do, (?:~|he|she|it|they) deals x damage to (target player|target opponent|any target|target creature)$/.exec(whole);
      if (px) { const sub = parseEffect('~ deals x damage to ' + px[1]); if (sub.status === 'auto') { eff.ops.push({ op: 'ifDo', ops: [{ op: 'payXAny' }], reflex: Object.assign(sub, { text: '~ deals x damage to ' + px[1] }), optional: true, ask: 'pay {x}' }); eff.status = 'auto'; return eff; } }
    }
    // Agitator Ant: each player may put two +1/+1 counters on a creature they control; each creature that got them is goaded
    if (/^each player may put two \+1\/\+1 counters on a creature they control\. goad each creature that had counters put on it this way$/.test(whole)) { eff.ops.push({ op: 'eachCountersGoad', n: 2 }); eff.status = 'auto'; return eff; }
    // Finale of Glory: "if x is 10 or more, also create ..." (the "also" adds nothing)
    for (let si = 1; si < sents.length; si++) sents[si] = String(sents[si]).trim().replace(/^(if [^,]+, )also /, '$1');
    // Belladonna Took: "you gain 1 life if this is the first time this ability has resolved this turn" reads as "if ..., you gain 1 life"
    for (let si = 0; si < sents.length; si++) sents[si] = String(sents[si]).trim().replace(/^(.+?) if (this is the [a-z]+ time this ability has resolved this turn)$/, 'if $2, $1');
    // Orthion: "create five tokens that are copies of ... they gain haste": "they" are the new tokens
    for (let si = 1; si < sents.length; si++) if (/^they gain haste$/.test(String(sents[si]).trim()) && /^create .+ tokens that are copies of /.test(String(sents[si - 1]).trim())) sents[si] = 'it gains haste';
    // Silkguard: "auras, equipment, and modified creatures you control gain hexproof until end of turn" (checked as it resolves, after the counters)
    for (let si = 1; si < sents.length; si++) if (/^auras, equipment, and modified creatures you control gain hexproof until end of turn$/.test(String(sents[si]).trim())) sents[si] = 'hexproof-modified';
    // Lich-Knights' Conquest: sacrifice any number of artifacts, enchantments and/or tokens, then return that many creature cards
    if (/^sacrifice any number of artifacts, enchantments, and\/or tokens\. return that many creature cards from your graveyard to the battlefield$/.test(whole)) { eff.ops.push({ op: 'sacAnyReturn' }); eff.status = 'auto'; return eff; }
    // Sephiroth, One-Winged Angel: "you may sacrifice any number of other creatures. if you do, draw that many cards"
    {
      const sa = /^you may sacrifice any number of other (creatures|artifacts|permanents)\. if you do, draw that many cards$/.exec(whole);
      if (sa) { eff.ops.push({ op: 'sacAnyDraw', kind: sa[1].replace(/s$/, ''), other: true }); eff.status = 'auto'; return eff; }
    }
    // Fable of the Mirror-Breaker chapter II: discard up to N, then draw that many (one act: the draw counts the discard)
    {
      const rm = /^(?:you may )?discard (up to (one|two|three|four)|any number of) cards?(?:, then|\. if you do,) draw that many cards( plus one)?$/.exec(whole);
      if (rm) { eff.ops.push(Object.assign({ op: 'rummage', max: rm[2] ? num(rm[2]) : 99 }, rm[3] ? { plus: 1 } : {})); eff.status = 'auto'; return eff; }
    }
    // Brass's Bounty: "for each land you control, create a treasure token"; Crime Novelist: "put a +1/+1 counter on ~ and add {r}"
    for (let i = 0; i < sents.length; i++) {
      sents[i] = sents[i].replace(/^for each ([^,]+), (create .+? tokens?)$/, '$2 for each $1');
      const am = /^(.+) and (add (?:\{[^}]+\})+)$/.exec(sents[i]);
      if (am && !/^add /.test(am[1])) sents.splice(i, 1, am[1], am[2]);
      const ya = /^you add ((?:\{[^}]+\})+) and (.+)$/.exec(sents[i]);   // Priest of Forgotten Gods: "you add {b}{b} and draw a card"
      if (ya) sents.splice(i, 1, 'add ' + ya[1], ya[2]);
    }
    // Traverse the Outlands: "search your library for up to x basic land cards, where x is .... put them onto the battlefield tapped, then shuffle"
    for (let i = 0; i + 1 < sents.length; i++) {
      const tm = /^(search your library for up to x [a-z ]+? cards), (where x is .+?)\.?$/.exec(String(sents[i]).trim());
      const tn = tm && /^put (?:them|those cards) onto the battlefield( tapped)?(?:, then shuffle)?\.?$/.exec(String(sents[i + 1]).trim());
      if (tm && tn) sents.splice(i, 2, `${tm[1]}, put them onto the battlefield${tn[1] || ''}, then shuffle, ${tm[2]}`);
    }
    // Harvest Season: the same thing in one sentence, with "where x is" in the middle
    for (let i = 0; i < sents.length; i++) {
      const hs = /^(search your library for up to x [a-z ]+? cards), (where x is .+?), put (?:them|those cards) onto the battlefield( tapped)?, then shuffle\.?$/.exec(String(sents[i]).trim());
      if (hs) sents[i] = `${hs[1]}, put them onto the battlefield${hs[3] || ''}, then shuffle, ${hs[2]}`;
    }
    // Eldritch Evolution, Birthing Pod, Neoform: the found card goes onto the battlefield in the next sentence, and its
    // mana value is counted from the sacrificed creature ("where x is 2 plus ...", "equal to 1 plus ...")
    for (let i = 0; i < sents.length; i++) {
      sents[i] = sents[i].replace(/^(search your library for an? [a-z ]*?card) with mana value equal to (\d+ plus the sacrificed (?:creature|permanent|artifact)'s mana value)(, .+)$/, '$1 with mana value x$3, where x is $2');
      if (/^search your library for .+ with mana value x(?: or less)?, where x is .+$/.test(sents[i]) && /^put that card onto the battlefield(?:, then shuffle)?$/.test(sents[i + 1] || '')) {
        const mw = /^(.+), (where x is .+)$/.exec(sents[i]);
        sents.splice(i, 2, `${mw[1]}, put it onto the battlefield, then shuffle, ${mw[2]}`);
      }
    }
    // Chainer, Nightmare Adept: permission to cast one creature spell from your graveyard this turn (CR 601.3); "may" is the permission, not a choice now
    { const gm = /^you may cast an? (creature|artifact|enchantment|permanent) spell from your graveyard this turn$/.exec(whole); if (gm) { eff.ops.push({ op: 'gyCastTurn', kind: gm[1] }); eff.status = 'auto'; return eff; } }
    // Grenzo, Dungeon Warden: the bottom card goes to the graveyard, then a small enough creature card comes back (CR 608.2c)
    if (/^put the bottom card of your library into your graveyard\. if it's a creature card with power less than or equal to ~'s power, put it onto the battlefield$/.test(whole)) { eff.ops.push({ op: 'millBottom', back: { kind: 'creature', powLeSrc: true } }); eff.status = 'auto'; return eff; }
    if (/^the owner of target permanent shuffles it into their library, then reveals the top card of their library\. if it's a permanent card, they put it onto the battlefield$/.test(whole)) sents.splice(0, sents.length, 'chaos warp target permanent');
    if (/^look at the top card of your library\. if it's a creature card of the chosen type, you may reveal it and put it into your hand$/.test(whole)) sents.splice(0, sents.length, 'horn top');
    if (/^create a token that's a copy of equipped creature, except the token isn't legendary\. that token gains haste$/.test(whole)) sents.splice(0, sents.length, 'create a token that\'s a copy of equipped creature, except it isn\'t legendary and has haste');
    // Claim Jumper: a second search for a plains if an opponent still controls more lands; shuffle once, only if you searched
    { const cj = /^you may search your library for an? ([a-z]+) card and put it onto the battlefield tapped\. then if an opponent controls more lands than you, repeat this process once\. if you search your library this way, shuffle$/.exec(whole);
      if (cj) { const srch = () => ({ op: 'search', amt: { n: 1 }, dest: 'battlefield', tapped: true, filter: cj[1] }), ask = 'search your library for a ' + cj[1] + ' card and put it onto the battlefield tapped';
        const second = (shuffleAnyway) => ({ op: 'if', cond: { oppMoreLands: true }, ops: [{ op: 'ifDo', ops: [srch()], then: [{ op: 'shuffle' }], orElse: shuffleAnyway ? [{ op: 'shuffle' }] : [], optional: true, ask }], orElse: shuffleAnyway ? [{ op: 'shuffle' }] : [] });
        eff.ops.push({ op: 'ifDo', ops: [srch()], then: [second(true)], orElse: [second(false)], optional: true, ask }); eff.status = 'auto'; return eff; } }
    if (/^each other player discards a card\. you draw a card for each card discarded this way$/.test(whole)) sents.splice(0, sents.length, 'syphon mind');
    if (/^its controller may draw a card if its power is greater than each other creature's power$/.test(whole)) sents.splice(0, sents.length, 'selvala draw');
    if (/^reveal the top card of your library and put that card into your hand\. you lose life equal to its mana value\. you may repeat this process any number of times$/.test(whole)) sents.splice(0, sents.length, 'ad nauseam');
    // Ashling, Flame Dancer: "if it's the third time, add {r}{r}{r}{r}" follows "if this is the second time this ability has resolved this turn, ..."
    if (/ time this ability has resolved this turn\b/.test(whole)) for (let i = 0; i < sents.length; i++) sents[i] = sents[i].replace(/^if it's the (second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth) time, /, 'if this is the $1 time this ability has resolved this turn, ');
    // Cultivator Colossus: "you may put a land card from your hand onto the battlefield tapped. if you do, draw a card and repeat this process"
    if (/^you may put a land card from your hand onto the battlefield tapped\. if you do, draw a card and repeat this process$/.test(whole)) sents.splice(0, sents.length, 'colossus loop');
    // Braids, Arisen Nightmare: one sacrifice, then each opponent matches a type of it or pays 2 life and you draw
    // Chain of Vapor, Chain of Plasma-style chains: "then that permanent's controller may sacrifice a land of their choice. if the player does, they may copy this spell and may choose a new target for that copy"
    for (let si = 1; si + 1 < sents.length; si++) { if (/^then that permanent's controller may sacrifice a land(?: of their choice)?\.?$/.test(String(sents[si]).trim()) && /^if the player does, they may copy (?:this spell|~) and may choose a new target for that copy\.?$/.test(String(sents[si + 1]).trim())) sents.splice(si, 2, 'chain-copy land'); }
    // Springheart Nantuko: pay to copy the creature it's attached to, otherwise an Insect
    { const sn = /^you may pay ((?:\{[^}]+\})+) if ~ is attached to a creature you control\. if you do, create a token that's a copy of that creature\. if you didn't create a token this way, (create .+)$/.exec(whole); if (sn) sents.splice(0, sents.length, `nantuko-copy ${sn[1]}|${sn[2]}`); }
    // Mizzix's Mastery: exile instants and sorceries from your graveyard, then cast a copy of each for free (overload: each one)
    for (let si = 0; si + 1 < sents.length; si++) { const mz = /^exile (target|each) card that's an instant or sorcery from your graveyard\.?$/.exec(String(sents[si]).trim()); if (mz && /^for each card exiled this way, copy it, and you may cast the copy without paying its mana cost\.?$/.test(String(sents[si + 1]).trim())) sents.splice(si, 2, `mizzix ${mz[1]} instant or sorcery card from your graveyard`); }
    // Beseech the Mirror: search, exile face down, cast it free if bargained and small enough, otherwise into your hand
    { const bm = /^search your library for a card, exile it face down, then shuffle\. if (?:~|this spell) was bargained, you may cast the exiled card without paying its mana cost if that spell's mana value is (\d+) or less\. put the exiled card into your hand if it wasn't cast this way$/.exec(whole); if (bm) sents.splice(0, sents.length, 'beseech ' + bm[1]); }
    // Tempt with Vengeance: X hasty 1/1 Elementals for you; each opponent may make X too; for each who does, you make X more
    if (/^(?:tempting offer [—-] )?create x 1\/1 red elemental creature tokens with haste\. each opponent may create x 1\/1 red elemental creature tokens with haste\. for each opponent who does, create x 1\/1 red elemental creature tokens with haste$/.test(whole)) { ctx.x = true; eff.ops.push({ op: 'temptTokens', amt: { x: true }, def: { name: 'Elemental', power: 1, toughness: 1, colors: 'R', typeLine: 'Token Creature — Elemental', oracle: 'Haste' } }); eff.x = true; eff.status = 'auto'; return eff; }
    // Tempt with Bunnies: you draw and make a Rabbit; each opponent may too; for each who does, you do it again
    if (/^(?:tempting offer [—-] )?draw a card and create a 1\/1 white rabbit creature token\. then each opponent may draw a card and create a 1\/1 white rabbit creature token\. for each opponent who does, you draw a card and you create a 1\/1 white rabbit creature token$/.test(whole)) sents.splice(0, sents.length, 'tempt-bunnies');
    // Tempt with Discovery (tempting offer, CR 702 none: just its text)
    if (/^(?:tempting offer [—-] )?search your library for an? (land|creature|artifact|enchantment) card and put it onto the battlefield\. each opponent may search their library for an? \1 card and put it onto the battlefield\. for each opponent who searches a library this way, search your library for an? \1 card and put it onto the battlefield\. then each player who searched a library this way shuffles$/.test(whole)) sents.splice(0, sents.length, 'tempt-search ' + /for an? ([a-z]+) card/.exec(whole)[1]);
    if (/^you may sacrifice an artifact, creature, enchantment, land, or planeswalker\. if you do, each opponent may sacrifice a permanent (?:of their choice |they control )?that shares a card type with it\. for each opponent who doesn't, that player loses 2 life and you draw a card$/.test(whole)) sents.splice(0, sents.length, 'braids');
    // Ezuri's Predation: one token for each creature the opponents control, and each token fights a different one of them
    { const ez = /^for each creature (?:your opponents control|an opponent controls), (create an? [^.]+? creature token)\. each of those tokens fights a different one of those creatures$/.exec(whole); if (ez) sents.splice(0, sents.length, 'predation ' + ez[1]); }
    if (/^you gain half x life and draw half x cards\. round down each time$/.test(whole)) sents.splice(0, sents.length, 'gain-draw-half-x down');
    // Peer into the Abyss: each half is counted for that player and rounded up
    { const pa = /^(target player|@t\d+) draws cards equal to half the number of cards in their library and loses half their life\. round up each time$/.exec(whole); if (pa) sents.splice(0, sents.length, `${pa[1]} peers into the abyss`); }
    // Scapeshift: the number sacrificed sets how many lands are found
    if (/^sacrifice any number of lands\. search your library for up to that many land cards, put them onto the battlefield tapped, then shuffle$/.test(whole)) sents.splice(0, sents.length, 'scapeshift');
    // Torment of Hailfire: one repeated choice for each opponent
    { const tm = /^repeat the following process x times\. each opponent loses (\d+) life unless that player sacrifices a nonland permanent(?: of their choice)? or discards a card$/.exec(whole); if (tm) sents.splice(0, sents.length, 'punish x ' + tm[1]); }
    // Dauthi Voidwalker: in a live game the card sits on its owner's screen, so that case is by hand
    if (/^choose an exiled card an opponent owns with a void counter on it\. you may play it this turn without paying its mana cost$/.test(whole)) sents.splice(0, sents.length, 'void play');
    // Skrelv, Defector Mite: one color, chosen as it resolves, for both the hexproof and the evasion
    // The Black Gate: "choose a player with the most life or tied for most life. target creature can't be blocked by creatures that player controls this turn"
    if (/^choose a player with the most life or tied for most life\. target creature can't be blocked by creatures that player controls this turn$/.test(whole)) sents.splice(0, sents.length, 'black gate evade target creature');
    if (/^choose a color\. another target creature you control gains toxic 1 and hexproof from that color until end of turn\. it can't be blocked by creatures of that color this turn$/.test(whole)) sents.splice(0, sents.length, 'skrelv color ward another target creature you control');
    // Scroll Rack: swap any number of cards in hand for the same number from the top, then put the old ones back on top
    if (/^exile any number of cards from your hand face down\. put that many cards from the top of your library into your hand\. then look at the exiled cards and put them on top of your library in any order$/.test(whole)) sents.splice(0, sents.length, 'scroll rack');
    // Cut a Deal: every opponent draws, so you draw one for each of them
    if (/^each opponent draws a card, then you draw a card for each opponent who drew a card this way$/.test(whole)) sents.splice(0, sents.length, 'each opponent draws a card', 'you draw cards equal to the number of opponents you have');
    // Approach of the Second Sun: the second one cast from your hand wins, otherwise it goes seventh from the top
    // Demonic Consultation, Tainted Pact: digging the library by name
    if (/^return from your graveyard to the battlefield any number of target creature cards that each have a different mana value x or less$/.test(whole)) sents.splice(0, sents.length, 'agadeem return');
    if (/^choose a card name\. exile the top (\w+) cards of your library, then reveal cards from the top of your library until you reveal a card with the chosen name\. put that card into your hand and exile all other cards revealed this way$/.test(whole)) sents.splice(0, sents.length, 'name dig ' + num(/exile the top (\w+) cards/.exec(whole)[1]));
    { const m0b = /^you may tap x untapped (\w+) you control\. if you do, ~ gets \+x\/\+0 until end of turn and deals x damage to the player or planeswalker it's attacking$/.exec(whole); if (m0b) sents.splice(0, sents.length, 'battlesphere tap ' + m0b[1]); }
    if (/^look at the top three cards of your library\. put one of them into your hand, put one of them on the bottom of your library, and exile one of them(\.|$)/.test(whole)) sents.splice(0, 2, 'split dig 3');
    if (/^exile the top card of your library\. you may put that card into your hand unless it has the same name as another card exiled this way\. repeat this process until you put a card into your hand or you exile two cards with the same name, whichever comes first$/.test(whole)) sents.splice(0, sents.length, 'pact dig');
    if (/^if (?:~|this spell) was cast from your hand and you've cast another spell named ~ this game, you win the game\. otherwise, put ~ into its owner's library seventh from the top and you gain (\d+) life$/.test(whole)) sents.splice(0, sents.length, 'approach sun ' + /gain (\d+) life$/.exec(whole)[1]);
    // Patriarch's Bidding: each player names a creature type, then every player returns their creature cards of any named type
    if (/^each player chooses a creature type\. each player returns all creature cards of a type chosen this way from their graveyard to the battlefield$/.test(whole)) sents.splice(0, sents.length, 'patriarch bidding');
    // Wheel of Misfortune: each player secretly chooses a number; the highest take that much damage, all but the lowest wheel
    if (/^each player secretly chooses a number 0 or greater, then all players reveal those numbers simultaneously and determine the highest and lowest numbers revealed this way\. ~ deals damage equal to the highest number to each player who chose that number\. each player who didn't choose the lowest number discards their hand, then draws seven cards$/.test(whole)) sents.splice(0, sents.length, 'secret number wheel');
    // Decimate: "choose target A, target B ... destroy the chosen permanents" is one destroy of each target
    { const dm = /^choose ((?:target [a-z]+, )+(?:and )?target [a-z]+|target [a-z]+ and target [a-z]+)\. destroy the chosen permanents$/.exec(whole); if (dm) sents.splice(0, sents.length, 'destroy ' + dm[1]); }
    if (/^each player exiles all creature cards from their graveyard, then sacrifices all creatures they control, then puts all cards they exiled this way onto the battlefield$/.test(whole)) sents.splice(0, sents.length, 'living death');
    // Archdruid's Charm: a land goes onto the battlefield tapped, anything else into your hand
    if (/^search your library for an? ([a-z]+ or [a-z]+) card and reveal it\. put it onto the battlefield tapped if it's a land card\. otherwise, put it into your hand\. then shuffle$/.test(whole)) sents.splice(0, sents.length, `search your library for a ${/^search your library for an? ([a-z]+ or [a-z]+) card/.exec(whole)[1]} card landbf`);
    if (/^until your next turn, your life total can't change and you gain protection from everything\. all permanents you control phase out\b/.test(whole)) sents.splice(0, sents.length, 'teferi protection', ...sents.filter(x => /^exile ~$/.test(x.trim())));
    // "sacrifice ~ unless you sacrifice a land" (The Gitrog Monster): a choice to pay, then the sacrifice if you don't (CR 118.12)
    // "you may choose a nonland card from it. if you do, that player discards that card": an optional choice from a revealed hand
    for (let si = 1; si < sents.length; si++) { if (/^you may choose (?:a|an|one) .+ from it$/.test(String(sents[si - 1]).trim()) && /^if you do, (?:that player|they) discards? (?:that card|it)$/.test(String(sents[si]).trim().replace(/\.$/, ''))) { sents[si] = 'that player discards that card'; sents[si - 1] = String(sents[si - 1]).trim().replace(/^you may choose /, 'you optionally choose '); } }
    // "put that card into your hand and the rest on the bottom of your library in a random order": two steps (a reveal-until)
    for (let si = 0; si < sents.length; si++) { const rm = /^(put those (?:land|creature|artifact|enchantment|nonland) cards (?:into your hand|onto the battlefield(?: tapped)?)) and (?:put )?the rest (on the bottom of your library in a random order|into your graveyard)$/.exec(String(sents[si]).trim().replace(/\.$/, '')); if (rm) sents.splice(si, 1, rm[1], 'put the rest ' + rm[2]); }
    for (let si = 0; si < sents.length; si++) { const rm = /^(put (?:that card|it) (?:into your hand|onto the battlefield(?: tapped)?)) and (?:put )?the rest (on the bottom of your library in a random order|into your graveyard)$/.exec(String(sents[si]).trim().replace(/\.$/, '')); if (rm) sents.splice(si, 1, rm[1], `put the rest ${rm[2]}`); }
    // Brave the Elements: "choose a color. white creatures you control gain protection from the chosen color until end of turn" (one choice, as it resolves)
    for (let si = 0; si + 1 < sents.length; si++) { if (/^for each player, choose an? [a-z ]+ card in that player's graveyard\.?$/.test(String(sents[si]).trim()) && /^put those cards onto the battlefield under your control\.?$/.test(String(sents[si + 1]).trim())) sents.splice(si, 2, 'reanimate-one-per-graveyard ' + /choose an? ([a-z ]+) card in/.exec(sents[si])[1]); }
    for (let si = 0; si + 1 < sents.length; si++) { if (String(sents[si]).trim().replace(/\.$/, '') === 'choose a color' && /\bgains? protection from the chosen color until end of turn\.?$/.test(String(sents[si + 1]).trim())) { sents.splice(si, 2, String(sents[si + 1]).trim().replace(/the chosen color/, 'the color of your choice')); } }
    // "create a 0/1 ... token. it has "sacrifice this creature: add {c}."": the quoted ability belongs to the token (CR 111.4)
    for (let si = 1; si < sents.length; si++) { const qm = /^(?:it has|they have|they each have|each of them has|those tokens have) ("[^"]+")$/.exec(String(sents[si]).trim()); const prev = String(sents[si - 1]).trim().replace(/\.$/, '');
      // Glimpse the Impossible: "... then create a 0/1 ... token for each card put into your graveyard this way. Those tokens have "...""
      if (qm && /\bcreate a [^"]+? token for each card put into your graveyard this way$/.test(prev)) { sents.splice(si - 1, 2, prev.replace(/ token for each card put into your graveyard this way$/, ` token with ${qm[1]} for each card put into your graveyard this way`)); si--; continue; }
      if (qm && /^(?:.+, )?create .*\btokens?(?: with [a-z, ]+)?$/.test(prev) && !/"/.test(prev) && !new RegExp(`\\b(?:${TOKEN_NAMED.join('|')}) tokens?$`).test(prev)) { sents.splice(si - 1, 2, / tokens? with [a-z, ]+$/.test(prev) ? `${prev} and ${qm[1]}` : `${prev} with ${qm[1]}`); si--; } }
    for (let si = 0; si < sents.length; si++) { const am = /^((?:destroy|exile) target [a-z ]+?) and you (lose|gain) life equal to its (power|toughness)\.?$/.exec(String(sents[si]).trim()); if (am) sents.splice(si, 1, am[1], `you ${am[2]} life equal to its ${am[3]}`); }
    for (let si = 0; si < sents.length; si++) { const um = /^sacrifice (?:it|~) unless you (.+?)\.?$/.exec(String(sents[si]).trim()); if (um) sents.splice(si, 1, 'you may ' + um[1], "if you don't, sacrifice ~"); }
    // Crimson Wisps: "X becomes red and gains haste until end of turn" is two effects with one duration
    for (let si = 0; si < sents.length; si++) { const cw = /^(@t\d+|target creature|~|it) becomes (white|blue|black|red|green|colorless) and gains (.+?) until end of turn\.?$/.exec(String(sents[si]).trim()); if (cw) sents.splice(si, 1, `${cw[1]} becomes ${cw[2]} until end of turn`, `it gains ${cw[3]} until end of turn`); }
    // Glimpse the Impossible: one delayed step, kept whole so its ", then" isn't split into two clauses
    for (let si = 0; si + 1 < sents.length; si++) { const cm = /^choose (artifact|creature|enchantment|land|planeswalker) or (artifact|creature|enchantment|land|planeswalker)$/.exec(String(sents[si]).trim()); if (cm && /^destroy all permanents of the chosen type$/.test(String(sents[si + 1]).trim())) sents.splice(si, 2, 'destroychosen ' + cm[1] + ' ' + cm[2]); }
    for (let si = 0; si + 1 < sents.length; si++) if (/^reveal a card from your hand or the top card of your library$/.test(String(sents[si]).trim()) && /^if you reveal a creature card this way, put it onto the battlefield$/.test(String(sents[si + 1]).trim())) { sents.splice(si, 2, 'revealhandortop'); }
    for (let si = 0; si + 1 < sents.length; si++) if (/^then you may choose a token you control$/.test(String(sents[si]).trim()) && /^if you do, each other token you control becomes a copy of that token$/.test(String(sents[si + 1]).trim())) { sents.splice(si, 2, 'tokenscopychosen'); }
    // Akiri, Fearless Voyager: "you may unattach an equipment from a creature you control. if you do, tap that creature and it gains indestructible until end of turn"
    for (let si = 0; si + 1 < sents.length; si++) if (/^you may unattach an equipment from a creature you control$/.test(String(sents[si]).trim()) && /^if you do, tap that creature and it gains indestructible until end of turn$/.test(String(sents[si + 1]).trim())) { sents.splice(si, 2, 'unattachequip tap indestructible'); }
    for (let si = 0; si < sents.length; si++) sents[si] = String(sents[si]).trim().replace(/^~ becomes a copy of (target .+), except it has (flying|haste|vigilance|trample|lifelink|deathtouch|reach) and this ability$/, '~ keepab$2 becomes a copy of $1');
    // Sarkhan, Soul Aflame: one sentence that the clause splitter would cut at "and"
    for (let si = 0; si < sents.length; si++) sents[si] = String(sents[si]).trim().replace(/^you may have ~ become a copy of (it|that creature) until end of turn, except its name is ~ and it's legendary in addition to its other types$/, 'copyself legendary $1');
    // Mirrodin Besieged: "draw a card, then discard a card. then if there are fifteen or more artifact cards in your graveyard, ..."
    for (let si = 1; si < sents.length; si++) sents[si] = String(sents[si]).trim().replace(/^then if (there are \w+ or more [a-z ]+ cards in your graveyard), /, 'if $1, ');
    // Primal Amulet: "put a charge counter on ~. then if there are four or more charge counters on it, ..." (it: ~)
    for (let si = 1; si < sents.length; si++) if (/counters? on ~\.?$/.test(String(sents[si - 1]).trim())) sents[si] = String(sents[si]).trim().replace(/^then if there are (\w+) or more ([a-z+\-/0-9]+) counters on it, /, 'if there are $1 or more $2 counters on ~, ');
    // Professor Onyx: "each opponent may discard a card. if they don't, they lose 3 life. repeat this process six more times" (one punisher, seven rounds)
    { const oi = sents.findIndex(x => /^each opponent may discard a card\.?$/.test(String(x).trim())); const lm = oi >= 0 && /^if they don't, they lose (\w+) life\.?$/.exec(String(sents[oi + 1] || '').trim()); const rm = lm && /^repeat this process (\w+) more times?\.?$/.exec(String(sents[oi + 2] || '').trim());
      if (lm && rm && typeof num(lm[1]) === 'number' && typeof num(rm[1]) === 'number') sents.splice(oi, 3, `punish discard ${num(lm[1])} x${num(rm[1]) + 1}`); }
    // Armored Skyhunter: the optional attach after the dig
    for (let si = 1; si < sents.length; si++) if (/^if an equipment is put onto the battlefield this way, you may attach it to a creature you control\.?$/.test(String(sents[si]).trim())) sents[si] = 'found equipment attach';
    // Mimic Vat: the imprint and its "if you do" are one choice; the copy, its haste and its exile at the end step are one ability
    { const vi = sents.findIndex(x => /^you may exile that card\.?$/.test(String(x).trim())); if (vi >= 0 && /^if you do, return each other card exiled with ~ to its owner's graveyard\.?$/.test(String(sents[vi + 1] || '').trim())) sents.splice(vi, 2, 'vat imprint'); }
    { const vc = sents.findIndex(x => /^create a token that's a copy of a card exiled with ~\.?$/.test(String(x).trim())); if (vc >= 0 && /^it gains haste\.?$/.test(String(sents[vc + 1] || '').trim()) && /^exile it at the beginning of the next end step\.?$/.test(String(sents[vc + 2] || '').trim())) sents.splice(vc, 3, 'vat copy'); }
    // Scholar of New Horizons: the search, the choice of where the card goes, and the shuffle are one act
    { const si0 = sents.findIndex(x => /^search your library for an? ([a-z]+) card and reveal it\.?$/.test(String(x).trim())); const sm = si0 >= 0 && /^search your library for an? ([a-z]+) card and reveal it\.?$/.exec(String(sents[si0]).trim());
      if (sm && /^if an opponent controls more lands than you, you may put that card onto the battlefield tapped\.?$/.test(String(sents[si0 + 1] || '').trim()) && /^if you don't put the card onto the battlefield, put it into your hand\.?$/.test(String(sents[si0 + 2] || '').trim()) && /^then shuffle\.?$/.test(String(sents[si0 + 3] || '').trim())) sents.splice(si0, 4, `search may bf ${sm[1]}`); }
    // Druid of Purification: the choices and the destruction are one act (CR 101.4)
    { const di = sents.findIndex(x => /^starting with you, each player may choose an artifact or enchantment you don't control\.?$/.test(String(x).trim())); if (di >= 0 && /^destroy each permanent chosen this way\.?$/.test(String(sents[di + 1] || '').trim())) sents.splice(di, 2, 'druid choose destroy'); }
    // Gonti, Lord of Luxury: one look-and-exile from another player's library (its ", then" isn't two separate acts)
    for (let si = 0; si < sents.length; si++) sents[si] = String(sents[si]).trim().replace(/^look at the top (\w+) cards of (target opponent's|target player's|that player's|defending player's) library, exile one of them face down, then put the rest on the bottom of that library in a random order(\.?)$/, 'look exile one face down from the top $1 cards of $2 library$3');
    // Brainstealer Dragon: mana colors are paid by hand at this table, so "spend mana as though it were mana of any color" needs nothing (CR 609.4b)
    for (let si = sents.length - 1; si > 0; si--) if (/^if you cast a spell this way, you may spend mana as though it were mana of any (?:color|type) to cast it\.?$/.test(String(sents[si]).trim()) && /remains? exiled\.?$/.test(String(sents[si - 1]).trim())) sents.splice(si, 1);
    for (let si = 0; si < sents.length; si++) sents[si] = String(sents[si]).trim().replace(/^at the beginning of the next end step, if any of those cards remain exiled, put them into your graveyard, then create (a [^,]+? token(?: with "[^"]+")?) for each card put into your graveyard this way\.?$/, (q, t) => `exiledstill graveyard tokens ${t} each`);
    // the sentences after "when you do, X" belong to that reflexive trigger
    { const wi = sents.findIndex(x => /^when you do, /.test(String(x).trim())); if (wi >= 0 && wi < sents.length - 1) sents.splice(wi, sents.length - wi, sents.slice(wi).map(x => String(x).trim().replace(/\.$/, '')).join('. ')); }
    for (let si = 0; si + 1 < sents.length; si++) { if (String(sents[si]).trim().replace(/\.$/, '') === 'copy it' && /^(?:you may )?cast the copy without paying its mana cost\.?$/.test(String(sents[si + 1]).trim())) sents.splice(si, 2, 'copy it and ' + String(sents[si + 1]).trim().replace(/\.$/, '')); }
    // Sword of Hearth and Home: "exile up to one target creature you own, then search your library for a basic land card. put both cards onto the battlefield under your control, then shuffle"
    for (let si = 0; si + 1 < sents.length; si++) { const hm = /^exile (@t\d+|up to one target creature you own), then search your library for a basic land card\.?$/.exec(String(sents[si]).trim()); if (hm && /^put both cards onto the battlefield under your control, then shuffle\.?$/.test(String(sents[si + 1]).trim())) sents.splice(si, 2, `exile ${hm[1]}, then return it to the battlefield under your control`, 'search your library for a basic land card, put it onto the battlefield, then shuffle'); }
    for (let si = 0; si < sents.length; si++) { const pm = /^(reveal the top \w+ cards of your library) and separate them into two piles\.?$/.exec(String(sents[si]).trim()); if (pm) sents.splice(si, 1, pm[1], 'separate those cards into two piles'); }   // Steam Augury
    // airbend (Avatar): "airbend X" is "exile X", and while each one is exiled its owner may cast it for {2} rather than its mana cost
    const airSents = new Set(); let airFrom = null;
    const airMark = () => { if (airFrom == null) return; eff.ops.slice(airFrom).forEach(o => { if (o.op === 'exile' && !(o.to && o.to.self)) o.airbend = true; }); airFrom = null; };
    for (let si = 0; si < sents.length; si++) {
      const st = String(sents[si]).trim().replace(/\.$/, '');
      if (/^choose up to one target creature, then airbend all other creatures$/.test(st)) { sents[si] = '@airbend all but up to one target creature'; continue; }
      const am = /^airbend (.+)$/.exec(st); if (am) { sents[si] = 'exile ' + am[1]; airSents.add(sents[si]); }
      // Faith & Grief: "artifact and/or enchantment cards" is the same choice as "artifact or enchantment cards"
      else if (/\b[a-z]+ and\/or [a-z]+ cards? from\b/.test(st)) sents[si] = String(sents[si]).replace(/\b([a-z]+) and\/or ([a-z]+) (cards?) from\b/, '$1 or $2 $3 from');
    }
    { const ci = sents.findIndex(x => /^you may put a commander you own from the command zone onto the battlefield\.?$/.test(String(x).trim())); if (ci >= 0 && /^it gains haste\.?$/.test(String(sents[ci + 1] || '').trim()) && /^return it to the command zone at the beginning of the next end step\.?$/.test(String(sents[ci + 2] || '').trim())) sents.splice(ci, 3, '@courser'); }
    for (let si = 0; si + 1 < sents.length; si++) { if (/^for each creature exiled this way, its controller searches their library for a basic land card\.?$/.test(String(sents[si]).trim()) && /^those players put those cards onto the battlefield tapped, then shuffle\.?$/.test(String(sents[si + 1]).trim())) sents.splice(si, 2, '@winds lands'); }
    for (let raw of sents) {
      airMark(); if (airSents.has(raw)) airFrom = eff.ops.length;
      // Shatterskull Smashing: the total to divide doubles when X is big enough (it's announced with the targets, CR 601.2d)
      { const tw = /^if x is (\d+) or more, (?:~|it) deals twice x damage divided as you choose among them instead\.?$/.exec(raw.trim()); const lo = eff.ops[eff.ops.length - 1];
        if (tw && lo && lo.op === 'damage' && lo.divided && lo.amt && lo.amt.x) { lo.amt = Object.assign({}, lo.amt, { twiceAt: +tw[1] }); continue; } }
      if (raw === '@airbend all but up to one target creature') { eff.targets.push({ kinds: ['creature'], ctrl: null, adj: [], count: 1, upTo: true }); eff.ops.push({ op: 'airbend', allBut: { t: eff.targets.length - 1 } }); continue; }
      // Avatar's Wrath: "until your next turn, your opponents can't cast spells from anywhere other than their hands" (CR 101.2)
      if (/^until your next turn, your opponents can't cast spells from anywhere other than their hands\.?$/.test(raw.trim())) { eff.ops.push({ op: 'oppHandOnly' }); continue; }
      // Angel's Grace (CR 104.3)
      { const lg = /^you can't lose the game this turn( and your opponents can't win the game this turn)?\.?$/.exec(raw.trim()); if (lg) { eff.ops.push({ op: 'cantLoseTurn', oppCantWin: !!lg[1] }); continue; } }
      let s = raw.trim().replace(/^(?:he|she) deals /, '~ deals ').replace(/^shuffle your library, then exile the top card$/, 'shuffle your library, then exile the top card of your library').replace(/^until end of turn, you don't lose this mana as steps and phases end$/, 'keep mana this turn').replace(/^until end of turn, each noncreature artifact you control becomes an artifact creature with base power and toughness (\d+)\/(\d+)$/, 'each noncreature artifact you control becomes a $1/$2 artifact creature until end of turn').replace(/^until end of turn, creatures you control have base power and toughness (x|\d+)\/(x|\d+)(?: and gain all creature types)?$/, 'until end of turn, creatures you control have base pt $1/$2').replace(/\bchoose a new target for (the|that) copy\b/g, 'choose new targets for $1 copy').replace(/^change the target of (target (?:instant or sorcery )?spell(?: or ability)?) with a single target\.?$/, 'choose new targets for $1').replace(/^for each opponent, create (.+?) tokens? that's tapped and attacking that player(?: or a planeswalker they control)?$/, 'create $1 token tapped and attacking each opponent');
      if (!s) continue;
      // "if this spell would be put into your graveyard, exile it instead" (CR 614.1a): it never reaches the graveyard from the stack
      if (/^if ~ would be put into (?:your|a|its owner's) graveyard, exile it instead$/.test(s)) { eff.exileSelf = true; continue; }
      // the top card of a library: look at or reveal it, then put it somewhere, maybe only if it's a given kind (CR 401.5)
      {
        // Curse of Verbosity: the attacking opponent gets the same as the Curse's controller
        if (/^each opponent attacking (?:that player|enchanted player) does the same$/.test(s) && eff.ops.length && eff.ops.every(o => ['draw', 'tokens', 'gainLife'].includes(o.op))) { eff.ops = eff.ops.concat(eff.ops.map(o => Object.assign(JSON.parse(JSON.stringify(o)), { who: { attacker: true } }))); continue; }
        // High Tide: extra mana when lands are tapped; players add mana by hand, so nothing is left to do
        if (/^until end of turn, whenever (?:a player|you) taps? an? (?:island|swamp|mountain|forest|plains|land) for mana, (?:that player|you) adds? an (?:additional|extra) \{[wubrgc]\}$/.test(s)) { eff.manaOnly = true; continue; }
        // Dark Confidant, Twilight Prophet: "reveal the top card of your library and put that card into your hand"
        let tcm2;
        if ((tcm2 = /^(?:you )?(look at|reveal) the top card of your library and put (?:that card|it) into your hand$/.exec(s))) { const op = { op: 'topCard', who: { you: true }, look: tcm2[1] === 'look at', steps: [{ dest: 'hand' }] }; ctx._tc = op; ctx._top = null; ctx.last = 'topCard'; eff.ops.push(op); continue; }
        // "you lose life equal to its mana value", "each opponent loses X life and you gain X life, where X is that card's mana value"
        // Promise of Loyalty: each player keeps one creature with a vow counter, and it can't attack the caster while the counter stays
        // The Eternal Wanderer: you choose a creature for each player; each player sacrifices the rest of their creatures
        // Genesis Hydra: "then shuffle the rest into your library" after a look at the top cards
        if (/^(?:then )?shuffle the rest into your library$/.test(s)) { const lo = eff.ops[eff.ops.length - 1]; if (lo && lo.op === 'dig' && !lo.rest) { lo.rest = 'shuffle'; continue; } }
        // Aetherspouts: each attacking creature's owner picks top or bottom of their own library
        if (/^for each attacking creature, its owner puts it on their choice of the top or bottom of their library$/.test(s)) { eff.ops.push({ op: 'tuck', to: { group: { each: 'creature', adj: ['attacking'] } }, ownerPick: true }); continue; }
        if (/^for each player, choose a creature that player controls$/.test(s)) { eff.ops.push({ op: 'keepChosenEach', kind: 'creature' }); continue; }
        if (/^each player sacrifices all creatures they control not chosen this way$/.test(s) && eff.ops.some(o => o.op === 'keepChosenEach')) continue;
        if (/^each player puts a vow counter on a creature they control and sacrifices the rest$/.test(s)) { eff.ops.push({ op: 'keepEachType', who: { group: { each: 'player' } }, types: ['creature'], only: true, counter: 'vow', vow: true }); continue; }
        if (/^each of those creatures can't attack you or planeswalkers you control for as long as it has a vow counter on it$/.test(s) && eff.ops.some(o => o.op === 'keepEachType' && o.vow)) continue;
        { const ket = /^(each player|each opponent) chooses a permanent they control of each permanent type and sacrifices the rest$/.exec(s); if (ket) { eff.ops.push({ op: 'keepEachType', who: { group: { each: ket[1] === 'each player' ? 'player' : 'opponent' } } }); continue; } }
        if (ctx._tc && (tcm2 = /^you lose life equal to (?:its|that card's) mana value$/.exec(s))) { eff.ops.push({ op: 'loseLife', who: { you: true }, amt: { topMv: true } }); continue; }
        if (ctx._tc && /^each opponent loses life equal to (?:its|that card's) mana value$/.test(s)) { eff.ops.push({ op: 'loseLife', who: { group: { each: 'opponent' } }, amt: { topMv: true } }); continue; }   // Yuriko, the Tiger's Shadow
        if (ctx._tc && /^each opponent loses x life and you gain x life, where x is (?:its|that card's) mana value$/.test(s)) { eff.ops.push({ op: 'loseLife', who: { group: { each: 'opponent' } }, amt: { topMv: true } }, { op: 'gainLife', who: { you: true }, amt: { topMv: true } }); continue; }
        const tcs = /^(?:you )?(?:look at|reveal) the top card of target (?:player|opponent)'s library$/.test(s) ? extractTargets(s, eff.targets) : s;
        const tcm = /^(?:you )?(look at|reveal) the top card of (your|@t\d+'s|each player's|each opponent's) library$/.exec(tcs);
        if (tcm) {
          const wsrc = tcm[2].replace(/'s$/, '');
          const who = wsrc === 'your' ? { you: true } : /^each /.test(wsrc) ? { group: { each: wsrc.slice(5) } } : readRef(wsrc, ctx);
          if (who) { const op = { op: 'topCard', who, look: tcm[1] === 'look at', steps: [] }; ctx._tc = op; ctx._top = null; ctx.last = 'topCard'; eff.ops.push(op); continue; }
        }
        // "each opponent reveals the top card of their library" earlier made a plain reveal; a follow-up step turns it into a top-card op
        if (!ctx._tc && ctx._top && ctx._top.op === 'revealTop' && !ctx._top.ifLand && !/^if it's a land card, (?:that player|you|they) puts? it into (?:their|your) hand$/.test(s) && /^(?:if (?:it's|it is|that card is) |otherwise, |(?:you may |that player |they )?put (?:that card|it) )/.test(s)) { Object.assign(ctx._top, { op: 'topCard', look: false, steps: [] }); ctx._tc = ctx._top; }
        if (ctx._tc) {
          const DEST = (d) => /^into (?:your|their|its owner's|that player's) hand$/.test(d) ? { dest: 'hand' } : /^into (?:your|their|its owner's|that player's) graveyard$/.test(d) ? { dest: 'graveyard' } : /^onto the battlefield( tapped)?(?: under your control)?$/.test(d) ? { dest: 'battlefield', tapped: /tapped/.test(d) } : /^on the bottom of (?:your|their|its owner's|that player's) library$/.test(d) ? { dest: 'bottom' } : /^into exile|^exile it$/.test(d) ? { dest: 'exile' } : null;
          const KIND = (k) => { k = k.replace(/ cards?$/, '').trim(); return k === 'permanent' ? 'artifact, creature, enchantment, land, planeswalker, battle' : k === 'nonland permanent' ? 'artifact, creature, enchantment, planeswalker, battle' : /^(?:(?:basic |nonland |noncreature |nonbasic )?(?:land|creature|artifact|enchantment|instant|sorcery|planeswalker|legendary|nonland|noncreature)(?:,? (?:or )?)?)+$/.test(k) ? k : null; };
          let tm;
          // "you may put that card into your graveyard", "put it on the bottom of your library"
          if ((tm = /^(you may |that player may |they may )?(?:reveal (?:it|that card) and )?put (?:that card|it) (.+)$/.exec(s)) && DEST(tm[2])) { ctx._tc.steps.push(Object.assign({ may: !!tm[1] }, DEST(tm[2]))); continue; }
          // "if it's a land card, you may put it onto the battlefield"
          if ((tm = /^if (?:it's|it is|that card is) an? (.+?) card, (you may |that player may |they may )?(?:reveal it and )?(?:you )?put (?:that card|it) (.+)$/.exec(s)) && KIND(tm[1]) && DEST(tm[3])) { ctx._tc.steps.push(Object.assign({ cond: KIND(tm[1]), may: !!tm[2] }, DEST(tm[3]))); continue; }
          // "otherwise, put it into your graveyard"
          if ((tm = /^(?:otherwise|if you don't|if (?:you|they) don't|if you don't put (?:the|that) card onto the battlefield), (you may )?put (?:that card|it) (.+)$/.exec(s)) && DEST(tm[2]) && ctx._tc.steps.length) { ctx._tc.steps.push(Object.assign({ otherwise: true, may: !!tm[1] }, DEST(tm[2]))); continue; }
          if (/^(?:otherwise, )?(?:you may )?leave (?:that card|it) on top of (?:your|their) library$/.test(s)) continue;
          // Thrasios: "otherwise, draw a card" after revealing your own top card
          if (/^otherwise, draw a card$/.test(s) && ctx._tc.steps.length && ctx._tc.who && ctx._tc.who.you && !ctx._tc.look) { ctx._tc.steps.push({ otherwise: true, may: false, dest: 'draw' }); continue; }
        }
      }
      if (/^(?:it|~) can't be countered$/.test(s) || /^this spell can't be countered$/.test(s)) { eff.uncounterable = true; continue; }
      // Ruthless Technomancer: "x can't be 0" (the X chosen for the cost is at least 1)
      if (/^x can't be 0$/.test(s)) { eff.xMin = 1; continue; }
      if (/^it's still an? (?:land|artifact|enchantment)$|^if you search your library this way, shuffle$/.test(s)) continue;
      if (/^add (?:\{[^}]+\})+ instead if there are seven or more cards in your graveyard$/.test(s)) continue;
      // Plaguecrafter: "each player who can't discards a card"
      // Magma Spray, Anger of the Gods: "if that creature / a creature dealt damage this way would die this turn, exile it instead" (CR 614.1a). The flag goes first, so it's there before the damage can kill.
      { const dm = /^if (it|that creature|that permanent|@t\d+|a creature dealt damage this way|each creature dealt damage this way) would die this turn, exile it instead$/.exec(s);
        if (dm) {
          let r = null;
          if (/dealt damage this way/.test(dm[1])) { const d = [...eff.ops].reverse().find(o => o.op === 'damage' && o.to); r = d ? d.to : null; }
          else r = readRef(dm[1], ctx);
          if (r) { eff.ops.unshift({ op: 'flagEOT', to: r, flag: 'exileDies' }); continue; }
        } }
      if (/^if (?:it|that creature) would leave the battlefield, exile it instead of putting it anywhere else$/.test(s)) { const r = readRef('it', ctx); if (r) { eff.ops.push({ op: 'exileOnLeave', to: r }); continue; } }
      // "... get +1/+1 until end of turn. Untap them." (Valley Floodcaller)
      if (/^untap them$/.test(s) && eff.ops.length && eff.ops[eff.ops.length - 1].to && eff.ops[eff.ops.length - 1].to.group) { eff.ops.push({ op: 'untap', to: eff.ops[eff.ops.length - 1].to }); continue; }
      // Ram Through: with trample, damage past lethal goes to the creature's controller (CR 702.19)
      // Emeria Shepherd: "if that land is a plains, you may return that nonland permanent card to the battlefield instead"
      { const im = /^if that land is an? (plains|island|swamp|mountain|forest), you may return that (?:nonland permanent |creature |permanent )?card to the battlefield instead$/.exec(s); const lo = eff.ops[eff.ops.length - 1]; if (im && lo && lo.op === 'toHand') { lo.insteadBf = { evSub: im[1] }; continue; } }
      if (/^if the creature you control has trample, excess damage is dealt to that creature's controller instead$/.test(s) && eff.ops.length && eff.ops[eff.ops.length - 1].op === 'damage') { eff.ops[eff.ops.length - 1].trampleExcess = true; continue; }
      if (/^each (?:player|opponent) who can't discards a card$/.test(s) && eff.ops.length && eff.ops[eff.ops.length - 1].op === 'sacrifice') { eff.ops[eff.ops.length - 1].orDiscard = 1; continue; }   // Cabal Ritual: mana is tapped by hand
      // "choose target creature card in your graveyard": the target was chosen on cast (CR 601.2c)
      if (/^choose (?:one |two |three )?target [a-z ]+ cards? in (?:your|a) graveyard$/.test(s)) { extractTargets(s, eff.targets); ctx.last = 'T' + (eff.targets.length - 1); continue; }
      // Force of Negation, Dissipate: "if that spell is countered this way, exile it instead of putting it into its owner's graveyard"
      if (/^the flashback cost is equal to its mana cost$/.test(s) && eff.ops.some(o => o.op === 'grantFlashback' || o.op === 'grantFlashbackAll')) continue;
      // Tezzeret, Cruel Captain's emblem: "if it's not a creature, it becomes a 0/0 Robot artifact creature" (no duration: it lasts, CR 611.2a)
      { const ab = /^if it's not a creature, it becomes an? (\d+)\/(\d+) ([a-z]+) artifact creature$/.exec(s); if (ab) { const to = readRef('it', ctx); if (to) { eff.ops.push({ op: 'animatePerm', to, p: +ab[1], t: +ab[2], subs: [ab[3]], ifNotCreature: true }); continue; } } }
      // Vraska, Betrayal's Sting: the creature becomes a Treasure and nothing else (CR 205.1a, 613.1d)
      if (/^target creature becomes a treasure artifact with "\{t\}, sacrifice ~: add one mana of any color" and loses all other card types and abilities$/.test(s)) { extractTargets('target creature', eff.targets); eff.ops.push({ op: 'becomeTreasure', to: { t: eff.targets.length - 1 } }); continue; }
      { const pz = /^if target (player|opponent) has fewer than (nine|ten|\d+) poison counters, they get a number of poison counters equal to the difference$/.exec(s); if (pz) { extractTargets('target ' + pz[1], eff.targets); eff.ops.push({ op: 'poison', who: { t: eff.targets.length - 1 }, toN: num(pz[2]) }); continue; } }
      // Wheel of Misfortune: the whole card is one secret-number choice
      if (/^each player secretly chooses a number of 0 or greater, then all players reveal those numbers simultaneously and determine the highest and lowest numbers revealed this way$/.test(s)) { eff.ops.push({ op: 'secretNumbers', kind: 'misfortune' }); continue; }
      if (eff.ops.some(o => o.op === 'secretNumbers') && (/^~ deals damage equal to its highest number to each player who chose that number$/.test(s) || /^each player who didn't choose the lowest number discards their hand, then draws seven cards$/.test(s))) continue;
      // Mount Doom: choose up to two creatures, then destroy every other creature
      { const cd = /^choose up to (one|two|three) creatures?, then destroy the rest$/.exec(s); if (cd) { eff.ops.push({ op: 'chooseDestroyRest', kind: 'creature', n: num(cd[1]) }); continue; } }
      // Kambal, Profiteering Mayor: a tapped token copy of each token in the batch that triggered it
      if (/^for each of them, create a tapped token that's a copy of it$/.test(s)) { eff.ops.push({ op: 'copyToken', to: { evBatch: true }, amt: { n: 1 }, tapped: true }); ctx.last = 'created'; continue; }
      // Twinflame: "for each of them, create a token that's a copy of that creature" (one copy per target)
      { const tf = /^for each of (?:them|those creatures), create a token that's a copy of (?:that creature|it)(, except it has haste)?$/.exec(s); if (tf) { const to = readRef('them', ctx); if (to) { eff.ops.push(Object.assign({ op: 'copyToken', to, amt: { n: 1 } }, tf[1] ? { haste: true } : {})); ctx.last = 'created'; continue; } } }
      // Ugin, the Ineffable: you may look at a card you exiled face down (CR 406.3), so "and look at it" needs nothing more
      s = s.replace(/^(exile the top card of your library face down) and look at it$/, '$1');
      // Rev, Tithe Extractor: "create a treasure token, then look at the top card of that player's library and exile it face down" (you may look at a card you exiled face down, CR 406.3)
      s = s.replace(/^(create a treasure token), then look at the top card of (that player's|defending player's) library and exile it face down$/, '$1, then exile the top card of $2 library face down');
      // Ugin, the Ineffable: a delayed trigger watching the token (CR 603.7)
      if (/^when that token leaves the battlefield, put the exiled card into your hand$/.test(s) && eff.ops.some(o => o.op === 'exileTop') && eff.ops.some(o => o.op === 'tokens')) { eff.ops.push({ op: 'delayed', when: 'ltb', watch: { created: true }, ops: [{ op: 'bounce', to: { exiled: true } }] }); continue; }
      // Coveted Jewel: "that player draws three cards and gains control of ~. it untaps."
      { const gj = new RegExp(`^that player draws (${NUM}) cards? and gains control of ~$`).exec(s); if (gj && ctx.thatPlayer === 'caster') { eff.ops.push({ op: 'draw', who: { caster: true }, amt: amount(gj[1], ctx) }, { op: 'giveControl', to: 'caster' }); ctx.last = 'self'; continue; } }
      // Alexios: "that player gains control of ~, untaps it, and puts a +1/+1 counter on it" (the upkeep's active player)
      if (/^that player gains control of ~, untaps it, and puts a \+1\/\+1 counter on it$/.test(s) && ctx.thatPlayer === 'caster') { eff.ops.push({ op: 'giveControl', to: 'active', untap: true, counter: '+1/+1' }); ctx.last = 'self'; continue; }
      if (/^it gains haste until end of turn$/.test(s) && eff.ops.length && eff.ops[eff.ops.length - 1].op === 'giveControl' && eff.ops[eff.ops.length - 1].to === 'active') { eff.ops[eff.ops.length - 1].haste = true; continue; }
      // Hit the Mother Lode: treasures for the difference between 10 and the discovered card's mana value
      { const hm = /^if the discovered card's mana value is less than (\d+), create a number of (tapped )?treasure tokens equal to the difference$/.exec(s); if (hm && eff.ops.some(o => o.op === 'cascade' && o.discover)) { eff.ops.push({ op: 'tokens', amt: { discoverDiff: +hm[1] }, tapped: !!hm[2], named: 'Treasure' }); continue; } }
      if (/^(?:it|~) untaps$/.test(s) && eff.ops.length && eff.ops[eff.ops.length - 1].op === 'giveControl') { eff.ops[eff.ops.length - 1].untap = true; continue; }
      // Heat Shimmer, Twinflame: "that token gains haste" / "those tokens gain haste" (no duration: it lasts, CR 611.2a)
      if (/^(?:that token|those tokens|the tokens?) gains? haste$/.test(s) && eff.ops.length && eff.ops[eff.ops.length - 1].op === 'copyToken') { eff.ops[eff.ops.length - 1].haste = true; ctx.last = 'created'; continue; }
      // Memory Lapse, Remand-style: "if that spell is countered this way, put it on top of its owner's library instead of into that player's graveyard"
      if (/^if that spell is countered this way, put it on top of its owner's library instead of into (?:that player's|its owner's) graveyard$/.test(s) && eff.ops.some(o => o.op === 'counter')) { eff.ops.forEach(o => { if (o.op === 'counter') o.libTop = true; }); continue; }
      // Aven Interrupter: "exile target spell. it becomes plotted." (CR 702.170)
      if (/^it becomes plotted$/.test(s) && eff.ops.some(o => o.op === 'exile')) { eff.ops.forEach(o => { if (o.op === 'exile') o.plot = true; }); continue; }
      if (/^(?:if that spell is countered this way, )?exile it instead of putting it into its owner's graveyard$/.test(s) && eff.ops.some(o => o.op === 'counter')) { eff.ops.forEach(o => { if (o.op === 'counter') o.exile = true; }); continue; }
      if (/^search your library and\/or graveyard for /.test(s)) { s = s.replace(/^search your library and\/or graveyard for (.+?) and put it onto the battlefield$/, 'search your library for $1, put it onto the battlefield'); ctx._grave = true; }
      if (/^(?:it|they|(?:a|the) creature destroyed this way|creatures destroyed this way) can't be regenerated$/.test(s)) { eff.ops.forEach(o => { if (o.op === 'destroy') o.noRegen = true; }); continue; }
      // "if ~ was kicked, X" / "if <condition>, X instead" (replaces the sentence before)
      s = s.replace(/^(if the gift was promised, .+?) also (gains?|gets?) /, '$1 $2 ');
      const mk = /^if (?:(?:~|this spell|it) was (?:kicked|bargained)|the gift was promised), (.+)$/.exec(s);
      if (mk) {
        // Into the Flood Maw: "if the gift was promised, instead return ..." reads the same as "... instead"
        const r = condOps({ kicked: true }, /^instead /.test(mk[1]) ? mk[1].slice(8) + ' instead' : mk[1], eff, ctx);
        if (r) continue;
        eff.unparsed.push(raw); continue;
      }
      s = s.replace(/^put the rest on the bottom in a random order$/, 'put the rest on the bottom of your library in a random order');
      s = s.replace(/^then /, '').replace(/^you (return (?:a|an|up to one) [a-z ]+? cards? from your graveyard to your hand)$/, '$1');
      // Curse of the Swine, Pongify-style: "for each creature exiled this way, its controller creates ..." is one token per target, made by that target's controller
      if (/^for each (?:creature|permanent|nonland permanent|artifact) (?:exiled|destroyed) this way, its controller creates /.test(s) && eff.ops.some(o => (o.op === 'exile' || o.op === 'destroy') && o.to && o.to.t != null)) s = s.replace(/^for each [a-z ]+? (?:exiled|destroyed) this way, /, '');
      // "until end of turn, X" reads the same as "X until end of turn"
      if (/^until end of turn, /.test(s) && !/until end of turn(?:, where x is .+)?$/.test(s.slice(19))) { s = s.slice(19); const w = /, where x is .+$/.exec(s); s = w ? s.slice(0, w.index) + ' until end of turn' + w[0] : s + ' until end of turn'; }
      // "gain trample and get +2/+2" reads the same as "get +2/+2 and gain trample"
      s = s.replace(/^(.+?) (gains?) ([a-z ,]+?) and (gets?) ([+-](?:\d+|x)\/[+-](?:\d+|x)) until end of turn/, '$1 $4 $5 and $2 $3 until end of turn');
      eff._sents = (eff._sents || 0) + 1; const si = eff._sents;
      if (/^if you control a commander, you may cast (?:~|this spell) without paying its mana cost$/.test(s)) continue;
      if (/^if you do, you may cast the copy without paying its mana cost$/.test(s) && eff.ops.some(o => o.op === 'castImprintCopy')) continue;   // Isochron Scepter: the cast is part of castImprintCopy
      let optional = false;
      // "if you do, X" / "if you don't, X" after a "you may ..." sentence
      let m0;
      // Phelia, Exuberant Shepherd: the returned card came back under your control (it's yours)
      { const lo = eff.ops[eff.ops.length - 1], ro = lo && lo.op === 'delayed' && (lo.ops || []).find(o => o.op === 'reanimate'); if (ro && /^if it entered under your control, put a \+1\/\+1 counter on ~$/.test(s)) { lo.ops.push({ op: 'if', cond: { refUnderYou: ro.to }, ops: [{ op: 'counters', to: { self: true }, kind: '+1/+1', amt: { n: 1 } }] }); continue; } }
      // Planar Genesis: "if you don't, put a card from among them into your hand"
      { const lo = eff.ops[eff.ops.length - 1]; if (lo && lo.op === 'dig' && lo.take && lo.take.upTo && !lo.take.orElse && /^if you don't, put a card from among them into your hand$/.test(s)) { lo.take.orElse = { n: 1, dest: 'hand' }; continue; } }
      // Gift of Immortality: the Aura comes back at the next end step, attached to the creature it brought back
      { const lo = eff.ops[eff.ops.length - 1];
        if (/^return ~ to the battlefield attached to that creature at the beginning of the next end step$/.test(s) && lo && lo.op === 'reanimate' && lo.to && lo.to.ev) { eff.ops.push({ op: 'foundEv' }, { op: 'delayed', when: 'nextEnd', ops: [{ op: 'reanimate', to: { self: true }, fromGrave: true, owner: true, tapped: false, attachTo: { found: true } }] }); continue; } }
      // Winds of Abandon (and its overload, CR 702.96): exile, then each controller searches for a basic land per creature exiled
      if (raw === '@winds lands') { const lo = eff.ops[eff.ops.length - 1]; if (lo && lo.op === 'exile' && lo.to && !lo.optional) { eff.ops[eff.ops.length - 1] = { op: 'exileThenLands', to: lo.to }; continue; } eff.unparsed.push('for each creature exiled this way, its controller searches their library for a basic land card'); continue; }
      // Taunt from the Rampart: "goad all creatures your opponents control. until your next turn, those creatures can't block" (both end at your next turn, CR 701.15a)
      { const lo = eff.ops[eff.ops.length - 1]; if (lo && lo.op === 'goad' && lo.each && lo.each.opp && /^until your next turn, those creatures can't block$/.test(s)) { lo.cantBlock = true; continue; } }
      // Tablet of Discovery: "mill a card. you may play that card this turn" (from the graveyard, this turn only, CR 611.2)
      { const lo = eff.ops[eff.ops.length - 1]; if (lo && lo.op === 'mill' && lo.who && lo.who.you && lo.amt && lo.amt.n === 1 && /^you may play that card this turn$/.test(s)) { eff.ops.push({ op: 'playMilled' }); continue; } }
      // Containment Construct: "you may exile that card from your graveyard. if you do, you may play that card this turn" (CR 611.2)
      { const lo = eff.ops[eff.ops.length - 1], pm = /^if you do, you may (play|cast) (?:that card|it) this turn$/.exec(s);
        if (pm && lo && lo.op === 'exile' && lo.optional && lo.to && lo.to.ev) { eff.ops.pop(); const ask = eff._lastText; delete lo.optional; delete lo.og; delete lo._sent; lo.track = true; eff.ops.push({ op: 'ifDo', ops: [lo], then: [Object.assign({ op: 'playExiled' }, pm[1] === 'cast' ? { castOnly: true } : {})], optional: true, ask }); continue; } }
      // Nalfeshnee: "if it's a permanent spell, the copy gains haste and \"at the beginning of the end step, sacrifice this permanent.\""
      { const cs = eff.ops.find(o => o.op === 'copySpell'); if (cs && /^if it's a permanent spell, the copy gains haste and "at the beginning of the end step, sacrifice ~\.?"$/.test(s)) { cs.permHasteSac = true; continue; } }
      // Teferi's Time Twist: "if it enters as a creature, it enters with an additional +1/+1 counter on it" (the delayed return just before)
      { const lo = eff.ops[eff.ops.length - 1]; const ro = lo && lo.op === 'delayed' && lo.ops && lo.ops.length === 1 && lo.ops[0].op === 'reanimate' ? lo.ops[0] : null;
        if (ro && !ro.enterCounter && /^if it enters as a creature, it enters with an additional \+1\/\+1 counter on it$/.test(s)) { ro.enterCounter = { kind: '+1/+1', n: 1, ifCreature: true }; continue; } }
      // Ancient Brass Dragon: after the d20, creature cards from any graveyards whose mana values add up to the result or less (targets chosen once the roll is known, CR 603.12)
      if (ctx.rolled && /^when you do, put any number of target creature cards with total mana value x or less from graveyards onto the battlefield under your control, where x is the result$/.test(s)) { eff.ops.push({ op: 'reanimateMvTotal', kind: 'creature', amt: { roll: true } }); continue; }
      // Ancient Bronze Dragon: "when you do, put x +1/+1 counters on each of up to two target creatures, where x is the result" (targets chosen once the roll is known, CR 603.12)
      if (ctx.rolled && /^when you do, put x \+1\/\+1 counters on each of up to (one|two|three) target creatures, where x is the result$/.test(s)) {
        const rn = num(/up to (\w+) target/.exec(s)[1]);
        eff.ops.push({ op: 'ifDo', ops: [], mandatory: true, reflex: { targets: [{ kinds: ['creature'], ctrl: null, adj: [], upTo: true, count: rn, each: true }], ops: [{ op: 'counters', to: { t: 0 }, kind: '+1/+1', amt: { roll: true } }], unparsed: [], status: 'auto', text: 'put x +1/+1 counters on each of up to ' + rn + ' target creatures' } });
        continue;
      }
      // "you may discard a card. when you do, X": a reflexive trigger (CR 603.12); its targets are chosen when it triggers
      if ((m0 = /^when you do, (.+)$/.exec(s)) && eff.ops.length) {
        const prev = [];
        while (eff.ops.length && eff.ops[eff.ops.length - 1].optional && eff.ops[eff.ops.length - 1]._sent === si - 1) prev.unshift(eff.ops.pop());
        // Riveteers Overlook: "sacrifice it. When you do, ..." follows a cost that isn't optional
        let must = false;
        if (!prev.length && /^(?:sacSelf|sacrifice|discard)$/.test(eff.ops[eff.ops.length - 1].op) && !eff.ops[eff.ops.length - 1].optional) { prev.push(eff.ops.pop()); must = true; }
        // Earthbender Ascension: "put a quest counter on ~. When you do, if it has four or more quest counters on it, ..." (an intervening "if" on a reflexive trigger, CR 603.4)
        const rif = /^if (?:it|~) has (\w+) or more ([a-z+\-/0-9]+) counters on it, (.+)$/.exec(m0[1]);
        if (!prev.length && rif && num(rif[1]) != null && eff.ops[eff.ops.length - 1].op === 'counters' && (eff.ops[eff.ops.length - 1].to || {}).self && !eff.ops[eff.ops.length - 1].optional) { prev.push(eff.ops.pop()); must = true; }
        const reflexIf = rif && prev.length ? { selfCounterMin: { kind: rif[2], n: num(rif[1]) } } : null;
        const sub = prev.length ? parseEffect(reflexIf ? rif[3] : m0[1], null, { thatPlayer: ctx.thatPlayer, evAmt: ctx.evAmt }) : null;
        if (sub && sub.status === 'auto' && (sub.ops || []).length) {
          prev.forEach(o => { delete o.optional; delete o._sent; });
          if (reflexIf) sub.ops = [{ op: 'if', cond: reflexIf, ops: sub.ops }];
          eff.ops.push(must ? { op: 'ifDo', ops: prev, reflex: Object.assign(sub, { text: m0[1] }), mandatory: true, reflexIf: reflexIf || undefined } : { op: 'ifDo', ops: prev, reflex: Object.assign(sub, { text: m0[1] }), optional: true, ask: eff._lastText });
          continue;
        }
        eff.ops = eff.ops.concat(prev);
        eff.unparsed.push(raw); continue;
      }
      // "you may X. if you do, Y. otherwise, Z": Z happens when you don't (CR 608.2c)
      if ((m0 = /^otherwise, (.+)$/.exec(s)) && eff.ops.length) {
        const lo = eff.ops[eff.ops.length - 1];
        if (lo.op === 'ifDo' && lo.then && !lo.orElse && !lo.reflex) {
          const els = subOps(extractTargets(m0[1], eff.targets), ctx);
          if (els && els.length) { lo.orElse = els; continue; }
        }
      }
      if ((m0 = /^if you (do|don't|can't), (.+)$/.exec(s)) && eff.ops.length && (m0[1] !== "can't" || ((eff.ops[eff.ops.length - 1] || {}).op === 'sacrifice' && !eff.ops[eff.ops.length - 1].optional))) {
        if (m0[1] === "can't") m0[1] = "don't";   // Eldrazi Monument: "sacrifice a creature. if you can't, sacrifice ~"
        const prev = [];
        while (eff.ops.length && eff.ops[eff.ops.length - 1].optional && eff.ops[eff.ops.length - 1]._sent === si - 1) prev.unshift(eff.ops.pop());
        // "sacrifice a creature. if you do, ..." (Victimize): no choice to make, but the sacrifice can fail
        let mandatory = false;
        const lo = eff.ops[eff.ops.length - 1];
        if (!prev.length && m0[1] === 'do' && lo && lo.op === 'sacrifice' && lo.who && lo.who.you && !lo.optional) { prev.push(eff.ops.pop()); mandatory = true; }
        // "pay {2}. if you don't, sacrifice ~": paying is a choice (CR 118.3); "return a land you control ... if you don't, ..." only fails when you can't
        let askT = null;
        if (!prev.length && m0[1] === "don't" && lo && !lo.optional && si > 0) {
          if (lo.op === 'payMana') { prev.push(eff.ops.pop()); askT = 'pay ' + (lo.cost || '{' + lo.n + '}'); }
          else if (lo.op === 'returnOwn' || (lo.op === 'sacrifice' && lo.who && lo.who.you)) { prev.push(eff.ops.pop()); mandatory = true; }
        }
        let thenText = m0[2], xCnt = null;
        // Ruthless Technomancer: "if you do, create a number of treasure tokens equal to that creature's power" (last known information, CR 608.2h)
        { const eqp = /^create a number of (.+?) tokens equal to (?:that creature's|the sacrificed creature's) power$/.exec(thenText); if (eqp && prev.some(o => o.op === 'sacrifice')) { thenText = `create x ${eqp[1]} tokens`; xCnt = { sacrificedPower: true }; } }
        const wx = !xCnt && /, where x is (.+)$/.exec(thenText);
        if (wx) {
          const sacPrev = prev.some(o => o.op === 'sacrifice');
          xCnt = sacPrev && /^(?:that creature's|the sacrificed creature's) power$/.test(wx[1]) ? { sacrificedPower: true } : readCount(wx[1], ctx);
          if (xCnt) thenText = thenText.slice(0, wx.index);
        }
        const t2 = extractTargets(thenText, eff.targets);
        const then = subOps(t2, ctx);
        if (then && xCnt) replaceX(then, xCnt);
        if (prev.length && then && then.length) {
          prev.forEach(o => { delete o.optional; delete o._sent; });
          if (mandatory) eff.ops.push(m0[1] === 'do' ? { op: 'ifDo', ops: prev, then, mandatory: true } : { op: 'ifDo', ops: prev, orElse: then, mandatory: true });
          else if (m0[1] === 'do') eff.ops.push({ op: 'ifDo', ops: prev, then, optional: true, ask: eff._lastText });
          else eff.ops.push({ op: 'ifDo', ops: prev, orElse: then, optional: true, ask: askT || eff._lastText });
          continue;
        }
        eff.ops = eff.ops.concat(prev);
        eff.unparsed.push(raw); continue;
      }
      // "exile target instant card from your graveyard. you may cast that card without paying its mana cost": cast it from exile as this resolves (CR 608.2g)
      { const lo = eff.ops[eff.ops.length - 1];
        if (lo && lo.op === 'exile' && lo.to && typeof lo.to.t === 'number' && eff.targets[lo.to.t] && eff.targets[lo.to.t].zone === 'graveyard' && /^(?:you may )?cast (?:that card|it) without paying its mana cost$/.test(s)) { eff.ops.push({ op: 'castTargetNow', to: { t: lo.to.t }, free: true, zone: 'exile' }); continue; }
        // "exile target instant or sorcery card from your graveyard. copy it. you may cast the copy without paying its mana cost":
        // the card stays in exile and only the copy is cast (CR 707.12), so it is cast from exile and goes back to exile afterwards
        if (lo && lo.op === 'exile' && lo.to && typeof lo.to.t === 'number' && eff.targets[lo.to.t] && eff.targets[lo.to.t].zone === 'graveyard' && /^copy it and (?:you may )?cast the copy without paying its mana cost$/.test(s)) { eff.ops.push({ op: 'castTargetNow', to: { t: lo.to.t }, free: true, zone: 'exile', exileAfter: true, copy: true }); continue; }
        if (lo && lo.op === 'castTargetNow' && lo.zone === 'exile' && /^if (?:that spell|that card|it) would be put into (?:your|a|its owner's) graveyard(?: this turn)?, exile it instead$/.test(s)) { lo.exileAfter = true; continue; } }
      // "that player may pay {2}. if they don't, ..." (Smothering Tithe): the same as "... unless that player pays {2}"
      if ((m0 = /^(that player|they|its controller|that creature's controller|each opponent) may pay \{(\d+)\}$/.exec(s))) { eff._payer = { who: m0[1] === 'they' ? 'that player' : m0[1], n: +m0[2], si }; continue; }
      if ((m0 = /^if (?:they|that player|the player) (?:don't|doesn't|do not), (.+)$/.exec(s)) && eff._payer && eff._payer.si === si - 1) {
        const payer = readRef(eff._payer.who, ctx);
        const t2 = extractTargets(m0[1], eff.targets);
        const ops = payer ? subOps(t2.replace(/^you may /, ''), ctx) : null;
        const payN = eff._payer.n; eff._payer = null;
        if (ops && ops.length) { eff.ops.push({ op: 'unlessPay', payer, mana: { n: payN }, ops, optional: /^you may /.test(t2) }); continue; }
        eff.unparsed.push(raw); continue;
      }
      if (eff._payer && eff._payer.si === si - 1) { eff.unparsed.push('(pay {' + eff._payer.n + '})'); eff._payer = null; }
      // "where x is ..."
      let xIs = null;
      ctx._xBefore = ctx.x;
      // Carpet of Flowers: "you may add x mana of any one color, where x is the number of islands target opponent controls"
      { const cf = /^(you may )?add x mana of any one color, where x is (.+)$/.exec(s);
        if (cf) { const at = extractTargets(cf[2], eff.targets); const am = readCount(at, ctx); if (am) { eff.ops.push(Object.assign({ op: 'manaAmt', amt: am, anyOne: true }, cf[1] ? { may: true } : {})); continue; } } }
      // Liliana of the Dark Realms: "target creature gets +x/+x or -x/-x until end of turn, where x is ...": the sign is chosen on resolution
      if (/^(@t\d+|target creature) gets \+x\/\+x or -x\/-x until end of turn, where x is .+$/.test(s)) { s = s.replace(' or -x/-x', ''); eff._signChoice = true; }
      // Klauth, Unrivaled Ancient: a triggered amount of mana in any combination of colors; the table keeps no mana pool, so the trigger tells its controller (CR 605.5b)
      if (/^add x mana in any combination of colors, where x is the total power of attacking creatures$/.test(s)) { eff.ops.push({ op: 'manaAmt', amt: { attackPow: true }, combo: true }); continue; }
      { const lm = eff.ops.length && eff.ops[eff.ops.length - 1].op === 'manaAmt' ? eff.ops[eff.ops.length - 1] : null;
        if (lm && /^spend this mana only to cast spells$/.test(s)) { lm.spellsOnly = true; continue; }
        if (lm && /^until end of turn, you don't lose this mana as steps and phases end$/.test(s)) { lm.keep = true; continue; } }
      // Palantir of Orthanc: "if that player doesn't, you mill x cards, where x is the number of influence counters on ~, and that player loses life equal to the total mana value of those cards"
      { const px = eff._gh && /^if (?:the player|that player|they) do(?:es)?n't, you mill x cards, where x is the number of ([a-z]+) counters on ~, and that player loses life equal to the total mana value of those cards$/.exec(s);
        if (px) { eff._gh.millAmt = { countersOn: px[1] }; eff._gh.loseLife = true; eff.ops.push(eff._gh); delete eff._gh; continue; } }
      if ((m0 = /, where x is (.+)$/.exec(s))) {
        // "target creature gets +x/+x, where x is its power" / "that creature's power": the one target of this same sentence (Xenagos)
        const head = s.slice(0, m0.index), ts = head.match(/@t\d+/g), tw = head.match(/\btarget\b/g);
        const own = /^(?:its|that creature's) (power|toughness)$/.exec(m0[1]);
        const ti = ts && !tw && new Set(ts).size === 1 ? +ts[0].slice(2) : !ts && tw && tw.length === 1 && /^(?:another )?target creature\b/.test(head) ? eff.targets.length : null;
        if (own && ti != null) xIs = { [own[1] === 'power' ? 'powerOf' : 'toughnessOf']: { t: ti } };
        // Disciple of Bolas: "sacrifice another creature. you gain x life and draw x cards, where x is that creature's power" (last known information, CR 608.2h)
        else if (/^that creature's power$/.test(m0[1]) && !ts && !tw && eff.ops.length && eff.ops[eff.ops.length - 1].op === 'sacrifice' && eff.ops[eff.ops.length - 1].who && eff.ops[eff.ops.length - 1].who.you) xIs = { sacrificedPower: true };
        // Artifact Mutation: "where x is that artifact's mana value" (the target of an earlier sentence, as last known, CR 608.2h)
        else if (/^that (?:artifact|creature|permanent|enchantment)'s mana value$/.test(m0[1]) && !ts && !tw && /^T\d+$/.test(String(ctx.last || ''))) xIs = { mvOf: { t: +String(ctx.last).slice(1) } };
        else xIs = readCount(m0[1], ctx);
        // Pact of the Serpent: "target player draws x cards ..., where x is the number of creatures they control": "they" is that target player
        const pIdx = ts && new Set(ts).size === 1 && !tw ? +ts[0].slice(2) : !ts && tw && tw.length === 1 && /\btarget (?:player|opponent)\b/.test(head) ? eff.targets.length : null;
        if (!xIs && pIdx != null && /\bthey control\b/.test(m0[1])) xIs = readCount(m0[1].replace(/\bthey control\b/, 'that player controls'), ctx);
        // "that player controls" in the count: the one player target of this sentence, else the player the trigger is about
        if (xIs && xIs.count) for (const g of xIs.count) if (g && g.ctrlThat) { delete g.ctrlThat; if (pIdx != null) g.ofT = pIdx; else if (ctx.thatPlayer) g.ofPlayer = ctx.thatPlayer; else { xIs = null; break; } }
        if (!xIs) { eff.unparsed.push(raw); continue; } s = s.slice(0, m0.index);
      }
      // "if <condition>, X"
      // "~ deals 4 damage instead if you control three or more artifacts"
      if ((m0 = /^(.+) instead if (.+)$/.exec(s))) {
        const cond = parseCond(m0[2]);
        if (cond && condOps(cond, m0[1] + ' instead', eff, ctx)) continue;
        eff.unparsed.push(raw); continue;
      }
      // Veil of Summer: "draw a card if an opponent has cast a blue or black spell this turn" (the condition comes last)
      // Temur Battle Rage: "that creature also gains trample until end of turn if you control a creature with power 4 or greater"
      if ((m0 = /^((?:draw|you gain|create|scry) .+?|(?:that creature|it) also gains [a-z ,]+ until end of turn) if (.+)$/.exec(s))) {
        const cond = parseCond(m0[2]);
        if (cond && condOps(cond, m0[1].replace(/^(that creature|it) also /, '$1 '), eff, ctx)) continue;
      }
      if ((m0 = /^if it's a land card, (?:that player|you|they) puts? it into (?:their|your) hand$/.exec(s)) && ctx._top) { ctx._top.ifLand = 'hand'; continue; }
      // Terastodon: "for each permanent put into a graveyard this way, its controller creates a 3/3 green elephant creature token"
      if ((m0 = /^for each (?:permanent|creature|land) put into a graveyard this way, its controller creates (.+)$/.exec(s)) && eff.ops.some(o => o.op === 'destroy')) {
        const sub = subOps('create ' + m0[1], ctx); const tk = sub && sub.length === 1 && sub[0].op === 'tokens' ? sub[0] : null;
        if (tk) { eff.ops.push({ op: 'tokensDestroyed', amt: tk.amt, def: tk.def, tapped: !!tk.tapped }); continue; }
      }
      // Pawn of Ulamog, Kozilek's Predator: "it has \"sacrifice this token: add {c}.\"" gives the token just made that ability
      if ((m0 = /^(?:it has|they have) "([^"]+)"$/.exec(s)) && eff.ops.length && eff.ops[eff.ops.length - 1].op === 'tokens' && eff.ops[eff.ops.length - 1].def && !eff.ops[eff.ops.length - 1].def.oracle) {
        const q = m0[1].replace(/~/g, 'this token').replace(/\{([a-z0-9/]+)\}/g, (w, x) => '{' + x.toUpperCase() + '}').replace(/(^|: |\. )([a-z])/g, (w, a, b) => a + b.toUpperCase());
        eff.ops[eff.ops.length - 1].def = Object.assign({}, eff.ops[eff.ops.length - 1].def, { oracle: q }); continue;
      }
      // Noxious Gearhulk: "if a creature is destroyed this way, you gain life equal to its toughness"
      // Orzhov Charm, Dread Slaver-style: "you lose life equal to its toughness" after destroying or exiling the target
      if ((m0 = /^you (lose|gain) life equal to (?:its|that creature's) (power|toughness)$/.exec(s))) { const lo = [...eff.ops].reverse().find(o => (o.op === 'destroy' || o.op === 'exile' || o.op === 'bounce') && o.to && o.to.t != null); if (lo) { eff.ops.push({ op: m0[1] === 'lose' ? 'loseLife' : 'gainLife', who: { you: true }, amt: { [m0[2] === 'power' ? 'powerOf' : 'toughnessOf']: { t: lo.to.t } } }); continue; } }
      if ((m0 = /^if (?:a creature|that creature|it) (?:is|was) destroyed this way, you gain life equal to its toughness$/.exec(s)) && eff.ops.some(o => o.op === 'destroy')) { eff.ops.push({ op: 'if', cond: { destroyedMin: 1 }, ops: [{ op: 'gainLife', who: { you: true }, amt: { destroyedTough: true } }] }); continue; }
      // Entish Restoration: "if you control a creature with power 4 or greater, instead search your library for up to three ..."
      // Delver of Secrets: "you may reveal that card. if an instant or sorcery card is revealed this way, transform ~"
      if (/^you may reveal (?:that card|it)$/.test(s) && eff.ops.length && eff.ops[eff.ops.length - 1].op === 'topCard') { eff.ops[eff.ops.length - 1].mayReveal = true; continue; }
      // Deflecting Palm: the damage it stopped is dealt back to the source's controller
      if (/^if damage is prevented this way, ~ deals that much damage to that source's controller$/.test(s) && eff.ops.length && eff.ops[eff.ops.length - 1].op === 'palmShield') { eff.ops[eff.ops.length - 1].reflect = true; continue; }
      // Inkshield: "for each 1 damage prevented this way, create a 2/1 ... token" after a fog that covers only you
      { const lo = eff.ops[eff.ops.length - 1]; const ik = lo && lo.op === 'fogYou' && /^for each 1 damage prevented this way, (create .+)$/.exec(s);
        if (ik) { const sub = parseEffect(ik[1], null, {}); const tk = sub && sub.ops.length === 1 && !sub.unparsed.length && sub.ops[0].op === 'tokens' && sub.ops[0].amt && sub.ops[0].amt.n === 1 ? sub.ops[0] : null; if (tk) { lo.each = tk.def; continue; } } }
      // Charismatic Conqueror: "they may tap that permanent. if they don't, you create a 1/1 ... token" (the entering permanent's controller decides)
      if (/^(?:they|that player) may tap that permanent$/.test(s)) { eff._mt = { op: 'oppMayTap', to: { ev: true }, else: [] }; continue; }
      if (eff._mt && (m0 = /^if (?:they|the player) do(?:es)?n't, (.+)$/.exec(s))) { const sub = parseEffect(m0[1], null, {}); if (sub && sub.ops.length && !sub.unparsed.length && !sub.targets.length) { eff._mt.else = sub.ops; eff.ops.push(eff._mt); delete eff._mt; continue; } }
      // Combustible Gearhulk: "target opponent may have you draw three cards. if the player doesn't, mill three cards, then ~ deals damage to that player equal to the total mana value of those cards"
      { const gh = /^target opponent may have you draw (\w+) cards?$/.exec(s);
        if (gh && num(gh[1])) { extractTargets('target opponent', eff.targets); const ti = eff.targets.length - 1; ctx.last = 'T' + ti; eff._gh = { op: 'oppMayDraw', who: { t: ti }, n: num(gh[1]), millBurn: 0 }; continue; }
        const nx = eff._gh && /^if (?:the player|they) do(?:es)?n't, (?:you )?mill (\w+) cards?, then ~ deals damage to that player equal to the total mana value of those cards$/.exec(s);
        if (nx && num(nx[1])) { eff._gh.millBurn = num(nx[1]); eff.ops.push(eff._gh); delete eff._gh; continue; } }
      // Fact or Fiction, Steam Augury: split the revealed cards into two piles; one goes to hand, the other to the graveyard (CR 700.3)
      { const lo = eff.ops[eff.ops.length - 1];
        if (lo && lo.op === 'dig' && lo.reveal) {
          if (/^an opponent separates those cards into two piles$/.test(s)) { lo.piles = { sep: 'opp', pick: 'you' }; continue; }
          if (/^separate those cards into two piles(?: and)? an opponent chooses one of (?:those|them|the) piles$/.test(s) || /^(?:you )?separate those cards into two piles$/.test(s)) { lo.piles = Object.assign(lo.piles || {}, { sep: 'you', pick: lo.piles && lo.piles.pick === 'opp' ? 'opp' : 'you' }); continue; }
          if (lo.piles && /^an opponent chooses one of (?:those|them|the) piles$/.test(s)) { lo.piles.pick = 'opp'; continue; }
          if (lo.piles && /^put (?:one|that|the chosen) pile into your hand and the other into your graveyard$/.test(s)) { lo.piles.done = true; lo.take = null; lo.rest = 'graveyard'; continue; }
        } }
      { const rv = /^if (?:an? )?([a-z ]+?) card is revealed this way, transform ~$/.exec(s); const lo = eff.ops[eff.ops.length - 1]; if (rv && lo && lo.op === 'topCard' && lo.mayReveal) { lo.revealIf = { kind: rv[1], then: 'transform' }; continue; } }
      if ((m0 = /^if (.+?), instead (?:only )?(.+)$/.exec(s)) && eff.ops.length) {
        const cond = parseCond(m0[1]);
        const sub = cond && parseEffect(m0[2], null, { thatPlayer: ctx.thatPlayer, evAmt: ctx.evAmt });
        const n = sub && sub.status === 'auto' && !(sub.targets || []).length ? sub.ops.length : 0;
        const tail = n ? eff.ops.slice(-n) : [];
        if (n && tail.length === n && tail.every((o, i) => o.op === sub.ops[i].op)) { eff.ops.splice(-n, n); eff.ops.push({ op: 'if', cond, ops: sub.ops, orElse: tail }); continue; }
        // Finale of Revelation: a different list of acts replaces the whole sentence before
        if (cond && cond.xMin != null && condOps(cond, m0[2] + ' instead', eff, ctx)) continue;
        eff.unparsed.push(raw); continue;
      }
      // Parting Gust: "exile target nontoken creature. ... return that creature to the battlefield" means the exiled card (CR 400.7)
      { const lo = eff.ops[eff.ops.length - 1]; if (lo && lo.op === 'exile' && lo.to && lo.to.t != null && !lo.untilLeaves) s = s.replace(/\breturn that creature to the battlefield under its owner's control\b/, "return that card to the battlefield under its owner's control"); }
      // Chart a Course: "then discard a card unless you attacked this turn": the effect happens only if the condition is false
      { const mm = /^(?:then )?(.+?) unless (you attacked this turn|you control an? .+|you have .+|~ attacked this turn)$/.exec(s);
        const cond = mm && parseCond(mm[2]);
        if (cond) { const sub = parseEffect(mm[1], null, { thatPlayer: ctx.thatPlayer, evAmt: ctx.evAmt });
          if (sub && sub.status === 'auto' && !(sub.targets || []).length) { eff.ops.push({ op: 'if', cond, ops: [], orElse: sub.ops }); continue; } } }
      // Battle Angels of Tyr: "draw a card if that player has more cards in hand than each other player" (each check stands alone)
      { const mm = /^(?:then )?(.+?) if (that player|defending player) (has more cards in hand|controls more lands|has more life) than each other player$/.exec(s);
        if (mm) { const who = readRef(mm[2], ctx), sub = who && parseEffect(mm[1], null, { thatPlayer: ctx.thatPlayer, evAmt: ctx.evAmt });
          if (sub && sub.status === 'auto' && !(sub.targets || []).length) { eff.ops.push({ op: 'if', cond: { mostOf: /hand/.test(mm[3]) ? 'hand' : /lands/.test(mm[3]) ? 'lands' : 'life', who }, ops: sub.ops }); continue; } } }
      if ((m0 = /^if (.+?), (.+)$/.exec(s)) && !/^if (?:you do|you don't|~ was kicked|this spell was kicked|it was kicked|~ was bargained|this spell was bargained|it was bargained|the gift was promised)/.test(s)) {
        const cond = parseCond(m0[1]);
        if (cond && condOps(cond, m0[2], eff, ctx)) continue;
        eff.unparsed.push(raw); continue;
      }
      // a permission, not a choice: nothing to ask on resolution (CR 305.2)
      s = s.replace(/^(?:you may )?play (an|up to two|two|up to three|three) additional lands? this turn$/, (q, a) => `extra land drop ${/three/.test(a) ? 3 : /two/.test(a) ? 2 : 1}`);
      // Borne Upon a Wind: a permission for the rest of the turn, nothing to choose on resolution
      s = s.replace(/^you may cast spells this turn as though they had flash$/, 'spells have flash this turn');
      // Bloodchief Ascension: "you may have that player lose 2 life" is an optional loss of life
      s = s.replace(/^you may have (that player|each opponent|target opponent|target player) (lose|loses) /, 'you may $1 loses ');
      // Final Fortune: "at the beginning of that turn's end step, you lose the game" after an extra turn
      if (/^at the beginning of that turn's end step, you lose the game$/.test(s) && eff.ops.length && eff.ops[eff.ops.length - 1].op === 'extraTurn' && eff.ops[eff.ops.length - 1].to === 'you') { eff.ops.push({ op: 'delayed', when: 'extraEnd', ops: [{ op: 'loseGame' }] }); continue; }
      // Sneak Attack: "sacrifice the creature at the beginning of the next end step" means the creature just put onto the battlefield
      s = s.replace(/^sacrifice the creature at the beginning of /, 'sacrifice that creature at the beginning of ');
      // Valakut Awakening: one choice, then a draw that counts it
      s = s.replace(/^put any number of cards from your hand on the bottom of your library(?: in any order)?, then draw that many cards plus one$/, 'bottomdraw 1');
      // Teferi's Puzzle Box: one put-back-and-draw
      s = s.replace(/^(that player|you|each player) puts? the cards in (?:their|your) hand on the bottom of (?:their|your) library in any order, then draws? that many cards$/, 'handcycle $1');
      // Timetwister, Midnight Clock: one shuffle-and-draw
      s = s.replace(/^(?:(each player|you) )?shuffles? (?:their|your) hand and graveyard into (?:their|your) library, then draws? (seven|six|five|four|three|two|one|\d+) cards?$/, (q, w, n) => `twister ${w === 'each player' ? 'each' : 'you'} ${n}`);
      s = s.replace(/^(each player|each opponent) search(?:es)? their library for (an? .+?), puts? (?:it|that card) onto the battlefield( tapped)?(?:, then shuffles?)?$/, (q, w, f, tp) => `${w} eachsearch ${f}${tp ? ' tapped' : ''}`);
      s = s.replace(/^for each (nonland card|card) discarded this way, (create .+)$/, (q, w, rest) => `${rest} for each ${w} discarded this way`);
      // Grasp of Fate: "for each opponent, ... up to one target X that player controls" is one target per opponent (CR 115.1)
      let perOpp = false;
      { const po = /^for each opponent, (.+?\bup to one target [a-z ]+?) that player controls(.*)$/.exec(s); if (po) { s = `${po[1]} an opponent controls${po[2]}`; perOpp = true; } }
      // Sepulchral Primordial: "for each opponent, ... up to one target creature card from that player's graveyard" (CR 115.1)
      { const pg = /^for each opponent, (.+?\bup to one target [a-z ]+? card) from that player's graveyard(.*)$/.exec(s); if (pg) { s = `${pg[1]} from an opponent's graveyard${pg[2]}`; perOpp = true; } }
      if (/^you may /.test(s)) { optional = true; s = s.replace(/^you may /, ''); }
      // Valakut: "you may have ~ deal 3 damage to any target"
      if (optional) s = s.replace(/^have ~ deal (\d+|x) damage /, '~ deals $1 damage ');
      ctx.mayNow = optional;
      if (/^(if|as long as|unless|for each(?! (?:token|creature token|artifact token) you control(?: of the chosen type)?(?: that entered(?: the battlefield)? this turn)?, create a token that's a copy)|where|this ability|activate|spend|cast(?! (?:a|an) (?:[a-z]+(?:,? (?:or|and\/or) [a-z]+)? )?spell with mana value| (?:that card|those cards|them|it|the exiled cards?)\b| any number of spells from among\b| up to (?:two|three) spells from among the other cards exiled this way\b)|you can't|it costs|~ costs|this spell costs)\b/.test(s)) { eff.unparsed.push(raw); continue; }
      // an emblem's text is its own ability: its targets are chosen when it triggers, not now (CR 114.4)
      if (/^you get an emblem with "[^"]+"$/.test(s)) { const eo = subOps(s, ctx); if (eo && eo.length) { eff.ops.push(...eo); continue; } }
      const nT0 = eff.targets.length;
      let t = extractTargets(s, eff.targets);
      if (perOpp) for (let k = nT0; k < eff.targets.length; k++) { eff.targets[k].perOpp = true; eff.targets[k].each = true; }
      t = carrySubject(t);
      let all = [];
      let ok = true;
      for (let cl of clauses(t)) {
        let hit = null;
        // "you gain 3 life and you may return ...": only the second act is optional
        const may = !optional && all.length && /^you may /.test(cl);
        if (may) cl = cl.replace(/^you may /, '');
        for (const [re, fn] of PATTERNS) { const m = re.exec(cl); if (m) { hit = fn(m, ctx); if (hit) break; } }
        if (hit && hit.length === 1 && hit[0].to && hit[0].to.group && !ctx.lastGroup) ctx.lastGroup = hit[0].to.group;
        if (!hit) { ok = false; break; }
        if (may) { hit.forEach(o => { o.optional = true; o._sent = si; }); (eff._optT = eff._optT || {})[si] = cl.replace(/@t\d+/g, 'it'); }
        all = all.concat(hit);
      }
      if (!ok) { const tm = /@t(\d+)/.exec(t); if (tm) ctx.last = 'T' + tm[1]; eff.unparsed.push(raw); continue; }
      // a fixed amount of mana after other effects (Priest of Forgotten Gods) is told to the player; mana alone stays a mana ability
      if (all.length && all.every(o => o.op === 'mana') && eff.ops.length && all.every(o => o.text)) all = all.map(o => ({ op: 'manaNote', text: o.text }));
      else if (all.length && all.every(o => o.op === 'mana')) { eff.manaOnly = true; continue; }
      if (xIs) { replaceX(all, xIs); ctx.x = ctx._xBefore || false; ctx.xIsLast = xIs; ctx._xIsAt = eff.ops.length; }
      if (optional) { all.forEach(o => { o.optional = true; o._sent = si; }); eff._lastText = s; (eff._optT = eff._optT || {})[si] = s; }
      eff._lastStart = eff.ops.length;
      eff.ops = eff.ops.concat(all);
    }
    airMark();
    if (ctx._digChosen) eff.ops.forEach(o => { if (o.op === 'dig' && o.take) o.take.chosenSub = true; });
    // Lifestream's Blessing: once "where x is ..." has defined x, a later sentence's x is that same number (a spell with {x} in its cost never redefines it)
    if (ctx.xIsLast && ctx._xIsAt != null && !ctx._xBefore) { replaceX(eff.ops.slice(ctx._xIsAt), ctx.xIsLast); delete ctx._xIsAt; if (!JSON.stringify(eff.ops).includes('"x":')) ctx.x = false; }
    delete eff._sents; delete eff._lastText; delete eff._payer; delete eff._lastStart;
    // Threaten, Act of Treason: "untap it" and "it gains haste" travel with the control change
    const ci = eff.ops.findIndex(o => o.op === 'control');
    if (ci >= 0) {
      const cop = eff.ops[ci], ref = JSON.stringify(cop.to);
      eff.ops = eff.ops.filter((o, i) => {
        if (i === ci || JSON.stringify(o.to) !== ref || o.optional) return true;
        if (o.op === 'untap') { cop.untap = true; return false; }
        if (o.op === 'pump' && !o.p && !o.t && o.kws && o.kws.length === 1 && o.kws[0] === 'haste') { cop.haste = true; return false; }
        return true;
      });
    }
    const walk = (ops) => ops.forEach(o => { if (o._sent != null) { o.og = o._sent; delete o._sent; } ['ops', 'then', 'orElse'].forEach(k => o[k] && walk(o[k])); });
    walk(eff.ops);
    if (eff._optT) { eff.optTexts = eff._optT; delete eff._optT; }
    // Celestine: "target creature card with mana value x or less ..., where x is the amount of life you gained this turn" (counted as targets are chosen)
    if (ctx.xIsLast) (eff.targets || []).forEach(t => { if (t && t.mvMax === 'X') t.mvMaxAmt = Object.assign({}, ctx.xIsLast); });
    if (ctx.x || (eff.targets || []).some(t => t && ((t.mvMax === 'X' && !t.mvMaxAmt) || t.mvMin === 'X'))) eff.x = true;
    if (extra) Object.assign(eff, extra);
    // an unfinished "reveal until" (no destination for the card found, or for the rest) is still done by hand
    { const walk = (ops) => (ops || []).forEach(o => { if (o && o.op === 'revealUntil' && (!o.dest || !o.rest)) { if (!eff.unparsed.includes('(reveal until)')) eff.unparsed.push('(reveal until)'); } if (o) { walk(o.ops); walk(o.then); walk(o.orElse); } }); walk(eff.ops); }
    if (eff._signChoice) { eff.ops.forEach(o => { if (o.op === 'pump') o.signChoice = true; }); delete eff._signChoice; }
    eff.status = eff.manaOnly && !eff.ops.length && !eff.unparsed.length ? 'none' : !eff.ops.length ? 'manual' : eff.unparsed.length || eff.ops.some(o => o.assist) ? 'assist' : 'auto';
    if (eff.targets.some((t, ti) => t.unknown || (t.kinds && t.kinds.includes('ability') && !eff.ops.every(o => !(o.to && o.to.t === ti) || o.op === 'retarget' || o.op === 'counter' || o.op === 'copySpell')))) eff.status = 'manual';
    return eff;
  }

  // ── Triggers ─────────────────────────────────────────────
  const TRIGGERS = [
    // Classes (CR 716): "when this Class becomes level N"
    [/^~ becomes level (\d+)$/, (m) => ({ event: ['classLevel'], filter: { lv: +m[1] } })],
    // monstrosity (CR 701.37)
    [/^~ becomes monstrous$/, () => ({ event: ['monstrous'] })],
    // mutate (CR 702.140d): "whenever this creature mutates"
    [/^(?:~|this creature) mutates$/, () => ({ event: ['mutated'] })],
    [/^~ exploits a creature$/, () => ({ event: ['exploits'] })],
    // Orcish Bowmasters
    [/^~ enters(?: the battlefield)? and whenever an opponent draws a card except the first one they draw in each of their draw steps$/, () => ({ event: ['etb', 'oppDraw'], filter: { notFirstDraw: true } })],
    [/^~ enters(?: the battlefield)?(?: or attacks)?$/, (m) => ({ event: /attacks/.test(m[0]) ? ['etb', 'attack'] : ['etb'] })],
    [/^~ enters(?: the battlefield)? or dies$/, () => ({ event: ['etb', 'dies'] })],
    // Daxos, Blessed by the Sun: "whenever another creature you control enters or dies"
    [/^another (nontoken )?creature you control enters(?: the battlefield)? or dies$/, (m) => ({ event: ['etbOther', 'diesOther'], filter: { kind: 'creature', other: true, nontoken: !!m[1], ctrl: 'you' } })],
    // Vaultborn Tyrant: "whenever ~ or another creature with power 4 or greater you control enters"
    [/^~ or another creature you control with toughness greater than its power enters(?: the battlefield)?$/, () => ({ event: ['etb', 'etbOther'], filter: { kind: 'creature', ctrl: 'you', touGtPow: true, other: true } })],   // Fecund Greenshell
    [/^~ or another creature you control with power (\d+) or greater enters(?: the battlefield)?$/, (m) => ({ event: ['etb', 'etbOther'], filter: { kind: 'creature', ctrl: 'you', powMin: +m[1], other: true } })],
    [/^~ or another creature with power (\d+) or greater you control enters(?: the battlefield)?$/, (m) => ({ event: ['etb', 'etbOther'], filter: { kind: 'creature', ctrl: 'you', powMin: +m[1], other: true } })],
    // Kaldra Compleat: "whenever this creature deals combat damage to a creature" ("that creature" is the one it damaged)
    [/^~ deals combat damage to a creature$/, () => ({ event: ['combatDmgCreature'] })],
    // Ichor Wellspring, Mind Stone-likes
    [/^~ enters(?: the battlefield)? or is put into a graveyard from the battlefield$/, () => ({ event: ['etb', 'dies'] })],
    // Eidolon of Blossoms, Hammer of Nazahn, Omnath: "~ or another <type> you control enters/dies"
    // Haliya: "whenever ~ or another creature or artifact you control enters"
    [/^~ or another (creature or artifact|artifact or creature) you control enters(?: the battlefield)?$/, () => ({ event: ['etb', 'etbOther'], filter: { kinds: ['creature', 'artifact'], other: true, ctrl: 'you' } })],
    [/^~ or another (nontoken )?(?:(white|blue|black|red|green) )?([a-z]+) you control (enters|dies)(?: the battlefield)?$/, (m) => m[3] === 'creature' && m[4] === 'dies' && !m[2] ? null : ({ event: m[4] === 'enters' ? ['etb', 'etbOther'] : ['dies', 'diesOther'], filter: Object.assign({ kind: m[3], other: true, nontoken: !!m[1], ctrl: 'you' }, m[2] ? { color: m[2] } : {}) })],
    // Nadier's Nightblade: "a token you control leaves the battlefield"
    [/^a (creature )?token you control leaves the battlefield$|^(another |a )?(nontoken )?(creature|permanent) you control leaves the battlefield$/, (m) => ({ event: ['ltbOther'], filter: m[1] !== undefined || /^a (creature )?token/.test(m[0]) ? { token: true, kind: m[1] ? 'creature' : null, ctrl: 'you', other: true } : { kind: m[4] === 'creature' ? 'creature' : null, nontoken: !!m[3], ctrl: 'you', other: true } })],
    [/^~ dies$|^~ is put into a graveyard from the battlefield$/, () => ({ event: ['dies'] })],
    // Wicked Role: "when this token is put into a graveyard" (a token only gets there from the battlefield)
    [/^~ is put into a graveyard$/, () => ({ event: ['dies'] })],
    // Scrap Trawler: "whenever this creature dies or another artifact you control is put into a graveyard from the battlefield"
    [/^~ dies or another (artifact|creature|permanent) you control is put into a graveyard from the battlefield$/, (m) => ({ event: ['permToGy'], filter: { kind: m[1] === 'permanent' ? null : m[1], ctrl: 'you' } })],
    // Fathom Mage: "a +1/+1 counter is put on ~" triggers once for each counter (CR 603.2c)
    [/^an? ([+\-]1\/[+\-]1|[a-z]+) counter is put on ~$/, (m) => ({ event: ['counterAdded'], filter: { kind: m[1], any: true, perCounter: true } })],
    // Soulherder: "a creature is exiled from the battlefield" (anyone's)
    [/^an? (creature|permanent|nontoken creature) is exiled from the battlefield$/, (m) => ({ event: ['ltbOther'], filter: { kind: /creature/.test(m[1]) ? 'creature' : null, nontoken: /^nontoken/.test(m[1]), exiledOnly: true } })],
    // Evolution Witness: "one or more +1/+1 counters are put on ~"
    [/^one or more ([a-z+\-/0-9]+) counters are put on ~$/, (m) => ({ event: ['counterAdded'], filter: { kind: m[1], any: true } })],
    [/^you put one or more ([a-z+\-/0-9]+) counters on ~$/, (m) => ({ event: ['counterAdded'], filter: { kind: m[1], any: true } })],
    // Hollowmurk Siege: any kind of counter on a creature you control
    [/^an? counter is put on an? creature you control$/, () => ({ event: ['counterAdded'], filter: { mine: true, creature: true, anyKind: true } })],
    [/^one or more ([a-z+\-/0-9]+) counters are put on a creature you control$/, (m) => ({ event: ['counterAdded'], filter: { kind: m[1], mine: true, creature: true } })],
    // All Will Be One: any counters you put on any permanent or player, once for each object (CR 122.6)
    [/^you put one or more counters on a permanent or player$/, () => ({ event: ['counterPut'] })],
    [/^you put one or more \+1\/\+1 counters on a creature you control$/, () => ({ event: ['counterAdded'], filter: { kind: '+1/+1', mine: true, creature: true } })],
    [/^(another |~ or another |an? )?(nontoken )?(creature or artifact|artifact or creature|artifact|enchantment|land|permanent|nonland permanent) you control is put into a graveyard from the battlefield$/, (m) => ({ event: ['permToGy'], filter: { kind: { 'creature or artifact': '(?:creature|artifact)', 'artifact or creature': '(?:creature|artifact)', 'nonland permanent': '(?:creature|artifact|enchantment|planeswalker|battle)' }[m[3]] || (m[3] === 'permanent' ? null : m[3]), other: m[1] === 'another ', nontoken: !!m[2], ctrl: 'you' } })],
    // Tarrian's Soulcleaver: anyone's artifact or creature
    [/^(another |an? )(nontoken )?(creature or artifact|artifact or creature|artifact|enchantment|nonland permanent) is put into a graveyard from the battlefield$/, (m) => ({ event: ['permToGy'], filter: { kind: { 'creature or artifact': '(?:creature|artifact)', 'artifact or creature': '(?:creature|artifact)', 'nonland permanent': '(?:creature|artifact|enchantment|planeswalker|battle)' }[m[3]] || m[3], other: m[1] === 'another ', nontoken: !!m[2] } })],
    [/^~ enters(?: the battlefield)? untapped$/, () => ({ event: ['etb'], ifCond: { selfTapped: false } })],
    [/^~ leaves the battlefield$/, () => ({ event: ['ltb'] })],
    // the God-Eternals: "when ~ dies or is put into exile from the battlefield"
    [/^~ dies or is put into exile from the battlefield$/, () => ({ event: ['ltb'], filter: { gyOrExile: true } })],
    // Dour Port-Mage: bounced, exiled or blinked creatures, not ones that died (CR 700.4)
    [/^one or more other (nontoken )?creatures you control leave the battlefield without dying$/, (m) => ({ event: ['ltbOther'], filter: { kind: 'creature', nontoken: !!m[1], ctrl: 'you', other: true, notDied: true } })],
    [/^~ attacks(?: or blocks)?$/, (m) => ({ event: /blocks/.test(m[0]) ? ['attack', 'block'] : ['attack'] })],
    // a saddled Mount (CR 702.171)
    [/^~ attacks while saddled$/, () => ({ event: ['attack'], ifCond: { selfSaddled: true } })],
    // Ruby, Daring Tracker: "whenever ~ attacks while you control a creature with power 4 or greater": part of the trigger event, checked only when it attacks (CR 603.2), not again on resolution
    [/^~ attacks while (?!saddled$)(.+)$/, (m) => { const c = parseCond(m[1]); return c ? ({ event: ['attack'], ifCond: c, whileOnly: true }) : null; }],
    [/^~ blocks$/, () => ({ event: ['block'] })],
    [/^~ attacks and isn't blocked$/, () => ({ event: ['unblocked'] })],
    // Coveted Jewel: once per combat, when an opponent's creatures attack you and some aren't blocked
    [/^one or more creatures an opponent controls attack you and aren't blocked$/, () => ({ event: ['oppUnblockedYou'] })],
    // Aurelia, the Warleader: only its first attack in a turn counts
    [/^~ attacks for the first time each turn$/, () => ({ event: ['attack'], once: true })],
    [/^the (second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth) ([a-z+\-/0-9]+) counter is put on ~$/, (m) => ({ event: ['counterAdded'], filter: { kind: m[2], nth: ['second','third','fourth','fifth','sixth','seventh','eighth','ninth','tenth','eleventh','twelfth'].indexOf(m[1]) + 2 } })],
    [/^~ becomes blocked$/, () => ({ event: ['blocked'] })],
    // Brash Taunter, Spitemare, Boros Reckoner: "whenever ~ is dealt damage" (the amount is "that much")
    [/^~ is dealt damage$/, () => ({ event: ['dealtDmg'] })],
    // Pain for All: "whenever enchanted creature is dealt damage"
    [/^(?:enchanted|equipped) creature is dealt damage$/, () => ({ event: ['dealtDmgOther'], filter: { attached: true } })],
    // Wrathful Red Dragon: "whenever a dragon you control is dealt damage, it deals that much damage ..." ("it" is that creature)
    // Repercussion: "whenever a creature is dealt damage"
    [/^a creature is dealt damage$/, () => ({ event: ['dealtDmgOther'], filter: { kind: 'creature', anyCtrl: true } })],
    [/^an? ([a-z]+) you control is dealt damage$/, (m) => ({ event: ['dealtDmgOther'], filter: { kind: m[1] === 'creature' ? 'creature' : m[1], ctrl: 'you' } })],
    // Phyrexian Obliterator: "whenever a source deals damage to ~" (the source's controller is the one who answers)
    [/^a source deals damage to ~$/, () => ({ event: ['dealtDmg'] })],
    // morph, megamorph, disguise (CR 702.37, 702.168): "when ~ is turned face up"
    [/^~ is turned face up$/, () => ({ event: ['turnedUp'] })],
    [/^~ deals combat damage to a player(?: or (?:battle|planeswalker))?$/, () => ({ event: ['combatDamagePlayer'] })],
    [/^~ deals combat damage to an opponent$/, () => ({ event: ['combatDamagePlayer'] })],
    // Kediss, Emberclaw Familiar: "whenever a commander you control deals combat damage to an opponent"
    [/^a commander you control deals combat damage to an opponent$/, () => ({ event: ['combatDamagePlayer'], anyMine: true, filter: { commander: true, opp: true } })],
    [/^~ is put into a graveyard from anywhere$/, () => ({ event: ['toGraveSelf'] })],
    // Bloodchief Ascension: any card (not a token) reaching an opponent's graveyard, from any zone
    [/^a card is put into an opponent's graveyard from anywhere$/, () => ({ event: ['cardToGy'], filter: { opp: true } })],
    // The Gitrog Monster: "whenever one or more land cards are put into your graveyard from anywhere" (once per batch, CR 603.2c)
    [/^(one or more|an?) (?:(land|creature|artifact|enchantment|instant|sorcery|planeswalker) )?cards? (?:is|are) put into your graveyard from anywhere$/, (m) => ({ event: ['cardToGy'], filter: m[2] ? { kind: m[2] } : {}, batch: m[1] === 'one or more' })],
    [/^you cast (?:~|this spell)$/, () => ({ event: ['castSelf'] })],
    // Cityscape Leveler: one ability with two trigger events (CR 603.2)
    [/^you cast (?:~|this spell) and whenever ~ attacks$/, () => ({ event: ['castSelf', 'attack'] })],
    [/^you cast a noncreature spell$/, () => ({ event: ['cast'], filter: { not: 'creature' } })],
    // heroic (Theros) and Pearl-Ear: the spell's targets are chosen as it's cast (CR 601.2c)
    [/^you cast an? (?:(aura|instant|sorcery|noncreature|instant or sorcery|creature|enchantment) )?spell that targets (~|a creature you control|a permanent you control|a modified (?:permanent|creature) you control)$/, (m) => { const filter = {}; if (m[1] === 'noncreature') filter.not = 'creature'; else if (m[1] === 'instant or sorcery') filter.is = ['instant', 'sorcery']; else if (m[1]) filter.is = [m[1]]; filter.tgt = m[2] === '~' ? { self: true } : { kind: /creature/.test(m[2]) ? 'creature' : 'permanent', modified: /modified/.test(m[2]) || undefined }; return { event: ['cast'], filter }; }],
    [/^you cast an instant or sorcery spell$/, () => ({ event: ['cast'], filter: { is: ['instant', 'sorcery'] } })],
    [/^you cast a creature spell$/, () => ({ event: ['cast'], filter: { is: ['creature'] } })],
    // Gwenna, Eyes of Gaea: "you cast a creature spell with power 5 or greater"
    [/^you cast a creature spell with power (\d+) or greater$/, (m) => ({ event: ['cast'], filter: { is: ['creature'], spPowMin: +m[1] } })],
    [/^you cast a creature spell of the chosen type$/, () => ({ event: ['cast'], filter: { is: ['creature'], chosen: true } })],
    // Door of Destinies: any spell whose type line has the chosen creature type (Kindred spells included)
    [/^you cast a spell of the chosen type$/, () => ({ event: ['cast'], filter: { chosen: true } })],
    // Toski: any creature you control; Kutzil: once for the batch, only creatures above their base power
    [/^a creature you control deals combat damage to (?:a player(?: or planeswalker)?|an opponent)$/, () => ({ event: ['combatDamagePlayer'], anyMine: true })],
    // Yuriko, Ingenious Infiltrator: "whenever a ninja you control deals combat damage to a player"
    [/^an? (?!creature\b|modified\b)([a-z]+) you control deals combat damage to a player(?: or planeswalker)?$/, (m) => ({ event: ['combatDamagePlayer'], anyMine: true, filter: { sub: m[1] } })],
    // Curiosity Crafter: "whenever a creature token you control deals combat damage to a player"
    [/^a creature token you control deals combat damage to a player$/, () => ({ event: ['combatDamagePlayer'], anyMine: true, filter: { token: true } })],
    [/^a nontoken creature you control deals combat damage to a player$/, () => ({ event: ['combatDamagePlayer'], anyMine: true, filter: { nontoken: true } })],   // Impostor Syndrome
    [/^a modified creature you control deals combat damage to a player$/, () => ({ event: ['combatDamagePlayer'], anyMine: true, filter: { modified: true } })],
    // Fynn, the Fangbearer: "a creature you control with deathtouch deals combat damage to a player"
    [/^a creature you control with (deathtouch|flying|lifelink|trample|menace|vigilance|reach|haste|first strike|double strike) deals combat damage to a player$/, (m) => ({ event: ['combatDamagePlayer'], anyMine: true, filter: { withKw: m[1] } })],
    // Bred for the Hunt: "a creature you control with a +1/+1 counter on it deals combat damage to a player"
    [/^a creature you control with a \+1\/\+1 counter on it deals combat damage to a player$/, () => ({ event: ['combatDamagePlayer'], anyMine: true, filter: { plusCounter: true } })],
    [/^one or more artifact creatures you control deal combat damage to a player$/, () => ({ event: ['youArtCombatDamage'] })],
    // Quartzwood Crasher: the event carries the total combat damage those trample creatures dealt that player
    [/^one or more creatures you control with trample deal combat damage to a player$/, () => ({ event: ['youTrampleCombatDamage'] })],
    [/^one or more creatures you control (?:each )?with power greater than (?:their|its) base power deals? combat damage to a player$/, () => ({ event: ['combatDamagePlayer'], anyMine: true, filter: { pumped: true }, batch: true })],
    // Defiler of Vigor: "whenever you cast a green permanent spell"
    [/^you cast an? (white|blue|black|red|green) permanent spell$/, (m) => ({ event: ['cast'], filter: { color: { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' }[m[1]], permSpell: true } })],
    [/^(you|an opponent) casts? an? (white|blue|black|red|green) spell$/, (m) => ({ event: [m[1] === 'you' ? 'cast' : 'oppCast'], filter: { color: { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' }[m[2]] } })],
    [/^you cast an? (artifact|enchantment|instant|sorcery|legendary|multicolored|colorless|historic|kicked|aura|equipment|vehicle) spell$/, (m) => ({ event: ['cast'], filter: { is: [m[1]] } })],
    // Syr Konrad (CR 603.10a, 700.4): a creature dies, reaches a graveyard from elsewhere, or leaves your graveyard
    [/^konrad-event$/, () => ({ event: ['diesOther', 'toGyOther', 'leftGy'], filter: { kind: 'creature', gyMine: true } })],
    // Desecrated Tomb
    // Murktide Regent: "whenever an instant or sorcery card leaves your graveyard"
    [/^a spell or ability you control counters a spell$/, () => ({ event: ['countered'] })],
    [/^one or more cards are put into exile from your library and\/or your graveyard$/, () => ({ event: ['exiledLibGy'], batch: true })],
    // Teval's Judgment: "whenever one or more cards leave your graveyard" (once per batch)
    [/^(?:one or more cards leave|a card leaves) your graveyard$/, (m) => ({ event: ['leftGy'], filter: { gyMine: true }, batch: /one or more/.test(m[0]) })],
    [/^an instant or sorcery card leaves your graveyard$/, () => ({ event: ['leftGy'], filter: { kind: '(?:instant|sorcery)', gyMine: true } })],
    [/^(?:one or more creature cards leave|a creature card leaves) your graveyard$/, (m) => ({ event: ['leftGy'], filter: { kind: 'creature', gyMine: true }, batch: /one or more/.test(m[0]) })],
    [/^you cast a spell$/, () => ({ event: ['cast'], filter: {} })],
    // Leaf-Crowned Visionary: "whenever you cast an Elf spell" (a creature type; changelings count, CR 702.73a)
    [/^you cast an? ([a-z]+) spell$/, (m) => (GROUP_NOT_SUB.has(m[1]) || TYPE_PLURALS.test(m[1] + 's') || /^(?:artifact|enchantment|instant|sorcery|creature|noncreature|land|planeswalker|battle|historic|kicked|aura|equipment|vehicle|legendary|multicolored|colorless|nonartifact|nonlegendary|permanent|nonland|copy|modal|outlaw|party|tribal|kindred|snow|basic|saga|class|room|case|shrine|food|treasure|clue|blood|map|gold|incubator|mana|split|adventure|omen|foretold|plotted|spree|bargained|gift)$/.test(m[1]) ? null : { event: ['cast'], filter: { sub: m[1] } })],
    // Passionate Archaeologist, Prosper: "whenever you cast a spell from exile" (CR 601.2a)
    [/^you cast a spell from (exile|your graveyard)$/, (m) => ({ event: ['cast'], filter: { fromZone: m[1] === 'exile' ? 'exile' : 'graveyard' } })],
    [/^an opponent casts a spell$/, () => ({ event: ['oppCast'], filter: {} })],
    // Talion: the spell's mana value, power or toughness is the number chosen as ~ entered
    [/^an opponent casts a spell with mana-value-power-or-toughness equal to the chosen number$/, () => ({ event: ['oppCast'], filter: { chosenNumAny: true } })],
    [/^an opponent casts a spell from anywhere other than their hand$/, () => ({ event: ['oppCast'], filter: { notHand: true } })],
    // Vega, the Watcher
    [/^you cast a spell from anywhere other than your hand$/, () => ({ event: ['cast'], filter: { notHand: true } })],
    // Esper Sentinel, Monastery Mentor-likes that count spells each turn
    [/^an opponent casts their (first|second) (noncreature )?spell each turn$/, (m) => ({ event: ['oppCast'], filter: Object.assign({ nth: m[1] === 'first' ? 1 : 2 }, m[2] ? { not: 'creature' } : {}) })],
    // Double Vision: "your first instant or sorcery spell each turn"
    [/^you cast your (first|second) instant or sorcery spell each turn$/, (m) => ({ event: ['cast'], filter: { is: ['instant', 'sorcery'], nthIS: m[1] === 'first' ? 1 : 2 } })],
    // Wavebreak Hippocamp: "your first spell during each opponent's turn"
    [/^you cast your first spell during each opponent's turn$/, () => ({ event: ['cast'], filter: { nth: 1, oppTurn: true } })],
    [/^you cast your (first|second) (noncreature )?spell each turn$/, (m) => ({ event: ['cast'], filter: Object.assign({ nth: m[1] === 'first' ? 1 : 2 }, m[2] ? { not: 'creature' } : {}) })],
    [/^a player casts their (first|second) spell each turn$/, (m) => ({ event: ['cast', 'oppCast'], filter: { nth: m[1] === 'first' ? 1 : 2 } })],
    [/^an opponent casts a noncreature spell$/, () => ({ event: ['oppCast'], filter: { not: 'creature' } })],
    // Pollywog Prodigy: "with mana value less than ~'s power" (read when the spell is cast)
    [/^an opponent casts a noncreature spell with mana value less than ~'s power$/, () => ({ event: ['oppCast'], filter: { not: 'creature', mvLtPower: true } })],
    // Up the Beanstalk: "whenever you cast a spell with mana value 5 or greater"
    [/^you cast a colorless spell with mana value (\d+) or greater$/, (m) => ({ event: ['cast'], filter: { is: ['colorless'], mvMin: +m[1] } })],   // Sanctum of Ugin
    [/^(you cast|an opponent casts) a spell with mana value (\d+) or (greater|less)$/, (m) => ({ event: [m[1] === 'you cast' ? 'cast' : 'oppCast'], filter: m[3] === 'greater' ? { mvMin: +m[2] } : { mvMax: +m[2] } })],
    [/^a player casts a spell with mana value (\d+) or less$/, (m) => ({ event: ['cast', 'oppCast'], filter: { mvMax: +m[1] } })],
    [/^a player casts a spell$/, () => ({ event: ['cast', 'oppCast'], filter: {} })],
    // Chalice of the Void: "a player casts a spell with mana value equal to the number of charge counters on ~"
    [/^a player casts a spell with mana value equal to the number of (\w+) counters on ~$/, (m) => ({ event: ['cast', 'oppCast'], filter: { mvEqCounters: m[1] } })],
    // Niv-Mizzet, Parun and friends: "whenever a player casts an instant or sorcery spell" (CR 603.2)
    // Jin-Gitaxias, Progress Tyrant: "an artifact, instant, or sorcery spell"
    [/^(you cast|an opponent casts|a player casts) an? (instant|sorcery|creature|artifact|enchantment|planeswalker) & (instant|sorcery|creature|artifact|enchantment|planeswalker) & (instant|sorcery|creature|artifact|enchantment|planeswalker) spell$/, (m) => ({ event: m[1] === 'you cast' ? ['cast'] : m[1] === 'a player casts' ? ['cast', 'oppCast'] : ['oppCast'], filter: { is: [m[2], m[3], m[4]] } })],
    [/^(you cast|an opponent casts|a player casts) an? (non)?(instant|sorcery|creature|artifact|enchantment|planeswalker)(?: or (instant|sorcery|creature|artifact|enchantment|planeswalker))? spell$/, (m) => {
      const event = m[1] === 'you cast' ? ['cast'] : m[1] === 'a player casts' ? ['cast', 'oppCast'] : ['oppCast'];
      if (m[2]) return m[4] ? null : { event, filter: { not: m[3] } };
      return { event, filter: { is: [m[3]].concat(m[4] ? [m[4]] : []) } };
    }],
    // Bloodline Pretender: "whenever another creature of the chosen type you control enters"
    // Molten Echoes: "a nontoken creature you control of the chosen type enters"
    [/^(another|a) (nontoken )?creature you control of the chosen type enters(?: the battlefield)?$/, (m) => ({ event: ['etbOther'], filter: { kind: 'creature', other: m[1] === 'another', nontoken: !!m[2], ctrl: 'you', chosen: true } })],
    [/^(another|a) (nontoken )?creature of the chosen type (?:you control enters(?: the battlefield)?|enters(?: the battlefield)? under your control)$/, (m) => ({ event: ['etbOther'], filter: { kind: 'creature', other: m[1] === 'another', nontoken: !!m[2], ctrl: 'you', chosen: true } })],
    [/^(another )?(nontoken )?creature you control enters(?: the battlefield)?$/, (m) => ({ event: ['etbOther'], filter: { kind: 'creature', other: !!m[1], nontoken: !!m[2], ctrl: 'you' } })],
    [/^(another|an?) (nontoken )?(?:(white|blue|black|red|green) )?(creature|artifact|enchantment|planeswalker) you control enters(?: the battlefield)?$/, (m) => ({ event: ['etbOther'], filter: Object.assign({ kind: m[4], other: m[1] === 'another', ctrl: 'you' }, m[2] ? { nontoken: true } : {}, m[3] ? { color: m[3] } : {}) })],
    // Chainer, Nightmare Adept: "whenever a nontoken creature enters under your control"
    [/^(another )?(nontoken )?creature enters(?: the battlefield)? under your control$/, (m) => ({ event: ['etbOther'], filter: { kind: 'creature', other: !!m[1], nontoken: !!m[2], ctrl: 'you' } })],
    // Hero's Blade: "whenever a legendary creature enters the battlefield under your control"
    [/^a legendary creature you control enters(?: the battlefield)?$|^a legendary creature enters(?: the battlefield)? under your control$/, () => ({ event: ['etbOther'], filter: { ctrl: 'you', kindAll: ['legendary', 'creature'] } })],
    // Weftstalker Ardent: "whenever another creature or artifact you control enters"
    [/^(another|a|an) (nontoken )?(creature|artifact|enchantment|land|planeswalker) or (creature|artifact|enchantment|land|planeswalker) you control enters(?: the battlefield)?$/, (m) => ({ event: ['etbOther'], filter: { kinds: [m[3], m[4]], other: m[1] === 'another', nontoken: !!m[2], ctrl: 'you' } })],
    // Glaring Fleshraker: "whenever another colorless creature you control enters"
    [/^(another )?(nontoken )?colorless creature you control enters(?: the battlefield)?$/, (m) => ({ event: ['etbOther'], filter: { kind: 'creature', other: !!m[1], nontoken: !!m[2], ctrl: 'you', colorless: true } })],
    [/^(another )?creature enters(?: the battlefield)?(?: under your control)?$/, (m) => ({ event: ['etbOther'], filter: { kind: 'creature', other: !!m[1], ctrl: /your control/.test(m[0]) ? 'you' : null } })],
    [/^(another|a) (nontoken )?(?:nonland )?permanent you control enters(?: the battlefield)?$|^(another|a) (nontoken )?(?:nonland )?permanent enters(?: the battlefield)? under your control$/, (m) => ({ event: ['etbOther'], filter: { kind: /nonland/.test(m[0]) ? '(?:creature|artifact|enchantment|planeswalker|battle)' : null, other: (m[1] || m[3]) === 'another', nontoken: !!(m[2] || m[4]), ctrl: 'you' } })],
    // Amulet of Vigor
    // Simulacrum Synthesizer: "another artifact you control with mana value 3 or greater enters"
    [/^(another|an?) (nontoken )?(artifact|creature|enchantment|permanent) you control with mana value (\d+) or (greater|less) enters(?: the battlefield)?$/, (m) => ({ event: ['etbOther'], filter: Object.assign({ kind: m[3] === 'permanent' ? null : m[3], other: m[1] === 'another', nontoken: !!m[2], ctrl: 'you' }, m[5] === 'greater' ? { mvMin: +m[4] } : { mvMax: +m[4] }) })],
    [/^a permanent you control enters(?: the battlefield)? tapped$/, () => ({ event: ['etbOther'], filter: { ctrl: 'you', tapped: true } })],
    // Mesmeric Orb: any permanent untapping, by any means (CR 701.26)
    [/^a permanent becomes untapped$/, () => ({ event: ['untapped'], filter: {} })],
    [/^~ becomes untapped$/, () => ({ event: ['untapped'], filter: { self: true } })],
    // Thornbite Staff: "whenever a shaman creature enters" (any player's)
    [/^an? ([a-z]+) creature enters(?: the battlefield)?$/, (m) => /^(?:nontoken|token|legendary|white|blue|black|red|green|colorless|multicolored|artifact|enchantment|land|tapped|untapped|attacking|nonland|other|another|snow)$/.test(m[1]) ? null : ({ event: ['etbOther'], filter: { kind: 'creature', sub: m[1], ctrl: null } })],
    // Brainstealer Dragon: "a nonland permanent an opponent owns enters the battlefield under your control"
    [/^a nonland permanent an opponent owns enters(?: the battlefield)? under your control$/, () => ({ event: ['etbOther'], filter: { kind: '(?:creature|artifact|enchantment|planeswalker|battle)', ctrl: 'you', ownedOpp: true } })],
    [/^a land you control enters$|^a land enters(?: the battlefield)? under your control$/, () => ({ event: ['etbOther'], filter: { kind: 'land', ctrl: 'you' } })],
    // Cruel Celebrant: "~ or another creature or planeswalker you control dies"
    [/^~ or another creature or planeswalker( you control)? dies$/, (m) => ({ event: ['dies', 'diesOther'], filter: { kind: '(?:creature|planeswalker)', other: true, ctrl: m[1] ? 'you' : null } })],
    [/^~ or another (nontoken )?creature( you control)? dies$/, (m) => ({ event: ['dies', 'diesOther'], filter: { kind: 'creature', other: true, nontoken: !!m[1], ctrl: m[2] ? 'you' : null } })],
    [/^(?:a|another) creature (?:you control )?with power (\d+) or greater (?:you control )?enters(?: the battlefield)?(?: under your control)?$/, (m) => ({ event: ['etbOther'], filter: { kind: 'creature', ctrl: 'you', powMin: +m[1], other: /another/.test(m[0]) } })],
    [/^(?:a|another) creature (?:you control )?with power (\d+) or less (?:you control )?enters(?: the battlefield)?(?: under your control)?$/, (m) => ({ event: ['etbOther'], filter: { kind: 'creature', ctrl: 'you', powMax: +m[1], other: /another/.test(m[0]) } })],
    [/^~ becomes tapped$/, () => ({ event: ['tapped'] })],
    // Magda, Brazen Outlaw: "whenever a Dwarf you control becomes tapped"
    [/^(?:a|an|another) (nontoken )?([a-z]+) you control becomes tapped$/, (m, x, line) => ({ event: ['tappedOther'], filter: { kind: m[2], nontoken: !!m[1], other: /^another /.test(m[0]), ctrl: 'you' } })],
    // Forbidden Orchard; Mana Reflection-style "whenever you tap a Forest for mana"
    [/^you tap ~ for mana$/, () => ({ event: ['tappedMana'] })],
    [/^(you|a player|an opponent) taps? an? (land|island|forest|swamp|mountain|plains|creature|artifact|permanent) for mana$/, (m) => ({ event: ['tappedManaAny'], filter: Object.assign({ mine: m[1] === 'you', kind: m[2] === 'permanent' ? null : m[2] }, m[1] === 'an opponent' ? { opp: true } : {}) })],
    [/^one or more other creatures die$/, () => ({ event: ['diesOther'], filter: { kind: 'creature', other: true }, batch: true })],
    // Spiteful Banditry: "one or more creatures your opponents control die"
    [/^one or more (nontoken )?creatures (?:your opponents control|an opponent controls) die$/, (m) => ({ event: ['diesOther'], filter: { kind: 'creature', nontoken: !!m[1], ctrl: 'opp' }, batch: true })],
    [/^one or more (other )?(nontoken )?creatures you control die$/, (m) => ({ event: ['diesOther'], filter: { kind: 'creature', other: !!m[1], nontoken: !!m[2], ctrl: 'you' }, batch: true })],
    [/^one or more creatures you control deal combat damage to a player$/, () => ({ event: ['youCombatDamage'] })],
    // Prosperous Thief: "one or more ninja or rogue creatures you control deal combat damage to a player"
    [/^one or more ([a-z]+)(?: or ([a-z]+))? creatures you control deal combat damage to a player$/, (m) => /^(?:artifact|enchantment|legendary|token|nontoken|white|blue|black|red|green|colorless|multicolored|other|attacking|tapped|untapped)$/.test(m[1]) ? null : ({ event: ['youSubCombatDamage'], filter: { subs: [m[1], m[2]].filter(Boolean) } })],
    [/^(?:equipped|enchanted) creature attacks$/, () => ({ event: ['attack'], attached: true })],
    [/^(?:equipped|enchanted) creature deals combat damage to a player(?: or (?:planeswalker|battle))?$/, () => ({ event: ['combatDamagePlayer'], attached: true })],
    // any damage, combat or not (Curiosity, Ophidian Eye)
    [/^(?:equipped|enchanted) creature deals damage to (a player|an opponent)$/, (m) => ({ event: ['dmgPlayer'], attached: true, filter: { opp: m[1] === 'an opponent' } })],
    // Mikaeus, the Unhallowed: "whenever a Human deals damage to you"
    [/^an? ([a-z]+) deals damage to you$/, (m) => /^(?:source|player|permanent|spell|opponent)$/.test(m[1]) ? null : ({ event: ['dmgPlayer'], filter: { toYou: true, srcSub: m[1] } })],
    [/^~ deals damage to (a player|an opponent)$/, (m) => ({ event: ['dmgPlayer'], filter: { opp: m[1] === 'an opponent' } })],
    // Niv-Mizzet, Visionary: "whenever a source you control deals noncombat damage to an opponent"
    [/^a source you control deals (noncombat )?damage to an opponent$/, (m) => ({ event: ['dmgPlayer'], filter: { youCtrl: true, opp: true, noncombat: !!m[1] } })],
    // Spirit Link style: "whenever ~ deals damage" to anything (CR 510.2: combat damage to all its recipients is one event)
    [/^~ deals damage$/, () => ({ event: ['srcDmg'] })],
    [/^(?:equipped|enchanted) creature deals damage$/, () => ({ event: ['srcDmg'], attached: true })],
    [/^(?:equipped|enchanted) creature deals combat damage$/, () => ({ event: ['srcDmg'], attached: true, filter: { combat: true } })],   // Umezawa's Jitte
    [/^~ deals combat damage$/, () => ({ event: ['srcDmg'], filter: { combat: true } })],
    [/^(?:equipped|enchanted) creature dies$/, () => ({ event: ['attachedDies'] })],
    // Grafted Exoskeleton: "whenever ~ becomes unattached from a permanent, sacrifice that permanent"
    [/^~ becomes unattached from a permanent$/, () => ({ event: ['unattached'] })],
    [/^(?:equipped|enchanted) (?:creature|creature or planeswalker|permanent) dies or is put into exile$/, () => ({ event: ['attachedDies', 'attachedExiled'] })],
    [/^the beginning of each opponent's upkeep$/, () => ({ event: ['upkeep'], oppOnly: true, active: true })],
    // Curses: an Aura on a player (CR 303.4)
    [/^the beginning of enchanted player's (upkeep|end step|draw step)$/, (m) => ({ event: [m[1] === 'upkeep' ? 'upkeep' : m[1] === 'draw step' ? 'drawStep' : 'endStep'], cursedActive: true, active: true })],
    [/^enchanted player is attacked$/, () => ({ event: ['youAttack'], filter: { cursed: true } })],
    [/^the beginning of each combat$/, () => ({ event: ['beginCombat'], each: true })],
    [/^the beginning of each player's (upkeep|draw step|end step)$/, (m) => ({ event: [m[1] === 'upkeep' ? 'upkeep' : m[1] === 'draw step' ? 'drawStep' : 'endStep'], each: true, active: true })],
    [/^the beginning of each opponent's (draw step|end step)$/, (m) => ({ event: [m[1] === 'draw step' ? 'drawStep' : 'endStep'], oppOnly: true, active: true })],
    [/^you sacrifice (?:a|an) (clue|food|treasure|blood|artifact|creature|permanent)$/, (m) => ({ event: ['sacrifice'], filter: { mine: true, sacKind: m[1] } })],
    [/^the beginning of (?:each of )?your (?:postcombat|second) main phases?$/, () => ({ event: ['main2'] })],
    // Diregraf Captain: "another zombie you control dies" (a creature type, so only creatures)
    [/^(another|an?) (nontoken )?(?!creature\b|artifact\b|enchantment\b|land\b|planeswalker\b|permanent\b|token\b|nontoken\b|player\b|opponent\b|commander\b|vehicle\b)([a-z]+) you control dies$/, (m) => ({ event: ['diesOther'], filter: { kindAll: ['creature', m[3]], other: m[1] === 'another', nontoken: !!m[2], ctrl: 'you' } })],
    // Nether Traitor: "another creature is put into your graveyard from the battlefield" (a creature you own)
    [/^another creature is put into your graveyard from the battlefield$/, () => ({ event: ['diesOther'], filter: { kind: 'creature', other: true, owned: true } })],
    // Daretti, Scrap Savant's emblem: "whenever an artifact is put into your graveyard from the battlefield" (a permanent you own)
    [/^an? (artifact|enchantment|permanent|nonland permanent) is put into your graveyard from the battlefield$/, (m) => ({ event: ['permToGy'], filter: { kind: m[1] === 'permanent' ? null : m[1] === 'nonland permanent' ? '(?:creature|artifact|enchantment|planeswalker|battle)' : m[1], owned: true } })],
    // Ratadrabik of Urborg: "another legendary creature you control dies"
    [/^(another )?(nontoken )?legendary creature you control dies$/, (m) => ({ event: ['diesOther'], filter: { kindAll: ['legendary', 'creature'], other: !!m[1], nontoken: !!m[2], ctrl: 'you' } })],
    [/^(another )?(nontoken )?creature you control dies$/, (m) => ({ event: ['diesOther'], filter: { kind: 'creature', other: !!m[1], nontoken: !!m[2], ctrl: 'you' } })],
    // Luminous Broodmoth: "a creature you control without flying dies" (as it last existed on the battlefield)
    [/^(another )?(nontoken )?creature you control without (flying|deathtouch|lifelink|trample|haste|reach|vigilance) dies$/, (m) => ({ event: ['diesOther'], filter: { kind: 'creature', other: !!m[1], nontoken: !!m[2], ctrl: 'you', noKw: m[3] } })],
    [/^(another )?(nontoken )?creature dies$/, (m) => ({ event: ['diesOther'], filter: { kind: 'creature', other: !!m[1], nontoken: !!m[2] } })],
    [/^an? attacking creature dies$/, () => ({ event: ['diesOther', 'dies'], filter: { kind: 'creature', attacking: true } })],
    // Massacre Wurm, The Meathook Massacre
    [/^(?:a )?(nontoken )?creature an opponent controls dies$|^(?:a )?(nontoken )?creature your opponents control dies$/, (m) => ({ event: ['diesOther'], filter: { kind: 'creature', ctrl: 'opp', nontoken: !!(m[1] || m[2]) } })],
    // Toxrill, the Corrosive: "whenever a creature you don't control with a slime counter on it dies"
    [/^an? (nontoken )?creature (?:you don't control|an opponent controls)(?: with an? ([+\-]1\/[+\-]1|[a-z]+) counter on it)? dies$/, (m) => ({ event: ['diesOther'], filter: Object.assign({ kind: 'creature', ctrl: 'opp', nontoken: !!m[1] }, m[2] ? { evCounter: m[2] } : {}) })],
    // Mirkwood Bats: creating a token is it entering under your control
    [/^you create or sacrifice a token$/, () => ({ event: ['etbOther', 'sacrifice'], filter: { token: true, ctrl: 'you', mine: true } })],
    [/^you sacrifice a token$/, () => ({ event: ['sacrifice'], filter: { token: true, mine: true } })],
    // Welcoming Vampire
    // Hedge Shredder: "whenever one or more land cards are put into your graveyard from your library"
    [/^one or more (land|creature|artifact|enchantment|instant|sorcery|nonland) cards are put into your graveyard from your library$/, (m) => ({ event: ['libToGy'], filter: { kind: m[1] }, batch: true })],
    // Rosie Cotton: "whenever you create a token" triggers once for each token; "one or more" triggers once for the batch
    // Patrolling Peacemaker: "whenever an opponent commits a crime" (CR 700.13)
    [/^an opponent commits a crime$/, () => ({ event: ['crime'] })],
    // Magda, the Hoardmaster: "whenever you commit a crime"
    [/^you commit a crime$/, () => ({ event: ['crime'], filter: { you: true } })],
    // Prosper, Tome-Bound: "whenever you play a card from exile" (a land played or a spell cast from exile)
    [/^you play a card from exile$/, () => ({ event: ['playedFromExile'], filter: { you: true } })],
    // General Kreat: "whenever one or more goblins you control attack"
    [/^one or more ((?:artifact |enchantment |legendary )?[a-z]+?)s you control attack$/, (m) => m[1] === 'creature' ? ({ event: ['youAttack'], filter: {} }) : /^(?:other creature|token|nontoken creature)$/.test(m[1]) ? null : ({ event: ['youAttack'], filter: { withSub: m[1] } })],
    // Grinding Station: "whenever an artifact enters" (anyone's)
    [/^an? (artifact|enchantment|land|planeswalker) enters$/, (m) => ({ event: ['etbOther'], filter: { kind: m[1], other: false, ctrl: null } })],
    // The Cabbage Merchant: "whenever a creature deals combat damage to you"
    [/^an? creature deals combat damage to you$/, () => ({ event: ['dmgPlayer'], filter: { cbToYou: true } })],
    // Magmakin Artillerist: "whenever you discard one or more cards" (one event for the batch; "that much" is how many)
    [/^you discard one or more cards$/, () => ({ event: ['discardBatch'] })],
    // Bone Miser: "whenever you discard a creature card" / "a noncreature, nonland card"
    [/^you discard (?:a|an) (creature|land|artifact|enchantment|instant|sorcery|nonland|noncreature|noncreature nonland|instant or sorcery) card$/, (m) => ({ event: ['discard'], filter: { dKind: m[1] } })],
    // Tome of Legends: "whenever your commander enters or attacks"
    [/^your commander (enters or attacks|enters|attacks)$/, (m) => ({ event: (/enters/.test(m[1]) ? ['etbOther'] : []).concat(/attacks/.test(m[1]) ? ['attackOther'] : []), filter: { ctrl: 'you', commander: true } })],
    // Junk Winder: "whenever a token you control enters"
    [/^a token you control enters(?: the battlefield)?$|^a token enters(?: the battlefield)? under your control$/, () => ({ event: ['etbOther'], filter: { ctrl: 'you', token: true } })],
    [/^you create a (creature |artifact |nontoken )?token$/, (m) => ({ event: ['etbOther'], filter: Object.assign({ ctrl: 'you', token: true }, m[1] ? { kind: m[1].trim() } : {}) })],
    [/^you create one or more (creature |artifact )?tokens$/, (m) => ({ event: ['etbOther'], filter: Object.assign({ ctrl: 'you', token: true }, m[1] ? { kind: m[1].trim() } : {}), batch: true })],
    [/^one or more (creature |artifact )?tokens (you|your opponents|an opponent) controls? enter(?: the battlefield)?$/, (m) => ({ event: ['etbOther'], filter: Object.assign({ ctrl: m[2] === 'you' ? 'you' : 'opp', token: true }, m[1] ? { kind: m[1].trim() } : {}), batch: true })],
    [/^one or more (other )?creatures (?:you control )?with mana value (\d+) or (less|greater) (?:you control )?enter(?: the battlefield)?(?: under your control)?$/, (m) => ({ event: ['etbOther'], filter: Object.assign({ kind: 'creature', ctrl: 'you', other: !!m[1] }, m[3] === 'less' ? { mvMax: +m[2] } : { mvMin: +m[2] }), batch: true })],
    [/^one or more (other )?creatures (?:you control )?with power (\d+) or less (?:you control )?enter(?: the battlefield)?(?: under your control)?$/, (m) => ({ event: ['etbOther'], filter: { kind: 'creature', ctrl: 'you', other: !!m[1], powMax: +m[2] }, batch: true })],
    [/^you gain life$/, () => ({ event: ['lifeGain'] })],
    // Selfless Squire: "whenever damage that would be dealt to you is prevented" (evAmt: how much)
    [/^damage that would be dealt to you is prevented$/, () => ({ event: ['youPrevented'] })],
    [/^an opponent loses life$/, () => ({ event: ['lifeLoss'], filter: { opp: true } })],
    [/^one or more opponents lose life$/, () => ({ event: ['lifeLoss'], filter: { opp: true } })],   // Emet-Selch (its "do this only once each turn" keeps it to one)
    [/^an opponent loses life for the first time during each of their turns$/, () => ({ event: ['lifeLoss'], filter: { opp: true, firstOwnTurn: true } })],
    [/^you lose life$/, () => ({ event: ['lifeLoss'] })],
    // City of Traitors: playing a land, not other ways of putting one onto the battlefield (CR 305.1)
    [/^you play (a|another) land$/, (m) => ({ event: ['landPlayed'], filter: { other: m[1] === 'another' } })],
    [/^an opponent plays a land$/, () => ({ event: ['landPlayed'], filter: { opp: true } })],
    [/^a player plays a land$/, () => ({ event: ['landPlayed'], filter: { anyP: true } })],   // Horn of Greed
    [/^a player sacrifices (?:a|another) permanent$/, () => ({ event: ['sacrifice'] })],
    // It That Betrays: "whenever an opponent sacrifices a nontoken permanent"
    // Tergrid, God of Fright
    [/^an opponent sacrifices a nontoken permanent or discards a permanent card$/, () => ({ event: ['sacrifice', 'oppDiscard'], filter: { opp: true, nontoken: true, dType: 'permanent' } })],
    [/^an opponent sacrifices a (nontoken )?(permanent|creature|artifact|land|enchantment)$/, (m) => ({ event: ['sacrifice'], filter: Object.assign({ opp: true }, m[1] ? { nontoken: true } : {}, m[2] !== 'permanent' ? { sacKind: m[2] } : {}) })],
    [/^you sacrifice (?:a|another) permanent$/, () => ({ event: ['sacrifice'], filter: { mine: true } })],
    // Reckless Fireweaver, Puresteel Paladin
    [/^(?:an|another) (artifact|enchantment|equipment|aura) you control enters(?: the battlefield)?$|^(?:an|another) (artifact|enchantment|equipment|aura) enters(?: the battlefield)? under your control$/, (m) => ({ event: ['etbOther'], filter: { kind: m[1] || m[2], ctrl: 'you', other: /^another/.test(m[0]) } })],
    // Sram, Senior Edificer
    [/^you cast an aura-equipment-or-vehicle spell$/, () => ({ event: ['cast'], filter: { is: ['aura', 'equipment', 'vehicle'] } })],
    [/^you (?:cycle or )?discard (?:a|one or more|another) cards?$/, () => ({ event: ['discard'] })],
    [/^you cycle (?:a|another) card$/, () => ({ event: ['cycle'] })],
    [/^you choose a creature as your ring-bearer$/, () => ({ event: ['ringBearer'] })],
    // Rings of Brighthearth: mana abilities never use the stack here, so every activation that does counts (CR 605.3)
    // Illusionist's Bracers: "whenever an ability of equipped creature is activated"
    // Runic Armasaur: only abilities that use the stack reach here, so mana abilities never count (CR 605.3b)
    [/^an opponent activates an ability of a (creature|artifact|land|planeswalker) or (creature|artifact|land|planeswalker) that isn't a mana ability$/, (m) => ({ event: ['oppActivate'], filter: { kinds: [m[1], m[2]] } })],
    [/^an opponent activates an ability that isn't a mana ability$/, () => ({ event: ['oppActivate'], filter: {} })],
    [/^an ability of equipped creature is activated$/, () => ({ event: ['activate'], filter: { attachedSrc: true } })],
    [/^you activate an ability(?:, if it isn't a mana ability| that isn't a mana ability)?$/, () => ({ event: ['activate'], filter: { mine: true } })],
    [/^you cycle ~$/, () => ({ event: ['cycleSelf'] })],
    [/^an opponent draws a card$/, () => ({ event: ['oppDraw'] })],
    // Wedding Ring: only an opponent who controls an artifact with this name, during their own turn
    [/^an opponent who controls an artifact named ~ (draws a card|gains life) during their turn$/, (m) => ({ event: [m[1] === 'draws a card' ? 'oppDraw' : 'lifeGain'], filter: { opp: true, oppNamedArt: true, theirTurn: true } })],
    // Waste Not, Megrim-style: what kind of card an opponent discarded
    [/^an opponent discards (?:a|one or more) (creature|land|noncreature nonland|nonland|noncreature)? ?cards?$/, (m) => ({ event: ['oppDiscard'], filter: m[1] ? { dType: m[1] } : {} })],
    [/^the ring tempts you$/, () => ({ event: ['ringTempts'] })],
    [/^you complete a dungeon$/, () => ({ event: ['dungeonDone'] })],
    [/^you manifest dread$/, () => ({ event: ['manifestDread'] })],
    [/^you take the initiative$/, () => ({ event: ['initiativeTaken'] })],
    [/^an opponent searches their library$/, () => ({ event: ['oppSearch'] })],
    [/^an opponent draws their (second|third) card each turn$/, (m) => ({ event: ['oppDraw'], filter: { nth: m[1] === 'second' ? 2 : 3 } })],
    // Charismatic Conqueror (current wording): "an artifact or creature an opponent controls enters untapped"
    [/^an? (artifact|creature|land|enchantment)(?: or (?:an? )?(artifact|creature|land|enchantment))? an opponent controls enters(?: the battlefield)? untapped$/, (m) => ({ event: ['etbOther'], filter: { kinds: [m[1], m[2]].filter(Boolean), ctrl: 'opp', untapped: true } })],
    [/^an? (artifact|creature|land|enchantment)(?: or (?:an? )?(artifact|creature|land|enchantment))? enters(?: the battlefield)? untapped and under an opponent's control$/, (m) => ({ event: ['etbOther'], filter: { kinds: [m[1], m[2]].filter(Boolean), ctrl: 'opp', untapped: true } })],
    [/^(?:a|an) (creature|artifact|land|permanent|nontoken creature) an opponent controls enters(?: the battlefield)?$|^(?:a|an) (creature|artifact|land|permanent) enters(?: the battlefield)? under an opponent's control$/, (m) => ({ event: ['etbOther'], filter: { kind: (m[1] || m[2]).replace(/^nontoken /, '').replace('permanent', ''), nontoken: /nontoken/.test(m[0]), ctrl: 'opp' } })],
    // Dragon Tempest: "a creature you control with flying enters"
    [/^a creature (?:you control )?with (flying|haste|trample|deathtouch|lifelink|vigilance|reach|menace|defender) (?:you control )?enters(?: the battlefield)?$/, (m) => ({ event: ['etbOther'], filter: { kind: 'creature', ctrl: 'you', kw: m[1] } })],
    // "whenever a Dragon you control enters" (a subtype; types have their own patterns above)
    // Righteous Valkyrie: "another angel or cleric you control enters"
    [/^(a|an|another) (?!creature\b|land\b|artifact\b|enchantment\b|planeswalker\b|permanent\b|token\b)([a-z]+) or (?!creature\b|land\b|artifact\b|enchantment\b|planeswalker\b|permanent\b|token\b)([a-z]+) you control enters(?: the battlefield)?$/, (m) => ({ event: ['etbOther'], filter: { kinds: [m[2], m[3]], ctrl: 'you', other: m[1] === 'another' } })],
    [/^(?:a|an|another) (nontoken )?(?!creature\b|land\b|artifact\b|enchantment\b|planeswalker\b|permanent\b|token\b)([a-z]+) you control enters(?: the battlefield)?$/, (m) => ({ event: ['etbOther'], filter: { kind: m[2], nontoken: !!m[1], ctrl: 'you', other: /^another/.test(m[0]) } })],
    // Elvish Warmaster: "whenever one or more other elves you control enter": once for the batch
    [/^one or more (other )?(?!creatures\b|lands\b|artifacts\b|enchantments\b|planeswalkers\b|permanents\b|tokens\b)([a-z]+) you control enter(?: the battlefield)?$/, (m) => {
      const pl = m[2]; const sg = { elves: 'elf', dwarves: 'dwarf', wolves: 'wolf', werewolves: 'werewolf', thieves: 'thief', merfolk: 'merfolk', sphinxes: 'sphinx', foxes: 'fox' }[pl] || (/s$/.test(pl) ? pl.slice(0, -1) : null);
      if (!sg) return null;
      return { event: ['etbOther'], filter: { kind: sg, ctrl: 'you', other: !!m[1] }, batch: true };
    }],
    // Losheel, Clockwork Scholar: "whenever one or more artifact creatures you control enter": once for the batch
    [/^one or more (other )?(nontoken )?(artifact creatures|enchantment creatures|creatures|artifacts|enchantments|planeswalkers|permanents) you control enter(?: the battlefield)?$/, (m) => {
      const ws = m[3] === 'permanents' ? [] : m[3].replace(/s$/, '').split(' ');
      return { event: ['etbOther'], filter: Object.assign({ ctrl: 'you', other: !!m[1] }, m[2] ? { nontoken: true } : {}, ws.length ? { kindAll: ws } : {}), batch: true };
    }],
    // Deep Gnome Terramancer: "whenever one or more lands enter under an opponent's control without being played": once for the batch
    [/^one or more lands enter(?: the battlefield)? under an opponent's control without being played$/, () => ({ event: ['etbOther'], filter: { kind: 'land', ctrl: 'opp', notPlayed: true }, batch: true })],
    [/^you draw a card$/, () => ({ event: ['draw'] })],
    [/^you draw your (second|third|fourth|fifth|sixth|seventh) card each turn$/, (m) => ({ event: ['draw'], filter: { nth: ['second', 'third', 'fourth', 'fifth', 'sixth', 'seventh'].indexOf(m[1]) + 2 } })],
    [/^a player draws a card$/, () => ({ event: ['draw', 'oppDraw'] })],
    [/^you attack$/, () => ({ event: ['youAttack'] })],
    // Vengeful Ancestor: any player's goaded creature
    [/^a goaded creature attacks$/, () => ({ event: ['attackOther'], filter: { goaded: true } })],
    // Breena, the Demagogue: once for each of your opponents attacked (CR 603.2c), with its intervening "if" (CR 603.4)
    [/^a player attacks one of your opponents(, if that opponent has more life than another of your opponents)?$/, (m) => ({ event: ['attacksPlayer'], filter: { opp: true, richer: !!m[1] } })],
    // Firemane Commando: another player attacks with two or more creatures and none of them attacked you
    [/^another player attacks with two or more creatures not you$/, () => ({ event: ['youAttack'], filter: { otherNotYou: true, withMin: 2 } })],
    // Aurelia, the Law Above: "whenever a player attacks with three or more creatures" (any player, you included)
    [/^a player attacks with (two|three|four|five|six) or more creatures$/, (m) => ({ event: ['youAttack'], filter: { anyWithMin: { two: 2, three: 3, four: 4, five: 5, six: 6 }[m[1]] } })],
    // Ainok Strike Leader: "whenever you attack with ~ and/or your commander"
    [/^you attack with ~ and\/or your commander$/, () => ({ event: ['youAttack'], filter: { selfOrCmd: true } })],
    // Twenty-Toed Toad: "whenever you attack with two or more creatures"
    [/^you attack with (two|three|four) or more creatures$/, (m) => ({ event: ['youAttack'], filter: { withMin: { two: 2, three: 3, four: 4 }[m[1]] } })],
    // Horizon Explorer: "whenever you attack a player" (one or more creatures attack a player, not a planeswalker or battle)
    [/^you attack a player$/, () => ({ event: ['youAttack'], filter: { player: true } })],
    // Akiri, Fearless Voyager: "whenever you attack a player with one or more equipped creatures"
    [/^you attack a player with one or more equipped creatures$/, () => ({ event: ['youAttack'], filter: { player: true, equippedAtPlayer: true } })],
    // Anim Pakal: "whenever you attack with one or more non-gnome creatures"
    [/^you attack with one or more non-([a-z]+) creatures$/, (m) => ({ event: ['youAttack'], filter: { nonSub: m[1] } })],
    // Hermes, Overseer of Elpis: "whenever you attack with one or more birds"
    [/^you attack with one or more ([a-z]+?)s$/, (m) => GROUP_NOT_SUB.has(m[1]) || /^(?:creature|artifact|token|permanent|land)$/.test(m[1]) ? null : ({ event: ['youAttack'], filter: { withSub: m[1] } })],
    // Duelist's Heritage: any player's attack
    [/^one or more creatures attack$/, () => ({ event: ['youAttack'], filter: { anyone: true } })],
    [/^~ attacks with another creature with greater power$/, () => ({ event: ['attack'], filter: { withGreater: true } })],
    // Mangara, the Diplomat: "if two or more of those creatures are attacking you and/or planeswalkers you control"
    [/^an opponent attacks you with (two|three) or more creatures$/, (m) => ({ event: ['youAttack'], filter: { opp: true, atMin: m[1] === 'three' ? 3 : 2 } })],
    [/^an opponent attacks (?:you|with creatures)(?:, if (two|three) or more of those creatures are attacking you(?: and\/or planeswalkers you control)?)?$/, (m) => ({ event: ['youAttack'], filter: { opp: true, atMin: m[1] === 'three' ? 3 : m[1] === 'two' ? 2 : 1 } })],
    [/^(another )?creature you control attacks$/, (m) => ({ event: ['attackOther'], filter: { other: !!m[1] } })],
    [/^a creature you control that's enchanted or equipped attacks$/, () => ({ event: ['attackOther'], filter: { enchOrEquip: true } })],   // Reyav, Master Smith
    // Grazilaxx: "whenever a creature you control becomes blocked" (CR 509.1h)
    [/^an? (other )?creature you control becomes blocked$/, (m) => ({ event: ['blockedOther'], filter: { other: !!m[1] } })],
    // Kazuul: "whenever a creature an opponent controls attacks, if you're the defending player" (CR 506.2)
    [/^a creature attacks you or a planeswalker you control$/, () => ({ event: ['attackOther'], filter: { oppAttacker: true, defYou: true } })],   // Revenge of Ravens
    [/^a creature an opponent controls attacks, if you're the defending player$/, () => ({ event: ['attackOther'], filter: { oppAttacker: true, defYou: true } })],
    [/^a creature an opponent controls attacks$/, () => ({ event: ['attackOther'], filter: { oppAttacker: true } })],
    // Kolaghan: "whenever a Dragon you control attacks"
    // Dreadhorde Invasion: "whenever a zombie token you control with power 6 or greater attacks"
    [/^(?:a|an) ([a-z]+) token you control with power (\d+) or greater attacks$/, (m) => ({ event: ['attackOther'], filter: { kind: m[1], token: true, powMin: +m[2] } })],
    [/^(?:a|an|another) (?!creature\b)([a-z]+) you control attacks$/, (m) => ({ event: ['attackOther'], filter: { other: /^another/.test(m[0]), kind: m[1] } })],
    // Kindred Discovery: "whenever a creature you control of the chosen type enters or attacks"
    [/^a creature you control( of the chosen type)? (enters or attacks|enters|attacks)$/, (m) => ({ event: (/enters/.test(m[2]) ? ['etbOther'] : []).concat(/attacks/.test(m[2]) ? ['attackOther'] : []), filter: { kind: 'creature', ctrl: 'you', chosen: !!m[1] } })],
    // Bloodline Pretender: "whenever another creature you control of the chosen type enters"
    [/^another creature you control of the chosen type (enters|attacks)$/, (m) => ({ event: m[1] === 'enters' ? ['etbOther'] : ['attackOther'], filter: { kind: 'creature', ctrl: 'you', chosen: true, other: true } })],
    // Venerated Rotpriest: "whenever a creature you control becomes the target of a spell"
    [/^a creature you control becomes the target of a spell$/, () => ({ event: ['targeted'], filter: { mineCreature: true } })],
    // Goldspan Dragon: "whenever ~ attacks or becomes the target of a spell"
    [/^~ attacks or becomes the target of a spell$/, () => ({ event: ['attack', 'targeted'] })],
    // Giggling Skitterspike: "whenever ~ attacks, blocks, or becomes the target of a spell"
    [/^~ attacks-blocks-or-becomes the target of a spell$/, () => ({ event: ['attack', 'block', 'targeted'] })],
    // valiant (Bloomburrow): "whenever ~ becomes the target of a spell or ability you control for the first time each turn"
    [/^~ becomes the target of a spell or ability you control for the first time each turn$/, () => ({ event: ['targeted'], filter: { ability: true, you: true, firstEachTurn: true } })],
    [/^~ becomes the target of a spell(?: or ability)?(?: an opponent controls)?$/, (m) => ({ event: ['targeted'], filter: { ability: /ability/.test(m[0]), opp: /opponent/.test(m[0]) } })],
    [/^the beginning of your upkeep$/, () => ({ event: ['upkeep'] })],
    [/^the beginning of each upkeep$/, () => ({ event: ['upkeep'], each: true })],
    [/^the beginning of your end step$/, () => ({ event: ['endStep'] })],
    // "the end step" with no owner means every turn's end step (Hellspark Elemental)
    [/^the beginning of each end step$|^the beginning of the end step$/, () => ({ event: ['endStep'], each: true })],
    [/^the beginning of combat on your turn$/, () => ({ event: ['beginCombat'] })],
    [/^the beginning of combat on each opponent's turn$/, () => ({ event: ['beginCombat'], oppOnly: true, active: true })],
    [/^the beginning of each of your main phases$/, () => ({ event: ['main1', 'main2'] })],
    [/^the beginning of your precombat main phase$|^the beginning of your first main phase$/, () => ({ event: ['main1'] })],
    [/^the beginning of your draw step$/, () => ({ event: ['drawStep'] })],
  ];
  function parseTrigger(line) {
    // a list in the condition would split at its first comma: Sram's "an aura, equipment, or vehicle spell"
    const m = /^(when|whenever|at) (.+?), (.+)$/.exec(line.replace(/^whenever ~ attacks, blocks, or becomes the target of a spell, /, 'whenever ~ attacks-blocks-or-becomes the target of a spell, ').replace(/\ban aura, equipment, or vehicle spell\b/, 'an aura-equipment-or-vehicle spell').replace(/\bwith mana value, power, or toughness equal to\b/, 'with mana-value-power-or-toughness equal to').replace(/^whenever another player attacks with two or more creatures, they draw a card if none of those creatures attacked you$/, 'whenever another player attacks with two or more creatures not you, that player draws a card').replace(/^(whenever (?:you cast|an opponent casts|a player casts) an? )(instant|sorcery|creature|artifact|enchantment|planeswalker), (instant|sorcery|creature|artifact|enchantment|planeswalker),? or (instant|sorcery|creature|artifact|enchantment|planeswalker) spell,/, '$1$2 & $3 & $4 spell,').replace(/^whenever another creature dies, or a creature card is put into a graveyard from anywhere other than the battlefield, or a creature card leaves your graveyard, /, 'whenever konrad-event, '));
    if (!m) return null;
    if (/^(?:you tap|a player taps|enchanted land is tapped|a land is tapped|you tap a land) .*for mana$|^a land's ability causes you to add one or more mana of the chosen color$/.test(m[2]) && /^(?:add|its controller adds|that player adds) /.test(m[3])) return { kind: 'trigger', text: line, status: 'none', mana: true };
    let cond = m[2].replace(/^you cast or copy /, 'you cast '), body = m[3], ifClause = null;
    // "draw a card if its power is 3 or greater. otherwise, ..." reads as "if ..., draw a card. otherwise, ..."
    { const tm = /^([^.]+?) if ([^.,]+)\. (otherwise, .+)$/.exec(body); if (tm) body = `if ${tm[2]}, ${tm[1]}. ${tm[3]}`; }
    // Haliya: "draw a card if you've gained 3 or more life this turn" reads as "if ..., draw a card"
    { const tm = /^(draw a card|you draw a card) if (you've gained \d+ or more life this turn)$/.exec(body); if (tm) body = `if ${tm[2]}, ${tm[1]}`; }
    // Breena: the life check is part of what the trigger looks for, and "that attacking player" is the attacker
    { const am = /^if (that opponent has more life than another of your opponents), (.+)$/.exec(body); if (am && /^a player attacks one of your opponents$/.test(cond)) { cond += ', if ' + am[1]; body = am[2].replace(/^that attacking player draws a card and you put /, 'that player draws a card. put '); } }
    // Mangara: the attacker count is part of what the trigger looks for
    { const am = /^if ((?:two|three) or more of those creatures are attacking you(?: and\/or planeswalkers you control)?), (.+)$/.exec(body); if (am && /^an opponent attacks/.test(cond)) { cond += ', if ' + am[1]; body = am[2]; } }
    // Power Fist's granted trigger: "whenever this creature deals combat damage to a player, put that many +1/+1 counters on it" (it = the creature itself)
    if (/^~ /.test(cond) && /^put (?:that many|an?|one|two|three) [a-z+\-\/0-9]+ counters? on it$/.test(body)) body = body.replace(/ on it$/, ' on ~');
    const ifm = /^if (.+?), (.+)$/.exec(body);
    if (ifm) { ifClause = ifm[1]; body = ifm[2]; }
    // Kozilek, the Great Distortion: "if you have fewer than seven cards in hand, draw cards equal to the difference"
    { const hd = ifClause && body === 'draw cards equal to the difference' && new RegExp(`^you have fewer than ${NUM} cards in hand$`).exec(ifClause); if (hd) body = `draw-hand-diff ${num(hd[1])}`; }
    let trig = null;
    for (const [re, fn] of TRIGGERS) { const mm = re.exec(cond); if (mm) { trig = fn(mm); if (trig) break; } }
    // Up the Beanstalk: "when ~ enters and whenever you cast ..." is one ability with two trigger events (CR 603.2)
    if (!trig) { const em = /^~ enters(?: the battlefield)? and whenever (.+)$/.exec(cond); if (em) { let t2 = null; for (const [re, fn] of TRIGGERS) { const mm = re.exec(em[1]); if (mm) { t2 = fn(mm); if (t2) break; } } if (t2 && t2.event && !t2.event.includes('etb')) trig = Object.assign({}, t2, { event: ['etb'].concat(t2.event) }); } }
    if (!trig && /^an? (?=(?:nontoken )?(?:creature|land) )/.test(cond)) { const c2 = cond.replace(/^an? /, ''); for (const [re, fn] of TRIGGERS) { const mm = re.exec(c2); if (mm) { trig = fn(mm); if (trig) break; } } }
    if (!trig) return { kind: 'trigger', text: line, status: 'manual', cond };
    // Rampaging Ferocidon: "whenever another creature enters, ~ deals 1 damage to that creature's controller"
    const hint = trig.event.includes('discardBatch') ? { evAmt: true } : trig.event.includes('etbOther') && /^~ deals \d+ damage to that creature's controller$/.test(body) ? { thatPlayer: 'caster', permCtrl: true } : trig.event.includes('attacksPlayer') ? { thatPlayer: 'caster' } : trig.filter && trig.filter.oppAttacker ? { thatPlayer: 'caster', permCtrl: true } : trig.event.includes('oppUnblockedYou') || (trig.filter && trig.filter.otherNotYou) ? { thatPlayer: 'caster' } : trig.event.includes('untapped') && !(trig.filter && trig.filter.self) ? { thatPlayer: 'caster', permCtrl: true } : trig.event.includes('attachedDies') && !trig.active ? { last: 'ev' } : trig.active ? { thatPlayer: 'caster' } : trig.event.includes('lifeGain') || trig.event.includes('lifeLoss') ? { evAmt: true, thatPlayer: 'caster' } : trig.event.includes('counterAdded') && trig.filter && trig.filter.mine ? { evAmt: true } : trig.event.includes('sacrifice') || trig.event.includes('cardToGy') || ((trig.event.includes('diesOther') || trig.event.includes('etbOther')) && trig.filter && trig.filter.ctrl === 'opp') ? { thatPlayer: 'caster' } : trig.event.includes('landPlayed') && trig.filter && trig.filter.anyP ? { thatPlayer: 'caster' } : trig.event.includes('cast') || trig.event.includes('oppCast') || trig.event.includes('oppDraw') || trig.event.includes('oppDiscard') || trig.event.includes('tappedManaAny') || (trig.event.length === 1 && trig.event[0] === 'targeted') ? { thatPlayer: 'caster' } : trig.event.includes('dealtDmgOther') ? { evAmt: true, evSrc: true, thatPlayer: 'caster', permCtrl: true } : trig.filter && trig.filter.gyOrExile ? { selfMoved: true } : trig.event.includes('dealtDmg') ? { evAmt: true } : trig.event.includes('srcDmg') ? { evAmt: true } : trig.event.includes('combatDamagePlayer') || trig.event.includes('dmgPlayer') ? Object.assign({ thatPlayer: 'damagedPlayer', defending: true, evAmt: true }, trig.anyMine && !trig.batch ? { last: 'ev' } : {}) : trig.event.includes('youCombatDamage') ? { thatPlayer: 'damagedPlayer', defending: true } : trig.event.includes('attack') ? { defending: true } : null;
    const once = /(?:^|\.\s*)this ability triggers only once each turn$/.test(body);
    if (once) body = body.replace(/\.?\s*this ability triggers only once each turn$/, '');
    // "do this only once each turn": the choice is checked as it resolves, so a turn's first yes uses it up
    const doOnce = /\.\s*do this only once each turn$/.test(body);
    if (doOnce) body = body.replace(/\.\s*do this only once each turn$/, '');
    // "when ~ enters, support N" (CR 701.41): a permanent's support counts only other creatures
    body = body.replace(/(^|\.\s)support (one|two|three|four|five|\d)(?=$|\.)/, (m, pre, n) => `${pre}put a +1/+1 counter on each of up to ${({ 1: 'one', 2: 'two', 3: 'three', 4: 'four', 5: 'five' })[n] || n} other target creatures`);
    // "it" and "that creature" in "whenever a creature you control enters/dies/attacks" mean the one that did
    const evHint = (!/^~ /.test(cond) && !trig.attached && trig.event.some(e => e === 'etbOther' || e === 'diesOther' || e === 'permToGy' || e === 'attackOther' || e === 'blockedOther' || e === 'discard' || (e === 'tappedManaAny' && trig.filter && trig.filter.opp) || (e === 'sacrifice' && trig.filter && trig.filter.opp)) && !trig.batch) || (trig.attached && trig.event.includes('attack')) ? { last: 'ev' } : null;   // Genji Glove: "untap it" is the equipped creature that attacked
    let effHint = /^~ /.test(cond) ? Object.assign({ last: 'self' }, hint || {}) : evHint ? Object.assign(evHint, hint || {}) : hint;
    if (trig.event.includes('attachedDies')) effHint = Object.assign({}, effHint || {}, { attachedEv: true });
    if (trig.event.includes('unattached')) effHint = { last: 'ev' };   // Grafted Exoskeleton: "that permanent" is the one it left
    if (trig.event.includes('cast') || trig.event.includes('oppCast')) effHint = Object.assign({}, effHint || {}, { castEv: true });
    if (trig.event.includes('activate')) effHint = Object.assign({}, effHint || {}, { actEv: true });   // "copy that spell": the spell that was cast
    if (trig.batch) effHint = Object.assign({}, effHint || {}, { batchEv: true }, trig.filter && trig.filter.kind ? { batchKind: trig.filter.kind } : {});
    // Ingenious Artillerist: "whenever one or more artifacts you control enter, ~ deals that much damage" (that many objects, CR 603.2c)
    if (trig.batch && trig.event.includes('etbOther')) effHint = Object.assign({}, effHint || {}, { evAmt: true });
    if (trig.filter && trig.filter.toYou) effHint = Object.assign({}, effHint || {}, { last: 'ev' });
    if (trig.event.includes('combatDmgCreature')) effHint = Object.assign({}, effHint || {}, { last: 'ev' });
    if (trig.event.includes('counterAdded') || trig.event.includes('counterPut')) effHint = Object.assign({}, effHint || {}, { evAmt: true });
    if (trig.event.includes('toGraveSelf')) effHint = Object.assign({}, effHint || {}, { selfGy: true });   // Vigor: "it" is the card in the graveyard   // "them": the batch of cards that triggered it
    if (trig.event.includes('tappedOther') && !trig.batch && !(effHint && effHint.last)) effHint = Object.assign({}, effHint || {}, { last: 'ev' });   // Dionus: "untap it" is the creature that became tapped
    if (trig.filter && trig.filter.attached && trig.event.includes('dealtDmgOther')) effHint = Object.assign({}, effHint || {}, { attachedDmg: true, evAmt: true });   // Pain for All: "it deals that much damage"
    if (/^(?:equipped|enchanted) creature attacks$/.test(cond)) effHint = Object.assign({}, effHint || {}, { attachedAtk: true });   // Two-Handed Axe: "its power"
    if (trig.event.includes('youPrevented')) effHint = Object.assign({}, effHint || {}, { evAmt: true });   // Selfless Squire: "that many"
    if (trig.filter && trig.filter.ownedOpp) effHint = Object.assign({}, effHint || {}, { evOwner: true });   // Brainstealer Dragon: "they" is the permanent's owner
    if (trig.event.includes('etb') && trig.event.includes('etbOther') && !trig.batch) effHint = Object.assign({}, effHint || {}, { evOrSelf: true });   // Pantlaza: "that creature" is whichever one entered
    lastTrigHint = effHint;
    const eff = parseEffect(body, null, effHint);
    // Pain for All: "enchanted creature deals damage ... to any other target": other than that creature
    eff.ops.forEach(o => { if (o.op === 'damage' && o.src && o.src.attached && o.to && o.to.t != null && eff.targets[o.to.t] && eff.targets[o.to.t].other) eff.targets[o.to.t].notAttached = true; });
    // Kaldra Compleat: "exile that creature" only while it's still on the battlefield (a creature that died is a new object, CR 400.7)
    if (trig.event.includes('combatDmgCreature')) eff.ops.forEach(o => { if (o.to && o.to.ev) o.onBf = true; });
    // a triggered "add {G}{G}": the table keeps no mana pool, so the trigger tells its controller what to add (CR 605.5b)
    if (eff.status === 'none' && eff.manaOnly && /^add (?:\{[^}]+\})+$/.test(body)) { eff.ops = [{ op: 'manaNote', text: body }]; eff.status = 'auto'; }
    // Klauth: "until end of turn, you don't lose this mana as steps and phases end" goes with the amount told
    if (/you don't lose this mana as steps and phases end/.test(body)) eff.ops.forEach(o => { if (o.op === 'manaAmt') o.keep = true; });
    if (doOnce) { eff.doOnce = true; if (eff.ops.length && eff.ops.every(o => o.optional)) { eff.ops.forEach(o => { delete o.optional; delete o.og; }); eff.optional = true; eff.text = body.replace(/^you may /, ''); } }
    // "if X, do A. otherwise, do B" is one conditional effect, not an intervening "if" (Tribute to the World Tree)
    if (ifClause && eff.unparsed.length === 1 && /^otherwise, /.test(eff.unparsed[0])) {
      const c2 = parseCond(ifClause);
      const h2 = /^~ /.test(cond) ? Object.assign({ last: 'self' }, hint || {}) : evHint ? Object.assign({ last: 'ev' }, hint || {}) : hint ? Object.assign({}, hint) : null;
      const e2 = parseEffect(eff.unparsed[0].replace(/^otherwise, /, ''), null, h2);
      if (c2 && e2.status === 'auto' && !e2.targets.length && eff.ops.length) {
        eff.ops = [{ op: 'if', cond: c2, ops: eff.ops, orElse: e2.ops }]; eff.unparsed = []; eff.status = 'auto'; ifClause = null;
      }
    }
    const out = Object.assign({ kind: 'trigger', text: line, cond, effect: eff, once }, trig);
    // Arclight Phoenix, Bloodghast: a trigger that returns the card from your graveyard works only while it's there (CR 113.6k)
    if (/^(?:you may )?(?:pay \{[^}]+\}(?:\{[^}]+\})*\. if you do, )?return ~ from your graveyard to the battlefield\b/.test(body) && eff.ops.some(o => (o.op === 'reanimate' && o.to && o.to.self) || (o.op === 'ifDo' && (o.then || []).some(q => q.op === 'reanimate' && q.to && q.to.self)))) out.zone = 'graveyard';
    // Thousand-Year Storm: the storm copies already offer new targets
    if (eff.ops.some(o => o.op === 'stormEv')) eff.ops = eff.ops.filter(o => o.op !== 'copyRetarget');
    // Rings of Brighthearth: mana abilities never trigger here, since the table doesn't put them on the stack (CR 605.3)
    if (ifClause === "it isn't a mana ability" && trig.event && trig.event.includes('activate')) ifClause = null;
    // Kazuul: "if you're the defending player" is checked by the attack filter itself (CR 506.2)
    if (/^you're the defending player$/.test(ifClause || '') && trig.filter && trig.filter.oppAttacker) { trig.filter.defYou = true; out.filter = trig.filter; ifClause = null; }
    const ifCond = ifClause ? parseCond(ifClause) : null;
    if (ifCond) { out.ifCond = ifCond; out.status = eff.status; }
    else if (ifClause) { out.ifClause = ifClause; out.status = eff.status === 'auto' ? 'assist' : eff.status; }
    else out.status = eff.status;
    return out;
  }

  function fxFindRoll(ops) { for (const o of ops || []) { if (!o) continue; if (o.op === 'roll') return o; const r = fxFindRoll(o.ops) || fxFindRoll(o.then) || fxFindRoll(o.orElse); if (r) return r; } return null; }
  function fxHasRoll(ops) { return !!fxFindRoll(ops); }
  // ── Activated abilities ─────────────────────────────────
  function parseCost(cost) {
    const c = { tap: false, untap: false, mana: '', sacSelf: false, life: 0, discard: 0, loyalty: null, removeCounters: null, other: [], exileSelf: false };
    const lm = /^([+-]?\d+|[+-]?x)$/.exec(cost.trim());
    if (lm) { c.loyalty = lm[1].toLowerCase() === 'x' || /x/.test(lm[1]) ? 'X' : parseInt(lm[1], 10); return c; }
    cost = cost.replace(/remove \w+ counters? from among (?:other )?[a-z, ]+? you control/, q => q.replace(/, /g, ' ; '));
    // Khalni Heart Expedition: "remove three quest counters from ~ and sacrifice it" (two costs, CR 602.2b)
    cost = cost.replace(/^(remove \w+ [a-z+\-\/0-9]+ counters? from ~) and sacrifice (?:it|~)$/, '$1, sacrifice ~');
    for (let part of cost.split(/,\s*/)) {
      part = part.replace(/ ; /g, ', ');
      part = part.trim();
      if (part === '{t}') c.tap = true;
      else if (part === '{q}') c.untap = true;
      else if (/^(?:pay )?(\{e\})+$/.test(part)) c.energy = (part.match(/\{e\}/g) || []).length;   // energy (CR 107.14)
      else if (/^pay x \{e\}$/.test(part)) c.energy = 'X';   // Chthonian Nightmare: X energy, X chosen as it's activated
      else if (/^(\{[^}]+\})+$/.test(part)) c.mana += part;
      else if (/^sacrifice ~$/.test(part)) c.sacSelf = true;
      // Mount Doom: "sacrifice ~ and a legendary artifact"
      else if (/^sacrifice ~ and (a|an) (legendary [a-z]+|[a-z]+)$/.test(part)) { const r = /^sacrifice ~ and \S+ (.+)$/.exec(part); c.sacSelf = true; c.sac = { kind: r[1], other: true, n: 1 }; }
      else if (/^exile ~ from your graveyard$/.test(part)) c.exileSelf = true;
      // Jarad, Golgari Lich Lord: "sacrifice a swamp and a forest"
      else if (/^sacrifice an? ([a-z]+) and an? ([a-z]+)$/.test(part) && !/\b(?:creatures?|artifacts?|lands?|enchantments?|permanents?)\b.*\band\b.*\b(?:creatures?|artifacts?|lands?|enchantments?|permanents?)\b/.test(part)) { const r = /^sacrifice an? ([a-z]+) and an? ([a-z]+)$/.exec(part); c.sac = { kind: r[1], other: false, n: 1 }; c.sac2 = { kind: r[2], n: 1 }; }
      else if (/^exile ~$/.test(part)) { c.exileSelf = true; c.exileSelfBf = true; }
      // Shigeki, Jukai Visionary: "return ~ to its owner's hand" as part of the cost
      else if (/^return ~ to (?:its owner's|your) hand$/.test(part)) c.bounceSelf = true;
      else if (/^pay (\d+) life$/.test(part)) c.life = +/(\d+)/.exec(part)[1];
      else if (/^discard (a|one|two|three|four|five) cards?$/.test(part)) c.discard = num(/discard (\w+)/.exec(part)[1]);
      else if (/^discard ~$/.test(part)) c.discardSelf = true;
      // Kozilek, the Great Distortion: "discard a card with mana value x" (X is that card's mana value)
      else if (/^discard a card with mana value x$/.test(part)) { c.discard = 1; c.discardMvX = true; }
      // Fauna Shaman, Tortured Existence: "discard a creature card"
      else if (/^discard an? (creature|land|artifact|enchantment|instant|sorcery|planeswalker|nonland|legendary) card$/.test(part)) { c.discard = 1; c.discardKind = /^discard an? (\w+)/.exec(part)[1]; }
      // Mines of Moria: "exile three cards from your graveyard" (CR 118.3)
      else if (/^exile (a|one|two|three|four|five|six|seven|eight) (?:other )?(?:(artifact|creature|land|instant|sorcery|enchantment|instant and\/or sorcery) )?cards? from your graveyard$/.test(part)) { const r = /^exile (\w+) (?:other )?(?:(artifact|creature|land|instant|sorcery|enchantment|instant and\/or sorcery) )?card/.exec(part); c.exileGy = { n: num(r[1]), filter: r[2] || null }; }
      else if (/^pay life equal to the number of colors in your commanders?'? color identity$/.test(part)) c.lifeCmdColors = true;
      // The Soul Stone: "exile a creature you control" as a cost (CR 118.3); it's exiled, not sacrificed
      else if (/^exile (a|an|another) (creature|artifact|enchantment|nontoken creature) you control$/.test(part)) { const r = /^exile (\w+) (.+) you control$/.exec(part); c.sac = { kind: r[2], other: r[1] === 'another', exile: true }; }
      else if (/^sacrifice (a|an|another) ((?:(?:white|blue|black|red|green|nonblack|nonwhite|nonred|nongreen|nonblue) )?[a-z]+|nonland permanent|nontoken creature)$/.test(part) && !/^sacrifice \w+ (this|that|it)$/.test(part)) { const r = /^sacrifice (\w+) (.+)$/.exec(part); c.sac = { kind: r[2], other: r[1] === 'another' }; }
      else if (/^sacrifice (two|three|four|five|six|seven|eight|nine|ten) (other )?(creatures|artifacts|lands|enchantments|permanents|nonland permanents|tokens|nontoken creatures)$/.test(part)) { const r = /^sacrifice (\w+) (other )?(.+)$/.exec(part); c.sac = { kind: r[3].replace(/s$/, ''), other: !!r[2], n: num(r[1]) }; }
      else if (/^sacrifice (two|three|four|five|six|seven|eight|nine|ten) (other )?([a-z]+s)$/.test(part) && !/^sacrifice \w+ (other )?(creatures|artifacts|lands|enchantments|permanents|tokens)$/.test(part)) { const r = /^sacrifice (\w+) (other )?([a-z]+)$/.exec(part); c.sac = { kind: singular(r[3]), other: !!r[2], n: num(r[1]) }; }
      else if (/^sacrifice (an?|another) ([a-z]+) or ([a-z]+)$/.test(part) && !/\b(?:artifacts?|creatures?|enchantments?|lands?)\b/.test(part)) { const r = /^sacrifice (\S+) ([a-z]+) or ([a-z]+)$/.exec(part); c.sac = { kind: r[2] + ' or ' + r[3], other: r[1] === 'another', n: 1 }; }   // Kalitas: "sacrifice another Vampire or Zombie"
      // Multani: "return two lands you control to their owner's hand" (a cost, not a sacrifice)
      // Quirion Ranger: "return a forest you control to its owner's hand"
      else if (/^return (an?|another|one|two|three|four|five) (other )?(lands?|creatures?|artifacts?|enchantments?|permanents?|nonland permanents?|forests?|islands?|swamps?|mountains?|plains) you control to (?:their|its) owner's hand$/.test(part)) { const r = /^return (\S+) (other )?(.+?)s? you control to/.exec(part); if (r[3] === 'plain') r[3] = 'plains'; c.sac = { kind: r[3], other: !!r[2] || r[1] === 'another', n: num(r[1].replace(/^(an?|another)$/, 'one')), bounce: true }; }
      else if (/^sacrifice x (other )?([a-z]+s)$/.test(part)) { const r = /^sacrifice x (other )?([a-z]+)$/.exec(part); c.sac = { kind: singular(r[2]), other: !!r[1], n: 'X' }; }   // Grim Hireling: "sacrifice X Treasures"
      else if (/^sacrifice (an?|another|two|three) (other )?(artifacts?|creatures?|enchantments?|lands?)(?: and\/or | or )(artifacts?|creatures?|enchantments?|lands?)$/.test(part)) { const r = /^sacrifice (\S+) (other )?(\w+?)s?(?: and\/or | or )(\w+?)s?$/.exec(part); c.sac = { kind: r[3] + ' or ' + r[4], other: !!r[2] || r[1] === 'another', n: /^an?$|^another$/.test(r[1]) ? 1 : num(r[1]) }; }
      // The Shire, Springleaf Drum: "tap an untapped creature you control" (summoning sickness doesn't matter, CR 302.6)
      // Halo Fountain: "untap a tapped creature you control", "untap fifteen tapped creatures you control" (CR 118.3)
      else if (new RegExp(`^untap ${NUM} tapped (other )?(creature|artifact|land|permanent)s? you control$`).test(part)) { const r = new RegExp(`^untap ${NUM} tapped (other )?([a-z]+?)s? you control$`).exec(part); const n = num(r[1]); if (typeof n === 'number') c.untapOwn = { n, kind: r[3], other: !!r[2] }; else c.other.push(part); }
      else if (/^tap (an|a|one|two|three|four|five|six|seven|eight|nine|ten|x) untapped (other )?([a-z]+?)s? you control$/.test(part) && !/^tap \w+ untapped (?:other )?(?:~|it)$/.test(part)) { const r = /^tap (\w+) untapped (other )?([a-z]+?)s? you control$/.exec(part); c.tapOwn = { n: r[1] === 'x' ? 'X' : num(r[1]), kind: /(?:el|dwar|wol)ve$/.test(r[3]) ? r[3].replace(/ve$/, 'f') : r[3], other: !!r[2] }; }
      else if (/^put (a|one|two|three) ([+-]1\/[+-]1|\w+) counters? on ~$/.test(part)) { const r = /^put (\w+) (\S+)/.exec(part); c.putCounters = { n: num(r[1]), kind: r[2] }; }
      // Tekuthal, Inquiry Dominus: "remove three counters from among other artifacts, creatures, and planeswalkers you control"
      // Scholar of New Horizons: "remove a counter from a permanent you control" (any kind of counter)
      else if (/^remove (a|one) counters? from an? (permanent|creature|artifact|land) you control$/.test(part)) { const r = /^remove \w+ counters? from an? (\w+) you control$/.exec(part); c.rmAmong = { n: 1, other: false, kinds: [r[1]] }; }
      else if (/^remove (a|one|two|three|four|five) counters? from among (other )?([a-z, ]+?) you control$/.test(part)) { const r = /^remove (\w+) counters? from among (other )?([a-z, ]+?) you control$/.exec(part); c.rmAmong = { n: num(r[1]), other: !!r[2], kinds: r[3].split(/,? and |,? or |, /).map(w => w.trim().replace(/s$/, '')).filter(Boolean) }; }
      else if (new RegExp(`^remove ${NUM} ([+-]1\\/[+-]1|\\w+) counters? from ~$`).test(part)) { const r = /^remove (\w+) (\S+)/.exec(part); c.removeCounters = { n: num(r[1]), kind: r[2] }; }
      else c.other.push(part);
    }
    return c;
  }
  function parseActivated(line) {
    const m = /^((?:\{[^}]+\}|[+-−]?\d+|[+-]?x|[^:"]){1,120}?):\s*(.+)$/.exec(line);
    if (!m) return null;
    const costText = m[1].trim();
    if (/^(choose|when|whenever|at|if|as)\b/.test(costText) || !/(\{|^[+-]?\d+$|^[+-]?x$|sacrifice|discard|pay|remove|exile|tap (?:an|a|one|two|three|four|five|x) untapped|^put (?:a|one|two|three) \S+ counters? on ~$|^return (?:an?|another|one|two|three|four|five) [a-z ]+ you control to (?:their|its) owner's hand$)/.test(costText)) return null;
    const cost = parseCost(costText);
    let body = m[2];
    let limit = null;
    const lim = /\.? activate (?:only as a sorcery|only once each turn|only during your upkeep(?: and only once each turn)?|only during your turn, before attackers are declared|only during your turn|only during combat|only before blockers are declared|only during an opponent's turn|only if .+?|this ability only .+?)$/.exec(body);
    let limitCond = null;
    if (lim) {
      limit = lim[0].replace(/^\.? /, ''); body = body.slice(0, lim.index);
      const li = /^activate only if (.+?)(?: and only (?:as a sorcery|once each turn))?$/.exec(limit);
      if (li) limitCond = parseCond(li[1]) || { text: li[1] };
    }
    let costLess = null;
    const cl = /\.? this ability costs \{(\d+)\} less to activate for each (.+?)$/.exec(body);
    if (cl) { costLess = { n: +cl[1], each: cl[2] }; body = body.slice(0, cl.index); }
    // mana abilities: nothing for the table to do but tap
    // Throne of Eldraine: a spending limit on the mana that pays for this ability is a reminder, since mana is paid by hand here (CR 106.6)
    body = body.replace(/\.? spend only mana of the chosen color to activate this ability$/, '');
    if (/^add (?:one|two|three|four|five) mana of the chosen color(?:\. spend this mana only .+)?$/.test(body)) return { kind: 'mana', text: line, cost, status: 'none' };
    // Twitching Doll: "{T}: Add one mana of any color. Put a nest counter on this creature" (the counter is part of the mana ability, CR 605.3)
    { const rd = /^(add (?:\{[wubrgc]\}|one mana of any color))\. put an? ([a-z]+) counter on ~$/.exec(body); if (rd) return { kind: 'mana', text: line, cost, rider: { counter: rd[2] }, status: 'none' }; }
    if (/^add \{|^add (one|two|three|x) mana|^add mana|^add an amount of|^add (?:two|three|four|five|six|seven|eight|ten) \{[wubrgc]\}(?:\. spend this mana only .+)?$/.test(body)) return { kind: 'mana', text: line, cost, status: 'none' };
    // Feral Hydra: "any player may activate this ability" (CR 602.1): an opponent can activate it too, and controls that ability
    let anyPlayer = false;
    { const ap = /\.? any player may activate this ability$/.exec(body); if (ap) { anyPlayer = true; body = body.slice(0, ap.index); } }
    const eff = parseEffect(body);
    // Talon Gates of Madara: "{1}: put ~ from your hand onto the battlefield" is activated from the hand (CR 602.2)
    if (eff.ops.length === 1 && eff.ops[0].op === 'selfFromHand') cost.fromHand = true;
    if (eff.ops.length === 1 && eff.ops[0].op === 'selfFromCmd') cost.fromCmd = true;
    // Jarad: "return ~ from your graveyard to your hand" is activated from the graveyard (CR 113.6k)
    if (/^return ~ from your graveyard to (?:your hand|the battlefield)/.test(body)) cost.fromGy = true;
    let status = eff.status;
    if (cost.other.length && status === 'auto') status = 'assist';
    if (limitCond && limitCond.text && status === 'auto') status = 'assist';
    const abOut = { kind: cost.loyalty != null ? 'loyalty' : 'activated', text: line, costText, cost, effect: eff, limit, limitCond, limitOnce: /once each turn/.test(limit || ''), limitYourTurn: /during your (?:turn|upkeep)/.test(limit || ''), limitPhase: /during your upkeep/.test(limit || '') ? 'upkeep' : /before attackers are declared/.test(limit || '') ? 'preAttack' : /during combat/.test(limit || '') ? 'combat' : /before blockers are declared/.test(limit || '') ? 'preBlock' : /during an opponent's turn/.test(limit || '') ? 'oppTurn' : null, costLess, status, sorcery: /sorcery/.test(limit || '') || cost.loyalty != null };
    if (anyPlayer) abOut.anyPlayer = true;
    return abOut;
  }

  // ── Static abilities ────────────────────────────────────
  // "enchanted creature loses all abilities and is a green elk creature with base power and toughness 3/3"
  function parseOverlay(line) {
    let m, rest, lose = false;
    const ov = {};
    if (/^enchanted (?:creature|permanent) loses all abilities$/.test(line)) return { loseAll: true };
    // Cursed Role: "enchanted creature is 1/1" sets its base power and toughness (CR 613.4b)
    if ((m = /^enchanted creature (?:is|has base power and toughness) (\d+)\/(\d+)$/.exec(line))) return { pt: [+m[1], +m[2]] };
    if ((m = /^enchanted (?:creature|permanent) loses all abilities and is (an? .+)$/.exec(line))) { lose = true; rest = m[1]; }
    else if ((m = /^enchanted (?:creature|permanent) is (an? .+)$/.exec(line))) rest = m[1];
    else return null;
    const tail = /,? and (?:it )?loses all (?:other )?(?:abilities|card types and abilities)(?:, card types, and creature types)?$/.exec(rest);
    if (tail) { lose = true; rest = rest.slice(0, tail.index); }
    const nm = / named ([a-z][a-z' -]*)$/.exec(rest);
    if (nm) { ov.name = nm[1].replace(/\b[a-z]/g, x => x.toUpperCase()); rest = rest.slice(0, nm.index); }
    const texts = [];
    const hm = /,? and has ([a-z, ]+)$/.exec(rest);
    if (hm) { const kws = kwSplit(hm[1]); if (!kws.length) return null; texts.push(...kws); rest = rest.slice(0, hm.index); }
    const pm = / with base power and toughness (\d+)\/(\d+)$/.exec(rest);
    if (pm) { ov.pt = [+pm[1], +pm[2]]; rest = rest.slice(0, pm.index); }
    const am = / with "([^"]+?),?"$/.exec(rest);
    if (am) { texts.unshift(am[1].replace(/~/g, 'this artifact')); rest = rest.slice(0, am.index); }
    const dm = /^an? ([a-z ]+)$/.exec(rest);
    if (!dm) return null;
    const words = dm[1].split(' ').filter(Boolean);
    const COL = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
    let colors = null;
    while (words.length && (COL[words[0]] || words[0] === 'colorless' || (words[0] === 'and' && colors != null))) { const w = words.shift(); if (w === 'colorless') colors = ''; else if (COL[w]) colors = (colors || '') + COL[w]; }
    if (colors != null) ov.colors = colors;
    if (/^in addition to/.test(words.join(' '))) return null;
    const CT = ['artifact', 'creature', 'land', 'enchantment', 'planeswalker'];
    const cap = (w) => w[0].toUpperCase() + w.slice(1);
    const types = words.filter(w => CT.includes(w)), subs = words.filter(w => !CT.includes(w)).map(cap);
    if (!types.length && !subs.length) return null;
    if (types.length) {
      // card types are written in the usual order on a type line
      const order = ['artifact', 'enchantment', 'land', 'planeswalker', 'creature'];
      ov.typeLine = types.sort((a, b) => order.indexOf(a) - order.indexOf(b)).map(cap).join(' ') + (subs.length ? ' — ' + subs.join(' ') : '');
      // a land given a basic land type loses its other abilities and taps for that color (CR 305.7)
      const BASIC = { Plains: 'W', Island: 'U', Swamp: 'B', Mountain: 'R', Forest: 'G' };
      const b = subs.filter(x => BASIC[x]);
      if (types.includes('land') && b.length) { lose = true; texts.unshift(...b.map(x => `{t}: add {${BASIC[x].toLowerCase()}}`)); }
      if (!types.includes('creature')) delete ov.pt;
    } else ov.subtypes = subs.join(' ');
    if (lose) ov.loseAll = true;
    if (texts.length) ov.text = texts.join('\n');
    if (!ov.loseAll && !ov.typeLine && !ov.subtypes) return null;
    return ov;
  }
  function parseStatic(line) {
    // Hexing Squelcher: 'other creatures you control have "ward—pay 2 life."' grants a plain keyword
    const qk = / ha(?:ve|s) "([^"]+?)\.?"$/.exec(line);
    if (qk && keywordOf(qk[1])) line = line.slice(0, qk.index) + (/ has "/.test(qk[0]) ? ' has ' : ' have ') + qk[1];
    // Sting, the Glinting Dagger: "equipped creature has first strike as long as it's blocking or blocked by a goblin or orc"
    { const m = /^(?:enchanted|equipped) creature has ([a-z ]+?) as long as it's blocking or blocked by an? ([a-z]+)(?: or (?:an? )?([a-z]+))?$/.exec(line); if (m) { const kws = kwSplit(m[1]); return { kind: 'static', text: line, buff: { who: 'attached', p: 0, t: 0, kws, vsSub: [m[2], m[3]].filter(Boolean) }, status: kws.length ? 'auto' : 'manual' }; } }
    // "as long as X, Y", "Y as long as X", "during your turn, Y" (CR 611.3a): Y applies only while X is true
    // Paradise Druid: "~ has hexproof as long as it's untapped" reads as "as long as ~ is untapped, ~ has hexproof"
    { const lt = /^(~ (?:has|gets) .+?) as long as it's (untapped|tapped)$/.exec(line); if (lt) line = `as long as ~ is ${lt[2]}, ${lt[1]}`; }
    // "~ has first strike during your turn" (Razorkin Needlehead) reads the same as "during your turn, ~ has first strike"
    const dyt = /^(.+?) during (your|each opponent's|an opponent's) turn$/.exec(line);
    if (dyt && /^(?:~|creatures you control|other creatures you control|[a-z ]+ you control) (?:has|have|gets?) /.test(dyt[1])) line = (dyt[2] === 'your' ? 'during your turn, ' : "as long as it's not your turn, ") + dyt[1];
    // Duskshell Crawler, Abzan Falconer: "each creature you control with a +1/+1 counter on it has trample"
    { const ec = /^each (creature|permanent) you control with (a|an|one or more) ((?:\+1\/\+1|-1\/-1|[a-z]+) )?counters? on it (has|gets) (.+)$/.exec(line); if (ec && ec[3]) line = `${ec[1]}s you control with ${ec[2]} ${ec[3] || ''}counter on them ${ec[4] === 'has' ? 'have' : 'get'} ${ec[5]}`; }
    // Topiary Stomper: "~ can't attack or block unless you control seven or more lands" (CR 508.1c, 509.1b)
    { const ul = new RegExp(`^(~ can't (?:attack or block|attack|block)) unless you control ${NUM} or more (lands|creatures|artifacts|enchantments|permanents)$`).exec(line); if (ul && typeof num(ul[2]) === 'number' && num(ul[2]) > 0) line = `as long as you control ${num(ul[2]) - 1} or fewer ${ul[3]}, ${ul[1]}`; }
    // Wayward Swordtooth: "~ can't attack or block unless you have the city's blessing"
    { const ub = /^(~ can't (?:attack or block|attack|block)) unless you have the city's blessing$/.exec(line); if (ub) line = "as long as you don't have the city's blessing, " + ub[1]; }
    let cm = /^as long as (.+?), (.+)$/.exec(line) || /^during your turn, (.+)$/.exec(line) || /^(.+) as long as (.+)$/.exec(line);
    if (cm && !/^(?:as long as|during your turn)/.test(cm[2] || '')) {
      let condText, rest;
      if (/^as long as /.test(line)) { condText = cm[1]; rest = cm[2]; }
      else if (/^during your turn, /.test(line)) { condText = "it's your turn"; rest = cm[1]; }
      else { rest = cm[1]; condText = cm[2]; }
      // Primordial Hydra: "~ has trample as long as it has ten or more +1/+1 counters on it": "it" is ~ itself
      if (/^~ /.test(rest)) condText = condText.replace(/^it (has|is) /, '~ $1 ');
      // Voice of the Blessed: "as long as ~ has four or more +1/+1 counters on it, it has flying and vigilance": "it" is ~ itself
      else if (/^~ (?:has|is) /.test(condText) && /^it (?:has|gets) /.test(rest)) rest = rest.replace(/^it /, '~ ');
      const cond = parseCond(condText);
      const inner = cond && rest && !/ as long as /.test(rest) ? parseStatic(rest) : null;
      if (inner && inner.status === 'auto' && !inner.cond) return Object.assign({}, inner, { text: line, cond });
      // a mana ability granted only some of the time is still tapped by hand at this table: nothing to run
      if (inner && inner.status === 'none' && !inner.cond && /\{t\}: add /.test(rest)) return Object.assign({}, inner, { text: line });
    }
    return parseStatic0(line);
  }
  // "gets +1/+1 and has flying", 'has "whenever this creature ..."', 'has "{1}{U}: exile this creature ..."' (CR 113.1a)
  function grantedBuff(rest, who) {
    const KWS = 'flying|reach|deathtouch|lifelink|vigilance|haste|first strike|double strike|trample|indestructible|menace|hexproof|shroud';
    const m = /^(?:gets ([+-]\d+)\/([+-]\d+)(?: and has (.+)|$)|has (.+))$/.exec(rest);
    if (!m) return null;
    const p = m[1] ? +m[1] : 0, t = m[2] ? +m[2] : 0;
    const has = m[3] || m[4] || '';
    if (!has) return { who, p, t, kws: [] };
    // Thornbite Staff: 'has "{2}, {t}: ..." and "whenever a creature dies, untap ~."' grants two abilities
    { const q2 = /^"([^"]+?)\.?" and "([^"]+?)\.?"$/.exec(has);
      if (q2) { const trigs = [], acts = [];
        for (const txt of [q2[1], q2[2]]) { const qa = analyze({ name: 'Granted', typeLine: 'Creature', oracle: txt + '.' }); if (!qa || qa.statics.length || qa.keywords.length) return null;
          if (qa.triggers.length === 1 && !qa.activated.length && qa.triggers[0].status === 'auto') trigs.push(qa.triggers[0]); else if (qa.activated.length === 1 && !qa.triggers.length && qa.activated[0].status === 'auto') acts.push(qa.activated[0]); else return null; }
        return Object.assign({ who, p, t, kws: [] }, trigs.length ? { trigs } : {}, acts.length ? { acts } : {}); } }
    const q = /^(?:(.+?),? and )?"([^"]+?)\.?"$/.exec(has);
    if (q) {
      const kws = q[1] ? kwSplit(q[1]) : [];
      if (q[1] && !kws.length) return null;
      const qa = analyze({ name: 'Granted', typeLine: 'Creature', oracle: q[2] + '.' });
      if (!qa || qa.statics.length || qa.keywords.length) return null;
      if (qa.triggers.length === 1 && !qa.activated.length && qa.triggers[0].status === 'auto') return { who, p, t, kws, trigs: [qa.triggers[0]] };
      if (qa.activated.length === 1 && !qa.triggers.length && qa.activated[0].status === 'auto') return { who, p, t, kws, acts: [qa.activated[0]] };
      return null;
    }
    // Eldrazi Conscription: "has trample and annihilator 2" (CR 702.86)
    { const an = /^(?:(.+?),? and )?annihilator (\d+)$/.exec(has);
      if (an) { const kws = an[1] ? kwSplit(an[1]) : []; if (an[1] && !kws.length) return null;
        return { who, p, t, kws, trigs: [{ kind: 'trigger', text: 'annihilator ' + an[2], cond: '~ attacks', event: ['attack'], effect: { targets: [], ops: [{ op: 'sacrifice', who: { defending: true }, amt: { n: +an[2] }, kind: 'permanent' }], unparsed: [], status: 'auto' }, once: false, status: 'auto', keyword: true }] }; } }
    if (!new RegExp(`^(?:${KWS})(?:(?:, | and |, and )(?:${KWS}))*$`).test(has)) return null;
    return { who, p, t, kws: kwSplit(has) };
  }
  function parseStatic0(line) {
    let m;
    // Bootleggers' Stash: 'lands you control have "{t}: create a treasure token."' grants a (non-mana) activated ability to each (CR 613.1f)
    if ((m = /^(other )?(lands|creatures|artifacts|enchantments|permanents) you control have ("\{.+")$/.exec(line))) {
      const g = grantedBuff('has ' + m[3], 'mine');
      if (g && g.acts && !g.kws.length && g.acts.every(ab => ab.kind !== 'mana' && ab.kind !== 'loyalty')) return { kind: 'static', text: line, grantActs: { kind: m[2].replace(/s$/, ''), other: !!m[1], acts: g.acts }, status: 'auto' };
    }
    // Zombie Master: 'other zombies have "{b}: regenerate ~."' (every Zombie on the battlefield, whoever controls it; CR 613.1f)
    if ((m = /^other ([a-z]+?)s have ("\{.+")$/.exec(line)) && !/^(?:creature|land|artifact|enchantment|permanent)$/.test(m[1])) {
      const g = grantedBuff('has ' + m[2], 'mine');
      if (g && g.acts && !g.kws.length && g.acts.every(ab => ab.kind !== 'mana' && ab.kind !== 'loyalty')) return { kind: 'static', text: line, grantActs: { kind: m[1], other: true, any: true, acts: g.acts }, status: 'auto' };
    }
    // Zombie Master: "other zombie creatures have swampwalk" (all of them, not only yours)
    if ((m = /^other ([a-z]+) creatures have ([a-z ,]+)$/.exec(line)) && !/^(?:attacking|blocking|tapped|untapped|nontoken|token|legendary|white|blue|black|red|green|colorless|multicolored)$/.test(m[1])) { const kws = kwSplit(m[2]); if (kws.length) return { kind: 'static', text: line, buff: { who: 'all', other: true, subtype: m[1], p: 0, t: 0, kws }, status: 'auto' }; }
    // Passionate Archaeologist, Fervent Champion's kin: 'creatures you control have "whenever ..."' grants a triggered ability to each (CR 613.1f)
    if ((m = /^(other )?(creatures you control|commander creatures you own) (gets? [+-]\d+\/[+-]\d+ and ha(?:s|ve) |ha(?:s|ve) )(".+")$/.exec(line))) {
      const g = grantedBuff(m[3].replace(/^get /, 'gets ').replace(/have $/, 'has ') + m[4], 'mine');
      // a trigger on leaving the battlefield needs the granted ability remembered after it left (CR 603.10a): left by hand for now
      if (g && g.trigs && !g.trigs.some(tr => (tr.event || []).some(e => /dies|leave|ltb/i.test(e)))) { if (m[2] === 'commander creatures you own') { g.who = 'any'; g.ownCommander = true; } g.other = !!m[1]; return { kind: 'static', text: line, buff: g, status: 'auto' }; }
    }
    // deck-building rules only, nothing happens at the table (CR 702.124, 702.124j)
    if (/^(?:choose a background|friends forever|doctor's companion|~ can be your commander)$/.test(line)) return { kind: 'static', text: line, status: 'none' };
    // companion (CR 702.139): a deck-building condition, met or not before the game starts, like the companion keyword itself
    if (/^companion — .+$/.test(line)) return { kind: 'static', text: line, status: 'none' };
    // Relentless Rats, Nazgûl: a deck-building rule (CR 100.2a), nothing happens in the game
    if (/^a deck can have (?:any number of|up to [a-z]+) cards named ~$/.test(line)) return { kind: 'static', text: line, status: 'none' };
    // "~ has haste", "~ gets +2/+2 and has flying": used with "as long as" (CR 611.3a)
    { const KWS = 'flying|reach|deathtouch|lifelink|vigilance|haste|first strike|double strike|trample|indestructible|menace|hexproof|shroud';
      const kwl = `(?:${KWS})(?:(?:, | and |, and )(?:${KWS}))*`;
      let mm;
      // Dragon's Rage Channeler: "~ gets +2/+2, has flying, and attacks each combat if able"
      if ((mm = new RegExp(`^~ (?:gets ([+-]\\d+)/([+-]\\d+)(?:,? and has (${kwl})|, has (${kwl}),)?|has (${kwl}))( and attacks each combat if able)?$`).exec(line))) {
        const kws = (mm[3] || mm[4] || mm[5] || '').split(/, and |, | and /).filter(Boolean);
        return { kind: 'static', text: line, self: Object.assign({ p: mm[1] ? +mm[1] : 0, t: mm[2] ? +mm[2] : 0, kws }, mm[6] ? { mustAttack: true } : {}), status: 'auto' };
      }
    }
    // Propaganda, Ghostly Prison (CR 508.1h)
    if ((m = /^creatures can't attack you(?: or planeswalkers you control)? unless their controller pays \{(\d+)\} for each (?:creature they control that's attacking you|of those creatures)$/.exec(line))) return { kind: 'static', text: line, attackTax: +m[1], status: 'auto' };
    // Archangel of Tithes, Ghostly Prison's blocking twin: a tax on each blocker (CR 509.1d)
    if ((m = /^creatures can't block unless their controller pays \{(\d+)\} for each (?:of those creatures|creature they control that's blocking)$/.exec(line))) return { kind: 'static', text: line, blockTax: +m[1], status: 'auto' };
    // Platinum Angel, Lich's Mastery, Abyssal Persecutor (CR 104.3, 104.2)
    if ((m = /^you can't lose the game(?: and your opponents can't win the game)?$/.exec(line))) return { kind: 'static', text: line, cantLose: true, oppCantWin: /opponents can't win/.test(line), status: 'auto' };
    if (/^your opponents can't win the game$/.test(line)) return { kind: 'static', text: line, oppCantWin: true, status: 'auto' };
    if (/^your opponents can't lose the game$/.test(line)) return { kind: 'static', text: line, oppCantLose: true, status: 'auto' };
    // Norn's Annex: a Phyrexian tax ({w/p} is paid with {w} or 2 life) for each attacker
    if ((m = /^creatures can't attack you(?: or planeswalkers you control)? unless their controller pays \{([wubrg])\/p\} for each (?:creature they control that's attacking you|of those creatures)$/.exec(line))) return { kind: 'static', text: line, attackTaxPhy: m[1].toUpperCase(), status: 'auto' };
    // Mox Diamond (CR 614.1c)
    if (/^if ~ would enter(?: the battlefield)?, you may discard a land card instead\. if you do, put ~ onto the battlefield\. if you don't, put it into its owner's graveyard$/.test(line)) return { kind: 'static', text: line, moxDiamond: true, status: 'auto' };
    // Fierce Guardianship, Deflecting Swat: free when you control a commander (mana is paid by hand)
    if (/^if you control a commander, you may cast (?:~|this spell) without paying its mana cost$/.test(line)) return { kind: 'static', text: line, freeIfCommander: true, status: 'none' };
    // Exploration Broodship: "once during each of your turns, you may cast a permanent spell from your graveyard by sacrificing a land in addition to paying its other costs"
    // Lurrus of the Dream-Den: "once during each of your turns, you may cast a permanent spell with mana value 2 or less from your graveyard"
    if ((m = /^once during each of your turns, you may cast a permanent spell with mana value (\d+) or less from your graveyard$/.exec(line))) return { kind: 'static', text: line, gyPermMvMax: +m[1], status: 'auto' };
    if (/^once during each of your turns, you may cast a permanent spell from your graveyard by sacrificing a land in addition to paying its other costs$/.test(line)) return { kind: 'static', text: line, gyPermSacLand: true, status: 'auto' };
    // Agatha's Soul Cauldron: creatures with +1/+1 counters share the exiled creature cards' activated abilities; mana of any color is paid by hand
    if (/^creatures you control with \+1\/\+1 counters on them have all activated abilities of all creature cards exiled with ~$/.test(line)) return { kind: 'static', text: line, grantActsExiled: { counter: '+1/+1' }, status: 'auto' };
    // Hazel's Brewmaster: "foods you control have all activated abilities of all creature cards exiled with ~"
    if (/^foods you control have all activated abilities of all creature cards exiled with ~$/.test(line)) return { kind: 'static', text: line, grantActsExiled: { sub: 'food' }, status: 'auto' };
    if (/^you may spend mana as though it were mana of any color to activate abilities of creatures you control$/.test(line)) return { kind: 'static', text: line, anyColorActs: true, status: 'none' };
    // Valgavoth, Terror Eater: an opponent's card that you didn't control is exiled instead, and you may play it during your turn for life (CR 614.1a, 607.2a, 118.9)
    if (/^if a card you didn't control would be put into an opponent's graveyard from anywhere, exile it instead$/.test(line)) return { kind: 'static', text: line, valgaExile: true, status: 'auto' };
    if (/^during your turn, you may play cards exiled with ~\. if you cast a spell this way, pay life equal to its mana value rather than pay its mana cost$/.test(line)) return { kind: 'static', text: line, playExiledWith: { yourTurn: true, life: true }, status: 'auto' };
    // Rest in Peace, Leyline of the Void, Dauthi Voidwalker: a replacement effect on the way to a graveyard (CR 614.1a)
    if ((m = /^if a card(?: or token)? would be put into (a|an opponent's) graveyard from anywhere, (?:exile it instead|instead exile it with a void counter on it)$/.exec(line))) return { kind: 'static', text: line, graveExile: { who: m[1] === 'a' ? 'all' : 'opp', counter: /void counter/.test(line) ? 'void' : null }, status: 'auto' };
    // The Darkness Crystal, Kalitas: an opponent's nontoken creature is exiled instead of dying (CR 614.1a), so it never dies
    // Teferi, Master of Time: loyalty abilities at instant speed on any player's turn (CR 606.3)
    if (/^you may activate loyalty abilities of ~ on any player's turn any time you could cast an instant$/.test(line)) return { kind: 'static', text: line, self: { loyaltyInstant: true }, status: 'auto' };
    // Liesa, Forgotten Archangel: any creature an opponent controls, tokens too (CR 614.1a)
    if (/^if a creature an opponent controls would die, exile it instead$/.test(line)) return { kind: 'static', text: line, oppDieExile: { gain: 0, zombie: false, tokens: true }, status: 'auto' };
    if ((m = /^if a nontoken creature an opponent controls would die, instead exile (?:it|that card)(?: and you gain (\d+) life| and create a tapped 2\/2 black zombie creature token)$/.exec(line))) return { kind: 'static', text: line, oppDieExile: { gain: m[1] ? +m[1] : 0, zombie: /zombie/.test(line) }, status: 'auto' };
    // the Leylines (CR 103.6a)
    if (/^if ~ is in your opening hand, you may begin the game with it on the battlefield$/.test(line)) return { kind: 'static', text: line, leyline: true, status: 'auto' };
    // Gemstone Caverns (CR 103.6b): only a player who isn't starting, and it costs a card from hand
    if (/^if ~ is in your opening hand and you're not the starting player, you may begin the game with ~ on the battlefield with a luck counter on it\. if you do, exile a card from your hand$/.test(line)) return { kind: 'static', text: line, leyline: true, notFirst: true, luck: true, gemExile: true, status: 'auto' };
    // Leyline of Sanctity, True Believer (CR 702.11c)
    if ((m = /^you have (hexproof|shroud)$/.exec(line))) return { kind: 'static', text: line, playerHexproof: m[1], status: 'auto' };
    // Shalai, Voice of Plenty: the player, their planeswalkers and their other creatures
    if ((m = /^you, planeswalkers you control, and other creatures you control have (hexproof|shroud)$/.exec(line))) return { kind: 'static', text: line, playerHexproof: m[1], buff: { who: 'mine', other: true, p: 0, t: 0, kws: [m[1]], perms: true, subtype: 'creature|planeswalker' }, status: 'auto' };
    // Necropotence
    if (/^skip your draw step$/.test(line)) return { kind: 'static', text: line, skipDraw: true, status: 'auto' };
    // Grafdigger's Cage
    if (/^creature cards in graveyards and libraries can't enter(?: the battlefield)?$/.test(line)) return { kind: 'static', text: line, cageEnter: true, status: 'auto' };
    if (/^players can't cast spells from graveyards or libraries$/.test(line)) return { kind: 'static', text: line, cageCast: true, status: 'auto' };
    if (/^~ enters(?: the battlefield)? tapped$/.test(line)) return { kind: 'static', text: line, entersTapped: true, status: 'auto' };
    // prepare (Secrets of Strixhaven): "this creature enters prepared"; while prepared, its controller may cast a copy of its prepare spell
    if (/^~ enters prepared$/.test(line)) return { kind: 'static', text: line, entersPrepared: true, status: 'auto' };
    if ((m = /^as ~ enters(?: the battlefield)?, you may pay (\d) life\. if you don't, (?:it|~) enters(?: the battlefield)? tapped$/.exec(line))) return { kind: 'static', text: line, entersTapped: 'shock', shockLife: +m[1], status: 'auto' };
    if ((m = /^as ~ enters(?: the battlefield)?, you may reveal an? (\w+)(?: or (\w+))? card from your hand\. if you don't, (?:it|~) enters(?: the battlefield)? tapped$/.exec(line))) return { kind: 'static', text: line, entersTapped: { reveal: [m[1], m[2]].filter(Boolean) }, status: 'auto' };
    if ((m = /^((?:artifacts|creatures|lands|nonbasic lands|permanents)(?:(?:,| and|, and) (?:artifacts|creatures|lands|nonbasic lands))*) your opponents control enter(?: the battlefield)? tapped$/.exec(line))) return { kind: 'static', text: line, oppEnterTapped: m[1].split(/,? and |, /).map(w => w.trim().replace(/s$/, '')), status: 'auto' };
    // Roaming Throne: it's the chosen type too, and that type's creature triggers happen twice (CR 603.2d)
    // Multiversal Passage: "as this land enters, choose a basic land type. then you may pay 2 life. if you don't, it enters tapped"
    if ((m = /^as ~ enters(?: the battlefield)?, choose a basic land type\. then you may pay (\d) life\. if you don't, (?:it|~) enters(?: the battlefield)? tapped$/.exec(line))) return { kind: 'static', text: line, chooseOnEnter: 'basic land type', entersTapped: 'shock', shockLife: +m[1], status: 'auto' };
    if (/^~ is the chosen type$/.test(line)) return { kind: 'static', text: line, selfChosenType: true, status: 'auto' };
    if (/^~ is the chosen type in addition to its other types$/.test(line)) return { kind: 'static', text: line, selfChosenType: true, status: 'auto' };
    if (/^if a triggered ability of (?:a|another) creature you control of the chosen type triggers, (?:it|that ability) triggers an additional time$/.test(line)) return { kind: 'static', text: line, trigDoubleChosen: true, status: 'auto' };
    // Torpor Orb, Hushbringer, Elesh Norn: entering doesn't cause abilities to trigger (CR 603.2g)
    if ((m = /^(creatures|permanents|creatures entering the battlefield or dying|creatures entering or dying) (?:entering(?: the battlefield)? )?(?:and dying )?don't cause abilities(?: of permanents your opponents control)? to trigger$/.exec(line))) return { kind: 'static', text: line, etbNoTrig: { who: / of permanents your opponents control /.test(line) ? 'opp' : 'all', creatures: /^creatures/.test(m[1]), dying: /dying/.test(line) }, status: 'auto' };
    if (/^if an? (artifact or creature|permanent) entering(?: the battlefield)? causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time$/.test(line)) return { kind: 'static', text: line, repl: { etbDouble: /permanent entering/.test(line) ? 'permanent' : 'artifact or creature' }, status: 'auto' };
    if (/^if you would create a clue, food, or treasure token, instead create one of each$/.test(line)) return { kind: 'static', text: line, repl: { manufactor: true }, status: 'auto' };
    if (/^untap all permanents you control during each other player's untap step$/.test(line)) return { kind: 'static', text: line, seedborn: true, status: 'auto' };
    // Unwinding Clock, Quest for Renewal-style: only one kind untaps
    if ((m = /^untap all (artifacts|creatures|lands) you control during each other player's untap step$/.exec(line))) return { kind: 'static', text: line, seedborn: m[1].replace(/s$/, ''), status: 'auto' };
    // Murkfiend Liege: "untap all green and/or blue creatures you control during each other player's untap step"
    if ((m = /^untap all (white|blue|black|red|green) and\/or (white|blue|black|red|green) creatures you control during each other player's untap step$/.exec(line))) return { kind: 'static', text: line, seedborn: 'creature', seedCols: COLORS[m[1]] + COLORS[m[2]], status: 'auto' };
    // Knight of Meadowgrain-style "as ~ enters, choose a color. ~ has protection from the chosen color" (CR 702.16)
    if (line === '~ has protection from the chosen color') return { kind: 'static', text: line, protChosenColor: true, status: 'auto' };
    // Serra's Emissary: "you have protection from the chosen card type", "creatures you control have protection from the chosen card type" (CR 702.16)
    if (line === 'you have protection from the chosen card type') return { kind: 'static', text: line, protChosenTypeYou: true, status: 'auto' };
    if (line === 'you and creatures you control have protection from the chosen card type') return { kind: 'static', text: line, protChosenTypeYou: true, protChosenTypeMine: true, status: 'auto' };
    if (line === 'creatures you control have protection from the chosen card type') return { kind: 'static', text: line, protChosenTypeMine: true, status: 'auto' };
    // Heraldic Banner, Caged Sun: "creatures you control of the chosen color get +1/+0"
    if ((m = /^(other )?creatures you control of the chosen color get \+(\d+)\/\+(\d+)(?: and have (.+))?$/.exec(line))) { const kws = m[4] ? kwSplit(m[4]) : []; if (!m[4] || kws.length) return { kind: 'static', text: line, buff: { who: 'mine', other: !!m[1], color: '@chosen', p: +m[2], t: +m[3], kws }, status: 'auto' }; }
    // Cover of Darkness: "creatures of the chosen type have fear" (everyone's)
    if ((m = /^creatures of the chosen type (?:get ([+-]\d+)\/([+-]\d+)(?: and have (.+))?|have (.+))$/.exec(line))) { const kt = m[3] || m[4]; const kws = kt ? kwSplit(kt) : []; if (!kt || kws.length) return { kind: 'static', text: line, buff: { who: 'all', other: false, subtype: '@chosen', p: +(m[1] || 0), t: +(m[2] || 0), kws }, status: 'auto' }; }
    if ((m = /^(other )?creatures you control of the chosen type get \+(\d+)\/\+(\d+)(?: and have (.+))?$/.exec(line))) { const kws = m[4] ? kwSplit(m[4]) : []; return { kind: 'static', text: line, buff: { who: 'mine', other: !!m[1], subtype: '@chosen', p: +m[2], t: +m[3], kws }, status: m[4] && !kws.length ? 'assist' : 'auto' }; }
    // Fireblast: "you may sacrifice two mountains rather than pay this spell's mana cost" (CR 118.9)
    if ((m = new RegExp(`^you may (sacrifice|return) ${NUM} (plains|islands?|swamps?|mountains?|forests?|lands?|artifacts?|creatures?)(?: you control)?( to (?:its|their) owner's hand)? rather than pay (?:~'s|this spell's) mana cost$`).exec(line)) && (m[1] === 'sacrifice') === !m[4]) {
      const what = m[3] === 'plains' ? 'plains' : m[3].replace(/s$/, '');
      return { kind: 'static', text: line, altCost: { sac: Object.assign({ n: num(m[2]), what }, m[1] === 'return' ? { bounce: true } : {}) }, status: 'auto' };
    }
    // Flare of Fortitude, the Flare cycle: "you may sacrifice a nontoken white creature rather than pay this spell's mana cost"
    if ((m = /^you may sacrifice an? ((?:(?:nontoken|white|blue|black|red|green|nonland|legendary) )+)(creature|artifact|permanent|enchantment)(?: you control)? rather than pay (?:~'s|this spell's) mana cost$/.exec(line))) {
      return { kind: 'static', text: line, altCost: { sac: { n: 1, what: (m[1] + m[2]).trim() } }, status: 'auto' };
    }
    if ((m = /^(?:if (it's not your turn|you control an? (?:plains|island|swamp|mountain|forest)), )?you may (?:pay (\d+) life and exile|pay (\d+) life|exile) (?:an? (white|blue|black|red|green) card from your hand )?rather than pay (?:~'s|this spell's) mana cost$/.exec(line)) && (m[2] || m[3] || m[4])) {
      const alt = { life: +(m[2] || m[3] || 0), exileColor: m[4] ? COLORS[m[4]] : null };
      if (/exile/.test(line) && !m[4]) return null;
      if (m[1]) alt.cond = /not your turn/.test(m[1]) ? { notYourTurn: true } : { control: /an? (\w+)$/.exec(m[1])[1] };
      return { kind: 'static', text: line, altCost: alt, status: 'auto' };
    }
    // Commandeer, Misdirection-style pitch for two: "you may exile two blue cards from your hand rather than pay this spell's mana cost"
    if ((m = /^you may exile (two|three) (white|blue|black|red|green) cards from your hand rather than pay (?:~'s|this spell's) mana cost$/.exec(line))) return { kind: 'static', text: line, altCost: { life: 0, exileColor: COLORS[m[2]], exileN: num(m[1]) }, status: 'auto' };
    // Sephara: "you may pay {w} and tap four untapped creatures you control with flying rather than pay this spell's mana cost"
    if ((m = new RegExp(`^you may pay ((?:\\{[^}]+\\})+) and tap ${NUM} untapped (artifacts?|creatures?)(?: you control)?(?: with (flying|defender|haste|vigilance|reach|lifelink|deathtouch|trample))? rather than pay (?:~'s|this spell's) mana cost$`).exec(line))) {
      return { kind: 'static', text: line, altCost: { mana: m[1], tap: { n: num(m[2]), what: m[3].replace(/s$/, ''), withKw: m[4] || null } }, status: 'auto' };
    }
    // Blasphemous Edict: "you may pay {b} rather than pay ~'s mana cost if there are thirteen or more creatures on the battlefield"
    if ((m = /^if (.+?), you may pay ((?:\{[^}]+\})+) rather than pay (?:~'s|this spell's) mana cost$/.exec(line))) { const c = parseCond(m[1]); return { kind: 'static', text: line, altCost: { mana: m[2], condFx: c }, status: c ? 'auto' : 'assist' }; }
    // Baleful Mastery: an unconditional alternative mana cost (CR 118.9)
    if ((m = /^you may pay ((?:\{[^}]+\})+) rather than pay (?:~'s|this spell's) mana cost$/.exec(line))) return { kind: 'static', text: line, altCost: { mana: m[1] }, status: 'auto' };
    if ((m = /^you may pay ((?:\{[^}]+\})+) rather than pay (?:~'s|this spell's) mana cost if (.+)$/.exec(line))) { const c = parseCond(m[2]); return { kind: 'static', text: line, altCost: { mana: m[1], condFx: c }, status: c ? 'auto' : 'assist' }; }
    // the Innistrad Crimson Vow / Kaldheim style land: "tapped unless a player has 13 or less life"
    if ((m = /^~ enters(?: the battlefield)? tapped unless a player has (\d+) or less life$/.exec(line))) return { kind: 'static', text: line, entersTapped: { anyLifeMax: +m[1] }, status: 'auto' };
    if (/^~ enters(?: the battlefield)? tapped unless you control a basic land$/.test(line)) return { kind: 'static', text: line, entersTapped: { basicMin: 1 }, status: 'auto' };
    if ((m = /^~ enters(?: the battlefield)? tapped unless you control an? (\w+)(?: or an? (\w+))?$/.exec(line))) return { kind: 'static', text: line, entersTapped: { unless: [m[1], m[2]].filter(Boolean) }, status: 'auto' };
    if ((m = /^~ enters(?: the battlefield)? tapped unless you control (two|three) or more basic lands$/.exec(line))) return { kind: 'static', text: line, entersTapped: { basicMin: num(m[1]) }, status: 'auto' };
    if ((m = /^~ enters(?: the battlefield)? tapped unless you control (two|three) or more other lands$/.exec(line))) return { kind: 'static', text: line, entersTapped: { otherLandsMin: num(m[1]) }, status: 'auto' };
    if ((m = /^~ enters(?: the battlefield)? tapped unless you control (two|three) or fewer other lands$/.exec(line))) return { kind: 'static', text: line, entersTapped: { otherLandsMax: num(m[1]) }, status: 'auto' };
    if (/^~ enters(?: the battlefield)? tapped unless you control a legendary creature$/.test(line)) return { kind: 'static', text: line, entersTapped: { legendaryCreature: true }, status: 'auto' };
    // Turbulent Springs: "unless your opponents control eight or more lands" (all opponents' lands together)
    if ((m = /^~ enters(?: the battlefield)? tapped unless your opponents control (\w+) or more lands$/.exec(line)) && num(m[1])) return { kind: 'static', text: line, entersTapped: { oppLandsMin: num(m[1]) }, status: 'auto' };
    if (/^~ enters(?: the battlefield)? tapped unless you have two or more opponents$/.test(line)) return { kind: 'static', text: line, entersTapped: { oppsMin: 2 }, status: 'auto' };
    if ((m = /^~ enters(?: the battlefield)? tapped unless you control (two|three|four) or more other (plains|islands|swamps|mountains|forests|lands)$/.exec(line))) return { kind: 'static', text: line, entersTapped: { typeMin: num(m[1]), type: m[2].replace(/s$/, '').replace(/^island$/, 'island') }, status: 'auto' };
    if (/^~ enters(?: the battlefield)? tapped unless it's your first, second, or third turn of the game$/.test(line)) return { kind: 'static', text: line, entersTapped: { firstTurns: 3 }, status: 'auto' };
    // Castle Garenbrig (2023 wording): "if you control a forest, ~ enters untapped. otherwise, it enters tapped"
    if ((m = /^if you control an? (\w+)(?: or an? (\w+))?, ~ enters(?: the battlefield)? untapped\. otherwise, (?:it|~) enters(?: the battlefield)? tapped$/.exec(line))) return { kind: 'static', text: line, entersTapped: { unless: [m[1], m[2]].filter(Boolean) }, status: 'auto' };
    // Wrenn and Six's emblem
    if (/^instant and sorcery cards in your graveyard have retrace$/.test(line)) return { kind: 'static', text: line, gyRetraceIS: true, status: 'auto' };
    if (/^during your turn, nonland permanent cards in your graveyard have retrace$/.test(line)) return { kind: 'static', text: line, grantRetrace: true, status: 'auto' };
    if (/^lands you control enter(?: the battlefield)? untapped$/.test(line)) return { kind: 'static', text: line, landsEnterUntapped: true, status: 'auto' };
    if (/^~ enters(?: the battlefield)? tapped unless /.test(line)) return { kind: 'static', text: line, entersTapped: 'ask', status: 'assist' };
    // token and counter doublers (CR 614.1): applied by the table when the effect happens
    if (/^if an effect would create one or more tokens under your control, it creates twice that many of those tokens instead$|^if one or more tokens would be created under your control, twice that many of those tokens are created instead$/.test(line)) return { kind: 'static', text: line, repl: { tokenMult: 2 }, status: 'auto' };
    // Chatterfang: those tokens plus that many 1/1 green Squirrels (CR 614.1a)
    // Stridehangar Automaton
    if (line === 'if one or more artifact tokens would be created under your control, those tokens plus an additional 1/1 colorless thopter artifact creature token with flying are created instead') return { kind: 'static', text: line, repl: { thopterPlus: 1 }, status: 'auto' };
    if (/^if one or more tokens would be created under your control, those tokens plus that many 1\/1 green squirrel creature tokens are created instead$/.test(line)) return { kind: 'static', text: line, repl: { squirrelPlus: 1 }, status: 'auto' };
    // damage replacement (CR 614.1a): Torbran, Fiery Emancipation, City on Fire, Twinflame Tyrant, Solphim, Furnace of Rath
    // Gratuitous Violence: only your creatures' damage is doubled (CR 614.1a)
    if (/^double all damage that sources you control of the chosen type would deal$/.test(line)) return { kind: 'static', text: line, dmgRepl: { mine: true, mul: 2, chosenSub: true }, status: 'auto' };   // Collective Inferno
    if (/^if a creature you control would deal damage to a permanent or player, it deals double that damage (?:to that permanent or player )?instead$/.test(line)) return { kind: 'static', text: line, dmgRepl: { mine: true, creature: true, mul: 2 }, status: 'auto' };
    if ((m = /^if an? (?:(white|blue|black|red|green) )?source( you control)? would deal (noncombat |combat )?damage to (an opponent or a permanent an opponent controls|a permanent or player|a player or permanent), (?:it|that source) deals (double that damage|triple that damage|that much damage plus (\d+))(?: to that (?:permanent or player|player or permanent))? instead$/.exec(line))) {
      const C = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
      const r = { mine: !!m[2] };
      if (m[1]) r.color = C[m[1]];
      if (m[3]) r[m[3].trim()] = true;
      if (/opponent/.test(m[4])) r.oppOnly = true;
      if (m[6]) r.add = +m[6]; else r.mul = /^double/.test(m[5]) ? 2 : 3;
      return { kind: 'static', text: line, dmgRepl: r, status: 'auto' };
    }
    // Ojer Axonil: a red source's smaller noncombat damage to an opponent becomes Ojer's power (CR 614.1a)
    if (/^if a red source you control would deal an amount of noncombat damage less than ~'s power to an opponent, that source deals damage equal to ~'s power instead$/.test(line)) return { kind: 'static', text: line, dmgRepl: { mine: true, color: 'R', noncombat: true, oppOnly: true, playerOnly: true, atLeastPower: true }, status: 'auto' };
    // Plumb the Forbidden: sacrifice any number of creatures as it's cast; a reflexive trigger copies it once for each (CR 601.2h, 603.12)
    if (/^as an additional cost to cast (?:~|this spell), you may sacrifice one or more creatures\. when you do, copy (?:~|this spell) for each creature sacrificed this way$/.test(line)) return { kind: 'static', text: line, sacCopies: true, status: 'auto' };
    // Gisela, Blade of Goldnight: damage to you or your permanents is halved, rounded down (half of it, rounded up, is prevented: CR 615.1)
    if (/^if a source would deal damage to you or a permanent you control, prevent half that damage, rounded up$/.test(line)) return { kind: 'static', text: line, dmgRepl: { halfMine: true }, status: 'auto' };
    // Primal Vigor: every player's tokens and every creature's +1/+1 counters
    // Divine Visitation: creature tokens are replaced by Angels (CR 614.1a)
    if ((m = /^if one or more creature tokens would be created under your control, that many (\d+)\/(\d+) (white|blue|black|red|green|colorless) ([a-z]+) creature tokens(?: with ([a-z]+(?:,? and [a-z]+|, [a-z]+)*))? are created instead$/.exec(line))) {
      const cap = (w) => w[0].toUpperCase() + w.slice(1);
      const kws = m[5] ? m[5].split(/,? and |, /) : [];
      return { kind: 'static', text: line, repl: { creatureTokenAs: { name: cap(m[4]), typeLine: 'Token Creature — ' + cap(m[4]), power: +m[1], toughness: +m[2], oracle: kws.length ? cap(kws.join(', ')) : '', colors: { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G', colorless: 'C' }[m[3]] } }, status: 'auto' };
    }
    if (/^if one or more tokens would be created, twice that many of those tokens are created instead$/.test(line)) return { kind: 'static', text: line, repl: { tokenMultAll: 2 }, status: 'auto' };
    if (/^if one or more \+1\/\+1 counters would be put on a creature, twice that many \+1\/\+1 counters are put on that creature instead$/.test(line)) return { kind: 'static', text: line, repl: { plusOneMultAll: 2 }, status: 'auto' };
    // Winding Constrictor: counters of any kind on your artifacts and creatures, and counters you get (CR 614.1a)
    if (/^if one or more counters would be put on an artifact or creature you control, that many plus one of each of those kinds of counters are put on (?:it|that permanent) instead$/.test(line)) return { kind: 'static', text: line, repl: { counterAddArtCr: 1 }, status: 'auto' };
    if (/^if you would get one or more counters, you get that many plus one(?: of each of those kinds of counters)? instead$/.test(line)) return { kind: 'static', text: line, repl: { counterAddMe: 1 }, status: 'auto' };
    // Bruvac the Grandiloquent: an opponent mills twice that many
    if (/^if an opponent would mill one or more cards, they mill twice that many cards instead$/.test(line)) return { kind: 'static', text: line, millMult: 2, status: 'auto' };
    // Thunderfoot Baloth: "~ gets +2/+2 and other creatures you control get +2/+2 and have trample"
    { const so = /^~ gets ([+-]\d+)\/([+-]\d+) and other creatures you control get ([+-]\d+)\/([+-]\d+)(?: and have (.+))?$/.exec(line); if (so) { const kws = so[5] ? kwSplit(so[5]) : []; if (!so[5] || kws.length) return { kind: 'static', text: line, self: { p: +so[1], t: +so[2], kws: [] }, buff: { who: 'mine', other: true, subtype: null, color: null, p: +so[3], t: +so[4], kws }, status: 'auto' }; } }
    // Frenzied Baloth: "combat damage can't be prevented" (CR 615.12)
    if (/^combat damage can't be prevented$/.test(line)) return { kind: 'static', text: line, noPrevCombat: true, status: 'auto' };
    if (/^if an effect would put one or more counters on a permanent you control, it puts twice that many of those counters on that permanent instead$/.test(line)) return { kind: 'static', text: line, repl: { counterMult: 2 }, status: 'auto' };
    // Benevolent Hydra: only other creatures you control get the extra counter
    if (/^if one or more \+1\/\+1 counters would be put on another creature you control, that many plus one \+1\/\+1 counters are put on it instead$/.test(line)) return { kind: 'static', text: line, repl: { plusOneAdd: 1, other: true }, status: 'auto' };
    if (/^if one or more \+1\/\+1 counters would be put on an artifact or creature you control, that many plus one \+1\/\+1 counters are put on (?:it|that permanent) instead$/.test(line)) return { kind: 'static', text: line, repl: { plusOneAdd: 1, artCr: true }, status: 'auto' };   // Ozolith
    if (/^if one or more \+1\/\+1 counters would be put on a (?:creature|permanent) you control, that many plus one \+1\/\+1 counters are put on (?:it|that (?:creature|permanent)) instead$/.test(line)) return { kind: 'static', text: line, repl: /a permanent you control/.test(line) ? { plusOneAdd: 1, perm: true } : { plusOneAdd: 1 }, status: 'auto' };
    // Lae'zel, Vlaakith's Champion: counters you put on your creatures, planeswalkers or yourself (CR 614)
    if (/^if you would put one or more counters on a creature or planeswalker you control or on yourself, put that many plus one(?: of each of those kinds of counters on that permanent or player)? instead$/.test(line)) return { kind: 'static', text: line, repl: { counterAddYou: 1 }, status: 'auto' };
    // Blightsteel Colossus, Darksteel Colossus, Progenitus: the card shuffles into its owner's library instead (CR 614.1a)
    // Ulamog's Crusher-style self replacement: "if ~ would be put into a graveyard from anywhere, exile it instead" (CR 614.1a)
    // Vigor: damage to your other creatures becomes +1/+1 counters (CR 615, prevention)
    // The Water Crystal: "if an opponent would mill one or more cards, they mill that many cards plus four instead" (CR 614)
    if ((m = new RegExp(`^if an opponent would mill one or more cards, they mill that many cards plus ${NUM} instead$`).exec(line))) return { kind: 'static', text: line, millPlus: num(m[1]), status: 'auto' };
    // Dolmen Gate (CR 615)
    // Fog Bank: "prevent all combat damage that would be dealt to and dealt by ~"
    if (line === 'prevent all combat damage that would be dealt to and dealt by ~') return { kind: 'static', text: line, noCDSelf: true, status: 'auto' };
    if (line === 'prevent all combat damage that would be dealt to attacking creatures you control') return { kind: 'static', text: line, guardAttackers: true, status: 'auto' };
    // Losheel, Clockwork Scholar: only the attacking artifact creatures
    { const m = /^prevent all combat damage that would be dealt to attacking (artifact|enchantment|legendary|token) creatures you control$/.exec(line); if (m) return { kind: 'static', text: line, guardAttackers: { kind: m[1] }, status: 'auto' }; }
    // Crystal Barricade: "prevent all noncombat damage that would be dealt to other creatures you control" (CR 615)
    if ((m = /^prevent all noncombat damage that would be dealt to (other )?creatures you control$/.exec(line))) return { kind: 'static', text: line, guardNonCombat: { other: !!m[1] }, status: 'auto' };
    // Iroas: all damage, not only combat damage
    if (line === 'prevent all damage that would be dealt to attacking creatures you control') return { kind: 'static', text: line, guardAttackers: { all: true }, status: 'auto' };
    // Concordant Crossroads: "all creatures have haste"; "all creatures get +1/+1"
    if ((m = /^all creatures (?:get ([+-]\d+)\/([+-]\d+)(?: and have (.+))?|have (.+))$/.exec(line))) { const kt = m[3] || m[4]; const kws = kt ? kwSplit(kt) : []; if (!kt || kws.length) return { kind: 'static', text: line, buff: { who: 'all', p: +(m[1] || 0), t: +(m[2] || 0), kws }, status: 'auto' }; }
    if (/^if damage would be dealt to another creature you control, prevent that damage\. put a \+1\/\+1 counter on that creature for each 1 damage prevented this way$/.test(line)) return { kind: 'static', text: line, dmgToCounters: { other: true }, status: 'auto' };
    if (/^if ~ would be put into a graveyard from anywhere, exile it instead$/.test(line)) return { kind: 'static', text: line, selfExile: true, status: 'auto' };
    if (/^if ~ would be put into a graveyard from anywhere, (?:reveal ~ and )?shuffle it into its owner's library instead$/.test(line)) return { kind: 'static', text: line, selfShuffle: true, status: 'auto' };
    // Annie Joins Up, Harmonic Prodigy: triggers of some of your creatures trigger an additional time (CR 603.2d)
    if ((m = /^if (?:an|a triggered) ability of a creature you control with power (\d+) or less triggers, that ability triggers an additional time$/.exec(line))) return { kind: 'static', text: line, trigDouble: { powMax: +m[1] }, status: 'auto' };
    if ((m = /^creatures you control with power (\d+) or less can't be blocked by creatures with power (\d+) or greater$/.exec(line))) return { kind: 'static', text: line, evadeBigBlockers: { max: +m[1], min: +m[2] }, status: 'auto' };
    // Rain of Riches: the first spell each turn that Treasure mana paid for has cascade (the player says whether it did, as mana is paid by hand)
    if (/^the first spell you cast each turn that mana from a treasure was spent to cast has cascade$/.test(line)) return { kind: 'static', text: line, treasureCascade: true, status: 'auto' };
    // Echoes of Eternity: "of a colorless spell you control or another colorless permanent you control"
    if (/^if a triggered ability of a colorless spell you control or another colorless permanent you control triggers, that ability triggers an additional time$/.test(line)) return { kind: 'static', text: line, trigDouble: { colorless: true }, status: 'auto' };
    // Cloud, Midgar Mercenary: its own triggers and its Equipment's trigger twice while it's equipped
    if (/^as long as ~ is equipped, if a triggered ability of ~ or an equipment attached to it triggers, that ability triggers an additional time$/.test(line)) return { kind: 'static', text: line, trigDouble: { selfEquip: true }, status: 'auto' };
    // Wizard's Staff: "if a triggered ability of equipped creature triggers, that ability triggers an additional time"
    if (/^if a triggered ability of (?:equipped|enchanted) creature triggers, that ability triggers an additional time$/.test(line)) return { kind: 'static', text: line, trigDouble: { attached: true }, status: 'auto' };
    if (/^if a triggered ability of a legendary creature you control triggers, that ability triggers an additional time$/.test(line)) return { kind: 'static', text: line, trigDouble: { legendary: true }, status: 'auto' };
    // Veyran, Voice of Duality and Ancient Greenwarden: triggers caused by one kind of event happen twice (CR 603.2d)
    if (/^if a creature attacking causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time$/.test(line)) return { kind: 'static', text: line, trigDoubleEv: { attack: true }, status: 'auto' };
    if (/^if you casting or copying an instant or sorcery spell causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time$/.test(line)) return { kind: 'static', text: line, trigDoubleEv: { spell: true }, status: 'auto' };
    if (/^if a land entering(?: the battlefield)? (?:under your control )?causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time$/.test(line)) return { kind: 'static', text: line, trigDoubleEv: { land: true }, status: 'auto' };
    if (/^if (?:an|a triggered) ability of a shaman or another wizard you control triggers, that ability triggers an additional time$/.test(line)) return { kind: 'static', text: line, trigDouble: { types: ['shaman', 'wizard'], otherOf: 'wizard' }, status: 'auto' };
    // Alhammarret's Archive, Boon Reflection, Rhox Faithmender: life you gain is doubled (CR 614.1a)
    if ((m = /^if you would gain life, you gain that much life plus (\d+) instead$/.exec(line))) return { kind: 'static', text: line, lifeGainPlus: +m[1], status: 'auto' };
    // Sulfuric Vortex, Erebos: life gain is stopped while this is out
    // Nowhere to Run: opponents' creatures can be targeted as though they didn't have hexproof, and their ward doesn't trigger (CR 702.11b, 702.21a)
    if (/^creatures your opponents control can be the targets of spells and abilities as though they didn't have hexproof\. ward abilities of those creatures don't trigger$/.test(line)) return { kind: 'static', text: line, oppNoHexWard: true, status: 'auto' };
    if (/^damage can't be prevented$/.test(line)) return { kind: 'static', text: line, noPrevent: true, status: 'auto' };   // Sunspine Lynx
    if ((m = /^(players|your opponents) can't gain life$/.exec(line))) return { kind: 'static', text: line, noGain: m[1] === 'players' ? 'all' : 'opp', status: 'auto' };
    // Sulfuric Vortex: "if a player would gain life, that player gains no life instead" (the same result as "players can't gain life")
    if (/^if a player would gain life, that player gains no life instead$/.test(line)) return { kind: 'static', text: line, noGain: 'all', status: 'auto' };
    if (/^if you would gain life, you gain twice that much life instead$/.test(line)) return { kind: 'static', text: line, lifeGainMult: 2, status: 'auto' };
    // Bloodletter of Aclazotz
    if (/^if an opponent would lose life during your turn, they lose twice that much life instead$/.test(line)) return { kind: 'static', text: line, oppLossMultYourTurn: 2, status: 'auto' };
    // Peregrin Took
    if (/^if one or more tokens would be created under your control, those tokens plus an additional food token are created instead$/.test(line)) return { kind: 'static', text: line, repl: { foodPlus: 1 }, status: 'auto' };
    // Ojer Taq, Deepest Foundation
    if (/^if one or more creature tokens would be created under your control, three times that many of those tokens are created instead$/.test(line)) return { kind: 'static', text: line, repl: { creatureTokenMult: 3 }, status: 'auto' };
    // Thousand-Year Elixir (CR 302.6)
    if (/^during your turn, you may activate equip abilities any time you could cast an instant$/.test(line)) return { kind: 'static', text: line, equipInstant: true, status: 'auto' };
    if (/^you may pay \{0\} rather than pay the equip cost of the first equip ability you activate during each of your turns$/.test(line)) return { kind: 'static', text: line, equipFirstFree: true, status: 'auto' };
    if (/^you may activate abilities of creatures you control as though those creatures had haste$/.test(line)) return { kind: 'static', text: line, abilityHaste: true, status: 'auto' };
    // Metallic Mimic
    if (/^each other creature you control of the chosen type enters with an additional \+1\/\+1 counter on it$/.test(line)) return { kind: 'static', text: line, otherEntersPlus: { chosen: true }, status: 'auto' };
    // Giada, Font of Hope: "each other angel you control enters with an additional +1/+1 counter on it for each angel you already control"
    if ((m = /^each other ([a-z]+) you control enters with an additional \+1\/\+1 counter on it for each ([a-z]+) you already control$/.exec(line)) && m[1] === m[2] && !/^(creature|permanent|artifact)$/.test(m[1])) return { kind: 'static', text: line, otherEntersPlus: { type: m[1], perType: true }, status: 'auto' };
    // Arwen, Weaver of Hope: "... a number of additional +1/+1 counters on it equal to ~'s toughness" (checked as it enters)
    if (/^each other creature you control enters with a number of additional \+1\/\+1 counters on it equal to ~'s toughness$/.test(line)) return { kind: 'static', text: line, otherEntersPlus: { selfTough: true }, status: 'auto' };
    if (/^each other (non-?human )?creature you control enters with an additional \+1\/\+1 counter on it$/.test(line)) return { kind: 'static', text: line, otherEntersPlus: { nonHuman: /non-?human/.test(line) }, status: 'auto' };
    if (/^if you would create one or more treasure tokens, instead create those tokens plus an additional treasure token$/.test(line)) return { kind: 'static', text: line, repl: { treasurePlus: 1 }, status: 'auto' };
    // Notion Thief: an opponent's draws, except the first in their own draw step, become this player's (CR 614.1a)
    if (/^if an opponent would draw a card except the first one they draw in each of their draw steps, instead that player skips that draw and you draw a card$/.test(line)) return { kind: 'static', text: line, notionThief: true, status: 'auto' };
    // Rule of Law, Deafening Silence, Archon of Emeria: a per-turn spell cap (CR 101.2)
    if ((m = /^(each player|each opponent|your opponents|you) can't cast more than one (noncreature )?spell each turn$/.exec(line))) return { kind: 'static', text: line, spellCap: { who: m[1] === 'each player' ? 'each' : m[1] === 'you' ? 'you' : 'opp', n: 1, nonCreature: !!m[2] }, status: 'auto' };
    // Ethersworn Canonist: "each player who has cast a nonartifact spell this turn can't cast additional nonartifact spells"
    if (/^each player who has cast a nonartifact spell this turn can't cast additional nonartifact spells$/.test(line)) return { kind: 'static', text: line, spellCap: { who: 'each', n: 1, nonArtifact: true }, status: 'auto' };
    // Meekstone: "creatures with power 3 or greater don't untap during their controllers' untap steps"
    if ((m = /^creatures with power (\d+) or greater don't untap during their controllers' untap steps$/.exec(line))) return { kind: 'static', text: line, meekPow: +m[1], status: 'auto' };
    if (/^each opponent can't draw more than one card each turn$/.test(line)) return { kind: 'static', text: line, drawCapOpp: 1, status: 'auto' };
    if (/^if one or more \+1\/\+1 counters would be put on a creature you control, twice that many \+1\/\+1 counters are put on (?:it|that creature) instead$/.test(line)) return { kind: 'static', text: line, repl: { plusOneMult: 2 }, status: 'auto' };
    // Courser of Kruphix, Mystic Forge, Bolas's Citadel, Future Sight (CR 401.5): the top of your library
    // Case of the Locked Hothouse: "you may look at the top card of your library any time, and you may play lands and cast ... from the top of your library"
    if ((m = /^you may look at the top card of your library (?:at )?any time, and (you may .+ from the top of your library)$/.exec(line))) { const sub = parseStatic(m[1]); if (sub && sub.top && sub.status === 'auto') return Object.assign({}, sub, { text: line, top: Object.assign({ look: true }, sub.top) }); }
    if (/^you may look at the top card of your library (?:at )?any time$/.test(line)) return { kind: 'static', text: line, top: { look: true }, status: 'auto' };
    if (/^play with the top card of your library revealed$/.test(line)) return { kind: 'static', text: line, top: { reveal: true }, status: 'auto' };
    let payLifeTop = false;
    { const pl = /\. if you cast a spell this way, pay life equal to its mana value rather than pay its mana cost$/; if (/from the top of your library\. if you cast/.test(line) && pl.test(line)) { line = line.replace(pl, ''); payLifeTop = true; } }
    // the table leaves mana colors to the players, so this needs nothing from it
    // the table keeps no mana pool and checks no colors when you pay, so any mana already counts (Chromatic Orrery, Mycosynth Lattice)
    if (/^you (?:can|may) spend mana as though it were mana of any (?:type|color)(?: to cast (?:[a-z ]+ )?spells)?$/.test(line)) return { kind: 'static', text: line, anyMana: true, status: 'auto' };
    // Realmwalker, Vivien's Arkbow-style: creature spells of the chosen type from the top
    // Augur of Autumn: "coven — as long as you control three or more creatures with different powers, you may cast ... from the top of your library"
    if ((m = /^(?:coven — )?as long as you control three or more creatures with different powers, (you may .+ from the top of your library)$/.exec(line))) { const sub = parseStatic(m[1]); if (sub && sub.top && sub.status === 'auto') return Object.assign({}, sub, { text: line, top: Object.assign({}, sub.top, { coven: true }) }); }
    // The Reality Chip: "as long as ~ is attached to a creature, you may play lands and cast spells from the top of your library"
    if ((m = /^as long as ~ is attached to a creature, (you may .+ from the top of your library)$/.exec(line))) { const sub = parseStatic(m[1]); if (sub && sub.top && sub.status === 'auto') return Object.assign({}, sub, { text: line, top: Object.assign({}, sub.top, { attached: true }) }); }
    if (/^you may cast creature spells of the chosen type from the top of your library$/.test(line)) return { kind: 'static', text: line, top: { lands: false, spells: ['@chosen'] }, status: 'auto' };
    if ((m = /^you may (play lands|cast ([a-z, ]+?) spells|play lands and cast ([a-z, ]+?)spells|play lands and cast spells|play the top card of your library|cast spells) from the top of your library$/.exec(line)) || (m = /^you may (play the top card) of your library$/.exec(line))) {
      const lands = /play lands|play the top card/.test(m[1]);
      let spells = /cast|play the top card/.test(m[1]) ? null : false;
      const kw = m[2] || m[3];
      if (kw && kw.trim()) spells = kw.replace(/\band\b|\bor\b|,/g, ' ').trim().split(/\s+/).filter(w => w && w !== 'spells');
      if (Array.isArray(spells) && !spells.every(w => ['artifact', 'creature', 'colorless', 'noncreature', 'instant', 'sorcery', 'enchantment', 'planeswalker', 'nonland', 'historic', 'legendary'].includes(w))) return null;
      return { kind: 'static', text: line, top: payLifeTop ? { lands, spells, payLife: true } : { lands, spells }, status: 'auto' };
    }
    if (/^if you cast a spell this way, pay life equal to its mana value rather than pay its mana cost$/.test(line)) return { kind: 'static', text: line, top: { payLife: true }, status: 'auto' };
    if ((m = /^spells your opponents cast that target ~ cost an additional (\d+) life to cast$/.exec(line))) return { kind: 'static', text: line, targetLifeTax: +m[1], status: 'auto' };
    if ((m = /^you may play (an|two) additional lands? on each of your turns$/.exec(line))) return { kind: 'static', text: line, extraLands: m[1] === 'two' ? 2 : 1, status: 'auto' };
    // Rites of Flourishing, Ghirapur Orrery: every player gets the extra land drop
    if ((m = /^each player may play (an|two) additional lands? on each of their turns$/.exec(line))) return { kind: 'static', text: line, extraLandsAll: m[1] === 'two' ? 2 : 1, status: 'auto' };
    // Wight of the Reliquary: "~ gets +1/+1 for each creature card in your graveyard"
    // Multani, Yavimaya's Avatar: "for each land you control and each land card in your graveyard"
    if ((m = /^~ gets \+(\d+)\/\+(\d+) for each (land|creature|artifact) you control and each (land|creature|artifact) card in your graveyard$/.exec(line))) return { kind: 'static', text: line, self: { per: { p: +m[1], t: +m[2], kind: m[3], other: false }, perGy: { p: +m[1], t: +m[2], kinds: [m[4]] } }, status: 'auto' };
    if ((m = /^~ gets \+(\d+)\/\+(\d+) for each (?:(creature|land|artifact|enchantment|instant|sorcery|instant and sorcery|instant and\/or sorcery|instant or sorcery) )?card in your graveyard$/.exec(line))) return { kind: 'static', text: line, self: { perGy: { p: +m[1], t: +m[2], kinds: m[3] ? m[3].split(/ and\/or | and | or /) : null } }, status: 'auto' };
    // Maha, Its Feathers Night: layer 7b sets the toughness of the opponents' creatures (CR 613.4b)
    if ((m = /^creatures your opponents control have base toughness (\d+)$/.exec(line))) return { kind: 'static', text: line, baseTOpp: +m[1], status: 'auto' };
    if ((m = /^~ gets \+(\d+)\/\+(\d+) for each (aura and equipment|aura|equipment) attached to it$/.exec(line))) return { kind: 'static', text: line, self: { perAttached: { kinds: m[3].split(' and '), p: +m[1], t: +m[2] } }, status: 'auto' };
    if ((m = /^~ gets \+(\d+)\/\+(\d+) for each other creature on the battlefield named ~$/.exec(line))) return { kind: 'static', text: line, self: { per: { p: +m[1], t: +m[2], kind: 'creature', other: true, all: true, named: true } }, status: 'auto' };   // Relentless Rats
    // Rat Colony: "~ gets +1/+0 for each other rat you control" (one creature type)
    if ((m = /^~ gets \+(\d+)\/\+(\d+) for each other ([a-z]+) you control$/.exec(line)) && !GROUP_NOT_SUB.has(m[3]) && !/^(?:artifact|creature|land|enchantment|equipment|aura|permanent|token)s?$/.test(m[3])) return { kind: 'static', text: line, self: { per: { p: +m[1], t: +m[2], kind: m[3], other: true } }, status: 'auto' };
    if ((m = /^~ gets \+(\d+)\/\+(\d+) for each other ([a-z]+) on the battlefield$/.exec(line)) && !GROUP_NOT_SUB.has(m[3])) return { kind: 'static', text: line, self: { per: { p: +m[1], t: +m[2], kind: m[3], other: true, all: true } }, status: 'auto' };
    if ((m = /^~ gets \+(\d+)\/\+(\d+) for each (other )?(artifact|creature|land|enchantment|equipment|aura)s? you control$/.exec(line))) return { kind: 'static', text: line, self: { per: { p: +m[1], t: +m[2], kind: m[4], other: !!m[3] } }, status: 'auto' };
    // Psychosis Crawler, Maro (CR 604.3): a characteristic-defining ability
    // Mirror Box: "each legendary creature you control gets +1/+1" reads like "legendary creatures you control get +1/+1"
    if ((m = /^each ((?:[a-z]+ )?)creature you control gets ([+-]\d+\/[+-]\d+)$/.exec(line))) { const r = parseStatic0(`${m[1]}creatures you control get ${m[2]}`); if (r && r.status === 'auto') return Object.assign({}, r, { text: line }); }
    // Heroes' Podium: "each legendary creature you control gets +1/+1 for each other legendary creature you control"
    if ((m = /^each legendary creature you control gets \+(\d+)\/\+(\d+) for each other legendary creature you control$/.exec(line))) return { kind: 'static', text: line, buff: { who: 'mine', legendary: true, p: +m[1], t: +m[2], kws: [], perOtherLegend: true }, status: 'auto' };
    // Mirror Box: "+1/+1 for each other creature you control with the same name as that creature"
    if ((m = /^each nontoken creature you control gets \+(\d+)\/\+(\d+) for each other creature you control with the same name as that creature$/.exec(line))) return { kind: 'static', text: line, buff: { who: 'mine', nontoken: true, p: +m[1], t: +m[2], kws: [], sameName: true }, status: 'auto' };
    // Intruder Alarm: no creature untaps during its controller's untap step (CR 502.3)
    if (/^creatures don't untap during their controllers' untap steps$/.test(line)) return { kind: 'static', text: line, restrict: { who: 'allCreatures', noUntap: true }, status: 'auto' };
    // Leyline of the Guildpact: "each nonland permanent you control is all colors" (CR 105.2)
    if (/^each nonland permanent you control is all colors$/.test(line)) return { kind: 'static', text: line, allColorsMine: true, status: 'auto' };
    // Daxos, Blessed by the Sun: "~'s toughness is equal to your devotion to white" (CR 604.3)
    if ((m = /^~'s toughness is equal to (.+)$/.exec(line))) { const cnt = readCount(m[1], {}); if (cnt && (cnt.devotion || cnt.count)) return { kind: 'static', text: line, self: { cda: { toughOnly: true, cnt } }, status: 'auto' }; }
    // Hoarding Broodlord: "spells you cast from exile have convoke" (CR 702.51)
    if (/^spells you cast from exile have convoke$/.test(line)) return { kind: 'static', text: line, convokeFromExile: true, status: 'auto' };
    if (/^~'s power and toughness are each equal to the number of cards in your hand$/.test(line)) return { kind: 'static', text: line, self: { ptHand: true }, status: 'auto' };
    // Theros gods (CR 700.5): not a creature while devotion is short
    if ((m = /^as long as your devotion to (white|blue|black|red|green)(?: and (white|blue|black|red|green))? is less than (\w+), ~ isn't a creature$/.exec(line)) && num(m[3]) != null) return { kind: 'static', text: line, self: { godDevotion: { colors: COLORS[m[1]] + (m[2] ? COLORS[m[2]] : ''), n: num(m[3]) } }, status: 'auto' };
    // Other characteristic-defining P/T: Adeline, Crusader of Odric, Nighthowler (CR 604.3)
    if ((m = /^~'s power (and toughness are each|is) equal to (the number of .+)$/.exec(line))) { const cnt = readCount(m[2], {}); if (cnt && (cnt.count || cnt.oppGyCards || cnt.gyCards || cnt.countersOnGrp)) return { kind: 'static', text: line, self: { cda: { both: m[1] !== 'is', cnt } }, status: 'auto' }; }   // Haughty Djinn: instant and sorcery cards in your graveyard
    // Assault Formation, Doran: "each creature (you control) assigns combat damage equal to its toughness rather than its power" (CR 510.1a)
    { const dt = /^each creature( you control)? assigns combat damage equal to its toughness rather than its power$/.exec(line); if (dt) return { kind: 'static', text: line, dmgByTough: dt[1] ? 'you' : 'all', status: 'auto' }; }
    // Silence-likes on a permanent: Kutzil, Grand Abolisher (CR 101.2)
    if (/^your opponents can't cast spells from anywhere other than their hands$/.test(line)) return { kind: 'static', text: line, oppCastHandOnly: true, status: 'auto' };
    // Teferi, Time Raveler (CR 307.1)
    if (/^each opponent can cast spells only any time they could cast a sorcery$/.test(line)) return { kind: 'static', text: line, oppSorceryOnly: true, status: 'auto' };
    if (/^equipped creature gets \+1\/\+1 for each color among permanents you control$/.test(line)) return { kind: 'static', text: line, buff: { who: 'attached', p: 1, t: 1, kws: [], perColors: true }, status: 'auto' };
    // The Aetherspark: the table never attacks planeswalkers, so only the granted trigger needs doing (CR 301.5, 603.2)
    if (/^as long as ~ is attached to a creature, ~ can't be attacked and has "whenever equipped creature deals combat damage during your turn, put that many loyalty counters on ~\.?"$/.test(line)) return { kind: 'static', text: line, status: 'auto', addTrig: { kind: 'trigger', text: 'whenever equipped creature deals combat damage during your turn, put that many loyalty counters on ~', cond: 'equipped creature deals combat damage', event: ['combatDamagePlayer', 'combatDmgCreature'], attached: true, ifCond: { yourTurn: true }, effect: { targets: [], ops: [{ op: 'counters', to: { self: true }, kind: 'loyalty', amt: { evAmt: true } }], unparsed: [], status: 'auto', text: 'put that many loyalty counters on ~' }, status: 'auto' } };
    if (/^as long as ~ is attached to a creature, your opponents can't cast spells during your turn$/.test(line)) return { kind: 'static', text: line, oppCastLock: 'yourTurn', whenAttached: true, status: 'auto' };
    if (/^your opponents can't cast spells during your turn$/.test(line)) return { kind: 'static', text: line, oppCastLock: 'yourTurn', status: 'auto' };
    if (/^during your turn, your opponents can't cast spells or activate abilities of artifacts, creatures, (?:or enchantments|enchantments, or planeswalkers)$/.test(line)) return { kind: 'static', text: line, oppCastLock: 'yourTurn', oppAbilityLock: /planeswalkers$/.test(line) ? 'yourTurn' : 'yourTurnNoPw', status: 'auto' };   // tapping an artifact or creature for mana is stopped at the tap too
    // Diregraf Colossus: "~ enters with a +1/+1 counter on it for each zombie card in your graveyard"
    if ((m = /^~ enters(?: the battlefield)? with a \+1\/\+1 counter on it for each ([a-z]+) card in your graveyard$/.exec(line))) return { kind: 'static', text: line, entersWith: { n: { gyWord: m[1] }, kind: '+1/+1' }, status: 'auto' };
    // Murktide Regent: "~ enters with a +1/+1 counter on it for each instant and sorcery card exiled with it" (the cards it delved)
    if (/^~ enters(?: the battlefield)? with a \+1\/\+1 counter on it for each instant and sorcery card exiled with it$/.test(line)) return { kind: 'static', text: line, entersWith: { n: 'delveIS', kind: '+1/+1' }, status: 'auto' };
    // Ulamog, the Defiler
    // Prime Speaker Zegana: "~ enters with x +1/+1 counters on it, where x is the greatest power among other creatures you control" (counted as it enters)
    if ((m = /^~ enters(?: the battlefield)? with x \+1\/\+1 counters on it, where x is (.+)$/.exec(line))) { const cnt = readCount(m[1], {}); if (cnt) return { kind: 'static', text: line, entersWith: { n: { amt: cnt }, kind: '+1/+1' }, status: 'auto' }; }
    // Crystalline Crawler, converge: "~ enters with a +1/+1 counter on it for each color of mana spent to cast it" works like sunburst on a creature (CR 702.44)
    if (/^~ enters(?: the battlefield)? with a \+1\/\+1 counter on it for each color of mana spent to cast it$/.test(line)) return { kind: 'static', text: line, sunburst: true, status: 'auto' };
    if (/^~ enters(?: the battlefield)? with a number of \+1\/\+1 counters on it equal to the greatest mana value among cards in exile$/.test(line)) return { kind: 'static', text: line, entersWith: { n: 'maxMvExile', kind: '+1/+1' }, status: 'auto' };
    // Silver-Fur Master: "ninjutsu abilities you activate cost {1} less to activate" (only the generic part, CR 601.2f)
    if ((m = /^ninjutsu abilities you activate cost \{(\d+)\} less to activate$/.exec(line))) return { kind: 'static', text: line, ninjutsuLess: +m[1], status: 'auto' };
    // Silver-Fur Master: "other ninja and rogue creatures you control get +1/+1"
    if ((m = /^other ([a-z]+) and ([a-z]+) creatures you control get \+(\d+)\/\+(\d+)$/.exec(line)) && !GROUP_NOT_SUB.has(m[1]) && !GROUP_NOT_SUB.has(m[2])) return { kind: 'static', text: line, buff: { who: 'mine', other: true, subAny: [m[1], m[2]], p: +m[3], t: +m[4], kws: [] }, status: 'auto' };
    // Firebending Student: "firebending x, where x is ~'s power" (whenever it attacks, add X {R} until end of combat)
    if (/^firebending x, where x is ~'s power$/.test(line)) return { kind: 'static', text: line, status: 'auto', addTrig: { kind: 'trigger', text: 'firebending x', event: ['attack'], effect: { targets: [], ops: [{ op: 'manaNote', text: 'add {r}', perAmt: { powerOf: { self: true } }, until: 'end of combat' }], unparsed: [], status: 'auto' }, status: 'auto' } };
    if (/^~ has annihilator x, where x is the number of \+1\/\+1 counters on it$/.test(line)) return { kind: 'static', text: line, status: 'auto', addTrig: { kind: 'trigger', text: 'annihilator x', event: ['attack'], effect: { targets: [], ops: [{ op: 'sacrifice', who: { defending: true }, amt: { countersOn: '+1/+1' }, kind: 'permanent' }], unparsed: [], status: 'auto' }, status: 'auto' } };
    if (/^~ enters(?: the battlefield)? with a charge counter on it for each time it was kicked$/.test(line)) return { kind: 'static', text: line, entersWith: { n: 'kicked', kind: 'charge' }, status: 'auto' };
    // Twenty-Toed Toad: "your maximum hand size is twenty" (CR 402.2)
    if ((m = /^your maximum hand size is (\w+)$/.exec(line)) && num(m[1]) != null) return { kind: 'static', text: line, maxHand: num(m[1]), status: 'auto' };
    // Tetsuko Umezawa: "creatures you control with power or toughness 1 or less can't be blocked"
    if ((m = /^creatures you control with power or toughness (\d+) or less can't be blocked$/.exec(line))) return { kind: 'static', text: line, buff: { who: 'mine', p: 0, t: 0, kws: [], unblockPtLe: +m[1] }, status: 'auto' };
    // Wild-Magic Sorcerer: "the first spell you cast from exile each turn has cascade" (CR 702.85)
    if (/^the first spell you cast from exile each turn has cascade$/.test(line)) return { kind: 'static', text: line, exileCascade: true, status: 'auto' };
    // the Defiler cycle: pay 2 life as you cast a permanent spell of its color, and it costs one mana of that color less
    if ((m = /^as an additional cost to cast (white|blue|black|red|green) permanent spells, you may pay 2 life\. those spells cost \{([wubrg])\} less to cast if you paid life this way\. this effect reduces only the amount of (?:white|blue|black|red|green) mana you pay$/.exec(line))) return { kind: 'static', text: line, defiler: { color: m[2].toUpperCase() }, status: 'auto' };
    if (/^you have no maximum hand size$/.test(line)) return { kind: 'static', text: line, noMaxHand: true, status: 'auto' };
    // Laboratory Maniac, Jace, Wielder of Mysteries (CR 614.1a)
    if (/^if you would draw a card while your library has no cards in it, you win the game instead$/.test(line)) return { kind: 'static', text: line, labMan: true, status: 'auto' };
    // Teferi's Ageless Insight (CR 614.11): every draw but the first in your draw step becomes two
    if (/^if you would draw a card except the first one you draw in each of your draw steps, draw two cards instead$/.test(line)) return { kind: 'static', text: line, drawTwoNotFirst: true, status: 'auto' };
    // Crucible of Worlds, Ramunap Excavator
    // escape (CR 702.138): "escapes with N +1/+1 counters on it" (CR 614.1c), Underworld Breach
    if ((m = /^~ escapes with (a|an|one|two|three|four|five|\d+) \+1\/\+1 counters? on it$/.exec(line)) && num(m[1] === 'an' ? 'a' : m[1]) != null) return { kind: 'static', text: line, escapeCounters: num(m[1] === 'an' ? 'a' : m[1]), status: 'auto' };
    if ((m = /^each nonland card in your graveyard has escape\. the escape cost is equal to the card's mana cost plus exile (\w+) other cards from your graveyard$/.exec(line)) && num(m[1]) != null) return { kind: 'static', text: line, breachEscape: num(m[1]), status: 'auto' };
    if (/^you may play lands from your graveyard$/.test(line)) return { kind: 'static', text: line, playLandsGy: true, status: 'auto' };
    // Muldrotha: once each turn per permanent type, from your graveyard (CR 601.3, 305.1)
    if (/^during each of your turns, you may play a land and cast a permanent spell of each permanent type from your graveyard$/.test(line)) return { kind: 'static', text: line, muldrotha: true, status: 'auto' };
    // Intangible Virtue, Caretaker's Talent
    if ((m = /^creature tokens you control get ([+-]\d+)\/([+-]\d+)(?: and have (.+))?$/.exec(line))) { const kws = m[3] ? kwSplit(m[3]) : []; return { kind: 'static', text: line, buff: { who: 'mine', token: true, p: +m[1], t: +m[2], kws }, status: m[3] && !kws.length ? 'assist' : 'auto' }; }
    if (/^~ doesn't untap during your untap step$/.test(line)) return { kind: 'static', text: line, self: { noUntap: true }, status: 'auto' };
    // March of Swirling Mist: "you may exile any number of blue cards from your hand. ~ costs {2} less to cast for each card exiled this way" (CR 601.2b, 601.2f)
    if ((m = /^as an additional cost to cast (?:~|this spell), you may exile any number of (white|blue|black|red|green) cards from your hand\. (?:~|this spell) costs \{(\d+)\} less to cast for each card exiled this way$/.exec(line))) return { kind: 'static', text: line, addCost: { exileHandColor: m[1], lessEach: +m[2] }, status: 'auto' };
    if (/^if you would copy a spell one or more times, instead copy it that many times plus an additional time\. you may choose new targets for the additional copy$/.test(line)) return { kind: 'static', text: line, copyPlus: 1, status: 'auto' };
    if (/^as an additional cost to cast (?:~|this spell), pay x life$/.test(line)) return { kind: 'static', text: line, addCost: { life: 'X' }, status: 'auto' };
    if ((m = /^as an additional cost to cast (?:~|this spell), pay (\d+) life$/.exec(line))) return { kind: 'static', text: line, addCost: { life: +m[1] }, status: 'auto' };
    // Thriving lands: "~ enters tapped. as it enters, choose a color other than blue"
    // Crossroads Village: "this land enters tapped. as it enters, choose a color." (one paragraph)
    if (/^~ enters(?: the battlefield)? tapped\. as it enters(?: the battlefield)?, choose a color$/.test(line)) return { kind: 'static', text: line, entersTapped: true, chooseOnEnter: 'color', status: 'auto' };
    if ((m = /^~ enters(?: the battlefield)? tapped\. as it enters(?: the battlefield)?, choose a color other than (white|blue|black|red|green)$/.exec(line))) return { kind: 'static', text: line, entersTapped: true, chooseOnEnter: 'color', chooseNot: m[1], status: 'auto' };
    if ((m = /^as ~ enters(?: the battlefield)?, choose a creature type\. ~ enters(?: the battlefield)? with an? (\w+) counter on it for each creature you control of the chosen type$/.exec(line))) return { kind: 'static', text: line, chooseOnEnter: 'creature type', countersChosen: m[1], status: 'auto' };
    // Moraug, Fury of Akoum
    if ((m = /^each creature you control gets \+(\d+)\/\+(\d+) for each time it has attacked this turn$/.exec(line))) return { kind: 'static', text: line, buff: { who: 'mine', other: false, p: +m[1], t: +m[2], kws: [], perAttack: true }, status: 'auto' };
    if ((m = /^each creature gets \+(\d+)\/\+(\d+) for each other creature on the battlefield that shares at least one creature type with it$/.exec(line))) return { kind: 'static', text: line, buff: { who: 'all', other: false, p: +m[1], t: +m[2], kws: [], sharedTypes: true }, status: 'auto' };
    if ((m = /^creatures you control of the chosen type get \+(\d+)\/\+(\d+) for each (\w+) counter on ~$/.exec(line))) return { kind: 'static', text: line, buff: { who: 'mine', other: false, subtype: '@chosen', p: +m[1], t: +m[2], kws: [], perSrcCounter: m[3] }, status: 'auto' };
    // Talion, the Kindly Lord: "as ~ enters, choose a number between 1 and 10" (CR 614.12)
    // Eclipsed Realms: "choose elemental, elf, faerie, giant, goblin, kithkin, merfolk, or treefolk" (a creature type from a list)
    if ((m = /^as ~ enters(?: the battlefield)?, choose ((?:[a-z]+, )+or [a-z]+)$/.exec(line)) && !/\b(?:artifact|creature|enchantment|instant|sorcery|land|planeswalker|white|blue|black|red|green|brotherhood|enclave)\b/.test(m[1])) return { kind: 'static', text: line, chooseOnEnter: 'typeList', modes: m[1].replace(/,? or /, ', ').split(', ').map(x => x.trim()).filter(Boolean), status: 'auto' };
    if ((m = /^as ~ enters(?: the battlefield)?, choose a number between (\d+) and (\d+)$/.exec(line))) return { kind: 'static', text: line, chooseOnEnter: 'number', modes: [+m[1], +m[2]], status: 'auto' };
    if ((m = /^as (?:~|it) enters(?: the battlefield)?, choose an? (creature type|color|basic land type|card type|opponent|player)$/.exec(line))) return { kind: 'static', text: line, chooseOnEnter: m[1], status: 'auto' };
    if (/^(?:lands|creatures|artifacts|permanents|other creatures|nontoken creatures|each creature you control with a counter on it) (?:you control )?ha(?:ve|s) "\{t\}: add [^"]+\."?$|^each land is an? (?:plains|island|swamp|mountain|forest) in addition to its other land types$/.test(line)) return { kind: 'static', text: line, status: 'none' };
    if ((m = /^(?:~ enters(?: the battlefield)? with|~ enters with) (\w+) ([+-]1\/[+-]1|\w+) counters? on it$/.exec(line))) return { kind: 'static', text: line, entersWith: { n: num(m[1]), kind: m[2] }, status: 'auto' };
    if (/^(?:~|this spell) can't be countered$/.test(line)) return { kind: 'static', text: line, selfUncounter: true, status: 'auto' };
    // Death Baron: "skeletons you control and other zombies you control get +1/+1 and have deathtouch"
    if ((m = /^([a-z]+) you control and other ([a-z]+) you control get \+(\d+)\/\+(\d+)(?: and have (.+))?$/.exec(line)) && !GROUP_NOT_SUB.has(m[1]) && !GROUP_NOT_SUB.has(m[2])) {
      const kws = m[5] ? kwSplit(m[5]) : []; if (m[5] && !kws.length) return null;
      return { kind: 'static', text: line, buff: { who: 'mine', other: true, selfIfSub: singular(m[1]), subtype: singular(m[1]) + '|' + singular(m[2]), p: +m[3], t: +m[4], kws }, status: 'auto' };
    }
    // Void Winnower: even mana values (zero is even)
    if (/^your opponents can't cast spells with even mana values$/.test(line)) return { kind: 'static', text: line, oppCastEven: true, status: 'auto' };
    if (/^your opponents can't block with creatures with even mana values$/.test(line)) return { kind: 'static', text: line, oppBlockEven: true, status: 'auto' };
    // Blood Moon, Magus of the Moon (CR 305.7): a nonbasic land becomes a plain Mountain and loses its other abilities
    if (/^nonbasic lands are mountains$/.test(line)) return { kind: 'static', text: line, nonbasicMountains: true, status: 'auto' };
    // Champion of Lambholt: "creatures with power less than ~'s power can't block creatures you control"
    if (/^creatures with power less than ~'s power can't block creatures you control$/.test(line)) return { kind: 'static', text: line, blockPowLock: true, status: 'auto' };
    // Chimil, Hexing Squelcher, Allosaurus Shepherd: "(green) spells you control can't be countered" (CR 101.2)
    // Lier, Disciple of the Drowned; Prowling Serpopard style: "spells can't be countered" (everyone's)
    // Oath of Teferi (CR 606.3)
    if (/^you may activate the loyalty abilities of planeswalkers you control twice each turn rather than only once$/.test(line)) return { kind: 'static', text: line, loyaltyTwice: true, status: 'auto' };
    if (/^spells can't be countered$/.test(line)) return { kind: 'static', text: line, uncounter: { only: null, all: true }, status: 'auto' };
    // Lier: "each instant and sorcery card in your graveyard has flashback. the flashback cost is equal to that card's mana cost" (CR 702.34)
    if (/^each instant and sorcery card in your graveyard has flashback\. the flashback cost is equal to (?:that card's|its) mana cost$/.test(line)) return { kind: 'static', text: line, gyFlashbackIS: true, status: 'auto' };
    if ((m = /^(?:(white|blue|black|red|green|creature|noncreature|instant and sorcery|creature and enchantment|artifact and creature) )?spells you control can't be countered$/.exec(line))) return { kind: 'static', text: line, uncounter: { only: m[1] || null }, status: 'auto' };
    // Sphere of Safety: "... pays {x} for each of those creatures, where x is the number of enchantments you control"
    if ((m = /^creatures can't attack you(?: or planeswalkers you control)? unless their controller pays \{x\} for each (?:creature they control that's attacking you|of those creatures), where x is the number of (artifacts|enchantments|creatures|lands) you control$/.exec(line))) return { kind: 'static', text: line, attackTax: 0, attackTaxPer: m[1].replace(/s$/, ''), status: 'auto' };
    // Jaheira, Paradise Mantle: a granted mana ability; mana is tapped for by hand, and tapping counts as tapping it for mana
    { const gm = /^((?:[a-z]+ )*?(creatures|tokens|artifacts|lands|permanents) you control|equipped creature|enchanted (?:creature|land)) (?:have|has) "\{t\}: add (?:\{[wubrgc]\}|one mana of any color|one mana of any type)\.?"$/.exec(line);
      if (gm) return { kind: 'static', text: line, grantMana: gm[2] ? { each: gm[2].replace(/s$/, ''), adj: gm[1].split(' ').slice(0, -3).filter(Boolean) } : { attached: true }, status: 'none' }; }
    // Liliana of the Dark Realms' emblem: "swamps you control have '{t}: add {b}{b}{b}{b}.'" (basic land types, mana tapped for by hand)
    { const gb = /^(plains|islands|swamps|mountains|forests) you control have ["']\{t\}: add (?:\{[wubrgc]\})+\.?["']$/.exec(line);
      if (gb) { const sub = gb[1] === 'plains' ? 'Plains' : gb[1][0].toUpperCase() + gb[1].slice(1, -1); return { kind: 'static', text: line, grantMana: { each: 'land', adj: [], sub }, status: 'none' }; } }
    // Great Divide Guide: "each land and other creature you control has ..."
    if ((m = /^each land and (other creature|ally) you control has "\{t\}: add one mana of any color\.?"$/.exec(line))) return { kind: 'static', text: line, grantMana: m[1] === 'ally' ? { eachOf: ['land', 'ally'] } : { eachOf: ['land', 'creature'], otherCreature: true }, status: 'none' };
    // Night of the Sweets' Revenge: Foods (or Treasures, Clues) you control get a mana ability
    { const gs = /^(foods|treasures|clues|vehicles|equipment) you control have "\{t\}: add (?:\{[wubrgc]\}|one mana of any color)\.?"$/.exec(line);
      if (gs) { const sub = gs[1] === 'equipment' ? 'Equipment' : gs[1][0].toUpperCase() + gs[1].slice(1, -1); return { kind: 'static', text: line, grantMana: { each: 'artifact', adj: [], sub }, status: 'none' }; } }
    // Thorn Elemental, Zilortha: combat damage assigned as though the creature weren't blocked (CR 510.1c)
    if (/^you may have ~ assign its combat damage as though it weren't blocked$/.test(line)) return { kind: 'static', text: line, self: { asUnblocked: true }, status: 'auto' };
    if ((m = /^for each (non-?[a-z]+ )?creature you control, you may have that creature assign its combat damage as though it weren't blocked$/.exec(line))) return { kind: 'static', text: line, asUnblockedMine: { notSub: m[1] ? m[1].replace(/^non-?/, '').trim() : null }, status: 'auto' };
    // Arixmethes: "enters tapped with five slumber counters on it" and "as long as ~ has a slumber counter on it, it's a land"
    if ((m = /^~ enters(?: the battlefield)? tapped with (\w+) ([a-z]+) counters? on it$/.exec(line)) && num(m[1])) return { kind: 'static', text: line, entersWith: { n: num(m[1]), kind: m[2] }, entersTapped: true, status: 'auto' };
    if ((m = /^as long as ~ has an? ([a-z]+) counter on it, it's a land$/.exec(line))) return { kind: 'static', text: line, self: { landWhileCounter: m[1] }, status: 'auto' };
    // Opposition Agent (CR 722 control of a search): the searching opponent's found cards are exiled for you to play
    if (/^you control your opponents while they're searching their libraries$/.test(line)) return { kind: 'static', text: line, oppAgent: true, status: 'auto' };
    // Aven Mindcensor
    if ((m = /^if an opponent would search a library, that player searches the top (\w+) cards of that library instead$/.exec(line)) && num(m[1])) return { kind: 'static', text: line, searchTopN: num(m[1]), status: 'auto' };
    if (/^while an opponent is searching their library, they exile each card they find\. you may play those cards for as long as they remain exiled, and you may spend mana as though it were mana of any color to cast them$/.test(line)) return { kind: 'static', text: line, oppAgentExile: true, status: 'auto' };
    // Caduceus, Staff of Hermes: 'equipped creature gets +5/+5 and has indestructible and "prevent all damage that would be dealt to this creature."' (CR 615)
    { const KWS = 'flying|reach|deathtouch|lifelink|vigilance|haste|first strike|double strike|trample|indestructible|menace|hexproof';
      const pm = new RegExp(`^(equipped|enchanted) creature (?:gets ([+-]\\d+)\\/([+-]\\d+) and )?has ((?:(?:${KWS})(?:, | and |, and ))*)"prevent all damage that would be dealt to ~\\.?"$`).exec(line);
      if (pm) { const kws = (pm[4] || '').split(/, and |, | and /).map(x => x.trim()).filter(Boolean); kws.push('preventalldamage'); return { kind: 'static', text: line, buff: { who: 'attached', p: pm[2] ? +pm[2] : 0, t: pm[3] ? +pm[3] : 0, kws }, status: 'auto' }; } }
    // Brotherhood Regalia: "equipped creature has ward {2} and can't be blocked"
    if ((m = /^(enchanted|equipped) creature has (.+?), is an? ([a-z]+) in addition to its other types, and can't be blocked$/.exec(line))) { const kws = kwSplit(m[2]); if (kws.length) return { kind: 'static', text: line, buff: { who: 'attached', p: 0, t: 0, kws, addSub: m[3][0].toUpperCase() + m[3].slice(1) }, restrict: { who: 'attached', unblockable: true }, status: 'auto' }; }
    if ((m = /^(enchanted|equipped) creature has (.+) and can't be blocked$/.exec(line))) { const kws = kwSplit(m[2]); if (kws.length) return { kind: 'static', text: line, buff: { who: 'attached', p: 0, t: 0, kws }, restrict: { who: 'attached', unblockable: true }, status: 'auto' }; }
    // Bender's Waterskin, Seedborn-style for itself: "untap ~ during each other player's untap step"
    if (/^untap ~ during each other player's untap step$/.test(line)) return { kind: 'static', text: line, untapOthers: 'self', status: 'auto' };
    // Tarmogoyf: "~'s power is equal to the number of card types among cards in all graveyards and its toughness is equal to that number plus 1" (CR 604.3)
    // Port Razer
    if (/^~ can't attack a player it has already attacked this turn$/.test(line)) return { kind: 'static', text: line, self: { noReAttack: true }, status: 'auto' };
    if (/^~'s power is equal to 1 plus the number of card types among cards in your opponents' graveyards$/.test(line)) return { kind: 'static', text: line, self: { cda: { both: false, gyTypesOpp: true, plus: 1 } }, status: 'auto' };
    if (/^~'s power is equal to the number of card types among cards in all graveyards and its toughness is equal to that number plus 1$/.test(line)) return { kind: 'static', text: line, self: { cda: { both: true, gyTypesAll: true, tPlus: 1 } }, status: 'auto' };
    // Death's Shadow: "~ gets -x/-x, where x is your life total"
    if (/^~ gets -x\/-x, where x is your life total$/.test(line)) return { kind: 'static', text: line, self: { p: 0, t: 0, kws: [], perLife: -1 }, status: 'auto' };
    // Faeburrow Elder: "~ gets +1/+1 for each color among permanents you control"
    if (/^~ gets \+1\/\+1 for each color among permanents you control$/.test(line)) return { kind: 'static', text: line, self: { p: 0, t: 0, kws: [], perColors: 1 }, status: 'auto' };
    // Kenrith's Transformation, Darksteel Mutation, Imprisoned in the Moon, Song of the Dryads, Lignify:
    // an aura that makes the permanent it's on into something else (CR 613: types, then abilities, then base P/T)
    { const ov = parseOverlay(line); if (ov) return { kind: 'static', text: line, overlay: ov, status: 'auto' }; }
    // Champion's Helm: "as long as equipped creature is legendary, it has hexproof"
    if ((m = /^as long as (?:enchanted|equipped) creature is legendary, it has (.+)$/.exec(line))) { const kws = kwSplit(m[1]); return { kind: 'static', text: line, buff: { who: 'attached', p: 0, t: 0, kws, ifLegendary: true }, status: kws.length ? 'auto' : 'manual' }; }
    // Combat Research: "as long as enchanted creature is legendary, it gets +1/+1 and has ward {1}"
    if ((m = /^as long as (?:enchanted|equipped) creature is legendary, it gets ([+-]\d+)\/([+-]\d+)(?: and has (.+))?$/.exec(line))) { const kws = m[3] ? kwSplit(m[3]) : []; return { kind: 'static', text: line, buff: { who: 'attached', p: +m[1], t: +m[2], kws, ifLegendary: true }, status: !m[3] || kws.length ? 'auto' : 'manual' }; }
    // Commander's Plate: protection from the colors outside its controller's commanders' color identity
    if ((m = /^equipped creature gets ([+-]\d+)\/([+-]\d+) and has protection from each color that's not in your commander's color identity$/.exec(line))) return { kind: 'static', text: line, buff: { who: 'attached', p: +m[1], t: +m[2], kws: [], protOutsideCmd: true }, status: 'auto' };
    // Legion Loyalty: "creatures you control have myriad" (CR 702.116)
    if (/^creatures you control have myriad$/.test(line)) return { kind: 'static', text: line, buff: { who: 'mine', other: false, p: 0, t: 0, kws: [], trigs: [MYRIAD_TRIG()] }, status: 'auto' };
    // Blade of Selves: "equipped creature has myriad" grants the myriad trigger (CR 702.116)
    if (/^(?:enchanted|equipped) creature has myriad$/.test(line)) return { kind: 'static', text: line, buff: { who: 'attached', p: 0, t: 0, kws: [], trigs: [MYRIAD_TRIG()] }, status: 'auto' };
    // equipment and auras that grant a quoted triggered ability: "equipped creature has \"whenever this creature ...\"" (CR 113.1a)
    // soulbond (CR 702.95c): "as long as ~ is paired with another creature, each of those creatures (both creatures) get(s) ..., has ..."
    { const pm = /^as long as ~ is paired with another creature, (?:each of those creatures|both creatures) (.+)$/.exec(line);
      if (pm) { const g = grantedBuff(pm[1].replace(/^get /, 'gets ').replace(/^have /, 'has '), 'paired'); if (g) return { kind: 'static', text: line, buff: g, status: 'auto' }; } }
    // Angelic Destiny: "enchanted creature gets +4/+4, has flying and first strike, and is an angel in addition to its other types"
    if ((m = /^(enchanted|equipped) creature gets ([+-]\d+)\/([+-]\d+), has ([a-z ,]+?),? and is an? ([a-z]+) in addition to its other types$/.exec(line))) { const kws = kwSplit(m[4]); if (kws.length) return { kind: 'static', text: line, buff: { who: 'attached', p: +m[2], t: +m[3], kws, addSub: m[5][0].toUpperCase() + m[5].slice(1) }, status: 'auto' }; }
    // Black Mage's Rod: 'equipped creature gets +1/+0, has "whenever you cast ...," and is a wizard in addition to its other types'
    if ((m = /^(enchanted|equipped) creature gets ([+-]\d+\/[+-]\d+), has "([^"]+?),?" and is an? ([a-z]+) in addition to its other types$/.exec(line))) {
      const g = grantedBuff(`gets ${m[2]} and has "${m[3]}."`, 'attached');
      if (g && g.trigs) return { kind: 'static', text: line, buff: Object.assign(g, { addSub: m[4][0].toUpperCase() + m[4].slice(1) }), status: 'auto' };
    }
    if ((m = /^(enchanted|equipped) creature ((?:gets [+-]\d+\/[+-]\d+ and )?has .+)$/.exec(line))) {
      const g = grantedBuff(m[2], 'attached');
      if (g && (g.trigs || g.acts)) return { kind: 'static', text: line, buff: g, status: 'auto' };
    }
    // Colossus Hammer: "equipped creature gets +10/+10 and loses flying"
    if ((m = /^(enchanted|equipped) creature (?:gets ([+-]\d+)\/([+-]\d+) and )?loses (flying|reach|trample|haste|vigilance|lifelink|deathtouch|menace|first strike|double strike|hexproof|indestructible)$/.exec(line))) return { kind: 'static', text: line, buff: { who: 'attached', p: m[2] ? +m[2] : 0, t: m[3] ? +m[3] : 0, kws: [], lose: [m[4]] }, status: 'auto' };
    if ((m = /^(enchanted|equipped) creature gets ([+-]\d+)\/([+-]\d+)(?: and has (.+))?$/.exec(line))) { const kws = m[4] ? kwSplit(m[4]) : []; return { kind: 'static', text: line, buff: { who: 'attached', p: +m[2], t: +m[3], kws }, status: m[4] && !kws.length ? 'assist' : 'auto' }; }
    if ((m = /^(enchanted|equipped) creature has (.+)$/.exec(line))) { const kws = kwSplit(m[2]); return { kind: 'static', text: line, buff: { who: 'attached', p: 0, t: 0, kws }, status: kws.length ? 'auto' : 'manual' }; }
    if (/^enchanted creature can't attack or block(?:, and its activated abilities can't be activated)?$/.test(line)) return { kind: 'static', text: line, restrict: Object.assign({ who: 'attached', cantAttack: true, cantBlock: true }, /activated/.test(line) ? { noAct: true } : {}), status: 'auto' };
    // Bloodthirsty Blade, Shiny Impetus: "enchanted/equipped creature gets +2/+0 and is goaded" (CR 701.15)
    if ((m = /^(?:enchanted|equipped) creature (?:gets ([+-]\d+)\/([+-]\d+) and )?is goaded$/.exec(line))) return { kind: 'static', text: line, buff: m[1] ? { who: 'attached', p: +m[1], t: +m[2], kws: [] } : undefined, restrict: { who: 'attached', goaded: true }, status: 'auto' };
    // Ghoulish Impetus: "enchanted creature gets +1/+1, has deathtouch, and is goaded"
    if ((m = /^(?:enchanted|equipped) creature gets ([+-]\d+)\/([+-]\d+), has ([a-z ,]+?),? and is goaded$/.exec(line))) { const kws = kwSplit(m[3]); if (kws.length) return { kind: 'static', text: line, buff: { who: 'attached', p: +m[1], t: +m[2], kws }, restrict: { who: 'attached', goaded: true }, status: 'auto' }; }
    if (/^enchanted creature can't attack$/.test(line)) return { kind: 'static', text: line, restrict: { who: 'attached', cantAttack: true }, status: 'auto' };
    // Glacial Chasm: "creatures you control can't attack" (CR 508.1c) and "prevent all damage that would be dealt to you" (CR 615)
    if ((m = /^creatures you control can't (attack|block|attack or block)$/.exec(line))) return { kind: 'static', text: line, restrict: { who: 'mine', cantAttack: /attack/.test(m[1]), cantBlock: /block/.test(m[1]) }, status: 'auto' };
    if (line === 'prevent all damage that would be dealt to you') return { kind: 'static', text: line, preventYou: true, status: 'auto' };
    if (/^enchanted creature can't block$/.test(line)) return { kind: 'static', text: line, restrict: { who: 'attached', cantBlock: true }, status: 'auto' };
    if (/^enchanted creature doesn't untap during its controller's untap step$/.test(line)) return { kind: 'static', text: line, restrict: { who: 'attached', noUntap: true }, status: 'auto' };
    if ((m = /^(other )?((?:[a-z]+ )*?)creatures you control get ([+-]\d+)\/([+-]\d+)(?: and have (.+))?$/.exec(line))) {
      const kws = m[5] ? kwSplit(m[5]) : [];
      const sub = m[2].trim();
      const colorWords = sub.split(' ').filter(w => COLORS[w]);
      if (sub && !colorWords.length && sub.split(' ').length > 1) return null;
      // Mikaeus, the Unhallowed: "other non-Human creatures"; "nontoken", "nonartifact", "nonblack"
      const nm0 = /^non([a-z]+)$/.exec(sub);
      if (nm0) { const w = nm0[1]; const ex = w === 'token' ? { nontoken: true } : COLORS[w] ? { notColor: COLORS[w] } : /^(artifact|enchantment|legendary|land)$/.test(w) ? { notType: w } : { notSubtype: w }; return { kind: 'static', text: line, buff: Object.assign({ who: 'mine', other: !!m[1], subtype: null, color: null, p: +m[3], t: +m[4], kws }, ex), status: m[5] && !kws.length ? 'assist' : 'auto' }; }
      return { kind: 'static', text: line, buff: { who: 'mine', other: !!m[1], subtype: sub && !colorWords.length ? sub : null, color: colorWords.length ? COLORS[colorWords[0]] : null, p: +m[3], t: +m[4], kws }, status: m[5] && !kws.length ? 'assist' : 'auto' };
    }
    // creature-type lords written with the plural type: "other elves you control get +1/+1", "saprolings you control get +2/+2 and have haste"
    if ((m = /^(other )?([a-z]+) you control (?:get ([+-]\d+)\/([+-]\d+)(?: and have (.+))?|have (.+))$/.exec(line)) && /s$|^merfolk$|^kithkin$|^sliver$/.test(m[2]) && !TYPE_PLURALS.test(m[2]) && !GROUP_NOT_SUB.has(m[2]) && !COLORS[m[2]] && !/^(?:nontokens|nonlands|attackers|blockers|creatures)$/.test(m[2])) {
      const kt = m[5] || m[6]; const kws = kt ? kwSplit(kt) : [];
      if (!kt || kws.length) return { kind: 'static', text: line, buff: { who: 'mine', other: !!m[1], subtype: singular(m[2]), color: null, p: m[3] ? +m[3] : 0, t: m[4] ? +m[4] : 0, kws }, status: 'auto' };
    }
    if ((m = /^attacking creatures you control (?:get ([+-]\d+)\/([+-]\d+)(?: and )?)?(?:have (.+))?$/.exec(line)) && (m[1] || m[3])) { const kws = m[3] ? kwSplit(m[3]) : []; return !m[3] || kws.length ? { kind: 'static', text: line, buff: { who: 'mine', attacking: true, p: m[1] ? +m[1] : 0, t: m[2] ? +m[2] : 0, kws }, status: 'auto' } : null; }
    if ((m = /^~ and other (permanents|creatures) you control have (.+)$/.exec(line))) { const kws = kwSplit(m[2]); return kws.length ? { kind: 'static', text: line, buff: { who: 'mine', p: 0, t: 0, kws, perms: m[1] === 'permanents' }, status: 'auto' } : null; }
    // Avacyn, Angel of Hope: "other permanents you control have indestructible"
    if ((m = /^(other )?(?:nonland )?permanents you control have (.+)$/.exec(line)) && !/nonland/.test(line)) { const kws = kwSplit(m[2]); if (kws.length) return { kind: 'static', text: line, buff: { who: 'mine', other: !!m[1], p: 0, t: 0, kws, perms: true }, status: 'auto' }; }
    if ((m = /^(other )?(artifacts|enchantments|lands) you control have (.+)$/.exec(line)) && !/"/.test(line)) { const kws = kwSplit(m[3]); if (kws.length) return { kind: 'static', text: line, buff: { who: 'mine', other: !!m[1], p: 0, t: 0, kws, perms: true, subtype: m[2].replace(/s$/, '') }, status: 'auto' }; }
    // Sephara: "other creatures you control with flying have indestructible"; "creatures you control with flying get +1/+1"
    if ((m = /^(other )?creatures you control with (flying|defender|deathtouch|lifelink|trample|haste|vigilance|reach|menace|first strike|toxic) (?:get ([+-]\d+)\/([+-]\d+)(?: and have (.+))?|have (.+))$/.exec(line))) { const kws = kwSplit(m[5] || m[6] || ''); if (m[3] || kws.length) return { kind: 'static', text: line, buff: { who: 'mine', other: !!m[1], p: m[3] ? +m[3] : 0, t: m[4] ? +m[4] : 0, kws, withKw: m[2] }, status: 'auto' }; }
    if ((m = /^(other )?creatures you control have (.+)$/.exec(line))) { const kws = kwSplit(m[2]); return kws.length ? { kind: 'static', text: line, buff: { who: 'mine', other: !!m[1], p: 0, t: 0, kws }, status: 'auto' } : null; }
    // Kodama of the West Tree: modified means it has a counter, an Equipment, or your Aura (CR 700.9)
    // Greater Auramancy: "enchanted creatures you control have shroud"
    if ((m = /^enchanted creatures you control have (.+)$/.exec(line))) { const kws = kwSplit(m[1]); if (kws.length) return { kind: 'static', text: line, buff: { who: 'mine', other: false, enchanted: true, p: 0, t: 0, kws }, status: 'auto' }; }
    if ((m = /^(other )?modified creatures you control have (.+)$/.exec(line))) { const kws = kwSplit(m[2]); if (kws.length) return { kind: 'static', text: line, buff: { who: 'mine', other: !!m[1], modified: true, p: 0, t: 0, kws }, status: 'auto' }; }
    // Saryth: "other tapped creatures you control have deathtouch", "other untapped creatures you control have hexproof"
    if ((m = /^(other )?(tapped|untapped) creatures you control have (.+)$/.exec(line))) { const kws = kwSplit(m[3]); if (kws.length) return { kind: 'static', text: line, buff: { who: 'mine', other: !!m[1], p: 0, t: 0, kws, tapped: m[2] === 'tapped' }, status: 'auto' }; }
    // Teysa Karlov: "creature tokens you control have vigilance and lifelink"
    // Gleaming Overseer: "zombie tokens you control have hexproof and menace" (tokens of one creature type)
    if ((m = /^([a-z]+) tokens you control have (.+)$/.exec(line)) && !/^(?:creature|artifact|enchantment|land|other|nontoken)$/.test(m[1]) && !GROUP_NOT_SUB.has(m[1])) { const kws = kwSplit(m[2]); if (kws.length) return { kind: 'static', text: line, buff: { who: 'mine', other: false, subtype: m[1], color: null, p: 0, t: 0, kws, token: true }, status: 'auto' }; }
    if ((m = /^creature tokens you control have (.+)$/.exec(line))) { const kws = kwSplit(m[1]); if (kws.length) return { kind: 'static', text: line, buff: { who: 'mine', other: false, p: 0, t: 0, kws, token: true }, status: 'auto' }; }
    if (/^if a creature dying causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time$/.test(line)) return { kind: 'static', text: line, trigDoubleEv: { dies: true }, status: 'auto' };
    // Cyberdrive Awakener: "other artifact creatures you control have flying"; one creature type, card type or color
    if ((m = /^(other )?([a-z]+) creatures you control have (.+)$/.exec(line)) && !/^(?:modified|attacking|blocking|tapped|untapped|token|nontoken|equipped|enchanted|nonartifact|noncreature|non[a-z]+)$/.test(m[2])) {
      const kws = kwSplit(m[3]);
      if (kws.length) return { kind: 'static', text: line, buff: { who: 'mine', other: !!m[1], subtype: COLORS[m[2]] ? null : m[2], color: COLORS[m[2]] || null, p: 0, t: 0, kws }, status: 'auto' };
    }
    // Herald of Secret Streams: "creatures you control with +1/+1 counters on them can't be blocked"
    // Gold-Forged Thopteryx: "each legendary permanent you control has ward {2}"
    if ((m = /^each legendary (permanent|creature) you control has (ward \{\d+\})$/.exec(line))) { const kws = kwSplit(m[2]); if (kws.length) return { kind: 'static', text: line, buff: Object.assign({ who: 'mine', other: false, p: 0, t: 0, kws, legendary: true }, m[1] === 'permanent' ? { perms: true } : {}), status: 'auto' }; }
    // Innkeeper's Talent, Rishkar: "creatures/permanents you control with (+1/+1) counters on them have ward {1}"
    if ((m = /^(other )?(creatures|permanents) you control with (?:(?:a|one or more) )?(?:(\+1\/\+1|-1\/-1|[a-z]+) )?counters? on (?:it|them) (?:have|gain) (.+)$/.exec(line)) && !/"/.test(line)) { const kws = kwSplit(m[4]); if (kws.length) return { kind: 'static', text: line, buff: Object.assign({ who: 'mine', other: !!m[1], p: 0, t: 0, kws, withCounter: m[3] || '*' }, m[2] === 'permanents' ? { perms: true } : {}), status: 'auto' }; }
    if ((m = /^(other )?creatures you control with (?:a |one or more )?(?:(\+1\/\+1|-1\/-1|[a-z]+) )?counters? on (?:it|them) get ([+-]\d+)\/([+-]\d+)$/.exec(line))) return { kind: 'static', text: line, buff: { who: 'mine', other: !!m[1], p: +m[3], t: +m[4], kws: [], withCounter: m[2] || '*' }, status: 'auto' };
    // Vorinclex, Monstrous Raider: an opponent puts half as many counters, rounded down
    if (/^if an opponent would put one or more counters on a permanent or player, they put half that many of each of those kinds of counters on that permanent or player instead, rounded down$/.test(line)) return { kind: 'static', text: line, repl: { counterHalfOpp: true }, status: 'auto' };
    if (/^if you would put one or more counters on a permanent or player, put twice that many of each of those kinds of counters on that permanent or player instead$/.test(line)) return { kind: 'static', text: line, repl: { counterMultYou: 2 }, status: 'auto' };
    if ((m = /^(other )?creatures you control with (?:a )?(\+1\/\+1|-1\/-1|\w+) counters? on (?:it|them) can't be blocked$/.exec(line))) return { kind: 'static', text: line, buff: { who: 'mine', other: !!m[1], p: 0, t: 0, kws: [], withCounter: m[2], unblockable: true }, status: 'auto' };
    // Toxrill, the Corrosive: "creatures you don't control get -1/-1 for each slime counter on them"
    if ((m = /^creatures (?:you don't control|your opponents control) get ([+-]\d+)\/([+-]\d+) for each ([a-z]+) counter on them$/.exec(line))) return { kind: 'static', text: line, buff: { who: 'theirs', p: +m[1], t: +m[2], kws: [], perOwnCtr: m[3] }, status: 'auto' };
    if ((m = /^creatures (?:your opponents control|you don't control) get ([+-]\d+)\/([+-]\d+)$/.exec(line))) return { kind: 'static', text: line, buff: { who: 'theirs', p: +m[1], t: +m[2], kws: [] }, status: 'auto' };
    // Maskwood Nexus, Mistform Ultimus: every creature type (CR 205.3m); the table reads it wherever creature types are checked
    if (/^creatures you control are every creature type(?:\. the same is true for creature spells you control and creature cards you own that aren't on the battlefield)?$/.test(line)) return { kind: 'static', text: line, everyType: true, status: 'auto' };
    if (/^~ is every creature type$/.test(line)) return { kind: 'static', text: line, everyTypeSelf: true, status: 'auto' };
    // Archetypes (Archetype of Imagination): "creatures your opponents control lose flying and can't have or gain flying" (CR 613.1f)
    if ((m = /^creatures your opponents control lose (flying|trample|first strike|deathtouch|hexproof|lifelink|menace|reach|haste|vigilance|indestructible|double strike) and can't have or gain \1$/.exec(line))) return { kind: 'static', text: line, oppLoseKw: m[1], status: 'auto' };
    if (/^~ can't block$/.test(line)) return { kind: 'static', text: line, self: { cantBlock: true }, status: 'auto' };
    // unleash (CR 702.98): you may have it enter with a +1/+1 counter; it can't block while it has one
    if (/^unleash$/.test(line) || /^you may have ~ enter(?: the battlefield)? with a \+1\/\+1 counter on it\. it can't block as long as it has a \+1\/\+1 counter on it$/.test(line)) return { kind: 'static', text: line, unleash: true, self: { cantBlockIfCounter: true }, status: 'auto' };
    if (/^~ attacks each (?:combat|turn) if able$/.test(line)) return { kind: 'static', text: line, self: { mustAttack: true }, status: 'auto' };
    // Collector Ouphe, Null Rod, Cursed Totem, Linvala, Keeper of Silence: mana abilities included (CR 605)
    if ((m = /^activated abilities of (artifacts|creatures|lands|planeswalkers)( your opponents control| you control)? can't be activated$/.exec(line))) return { kind: 'static', text: line, restrict: { who: 'actsLock', kind: m[1].replace(/s$/, ''), ctrl: !m[2] ? null : /opponents/.test(m[2]) ? 'opp' : 'you', noAct: true }, status: 'auto' };
    // Marvin, Murderous Mimic: "~ has all activated abilities of creatures you control that don't have the same name as ~"
    if (/^~ has all activated abilities of creatures you control that don't have the same name as ~$/.test(line)) return { kind: 'static', text: line, mimicActs: { from: 'myCreatures', notSameName: true }, status: 'auto' };
    // Necrotic Ooze: "as long as ~ is on the battlefield, it has all activated abilities of all creature cards in all graveyards"
    if (/^(?:as long as ~ is on the battlefield, it|~) has all activated abilities of all creature cards in all graveyards$/.test(line)) return { kind: 'static', text: line, mimicActs: { from: 'allGraveyards' }, status: 'auto' };
    // Alexios, Deimos of Kosmos: "~ attacks each combat if able, can't be sacrificed, and can't attack its owner"
    { const sl = /^~ (attacks each combat if able|can't be sacrificed|can't attack its owner)(?:(?:,| and|, and) (attacks each combat if able|can't be sacrificed|can't attack its owner))*$/.test(line) ? line.slice(2).split(/, and |, | and /) : null;
      if (sl && sl.every(x => /^(attacks each combat if able|can't be sacrificed|can't attack its owner)$/.test(x))) {
        const self = {}; sl.forEach(x => { if (/^attacks/.test(x)) self.mustAttack = true; else if (/sacrificed/.test(x)) self.noSac = true; else self.noAtkOwner = true; });
        return { kind: 'static', text: line, self, status: 'auto' };
      } }
    // Control Magic, Mind Control: "you control enchanted creature" for as long as the Aura stays on it (CR 613.1b, 303.4)
    if (/^you control enchanted (?:creature|permanent|artifact|land|planeswalker)$/.test(line)) return { kind: 'static', text: line, controlAttached: true, status: 'auto' };
    // Sea Serpent: "~ can't attack unless defending player controls an Island" (CR 508.1c)
    if ((m = /^~ can't attack unless defending player controls an? (\w+)$/.exec(line))) return { kind: 'static', text: line, atkUnlessDef: m[1], status: 'auto' };
    // Familiar Ground, Charging Rhino: "~ can't be blocked by more than one creature" (CR 509.1c)
    // a blocking requirement (CR 509.1c): the defending player has to block it with at least one creature that can
    if (line === '~ must be blocked if able') return { kind: 'static', text: line, mustBeBlocked: true, status: 'auto' };
    // Silent Arbiter, Caverns of Despair, Crawlspace: a cap on how many creatures attack or block each combat (CR 508.1c, 509.1c)
    // The Eternal Wanderer: "no more than one creature can attack ~ each combat"
    if ((m = /^no more than (one|two|three) creatures? can attack ~ each combat$/.exec(line))) return { kind: 'static', text: line, combatLimit: { kind: 'attack', n: num(m[1]), self: true }, status: 'auto' };
    if ((m = /^no more than (one|two|three) creatures? can (attack|block)( you)? each combat$/.exec(line))) return { kind: 'static', text: line, combatLimit: { kind: m[2], n: num(m[1]), you: !!m[3] }, status: 'auto' };
    if ((m = /^~ can't be blocked by more than (one|two|three) creatures?$/.exec(line))) return { kind: 'static', text: line, maxBlockers: num(m[1]), status: 'auto' };
    // Rubinia Soulsinger: "you may choose not to untap ~ during your untap step". The card's "Doesn't untap" switch is that choice (CR 502.3)
    if (/^you may choose not to untap ~ during your untap step$/.test(line)) return { kind: 'static', text: line, mayNoUntap: true, status: 'auto' };
    // kicker: "if ~ was kicked, it enters with two +1/+1 counters on it" (CR 614.1c)
    // Nine-Lives Familiar: "~ enters with eight revival counters on it if you cast it" (CR 614.1c)
    if ((m = /^~ enters with (\w+) ([+-]1\/[+-]1|[a-z]+) counters? on it if you cast it$/.exec(line)) && num(m[1]) > 0) return { kind: 'static', text: line, entersWith: { n: num(m[1]), kind: m[2], ifCast: true }, status: 'auto' };
    if ((m = /^if ~ was kicked, it enters with (\w+) ([+-]1\/[+-]1|\w+) counters? on it$/.exec(line))) return { kind: 'static', text: line, entersWith: { n: num(m[1]), kind: m[2], ifKicked: true }, status: 'auto' };
    if (/^~ can't attack$|^~ can't attack or block$/.test(line)) return { kind: 'static', text: line, self: { cantAttack: true, cantBlock: /block/.test(line) }, status: 'auto' };
    if (/^~ can't be blocked$/.test(line)) return { kind: 'static', text: line, self: { unblockable: true }, status: 'auto' };
    if ((m = /^you may cast (spells|creature spells|artifact spells|instant and sorcery spells|enchantment spells|noncreature spells|(?:green |blue |white |black |red )?creature spells) as though they had flash$/.exec(line))) { if (m[1] === 'noncreature spells') return { kind: 'static', text: line, flashAll: { kinds: null, not: 'creature' }, status: 'auto' }; const k = /creature/.test(m[1]) ? ['creature'] : /artifact/.test(m[1]) ? ['artifact'] : /enchantment/.test(m[1]) ? ['enchantment'] : /sorcery/.test(m[1]) ? ['sorcery'] : null; return /^(?:green|blue|white|black|red) /.test(m[1]) ? { kind: 'static', text: line, status: 'manual' } : { kind: 'static', text: line, flashAll: { kinds: k }, status: 'auto' }; }
    if (/^if an opponent would begin an extra turn, that player skips that turn instead$/.test(line)) return { kind: 'static', text: line, oppSkipExtra: true, status: 'auto' };
    if (/^the "legend rule" doesn't apply to (?:permanents|creatures) you control$/.test(line)) return { kind: 'static', text: line, noLegendRule: true, status: 'auto' };
    if (/^creatures you control can boast twice during each of your turns rather than once$/.test(line)) return { kind: 'static', text: line, boastTwice: true, status: 'auto' };
    // Sephiroth, One-Winged Angel: "as this creature transforms into ~, you get an emblem with ..." (CR 712.8, 614.1e)
    if ((m = /^as (?:~|this creature|this permanent) transforms into ~, you get an emblem with "(.+?)\.?"$/.exec(line))) {
      const a = analyze({ name: 'Emblem', typeLine: 'Emblem', oracle: m[1] });
      return { kind: 'static', text: line, transformEmblem: m[1], status: a && a.coverage === 'full' ? 'auto' : 'manual' };
    }
    // Electro, Assaulting Battery, Upwelling: the table keeps no mana pool (mana is paid by hand), so keeping unspent mana changes nothing here
    if (/^(?:you|players) don't lose unspent (?:(?:white|blue|black|red|green|colorless) )?mana as steps and phases end$/.test(line)) return { kind: 'static', text: line, status: 'none' };
    // Tekuthal, Inquiry Dominus (CR 614.1a: a replacement for your proliferating)
    if (/^if you would proliferate, proliferate twice instead$/.test(line)) return { kind: 'static', text: line, prolifTwice: true, status: 'auto' };
    if (/^creatures you control can boast twice$/.test(line)) return { kind: 'static', text: line, boastTwice: true, status: 'auto' };
    // Liberator, Urza's Battlethopter: "you may cast colorless spells and artifact spells as though they had flash"
    if (/^you may cast colorless spells and artifact spells as though they had flash$/.test(line)) return { kind: 'static', text: line, flashAll: { kinds: ['artifact'], orColorless: true }, status: 'auto' };
    if ((m = /^you may cast (aura|equipment|aura and equipment|equipment and aura) spells as though they had flash$/.exec(line))) return { kind: 'static', text: line, flashAll: { kinds: null, subs: m[1].split(' and ') }, status: 'auto' };
    if (/^~ can't block and can't be blocked$/.test(line)) return { kind: 'static', text: line, self: { cantBlock: true, unblockable: true }, status: 'auto' };
    // Clone, Phyrexian Metamorph, Spark Double (CR 707.2, 614.1c)
    if (/^as ~ enters(?: the battlefield)?, you may have it become a copy of any creature on the battlefield until end of turn, except it has haste$/.test(line)) return { kind: 'static', text: line, clone: { kind: 'creature', mine: false, eot: true, haste: true }, status: 'auto' };
    if ((m = /^you may have ~ enter(?: the battlefield)?( tapped)? as a copy of (?:any|a|an|another) (artifact or creature|artifact or enchantment|creature or planeswalker|creature|artifact|enchantment|equipment|land|permanent|nonland permanent)( you control)?(?: on the battlefield)?( with mana value less than or equal to the amount of mana spent to cast ~)?(?:, except (.+))?$/.exec(line))) {
      const tapped = !!m[1]; const spentCap = !!m[4]; m = [m[0], m[2], m[3], m[5]];
      const clone = { kind: m[1], mine: !!m[2] }; if (tapped) clone.tapped = true; if (spentCap) clone.mvMaxSpent = true;
      let ex = m[3] || '', ok = true;
      ex = ex.replace(/it's an? (artifact|enchantment|creature) in addition to its other types/, (_, t) => { clone.addType = t[0].toUpperCase() + t.slice(1); return ''; });
      ex = ex.replace(/it enters with an additional \+1\/\+1 counter on it if it's a creature, it enters with an additional loyalty counter on it if it's a planeswalker/, () => { clone.plus = true; return ''; });
      ex = ex.replace(/(?:,? and )?it isn't legendary/, () => { clone.notLegendary = true; return ''; });
      // Flesh Duplicate: "except it has vanishing 3 if that creature doesn't have vanishing" (CR 707.9b)
      ex = ex.replace(/(?:,? and )?it has vanishing (\d+) if that creature doesn't have vanishing/, (_, n) => { clone.vanishingIfNone = +n; return ''; });
      // Chameleon, Master of Disguise: "except his name is Chameleon, Master of Disguise" (CR 707.9b)
      ex = ex.replace(/(?:,? and )?(?:its|his|her|their) name is ~/, () => { clone.keepName = true; return ''; });
      // Sakashima of a Thousand Faces: "except it has ~'s other abilities" (CR 707.9b)
      ex = ex.replace(/(?:,? and )?it has ~'s other abilities/, () => { clone.keepOwn = true; return ''; });
      // Mockingbird: "it's a Bird in addition to its other types and it has flying"
      // Phantasmal Image: "and it has \"when ~ becomes the target of a spell or ability, sacrifice it.\"" (a granted ability is part of the copy, CR 707.9a)
      ex = ex.replace(/(?:,? and )?it has "([^"]+)"/, (_, q) => { clone.addOracle = q.replace(/~/g, 'this creature').replace(/^\w/, ch => ch.toUpperCase()); return ''; });
      ex = ex.replace(/it's an? ([a-z]+(?: [a-z]+)?) in addition to its other types(?:,? and it has ([a-z ]+))?/, (_, t, k) => { clone.addSub = t.split(' ').map(w => w[0].toUpperCase() + w.slice(1)).join(' '); if (k) clone.addKws = kwSplit(k); return ''; });
      if (ex.replace(/[ ,]|and/g, '')) ok = false;
      return { kind: 'static', text: line, clone, status: ok ? 'auto' : 'assist' };
    }
    if ((m = /^(enchanted|equipped) creature can't be blocked(?: and has (.+))?$/.exec(line))) { const kws = m[2] ? kwSplit(m[2]) : []; return { kind: 'static', text: line, buff: { who: 'attached', p: 0, t: 0, kws }, restrict: { who: 'attached', unblockable: true }, status: m[2] && !kws.length ? 'assist' : 'auto' }; }
    // Ethereal Armor: "... for each enchantment you control and has first strike"
    if ((m = /^(?:equipped|enchanted) creature gets \+(\d+)\/\+(\d+) for each (land|artifact|creature|enchantment|artifact and\/or enchantment|artifact and enchantment) you control and has (.+)$/.exec(line))) { const kws = kwSplit(m[4]); if (kws.length) return { kind: 'static', text: line, buff: { who: 'attached', p: 0, t: 0, kws, per: { kind: / and/.test(m[3]) ? 'artifact|enchantment' : m[3], p: +m[1], t: +m[2] } }, status: 'auto' }; }
    // Jin-Gitaxias, Core Augur: "each opponent's maximum hand size is reduced by seven" (CR 402.2)
    if ((m = new RegExp(`^each opponent's maximum hand size is reduced by ${NUM}$`).exec(line)) && typeof num(m[1]) === 'number') return { kind: 'static', text: line, oppMaxHandLess: num(m[1]), status: 'auto' };
    // Mantle of the Ancients: "+1/+1 for each aura and equipment attached to it" (itself included)
    if ((m = /^(?:equipped|enchanted) creature gets \+(\d+)\/\+(\d+) for each (aura and equipment|aura|equipment|aura and\/or equipment) attached to it(?: and has (.+))?$/.exec(line)) && (!m[4] || kwSplit(m[4]).length)) return { kind: 'static', text: line, buff: { who: 'attached', p: 0, t: 0, kws: m[4] ? kwSplit(m[4]) : [], perAttached: { kinds: m[3].split(/ and(?:\/or)? /), p: +m[1], t: +m[2] } }, status: 'auto' };
    // Lion Sash: "equipped creature gets +1/+1 for each +1/+1 counter on ~"
    if ((m = /^(?:equipped|enchanted) creature gets \+(\d+)\/\+(\d+) for each ([+-]1\/[+-]1|\w+) counter on ~$/.exec(line))) return { kind: 'static', text: line, buff: { who: 'attached', p: 0, t: 0, kws: [], perSrcCtr: { kind: m[3], p: +m[1], t: +m[2] } }, status: 'auto' };
    if ((m = /^(?:equipped|enchanted) creature gets \+(\d+)\/\+(\d+) for each aura you control (?:that's|that is) attached to a creature$/.exec(line))) return { kind: 'static', text: line, buff: { who: 'attached', p: 0, t: 0, kws: [], per: { kind: 'aura', attachedCreature: true, p: +m[1], t: +m[2] } }, status: 'auto' };
    // Ancestral Mask: "enchanted creature gets +2/+2 for each other enchantment on the battlefield"
    if ((m = /^(?:equipped|enchanted) creature gets \+(\d+)\/\+(\d+) for each (other )?(land|artifact|creature|enchantment) on the battlefield$/.exec(line))) return { kind: 'static', text: line, buff: { who: 'attached', p: 0, t: 0, kws: [], per: { kind: m[4], all: true, other: !!m[3], p: +m[1], t: +m[2] } }, status: 'auto' };
    if ((m = /^(?:equipped|enchanted) creature gets \+(\d+)\/\+(\d+) for each (land|artifact|creature|enchantment|artifact and\/or enchantment|artifact and enchantment) you control$/.exec(line))) return { kind: 'static', text: line, buff: { who: 'attached', p: 0, t: 0, kws: [], per: { kind: / and/.test(m[3]) ? 'artifact|enchantment' : m[3], p: +m[1], t: +m[2] } }, status: 'auto' };
    if ((m = /^as ~ enters(?: the battlefield)?, choose artifact, creature, enchantment, instant, or sorcery$/.exec(line))) return { kind: 'static', text: line, chooseOnEnter: 'card type', status: 'auto' };
    if ((m = /^as long as ~ is in your graveyard and you control an? (mountain|forest|plains|island|swamp), creatures you control have ([a-z ]+)$/.exec(line)) && kwSplit(m[2]).length) return { kind: 'static', text: line, graveHaste: m[1], graveKws: kwSplit(m[2]), status: 'auto' };
    // Ashaya: "nontoken creatures you control are Forest lands in addition to their other types" (CR 205.1b, 305.6)
    if ((m = /^(nontoken creatures|creatures|other creatures) you control are (?:an? )?(?:(plains|island|swamp|mountain|forest|[a-z]+) )?(lands?|artifacts?|enchantments?) in addition to their other types$/.exec(line))) {
      const ty = m[3].replace(/s$/, ''); const cap = (w) => w[0].toUpperCase() + w.slice(1);
      return { kind: 'static', text: line, groupType: { adj: m[1] === 'nontoken creatures' ? ['nontoken'] : [], other: m[1] === 'other creatures', type: cap(ty), sub: m[2] ? cap(m[2]) : null }, status: 'auto' };
    }
    if (/^lands you control are every basic land type in addition to their other types$/.test(line)) return { kind: 'static', text: line, allBasicTypes: true, status: 'none' };
    if (/^treasures you control have "/.test(line)) return { kind: 'static', text: line, status: 'none' };
    if (/^~ can't be blocked except by two or more creatures$/.test(line)) return { kind: 'static', text: line, self: { menace: true }, status: 'auto' };
    // Pathrazer of Ulamog: "~ can't be blocked except by three or more creatures" (CR 509.1b)
    if ((m = new RegExp(`^~ can't be blocked except by ${NUM} or more creatures$`).exec(line)) && num(m[1]) > 2) return { kind: 'static', text: line, minBlockers: num(m[1]), status: 'auto' };
    if (/^~ attacks each (?:combat|turn) if able$/.test(line)) return { kind: 'static', text: line, status: 'assist', reminder: true };
    if (/^(?:other )?(?:nontoken )?creatures you control have riot$/.test(line)) return { kind: 'static', text: line, grantRiot: { nontoken: /nontoken/.test(line), other: /^other/.test(line) }, status: 'auto' };
    if (/^~ can block only creatures with flying$/.test(line)) return { kind: 'static', text: line, self: { blockOnlyFlyers: true }, status: 'auto' };
    // Charging Rhino style: "creatures with power less than ~'s power can't block it"
    // Defend the Rider's Pilot: "this token saddles mounts and crews vehicles as though its power were 2 greater"
    if ((m = /^~ (?:saddles mounts and crews vehicles|crews vehicles and saddles mounts|crews vehicles|saddles mounts) as though its power were (\d+) greater$/.exec(line))) return { kind: 'static', text: line, crewBonus: +m[1], status: 'auto' };
    if (/^creatures with power less than ~'s power can't block it$/.test(line)) return { kind: 'static', text: line, self: { evadeLessPow: true }, status: 'auto' };
    if ((m = /^~ can't be blocked by creatures with power (\d+) or (less|greater)$/.exec(line))) return { kind: 'static', text: line, self: m[2] === 'less' ? { evadePowMax: +m[1] } : { evadePowMin: +m[1] }, status: 'auto' };
    if ((m = /^~ can't be blocked by (artifact|black|white|blue|red|green|legendary|nontoken) creatures$/.exec(line))) return { kind: 'static', text: line, self: { evadeKind: m[1] }, status: 'auto' };
    if (/^if you tap a permanent for mana, it produces (?:twice|three times) as much of that mana instead$|^for each \{[wubrg]\} in a cost, you may pay 2 life rather than pay that mana$|^(?:nonartifact |noncreature |creature |artifact )?spells you cast have (?:improvise|convoke|delve|affinity for artifacts)$|^activated abilities of (?:creatures|artifacts|lands|permanents|planeswalkers|[a-z]+s) you control cost \{\d+\} less to activate(?:\. this effect can't reduce the mana in that cost to less than one mana)?$/.test(line)) return { kind: 'static', text: line, status: 'none' };
    // As Foretold: an alternative cost is a casting permission; mana is paid by tapping, so there is nothing to enforce
    // Rooftop Storm: mana is paid by hand at the table, so a free alternative cost needs nothing from the engine
    if (/^you may pay \{0\} rather than pay the mana cost for (?:[a-z]+ )?(?:creature |artifact |instant |sorcery )?spells you cast$/.test(line)) return { kind: 'static', text: line, status: 'none' };
    if (/^once each turn, you may pay \{0\} rather than pay the mana cost for a spell you cast with mana value x or less, where x is the number of \w+ counters on ~$/.test(line)) return { kind: 'static', text: line, status: 'none' };
    if (/^(?:~|this spell) costs \{|^spells? .* cost \{|^spells cost \{\d+\} (?:less|more) to cast$|^each spell costs \{\d+\} more to cast except during its controller's turn$|^each spell you cast that's .* costs \{\d+\} (?:less|more) to cast$|^equipment you control have equip \{0\} as long as you control three or more artifacts$|^(?:[a-z]+ )+spells?(?: [a-z0-9 ]+?)? cost \{\d+\} (?:less|more)|^as an additional cost to cast (?:this spell|~)|^you may cast spells from your hand without paying their mana costs$|^(?:[a-z]+ )+spells you cast have affinity for [a-z]+$|^you may cast [a-z]+ spells without paying their mana costs$|^during your turn, spells you cast cost \{\d+\} less to cast for each creature you control with power \d+ or greater$|^~ can't be countered$|^this spell can't be countered$|^you may cast ~ |^flash$|^the first (?:[a-z]+ )*spell you cast each turn costs \{\d+\} less to cast$/.test(line)) {
      // cost changes and casting permissions: nothing for the table to enforce (mana is paid by tapping)
      if (/^as an additional cost to cast/.test(line)) {
        const add = /additional cost to cast (?:this spell|~), (.+)$/.exec(line);
        const ac = add ? add[1] : '';
        let cost = null, mm;
        const one = (t) => { let q; if ((q = new RegExp(`^sacrifice ${NUM} (.+?)$`).exec(t))) return { sac: { n: num(q[1]), kind: q[2].replace(/s$/, '') } }; if ((q = new RegExp(`^discard ${NUM} cards?$`).exec(t))) return { discard: num(q[1]) }; if ((q = /^pay (\d+) life$/.exec(t))) return { life: +q[1] }; if ((q = /^pay ((?:\{[^}]+\})+)$/.exec(t))) return { mana: q[1] }; return null; };
        if ((mm = /^(.+?) or (.+)$/.exec(ac)) && !one(ac)) {
          // Bitter Triumph, Redirect Lightning: the caster picks one of two additional costs
          const b = mm[2].replace(/^pay (\{)/, 'pay $1'), a2 = one(mm[1]), b2 = one(/^\{/.test(b) ? 'pay ' + b : b);
          if (a2 && b2 && typeof (a2.sac ? a2.sac.n : 1) === 'number' && typeof (b2.sac ? b2.sac.n : 1) === 'number') cost = { or: [a2, b2], labels: [mm[1], /^\{/.test(b) ? 'pay ' + b : b] };
        } else cost = one(ac);
        if (cost && cost.mana) cost = null;
        return { kind: 'static', text: line, additionalCost: ac, cost, status: cost && typeof (cost.sac ? cost.sac.n : 1) === 'number' ? 'auto' : 'manual' };
      }
      return { kind: 'static', text: line, status: 'none' };
    }
    if ((m = /^enchant (.+)$/.exec(line))) return { kind: 'keyword', text: line, status: 'auto', keyword: { name: 'enchant', param: m[1], status: 'auto' } };
    return null;
  }

  // ── Modal spells ───────────────────────────────────────
  // the hint parseTrigger worked out for its last body ("that player" is the damaged player, and so on)
  let lastTrigHint = null;
  function parseModal(lines, i, hint) {
    const head = lines[i];
    // the Seasons (Bloomburrow): "choose up to five {p} worth of modes. you may choose the same mode more than once." (CR 700.2h)
    { const pw = /^choose up to (\w+) \{p\} worth of modes\.?(?: you may choose the same mode more than once\.?)?$/.exec(head);
      if (pw) {
        const budget = num(pw[1]); if (typeof budget !== 'number') return null;
        const costs = [], effs = []; let j = i + 1;
        while (j < lines.length) { const mm = /^((?:\{p\})+) — (.+?)\.?$/.exec(lines[j]); if (!mm) break; costs.push(mm[1].length / 3); effs.push(parseEffect(mm[2], { label: lines[j] }, hint ? Object.assign({}, hint) : undefined)); j++; }
        if (!effs.length) return null;
        const status = effs.every(e => e.status === 'auto' || e.status === 'none') ? 'auto' : effs.some(e => e.status !== 'manual') ? 'assist' : 'manual';
        return { node: { kind: 'modal', text: head, choose: budget, upTo: true, budget, costs, repeat: /same mode more than once/.test(head), effects: effs, status }, next: j };
      }
    }
    const m = /^choose (one|two|three|one or both|one or more|any number|up to (?:one|two|three))(?: that hasn't been chosen(?: this turn)?)?(?: at random)? ?—?$/.exec(head.replace(/\s*—\s*$/, ' —').replace(/ —$/, ''));
    if (!/^choose (one|two|three|one or both|one or more|any number|up to \w+)\b/.test(head)) return null;
    const modes = [];
    let j = i + 1;
    while (j < lines.length && /^[•▪●]\s*/.test(lines[j])) { modes.push(lines[j].replace(/^[•▪●]\s*/, '')); j++; }
    // modes may also sit on the same line after the dash ("choose one — • a • b")
    if (!modes.length && /•/.test(head)) head.split('•').slice(1).forEach(x => modes.push(x.trim()));
    if (!modes.length) return null;
    const pick = /choose (one|two|three)\b(?! or)/.exec(head);
    const upN = /choose up to (one|two|three)\b/.exec(head);
    const count = pick ? num(pick[1]) : upN ? Math.min(num(upN[1]), modes.length) : /one or both/.test(head) ? 2 : modes.length;
    const effects = modes.map(t => {
      const named = /^([^—]{1,40}) — (.+)$/.exec(t);
      // tiered: "cure — {1} — effect" names the mode and its extra cost before the effect
      return parseEffect((named ? named[2] : t).replace(/^(?:\{[^}]+\})+ — /, ''), { label: t }, hint ? Object.assign({}, hint) : undefined);
    });
    const status = effects.every(e => e.status === 'auto' || e.status === 'none') ? 'auto' : effects.some(e => e.status !== 'manual') ? 'assist' : 'manual';
    const cmdBoth = /if you control a commander as you cast/.test(head);
    const notChosen = /that hasn't been chosen this turn/.test(head) ? 'turn' : /that hasn't been chosen/.test(head) ? 'ever' : undefined;
    return { node: { kind: 'modal', text: head, choose: count, upTo: !pick, cmdBoth: cmdBoth || undefined, notChosen, effects, status, noRepeat: true }, next: j };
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
    // Trouble in Pairs: one "whenever an opponent A, B, or C" ability is three triggers that share an effect (CR 603.2)
    for (let i = 0; i < lines.length; i++) { const tm = /^whenever an opponent ((?:attacks|draws|casts)[^,]+), ((?:attacks|draws|casts)[^,]+),? or ((?:attacks|draws|casts)[^,]+), (.+)$/.exec(lines[i]); if (tm) lines.splice(i, 1, ...[tm[1], tm[2], tm[3]].map(c => `whenever an opponent ${c}, ${tm[4]}`)); }
    const out = { name, keywords: [], spell: null, triggers: [], activated: [], statics: [], nodes: [], typeLine };
    // station (CR 702.184): a Spacecraft's reminder text says at how many charge counters it's an artifact creature
    { const sc = /it(?:'|’)s an artifact creature at (\d+)\+/i.exec(String(oracle)); if (sc) out.stationCreature = +sc[1]; }
    const isSpell = /\b(instant|sorcery)\b/.test(typeLine);
    const spellParts = [];
    // Classes (CR 716): "{cost}: level N" is a sorcery-speed ability; the lines after it work only from that level on
    const isClass = /\bclass\b/.test(typeLine) && /\benchantment\b/.test(typeLine);
    let classLv = 1; const classMarks = []; let backup = null; const lvMarks = []; const rollRows = [];
    const isCase = /\bcase\b/.test(typeLine) && /\benchantment\b/.test(typeLine); let caseMark = null;
    // max speed (CR 702.178): "max speed — <ability>" works only while its controller's speed is 4
    let maxOpen = null;
    let sgOpen = null;
    const sgMark = () => { for (const [arr, k] of [[out.triggers, 't'], [out.activated, 'a'], [out.statics, 's'], [out.keywords, 'k']]) for (let j = sgOpen[k]; j < arr.length; j++) arr[j].siege = sgOpen.name; };
    const maxMark = () => { for (const [arr, k] of [[out.triggers, 't'], [out.activated, 'a'], [out.statics, 's'], [out.keywords, 'k']]) for (let j = maxOpen[k]; j < arr.length; j++) arr[j].maxSpeed = true; out.maxSpeed = true; maxOpen = null; };
    for (let i = 0; i < lines.length; i++) {
      // Full Throttle: a spell's own "at the beginning of each combat this turn" is part of its effect, not a triggered ability of a permanent
      if (isSpell && /^at the beginning of each combat this turn, untap all creatures that attacked this turn\.?$/.test(lines[i])) { spellParts.push(lines[i].replace(/\.$/, '')); continue; }
      if (maxOpen) maxMark();
      if (sgOpen) { sgMark(); sgOpen = null; }
      // Sieges and the like: "as ~ enters, choose A or B." then "• A — ability" lines; only the chosen line works
      { const sc = /^as ~ enters(?: the battlefield)?, choose ([a-z]+) or ([a-z]+)\.?$/.exec(lines[i]);
        if (sc && lines.slice(i + 1).some(l => l.startsWith('• ' + sc[1] + ' — ')) && lines.slice(i + 1).some(l => l.startsWith('• ' + sc[2] + ' — '))) {
          out.siegeModes = [sc[1], sc[2]];
          const n = { kind: 'static', text: lines[i].replace(/\.$/, ''), chooseOnEnter: 'mode', modes: [sc[1], sc[2]], status: 'auto' }; out.statics.push(n); out.nodes.push(n); continue;
        }
        const sb = out.siegeModes && /^•\s*([a-z]+) — (.+)$/.exec(lines[i]);
        if (sb && out.siegeModes.includes(sb[1])) { lines[i] = sb[2]; sgOpen = { name: sb[1], t: out.triggers.length, a: out.activated.length, s: out.statics.length, k: out.keywords.length }; } }
      { const ms = /^max speed\s*[—-]+\s*(.+)$/.exec(lines[i]); if (ms) { lines[i] = ms[1]; maxOpen = { t: out.triggers.length, a: out.activated.length, s: out.statics.length, k: out.keywords.length }; } }
      // start your engines! (CR 702.179): its controller's speed starts at 1
      if (/^start your engines!?\.?$/.test(lines[i])) { out.engines = true; const kn = { name: 'start your engines', param: '', status: 'auto' }; out.keywords.push(kn); out.nodes.push({ kind: 'keyword', text: 'start your engines!', keyword: kn, status: 'auto' }); continue; }
      // Cases (CR 719): "to solve — COND" is checked at the beginning of your end step; "solved — X" works only once it's solved
      if (isCase) {
        const ts = /^to solve — (.+?)\.?$/.exec(lines[i]);
        if (ts) {
          const cd = parseCond(ts[1].replace(/\s*\(if unsolved.*$/, ''));
          const t = { kind: 'trigger', text: lines[i], cond: 'the beginning of your end step', event: ['endStep'], effect: { targets: [], ops: [{ op: 'solveCase' }], unparsed: [], text: 'solve ~', optional: false, status: cd ? 'auto' : 'manual' }, once: false, ifCond: Object.assign({ notSolved: true }, cd || {}), status: cd ? 'auto' : 'manual' };
          out.triggers.push(t); out.nodes.push(t); out.caseSolve = true;
          continue;
        }
        const sv = /^solved — (.+)$/.exec(lines[i]);
        if (sv) { caseMark = { t: out.triggers.length, a: out.activated.length, s: out.statics.length, k: out.keywords.length }; lines[i] = sv[1]; }
      }
      if (isClass) {
        const lm = /^((?:\{[^}]+\})+): level (\d+)\.?$/.exec(lines[i]);
        if (lm) { classLv = +lm[2]; lines[i] = `${lm[1]}: ~ becomes level ${classLv}. activate only as a sorcery`; }
        classMarks.push({ lv: classLv, up: !!lm, t: out.triggers.length, a: out.activated.length, s: out.statics.length });
      }
      // support N (CR 701.41), mentor (CR 702.134), training (CR 702.149): the abilities these keywords stand for
      // station symbols as Oracle text writes them: "7+ | Flying" starts the band and holds its first ability (CR 721.2a)
      // a die-roll table (CR 706.3): "1—14 | create ..." rows belong to the roll before them
      { const rr = !out.station ? /^(\d+)(?:\s*[—–-]\s*(\d+))?\s*\|\s*(.+?)$/.exec(lines[i]) : null;
        if (rr) { const anchor = [...out.nodes].reverse().find(n => n && n.effect && fxHasRoll(n.effect.ops)) || (isSpell ? 'spell' : null); rollRows.push({ lo: +rr[1], hi: rr[2] ? +rr[2] : +rr[1], text: rr[3].replace(/\.$/, ''), anchor, line: lines[i] }); continue; } }
      { const ss = out.station ? /^(\d+)\+\s*\|\s*(.+)$/.exec(lines[i]) : null; if (ss) { lvMarks.push({ band: [+ss[1], 999], t: out.triggers.length, a: out.activated.length, s: out.statics.length, k: out.keywords.length }); lines[i] = ss[2]; } }
      { const kl = lines[i].replace(/\.$/, ''); let km;
        // level up (CR 711): a sorcery-speed level counter; "level n-m" / "level n+" bands set P/T and abilities for those levels
        if ((km = /^level up ((?:\{[^}]+\})+)$/.exec(kl))) { lines[i] = `${km[1]}: put a level counter on ~. activate only as a sorcery`; out.levelUp = km[1]; }
        // outlast (CR 702.107): "[cost], {t}: put a +1/+1 counter on this creature. activate only as a sorcery"
        else if ((km = /^outlast ((?:\{[^}]+\})+)$/.exec(kl))) lines[i] = `${km[1]}, {t}: put a +1/+1 counter on ~. activate only as a sorcery`;
        // fuse (CR 702.102) and aftermath (CR 702.127): how a split card's halves are cast; the table offers them
        else if (kl === 'fuse' || kl === 'aftermath') { out[kl] = true; continue; }
        else if (kl === 'station') { out.station = true; const ab = { kind: 'activated', text: 'station', costText: 'station', cost: { tap: false, untap: false, mana: '', sacSelf: false, life: 0, discard: 0, loyalty: null, removeCounters: null, other: [], exileSelf: false, station: true }, effect: { targets: [], ops: [{ op: 'counters', to: { self: true }, kind: 'charge', amt: { sacrificedPower: true } }], unparsed: [], status: 'auto', text: 'put charge counters equal to the tapped creature\'s power on ~' }, limit: 'activate only as a sorcery', sorcery: true, status: 'auto', stationAb: true }; out.activated.push(ab); out.nodes.push(ab); continue; }
        else if (out.station && (km = /^station (\d+)\+$/.exec(kl))) { lvMarks.push({ band: [+km[1], 999], t: out.triggers.length, a: out.activated.length, s: out.statics.length, k: out.keywords.length }); continue; }
        else if (out.station && lvMarks.length && /^\d+\/\d+$/.test(kl)) continue;
        else if (out.levelUp && (km = /^level (\d+)(?:-(\d+)|\+)$/.exec(kl))) { lvMarks.push({ band: [+km[1], km[2] ? +km[2] : 999], t: out.triggers.length, a: out.activated.length, s: out.statics.length, k: out.keywords.length }); continue; }
        else if (out.levelUp && lvMarks.length && (km = /^(\d+)\/(\d+)$/.exec(kl))) { const st = { kind: 'static', text: kl, levelPT: [+km[1], +km[2]], status: 'auto' }; out.statics.push(st); out.nodes.push(st); continue; }
        else if ((km = /^support (one|two|three|four|five|\d)$/.exec(kl))) { const w = { 1: 'one', 2: 'two', 3: 'three', 4: 'four', 5: 'five' }[km[1]] || km[1]; lines[i] = isSpell ? `put a +1/+1 counter on each of up to ${w} target creatures` : `when ~ enters, put a +1/+1 counter on each of up to ${w} other target creatures`; }
        else if (kl === 'mentor') lines[i] = 'whenever ~ attacks, put a +1/+1 counter on target attacking creature with lesser power';
        else if (kl === 'training') lines[i] = 'whenever ~ attacks with another creature with greater power, put a +1/+1 counter on ~';
        // spree (CR 702.172): one or more modes, each with its own extra cost; tiered (CR 702.183): exactly one, each with its own cost
        else if (kl === 'spree' && /^\+ /.test(lines[i + 1] || '')) { lines[i] = 'choose one or more —'; for (let j = i + 1; j < lines.length && /^\+ /.test(lines[j]); j++) lines[j] = '• ' + lines[j]; out.spree = true; }
        else if (kl === 'tiered' && /^[•▪●]\s*(?:cost |[^—]{1,40} — \{)/.test(lines[i + 1] || '')) { lines[i] = 'choose one —'; out.tiered = true; }
        // backup N (CR 702.165): counters on target creature; another creature also gains the abilities printed below it this turn
        else if ((km = /^backup (\d+)$/.exec(kl)) && !backup) { const n = +km[1]; const W = { 1: 'a +1/+1 counter', 2: 'two +1/+1 counters', 3: 'three +1/+1 counters', 4: 'four +1/+1 counters' }; if (W[n]) { lines[i] = `when ~ enters, put ${W[n]} on target creature`; backup = { text: lines[i], follow: lines.slice(i + 1).map(x => x.replace(/\.$/, '')) }; } }
      }
      const line = lines[i].replace(/\.$/, '');
      // saga chapters (CR 714.2): "i, ii — effect" triggers when the lore counter reaches that number
      const chm = /\bsaga\b/.test(typeLine) && /^((?:i|ii|iii|iv|v|vi|vii)(?:, (?:i|ii|iii|iv|v|vi|vii))*) — (.+)$/.exec(line);
      if (chm) {
        const R = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7 };
        const nums = chm[1].split(', ').map(x => R[x]);
        out.sagaMax = Math.max(out.sagaMax || 0, ...nums);
        // Urza's Saga: "~ gains \"{2}, {t}: ...\"" adds that ability from this chapter on
        // Summon: Bahamut: "IV — Mega Flare — ...": a flavor word before the chapter's text has no rules meaning (CR 714.2b)
        if (!/^choose\b/.test(chm[2])) chm[2] = chm[2].replace(/^[a-z][a-z' -]{0,40}? — (?=\S)/, '');
        const gm = /^~ gains "(.+?)\.?"$/.exec(chm[2].replace(/\.$/, ''));
        if (gm) {
          const inner = gm[1].replace(/'/g, '"');
          const ab = /:/.test(inner) ? parseActivated(inner) : null;
          const isMana = ab && /^add /.test(String(ab.effect && ab.effect.text || inner.split(': ').slice(1).join(': ')));
          if (ab && (isMana || ab.status === 'auto')) {
            if (isMana) { ab.status = 'none'; ab.kind = 'mana'; }
            ab.minLore = Math.min(...nums);
            out.activated.push(ab);
            const t = { kind: 'trigger', text: line, cond: 'chapter ' + chm[1], event: ['chapter'], filter: { ch: nums }, effect: null, once: false, status: 'none', chapter: true, grants: true };
            out.nodes.push(t);
            continue;
          }
        }
        const e = parseEffect(chm[2].replace(/\.$/, ''), null, { last: 'self' });
        const t = { kind: 'trigger', text: line, cond: 'chapter ' + chm[1], event: ['chapter'], filter: { ch: nums }, effect: e, once: false, status: e.status === 'auto' ? 'auto' : e.status, chapter: true };
        out.triggers.push(t); out.nodes.push(t);
        continue;
      }
      // exert (CR 701.43): "you may exert ~ as it attacks. when you do, Y": a choice made as the creature attacks; an exerted
      // creature doesn't untap during its controller's next untap step, and Y is a reflexive trigger (CR 603.12)
      const exm = /^(?:if ~ hasn't been exerted this turn, )?you may exert (?:~|it) as it attacks(?:\. when you do, (.+))?$/.exec(line);
      if (exm) {
        const e = exm[1] ? parseEffect(exm[1].replace(/ and (after this phase, there is an additional combat phase)$/, '. $1'), null, { last: 'self' }) : { targets: [], ops: [], unparsed: [], text: '', status: 'auto' };
        const t = { kind: 'trigger', text: line, cond: '~ attacks', event: ['attack'], effect: e, once: false, exert: true, exertOnce: /^if ~ hasn't been exerted this turn, /.test(line), status: e.status === 'auto' ? 'auto' : e.status };
        out.triggers.push(t); out.nodes.push(t);
        continue;
      }
      // ability words ("landfall — whenever ...", "heroic — whenever ...") just label a trigger
      // Jumbo Cactuar: "10,000 needles — whenever ..." (a named ability can hold digits and commas)
      const aw = /^([a-z0-9,' ]{3,30}) — (.+)$/.exec(line);
      const body = aw && (!keywordLine(aw[1]) || /^(when|whenever|at) /.test(aw[2])) ? aw[2].replace(/\.$/, '') : line;
      const kws = keywordLine(body);
      if (kws) {
        kws.forEach(k => {
          out.keywords.push(k);
          if (k.name === 'unearth' && /^\{/.test(k.param || '')) k.status = 'auto';
          if (k.name === 'transmute' && /^(\{[^}]+\})+$/.test(k.param || '')) k.status = 'auto';
          if ((k.name === 'embalm' || k.name === 'eternalize') && /^(\{[^}]+\})+$/.test(k.param || '')) k.status = 'auto';
          // mutate (CR 702.140): cast it for its mutate cost onto a non-Human creature you own; it merges on resolution
          if (k.name === 'mutate' && /^(\{[^}]+\})+$/.test(k.param || '')) { k.status = 'auto'; out.mutate = k.param.toUpperCase(); }
          if (k.name === 'extort') { const ex = parseEffect('you may pay {w/b}. if you do, each opponent loses 1 life and you gain that much life'); if (ex.status === 'auto') { k.status = 'auto'; out.triggers.push({ kind: 'trigger', text: 'extort', event: ['cast'], filter: {}, effect: ex, status: 'auto', keyword: true }); } }
          if (k.name === 'prowess') out.triggers.push({ kind: 'trigger', text: 'prowess', event: ['cast'], filter: { not: 'creature' }, effect: { targets: [], ops: [{ op: 'pump', to: { self: true }, p: 1, t: 1, kws: [] }], unparsed: [], status: 'auto' }, status: 'auto', keyword: true });
          // equip (CR 702.6): "[cost]: attach this to target creature you control. Activate only as a sorcery."
          if (k.name === 'equip') {
            const em = /^(?:([a-z][a-z' ]*?) )?((?:\{[^}]+\})+|pay \d+ life)$/.exec(String(k.param || '').trim());
            if (em && !(typeLine || '').toLowerCase().includes('creature')) {
              const qual = em[1] ? em[1].replace(/ creature$/, '') : '';
              const eff = parseEffect(`attach ~ to target ${qual ? qual + (/(^| )creature$/.test(em[1]) ? ' creature' : '') : 'creature'} you control`);
              if (eff.status === 'auto' && eff.targets.length === 1) {
                k.status = 'auto';
                out.activated.push({ kind: 'activated', text: 'equip ' + k.param, costText: em[2], cost: parseCost(em[2]), effect: eff, sorcery: true, equip: true, status: 'auto' });
              } else k.status = 'assist';
            } else k.status = 'assist';
          }
          // reconfigure (CR 702.151): attach to another target creature you control, or unattach; each only as a sorcery
          if (k.name === 'reconfigure' && /^(\{[^}]+\})+$/.test(String(k.param || '').trim())) {
            const rc = String(k.param).trim();
            const on = parseEffect('attach ~ to another target creature you control');
            if (on.status === 'auto') {
              k.status = 'auto';
              out.activated.push({ kind: 'activated', text: 'reconfigure ' + rc + ' (attach)', costText: rc, cost: parseCost(rc), effect: on, sorcery: true, reconfigure: 'on', status: 'auto' });
              out.activated.push({ kind: 'activated', text: 'reconfigure ' + rc + ' (unattach)', costText: rc, cost: parseCost(rc), effect: { targets: [], ops: [{ op: 'unattach', to: { self: true } }], unparsed: [], status: 'auto', text: 'unattach ~' }, sorcery: true, reconfigure: 'off', status: 'auto' });
            } else k.status = 'assist';
          }
          if (k.name === 'crew' && /^\d+$/.test(k.param)) {
            k.status = 'auto';
            out.activated.push({ kind: 'activated', text: 'crew ' + k.param, costText: 'crew ' + k.param, cost: { tap: false, mana: '', other: [], crew: +k.param }, effect: { targets: [], ops: [{ op: 'animate', to: { self: true } }], unparsed: [], status: 'auto', text: '~ becomes an artifact creature until end of turn' }, status: 'auto', crew: true });
          }
          // saddle N (CR 702.171): tap other creatures with total power N or more, as a sorcery: it becomes saddled until end of turn
          if (k.name === 'saddle' && /^\d+$/.test(k.param)) {
            k.status = 'auto';
            out.activated.push({ kind: 'activated', text: 'saddle ' + k.param, costText: 'saddle ' + k.param, cost: { tap: false, mana: '', other: [], crew: +k.param, saddle: true }, effect: { targets: [], ops: [{ op: 'saddle' }], unparsed: [], status: 'auto', text: '~ becomes saddled until end of turn' }, limit: 'activate only as a sorcery', sorcery: true, status: 'auto', saddle: true });
          }
          // bestow (CR 702.103): may be cast for this cost as an Aura spell with enchant creature
          if (k.name === 'bestow' && /^(\{[^}]+\})+$/.test(k.param || '')) { k.status = 'auto'; out.bestow = k.param.toUpperCase(); }
          if (k.name === 'kicker') { const kp = String(k.param).replace(/\. x can't be 0$/, ''); if (/^(\{[^}]+\})+$/.test(kp)) { k.status = 'auto'; out.kicker = kp; } }
          // bargain (CR 702.166): you may sacrifice an artifact, enchantment or token as you cast it
          if (k.name === 'bargain') { k.status = 'auto'; out.bargain = true; }
          // casualty N (CR 702.153): as you cast it, you may sacrifice a creature with power N or greater; when you do, copy it
          if (k.name === 'casualty' && /^\d+$/.test(k.param || '')) { k.status = 'auto'; out.casualty = +k.param; }
          // entwine (CR 702.42): pay the extra cost as you cast the modal spell and choose all modes
          if (k.name === 'entwine' && /^(\{[^}]+\})+$/.test(k.param || '')) { k.status = 'auto'; out.entwine = k.param; }
          // gift (CR 702.174): promised as the spell is cast; the chosen opponent gets it before the spell's other effects, or when the permanent enters
          if (k.name === 'gift') {
            const g = String(k.param || '').trim();
            const gops = g === 'a card' ? [{ op: 'draw', who: { giftee: true }, amt: { n: 1 } }]
              : /^an? (food|treasure|clue)$/.test(g) ? [{ op: 'tokens', amt: { n: 1 }, tapped: false, named: g.replace(/^an? /, '').replace(/^./, c => c.toUpperCase()), who: { giftee: true } }]
              : /^a (tapped )?fish$/.test(g) ? [{ op: 'tokens', amt: { n: 1 }, tapped: /tapped/.test(g), def: { name: 'Fish', power: 1, toughness: 1, colors: 'U', typeLine: 'Token Creature — Fish', oracle: '' }, who: { giftee: true } }]
              : g === 'an octopus' ? [{ op: 'tokens', amt: { n: 1 }, tapped: false, def: { name: 'Octopus', power: 8, toughness: 8, colors: 'U', typeLine: 'Token Creature — Octopus', oracle: '' }, who: { giftee: true } }]
              : null;
            if (gops) { k.status = 'auto'; out.gift = { kind: g, ops: gops }; }
          }
          // fabricate N (CR 702.123): when it enters, N +1/+1 counters on it or N 1/1 Servos
          if (k.name === 'fabricate' && /^\d+$/.test(k.param || '')) {
            k.status = 'auto';
            out.triggers.push({ kind: 'trigger', text: 'fabricate ' + k.param, cond: '~ enters', event: ['etb'], effect: { targets: [], ops: [{ op: 'fabricate', n: +k.param }], unparsed: [], status: 'auto', text: 'fabricate ' + k.param }, once: false, status: 'auto', keyword: true });
          }
          // offspring (CR 702.175): an optional additional cost; when it enters, if paid, a 1/1 token copy of it
          if (k.name === 'offspring' && /^(\{[^}]+\})+$/.test(k.param || '')) {
            k.status = 'auto'; out.kicker = k.param; out.offspring = true;
            out.triggers.push({ kind: 'trigger', text: 'offspring', cond: '~ enters', event: ['etb'], ifCond: { kicked: true }, effect: { targets: [], ops: [{ op: 'copyToken', to: { self: true }, amt: { n: 1 }, setPT: { p: 1, t: 1 } }], unparsed: [], status: 'auto', text: 'create a 1/1 token copy of it' }, once: false, status: 'auto' });
          }
          // echo (CR 702.30): at your first upkeep with it, pay the echo cost or sacrifice it
          // ravenous (CR 702.156): it enters with X +1/+1 counters, and if X is 5 or more, you draw a card when it enters
          if (k.name === 'ravenous') {
            k.status = 'auto';
            out.statics.push({ kind: 'static', text: 'ravenous', entersWith: { kind: '+1/+1', n: 'X' }, status: 'auto', keyword: true });
            out.triggers.push({ kind: 'trigger', text: 'ravenous', cond: '~ enters', event: ['etb'], ifCond: { xMin: 5 }, effect: { targets: [], ops: [{ op: 'draw', who: { you: true }, amt: { n: 1 } }], unparsed: [], status: 'auto', text: 'draw a card' }, once: false, status: 'auto', keyword: true });
          }
          // impending N—cost (CR 702.176): an alternative cost; it enters with N time counters, isn't a creature while it has one, and loses one at the beginning of your end step
          if (k.name === 'impending') {
            const im = /^(\d+)\s*[—-]\s*((?:\{[^}]+\})+)$/.exec(k.param || '');
            if (im) {
              k.status = 'auto'; out.impending = { n: +im[1], cost: im[2] };
              out.triggers.push({ kind: 'trigger', text: 'impending', cond: 'the beginning of your end step', event: ['endStep'], ifCond: { impendTime: true }, effect: { targets: [], ops: [{ op: 'removeCounters', to: { self: true }, amt: { n: 1 }, upTo: false, kind: 'time' }], unparsed: [], status: 'auto', text: 'remove a time counter from ~' }, once: false, status: 'auto', keyword: true });
            }
          }
          if (k.name === 'echo' && /^(\{[^}]+\})+$/.test(k.param || '')) {
            const syms = k.param.match(/\{([^}]+)\}/g).map(x => x.slice(1, -1)); const n = syms.reduce((t, x) => t + (/^\d+$/.test(x) ? +x : 1), 0);
            const cost = k.param.toUpperCase();
            k.status = 'auto';
            out.triggers.push({ kind: 'trigger', text: 'echo ' + k.param, cond: 'the beginning of your upkeep', event: ['upkeep'], ifCond: { echoDue: true }, effect: { targets: [], ops: [{ op: 'ifDo', ops: [{ op: 'payMana', n, cost }], orElse: [{ op: 'sacSelf' }], optional: true, ask: 'pay ' + k.param }, { op: 'echoDone' }], unparsed: [], status: 'auto', text: 'sacrifice ~ unless you pay ' + k.param }, once: false, status: 'auto', keyword: true });
          }
          if (k.name === 'multikicker') { if (/^(\{[^}]+\})+$/.test(k.param)) { k.status = 'auto'; out.kicker = k.param; out.multikicker = true; } }
          // evoke: an alternative cost, then "when it enters, if it was evoked, sacrifice it" (CR 702.74)
          if (k.name === 'evoke') {
            const em = /^exile an? (white|blue|black|red|green) card from your hand$/.exec(k.param || '');
            if (/^(\{[^}]+\})+$/.test(k.param || '') || em) {
              k.status = 'auto';
              out.evoke = { cost: em ? '' : k.param, exileColor: em ? { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' }[em[1]] : null };
              out.triggers.push({ kind: 'trigger', text: 'evoke', cond: '~ enters', event: ['etb'], ifCond: { evoked: true }, effect: { targets: [], ops: [{ op: 'sacSelf' }], unparsed: [], status: 'auto', text: 'sacrifice ~' }, once: false, status: 'auto', keyword: true });
            }
          }
          // dash (CR 702.109): an alternative cost; it gains haste and returns to its owner's hand at the next end step
          if (k.name === 'dash' && /^(\{[^}]+\})+$/.test(k.param || '')) {
            k.status = 'auto'; out.dash = k.param;
            out.triggers.push({ kind: 'trigger', text: 'dash', cond: '~ enters', event: ['etb'], ifCond: { dashed: true }, effect: { targets: [], ops: [{ op: 'pump', to: { self: true }, p: 0, t: 0, kws: ['haste'] }, { op: 'delayed', when: 'nextEnd', ops: [{ op: 'if', cond: { dashed: true }, ops: [{ op: 'bounce', to: { self: true } }], orElse: [] }] }], unparsed: [], status: 'auto', text: '~ gains haste. return it to its owner\'s hand at the beginning of the next end step' }, once: false, status: 'auto', keyword: true });
          }
          // prototype (CR 702.160): cast it for the prototype cost as a smaller creature with that cost's color and mana value
          if (k.name === 'prototype') { const pm = /^((?:\{[^}]+\})+)\s*[—-]\s*(\d+)\/(\d+)$/.exec(k.param || ''); if (pm) { k.status = 'auto'; out.prototype = { cost: pm[1], p: +pm[2], t: +pm[3] }; } }
          // more than meets the eye (CR 702.162): cast it converted, that is transformed, for this cost
          if (k.name === 'more than meets the eye' && /^(\{[^}]+\})+$/.test(k.param || '')) { k.status = 'auto'; out.mtmte = k.param; }
          // living metal (CR 702.161): during your turn this Vehicle is also a creature
          if (k.name === 'living metal') { k.status = 'auto'; out.livingMetal = true; }
          // blitz (CR 702.152): an alternative cost; it has haste and "when this creature dies, draw a card", and it's sacrificed at the next end step
          // warp: cast it from your hand for its warp cost; exile it at the next end step, then it may be cast from exile on a later turn
          if (k.name === 'warp' && /^(\{[^}]+\})+$/.test(k.param || '')) {
            k.status = 'auto'; out.warp = k.param;
            out.triggers.push({ kind: 'trigger', text: 'warp', cond: '~ enters', event: ['etb'], ifCond: { warped: true }, effect: { targets: [], ops: [{ op: 'delayed', when: 'nextEnd', ops: [{ op: 'if', cond: { warped: true }, ops: [{ op: 'warpExile' }], orElse: [] }] }], unparsed: [], status: 'auto', text: 'exile ~ at the beginning of the next end step. you may cast it from exile on a later turn' }, once: false, status: 'auto', keyword: true });
          }
          if (k.name === 'blitz' && /^(\{[^}]+\})+$/.test(k.param || '')) {
            k.status = 'auto'; out.blitz = k.param;
            out.triggers.push({ kind: 'trigger', text: 'blitz', cond: '~ enters', event: ['etb'], ifCond: { blitzed: true }, effect: { targets: [], ops: [{ op: 'pump', to: { self: true }, p: 0, t: 0, kws: ['haste'] }, { op: 'delayed', when: 'nextEnd', ops: [{ op: 'if', cond: { blitzed: true }, ops: [{ op: 'sacSelf' }], orElse: [] }] }], unparsed: [], status: 'auto', text: '~ gains haste. sacrifice it at the beginning of the next end step' }, once: false, status: 'auto', keyword: true });
          }
          // living weapon (CR 702.92) and for mirrodin! (CR 702.163): a token enters, then this Equipment attaches to it
          // job select (CR 702.182): a 1/1 colorless Hero token enters, then this Equipment attaches to it
          if (k.name === 'job select') {
            k.status = 'auto';
            out.triggers.push({ kind: 'trigger', text: 'job select', cond: '~ enters', event: ['etb'], effect: { targets: [], ops: [{ op: 'tokens', amt: { n: 1 }, tapped: false, def: { name: 'Hero', power: 1, toughness: 1, colors: 'C', typeLine: 'Token Creature — Hero', oracle: '' } }, { op: 'attach', src: { self: true }, to: { created: true } }], unparsed: [], status: 'auto', text: 'create a 1/1 colorless hero creature token, then attach ~ to it' }, once: false, status: 'auto', keyword: true });
          }
          if (k.name === 'living weapon' || k.name === 'for mirrodin!') {
            k.status = 'auto';
            const germ = k.name === 'living weapon';
            const def = germ ? { name: 'Phyrexian Germ', power: 0, toughness: 0, colors: 'B', typeLine: 'Token Creature — Phyrexian Germ', oracle: '' } : { name: 'Rebel', power: 2, toughness: 2, colors: 'R', typeLine: 'Token Creature — Rebel', oracle: '' };
            out.triggers.push({ kind: 'trigger', text: k.name, cond: '~ enters', event: ['etb'], effect: { targets: [], ops: [{ op: 'tokens', amt: { n: 1 }, tapped: false, def }, { op: 'attach', src: { self: true }, to: { created: true } }], unparsed: [], status: 'auto', text: germ ? 'create a 0/0 black phyrexian germ creature token, then attach ~ to it' : 'create a 2/2 red rebel creature token, then attach ~ to it' }, once: false, status: 'auto', keyword: true });
          }
          if (k.name === 'cascade') { k.status = 'auto'; out.cascade = (out.cascade || 0) + 1; }
          if (k.name === 'storm') out.storm = (out.storm || 0) + 1;
          if (k.name === 'riot') out.riot = true;
          // firebending N (Avatar): whenever it attacks, add N {R} that lasts until end of combat
          if (k.name === 'firebending') { if (/^\d+$/.test(k.param)) out.triggers.push(FIREBEND_TRIG(+k.param)); else k.status = 'manual'; }
          if (k.name === 'annihilator') { if (/^\d+$/.test(k.param)) out.triggers.push({ kind: 'trigger', text: 'annihilator ' + k.param, event: ['attack'], effect: { targets: [], ops: [{ op: 'sacrifice', who: { defending: true }, amt: { n: +k.param }, kind: 'permanent' }], unparsed: [], status: 'auto' }, status: 'auto', keyword: true }); else k.status = 'manual'; }
          // melee (CR 702.121): +1/+1 for each opponent you attacked with a creature this combat
          if (k.name === 'melee') { k.status = 'auto'; out.triggers.push({ kind: 'trigger', text: 'melee', event: ['attack'], effect: { targets: [], ops: [{ op: 'pump', to: { self: true }, p: { oppsAttacked: true }, t: { oppsAttacked: true }, kws: [] }], unparsed: [], status: 'auto' }, status: 'auto', keyword: true }); }
          // myriad (CR 702.116): for each other opponent, you may create a token copy tapped and attacking that player, exiled at end of combat
          if (k.name === 'myriad') { k.status = 'auto'; out.triggers.push(MYRIAD_TRIG()); }
          // dethrone (CR 702.105): whenever it attacks the player with the most life or tied for most life, put a +1/+1 counter on it
          // decayed (CR 702.147): it can't block, and when it attacks, it's sacrificed at end of combat
          if (k.name === 'decayed') { k.status = 'auto'; out.statics.push({ kind: 'static', text: 'decayed', self: { cantBlock: true }, status: 'auto' }); out.triggers.push({ kind: 'trigger', text: 'decayed', event: ['attack'], effect: { targets: [], ops: [{ op: 'delayed', when: 'endCombat', text: 'decayed — sacrifice it at end of combat', ops: [{ op: 'sacSelf' }] }], unparsed: [], status: 'auto' }, status: 'auto', keyword: true }); }
          if (k.name === 'dethrone') { k.status = 'auto'; out.triggers.push({ kind: 'trigger', text: 'dethrone', event: ['attack'], ifCond: { attackingMostLife: true }, effect: { targets: [], ops: [{ op: 'counters', to: { self: true }, kind: '+1/+1', amt: { n: 1 } }], unparsed: [], status: 'auto' }, status: 'auto', keyword: true }); }
          if (k.name === 'exalted') out.triggers.push({ kind: 'trigger', text: 'exalted', event: ['youAttack'], filter: { alone: true }, effect: { targets: [], ops: [{ op: 'pump', to: { ev: true }, p: 1, t: 1, kws: [] }], unparsed: [], status: 'auto' }, status: 'auto', keyword: true });
          if (k.name === 'bushido' && /^\d+$/.test(k.param)) out.triggers.push({ kind: 'trigger', text: 'bushido ' + k.param, event: ['block', 'blocked'], effect: { targets: [], ops: [{ op: 'pump', to: { self: true }, p: +k.param, t: +k.param, kws: [] }], unparsed: [], status: 'auto' }, status: 'auto', keyword: true });
          if (k.name === 'bushido' && !/^\d+$/.test(k.param)) k.status = 'manual';
          // attack keywords spelled out as the triggered abilities they are (CR 702.181 mobilize, 702.91 battle cry, 702.130 afflict)
          {
            const N = ['zero', 'one', 'two', 'three', 'four', 'five', 'six'];
            const kw = (text, event, body) => { const e = parseEffect(body, null, { defending: true, last: 'self' }); if (e.status !== 'auto') return false; out.triggers.push({ kind: 'trigger', text, event, effect: e, status: 'auto', keyword: true }); return true; };
            if (k.name === 'mobilize' && /^\d+$/.test(k.param)) { const n = +k.param; if (kw('mobilize ' + n, ['attack'], `create ${N[n] || n} 1/1 red warrior creature token${n === 1 ? ' that\'s' : 's that are'} tapped and attacking. sacrifice ${n === 1 ? 'it' : 'them'} at the beginning of the next end step`)) k.status = 'auto'; }
            if (k.name === 'battle cry') { if (kw('battle cry', ['attack'], 'each other attacking creature gets +1/+0 until end of turn')) k.status = 'auto'; }
            if (k.name === 'afflict' && /^\d+$/.test(k.param)) { if (kw('afflict ' + k.param, ['blocked'], `defending player loses ${k.param} life`)) k.status = 'auto'; }
          }
          // soulbond (CR 702.95a): when it or another creature you control enters, and both are unpaired, you may pair them
          if (k.name === 'soulbond') {
            out.triggers.push({ kind: 'trigger', text: 'soulbond', event: ['etb'], ifCond: { soulbond: 'self' }, effect: { targets: [], ops: [{ op: 'soulbond', with: 'choose' }], unparsed: [], status: 'auto' }, status: 'auto', keyword: true });
            out.triggers.push({ kind: 'trigger', text: 'soulbond', event: ['etbOther'], filter: { kind: 'creature', ctrl: 'you', other: true }, ifCond: { soulbond: 'ev' }, effect: { targets: [], ops: [{ op: 'soulbond', with: 'ev' }], unparsed: [], status: 'auto' }, status: 'auto', keyword: true });
          }
          if (k.name === 'evolve') out.triggers.push({ kind: 'trigger', text: 'evolve', event: ['etbOther'], filter: { kind: 'creature', ctrl: 'you', other: true, evolve: true }, effect: { targets: [], ops: [{ op: 'counters', to: { self: true }, kind: '+1/+1', amt: { n: 1 } }], unparsed: [], status: 'auto' }, status: 'auto', keyword: true });
          // graft N (CR 702.58): it enters with N +1/+1 counters; whenever another creature enters, you may move one of them onto it
          if (k.name === 'graft' && /^\d+$/.test(k.param || '')) {
            k.status = 'auto';
            out.statics.push({ kind: 'static', text: 'graft ' + k.param, entersWith: { n: +k.param, kind: '+1/+1' }, status: 'auto' });
            out.triggers.push({ kind: 'trigger', text: 'graft', event: ['etbOther'], filter: { kind: 'creature', other: true }, effect: { targets: [], ops: [{ op: 'moveCounter', from: { self: true }, to: { ev: true }, kind: '+1/+1', may: true }], unparsed: [], status: 'auto' }, status: 'auto', keyword: true });
          }
          // sunburst (CR 702.44): a +1/+1 counter (a charge counter if it isn't a creature) for each color of mana spent to cast it
          if (k.name === 'sunburst') { k.status = 'auto'; out.statics.push({ kind: 'static', text: 'sunburst', sunburst: true, status: 'auto' }); }
          // enlist (CR 702.154): as it attacks, you may tap a nonattacking creature you control without summoning sickness to add its power
          if (k.name === 'enlist') { k.status = 'auto'; out.triggers.push({ kind: 'trigger', text: 'enlist', event: ['attack'], effect: { targets: [], ops: [{ op: 'enlist' }], unparsed: [], status: 'auto' }, status: 'auto', keyword: true }); }
          // encore (CR 702.141): exile it from your graveyard as a sorcery; for each opponent a hasty token copy attacks that opponent, sacrificed at the next end step
          if (k.name === 'encore' && /^(\{[^}]+\})+$/.test(k.param || '')) { k.status = 'auto'; out.encore = k.param; }
          // disturb (CR 702.146): cast it transformed from your graveyard for its disturb cost
          if (k.name === 'disturb' && /^(\{[^}]+\})+$/.test(k.param || '')) { k.status = 'auto'; out.disturb = k.param; }
          // devour N (CR 702.82): as it enters, sacrifice any number of other creatures; N +1/+1 counters for each
          if (k.name === 'devour' && /^\d+$/.test(k.param || '')) { k.status = 'auto'; out.statics.push({ kind: 'static', text: 'devour ' + k.param, devour: +k.param, status: 'auto' }); }
          // vanishing N (CR 702.63) and fading N (CR 702.32): it enters with counters that run out at your upkeeps
          if ((k.name === 'vanishing' || k.name === 'fading') && /^\d+$/.test(k.param || '')) {
            const kind = k.name === 'vanishing' ? 'time' : 'fade';
            k.status = 'auto';
            out.statics.push({ kind: 'static', text: k.name + ' ' + k.param, entersWith: { n: +k.param, kind }, status: 'auto' });
            out.triggers.push({ kind: 'trigger', text: k.name + ' ' + k.param, cond: 'the beginning of your upkeep', event: ['upkeep'], effect: { targets: [], ops: [{ op: k.name === 'vanishing' ? 'vanish' : 'fade' }], unparsed: [], status: 'auto' }, status: 'auto', keyword: true });
          }
          // renown N (CR 702.112): the first time it deals combat damage to a player, it gets N +1/+1 counters and becomes renowned
          if (k.name === 'renown' && /^\d+$/.test(k.param || '')) {
            k.status = 'auto';
            out.triggers.push({ kind: 'trigger', text: 'renown ' + k.param, cond: '~ deals combat damage to a player', event: ['combatDamagePlayer'], ifCond: { notRenowned: true }, effect: { targets: [], ops: [{ op: 'counters', to: { self: true }, kind: '+1/+1', amt: { n: +k.param } }, { op: 'renowned' }], unparsed: [], status: 'auto' }, status: 'auto', keyword: true });
          }
          if (k.name === 'rebound') { k.status = 'auto'; out.rebound = true; }
          if (k.name === 'ascend') { k.status = 'auto'; out.ascend = true; }
          if (k.name === 'hideaway') { const n = /^\d+$/.test(k.param) ? +k.param : 4; k.status = 'auto'; out.triggers.push({ kind: 'trigger', text: 'hideaway ' + n, event: ['etb'], effect: { targets: [], ops: [{ op: 'hideaway', n }], unparsed: [], status: 'auto' }, status: 'auto', keyword: true }); }
          if (k.name === 'cumulative') {
            // cumulative upkeep (CR 702.24): age counter, then pay the cost for each, or sacrifice it
            const cu = /^upkeep\s*(?:—|-)?\s*(.+)$/.exec(k.param || '');
            const cost = cu ? cu[1].trim() : '';
            let pay = null, mm;
            if (/^(\{[^}]+\})+$/.test(cost)) pay = { mana: cost };
            else if ((mm = /^pay (\d+) life$/.exec(cost))) pay = { life: +mm[1] };
            if (pay) { k.status = 'auto'; out.triggers.push({ kind: 'trigger', text: 'cumulative upkeep ' + cost, event: ['upkeep'], effect: { targets: [], ops: [{ op: 'cumUpkeep', pay }], unparsed: [], status: 'auto' }, status: 'auto', keyword: true }); }
          }
          // soulshift N (CR 702.46): when it dies, you may return a Spirit card with mana value N or less from your graveyard
          if (k.name === 'soulshift' && /^\d+$/.test(k.param)) {
            const e = parseEffect(`you may return target spirit card with mana value ${k.param} or less from your graveyard to your hand`, null, { last: 'self' });
            if (e.status === 'auto') { k.status = 'auto'; out.triggers.push({ kind: 'trigger', text: 'soulshift ' + k.param, event: ['dies'], effect: e, status: 'auto', keyword: true }); }
          }
          // modular N (CR 702.43): enters with N +1/+1 counters; when it dies, its +1/+1 counters may go onto an artifact creature
          if (k.name === 'modular' && /^\d+$/.test(k.param)) {
            const e = parseEffect('you may put a +1/+1 counter on target artifact creature for each +1/+1 counter on ~', null, { last: 'self' });
            if (e.status === 'auto') { k.status = 'auto'; out.statics.push({ kind: 'static', text: 'modular ' + k.param, entersWith: { n: +k.param, kind: '+1/+1' }, status: 'auto' }); out.triggers.push({ kind: 'trigger', text: 'modular ' + k.param, event: ['dies'], effect: e, status: 'auto', keyword: true }); }
          }
          // bloodthirst N (CR 702.54): enters with N +1/+1 counters if an opponent was dealt damage this turn
          if (k.name === 'bloodthirst' && /^\d+$/.test(k.param)) { k.status = 'auto'; out.statics.push({ kind: 'static', text: 'bloodthirst ' + k.param, entersWith: { n: +k.param, kind: '+1/+1', oppDamaged: true }, status: 'auto' }); }
          // exploit (CR 702.110): when it enters, you may sacrifice a creature
          if (k.name === 'exploit') { k.status = 'auto'; out.triggers.push({ kind: 'trigger', text: 'exploit', cond: '~ enters', event: ['etb'], effect: { targets: [], ops: [{ op: 'sacrifice', who: { you: true }, amt: { n: 1 }, kind: 'creature', other: false, optional: true, exploit: true }], unparsed: [], status: 'auto' }, status: 'auto', keyword: true }); }
          // flanking (CR 702.25): whenever a creature without flanking blocks this creature, the blocker gets -1/-1 until end of turn
          if (k.name === 'flanking') { k.status = 'auto'; out.flanking = (out.flanking || 0) + 1; out.triggers.push({ kind: 'trigger', text: 'flanking', event: ['flanked'], effect: { targets: [], ops: [{ op: 'pump', to: { ev: true }, p: -1, t: -1, kws: [] }], unparsed: [], status: 'auto' }, status: 'auto', keyword: true }); }
          if (k.name === 'afterlife') out.triggers.push({ kind: 'trigger', text: 'afterlife', event: ['dies'], effect: { targets: [], ops: [{ op: 'tokens', amt: { n: num(k.param) || 1 }, def: { name: 'Spirit', typeLine: 'Token Creature — Spirit', power: 1, toughness: 1, colors: 'WB', oracle: 'Flying' } }], unparsed: [], status: 'auto' }, status: 'auto', keyword: true });
          out.nodes.push({ kind: 'keyword', text: k.name + (k.param ? ' ' + k.param : ''), status: k.status, keyword: k });
        });
        continue;
      }
      if (/^choose (one|two|three|one or both|one or more|any number|up to)/.test(body)) {
        const r = parseModal(lines, i);
        if (r) { (isSpell ? spellParts : out.nodes).push(r.node); if (!isSpell) out.statics.push(r.node); i = r.next - 1; if (isSpell) out.nodes.push(r.node); continue; }
      }
      // "{1}, sacrifice ~: choose one —" with the modes on the lines below
      const ma = !/^(?:when|whenever|at) /.test(body) && /^([^"]+?): (choose (?:one|two|three|one or both|one or more|any number|up to \w+)(?: that hasn't been chosen(?: this turn)?)?)(?: —)?$/.exec(body);
      if (ma) {
        const r = parseModal([ma[2] + ' —'].concat(lines.slice(i + 1)), 0);
        const a = r ? parseActivated(ma[1] + ': draw a card') : null;
        if (r && a) {
          a.text = body; a.effect = { modal: r.node, targets: [], ops: [], unparsed: [], status: r.node.status };
          a.status = a.status === 'manual' ? 'manual' : r.node.status;
          out.activated.push(a); out.nodes.push(a);
          i += r.next - 1;
          continue;
        }
      }
      // "when ~ enters, choose one —" with the modes on the lines below
      const mt = /^((?:when|whenever|at) .+?), (choose (?:one|two|three|one or both|one or more|any number|up to \w+)(?: that hasn't been chosen(?: this turn)?)?)(?: —|:)?$/.exec(body);
      if (mt) {
        // in "whenever ~ attacks, choose one — • it gets +2/+0" the mode's "it" is ~ itself
        const selfT = /^(?:when|whenever) ~ /.test(mt[1]);
        // Grenzo: the trigger's own hint carries into each mode ("that player" is the player who was dealt damage)
        const tPre = parseTrigger(mt[1] + ', draw a card'); const mHint = tPre && tPre.event && lastTrigHint && lastTrigHint.thatPlayer ? { thatPlayer: lastTrigHint.thatPlayer } : null;
        const r = parseModal([mt[2] + ' —'].concat(lines.slice(i + 1).map(x => selfT ? x.replace(/^([•▪●]\s*)it (?=gets |gains |has |deals |fights |can't |becomes )/, '$1~ ').replace(/^([•▪●]\s*put (?:a|an|one|two|three|four|five|x) [^.]*?counters? on) it(?=\.?$)/, '$1 ~') : x)), 0, mHint);
        if (r) {
          const t = parseTrigger(mt[1] + ', draw a card');
          if (t.event && t.status !== 'manual') {
            t.text = body; t.effect = { modal: r.node, targets: [], ops: [], unparsed: [], status: r.node.status };
            t.status = r.node.status === 'auto' ? (t.ifClause && !t.ifCond ? 'assist' : 'auto') : r.node.status;
          } else { t.status = 'manual'; t.effect = null; t.text = body; }
          out.triggers.push(t); out.nodes.push(t);
          i += r.next - 1;
          continue;
        }
      }
      // Necromancy (CR 303.4j by its own text): on entering it becomes an Aura, returns target creature card from any
      // graveyard under your control and attaches to it; when it leaves, that creature is sacrificed (the animateDead rule)
      if (/^when ~ enters, if it's on the battlefield, it becomes an aura with "enchant creature put onto the battlefield with ~\.?" put target creature card from a graveyard onto the battlefield under your control and attach ~ to it\. when ~ leaves the battlefield, that creature's controller sacrifices it$/.test(body)) {
        const t = { kind: 'trigger', text: body, cond: '~ enters', event: ['etb'], effect: { targets: [{ kinds: ['card'], ctrl: null, adj: [], cardTypes: ['creature'], zone: 'graveyard' }], ops: [{ op: 'reanimate', to: { t: 0 }, tapped: false }, { op: 'attach', src: { self: true }, to: { t: 0 } }], unparsed: [], status: 'auto', text: body }, status: 'auto' };
        out.triggers.push(t); out.nodes.push(t);
        const n = { kind: 'static', text: 'when ~ leaves the battlefield, that creature\'s controller sacrifices it', animateDead: true, status: 'auto' }; out.statics.push(n); out.nodes.push(n);
        continue;
      }
      if (/^when ~ enters, if it's on the battlefield, it loses "enchant creature card in a graveyard"/.test(body)) { const n = { kind: 'static', text: body, animateDead: true, status: 'auto' }; out.statics.push(n); out.nodes.push(n); continue; }
      // Pact of Negation: "at the beginning of your next upkeep, pay {3}{u}{u}. if you don't, you lose the game" (a delayed trigger the spell sets up)
      const pact = isSpell && /^at the beginning of your next upkeep, pay ((?:\{[^}]+\})+)\. if you don't, you lose the game$/.exec(body);
      if (pact) { spellParts.push('pact pay ' + pact[1]); continue; }
      // Utopia Sprawl, Wild Growth: extra mana when a land is tapped; players tap mana by hand
      if (/^whenever enchanted (?:land|forest|plains|island|swamp|mountain) is tapped for mana, its controller adds an (?:additional|extra) /.test(body)) { const n = { kind: 'static', text: body, manaExtra: true, status: 'none' }; out.statics.push(n); out.nodes.push(n); continue; }
      // a state trigger (CR 603.8): "when you control no islands, sacrifice ~" checks all the time, and fires once until it resolves
      // Dark Depths: "when ~ has no ice counters on it, sacrifice it and create ..." checks the counters all the time
      { const nc = /^when ~ has no ([a-z+\-\/0-9]+) counters on it, (.+)$/.exec(body);
        if (nc) { const eff = parseEffect(nc[2].replace(/^sacrifice it\. if you do, /, 'sacrifice ~ and ').replace(/^sacrifice it\b/, 'sacrifice ~')); if (eff && eff.status === 'auto') { const n = { kind: 'static', text: body, stateNoCounters: nc[1], effect: eff, status: 'auto' }; out.statics.push(n); out.nodes.push(n); continue; } } }
      { const sn = /^when you control no (\w+?)s?, sacrifice ~$/.exec(body);
        if (sn) { const n = { kind: 'static', text: body, sacIfNone: sn[1], status: 'auto' }; out.statics.push(n); out.nodes.push(n); continue; } }
      // ∞ (CR 702.183, harness): the ability works only while the permanent is harnessed
      // Dionus, Elvish Archdruid: each Elf has its own copy of the granted trigger, so "only once each turn" counts per Elf (CR 113.10)
      { const gt = /^([a-z]+) you control have "whenever (?:~|this creature) becomes tapped during your turn, untap it and put a \+1\/\+1 counter on it\. this ability triggers only once each turn\.?"$/.exec(body);
        if (gt) { const sub = gt[1] === 'elves' ? 'elf' : gt[1] === 'dwarves' ? 'dwarf' : gt[1].replace(/s$/, ''); const t = parseTrigger(`whenever ${/^[aeiou]/.test(sub) ? 'an' : 'a'} ${sub} you control becomes tapped, if it's your turn, untap it and put a +1/+1 counter on it. this ability triggers only once each turn`);
          if (t && t.status === 'auto') { t.text = body; t.once = false; t.onceEvUid = true; out.triggers.push(t); out.nodes.push(t); continue; } } }
      { const inf = /^∞ — ((?:when|whenever|at) .+)$/.exec(body);
        if (inf) { const t = parseTrigger(inf[1]); t.text = body; t.ifHarnessed = true; out.triggers.push(t); out.nodes.push(t); continue; } }
      if (/^(when|whenever|at) /.test(body)) {
        const t = parseTrigger(body);
        out.triggers.push(t); out.nodes.push(t);
        continue;
      }
      // boast: only if this creature attacked this turn, and only once each turn (CR 702.142a)
      const boast = aw && aw[1] === 'boast' && /:/.test(body);
      const a = /:/.test(body) && !/^".*"$/.test(body) ? parseActivated(boast ? body + '. activate only if ~ attacked this turn and only once each turn' : body) : null;
      if (a && boast) a.boast = true;
      if (a) { out.activated.push(a); out.nodes.push(a); continue; }
      const st = parseStatic(body);
      if (st) { out.statics.push(st); out.nodes.push(st); if (st.addTrig) out.triggers.push(st.addTrig); continue; }
      if (isSpell) { spellParts.push(body); continue; }
      const n = { kind: 'static', text: body, status: 'manual' };
      out.statics.push(n); out.nodes.push(n);
    }
    if (maxOpen) maxMark();
    if (sgOpen) sgMark();
    if (lvMarks.length) {
      lvMarks.forEach((m, k) => {
        const nx = lvMarks[k + 1] || { t: out.triggers.length, a: out.activated.length, s: out.statics.length, k: out.keywords.length };
        for (let j = m.t; j < nx.t; j++) out.triggers[j].lvBand = m.band;
        for (let j = m.s; j < nx.s; j++) out.statics[j].lvBand = m.band;
        for (let j = m.a; j < nx.a; j++) out.activated[j].lvBand = m.band;
        for (let j = m.k; j < nx.k; j++) out.keywords[j].lvBand = m.band;
      });
    }
    if (caseMark) {
      for (let j = caseMark.t; j < out.triggers.length; j++) out.triggers[j].solved = true;
      for (let j = caseMark.s; j < out.statics.length; j++) out.statics[j].solved = true;
      for (let j = caseMark.a; j < out.activated.length; j++) out.activated[j].solved = true;
      for (let j = caseMark.k; j < out.keywords.length; j++) out.keywords[j].solved = true;
    }
    if (isClass && classMarks.some(m => m.up)) {
      out.classMax = classLv;
      classMarks.forEach((m, k) => {
        const nx = classMarks[k + 1] || { t: out.triggers.length, a: out.activated.length, s: out.statics.length };
        for (let j = m.t; j < nx.t; j++) out.triggers[j].level = m.lv;
        for (let j = m.s; j < nx.s; j++) out.statics[j].level = m.lv;
        for (let j = m.a; j < nx.a; j++) { if (m.up) out.activated[j].levelUp = m.lv; else out.activated[j].level = m.lv; }
      });
    }
    if (out.gift && !isSpell) out.triggers.push({ kind: 'trigger', text: 'gift', cond: '~ enters', event: ['etb'], ifCond: { kicked: true }, effect: { targets: [], ops: out.gift.ops.slice(), unparsed: [], status: 'auto', text: 'the chosen opponent gets the gift' }, once: false, status: 'auto', keyword: true });
    if (isSpell) {
      const modal = spellParts.find(p => p && p.kind === 'modal');
      const textParts = spellParts.filter(p => typeof p === 'string');
      if (modal) {
        out.spell = { modal, targets: [], ops: [], unparsed: textParts, status: textParts.length ? (modal.status === 'manual' ? 'manual' : 'assist') : modal.status };
      } else if (textParts.length) {
        out.spell = parseEffect(textParts.join('. '));
        out.nodes.push({ kind: 'spell', text: textParts.join('. '), status: out.spell.status, effect: out.spell });
        if (out.gift) out.spell.ops.unshift({ op: 'if', cond: { kicked: true }, ops: out.gift.ops.slice() });
        // overload: the same text with "target" changed to "each" (CR 702.96)
        const ov = out.keywords.find(k => k.name === 'overload');
        if (ov && /^(\{[^}]+\})+$/.test(ov.param)) {
          const t2 = textParts.join('. ').replace(/\btarget\b/g, 'each').replace(/\bits owner's hand\b/g, "its owner's hand");
          const e2 = parseEffect(t2);
          if (e2.status === 'auto' && !e2.targets.length) { out.overload = { cost: ov.param, eff: e2 }; ov.status = 'auto'; const kn = out.nodes.find(n => n.keyword === ov); if (kn) kn.status = 'auto'; }
        }
        // splice onto Arcane (CR 702.47): reveal it as you cast an Arcane spell and pay the cost to add its text to that spell
        const sp = out.keywords.find(k => k.name === 'splice');
        const spm = sp && /^onto (arcane|instant or sorcery) ((?:\{[^}]+\})+)$/.exec(sp.param);
        if (spm && (out.spell.status === 'auto' || out.spell.status === 'none') && !out.spell.modal) { out.splice = { onto: spm[1], cost: spm[2] }; sp.status = 'auto'; const kn = out.nodes.find(n => n.keyword === sp); if (kn) kn.status = 'auto'; }
      }
    }
    // die-roll tables: each row's effect runs when the roll lands in its range (CR 706.3)
    if (rollRows.length) {
      const groups = new Map(); rollRows.forEach(r => { if (!groups.has(r.anchor)) groups.set(r.anchor, []); groups.get(r.anchor).push(r); });
      groups.forEach((rows, a) => {
        const node = a === 'spell' ? out.nodes.find(n => n.kind === 'spell') : a;
        const eff = a === 'spell' ? out.spell : node && node.effect;
        const ro = eff && fxFindRoll(eff.ops);
        let ok = !!ro;
        if (ro) {
          const hint = eff.targets && eff.targets.length ? { last: 'T0' } : null;
          const table = [];
          rows.forEach(r => {
            // Delina: "create one of those tokens. you may roll again"
            if (/^create one of those tokens\. you may roll again$/.test(r.text) && table.length) { table.push({ lo: r.lo, hi: r.hi, ops: JSON.parse(JSON.stringify(table[table.length - 1].ops)), again: true, text: r.text }); return; }
            const ag = /^(.+)\. you may roll again$/.exec(r.text);
            const e = parseEffect(ag ? ag[1] : r.text, null, hint);
            if (e.status !== 'auto' || (e.targets || []).length || e.modal) ok = false;
            table.push(Object.assign({ lo: r.lo, hi: r.hi, ops: e.ops, text: r.text }, ag ? { again: true } : {}));
          });
          ro.table = table;
        }
        if (!ro) rows.forEach(r => { const st = { kind: 'static', text: r.line, status: 'manual' }; out.statics.push(st); out.nodes.push(st); });
        else if (!ok) { if (node && node.status === 'auto') node.status = 'assist'; if (eff.status === 'auto') eff.status = 'assist'; }
      });
    }
    // aura: "enchant creature" targets on cast
    const enchant = out.keywords.find(k => k.name === 'enchant') || (out.nodes.find(n => n.keyword && n.keyword.name === 'enchant') || {}).keyword;
    if (enchant) {
      const ep = String(enchant.param).replace(/, (?:or )?/g, ' or ');
      const r = readTarget(ep + ' ', 0) || readTarget(ep, 0);
      // "enchant creature, land, or planeswalker": every kind named
      if (r && /\bor\b/.test(ep)) { const ks = ep.split(' or ').map(x => x.trim()); if (ks.every(k => /^(creature|land|planeswalker|artifact|enchantment|permanent)$/.test(k))) r.spec.kinds = ks; }
      out.enchant = r ? r.spec : { kinds: ['permanent'], ctrl: null, adj: [] };
    }
    const kwNames = out.keywords.map(k => k.name);
    out.has = (k) => kwNames.includes(k);
    // mana abilities: the player taps for mana by hand, so there is nothing to automate (CR 605)
    const manaLine = (u) => /^(add |choose a color$|for each color among permanents you control, add |add an amount of mana)/.test(u) || /^add one mana of (any|that) color/.test(u);
    out.nodes.forEach(n => {
      if (n.kind === 'activated' && n.status !== 'auto' && n.status !== 'none' && n.effect && !(n.effect.ops || []).length && (n.effect.unparsed || []).length && n.effect.unparsed.every(manaLine)) { n.status = 'none'; n.effect.status = 'none'; }
      if (n.kind === 'static' && n.status === 'manual' && /^creature spells you control can't be countered$|^(?:this spell|~) can't be countered$/.test(n.text)) n.status = 'none';
      if (n.kind === 'trigger' && n.status === 'manual' && /^(?:enchanted|a) land (?:you control )?is tapped for mana$|^a land with the same name as the exiled card is tapped for mana$|^you tap a (?:land|permanent) for mana$|^you tap a (?:land|permanent) for \{[wubrgc]\}$/.test(n.cond || '')) n.status = 'none';
    });
    // backup: the abilities below the keyword go to the target too, if it's another creature (CR 702.165a)
    if (backup) {
      const bt = out.triggers.find(t => t.text === backup.text && t.status === 'auto' && t.effect && t.effect.targets.length === 1);
      if (bt) {
        const kws = [], trigs = []; let other = false;
        for (const f of backup.follow) {
          const ks = kwSplit(f); if (ks && ks.length) { kws.push(...ks); continue; }
          if (/^(?:when|whenever|at) /.test(f)) { const qa = analyze({ name: 'Granted', typeLine: 'Creature', oracle: f + '.' }); if (qa && qa.triggers.length === 1 && qa.triggers[0].status === 'auto') { trigs.push(qa.triggers[0]); continue; } }
          other = true;
        }
        if (kws.length) bt.effect.ops.push({ op: 'pump', to: { t: 0 }, p: 0, t: 0, kws, ifOther: true });
        trigs.forEach(tr => bt.effect.ops.push({ op: 'grantTrig', to: { t: 0 }, trig: tr, ifOther: true }));
        if (other) { bt.effect.unparsed = (bt.effect.unparsed || []).concat(['it gains the other abilities below backup until end of turn']); bt.effect.status = 'assist'; bt.status = 'assist'; }
      }
    }
    // Skyclave Apparition: the card its enters trigger exiled is remembered; when it leaves, that card's owner gets an X/X token (CR 607.2a)
    out.triggers.forEach(t => {
      const tm = t.status === 'manual' && t.effect && (t.effect.unparsed || []).length === 1 && /^the exiled card's owner creates an x\/x (white|blue|black|red|green|colorless) ([a-z]+) creature token, where x is the mana value of the exiled card$/.exec(t.effect.unparsed[0]);
      const ex = tm && out.triggers.find(u => u !== t && u.status === 'auto' && (u.event || []).includes('etb') && u.effect && u.effect.ops.length === 1 && u.effect.ops[0].op === 'exile');
      if (!ex) return;
      ex.effect.ops[0].remember = true;
      const C = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G', colorless: 'C' };
      t.effect = Object.assign({}, t.effect, { ops: [{ op: 'tokenForRemembered', color: C[tm[1]], subtype: tm[2][0].toUpperCase() + tm[2].slice(1) }], unparsed: [], status: 'auto' });
      t.status = 'auto';
    });
    const st = out.nodes.map(n => n.status);
    out.coverage = !out.nodes.length ? 'vanilla' : st.every(s => s === 'auto' || s === 'none') ? 'full' : st.some(s => s === 'auto' || s === 'none' || s === 'assist') ? 'partial' : 'manual';
    if (cache.size > 4000) cache.clear();
    cache.set(key, out);
    return out;
  }

  // keywords printed on the card's own keyword lines (not "creatures you control have flying")
  function keywordsOf(card) {
    const a = analyze(card);
    const lv = card && card._level || 0;
    return a ? a.keywords.filter(k => !k.lvBand || (lv >= k.lvBand[0] && lv <= k.lvBand[1])).map(k => k.name) : [];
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
    // an activated or triggered ability on the stack (Stifle, Strionic Resonator: CR 113.1, 707.10)
    if (obj.isAbility) {
      if (!spec.kinds.includes('ability') || zone !== 'stack') return false;
      if (spec.abilityKind === 'trigger' && !obj.isTrigger) return false;
      if (spec.abilityKind === 'activated' && obj.isTrigger) return false;
      return !spec.ctrl || (spec.ctrl === 'opp' ? obj.ctrl === 'opp' : obj.ctrl === 'you');
    }
    if (spec.orPermNonland && zone === 'battlefield') {
      if (t.isLand) return false;
    } else if (spec.kinds.includes('spell') && !(spec.kinds.includes('permanent') && zone === 'battlefield')) {   // Venser: "target spell or permanent"
      if (zone !== 'stack') return false;
      if (spec.spellTypes && !spec.spellTypes.some(x => t['is' + x[0].toUpperCase() + x.slice(1)])) return false;
      if (spec.notSpellTypes && spec.notSpellTypes.some(x => t['is' + x[0].toUpperCase() + x.slice(1)])) return false;
    } else if (spec.kinds.includes('card') || spec.zone === 'graveyard') {
      if (zone !== (spec.zone || 'graveyard')) return false;
      if (spec.cardTypes && !spec.cardTypes.some(x => x === 'permanent' ? !(t.isInstant || t.isSorcery) : t['is' + x[0].toUpperCase() + x.slice(1)])) return false;
      if (!spec.cardTypes && !spec.kinds.includes('card') && !spec.kinds.some(k => t['is' + k[0].toUpperCase() + k.slice(1)])) return false;
      if (spec.subtype && !new RegExp(`\\b(?:${spec.subtype})s?\\b`).test(String(obj.typeLine || '').toLowerCase())) return false;
    } else {
      if (zone !== 'battlefield') return false;
      const kindOk = spec.kinds.some(k => k === 'permanent' || (k === 'vehicle' ? /vehicle/.test(obj.typeLine || '') : t['is' + k[0].toUpperCase() + k.slice(1)]));
      if (!kindOk) return false;
      if (spec.alsoType && !t['is' + spec.alsoType[0].toUpperCase() + spec.alsoType.slice(1)]) return false;
      if (spec.subtype && !new RegExp(`\\b(?:${spec.subtype})s?\\b`).test(String(obj.typeLine || '').toLowerCase())) return false;
      if (spec.notSubtype && [].concat(spec.notSubtype).some(ns => new RegExp(`\\b${ns}s?\\b`).test(String(obj.typeLine || '').toLowerCase()))) return false;
    }
    if (spec.ctrl && obj.ctrl !== spec.ctrl) return false;
    const card = obj.card || {};
    if (spec.commander && !card.isCommander) return false;
    // Magewright's Stone: "creature that has an activated ability with {t} in its cost"
    if (spec.tapAb) { const fc = card.flipped && card.faces && card.faces[1] ? Object.assign({}, card, card.faces[1]) : card; const a = analyze({ name: fc.name || card.name, typeLine: fc.typeLine || card.typeLine || '', oracle: fc.oracle != null ? fc.oracle : (card.oracle || card.oracleText || '') }); if (!a || !(a.activated || []).some(x => x.cost && x.cost.tap)) return false; }
    if (spec.noCounters && Object.values(card.counters || {}).some(v => v > 0)) return false;
    if (spec.withoutCounter && (card.counters || {})[spec.withoutCounter] > 0) return false;   // Wave Goodbye
    if (spec.withCounter && !(spec.withCounter === '*' ? Object.entries(card.counters || {}).some(([k, v]) => k !== 'loyalty' ? v > 0 : v > 0) : (card.counters || {})[spec.withCounter] > 0)) return false;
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
      if (a === 'nonhuman' && /\bhuman\b/i.test(String(obj.typeLine || ''))) return false;
      if (a === 'nonhistoric' && (t.isArtifact || t.isLegendary || /\bsaga\b/i.test(String(obj.typeLine || '')))) return false;   // historic: artifacts, legendaries and Sagas (CR 700.6)
      if (/^non(land|creature|artifact|enchantment)$/.test(a) && t['is' + a.slice(3)[0].toUpperCase() + a.slice(4)]) return false;
      if ((a === 'artifact' || a === 'enchantment') && !t['is' + a[0].toUpperCase() + a.slice(1)]) return false;
      const col = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
      if (col[a] && !String(obj.colors || '').includes(col[a])) return false;
      if (a.startsWith('non') && col[a.slice(3)] && String(obj.colors || '').includes(col[a.slice(3)])) return false;
      if (a === 'colorless' && obj.colors && obj.colors !== 'C') return false;
      if (a === 'colored' && !/[WUBRG]/.test(String(obj.colors || ''))) return false;   // "that's one or more colors" (CR 105.2)
    }
    if (spec.combat && !(obj.attacking || obj.blocking)) return false;
    if (spec.attacking && !obj.attacking) return false;
    if (spec.blocking && !obj.blocking) return false;
    const pw = obj.power, tg = obj.toughness, mv = obj.mv;
    // "with power x or less": X was chosen before targets (CR 601.2b)
    const powMax = spec.powMax === 'X' ? ctxX : spec.powMax;
    if (powMax != null && !(pw != null && pw <= powMax)) return false;
    if (spec.ptSumMax != null && !(pw != null && tg != null && pw + tg <= spec.ptSumMax)) return false;
    if (spec.ptEitherMax != null && !((pw != null && pw <= spec.ptEitherMax) || (tg != null && tg <= spec.ptEitherMax))) return false;
    if (spec.powMin != null && !(pw != null && pw >= spec.powMin)) return false;
    const touMax = spec.touMax === 'X' ? ctxX : spec.touMax;
    if (touMax != null && !(tg != null && tg <= touMax)) return false;
    if (spec.touMin != null && !(tg != null && tg >= spec.touMin)) return false;
    if (spec.mvLeCtrlGy && !(mv != null && mv <= (obj.ctrlGy || 0))) return false;
    const mvMax = spec.mvMax === 'X' ? ctxX : spec.mvMax;
    if (mvMax != null && !(mv != null && mv <= mvMax)) return false;
    const mvMin = spec.mvMin === 'X' ? ctxX : spec.mvMin;
    if (mvMin != null && !(mv != null && mv >= mvMin)) return false;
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
    if (spec.count === 'any') words.push('any number of');
    else if (spec.upTo) words.push('up to ' + (spec.count === 'X' ? 'X' : spec.count));
    else if (spec.count === 'X') words.push('X');
    const plural = spec.count === 'X' || spec.count === 'any' || (+spec.count > 1);
    if (spec.other) words.push(plural ? 'other' : 'another');
    words.push(...(spec.adj || []));
    if (spec.notSubtype) words.push([].concat(spec.notSubtype).map(x => 'non-' + x).join(', '));
    if (spec.subtype) words.push(spec.subtype);
    const kinds = ((spec.zone === 'graveyard' || spec.zone === 'exile') && spec.cardTypes && spec.cardTypes.length ? [spec.cardTypes.join(' or ') + ' card'] : (spec.kinds || ['target']));
    words.push(kinds.map((k, i) => plural && i === kinds.length - 1 ? k + 's' : k).join(' or '));
    if (spec.zone === 'graveyard') words.push(spec.ctrl === 'you' ? 'in your graveyard' : 'in a graveyard');
    if (spec.exiledWith) words.push('exiled with this');
    else if (spec.ctrl === 'you') words.push('you control');
    if (spec.ctrl === 'opp') words.push('an opponent controls');
    if (spec.powLtSrc) words.push('with lesser power');
    if (spec.powMax != null) words.push(`with power ${spec.powMax} or less`);
    if (spec.ptEitherMax != null) words.push(`with power or toughness ${spec.ptEitherMax} or less`);
    if (spec.noCounters) words.push('with no counters on it');
    if (spec.mvMax != null && spec.mvMin === spec.mvMax) words.push(`with mana value ${spec.mvMax}`);
    else if (spec.mvMax != null) words.push(`with mana value ${spec.mvMax} or less`);
    if (spec.totalMvMax != null) words.push(`with total mana value ${spec.totalMvMax} or less`);
    if (spec.withKw) words.push('with ' + spec.withKw);
    if (spec.withoutKw) words.push('without ' + spec.withoutKw);
    return words.join(' ');
  }

  return { protTokens, analyze, keywordsOf, targetOk, describeTarget, parseEffect, normalise, keywordLine, readTokens, KEYWORDS };
});
