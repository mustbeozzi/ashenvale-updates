// ===== Grimpyre game server: the world runs here, browsers only send what their player does and draw what they see =====
// startGameServer(opts) builds the world once, then runs it 20 times per second for everyone. Browsers connect to
// /play (a WebSocket): first a 'join', then their inputs; every tick each one gets what is near their character.
'use strict';
const path = require('path'), fs = require('fs');
const { loadCore } = require('./core');
const WS_DIR = process.env.GRIMPYRE_WS || path.join(__dirname, '..', 'client', 'node_modules', 'ws');

const TICK = 0.05; // seconds (20 per second)

function startGameServer(opts) {
  const log = opts.log || (() => { });
  const core = loadCore({ srcDir: opts.srcDir, srcHtml: opts.srcHtml, worldJson: opts.worldJson, extra: require('./prelude') });
  const t0 = Date.now();
  core.run(`(() => { const w = tidyOverlaps(genOverworld()); placeProfNodes(w); G.world = w; G.worldMons = w.spawns.map(sp => spawnMonster(sp, w)); SRV.world = SRV.newInst('w', w, G.worldMons); })()`);
  const SRV = core.run('SRV');
  // a saved spot that something now stands on is moved to the nearest open ground (town if none); same as the browser
  const safePos = core.run('safeLoginPos');
  log(`game world ready in ${Date.now() - t0} ms: ${core.run('G.world.spawns.length')} monsters`);
  // the Trial Tower's weekly leaderboard: kept in a file (opts.towerFile); prizes go to the account's inbox (opts.prize)
  if (opts.prize) SRV.prizeHook = (account, charName, gold, text) => opts.prize(account, charName, gold, text);
  if (opts.towerFile) { try { if (fs.existsSync(opts.towerFile)) SRV.boardLoad(JSON.parse(fs.readFileSync(opts.towerFile, 'utf8'))); } catch (e) { log('Trial Tower leaderboard could not be read: ' + e.message); } }
  try { SRV.boardRoll(); } catch (e) { log('Trial Tower leaderboard: ' + e.message); }
  const saveBoard = () => {
    if (!opts.towerFile || !SRV.boardDirty) return; SRV.boardDirty = false;
    try { const tmp = opts.towerFile + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(SRV.board)); fs.renameSync(tmp, opts.towerFile); } catch (e) { SRV.boardDirty = true; log('Trial Tower leaderboard could not be saved: ' + e.message); }
  };
  // the Weekend Faire's scoreboard and the prizes still to give (opts.faireFile)
  if (opts.faireFile) { try { if (fs.existsSync(opts.faireFile)) SRV.fboardLoad(JSON.parse(fs.readFileSync(opts.faireFile, 'utf8'))); } catch (e) { log('Weekend Faire scoreboard could not be read: ' + e.message); } }
  const saveFaire = () => {
    if (!opts.faireFile || !SRV.fboardDirty) return; SRV.fboardDirty = false;
    try { const tmp = opts.faireFile + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(SRV.fboard)); fs.renameSync(tmp, opts.faireFile); } catch (e) { SRV.fboardDirty = true; log('Weekend Faire scoreboard could not be saved: ' + e.message); }
  };
  // the Arena's weekly ladders and the prizes still to give (opts.arenaFile)
  if (opts.arenaFile && typeof SRV.arenaLoad === 'function') { try { if (fs.existsSync(opts.arenaFile)) SRV.arenaLoad(JSON.parse(fs.readFileSync(opts.arenaFile, 'utf8'))); } catch (e) { log('Arena ladders could not be read: ' + e.message); } }
  const saveArena = () => {
    if (!opts.arenaFile || !SRV.arenaDirty) return; SRV.arenaDirty = false;
    try { const tmp = opts.arenaFile + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(SRV.arena)); fs.renameSync(tmp, opts.arenaFile); } catch (e) { SRV.arenaDirty = true; log('Arena ladders could not be saved: ' + e.message); }
  };
  saveBoard();
  // the guilds and their halls (opts.guildFile)
  if (opts.guildFile && typeof SRV.gLoad === 'function') { try { if (fs.existsSync(opts.guildFile)) SRV.gLoad(JSON.parse(fs.readFileSync(opts.guildFile, 'utf8'))); } catch (e) { log('Guilds could not be read: ' + e.message); } }
  const saveGuilds = () => {
    if (!opts.guildFile || !SRV.gdbDirty) return; SRV.gdbDirty = false;
    try { const tmp = opts.guildFile + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(SRV.gdb)); fs.renameSync(tmp, opts.guildFile); } catch (e) { SRV.gdbDirty = true; log('Guilds could not be saved: ' + e.message); }
  };
  // the Trading Post: orders, listings and collection boxes (opts.tradeFile)
  if (opts.tradeFile && typeof SRV.tpLoad === 'function') { try { if (fs.existsSync(opts.tradeFile)) SRV.tpLoad(JSON.parse(fs.readFileSync(opts.tradeFile, 'utf8'))); } catch (e) { log('Trading Post could not be read: ' + e.message); } }
  const saveTrade = () => {
    if (!opts.tradeFile || !SRV.tpDirty) return; SRV.tpDirty = false;
    try { const tmp = opts.tradeFile + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(SRV.tp)); fs.renameSync(tmp, opts.tradeFile); } catch (e) { SRV.tpDirty = true; log('Trading Post could not be saved: ' + e.message); }
  };
  const boardTimer = setInterval(() => { saveBoard(); saveFaire(); saveArena(); saveGuilds(); saveTrade(); }, 5000);

  const WebSocketServer = opts.WebSocketServer || require(WS_DIR).WebSocketServer; // (the main server passes its own)
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const conns = new Map(); // session key -> { ws, s }
  let seq = 0;

  // who may join with which character: opts.join(msg) -> { key, char } or { err }. The dev server accepts the
  // character the browser sends; the real server will load it from the account on the server instead.
  wss.on('connection', (ws, req) => {
    let me = null, msgs = 0, msgT = Date.now();
    ws.on('message', (buf) => {
      // flood guard: at most 60 messages per second
      const now = Date.now(); if (now - msgT > 1000) { msgT = now; msgs = 0; } if (++msgs > 60) return;
      let m; try { m = JSON.parse(String(buf)); } catch (e) { return; }
      if (!m || typeof m !== 'object') return;
      if (!me) {
        if (m.t !== 'join') return;
        const j = opts.join(m); if (!j || j.err) { ws.send(JSON.stringify({ t: 'err', err: (j && j.err) || 'Could not join.' })); ws.close(); return; }
        if (conns.has(j.key)) { const old = conns.get(j.key); try { old.ws.send(JSON.stringify({ t: 'err', err: 'You are playing this account somewhere else now.', elsewhere: true })); old.ws.close(); } catch (e) { } try { if (opts.save) opts.save(old.key, old.account, SRV.saveOf(old.s)); } catch (e) { } SRV.removePlayer(j.key); conns.delete(j.key); } // logged in again elsewhere
        let s;
        try { const pos = (j.char.pos && safePos(j.char.pos)) || core.run('G.world.spawnPoint'); s = SRV.addPlayer(j.key, j.char, SRV.world, pos.x, pos.y, j.stash); s.ip = String((req && req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, ''); }
        catch (e) { log('join failed: ' + e.message); ws.send(JSON.stringify({ t: 'err', err: 'Could not join.' })); ws.close(); return; }
        me = { ws, s, key: j.key, account: j.account || j.key, id: ++seq };
        conns.set(j.key, me);
        ws.send(JSON.stringify({ t: 'joined', name: s.p.name, tick: TICK }));
        log(`${s.p.name} joined (${conns.size} online)`);
        return;
      }
      if (m.t === 'in' && Array.isArray(m.a)) { const s = me.s; for (const a of m.a.slice(0, 20)) if (s.inputs.length < 120) s.inputs.push(a); if (Number.isFinite(m.q)) s.lastSeq = m.q; }
    });
    ws.on('close', () => {
      if (me && conns.get(me.key) === me) {
        conns.delete(me.key);
        try { if (opts.save) opts.save(me.key, me.account, SRV.saveOf(me.s)); } catch (e) { log('save on leave failed: ' + e.message); } // saved as it is now, before leaving
        SRV.removePlayer(me.key); log(`${me.s.p.name} left (${conns.size} online)`);
      }
    });
    ws.on('error', () => { });
  });

  // the clock: 20 ticks per second, catching up after a slow one (never more than 3 at once)
  let next = Date.now() + TICK * 1000, stats = { n: 0, ms: 0, worst: 0 };
  const loop = () => {
    const now = Date.now(); let n = 0;
    while (now >= next && n < 3) {
      const a = process.hrtime.bigint();
      try { SRV.tick(TICK); } catch (e) { log('tick error: ' + (e && e.stack || e)); }
      // the Trading Post changed: the players who changed it are saved at once, then its file
      if (SRV.tpFlush && SRV.tpFlush.size) { for (const s of SRV.tpFlush) { const c = conns.get(s.key); if (c && c.s === s) { try { if (opts.save) opts.save(c.key, c.account, SRV.saveOf(c.s)); } catch (e) { log('save failed for ' + c.key + ': ' + e.message); } } } SRV.tpFlush.clear(); saveTrade(); }
      for (const c of conns.values()) {
        if (c.ws.readyState !== 1) continue;
        if (c.ws.bufferedAmount > 512 * 1024) continue; // a slow connection: skip a snapshot rather than pile them up
        try { c.ws.send(JSON.stringify(SRV.snap(c.s))); } catch (e) { log('snapshot error: ' + (e && e.stack || e)); }
      }
      const ms = Number(process.hrtime.bigint() - a) / 1e6; stats.n++; stats.ms += ms; stats.worst = Math.max(stats.worst, ms);
      next += TICK * 1000; n++;
    }
    if (now - next > 1000) next = now + TICK * 1000; // far behind (e.g. the machine slept): start fresh
    timer = setTimeout(loop, Math.max(1, next - Date.now()));
  };
  let timer = setTimeout(loop, TICK * 1000);
  // every 30 seconds: everyone online is saved into their account; staff gifts waiting there are given
  const saveAll = () => { for (const c of conns.values()) { try { if (opts.save) opts.save(c.key, c.account, SRV.saveOf(c.s)); if (opts.gifts) { const g = opts.gifts(c.account, c.s.p.name); if (g && g.length) SRV.giveGifts(c.s, g); } } catch (e) { log('save failed for ' + c.key + ': ' + e.message); } } };
  const saveTimer = setInterval(saveAll, 30000);

  return {
    core, SRV, conns, wss, stats,
    // hand a WebSocket upgrade for /play to the game
    upgrade(req, sock, head) { wss.handleUpgrade(req, sock, head, ws => wss.emit('connection', ws, req)); },
    saveAll,
    stop() { clearTimeout(timer); clearInterval(saveTimer); clearInterval(boardTimer); saveAll(); saveBoard(); saveFaire(); saveArena(); saveGuilds(); saveTrade(); for (const c of conns.values()) try { c.ws.close(); } catch (e) { } wss.close(); },
  };
}
module.exports = { startGameServer, TICK };
