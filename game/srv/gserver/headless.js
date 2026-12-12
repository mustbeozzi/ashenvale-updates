// Loads the browser game's code inside Node with a do-nothing browser underneath (no window, no canvas, no sound).
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
function noop() {
  // an object where every property is another do-nothing object and calling it returns one too
  const f = function () { return P; };
  const P = new Proxy(f, {
    get(t, k) {
      if (k === Symbol.toPrimitive) return () => 0;
      if (k === 'then') return undefined; // not a promise
      if (k === 'length') return 0;
      if (k === Symbol.iterator) return function* () { };
      if (k in t && typeof k === 'symbol') return t[k];
      return P;
    },
    set() { return true; }, apply() { return P; }, construct() { return P; }, has() { return true; },
  });
  return P;
}
function makeContext(srcDir, files) {
  const N = noop();
  const el = () => {
    const e = { style: {}, dataset: {}, classList: { add() { }, remove() { }, toggle() { }, contains() { return false; } }, children: [], width: 1, height: 1, offsetWidth: 0, offsetHeight: 0,
      getContext: () => N, toDataURL: () => 'data:,', appendChild() { }, removeChild() { }, addEventListener() { }, removeEventListener() { }, querySelector: () => null, querySelectorAll: () => [], setAttribute() { }, getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }), insertAdjacentHTML() { }, focus() { }, blur() { } };
    return e;
  };
  const store = new Map();
  const sandbox = {
    console, Math, Date, JSON, Map, Set, WeakMap, Array, Object, Number, String, Boolean, Symbol, Promise, Error, TypeError, RegExp, Uint8Array, Uint8ClampedArray, Uint16Array, Int16Array, Uint32Array, Int32Array, Float32Array, Float64Array, ArrayBuffer, DataView, parseInt, parseFloat, isFinite, isNaN, Infinity, NaN, encodeURIComponent, decodeURIComponent, escape, unescape, TextEncoder, TextDecoder, structuredClone, queueMicrotask,
    setTimeout: () => 0, clearTimeout() { }, setInterval: () => 0, clearInterval() { }, requestAnimationFrame: () => 0, cancelAnimationFrame() { },
    performance: { now: () => Number(process.hrtime.bigint()) / 1e6 },
    localStorage: { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
    sessionStorage: { getItem: () => null, setItem() { }, removeItem() { } },
    document: { createElement: el, getElementById: () => el(), querySelector: () => null, querySelectorAll: () => [], addEventListener() { }, removeEventListener() { }, body: el(), documentElement: el(), fonts: { ready: new Promise(() => { }), load: () => new Promise(() => { }) }, hidden: true },
    navigator: { userAgent: 'node', getGamepads: () => [] },
    location: { href: 'http://server/', hostname: 'server', protocol: 'http:', search: '', reload() { } },
    fetch: () => new Promise(() => { }), // art and data files are not needed on the server
    Image: function () { return { set src(v) { }, width: 0, height: 0 }; },
    AudioContext: undefined, webkitAudioContext: undefined, OffscreenCanvas: undefined, createImageBitmap: undefined, WebSocket: undefined,
    ResizeObserver: undefined, getComputedStyle: () => ({ getPropertyValue: () => '' }), matchMedia: () => ({ matches: false, addEventListener() { } }),
    innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1, crypto: require('crypto').webcrypto, btoa: s => Buffer.from(s, 'binary').toString('base64'), atob: s => Buffer.from(s, 'base64').toString('binary'),
    addEventListener() { }, removeEventListener() { }, HTMLElement: function () { }, Event: function () { }, CustomEvent: function () { },
  };
  sandbox.window = sandbox; sandbox.self = sandbox; sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  // the game's files are plain scripts sharing one global scope: run them as one script, then hand out what we need
  const code = files.map(f => fs.readFileSync(path.join(srcDir, f), 'utf8')).join('\n;\n');
  return { ctx, code };
}
module.exports = { makeContext, noop };
