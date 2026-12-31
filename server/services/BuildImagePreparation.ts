import { randomUUID } from 'node:crypto';
import { generateBuildAsset, getReusableBuildAsset, type AssetGenerationEvent, type ClientGeneratedAsset } from './GeneratedAssetService.js';
import { validateAppImageSlots, type AppImageSlot } from './AppImagePlan.js';

export interface PreparedBuildImages {
  assets: ClientGeneratedAsset[];
  failures: number;
}

/** Generate only structured slots submitted by the agent for this Build turn. */
export async function prepareAppImages(options: {
  aiProjectId: string;
  requestId: string;
  slots: AppImageSlot[];
  imageApiKey: string;
  abortSignal?: AbortSignal;
  onEvent: (event: AssetGenerationEvent) => void;
}): Promise<PreparedBuildImages> {
  const { aiProjectId, requestId, imageApiKey, abortSignal, onEvent } = options;
  const slots = validateAppImageSlots(options.slots);
  if (slots.length === 0) return { assets: [], failures: 0 };
  const batchId = randomUUID();
  const total = slots.length;
  onEvent({ type: 'asset_batch_started', origin: 'build', batchId, total, completed: 0 });
  const assets: ClientGeneratedAsset[] = [];
  let failures = 0;
  for (const [sequence, slot] of slots.entries()) {
    if (abortSignal?.aborted) throw new Error('AbortError');
    let emitted = false;
    try {
      const reused = await getReusableBuildAsset(aiProjectId, requestId, slot.assetKey, slot.prompt);
      if (reused) {
        const asset = { ...reused, batchId, sequence, total };
        onEvent({ type: 'asset_started', origin: 'build', batchId, asset, total, completed: assets.length });
        assets.push(asset);
        onEvent({ type: 'asset_generated', origin: 'build', batchId, asset, total, completed: assets.length });
        continue;
      }
      assets.push(await generateBuildAsset({
        aiProjectId, requestId, batchId, sequence, total,
        completedBefore: assets.length,
        prompt: slot.prompt, assetKey: slot.assetKey, title: slot.title,
        purpose: slot.purpose, aspectRatio: slot.aspectRatio, altText: slot.altText,
        apiKey: imageApiKey,
        onEvent: event => { emitted = true; onEvent(event); },
      }));
    } catch (error) {
      if (abortSignal?.aborted) throw new Error('AbortError', { cause: error });
      failures += 1;
      if (!emitted) onEvent({
        type: 'asset_generation_failed', origin: 'build', batchId, total,
        completed: assets.length,
        error: error instanceof Error ? error.message : 'Image generation failed.',
      });
    }
  }
  onEvent({
    type: 'asset_batch_completed', origin: 'build', batchId, total, completed: assets.length,
    ...(failures ? { error: `${failures} image(s) could not be generated.` } : {}),
  });
  return { assets, failures };
}
