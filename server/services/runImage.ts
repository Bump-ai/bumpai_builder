import type { Readable } from 'node:stream';
import { Parser } from 'tar';
import { SOURCE_MAX_ENTRIES, SOURCE_MAX_EXPANDED_BYTES } from './sourceBundle.js';

export const RUN_IMAGE_PATH = /^(?:src|public)\/(?:[\w-]+\/)*[\w-][\w.-]*\.(?:png|jpe?g|webp)$/i;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_IMAGE_BYTES = 512 * 1024;

export async function readRunImage(stream: Readable, path: string): Promise<string | null> {
  let entries = 0;
  let expanded = 0;
  let image: Buffer | undefined;
  const parser = new Parser({ gzip: true, strict: true });
  await new Promise<void>((resolve, reject) => {
    const fail = (error: Error) => {
      stream.unpipe(parser);
      stream.destroy();
      reject(error);
    };
    stream.on('error', fail);
    parser.on('error', fail);
    parser.on('end', resolve);
    parser.on('entry', entry => {
      expanded += entry.size;
      if (++entries > SOURCE_MAX_ENTRIES || expanded > SOURCE_MAX_EXPANDED_BYTES) {
        entry.resume();
        fail(new Error('Image archive exceeds inspection limits'));
        return;
      }
      const file = entry.path.replace(/^\.\//, '');
      if (file !== path || !['File', 'OldFile'].includes(entry.type) || entry.size > MAX_IMAGE_BYTES) {
        entry.resume();
        return;
      }
      const chunks: Buffer[] = [];
      entry.on('data', (chunk: Buffer) => chunks.push(chunk));
      entry.on('end', () => { image = Buffer.concat(chunks); });
    });
    stream.pipe(parser);
  });
  if (!image) return null;
  const type = image.subarray(0, 8).equals(PNG_SIGNATURE) ? 'png'
    : image[0] === 0xff && image[1] === 0xd8 && image[2] === 0xff ? 'jpeg'
    : image.toString('ascii', 0, 4) === 'RIFF' && image.toString('ascii', 8, 12) === 'WEBP' ? 'webp'
    : null;
  return type ? `data:image/${type};base64,${image.toString('base64')}` : null;
}
