/* IndexedDB project storage. Projects are plain JSON-able objects;
 * images live inside them as data URLs. Nothing leaves the device. */
(function (global) {
  'use strict';
  var DB_NAME = 'pixel-studio';
  var STORE = 'projects';
  var dbPromise = null;

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      var req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
    return dbPromise;
  }
  function tx(mode, fn) {
    return open().then(function (db) {
      return new Promise(function (resolve, reject) {
        var t = db.transaction(STORE, mode);
        var store = t.objectStore(STORE);
        var out;
        try { out = fn(store); } catch (e) { reject(e); return; }
        t.oncomplete = function () { resolve(out && out._result); };
        t.onerror = function () { reject(t.error); };
        if (out && out._request) {
          out._request.onsuccess = function () { out._result = out._request.result; };
        }
      });
    });
  }
  function all() {
    return tx('readonly', function (s) { return { _request: s.getAll() }; })
      .then(function (list) {
        return (list || []).sort(function (a, b) { return b.updatedAt - a.updatedAt; });
      });
  }
  function get(id) {
    return tx('readonly', function (s) { return { _request: s.get(id) }; });
  }
  function put(project) {
    return tx('readwrite', function (s) { s.put(project); return {}; });
  }
  function remove(id) {
    return tx('readwrite', function (s) { s.delete(id); return {}; });
  }
  function clear() {
    return tx('readwrite', function (s) { s.clear(); return {}; });
  }
  global.PixelDB = { all: all, get: get, put: put, remove: remove, clear: clear };
})(window);
