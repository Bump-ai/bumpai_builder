import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BuilderEventStreamDecoder } from '../src/lib/builder/http-event-stream';

test('Builder HTTP events survive split CRLF boundaries and heartbeat frames', () => {
  const decoder = new BuilderEventStreamDecoder();
  assert.deepEqual(decoder.push(': connected\r'), []);
  assert.deepEqual(decoder.push('\n\r\ndata: {"type":"authenticated"}\r'), []);
  assert.deepEqual(decoder.push('\n\r\ndata: {"type":"pod_status",'), ['{"type":"authenticated"}']);
  assert.deepEqual(decoder.push('"status":"ready"}\n\n'), ['{"type":"pod_status","status":"ready"}']);
});

test('Builder HTTP event decoder bounds malformed streams', () => {
  const decoder = new BuilderEventStreamDecoder();
  assert.throws(() => decoder.push('x'.repeat(4 * 1024 * 1024 + 1)), /too large/);
});
