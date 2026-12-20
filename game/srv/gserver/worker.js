// ===== One game version, run on its own thread (a worker) =====
// The main server (host.js) keeps the network: the WebSocket connections, accounts and saves. This worker builds the
// world of ONE game version and runs it 20 times per second. A new game version is built in a second worker while
// this one keeps running; at the switch the players (and the open world's state) move over without anyone
// disconnecting. Players in the middle of a run (a dungeon, the Trial Tower, a Faire game) finish it here first.
// Messages: see host.js. Everything sent is plain data.
'use strict';
const { parentPort, workerData } = require('worker_threads');
const fs = require('fs');
const { loadCore } = require('./core');
const TICK = 0.05;
const W = workerData || {};
const post = m => parentPort.postMessage(m);
const log = m => post({ t: 'log', m: '[v' + (W.ver || '?') + '] ' + m });

const t0 = Date.now();
const core = loadCore({ srcHtml: W.srcHtml, worldJson: W.worldJson, extra: require('./prelude') });
core.run(`(() => { const w = tidyOverlaps(genOverworld()); placeProfNodes(w); G.world = w; G.worldMons = w.spawns.map(sp => spawnMonster(sp, w)); SRV.world = SRV.newInst('w', w, G.worldMons); })()`);
const SRV = core.run('SRV'), safePos = core.run('safeLoginPos');
SRV.prizeHook = (account, charName, gold, text) => post({ t: 'prize', account, charName, gold, text });

// ----- the files the game server keeps (weekly boards, the Faire, the community goal) -----
const BOARDS = [
  ['towerFile', 'board', 'boardLoad', 'boardDirty', 'Trial Tower leaderboard'],
  ['faireFile', 'fboard', 'fboardLoad', 'fboardDirty', 'Weekend Faire scoreboard'],
  ['goalFile', 'goal', 'goalLoad', 'goalDirty', 'community goal'],
  ['arenaFile', 'arena', 'arenaLoad', 'arenaDirty', 'Arena ladders'],
  ['guildFile', 'gdb', 'gLoad', 'gdbDirty', 'guilds and their halls'],
  ['tradeFile', 'tp', 'tpLoad', 'tpDirty', 'Trading Post'],
  ['musterFile', 'mb', 'mbLoad', 'mbDirty', 'Party Finder notices'],
];
// (the Party Finder's notices are kept in the same folder as the Trading Post's file)
if (W.tradeFile && !W.musterFile) W.musterFile = require('path').join(require('path').dirname(W.tradeFile), 'partyfinder.json');
let boardsOn = true;
function loadBoards() {
  for (const [f, k, load, , name] of BOARDS) {
    if (!W[f] || typeof SRV[load] !== 'function') continue;
    try { if (fs.existsSync(W[f])) SRV[load](JSON.parse(fs.readFileSync(W[f], 'utf8'))); } catch (e) { log(name + ' could not be read: ' + e.message); }
  }
}
function saveBoards(force) {
  if (!boardsOn) return;
  for (const [f, k, , dirty, name] of BOARDS) {
    if (!W[f] || SRV[k] === undefined || !(force || SRV[dirty])) continue;
    SRV[dirty] = false;
    try { const tmp = W[f] + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(SRV[k])); fs.renameSync(tmp, W[f]); } catch (e) { SRV[dirty] = true; log(name + ' could not be saved: ' + e.message); }
  }
}
loadBoards();
// a version that waits to take over (standby) runs nothing and writes nothing until then
let started = false, emptySent = false;
function start() {
  if (started) return; started = true;
  try { SRV.boardRoll(); } catch (e) { log('Trial Tower leaderboard: ' + e.message); }
  saveBoards(); setTimeout(loop, TICK * 1000);
}

// ----- players -----
const conns = new Map(); // connection id (from the host) -> { id, key, account, s, slow }
const byKey = new Map(); // session key -> connection id
const saveMsg = (c, left) => ({ t: 'save', id: c.id, key: c.key, account: c.account, name: c.s.p.name, data: SRV.saveOf(c.s), live: typeof SRV.liveOf === 'function' ? SRV.liveOf(c.s) : null, left: !!left });
function drop(c, left) {
  try { post(saveMsg(c, left)); } catch (e) { log('save failed for ' + c.key + ': ' + e.message); }
  SRV.removePlayer(c.key); conns.delete(c.id); if (byKey.get(c.key) === c.id) byKey.delete(c.key);
}
// join: a character from the account (and, when moving here from another version or coming back within a minute,
// how the player stood: health, buffs, cooldowns, the Faire grounds...)
function join(m) {
  const old = byKey.has(m.key) && conns.get(byKey.get(m.key));
  if (old) { post({ t: 'kick', id: old.id, err: 'You are playing this account somewhere else now.', elsewhere: true }); drop(old, true); } // logged in again elsewhere
  let s;
  try {
    const pos = (m.char.pos && safePos(m.char.pos)) || core.run('G.world.spawnPoint');
    s = SRV.addPlayer(m.key, m.char, SRV.world, pos.x, pos.y, m.stash); s.ip = typeof m.ip === 'string' ? m.ip.slice(0, 64) : ''; // (the internet address: the Arena gives no rating between players on the same one)
    if (m.live && typeof SRV.liveApply === 'function') { try { SRV.liveApply(s, m.live); } catch (e) { log('could not restore how ' + m.char.name + ' stood: ' + e.message); } }
  } catch (e) { log('join failed: ' + e.message); post({ t: 'jerr', id: m.id, err: 'Could not join.' }); return null; }
  const c = { id: m.id, key: m.key, account: m.account || m.key, s, slow: false };
  conns.set(c.id, c); byKey.set(c.key, c.id);
  post({ t: 'joined', id: c.id, key: c.key, name: s.p.name, tick: TICK, quiet: !!m.quiet });
  return c;
}
function input(c, str) {
  let m; try { m = JSON.parse(str); } catch (e) { return; }
  if (!m || m.t !== 'in' || !Array.isArray(m.a)) return;
  const s = c.s; for (const a of m.a.slice(0, 20)) if (s.inputs.length < 120) s.inputs.push(a); if (Number.isFinite(m.q)) s.lastSeq = m.q;
}

// ----- retiring: a newer version has taken over; who is in the open world (or on the Faire grounds) moves now, the
// rest when their run ends. This worker then writes no shared files and holds no weekly prizes or world events. -----
let retiring = false;
const inShared = s => s.inst === SRV.world || (SRV.faire && s.inst === SRV.faire.inst);
function moveItem(c) {
  const it = { id: c.id, key: c.key, account: c.account, data: SRV.saveOf(c.s), live: SRV.liveOf(c.s) };
  SRV.removePlayer(c.key); conns.delete(c.id); byKey.delete(c.key); return it;
}
function retire() {
  if (SRV.hasWev && SRV.wev) return post({ t: 'busy', why: 'world event' }); // never in the middle of a world event
  SRV.tpOff = true; // (the Trading Post closes here first: the new version opens it with the file saved just now)
  saveBoards(true); boardsOn = false; retiring = true;
  SRV.boardRoll = function () { }; if (SRV.faireCloseWeekend) SRV.faireCloseWeekend = function () { };
  SRV.hasWev = false; SRV.hasGoal = false;
  // what the players here still do for the weekly boards is sent on to the new version
  for (const fn of ['boardRecord', 'faireRecord']) { if (typeof SRV[fn] === 'function') SRV[fn] = function (s, a, b) { post({ t: 'fwd', fn, s: { key: s.key, name: s.p.name, cls: s.p.cls }, a: [a, b] }); }; }
  const moved = []; for (const c of [...conns.values()]) if (inShared(c.s)) moved.push(moveItem(c));
  const keys = { wevWarnKey: SRV.wevWarnKey || '', wevLastKey: SRV.wevLastKey || '', faireWarned: SRV.faire ? SRV.faire.warned || '' : '' };
  post({ t: 'retired', moved, keys, world: typeof SRV.worldStateOf === 'function' ? SRV.worldStateOf() : null, left: conns.size });
  if (!conns.size) { emptySent = true; post({ t: 'empty' }); }
}

parentPort.on('message', m => {
  if (!m || typeof m !== 'object') return;
  try {
    if (m.t === 'join') join(m);
    else if (m.t === 'in') { const c = conns.get(m.id); if (c) input(c, m.d); }
    else if (m.t === 'close') { const c = conns.get(m.id); if (c) drop(c, true); if (retiring && !conns.size && !emptySent) { emptySent = true; post({ t: 'empty' }); } }
    else if (m.t === 'start') start();
    else if (m.t === 'slow') { const c = conns.get(m.id); if (c) c.slow = !!m.v; }
    else if (m.t === 'gifts') { const c = conns.get(m.id); if (c && Array.isArray(m.list) && m.list.length) SRV.giveGifts(c.s, m.list); }
    else if (m.t === 'bonus') { const B = core.run('typeof SRV_BONUS !== "undefined" ? SRV_BONUS : null'); if (B && m.b) { B.xp = m.b.xp | 0; B.drop = m.b.drop | 0; B.gold = m.b.gold | 0; B.end = m.b.left > 0 ? Date.now() + m.b.left : 0; } }
    else if (m.t === 'saveAll') { for (const c of conns.values()) post(saveMsg(c, false)); saveBoards(); post({ t: 'savedAll', n: conns.size }); }
    else if (m.t === 'retire') retire();
    else if (m.t === 'adopt') { // players (and the world's state) from the version before this one
      if (m.boards) loadBoards();
      if (m.first) { // taking over: the clocks of the weekly things first (quietly: nobody is here yet), as they stood
        const K = m.keys || {}; if (K.wevWarnKey) SRV.wevWarnKey = K.wevWarnKey; if (K.wevLastKey) SRV.wevLastKey = K.wevLastKey;
        try { if (SRV.hasFaire) { SRV.faireTick(); if (K.faireWarned) SRV.faire.warned = K.faireWarned; } if (SRV.hasGoal) SRV.goalTick(); } catch (e) { log('take over: ' + e.message); }
        start();
      }
      for (const it of m.list || []) { const c = join({ id: it.id, key: it.key, account: it.account, char: it.data && it.data.char, stash: it.data && it.data.stash, live: it.live, quiet: true }); if (!c) post({ t: 'kick', id: it.id, err: 'Could not move you to the new version: please log in again.' }); }
      if (m.world && typeof SRV.worldStateApply === 'function') { try { if (!SRV.worldStateApply(m.world)) log('the open world is new in this version: it starts fresh'); } catch (e) { log('world state not taken over: ' + e.message); } }
      if (typeof SRV.liveTargets === 'function') SRV.liveTargets();
      post({ t: 'adopted', n: (m.list || []).length });
    }
    else if (m.t === 'fwd') { // a weekly board entry made in the older version
      if (typeof SRV[m.fn] === 'function' && (m.fn === 'boardRecord' || m.fn === 'faireRecord') && m.s) SRV[m.fn]({ key: m.s.key, p: { name: m.s.name, cls: m.s.cls } }, m.a[0], m.a[1]);
    }
    else if (m.t === 'stop') { for (const c of [...conns.values()]) drop(c, true); saveBoards(true); post({ t: 'stopped' }); }
    else if (m.t === 'eval' && W.dev) post({ t: 'evalr', r: (() => { try { return JSON.stringify(core.run(m.code)); } catch (e) { return JSON.stringify(String(e)); } })(), n: m.n });
  } catch (e) { log('message ' + m.t + ' failed: ' + (e && e.stack || e)); }
});

// ----- the clock: 20 ticks per second, catching up after a slow one (never more than 3 at once) -----
let next = 0; const stats = { n: 0, ms: 0, worst: 0 };
function loop() {
  const now = Date.now(); let n = 0; if (!next) next = now;
  while (now >= next && n < 3) {
    const a = process.hrtime.bigint();
    try { SRV.tick(TICK); } catch (e) { log('tick error: ' + (e && e.stack || e)); }
    // the Trading Post changed: the players who changed it are saved at once, then its file
    if (SRV.tpFlush && SRV.tpFlush.size) { for (const s of SRV.tpFlush) { const c = conns.get(byKey.get(s.key)); if (c && c.s === s) { try { post(saveMsg(c, false)); } catch (e) { log('save failed for ' + c.key + ': ' + e.message); } } } SRV.tpFlush.clear(); saveBoards(); }
    const out = [];
    for (const c of conns.values()) {
      if (c.slow) continue; // a slow connection: skip a snapshot rather than pile them up
      try { out.push([c.id, JSON.stringify(SRV.snap(c.s))]); } catch (e) { log('snapshot error: ' + (e && e.stack || e)); }
    }
    if (out.length) post({ t: 'snaps', l: out });
    // retiring: whoever is back in the open world (their run has ended) moves to the new version
    if (retiring) { const mv = []; for (const c of [...conns.values()]) if (inShared(c.s)) mv.push(moveItem(c)); if (mv.length) post({ t: 'move', list: mv }); if (!conns.size && !emptySent) { emptySent = true; post({ t: 'empty' }); } }
    const ms = Number(process.hrtime.bigint() - a) / 1e6; stats.n++; stats.ms += ms; stats.worst = Math.max(stats.worst, ms);
    next += TICK * 1000; n++;
  }
  if (now - next > 1000) next = now + TICK * 1000; // far behind (e.g. the machine slept): start fresh
  setTimeout(loop, Math.max(1, next - Date.now()));
}
if (!W.standby) start();
setInterval(() => { if (started) saveBoards(); }, 5000);
setInterval(() => { if (stats.n) { post({ t: 'stats', n: stats.n, ms: stats.ms, worst: stats.worst, online: conns.size }); stats.n = 0; stats.ms = 0; stats.worst = 0; } }, 60000);
post({ t: 'ready', ms: Date.now() - t0, monsters: core.run('G.world.spawns.length'), ver: W.ver || 0 });
