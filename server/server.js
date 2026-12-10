// Grimpyre game server: serves the game, relays players to each other, and keeps every account and its characters.
// Run inside the desktop app (Host Game), as the dedicated server on a VPS (dedicated.js), or on its own:
//   node server.js [port] [dataDir]
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

let GAME_DIR = path.join(__dirname, 'game');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.json': 'application/json', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
const MAX_MSG = 512 * 1024;          // one player's state, generous
const MAX_BODY = 12 * 1024 * 1024;   // one account's save
const NAME_RE = /^[A-Za-z0-9_\-]{3,16}$/;
const HASH_RE = /^(?:[0-9a-f]{64}|f[0-9a-f]{1,8})$/;

// ---------------- accounts: one file per account, written safely, with hourly backups ----------------
function Accounts(dir, log) {
  const UDIR = path.join(dir, 'accounts'), BDIR = path.join(dir, 'backups');
  fs.mkdirSync(UDIR, { recursive: true }); fs.mkdirSync(BDIR, { recursive: true });
  const cfgFile = path.join(dir, 'config.json');
  if (!fs.existsSync(cfgFile)) writeAtomic(cfgFile, JSON.stringify({ owners: ['mustbeozzi'], maxPlayers: 50 }, null, 2));
  const cfg = () => { try { return JSON.parse(fs.readFileSync(cfgFile, 'utf8')); } catch (e) { return { owners: [] }; } };
  const file = key => path.join(UDIR, 'u_' + key + '.json');   // prefix: "con", "nul"… are not allowed as Windows file names
  const cache = new Map();
  function read(key) {
    if (cache.has(key)) return cache.get(key);
    let a = null; try { a = JSON.parse(fs.readFileSync(file(key), 'utf8')); } catch (e) { }
    if (a) cache.set(key, a);
    return a;
  }
  function write(key, a) {
    const f = file(key);
    try { // keep a copy of the previous version at most once an hour, the last 72 per account
      const bd = path.join(BDIR, key), last = a._bk || 0;
      if (fs.existsSync(f) && Date.now() - last > 3600e3) {
        fs.mkdirSync(bd, { recursive: true });
        fs.copyFileSync(f, path.join(bd, new Date().toISOString().replace(/[:.]/g, '-') + '.json'));
        a._bk = Date.now();
        const old = fs.readdirSync(bd).sort(); while (old.length > 72) fs.unlinkSync(path.join(bd, old.shift()));
      }
    } catch (e) { log('Backup failed for ' + key + ': ' + e.message); }
    writeAtomic(f, JSON.stringify(a)); cache.set(key, a);
  }
  const scrypt = (h, salt) => crypto.scryptSync(h, salt, 32, { N: 16384, r: 8, p: 1 }).toString('hex');
  const sessions = new Map(); // token -> key
  const fails = new Map(), made = new Map(); // ip -> [times]
  const recent = (m, ip, ms) => { const t = Date.now(), l = (m.get(ip) || []).filter(x => t - x < ms); m.set(ip, l); return l; };
  const isOwner = key => (cfg().owners || []).map(s => String(s).toLowerCase()).includes(key);
  function cleanSave(key, text) {
    const s = JSON.parse(text);
    if (!s || typeof s !== 'object' || !Array.isArray(s.chars)) throw new Error('not a save');
    if (!isOwner(key)) for (const c of s.chars) if (c && c.rank === 'owner') delete c.rank; // only the server's owners may carry the Owner rank
    return JSON.stringify(s);
  }
  return {
    cfg, isOwner,
    login(name, h, ip) {
      if (!NAME_RE.test(name || '') || !HASH_RE.test(h || '')) return { ok: false, err: 'Invalid username or password.' };
      if (recent(fails, ip, 600e3).length >= 15) return { ok: false, err: 'Too many wrong passwords. Wait 10 minutes and try again.' };
      const key = name.toLowerCase();
      let a = read(key), isNew = false;
      if (!a) {
        if (recent(made, ip, 3600e3).length >= 10) return { ok: false, err: 'Too many new accounts from your connection. Try again later.' };
        const salt = crypto.randomBytes(16).toString('hex');
        a = { name, salt, ph: scrypt(h, salt), created: Date.now(), save: null, savedAt: 0 };
        write(key, a); made.get(ip).push(Date.now()); isNew = true; log(`New account: ${name}`);
      } else {
        const ph = scrypt(h, a.salt);
        if (!crypto.timingSafeEqual(Buffer.from(ph, 'hex'), Buffer.from(a.ph, 'hex'))) { fails.get(ip).push(Date.now()); return { ok: false, wrong: true, err: 'Wrong password for this account.' }; }
      }
      const token = crypto.randomBytes(24).toString('hex'); sessions.set(token, key);
      return { ok: true, isNew, name: a.name, created: a.created, token, save: a.save, owner: isOwner(key) };
    },
    save(token, text) {
      const key = sessions.get(token); if (!key) return { ok: false, auth: true };
      const a = read(key); if (!a) return { ok: false, auth: true };
      let clean; try { clean = cleanSave(key, text); } catch (e) { return { ok: false, err: 'That is not a valid save.' }; }
      a.save = clean; a.savedAt = Date.now(); write(key, a);
      return { ok: true };
    },
    logout(token) { sessions.delete(token); return { ok: true }; },
    whoIs(token) { return sessions.get(token) || null; },
    // characters files dropped into data\import (only someone with access to the server can do that) are put on the
    // server: missing accounts are created with their own password, existing accounts get the file's characters
    importFolder() {
      const IDIR = path.join(dir, 'import'), DONE = path.join(IDIR, 'done');
      fs.mkdirSync(DONE, { recursive: true });
      for (const f of fs.readdirSync(IDIR)) {
        const full = path.join(IDIR, f); if (!f.toLowerCase().endsWith('.json') || !fs.statSync(full).isFile()) continue;
        const done = [];
        try {
          const d = JSON.parse(fs.readFileSync(full, 'utf8'));
          if (!d || !d.keys || typeof d.keys !== 'object') throw new Error('not a Grimpyre characters file');
          let accs = {}; try { accs = JSON.parse(d.keys.ashenveil_accounts || '{}') || {}; } catch (e) { }
          for (const k of Object.keys(d.keys)) {
            const m = /^ashenveil_save_v1@([a-z0-9_\-]{3,16})$/.exec(k); if (!m) continue;
            const key = m[1], info = accs[key] || {}, name = NAME_RE.test(info.name || '') ? info.name : key;
            let clean; try { clean = cleanSave(key, d.keys[k]); } catch (e) { log(`Import ${f}: skipped ${key} (${e.message})`); continue; }
            let a = read(key);
            if (!a) {
              if (!HASH_RE.test(info.h || '')) { log(`Import ${f}: skipped ${key} (no password in the file)`); continue; }
              const salt = crypto.randomBytes(16).toString('hex');
              a = { name, salt, ph: scrypt(info.h, salt), created: info.created || Date.now(), save: null, savedAt: 0 };
            }
            a._bk = 0; a.save = clean; a.savedAt = Date.now(); write(key, a); // _bk 0: always back up what was there before
            done.push(`${a.name} (${(JSON.parse(clean).chars || []).length} characters)`);
          }
          log(`Imported ${f}: ${done.join(', ') || 'nothing'}`);
        } catch (e) { log(`Import ${f} failed: ${e.message}`); }
        try { fs.renameSync(full, path.join(DONE, new Date().toISOString().replace(/[:.]/g, '-') + '_' + f)); } catch (e) { }
      }
    },
    count() { try { return fs.readdirSync(UDIR).filter(f => f.startsWith('u_')).length; } catch (e) { return 0; } },
  };
}
function writeAtomic(f, text) { const tmp = f + '.tmp' + process.pid; fs.writeFileSync(tmp, text); fs.renameSync(tmp, f); }

function defaultDataDir() { return path.join(os.homedir(), 'GrimpyreServerData'); }

function start(port, log = console.log, gameDir, opts = {}) {
  if (gameDir) GAME_DIR = gameDir;
  const dataDir = opts.dataDir || defaultDataDir();
  const acc = Accounts(dataDir, log);
  const imp = () => { try { acc.importFolder(); } catch (e) { log('Import folder: ' + e.message); } };
  imp(); const impTimer = setInterval(imp, 15e3);
  const maxPlayers = opts.maxPlayers || acc.cfg().maxPlayers || 50;
  const gameVersion = () => { try { return JSON.parse(fs.readFileSync(path.join(GAME_DIR, 'version.json'), 'utf8')).version || 0; } catch (e) { return 0; } };
  return new Promise((resolve, reject) => {
    const send = (res, code, obj) => { const b = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(b); };
    const api = (req, res, p) => {
      if (p === '/api/hello') return send(res, 200, { ok: true, grimpyre: 1, accounts: true });
      if (req.method !== 'POST') return send(res, 405, { ok: false });
      let size = 0; const parts = [];
      req.on('data', c => { size += c.length; if (size > MAX_BODY) { req.destroy(); } else parts.push(c); });
      req.on('end', () => {
        let b; try { b = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch (e) { return send(res, 400, { ok: false, err: 'Bad request' }); }
        const ip = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
        try {
          if (p === '/api/login') { const r = acc.login(String(b.name || ''), String(b.h || ''), ip); return send(res, r.ok ? 200 : (r.wrong ? 401 : 400), r); }
          if (p === '/api/save') { if (typeof b.save !== 'string') return send(res, 400, { ok: false }); const r = acc.save(String(b.token || ''), b.save); return send(res, r.ok ? 200 : (r.auth ? 401 : 400), r); }
          if (p === '/api/logout') return send(res, 200, acc.logout(String(b.token || '')));
        } catch (e) { log('API error: ' + e.message); return send(res, 500, { ok: false, err: 'Server error' }); }
        send(res, 404, { ok: false });
      });
    };
    const server = http.createServer((req, res) => {
      let p; try { p = decodeURIComponent((req.url || '/').split('?')[0]); } catch (e) { res.writeHead(400); return res.end(); }
      if (p.startsWith('/api/')) return api(req, res, p);
      if (p === '/' || p === '') p = '/index.html';
      const file = path.normalize(path.join(GAME_DIR, p));
      if (!file.startsWith(path.normalize(GAME_DIR + path.sep))) { res.writeHead(403); return res.end(); }
      fs.readFile(file, (err, data) => {
        if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
        res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
        res.end(data);
      });
    });
    const wss = new WebSocketServer({ server, path: '/ws', maxPayload: MAX_MSG });
    const peers = new Map(); // id -> { ws, s, key }
    let seq = 0, pending = false, ver = gameVersion();
    const broadcast = () => {
      if (pending) return; pending = true;
      setTimeout(() => {          // at most ~20 updates a second go out
        pending = false;
        const list = [...peers.entries()].filter(([, p]) => p.s).map(([id, p]) => ({ id, s: p.s }));
        const msg = JSON.stringify({ t: 'peers', peers: list });
        for (const [, p] of peers) if (p.ws.readyState === 1) p.ws.send(msg);
      }, 50);
    };
    // a new game version on disk (dedicated server updates): tell everyone so they can reload when it suits them
    const verTimer = setInterval(() => { const v = gameVersion(); if (v && v !== ver) { ver = v; const m = JSON.stringify({ t: 'ver', v }); for (const [, p] of peers) if (p.ws.readyState === 1) p.ws.send(m); log('Game updated to version ' + v); } }, 20e3);
    wss.on('connection', (ws, req) => {
      if (peers.size >= maxPlayers) { ws.close(1013, 'Server full'); return; }
      const id = 'p' + (++seq) + '_' + Math.random().toString(36).slice(2, 8);
      peers.set(id, { ws, s: null, key: null });
      ws.send(JSON.stringify({ t: 'hello', id, v: ver }));
      log(`Player connected (${(req.socket.remoteAddress || '').replace(/^::ffff:/, '')}) — ${peers.size} online`);
      ws.on('message', raw => {
        let m; try { m = JSON.parse(raw); } catch (e) { return; }
        const me = peers.get(id); if (!me || !m) return;
        if (m.t === 'auth') { me.key = acc.whoIs(String(m.token || '')); return; }
        if (m.t === 'p' && m.s && typeof m.s === 'object') {
          // nobody can show the Owner crown to others unless the server knows them as an owner
          if (m.s.rk === 'owner' && !(me.key && acc.isOwner(me.key))) delete m.s.rk;
          me.s = m.s; broadcast();
        }
      });
      ws.on('close', () => { peers.delete(id); log(`Player left — ${peers.size} online`); broadcast(); });
      ws.on('error', () => { });
      broadcast();
    });
    server.on('error', reject);
    server.listen(port, '0.0.0.0', () => {
      log(`Grimpyre server running on port ${port} — ${acc.count()} account(s) stored in ${dataDir}`);
      resolve({ close: () => { clearInterval(verTimer); clearInterval(impTimer); for (const [, p] of peers) try { p.ws.terminate(); } catch (e) { } wss.close(); server.close(); }, port, dataDir });
    });
  });
}

module.exports = { start, defaultDataDir };
if (require.main === module) {
  const port = +process.argv[2] || 7777, dataDir = process.argv[3] || defaultDataDir();
  start(port, m => console.log(new Date().toISOString().slice(0, 19).replace('T', ' ') + '  ' + m), process.env.GRIMPYRE_GAME_DIR || undefined, { dataDir }).then(() => {
    const ips = Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
    console.log(`Open http://localhost:${port} to play. Friends connect to: ${ips.map(ip => ip + ':' + port).join(', ') || '(your IP):' + port}`);
  }).catch(e => { console.error('Could not start:', e.message); process.exit(1); });
}
