#!/usr/bin/env node
// Play Realm browser regression test.
//
// Drives the real sandbox page in headless Chromium and asserts that the
// battlefield works: layout at several screen sizes, every table control,
// combat against the AI, Commander, replays and a two-player Socket.IO game.
//
// Usage:
//   node execution/playrealm_e2e/verify_playrealm_browser.js
//       Starts an offline stub server (fixture decks, real multiplayer.js)
//       and mocks Scryfall art. Needs no network and no database.
//   BASE_URL=http://localhost:3000 node execution/playrealm_e2e/verify_playrealm_browser.js
//       Runs against a running Grimore server instead.
//   REAL_ART=1      fetch real Scryfall images instead of placeholders.
//   SUITES=layout,table   run only some suites (layout, table, combat,
//                         commander, pod, replay, touch, multiplayer, livepod).
//   SHOTS=1         save a screenshot after each suite to playrealm_e2e/out/.
//
// Exits 0 when every step passes, 1 otherwise.
const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright');
const { setup, startGame, pickDeck, menuClick, putOnBattlefield, zones, runner, assert, clickEndTurn } = require('./lib');

const OUT = path.join(__dirname, 'out');
fs.mkdirSync(OUT, { recursive: true });
const MOCK_ART = process.env.REAL_ART !== '1';
const SHOTS = process.env.SHOTS === '1';
const ONLY = (process.env.SUITES || '').split(',').map(s => s.trim()).filter(Boolean);
const want = s => !ONLY.length || ONLY.includes(s);
const wait = (p, ms) => p.waitForTimeout(ms);

async function newPage(browser, viewport = { width: 1600, height: 900 }) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  const errs = await setup(page, { mockArt: MOCK_ART });
  // A hand card stays raised while the pointer rests on it, as it does for a player, and can cover the battlefield.
  // A test click on the table first moves the pointer off the hand, as a player would.
  const L = Object.getPrototypeOf(page.locator('body'));
  if (!L.__gmClick) {
    const orig = L.click; L.__gmClick = true;
    L.click = async function (opts) {
      const onTable = await this.first().evaluate(e => !e.closest('#card-ctx-menu, .ctx-submenu, #dialog-modal, #fx-picker, #mode-banner'), null, { timeout: 2000 }).catch(() => false);
      if (onTable) await this.page().mouse.move(800, 2).catch(() => {});
      return orig.call(this, opts);
    };
  }
  return { page, errs, ctx };
}

// ---------------------------------------------------------------- layout
async function suiteLayout(browser, base, r) {
  for (const vp of [{ width: 1366, height: 768 }, { width: 1920, height: 1080 }, { width: 2560, height: 1440 }]) {
    const { page, errs, ctx } = await newPage(browser, vp);
    const tag = `${vp.width}x${vp.height}`;
    await r.step(page, `${tag} game starts`, async () => {
      await startGame(page, base);
      const z = await zones(page);
      assert(z.hand === 7, `expected 7 cards in hand, got ${z.hand}`);
      assert(z.lib > 0, 'library empty');
    });
    await r.step(page, `${tag} zones visible and on screen`, async () => {
      const sel = ['.seat-me .plate', '.seat-opp .plate', '.seat-me .pile-library', '.seat-me .pile-graveyard', '.seat-me .pile-exile',
        '.seat-opp .pile-library', '.seat-opp .pile-graveyard', '#arena-hand .hand-card', '.midline', '#btn-pass-phase', '#btn-end-turn', '.seat-me .bf', '.seat-opp .bf'];
      for (const s of sel) {
        const box = await page.locator(s).first().boundingBox();
        assert(box, `${s} not rendered`);
        assert(box.x >= -1 && box.y >= -1 && box.x + box.width <= vp.width + 1 && box.y < vp.height - 40 && box.width > 0 && box.height > 0, `${s} off screen ${JSON.stringify(box)}`);
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1 || document.documentElement.scrollHeight > innerHeight + 1);
      assert(!overflow, 'page scrolls (content overflows the viewport)');
    });
    await r.step(page, `${tag} battlefield cards readable and contained`, async () => {
      for (let i = 0; i < 4; i++) await putOnBattlefield(page, 'Land');
      for (let i = 0; i < 6; i++) await putOnBattlefield(page, 'Creature');
      await wait(page, 400);
      const bf = await page.locator('.seat-me .bf').boundingBox();
      const cards = await page.locator('.seat-me .bf .card').evaluateAll(els => els.map(e => e.getBoundingClientRect().toJSON()));
      assert(cards.length >= 2, 'cards not rendered on battlefield');
      const minW = Math.min(...cards.map(c => c.width));
      assert(minW >= 70, `battlefield cards too small to read (${Math.round(minW)}px wide)`);
      for (const c of cards) assert(c.bottom <= bf.y + bf.height + 2 && c.top >= bf.y - 2, 'card spills out of the playmat');
    });
    await r.step(page, `${tag} hand does not cover turn buttons`, async () => {
      const btn = await page.locator('#btn-pass-phase').boundingBox();
      const hit = await page.evaluate(({ x, y }) => { const e = document.elementFromPoint(x, y); return e && !!e.closest('#btn-pass-phase'); }, { x: btn.x + btn.width / 2, y: btn.y + btn.height / 2 });
      assert(hit, 'Next button is covered by another element');
    });
    if (SHOTS) await page.screenshot({ path: `${OUT}/layout-${tag}.png` });
    await r.step(page, `${tag} no script errors`, async () => assert(!errs.length, errs.join(' | ')));
    await ctx.close();
  }
}

// ---------------------------------------------------------------- table controls
async function suiteTable(browser, base, r) {
  const { page, errs, ctx } = await newPage(browser);
  const ok = async () => { await page.locator('#dialog-foot .arena-btn-primary').click(); await wait(page, 400); };
  const lib = page.locator('.seat-me .pile-library');
  await r.step(page, 'start', () => startGame(page, base));

  await r.step(page, 'play land from hand by click', async () => {
    await page.evaluate(() => { const me = Arena._state().players.me; const i = me.zones.library.findIndex(c => /Land/.test(c.typeLine)); me.zones.hand.push(me.zones.library.splice(i, 1)[0]); Arena.openTool('dice'); Arena.closeTool(); });
    await wait(page, 300);
    const before = await zones(page);
    await page.locator('#arena-hand .hand-card').last().click(); await wait(page, 500);
    const after = await zones(page);
    assert(after.bf === before.bf + 1 && after.hand === before.hand - 1, `land not played ${JSON.stringify([before, after])}`);
  });
  await r.step(page, 'drag card from hand to battlefield', async () => {
    // Drag a creature (no targets to choose); it goes on the stack, then resolves.
    const cuid = await page.evaluate(() => { const me = Arena._state().players.me; const i = me.zones.library.findIndex(c => /Creature/.test(c.typeLine)); const c = me.zones.library.splice(i, 1)[0]; me.zones.hand.push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; });
    await wait(page, 300);
    const before = await zones(page);
    const card = page.locator(`#arena-hand .hand-card[data-uid="${cuid}"]`);
    const from = await card.boundingBox(); const to = await page.locator('.seat-me .bf').boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + 20); await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 }); await page.mouse.up(); await wait(page, 600);
    for (let i = 0; i < 15 && (await zones(page)).stack; i++) await wait(page, 400);
    const after = await zones(page);
    assert(after.hand === before.hand - 1 && after.bf === before.bf + 1, `drag did not move card ${JSON.stringify([before, after])}`);
  });
  const creatureUid = await putOnBattlefield(page, 'Creature');
  await wait(page, 300);
  const creature = page.locator(`.seat-me .card[data-uid="${creatureUid}"]`);
  await r.step(page, 'double-click taps and untaps', async () => {
    const tapped = () => page.evaluate(u => Arena._state().players.me.zones.battlefield.find(c => c.uid === u).tapped, creatureUid);
    await creature.dblclick(); await wait(page, 250); assert(await tapped(), 'not tapped');
    await creature.dblclick(); await wait(page, 250); assert(!(await tapped()), 'not untapped');
  });
  await r.step(page, 'right-click +1/+1 counter', async () => {
    await creature.click({ button: 'right' }); await wait(page, 200);
    await page.locator('#card-ctx-menu > .ctx-item.has-sub', { hasText: 'Counters' }).first().hover(); await wait(page, 250);
    await page.locator('#card-ctx-menu .ctx-submenu .ctx-item', { hasText: '+1/+1' }).first().click(); await wait(page, 300);
    const n = await page.evaluate(u => (Arena._state().players.me.zones.battlefield.find(c => c.uid === u).counters || {})['+1/+1'] || 0, creatureUid);
    assert(n === 1, `counter count ${n}`);
  });
  await r.step(page, 'inspect card (i)', async () => {
    await creature.hover(); await page.keyboard.press('i'); await wait(page, 400);
    assert(await page.locator('#inspect-modal.open, .inspect-overlay.open, [id*="inspect"].open').count(), 'inspect did not open');
    await page.keyboard.press('Escape'); await wait(page, 300);
  });
  await r.step(page, 'scry 2 (one to bottom)', async () => {
    const top = await page.evaluate(() => Arena._state().players.me.zones.library.slice(0, 2).map(c => c.uid));
    await lib.click({ button: 'right' }); await menuClick(page, 'Scry X'); await page.fill('#dialog-body input', '2'); await ok();
    const btns = page.locator('#scry-cards .scry-btn'); assert(await btns.count() > 1, 'scry choices missing');
    await btns.nth(1).click(); await page.click('#scry-overlay [data-act="finishScry"]'); await wait(page, 400);
    const after = await page.evaluate(() => { const l = Arena._state().players.me.zones.library; return { top: l[0].uid, bottom: l[l.length - 1].uid }; });
    assert(top.includes(after.bottom), 'scried card not on the bottom');
  });
  await r.step(page, 'surveil 2 (one to graveyard)', async () => {
    const before = await zones(page);
    await lib.click({ button: 'right' }); await menuClick(page, 'Surveil X'); await page.fill('#dialog-body input', '2'); await ok();
    await page.locator('#scry-cards .scry-btn').nth(1).click(); await page.click('#scry-overlay [data-act="finishScry"]'); await wait(page, 400);
    assert((await zones(page)).gy === before.gy + 1, 'surveil did not bin a card');
  });
  await r.step(page, 'mill 2', async () => {
    const before = await zones(page);
    await lib.click({ button: 'right' }); await menuClick(page, 'Mill X'); await page.fill('#dialog-body input', '2'); await ok();
    assert((await zones(page)).gy === before.gy + 2, 'mill count wrong');
  });
  await r.step(page, 'exile top card', async () => {
    const before = await zones(page);
    await lib.click({ button: 'right' }); await menuClick(page, 'Exile top X'); await page.fill('#dialog-body input', '1'); await ok();
    assert((await zones(page)).ex === before.ex + 1, 'exile count wrong');
  });
  await r.step(page, 'search library and filter', async () => {
    await lib.click({ button: 'right' }); await menuClick(page, 'Search library'); await wait(page, 400);
    await page.fill('#zone-modal-search', 'mountain'); await wait(page, 300);
    const n = await page.locator('#zone-modal .card:visible, #zone-modal-grid .card:visible, .zone-viewer .card:visible').count();
    assert(n > 0, 'no Mountains shown in search');
    await page.keyboard.press('Escape'); await wait(page, 300);
  });
  await r.step(page, 'graveyard viewer opens', async () => {
    await page.click('.seat-me .pile-graveyard'); await wait(page, 400);
    assert(await page.locator('.zone-viewer.open, #zone-modal.open, [class*="viewer"].open').count(), 'viewer did not open');
    await page.keyboard.press('Escape'); await wait(page, 300);
  });
  await r.step(page, 'equip attaches to creature', async () => {
    const eqUid = await page.evaluate(() => { const me = Arena._state().players.me; const c = me.zones.battlefield.find(c => /Land/.test(c.typeLine)); c.typeLine = 'Artifact — Equipment'; Arena.openTool('dice'); Arena.closeTool(); return c.uid; });
    await wait(page, 300);
    await page.locator(`.seat-me .card[data-uid="${eqUid}"]`).click({ button: 'right' }); await menuClick(page, 'Equip'); await wait(page, 300);
    const modeBefore = await page.evaluate(() => JSON.stringify(Arena._state().mode2));
    await page.evaluate(() => {
      window.__clickSeen = [];
      for (const type of ['pointerdown', 'pointerup', 'click']) {
        document.addEventListener(type, (e) => {
          const c = e.target.closest && e.target.closest('.card');
          window.__clickSeen.push(`${type}:${e.target.tagName}.${e.target.className}${c ? ' card=' + c.dataset.uid + '/' + c.dataset.zone : ' no-card'}`);
        }, { capture: true, once: true });
      }
    });
    await creature.click(); await wait(page, 500);
    const att = await page.evaluate(u => Arena._state().players.me.zones.battlefield.find(c => c.uid === u).attachedTo, eqUid);
    if (att !== creatureUid) {
      // Say why, since CI has no browser to look at: the mode the menu set, where the creature is,
      // and what actually sits under the point that was clicked.
      const why = await page.evaluate(([cu]) => {
        const st = Arena._state(); const z = Object.entries(st.players.me.zones).find(([, cs]) => cs.some(c => c.uid === cu));
        const n = document.querySelector(`.seat-me .card[data-uid="${cu}"]`); const r = n && n.getBoundingClientRect();
        const top = r && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return `events ${(window.__clickSeen || []).join(' ; ')}; mode after click ${JSON.stringify(st.mode2)}, creature zone ${z && z[0]}, data-zone ${n && n.dataset.zone}, under click ${top ? top.tagName + '.' + top.className : 'nothing'}`;
      }, [creatureUid]);
      assert(false, `equipment attached to ${att}; mode before click ${modeBefore}; ${why}`);
    }
  });
  await r.step(page, 'create token from drawer', async () => {
    const before = await zones(page);
    await page.click('.rail-btn[data-tool="tokens"]'); await wait(page, 400);
    await page.locator('.token-grid > *').first().click(); await wait(page, 500);
    assert((await zones(page)).bf > before.bf, 'token not created');
    await page.click('.rail-btn[data-tool="tokens"]'); await wait(page, 300);
  });
  for (const t of ['counters', 'dice', 'library', 'game', 'settings']) {
    await r.step(page, `drawer ${t} opens`, async () => {
      await page.click(`.rail-btn[data-tool="${t}"]`); await wait(page, 350);
      assert(await page.evaluate(() => document.body.classList.contains('tool-open')), 'drawer not open');
      await page.click(`.rail-btn[data-tool="${t}"]`); await wait(page, 300);
    });
  }
  await r.step(page, 'roll d20', async () => {
    await page.click('.rail-btn[data-tool="dice"]'); await wait(page, 300);
    await page.locator('.die-btn', { hasText: 'd20' }).first().click(); await wait(page, 400);
    await page.click('.rail-btn[data-tool="dice"]');
  });
  await r.step(page, 'instant goes to the stack', async () => {
    await page.evaluate(() => { const me = Arena._state().players.me; const i = me.zones.library.findIndex(c => /Instant/.test(c.typeLine)); me.zones.hand.push(me.zones.library.splice(i, 1)[0]); Arena.openTool('dice'); Arena.closeTool(); });
    await wait(page, 300);
    await page.locator('#arena-hand .hand-card').last().click(); await wait(page, 300);
    if (await page.locator('#dialog-modal.open').count()) { await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); await wait(page, 300); }
    if (await page.locator('body.fx-choosing').count()) { await page.locator('.seat-opp .plate .plate-name').first().click(); await wait(page, 300); }
    const z = await zones(page);
    assert(z.stack >= 1 || z.gy >= 1, 'instant went nowhere');
    await wait(page, 2500);
  });
  await r.step(page, 'log, help and plate menu', async () => {
    await page.click('[data-act="toggleLog"]'); await wait(page, 300); await page.keyboard.press('Escape'); await wait(page, 200);
    await page.click('[data-act="openHelp"]'); await wait(page, 300); await page.keyboard.press('Escape'); await wait(page, 200);
    await page.locator('.seat-opp .plate').click({ button: 'right' }); await wait(page, 300);
    assert(await page.locator('#card-ctx-menu .ctx-item').count(), 'plate menu empty'); await page.keyboard.press('Escape');
  });
  await r.step(page, 'undo restores state', async () => {
    const before = await zones(page);
    await lib.click({ button: 'right' }); await menuClick(page, 'Mill X'); await page.fill('#dialog-body input', '1'); await ok();
    await page.mouse.click(5, 450); await page.keyboard.press('Control+z'); await wait(page, 400);
    const after = await zones(page);
    assert(after.gy === before.gy && after.lib === before.lib, `undo failed ${JSON.stringify([before, after])}`);
  });
  await r.step(page, 'opponent at 0 life ends the game', async () => {
    await page.evaluate(() => Arena.changeLife('p2', -40)); await wait(page, 900);
    assert(await page.locator('#sandbox-game-over.open').count(), 'no game-over screen');
    await page.click('[data-act="goKeepPlaying"]'); await wait(page, 300);
  });
  if (SHOTS) await page.screenshot({ path: `${OUT}/table.png` });
  await r.step(page, 'no script errors', async () => assert(!errs.length, errs.join(' | ')));
  await ctx.close();
}

// ---------------------------------------------------------------- card rules (targets, triggers, resolution)
async function suiteRules(browser, base, r) {
  const { page, errs, ctx } = await newPage(browser);
  await r.step(page, 'start', () => startGame(page, base));
  // Helpers that run inside the page.
  const toHand = (name) => page.evaluate(n => {
    // extra draws (Howling Mine) can pull every copy out of the library, so fall back to the graveyard
    const me = Arena._state().players.me; let z = me.zones.library; let i = z.findIndex(c => c.name === n);
    if (i < 0) { z = me.zones.graveyard; i = z.findIndex(c => c.name === n); }
    if (i < 0) { const h = me.zones.hand.find(c => c.name === n); return h ? h.uid : null; }
    const c = z.splice(i, 1)[0]; me.zones.hand.push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid;
  }, name);
  const toBattlefield = (name) => page.evaluate(n => {
    const me = Arena._state().players.me; const i = me.zones.library.findIndex(c => c.name === n);
    if (i < 0) return null; const c = me.zones.library.splice(i, 1)[0]; c.row = 'front'; c.sick = false; me.zones.battlefield.push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid;
  }, name);
  // Gives the opponent a vanilla 2/2 built from one of my creature cards.
  const oppBear = () => page.evaluate(() => {
    const s = Arena._state(); const src = s.players.me.zones.library.find(c => /Creature/.test(c.typeLine));
    const c = JSON.parse(JSON.stringify(src)); c.uid = 'testbear' + Math.floor(Math.random() * 1e6); c.name = 'Grizzly Bears';
    c.oracle = ''; c.oracleText = ''; c.oracle_text = ''; c.typeLine = 'Creature — Bear'; c.power = '2'; c.toughness = '2'; c.row = 'front'; c.sick = false;
    c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.faces = null; c.owner = 'p2'; for (const k of ['eotKws','eotFlags','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords']) delete c[k];
    s.players.p2.zones.battlefield.push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid;
  });
  const life = (seat) => page.evaluate(s => Arena._state().players[s].life, seat);
  const where = (uid) => page.evaluate(u => { const s = Arena._state(); for (const [seat, p] of Object.entries(s.players)) for (const [z, list] of Object.entries(p.zones)) if (list.some(c => c.uid === u)) return seat + ':' + z; if (s.stack.some(x => x.card.uid === u)) return 'stack'; return null; }, uid);
  // waits for the stack and any triggers still being put on it
  const settle = async () => { for (let i = 0; i < 30; i++) { if (!(await page.evaluate(() => { const d = Arena._debug ? Arena._debug() : {}; return Arena._state().stack.length || d.queue || d.flushing; }))) return; await wait(page, 400); } };
  // Steps share one game, so the hand keeps growing; past a handful of cards they overlap and a click
  // lands on the neighbour. At the start of each step (when nothing is being chosen), move the older
  // cards to the bottom of the library and keep the newest five.
  const trimHand = () => page.evaluate(() => {
    const s = Arena._state(); const me = s.players.me; const h = me.zones.hand; if (h.length <= 6) return 0;
    const ban = document.getElementById('mode-banner'); if ((ban && getComputedStyle(ban).display !== 'none' && ban.textContent.trim()) || document.querySelector('#dialog-modal.open') || s.stack.length) return 0;
    const n = h.length - 5; me.zones.library.push(...h.splice(0, n)); Arena.openTool('dice'); Arena.closeTool(); return n;
  });
  // Every rules check starts from the same table: whatever a check added or put onto the battlefield is taken away
  // when it ends, pass or fail, so an Eidolon left from one check can't draw an extra card in the next.
  const snapTable = (slot) => page.evaluate((slot) => {
    const s = Arena._state(); const keys = Object.keys(s).filter(k => /^fx/.test(k) || ['extraTurns', 'extraCombat', 'fogTurn', 'groundNoBlockTurn', 'keepPlaying', 'gameOver', 'turn', 'phase', 'phaseIdx', 'activeSeat', 'myTurnCount', 'arrows', 'dayNight'].includes(k));
    const snap = { players: structuredClone(s.players), other: {} };
    keys.forEach(k => { try { snap.other[k] = structuredClone(s[k]); } catch (e) {} });
    window['__table_' + slot] = snap; return true;
  }, slot).catch(() => null);
  // puts the whole table back as it was when the check started: players, every zone, life and counters, the turn,
  // and every lasting effect the engine keeps, so nothing one check does can change the next
  const restoreTable = (slot) => page.evaluate((slot) => { try {
    const s = Arena._state(); const sn0 = window['__table_' + slot]; if (!sn0) return;
    const sn = { players: structuredClone(sn0.players), other: {} }; Object.entries(sn0.other).forEach(([k, v]) => { try { sn.other[k] = structuredClone(v); } catch (e) {} });
    Object.keys(sn.players).forEach(k => { s.players[k] = sn.players[k]; });
    Object.keys(s).forEach(k => { if (/^fx/.test(k) && !(k in sn.other) && k !== 'fxBusy') delete s[k]; });
    Object.entries(sn.other).forEach(([k, v]) => { s[k] = v; });
    // a target choice left open must be cancelled, not dropped: its effect waits on the answer and holds every later one
    if (s.mode2 && s.mode2._pending && s.mode2.settle) { s.mode2._pending = false; try { s.mode2.settle(null); } catch (e) {} }
    s.stack.length = 0; s.mode2 = null; s.incoming = null; s.viewer = null;
    document.body.classList.remove('mode-active', 'fx-choosing'); { const b = document.getElementById('mode-banner'); if (b) b.style.display = 'none'; }
    if (s.attackers && s.attackers.clear) s.attackers.clear(); if (s.blocks && s.blocks.clear) s.blocks.clear(); if (s.selection && s.selection.clear) s.selection.clear();
    document.querySelectorAll('.overlay.open, #sandbox-game-over.open').forEach(el => el.classList.remove('open'));
    Arena.openTool('dice'); Arena.closeTool();
  } catch (x) {} }, slot).catch(() => {});
  // Answers anything a failed check left open (a target choice, a card picker, a question), so the effects queue
  // behind it can finish and the next check starts from a table that is waiting on nobody.
  const unstick = async () => {
    for (let i = 0; i < 15; i++) {
      const st = await page.evaluate(() => ({ mode: !!Arena._state().mode2, picker: !!document.querySelector('#fx-picker.open'), dlg: !!document.querySelector('#dialog-modal.open'), scry: !!document.querySelector('#scry-overlay.open') })).catch(() => null);
      if (!st) return;
      if (st.picker) {
        const cancel = page.locator('#fx-picker.open .fx-picker-foot .arena-btn-ghost');
        if (await cancel.count()) await cancel.first().click().catch(() => {});
        else {
          const ok = page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').first();
          const picks = page.locator('#fx-picker.open .fx-pick');
          for (let k = 0, n = await picks.count(); k < n && await ok.isDisabled().catch(() => false); k++) await picks.nth(k).click().catch(() => {});
          await ok.click().catch(() => {});
        }
      } else if (st.scry) { await page.locator('#scry-overlay.open .arena-btn-primary').first().click().catch(() => {}); }
      else if (st.dlg || st.mode) await page.keyboard.press('Escape').catch(() => {});
      else break;
      await wait(page, 200);
    }
    for (let i = 0; i < 20; i++) { const busy = await page.evaluate(() => { const d = Arena._debug ? Arena._debug() : {}; return !!(d.flushing || d.queue); }).catch(() => false); if (!busy) return; await wait(page, 250); }
  };
  // a plain check may continue the one before it (Bolt's target prompt is still open), so it clears leftovers only after a failure
  let prevFailed = false;
  const step0 = r.step; r.step = (pg, name, fn) => /^Round \d/.test(name) ? step0.call(r, pg, name, async () => { await unstick(); await snapTable('outer'); await restoreTable('base'); await wait(page, 200); await trimHand(); try { return await fn(); } catch (e) { await page.keyboard.press('Escape').catch(() => {}); throw e; } finally { await page.evaluate(() => Arena._rules && Arena._rules('assist')).catch(() => {}); await unstick(); await restoreTable('outer'); await wait(page, 200); } }) : step0.call(r, pg, name, async () => { if (prevFailed) await unstick(); prevFailed = true; await trimHand(); const out = await fn(); prevFailed = false; return out; });
  // every Round check starts from the table as it stood right after the game started
  await snapTable('base');
  const handCard = (uid) => page.locator(`#arena-hand .hand-card[data-uid="${uid}"]`);
  const choosing = () => page.locator('body.fx-choosing').count();

  await r.step(page, 'Lightning Bolt asks for a target before it goes anywhere', async () => {
    await toBattlefield('Monastery Swiftspear');
    const bolt = await toHand('Lightning Bolt'); await wait(page, 300);
    await handCard(bolt).click(); await wait(page, 400);
    assert(await choosing(), 'no target prompt');
    assert(await page.locator('.seat-opp .plate.fx-legal').count(), 'opponent not offered as a target');
    assert((await where(bolt)) === 'me:hand', `Bolt left the hand before a target was chosen (${await where(bolt)})`);
  });
  await r.step(page, 'Bolt goes on the stack with a prowess trigger above it', async () => {
    const before = await life('p2');
    await page.locator('.seat-opp .plate .plate-name').first().click(); await wait(page, 300);
    const st = await page.evaluate(() => Arena._state().stack.map(x => ({ n: x.card.name, ab: !!x.card.isAbility })));
    assert(st.some(x => x.n === 'Lightning Bolt'), 'Bolt not on the stack ' + JSON.stringify(st));
    assert(st.some(x => x.ab && /Swiftspear|Prowess/i.test(x.n)), 'no prowess trigger on the stack ' + JSON.stringify(st));
    await settle(); await wait(page, 400);
    assert((await life('p2')) === before - 3, `opponent life ${before} -> ${await life('p2')}, wanted -3`);
    const sw = await page.evaluate(() => { const c = Arena._state().players.me.zones.battlefield.find(c => c.name === 'Monastery Swiftspear'); return c && c.ptMod; });
    assert(sw && sw.p === 1 && sw.t === 1, 'Swiftspear did not get +1/+1: ' + JSON.stringify(sw));
    const gy = await page.evaluate(() => Arena._state().players.me.zones.graveyard.map(c => c.name));
    assert(gy.includes('Lightning Bolt'), 'Bolt not in the graveyard after resolving');
  });
  await r.step(page, 'Bolt on a creature destroys it', async () => {
    const bear = await oppBear(); await wait(page, 300);
    const bolt = await toHand('Lightning Bolt'); await wait(page, 300);
    await handCard(bolt).click(); await wait(page, 400);
    await page.locator(`.seat-opp .card[data-uid="${bear}"]`).click(); await wait(page, 300);
    await settle(); await wait(page, 600);
    assert((await where(bear)) === 'p2:graveyard', `bear is in ${await where(bear)}`);
  });
  await r.step(page, 'Escape cancels a cast and the card stays in hand', async () => {
    const bolt = await toHand('Lightning Bolt'); await wait(page, 300);
    await handCard(bolt).click(); await wait(page, 400);
    assert(await choosing(), 'no target prompt');
    await page.keyboard.press('Escape'); await wait(page, 400);
    assert(!(await choosing()), 'still choosing after Escape');
    assert((await where(bolt)) === 'me:hand', `Bolt is in ${await where(bolt)}`);
    await page.evaluate(() => Arena._state().players.me.zones.hand.splice(0)); // tidy up
  });
  await r.step(page, 'Lava Spike can only target a player', async () => {
    const bear = await oppBear(); await wait(page, 300);
    const spike = await toHand('Lava Spike'); await wait(page, 300);
    if (await page.evaluate(() => !/main/.test(Arena._state().phase))) for (let i = 0; i < 4; i++) { if (await page.evaluate(() => /main/.test(Arena._state().phase))) break; await page.click('#btn-pass-phase'); await wait(page, 300); }
    await handCard(spike).click(); await wait(page, 400);
    assert(await choosing(), 'no target prompt');
    assert(!(await page.locator(`.seat-opp .card[data-uid="${bear}"].fx-legal`).count()), 'a creature was offered to Lava Spike');
    await page.locator(`.seat-opp .card[data-uid="${bear}"]`).click(); await wait(page, 300);
    assert(await choosing(), 'clicking an illegal target ended the choice');
    const before = await life('p2');
    await page.locator('.seat-opp .plate .plate-name').first().click(); await wait(page, 300);
    await settle(); await wait(page, 400);
    assert((await life('p2')) === before - 3, `Lava Spike: life ${before} -> ${await life('p2')}`);
  });
  await r.step(page, 'Boros Charm asks for a mode, then deals 4', async () => {
    const charm = await toHand('Boros Charm'); await wait(page, 300);
    await handCard(charm).click(); await wait(page, 400);
    assert(await page.locator('#dialog-modal.open').count(), 'no mode choice');
    await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); await wait(page, 400);
    const before = await life('p2');
    if (await choosing()) { await page.locator('.seat-opp .plate .plate-name').first().click(); await wait(page, 300); }
    await settle(); await wait(page, 400);
    assert((await life('p2')) === before - 4, `Boros Charm: life ${before} -> ${await life('p2')}`);
  });
  // Puts a made-up copy of a card into my hand, built from a library card with new text.
  const inject = (name, typeLine, oracle) => page.evaluate(([n, t, o]) => {
    const s = Arena._state(); const me = s.players.me; const src = me.zones.library[0];
    // an earlier step that ended the game would leave the game-over screen over the table
    if (s.gameOver) { s.gameOver = false; s.keepPlaying = false; Object.values(s.players).forEach(p => { p.eliminated = false; if (p.life <= 0) p.life = 20; }); const o = document.getElementById('sandbox-game-over'); if (o) o.classList.remove('open'); }
    const c = JSON.parse(JSON.stringify(src)); c.uid = 'inj' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t;
    c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.manaCost = ''; c.cmc = 0; c.colors = ''; for (const k of ['eotKws','eotFlags','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords']) delete c[k];
    me.zones.hand.push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid;
  }, [name, typeLine, oracle]);
  // Many rules steps share one game: keep it going between steps, so a life total worn down by earlier
  // steps (or a test win) does not end the game and leave the game-over screen over the table.
  const keepAlive = () => page.evaluate(() => { const s = Arena._state(); if (!(s.gameOver || Object.values(s.players).some(p => p.eliminated || p.life <= 10))) return; s.gameOver = false; s.keepPlaying = false; Object.values(s.players).forEach(p => { p.eliminated = false; if (p.life <= 10) p.life = 20; }); const o = document.getElementById('sandbox-game-over'); if (o) o.classList.remove('open'); Arena.openTool('dice'); Arena.closeTool(); });
  const toMain = async () => { await keepAlive(); for (let i = 0; i < 8; i++) { if (await page.evaluate(() => /main/.test(Arena._state().phase) && Arena._state().activeSeat === 'me')) return; await page.click('#btn-pass-phase'); await wait(page, 300); } };
  await r.step(page, 'Beast Within destroys a creature and its controller gets a 3/3 Beast', async () => {
    const bear = await oppBear(); await wait(page, 300);
    const bw = await inject('Beast Within', 'Instant', 'Destroy target permanent. Its controller creates a 3/3 green Beast creature token.'); await wait(page, 300);
    await handCard(bw).click(); await wait(page, 400);
    assert(await choosing(), 'no target prompt');
    await page.locator(`.seat-opp .card[data-uid="${bear}"]`).click(); await wait(page, 300);
    await settle(); await wait(page, 600);
    assert((await where(bear)) === 'p2:graveyard', `bear is in ${await where(bear)}`);
    const beasts = await page.evaluate(() => Arena._state().players.p2.zones.battlefield.filter(c => /Beast/.test(c.name)).map(c => [c.power, c.toughness]));
    assert(beasts.length === 1 && String(beasts[0][0]) === '3' && String(beasts[0][1]) === '3', 'opponent Beast tokens: ' + JSON.stringify(beasts));
    const mine = await page.evaluate(() => Arena._state().players.me.zones.battlefield.filter(c => /Beast/.test(c.name)).length);
    assert(!mine, 'I got a Beast token instead of the opponent');
  });
  await r.step(page, 'Sign in Blood on myself draws two and loses 2 life', async () => {
    await toMain();
    const sib = await inject('Sign in Blood', 'Sorcery', 'Target player draws two cards and loses 2 life.'); await wait(page, 300);
    const hand0 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    const life0 = await life('me');
    await handCard(sib).click(); await wait(page, 400);
    assert(await choosing(), 'no target prompt');
    await page.locator('.plate[data-seat="me"] .plate-name').first().click(); await wait(page, 300);
    await settle(); await wait(page, 500);
    const hand1 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    assert(hand1 === hand0 - 1 + 2, `hand ${hand0} -> ${hand1}, wanted +1 net`);
    assert((await life('me')) === life0 - 2, `life ${life0} -> ${await life('me')}`);
  });
  await r.step(page, 'Impulse shows the top four, one goes to hand and three to the bottom', async () => {
    const imp = await inject('Impulse', 'Instant', 'Look at the top four cards of your library. Put one of them into your hand and the rest on the bottom of your library in any order.'); await wait(page, 300);
    const top4 = await page.evaluate(() => Arena._state().players.me.zones.library.slice(0, 4).map(c => c.uid));
    const hand0 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    await handCard(imp).click(); await wait(page, 400);
    for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 300);
    assert(await page.locator('#fx-picker.open').count(), 'no look-at-the-top picker');
    assert((await page.locator('#fx-picker.open .fx-pick').count()) === 4, 'picker does not show four cards');
    const pickUid = await page.locator('#fx-picker.open .fx-pick').first().getAttribute('data-uid');
    await page.locator('#fx-picker.open .fx-pick').first().click(); await wait(page, 200);
    await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400);
    for (let i = 0; i < 6 && await page.locator('#fx-picker.open').count(); i++) {
      const picks = page.locator('#fx-picker.open .fx-pick:not(.on)');
      for (let k = await picks.count(); k > 0; k--) { await picks.first().click(); await wait(page, 120); }
      await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400);
    }
    await settle(); await wait(page, 500);
    assert(top4.includes(pickUid), 'picked card was not from the top four');
    assert((await where(pickUid)) === 'me:hand', `picked card is in ${await where(pickUid)}`);
    const st = await page.evaluate((t) => { const lib = Arena._state().players.me.zones.library; return { bottom: lib.slice(-3).map(c => c.uid), top: lib.slice(0, 4).map(c => c.uid) }; }, top4);
    const rest = top4.filter(u => u !== pickUid);
    assert(rest.every(u => st.bottom.includes(u)), 'the other three are not on the bottom');
    assert((await page.evaluate(() => Arena._state().players.me.zones.hand.length)) === hand0, 'hand size changed wrongly');
  });
  const dialogPick = async (value) => {
    for (let i = 0; i < 15 && !(await page.locator('#dialog-modal.open').count()); i++) await wait(page, 200);
    assert(await page.locator('#dialog-modal.open').count(), 'no cast-choice dialog');
    await page.locator('#dialog-modal.open #dialog-body select').first().selectOption(value); await wait(page, 150);
    await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); await wait(page, 400);
  };
  await r.step(page, 'Burst Lightning with kicker asks for a target and deals 4', async () => {
    await toMain();
    const bl = await inject('Burst Lightning', 'Instant', 'Kicker {4} (You may pay an additional {4} as you cast this spell.)\nBurst Lightning deals 2 damage to any target. If this spell was kicked, it deals 4 damage instead.'); await wait(page, 300);
    const before = await life('p2');
    await handCard(bl).click(); await wait(page, 400);
    await dialogPick('1');
    assert(await choosing(), 'no target prompt after choosing kicker');
    await page.locator('.seat-opp .plate .plate-name').first().click(); await wait(page, 300);
    await settle(); await wait(page, 500);
    assert((await life('p2')) === before - 4, `kicked Burst Lightning: life ${before} -> ${await life('p2')}`);
  });
  await r.step(page, 'Cyclonic Rift with overload returns every opposing nonland permanent', async () => {
    const a = await oppBear(), b = await oppBear(); await wait(page, 300);
    const cr = await inject('Cyclonic Rift', 'Instant', 'Return target nonland permanent you don\'t control to its owner\'s hand.\nOverload {6}{U} (You may cast this spell for its overload cost. If you do, change "target" in its text to "each.")'); await wait(page, 300);
    await handCard(cr).click(); await wait(page, 400);
    await dialogPick('1');
    assert(!(await choosing()), 'overload still asked for a target');
    await settle(); await wait(page, 600);
    assert((await where(a)) === 'p2:hand' && (await where(b)) === 'p2:hand', `bears are in ${await where(a)} and ${await where(b)}`);
  });
  await r.step(page, 'Thoughtseize shows the opponent\'s hand and they discard the chosen card', async () => {
    const victim = await page.evaluate(() => {
      const s = Arena._state(); const src = s.players.me.zones.library[0];
      const c = JSON.parse(JSON.stringify(src)); c.uid = 'tsvictim' + Math.floor(Math.random() * 1e6); c.name = 'Divination'; c.typeLine = 'Sorcery'; c.oracle = 'Draw two cards.'; c.faces = null; c.owner = 'p2';
      s.players.p2.zones.hand.push(c); return c.uid;
    });
    const ts = await inject('Thoughtseize', 'Sorcery', 'Target player reveals their hand. You choose a nonland card from it. That player discards that card. You lose 2 life.'); await wait(page, 300);
    const life0 = await life('me');
    await handCard(ts).click(); await wait(page, 400);
    assert(await choosing(), 'no target prompt');
    await page.locator('.seat-opp .plate .plate-name').first().click(); await wait(page, 300);
    for (let i = 0; i < 30 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 300);
    assert(await page.locator('#fx-picker.open').count(), 'no hand picker');
    const pick = page.locator(`#fx-picker.open .fx-pick[data-uid="${victim}"]`);
    assert(await pick.count(), 'the opponent\'s sorcery is not offered');
    await pick.click(); await wait(page, 150);
    await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400);
    await settle(); await wait(page, 500);
    assert((await where(victim)) === 'p2:graveyard', `chosen card is in ${await where(victim)}`);
    assert((await life('me')) === life0 - 2, `life ${life0} -> ${await life('me')}`);
  });
  await r.step(page, 'Crewing a vehicle taps a creature and makes it a creature this turn', async () => {
    const ids = await page.evaluate(() => {
      const s = Arena._state(); const me = s.players.me; const src = me.zones.library.find(c => /Creature/.test(c.typeLine)) || me.zones.library[0];
      const mk = (n, t, o, p, tt) => { const c = JSON.parse(JSON.stringify(src)); c.uid = 'crew' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.power = p; c.toughness = tt; c.faces = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.row = 'front'; c.owner = 'me'; me.zones.battlefield.push(c); return c.uid; };
      const v = mk("Smuggler's Copter", 'Artifact — Vehicle', "Flying\nCrew 1 (Tap any number of creatures you control with total power 1 or more: This Vehicle becomes an artifact creature until end of turn.)", '3', '3');
      const b = mk('Grizzly Bears', 'Creature — Bear', '', '2', '2');
      Arena.openTool('dice'); Arena.closeTool(); return { v, b };
    });
    await wait(page, 300);
    await page.locator(`.seat-me .card[data-uid="${ids.v}"]`).click({ button: 'right' }); await wait(page, 250);
    const item = page.locator('#card-ctx-menu .ctx-item', { hasText: 'Crew 1' });
    assert(await item.count(), 'no Crew item on the vehicle');
    await item.first().click(); await wait(page, 400);
    for (let i = 0; i < 15 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200);
    assert(await page.locator('#fx-picker.open').count(), 'no crew picker');
    await page.locator(`#fx-picker.open .fx-pick[data-uid="${ids.b}"]`).click(); await wait(page, 150);
    await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400);
    await settle(); await wait(page, 500);
    const st = await page.evaluate(({ v, b }) => { const bf = Arena._state().players.me.zones.battlefield; const vc = bf.find(c => c.uid === v), bc = bf.find(c => c.uid === b); return { crewed: !!(vc && vc.eotFlags && vc.eotFlags.creature), tapped: !!(bc && bc.tapped) }; }, ids);
    assert(st.tapped, 'the crew creature is not tapped');
    assert(st.crewed, 'the vehicle did not become a creature');
  });
  // a vanilla creature of mine, straight onto the battlefield
  const myCreature = (name, typeLine, oracle, p, t) => page.evaluate(([n, tl, o, pw, tg]) => {
    const s = Arena._state(); const me = s.players.me; const src = me.zones.library.find(c => /Creature/.test(c.typeLine)) || me.zones.library[0];
    const c = JSON.parse(JSON.stringify(src)); c.uid = 'mine' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = tl; c.oracle = o; c.oracleText = o; c.oracle_text = o;
    c.power = pw; c.toughness = tg; c.faces = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.row = 'front'; c.owner = 'me'; for (const k of ['eotKws','eotFlags','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords']) delete c[k];
    me.zones.battlefield.push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid;
  }, [name, typeLine, oracle, p, t]);
  const confirmYes = async () => {
    for (let i = 0; i < 20 && !(await page.locator('#dialog-modal.open').count()); i++) await wait(page, 200);
    assert(await page.locator('#dialog-modal.open').count(), 'no yes/no question');
    await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); await wait(page, 400);
  };
  await r.step(page, 'Act of Treason takes an opposing creature, untapped and with haste', async () => {
    await toMain();
    const bear = await oppBear();
    await page.evaluate(u => { const c = Arena._state().players.p2.zones.battlefield.find(x => x.uid === u); c.tapped = true; }, bear); await wait(page, 300);
    const at = await inject('Act of Treason', 'Sorcery', 'Gain control of target creature until end of turn. Untap that creature. It gains haste until end of turn.'); await wait(page, 300);
    await handCard(at).click(); await wait(page, 400);
    assert(await choosing(), 'no target prompt');
    await page.locator(`.seat-opp .card[data-uid="${bear}"]`).click(); await wait(page, 300);
    await settle(); await wait(page, 500);
    assert((await where(bear)) === 'me:battlefield', `the bear is in ${await where(bear)}`);
    const st = await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); return { tapped: c.tapped, kws: c.eotKws || [], from: c.borrowed && c.borrowed.from }; }, bear);
    assert(!st.tapped, 'the stolen creature is still tapped');
    assert(st.kws.includes('haste'), 'the stolen creature has no haste: ' + JSON.stringify(st.kws));
    assert(st.from === 'p2', 'the stolen creature does not remember its controller');
  });
  await r.step(page, 'Ephemerate blinks a creature, clears its counters, and waits in exile to rebound', async () => {
    const b = await myCreature('Grizzly Bears', 'Creature — Bear', '', '2', '2');
    await page.evaluate(u => { Arena._state().players.me.zones.battlefield.find(x => x.uid === u).counters = { '+1/+1': 2 }; }, b); await wait(page, 200);
    const ep = await inject('Ephemerate', 'Instant', "Exile target creature you control, then return it to the battlefield under its owner's control.\nRebound (If you cast this spell from your hand, exile it as it resolves. At the beginning of your next upkeep, you may cast this card from exile without paying its mana cost.)"); await wait(page, 300);
    await handCard(ep).click(); await wait(page, 400);
    assert(await choosing(), 'no target prompt');
    await page.locator(`.seat-me .card[data-uid="${b}"]`).click(); await wait(page, 300);
    await settle(); await wait(page, 500);
    assert((await where(b)) === 'me:battlefield', `the bear is in ${await where(b)}`);
    const cn = await page.evaluate(u => Arena._state().players.me.zones.battlefield.find(x => x.uid === u).counters, b);
    assert(!cn['+1/+1'], 'the counters stayed on: ' + JSON.stringify(cn));
    assert((await where(ep)) === 'me:exile', `Ephemerate went to ${await where(ep)}, not exile`);
    const reb = await page.evaluate(() => (Arena._state().fxDelayed || []).some(d => d.ops.some(o => o.op === 'rebound')));
    assert(reb, 'no rebound waiting for the next upkeep');
  });
  await r.step(page, 'Kiki-Jiki makes a hasty token copy of a creature', async () => {
    const kiki = await myCreature('Kiki-Jiki, Mirror Breaker', 'Legendary Creature — Goblin Shaman', "Haste\n{T}: Create a token that's a copy of target nonlegendary creature you control, except it has haste. Sacrifice it at the beginning of the next end step.", '2', '2');
    const b = await myCreature('Grizzly Bears', 'Creature — Bear', '', '2', '2'); await wait(page, 300);
    const n0 = await page.evaluate(() => Arena._state().players.me.zones.battlefield.filter(c => c.isToken && c.name === 'Grizzly Bears').length);
    await page.locator(`.seat-me .card[data-uid="${kiki}"]`).click({ button: 'right' }); await wait(page, 250);
    const item = page.locator('#card-ctx-menu .ctx-item', { hasText: 'Create a token' });
    assert(await item.count(), 'no Kiki-Jiki ability in the menu');
    await item.first().click(); await wait(page, 400);
    assert(await choosing(), 'no target prompt');
    await page.locator(`.seat-me .card[data-uid="${b}"]`).click(); await wait(page, 300);
    await settle(); await wait(page, 500);
    // "except it has haste" is part of the copy's own text for as long as it exists (CR 707.9b), not an until-end-of-turn bonus
    const toks = await page.evaluate(() => Arena._state().players.me.zones.battlefield.filter(c => c.isToken && c.name === 'Grizzly Bears').map(c => ({ uid: c.uid, haste: !!(Arena._types(c.uid) || {}).haste, p: c.power })));
    assert(toks.length === n0 + 1, 'no token copy: ' + JSON.stringify(toks));
    assert(toks[toks.length - 1].haste, 'the copy has no haste');
    const sac = await page.evaluate(() => (Arena._state().fxDelayed || []).some(d => d.ops.some(o => o.op === 'sacRef')));
    assert(sac, 'no end-step sacrifice waiting');
  });
  await r.step(page, 'Bloodbraid Elf cascades into a cheaper spell and casts it free', async () => {
    const hit = await page.evaluate(() => {
      const me = Arena._state().players.me; const src = me.zones.library.find(c => /Creature/.test(c.typeLine)) || me.zones.library[0];
      const mk = (n, t, cmc) => { const c = JSON.parse(JSON.stringify(src)); c.uid = 'casc' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = ''; c.oracleText = ''; c.oracle_text = ''; c.cmc = cmc; c.faces = null; c.power = '2'; c.toughness = '2'; c.counters = {}; c.ptMod = {}; c.owner = 'me'; return c; };
      const land = mk('Mountain', 'Basic Land — Mountain', 0), big = mk('Craw Wurm', 'Creature — Wurm', 6), bear = mk('Grizzly Bears', 'Creature — Bear', 2);
      me.zones.library.unshift(land, big, bear); return { land: land.uid, big: big.uid, bear: bear.uid };
    });
    const be = await inject('Bloodbraid Elf', 'Creature — Elf Berserker', 'Haste\nCascade (When you cast this spell, exile cards from the top of your library until you exile a nonland card that costs less. You may cast it without paying its mana cost. Put the exiled cards on the bottom of your library in a random order.)');
    await page.evaluate(u => { Arena._state().players.me.zones.hand.find(c => c.uid === u).cmc = 4; }, be); await wait(page, 300);
    await handCard(be).click(); await wait(page, 500);
    for (let i = 0; i < 20 && !(await page.locator('#dialog-modal.open').count()); i++) {
      if (await page.evaluate(() => Arena._state().stack.length)) await page.evaluate(() => Arena.resolveTop && Arena.resolveTop());
      await wait(page, 300);
    }
    await confirmYes();
    await settle(); await wait(page, 600);
    assert((await where(hit.bear)) === 'me:battlefield', `the cascaded bear is in ${await where(hit.bear)}`);
    assert((await where(be)) === 'me:battlefield', `Bloodbraid Elf is in ${await where(be)}`);
    const bottom = await page.evaluate(() => Arena._state().players.me.zones.library.slice(-2).map(c => c.uid));
    assert(bottom.includes(hit.land) && bottom.includes(hit.big), 'the other exiled cards are not on the bottom');
  });
  await r.step(page, 'Fog stops combat damage this turn', async () => {
    const fog = await inject('Fog', 'Instant', 'Prevent all combat damage that would be dealt this turn.'); await wait(page, 300);
    await handCard(fog).click(); await wait(page, 400);
    await settle(); await wait(page, 400);
    assert(await page.evaluate(() => Arena._state().fogTurn === Arena._state().turn), 'Fog did not take effect this turn');
  });
  const drop = (u) => page.evaluate(x => { const me = Arena._state().players.me; const i = me.zones.battlefield.findIndex(c => c.uid === x); if (i >= 0) me.zones.graveyard.push(...me.zones.battlefield.splice(i, 1)); }, u);
  await r.step(page, 'Doubling Season doubles tokens and counters', async () => {
    const ds = await myCreature('Doubling Season', 'Enchantment', 'If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead.\nIf an effect would put one or more counters on a permanent you control, it puts twice that many of those counters on that permanent instead.', null, null);
    const soldiers = () => page.evaluate(() => Arena._state().players.me.zones.battlefield.filter(c => c.isToken && /Soldier/.test(c.name)).length);
    const n0 = await soldiers();
    const ra = await inject('Raise the Alarm', 'Instant', 'Create two 1/1 white Soldier creature tokens.'); await wait(page, 300);
    await handCard(ra).click(); await wait(page, 400);
    await settle(); await wait(page, 500);
    assert((await soldiers()) === n0 + 4, `expected 4 new Soldiers, got ${(await soldiers()) - n0}`);
    const b = await myCreature('Grizzly Bears', 'Creature — Bear', '', '2', '2'); await wait(page, 200);
    const bg = await inject('Battlegrowth', 'Instant', 'Put a +1/+1 counter on target creature.'); await wait(page, 300);
    await handCard(bg).click(); await wait(page, 400);
    assert(await choosing(), 'no target prompt');
    await page.locator(`.seat-me .card[data-uid="${b}"]`).click(); await wait(page, 300);
    await settle(); await wait(page, 500);
    const cn = await page.evaluate(u => Arena._state().players.me.zones.battlefield.find(x => x.uid === u).counters['+1/+1'], b);
    assert(cn === 2, `expected 2 counters, got ${cn}`);
    await drop(ds);
  });
  await r.step(page, 'a creature entering under a "put a +1/+1 counter on it" trigger gets the counter', async () => {
    const hg = await myCreature('Henge Test', 'Artifact', 'Whenever a nontoken creature you control enters, put a +1/+1 counter on it.', null, null); await wait(page, 200);
    const bear = await inject('Grizzly Bears', 'Creature — Bear', '');
    await page.evaluate(u => { const c = Arena._state().players.me.zones.hand.find(x => x.uid === u); c.power = '2'; c.toughness = '2'; }, bear); await wait(page, 300);
    await handCard(bear).click(); await wait(page, 500);
    await settle(); await wait(page, 600);
    assert((await where(bear)) === 'me:battlefield', `the bear is in ${await where(bear)}`);
    const cn = await page.evaluate(u => Arena._state().players.me.zones.battlefield.find(x => x.uid === u).counters['+1/+1'], bear);
    assert(cn === 1, `expected 1 counter on the entering bear, got ${cn}`);
    await drop(hg);
  });
  await r.step(page, 'Explore gives an extra land drop and draws', async () => {
    const before = await page.evaluate(() => Arena._state().players.me.landsThisTurn || 0);
    const ex = await inject('Explore', 'Sorcery', 'You may play an additional land this turn.\nDraw a card.'); await wait(page, 300);
    const h0 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    await handCard(ex).click(); await wait(page, 400);
    await settle(); await wait(page, 500);
    const after = await page.evaluate(() => ({ l: Arena._state().players.me.landsThisTurn, h: Arena._state().players.me.zones.hand.length }));
    assert(after.l === before - 1, `lands this turn went from ${before} to ${after.l}`);
    assert(after.h === h0, `hand went from ${h0} to ${after.h} (Explore leaves, one card comes in)`);
  });
  await r.step(page, 'Mutavault becomes a 2/2 creature until end of turn', async () => {
    const mv = await myCreature('Mutavault', 'Land', "{T}: Add {C}.\n{1}: Mutavault becomes a 2/2 creature with all creature types until end of turn. It's still a land.", null, null); await wait(page, 300);
    await page.locator(`.seat-me .card[data-uid="${mv}"]`).click({ button: 'right' }); await wait(page, 250);
    const item = page.locator('#card-ctx-menu .ctx-item', { hasText: 'becomes a 2/2' });
    assert(await item.count(), 'no Mutavault ability in the menu');
    await item.first().click(); await wait(page, 400);
    await settle(); await wait(page, 500);
    const st = await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); return c && c.eotFlags; }, mv);
    assert(st && st.creature && st.pt && st.pt[0] === 2 && st.pt[1] === 2, 'Mutavault did not become a 2/2: ' + JSON.stringify(st));
    await drop(mv);
  });
  await r.step(page, 'Growth Spiral draws a card and puts a land from hand onto the battlefield', async () => {
    await toMain();
    const forest = await inject('Forest', 'Basic Land — Forest', '({T}: Add {G}.)'); await wait(page, 200);
    const gs = await inject('Growth Spiral', 'Instant', 'Draw a card. You may put a land card from your hand onto the battlefield.'); await wait(page, 300);
    const h0 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    await handCard(gs).click(); await wait(page, 400);
    await confirmYes();
    for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 300);
    assert(await page.locator('#fx-picker.open').count(), 'no land picker');
    await page.locator(`#fx-picker.open .fx-pick[data-uid="${forest}"]`).click(); await wait(page, 200);
    await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400);
    await settle(); await wait(page, 400);
    const got = await page.evaluate(u => { const me = Arena._state().players.me; return { bf: me.zones.battlefield.some(x => x.uid === u), h: me.zones.hand.length }; }, forest);
    assert(got.bf, 'the Forest is not on the battlefield');
    assert(got.h === h0 - 1, `hand went from ${h0} to ${got.h} (Growth Spiral and the Forest leave, one card comes in)`);
  });
  const pickFirst = async (uid) => {
    for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 300);
    assert(await page.locator('#fx-picker.open').count(), 'no card picker');
    const sel = uid ? `#fx-picker.open .fx-pick[data-uid="${uid}"]` : '#fx-picker.open .fx-pick';
    const got = await page.locator(sel).first().getAttribute('data-uid');
    await page.locator(sel).first().click(); await wait(page, 200);
    await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400);
    return got;
  };
  await r.step(page, 'Entomb puts the card you choose from your library into your graveyard', async () => {
    await toMain();
    const en = await inject('Entomb', 'Instant', 'Search your library for a card, put that card into your graveyard, then shuffle.'); await wait(page, 300);
    await handCard(en).click(); await wait(page, 400);
    const took = await pickFirst();
    await settle(); await wait(page, 400);
    assert((await where(took)) === 'me:graveyard', `the chosen card is in ${await where(took)}`);
  });
  await r.step(page, 'Everflowing Chalice kicked twice enters with two charge counters', async () => {
    await toMain();
    const ch = await inject('Everflowing Chalice', 'Artifact', 'Multikicker {2}\nEverflowing Chalice enters with a charge counter on it for each time it was kicked.\n{T}: Add {C} for each charge counter on Everflowing Chalice.'); await wait(page, 300);
    await handCard(ch).click(); await wait(page, 400);
    for (let i = 0; i < 15 && !(await page.locator('#dialog-modal.open').count()); i++) await wait(page, 200);
    assert(await page.locator('#dialog-modal.open').count(), 'no multikicker question');
    await page.fill('#dialog-modal.open #dialog-body input', '2');
    await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); await wait(page, 400);
    await settle(); await wait(page, 400);
    const got = await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); return c ? (c.counters.charge || 0) : -1; }, ch);
    assert(got === 2, `Everflowing Chalice has ${got} charge counters, wanted 2`);
  });
  await r.step(page, "Psychosis Crawler's power and toughness follow your hand size", async () => {
    await toMain();
    const pc = await inject('Psychosis Crawler', 'Artifact Creature — Phyrexian Horror', "Psychosis Crawler's power and toughness are each equal to the number of cards in your hand.\nWhenever you draw a card, each opponent loses 1 life."); await wait(page, 300);
    await handCard(pc).click(); await wait(page, 500);
    await settle(); await wait(page, 400);
    const got = await page.evaluate(u => { const s = Arena._state(); const c = s.players.me.zones.battlefield.find(x => x.uid === u); const pt = c && Arena._pt(c); return { p: pt ? pt.power : null, t: pt ? pt.toughness : null, hand: s.players.me.zones.hand.length }; }, pc);
    assert(got.p === got.hand && got.t === got.hand, `Psychosis Crawler is ${got.p}/${got.t} with ${got.hand} cards in hand`);
  });
  await r.step(page, 'Silence stops the opponent casting spells this turn', async () => {
    await toMain();
    const si = await inject('Silence', 'Instant', "Your opponents can't cast spells this turn."); await wait(page, 300);
    await handCard(si).click(); await wait(page, 400);
    await settle(); await wait(page, 400);
    const got = await page.evaluate(() => ({ opp: !!Arena._fxCastLock('p2'), me: !!Arena._fxCastLock('me') }));
    assert(got.opp && !got.me, `lock for the opponent ${got.opp}, for you ${got.me}`);
    assert((await where(si)) === 'me:graveyard', 'Silence did not go to the graveyard');
    await page.evaluate(() => { Arena._state().fxSilence = null; });   // later steps let the opponent respond
  });
  await r.step(page, 'Clone enters as a copy of the creature you choose', async () => {
    await toMain();
    const target = await page.evaluate(() => { const c = Arena._state().players.me.zones.battlefield.find(x => /Creature/.test(x.typeLine)); return c ? c.uid : null; });
    assert(target, 'no creature of yours to copy');
    const want = await page.evaluate(u => Arena._state().players.me.zones.battlefield.find(x => x.uid === u).name, target);
    const cl = await inject('Clone', 'Creature — Shapeshifter', 'You may have Clone enter as a copy of any creature on the battlefield.'); await wait(page, 300);
    await handCard(cl).click(); await wait(page, 600);
    await pickFirst(target);
    await settle(); await wait(page, 400);
    const got = await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); return c && c.name; }, cl);
    assert(got === want, `Clone is "${got}", wanted a copy of "${want}"`);
  });
  await r.step(page, "Chaos Warp shuffles the opponent's creature away and reveals their top card", async () => {
    await toMain();
    const bear = await oppBear(); await wait(page, 300);
    const count = () => page.evaluate(() => { const z = Arena._state().players.p2.zones; return z.library.length + z.battlefield.length; });
    const before = await count();
    const cw = await inject('Chaos Warp', 'Instant', "The owner of target permanent shuffles it into their library, then reveals the top card of their library. If it's a permanent card, they put it onto the battlefield."); await wait(page, 300);
    await handCard(cw).click(); await wait(page, 400);
    assert(await choosing(), 'no target prompt');
    await page.locator(`.seat-opp .card[data-uid="${bear}"]`).click(); await wait(page, 300);
    await settle(); await wait(page, 500);
    const at = await where(bear);
    assert(at === 'p2:library' || at === 'p2:battlefield', `the Bears ended up in ${at}`);
    assert((await count()) === before, 'cards went missing between the library and the battlefield');
    assert((await where(cw)) === 'me:graveyard', 'Chaos Warp did not go to the graveyard');
  });
  await r.step(page, "Teferi's Protection phases out your permanents and protects you", async () => {
    await toMain();
    const bf0 = await page.evaluate(() => Arena._state().players.me.zones.battlefield.length);
    const tp = await inject("Teferi's Protection", 'Instant', "Until your next turn, your life total can't change and you gain protection from everything. All permanents you control phase out. (While they're phased out, they're treated as though they don't exist. They phase in before you untap during your untap step.)\nExile Teferi's Protection."); await wait(page, 300);
    await handCard(tp).click(); await wait(page, 400);
    await settle(); await wait(page, 500);
    const got = await page.evaluate(() => { const me = Arena._state().players.me; return { bf: me.zones.battlefield.length, out: (me.phasedOut || []).length, prot: !!me.prot }; });
    assert(got.bf === 0 && got.out === bf0, `battlefield ${got.bf}, phased out ${got.out}, wanted 0 and ${bf0}`);
    assert(got.prot, 'you did not get protection');
    assert((await where(tp)) === 'me:exile', "Teferi's Protection was not exiled");
  });
  const dropMine = (name) => page.evaluate(n => { const bf = Arena._state().players.me.zones.battlefield; const i = bf.findIndex(c => c.name === n); if (i >= 0) bf.splice(i, 1); Arena.openTool('dice'); Arena.closeTool(); }, name);
  await r.step(page, 'Rest in Peace exiles a destroyed creature instead of putting it in the graveyard', async () => {
    await toMain();
    const rip = await inject('Rest in Peace', 'Enchantment', 'When Rest in Peace enters, exile all graveyards.\nIf a card or token would be put into a graveyard from anywhere, exile it instead.'); await wait(page, 300);
    await handCard(rip).click(); await wait(page, 400);
    await settle(); await wait(page, 400);
    assert((await where(rip)) === 'me:battlefield', `Rest in Peace is in ${await where(rip)}`);
    const bear = await oppBear(); await wait(page, 300);
    const mu = await inject('Murder', 'Instant', 'Destroy target creature.'); await wait(page, 300);
    await handCard(mu).click(); await wait(page, 400);
    assert(await choosing(), 'no target prompt');
    await page.locator(`.seat-opp .card[data-uid="${bear}"]`).click(); await wait(page, 300);
    await settle(); await wait(page, 500);
    assert((await where(bear)) === 'p2:exile', `the destroyed creature is in ${await where(bear)}`);
    assert((await where(mu)) === 'me:exile', `Murder went to ${await where(mu)} after resolving`);
    await dropMine('Rest in Peace');
  });
  await r.step(page, 'Necropotence exiles a card you discard', async () => {
    await toMain();
    const ne = await inject('Necropotence', 'Enchantment', 'Skip your draw step.\nWhenever you discard a card, exile that card from your graveyard.\nPay 1 life: Exile the top card of your library face down. Put that card into your hand at the beginning of your next end step.'); await wait(page, 300);
    await handCard(ne).click(); await wait(page, 400);
    await settle(); await wait(page, 400);
    assert((await where(ne)) === 'me:battlefield', `Necropotence is in ${await where(ne)}`);
    await inject('Filler One', 'Sorcery', ''); await inject('Filler Two', 'Sorcery', '');
    const dc = await inject('Test Discard', 'Sorcery', 'Discard a card.'); await wait(page, 300);
    await handCard(dc).click(); await wait(page, 400);
    const took = await pickFirst();
    await settle(); await wait(page, 600);
    assert((await where(took)) === 'me:exile', `the discarded card is in ${await where(took)}`);
    await dropMine('Necropotence');
  });
  await r.step(page, 'Sanguine Bond: gaining life makes the opponent lose that much', async () => {
    await toMain();
    // Teferi's Protection earlier in this game locked your life total until your next turn
    await page.evaluate(() => { const ps = Arena._state().players; for (const k of ['me', 'p2']) if (ps[k] && ps[k].prot) ps[k].prot = null; });
    const sb = await myCreature('Sanguine Bond', 'Enchantment', 'Whenever you gain life, target opponent loses that much life.', null, null); await wait(page, 300);
    const life0 = await page.evaluate(() => Arena._state().players.p2.life);
    const g = await inject('Test Gain', 'Sorcery', 'You gain 3 life.'); await wait(page, 300);
    await handCard(g).click(); await wait(page, 500);
    for (let i = 0; i < 12; i++) {
      if (await choosing()) { await page.locator('.seat-opp .plate .plate-name').first().click(); await wait(page, 300); }
      if (!(await page.evaluate(() => { const d = Arena._debug(); return Arena._state().stack.length || d.queue || d.flushing; })) && !(await choosing())) break;
      await wait(page, 400);
    }
    await settle(); await wait(page, 400);
    const life1 = await page.evaluate(() => Arena._state().players.p2.life);
    const why = life1 === life0 - 3 ? '' : await page.evaluate(() => { const s = Arena._state(); return JSON.stringify({ dbg: Arena._debug(), meLife: s.players.me.life, meProt: s.players.me.prot, p2Prot: s.players.p2.prot, stack: s.stack.length, phase: s.phase, log: [...document.querySelectorAll('#advisor-rules-feed .rules-message')].slice(-8).map(x => x.textContent.slice(0, 120)) }); });
    assert(life1 === life0 - 3, `the opponent went from ${life0} to ${life1}, wanted ${life0 - 3} ${why}`);
    await dropMine('Sanguine Bond');
  });
  const redShock = () => inject('Test Shock', 'Instant', 'Test Shock deals 2 damage to any target.').then(async u => { await page.evaluate(x => { const c = Arena._state().players.me.zones.hand.find(y => y.uid === x); c.colors = 'R'; c.manaCost = '{R}'; c.cmc = 1; }, u); await wait(page, 200); return u; });
  await r.step(page, "Protection from red: a red spell can't target that creature", async () => {
    await toMain();
    const bear = await oppBear(); await wait(page, 200);
    await page.evaluate(u => { const c = Arena._state().players.p2.zones.battlefield.find(x => x.uid === u); c.name = 'Red Ward Bear'; c.oracle = c.oracleText = c.oracle_text = 'Protection from red'; Arena.openTool('dice'); Arena.closeTool(); }, bear); await wait(page, 300);
    const pr = await page.evaluate(u => Arena._prot(u), bear);
    assert(pr.includes('R'), 'the creature does not show protection from red: ' + JSON.stringify(pr));
    const sh = await redShock();
    await handCard(sh).click(); await wait(page, 400);
    assert(await choosing(), 'no target prompt');
    assert(!(await page.locator(`.seat-opp .card[data-uid="${bear}"].fx-legal`).count()), 'the protected creature is offered as a target');
    await page.locator('.seat-opp .plate .plate-name').first().click(); await wait(page, 300);
    await settle(); await wait(page, 400);
    assert((await where(bear)) === 'p2:battlefield', 'the protected creature left the battlefield');
  });
  await r.step(page, 'Mother of Runes gives protection from the color you choose', async () => {
    await toMain();
    const mor = await myCreature('Mother of Runes', 'Creature — Human Cleric', '{T}: Target creature you control gains protection from the color of your choice until end of turn.', '1', '1'); await wait(page, 300);
    await page.locator(`.seat-me .card[data-uid="${mor}"]`).click({ button: 'right' }); await wait(page, 250);
    const item = page.locator('#card-ctx-menu .ctx-item', { hasText: 'protection' });
    assert(await item.count(), 'no Mother of Runes ability in the menu');
    await item.first().click(); await wait(page, 400);
    assert(await choosing(), 'no target prompt');
    await page.locator(`.seat-me .card[data-uid="${mor}"]`).click(); await wait(page, 300);
    for (let i = 0; i < 25 && !(await page.locator('#dialog-modal.open #dialog-body select').count()); i++) await wait(page, 300);
    assert(await page.locator('#dialog-modal.open #dialog-body select').count(), 'no color choice');
    await page.locator('#dialog-modal.open #dialog-body select').first().selectOption('red'); await wait(page, 150);
    await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); await wait(page, 400);
    await settle(); await wait(page, 400);
    const pr = await page.evaluate(u => Arena._prot(u), mor);
    assert(pr.includes('R'), 'Mother of Runes did not get protection from red: ' + JSON.stringify(pr));
    await dropMine('Mother of Runes');
  });
  await r.step(page, 'Windfall: everyone discards and draws the biggest hand size', async () => {
    const wf = await inject('Windfall', 'Sorcery', 'Each player discards their hand, then draws cards equal to the greatest number of cards a player discarded this way.'); await wait(page, 300);
    const sizes = await page.evaluate(u => { const s = Arena._state(); return { me: s.players.me.zones.hand.filter(c => c.uid !== u).length, p2: s.players.p2.zones.hand.length }; }, wf);
    await handCard(wf).click(); await wait(page, 400);
    await settle(); await wait(page, 600);
    const want = Math.max(sizes.me, sizes.p2);
    const got = await page.evaluate(() => { const s = Arena._state(); return { me: s.players.me.zones.hand.length, p2: s.players.p2.zones.hand.length }; });
    assert(got.me === want && got.p2 === want, `expected both hands at ${want}, got ${JSON.stringify(got)}`);
  });
  await r.step(page, 'Living Death swaps the creatures in graveyards with the creatures on the battlefield', async () => {
    await toMain();
    const bear = await oppBear(); await wait(page, 200);
    const setup = await page.evaluate(() => {
      const s = Arena._state(); const me = s.players.me;
      const i = me.zones.library.findIndex(c => /Creature/.test(c.typeLine)); const g = me.zones.library.splice(i, 1)[0];
      g.oracle = g.oracleText = g.oracle_text = ''; g.faces = null; me.zones.graveyard.push(g);
      const onBf = me.zones.battlefield.filter(c => /Creature/.test(c.typeLine)).map(c => c.uid);
      Arena.openTool('dice'); Arena.closeTool(); return { g: g.uid, onBf };
    });
    const ld = await inject('Living Death', 'Sorcery', 'Each player exiles all creature cards from their graveyard, then sacrifices all creatures they control, then puts all cards they exiled this way onto the battlefield.'); await wait(page, 300);
    await handCard(ld).click(); await wait(page, 500);
    for (let i = 0; i < 20; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) await dlg.click(); if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); }
    await settle(); await wait(page, 500);
    assert((await where(setup.g)) === 'me:battlefield', `the creature card from your graveyard is in ${await where(setup.g)}`);
    assert((await where(bear)) === 'p2:graveyard', `the opponent's creature is in ${await where(bear)}`);
    for (const u of setup.onBf) { const w = await where(u); assert(w !== 'me:battlefield', `a creature you had before Living Death is still on the battlefield`); }
    assert((await where(ld)) === 'me:graveyard', `Living Death is in ${await where(ld)}`);
  });
  await r.step(page, "Kindred Dominance: you name a creature type and every creature that isn't one is destroyed", async () => {
    await toMain();
    const elf = await myCreature('Test Elf', 'Creature — Elf Druid', '', '1', '1');
    const gob = await myCreature('Test Goblin', 'Creature — Goblin', '', '1', '1');
    const bear = await oppBear(); await wait(page, 300);
    const kd = await inject('Kindred Dominance', 'Sorcery', "Choose a creature type. Destroy all creatures that aren't of the chosen type."); await wait(page, 300);
    await handCard(kd).click(); await wait(page, 500);
    let asked = false;
    for (let i = 0; i < 20; i++) {
      const inp = page.locator('#dialog-modal.open #dialog-body input');
      if (await inp.count()) { asked = true; await inp.first().fill('Elf'); await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); await wait(page, 300); }
      if (!(await page.evaluate(() => Arena._state().stack.length))) break;
      await wait(page, 400);
    }
    await settle(); await wait(page, 400);
    assert(asked, 'you were not asked to choose a creature type');
    assert((await where(elf)) === 'me:battlefield', `the Elf is in ${await where(elf)}`);
    assert((await where(gob)) === 'me:graveyard', `the Goblin is in ${await where(gob)}`);
    assert((await where(bear)) === 'p2:graveyard', `the opponent's Bear is in ${await where(bear)}`);
    await dropMine('Test Elf');
  });
  await r.step(page, 'Divided damage: you pick the targets, then split the damage when you cast it', async () => {
    await toMain();
    await page.evaluate(() => { const p2 = Arena._state().players.p2; if (p2.prot) p2.prot = null; });
    const bear = await oppBear(); await wait(page, 300);
    const life0 = await life('p2');
    const arc = await inject('Test Arc', 'Sorcery', 'Test Arc deals 3 damage divided as you choose among one, two, or three targets.'); await wait(page, 300);
    await handCard(arc).click(); await wait(page, 400);
    assert(await choosing(), 'no target prompt');
    await page.locator(`.seat-opp .card[data-uid="${bear}"]`).click(); await wait(page, 300);
    await page.locator('.seat-opp .plate .plate-name').first().click(); await wait(page, 300);
    const done = page.locator('#mode-banner .fx-done');
    assert(await done.count(), 'no Done button for the optional third target');
    await done.click(); await wait(page, 400);
    const fields = page.locator('#dialog-modal.open #dialog-body input');
    assert((await fields.count()) === 2, `the split asked about ${await fields.count()} targets, wanted 2`);
    await fields.nth(0).fill('2'); await fields.nth(1).fill('1');
    await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); await wait(page, 400);
    await settle(); await wait(page, 500);
    const ui = () => page.evaluate(() => ({ banner: (document.querySelector('#mode-banner') || {}).textContent || '', dialog: document.querySelector('#dialog-modal.open') ? document.querySelector('#dialog-modal.open').textContent.slice(0, 200) : null, stack: Arena._state().stack.map(x => x.name), over: !!Arena._state().gameOver, log: [...document.querySelectorAll('#advisor-rules-feed .rules-message')].slice(-6).map(x => x.textContent.slice(0, 100)) }));
    if ((await where(bear)) !== 'p2:graveyard') assert(false, `the 2/2 took its 2 and is in ${await where(bear)} ${JSON.stringify(await page.evaluate(u => Arena._debug(u), bear))} life ${life0}->${await life('p2')} ui ${JSON.stringify(await ui())}`);
    assert((await life('p2')) === life0 - 1, `the opponent went from ${life0} to ${await life('p2')}, wanted ${life0 - 1}`);
  });
  await r.step(page, "Evoke: Mulldrifter draws two, then it's sacrificed when it enters", async () => {
    await toMain();
    const hand0 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    const md = await inject('Mulldrifter', 'Creature — Elemental', "Flying\nWhen Mulldrifter enters, draw two cards.\nEvoke {2}{U} (You may cast this spell for its evoke cost. If you do, it's sacrificed when it enters.)"); await wait(page, 300);
    await page.evaluate(u => { const c = Arena._state().players.me.zones.hand.find(x => x.uid === u); c.power = '2'; c.toughness = '2'; c.manaCost = '{4}{U}'; c.cmc = 5; c.colors = 'U'; }, md);
    await handCard(md).click(); await wait(page, 500);
    const sel = page.locator('#dialog-modal.open #dialog-body select');
    assert(await sel.count(), 'you were not asked whether to evoke it');
    await sel.first().selectOption('1');
    await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); await wait(page, 500);
    for (let i = 0; i < 20; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) await dlg.click(); if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); }
    await settle(); await wait(page, 500);
    assert((await where(md)) === 'me:graveyard', `the evoked Mulldrifter is in ${await where(md)}`);
    const hand1 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    assert(hand1 === hand0 + 2, `your hand went from ${hand0} to ${hand1}, wanted ${hand0 + 2} (Mulldrifter left the hand, two were drawn)`);
  });
  await r.step(page, 'When you do: you pay first, then the reflexive trigger asks for its target', async () => {
    await toMain();
    await page.evaluate(() => { const s = Arena._state(); if (s.players.p2.prot) s.players.p2.prot = null; if (s.players.me.prot) s.players.me.prot = null; });
    const me0 = await life('me'), opp0 = await life('p2');
    const rf = await inject('Test Reflex', 'Sorcery', 'You may pay 2 life. When you do, Test Reflex deals 2 damage to any target.'); await wait(page, 300);
    await handCard(rf).click(); await wait(page, 500);
    assert(!(await choosing()), 'it asked for a target on cast, but the reflexive trigger picks its target later');
    let asked = false;
    for (let i = 0; i < 20 && !(await choosing()); i++) { const yes = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await yes.count()) { asked = true; await yes.click(); } await wait(page, 400); }
    assert(asked, 'you were not asked whether to pay 2 life');
    assert(await choosing(), 'the reflexive trigger did not ask for a target');
    await page.locator('.seat-opp .plate .plate-name').first().click(); await wait(page, 400);
    await settle(); await wait(page, 500);
    assert((await life('me')) === me0 - 2, `you went from ${me0} to ${await life('me')}, wanted ${me0 - 2}`);
    assert((await life('p2')) === opp0 - 2, `the opponent went from ${opp0} to ${await life('p2')}, wanted ${opp0 - 2}`);
  });
  await r.step(page, 'Eidolon of Blossoms draws for itself and for another enchantment you control', async () => {
    await toMain();
    const hand = () => page.evaluate(() => Arena._state().players.me.zones.hand.length);
    const eb = await inject('Eidolon of Blossoms', 'Enchantment Creature — Spirit', 'Constellation — Whenever Eidolon of Blossoms or another enchantment you control enters, draw a card.'); await wait(page, 300);
    await page.evaluate(u => { const c = Arena._state().players.me.zones.hand.find(x => x.uid === u); c.manaCost = ''; c.cmc = 0; c.power = '2'; c.toughness = '2'; }, eb);
    const h0 = await hand();
    await handCard(eb).click(); await wait(page, 400); await settle(); await wait(page, 500);
    assert((await hand()) === h0, `hand went from ${h0} to ${await hand()}; casting Eidolon should leave one card and draw one`);
    const gl = await inject('Test Glow', 'Enchantment', ''); await wait(page, 300);
    await page.evaluate(u => { const c = Arena._state().players.me.zones.hand.find(x => x.uid === u); c.manaCost = ''; c.cmc = 0; }, gl);
    const h1 = await hand();
    await handCard(gl).click(); await wait(page, 400); await settle(); await wait(page, 500);
    assert((await hand()) === h1, `hand went from ${h1} to ${await hand()}; the second enchantment should draw one`);
  });
  await r.step(page, 'a conditional ability turns on and off with the opponent\'s life total', async () => {
    await toMain();
    const tb = await inject('Test Bear', 'Creature — Bear', 'Test Bear gets +3/+3 and has haste as long as an opponent has 10 or less life.'); await wait(page, 300);
    await page.evaluate(u => { const c = Arena._state().players.me.zones.hand.find(x => x.uid === u); c.manaCost = ''; c.cmc = 0; c.power = '2'; c.toughness = '2'; }, tb);
    await handCard(tb).click(); await wait(page, 400); await settle(); await wait(page, 500);
    const pt = () => page.evaluate(u => { const d = Arena._debug(u); return d.card && d.card.pt ? d.card.pt.power + '/' + d.card.pt.toughness : 'none'; }, tb);
    await page.evaluate(() => { const s = Arena._state(); Arena.changeLife('p2', 15 - s.players.p2.life); }); await wait(page, 400);
    assert((await pt()) === '2/2', `with the opponent at 15 the bear is ${await pt()}, wanted 2/2`);
    await page.evaluate(() => Arena.changeLife('p2', -5)); await wait(page, 400);
    assert((await pt()) === '5/5', `with the opponent at 10 the bear is ${await pt()}, wanted 5/5`);
    await page.evaluate(() => Arena.changeLife('p2', 5)); await wait(page, 400);
    assert((await pt()) === '2/2', `back at 15 the bear is ${await pt()}, wanted 2/2`);
  });
  await r.step(page, 'Tribute to the World Tree draws for a big creature and grows a small one', async () => {
    await toMain();
    const cast = async (u) => { await handCard(u).click(); await wait(page, 400); await settle(); await wait(page, 500); };
    const tw = await inject('Tribute to the World Tree', 'Enchantment', 'Whenever a creature you control enters, draw a card if its power is 3 or greater. Otherwise, put two +1/+1 counters on it.'); await wait(page, 300);
    await cast(tw);
    const small = await inject('Test Sprout', 'Creature — Plant', ''); await wait(page, 300);
    await page.evaluate(u => { const c = Arena._state().players.me.zones.hand.find(x => x.uid === u); c.power = '1'; c.toughness = '1'; }, small);
    await cast(small);
    const ctr = await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); return c ? (c.counters['+1/+1'] || 0) : -1; }, small);
    assert(ctr === 2, `the 1/1 got ${ctr} +1/+1 counters, wanted 2`);
    const big = await inject('Test Oak', 'Creature — Treefolk', ''); await wait(page, 300);
    await page.evaluate(u => { const c = Arena._state().players.me.zones.hand.find(x => x.uid === u); c.power = '4'; c.toughness = '4'; }, big);
    const h0 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    await cast(big);
    const h1 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    assert(h1 === h0, `hand went from ${h0} to ${h1}; casting the 4/4 should draw one card`);
    const bctr = await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); return c ? (c.counters['+1/+1'] || 0) : -1; }, big);
    assert(bctr === 0, `the 4/4 got ${bctr} counters, wanted none`);
  });
  await r.step(page, "Kenrith's Transformation turns a flier into a 3/3 Elk, and Imprisoned in the Moon turns a creature into a land", async () => {
    await toMain();
    // an Eidolon of Blossoms left by an earlier check would draw an extra card when the aura enters
    for (let i = 0; i < 3; i++) await dropMine('Eidolon of Blossoms');
    const flier = async (nm) => { const u = await oppBear(); await page.evaluate(([x, n]) => { const c = Arena._state().players.p2.zones.battlefield.find(y => y.uid === x); c.name = n; c.oracle = c.oracleText = c.oracle_text = 'Flying'; c.power = '4'; c.toughness = '4'; c.colors = 'R'; Arena.openTool('dice'); Arena.closeTool(); }, [u, nm]); await wait(page, 300); return u; };
    const enchant = async (aura, target) => {
      await handCard(aura).click(); await wait(page, 400);
      assert(await choosing(), 'no prompt to choose what to enchant');
      await page.locator(`.seat-opp .card[data-uid="${target}"]`).click(); await wait(page, 400);
      await settle(); await wait(page, 500);
    };
    const drake = await flier('Test Drake');
    const t0 = await page.evaluate(u => Arena._types(u), drake);
    assert(t0.flying && t0.pt.power === 4, 'the test creature is not a 4/4 flier to start with: ' + JSON.stringify(t0));
    const kt = await inject("Kenrith's Transformation", 'Enchantment — Aura', "Enchant creature\nWhen Kenrith's Transformation enters, draw a card.\nEnchanted creature loses all abilities and is a green Elk creature with base power and toughness 3/3. (It loses all other card types and creature types.)"); await wait(page, 300);
    const h0 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    await enchant(kt, drake);
    const t1 = await page.evaluate(u => Arena._types(u), drake);
    assert(t1.pt.power === 3 && t1.pt.toughness === 3, 'the enchanted creature is not 3/3: ' + JSON.stringify(t1));
    assert(!t1.flying, 'the enchanted creature still has flying');
    assert(/Elk/.test(t1.typeLine) && t1.colors === 'G', 'the enchanted creature is not a green Elk: ' + JSON.stringify(t1));
    for (let i = 0; i < 15 && (await page.evaluate(() => Arena._state().stack.length || Arena._debug().queue)); i++) await wait(page, 200);
    const h1 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    assert(h1 === h0 - 1 + 1, `the aura did not draw a card when it entered: hand ${h0} -> ${h1}`);
    // the aura leaves: the creature is itself again
    await page.evaluate(u => { const bf = Arena._state().players.me.zones.battlefield; const i = bf.findIndex(c => c.uid === u); if (i >= 0) bf.splice(i, 1); Arena.openTool('dice'); Arena.closeTool(); }, kt); await wait(page, 300);
    const t2 = await page.evaluate(u => Arena._types(u), drake);
    assert(t2.flying && t2.pt.power === 4, 'the creature did not go back to a 4/4 flier when the aura left: ' + JSON.stringify(t2));
    const im = await inject('Imprisoned in the Moon', 'Enchantment — Aura', 'Enchant creature, land, or planeswalker\nEnchanted permanent is a colorless land with "{T}: Add {C}" and loses all other card types and abilities.'); await wait(page, 300);
    await enchant(im, drake);
    const t3 = await page.evaluate(u => Arena._types(u), drake);
    assert(!t3.creature && t3.land && !t3.flying, 'the enchanted permanent is not a land with no other types: ' + JSON.stringify(t3));
    assert(t3.colors === '', 'the land is not colorless: ' + JSON.stringify(t3));
    assert((await where(drake)) === 'p2:battlefield', 'the land left the battlefield');
    await page.evaluate(([a, b]) => { const s = Arena._state(); for (const [z, u] of [['me', a], ['p2', b]]) { const bf = s.players[z].zones.battlefield; const i = bf.findIndex(c => c.uid === u); if (i >= 0) bf.splice(i, 1); } Arena.openTool('dice'); Arena.closeTool(); }, [im, drake]); await wait(page, 300);
  });
  await r.step(page, "Archivist of Oghma draws when an opponent searches, and Faeburrow Elder counts colors", async () => {
    await toMain();
    const ar = await oppBear(); await page.evaluate(u => { const c = Arena._state().players.p2.zones.battlefield.find(x => x.uid === u); c.name = 'Archivist of Oghma'; c.typeLine = 'Creature — Halfling Cleric'; c.oracle = c.oracleText = c.oracle_text = 'Flash\nWhenever an opponent searches their library, you gain 1 life and draw a card.'; c.power = '2'; c.toughness = '2'; Arena.openTool('dice'); Arena.closeTool(); }, ar); await wait(page, 300);
    const st0 = await page.evaluate(() => { const p = Arena._state().players.p2; return { life: p.life, hand: p.zones.hand.length }; });
    const tut = await inject('Test Tutor', 'Sorcery', 'Search your library for a card, put that card into your hand, then shuffle.'); await wait(page, 300);
    await handCard(tut).click(); await wait(page, 400);
    await pickFirst();
    await settle(); await wait(page, 600);
    const st1 = await page.evaluate(() => { const p = Arena._state().players.p2; return { life: p.life, hand: p.zones.hand.length }; });
    assert(st1.life === st0.life + 1 && st1.hand === st0.hand + 1, `the opponent's Archivist went from ${JSON.stringify(st0)} to ${JSON.stringify(st1)}, wanted 1 life and 1 card more`);
    await page.evaluate(u => { const bf = Arena._state().players.p2.zones.battlefield; const i = bf.findIndex(c => c.uid === u); if (i >= 0) bf.splice(i, 1); Arena.openTool('dice'); Arena.closeTool(); }, ar); await wait(page, 300);
    // Faeburrow Elder: 0/0 printed here, +1/+1 for each color among your permanents
    await page.evaluate(() => { Arena._state().players.me.zones.battlefield.forEach(c => { c.colors = ''; }); });
    const fe = await myCreature('Faeburrow Elder', 'Creature — Treefolk Druid', 'Vigilance\nFaeburrow Elder gets +1/+1 for each color among permanents you control.\n{T}: For each color among permanents you control, add one mana of that color.', '0', '0'); await wait(page, 300);
    await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); c.colors = 'GW'; Arena.openTool('dice'); Arena.closeTool(); }, fe); await wait(page, 300);
    const pt = await page.evaluate(u => Arena._types(u).pt, fe);
    assert(pt && pt.power === 2 && pt.toughness === 2, 'a green-white Faeburrow Elder alone is not 2/2: ' + JSON.stringify(pt));
    const blue = await myCreature('Test Blue', 'Creature — Fish', '', '1', '1'); await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); c.colors = 'U'; Arena.openTool('dice'); Arena.closeTool(); }, blue); await wait(page, 300);
    const pt2 = await page.evaluate(u => Arena._types(u).pt, fe);
    assert(pt2.power === 3 && pt2.toughness === 3, 'adding a blue permanent did not make Faeburrow Elder 3/3: ' + JSON.stringify(pt2));
    await dropMine('Faeburrow Elder'); await dropMine('Test Blue');
  });
  await r.step(page, 'Eternalize makes a 4/4 black Zombie copy from the graveyard, and transmute finds a card with the same mana value', async () => {
    await toMain();
    const fan = await inject('Fanatic of Rhonas', 'Creature — Snake Druid', '{T}: Add {G}.\n{T}: Add {G}{G}{G}{G}. Activate only if you control a creature with power 4 or greater.\nEternalize {2}{G}{G} ({2}{G}{G}, Exile this card from your graveyard: Create a token that\'s a copy of it, except it\'s a 4/4 black Zombie Snake Druid with no mana cost. Eternalize only as a sorcery.)'); await wait(page, 300);
    await page.evaluate(u => { const me = Arena._state().players.me; const i = me.zones.hand.findIndex(c => c.uid === u); const [c] = me.zones.hand.splice(i, 1); c.power = '1'; c.toughness = '4'; c.colors = 'G'; c.manaCost = '{3}{G}'; c.cmc = 4; me.zones.graveyard.push(c); Arena.openTool('dice'); Arena.closeTool(); }, fan); await wait(page, 300);
    await page.locator('.seat-me .pile-graveyard').click({ button: 'right' }); await wait(page, 300);
    assert(await page.locator('#card-ctx-menu .ctx-item', { hasText: 'Eternalize' }).count(), 'no Eternalize item on the graveyard card');
    await menuClick(page, 'Eternalize'); await wait(page, 400);
    await settle(); await wait(page, 500);
    assert((await where(fan)) === 'me:exile', `the card is in ${await where(fan)}, wanted exile`);
    const tok = await page.evaluate(() => { const c = Arena._state().players.me.zones.battlefield.find(x => x.isToken && x.name === 'Fanatic of Rhonas'); return c ? Arena._types(c.uid) : null; });
    assert(tok, 'no Fanatic of Rhonas token entered');
    assert(tok.pt.power === 4 && tok.pt.toughness === 4 && tok.colors === 'B' && /Zombie/.test(tok.typeLine), 'the token is not a 4/4 black Zombie: ' + JSON.stringify(tok));
    await dropMine('Fanatic of Rhonas');
    // transmute: Muddle the Mixture (mana value 2) finds a mana value 2 card
    const mu = await inject('Muddle the Mixture', 'Instant', 'Counter target instant or sorcery spell.\nTransmute {1}{U}{U} ({1}{U}{U}, Discard this card: Search your library for a card with the same mana value as this card, reveal it, put it into your hand, then shuffle. Transmute only as a sorcery.)'); await wait(page, 300);
    const two = await page.evaluate(u => { const me = Arena._state().players.me; const m = me.zones.hand.find(c => c.uid === u); m.manaCost = '{U}{U}'; m.cmc = 2; me.zones.library.forEach((c, i) => { c.cmc = i === 3 ? 2 : 5; }); return me.zones.library[3].uid; }, mu); await wait(page, 200);
    await handCard(mu).click({ button: 'right' }); await wait(page, 300);
    assert(await page.locator('#card-ctx-menu .ctx-item', { hasText: 'Transmute' }).count(), 'no Transmute item on the card in hand');
    await menuClick(page, 'Transmute'); await wait(page, 400);
    for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 300);
    const offered = await page.locator('#fx-picker.open .fx-pick').count();
    assert(offered === 1, `the search offered ${offered} cards, wanted only the one with mana value 2`);
    await pickFirst(two);
    await settle(); await wait(page, 500);
    assert((await where(two)) === 'me:hand', `the mana value 2 card is in ${await where(two)}`);
    assert((await where(mu)) === 'me:graveyard', `Muddle the Mixture is in ${await where(mu)}`);
  });
  await r.step(page, "Round 23: Idol of Oblivion, Commander's Plate, Starting Town, Maze of Ith, Borne Upon a Wind and Disciple of Freyalise", async () => {
    await toMain();
    const toastHas = (re) => page.evaluate(src => [...document.querySelectorAll('#toast-container .arena-toast')].some(t => new RegExp(src, 'i').test(t.textContent)), re);
    // Idol of Oblivion: the draw asks that you made a token this turn
    const idol = await myCreature('Idol of Oblivion', 'Artifact', '{T}: Draw a card. Activate only if you created a token this turn.\n{8}, {T}, Sacrifice Idol of Oblivion: Create a 10/10 colorless Eldrazi creature token.', null, null); await wait(page, 300);
    await page.evaluate(() => { Arena._state().players.me.tokenTurn = 0; document.querySelectorAll('#toast-container .arena-toast').forEach(t => t.remove()); });
    await page.locator(`.seat-me .card[data-uid="${idol}"]`).click({ button: 'right' }); await wait(page, 300);
    await menuClick(page, 'draw a card'); await wait(page, 500);
    assert(await toastHas('created a token this turn'), 'activating Idol of Oblivion with no token made this turn gave no warning');
    await settle(); await wait(page, 300);
    await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); c.tapped = false; document.querySelectorAll('#toast-container .arena-toast').forEach(t => t.remove()); }, idol);
    const tk = await inject('Test Token Maker', 'Sorcery', 'Create a 1/1 white Soldier creature token.'); await wait(page, 300);
    await handCard(tk).click(); await wait(page, 400); await settle(); await wait(page, 400);
    assert(await page.evaluate(() => Arena._state().players.me.tokenTurn === Arena._state().turn), 'making a token was not noted for the turn');
    const h0 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    await page.locator(`.seat-me .card[data-uid="${idol}"]`).click({ button: 'right' }); await wait(page, 300);
    await menuClick(page, 'draw a card'); await wait(page, 500); await settle(); await wait(page, 400);
    assert(!(await toastHas('created a token this turn')), 'Idol of Oblivion still warned after a token was made');
    assert((await page.evaluate(() => Arena._state().players.me.zones.hand.length)) === h0 + 1, 'Idol of Oblivion did not draw a card');
    await dropMine('Idol of Oblivion');
    await page.evaluate(() => { const bf = Arena._state().players.me.zones.battlefield; for (let i = bf.length - 1; i >= 0; i--) if (bf[i].isToken) bf.splice(i, 1); Arena.openTool('dice'); Arena.closeTool(); });
    // Commander's Plate: protection from every color outside your commanders' color identity
    const knight = await myCreature('Test Knight', 'Creature — Human Knight', '', '2', '2');
    const plate = await myCreature("Commander's Plate", 'Artifact — Equipment', "Equipped creature gets +3/+3 and has protection from each color that's not in your commander's color identity.\nEquip commander {3}\nEquip {5}", null, null);
    await page.evaluate(([k, pl]) => { const bf = Arena._state().players.me.zones.battlefield; bf.find(x => x.uid === pl).attachedTo = k; Arena.openTool('dice'); Arena.closeTool(); }, [knight, plate]); await wait(page, 300);
    const pt = await page.evaluate(u => Arena._types(u).pt, knight);
    assert(pt.power === 5 && pt.toughness === 5, "Commander's Plate did not give +3/+3: " + JSON.stringify(pt));
    const prot0 = (await page.evaluate(u => Arena._prot(u), knight)).filter(x => /^[WUBRG]$/.test(x)).sort().join('');
    assert(prot0 === 'BGRUW', 'with no commander the knight should have protection from all five colors, got ' + prot0);
    const cmdr = await myCreature('Test Commander', 'Legendary Creature — Elf', '', '1', '1');
    await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); c.isCommander = true; c.ci = 'G'; Arena.openTool('dice'); Arena.closeTool(); }, cmdr); await wait(page, 300);
    const prot1 = (await page.evaluate(u => Arena._prot(u), knight)).filter(x => /^[WUBRG]$/.test(x)).sort().join('');
    assert(prot1 === 'BRUW', 'with a green commander the knight should have protection from white, blue, black and red, got ' + prot1);
    await dropMine("Commander's Plate"); await dropMine('Test Commander');
    // Starting Town: untapped during your first three turns, tapped after
    const st1 = await inject('Starting Town', 'Land — Town', "This land enters tapped unless it's your first, second, or third turn of the game.\n{T}: Add {C}.\n{T}, Pay 1 life: Add one mana of any color."); await wait(page, 300);
    await page.evaluate(() => { const me = Arena._state().players.me; me.turnsBegun = 2; me.landsThisTurn = 0; });
    await handCard(st1).click(); await wait(page, 500);
    assert((await where(st1)) === 'me:battlefield', 'Starting Town was not played: ' + (await where(st1)));
    assert(!(await page.evaluate(u => Arena._state().players.me.zones.battlefield.find(x => x.uid === u).tapped, st1)), 'Starting Town entered tapped on your second turn');
    const st2 = await inject('Starting Town', 'Land — Town', "This land enters tapped unless it's your first, second, or third turn of the game.\n{T}: Add {C}.\n{T}, Pay 1 life: Add one mana of any color."); await wait(page, 300);
    await page.evaluate(() => { const me = Arena._state().players.me; me.turnsBegun = 4; me.landsThisTurn = 0; });
    await handCard(st2).click(); await wait(page, 500);
    assert((await page.evaluate(u => Arena._state().players.me.zones.battlefield.find(x => x.uid === u).tapped, st2)), 'Starting Town entered untapped on your fourth turn');
    await dropMine('Starting Town'); await dropMine('Starting Town');
    // Maze of Ith: untap an attacking creature, and it deals and takes no combat damage this turn
    const maze = await myCreature('Maze of Ith', 'Land', '{T}: Untap target attacking creature. Prevent all combat damage that would be dealt to and dealt by that creature this turn.', null, null);
    await page.evaluate(u => { const s = Arena._state(); const c = s.players.me.zones.battlefield.find(x => x.uid === u); c.tapped = true; s.attackers.set(u, 'p2'); Arena.openTool('dice'); Arena.closeTool(); }, knight); await wait(page, 300);
    await page.locator(`.seat-me .card[data-uid="${maze}"]`).click({ button: 'right' }); await wait(page, 300);
    await menuClick(page, 'untap target attacking'); await wait(page, 400);
    assert(await choosing(), 'Maze of Ith asked for no target');
    await page.locator(`.seat-me .card[data-uid="${knight}"]`).click(); await wait(page, 300);
    await settle(); await wait(page, 400);
    const kn = await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); return { tapped: c.tapped, flag: !!(c.eotFlags && c.eotFlags.noCombatDmg) }; }, knight);
    assert(!kn.tapped && kn.flag, 'Maze of Ith did not untap the attacker and stop its combat damage: ' + JSON.stringify(kn));
    await page.evaluate(() => Arena._state().attackers.clear());
    await dropMine('Maze of Ith'); await dropMine('Test Knight');
    // Borne Upon a Wind: flash for the rest of the turn, and a card
    const bw = await inject('Borne Upon a Wind', 'Instant', 'You may cast spells this turn as though they had flash.\nDraw a card.'); await wait(page, 300);
    const h1 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    await handCard(bw).click(); await wait(page, 400); await settle(); await wait(page, 400);
    const bws = await page.evaluate(() => ({ flash: Arena._state().players.me.flashTurn === Arena._state().turn, hand: Arena._state().players.me.zones.hand.length }));
    assert(bws.flash && bws.hand === h1, 'Borne Upon a Wind did not give flash this turn and draw: ' + JSON.stringify(bws));
    // Disciple of Freyalise: sacrifice ANOTHER creature, gain and draw its power
    const bear = await myCreature('Test Bear', 'Creature — Bear', '', '2', '2');
    await myCreature('Test Squirrel', 'Creature — Squirrel', '', '1', '1');
    const dis = await inject('Disciple of Freyalise', 'Creature — Elf Druid', "When Disciple of Freyalise enters, you may sacrifice another creature. If you do, you gain X life and draw X cards, where X is that creature's power.");
    await page.evaluate(u => { const c = Arena._state().players.me.zones.hand.find(x => x.uid === u); c.power = '3'; c.toughness = '3'; }, dis); await wait(page, 300);
    const s0 = await page.evaluate(() => ({ life: Arena._state().players.me.life, hand: Arena._state().players.me.zones.hand.length }));
    await handCard(dis).click(); await wait(page, 500);
    await settle(); await wait(page, 300);
    await confirmYes();
    for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 300);
    const offered = await page.locator('#fx-picker.open .fx-pick').evaluateAll(els => els.map(e => e.getAttribute('data-uid')));
    assert(!offered.includes(dis), 'Disciple of Freyalise offered itself to sacrifice');
    await pickFirst(bear);
    await settle(); await wait(page, 500);
    const s1 = await page.evaluate(() => ({ life: Arena._state().players.me.life, hand: Arena._state().players.me.zones.hand.length }));
    assert((await where(bear)) === 'me:graveyard', 'the bear was not sacrificed');
    assert(s1.life === s0.life + 2 && s1.hand === s0.hand - 1 + 2, `Disciple went from ${JSON.stringify(s0)} to ${JSON.stringify(s1)}, wanted 2 life and 2 cards for the 2-power bear`);
    await dropMine('Disciple of Freyalise'); await dropMine('Test Squirrel');
  });
  await r.step(page, "Round 25: Eldritch Evolution finds a creature up to 2 more than the one you sacrificed", async () => {
    await toMain();
    const bear = await myCreature('Test Bear', 'Creature — Bear', '', '2', '2');
    const lib = await page.evaluate(u => {
      const me = Arena._state().players.me; me.zones.battlefield.find(x => x.uid === u).cmc = 2;
      window.__libSave = me.zones.library.map(c => ({ uid: c.uid, faces: c.faces, cmc: c.cmc, typeLine: c.typeLine, power: c.power, toughness: c.toughness }));
      me.zones.library.forEach((c, i) => { c.faces = null; c.cmc = 9; c.typeLine = 'Sorcery'; if (i === 2 || i === 3) { c.typeLine = 'Creature — Test'; c.cmc = i === 2 ? 4 : 5; c.power = '3'; c.toughness = '3'; } });
      return [me.zones.library[2].uid, me.zones.library[3].uid];
    }, bear);
    const ev = await inject('Eldritch Evolution', 'Sorcery', "As an additional cost to cast this spell, sacrifice a creature.\nSearch your library for a creature card with mana value X or less, where X is 2 plus the sacrificed creature's mana value. Put that card onto the battlefield, then shuffle. Exile Eldritch Evolution."); await wait(page, 300);
    await handCard(ev).click(); await wait(page, 500);
    await pickFirst(bear);
    await settle(); await wait(page, 300);
    for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 300);
    const offered = await page.locator('#fx-picker.open .fx-pick').evaluateAll(els => els.map(e => e.getAttribute('data-uid')));
    assert(offered.includes(lib[0]) && !offered.includes(lib[1]), `the search should offer the mana value 4 creature and not the 5 (offered ${offered.length})`);
    await pickFirst(lib[0]);
    await settle(); await wait(page, 500);
    assert((await where(bear)) === 'me:graveyard', `the sacrificed bear is in ${await where(bear)}`);
    assert((await where(lib[0])) === 'me:battlefield', `the found creature is in ${await where(lib[0])}`);
    assert((await where(ev)) === 'me:exile', `Eldritch Evolution is in ${await where(ev)}, wanted exile`);
    await page.evaluate(u => {
      const me = Arena._state().players.me; const bf = me.zones.battlefield; const i = bf.findIndex(c => c.uid === u); if (i >= 0) bf.splice(i, 1);
      (window.__libSave || []).forEach(o => { const c = me.zones.library.find(x => x.uid === o.uid); if (c) Object.assign(c, { faces: o.faces, cmc: o.cmc, typeLine: o.typeLine, power: o.power, toughness: o.toughness }); });
      Arena.openTool('dice'); Arena.closeTool();
    }, lib[0]);
  });
  await r.step(page, 'Round 26: Torbran adds 2 to red damage, Fiery Emancipation triples it', async () => {
    await toMain();
    await page.evaluate(() => { const s = Arena._state(); if (s.players.p2.prot) s.players.p2.prot = null; s.players.p2.life = 40; });
    const tor = await myCreature('Torbran, Thane of Red Fell', 'Legendary Creature — Dwarf Noble', 'If a red source you control would deal damage to an opponent or a permanent an opponent controls, it deals that much damage plus 2 instead.', '2', '4');
    const shock = async (col) => {
      const u = await inject('Test Shock', 'Instant', 'Test Shock deals 2 damage to any target.'); await wait(page, 300);
      await page.evaluate(([x, c]) => { const h = Arena._state().players.me.zones.hand.find(y => y.uid === x); h.colors = c; }, [u, col]);
      const l0 = await life('p2');
      await handCard(u).click(); await wait(page, 400);
      assert(await choosing(), 'Test Shock asked for no target');
      await page.locator('.seat-opp .plate .plate-name').first().click(); await wait(page, 300);
      await settle(); await wait(page, 500);
      return l0 - (await life('p2'));
    };
    const a = await shock('R');
    assert(a === 4, `with Torbran a red Shock should deal 4 to the opponent, it dealt ${a}`);
    const b = await shock('U');
    assert(b === 2, `Torbran should not change a blue spell's damage, it dealt ${b}`);
    await myCreature('Fiery Emancipation', 'Enchantment', 'If a source you control would deal damage to a permanent or player, it deals triple that damage to that permanent or player instead.', null, null);
    const c = await shock('R');
    assert(c === 8, `with Torbran and Fiery Emancipation a red Shock should deal 2 x 3 + 2 = 8, it dealt ${c}`);
    await page.evaluate(() => { Arena._state().players.p2.life = 40; });
    await dropMine('Fiery Emancipation'); await dropMine('Torbran, Thane of Red Fell');
  });
  await r.step(page, 'Round 27: Fumigate gains life for each creature destroyed, Tragic Slip is bigger after a death', async () => {
    await toMain();
    await page.evaluate(() => { const s = Arena._state(); s.fxDied = null; s.players.me.life = 20; });
    const mine = await myCreature('Test Knight', 'Creature — Human Knight', '', '2', '2');
    const b1 = await oppBear(), b2 = await oppBear(); await wait(page, 300);
    const fum = await inject('Fumigate', 'Sorcery', 'Destroy all creatures. You gain 1 life for each creature destroyed this way.'); await wait(page, 300);
    const l0 = await life('me');
    await handCard(fum).click(); await wait(page, 400); await settle(); await wait(page, 600);
    for (const u of [mine, b1, b2]) assert(/graveyard/.test(String(await where(u))), 'Fumigate left a creature on the battlefield: ' + (await where(u)));
    const gained = (await life('me')) - l0;
    assert(gained === 3, `Fumigate destroyed 3 creatures, so it should gain 3 life, it gained ${gained}`);
    // Morbid: a creature died this turn, so Tragic Slip gives -13/-13
    const big = await oppBear(); await wait(page, 300);
    await page.evaluate(u => { const c = Arena._state().players.p2.zones.battlefield.find(x => x.uid === u); c.power = '6'; c.toughness = '6'; }, big);
    const slip = await inject('Tragic Slip', 'Instant', 'Target creature gets -1/-1 until end of turn.\nMorbid — That creature gets -13/-13 until end of turn instead if a creature died this turn.'); await wait(page, 300);
    await handCard(slip).click(); await wait(page, 400);
    assert(await choosing(), 'Tragic Slip asked for no target');
    await page.locator(`.seat-opp .card[data-uid="${big}"]`).click(); await wait(page, 300);
    await settle(); await wait(page, 700);
    assert(/graveyard/.test(String(await where(big))), 'with morbid on, Tragic Slip should kill a 6/6, it is in ' + (await where(big)));
    // No death this turn: only -1/-1
    await page.evaluate(() => { Arena._state().fxDied = null; });
    const big2 = await oppBear(); await wait(page, 300);
    await page.evaluate(u => { const c = Arena._state().players.p2.zones.battlefield.find(x => x.uid === u); c.power = '6'; c.toughness = '6'; }, big2);
    const slip2 = await inject('Tragic Slip', 'Instant', 'Target creature gets -1/-1 until end of turn.\nMorbid — That creature gets -13/-13 until end of turn instead if a creature died this turn.'); await wait(page, 300);
    await handCard(slip2).click(); await wait(page, 400);
    await page.locator(`.seat-opp .card[data-uid="${big2}"]`).click(); await wait(page, 300);
    await settle(); await wait(page, 700);
    assert(/battlefield/.test(String(await where(big2))), 'without a death this turn, Tragic Slip should only give -1/-1, but the 6/6 left the battlefield');
    await page.evaluate(u => { const p = Arena._state().players.p2; p.zones.battlefield = p.zones.battlefield.filter(x => x.uid !== u); }, big2);
  });
  await r.step(page, 'Round 28: emblems, Avacyn shares indestructible, an additional combat phase', async () => {
    await toMain();
    const knight = await myCreature('Test Squire', 'Creature — Human Soldier', '', '2', '2');
    const em = await inject('Test Emblem', 'Sorcery', 'You get an emblem with "Creatures you control get +2/+2 and have flying."'); await wait(page, 300);
    await handCard(em).click(); await wait(page, 400); await settle(); await wait(page, 500);
    const pt = await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); const p = Arena._pt(c); return [p.power, p.toughness]; }, knight);
    assert(pt[0] === 4 && pt[1] === 4, 'the emblem should make a 2/2 into a 4/4, it is ' + pt.join('/'));
    assert(await page.evaluate(() => (Arena._state().players.me.emblems || []).length === 1), 'no emblem was recorded');
    await page.evaluate(() => { Arena._state().players.me.emblems = []; });
    // Avacyn: other permanents you control have indestructible, so a destroy spell on your artifact does nothing
    await myCreature('Avacyn, Angel of Hope', 'Legendary Creature — Angel', 'Flying, vigilance, indestructible\nOther permanents you control have indestructible.', '8', '8');
    const rock = await myCreature('Test Rock', 'Artifact', '', null, null);
    const sh = await inject('Test Shatter', 'Instant', 'Destroy target artifact.'); await wait(page, 300);
    await handCard(sh).click(); await wait(page, 400);
    assert(await choosing(), 'Test Shatter asked for no target');
    await page.locator(`.seat-me .card[data-uid="${rock}"]`).click(); await wait(page, 300);
    await settle(); await wait(page, 500);
    assert(/battlefield/.test(String(await where(rock))), 'with Avacyn out, your artifact should be indestructible, it is in ' + (await where(rock)));
    await dropMine('Avacyn, Angel of Hope'); await dropMine('Test Rock'); await dropMine('Test Squire');
    // Aggravated Assault's effect: after main phase 2 comes one more combat
    const aa = await inject('Test Assault', 'Sorcery', 'Untap all creatures you control. After this main phase, there is an additional combat phase followed by an additional main phase.'); await wait(page, 300);
    await handCard(aa).click(); await wait(page, 400); await settle(); await wait(page, 400);
    assert(await page.evaluate(() => { const e = Arena._state().extraCombat; return e && e.n === 1; }), 'the additional combat was not recorded');
    await page.evaluate(() => { const s = Arena._state(); s.phase = 'main2'; });
    await page.click('#btn-pass-phase'); await wait(page, 500);
    const ph = await page.evaluate(() => Arena._state().phase);
    assert(/declareAttackers|beginCombat/.test(ph), 'after main phase 2 the table should go to the additional combat, it went to ' + ph);
    for (let i = 0; i < 6 && !/main2/.test(await page.evaluate(() => Arena._state().phase)); i++) { await page.click('#btn-pass-phase'); await wait(page, 400); }
    assert(await page.evaluate(() => Arena._state().phase === 'main2'), 'the additional combat should end in an additional main phase');
  });
  await r.step(page, 'Round 29: Wurmcoil leaves two tokens, Elesh Norn shrinks the other side', async () => {
    await toMain();
    const wurm = await myCreature('Wurmcoil Engine', 'Artifact Creature — Phyrexian Wurm', 'Deathtouch, lifelink\nWhen Wurmcoil Engine dies, create a 3/3 colorless Phyrexian Wurm artifact creature token with deathtouch and a 3/3 colorless Phyrexian Wurm artifact creature token with lifelink.', '6', '6');
    const kill = await inject('Test Murder', 'Instant', 'Destroy target creature.'); await wait(page, 300);
    await handCard(kill).click(); await wait(page, 400);
    assert(await choosing(), 'Test Murder asked for no target');
    await page.locator(`.seat-me .card[data-uid="${wurm}"]`).click(); await wait(page, 300);
    await settle(); await wait(page, 600); await settle(); await wait(page, 600);
    assert(!/battlefield/.test(String(await where(wurm))), 'Wurmcoil Engine should have died');
    const toks = await page.evaluate(() => Arena._state().players.me.zones.battlefield.filter(c => c.name === 'Phyrexian Wurm').map(c => ((c.oracle || '') + ' ' + (c.oracleText || '') + ' ' + JSON.stringify(c.keywords || [])).toLowerCase()));
    assert(toks.length === 2, 'Wurmcoil Engine should leave two Wurm tokens, found ' + toks.length);
    assert(toks.some(t => /deathtouch/.test(t)) && toks.some(t => /lifelink/.test(t)), 'one Wurm should have deathtouch and the other lifelink: ' + JSON.stringify(toks));
    await page.evaluate(() => { const p = Arena._state().players.me; p.zones.battlefield = p.zones.battlefield.filter(c => c.name !== 'Phyrexian Wurm'); });
    const norn = await myCreature('Elesh Norn, Grand Cenobite', 'Legendary Creature — Phyrexian Praetor', 'Vigilance\nOther creatures you control get +2/+2.\nCreatures your opponents control get -2/-2.', '4', '7');
    const squire = await myCreature('Test Squire', 'Creature — Human Soldier', '', '2', '2');
    const bear = await oppBear(); await wait(page, 600);
    const sq = await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); const p = Arena._pt(c); return [p.power, p.toughness]; }, squire);
    assert(sq[0] === 4 && sq[1] === 4, 'Elesh Norn should make your 2/2 a 4/4, it is ' + sq.join('/'));
    const nn = await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); const p = Arena._pt(c); return [p.power, p.toughness]; }, norn);
    assert(nn[0] === 4 && nn[1] === 7, 'Elesh Norn should not pump itself, it is ' + nn.join('/'));
    const bp = await page.evaluate(u => { const c = Arena._state().players.p2.zones.battlefield.find(x => x.uid === u); if (!c) return null; const p = Arena._pt(c); return [p.power, p.toughness]; }, bear);
    assert(bp === null || bp[1] <= 0, 'an opposing 2/2 should get -2/-2 from Elesh Norn, it is ' + JSON.stringify(bp));
    await page.evaluate(u => { const p = Arena._state().players.p2; p.zones.battlefield = p.zones.battlefield.filter(x => x.uid !== u); }, bear);
    await dropMine('Elesh Norn, Grand Cenobite'); await dropMine('Test Squire');
  });
  await r.step(page, 'Round 30: Kozilek draws four on cast, All Is Dust takes colored permanents, Ram Through tramples over', async () => {
    await toMain();
    const hand = () => page.evaluate(() => Arena._state().players.me.zones.hand.length);
    const kz = await inject('Kozilek, Butcher of Truth', 'Legendary Creature — Eldrazi', "When you cast this spell, draw four cards.\nAnnihilator 4 (Whenever this creature attacks, defending player sacrifices four permanents.)\nWhen Kozilek, Butcher of Truth is put into a graveyard from anywhere, its owner shuffles their graveyard into their library."); await wait(page, 300);
    await page.evaluate(u => { const c = Arena._state().players.me.zones.hand.find(x => x.uid === u); c.manaCost = ''; c.cmc = 0; c.power = '12'; c.toughness = '12'; }, kz);
    const h0 = await hand();
    await handCard(kz).click(); await wait(page, 500); await settle(); await wait(page, 600);
    assert((await hand()) === h0 - 1 + 4, `casting Kozilek should draw four (hand ${h0} -> ${await hand()}, wanted ${h0 + 3})`);
    assert(/battlefield/.test(String(await where(kz))), 'Kozilek should resolve onto the battlefield, it is in ' + (await where(kz)));
    // put into a graveyard from anywhere: the graveyard goes back into the library
    const total0 = await page.evaluate(() => { const me = Arena._state().players.me; return me.zones.library.length + me.zones.graveyard.length; });
    const kill = await inject('Test Murder', 'Instant', 'Destroy target creature.'); await wait(page, 300);
    await handCard(kill).click(); await wait(page, 400);
    assert(await choosing(), 'Test Murder asked for no target');
    await page.locator(`.seat-me .card[data-uid="${kz}"]`).click(); await wait(page, 300);
    await settle(); await wait(page, 600); await settle(); await wait(page, 600);
    const gz = await page.evaluate(() => { const me = Arena._state().players.me; return { gy: me.zones.graveyard.length, total: me.zones.library.length + me.zones.graveyard.length }; });
    assert(gz.gy === 0, 'Kozilek going to the graveyard should shuffle the graveyard into the library, ' + gz.gy + ' cards are left there');
    assert(gz.total === total0 + 2, `the library should hold the old graveyard plus Kozilek and Test Murder (${total0} -> ${gz.total})`);
    const dust = await inject('All Is Dust', 'Kindred Sorcery — Eldrazi', 'Each player sacrifices all permanents they control that are one or more colors.'); await wait(page, 300);
    const red = await myCreature('Test Red Bear', 'Creature — Bear', '', '2', '2');
    await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); c.colors = 'R'; }, red);
    const rock = await myCreature('Test Rock', 'Artifact', '', null, null);
    await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); c.colors = ''; }, rock);
    const bear = await oppBear(); await page.evaluate(u => { const c = Arena._state().players.p2.zones.battlefield.find(x => x.uid === u); c.colors = 'G'; }, bear);
    await handCard(dust).click(); await wait(page, 500); await settle(); await wait(page, 600);
    assert(!/battlefield/.test(String(await where(red))), 'All Is Dust should take your red creature, it is in ' + (await where(red)));
    assert(!/battlefield/.test(String(await where(bear))), "All Is Dust should take the opponent's green creature, it is in " + (await where(bear)));
    assert(/battlefield/.test(String(await where(rock))), 'All Is Dust should leave a colorless artifact, it is in ' + (await where(rock)));
    await dropMine('Test Rock');
    // Ram Through with a trampler: 2 to the 2/2, 3 to its controller
    await page.evaluate(() => { const p2 = Arena._state().players.p2; if (p2.prot) p2.prot = null; });
    const tr = await myCreature('Test Trampler', 'Creature — Beast', 'Trample', '5', '5');
    const bear2 = await oppBear(); await wait(page, 300);
    const life0 = await life('p2');
    const ram = await inject('Ram Through', 'Sorcery', "Target creature you control deals damage equal to its power to target creature you don't control. If the creature you control has trample, excess damage is dealt to that creature's controller instead."); await wait(page, 300);
    await handCard(ram).click(); await wait(page, 400);
    assert(await choosing(), 'Ram Through asked for no target');
    await page.locator(`.seat-me .card[data-uid="${tr}"]`).click(); await wait(page, 300);
    await page.locator(`.seat-opp .card[data-uid="${bear2}"]`).click(); await wait(page, 300);
    await settle(); await wait(page, 600);
    assert((await where(bear2)) === 'p2:graveyard', 'the 2/2 should die to Ram Through, it is in ' + (await where(bear2)));
    assert((await life('p2')) === life0 - 3, `the excess 3 should hit the opponent (${life0} -> ${await life('p2')})`);
    await dropMine('Test Trampler');
  });
  await r.step(page, "Round 31: Kaya's Ghostform brings a creature back, Tocasia's Welcome draws once a turn", async () => {
    await toMain();
    const pet = await myCreature('Test Pet', 'Creature — Cat', '', '2', '2');
    const gf = await myCreature("Kaya's Ghostform", 'Enchantment — Aura', 'Enchant creature or planeswalker you control\nWhen enchanted creature dies or is put into exile, return that card to the battlefield under your control.', null, null);
    await page.evaluate(([a, c]) => { const x = Arena._state().players.me.zones.battlefield.find(o => o.uid === a); x.attachedTo = c; Arena.openTool('dice'); Arena.closeTool(); }, [gf, pet]);
    const kill = await inject('Test Murder', 'Instant', 'Destroy target creature.'); await wait(page, 300);
    await handCard(kill).click(); await wait(page, 400);
    assert(await choosing(), 'Test Murder asked for no target');
    await page.locator(`.seat-me .card[data-uid="${pet}"]`).click(); await wait(page, 300);
    await settle(); await wait(page, 600); await settle(); await wait(page, 600);
    assert((await where(pet)) === 'me:battlefield', "Kaya's Ghostform should return the creature to the battlefield, it is in " + (await where(pet)));
    assert(!/battlefield/.test(String(await where(gf))), "Kaya's Ghostform should be in the graveyard after its creature died, it is in " + (await where(gf)));
    await dropMine('Test Pet');
    // Tocasia's Welcome: a small creature entering draws, a second one the same turn does not
    await myCreature("Tocasia's Welcome", 'Enchantment', 'Whenever one or more creatures with mana value 3 or less enter the battlefield under your control, draw a card. This ability triggers only once each turn.', null, null);
    const hand = () => page.evaluate(() => Arena._state().players.me.zones.hand.length);
    const mk = async (nm) => { const u = await inject(nm, 'Creature — Bird', ''); await wait(page, 300); await page.evaluate(x => { const c = Arena._state().players.me.zones.hand.find(o => o.uid === x); c.manaCost = ''; c.cmc = 2; c.power = '1'; c.toughness = '1'; }, u); return u; };
    const b1 = await mk('Test Bird One'); const h0 = await hand();
    await handCard(b1).click(); await wait(page, 400); await settle(); await wait(page, 500);
    assert((await hand()) === h0, `the first small creature should draw a card (hand ${h0} -> ${await hand()})`);
    const b2 = await mk('Test Bird Two'); const h1 = await hand();
    await handCard(b2).click(); await wait(page, 400); await settle(); await wait(page, 500);
    assert((await hand()) === h1 - 1, `a second small creature the same turn should not draw (hand ${h1} -> ${await hand()})`);
    await dropMine("Tocasia's Welcome"); await dropMine('Test Bird One'); await dropMine('Test Bird Two');
  });
  await r.step(page, 'Round 36: living weapon makes a Germ and attaches the Equipment to it', async () => {
    await toMain();
    const bs = await inject('Test Batterskull', 'Artifact — Equipment', 'Living weapon (When this Equipment enters, create a 0/0 black Phyrexian Germ creature token, then attach this to it.)\nEquipped creature gets +4/+4 and has vigilance and lifelink.\nEquip {5}'); await wait(page, 300);
    await handCard(bs).click(); await wait(page, 400);
    await settle(); await wait(page, 600); await settle(); await wait(page, 400);
    assert((await where(bs)) === 'me:battlefield', `the Equipment is in ${await where(bs)}`);
    const g = await page.evaluate(u => { const bf = Arena._state().players.me.zones.battlefield; const e = bf.find(x => x.uid === u); const germ = bf.find(x => x.isToken && /Germ/.test(x.name || '')); return { att: e && e.attachedTo, germ: germ && germ.uid, pt: germ ? Arena._pt(germ) : null }; }, bs);
    assert(g.germ && g.att === g.germ, 'the Equipment should be attached to a new Germ: ' + JSON.stringify(g));
    assert(g.pt && g.pt.power === 4 && g.pt.toughness === 4, 'the equipped Germ should be 4/4: ' + JSON.stringify(g.pt));
    await page.evaluate(() => { const bf = Arena._state().players.me.zones.battlefield; for (let i = bf.length - 1; i >= 0; i--) if (bf[i].name === 'Test Batterskull' || (bf[i].isToken && /Germ/.test(bf[i].name || ''))) bf.splice(i, 1); });
  });
  await r.step(page, 'Round 74: Sink into Stupor returns a spell or a nonland permanent, never a land', async () => {
    await toMain();
    const mk = (zone, seat, name, tl, oracle, extra) => page.evaluate(([z, st, n, t, o, x]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r74' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 0; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil']) delete c[k]; Object.assign(c, x || {}); s.players[st].zones[z].push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [zone, seat, name, tl, oracle, extra]);
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); for (let i = s.stack.length - 1; i >= 0; i--) if (us.includes(s.stack[i].card.uid)) s.stack.splice(i, 1); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const zoneOf = (u) => page.evaluate(x => { for (const [st, p] of Object.entries(Arena._state().players)) for (const [z, cs] of Object.entries(p.zones)) if (cs.some(c => c.uid === x)) return st + ':' + z; return Arena._state().stack.some(s => s.card.uid === x) ? 'stack' : null; }, u);
    const choosingNow = () => page.evaluate(() => document.body.classList.contains('fx-choosing'));
    const legal = () => page.evaluate(() => { const m = Arena._state().mode2; return m && m.legal ? Array.from(m.legal) : []; });
    const waitChoose = async () => { for (let k = 0; k < 20; k++) { if (await choosingNow()) return true; const d = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await d.count()) { await d.click(); await wait(page, 250); continue; } await wait(page, 150); } return false; };
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const SINK = "Return target spell or nonland permanent an opponent controls to its owner's hand.";
    // a nonland permanent: the land is never a choice
    const rock = await mk('battlefield', 'p2', 'Test Rock', 'Artifact', '', { cmc: 2 });
    const swamp = await mk('battlefield', 'p2', 'Test Swamp', 'Basic Land — Swamp', '');
    const mine = await mk('battlefield', 'me', 'Test My Rock', 'Artifact', '', { cmc: 2 });
    const s1 = await inject('Sink into Stupor', 'Instant', SINK); await wait(page, 300);
    await handCard(s1).click(); await wait(page, 500);
    assert(await waitChoose(), 'Sink into Stupor should ask for a target when cast');
    const l1 = await legal();
    assert(l1.includes('c:' + rock), "the opponent's artifact should be a legal target: " + JSON.stringify(l1));
    assert(!l1.includes('c:' + swamp), "the opponent's land should not be a legal target: " + JSON.stringify(l1));
    assert(!l1.includes('c:' + mine), 'my own permanent should not be a legal target: ' + JSON.stringify(l1));
    await page.locator(`.seat-opp .card[data-uid="${rock}"]`).first().click(); await wait(page, 400);
    await drain();
    assert((await zoneOf(rock)) === 'p2:hand', "the artifact should be back in its owner's hand: " + (await zoneOf(rock)));
    assert((await zoneOf(swamp)) === 'p2:battlefield', 'the land stays: ' + (await zoneOf(swamp)));
    // a spell on the stack: it goes back to its owner's hand without resolving
    const s2 = await inject('Sink into Stupor', 'Instant', SINK); await wait(page, 300);
    const theirs = await page.evaluate(() => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r74sp' + Math.floor(Math.random() * 1e7); c.name = 'Test Opp Sorcery'; c.typeLine = 'Sorcery'; c.oracle = 'You gain 5 life.'; c.oracleText = c.oracle; c.oracle_text = c.oracle; c.faces = null; c.owner = 'p2'; c.cmc = 1; for (const k of ['attachedTo','faceDown','isToken','_orig']) delete c[k]; s.stack.push({ card: c, controller: 'p2' }); Arena.openTool('dice'); Arena.closeTool(); return c.uid; });
    const lifeOpp = await page.evaluate(() => Arena._state().players.p2.life);
    await handCard(s2).click(); await wait(page, 400);
    assert(await waitChoose(), 'the second Sink into Stupor should ask for a target');
    const l2 = await legal();
    assert(l2.includes('c:' + theirs), "the opponent's spell should be a legal target: " + JSON.stringify(l2));
    await page.locator(`#stack-cards-container .card[data-uid="${theirs}"]`).first().click(); await wait(page, 400);
    await drain();
    assert((await zoneOf(theirs)) === 'p2:hand', "the spell should be back in its owner's hand: " + (await zoneOf(theirs)));
    assert((await page.evaluate(() => Arena._state().players.p2.life)) === lifeOpp, 'the returned spell should not resolve');
    await tidy([rock, swamp, mine, s1, s2, theirs]);
  });
  await r.step(page, "Round 75: Necromancy returns a creature from an opponent's graveyard and takes it away when it leaves", async () => {
    await toMain();
    const mk = (zone, seat, name, tl, oracle, extra) => page.evaluate(([z, st, n, t, o, x]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r75' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 0; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil']) delete c[k]; Object.assign(c, x || {}); s.players[st].zones[z].push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [zone, seat, name, tl, oracle, extra]);
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const zoneOf = (u) => page.evaluate(x => { for (const [st, p] of Object.entries(Arena._state().players)) for (const [z, cs] of Object.entries(p.zones)) if (cs.some(c => c.uid === x)) return st + ':' + z; return Arena._state().stack.some(s => s.card.uid === x) ? 'stack' : null; }, u);
    const choosingNow = () => page.evaluate(() => document.body.classList.contains('fx-choosing'));
    const pickTarget = async (u) => { for (let k = 0; k < 25; k++) { if (await page.locator('#fx-picker.open').count()) { await page.locator(`#fx-picker.open .fx-pick[data-uid="${u}"]`).click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; } if (await choosingNow()) { await page.locator(`.card[data-uid="${u}"]`).first().click(); await wait(page, 400); return true; } const d = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await d.count()) { await d.click(); await wait(page, 250); continue; } await wait(page, 200); } return false; };
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const NECRO = "You may cast Necromancy as though it had flash. If you cast it any time a sorcery couldn't have been cast, the controller of the permanent it becomes sacrifices it at the beginning of the next cleanup step.\nWhen Necromancy enters, if it's on the battlefield, it becomes an Aura with \"enchant creature put onto the battlefield with Necromancy.\" Put target creature card from a graveyard onto the battlefield under your control and attach Necromancy to it. When Necromancy leaves the battlefield, that creature's controller sacrifices it.";
    const dead = await mk('graveyard', 'p2', 'Test Grave Giant', 'Creature — Giant', '', { power: '5', toughness: '5', cmc: 5 });
    const necro = await inject('Necromancy', 'Enchantment', NECRO); await wait(page, 300);
    await handCard(necro).click(); await wait(page, 500);
    assert(await pickTarget(dead), "Necromancy's enters trigger should ask for a creature card in a graveyard");
    await drain();
    const giant = await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); return c ? { owner: c.owner } : null; }, dead);
    assert(giant, "the Giant should be on my battlefield: it is in " + (await zoneOf(dead)));
    const att = await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); return c ? c.attachedTo : null; }, necro);
    assert(att === dead, 'Necromancy should be attached to the Giant: ' + att);
    // destroying Necromancy takes the Giant with it, to its owner's graveyard
    const dis = await inject('Test Disenchant', 'Instant', 'Destroy target enchantment.'); await wait(page, 300);
    await handCard(dis).click(); await wait(page, 500);
    assert(await pickTarget(necro), 'the Disenchant should ask for a target');
    await drain(); await wait(page, 400);
    assert((await zoneOf(necro)) === 'me:graveyard', 'Necromancy should be destroyed: ' + (await zoneOf(necro)));
    assert((await zoneOf(dead)) === 'p2:graveyard', "the Giant should be sacrificed to its owner's graveyard: " + (await zoneOf(dead)));
    await tidy([dead, necro, dis]);
  });
  await r.step(page, 'Round 76: Isochron Scepter imprints a cheap instant and casts a copy of it for free', async () => {
    await toMain();
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const zoneOf = (u) => page.evaluate(x => { for (const [st, p] of Object.entries(Arena._state().players)) for (const [z, cs] of Object.entries(p.zones)) if (cs.some(c => c.uid === x)) return st + ':' + z; return Arena._state().stack.some(s => s.card.uid === x) ? 'stack' : null; }, u);
    const choosingNow = () => page.evaluate(() => document.body.classList.contains('fx-choosing'));
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const SCEPTER = 'Imprint \u2014 When Isochron Scepter enters, you may exile an instant card with mana value 2 or less from your hand.\n{2}, {T}: You may copy the exiled card. If you do, you may cast the copy without paying its mana cost.';
    const shock = await inject('Test Shock', 'Instant', 'Test Shock deals 2 damage to any target.');
    const big = await inject('Test Big Blast', 'Instant', 'Test Big Blast deals 5 damage to any target.');
    await page.evaluate(([a, b]) => { const h = Arena._state().players.me.zones.hand; h.find(c => c.uid === a).cmc = 1; h.find(c => c.uid === b).cmc = 3; }, [shock, big]);
    const sc = await inject('Isochron Scepter', 'Artifact', SCEPTER); await wait(page, 300);
    await handCard(sc).click(); await wait(page, 500);
    // the enters trigger: yes, then the picker offers only the instant with mana value 2 or less
    let picked = false;
    for (let k = 0; k < 30 && !picked; k++) {
      if (await page.locator('#fx-picker.open').count()) {
        const offered = await page.locator('#fx-picker.open .fx-pick').evaluateAll(ns => ns.map(n => n.dataset.uid));
        assert(offered.includes(shock) && !offered.includes(big), 'only the instant with mana value 2 or less should be offered: ' + JSON.stringify(offered));
        await page.locator(`#fx-picker.open .fx-pick[data-uid="${shock}"]`).click(); await wait(page, 150);
        await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); picked = true; break;
      }
      const d = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await d.count()) { await d.click(); await wait(page, 300); continue; }
      await wait(page, 250);
    }
    assert(picked, 'Isochron Scepter should offer an instant to exile');
    await drain();
    assert((await zoneOf(shock)) === 'me:exile', 'the instant should be exiled with the Scepter: ' + (await zoneOf(shock)));
    // activate: a copy is cast for free and deals 2 to the opponent, and the original stays exiled
    const l0 = await page.evaluate(() => Arena._state().players.p2.life);
    const hand0 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    await page.locator(`.seat-me .card[data-uid="${sc}"]`).click({ button: 'right' }); await wait(page, 250);
    const item = page.locator('#card-ctx-menu .ctx-item', { hasText: 'copy the exiled' });
    assert(await item.count(), 'Isochron Scepter should offer its ability in the menu');
    await item.first().click(); await wait(page, 400);
    let aimed = false;
    for (let k = 0; k < 30 && !aimed; k++) {
      if (await choosingNow()) { await page.locator('.seat-opp .plate .plate-name').first().click(); await wait(page, 400); aimed = true; break; }
      const d = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await d.count()) { await d.click(); await wait(page, 300); continue; }
      await wait(page, 250);
    }
    assert(aimed, 'the copy should ask for a target as it is cast');
    await drain();
    assert((await page.evaluate(() => Arena._state().players.p2.life)) === l0 - 2, 'the copy should deal 2 to the opponent: ' + l0 + ' -> ' + (await page.evaluate(() => Arena._state().players.p2.life)));
    assert((await zoneOf(shock)) === 'me:exile', 'the original stays exiled: ' + (await zoneOf(shock)));
    const left = await page.evaluate(() => { const s = Arena._state(); return Object.values(s.players).flatMap(p => Object.values(p.zones).flat()).filter(c => c.isCopy && c.name === 'Test Shock').length; });
    assert(left === 0, 'the copy should cease to exist after it resolves: ' + left);
    assert((await page.evaluate(() => Arena._state().players.me.zones.hand.length)) === hand0, 'nothing is left in hand');
    const tapped = await page.evaluate(u => Arena._state().players.me.zones.battlefield.find(c => c.uid === u).tapped, sc);
    assert(tapped === true, 'Isochron Scepter should be tapped');
    await tidy([sc, shock, big]);
  });
  await r.step(page, 'Round 77: Curse of the Swine exiles X creatures and each controller gets a Boar; "choose target creature" then "it"', async () => {
    await toMain();
    const mk = (zone, seat, name, tl, oracle, extra) => page.evaluate(([z, st, n, t, o, x]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r77' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = 2; c.toughness = 2; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 2; c.manaCost = ''; c.row = 'front'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil']) delete c[k]; Object.assign(c, x || {}); s.players[st].zones[z].push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [zone, seat, name, tl, oracle, extra]);
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid) || (z[i].isToken && z[i].name === 'Boar')) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const zoneOf = (u) => page.evaluate(x => { for (const [st, p] of Object.entries(Arena._state().players)) for (const [z, cs] of Object.entries(p.zones)) if (cs.some(c => c.uid === x)) return st + ':' + z; return null; }, u);
    const choosingNow = () => page.evaluate(() => document.body.classList.contains('fx-choosing'));
    const legal = () => page.evaluate(() => { const m = Arena._state().mode2; return m && m.legal ? Array.from(m.legal) : []; });
    const waitChoose = async () => { for (let k = 0; k < 20; k++) { if (await choosingNow()) return true; await wait(page, 150); } return false; };
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const boars = (st) => page.evaluate(x => Arena._state().players[x].zones.battlefield.filter(c => c.name === 'Boar').length, st);
    const a = await mk('battlefield', 'p2', 'Test Bear A', 'Creature — Bear', '');
    const b = await mk('battlefield', 'p2', 'Test Bear B', 'Creature — Bear', '');
    const c3 = await mk('battlefield', 'p2', 'Test Bear C', 'Creature — Bear', '');
    const mine = await mk('battlefield', 'me', 'Test My Bear', 'Creature — Bear', '');
    const boarsMe0 = await boars('me');
    const sw = await inject('Curse of the Swine', 'Sorcery', 'Exile X target creatures. For each creature exiled this way, its controller creates a 2/2 green Boar creature token.'); await wait(page, 300);
    await handCard(sw).click(); await wait(page, 400);
    // X is chosen first (CR 601.2b), then exactly X targets (CR 601.2c)
    let asked = false;
    for (let k = 0; k < 20; k++) { const num = page.locator('#dialog-modal.open #dialog-body input'); if (await num.count()) { await num.first().fill('2'); await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); asked = true; await wait(page, 400); break; } await wait(page, 200); }
    assert(asked, 'Curse of the Swine should ask for X when cast');
    assert(await waitChoose(), 'Curse of the Swine should ask for its first target');
    const l1 = await legal();
    assert(l1.includes('c:' + a) && l1.includes('c:' + mine), 'any creature can be chosen: ' + JSON.stringify(l1));
    await page.locator(`.seat-opp .card[data-uid="${a}"]`).first().click(); await wait(page, 400);
    assert(await waitChoose(), 'with X = 2 it should ask for a second target');
    await page.locator(`.seat-opp .card[data-uid="${b}"]`).first().click(); await wait(page, 400);
    await drain();
    assert((await zoneOf(a)) === 'p2:exile' && (await zoneOf(b)) === 'p2:exile', 'both chosen creatures should be exiled: ' + (await zoneOf(a)) + ' ' + (await zoneOf(b)));
    assert((await zoneOf(c3)) === 'p2:battlefield', 'the third creature was not chosen and stays: ' + (await zoneOf(c3)));
    assert((await boars('p2')) === 2, 'the opponent should get one Boar for each exiled creature: ' + (await boars('p2')));
    assert((await boars('me')) === boarsMe0, 'I get no Boar: ' + (await boars('me')));
    // "Choose target creature. It gains hexproof and indestructible until end of turn. You gain 3 life."
    const life0 = await page.evaluate(() => Arena._state().players.me.life);
    const rm = await inject('Test Shield', 'Instant', 'Choose target creature. It gains hexproof and indestructible until end of turn. You gain 3 life.'); await wait(page, 300);
    await handCard(rm).click(); await wait(page, 400);
    assert(await waitChoose(), 'the shield spell should ask for a target');
    await page.locator(`.seat-me .card[data-uid="${mine}"]`).first().click(); await wait(page, 400);
    await drain();
    const kws = await page.evaluate(u => Arena._state().players.me.zones.battlefield.find(c => c.uid === u).eotKws || [], mine);
    assert(kws.includes('hexproof') && kws.includes('indestructible'), 'the chosen creature gains hexproof and indestructible: ' + JSON.stringify(kws));
    assert((await page.evaluate(() => Arena._state().players.me.life)) === life0 + 3, 'I gain 3 life');
    await tidy([a, b, c3, mine, sw, rm]);
  });
  await r.step(page, 'Round 78: Liquimetal Torque makes a permanent an artifact this turn, Reconnaissance removes an attacker from combat and untaps it', async () => {
    await toMain();
    const mk = (seat, name, tl, oracle) => page.evaluate(([st, n, t, o]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r78' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = /Creature/.test(t) ? 2 : null; c.toughness = /Creature/.test(t) ? 2 : null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 2; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil','_eotTl','_preSubTl']) delete c[k]; s.players[st].zones.battlefield.push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [seat, name, tl, oracle]);
    const card = (u) => page.evaluate(x => { for (const p of Object.values(Arena._state().players)) { const c = p.zones.battlefield.find(y => y.uid === x); if (c) return { tl: c.typeLine, tapped: c.tapped, atk: Arena._state().attackers.has(x) }; } return null; }, u);
    // Liquimetal Torque: the target is an artifact in addition to its other types until end of turn
    const torque = await mk('me', 'Liquimetal Torque', 'Artifact', '{T}: Add {C}.\n{T}: Target nonland permanent becomes an artifact in addition to its other types until end of turn.');
    const bear = await mk('p2', 'Test Bear', 'Creature — Bear', '');
    await page.locator(`.seat-me .card[data-uid="${torque}"]`).click({ button: 'right' }); await wait(page, 300);
    await menuClick(page, 'becomes an artifact'); await wait(page, 400);
    assert(await choosing(), 'Liquimetal Torque should ask for a target');
    await page.locator(`.seat-opp .card[data-uid="${bear}"]`).first().click(); await wait(page, 400);
    await settle(); await wait(page, 400);
    const b1 = await card(bear);
    assert(/^Artifact Creature\b/.test(b1.tl) && /Bear/.test(b1.tl), 'the creature should be an artifact creature now: ' + b1.tl);
    assert((await card(torque)).tapped, 'Liquimetal Torque should be tapped');
    // Reconnaissance: an attacking creature leaves combat and untaps
    const recon = await mk('me', 'Reconnaissance', 'Enchantment', '{0}: Remove target attacking creature you control from combat and untap it.');
    const knight = await mk('me', 'Test Knight', 'Creature — Knight', '');
    await page.evaluate(u => { const s = Arena._state(); const c = s.players.me.zones.battlefield.find(x => x.uid === u); c.tapped = true; s.attackers.set(u, 'p2'); Arena.openTool('dice'); Arena.closeTool(); }, knight); await wait(page, 300);
    await page.locator(`.seat-me .card[data-uid="${recon}"]`).click({ button: 'right' }); await wait(page, 300);
    await menuClick(page, 'remove target attacking'); await wait(page, 400);
    assert(await choosing(), 'Reconnaissance should ask for a target');
    await page.locator(`.seat-me .card[data-uid="${knight}"]`).first().click(); await wait(page, 400);
    await settle(); await wait(page, 400);
    const k1 = await card(knight);
    assert(!k1.atk && !k1.tapped, 'the knight should be out of combat and untapped: ' + JSON.stringify(k1));
    await page.evaluate(us => { const s = Arena._state(); s.attackers.clear(); Object.values(s.players).forEach(p => { const z = p.zones.battlefield; for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); }); Arena.openTool('dice'); Arena.closeTool(); }, [torque, bear, recon, knight]);
  });
  await r.step(page, "Round 79: Aetherflux Reservoir counts the other spells cast this turn, Promise of Loyalty keeps one creature each with a vow counter", async () => {
    await toMain();
    const mk = (seat, name, tl, oracle) => page.evaluate(([st, n, t, o]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r79' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = /Creature/.test(t) ? 2 : null; c.toughness = /Creature/.test(t) ? 2 : null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 2; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil','vowNoAtk']) delete c[k]; s.players[st].zones.battlefield.push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [seat, name, tl, oracle]);
    const drain = async () => { for (let i = 0; i < 14; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    // Aetherflux Reservoir: the first spell this turn gains 0, the second gains 1
    const af = await mk('me', 'Aetherflux Reservoir', 'Artifact', "Whenever you cast a spell, you gain 1 life for each other spell you've cast this turn.\nPay 50 life: This artifact deals 50 damage to any target.");
    await page.evaluate(() => { Arena._state().fxCastLog = {}; });
    const life0 = await page.evaluate(() => Arena._state().players.me.life);
    const s1 = await inject('Test Thought A', 'Sorcery', 'Draw a card.'); await wait(page, 300);
    await handCard(s1).click(); await wait(page, 400); await drain();
    const life1 = await page.evaluate(() => Arena._state().players.me.life);
    assert(life1 === life0, 'the first spell this turn gains no life: ' + life0 + ' -> ' + life1);
    const s2 = await inject('Test Thought B', 'Sorcery', 'Draw a card.'); await wait(page, 300);
    await handCard(s2).click(); await wait(page, 400); await drain();
    const life2 = await page.evaluate(() => Arena._state().players.me.life);
    assert(life2 === life1 + 1, 'the second spell this turn gains 1 life: ' + life1 + ' -> ' + life2);
    // Promise of Loyalty: each player keeps one creature with a vow counter; noncreature permanents stay
    const keepMe = await mk('me', 'Test Keeper', 'Creature — Bear', '');
    const loseMe = await mk('me', 'Test Loser', 'Creature — Bear', '');
    const opA = await mk('p2', 'Test Opp A', 'Creature — Bear', '');
    const opB = await mk('p2', 'Test Opp B', 'Creature — Bear', '');
    const pl = await inject('Promise of Loyalty', 'Sorcery', "Each player puts a vow counter on a creature they control and sacrifices the rest. Each of those creatures can't attack you or planeswalkers you control for as long as it has a vow counter on it."); await wait(page, 300);
    await handCard(pl).click(); await wait(page, 400);
    for (let i = 0; i < 6 && !(await page.locator('#fx-picker.open').count()); i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) await dlg.click(); await wait(page, 300); }
    await pickFirst(keepMe);
    await drain();
    const st = await page.evaluate(([km, lm, a]) => { const s = Arena._state(); const me = s.players.me.zones.battlefield, op = s.players.p2.zones.battlefield; const cr = (c) => /Creature/.test(c.typeLine || ''); const k = me.find(c => c.uid === km); const oc = op.filter(cr); return { meCreatures: me.filter(cr).map(c => c.uid), keptVow: k && k.counters && k.counters.vow, lost: s.players.me.zones.graveyard.some(c => c.uid === lm), artifact: me.some(c => c.uid === a), opCreatures: oc.length, opVow: oc[0] && oc[0].counters && oc[0].counters.vow, opNoAtk: oc[0] && oc[0].vowNoAtk }; }, [keepMe, loseMe, af]);
    assert(st.meCreatures.length === 1 && st.meCreatures[0] === keepMe, 'I keep only the creature I chose: ' + JSON.stringify(st));
    assert(st.keptVow === 1 && st.lost, 'my kept creature has a vow counter and the other was sacrificed: ' + JSON.stringify(st));
    assert(st.artifact, 'noncreature permanents stay: ' + JSON.stringify(st));
    assert(st.opCreatures === 1 && st.opVow === 1 && st.opNoAtk === 'me', "the opponent keeps one creature with a vow counter that can't attack me: " + JSON.stringify(st));
    await page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, [af, s1, s2, keepMe, loseMe, opA, opB, pl]);
  });
  await r.step(page, 'Round 108: "destroy target creature and you lose life equal to its toughness"; "on top or bottom of its owner\'s library" asks which', async () => {
    await toMain();
    const opp = await page.evaluate(() => Arena._state().seats.find(s => s !== 'me'));
    const mk = (seat, name, tl, o, extra) => page.evaluate(([seat, name, tl, o, extra]) => { const s = Arena._state(); const c = JSON.parse(JSON.stringify(s.players.me.zones.library[0])); c.uid = 'r108' + Math.floor(Math.random() * 1e7); c.name = name; c.typeLine = tl; c.oracle = c.oracleText = c.oracle_text = o; c.faces = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = seat; c.row = /Creature/.test(tl) ? 'front' : 'back'; delete c.keywords; Object.assign(c, extra); s.players[seat].zones.battlefield.push(c); return c.uid; }, [seat, name, tl, o, extra]);
    const big = await mk(opp, 'Test Tall Bear', 'Creature — Bear', '', { power: '3', toughness: '4' });
    const small = await mk(opp, 'Test Small Bear', 'Creature — Bear', '', { power: '2', toughness: '2' });
    const kill = await mk('me', 'Test Grim Rod', 'Artifact', '{T}: Destroy target creature and you lose life equal to its toughness.', {});
    const tuck = await mk('me', 'Test Tuck Rod', 'Artifact', "{T}: Put target creature on top or bottom of its owner's library.", {});
    await page.evaluate(() => { Arena.openTool('dice'); Arena.closeTool(); }); await wait(page, 400);
    const menu = async (u, label) => { await page.locator(`.card[data-uid="${u}"]`).first().click({ button: 'right' }); await wait(page, 300); await page.locator('#card-ctx-menu .ctx-item', { hasText: label }).first().click(); await wait(page, 500); };
    let asked = null;
    const resolveAll = async () => { for (let i = 0; i < 20; i++) { const sel = page.locator('#dialog-modal.open select'); if (await sel.count()) { asked = await sel.locator('option').allTextContents(); await sel.selectOption('top'); } const d = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await d.count()) { await d.click(); await wait(page, 300); continue; } const dn = page.locator('button', { hasText: /^Done$/ }); if (await page.evaluate(() => !!(Arena._state().mode2 && Arena._state().mode2.kind === 'fx')) && await dn.count()) { await dn.first().click(); await wait(page, 300); continue; } if (await page.evaluate(() => Arena._state().stack.length)) { await page.evaluate(() => Arena.nextPhase()); await wait(page, 400); continue; } break; } };
    const l0 = await page.evaluate(() => Arena._state().players.me.life);
    await menu(kill, '{T}'); await page.locator(`.card[data-uid="${big}"]`).first().click(); await wait(page, 300); await resolveAll();
    const l1 = await page.evaluate(() => Arena._state().players.me.life);
    assert((await where(big)) === opp + ':graveyard' && l0 - l1 === 4, 'the 3/4 is destroyed and you lose 4 life, got ' + (await where(big)) + ' and ' + (l0 - l1));
    await menu(tuck, '{T}'); await page.locator(`.card[data-uid="${small}"]`).first().click(); await wait(page, 300); await resolveAll();
    const top = await page.evaluate(([seat, u]) => (Arena._state().players[seat].zones.library[0] || {}).uid === u, [opp, small]);
    assert(asked && asked.join(',') === 'On top,On the bottom' && top, 'you pick top or bottom and it goes on top, got ' + JSON.stringify(asked) + ' ' + top);
    await page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); }, [big, small, kill, tuck]);
  });
  await r.step(page, 'Round 107: "target creature with no counters on it" skips a creature with counters; "remove up to three counters" takes them off', async () => {
    await toMain();
    const opp = await page.evaluate(() => Arena._state().seats.find(s => s !== 'me'));
    const mk = (seat, name, tl, o, extra) => page.evaluate(([seat, name, tl, o, extra]) => { const s = Arena._state(); const c = JSON.parse(JSON.stringify(s.players.me.zones.library[0])); c.uid = 'r107' + Math.floor(Math.random() * 1e7); c.name = name; c.typeLine = tl; c.oracle = c.oracleText = c.oracle_text = o; c.faces = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = seat; c.row = /Creature/.test(tl) ? 'front' : 'back'; delete c.keywords; Object.assign(c, extra); s.players[seat].zones.battlefield.push(c); return c.uid; }, [seat, name, tl, o, extra]);
    const cb = await mk(opp, 'Test Counter Bear', 'Creature — Bear', '', { power: '2', toughness: '2', counters: { '+1/+1': 2 } });
    const rod = await mk('me', 'Test Strip Rod', 'Artifact', '{T}: Remove up to three counters from target creature.', {});
    const kill = await mk('me', 'Test Kill Rod', 'Artifact', '{T}: Destroy target creature with no counters on it.', {});
    const pb = await mk(opp, 'Test Plain Bear', 'Creature — Bear', '', { power: '2', toughness: '2' });
    await page.evaluate(() => { Arena.openTool('dice'); Arena.closeTool(); });
    const resolveAll = async () => { for (let i = 0; i < 20; i++) { const d = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await d.count()) { await d.click(); await wait(page, 300); continue; } const dn = page.locator('button', { hasText: /^Done$/ }); if (await page.evaluate(() => !!(Arena._state().mode2 && Arena._state().mode2.kind === 'fx')) && await dn.count()) { await dn.first().click(); await wait(page, 300); continue; } if (await page.evaluate(() => Arena._state().stack.length)) { await page.evaluate(() => Arena.nextPhase()); await wait(page, 400); continue; } break; } };
    await wait(page, 400);
    const menu = async (u, label) => { await page.locator(`.card[data-uid="${u}"]`).first().click({ button: 'right' }); await wait(page, 300); await page.locator('#card-ctx-menu .ctx-item', { hasText: label }).first().click(); await wait(page, 500); };
    await menu(kill, '{T}');
    const legalKill = await page.evaluate(u => !!document.querySelector(`.card.fx-legal[data-uid="${u}"]`), cb);
    assert(!legalKill, 'a creature with counters is not a legal target for "with no counters on it"');
    assert(await page.evaluate(u => !!document.querySelector(`.card.fx-legal[data-uid="${u}"]`), pb), 'a creature with no counters is a legal target');
    await page.locator(`.card[data-uid="${pb}"]`).first().click(); await wait(page, 300);
    await resolveAll();
    assert((await where(pb)) === opp + ':graveyard', 'the creature with no counters is destroyed, it is in ' + (await where(pb)));
    await menu(rod, '{T}');
    await page.locator(`.card[data-uid="${cb}"]`).first().click(); await wait(page, 300);
    await resolveAll();
    const left = await page.evaluate(([seat, u]) => JSON.stringify((Arena._state().players[seat].zones.battlefield.find(x => x.uid === u) || {}).counters || null), [opp, cb]);
    assert(left === '{}', 'both +1/+1 counters are removed, got ' + left);
    await page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); }, [cb, rod, kill, pb]);
  });
  await r.step(page, 'Round 106: "players can\'t gain life this turn" stops a later life gain', async () => {
    await toMain();
    const life = () => page.evaluate(() => Arena._state().players.me.life);
    const run = async () => { let idle = 0; for (let i = 0; i < 30; i++) { const d = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await d.count()) { await d.click(); await wait(page, 300); continue; } if (await page.evaluate(() => Arena._state().stack.length)) { await page.evaluate(() => Arena.nextPhase()); await wait(page, 400); idle = 0; continue; } if (++idle >= 3) return; await wait(page, 300); } };
    const prep = (u) => page.evaluate(u => { const c = Arena._state().players.me.zones.hand.find(x => x.uid === u); c.manaCost = ''; c.cmc = 0; }, u);
    const g1 = await inject('Test Healing Draught', 'Sorcery', 'You gain 3 life.'); await wait(page, 300); await prep(g1);
    let l0 = await life(); await handCard(g1).click(); await wait(page, 500); await run();
    assert((await life()) === l0 + 3, 'a plain life gain works, got ' + (await life() - l0));
    const sk = await inject('Test Skull Crack', 'Instant', "Players can't gain life this turn."); await wait(page, 300); await prep(sk);
    await handCard(sk).click(); await wait(page, 500); await run();
    const g2 = await inject('Test Healing Draught Two', 'Sorcery', 'You gain 3 life.'); await wait(page, 300); await prep(g2);
    l0 = await life(); await handCard(g2).click(); await wait(page, 500); await run();
    assert((await life()) === l0, 'no life is gained after "players can\'t gain life this turn", got ' + (await life() - l0));
    await page.evaluate(us => { const s = Arena._state(); s.players.me.noGainTurn = 0; Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); }, [g1, sk, g2]);
  });
  await r.step(page, 'Round 105: "choose a color" lists the five colors and protection follows the pick; a card exiled from the top can be cast free as the spell resolves', async () => {
    await toMain();
    const kn = await inject('Test Color Knight', 'Creature — Human Knight', 'As this creature enters, choose a color.\nThis creature has protection from the chosen color.'); await wait(page, 300);
    await page.evaluate(u => { const c = Arena._state().players.me.zones.hand.find(x => x.uid === u); c.manaCost = ''; c.cmc = 0; c.power = '2'; c.toughness = '2'; }, kn);
    await handCard(kn).click(); await wait(page, 500);
    let opts = null;
    for (let i = 0; i < 20; i++) { const sel = page.locator('#dialog-modal.open select'); if (await sel.count()) { opts = await sel.locator('option').allTextContents(); await sel.selectOption('Red'); await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); await wait(page, 300); break; } if (await page.evaluate(() => Arena._state().stack.length)) await page.evaluate(() => Arena.nextPhase()); await wait(page, 300); }
    assert(opts && opts.join(',') === 'White,Blue,Black,Red,Green', 'the color list should show the five colors, got ' + JSON.stringify(opts));
    for (let i = 0; i < 10 && await page.evaluate(() => Arena._state().stack.length); i++) { await page.evaluate(() => Arena.nextPhase()); await wait(page, 300); }
    const prot = await page.evaluate(u => Arena._prot(u), kn);
    assert(JSON.stringify(prot) === '["R"]', 'protection from the chosen color, got ' + JSON.stringify(prot));
    const top = await page.evaluate(() => { const c = Arena._state().players.me.zones.library[0]; c.name = 'Test Top Draw'; c.typeLine = 'Sorcery'; c.oracle = c.oracleText = c.oracle_text = 'Draw a card.'; c.faces = null; c.manaCost = '{3}'; c.cmc = 3; return c.uid; });
    const sp = await inject('Test Exile Caster', 'Sorcery', 'Exile the top card of your library. You may cast that card without paying its mana cost.'); await wait(page, 300);
    await page.evaluate(u => { const c = Arena._state().players.me.zones.hand.find(x => x.uid === u); c.manaCost = ''; c.cmc = 0; }, sp);
    const h0 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    await handCard(sp).click(); await wait(page, 500);
    for (let i = 0; i < 20; i++) { const d = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await d.count()) { await d.click(); await wait(page, 300); continue; } if (await page.evaluate(() => Arena._state().stack.length)) { await page.evaluate(() => Arena.nextPhase()); await wait(page, 400); continue; } break; }
    const h1 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    assert((await where(top)) === 'me:graveyard' && h1 === h0, 'the exiled card is cast free and resolves, it is in ' + (await where(top)) + ', hand ' + h0 + ' to ' + h1);
    await page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); }, [kn, sp, top]);
  });
  await r.step(page, 'Round 104: putting a card from your hand on the bottom then drawing; a creature\'s support counts only other creatures; "deals 1 damage to them" hits the opponent who drew', async () => {
    await toMain();
    const run = async () => { let idle = 0; for (let i = 0; i < 40; i++) { const pk = page.locator('#fx-picker.open'); if (await pk.count()) { const c = page.locator('#fx-picker.open [data-uid]').first(); if (await c.count()) await c.click(); await page.locator('#fx-picker.open .arena-btn-primary').click(); await wait(page, 300); continue; } const d = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await d.count()) { await d.click(); await wait(page, 300); continue; } if (await page.evaluate(() => Arena._state().stack.length)) { await page.evaluate(() => Arena.nextPhase()); await wait(page, 400); idle = 0; continue; } if (++idle >= 4) return; await wait(page, 300); } };
    const prep = (u) => page.evaluate(u => { const c = Arena._state().players.me.zones.hand.find(x => x.uid === u); c.manaCost = ''; c.cmc = 0; c.power = '1'; c.toughness = '1'; }, u);
    const counts = () => page.evaluate(() => { const p = Arena._state().players.me; return { hand: p.zones.hand.length, lib: p.zones.library.length }; });
    const bl = await inject('Test Bottom Looter', 'Creature — Human', 'When this creature enters, you may put a card from your hand on the bottom of your library. If you do, draw a card.'); await wait(page, 300); await prep(bl);
    const c0 = await counts();
    await handCard(bl).click(); await wait(page, 500); await run(); await wait(page, 300);
    const c1 = await counts();
    assert(c1.lib === c0.lib && c1.hand === c0.hand - 1, 'one card goes to the bottom and one is drawn, got ' + JSON.stringify([c0, c1]));
    const ally = await inject('Test Ally', 'Creature — Elf', ''); await wait(page, 200);
    await page.evaluate(u => { const s = Arena._state(); const i = s.players.me.zones.hand.findIndex(x => x.uid === u); const c = s.players.me.zones.hand.splice(i, 1)[0]; c.power = '1'; c.toughness = '1'; c.counters = {}; s.players.me.zones.battlefield.push(c); }, ally);
    const sup = await inject('Test Supporter', 'Creature — Human', 'When this creature enters, support 2. (Put a +1/+1 counter on each of up to two other target creatures.)'); await wait(page, 300); await prep(sup);
    await handCard(sup).click(); await wait(page, 500);
    for (let i = 0; i < 20; i++) { if (await page.evaluate(() => document.body.classList.contains('fx-choosing'))) break; if (await page.evaluate(() => Arena._state().stack.length)) await page.evaluate(() => Arena.nextPhase()); await wait(page, 300); }
    const legal = await page.evaluate(() => [...document.querySelectorAll('.card.fx-legal')].map(x => x.dataset.uid));
    assert(legal.includes(ally) && !legal.includes(sup), 'support should offer the other creature and not itself, got ' + JSON.stringify([legal.includes(ally), legal.includes(sup)]));
    await page.locator(`.card[data-uid="${ally}"]`).first().click(); await wait(page, 300);
    const done = page.locator('button', { hasText: /^Done$/ }); if (await done.count()) { await done.first().click(); await wait(page, 300); }
    await run();
    const ctr = await page.evaluate(u => (Arena._state().players.me.zones.battlefield.find(x => x.uid === u) || {}).counters, ally);
    assert(ctr && ctr['+1/+1'] === 1, 'the other creature gets a +1/+1 counter, got ' + JSON.stringify(ctr));
    const nd = await inject('Test Needle', 'Creature — Phyrexian Mercenary', 'This creature has first strike during your turn.\nWhenever an opponent draws a card, this creature deals 1 damage to them.'); await wait(page, 300);
    await page.evaluate(u => { const s = Arena._state(); const i = s.players.me.zones.hand.findIndex(x => x.uid === u); const c = s.players.me.zones.hand.splice(i, 1)[0]; c.power = '2'; c.toughness = '2'; s.players.me.zones.battlefield.push(c); }, nd);
    const opp = await page.evaluate(() => Arena._state().seats.find(s => s !== 'me'));
    const l0 = await page.evaluate(o => Arena._state().players[o].life, opp);
    await page.evaluate(o => Arena._ev('oppDraw', { seat: o, nth: 1 }), opp); await wait(page, 300); await run();
    const l1 = await page.evaluate(o => Arena._state().players[o].life, opp);
    assert(l1 === l0 - 1, 'the opponent who drew takes 1, life went ' + l0 + ' to ' + l1);
    await page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); }, [bl, ally, sup, nd]);
  });
  await r.step(page, 'Round 103: a creature that casts a cheap instant from your graveyard offers only the cards that fit, casts it free, and exiles it afterwards', async () => {
    await toMain();
    const run = async (want) => { let idle = 0; for (let i = 0; i < 40; i++) { const pk = page.locator('#fx-picker.open'); if (await pk.count()) { const c = want ? page.locator(`#fx-picker.open [data-uid="${want}"]`) : page.locator('#fx-picker.open [data-uid]').first(); if (await c.count()) await c.first().click(); await page.locator('#fx-picker.open .arena-btn-primary').click(); await wait(page, 300); continue; } const d = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await d.count()) { await d.click(); await wait(page, 300); continue; } if (await page.evaluate(() => Arena._state().stack.length)) { await page.evaluate(() => Arena.nextPhase()); await wait(page, 400); idle = 0; continue; } if (++idle >= 4) return; await wait(page, 300); } };
    const toGy = (u, cmc) => page.evaluate(([u, cmc]) => { const s = Arena._state(); const i = s.players.me.zones.hand.findIndex(x => x.uid === u); const c = s.players.me.zones.hand.splice(i, 1)[0]; c.cmc = cmc; s.players.me.zones.graveyard.push(c); }, [u, cmc]);
    const cheap = await inject('Test Cheap Draw', 'Instant', 'Draw a card.'); await wait(page, 200); await toGy(cheap, 1);
    const big = await inject('Test Big Draw', 'Sorcery', 'Draw two cards.'); await wait(page, 200); await toGy(big, 5);
    const hand0 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    const w = await inject('Test Graveyard Caster', 'Creature — Human Wizard', 'When this creature enters, you may cast target instant or sorcery card with mana value 2 or less from your graveyard without paying its mana cost. If that spell would be put into your graveyard, exile it instead.'); await wait(page, 300);
    await page.evaluate(u => { const c = Arena._state().players.me.zones.hand.find(x => x.uid === u); c.manaCost = ''; c.cmc = 0; c.power = '2'; c.toughness = '1'; }, w);
    await handCard(w).click(); await wait(page, 500);
    const offered = await page.evaluate(() => [...document.querySelectorAll('#fx-picker.open [data-uid]')].map(x => x.dataset.uid));
    await run(cheap); await wait(page, 300);
    assert(!offered.includes(big), 'a mana value 5 sorcery should not be offered, offered ' + offered.length);
    assert((await where(cheap)) === 'me:exile', 'the cast instant should be exiled afterwards, it is in ' + (await where(cheap)));
    assert((await where(big)) === 'me:graveyard', 'the other card stays in the graveyard, it is in ' + (await where(big)));
    const hand1 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    assert(hand1 - hand0 === 1, 'the free instant should draw a card, hand changed by ' + (hand1 - hand0));
    await page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); }, [w, cheap, big]);
  });
  await r.step(page, 'Round 102: prototype asks how to cast it and the creature enters at the prototype size, color and mana value; living metal makes a Vehicle a creature on its controller\'s turn only', async () => {
    await toMain();
    const resolve = async () => { for (let i = 0; i < 12; i++) { const d = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await d.count()) { await d.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) return; await page.evaluate(() => Arena.nextPhase()); await wait(page, 400); } };
    const pr = await inject('Test Prototype', 'Artifact Creature — Construct', 'Prototype {1}{R} — 2/2 (You may cast this spell with different mana cost, color, and size. It keeps its abilities and types.)\nTrample'); await wait(page, 300);
    await page.evaluate(u => { const c = Arena._state().players.me.zones.hand.find(x => x.uid === u); c.power = '6'; c.toughness = '6'; c.cmc = 7; c.manaCost = '{7}'; c.colors = ''; }, pr);
    await handCard(pr).click(); await wait(page, 400);
    const t = await page.locator('#dialog-modal.open #dialog-title').textContent().catch(() => '');
    assert(/Test Prototype/.test(t), 'casting a prototype card should ask how to cast it, got ' + t);
    await page.locator('#dialog-modal.open select').selectOption('1');
    await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); await wait(page, 400);
    await resolve(); await wait(page, 300);
    const st = await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); return c ? { pt: Arena._types(u).pt, cmc: c.cmc, colors: c.colors } : null; }, pr);
    assert(st && st.pt.power === 2 && st.pt.toughness === 2 && st.cmc === 2 && st.colors === 'R', 'a prototyped creature should be a red 2/2 with mana value 2, got ' + JSON.stringify(st));
    const v = await inject('Test Living Metal', 'Legendary Artifact — Vehicle', 'Living metal (During your turn, this Vehicle is also a creature.)'); await wait(page, 300);
    await page.evaluate(u => { const s = Arena._state(); const i = s.players.me.zones.hand.findIndex(x => x.uid === u); const c = s.players.me.zones.hand.splice(i, 1)[0]; c.power = '4'; c.toughness = '4'; s.players.me.zones.battlefield.push(c); }, v);
    const mine = await page.evaluate(u => Arena._types(u).creature, v);
    const theirs = await page.evaluate(u => { const s = Arena._state(); const was = s.activeSeat; s.activeSeat = s.seats.find(x => x !== 'me'); const r = Arena._types(u).creature; s.activeSeat = was; return r; }, v);
    assert(mine === true && theirs === false, `living metal: a creature on my turn (${mine}), not on theirs (${theirs})`);
    const fox = await inject('Test Reconfigure Fox', 'Artifact Creature — Equipment Fox', "Equipped creature gets +1/+1.\nReconfigure {2} ({2}: Attach to target creature you control; or unattach from a creature. Reconfigure only as a sorcery. While attached, this isn't a creature.)"); await wait(page, 300);
    const rc = await page.evaluate(([f, pr]) => { const s = Arena._state(); const i = s.players.me.zones.hand.findIndex(x => x.uid === f); const c = s.players.me.zones.hand.splice(i, 1)[0]; c.power = '2'; c.toughness = '2'; s.players.me.zones.battlefield.push(c); const before = Arena._types(f).creature; c.attachedTo = pr; const after = Arena._types(f).creature; c.attachedTo = null; s.players.me.zones.battlefield.splice(s.players.me.zones.battlefield.indexOf(c), 1); return [before, after]; }, [fox, pr]);
    assert(rc[0] === true && rc[1] === false, 'reconfigure: a creature on its own, not while attached, got ' + JSON.stringify(rc));
    await page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); }, [pr, v]);
  });
  await r.step(page, 'Round 101: a sea serpent with no Islands is sacrificed by its state trigger; the AI blocks a creature that must be blocked; a second-card-drawn trigger fires once', async () => {
    await toMain();
    const resolve = async () => { for (let i = 0; i < 12; i++) { const d = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await d.count()) { await d.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) return; await page.evaluate(() => Arena.nextPhase()); await wait(page, 400); } };
    const toBf = (u, p, t) => page.evaluate(([u, p, t]) => { const s = Arena._state(); const i = s.players.me.zones.hand.findIndex(x => x.uid === u); const c = s.players.me.zones.hand.splice(i, 1)[0]; c.power = p; c.toughness = t; c.sick = false; s.players.me.zones.battlefield.push(c); }, [u, p, t]);
    await page.evaluate(() => { const bf = Arena._state().players.me.zones.battlefield; for (let i = bf.length - 1; i >= 0; i--) if (/Island/.test(bf[i].typeLine || '')) bf.splice(i, 1); });
    const sp = await inject('Test Serpent', 'Creature — Serpent', 'When you control no Islands, sacrifice this creature.'); await wait(page, 300);
    await toBf(sp, '5', '5');
    await page.evaluate(() => Arena._sbaNow()); await wait(page, 300); await page.evaluate(() => Arena._sbaNow()); await wait(page, 300);
    const trig = await page.evaluate(() => Arena._state().stack.filter(x => /Test Serpent/.test(x.card.name)).length);
    assert(trig === 1, 'the state trigger should go on the stack once, found ' + trig);
    await resolve(); await wait(page, 400);
    assert((await where(sp)) === 'me:graveyard', 'with no Islands the serpent is sacrificed, it is in ' + (await where(sp)));
    const lure = await inject('Test Lure', 'Creature — Beast', 'This creature must be blocked if able.'); await wait(page, 300);
    const big = await inject('Test Big', 'Creature — Beast', ''); await wait(page, 300);
    await toBf(lure, '1', '1'); await toBf(big, '9', '9');
    const opp = await page.evaluate(() => Arena._state().seats.find(s => s !== 'me'));
    const wall = await page.evaluate(o => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r101w'; c.name = 'Test Wall'; c.typeLine = 'Creature — Wall'; c.oracle = 'Defender'; c.power = '0'; c.toughness = '4'; c.tapped = false; c.counters = {}; s.players[o].zones.battlefield.push(c); return c.uid; }, opp);
    const bl = await page.evaluate(([o, a, b]) => Arena._aiBlocks(o, [a, b]), [opp, big, lure]);
    assert(bl.length === 1 && bl[0][0] === wall && bl[0][1] === lure, 'the AI should block the creature that must be blocked, got ' + JSON.stringify(bl));
    const dt = await inject('Test Second Draw', 'Creature — Test', 'Whenever you draw your second card each turn, put a +1/+1 counter on this creature.'); await wait(page, 300);
    await toBf(dt, '1', '1');
    await page.evaluate(() => Arena._ev('draw', { seat: 'me', nth: 1 })); await wait(page, 300);
    assert(!(await page.evaluate(() => Arena._state().stack.length)), 'the first card drawn should not trigger it');
    await page.evaluate(() => Arena._ev('draw', { seat: 'me', nth: 2 })); await wait(page, 300); await resolve(); await wait(page, 300);
    const dc = await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); return c ? c.counters : null; }, dt);
    assert(dc && dc['+1/+1'] === 1, 'the second card drawn should put a +1/+1 counter on it, got ' + JSON.stringify(dc));
    await page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); }, [sp, lure, big, wall, dt]);
  });
  await r.step(page, 'Round 100: a 0/0 with sunburst asks for the colors spent as you cast it and enters with that many counters; unleash and populate', async () => {
    await toMain();
    const drain = async () => { for (let i = 0; i < 30; i++) { const pk = page.locator('#fx-picker.open .fx-pick[data-uid]'); if (await pk.count()) { await pk.first().click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 300); continue; } const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 300); } await settle(); };
    const sun = await inject('Test Sun Golem', 'Artifact Creature — Golem', 'Sunburst (This enters with a +1/+1 counter on it for each color of mana spent to cast it.)'); await wait(page, 300);
    await page.evaluate(u => { const c = Arena._state().players.me.zones.hand.find(x => x.uid === u); c.power = '0'; c.toughness = '0'; c.cmc = 4; }, sun);
    await handCard(sun).click(); await wait(page, 400);
    const t = await page.locator('#dialog-modal.open #dialog-title').textContent().catch(() => '');
    assert(/sunburst/i.test(t), 'casting a sunburst creature should ask how many colors were spent, got ' + t);
    await page.locator('#dialog-modal.open input').fill('2');
    await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); await wait(page, 400);
    await drain(); await wait(page, 400);
    const sc = await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); return c ? c.counters : null; }, sun);
    assert(sc && sc['+1/+1'] === 2, 'the 0/0 should survive with two +1/+1 counters, got ' + JSON.stringify(sc) + ' in ' + (await where(sun)));
    const ul = await inject('Test Unleashed', 'Creature — Ogre', "Unleash (You may have this creature enter with a +1/+1 counter on it. It can't block as long as it has a +1/+1 counter on it.)"); await wait(page, 300);
    await page.evaluate(u => { const c = Arena._state().players.me.zones.hand.find(x => x.uid === u); c.power = '2'; c.toughness = '2'; }, ul);
    await handCard(ul).click(); await wait(page, 400); await drain(); await wait(page, 400);
    const uc = await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); return c ? c.counters : null; }, ul);
    assert(uc && uc['+1/+1'] === 1, 'unleash should let it enter with a +1/+1 counter, got ' + JSON.stringify(uc));
    const pop = await inject('Test Populate', 'Sorcery', 'Create a 1/1 green Saproling creature token, then populate.'); await wait(page, 300);
    await handCard(pop).click(); await wait(page, 400); await drain(); await wait(page, 400);
    const saps = await page.evaluate(() => Arena._state().players.me.zones.battlefield.filter(c => c.isToken && /Saproling/.test(c.name)).length);
    assert(saps >= 2, 'populate should copy the Saproling, found ' + saps);
    await page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid) || (z[i].isToken && /Saproling/.test(z[i].name))) z.splice(i, 1); })); }, [sun, ul, pop]);
  });
  await r.step(page, 'Round 99: blitz asks how to cast it, gives haste, is sacrificed at the end step and draws a card; melee gets +1/+1 for the opponent attacked', async () => {
    await toMain();
    const b = await inject('Test Blitzer', 'Creature — Devil', 'Blitz {1}{R} (If you cast this spell for its blitz cost, it gains haste and "When this creature dies, draw a card." Sacrifice it at the beginning of the next end step.)'); await wait(page, 300);
    await page.evaluate(u => { const c = Arena._state().players.me.zones.hand.find(x => x.uid === u); c.power = '3'; c.toughness = '2'; }, b);
    await handCard(b).click(); await wait(page, 400);
    const t = await page.locator('#dialog-modal.open #dialog-title').textContent().catch(() => '');
    assert(/blitz/i.test(t), 'casting should ask whether to blitz, got ' + t);
    await page.locator('#dialog-modal.open select').selectOption('1');
    await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); await wait(page, 400);
    await settle(); await wait(page, 400);
    assert((await where(b)) === 'me:battlefield', 'the blitzed creature should be on the battlefield, it is in ' + (await where(b)));
    assert(await page.evaluate(u => Arena._types(u).creature && (Arena._state().players.me.zones.battlefield.find(x => x.uid === u).eotKws || []).includes('haste'), b), 'a blitzed creature should have haste');
    const hand0 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    await page.evaluate(() => Arena._phase('end', 'me')); await wait(page, 400); await settle(); await wait(page, 400); await settle();
    assert((await where(b)) === 'me:graveyard', 'at the end step a blitzed creature is sacrificed, it is in ' + (await where(b)));
    const hand1 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    assert(hand1 === hand0 + 1, `when a blitzed creature dies you draw a card: hand ${hand0} -> ${hand1}`);
    const m = await inject('Test Meleer', 'Creature — Human Knight', 'Melee (Whenever this creature attacks, it gets +1/+1 until end of turn for each opponent you attacked this combat.)'); await wait(page, 300);
    await page.evaluate(u => { const s = Arena._state(); const i = s.players.me.zones.hand.findIndex(x => x.uid === u); const c = s.players.me.zones.hand.splice(i, 1)[0]; c.power = '2'; c.toughness = '2'; s.players.me.zones.battlefield.push(c); s.attackers.set(u, 'p2'); Arena._attack([u], { [u]: 'p2' }, 'me'); }, m);
    await wait(page, 400); await settle(); await wait(page, 400);
    const pt = await page.evaluate(u => Arena._types(u).pt, m);
    assert(pt && pt.power === 3 && pt.toughness === 3, 'melee attacking one opponent should make it 3/3, got ' + JSON.stringify(pt));
    await page.evaluate(us => { const s = Arena._state(); s.attackers.clear(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); }, [b, m]);
  });
  await r.step(page, 'Round 98: venturing into the dungeon asks which dungeon, each room does its ability, and a branch asks which room is next', async () => {
    await toMain();
    const V = 'When this creature enters, venture into the dungeon. (Enter the first room or advance to the next room.)';
    const play = async (uid, dungeon, room) => {
      await handCard(uid).click(); await wait(page, 400);
      let idle = 0;
      for (let i = 0; i < 90; i++) {
        const sel = page.locator('#dialog-modal.open select');
        if (await sel.count()) { const t = await page.locator('#dialog-modal.open #dialog-title').textContent(); if (/Venture/.test(t) && dungeon) { await sel.selectOption(dungeon); dungeon = null; } else if (/next room/.test(t) && room != null) { await sel.selectOption(String(room)); room = null; } }
        const sc = page.locator('#scry-overlay.open [data-act="finishScry"]'); if (await sc.count()) { await sc.click(); await wait(page, 300); continue; }
        const d = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await d.count()) { await d.click(); await wait(page, 300); continue; }
        if (!(await page.evaluate(() => Arena._state().stack.length))) { if (++idle >= 6) break; } else idle = 0;
        await wait(page, 300);
      }
      await settle(); await wait(page, 300);
    };
    const a = await inject('Test Delver One', 'Creature — Dwarf', V); await wait(page, 300);
    await play(a, 'lost');
    const d1 = await page.evaluate(() => Arena._state().players.me.dungeon);
    assert(d1 && d1.id === 'lost' && d1.room === 0, 'the first venture should put you in the top room of the chosen dungeon, got ' + JSON.stringify(d1));
    const b = await inject('Test Delver Two', 'Creature — Dwarf', V); await wait(page, 300);
    await play(b, null, 1);
    const st = await page.evaluate(() => ({ d: Arena._state().players.me.dungeon, goblins: Arena._state().players.me.zones.battlefield.filter(c => c.isToken && c.name === 'Goblin').length }));
    assert(st.d && st.d.room === 1, 'the chosen next room should be Goblin Lair, got ' + JSON.stringify(st.d));
    assert(st.goblins === 1, 'Goblin Lair should create a Goblin token, found ' + st.goblins);
    const chip = await page.evaluate(() => [...document.querySelectorAll('.plate-chips *')].some(x => /Goblin Lair/.test(x.textContent)));
    assert(chip, 'the player plate should show the dungeon room');
    await page.evaluate(us => { const s = Arena._state(); s.players.me.dungeon = null; Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid) || (z[i].isToken && z[i].name === 'Goblin')) z.splice(i, 1); })); s.stack.length = 0; Arena.openTool('dice'); Arena.closeTool(); }, [a, b]);
  });
  await r.step(page, 'Round 97: costs inside an effect: sacrificing an artifact or creature draws, and with no land card to discard nothing is drawn', async () => {
    await toMain();
    const drain = async () => { for (let i = 0; i < 14; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const rock = await page.evaluate(() => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r97' + Math.floor(Math.random() * 1e7); c.name = 'Test Rock'; c.typeLine = 'Artifact'; c.oracle = c.oracleText = c.oracle_text = ''; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.tapped = false; c.owner = 'me'; c.row = 'back'; for (const k of ['attachedTo','faceDown','isToken','keywords','playUntil','ringBearer']) delete c[k]; s.players.me.zones.battlefield.push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; });
    // two choices, so the table has to ask which one
    const rock2 = await page.evaluate(() => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r97b' + Math.floor(Math.random() * 1e7); c.name = 'Test Rock Two'; c.typeLine = 'Artifact'; c.oracle = c.oracleText = c.oracle_text = ''; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.tapped = false; c.owner = 'me'; c.row = 'back'; for (const k of ['attachedTo','faceDown','isToken','keywords','playUntil','ringBearer']) delete c[k]; s.players.me.zones.battlefield.push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; });
    const sp = await inject('Test Either Draw', 'Sorcery', 'You may sacrifice an artifact or creature. If you do, draw two cards.'); await wait(page, 300);
    const h0 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    await handCard(sp).click(); await wait(page, 400);
    let picked = false;
    for (let i = 0; i < 25; i++) {
      if (await page.locator('#fx-picker.open').count()) { await page.locator(`#fx-picker.open .fx-pick[data-uid="${rock}"]`).click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); picked = true; break; }
      const d = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await d.count()) { await d.click(); await wait(page, 300); continue; }
      await wait(page, 200);
    }
    await drain();
    assert(picked, 'sacrificing an artifact or creature should ask which one');
    const st = await page.evaluate(u => ({ hand: Arena._state().players.me.zones.hand.length, rockGone: !Arena._state().players.me.zones.battlefield.some(c => c.uid === u) }), rock);
    assert(st.rockGone, 'the chosen artifact should be sacrificed');
    assert(st.hand === h0 - 1 + 2, `hand went ${h0} to ${st.hand}, wanted the spell gone and two cards drawn`);
    await page.evaluate(() => { const me = Arena._state().players.me; me.zones.library.push(...me.zones.hand.filter(c => /Land/.test(c.typeLine))); me.zones.hand = me.zones.hand.filter(c => !/Land/.test(c.typeLine)); Arena.openTool('dice'); Arena.closeTool(); });
    const sp2 = await inject('Test Land Loot', 'Sorcery', 'You may discard a land card. If you do, draw a card.'); await wait(page, 300);
    const h1 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    await handCard(sp2).click(); await wait(page, 400); await drain();
    const h2 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    assert(h2 === h1 - 1, `with no land card in hand nothing should be drawn: hand went ${h1} to ${h2}`);
    await page.evaluate(u => { const me = Arena._state().players.me; me.zones.battlefield = me.zones.battlefield.filter(c => c.uid !== u); }, rock2);
  });
  await r.step(page, 'Round 96: bargain asks what to sacrifice as you cast, and a bargained spell does its bigger effect', async () => {
    await toMain();
    const drain = async () => { for (let i = 0; i < 14; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const rock = await page.evaluate(() => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r96' + Math.floor(Math.random() * 1e7); c.name = 'Test Rock'; c.typeLine = 'Artifact'; c.oracle = c.oracleText = c.oracle_text = '{T}: Add {C}.'; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.tapped = false; c.owner = 'me'; c.row = 'back'; for (const k of ['attachedTo','faceDown','isToken','keywords','playUntil','ringBearer']) delete c[k]; s.players.me.zones.battlefield.push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; });
    const g = await inject('Test Bargain Gain', 'Sorcery', "Bargain\nYou gain 3 life. If this spell was bargained, you gain 6 life instead."); await wait(page, 300);
    const l0 = await page.evaluate(() => Arena._state().players.me.life);
    await handCard(g).click(); await wait(page, 400);
    for (let i = 0; i < 20 && !(await page.locator('#dialog-modal.open select').count()); i++) await wait(page, 150);
    assert(await page.locator('#dialog-modal.open select').count(), 'a bargain spell should ask whether to sacrifice something');
    await page.locator('#dialog-modal.open select').selectOption(rock); await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); await wait(page, 400); await drain();
    const st = await page.evaluate(u => ({ life: Arena._state().players.me.life, rockGone: !Arena._state().players.me.zones.battlefield.some(c => c.uid === u) }), rock);
    assert(st.rockGone, 'the sacrificed artifact should leave the battlefield');
    assert(st.life === l0 + 6, 'a bargained spell gains 6, life went ' + l0 + ' to ' + st.life);
    await page.evaluate(us => { const s = Arena._state(); s.players.me.life = 20; Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); s.stack.length = 0; Arena.openTool('dice'); Arena.closeTool(); }, [rock, g]);
  });
  await r.step(page, 'Round 95: the Ring tempts you asks for a Ring-bearer, bigger creatures cannot block it, and at level 2 it loots when it attacks', async () => {
    await toMain();
    const drain = async () => { for (let i = 0; i < 14; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const mk = (seat, name, tl, oracle, pw) => page.evaluate(([st, n, t, o, p]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r95' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = p; c.toughness = p; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 3; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil','ringBearer']) delete c[k]; s.players[st].zones.battlefield.push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [seat, name, tl, oracle, pw]);
    await page.evaluate(() => { const p = Arena._state().players.me; p.ring = 0; p.ringBearer = null; });
    const hob = await mk('me', 'Test Hobbit', 'Creature — Halfling', '', 1);
    const ranger = await mk('me', 'Test Ranger', 'Creature — Human', '', 3);
    const ogre = await mk('p2', 'Test Ogre', 'Creature — Ogre', '', 4);
    const used = [hob, ranger, ogre];
    const tempt = async () => {
      const t = await inject('Test Tempter', 'Sorcery', 'The Ring tempts you.'); used.push(t); await wait(page, 300);
      await handCard(t).click(); await wait(page, 500);
      for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 150);
      assert(await page.locator('#fx-picker.open').count(), 'the Ring tempting you should ask which creature is your Ring-bearer');
      await page.locator(`#fx-picker.open .fx-pick[data-uid="${hob}"]`).click(); await wait(page, 150);
      await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); await drain();
    };
    await tempt();
    const st = await page.evaluate(() => { const p = Arena._state().players.me; return { ring: p.ring, rb: p.ringBearer }; });
    assert(st.ring === 1 && st.rb === hob, 'after one temptation the Ring is at 1 with the chosen Ring-bearer, got ' + JSON.stringify(st));
    assert(await page.locator('.plate[data-seat="me"] .pchip', { hasText: 'Ring 1' }).count(), 'your plate should show Ring 1');
    const cb = await page.evaluate(([b, a]) => Arena._canBlock(b, a), [ogre, hob]);
    assert(cb !== true, 'a creature with greater power should not be able to block the Ring-bearer');
    await tempt();
    const before = await page.evaluate(() => { const p = Arena._state().players.me; return p.zones.graveyard.length; });
    await page.evaluate(([u]) => { Arena._state().activeSeat = 'me'; Arena._attack([u], { [u]: 'p2' }, 'me'); }, [hob]); await wait(page, 600); await drain();
    for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 150);
    assert(await page.locator('#fx-picker.open').count(), 'at Ring level 2, attacking with the Ring-bearer draws then asks you to discard');
    await page.locator('#fx-picker.open .fx-pick').first().click(); await wait(page, 150);
    await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); await drain();
    const after = await page.evaluate(() => Arena._state().players.me.zones.graveyard.length);
    assert(after === before + 1, 'the loot discards one card, graveyard went ' + before + ' to ' + after);
    await page.evaluate(us => { const s = Arena._state(); s.players.me.ring = 0; s.players.me.ringBearer = null; s.attackers && s.attackers.clear && s.attackers.clear(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); s.stack.length = 0; Arena.openTool('dice'); Arena.closeTool(); }, used);
  });
  await r.step(page, 'Round 94: two-half cards: Wear // Tear casts one half or both fused, Dawn casts from the graveyard by aftermath, and an adventure exiles then casts the creature', async () => {
    await toMain();
    const drain = async () => { for (let i = 0; i < 14; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const mk = (seat, name, tl, oracle, pw) => page.evaluate(([st, n, t, o, p]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r94' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = p; c.toughness = p; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 3; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil']) delete c[k]; s.players[st].zones.battlefield.push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [seat, name, tl, oracle, pw]);
    const two = async (name, tl, oracle, cost, pw) => { const u = await inject(name, tl, oracle); await page.evaluate(([x, c, p]) => { const k = Arena._state().players.me.zones.hand.find(y => y.uid === x); k.manaCost = c; k.cmc = 3; if (p != null) { k.power = p; k.toughness = p; } }, [u, cost, pw]); await wait(page, 300); return u; };
    const choose = async (val) => { for (let i = 0; i < 20 && !(await page.locator('#dialog-modal.open select').count()); i++) await wait(page, 150); await page.locator('#dialog-modal.open select').selectOption(val); await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); await wait(page, 400); };
    const target = async (u) => { for (let i = 0; i < 20 && !(await page.evaluate(() => !!Arena._state().mode2)); i++) await wait(page, 150); await page.locator(`.card[data-uid="${u}"]`).first().click(); await wait(page, 300); };
    const zone = (u) => page.evaluate(x => { for (const [k, p] of Object.entries(Arena._state().players)) for (const [z, a] of Object.entries(p.zones)) if (a.some(c => c.uid === x)) return (k === 'me' ? 'me' : 'opp') + ':' + z; return null; }, u);
    const wearTear = "Destroy target artifact.\nFuse (You may cast one or both halves of this card from your hand.)\n//\nDestroy target enchantment.\nFuse (You may cast one or both halves of this card from your hand.)";
    const art = await mk('p2', 'Test Rock', 'Artifact', '{T}: Add {C}.', null);
    const ench = await mk('p2', 'Test Field', 'Enchantment', 'Creatures you control get +1/+1.', null);
    const wt = await two('Wear // Tear', 'Instant // Instant', wearTear, '{1}{R} // {W}');
    await handCard(wt).click(); await wait(page, 400);
    const labels = await page.locator('#dialog-modal.open select option').allTextContents();
    assert(labels.some(t => /fused/i.test(t)), 'a fuse card should offer both halves fused, options were ' + labels.join(' | '));
    await choose('fused'); await target(art); await target(ench); await drain();
    assert((await zone(art)) === 'opp:graveyard' && (await zone(ench)) === 'opp:graveyard', 'fused Wear // Tear should destroy both the artifact and the enchantment, they are in ' + (await zone(art)) + ' and ' + (await zone(ench)));
    const squire = await mk('me', 'Test Squire', 'Creature — Human', '', 1);
    await page.evaluate(x => { const s = Arena._state(); const b = s.players.me.zones.battlefield; const c = b.splice(b.findIndex(y => y.uid === x), 1)[0]; s.players.me.zones.graveyard.push(c); }, squire);
    const dd = await two('Dusk // Dawn', 'Sorcery // Sorcery', "Destroy all creatures with power 3 or greater.\n//\nAftermath (Cast this spell only from your graveyard. Then exile it.)\nReturn all creature cards with power 2 or less from your graveyard to your hand.", '{2}{W}{W} // {3}{W}{W}');
    await page.evaluate(x => { const s = Arena._state(); const h = s.players.me.zones.hand; const c = h.splice(h.findIndex(y => y.uid === x), 1)[0]; s.players.me.zones.graveyard.push(c); Arena.openTool('dice'); Arena.closeTool(); }, dd); await wait(page, 300);
    await page.locator('.seat-me .pile-graveyard').first().click({ button: 'right' }); await wait(page, 300);
    await menuClick(page, 'Cast Dawn'); await wait(page, 500); await drain();
    assert((await zone(squire)) === 'me:hand', 'Dawn should return the power 1 creature to your hand, it is in ' + (await zone(squire)));
    assert((await zone(dd)) === 'me:exile', 'an aftermath half is exiled after it resolves, the card is in ' + (await zone(dd)));
    const adv = await two('Test Giant // Test Stomp', 'Creature — Giant // Instant — Adventure', "Trample\n//\nTest Stomp deals 2 damage to any target.", '{2}{R} // {1}{R}', 4);
    const before = await page.evaluate(o => Arena._state().players[o].life, 'p2');
    await handCard(adv).click(); await wait(page, 400); await choose('1');
    for (let i = 0; i < 20 && !(await page.evaluate(() => !!Arena._state().mode2)); i++) await wait(page, 150);
    await page.locator('.seat-opp .plate .plate-name').first().click(); await wait(page, 400); await drain();
    const after = await page.evaluate(o => Arena._state().players[o].life, 'p2');
    assert(after === before - 2, 'the adventure deals 2, life went ' + before + ' to ' + after);
    assert((await zone(adv)) === 'me:exile', 'after its adventure the card waits in exile, it is in ' + (await zone(adv)));
    await page.locator('.seat-me .pile-exile').first().click({ button: 'right' }); await wait(page, 300);
    await menuClick(page, 'Cast Test Giant'); await wait(page, 500); await drain();
    assert((await zone(adv)) === 'me:battlefield', 'the creature can then be cast from exile, it is in ' + (await zone(adv)));
    await page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => { p.life = 20; Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); }); }); s.stack.length = 0; Arena.openTool('dice'); Arena.closeTool(); }, [art, ench, wt, squire, dd, adv]);
  });
  await r.step(page, 'Round 93: start your engines! sets speed 1, an opponent losing life raises it once a turn, and max speed turns on at 4', async () => {
    await toMain();
    const drain = async () => { for (let i = 0; i < 14; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    await page.evaluate(() => { const p = Arena._state().players.me; p.speed = null; p.speedTurn = null; });
    const racer = await inject('Test Racer', 'Creature — Goblin', "Start your engines! (If you have no speed, it starts at 1.)\nMax speed — This creature gets +2/+0."); await wait(page, 300);
    await page.evaluate(u => { const c = Arena._state().players.me.zones.hand.find(x => x.uid === u); c.power = 1; c.toughness = 1; }, racer);
    await handCard(racer).click(); await wait(page, 500); await drain();
    const sp = () => page.evaluate(() => Arena._state().players.me.speed);
    assert((await sp()) === 1, 'casting a start-your-engines creature sets speed 1, it is ' + (await sp()));
    const bolt = async () => { const b = await inject('Lightning Bolt', 'Instant', 'Lightning Bolt deals 3 damage to any target.'); await wait(page, 300); await handCard(b).click(); await wait(page, 500); await page.locator('.seat-opp .plate .plate-name').first().click(); await wait(page, 400); await drain(); return b; };
    const used = [racer];
    used.push(await bolt());
    assert((await sp()) === 2, 'the opponent losing life on your turn raises speed to 2, it is ' + (await sp()));
    used.push(await bolt());
    assert((await sp()) === 2, 'speed rises only once each turn, it is ' + (await sp()));
    for (let k = 0; k < 2; k++) { await page.evaluate(() => { Arena._state().players.me.speedTurn = null; }); used.push(await bolt()); }
    assert((await sp()) === 4, 'speed reaches 4, it is ' + (await sp()));
    const pw = await page.evaluate(u => (Arena._types(u).pt || {}).power, racer);
    assert(pw === 3, 'at max speed the creature gets +2/+0, its power is ' + pw);
    assert(await page.locator('.plate[data-seat="me"] .pchip', { hasText: 'Speed 4' }).count(), 'your plate should show Speed 4');
    await page.evaluate(us => { const s = Arena._state(); s.players.me.speed = null; s.players.me.speedTurn = null; Object.values(s.players).forEach(p => { p.life = 20; Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); }); }); s.stack.length = 0; Arena.openTool('dice'); Arena.closeTool(); }, used);
  });
  await r.step(page, 'Round 92: station puts charge counters equal to the tapped creature\'s power on a Spacecraft, which becomes a flying creature at 7', async () => {
    await toMain();
    const mk = (seat, name, tl, oracle, pw) => page.evaluate(([st, n, t, o, p]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r92' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = p; c.toughness = p; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 3; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil']) delete c[k]; s.players[st].zones.battlefield.push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [seat, name, tl, oracle, pw]);
    const drain = async () => { for (let i = 0; i < 14; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const station = async (ship, crew) => {
      await page.locator(`.seat-me .card[data-uid="${ship}"]`).first().click({ button: 'right' }); await wait(page, 300);
      await menuClick(page, 'Station'); await wait(page, 400);
      for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 150);
      assert(await page.locator('#fx-picker.open').count(), 'station should ask which creature to tap');
      await page.locator(`#fx-picker.open .fx-pick[data-uid="${crew}"]`).click(); await wait(page, 150);
      await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400);
      await drain();
    };
    const info = (u) => page.evaluate(x => { const c = Arena._state().players.me.zones.battlefield.find(y => y.uid === x); const t = Arena._types(x) || {}; return { charge: (c.counters || {}).charge || 0, creature: t.creature, flying: t.flying }; }, u);
    const ship = await mk('me', 'Test Spacecraft', 'Artifact — Spacecraft', "Station (Tap another creature you control: Put charge counters equal to its power on this Spacecraft. Station only as a sorcery. It's an artifact creature at 7+.)\nSTATION 7+\nFlying", 5);
    const b1 = await mk('me', 'Test Big Bear', 'Creature — Bear', '', 4);
    const b2 = await mk('me', 'Test Other Bear', 'Creature — Bear', '', 3);
    await station(ship, b1);
    const i1 = await info(ship);
    assert(i1.charge === 4 && !i1.creature && !i1.flying, 'one station with a 4-power creature: 4 charge counters, not a creature yet: ' + JSON.stringify(i1));
    assert(await page.evaluate(u => Arena._state().players.me.zones.battlefield.find(c => c.uid === u).tapped, b1), 'the creature used to station should be tapped');
    await station(ship, b2);
    const i2 = await info(ship);
    assert(i2.charge === 7 && i2.creature && i2.flying, 'at 7 charge counters the Spacecraft is a creature with flying: ' + JSON.stringify(i2));
    await page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); s.stack.length = 0; Arena.openTool('dice'); Arena.closeTool(); }, [ship, b1, b2]);
  });
  await r.step(page, "Round 83: Control Magic takes the creature it enchants, and it goes back when the Aura is destroyed", async () => {
    await toMain();
    const mk = (seat, name, tl, oracle) => page.evaluate(([st, n, t, o]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r83' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = /Creature/.test(t) ? 3 : null; c.toughness = /Creature/.test(t) ? 3 : null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 3; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil','borrowed']) delete c[k]; s.players[st].zones.battlefield.push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [seat, name, tl, oracle]);
    const choosingNow = () => page.evaluate(() => document.body.classList.contains('fx-choosing'));
    const waitChoose = async () => { for (let k = 0; k < 20; k++) { if (await choosingNow()) return true; await wait(page, 150); } return false; };
    const drain = async () => { for (let i = 0; i < 14; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const zoneOf = (u) => page.evaluate(x => { for (const [st, p] of Object.entries(Arena._state().players)) for (const [z, cs] of Object.entries(p.zones)) if (cs.some(c => c.uid === x)) return st + ':' + z; return null; }, u);
    const ox = await mk('p2', 'Test Stolen Ox', 'Creature — Ox', '');
    const cm = await inject('Control Magic', 'Enchantment — Aura', 'Enchant creature\nYou control enchanted creature.'); await wait(page, 300);
    await handCard(cm).click(); await wait(page, 400);
    assert(await waitChoose(), 'Control Magic should ask what to enchant');
    await page.locator(`.seat-opp .card[data-uid="${ox}"]`).first().click(); await wait(page, 400);
    await drain();
    assert((await zoneOf(cm)) === 'me:battlefield', 'Control Magic should be on the battlefield: ' + (await zoneOf(cm)));
    assert((await zoneOf(ox)) === 'me:battlefield', 'the enchanted creature should be under your control: ' + (await zoneOf(ox)));
    const att = await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(c => c.uid === u); return c && c.attachedTo; }, cm);
    assert(att === ox, 'Control Magic should stay attached to the creature: ' + att);
    // destroying the Aura sends the creature back
    const dis = await inject('Test Disenchant', 'Instant', 'Destroy target enchantment.'); await wait(page, 300);
    await handCard(dis).click(); await wait(page, 400);
    assert(await waitChoose(), 'the enchantment removal should ask for a target');
    await page.locator(`.card[data-uid="${cm}"]`).first().click(); await wait(page, 400);
    await drain();
    assert((await zoneOf(cm)) === 'me:graveyard', 'Control Magic should be destroyed: ' + (await zoneOf(cm)));
    assert((await zoneOf(ox)) === 'p2:battlefield', 'the creature should go back to its owner: ' + (await zoneOf(ox)));
    await page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); s.stack.length = 0; Arena.openTool('dice'); Arena.closeTool(); }, [ox, cm, dis]);
  });
  await r.step(page, "Round 82: bolster picks the creature with the least toughness; vanishing and fading sacrifice at upkeep when the counters run out", async () => {
    await toMain();
    const mk = (seat, name, tl, oracle, pt, counters) => page.evaluate(([st, n, t, o, p, cs]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r82' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = p ? p[0] : null; c.toughness = p ? p[1] : null; c.counters = cs || {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 2; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil']) delete c[k]; s.players[st].zones.battlefield.push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [seat, name, tl, oracle, pt, counters]);
    const drain = async () => { for (let i = 0; i < 14; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const zoneOf = (u) => page.evaluate(x => { for (const [st, p] of Object.entries(Arena._state().players)) for (const [z, cs] of Object.entries(p.zones)) if (cs.some(c => c.uid === x)) return st + ':' + z; return null; }, u);
    const plus = (u) => page.evaluate(x => { const c = Arena._state().players.me.zones.battlefield.find(c => c.uid === x); return c ? (c.counters['+1/+1'] || 0) : null; }, u);
    // only my creatures for bolster: a 3/3 and a 1/1
    const keep = await page.evaluate(() => { const b = Arena._state().players.me.zones.battlefield; const out = b.filter(c => /Creature/.test(c.typeLine || '')); out.forEach(c => b.splice(b.indexOf(c), 1)); Arena.openTool('dice'); Arena.closeTool(); return out; });
    const big = await mk('me', 'Test Big Ox', 'Creature — Ox', '', [3, 3]);
    const small = await mk('me', 'Test Small Mouse', 'Creature — Mouse', '', [1, 1]);
    const bo = await inject('Test Bolster', 'Sorcery', 'Bolster 2.'); await wait(page, 300);
    await handCard(bo).click(); await wait(page, 400); await drain();
    assert((await plus(small)) === 2 && (await plus(big)) === 0, 'bolster 2 should go on the 1/1: small ' + (await plus(small)) + ', big ' + (await plus(big)));
    // vanishing with one time counter left: the upkeep removes it, then a trigger sacrifices it
    const van = await mk('me', 'Test Vanisher', 'Creature — Spirit', 'Vanishing 3', [2, 2], { time: 1 });
    // fading with no fade counter left: the upkeep can't remove one, so it's sacrificed
    const fad = await mk('me', 'Test Fader', 'Creature — Beast', 'Fading 3', [2, 2], {});
    const fad2 = await mk('me', 'Test Fader Two', 'Creature — Beast', 'Fading 3', [2, 2], { fade: 2 });
    await page.evaluate(() => Arena._phase('upkeep', 'me')); await wait(page, 500); await drain(); await drain();
    assert((await zoneOf(van)) === 'me:graveyard', 'vanishing should sacrifice it when the last time counter goes: ' + (await zoneOf(van)));
    assert((await zoneOf(fad)) === 'me:graveyard', "fading should sacrifice it when it can't remove a fade counter: " + (await zoneOf(fad)));
    const f2 = await page.evaluate(x => { const c = Arena._state().players.me.zones.battlefield.find(c => c.uid === x); return c ? (c.counters.fade || 0) : -1; }, fad2);
    assert(f2 === 1, 'fading with two counters should keep it with one: ' + f2);
    await page.evaluate(([us, back]) => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); back.forEach(c => s.players.me.zones.battlefield.push(c)); s.stack.length = 0; Arena.openTool('dice'); Arena.closeTool(); }, [[big, small, bo, van, fad, fad2], keep]);
  });
  await r.step(page, "Round 81: Magma Spray exiles the creature it kills; a creature that explores takes a land or gets a counter", async () => {
    await toMain();
    const mk = (seat, name, tl, oracle) => page.evaluate(([st, n, t, o]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r81' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = /Creature/.test(t) ? 2 : null; c.toughness = /Creature/.test(t) ? 2 : null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 2; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil']) delete c[k]; s.players[st].zones.battlefield.push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [seat, name, tl, oracle]);
    const choosingNow = () => page.evaluate(() => document.body.classList.contains('fx-choosing'));
    const waitChoose = async () => { for (let k = 0; k < 20; k++) { if (await choosingNow()) return true; await wait(page, 150); } return false; };
    const drain = async () => { for (let i = 0; i < 14; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const pickOne = async (uid) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; await page.locator(`#fx-picker.open .fx-pick[data-uid="${uid}"]`).click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const zoneOf = (u) => page.evaluate(x => { for (const [st, p] of Object.entries(Arena._state().players)) for (const [z, cs] of Object.entries(p.zones)) if (cs.some(c => c.uid === x)) return st + ':' + z; return null; }, u);
    // Magma Spray: 2 damage kills the 2/2, and it goes to exile, not the graveyard
    const bear = await mk('p2', 'Test Spray Bear', 'Creature — Bear', '');
    const ms = await inject('Magma Spray', 'Instant', 'Magma Spray deals 2 damage to target creature. If that creature would die this turn, exile it instead.'); await wait(page, 300);
    await handCard(ms).click(); await wait(page, 400);
    assert(await waitChoose(), 'Magma Spray should ask for a target');
    await page.locator(`.seat-opp .card[data-uid="${bear}"]`).first().click(); await wait(page, 400);
    await drain();
    assert((await zoneOf(bear)) === 'p2:exile', 'the creature Magma Spray killed should be exiled: ' + (await zoneOf(bear)));
    // explore: a land on top goes to hand and no counter; a nonland gives a +1/+1 counter and can go to the graveyard
    const scout = await mk('me', 'Test Scout', 'Creature — Merfolk Scout', '');
    const tops = await page.evaluate(() => { const s = Arena._state(); const me = s.players.me; const mkc = (n, t, cmc) => { const c = JSON.parse(JSON.stringify(me.zones.library[0])); c.uid = 'r81t' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = ''; c.oracleText = ''; c.oracle_text = ''; c.faces = null; c.cmc = cmc; c.owner = 'me'; return c; }; const land = mkc('Test Explore Land', 'Basic Land — Forest', 0); const spell = mkc('Test Explore Spell', 'Sorcery', 3); me.zones.library.unshift(land); return { land: land.uid, spell: spell.uid, spellCard: spell }; });
    const ex1 = await inject('Test Explore', 'Sorcery', 'Target creature you control explores.'); await wait(page, 300);
    await handCard(ex1).click(); await wait(page, 400);
    assert(await waitChoose(), 'explore should ask for a creature you control');
    await page.locator(`.seat-me .card[data-uid="${scout}"]`).first().click(); await wait(page, 400);
    await drain();
    assert((await zoneOf(tops.land)) === 'me:hand', 'a land revealed by explore goes to your hand: ' + (await zoneOf(tops.land)));
    let cnt = await page.evaluate(u => (Arena._state().players.me.zones.battlefield.find(c => c.uid === u).counters['+1/+1'] || 0), scout);
    assert(cnt === 0, 'no counter when explore finds a land: ' + cnt);
    await page.evaluate(c => { Arena._state().players.me.zones.library.unshift(c); }, tops.spellCard);
    const ex2 = await inject('Test Explore', 'Sorcery', 'Target creature you control explores.'); await wait(page, 300);
    await handCard(ex2).click(); await wait(page, 400);
    assert(await waitChoose(), 'explore should ask for a creature you control the second time');
    await page.locator(`.seat-me .card[data-uid="${scout}"]`).first().click(); await wait(page, 400);
    for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200);
    assert(await pickOne(tops.spell), 'explore should offer to put the nonland card into the graveyard');
    await drain();
    cnt = await page.evaluate(u => (Arena._state().players.me.zones.battlefield.find(c => c.uid === u).counters['+1/+1'] || 0), scout);
    assert(cnt === 1, 'a nonland card gives the exploring creature a +1/+1 counter: ' + cnt);
    assert((await zoneOf(tops.spell)) === 'me:graveyard', 'the nonland card went to the graveyard as chosen: ' + (await zoneOf(tops.spell)));
    await page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); s.stack.length = 0; Arena.openTool('dice'); Arena.closeTool(); }, [bear, scout, tops.land, tops.spell, ms, ex1, ex2]);
  });
  await r.step(page, "Round 80: Strix Serenade counters a creature spell and its caster gets a Bird; Ocelot Pride makes a Cat after you gained life", async () => {
    await toMain();
    const mk = (seat, name, tl, oracle) => page.evaluate(([st, n, t, o]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r80' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = /Creature/.test(t) ? 2 : null; c.toughness = /Creature/.test(t) ? 2 : null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 2; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil']) delete c[k]; s.players[st].zones.battlefield.push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [seat, name, tl, oracle]);
    const choosingNow = () => page.evaluate(() => document.body.classList.contains('fx-choosing'));
    const legal = () => page.evaluate(() => { const m = Arena._state().mode2; return m && m.legal ? Array.from(m.legal) : []; });
    const waitChoose = async () => { for (let k = 0; k < 20; k++) { if (await choosingNow()) return true; await wait(page, 150); } return false; };
    const drain = async () => { for (let i = 0; i < 14; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const birds = () => page.evaluate(() => Arena._state().players.p2.zones.battlefield.filter(c => c.isToken && c.name === 'Bird').length);
    // the opponent's creature and sorcery spells on the stack: only the creature spell can be chosen
    const pushSpell = (n, t) => page.evaluate(([nm, tl]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r80sp' + Math.floor(Math.random() * 1e7); c.name = nm; c.typeLine = tl; c.oracle = ''; c.oracleText = ''; c.oracle_text = ''; c.faces = null; c.owner = 'p2'; c.cmc = 2; c.power = /Creature/.test(tl) ? 2 : null; c.toughness = /Creature/.test(tl) ? 2 : null; for (const k of ['attachedTo','faceDown','isToken','_orig']) delete c[k]; s.stack.push({ card: c, controller: 'p2' }); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [n, t]);
    const cre = await pushSpell('Test Opp Bear', 'Creature — Bear');
    const sor = await pushSpell('Test Opp Sorcery', 'Sorcery');
    const b0 = await birds();
    const ss = await inject('Strix Serenade', 'Instant', 'Counter target artifact, creature, or planeswalker spell. Its controller creates a 2/2 blue Bird creature token with flying.'); await wait(page, 300);
    await handCard(ss).click(); await wait(page, 400);
    assert(await waitChoose(), 'Strix Serenade should ask for a target');
    const l = await legal();
    assert(l.includes('c:' + cre) && !l.includes('c:' + sor), 'only the creature spell can be chosen: ' + JSON.stringify(l));
    await page.locator(`#stack-cards-container .card[data-uid="${cre}"]`).first().click(); await wait(page, 400);
    await drain();
    const where = await page.evaluate(u => { for (const [st, p] of Object.entries(Arena._state().players)) for (const [z, cs] of Object.entries(p.zones)) if (cs.some(c => c.uid === u)) return st + ':' + z; return Arena._state().stack.some(x => x.card.uid === u) ? 'stack' : null; }, cre);
    assert(where === 'p2:graveyard', 'the creature spell should be countered: ' + where);
    assert((await birds()) === b0 + 1, "the countered spell's controller gets a 2/2 Bird: " + b0 + ' -> ' + (await birds()));
    await page.evaluate(() => { const s = Arena._state(); s.stack.length = 0; Arena.openTool('dice'); Arena.closeTool(); });
    // Ocelot Pride: no Cat at the end step without life gained this turn, one Cat after you gained life
    const op = await mk('me', 'Ocelot Pride', 'Creature — Cat', "First strike, lifelink\nAt the beginning of your end step, if you gained life this turn, create a 1/1 white Cat creature token. Then if you have the city's blessing, for each token you control that entered this turn, create a token that's a copy of it.");
    const cats = () => page.evaluate(() => Arena._state().players.me.zones.battlefield.filter(c => c.isToken && c.name === 'Cat').length);
    const c0 = await cats();
    await page.evaluate(() => { Arena._state().players.me.gainTurn = -1; });
    await page.evaluate(() => Arena._phase('end', 'me')); await wait(page, 500); await drain();
    assert((await cats()) === c0, 'no Cat when you gained no life this turn: ' + c0 + ' -> ' + (await cats()));
    const gl = await inject('Test Healing', 'Instant', 'You gain 2 life.'); await wait(page, 300);
    await handCard(gl).click(); await wait(page, 400); await drain();
    await page.evaluate(() => Arena._phase('end', 'me')); await wait(page, 500); await drain();
    assert((await cats()) === c0 + 1, 'one Cat after you gained life this turn: ' + c0 + ' -> ' + (await cats()));
    await page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid) || (z[i].isToken && ['Cat', 'Bird'].includes(z[i].name))) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, [cre, sor, ss, op, gl]);
  });
  await r.step(page, "Round 73: Liliana's -9 leaves the opponent one permanent of each type", async () => {
    await toMain();
    const pickOne = async (uid) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; await page.locator(`#fx-picker.open .fx-pick[data-uid="${uid}"]`).click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const pickMany = async (uids) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; for (const u of uids) { await page.locator(`#fx-picker.open .fx-pick[data-uid="${u}"]`).click(); await wait(page, 120); } await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const mk = (zone, seat, name, tl, oracle, extra) => page.evaluate(([z, st, n, t, o, x]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r73' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 0; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil']) delete c[k]; Object.assign(c, x || {}); if (z === 'libtop') s.players[st].zones.library.unshift(c); else s.players[st].zones[z].push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [zone, seat, name, tl, oracle, extra]);
    const perm = (seat, name, tl, oracle, extra) => mk('battlefield', seat, name, tl, oracle, extra);
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const cast = async (name, tl, oracle) => { const u = await inject(name, tl, oracle); await wait(page, 300); await handCard(u).click(); await wait(page, 500); return u; };
    const zoneOf = (u) => page.evaluate(x => { for (const [st, p] of Object.entries(Arena._state().players)) for (const [z, cs] of Object.entries(p.zones)) if (cs.some(c => c.uid === x)) return st + ':' + z; return null; }, u);
    const answer = async (yes) => { for (let i = 0; i < 20; i++) { const d = page.locator('#dialog-modal.open'); if (await d.count()) { await page.locator(`#dialog-modal.open #dialog-foot ${yes ? '.arena-btn-primary' : '.arena-btn-ghost'}`).click(); await wait(page, 300); return true; } if (!(await page.evaluate(() => Arena._state().stack.length))) return false; await wait(page, 300); } return false; };
    const hand = () => page.evaluate(() => Arena._state().players.me.zones.hand.length);
    const life = (st) => page.evaluate(x => Arena._state().players[x].life, st);
    const choosingNow = () => page.evaluate(() => document.body.classList.contains('fx-choosing'));
    const keepBf = await page.evaluate(() => Arena._state().players.p2.zones.battlefield.map(c => c.uid));
    await page.evaluate(() => { const b = Arena._state().players.p2.zones.battlefield; b.splice(0, b.length); Arena.openTool('dice'); Arena.closeTool(); });
    const c1 = await perm('p2', 'Test Big Ogre', 'Creature — Ogre', '', { power: '5', toughness: '5', cmc: 5 });
    const c2 = await perm('p2', 'Test Small Rat', 'Creature — Rat', '', { power: '1', toughness: '1', cmc: 1 });
    const l1 = await perm('p2', 'Test Swamp A', 'Basic Land — Swamp', '');
    const l2 = await perm('p2', 'Test Swamp B', 'Basic Land — Swamp', '');
    const a1 = await perm('p2', 'Test Rock', 'Artifact', '', { cmc: 2 });
    const lili = await perm('me', 'Liliana, Dreadhorde General', 'Legendary Planeswalker — Liliana', "Whenever a creature you control dies, draw a card.\n+1: Create a 2/2 black Zombie creature token.\n\u22124: Each player sacrifices two creatures.\n\u22129: Each opponent chooses a permanent they control of each permanent type and sacrifices the rest.", { counters: { loyalty: 9 } });
    await toMain();
    await page.locator(`.seat-me .card[data-uid="${lili}"]`).click({ button: 'right' }); await wait(page, 250);
    const it = page.locator('#card-ctx-menu .ctx-item', { hasText: /Loyalty: [-−]9/ });   // the menu shortens long ability text
    assert(await it.count(), "Liliana's -9 should be in the menu");
    await it.first().click(); await wait(page, 400);
    await drain();
    const left = await page.evaluate(() => Arena._state().players.p2.zones.battlefield.map(c => c.uid));
    assert(left.length === 3 && left.includes(a1) && left.includes(c1) && (left.includes(l1) || left.includes(l2)), 'the opponent should keep one creature, one land and the artifact: ' + JSON.stringify(left) + ' ' + JSON.stringify({ c1, c2, l1, l2, a1 }));
    assert((await zoneOf(c2)) === 'p2:graveyard', 'the other creature is sacrificed: ' + (await zoneOf(c2)));
    await tidy([c1, c2, l1, l2, a1, lili]);
  });
  await r.step(page, 'Round 72: Strionic Resonator copies a trigger and Stifle counters one', async () => {
    await toMain();
    const pickOne = async (uid) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; await page.locator(`#fx-picker.open .fx-pick[data-uid="${uid}"]`).click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const pickMany = async (uids) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; for (const u of uids) { await page.locator(`#fx-picker.open .fx-pick[data-uid="${u}"]`).click(); await wait(page, 120); } await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const mk = (zone, seat, name, tl, oracle, extra) => page.evaluate(([z, st, n, t, o, x]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r72' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 0; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil']) delete c[k]; Object.assign(c, x || {}); if (z === 'libtop') s.players[st].zones.library.unshift(c); else s.players[st].zones[z].push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [zone, seat, name, tl, oracle, extra]);
    const perm = (seat, name, tl, oracle, extra) => mk('battlefield', seat, name, tl, oracle, extra);
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const cast = async (name, tl, oracle) => { const u = await inject(name, tl, oracle); await wait(page, 300); await handCard(u).click(); await wait(page, 500); return u; };
    const zoneOf = (u) => page.evaluate(x => { for (const [st, p] of Object.entries(Arena._state().players)) for (const [z, cs] of Object.entries(p.zones)) if (cs.some(c => c.uid === x)) return st + ':' + z; return null; }, u);
    const answer = async (yes) => { for (let i = 0; i < 20; i++) { const d = page.locator('#dialog-modal.open'); if (await d.count()) { await page.locator(`#dialog-modal.open #dialog-foot ${yes ? '.arena-btn-primary' : '.arena-btn-ghost'}`).click(); await wait(page, 300); return true; } if (!(await page.evaluate(() => Arena._state().stack.length))) return false; await wait(page, 300); } return false; };
    const hand = () => page.evaluate(() => Arena._state().players.me.zones.hand.length);
    const life = (st) => page.evaluate(x => Arena._state().players[x].life, st);
    const choosingNow = () => page.evaluate(() => document.body.classList.contains('fx-choosing'));
    const trigUid = () => page.evaluate(() => { const it = Arena._state().stack.find(s => s.trigger); return it ? it.card.uid : null; });
    const pickStack = async (u) => { for (let k = 0; k < 20; k++) { if (await choosingNow()) { await page.locator(`#stack-cards-container .card[data-uid="${u}"]`).first().click(); await wait(page, 400); return true; } const d = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await d.count()) { await d.click(); await wait(page, 250); continue; } await wait(page, 150); } return false; };
    // Strionic Resonator: the enters trigger resolves twice
    const res = await perm('me', 'Strionic Resonator', 'Artifact', '{2}, {T}: Copy target triggered ability you control. You may choose new targets for the copy.');
    const gain = await perm('me', 'Test Life Healer', 'Creature — Cleric', 'When Test Life Healer enters, you gain 3 life.', { power: '1', toughness: '1' });
    await toMain();
    const l0 = await life('me');
    await page.locator(`.seat-me .card[data-uid="${res}"]`).click({ button: 'right' }); await wait(page, 200);
    await page.evaluate(u => Arena._enter(u, 'me'), gain);
    let tu = null; for (let k = 0; k < 10 && !(tu = await trigUid()); k++) await wait(page, 60);
    const item = page.locator('#card-ctx-menu .ctx-item', { hasText: 'Copy target' });
    assert(tu && await item.count(), 'the trigger should be on the stack and Strionic Resonator should offer its ability: ' + tu);
    await item.first().click(); await wait(page, 250);
    await pickStack(tu);
    await drain();
    assert((await life('me')) === l0 + 6, `the trigger and its copy should each gain 3: life ${l0} -> ${await life('me')}`);
    const tapped = await page.evaluate(u => Arena._state().players.me.zones.battlefield.find(c => c.uid === u).tapped, res);
    assert(tapped === true, 'Strionic Resonator should be tapped after use');
    await tidy([res]);
    // Stifle: the trigger is countered, so no life
    const gain2 = await perm('me', 'Test Life Healer Two', 'Creature — Cleric', 'When Test Life Healer Two enters, you gain 3 life.', { power: '1', toughness: '1' });
    const stifle = await inject('Stifle', 'Instant', "Counter target activated or triggered ability. (Mana abilities can't be targeted.)"); await wait(page, 300);
    const l1 = await life('me');
    await page.evaluate(u => Arena._enter(u, 'me'), gain2);
    let tu2 = null; for (let k = 0; k < 10 && !(tu2 = await trigUid()); k++) await wait(page, 60);
    await handCard(stifle).click(); await wait(page, 200);
    await pickStack(tu2);
    await drain();
    assert((await life('me')) === l1, `Stifle should counter the trigger: life ${l1} -> ${await life('me')}`);
    assert((await zoneOf(stifle)) === 'me:graveyard', 'Stifle goes to the graveyard: ' + (await zoneOf(stifle)));
    await tidy([gain, gain2, stifle]);
  });
  await r.step(page, 'Round 71: changelings and Maskwood Nexus count as every creature type', async () => {
    await toMain();
    const pickOne = async (uid) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; await page.locator(`#fx-picker.open .fx-pick[data-uid="${uid}"]`).click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const pickMany = async (uids) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; for (const u of uids) { await page.locator(`#fx-picker.open .fx-pick[data-uid="${u}"]`).click(); await wait(page, 120); } await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const mk = (zone, seat, name, tl, oracle, extra) => page.evaluate(([z, st, n, t, o, x]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r71' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 0; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil']) delete c[k]; Object.assign(c, x || {}); if (z === 'libtop') s.players[st].zones.library.unshift(c); else s.players[st].zones[z].push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [zone, seat, name, tl, oracle, extra]);
    const perm = (seat, name, tl, oracle, extra) => mk('battlefield', seat, name, tl, oracle, extra);
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const cast = async (name, tl, oracle) => { const u = await inject(name, tl, oracle); await wait(page, 300); await handCard(u).click(); await wait(page, 500); return u; };
    const zoneOf = (u) => page.evaluate(x => { for (const [st, p] of Object.entries(Arena._state().players)) for (const [z, cs] of Object.entries(p.zones)) if (cs.some(c => c.uid === x)) return st + ':' + z; return null; }, u);
    const answer = async (yes) => { for (let i = 0; i < 20; i++) { const d = page.locator('#dialog-modal.open'); if (await d.count()) { await page.locator(`#dialog-modal.open #dialog-foot ${yes ? '.arena-btn-primary' : '.arena-btn-ghost'}`).click(); await wait(page, 300); return true; } if (!(await page.evaluate(() => Arena._state().stack.length))) return false; await wait(page, 300); } return false; };
    const hand = () => page.evaluate(() => Arena._state().players.me.zones.hand.length);
    const life = (st) => page.evaluate(x => Arena._state().players[x].life, st);
    const choosingNow = () => page.evaluate(() => document.body.classList.contains('fx-choosing'));
    const ptOf = (u) => page.evaluate(x => { const c = Arena._state().players.me.zones.battlefield.find(y => y.uid === x); const p = Arena._pt(c); return [Number(p.power), Number(p.toughness)]; }, u);
    const lord = await perm('me', 'Test Elf Lord', 'Creature — Elf', 'Other Elf creatures you control get +1/+1.', { power: '2', toughness: '2' });
    const ch = await perm('me', 'Test Changeling', 'Creature — Shapeshifter', 'Changeling (This card is every creature type.)', { power: '1', toughness: '1' });
    const bear = await perm('me', 'Test Plain Bear', 'Creature — Bear', '', { power: '2', toughness: '2' });
    await toMain();
    assert(JSON.stringify(await ptOf(ch)) === '[2,2]', 'a changeling is an Elf, so the Elf lord should pump it: ' + JSON.stringify(await ptOf(ch)));
    assert(JSON.stringify(await ptOf(bear)) === '[2,2]', 'a plain Bear is not an Elf: ' + JSON.stringify(await ptOf(bear)));
    const nexus = await perm('me', 'Maskwood Nexus', 'Artifact', "Creatures you control are every creature type. The same is true for creature spells you control and creature cards you own that aren't on the battlefield.");
    await toMain();
    assert(JSON.stringify(await ptOf(bear)) === '[3,3]', 'with Maskwood Nexus out, the Bear is an Elf too: ' + JSON.stringify(await ptOf(bear)));
    await tidy([nexus]); await toMain();
    assert(JSON.stringify(await ptOf(bear)) === '[2,2]', 'without Maskwood Nexus the Bear is only a Bear again: ' + JSON.stringify(await ptOf(bear)));
    // "whenever another Goblin you control enters" sees a changeling entering
    const gob = await perm('me', 'Test Goblin Watcher', 'Creature — Goblin', 'Whenever another Goblin you control enters, you gain 2 life.', { power: '1', toughness: '1' });
    const ch2 = await perm('me', 'Test Changeling Two', 'Creature — Shapeshifter', 'Changeling (This card is every creature type.)', { power: '1', toughness: '1' });
    const l0 = await life('me');
    await page.evaluate(u => Arena._enter(u, 'me'), ch2); await wait(page, 500); await drain();
    assert((await life('me')) === l0 + 2, `a changeling entering should count as another Goblin: life ${l0} -> ${await life('me')}`);
    await tidy([lord, ch, bear, gob, ch2]);
  });
  await r.step(page, 'Round 70: Skyclave Apparition exiles a small permanent and leaves a token for its owner', async () => {
    await toMain();
    const pickOne = async (uid) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; await page.locator(`#fx-picker.open .fx-pick[data-uid="${uid}"]`).click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const pickMany = async (uids) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; for (const u of uids) { await page.locator(`#fx-picker.open .fx-pick[data-uid="${u}"]`).click(); await wait(page, 120); } await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const mk = (zone, seat, name, tl, oracle, extra) => page.evaluate(([z, st, n, t, o, x]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r70' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 0; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil']) delete c[k]; Object.assign(c, x || {}); if (z === 'libtop') s.players[st].zones.library.unshift(c); else s.players[st].zones[z].push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [zone, seat, name, tl, oracle, extra]);
    const perm = (seat, name, tl, oracle, extra) => mk('battlefield', seat, name, tl, oracle, extra);
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const cast = async (name, tl, oracle) => { const u = await inject(name, tl, oracle); await wait(page, 300); await handCard(u).click(); await wait(page, 500); return u; };
    const zoneOf = (u) => page.evaluate(x => { for (const [st, p] of Object.entries(Arena._state().players)) for (const [z, cs] of Object.entries(p.zones)) if (cs.some(c => c.uid === x)) return st + ':' + z; return null; }, u);
    const answer = async (yes) => { for (let i = 0; i < 20; i++) { const d = page.locator('#dialog-modal.open'); if (await d.count()) { await page.locator(`#dialog-modal.open #dialog-foot ${yes ? '.arena-btn-primary' : '.arena-btn-ghost'}`).click(); await wait(page, 300); return true; } if (!(await page.evaluate(() => Arena._state().stack.length))) return false; await wait(page, 300); } return false; };
    const hand = () => page.evaluate(() => Arena._state().players.me.zones.hand.length);
    const life = (st) => page.evaluate(x => Arena._state().players[x].life, st);
    const choosingNow = () => page.evaluate(() => document.body.classList.contains('fx-choosing'));
    const drainT = async (tgt) => { for (let k = 0; k < 30; k++) { const d = page.locator('#dialog-modal.open'); if (await d.count()) { await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); await wait(page, 300); continue; } if (tgt && await choosingNow()) { await page.locator(tgt).first().click(); await wait(page, 400); continue; } if (!(await page.evaluate(() => Arena._state().stack.length)) && k > 3) break; await wait(page, 300); } await settle(); await wait(page, 400); };
    const big = await perm('p2', 'Test Five Drop', 'Creature — Giant', '', { power: '5', toughness: '5', cmc: 5 });
    const three = await perm('p2', 'Test Three Rock', 'Artifact', '', { cmc: 3 });
    const sky = await perm('me', 'Skyclave Apparition', 'Creature — Kor Spirit', "When this creature enters, exile up to one target nonland, nontoken permanent you don't control with mana value 4 or less.\nWhen this creature leaves the battlefield, the exiled card's owner creates an X/X blue Illusion creature token, where X is the mana value of the exiled card.", { power: '2', toughness: '2', cmc: 3 });
    await page.evaluate(u => Arena._enter(u, 'me'), sky); await wait(page, 500);
    for (let k = 0; k < 20 && !(await choosingNow()); k++) { const d = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await d.count()) await d.click(); await wait(page, 250); }
    const cands = await page.evaluate(([a, b]) => ({ a: !!document.querySelector(`.seat-opp .card.fx-cand[data-uid="${a}"], .seat-opp .card.targetable[data-uid="${a}"]`), b: !!document.querySelector(`.seat-opp .card.fx-cand[data-uid="${b}"], .seat-opp .card.targetable[data-uid="${b}"]`) }), [three, big]);
    await drainT(`.seat-opp .card[data-uid="${three}"]`);
    assert((await zoneOf(three)) === 'p2:exile', 'Skyclave Apparition should exile the mana value 3 permanent: ' + (await zoneOf(three)) + ' ' + JSON.stringify(cands));
    assert((await zoneOf(big)) === 'p2:battlefield', 'the mana value 5 creature is too big for Skyclave Apparition: ' + (await zoneOf(big)));
    const kill = await inject('Test Murder', 'Instant', 'Destroy target creature.'); await wait(page, 300);
    await handCard(kill).click(); await wait(page, 400);
    await drainT(`.seat-me .card[data-uid="${sky}"]`);
    await drainT(null);
    assert((await zoneOf(sky)) === 'me:graveyard', 'Skyclave Apparition should have died: ' + (await zoneOf(sky)));
    const ill = await page.evaluate(() => Arena._state().players.p2.zones.battlefield.filter(c => c.isToken && /Illusion/.test(c.typeLine || '')).map(c => [c.power, c.toughness]));
    assert(ill.length === 1 && String(ill[0][0]) === '3' && String(ill[0][1]) === '3', 'the exiled card\'s owner should get one 3/3 Illusion: ' + JSON.stringify(ill));
    assert((await zoneOf(three)) === 'p2:exile', 'the exiled card stays in exile: ' + (await zoneOf(three)));
    await page.evaluate(() => { const b = Arena._state().players.p2.zones.battlefield; for (let k = b.length - 1; k >= 0; k--) if (b[k].isToken && /Illusion/.test(b[k].typeLine || '')) b.splice(k, 1); });
    await tidy([big, three, sky, kill]);
  });
  await r.step(page, 'Round 69: Dark Confidant, exert, Torpor Orb, Chatterfang and a toughness search', async () => {
    await toMain();
    const pickOne = async (uid) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; await page.locator(`#fx-picker.open .fx-pick[data-uid="${uid}"]`).click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const pickMany = async (uids) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; for (const u of uids) { await page.locator(`#fx-picker.open .fx-pick[data-uid="${u}"]`).click(); await wait(page, 120); } await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const mk = (zone, seat, name, tl, oracle, extra) => page.evaluate(([z, st, n, t, o, x]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r69' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 0; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil']) delete c[k]; Object.assign(c, x || {}); if (z === 'libtop') s.players[st].zones.library.unshift(c); else s.players[st].zones[z].push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [zone, seat, name, tl, oracle, extra]);
    const perm = (seat, name, tl, oracle, extra) => mk('battlefield', seat, name, tl, oracle, extra);
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const cast = async (name, tl, oracle) => { const u = await inject(name, tl, oracle); await wait(page, 300); await handCard(u).click(); await wait(page, 500); return u; };
    const zoneOf = (u) => page.evaluate(x => { for (const [st, p] of Object.entries(Arena._state().players)) for (const [z, cs] of Object.entries(p.zones)) if (cs.some(c => c.uid === x)) return st + ':' + z; return null; }, u);
    const answer = async (yes) => { for (let i = 0; i < 20; i++) { const d = page.locator('#dialog-modal.open'); if (await d.count()) { await page.locator(`#dialog-modal.open #dialog-foot ${yes ? '.arena-btn-primary' : '.arena-btn-ghost'}`).click(); await wait(page, 300); return true; } if (!(await page.evaluate(() => Arena._state().stack.length))) return false; await wait(page, 300); } return false; };
    const hand = () => page.evaluate(() => Arena._state().players.me.zones.hand.length);
    const life = (st) => page.evaluate(x => Arena._state().players[x].life, st);
    const choosingNow = () => page.evaluate(() => document.body.classList.contains('fx-choosing'));
    // Dark Confidant: the top card goes to your hand and you lose life equal to its mana value
    const bob = await perm('me', 'Dark Confidant', 'Creature — Human Wizard', 'At the beginning of your upkeep, reveal the top card of your library and put that card into your hand. You lose life equal to its mana value.', { power: '2', toughness: '1' });
    const three = await mk('libtop', 'me', 'Test Three Drop', 'Creature — Bear', '', { power: '3', toughness: '3', cmc: 3 });
    const l0 = await life('me');
    await page.evaluate(() => Arena._phase('upkeep', 'me')); await wait(page, 500); await drain();
    assert((await zoneOf(three)) === 'me:hand', 'Dark Confidant should put the top card into your hand: ' + (await zoneOf(three)));
    assert((await life('me')) === l0 - 3, `Dark Confidant should cost life equal to the card's mana value: ${l0} -> ${await life('me')}`);
    await tidy([bob, three]); await toMain();
    // exert: asked as the creature attacks; yes deals the damage and the creature won't untap next time
    const dragon = await perm('me', 'Test Exert Dragon', 'Creature — Dragon', 'Flying\nYou may exert Test Exert Dragon as it attacks. When you do, it deals 4 damage to target non-Dragon creature an opponent controls.', { power: '4', toughness: '4' });
    const victim = await perm('p2', 'Test Exert Victim', 'Creature — Ogre', '', { power: '4', toughness: '4' });
    await page.evaluate(x => Arena._attack([x], { [x]: 'p2' }), dragon); await wait(page, 500);
    let asked = false;
    for (let k = 0; k < 30; k++) {
      const d = page.locator('#dialog-modal.open');
      if (await d.count()) { const t = await d.innerText(); if (/exert/i.test(t)) asked = true; await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); await wait(page, 300); continue; }
      if (await choosingNow()) { await page.locator(`.seat-opp .card[data-uid="${victim}"]`).first().click(); await wait(page, 400); continue; }
      if (!(await page.evaluate(() => Arena._state().stack.length)) && k > 4) break;
      await wait(page, 300);
    }
    await settle();
    assert(asked, 'attacking with an exert creature should ask whether to exert it');
    assert((await zoneOf(victim)) === 'p2:graveyard', 'the exerted dragon should deal 4 to the target: ' + (await zoneOf(victim)));
    const ex = await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); return c ? !!c._skipUntap : null; }, dragon);
    assert(ex === true, 'an exerted creature should not untap during the next untap step: ' + ex);
    await page.evaluate(() => { const s = Arena._state(); if (s.attackers && s.attackers.clear) s.attackers.clear(); });
    await tidy([dragon, victim]); await toMain();
    // Torpor Orb: a creature entering doesn't make its own enters trigger happen
    const orb = await perm('me', 'Torpor Orb', 'Artifact', "Creatures entering the battlefield don't cause abilities to trigger.");
    const drawer = await perm('me', 'Test Enter Drawer', 'Creature — Elf', 'When Test Enter Drawer enters, draw a card.', { power: '1', toughness: '1' });
    const h0 = await hand();
    await page.evaluate(u => Arena._enter(u, 'me'), drawer); await wait(page, 500); await drain();
    assert((await hand()) === h0, `with Torpor Orb out, the enters trigger should not happen: hand ${h0} -> ${await hand()}`);
    await tidy([orb]);
    const h1 = await hand();
    await page.evaluate(u => Arena._enter(u, 'me'), drawer); await wait(page, 500); await drain();
    assert((await hand()) === h1 + 1, `without Torpor Orb, the enters trigger should draw: hand ${h1} -> ${await hand()}`);
    await tidy([drawer]);
    // Chatterfang: two Soldiers come with two Squirrels
    const cf = await perm('me', 'Chatterfang, Squirrel General', 'Legendary Creature — Squirrel Warrior', 'Forestwalk\nIf one or more tokens would be created under your control, those tokens plus that many 1/1 green Squirrel creature tokens are created instead.', { power: '3', toughness: '3' });
    const sq0 = await page.evaluate(() => Arena._state().players.me.zones.battlefield.filter(c => c.isToken && /Squirrel/.test(c.typeLine || '')).length);
    await cast('Test Two Soldiers', 'Sorcery', 'Create two 1/1 white Soldier creature tokens.'); await drain();
    const toks = await page.evaluate(() => { const b = Arena._state().players.me.zones.battlefield; return { sq: b.filter(c => c.isToken && /Squirrel/.test(c.typeLine || '')).length, so: b.filter(c => c.isToken && /Soldier/.test(c.typeLine || '')).map(c => c.uid) }; });
    assert(toks.sq - sq0 === 2, `Chatterfang should add two Squirrels to the two Soldiers: ${toks.sq - sq0}`);
    await page.evaluate(() => { const s = Arena._state(); const b = s.players.me.zones.battlefield; for (let i = b.length - 1; i >= 0; i--) if (b[i].isToken && /Squirrel|Soldier/.test(b[i].typeLine || '')) b.splice(i, 1); });
    await tidy([cf]);
    // Recruiter of the Guard: the search offers only creatures with toughness 2 or less
    const small = await mk('library', 'me', 'Test Small Recruit', 'Creature — Human', '', { power: '1', toughness: '2' });
    const big = await mk('library', 'me', 'Test Big Recruit', 'Creature — Giant', '', { power: '5', toughness: '5' });
    const rec = await perm('me', 'Recruiter of the Guard', 'Creature — Human Soldier', 'When Recruiter of the Guard enters, you may search your library for a creature card with toughness 2 or less, reveal it, put it into your hand, then shuffle.', { power: '1', toughness: '1' });
    await page.evaluate(u => Arena._enter(u, 'me'), rec); await wait(page, 500);
    for (let k = 0; k < 20 && !(await page.locator('#fx-picker.open').count()); k++) { const d = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await d.count()) await d.click(); await wait(page, 250); }
    const offered = await page.evaluate(([a, b]) => ({ a: !!document.querySelector(`#fx-picker.open .fx-pick[data-uid="${a}"]`), b: !!document.querySelector(`#fx-picker.open .fx-pick[data-uid="${b}"]`) }), [small, big]);
    assert(offered.a && !offered.b, 'the search should offer the toughness 2 creature and not the toughness 5 one: ' + JSON.stringify(offered));
    await pickOne(small); await drain();
    assert((await zoneOf(small)) === 'me:hand', 'the chosen creature should go to your hand: ' + (await zoneOf(small)));
    await tidy([rec, small, big]);
  });
  await r.step(page, 'Round 68: Curses on players, and looking at or revealing the top card of a library', async () => {
    await toMain();
    const pickOne = async (uid) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; await page.locator(`#fx-picker.open .fx-pick[data-uid="${uid}"]`).click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const pickMany = async (uids) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; for (const u of uids) { await page.locator(`#fx-picker.open .fx-pick[data-uid="${u}"]`).click(); await wait(page, 120); } await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const mk = (zone, seat, name, tl, oracle, extra) => page.evaluate(([z, st, n, t, o, x]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r68' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 0; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil']) delete c[k]; Object.assign(c, x || {}); if (z === 'libtop') s.players[st].zones.library.unshift(c); else s.players[st].zones[z].push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [zone, seat, name, tl, oracle, extra]);
    const perm = (seat, name, tl, oracle, extra) => mk('battlefield', seat, name, tl, oracle, extra);
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const cast = async (name, tl, oracle) => { const u = await inject(name, tl, oracle); await wait(page, 300); await handCard(u).click(); await wait(page, 500); return u; };
    const zoneOf = (u) => page.evaluate(x => { for (const [st, p] of Object.entries(Arena._state().players)) for (const [z, cs] of Object.entries(p.zones)) if (cs.some(c => c.uid === x)) return st + ':' + z; return null; }, u);
    const answer = async (yes) => { for (let i = 0; i < 20; i++) { const d = page.locator('#dialog-modal.open'); if (await d.count()) { await page.locator(`#dialog-modal.open #dialog-foot ${yes ? '.arena-btn-primary' : '.arena-btn-ghost'}`).click(); await wait(page, 300); return true; } if (!(await page.evaluate(() => Arena._state().stack.length))) return false; await wait(page, 300); } return false; };
    const hand = () => page.evaluate(() => Arena._state().players.me.zones.hand.length);
    const life = (st) => page.evaluate(x => Arena._state().players[x].life, st);
    const pick = async (u) => { for (let k = 0; k < 10 && !(await choosing()); k++) await wait(page, 300); if (await choosing()) { await page.locator(`.card[data-uid="${u}"]`).first().click(); await wait(page, 400); } };
    // Answer whatever the stack asks next: a yes/no, a card picker, or a target on the table
    const walk = async (pickUid, targetUid) => { for (let i = 0; i < 30; i++) { const d = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await d.count()) { await d.click(); await wait(page, 300); continue; } if (await page.locator('#fx-picker.open').count()) { const it = page.locator(`#fx-picker.open .fx-pick[data-uid="${pickUid}"]`); if (await it.count()) await it.click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); continue; } if (await choosing()) { await page.locator(`.card[data-uid="${targetUid}"]`).first().click(); await wait(page, 400); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 300); };
    const counters = (u) => page.evaluate(x => { for (const p of Object.values(Arena._state().players)) { const c = p.zones.battlefield.find(y => y.uid === x); if (c) return (c.counters || {})['+1/+1'] || 0; } return -1; }, u);
    const fd = (u) => page.evaluate(x => { const c = Arena._state().players.me.zones.battlefield.find(y => y.uid === x); return c ? !!c.faceDown : null; }, u);
    const pw = async (u) => ((await page.evaluate(x => Arena._types(x), u)).pt || {}).power;
    const opp = async () => { await page.locator('.seat-opp .plate .plate-name').first().click(); await wait(page, 400); };
    // walk the stack: yes to every dialog, pick the given card in a picker, aim at the opponent when a target is asked for
    const walkOpp = async (pickUid) => { for (let i = 0; i < 40; i++) { const d = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await d.count()) { await d.click(); await wait(page, 300); continue; } if (await page.locator('#fx-picker.open').count()) { const it = page.locator(`#fx-picker.open .fx-pick[data-uid="${pickUid}"]`); if (await it.count()) await it.click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); continue; } if (await choosing()) { await opp(); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 300); };
    const exiled = (u) => page.evaluate(x => { const c = Arena._state().players.me.zones.exile.find(y => y.uid === x); return c ? { time: (c.counters || {}).time || 0, fd: !!c.faceDown, sus: !!c.suspended, fore: !!c.foretold, plot: c.plotted != null } : null; }, u);
    const libTop = () => page.evaluate(() => (Arena._state().players.me.zones.library[0] || {}).uid);
    const gold = () => page.evaluate(() => Arena._state().players.me.zones.battlefield.filter(c => /^Gold$/.test(c.name || '')).map(c => c.uid));
    // a Curse is cast on a player, and "whenever enchanted player is attacked" happens once per combat
    const curse = await inject('Curse of Opulence', 'Enchantment — Aura Curse', 'Enchant player\nWhenever enchanted player is attacked, create a Gold token.'); await wait(page, 300);
    await handCard(curse).click(); await wait(page, 500);
    for (let k = 0; k < 10 && !(await choosing()); k++) await wait(page, 300);
    await opp(); await drain();
    assert((await zoneOf(curse)) === 'me:battlefield', 'the Curse should resolve onto the battlefield: ' + (await zoneOf(curse)));
    assert((await page.evaluate(u => Arena._state().players.me.zones.battlefield.find(c => c.uid === u).enchantedPlayer, curse)) === 'p2', 'the Curse should be on the opponent');
    const g0 = (await gold()).length;
    const a1 = await perm('me', 'Test Curse Attacker', 'Creature — Soldier', '', { power: '1', toughness: '1' });
    const a2 = await perm('me', 'Test Curse Attacker', 'Creature — Soldier', '', { power: '1', toughness: '1' });
    await page.evaluate(([x, y]) => Arena._attack([x, y], { [x]: 'p2', [y]: 'p2' }), [a1, a2]); await wait(page, 500); await drain();
    assert((await gold()).length === g0 + 1, `attacking the cursed player with two creatures should make one Gold token (${g0} -> ${(await gold()).length})`);
    await tidy([curse, a1, a2, ...(await gold())]);
    // Curse of Verbosity: you draw when the cursed player is attacked
    const verb = await perm('me', 'Curse of Verbosity', 'Enchantment — Aura Curse', 'Enchant player\nWhenever enchanted player is attacked, you draw a card. Each opponent attacking that player does the same.', { enchantedPlayer: 'p2' });
    const a3 = await perm('me', 'Test Curse Attacker', 'Creature — Soldier', '', { power: '1', toughness: '1' });
    const h0 = await hand(), ho0 = await page.evaluate(() => Arena._state().players.p2.zones.hand.length);
    await page.evaluate(x => Arena._attack([x], { [x]: 'p2' }), a3); await wait(page, 500); await drain();
    assert((await hand()) === h0 + 1, `you should draw one card (${h0} -> ${await hand()})`);
    assert((await page.evaluate(() => Arena._state().players.p2.zones.hand.length)) === ho0, 'the cursed player draws nothing');
    await tidy([verb, a3]);
    // reveal the top card: a creature goes to your hand, anything else to your graveyard
    const REV = "Reveal the top card of your library. If it's a creature card, put it into your hand. Otherwise, put it into your graveyard.";
    const beast = await mk('libtop', 'me', 'Test Top Beast', 'Creature — Beast', '', { power: '3', toughness: '3' });
    await cast('Test Top Reveal', 'Sorcery', REV); await drain();
    assert((await zoneOf(beast)) === 'me:hand', 'a revealed creature card should go to your hand: ' + (await zoneOf(beast)));
    const rock = await mk('libtop', 'me', 'Test Top Rock', 'Artifact', '');
    await cast('Test Top Reveal', 'Sorcery', REV); await drain();
    assert((await zoneOf(rock)) === 'me:graveyard', 'a revealed noncreature card should go to your graveyard: ' + (await zoneOf(rock)));
    await tidy([beast, rock]);
    // look at the top card: you may put it into your graveyard (yes), or leave it (no)
    const PEEK = 'Look at the top card of your library. You may put that card into your graveyard.';
    const t1 = await mk('libtop', 'me', 'Test Top Card One', 'Sorcery', '');
    await cast('Test Top Peek', 'Sorcery', PEEK);
    assert(await answer(true), 'looking at the top card should ask whether to put it into your graveyard');
    await drain();
    assert((await zoneOf(t1)) === 'me:graveyard', 'saying yes should put it into your graveyard: ' + (await zoneOf(t1)));
    const t2 = await mk('libtop', 'me', 'Test Top Card Two', 'Sorcery', '');
    await cast('Test Top Peek', 'Sorcery', PEEK);
    assert(await answer(false), 'it should ask again for the next card');
    await drain();
    assert((await libTop()) === t2, 'saying no should leave it on top of your library');
    await tidy([t1, t2]);
    // look at the top card of the opponent's library: you see it, and it stays there
    const ot = await mk('libtop', 'p2', 'Test Opp Top', 'Instant', '');
    await cast('Test Peek', 'Sorcery', "Look at the top card of target player's library.");
    for (let k = 0; k < 10 && !(await choosing()); k++) await wait(page, 300);
    await opp();
    for (let k = 0; k < 20 && !(await page.locator('#fx-picker.open').count()); k++) await wait(page, 200);
    assert(await page.locator(`#fx-picker.open .fx-pick[data-uid="${ot}"]`).count(), 'the opponent\'s top card should be shown to you');
    await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); await drain();
    assert((await page.evaluate(() => (Arena._state().players.p2.zones.library[0] || {}).uid)) === ot, 'the card stays on top of their library');
    await tidy([ot]);
    await toMain();
  });
  await r.step(page, 'Round 67: buyback, madness, suspend, foretell and plot', async () => {
    await toMain();
    const pickOne = async (uid) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; await page.locator(`#fx-picker.open .fx-pick[data-uid="${uid}"]`).click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const pickMany = async (uids) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; for (const u of uids) { await page.locator(`#fx-picker.open .fx-pick[data-uid="${u}"]`).click(); await wait(page, 120); } await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const mk = (zone, seat, name, tl, oracle, extra) => page.evaluate(([z, st, n, t, o, x]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r67' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 0; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil']) delete c[k]; Object.assign(c, x || {}); if (z === 'libtop') s.players[st].zones.library.unshift(c); else s.players[st].zones[z].push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [zone, seat, name, tl, oracle, extra]);
    const perm = (seat, name, tl, oracle, extra) => mk('battlefield', seat, name, tl, oracle, extra);
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const cast = async (name, tl, oracle) => { const u = await inject(name, tl, oracle); await wait(page, 300); await handCard(u).click(); await wait(page, 500); return u; };
    const zoneOf = (u) => page.evaluate(x => { for (const [st, p] of Object.entries(Arena._state().players)) for (const [z, cs] of Object.entries(p.zones)) if (cs.some(c => c.uid === x)) return st + ':' + z; return null; }, u);
    const answer = async (yes) => { for (let i = 0; i < 20; i++) { const d = page.locator('#dialog-modal.open'); if (await d.count()) { await page.locator(`#dialog-modal.open #dialog-foot ${yes ? '.arena-btn-primary' : '.arena-btn-ghost'}`).click(); await wait(page, 300); return true; } if (!(await page.evaluate(() => Arena._state().stack.length))) return false; await wait(page, 300); } return false; };
    const hand = () => page.evaluate(() => Arena._state().players.me.zones.hand.length);
    const life = (st) => page.evaluate(x => Arena._state().players[x].life, st);
    const pick = async (u) => { for (let k = 0; k < 10 && !(await choosing()); k++) await wait(page, 300); if (await choosing()) { await page.locator(`.card[data-uid="${u}"]`).first().click(); await wait(page, 400); } };
    // Answer whatever the stack asks next: a yes/no, a card picker, or a target on the table
    const walk = async (pickUid, targetUid) => { for (let i = 0; i < 30; i++) { const d = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await d.count()) { await d.click(); await wait(page, 300); continue; } if (await page.locator('#fx-picker.open').count()) { const it = page.locator(`#fx-picker.open .fx-pick[data-uid="${pickUid}"]`); if (await it.count()) await it.click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); continue; } if (await choosing()) { await page.locator(`.card[data-uid="${targetUid}"]`).first().click(); await wait(page, 400); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 300); };
    const counters = (u) => page.evaluate(x => { for (const p of Object.values(Arena._state().players)) { const c = p.zones.battlefield.find(y => y.uid === x); if (c) return (c.counters || {})['+1/+1'] || 0; } return -1; }, u);
    const fd = (u) => page.evaluate(x => { const c = Arena._state().players.me.zones.battlefield.find(y => y.uid === x); return c ? !!c.faceDown : null; }, u);
    const pw = async (u) => ((await page.evaluate(x => Arena._types(x), u)).pt || {}).power;
    const opp = async () => { await page.locator('.seat-opp .plate .plate-name').first().click(); await wait(page, 400); };
    // walk the stack: yes to every dialog, pick the given card in a picker, aim at the opponent when a target is asked for
    const walkOpp = async (pickUid) => { for (let i = 0; i < 40; i++) { const d = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await d.count()) { await d.click(); await wait(page, 300); continue; } if (await page.locator('#fx-picker.open').count()) { const it = page.locator(`#fx-picker.open .fx-pick[data-uid="${pickUid}"]`); if (await it.count()) await it.click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); continue; } if (await choosing()) { await opp(); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 300); };
    const exiled = (u) => page.evaluate(x => { const c = Arena._state().players.me.zones.exile.find(y => y.uid === x); return c ? { time: (c.counters || {}).time || 0, fd: !!c.faceDown, sus: !!c.suspended, fore: !!c.foretold, plot: c.plotted != null } : null; }, u);
    // buyback: pay it and the spell comes back to your hand as it resolves
    const bear = await perm('p2', 'Test Bounced Bear', 'Creature — Bear', '', { power: '2', toughness: '2' });
    const bb = await inject('Test Buyback Bounce', 'Instant', "Buyback {3}\nReturn target creature to its owner's hand."); await wait(page, 300);
    await handCard(bb).click(); await wait(page, 500);
    await walk(null, bear);
    assert((await zoneOf(bear)) === 'p2:hand', 'the targeted creature should go back to its owner\'s hand: ' + (await zoneOf(bear)));
    assert((await zoneOf(bb)) === 'me:hand', 'with buyback paid, the spell should return to your hand: ' + (await zoneOf(bb)));
    await tidy([bear, bb]);
    // madness: discard it and you may cast it from exile for its madness cost
    const mad = await mk('hand', 'me', 'Test Mad Bolt', 'Instant', 'Test Mad Bolt deals 3 damage to any target.\nMadness {R}');
    const lm0 = await life('p2');
    await cast('Test Loot', 'Sorcery', 'Draw a card, then discard a card.');
    await walkOpp(mad);
    assert((await life('p2')) === lm0 - 3, `the madness cast should deal 3 to the opponent (${lm0} -> ${await life('p2')})`);
    assert((await zoneOf(mad)) === 'me:graveyard', 'after it resolves, the madness card goes to the graveyard: ' + (await zoneOf(mad)));
    await tidy([mad]);
    // suspend: exile it with time counters; when the last one comes off in your upkeep, cast it for free
    const sb = await mk('hand', 'me', 'Test Suspend Bolt', 'Sorcery', 'Suspend 1\u2014{R}\nTest Suspend Bolt deals 3 damage to any target.');
    await handCard(sb).click({ button: 'right' }); await wait(page, 300);
    await menuClick(page, 'Suspend 1'); await wait(page, 400);
    const se = await exiled(sb);
    assert(se && se.sus && se.time === 1, 'suspend 1 should exile it with one time counter: ' + JSON.stringify(se));
    const ls0 = await life('p2');
    await page.evaluate(() => Arena._phase('upkeep', 'me')); await wait(page, 500);
    await walkOpp(null);
    assert((await life('p2')) === ls0 - 3, `when the last time counter comes off it should be cast and deal 3 (${ls0} -> ${await life('p2')})`);
    assert((await zoneOf(sb)) === 'me:graveyard', 'the suspended sorcery goes to the graveyard after it resolves: ' + (await zoneOf(sb)));
    await tidy([sb]);
    await toMain();
    // foretell: exile it face down now, cast it on a later turn for its foretell cost
    const fb = await mk('hand', 'me', 'Test Foretold Bolt', 'Instant', 'Test Foretold Bolt deals 3 damage to any target.\nForetell {R}');
    await handCard(fb).click({ button: 'right' }); await wait(page, 300);
    await menuClick(page, 'Foretell'); await wait(page, 400);
    const fe = await exiled(fb);
    assert(fe && fe.fore && fe.fd, 'foretell should exile it face down: ' + JSON.stringify(fe));
    await page.evaluate(u => { const c = Arena._state().players.me.zones.exile.find(y => y.uid === u); c.foretold.turn -= 1; }, fb);
    const lf0 = await life('p2');
    await page.locator('.seat-me .pile-exile').first().click(); await wait(page, 500);
    await page.locator(`#zone-modal-body .card[data-uid="${fb}"]`).first().click({ button: 'right' }); await wait(page, 300);
    await menuClick(page, 'foretell cost'); await wait(page, 500);
    if (await page.locator('#zone-viewer.open').count()) { await page.keyboard.press('Escape'); await wait(page, 300); }
    await walkOpp(null);
    assert((await life('p2')) === lf0 - 3, `the foretold card cast on a later turn should deal 3 (${lf0} -> ${await life('p2')})`);
    await tidy([fb]);
    // plot: exile it now, cast it free as a sorcery on a later turn
    const pl = await mk('hand', 'me', 'Test Plotted Bolt', 'Sorcery', 'Test Plotted Bolt deals 3 damage to any target.\nPlot {1}{R}');
    await handCard(pl).click({ button: 'right' }); await wait(page, 300);
    await menuClick(page, 'Plot'); await wait(page, 400);
    const pe = await exiled(pl);
    assert(pe && pe.plot, 'plot should exile it: ' + JSON.stringify(pe));
    await page.evaluate(u => { const c = Arena._state().players.me.zones.exile.find(y => y.uid === u); c.plotted -= 1; }, pl);
    const lp0 = await life('p2');
    await page.locator('.seat-me .pile-exile').first().click(); await wait(page, 500);
    await page.locator(`#zone-modal-body .card[data-uid="${pl}"]`).first().click({ button: 'right' }); await wait(page, 300);
    await menuClick(page, 'plotted'); await wait(page, 500);
    if (await page.locator('#zone-viewer.open').count()) { await page.keyboard.press('Escape'); await wait(page, 300); }
    await walkOpp(null);
    assert((await life('p2')) === lp0 - 3, `the plotted card cast free on a later turn should deal 3 (${lp0} -> ${await life('p2')})`);
    await tidy([pl]);
    await toMain();
  });
  await r.step(page, 'Round 66: morph and megamorph, and damage that triggers the creature it hits', async () => {
    await toMain();
    const pickOne = async (uid) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; await page.locator(`#fx-picker.open .fx-pick[data-uid="${uid}"]`).click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const pickMany = async (uids) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; for (const u of uids) { await page.locator(`#fx-picker.open .fx-pick[data-uid="${u}"]`).click(); await wait(page, 120); } await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const mk = (zone, seat, name, tl, oracle, extra) => page.evaluate(([z, st, n, t, o, x]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r66' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 0; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil']) delete c[k]; Object.assign(c, x || {}); if (z === 'libtop') s.players[st].zones.library.unshift(c); else s.players[st].zones[z].push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [zone, seat, name, tl, oracle, extra]);
    const perm = (seat, name, tl, oracle, extra) => mk('battlefield', seat, name, tl, oracle, extra);
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const cast = async (name, tl, oracle) => { const u = await inject(name, tl, oracle); await wait(page, 300); await handCard(u).click(); await wait(page, 500); return u; };
    const zoneOf = (u) => page.evaluate(x => { for (const [st, p] of Object.entries(Arena._state().players)) for (const [z, cs] of Object.entries(p.zones)) if (cs.some(c => c.uid === x)) return st + ':' + z; return null; }, u);
    const answer = async (yes) => { for (let i = 0; i < 20; i++) { const d = page.locator('#dialog-modal.open'); if (await d.count()) { await page.locator(`#dialog-modal.open #dialog-foot ${yes ? '.arena-btn-primary' : '.arena-btn-ghost'}`).click(); await wait(page, 300); return true; } if (!(await page.evaluate(() => Arena._state().stack.length))) return false; await wait(page, 300); } return false; };
    const hand = () => page.evaluate(() => Arena._state().players.me.zones.hand.length);
    const life = (st) => page.evaluate(x => Arena._state().players[x].life, st);
    const pick = async (u) => { for (let k = 0; k < 10 && !(await choosing()); k++) await wait(page, 300); if (await choosing()) { await page.locator(`.card[data-uid="${u}"]`).first().click(); await wait(page, 400); } };
    // Answer whatever the stack asks next: a yes/no, a card picker, or a target on the table
    const walk = async (pickUid, targetUid) => { for (let i = 0; i < 30; i++) { const d = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await d.count()) { await d.click(); await wait(page, 300); continue; } if (await page.locator('#fx-picker.open').count()) { const it = page.locator(`#fx-picker.open .fx-pick[data-uid="${pickUid}"]`); if (await it.count()) await it.click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); continue; } if (await choosing()) { await page.locator(`.card[data-uid="${targetUid}"]`).first().click(); await wait(page, 400); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 300); };
    const counters = (u) => page.evaluate(x => { for (const p of Object.values(Arena._state().players)) { const c = p.zones.battlefield.find(y => y.uid === x); if (c) return (c.counters || {})['+1/+1'] || 0; } return -1; }, u);
    const fd = (u) => page.evaluate(x => { const c = Arena._state().players.me.zones.battlefield.find(y => y.uid === x); return c ? !!c.faceDown : null; }, u);
    const pw = async (u) => ((await page.evaluate(x => Arena._types(x), u)).pt || {}).power;
    // Spitemare: damage dealt to it is dealt again to any target
    const sm = await perm('me', 'Spitemare', 'Creature — Elemental', 'Whenever Spitemare is dealt damage, it deals that much damage to any target.', { power: '3', toughness: '3' });
    const l0 = await life('p2');
    await cast('Test Shock', 'Instant', 'Test Shock deals 2 damage to any target.');
    await pick(sm);
    for (let i = 0; i < 30; i++) { const d = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await d.count()) { await d.click(); await wait(page, 300); continue; } if (await choosing()) { await page.locator('.seat-opp .plate .plate-name').first().click(); await wait(page, 400); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); }
    await settle(); await wait(page, 300);
    assert((await life('p2')) === l0 - 2, `Spitemare took 2, so it should deal 2 to the opponent (${l0} -> ${await life('p2')})`);
    await tidy([sm]);
    // the trigger still happens when the damage kills it
    const pup = await perm('me', 'Test Spite Pup', 'Creature — Elemental', 'Whenever Test Spite Pup is dealt damage, it deals that much damage to any target.', { power: '1', toughness: '2' });
    const l1 = await life('p2');
    await cast('Test Shock', 'Instant', 'Test Shock deals 2 damage to any target.');
    await pick(pup);
    for (let i = 0; i < 30; i++) { const d = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await d.count()) { await d.click(); await wait(page, 300); continue; } if (await choosing()) { await page.locator('.seat-opp .plate .plate-name').first().click(); await wait(page, 400); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); }
    await settle(); await wait(page, 300);
    assert((await zoneOf(pup)) === 'me:graveyard', 'the 1/2 should die from 2 damage: ' + (await zoneOf(pup)));
    assert((await life('p2')) === l1 - 2, `its trigger should still deal 2 (${l1} -> ${await life('p2')})`);
    await tidy([pup]);
    // morph: cast face down as a 2/2 for {3}, then turn face up for its morph cost
    const mb = await mk('hand', 'me', 'Test Morph Beast', 'Creature — Beast', 'Morph {2}{G}\nWhen Test Morph Beast is turned face up, you gain 3 life.', { power: '4', toughness: '4' });
    await handCard(mb).click({ button: 'right' }); await wait(page, 300);
    await menuClick(page, 'Cast face down'); await wait(page, 500); await drain();
    assert((await zoneOf(mb)) === 'me:battlefield', 'the face-down spell should resolve onto the battlefield: ' + (await zoneOf(mb)));
    assert((await fd(mb)) === true, 'it should be face down');
    assert((await pw(mb)) === 2, 'a face-down creature is a 2/2: ' + (await pw(mb)));
    const lm = await life('me');
    await page.locator(`.card[data-uid="${mb}"]`).first().click({ button: 'right' }); await wait(page, 300);
    await menuClick(page, 'Turn face up'); await wait(page, 500); await drain();
    assert((await fd(mb)) === false, 'it should be face up now');
    assert((await pw(mb)) === 4, 'face up it is a 4/4 again: ' + (await pw(mb)));
    assert((await life('me')) === lm + 3, `"when it is turned face up" should gain 3 life (${lm} -> ${await life('me')})`);
    await tidy([mb]);
    // megamorph: a +1/+1 counter when it is turned face up
    const mg = await mk('hand', 'me', 'Test Megamorph Bear', 'Creature — Bear', 'Megamorph {1}{G}', { power: '2', toughness: '2' });
    await handCard(mg).click({ button: 'right' }); await wait(page, 300);
    await menuClick(page, 'Cast face down'); await wait(page, 500); await drain();
    await page.locator(`.card[data-uid="${mg}"]`).first().click({ button: 'right' }); await wait(page, 300);
    await menuClick(page, 'Turn face up'); await wait(page, 500); await drain();
    assert((await counters(mg)) === 1 && (await pw(mg)) === 3, `megamorph should add a +1/+1 counter (counters ${await counters(mg)}, power ${await pw(mg)})`);
    await tidy([mg]);
    await toMain();
  });
  await r.step(page, 'Round 65: soulshift, modular, bloodthirst, exploit, flanking, ascend and an Elf lord', async () => {
    await toMain();
    const pickOne = async (uid) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; await page.locator(`#fx-picker.open .fx-pick[data-uid="${uid}"]`).click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const pickMany = async (uids) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; for (const u of uids) { await page.locator(`#fx-picker.open .fx-pick[data-uid="${u}"]`).click(); await wait(page, 120); } await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const mk = (zone, seat, name, tl, oracle, extra) => page.evaluate(([z, st, n, t, o, x]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r65' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 0; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil']) delete c[k]; Object.assign(c, x || {}); if (z === 'libtop') s.players[st].zones.library.unshift(c); else s.players[st].zones[z].push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [zone, seat, name, tl, oracle, extra]);
    const perm = (seat, name, tl, oracle, extra) => mk('battlefield', seat, name, tl, oracle, extra);
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const cast = async (name, tl, oracle) => { const u = await inject(name, tl, oracle); await wait(page, 300); await handCard(u).click(); await wait(page, 500); return u; };
    const zoneOf = (u) => page.evaluate(x => { for (const [st, p] of Object.entries(Arena._state().players)) for (const [z, cs] of Object.entries(p.zones)) if (cs.some(c => c.uid === x)) return st + ':' + z; return null; }, u);
    const answer = async (yes) => { for (let i = 0; i < 20; i++) { const d = page.locator('#dialog-modal.open'); if (await d.count()) { await page.locator(`#dialog-modal.open #dialog-foot ${yes ? '.arena-btn-primary' : '.arena-btn-ghost'}`).click(); await wait(page, 300); return true; } if (!(await page.evaluate(() => Arena._state().stack.length))) return false; await wait(page, 300); } return false; };
    const hand = () => page.evaluate(() => Arena._state().players.me.zones.hand.length);
    const life = (st) => page.evaluate(x => Arena._state().players[x].life, st);
    const pick = async (u) => { for (let k = 0; k < 10 && !(await choosing()); k++) await wait(page, 300); if (await choosing()) { await page.locator(`.card[data-uid="${u}"]`).first().click(); await wait(page, 400); } };
    // Answer whatever the stack asks next: a yes/no, a card picker, or a target on the table
    const walk = async (pickUid, targetUid) => { for (let i = 0; i < 30; i++) { const d = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await d.count()) { await d.click(); await wait(page, 300); continue; } if (await page.locator('#fx-picker.open').count()) { const it = page.locator(`#fx-picker.open .fx-pick[data-uid="${pickUid}"]`); if (await it.count()) await it.click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); continue; } if (await choosing()) { await page.locator(`.card[data-uid="${targetUid}"]`).first().click(); await wait(page, 400); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 300); };
    const counters = (u) => page.evaluate(x => { for (const p of Object.values(Arena._state().players)) { const c = p.zones.battlefield.find(y => y.uid === x); if (c) return (c.counters || {})['+1/+1'] || 0; } return -1; }, u);
    // soulshift 3: when it dies, a Spirit card with mana value 3 or less comes back from your graveyard
    const lost = await mk('graveyard', 'me', 'Test Lost Spirit', 'Creature — Spirit', '', { power: '1', toughness: '1', cmc: 2 });
    const sh = await perm('me', 'Test Soulshifter', 'Creature — Spirit', 'Soulshift 3', { power: '1', toughness: '1', cmc: 5 });
    await cast('Test Murder', 'Instant', 'Destroy target creature.');
    await pick(sh); await walk(lost, null);
    assert((await zoneOf(lost)) === 'me:hand', 'soulshift should return the Spirit card to your hand: ' + (await zoneOf(lost)));
    await tidy([lost, sh]);
    // modular 2: enters with two +1/+1 counters, and they move to an artifact creature when it dies
    const drone = await perm('me', 'Test Modular Drone', 'Artifact Creature — Construct', 'Modular 2', { power: '1', toughness: '1' });
    await page.evaluate(u => Arena._enter(u, 'me'), drone); await wait(page, 400); await settle();
    assert((await counters(drone)) === 2, 'modular 2 should enter with two +1/+1 counters: ' + (await counters(drone)));
    const golem = await perm('me', 'Test Artifact Golem', 'Artifact Creature — Golem', '', { power: '2', toughness: '2' });
    await cast('Test Murder', 'Instant', 'Destroy target creature.');
    await pick(drone); await walk(null, golem);
    assert((await counters(golem)) === 2, 'the two counters should move onto the artifact creature: ' + (await counters(golem)));
    await tidy([drone, golem]);
    // bloodthirst 2: counters only if an opponent was dealt damage this turn
    await page.evaluate(() => { delete Arena._state().players.p2.dmgTurn; });
    const gh1 = await perm('me', 'Test Bloodthirster', 'Creature — Minotaur', 'Bloodthirst 2', { power: '3', toughness: '3' });
    await page.evaluate(u => Arena._enter(u, 'me'), gh1); await wait(page, 400);
    assert((await counters(gh1)) === 0, 'with no damage to an opponent, bloodthirst gives no counters: ' + (await counters(gh1)));
    await cast('Test Shock', 'Instant', 'Test Shock deals 2 damage to any target.');
    for (let k = 0; k < 10 && !(await choosing()); k++) await wait(page, 300);
    await page.locator('.seat-opp .plate .plate-name').first().click(); await wait(page, 300); await drain();
    const gh2 = await perm('me', 'Test Bloodthirster', 'Creature — Minotaur', 'Bloodthirst 2', { power: '3', toughness: '3' });
    await page.evaluate(u => Arena._enter(u, 'me'), gh2); await wait(page, 400);
    assert((await counters(gh2)) === 2, 'after damage to the opponent, bloodthirst 2 gives two counters: ' + (await counters(gh2)));
    await tidy([gh1, gh2]);
    // exploit: sacrifice a creature as it enters, then "when it exploits a creature" happens
    const fodder = await perm('me', 'Test Fodder', 'Creature — Goblin', '', { power: '1', toughness: '1' });
    const victim = await perm('p2', 'Test Exploit Victim', 'Creature — Ogre', '', { power: '3', toughness: '3' });
    const bu = await perm('me', 'Silumgar Butcher', 'Creature — Zombie Djinn', 'Exploit\nWhen Silumgar Butcher exploits a creature, target creature gets -3/-3 until end of turn.', { power: '3', toughness: '2' });
    await page.evaluate(u => Arena._enter(u, 'me'), bu); await wait(page, 500);
    await walk(fodder, victim);
    assert((await zoneOf(fodder)) === 'me:graveyard', 'exploit should sacrifice the creature you chose: ' + (await zoneOf(fodder)));
    assert((await zoneOf(victim)) === 'p2:graveyard', 'the exploit trigger should give the Ogre -3/-3: ' + (await zoneOf(victim)));
    await tidy([fodder, victim, bu]);
    // flanking: a blocker without flanking gets -1/-1, one with flanking doesn't
    const kn = await perm('me', 'Test Flanking Knight', 'Creature — Human Knight', 'Flanking', { power: '2', toughness: '2' });
    const b1 = await perm('p2', 'Test Flanked Bear', 'Creature — Bear', '', { power: '1', toughness: '1' });
    await page.evaluate(([a, b]) => Arena._blocks([a], [[b, a]]), [kn, b1]); await wait(page, 400); await drain();
    assert((await zoneOf(b1)) === 'p2:graveyard', 'flanking should give the 1/1 blocker -1/-1: ' + (await zoneOf(b1)));
    const b2 = await perm('p2', 'Test Flanking Blocker', 'Creature — Human Knight', 'Flanking', { power: '1', toughness: '1' });
    await page.evaluate(([a, b]) => Arena._blocks([a], [[b, a]]), [kn, b2]); await wait(page, 400); await drain();
    assert((await zoneOf(b2)) === 'p2:battlefield', 'a blocker with flanking gets nothing: ' + (await zoneOf(b2)));
    await tidy([kn, b1, b2]);
    // ascend: under ten permanents Secrets draws two; at ten you get the city's blessing and it draws three
    await page.evaluate(() => { Arena._state().players.me.blessed = false; });
    const SEC = "Ascend\nDraw two cards. If you have the city's blessing, draw three cards instead.";
    const bfn = () => page.evaluate(() => Arena._state().players.me.zones.battlefield.length);
    const fill = [];
    while ((await bfn()) > 9) { const u = await page.evaluate(() => { const bf = Arena._state().players.me.zones.battlefield; const c = bf.pop(); Arena._state().players.me.zones.library.unshift(c); return c.uid; }); fill.push(u); }
    const a0 = await hand();
    await cast('Secrets of the Golden City', 'Sorcery', SEC); await drain();
    assert((await hand()) === a0 + 2, `with fewer than ten permanents Secrets should draw two (hand ${a0} -> ${await hand()})`);
    const extra = []; while ((await bfn()) < 10) extra.push(await perm('me', 'Test Relic', 'Artifact', ''));
    const a1 = await hand();
    await cast('Secrets of the Golden City', 'Sorcery', SEC); await drain();
    assert(await page.evaluate(() => !!Arena._state().players.me.blessed), 'ten permanents and ascend should give you the city\'s blessing');
    assert((await hand()) === a1 + 3, `with the city's blessing Secrets should draw three (hand ${a1} -> ${await hand()})`);
    await tidy(extra); await page.evaluate(us => { const me = Arena._state().players.me; me.blessed = false; for (const u of us) { const i = me.zones.library.findIndex(c => c.uid === u); if (i >= 0) me.zones.battlefield.push(me.zones.library.splice(i, 1)[0]); } Arena.openTool('dice'); Arena.closeTool(); }, fill);
    // a creature-type lord written with the plural type
    const lord = await perm('me', 'Test Elf Lord', 'Creature — Elf Druid', 'Other Elves you control get +1/+1.', { power: '2', toughness: '2' });
    const elf = await perm('me', 'Test Elf', 'Creature — Elf Warrior', '', { power: '1', toughness: '1' });
    const ogre2 = await perm('me', 'Test Lordless Ogre', 'Creature — Ogre', '', { power: '1', toughness: '1' });
    const pw = async (u) => (await page.evaluate(x => Arena._types(x), u)).pt.power;
    assert((await pw(elf)) === 2 && (await pw(lord)) === 2 && (await pw(ogre2)) === 1, `the lord should pump only the other Elf: elf ${await pw(elf)}, lord ${await pw(lord)}, ogre ${await pw(ogre2)}`);
    await tidy([lord, elf, ogre2]);
    await toMain();
  });
  await r.step(page, 'Round 64: energy, Harnessed Lightning, a prevention shield, a coin flip and an extra turn', async () => {
    await toMain();
    const pickOne = async (uid) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; await page.locator(`#fx-picker.open .fx-pick[data-uid="${uid}"]`).click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const pickMany = async (uids) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; for (const u of uids) { await page.locator(`#fx-picker.open .fx-pick[data-uid="${u}"]`).click(); await wait(page, 120); } await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const mk = (zone, seat, name, tl, oracle, extra) => page.evaluate(([z, st, n, t, o, x]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r64' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 0; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil']) delete c[k]; Object.assign(c, x || {}); if (z === 'libtop') s.players[st].zones.library.unshift(c); else s.players[st].zones[z].push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [zone, seat, name, tl, oracle, extra]);
    const perm = (seat, name, tl, oracle, extra) => mk('battlefield', seat, name, tl, oracle, extra);
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const cast = async (name, tl, oracle) => { const u = await inject(name, tl, oracle); await wait(page, 300); await handCard(u).click(); await wait(page, 500); return u; };
    const zoneOf = (u) => page.evaluate(x => { for (const [st, p] of Object.entries(Arena._state().players)) for (const [z, cs] of Object.entries(p.zones)) if (cs.some(c => c.uid === x)) return st + ':' + z; return null; }, u);
    const answer = async (yes) => { for (let i = 0; i < 20; i++) { const d = page.locator('#dialog-modal.open'); if (await d.count()) { await page.locator(`#dialog-modal.open #dialog-foot ${yes ? '.arena-btn-primary' : '.arena-btn-ghost'}`).click(); await wait(page, 300); return true; } if (!(await page.evaluate(() => Arena._state().stack.length))) return false; await wait(page, 300); } return false; };
    const hand = () => page.evaluate(() => Arena._state().players.me.zones.hand.length);
    const life = (st) => page.evaluate(x => Arena._state().players[x].life, st);
    const pick = async (u) => { for (let k = 0; k < 10 && !(await choosing()); k++) await wait(page, 300); if (await choosing()) { await page.locator(`.card[data-uid="${u}"]`).first().click(); await wait(page, 400); } };
    // energy: you get {E}{E}
    const e0 = await page.evaluate(() => Arena._state().players.me.counters.energy || 0);
    await cast('Test Energy', 'Sorcery', 'You get {E}{E}.'); await drain();
    const e1 = await page.evaluate(() => Arena._state().players.me.counters.energy || 0);
    assert(e1 === e0 + 2, `you should get two energy (${e0} -> ${e1})`);
    // Harnessed Lightning: three more energy, pay it all, that much damage kills a 3/3
    const ogre = await perm('p2', 'Test Lightning Ogre', 'Creature — Ogre', '', { power: '3', toughness: '3' });
    await cast('Harnessed Lightning', 'Instant', 'Choose target creature. You get {E}{E}{E}, then you may pay any amount of {E}. Harnessed Lightning deals that much damage to that creature.');
    await pick(ogre);
    for (let k = 0; k < 20; k++) { const num = page.locator('#dialog-modal.open input[type="number"]'); if (await num.count()) { await num.fill('3'); await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); await wait(page, 400); break; } const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 300); }
    await drain();
    assert((await zoneOf(ogre)) === 'p2:graveyard', 'Harnessed Lightning paying 3 energy should kill the 3/3: ' + (await zoneOf(ogre)));
    const e2 = await page.evaluate(() => Arena._state().players.me.counters.energy || 0);
    assert(e2 === e1, `three energy in and three paid should leave ${e1}, it is ${e2}`);
    await tidy([ogre]);
    // a prevention shield: the next 3 damage to the bear this turn is prevented
    const bear = await perm('me', 'Test Shield Bear', 'Creature — Bear', '', { power: '2', toughness: '2' });
    await cast('Test Shield', 'Instant', 'Prevent the next 3 damage that would be dealt to any target this turn.');
    await pick(bear); await drain();
    await cast('Test Shock', 'Instant', 'Test Shock deals 2 damage to any target.');
    await pick(bear); await drain();
    const d1 = await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); return c ? c.damage || 0 : -1; }, bear);
    assert(d1 === 0, 'the shield should prevent all 2 damage: ' + d1);
    await cast('Test Shock', 'Instant', 'Test Shock deals 2 damage to any target.');
    await pick(bear); await drain();
    const d2 = await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); return c ? c.damage || 0 : -1; }, bear);
    assert(d2 === 1, 'the shield had 1 left, so the bear should take 1: ' + d2);
    await tidy([bear]);
    // a coin flip: exactly one of the two results happens
    const coin = await inject('Test Coin', 'Sorcery', 'Flip a coin. If you win the flip, draw two cards. If you lose the flip, you lose 2 life.'); await wait(page, 300);
    const h0 = await hand(), l0 = await life('me');
    await handCard(coin).click(); await wait(page, 500); await drain();
    const h1 = await hand(), l1 = await life('me');
    const won = h1 === h0 - 1 + 2 && l1 === l0, lost = h1 === h0 - 1 && l1 === l0 - 2;
    assert(won !== lost, `the flip should draw two or lose 2 life, not both or neither (hand ${h0} -> ${h1}, life ${l0} -> ${l1})`);
    // an extra turn: ending the turn comes back to you, not the opponent
    const t0 = await page.evaluate(() => Arena._state().turn);
    await cast('Test Extra Turn', 'Sorcery', 'Take an extra turn after this one.'); await drain();
    assert((await page.evaluate(() => (Arena._state().extraTurns || []).slice())).includes('me'), 'the extra turn should be queued for you');
    await clickEndTurn(page); await wait(page, 1500);
    for (let k = 0; k < 40; k++) { const st = await page.evaluate(() => ({ a: Arena._state().activeSeat, t: Arena._state().turn, ph: Arena._state().phase })); if (st.a === 'me' && st.t > t0 && /main1|draw/.test(st.ph)) break; const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) await dlg.click(); await wait(page, 400); }
    const after = await page.evaluate(() => ({ a: Arena._state().activeSeat, t: Arena._state().turn }));
    assert(after.a === 'me' && after.t === t0 + 1, 'the next turn should be your extra turn: ' + JSON.stringify(after) + ' from turn ' + t0);
    await page.evaluate(() => Arena._phase('main1', 'me')); await wait(page, 400);
    await toMain();
  });
  await r.step(page, 'Round 63: Banishing Light and Oblivion Ring', async () => {
    await toMain();
    const pickOne = async (uid) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; await page.locator(`#fx-picker.open .fx-pick[data-uid="${uid}"]`).click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const pickMany = async (uids) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; for (const u of uids) { await page.locator(`#fx-picker.open .fx-pick[data-uid="${u}"]`).click(); await wait(page, 120); } await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const mk = (zone, seat, name, tl, oracle, extra) => page.evaluate(([z, st, n, t, o, x]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r63' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 0; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil']) delete c[k]; Object.assign(c, x || {}); if (z === 'libtop') s.players[st].zones.library.unshift(c); else s.players[st].zones[z].push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [zone, seat, name, tl, oracle, extra]);
    const perm = (seat, name, tl, oracle, extra) => mk('battlefield', seat, name, tl, oracle, extra);
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const cast = async (name, tl, oracle) => { const u = await inject(name, tl, oracle); await wait(page, 300); await handCard(u).click(); await wait(page, 500); return u; };
    const zoneOf = (u) => page.evaluate(x => { for (const [st, p] of Object.entries(Arena._state().players)) for (const [z, cs] of Object.entries(p.zones)) if (cs.some(c => c.uid === x)) return st + ':' + z; return null; }, u);
    const answer = async (yes) => { for (let i = 0; i < 20; i++) { const d = page.locator('#dialog-modal.open'); if (await d.count()) { await page.locator(`#dialog-modal.open #dialog-foot ${yes ? '.arena-btn-primary' : '.arena-btn-ghost'}`).click(); await wait(page, 300); return true; } if (!(await page.evaluate(() => Arena._state().stack.length))) return false; await wait(page, 300); } return false; };
    const hand = () => page.evaluate(() => Arena._state().players.me.zones.hand.length);
    const life = (st) => page.evaluate(x => Arena._state().players[x].life, st);
    const pick = async (u) => { for (let k = 0; k < 10 && !(await choosing()); k++) await wait(page, 300); if (await choosing()) { await page.locator(`.card[data-uid="${u}"]`).first().click(); await wait(page, 400); } };
    // Banishing Light: the creature is exiled until Banishing Light leaves, then comes back under its owner's control
    const bv = await perm('p2', 'Test Banished Ogre', 'Creature — Ogre', '', { power: '3', toughness: '3' });
    const bl = await perm('me', 'Banishing Light', 'Enchantment', "When Banishing Light enters, exile target nonland permanent an opponent controls until Banishing Light leaves the battlefield.");
    await page.evaluate(u => Arena._enter(u, 'me'), bl); await wait(page, 500);
    await pick(bv); await drain();
    assert((await zoneOf(bv)) === 'p2:exile', 'Banishing Light should exile the Ogre: ' + (await zoneOf(bv)));
    await cast('Test Disenchant', 'Instant', 'Destroy target enchantment.');
    await pick(bl); await drain(); await wait(page, 400);
    assert((await zoneOf(bv)) === 'p2:battlefield', 'the Ogre should return when Banishing Light leaves: ' + (await zoneOf(bv)));
    await tidy([bv, bl]);
    // Oblivion Ring: the exiled card comes back through its leave trigger
    const ov = await perm('p2', 'Test Ringed Relic', 'Artifact', '');
    const orr = await perm('me', 'Oblivion Ring', 'Enchantment', "When Oblivion Ring enters, exile another target nonland permanent.\nWhen Oblivion Ring leaves the battlefield, return the exiled card to the battlefield under its owner's control.");
    await page.evaluate(u => Arena._enter(u, 'me'), orr); await wait(page, 500);
    await pick(ov); await drain();
    assert((await zoneOf(ov)) === 'p2:exile', 'Oblivion Ring should exile the relic: ' + (await zoneOf(ov)));
    await cast('Test Disenchant', 'Instant', 'Destroy target enchantment.');
    await pick(orr); await drain(); await drain();
    assert((await zoneOf(ov)) === 'p2:battlefield', 'the relic should return when Oblivion Ring leaves: ' + (await zoneOf(ov)));
    await tidy([ov, orr]);
    await toMain();
  });
  await r.step(page, 'Round 62: earthbend, Kardur, Padeem, Ozolith, Last March of the Ents and Reflections of Littjara', async () => {
    await toMain();
    const pickOne = async (uid) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; await page.locator(`#fx-picker.open .fx-pick[data-uid="${uid}"]`).click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const pickMany = async (uids) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; for (const u of uids) { await page.locator(`#fx-picker.open .fx-pick[data-uid="${u}"]`).click(); await wait(page, 120); } await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const mk = (zone, seat, name, tl, oracle, extra) => page.evaluate(([z, st, n, t, o, x]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r62' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 0; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil']) delete c[k]; Object.assign(c, x || {}); if (z === 'libtop') s.players[st].zones.library.unshift(c); else s.players[st].zones[z].push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [zone, seat, name, tl, oracle, extra]);
    const perm = (seat, name, tl, oracle, extra) => mk('battlefield', seat, name, tl, oracle, extra);
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const cast = async (name, tl, oracle) => { const u = await inject(name, tl, oracle); await wait(page, 300); await handCard(u).click(); await wait(page, 500); return u; };
    const zoneOf = (u) => page.evaluate(x => { for (const [st, p] of Object.entries(Arena._state().players)) for (const [z, cs] of Object.entries(p.zones)) if (cs.some(c => c.uid === x)) return st + ':' + z; return null; }, u);
    const answer = async (yes) => { for (let i = 0; i < 20; i++) { const d = page.locator('#dialog-modal.open'); if (await d.count()) { await page.locator(`#dialog-modal.open #dialog-foot ${yes ? '.arena-btn-primary' : '.arena-btn-ghost'}`).click(); await wait(page, 300); return true; } if (!(await page.evaluate(() => Arena._state().stack.length))) return false; await wait(page, 300); } return false; };
    const hand = () => page.evaluate(() => Arena._state().players.me.zones.hand.length);
    const life = (st) => page.evaluate(x => Arena._state().players[x].life, st);
    const pick = async (u) => { for (let k = 0; k < 10 && !(await choosing()); k++) await wait(page, 300); if (await choosing()) { await page.locator(`.card[data-uid="${u}"]`).first().click(); await wait(page, 400); } };
    // earthbend 2: the land is a 2/2 creature, and it comes back tapped when it dies
    const land = await perm('me', 'Test Bend Forest', 'Basic Land — Forest', '({T}: Add {G}.)');
    await cast('Test Earthbend', 'Sorcery', 'Earthbend 2.');
    await pick(land); await drain();
    const bent = await page.evaluate(u => Arena._types(u), land);
    assert(bent && bent.creature && bent.land && bent.pt.power === 2 && bent.pt.toughness === 2, 'the land should be a 2/2 land creature: ' + JSON.stringify(bent && { c: bent.creature, l: bent.land, pt: bent.pt }));
    await cast('Test Murder', 'Instant', 'Destroy target creature.');
    await pick(land); await drain(); await wait(page, 400);
    const back = await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); return c ? { tapped: !!c.tapped, creature: Arena._types(u).creature } : null; }, land);
    assert(back && back.tapped && !back.creature, 'the earthbent land should return to the battlefield tapped, as a land only: ' + JSON.stringify(back));
    await tidy([land]);
    // Kardur: enters and goads the opponent's creatures; an attacking creature dying drains 1
    const ot = await perm('p2', 'Test Goad Target', 'Creature — Ogre', '', { power: '3', toughness: '3' });
    const kd = await perm('me', 'Kardur, Doomscourge', 'Legendary Creature — Demon Berserker', "When Kardur, Doomscourge enters, until your next turn, creatures your opponents control attack each combat if able and attack a player other than you if able.\nWhenever an attacking creature dies, each opponent loses 1 life and you gain 1 life.", { power: '4', toughness: '3' });
    await page.evaluate(u => Arena._enter(u, 'me'), kd); await wait(page, 400); await drain();
    const goaded = await page.evaluate(u => { const c = Arena._state().players.p2.zones.battlefield.find(x => x.uid === u); return !!(c && c.goaded && c.goaded.length); }, ot);
    assert(goaded, "Kardur should goad the opponent's creature");
    const atk = await perm('me', 'Test Kardur Attacker', 'Creature — Bear', '', { power: '2', toughness: '2' });
    await page.evaluate(u => Arena._state().attackers.set(u, 'p2'), atk);
    const ol = await life('p2'), ml = await life('me');
    await cast('Test Murder', 'Instant', 'Destroy target creature.');
    await pick(atk); await drain();
    assert((await life('p2')) === ol - 1 && (await life('me')) === ml + 1, `an attacking creature dying should drain 1 (${ol}/${ml} -> ${await life('p2')}/${await life('me')})`);
    await tidy([ot, kd, atk]);
    // Padeem: draws at upkeep only while you control the highest mana value artifact
    const pd = await perm('me', 'Padeem, Consul of Innovation', 'Legendary Creature — Vedalken Artificer', "Artifacts you control have hexproof.\nAt the beginning of your upkeep, if you control the artifact with the highest mana value or tied for the highest mana value, draw a card.", { power: '1', toughness: '4' });
    const ra = await perm('me', 'Test Padeem Relic', 'Artifact', '', { cmc: 3 });
    const rb = await perm('p2', 'Test Small Relic', 'Artifact', '', { cmc: 2 });
    const h0 = await hand();
    await page.evaluate(() => Arena._phase('upkeep', 'me')); await wait(page, 500); await drain();
    assert((await hand()) === h0 + 1, `Padeem should draw with the highest artifact (${h0} -> ${await hand()})`);
    const rc = await perm('p2', 'Test Big Relic', 'Artifact', '', { cmc: 6 });
    const h1 = await hand();
    await page.evaluate(() => Arena._phase('upkeep', 'me')); await wait(page, 500); await drain();
    assert((await hand()) === h1, `Padeem should not draw when an opponent has a bigger artifact (${h1} -> ${await hand()})`);
    await tidy([pd, ra, rb, rc]);
    // Ozolith: a +1/+1 counter on an artifact you control becomes two
    const oz = await perm('me', 'Ozolith, the Shattered Spire', 'Legendary Artifact', "If one or more +1/+1 counters would be put on an artifact or creature you control, that many plus one +1/+1 counters are put on it instead.\n{1}{G}, {T}: Put a +1/+1 counter on target artifact or creature you control. Activate only as a sorcery.\nCycling {2}");
    const relic = await perm('me', 'Test Ozolith Relic', 'Artifact', '');
    await cast('Test Relic Counter', 'Instant', 'Put a +1/+1 counter on target artifact.');
    await pick(relic); await drain();
    const oc = await page.evaluate(u => (Arena._state().players.me.zones.battlefield.find(x => x.uid === u).counters || {})['+1/+1'] || 0, relic);
    assert(oc === 2, `Ozolith should make it two counters on the artifact (${oc})`);
    await tidy([oz, relic]);
    // Last March of the Ents: draw equal to the greatest toughness among your creatures
    const tr = await perm('me', 'Test March Treant', 'Creature — Treefolk', '', { power: '1', toughness: '4' });
    const want = await page.evaluate(() => Arena._state().players.me.zones.battlefield.reduce((m, c) => { const t = Arena._types(c.uid); return t && t.creature && t.pt ? Math.max(m, t.pt.toughness) : m; }, 0));
    const lm = await inject('Last March of the Ents', 'Sorcery', "This spell can't be countered.\nDraw cards equal to the greatest toughness among creatures you control, then put any number of creature cards from your hand onto the battlefield."); await wait(page, 300);
    const h2 = await hand();
    await handCard(lm).click(); await wait(page, 600);
    for (let k = 0; k < 15; k++) { if (await page.locator('#fx-picker.open').count()) { await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); break; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 300); }
    await drain();
    assert((await hand()) === h2 - 1 + want, `Last March should draw ${want} (${h2} -> ${await hand()})`);
    await tidy([tr]);
    // Reflections of Littjara: a spell of the chosen type is copied, and a creature copy enters as a token
    const rf = await perm('me', 'Reflections of Littjara', 'Enchantment', "As Reflections of Littjara enters, choose a creature type.\nWhenever you cast a spell of the chosen type, copy that spell.", { chosen: 'Goblin' });
    const gb = await inject('Test Reflect Goblin', 'Creature — Goblin', ''); await wait(page, 300);
    await page.evaluate(u => { const c = Arena._state().players.me.zones.hand.find(x => x.uid === u); c.power = '1'; c.toughness = '1'; }, gb);
    await handCard(gb).click(); await wait(page, 600); await drain(); await drain();
    const gobs = await page.evaluate(() => Arena._state().players.me.zones.battlefield.filter(c => c.name === 'Test Reflect Goblin').map(c => ({ uid: c.uid, tok: !!c.isToken })));
    assert(gobs.length === 2 && gobs.filter(g => g.tok).length === 1, 'the Goblin and its token copy should both be on the battlefield: ' + JSON.stringify(gobs));
    await tidy([rf, ...gobs.map(g => g.uid)]);
    await toMain();
  });
  await r.step(page, 'Round 61: Secret Rendezvous, Vilis, Suture Priest, Ethereal Armor and City of Traitors', async () => {
    await toMain();
    const pickOne = async (uid) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; await page.locator(`#fx-picker.open .fx-pick[data-uid="${uid}"]`).click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const pickMany = async (uids) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; for (const u of uids) { await page.locator(`#fx-picker.open .fx-pick[data-uid="${u}"]`).click(); await wait(page, 120); } await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const mk = (zone, seat, name, tl, oracle, extra) => page.evaluate(([z, st, n, t, o, x]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r61' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 0; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil']) delete c[k]; Object.assign(c, x || {}); if (z === 'libtop') s.players[st].zones.library.unshift(c); else s.players[st].zones[z].push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [zone, seat, name, tl, oracle, extra]);
    const perm = (seat, name, tl, oracle, extra) => mk('battlefield', seat, name, tl, oracle, extra);
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const cast = async (name, tl, oracle) => { const u = await inject(name, tl, oracle); await wait(page, 300); await handCard(u).click(); await wait(page, 500); return u; };
    const zoneOf = (u) => page.evaluate(x => { for (const [st, p] of Object.entries(Arena._state().players)) for (const [z, cs] of Object.entries(p.zones)) if (cs.some(c => c.uid === x)) return st + ':' + z; return null; }, u);
    const answer = async (yes) => { for (let i = 0; i < 20; i++) { const d = page.locator('#dialog-modal.open'); if (await d.count()) { await page.locator(`#dialog-modal.open #dialog-foot ${yes ? '.arena-btn-primary' : '.arena-btn-ghost'}`).click(); await wait(page, 300); return true; } if (!(await page.evaluate(() => Arena._state().stack.length))) return false; await wait(page, 300); } return false; };
    const hand = () => page.evaluate(() => Arena._state().players.me.zones.hand.length);
    const ohand = () => page.evaluate(() => Arena._state().players.p2.zones.hand.length);
    const life = (st) => page.evaluate(x => Arena._state().players[x].life, st);
    // Secret Rendezvous: you and the targeted opponent each draw three
    const sr = await inject('Secret Rendezvous', 'Sorcery', 'You and target opponent each draw three cards.'); await wait(page, 300);
    const h0 = await hand(); const oh0 = await ohand();
    await handCard(sr).click(); await wait(page, 500);
    for (let k = 0; k < 10 && !(await choosing()); k++) { if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 300); }
    if (await choosing()) { await page.locator('.seat-opp .plate .plate-name').first().click(); await wait(page, 300); }
    await drain();
    assert((await hand()) === h0 - 1 + 3, `you should draw three (${h0} -> ${await hand()})`);
    assert((await ohand()) === oh0 + 3, `the opponent should draw three (${oh0} -> ${await ohand()})`);
    // Vilis: losing 2 life draws 2 cards
    const vi = await perm('me', 'Vilis, Broker of Blood', 'Legendary Creature — Demon', "Flying\n{B}, Pay 2 life: Target creature gets -1/-1 until end of turn.\nWhenever you lose life, draw that many cards. (Damage causes loss of life.)", { power: '8', toughness: '8' });
    const h1 = await hand();
    await page.evaluate(() => Arena.changeLife('me', -2)); await wait(page, 400); await drain();
    assert((await hand()) === h1 + 2, `losing 2 life should draw 2 with Vilis (${h1} -> ${await hand()})`);
    await tidy([vi]);
    // Suture Priest: an opponent's creature entering lets you have that player lose 1 life
    const sp = await perm('me', 'Suture Priest', 'Creature — Cleric', "Whenever another creature you control enters, you may gain 1 life.\nWhenever a creature an opponent controls enters, you may have that player lose 1 life.", { power: '1', toughness: '1' });
    const ol0 = await life('p2'); const ml0 = await life('me');
    const oc = await perm('p2', 'Test Suture Rat', 'Creature — Rat', '', { power: '1', toughness: '1' });
    await page.evaluate(u => Arena._enter(u, 'p2'), oc); await wait(page, 400);
    await drain();
    assert((await life('p2')) === ol0 - 1, `the opponent should lose 1 life (${ol0} -> ${await life('p2')})`);
    assert((await life('me')) === ml0, `your life should not change (${ml0} -> ${await life('me')})`);
    await tidy([sp, oc]);
    // Ethereal Armor: +1/+1 for each enchantment you control
    const eb = await perm('me', 'Test Armor Bear', 'Creature — Bear', '', { power: '2', toughness: '2' });
    const ea = await perm('me', 'Ethereal Armor', 'Enchantment — Aura', 'Enchant creature\nEnchanted creature gets +1/+1 for each enchantment you control and has first strike.', { attachedTo: eb });
    const e2 = await perm('me', 'Test Other Enchantment', 'Enchantment', '');
    const ept = await page.evaluate(u => Arena._types(u).pt, eb);
    assert(ept.power === 4 && ept.toughness === 4, `with two enchantments the Bear should be 4/4, it is ${ept.power}/${ept.toughness}`);
    await tidy([eb, ea, e2]);
    // City of Traitors: playing another land sacrifices it
    const ct = await perm('me', 'City of Traitors', 'Land', 'When you play another land, sacrifice City of Traitors.\n{T}: Add {C}{C}.');
    await page.evaluate(() => { Arena._state().players.me.landsThisTurn = 0; });
    const ld = await inject('Test Traitor Wastes', 'Land', '{T}: Add {C}.'); await wait(page, 300);
    await handCard(ld).click(); await wait(page, 500); await drain();
    const czone = await page.evaluate(u => { for (const [st, p] of Object.entries(Arena._state().players)) for (const [z, cs] of Object.entries(p.zones)) if (cs.some(c => c.uid === u)) return st + ':' + z; return null; }, ct);
    assert(czone === 'me:graveyard', `City of Traitors should be sacrificed, it is in ${czone}`);
    await tidy([ct, ld]);
    await toMain();
  });
  await r.step(page, 'Round 60: umbra armor saves the creature, echo is paid or the creature is sacrificed, Portal to Phyrexia makes a Phyrexian', async () => {
    await toMain();
    const pickOne = async (uid) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; await page.locator(`#fx-picker.open .fx-pick[data-uid="${uid}"]`).click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const pickMany = async (uids) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; for (const u of uids) { await page.locator(`#fx-picker.open .fx-pick[data-uid="${u}"]`).click(); await wait(page, 120); } await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const mk = (zone, seat, name, tl, oracle, extra) => page.evaluate(([z, st, n, t, o, x]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r60' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 0; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil']) delete c[k]; Object.assign(c, x || {}); if (z === 'libtop') s.players[st].zones.library.unshift(c); else s.players[st].zones[z].push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [zone, seat, name, tl, oracle, extra]);
    const perm = (seat, name, tl, oracle, extra) => mk('battlefield', seat, name, tl, oracle, extra);
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const cast = async (name, tl, oracle) => { const u = await inject(name, tl, oracle); await wait(page, 300); await handCard(u).click(); await wait(page, 500); return u; };
    const zoneOf = (u) => page.evaluate(x => { for (const [st, p] of Object.entries(Arena._state().players)) for (const [z, cs] of Object.entries(p.zones)) if (cs.some(c => c.uid === x)) return st + ':' + z; return null; }, u);
    const answer = async (yes) => { for (let i = 0; i < 20; i++) { const d = page.locator('#dialog-modal.open'); if (await d.count()) { await page.locator(`#dialog-modal.open #dialog-foot ${yes ? '.arena-btn-primary' : '.arena-btn-ghost'}`).click(); await wait(page, 300); return true; } if (!(await page.evaluate(() => Arena._state().stack.length))) return false; await wait(page, 300); } return false; };
    // Bear Umbra: destroying the creature destroys the Aura instead
    const ub = await perm('me', 'Test Umbra Bear', 'Creature — Bear', '', { power: '2', toughness: '2' });
    const um = await perm('me', 'Bear Umbra', 'Enchantment — Aura', 'Enchant creature\nEnchanted creature gets +2/+2 and has "Whenever this creature attacks, untap all lands you control."\nUmbra armor', { attachedTo: ub });
    await cast('Test Murder', 'Instant', 'Destroy target creature.');
    assert(await choosing(), 'the destroy spell should ask for a target');
    await page.locator(`.seat-me .card[data-uid="${ub}"]`).click(); await wait(page, 400); await drain();
    assert((await zoneOf(ub)) === 'me:battlefield', `umbra armor should save the Bear, it is in ${await zoneOf(ub)}`);
    assert((await zoneOf(um)) === 'me:graveyard', `Bear Umbra should be destroyed instead, it is in ${await zoneOf(um)}`);
    await tidy([ub, um]);
    // Karmic Guide: echo at your upkeep, paid once keeps it; declined sacrifices it
    const ORA = "Flying, protection from black\nEcho {3}{W}{W}\nWhen Karmic Guide enters, return target creature card from your graveyard to the battlefield.";
    const kg = await perm('me', 'Karmic Guide', 'Creature — Angel Spirit', ORA, { power: '2', toughness: '2' });
    await page.evaluate(() => Arena._phase('upkeep', 'me')); await wait(page, 500);
    assert(await answer(true), 'echo should ask whether to pay at your upkeep');
    await drain();
    const kgDone = await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); return c ? !!c.echoDone : null; }, kg);
    assert(kgDone === true, `paying echo should keep Karmic Guide and mark it paid (${kgDone})`);
    await page.evaluate(() => Arena._phase('upkeep', 'me')); await wait(page, 500);
    assert(!(await page.evaluate(() => Arena._state().stack.some(x => /Karmic Guide/.test(x.card.name)))), 'echo should not ask again after it was paid');
    await tidy([kg]);
    const kg2 = await perm('me', 'Karmic Guide', 'Creature — Angel Spirit', ORA, { power: '2', toughness: '2' });
    await page.evaluate(() => Arena._phase('upkeep', 'me')); await wait(page, 500);
    assert(await answer(false), 'echo should ask again for a new Karmic Guide');
    await drain();
    assert((await zoneOf(kg2)) === 'me:graveyard', `declining echo should sacrifice Karmic Guide, it is in ${await zoneOf(kg2)}`);
    await tidy([kg2]);
    // Portal to Phyrexia's upkeep return: the creature comes back as a Phyrexian too
    const dead = await mk('graveyard', 'p2', 'Test Portal Wolf', 'Creature — Wolf', '', { power: '3', toughness: '3' });
    const portal = await perm('me', 'Portal to Phyrexia', 'Artifact', "When Portal to Phyrexia enters, each opponent sacrifices three creatures of their choice.\nAt the beginning of your upkeep, put target creature card from a graveyard onto the battlefield under your control. It's a Phyrexian in addition to its other types.");
    await page.evaluate(() => Arena._phase('upkeep', 'me')); await wait(page, 500);
    for (let k = 0; k < 10 && !(await page.locator('#fx-picker.open').count()) && !(await choosing()); k++) await wait(page, 300);
    if (await page.locator('#fx-picker.open').count()) await pickOne(dead); else if (await choosing()) { await page.locator(`.card[data-uid="${dead}"]`).first().click(); await wait(page, 300); }
    await drain();
    const back = await page.evaluate(() => Arena._state().players.me.zones.battlefield.find(c => c.name === 'Test Portal Wolf'));
    assert(back && /Phyrexian/.test(back.typeLine) && /Wolf/.test(back.typeLine), 'the Wolf should return under your control as a Phyrexian Wolf: ' + JSON.stringify(back && back.typeLine));
    await tidy([portal, dead, back && back.uid].filter(Boolean));
    await toMain();
  });
  await r.step(page, 'Round 59: Syphon Mind, Tataru Taru, Door of Destinies, Exemplar of Light and Slip Out the Back', async () => {
    await toMain();
    const pickOne = async (uid) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; await page.locator(`#fx-picker.open .fx-pick[data-uid="${uid}"]`).click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const pickMany = async (uids) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; for (const u of uids) { await page.locator(`#fx-picker.open .fx-pick[data-uid="${u}"]`).click(); await wait(page, 120); } await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const mk = (zone, seat, name, tl, oracle, extra) => page.evaluate(([z, st, n, t, o, x]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r59' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 0; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil']) delete c[k]; Object.assign(c, x || {}); if (z === 'libtop') s.players[st].zones.library.unshift(c); else s.players[st].zones[z].push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [zone, seat, name, tl, oracle, extra]);
    const perm = (seat, name, tl, oracle, extra) => mk('battlefield', seat, name, tl, oracle, extra);
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const cast = async (name, tl, oracle) => { const u = await inject(name, tl, oracle); await wait(page, 300); await handCard(u).click(); await wait(page, 500); return u; };
    const hand = () => page.evaluate(() => Arena._state().players.me.zones.hand.length);
    const ohand = () => page.evaluate(() => Arena._state().players.p2.zones.hand.length);
    // Syphon Mind: the opponent discards one and you draw one
    const oh0 = await ohand();
    if (!oh0) await page.evaluate(() => { const s = Arena._state(); s.players.p2.zones.hand.push(Object.assign(JSON.parse(JSON.stringify(s.players.me.zones.library[0])), { uid: 'r59opp' + Date.now() })); });
    const oh1 = await ohand();
    const sy = await inject('Syphon Mind', 'Sorcery', 'Each other player discards a card. You draw a card for each card discarded this way.'); await wait(page, 300);
    const h1 = await hand();
    await handCard(sy).click(); await wait(page, 500); await drain();
    assert((await ohand()) === oh1 - 1, `the opponent should discard one card (${oh1} -> ${await ohand()})`);
    assert((await hand()) === h1, `you should draw one to replace Syphon Mind (${h1} -> ${await hand()})`);
    // Tataru Taru: you draw, and the targeted opponent may draw (the computer player takes it)
    const tt = await inject('Tataru Taru', 'Legendary Creature — Dwarf Advisor', "When Tataru Taru enters, you draw a card and target opponent may draw a card.\nScions' Secretary — Whenever an opponent draws a card, if it isn't that player's turn, you create a tapped Treasure token. This ability triggers only once each turn."); await wait(page, 300);
    await page.evaluate(u => { const c = Arena._state().players.me.zones.hand.find(x => x.uid === u); c.power = '1'; c.toughness = '1'; }, tt);
    const h2 = await hand(); const oh2 = await ohand();
    const treas0 = await page.evaluate(() => Arena._state().players.me.zones.battlefield.filter(c => /Treasure/.test(c.name)).length);
    await handCard(tt).click(); await wait(page, 500);
    for (let k = 0; k < 10 && !(await choosing()); k++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) await dlg.click(); await wait(page, 300); }
    if (await choosing()) { await page.locator('.seat-opp .plate .plate-name').first().click(); await wait(page, 300); }
    await drain();
    assert((await hand()) === h2, `Tataru should draw you a card (${h2} -> ${await hand()})`);
    assert((await ohand()) === oh2 + 1, `the opponent should draw a card (${oh2} -> ${await ohand()})`);
    const treas1 = await page.evaluate(() => Arena._state().players.me.zones.battlefield.filter(c => /Treasure/.test(c.name)).length);
    assert(treas1 === treas0 + 1, `the opponent drew on your turn, so Tataru should make one Treasure (${treas0} -> ${treas1})`);
    await tidy([tt]);
    // Door of Destinies: a Goblin spell adds a charge counter, and Goblins you control get +1/+1 for it
    const door = await perm('me', 'Door of Destinies', 'Artifact', "As Door of Destinies enters, choose a creature type.\nWhenever you cast a spell of the chosen type, put a charge counter on Door of Destinies.\nCreatures you control of the chosen type get +1/+1 for each charge counter on Door of Destinies.", { chosen: 'Goblin' });
    const gob = await perm('me', 'Test Door Goblin', 'Creature — Goblin', '', { power: '1', toughness: '1' });
    await cast('Test Door Raider', 'Creature — Goblin Warrior', ''); await drain();
    const ch = await page.evaluate(u => (Arena._state().players.me.zones.battlefield.find(c => c.uid === u).counters || {}).charge || 0, door);
    assert(ch === 1, `casting a Goblin should put a charge counter on the Door (${ch})`);
    const gp = await page.evaluate(u => Arena._types(u).pt, gob);
    assert(gp.power === 2 && gp.toughness === 2, `the Goblin should be 2/2, it is ${gp.power}/${gp.toughness}`);
    const raider = await page.evaluate(() => Arena._state().players.me.zones.battlefield.filter(c => c.name === 'Test Door Raider').map(c => c.uid));
    await tidy([door, gob, ...raider]);
    // Exemplar of Light: gaining life puts a counter on it, and that draws a card
    const ex = await perm('me', 'Exemplar of Light', 'Creature — Angel', "Flying\nWhenever you gain life, put a +1/+1 counter on Exemplar of Light.\nWhenever you put one or more +1/+1 counters on Exemplar of Light, draw a card. This ability triggers only once each turn.", { power: '3', toughness: '3' });
    const h3 = await hand();
    await page.evaluate(() => Arena.changeLife('me', 2)); await wait(page, 400); await drain();
    const exc = await page.evaluate(u => (Arena._state().players.me.zones.battlefield.find(c => c.uid === u).counters || {})['+1/+1'] || 0, ex);
    assert(exc === 1, `gaining life should put a +1/+1 counter on Exemplar (${exc})`);
    assert((await hand()) === h3 + 1, `the counter should draw a card (${h3} -> ${await hand()})`);
    await tidy([ex]);
    // Slip Out the Back: a +1/+1 counter, then the creature phases out
    const sb = await perm('me', 'Test Slip Bear', 'Creature — Bear', '', { power: '2', toughness: '2' });
    await cast('Slip Out the Back', 'Instant', "Put a +1/+1 counter on target creature. It phases out. (Treat it and anything attached to it as though they don't exist until your next turn.)");
    assert(await choosing(), 'Slip Out the Back should ask for a target');
    await page.locator(`.seat-me .card[data-uid="${sb}"]`).click(); await wait(page, 400); await drain();
    const ph = await page.evaluate(u => { const p = Arena._state().players.me; const c = (p.phasedOut || []).find(x => x.uid === u); return c ? { out: true, n: (c.counters || {})['+1/+1'] || 0 } : { out: false }; }, sb);
    assert(ph.out && ph.n === 1, 'the Bear should get a counter and phase out: ' + JSON.stringify(ph));
    await page.evaluate(u => { const p = Arena._state().players.me; p.phasedOut = (p.phasedOut || []).filter(x => x.uid !== u); }, sb);
    await tidy([sb]);
  });
  await r.step(page, 'Round 58: offspring makes a 1/1 copy, Rite of Replication copies once unkicked, Disrupt Decorum goads, Bloodthirsty Blade makes its creature attack', async () => {
    await toMain();
    const pickOne = async (uid) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; await page.locator(`#fx-picker.open .fx-pick[data-uid="${uid}"]`).click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const pickMany = async (uids) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; for (const u of uids) { await page.locator(`#fx-picker.open .fx-pick[data-uid="${u}"]`).click(); await wait(page, 120); } await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const mk = (zone, seat, name, tl, oracle, extra) => page.evaluate(([z, st, n, t, o, x]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r58' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 0; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil']) delete c[k]; Object.assign(c, x || {}); if (z === 'libtop') s.players[st].zones.library.unshift(c); else s.players[st].zones[z].push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [zone, seat, name, tl, oracle, extra]);
    const perm = (seat, name, tl, oracle, extra) => mk('battlefield', seat, name, tl, oracle, extra);
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const cast = async (name, tl, oracle) => { const u = await inject(name, tl, oracle); await wait(page, 300); await handCard(u).click(); await wait(page, 500); return u; };
    const mine = (name) => page.evaluate(n => Arena._state().players.me.zones.battlefield.filter(c => c.name === n).map(c => ({ uid: c.uid, token: !!c.isToken, p: c.power, t: c.toughness })), name);
    const pickCast = async (v) => { for (let i = 0; i < 20 && !(await page.locator('#dialog-modal.open #dialog-body select').count()); i++) await wait(page, 200); const sel = page.locator('#dialog-modal.open #dialog-body select'); assert(await sel.count(), 'the cast should ask about the extra cost'); await sel.first().selectOption(v); await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); await wait(page, 500); };
    // Coruscation Mage cast with offspring: it enters along with a 1/1 token copy
    const cm = await inject('Coruscation Mage', 'Creature — Otter Wizard', "Offspring {2} (You may pay an additional {2} as you cast this spell. If you do, when this creature enters, create a 1/1 token copy of it.)\nWhenever you cast a noncreature spell, this creature deals 1 damage to each opponent."); await wait(page, 300);
    await page.evaluate(u => { const c = Arena._state().players.me.zones.hand.find(x => x.uid === u); c.manaCost = '{1}{R}'; c.cmc = 2; c.power = '2'; c.toughness = '2'; c.colors = 'R'; }, cm);
    await handCard(cm).click(); await wait(page, 500);
    await pickCast('1'); await drain();
    const mages = await mine('Coruscation Mage');
    assert(mages.length === 2 && mages.some(x => !x.token) && mages.some(x => x.token && String(x.p) === '1' && String(x.t) === '1'), 'offspring should add a 1/1 token copy: ' + JSON.stringify(mages));
    await tidy(mages.map(x => x.uid));
    // Rite of Replication without kicker: one token copy of the target
    const ogre = await perm('p2', 'Test Rite Ogre', 'Creature — Ogre', '', { power: '3', toughness: '3' });
    const rite = await inject('Rite of Replication', 'Sorcery', "Kicker {5} (You may pay an additional {5} as you cast this spell.)\nCreate a token that's a copy of target creature. If this spell was kicked, create five of those tokens instead."); await wait(page, 300);
    await handCard(rite).click(); await wait(page, 500);
    await pickCast('0');
    assert(await choosing(), 'Rite of Replication should ask for a target');
    await page.locator(`.seat-opp .card[data-uid="${ogre}"]`).click(); await wait(page, 400); await drain();
    const ogres = await mine('Test Rite Ogre');
    assert(ogres.length === 1 && ogres[0].token, `unkicked Rite should make one token copy for you, made ${ogres.length}`);
    await tidy([ogre, ...ogres.map(x => x.uid)]);
    // Disrupt Decorum: the opponent's creature is goaded by you
    const wolf = await perm('p2', 'Test Decorum Wolf', 'Creature — Wolf', '', { power: '2', toughness: '2' });
    await cast('Disrupt Decorum', 'Sorcery', "Goad all creatures you don't control. (Until your next turn, those creatures attack each combat if able and attack a player other than you if able.)"); await drain();
    const gd = await page.evaluate(u => Arena._state().players.p2.zones.battlefield.find(x => x.uid === u).goaded, wolf);
    assert(gd && gd.length === 1 && gd[0].by === 'me', 'the Wolf should be goaded by you: ' + JSON.stringify(gd));
    await tidy([wolf]);
    // Bloodthirsty Blade: the equipped creature is goaded, so it is declared as an attacker
    const gb = await perm('me', 'Test Blade Bear', 'Creature — Bear', '', { power: '2', toughness: '2' });
    const blade = await perm('me', 'Bloodthirsty Blade', 'Artifact — Equipment', "Equipped creature gets +2/+0 and is goaded.\n{1}: Attach Bloodthirsty Blade to target creature an opponent controls. Activate only as a sorcery.", { attachedTo: gb });
    const gbp = await page.evaluate(u => Arena._types(u).pt.power, gb);
    assert(gbp === 4, `the Blade should give +2/+0, the Bear is ${gbp} power`);
    const ph0 = await page.evaluate(() => Arena._state().phase);
    await page.evaluate(() => { Arena._state().phase = 'declareAttackers'; Arena._phase('declareAttackers', 'me'); });
    await wait(page, 300);
    const declared = await page.evaluate(u => Arena._state().attackers.has(u), gb);
    await page.evaluate(p => { const s = Arena._state(); s.attackers.clear(); s.phase = p; }, ph0);
    assert(declared, 'a goaded creature should be declared as an attacker');
    await tidy([gb, blade]);
  });
  await r.step(page, "Round 57: Wizard Class levels up as a sorcery and gains its level 2 ability only, Innkeeper's Talent doubles counters you put, Caretaker's Talent draws once for a batch of tokens", async () => {
    await toMain();
    const pickOne = async (uid) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; await page.locator(`#fx-picker.open .fx-pick[data-uid="${uid}"]`).click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const pickMany = async (uids) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; for (const u of uids) { await page.locator(`#fx-picker.open .fx-pick[data-uid="${u}"]`).click(); await wait(page, 120); } await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const mk = (zone, seat, name, tl, oracle, extra) => page.evaluate(([z, st, n, t, o, x]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r57' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 0; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil']) delete c[k]; Object.assign(c, x || {}); if (z === 'libtop') s.players[st].zones.library.unshift(c); else s.players[st].zones[z].push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [zone, seat, name, tl, oracle, extra]);
    const perm = (seat, name, tl, oracle, extra) => mk('battlefield', seat, name, tl, oracle, extra);
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const cast = async (name, tl, oracle) => { const u = await inject(name, tl, oracle); await wait(page, 300); await handCard(u).click(); await wait(page, 500); return u; };
    const handN = () => page.evaluate(() => Arena._state().players.me.zones.hand.length);
    // Wizard Class: level 2 is offered, level 3 isn't yet; reaching level 2 draws two, and the level 3 draw trigger stays off
    const wc = await perm('me', 'Wizard Class', 'Enchantment — Class', "(Gain the next level as a sorcery to add its ability.)\nYou have no maximum hand size.\n{2}{U}: Level 2\nWhen this Class becomes level 2, draw two cards.\n{4}{U}: Level 3\nWhenever you draw a card, put a +1/+1 counter on target creature you control.");
    const wbear = await perm('me', 'Test Class Bear', 'Creature — Bear', '', { power: '2', toughness: '2' });
    await page.locator(`.seat-me .card[data-uid="${wc}"]`).click({ button: 'right' }); await wait(page, 300);
    assert(await page.locator('#card-ctx-menu .ctx-item', { hasText: 'level 2' }).count(), 'Wizard Class should offer level 2');
    assert(!(await page.locator('#card-ctx-menu .ctx-item', { hasText: 'level 3' }).count()), 'Wizard Class should not offer level 3 before level 2');
    const h0 = await handN();
    await menuClick(page, 'level 2'); await wait(page, 500); await drain();
    assert(!(await choosing()), 'the level 3 draw trigger should not ask for a target at level 2');
    const lv = await page.evaluate(u => Arena._state().players.me.zones.battlefield.find(x => x.uid === u).classLevel, wc);
    assert(lv === 2, `Wizard Class should be level 2, it is ${lv}`);
    assert((await handN()) === h0 + 2, `reaching level 2 should draw two cards: ${h0} -> ${await handN()}`);
    await page.locator(`.seat-me .card[data-uid="${wc}"]`).click({ button: 'right' }); await wait(page, 300);
    assert(await page.locator('#card-ctx-menu .ctx-item', { hasText: 'level 3' }).count(), 'Wizard Class should now offer level 3');
    assert(!(await page.locator('#card-ctx-menu .ctx-item', { hasText: 'level 2' }).count()), 'Wizard Class should not offer level 2 again');
    await page.keyboard.press('Escape'); await wait(page, 200);
    await tidy([wc, wbear]);
    // Innkeeper's Talent at level 3: counters you put are doubled, on your creature and on an opponent's
    const ik = await perm('me', "Innkeeper's Talent", 'Enchantment — Class', "(Gain the next level as a sorcery to add its ability.)\nAt the beginning of combat on your turn, put a +1/+1 counter on target creature you control.\n{G}: Level 2\nPermanents you control with counters on them have ward {1}.\n{3}{G}: Level 3\nIf you would put one or more counters on a permanent or player, put twice that many of each of those kinds of counters on that permanent or player instead.", { classLevel: 3 });
    const ib = await perm('me', 'Test Inn Bear', 'Creature — Bear', '', { power: '2', toughness: '2' });
    const io = await perm('p2', 'Test Inn Ogre', 'Creature — Ogre', '', { power: '3', toughness: '3' });
    await cast('Test Grow', 'Instant', 'Put a +1/+1 counter on target creature.');
    assert(await choosing(), 'Test Grow should ask for a target');
    await page.locator(`.seat-me .card[data-uid="${ib}"]`).click(); await wait(page, 400); await drain();
    const ibp = await page.evaluate(u => Arena._types(u).pt.power, ib);
    assert(ibp === 4, `with Innkeeper's Talent at level 3 the Bear should get two counters and be 4 power, it is ${ibp}`);
    await cast('Test Wither', 'Instant', 'Put a -1/-1 counter on target creature.');
    assert(await choosing(), 'Test Wither should ask for a target');
    await page.locator(`.seat-opp .card[data-uid="${io}"]`).click(); await wait(page, 400); await drain();
    const iop = await page.evaluate(u => Arena._types(u).pt.power, io);
    assert(iop === 1, `counters you put on an opponent's creature should be doubled too, the Ogre should be 1 power, it is ${iop}`);
    await tidy([ik, ib, io]);
    // Caretaker's Talent: two tokens entering at once draw one card
    const ct = await perm('me', "Caretaker's Talent", 'Enchantment — Class', "(Gain the next level as a sorcery to add its ability.)\nWhenever one or more tokens you control enter, draw a card. This ability triggers only once each turn.\n{W}: Level 2\nWhen this Class becomes level 2, create a token that's a copy of target token you control.\n{3}{W}: Level 3\nCreature tokens you control get +2/+2.");
    const tk = await inject('Test Muster', 'Sorcery', 'Create two 1/1 white Soldier creature tokens.'); await wait(page, 300);
    const h1 = await handN();
    await handCard(tk).click(); await wait(page, 500); await drain();
    assert((await handN()) === h1, `two tokens entering should draw exactly one card, making up for the spell: ${h1} -> ${await handN()}`);
    const toks = await page.evaluate(() => Arena._state().players.me.zones.battlefield.filter(c => c.isToken && /Soldier/.test(c.name || '')).map(c => c.uid));
    await tidy([ct, ...toks]);
  });
  await r.step(page, 'Round 56: The Earth Crystal splits two counters, Nesting Grounds moves a counter, Thespian\'s Stage copies a land and keeps its ability', async () => {
    await toMain();
    const pickOne = async (uid) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; await page.locator(`#fx-picker.open .fx-pick[data-uid="${uid}"]`).click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const pickMany = async (uids) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; for (const u of uids) { await page.locator(`#fx-picker.open .fx-pick[data-uid="${u}"]`).click(); await wait(page, 120); } await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const mk = (zone, seat, name, tl, oracle, extra) => page.evaluate(([z, st, n, t, o, x]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r56' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 0; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil']) delete c[k]; Object.assign(c, x || {}); if (z === 'libtop') s.players[st].zones.library.unshift(c); else s.players[st].zones[z].push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [zone, seat, name, tl, oracle, extra]);
    const perm = (seat, name, tl, oracle, extra) => mk('battlefield', seat, name, tl, oracle, extra);
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const cast = async (name, tl, oracle) => { const u = await inject(name, tl, oracle); await wait(page, 300); await handCard(u).click(); await wait(page, 500); return u; };
    // The Earth Crystal: two +1/+1 counters split one each between two of your creatures
    const ca = await perm('me', 'Test Crystal Bear A', 'Creature — Bear', '', { power: '2', toughness: '2' });
    const cb = await perm('me', 'Test Crystal Bear B', 'Creature — Bear', '', { power: '2', toughness: '2' });
    const ec = await perm('me', 'The Earth Crystal', 'Legendary Artifact', "Green spells you cast cost {1} less to cast.\n{4}{G}{G}, {T}: Distribute two +1/+1 counters among one or two target creatures you control.");
    await page.locator(`.seat-me .card[data-uid="${ec}"]`).click({ button: 'right' }); await wait(page, 300);
    await menuClick(page, 'distribute'); await wait(page, 500);
    assert(await choosing(), 'The Earth Crystal should ask for targets');
    await page.locator(`.seat-me .card[data-uid="${ca}"]`).click(); await wait(page, 300);
    if (await choosing()) { await page.locator(`.seat-me .card[data-uid="${cb}"]`).click(); await wait(page, 300); }
    const ecDone = page.locator('#mode-banner .fx-done'); if (await ecDone.isVisible()) { await ecDone.click(); await wait(page, 400); }
    for (let i = 0; i < 20 && !(await page.locator('#dialog-modal.open #dialog-body input').count()); i++) await wait(page, 200);
    const ecf = page.locator('#dialog-modal.open #dialog-body input');
    assert((await ecf.count()) === 2, `the split should ask about 2 creatures, it asked about ${await ecf.count()}`);
    await ecf.nth(0).fill('1'); await ecf.nth(1).fill('1');
    await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); await wait(page, 400); await drain();
    const pa = await page.evaluate(u => Arena._types(u).pt.power, ca), pb = await page.evaluate(u => Arena._types(u).pt.power, cb);
    assert(pa === 3 && pb === 3, `each creature should get one counter and be 3 power, they are ${pa} and ${pb}`);
    // Nesting Grounds: the counter on Bear A moves onto an opponent's creature
    const oc = await perm('p2', 'Test Nest Wolf', 'Creature — Wolf', '', { power: '2', toughness: '2' });
    const ng = await perm('me', 'Nesting Grounds', 'Land', "{T}: Add {C}.\n{1}, {T}: Move a counter from target permanent you control onto another target permanent. Activate only as a sorcery.");
    await page.locator(`.seat-me .card[data-uid="${ng}"]`).click({ button: 'right' }); await wait(page, 300);
    await menuClick(page, 'move a counter'); await wait(page, 500);
    assert(await choosing(), 'Nesting Grounds should ask for targets');
    await page.locator(`.seat-me .card[data-uid="${ca}"]`).click(); await wait(page, 300);
    await page.locator(`.seat-opp .card[data-uid="${oc}"]`).click(); await wait(page, 400); await drain();
    const pa2 = await page.evaluate(u => Arena._types(u).pt.power, ca), po = await page.evaluate(u => Arena._types(u).pt.power, oc);
    assert(pa2 === 2 && po === 3, `the counter should move from Bear A (now ${pa2}, wanted 2) to the Wolf (now ${po}, wanted 3)`);
    await tidy([ca, cb, ec, oc, ng]);
    // Thespian's Stage: becomes a copy of a land and keeps its copy ability
    const vault = await perm('p2', 'Test Vault', 'Land', '{T}: Add {B}.\n{T}, Pay 1 life: Draw a card.');
    const ts = await perm('me', "Thespian's Stage", 'Land', "{T}: Add {C}.\n{2}, {T}: Thespian's Stage becomes a copy of target land, except it has this ability.");
    await page.locator(`.seat-me .card[data-uid="${ts}"]`).click({ button: 'right' }); await wait(page, 300);
    await menuClick(page, 'becomes a copy'); await wait(page, 500);
    assert(await choosing(), "Thespian's Stage should ask for a target land");
    await page.locator(`.seat-opp .card[data-uid="${vault}"]`).click(); await wait(page, 400); await drain();
    const st = await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); return c ? { name: c.name, oracle: c.oracle || '' } : null; }, ts);
    assert(st && st.name === 'Test Vault' && /becomes a copy of target land/i.test(st.oracle) && /Draw a card/.test(st.oracle), "Thespian's Stage should be a copy of the Vault that keeps its copy ability: " + JSON.stringify(st));
    await tidy([vault, ts]);
  });
  await r.step(page, 'Round 55: Mockingbird copies only what the mana spent allows and flies, Realmwalker casts the chosen type from the top', async () => {
    await toMain();
    const pickOne = async (uid) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; await page.locator(`#fx-picker.open .fx-pick[data-uid="${uid}"]`).click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const pickMany = async (uids) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; for (const u of uids) { await page.locator(`#fx-picker.open .fx-pick[data-uid="${u}"]`).click(); await wait(page, 120); } await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const mk = (zone, seat, name, tl, oracle, extra) => page.evaluate(([z, st, n, t, o, x]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r55' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 0; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil']) delete c[k]; Object.assign(c, x || {}); if (z === 'libtop') s.players[st].zones.library.unshift(c); else s.players[st].zones[z].push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [zone, seat, name, tl, oracle, extra]);
    const perm = (seat, name, tl, oracle, extra) => mk('battlefield', seat, name, tl, oracle, extra);
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const cast = async (name, tl, oracle) => { const u = await inject(name, tl, oracle); await wait(page, 300); await handCard(u).click(); await wait(page, 500); return u; };
    // Mockingbird with X = 2: three mana spent, so a mana value 2 creature can be copied and a 4 can't
    const small = await perm('p2', 'Test Small Bear', 'Creature — Bear', '', { power: '2', toughness: '2', cmc: 2, manaCost: '{1}{G}' });
    const big = await perm('p2', 'Test Big Giant', 'Creature — Giant', '', { power: '5', toughness: '5', cmc: 4, manaCost: '{3}{R}' });
    const mb = await inject('Mockingbird', 'Creature — Bird Bard', "Flash\nYou may have Mockingbird enter as a copy of any creature on the battlefield with mana value less than or equal to the amount of mana spent to cast Mockingbird, except it's a Bird in addition to its other types and it has flying."); await wait(page, 300);
    await page.evaluate(u => { const c = Arena._state().players.me.zones.hand.find(x => x.uid === u); c.manaCost = '{X}{U}'; c.cmc = 1; c.power = '1'; c.toughness = '1'; }, mb);
    await handCard(mb).click(); await wait(page, 500);
    for (let i = 0; i < 20 && !(await page.locator('#dialog-modal.open #dialog-body input').count()); i++) await wait(page, 200);
    assert(await page.locator('#dialog-modal.open #dialog-body input').count(), 'Mockingbird should ask for X');
    await page.locator('#dialog-modal.open #dialog-body input').first().fill('2');
    await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); await wait(page, 400);
    for (let i = 0; i < 30 && !(await page.locator('#fx-picker.open').count()); i++) { if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 300); }
    assert(await page.locator('#fx-picker.open').count(), 'Mockingbird should offer creatures to copy');
    assert(await page.locator(`#fx-picker.open .fx-pick[data-uid="${small}"]`).count(), 'the mana value 2 creature should be offered');
    assert(!(await page.locator(`#fx-picker.open .fx-pick[data-uid="${big}"]`).count()), 'the mana value 4 creature should not be offered with three mana spent');
    await page.locator(`#fx-picker.open .fx-pick[data-uid="${small}"]`).click(); await wait(page, 150);
    await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); await drain();
    const mt = await page.evaluate(u => Arena._types(u), mb);
    assert(mt && mt.name === 'Test Small Bear' && /Bird/.test(mt.typeLine) && mt.flying, 'Mockingbird should be a flying Bird copy of the Bear: ' + JSON.stringify(mt));
    await tidy([small, big, mb]);
    // Realmwalker: an Elf on top can be cast, a Goblin on top can't
    const rw = await perm('me', 'Realmwalker', 'Creature — Shapeshifter', "Changeling\nAs Realmwalker enters, choose a creature type.\nYou may look at the top card of your library any time.\nYou may cast creature spells of the chosen type from the top of your library.", { power: '2', toughness: '3', chosen: 'Elf' });
    const lib = page.locator('.seat-me .pile-library');
    const gt = await mk('libtop', 'me', 'Test Top Goblin', 'Creature — Goblin', '', { power: '1', toughness: '1' });
    await lib.click({ button: 'right' }); await wait(page, 300);
    assert(!(await page.locator('#card-ctx-menu .ctx-item', { hasText: 'from the top' }).count()), 'a Goblin on top should not be castable with Elf chosen');
    await page.keyboard.press('Escape'); await wait(page, 200);
    await tidy([gt]);
    const et = await mk('libtop', 'me', 'Test Top Elf', 'Creature — Elf Warrior', '', { power: '1', toughness: '1' });
    await lib.click({ button: 'right' }); await wait(page, 300);
    assert(await page.locator('#card-ctx-menu .ctx-item', { hasText: 'from the top' }).count(), 'an Elf on top should be castable with Elf chosen');
    await menuClick(page, 'from the top'); await wait(page, 500); await drain();
    assert((await where(et)) === 'me:battlefield', `the Elf should be cast from the top, it is in ${await where(et)}`);
    await tidy([rw, et]);
  });
  await r.step(page, 'Round 54: Veyran doubles spell triggers, Wonder gives flying from the graveyard, Spelunking untaps lands, Six gives retrace', async () => {
    await toMain();
    const pickOne = async (uid) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; await page.locator(`#fx-picker.open .fx-pick[data-uid="${uid}"]`).click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const pickMany = async (uids) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; for (const u of uids) { await page.locator(`#fx-picker.open .fx-pick[data-uid="${u}"]`).click(); await wait(page, 120); } await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const mk = (zone, seat, name, tl, oracle, extra) => page.evaluate(([z, st, n, t, o, x]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r54' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 0; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil']) delete c[k]; Object.assign(c, x || {}); if (z === 'libtop') s.players[st].zones.library.unshift(c); else s.players[st].zones[z].push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [zone, seat, name, tl, oracle, extra]);
    const perm = (seat, name, tl, oracle, extra) => mk('battlefield', seat, name, tl, oracle, extra);
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const cast = async (name, tl, oracle) => { const u = await inject(name, tl, oracle); await wait(page, 300); await handCard(u).click(); await wait(page, 500); return u; };
    // Veyran: casting an instant makes prowess trigger twice
    const vey = await perm('me', 'Veyran, Voice of Duality', 'Legendary Creature — Efreet Wizard', "Magecraft — Whenever you cast or copy an instant or sorcery spell, Veyran gets +1/+1 until end of turn.\nIf you casting or copying an instant or sorcery spell causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time.", { power: '2', toughness: '2' });
    const monk = await perm('me', 'Test Monk', 'Creature — Human Monk', 'Prowess', { power: '1', toughness: '2' });
    await cast('Test Spark', 'Instant', 'You gain 1 life.'); await drain();
    const mp = await page.evaluate(u => Arena._types(u).pt.power, monk);
    assert(mp === 3, `prowess should trigger twice with Veyran out, making the Monk 3 power, it has ${mp}`);
    const vp = await page.evaluate(u => Arena._types(u).pt.power, vey);
    assert(vp === 4, `Veyran's own magecraft should trigger twice, making it 4 power, it has ${vp}`);
    await tidy([vey, monk]);
    // Wonder: from your graveyard, with an Island, your creatures fly
    const wb = await perm('me', 'Test Walker', 'Creature — Bear', '', { power: '2', toughness: '2' });
    assert(!(await page.evaluate(u => Arena._types(u).flying, wb)), 'the test creature should not fly to start with');
    const won = await mk('graveyard', 'me', 'Wonder', 'Creature — Incarnation', "Flying\nAs long as Wonder is in your graveyard and you control an Island, creatures you control have flying.");
    const isl = await perm('me', 'Island', 'Basic Land — Island', '({T}: Add {U}.)');
    assert(await page.evaluate(u => Arena._types(u).flying, wb), 'with Wonder in your graveyard and an Island, your creature should fly');
    await tidy([wb, won, isl]);
    // Spelunking: a land that enters tapped enters untapped instead
    const spl = await perm('me', 'Spelunking', 'Enchantment', "When Spelunking enters, draw a card, then you may put a land card from your hand onto the battlefield. If you put a Cave onto the battlefield this way, you gain 4 life.\nLands you control enter untapped.");
    await page.evaluate(() => { Arena._state().players.me.landsThisTurn = 0; });
    const tap = await inject('Test Tapland', 'Land', 'Test Tapland enters tapped.\n{T}: Add {G}.'); await wait(page, 300);
    await handCard(tap).click(); await wait(page, 600); await drain();
    const tt = await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); return c ? !!c.tapped : null; }, tap);
    assert(tt === false, 'with Spelunking out, the land should enter untapped: ' + tt);
    await tidy([spl, tap]);
    // Six: during your turn a creature card in your graveyard can be cast by discarding a land card
    const six = await perm('me', 'Six', 'Legendary Creature — Treefolk', "Reach\nWhenever Six attacks, mill three cards. You may put a land card from among them into your hand.\nDuring your turn, nonland permanent cards in your graveyard have retrace.", { power: '2', toughness: '4' });
    const gyc = await mk('graveyard', 'me', 'Test Grave Bear', 'Creature — Bear', '', { power: '2', toughness: '2', cmc: 2, manaCost: '{1}{G}' });
    const hl = await mk('hand', 'me', 'Test Forest', 'Basic Land — Forest', '({T}: Add {G}.)');
    await page.locator('.seat-me .pile-graveyard').click({ button: 'right' }); await wait(page, 300);
    assert(await page.locator('#card-ctx-menu .ctx-item', { hasText: 'retrace' }).count(), 'the graveyard creature should offer retrace with Six out');
    await menuClick(page, 'retrace'); await wait(page, 500);
    assert(await pickOne(hl), 'retrace should ask for a land card to discard');
    await drain();
    assert((await where(hl)) === 'me:graveyard', `the land should be discarded, it is in ${await where(hl)}`);
    assert((await where(gyc)) === 'me:battlefield', `the creature should be cast from the graveyard, it is in ${await where(gyc)}`);
    await tidy([six, gyc, hl]);
  });
  await r.step(page, 'Round 53: Raise the Palisade keeps the named type, protection from Humans, Peregrin Took sacrifices three Foods, flying until your next turn', async () => {
    await toMain();
    const pickOne = async (uid) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; await page.locator(`#fx-picker.open .fx-pick[data-uid="${uid}"]`).click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const pickMany = async (uids) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; for (const u of uids) { await page.locator(`#fx-picker.open .fx-pick[data-uid="${u}"]`).click(); await wait(page, 120); } await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const mk = (zone, seat, name, tl, oracle, extra) => page.evaluate(([z, st, n, t, o, x]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r53' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 0; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil']) delete c[k]; Object.assign(c, x || {}); if (z === 'libtop') s.players[st].zones.library.unshift(c); else s.players[st].zones[z].push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [zone, seat, name, tl, oracle, extra]);
    const perm = (seat, name, tl, oracle, extra) => mk('battlefield', seat, name, tl, oracle, extra);
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const cast = async (name, tl, oracle) => { const u = await inject(name, tl, oracle); await wait(page, 300); await handCard(u).click(); await wait(page, 500); return u; };
    // Raise the Palisade: every creature that isn't the chosen type goes back to its owner's hand
    const elf = await perm('me', 'Test Elf', 'Creature — Elf Druid', '', { power: '1', toughness: '1' });
    const gob = await perm('me', 'Test Goblin', 'Creature — Goblin', '', { power: '1', toughness: '1' });
    const bear = await perm('p2', 'Test Bear', 'Creature — Bear', '', { power: '2', toughness: '2' });
    await cast('Raise the Palisade', 'Sorcery', "Choose a creature type. Return all creatures that aren't of the chosen type to their owners' hands.");
    let asked = false;
    for (let i = 0; i < 20; i++) {
      const inp = page.locator('#dialog-modal.open #dialog-body input');
      if (await inp.count()) { asked = true; await inp.first().fill('Elf'); await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); await wait(page, 300); }
      if (!(await page.evaluate(() => Arena._state().stack.length))) break;
      await wait(page, 400);
    }
    await settle(); await wait(page, 400);
    assert(asked, 'Raise the Palisade should ask for a creature type');
    assert((await where(elf)) === 'me:battlefield', `the Elf should stay, it is in ${await where(elf)}`);
    assert((await where(gob)) === 'me:hand', `the Goblin should return to your hand, it is in ${await where(gob)}`);
    assert((await where(bear)) === 'p2:hand', `the opponent's Bear should return to their hand, it is in ${await where(bear)}`);
    await tidy([elf, gob, bear]);
    // Yawgmoth: protection from Humans stops a Human source from targeting it, but not a Bear
    const yaw = await perm('me', 'Yawgmoth, Thran Physician', 'Legendary Creature — Human Cleric', "Protection from Humans\nPay 1 life, Sacrifice another creature: Put a -1/-1 counter on up to one target creature and draw a card.\n{B}{B}, Discard a card: Proliferate.", { power: '2', toughness: '4' });
    const human = await perm('p2', 'Test Soldier', 'Creature — Human Soldier', '', { power: '1', toughness: '1' });
    const beast = await perm('p2', 'Test Beast', 'Creature — Beast', '', { power: '1', toughness: '1' });
    const ch = await page.evaluate(u => Arena._cands('p2', u), human);
    assert(!ch.includes('c:' + yaw), 'a Human source should not be able to target Yawgmoth');
    const cb = await page.evaluate(u => Arena._cands('p2', u), beast);
    assert(cb.includes('c:' + yaw), 'a Beast source should still be able to target Yawgmoth');
    await tidy([yaw, human, beast]);
    // Peregrin Took: sacrifice three Foods to draw a card
    const foods = [];
    for (let i = 0; i < 3; i++) foods.push(await perm('me', 'Food', 'Token Artifact — Food', '{2}, {T}, Sacrifice this artifact: You gain 3 life.', { isToken: true }));
    const pip = await perm('me', 'Peregrin Took', 'Legendary Creature — Halfling Citizen', 'If one or more tokens would be created under your control, those tokens plus an additional Food token are created instead.\nSacrifice three Foods: Draw a card.', { power: '2', toughness: '3' });
    const h0 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    await page.locator(`.seat-me .card[data-uid="${pip}"]`).click({ button: 'right' }); await wait(page, 300);
    await menuClick(page, 'draw a card'); await wait(page, 500);
    assert(await pickMany(foods), 'Peregrin Took should ask for three Foods to sacrifice');
    await drain();
    for (const u of foods) assert(!(await page.evaluate(x => Arena._state().players.me.zones.battlefield.some(c => c.uid === x), u)), 'each chosen Food should be sacrificed');
    const h1 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    assert(h1 === h0 + 1, `Peregrin Took should draw one card: hand ${h0} -> ${h1}`);
    await tidy(foods.concat([pip]));
    // flying until your next turn: it survives the end of this turn
    const kn = await perm('me', 'Test Knight', 'Creature — Human Knight', '', { power: '2', toughness: '2' });
    await cast('Test Wings', 'Sorcery', 'Creatures you control gain flying until your next turn.'); await drain();
    const fl = await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); return { fly: Arena._types(u).flying, eot: (c.eotKws || []).includes('flying'), nt: c.ntKws ? c.ntKws.kws : null }; }, kn);
    assert(fl.fly && !fl.eot && fl.nt && fl.nt.includes('flying'), 'the creature should have flying that lasts until your next turn: ' + JSON.stringify(fl));
    await tidy([kn]);
  });
  await r.step(page, 'Round 52: Moraug counts each attack, its landfall adds a combat that untaps, Mechanized Production copies its artifact without a false win', async () => {
    await toMain();
    const pickOne = async (uid) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; await page.locator(`#fx-picker.open .fx-pick[data-uid="${uid}"]`).click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const pickMany = async (uids) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; for (const u of uids) { await page.locator(`#fx-picker.open .fx-pick[data-uid="${u}"]`).click(); await wait(page, 120); } await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const mk = (zone, seat, name, tl, oracle, extra) => page.evaluate(([z, st, n, t, o, x]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r52' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 0; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil']) delete c[k]; Object.assign(c, x || {}); if (z === 'libtop') s.players[st].zones.library.unshift(c); else s.players[st].zones[z].push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [zone, seat, name, tl, oracle, extra]);
    const perm = (seat, name, tl, oracle, extra) => mk('battlefield', seat, name, tl, oracle, extra);
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const cast = async (name, tl, oracle) => { const u = await inject(name, tl, oracle); await wait(page, 300); await handCard(u).click(); await wait(page, 500); return u; };
    // Moraug: each creature you control gets +1/+0 for each time it attacked this turn
    const moraug = await perm('me', 'Moraug, Fury of Akoum', 'Legendary Creature — Minotaur Warrior', "Each creature you control gets +1/+0 for each time it has attacked this turn.\nLandfall — Whenever a land you control enters, if it's your main phase, there's an additional combat phase after this phase. At the beginning of that combat, untap all creatures you control.", { power: '6', toughness: '6' });
    const vet = await perm('me', 'Test Veteran', 'Creature — Soldier', '', { power: '2', toughness: '2' });
    const p0 = await page.evaluate(u => Arena._types(u).pt.power, vet);
    assert(p0 === 2, `before attacking the creature should have 2 power, it has ${p0}`);
    await page.evaluate(u => { const s = Arena._state(); const c = s.players.me.zones.battlefield.find(x => x.uid === u); c._attackN = { turn: s.turn, n: 2 }; Arena.openTool('dice'); Arena.closeTool(); }, vet);
    const p2 = await page.evaluate(u => Arena._types(u).pt.power, vet);
    assert(p2 === 4, `after attacking twice this turn the creature should have 4 power, it has ${p2}`);
    // Moraug landfall in your main phase sets up one more combat that untaps your creatures
    await page.evaluate(() => { Arena._state().extraCombat = null; });
    await page.evaluate(() => { Arena._state().players.me.landsThisTurn = 0; });
    const land = await inject('Test Plains', 'Basic Land — Plains', '({T}: Add {W}.)'); await wait(page, 300);
    await handCard(land).click(); await wait(page, 600); await drain();
    // "there's an additional combat phase after this phase" comes right after this main phase, with no extra main phase (CR 500.8)
    const ec = await page.evaluate(() => { const e = Arena._state().extraCombat; return e ? { n: e.n || 0, chain: e.chain || 0, untap: e.untap || [] } : null; });
    assert(ec && ec.n + ec.chain === 1 && ec.untap.includes('me'), 'a land entering in your main phase should add one combat that untaps your creatures: ' + JSON.stringify(ec));
    await page.evaluate(() => { Arena._state().extraCombat = null; });
    await tidy([moraug, vet, land]);
    // Mechanized Production: at your upkeep it copies the enchanted artifact; seven of a name is not a win
    const gizmos = [];
    for (let i = 0; i < 6; i++) gizmos.push(await perm('me', 'Test Gizmo', 'Artifact', ''));
    const mp = await perm('me', 'Mechanized Production', 'Enchantment — Aura', "Enchant artifact you control\nAt the beginning of your upkeep, create a token that's a copy of enchanted artifact. Then if you control eight or more artifacts with the same name as one another, you win the game.", { attachedTo: gizmos[0] });
    await page.evaluate(() => Arena._phase('upkeep', 'me')); await wait(page, 400); await drain();
    const gz = await page.evaluate(() => Arena._state().players.me.zones.battlefield.filter(c => c.name === 'Test Gizmo').length);
    assert(gz === 7, `Mechanized Production should add one copy of the Gizmo: 6 -> ${gz}`);
    const over = await page.evaluate(() => !!Arena._state().gameOver);
    assert(!over, 'seven Gizmos must not win the game');
    await page.evaluate(() => { const bf = Arena._state().players.me.zones.battlefield; for (let i = bf.length - 1; i >= 0; i--) if (bf[i].name === 'Test Gizmo') bf.splice(i, 1); });
    await tidy(gizmos.concat([mp]));
  });
  await r.step(page, 'Round 51: Expressive Iteration splits three cards, Essence Flux counters a Spirit, Mines of Moria exiles three graveyard cards, Herd Heirloom grants a card draw', async () => {
    await toMain();
    const pickOne = async (uid) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; await page.locator(`#fx-picker.open .fx-pick[data-uid="${uid}"]`).click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const pickMany = async (uids) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; for (const u of uids) { await page.locator(`#fx-picker.open .fx-pick[data-uid="${u}"]`).click(); await wait(page, 120); } await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const mk = (zone, seat, name, tl, oracle, extra) => page.evaluate(([z, st, n, t, o, x]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r51' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 0; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','eotTrigs','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy','playUntil']) delete c[k]; Object.assign(c, x || {}); if (z === 'libtop') s.players[st].zones.library.unshift(c); else s.players[st].zones[z].push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [zone, seat, name, tl, oracle, extra]);
    const perm = (seat, name, tl, oracle, extra) => mk('battlefield', seat, name, tl, oracle, extra);
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const cast = async (name, tl, oracle) => { const u = await inject(name, tl, oracle); await wait(page, 300); await handCard(u).click(); await wait(page, 500); return u; };
    // Expressive Iteration: of the top three, one goes to hand, one to the bottom, and the last is exiled and playable this turn
    const c3 = await mk('libtop', 'me', 'Test Third Card', 'Instant', '');
    const c2 = await mk('libtop', 'me', 'Test Second Card', 'Instant', '');
    const c1 = await mk('libtop', 'me', 'Test First Card', 'Instant', '');
    await cast('Expressive Iteration', 'Sorcery', 'Look at the top three cards of your library. Put one of them into your hand, put one of them on the bottom of your library, and exile one of them. You may play the exiled card this turn.');
    assert(await pickOne(c2), 'Expressive Iteration should ask which card goes to your hand');
    assert(await pickOne(c1), 'Expressive Iteration should ask which card goes on the bottom');
    await drain();
    assert((await where(c2)) === 'me:hand', `the chosen card should be in your hand, it is in ${await where(c2)}`);
    const bottom = await page.evaluate(u => { const l = Arena._state().players.me.zones.library; return l.length && l[l.length - 1].uid === u; }, c1);
    assert(bottom, 'the second chosen card should be on the bottom of your library');
    assert((await where(c3)) === 'me:exile', `the last card should be exiled, it is in ${await where(c3)}`);
    const pu = await page.evaluate(u => !!(Arena._state().players.me.zones.exile.find(x => x.uid === u) || {}).playUntil, c3);
    assert(pu, 'the exiled card should be playable this turn');
    await tidy([c1, c2, c3]);
    // Essence Flux: a Spirit comes back with a +1/+1 counter
    const spirit = await perm('me', 'Test Spirit', 'Creature — Spirit', '', { power: '1', toughness: '1' });
    await cast('Essence Flux', 'Instant', "Exile target creature you control, then return that card to the battlefield under its owner's control. If it's a Spirit, put a +1/+1 counter on it.");
    await page.locator(`.seat-me .card[data-uid="${spirit}"]`).click(); await wait(page, 400); await drain();
    const sc = await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); return c ? (c.counters || {})['+1/+1'] || 0 : -1; }, spirit);
    assert(sc === 1, `the Spirit should be back with one +1/+1 counter, it has ${sc}`);
    await tidy([spirit]);
    // Mines of Moria: exiling three cards from your graveyard is part of the cost
    const gy = [];
    for (let i = 0; i < 3; i++) gy.push(await mk('graveyard', 'me', 'Test Dust ' + i, 'Instant', ''));
    const mines = await perm('me', 'Mines of Moria', 'Legendary Land', 'Mines of Moria enters tapped unless you control a legendary creature.\n{T}: Add {R}.\n{3}{R}, {T}, Exile three cards from your graveyard: Create two Treasure tokens.');
    const tr0 = await page.evaluate(() => Arena._state().players.me.zones.battlefield.filter(c => /Treasure/.test(c.name || '')).length);
    await page.locator(`.seat-me .card[data-uid="${mines}"]`).click({ button: 'right' }); await wait(page, 300);
    await menuClick(page, 'treasure'); await wait(page, 500);
    assert(await pickMany(gy), 'Mines of Moria should ask for three graveyard cards to exile');
    await drain();
    for (const u of gy) assert((await where(u)) === 'me:exile', `each chosen graveyard card should be exiled, one is in ${await where(u)}`);
    const tr1 = await page.evaluate(() => Arena._state().players.me.zones.battlefield.filter(c => /Treasure/.test(c.name || '')).length);
    assert(tr1 === tr0 + 2, `Mines of Moria should make two Treasures: ${tr0} -> ${tr1}`);
    await page.evaluate(() => { const bf = Arena._state().players.me.zones.battlefield; for (let i = bf.length - 1; i >= 0; i--) if (bf[i].isToken && /Treasure/.test(bf[i].name || '')) bf.splice(i, 1); });
    await tidy(gy.concat([mines]));
    // Herd Heirloom: a big creature gains trample and "whenever this creature deals combat damage to a player, draw a card" this turn
    const big = await perm('me', 'Test Big Beast', 'Creature — Beast', '', { power: '5', toughness: '5' });
    const herd = await perm('me', 'Herd Heirloom', 'Artifact', '{T}: Add one mana of any color. Spend this mana only to cast a creature spell.\n{T}: Until end of turn, target creature you control with power 4 or greater gains trample and "Whenever this creature deals combat damage to a player, draw a card."');
    await page.locator(`.seat-me .card[data-uid="${herd}"]`).click({ button: 'right' }); await wait(page, 300);
    await menuClick(page, 'gains trample'); await wait(page, 500);
    await page.locator(`.seat-me .card[data-uid="${big}"]`).click(); await wait(page, 400); await drain();
    const gr = await page.evaluate(u => Arena._granted(u), big);
    assert(gr && gr.some(t => /combat damage to a player/.test(t)), 'the creature should have the card-draw trigger this turn: ' + JSON.stringify(gr));
    const kw = await page.evaluate(u => (Arena._state().players.me.zones.battlefield.find(x => x.uid === u) || {}).eotKws || [], big);
    assert(kw.includes('trample'), 'the creature should have trample this turn: ' + JSON.stringify(kw));
    await tidy([big, herd]);
  });
  await r.step(page, 'Round 50: The Ozolith keeps the counters of a creature that leaves, Kodama of the East Tree puts a cheaper permanent from your hand into play', async () => {
    await toMain();
    const pickOne = async (uid) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; await page.locator(`#fx-picker.open .fx-pick[data-uid="${uid}"]`).click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const mk = (zone, seat, name, tl, oracle, extra) => page.evaluate(([z, st, n, t, o, x]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r50' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 0; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig','_putBy']) delete c[k]; Object.assign(c, x || {}); s.players[st].zones[z].push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [zone, seat, name, tl, oracle, extra]);
    const perm = (seat, name, tl, oracle, extra) => mk('battlefield', seat, name, tl, oracle, extra);
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const toGy = async (uid) => { await page.locator(`.seat-me .card[data-uid="${uid}"]`).click({ button: 'right' }); await wait(page, 250); await page.locator('#card-ctx-menu .ctx-item.has-sub', { hasText: 'Move to' }).first().hover(); await wait(page, 150); await page.locator('#card-ctx-menu .ctx-submenu .ctx-item', { hasText: /^Graveyard/ }).first().click(); await wait(page, 400); };
    // The Ozolith: a creature with two +1/+1 counters leaves, and the counters move onto The Ozolith
    const oz = await perm('me', 'The Ozolith', 'Legendary Artifact', 'Whenever a creature you control leaves the battlefield, if it had counters on it, put those counters on The Ozolith.\nAt the beginning of combat on your turn, if The Ozolith has counters on it, you may move all counters from The Ozolith onto target creature.');
    const grown = await perm('me', 'Test Grown Bear', 'Creature — Bear', '', { power: '2', toughness: '2', counters: { '+1/+1': 2 } });
    const plain = await perm('me', 'Test Plain Bear', 'Creature — Bear', '', { power: '2', toughness: '2' });
    await toGy(grown); await drain();
    const oc1 = await page.evaluate(u => ((Arena._state().players.me.zones.battlefield.find(x => x.uid === u) || {}).counters || {})['+1/+1'] || 0, oz);
    assert(oc1 === 2, `The Ozolith should hold the two +1/+1 counters of the creature that left, it has ${oc1}`);
    await toGy(plain); await drain();
    const oc2 = await page.evaluate(u => ((Arena._state().players.me.zones.battlefield.find(x => x.uid === u) || {}).counters || {})['+1/+1'] || 0, oz);
    assert(oc2 === 2, `a creature with no counters leaving should change nothing on The Ozolith, it has ${oc2}`);
    await tidy([oz, grown, plain]);
    // Kodama of the East Tree: casting a mana value 3 creature lets you put a mana value 2 permanent from your hand into play, not a mana value 5 one, and that one does not chain
    const kod = await perm('me', 'Kodama of the East Tree', 'Legendary Creature — Spirit', "Reach\nWhenever another permanent you control enters, if it wasn't put onto the battlefield with this ability, you may put a permanent card with equal or lesser mana value from your hand onto the battlefield.", { power: '6', toughness: '6' });
    const pebble = await mk('hand', 'me', 'Test Pebble Golem', 'Artifact Creature — Golem', '', { cmc: 2, power: '1', toughness: '1' });
    const giant = await mk('hand', 'me', 'Test Hill Giant', 'Creature — Giant', '', { cmc: 5, power: '5', toughness: '5' });
    const bear = await inject('Test Kodama Bear', 'Creature — Bear', '');
    await page.evaluate(u => Object.assign(Arena._state().players.me.zones.hand.find(c => c.uid === u), { cmc: 3, power: '3', toughness: '3' }), bear);
    await wait(page, 300); await handCard(bear).click(); await wait(page, 500);
    for (let i = 0; i < 25 && !(await page.locator('#fx-picker.open').count()); i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); } else await wait(page, 300); }
    assert(await page.locator('#fx-picker.open').count(), 'Kodama of the East Tree should offer a permanent card from your hand');
    assert(!(await page.locator(`#fx-picker.open .fx-pick[data-uid="${giant}"]`).count()), 'Kodama should not offer the mana value 5 creature for a mana value 3 one');
    await pickOne(pebble); await drain();
    assert((await where(pebble)) === 'me:battlefield', `the mana value 2 permanent should be on the battlefield, it is in ${await where(pebble)}`);
    assert((await where(giant)) === 'me:hand', `the mana value 5 creature should stay in your hand, it is in ${await where(giant)}`);
    assert(!(await page.locator('#fx-picker.open').count()), 'the permanent Kodama put into play should not trigger Kodama again');
    await tidy([kod, pebble, giant, bear]);
  });
  await r.step(page, 'Round 49: Scrap Trawler returns a cheaper artifact, The Gitrog Monster, Coat of Arms, Demonic Consultation and Vesuva', async () => {
    await toMain();
    const pickOne = async (uid) => { for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200); if (!(await page.locator('#fx-picker.open').count())) return false; await page.locator(`#fx-picker.open .fx-pick[data-uid="${uid}"]`).click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); return true; };
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const mk = (zone, seat, name, tl, oracle, extra) => page.evaluate(([z, st, n, t, o, x]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r49' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.cmc = 0; c.manaCost = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen','_orig']) delete c[k]; Object.assign(c, x || {}); s.players[st].zones[z].push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [zone, seat, name, tl, oracle, extra]);
    const perm = (seat, name, tl, oracle, extra) => mk('battlefield', seat, name, tl, oracle, extra);
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const toGy = async (uid) => { await page.locator(`.seat-me .card[data-uid="${uid}"]`).click({ button: 'right' }); await wait(page, 250); await page.locator('#card-ctx-menu .ctx-item.has-sub', { hasText: 'Move to' }).first().hover(); await wait(page, 150); await page.locator('#card-ctx-menu .ctx-submenu .ctx-item', { hasText: /^Graveyard/ }).first().click(); await wait(page, 400); };
    // Scrap Trawler (mana value 3) dies: it may return an artifact card with lesser mana value, not a bigger one
    const trinket = await mk('graveyard', 'me', 'Test Trinket', 'Artifact', '', { cmc: 1 });
    const relic = await mk('graveyard', 'me', 'Test Relic', 'Artifact', '', { cmc: 5 });
    const trawl = await perm('me', 'Scrap Trawler', 'Artifact Creature — Construct', 'Whenever Scrap Trawler or another artifact you control is put into a graveyard from the battlefield, return to your hand target artifact card in your graveyard with lesser mana value.', { power: '3', toughness: '2', cmc: 3 });
    await toGy(trawl);
    for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200);
    if (await page.locator('#fx-picker.open').count()) {
      assert(!(await page.locator(`#fx-picker.open .fx-pick[data-uid="${relic}"]`).count()), 'Scrap Trawler should not offer the mana value 5 artifact');
      await pickOne(trinket);
    }
    await drain();
    assert((await where(trinket)) === 'me:hand', `Scrap Trawler dying should return the cheaper artifact to your hand, it is in ${await where(trinket)}`);
    assert((await where(relic)) === 'me:graveyard', `the mana value 5 artifact should stay in the graveyard, it is in ${await where(relic)}`);
    await tidy([trinket, relic, trawl]);
    // The Gitrog Monster enters: you sacrifice a land to keep it, and the land card hitting your graveyard draws a card
    const swamp = await perm('me', 'Test Swamp', 'Basic Land — Swamp', '({T}: Add {B}.)');
    const h0 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    const git = await inject('The Gitrog Monster', 'Legendary Creature — Frog Horror', 'Deathtouch\nWhen The Gitrog Monster enters, sacrifice it unless you sacrifice a land.\nAt the beginning of your upkeep, sacrifice The Gitrog Monster unless you sacrifice a land.\nYou may play an additional land on each of your turns.\nWhenever one or more land cards are put into your graveyard from anywhere, draw a card.');
    await page.evaluate(u => Object.assign(Arena._state().players.me.zones.hand.find(c => c.uid === u), { power: '6', toughness: '6' }), git);
    await wait(page, 300); await handCard(git).click(); await wait(page, 500);
    for (let i = 0; i < 20 && !(await page.locator('#dialog-modal.open').count()) && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 300);
    if (await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').count()) { await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); await wait(page, 400); }
    await pickOne(swamp);
    await drain();
    assert((await where(git)) === 'me:battlefield', `The Gitrog Monster should stay after you sacrifice a land, it is in ${await where(git)}`);
    assert((await where(swamp)) === 'me:graveyard', `the land should be sacrificed, it is in ${await where(swamp)}`);
    const h1 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    assert(h1 === h0 + 1, `the land going to your graveyard should draw a card (hand ${h0} before The Gitrog Monster was put in it, ${h1} after it was cast)`);
    await tidy([git, swamp]);
    // Coat of Arms: two Kithkin are each 2/2, a lone Homunculus stays 1/1
    const k1 = await perm('me', 'Test Kithkin One', 'Creature — Kithkin', '', { power: '1', toughness: '1' });
    const k2 = await perm('p2', 'Test Kithkin Two', 'Creature — Kithkin', '', { power: '1', toughness: '1' });
    const hom = await perm('me', 'Test Homunculus', 'Creature — Homunculus', '', { power: '1', toughness: '1' });
    const coat = await perm('me', 'Coat of Arms', 'Artifact', 'Each creature gets +1/+1 for each other creature on the battlefield that shares at least one creature type with it.');
    const kpt = await page.evaluate(u => Arena._types(u).pt, k1), hpt = await page.evaluate(u => Arena._types(u).pt, hom);
    assert(kpt && kpt.power === 2 && kpt.toughness === 2, 'a Kithkin with another Kithkin out should be 2/2: ' + JSON.stringify(kpt));
    assert(hpt && hpt.power === 1 && hpt.toughness === 1, 'the Homunculus shares a type with nothing, so it stays 1/1: ' + JSON.stringify(hpt));
    await tidy([k1, k2, hom, coat]);
    // Demonic Consultation: name a card, six go to exile, then it reveals until the named card
    await page.evaluate(() => { const lib = Arena._state().players.me.zones.library; if (lib[8]) lib[8].name = 'Test Needle'; });
    const lib0 = await page.evaluate(() => Arena._state().players.me.zones.library.length);
    const needle = await page.evaluate(() => (Arena._state().players.me.zones.library[8] || {}).uid);
    const dc = await inject('Demonic Consultation', 'Instant', 'Choose a card name. Exile the top six cards of your library, then reveal cards from the top of your library until you reveal a card with the chosen name. Put that card into your hand and exile all other cards revealed this way.');
    await wait(page, 300); await handCard(dc).click(); await wait(page, 500);
    for (let i = 0; i < 20 && !(await page.locator('#dialog-modal.open #dialog-body input').count()); i++) await wait(page, 300);
    assert(await page.locator('#dialog-modal.open #dialog-body input').count(), 'Demonic Consultation should ask for a card name');
    await page.fill('#dialog-modal.open #dialog-body input', 'Test Needle'); await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); await wait(page, 500); await drain();
    assert((await where(needle)) === 'me:hand', `the named card should be in your hand, it is in ${await where(needle)}`);
    const lib1 = await page.evaluate(() => Arena._state().players.me.zones.library.length);
    assert(lib1 === lib0 - 9, `six exiled, two more revealed and exiled, and the named card taken: library ${lib0} -> ${lib1}`);
    // Vesuva: played as a copy of a land, and it enters tapped
    const shrine = await perm('me', 'Test Shrine', 'Land', '{T}: Add {W}.');
    await page.evaluate(() => { const me = Arena._state().players.me; me.landsThisTurn = 0; });
    const ves = await inject('Vesuva', 'Land', 'You may have Vesuva enter tapped as a copy of any land on the battlefield.');
    await wait(page, 300); await handCard(ves).click(); await wait(page, 500);
    assert(await pickOne(shrine), 'Vesuva should ask which land to copy');
    await drain();
    const vc = await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); return c ? { name: c.name, tapped: !!c.tapped } : null; }, ves);
    assert(vc && vc.name === 'Test Shrine' && vc.tapped, 'Vesuva should be a tapped copy of the land: ' + JSON.stringify(vc));
    await tidy([shrine, ves]);
  });
  await r.step(page, 'Round 48: Banner of Kinship counts your creatures of the chosen type, Cut a Deal, Delney doubles a small creature trigger, Cyberdrive Awakener animates artifacts', async () => {
    await toMain();
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const perm = (seat, name, tl, oracle, extra) => page.evaluate(([st, n, t, o, x]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r48' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.colors = ''; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','chosen']) delete c[k]; Object.assign(c, x || {}); s.players[st].zones.battlefield.push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [seat, name, tl, oracle, extra]);
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const castFree = async (name, tl, oracle, extra) => { const u = await inject(name, tl, oracle); if (extra) await page.evaluate(([id, x]) => Object.assign(Arena._state().players.me.zones.hand.find(c => c.uid === id), x), [u, extra]); await wait(page, 300); await handCard(u).click(); await wait(page, 400); return u; };
    // Banner of Kinship: choose Elf with two Elves out, so it gets two counters and each Elf gets +2/+2
    const e1 = await perm('me', 'Test Elf One', 'Creature — Elf Warrior', '', { power: '1', toughness: '1' });
    const e2 = await perm('me', 'Test Elf Two', 'Creature — Elf Druid', '', { power: '1', toughness: '1' });
    const ban = await inject('Banner of Kinship', 'Artifact', 'As Banner of Kinship enters, choose a creature type. Banner of Kinship enters with a fellowship counter on it for each creature you control of the chosen type.\nCreatures you control of the chosen type get +1/+1 for each fellowship counter on Banner of Kinship.');
    await wait(page, 300); await handCard(ban).click(); await wait(page, 600);
    for (let i = 0; i < 10 && !(await page.locator('#dialog-modal.open #dialog-body input').count()); i++) await wait(page, 300);
    assert(await page.locator('#dialog-modal.open #dialog-body input').count(), 'Banner of Kinship should ask for a creature type');
    await page.fill('#dialog-modal.open #dialog-body input', 'Elf'); await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); await wait(page, 500); await drain();
    const fc = await page.evaluate(u => ((Arena._state().players.me.zones.battlefield.find(x => x.uid === u) || {}).counters || {}).fellowship || 0, ban);
    assert(fc === 2, `Banner of Kinship should enter with 2 fellowship counters for 2 Elves, it has ${fc}`);
    const ept = await page.evaluate(u => Arena._types(u).pt, e1);
    assert(ept && ept.power === 3 && ept.toughness === 3, 'each Elf should be 3/3 with two fellowship counters: ' + JSON.stringify(ept));
    await tidy([e1, e2, ban]);
    // Cut a Deal: the opponent draws one, and you draw one for them
    const hd = () => page.evaluate(() => ({ me: Arena._state().players.me.zones.hand.length, p2: Arena._state().players.p2.zones.hand.length }));
    const d0 = await hd();
    await castFree('Cut a Deal', 'Sorcery', 'Each opponent draws a card, then you draw a card for each opponent who drew a card this way.'); await drain();
    const d1 = await hd();
    assert(d1.p2 === d0.p2 + 1 && d1.me === d0.me + 1, `Cut a Deal: the opponent and you should each draw one: ${JSON.stringify(d0)} -> ${JSON.stringify(d1)}`);
    // Delney: a power-1 creature's trigger happens twice
    const del = await perm('me', 'Delney, Streetwise Lookout', 'Legendary Creature — Human Scout', "Creatures you control with power 2 or less can't be blocked by creatures with power 3 or greater.\nIf an ability of a creature you control with power 2 or less triggers, that ability triggers an additional time.", { power: '2', toughness: '2' });
    const watcher = await perm('me', 'Test Watcher', 'Creature — Human Cleric', 'Whenever another creature you control enters, you gain 1 life.', { power: '1', toughness: '1' });
    const l0 = await life('me');
    const pup = await castFree('Test Pup', 'Creature — Dog', '', { power: '1', toughness: '1' }); await drain(); await drain();
    assert((await life('me')) === l0 + 2, `with Delney, the 1-power Watcher's trigger should happen twice: life ${l0} -> ${await life('me')}`);
    await tidy([del, watcher, pup]);
    // Cyberdrive Awakener: a noncreature artifact becomes a 4/4 artifact creature, with flying from the Awakener
    const rock = await perm('me', 'Test Rock', 'Artifact', '{T}: Add {C}.');
    const cyb = await castFree('Cyberdrive Awakener', 'Artifact Creature — Construct', 'Flying\nOther artifact creatures you control have flying.\nWhen Cyberdrive Awakener enters, until end of turn, each noncreature artifact you control becomes an artifact creature with base power and toughness 4/4.', { power: '4', toughness: '4' }); await drain(); await drain();
    const rt = await page.evaluate(u => Arena._types(u), rock);
    assert(rt && rt.creature && rt.pt && rt.pt.power === 4 && rt.pt.toughness === 4 && rt.flying, 'the artifact should be a 4/4 flying artifact creature: ' + JSON.stringify(rt));
    await tidy([rock, cyb]);
  });
  await r.step(page, 'Round 47: Approach of the Second Sun goes seventh from the top and then wins; boast needs an attack and Birgi allows it twice', async () => {
    await toMain();
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const perm = (seat, name, tl, oracle, extra) => page.evaluate(([st, n, t, o, x]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r47' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords','_attackedTurn','_abUsed','_abUsedN']) delete c[k]; Object.assign(c, x || {}); s.players[st].zones.battlefield.push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [seat, name, tl, oracle, extra]);
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const castFree = async (name, tl, oracle) => { const u = await inject(name, tl, oracle); await wait(page, 300); await handCard(u).click(); await wait(page, 400); return u; };
    const APPROACH = "If this spell was cast from your hand and you've cast another spell named Approach of the Second Sun this game, you win the game. Otherwise, put Approach of the Second Sun into its owner's library seventh from the top and you gain 7 life.";
    // the first Approach: seventh from the top of your library, and 7 life
    const l0 = await life('me');
    const a1 = await castFree('Approach of the Second Sun', 'Sorcery', APPROACH); await drain();
    const pos = await page.evaluate(u => Arena._state().players.me.zones.library.findIndex(x => x.uid === u), a1);
    assert(pos === 6, `the first Approach should be seventh from the top of your library, it is at ${pos} (${await where(a1)})`);
    assert((await life('me')) === l0 + 7, `the first Approach should gain 7 life: ${l0} -> ${await life('me')}`);
    assert(!(await page.evaluate(() => Arena._state().gameOver)), 'the first Approach should not win the game');
    // the second Approach cast from your hand wins
    await castFree('Approach of the Second Sun', 'Sorcery', APPROACH); await drain();
    const won = await page.evaluate(() => Arena._state().gameOver);
    assert(won, 'the second Approach of the Second Sun cast from your hand should win the game');
    assert(/Victory/.test(await page.locator('#go-kicker').textContent()), 'the game-over screen does not say Victory');
    await page.evaluate(() => { const s = Arena._state(); s.gameOver = false; s.keepPlaying = false; Object.values(s.players).forEach(p => { p.eliminated = false; }); const o = document.getElementById('sandbox-game-over'); if (o) o.classList.remove('open'); Arena.openTool('dice'); Arena.closeTool(); });
    await page.evaluate(() => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (z[i].name === 'Approach of the Second Sun') z.splice(i, 1); })); });
    await wait(page, 300);
    // boast: refused until the creature has attacked this turn, then once a turn, twice with Birgi
    const ber = await perm('me', 'Test Berserker', 'Creature — Human Berserker', 'Boast — {1}: You gain 1 life. (Activate only if this creature attacked this turn and only once each turn.)', { power: '2', toughness: '2' });
    const use = async () => { await page.locator(`.seat-me .card[data-uid="${ber}"]`).click({ button: 'right' }); await wait(page, 250); const it = page.locator('#card-ctx-menu .ctx-item', { hasText: 'gain 1 life' }); if (!(await it.count())) { await page.keyboard.press('Escape'); return false; } await it.first().click(); await wait(page, 400); await drain(); return true; };
    // in the default Assist mode a limit only warns; Strict mode refuses, which is what these checks look at
    const rulesWas = await page.evaluate(() => Arena._rules('strict'));
    const b0 = await life('me');
    await use();
    assert((await life('me')) === b0, `boast should be refused before the creature attacks: ${b0} -> ${await life('me')}`);
    await page.evaluate(u => { const s = Arena._state(); s.players.me.zones.battlefield.find(x => x.uid === u)._attackedTurn = s.turn; }, ber);
    await use();
    assert((await life('me')) === b0 + 1, `boast should work after the creature attacked: ${b0} -> ${await life('me')}`);
    await use();
    assert((await life('me')) === b0 + 1, `boast should work only once a turn: ${b0} -> ${await life('me')}`);
    const birgi = await perm('me', 'Birgi, God of Storytelling', 'Legendary Creature — God', "Whenever you cast a spell, add {R}. Until end of turn, you don't lose this mana as steps and phases end.\nCreatures you control can boast twice.", { power: '3', toughness: '3' });
    await use();
    assert((await life('me')) === b0 + 2, `with Birgi, the creature should boast a second time: ${b0} -> ${await life('me')}`);
    await use();
    assert((await life('me')) === b0 + 2, `with Birgi, a third boast should be refused: ${b0} -> ${await life('me')}`);
    await page.evaluate(m => Arena._rules(m), rulesWas);
    await tidy([ber, birgi]);
  });
  await r.step(page, "Round 46: Alhammarret's Archive, Bloodletter, Ojer Taq with Peregrin Took, Thousand-Year Elixir, Metallic Mimic and Annie Joins Up", async () => {
    await toMain();
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const perm = (seat, name, tl, oracle, extra) => page.evaluate(([st, n, t, o, x]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r46' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords']) delete c[k]; Object.assign(c, x || {}); s.players[st].zones.battlefield.push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [seat, name, tl, oracle, extra]);
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const castFree = async (name, tl, oracle) => { const u = await inject(name, tl, oracle); await wait(page, 300); await handCard(u).click(); await wait(page, 400); return u; };
    // Alhammarret's Archive: gaining 3 life gains 6
    const arch = await perm('me', "Alhammarret's Archive", 'Legendary Artifact', 'If you would gain life, you gain twice that much life instead.\nIf you would draw a card except the first one you draw in each of your draw steps, draw two cards instead.');
    const l0 = await life('me');
    await castFree('Test Heal Spell', 'Sorcery', 'You gain 3 life.'); await drain();
    assert((await life('me')) === l0 + 6, `with the Archive, gaining 3 life should gain 6: ${l0} -> ${await life('me')}`);
    await tidy([arch]);
    // Bloodletter of Aclazotz: on your turn the opponent loses twice as much
    const blood = await perm('me', 'Bloodletter of Aclazotz', 'Creature — Vampire Demon', 'Flying\nIf an opponent would lose life during your turn, they lose twice that much life instead.', { power: '2', toughness: '4' });
    const o0 = await life('p2');
    await castFree('Test Drain Spell', 'Sorcery', 'Each opponent loses 2 life.'); await drain();
    assert((await life('p2')) === o0 - 4, `with Bloodletter, losing 2 life on your turn should be 4: ${o0} -> ${await life('p2')}`);
    await tidy([blood]);
    // Ojer Taq triples creature tokens, and Peregrin Took adds a Food
    const ojer = await perm('me', 'Ojer Taq, Deepest Foundation', 'Legendary Creature — God', 'Vigilance\nIf one or more creature tokens would be created under your control, three times that many of those tokens are created instead.', { power: '6', toughness: '6' });
    const pip = await perm('me', 'Peregrin Took', 'Legendary Creature — Halfling Citizen', 'If one or more tokens would be created under your control, those tokens plus an additional Food token are created instead.', { power: '2', toughness: '3' });
    const count = () => page.evaluate(() => { const bf = Arena._state().players.me.zones.battlefield; return { sol: bf.filter(c => c.isToken && /Soldier/.test(c.name + ' ' + c.typeLine)).length, food: bf.filter(c => c.isToken && /Food/.test(c.name)).length }; });
    const c0 = await count();
    await castFree('Test Token Spell', 'Sorcery', 'Create a 1/1 white Soldier creature token.'); await drain();
    const c1 = await count();
    assert(c1.sol - c0.sol === 3 && c1.food - c0.food === 1, `Ojer Taq and Peregrin Took should make 3 Soldiers and a Food: ${JSON.stringify(c0)} -> ${JSON.stringify(c1)}`);
    await page.evaluate(() => { const bf = Arena._state().players.me.zones.battlefield; for (let i = bf.length - 1; i >= 0; i--) if (bf[i].isToken) bf.splice(i, 1); });
    await tidy([ojer, pip]);
    // Thousand-Year Elixir: a creature that just arrived can use its {T} ability
    const elix = await perm('me', 'Thousand-Year Elixir', 'Artifact', 'You may activate abilities of creatures you control as though those creatures had haste.\n{1}, {T}: Untap target creature.');
    const sage = await perm('me', 'Test Sage', 'Creature — Human Wizard', '{T}: Draw a card.', { power: '1', toughness: '1', sick: true });
    const h0 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    await page.locator(`.seat-me .card[data-uid="${sage}"]`).click({ button: 'right' }); await wait(page, 250);
    const dr = page.locator('#card-ctx-menu .ctx-item', { hasText: 'Draw a card' });
    assert(await dr.count(), 'the new creature should offer its {T} ability');
    await dr.first().click(); await wait(page, 400); await drain();
    const h1 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    assert(h1 === h0 + 1, `with the Elixir, a creature that just arrived should tap to draw: hand ${h0} -> ${h1}`);
    await tidy([elix, sage]);
    // Metallic Mimic (Elf) gives an entering Elf a +1/+1 counter; Annie Joins Up doubles a legendary creature's trigger
    const mimic = await perm('me', 'Metallic Mimic', 'Artifact Creature — Shapeshifter', 'As Metallic Mimic enters, choose a creature type.\nMetallic Mimic is the chosen type in addition to its other types.\nEach other creature you control of the chosen type enters with an additional +1/+1 counter on it.', { power: '2', toughness: '1', chosen: 'Elf' });
    const lord = await perm('me', 'Test Lord', 'Legendary Creature — Human Noble', 'Whenever another creature you control enters, you gain 1 life.', { power: '2', toughness: '2' });
    const annie = await perm('me', 'Annie Joins Up', 'Legendary Enchantment', 'If a triggered ability of a legendary creature you control triggers, that ability triggers an additional time.');
    const elf = await inject('Test Elf', 'Creature — Elf Warrior', ''); await page.evaluate(u => { const c = Arena._state().players.me.zones.hand.find(x => x.uid === u); c.power = '1'; c.toughness = '1'; }, elf); await wait(page, 200);
    const l1 = await life('me');
    await handCard(elf).click(); await wait(page, 400); await drain(); await drain();
    assert((await where(elf)) === 'me:battlefield', `the Elf should be on the battlefield, it is in ${await where(elf)}`);
    const ec = await page.evaluate(u => (Arena._state().players.me.zones.battlefield.find(x => x.uid === u).counters || {})['+1/+1'] || 0, elf);
    assert(ec === 1, `Metallic Mimic should give the Elf a +1/+1 counter, it has ${ec}`);
    assert((await life('me')) === l1 + 2, `Annie Joins Up should make the legendary creature's trigger happen twice: life ${l1} -> ${await life('me')}`);
    await tidy([mimic, lord, annie, elf]);
  });
  await r.step(page, 'Round 45: Narset, Xorn, Kami, Mindcrank, Cruel Celebrant, Colossus Hammer, Blightsteel and Devoted Druid', async () => {
    await toMain();
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const perm = (seat, name, tl, oracle, extra) => page.evaluate(([st, n, t, o, x]) => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'r45' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = t; c.oracle = o; c.oracleText = o; c.oracle_text = o; c.faces = null; c.power = null; c.toughness = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.owner = st; c.row = /Creature/.test(t) ? 'front' : 'back'; for (const k of ['eotKws','eotFlags','kwWire','protChosen','attachedTo','faceDown','isToken','_sb','keywords']) delete c[k]; Object.assign(c, x || {}); s.players[st].zones.battlefield.push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; }, [seat, name, tl, oracle, extra]);
    const tidy = (uids) => page.evaluate(us => { const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (us.includes(z[i].uid)) z.splice(i, 1); })); Arena.openTool('dice'); Arena.closeTool(); }, uids);
    const castFree = async (name, tl, oracle) => { const u = await inject(name, tl, oracle); await wait(page, 300); await handCard(u).click(); await wait(page, 400); return u; };
    // Narset, Parter of Veils on the opponent's side: you draw one card this turn, not two
    const narset = await perm('p2', 'Narset, Parter of Veils', 'Legendary Planeswalker — Narset', "Each opponent can't draw more than one card each turn.", { counters: { loyalty: 5 } });
    const h0 = await page.evaluate(() => { const me = Arena._state().players.me; me._drawT = Arena._state().turn; me._drawN = 0; return me.zones.hand.length; });
    await page.evaluate(() => { Arena.drawCard(); Arena.drawCard(); });
    await wait(page, 300);
    const h1 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    assert(h1 === h0 + 1, `with Narset out you should draw only one card this turn: hand ${h0} -> ${h1}`);
    await tidy([narset]);
    // Xorn: a Treasure you make comes with one more
    const xorn = await perm('me', 'Xorn', 'Creature — Elemental', 'If you would create one or more Treasure tokens, instead create those tokens plus an additional Treasure token.', { power: '3', toughness: '2' });
    const t0 = await page.evaluate(() => Arena._state().players.me.zones.battlefield.filter(c => c.name === 'Treasure').length);
    await castFree('Test Treasure Spell', 'Sorcery', 'Create a Treasure token.'); await drain();
    const t1 = await page.evaluate(() => Arena._state().players.me.zones.battlefield.filter(c => c.name === 'Treasure').length);
    assert(t1 - t0 === 2, `with Xorn, one Treasure should become two: ${t0} -> ${t1}`);
    await page.evaluate(() => { const bf = Arena._state().players.me.zones.battlefield; for (let i = bf.length - 1; i >= 0; i--) if (bf[i].name === 'Treasure') bf.splice(i, 1); });
    await tidy([xorn]);
    // Kami of Whispered Hopes: a +1/+1 counter on a noncreature artifact becomes two
    const kami = await perm('me', 'Kami of Whispered Hopes', 'Creature — Spirit', 'If one or more +1/+1 counters would be put on a permanent you control, that many plus one +1/+1 counters are put on that permanent instead.', { power: '2', toughness: '2' });
    const relic = await perm('me', 'Test Relic', 'Artifact', '');
    await castFree('Test Counter Spell', 'Instant', 'Put a +1/+1 counter on target artifact.');
    for (let i = 0; i < 10 && !(await choosing()); i++) await wait(page, 200);
    await page.locator(`.seat-me .card[data-uid="${relic}"]`).click(); await wait(page, 300);
    await drain();
    const rc = await page.evaluate(u => { for (const p of Object.values(Arena._state().players)) { const c = p.zones.battlefield.find(x => x.uid === u); if (c) return (c.counters || {})['+1/+1'] || 0; } return -1; }, relic);
    assert(rc === 2, `Kami should make one +1/+1 counter on an artifact into two, it has ${rc}`);
    await tidy([kami, relic]);
    // Mindcrank: the opponent loses 2 life, so they mill 2
    const crank = await perm('me', 'Mindcrank', 'Artifact', 'Whenever an opponent loses life, that player mills that many cards. (Damage dealt by sources without infect causes loss of life.)');
    const g0 = await page.evaluate(() => Arena._state().players.p2.zones.graveyard.length);
    const l0 = await life('p2');
    await castFree('Test Drain Spell', 'Sorcery', 'Each opponent loses 2 life.'); await drain();
    const g1 = await page.evaluate(() => Arena._state().players.p2.zones.graveyard.length);
    assert((await life('p2')) === l0 - 2, `the opponent should lose 2 life, ${l0} -> ${await life('p2')}`);
    assert(g1 - g0 === 2, `Mindcrank should mill the opponent 2: graveyard ${g0} -> ${g1}`);
    await tidy([crank]);
    // Cruel Celebrant: your planeswalker dying drains each opponent 1
    const cel = await perm('me', 'Cruel Celebrant', 'Creature — Vampire', 'Whenever Cruel Celebrant or another creature or planeswalker you control dies, each opponent loses 1 life and you gain 1 life.', { power: '1', toughness: '2' });
    const pw = await perm('me', 'Test Walker', 'Legendary Planeswalker — Test', '', { counters: { loyalty: 3 } });
    const me0 = await life('me'), op0 = await life('p2');
    await page.locator(`.seat-me .card[data-uid="${pw}"]`).click({ button: 'right' }); await wait(page, 250);
    await page.locator('#card-ctx-menu .ctx-item.has-sub', { hasText: 'Move to' }).first().hover(); await wait(page, 150); await page.locator('#card-ctx-menu .ctx-submenu .ctx-item', { hasText: /^Graveyard/ }).first().click(); await wait(page, 400);
    await drain();
    assert((await life('me')) === me0 + 1 && (await life('p2')) === op0 - 1, `a planeswalker dying should drain 1: you ${me0} -> ${await life('me')}, opponent ${op0} -> ${await life('p2')}`);
    await tidy([cel, pw]);
    // Colossus Hammer: +10/+10 and the creature loses flying
    const bird = await perm('me', 'Test Bird', 'Creature — Bird', 'Flying', { power: '1', toughness: '1', keywords: ['Flying'] });
    assert((await page.evaluate(u => Arena._types(u), bird)).flying, 'the bird should fly before the Hammer');
    const hammer = await perm('me', 'Colossus Hammer', 'Artifact — Equipment', 'Equipped creature gets +10/+10 and loses flying.\nEquip {8}');
    await page.evaluate(([h, b]) => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === h); c.attachedTo = b; Arena.openTool('dice'); Arena.closeTool(); }, [hammer, bird]); await wait(page, 300);
    const bt = await page.evaluate(u => Arena._types(u), bird);
    assert(!bt.flying && bt.pt && bt.pt.power === 11 && bt.pt.toughness === 11, `the equipped bird should be an 11/11 without flying: ${JSON.stringify(bt)}`);
    await tidy([bird, hammer]);
    // Blightsteel Colossus: put into a graveyard, it shuffles into your library instead
    const blight = await perm('me', 'Blightsteel Colossus', 'Artifact Creature — Phyrexian Golem', "Trample, infect, indestructible\nIf Blightsteel Colossus would be put into a graveyard from anywhere, reveal Blightsteel Colossus and shuffle it into its owner's library instead.", { power: '11', toughness: '11' });
    await page.locator(`.seat-me .card[data-uid="${blight}"]`).click({ button: 'right' }); await wait(page, 250);
    await page.locator('#card-ctx-menu .ctx-item.has-sub', { hasText: 'Move to' }).first().hover(); await wait(page, 150); await page.locator('#card-ctx-menu .ctx-submenu .ctx-item', { hasText: /^Graveyard/ }).first().click(); await wait(page, 400);
    await drain();
    assert((await where(blight)) === 'me:library', `Blightsteel should shuffle into the library, it is in ${await where(blight)}`);
    await tidy([blight]);
    // Devoted Druid: put a -1/-1 counter on it to untap it
    const druid = await perm('me', 'Devoted Druid', 'Creature — Elf Druid', '{T}: Add {G}.\nPut a -1/-1 counter on Devoted Druid: Untap Devoted Druid.', { power: '0', toughness: '2', tapped: true });
    await page.locator(`.seat-me .card[data-uid="${druid}"]`).click({ button: 'right' }); await wait(page, 250);
    const un = page.locator('#card-ctx-menu .ctx-item', { hasText: '-1/-1 counter' });
    assert(await un.count(), 'Devoted Druid should offer its untap ability');
    await un.first().click(); await wait(page, 400);
    await drain();
    const dd = await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); return c ? { tapped: !!c.tapped, minus: (c.counters || {})['-1/-1'] || 0 } : null; }, druid);
    assert(dd && !dd.tapped && dd.minus === 1, `Devoted Druid should be untapped with one -1/-1 counter: ${JSON.stringify(dd)}`);
    await tidy([druid]);
  });
  await r.step(page, "Round 44: Sevinne's Reclamation with flashback copies itself for new targets; Dawn's Truce gives you hexproof", async () => {
    await toMain();
    const picker = async (uid) => {
      for (let i = 0; i < 25 && !(await page.locator('#fx-picker.open').count()); i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } await settle(); await wait(page, 200); }
      assert(await page.locator('#fx-picker.open').count(), `no card picker opened${uid ? ' for ' + uid : ''}`);
      if (uid) { await page.locator(`#fx-picker.open .fx-pick[data-uid="${uid}"]`).click(); await wait(page, 150); }
      await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400);
    };
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    // three cheap permanent cards in the graveyard, Sevinne's Reclamation on top
    const ids = await page.evaluate(() => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const mk = (n, tl, cmc) => { const c = JSON.parse(JSON.stringify(src)); c.uid = 'sev' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = tl; c.cmc = cmc; c.manaCost = '{' + cmc + '}'; c.oracle = ''; c.oracleText = ''; c.oracle_text = ''; c.power = null; c.toughness = null; c.faces = null; c.owner = 'me'; c.counters = {}; s.players.me.zones.graveyard.push(c); return c.uid; }; return [mk('Test Relic A', 'Artifact', 1), mk('Test Relic B', 'Artifact', 2), mk('Test Relic C', 'Artifact', 3)]; });
    const sev = await inject("Sevinne's Reclamation", 'Sorcery', "Return up to two target permanent cards with mana value 3 or less from your graveyard to the battlefield. If this spell was cast from a graveyard, you may copy this spell and may choose new targets for the copy.\nFlashback {4}{W}"); await wait(page, 300);
    await page.evaluate(u => { const s = Arena._state(); const h = s.players.me.zones.hand; const i = h.findIndex(c => c.uid === u); const c = h.splice(i, 1)[0]; c.cmc = 1; c.manaCost = '{W}'; s.players.me.zones.graveyard.push(c); Arena.openTool('dice'); Arena.closeTool(); }, sev); await wait(page, 300);
    await page.locator('.seat-me .pile-graveyard').click({ button: 'right' }); await wait(page, 300);
    const fb = page.locator('#card-ctx-menu .ctx-item', { hasText: 'flashback' });
    assert(await fb.count(), "Sevinne's Reclamation in the graveyard should offer Cast with flashback");
    await fb.first().click(); await wait(page, 400);
    await picker(ids[0]);   // first target: Relic A
    await picker(null);     // no second target
    await settle(); await wait(page, 400);
    assert(['me:stack', 'stack'].includes(await where(sev)), `Sevinne's Reclamation should be on the stack, it is in ${await where(sev)}`);
    // it resolves: Relic A returns, then you're asked whether to copy it, and the copy picks Relic B
    await picker(ids[1]);
    await picker(null);
    await drain(); await drain();
    assert((await where(ids[0])) === 'me:battlefield', `Relic A should be back, it is in ${await where(ids[0])}`);
    assert((await where(ids[1])) === 'me:battlefield', `the copy should return Relic B, it is in ${await where(ids[1])}`);
    assert((await where(ids[2])) === 'me:graveyard', `Relic C was never chosen, it is in ${await where(ids[2])}`);
    assert((await where(sev)) === 'me:exile', `a flashback spell is exiled as it resolves, it is in ${await where(sev)}`);
    // cast from your hand, it makes no copy
    const ids2 = await page.evaluate(() => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'sev' + Math.floor(Math.random() * 1e7); c.name = 'Test Relic D'; c.typeLine = 'Artifact'; c.cmc = 1; c.oracle = ''; c.oracleText = ''; c.oracle_text = ''; c.power = null; c.toughness = null; c.faces = null; c.owner = 'me'; c.counters = {}; s.players.me.zones.graveyard.push(c); return c.uid; });
    const sev2 = await inject("Sevinne's Reclamation", 'Sorcery', "Return up to two target permanent cards with mana value 3 or less from your graveyard to the battlefield. If this spell was cast from a graveyard, you may copy this spell and may choose new targets for the copy.\nFlashback {4}{W}"); await wait(page, 300);
    await handCard(sev2).click(); await wait(page, 400);
    await picker(ids2);
    await picker(null);
    await drain(); await drain();
    assert(!(await page.locator('#fx-picker.open').count()), 'cast from your hand, it should not offer a copy');
    assert((await where(ids2)) === 'me:battlefield' && (await where(ids[2])) === 'me:graveyard', `only Relic D should return: D ${await where(ids2)}, C ${await where(ids[2])}`);
    // Dawn's Truce: you and your permanents have hexproof until end of turn
    const dt = await inject("Dawn's Truce", 'Instant', 'Gift a card (You may promise an opponent a gift as you cast this spell. If you do, they draw a card before its other effects.)\nYou and permanents you control gain hexproof until end of turn. If the gift was promised, permanents you control also gain indestructible until end of turn.'); await wait(page, 300);
    await handCard(dt).click(); await wait(page, 500);
    for (let i = 0; i < 10 && !(await page.locator('#dialog-modal.open #dialog-body select').count()); i++) await wait(page, 200);
    assert(await page.locator('#dialog-modal.open #dialog-body select').count(), "Dawn's Truce should ask about the gift");
    await page.locator('#dialog-modal.open #dialog-body select').first().selectOption('');
    await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); await wait(page, 400);
    await drain();
    const hx = await page.evaluate(() => { const h = Arena._state().players.me.hexFrom; return h ? { all: !!h.all, turn: h.turn === Arena._state().turn } : null; });
    assert(hx && hx.all && hx.turn, `you should have hexproof this turn: ${JSON.stringify(hx)}`);
    await page.evaluate(() => { const s = Arena._state(); s.players.me.hexFrom = null; const bf = s.players.me.zones.battlefield; for (let i = bf.length - 1; i >= 0; i--) if (/^Test Relic/.test(bf[i].name)) bf.splice(i, 1); });
  });
  await r.step(page, 'Round 43: Ayara, Ranger-Captain of Eos, Malakir Rebirth, Emry and Wishclaw Talisman', async () => {
    await toMain();
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    const activate = async (uid, text) => {
      await page.locator(`.seat-me .card[data-uid="${uid}"]`).click({ button: 'right' }); await wait(page, 250);
      const item = page.locator('#card-ctx-menu .ctx-item', { hasText: text });
      assert(await item.count(), `no "${text}" ability in the menu`);
      await item.first().click(); await wait(page, 400);
    };
    // Ayara: a black creature entering drains each opponent 1; a green one doesn't
    await myCreature('Ayara, First of Locthwain', 'Legendary Creature — Elf Noble', 'Whenever Ayara, First of Locthwain or another black creature you control enters, each opponent loses 1 life and you gain 1 life.\n{T}, Sacrifice another black creature: Draw a card.', '2', '3'); await wait(page, 200);
    await page.evaluate(() => { const p2 = Arena._state().players.p2; p2.life = 30; if (p2.prot) p2.prot = null; Arena._state().players.me.life = 20; });
    const blk = await inject('Test Black Knight', 'Creature — Human Knight', '');
    const grn = await inject('Test Green Elf', 'Creature — Elf', '');
    await page.evaluate(([b, g]) => { const h = Arena._state().players.me.zones.hand; const x = h.find(c => c.uid === b), y = h.find(c => c.uid === g); x.colors = 'B'; x.power = '2'; x.toughness = '2'; y.colors = 'G'; y.power = '1'; y.toughness = '1'; }, [blk, grn]); await wait(page, 300);
    await handCard(blk).click(); await wait(page, 500); await drain();
    assert((await life('p2')) === 29 && (await life('me')) === 21, `a black creature entering should drain 1: opponent ${await life('p2')}, you ${await life('me')}`);
    await handCard(grn).click(); await wait(page, 500); await drain();
    assert((await life('p2')) === 29, `a green creature entering should not drain: opponent ${await life('p2')}`);
    // Ranger-Captain of Eos: sacrificing it stops the opponent's noncreature spells this turn, not their creatures
    const rc = await myCreature('Ranger-Captain of Eos', 'Creature — Human Soldier', "When Ranger-Captain of Eos enters, you may search your library for a creature card with mana value 1 or less, reveal it, put it into your hand, then shuffle.\nSacrifice Ranger-Captain of Eos: Your opponents can't cast noncreature spells this turn.", '3', '3'); await wait(page, 200);
    const pair = await page.evaluate(() => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const mk = (n, tl) => { const c = JSON.parse(JSON.stringify(src)); c.uid = 'opph' + Math.floor(Math.random() * 1e6); c.name = n; c.typeLine = tl; c.oracle = ''; c.oracleText = ''; c.oracle_text = ''; c.faces = null; c.owner = 'p2'; s.players.p2.zones.hand.push(c); return c.uid; }; return [mk('Test Opp Bolt', 'Instant'), mk('Test Opp Bear', 'Creature — Bear')]; });
    assert(!(await page.evaluate(u => Arena._fxCastLock('p2', u), pair[0])), 'nothing should stop the opponent casting yet');
    await activate(rc, 'your opponents'); await drain();
    assert((await where(rc)) === 'me:graveyard', `Ranger-Captain should be sacrificed, it is in ${await where(rc)}`);
    assert(await page.evaluate(u => Arena._fxCastLock('p2', u), pair[0]), 'the opponent should not be able to cast an instant this turn');
    assert(!(await page.evaluate(u => Arena._fxCastLock('p2', u), pair[1])), 'the opponent should still be able to cast a creature');
    await page.evaluate((u) => { const s = Arena._state(); s.fxSilence = null; const h = s.players.p2.zones.hand; for (let i = h.length - 1; i >= 0; i--) if (u.includes(h[i].uid)) h.splice(i, 1); }, pair);
    // Malakir Rebirth: the chosen creature comes back tapped when it dies this turn
    const bear = await myCreature('Grizzly Bears', 'Creature — Bear', '', '2', '2'); await wait(page, 200);
    const mr = await inject('Malakir Rebirth', 'Instant', 'Choose target creature. You lose 2 life. Until end of turn, that creature gains "When this creature dies, return it to the battlefield tapped under its owner\'s control."'); await wait(page, 300);
    const l0 = await life('me');
    await handCard(mr).click(); await wait(page, 400);
    assert(await choosing(), 'no target prompt for Malakir Rebirth');
    await page.locator(`.seat-me .card[data-uid="${bear}"]`).click(); await wait(page, 300);
    await drain();
    assert((await life('me')) === l0 - 2, `Malakir Rebirth should cost 2 life: ${l0} -> ${await life('me')}`);
    const sh = await inject('Test Shock', 'Instant', 'Test Shock deals 2 damage to any target.'); await wait(page, 300);
    await handCard(sh).click(); await wait(page, 400);
    assert(await choosing(), 'no target prompt for the damage spell');
    await page.locator(`.seat-me .card[data-uid="${bear}"]`).click(); await wait(page, 300);
    await drain(); await drain();
    const back = await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); return c ? { tapped: !!c.tapped } : null; }, bear);
    assert(back && back.tapped, `the bear should be back on the battlefield tapped: ${JSON.stringify(back)} (in ${await where(bear)})`);
    // Emry: choose an artifact card in your graveyard and cast it this turn
    const em = await myCreature('Emry, Lurker of the Loch', 'Legendary Creature — Merfolk Wizard', 'This spell costs {1} less to cast for each artifact you control.\nWhen Emry enters, mill four cards.\n{T}: Choose target artifact card in your graveyard. You may cast that card this turn.', '1', '2'); await wait(page, 200);
    const trinket = await page.evaluate(() => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'gyart' + Math.floor(Math.random() * 1e6); c.name = 'Test Trinket'; c.typeLine = 'Artifact'; c.oracle = ''; c.oracleText = ''; c.oracle_text = ''; c.power = null; c.toughness = null; c.faces = null; c.owner = 'me'; c.counters = {}; s.players.me.zones.graveyard.push(c); return c.uid; });
    await activate(em, 'artifact card');
    for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200);
    assert(await page.locator('#fx-picker.open').count(), 'Emry should ask which artifact card in your graveyard');
    await page.locator(`#fx-picker.open .fx-pick[data-uid="${trinket}"]`).click(); await wait(page, 150);
    await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400);
    await drain();
    const pu = await page.evaluate(u => { const c = Arena._state().players.me.zones.graveyard.find(x => x.uid === u); return c && c.playUntil ? c.playUntil.zone : null; }, trinket);
    assert(pu === 'graveyard', `the artifact card should be castable from the graveyard this turn: ${pu}`);
    // the graveyard pile shows its top card, the artifact card, and right-clicking it offers that card's actions
    await page.locator('.seat-me .pile-graveyard').click({ button: 'right' }); await wait(page, 300);
    const castIt = page.locator('#card-ctx-menu .ctx-item', { hasText: 'Cast it' });
    assert(await castIt.count(), 'the graveyard card should offer Cast it');
    await castIt.first().click(); await wait(page, 500); await drain();
    assert((await where(trinket)) === 'me:battlefield', `the cast artifact should be on the battlefield, it is in ${await where(trinket)}`);
    // Wishclaw Talisman: after it finds a card, the opponent gains control of it
    const wc = await myCreature('Wishclaw Talisman', 'Artifact', 'Wishclaw Talisman enters with three wish counters on it.\n{1}, {T}, Remove a wish counter from Wishclaw Talisman: Search your library for a card, put it into your hand, then shuffle. An opponent gains control of Wishclaw Talisman. Activate only during your turn.', null, null); await wait(page, 200);
    await page.evaluate(u => { Arena._state().players.me.zones.battlefield.find(x => x.uid === u).counters = { wish: 3 }; }, wc);
    await activate(wc, 'wish counter');
    for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) { await settle(); await wait(page, 200); }
    if (await page.locator('#fx-picker.open').count()) { await page.locator('#fx-picker.open .fx-pick').first().click(); await wait(page, 150); await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 400); }
    await drain();
    assert((await where(wc)) === 'p2:battlefield', `the opponent should control Wishclaw Talisman, it is in ${await where(wc)}`);
    await page.evaluate(() => { const s = Arena._state(); for (const seat of ['me', 'p2']) { const bf = s.players[seat].zones.battlefield; for (let i = bf.length - 1; i >= 0; i--) if (/Ayara|Test Black Knight|Test Green Elf|Grizzly|Emry|Test Trinket|Wishclaw/.test(bf[i].name)) bf.splice(i, 1); } });
  });
  await r.step(page, 'Round 42: Sea Gate Restoration, Monument to Endurance and Cankerbloom', async () => {
    await toMain();
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    // Sea Gate Restoration: draw the hand size plus one, and no maximum hand size for the rest of the game
    const sg = await inject('Sea Gate Restoration', 'Sorcery', 'Draw cards equal to the number of cards in your hand plus one. You have no maximum hand size for the rest of the game.'); await wait(page, 300);
    const h0 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    await handCard(sg).click(); await wait(page, 500); await drain();
    const h1 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    assert(h1 === (h0 - 1) * 2 + 1, `Sea Gate Restoration should draw ${h0 - 1} + 1: hand ${h0} -> ${h1}`);
    assert(await page.evaluate(() => !!Arena._state().players.me.noMaxHand), 'Sea Gate Restoration should remove the maximum hand size');
    await page.evaluate(() => { const me = Arena._state().players.me; me.noMaxHand = false; while (me.zones.hand.length > 7) me.zones.library.push(me.zones.hand.pop()); });
    // Monument to Endurance: each discard picks a mode, and a mode chosen this turn is not offered again
    await myCreature('Monument to Endurance', 'Artifact', "Whenever you discard a card, choose one that hasn't been chosen this turn —\n• Draw a card.\n• Create a Treasure token.\n• Each opponent loses 3 life.", null, null); await wait(page, 200);
    await page.evaluate(() => { const p2 = Arena._state().players.p2; p2.life = 30; if (p2.prot) p2.prot = null; });
    const discardOne = async (name) => {
      const d = await inject(name, 'Sorcery', 'Discard a card.'); const fodder = await inject(name + ' Fodder', 'Sorcery', 'Draw a card.'); await wait(page, 300);
      await handCard(d).click(); await wait(page, 500);
      for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) { await settle(); await wait(page, 200); }
      assert(await page.locator('#fx-picker.open').count(), 'the discard should ask which card');
      await page.locator(`#fx-picker.open .fx-pick[data-uid="${fodder}"]`).click(); await wait(page, 150);
      await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 500);
      for (let i = 0; i < 20 && !(await page.locator('#dialog-modal.open select').count()); i++) { await settle(); await wait(page, 200); }
      assert(await page.locator('#dialog-modal.open select').count(), 'Monument to Endurance should ask for a mode');
      return page.evaluate(() => [...document.querySelectorAll('#dialog-modal.open select option')].map(o => o.value));
    };
    const first = await discardOne('Test Discard One');
    assert(first.includes('2'), 'the first discard should offer the life loss mode: ' + JSON.stringify(first));
    await page.selectOption('#dialog-modal.open select', '2');
    await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); await wait(page, 400);
    await drain();
    assert((await life('p2')) === 27, `the life loss mode should cost the opponent 3: 30 -> ${await life('p2')}`);
    const second = await discardOne('Test Discard Two');
    assert(!second.includes('2') && second.includes('0'), 'the second discard this turn should not offer the life loss mode again: ' + JSON.stringify(second));
    const hd = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    await page.selectOption('#dialog-modal.open select', '0');
    await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); await wait(page, 400);
    await drain();
    assert((await page.evaluate(() => Arena._state().players.me.zones.hand.length)) === hd + 1, 'the draw mode should draw a card');
    await page.evaluate(() => { const bf = Arena._state().players.me.zones.battlefield; for (let i = bf.length - 1; i >= 0; i--) if (/Monument to Endurance/.test(bf[i].name)) bf.splice(i, 1); });
    // Cankerbloom: pay {1} and sacrifice it, choose a mode, then destroy the chosen artifact
    const relic = await page.evaluate(() => { const s = Arena._state(); const src = s.players.me.zones.library[0]; const c = JSON.parse(JSON.stringify(src)); c.uid = 'testrelic' + Math.floor(Math.random() * 1e6); c.name = 'Test Relic'; c.typeLine = 'Artifact'; c.oracle = ''; c.oracleText = ''; c.oracle_text = ''; c.power = null; c.toughness = null; c.counters = {}; c.tapped = false; c.faces = null; c.owner = 'p2'; for (const k of ['eotKws','attachedTo','faceDown','isToken','keywords']) delete c[k]; s.players.p2.zones.battlefield.push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid; });
    const cb = await myCreature('Cankerbloom', 'Creature — Phyrexian Fungus', '{1}, Sacrifice Cankerbloom: Choose one —\n• Destroy target artifact.\n• Destroy target enchantment.\n• Proliferate.', '3', '2'); await wait(page, 300);
    await page.locator(`.seat-me .card[data-uid="${cb}"]`).click({ button: 'right' }); await wait(page, 250);
    const item = page.locator('#card-ctx-menu .ctx-item', { hasText: 'choose one' });
    assert(await item.count(), 'no Cankerbloom ability in the menu');
    await item.first().click(); await wait(page, 400);
    for (let i = 0; i < 20 && !(await page.locator('#dialog-modal.open select').count()); i++) await wait(page, 200);
    assert(await page.locator('#dialog-modal.open select').count(), 'Cankerbloom should ask for a mode');
    await page.selectOption('#dialog-modal.open select', '0');
    await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); await wait(page, 400);
    assert(await choosing(), 'no target prompt for destroy target artifact');
    await page.locator(`.seat-opp .card[data-uid="${relic}"]`).click(); await wait(page, 300);
    await drain();
    assert((await where(cb)) === 'me:graveyard', `Cankerbloom should be sacrificed, it is in ${await where(cb)}`);
    assert((await where(relic)) === 'p2:graveyard', `the artifact should be destroyed, it is in ${await where(relic)}`);
  });
  await r.step(page, "Round 41: Torment of Hailfire, a gift, fabricate, Rise of the Dark Realms and Terrasymbiosis", async () => {
    await toMain();
    const primary = async () => { for (let i = 0; i < 20 && !(await page.locator('#dialog-modal.open').count()); i++) await wait(page, 200); const b = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await b.count()) { await b.click(); await wait(page, 400); return true; } return false; };
    const drain = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    // Torment of Hailfire with X = 2: the computer opponent with plenty of life takes 3 twice
    await page.evaluate(() => { const p2 = Arena._state().players.p2; p2.life = 30; if (p2.prot) p2.prot = null; });
    const th = await inject('Torment of Hailfire', 'Sorcery', 'Repeat the following process X times. Each opponent loses 3 life unless that player sacrifices a nonland permanent of their choice or discards a card.'); await wait(page, 300);
    await handCard(th).click(); await wait(page, 400);
    for (let i = 0; i < 15 && !(await page.locator('#dialog-modal.open').count()); i++) await wait(page, 200);
    assert(await page.locator('#dialog-modal.open').count(), 'Torment of Hailfire should ask for X');
    await page.fill('#dialog-modal.open #dialog-body input', '2');
    await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); await wait(page, 400);
    await drain();
    assert((await life('p2')) === 24, `Torment of Hailfire with X = 2 should cost the opponent 6 life: 30 -> ${await life('p2')}`);
    // Dawn's Truce with the gift promised: the opponent draws first, then your permanents gain hexproof and indestructible
    const bear = await myCreature('Grizzly Bears', 'Creature — Bear', '', '2', '2'); await wait(page, 200);
    const oh = await page.evaluate(() => Arena._state().players.p2.zones.hand.length);
    const dt = await inject("Dawn's Truce", 'Instant', "Gift a card (You may promise an opponent a gift as you cast this spell. If you do, they draw a card before its other effects.)\nPermanents you control gain hexproof until end of turn. If the gift was promised, permanents you control also gain indestructible until end of turn."); await wait(page, 300);
    await handCard(dt).click(); await wait(page, 400);
    assert(await primary(), "Dawn's Truce should ask whether to promise the gift");
    await drain();
    assert((await page.evaluate(() => Arena._state().players.p2.zones.hand.length)) === oh + 1, 'the opponent should draw the promised card');
    const kws = await page.evaluate(u => (Arena._state().players.me.zones.battlefield.find(x => x.uid === u) || {}).eotKws || [], bear);
    assert(kws.includes('hexproof') && kws.includes('indestructible'), `the bear should have hexproof and indestructible: ${JSON.stringify(kws)}`);
    // Marionette Apprentice: fabricate asks counters or a Servo; then another creature of yours dying drains each opponent
    const ma = await inject('Marionette Apprentice', 'Creature — Human Artificer', 'Fabricate 1 (When this creature enters, put a +1/+1 counter on it or create a 1/1 colorless Servo artifact creature token.)\nWhenever another creature or artifact you control is put into a graveyard from the battlefield, each opponent loses 1 life.');
    await page.evaluate(u => { const c = Arena._state().players.me.zones.hand.find(x => x.uid === u); c.power = '1'; c.toughness = '2'; }, ma); await wait(page, 300);
    await handCard(ma).click(); await wait(page, 500);
    for (let i = 0; i < 20 && !(await page.locator('#dialog-modal.open select').count()); i++) { await settle(); await wait(page, 200); }
    assert(await page.locator('#dialog-modal.open select').count(), 'fabricate should ask counters or a Servo');
    await page.selectOption('#dialog-modal.open select', 's');
    await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); await wait(page, 400);
    await drain();
    const servos = await page.evaluate(() => Arena._state().players.me.zones.battlefield.filter(c => c.name === 'Servo').length);
    assert(servos === 1, `fabricate with a Servo should make one Servo, got ${servos}`);
    await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); c.eotKws = null; }, bear);
    const l0 = await life('p2');
    const sh = await inject('Test Shock', 'Instant', 'Test Shock deals 2 damage to any target.'); await wait(page, 300);
    await handCard(sh).click(); await wait(page, 400);
    assert(await choosing(), 'no target prompt for the damage spell');
    await page.locator(`.seat-me .card[data-uid="${bear}"]`).click(); await wait(page, 300);
    await drain(); await drain();
    assert((await where(bear)) === 'me:graveyard', `the bear should die, it is in ${await where(bear)}`);
    assert((await life('p2')) === l0 - 1, `the bear dying should drain 1: ${l0} -> ${await life('p2')}`);
    // Rise of the Dark Realms: the creature card in the opponent's graveyard comes to your side
    const oc = await page.evaluate(() => { const s = Arena._state(); const src = s.players.me.zones.library.find(c => /Creature/.test(c.typeLine)); const c = JSON.parse(JSON.stringify(src)); c.uid = 'oppgy' + Math.floor(Math.random() * 1e6); c.name = 'Test Graveyard Ogre'; c.typeLine = 'Creature — Ogre'; c.oracle = ''; c.oracleText = ''; c.oracle_text = ''; c.power = '3'; c.toughness = '3'; c.owner = 'p2'; c.faces = null; c.counters = {}; s.players.p2.zones.graveyard.push(c); return c.uid; });
    await page.evaluate(([a, b]) => { const s = Arena._state(); window._gyStash = {}; for (const seat of ['me', 'p2']) { const g = s.players[seat].zones.graveyard; window._gyStash[seat] = g.filter(c => /Creature/.test(c.typeLine) && c.uid !== a && c.uid !== b); for (let i = g.length - 1; i >= 0; i--) if (window._gyStash[seat].includes(g[i])) g.splice(i, 1); } }, [bear, oc]);
    const rd = await inject('Rise of the Dark Realms', 'Sorcery', 'Put all creature cards from all graveyards onto the battlefield under your control.'); await wait(page, 300);
    await handCard(rd).click(); await wait(page, 500); await drain();
    assert((await where(oc)) === 'me:battlefield', `the opponent's creature card should be on your battlefield, it is in ${await where(oc)}`);
    assert((await where(bear)) === 'me:battlefield', `your own creature card should come back too, it is in ${await where(bear)}`);
    await page.evaluate(() => { const s = Arena._state(); for (const seat of ['me', 'p2']) (window._gyStash[seat] || []).forEach(c => s.players[seat].zones.graveyard.push(c)); });
    // Terrasymbiosis: putting two +1/+1 counters on a creature draws two, once a turn
    await myCreature('Terrasymbiosis', 'Enchantment', 'Whenever you put one or more +1/+1 counters on a creature you control, you may draw that many cards. Do this only once each turn.', null, null); await wait(page, 200);
    const h0 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    const gr = await inject('Test Growth', 'Instant', 'Put two +1/+1 counters on target creature you control.'); await wait(page, 300);
    await handCard(gr).click(); await wait(page, 400);
    assert(await choosing(), 'no target prompt for the counters spell');
    await page.locator(`.seat-me .card[data-uid="${bear}"]`).click(); await wait(page, 300);
    await drain(); await drain();
    const h1 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    assert(h1 === h0 + 2, `Terrasymbiosis should draw two: hand ${h0} -> ${h1}`);
    const gr2 = await inject('Test Growth Again', 'Instant', 'Put a +1/+1 counter on target creature you control.'); await wait(page, 300);
    await handCard(gr2).click(); await wait(page, 400);
    if (await choosing()) { await page.locator(`.seat-me .card[data-uid="${bear}"]`).click(); await wait(page, 300); }
    await drain(); await drain();
    const h2 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    assert(h2 === h1, `Terrasymbiosis should not draw a second time this turn: hand ${h1} -> ${h2}`);
    await page.evaluate(() => { const bf = Arena._state().players.me.zones.battlefield; for (let i = bf.length - 1; i >= 0; i--) if (/Terrasymbiosis|Marionette|Servo|Grizzly|Graveyard Ogre/.test(bf[i].name)) bf.splice(i, 1); });
  });
  await r.step(page, "Round 39: Valakut Awakening, Teferi's Ageless Insight, Clever Concealment and Bloodchief Ascension", async () => {
    await toMain();
    const opts = async () => { for (let i = 0; i < 12; i++) { const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) { await dlg.click(); await wait(page, 300); continue; } if (!(await page.evaluate(() => Arena._state().stack.length))) break; await wait(page, 400); } await settle(); await wait(page, 400); };
    // Valakut Awakening: two cards to the bottom, then draw three
    const va = await inject('Valakut Awakening', 'Instant', 'Put any number of cards from your hand on the bottom of your library, then draw that many cards plus one.');
    const b1 = await inject('Test Bottom One', 'Sorcery', 'Draw a card.'); const b2 = await inject('Test Bottom Two', 'Sorcery', 'Draw a card.'); await wait(page, 300);
    const h0 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    await handCard(va).click(); await wait(page, 500);
    for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) { await settle(); await wait(page, 200); }
    assert(await page.locator('#fx-picker.open').count(), 'Valakut Awakening should ask which cards go to the bottom');
    await page.locator(`#fx-picker.open .fx-pick[data-uid="${b1}"]`).click(); await wait(page, 120);
    await page.locator(`#fx-picker.open .fx-pick[data-uid="${b2}"]`).click(); await wait(page, 120);
    await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 500);
    await settle(); await wait(page, 400);
    const h1 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    assert(h1 === h0 - 1 - 2 + 3, `hand should go ${h0} -> ${h0}, went to ${h1}`);
    const bottom = await page.evaluate(() => Arena._state().players.me.zones.library.slice(-2).map(c => c.uid));
    assert(bottom.includes(b1) && bottom.includes(b2), 'the two chosen cards should be on the bottom of the library');
    // Teferi's Ageless Insight: a draw outside the draw step becomes two
    await myCreature("Teferi's Ageless Insight", 'Legendary Enchantment', 'If you would draw a card except the first one you draw in each of your draw steps, draw two cards instead.', null, null); await wait(page, 200);
    const dv = await inject('Test Divination', 'Sorcery', 'Draw two cards.'); await wait(page, 300);
    const h2 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    await handCard(dv).click(); await wait(page, 500); await settle(); await wait(page, 500);
    const h3 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    assert(h3 === h2 - 1 + 4, `with Teferi's Ageless Insight, draw two should draw four: hand ${h2} -> ${h3}`);
    await page.evaluate(() => { const bf = Arena._state().players.me.zones.battlefield; for (let i = bf.length - 1; i >= 0; i--) if (/Ageless Insight/.test(bf[i].name)) bf.splice(i, 1); });
    // Clever Concealment: the chosen creature phases out
    const bear = await myCreature('Grizzly Bears', 'Creature — Bear', '', '2', '2'); await wait(page, 200);
    const cc = await inject('Clever Concealment', 'Instant', 'Any number of target nonland permanents you control phase out.'); await wait(page, 300);
    await handCard(cc).click(); await wait(page, 400);
    assert(await choosing(), 'no target prompt for Clever Concealment');
    await page.locator(`.seat-me .card[data-uid="${bear}"]`).click(); await wait(page, 300);
    const done = page.locator('#mode-banner .fx-done'); if (await done.isVisible()) { await done.click(); await wait(page, 300); }
    await settle(); await wait(page, 500);
    const ph = await page.evaluate(u => ({ out: (Arena._state().players.me.phasedOut || []).some(c => c.uid === u), bf: Arena._state().players.me.zones.battlefield.some(c => c.uid === u) }), bear);
    assert(ph.out && !ph.bf, `the Bears should have phased out: ${JSON.stringify(ph)}`);
    // Bloodchief Ascension with three quest counters: each card the opponent discards drains 2
    const ba = await myCreature('Bloodchief Ascension', 'Enchantment', "At the beginning of each end step, if an opponent lost 2 or more life this turn, you may put a quest counter on Bloodchief Ascension. (Damage causes loss of life.)\nWhenever a card is put into an opponent's graveyard from anywhere, if Bloodchief Ascension has three or more quest counters on it, you may have that player lose 2 life. If you do, you gain 2 life.", null, null);
    await page.evaluate(u => { const s = Arena._state(); s.players.me.zones.battlefield.find(x => x.uid === u).counters = { quest: 3 }; const p2 = s.players.p2; if (p2.prot) p2.prot = null; while (p2.zones.hand.length < 2 && p2.zones.library.length) p2.zones.hand.push(p2.zones.library.shift()); }, ba);
    const mr = await inject('Test Mind Rot', 'Sorcery', 'Target player discards two cards.'); await wait(page, 300);
    const lo = await life('p2'), lm = await life('me');
    await handCard(mr).click(); await wait(page, 400);
    assert(await choosing(), 'no target prompt for the discard spell');
    await page.locator('.seat-opp .plate .plate-name').first().click(); await wait(page, 400);
    await opts(); await opts();
    assert((await life('p2')) === lo - 4 && (await life('me')) === lm + 4, `two discards should drain 4: opponent ${lo} -> ${await life('p2')}, you ${lm} -> ${await life('me')}`);
    await page.evaluate(() => { const bf = Arena._state().players.me.zones.battlefield; for (let i = bf.length - 1; i >= 0; i--) if (/Bloodchief/.test(bf[i].name)) bf.splice(i, 1); });
  });
  await r.step(page, 'Round 38: a creature that connives draws, discards, and grows when the discard is not a land', async () => {
    await toMain();
    const cv = await inject('Test Conniver', 'Creature — Rogue', 'When Test Conniver enters, it connives.');
    await page.evaluate(u => { const c = Arena._state().players.me.zones.hand.find(x => x.uid === u); c.power = '1'; c.toughness = '1'; }, cv);
    const keep = await inject('Test Spell To Pitch', 'Sorcery', 'Draw a card.'); await wait(page, 300);
    const gy0 = await page.evaluate(() => Arena._state().players.me.zones.graveyard.length);
    await handCard(cv).click(); await wait(page, 500);
    for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) { await settle(); await wait(page, 200); }
    assert(await page.locator('#fx-picker.open').count(), 'conniving should ask which card to discard');
    await page.locator(`#fx-picker.open .fx-pick[data-uid="${keep}"]`).click(); await wait(page, 150);
    await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 500);
    await settle(); await wait(page, 500);
    assert((await where(keep)) === 'me:graveyard', `the discarded card is in ${await where(keep)}`);
    const n = await page.evaluate(u => (Arena._state().players.me.zones.battlefield.find(x => x.uid === u) || { counters: {} }).counters['+1/+1'] || 0, cv);
    assert(n === 1, `discarding a nonland card should give a +1/+1 counter, got ${n}`);
    assert((await page.evaluate(() => Arena._state().players.me.zones.graveyard.length)) === gy0 + 1, 'exactly one card should be discarded');
    await page.evaluate(() => { const bf = Arena._state().players.me.zones.battlefield; for (let i = bf.length - 1; i >= 0; i--) if (bf[i].name === 'Test Conniver') bf.splice(i, 1); });
  });
  await r.step(page, 'Round 37: Roaming Throne makes an Elf\'s enter trigger happen twice', async () => {
    await toMain();
    const rt = await myCreature('Roaming Throne', 'Artifact Creature — Golem', 'As Roaming Throne enters, choose a creature type.\nRoaming Throne is the chosen type in addition to its other types.\nIf a triggered ability of a creature you control of the chosen type triggers, it triggers an additional time.', '4', '4'); await wait(page, 200);
    await page.evaluate(u => { Arena._state().players.me.zones.battlefield.find(x => x.uid === u).chosen = 'Elf'; }, rt);
    const elf = await inject('Test Elf Scout', 'Creature — Elf Scout', 'When Test Elf Scout enters, draw a card.');
    await page.evaluate(u => { const c = Arena._state().players.me.zones.hand.find(x => x.uid === u); c.power = '1'; c.toughness = '1'; }, elf); await wait(page, 300);
    const h0 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    await handCard(elf).click(); await wait(page, 500);
    await settle(); await wait(page, 800); await settle(); await wait(page, 500);
    const h1 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    assert(h1 === h0 - 1 + 2, `the Elf's draw should happen twice: hand ${h0} -> ${h1}`);
    await page.evaluate(() => { const bf = Arena._state().players.me.zones.battlefield; for (let i = bf.length - 1; i >= 0; i--) if (bf[i].name === 'Roaming Throne' || bf[i].name === 'Test Elf Scout') bf.splice(i, 1); });
  });
  await r.step(page, 'Round 36: Malakir Rebirth brings a creature back when it dies this turn; an Aura gives its creature a trigger', async () => {
    await toMain();
    const bear = await myCreature('Grizzly Bears', 'Creature — Bear', '', '2', '2'); await wait(page, 300);
    const mr = await inject('Malakir Rebirth', 'Instant', 'Choose target creature. You lose 3 life. When that creature dies this turn, return it to the battlefield under your control.'); await wait(page, 300);
    const life0 = await life('me');
    await handCard(mr).click(); await wait(page, 400);
    assert(await choosing(), 'no target prompt for Malakir Rebirth');
    await page.locator(`.seat-me .card[data-uid="${bear}"]`).click(); await wait(page, 300);
    await settle(); await wait(page, 600);
    assert((await life('me')) === life0 - 3, `Malakir Rebirth should cost 3 life: ${life0} -> ${await life('me')}`);
    const shock = await inject('Test Shock', 'Instant', 'Test Shock deals 2 damage to any target.'); await wait(page, 300);
    await handCard(shock).click(); await wait(page, 400);
    await page.locator(`.seat-me .card[data-uid="${bear}"]`).click(); await wait(page, 300);
    await settle(); await wait(page, 800); await settle(); await wait(page, 600);
    assert((await where(bear)) === 'me:battlefield', `the bear died and should be back on the battlefield; it is in ${await where(bear)}`);
    // Curiosity: the enchanted creature gets "whenever this creature deals damage to an opponent, you may draw a card"
    const cur = await myCreature('Test Curiosity', 'Enchantment — Aura', 'Enchant creature\nEnchanted creature has "Whenever this creature deals damage to an opponent, you may draw a card."', null, null); await wait(page, 200);
    await page.evaluate(([a, b]) => { const bf = Arena._state().players.me.zones.battlefield; bf.find(x => x.uid === a).attachedTo = b; }, [cur, bear]);
    const gr = await page.evaluate(u => Arena._granted(u), bear);
    assert(gr && gr.length === 1, 'the Aura should give the bear one triggered ability: ' + JSON.stringify(gr));
    await page.evaluate(() => { const bf = Arena._state().players.me.zones.battlefield; for (let i = bf.length - 1; i >= 0; i--) if (bf[i].name === 'Grizzly Bears' || bf[i].name === 'Test Curiosity') bf.splice(i, 1); });
  });
  await r.step(page, 'Round 35: Woe Strider escapes with two counters; ward makes you pay life or the spell is countered', async () => {
    await toMain();
    // four other cards to exile, then Woe Strider on top of the graveyard
    const fill = [];
    for (let i = 0; i < 4; i++) fill.push(await inject('Test Filler ' + i, 'Sorcery', 'Draw a card.'));
    const ws = await inject('Woe Strider', 'Creature — Horror', 'When Woe Strider enters, create a 0/1 white Goat creature token.\nSacrifice another creature: Scry 1.\nEscape—{3}{B}{B}, Exile four other cards from your graveyard. (You may cast this card from your graveyard for its escape cost.)\nWoe Strider escapes with two +1/+1 counters on it.');
    await page.evaluate(([f, w]) => { const me = Arena._state().players.me; for (const u of f.concat([w])) { const i = me.zones.hand.findIndex(c => c.uid === u); const [c] = me.zones.hand.splice(i, 1); if (u === w) { c.power = '3'; c.toughness = '2'; c.manaCost = '{2}{B}'; c.cmc = 3; } me.zones.graveyard.push(c); } Arena.openTool('dice'); Arena.closeTool(); }, [fill, ws]);
    await wait(page, 300);
    await page.locator('.seat-me .pile-graveyard').click({ button: 'right' }); await wait(page, 300);
    assert(await page.locator('#card-ctx-menu .ctx-item', { hasText: 'Cast with escape' }).count(), 'no escape item on Woe Strider in the graveyard');
    await menuClick(page, 'Cast with escape'); await wait(page, 400);
    for (let i = 0; i < 15 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 200);
    assert(await page.locator('#fx-picker.open').count(), 'no picker for the cards to exile');
    for (const u of fill) { await page.locator(`#fx-picker.open .fx-pick[data-uid="${u}"]`).click(); await wait(page, 120); }
    await page.locator('#fx-picker.open .fx-picker-foot .arena-btn-primary').click(); await wait(page, 500);
    await settle(); await wait(page, 600); await settle();
    assert((await where(ws)) === 'me:battlefield', `the escaped Woe Strider is in ${await where(ws)}`);
    for (const u of fill) assert((await where(u)) === 'me:exile', `${u} should be exiled for escape, is in ${await where(u)}`);
    const pt = await page.evaluate(u => Arena._types(u).pt, ws);
    assert(pt.power === 5 && pt.toughness === 4, 'Woe Strider should escape with two +1/+1 counters (5/4): ' + JSON.stringify(pt));
    // ward: Shock on a creature with "Ward—Pay 2 life"
    const bear = await oppBear(); await wait(page, 200);
    await page.evaluate(u => { const c = Arena._state().players.p2.zones.battlefield.find(x => x.uid === u); c.oracle = c.oracleText = c.oracle_text = 'Ward—Pay 2 life.'; }, bear);
    const shock = await inject('Test Shock', 'Instant', 'Test Shock deals 2 damage to any target.'); await wait(page, 300);
    const lifeBefore = await life('me');
    await handCard(shock).click(); await wait(page, 400);
    assert(await choosing(), 'no target prompt for the shock');
    await page.locator(`.seat-opp .card[data-uid="${bear}"]`).click(); await wait(page, 400);
    for (let i = 0; i < 30 && !(await page.locator('#dialog-modal.open').count()); i++) await wait(page, 300);
    assert(await page.locator('#dialog-modal.open', { hasText: 'ward' }).count(), 'ward did not ask to pay 2 life');
    await page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click(); await wait(page, 400);
    await settle(); await wait(page, 500); await settle();
    assert((await life('me')) === lifeBefore - 2, `paying ward should cost 2 life: ${lifeBefore} -> ${await life('me')}`);
    assert((await where(bear)) === 'p2:graveyard', `after paying ward the shock should kill the bear; it is in ${await where(bear)}`);
    // not paying counters the spell
    const bear2 = await oppBear(); await wait(page, 200);
    await page.evaluate(u => { const c = Arena._state().players.p2.zones.battlefield.find(x => x.uid === u); c.oracle = c.oracleText = c.oracle_text = 'Ward {2}'; }, bear2);
    const shock2 = await inject('Test Shock', 'Instant', 'Test Shock deals 2 damage to any target.'); await wait(page, 300);
    await handCard(shock2).click(); await wait(page, 400);
    await page.locator(`.seat-opp .card[data-uid="${bear2}"]`).click(); await wait(page, 400);
    for (let i = 0; i < 30 && !(await page.locator('#dialog-modal.open').count()); i++) await wait(page, 300);
    assert(await page.locator('#dialog-modal.open', { hasText: 'ward' }).count(), 'ward {2} did not ask to pay');
    await page.locator('#dialog-modal.open #dialog-foot .arena-btn-ghost').click(); await wait(page, 400);
    await settle(); await wait(page, 500);
    assert((await where(shock2)) === 'me:graveyard', `the unpaid shock should be countered; it is in ${await where(shock2)}`);
    assert((await where(bear2)) === 'p2:battlefield', `the bear should survive a countered shock; it is in ${await where(bear2)}`);
    await page.evaluate(() => { const bf = Arena._state().players.me.zones.battlefield; for (let i = bf.length - 1; i >= 0; i--) if (bf[i].name === 'Woe Strider' || /Goat/.test(bf[i].typeLine || '')) bf.splice(i, 1); const ob = Arena._state().players.p2.zones.battlefield; for (let i = ob.length - 1; i >= 0; i--) if (/^testbear/.test(ob[i].uid)) ob.splice(i, 1); });
  });
  await r.step(page, 'Round 34: History of Benalia gets lore counters, makes two Knights, pumps them and is sacrificed', async () => {
    await toMain();
    const hob = await inject('History of Benalia', 'Enchantment — Saga', '(As this Saga enters and after your draw step, add a lore counter. Sacrifice after III.)\nI, II — Create a 2/2 white Knight creature token with vigilance.\nIII — Knights you control get +2/+1 until end of turn.'); await wait(page, 300);
    const knights = () => page.evaluate(() => Arena._state().players.me.zones.battlefield.filter(c => c.isToken && /Knight/.test(c.typeLine || '')).map(c => c.uid));
    const k0 = (await knights()).length;
    await handCard(hob).click(); await wait(page, 400);
    await settle(); await wait(page, 600); await settle();
    assert((await where(hob)) === 'me:battlefield', `History of Benalia is in ${await where(hob)}`);
    const lore = () => page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); return c ? (c.counters.lore || 0) : null; }, hob);
    assert((await lore()) === 1, `chapter I: lore should be 1, is ${await lore()}`);
    assert((await knights()).length === k0 + 1, `chapter I should make one Knight (had ${k0}, now ${(await knights()).length})`);
    await page.evaluate(() => Arena._phase('main1', 'me')); await wait(page, 300); await settle(); await wait(page, 400);
    assert((await lore()) === 2 && (await knights()).length === k0 + 2, `chapter II: lore ${await lore()}, knights ${(await knights()).length - k0}`);
    await page.evaluate(() => Arena._phase('main1', 'me')); await wait(page, 300); await settle();
    assert((await lore()) === 2, 'a second lore counter was added in the same turn');
    await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); c._loreTurn = -1; }, hob);
    await page.evaluate(() => Arena._phase('main1', 'me')); await wait(page, 300); await settle(); await wait(page, 800); await settle();
    const pumped = await page.evaluate(ks => ks.map(u => Arena._pt(Arena._state().players.me.zones.battlefield.find(x => x.uid === u))), await knights());
    assert(pumped.length >= 2 && pumped.every(pt => pt && pt.power === 4 && pt.toughness === 3), 'chapter III did not give the Knights +2/+1: ' + JSON.stringify(pumped));
    for (let i = 0; i < 10 && (await where(hob)) === 'me:battlefield'; i++) await wait(page, 300);
    assert((await where(hob)) === 'me:graveyard', `after chapter III the Saga should be sacrificed; it is in ${await where(hob)}`);
    await page.evaluate(() => { const bf = Arena._state().players.me.zones.battlefield; for (let i = bf.length - 1; i >= 0; i--) if (bf[i].isToken && /Knight/.test(bf[i].typeLine || '')) bf.splice(i, 1); });
  });
  await r.step(page, 'Round 33: Ragavan cast with dash has haste and returns at end step; Bitter Triumph lets you pay life', async () => {
    await toMain();
    const rg = await inject('Ragavan, Nimble Pilferer', 'Legendary Creature — Monkey Pirate', "Whenever Ragavan, Nimble Pilferer deals combat damage to a player, create a Treasure token and exile the top card of that player's library. Until end of turn, you may cast that card.\nDash {1}{R}"); await wait(page, 300);
    await page.evaluate(u => { const c = Arena._state().players.me.zones.hand.find(x => x.uid === u); c.power = '2'; c.toughness = '1'; }, rg);
    await handCard(rg).click(); await wait(page, 400);
    await dialogPick('1');
    await settle(); await wait(page, 600);
    assert((await where(rg)) === 'me:battlefield', `the dashed Ragavan is in ${await where(rg)}`);
    const st = await page.evaluate(u => { const s = Arena._state(); const c = s.players.me.zones.battlefield.find(x => x.uid === u); return { dashed: !!c.dashed, haste: (c.eotKws || []).includes('haste'), back: (s.fxDelayed || []).some(d => d.srcUid === u && d.when === 'nextEnd') }; }, rg);
    assert(st.dashed && st.haste && st.back, 'dash did not give haste and a return at end step: ' + JSON.stringify(st));
    await page.evaluate(() => { const s = Arena._state(); s.fxDelayed = []; });
    await dropMine('Ragavan, Nimble Pilferer');
    // Bitter Triumph: discard a card or pay 3 life
    const bear = await oppBear(); await wait(page, 300);
    const bt = await inject('Bitter Triumph', 'Instant', 'As an additional cost to cast this spell, discard a card or pay 3 life.\nDestroy target creature or planeswalker.'); await wait(page, 300);
    const life0 = await life('me'), h0 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    await handCard(bt).click(); await wait(page, 400);
    await dialogPick('1');
    for (let i = 0; i < 10 && !(await choosing()); i++) await wait(page, 200);
    assert(await choosing(), 'no target prompt after paying the additional cost');
    await page.locator(`.seat-opp .card[data-uid="${bear}"]`).click(); await wait(page, 300);
    await settle(); await wait(page, 600);
    assert((await life('me')) === life0 - 3, `paying life should cost 3 (life ${life0} -> ${await life('me')})`);
    assert((await page.evaluate(() => Arena._state().players.me.zones.hand.length)) === h0 - 1, 'a card was discarded even though you paid life');
    assert((await where(bear)) === 'p2:graveyard', `the bear is in ${await where(bear)}`);
  });
  await r.step(page, 'Round 32: tapping Forbidden Orchard for mana gives the opponent a Spirit', async () => {
    await toMain();
    const fo = await myCreature('Forbidden Orchard', 'Land', '{T}: Add one mana of any color.\nWhenever you tap Forbidden Orchard for mana, target opponent creates a 1/1 colorless Spirit creature token.', null, null);
    await page.evaluate(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); c.tapped = false; Arena.openTool('dice'); Arena.closeTool(); }, fo);
    const spirits = () => page.evaluate(() => Arena._state().players.p2.zones.battlefield.filter(c => /Spirit/.test(c.typeLine || '') && c.isToken).length);
    const s0 = await spirits();
    await page.locator(`.seat-me .card[data-uid="${fo}"]`).dblclick(); await wait(page, 500);
    for (let i = 0; i < 10 && (await choosing()); i++) { await page.locator('.seat-opp .plate .plate-name').first().click(); await wait(page, 300); }
    await settle(); await wait(page, 500);
    assert((await spirits()) === s0 + 1, `the opponent should get one Spirit token (had ${s0}, now ${await spirits()})`);
    await dropMine('Forbidden Orchard');
  });
  await r.step(page, 'Round 24: Veil of Summer, Mistrise Village and Haywire Mite', async () => {
    await toMain();
    // Veil of Summer: a card only if an opponent cast a blue or black spell, no counters this turn, hexproof from blue and black
    await page.evaluate(() => { const s = Arena._state(); s.fxCastLog = { p2: { turn: s.turn, all: 1, non: 1, cols: 'U' } }; const me = s.players.me; me.eotUncounter = 0; me.hexFrom = null; });
    const veil = await inject('Veil of Summer', 'Instant', "Draw a card if an opponent has cast a blue or black spell this turn. Spells you control can't be countered this turn. You and permanents you control gain hexproof from blue and from black until end of turn."); await wait(page, 300);
    const h0 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    await handCard(veil).click(); await wait(page, 400); await settle(); await wait(page, 400);
    const vs = await page.evaluate(() => { const s = Arena._state(), me = s.players.me; return { hand: me.zones.hand.length, unc: me.eotUncounter === s.turn, hex: me.hexFrom && me.hexFrom.turn === s.turn ? me.hexFrom.colors : null }; });
    assert(vs.hand === h0, `Veil of Summer should draw after a blue spell (hand ${h0} -> ${vs.hand})`);
    assert(vs.unc, "Veil of Summer did not stop your spells being countered this turn");
    assert(vs.hex === 'UB', 'Veil of Summer did not give hexproof from blue and black: ' + JSON.stringify(vs));
    const knight = await myCreature('Test Knight', 'Creature — Human Knight', '', '2', '2');
    const bear = await oppBear(); await wait(page, 300);
    await page.evaluate(u => { const c = Arena._state().players.p2.zones.battlefield.find(x => x.uid === u); c.colors = 'B'; }, bear);
    const cB = await page.evaluate(u => Arena._cands('p2', u), bear);
    assert(!cB.includes('p:me'), 'a black source could still target you through Veil of Summer');
    const kKey = 'c:' + knight;
    assert(!cB.includes(kKey), 'a black source could still target your creature through Veil of Summer');
    await page.evaluate(u => { const c = Arena._state().players.p2.zones.battlefield.find(x => x.uid === u); c.colors = 'R'; }, bear);
    const cR = await page.evaluate(u => Arena._cands('p2', u), bear);
    assert(cR.includes('p:me') && cR.includes(kKey), 'a red source should still be able to target you and your creature');
    await page.evaluate(() => { Arena._state().players.me.hexFrom = null; });
    // Veil without a blue or black spell from an opponent: no card
    await page.evaluate(() => { const s = Arena._state(); s.fxCastLog = { p2: { turn: s.turn, all: 1, non: 1, cols: 'R' } }; });
    const veil2 = await inject('Veil of Summer', 'Instant', "Draw a card if an opponent has cast a blue or black spell this turn. Spells you control can't be countered this turn. You and permanents you control gain hexproof from blue and from black until end of turn."); await wait(page, 300);
    const h1 = await page.evaluate(() => Arena._state().players.me.zones.hand.length);
    await handCard(veil2).click(); await wait(page, 400); await settle(); await wait(page, 400);
    assert((await page.evaluate(() => Arena._state().players.me.zones.hand.length)) === h1 - 1, 'Veil of Summer drew a card with no blue or black spell from an opponent');
    await page.evaluate(() => { const me = Arena._state().players.me; me.eotUncounter = 0; me.hexFrom = null; });
    await dropMine('Test Knight');
    // Mistrise Village: the next spell you cast this turn can't be countered
    const mv = await myCreature('Mistrise Village', 'Land', "Mistrise Village enters tapped unless you control a Mountain or a Forest.\n{T}: Add {U}.\n{U}, {T}: The next spell you cast this turn can't be countered.", null, null);
    await page.locator(`.seat-me .card[data-uid="${mv}"]`).click({ button: 'right' }); await wait(page, 300);
    await menuClick(page, "can't be countered"); await wait(page, 400); await settle(); await wait(page, 400);
    assert(await page.evaluate(() => Arena._state().players.me.nextUncounter === Arena._state().turn), 'Mistrise Village did not set up the next spell');
    await dropMine('Mistrise Village');
    await page.evaluate(() => { Arena._state().players.me.nextUncounter = null; });
    // Haywire Mite: exile target noncreature artifact or noncreature enchantment
    const mite = await myCreature('Haywire Mite', 'Artifact Creature — Insect', 'When Haywire Mite dies, you gain 2 life.\n{G}, Sacrifice Haywire Mite: Exile target noncreature artifact or noncreature enchantment.', '1', '1');
    const rock = await myCreature('Test Rock', 'Artifact', '', null, null);
    await page.locator(`.seat-me .card[data-uid="${mite}"]`).click({ button: 'right' }); await wait(page, 300);
    await menuClick(page, 'exile target'); await wait(page, 400);
    assert(await choosing(), 'Haywire Mite asked for no target');
    await page.locator(`.seat-me .card[data-uid="${rock}"]`).click(); await wait(page, 300);
    await settle(); await wait(page, 500);
    assert((await where(rock)) === 'me:exile', 'Haywire Mite did not exile the artifact: ' + (await where(rock)));
  });
  await r.step(page, "Thassa's Oracle wins the game when your devotion to blue covers your library", async () => {
    await toMain();
    const to = await inject("Thassa's Oracle", 'Creature — Merfolk Wizard', "When Thassa's Oracle enters, look at the top X cards of your library, where X is your devotion to blue. Put up to one of them on top of your library and the rest on the bottom of your library in a random order. If X is greater than or equal to the number of cards in your library, you win the game."); await wait(page, 300);
    await page.evaluate(u => { const s = Arena._state(); const c = s.players.me.zones.hand.find(x => x.uid === u); c.manaCost = '{U}{U}'; c.cmc = 2; c.power = '1'; c.toughness = '3'; s.players.me.zones.battlefield.forEach(x => { x.manaCost = ''; }); s.players.me.zones.library.splice(2); }, to);
    await handCard(to).click(); await wait(page, 400);
    for (let i = 0; i < 20 && !(await page.locator('#fx-picker.open').count()); i++) await wait(page, 300);
    if (await page.locator('#fx-picker.open').count()) await pickFirst();
    await settle(); await wait(page, 600);
    const over = await page.evaluate(() => Arena._state().gameOver);
    assert(over, 'the game did not end');
    assert(/Victory/.test(await page.locator('#go-kicker').textContent()), 'the game-over screen does not say Victory');
  });
  if (SHOTS) await page.screenshot({ path: `${OUT}/rules.png` });
  await r.step(page, 'no script errors', async () => assert(!errs.length, errs.join(' | ')));
  r.step = step0;
  await ctx.close();
}

// ---------------------------------------------------------------- combat vs AI
async function suiteCombat(browser, base, r) {
  const { page, errs, ctx } = await newPage(browser);
  await r.step(page, 'start', () => startGame(page, base));
  await r.step(page, 'attack the AI and deal damage', async () => {
    const uid = await putOnBattlefield(page, 'Creature'); await wait(page, 300);
    const oppLife = () => page.evaluate(() => Arena._state().players.p2.life);
    const before = await oppLife();
    // move to declare attackers
    for (let i = 0; i < 8; i++) {
      if ((await zones(page)).phase === 'declareAttackers') break;
      await page.click('#btn-pass-phase'); await wait(page, 300);
    }
    assert((await zones(page)).phase === 'declareAttackers', 'never reached declare attackers');
    await page.locator(`.seat-me .card[data-uid="${uid}"]`).click(); await wait(page, 300);
    for (let i = 0; i < 6; i++) {
      const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary');
      if (await dlg.count()) { await dlg.click(); await wait(page, 300); }
      if ((await zones(page)).phase.startsWith('main') || (await zones(page)).phase === 'main2') break;
      await page.click('#btn-pass-phase'); await wait(page, 700);
    }
    const after = await oppLife();
    const myDead = await page.evaluate(u => !Arena._state().players.me.zones.battlefield.some(c => c.uid === u), uid);
    assert(after < before || myDead, `no combat outcome (life ${before} -> ${after})`);
  });
  const putMine = (name, typeLine, oracle, p, t) => page.evaluate(([n, tl, o, pw, tg]) => {
    const s = Arena._state(); const me = s.players.me; const src = me.zones.library.find(c => /Creature/.test(c.typeLine)) || me.zones.library[0];
    const c = JSON.parse(JSON.stringify(src)); c.uid = 'mine' + Math.floor(Math.random() * 1e7); c.name = n; c.typeLine = tl; c.oracle = o; c.oracleText = o; c.oracle_text = o;
    c.power = pw; c.toughness = tg; c.faces = null; c.counters = {}; c.ptMod = {}; c.damage = 0; c.tapped = false; c.sick = false; c.row = tl.includes('Creature') ? 'front' : 'back'; c.owner = 'me';
    me.zones.battlefield.push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid;
  }, [name, typeLine, oracle, p, t]);
  const libs = () => page.evaluate(() => { const s = Arena._state(); return { me: s.players.me.zones.library.length, p2: s.players.p2.zones.library.length }; });
  let mineLibs = null;
  await r.step(page, 'Howling Mine goes on the battlefield', async () => {
    // earlier rounds can leave the AI near 0 life; its own spells (Eidolon) must not knock it out before its turn is checked
    await page.evaluate(() => { const s = Arena._state(); Object.values(s.players).forEach(p => { if (p.life < 60) p.life = 60; }); });
    await putMine('Howling Mine', 'Artifact', "At the beginning of each player's draw step, if Howling Mine is untapped, that player draws an additional card.", null, null); await wait(page, 300);
    mineLibs = await libs();
  });
  await r.step(page, 'AI takes its turn', async () => {
    await clickEndTurn(page); await wait(page, 4000);
    // The AI's spells now go on the stack and resolve one at a time, so its turn takes longer.
    for (let i = 0; i < 40; i++) {
      const block = page.locator('#btn-pass-phase');
      const st = await page.evaluate(() => ({ a: Arena._state().activeSeat, inc: !!Arena._state().incoming }));
      if (st.a === 'me') break;
      const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary');
      if (await dlg.count()) await dlg.click();
      else if (st.inc) await block.click();
      await wait(page, 1000);
    }
    const st = await page.evaluate(() => { const s = Arena._state(); return { a: s.activeSeat, t: s.turn, phase: s.phase, stack: s.stack.map(x => x.card.name), mode: s.mode2 && s.mode2.kind, busy: !!s.fxBusy, aiAt: s._aiAt, aiErr: s._aiErr || null, aiBusy: !!s.aiBusy, held: s.fxHeldBy || null, holding: !!s.fxHolding, dialog: !!document.querySelector('#dialog-modal.open'), picker: !!document.querySelector('#fx-picker.open'), log: [...document.querySelectorAll('#log-list li, .log-entry')].slice(-6).map(n => n.textContent.slice(0, 80)) }; });
    if (SHOTS && st.a !== 'me') await page.screenshot({ path: `${OUT}/combat-stuck.png` });
    assert(st.a === 'me' && st.t >= 3, `turn did not come back (${JSON.stringify(st)})`);
  });
  await r.step(page, "Howling Mine: each player drew an extra card in their draw step", async () => {
    await wait(page, 1500);
    for (let i = 0; i < 20; i++) { const st = await page.evaluate(() => ({ n: Arena._state().stack.length, ph: Arena._state().phase })); if (!st.n && st.ph !== 'untap' && st.ph !== 'upkeep' && st.ph !== 'draw') break; const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary'); if (await dlg.count()) await dlg.click(); await wait(page, 500); }
    const now = await libs();
    assert(mineLibs.p2 - now.p2 >= 2, `the AI drew ${mineLibs.p2 - now.p2} from its library on its turn, wanted at least 2`);
    assert(mineLibs.me - now.me === 2, `you drew ${mineLibs.me - now.me} in your draw step, wanted 2`);
  });
  await r.step(page, "Adeline's power counts your creatures, and her attack makes a token that's tapped and attacking", async () => {
    await page.evaluate(() => { const me = Arena._state().players.me; me.zones.battlefield.filter(c => /Howling Mine/.test(c.name)).forEach(c => { c.tapped = true; }); });
    const ad = await putMine('Adeline, Resplendent Cathar', 'Legendary Creature — Human Knight', "Vigilance\nAdeline's power is equal to the number of creatures you control.\nWhenever you attack, for each opponent, create a 1/1 white Human creature token that's tapped and attacking that player or a planeswalker they control.", '*', '4'); await wait(page, 300);
    const pw = await page.evaluate(u => { const s = Arena._state(); const c = s.players.me.zones.battlefield.find(x => x.uid === u); const n = s.players.me.zones.battlefield.filter(x => /Creature/.test(x.typeLine)).length; return { p: Arena._pt(c).power, t: Arena._pt(c).toughness, n }; }, ad);
    assert(pw.p === pw.n && pw.t === 4, `Adeline is ${pw.p}/${pw.t} with ${pw.n} creatures`);
    for (let i = 0; i < 10; i++) { if ((await zones(page)).phase === 'declareAttackers') break; await page.click('#btn-pass-phase'); await wait(page, 300); }
    assert((await zones(page)).phase === 'declareAttackers', 'never reached declare attackers');
    await page.locator(`.seat-me .card[data-uid="${ad}"]`).click(); await wait(page, 300);
    const toasts0 = await page.evaluate(() => [...document.querySelectorAll('.arena-toast')].map(t => t.textContent.slice(0, 120)));
    if (!(await page.evaluate(u => Arena._state().attackers.has(u), ad))) { await page.locator(`.seat-me .card[data-uid="${ad}"]`).click(); await wait(page, 300); }
    const humans = () => page.evaluate(() => Arena._state().players.me.zones.battlefield.filter(c => c.isToken && /Human/.test(c.name)).map(c => ({ tapped: !!c.tapped })));
    const h0 = (await humans()).length;
    let sawAttacking = false;
    for (let i = 0; i < 12; i++) {
      const dlg = page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary');
      if (await dlg.count()) { await dlg.click(); await wait(page, 300); }
      if (await page.evaluate(() => [...Arena._state().attackers.keys()].some(u => { const c = Arena._state().players.me.zones.battlefield.find(x => x.uid === u); return c && c.isToken && /Human/.test(c.name); }))) sawAttacking = true;
      const ph = (await zones(page)).phase;
      if (ph === 'main2') break;
      await page.click('#btn-pass-phase'); await wait(page, 600);
    }
    const hs = await humans();
    const adDiag = hs.length === h0 + 1 ? '' : JSON.stringify(await page.evaluate(u => ({ dbg: Arena._debug(u), phase: Arena._state().phase, att: Arena._state().attackers.size, stack: Arena._state().stack.map(x => x.name), log: [...document.querySelectorAll('#advisor-rules-feed .rules-message')].slice(-10).map(x => x.textContent.slice(0, 100)) }), ad)) + ' toasts ' + JSON.stringify(toasts0);
    const logTxt = await page.evaluate(() => [...document.querySelectorAll('#log-list li, .log-entry, #advisor-rules-feed .rules-message')].map(n => n.textContent).join(' | '));
    // the 1/1 token can be blocked and die in combat, so the log is the record that it was made
    assert(hs.length === h0 + 1 || /created 1 Human token/.test(logTxt), `expected one new Human token, got ${hs.length - h0} ${adDiag}`);
    assert(sawAttacking || hs.some(x => x.tapped), 'the Human token never attacked');
    assert(sawAttacking, `the Human token was never in the attack; log: ${logTxt.slice(-600)}`);
    assert(/tapped and attacking/.test(logTxt), 'the log does not say the token entered attacking');
  });
  if (SHOTS) await page.screenshot({ path: `${OUT}/combat.png` });
  await r.step(page, 'no script errors', async () => assert(!errs.length, errs.join(' | ')));
  await ctx.close();
}

// ---------------------------------------------------------------- commander
async function suiteCommander(browser, base, r) {
  const { page, errs, ctx } = await newPage(browser);
  await r.step(page, 'start EDH game', async () => {
    await startGame(page, base, { format: 'edh', deck: /Atraxa|Commander|EDH/i });
    assert(await page.evaluate(() => Arena._state().players.me.life) === 40, 'life is not 40');
  });
  await r.step(page, 'cast commander from command zone', async () => {
    const card = page.locator('.seat-me .cmd-zone .card').first();
    assert(await card.count(), 'no commander in command zone');
    await card.dblclick(); await wait(page, 600);
    // It goes on the stack first and resolves when no one responds.
    for (let i = 0; i < 20 && !(await page.evaluate(() => Arena._state().players.me.zones.battlefield.some(c => c.isCommander))); i++) await wait(page, 400);
    assert(await page.evaluate(() => Arena._state().players.me.zones.battlefield.some(c => c.isCommander)), 'commander not on battlefield');
  });
  await r.step(page, 'commander damage table opens', async () => {
    await page.click('.rail-btn[data-tool="game"]'); await wait(page, 300);
    await page.locator('.tp-btn', { hasText: /ommander damage/ }).first().click(); await wait(page, 400);
    assert(await page.locator('#cmd-matrix-modal.open, [id*="cmd-matrix"].open').count(), 'matrix not open');
    await page.keyboard.press('Escape'); await wait(page, 300);
  });
  if (SHOTS) await page.screenshot({ path: `${OUT}/commander.png` });
  await r.step(page, 'no script errors', async () => assert(!errs.length, errs.join(' | ')));
  await ctx.close();
}

// ---------------------------------------------------------------- pod
// Four seats: every opponent board stays on screen, and O / Shift+O / 1-3 move the focus.
async function suitePod(browser, base, r) {
  const { page, errs, ctx } = await newPage(browser, { width: 1366, height: 768 });
  const focus = () => page.evaluate(() => Arena._state().focusOpp);
  const opps = () => page.evaluate(() => Arena._state().seats.filter(s => s !== 'me'));
  await r.step(page, 'start 4-player pod', async () => {
    await startGame(page, base, { format: 'pod', deck: /Atraxa|Commander|EDH/i });
    assert((await opps()).length === 3, `expected 3 opponents, got ${(await opps()).length}`);
  });
  await r.step(page, 'all three opponent boards on screen', async () => {
    const boards = page.locator('.seat-opp .bf');
    assert(await boards.count() === 3, `expected 3 opponent boards, got ${await boards.count()}`);
    for (let i = 0; i < 3; i++) {
      const b = await boards.nth(i).boundingBox();
      assert(b && b.width > 150 && b.x >= -1 && b.x + b.width <= 1367, `opponent board ${i + 1} off screen or too narrow ${JSON.stringify(b)}`);
    }
  });
  await r.step(page, 'O cycles the focused opponent', async () => {
    const o = await opps();
    assert(await focus() === o[0], 'first opponent not focused at start');
    await page.keyboard.press('o'); await wait(page, 300);
    assert(await focus() === o[1], `O did not move focus to the second opponent (got ${await focus()})`);
    await page.keyboard.press('Shift+O'); await wait(page, 300);
    assert(await focus() === o[0], 'Shift+O did not move focus back');
    await page.keyboard.press('3'); await wait(page, 300);
    assert(await focus() === o[2], '3 did not focus the third opponent');
    const w = await page.locator(`.seat-opp[data-seat="${o[2]}"] .bf`).boundingBox();
    const w0 = await page.locator(`.seat-opp[data-seat="${o[0]}"] .bf`).boundingBox();
    assert(w && w0 && w.width > w0.width * 1.3, 'focused board is not wider than the others');
  });
  await r.step(page, 'opponent board card sizes (logged)', async () => {
    await page.evaluate(() => {
      const s = Arena._state();
      s.seats.filter(k => k !== 'me').forEach(k => {
        const p = s.players[k];
        for (let i = 0; i < 9 && p.zones.library.length; i++) {
          const c = p.zones.library.shift();
          c.row = /Land/.test(c.typeLine || '') ? 'back' : 'front';
          p.zones.battlefield.push(c);
        }
      });
      Arena.openTool('dice'); Arena.closeTool();
    });
    const sizes = async () => page.evaluate(() => Array.from(document.querySelectorAll('.seat-opp')).map(seat => ({
      seat: seat.dataset.seat, focused: seat.classList.contains('focused'),
      boardW: Math.round(seat.querySelector('.bf').getBoundingClientRect().width),
      rows: Array.from(seat.querySelectorAll('.bf-row')).map(r => `${r.dataset.row}:${r.querySelectorAll('.slot').length}x${getComputedStyle(r).getPropertyValue('--cw').trim()} ov${getComputedStyle(r).getPropertyValue('--ov').trim()}`).join(' '),
    })));
    for (const vp of [{ width: 1366, height: 768 }, { width: 1920, height: 1080 }]) {
      await page.setViewportSize(vp); await wait(page, 700);
      console.log(`  pod sizes at ${vp.width}x${vp.height}: ${JSON.stringify(await sizes())}`);
    }
    await page.setViewportSize({ width: 1366, height: 768 }); await wait(page, 500);
  });
  if (SHOTS) await page.screenshot({ path: `${OUT}/pod.png` });
  await r.step(page, 'no script errors', async () => assert(!errs.length, errs.join(' | ')));
  await ctx.close();
}

// ---------------------------------------------------------------- replay
async function suiteReplay(browser, base, r) {
  const { page, errs, ctx } = await newPage(browser);
  await r.step(page, 'replay loads and steps', async () => {
    await page.goto(base + '/sandbox'); await wait(page, 500);
    await page.click('.mode-card[data-format="replay"]'); await wait(page, 600);
    const row = page.locator('.replay-row').first();
    assert(await row.count(), 'no replays listed');
    await row.click(); await wait(page, 1200);
    assert(await page.evaluate(() => document.body.classList.contains('replay-mode')), 'not in replay mode');
    const info1 = await page.textContent('#replay-step-info');
    await page.click('#youtube-replay-bar button:has-text("Next")'); await wait(page, 500);
    assert((await page.textContent('#replay-step-info')) !== info1, 'step did not advance');
    assert(!(await page.locator('#sandbox-game-over.open').count()), 'game over shown during replay');
  });
  if (SHOTS) await page.screenshot({ path: `${OUT}/replay.png` });
  await r.step(page, 'no script errors', async () => assert(!errs.length, errs.join(' | ')));
  await ctx.close();
}

// ---------------------------------------------------------------- touch (tablet)
async function suiteTouch(browser, base, r) {
  const ctx = await browser.newContext({ viewport: { width: 1194, height: 834 }, hasTouch: true, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errs = await setup(page, { mockArt: MOCK_ART });
  const cdp = await ctx.newCDPSession(page);
  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const center = async loc => { const b = await loc.boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
  const doubleTap = async loc => { const [x, y] = await center(loc); await touch('touchStart', x, y); await touch('touchEnd'); await wait(page, 120); await touch('touchStart', x, y); await touch('touchEnd'); await wait(page, 500); };
  await r.step(page, 'start', () => startGame(page, base));
  const uid = await putOnBattlefield(page, 'Creature'); await wait(page, 400);
  const card = page.locator(`.seat-me .card[data-uid="${uid}"]`);
  const tapped = () => page.evaluate(u => Arena._state().players.me.zones.battlefield.find(c => c.uid === u).tapped, uid);
  await r.step(page, 'double-tap taps and untaps', async () => {
    await doubleTap(card); assert(await tapped(), 'not tapped');
    await wait(page, 300); await doubleTap(card); assert(!(await tapped()), 'not untapped');
  });
  await r.step(page, 'long-press opens card menu that stays open', async () => {
    await wait(page, 400);
    const [x, y] = await center(card);
    await touch('touchStart', x, y); await wait(page, 650); await touch('touchEnd'); await wait(page, 400);
    assert(await page.evaluate(() => document.getElementById('card-ctx-menu').style.display === 'block'), 'menu not open after lifting finger');
    await page.keyboard.press('Escape'); await wait(page, 300);
  });
  await r.step(page, 'touch drag plays a card from hand', async () => {
    await page.evaluate(() => { const me = Arena._state().players.me; const i = me.zones.library.findIndex(c => /Land/.test(c.typeLine)); me.zones.hand.push(me.zones.library.splice(i, 1)[0]); Arena.openTool('dice'); Arena.closeTool(); });
    await wait(page, 400);
    const before = await zones(page);
    const hb = await page.locator('#arena-hand .hand-card').last().boundingBox();
    const bf = await page.locator('.seat-me .bf').boundingBox();
    const sx = hb.x + hb.width / 2, sy = Math.min(hb.y + 25, 824), tx = bf.x + bf.width * 0.3, ty = bf.y + bf.height / 2;
    await touch('touchStart', sx, sy);
    for (let i = 1; i <= 12; i++) { await touch('touchMove', sx + (tx - sx) * i / 12, sy + (ty - sy) * i / 12); await wait(page, 16); }
    await touch('touchEnd'); await wait(page, 600);
    const after = await zones(page);
    assert(after.bf === before.bf + 1 && after.hand === before.hand - 1, `drag failed ${JSON.stringify([before, after])}`);
    assert(await page.evaluate(() => scrollX === 0 && scrollY === 0), 'page scrolled');
  });
  if (SHOTS) await page.screenshot({ path: `${OUT}/touch.png` });
  await r.step(page, 'no script errors', async () => assert(!errs.length, errs.join(' | ')));
  await ctx.close();
}

// ---------------------------------------------------------------- multiplayer
async function suiteMultiplayer(browser, base, r) {
  const mk = async () => { const x = await newPage(browser, { width: 1440, height: 860 }); await x.page.goto(base + '/sandbox'); await wait(x.page, 600); return x; };
  const A = await mk(), B = await mk();
  const st = x => x.page.evaluate(() => { const s = Arena._state(); const o = {}; for (const [k, v] of Object.entries(s.players)) o[k] = { name: v.name, life: v.life, bf: v.zones.battlefield.length, tapped: v.zones.battlefield.filter(c => c.tapped).length, gy: v.zones.graveyard.length }; return { mode: s.mode, active: s.activeSeat, turn: s.turn, phase: s.phase, players: o, incoming: !!s.incoming }; });
  const oppOf = s => Object.keys(s.players).find(k => k !== 'me');
  let who, other;
  await r.step(A.page, 'create and join pod', async () => {
    await A.page.click('.mp-header-btn'); await wait(A.page, 400);
    await A.page.fill('#mp-player-name', 'Alice'); await A.page.fill('#mp-pod-name', 'E2E Pod');
    await A.page.selectOption('#mp-format', 'modern');
    await A.page.click('button:has-text("Create Pod")'); await wait(A.page, 600);
    const code = (await A.page.textContent('#mp-room-code')).trim();
    assert(code.length >= 4, 'no room code');
    await B.page.click('.mp-header-btn'); await wait(B.page, 400);
    await B.page.fill('#mp-player-name', 'Bob'); await B.page.fill('#mp-join-code', code);
    await B.page.click('button:has-text("Join")'); await wait(B.page, 800);
    await A.page.click('#mp-start-btn'); await wait(A.page, 1000);
  });
  await r.step(A.page, 'both players start with decks', async () => {
    for (const x of [A, B]) {
      await pickDeck(x.page, 'player-deck-grid', /Red/i);
      await x.page.click('.btn-launch-match'); await wait(x.page, 1500);
      const keep = x.page.locator('#mull-actions button', { hasText: 'Keep' }); if (await keep.count()) await keep.click();
      await wait(x.page, 800);
    }
    await wait(A.page, 1500);
    const [a, b] = [await st(A), await st(B)];
    assert(a.mode === 'mp' && b.mode === 'mp', 'not in multiplayer mode');
    assert(Object.keys(a.players).length === 2 && Object.keys(b.players).length === 2, 'players missing');
    who = a.active === 'me' ? A : B; other = who === A ? B : A;
  });
  if (!who) { await A.ctx.close(); await B.ctx.close(); return; }
  await r.step(who.page, 'plays and taps sync to the other player', async () => {
    await who.page.evaluate(() => { const me = Arena._state().players.me; for (const re of [/Land/, /Creature/]) { const i = me.zones.library.findIndex(c => re.test(c.typeLine)); me.zones.hand.push(me.zones.library.splice(i, 1)[0]); } Arena.openTool('dice'); Arena.closeTool(); });
    await wait(who.page, 300);
    const hand = who.page.locator('#arena-hand .hand-card');
    await hand.nth((await hand.count()) - 2).click(); await wait(who.page, 400);
    await hand.nth((await hand.count()) - 1).click(); await wait(who.page, 500);
    // The creature goes on the stack; with no response it resolves after the pass window.
    for (let i = 0; i < 25 && (await who.page.evaluate(() => Arena._state().stack.length)); i++) await wait(who.page, 400);
    await who.page.locator('.seat-me .bf .card').first().dblclick(); await wait(who.page, 1500);
    const o = await st(other); const seen = o.players[oppOf(o)];
    assert(seen.bf >= 2, `other sees ${seen.bf} permanents`);
    assert(seen.tapped >= 1, 'tap not synced');
  });
  await r.step(who.page, 'life change syncs', async () => {
    await who.page.evaluate(() => { const s = Arena._state(); Arena.changeLife(Object.keys(s.players).find(k => k !== 'me'), -3); });
    await wait(who.page, 1500);
    assert((await st(other)).players.me.life === 17, 'damage not applied on the other client');
  });
  await r.step(who.page, 'turn passes and phase syncs', async () => {
    await clickEndTurn(who.page); await wait(who.page, 1800);
    assert((await st(other)).active === 'me', 'other player is not active');
    await other.page.click('#btn-pass-phase'); await wait(other.page, 1200);
    const [p1, p2] = [(await st(other)).phase, (await st(who)).phase];
    assert(p1 === p2, `phase out of sync: ${p1} vs ${p2}`);
  });
  await r.step(other.page, 'remote blocking resolves combat on both sides', async () => {
    await putOnBattlefield(other.page, 'Creature'); await wait(other.page, 800);
    await clickEndTurn(other.page); await wait(other.page, 2000);
    await who.page.click('#btn-pass-phase'); await wait(who.page, 500);
    if ((await st(who)).phase !== 'declareAttackers') { await who.page.click('#btn-pass-phase'); await wait(who.page, 500); }
    await who.page.locator('.seat-me .bf-front .card').first().click(); await wait(who.page, 600);
    const lifeBefore = (await st(other)).players.me.life;
    await who.page.click('#btn-pass-phase'); await wait(who.page, 1500);
    assert((await st(other)).incoming, 'defender was not asked to block');
    await other.page.locator('.seat-me .bf .card').first().click(); await wait(other.page, 200);
    await other.page.locator('.seat-opp .card.attacking').first().click(); await wait(other.page, 300);
    await other.page.click('#btn-pass-phase'); await wait(other.page, 2500);
    assert(!(await who.page.locator('#dialog-modal.open').count()), 'attacker fell back to the manual damage dialog');
    assert((await st(other)).players.me.life === lifeBefore, 'blocked attacker still dealt damage');
  });
  await r.step(other.page, 'reload mid-game puts you back in your seat', async () => {
    const mine = p => p.evaluate(() => { const s = Arena._state(), m = s.players.me; return { mode: s.mode, started: s.started, life: m.life, hand: m.zones.hand.map(c => c.uid).join(','), lib: m.zones.library.length, bf: m.zones.battlefield.length, opps: Object.keys(s.players).length, oppBf: Object.values(s.players).filter(p => p.id !== 'me').reduce((n, p) => n + p.zones.battlefield.length, 0) }; });
    await wait(other.page, 2000); // let the session save
    const before = await mine(other.page);
    await other.page.reload(); await wait(other.page, 3500);
    const after = await mine(other.page);
    assert(after.mode === 'mp' && after.started, `not back in the match (mode ${after.mode})`);
    assert(after.hand === before.hand, 'hand changed across the reload');
    assert(after.lib === before.lib && after.bf === before.bf && after.life === before.life, `board changed: ${JSON.stringify(before)} vs ${JSON.stringify(after)}`);
    assert(after.opps === before.opps && after.oppBf === before.oppBf, `opponent board not restored: ${before.oppBf} vs ${after.oppBf}`);
    assert(!(await other.page.locator('#deck-select-panel').isVisible()), 'deck picker shown after reload');
    // The rejoined seat still syncs: a life change reaches the other player.
    await other.page.evaluate(() => Arena.changeLife('me', -1)); await wait(other.page, 1500);
    assert((await st(who)).players[oppOf(await st(who))].life === before.life - 1, 'rejoined seat no longer syncs');
  });
  if (SHOTS) { await A.page.screenshot({ path: `${OUT}/mp-a.png` }); await B.page.screenshot({ path: `${OUT}/mp-b.png` }); }
  await r.step(A.page, 'no script errors', async () => assert(!A.errs.length && !B.errs.length, [...A.errs, ...B.errs].join(' | ')));
  await A.ctx.close(); await B.ctx.close();
}

// Four people in one live Commander pod: everyone sees the same three opponents, the same turn
// order, and a life change made by one player on all four screens.
async function suiteLivePod(browser, base, r) {
  const names = ['Alice', 'Bob', 'Cara', 'Dev'];
  const P = [];
  for (let i = 0; i < 4; i++) { const x = await newPage(browser, { width: 1366, height: 768 }); await x.page.goto(base + '/sandbox'); await wait(x.page, 500); P.push(x); }
  const view = x => x.page.evaluate(() => {
    const s = Arena._state();
    const seatOf = k => k === 'me' ? s.mpMySeat : s.players[k].mpSeat;
    const players = {};
    for (const [k, p] of Object.entries(s.players)) players[seatOf(k)] = { name: p.name, life: p.life, slot: k };
    return { mode: s.mode, started: s.started, mySeat: s.mpMySeat, active: s.activeSeat ? seatOf(s.activeSeat) : null, turn: s.turn, order: s.seats.map(seatOf), players };
  });
  await r.step(P[0].page, 'four players create, join and start a Commander pod', async () => {
    const A = P[0].page;
    await A.click('.mp-header-btn'); await wait(A, 400);
    await A.fill('#mp-player-name', names[0]); await A.fill('#mp-pod-name', 'E2E Commander');
    await A.selectOption('#mp-format', 'pod'); await wait(A, 200);
    await A.fill('#mp-max-players', '4');
    await A.click('button:has-text("Create Pod")'); await wait(A, 600);
    const code = (await A.textContent('#mp-room-code')).trim();
    for (let i = 1; i < 4; i++) {
      const pg = P[i].page;
      await pg.click('.mp-header-btn'); await wait(pg, 400);
      await pg.fill('#mp-player-name', names[i]); await pg.fill('#mp-join-code', code);
      await pg.click('button:has-text("Join")'); await wait(pg, 700);
    }
    await A.click('#mp-start-btn'); await wait(A, 1200);
    for (const x of P) {
      await pickDeck(x.page, 'player-deck-grid', /Atraxa|Commander|EDH/i);
      await x.page.click('.btn-launch-match'); await wait(x.page, 1500);
      const keep = x.page.locator('#mull-actions button', { hasText: 'Keep' }); if (await keep.count()) await keep.click();
      await wait(x.page, 600);
    }
    await wait(A, 2000);
    for (const x of P) {
      const v = await view(x);
      assert(v.mode === 'mp' && v.started, `${names[P.indexOf(x)]} is not in the game`);
      assert(Object.keys(v.players).length === 4, `${names[P.indexOf(x)]} sees ${Object.keys(v.players).length} players`);
      assert(v.players[v.mySeat].life === 40, 'starting life is not 40');
    }
  });
  await r.step(P[0].page, 'all four agree on names, seats and turn order', async () => {
    const vs = await Promise.all(P.map(view));
    const nameBySeat = vs[0].players;
    for (const v of vs) {
      for (const [seat, p] of Object.entries(v.players)) assert(p.name === nameBySeat[seat].name, `seat ${seat} is "${p.name}" on one screen and "${nameBySeat[seat].name}" on another`);
      assert(JSON.stringify(v.order) === JSON.stringify(vs[0].order), `turn order differs: ${JSON.stringify(v.order)} vs ${JSON.stringify(vs[0].order)}`);
      assert(v.active === vs[0].active, `active seat differs: ${v.active} vs ${vs[0].active}`);
    }
  });
  await r.step(P[0].page, 'ending a turn passes it to the next seat on every screen', async () => {
    const v0 = await view(P[0]);
    const activeIdx = (await Promise.all(P.map(view))).findIndex(v => v.active === v.mySeat);
    assert(activeIdx >= 0, 'nobody is the active player');
    const order = v0.order, next = order[(order.indexOf(v0.active) + 1) % order.length];
    await clickEndTurn(P[activeIdx].page); await wait(P[0].page, 2500);
    for (const x of P) { const v = await view(x); assert(v.active === next, `${names[P.indexOf(x)]} shows seat ${v.active} active, expected ${next}`); }
  });
  await r.step(P[0].page, 'one player\'s life change shows on all four screens', async () => {
    const vA = await view(P[0]);
    const target = Object.keys(vA.players).map(Number).find(sn => sn !== vA.mySeat);
    await P[0].page.evaluate(slot => Arena.changeLife(slot, -7), vA.players[target].slot); await wait(P[0].page, 2500);
    for (const x of P) { const v = await view(x); assert(v.players[target].life === 33, `${names[P.indexOf(x)]} shows ${v.players[target].life} for seat ${target}`); }
  });
  const left = new Set();
  const stillIn = () => P.filter((x, i) => !left.has(i));
  const passOn = async (label, act) => {
    const vs = await Promise.all(P.map(view));
    const idx = vs.findIndex((v, i) => !left.has(i) && v.active === v.mySeat);
    assert(idx >= 0, 'nobody is the active player');
    const order = vs[idx].order, gone = vs[idx].mySeat;
    let next = gone;
    for (let k = 1; k < order.length; k++) { const sn = order[(order.indexOf(gone) + k) % order.length]; const i = vs.findIndex(v => v.mySeat === sn); if (!left.has(i)) { next = sn; break; } }
    await act(P[idx].page); left.add(idx); await wait(P[0].page, 2500);
    for (const x of stillIn()) {
      const v = await view(x);
      assert(v.active === next, `after ${label}, ${names[P.indexOf(x)]} shows seat ${v.active} active, expected ${next}`);
      const out = await x.page.evaluate(sn => { const s = Arena._state(); const k = Object.keys(s.players).find(k => s.players[k].mpSeat === sn); return !!(k && s.players[k].eliminated); }, gone);
      assert(out, `after ${label}, ${names[P.indexOf(x)]} still shows seat ${gone} in the game`);
    }
  };
  await r.step(P[0].page, 'the active player leaving passes the turn and marks their seat out', async () => {
    await passOn('a leave', pg => pg.evaluate(() => MP.leavePod()));
  });
  await r.step(P[0].page, 'the active player conceding passes the turn too', async () => {
    await passOn('a concession', pg => pg.evaluate(() => Arena._mpConcede()));
  });
  await r.step(P[0].page, 'a player losing on their own turn hands the win to the last player', async () => {
    const vs = await Promise.all(P.map(view));
    const idx = vs.findIndex((v, i) => !left.has(i) && v.active === v.mySeat);
    assert(idx >= 0, 'nobody is the active player');
    await P[idx].page.evaluate(() => Arena.changeLife('me', -99)); left.add(idx); await wait(P[0].page, 2500);
    const winners = stillIn();
    assert(winners.length === 1, `expected one player left, found ${winners.length}`);
    const over = await winners[0].page.evaluate(() => Arena._state().gameOver);
    assert(over, `${names[P.indexOf(winners[0])]} was not shown the win`);
  });
  if (SHOTS) for (let i = 0; i < 4; i++) await P[i].page.screenshot({ path: `${OUT}/livepod-${i + 1}.png` });
  await r.step(P[0].page, 'no script errors', async () => { const e = P.flatMap(x => x.errs); assert(!e.length, e.join(' | ')); });
  for (const x of P) await x.ctx.close();
}

(async () => {
  let stub = null;
  let base = process.env.BASE_URL;
  if (!base) { stub = await require('./stub-server').start(0); base = stub.url; }
  console.log(`Play Realm browser test against ${base}${stub ? ' (offline stub)' : ''}, art: ${MOCK_ART ? 'placeholders' : 'Scryfall'}`);
  const browser = await chromium.launch();
  const all = [];
  const suites = { layout: suiteLayout, table: suiteTable, combat: suiteCombat, rules: suiteRules, commander: suiteCommander, pod: suitePod, replay: suiteReplay, touch: suiteTouch, multiplayer: suiteMultiplayer, livepod: suiteLivePod };
  for (const [name, fn] of Object.entries(suites)) {
    if (!want(name)) continue;
    const r = runner(name, OUT);
    try { await fn(browser, base, r); } catch (e) { r.results.push({ ok: false, suite: name, label: 'suite crashed', err: e.message.split('\n')[0] }); }
    for (const x of r.results) console.log(`${x.ok ? 'PASS' : 'FAIL'}  [${x.suite}] ${x.label}${x.ok ? '' : ' -- ' + x.err}`);
    all.push(...r.results);
  }
  await browser.close();
  // On a claude/ branch in GitHub Actions, also play the two-player showcase and print its
  // pictures into the log, so the table can be reviewed by eye without downloading artifacts.
  if (process.env.GITHUB_ACTIONS && /^claude\//.test(process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME || '')) {
    process.env.DUMP_SHOTS = '1';
    try { await require('./showcase_2p').run(base); } catch (e) { console.log('NOTE showcase crashed: ' + e.message); }
  }
  if (stub) await stub.close();
  const failed = all.filter(x => !x.ok);
  console.log(`\n${all.length - failed.length}/${all.length} steps passed`);
  process.exit(failed.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
