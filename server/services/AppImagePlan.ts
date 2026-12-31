import { sanitizeGeneratedAssetKey } from './generatedAssetPaths.js';

export interface AppImageSlot {
  assetKey: string;
  title: string;
  prompt: string;
  purpose: string;
  altText?: string;
  aspectRatio?: '1:1' | '16:9' | '9:16' | '4:3' | '3:4';
}

export interface AppImagePlan {
  revision: number;
  reason: string;
  slots: AppImageSlot[];
}

/** Validate structured image slots without inferring intent from prose. */
export function validateAppImageSlots(value: unknown): AppImageSlot[] {
  if (!Array.isArray(value) || value.length > 8) throw new Error('Provide between zero and eight image slots.');
  const keys = new Set<string>();
  return value.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`Image slot ${index + 1} must be an object.`);
    const slot = item as Record<string, unknown>;
    for (const field of ['assetKey', 'title', 'prompt', 'purpose'] as const) {
      if (typeof slot[field] !== 'string' || !slot[field].trim()) throw new Error(`Image slot ${index + 1} needs ${field}.`);
    }
    const assetKey = sanitizeGeneratedAssetKey(String(slot.assetKey));
    if (keys.has(assetKey)) throw new Error(`Image slot key ${assetKey} is duplicated.`);
    keys.add(assetKey);
    if (slot.altText !== undefined && typeof slot.altText !== 'string') throw new Error(`Image slot ${index + 1} has invalid alt text.`);
    const ratios = ['1:1', '16:9', '9:16', '4:3', '3:4'];
    if (slot.aspectRatio !== undefined && !ratios.includes(String(slot.aspectRatio))) throw new Error(`Image slot ${index + 1} has an unsupported aspect ratio.`);
    return {
      assetKey,
      title: String(slot.title).trim().slice(0, 160),
      prompt: String(slot.prompt).trim(),
      purpose: String(slot.purpose).trim(),
      ...(slot.altText !== undefined ? { altText: String(slot.altText).trim() } : {}),
      ...(slot.aspectRatio !== undefined ? { aspectRatio: slot.aspectRatio as AppImageSlot['aspectRatio'] } : {}),
    };
  });
}
