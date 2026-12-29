'use strict';
{
const $ = i => document.getElementById(i), MB = 1048576, MAX = 200 * MB, PIECE = 48 * 1024, SLOTS = 4;
const enc = new TextEncoder, dec = new TextDecoder;
const hex = a => [...new Uint8Array(a)].map(b => b.toString(16).padStart(2, '0')).join('');
const rnd = n => crypto.getRandomValues(new Uint8Array(n));
const b64 = a => { let s = ''; for (const b of new Uint8Array(a)) s += String.fromCharCode(b); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const sha = async d => hex(await crypto.subtle.digest('SHA-256', d));
const mem = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch {} } };
const guess = () => { const u = navigator.userAgent, b = /Edg/.test(u) ? 'Edge' : /OPR/.test(u) ? 'Opera' : /Firefox|FxiOS/.test(u) ? 'Firefox' : /Chrome|CriOS/.test(u) ? 'Chrome' : /Safari/.test(u) ? 'Safari' : 'Browser', o = /iPhone/.test(u) ? 'iPhone' : /iPad/.test(u) ? 'iPad' : /Android/.test(u) ? 'Android' : /Mac/.test(u) ? 'Mac' : /Windows/.test(u) ? 'Windows' : /Linux/.test(u) ? 'Linux' : ''; return o ? b + ' on ' + o : b; };

/* ---------- the room: its code lives after the # and never reaches a server ---------- */
const newCode = () => b64(rnd(16)).replace(/[+/=]/g, c => ({ '+': '-', '/': '_', '=': '' })[c]);
let code = location.hash.slice(1);
if (!/^[\w-]{22}$/.test(code)) { code = mem.get('dl-room') || newCode(); history.replaceState(null, '', '#' + code); }
mem.set('dl-room', code);
addEventListener('hashchange', () => location.reload());
const dev = mem.get('dl-dev') || hex(rnd(12)); mem.set('dl-dev', dev);
let name = mem.get('dl-name') || guess(), room, roomKey;

/* ---------- history, kept in this browser only ---------- */
let idb = null;
const openDb = () => new Promise(ok => { try { const r = indexedDB.open('direct-line', 1); r.onupgradeneeded = () => r.result.createObjectStore('items', { keyPath: 'id' }).createIndex('room', 'room'); r.onsuccess = () => ok(r.result); r.onerror = () => ok(null); } catch { ok(null); } });
const act = (mode, f) => new Promise((ok, no) => { if (!idb) return ok(); const t = idb.transaction('items', mode), q = f(t.objectStore('items')); t.oncomplete = () => ok(q?.result); t.onerror = t.onabort = () => no(t.error); });
const store = it => act('readwrite', s => s.put({ id: it.m.id, room, m: it.m, blob: it.blob || null, gone: false, got: !!it.got })).catch(() => note('This browser is out of storage, so this item will be lost when you close the page.'));
const items = new Map, gone = new Set;           // items: id -> {m, blob, got, pct}

/* ---------- small helpers ---------- */
const el = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };
const btn = (x, f) => { const b = el('button', '', x); b.type = 'button'; b.onclick = f; return b; };
const size = n => n < 1024 ? n + ' B' : n < MB ? (n / 1024).toFixed(0) + ' KB' : (n / MB).toFixed(1) + ' MB';
const when = t => { const d = new Date(t), s = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); return d.toDateString() === new Date().toDateString() ? s : d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ', ' + s; };
const note = t => { $('notet').textContent = t; $('note').hidden = !t; };
$('notex').onclick = () => note('');

/* ---------- password locks ---------- */
const keys = new Map, mine = new Map;            // salt -> key, password -> {salt, key}
async function derive(pw, salt) {
  const k = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: unb64(salt), iterations: 600000 }, k, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function lockFor(pw) {
  let p = mine.get(pw);
  if (!p) { const salt = b64(rnd(16)); p = { salt, key: derive(pw, salt) }; mine.set(pw, p); }
  const key = await p.key; keys.set(p.salt, key); return { salt: p.salt, key };
}
const seal = async (key, d) => { const iv = rnd(12); return { iv: b64(iv), d: await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, d) }; };
const unseal = (key, iv, d) => crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, key, d);

/* ---------- connections: up to four browsers, each claims a numbered place ---------- */
const links = new Map;                           // place -> Link
let peer = null, place = 0, online = false, full = false;
class Link {
  constructor(conn, n) {
    this.c = conn; this.n = n; this.ctl = []; this.files = []; this.has = new Set; this.in = new Map; this.rx = Promise.resolve(); this.name = '';
    conn.on('open', () => { if (links.get(n) !== this) return; this.up = true; this.say({ t: 'hi', name, dev }); const ids = [...items.values()].filter(i => !i.pct).map(i => i.m.id);
      for (let i = 0; i < ids.length; i += 800) this.say({ t: 'have', ids: ids.slice(i, i + 800) });
      const g = [...gone]; for (let i = 0; i < g.length; i += 800) this.say({ t: 'gone', ids: g.slice(i, i + 800) });
      this.say({ t: 'synced' }); });
    conn.on('data', d => { this.rx = this.rx.then(() => this.take(d)).catch(() => this.drop()); });
    conn.on('close', () => this.drop()); conn.on('error', () => this.drop());
    setTimeout(() => { if (!this.up) this.drop(); }, 15000);
  }
  say(o) { this.ctl.push(o); this.pump(); }
  sendItem(it) { if (this.has.has(it.m.id)) return; this.has.add(it.m.id); if (it.blob) this.files.push({ it, at: -1 }); else this.say({ t: 'item', m: it.m }); this.pump(); }
  async write(kind, bytes) {
    const p = new Uint8Array(bytes.length + 1), iv = rnd(12); p[0] = kind; p.set(bytes, 1);
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, roomKey, p)), f = new Uint8Array(12 + ct.length); f.set(iv); f.set(ct, 12);
    const dc = this.c.dataChannel; if (!dc || dc.readyState !== 'open') throw Error('closed'); dc.send(f);
    while (dc.bufferedAmount > 4 * MB) { if (dc.readyState !== 'open') throw Error('closed'); await new Promise(r => setTimeout(r, 15)); }
  }
  // One sender loop. Messages always go ahead of the next piece of a big file.
  async pump() {
    if (this.busy || !this.up) return; this.busy = true;
    try {
      while (this.ctl.length || this.files.length) {
        if (this.ctl.length) { await this.write(0, enc.encode(JSON.stringify(this.ctl.shift()))); continue; }
        const f = this.files[0], id = f.it.m.id;
        if (gone.has(id)) { this.files.shift(); continue; }
        if (f.at < 0) { f.at = 0; await this.write(0, enc.encode(JSON.stringify({ t: 'item', m: f.it.m }))); continue; }
        if (!f.buf || f.at >= f.base + f.buf.length) { f.base = f.at; f.buf = new Uint8Array(await f.it.blob.slice(f.at, f.at + 4 * MB).arrayBuffer()); }
        const part = f.buf.subarray(f.at - f.base, f.at - f.base + PIECE), out = new Uint8Array(24 + part.length); out.set(enc.encode(id)); out.set(part, 24);
        await this.write(1, out); f.at += part.length;
        if (f.it.m.dev === dev) progress(f.it, 'Sending ' + Math.floor(100 * f.at / f.it.blob.size) + '%');
        if (f.at >= f.it.blob.size) this.files.shift();
      }
      this.busy = false;
    } catch { this.busy = false; this.drop(); }
  }
  async take(raw) {
    const d = new Uint8Array(raw), p = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: d.subarray(0, 12) }, roomKey, d.subarray(12)));
    if (p[0] === 1) {
      const id = dec.decode(p.subarray(1, 25)), r = this.in.get(id); if (!r) return;
      r.parts.push(p.slice(25)); r.n += p.length - 25; r.loose += p.length - 25;
      if (r.n > r.it.m.n) throw Error('too long');
      if (r.loose > 8 * MB) { r.parts = [new Blob(r.parts)]; r.loose = 0; }
      const pct = Math.floor(100 * r.n / r.it.m.n); if (pct !== r.it.pct) { r.it.pct = pct || 1; progress(r.it, 'Receiving ' + pct + '%', pct); }
      if (r.n === r.it.m.n) { this.in.delete(id); if (gone.has(id)) return; r.it.blob = new Blob(r.parts); await this.landed(r.it); }
      return;
    }
    const o = JSON.parse(dec.decode(p.subarray(1)));
    if (o.t === 'hi') { this.name = String(o.name || '').slice(0, 40); this.ready = true; who(); }
    else if (o.t === 'typing') { this.typing = !!o.on; clearTimeout(this.tt); if (o.on) this.tt = setTimeout(() => { this.typing = false; who(); }, 4000); who(); }
    else if (o.t === 'have') for (const id of o.ids) { this.has.add(id); arrived(id); }
    else if (o.t === 'gone') for (const id of o.ids) await forget(String(id));
    else if (o.t === 'synced') { for (const it of sorted()) if (!it.pct) this.sendItem(it); }
    else if (o.t === 'got') arrived(o.id);
    else if (o.t === 'item') {
      const m = o.m; if (!m || !/^[0-9a-f]{24}$/.test(m.id) || gone.has(m.id)) return; this.has.add(m.id);
      if (items.has(m.id)) { if (!items.get(m.id).pct) this.say({ t: 'got', id: m.id }); return; }
      m.at = Math.min(+m.at || 0, Date.now() + 6e5); const it = { m };
      if (m.n) { if (!(m.n > 0 && m.n <= MAX + 64)) return; it.pct = 1; items.set(m.id, it); this.in.set(m.id, { it, parts: [], n: 0, loose: 0 }); paint(); }
      else { items.set(m.id, it); await this.landed(it); }
    }
  }
  async landed(it) { it.pct = 0; await store(it); this.say({ t: 'got', id: it.m.id }); draw(it); paint(); for (const l of links.values()) if (l !== this && l.ready) l.sendItem(it); }
  drop() {
    if (this.dead) return; this.dead = true; this.up = this.ready = false; try { this.c.close(); } catch {}
    if (links.get(this.n) === this) links.delete(this.n);
    for (const [id, r] of this.in) if (items.get(id) === r.it) { items.delete(id); }     // it is sent again on reconnect
    for (const f of this.files) if (f.it.m.dev === dev && !f.it.got) progress(f.it, waiting);
    paint(); who();
  }
}
const waiting = 'Waiting for the other side';
const addr = n => 'dl-' + room + '-' + n;
function adopt(conn, n) { const old = links.get(n), l = new Link(conn, n); links.set(n, l); old?.drop(); }
function dial() {
  if (!peer || peer.destroyed || !online) return;
  for (let n = 0; n < place; n++) if (!links.has(n)) adopt(peer.connect(addr(n), { reliable: true, serialization: 'raw' }), n);
}
// The later place calls the earlier ones; an absent place just errors and is tried again.
setInterval(dial, 5000);
let backoff = 1000;
function claim(n) {
  place = n; full = false; const p = peer = new Peer(addr(n), { debug: 0 });
  p.on('open', () => { online = true; backoff = 1000; dial(); who(); });
  p.on('connection', c => { const m = /-(\d)$/.exec(c.peer); if (m && c.peer === addr(+m[1]) && +m[1] < SLOTS && +m[1] > place) adopt(c, +m[1]); else c.on('open', () => c.close()); });
  p.on('disconnected', () => { if (p !== peer || p.destroyed) return; online = false; who(); setTimeout(() => { if (p === peer && !p.destroyed && p.disconnected) p.reconnect(); }, backoff); backoff = Math.min(30000, backoff * 2); });
  p.on('error', e => {
    if (p !== peer) return;
    if (e.type === 'unavailable-id') { p.destroy(); online = false; if (n + 1 < SLOTS) claim(n + 1); else { full = true; who(); setTimeout(() => claim(0), 10000); } }
    else if (e.type === 'peer-unavailable') { const m = /-(\d)$/.exec(String(e.message).trim()) || /-(\d)\b/.exec(e.message.slice(e.message.indexOf(room))); if (m) links.get(+m[1])?.drop(); }
    else if (p.destroyed) { online = false; who(); setTimeout(() => { if (p === peer) claim(0); }, backoff); backoff = Math.min(30000, backoff * 2); }
  });
}
addEventListener('pagehide', () => peer?.destroy());
addEventListener('pageshow', e => { if (e.persisted) claim(0); });
const tell = o => { for (const l of links.values()) if (l.ready) l.say(o); };
function who() {
  const on = [...links.values()].filter(l => l.ready), n = l => l.name || 'another browser', t = on.find(l => l.typing);
  $('status').textContent = t ? n(t) + ' is typing…' : on.length > 2 ? `Live with ${on.length} others` : on.length ? 'Live with ' + on.map(n).join(' and ') : full ? 'Four browsers are already on this link' : online ? waiting : 'Connecting…';
}

/* ---------- sending ---------- */
let lastAt = 0;
const sorted = () => [...items.values()].sort((a, b) => a.m.at - b.m.at || (a.m.id < b.m.id ? -1 : 1));
async function ship(item, pw) {
  const m = { id: hex(rnd(12)), at: lastAt = Math.max(Date.now(), lastAt + 1), dev, name }, it = { m };
  let inner = { text: item.text }, bytes = null;
  if (item.file) { const f = item.file; bytes = await f.arrayBuffer(); inner = { file: { name: f.name, type: f.type || '', size: f.size, sha: await sha(bytes) } }; }
  if (pw) {
    const l = await lockFor(pw);
    if (bytes) { const s = await seal(l.key, bytes); bytes = s.d; inner.iv = s.iv; }
    const b = await seal(l.key, enc.encode(JSON.stringify(inner))); m.locked = { salt: l.salt, iv: b.iv, box: b64(b.d) };
  } else Object.assign(m, inner);
  if (bytes) { it.blob = new Blob([bytes]); m.n = it.blob.size; }
  items.set(m.id, it); paint(); bottom(); await store(it);
  for (const l of links.values()) if (l.ready) l.sendItem(it);
}
function queue(item) {
  const locked = $('lock').getAttribute('aria-pressed') === 'true', pw = locked ? $('pw').value : '';
  if (locked && !pw) { note('Type a password first, or turn the lock off.'); $('pw').focus(); return false; }
  if (item.text && item.text.length > 8000) item = { file: new File([item.text], 'long-text.txt', { type: 'text/plain' }) };
  if (item.file) { const f = item.file; if (!f.size) { note(`${f.name} is empty.`); return false; } if (f.size > MAX) { note(`${f.name} is ${size(f.size)}. The limit is 200 MB per file.`); return false; } }
  ship(item, pw).catch(e => note('That could not be sent. ' + (e?.message || ''))); return true;
}
function sendText() { const t = $('draft').value; if (!t.trim()) return; if (queue({ text: t })) { $('draft').value = ''; grow(); tell({ t: 'typing', on: false }); note(''); } $('draft').focus(); }
const sendFiles = fs => { for (const file of fs) if (!queue({ file })) break; };
function arrived(id) { const it = items.get(id); if (it && it.m.dev === dev && !it.got) { it.got = true; store(it); progress(it, 'Delivered'); } }

/* ---------- showing ---------- */
const rows = new Map, log = $('log'); let stick = true, shown = 100;
log.onscroll = () => stick = log.scrollHeight - log.scrollTop - log.clientHeight < 90;
const bottom = () => { stick = true; log.scrollTop = log.scrollHeight; }, keep = () => { if (stick) log.scrollTop = log.scrollHeight; };
function progress(it, t, pct) { const r = rows.get(it.m.id); if (!r) return; if (r.state) r.state.textContent = t; if (r.fill && pct != null) r.fill.style.width = pct + '%'; }
function textNode(s) { const d = el('div', 'txt'); let i = 0; for (const m of s.matchAll(/https?:\/\/[^\s<>"']+/g)) { d.append(s.slice(i, m.index)); const a = el('a', '', m[0]); a.href = m[0]; a.target = '_blank'; a.rel = 'noopener noreferrer'; d.append(a); i = m.index + m[0].length; } d.append(s.slice(i)); return d; }
async function copy(t, b) { try { await navigator.clipboard.writeText(t); const w = b.textContent; b.textContent = 'Copied'; setTimeout(() => b.textContent = w, 1500); } catch { note('Copying was blocked. Select the text and copy it instead.'); } }
function showText(t, box, acts) { const b = el('div', 'bub'); b.append(textNode(t)); box.append(b); const k = btn('Copy', () => copy(t, k)); acts.append(k); }
function showFile(f, it, key, iv, box, acts, row) {
  const b = el('div', 'bub media'), cap = el('div', 'cap'), st = el('span', '', size(+f.size || 0)), kind = String(f.type).split('/')[0]; let got;
  cap.append(el('b', '', f.name), st); b.append(cap); box.append(b);
  const load = () => got ||= (async () => {
    const raw = await it.blob.arrayBuffer(), data = key ? await unseal(key, iv, raw) : raw, ok = await sha(data) === f.sha;
    st.textContent = ok ? size(f.size) + ', exact copy of the original' : 'Does not match the original. Ask for it again.'; st.className = ok ? '' : 'bad';
    const type = /^(image|audio|video)\/[\w.+-]+$/.test(f.type) ? f.type : 'application/octet-stream', url = URL.createObjectURL(new Blob([data], { type })); row.urls.push(url); return url;
  })().catch(e => { got = null; st.className = 'bad'; st.textContent = 'Could not open this file.'; throw e; });
  const show = async () => { try { const url = await load(); if (kind === 'file') return;
    const m = el(kind === 'image' ? 'img' : kind); m.onerror = () => { m.remove(); st.textContent = size(f.size) + ', exact copy. This browser can’t preview it, but you can save it.'; };
    if (kind === 'image') { m.alt = f.name; m.onload = keep; m.onclick = () => { $('viewi').src = url; $('viewi').alt = f.name; $('view').showModal(); }; } else { m.controls = true; m.playsInline = true; m.onloadedmetadata = keep; }
    m.src = url; b.prepend(m); keep(); } catch {} };
  if (/^(image|audio|video)$/.test(kind)) { if (f.size < 40 * MB) show(); else { const p = btn(kind === 'image' ? 'Show' : 'Play', () => { p.remove(); show(); }); acts.append(p); } }
  else if (f.size < 40 * MB) load().catch(() => {});
  acts.append(btn('Save', async () => { try { const a = el('a'); a.href = await load(); a.download = f.name; document.body.append(a); a.click(); a.remove(); } catch {} }));
}
function clearRow(row) { row.urls?.forEach(u => URL.revokeObjectURL(u)); row.urls = []; }
function draw(it) {
  const m = it.m, row = rows.get(m.id); if (!row) return; clearRow(row);
  const me = m.dev === dev, box = el('div'), mt = el('div', 'meta'), L = m.locked, key = L && keys.get(L.salt);
  box.style.maxWidth = '100%'; row.className = 'row' + (me ? ' me' : ''); row.replaceChildren(box, mt); row.fill = row.state = null;
  mt.append(el('span', '', (me ? '' : (m.name || 'Someone') + ', ') + when(m.at) + (key ? ', locked' : '')));
  if (me) { row.state = el('span', '', it.got ? 'Delivered' : [...links.values()].some(l => l.ready) ? 'Sending' : waiting); mt.append(el('span', '', '·'), row.state); }
  const del = () => { const d = btn('Delete', () => { if (d.textContent === 'Delete') { d.textContent = 'Delete for both sides?'; setTimeout(() => d.textContent = 'Delete', 4000); return; } forget(m.id); tell({ t: 'gone', ids: [m.id] }); }); mt.append(d); };
  if (it.pct) { const b = el('div', 'bub'), bar = el('div', 'bar'); row.state = el('span', '', 'Receiving…'); row.fill = el('i'); bar.append(row.fill); b.append(el('div', 'txt', L ? 'Locked item' : m.file?.name || 'File'), row.state, bar); box.append(b); return; }
  const body = (o, k) => o.file ? showFile(o.file, it, k, o.iv, box, mt, row) : showText(String(o.text ?? ''), box, mt);
  const vault = () => { const v = el('div', 'vault'), f = el('form'), i = el('input'), g = el('button', '', 'Unlock'), s = el('small'); v.append(el('div', '', 'This item is locked'), f, s); i.type = 'password'; i.placeholder = 'Password'; i.autocomplete = 'off'; i.setAttribute('aria-label', 'Password for this item'); f.append(i, g);
    f.onsubmit = async e => { e.preventDefault(); if (!i.value) return; g.disabled = true; s.textContent = ''; try { const k = await derive(i.value, L.salt); await unseal(k, L.iv, unb64(L.box)); keys.set(L.salt, k); redraw(L.salt); } catch { s.textContent = 'That password doesn’t open it.'; g.disabled = false; i.select(); } }; box.append(v); };
  if (!L) { body(m); del(); }
  else if (!key) { vault(); del(); }
  else unseal(key, L.iv, unb64(L.box)).then(d => { body(JSON.parse(dec.decode(d)), key); mt.append(btn('Lock again', () => { keys.delete(L.salt); for (const [p, l] of mine) if (l.salt === L.salt) mine.delete(p); redraw(L.salt); })); del(); keep(); }).catch(() => { vault(); del(); });
}
const redraw = salt => { for (const it of items.values()) if (it.m.locked?.salt === salt) draw(it); };
function paint() {
  const all = sorted(), list = all.slice(-shown), ids = new Set(list.map(i => i.m.id)), was = stick; let prev = null, fresh = false;
  for (const [id, r] of rows) if (!ids.has(id)) { clearRow(r); r.remove(); rows.delete(id); }
  for (const it of list) { let r = rows.get(it.m.id); if (!r) { r = el('div', 'row'); r.urls = []; rows.set(it.m.id, r); draw(it); fresh = true; } const want = prev ? prev.nextSibling : $('rows').firstChild; if (want !== r) $('rows').insertBefore(r, want); prev = r; lastAt = Math.max(lastAt, it.m.at); }
  $('older').hidden = all.length <= shown; $('empty').hidden = !!all.length; if (fresh && was) bottom();
}
$('older').onclick = () => { shown += 200; stick = false; paint(); };
async function forget(id) { if (!/^[0-9a-f]{24}$/.test(id) || gone.has(id)) return; gone.add(id); items.delete(id); paint(); await act('readwrite', s => s.put({ id, room, gone: true })).catch(() => {}); }

/* ---------- composer ---------- */
const grow = () => { const d = $('draft'); d.style.height = '44px'; d.style.height = Math.min(180, d.scrollHeight + 2) + 'px'; }; let lastType = 0;
$('draft').oninput = () => { grow(); if (Date.now() - lastType > 1500) { lastType = Date.now(); tell({ t: 'typing', on: true }); } };
$('draft').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer:fine)').matches) { e.preventDefault(); sendText(); } };
$('send').onclick = sendText; $('attach').onclick = () => $('file').click();
$('file').onchange = e => { sendFiles([...e.target.files]); e.target.value = ''; };
addEventListener('paste', e => { const f = [...e.clipboardData?.files || []]; if (f.length && !e.clipboardData.getData('text/plain')) { e.preventDefault(); sendFiles(f); } });
addEventListener('dragover', e => { e.preventDefault(); document.body.classList.add('drop'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('drop'); });
addEventListener('drop', e => { e.preventDefault(); document.body.classList.remove('drop'); const f = [...e.dataTransfer.files]; if (f.length) sendFiles(f); else { const t = e.dataTransfer.getData('text/plain'); if (t) { $('draft').value += t; grow(); } } });
$('lock').onclick = () => { const on = $('lock').getAttribute('aria-pressed') !== 'true'; $('lock').setAttribute('aria-pressed', on); $('lockrow').hidden = !on; if (on) $('pw').focus(); else $('pw').value = ''; };
$('pw').onkeydown = e => { if (e.key === 'Enter') $('draft').focus(); };

/* ---------- voice notes: raw samples to a 24-bit WAV ---------- */
let rec = null;
$('mic').onclick = async () => {
  if ($('lock').getAttribute('aria-pressed') === 'true' && !$('pw').value) { note('Type a password first, or turn the lock off.'); $('pw').focus(); return; }
  let stream, ctx; $('mic').disabled = true;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
    ctx = new AudioContext; await ctx.resume(); const src = ctx.createMediaStreamSource(stream), bufs = []; let n = 0, peak = 0, node;
    const take = a => { bufs.push(a); n += a.length; for (const v of a) peak = Math.max(peak, Math.abs(v)); };
    try { await ctx.audioWorklet.addModule('tap-worklet.js'); node = new AudioWorkletNode(ctx, 'tap'); node.port.onmessage = e => take(e.data); }
    catch { node = ctx.createScriptProcessor(4096, 1, 1); node.onaudioprocess = e => take(e.inputBuffer.getChannelData(0).slice()); }
    src.connect(node); node.connect(ctx.destination);
    const tick = setInterval(() => { const s = Math.floor(n / ctx.sampleRate); $('clock').textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); $('lvli').style.width = Math.min(100, peak * 140) + '%'; peak = 0; if (s >= 1200) finish(true); }, 100);
    rec = { bufs, rate: ctx.sampleRate, len: () => n, stop() { clearInterval(tick); node.disconnect(); src.disconnect(); stream.getTracks().forEach(t => t.stop()); ctx.close(); } };
    $('clock').textContent = '0:00'; $('bar').hidden = true; $('rec').hidden = false; $('recok').focus();
  } catch (e) { stream?.getTracks().forEach(t => t.stop()); ctx?.close(); note(e?.name === 'NotFoundError' ? 'No microphone was found.' : 'The microphone isn’t available. Allow it in your browser, or attach a recording instead.'); }
  $('mic').disabled = false;
};
function finish(ok) {
  const r = rec; if (!r) return; rec = null; r.stop(); $('rec').hidden = true; $('bar').hidden = false; const n = r.len(); if (!ok || !n) return;
  const v = new DataView(new ArrayBuffer(44 + n * 3)), s = (o, t) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  s(0, 'RIFF'); v.setUint32(4, 36 + n * 3, true); s(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, r.rate, true); v.setUint32(28, r.rate * 3, true); v.setUint16(32, 3, true); v.setUint16(34, 24, true); s(36, 'data'); v.setUint32(40, n * 3, true);
  let o = 44; for (const b of r.bufs) for (const x of b) { const q = Math.round(Math.max(-1, Math.min(1, x)) * 8388607); v.setUint16(o, q & 65535, true); v.setInt8(o + 2, q >> 16); o += 3; }
  const d = new Date, p = x => String(x).padStart(2, '0');
  queue({ file: new File([v], `Voice note ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}.wav`, { type: 'audio/wav' }) });
}
$('recok').onclick = () => finish(true); $('recx').onclick = () => finish(false);

/* ---------- link, settings ---------- */
const url = location.href.split('#')[0] + '#' + code, q = qrcode(0, 'M'); q.addData(url); q.make();
for (const i of ['1', '2']) { $('link' + i).textContent = url; $('qr' + i).innerHTML = q.createSvgTag({ cellSize: 4, margin: 0, scalable: true }); $('copy' + i).onclick = () => copy(url, $('copy' + i)); }
$('invite').onclick = () => $('inv').showModal(); $('invx').onclick = () => $('inv').close();
$('openset').onclick = async () => { $('devname').value = name; $('usage').textContent = ''; $('set').showModal(); let n = 0; for (const i of items.values()) n += i.blob?.size || 0; $('usage').textContent = `History is kept only in the browsers on this link. Here, files use ${size(n)}.`; };
$('setok').onclick = () => $('set').close();
$('set').onclose = () => { name = $('devname').value.trim() || guess(); mem.set('dl-name', name); tell({ t: 'hi', name, dev }); };
const sure = (b, ask, f) => { const w = b.textContent; b.onclick = async () => { if (b.textContent === w) { b.textContent = ask; setTimeout(() => b.textContent = w, 5000); return; } b.textContent = w; await f(); }; };
sure($('clear'), 'Delete everything for both sides?', async () => { const ids = [...items.keys()]; for (let i = 0; i < ids.length; i += 800) tell({ t: 'gone', ids: ids.slice(i, i + 800) }); for (const id of ids) await forget(id); $('set').close(); });
sure($('fresh'), 'Leave this conversation?', () => { location.hash = newCode(); });
$('viewx').onclick = () => $('view').close(); $('view').onclick = e => { if (e.target === $('view')) $('view').close(); };

/* ---------- start ---------- */
(async () => {
  room = (await sha(enc.encode('direct-line id ' + code))).slice(0, 40);
  roomKey = await crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', enc.encode('direct-line key ' + code)), 'AES-GCM', false, ['encrypt', 'decrypt']);
  idb = await openDb(); navigator.storage?.persist?.().catch(() => {});
  for (const r of await act('readonly', s => s.index('room').getAll(room)).catch(() => null) || []) if (r.gone) gone.add(r.id); else items.set(r.id, { m: r.m, blob: r.blob, got: r.got });
  paint(); bottom(); if (typeof RTCPeerConnection === 'undefined') { $('status').textContent = 'This browser can’t make live connections'; return; } claim(0);
})();
}
