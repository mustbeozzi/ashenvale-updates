// ===== The game host: runs the game on worker threads and switches to a new game version without a restart =====
// The main server keeps the WebSocket connections (/play), accounts and saves. The game itself runs in a worker
// (worker.js of the game version: game/gs/worker.js, or this folder's copy for older game files).
//  - prepare(dir, ver): a new game version is built in a second worker while everyone keeps playing (nothing pauses:
//    building the world takes a few seconds of work, on its own thread)
//  - swap(): the players in the open world (and on the Faire grounds) move to the new version in a moment, with their
//    health, buffs, cooldowns and spot; so does the open world (monsters, corpses with loot, chests). Their connection
//    stays open. Players in the middle of a run finish it on the old version and move over when they come out.
// startHost(opts) takes the same options as gameserver.js's startGameServer, plus gameDir and ver.
'use strict';
const path = require('path'), fs = require('fs');
const { Worker } = require('worker_threads');

function startHost(opts) {
  const log = opts.log || (() => { });
  const wss = new opts.WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const conns = new Map();   // session key -> connection (what the main server looks at: c.ws, c.s.p.name)
  const byId = new Map();    // connection id -> connection
  const live = new Map();    // session key -> { live, at }: how a player stood when they left (a minute, for reconnects)
  const saving = new Map();  // session key -> [joins waiting for that player's last save]
  let seq = 0, cur = null, next = null, swapping = null, fails = 0, stopped = false; const olds = new Set();
  const workerFile = dir => { const f = path.join(dir, 'gs', 'worker.js'); return fs.existsSync(f) ? f : path.join(__dirname, 'worker.js'); };
  function spawn(dir, ver, standby) {
    const W = { ver, dir, ready: false, started: false, standby, queue: [] };
    W.worker = new Worker(workerFile(dir), { workerData: { srcHtml: path.join(dir, 'index.html'), worldJson: path.join(dir, 'spr', 'world.json'), towerFile: opts.towerFile, faireFile: opts.faireFile, goalFile: opts.goalFile, arenaFile: opts.arenaFile, guildFile: opts.guildFile, tradeFile: opts.tradeFile, ver, standby: !!standby, dev: !!opts.dev } });
    W.post = m => { try { W.worker.postMessage(m); } catch (e) { log('game worker: ' + e.message); } };
    W.worker.on('message', m => onMsg(W, m));
    W.worker.on('error', e => log('game worker (version ' + ver + ') error: ' + (e && e.stack || e)));
    W.worker.on('exit', code => onExit(W, code));
    return W;
  }
  const sendWs = (c, o) => { try { if (c.ws.readyState === 1) c.ws.send(typeof o === 'string' ? o : JSON.stringify(o)); } catch (e) { } };

  function onMsg(W, m) {
    if (!m || typeof m !== 'object') return;
    switch (m.t) {
      case 'ready':
        W.ready = true; log(`game version ${W.ver} ready in ${m.ms} ms (${m.monsters} monsters)${W.standby ? ' — waiting to take over' : ''}`);
        if (!W.standby) { W.started = true; for (const q of W.queue.splice(0)) W.post(q); }
        if (W.standby && opts.onPrepared) { try { opts.onPrepared(W.ver); } catch (e) { } }
        if (W === next && swapping) doSwap();
        break;
      case 'snaps':
        for (const [id, str] of m.l) {
          const c = byId.get(id); if (!c || c.w !== W || c.ws.readyState !== 1) continue;
          c.ws.send(str);
          const slow = c.ws.bufferedAmount > 512 * 1024; if (slow !== c.slow) { c.slow = slow; W.post({ t: 'slow', id, v: slow }); }
        }
        break;
      case 'joined': {
        const c = byId.get(m.id); if (!c) { W.post({ t: 'close', id: m.id }); break; }
        c.joined = true; c.s = { p: { name: m.name } }; conns.set(c.key, c);
        if (!m.quiet) { sendWs(c, { t: 'joined', name: m.name, tick: m.tick }); log(`${m.name} joined (${conns.size} online)`); }
        break; }
      case 'jerr': { const c = byId.get(m.id); if (c) { c.gone = true; sendWs(c, { t: 'err', err: m.err || 'Could not join.' }); try { c.ws.close(); } catch (e) { } } break; }
      case 'kick': { const c = byId.get(m.id); if (c) { c.gone = true; sendWs(c, { t: 'err', err: m.err, elsewhere: !!m.elsewhere }); try { c.ws.close(); } catch (e) { } } break; }
      case 'save': {
        try { if (opts.save) opts.save(m.key, m.account, m.data); } catch (e) { log('save failed for ' + m.key + ': ' + e.message); }
        if (m.left) {
          if (m.live) live.set(m.key, { live: m.live, at: Date.now() });
          const c = byId.get(m.id); if (c && c.left) byId.delete(m.id);
          const waiting = saving.get(m.key); saving.delete(m.key); if (waiting) for (const f of waiting) f();
        } else if (opts.gifts) { try { const g = opts.gifts(m.account, m.name); if (g && g.length) W.post({ t: 'gifts', id: m.id, list: g }); } catch (e) { log('gifts: ' + e.message); } }
        break; }
      case 'prize': try { if (opts.prize) opts.prize(m.account, m.charName, m.gold, m.text); } catch (e) { log('prize: ' + e.message); } break;
      case 'log': log(m.m); break;
      case 'stats': log(`[game v${W.ver}] ${m.online} online, tick avg ${(m.ms / m.n).toFixed(2)} ms, worst ${m.worst.toFixed(1)} ms`); break;
      case 'busy': log(`switch to version ${next && next.ver} waits: ${m.why} (tries again in 10 seconds)`); setTimeout(() => { if (swapping) cur.post({ t: 'retire' }); }, 10000); break;
      case 'retired': {
        const N = next; olds.add(W); cur = N; next = null;
        for (const it of m.moved) { const c = byId.get(it.id); if (c) c.w = N; }
        N.standby = false; N.post({ t: 'adopt', first: true, boards: true, keys: m.keys || null, list: m.moved, world: m.world }); N.started = true;
        log(`version ${N.ver} has taken over: ${m.moved.length} player(s) moved, ${m.left} finish a run on version ${W.ver} first`);
        const done = swapping; swapping = null; if (done) done(true);
        break; }
      case 'move': for (const it of m.list) { const c = byId.get(it.id); if (c) c.w = cur; } cur.post({ t: 'adopt', list: m.list }); break;
      case 'fwd': if (cur && cur !== W) cur.post(m); break;
      case 'empty': if (olds.has(W)) { olds.delete(W); W.retiredOk = true; W.worker.terminate(); log(`version ${W.ver} closed (everyone has moved on)`); } break;
      case 'evalr': { const f = evalWait.get(m.n); if (f) { evalWait.delete(m.n); f(m.r); } break; }
    }
  }
  function onExit(W, code) {
    if (W.retiredOk || W.stopping) return;
    olds.delete(W); if (W === next) { next = null; log('the new game version stopped while getting ready (code ' + code + ')'); if (swapping) { const d = swapping; swapping = null; d(false); } return; }
    if (W !== cur) return;
    // the game never got going on a worker (twice): the main server runs it the old way instead (opts.onFallback)
    if (!W.ready) { fails++; if (fails >= 2 && opts.onFallback) { log('the game could not start on its own thread: running it the usual way'); stopped = true; clearInterval(saveTimer); clearInterval(bonusTimer); try { wss.close(); } catch (e) { } opts.onFallback(); return; } }
    // the running game stopped unexpectedly: start it again; everyone's page reconnects by itself
    log('the game stopped unexpectedly (code ' + code + '): starting it again');
    cur = spawn(W.dir, W.ver, false);
    for (const c of byId.values()) if (c.w === W) { c.gone = true; try { c.ws.close(); } catch (e) { } }
  }

  // ----- players connecting -----
  function doJoin(c, m) {
    const j = opts.join(m); if (!j || j.err) { sendWs(c, { t: 'err', err: (j && j.err) || 'Could not join.' }); try { c.ws.close(); } catch (e) { } return; }
    c.key = j.key; c.account = j.account || j.key;
    const old = conns.get(c.key);
    if (old && old !== c) { // logged in again elsewhere: the first page is told and its player is saved before this one comes in
      old.gone = true; sendWs(old, { t: 'err', err: 'You are playing this account somewhere else now.', elsewhere: true });
      conns.delete(old.key); old.left = true; (saving.get(c.key) || saving.set(c.key, []).get(c.key)).push(() => doJoin(c, m));
      setTimeout(() => { const w = saving.get(c.key); if (w) { saving.delete(c.key); for (const f of w) f(); } }, 5000); // (never wait for ever)
      old.w.post({ t: 'close', id: old.id }); try { old.ws.close(); } catch (e) { }
      return;
    }
    if (saving.has(c.key)) { saving.get(c.key).push(() => doJoin(c, m)); return; } // the last save of this player is on its way
    const L = live.get(c.key); live.delete(c.key);
    const msg = { t: 'join', id: c.id, key: c.key, account: c.account, ip: c.ip || '', char: j.char, stash: j.stash, live: L && Date.now() - L.at < 60000 ? L.live : null };
    c.w = cur; if (cur.started) cur.post(msg); else cur.queue.push(msg);
  }
  wss.on('connection', (ws, req) => {
    const c = { id: ++seq, ws, key: null, w: null, joined: false, slow: false, msgs: 0, msgT: Date.now(), ip: String((req && req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, '') };
    byId.set(c.id, c);
    ws.on('message', buf => {
      const now = Date.now(); if (now - c.msgT > 1000) { c.msgT = now; c.msgs = 0; } if (++c.msgs > 60) return; // at most 60 messages a second
      if (!c.key && !c.started) {
        let m; try { m = JSON.parse(String(buf)); } catch (e) { return; }
        if (!m || m.t !== 'join') return;
        c.started = true; doJoin(c, m); return;
      }
      if (c.w && c.key) c.w.post({ t: 'in', id: c.id, d: String(buf) });
    });
    ws.on('close', () => {
      if (conns.get(c.key) === c) conns.delete(c.key);
      if (c.left) return; c.left = true;
      if (c.key && c.w && !c.gone) { const name = c.s && c.s.p.name; if (!saving.has(c.key)) saving.set(c.key, []); c.w.post({ t: 'close', id: c.id }); if (name) log(`${name} left (${conns.size} online)`); setTimeout(() => { const w = saving.get(c.key); if (w) { saving.delete(c.key); for (const f of w) f(); } }, 5000); }
      else byId.delete(c.id);
    });
    ws.on('error', () => { });
  });

  // ----- every 30 seconds: everyone online is saved into their account (staff gifts waiting there are given then) -----
  const all = () => [cur, ...olds].filter(Boolean);
  const saveTimer = setInterval(() => { for (const W of all()) W.post({ t: 'saveAll' }); }, 30000);
  const bonusTimer = setInterval(() => { if (!opts.bonus) return; let b; try { b = opts.bonus(); } catch (e) { return; } for (const W of all()) W.post({ t: 'bonus', b }); }, 5000);
  const evalWait = new Map(); let evalN = 0;

  cur = spawn(opts.gameDir, opts.ver || 0, false);
  return {
    conns, wss,
    upgrade(req, sock, head) { wss.handleUpgrade(req, sock, head, ws => wss.emit('connection', ws, req)); },
    saveAll() { for (const W of all()) W.post({ t: 'saveAll' }); },
    version: () => cur.ver,
    // a new version: build it now, switch at swap()
    prepare(dir, ver) {
      if (next && next.ver === ver && next.dir === dir) return;
      if (next) { next.stopping = true; next.worker.terminate(); }
      next = spawn(dir, ver, true); log(`building game version ${ver} next to the running one`);
    },
    preparedVersion: () => next && next.ready ? next.ver : 0,
    // switch: done(true) once the new version runs everyone in the open world
    swap(done) { if (!next) return false; swapping = done || (() => { }); if (next.ready) doSwap(); return true; },
    moveDir(ver, dir) { if (cur && cur.ver === ver) cur.dir = dir; },
    // the game's own code for making a new character (the account screen), from the version that is running now
    SRV: { newChar(save, name, cls, gender, spec) { const L = libCore(); return L ? L.newChar(save, name, cls, gender, spec) : null; } },
    eval(code, old) { return new Promise(r => { const n = ++evalN; evalWait.set(n, r); const W = old ? [...olds][0] : cur; if (!W) return r('null'); W.post({ t: 'eval', code, n }); }); }, // (test servers only)
    oldCount: () => olds.size,
    stop() { clearInterval(saveTimer); clearInterval(bonusTimer); for (const W of all()) { W.stopping = true; W.post({ t: 'stop' }); } for (const c of byId.values()) try { c.ws.close(); } catch (e) { } wss.close(); setTimeout(() => { for (const W of all()) W.worker.terminate(); if (next) next.worker.terminate(); }, 3000); },
  };
  function doSwap() { if (!next || !next.ready) return; log(`switching to game version ${next.ver}`); cur.post({ t: 'retire' }); }
  // a small copy of the game (no world) in this thread, only for making new characters
  var lib = null;
  function libCore() {
    if (lib && lib.ver === cur.ver) return lib.SRV;
    try {
      const dir = cur.dir, gs = fs.existsSync(path.join(dir, 'gs', 'core.js')) ? path.join(dir, 'gs') : __dirname;
      for (const k of Object.keys(require.cache)) if (k.startsWith(gs + path.sep) && gs !== __dirname) delete require.cache[k]; // (the live folder holds a new version now)
      const core = require(path.join(gs, 'core.js')).loadCore({ srcHtml: path.join(dir, 'index.html'), worldJson: path.join(dir, 'spr', 'world.json'), extra: require(path.join(gs, 'prelude.js')) });
      lib = { ver: cur.ver, SRV: core.run('SRV') }; return lib.SRV;
    } catch (e) { log('character maker: ' + e.message); return null; }
  }
}
module.exports = { startHost };
