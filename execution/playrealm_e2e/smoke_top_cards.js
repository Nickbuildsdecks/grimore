#!/usr/bin/env node
// Plays each of the most-played cards in a real browser game on the sandbox table, one at a time:
// puts the card in hand, casts or plays it, answers every choice it asks for with the first legal
// option, and lets it resolve. A card fails when the page throws an error, or the card never
// finishes resolving. Prints card names, the kind of failure and the first frame of the page's
// stack trace, never the card's text.
//
//   node execution/playrealm_e2e/smoke_top_cards.js /tmp/oracle.json [N]
//
// Needs playwright on NODE_PATH (the CI job installs it outside the repository).
const fs = require('fs');
const { chromium } = require('playwright');
const { setup, startGame } = require('./lib');

const file = process.argv[2];
const N = +(process.argv[3] || 500);
if (!file) { console.error('usage: smoke_top_cards.js oracle.json [N]'); process.exit(2); }

// The table builds a card from a Scryfall entry the same way (slimScryfall in public/sandbox.js).
function toCard(sc) {
  const faces = Array.isArray(sc.card_faces) ? sc.card_faces : null;
  const twoImageFaces = faces && faces.length > 1 && faces[0].image_uris;
  const front = twoImageFaces ? faces[0] : sc;
  return {
    name: sc.name,
    typeLine: front.type_line || sc.type_line || '',
    oracle: front.oracle_text != null ? front.oracle_text : (sc.oracle_text || (faces ? faces.map(f => f.oracle_text).join('\n//\n') : '')),
    manaCost: front.mana_cost != null ? front.mana_cost : (sc.mana_cost || ''),
    cmc: sc.cmc || 0,
    power: front.power != null ? front.power : (sc.power != null ? sc.power : null),
    toughness: front.toughness != null ? front.toughness : (sc.toughness != null ? sc.toughness : null),
    loyalty: front.loyalty != null ? front.loyalty : (sc.loyalty != null ? sc.loyalty : null),
    colors: (sc.colors || sc.color_identity || []).join(''),
  };
}

const LEGAL_SKIP = new Set(['token', 'emblem', 'art_series', 'double_faced_token', 'planar', 'scheme', 'vanguard']);
function topCards() {
  const all = JSON.parse(fs.readFileSync(file, 'utf8'));
  const ok = all.filter(c => c.edhrec_rank && !LEGAL_SKIP.has(c.layout));
  ok.sort((a, b) => a.edhrec_rank - b.edhrec_rank);
  return ok.slice(0, N);
}

// a page error message is printed only when it holds none of the card's own text
function safeMsg(msg, oracle) {
  const m = String(msg || '').slice(0, 160).replace(/\s+/g, ' ');
  const o = String(oracle || '').toLowerCase();
  const ml = m.toLowerCase();
  for (let i = 0; i + 12 <= ml.length; i++) if (o.includes(ml.slice(i, i + 12))) return '[message withheld: it quotes card text]';
  return m;
}
function frameOf(stack) {
  const lines = String(stack || '').split('\n').slice(1);
  for (const l of lines) { const m = l.match(/\/(public\/)?([\w.-]+\.js)(?:\?[^:)]*)?:(\d+):\d+/); if (m) return `${m[2]}:${m[3]}`; }
  return '?';
}

(async () => {
  const cards = topCards();
  const stub = await require('./stub-server').start(0);
  const base = stub.url;
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  const page = await ctx.newPage();
  await setup(page, { mockArt: true });
  const errs = [];
  page.on('pageerror', e => errs.push({ msg: e.message, frame: frameOf(e.stack) }));
  page.on('dialog', d => d.dismiss().catch(() => {}));
  await startGame(page, base, { format: 'modern' });
  const wait = ms => page.waitForTimeout(ms);

  // Baseline: a creature, an artifact, an enchantment and a Forest on each side, a creature card in each graveyard, a spare card in hand.
  const base0 = await page.evaluate(() => {
    const s = Arena._state(); const src = s.players.me.zones.library[0];
    window.__smkSrc = JSON.parse(JSON.stringify(src));   // a fixed template: the library runs dry after a few hundred cards
    const mk = (owner, zone, name, typeLine, extra) => {
      const c = JSON.parse(JSON.stringify(src)); c.uid = 'smk' + Math.floor(Math.random() * 1e8); c.name = name; c.typeLine = typeLine;
      c.oracle = ''; c.oracleText = ''; c.oracle_text = ''; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false;
      c.faces = null; c.owner = owner; c.sick = false; c.manaCost = '{1}'; c.cmc = 2; c.row = /Creature/.test(typeLine) ? 'front' : 'back';
      for (const k of ['eotKws','eotFlags','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords']) delete c[k];
      Object.assign(c, extra || {}); s.players[owner].zones[zone].push(c); return c.uid;
    };
    for (const o of ['me', 'p2']) {
      mk(o, 'battlefield', 'Smoke Bear', 'Creature — Bear', { power: '2', toughness: '2' });
      mk(o, 'battlefield', 'Smoke Rock', 'Artifact', {});
      mk(o, 'battlefield', 'Smoke Charm', 'Enchantment', {});
      mk(o, 'graveyard', 'Smoke Corpse', 'Creature — Zombie', { power: '3', toughness: '3' });
      mk(o, 'battlefield', 'Forest', 'Basic Land — Forest', { row: 'back', manaCost: '', cmc: 0 });
    }
    // a spare card in hand, for spells that discard as a cost
    mk('me', 'hand', 'Smoke Spare', 'Sorcery', {});
    Arena.openTool('dice'); Arena.closeTool();
    const keep = {}; for (const [seat, p] of Object.entries(s.players)) keep[seat] = Object.fromEntries(Object.entries(p.zones).map(([z, l]) => [z, l.map(c => c.uid)]));
    return keep;
  });

  // Back to the starting position: only the baseline cards, untapped and undamaged, life 20, my main phase.
  const reset = () => page.evaluate((keep) => {
    const s = Arena._state();
    s.gameOver = false; s.keepPlaying = false;
    const ov = document.getElementById('sandbox-game-over'); if (ov) ov.classList.remove('open');
    s.stack.length = 0;
    { const f = document.getElementById('advisor-rules-feed'); if (f) f.textContent = ''; }
    // every baseline card goes back to the zone it started in, wherever the last card sent it (a destroyed bear comes back)
    const all = new Map();
    for (const p of Object.values(s.players)) for (const [z, l] of Object.entries(p.zones)) if (z !== 'library') l.forEach(c => all.set(c.uid, c));
    for (const [seat, p] of Object.entries(s.players)) {
      p.eliminated = false; p.life = 20; p.poison = 0; p.landsThisTurn = 0;
      for (const z of Object.keys(p.zones)) {
        if (z === 'library') continue;
        p.zones[z] = ((keep[seat] && keep[seat][z]) || []).map(u => all.get(u)).filter(Boolean);
        p.zones[z].forEach(c => { c.faceDown = false; delete c.eotKws; delete c.eotFlags; delete c.flipped; });
      }
      for (const c of p.zones.battlefield) { c.tapped = false; c.damage = 0; c.counters = {}; c.ptMod = {}; delete c.attachedTo; }
    }
    if (s.mode2) s.mode2 = null;
    document.body.classList.remove('fx-choosing');
    // keep both libraries stocked so drawing never empties them over a 500-card run
    for (const [seat, p] of Object.entries(s.players)) while (window.__smkSrc && p.zones.library.length < 30) { const c = JSON.parse(JSON.stringify(window.__smkSrc)); c.uid = 'lib' + Math.floor(Math.random() * 1e8); c.owner = seat; p.zones.library.push(c); }
    // a card that stopped partway can leave an overlay open: close it so the next card starts clean
    document.querySelectorAll('.fullscreen-overlay.open, #fx-picker.open, #dialog-modal.open').forEach(n => n.classList.remove('open'));
    s.stack.length = 0;
    Arena.openTool('dice'); Arena.closeTool();
  }, base0);
  const toMain = async () => { for (let i = 0; i < 12; i++) { if (await page.evaluate(() => /main/.test(Arena._state().phase) && Arena._state().activeSeat === 'me')) return true; const b = page.locator('#btn-pass-phase'); if (await b.count()) await b.click({ timeout: 2000 }).catch(() => {}); await wait(300); } return false; };
  const inject = (card) => page.evaluate((cd) => {
    const s = Arena._state(); const me = s.players.me; const src = window.__smkSrc || me.zones.library[0];
    const c = JSON.parse(JSON.stringify(src)); c.uid = 'smoke' + Math.floor(Math.random() * 1e8);
    Object.assign(c, cd); c.oracleText = cd.oracle; c.oracle_text = cd.oracle; c.faces = null; c.counters = {}; c.ptMod = {}; c.manaCost = ''; c.owner = 'me';
    for (const k of ['eotKws','eotFlags','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','splitHalf']) delete c[k];
    me.zones.hand.push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid;
  }, card);
  // one step of answering whatever the table asks; returns 'idle' when nothing is open and nothing is pending
  let trace = [];
  const step = async () => {
    const picker = page.locator('#fx-picker.open');
    if (await picker.count()) {
      trace.push('picker' + (await picker.locator('.fx-pick').count()));
      const btn = picker.locator('.fx-picker-foot .arena-btn-primary');
      if (await btn.count() && await btn.isEnabled()) { await btn.click({ timeout: 2000 }).catch(() => {}); return 'acted'; }
      const pick = picker.locator('.fx-pick:not(.on)');
      if (await pick.count()) { await pick.first().click({ timeout: 2000 }).catch(() => {}); return 'acted'; }
      const any = picker.locator('.fx-picker-foot button');
      if (await any.count()) { await any.last().click({ timeout: 2000 }).catch(() => {}); return 'acted'; }
      return 'stuck-picker';
    }
    const scry = page.locator('#scry-overlay.open [data-act="finishScry"]');
    if (await scry.count()) { await scry.first().click({ timeout: 2000 }).catch(() => {}); return 'acted'; }
    const full = page.locator('.fullscreen-overlay.open .arena-btn-primary');
    if (await full.count()) { await full.first().click({ timeout: 2000 }).catch(() => {}); return 'acted'; }
    const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary');
    if (await dlg.count()) { trace.push('dialog'); await dlg.first().click({ timeout: 2000 }).catch(() => {}); return 'acted'; }
    const m = await page.evaluate(() => { const m = Arena._state().mode2; if (!m) return null; return { kind: m.kind, legal: m.legal ? Array.from(m.legal) : [], chosen: m.chosen ? Array.from(m.chosen) : [], upTo: !!m.upTo }; });
    if (m) {
      trace.push(m.kind + m.legal.length);
      if (m.kind !== 'fx') { const c = page.locator('#mode-banner .mode-cancel').last(); if (await c.count()) await c.click({ timeout: 2000 }).catch(() => {}); return 'acted'; }
      const open = m.legal.filter(k => !m.chosen.includes(k));
      if (!open.length || (m.upTo && m.chosen.length)) { const d = page.locator('#mode-banner .fx-done'); if (await d.count()) { await d.click({ timeout: 2000 }).catch(() => {}); return 'acted'; } return 'stuck-target'; }
      // prefer an opponent's thing, then anything
      const k = open.find(x => x === 'p:p2') || open.find(x => /^c:/.test(x) && x.includes('smk')) || open[0];
      const sel = k.startsWith('p:') ? `.plate[data-seat="${k.slice(2)}"] .plate-name` : `.card[data-uid="${k.slice(2)}"]`;
      const n = page.locator(sel).first();
      if (await n.count()) {
        const before = m.chosen.length;
        await n.click({ timeout: 2000 }).catch(() => {});
        await wait(120);
        const after = await page.evaluate(() => { const m = Arena._state().mode2; return m && m.chosen ? m.chosen.size : -1; });
        // a covered card (under the hand, say): press it the way the page itself would hear it
        if (after === before) await page.evaluate((q) => { const el = document.querySelector(q); if (!el) return; for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) el.dispatchEvent(t.startsWith('pointer') ? new PointerEvent(t, { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' }) : new MouseEvent(t, { bubbles: true, cancelable: true, button: 0 })); }, sel);
      }
      else await page.evaluate((key) => { const m = Arena._state().mode2; if (m && m.chosen) m.chosen.add(key); }, k);
      return 'acted';
    }
    const busy = await page.evaluate(() => { const d = Arena._debug ? Arena._debug() : {}; return !!(Arena._state().stack.length || d.queue || d.flushing); });
    if (busy) return 'busy';   // the table resolves the stack by itself
    return 'idle';
  };

  const results = [];
  const t0 = Date.now();
  for (let i = 0; i < cards.length; i++) {
    const sc = cards[i];
    const card = toCard(sc);
    let res = 'ok', detail = '';
    try {
      await reset();
      if (!(await toMain())) { await reset(); }
      const e0 = errs.length;
      trace = [];
      const uid = await inject(card);
      await wait(150);
      const h = page.locator(`#arena-hand .hand-card[data-uid="${uid}"]`);
      await h.click({ timeout: 3000 }).catch(() => {});
      await wait(250);
      let idle = 0, last = '';
      for (let k = 0; k < 60; k++) {
        last = await step();
        if (last === 'idle') { if (++idle >= 3) break; } else idle = 0;
        await wait(last === 'busy' ? 350 : 200);
      }
      if (errs.length > e0) { res = 'error'; const e = errs[e0]; detail = `${e.frame} ${safeMsg(e.msg, card.oracle)}`; }
      else if (last !== 'idle') { res = 'stuck'; detail = last; }
      else {
        const at = await page.evaluate((u) => { const s = Arena._state(); for (const [seat, p] of Object.entries(s.players)) for (const [z, l] of Object.entries(p.zones)) if (l.some(c => c.uid === u)) return seat + ':' + z; return s.stack.some(x => x.card && x.card.uid === u) ? 'stack' : 'gone'; }, uid);
        if (at === 'me:hand') { res = 'not-played'; const why = await page.evaluate(() => { const f = document.getElementById('advisor-rules-feed'); const l = f && f.lastElementChild; return l ? l.textContent.replace(/\s+/g, ' ').trim().slice(0, 140) : ''; }); const mine = await page.evaluate(() => Arena._state().players.me.zones.battlefield.map(c => c.name.split(' ')[1] || c.name).join('/')); detail = 'still in hand' + (why ? ' (table said: ' + safeMsg(why, card.oracle) + ')' : '') + ` [seen: ${trace.slice(0, 8).join(',') || 'nothing'}; my side: ${mine}]`; }
        else detail = at;
      }
    } catch (e) { res = 'harness'; detail = String(e.message || e).split('\n')[0].slice(0, 120); }
    results.push({ rank: sc.edhrec_rank, name: card.name, res, detail });
    if ((i + 1) % 50 === 0) console.log(`  ... ${i + 1}/${cards.length} played, ${Math.round((Date.now() - t0) / 1000)}s`);
  }
  await browser.close(); stub.close && stub.close();

  const bad = results.filter(r => r.res !== 'ok');
  const by = {}; for (const r of results) by[r.res] = (by[r.res] || 0) + 1;
  console.log(`\nSMOKE: played the ${results.length} most-played cards one at a time in a real browser game`);
  console.log('  ' + Object.entries(by).map(([k, v]) => `${k} ${v}`).join(', '));
  console.log('\nCARDS THAT DID NOT FINISH CLEANLY (rank, name, result, where):');
  for (const r of bad) console.log(`  #${r.rank} ${r.name}: ${r.res} ${r.detail}`);
  const errFrames = {}; for (const r of bad.filter(r => r.res === 'error')) { const f = r.detail.split(' ')[0]; errFrames[f] = (errFrames[f] || 0) + 1; }
  if (Object.keys(errFrames).length) { console.log('\nPAGE ERRORS BY PLACE IN THE CODE:'); for (const [f, n] of Object.entries(errFrames).sort((a, b) => b[1] - a[1])) console.log(`  ${n}  ${f}`); }
  process.exit(bad.filter(r => r.res === 'error').length ? 1 : 0);
})().catch(e => { console.error('smoke harness failed:', e.message); process.exit(3); });
