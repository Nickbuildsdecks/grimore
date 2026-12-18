// Card-pool audit for the Grimore table's card-text engine (public/card-fx.js).
// Usage: node execution/card_audit/audit.js <scryfall oracle-cards.json> [--samples]
// Reads every real card (no tokens, art cards or un-sets), runs CardFx.analyze on each face, and prints
// how many cards the table plays by itself, in part, or only by hand, overall and by mechanic.
'use strict';
const fs = require('fs');
const path = require('path');
const CardFx = require('../../public/card-fx.js');

const file = process.argv[2];
if (!file) { console.error('usage: audit.js <oracle-cards.json>'); process.exit(2); }
const all = JSON.parse(fs.readFileSync(file, 'utf8'));
const SKIP_LAYOUTS = new Set(['token', 'double_faced_token', 'emblem', 'art_series', 'vanguard', 'scheme', 'planar', 'augment', 'host', 'reversible_card']);
const real = all.filter(c => !SKIP_LAYOUTS.has(c.layout) && c.set_type !== 'funny' && c.set_type !== 'memorabilia' && c.legalities && Object.values(c.legalities).some(v => v === 'legal' || v === 'restricted'));

const RANK = { full: 0, partial: 1, manual: 2 };
const tally = { full: 0, partial: 0, manual: 0 };
const groups = {};
const unparsed = new Map();
const shapeCards = new Map();   // shape -> [rank, card name] (names only, to pick which cards to look up next)
const byRank = [];
function bump(g, st) { const o = groups[g] = groups[g] || { cards: 0, auto: 0, none: 0, assist: 0, manual: 0 }; o.cards++; o[st]++; }
function shape(t) {
  return t.replace(/\{[^}]+\}/g, '{N}').replace(/\b\d+\b/g, 'N').replace(/\b(one|two|three|four|five|six|x)\b/g, 'N').replace(/@t\d/g, 'target').slice(0, 110);
}
for (const c of real) {
  const faces = c.card_faces && c.layout !== 'flip' ? c.card_faces : [c];
  let worst = 'full';
  const gaps = [];
  for (const f of faces) {
    const a = CardFx.analyze({ name: f.name || c.name, oracle: f.oracle_text || '', typeLine: f.type_line || c.type_line || '' });
    const cov = a.coverage === 'vanilla' ? 'full' : a.coverage;
    if (RANK[cov] > RANK[worst]) worst = cov;
    for (const n of a.nodes) {
      let g;
      if (n.kind === 'keyword') g = 'keyword: ' + ((n.keyword && n.keyword.name) || String(n.text).split(' ')[0]);
      else if (n.kind === 'trigger') g = 'trigger: ' + (n.event ? n.event.join('/') : 'other');
      else if (n.kind === 'spell') g = 'spell: ' + ([...new Set((n.effect.ops || []).map(o => o.op))].join('+') || 'other');
      else if (n.kind === 'modal') g = 'modal spell';
      else g = n.kind + (n.kind === 'static' && n.status !== 'manual' ? ': ' + (n.buff ? 'buff' : n.restrict ? 'restriction' : n.entersTapped ? 'enters tapped' : n.additionalCost ? 'additional cost' : 'other') : '');
      bump(g, n.status);
      if (n.status === 'manual' || n.status === 'assist') gaps.push(g + ' ' + n.status);
      if (n.status === 'manual' || n.status === 'assist') {
        const texts = n.effect && n.effect.unparsed && n.effect.unparsed.length ? n.effect.unparsed : [n.text];
        for (const t of texts) { const k = shape(String(t)); unparsed.set(k, (unparsed.get(k) || 0) + 1); const sc = shapeCards.get(k) || []; sc.push([c.edhrec_rank || 1e9, c.name]); shapeCards.set(k, sc); }
      }
    }
  }
  tally[worst]++;
  byRank.push([c.edhrec_rank || 1e9, worst, c.name, gaps]);
}
byRank.sort((a, b) => a[0] - b[0]);
const pct = (n, d) => (100 * n / d).toFixed(1) + '%';
const total = real.length;
console.log(`CARD AUDIT: ${total} cards`);
console.log(`  plays itself (full):   ${tally.full} (${pct(tally.full, total)})`);
console.log(`  partly (assisted):     ${tally.partial} (${pct(tally.partial, total)})`);
console.log(`  by hand (manual):      ${tally.manual} (${pct(tally.manual, total)})`);
for (const top of [100, 500, 1000, 2000, 3000, 5000]) {
  const s = byRank.slice(0, top); const f = s.filter(x => x[1] === 'full').length, p = s.filter(x => x[1] === 'partial').length;
  console.log(`  top ${top} by EDHREC play: full ${pct(f, top)}, partial ${pct(p, top)}, manual ${pct(top - f - p, top)}`);
}
console.log('\nBY MECHANIC (abilities, not cards): name | count | auto+none | assist | manual');
Object.entries(groups).sort((a, b) => b[1].cards - a[1].cards).slice(0, 90).forEach(([g, o]) => {
  console.log(`  ${g.padEnd(42)} ${String(o.cards).padStart(6)}  ${pct(o.auto + o.none, o.cards).padStart(6)}  ${pct(o.assist, o.cards).padStart(6)}  ${pct(o.manual, o.cards).padStart(6)}`);
});
console.log('\nTOP NOT-YET-AUTOMATED TEXT SHAPES:');
[...unparsed.entries()].sort((a, b) => b[1] - a[1]).slice(0, process.argv.includes('--samples') ? 200 : 80).forEach(([k, n]) => console.log(`  ${String(n).padStart(5)}  ${k}`));
console.log('\nMOST-PLAYED CARDS FOR EACH OF THE TOP 40 SHAPES (names only):');
[...unparsed.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40).forEach(([k, n], i) => { const names = [...new Set((shapeCards.get(k) || []).sort((a, b) => a[0] - b[0]).map(x => x[1]))].slice(0, 5); console.log(`  shape ${i + 1} (${n}): ${names.join(' | ')}`); });
console.log('\nTOP 250 MOST-PLAYED CARDS NOT FULLY AUTOMATED (with the kind of ability that is not):');
byRank.filter(x => x[1] !== 'full').slice(0, 250).forEach(x => console.log(`  #${x[0]} ${x[2]} (${x[1]}) [${x[3].join('; ')}]`));
// structure only (no card text): which ops and statuses a few named cards parse to, to find gaps that tests with hand-typed text miss
const EXPLAIN = (process.env.AUDIT_EXPLAIN || "Dawn's Truce|Etali, Primal Storm|Braids, Arisen Nightmare|Sevinne's Reclamation|Aetherflux Reservoir|Dauthi Voidwalker|Opposition Agent|Birgi, God of Storytelling // Harnfik, Nightmare Smith|Isochron Scepter|Strionic Resonator").split('|');
const opNames = (ops) => (ops || []).map(o => o.op + (o.op === 'if' ? '(' + Object.keys(o.cond || {}).join(',') + ':' + opNames(o.ops) + ')' : '') + (o.optional ? '?' : '')).join(',');
console.log('\nSTRUCTURE OF SELECTED CARDS (ops and statuses only):');
for (const c of real.filter(c => EXPLAIN.includes(c.name))) {
  const faces = c.card_faces && c.layout !== 'flip' ? c.card_faces : [c];
  for (const f of faces) {
    const a = CardFx.analyze({ name: f.name || c.name, oracle: f.oracle_text || '', typeLine: f.type_line || c.type_line || '' });
    console.log(`  ${f.name || c.name}: ${a.coverage}`);
    for (const n of a.nodes) console.log(`    ${n.kind} ${n.status} ${n.event ? n.event.join('/') : ''} targets=${n.effect && n.effect.targets ? n.effect.targets.length : 0} ops=[${n.effect ? opNames(n.effect.ops) : ''}] unparsed=${n.effect && n.effect.unparsed ? n.effect.unparsed.length : 0}${n.keyword ? ' kw=' + n.keyword.name + ':' + n.keyword.status : ''}`);
  }
}
const out = path.join(__dirname, 'out'); fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify({ total, tally, groups, top: [...unparsed.entries()].sort((a, b) => b[1] - a[1]).slice(0, 400) }, null, 1));
