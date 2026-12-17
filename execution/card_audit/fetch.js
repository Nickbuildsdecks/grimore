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
  const uri = item.download_uri || item.download_url || item.uri && item.uri.endsWith('.json') && item.uri
    || item.jsonl_download_uri
    || Object.values(item).find(v => typeof v === 'string' && /^https:\/\/[^ ]+\.jsonl?(\.gz)?$/.test(v));
  console.log('entry fields:', Object.keys(item).join(', '));
  if (!uri) { console.log(JSON.stringify(item).slice(0, 600)); throw new Error('no download address in the oracle_cards entry'); }
  console.log('downloading', uri, item.size || item.compressed_size || '?', 'bytes');
  let buf = await get(uri, false);
  if (buf[0] === 0x1f && buf[1] === 0x8b) buf = require('zlib').gunzipSync(buf);
  let text = buf.toString('utf8');
  // Scryfall now ships JSON Lines (one card per line); the audit reads a JSON array.
  if (/\.jsonl(\.gz)?$/.test(uri) || !/^\s*\[/.test(text)) {
    const cards = text.split('\n').map(l => l.trim()).filter(Boolean).map(l => JSON.parse(l));
    text = JSON.stringify(cards); buf = Buffer.from(text);
    console.log('converted', cards.length, 'lines to a JSON array');
  }
  fs.writeFileSync(out, buf);
  console.log('saved', out, buf.length, 'bytes');
})().catch(e => { console.error(e.message); process.exit(1); });
