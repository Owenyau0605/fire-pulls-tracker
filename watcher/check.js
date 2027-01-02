// Fire Pulls sales check, run by GitHub Actions (.github/workflows/sales.yml) every minute via watcher/cycle.sh.
// No PC needed. One run:
//   1. signs in to The Giant Box (ONE-POS) and reads every sale since allTimeFrom
//   2. adds sales the tracker does not have yet to index.html (matched by their ONE-POS key, "pos")
//   3. writes the phone alert for today's new sales to watcher/.out/alert.json
// The workflow then commits index.html + watcher/state.json, and only after the push works runs
//   node watcher/check.js --notify      which sends watcher/.out/alert.json through ntfy.
// That way a failed push (someone edited the site at the same moment) is retried without double alerts.
//
// Secrets (GitHub repo > Settings > Secrets and variables > Actions), never stored in this public repo:
//   ONEPOS_EMAIL, ONEPOS_PASSWORD, NTFY_TOPIC
// Settings: watcher/settings.json. Run with TZ=Asia/Hong_Kong (the shop's clock).
//
//   node watcher/check.js            check once (what the workflow does)
//   node watcher/check.js --list     list today's sales, change nothing
//   node watcher/check.js --notify   send the alert prepared by the last check
//   node watcher/check.js --test     send a test alert to the phone

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SITE = path.join(ROOT, 'index.html');
const SETTINGS = JSON.parse(fs.readFileSync(path.join(__dirname, 'settings.json'), 'utf8'));
const STATE_FILE = path.join(__dirname, 'state.json');
const OUT = path.join(__dirname, '.out');
const BASE = 'https://www.one-pos.com/thegiantbox/';
const env = k => (process.env[k] || '').trim();

const pad = n => String(n).padStart(2, '0');
const isoDay = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const money = n => 'HK$' + Math.round(n).toLocaleString('en-US');
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const sum = l => l.reduce((a, s) => a + s.total, 0);
const items = l => l.reduce((a, s) => a + s.qty, 0);

// ---------- ONE-POS ----------
let cookie = '';
async function req(page, form) {
  const res = await fetch(BASE + page, {
    method: form ? 'POST' : 'GET',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      ...(cookie ? { cookie } : {}),
    },
    body: form ? new URLSearchParams(form).toString() : undefined,
    redirect: 'manual',
    signal: AbortSignal.timeout(25000),
  });
  for (const c of res.headers.getSetCookie ? res.headers.getSetCookie() : []) {
    const kv = c.split(';')[0], name = kv.split('=')[0];
    cookie = cookie.split('; ').filter(x => x && !x.startsWith(name + '=')).concat(kv).join('; ');
  }
  return { status: res.status, text: await res.text() };
}
const isLoginPage = html => /name=["']?vendor_password/i.test(html);

async function login() {
  if (!env('ONEPOS_EMAIL') || !env('ONEPOS_PASSWORD')) throw new Error('ONEPOS_EMAIL / ONEPOS_PASSWORD secrets are not set');
  cookie = '';
  await req('box_login.asp');
  await req('box_login.asp', {
    vendor_email: env('ONEPOS_EMAIL'), vendor_password: env('ONEPOS_PASSWORD'),
    action: 'login', Submit: 'Confirm',
  });
}

// Rows: when (M/D/YYYY h:mm:ss AM), item, id, qty, price, total. Cash-outs ("Refund 退款", minus total) are skipped:
// they are money taken out of the shop, not sales, and the HK$5 cash-out fee is ignored on purpose.
// Their total goes in cashedOut, which only splits the tracker's cash into bank and ONE-POS.
let cashedOut = 0;
function parseSales(html) {
  cashedOut = 0;
  const clean = s => s.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
  const rows = [];
  for (const tr of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const c = [...tr[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map(m => clean(m[1]));
    if (c.length >= 7 && /^\d{1,2}\/\d{1,2}\/\d{4} /.test(c[0])) {
      const num = s => Number(s.replace(/[^0-9.\-]/g, '')) || 0;
      const r = { when: c[0], item: c[2], id: c[3], qty: num(c[4]), price: num(c[5]), total: num(c[6]) };
      if (r.total <= 0 || /refund|退款/i.test(r.item)) { cashedOut -= r.total; continue; }
      rows.push(r);
    }
  }
  const count = {};
  for (const r of rows) {
    const base = [r.when, r.id, r.qty, r.total].join('|');
    count[base] = (count[base] || 0) + 1;
    r.key = base + '|' + count[base];
  }
  return rows;
}

async function allSales(retry = true) {
  const d = new Date(), [fy, fm, fd] = (SETTINGS.allTimeFrom || '2026-12-01').split('-');
  const form = {
    sales_siteID: SETTINGS.siteID || 'AA',
    sales_YYYY1: fy, sales_MM1: fm, sales_DD1: fd,
    sales_YYYY2: String(d.getFullYear()), sales_MM2: pad(d.getMonth() + 1), sales_DD2: pad(d.getDate()),
    action: 'search', submit: 'search',
  };
  if (!cookie) await login();
  const r = await req('box_salesHistory.asp', form);
  if (r.status >= 300 || isLoginPage(r.text)) {
    if (!retry) throw new Error('Could not sign in to ONE-POS (check the ONEPOS_EMAIL and ONEPOS_PASSWORD secrets)');
    await login();
    return allSales(false);
  }
  return parseSales(r.text);
}

// "12/10/2026 12:41:03 PM" in shop time (the workflow sets TZ=Asia/Hong_Kong).
function saleTime(when) {
  const m = when.match(/^(\d+)\/(\d+)\/(\d+) (\d+):(\d+):(\d+) (AM|PM)/i);
  if (!m) return null;
  let h = +m[4] % 12;
  if (m[7].toUpperCase() === 'PM') h += 12;
  return new Date(+m[3], +m[1] - 1, +m[2], h, +m[5], +m[6]);
}
const isToday = s => { const t = saleTime(s.when); return t && isoDay(t) === isoDay(new Date()); };

// ---------- tracker page ----------
const STATE_RE = /(<script type="application\/json" id="state">)([\s\S]*?)(<\/script>)/;

// Item name -> tracker product id. settings.json "map" first (exact name), then the first word of the name.
// A set on the shelf as both boxes and loose packs uses two ids: "m6a" (box) + "m6ap" (pack), or "m2a" (pack) + "m2ab" (box):
// "box"/"pack" in the name decides, otherwise the price per item picks the closer one.
function productFor(item, products, map, each) {
  const want = item.trim().toLowerCase();
  const words = want.split(/[\s\-_\/()]+/).filter(Boolean);
  // Single cards: "AR Raw", "Raw AR" or just "AR".
  if (words.includes('raw')) {
    const card = products.find(p => p.unit === 'card' && words.includes(p.id.toLowerCase()));
    return card ? card.id : null;
  }
  let first = want.split(/\s+/)[0];
  for (const [name, pid] of Object.entries(map || {})) if (name.trim().toLowerCase() === want) first = pid.toLowerCase();
  const opts = products.filter(p => [first, first + 'p', first + 'b'].includes(p.id.toLowerCase()));
  if (opts.length < 2) return opts[0] ? opts[0].id : null;
  const box = opts.find(p => p.unit === 'box'), pack = opts.find(p => p.unit !== 'box');
  if (box && pack) {
    if (/\bbox(es)?\b|盒/.test(want)) return box.id;
    if (/\bpacks?\b|包/.test(want)) return pack.id;
    if (each > 0) return Math.abs(each - box.price) < Math.abs(each - pack.price) ? box.id : pack.id;
  }
  return (opts.find(p => p.id.toLowerCase() === first) || opts[0]).id;
}

function loadState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return {}; }
}
function saveState(s) { fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 1) + '\n'); }

function writeOut(alerts, message) {
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'alert.json'), JSON.stringify(alerts));
  fs.writeFileSync(path.join(OUT, 'message.txt'), message || 'Sales check');
}

function buildAlert(fresh, all) {
  const today = all.filter(isToday), by = new Map();
  for (const s of fresh) { const g = by.get(s.item) || { qty: 0, total: 0 }; g.qty += s.qty; g.total += s.total; by.set(s.item, g); }
  return {
    title: `${plural(fresh.length, 'new sale')}: ${money(sum(fresh))}`,
    body: [...[...by].map(([i, g]) => `${i} x${g.qty}: ${money(g.total)}`), '',
      `Today so far: ${money(sum(today))} (${plural(items(today), 'item')})`,
      `All time: ${money(sum(all))} (${plural(items(all), 'item')})`].join('\n'),
    tags: 'moneybag',
  };
}

async function check() {
  if (!env('ONEPOS_EMAIL') || !env('ONEPOS_PASSWORD')) {
    console.log('ONEPOS_EMAIL / ONEPOS_PASSWORD secrets are not set yet, skipping.');
    return writeOut([], 'Sales check');
  }
  const st = loadState(), today = isoDay(new Date()), alerts = [];
  let all;
  for (let i = 0; ; i++) {
    try { all = await allSales(); break; } catch (e) {
      console.log(`Check failed (try ${i + 1}): ${e.message}`);
      cookie = '';
      if (i < 2) { await sleep(20000); continue; }
      // Tell the phone once a day, then keep quiet; the next run tries again.
      if (st.warnedDay !== today) {
        st.warnedDay = today; saveState(st);
        alerts.push({ title: 'Sales alerts need attention', body: 'Checking the shop\'s sales page keeps failing: ' + e.message, tags: 'warning' });
      }
      writeOut(alerts, 'Sales check failed');
      return;
    }
  }

  const html = fs.readFileSync(SITE, 'utf8'), m = html.match(STATE_RE);
  if (!m) throw new Error('Tracker data not found in index.html');
  const data = JSON.parse(m[2]);
  const have = new Set(data.tx.filter(t => t.pos).map(t => t.pos));
  const from = new Date(SETTINGS.from);
  if (st.day !== today) { st.day = today; st.alerted = []; }
  st.alerted = st.alerted || []; st.unknown = st.unknown || [];

  // Phone alert: today's sales not alerted yet.
  const fresh = all.filter(isToday).filter(s => !st.alerted.includes(s.key));
  if (fresh.length) { alerts.push(buildAlert(fresh, all)); st.alerted.push(...fresh.map(s => s.key)); }

  // Website: every sale since "from" that the tracker does not have.
  const added = [], unknown = [];
  all.filter(s => { const t = saleTime(s.when); return t && t >= from && !have.has(s.key); }).forEach((s, i) => {
    const pid = productFor(s.item, data.products, SETTINGS.map, s.qty ? s.total / s.qty : 0);
    if (!pid) { unknown.push(s); return; }
    data.tx.push({ id: 'p' + Date.now().toString(36) + i, date: isoDay(saleTime(s.when)), type: 'sale', pid,
      packs: s.qty, amount: s.total, note: 'Giant Box POS', pos: s.key });
    added.push(s);
  });
  // Only ever goes up, so a half-loaded page can't wipe it.
  const newCashOut = all.length > 0 && cashedOut > (data.cashedOut || 0);
  if (newCashOut) data.cashedOut = cashedOut;
  if (added.length || newCashOut) {
    // savedAt must stay right after "v":1 : open pages look for it to know a newer version is out.
    const { v, savedAt, ...rest } = data;
    const json = JSON.stringify({ v, savedAt: Date.now(), ...rest }).replace(/</g, '\\u003c');
    fs.writeFileSync(SITE, html.replace(STATE_RE, (_, a, __, c) => a + json + c));
  }
  const newUnknown = unknown.filter(s => !st.unknown.includes(s.key));
  if (newUnknown.length) {
    st.unknown.push(...newUnknown.map(s => s.key));
    const names = [...new Set(newUnknown.map(s => s.item))].join(', ');
    alerts.push({ title: 'Not added to tracker', body: `Unknown item: ${names}\nTell Claude what it is so it can be added.`, tags: 'warning' });
  }
  saveState(st);

  const what = added.map(s => `${s.item} x${s.qty} ${s.total}`).join(', ');
  console.log(`${all.length} sales in ONE-POS, ${fresh.length} new today, ${added.length} added to the website${unknown.length ? `, ${unknown.length} unknown` : ''}.`);
  writeOut(alerts, added.length ? 'Sale: ' + what : newCashOut ? 'Cash-out' : 'Sales check');
}

async function ntfy(a) {
  if (!env('NTFY_TOPIC')) throw new Error('NTFY_TOPIC secret is not set');
  const res = await fetch('https://ntfy.sh/' + encodeURIComponent(env('NTFY_TOPIC')), {
    method: 'POST', headers: { Title: a.title, Tags: a.tags || 'moneybag' }, body: a.body,
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error('ntfy answered ' + res.status);
}

async function main() {
  const arg = process.argv[2];
  if (arg === '--notify') {
    // Alerts that could not be sent stay in unsent.json and are tried again at the next check (a minute later).
    const read = f => { try { return JSON.parse(fs.readFileSync(path.join(OUT, f), 'utf8')); } catch { return []; } };
    const queue = [...read('unsent.json'), ...read('alert.json')], unsent = [];
    fs.mkdirSync(OUT, { recursive: true });
    for (const a of queue) {
      try { await ntfy(a); console.log('Sent: ' + a.title); }
      catch (e) { unsent.push(a); console.log(`Alert not sent, will try again: ${a.title} (${e.message})`); }
    }
    fs.writeFileSync(path.join(OUT, 'alert.json'), '[]');
    fs.writeFileSync(path.join(OUT, 'unsent.json'), JSON.stringify(unsent));
    if (!queue.length) console.log('Nothing to send.');
    return;
  }
  if (arg === '--test') { await ntfy({ title: 'Fire Pulls sales alerts', body: 'Test message: cloud alerts are working.', tags: 'white_check_mark' }); console.log('Test sent.'); return; }
  if (arg === '--list') {
    const all = await allSales(), t = all.filter(isToday);
    console.log(`Signed in OK. ${t.length} sale(s) today, ${all.length} in all:`);
    for (const s of t) console.log(`  ${s.when}  ${s.item}  x${s.qty}  ${money(s.total)}`);
    return;
  }
  await check();
}

main().catch(e => { console.error(e.message); process.exit(1); });
