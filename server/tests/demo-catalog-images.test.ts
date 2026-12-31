import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { validateAppImageSlots } from '../services/AppImagePlan.js';
import { mutatesProjectSource } from '../services/generationFinalization.js';

const slot = (assetKey: string) => ({ assetKey, title: assetKey, prompt: `Studio photo of ${assetKey}`, purpose: `${assetKey} product card` });

test('the image tool accepts zero to eight structured slots without product-name inference', () => {
  assert.deepEqual(validateAppImageSlots([]), []);
  assert.equal(validateAppImageSlots([slot('watch-one'), slot('watch-two')]).length, 2);
  assert.throws(() => validateAppImageSlots(Array.from({ length: 9 }, (_, index) => slot(`item-${index}`))), /zero and eight/);
  assert.throws(() => validateAppImageSlots([slot('same'), slot('same')]), /duplicated/);
});

test('recording a zero-image decision does not turn a question into a source change', () => {
  assert.equal(mutatesProjectSource('prepare_app_images'), false);
  assert.equal(mutatesProjectSource('read_file'), false);
  assert.equal(mutatesProjectSource('create_file'), true);
});

test('request wording is not inspected by the server before the agent acts', async () => {
  const orchestrator = await readFile(new URL('../ai-engine/Orchestrator.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(orchestrator, /hasExplicitSyntheticImageRequest|inferDemoCatalogImageSpecs|prepareRequestedBuildImages/);
  assert.match(orchestrator, /streamWithAdvancedLangGraph/);
});
