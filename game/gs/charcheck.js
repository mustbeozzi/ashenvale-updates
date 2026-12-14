// ===== Character check: finds things in saved characters that the game can never make =====
// Used once around the switch to server play (and whenever the Owner wants). It only READS saves: scan() returns
// findings, apply() makes one decided change to an account's save object. The limits come from the game's own code
// (loaded with core.js), so they are always the same numbers the game uses when it makes items.
'use strict';
const crypto = require('crypto');

function makeChecker(core) {
  const L = core.run(`({ BASES, RARITY, GRADES, AFFIXES, affixBase, QUALITY_CAP, GEMS, GEM_TIERS, ORB_TYPES, ORB_TIERS, MATS, KEYS,
    PROF_ITEMS, MAX_LEVEL, migrateItem3, vaultGold, SLOT_NAMES, towerItemOk: typeof towerItemOk === 'function' ? towerItemOk : null,
    GEAR: typeof GEAR === 'object' ? GEAR : {}, makeGear: typeof makeGear === 'function' ? makeGear : null, gearMinQ: typeof gearMinQ === 'function' ? gearMinQ : () => 0, enchValid: typeof enchValid === 'function' ? enchValid : () => true,
    bagSize: typeof bagSize === 'function' ? bagSize : null, BAG_SIZE: typeof BAG_SIZE === 'number' ? BAG_SIZE : 40 })`);
  const R0 = (v) => Math.round(v);
  const isInt = (v, a, b) => Number.isInteger(v) && v >= a && v <= b;
  const fmt = n => Number(n).toLocaleString('en-US');
  const STACK10 = { gem: 1, orb: 1, key: 1 };
  // the most gold a character of this level should realistically have (a judgment call, so only "suspicious")
  const goldLimit = lvl => Math.max(250000, Math.round(1500 * L.vaultGold(Math.max(1, Math.min(L.MAX_LEVEL, lvl | 0 || 1)), 'group')));
  const QN = r => (L.RARITY[r] || { name: '?' }).name;

  function itemLabel(it) {
    if (!it || typeof it !== 'object') return 'Unknown item';
    if (it.kind === 'gear' && it.gid !== undefined) return `"${String(it.name || it.gid).slice(0, 60)}" (item level ${it.ilvl})`;
    if (it.kind === 'gear') return `"${it.plus ? '+' + it.plus + ' ' : ''}${String(it.name || it.base || 'gear').slice(0, 60)}" (${QN(it.rarity)}, item level ${it.ilvl})`;
    if (it.kind === 'gem') return `${L.GEM_TIERS[it.tier] || 'tier ' + it.tier} ${(L.GEMS[it.gem] || { name: it.gem }).name} x${it.qty}`;
    if (it.kind === 'orb') return `${(L.ORB_TIERS[it.tier] || { name: 'tier ' + it.tier }).name} ${L.ORB_TYPES[it.otype] || it.otype} Orb x${it.qty}`;
    if (it.kind === 'potion') return `${it.id === 'mp' ? 'Mana' : 'Healing'} Draught x${it.qty}`;
    if (it.kind === 'mat') return `${(L.MATS[it.id] || { name: it.id }).name} x${it.qty}`;
    if (it.kind === 'key') return `${(L.KEYS[it.id] || { name: it.id }).name} x${it.qty}`;
    if (it.kind === 'prof') return `${(L.PROF_ITEMS[it.id] || { name: it.id }).name} x${it.qty}`;
    return `Unknown item (${String(it.kind).slice(0, 20)})`;
  }

  // problems of one item: [{ sev: 'impossible'|'suspicious', why, fix?: { qty } }]
  function itemProblems(raw, slotKey) {
    const out = [], bad = why => out.push({ sev: 'impossible', why }), odd = why => out.push({ sev: 'suspicious', why });
    if (!raw || typeof raw !== 'object') { bad('it is not an item'); return out; }
    let it; try { it = JSON.parse(JSON.stringify(raw)); } catch (e) { bad('it is not an item'); return out; }
    // quantities
    if (it.kind !== 'gear') {
      if (!isInt(it.qty, 1, 9999)) bad(`a stack of ${it.qty} — stacks hold 1 to 9,999`);
      // (a stack over its normal size is split up by the game itself when the character logs in)
    }
    switch (it.kind) {
      case 'gem': if (!L.GEMS[it.gem]) bad('there is no such gem'); if (!isInt(it.tier, 0, 5)) bad(`gem tier ${it.tier} — the highest is ${L.GEM_TIERS[5]}`); return out;
      case 'orb': if (!L.ORB_TYPES[it.otype]) bad('there is no such orb'); if (!isInt(it.tier, 0, L.ORB_TIERS.length - 1)) bad(`orb tier ${it.tier} — the highest is ${L.ORB_TIERS[L.ORB_TIERS.length - 1].name}`); return out;
      case 'potion': if (it.id !== 'hp' && it.id !== 'mp') bad('there is no such potion'); return out;
      case 'mat': if (!L.MATS[it.id]) bad('there is no such material'); return out;
      case 'key': if (!L.KEYS[it.id]) bad('there is no such key'); return out;
      case 'prof': if (!L.PROF_ITEMS[it.id]) bad('there is no such crafting item'); return out;
      case 'gear': break;
      default: bad('there is no such kind of item'); return out;
    }
    // fixed gear (an id): every copy has exactly the numbers of its item
    if (it.gid !== undefined) {
      const d = L.GEAR[it.gid]; if (!d || !L.makeGear) { bad('there is no such item'); return out; }
      if (!isInt(it.rarity, 0, 4) || (d.rar === 4) !== (it.rarity === 4) || (d.novice && it.rarity !== 0) || it.rarity < L.gearMinQ(d)) { bad(`a ${QN(it.rarity)} version of an item that has no such quality`); return out; }
      const e = L.makeGear(it.gid, null, it.rarity);
      if (!Array.isArray(it.sockets) || it.sockets.length !== e.sockets.length) bad(`${Array.isArray(it.sockets) ? it.sockets.length : 0} sockets — this item has ${e.sockets.length}`);
      for (const g of it.sockets || []) if (g && (!L.GEMS[g.gem] || !isInt(g.tier, 0, 5))) bad('a gem in a socket that does not exist');
      if (it.plus) bad(`+${it.plus} on an item that cannot be upgraded`);
      if (it.ench !== undefined && !L.enchValid(it)) bad('an enchant that does not exist or does not fit that item');
      const same = (a, b) => JSON.stringify(a === undefined ? null : a) === JSON.stringify(b === undefined ? null : b);
      if (slotKey && !(e.slot === 'ring' ? ['ring1', 'ring2'] : [e.slot]).includes(slotKey) && !(slotKey === 'offhand' && e.base === 'dagger')) bad(`worn in the ${L.SLOT_NAMES[slotKey] || slotKey} slot`);
      if (it.base !== e.base || it.slot !== e.slot || it.ilvl !== e.ilvl || !same(it.dmg, e.dmg) || !same(it.armor, e.armor) || !same(it.stats, e.stats)) bad('its numbers are not the ones this item has');
      if (it.trial !== undefined && (!L.towerItemOk || !L.towerItemOk(it))) bad('a Trial Tower reward that is not the real reward');
      return out;
    }
    // gear: first the same update the game does when it loads an older item
    const oldItem = (it.v || 0) < 4;
    const B = L.BASES[it.base];
    if (!B) { bad('there is no such kind of gear'); return out; }
    if (!isInt(it.rarity, 0, 4)) { bad('there is no such quality'); return out; }
    if (!isInt(it.ilvl, 1, L.MAX_LEVEL)) { bad(`item level ${it.ilvl} — gear goes from 1 to ${L.MAX_LEVEL}`); return out; }
    if (it.grade !== undefined && !isInt(it.grade, 0, L.GRADES.length - 1)) { bad('there is no such grade'); return out; }
    if (!Array.isArray(it.sockets)) it.sockets = [];
    if (!it.stats || typeof it.stats !== 'object') it.stats = {};
    // (a + level above the quality's limit is lowered by the game itself when the character logs in)
    if (!Number.isInteger(it.plus || 0) || (it.plus || 0) < 0) bad('a broken + level');
    try { L.migrateItem3(it); } catch (e) { bad('it could not be read'); return out; }
    // a Trial Tower reward: always made with the very same numbers, so it must match them exactly
    if (it.trial !== undefined) {
      if (!L.towerItemOk || !L.towerItemOk(it)) bad('a Trial Tower reward that is not the real reward');
      if (slotKey && !(B.slot === 'ring' ? ['ring1', 'ring2'] : [B.slot]).includes(slotKey)) bad(`worn in the ${L.SLOT_NAMES[slotKey] || slotKey} slot`);
      for (const g of it.sockets) if (g && (!L.GEMS[g.gem] || !isInt(g.tier, 0, 5))) bad('a gem in a socket that does not exist');
      return out;
    }
    // an old item the game re-rolled on loading: a value above the limit may come from an older version of the game
    const over = oldItem ? odd : bad;
    const R = L.RARITY[it.rarity], gm = L.GRADES[it.grade || 0].mul;
    if (slotKey && !(B.slot === 'ring' ? ['ring1', 'ring2'] : [B.slot]).includes(slotKey)) bad(`worn in the ${L.SLOT_NAMES[slotKey] || slotKey} slot`);
    if (it.slot !== B.slot) bad(`a ${it.base} that claims to be ${it.slot} gear`);
    // (sockets above the quality's limit come from older versions of the game; the game removes them itself when the
    // character logs in, and gives the gems in them back)
    for (const g of it.sockets) if (g && (!L.GEMS[g.gem] || !isInt(g.tier, 0, 5))) bad('a gem in a socket that does not exist');
    if (B.slot === 'weapon' && it.dmg !== undefined) {
      const maxAvg = (4 + it.ilvl * 1.8) * B.dmg * (B.spd / 1.5) * R.mul * 1.08;
      const hi = Math.max(2, R0(Math.max(2, R0(maxAvg * 1.2)) * gm)) + 1, lo = Math.max(1, R0(Math.max(1, R0(maxAvg * 0.8)) * gm)) + 1;
      if (!Array.isArray(it.dmg) || it.dmg.length !== 2 || !it.dmg.every(v => Number.isFinite(v) && v >= 1)) bad('broken weapon damage');
      else if (it.dmg[1] > hi || it.dmg[0] > lo) over(`${it.dmg[0]}–${it.dmg[1]} damage — the most this weapon can roll is ${lo - 1}–${hi - 1}`);
    }
    if (it.spd !== undefined && !(Number.isFinite(it.spd) && it.spd > 0.5)) bad('an impossible attack speed');
    if (it.armor !== undefined && it.armor !== 0) {
      if (!B.armor) bad(`${it.armor} armor on gear that has no armor`);
      else if (!Number.isFinite(it.armor) || it.armor < 0) bad('broken armor value');
      else { const max = Math.max(1, R0(Math.max(1, R0(B.armor * (2 + it.ilvl * 1.1) * R.mul * 1.1 * 0.3)) * gm)); if (it.armor > max + 1) over(`${fmt(it.armor)} armor — the most this item can roll is ${fmt(max)}`); }
    }
    const keys = Object.keys(it.stats);
    if (keys.length > R.affixes[1]) bad(`${keys.length} stat lines — ${QN(it.rarity)} gear has at most ${R.affixes[1]}`);
    const tmax = Math.max(1, Math.min(25, Math.ceil(it.ilvl / 4) + 1 + (it.rarity >= 3 ? 1 : 0) + (it.rarity === 4 ? 1 : 0)));
    for (const k of keys) {
      const A = L.AFFIXES[k], v = it.stats[k];
      if (!A || !A.names) { bad(`a "${String(k).slice(0, 20)}" stat line, which does not exist`); continue; }
      if (A.shieldOnly && it.base !== 'shield') bad(`${A.name} on gear that is not a shield`);
      if (!Number.isFinite(v) || v < 1) { bad(`a broken ${A.name} value`); continue; }
      const max = Math.max(1, R0(L.affixBase(k, tmax) * R.mul * gm * 1.1));
      if (v > max + 1) over(`+${fmt(v)} ${A.name} — the most it can roll on this item is +${fmt(max)}`);
    }
    return out;
  }

  const sigOf = it => { try { return crypto.createHash('sha1').update(JSON.stringify(it)).digest('hex'); } catch (e) { return '-'; } };
  const fid = (...parts) => crypto.createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 16);

  // every finding in one account's save. key = account, name = shown account name
  function scanAccount(key, name, save) {
    const found = [];
    if (!save || !Array.isArray(save.chars)) return found;
    // item ids that appear more than once on the account cannot point at one item: those are found by their place
    const seen = new Map(), countUid = it => { if (it && typeof it === 'object' && it.uid) seen.set(String(it.uid), (seen.get(String(it.uid)) || 0) + 1); };
    for (const c of save.chars) if (c && typeof c === 'object') { (Array.isArray(c.bag) ? c.bag : []).forEach(countUid); (Array.isArray(c.bags) ? c.bags : []).forEach(countUid); if (c.equip && typeof c.equip === 'object') Object.values(c.equip).forEach(countUid); }
    (Array.isArray(save.stash) ? save.stash : []).forEach(countUid);
    const addItem = (where, charName, it, slotKey, place) => {
      const p = itemProblems(it, slotKey); if (!p.length) return;
      const sev = p.some(x => x.sev === 'impossible') ? 'impossible' : 'suspicious';
      const onlyQty = p.length === 1 && p[0].fix && p[0].fix.qty;
      const u = it && typeof it === 'object' && it.uid && seen.get(String(it.uid)) === 1 ? String(it.uid) : null;
      found.push({ id: u ? fid(key, 'uid', u) : fid(key, charName || '', place, 'item'), key, account: name, char: charName, where, sev, what: itemLabel(it), why: p.map(x => x.why),
        fix: Object.assign(onlyQty ? { t: 'qty', uid: u, place, max: p[0].fix.qty } : { t: 'remove', uid: u, place }, u ? {} : { sig: sigOf(it) }), fixText: onlyQty ? `Make it a stack of ${p[0].fix.qty}` : 'Remove the item' });
    };
    for (const c of save.chars) {
      if (!c || typeof c !== 'object') continue;
      const cn = String(c.name || '?');
      if (!isInt(c.level, 1, L.MAX_LEVEL)) found.push({ id: fid(key, cn, 'level'), key, account: name, char: cn, where: 'Character', sev: 'impossible', what: `Level ${c.level}`, why: [`the highest level is ${L.MAX_LEVEL}`], fix: { t: 'level', max: L.MAX_LEVEL }, fixText: `Set the level to ${L.MAX_LEVEL}` });
      if (!Number.isFinite(c.gold) || c.gold < 0) found.push({ id: fid(key, cn, 'goldbad'), key, account: name, char: cn, where: 'Character', sev: 'impossible', what: `${c.gold} gold`, why: ['gold cannot be below zero or not a number'], fix: { t: 'gold', max: 0 }, fixText: 'Set the gold to 0' });
      else { const lim = goldLimit(c.level); if (c.gold > lim) found.push({ id: fid(key, cn, 'gold'), key, account: name, char: cn, where: 'Character', sev: 'suspicious', what: `${fmt(Math.floor(c.gold))} gold at level ${c.level}`, why: [`far more than a level ${c.level} character can realistically have (the check allows up to ${fmt(lim)})`], fix: { t: 'gold', max: lim }, fixText: `Set the gold to ${fmt(lim)}` }); }
      (Array.isArray(c.bag) ? c.bag : []).forEach((it, i) => { if (it) addItem('Bag', cn, it, null, 'bag:' + i); });
      (Array.isArray(c.bags) ? c.bags : []).forEach((it, i) => { if (it) addItem('Bag slot', cn, it, null, 'bags:' + i); });
      { // the inventory may only be as big as its own slots and the bags worn give (40 own slots for a character not logged in
        // since they became 20; plus the extra slots kept for items that fitted nowhere then)
        const B = Array.isArray(c.bags) ? c.bags : [], extra = B.reduce((n, b) => n + (L.bagSize ? L.bagSize(b) : 0), 0), want = ((c.bagV | 0) >= 2 ? (L.BAG_SIZE || 20) : 40) + extra + Math.max(0, c.bagX | 0), have = Array.isArray(c.bag) ? c.bag.length : 0;
        if (L.bagSize && (have > want || B.length > 4)) found.push({ id: fid(key, cn, 'bagsize'), key, account: name, char: cn, where: 'Character', sev: 'impossible', what: `${have} inventory slots`, why: [`its own slots and the worn bags give ${want}`], fix: { t: 'bagtrim', max: want }, fixText: 'Remove the extra empty slots' });
      }
      if (c.equip && typeof c.equip === 'object') for (const s of Object.keys(c.equip)) if (c.equip[s]) addItem('Worn', cn, c.equip[s], s, 'equip:' + s);
    }
    (Array.isArray(save.stash) ? save.stash : []).forEach((it, i) => { if (it) addItem('Bank (shared)', null, it, null, 'stash:' + i); });
    return found;
  }

  // makes one decided change in an account's save object; returns a short text of what happened (or null: nothing to do)
  function apply(save, f) {
    if (!save || !Array.isArray(save.chars) || !f || !f.fix) return null;
    const charOf = () => f.char == null ? null : save.chars.find(c => c && String(c.name || '').toLowerCase() === String(f.char).toLowerCase());
    const fx = f.fix;
    if (fx.t === 'level') { const c = charOf(); if (!c || !(c.level > fx.max)) return null; c.level = fx.max; c.xp = 0; return `level set to ${fx.max}`; }
    if (fx.t === 'bagtrim') { // items in the extra slots move to free slots first; only empty slots are removed (never an item)
      const c = charOf(); if (!c || !Array.isArray(c.bag)) return null; let n = 0, mv = 0;
      for (let i = fx.max; i < c.bag.length; i++) if (c.bag[i]) { const j = c.bag.findIndex((x, k) => !x && k < fx.max); if (j < 0) break; c.bag[j] = c.bag[i]; c.bag[i] = null; mv++; }
      while (c.bag.length > fx.max && !c.bag[c.bag.length - 1]) { c.bag.pop(); n++; }
      return n || mv ? `${n} empty slots removed${mv ? `, ${mv} item${mv > 1 ? 's' : ''} moved into free slots` : ''}` : null; }
    if (fx.t === 'gold') { const c = charOf(); if (!c) return null; if (Number.isFinite(c.gold) && c.gold >= 0 && c.gold <= fx.max) return null; c.gold = fx.max; return `gold set to ${fmt(fx.max)}`; }
    // items: found by their id anywhere on the account (it may have moved since the check); without an id, at its place
    const places = [];
    for (const c of save.chars) {
      if (!c) continue;
      if (Array.isArray(c.bag)) c.bag.forEach((it, i) => places.push([c.bag, i, it]));
      if (Array.isArray(c.bags)) c.bags.forEach((it, i) => places.push([c.bags, i, it]));
      if (c.equip && typeof c.equip === 'object') for (const s of Object.keys(c.equip)) places.push([c.equip, s, c.equip[s]]);
    }
    if (Array.isArray(save.stash)) save.stash.forEach((it, i) => places.push([save.stash, i, it]));
    let hit = null;
    if (fx.uid) hit = places.find(p => p[2] && typeof p[2] === 'object' && String(p[2].uid) === fx.uid);
    else {
      const [area, at] = String(fx.place || '').split(':'), c = charOf();
      const box = area === 'stash' ? save.stash : c && (area === 'bag' ? c.bag : area === 'bags' ? c.bags : area === 'equip' ? c.equip : null);
      if (box) hit = [box, Array.isArray(box) ? +at : at, box[Array.isArray(box) ? +at : at]];
    }
    if (!hit || !hit[2]) return null;
    if (!fx.uid && fx.sig && sigOf(hit[2]) !== fx.sig) return null; // something else is in that place now: leave it
    const [box, at, it] = hit;
    if (fx.t === 'qty') { if (!(it.qty > fx.max)) return null; it.qty = fx.max; return `stack set to ${fx.max}`; }
    box[at] = null;
    return 'item removed';
  }

  return { scanAccount, apply, itemProblems, goldLimit };
}
module.exports = { makeChecker };
