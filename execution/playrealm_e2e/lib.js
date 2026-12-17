// Shared helpers for the Play Realm browser tests.
const crypto = require('crypto');
const idFor = n => { const h = crypto.createHash('md5').update(n).digest('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`; };
const COLORS = ['#7a5c2e', '#2e5a7a', '#3c2e5a', '#7a2e2e', '#2e7a46', '#6b6b6b'];
function svgFor(name) {
  const h = parseInt(crypto.createHash('md5').update(name).digest('hex').slice(0, 2), 16);
  const c = COLORS[h % COLORS.length]; const esc = s => s.replace(/[&<>']/g, '');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="488" height="680"><rect width="488" height="680" rx="22" fill="#111"/><rect x="18" y="18" width="452" height="644" rx="14" fill="${c}"/><rect x="34" y="34" width="420" height="44" rx="8" fill="#e8e0cc"/><text x="46" y="65" font-family="Georgia" font-size="26" font-weight="bold" fill="#111">${esc(name).slice(0, 26)}</text><rect x="40" y="88" width="408" height="300" fill="${c}" opacity="0.6"/><rect x="34" y="398" width="420" height="36" rx="6" fill="#e8e0cc"/><rect x="40" y="446" width="408" height="190" rx="6" fill="#efe9da"/></svg>`;
}

// mockArt answers Scryfall with generated placeholder cards (offline runs);
// with mockArt false the real Scryfall art is fetched.
async function setup(page, { mockArt = true } = {}) {
  const nameById = {};
  const errs = [];
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource|net::ERR_/.test(m.text())) errs.push('console: ' + m.text()); });
  if (mockArt) {
    await page.route('https://api.scryfall.com/**', async r => {
      const req = r.request();
      if (req.url().includes('/cards/collection')) {
        const body = JSON.parse(req.postData() || '{}');
        const data = (body.identifiers || []).filter(i => i.name).map(i => { const id = idFor(i.name); nameById[id] = i.name; return { id, name: i.name, image_uris: { normal: `https://cards.scryfall.io/normal/front/${id[0]}/${id[1]}/${id}.jpg` } }; });
        return r.fulfill({ json: { data } });
      }
      return r.fulfill({ status: 503, body: '' });
    });
    await page.route('https://cards.scryfall.io/**', r => { const m = r.request().url().match(/([0-9a-f-]{36})\.jpg/); return r.fulfill({ contentType: 'image/svg+xml', body: svgFor((m && nameById[m[1]]) || 'Card') }); });
    await page.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
  }
  await page.route(/youtube|ytimg|googlevideo/, r => r.abort());
  return errs;
}

// Picks a preset (AI meta) deck by name pattern, so the test works logged in or out.
async function pickDeck(page, grid, nameRe) {
  const presets = page.locator(`#${grid} .deck-select-tile.preset-deck-item`);
  await presets.first().waitFor({ timeout: 8000 });
  const match = nameRe ? presets.filter({ hasText: nameRe }) : presets;
  await ((await match.count()) ? match.first() : presets.first()).click();
}

async function startGame(page, base, { format = 'modern', deck = /Red/i, first = 'me' } = {}) {
  await page.goto(base + '/sandbox'); await page.waitForTimeout(500);
  await page.click(`.mode-card[data-format="${format}"]`); await page.waitForTimeout(200);
  await pickDeck(page, 'player-deck-grid', deck);
  const opp = page.locator('#opp-deck-grid .deck-select-tile');
  if (await opp.count() && await opp.first().isVisible()) await opp.first().click();
  await page.selectOption('#first-player-select', first);
  await page.click('.btn-launch-match'); await page.waitForTimeout(1200);
  const keep = page.locator('#mull-actions button', { hasText: 'Keep' });
  if (await keep.count()) await keep.click();
  await page.waitForTimeout(1200);
}

async function menuClick(page, text) {
  const item = page.locator('#card-ctx-menu .ctx-item', { hasText: text }).first();
  await item.hover(); await item.click();
}

// Moves the first library card whose type line matches typeSrc onto the battlefield.
const putOnBattlefield = (page, typeSrc) => page.evaluate(src => {
  const s = Arena._state(); const me = s.players.me; const re = new RegExp(src);
  const i = me.zones.library.findIndex(c => re.test(c.typeLine)); if (i < 0) return null;
  const c = me.zones.library.splice(i, 1)[0]; c.row = /Land/.test(c.typeLine) ? 'back' : 'front'; c.sick = false;
  me.zones.battlefield.push(c); Arena.openTool('dice'); Arena.closeTool(); return c.uid;
}, typeSrc);

const zones = page => page.evaluate(() => { const s = Arena._state(); const z = s.players.me.zones; return { hand: z.hand.length, lib: z.library.length, bf: z.battlefield.length, gy: z.graveyard.length, ex: z.exile.length, stack: s.stack.length, phase: s.phase, life: s.players.me.life }; });

function runner(suite, outDir) {
  const results = [];
  return {
    results,
    async step(page, label, fn) {
      const t = Date.now();
      // the cards on the table before this step, so a failed step can't leave its test cards behind for the next one
      const before = await page.evaluate(() => { try { if (typeof Arena === 'undefined' || !Arena._state) return null; const s = Arena._state(); const u = []; Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => z.forEach(c => u.push(c.uid)))); return u; } catch (x) { return null; } }).catch(() => null);
      try { await fn(); results.push({ ok: true, suite, label, ms: Date.now() - t }); }
      catch (e) {
        // keep Playwright's call log (what was waited for, what covered the element) and what the table showed
        const why = String(e.message || '').split('\n').map(x => x.trim()).filter(Boolean).slice(0, 14).join(' | ').slice(0, 1400);
        const ui = await page.evaluate(() => { try { const s = typeof Arena !== 'undefined' && Arena._state ? Arena._state() : null; const bn = document.querySelector('#mode-banner'); const banner = bn ? bn.textContent || '' : ''; const dlg = document.querySelector('.modal.open, #dialog-modal.open'); const anims = (document.getAnimations ? document.getAnimations() : []).slice(0, 8).map(a => (a.animationName || a.transitionProperty || '?') + '@' + ((a.effect && a.effect.target && (a.effect.target.id || a.effect.target.className)) || '').toString().slice(0, 40)); return JSON.stringify({ phase: s && s.phase, active: s && s.activeSeat, stack: s && s.stack.length, mode2: s && s.mode2 ? s.mode2.kind : null, bannerShown: bn ? getComputedStyle(bn).display : null, banner: banner.trim().slice(0, 80), dialog: dlg ? (dlg.id || dlg.className) + ': ' + dlg.textContent.trim().slice(0, 160) : null, body: document.body.className.slice(0, 120), scroll: [scrollX, scrollY, document.scrollingElement.scrollHeight, innerHeight], anims, nAnims: document.getAnimations ? document.getAnimations().length : -1, dbg: (() => { try { const d = Arena._debug(); return { flushing: d.flushing, queue: d.queue, sba: d.sba, combat: d.combat, picker: !!document.querySelector('#fx-picker.open') }; } catch (e) { return null; } })(), feed: Array.from(document.querySelectorAll('#advisor-rules-feed > *')).slice(-6).map(n => n.textContent.trim().slice(0, 110)) }); } catch (x) { return 'ui?'; } }).catch(() => 'ui?');
        // which cards move from frame to frame, and why (hover, classes, transform)
        const jit = /not stable/.test(why) ? await page.evaluate(() => new Promise(res => {
          const els = [...document.querySelectorAll('.card, .hand-card')]; const fr = []; let renders = 0;
          const R = window.Arena && Arena._renders ? Arena._renders() : -1;
          const snap = () => els.map(e => { const r = e.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)].join(','); });
          let n = 0; const tick = () => { fr.push(snap()); if (++n < 8) requestAnimationFrame(tick); else done(); }; requestAnimationFrame(tick);
          function done() { const moved = []; els.forEach((e, i) => { const seq = fr.map(f => f[i]); if (new Set(seq).size > 1 && moved.length < 3) { const cs = getComputedStyle(e); moved.push({ cls: e.className.slice(0, 90), uid: e.dataset.uid, hover: e.matches(':hover'), seq: seq.slice(0, 5), tf: cs.transform.slice(0, 60), tr: cs.transitionDuration, parent: (e.parentElement && e.parentElement.className || '').slice(0, 50), ptf: e.parentElement ? getComputedStyle(e.parentElement).transform.slice(0, 40) : '' }); } });
            res(JSON.stringify({ moved: moved.length, rendersDuring: window.Arena && Arena._renders ? Arena._renders() - R : -1, sample: moved })); }
        })).catch(() => 'jit?') : '';
        // follow the element Playwright waited for: its box over ~1.5s, whether it stays the same node, and what the pointer rests on
        const selm = /waiting for locator\('(.+?)'\)/.exec(String(e.message || ''));
        const follow = /not stable/.test(why) && selm ? await page.evaluate(sel => new Promise(res => {
          const first = document.querySelector(sel); const boxes = new Map(); let swaps = 0, gone = 0, n = 0; let prev = first;
          const tick = () => { const el = document.querySelector(sel); if (!el) gone++; else { if (el !== prev) swaps++; prev = el; const r = el.getBoundingClientRect(); const k = [r.x, r.y, r.width, r.height].map(v => Math.round(v * 10) / 10).join(','); boxes.set(k, (boxes.get(k) || 0) + 1); }
            if (++n < 90) requestAnimationFrame(tick); else { const el = document.querySelector(sel); const cs = el ? getComputedStyle(el) : null;
              res(JSON.stringify({ frames: n, swaps, gone, boxes: [...boxes.entries()].slice(0, 6), hovered: [...document.querySelectorAll(':hover')].slice(-3).map(x => (x.id || x.className || x.tagName).toString().slice(0, 40)), hand: document.querySelectorAll('#arena-hand .hand-card').length, vw: [innerWidth, innerHeight, document.documentElement.clientWidth, document.documentElement.scrollWidth], tf: cs ? cs.transform.slice(0, 70) : null, vis: cs ? [cs.visibility, cs.opacity, cs.pointerEvents, cs.display].join('/') : null, anims: el ? el.getAnimations().length : -1 })); } };
          requestAnimationFrame(tick);
        }), selm[1]).catch(x => 'follow? ' + String(x).slice(0, 80)) : '';
        results.push({ ok: false, suite, label, err: why + ' || ui ' + ui + (jit ? ' || jitter ' + jit : '') + (follow ? ' || follow ' + follow : '') });
        if (outDir) await page.screenshot({ path: `${outDir}/FAIL-${suite}-${label.replace(/\W+/g, '_')}.png` }).catch(() => {});
        await page.keyboard.press('Escape').catch(() => {});
        if (before) await page.evaluate(keep => { try { const k = new Set(keep); const s = Arena._state(); Object.values(s.players).forEach(p => Object.values(p.zones).forEach(z => { for (let i = z.length - 1; i >= 0; i--) if (!k.has(z[i].uid)) z.splice(i, 1); })); s.stack.length = 0; if (s.attackers && s.attackers.clear) s.attackers.clear(); Arena.openTool('dice'); Arena.closeTool(); } catch (x) {} }, before).catch(() => {});
        await page.keyboard.press('Escape').catch(() => {});
      }
    },
  };
}

const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

// End the turn the way a player would: the small End turn button, or the main
// button when it already reads End turn / Pass turn (the small one hides then).
async function clickEndTurn(page) {
  if (await page.isVisible('#btn-end-turn')) return page.click('#btn-end-turn');
  return page.click('#btn-pass-phase');
}

module.exports = { setup, startGame, pickDeck, menuClick, putOnBattlefield, zones, runner, assert, clickEndTurn };
