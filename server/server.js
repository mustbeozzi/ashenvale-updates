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


// ---------------- HTTPS: a free Let's Encrypt certificate, requested and renewed by the server itself ----------------
// Only on the public server (port 80 + domains in config.json). Let's Encrypt checks that it really is us by asking for
// http://<domain>/.well-known/acme-challenge/<token> on port 80; then the game is also served on https (port 443).
function Https(dataDir, domains, log) {
  const CDIR = path.join(dataDir, 'certs'); fs.mkdirSync(CDIR, { recursive: true });
  const F = { key: path.join(CDIR, 'privkey.pem'), cert: path.join(CDIR, 'fullchain.pem'), acct: path.join(CDIR, 'account.pem'), names: path.join(CDIR, 'names.json') };
  const challenges = new Map(), probe = 'grimpyre-probe-' + crypto.randomBytes(8).toString('hex');
  let failUntil = 0, fails = 0, busy = false;
  const current = () => {
    try {
      const cert = fs.readFileSync(F.cert, 'utf8'), key = fs.readFileSync(F.key, 'utf8'), x = new crypto.X509Certificate(cert);
      return { cert, key, expires: new Date(x.validTo).getTime(), names: JSON.parse(fs.readFileSync(F.names, 'utf8')) };
    } catch (e) { return null; }
  };
  function challenge(url) { // answers Let's Encrypt (and our own reachability probe)
    const m = /^\/\.well-known\/acme-challenge\/([A-Za-z0-9_\-]+)$/.exec(url); if (!m) return null;
    if (m[1] === probe) return probe;
    return challenges.get(m[1]) || '';
  }
  // before bothering Let's Encrypt (it allows only a few failures an hour): can the internet reach us by name?
  const reach = name => new Promise(res => {
    const r = http.get({ host: name, port: 80, path: '/.well-known/acme-challenge/' + probe, timeout: 8000 }, x => { let b = ''; x.on('data', d => b += d); x.on('end', () => res(b.trim() === probe)); });
    r.on('error', () => res(false)); r.on('timeout', () => { r.destroy(); res(false); });
  });
  async function order(names) {
    const acme = require('./acme.js'); acme.setLogger(() => { });
    let accountKey; try { accountKey = fs.readFileSync(F.acct); } catch (e) { accountKey = await acme.crypto.createPrivateKey(); writeAtomic(F.acct, accountKey.toString()); }
    const client = new acme.Client({ directoryUrl: process.env.GRIMPYRE_ACME_DIR || acme.directory.letsencrypt.production, accountKey });
    const [key, csr] = await acme.crypto.createCsr({ commonName: names[0], altNames: names });
    const cert = await client.auto({
      csr, termsOfServiceAgreed: true, challengePriority: ['http-01'],
      challengeCreateFn: async (authz, ch, keyAuth) => { challenges.set(ch.token, keyAuth); },
      challengeRemoveFn: async (authz, ch) => { challenges.delete(ch.token); },
    });
    writeAtomic(F.key, key.toString()); writeAtomic(F.cert, cert.toString()); writeAtomic(F.names, JSON.stringify(names));
  }
  // returns the certificate to use (or null); gets a new one when there is none, it is for other names, or it has < 30 days left
  async function ensure() {
    const cur = current();
    const good = cur && cur.expires - Date.now() > 30 * 864e5 && domains.every(d => cur.names.includes(d));
    if (good || busy || Date.now() < failUntil) return cur && cur.expires > Date.now() ? cur : null;
    busy = true;
    try {
      const ok = []; for (const d of domains) if (await reach(d)) ok.push(d);
      if (!ok.length) throw new Error(`${domains.join(' / ')} does not reach this server on port 80 yet (DNS not pointing here, or a firewall)`);
      if (cur && cur.expires - Date.now() > 30 * 864e5 && ok.every(d => cur.names.includes(d))) return cur; // the names that work are already covered
      log(`Requesting a security certificate for ${ok.join(', ')} from Let's Encrypt…`);
      await Promise.race([order(ok), new Promise((_, rej) => setTimeout(() => rej(new Error('Let\'s Encrypt did not answer in time')), +process.env.GRIMPYRE_ACME_TIMEOUT || 300e3))]);
      fails = 0; log(`Security certificate ready for ${ok.join(', ')} (valid until ${new Date(current().expires).toISOString().slice(0, 10)})`);
      return current();
    } catch (e) {
      fails++; failUntil = Date.now() + Math.min(24, [1, 3, 6, 12][fails - 1] || 24) * 3600e3;
      log(`Could not get a security certificate: ${e.message || e}. Trying again in ${Math.round((failUntil - Date.now()) / 3600e3)} hour(s); the game keeps working on http meanwhile.`);
      return cur && cur.expires > Date.now() ? cur : null;
    } finally { busy = false; }
  }
  return { challenge, ensure, current };
}
// Windows Firewall: let the https port in (the server runs as SYSTEM on the VPS, which may do this)
function openFirewall(port, log) {
  if (process.platform !== 'win32') return;
  const { execFile } = require('child_process'), name = 'Grimpyre port ' + port;
  execFile('netsh', ['advfirewall', 'firewall', 'show', 'rule', 'name=' + name], { windowsHide: true }, err => {
    if (!err) return;
    execFile('netsh', ['advfirewall', 'firewall', 'add', 'rule', 'name=' + name, 'dir=in', 'action=allow', 'protocol=TCP', 'localport=' + port], { windowsHide: true },
      e2 => log(e2 ? `Could not open port ${port} in Windows Firewall (${e2.message}). Open it by hand.` : `Opened port ${port} in Windows Firewall`));
  });
}

function defaultDataDir() { return path.join(os.homedir(), 'GrimpyreServerData'); }

function start(port, log = console.log, gameDir, opts = {}) {
  if (gameDir) GAME_DIR = gameDir;
  const dataDir = opts.dataDir || defaultDataDir();
  const acc = Accounts(dataDir, log);
  const imp = () => { try { acc.importFolder(); } catch (e) { log('Import folder: ' + e.message); } };
  imp(); const impTimer = setInterval(imp, 15e3);
  const maxPlayers = opts.maxPlayers || acc.cfg().maxPlayers || 50;
  const gameVersion = () => { try { return JSON.parse(fs.readFileSync(path.join(GAME_DIR, 'version.json'), 'utf8')).version || 0; } catch (e) { return 0; } };
  // HTTPS only for the public server: port 80 with domain names (config.json "domains"; grimpyre.com by default there)
  let domains = null, H = null;
  if (port === 80 && acc.cfg().https !== false) {
    const c = acc.cfg();
    if (!Array.isArray(c.domains)) { c.domains = ['grimpyre.com', 'www.grimpyre.com']; try { writeAtomic(path.join(dataDir, 'config.json'), JSON.stringify(c, null, 2)); } catch (e) { } }
    domains = c.domains.map(d => String(d).toLowerCase()).filter(d => /^[a-z0-9.\-]+$/.test(d));
    if (domains.length) H = Https(dataDir, domains, log); else domains = null;
  }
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
    const onRequest = (req, res) => {
      let p; try { p = decodeURIComponent((req.url || '/').split('?')[0]); } catch (e) { res.writeHead(400); return res.end(); }
      if (H && !req.socket.encrypted) {
        const c = H.challenge(p);
        if (c !== null) { res.writeHead(c ? 200 : 404, { 'Content-Type': 'text/plain' }); return res.end(c); }
        // browsers go to the secure address; the game's own requests (API, websocket) keep working for pages already open on http
        if (secure && !p.startsWith('/api/') && /Mozilla/.test(req.headers['user-agent'] || '') && req.method === 'GET') {
          const host = String(req.headers.host || domains[0]).replace(/:\d+$/, '');
          if (domains.includes(host.toLowerCase())) { res.writeHead(302, { Location: 'https://' + host + (req.url || '/') }); return res.end(); }
        }
      }
      if (p.startsWith('/api/')) return api(req, res, p);
      if (p === '/' || p === '') p = '/index.html';
      const file = path.normalize(path.join(GAME_DIR, p));
      if (!file.startsWith(path.normalize(GAME_DIR + path.sep))) { res.writeHead(403); return res.end(); }
      fs.readFile(file, (err, data) => {
        if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
        res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
        res.end(data);
      });
    };
    const server = http.createServer(onRequest);
    let secureServer = null, secure = false;
    const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MSG });
    const onUpgrade = (req, sock, head) => { if ((req.url || '').split('?')[0] !== '/ws') return sock.destroy(); wss.handleUpgrade(req, sock, head, ws => wss.emit('connection', ws, req)); };
    server.on('upgrade', onUpgrade);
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
    const httpsPort = +process.env.GRIMPYRE_HTTPS_PORT || 443;
    let certTimer = null;
    async function secureUp() {
      const c = await H.ensure(); if (!c) return;
      if (secureServer) { secureServer.setSecureContext({ key: c.key, cert: c.cert }); return; }
      const s2 = require('https').createServer({ key: c.key, cert: c.cert }, onRequest);
      s2.on('upgrade', onUpgrade);
      s2.on('error', e => log(`Could not open the secure port ${httpsPort}: ${e.message}`));
      s2.listen(httpsPort, '0.0.0.0', () => { secureServer = s2; secure = true; log(`Secure https is on: https://${domains[0]}`); openFirewall(httpsPort, log); });
    }
    server.on('error', reject);
    server.listen(port, '0.0.0.0', () => {
      log(`Grimpyre server running on port ${port} — ${acc.count()} account(s) stored in ${dataDir}`);
      if (H) { secureUp().catch(e => log('https: ' + e.message)); certTimer = setInterval(() => secureUp().catch(e => log('https: ' + e.message)), 6 * 3600e3); }
      resolve({ close: () => { clearInterval(verTimer); clearInterval(impTimer); clearInterval(certTimer); for (const [, p] of peers) try { p.ws.terminate(); } catch (e) { } wss.close(); server.close(); if (secureServer) secureServer.close(); }, port, dataDir });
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
