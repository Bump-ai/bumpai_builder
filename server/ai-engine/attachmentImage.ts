import sharp from 'sharp';

// The BYOK broker accepts 5 MiB for the entire conversation. Leave space for
// tool output, source text and preview screenshots alongside the current uploads.
const MAX_INLINE_BASE64 = 2 * 1024 * 1024;

export async function attachmentImageUrl(base64: string, mimeType: string, imageCount: number): Promise<string> {
  const budget = Math.floor(MAX_INLINE_BASE64 / Math.max(1, imageCount));
  const source = sharp(Buffer.from(base64, 'base64'), { page: 0, pages: 1, limitInputPixels: 40_000_000 });
  const metadata = await source.metadata();
  if (mimeType !== 'image/gif' && (metadata.pages ?? 1) === 1 &&
      Math.max(metadata.width, metadata.height) <= 2048 && base64.length <= budget) {
    return `data:${mimeType};base64,${base64}`;
  }
  // Send a still of GIFs for providers that cannot accept animated input.
  // Only the provider copy is resized. The original stays in the project.
  for (const size of [1600, 960, 512, 256]) {
    const jpeg = await source.clone()
      .rotate().resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: 'white' }).jpeg({ quality: 82 }).toBuffer();
    const data = jpeg.toString('base64');
    if (data.length <= budget) return `data:image/jpeg;base64,${data}`;
  }
  throw new Error('Image exceeds the inline attachment budget');
}
