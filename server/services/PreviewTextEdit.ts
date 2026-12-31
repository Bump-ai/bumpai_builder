import ts from 'typescript';
import { load } from 'cheerio';
import { editablePath } from '../agent/live-project.js';

export interface PreviewTextEdit {
  before: string;
  after: string;
  tag: string;
  files: string[];
}

const copyFields = /^(?:ariaLabel|alt|body|button|caption|content|description|eyebrow|heading|headline|label|name|placeholder|subheading|subtitle|summary|text|title)$/i;
const sourceFile = /(?:^|\/)(?:src|app|pages|components|routes)\/.+\.[cm]?[jt]sx?$|^(?:index\.html|(?:App|main|index)\.[jt]sx?)$/i;
const normalized = (text: string) => text.replace(/\s+/gu, ' ').trim();
const decode = (text: string) => text.includes('&') ? load('<textarea>' + text.replaceAll('<', '&lt;') + '</textarea>')('textarea').text() : text;
const quote = (text: string) => JSON.stringify(text).replaceAll('<', '\\u003c');

export function parsePreviewTextEdit(raw: unknown): PreviewTextEdit | null {
  if (!raw || typeof raw !== 'object') return null;
  const { before, after, tag, files } = raw as Partial<PreviewTextEdit>;
  if (typeof before !== 'string' || typeof after !== 'string' || !before.trim() ||
    before.length > 1500 || after.length > 1500 || after.includes('\0') ||
    typeof tag !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(tag) || !Array.isArray(files)) return null;
  return { before, after, tag, files: files.filter((file) => editablePath(file) && sourceFile.test(file)).slice(0, 10) };
}

type Change = { start: number; end: number; replacement: string; targeted: boolean };
export function previewTextChanges(path: string, content: string, edit: PreviewTextEdit): Change[] {
  const before = normalized(edit.before);
  const changes: Change[] = [];
  if (path === 'index.html') {
    const $ = load(content, { xml: { xmlMode: false, withStartIndices: true, withEndIndices: true } });
    $(edit.tag).each((_, node) => {
      if (!('children' in node)) return;
      const children = node.children.filter(child => child.type === 'text' && child.data.trim());
      if (children.length !== 1) return;
      const [child] = children;
      if (child.type !== 'text') return;
      if (child.startIndex == null || child.endIndex == null || normalized(child.data) !== before) return;
      changes.push({ start: child.startIndex, end: child.endIndex + 1,
        replacement: (child.data.match(/^\s*/)?.[0] || '') + edit.after.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') + (child.data.match(/\s*$/)?.[0] || ''),
        targeted: true });
    });
    return changes;
  }

  const source = ts.createSourceFile(path, content, ts.ScriptTarget.Latest, true,
    /\.tsx$/i.test(path) ? ts.ScriptKind.TSX : /\.[cm]?ts$/i.test(path) ? ts.ScriptKind.TS : ts.ScriptKind.JSX);
  const constants = new Map<string, ts.StringLiteralLike>();
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const) ||
        statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) continue;
    for (const { name, initializer } of statement.declarationList.declarations) {
      if (ts.isIdentifier(name) && initializer && ts.isStringLiteralLike(initializer)) constants.set(name.text, initializer);
    }
  }
  const identifierUses = new Map<string, number>();
  function countConstants(node: ts.Node) {
    if (ts.isIdentifier(node) && constants.has(node.text)) identifierUses.set(node.text, (identifierUses.get(node.text) ?? 0) + 1);
    ts.forEachChild(node, countConstants);
  }
  if (constants.size) countConstants(source);
  const add = (node: ts.Node, replacement: string, targeted: boolean) => {
    changes.push({ start: ts.isJsxText(node) ? node.pos : node.getStart(source), end: node.end, replacement, targeted });
  };
  function visit(node: ts.Node) {
    if (ts.isJsxElement(node)) {
      const tag = node.openingElement.tagName.getText(source);
      // JSX component names can render the target HTML tag indirectly.
      if (tag === edit.tag || /^[A-Z]/.test(tag)) {
        for (const child of node.children) {
          if (ts.isJsxText(child) && normalized(decode(child.text)) === before) {
            const leading = child.text.match(/^[ \t]+(?=\S)/)?.[0] ? ' ' : '';
            const trailing = child.text.match(/\S[ \t]+$/) ? ' ' : '';
            add(child, '{' + quote(leading + edit.after + trailing) + '}', tag === edit.tag);
          }
          if (ts.isJsxExpression(child) && child.expression && ts.isStringLiteralLike(child.expression) &&
            normalized(child.expression.text) === before) add(child.expression, quote(edit.after), tag === edit.tag);
          if (ts.isJsxExpression(child) && child.expression && ts.isIdentifier(child.expression) && identifierUses.get(child.expression.text) === 2) {
            const initializer = constants.get(child.expression.text);
            if (initializer && normalized(initializer.text) === before) add(initializer, quote(edit.after), tag === edit.tag);
          }
        }
      }
    }
    if (ts.isStringLiteralLike(node) && normalized(node.text) === before && ts.isPropertyAssignment(node.parent) &&
      node.parent.initializer === node && copyFields.test(node.parent.name.getText(source).replace(/^['"]|['"]$/g, ''))) {
      add(node, quote(edit.after), false);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return changes;
}

interface SourceNode { path: string; type: string; children?: SourceNode[] }
type AgentPost = <T>(endpoint: string, body: unknown) => Promise<T>;
async function findPreviewTextMatch(post: AgentPost, edit: PreviewTextEdit) {
  const { files } = await post<{ files: SourceNode[] }>('tree', { path: '.' });
  const paths: string[] = [];
  function list(nodes: SourceNode[]) {
    for (const node of nodes) {
      if (node.children) list(node.children);
      else if (node.type === 'file' && editablePath(node.path) && sourceFile.test(node.path)) paths.push(node.path);
    }
  }
  list(files);
  const hinted = paths.filter(path => edit.files.includes(path));
  async function search(candidates: string[]) {
    const matches: { path: string; expectedContent: string; change: Change }[] = [];
    for (let i = 0; i < candidates.length; i += 8) {
      const results = await Promise.all(candidates.slice(i, i + 8).map(async (path) => {
        const { content } = await post<{ content: string }>('read', { path });
        if (typeof content !== 'string' || Buffer.byteLength(content) > 1024 * 1024) throw new Error('Source file is unavailable');
        return previewTextChanges(path, content, edit).map(change => ({ path, expectedContent: content, change }));
      }));
      matches.push(...results.flat());
    }
    return matches;
  }
  let matches = await search(hinted);
  if (!matches.length && paths.length <= 90) {
    matches = await search(paths.filter(path => !hinted.includes(path)));
    if (!matches.some(match => match.change.targeted)) return null;
  }
  return matches.length === 1 ? matches[0] : null;
}

export async function planPreviewTextEdits(post: AgentPost, edits: PreviewTextEdit[]) {
  const files = new Map<string, { expectedContent: string; changes: (Change & { index: number })[] }>();
  const reads = new Map<string, Promise<unknown>>();
  const read: AgentPost = async <T>(endpoint: string, body: unknown) => {
    const path = (body as { path: string }).path;
    const key = endpoint + ':' + path;
    if (!reads.has(key)) reads.set(key, post(endpoint, body));
    return await reads.get(key) as T;
  };
  for (const [index, edit] of edits.entries()) {
    const found = await findPreviewTextMatch(read, edit);
    if (!found) return null;
    const file = files.get(found.path) ?? { expectedContent: found.expectedContent, changes: [] };
    const { change } = found;
    if (file.changes.some(current => change.start < current.end && change.end > current.start)) return null;
    file.changes.push({ ...change, index });
    files.set(found.path, file);
  }
  return [...files].map(([path, { expectedContent, changes }]) => {
    const content = changes.sort((a, b) => b.start - a.start).reduce((source, change) =>
      source.slice(0, change.start) + change.replacement + source.slice(change.end), expectedContent);
    return { path, expectedContent, content, indices: changes.map(change => change.index) };
  });
}

export async function findPreviewTextEdit(post: AgentPost, edit: PreviewTextEdit) {
  const [match] = await planPreviewTextEdits(post, [edit]) ?? [];
  if (!match) return null;
  const { path, expectedContent, content } = match;
  return { path, expectedContent, content };
}

