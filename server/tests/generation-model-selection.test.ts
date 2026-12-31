import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (path: string) => readFile(new URL(path, import.meta.url), 'utf8');

test('accepted Build model selections are persisted independently of usage records', async () => {
  const [metadata, generateHandler] = await Promise.all([
    read('../models/ProjectMetadata.mongoose.ts'),
    read('../websocket/handlers/generate.ts'),
  ]);

  assert.match(metadata, /lastGenerationModel/);
  assert.match(metadata, /lastGenerationProviderMode/);
  assert.match(metadata, /lastGenerationAt/);
  assert.match(generateHandler, /lastGenerationModel: normalizedModelId/);
  assert.match(generateHandler, /lastGenerationProviderMode: providerMode/);
});
