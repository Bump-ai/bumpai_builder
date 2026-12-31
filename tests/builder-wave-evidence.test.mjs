import assert from 'node:assert/strict';
import test from 'node:test';
import { measureBuilderWave } from '../scripts/measure-builder-wave.mjs';

function receipt(project, start, end) {
  const prefix = '2026-11-22T21:00:';
  return {
    project, request: 'request-' + project, outcome: 'completed',
    new_checkpoint: 'checkpoint-' + project, credit_status: 'settled',
    submitted_utc: prefix + '00Z', stream_start_utc: prefix + start + 'Z',
    stream_end_utc: prefix + end + 'Z',
  };
}

test('counts adjacent streams separately and calculates p95 from clicks', () => {
  const rows = [receipt('a', '00', '01'), receipt('b', '01', '02')];
  assert.deepEqual(measureBuilderWave(rows, 2), {
    projects: 2, peakStreams: 1, secondsAtPeak: 2, p95ClickToStreamSeconds: 1,
  });
});

test('preserves submillisecond overlap in Cloud Logging evidence', () => {
  const rows = [receipt('a', '00', '01.000000002'), receipt('b', '01.000000001', '02')];
  const measured = measureBuilderWave(rows, 2);
  assert.equal(measured.peakStreams, 2);
  assert.equal(measured.secondsAtPeak, 1e-9);
});

test('rejects partial cohorts, repeated identities and incomplete durable outcomes', () => {
  const first = receipt('a', '00', '01');
  const second = receipt('b', '00', '01');
  assert.throws(() => measureBuilderWave([first], 2));
  for (const invalid of [
    { project: first.project }, { request: first.request }, { outcome: 'failed' },
    { credit_status: 'pending' }, { new_checkpoint: '' }, { stream_end_utc: first.stream_start_utc },
    { submitted_utc: first.stream_end_utc }, { stream_start_utc: '2026-02-30T00:00:00Z' },
  ]) {
    assert.throws(() => measureBuilderWave([first, { ...second, ...invalid }], 2));
  }
});
