// nativeEngine.js - client for the native GPU engine run by the local server (local/serve.mjs).
//
// The dashboard only controls the search. The search itself runs outside the browser, in the
// OpenCL engine (local/gpu/engine.py). This adapter looks like a Web Worker to the rest of the
// app: same postMessage commands in, same puzzleInfo / puzzleStats / puzzleResult / puzzleError
// messages out.

// Ask the local server whether the native engine is installed. Resolves to
// { token, device } or null (not served by the local server, or engine not installed).
export async function probeNativeEngine() {
  try {
    const res = await fetch('/api/engine', { cache: 'no-store' });
    if (!res.ok) return null;
    const info = await res.json();
    return info && info.installed && info.token ? { token: info.token, device: info.device || null } : null;
  } catch (e) {
    return null;
  }
}

export function createNativeGpuWorker(token) {
  let events = null;
  let closed = false;
  let stopSent = false;   // after a stop: ignore late events and never send a second stop

  const post = (path, body) => fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Bitkee-Token': token },
    body: JSON.stringify(body || {}),
  });

  const worker = {
    onmessage: null,
    onerror: null,

    postMessage(msg) {
      if (closed) return;
      if (msg.puzzleSearch) {
        const s = msg.puzzleSearch;
        events = new EventSource(`/api/engine/events?token=${encodeURIComponent(token)}`);
        events.onmessage = (e) => {
          if (closed || stopSent || !worker.onmessage) return;
          let ev;
          try { ev = JSON.parse(e.data); } catch (err) { return; }
          const send = (data) => worker.onmessage({ data });
          if (ev.ev === 'info') {
            send({ puzzleInfo: { device: ev.device, backend: ev.backend, threads: ev.threads } });
          } else if (ev.ev === 'stats') {
            send({ puzzleStats: {
              keysChecked: ev.checked, speed: ev.speed, progress: ev.progress, running: !ev.done, done: !!ev.done,
              position: ev.position,   // % of the range where the search is right now
              covered: ev.covered,     // keys of this range checked in all sessions together
            } });
          } else if (ev.ev === 'found') {
            send({ puzzleResult: { found: true, private_key_hex: ev.hex, private_key_wif: ev.wif, address_found: ev.address, keys_checked: ev.checked } });
          } else if (ev.ev === 'log') {
            const { ev: _ev, code, ...params } = ev;
            send({ puzzleLog: { code, params } });
          } else if (ev.ev === 'gpu') {
            send({ puzzleGpu: { temp: ev.temp, power: ev.power, load: ev.load } });
          } else if (ev.ev === 'error') {
            send({ puzzleError: ev.msg });
          }
        };
        events.onopen = () => {
          if (events.started) return;   // EventSource reconnects on its own: start only once
          events.started = true;
          post('/api/engine/start', {
            target: s.targetAddress,
            start: s.rangeStart,
            end: s.rangeEnd,
            mode: s.mode,
            throttle: s.throttleMs || 0,
          }).then(async (res) => {
            if (!res.ok && worker.onmessage) {
              const body = await res.json().catch(() => ({}));
              worker.onmessage({ data: { puzzleError: body.error || `engine start failed (${res.status})` } });
            }
          }).catch((err) => worker.onerror && worker.onerror({ message: err.message }));
        };
        return;
      }
      if (msg.puzzleStop) {
        if (!stopSent) { stopSent = true; post('/api/engine/stop').catch(() => {}); }
        return;
      }
      if (msg.puzzleUpdate && typeof msg.puzzleUpdate.throttleMs === 'number') {
        post('/api/engine/throttle', { ms: msg.puzzleUpdate.throttleMs }).catch(() => {});
      }
    },

    terminate() {
      if (closed) return;
      closed = true;
      if (events) events.close();
      // A stop sent earlier already did the job. Sending another one here (terminate runs a
      // moment after stop) could kill a search the user has just restarted.
      if (!stopSent) { stopSent = true; post('/api/engine/stop').catch(() => {}); }
    },
  };
  return worker;
}
