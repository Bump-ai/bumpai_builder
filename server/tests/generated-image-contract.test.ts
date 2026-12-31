import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  generatedAssetPublicPath,
  normalizeGeneratedImageSourcePath,
  sanitizeGeneratedAssetKey,
} from '../services/generatedAssetPaths.js';

test('generated image filenames combine a semantic key with an immutable content hash', () => {
  assert.equal(sanitizeGeneratedAssetKey(' Homepage HERO / Summer! '), 'homepage-hero-summer');
  assert.equal(
    generatedAssetPublicPath('Homepage Hero', 'A83F3C21EE991122', 'image/png'),
    'public/generated-assets/homepage-hero-a83f3c21.png',
  );
  assert.equal(
    generatedAssetPublicPath('Product Card', '1234567890abcdef', 'image/jpeg'),
    'public/generated-assets/product-card-12345678.jpg',
  );
});

test('generated image editing accepts project image roots and rejects traversal', () => {
  assert.equal(
    normalizeGeneratedImageSourcePath('/generated-assets/hero-a83f3c21.png?v=2'),
    'public/generated-assets/hero-a83f3c21.png',
  );
  assert.equal(
    normalizeGeneratedImageSourcePath('/app/.bumpai/attachments/upload.png'),
    '.bumpai/attachments/upload.png',
  );
  assert.throws(
    () => normalizeGeneratedImageSourcePath('../../etc/passwd'),
    /invalid/i,
  );
  assert.throws(
    () => normalizeGeneratedImageSourcePath('server/secret.png'),
    /must be inside/i,
  );
});

test('generate_image exposes a one-image tool contract', async () => {
  const source = await readFile(new URL('../tools/GenerateImageTool.ts', import.meta.url), 'utf8');
  assert.match(source, /name = 'generate_image'/);
  assert.match(source, /required: \['prompt', 'assetKey', 'purpose'\]/);
  assert.match(source, /enum: \['generate', 'edit'\]/);
  assert.match(source, /exactly one raster image/i);
});

test('Build image generation is tool-driven and Plan approval stores slots', async () => {
  const generateHandler = await readFile(new URL('../websocket/handlers/generate.ts', import.meta.url), 'utf8');
  const orchestrator = await readFile(new URL('../ai-engine/Orchestrator.ts', import.meta.url), 'utf8');
  const planHandler = await readFile(new URL('../websocket/handlers/plan.ts', import.meta.url), 'utf8');
  const toolManager = await readFile(new URL('../tools/ToolManager.ts', import.meta.url), 'utf8');
  const systemPrompt = await readFile(new URL('../prompts/react_vite_system.md', import.meta.url), 'utf8');
  assert.doesNotMatch(generateHandler, /materializeLatestPlanAssets/);
  assert.doesNotMatch(orchestrator, /prepareRequestedBuildImages|inferDemoCatalogImageSpecs/);
  assert.match(planHandler, /planningImagePlan: imagePlan/);
  assert.doesNotMatch(planHandler, /generatePlanAssets/);
  const service = await readFile(new URL('../services/EnhancedLangGraphService.ts', import.meta.url), 'utf8');
  assert.match(service, /needsFirstBuildImageDecision/);
  assert.doesNotMatch(service, /isSubstantiveStorefrontEdit|prepare_catalog_images/);
  assert.match(toolManager, /new PrepareAppImagesTool\(this\.workingDir, this\.sessionId/);
  assert.match(toolManager, /new GenerateImageTool\(this\.workingDir, this\.sessionId\)/);
  assert.match(systemPrompt, /A question or codebase discussion does not start app work or image generation/);
});

test('Build system instructions are sent with a real system role', async () => {
  const service = await readFile(new URL('../services/EnhancedLangGraphService.ts', import.meta.url), 'utf8');
  assert.match(service, /new SystemMessage\(\{ content: systemPrompt \}\)/);
  assert.doesNotMatch(service, /new AIMessage\(\{ content: systemPrompt \}\)/);
});

test('Build image guidance verifies originals without replacing their identity', async () => {
  const systemPrompt = await readFile(new URL('../prompts/react_vite_system.md', import.meta.url), 'utf8');
  const contextPrompt = await readFile(new URL('../prompts/react_vite_context.md', import.meta.url), 'utf8');
  assert.match(systemPrompt, /call `prepare_project_images` before `build_project`/);
  assert.match(systemPrompt, /Preserve supplied uploads and exact existing catalog originals/);
  assert.match(systemPrompt, /Do not replace a missing original with generated artwork/);
  assert.match(contextPrompt, /Do not substitute generated imagery for a missing original/);
});
