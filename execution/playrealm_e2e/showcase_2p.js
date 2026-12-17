// Two-player showcase: plays a short real game between two browsers on the live table and saves a
// screenshot from each player's seat at every moment worth looking at. It asserts nothing and never
// fails the build; it exists so the table can be judged by eye, the way a player sees it.
//
//   node execution/playrealm_e2e/showcase_2p.js            (offline stub server, real card art)
//   DUMP_SHOTS=1 ...   also print every picture into the log as base64, between @@SHOT/@@END lines,
//                      for environments that cannot download build artifacts.
const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright');
const { setup, pickDeck, clickEndTurn } = require('./lib');

const OUT = path.join(__dirname, 'out', 'showcase');
const wait = (p, ms) => p.waitForTimeout(ms);
const notes = [];
const note = s => { notes.push(s); console.log('NOTE ' + s); };

async function seat(browser, name, vp) {
  const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errs = await setup(page, { mockArt: process.env.MOCK_ART === '1' });
  return { name, page, ctx, errs };
}

const shots = [];
async function shot(x, label) {
  const file = path.join(OUT, `${String(shots.length + 1).padStart(2, '0')}-${x.name.toLowerCase()}-${label}.jpg`);
  try { await x.page.screenshot({ path: file, type: 'jpeg', quality: 72 }); shots.push(file); }
  catch (e) { note(`screenshot ${label} failed: ${e.message.split('\n')[0]}`); }
}

// Moves the first library cards matching each pattern into the hand, then redraws, so the
// scripted game has the cards it needs without depending on the shuffle.
const rig = (x, patterns) => x.page.evaluate(pats => {
  const me = Arena._state().players.me;
  for (const src of pats) {
    const re = new RegExp(src);
    const i = me.zones.library.findIndex(c => re.test(c.name) || re.test(c.typeLine));
    if (i >= 0) me.zones.hand.push(me.zones.library.splice(i, 1)[0]);
  }
  Arena.openTool('dice'); Arena.closeTool();
}, patterns);

// Plays the hand card whose name matches, by clicking it the way a player would.
async function playFromHand(x, nameRe) {
  const card = x.page.locator('#arena-hand .hand-card').filter({ has: x.page.locator(`[data-name]`) });
  const uid = await x.page.evaluate(src => {
    const re = new RegExp(src); const c = Arena._state().players.me.zones.hand.find(c => re.test(c.name)); return c && c.uid;
  }, nameRe.source);
  if (!uid) { note(`${x.name}: no ${nameRe} in hand`); return false; }
  const el = x.page.locator(`#arena-hand .hand-card[data-uid="${uid}"]`);
  if (!(await el.count())) { note(`${x.name}: hand card element for ${nameRe} not found`); return false; }
  await el.click(); await wait(x.page, 700);
  // A spell may open a target or stack prompt; resolve it so the board settles.
  const ok = x.page.locator('#dialog-foot .arena-btn-primary');
  if (await ok.count() && await ok.first().isVisible()) { await ok.first().click(); await wait(x.page, 500); }
  if (await x.page.locator('body.fx-choosing').count()) { await x.page.locator('.seat-opp .plate .plate-name').first().click(); await wait(x.page, 500); }
  // Spells and creatures wait on the stack for the other player's pass window.
  for (let i = 0; i < 30 && await x.page.evaluate(() => Arena._state().stack.length); i++) await wait(x.page, 400);
  void card;
  return true;
}

const view = x => x.page.evaluate(() => {
  const s = Arena._state();
  return { active: s.activeSeat, phase: s.phase, turn: s.turn, incoming: !!s.incoming,
    me: { life: s.players.me.life, hand: s.players.me.zones.hand.length, bf: s.players.me.zones.battlefield.length } };
});

async function endTurn(x) { await clickEndTurn(x.page); await wait(x.page, 1800); }

async function run(base) {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const vp = { width: 1920, height: 1080 };
  const A = await seat(browser, 'Alice', vp), B = await seat(browser, 'Bob', vp);
  try {
    for (const x of [A, B]) { await x.page.goto(base + '/sandbox'); await wait(x.page, 800); }
    await shot(A, 'setup-screen');

    // Lobby: Alice makes a two-player pod, Bob joins by code.
    await A.page.click('.mp-header-btn'); await wait(A.page, 500);
    await A.page.fill('#mp-player-name', 'Alice'); await A.page.fill('#mp-pod-name', 'Friday game');
    await A.page.selectOption('#mp-format', 'modern');
    await A.page.click('button:has-text("Create Pod")'); await wait(A.page, 800);
    const code = (await A.page.textContent('#mp-room-code')).trim();
    await B.page.click('.mp-header-btn'); await wait(B.page, 500);
    await B.page.fill('#mp-player-name', 'Bob'); await B.page.fill('#mp-join-code', code);
    await B.page.click('button:has-text("Join")'); await wait(B.page, 900);
    await shot(A, 'lobby-both-joined');
    await A.page.click('#mp-start-btn'); await wait(A.page, 1200);

    // Decks and opening hands.
    await pickDeck(A.page, 'player-deck-grid', /Red/i);
    await shot(A, 'deck-picker');
    await A.page.click('.btn-launch-match'); await wait(A.page, 2500);
    await shot(A, 'opening-hand');
    await pickDeck(B.page, 'player-deck-grid', /Azorius/i);
    await B.page.click('.btn-launch-match'); await wait(B.page, 2500);
    for (const x of [A, B]) { const keep = x.page.locator('#mull-actions button', { hasText: 'Keep' }); if (await keep.count()) await keep.click(); await wait(x.page, 900); }
    await wait(A.page, 1500);
    await shot(A, 'turn-one'); await shot(B, 'turn-one');

    const first = (await view(A)).active === 'me' ? A : B;
    const second = first === A ? B : A;
    const deckOf = x => x === A ? { land: /Mountain|Inspiring/, c1: /Goblin Guide/, c2: /Swiftspear/, c3: /Eidolon/, spell: /Lightning Bolt/ }
      : { land: /Plains|Island/, c1: /Grizzly Bears/, c2: /Serra Angel/, c3: /Grizzly Bears/, spell: /Swords to Plowshares/ };

    // A few turns of development, played through the hand like a person would.
    for (let round = 0; round < 3; round++) {
      for (const x of [first, second]) {
        const d = deckOf(x);
        const want = [d.land.source];
        if (round === 0) want.push(d.c1.source);
        if (round === 1) want.push(d.c2.source);
        if (round === 2) want.push(d.c3.source, d.spell.source);
        await rig(x, want); await wait(x.page, 300);
        await playFromHand(x, d.land);
        if (round === 0) await playFromHand(x, d.c1);
        if (round === 1) await playFromHand(x, d.c2);
        if (round === 2) await playFromHand(x, d.c3);
        if (round === 1 && x === first) { await shot(first, 'mid-game-my-turn'); await shot(second, 'mid-game-their-turn'); }
        await endTurn(x);
      }
    }
    await shot(A, 'developed-board'); await shot(B, 'developed-board');

    // Combat: the active player attacks with everything that can, the defender blocks one.
    const atk = (await view(A)).active === 'me' ? A : B;
    const def = atk === A ? B : A;
    await atk.page.click('#btn-pass-phase'); await wait(atk.page, 600);
    if ((await view(atk)).phase !== 'declareAttackers') { await atk.page.click('#btn-pass-phase'); await wait(atk.page, 600); }
    const front = atk.page.locator('.seat-me .bf-front .card');
    const n = await front.count();
    for (let i = 0; i < n; i++) { await front.nth(i).click(); await wait(atk.page, 250); }
    await shot(atk, 'attackers-declared'); await shot(def, 'sees-attackers');
    await atk.page.click('#btn-pass-phase'); await wait(atk.page, 1800);
    if ((await view(def)).incoming) {
      await shot(def, 'block-prompt');
      const mine = def.page.locator('.seat-me .bf-front .card');
      if (await mine.count()) {
        await mine.first().click(); await wait(def.page, 250);
        await def.page.locator('.seat-opp .card.attacking').first().click(); await wait(def.page, 400);
        await shot(def, 'blocker-assigned');
      }
      await def.page.click('#btn-pass-phase'); await wait(def.page, 2500);
    } else note('defender was not asked to block');
    await shot(atk, 'after-combat'); await shot(def, 'after-combat');

    // Back on the attacker's turn: cast an instant from the hand and show the stack.
    {
      const d = deckOf(atk);
      await rig(atk, [d.spell.source]); await wait(atk.page, 300);
      const uid = await atk.page.evaluate(src => { const re = new RegExp(src); const c = Arena._state().players.me.zones.hand.find(c => re.test(c.name)); return c && c.uid; }, d.spell.source);
      if (uid) {
        await atk.page.locator(`#arena-hand .hand-card[data-uid="${uid}"]`).click(); await wait(atk.page, 900);
        await shot(atk, 'spell-cast'); await shot(def, 'sees-spell');
        const dlg = atk.page.locator('#dialog-modal.open');
        if (await dlg.count()) { note('casting opened a dialog'); await shot(atk, 'spell-dialog'); }
        // Removal asks for a target: pick the opponent's first creature (or the opponent).
        if (await atk.page.locator('body.fx-choosing').count()) {
          await shot(atk, 'choosing-target');
          const tgt = atk.page.locator('.seat-opp .card.fx-legal');
          if (await tgt.count()) await tgt.first().click(); else await atk.page.locator('.seat-opp .plate .plate-name').first().click();
          await wait(atk.page, 700);
          await shot(atk, 'spell-on-stack'); await shot(def, 'sees-spell-on-stack');
        }
        for (let i = 0; i < 30 && await atk.page.evaluate(() => Arena._state().stack.length); i++) await wait(atk.page, 400);
        await shot(atk, 'spell-resolved');
      }
    }

    // A burn spell to the face and a removal spell, so the graveyard and exile fill up.
    await atk.page.evaluate(() => { const s = Arena._state(); const me = s.players.me;
      const mv = (from, to, n) => { for (let i = 0; i < n && me.zones[from].length; i++) me.zones[to].push(me.zones[from].shift()); };
      mv('library', 'graveyard', 3); mv('library', 'exile', 1); Arena.openTool('dice'); Arena.closeTool(); });
    await atk.page.evaluate(() => { const s = Arena._state(); Arena.changeLife(Object.keys(s.players).find(k => k !== 'me'), -3); });
    await wait(atk.page, 1500);

    // A card up close, the way a player reads it.
    const anyCard = def.page.locator('.seat-opp .bf .card').first();
    if (await anyCard.count()) { await anyCard.hover(); await wait(def.page, 900); await shot(def, 'hover-opponent-card'); }
    await def.page.mouse.move(5, 500); await wait(def.page, 300);

    await shot(A, 'late-game'); await shot(B, 'late-game');

    // Same table on a common laptop screen.
    await A.page.setViewportSize({ width: 1366, height: 768 }); await wait(A.page, 1200);
    await shot(A, 'laptop-1366');
    await B.page.setViewportSize({ width: 1536, height: 730 }); await wait(B.page, 1200);
    await shot(B, 'windows-laptop-1536x730');
    await B.page.setViewportSize({ width: 1280, height: 640 }); await wait(B.page, 1200);
    await shot(B, 'small-1280x640');

    for (const x of [A, B]) if (x.errs.length) note(`${x.name} script errors: ${x.errs.join(' | ').slice(0, 400)}`);
  } catch (e) {
    note('showcase stopped: ' + e.message.split('\n')[0]);
    await shot(A, 'stopped').catch(() => {}); await shot(B, 'stopped').catch(() => {});
  } finally {
    await browser.close();
  }
  console.log(`showcase: ${shots.length} pictures in ${OUT}`);
  if (process.env.DUMP_SHOTS === '1') {
    for (const f of shots) {
      const b = fs.readFileSync(f).toString('base64');
      // Waits for the pipe to drain after each line: the test exits right after this, and a piped
      // stdout drops whatever is still buffered at exit.
      const w = s => new Promise(r => { if (process.stdout.write(s + '\n')) r(); else process.stdout.once('drain', r); });
      await w('@@SHOT ' + path.basename(f));
      for (let i = 0; i < b.length; i += 6000) await w('@@B ' + b.slice(i, i + 6000));
      await w('@@END');
    }
    await new Promise(r => process.stdout.write('', r));
  }
  return { shots, notes };
}

module.exports = { run };
if (require.main === module) {
  (async () => {
    let base = process.env.BASE_URL, stub = null;
    if (!base) { stub = await require('./stub-server').start(0); base = stub.url; }
    await run(base);
    if (stub) await stub.close();
    process.exit(0);
  })().catch(e => { console.error(e); process.exit(0); });
}
