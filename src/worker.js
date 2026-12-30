/* Atiende las órdenes de la página en un Web Worker, para que la pantalla no se congele.
 *
 * Donde no hay Workers, la página usa esta misma función sin hilo aparte (CipherHost).
 * Mensajes: { n, cmd, args } de ida; { n, type: 'done' | 'error' | 'chunk' | 'progress', … } de vuelta. */
(function (root) {
  'use strict';

  const IN_FLIGHT = 8; // trozos enviados sin confirmar: si el disco va lento, el cifrado espera

  function host(post) {
    const C = root.Cipher;
    const sessions = new Map();
    const pending = new Map(); // n -> { flying, wake }
    const aborted = new Set();
    let made = null;
    let nextSession = 1;

    async function send(n, bytes) {
      const own = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength;
      const data = own ? bytes : bytes.slice();
      const p = pending.get(n);
      p.flying++;
      post({ n, type: 'chunk', data }, [data.buffer]);
      while (p.flying >= IN_FLIGHT) await new Promise((r) => { p.wake = r; });
    }
    const hooks = (n) => ({
      isAborted: () => aborted.has(n),
      onProgress: (done, total) => post({ n, type: 'progress', done, total }),
    });
    const sessionOf = (id) => sessions.get(id) || (() => { throw new C.CipherError('ABORTED'); })();
    // De una en una sobre el mismo paquete: ver un fichero mientras se guardan otros no debe mezclarlos.
    function inTurn(id, work) {
      const s = sessionOf(id);
      const result = (s.turn || Promise.resolve()).then(() => work(s));
      s.turn = result.catch(() => {});
      return result;
    }

    const commands = {
      selftest: (a) => C.selfTest(a.kat),
      stretch: (a) => C.stretch(a.kdf, a.password, a.version),
      async create(a, n) {
        made = await C.create(Object.assign({ onChunk: (c) => send(n, c) }, hooks(n), a));
        return { id: made.id, size: made.size };
      },
      check: (a, n) => made.check(a.source, hooks(n)),
      async open(a) {
        const s = await C.open(a.source, a.creds);
        const sid = nextSession++;
        sessions.set(sid, s);
        return { sid, version: s.version, id: s.id, created: s.created, double: !!s.double, openedWith: s.openedWith, canRekey: !!s.rekey, entries: s.entries.map(({ kind, name, size, type, mtime }) => ({ kind, name, size, type, mtime })) };
      },
      read: (a, n) => inTurn(a.sid, (s) => s.read(a.index, (d) => send(n, d), hooks(n))),
      verify: (a, n) => inTurn(a.sid, (s) => s.verify(hooks(n))),
      rekey: (a) => sessionOf(a.sid).rekey(a.locks),
      close(a) { const s = sessions.get(a.sid); if (s) s.close(); sessions.delete(a.sid); },
      backend: () => C.backend(),
      legible: async (a) => (await a.source.arrayBuffer()).byteLength, // ¿se pueden leer ficheros desde aquí?
    };

    return async function receive(m) {
      if (m.cmd === 'ack') {
        const p = pending.get(m.n);
        if (p) { p.flying--; if (p.wake) { const w = p.wake; p.wake = null; w(); } }
        return;
      }
      if (m.cmd === 'abort') {
        aborted.add(m.n);
        const p = pending.get(m.n);
        if (p && p.wake) { p.flying = 0; p.wake(); }
        return;
      }
      pending.set(m.n, { flying: 0, wake: null });
      try {
        post({ n: m.n, type: 'done', result: await commands[m.cmd](m.args || {}, m.n) });
      } catch (e) {
        post({ n: m.n, type: 'error', code: (e && e.code && typeof e.code === 'string' && e.code) || 'UNEXPECTED', message: String((e && e.message) || e), detail: (e && e.detail) || '' });
      } finally {
        pending.delete(m.n);
        aborted.delete(m.n);
      }
    };
  }

  if (typeof WorkerGlobalScope !== 'undefined' && root instanceof WorkerGlobalScope) {
    const receive = host((m, transfer) => root.postMessage(m, transfer || []));
    root.onmessage = (e) => receive(e.data);
  } else root.CipherHost = host;
})(self);
