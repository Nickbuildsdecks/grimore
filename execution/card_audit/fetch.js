// Downloads Scryfall's oracle-cards bulk file to the path given (CI only).
// Logs what Scryfall answered when something goes wrong, so a failure is readable.
const fs = require('fs');
const out = process.argv[2] || '/tmp/oracle.json';
const H = { 'User-Agent': 'grimore-ci/1.0', Accept: 'application/json;q=0.9,*/*;q=0.8' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function get(url, asJson) {
  for (let i = 1; i <= 4; i++) {
    try {
      const r = await fetch(url, { headers: H });
      if (r.ok) return asJson ? r.json() : Buffer.from(await r.arrayBuffer());
      console.log(`try ${i}: ${url} answered ${r.status}: ${(await r.text()).slice(0, 300)}`);
    } catch (e) { console.log(`try ${i}: ${url} failed: ${e.message}`); }
    await sleep(2000 * i);
  }
  throw new Error('gave up on ' + url);
}
(async () => {
  const list = await get('https://api.scryfall.com/bulk-data', true);
  const item = (list.data || []).find(d => d.type === 'oracle_cards');
  if (!item) { console.log(JSON.stringify(list).slice(0, 500)); throw new Error('no oracle_cards entry'); }
  console.log('downloading', item.download_uri, item.size, 'bytes');
  const buf = await get(item.download_uri, false);
  fs.writeFileSync(out, buf);
  console.log('saved', out, buf.length, 'bytes');
})().catch(e => { console.error(e.message); process.exit(1); });
