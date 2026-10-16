/* Bucle del Web Worker: recibe órdenes, delega en CipherEngine y devuelve bloques con control de flujo. */
(function () {
  'use strict';
  var MAX_INFLIGHT = 8;
  var inflight = 0;
  var waiters = [];

  self.onmessage = async function (e) {
    var m = e.data;
    if (m.cmd === 'ack') {
      inflight--;
      while (waiters.length && inflight < MAX_INFLIGHT) waiters.shift()();
      return;
    }
    var post = function (o, t) { self.postMessage(o, t || []); };
    try {
      if (m.cmd === 'selftest') {
        post({ type: 'done', result: await self.CipherEngine.selfTest(m.opts.kat) });
        return;
      }
      var hooks = {
        onStage: function (s) { post({ type: 'stage', stage: s }); },
        onProgress: function (d, t) { post({ type: 'progress', done: d, total: t }); },
        onMeta: function (meta) { post({ type: 'meta', meta: meta }); },
        onChunk: async function (c, extra) {
          var buf = (c.byteOffset === 0 && c.byteLength === c.buffer.byteLength) ? c.buffer : c.slice().buffer;
          inflight++;
          post({ type: 'chunk', data: buf, extra: extra || null }, [buf]);
          if (inflight >= MAX_INFLIGHT) await new Promise(function (r) { waiters.push(r); });
        },
      };
      var fn = m.cmd === 'encrypt' ? self.CipherEngine.encrypt : self.CipherEngine.decrypt;
      var r = await fn(Object.assign({}, m.opts, hooks));
      post({ type: 'done', result: { meta: r.meta, outSize: r.outSize } });
    } catch (err) {
      post({ type: 'error', code: (err && err.code) || 'ERR', message: (err && err.message) || String(err) });
    }
  };
})();
