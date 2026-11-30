// Number and time formatting for the search panel and its journal.

// 97200000 -> "97.2 M", 3520000000 -> "3.52 B"
export const formatCompact = (n) => {
  if (!isFinite(n) || n <= 0) return '0';
  const units = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']];
  for (const [v, suffix] of units) {
    if (n >= v) {
      const x = n / v;
      return `${x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x.toFixed(2)} ${suffix}`;
    }
  }
  return String(Math.round(n));
};

// seconds -> [value, translation key of the unit]
export const durationParts = (seconds) => {
  const YEAR = 31557600;
  if (seconds >= YEAR * 1e9) return [seconds / YEAR / 1e9, 'unitBillionYears'];
  if (seconds >= YEAR * 1e6) return [seconds / YEAR / 1e6, 'unitMillionYears'];
  if (seconds >= YEAR * 1e3) return [seconds / YEAR / 1e3, 'unitThousandYears'];
  if (seconds >= YEAR) return [seconds / YEAR, 'unitYears'];
  if (seconds >= 86400) return [seconds / 86400, 'unitDays'];
  if (seconds >= 3600) return [seconds / 3600, 'unitHours'];
  if (seconds >= 60) return [seconds / 60, 'unitMinutes'];
  return [seconds, 'unitSeconds'];
};

// "12.5 min", "3 h" ... for journal lines
export const formatDuration = (seconds, t) => {
  const [value, unit] = durationParts(Math.max(0, seconds));
  const text = value >= 100 || Number.isInteger(value) ? value.toFixed(0) : value.toFixed(1);
  return `${text} ${t(unit)}`;
};

// elapsed seconds -> "00:12:34"
export const formatClock = (seconds) => {
  const s = Math.max(0, Math.floor(seconds));
  const p = (n) => String(n).padStart(2, '0');
  return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
};

// timestamp -> "12:04:31"
export const formatTimeOfDay = (ms) => {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

// A very small share of the range, in plain digits with three significant ones:
// 4.28e-9 -> "0.00000000428" (no exponent notation: nobody reads that at a glance)
export const formatTinyPercent = (percent) => {
  if (!isFinite(percent) || percent <= 0) return '0';
  if (percent >= 1) return percent.toFixed(2);
  const digits = Math.min(18, 2 - Math.floor(Math.log10(percent)));
  return percent.toFixed(digits);
};
