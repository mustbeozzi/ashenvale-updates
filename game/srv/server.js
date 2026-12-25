// Grimpyre game server: serves the game, relays players to each other, and keeps every account and its characters.
// Run inside the desktop app (Host Game), as the dedicated server on a VPS (dedicated.js), or on its own:
//   node server.js [port] [dataDir]
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
// (the 'ws' package: next to this file, or, when this copy runs from the game files, the server folder's)
const { WebSocketServer } = (() => { try { return require('ws'); } catch (e) { return require(path.join(global.GRIMPYRE_SERVER_DIR || __dirname, 'node_modules', 'ws')); } })();

let GAME_DIR = path.join(__dirname, 'game');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.json': 'application/json', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
// ---- game files: kept in memory, with an ETag so a returning browser gets a tiny "not changed" (304) instead of the
// whole file again, and text files (the game page, art lists) sent gzip-compressed. 'no-cache' still makes the browser
// check every visit, so a new game version is picked up at once.
const zlib = require('zlib');
const STATIC = new Map(); // file -> { mtime, size, etag, data, gz }
let STATIC_BYTES = 0;
function serveStatic(req, res, file) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    const send = (e) => {
      const type = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
      const head = { 'Content-Type': type, 'Cache-Control': 'no-cache', 'ETag': e.etag, 'Vary': 'Accept-Encoding' };
      const inm = req.headers['if-none-match'];
      if (inm && inm.split(/\s*,\s*/).includes(e.etag)) { res.writeHead(304, head); return res.end(); }
      const gz = e.gz && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
      if (gz) head['Content-Encoding'] = 'gzip';
      const body = gz ? e.gz : e.data; head['Content-Length'] = body.length;
      res.writeHead(200, head); res.end(req.method === 'HEAD' ? undefined : body);
    };
    const c = STATIC.get(file);
    if (c && c.mtime === st.mtimeMs && c.size === st.size) return send(c);
    fs.readFile(file, (err2, data) => {
      if (err2) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
      const etag = '"' + crypto.createHash('sha1').update(data).digest('base64').slice(0, 20) + '"';
      const ext = path.extname(file).toLowerCase(), text = ['.html', '.js', '.json', '.css', '.txt', '.svg'].includes(ext);
      const e = { mtime: st.mtimeMs, size: st.size, etag, data, gz: text && data.length > 1024 ? zlib.gzipSync(data, { level: 6 }) : null };
      if (c) STATIC_BYTES -= c.data.length + (c.gz ? c.gz.length : 0);
      if (STATIC_BYTES < 300 * 1024 * 1024) { STATIC.set(file, e); STATIC_BYTES += data.length + (e.gz ? e.gz.length : 0); } // the whole game is ~40 MB
      send(e);
    });
  });
}
const MAX_MSG = 512 * 1024;          // one player's state, generous
const MAX_BODY = 12 * 1024 * 1024;   // one account's save
const NAME_RE = /^[A-Za-z0-9_\-]{3,16}$/;
const HASH_RE = /^(?:[0-9a-f]{64}|f[0-9a-f]{1,8})$/;

// ---------------- accounts: one file per account, written safely, with hourly backups ----------------
// ---- server play (config.json "serverPlay": true): the game runs on this server, browsers only send what they do ----
// an account never holds two characters with the same name (whatever the capitals): of copies, the furthest one stays
// (highest level, then the most EXP), in the place of the first; at most 8 characters
function uniqueChars(list) {
  const out = [], at = new Map();
  for (const c of Array.isArray(list) ? list : []) {
    if (!c || typeof c !== 'object' || typeof c.name !== 'string') continue;
    const n = c.name.toLowerCase();
    if (!at.has(n)) { at.set(n, out.length); out.push(c); continue; }
    const i = at.get(n), b = out[i];
    if ((+c.level || 0) > (+b.level || 0) || ((+c.level || 0) === (+b.level || 0) && (+c.xp || 0) > (+b.xp || 0))) out[i] = c;
  }
  return out.slice(0, 8);
}
const SP = { on: false, game: null,
  // what an upload may change: new characters (made by the game server) and deleted ones; nothing else
  merge(key, oldText, newText) {
    const old = oldText ? JSON.parse(oldText) : { v: 1, chars: [], stash: null }, up = JSON.parse(newText), G = SP.game;
    if (!up || !Array.isArray(up.chars)) throw new Error('bad save');
    old.chars = uniqueChars(old.chars);
    const has = n => old.chars.find(c => c && String(c.name || '').toLowerCase() === String(n || '').toLowerCase());
    const out = Object.assign({}, old, { chars: [] }), named = new Set();
    for (const c of up.chars.slice(0, 8)) {
      if (!c || typeof c.name !== 'string') continue;
      const ln = c.name.toLowerCase(); if (named.has(ln)) continue; // (each name once)
      const mine = has(c.name);
      if (mine) { out.chars.push(mine); named.add(ln); continue; }
      if (!G) continue;
      const made = G.SRV.newChar(out, c.name, c.cls, c.gender, c.spec); if (made) { out.chars.push(made); named.add(ln); }
    }
    // a character playing right now cannot be deleted from under the game server
    for (const c of old.chars) if (c && !named.has(String(c.name).toLowerCase()) && G && G.conns.has(key) && G.conns.get(key).s && G.conns.get(key).s.p.name.toLowerCase() === String(c.name).toLowerCase()) { out.chars.push(c); named.add(String(c.name).toLowerCase()); }
    out.chars = uniqueChars(out.chars);
    out.stash = old.stash; out.madeCls = out.madeCls || old.madeCls;
    return JSON.stringify(out);
  },
};
function Accounts(dir, log) {
  const UDIR = path.join(dir, 'accounts'), BDIR = path.join(dir, 'backups');
  fs.mkdirSync(UDIR, { recursive: true }); fs.mkdirSync(BDIR, { recursive: true });
  const cfgFile = path.join(dir, 'config.json');
  if (!fs.existsSync(cfgFile)) writeAtomic(cfgFile, JSON.stringify({ owners: ['mustbeozzi'], maxPlayers: 50 }, null, 2));
  let cfgC = null, cfgT = 0; // re-read at most every 3 seconds (it is asked on every player update)
  const cfg = () => { if (cfgC && Date.now() - cfgT < 3000) return cfgC; try { cfgC = JSON.parse(fs.readFileSync(cfgFile, 'utf8')); } catch (e) { cfgC = { owners: [] }; } cfgT = Date.now(); return cfgC; };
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
  // the Owner is the account mustbeozzi, always (fixed here, so a changed or broken config.json can never make anyone else Owner)
  const OWNER_ACCOUNT = 'mustbeozzi';
  const isOwner = key => key === OWNER_ACCOUNT;
  // staff ranks are kept by the server (data/staff.json), per character ("account/character": rank): nobody can give
  // themselves one. The character Mustbeozzi of the owner's account is always Owner: nobody can take it, mute, kick or
  // ban that account, and only Mustbeozzi gives the Owner rank or takes it away. (The file of before, ranks per
  // account, is not carried over: those ranks are given again, per character.)
  const staffFile = path.join(dir, 'staff.json');
  let staffC = null;
  const staffMap = () => {
    if (staffC) return staffC;
    try { staffC = JSON.parse(fs.readFileSync(staffFile, 'utf8')) || {}; } catch (e) { staffC = {}; }
    if (staffC.v !== 2 || !staffC.chars || typeof staffC.chars !== 'object') staffC = { v: 2, chars: {} };
    return staffC;
  };
  const SUPER_CHAR = 'mustbeozzi';
  const ownerChars = () => [SUPER_CHAR];
  const lc = n => String(n || '').trim().toLowerCase();
  const isSuper = (key, charName) => isOwner(key) && lc(charName) === SUPER_CHAR;
  const rankFor = (key, charName) => { if (!key) return null; if (isSuper(key, charName)) return 'owner'; const r = staffMap().chars[key + '/' + lc(charName)]; return r === 'owner' || r === 'coowner' || r === 'admin' || r === 'mod' ? r : null; };
  const acctRank = key => null; // (ranks are per character now)
  // power (what a rank may do: a Co-Owner may do all an Owner may) and standing (who is above whom: nobody punishes
  // someone above them; Mustbeozzi is above everyone)
  const LV = { owner: 3, coowner: 3, admin: 2, mod: 1 };
  const TIER = { owner: 4, coowner: 3, admin: 2, mod: 1 };
  // what someone may do right now: the character they play must really be one of theirs
  const hasChar = (key, charName) => { const a = read(key); if (!a || !a.save) return false; try { return (JSON.parse(a.save).chars || []).some(c => c && String(c.name || '').toLowerCase() === String(charName || '').toLowerCase()); } catch (e) { return false; } };
  const levelFor = (key, charName) => LV[rankFor(key, charName)] && hasChar(key, charName) ? LV[rankFor(key, charName)] : 0;
  // how protected an account is as a target of mute, kick and ban (they are for the whole account): its highest rank on
  // any character. The owner's account is above every rank (4): nobody acts on it.
  const targetLevel = key => { if (isOwner(key)) return 5; let lv = 0; const pre = key + '/'; for (const [k, r] of Object.entries(staffMap().chars)) if (k.startsWith(pre)) lv = Math.max(lv, TIER[r] || 0); return lv; };
  const tierFor = (key, charName) => isSuper(key, charName) ? 5 : (levelFor(key, charName) ? TIER[rankFor(key, charName)] || 0 : 0);
  // every character's rank on an account (sent at login: the browser shows each character's own)
  const charRanks = key => { const out = {}, a = read(key); if (!a || !a.save) return out; try { for (const c of JSON.parse(a.save).chars || []) { const r = c && rankFor(key, c.name); if (r) out[lc(c.name)] = r; } } catch (e) { } return out; };
  // a mute or ban lasts until a moment (…Until, ms) or for good (0)
  const untilOf = (a, f) => +(a && a[f + 'Until']) || 0;
  const flagOn = (a, f) => !!(a && a[f] && (!untilOf(a, f) || untilOf(a, f) > Date.now()));
  const leftText = ms => { const m = Math.max(1, Math.ceil(ms / 60e3)), d = Math.floor(m / 1440), h = Math.floor(m % 1440 / 60); return d ? `${d} day${d === 1 ? '' : 's'}${h ? ` ${h} hour${h === 1 ? '' : 's'}` : ''}` : h ? `${h} hour${h === 1 ? '' : 's'}${m % 60 ? ` ${m % 60} min` : ''}` : `${m} minute${m === 1 ? '' : 's'}`; };
  // the server's word on rank, mute and ban goes into every character of the account (whatever the browser sent)
  function cleanSave(key, text) {
    const s = JSON.parse(text);
    if (!s || typeof s !== 'object' || !Array.isArray(s.chars)) throw new Error('not a save');
    s.chars = uniqueChars(s.chars);
    const a = read(key) || {};
    for (const c of s.chars) if (c && typeof c === 'object') { const r = rankFor(key, c.name); if (r) c.rank = r; else delete c.rank; c.muted = flagOn(a, 'muted'); if (c.muted && untilOf(a, 'muted')) c.mutedUntil = untilOf(a, 'muted'); else delete c.mutedUntil; c.banned = false; }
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
      if (flagOn(a, 'banned')) return { ok: false, err: untilOf(a, 'banned') ? `This account is banned for ${leftText(untilOf(a, 'banned') - Date.now())} more.` : 'This account has been banned.' };
      if (a.save) { try { const was = a.save; a.save = cleanSave(key, a.save); if (JSON.parse(was).chars.length !== JSON.parse(a.save).chars.length) { write(key, a); log(`Account ${a.name}: repeated characters removed (${JSON.parse(was).chars.length} -> ${JSON.parse(a.save).chars.length})`); } } catch (e) { } } // rank / mute changed while away (and copies of a character removed)
      const token = crypto.randomBytes(24).toString('hex'); sessions.set(token, key);
      return { ok: true, isNew, name: a.name, created: a.created, token, save: a.save, owner: isOwner(key), acctRank: acctRank(key), ownerChars: isOwner(key) ? ownerChars() : [], charRanks: charRanks(key), muted: flagOn(a, 'muted'), muteUntil: flagOn(a, 'muted') ? untilOf(a, 'muted') : 0, updMin: isOwner(key) ? Math.round((+cfg().updateCountdown || 300) / 60) || 1 : undefined };
    },
    save(token, text) {
      const key = sessions.get(token); if (!key) return { ok: false, auth: true };
      const a = read(key); if (!a) return { ok: false, auth: true };
      // server play: the game server owns characters and the stash. An upload may only add new characters (made here,
      // by the server, from just their name / class / look) and remove characters; everything else comes from the account
      if (SP.on) { try { text = SP.merge(key, a.save, text); } catch (e) { return { ok: false, err: 'That is not a valid save.' }; } }
      let clean; try { clean = cleanSave(key, text); } catch (e) { return { ok: false, err: 'That is not a valid save.' }; }
      a.save = clean; a.savedAt = Date.now(); write(key, a);
      return { ok: true };
    },
    logout(token) { sessions.delete(token); return { ok: true }; },
    // server play: the account's save as data, and one character (plus the shared stash) written back by the game server
    saveData(key) { const a = read(key); if (!a || !a.save) return null; try { return JSON.parse(a.save); } catch (e) { return null; } },
    banned(key) { const a = read(key); return !a || flagOn(a, 'banned'); },
    putChar(key, char, stash) {
      const a = read(key); if (!a || !char || !char.name) return false;
      let sv; try { sv = JSON.parse(a.save || '{}'); } catch (e) { return false; }
      const n = String(char.name).toLowerCase(), i = (sv.chars || []).findIndex(c => c && String(c.name || '').toLowerCase() === n);
      if (i < 0) return false; // deleted meanwhile: not brought back
      sv.chars[i] = char; if (Array.isArray(stash)) sv.stash = stash;
      a.save = cleanSave(key, JSON.stringify(sv)); a.savedAt = Date.now(); write(key, a); return true;
    },
    whoIs(token) { return sessions.get(token) || null; },
    rankFor, levelFor, targetLevel, tierFor, acctRank, isSuper, cfgReload() { cfgC = null; },
    isMuted(key) { const a = key && read(key); return flagOn(a, 'muted'); },
    leftText,
    // the character a name points at on that account (lower case), or null when it is the account name itself
    charOn(key, name) { const n = String(name || '').trim().toLowerCase(), a = read(key); if (!a || !a.save) return null; try { const c = (JSON.parse(a.save).chars || []).find(c => c && String(c.name || '').toLowerCase() === n); return c ? n : null; } catch (e) { return null; } },
    // gifts from staff wait in the account until the right character is played
    addInbox(key, entry) { const a = read(key); if (!a) return false; a.inbox = (a.inbox || []).concat([entry]).slice(-300); write(key, a); return true; },
    takeInbox(key, charName) {
      const a = read(key); if (!a || !a.inbox || !a.inbox.length) return [];
      const n = String(charName || '').toLowerCase(), take = a.inbox.filter(e => !e.char || e.char === n);
      if (!take.length) return []; a.inbox = a.inbox.filter(e => !take.includes(e)); write(key, a); return take;
    },
    nameOf(key) { const a = read(key); return a ? a.name : key; },
    // an account by its login name or the name of one of its characters
    find(name) {
      const n = String(name || '').trim().toLowerCase(); if (!n) return null;
      if (NAME_RE.test(n) && read(n)) return n;
      for (const f of fs.readdirSync(UDIR)) {
        if (!f.startsWith('u_') || !f.endsWith('.json')) continue;
        const k = f.slice(2, -5), a = read(k); if (!a || !a.save) continue;
        try { if ((JSON.parse(a.save).chars || []).some(c => c && String(c.name || '').toLowerCase() === n)) return k; } catch (e) { }
      }
      return null;
    },
    setRank(key, charName, rank) {
      if (isSuper(key, charName)) return false; // (Mustbeozzi is always Owner)
      const m = { v: 2, chars: Object.assign({}, staffMap().chars) }, k = key + '/' + lc(charName);
      if (rank === 'owner' || rank === 'coowner' || rank === 'admin' || rank === 'mod') m.chars[k] = rank; else delete m.chars[k];
      writeAtomic(staffFile, JSON.stringify(m, null, 2)); staffC = m;
      const a = read(key); if (a && a.save) { try { a.save = cleanSave(key, a.save); write(key, a); } catch (e) { } }
    },
    setFlag(key, flag, on, until) {
      const a = read(key); if (!a) return false; a[flag] = !!on; a[flag + 'Until'] = on ? +until || 0 : 0;
      if (a.save) { try { a.save = cleanSave(key, a.save); } catch (e) { } }
      write(key, a); if (flag === 'banned' && on) for (const [t, k] of sessions) if (k === key) sessions.delete(t);
      return true;
    },
    staffList() {
      const out = ownerChars().map(n => ({ key: null, name: n, rank: 'owner' }));
      for (const [k, r] of Object.entries(staffMap().chars)) { const i = k.indexOf('/'); out.push({ key: null, name: k.slice(i + 1), rank: r }); }
      out.sort((a, b) => (TIER[b.rank] || 0) - (TIER[a.rank] || 0));
      const banned = [], muted = [];
      for (const f of fs.readdirSync(UDIR)) { if (!f.startsWith('u_') || !f.endsWith('.json')) continue; const k = f.slice(2, -5), a = read(k); if (!a) continue;
        if (flagOn(a, 'banned')) banned.push({ key: k, name: a.name, until: untilOf(a, 'banned') });
        if (flagOn(a, 'muted')) muted.push({ key: k, name: a.name, until: untilOf(a, 'muted') }); }
      return { staff: out.map(o => ({ rank: o.rank, name: o.key ? (read(o.key) || {}).name || o.key : o.name.charAt(0).toUpperCase() + o.name.slice(1) })), banned, muted, now: Date.now() };
    },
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
    // every account (for the Owner's character check)
    keys() { try { return fs.readdirSync(UDIR).filter(f => f.startsWith('u_') && f.endsWith('.json')).map(f => f.slice(2, -5)); } catch (e) { return []; } },
    // change an account's save on the server: fn(save) returns true when it changed something
    editSave(key, fn) {
      const a = read(key); if (!a || !a.save) return false;
      let sv; try { sv = JSON.parse(a.save); } catch (e) { return false; }
      if (!fn(sv)) return false;
      a._bk = 0; // always keep a backup of the version before this change
      a.save = cleanSave(key, JSON.stringify(sv)); a.savedAt = Date.now(); write(key, a); return true;
    },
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

// ---- Grimpyre 2.0: a fresh start, once. The first time this server code starts on a data folder of the old game, every
// account keeps its login, password, staff ranks, bans and mutes, but its characters, stash and waiting gifts are cleared,
// and the old game's shared records (guilds, Trading Post, leaderboards, goal board, faire, character check) are set
// aside. Everything is copied first into data/pre-2.0-backup-<time>, so nothing is lost. g2-fresh.json marks it done.
function g2FreshStart(dataDir, log) {
  const mark = path.join(dataDir, 'g2-fresh.json'); if (fs.existsSync(mark)) return;
  fs.mkdirSync(dataDir, { recursive: true });
  const UD = path.join(dataDir, 'accounts'), acct = fs.existsSync(UD) ? fs.readdirSync(UD).filter(f => f.startsWith('u_') && f.endsWith('.json')) : [];
  const shared = ['guilds.json', 'tradepost.json', 'tower.json', 'arena.json', 'goal.json', 'faire.json', 'charcheck.json'].filter(f => fs.existsSync(path.join(dataDir, f)));
  let bk = '';
  if (acct.length || shared.length) {
    bk = path.join(dataDir, 'pre-2.0-backup-' + new Date().toISOString().replace(/[:.]/g, '-'));
    fs.mkdirSync(path.join(bk, 'accounts'), { recursive: true });
    for (const f of acct) fs.copyFileSync(path.join(UD, f), path.join(bk, 'accounts', f));
    for (const f of shared) fs.copyFileSync(path.join(dataDir, f), path.join(bk, f));
    for (const f of ['config.json', 'staff.json']) if (fs.existsSync(path.join(dataDir, f))) fs.copyFileSync(path.join(dataDir, f), path.join(bk, f));
    // (check the copies before touching anything)
    for (const f of acct) if (fs.readFileSync(path.join(UD, f)).compare(fs.readFileSync(path.join(bk, 'accounts', f))) !== 0) throw new Error('backup of ' + f + ' does not match');
    let n = 0, chars = 0;
    for (const f of acct) {
      const p = path.join(UD, f); let a; try { a = JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { continue; }
      if (!a || typeof a !== 'object') continue;
      try { chars += ((JSON.parse(a.save || '{}').chars) || []).length; } catch (e) { }
      a.save = null; a.savedAt = 0; a.inbox = []; delete a._bk;
      writeAtomic(p, JSON.stringify(a)); n++;
    }
    for (const f of shared) fs.unlinkSync(path.join(dataDir, f));
    log(`New Grimpyre fresh start: ${n} account(s) kept, ${chars} old character(s) and the old shared records set aside (copy: ${bk})`);
  }
  writeAtomic(mark, JSON.stringify({ at: Date.now(), backup: bk }, null, 1));
}

const SUPERVISED = require.main === module || !!global.GRIMPYRE_SUPERVISED; // run by the dedicated server (which restarts it; through its starter, server/server.js), not inside the desktop app
function start(port, log = console.log, gameDir, opts = {}) {
  if (gameDir) GAME_DIR = gameDir;
  const dataDir = opts.dataDir || defaultDataDir();
  try { g2FreshStart(dataDir, log); } catch (e) { log('New Grimpyre fresh start failed: ' + e.message); throw e; }
  const acc = Accounts(dataDir, log);
  const imp = () => { try { acc.importFolder(); } catch (e) { log('Import folder: ' + e.message); } };
  imp(); const impTimer = setInterval(imp, 15e3);
  const maxPlayers = opts.maxPlayers || acc.cfg().maxPlayers || 50;
  // The game players get is a copy (data\game-live). A newly downloaded version waits in GAME_DIR and only goes live
  // when a System update countdown reaches zero, at the same moment everyone is logged out.
  const SERVE_DIR = path.join(dataDir, 'game-live');
  const verOf = d => { try { return JSON.parse(fs.readFileSync(path.join(d, 'version.json'), 'utf8')).version || 0; } catch (e) { return 0; } };
  const gameVersion = () => verOf(GAME_DIR);          // newest version on disk (waiting)
  const servedVersion = () => verOf(SERVE_DIR);       // version players get right now
  const publishGame = () => {
    const v = gameVersion(); if (!v) throw new Error('no game files to publish');
    const next = SERVE_DIR + '-next', old = SERVE_DIR + '-old';
    fs.rmSync(next, { recursive: true, force: true });
    fs.cpSync(GAME_DIR, next, { recursive: true });
    if (verOf(next) !== v || !fs.existsSync(path.join(next, 'index.html'))) { fs.rmSync(next, { recursive: true, force: true }); throw new Error('the game files changed while copying'); }
    fs.rmSync(old, { recursive: true, force: true });
    if (fs.existsSync(SERVE_DIR)) fs.renameSync(SERVE_DIR, old);
    fs.renameSync(next, SERVE_DIR);
    fs.rmSync(old, { recursive: true, force: true });
    return v;
  };
  if (!servedVersion() || !fs.existsSync(path.join(SERVE_DIR, 'index.html'))) { try { log(`Game version ${publishGame()} is live`); } catch (e) { log('Could not set up the live game folder: ' + e.message); } }
  const gameRoot = () => fs.existsSync(path.join(SERVE_DIR, 'index.html')) ? SERVE_DIR : GAME_DIR;
  // Seamless updates (server play on the game host, gserver/host.js): a new version is copied here and built next to the
  // running one during the countdown; at zero the players move over to it without a restart, then it becomes the live
  // folder. Pages load it in the background (served at /next/<version>/) and switch to it at a calm moment.
  const STAGE_DIR = path.join(dataDir, 'game-stage');
  const publishStage = v => {
    if (verOf(STAGE_DIR) !== v || !fs.existsSync(path.join(STAGE_DIR, 'index.html'))) throw new Error('the waiting version is not ready');
    const old = SERVE_DIR + '-old';
    fs.rmSync(old, { recursive: true, force: true });
    if (fs.existsSync(SERVE_DIR)) fs.renameSync(SERVE_DIR, old);
    fs.renameSync(STAGE_DIR, SERVE_DIR);
    fs.rmSync(old, { recursive: true, force: true });
    return v;
  };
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
      if (p === '/api/hello') return send(res, 200, { ok: true, grimpyre: 1, accounts: true, serverPlay: SP.on });
      if (req.method !== 'POST') return send(res, 405, { ok: false });
      let size = 0; const parts = [];
      req.on('data', c => { size += c.length; if (size > MAX_BODY) { req.destroy(); } else parts.push(c); });
      req.on('end', () => {
        let b; try { b = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch (e) { return send(res, 400, { ok: false, err: 'Bad request' }); }
        const ip = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
        // the character this account is playing: sent by the game, or (older game pages) the one it is online with
        if (!b.char) { const k = acc.whoIs(String(b.token || '')); if (k) for (const [, pr] of peers) if (pr.key === k && pr.s && pr.s.n) { b.char = String(pr.s.n); break; } }
        try {
          if (p === '/api/login') { const r = acc.login(String(b.name || ''), String(b.h || ''), ip); if (r.ok) r.serverPlay = SP.on; return send(res, r.ok ? 200 : (r.wrong ? 401 : 400), r); }
          if (p === '/api/save') { if (typeof b.save !== 'string') return send(res, 400, { ok: false }); const r = acc.save(String(b.token || ''), b.save); return send(res, r.ok ? 200 : (r.auth ? 401 : 400), r); }
          if (p === '/api/logout') return send(res, 200, acc.logout(String(b.token || '')));
          if (p === '/api/inbox') { const k = acc.whoIs(String(b.token || '')); if (!k) return send(res, 401, { ok: false }); return send(res, 200, { ok: true, items: acc.takeInbox(k, b.char) }); }
          if (p === '/api/staff' || p === '/api/staff/list') {
            const me = acc.whoIs(String(b.token || '')), my = acc.levelFor(me, b.char);
            if (!me || !my) return send(res, 403, { ok: false, err: 'You are not staff.' });
            if (p === '/api/staff/list') return send(res, 200, Object.assign({ ok: true }, acc.staffList()));
            const act = String(b.act || ''), tk = acc.find(b.target);
            if (!tk) return send(res, 404, { ok: false, err: `No account or character called "${String(b.target || '').slice(0, 30)}".` });
            const their = acc.targetLevel(tk), tname = acc.nameOf(tk), by = String(b.char || acc.nameOf(me)).slice(0, 20);
            const need = { mute: 1, unmute: 1, kick: 1, ban: 2, unban: 2, rank: 2, give: 3, ascend: 3 }[act]; // gold, items and Ascension: Owners only
            const sup = acc.isSuper(me, b.char) && my >= 3; // Mustbeozzi himself
            const myT = acc.tierFor(me, b.char); // where I stand: nobody punishes someone above them
            if (!need) return send(res, 400, { ok: false, err: 'Unknown action.' });
            if (my < need) return send(res, 403, { ok: false, err: act === 'give' ? 'Only the Owner can send gold and items.' : 'Moderators can only mute and kick. Ask an Admin.' });
            if (act === 'give') { // gold and/or an item for any player, online or offline (it waits until they play that character)
              const gold = Math.max(0, Math.min(1e10, Math.floor(+b.gold || 0)));
              let item = null;
              if (b.item !== undefined && b.item !== null) {
                const txt = JSON.stringify(b.item);
                if (!b.item || typeof b.item !== 'object' || Array.isArray(b.item) || txt.length > 6000 || !['gear', 'orb', 'gem', 'potion', 'key', 'mat'].includes(b.item.kind)) return send(res, 400, { ok: false, err: 'That is not a valid item.' });
                item = JSON.parse(txt);
              }
              if (!gold && !item) return send(res, 400, { ok: false, err: 'Nothing to give.' });
              const ch = acc.charOn(tk, b.target), shown = ch ? String(b.target).trim() : tname;
              acc.addInbox(tk, { id: crypto.randomBytes(8).toString('hex'), char: ch, gold, item, by, at: Date.now() });
              let on = false; for (const [, pr] of peers) if (pr.key === tk && pr.ws.readyState === 1) { pr.ws.send(JSON.stringify({ t: 'inbox' })); on = true; }
              log(`Staff: ${by} — give ${gold ? gold + ' gold ' : ''}${item ? 'item ' + (item.kind) : ''} to ${shown}`);
              return send(res, 200, { ok: true, msg: `${gold ? Number(gold).toLocaleString('en-US') + ' gold' : ''}${gold && item ? ' and ' : ''}${item ? 'the item' : ''} sent to ${shown}${on ? '.' : ' — they get it the next time they play' + (ch ? ' that character.' : '.')}` });
            }
            // ranks and Ascension are per character: they need a character's name
            const ch = acc.charOn(tk, b.target), cname = ch ? String(b.target).trim() : tname;
            if ((act === 'rank' || act === 'ascend') && !ch) return send(res, 400, { ok: false, err: `Type a character's name: ${act === 'rank' ? 'staff ranks are given' : 'Ascension is unlocked'} per character.` });
            const tell = (o) => { const j = JSON.stringify(o); let on = false; for (const [, pr] of peers) if (pr.key === tk && pr.ws.readyState === 1) { pr.ws.send(j); on = true; } return on; };
            if (act === 'ascend') { // every Ascension path of the character's class (the game server unlocks them when that character plays)
              acc.addInbox(tk, { id: crypto.randomBytes(8).toString('hex'), char: ch, gold: 0, item: null, ascAll: true, by, at: Date.now() });
              const on = tell({ t: 'inbox' });
              log(`Staff: ${by} — unlock Ascension for ${cname}`);
              return send(res, 200, { ok: true, msg: `Every Ascension path of ${cname}'s class is unlocked${on ? ' (within half a minute if they are playing that character).' : ' — they get it the next time they play that character.'}` });
            }
            if (act === 'rank') {
              const rank = ['owner', 'coowner', 'admin', 'mod'].includes(b.rank) ? b.rank : null, cur = acc.rankFor(tk, ch), TIER = { owner: 4, coowner: 3, admin: 2, mod: 1 };
              if (acc.isSuper(tk, ch)) return send(res, 403, { ok: false, err: 'Mustbeozzi is always the Owner.' });
              if (acc.isOwner(tk) && !sup) return send(res, 403, { ok: false, err: 'Only Mustbeozzi can change the ranks of his own characters.' });
              if (tk === me && !sup) return send(res, 400, { ok: false, err: 'You cannot do that to yourself.' });
              if ((rank === 'owner' || cur === 'owner' || rank === 'coowner' || cur === 'coowner') && !sup) return send(res, 403, { ok: false, err: 'Only Mustbeozzi can give or take the Owner and Co-Owner ranks.' });
              if (rank === 'admin' && my < 3) return send(res, 403, { ok: false, err: 'Only an Owner or Co-Owner can make Admins.' });
              if (!sup && (TIER[cur] || 0) >= myT) return send(res, 403, { ok: false, err: `${cname} has the same or a higher staff rank than you.` });
              acc.setRank(tk, ch, rank);
              // the player, if online: the page (that character only) and the game server (through the account's inbox)
              acc.addInbox(tk, { id: crypto.randomBytes(8).toString('hex'), char: ch, gold: 0, item: null, rankSet: true, rank, by, at: Date.now() });
              tell({ t: 'staff', act: 'rank', by, rank, char: ch }); tell({ t: 'inbox' });
              log(`Staff: ${by} — rank ${rank || 'none'} ${cname}`);
              const nm = { owner: 'an Owner', coowner: 'a Co-Owner', admin: 'an Admin', mod: 'a Moderator' };
              return send(res, 200, { ok: true, msg: rank ? `${cname} is now ${nm[rank]}.` : `${cname} is no longer staff.` });
            }
            // mute, kick, ban: for the whole account. Never the owner's account; Owners may act on other Owners.
            if (tk === me) return send(res, 400, { ok: false, err: 'You cannot do that to yourself.' });
            if (their >= 5) return send(res, 403, { ok: false, err: 'Mustbeozzi cannot be muted, kicked or banned.' });
            // never someone above you; the same rank only between Owners
            if (their > myT || (their === myT && myT !== 4)) return send(res, 403, { ok: false, err: `${tname} has the same or a higher staff rank than you.` });
            // mutes and bans: minutes (0 or nothing = permanent, at most a year)
            const mins = Math.max(0, Math.min(525600, Math.round(+b.minutes || 0))), until = mins ? Date.now() + mins * 60e3 : 0;
            const forTxt = mins ? ` for ${acc.leftText(mins * 60e3)}` : ' permanently';
            let rank = null, msg;
            if (act === 'mute' || act === 'unmute') { acc.setFlag(tk, 'muted', act === 'mute', until); msg = act === 'mute' ? `${tname} has been muted${forTxt}.` : `${tname} has been unmuted.`; }
            else if (act === 'ban' || act === 'unban') { acc.setFlag(tk, 'banned', act === 'ban', until); msg = act === 'ban' ? `${tname} has been banned${forTxt}.` : `${tname} has been unbanned.`; }
            else { let on = false; for (const [, pr] of peers) if (pr.key === tk) on = true; if (!on) return send(res, 400, { ok: false, err: `${tname} is not online.` }); msg = `${tname} has been kicked.`; }
            // tell the player (every tab they have open)
            const note = JSON.stringify({ t: 'staff', act, by, rank, muted: act === 'mute', until: (act === 'mute' || act === 'ban') ? until : 0 });
            for (const [, pr] of peers) if (pr.key === tk && pr.ws.readyState === 1) { pr.ws.send(note); if (act === 'ban' || act === 'kick') setTimeout(() => { try { pr.ws.close(); } catch (e) { } }, 3000); }
            log(`Staff: ${by} — ${act}${rank ? ' ' + rank : ''} ${tname}${act === 'mute' || act === 'ban' ? forTxt : ''}`);
            return send(res, 200, { ok: true, msg });
          }
          if (p === '/api/admin/bonus') { // owner only: extra % EXP / drop rate / gold for every player, optionally for a while
            const key = acc.whoIs(String(b.token || ''));
            if (!key || acc.levelFor(key, b.char) < 3) return send(res, 403, { ok: false, err: 'Only the owner can set server bonuses.' });
            const pc = v => Math.max(0, Math.min(1000, Math.round(+v || 0)));
            const hours = Math.max(0, Math.min(24 * 30, +b.hours || 0));
            const bonus = { xp: pc(b.xp), drop: pc(b.drop), gold: pc(b.gold), until: hours ? Date.now() + hours * 3600e3 : 0, by: String(b.char || acc.nameOf(key)).slice(0, 20) };
            const c = Object.assign({}, acc.cfg()); c.bonus = bonus; writeAtomic(path.join(dataDir, 'config.json'), JSON.stringify(c, null, 2)); acc.cfgReload();
            const msg = JSON.stringify(Object.assign({ t: 'bonus' }, bonusMsg())); for (const [, pr] of peers) if (pr.ws.readyState === 1) pr.ws.send(msg);
            log(`Server bonus by ${bonus.by}: +${bonus.xp}% EXP, +${bonus.drop}% drops, +${bonus.gold}% gold${hours ? ` for ${hours}h` : ''}`);
            return send(res, 200, Object.assign({ ok: true }, bonusMsg()));
          }
          if (p === '/api/admin/announce') { // owner only: a message every player sees (and who logs in while it is showing)
            const key = acc.whoIs(String(b.token || ''));
            if (!key || acc.levelFor(key, b.char) < 3) return send(res, 403, { ok: false, err: 'Only the owner can send announcements.' });
            const text = String(b.text || '').replace(/\s+/g, ' ').trim().slice(0, 300), secs = Math.max(5, Math.min(600, Math.round(+b.seconds || 20)));
            if (!text) return send(res, 400, { ok: false, err: 'Type a message first.' });
            const ann = { text, by: String(b.char || acc.nameOf(key)).slice(0, 20), until: Date.now() + secs * 1000 };
            // a weather order ([[wx:...]]) is kept apart from the last message, so players who log in later still get it
            if (/^\[\[wx:/.test(text)) lastWx = /^\[\[wx:end\]\]$/.test(text) ? null : ann; else lastAnn = ann;
            const lastSent = ann;
            const msg = JSON.stringify({ t: 'announce', text, by: lastSent.by, left: secs * 1000 }); let n = 0;
            for (const [, pr] of peers) if (pr.ws.readyState === 1) { pr.ws.send(msg); n++; }
            log(`Announcement by ${lastSent.by}: ${text}`);
            return send(res, 200, { ok: true, sent: n });
          }
          if (p === '/api/admin/check') { // owner only: the character check
            const key = acc.whoIs(String(b.token || ''));
            if (!key || acc.levelFor(key, b.char) < 3) return send(res, 403, { ok: false, err: 'Only the owner can use the character check.' });
            const op = String(b.op || ''), id = String(b.id || '');
            if (op === 'run') { const v = CC.run(); log(`Character check run by ${b.char || key}: ${v.list.length} finding(s) in ${v.accounts} account(s)`); return send(res, 200, Object.assign({ ok: true }, v)); }
            if (op === 'view') return send(res, 200, Object.assign({ ok: true }, CC.view()));
            if (op === 'decide') { const r = CC.decide(id, String(b.choice || '')); return send(res, r.ok ? 200 : 400, Object.assign(r, CC.view())); }
            if (op === 'removeAll') {
              if (!CC.report) return send(res, 400, Object.assign({ ok: false, err: 'Run the check again first.' }, CC.view()));
              const d = CC.load(); let n = 0;
              for (const f of CC.report.list) if (f.sev === 'impossible' && !d.decisions[f.id]) { const r = CC.decide(f.id, 'remove'); if (r.ok) n++; }
              return send(res, 200, Object.assign({ ok: true, n }, CC.view()));
            }
            if (op === 'ban') {
              const f = CC.report && CC.report.byId.get(id); if (!f) return send(res, 400, Object.assign({ ok: false, err: 'Run the check again first.' }, CC.view()));
              if (f.key === key || acc.targetLevel(f.key) >= 3) return send(res, 400, Object.assign({ ok: false, err: 'You cannot ban that account.' }, CC.view()));
              acc.setFlag(f.key, 'banned', true, 0);
              const note = JSON.stringify({ t: 'staff', act: 'ban', by: String(b.char || acc.nameOf(key)).slice(0, 20), rank: null, muted: false, until: 0 });
              for (const [, pr] of peers) if (pr.key === f.key && pr.ws.readyState === 1) { pr.ws.send(note); setTimeout(() => { try { pr.ws.close(); } catch (e) { } }, 3000); }
              if (SP.game && SP.game.conns.has(f.key)) { const c = SP.game.conns.get(f.key); setTimeout(() => { try { c.ws.close(); } catch (e) { } }, 3000); }
              log(`Character check: ${b.char || key} banned ${f.account} permanently`);
              return send(res, 200, Object.assign({ ok: true, msg: `${f.account} has been banned permanently.` }, CC.view()));
            }
            return send(res, 400, { ok: false, err: 'Unknown action.' });
          }
          if (p === '/api/admin/update-countdown') { // owner only: minutes of the System update countdown (changes a running one too)
            const key = acc.whoIs(String(b.token || ''));
            if (!key || acc.levelFor(key, b.char) < 3) return send(res, 403, { ok: false, err: 'Only the owner can change this.' });
            const m = Math.round(+b.minutes); if (!(m >= 1 && m <= 120)) return send(res, 400, { ok: false, err: 'Enter between 1 and 120 minutes.' });
            const c = Object.assign({}, acc.cfg()); c.updateCountdown = m * 60; writeAtomic(path.join(dataDir, 'config.json'), JSON.stringify(c, null, 2)); acc.cfgReload();
            // saving always (re)starts the countdown right away, with or without an update waiting
            const wasRunning = running();
            ann = { at: Date.now() + m * 60e3 }; saveAnn(); sendVer();
            log(`Owner ${b.char || key} ${wasRunning ? 'changed the running' : 'started a'} System update countdown: ${m} minute(s)${gameVersion() !== servedVersion() ? ` (new version ${gameVersion()} goes live at zero)` : ''}`);
            return send(res, 200, { ok: true, minutes: m, running: true, changed: wasRunning });
          }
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
      if (p === '/' || p === '') p = SP.seamless && fs.existsSync(path.join(gameRoot(), 'shell.html')) ? '/shell.html' : '/index.html';
      let root = gameRoot();
      const nx = /^\/next\/(\d+)(\/.*)$/.exec(p); // a version a page loads in the background (or keeps using after switching to it)
      if (nx) { const v = +nx[1]; if (v === servedVersion()) root = SERVE_DIR; else if (SP.staged === v && fs.existsSync(STAGE_DIR)) root = STAGE_DIR; else { res.writeHead(404); return res.end('Not found'); } p = nx[2]; }
      if (/^\/(gs|srv)(\/|$)/i.test(p)) { res.writeHead(404); return res.end('Not found'); } // the server's own code (it comes with the game files) stays on the server
      const file = path.normalize(path.join(root, p));
      if (!file.startsWith(path.normalize(root + path.sep))) { res.writeHead(403); return res.end(); }
      serveStatic(req, res, file);
    };
    const server = http.createServer(onRequest);
    let secureServer = null, secure = false;
    const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MSG });
    const onUpgrade = (req, sock, head) => {
      const u = (req.url || '').split('?')[0];
      if (u === '/play' && SP.game) return SP.game.upgrade(req, sock, head);
      if (u !== '/ws') return sock.destroy(); wss.handleUpgrade(req, sock, head, ws => wss.emit('connection', ws, req));
    };
    // ---- Character check (Owner only): finds what the game can never make in saved characters. It only reports; the
    // Owner decides per finding (Remove / Keep / Ban). Removals wait until nobody's browser can upload an old copy back:
    // they are made when the server starts with server play on, or (server play already on) for accounts not playing.
    const CC = {
      file: path.join(dataDir, 'charcheck.json'), chk: null, chkOf: null, report: null,
      load() { try { const d = JSON.parse(fs.readFileSync(this.file, 'utf8')); if (d && d.decisions) return d; } catch (e) { } return { decisions: {}, done: [] }; },
      store(d) { writeAtomic(this.file, JSON.stringify(d, null, 1)); },
      checker() { // the game's own rules, from the game players get right now
        const html = path.join(gameRoot(), 'index.html'), mt = fs.statSync(html).mtimeMs + ':' + html;
        if (!this.chk || this.chkOf !== mt) {
          const { loadCore } = require(path.join(__dirname, 'gserver', 'core.js'));
          const core = loadCore({ srcHtml: html, worldJson: path.join(gameRoot(), 'spr', 'world.json') });
          this.chk = require(path.join(__dirname, 'gserver', 'charcheck.js')).makeChecker(core); this.chkOf = mt;
        }
        return this.chk;
      },
      run() {
        const K = this.checker(), all = [];
        for (const key of acc.keys()) { const sv = acc.saveData(key); if (sv) for (const f of K.scanAccount(key, acc.nameOf(key), sv)) all.push(f); }
        this.report = { at: Date.now(), list: all, byId: new Map(all.map(f => [f.id, f])) };
        // a waiting removal for something the check no longer finds (fixed since, or no longer counted as a problem) is dropped
        const d = this.load(); let dropped = 0;
        for (const [id, x] of Object.entries(d.decisions)) if (x.choice === 'remove' && !x.applied && !this.report.byId.has(id)) { delete d.decisions[id]; dropped++; }
        if (dropped) { this.store(d); log(`Character check: ${dropped} waiting removal(s) dropped (no longer found)`); }
        return this.view();
      },
      view() {
        const d = this.load(), r = this.report;
        const list = r ? r.list.map(f => Object.assign({}, f, { decision: d.decisions[f.id] ? d.decisions[f.id].choice : null, applied: d.decisions[f.id] ? d.decisions[f.id].applied || null : null, banned: acc.banned(f.key), prot: acc.targetLevel(f.key) >= 3 })) : null;
        const kept = Object.values(d.decisions).filter(x => x.choice === 'keep').map(x => ({ id: x.f.id, account: x.f.account, char: x.f.char, what: x.f.what }));
        const waiting = Object.values(d.decisions).filter(x => x.choice === 'remove' && !x.applied).length;
        return { at: r ? r.at : 0, list: list ? list.filter(f => f.decision !== 'keep') : null, kept, waiting, done: d.done.slice(-50), serverPlay: SP.on, accounts: acc.keys().length };
      },
      decide(id, choice) {
        const d = this.load();
        if (choice === 'undo') { const x = d.decisions[id]; if (!x) return { ok: false, err: 'Nothing to undo.' }; if (x.applied) return { ok: false, err: 'That change has already been made.' }; delete d.decisions[id]; this.store(d); return { ok: true }; }
        const f = this.report && this.report.byId.get(id); if (!f) return { ok: false, err: 'Run the check again first.' };
        if (choice !== 'remove' && choice !== 'keep') return { ok: false, err: 'Unknown choice.' };
        if (d.decisions[id] && d.decisions[id].applied) return { ok: false, err: 'That change has already been made.' };
        d.decisions[id] = { choice, f, at: Date.now() }; this.store(d);
        if (choice === 'remove' && SP.on) this.applyPending();
        return { ok: true };
      },
      // make the waiting removals (only when server play is on; never for an account that is playing right now)
      applyPending(onlyKey) {
        if (!SP.on) return 0;
        const d = this.load(); let n = 0;
        const todo = Object.values(d.decisions).filter(x => x.choice === 'remove' && !x.applied && (!onlyKey || x.f.key === onlyKey) && !(SP.game && SP.game.conns.has(x.f.key)));
        if (!todo.length) return 0;
        const K = this.checker();
        for (const x of todo) {
          let what = null;
          // only what the check still finds right now is changed
          try { acc.editSave(x.f.key, sv => { if (!K.scanAccount(x.f.key, x.f.account, sv).some(f => f.id === x.f.id)) { what = 'no longer found by the check: left as it is'; return false; } what = K.apply(sv, x.f); return !!what; }); } catch (e) { log('Character check: could not change ' + x.f.key + ': ' + e.message); continue; }
          x.applied = { at: Date.now(), what: what || 'nothing changed (already gone, fixed or moved)' }; n++;
          d.done.push({ at: x.applied.at, account: x.f.account, char: x.f.char, what: x.f.what, result: x.applied.what });
          log(`Character check: ${x.f.account}${x.f.char ? ' / ' + x.f.char : ''}: ${x.f.what} — ${x.applied.what}`);
        }
        d.done = d.done.slice(-500); this.store(d); return n;
      },
    };
    if (acc.cfg().serverPlay) {
      try {
        const root = gameRoot();
        // the game runs on worker threads (gserver/host.js): new versions without a restart. Without it: in this thread.
        const hostFile = path.join(__dirname, 'gserver', 'host.js'); let canHost = fs.existsSync(hostFile); try { require('worker_threads'); } catch (e) { canHost = false; }
        // updates go live the usual way: a countdown for everyone, then all are logged out and the server restarts on the
        // new version. (config.json "seamlessUpdates": true would instead move players over while they play: not used.)
        SP.seamless = canHost && acc.cfg().seamlessUpdates === true;
        const gopts = {
          gameDir: root, ver: verOf(root), bonus: () => bonusMsg(), goalFile: path.join(dataDir, 'goal.json'), onPrepared: () => { try { sendVer(); } catch (e) { } },
          srcHtml: path.join(root, 'index.html'), worldJson: path.join(root, 'spr', 'world.json'), WebSocketServer, log: m => log('[game] ' + m),
          // who joins with which character: the account of the login token, the character from the account's save
          join(m) {
            const key = acc.whoIs(String(m.token || '')); if (!key) return { err: 'Please log in again.' };
            if (acc.banned(key)) return { err: 'This account has been banned.' };
            try { CC.applyPending(key); } catch (e) { log('Character check: ' + e.message); }
            const sv = acc.saveData(key), n = String(m.name || '').toLowerCase(), c = sv && (sv.chars || []).find(x => x && String(x.name || '').toLowerCase() === n);
            if (!c) return { err: 'That character was not found on the server.' };
            if (c.banned) return { err: c.name + ' is banned from Grimpyre.' };
            return { key, account: key, char: c, stash: Array.isArray(sv.stash) ? sv.stash : null };
          },
          save(key, account, data) {
            if (data && data.char) acc.putChar(account, data.char, data.stash);
            if (SP.game && !SP.game.conns.has(key)) { try { CC.applyPending(account); } catch (e) { log('Character check: ' + e.message); } } // just left: waiting changes now
          },
          gifts(account, charName) { return acc.takeInbox(account, charName); },
          // the Trial Tower: its weekly leaderboard file, and its prizes (gold waiting in the account for that character)
          towerFile: path.join(dataDir, 'tower.json'),
          arenaFile: path.join(dataDir, 'arena.json'), // the Arena's weekly ladders and prizes still to give
          guildFile: path.join(dataDir, 'guilds.json'), // the guilds (leaders, members, ranks) and their halls
          tradeFile: path.join(dataDir, 'tradepost.json'), // the Trading Post: orders, listings and collection boxes
          faireFile: path.join(dataDir, 'faire.json'), // the Weekend Faire's scoreboard and prizes still to give
          prize(account, charName, gold, text) { acc.addInbox(account, { id: crypto.randomBytes(8).toString('hex'), gold, char: String(charName || '').toLowerCase(), by: 'the Trial Tower (' + text + ')', at: Date.now() }); log('Trial Tower prize: ' + gold + ' gold for ' + charName + ' (' + text + ')'); },
        };
        // (if the game cannot start on its own thread, it runs here the usual way: updates then need a restart again)
        gopts.onFallback = () => { SP.seamless = false; try { SP.game = require(path.join(__dirname, 'gserver', 'gameserver.js')).startGameServer(gopts); } catch (e) { log('Server play could not start: ' + (e && e.stack || e)); SP.game = null; SP.on = false; } };
        SP.game = require(path.join(__dirname, 'gserver', canHost ? 'host.js' : 'gameserver.js'))[canHost ? 'startHost' : 'startGameServer'](gopts);
        SP.on = true; SP.ver = verOf(root); log('Server play is ON: the game runs on this server (game version ' + SP.ver + ').');
        try { const n = CC.applyPending(); if (n) log(`Character check: ${n} waiting change(s) made.`); } catch (e) { log('Character check: ' + e.message); }
      } catch (e) { log('Server play could not start: ' + (e && e.stack || e)); SP.game = null; SP.on = false; }
    }
    server.on('upgrade', onUpgrade);
    const peers = new Map(); // id -> { ws, s, key }
    let seq = 0, pending = false;
    // the server-wide bonus right now (config.json "bonus"), with the time left; nothing once it has run out
    const bonusMsg = () => { const x = acc.cfg().bonus || {}; const on = (x.xp || x.drop || x.gold) && (!x.until || x.until > Date.now()); return on ? { xp: x.xp | 0, drop: x.drop | 0, gold: x.gold | 0, left: x.until ? x.until - Date.now() : 0, by: x.by || '' } : { xp: 0, drop: 0, gold: 0, left: 0 }; };
    let lastAnn = null, lastWx = null; // the announcement on screen right now, and the weather order in force (both sent to players who arrive while they last)
    // System update countdown, remembered on disk (data\update.json) so a restart keeps it:
    //  - a new game version on disk starts one (config.json "updateCountdown", seconds, default 300 = 5 minutes);
    //  - the owner can start one at any time from the Staff menu, also with no update waiting, or change a running one;
    //  - at zero the waiting version (if any) goes live and everyone is logged out to the login screen.
    const annFile = path.join(dataDir, 'update.json');
    const readAnn = () => { try { return JSON.parse(fs.readFileSync(annFile, 'utf8')); } catch (e) { return null; } };
    const saveAnn = () => { try { writeAtomic(annFile, JSON.stringify(ann)); } catch (e) { } };
    let ann = readAnn() || { at: 0 };
    const running = () => ann.at > Date.now();
    // the version players will be on after this countdown (pages that are older count down and reload)
    const targetVer = () => { const sv = servedVersion(), iv = gameVersion(); return ann.at && iv && iv !== sv ? iv : sv; };
    const verMsg = () => ({ v: targetVer(), left: Math.max(0, ann.at - Date.now()), force: running(), kind: running() && ann.restart && !(gameVersion() && gameVersion() !== servedVersion()) ? 'restart' : 'update', sv: servedVersion(), seam: SP.seamless && !ann.restart ? 1 : 0, st: SP.seamless && SP.staged && SP.game && SP.game.preparedVersion() === SP.staged ? SP.staged : 0 });
    const sendVer = () => { const m = JSON.stringify(Object.assign({ t: 'ver' }, verMsg())); for (const [, p] of peers) if (p.ws.readyState === 1) p.ws.send(m); };
    const startCountdown = (secs, why) => { ann = { at: Date.now() + secs * 1000 }; saveAnn(); log(`System update countdown of ${Math.round(secs)}s started (${why})`); sendVer(); };
    { const c = acc.cfg(); if (!c.updDefault5) { if (!(+c.updateCountdown > 60)) c.updateCountdown = 300; c.updDefault5 = true; try { writeAtomic(path.join(dataDir, 'config.json'), JSON.stringify(c, null, 2)); acc.cfgReload(); } catch (e) { } } }
    const countdownSecs = () => Math.max(10, Math.min(7200, +acc.cfg().updateCountdown || 300));
    // a version left over from before this server had the live folder: count down to it like any new version
    if (!(ann.at > Date.now()) && ann.v && ann.v !== servedVersion() && servedVersion()) ann = { at: Date.now() + countdownSecs() * 1000 };
    delete ann.v; saveAnn();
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
    // Scheduled restarts (config.json "restartTimes", default 00:00 and 12:00, in "timezone", default Europe/Amsterdam):
    // the normal countdown starts so it ends exactly at that time, then everyone is logged out and the server restarts.
    const restartTimes = () => { const t = acc.cfg().restartTimes; return Array.isArray(t) ? t : ['00:00', '12:00']; };
    const tzSecs = now => { try { const f = new Intl.DateTimeFormat('en-GB', { timeZone: acc.cfg().timezone || 'Europe/Amsterdam', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(now)); const g = k => +f.find(x => x.type === k).value; return { s: (g('hour') % 24) * 3600 + g('minute') * 60 + g('second'), day: `${g('year')}-${g('month')}-${g('day')}` }; } catch (e) { return null; } };
    const checkRestart = () => {
      if (!SUPERVISED) return;
      const now = Date.now(), t = tzSecs(now); if (!t) return;
      for (const hm of restartTimes()) {
        const m = /^(\d{1,2}):(\d{2})$/.exec(String(hm)); if (!m) continue;
        let diff = (+m[1] % 24) * 3600 + +m[2] * 60 - t.s; if (diff <= 0) diff += 86400;
        const key = tzSecs(now + diff * 1000).day + ' ' + hm;
        if (diff > Math.max(300, countdownSecs()) || diff < 3 || ann.lastRestart === key) continue;
        const at = now + diff * 1000;
        if (running() && ann.at <= at) { ann.restart = true; ann.lastRestart = key; }   // a countdown already running: the restart happens when it ends
        else { ann = { at, restart: true, lastRestart: key }; log(`Scheduled restart at ${hm}: countdown for everyone online`); }
        saveAnn(); sendVer();
      }
    };
    const verTimer = setInterval(() => {
      checkRestart();
      const now = Date.now(), iv = gameVersion(), sv = servedVersion();
      // seamless: a new version on disk is copied aside and built next to the running game (players notice nothing)
      if (SP.seamless && SP.game && iv && iv !== sv && SP.staged !== iv && !SP.staging) {
        SP.staging = true; const tmp = STAGE_DIR + '-tmp';
        (async () => {
          if (SP.staged && fs.existsSync(STAGE_DIR)) await fs.promises.rm(STAGE_DIR, { recursive: true, force: true });
          SP.staged = 0; await fs.promises.rm(tmp, { recursive: true, force: true }); await fs.promises.cp(GAME_DIR, tmp, { recursive: true });
          if (verOf(tmp) !== iv || !fs.existsSync(path.join(tmp, 'index.html'))) throw new Error('the game files changed while copying');
          await fs.promises.rm(STAGE_DIR, { recursive: true, force: true }); await fs.promises.rename(tmp, STAGE_DIR);
          SP.staged = iv; SP.game.prepare(STAGE_DIR, iv); sendVer();
        })().catch(e => log('Could not get game version ' + iv + ' ready: ' + e.message + ' (tries again)')).finally(() => { SP.staging = false; });
      }
      // seamless: at zero everyone moves to the new version (no logout, no restart), then it becomes the live version
      if (SP.seamless && SP.game && ann.at && !ann.restart && now >= ann.at - 3000 && !SP.seamFail) {
        if (iv && iv !== sv) {
          if (!SP.swapping && SP.staged === iv && SP.game.preparedVersion() === iv) {
            SP.swapping = true;
            SP.game.swap(ok => {
              SP.swapping = false;
              if (!ok) { SP.seamFail = true; log('The switch to version ' + iv + ' did not work: it goes live the usual way (log in again)'); return; }
              try { publishStage(iv); SP.game.moveDir(iv, SERVE_DIR); SP.ver = iv; SP.staged = 0; log(`Game version ${iv} is live (players moved over without a restart)`); }
              catch (e) { log('Could not put game version ' + iv + ' live: ' + e.message); }
              ann = { at: 0, lastRestart: ann.lastRestart }; saveAnn(); sendVer();
            });
          }
          return; // waiting: until the new version is ready (or a world event has ended)
        }
        ann = { at: 0, lastRestart: ann.lastRestart }; saveAnn(); sendVer(); return; // nothing new to put live
      }
      if (ann.at && now >= ann.at - 3000 && !ann.swapped) { // just before zero: the waiting version goes live
        if (iv && iv !== sv) { try { log(`Game version ${publishGame()} is live`); } catch (e) { log('Could not put the new game version live: ' + e.message + ' (tries again)'); } }
        ann.swapped = true; saveAnn();
      }
      if (ann.at && now >= ann.at + 3000) { // everyone has been logged out
        const restart = !!ann.restart; ann = { at: 0, lastRestart: ann.lastRestart }; saveAnn(); sendVer();
        // scheduled restart: the dedicated server's supervisor starts this program again a few seconds later
        // the game server runs the game code it started with: when a new game version has gone live, it restarts too, so
        // the server and the players run the very same game again
        const stale = SP.on && SP.ver !== servedVersion();
        if ((restart || stale) && SUPERVISED) { log(stale ? `Game version ${servedVersion()} is live: restarting so the game server runs it too (the dedicated server starts it again in a few seconds)` : 'Scheduled restart: stopping now, the dedicated server starts it again in a few seconds'); try { if (SP.game) SP.game.saveAll(); } catch (e) { } setTimeout(() => process.exit(0), 5000); }
      }
      else if (!ann.at && iv && iv !== servedVersion()) { SP.seamFail = false; startCountdown(countdownSecs(), `new game version ${iv}`); }
    }, 1000);
    wss.on('connection', (ws, req) => {
      if (peers.size >= maxPlayers) { ws.close(1013, 'Server full'); return; }
      const id = 'p' + (++seq) + '_' + Math.random().toString(36).slice(2, 8);
      peers.set(id, { ws, s: null, key: null });
      ws.send(JSON.stringify(Object.assign({ t: 'hello', id, sp: SP.on }, verMsg())));
      ws.send(JSON.stringify(Object.assign({ t: 'bonus', quiet: true }, bonusMsg())));
      for (const A of [lastWx, lastAnn]) if (A && A.until > Date.now()) ws.send(JSON.stringify({ t: 'announce', text: A.text, by: A.by, left: A.until - Date.now() }));
      log(`Player connected (${(req.socket.remoteAddress || '').replace(/^::ffff:/, '')}) — ${peers.size} online`);
      ws.on('message', raw => {
        let m; try { m = JSON.parse(raw); } catch (e) { return; }
        const me = peers.get(id); if (!me || !m) return;
        if (m.t === 'auth') { me.key = acc.whoIs(String(m.token || '')); return; }
        if (m.t === 'p' && m.s && typeof m.s === 'object') {
          // the staff badge others see is the one the server knows for this account
          const rk = acc.rankFor(me.key, m.s.n); if (rk) m.s.rk = rk; else delete m.s.rk;
          // a muted account's chat never reaches anyone (say, whisper, party, guild), whatever its game sends
          if (Array.isArray(m.s.q) && acc.isMuted(me.key)) m.s.q = m.s.q.filter(x => !(x && ['say', 'w', 'pc', 'gc'].includes(x.k)));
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

// started by itself (node server.js PORT DATA), or by the dedicated server's starter (server/server.js) through main()
function main() {
  const port = +process.argv[2] || 7777, dataDir = process.argv[3] || defaultDataDir();
  start(port, m => console.log(new Date().toISOString().slice(0, 19).replace('T', ' ') + '  ' + m), process.env.GRIMPYRE_GAME_DIR || undefined, { dataDir }).then(() => {
    const ips = Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
    console.log(`Open http://localhost:${port} to play. Friends connect to: ${ips.map(ip => ip + ':' + port).join(', ') || '(your IP):' + port}`);
  }).catch(e => { console.error('Could not start:', e.message); process.exit(1); });
}
module.exports = { start, defaultDataDir, main };
if (require.main === module) main();
