// Two players on two browsers: a spell that makes the other player decide something waits for
// their answer over the network. Checks Fact or Fiction (the opponent splits the piles, the caster
// picks one) and Combustible Gearhulk (the opponent chooses draw or damage). Exits 1 on a failure.
const { chromium } = require('playwright');
const { setup, pickDeck } = require('./lib');

const wait = (p, ms) => p.waitForTimeout(ms);
let fails = 0;
const check = (ok, what, info) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${ok ? '' : ' -- ' + JSON.stringify(info || {})}`); if (!ok) fails++; };

async function seat(browser, name) {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errs = await setup(page, { mockArt: true });
  page.on('dialog', d => d.dismiss().catch(() => {}));
  return { name, page, ctx, errs };
}
const view = x => x.page.evaluate(() => { const s = Arena._state(); const me = s.players.me; return { active: s.activeSeat, phase: s.phase, hand: me.zones.hand.length, gy: me.zones.graveyard.length, lib: me.zones.library.length, life: me.life, stack: s.stack.length, opp: Object.entries(s.players).filter(([k]) => k !== 'me').map(([, p]) => p.life)[0] }; });

async function castFromHand(x, name, typeLine, oracle, cmc) {
  const uid = await x.page.evaluate(([name, typeLine, oracle, cmc]) => {
    const s = Arena._state(); const me = s.players.me; const src = me.zones.library[me.zones.library.length - 1];
    const c = JSON.parse(JSON.stringify(src)); c.uid = 'ask' + Math.floor(Math.random() * 1e8);
    Object.assign(c, { name, typeLine, oracle, oracleText: oracle, oracle_text: oracle, manaCost: '', cmc, faces: null, counters: {}, ptMod: {}, owner: 'me' });
    for (const k of ['eotKws', 'eotFlags', 'kwWire', 'keywords', 'isToken', 'faceDown']) delete c[k];
    if (/Creature/.test(typeLine)) { c.power = '5'; c.toughness = '5'; }
    me.zones.hand.push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid;
  }, [name, typeLine, oracle, cmc]);
  await wait(x.page, 300);
  await x.page.locator(`#arena-hand .hand-card[data-uid="${uid}"]`).click();
  await wait(x.page, 800);
  return uid;
}
// waits until the page shows the open picker or dialog, or the time runs out
async function waitFor(x, sel, ms = 30000) { try { await x.page.waitForSelector(sel, { timeout: ms }); return true; } catch { return false; } }

(async () => {
  let base = process.env.BASE_URL, stub = null;
  if (!base) { stub = await require('./stub-server').start(0); base = stub.url; }
  const browser = await chromium.launch();
  const A = await seat(browser, 'Alice'), B = await seat(browser, 'Bob');
  try {
    for (const x of [A, B]) { await x.page.goto(base + '/sandbox'); await wait(x.page, 800); }
    await A.page.click('.mp-header-btn'); await wait(A.page, 500);
    await A.page.fill('#mp-player-name', 'Alice'); await A.page.fill('#mp-pod-name', 'Ask test');
    await A.page.selectOption('#mp-format', 'modern');
    await A.page.click('button:has-text("Create Pod")'); await wait(A.page, 800);
    const code = (await A.page.textContent('#mp-room-code')).trim();
    await B.page.click('.mp-header-btn'); await wait(B.page, 500);
    await B.page.fill('#mp-player-name', 'Bob'); await B.page.fill('#mp-join-code', code);
    await B.page.click('button:has-text("Join")'); await wait(B.page, 900);
    await A.page.click('#mp-start-btn'); await wait(A.page, 1200);
    await pickDeck(A.page, 'player-deck-grid', /Red/i); await A.page.click('.btn-launch-match'); await wait(A.page, 2500);
    await pickDeck(B.page, 'player-deck-grid', /Azorius/i); await B.page.click('.btn-launch-match'); await wait(B.page, 2500);
    for (const x of [A, B]) { const keep = x.page.locator('#mull-actions button', { hasText: 'Keep' }); if (await keep.count()) await keep.click(); await wait(x.page, 900); }
    await wait(A.page, 1500);
    const act = (await view(A)).active === 'me' ? A : B, other = act === A ? B : A;
    // to a main phase
    for (let i = 0; i < 8 && !/main/.test((await view(act)).phase); i++) { await act.page.click('#btn-pass-phase').catch(() => {}); await wait(act.page, 700); }

    // Fact or Fiction: the other player separates, the caster takes pile 1
    const v0 = await view(act);
    await castFromHand(act, 'Fact or Fiction', 'Instant', 'Reveal the top five cards of your library. An opponent separates those cards into two piles. Put one pile into your hand and the other into your graveyard.', 4);
    const asked = await waitFor(other, '#fx-picker.open .fx-pick');
    check(asked, `${other.name} is asked to separate the piles`);
    if (asked) {
      await other.page.locator('#fx-picker.open .fx-pick').first().click(); await wait(other.page, 200);
      await other.page.locator('#fx-picker.open .arena-btn-primary').click();
    }
    const chose = await waitFor(act, '#dialog-modal.open select');
    check(chose, `${act.name} is asked to choose a pile`);
    if (chose) await act.page.locator('#dialog-modal.open #dialog-foot .arena-btn-primary').click();
    await wait(act.page, 1500);
    const v1 = await view(act);
    check(v1.lib === v0.lib - 5 && v1.hand === v0.hand + 1 && v1.gy === v0.gy + 5, 'Fact or Fiction: pile 1 (one card) to hand, the other four and the spell to the graveyard', { v0, v1 });

    // Combustible Gearhulk: the other player says no, so the caster mills three and the opponent takes the damage
    const g0 = await view(act);
    const top3 = await act.page.evaluate(() => Arena._state().players.me.zones.library.slice(0, 3).reduce((t, c) => t + (c.cmc || 0), 0));
    const ol0 = (await view(other)).life;
    await castFromHand(act, 'Combustible Gearhulk', 'Artifact Creature — Construct', "First strike\nWhen Combustible Gearhulk enters, target opponent may have you draw three cards. If the player doesn't, mill three cards, then Combustible Gearhulk deals damage to that player equal to the total mana value of those cards.", 6);
    for (let i = 0; i < 6; i++) { if (await act.page.locator('body.fx-choosing').count()) { await act.page.evaluate(() => { const p = document.querySelector('.plate.fx-legal:not([data-seat="me"])') || document.querySelector('.plate[data-seat]:not([data-seat="me"])'); if (p) p.click(); }); } await wait(act.page, 400); }
    const yn = await waitFor(other, '#dialog-modal.open');
    check(yn, `${other.name} is asked whether to let ${act.name} draw`);
    if (!yn) for (const x of [act, other]) console.log(`  ${x.name} log:`, await x.page.evaluate(() => [...document.querySelectorAll('#advisor-rules-feed > *')].slice(-12).map(e => e.textContent.trim().slice(0, 90)).join(' | ')), JSON.stringify(await x.page.evaluate(() => { const s = Arena._state(); return { stack: s.stack.map(i => i.card && i.card.name), bf: s.players.me.zones.battlefield.map(c => c.name).slice(-3), choosing: document.body.classList.contains('fx-choosing'), dlg: !!document.querySelector('#dialog-modal.open'), picker: !!document.querySelector('#fx-picker.open') }; })));
    if (yn) await other.page.locator('#dialog-modal.open #dialog-foot .arena-btn-ghost').click();
    await wait(act.page, 2500);
    const g1 = await view(act);
    check(g1.gy === g0.gy + 3 && g1.hand === g0.hand, 'Gearhulk: the answer "no" mills three cards', { g0, g1 });
    const o1 = await view(other);
    check(o1.life === ol0 - top3, 'Gearhulk: the opponent took damage equal to the milled cards\' total mana value', { before: ol0, after: o1.life, top3 });
    const errs = A.errs.concat(B.errs);
    check(!errs.length, 'no page errors', errs.slice(0, 3));
  } finally { await browser.close(); if (stub) await stub.close(); }
  console.log(fails ? `mp ask: ${fails} failed` : 'mp ask: all passed');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.error('mp ask harness failed:', e.message); process.exit(1); });
