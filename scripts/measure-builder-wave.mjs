import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Cloud Logging emits nanoseconds. Keep event ordering even within one millisecond.
function utcNanoseconds(value) {
  const match = typeof value === 'string' && /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(value);
  if (!match) throw new Error('Expected a UTC timestamp ending in Z');
  const millis = Date.parse(match[1] + 'Z');
  if (!Number.isFinite(millis) || new Date(millis).toISOString().slice(0, 19) !== match[1]) {
    throw new Error('Invalid UTC date or time');
  }
  return BigInt(millis) * 1_000_000n + BigInt((match[2] ?? '').padEnd(9, '0'));
}

export function measureBuilderWave(rows, expectedProjects) {
  if (!Number.isSafeInteger(expectedProjects) || expectedProjects < 1 ||
      !Array.isArray(rows) || rows.length !== expectedProjects) {
    throw new Error('Expected one Builder stream receipt per requested project');
  }
  const projects = new Set();
  const requests = new Set();
  const events = new Map();
  const waits = [];
  for (const row of rows) {
    for (const [key, seen] of [['project', projects], ['request', requests]]) {
      if (typeof row[key] !== 'string' || !row[key].trim() || seen.has(row[key].trim())) {
        throw new Error('Missing or duplicate Builder ' + key);
      }
      seen.add(row[key].trim());
    }
    if (row.outcome !== 'completed' || row.credit_status !== 'settled' ||
        typeof row.new_checkpoint !== 'string' || !row.new_checkpoint.trim()) {
      throw new Error('A Builder run is missing completion, checkpoint or settlement evidence');
    }
    const submitted = utcNanoseconds(row.submitted_utc);
    const start = utcNanoseconds(row.stream_start_utc);
    const end = utcNanoseconds(row.stream_end_utc);
    if (submitted > start || start >= end) throw new Error('Invalid Builder generation interval');
    waits.push(Number(start - submitted) / 1e9);
    events.set(start, (events.get(start) ?? 0) + 1);
    events.set(end, (events.get(end) ?? 0) - 1);
  }

  const times = [...events.keys()].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  let active = 0;
  let peakStreams = 0;
  let peakDuration = 0n;
  for (let i = 0; i + 1 < times.length; i++) {
    active += events.get(times[i]);
    if (active > peakStreams) {
      peakStreams = active;
      peakDuration = 0n;
    }
    if (active === peakStreams) peakDuration += times[i + 1] - times[i];
  }
  waits.sort((a, b) => a - b);
  return {
    projects: projects.size,
    peakStreams,
    secondsAtPeak: Number(peakDuration) / 1e9,
    p95ClickToStreamSeconds: waits[Math.ceil(waits.length * 0.95) - 1],
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const report = JSON.parse(readFileSync(process.argv[2], 'utf8').replace(/^\uFEFF/, ''));
    console.log(JSON.stringify(measureBuilderWave(report.builderStreams, Number(process.argv[3]))));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
