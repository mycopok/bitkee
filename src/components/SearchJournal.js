import React, { useEffect, useRef, useState } from 'react';
import { Thermometer, Zap, Activity, MapPin, Clock } from 'lucide-react';
import { useTranslation } from '../hooks/useTranslation';
import { formatCompact, formatDuration, formatClock, formatTimeOfDay, formatTinyPercent } from '../utils/searchFormat';
import './SearchJournal.css';

// One journal line -> text in the current language.
function lineText(line, t) {
  const p = line.params || {};
  const speed = (v) => `${formatCompact(v)} ${t('journalPerSec')}`;
  switch (line.code) {
    case 'start':
      return t('journalStart', {
        puzzle: p.puzzle,
        device: t(p.device === 'gpu' ? 'puzzleDeviceGpu' : 'puzzleDeviceCpu'),
        mode: t(p.mode === 'sequential' ? 'puzzleModeSequential' : 'puzzleModeRandom'),
      });
    case 'engine_cpu':
      return t('journalEngineCpu', { threads: p.threads });
    case 'engine_gpu':
      return t('journalEngineGpu', { device: p.device, backend: p.backend, threads: Number(p.threads).toLocaleString() });
    case 'gpu_small_range':
      return t('puzzleGpuSmallRange');
    case 'selftest_ok':
      return t('journalSelftest', { cases: p.cases, seconds: p.seconds });
    case 'coverage':
      return t('journalCoverage', {
        total: formatCompact(p.total),
        percent: formatTinyPercent(Number(p.percent)),
      });
    case 'position':
      return t('journalPosition', { percent: Number(p.percent).toFixed(2), key: `${String(p.key).slice(0, 10)}…` });
    case 'speed':
      return t('journalSpeed', { speed: speed(p.speed) });
    case 'summary':
      return t('journalSummary', {
        period: formatDuration(p.seconds, t),
        keys: formatCompact(p.keys),
        speed: speed(p.speed),
        total: formatCompact(p.total),
      });
    case 'speed_drop':
      return t('journalSpeedDrop', { speed: speed(p.speed), base: speed(p.base) });
    case 'speed_back':
      return t('journalSpeedBack', { speed: speed(p.speed), period: formatDuration(p.seconds, t) });
    case 'gpu_hot':
      return t('journalGpuHot', { temp: p.temp });
    case 'gpu_cool':
      return t('journalGpuCool', { temp: p.temp });
    case 'intensity':
      return t('journalIntensity', { name: t(`puzzleIntensity${p.name.charAt(0).toUpperCase()}${p.name.slice(1)}`) });
    case 'stopped':
      return t('journalStopped', { total: formatCompact(p.total), period: formatDuration(p.seconds, t) });
    case 'range_done':
      return t('journalRangeDone', { total: formatCompact(p.total) });
    case 'found':
      return t('journalFound', { address: p.address });
    case 'error':
      return t('puzzleSearchError', { error: p.error });
    default:
      return line.code;
  }
}

// Ticking clock of the running search. Its own component so that the once-a-second update
// does not re-render the whole panel.
function Uptime({ startTime, running }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!running) return undefined;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [running]);
  return <>{formatClock(((running ? now : Date.now()) - startTime) / 1000)}</>;
}

function SearchJournal({ lines, running, startTime, gpu, position }) {
  const { t } = useTranslation();
  const listRef = useRef(null);
  const stick = useRef(true);   // follow new lines unless the user scrolled up to read

  useEffect(() => {
    const el = listRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [lines]);

  const onScroll = () => {
    const el = listRef.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  };

  return (
    <div className="search-journal">
      <div className="journal-status">
        {startTime && (
          <span className="journal-chip" title={t('journalChipTime')}>
            <Clock size={12} /> <Uptime startTime={startTime} running={running} />
          </span>
        )}
        {typeof position === 'number' && (
          <span className="journal-chip" title={t('journalChipPosition')}>
            <MapPin size={12} /> {position.toFixed(position < 0.01 ? 4 : 2)}%
          </span>
        )}
        {gpu && running && (
          <>
            <span className={`journal-chip${gpu.temp >= 85 ? ' hot' : ''}`} title={t('journalChipTemp')}>
              <Thermometer size={12} /> {gpu.temp}°C
            </span>
            <span className="journal-chip" title={t('journalChipPower')}>
              <Zap size={12} /> {gpu.power} W
            </span>
            <span className="journal-chip" title={t('journalChipLoad')}>
              <Activity size={12} /> {gpu.load}%
            </span>
          </>
        )}
      </div>
      <div className="journal-list" ref={listRef} onScroll={onScroll}>
        {lines.map((line) => (
          <div key={line.id} className={`journal-line ${line.level}`}>
            <span className="journal-time">{formatTimeOfDay(line.time)}</span>
            <span className="journal-dot" />
            <span className="journal-text">{lineText(line, t)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export default SearchJournal;
