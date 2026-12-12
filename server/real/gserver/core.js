// ===== Grimpyre game core on the server =====
// Runs the very same game code as the browser (src/*.js), with a do-nothing browser underneath: no window, no canvas,
// no sound. The code is loaded inside one function scope (fast, unlike a vm sandbox), the browser objects are passed in.
// Pictures are replaced by size-only stand-ins taken from the same art sheet list the browser uses (spr/world.json), so
// everything that depends on an object's size (what blocks, what is cleared around landmarks) comes out the same.
'use strict';
const fs = require('fs'), path = require('path');
const { noop } = require('./headless');

function browserEnv() {
  const N = noop();
  const el = () => ({ style: {}, dataset: {}, classList: { add() { }, remove() { }, toggle() { }, contains() { return false; } }, children: [], width: 1, height: 1, offsetWidth: 0, offsetHeight: 0,
    getContext: () => N, toDataURL: () => 'data:,', appendChild() { }, removeChild() { }, addEventListener() { }, removeEventListener() { }, querySelector: () => null, querySelectorAll: () => [], setAttribute() { }, getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }), insertAdjacentHTML() { }, focus() { }, blur() { }, remove() { } });
  const store = new Map();
  const env = {
    setTimeout: () => 0, clearTimeout() { }, setInterval: () => 0, clearInterval() { }, requestAnimationFrame: () => 0, cancelAnimationFrame() { },
    localStorage: { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
    sessionStorage: { getItem: () => null, setItem() { }, removeItem() { } },
    document: { createElement: el, getElementById: () => el(), querySelector: () => null, querySelectorAll: () => [], addEventListener() { }, removeEventListener() { }, body: el(), documentElement: el(), fonts: { ready: new Promise(() => { }), load: () => new Promise(() => { }) }, hidden: true },
    navigator: { userAgent: 'node', getGamepads: () => [] },
    location: { href: 'http://server/', hostname: 'server', protocol: 'http:', search: '', reload() { } },
    fetch: () => new Promise(() => { }), // art and data files are not needed on the server
    Image: function () { return { set src(v) { }, width: 0, height: 0 }; },
    AudioContext: undefined, webkitAudioContext: undefined, OffscreenCanvas: undefined, createImageBitmap: undefined, WebSocket: undefined, ResizeObserver: undefined,
    getComputedStyle: () => ({ getPropertyValue: () => '' }), matchMedia: () => ({ matches: false, addEventListener() { } }),
    innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1, addEventListener() { }, removeEventListener() { }, HTMLElement: function () { }, Event: function () { }, CustomEvent: function () { },
    btoa: s => Buffer.from(s, 'binary').toString('base64'), atob: s => Buffer.from(s, 'base64').toString('binary'),
  };
  env.window = env; env.self = env;
  return env;
}

// What the server puts in place of the drawing code (runs at the end, inside the game's scope)
const SERVER_ART = `
  WA.ready = true; WA.props = __WORLD.props;
  const __SZ = (w, h, ax, ay, fp) => ({ c: { width: w, height: h }, ax, ay, fp, srv: true });
  propSprite = function (type, variant) {
    const list = WA.props[type]; if (!list || !list.length) return null;
    const key = 'fp_' + type + '_' + (variant % list.length);
    if (ART.decor[key]) return ART.decor[key];
    const [x, y, w, h, ox, oy] = list[Math.abs(variant | 0) % list.length];
    return (ART.decor[key] = __SZ(w, h, ox, oy, PROP_FOOT[type]));
  };
  const __STUB = __SZ(1, 1, 0, 0);
  buildDecor = function (type, variant) { return propSprite(type, variant | 0) || __STUB; };
  buildHouse = buildKeep = buildChest = buildChestP = buildWaystone = buildPortalFrame = buildWallBlock = buildBigGate = buildGate = trimSprite = treeCanopy = lightSprite = dropSprite = function () { return __STUB; };
`;

function loadCore(opts) {
  const world = JSON.parse(fs.readFileSync(opts.worldJson, 'utf8'));
  let code;
  if (opts.srcHtml) {
    // the released game page: the game is the script that holds the world builder (the page's other scripts are the
    // server link and small helpers, not needed here)
    const html = fs.readFileSync(opts.srcHtml, 'utf8'), scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
    code = scripts.find(t => t.includes('function genOverworld(')); if (!code) throw new Error('the game page has no game script');
  } else {
    const srcDir = opts.srcDir, files = fs.readdirSync(srcDir).filter(f => /^\d.*\.js$/.test(f)).sort();
    code = files.map(f => fs.readFileSync(path.join(srcDir, f), 'utf8')).join('\n;\n');
  }
  const env = browserEnv();
  const names = Object.keys(env);
  // run(src) evaluates server code inside the game's scope (to read and replace its functions and state)
  const body = code + '\n;\n' + SERVER_ART + (opts.extra || '') + '\nreturn { run: function (__s) { return eval(__s); } };';
  const factory = new Function(...names, '__WORLD', body);
  const core = factory(...names.map(n => env[n]), world);
  core.env = env;
  return core;
}
module.exports = { loadCore, browserEnv };
