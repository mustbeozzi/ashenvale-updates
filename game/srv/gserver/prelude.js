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
SETTINGS.moveMode = 'wasd'; SETTINGS.dmgNums = false; SETTINGS.bots = false;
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
SRV.tick = function (dt) { SRV.tk++; G.time += dt; for (const I of [...SRV.insts.values()]) SRV.tickInst(I, dt); SRV.enterSes(null); SRV.trades.forEach(SRV.tradeCheck); if (SRV.tk % 20 === 0) { SRV.closeEmptyRuns(); SRV.boardRoll(); if (SRV.hasFaire) SRV.faireTick(); if (SRV.hasWev) SRV.wevTick(); if (SRV.hasGoal) SRV.goalTick(); } };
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
      if (e.gold > 0) { s.p.gold += Math.floor(e.gold); log('You received ' + fmt(Math.floor(e.gold)) + ' gold' + by + '.', '#ffd060'); }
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
  SRV.joinInst(s, I, I.map.spawnPoint.x, I.map.spawnPoint.y);
  s.out.push(['banner', D.name, (D.solo ? 'Solo' : 'Group') + ' Dungeon — Level ' + I.map.lvl, D.solo ? '#ffb060' : '#ff6040']);
  s.out.push(['log', D.solo ? 'You descend into ' + D.name + '. Defeat ' + D.boss.name + ' to unseal ' + D.vault + '. The stairs by the entrance lead back up.' : 'You enter ' + D.name + '. Defeat ' + D.boss.name + ' to unseal the hoard.', '#ff9060']);
};
SRV.leaveToWorld = function (s, pos) {
  { const I0 = s.inst; if (I0 && I0.fg && !I0.fg.done) SRV.fgameFinish(I0, true); } // (a Faire game ends when you leave it, or fall)
  s.trun = null; // (a Trial Tower climb ends when you leave the tower)
  const sp = pos || s.returnPos || G.world.spawnPoint;
  SRV.joinInst(s, SRV.world, sp.x, sp.y); s.returnPos = null;
};
// runs nobody is in any more are closed after two minutes (time to come back after a disconnect)
SRV.closeEmptyRuns = function () { const now = Date.now(); for (const [id, I] of SRV.insts) { if (I === SRV.world || (SRV.faire && I === SRV.faire.inst)) continue; /* the Faire grounds are shared: they stay while the Faire is open */ if (I.players.length) I.emptyAt = 0; else if (!I.emptyAt) I.emptyAt = now; else if (now - I.emptyAt > 120000) SRV.insts.delete(id); } };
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
  if (o.tower) { SRV.towerUse(s, o); return; }
  if (o.type === 'fgate') { SRV.enterFaire(s, o); return; }
  if (o.faire === 'leave') { if (s.inst === SRV.faire.inst) { SRV.leaveToWorld(s); log('You leave the Faire.', '#ffc860'); } return; }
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
  log('An Illusion Gate opens for 30 seconds. ' + (g.pid ? 'You and your party members' : 'You') + ' can step in to teleport to Cinderhallow.', '#c0a0ff');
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
  banner('Cinderhallow', 'Through the Illusion Gate', '#c0a0ff');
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
  const I = s.inst; if (!I || I.dungeon === undefined || DUNGEONS[I.dungeon].solo) return;
  const N = SRV.newRun(I.dungeon, Math.floor(Math.random() * 1e9), I.lvl);
  for (const q of I.players.slice()) { const o = q._ses; const back = o.returnPos; SRV.joinInst(o, N, N.map.spawnPoint.x, N.map.spawnPoint.y); o.returnPos = back; o.out.push(['log', 'The dungeon stirs anew...', '#ff9060']); }
};
// every party member near a kill gets their own EXP, loot and quest credit (as in the browser's co-op)
{ const k1 = killMonster; killMonster = function (m) {
  const killer = P_, I = SRV.inst; const r = k1(m);
  if (!I || I.tower || I.fg || !killer || !killer._ses || (m.lastHit && m.lastHit.bot)) return r;
  for (const o of SRV.mates(killer._ses)) {
    const q = o.p; if (q.dead || Math.hypot(q.x - m.x, q.y - m.y) > 40) continue;
    withPlayer(q, () => {
      let xp = 1.5 * (10 + m.lvl * 5) * (1 + m.lvl / 60) * (m.boss ? 30 : m.named ? 12 : m.elite ? 3 : 1);
      if (greyLevel(m.lvl, q.level)) xp = 0; xp *= 1 + 0.1 * NET.partyNear();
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
  for (const q of I.players) if (q !== P_) withPlayer(q, () => { questEvent('dungeon', DUNGEONS[I.map.dungeon].id); q._ses.out.push(['banner', 'Victory', m.name + ' has fallen', '#ffd060']); q._ses.dirty = true; });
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
  if (!SRV.nearTowerDoor()) { log('Click the door of the Trial Tower in Cinderhallow to climb.', '#ff8060'); return; }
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
  if (f > T.best) { const g = towerGold(f); p.gold += g; T.best = f; log('First clear of floor ' + f + ': +' + fmt(g) + ' gold.', '#ffd060'); }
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
    SRV.board = { week: wk, cls: {}, last }; SRV.boardDirty = true;
    if (any) for (const c of Object.keys(top)) top[c].forEach((e, i) => {
      const txt = (i + 1) + ['st', 'nd', 'rd'][i] + ' place among ' + CLASSES[c].name + 's last week';
      console.log('[tower] week ' + B.week + ': ' + txt + ': ' + e.n + ' (floor ' + e.f + ', ' + towerTime(e.t) + ') wins ' + e.g + ' gold');
      try { if (SRV.prizeHook) SRV.prizeHook(e.a, e.k, e.g, txt); } catch (x) { console.log('[tower] prize failed: ' + (x && x.message)); }
    });
  } else { SRV.board = { week: wk, cls: B.cls || {}, last }; SRV.boardDirty = true; }
};
SRV.boardView = function (s) {
  SRV.boardRoll();
  const B = SRV.board, top = {}, me = s.p.name.toLowerCase();
  for (const c of Object.keys(CLASSES)) top[c] = (B.cls[c] || []).slice(0, 10).map(e => [e.n, e.f, e.t]);
  const mine = B.cls[s.p.cls] || [], i = mine.findIndex(e => e.k === me);
  const last = B.last ? { week: B.last.week, top: Object.fromEntries(Object.entries(B.last.top).map(([c, L]) => [c, L.map(e => [e.n, e.f, e.t, e.g])])) } : null;
  return { wk: B.week, top, me: i >= 0 ? [mine[i].f, mine[i].t, i + 1] : null, last };
};
SRV.boardLoad = function (d) { if (d && typeof d === 'object' && typeof d.week === 'string' && d.cls && typeof d.cls === 'object') SRV.board = { week: d.week, cls: d.cls, last: d.last || null }; };

// ===== the Weekend Faire: Friday 18:00 to Sunday 23:59 (Amsterdam time); everything about it is decided here =====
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
    SRV.tell('The Weekend Faire is open! Step through its gate north of the Cinderhallow square.', '#ffc860', 'The Weekend Faire');
    console.log('[faire] open (weekend of ' + N.wk + ')');
  }
  if (!N.open && SRV.faire.open) {
    SRV.faire.open = false;
    for (const s of [...SRV.sessions.values()]) if (s.inst && (s.inst === SRV.faire.inst || s.inst.fg)) { SRV.enterSes(s); try { SRV.leaveToWorld(s); } finally { SRV.enterSes(null); } }
    SRV.tell('The Weekend Faire has closed. See you next Friday at 18:00!', '#ffc860', 'The Faire has closed');
    console.log('[faire] closed');
  }
  if (!N.open && SRV.fboard.wk && !SRV.fboard.closed) SRV.faireCloseWeekend();
  if (N.open && N.lastHour && SRV.faire.warned !== N.wk) { SRV.faire.warned = N.wk; SRV.tell('The Weekend Faire closes in one hour (at midnight).', '#ffc860'); }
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
  s.out.push(['banner', 'Faire prizes', (o.why || []).join(', '), '#ffd060']);
  s.out.push(['log', 'Weekend Faire prizes: ' + (o.why || []).join(', ') + '. You win ' + (o.tok | 0) + ' tokens' + ((o.titles || []).length ? ' and the title ' + o.titles.map(t => FAIRE_TITLES[t].name).join(', ') + ' (choose it in the Wardrobe, Esc menu)' : '') + '.', '#ffd060']);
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
  s.out.push(['log', give ? '+' + give + ' Faire Tokens (' + why + ').' + (give < n ? ' You have reached today\'s limit of ' + FAIRE_CAP + ' tokens.' : '') : 'You have reached today\'s limit of ' + FAIRE_CAP + ' Faire Tokens: come back tomorrow.', '#ffd060']);
  return give;
};
SRV.nearFaire = function (role) { const p = P_; if (!SRV.faire.open || SRV.inst !== SRV.faire.inst) return null; for (const o of G.map.objects) if (o.type === 'npc' && o.role === role && dist2(o.x, o.y, p.x, p.y) < 49) return o; return null; };
SRV.enterFaire = function (s, o) {
  const p = s.p; if (!SRV.hasFaire || !SRV.faire.open || s.inst !== SRV.world || p.dead || Math.hypot(p.x - o.x, p.y - o.y) > 3.5) return;
  p.recall = null; p.attacking = false; p.target = null;
  s.returnPos = { x: o.x, y: o.y + 2 };
  const I = SRV.faire.inst; if (SRV.insts.get(I.id) !== I) SRV.insts.set(I.id, I); // (never a map the server no longer runs)
  SRV.joinInst(s, I, I.map.spawnPoint.x + (Math.random() - 0.5) * 2, I.map.spawnPoint.y + (Math.random() - 0.5) * 2);
  s.out.push(['banner', 'The Weekend Faire', 'Games, prizes and the Faire Merchant', '#ffc860']);
};
ACT.faireBuy = function (id) {
  const s = SRV.ses, p = P_; if (!s || !SRV.nearFaire('fmerchant')) return;
  const F = faireOf(p), cos = FAIRE_LANTERNS[id] || FAIRE_TRAILS[id] || (FAIRE_TITLES[id] && !FAIRE_TITLES[id].won ? FAIRE_TITLES[id] : null), good = FAIRE_GOODS.find(g => g.id === id);
  const it = cos || good; if (!it) return;
  if (cos && F.own.includes(id)) return;
  if (F.tok < it.price) { log('Not enough Faire Tokens.', '#ff8060'); return; }
  if (good) {
    const items = good.make(), bag = p.bag.map(x => x && Object.assign({}, x));
    for (const x of items) if (!addToContainer(bag, x)) { log('Your bags are full.', '#ff8060'); return; }
    for (let i = 0; i < bag.length; i++) p.bag[i] = bag[i];
  } else F.own.push(id);
  F.tok -= it.price; s.dirty = true;
  log('You bought ' + it.name + ' for ' + it.price + ' Faire Tokens.' + (cos ? ' Wear it from the Wardrobe (Esc menu).' : ''), '#ffd060'); sfx('coin');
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
  else if (lab === 'Gold') { const g = Math.round(chestGold(p.level) * 3); p.gold += g; text = 'You win ' + fmt(g) + ' gold!'; }
  else {
    const items = lab === 'Draughts' ? [{ uid: uid(), kind: 'potion', id: 'hp', qty: 3 }, { uid: uid(), kind: 'potion', id: 'mp', qty: 3 }] : lab === 'Lesser Orb' ? [{ uid: uid(), kind: 'orb', otype: pick(Object.keys(ORB_TYPES)), tier: 1, qty: 1 }] : [{ uid: uid(), kind: 'gem', gem: pick(GEM_KEYS), tier: 1, qty: 1 }];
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
  banner('Faire Treasure', F.chest.got.length + ' of ' + FAIRE_CHESTS + ' found today', '#ffd060'); sfx('chest');
  SRV.faireEarn(s, FAIRE_CHEST_TOK, 'Faire Treasure');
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
// the game ends: tokens and the scoreboard, then back to the Faire grounds (unless the player is leaving anyway)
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
SRV.wevPickZone = function () { let z; do { z = Math.floor(Math.random() * ZONES.length); } while (z === SRV.wevLastZ && ZONES.length > 1); SRV.wevLastZ = z; return z; };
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
  const pool = ZONES[Math.min(ZONES.length - 1, E.z + 1)].mons, n = 3 + 2 * E.wave, mul = 1 + 0.15 * (E.wave - 1);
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
{ const gn0 = gatherNode; gatherNode = function (o) { const E = SRV.wev, golden = E && E.kind === 'harvest' && !o.depleted && G.world.zoneAt(o.x, o.y) === E.z; const r = gn0(o); if (golden && o.depleted) { const n = o.prof === 'mining' ? ri(1, 3) : ri(2, 3), it = profItem(o.item, n); if (addToContainer(P_.bag, it)) log('Golden Harvest: ' + PROF_ITEMS[o.item].name + ' ×' + n + ' more!', '#ffe070'); o.respawnT = 20; SRV.wevAdd(P_, 100); } return r; }; }
SRV.wevEnd = function () {
  const E = SRV.wev; if (!E || E.done) return; E.done = true;
  const L = [...E.contrib.values()].sort((a, b) => b.v - a.v), best = L.length ? L[0].v : 0;
  for (const m of E.mons) if (!m.dead) { m.hp = 0; m.dead = true; m.deathT = 99; m.loot = []; }
  { const A = SRV.world.monsters; for (let i = A.length - 1; i >= 0; i--) if (A[i].wev && A[i].deathT > 6) A.splice(i, 1); } // (the ones left standing vanish; corpses with loot stay as usual)
  const bonus = E.kind === 'rift' && E.closed ? 1.5 : 1, top = [];
  L.forEach((c, i) => {
    if (c.v < best * 0.1) return;
    const place = Math.min(i, 3), gold = Math.round(wevGold(E.z, place) * bonus), items = [];
    if (i === 0) { items.push({ uid: uid(), kind: 'orb', otype: pick(Object.keys(ORB_TYPES)), tier: 2, qty: 1 }, { uid: uid(), kind: 'gem', gem: pick(GEM_KEYS), tier: 2, qty: 1 }); }
    else if (i === 1) items.push({ uid: uid(), kind: 'orb', otype: pick(Object.keys(ORB_TYPES)), tier: 2, qty: 1 });
    else if (i === 2) items.push({ uid: uid(), kind: 'orb', otype: pick(Object.keys(ORB_TYPES)), tier: 1, qty: 1 });
    else if (Math.random() < 0.25) items.push(Math.random() < 0.6 ? { uid: uid(), kind: 'orb', otype: pick(Object.keys(ORB_TYPES)), tier: 1, qty: 1 } : { uid: uid(), kind: 'gem', gem: pick(GEM_KEYS), tier: 1, qty: 1 });
    if (i < 3) top.push(c.n);
    const s = [...SRV.sessions.values()].find(o => !o.sessionGone && o.p.name.toLowerCase() === c.n.toLowerCase());
    if (s) {
      const was = SRV.ses; SRV.enterSes(s);
      try {
        s.p.gold += gold; const got = [];
        for (const it of items) { if (addToContainer(s.p.bag, it) || addToContainer(s.save.stash, it)) got.push(itemName(it)); }
        log((i < 3 ? (i + 1) + ['st', 'nd', 'rd'][i] + ' place in the ' : 'Your share of the ') + WEV_KINDS[E.kind].name + ': ' + fmt(gold) + ' gold' + (got.length ? ', ' + got.join(', ') : '') + '.', '#ffd060');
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
  if (Q.wk) SRV.tell('A new community goal: ' + ng.name + '. Hand in items at Quartermaster Brann on the Cinderhallow square.' + (carry ? ' Last week\'s goal was finished: +' + carry.pct + '% EXP, drops and gold and +' + carry.gather + '% gathering all week!' : ''), '#e8c470', 'Community Goal');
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
  if (o.title) { if (FAIRE_TITLES.patron && !F.own.includes('patron')) F.own.push('patron'); o.title = false; got.push('the title Patron of Cinderhallow (choose it in the Wardrobe, Esc menu)'); }
  while ((o.gifts | 0) > 0) {
    const items = Math.random() < 0.5 ? [{ uid: uid(), kind: 'orb', otype: pick(Object.keys(ORB_TYPES)), tier: 2, qty: 1 }] : [];
    if (items.length) {
      const bag = p.bag.map(x => x && Object.assign({}, x)), st = s.save && s.save.stash ? s.save.stash.map(x => x && Object.assign({}, x)) : null;
      let ok = true; for (const x of items) if (!addToContainer(bag, x) && !(st && addToContainer(st, x))) ok = false;
      if (!ok) { s.out.push(['log', 'Your bags and stash are full: free a slot for your community goal gift.', '#ff8060']); break; }
      for (let i = 0; i < bag.length; i++) p.bag[i] = bag[i]; if (st) for (let i = 0; i < st.length; i++) s.save.stash[i] = st[i];
    }
    const gold = Math.round(chestGold(p.level) * 8); p.gold += gold; o.gifts--;
    got.push(fmt(gold) + ' gold' + (items.length ? ' and a ' + itemName(items[0]) : ''));
  }
  if (got.length) { s.out.push(['banner', 'Community Goal', 'Thank you for your help!', '#e8c470']); s.out.push(['log', 'Community goal (' + (o.why || []).join(', ') + '): you receive ' + got.join(', ') + '.', '#e8c470']); }
  if (!(o.gifts > 0) && !o.title) delete SRV.goal.owed[p.name.toLowerCase()];
  SRV.goalDirty = true; s.dirty = true;
};
// near the Quartermaster or the board in the open world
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
    if (!given) { log(Object.keys(g.need).every(k => (Q.got[k] || 0) >= g.need[k]) ? 'The goal is already finished. Thank you!' : 'You have nothing the Quartermaster still needs for that.', '#ff8060'); s.out.push(['gb', SRV.goalView(s)]); return; }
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
// liveOf / liveApply: health, mana, buffs, cooldowns, where (the open world or the Faire grounds), the party. Kept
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
  return { v: 1, where: I === SRV.world ? 'w' : faire ? 'faire' : 'run', x: p.x, y: p.y, hp: p.hp, mp: p.mp, absorb: p.absorb || 0, dead: !!p.dead, buffs, cds,
    gcd: p.gcd || 0, potCd: p.potCd || 0, combatT: p.combatT || 0, back: s.returnPos ? { x: s.returnPos.x, y: s.returnPos.y } : null, party: s.party || null, ft: s.ftName || null,
    move: Object.keys(s.move || {}).filter(k => s.move[k]), q: s.lastSeq | 0, tgt: p.target && p.target.nid && !p.target.dead ? p.target.nid : 0, atk: !!p.attacking, at: Date.now() };
};
SRV.liveApply = function (s, L) {
  if (!L || L.v !== 1) return;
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
SRV.buffs = function (p) { return p.buffs.map(b => [b.id, b.name || '', R1(b.t), R1(b.dur || b.t), b.mods || {}, b.icon && b.icon.id && ABIL_BY_ID[b.icon.id] === b.icon ? b.icon.id : null]); };
SRV.outfit = function (p) { try { return JSON.stringify(playerOutfit(p)); } catch (e) { return ''; } };
SRV.VIEW = 34; // tiles: what a player is sent (the screen shows about 20 tiles each way at the widest zoom)
SRV.snap = function (s) {
  const p = s.p, I = s.inst, V2 = SRV.VIEW * SRV.VIEW, near = (x, y) => (x - p.x) * (x - p.x) + (y - p.y) * (y - p.y) < V2;
  const cds = {}; for (const k in p.cds) if (p.cds[k] > 0) cds[k] = R1(p.cds[k]);
  const me = { x: p.x, y: p.y, hp: R1(p.hp), mp: R1(p.mp), mhp: R0(p.st.maxHp), mmp: R0(p.st.maxMp), dead: !!p.dead, lv: p.level, xp: p.xp, eb: p.expBank, gold: p.gold,
    gcd: R1(p.gcd), pc: R1(p.potCd || 0), cd: cds, cast: p.casting ? [p.casting.ab.id, R1(p.casting.t), R1(p.casting.dur)] : null, bf: SRV.buffs(p), tg: SRV.ref(p.target), at: !!p.attacking,
    abs: R0(p.absorb || 0), rc: p.recall ? [R1(p.recall.t), p.recall.dur] : null, god: p.god ? 1 : 0, ohk: p.ohk ? 1 : 0, pk: p.picking ? [p.picking.label || '', R1(p.picking.t), R1(p.picking.dur), p.picking.kind || '', p.picking.tool || '', R1(p.picking.o.x), R1(p.picking.o.y), p.picking.o.name || ''] : null, cq: p.craftQ || null, ct: R1(Math.min(99, p.combatT)), act: p.act ? [p.act.kind, R1(p.act.t), R1(p.act.dur)] : null, f: p.facing, d: p.dir | 0, mv: !!p.moving, st: p.stealthT > 0 ? 1 : 0, q: s.lastSeq | 0 };
  const pl = [];
  for (const q of I.players) {
    if (q === p || !near(q.x, q.y)) continue;
    const ok = SRV.outfit(q), e = [q.name, R1(q.x), R1(q.y), q.dir | 0, q.facing, q.moving ? 1 : 0, q.act ? q.act.kind : 0, Math.round(q.hp / q.st.maxHp * 100), q.dead ? 1 : 0, q.cls, q.gender, q.level, q.stealthT > 0 ? 1 : 0, SRV.towerTag(q), SRV.cosTag(q)];
    if (s.outfits.get(q.name) !== ok) { s.outfits.set(q.name, ok); e.push(ok); }
    pl.push(e);
  }
  const mo = [];
  for (const m of I.monsters) {
    if (!near(m.x, m.y) || (m.dead && m.deathT > 6 && !SRV.anyLoot(m))) continue; // (a corpse with loot on it stays in view until it is looted or gone)
    const lf = m.dead ? SRV.lootFlags(m, p) : 0;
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
  if (SRV.hasWev) out.we = SRV.wevView(s);
  if (SRV.hasGoal) out.cg = [GOAL_NOW.pct, GOAL_NOW.gather, Math.max(0, GOAL_NOW.at - Date.now()), Math.round(GOAL_NOW.frac * 1000), GOAL_NOW.id];
  if (SRV.hasFaire) { out.fo = SRV.faire.open ? 1 : 0; out.ft = SRV.today; out.fm = I === SRV.faire.inst ? 1 : 0; out.fg = I.fg ? [I.fg.game, I.fg.seed, R1(Math.max(0, I.fg.end - G.time)), I.fg.score, I.fg.wave] : null; }
  if (I.dungeon !== undefined) { const ex = I.map.bossDead ? I.map.objects.filter(o => o.type === 'exit' && !o.stairs).pop() : null; out.dg = [I.map.bossDead ? 1 : 0, ex ? [ex.x, ex.y] : null]; }
  return out;
};
// everything of the character the browser shows in its windows (as JSON text; sent only when it changed)
SRV.CHAR_KEYS = ['bag', 'equip', 'gold', 'quests', 'ws', 'skills', 'alloc', 'bought', 'expBank', 'level', 'xp', 'prof', 'bar', 'tower', 'cos'];
SRV.charData = function (s) { const p = s.p, o = {}; for (const k of SRV.CHAR_KEYS) o[k] = p[k]; o.stash = s.save.stash; return JSON.stringify(o); };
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
      if (p.dead && name !== 'acceptQuest') break;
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
`;
