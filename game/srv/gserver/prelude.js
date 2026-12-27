// ===== Runs inside the game's own scope on the server (appended after the game code) =====
// Turns the one-player browser game into a many-player simulation: every player has a session holding the things that
// are "yours" in the browser (P_, keys held, mouse, current zone); withPlayer() switches to a session while that player
// acts. Instances are maps (the open world, each dungeon run) with their own monsters, projectiles and telegraphs.
module.exports = String.raw`
var SRV = { sessions: new Map(), ses: null, inst: null, insts: new Map(), events: null, tagMark: null };
// --- what players see and hear is not drawn here: it is collected per map and sent to the players who can see it ---
// effects, particles and floating texts go into the map's lists (G.effects / G.parts / G.texts) as in the browser; a
// floating text made while a player acts (their damage numbers, "Not enough mana") is only for that player
{ const ft0 = ftext; ftext = function (x, y, text, col, size, z) { ft0(x, y, text, col, size, z); const t = G.texts[G.texts.length - 1]; if (t && SRV.ses && SRV.phase === 'p') t.ses = SRV.ses; }; }
sfx = function (name, vol, x, y) { const I = SRV.inst; if (!I || !name) return; if (x === undefined && P_) { x = P_.x; y = P_.y; } if (I.sounds.length < 60) I.sounds.push([name, vol === undefined ? 1 : vol, x, y, SRV.phase === 'p' && x === undefined ? SRV.ses : null]); };
banner = function (title, sub, col) { if (SRV.ses) SRV.ses.out.push(['banner', String(title), String(sub || ''), col || '']); };
if (typeof Music !== 'undefined') Music.play = function () { };
saveGame = function () { if (SRV.ses) SRV.ses.dirty = true; };
log = function (msg, col) { if (SRV.ses) { const q = SRV.ses.out; if (q.length < 200) q.push(['log', String(msg), col || '']); } };
for (const k of Object.keys(UI)) if (typeof UI[k] === 'function') UI[k] = function () { };
SETTINGS.moveMode = 'wasd'; SETTINGS.dmgNums = true; SETTINGS.bots = false; // (damage numbers: made here, each sent only to the player it is about; the player's own setting hides them)
G.mode = 'play';
SRV.kills = 0; SRV.deaths = 0;
{ const k0 = killMonster; killMonster = function (m) { SRV.kills++; m.lootOwner = P_; return k0(m); }; const d0 = playerDie; playerDie = function () { SRV.deaths++; return d0(); }; }
// --- sessions: switching who "you" are ---
SRV.enterSes = function (s) {
  const o = SRV.ses; if (o === s) return;
  if (o) { o.curZone = G.curZone; o.safe = G.safe; o.lootSrc = G.lootSrc; }
  SRV.ses = s;
  if (!s) return;
  { P_ = s.p; G.move = s.move; G.mouse = s.mouse; G.curZone = s.curZone; G.safe = s.safe; G.save = s.save; G.lootSrc = s.lootSrc || null; G.autoLoot = null; }
};
withPlayer = function (p, fn) {
  if (!p || p === P_ || !p._ses) return fn();
  const was = SRV.ses; SRV.enterSes(p._ses);
  try { return fn(); } finally { SRV.enterSes(was); }
};
simPlayers = function () { return SRV.inst ? SRV.inst.players : (P_ ? [P_] : []); };
// the player a monster is dealing with: the one it has most threat on (alive, near), otherwise the nearest one
monFocus = function (m) {
  const I = SRV.inst; if (!I || !I.players.length) return P_;
  let best = null, bv = -1;
  if (m.threat) for (const [who, v] of m.threat) if (who.isPlayer && who._ses && who._ses.inst === I && !who.dead && v > bv && Math.hypot(who.x - m.x, who.y - m.y) < 25) { best = who; bv = v; }
  if (best) return best;
  let bd = Infinity; const L = I.pgrid ? SRV.near(m.x, m.y, SRV._n) : I.players;
  for (const q of L) { if (q.dead) continue; const d = (q.x - m.x) * (q.x - m.x) + (q.y - m.y) * (q.y - m.y); if (d < bd) { bd = d; best = q; } }
  if (best && bd < SRV.PG * SRV.PG) return best; // (the grid is exact within 40 tiles; further away, look at everyone)
  for (const q of I.players) { if (q.dead) continue; const d = (q.x - m.x) * (q.x - m.x) + (q.y - m.y) * (q.y - m.y); if (d < bd) { bd = d; best = q; } } // nobody near: the nearest anywhere
  return best || I.players[0];
};
// where the players of the instance are: a grid of 40-tile cells, rebuilt every tick (monsters wake within 40 tiles)
SRV.PG = 40;
SRV.buildGrid = function (I) {
  const g = I.pgrid || (I.pgrid = new Map()); g.clear();
  for (const q of I.players) { const k = Math.floor(q.x / SRV.PG) * 4096 + Math.floor(q.y / SRV.PG); let L = g.get(k); if (!L) g.set(k, L = []); L.push(q); }
};
// players in the cells around (x, y): everyone within 40 tiles is among them
SRV.near = function (x, y, out) {
  const I = SRV.inst, g = I.pgrid, cx = Math.floor(x / SRV.PG), cy = Math.floor(y / SRV.PG); out.length = 0;
  for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) { const L = g.get((cx + ox) * 4096 + cy + oy); if (L) for (const q of L) out.push(q); }
  return out;
};
SRV._n = [];
nearPlayer = function (x, y, r2, players) {
  if (!SRV.inst || !SRV.inst.pgrid || r2 > SRV.PG * SRV.PG) return players.some(q => dist2(x, y, q.x, q.y) < r2);
  for (const q of SRV.near(x, y, SRV._n)) if (dist2(x, y, q.x, q.y) < r2) return true;
  return false;
};
// the other players a monster can also turn on (co-op targets in the browser game): those near it
coopMatesOf = function (q, m) { if (!SRV.inst) return null; const o = SRV.near(m.x, m.y, []).filter(x => x !== q); return o.length ? o : null; };
COOP.mates = function () { const I = SRV.inst; return I ? I.players.filter(x => x !== P_) : []; };
COOP.isHost = function () { return false; }; COOP.following = function () { return false; }; COOP.host = function () { return null; };
COOP.onTele = function () { }; COOP.onBarrage = function () { }; COOP.onKill = function () { }; // telegraphs are shared by everyone on the map already
// a monster hits another player than the one it was updated as
COOP.hitPeer = function (r, dmg, m) { withPlayer(r, () => hurtPlayer(dmg, m)); };
NET.on = false; NET.bots = []; NET.partyNear = function () { return 0; };
// monsters pushed apart: the same pairs in the same order as the browser's loop, but only pairs that can touch (a grid of
// 3-tile cells: the widest pair, two bosses, touches below 3 tiles)
separateMonsters = function (act, map) {
  const C = 3, grid = new Map();
  for (let i = 0; i < act.length; i++) { const a = act[i], k = Math.floor(a.x / C) * 65536 + Math.floor(a.y / C); let L = grid.get(k); if (!L) grid.set(k, L = []); L.push(i); }
  const cand = [];
  for (let i = 0; i < act.length; i++) {
    const a = act[i], cx = Math.floor(a.x / C), cy = Math.floor(a.y / C); cand.length = 0;
    for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) { const L = grid.get((cx + ox) * 65536 + cy + oy); if (L) for (const j of L) if (j > i) cand.push(j); }
    if (cand.length > 1) cand.sort((x, y) => x - y);
    for (const j of cand) sepPair(a, act[j], map);
  }
};
// --- instances ---
SRV.newInst = function (id, map, monsters) {
  const I = { id, map, monsters, players: [], projs: [], teles: [], drops: [], effects: [], zonesFx: [], timers: [], parts: [], texts: [], sounds: [] };
  SRV.insts.set(id, I); return I;
};
SRV.enterInst = function (I) {
  SRV.inst = I;
  G.map = I.map; G.monsters = I.monsters; G.projs = I.projs; G.teles = I.teles; G.drops = I.drops; G.effects = I.effects; G.zonesFx = I.zonesFx; G.timers = I.timers; G.parts = I.parts; G.texts = I.texts;
};
// tag things a player just made (shots, ground zones, delayed hits) with that player, so they act as them later
SRV.mark = function () { return [G.projs.length, G.teles.length, G.zonesFx.length, G.timers.length, G.drops.slice()]; };
SRV.tag = function (mk, p) {
  for (let i = mk[0]; i < G.projs.length; i++) { const x = G.projs[i]; if (!x.owner && !x.enemy) x.owner = p; }
  for (let i = mk[1]; i < G.teles.length; i++) { const x = G.teles[i]; if (!x.owner && x.player) x.owner = p; }
  for (let i = mk[2]; i < G.zonesFx.length; i++) { const x = G.zonesFx[i]; if (!x.owner) x.owner = p; }
  for (let i = mk[3]; i < G.timers.length; i++) { const x = G.timers[i]; if (!x.owner) x.owner = p; }
  for (const x of G.drops) if (!x.dOwner && !mk[4].includes(x)) x.dOwner = p.name; // (a full bag: it lies at their feet, for them)
};
SRV.addPlayer = function (key, c, I, x, y, stash) {
  const s = { key, p: null, move: {}, mouse: { x: 0, y: 0, down: false, wx: 0, wy: 0 }, curZone: -99, safe: false, inst: null, out: [], dirty: false, inputs: [], outfits: new Map(), lastSeq: 0, lootSrc: null, lastChar: '',
    save: { v: 1, chars: [], stash: Array.isArray(stash) && stash.length === STASH_SIZE ? stash : new Array(STASH_SIZE).fill(null) } };
  const was = SRV.ses; SRV.ses = s; P_ = null;
  try { s.p = makePlayer(c); } finally { SRV.ses = was; if (was) P_ = was.p; }
  // the same tidy-up the game does on logging in: stacks over their size split, and extra sockets from older versions
  // of the game come off (gems in them go back to the bag or bank)
  normalizeStacks(s.p.bag); normalizeStacks(s.save.stash);
  for (const it of [...Object.values(s.p.equip), ...s.p.bag, ...s.save.stash]) fixSockets(it, s.p.bag, s.save.stash);
  if (s.p._gearMsg) { delete s.p._gearMsg; s.dirty = true; } // (Grimpyre 2.0: no message about Grimpyre's old gear switch-over)
  if (s.p._profMsg) { delete s.p._profMsg; s.dirty = true; s.out.push(['log', PROF_SWITCH_MSG, '#e8c470']); }
  if (s.p._bagMsg) { const m = s.p._bagMsg; delete s.p._bagMsg; s.dirty = true; s.out.push(['log', bagMsg(m), '#e8c470']); }
  s.p._ses = s; s.p.coopP = true; s.p.lvl = s.p.level; s.p.name = c.name;
  SRV.sessions.set(key, s); SRV.joinInst(s, I, x, y);
  return s;
};
// leaving a map: off its player list, and no longer someone its monsters can fight (they forget the player)
SRV.leaveInst = function (s) {
  const I = s.inst; if (!I) return;
  const L = I.players, k = L.indexOf(s.p); if (k >= 0) L.splice(k, 1);
  for (const m of I.monsters) if (m.threat && m.threat.has(s.p)) { m.threat.delete(s.p); if (m.lastHit === s.p) m.lastHit = null; }
  s.p.m = null; s.inst = null;
};
SRV.joinInst = function (s, I, x, y) {
  SRV.leaveInst(s);
  s.inst = I; I.players.push(s.p); s.p.x = x; s.p.y = y; s.p.target = null; s.p.path = null; s.p.m = null;
};
SRV.removePlayer = function (key) { const s = SRV.sessions.get(key); if (!s) return; s.sessionGone = true; const T = SRV.tradeOf(s); if (T) SRV.tradeEnd(T, s.p.name + ' left — trade cancelled.'); SRV.leaveInst(s); SRV.sessions.delete(key); if (SRV.ses === s) SRV.ses = null; };
// one server tick: the clock moves once, then every instance with players in it
SRV.tk = 0;
SRV.tick = function (dt) { SRV.tk++; G.time += dt; for (const I of [...SRV.insts.values()]) SRV.tickInst(I, dt); SRV.enterSes(null); SRV.trades.forEach(SRV.tradeCheck); if (SRV.tk % 20 === 0) { SRV.closeEmptyRuns(); SRV.boardRoll(); if (SRV.hasFaire) SRV.faireTick(); if (SRV.hasWev) SRV.wevTick(); if (SRV.hasGoal) SRV.goalTick(); if (SRV.hasArena) SRV.arenaTick(); if (SRV.hasHall) SRV.ghTick(); } };
// one instance: each player acts as themself, then the shared map moves on
SRV.tickInst = function (I, dt) {
  if (!I.players.length) return;
  SRV.enterInst(I);
  // what is shown this tick: only new things (the browsers make them move and fade themselves)
  I.parts.length = 0; I.texts.length = 0; I.effects.length = 0; I.sounds.length = 0;
  SRV.phase = 'p';
  for (const p of I.players.slice()) {
    const s = p._ses; SRV.enterSes(s);
    const mk = SRV.mark();
    try {
      if (s.ai) s.ai(dt);
      for (const a of s.inputs.splice(0, 40)) { if (typeof a === 'function') a(); else SRV.input(s, a); } s.inputs.length = 0; // (at most 40 per tick; flooding is dropped)
      if (s.inst !== I) continue; // (they just went to another map, e.g. into a dungeon or the tower: they act there from the next tick)
      updatePlayer(dt); updateAutoLoot(dt);
      if (p.lootTarget) { const m = p.lootTarget; if (!m.loot || !m.loot.length) p.lootTarget = null; }
    } finally { SRV.tag(mk, p); }
    p.lvl = p.level; p.m = NET.mapKey();
  }
  if (!I.players.length) { SRV.phase = null; return; } // (everyone left this map during their turn, e.g. into a dungeon)
  SRV.enterSes(I.players[0]._ses);
  SRV.buildGrid(I);
  SRV.phase = 'm';
  updateGroupScale(dt);
  updateMapSim(dt);
  SRV.phase = null;
  if (I.tower && !I.tower.cleared) SRV.towerCheck(I);
  if (I.delve) dvTick(I.map, I.players, dt, true); // (Grimpyre 2.0: the Delving's clock and challenges)
  if (I.fg && !I.fg.done) SRV.fgameTick(I);
};

{ const ag0 = ageCosmetics; ageCosmetics = function (dt) { if (!SRV.inst) return ag0(dt); }; } // (on a server map the lists hold only this tick's new things; the browsers age them)
// respawning (in the browser: every chasing monster goes home) only sends home the monsters fighting this player
{ const rs0 = respawn; respawn = function () {
  if (!SRV.inst) return rs0();
  const me = P_, keep = G.monsters.filter(m => m.state === 'chase' && !(m.threat && m.threat.has(me)) && SRV.inst.players.some(q => q !== me && !q.dead && Math.hypot(q.x - m.x, q.y - m.y) < 25));
  rs0(); for (const m of keep) m.state = 'chase';
  for (const m of G.monsters) if (m.threat) m.threat.delete(me);
}; }

// ----- each player's own wares at a merchant -----
shopOf = function (o) { const s = SRV.ses; if (!s) return o; s.shops = s.shops || new Map(); let v = s.shops.get(o); if (!v) { v = Object.create(o); v.stock = null; s.shops.set(o, v); } s.shopOpen = o; return v; };
// ----- travelling only ends the fights of the one who travels -----
{ const tr0 = travelTo; travelTo = function (id) {
  if (!SRV.inst) return tr0(id);
  const me = P_, keep = G.monsters.filter(m => m.state === 'chase' && !(m.threat && m.threat.has(me)));
  tr0(id); for (const m of keep) m.state = 'chase'; for (const m of G.monsters) if (m.threat) m.threat.delete(me);
}; }
// ----- a chest's loot is for the one who opened it -----
{ const oc0 = openChest, ow0 = openWorldChest;
  openChest = function (o) { const had = o.loot && o.loot.length; const r = oc0(o); if (!had && o.loot && o.loot.length) o.lootOwner = P_; return r; };
  openWorldChest = function (o) { const was = o.opened; const r = ow0(o); if (!was && o.opened) o.lootOwner = P_; return r; }; }
// ----- player trading: the server holds both offers and swaps the items itself -----
SRV.trades = new Map(); SRV.tradeSeq = 0;
SRV.sesByName = function (n) { n = String(n || '').toLowerCase(); for (const s of SRV.sessions.values()) if (s.p && s.p.name.toLowerCase() === n) return s; return null; };
SRV.tradeOf = function (s) { return s.trade ? SRV.trades.get(s.trade) || null : null; };
SRV.tradeEnd = function (T, msg) { SRV.trades.delete(T.id); for (const k of ['a', 'b']) { const x = T[k]; if (x.trade === T.id) x.trade = null; x.out.push(['trx', msg || '']); } };
SRV.tradeNear = function (a, b) { return a.inst && a.inst === b.inst && !a.p.dead && !b.p.dead && Math.hypot(a.p.x - b.p.x, a.p.y - b.p.y) <= 15; };
SRV.tradeInput = function (s, a) {
  const op = a[1];
  if (op === 'req') { // ask someone near me to trade
    const o = SRV.sesByName(a[2]); if (!o || o === s) return;
    if (SRV.tradeOf(s)) { s.out.push(['log', 'Finish your current trade first.', '#ff8060']); return; }
    if (!SRV.tradeNear(s, o)) { s.out.push(['log', o.p.name + ' is too far away to trade. Get closer.', '#ff8060']); return; }
    if (SRV.tradeOf(o)) { s.out.push(['log', o.p.name + ' is busy trading.', '#ff8060']); return; }
    const id = 't' + (++SRV.tradeSeq); s.tradeAsk = { id, to: o }; o.out.push(['trq', s.p.name, id]); s.out.push(['log', 'You ask ' + o.p.name + ' to trade.', '#e0c080']); return;
  }
  if (op === 'acc' || op === 'dec') { // answer a request
    const from = SRV.sesByName(a[2]); if (!from || !from.tradeAsk || from.tradeAsk.to !== s || from.tradeAsk.id !== a[3]) return;
    const id = from.tradeAsk.id; from.tradeAsk = null;
    if (op === 'dec') { from.out.push(['log', s.p.name + ' declines your trade request.', '#a0a0a0']); return; }
    if (SRV.tradeOf(s) || SRV.tradeOf(from) || !SRV.tradeNear(s, from)) return;
    const off = () => ({ items: [], gold: 0, ready: false, ok: false });
    const T = { id, a: from, b: s, off: new Map([[from, off()], [s, off()]]) }; SRV.trades.set(id, T); from.trade = s.trade = id;
    from.out.push(['tro', s.p.name, id]); s.out.push(['tro', from.p.name, id]); return;
  }
  const T = SRV.tradeOf(s); if (!T) return;
  const mine = T.off.get(s), other = T.a === s ? T.b : T.a, theirs = T.off.get(other);
  const changed = () => { mine.ready = false; mine.ok = false; theirs.ok = false; };
  if (op === 'can') { SRV.tradeEnd(T, s.p.name + ' cancelled the trade.'); return; }
  if (op === 'it') { // offer / take back an item from my bag
    const u = a[2], k = mine.items.indexOf(u);
    if (k >= 0) mine.items.splice(k, 1);
    else { const it = s.p.bag.find(x => x && x.uid === u); if (!it) return; if (it.bound) { s.out.push(['log', 'That item cannot be traded.', '#ff8060']); return; } if (mine.items.length >= TRADE_MAX) return; mine.items.push(u); }
    changed(); return;
  }
  if (op === 'gd') { const g = Math.floor(+a[2]); if (!Number.isFinite(g)) return; mine.gold = Math.max(0, Math.min(s.p.gold, g)); changed(); return; }
  if (op === 'rd') { mine.ready = !!a[2]; if (!mine.ready) mine.ok = false; return; }
  if (op === 'ok') {
    if (!mine.ready || !theirs.ready) { s.out.push(['log', 'Both players must press Ready first.', '#ff8060']); return; }
    mine.ok = true; return;
  }
};
// both accepted: check everything again, then swap in one go (or not at all)
SRV.tradeCheck = function (T) {
  const A = T.a, B = T.b;
  if (!SRV.sessions.has(A.key) || !SRV.sessions.has(B.key) || A.sessionGone || B.sessionGone) { SRV.tradeEnd(T, 'The other player left — trade cancelled.'); return; }
  if (!SRV.tradeNear(A, B)) { SRV.tradeEnd(T, 'Too far apart — trade cancelled.'); return; }
  const oa = T.off.get(A), ob = T.off.get(B); if (!(oa.ok && ob.ok)) return;
  const take = (s, o) => { const its = o.items.map(u => s.p.bag.find(x => x && x.uid === u)); return its.some(x => !x || x.bound) || o.gold > s.p.gold ? null : its; };
  const ia = take(A, oa), ib = take(B, ob);
  if (!ia || !ib) { SRV.tradeEnd(T, 'Something in the trade changed — trade cancelled.'); return; }
  const freeA = A.p.bag.filter(x => !x).length + ia.length, freeB = B.p.bag.filter(x => !x).length + ib.length;
  if (ib.length > freeA || ia.length > freeB) { oa.ok = ob.ok = false; A.out.push(['log', 'Not enough bag space for the trade.', '#ff8060']); B.out.push(['log', 'Not enough bag space for the trade.', '#ff8060']); return; }
  for (const it of ia) A.p.bag[A.p.bag.indexOf(it)] = null; for (const it of ib) B.p.bag[B.p.bag.indexOf(it)] = null;
  for (const it of ia.concat(ib)) delete it.lk; // (a lock is its owner's: it comes off in a trade)
  for (const it of ib) A.p.bag[A.p.bag.indexOf(null)] = it; for (const it of ia) B.p.bag[B.p.bag.indexOf(null)] = it;
  A.p.gold += ob.gold - oa.gold; B.p.gold += oa.gold - ob.gold;
  A.dirty = B.dirty = true;
  SRV.tradeEnd(T, 'Trade complete.');
  console.log('[trade] ' + A.p.name + ' <-> ' + B.p.name + ': ' + ia.length + ' items + ' + oa.gold + 'g for ' + ib.length + ' items + ' + ob.gold + 'g');
};
// what the trade window shows (my offer, their offer with the actual items)
SRV.tradeView = function (s) {
  const T = SRV.tradeOf(s); if (!T) return null;
  const other = T.a === s ? T.b : T.a, m = T.off.get(s), o = T.off.get(other);
  return { id: T.id, w: other.p.name, me: { it: m.items, gd: m.gold, rd: m.ready, ok: m.ok }, them: { it: o.items.map(u => other.p.bag.find(x => x && x.uid === u)).filter(Boolean), gd: o.gold, rd: o.ready, ok: o.ok } };
};

// ----- saving: the character as it is on the server, in the same form the browser saved it -----
SRV.saveOf = function (s) {
  if (!s || !s.p || !s.inst) return null;
  const wasS = SRV.ses, wasI = SRV.inst; SRV.enterInst(s.inst); SRV.enterSes(s);
  const wasR = G.returnPos; G.returnPos = s.returnPos || null; // (in a dungeon a save puts you back at its entrance)
  try { return { char: playerToSave(s.p), stash: s.save.stash }; }
  finally { G.returnPos = wasR; SRV.enterSes(wasS); if (wasI) SRV.enterInst(wasI); }
};
// gifts from staff waiting in the account (gold and items), given while the character is online
SRV.giveGifts = function (s, list) {
  const was = SRV.ses; SRV.enterSes(s);
  try {
    for (const e of list || []) {
      const by = e.by ? ' from ' + e.by : '';
      if (e.gold > 0) { s.p.gold += Math.floor(e.gold); log('You received ' + goldN(Math.floor(e.gold)) + ' gold' + by + '.', '#ffd060'); }
      if (e.item && typeof e.item === 'object') { const it = Object.assign({}, e.item, { uid: uid() }), name = itemName(it) + (it.qty > 1 ? ' x' + it.qty : ''); if (addToContainer(s.p.bag, it)) log('You received [' + name + ']' + by + '.', itemColor(it)); else if (addToContainer(s.save.stash, it)) log('You received [' + name + ']' + by + ' (your bags were full: it is in your stash).', itemColor(it)); }
    }
    s.dirty = true;
  } finally { SRV.enterSes(was); }
};
// a new character, made by the server from just a name, class, look and specialisation (never from the browser's data)
SRV.newChar = function (save, name, cls, gender, spec) {
  if (!CLASSES[cls] || (gender !== 'm' && gender !== 'f') || typeof name !== 'string' || !/^[A-Za-z][A-Za-z0-9]{2,13}$/.test(name)) return null;
  const c = newCharacter(name, cls, gender, typeof spec === 'string' ? spec.slice(0, 20) : undefined);
  giveStarterGem(save, c); delete c.rank; c.muted = false;
  return c;
};

// ===== parties and dungeon runs =====
// a party counts only when both players say so: each player's own party list must name the other (same party id)
SRV.partyMates = function (a, b) { return !!(a && b && a !== b && a.party && b.party && a.party.id === b.party.id && a.party.mem.includes(b.p.name.toLowerCase()) && b.party.mem.includes(a.p.name.toLowerCase())); };
SRV.mates = function (s) { const out = []; for (const o of SRV.sessions.values()) if (o.inst === s.inst && SRV.partyMates(s, o)) out.push(o); return out; };
NET.partyNear = function () { const s = SRV.ses; if (!s) return 0; let n = 0; for (const o of SRV.mates(s)) if (!o.p.dead && Math.hypot(o.p.x - s.p.x, o.p.y - s.p.y) < 40) n++; return n; };
// a run of a dungeon: its own map, monsters and boss; party members entering the same dungeon join it
SRV.newRun = function (di, seed, lvl) {
  const map = genDungeon(di, seed, lvl), I = SRV.newInst('d' + di + ':' + seed + ':' + lvl, map, []);
  I.dungeon = di; I.seed = seed; I.lvl = lvl;
  const wasI = SRV.inst; SRV.enterInst(I); try { I.monsters.push(...dungeonMonsters(di, map)); } finally { if (wasI) SRV.enterInst(wasI); }
  return I;
};
SRV.enterDungeonFor = function (s, di, back) {
  const D = DUNGEONS[di], p = s.p; if (!D) return;
  if (!D.solo && p.level < D.lvl) { s.out.push(['log', D.name + ' requires level ' + D.lvl + '.', '#ff6040']); return; }
  let I = null;
  if (!D.solo) for (const o of SRV.mates(s).concat([...SRV.sessions.values()].filter(o => o.inst && o.inst.dungeon === di && SRV.partyMates(s, o)))) if (o.inst && o.inst.dungeon === di) { I = o.inst; s.out.push(['log', 'You join ' + o.p.name + "'s run of " + D.name + '.', '#7ab8ff']); break; }
  if (!I) I = SRV.newRun(di, Math.floor(Math.random() * 1e9), dungeonLvl(di, p.level));
  if (s.inst === SRV.world) s.returnPos = back || { x: p.x, y: p.y };
  else if (SRV.vd && s.inst === SRV.vd) s.returnPos = Object.assign({ m: 'vd' }, back || { x: p.x, y: p.y }); // (from Verdrath's palace steps: back there)
  SRV.joinInst(s, I, I.map.spawnPoint.x, I.map.spawnPoint.y);
  s.out.push(['banner', D.name, (D.solo ? 'Solo' : 'Group') + ' Dungeon — Level ' + I.map.lvl, D.solo ? '#ffb060' : '#ff6040']);
  s.out.push(['log', D.solo ? 'You descend into ' + D.name + '. Defeat ' + D.boss.name + ' to unseal ' + D.vault + '. The stairs by the entrance lead back up.' : 'You enter ' + D.name + '. Defeat ' + D.boss.name + ' to unseal the hoard.', '#ff9060']);
};
SRV.leaveToWorld = function (s, pos) {
  { const I0 = s.inst; if (I0 && I0.fg && !I0.fg.done) SRV.fgameFinish(I0, true); } // (a Gala game ends when you leave it, or fall)
  s.trun = null; // (a Trial Tower climb ends when you leave the tower)
  if (!pos && s.returnPos && s.returnPos.m === 'vd') { const rp = s.returnPos; s.returnPos = null; SRV.enterVd(s, vdSafePos(rp)); return; } // (a dungeon entered from Verdrath)
  const sp = pos || s.returnPos || G.world.spawnPoint;
  SRV.joinInst(s, SRV.world, sp.x, sp.y); s.returnPos = null;
};
// runs nobody is in any more are closed after two minutes (time to come back after a disconnect)
SRV.closeEmptyRuns = function () { const now = Date.now(); for (const [id, I] of SRV.insts) { if (I === SRV.world || (SRV.faire && I === SRV.faire.inst)) continue; /* the Gala grounds are shared: they stay while the Gala is open */ if (I.players.length) I.emptyAt = 0; else if (!I.emptyAt) I.emptyAt = now; else if (now - I.emptyAt > 120000) SRV.insts.delete(id); } };
// the game's own "go there" functions move the player between the server's maps (and leave the shared map alone)
enterWorld = function (pos) { if (SRV.ses) SRV.leaveToWorld(SRV.ses, pos); };
enterDungeon = function (di) { if (SRV.ses) SRV.enterDungeonFor(SRV.ses, di); };
{ const in0 = interact; interact = function (o) {
  const s = SRV.ses; if (!SRV.inst || !s) return in0(o);
  const p = s.p;
  if (o.type === 'portal') { SRV.enterDungeonFor(s, o.dungeon, { x: o.x + 1.5, y: o.y + 1.5 }); return; }
  if (o.type === 'solo') { // a solo dungeon: one of its keys is used up on the way in
    const D = DUNGEONS[o.dungeon], KY = KEYS[D.key], kk = 'k' + D.key, [lo, hi] = keyWindow(D.key);
    if (!countIn(p.bag, kk)) { log('The way down is sealed. You need ' + KY.name + ' — they drop from monsters of level ' + lo + ' to ' + hi + '.', '#ff8060'); return; }
    if (!takeFromBag(kk, 1)) return; s.dirty = true;
    SRV.enterDungeonFor(s, o.dungeon, { x: o.x, y: o.y + 0.8 }); return;
  }
  if (o.type === 'dv') { dvUse(o, p); s.dirty = true; return; } // (Grimpyre 2.0: a piece of the Delving)
  if (o.dvLeave) { if (s.inst && s.inst.delve) { SRV.leaveToWorld(s); log('You leave the Delving.', '#80c0ff'); } return; }
  if (o.tower) { SRV.towerUse(s, o); return; }
  if (o.type === 'fgate') { SRV.enterFaire(s, o); return; }
  if (o.faire === 'leave') { if (s.inst === SRV.faire.inst) { SRV.leaveToWorld(s); log('You leave the Gala.', '#ffc860'); } return; }
  if (o.type === 'exit') { if (G.map.kind !== 'dungeon') return; SRV.leaveToWorld(s); log(G.map.solo ? 'You return to the surface.' : 'You leave the dungeon.', '#80c0ff'); return; }
  return in0(o);
}; }
// ----- something that fell on the ground (a full bag) is only picked up by the one it fell for -----
{ const pd0 = pickupDrops; pickupDrops = function () {
  if (!SRV.inst) return pd0();
  const all = G.drops, mine = all.filter(d => !d.dOwner || d.dOwner === P_.name); if (!mine.length) return;
  const was = new Set(mine); G.drops = mine; // (the game takes picked-up things out of this list)
  try { pd0(); } finally { const left = new Set(G.drops); G.drops = all; for (let i = all.length - 1; i >= 0; i--) if (was.has(all[i]) && !left.has(all[i])) all.splice(i, 1); }
}; }
// ----- herbs and ore veins regrow by the clock: the game asks once per player, the server lets it count once per tick -----
{ const tpn0 = tickProfNodes; tickProfNodes = function (dt) { if (!SRV.inst) return tpn0(dt); if (SRV.nodeTk === SRV.tk) return; SRV.nodeTk = SRV.tk; tpn0(dt); }; }
// ----- Illusion Gate: a portal for 30 seconds; its maker and their party members (on that map) step in to go to town -----
SRV.gates = new Map(); SRV.gateN = 0;
// the maker's session now (they may have reconnected since), or null when they are offline
SRV.gateMaker = function (g) { for (const o of SRV.sessions.values()) if (!o.sessionGone && o.p.name.toLowerCase() === g.owner) return o; return null; };
SRV.gateCanUse = function (s, g) {
  if (s.p.name.toLowerCase() === g.owner) return true;
  if (!g.pid || !s.party || s.party.id !== g.pid) return false;
  const mk = SRV.gateMaker(g);
  return mk ? SRV.partyMates(s, mk) : s.party.mem.includes(g.owner); // its maker logged out: the party they were in
};
openIllusionGate = function (p, ab) {
  const s = SRV.ses, I = SRV.inst; if (!s || !I) return;
  for (const [id, g] of SRV.gates) if (g.owner === p.name.toLowerCase()) SRV.gates.delete(id); // one gate at a time
  const gx = p.x + 1.2, gy = p.y + 1.2, ok = !G.map.blocked(gx, gy);
  const g = { id: 'g' + (++SRV.gateN), owner: p.name.toLowerCase(), by: p.name, pid: s.party ? s.party.id : null, inst: I, x: ok ? gx : p.x, y: ok ? gy : p.y, until: G.time + IGATE_LIFE };
  SRV.gates.set(g.id, g);
  fx('puff', p.x, p.y, { dur: 0.6, col: '#d0b0ff' });
  log('An Illusion Gate opens for 30 seconds. ' + (g.pid ? 'You and your party members' : 'You') + ' can step in to teleport to Pyrehold.', '#c0a0ff');
};
// (asked once per player per tick: by the clock, so asking more often changes nothing)
tickIllusionGates = function () {
  for (const [id, g] of SRV.gates) if (G.time >= g.until) { SRV.gates.delete(id); const mk = SRV.gateMaker(g); if (mk) mk.out.push(['log', 'Your Illusion Gate fades.', '#c0a0ff']); }
};
closeIllusionGates = function () { };
ACT.useGate = function (gid) {
  const s = SRV.ses, p = P_, g = SRV.gates.get(gid);
  if (!s || !g || g.inst !== s.inst || p.dead || G.time >= g.until || Math.hypot(p.x - g.x, p.y - g.y) > 1.8 + 1.2) return;
  if (!SRV.gateCanUse(s, g)) { log('Only ' + g.by + ' and their party can use this gate.', '#a0a0a0'); return; }
  p.recall = null; p.attacking = false;
  travelTo('town');
  banner('Pyrehold', 'Through the Illusion Gate', '#c0a0ff');
};
// how fast a shot moves right now (tiles a second), so the browser can move it smoothly between ticks
SRV.projVel = function (x) {
  if (x.free) return [Math.round(x.vx * 100) / 100, Math.round(x.vy * 100) / 100];
  const t = x.tgt; if (!t || t.dead) return [0, 0];
  const dx = t.x - x.x, dy = t.y - x.y, d = Math.hypot(dx, dy); if (d < 0.01) return [0, 0];
  return [Math.round(dx / d * x.spd * 100) / 100, Math.round(dy / d * x.spd * 100) / 100];
};
// the gates I can use on my map: [id, x, y, seconds left, maker]
SRV.gatesFor = function (s) { const out = []; for (const g of SRV.gates.values()) if (g.inst === s.inst && G.time < g.until && SRV.gateCanUse(s, g)) out.push([g.id, R1(g.x), R1(g.y), R1(g.until - G.time), g.by]); return out; };
// a group run starts over (everyone in it goes to the new run's entrance)
SRV.resetRun = function (s) {
  const I = s.inst; if (!I || I.dungeon === undefined || (DUNGEONS[I.dungeon].solo && !DUNGEONS[I.dungeon].g2)) return; // (Grimpyre 2.0: no keys, so a solo run can start over too)
  const N = SRV.newRun(I.dungeon, Math.floor(Math.random() * 1e9), dungeonLvl(I.dungeon, s.p.level)); // (at the level you are now, not the one you first came in at)
  for (const q of I.players.slice()) { const o = q._ses; const back = o.returnPos; SRV.joinInst(o, N, N.map.spawnPoint.x, N.map.spawnPoint.y); o.returnPos = back; o.out.push(['log', 'The dungeon stirs anew...', '#ff9060']); }
};
// every party member near a kill gets their own EXP, loot and quest credit (as in the browser's co-op)
{ const k1 = killMonster; killMonster = function (m) {
  const killer = P_, I = SRV.inst; const r = k1(m);
  if (!I || I.tower || I.fg || !killer || !killer._ses || (m.lastHit && m.lastHit.bot)) return r;
  for (const o of SRV.mates(killer._ses)) {
    const q = o.p; if (q.dead || Math.hypot(q.x - m.x, q.y - m.y) > 40) continue;
    withPlayer(q, () => {
      let xp = 1.5 * (10 + m.lvl * 5) * (1 + m.lvl / 60) * (m.boss ? (m.sp && m.sp.boss && m.sp.boss.mini ? 12 : 30) : m.named ? 12 : m.elite ? 3 : 1);
      if (greyLevel(m.lvl, q.level)) xp = 0; xp *= 1 + 0.1 * NET.partyNear(); xp *= g2XpMul(I.map); // (Grimpyre 2.0: dungeon kills give 40%)
      if (!m.add && xp > 0) gainXp(Math.round(xp));
      const mine = { nid: m.nid, x: m.x, y: m.y, def: m.def, name: m.name, loot: [], lootOwner: q, corpseOf: m };
      LOOT_SINK = mine.loot; try { dropLoot(m); } finally { LOOT_SINK = null; }
      (m.lootFor || (m.lootFor = new Map())).set(q, mine);
      questEvent('kill', m); o.dirty = true;
    });
  }
  return r;
}; }
// a dungeon boss: everyone in the run gets the clear (quest credit), the loot of the boss is per player as above
{ const ob0 = onBossKilled; onBossKilled = function (m) {
  const r = ob0(m), I = SRV.inst; if (!I) return r;
  for (const q of I.players) if (q !== P_) withPlayer(q, () => { questEvent('dungeon', DUNGEONS[I.map.dungeon].id); q._ses.out.push(['banner', 'Victory', m.name + ' has fallen', '#ffd060']); if (typeof g2DailyClear === 'function') g2DailyClear(DUNGEONS[I.map.dungeon]); q._ses.dirty = true; }); // (Grimpyre 2.0: everyone in the run gets their own daily first clear)
  return r;
}; }
// (Grimpyre 2.0) the boss halfway through a dungeon: everyone in the run sees it fall
{ const om0 = onMiniBossKilled; onMiniBossKilled = function (m) {
  const r = om0(m), I = SRV.inst; if (!I) return r;
  for (const q of I.players) if (q !== P_) withPlayer(q, () => { q._ses.out.push(['banner', 'Slain', m.name, '#ffc060']); q._ses.dirty = true; });
  return r;
}; }
// ===== the Trial Tower: each climber's own floors, run here; rewards and the weekly leaderboard are decided here =====
// a climb (s.trun): where it started, whether it counts for the leaderboard (from floor 1 only) and its clock
SRV.towerTag = function (q) { const T = q.tower; if (!T || typeof T !== 'object') return 0; const r = towerRank(T); return r ? r | (T.aura ? 8 : 0) : 0; };
SRV.towerFloor = function (s, f) {
  const seed = Math.floor(Math.random() * 1e9), map = genTowerFloor(f, seed), I = SRV.newInst('t:' + s.key + ':' + f + ':' + seed, map, []);
  I.tower = { floor: f, seed, owner: s, cleared: false };
  const wasI = SRV.inst; SRV.enterInst(I); try { for (const sp of map.spawns) I.monsters.push(spawnMonster(sp, map)); } finally { if (wasI) SRV.enterInst(wasI); }
  SRV.joinInst(s, I, map.spawnPoint.x, map.spawnPoint.y);
  const kind = towerKind(f);
  s.out.push(['banner', 'Floor ' + f, kind === 'boss' ? 'A guardian waits' : kind === 'elite' ? 'Elites hold this floor' : 'The Trial Tower · Level ' + map.lvl, kind === 'boss' ? '#ff6040' : kind === 'elite' ? '#ffb060' : '#c0a0ff']);
  s.dirty = true;
  return I;
};
// at the Trial Tower's door (or by the Keeper, in game versions that still have him)
SRV.nearTowerDoor = function () {
  const p = P_, W = G.world; if (!p || SRV.inst !== SRV.world) return false;
  if (nearMerchant(['tower'])) return true;
  const d = W.objects.find(o => o.type === 'tdoor'); return !!(d && dist2(d.x, d.y, p.x, p.y) < 49);
};
// the tower sends you up: from floor 1 (a timed climb for the leaderboard) or from your checkpoint
ACT.towerEnter = function (mode) {
  const s = SRV.ses, p = P_; if (!s || !p || p.dead || s.inst !== SRV.world) return;
  if (!SRV.nearTowerDoor()) { log('Click the door of the Trial Tower in Pyrehold to climb.', '#ff8060'); return; }
  if (p.level < TOWER_MIN_LVL) { log('The Trial Tower opens at level ' + TOWER_MIN_LVL + '.', '#ff8060'); return; }
  const T = towerOf(p); let f = 1;
  if (mode === 'cp') { if (!(T.cp > 0 && T.cp < TOWER_FLOORS)) return; f = T.cp + 1; } else if (mode !== 'new') return;
  p.recall = null; p.attacking = false; p.target = null;
  s.returnPos = G.world.towerDoor ? { x: G.world.towerDoor.x, y: G.world.towerDoor.y } : { x: p.x, y: p.y };
  SRV.towerFloor(s, f);
  s.trun = { start: f, fresh: f === 1, t0: G.time };
  log(f === 1 ? 'Your climb begins. Clear each floor to open the way up — the clock is running.' : 'You climb on from your checkpoint. Clear each floor to open the way up.', '#c0a0ff');
};
// the way up, or the way out (only the climber's own floor)
SRV.towerUse = function (s, o) {
  const I = s.inst, p = s.p; if (!I || !I.tower || I.tower.owner !== s || p.dead) return;
  if (Math.hypot(p.x - o.x, p.y - o.y) > (o.r || 1.8) + 1.2) return;
  if (o.tower === 'leave' || (o.tower === 'up' && I.tower.cleared && I.tower.floor >= TOWER_FLOORS)) { SRV.leaveToWorld(s); log('You leave the Trial Tower.', '#80c0ff'); s.dirty = true; return; }
  if (o.tower === 'up' && I.tower.cleared && s.trun) SRV.towerFloor(s, I.tower.floor + 1);
};
// a floor is clear when every monster on it (not counting a boss's summons) is dead
SRV.towerCheck = function (I) {
  if (I.monsters.some(m => !m.dead && !m.add)) return;
  I.tower.cleared = true;
  for (const m of I.monsters) if (m.add && !m.dead) { m.hp = 0; m.dead = true; m.deathT = 0; m.loot = []; }
  towerOpenUp(I.map);
  const s = I.tower.owner; if (!s || s.sessionGone || s.inst !== I || !s.p) return;
  const was = SRV.ses; SRV.enterSes(s);
  try { SRV.towerCleared(s, I.tower.floor); } finally { SRV.enterSes(was); }
};
SRV.towerCleared = function (s, f) {
  const p = s.p, T = towerOf(p), run = s.trun;
  const t = run ? G.time - run.t0 : 0;
  banner('Floor ' + f + ' cleared', f >= TOWER_FLOORS ? 'The Trial Tower is conquered!' : run && run.fresh ? 'Climb time ' + towerTime(t) : 'The way up is open', f >= TOWER_FLOORS ? '#ffd060' : '#c0a0ff');
  sfx('levelup', 0.6);
  if (f > T.best) { const g = towerGold(f); p.gold += g; T.best = f; log('First clear of floor ' + f + ': +' + goldN(g) + ' gold.', '#ffd060'); }
  if (f % TOWER_CP === 0 && f > T.cp) { T.cp = f; if (f < TOWER_FLOORS) log('Checkpoint: you can start your next climb from floor ' + (f + 1) + '.', '#c0a0ff'); }
  const mi = TOWER_MILES.indexOf(f);
  if (mi >= 0 && !T.got.includes(f)) {
    T.got.push(f);
    const it = towerItem(p.cls, f);
    if (it && (addToContainer(p.bag, it) || addToContainer(s.save.stash, it))) log('Trial reward: [' + itemName(it) + '] ' + (p.bag.includes(it) ? 'is in your bag.' : 'is in your stash (your bag was full).'), itemColor(it));
    else { T.owed.push(f); log('Your bag and stash are full: collect your reward at the Trial Tower\'s door.', '#ff9060'); }
    banner(TOWER_TITLES[mi], 'A new title' + (mi === 0 ? ' and an aura' : '') + ' is yours', TOWER_TITLE_COL[mi]);
    log('You earned the title ' + TOWER_TITLES[mi] + (mi === 0 ? ' and a class aura (turn it off at the Keeper)' : '') + '.', TOWER_TITLE_COL[mi]);
    console.log('[tower] ' + p.name + ' won the floor ' + f + ' reward');
  }
  if (run && run.fresh) SRV.boardRecord(s, f, t);
  s.dirty = true;
};
ACT.towerCollect = function () {
  const s = SRV.ses, p = P_; if (!s || !p) return;
  if (!SRV.nearTowerDoor()) return;
  const T = towerOf(p);
  for (const m of T.owed.slice()) {
    const it = towerItem(p.cls, m); if (!it) { T.owed.splice(T.owed.indexOf(m), 1); continue; }
    if (!addToContainer(p.bag, it)) { log('Make room in your bag to collect your reward.', '#ff8060'); break; }
    T.owed.splice(T.owed.indexOf(m), 1); log('Trial reward: [' + itemName(it) + '] is in your bag.', itemColor(it));
  }
};
ACT.towerAura = function (on) { const p = P_; if (!p) return; towerOf(p).aura = !!on; };
ACT.towerBoard = function () { const s = SRV.ses; if (!s) return; const now = Date.now(); if (now - (s.tbAt || 0) < 800) return; s.tbAt = now; s.out.push(['tb', SRV.boardView(s)]); };
// ----- the weekly leaderboard: per class, highest floor of a climb from floor 1, then the fastest; Monday 00:00 Amsterdam -----
SRV.board = { week: '', cls: {}, last: null }; SRV.boardDirty = false; SRV.prizeHook = null;
SRV.weekKey = function (ms) {
  const P = {};
  try { for (const x of new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Amsterdam', year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short' }).formatToParts(new Date(ms))) P[x.type] = x.value; }
  catch (e) { const d = new Date(ms + 3600e3); P.year = d.getUTCFullYear(); P.month = d.getUTCMonth() + 1; P.day = d.getUTCDate(); P.weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()]; } // (no time zone data: Amsterdam winter time)
  const dow = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(P.weekday), d = Date.UTC(+P.year, +P.month - 1, +P.day) - Math.max(0, dow) * 864e5;
  return new Date(d).toISOString().slice(0, 10); // the Monday the week started on
};
SRV.boardSort = function (L) { L.sort((a, b) => b.f - a.f || a.t - b.t || a.at - b.at); if (L.length > 50) L.length = 50; };
SRV.boardRecord = function (s, f, t) {
  SRV.boardRoll();
  const p = s.p, cls = CLASSES[p.cls] ? p.cls : null; if (!cls) return;
  const L = SRV.board.cls[cls] || (SRV.board.cls[cls] = []), k = p.name.toLowerCase();
  let e = L.find(x => x.k === k);
  if (e && (f < e.f || (f === e.f && t >= e.t))) return;
  if (!e) { e = { k, n: p.name, a: s.key }; L.push(e); }
  e.f = f; e.t = Math.round(t * 10) / 10; e.at = Date.now(); e.n = p.name; e.a = s.key;
  SRV.boardSort(L); SRV.boardDirty = true;
};
// a new week: the top 3 of each class get their prize (in their account's inbox: given the next time that character plays)
SRV.boardRoll = function () {
  const wk = SRV.weekKey(Date.now()), B = SRV.board; if (B.week === wk) return;
  let last = B.last || null;
  if (B.week) {
    const top = {}; let any = false;
    for (const c of Object.keys(B.cls)) { const L = B.cls[c] || []; SRV.boardSort(L); top[c] = L.slice(0, 3).map((e, i) => ({ k: e.k, n: e.n, a: e.a, f: e.f, t: e.t, g: TOWER_PRIZES[i] })); if (top[c].length) any = true; }
    if (any) last = { week: B.week, top };
    SRV.board = { week: wk, cls: {}, last, party: [] }; SRV.boardDirty = true;
    if (any) for (const c of Object.keys(top)) top[c].forEach((e, i) => {
      const txt = (i + 1) + ['st', 'nd', 'rd'][i] + ' place among ' + CLASSES[c].name + 's last week';
      console.log('[tower] week ' + B.week + ': ' + txt + ': ' + e.n + ' (floor ' + e.f + ', ' + towerTime(e.t) + ') wins ' + e.g + ' gold');
      try { if (SRV.prizeHook) SRV.prizeHook(e.a, e.k, e.g, txt); } catch (x) { console.log('[tower] prize failed: ' + (x && x.message)); }
    });
  } else { SRV.board = { week: wk, cls: B.cls || {}, last, party: B.party || [] }; SRV.boardDirty = true; }
};
SRV.boardView = function (s) {
  SRV.boardRoll();
  const B = SRV.board, top = {}, me = s.p.name.toLowerCase();
  for (const c of Object.keys(CLASSES)) top[c] = (B.cls[c] || []).slice(0, 10).map(e => [e.n, e.f, e.t]);
  const mine = B.cls[s.p.cls] || [], i = mine.findIndex(e => e.k === me);
  const last = B.last ? { week: B.last.week, top: Object.fromEntries(Object.entries(B.last.top).map(([c, L]) => [c, L.map(e => [e.n, e.f, e.t, e.g])])) } : null;
  return { wk: B.week, top, me: i >= 0 ? [mine[i].f, mine[i].t, i + 1] : null, last, party: (B.party || []).slice(0, 10).map(e => [e.n, e.f, e.t]) };
};
SRV.boardLoad = function (d) { if (d && typeof d === 'object' && typeof d.week === 'string' && d.cls && typeof d.cls === 'object') SRV.board = { week: d.week, cls: d.cls, last: d.last || null, party: Array.isArray(d.party) ? d.party : [] }; };

// ===== (Grimpyre 2.0) the Delving: a run of depths, alone or with a party; every depth its own map, run here =====
// a run (shared by everyone in it): where it started, whether it counts for the leaderboards (from depth 1), its time
SRV.dvFloor = function (sess, depth, run) {
  const seed = Math.floor(Math.random() * 1e9), n = sess.length, map = genDelveFloor(depth, seed, n), I = SRV.newInst('dv:' + seed + ':' + depth, map, []);
  I.delve = { depth, seed, n, run };
  const wasI = SRV.inst; SRV.enterInst(I); try { for (const m of dvMonsters(map)) I.monsters.push(m); } finally { if (wasI) SRV.enterInst(wasI); }
  sess.forEach((s, i) => { SRV.joinInst(s, I, map.spawnPoint.x + (i % 3) - 1, map.spawnPoint.y + Math.floor(i / 3)); s.dvSent = ''; s.out.push(['banner', 'Depth ' + depth, depth % 10 === 0 ? 'A guardian holds the stairs' : 'The Delving · Level ' + map.lvl, depth % 10 === 0 ? '#ff6040' : '#a8d8ff']); s.dirty = true; });
  return I;
};
// the way in: the one who clicks, and their party members standing at the Descent (level 5 or more), go down together
ACT.delveEnter = function (mode) {
  const s = SRV.ses, p = P_; if (!s || !p || p.dead || s.inst !== SRV.world) return;
  if (!SRV.nearTowerDoor()) { log("Stand at the Delvers' Descent to begin.", '#ff8060'); return; }
  if (p.level < DELVE_MIN_LVL) { log('The Delving opens at level ' + DELVE_MIN_LVL + '.', '#ff8060'); return; }
  if (mode !== 'new' && mode !== 'cp') return;
  const d = G.world.objects.find(o => o.type === 'tdoor'), sess = [s];
  if (s.party) for (const nm of s.party.mem) {
    const o = SRV.sesByName(nm); if (!o || o === s || o.sessionGone || !SRV.partyMates(s, o) || o.inst !== SRV.world || !o.p || o.p.dead || o.p.level < DELVE_MIN_LVL) continue;
    if (d && dist2(d.x, d.y, o.p.x, o.p.y) < 100) sess.push(o);
  }
  let start = 1;
  if (mode === 'cp') { const cp = Math.min(...sess.map(o => towerOf(o.p).cp)); if (!(cp > 0)) { log(sess.length > 1 ? 'Not everyone here has a checkpoint yet: begin at depth 1.' : 'You have no checkpoint yet.', '#ff8060'); return; } start = cp + 1; }
  const run = { start, fresh: start === 1, tt: 0, names: sess.map(o => o.p.name), solo: sess.length === 1, cls: p.cls };
  for (const o of sess) { o.p.recall = null; o.p.attacking = false; o.p.target = null; o.returnPos = G.world.towerDoor ? { x: G.world.towerDoor.x, y: G.world.towerDoor.y } : { x: o.p.x, y: o.p.y }; if (o !== s) { o.out.push(['log', p.name + ' takes the party down into the Delving.', '#a8d8ff']); o.dirty = true; } }
  SRV.dvFloor(sess, start, run);
  log(start === 1 ? 'The Delving begins at depth 1. Reach the stairs on every depth before the clock runs out.' : 'You go back down to depth ' + start + ', past your checkpoint.', '#a8d8ff');
};
// the stairs: everyone on this depth goes down together; each gets their own first-clear gold, checkpoint and rewards
SRV.dvNext = function (I, p) {
  const D = I.delve; if (!D || I.map.dv.cleared) return;
  const run = D.run, depth = D.depth; I.map.dv.cleared = true; run.tt += I.map.dv.t;
  const sess = I.players.filter(q => !q.dead).map(q => q._ses);
  for (const q of I.players) withPlayer(q, () => dvCleared(q, depth, run, q._ses));
  if (run.fresh) {
    if (run.solo && sess[0]) SRV.boardRecord(sess[0], depth, run.tt);
    else if (!run.solo) SRV.pboardRecord(run.names, depth, run.tt);
  }
  for (const q of I.players.filter(q => q.dead)) SRV.leaveToWorld(q._ses);
  SRV.dvFloor(sess, depth + 1, run);
};
// the clock ran out: the run ends for everyone on this depth
SRV.dvTimeout = function (I) {
  const depth = I.delve ? I.delve.depth : 0;
  for (const q of I.players.slice()) { const s = q._ses; s.out.push(['banner', 'Time is up', 'The Delving casts you out', '#ff8060'], ['log', 'The clock ran out on depth ' + depth + '. Your run has ended — your checkpoint is kept.', '#ff8060']); s.dirty = true; SRV.leaveToWorld(s); }
};
// the parties' leaderboard (this week's runs from depth 1: deepest, then fastest)
SRV.pboardRecord = function (names, f, t) {
  SRV.boardRoll(); const B = SRV.board; if (!Array.isArray(B.party)) B.party = [];
  const k = names.map(n => n.toLowerCase()).sort().join('+'); let e = B.party.find(x => x.k === k);
  if (e && (f < e.f || (f === e.f && t >= e.t))) return;
  if (!e) { e = { k }; B.party.push(e); }
  e.n = names.join(', '); e.f = f; e.t = Math.round(t * 10) / 10; e.at = Date.now();
  SRV.boardSort(B.party); SRV.boardDirty = true;
};

// ===== the Gallows Gala: Friday 18:00 to Sunday 23:59 (Amsterdam time); everything about it is decided here =====
SRV.hasFaire = typeof genFaireMap === 'function'; // (the previous game version may not have it yet)
SRV.faire = { open: false, inst: null, warned: '' };
SRV.fboard = { wk: '', top: { pit: [], range: [], hunt: [] }, last: null, owed: {}, closed: true }; SRV.fboardDirty = false;
SRV.today = '';
// Amsterdam's date and time: [year, month, day, weekday 0 = Monday, hour, minute]
SRV.ams = function (ms) {
  const P = {};
  try { for (const x of new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Amsterdam', year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(new Date(ms))) P[x.type] = x.value; }
  catch (e) { const d = new Date(ms + 3600e3); P.year = d.getUTCFullYear(); P.month = d.getUTCMonth() + 1; P.day = d.getUTCDate(); P.hour = d.getUTCHours(); P.minute = d.getUTCMinutes(); P.weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()]; }
  return [+P.year, +P.month, +P.day, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(P.weekday), (+P.hour) % 24, +P.minute];
};
SRV.dayKey = function (a, back) { return new Date(Date.UTC(a[0], a[1] - 1, a[2]) - (back || 0) * 864e5).toISOString().slice(0, 10); };
SRV.faireNow = function (ms) { const a = SRV.ams(ms); const open = (a[3] === 4 && a[4] >= 18) || a[3] === 5 || a[3] === 6; return { open, wk: open ? SRV.dayKey(a, a[3] - 4) : '', day: SRV.dayKey(a), lastHour: a[3] === 6 && a[4] === 23 }; };
SRV.cosTag = function (q) { const F = q.cos; if (!F || typeof F !== 'object') return 0; const t = (F.lantern || '') + '|' + (F.trail || '') + '|' + (F.title || ''); return t === '||' ? 0 : t; };
SRV.tell = function (msg, col, title) { for (const s of SRV.sessions.values()) { if (title) s.out.push(['banner', title, msg, col]); s.out.push(['log', msg, col]); } };
SRV.faireTick = function () {
  const N = SRV.faireNow(Date.now());
  if (N.day !== SRV.today) { SRV.today = N.day; SRV.faireSpots = null; }
  if (N.open && !SRV.faire.open) {
    SRV.faire.open = true;
    if (!SRV.faire.inst) SRV.faire.inst = SRV.newInst('faire', genFaireMap(), []);
    else SRV.insts.set(SRV.faire.inst.id, SRV.faire.inst);
    if (SRV.fboard.wk !== N.wk) { if (SRV.fboard.wk && !SRV.fboard.closed) SRV.faireCloseWeekend(); SRV.fboard.last = SRV.fboard.last || null; SRV.fboard.wk = N.wk; SRV.fboard.top = { pit: [], range: [], hunt: [] }; SRV.fboard.closed = false; SRV.fboardDirty = true; }
    SRV.tell('The Gallows Gala is open! Step through its gate north of the Pyrehold square.', '#ffc860', 'The Gallows Gala');
    console.log('[faire] open (weekend of ' + N.wk + ')');
  }
  if (!N.open && SRV.faire.open) {
    SRV.faire.open = false;
    for (const s of [...SRV.sessions.values()]) if (s.inst && (s.inst === SRV.faire.inst || s.inst.fg)) { SRV.enterSes(s); try { SRV.leaveToWorld(s); } finally { SRV.enterSes(null); } }
    SRV.tell('The Gallows Gala has closed. See you next Friday at 18:00!', '#ffc860', 'The Gala has closed');
    console.log('[faire] closed');
  }
  if (!N.open && SRV.fboard.wk && !SRV.fboard.closed) SRV.faireCloseWeekend();
  if (N.open && N.lastHour && SRV.faire.warned !== N.wk) { SRV.faire.warned = N.wk; SRV.tell('The Gallows Gala closes in one hour (at midnight).', '#ffc860'); }
  // prizes waiting for someone who is online now
  for (const s of SRV.sessions.values()) { const o = SRV.fboard.owed[s.p.name.toLowerCase()]; if (o) SRV.faireGiveOwed(s, o); }
};
// the weekend is over: the top 3 of each game win its title (for good) and bonus tokens
SRV.faireCloseWeekend = function () {
  const B = SRV.fboard, last = { wk: B.wk, top: {} }; B.closed = true;
  for (const g of Object.keys(FAIRE_GAMES)) {
    const L = (B.top[g] || []).slice(0, 3), title = Object.keys(FAIRE_TITLES).find(k => FAIRE_TITLES[k].won === g);
    last.top[g] = L.map(e => [e.n, e.v]);
    L.forEach((e, i) => { const o = B.owed[e.k] || (B.owed[e.k] = { tok: 0, titles: [], why: [] }); o.tok += FAIRE_WIN_TOK[i]; if (!o.titles.includes(title)) o.titles.push(title); o.why.push((i + 1) + ['st', 'nd', 'rd'][i] + ' in the ' + FAIRE_GAMES[g]); console.log('[faire] weekend ' + B.wk + ': ' + e.n + ' is ' + (i + 1) + ' in the ' + FAIRE_GAMES[g] + ' (' + e.v + ')'); });
  }
  B.last = last; SRV.fboardDirty = true;
};
SRV.faireGiveOwed = function (s, o) {
  const F = faireOf(s.p); F.tok += o.tok | 0;
  for (const t of o.titles || []) if (FAIRE_TITLES[t] && !F.own.includes(t)) F.own.push(t);
  s.out.push(['banner', 'Gala prizes', (o.why || []).join(', '), '#ffd060']);
  s.out.push(['log', 'Gallows Gala prizes: ' + (o.why || []).join(', ') + '. You win ' + (o.tok | 0) + ' tokens' + ((o.titles || []).length ? ' and the title ' + o.titles.map(t => FAIRE_TITLES[t].name).join(', ') + ' (choose it in the Wardrobe, Esc menu)' : '') + '.', '#ffd060']);
  delete SRV.fboard.owed[s.p.name.toLowerCase()]; SRV.fboardDirty = true; s.dirty = true;
};
SRV.faireRecord = function (s, g, v) {
  const B = SRV.fboard; if (!SRV.faire.open || B.closed || !(v > 0)) return;
  const L = B.top[g] || (B.top[g] = []), k = s.p.name.toLowerCase(); let e = L.find(x => x.k === k);
  if (e && v <= e.v) return;
  if (!e) { e = { k }; L.push(e); }
  e.n = s.p.name; e.a = s.key; e.v = v; e.at = Date.now();
  L.sort((a, b) => b.v - a.v || a.at - b.at); if (L.length > 50) L.length = 50; SRV.fboardDirty = true;
};
SRV.fboardLoad = function (d) { if (d && typeof d === 'object' && typeof d.wk === 'string') SRV.fboard = { wk: d.wk, top: d.top || { pit: [], range: [], hunt: [] }, last: d.last || null, owed: d.owed || {}, closed: d.closed !== false }; };
ACT.faireBoard = function () { const s = SRV.ses; if (!s) return; const now = Date.now(); if (now - (s.fbAt || 0) < 800) return; s.fbAt = now; const B = SRV.fboard, top = {}; for (const g of Object.keys(FAIRE_GAMES)) top[g] = B.closed ? [] : (B.top[g] || []).slice(0, 10).map(e => [e.n, e.v]); s.out.push(['fb', { top, last: B.last }]); };
// tokens: at most FAIRE_CAP a day (Amsterdam days)
SRV.faireEarn = function (s, n, why) {
  const F = faireOf(s.p); if (F.day.d !== SRV.today) F.day = { d: SRV.today, n: 0 };
  const give = Math.max(0, Math.min(n, FAIRE_CAP - F.day.n)); F.tok += give; F.day.n += give; s.dirty = true;
  s.out.push(['log', give ? '+' + give + ' Gala Tokens (' + why + ').' + (give < n ? ' You have reached today\'s limit of ' + FAIRE_CAP + ' tokens.' : '') : 'You have reached today\'s limit of ' + FAIRE_CAP + ' Gala Tokens: come back tomorrow.', '#ffd060']);
  return give;
};
SRV.nearFaire = function (role) { const p = P_; if (!SRV.faire.open || SRV.inst !== SRV.faire.inst) return null; for (const o of G.map.objects) if (o.type === 'npc' && o.role === role && dist2(o.x, o.y, p.x, p.y) < 49) return o; return null; };
SRV.enterFaire = function (s, o) {
  const p = s.p; if (!SRV.hasFaire || !SRV.faire.open || s.inst !== SRV.world || p.dead || Math.hypot(p.x - o.x, p.y - o.y) > 3.5) return;
  p.recall = null; p.attacking = false; p.target = null;
  s.returnPos = { x: o.x, y: o.y + 2 };
  const I = SRV.faire.inst; if (SRV.insts.get(I.id) !== I) SRV.insts.set(I.id, I); // (never a map the server no longer runs)
  SRV.joinInst(s, I, I.map.spawnPoint.x + (Math.random() - 0.5) * 2, I.map.spawnPoint.y + (Math.random() - 0.5) * 2);
  s.out.push(['banner', 'The Gallows Gala', 'Games, prizes and the Gala Merchant', '#ffc860']);
};
ACT.faireBuy = function (id) {
  const s = SRV.ses, p = P_; if (!s || !SRV.nearFaire('fmerchant')) return;
  const F = faireOf(p), cos = FAIRE_LANTERNS[id] || FAIRE_TRAILS[id] || (FAIRE_TITLES[id] && !FAIRE_TITLES[id].won ? FAIRE_TITLES[id] : null), good = FAIRE_GOODS.find(g => g.id === id);
  const it = cos || good; if (!it || it.arena || !(it.price > 0)) return; // (the Arena's things are bought with Arena Marks, from the Arena Master)
  if (cos && F.own.includes(id)) return;
  if (F.tok < it.price) { log('Not enough Gala Tokens.', '#ff8060'); return; }
  if (good) {
    const items = good.make(), bag = p.bag.map(x => x && Object.assign({}, x));
    for (const x of items) if (!addToContainer(bag, x)) { log('Your bags are full.', '#ff8060'); return; }
    for (let i = 0; i < bag.length; i++) p.bag[i] = bag[i];
  } else F.own.push(id);
  F.tok -= it.price; s.dirty = true;
  log('You bought ' + it.name + ' for ' + it.price + ' Gala Tokens.' + (cos ? ' Wear it from the Wardrobe (Esc menu).' : ''), '#ffd060'); sfx('coin');
};
ACT.faireWear = function (slot, id) {
  const F = faireOf(P_); if (!['lantern', 'trail', 'title'].includes(slot) || typeof id !== 'string') return;
  const L = slot === 'lantern' ? FAIRE_LANTERNS : slot === 'trail' ? FAIRE_TRAILS : FAIRE_TITLES;
  if (id === '' || (slot === 'title' && id === 'none') || (L[id] && F.own.includes(id))) { F[slot] = id; if (SRV.ses) SRV.ses.dirty = true; }
};
ACT.faireSpin = function () {
  const s = SRV.ses, p = P_; if (!s || !SRV.nearFaire('fwheel')) return;
  const F = faireOf(p); if (F.spin === SRV.today) { log('The wheel turns once a day for you. Come back tomorrow!', '#ff8060'); return; }
  F.spin = SRV.today; s.dirty = true;
  let r = Math.random() * FAIRE_WHEEL.reduce((a, w) => a + w.w, 0), idx = 0; for (let i = 0; i < FAIRE_WHEEL.length; i++) { r -= FAIRE_WHEEL[i].w; if (r <= 0) { idx = i; break; } }
  const lab = FAIRE_WHEEL[idx].label; let text = '';
  const give = items => { const bag = p.bag.map(x => x && Object.assign({}, x)); for (const x of items) if (!addToContainer(bag, x)) return false; for (let i = 0; i < bag.length; i++) p.bag[i] = bag[i]; return true; };
  if (/tokens/.test(lab)) { const n = parseInt(lab, 10); const g = SRV.faireEarn(s, n, 'the Wheel of Fortune'); text = g ? 'You win ' + g + ' tokens!' : 'Tokens! (but you have reached today\'s limit)'; }
  else if (lab === 'Gold') { const g = Math.round(chestGold(p.level) * 3); p.gold += g; text = 'You win ' + goldN(g) + ' gold!'; }
  else {
    const items = lab === 'Draughts' ? [{ uid: uid(), kind: 'potion', id: 'hp', qty: 3 }, { uid: uid(), kind: 'potion', id: 'mp', qty: 3 }] : lab === 'Gem' ? [{ uid: uid(), kind: 'gem', gem: pick(GEM_KEYS), tier: 1, qty: 1 }] : [genItem(p.level, { cls: p.cls, rarity: 1 })]; // 'Tier gear': a Radiant tier item for your class at your level
    if (give(items)) text = 'You win ' + items.map(x => itemName(x) + (x.qty > 1 ? ' x' + x.qty : '')).join(' and ') + '!';
    else { const g = SRV.faireEarn(s, 10, 'the Wheel of Fortune: your bags were full'); text = 'Your bags were full: ' + g + ' tokens instead.'; }
  }
  log('Wheel of Fortune: ' + text, '#ffd060'); s.out.push(['fw', idx, text]);
};
// the Treasure Hunt: today's chests (the same spots the players' browsers work out)
ACT.faireChest = function (k) {
  const s = SRV.ses, p = P_; if (!s || !SRV.faire.open || s.inst !== SRV.world || p.dead) return;
  if (!SRV.faireSpots) SRV.faireSpots = faireChestSpots(G.world, SRV.today);
  const c = SRV.faireSpots[k]; if (!c || Math.hypot(p.x - c.x, p.y - c.y) > 2.8) return;
  const F = faireOf(p); if (F.chest.d !== SRV.today) F.chest = { d: SRV.today, got: [] };
  if (F.chest.got.includes(k)) return;
  F.chest.got.push(k); s.dirty = true;
  if (!F.hunt || F.hunt.wk !== SRV.fboard.wk) F.hunt = { wk: SRV.fboard.wk, n: 0 }; F.hunt.n++;
  banner('Gala Treasure', F.chest.got.length + ' of ' + FAIRE_CHESTS + ' found today', '#ffd060'); sfx('chest');
  SRV.faireEarn(s, FAIRE_CHEST_TOK, 'Gala Treasure');
  SRV.faireRecord(s, 'hunt', F.hunt.n);
};
// the two games: one player, their own pen
ACT.faireGame = function (g) {
  const s = SRV.ses, p = P_; if (!s || p.dead || (g !== 'range' && g !== 'pit')) return;
  const npc = SRV.nearFaire(g === 'range' ? 'frange' : 'fpit'); if (!npc) return;
  const seed = Math.floor(Math.random() * 1e9), map = genFaireGame(g, seed), I = SRV.newInst('f:' + s.key + ':' + g + ':' + seed, map, []);
  I.fg = { game: g, seed, owner: s, end: G.time + (g === 'range' ? FAIRE_RANGE_T : FAIRE_PIT_T), score: 0, wave: 0, lvl: p.level, rng: new RNG(seed), next: G.time + 1.5, back: { x: npc.x + 1.5, y: npc.y + 1.5 } };
  p.recall = null; p.attacking = false; p.target = null;
  SRV.joinInst(s, I, map.spawnPoint.x, map.spawnPoint.y);
  s.out.push(['banner', FAIRE_GAMES[g], g === 'range' ? '60 seconds — hit every dummy!' : 'Survive the waves!', '#ffc860']);
};
SRV.fgameSpawn = function (I, sp) { const m = spawnMonster(Object.assign({ noRespawn: true }, sp), I.map); I.monsters.push(m); return m; };
SRV.fgameTick = function (I) {
  const F = I.fg, s = F.owner;
  if (!s || s.sessionGone || s.inst !== I) { SRV.fgameFinish(I, true); return; }
  for (const m of I.monsters) if (m.dead && !m.counted) { m.counted = true; if (F.game === 'range') F.score += m.elite ? 3 : 1; }
  if (F.game === 'range') {
    for (let i = I.monsters.length - 1; i >= 0; i--) { const m = I.monsters[i]; if (m.dead && m.deathT > 1.5) I.monsters.splice(i, 1); }
    if (G.time >= F.next && I.monsters.filter(m => !m.dead).length < 4) {
      const at = faireSpot(I.map, F.rng, s.p), m = SRV.fgameSpawn(I, { type: 'faire_dummy', lvl: Math.max(1, F.lvl), x: at.x, y: at.y, elite: F.rng.next() < 0.2 });
      m.maxHp = m.hp = 1; F.next = G.time + 0.6;
    }
  } else {
    const alive = I.monsters.some(m => !m.dead && !m.add);
    if (F.wave > 0 && !alive && !F.cleared) { F.cleared = true; F.score = F.wave; F.next = G.time + 3; s.out.push(['banner', 'Wave ' + F.wave + ' cleared', 'The next wave comes in 3 seconds', '#ffc860']); for (const m of I.monsters) if (m.add && !m.dead) { m.hp = 0; m.dead = true; } }
    if ((F.wave === 0 || F.cleared) && G.time >= F.next) {
      F.wave++; F.cleared = false; const n = Math.min(9, 2 + F.wave), pool = fairePitPool(F.lvl), mul = 1 + 0.1 * (F.wave - 1);
      for (let k = 0; k < n; k++) { const at = faireSpot(I.map, F.rng, s.p), m = SRV.fgameSpawn(I, { type: F.rng.pick(pool), lvl: F.lvl, x: at.x, y: at.y, soft: true, tmul: mul, elite: F.wave % 3 === 0 && k === 0 }); m.state = 'chase'; }
      for (let i = I.monsters.length - 1; i >= 0; i--) if (I.monsters[i].dead && I.monsters[i].deathT > 3) I.monsters.splice(i, 1);
      s.out.push(['banner', 'Wave ' + F.wave, n + ' monsters', '#ff8060']);
    }
  }
  if (G.time >= F.end) SRV.fgameFinish(I, false);
};
// the game ends: tokens and the scoreboard, then back to the Gala grounds (unless the player is leaving anyway)
SRV.fgameFinish = function (I, leaving) {
  const F = I.fg; if (F.done) return; F.done = true;
  const s = F.owner; if (!s || s.sessionGone) return;
  const was = SRV.ses; SRV.enterSes(s);
  try {
    const tok = F.game === 'range' ? F.score : 10 * F.score;
    log(FAIRE_GAMES[F.game] + ' over: ' + (F.game === 'range' ? F.score + ' points' : F.score + ' wave' + (F.score === 1 ? '' : 's') + ' cleared') + '.', '#ffc860');
    if (!leaving) banner(FAIRE_GAMES[F.game] + ' over', F.game === 'range' ? 'Score ' + F.score : F.score + ' waves cleared', '#ffc860');
    if (tok > 0) SRV.faireEarn(s, tok, FAIRE_GAMES[F.game]);
    SRV.faireRecord(s, F.game, F.score);
    for (const m of I.monsters) if (!m.dead) { m.hp = 0; m.dead = true; }
    if (!leaving && s.inst === I && !s.p.dead) { if (SRV.faire.open && SRV.faire.inst) SRV.joinInst(s, SRV.faire.inst, F.back.x, F.back.y); else SRV.leaveToWorld(s); }
  } finally { SRV.enterSes(was); }
};

// ===== world events: every 6 hours (03:00, 09:00, 15:00, 21:00 Amsterdam time), 15 minutes, in one of the 8 lands =====
SRV.hasWev = typeof WEV_KINDS !== 'undefined';
SRV.wev = null; SRV.wevWarn = null; SRV.wevLastKey = ''; SRV.wevLastZ = -1; SRV.wevNext = 0;
SRV.wevSpot = function (z, rng) {
  const W = G.world, N = W.w, c = W.zoneCent && W.zoneCent[z];
  for (let t = 0; t < 6000; t++) {
    // (near the middle of the land first, so the event is easy to reach)
    const near = c && t < 4000, x = Math.floor(near ? c[0] + rng.range(-60, 60) : rng.range(10, N - 10)), y = Math.floor(near ? c[1] + rng.range(-60, 60) : rng.range(10, N - 10)), i = y * N + x;
    if (x < 10 || y < 10 || x > N - 10 || y > N - 10) continue;
    if (W.zone[i] !== z || W.block[i] || (W.reserved && W.reserved[i])) continue;
    let open = 0; for (let j = -3; j <= 3; j++) for (let q = -3; q <= 3; q++) if (W.inb(x + q, y + j) && !W.block[(y + j) * N + x + q]) open++;
    if (open < 44) continue;
    return { x: x + 0.5, y: y + 0.5 };
  }
  return { x: W.zoneCent[z][0], y: W.zoneCent[z][1] };
};
SRV.wevTick = function () {
  const a = SRV.ams(Date.now()), key = SRV.dayKey(a) + ' ' + a[4];
  // the warning five minutes before, then the start
  if (!SRV.wev && a[4] % 6 === 2 && a[5] >= 55 && SRV.wevWarnKey !== key) {
    SRV.wevWarnKey = key; const z = SRV.wevPickZone(), kind = WEV_ORDER[(Math.floor(Date.now() / 36e5 / 6)) % WEV_ORDER.length];
    const sp = SRV.wevPlace(kind, z); SRV.wevWarn = { kind, z, x: sp.x, y: sp.y, at: Date.now() + (60 - a[5]) * 60000 };
    SRV.tell('World event in 5 minutes: ' + WEV_KINDS[kind].name + ' in ' + ZONES[z].name + '! It is marked on your map.', WEV_KINDS[kind].col, 'World event soon');
  }
  if (!SRV.wev && a[4] % 6 === 3 && a[5] < 10 && SRV.wevLastKey !== key) { SRV.wevLastKey = key; SRV.wevStart(SRV.wevWarn && Date.now() - SRV.wevWarn.at < 600000 ? SRV.wevWarn : null); }
  if (SRV.wev) SRV.wevStep();
};
SRV.wevPickZone = function () { let z; do { z = Math.floor(Math.random() * OW_ZONES); } while (z === SRV.wevLastZ && OW_ZONES > 1); SRV.wevLastZ = z; return z; };
SRV.wevPlace = function (kind, z) {
  const rng = new RNG(Math.floor(Math.random() * 1e9));
  if (kind === 'invasion') { const os = (G.world.outposts || []).filter(o => o.z === z); if (os.length) { const o = os[Math.floor(Math.random() * os.length)], at = SRV.wevSpotNear(o.x, o.y); if (at) return at; } } // (a camp of the land is attacked)
  return SRV.wevSpot(z, rng);
};
SRV.wevSpotNear = function (cx, cy) { const W = G.world; for (let r = 0; r < 30; r++) for (let k = 0; k < 24; k++) { const a = k / 24 * Math.PI * 2, x = Math.floor(cx + Math.cos(a) * r) + 0.5, y = Math.floor(cy + Math.sin(a) * r) + 0.5; if (!W.blocked(x, y) && W.freeAt(x, y, 0.5)) return { x, y }; } return null; };
SRV.wevStart = function (pre) {
  const kind = pre ? pre.kind : WEV_ORDER[(Math.floor(Date.now() / 36e5 / 6)) % WEV_ORDER.length], z = pre ? pre.z : SRV.wevPickZone(), at = pre ? { x: pre.x, y: pre.y } : SRV.wevPlace(kind, z);
  const L = Math.min(MAX_LEVEL, ZONES[z].max + 2);
  SRV.wev = { kind, z, x: at.x, y: at.y, lvl: L, end: Date.now() + WEV_DUR * 1000, contrib: new Map(), mons: [], wave: 0, nextWave: 0, stage: '', done: false, closed: false, rng: new RNG(Math.floor(Math.random() * 1e9)) };
  SRV.wevWarn = null;
  const E = SRV.wev, wasI = SRV.inst; SRV.enterInst(SRV.world);
  try {
    if (kind === 'invasion') { E.stage = 'Wave 1 of 4'; SRV.wevWave(); }
    else if (kind === 'rift') { const m = SRV.wevSpawn({ type: 'rift_crystal', lvl: L, x: E.x, y: E.y }); m.maxHp = m.hp = Math.round(monsterHp(L) * 45); E.crystal = m; E.nextWave = Date.now() + 2000; E.stage = 'Break the rift crystal'; }
    else if (kind === 'champion') {
      const pool = ZONES[z].mons, base = pool[0], name = WEV_CHAMPS[z] || 'The Champion';
      const c = SRV.wevSpawn({ type: base, lvl: Math.min(MAX_LEVEL, L + 1), x: E.x, y: E.y, boss: { name, base, size: 2.0, mech: ['slam', 'nova', 'summon'], world: true, wev: true, adds: pool }, tmul: 1.3 });
      E.champ = c; E.stage = name + ' roams the land';
      for (let k = 0; k < 4; k++) { const a = k / 4 * Math.PI * 2, sp = SRV.wevSpotNear(E.x + Math.cos(a) * 3, E.y + Math.sin(a) * 3) || E; SRV.wevSpawn({ type: pool[(k + 1) % pool.length], lvl: L, x: sp.x, y: sp.y, elite: true, pack: 'wev' }); }
    } else { E.stage = 'Gather the glowing herbs and ore'; }
  } finally { if (wasI) SRV.enterInst(wasI); }
  SRV.tell(WEV_KINDS[kind].name + ' in ' + ZONES[z].name + '! ' + WEV_KINDS[kind].text + ' (15 minutes)', WEV_KINDS[kind].col, 'World event: ' + WEV_KINDS[kind].name);
  console.log('[event] ' + kind + ' in ' + ZONES[z].name + ' at ' + Math.round(E.x) + ',' + Math.round(E.y));
};
SRV.wevSpawn = function (sp) { const m = spawnMonster(Object.assign({ noRespawn: true }, sp), G.world); m.wev = true; SRV.world.monsters.push(m); SRV.wev.mons.push(m); return m; };
SRV.wevWave = function () {
  const E = SRV.wev; E.wave++; E.nextWave = Date.now() + 180000; E.stage = 'Wave ' + E.wave + ' of 4';
  const pool = ZONES[Math.min(OW_ZONES - 1, E.z + 1)].mons, n = 3 + 2 * E.wave, mul = 1 + 0.15 * (E.wave - 1);
  for (let k = 0; k < n; k++) { const a = E.rng.range(0, Math.PI * 2), r = E.rng.range(2, 6), sp = SRV.wevSpotNear(E.x + Math.cos(a) * r, E.y + Math.sin(a) * r) || E; SRV.wevSpawn({ type: E.rng.pick(pool), lvl: E.lvl, x: sp.x, y: sp.y, tmul: mul, pack: 'wev' + E.wave }); }
  if (E.wave === 4) { const sp = SRV.wevSpotNear(E.x, E.y) || E; const c = SRV.wevSpawn({ type: pool[0], lvl: Math.min(MAX_LEVEL, E.lvl + 1), x: sp.x, y: sp.y, elite: true, tmul: 2.5, pack: 'wev4' }); c.wevCaptain = true; E.stage = 'Wave 4 of 4: the invasion captain'; }
  for (const s of SRV.sessions.values()) if (s.inst === SRV.world && Math.hypot(s.p.x - E.x, s.p.y - E.y) < 60) s.out.push(['banner', 'Wave ' + E.wave + ' of 4', ZONES[E.z].name, WEV_KINDS.invasion.col]);
};
SRV.wevStep = function () {
  const E = SRV.wev, now = Date.now(); if (!E) return;
  const alive = E.mons.filter(m => !m.dead);
  if (E.kind === 'invasion' && E.wave < 4) { const wv = E.mons.filter(m => !m.dead && m.sp && m.sp.pack === 'wev' + E.wave); const tot = E.mons.filter(m => m.sp && m.sp.pack === 'wev' + E.wave).length; if (wv.length <= tot * 0.3 || now >= E.nextWave) { const was = SRV.inst; SRV.enterInst(SRV.world); try { SRV.wevWave(); } finally { if (was) SRV.enterInst(was); } } }
  if (E.kind === 'invasion' && E.wave === 4 && !alive.length) { E.stage = 'The invasion is beaten!'; SRV.wevEnd(); return; }
  if (E.kind === 'rift') {
    if (E.crystal.dead && !E.closed) { E.closed = true; E.stage = 'The rift is closed! (+50% prizes)'; SRV.tell('The Void Rift in ' + ZONES[E.z].name + ' is closed! Everyone who helped gets 50% more.', WEV_KINDS.rift.col); }
    if (!E.closed && now >= E.nextWave && alive.filter(m => m !== E.crystal).length < 12) { E.nextWave = now + 25000; const was = SRV.inst; SRV.enterInst(SRV.world); try { for (let k = 0; k < 3; k++) { const a = E.rng.range(0, Math.PI * 2), sp = SRV.wevSpotNear(E.x + Math.cos(a) * 3, E.y + Math.sin(a) * 3) || E, m = SRV.wevSpawn({ type: E.rng.pick(DUNGEONS[towerDi('void')].mons), lvl: E.lvl, x: sp.x, y: sp.y, pack: 'wevr' }); m.state = 'chase'; } } finally { if (was) SRV.enterInst(was); } }
    if (E.closed && !alive.length) { SRV.wevEnd(); return; }
  }
  if (E.kind === 'champion' && E.champ.dead && !E.champDone) { E.champDone = true; E.stage = E.champ.name + ' is slain!'; E.end = Math.min(E.end, now + 30000); }
  if (now >= E.end) SRV.wevEnd();
};
// contribution: damage to the event's monsters, kills, healing players near the event, gathering in a Golden Harvest
SRV.wevAdd = function (p, v) {
  const E = SRV.wev; if (!E || E.done || !p || !p._ses || !(v > 0)) return;
  const k = p.name.toLowerCase(); let c = E.contrib.get(k); if (!c) E.contrib.set(k, c = { n: p.name, key: p._ses.key, v: 0, lvl: p.level });
  c.v += v * wevWeight(p.level, E.z); c.n = p.name; c.lvl = p.level;
};
SRV.wevHeal = function (healer, target, amt) { const E = SRV.wev; if (!E || E.kind === 'harvest' || !healer || !healer._ses || healer._ses.inst !== SRV.world) return; if (Math.hypot(target.x - E.x, target.y - E.y) > 40) return; SRV.wevAdd(healer, amt); };
{ const hm0 = hurtMonster; hurtMonster = function (m, amt, o) { const before = m.hp; const r = hm0(m, amt, o); if (m.wev && SRV.wev && P_ && P_.isPlayer && P_._ses && m.hp < before) SRV.wevAdd(P_, before - Math.max(0, m.hp)); return r; }; }
{ const km0 = killMonster; killMonster = function (m) { const r = km0(m); if (m.wev && SRV.wev && P_ && P_._ses) { SRV.wevAdd(P_, m.maxHp * 0.15); if (SRV.wev.champ === m) SRV.wevAdd(P_, m.maxHp * 0.1); } return r; }; }
{ const ow0 = onWorldBossKilled; onWorldBossKilled = function (m) { if (m.sp && m.sp.boss && m.sp.boss.wev) { banner('Champion slain', m.name, '#ffd060'); for (const o of G.monsters) if (o.add && !o.dead) { o.hp = 0; o.dead = true; o.deathT = 0; o.loot = []; } LOOT_SINK = m.loot || (m.loot = []); try { rollLoot(LOOT.wboss, m.lvl, m.x, m.y); } finally { LOOT_SINK = null; } return; } return ow0(m); }; }
{ const gn0 = gatherNode; gatherNode = function (o) { const E = SRV.wev, golden = E && E.kind === 'harvest' && !o.depleted && o.prof !== 'fishing' && G.world.zoneAt(o.x, o.y) === E.z; const r = gn0(o); if (golden && o.depleted) { const n = o.prof === 'mining' ? ri(1, 3) : ri(2, 3), it = profItem(o.item, n); if (addToContainer(P_.bag, it)) log('Golden Harvest: ' + PROF_ITEMS[o.item].name + ' ×' + n + ' more!', '#ffe070'); o.respawnT = 20; SRV.wevAdd(P_, 100); } return r; }; }
SRV.wevEnd = function () {
  const E = SRV.wev; if (!E || E.done) return; E.done = true;
  const L = [...E.contrib.values()].sort((a, b) => b.v - a.v), best = L.length ? L[0].v : 0;
  for (const m of E.mons) if (!m.dead) { m.hp = 0; m.dead = true; m.deathT = 99; m.loot = []; }
  { const A = SRV.world.monsters; for (let i = A.length - 1; i >= 0; i--) if (A[i].wev && A[i].deathT > 6) A.splice(i, 1); } // (the ones left standing vanish; corpses with loot stay as usual)
  const bonus = E.kind === 'rift' && E.closed ? 1.5 : 1, top = [];
  L.forEach((c, i) => {
    if (c.v < best * 0.1) return;
    // (the top places used to win orbs too: their gold now)
    const r3 = i >= 3 && Math.random() < 0.25 ? (Math.random() < 0.6 ? 'orb' : 'gem') : null;
    const extra = i === 0 ? ORB_GOLD[2] : i === 1 ? ORB_GOLD[2] : i === 2 ? ORB_GOLD[1] : r3 === 'orb' ? ORB_GOLD[1] : 0;
    const place = Math.min(i, 3), gold = Math.round(wevGold(E.z, place) * bonus) + extra, items = [];
    if (i === 0 || r3 === 'gem') items.push({ uid: uid(), kind: 'gem', gem: pick(GEM_KEYS), tier: i === 0 ? 2 : 1, qty: 1 });
    if (i < 3) top.push(c.n);
    const s = [...SRV.sessions.values()].find(o => !o.sessionGone && o.p.name.toLowerCase() === c.n.toLowerCase());
    if (s) {
      const was = SRV.ses; SRV.enterSes(s);
      try {
        s.p.gold += gold; const got = [];
        for (const it of items) { if (addToContainer(s.p.bag, it) || addToContainer(s.save.stash, it)) got.push(itemName(it)); }
        log((i < 3 ? (i + 1) + ['st', 'nd', 'rd'][i] + ' place in the ' : 'Your share of the ') + WEV_KINDS[E.kind].name + ': ' + goldN(gold) + ' gold' + (got.length ? ', ' + got.join(', ') : '') + '.', '#ffd060');
        if (i === 0) { const F = faireOf(s.p); F.wevWins = (F.wevWins | 0) + 1; if (F.wevWins >= WEV_HERO_WINS && !F.own.includes('hero')) { F.own.push('hero'); banner('Hero of the Realm', 'A new title is yours', '#ff5a30'); log('Ten world events won: you earned the title Hero of the Realm (choose it in the Wardrobe, Esc menu).', '#ff5a30'); } else log('World events won: ' + F.wevWins + ' of ' + WEV_HERO_WINS + ' for the title Hero of the Realm.', '#ffb070'); }
        s.dirty = true;
      } finally { SRV.enterSes(was); }
    } else if (SRV.prizeHook) { try { SRV.prizeHook(c.key, c.n.toLowerCase(), gold, (i < 3 ? (i + 1) + ['st', 'nd', 'rd'][i] + ' place' : 'a share') + ' in the ' + WEV_KINDS[E.kind].name); } catch (e) { } }
  });
  SRV.tell(WEV_KINDS[E.kind].name + ' in ' + ZONES[E.z].name + ' is over.' + (top.length ? ' Top 3: ' + top.join(', ') + '.' : ' Nobody took part.'), WEV_KINDS[E.kind].col, WEV_KINDS[E.kind].name + ' is over');
  console.log('[event] ' + E.kind + ' over: ' + L.slice(0, 5).map(c => c.n + ' ' + Math.round(c.v)).join(', '));
  SRV.wevLast = E; SRV.wev = null;
};
// what a player is shown: [kind, land, x, y, seconds left, stage, my share, my place, how many, counts half, warning, champion id, champion name]
SRV.wevView = function (s) {
  const E = SRV.wev, W = SRV.wevWarn;
  if (!E && W && W.at > Date.now()) return [W.kind, W.z, R1(W.x), R1(W.y), Math.round((W.at - Date.now()) / 1000), '', 0, 0, 0, 0, 1, 0, ''];
  if (!E) return 0;
  if (!s._wevT || Date.now() - s._wevT > 900) { s._wevT = Date.now(); const L = [...E.contrib.values()].sort((a, b) => b.v - a.v), k = s.p.name.toLowerCase(), i = L.findIndex(c => c.n.toLowerCase() === k); s._wevV = [i >= 0 ? Math.round(L[i].v) : 0, i + 1, L.length]; }
  return [E.kind, E.z, R1(E.x), R1(E.y), Math.max(0, Math.round((E.end - Date.now()) / 1000)), E.stage, s._wevV[0], s._wevV[1], s._wevV[2], wevWeight(s.p.level, E.z) < 1 ? 1 : 0, 0, E.champ && !E.champ.dead ? E.champ.nid : 0, E.champ ? E.champ.name : ''];
};

// ----- healing another player: the one you have selected, on your map, alive and within 12 tiles -----
if (typeof healOther === 'function') {
  SRV.healTarget = function (p) { const s = p && p._ses; if (!s || !s.ftName || s.ftName === p.name.toLowerCase()) return undefined; for (const o of SRV.sessions.values()) if (o.inst === s.inst && !o.sessionGone && o.p.name.toLowerCase() === s.ftName) return o.p; return null; };
  healTargetOf = function (p) { const q = SRV.healTarget(p); if (q === undefined) return null; if (!q || q.dead || Math.hypot(q.x - p.x, q.y - p.y) > 12) return false; return q; };
  healRangeWhy = function (p, ab) { if (!(ab.amount || ab.hot || ab.cleanse) || ab.mana) return ''; const q = SRV.healTarget(p); if (q === undefined) return ''; if (!q) return 'Out of range'; if (q.dead) return 'Target is dead'; return Math.hypot(q.x - p.x, q.y - p.y) > 12 ? 'Out of range' : ''; };
  healCredit = function (healer, target, amount) { if (SRV.wevHeal) SRV.wevHeal(healer, target, amount); };
}

// ----- loot: the killer's (and each party member's own share) for the first minute, then anyone's until it is gone -----
// (works with the game code of the version before too: the server may run for a few minutes with the previous game
// version, until a new version goes live and it restarts onto it)
SRV.LOOT_OWN = typeof LOOT_OWN_T === 'number' ? LOOT_OWN_T : 60;
SRV.anyLoot = typeof anyLoot === 'function' ? anyLoot : function (m) { if (hasLoot(m)) return true; if (m.lootFor) for (const v of m.lootFor.values()) if (hasLoot(v)) return true; return false; };
SRV.lootFree = function (src) { const c = src && (src.corpseOf || src); return !!(c && c.dead && c.deathT >= SRV.LOOT_OWN); };
SRV.canLoot = function (src, p) { return !!src && (src.lootOwner === p || SRV.lootFree(src)); };
// the loot list a player opens on a corpse: their own, or (once it is free) whatever is left on it
SRV.lootSrcFor = function (m, p) {
  const own = m.lootOwner === p ? m : m.lootFor && m.lootFor.get(p);
  if (own && hasLoot(own)) return own;
  if (m.deathT < SRV.LOOT_OWN) return null;
  if (hasLoot(m)) return m;
  if (m.lootFor) for (const v of m.lootFor.values()) if (hasLoot(v)) return v;
  return null;
};
// 65536: I can loot it; 131072: there is loot on it that is not mine (yet)
SRV.lootFlags = function (m, p) { if (!SRV.anyLoot(m)) return 0; return SRV.lootSrcFor(m, p) ? 65536 : 131072; };

// ===== community goals: one goal a week for everyone (Monday 00:00 to Sunday 23:59, Amsterdam time) =====
SRV.hasGoal = typeof GOALS !== 'undefined' && typeof goalWorth === 'function' && typeof GOAL_NOW !== 'undefined'; // (the previous game version may not have it yet)
SRV.goal = { wk: '', id: '', got: {}, donors: {}, stage: 0, carry: null, last: null, owed: {} }; SRV.goalDirty = false; SRV.goalEnd = { wk: '', at: 0 };
// when a week ends (the next Monday 00:00 in Amsterdam), in ms
SRV.goalWeekEnd = function (wk) {
  if (SRV.goalEnd.wk === wk) return SRV.goalEnd.at;
  let t = Date.parse(wk + 'T00:00:00Z') + 6 * 864e5; if (!Number.isFinite(t)) return Date.now() + 864e5;
  for (let i = 0; i < 80 && SRV.weekKey(t) === wk; i++) t += 36e5;
  t -= 36e5; for (let i = 0; i < 70 && SRV.weekKey(t) === wk; i++) t += 6e4;
  SRV.goalEnd = { wk, at: t }; return t;
};
// a new week: the old goal is closed (prizes, and the next week's bonus if it was finished), the new one begins
SRV.goalRoll = function () {
  if (!SRV.hasGoal) return;
  const wk = SRV.weekKey(Date.now()), Q = SRV.goal; if (Q.wk === wk) return;
  let last = Q.last || null; const owed = Q.owed && typeof Q.owed === 'object' ? Q.owed : {};
  let carry = Q.carry && Q.carry.wk === wk ? Q.carry : null;
  if (Q.wk) {
    const g = goalById(Q.id), f = goalFrac(g, Q.got), total = goalTotal(g), next = SRV.weekKey(SRV.goalWeekEnd(Q.wk) + 6e4);
    if (f >= 1 && next === wk) carry = { wk, pct: GOAL_NEXT_PCT, gather: GOAL_NEXT_GATHER };
    const L = Object.values(Q.donors || {}).filter(e => e && e.v > 0).sort((a, b) => b.v - a.v || a.at - b.at);
    L.forEach((e, i) => {
      const title = i < 3, gift = e.v >= total * GOAL_GIFT_SHARE; if (!title && !gift) return;
      const o = owed[e.k] || (owed[e.k] = { gifts: 0, title: false, why: [] });
      if (gift) o.gifts = (o.gifts | 0) + 1; if (title) o.title = true;
      if (o.why.length < 6) o.why.push(title ? (i + 1) + ['st', 'nd', 'rd'][i] + ' donor to ' + g.name : 'you gave to ' + g.name);
      console.log('[goal] week ' + Q.wk + ': ' + e.n + ' gave ' + e.v + (title ? ' (' + (i + 1) + ')' : ''));
    });
    last = { wk: Q.wk, id: g.id, frac: Math.round(f * 1000) / 1000, top: L.slice(0, 3).map(e => [e.n, e.v]) };
    console.log('[goal] week ' + Q.wk + ' closed: ' + g.name + ' ' + Math.round(f * 100) + '%');
  }
  const ng = goalForWeek(wk);
  SRV.goal = { wk, id: ng.id, got: {}, donors: {}, stage: 0, carry, last, owed }; SRV.goalDirty = true;
  if (Q.wk) SRV.tell('A new community goal: ' + ng.name + '. Hand in items at the Goal Board on the Pyrehold square.' + (carry ? ' Last week\'s goal was finished: +' + carry.pct + '% EXP, drops and gold and +' + carry.gather + '% gathering all week!' : ''), '#e8c470', 'Community Goal');
};
// the bonus right now, set into the game every second (and sent to the browsers)
SRV.goalApply = function () {
  const Q = SRV.goal, st = Q.stage | 0, c = Q.carry && Q.carry.wk === Q.wk ? Q.carry : null;
  GOAL_NOW.pct = Math.max(st ? GOAL_STAGES[st - 1].pct : 0, c ? c.pct : 0); GOAL_NOW.gather = c ? c.gather : 0;
  GOAL_NOW.frac = goalFrac(goalById(Q.id), Q.got); GOAL_NOW.id = Q.id; GOAL_NOW.at = SRV.goalWeekEnd(Q.wk);
};
SRV.goalTick = function () {
  SRV.goalRoll(); SRV.goalApply();
  for (const s of SRV.sessions.values()) { const o = SRV.goal.owed[s.p.name.toLowerCase()]; if (o) SRV.goalGiveOwed(s, o); }
};
// prizes for a donor who is online: the title, and the thank-you gift (gold, and a chance at a Greater orb)
SRV.goalGiveOwed = function (s, o) {
  const p = s.p, F = faireOf(p), got = [];
  if (o.title) { if (FAIRE_TITLES.patron && !F.own.includes('patron')) F.own.push('patron'); o.title = false; got.push('the title Patron of Pyrehold (choose it in the Wardrobe, Esc menu)'); }
  while ((o.gifts | 0) > 0) {
    const items = []; // (the gift's orb is now part of its gold)
    if (items.length) {
      const bag = p.bag.map(x => x && Object.assign({}, x)), st = s.save && s.save.stash ? s.save.stash.map(x => x && Object.assign({}, x)) : null;
      let ok = true; for (const x of items) if (!addToContainer(bag, x) && !(st && addToContainer(st, x))) ok = false;
      if (!ok) { s.out.push(['log', 'Your bags and stash are full: free a slot for your community goal gift.', '#ff8060']); break; }
      for (let i = 0; i < bag.length; i++) p.bag[i] = bag[i]; if (st) for (let i = 0; i < st.length; i++) s.save.stash[i] = st[i];
    }
    const gold = Math.round(chestGold(p.level) * 8) + (Math.random() < 0.5 ? ORB_GOLD[2] : 0); p.gold += gold; o.gifts--;
    got.push(goldN(gold) + ' gold' + (items.length ? ' and a ' + itemName(items[0]) : ''));
  }
  if (got.length) { s.out.push(['banner', 'Community Goal', 'Thank you for your help!', '#e8c470']); s.out.push(['log', 'Community goal (' + (o.why || []).join(', ') + '): you receive ' + got.join(', ') + '.', '#e8c470']); }
  if (!(o.gifts > 0) && !o.title) delete SRV.goal.owed[p.name.toLowerCase()];
  SRV.goalDirty = true; s.dirty = true;
};
// near the Goal Board in the open world
SRV.nearGoal = function () { const p = P_, B = G.world && G.world.goalBoard; return !!(B && SRV.inst === SRV.world && !p.dead && Math.hypot(p.x - B.x, p.y - B.y) < 7); };
SRV.goalView = function (s) {
  const Q = SRV.goal, g = goalById(Q.id), L = Object.values(Q.donors).sort((a, b) => b.v - a.v || a.at - b.at), k = s.p.name.toLowerCase(), i = L.findIndex(e => e.k === k);
  return { wk: Q.wk, id: g.id, got: Q.got, top: L.slice(0, 10).map(e => [e.n, e.v]), me: i >= 0 ? [L[i].v, i + 1] : null, n: L.length, stage: Q.stage | 0, pct: GOAL_NOW.pct, gather: GOAL_NOW.gather, left: Math.max(0, SRV.goalWeekEnd(Q.wk) - Date.now()), last: Q.last };
};
if (SRV.hasGoal) {
  ACT.goalBoard = function () { const s = SRV.ses; if (!s) return; const now = Date.now(); if (now - (s.gbAt || 0) < 500) return; s.gbAt = now; SRV.goalRoll(); s.out.push(['gb', SRV.goalView(s)]); };
  // give: 'all:ore' / 'all:herb' / 'all:mat' (everything of that kind in your bags), or one kind of item (goalItemKey)
  ACT.goalGive = function (key) {
    const s = SRV.ses, p = P_; if (!s || !SRV.nearGoal()) return;
    SRV.goalRoll();
    const Q = SRV.goal, g = goalById(Q.id), all = /^all:(ore|herb|mat)$/.exec(key);
    let given = 0, n = 0; const what = {};
    for (let i = 0; i < p.bag.length; i++) {
      const it = p.bag[i], w = goalWorth(it); if (!w || !g.need[w.k]) continue;
      if (all ? w.k !== all[1] : goalItemKey(it) !== key) continue;
      const room = g.need[w.k] - (Q.got[w.k] || 0); if (room <= 0) continue;
      const take = Math.min(it.qty, Math.ceil(room / w.each)), pts = take * w.each;
      Q.got[w.k] = (Q.got[w.k] || 0) + pts; given += pts; n += take; what[itemName(it)] = (what[itemName(it)] || 0) + take;
      if (take >= it.qty) p.bag[i] = null; else it.qty -= take;
    }
    if (!given) { log(Object.keys(g.need).every(k => (Q.got[k] || 0) >= g.need[k]) ? 'The goal is already finished. Thank you!' : 'You have nothing the goal still needs for that.', '#ff8060'); s.out.push(['gb', SRV.goalView(s)]); return; }
    const k = p.name.toLowerCase(), e = Q.donors[k] || (Q.donors[k] = { k, n: p.name, v: 0 });
    e.v += given; e.n = p.name; e.at = Date.now(); SRV.goalDirty = true; s.dirty = true;
    log('You give ' + Object.entries(what).map(([nm, q]) => nm + ' x' + q).join(', ') + ' to the community goal (+' + fmt(given) + ').', '#e8c470'); sfx('coin');
    const st = goalStage(goalFrac(g, Q.got));
    if (st > (Q.stage | 0)) {
      Q.stage = st; const S = GOAL_STAGES[st - 1];
      SRV.tell(st === GOAL_STAGES.length ? 'The community goal "' + g.name + '" is finished! +' + S.pct + '% EXP, drops and gold for everyone, and all of next week +' + GOAL_NEXT_PCT + '% and +' + GOAL_NEXT_GATHER + '% gathering.' : 'The community goal "' + g.name + '" reached ' + Math.round(S.at * 100) + '%! +' + S.pct + '% EXP, drops and gold for everyone until the end of the week.', '#e8c470', 'Community Goal');
      console.log('[goal] ' + g.name + ': stage ' + st);
    }
    SRV.goalApply(); s.out.push(['gb', SRV.goalView(s)]);
  };
}
SRV.goalLoad = function (d) { if (d && typeof d === 'object' && typeof d.wk === 'string') SRV.goal = { wk: d.wk, id: typeof d.id === 'string' ? d.id : '', got: d.got && typeof d.got === 'object' ? d.got : {}, donors: d.donors && typeof d.donors === 'object' ? d.donors : {}, stage: d.stage | 0, carry: d.carry || null, last: d.last || null, owed: d.owed && typeof d.owed === 'object' ? d.owed : {} }; };

// ===== moving to a new game version without a restart (gs/worker.js): how a player stands, and the open world =====
// liveOf / liveApply: health, mana, buffs, cooldowns, where (the open world or the Gala grounds), the party. Kept
// small and plain (version 1); a newer game version must still read it.
SRV.liveOf = function (s) {
  const p = s.p, I = s.inst, faire = !!(SRV.faire && I && I === SRV.faire.inst), buffs = [];
  for (const b of p.buffs || []) {
    if (!b || !b.id) continue; const o = {};
    for (const k in b) { const v = b[k]; if (k === 'by' || k === 'icon' || typeof v === 'function') continue; if (v && typeof v === 'object' && k !== 'mods') continue; o[k] = v; }
    if (b.icon && b.icon.id && ABIL_BY_ID[b.icon.id] === b.icon) o.iconId = b.icon.id;
    else if (b.icon && typeof b.icon === 'object') { try { o.iconObj = JSON.parse(JSON.stringify(b.icon)); } catch (e) { } }
    try { buffs.push(JSON.parse(JSON.stringify(o))); } catch (e) { }
  }
  const cds = {}; for (const k in p.cds) if (p.cds[k] > 0) cds[k] = p.cds[k];
  return { v: 1, name: String(p.name || ''), where: I === SRV.world ? 'w' : faire ? 'faire' : 'run', x: p.x, y: p.y, hp: p.hp, mp: p.mp, absorb: p.absorb || 0, dead: !!p.dead, buffs, cds,
    gcd: p.gcd || 0, potCd: p.potCd || 0, combatT: p.combatT || 0, back: s.returnPos ? { x: s.returnPos.x, y: s.returnPos.y } : null, party: s.party || null, ft: s.ftName || null,
    move: Object.keys(s.move || {}).filter(k => s.move[k]), q: s.lastSeq | 0, tgt: p.target && p.target.nid && !p.target.dead ? p.target.nid : 0, atk: !!p.attacking, at: Date.now() };
};
SRV.liveApply = function (s, L) {
  if (!L || L.v !== 1) return;
  if (L.name !== undefined && String(L.name).toLowerCase() !== String(s.p.name || '').toLowerCase()) return; // (kept per account: only for the same character, not one switched to on the character screen)
  const p = s.p, age = Math.max(0, (Date.now() - (+L.at || Date.now())) / 1000); if (age > 120) return; // too long ago: as from the save
  const ok = (x, y) => Number.isFinite(x) && Number.isFinite(y);
  if (L.where === 'faire' && SRV.hasFaire && SRV.faire.open && SRV.faire.inst && ok(L.x, L.y) && !SRV.faire.inst.map.blocked(L.x, L.y)) {
    const I = SRV.faire.inst; if (SRV.insts.get(I.id) !== I) SRV.insts.set(I.id, I);
    SRV.joinInst(s, I, L.x, L.y); s.returnPos = L.back && ok(L.back.x, L.back.y) ? { x: L.back.x, y: L.back.y } : null;
  } else if (L.where === 'w' && ok(L.x, L.y) && !SRV.world.map.blocked(L.x, L.y)) { p.x = L.x; p.y = L.y; }
  withPlayer(p, function () {
    const keep = [];
    for (const b of L.buffs || []) {
      if (!b || typeof b !== 'object' || typeof b.id !== 'string' || !b.mods || typeof b.mods !== 'object') continue;
      const o = Object.assign({}, b); o.t = (+o.t || 0) - age; if (!(o.t > 0)) continue;
      if (o.iconId && ABIL_BY_ID[o.iconId]) o.icon = ABIL_BY_ID[o.iconId]; else if (o.iconObj) o.icon = o.iconObj;
      delete o.iconId; delete o.iconObj; keep.push(o);
    }
    p.buffs = keep; calcStats(p);
    for (const k in L.cds || {}) { const v = +L.cds[k] - age; if (v > 0 && typeof k === 'string' && k.length < 40) p.cds[k] = v; }
    p.gcd = Math.max(0, (+L.gcd || 0) - age); p.potCd = Math.max(0, (+L.potCd || 0) - age); p.combatT = (+L.combatT || 0) + age;
    if (L.dead) { p.dead = true; p.hp = 0; }
    else { p.hp = Math.max(1, Math.min(p.st.maxHp, Math.round(+L.hp || p.st.maxHp))); p.mp = Math.max(0, Math.min(p.st.maxMp, +L.mp || 0)); p.absorb = Math.max(0, +L.absorb || 0); }
  });
  if (L.party && typeof L.party === 'object' && typeof L.party.id === 'string' && Array.isArray(L.party.mem)) s.party = { id: L.party.id.slice(0, 40), mem: L.party.mem.slice(0, 4).map(x => String(x).toLowerCase().slice(0, 20)) };
  if (typeof L.ft === 'string') s.ftName = L.ft.toLowerCase().slice(0, 20);
  if (Array.isArray(L.move)) { s.move = {}; for (const k of L.move) if (Object.values(SRV.MOVE).includes(k)) s.move[k] = true; }
  s.lastSeq = L.q | 0; s._tgt = +L.tgt || 0; s._atk = !!L.atk;
  s.dirty = true;
};
// after taking over the world: everyone's target again (monsters keep their ids)
SRV.liveTargets = function () { for (const s of SRV.sessions.values()) { if (!s._tgt) continue; const m = s.inst && SRV.findMon(s.inst, s._tgt); if (m && !m.dead) { s.p.target = m; s.p.attacking = !!s._atk; } s._tgt = 0; } };
// the open world: every spawn's monster (alive: where and how hurt; dead: when it comes back), corpses that still hold
// loot, opened chests and picked ore/herbs. Taken over only when the new version's world is the very same.
SRV.worldSig = function () { const W = SRV.world.map; let h = W.spawns.length; for (const sp of W.spawns) h = (h * 31 + (sp.lvl | 0) * 7 + String(sp.type).length + Math.floor(sp.x) * 3 + Math.floor(sp.y)) % 2147483647; return W.spawns.length + ':' + W.objects.length + ':' + h; };
SRV.worldStateOf = function () {
  const W = SRV.world.map, ix = new Map(); W.spawns.forEach((sp, i) => ix.set(sp, i));
  const mons = [], corpses = [], objs = [], name = q => q && q.name ? String(q.name).toLowerCase() : null;
  W.spawns.forEach((sp, i) => {
    const m = sp.mon;
    if (m && !m.dead) mons.push([i, 'a', m.x, m.y, m.maxHp > 0 ? m.hp / m.maxHp : 1, m.nid | 0]);
    else if (sp.respawnT !== undefined) mons.push([i, 'r', sp.respawnT]);
  });
  for (const m of SRV.world.monsters) {
    if (!m.dead || !m.sp || !ix.has(m.sp) || !SRV.anyLoot(m)) continue;
    const lf = []; if (m.lootFor) for (const [q, v] of m.lootFor) if (hasLoot(v)) lf.push([name(q), v.loot]);
    try { corpses.push(JSON.parse(JSON.stringify([ix.get(m.sp), m.x, m.y, m.deathT, name(m.lootOwner), m.loot || [], lf, m.nid | 0]))); } catch (e) { }
  }
  W.objects.forEach((o, i) => { if ((o.type === 'wchest' || o.type === 'chest') && o.opened) objs.push([i, o.type, 'o', o.respawnT === undefined ? null : o.respawnT]); else if (o.type === 'node' && o.depleted) objs.push([i, 'node', 'd', o.respawnT || 0]); });
  let drops = []; try { drops = JSON.parse(JSON.stringify(SRV.world.drops.filter(d => d && (d.item || d.gold)).map(d => ({ x: d.x, y: d.y, item: d.item || null, gold: d.gold || 0 })))); } catch (e) { }
  return { v: 1, sig: SRV.worldSig(), mons, corpses, objs, drops, nid: SRV.nid };
};
SRV.worldStateApply = function (S) {
  if (!S || S.v !== 1) return false;
  // the monsters carry over when the spawns are the very same; chests and ore/herbs only when the list of things is too
  const mine = SRV.worldSig().split(':'), theirs = String(S.sig || '').split(':');
  if (mine[0] !== theirs[0] || mine[2] !== theirs[2]) return false; // a changed world starts fresh
  const sameObjs = mine[1] === theirs[1];
  const I = SRV.world, W = I.map, byName = new Map(); SRV.nid = Math.max(SRV.nid, +S.nid || 0); for (const s of SRV.sessions.values()) byName.set(s.p.name.toLowerCase(), s.p);
  const was = SRV.inst; SRV.enterInst(I);
  try {
    for (const e of S.mons) {
      const sp = W.spawns[e[0]]; if (!sp) continue;
      if (e[1] === 'r') { const m = sp.mon; if (m) { const k = I.monsters.indexOf(m); if (k >= 0) I.monsters.splice(k, 1); sp.mon = null; } sp.respawnT = +e[2] || 0; }
      else if (e[1] === 'a') { let m = sp.mon; if (!m || m.dead) { m = spawnMonster(sp, W); I.monsters.push(m); sp.respawnT = undefined; } if (!W.blocked(e[2], e[3])) { m.x = e[2]; m.y = e[3]; } m.hp = Math.max(1, Math.round(m.maxHp * Math.min(1, Math.max(0, +e[4] || 0)))); if (e[5] > 0) m.nid = e[5]; }
    }
    for (const c of S.corpses) {
      const sp = W.spawns[c[0]]; if (!sp) continue; const keep = sp.mon, m = spawnMonster(sp, W); sp.mon = keep;
      m.dead = true; m.hp = 0; m.deathT = +c[3] || 0; if (c[7] > 0) m.nid = c[7]; m.x = c[1]; m.y = c[2]; m.loot = Array.isArray(c[5]) ? c[5] : []; m.lootOwner = byName.get(c[4]) || null;
      for (const [n, loot] of c[6] || []) { const q = byName.get(n); if (q && Array.isArray(loot) && loot.length) (m.lootFor || (m.lootFor = new Map())).set(q, { nid: m.nid, x: m.x, y: m.y, def: m.def, name: m.name, loot, lootOwner: q, corpseOf: m }); }
      if (SRV.anyLoot(m)) I.monsters.push(m);
    }
    if (sameObjs) for (const [i, type, st, t] of S.objs) { const o = W.objects[i]; if (!o || o.type !== type) continue; if (st === 'o') { o.opened = true; if (t !== null) o.respawnT = t; } else if (st === 'd') { o.depleted = true; o.respawnT = t; } }
    for (const d of S.drops || []) if (d && Number.isFinite(d.x) && Number.isFinite(d.y)) I.drops.push(Object.assign({ x: d.x, y: d.y, fx: d.x, fy: d.y, t: 1, id: uid() }, d.item ? { item: d.item } : { gold: +d.gold || 0 }));
  } finally { if (was) SRV.enterInst(was); }
  return true;
};

// ===== network: monster ids, what each player is sent, what each player may do =====
SRV.nid = 0;
{ const sm0 = spawnMonster; spawnMonster = function (sp, map) { const m = sm0(sp, map); m.nid = ++SRV.nid; return m; }; }
const R1 = v => Math.round(v * 100) / 100, R0 = v => Math.round(v);
// a monster's spawn: its index in the map's spawn list (the browser has the very same list), or -1 (adds, bosses...)
SRV.spIdx = function (m, map) { if (!m.sp || !map.spawns) return -1; if (m.sp._ix === undefined) map.spawns.forEach((x, i) => { x._ix = i; }); return m.sp._ix === undefined ? -1 : m.sp._ix; };
SRV.mFlags = function (m) {
  return (m.dead ? 1 : 0) | (m.state === 'chase' ? 2 : 0) | (m.state === 'return' ? 4 : 0) | (m.stun > 0 || m.frozenT > 0 ? 8 : 0) | (m.sleepT > 0 ? 16 : 0) | (m.fearT > 0 ? 32 : 0) | (m.banishT > 0 ? 64 : 0) | (m.enraged ? 128 : 0)
    | (m.elite ? 1024 : 0) | (m.named !== undefined && m.named !== null && m.named !== false ? 2048 : 0) | (m.boss ? 4096 : 0) | (m.add ? 8192 : 0) | (m.slowT > 0 ? 16384 : 0) | (m.frozenT > 0 ? 32768 : 0);
};
// a reference the browser can resolve: a monster (number), a player ('p:name') or nothing
SRV.ref = function (o) { if (!o) return null; if (o.nid) return o.nid; if (o.isPlayer && o.name) return 'p:' + o.name; return null; };
// an effect / particle as plain data (live references become ids)
SRV.plain = function (o) {
  const r = {}; for (const k in o) { const v = o[k]; if (v === null || v === undefined || typeof v === 'function') continue; if (typeof v === 'object') { if (k === 'ses') continue; const id = SRV.ref(v); if (id !== null) r[k] = { ref: id }; else if (Array.isArray(v) && v.every(x => typeof x === 'number')) r[k] = v; continue; } r[k] = typeof v === 'number' ? Math.round(v * 1000) / 1000 : v; }
  return r;
};
SRV.DEB_KEYS = typeof DEB_KEYS !== 'undefined' ? DEB_KEYS : ['stun', 'sleepT', 'fearT', 'banishT', 'frozenT', 'slowT', 'slowF', 'chainedT', 'silenceT', 'pacifyT', 'fireVulnT', 'fireVulnPct', 'ignitedT', 'vulnT', 'vulnPct', 'stackT', 'stacks', 'stackPct', 'weakT', 'weakPct', 'healRedT', 'healRedPct'];
SRV.buffs = function (p) { return p.buffs.map(b => [b.id, b.name || '', R1(b.t), R1(b.dur || b.t), b.mods || {}, b.icon && b.icon.id && ABIL_BY_ID[b.icon.id] === b.icon ? b.icon.id : null]); };
SRV.outfit = function (p) { try { return JSON.stringify(playerOutfit(p)); } catch (e) { return ''; } };
SRV.VIEW = 34; // tiles: what a player is sent (the screen shows about 20 tiles each way at the widest zoom)
SRV.snap = function (s) {
  const p = s.p, I = s.inst, V2 = SRV.VIEW * SRV.VIEW, near = I && I.arena ? () => true : (x, y) => (x - p.x) * (x - p.x) + (y - p.y) * (y - p.y) < V2; // (in the Arena: the whole arena, so nobody vanishes across it)
  const cds = {}; for (const k in p.cds) if (p.cds[k] > 0) cds[k] = R1(p.cds[k]);
  const me = { x: p.x, y: p.y, hp: R1(p.hp), mp: R1(p.mp), mhp: R0(p.st.maxHp), mmp: R0(p.st.maxMp), dead: !!p.dead, lv: p.level, xp: p.xp, eb: p.expBank, gold: p.gold,
    gcd: R1(p.gcd), pc: R1(p.potCd || 0), cd: cds, cast: p.casting ? [p.casting.ab.id, R1(p.casting.t), R1(p.casting.dur)] : null, bf: SRV.buffs(p), tg: SRV.ref(p.target), at: !!p.attacking,
    abs: R0(p.absorb || 0), rc: p.recall ? [R1(p.recall.t), p.recall.dur, p.recall.hall ? 1 : 0] : null, god: p.god ? 1 : 0, ohk: p.ohk ? 1 : 0, pk: p.picking ? [p.picking.label || '', R1(p.picking.t), R1(p.picking.dur), p.picking.kind || '', p.picking.tool || '', R1(p.picking.o.x), R1(p.picking.o.y), p.picking.o.name || '', p.picking.caught === undefined ? -1 : p.picking.caught] : null, cq: p.craftQ || null, ct: R1(Math.min(99, p.combatT)), act: p.act ? [p.act.kind, R1(p.act.t), R1(p.act.dur)] : null, f: p.facing, d: p.dir | 0, mv: !!p.moving, st: p.stealthT > 0 ? 1 : 0, q: s.lastSeq | 0 };
  const pl = [];
  for (const q of I.players) {
    if (q === p || !near(q.x, q.y)) continue;
    const ok = SRV.outfit(q), e = [q.name, R1(q.x), R1(q.y), q.dir | 0, q.facing, q.moving ? 1 : 0, q.act ? q.act.kind : 0, Math.round(q.hp / q.st.maxHp * 100), q.dead ? 1 : 0, q.cls, q.gender, q.level, q.stealthT > 0 ? 1 : 0, SRV.towerTag(q), SRV.cosTag(q)];
    if (s.outfits.get(q.name) !== ok) { s.outfits.set(q.name, ok); e.push(ok); }
    pl.push(e);
  }
  const mo = [];
  for (const m of I.monsters) {
    const skin = m.dead && typeof skinWait === 'function' && skinWait(m); // (a looted beast that can still be skinned stays in view too)
    if (!near(m.x, m.y) || (m.dead && m.deathT > 6 && !SRV.anyLoot(m) && !skin)) continue; // (a corpse with loot on it stays in view until it is looted or gone)
    const lf = m.dead ? SRV.lootFlags(m, p) | (skin ? 262144 : 0) : 0;
    mo.push([m.nid, SRV.spIdx(m, I.map), m.type, m.lvl, R1(m.x), R1(m.y), R0(m.hp), R0(m.maxHp), SRV.mFlags(m) | lf, m.facing < 0 ? 1 : 0, m.act ? m.act.kind : 0, m.dead ? R1(m.deathT) : 0]);
  }
  const pr = []; for (const x of I.projs) if (near(x.x, x.y)) pr.push([R1(x.x), R1(x.y), R1(x.z || 0), x.col || '#fff', x.size || 4, x.style || '', x.arrow ? 1 : 0, R1(x.ang || 0), x.enemy ? 1 : 0, ...SRV.projVel(x), x.ab && x.ab.id === 'parrow' ? 1 : 0]);
  const te = []; for (const x of I.teles) if (near(x.x, x.y)) te.push([R1(x.x), R1(x.y), R1(x.r), R1(x.t), R1(x.dur), x.col || '#f00', x.player ? 1 : 0]);
  const zn = []; for (const x of I.zonesFx) if (near(x.x, x.y)) zn.push(SRV.plain({ kind: x.kind, x: x.x, y: x.y, r: x.r, col: x.col, t: x.t, vx: x.vx, vy: x.vy }));
  // new effects, particles (nearest first, at most 80) and texts (mine, and nobody's) this tick
  const fx = []; for (const x of I.effects) if (near(x.x, x.y)) fx.push(SRV.plain(x));
  let pa = I.parts.filter(x => !x.trail && near(x.x, x.y)); // (a shot's trail is drawn by the browser itself, every frame)
  if (pa.length > 80) pa = pa.sort((a, b) => ((a.x - p.x) ** 2 + (a.y - p.y) ** 2) - ((b.x - p.x) ** 2 + (b.y - p.y) ** 2)).slice(0, 80);
  pa = pa.map(x => [R1(x.x), R1(x.y), R1(x.z), R1(x.vx), R1(x.vy), R1(x.vz), R1(x.life), x.col, R1(x.size), (x.add ? 1 : 0) | (x.float ? 2 : 0) | (x.streak ? 4 : 0)]);
  const tx = []; for (const x of I.texts) if ((!x.ses || x.ses === s) && near(x.x, x.y)) tx.push([R1(x.x), R1(x.y), R1(x.z), x.text, x.col, x.size]);
  const so = []; for (const x of I.sounds) if ((!x[4] || x[4] === s) && (x[2] === undefined || near(x[2], x[3]))) so.push([x[0], x[1], x[2] === undefined ? null : R1(x[2]), x[3] === undefined ? null : R1(x[3])]);
  const ev = s.out.splice(0);
  const out = { t: 's', tk: SRV.tk, map: NET_KEY(I), me, pl, mo, pr, te, zn, fx, pa, tx, so, ev };
  // the debuffs on my target (with their time left), for the icons under the target frame
  { const m = p.target; if (m && !m.dead && m.nid && I.monsters.includes(m)) { const d = {}; for (const k of SRV.DEB_KEYS) if (m[k]) d[k] = typeof m[k] === 'number' ? R1(m[k]) : m[k];
      if (m.dots && m.dots.length) d.dots = m.dots.slice(0, 8).map(x => ({ dps: R0(x.dps), t: R1(x.t), col: x.col || '', explode: x.explode ? 1 : 0 }));
      const sig = m.nid + JSON.stringify(d); if (sig !== s.tdSig || SRV.tk % 10 === 0) { s.tdSig = sig; out.td = [m.nid, d]; } } else if (s.tdSig) { s.tdSig = ''; out.td = [0, {}]; } }
  // the buffs of the players near me (sent when they change): [key, name, ends (seconds, epoch)]
  { const pb = {}; let any = false; s.pbSig = s.pbSig || new Map();
    const seenQ = new Set(); for (const q of I.players) { if (q === p || !near(q.x, q.y)) continue; seenQ.add(q.name);
      const bf = (q.buffs || []).slice(0, 8).map(b => [b.prof ? 'p:' + b.prof : b.icon && b.icon.id && ABIL_BY_ID[b.icon.id] ? 'a:' + b.icon.id : '-', String(b.name || '').slice(0, 24), Math.round(Date.now() / 1000 + (b.t || 0))]);
      const sig = bf.map(e => e[0] + e[1] + Math.round(e[2] / 3)).join('|'); if (s.pbSig.get(q.name) !== sig) { s.pbSig.set(q.name, sig); pb[q.name] = bf; any = true; } }
    for (const n of [...s.pbSig.keys()]) if (!seenQ.has(n)) s.pbSig.delete(n); // (out of view: sent again when back)
    if (any) out.pb = pb; }
  if (s.dirty || SRV.tk % 4 === 0) { s.dirty = false; const c = SRV.charData(s); if (c !== s.lastChar) { s.lastChar = c; out.ch = c; } }
  const L = s.lootSrc; if (L && (!hasLoot(L) || !SRV.canLoot(L, p) || Math.hypot(L.x - p.x, L.y - p.y) > 5)) s.lootSrc = null;
  out.lt = s.lootSrc ? [s.lootSrc.nid || ('o' + I.map.objects.indexOf(s.lootSrc)), s.lootSrc.loot] : null;
  // chests, crates and gathering spots near me: open, empty, used up (and a crate's new look after it refills)
  const ob = []; I.map.objects.forEach((o, i) => { if ((o.type === 'chest' || o.type === 'wchest' || o.type === 'node') && near(o.x, o.y)) ob.push([i, o.opened ? 1 : 0, o.loot && o.loot.length ? 1 : 0, o.depleted ? 1 : 0, o.tier === undefined ? -1 : o.tier, o.name || '', o.loot && o.loot.length && o.lootOwner === p ? 1 : 0]); });
  out.ob = ob;
  out.ig = SRV.gatesFor(s);
  // things on the ground I can pick up (sent when they change)
  const dr = []; for (const d of I.drops) if ((!d.dOwner || d.dOwner === p.name) && near(d.x, d.y)) dr.push([d.id, R1(d.x), R1(d.y), d.gold || 0, d.gold ? null : d.item]);
  const dk = JSON.stringify(dr); if (dk !== s.lastDr) { s.lastDr = dk; out.dr = dr; }
  // my own wares at the merchant I have open
  const shp = s.shopOpen && s.shops && s.shops.get(s.shopOpen);
  if (shp && shp.stock && dist(p, s.shopOpen) < 8) { const k = JSON.stringify(shp.stock); if (k !== s.shopSent) { s.shopSent = k; out.sh = [I.map.objects.indexOf(s.shopOpen), shp.stock]; } } else s.shopSent = '';
  out.tr = SRV.tradeView(s);
  out.dn = I.dungeon !== undefined ? [I.dungeon, I.seed, I.lvl] : null;
  out.tw = I.tower ? [I.tower.floor, I.tower.seed, I.tower.cleared ? 1 : 0] : null;
  if (I.delve) { const st = dvState(I.map), t = st.t; st.t = 0; const k = JSON.stringify(st); st.t = t; out.dv = [I.delve.depth, I.delve.seed, I.delve.n, k !== s.dvSent ? st : null, t]; s.dvSent = k; } else out.dv = null; // (Grimpyre 2.0: the Delving)
  if (SRV.hasWev) out.we = SRV.wevView(s);
  if (SRV.hasGoal) out.cg = [GOAL_NOW.pct, GOAL_NOW.gather, Math.max(0, GOAL_NOW.at - Date.now()), Math.round(GOAL_NOW.frac * 1000), GOAL_NOW.id];
  if (SRV.hasFaire) { out.fo = SRV.faire.open ? 1 : 0; out.ft = SRV.today; out.fm = I === SRV.faire.inst ? 1 : 0; out.fg = I.fg ? [I.fg.game, I.fg.seed, R1(Math.max(0, I.fg.end - G.time)), I.fg.score, I.fg.wave] : null; }
  if (I.dungeon !== undefined) { const ex = I.map.bossDead ? I.map.objects.filter(o => o.type === 'exit' && !o.stairs).pop() : null; out.dg = [I.map.bossDead ? 1 : 0, ex ? [ex.x, ex.y] : null]; }
  return out;
};
// everything of the character the browser shows in its windows (as JSON text; sent only when it changed)
SRV.CHAR_KEYS = ['pk', 'arena', 'bb', 'bag', 'equip', 'gold', 'quests', 'ws', 'skills', 'alloc', 'bought', 'expBank', 'level', 'xp', 'prof', 'bar', 'tower', 'cos', 'fish', 'tmog', 'gearV', 'profR', 'mains', 'bags', 'formulas', 'profV'];
SRV.charData = function (s) { const p = s.p, o = {}; if (SRV.hasArena && SRV.arena) { let best = 0; for (const lk in SRV.arena.lad) { const e = (SRV.arena.lad[lk] || {})[SRV.aKey(p.name)]; if (e && e.w + e.l + e.d > 0 && e.r > best) best = e.r; } p.arena = best; } for (const k of SRV.CHAR_KEYS) o[k] = p[k]; o.stash = s.save.stash; return JSON.stringify(o); };
function NET_KEY(I) { return I.id; }
// ----- what a player may send (everything is checked: the browser is never trusted) -----
SRV.MOVE = { u: 'moveUp', d: 'moveDown', l: 'moveLeft', r: 'moveRight' };
SRV.findMon = function (I, id) { id = +id; if (!id) return null; for (const m of I.monsters) if (m.nid === id) return m; return null; };
SRV.input = function (s, a) {
  const p = s.p, I = s.inst; if (!Array.isArray(a) || typeof a[0] !== 'string') return;
  const num = (v, lo, hi) => { v = +v; return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : null; };
  switch (a[0]) {
    case 'mv': { // keys held: a string of u/d/l/r
      const k = String(a[1] || ''); s.move = {}; for (const c of k.slice(0, 4)) if (SRV.MOVE[c]) s.move[SRV.MOVE[c]] = true; G.move = s.move; break; }
    case 'go': { // walk to a spot (click to move)
      const x = num(a[1], 0, I.map.w - 1), y = num(a[2], 0, I.map.h - 1); if (x === null || y === null || p.dead) break;
      if (Math.hypot(x - p.x, y - p.y) > 60) break;
      p.path = I.map.findPath(p.x, p.y, x, y, 4000); p.interact = null; p.moveTarget = null;
      if (p.recall && p.path && p.path.length) cancelRecall();
      break; }
    case 'st': p.path = null; break; // stop walking
    case 'tg': { // select a target (a monster near me) or nothing
      if (a[1] === null || a[1] === undefined) { p.target = null; p.attacking = false; break; }
      const m = SRV.findMon(I, a[1]); if (m && !m.dead && Math.hypot(m.x - p.x, m.y - p.y) < 40) { if (p.target !== m) { p.target = m; p.queued = null; } } break; }
    case 'at': p.attacking = !!a[1] && !!p.target; break;
    case 'ab': { // use the ability in bar slot i, aimed at a spot (ground spells, dashes)
      const i = a[1] | 0; if (i < 0 || i >= p.bar.length) break;
      const x = num(a[2], 0, I.map.w - 1), y = num(a[3], 0, I.map.h - 1); if (x !== null && y !== null) { s.mouse.wx = x; s.mouse.wy = y; G.mouse = s.mouse; }
      useAbility(i); break; }
    case 'pot': if (a[1] === 'hp' || a[1] === 'mp') usePotion(a[1]); break;
    case 'rsp': if (p.dead) respawn(); break; // back to town after dying
    case 'do': { // an action (see 08j_actions.js): named, with checked arguments
      const name = String(a[1] || ''), args = Array.isArray(a[2]) ? a[2] : [];
      if (!Object.prototype.hasOwnProperty.call(ACT_ARGS, name) || !actArgsOk(name, args)) break;
      if (p.dead && name !== 'acceptQuest' && name !== 'mbView') break; // (the Party Finder can be read while dead)
      try { const r = ACT[name].apply(null, args); if (name === 'upgradeByUid' || name === 'socketByUid') s.out.push(['res', name, r === undefined ? null : r]); } catch (e) { console.log('action ' + name + ' failed: ' + (e && e.stack || e)); }
      s.dirty = true; break; }
    case 'lo': { // open the loot of a corpse (mine, next to me)
      const m = SRV.findMon(I, a[1]); G.lootSrc = s.lootSrc = null;
      const src = m && m.dead ? SRV.lootSrcFor(m, p) : null;
      if (src && Math.hypot(m.x - p.x, m.y - p.y) < 4) G.lootSrc = s.lootSrc = src;
      else if (m && m.dead && SRV.anyLoot(m) && !src) s.out.push(['log', "This loot isn't yours.", '#ff8060']);
      break; }
    case 'lc': G.lootSrc = s.lootSrc = null; break; // loot window closed
    case 'tr': SRV.tradeInput(s, a); break;
    case 'pt': { // my party, as my browser has it (counts only when the other members say the same)
      const id = typeof a[1] === 'string' ? a[1].slice(0, 40) : null, mem = Array.isArray(a[2]) ? a[2].slice(0, 4).map(x => String(x).toLowerCase().slice(0, 20)) : [];
      s.party = id && mem.length > 1 && mem.includes(p.name.toLowerCase()) ? { id, mem } : null; break; }
    case 'ft': s.ftName = typeof a[1] === 'string' && a[1] ? a[1].toLowerCase().slice(0, 20) : null; break; // the player I have selected (my heals go to them)
    case 'rr': SRV.resetRun(s); break;
    case 'soc': { // my friends, their names, my guild and guild application (kept by the pages of the players involved): saved with my character
      const o = a[1]; if (!o || typeof o !== 'object' || Array.isArray(o)) break;
      let j = ''; try { j = JSON.stringify(o); } catch (e) { break; } if (j.length > 60000) break;
      const str = (v, n) => typeof v === 'string' && v.length <= n;
      if (Array.isArray(o.friends) && o.friends.length <= 200 && o.friends.every(v => str(v, 24))) p.friends = o.friends.slice();
      if (o.fnames && typeof o.fnames === 'object' && !Array.isArray(o.fnames) && Object.keys(o.fnames).length <= 200 && Object.entries(o.fnames).every(([k, v]) => str(k, 24) && str(v, 24))) p.fnames = Object.assign({}, o.fnames);
      if (o.guild === null || (o.guild && typeof o.guild === 'object' && !Array.isArray(o.guild) && str(o.guild.id, 40) && str(o.guild.name, 24))) p.guild = o.guild ? JSON.parse(JSON.stringify(o.guild)) : null;
      if (o.guildApp === null || (o.guildApp && typeof o.guildApp === 'object' && !Array.isArray(o.guildApp) && JSON.stringify(o.guildApp).length <= 2000)) p.guildApp = o.guildApp ? JSON.parse(JSON.stringify(o.guildApp)) : null;
      s.dirty = true; break; }
    case 'bar': { // the action bar layout: only this class's abilities
      if (!Array.isArray(a[1])) break; const own = new Set(classAbilities(p.cls).map(x => x.id));
      p.bar = a[1].slice(0, BAR_SIZE).map(x => typeof x === 'string' && own.has(x) ? x : null); while (p.bar.length < BAR_SIZE) p.bar.push(null); break; }
  }
};
// ===== the Arena: queues, matches (every match on its own new map), ratings, the weekly ladders and their prizes =====
// A player in a match is, for the other team, a stand-in "monster" (MONSTERS.arena_foe) that follows them: the other
// team's abilities target and hit it as they would a monster, and whatever hits it is turned into a hit on the player
// (at ARENA_DMG, through the player's own armour, dodging, shields...). While a player acts, the only monsters on the
// map are the other team's stand-ins, so nobody can hit themself or their team. Stuns, freezes, sleeps and fears on a
// stand-in become a short stun of the player (then a few seconds when they cannot be stunned again); slows a slow.
// Against boosting: opponents are picked by the server; repeat wins against the same opponent within a day count for
// less and then nothing; players from the same internet connection fight without rating; a winner gets no rating when
// the other side dealt no damage at all; leaving is a loss; a weekly prize needs 10 matches against 5 opponents; the
// owner can see who the top players fought and take a player off a ladder for the week.
SRV.hasArena = false; // (Grimpyre 2.0: no PvP, no Arena)
SRV.hasWev = false; // (Grimpyre 2.0: no world events: they belong to the old open world, and 2.0 has only the hub)
SRV.arena = { wk: '', lad: {}, last: null, owed: {}, struck: {} }; SRV.arenaDirty = false;
SRV.aq = []; SRV.aMatches = new Map(); SRV.aSeq = 0;
SRV.aKey = function (n) { return String(n || '').toLowerCase(); };
// a player's line on a ladder this week
SRV.aEntry = function (lk, p, make) {
  const L = SRV.arena.lad[lk] || (make ? (SRV.arena.lad[lk] = {}) : null); if (!L) return null;
  const k = SRV.aKey(p.name); let e = L[k];
  if (!e && make) e = L[k] = { n: p.name, r: ARENA_START, w: 0, l: 0, d: 0, m: 0, foes: {}, wins: {}, at: Date.now() };
  return e || null;
};
SRV.aRating = function (lk, p) { const e = SRV.aEntry(lk, p, false); return e ? e.r : ARENA_START; };
// who a team fought (the names of the other team, in order): one key per opponent or opposing team
SRV.aFoeKey = function (team) { return team.map(s => SRV.aKey(s.p.name)).sort().join('+'); };
// may this entry's weekly prize be given (enough real fighting, not taken off the ladder)
SRV.aEligible = function (lk, e) { return e.m >= ARENA_PRIZE_MIN.matches && Object.keys(e.foes || {}).length >= ARENA_PRIZE_MIN.foes && !((SRV.arena.struck[lk] || []).includes(SRV.aKey(e.n))); };
SRV.aSorted = function (lk) { const L = SRV.arena.lad[lk] || {}; return Object.values(L).filter(e => e.w + e.l + e.d > 0).sort((a, b) => b.r - a.r || b.w - a.w || a.at - b.at); };
// ----- the week: Monday 00:00 (Amsterdam time) the ladders close, prizes are kept for everyone until they are online -----
SRV.arenaRoll = function () {
  if (!SRV.hasArena) return;
  const wk = SRV.weekKey(Date.now()), A = SRV.arena; if (A.wk === wk) return;
  const owed = A.owed && typeof A.owed === 'object' ? A.owed : {}; let last = A.last || null;
  if (A.wk) {
    last = { wk: A.wk, top: {} };
    for (const lk of Object.keys(A.lad || {})) {
      const [mode, b] = lk.split(':').map(Number); if (!ARENA_MODES.includes(mode) || !ARENA_BRACKETS[b]) continue;
      const all = SRV.aSorted(lk), L = all.filter(e => SRV.aEligible(lk, e));
      last.top[lk] = L.slice(0, 5).map(e => [e.n, e.r, e.w, e.l]);
      L.slice(0, 20).forEach((e, i) => {
        const rank = i + 1, k = SRV.aKey(e.n), o = owed[k] || (owed[k] = { marks: 0, gold: 0, items: [], titles: [], why: [] });
        o.marks += arenaWeekMarks(rank);
        const P = ARENA_PRIZES[i];
        if (P) {
          for (let j = 0; j < P.gems; j++) o.items.push({ kind: 'gem', gem: pick(GEM_KEYS), tier: P.gemT, qty: 1 });
          o.gold += arenaPrizeGold(b, rank) + P.orbs * ORB_GOLD[P.orbT]; // (what were orbs: their gold)
        }
        if (rank <= 3 && !o.titles.includes('agladiator')) o.titles.push('agladiator');
        if (rank === 1 && !o.titles.includes('agrand')) o.titles.push('agrand');
        if (o.why.length < 8) o.why.push('rank ' + rank + ' in ' + arenaModeName(mode) + ' ' + arenaBracketName(b));
        console.log('[arena] week ' + A.wk + ' ' + arenaModeName(mode) + ' ' + arenaBracketName(b) + ': ' + rank + '. ' + e.n + ' (' + e.r + ')');
      });
    }
    console.log('[arena] week ' + A.wk + ' closed');
  }
  SRV.arena = { wk, lad: {}, last, owed, struck: {} }; SRV.arenaDirty = true;
  if (A.wk) SRV.tell('A new Arena week begins: the ladders start again. Last week\'s top players receive their prizes when they are online.', '#e0a060', 'The Arena');
};
SRV.arenaGiveOwed = function (s, o) {
  const p = s.p, F = faireOf(p), got = [];
  for (const t of (o.titles || []).splice(0)) if (FAIRE_TITLES[t] && !F.own.includes(t)) { F.own.push(t); got.push('the title ' + FAIRE_TITLES[t].name); }
  if (o.marks > 0) { F.am = arenaMarks(p) + o.marks; got.push(o.marks + ' Arena Marks'); o.marks = 0; }
  o.gold = (o.gold || 0) + SRV.legacyOut(o);
  if (o.gold > 0) { p.gold += o.gold; got.push(goldN(o.gold) + ' gold'); o.gold = 0; }
  const left = [];
  for (const x of o.items || []) {
    const it = Object.assign({ uid: uid() }, x), bag = p.bag.map(y => y && Object.assign({}, y)), st = s.save && s.save.stash ? s.save.stash.map(y => y && Object.assign({}, y)) : null;
    if (addToContainer(bag, it)) { for (let i = 0; i < bag.length; i++) p.bag[i] = bag[i]; got.push(itemName(it)); }
    else if (st && addToContainer(st, it)) { for (let i = 0; i < st.length; i++) s.save.stash[i] = st[i]; got.push(itemName(it) + ' (in your stash)'); }
    else left.push(x);
  }
  o.items = left;
  if (got.length) { s.out.push(['banner', 'The Arena', 'Your weekly prize', '#e0a060']); s.out.push(['log', 'Arena prize (' + (o.why || []).join(', ') + '): ' + got.join(', ') + '.' + (left.length ? ' Your bags and stash are full: free a slot for the rest.' : ''), '#e0a060']); }
  else if (left.length && !s._aFullT) { s._aFullT = true; s.out.push(['log', 'Your Arena prize is waiting: free a slot in your bags or stash.', '#ff8060']); }
  if (!left.length) delete SRV.arena.owed[SRV.aKey(p.name)];
  SRV.arenaDirty = true; s.dirty = true;
};
SRV.arenaLoad = function (d) {
  if (!d || typeof d !== 'object' || typeof d.wk !== 'string') return;
  const obj = v => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  SRV.arena = { wk: d.wk, lad: obj(d.lad), last: d.last || null, owed: obj(d.owed), struck: obj(d.struck) };
};
// ----- the queue -----
SRV.aNear = function () { const p = P_, A = G.world && G.world.arenaSite; return !!(A && SRV.inst === SRV.world && !p.dead && Math.hypot(p.x - A.x, p.y - A.y) < 7); };
SRV.aTeamOf = function (s, mode) { // the players who queue together: me alone, or my whole party (exactly mode players)
  if (mode === 1) return [s];
  if (!s.party) return null;
  const out = [s];
  for (const n of s.party.mem) { if (n === SRV.aKey(s.p.name)) continue; const o = SRV.sesByName(n); if (o && !o.sessionGone && SRV.partyMates(s, o)) out.push(o); }
  return out.length === s.party.mem.length ? out : null;
};
SRV.aReady = function (s) { return !!(s && !s.sessionGone && SRV.sessions.get(s.key) === s && s.inst === SRV.world && !s.p.dead && !s.ar && !SRV.tradeOf(s)); };
SRV.aTell = function (team, msg, col) { for (const s of team) s.out.push(['log', msg, col || '#e0a060']); };
SRV.aDequeue = function (Q, why) { const i = SRV.aq.indexOf(Q); if (i >= 0) SRV.aq.splice(i, 1); for (const s of Q.team) if (s.aq === Q) s.aq = null; if (why) SRV.aTell(Q.team, why, '#ff9060'); };
SRV.aQueue = function (s, mode) {
  const p = s.p;
  if (!SRV.hasArena || !ARENA_MODES.includes(mode)) return;
  if (s.ar) { log('You are in an Arena match already.', '#ff8060'); return; }
  if (s.aq) { log('You are in the Arena queue already.', '#ff8060'); return; }
  if (!SRV.aNear()) { log('Talk to the Arena Master in the Arena Quarter (south of Pyrehold) to join the queue.', '#ff8060'); return; }
  const team = SRV.aTeamOf(s, mode);
  if (!team) { log(mode === 1 ? '' : 'For ' + arenaModeName(mode) + ' you need a party of exactly ' + mode + ' players, all online.', '#ff8060'); return; }
  if (team.length !== mode) { log('For ' + arenaModeName(mode) + ' you need a party of exactly ' + mode + ' players (yours has ' + team.length + ').', '#ff8060'); return; }
  for (const o of team) {
    if (o.p.level < ARENA_MIN_LVL) { log(o.p.name + ' is below level ' + ARENA_MIN_LVL + ': the Arena opens at level ' + ARENA_MIN_LVL + '.', '#ff8060'); return; }
    if (o.aq || o.ar) { log(o.p.name + ' is already in the Arena queue or in a match.', '#ff8060'); return; }
    if (!SRV.aReady(o)) { log(o.p.name + ' must be in the open world (not in a dungeon or the Gala), and alive.', '#ff8060'); return; }
  }
  const b = arenaBracket(Math.max(...team.map(o => o.p.level))), lk = arenaLadderKey(mode, b);
  const Q = { mode, b, lk, team, since: Date.now(), r: Math.round(team.reduce((a, o) => a + SRV.aRating(lk, o.p), 0) / team.length) };
  SRV.aq.push(Q); for (const o of team) o.aq = Q;
  SRV.aTell(team, (mode === 1 ? 'You join' : p.name + ' puts your team in') + ' the Arena queue: ' + arenaModeName(mode) + ', ' + arenaBracketName(b) + '. You can keep playing in the open world; the match starts when an opponent is found.');
};
// pair teams: same mode and bracket, close in rating (the allowed gap grows the longer they wait); never the same
// opponent twice in a row while anyone else is waiting
SRV.aMatchmake = function () {
  const now = Date.now();
  for (const Q of SRV.aq.slice()) { // a team that broke up (left, logged out, party changed) leaves the queue
    const gone = Q.team.find(s => s.sessionGone || SRV.sessions.get(s.key) !== s);
    if (gone) { SRV.aDequeue(Q, gone.p.name + ' is no longer online: you have left the Arena queue.'); continue; }
    if (Q.mode > 1) { const T = SRV.aTeamOf(Q.team[0], Q.mode); if (!T || T.length !== Q.mode || T.some(s => !Q.team.includes(s))) SRV.aDequeue(Q, 'Your party changed: you have left the Arena queue.'); }
  }
  const groups = new Map();
  for (const Q of SRV.aq) { if (!Q.team.every(SRV.aReady)) continue; const k = Q.lk; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(Q); }
  for (const L of groups.values()) {
    L.sort((a, b) => a.since - b.since);
    const used = new Set();
    for (const A of L) {
      if (used.has(A)) continue;
      let best = null, bd = Infinity;
      const others = L.filter(B => B !== A && !used.has(B));
      for (const B of others) {
        const wait = Math.max(now - A.since, now - B.since) / 1000, gap = Math.min(1000, 100 + wait * 8), d = Math.abs(A.r - B.r);
        if (d > gap) continue;
        const again = A.team.some(s => s.aLast === SRV.aFoeKey(B.team)) || B.team.some(s => s.aLast === SRV.aFoeKey(A.team));
        if (again && others.length > 1) continue;
        if (d < bd) { bd = d; best = B; }
      }
      if (!best) continue;
      used.add(A); used.add(best);
      SRV.aDequeue(A); SRV.aDequeue(best);
      SRV.arenaBegin(A, best);
    }
  }
};
// ----- a match: a new map of its own, the two teams, their stand-ins -----
SRV.arenaBegin = function (A, B) {
  const seed = Math.floor(Math.random() * 1e9), map = genArenaMap(A.mode, seed), id = 'a' + (++SRV.aSeq) + ':' + seed;
  const I = SRV.newInst(id, map, []);
  const M = { id, I, mode: A.mode, b: A.b, lk: A.lk, seed, teams: [A.team, B.team], foes: [[], []], prox: new Map(), dmg: [0, 0], dmgBy: {}, phase: 'count', start: G.time + ARENA_COUNT, end: G.time + ARENA_COUNT + ARENA_FIGHT, out: new Set(), result: null };
  M.r = [A.r, B.r];
  // players from the same internet connection on both sides: the match is fought, but gives no rating
  // (an address shared by more than 4 players online is a shared network, or the server sees everyone through one address: ignored)
  const per = new Map(); for (const o of SRV.sessions.values()) if (o.ip) per.set(o.ip, (per.get(o.ip) || 0) + 1);
  const ips = t => new Set(M.teams[t].map(s => s.ip).filter(x => x && per.get(x) <= 4)); const i0 = ips(0); M.rated = ![...ips(1)].some(x => i0.has(x));
  I.arena = M; SRV.aMatches.set(id, M);
  const wasI = SRV.inst;
  try {
    SRV.enterInst(I);
    M.teams.forEach((team, t) => team.forEach((s, k) => {
      const p = s.p, spot = arenaStart(t, k);
      const T = SRV.tradeOf(s); if (T) SRV.tradeEnd(T, p.name + ' went to the Arena — trade cancelled.');
      s.returnPos = { x: p.x, y: p.y }; s.ar = { M, team: t, spot };
      p.recall = null; p.picking = null; p.attacking = false; p.target = null; p.path = null; p.interact = null; p.casting = null; G.lootSrc = s.lootSrc = null;
      SRV.joinInst(s, I, spot.x, spot.y);
      p.dead = false; p.hp = p.st.maxHp; p.mp = p.st.maxMp; p.buffs = p.buffs.filter(b => !b.mods || !(b.mods.arenaStun || b.id === 'arslow' || b.id === 'arimm'));
      const m = spawnMonster({ type: 'arena_foe', lvl: p.level, x: spot.x, y: spot.y, noRespawn: true }, map);
      m.arenaP = p; m.aM = M; m.aTeam = t; m.name = p.name; m.state = 'chase'; m.hp = p.hp; m.maxHp = p.st.maxHp;
      M.foes[1 - t].push(m); M.prox.set(s, m);
    }));
  } finally { if (wasI) SRV.enterInst(wasI); }
  for (let t = 0; t < 2; t++) {
    const them = M.teams[1 - t].map(s => s.p.name + ' (level ' + s.p.level + ')').join(', ');
    for (const s of M.teams[t]) {
      s.out.push(['banner', 'The Arena', arenaModeName(M.mode) + ' · ' + arenaBracketName(M.b) + ' · the fight starts in ' + ARENA_COUNT + ' seconds', '#e0a060']);
      s.out.push(['log', 'Arena ' + arenaModeName(M.mode) + ' against ' + them + '. Get ready: the fight starts in ' + ARENA_COUNT + ' seconds.' + (M.rated ? '' : ' (Players on the same internet connection are on both sides: this match gives no rating.)'), '#e0a060']);
      s.dirty = true;
    }
  }
  console.log('[arena] ' + id + ' ' + arenaModeName(M.mode) + ' ' + arenaBracketName(M.b) + ': ' + M.teams.map(T => T.map(s => s.p.name).join('+')).join(' vs ') + (M.rated ? '' : ' (unrated)'));
};
SRV.aMembers = function (M) { const out = []; M.teams.forEach((T, t) => { for (const s of T) if (s.ar && s.ar.M === M) out.push(s); }); return out; };
SRV.aAlive = function (M, t) { return M.teams[t].filter(s => s.ar && s.ar.M === M && !M.out.has(s) && !s.p.dead).length; };
// a player who leaves (logs out, presses Leave): out of the match, counted with the losers
SRV.aLeave = function (s, why) {
  const A = s.ar; if (!A) return;
  const M = A.M, p = s.p;
  if (M.phase !== 'end') { M.out.add(s); const m = M.prox.get(s); if (m) m.dead = true; SRV.aTell(SRV.aMembers(M).filter(o => o !== s), p.name + ' has left the match.', '#ff9060'); }
  if (!M.left) M.left = new Set(); M.left.add(SRV.aKey(p.name));
  SRV.aRestore(s); s.ar = null;
  if (!s.sessionGone) { SRV.leaveToWorld(s); if (why) s.out.push(['log', why, '#ff9060']); }
  if (!SRV.aMembers(M).length) { if (M.phase !== 'end') console.log('[arena] ' + M.id + ' ended: everyone left'); SRV.aMatches.delete(M.id); SRV.insts.delete(M.I.id); } // (nobody left in it: the map closes; no result if it was not decided)
};
SRV.aRestore = function (s) { const p = s.p; p.dead = false; p.hp = p.st.maxHp; p.mp = p.st.maxMp; p.absorb = 0; p.target = null; p.attacking = false; p.casting = null; p.buffs = p.buffs.filter(b => !(b.mods && b.mods.arenaStun) && b.id !== 'arslow' && b.id !== 'arimm'); withPlayer(p, () => calcStats(p)); s.dirty = true; };
SRV.aCCKEYS = ['stun', 'frozenT', 'sleepT', 'fearT', 'banishT'];
// before the players act: the clock, the stand-ins follow their players, their effects tick, who has won
SRV.arenaPre = function (I, dt) {
  const M = I.arena; SRV.enterInst(I);
  if (M.phase === 'count' && G.time >= M.start) { M.phase = 'fight'; for (const s of SRV.aMembers(M)) { s.out.push(['banner', 'Fight!', arenaModeName(M.mode), '#ff7040']); s.out.push(['log', 'The fight has begun!', '#ff7040']); } I.sounds.push(['horn' in SOUNDS ? 'horn' : 'levelup', 0.8, undefined, undefined, null]); }
  for (const s of SRV.aMembers(M)) {
    const p = s.p, m = M.prox.get(s); if (!m) continue;
    if (s.inst !== I) { M.out.add(s); m.dead = true; if (!M.left) M.left = new Set(); M.left.add(SRV.aKey(p.name)); SRV.aRestore(s); s.ar = null; continue; } // (somehow on another map: out of the match)
    // knocked back (or pulled) by an ability of the other team: the player moves there too
    if (M.phase === 'fight' && m._sx !== undefined && Math.abs(m.x - m._sx) + Math.abs(m.y - m._sy) > 0.05 && !p.dead && !I.map.blocked(m.x, m.y)) { p.x = m.x; p.y = m.y; p.path = null; }
    m.x = m._sx = p.x; m.y = m._sy = p.y; m.facing = p.facing; m.lvl = p.level; m.maxHp = p.st.maxHp; m.hp = Math.max(0, p.hp); m.state = 'chase';
    m.dead = !!p.dead || M.out.has(s); if (m.dead) m.deathT = 0;
    if (M.phase !== 'fight' || m.dead) { m.dots.length = 0; for (const k of SRV.aCCKEYS) m[k] = 0; m.slowT = 0; m.slowF = 1; m._cc = false; continue; }
    // its damage over time, and how long the things on it last
    for (let i = m.dots.length - 1; i >= 0; i--) {
      const d = m.dots[i]; d.t -= dt; d.acc += dt; const ev = d.every || 1;
      if (d.acc >= ev) { d.acc -= ev; withPlayer(d.owner, () => hurtMonster(m, d.dps * ev, { col: d.col, small: true, dot: true })); }
      if (p.dead) { m.dots.length = 0; break; }
      if (d.t <= 0) { m.dots.splice(i, 1); if (d.explode) withPlayer(d.owner, () => dotExplode(m, d)); }
    }
    for (const k of ['slowT', 'healRedT', 'ignitedT', 'silenceT', 'chainedT', 'fireVulnT', 'vulnT', 'stackT', 'weakT', 'pacifyT', ...SRV.aCCKEYS]) if (m[k] > 0) m[k] = Math.max(0, m[k] - dt);
    if (!(m.slowT > 0)) m.slowF = 1;
    // stunned, frozen, asleep, afraid, banished: a short stun of the player, then a few seconds of being steadfast
    const cc = Math.max(...SRV.aCCKEYS.map(k => m[k] || 0));
    if (cc > 0 && !m._cc) {
      m._cc = true;
      if (p.buffs.some(b => b.mods && b.mods.ccImmune)) { for (const k of SRV.aCCKEYS) m[k] = 0; withPlayer(p, () => ftext(p.x, p.y, 'Steadfast', '#c8ffe0', 13, 70)); }
      else {
        const d = Math.min(cc, 1.5); for (const k of SRV.aCCKEYS) if (m[k] > 0) m[k] = Math.min(m[k], d);
        withPlayer(p, () => { addBuff({ id: 'arstun', name: 'Stunned', dur: d, mods: { arenaStun: 1 } }); addBuff({ id: 'arimm', name: 'Steadfast', dur: d + 4, mods: { ccImmune: 1 } }); p.casting = null; p.path = null; ftext(p.x, p.y, 'Stunned', '#ffd080', 14, 70); });
      }
    }
    if (cc <= 0) m._cc = false;
    // slowed
    if (m.slowT > 0 && m.slowF < 1 && m.slowT > (m._slowSeen || 0) + 0.01) {
      if (!p.buffs.some(b => b.mods && b.mods.ccImmune)) withPlayer(p, () => addBuff({ id: 'arslow', name: 'Slowed', dur: Math.min(m.slowT, 4), mods: { speed: -Math.min(0.6, 1 - m.slowF) } }));
    }
    m._slowSeen = m.slowT;
    // cleansed (by an ability that makes you immune to crowd control): the stun and slow end
    if (p.buffs.some(b => b.mods && b.mods.ccImmune && b.id !== 'arimm') && p.buffs.some(b => b.id === 'arslow' || (b.mods && b.mods.arenaStun))) { p.buffs = p.buffs.filter(b => b.id !== 'arslow' && !(b.mods && b.mods.arenaStun)); withPlayer(p, () => calcStats(p)); }
  }
  if (M.phase === 'fight' || M.phase === 'count') {
    const a0 = SRV.aAlive(M, 0), a1 = SRV.aAlive(M, 1);
    if (!a0 || !a1) SRV.arenaFinish(M, !a0 && !a1 ? -1 : a0 ? 0 : 1, 'ko');
    else if (M.phase === 'fight' && G.time >= M.end) SRV.arenaFinish(M, M.dmg[0] === M.dmg[1] ? -1 : M.dmg[0] > M.dmg[1] ? 0 : 1, 'time');
  } else if (M.phase === 'end' && G.time >= M.endAt) SRV.arenaClose(M);
};
// the result: ratings, Marks, the ladders (and the checks against boosting)
SRV.arenaFinish = function (M, win, how) {
  M.phase = 'end'; M.endAt = G.time + ARENA_END_T;
  const now = Date.now(), lk = M.lk, K = 32;
  const lost = t => win !== -1 && t !== win;
  // the losing side dealt no damage at all: the winners get no rating, and only a loss's Marks
  const thrown = win !== -1 && M.dmg[1 - win] <= 0;
  const E0 = 1 / (1 + Math.pow(10, (M.r[1] - M.r[0]) / 400));
  M.result = [];
  for (let t = 0; t < 2; t++) {
    const foeKey = M.teams[1 - t].map(s => SRV.aKey(s.p.name)).sort().join('+');
    const E = t === 0 ? E0 : 1 - E0, S0 = win === -1 ? 0.5 : win === t ? 1 : 0;
    for (const s of M.teams[t]) {
      const p = s.p, left = !!(M.left && M.left.has(SRV.aKey(p.name))), e = SRV.aEntry(lk, p, true), S = left ? 0 : S0;
      let factor = 1, note = '';
      // wins against the same opponent within a day: the 1st counts fully, the 2nd half, then no rating
      if (S === 1) {
        const W = e.wins[foeKey] = (e.wins[foeKey] || []).filter(x => now - x < 864e5);
        factor = W.length === 0 ? 1 : W.length === 1 ? 0.5 : 0; W.push(now);
        if (factor < 1) note = factor ? 'a repeat win against the same opponent today counts half' : 'repeat wins against the same opponent today give no rating';
      }
      if (!M.rated) { factor = 0; note = 'players on the same internet connection: no rating'; }
      if (S === 1 && thrown) { factor = 0; note = 'the other side did no damage: no rating'; }
      let dr = Math.round(K * (S - E) * (S >= 0.5 ? factor : 1)); if (!M.rated) dr = 0;
      e.r = Math.max(0, e.r + dr); e.n = p.name; e.at = e.at || now;
      if (S === 1) e.w++; else if (S === 0) e.l++; else e.d++;
      if (M.rated && !thrown && win !== -1 || (M.rated && win === -1 && M.dmg[0] > 0 && M.dmg[1] > 0)) { e.m++; e.foes[foeKey] = (e.foes[foeKey] || 0) + 1; } // (counts towards a weekly prize: a real fight)
      let marks = left ? 0 : S === 1 ? ARENA_MARKS.win : S === 0 ? ARENA_MARKS.loss : ARENA_MARKS.draw;
      if (!left && (!M.rated || (S === 1 && factor === 0))) marks = ARENA_MARKS.loss;
      if (marks && !s.sessionGone) { const F = faireOf(p); F.am = arenaMarks(p) + marks; s.dirty = true; }
      s.aLast = foeKey;
      if (S === 1 && M.rated && factor > 0 && !thrown && SRV.ghBump) SRV.ghBump(s, 'arena', 1); // (a guild contract: rated wins)
      M.result.push([p.name, t, dr, marks]);
      if (s.ar && s.ar.M === M && !s.sessionGone) {
        const head = win === -1 ? 'Draw' : S === 1 ? 'Victory!' : 'Defeat';
        const sub = (dr > 0 ? '+' : '') + dr + ' rating · +' + marks + ' Arena Marks';
        s.out.push(['banner', head, sub, S === 1 ? '#ffd060' : win === -1 ? '#e0c090' : '#ff7050']);
        s.out.push(['log', 'Arena ' + arenaModeName(M.mode) + ': ' + head.replace('!', '') + (how === 'time' ? ' (time is up: ' + (win === -1 ? 'both teams did the same damage' : 'the team that did more damage wins') + ')' : '') + '. Rating ' + e.r + ' (' + (dr >= 0 ? '+' : '') + dr + '), +' + marks + ' Arena Marks.' + (note ? ' (' + note + ')' : ''), '#e0a060']);
      }
    }
  }
  SRV.arenaDirty = true;
  // nobody can be hurt any more; everyone stands again at full health when they are sent back (SRV.arenaClose)
  for (const s of SRV.aMembers(M)) { const m = M.prox.get(s); if (m) m.dead = true; s.p.attacking = false; s.p.target = null; }
  console.log('[arena] ' + M.id + ' ' + (win === -1 ? 'draw' : 'won by ' + M.teams[win].map(s => s.p.name).join('+')) + ' (' + how + ', damage ' + Math.round(M.dmg[0]) + ' / ' + Math.round(M.dmg[1]) + (thrown ? ', no damage by the losers' : '') + ')');
};
SRV.arenaClose = function (M) {
  for (const s of SRV.aMembers(M)) { SRV.aRestore(s); s.ar = null; if (!s.sessionGone) SRV.leaveToWorld(s); }
  SRV.aMatches.delete(M.id); SRV.insts.delete(M.I.id);
};
SRV.arenaTick = function () {
  if (!SRV.hasArena) return;
  SRV.arenaRoll();
  for (const s of SRV.sessions.values()) { const o = SRV.arena.owed[SRV.aKey(s.p.name)]; if (o && s.inst === SRV.world) SRV.arenaGiveOwed(s, o); }
  SRV.aMatchmake();
  for (const M of SRV.aMatches.values()) if (!SRV.insts.has(M.I.id)) { for (const s of SRV.aMembers(M)) { s.ar = null; } SRV.aMatches.delete(M.id); } // (never a match on a map the server no longer runs)
};
// what the Arena Master's window shows
SRV.arenaView = function (s, mode, b) {
  const p = s.p, lk = arenaLadderKey(mode, b), L = SRV.aSorted(lk), k = SRV.aKey(p.name), i = L.findIndex(e => SRV.aKey(e.n) === k), e = i >= 0 ? L[i] : null;
  const struck = SRV.arena.struck[lk] || [];
  const v = { wk: SRV.arena.wk, mode, b, left: Math.max(0, SRV.goalWeekEnd(SRV.arena.wk) - Date.now()), top: L.slice(0, 20).map(x => [x.n, x.r, x.w, x.l, x.d, SRV.aEligible(lk, x) ? 1 : 0]), n: L.length,
    me: e ? [i + 1, e.r, e.w, e.l, e.d, e.m, Object.keys(e.foes || {}).length, SRV.aEligible(lk, e) ? 1 : 0] : null, last: SRV.arena.last, marks: arenaMarks(p), myB: arenaBracket(p.level) };
  if (staffLevel(p) >= 3) v.rep = L.slice(0, 20).map(x => [x.n, Object.entries(x.foes || {}).sort((a, c) => c[1] - a[1]).slice(0, 3), x.m, struck.includes(SRV.aKey(x.n)) ? 1 : 0]);
  return v;
};
SRV.aQState = function (s) { const Q = s.aq; return Q ? [Q.mode, Q.b, Math.round((Date.now() - Q.since) / 1000)] : null; };
if (SRV.hasArena) {
  ACT.arenaQueue = function (mode) { const s = SRV.ses; if (!s) return; SRV.aQueue(s, mode | 0); s.out.push(['aq', SRV.aQState(s)]); };
  ACT.arenaLeave = function () {
    const s = SRV.ses; if (!s) return;
    if (s.aq) { const Q = s.aq; SRV.aDequeue(Q); SRV.aTell(Q.team.filter(o => o !== s), s.p.name + ' left the Arena queue: your team is no longer queued.', '#ff9060'); log('You have left the Arena queue.', '#e0a060'); }
    else if (s.ar && s.ar.M.phase !== 'end') SRV.aLeave(s, 'You have left the match: it counts as a loss.');
    s.out.push(['aq', SRV.aQState(s)]);
  };
  ACT.arenaBoard = function (mode, b) {
    const s = SRV.ses; if (!s) return; const now = Date.now(); if (now - (s.abAt || 0) < 400) return; s.abAt = now;
    if (!ARENA_MODES.includes(mode) || !ARENA_BRACKETS[b]) return;
    SRV.arenaRoll(); s.out.push(['ab', SRV.arenaView(s, mode, b)]);
  };
  ACT.arenaBuy = function (id) {
    const s = SRV.ses, p = P_; if (!s || !SRV.aNear()) return;
    const it = arenaShopItem(id); if (!it) return;
    const F = faireOf(p); if (F.own.includes(id)) return;
    if (arenaMarks(p) < it.marks) { log('Not enough Arena Marks.', '#ff8060'); return; }
    F.am -= it.marks; F.own.push(id); s.dirty = true;
    log('You bought ' + it.name + ' for ' + fmt(it.marks) + ' Arena Marks. Wear it from the Wardrobe (Esc menu).', '#e0a060'); sfx('coin');
  };
  // the owner only: take a player off a ladder for this week (no prize), or put them back
  ACT.arenaStrike = function (mode, b, name, on) {
    const s = SRV.ses; if (!s || staffLevel(s.p) < 3 || !ARENA_MODES.includes(mode) || !ARENA_BRACKETS[b]) return;
    const lk = arenaLadderKey(mode, b), k = SRV.aKey(name), L = SRV.arena.struck[lk] || (SRV.arena.struck[lk] = []);
    if (on && !L.includes(k)) L.push(k); if (!on && L.includes(k)) L.splice(L.indexOf(k), 1);
    SRV.arenaDirty = true; console.log('[arena] ' + s.p.name + (on ? ' took ' : ' put back ') + name + (on ? ' off ' : ' on ') + 'the ' + lk + ' ladder');
    s.out.push(['ab', SRV.arenaView(s, mode, b)]);
  };
}
// ----- the game's own functions, in a match -----
{
  const inMatch = () => { const s = SRV.ses; return s && s.ar && s.inst === s.ar.M.I ? s.ar : null; };
  // while I act, the monsters on the map are the other team's stand-ins
  const es0 = SRV.enterSes; SRV.enterSes = function (s) { es0(s); const I = SRV.inst; if (I && I.arena) G.monsters = s && s.ar && s.ar.M === I.arena && s.inst === I ? I.arena.foes[s.ar.team] : I.monsters; };
  const ti0 = SRV.tickInst; SRV.tickInst = function (I, dt) { if (I.arena && I.players.length) SRV.arenaPre(I, dt); return ti0(I, dt); };
  const um0 = updateMonster; updateMonster = function (m, dt) { if (m.arenaP) return; return um0(m, dt); };
  const sm0 = separateMonsters; separateMonsters = function (act, map) { return sm0(act.some(m => m.arenaP) ? act.filter(m => !m.arenaP) : act, map); };
  const cg0 = corpseGone; corpseGone = function (m) { return m.arenaP ? false : cg0(m); };
  // a hit on a stand-in is a hit on its player
  const hm0 = hurtMonster; hurtMonster = function (m, amt, o) {
    if (!m || !m.arenaP) return hm0(m, amt, o);
    o = o || {}; const M = m.aM, q = m.arenaP, me = P_, A = me && me._ses && me._ses.ar;
    if (!M || M.phase !== 'fight' || !A || A.M !== M || A.team === m.aTeam || q.dead || m.dead || M.out.has(q._ses) || m.banishT > 0) return;
    let vul = 1; if (m.vulnT > 0) vul += m.vulnPct || 0; if (m.stackT > 0) vul += (m.stacks || 0) * (m.stackPct || 0);
    const a = Math.max(1, Math.round(amt * vul * ARENA_DMG)), ap = M.prox.get(me._ses);
    const src = { lvl: q.level, x: me.x, y: me.y, type: 'arena_foe', state: 'chase', dead: false, ranged: Math.hypot(me.x - q.x, me.y - q.y) > 3.5, weakT: ap ? ap.weakT : 0, weakPct: ap ? ap.weakPct : 0 };
    if (m.sleepT > 0) m.sleepT = 0;
    m.hitT = 0.12;
    const h0 = Math.max(0, q.hp), god = q.god; q.god = false;
    try { withPlayer(q, () => hurtPlayer(a, src)); } finally { q.god = god; }
    const dealt = Math.max(0, h0 - Math.max(0, q.hp));
    M.dmg[A.team] += dealt; M.dmgBy[me.name] = (M.dmgBy[me.name] || 0) + dealt;
    if (dealt && SETTINGS.dmgNums) ftext(m.x, m.y, String(Math.round(dealt)), o.col || (o.crit ? '#ffd040' : '#ffffff'), o.crit ? 20 : o.small ? 12 : 15, 70);
    m.hp = Math.max(0, q.hp); if (q.dead) { m.dead = true; m.deathT = 0; if (h0 > 0) { me.pk = (me.pk | 0) + 1; if (me._ses) me._ses.dirty = true; } } // (a knockout: one more Player Kill for whoever landed it)
  };
  // knocked out in a match: nothing is lost
  const gw0 = gearWear; gearWear = function (p, kind) { if (p && p._ses && p._ses.ar) return; return gw0(p, kind); };
  const pd0 = playerDie; playerDie = function () { const A = inMatch(); const r = pd0(); if (A && P_.dead) { const q = SRV.ses.out; for (let i = q.length - 1; i >= 0; i--) if (q[i][0] === 'log' && q[i][1] === 'You have been slain.') { q.splice(i, 1); break; } log('You have been knocked out. You come back at full health when the match ends.', '#ff9060'); SRV.aTell(SRV.aMembers(A.M).filter(o => o !== SRV.ses), P_.name + ' has been knocked out.', '#ffb080'); } return r; };
  const rs0 = respawn; respawn = function () { if (inMatch()) return; return rs0(); };
  if (typeof selfRez === 'function') { const sr0 = selfRez; selfRez = function (id) { if (inMatch()) { log('Nobody rises again in the Arena: wait for the match to end.', '#ff9060'); return; } return sr0(id); }; }
  const tt0 = travelTo; travelTo = function (id) { if (inMatch()) return; return tt0(id); };
  const ew0 = enterWorld; enterWorld = function (pos) { if (inMatch()) return; return ew0(pos); };
  // stunned: no walking, no attacking, no casting (only abilities that free you from crowd control)
  const stunned = p => p.buffs.some(b => b.mods && b.mods.arenaStun);
  const up0 = updatePlayer; updatePlayer = function (dt) {
    const s = SRV.ses, A = inMatch(), p = P_;
    if (!A) return up0(dt);
    if (stunned(p)) {
      const mv = G.move, md = G.mouse.down, at = p.attacking; G.move = {}; G.mouse.down = false; p.attacking = false; p.path = null; p.casting = null;
      try { up0(dt); } finally { G.move = mv; G.mouse.down = md; if (!p.dead) p.attacking = at && !!p.target; }
    } else up0(dt);
    // before the fight: each player stays by their starting place
    if (s.ar === A && A.M.phase === 'count') { const h = arenaHoldPos(A.spot, p.x, p.y); if (h) { p.x = h.x; p.y = h.y; } }
  };
  const ua0 = useAbility; useAbility = function (i) {
    const p = P_; if (!inMatch() || !stunned(p)) return ua0(i);
    const ab = barAb(p, i); if (ab && (ab.breakCC || ab.cleanse)) { const r = ua0(i); p.buffs = p.buffs.filter(b => b.id !== 'arslow' && !(b.mods && b.mods.arenaStun)); calcStats(p); return r; }
    ftext(p.x, p.y, 'Stunned', '#ffd080', 13, 70);
  };
  // heals go to your own team only
  if (SRV.healTarget) { const ht0 = SRV.healTarget; SRV.healTarget = function (p) { const q = ht0(p); const a = p && p._ses && p._ses.ar; if (q && a && (!q._ses || !q._ses.ar || q._ses.ar.M !== a.M || q._ses.ar.team !== a.team)) return undefined; return q; }; }
  // a save during a match: as if it had ended (full health, back where they came from)
  const so0 = SRV.saveOf; SRV.saveOf = function (s) {
    if (!s || !s.ar) return so0(s);
    const p = s.p, keep = { hp: p.hp, mp: p.mp, dead: p.dead, buffs: p.buffs };
    p.hp = p.st.maxHp; p.mp = p.st.maxMp; p.dead = false; p.buffs = p.buffs.filter(b => !(b.mods && b.mods.arenaStun) && b.id !== 'arslow' && b.id !== 'arimm');
    try { return so0(s); } finally { p.hp = keep.hp; p.mp = keep.mp; p.dead = keep.dead; p.buffs = keep.buffs; }
  };
  const lo0 = SRV.liveOf; SRV.liveOf = function (s) { const L = lo0(s); if (L && s.ar) { L.where = 'run'; L.dead = false; L.hp = s.p.st.maxHp; } return L; };
  // logging out: out of the queue, and out of a match (a loss)
  const rp0 = SRV.removePlayer; SRV.removePlayer = function (key) {
    const s = SRV.sessions.get(key);
    if (s) { s.sessionGone = true; if (s.aq) { const Q = s.aq; SRV.aDequeue(Q); SRV.aTell(Q.team.filter(o => o !== s), s.p.name + ' logged out: your team has left the Arena queue.', '#ff9060'); } if (s.ar) SRV.aLeave(s); }
    return rp0(key);
  };
  // the other team's stand-ins are the only monsters I am sent and can pick
  const fm0 = SRV.findMon; SRV.findMon = function (I, id) { if (!I.arena) return fm0(I, id); const A = SRV.ses && SRV.ses.ar; if (!A || A.M !== I.arena) return null; id = +id; for (const m of I.arena.foes[A.team]) if (m.nid === id) return m; return null; };
  const sn0 = SRV.snap; SRV.snap = function (s) {
    const out = sn0(s), I = s.inst;
    out.aq = SRV.aQState(s);
    if (I && I.arena && s.ar && s.ar.M === I.arena) {
      const M = I.arena, foes = M.foes[s.ar.team];
      for (const m of foes) out.mo.push([m.nid, -1, m.type, m.lvl, R1(m.x), R1(m.y), R0(m.hp), R0(m.maxHp), SRV.mFlags(m), m.facing < 0 ? 1 : 0, 0, 0]);
      const left = M.phase === 'count' ? M.start - G.time : M.phase === 'fight' ? M.end - G.time : M.endAt - G.time;
      out.ar = [M.mode, M.seed, s.ar.team, M.phase === 'count' ? 0 : M.phase === 'fight' ? 1 : 2, R1(Math.max(0, left)), M.b, foes.map(m => [m.nid, m.name]), R1(s.ar.spot.x), R1(s.ar.spot.y), Math.round(M.dmg[s.ar.team]), Math.round(M.dmg[1 - s.ar.team]), M.teams[s.ar.team].map(o => o.p.name)];
    }
    return out;
  };
}
// ===== Guilds and Guild Halls: the server keeps every guild (its leader, members and ranks) and its hall =====
// Founding, inviting, joining, ranks, removing, leaving and disbanding are decided here (the pages of the players only
// show the invitations and the guild's chat). The guild's hall: its level, what was deposited for the next one (and by
// whom), its colours and emblem, its shared stash, this week's contracts and Renown. Every hall is a map of its own.
SRV.hasHall = typeof genGuildHall === 'function';
SRV.gdb = { g: {}, dead: {}, wk: '', top: [], owed: {}, w1: 1 }; SRV.gdbDirty = false; // (w1: made after all guilds were removed once)
SRV.gk = function (n) { return String(n || '').trim().toLowerCase(); };
SRV.gOf = function (s) { const g = s && s.p && s.p.guild; return g && g.id ? SRV.gdb.g[g.id] || null : null; };
SRV.gRank = function (G, s) { const e = G && G.mem[SRV.gk(s.p.name)]; return e ? e.r : null; };
SRV.gOfficer = function (G, s) { const r = SRV.gRank(G, s); return r === 'Leader' || r === 'Officer'; };
SRV.gNew = function (id, name) {
  return { id, name, ld: null, mem: {}, gone: [], inv: {}, made: Date.now(), h: { lvl: 0, fund: {}, by: {}, stash: [], slog: [], her: { c: 0, em: -1 }, ct: null, rent: 0 } };
};
SRV.gHall = function (G) { const h = G.h || (G.h = {}); h.lvl = Math.max(0, Math.min(GH_MAX, h.lvl | 0)); h.fund = h.fund || {}; h.by = h.by || {}; h.stash = Array.isArray(h.stash) ? h.stash : []; h.slog = Array.isArray(h.slog) ? h.slog : []; h.her = h.her || { c: 0, em: -1 }; h.rent = h.rent | 0; return h; };
SRV.gLoad = function (d) {
  if (!d || typeof d !== 'object') return;
  const obj = v => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  SRV.gdb = { g: obj(d.g), dead: obj(d.dead), wk: typeof d.wk === 'string' ? d.wk : '', top: Array.isArray(d.top) ? d.top : [], owed: obj(d.owed) };
  if (d.arch1) SRV.gdb.arch1 = d.arch1; if (d.w1) SRV.gdb.w1 = d.w1;
  for (const G of Object.values(SRV.gdb.g)) { G.mem = obj(G.mem); G.gone = Array.isArray(G.gone) ? G.gone : []; G.inv = obj(G.inv); SRV.gHall(G); }
  // fixed gear: the Guild Stash's old gear becomes the new items; upgrade orbs in it become gold in the hall's fund
  for (const G of Object.values(SRV.gdb.g)) { const h = G.h, g = convertBox(h.stash, null); if (g) { h.fund.gold = (h.fund.gold || 0) + g; h.slog.push([Date.now(), 'Pyrehold', 'put', goldN(g) + ' gold (for the old upgrade orbs)']); SRV.gdbDirty = true; } }
  // once (December 2026): every guild is removed. Each guild's Guild Stash and the gold put toward its hall go to its leader
  // (handed over as bag space allows, like a guild reward); the members are told on their next login. A copy of every
  // guild is kept in arch1, so this can be undone.
  if (!SRV.gdb.w1) {
    const D = SRV.gdb, now = Date.now(), arch = {};
    for (const [id, G] of Object.entries(D.g)) {
      try { arch[id] = JSON.parse(JSON.stringify(G)); } catch (e) { }
      const mem = Object.keys(G.mem || {}), ld = mem.find(k => G.mem[k] && G.mem[k].r === 'Leader') || (G.ld && G.mem[G.ld] ? G.ld : null) || mem.find(k => G.mem[k] && G.mem[k].r === 'Officer') || mem[0] || null;
      const h = G.h || {}, gold = Math.max(0, Math.round(+(h.fund && h.fund.gold) || 0)), items = (Array.isArray(h.stash) ? h.stash : []).filter(x => x && typeof x === 'object');
      if (ld && (gold > 0 || items.length)) { const o = D.owed[ld] || (D.owed[ld] = { gold: 0, items: [], why: [] }); o.gold = (o.gold || 0) + gold; o.items = (o.items || []).concat(items); o.why = o.why || []; if (o.why.length < 6) o.why.push('the Guild Stash and hall gold of <' + G.name + '>'); }
      D.dead[id] = now;
      console.log('[guild] <' + G.name + '> removed (all guilds removed): ' + items.length + ' stash items and ' + gold + ' gold go to ' + (ld || 'nobody'));
    }
    D.arch1 = { at: now, g: arch }; D.g = {}; D.top = []; D.w1 = 1; SRV.gdbDirty = true;
  }
};
// what a member's page is told about their guild
SRV.gView = function (s) {
  const G = SRV.gOf(s); if (!G) return null;
  const on = new Set([...SRV.sessions.values()].map(o => SRV.gk(o.p.name)));
  return { id: G.id, name: G.name, rank: SRV.gRank(G, s), lvl: G.h.lvl, her: G.h.lvl >= 2 ? [G.h.her.c | 0, G.h.lvl >= 4 ? G.h.her.em : -1] : null,
    ro: Object.entries(G.mem).slice(0, 250).map(([k, e]) => [k, e.n, e.c, e.l, e.r, on.has(k) ? 1 : 0, e.at || 0]) };
};
// a character's guild, as the registry has it (and its page told)
SRV.gSync = function (s, msg, col) {
  const p = s.p, G = SRV.gOf(s), k = SRV.gk(p.name);
  if (G && G.mem[k]) { const apps = p.guild && p.guild.id === G.id && p.guild.apps ? p.guild.apps : undefined; p.guild = { id: G.id, name: G.name, rank: G.mem[k].r }; if (apps) p.guild.apps = apps; }
  else p.guild = null;
  s.dirty = true; s.out.push(['gu', SRV.gView(s), msg || '', col || '']);
  // removed from the guild while in its hall: back to the world
  if (s.inst && s.inst.ghid && (!p.guild || p.guild.id !== s.inst.ghid)) SRV.leaveToWorld(s);
};
SRV.gPush = function (G, msg, col, but) { for (const s of SRV.sessions.values()) if (s.p.guild && s.p.guild.id === G.id && s !== but) SRV.gSync(s, msg, col); };
SRV.gTell = function (G, msg, col) { for (const s of SRV.sessions.values()) if (s.p.guild && s.p.guild.id === G.id) s.out.push(['log', msg, col || '#6fe08a']); };
// first login after the guilds moved to the server: a guild the pages knew joins the registry as it was
SRV.gLogin = function (s) {
  const p = s.p, pg = p.guild, k = SRV.gk(p.name), now = Date.now();
  if (pg && typeof pg.id === 'string' && pg.id) {
    let G = SRV.gdb.g[pg.id], msg = '';
    if (!G && SRV.gdb.dead[pg.id]) { p.guild = null; msg = 'Your guild <' + String(pg.name || '').slice(0, 24) + '> has been disbanded.'; }
    else {
      if (!G) { G = SRV.gdb.g[pg.id] = SRV.gNew(pg.id, String(pg.name || 'Guild').slice(0, 24)); G.mig = now; console.log('[guild] <' + G.name + '> joins the registry'); }
      if (G.gone.includes(k)) { p.guild = null; msg = 'You are no longer in <' + G.name + '>.'; }
      else if (!G.mem[k]) {
        if (G.mig && now - G.mig < 30 * 864e5) {
          let r = GRANKS.includes(pg.rank) ? pg.rank : 'Member';
          if (r === 'Leader') { if (!G.ld) G.ld = k; else r = 'Officer'; }
          G.mem[k] = { n: p.name, r, c: p.cls, l: p.level, at: now };
        } else { p.guild = null; msg = 'You are no longer in <' + G.name + '>.'; }
      }
      // a guild without a leader for two weeks: its first Officer to come back leads it
      if (G.mem[k] && !G.ld && G.mig && now - G.mig > 14 * 864e5 && G.mem[k].r === 'Officer') { G.ld = k; G.mem[k].r = 'Leader'; }
    }
    SRV.gdbDirty = true;
    if (msg) s.out.push(['log', msg, '#ff8060']);
  }
  const G = SRV.gOf(s); if (G && G.mem[k]) { const e = G.mem[k]; e.n = p.name; e.c = p.cls; e.l = p.level; e.at = now; e.t = SRV.gTitles(p); }
  SRV.gSync(s);
  s.out.push(['gtop', SRV.gdb.top]);
};
SRV.gTitles = function (p) { const F = p.cos && Array.isArray(p.cos.own) ? p.cos.own : []; return F.filter(t => FAIRE_TITLES[t] && FAIRE_TITLES[t].won).slice(0, 12); };
{ const ap0 = SRV.addPlayer; SRV.addPlayer = function () { const s = ap0.apply(this, arguments); try { if (s && s.p) { SRV.gLogin(s); SRV.gDirPush(s); } } catch (e) { console.log('[guild] login: ' + e.message); } return s; }; }
// ----- founding, inviting, joining, ranks, removing, leaving, disbanding -----
SRV.gNameOk = function (name) { return /^[A-Za-z0-9 '\-]{3,24}$/.test(name); };
if (SRV.hasHall) {
  ACT.guildCreate = function (name) {
    const s = SRV.ses, p = P_; if (!s) return;
    name = String(name || '').trim().replace(/\s+/g, ' ');
    if (SRV.gOf(s)) { log('You are already in a guild.', '#ff8060'); return; }
    if (!SRV.gNameOk(name)) { log('Guild names are 3–24 letters, numbers or spaces.', '#ff8060'); return; }
    if (Object.values(SRV.gdb.g).some(G => G.name.toLowerCase() === name.toLowerCase())) { log('There is already a guild called <' + name + '>.', '#ff8060'); return; }
    const id = 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8), G = SRV.gdb.g[id] = SRV.gNew(id, name), k = SRV.gk(p.name);
    G.ld = k; G.mem[k] = { n: p.name, r: 'Leader', c: p.cls, l: p.level, at: Date.now() }; p.guild = { id, name, rank: 'Leader' }; p.guildApp = null; SRV.gdbDirty = true;
    SRV.gSync(s, 'You founded the guild <' + name + '>.', '#6fe08a'); console.log('[guild] ' + p.name + ' founded <' + name + '>');
  };
  // an invitation (or an accepted application) the invited player can take up
  SRV.gInvite = function (s, name, app) {
    const G = SRV.gOf(s); if (!G) { log('You are not in a guild.', '#ff8060'); return false; }
    if (!SRV.gOfficer(G, s)) { log('Only the guild leader and officers can invite.', '#ff8060'); return false; }
    const k = SRV.gk(name); if (!/^[a-z0-9 '\-]{2,24}$/.test(k)) return false;
    if (G.mem[k]) { log(name + ' is already in your guild.', '#a0a0a0'); return false; }
    if (Object.keys(G.mem).length >= 250) { log('Your guild is full (250 members).', '#ff8060'); return false; }
    G.inv[k] = { by: s.p.name, at: Date.now(), app: app ? 1 : 0 }; SRV.gdbDirty = true; return true;
  };
  ACT.guildInvite = function (name) { const s = SRV.ses; if (!s) return; if (SRV.gInvite(s, name, false)) s.out.push(['gq', 'inv', String(name)]); };
  ACT.guildApprove = function (name) { const s = SRV.ses; if (!s) return; if (SRV.gInvite(s, name, true)) s.out.push(['gq', 'app', String(name)]); };
  ACT.guildJoin = function (gid) {
    const s = SRV.ses, p = P_; if (!s) return;
    const G = SRV.gdb.g[gid], k = SRV.gk(p.name); if (!G) { log('That guild no longer exists.', '#ff8060'); return; }
    if (SRV.gOf(s)) { log('You are already in a guild.', '#ff8060'); return; }
    const I = G.inv[k], life = I && I.app ? 3 * 864e5 : 30 * 60e3;
    if (!I || Date.now() - I.at > life) { log('That invitation is no longer open.', '#ff8060'); delete G.inv[k]; return; }
    delete G.inv[k]; G.gone = G.gone.filter(x => x !== k);
    G.mem[k] = { n: p.name, r: I.app ? 'Recruit' : 'Member', c: p.cls, l: p.level, at: Date.now(), t: SRV.gTitles(p) };
    p.guild = { id: G.id, name: G.name, rank: G.mem[k].r }; p.guildApp = null; SRV.gdbDirty = true;
    SRV.gSync(s, I.app ? (I.by + ' accepted your application. Welcome to <' + G.name + '>!') : 'You have joined <' + G.name + '>.', '#6fe08a');
    SRV.gPush(G, '', '', s); s.out.push(['gq', 'joined', I.by]);
  };
  ACT.guildKick = function (key) {
    const s = SRV.ses, G = SRV.gOf(s); if (!G) return; const k = SRV.gk(key);
    if (SRV.gRank(G, s) !== 'Leader') { log('Only the guild leader can remove members.', '#ff8060'); return; }
    if (!G.mem[k] || k === SRV.gk(s.p.name)) return;
    const n = G.mem[k].n; delete G.mem[k]; if (!G.gone.includes(k)) G.gone.push(k); if (G.gone.length > 200) G.gone.shift(); SRV.gdbDirty = true;
    const o = SRV.sesByName(k); if (o) SRV.gSync(o, 'You have been removed from <' + G.name + '>.', '#ff8060');
    SRV.gPush(G, n + ' has been removed from the guild.', '#6fe08a');
  };
  ACT.guildRank = function (key, rank) {
    const s = SRV.ses, G = SRV.gOf(s); if (!G) return; const k = SRV.gk(key), me = SRV.gk(s.p.name);
    if (SRV.gRank(G, s) !== 'Leader' || !G.mem[k] || k === me || !GRANKS.includes(rank) || G.mem[k].r === rank) return;
    if (rank === 'Leader') { G.mem[k].r = 'Leader'; G.mem[me].r = 'Officer'; G.ld = k; SRV.gdbDirty = true; SRV.gPush(G, G.mem[k].n + ' is now the Leader of <' + G.name + '>.', '#6fe08a'); console.log('[guild] <' + G.name + '> is now led by ' + G.mem[k].n); return; }
    G.mem[k].r = rank; SRV.gdbDirty = true; SRV.gPush(G, G.mem[k].n + ' is now ' + (/^[AEIOU]/.test(rank) ? 'an ' : 'a ') + rank + '.', '#6fe08a');
  };
  ACT.guildLeave = function () {
    const s = SRV.ses, G = SRV.gOf(s); if (!G) { s.p.guild = null; SRV.gSync(s); return; } const k = SRV.gk(s.p.name);
    if (G.mem[k] && G.mem[k].r === 'Leader') { log('The leader cannot leave: make someone else the leader first, or disband the guild.', '#ff8060'); return; }
    const n = s.p.name; delete G.mem[k]; SRV.gdbDirty = true;
    SRV.gSync(s, 'You left <' + G.name + '>.', '#6fe08a'); SRV.gPush(G, n + ' has left the guild.', '#6fe08a');
  };
  ACT.guildDisband = function () {
    const s = SRV.ses, G = SRV.gOf(s); if (!G || SRV.gRank(G, s) !== 'Leader') return;
    delete SRV.gdb.g[G.id]; SRV.gdb.dead[G.id] = Date.now(); SRV.gdbDirty = true;
    for (const o of SRV.sessions.values()) if (o.p.guild && o.p.guild.id === G.id) SRV.gSync(o, '<' + G.name + '> has been disbanded.', '#ff8060');
    for (const [id, I] of [...SRV.insts]) if (I.ghid === G.id && !I.players.length) SRV.insts.delete(id);
    console.log('[guild] <' + G.name + '> disbanded by ' + s.p.name);
  };
}
// my page sends my friends, guild applications... (never my guild itself: that is kept here)
{ const in0 = SRV.input; SRV.input = function (s, a) {
  if (a && a[0] === 'soc' && a[1] && typeof a[1] === 'object') {
    const o = a[1], keep = s.p.guild, apps = o.guild && keep && o.guild.id === keep.id && o.guild.apps && typeof o.guild.apps === 'object' && !Array.isArray(o.guild.apps) && Object.keys(o.guild.apps).length <= 60 ? o.guild.apps : null;
    const r = in0.call(this, s, a);
    s.p.guild = keep ? Object.assign({}, keep) : null;
    if (s.p.guild) { if (apps) { try { s.p.guild.apps = JSON.parse(JSON.stringify(apps)); } catch (e) { } } else if (keep && keep.apps) s.p.guild.apps = keep.apps; }
    return r;
  }
  return in0.call(this, s, a);
}; }
// ----- the hall: depositing, building, colours, going there -----
SRV.ghNearSteward = function () { const W = G.world, A = W && W.stewardSite, p = P_; return !!(A && SRV.inst === SRV.world && Math.hypot(p.x - A.x, p.y - A.y) < 7); };
SRV.ghInOwn = function (s) { const G = SRV.gOf(s); return !!(G && s.inst && s.inst.ghid === G.id); };
SRV.ghSeed = function (id) { let h = 2166136261; for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
SRV.ghCv = function (G) { return ghColour(G.h.her.c | 0).v; };
SRV.ghInstId = function (G) { return 'h:' + G.id + ':' + G.h.lvl; }; // (new colours do not make a new map: the pages change the banners)
SRV.ghInst = function (G) {
  const id = SRV.ghInstId(G); let I = SRV.insts.get(id);
  if (!I) { I = SRV.newInst(id, genGuildHall(G.h.lvl, SRV.ghCv(G), SRV.ghSeed(G.id)), []); I.ghid = G.id; }
  return I;
};
// the hall changed (a new level, new colours): everyone inside moves to the new hall
SRV.ghRefresh = function (G) {
  const id = SRV.ghInstId(G);
  for (const [k, I] of [...SRV.insts]) if (I.ghid === G.id && k !== id) {
    const N = SRV.ghInst(G);
    for (const s of I.players.map(q => q._ses).filter(Boolean)) SRV.joinInst(s, N, N.map.spawnPoint.x + (Math.random() - 0.5) * 2, N.map.spawnPoint.y + (Math.random() - 0.5) * 2);
    SRV.insts.delete(k);
  }
};
SRV.ghEnter = function (s) {
  const p = s.p, G = SRV.gOf(s);
  if (!G || G.h.lvl < 1 || s.inst !== SRV.world || p.dead || s.ar) return;
  const I = SRV.ghInst(G);
  s.returnPos = { x: p.x, y: p.y };
  SRV.joinInst(s, I, I.map.spawnPoint.x + (Math.random() - 0.5) * 2, I.map.spawnPoint.y + (Math.random() - 0.5) * 2);
  s.out.push(['banner', '<' + G.name + '>', GH_LEVELS[G.h.lvl].name + ' · level ' + G.h.lvl, '#6fe08a']);
};
if (typeof guildHallArrive === 'function') guildHallArrive = function () { if (SRV.ses) SRV.ghEnter(SRV.ses); };
// what the Project Board / the Steward / the guild window show
SRV.ghView = function (s) {
  const G = SRV.gOf(s), p = s.p; if (!G) return { none: 1 };
  const h = SRV.gHall(G); SRV.ghWeek(G);
  const k = SRV.gk(p.name), by = Object.entries(h.by).sort((a, b) => b[1] - a[1]);
  const ct = h.ct && h.ct.wk === SRV.gdb.wk ? h.ct : null;
  const lad = Object.values(SRV.gdb.g).filter(o => o.h && o.h.ct && o.h.ct.wk === SRV.gdb.wk && o.h.ct.ren > 0).sort((a, b) => b.h.ct.ren - a.h.ct.ren || (a.h.ct.last || 0) - (b.h.ct.last || 0)).slice(0, 10).map(o => [o.name, o.h.ct.ren, o.id === G.id ? 1 : 0]);
  return { name: G.name, rank: SRV.gRank(G, s), lvl: h.lvl, fund: h.fund, next: ghCost(h.lvl + 1), by: by.slice(0, 10).map(([kk, v]) => [(G.mem[kk] && G.mem[kk].n) || kk, v]), me: h.by[k] || 0,
    her: [h.her.c | 0, h.her.em], inOwn: SRV.ghInOwn(s) ? 1 : 0, nearSteward: SRV.ghNearSteward() ? 1 : 0,
    ct: ct ? { left: Math.max(0, SRV.goalWeekEnd(SRV.gdb.wk) - Date.now()), ren: ct.ren | 0, list: ct.list.map(j => [j.k, j.need, j.got, j.done ? 1 : 0, (j.h && j.h[k]) || 0]) } : null,
    lad, top: SRV.gdb.top, stash: [ghStash(h.lvl), h.stash.filter(Boolean).length],
    troph: h.lvl >= 10 ? Object.values(G.mem).filter(e => e.t && e.t.length).slice(0, 60).map(e => [e.n, e.t]) : null };
};
SRV.ghWhere = function (s) { return SRV.ghNearSteward() || SRV.ghInOwn(s); };
if (SRV.hasHall) {
  ACT.ghView = function () { const s = SRV.ses; if (!s) return; const now = Date.now(); if (now - (s.ghAt || 0) < 300) return; s.ghAt = now; s.out.push(['gh', SRV.ghView(s)]); };
  // depositing for the next level (one-way; never more than it still needs)
  ACT.ghGive = function (key) {
    const s = SRV.ses, p = P_, G = SRV.gOf(s); if (!G) return;
    if (!SRV.ghWhere(s)) { log('Deposit at the Guild Steward in the Guild Quarter, or at the Project Board in your Guild Hall.', '#ff8060'); return; }
    const h = SRV.gHall(G), need = ghCost(h.lvl + 1); if (!need) { log('Your Guild Hall is at its highest level.', '#e8c470'); return; }
    const all = /^all:(ore|herb|mat)$/.exec(key); let given = 0; const what = {};
    for (let i = 0; i < p.bag.length; i++) {
      const it = p.bag[i], w = goalWorth(it); if (!w || !need[w.k]) continue;
      if (all ? w.k !== all[1] : goalItemKey(it) !== key) continue;
      const room = need[w.k] - (h.fund[w.k] || 0); if (room <= 0) continue;
      const take = Math.min(it.qty, Math.ceil(room / w.each)), pts = take * w.each;
      h.fund[w.k] = (h.fund[w.k] || 0) + pts; given += pts; what[itemName(it)] = (what[itemName(it)] || 0) + take;
      if (take >= it.qty) p.bag[i] = null; else it.qty -= take;
    }
    if (!given) { log('The hall needs none of that for its next level.', '#ff8060'); s.out.push(['gh', SRV.ghView(s)]); return; }
    const k = SRV.gk(p.name); h.by[k] = (h.by[k] || 0) + given; SRV.gdbDirty = true; s.dirty = true;
    log('You deposit ' + Object.entries(what).map(([n, q]) => n + ' x' + q).join(', ') + ' for <' + G.name + '> (+' + fmt(given) + ').', '#e8c470'); sfx('coin');
    s.out.push(['gh', SRV.ghView(s)]);
  };
  ACT.ghGold = function (amt) {
    const s = SRV.ses, p = P_, G = SRV.gOf(s); if (!G) return;
    if (!SRV.ghWhere(s)) { log('Deposit at the Guild Steward in the Guild Quarter, or at the Project Board in your Guild Hall.', '#ff8060'); return; }
    const h = SRV.gHall(G), need = ghCost(h.lvl + 1); if (!need) return;
    const n = Math.min(Math.floor(+amt || 0), p.gold, need.gold - (h.fund.gold || 0)); if (!(n > 0)) { log(p.gold > 0 ? 'The hall needs no more gold for its next level.' : 'You have no gold.', '#ff8060'); return; }
    p.gold -= n; h.fund.gold = (h.fund.gold || 0) + n; const k = SRV.gk(p.name); h.by[k] = (h.by[k] || 0) + Math.ceil(n / 100); SRV.gdbDirty = true; s.dirty = true;
    log('You deposit ' + goldN(n) + ' gold for <' + G.name + '>.', '#e8c470'); sfx('coin'); s.out.push(['gh', SRV.ghView(s)]);
  };
  ACT.ghBuild = function () {
    const s = SRV.ses, G = SRV.gOf(s); if (!G) return;
    if (!SRV.gOfficer(G, s)) { log('Only the guild leader and officers can build.', '#ff8060'); return; }
    if (!SRV.ghWhere(s)) { log('Build at the Guild Steward in the Guild Quarter, or at the Project Board in your Guild Hall.', '#ff8060'); return; }
    const h = SRV.gHall(G), need = ghCost(h.lvl + 1); if (!need) return;
    for (const k of Object.keys(need)) if ((h.fund[k] || 0) < need[k]) { log('The next level is not paid for yet.', '#ff8060'); return; }
    for (const k of Object.keys(need)) h.fund[k] -= need[k];
    h.lvl++; SRV.gdbDirty = true; SRV.ghWeek(G);
    const L = GH_LEVELS[h.lvl];
    SRV.gTell(G, '<' + G.name + '> has built its ' + (h.lvl === 1 ? 'Guild Hall' : L.name) + ' (level ' + h.lvl + ')! ' + L.opens.join('. ') + '.', '#ffd060');
    for (const o of SRV.sessions.values()) if (o.p.guild && o.p.guild.id === G.id) o.out.push(['banner', '<' + G.name + '>', 'Guild Hall level ' + h.lvl + ': ' + L.name, '#ffd060']);
    console.log('[guild] <' + G.name + '> built level ' + h.lvl + ' (' + s.p.name + ')');
    SRV.ghRefresh(G); SRV.gPush(G); s.out.push(['gh', SRV.ghView(s)]);
  };
  ACT.ghHer = function (c, em1) { // (the emblem comes as 0 for none, 1-10 for the emblems)
    const s = SRV.ses, G = SRV.gOf(s), em = (em1 | 0) - 1; if (!G) return;
    if (SRV.gRank(G, s) !== 'Leader') { log('Only the guild leader chooses the colours and emblem.', '#ff8060'); return; }
    const h = SRV.gHall(G);
    if (!(c >= 0 && c < ghColoursOpen(h.lvl))) { log('That colour is not open yet.', '#ff8060'); return; }
    if (!(em === -1 || (em >= 0 && em < ghEmblemsOpen(h.lvl)))) { log('That emblem is not open yet.', '#ff8060'); return; }
    h.her = { c, em }; SRV.gdbDirty = true; for (const I of SRV.insts.values()) if (I.ghid === G.id) I.map.ghCv = SRV.ghCv(G); SRV.gPush(G, '<' + G.name + '> now flies ' + GH_COLOURS[c].name + (em >= 0 ? ' with the emblem ' + GH_EMBLEMS[em] : '') + '.', '#6fe08a');
    s.out.push(['gh', SRV.ghView(s)]);
  };
  ACT.ghGo = function () {
    const s = SRV.ses, p = P_, G = SRV.gOf(s); if (!G) { log('You are not in a guild.', '#ff8060'); return; }
    if (G.h.lvl < 1) { log('Your guild has no hall yet: the Guild Steward in the Guild Quarter helps you build one.', '#ff8060'); return; }
    if (s.inst !== SRV.world) { log(s.inst && s.inst.ghid === G.id ? 'You are in your Guild Hall.' : 'You can only go to your Guild Hall from the open world.', '#ff8060'); return; }
    if (p.dead || s.ar || SRV.tradeOf(s)) return;
    if ((p.combatT || 0) < 5) { log('You cannot go to your Guild Hall while fighting.', '#ff8060'); return; }
    p.recall = { t: 0, dur: 3, hall: 1 }; p.path = null; p.attacking = false;
  };
  // the Guild Stash: anyone in the guild puts things in; the Leader and Officers take things out
  SRV.ghStashView = function (s) { const G = SRV.gOf(s); if (!G) return null; const h = SRV.gHall(G), n = ghStash(h.lvl); while (h.stash.length < n) h.stash.push(null); return { n, it: h.stash.slice(0, n), log: h.slog.slice(-25), can: SRV.gOfficer(G, s) ? 1 : 0 }; };
  SRV.ghNearStash = function (s) { if (!SRV.ghInOwn(s)) return false; const o = s.inst.map.objects.find(x => x.gstash); return !!(o && Math.hypot(P_.x - o.x, P_.y - o.y) < 4.5); };
  ACT.ghStash = function () { const s = SRV.ses; if (!s || !SRV.ghInOwn(s)) return; s.out.push(['gst', SRV.ghStashView(s)]); };
  ACT.ghPut = function (i, uidMeant) {
    const s = SRV.ses, p = P_, G = SRV.gOf(s); if (!G || !SRV.ghNearStash(s)) return;
    const it = p.bag[i]; if (!it || it.uid !== uidMeant) { log('That item has moved: try again.', '#ff8060'); s.out.push(['gst', SRV.ghStashView(s)]); return; }
    if (!['gear', 'gem', 'mat', 'potion', 'prof'].includes(it.kind)) { log('That cannot go in the Guild Stash.', '#ff8060'); return; }
    if (it.bound || it.trial) { log('That item cannot be traded, so it cannot go in the Guild Stash.', '#ff8060'); return; }
    const V = SRV.ghStashView(s), h = G.h, j = h.stash.indexOf(null);
    if (j < 0 || j >= V.n) { log('The Guild Stash is full.', '#ff8060'); return; }
    h.stash[j] = it; p.bag[i] = null; h.slog.push([Date.now(), p.name, 'put', itemName(it) + (it.qty > 1 ? ' x' + it.qty : '')]); if (h.slog.length > 100) h.slog.shift();
    SRV.gdbDirty = true; s.dirty = true; sfx('click');
    for (const o of SRV.sessions.values()) if (o.inst === s.inst) o.out.push(['gst', SRV.ghStashView(o)]);
  };
  ACT.ghTake = function (j, uidMeant) {
    const s = SRV.ses, p = P_, G = SRV.gOf(s); if (!G || !SRV.ghNearStash(s)) return;
    if (!SRV.gOfficer(G, s)) { log('Only the guild leader and officers can take things out of the Guild Stash.', '#ff8060'); return; }
    const h = G.h, it = h.stash[j]; if (!it || it.uid !== uidMeant) { s.out.push(['gst', SRV.ghStashView(s)]); return; }
    const k = p.bag.indexOf(null); if (k < 0) { log('Your bags are full.', '#ff8060'); return; }
    p.bag[k] = it; h.stash[j] = null; h.slog.push([Date.now(), p.name, 'took', itemName(it) + (it.qty > 1 ? ' x' + it.qty : '')]); if (h.slog.length > 100) h.slog.shift();
    SRV.gdbDirty = true; s.dirty = true; sfx('click');
    for (const o of SRV.sessions.values()) if (o.inst === s.inst) o.out.push(['gst', SRV.ghStashView(o)]);
  };
}
// the way out of the hall
{ const in0 = interact; interact = function (o) {
  const s = SRV.ses; if (s && o && o.hall === 'leave' && s.inst && s.inst.ghid) { SRV.leaveToWorld(s); log('You leave the Guild Hall.', '#80c0ff'); return; }
  return in0(o);
}; }
// ----- Contracts: this week's jobs for the whole guild -----
SRV.ghWeek = function (G) {
  const h = SRV.gHall(G), n = ghContracts(h.lvl); if (!n) return;
  const wk = SRV.gdb.wk || SRV.weekKey(Date.now());
  if (!h.ct || h.ct.wk !== wk) h.ct = { wk, list: [], ren: 0, size: Math.max(1, Object.keys(G.mem).length) };
  const ct = h.ct;
  if (ct.list.length < n) { // (a new level during the week adds its contracts at once)
    const rng = new RNG(SRV.ghSeed(G.id + wk) || 1), all = Object.keys(GH_JOBS).sort((a, b) => rng.next() - 0.5);
    for (const k of all) { if (ct.list.length >= n) break; if (!ct.list.some(j => j.k === k)) ct.list.push({ k, need: ghJobNeed(k, ct.size), got: 0, done: 0, h: {} }); }
    SRV.gdbDirty = true;
  }
};
SRV.ghBump = function (s, kind, n) {
  if (!SRV.hasHall || !s || !(n > 0)) return;
  const G = SRV.gOf(s); if (!G || G.h.lvl < 2) return;
  SRV.ghWeek(G); const ct = G.h.ct; if (!ct) return;
  const k = SRV.gk(s.p.name);
  for (const j of ct.list) {
    if (j.k !== kind || j.done) continue;
    const add = Math.min(n, j.need - j.got); if (add <= 0) continue;
    j.got += add; j.h[k] = (j.h[k] || 0) + add; SRV.gdbDirty = true;
    if (j.got >= j.need) SRV.ghJobDone(G, j);
  }
};
SRV.ghJobDone = function (G, j) {
  const h = G.h, ct = h.ct; j.done = Date.now(); ct.ren = (ct.ren | 0) + GH_RENOWN; ct.last = j.done; h.rent = (h.rent | 0) + GH_RENOWN;
  // some materials towards the next level
  const need = ghCost(h.lvl + 1); if (need) for (const k of GH_KINDS) h.fund[k] = Math.min(need[k], (h.fund[k] || 0) + Math.round(need[k] * 0.05));
  // a reward chest for every member who helped
  const C = ghChest(h.lvl);
  for (const key of Object.keys(j.h)) {
    const e = G.mem[key]; if (!e) continue;
    const o = SRV.gdb.owed[key] || (SRV.gdb.owed[key] = { gold: 0, items: [], why: [] });
    o.gold += Math.round(chestGold(e.l || 1) * C.gold);
    if (C.orbT >= 0) { o.gold += ORB_GOLD[C.orbT]; o.items.push({ kind: 'gem', gem: pick(GEM_KEYS), tier: C.orbT, qty: 1 }); } // (what was an orb: its gold)
    if (o.why.length < 6) o.why.push('contract "' + GH_JOBS[j.k].name + '"');
  }
  SRV.gTell(G, 'Contract finished: ' + GH_JOBS[j.k].text(j.need) + '! +' + GH_RENOWN + ' Renown for <' + G.name + '>, and a reward chest for everyone who helped.', '#ffd060');
  console.log('[guild] <' + G.name + '> finished "' + j.k + '"');
};
// the week: the Renown ladder's top 3 hang their banners in town for the next week; their helpers get a prize
SRV.ghRoll = function () {
  const wk = SRV.weekKey(Date.now()), D = SRV.gdb; if (D.wk === wk) return;
  if (D.wk) {
    const L = Object.values(D.g).filter(G => G.h && G.h.ct && G.h.ct.wk === D.wk && G.h.ct.ren > 0).sort((a, b) => b.h.ct.ren - a.h.ct.ren || (a.h.ct.last || 0) - (b.h.ct.last || 0)).slice(0, 3);
    D.top = L.map(G => [G.name, ghColour(G.h.her.c | 0).v, G.h.lvl >= 4 ? G.h.her.em : -1, G.h.ct.ren, GH_COLOURS[G.h.her.c | 0] ? G.h.her.c | 0 : 0]);
    L.forEach((G, i) => {
      const P = GH_TOP[i], helped = new Set(); for (const j of G.h.ct.list) for (const k of Object.keys(j.h || {})) helped.add(k);
      for (const k of helped) {
        const e = G.mem[k]; if (!e) continue;
        const o = D.owed[k] || (D.owed[k] = { gold: 0, items: [], why: [] });
        o.gold += Math.round(chestGold(e.l || 1) * P.gold);
        o.gold += ORB_GOLD[P.orbT]; o.items.push({ kind: 'gem', gem: pick(GEM_KEYS), tier: P.gemT, qty: 1 }); // (what was an orb: its gold)
        if (o.why.length < 6) o.why.push('<' + G.name + '> ' + (i + 1) + (['st', 'nd', 'rd'][i]) + ' on the Renown ladder');
      }
      console.log('[guild] week ' + D.wk + ' Renown ' + (i + 1) + '. <' + G.name + '> ' + G.h.ct.ren);
    });
    if (L.length) SRV.tell('The guilds of the week: ' + L.map((G, i) => (i + 1) + '. <' + G.name + '>').join(', ') + '. Their banners hang in the Guild Quarter this week.', '#6fe08a', 'Guild Renown');
  }
  D.wk = wk; SRV.gdbDirty = true;
  for (const s of SRV.sessions.values()) s.out.push(['gtop', D.top]);
};
// upgrade orbs no longer exist: any still waiting in a reward box become their gold
SRV.legacyOut = function (o) { let g = 0; o.items = (o.items || []).filter(x => { if (x && x.kind === 'orb') { g += legacyGold(x); return false; } return true; }); return Math.round(g); };
SRV.ghGiveOwed = function (s, o) {
  const p = s.p, got = [], left = [];
  o.gold = (o.gold || 0) + SRV.legacyOut(o);
  if (o.gold > 0) { p.gold += o.gold; got.push(goldN(o.gold) + ' gold'); o.gold = 0; }
  for (const x of o.items || []) {
    const it = Object.assign({ uid: uid() }, x), bag = p.bag.map(y => y && Object.assign({}, y));
    if (addToContainer(bag, it)) { for (let i = 0; i < bag.length; i++) p.bag[i] = bag[i]; got.push(itemName(it)); } else left.push(x);
  }
  o.items = left;
  if (got.length) { s.out.push(['banner', 'Guild reward', (o.why || []).slice(0, 2).join(', '), '#6fe08a']); s.out.push(['log', 'Guild reward (' + (o.why || []).join(', ') + '): ' + got.join(', ') + '.' + (left.length ? ' Your bags are full: free a slot for the rest.' : ''), '#6fe08a']); o.why = []; }
  else if (left.length && !s._ghFullT) { s._ghFullT = true; s.out.push(['log', 'A guild reward is waiting: free a slot in your bags.', '#ff8060']); }
  if (!left.length) delete SRV.gdb.owed[SRV.gk(p.name)];
  SRV.gdbDirty = true; s.dirty = true;
};
// the Guild list everyone sees: the guilds the server keeps (not what old pages remember)
SRV.gDirList = function () { return Object.values(SRV.gdb.g).slice(0, 300).map(G => { const mem = Object.values(G.mem || {}), ld = G.ld && G.mem[G.ld] ? G.mem[G.ld].n : (mem.find(e => e.r === 'Leader') || {}).n || ''; return [G.id, G.name, ld, Math.max(1, mem.length), mem.reduce((t, e) => Math.max(t, e.at || 0), G.made || 0)]; }); };
SRV.gDirPush = function (only) { const L = SRV.gDirList(); for (const s of only ? [only] : SRV.sessions.values()) s.out.push(['gdl', L]); };
SRV.ghTick = function () {
  if (Date.now() - (SRV.gdlT || 0) > 2000) { SRV.gdlT = Date.now(); const sig = Object.values(SRV.gdb.g).map(G => G.id + ':' + G.name + ':' + Object.keys(G.mem || {}).length + ':' + G.ld).join('|'); if (sig !== SRV.gdlSig) { SRV.gdlSig = sig; SRV.gDirPush(); } }
  if (!SRV.hasHall) return;
  SRV.ghRoll();
  for (const s of SRV.sessions.values()) {
    const o = SRV.gdb.owed[SRV.gk(s.p.name)]; if (o && (s.inst === SRV.world || (s.inst && s.inst.ghid))) SRV.ghGiveOwed(s, o);
    const G = SRV.gOf(s); if (G) { const e = G.mem[SRV.gk(s.p.name)]; if (e && (e.l !== s.p.level || Date.now() - (e.at || 0) > 600e3)) { e.l = s.p.level; e.c = s.p.cls; e.at = Date.now(); e.t = SRV.gTitles(s.p); SRV.gdbDirty = true; } }
  }
};
// ----- what counts for the contracts -----
{
  const km0 = killMonster; killMonster = function (m) {
    const was = m && m.dead, s = SRV.ses, r = km0.apply(this, arguments);
    if (m && !was && m.dead && s && !m.arenaP && !(m.def && m.def.passive)) { SRV.ghBump(s, 'kills', 1); if (m.boss) SRV.ghBump(s, 'boss', 1); }
    return r;
  };
  const gn0 = gatherNode; gatherNode = function (o) { SRV._ghGather = SRV.ses; try { return gn0.apply(this, arguments); } finally { SRV._ghGather = null; } };
  const pi0 = profItem; profItem = function (id, qty) { const it = pi0(id, qty), s = SRV._ghGather; if (s && PROF_ITEMS[id] && (PROF_ITEMS[id].type === 'ore' || PROF_ITEMS[id].type === 'herb' || PROF_ITEMS[id].type === 'fish')) SRV.ghBump(s, PROF_ITEMS[id].type, qty | 0); return it; };
  if (SRV.towerCleared) { const tc0 = SRV.towerCleared; SRV.towerCleared = function (s) { const r = tc0.apply(this, arguments); SRV.ghBump(s, 'tower', 1); return r; }; }
  if (SRV.faireEarn) { const fe0 = SRV.faireEarn; SRV.faireEarn = function (s, n) { const r = fe0.apply(this, arguments); if (n > 0) SRV.ghBump(s, 'faire', n | 0); return r; }; }
}
// the guild's emblem beside its members' names (from hall level 5), sent with their looks
{ const ct0 = SRV.cosTag; SRV.cosTag = function (q) {
  const t = ct0(q), G = q && q._ses ? SRV.gOf(q._ses) : null;
  if (!G || G.h.lvl < 5 || !(G.h.her.em >= 0)) return t;
  return (t || '||') + '|' + (G.h.her.c | 0) + '.' + G.h.her.em;
}; }
// the hall's map is sent like a dungeon's (its level, colour and seed build the same map in the page)
{ const sn0 = SRV.snap; SRV.snap = function (s) { const out = sn0(s), I = s.inst; if (I && I.ghid) { const G = SRV.gdb.g[I.ghid]; out.gh = G ? [G.h.lvl, SRV.ghCv(G), SRV.ghSeed(G.id), G.name] : null; } return out; }; }
// ===== The Trading Post: buy and sell orders, gear listings, the collection box (06i_tradepost.js has the rules) =====
// Everything listed is held here from the moment it is listed (items out of the bag, gold for buy orders), so it can
// never be sold twice. Orders are matched as soon as they are placed: a new order trades with the best older ones, at
// the older order's price (a buyer who offered more gets the difference back). What a sale or purchase brings, and
// whatever comes back (cancelled, run out), waits in the character's collection box until collected at the Trade
// Clerk. After every change the Trading Post's file and the player's character are saved at once (SRV.tpFlush).
SRV.hasTp = typeof tpCatalog === 'function';
SRV.tp = { o: {}, box: {}, hist: {}, seq: 0, log: [] }; SRV.tpDirty = false; SRV.tpOff = false; SRV.tpFlush = new Set();
SRV.tpOwn = function (obj, k) { return Object.prototype.hasOwnProperty.call(obj, k) ? obj[k] : null; };
SRV.tpLoad = function (d) {
  if (!d || typeof d !== 'object') return;
  const obj = v => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  SRV.tp = { o: obj(d.o), box: obj(d.box), hist: obj(d.hist), seq: Number.isFinite(d.seq) ? d.seq : 0, log: Array.isArray(d.log) ? d.log : [] };
  for (const b of Object.values(SRV.tp.box)) { if (!Array.isArray(b.it)) b.it = []; b.g = Math.max(0, +b.g || 0); }
  SRV.tpGearSwitch();
};
// fixed gear: listed gear becomes the new items (the difference in value to the seller's box); orb orders end
// (what was held goes back as gold); orbs waiting in collection boxes become gold. Does nothing a second time.
SRV.tpGearSwitch = function () {
  const legacy = gk => { const m = /^o([a-z]+)(\d)$/.exec(gk || ''); return m ? { kind: 'orb', otype: m[1], tier: +m[2] } : null; };
  for (const o of Object.values(SRV.tp.o)) {
    if (o.t === 'g' && o.it && o.it.kind === 'gear') {
      if (!o.it.gid) { const spill = [], n = convertOldGear(o.it, null, false, spill); if (n) { const b = SRV.tpBox(o.ck, o.n); b.g += oldGearGold(o.it, n); for (const g of spill) SRV.tpBoxAdd(b, g); o.it = n; SRV.tpDirty = true; } }
      else refreshGear(o.it);
    } else if ((o.t === 's' || o.t === 'b') && legacy(o.gk)) {
      const b = SRV.tpBox(o.ck, o.n), r = SRV.tpLeft(o), L = legacy(o.gk);
      if (o.t === 's' && r) b.g += legacyGold(Object.assign(L, { qty: r })); else if (o.t === 'b' && r) b.g += r * o.p;
      delete SRV.tp.o[o.id]; SRV.tpDirty = true;
    }
  }
  for (const b of Object.values(SRV.tp.box)) {
    const g = convertBox(b.it, null); b.it = b.it.filter(Boolean); if (g) { b.g += g; SRV.tpDirty = true; }
  }
};
SRV.tpCk = function (s) { return SRV.gk(s.p.name); };
SRV.tpBox = function (ck, name) {
  let b = SRV.tpOwn(SRV.tp.box, ck);
  if (!b) { b = { n: name || ck, g: 0, it: [] }; SRV.tp.box[ck] = b; }
  if (name) b.n = name; return b;
};
// into a collection box: stackable goods join what is there already (any amount); gear on its own
SRV.tpBoxAdd = function (b, it) {
  if (!it) return; const k = stackKey(it);
  if (k) { const e = b.it.find(x => x && stackKey(x) === k); if (e) { e.qty += it.qty; return; } }
  b.it.push(it);
};
SRV.tpMine = function (ck) { return Object.values(SRV.tp.o).filter(o => o.ck === ck); };
SRV.tpLeft = function (o) { return Math.max(0, (o.q | 0) - (o.f | 0)); };
// may this player use the Trading Post right now? ('' = yes, otherwise why not)
SRV.tpGate = function (s) {
  const p = s && s.p; if (!p || !SRV.hasTp) return 'x';
  if (SRV.tpOff) return 'The Trading Post is closed for a moment while the game updates.';
  if (p.level < TP_LEVEL) return 'You need to be level ' + TP_LEVEL + ' to use the Trading Post.';
  const t = G.world && G.world.tradeSite;
  if (!t || s.inst !== SRV.world || Math.hypot(p.x - t.x, p.y - t.y) > 5) return 'Use the Trading Post at the Trade Clerk in Pyrehold.';
  if (p.dead) return 'x';
  if (SRV.tradeOf(s)) return 'Finish your trade first.';
  return '';
};
SRV.tpErr = function (s, why) { if (why && why !== 'x') s.out.push(['log', why, '#ff8060']); };
// a message for a character, if they are online (the one acting is told by their own action)
SRV.tpTell = function (ck, msg) { for (const s of SRV.sessions.values()) if (s.p && s !== SRV.ses && SRV.gk(s.p.name) === ck) { s.out.push(['log', msg, '#e8c470']); s.out.push(['tpp']); } };
// the usual price of a good: what it sold for lately (by amount; the last 30 sales of the last 14 days)
SRV.tpGuide = function (gk) {
  const H = SRV.tpOwn(SRV.tp.hist, gk); if (!Array.isArray(H)) return 0;
  const since = Date.now() - 14 * 864e5; let n = 0, g = 0;
  for (const e of H.slice(-30)) if (e[0] >= since) { n += e[2]; g += e[1] * e[2]; }
  return n ? Math.max(1, Math.round(g / n)) : 0;
};
// ----- what the page is shown -----
SRV.tpMarket = function () { // per good: [lowest sell price, amount for sale, highest buy price, amount wanted, usual price]
  const m = {};
  for (const o of Object.values(SRV.tp.o)) {
    if (o.t !== 'b' && o.t !== 's') continue; const r = SRV.tpLeft(o); if (!r) continue;
    const e = m[o.gk] || (m[o.gk] = [0, 0, 0, 0, 0]);
    if (o.t === 's') { if (!e[0] || o.p < e[0]) e[0] = o.p; e[1] += r; } else { if (o.p > e[2]) e[2] = o.p; e[3] += r; }
  }
  for (const gk of Object.keys(SRV.tp.hist)) { const g = SRV.tpGuide(gk); if (g) (m[gk] || (m[gk] = [0, 0, 0, 0, 0]))[4] = g; }
  for (const gk of Object.keys(m)) if (!tpTraded(gk)) delete m[gk];
  return m;
};
SRV.tpDepth = function (gk) { // one good: the cheapest sell prices, the best buy prices (amounts at each), the last sales
  const S = new Map(), B = new Map();
  for (const o of Object.values(SRV.tp.o)) { if (o.gk !== gk) continue; const r = SRV.tpLeft(o); if (!r) continue; const M = o.t === 's' ? S : o.t === 'b' ? B : null; if (M) M.set(o.p, (M.get(o.p) || 0) + r); }
  const H = SRV.tpOwn(SRV.tp.hist, gk) || [];
  return { k: gk, s: [...S.entries()].sort((a, b) => a[0] - b[0]).slice(0, 6), b: [...B.entries()].sort((a, b) => b[0] - a[0]).slice(0, 6), h: H.slice(-8).reverse(), g: SRV.tpGuide(gk) };
};
SRV.tpMy = function (s) {
  const ck = SRV.tpCk(s), b = SRV.tpOwn(SRV.tp.box, ck);
  return { lv: TP_LEVEL, n: TP_SLOTS, tax: TP_TAX,
    my: SRV.tpMine(ck).sort((a, b) => a.at - b.at).map(o => [o.id, o.t, o.t === 'g' ? o.it : o.gk, o.p, o.q, o.f, o.ex]),
    box: b ? { g: b.g, it: b.it.slice(0, 60), more: Math.max(0, b.it.length - 60) } : { g: 0, it: [], more: 0 } };
};
SRV.tpGearFits = function (o, f, ak) {
  const it = o.it; if (!it) return false;
  const pet = tpIsPet(it);
  if (f.sl === 'pet') { if (!pet) return false; } else if (f.sl && (pet || it.slot !== f.sl)) return false; // (pets: their own choice)
  if (f.r && (pet || (it.rarity | 0) !== f.r)) return false; // (the quality picked, only that one; pets have none)
  if (f.ln && (pet || tpGearLine(it) !== f.ln)) return false; // (an armour line: plate, mail or cloth)
  if (f.kd) { if (pet) return false; if (f.kd === 'armor' ? !TP_ARMOR_SLOTS.includes(it.slot) : f.kd === 'jewel' ? !(it.slot === 'neck' || it.slot === 'ring') : tpGearKind(it) !== f.kd) return false; }
  if (f.lo && it.req < f.lo) return false;
  if (f.hi && it.req > f.hi) return false;
  if (f.c && CLASSES[f.c]) {
    const C = CLASSES[f.c];
    if (it.slot === 'weapon' && !C.weapons.includes(it.base)) return false;
    if (it.slot === 'offhand' && !C.offhands.includes(it.base) && !(it.base === 'dagger' && f.c === 'hunter')) return false;
  }
  if (f.q) { const n = String(itemName(it)).toLowerCase(); if (!n.includes(f.q)) return false; }
  if (f.mine) return o.ak === ak;
  return true;
};
SRV.tpGear = function (s, f) {
  f = f && typeof f === 'object' ? f : {};
  const F = { sl: typeof f.sl === 'string' && (SLOT_VALUE[f.sl] || f.sl === 'pet') ? f.sl : '', r: Math.max(0, Math.min(4, f.r | 0)), lo: Math.max(0, Math.min(MAX_LEVEL, f.lo | 0)), hi: Math.max(0, Math.min(MAX_LEVEL, f.hi | 0)),
    ln: typeof f.ln === 'string' && GEAR_LINES[f.ln] ? f.ln : '', kd: typeof f.kd === 'string' && /^[a-z]{1,12}$/.test(f.kd) ? f.kd : '',
    c: typeof f.c === 'string' && CLASSES[f.c] ? f.c : '', q: typeof f.q === 'string' ? f.q.trim().toLowerCase().slice(0, 30) : '', so: ['p', 'pd', 'n', 'l'].includes(f.so) ? f.so : 'p', pg: Math.max(0, Math.min(999, f.pg | 0)) };
  const L = Object.values(SRV.tp.o).filter(o => o.t === 'g' && SRV.tpGearFits(o, F, s.key));
  const so = F.so; L.sort((a, b) => so === 'pd' ? b.p - a.p : so === 'n' ? b.at - a.at : so === 'l' ? ((b.it.req | 0) - (a.it.req | 0)) || (a.p - b.p) : (a.p - b.p) || (a.at - b.at));
  const per = 12, pages = Math.max(1, Math.ceil(L.length / per)), pg = Math.min(F.pg, pages - 1);
  return { f: F, pg, pages, n: L.length, list: L.slice(pg * per, pg * per + per).map(o => [o.id, o.it, o.p, o.n, o.ak === s.key ? 1 : 0, o.ex]) };
};
SRV.tpSend = function (s, what, f) {
  if (what === 'mk') s.out.push(['tp', { w: 'mk', mk: SRV.tpMarket() }]);
  else if (what === 'my') s.out.push(['tp', Object.assign({ w: 'my' }, SRV.tpMy(s))]);
  else if (what === 'gd') { const k = f && typeof f.k === 'string' ? f.k : ''; if (tpGood(k)) s.out.push(['tp', Object.assign({ w: 'gd' }, SRV.tpDepth(k))]); }
  else if (what === 'gear') s.out.push(['tp', Object.assign({ w: 'gear' }, SRV.tpGear(s, f))]);
};
// after a change by this player: saved at once, and their window brought up to date
SRV.tpDone = function (s, msg, col) {
  SRV.tpDirty = true; s.dirty = true; SRV.tpFlush.add(s);
  if (msg) s.out.push(['log', msg, col || '#e8c470']);
  SRV.tpSend(s, 'my'); SRV.tpSend(s, 'mk'); s.out.push(['tpp']);
};
// ----- orders -----
SRV.tpNew = function (s, t, o) {
  const now = Date.now(), id = 'o' + (++SRV.tp.seq).toString(36) + Math.floor(Math.random() * 1296).toString(36);
  const O = Object.assign({ id, t, ck: SRV.tpCk(s), n: s.p.name, ak: s.key, f: 0, at: now, ex: now + TP_DAYS * 864e5 }, o);
  SRV.tp.o[id] = O; SRV.tpDirty = true; return O;
};
// one trade between a buy order B and a sell order S: n of the good at price each
SRV.tpFill = function (B, S, n, price) {
  B.f += n; S.f += n;
  const total = n * price, tax = tpTax(total), name = tpGoodName(B.gk);
  const sb = SRV.tpBox(S.ck, S.n); sb.g += total - tax;
  const bb = SRV.tpBox(B.ck, B.n); SRV.tpBoxAdd(bb, tpMakeItem(B.gk, n)); if (B.p > price) bb.g += n * (B.p - price);
  const H = SRV.tpOwn(SRV.tp.hist, B.gk) || (SRV.tp.hist[B.gk] = []); H.push([Date.now(), price, n]); if (H.length > 60) H.splice(0, H.length - 60);
  SRV.tp.log.push([Date.now(), B.n, S.n, name, n, price]); if (SRV.tp.log.length > 3000) SRV.tp.log.splice(0, SRV.tp.log.length - 3000);
  console.log('[tradepost] ' + S.n + ' sold ' + n + ' ' + name + ' to ' + B.n + ' at ' + price + 'g each (' + tax + 'g tax)');
  SRV.tpTell(S.ck, 'Trading Post: you sold ' + fmt(n) + ' ' + name + ' for ' + goldN(total - tax) + ' gold. Collect it at the Trade Clerk.');
  SRV.tpTell(B.ck, 'Trading Post: you bought ' + fmt(n) + ' ' + name + '. Collect it at the Trade Clerk.');
  SRV.tpDirty = true;
};
SRV.tpMatch = function (o) {
  const sell = o.t === 's';
  const L = Object.values(SRV.tp.o).filter(x => x.gk === o.gk && x.t === (sell ? 'b' : 's') && x.ak !== o.ak && SRV.tpLeft(x) > 0 && (sell ? x.p >= o.p : x.p <= o.p));
  L.sort((a, b) => (sell ? b.p - a.p : a.p - b.p) || a.at - b.at);
  for (const x of L) { const r = SRV.tpLeft(o); if (!r) break; const n = Math.min(r, SRV.tpLeft(x)); if (n > 0) { if (sell) SRV.tpFill(x, o, n, x.p); else SRV.tpFill(o, x, n, x.p); } }
  for (const x of [o, ...L]) if (SRV.tpOwn(SRV.tp.o, x.id) === x && !SRV.tpLeft(x)) delete SRV.tp.o[x.id];
};
// an order or listing ends (cancelled or run out): what is left goes to the collection box
SRV.tpReturn = function (o) {
  const b = SRV.tpBox(o.ck, o.n), r = SRV.tpLeft(o);
  if (o.t === 's' && r) SRV.tpBoxAdd(b, tpMakeItem(o.gk, r));
  else if (o.t === 'b' && r) b.g += r * o.p;
  else if (o.t === 'g' && o.it) b.it.push(o.it);
  delete SRV.tp.o[o.id]; SRV.tpDirty = true;
};
SRV.tpSlotsFull = function (s) { return SRV.tpMine(SRV.tpCk(s)).length >= TP_SLOTS; };
{
  ACT.tpView = function (what, f) { const s = SRV.ses, e = SRV.tpGate(s); if (e) { SRV.tpErr(s, e); s.out.push(['tp', { w: 'no', why: e }]); return; } SRV.tpSend(s, what, f); };
  ACT.tpSell = function (gk, qty, price) {
    const s = SRV.ses, p = P_, e = SRV.tpGate(s); if (e) { SRV.tpErr(s, e); return; }
    if (!tpTraded(gk)) return;
    if (!(qty >= 1) || !(price >= 1)) { log('Choose an amount and a price of at least 1.', '#ff8060'); return; }
    if (qty * price > TP_MAX_TOTAL) { log('That order is worth too much gold at once.', '#ff8060'); return; }
    if (SRV.tpSlotsFull(s)) { log('You already have ' + TP_SLOTS + ' orders and listings on the Trading Post.', '#ff8060'); return; }
    let have = 0; for (const it of p.bag) if (it && stackKey(it) === gk && !it.bound && !it.lk) have += it.qty; // (locked items are never sold)
    if (have < qty) { log('You do not have that many in your bags.', '#ff8060'); SRV.tpSend(s, 'my'); return; }
    let need = qty;
    for (let i = p.bag.length - 1; i >= 0 && need > 0; i--) { const it = p.bag[i]; if (!it || stackKey(it) !== gk || it.bound || it.lk) continue; const n = Math.min(need, it.qty); it.qty -= n; need -= n; if (it.qty <= 0) p.bag[i] = null; }
    const o = SRV.tpNew(s, 's', { gk, p: price, q: qty });
    SRV.tpMatch(o);
    const sold = o.f;
    SRV.tpDone(s, sold >= qty ? 'Sold at once: ' + fmt(qty) + ' ' + tpGoodName(gk) + '. Collect the gold below.' : sold ? 'Sold ' + fmt(sold) + ' at once; the other ' + fmt(qty - sold) + ' wait for a buyer.' : 'Your sell order for ' + fmt(qty) + ' ' + tpGoodName(gk) + ' is up.');
    sfx('coin');
  };
  ACT.tpBuy = function (gk, qty, price) {
    const s = SRV.ses, p = P_, e = SRV.tpGate(s); if (e) { SRV.tpErr(s, e); return; }
    if (!tpTraded(gk)) return;
    if (!(qty >= 1) || !(price >= 1)) { log('Choose an amount and a price of at least 1.', '#ff8060'); return; }
    const total = qty * price;
    if (total > TP_MAX_TOTAL) { log('That order is worth too much gold at once.', '#ff8060'); return; }
    if (SRV.tpSlotsFull(s)) { log('You already have ' + TP_SLOTS + ' orders and listings on the Trading Post.', '#ff8060'); return; }
    if (!(p.gold >= total)) { log('You do not have enough gold for that order (' + fmt(total) + ').', '#ff8060'); return; }
    p.gold -= total;
    const o = SRV.tpNew(s, 'b', { gk, p: price, q: qty });
    SRV.tpMatch(o);
    const got = o.f;
    SRV.tpDone(s, got >= qty ? 'Bought at once: ' + fmt(qty) + ' ' + tpGoodName(gk) + '. Collect it below.' : got ? 'Bought ' + fmt(got) + ' at once; the other ' + fmt(qty - got) + ' wait for a seller.' : 'Your buy order for ' + fmt(qty) + ' ' + tpGoodName(gk) + ' is up.');
    sfx('coin');
  };
  ACT.tpList = function (i, uidMeant, price) {
    const s = SRV.ses, p = P_, e = SRV.tpGate(s); if (e) { SRV.tpErr(s, e); return; }
    const it = p.bag[i]; if (!it || it.uid !== uidMeant) { log('That item has moved: try again.', '#ff8060'); SRV.tpSend(s, 'my'); return; }
    if (it.kind !== 'gear' && !tpIsPet(it)) return; // (gear and pets: each one listed on its own)
    if (it.bound || it.trial) { log('That item cannot be traded.', '#ff8060'); return; }
    if (it.lk) { log('This item is locked. Unlock it first to sell it.', '#ff8060'); return; }
    if (!(price >= 1) || price > TP_MAX_TOTAL) { log('Choose a price of at least 1.', '#ff8060'); return; }
    if (SRV.tpSlotsFull(s)) { log('You already have ' + TP_SLOTS + ' orders and listings on the Trading Post.', '#ff8060'); return; }
    p.bag[i] = null;
    SRV.tpNew(s, 'g', { it, p: price, q: 1 });
    SRV.tpDone(s, itemName(it) + ' is listed for ' + goldN(price) + ' gold.'); sfx('click');
  };
  ACT.tpBuyGear = function (id, priceSeen) {
    const s = SRV.ses, p = P_, e = SRV.tpGate(s); if (e) { SRV.tpErr(s, e); return; }
    const o = SRV.tpOwn(SRV.tp.o, id);
    if (!o || o.t !== 'g' || !o.it) { log('That item has already been sold or taken down.', '#ff8060'); SRV.tpSend(s, 'my'); s.out.push(['tpp']); return; }
    if (o.ak === s.key) { log('You cannot buy your own listing.', '#ff8060'); return; }
    if (o.p !== priceSeen) { log('The price has changed: look again.', '#ff8060'); s.out.push(['tpp']); return; }
    if (!(p.gold >= o.p)) { log('You do not have enough gold (' + fmt(o.p) + ').', '#ff8060'); return; }
    const k = p.bag.indexOf(null); if (k < 0) { log('Your bags are full.', '#ff8060'); return; }
    const it = o.it, tax = tpTax(o.p);
    p.gold -= o.p; p.bag[k] = it; delete SRV.tp.o[o.id];
    const sb = SRV.tpBox(o.ck, o.n); sb.g += o.p - tax;
    SRV.tp.log.push([Date.now(), p.name, o.n, itemName(it), 1, o.p]); if (SRV.tp.log.length > 3000) SRV.tp.log.splice(0, SRV.tp.log.length - 3000);
    console.log('[tradepost] ' + o.n + ' sold ' + itemName(it) + ' to ' + p.name + ' for ' + o.p + 'g (' + tax + 'g tax)');
    SRV.tpTell(o.ck, 'Trading Post: ' + itemName(it) + ' sold for ' + goldN(o.p - tax) + ' gold. Collect it at the Trade Clerk.');
    SRV.tpDone(s, 'You bought ' + itemName(it) + ' for ' + goldN(o.p) + ' gold.'); sfx('coin');
  };
  ACT.tpCancel = function (id) {
    const s = SRV.ses, e = SRV.tpGate(s); if (e) { SRV.tpErr(s, e); return; }
    const o = SRV.tpOwn(SRV.tp.o, id); if (!o || o.ck !== SRV.tpCk(s)) { SRV.tpSend(s, 'my'); return; }
    SRV.tpReturn(o);
    SRV.tpDone(s, (o.t === 'g' ? 'Listing' : 'Order') + ' taken down: what was left is in your collection box.');
  };
  ACT.tpCollect = function () {
    const s = SRV.ses, p = P_, e = SRV.tpGate(s); if (e) { SRV.tpErr(s, e); return; }
    const ck = SRV.tpCk(s), b = SRV.tpOwn(SRV.tp.box, ck); if (!b) return;
    const g = Math.floor(b.g); if (g > 0) { p.gold += g; b.g -= g; }
    const keep = []; let n = 0;
    for (const it of b.it) {
      if (!it) continue;
      const k = stackKey(it);
      if (!k) { const j = p.bag.indexOf(null); if (j >= 0) { p.bag[j] = it; n++; } else keep.push(it); continue; }
      const max = stackMax(it); let room = 0;
      for (const x of p.bag) { if (!x) room += max; else if (stackKey(x) === k) room += Math.max(0, max - x.qty); }
      const take = Math.min(room, it.qty);
      if (take > 0 && addToContainer(p.bag, Object.assign({}, it, { uid: uid(), qty: take }))) { it.qty -= take; n++; }
      if (it.qty > 0) keep.push(it);
    }
    b.it = keep;
    if (!b.it.length && !(b.g > 0)) delete SRV.tp.box[ck];
    SRV.tpDone(s, (g > 0 ? 'You collect ' + goldN(g) + ' gold' + (n ? ' and your items' : '') : n ? 'You collect your items' : 'Nothing to collect') + (keep.length ? '. Your bags are full: the rest stays in your collection box.' : '.'));
    if (g > 0) sfx('coin');
  };
}
// run out: back to the collection box (checked once a minute)
SRV.tpTick = function () {
  if (!SRV.hasTp || SRV.tpOff) return;
  const now = Date.now();
  for (const o of Object.values(SRV.tp.o)) if (o.ex && o.ex < now) {
    SRV.tpReturn(o);
    SRV.tpTell(o.ck, 'Trading Post: your ' + (o.t === 'g' ? 'listing of ' + itemName(o.it) : (o.t === 's' ? 'sell' : 'buy') + ' order for ' + tpGoodName(o.gk)) + ' ran out. What was left is in your collection box.');
  }
};
{ const tk0 = SRV.tick; SRV.tick = function (dt) { tk0(dt); if (SRV.hasTp && SRV.tk % 1200 === 600) SRV.tpTick(); }; }
// logging in: a word if something is waiting in the collection box
{ const ap0 = SRV.addPlayer; SRV.addPlayer = function () {
  const s = ap0.apply(this, arguments);
  try { if (SRV.hasTp && s && s.p) { const b = SRV.tpOwn(SRV.tp.box, SRV.tpCk(s)); if (b && (b.g > 0 || b.it.length)) s.out.push(['log', 'You have ' + (b.g > 0 ? goldN(Math.floor(b.g)) + ' gold' + (b.it.length ? ' and items' : '') : 'items') + ' waiting at the Trade Clerk in Pyrehold.', '#e8c470']); } } catch (e) { console.log('[tradepost] login: ' + e.message); }
  return s;
}; }
// ===== Transmog: the bank is looked through once for looks to unlock (the bags and what is worn: 08q_transmog.js) =====
{ const ap0 = SRV.addPlayer; SRV.addPlayer = function () {
  const s = ap0.apply(this, arguments);
  try { if (s && s.p && typeof tmogData === 'function') { const T = tmogData(s.p); if (!T.st) { T.st = 1; for (const it of s.save.stash || []) tmogUnlock(s.p, it); } } } catch (e) { console.log('[transmog] login: ' + e.message); }
  return s;
}; }
// ===== Fishing the RuneScape way: which places are open (sent when they change) and who fishes where nearby =====
{ const sn0 = SRV.snap; SRV.snap = function (s) {
  const out = sn0(s), I = s.inst, W = I && I.map;
  if (W && W.fishGrounds && s.p) {
    if (s.fsV !== (W.fishV || 0) || s.fsI !== I) { s.fsV = W.fishV || 0; s.fsI = I; const L = []; for (const g of W.fishGrounds) for (const o of g.spots) if (!o.depleted) L.push(o.oi); out.fs = L; }
    const fl = [];
    for (const q of I.players) if (q !== s.p && q.picking && q.picking.kind === 'fishing' && q.picking.o && q.picking.o.oi !== undefined && Math.abs(q.x - s.p.x) < 26 && Math.abs(q.y - s.p.y) < 26) fl.push([q.name, q.picking.o.oi, Math.round(q.picking.t * 10) / 10, q.picking.caught === undefined ? -1 : q.picking.caught]);
    if (fl.length) out.fl = fl;
  }
  return out;
}; }
// ===== Verdrath, the Sunken Crown: one shared map for everyone (like the open world), its monsters run here =====
if (typeof genVerdrath === 'function') { // (a game version without Verdrath: none of this)
SRV.vdInst = function () {
  if (!SRV.vd) {
    const map = genVerdrath(); G.vdMap = map; // (the game's own vdMap() then finds this one)
    const mons = map.spawns.map(sp => spawnMonster(sp, map)); G.vdMons = mons;
    SRV.vd = SRV.newInst('vd', map, mons);
  } else if (SRV.insts.get(SRV.vd.id) !== SRV.vd) SRV.insts.set(SRV.vd.id, SRV.vd);
  return SRV.vd;
};
SRV.enterVd = function (s, pos) {
  const I = SRV.vdInst();
  if (s.inst === SRV.world) s.returnPos = null;
  { const I0 = s.inst; if (I0 && I0.fg && !I0.fg.done) SRV.fgameFinish(I0, true); } s.trun = null;
  const sp = pos || I.map.spawnPoint; SRV.joinInst(s, I, sp.x, sp.y);
};
// the game's own "go there" for Verdrath moves the player between the server's maps
enterVerdrath = function (pos) { if (SRV.ses) SRV.enterVd(SRV.ses, pos); };
{ const in0 = interact; interact = function (o) {
  const s = SRV.ses; if (!SRV.inst || !s) return in0(o);
  if (o.type === 'vgate') { useVdGate(o); return; }
  if (o.vd === 'leave') { if (SRV.vd && s.inst === SRV.vd) { SRV.leaveToWorld(s, vdGatePos()); log('You leave Verdrath.', '#9ad070'); } return; }
  return in0(o);
}; }
// the map stays (like the open world) even while nobody is in it
{ const ce0 = SRV.closeEmptyRuns; SRV.closeEmptyRuns = function () { if (SRV.vd) SRV.vd.emptyAt = 0; const had = SRV.vd && SRV.insts.get(SRV.vd.id); ce0(); if (had && !SRV.insts.get(SRV.vd.id)) SRV.insts.set(SRV.vd.id, SRV.vd); }; }
// the browser builds the same map when the server says so
{ const sn0 = SRV.snap; SRV.snap = function (s) { const out = sn0(s); out.vd = SRV.vd && s.inst === SRV.vd ? 1 : 0; return out; }; }
// logged out in Verdrath: back in Verdrath (the save says so), at the same spot if it is still open ground
{ const ap0 = SRV.addPlayer; SRV.addPlayer = function (key, c, I, x, y, stash) {
  const s = ap0.apply(this, arguments);
  try { if (c && c.pos && c.pos.m === 'vd' && I === SRV.world) { const was = SRV.ses; SRV.enterSes(s); try { SRV.enterVd(s, vdSafePos(c.pos)); } finally { SRV.enterSes(was); } } } catch (e) { console.log('[verdrath] login: ' + e.message); }
  return s;
}; }
vdMap = function () { return SRV.vdInst().map; }; vdMons = function () { return SRV.vdInst().monsters; }; // (always the one shared map)
}
// damage numbers: the damage a player deals goes to that player (also from damage over time, pets and the like, which land
// while the monsters move), the damage a player takes (and Dodged, Blocked, Absorbed) to the player it happened to
{ const isNum = t => /^-?\d+!?$/.test(String(t.text));
  const hm1 = hurtMonster; hurtMonster = function (m, amt, o) { const n = G.texts.length, r = hm1.apply(this, arguments);
    const who = o && o.remote && o.remote._ses ? o.remote : m && m.lastHit, s = who && who._ses ? who._ses : SRV.phase === 'p' ? SRV.ses : null;
    if (s) for (let i = n; i < G.texts.length; i++) { const t = G.texts[i]; if (t && !t.ses && isNum(t)) t.ses = s; } return r; };
  const hp1 = hurtPlayer; hurtPlayer = function () { const n = G.texts.length, r = hp1.apply(this, arguments), s = P_ && P_._ses;
    if (s) for (let i = n; i < G.texts.length; i++) { const t = G.texts[i]; if (t && !t.ses) t.ses = s; } return r; }; }
// ===== Pets (08za_pets.js): the pet a player has out goes with their look, as the fifth part of the look tag =====
{ const ct0 = SRV.cosTag; SRV.cosTag = function (q) {
  const t = ct0(q), pt = typeof petTagOf === 'function' ? petTagOf(q) : '';
  if (!pt) return t;
  const a = (t || '||').split('|'); while (a.length < 4) a.push(''); a[4] = pt; return a.join('|');
}; }
// the Owner's /pet for another player comes through the staff gift box as a stand-in ('petgift'): made into the real pet here
{ const gg0 = SRV.giveGifts; SRV.giveGifts = function (s, list) {
  const L = (list || []).map(e => {
    if (!e || !e.item || e.item.kind !== 'mat' || e.item.id !== 'petgift') return e;
    return typeof PET_DEF !== 'undefined' && PET_DEF[e.item.pet] ? Object.assign({}, e, { item: petItem(e.item.pet) }) : Object.assign({}, e, { item: null });
  });
  return gg0.call(this, s, L);
}; }

// ===== staff, per character (from the account server's inbox): a rank given or taken while the character plays, and
// every Ascension path of the character's class unlocked by an Owner =====
{ const gg1 = SRV.giveGifts; SRV.giveGifts = function (s, list) {
  const rest = [];
  for (const e of list || []) {
    if (e && (e.rankSet || e.ascAll)) {
      const was = SRV.ses; SRV.enterSes(s);
      try {
        const p = s.p, by = e.by ? ' by ' + e.by : '';
        if (e.rankSet) {
          const r = ['owner', 'coowner', 'admin', 'mod'].indexOf(e.rank) >= 0 ? e.rank : null;
          if (r) p.rank = r; else { delete p.rank; p.god = false; p.ohk = false; }
        }
        if (e.ascAll) {
          const paths = ASC_OF_CLASS[p.cls] || [];
          if (!paths.length) log('Ascension was unlocked for you' + by + ', but your class has no Ascension paths yet.', '#ffd060');
          else {
            const a = ascOf(p);
            for (const k of paths) if (a.un.indexOf(k) < 0) a.un.push(k);
            a.q.step = ASC_STEPS.length; if (!a.q.pick) a.q.pick = a.un[0];
            a.rite = { path: '', rel: {} };
            if (!a.on) a.on = a.un[0];
            if (p.level >= ASC_LVL) { ascSetBar(p, a.on); a.bars[a.on] = p.bar.slice(); }
            ascPassiveSync(p); calcStats(p);
            log('Every Ascension path of your class has been unlocked' + by + '.' + (p.level >= ASC_LVL ? ' Open the Ascension window to choose your path.' : ' Its abilities open from level ' + ASC_LVL + '.'), '#ffd060');
          }
        }
        s.dirty = true;
      } finally { SRV.enterSes(was); }
      continue;
    }
    rest.push(e);
  }
  return rest.length ? gg1.call(this, s, rest) : undefined;
}; }

// gear sets and the map marker (08zd_qol.js) are part of the character the browser is sent
SRV.CHAR_KEYS.push('gsets', 'mk');

// ===== Trading Post: a word when your orders fill while you play (one line per order per moment, with a coin sound) =====
// Lines made in the same moment are gathered: twelve sellers filling one buy order give one line, not twelve.
SRV.tpNotes = new Map();
SRV.tpQ = function (ck) { let q = SRV.tpNotes.get(ck); if (!q) SRV.tpNotes.set(ck, q = { o: new Map(), l: [], skip: SRV.ses }); return q; };
SRV.tpTell = function (ck, msg) { const q = SRV.tpQ(ck); if (q.l.length < 20 && !q.l.includes(msg)) q.l.push(msg); };
SRV.tpFill = function (B, S, n, price) {
  B.f += n; S.f += n;
  const total = n * price, tax = tpTax(total), name = tpGoodName(B.gk);
  const sb = SRV.tpBox(S.ck, S.n); sb.g += total - tax;
  const bb = SRV.tpBox(B.ck, B.n); SRV.tpBoxAdd(bb, tpMakeItem(B.gk, n)); if (B.p > price) bb.g += n * (B.p - price);
  const H = SRV.tpOwn(SRV.tp.hist, B.gk) || (SRV.tp.hist[B.gk] = []); H.push([Date.now(), price, n]); if (H.length > 60) H.splice(0, H.length - 60);
  SRV.tp.log.push([Date.now(), B.n, S.n, name, n, price]); if (SRV.tp.log.length > 3000) SRV.tp.log.splice(0, SRV.tp.log.length - 3000);
  console.log('[tradepost] ' + S.n + ' sold ' + n + ' ' + name + ' to ' + B.n + ' at ' + price + 'g each (' + tax + 'g tax)');
  for (const [O, sell] of [[S, true], [B, false]]) {
    const q = SRV.tpQ(O.ck); let e = q.o.get(O.id); if (!e) q.o.set(O.id, e = { sell, name, n: 0, g: 0, O });
    e.n += n; e.g += sell ? total - tax : total;
  }
  SRV.tpDirty = true;
};
SRV.tpNoteFlush = function () {
  if (!SRV.tpNotes.size) return;
  const N = SRV.tpNotes; SRV.tpNotes = new Map();
  for (const [ck, q] of N) {
    const lines = [];
    for (const e of q.o.values()) {
      const O = e.O, done = (O.f | 0) >= (O.q | 0), of = O.q > e.n ? fmt(e.n) + ' of your ' + fmt(O.q) : 'your ' + fmt(e.n);
      lines.push(e.sell ? 'Trading Post: ' + of + ' ' + e.name + ' sold for ' + goldN(e.g) + ' gold' + (done && O.q > e.n ? ', and that order is done' : '') + '. It waits in your collection box.'
        : 'Trading Post: your buy order got ' + (O.q > e.n ? fmt(e.n) + ' of ' + fmt(O.q) : fmt(e.n)) + ' ' + e.name + (done && O.q > e.n ? ', and it is done' : '') + '. They wait in your collection box.');
    }
    for (const l of q.l) lines.push(l.replace('Collect it at the Trade Clerk.', 'It waits in your collection box.'));
    for (const s of SRV.sessions.values()) if (s.p && s !== q.skip && SRV.gk(s.p.name) === ck) { for (const l of lines.slice(0, 8)) s.out.push(['tpn', l]); s.out.push(['tpp']); }
  }
};
{ const tk0 = SRV.tick; SRV.tick = function (dt) { tk0(dt); if (SRV.hasTp) SRV.tpNoteFlush(); }; }

// ===== Loot filter (08ze_lootf.js): a corpse holding only gear below your filter is marked, so it does not glow for you =====
SRV.CHAR_KEYS.push('lf', 'ach');
{ const lf0 = SRV.lootFlags; SRV.lootFlags = function (m, p) {
  const f = lf0(m, p);
  if (f === 65536 && typeof lootOnlyFiltered === 'function' && (p.lf | 0) > 0) { const src = SRV.lootSrcFor(m, p); if (src && lootOnlyFiltered(src.loot, p)) return f | 524288; }
  return f;
}; }

// ===== The Party Finder (08zf_muster.js): notices of groups looking for players =====
// A notice stays until its group is full or its leader takes it down, also while the leader is offline and across
// restarts (SRV.mb is saved by the worker, next to the Trading Post's file). Every change goes to everyone online at once.
SRV.hasMb = typeof mbPlaces === 'function';
SRV.mb = { p: {}, seq: 0 }; SRV.mbDirty = false; SRV.mbAsks = new Map(); SRV.mbSig = ''; // mbAsks: leader's account -> Map(asker name -> when)
SRV.mbLoad = function (d) {
  if (!d || typeof d !== 'object' || !d.p || typeof d.p !== 'object') return;
  const p = {};
  for (const id in d.p) { const P = d.p[id]; if (P && typeof P.ak === 'string' && typeof P.n === 'string' && Number.isInteger(P.pl) && Number.isInteger(P.size)) p[id] = { id, ak: P.ak, n: P.n, cls: String(P.cls || ''), lvl: P.lvl | 0, pl: P.pl, size: P.size, have: Math.max(1, P.have | 0), note: String(P.note || '').slice(0, 80), at: +P.at || Date.now() }; }
  SRV.mb = { p, seq: d.seq | 0 }; SRV.mbSig = '';
};
SRV.mbHave = function (s) { return s && s.party && Array.isArray(s.party.mem) ? s.party.mem.length : 1; };
SRV.mbLive = function (P) { const L = SRV.sessions.get(P.ak); return L && L.p && L.p.name === P.n ? L : null; };
SRV.mbSync = function () { // what the leaders online show now (level, party size); a full group's notice comes down
  for (const id in SRV.mb.p) {
    const P = SRV.mb.p[id], L = SRV.mbLive(P); if (!L) continue;
    const h = SRV.mbHave(L); if (h !== P.have || L.p.level !== P.lvl) { P.have = h; P.lvl = L.p.level; SRV.mbDirty = true; }
    if (h >= P.size) { delete SRV.mb.p[id]; SRV.mbDirty = true; L.out.push(['log', 'Party Finder: your group is full, so your notice was taken down.', '#e8c470']); }
  }
};
SRV.mbList = function (s) {
  const now = Date.now(), out = [];
  for (const id in SRV.mb.p) { const P = SRV.mb.p[id], L = SRV.mbLive(P); out.push([P.id, P.n, P.cls, P.lvl, P.pl, P.size, Math.min(P.size, P.have), P.note, Math.floor((now - P.at) / 1000), P.ak === s.key ? 1 : 0, L ? 1 : 0]); }
  return out.sort((a, b) => (b[10] - a[10]) || (a[8] - b[8]));
};
SRV.mbSend = function (s) { s.out.push(['mb', { list: SRV.mbList(s) }]); };
SRV.mbAll = function () { SRV.mbSync(); for (const s of SRV.sessions.values()) if (s.p) SRV.mbSend(s); SRV.mbSig = SRV.mbSigNow(); };
SRV.mbSigNow = function () { const a = []; for (const id in SRV.mb.p) { const P = SRV.mb.p[id]; a.push(id + ':' + P.have + ':' + P.lvl + ':' + (SRV.mbLive(P) ? 1 : 0)); } return a.join('|'); };
SRV.mbTick = function () {
  SRV.mbSync(); const sig = SRV.mbSigNow(); if (sig !== SRV.mbSig) SRV.mbAll(); // (someone came online or left, a party grew...)
  const now = Date.now();
  for (const [k, M] of SRV.mbAsks) { for (const [n, t] of M) if (now - t > 300000) M.delete(n); if (!M.size) SRV.mbAsks.delete(k); }
};
SRV.mbNote = function (t) { return typeof t === 'string' ? t.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, MB_NOTE) : ''; };
if (SRV.hasMb) {
  ACT.mbView = function () { SRV.mbSync(); SRV.mbSend(SRV.ses); };
  ACT.mbPost = function (pl, size, note) {
    const s = SRV.ses, p = P_;
    if (!Number.isInteger(pl) || pl < 0 || pl >= mbPlaces().length || !Number.isInteger(size) || size < 2 || size > PARTY_MAX) return;
    const have = SRV.mbHave(s); if (have >= size) { log('Your group already has that many players.', '#ff8060'); return; }
    if (Date.now() - (s.mbPostT || 0) < 10000) { log('Wait a few seconds before posting again.', '#ff8060'); return; }
    s.mbPostT = Date.now();
    for (const id in SRV.mb.p) if (SRV.mb.p[id].ak === s.key) delete SRV.mb.p[id];
    const id = 'm' + (++SRV.mb.seq).toString(36) + Math.random().toString(36).slice(2, 6);
    SRV.mb.p[id] = { id, ak: s.key, n: p.name, cls: p.cls, lvl: p.level, pl, size, have, note: SRV.mbNote(note), at: Date.now() };
    SRV.mbDirty = true; log('Your notice is up on the Party Finder. It stays until your group is full.', '#e8c470'); SRV.mbAll();
  };
  ACT.mbDrop = function () { const s = SRV.ses; let n = 0; for (const id in SRV.mb.p) if (SRV.mb.p[id].ak === s.key) { delete SRV.mb.p[id]; n++; } if (n) { SRV.mbDirty = true; log('You took your notice down.', '#a0a0a0'); } SRV.mbAll(); };
  ACT.mbAsk = function (id) {
    const s = SRV.ses, p = P_, P = typeof id === 'string' && Object.prototype.hasOwnProperty.call(SRV.mb.p, id) ? SRV.mb.p[id] : null, L = P && SRV.mbLive(P);
    if (!P) { log('That notice has been taken down.', '#ff8060'); SRV.mbSend(s); return; }
    if (P.ak === s.key) return;
    if (!L) { log(P.n + ' is not online right now. Ask again when they are back.', '#ff8060'); return; }
    if (s.party) { log('Leave your party first to join another group.', '#ff8060'); return; }
    if (SRV.mbHave(L) >= P.size) { log('That group is already full.', '#ff8060'); return; }
    const M = SRV.mbAsks.get(P.ak) || new Map(); SRV.mbAsks.set(P.ak, M);
    const t = M.get(p.name.toLowerCase()) || 0; if (Date.now() - t < 60000) { log('You have asked already: wait for their answer.', '#a0a0a0'); return; }
    M.set(p.name.toLowerCase(), Date.now());
    L.out.push(['mba', { n: p.name, cls: p.cls, lvl: p.level, pl: P.pl }]);
    log('You asked ' + P.n + ' to join their group. You join as soon as they accept.', '#e8c470');
  };
  ACT.mbAnswer = function (name, yes) {
    const s = SRV.ses, M = SRV.mbAsks.get(s.key), k = String(name || '').toLowerCase();
    if (!M || !M.has(k)) return; // (only an answer to someone who asked)
    M.delete(k); const A = SRV.sesByName(k); if (!A) return;
    A.out.push(['log', yes ? P_.name + ' accepted: you are joining their party.' : P_.name + ' declined your request to join.', yes ? '#e8c470' : '#a0a0a0']);
  };
  { const tk0 = SRV.tick; SRV.tick = function (dt) { tk0(dt); if (SRV.tk % 20 === 7) SRV.mbTick(); }; }
}
// ===== The Collection Log (08zg_clog.js): each player's achievements are looked over every few seconds here =====
if (typeof achScan === 'function') {
  SRV.achScanAll = function () {
    for (const s of [...SRV.sessions.values()]) {
      if (!s.p || !s.inst || s.sessionGone) continue;
      const I = SRV.inst, was = SRV.ses;
      try { SRV.enterInst(s.inst); SRV.enterSes(s); if (achScan(s.p)) s.dirty = true; }
      catch (e) { console.log('[ach] ' + e.message); }
      finally { SRV.enterSes(was); if (I) SRV.enterInst(I); }
    }
  };
  { const tk0 = SRV.tick; SRV.tick = function (dt) { tk0(dt); if (SRV.tk % 80 === 40) SRV.achScanAll(); }; }
  // the Trading Post: a first order or listing
  if (SRV.hasTp) { const tn0 = SRV.tpNew; SRV.tpNew = function (s) { const o = tn0.apply(this, arguments); try { if (s && s.p) { const A = achOf(s.p); A.c.tp = (A.c.tp | 0) + 1; } } catch (e) { } return o; }; }
  // the Muster Board: joining a group
  if (SRV.hasMb) { const ma0 = ACT.mbAnswer; ACT.mbAnswer = function (name, yes) { const M = SRV.mbAsks.get(SRV.ses.key), k = String(name || '').toLowerCase(), asked = !!(M && M.has(k)); const r = ma0.apply(this, arguments); if (asked && yes) { const A = SRV.sesByName(k); if (A) { const R = achOf(A.p); R.c.mb = (R.c.mb | 0) + 1; A.dirty = true; } } return r; }; }
}

// ===== Trading Post: Buy now and Sell now. They trade at once with the cheapest sellers or the best buyers, up to the
// price the player saw, and leave no order behind: what cannot be traded at that moment is not (its gold or goods come
// straight back). What was bought, and the gold from a sale, go straight into the bags (the collection box if full).
if (SRV.hasTp) {
  ACT.tpBuyNow = function (gk, qty, maxEach) {
    const s = SRV.ses, p = P_, e = SRV.tpGate(s); if (e) { SRV.tpErr(s, e); return; }
    if (!tpTraded(gk) || !(qty >= 1) || !(maxEach >= 1)) return;
    const total = qty * maxEach, name = tpGoodName(gk);
    if (total > TP_MAX_TOTAL) { log('That is worth too much gold at once.', '#ff8060'); return; }
    if (!(p.gold >= total)) { log('You do not have enough gold for that (' + fmt(total) + ').', '#ff8060'); return; }
    p.gold -= total;
    const o = SRV.tpNew(s, 'b', { gk, p: maxEach, q: qty }); SRV.tpMatch(o);
    const got = o.f; if (SRV.tpOwn(SRV.tp.o, o.id) === o) delete SRV.tp.o[o.id];
    p.gold += (qty - got) * maxEach; SRV.tpDirty = true; // (what was not bought: its gold back at once)
    if (!got) { SRV.tpDone(s, 'Nothing is for sale at that price any more: look again.', '#ff8060'); SRV.tpSend(s, 'gd', { k: gk }); return; }
    const quiet = SRV.tpDone; SRV.tpDone = function () {}; try { ACT.tpCollect(); } finally { SRV.tpDone = quiet; }
    const box = SRV.tpOwn(SRV.tp.box, SRV.tpCk(s)), left = !!(box && box.it.length);
    SRV.tpDone(s, 'Bought ' + fmt(got) + ' ' + name + (got < qty ? ' (only ' + fmt(got) + ' were for sale at that price)' : '') + (left ? '. Your bags are full: the rest waits in your collection box.' : '.'));
    SRV.tpSend(s, 'gd', { k: gk }); sfx('coin');
  };
  ACT.tpSellNow = function (gk, qty, minEach) {
    const s = SRV.ses, p = P_, e = SRV.tpGate(s); if (e) { SRV.tpErr(s, e); return; }
    if (!tpTraded(gk) || !(qty >= 1) || !(minEach >= 1)) return;
    const name = tpGoodName(gk);
    if (qty * minEach > TP_MAX_TOTAL) { log('That is worth too much gold at once.', '#ff8060'); return; }
    let have = 0; for (const it of p.bag) if (it && stackKey(it) === gk && !it.bound && !it.lk) have += it.qty; // (locked items are never sold)
    if (have < qty) { log('You do not have that many in your bags.', '#ff8060'); SRV.tpSend(s, 'my'); return; }
    let need = qty;
    for (let i = p.bag.length - 1; i >= 0 && need > 0; i--) { const it = p.bag[i]; if (!it || stackKey(it) !== gk || it.bound || it.lk) continue; const n = Math.min(need, it.qty); it.qty -= n; need -= n; if (it.qty <= 0) p.bag[i] = null; }
    const bx0 = SRV.tpOwn(SRV.tp.box, SRV.tpCk(s)), g0 = bx0 ? bx0.g : 0;
    const o = SRV.tpNew(s, 's', { gk, p: minEach, q: qty }); SRV.tpMatch(o);
    const sold = o.f, back = qty - sold; if (SRV.tpOwn(SRV.tp.o, o.id) === o) delete SRV.tp.o[o.id];
    if (back > 0 && !addToContainer(p.bag, tpMakeItem(gk, back))) SRV.tpBoxAdd(SRV.tpBox(SRV.tpCk(s), p.name), tpMakeItem(gk, back)); // (what was not sold comes back)
    SRV.tpDirty = true;
    if (!sold) { SRV.tpDone(s, 'Nobody buys at that price any more: look again. Your goods are back in your bags.', '#ff8060'); SRV.tpSend(s, 'gd', { k: gk }); return; }
    const box = SRV.tpOwn(SRV.tp.box, SRV.tpCk(s)), g = Math.floor((box ? box.g : 0) - g0); // (this sale's gold, after the fee)
    const quiet = SRV.tpDone; SRV.tpDone = function () {}; try { ACT.tpCollect(); } finally { SRV.tpDone = quiet; }
    SRV.tpDone(s, 'Sold ' + fmt(sold) + ' ' + name + ' for ' + goldN(g) + ' gold' + (back ? ' (only ' + fmt(sold) + ' were wanted at that price: the rest is back in your bags)' : '') + '.');
    SRV.tpSend(s, 'gd', { k: gk }); sfx('coin');
  };
}

// ===== Ascension (08zh_ascend.js): the character's paths, the bar, the bears, shared quest drops =====
SRV.CHAR_KEYS.push('asc');
SRV.CHAR_KEYS.push('g2d'); // (Grimpyre 2.0: the daily first clears, for the Keeper's window)
// party members on the same map within 30 tiles of the monster (they share the quest drops of a kill)
SRV.partyMatesNear = function (q, m) { const s = q && q._ses; if (!s) return []; const out = []; for (const o of SRV.mates(s)) if (o.p && !o.p.dead && o.inst === s.inst && Math.hypot(o.p.x - m.x, o.p.y - m.y) < 30) out.push(o.p); return out; };
// the bar may hold the abilities of the character's Ascension paths too (only the active path's can be used)
{ const in0 = SRV.input; SRV.input = function (s, a) {
  if (Array.isArray(a) && a[0] === 'bar' && Array.isArray(a[1]) && s.p.asc && Array.isArray(s.p.asc.un) && s.p.asc.un.length) {
    const p = s.p, own = new Set(classAbilities(p.cls).map(x => x.id));
    for (const k of p.asc.un) if (ASC_PATHS[k] && ASC_PATHS[k].cls === p.cls) for (const ab of ASC_PATHS[k].abilities) own.add(ab.id);
    p.bar = a[1].slice(0, BAR_SIZE).map(x => typeof x === 'string' && own.has(x) ? x : null); while (p.bar.length < BAR_SIZE) p.bar.push(null); return;
  }
  return in0.apply(this, arguments);
}; }
// a player leaving a map (or the game): their bear goes with them, and its monsters forget it
{ const li0 = SRV.leaveInst; SRV.leaveInst = function (s) { if (s && s.p && s.p.bear) { const B = s.p.bear, I = s.inst; if (I) for (const m of I.monsters) if (m.threat && m.threat.has(B)) m.threat.delete(B); B.map = null; } return li0.apply(this, arguments); }; }
// the bears the player can see: [owner, x, y, view, move, its time, health %, fallen, hunkered, coat, mine, order, cooldowns (mine), frenzy]
SRV.BEAR_ACT = { swipe: 'swipe', maul: 'maul', roar: 'roar' };
{ const sn0 = SRV.snap; SRV.snap = function (s) {
  const out = sn0(s), p = s.p, I = s.inst, V2 = SRV.VIEW * SRV.VIEW, bz = [];
  if (I) for (const q of I.players) {
    const B = q.bear; if (!B || B.map !== I.map) continue;
    if ((B.x - p.x) * (B.x - p.x) + (B.y - p.y) * (B.y - p.y) > V2 && !(I.arena)) continue;
    const mine = q === p, cds = {};
    if (mine) for (const k in B.cds) if (B.cds[k] > 0) cds[k] = R1(B.cds[k]);
    bz.push([q.name, R1(B.x), R1(B.y), B.dir | 0, B.act ? B.act.kind : 0, B.act ? R1(B.act.t) : 0, Math.max(0, Math.round(B.hp / B.maxHp * 100)), B.dead ? 1 : 0, B.hibT > 0 ? 1 : 0, B.coat === 'infernal' ? 1 : 0, mine ? 1 : 0, B.mode === 'stay' ? 1 : B.mode === 'attack' ? 2 : 0, mine ? cds : 0, B.furyT > 0 ? 1 : 0]);
  }
  out.bz = bz; return out;
}; }
// the Trial Tower's top floor, cleared by a Ranger: the Infernal coat for the bear
if (SRV.towerCleared) { const tc0 = SRV.towerCleared; SRV.towerCleared = function (s, f) {
  const p = s && s.p, had = p && bearCoatOwned(p, 'infernal'); const r = tc0.apply(this, arguments);
  if (p && !had && bearCoatOwned(p, 'infernal')) { s.out.push(['log', 'Your bear may now wear the Infernal coat: black, red-striped, with burning paws (Ascension window, Wildwarden).', '#ff7040']); s.dirty = true; }
  return r;
}; }
`;
