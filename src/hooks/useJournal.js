// useJournal - the event journal of a search.
//
// The live numbers (speed, temperature, position) are shown in place and change twice a second.
// The journal is the opposite: a line appears only when something happened, so it stays readable
// after hours of work:
//   - life cycle: start, engine ready, self-test, new search position, stop, found, errors
//   - a summary once a minute for the first ten minutes, then every ten minutes
//   - the speed dropping by a quarter or more, and coming back
//   - the card getting hot
//
// Lines are stored as { code, params } and turned into text when rendered, so switching the
// language also switches the journal.
import { useCallback, useRef, useState } from 'react';

const MAX_LINES = 200;
const SUMMARY_FAST_S = 60;        // summary period while the search is young
const SUMMARY_SLOW_S = 600;       // and after FAST_PHASE_S
const FAST_PHASE_S = 600;
const SETTLE_S = 6;               // wait before reporting the speed / judging drops
const DROP_RATIO = 0.75;          // below this share of the usual speed: "dropped"
const BACK_RATIO = 0.9;           // above this: "recovered"
const HOT_C = 85;
const COOL_C = 80;

const newTracker = () => ({
  begun: 0,           // ms, first stats sample
  settledAt: 0,       // ms, when the current speed measurement started (reset on intensity change)
  samples: [],        // [{ t, checked }] roughly one per second, last 10 s
  checked: 0,
  speedLogged: false,
  baseline: 0,        // usual speed, slow moving average
  low: 0,             // consecutive seconds below DROP_RATIO
  dropped: false,
  droppedAt: 0,
  lastSummaryT: 0,
  lastSummaryChecked: 0,
  hot: false,
});

export function useJournal() {
  const [lines, setLines] = useState([]);
  const nextId = useRef(0);
  const tr = useRef(newTracker());

  const add = useCallback((level, code, params = {}) => {
    const line = { id: ++nextId.current, time: Date.now(), level, code, params };
    setLines((prev) => {
      const next = prev.length >= MAX_LINES ? prev.slice(prev.length - MAX_LINES + 1) : prev.slice();
      next.push(line);
      return next;
    });
  }, []);

  // New search: empty journal, fresh statistics.
  const begin = useCallback(() => {
    tr.current = newTracker();
    setLines([]);
  }, []);

  // Intensity changed on purpose: the old "usual speed" no longer applies.
  const resettle = useCallback(() => {
    const s = tr.current;
    s.settledAt = Date.now();
    s.samples = [];
    s.speedLogged = false;
    s.baseline = 0;
    s.low = 0;
    s.dropped = false;
  }, []);

  // Feed the running totals. Called on every stats message, cheap.
  const feed = useCallback((checked) => {
    const s = tr.current;
    const now = Date.now();
    s.checked = checked;
    if (!s.begun) {
      s.begun = now;
      s.settledAt = now;
      s.lastSummaryT = now;
      s.lastSummaryChecked = checked;
      s.samples = [{ t: now, checked }];
      return;
    }
    const last = s.samples[s.samples.length - 1];
    if (last && now - last.t < 1000) return;       // one sample a second is enough
    s.samples.push({ t: now, checked });
    while (s.samples.length > 2 && now - s.samples[0].t > 10000) s.samples.shift();

    // speed over the last ~5 seconds
    const from = s.samples.find((p) => now - p.t <= 5500) || s.samples[0];
    const dt = (now - from.t) / 1000;
    if (dt < 2) return;
    const recent = (checked - from.checked) / dt;
    const settled = (now - s.settledAt) / 1000 >= SETTLE_S;

    if (settled && !s.speedLogged) {
      s.speedLogged = true;
      s.baseline = recent;
      add('info', 'speed', { speed: recent });
    } else if (settled) {
      if (!s.dropped) {
        if (recent < s.baseline * DROP_RATIO) {
          s.low += 1;
          if (s.low >= 3) {                          // three seconds in a row, not a hiccup
            s.dropped = true;
            s.droppedAt = now;
            add('warn', 'speed_drop', { speed: recent, base: s.baseline });
          }
        } else {
          s.low = 0;
          s.baseline = s.baseline * 0.97 + recent * 0.03;
        }
      } else if (recent > s.baseline * BACK_RATIO) {
        s.dropped = false;
        s.low = 0;
        add('ok', 'speed_back', { speed: recent, seconds: (now - s.droppedAt) / 1000 });
      }
    }

    // periodic summary
    const age = (now - s.begun) / 1000;
    const period = age <= FAST_PHASE_S ? SUMMARY_FAST_S : SUMMARY_SLOW_S;
    const since = (now - s.lastSummaryT) / 1000;
    if (since >= period) {
      add('info', 'summary', {
        seconds: since,
        keys: checked - s.lastSummaryChecked,
        speed: (checked - s.lastSummaryChecked) / since,
        total: checked,
      });
      s.lastSummaryT = now;
      s.lastSummaryChecked = checked;
    }
  }, [add]);

  // Card telemetry: only crossing the "hot" line is worth a journal line.
  const telemetry = useCallback((gpu) => {
    const s = tr.current;
    if (typeof gpu.temp !== 'number') return;
    if (!s.hot && gpu.temp >= HOT_C) {
      s.hot = true;
      add('warn', 'gpu_hot', { temp: gpu.temp });
    } else if (s.hot && gpu.temp <= COOL_C) {
      s.hot = false;
      add('ok', 'gpu_cool', { temp: gpu.temp });
    }
  }, [add]);

  // Totals for the closing line.
  const totals = useCallback(() => {
    const s = tr.current;
    return { total: s.checked, seconds: s.begun ? (Date.now() - s.begun) / 1000 : 0 };
  }, []);

  return { lines, add, begin, feed, resettle, telemetry, totals };
}
