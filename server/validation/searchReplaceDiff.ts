export interface SearchReplaceBlock {
  search: string;
  replacement: string;
}

const SEARCH_MARKER = /^(?:[-<]{3,})\s*SEARCH\s*$/i;
const DIVIDER_MARKER = /^={3,}\s*$/;
const REPLACE_MARKER = /^(?:[+>]{3,})\s*REPLACE\s*$/i;

/**
 * Accept the documented Bump format plus conflict-style and mixed markers
 * emitted by some models. Every block must have an explicit closing REPLACE
 * marker so malformed protocol text can never be written into project source.
 */
export function parseSearchReplaceDiff(diff: string): SearchReplaceBlock[] {
  if (typeof diff !== 'string' || !diff.trim()) throw new Error('No valid SEARCH blocks found.');

  const lines = diff.replace(/\r\n?/g, '\n').split('\n');
  const blocks: SearchReplaceBlock[] = [];
  let index = 0;
  while (index < lines.length) {
    while (index < lines.length && !SEARCH_MARKER.test(lines[index].trim())) index += 1;
    if (index >= lines.length) break;
    index += 1;

    const search: string[] = [];
    while (index < lines.length && !DIVIDER_MARKER.test(lines[index].trim())) {
      if (SEARCH_MARKER.test(lines[index].trim())) throw new Error('Invalid diff block format: missing divider.');
      search.push(lines[index]);
      index += 1;
    }
    if (index >= lines.length) throw new Error('Invalid diff block format: missing divider.');
    index += 1;

    const replacement: string[] = [];
    while (index < lines.length && !REPLACE_MARKER.test(lines[index].trim())) {
      if (SEARCH_MARKER.test(lines[index].trim())) {
        throw new Error('Invalid diff block format: missing REPLACE marker.');
      }
      replacement.push(lines[index]);
      index += 1;
    }
    if (index >= lines.length) throw new Error('Invalid diff block format: missing REPLACE marker.');
    index += 1;

    const trimBoundaryLines = (content: string[]) => {
      const trimmed = [...content];
      if (trimmed[0]?.trim() === '') trimmed.shift();
      if (trimmed.at(-1)?.trim() === '') trimmed.pop();
      return trimmed.join('\n');
    };
    const searchContent = trimBoundaryLines(search);
    if (!searchContent) throw new Error('Invalid diff block format: SEARCH content is empty.');
    blocks.push({ search: searchContent, replacement: trimBoundaryLines(replacement) });
  }

  if (blocks.length === 0) throw new Error('No valid SEARCH blocks found.');
  return blocks;
}
