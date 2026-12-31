import ts from 'typescript';
import postcss, { type AtRule, type Container, type Document } from 'postcss';
import { load } from 'cheerio';

export interface ImageSourceFile { path: string; content: string }
export interface ImageSourceReference {
  file: string;
  line: number;
  start: number;
  end: number;
  value: string;
  urls: string[];
  quoted: boolean;
  htmlEncoded?: boolean;
}
interface UrlToken { start: number; end: number; url: string }
const IMAGE_EXTENSION = /\.(?:avif|gif|ico|jpe?g|png|svg|webp)(?:[?#].*)?$/i;
const NON_IMAGE_EXTENSION = /\.(?:[cm]?js|css|html?|json|pdf|mp4|m4v|mov|webm|mp3|ogg|wav|woff2?|ttf|otf)(?:[?#].*)?$/i;
const IMAGE_FIELD = /^(?:src|srcset|poster|img|image|images|imageurl|imageurls|photo|photos|photourl|picture|thumbnail|thumbnailurl|avatar|avatarurl|logo|logourl|cover|coverimage|coverurl|heroimage|background|backgroundimage|small|large)$/i;
const NON_IMAGE_FIELD = /^(?:href|to|link|linkurl|sourceurl|attribution|attributionurl|action|formaction|endpoint|api|apiurl|apiendpoint|script|scripturl|scriptsrc|video|videourl|videosrc|audio|audiourl|audiosrc|download|downloadurl|title|alt|description|caption)$/i;
const LOCAL_IMAGE = /^\/imported-assets\/[a-f0-9]{64}\.(?:png|jpg|webp|gif|avif)$/i;
const supportedImageUrl = (value: string) => /^(?:https?:)?\/\//i.test(value) || LOCAL_IMAGE.test(value) || value.startsWith('/generated-assets/');

/** Follow srcset's URL/descriptor boundaries; commas inside a URL are valid. */
function plainUrlTokens(value: string): UrlToken[] {
  const tokens: UrlToken[] = [];
  let cursor = 0;
  while (cursor < value.length) {
    while (/[\s,]/.test(value[cursor] || '') && cursor < value.length) cursor++;
    const start = cursor;
    while (cursor < value.length && !/\s/.test(value[cursor])) cursor++;
    let end = cursor;
    while (end > start && value[end - 1] === ',') end--;
    const url = value.slice(start, end);
    if (supportedImageUrl(url)) tokens.push({ start, end, url });
    if (end < cursor) continue;
    while (cursor < value.length && value[cursor] !== ',') cursor++;
  }
  return tokens;
}

function decodeCss(value: string): string {
  return value.replace(/\\(?:([a-f\d]{1,6})(?:\r\n|[\t\n\r\f ])?|\r\n|[\n\r\f]|(.))/gi, (_match, hex: string | undefined, escaped: string | undefined) => {
    if (!hex) return escaped || '';
    const code = parseInt(hex, 16);
    return !code || code > 0x10ffff || code >= 0xd800 && code <= 0xdfff ? '\uFFFD' : String.fromCodePoint(code);
  });
}

/** Tokenize CSS values without treating quoted content or font sources as images. */
function cssUrlTokens(value: string): UrlToken[] {
  const tokens: UrlToken[] = [];
  const functions: string[] = [];
  const skipSpace = (offset: number) => {
    while (offset < value.length) {
      if (/\s/.test(value[offset])) offset++;
      else if (value.startsWith('/*', offset)) {
        const end = value.indexOf('*/', offset + 2);
        offset = end < 0 ? value.length : end + 2;
      } else break;
    }
    return offset;
  };
  const stringEnd = (offset: number) => {
    const quote = value[offset++];
    while (offset < value.length && value[offset] !== quote) {
      if (value[offset] === '\\') offset++;
      offset++;
    }
    return offset;
  };
  const add = (start: number, end: number) => {
    const url = decodeCss(value.slice(start, end));
    if (supportedImageUrl(url)) tokens.push({ start, end, url });
  };
  for (let cursor = 0; cursor < value.length;) {
    cursor = skipSpace(cursor);
    const character = value[cursor];
    if (!character) break;
    if (character === '"' || character === "'") {
      const end = stringEnd(cursor);
      if (['image-set', '-webkit-image-set'].includes(functions.at(-1) || '')) add(cursor + 1, end);
      cursor = end + 1;
    } else if (/[a-z_-]/i.test(character)) {
      const identifier = value.slice(cursor).match(/^[a-z_-][a-z\d_-]*/i)![0];
      const after = skipSpace(cursor + identifier.length);
      if (value[after] !== '(') { cursor += identifier.length; continue; }
      const name = identifier.toLowerCase();
      if (name !== 'url') { functions.push(name); cursor = after + 1; continue; }
      const start = skipSpace(after + 1);
      if (value[start] === '"' || value[start] === "'") {
        const end = stringEnd(start);
        add(start + 1, end);
        cursor = skipSpace(end + 1);
      } else {
        let end = start;
        while (end < value.length && value[end] !== ')') { if (value[end] === '\\') end++; end++; }
        add(start, start + value.slice(start, end).trimEnd().length);
        cursor = end;
      }
      if (value[cursor] === ')') cursor++;
    } else {
      if (character === '(') functions.push('');
      if (character === ')') functions.pop();
      cursor++;
    }
  }
  return tokens;
}

function valueTokens(value: string): UrlToken[] {
  return /^\s*(?:(?:https?:)?\/\/|\/(?:imported|generated)-assets\/)/i.test(value) ? plainUrlTokens(value) : cssUrlTokens(value);
}
function urlsIn(value: string, imageContext: boolean): string[] {
  return [...new Set(valueTokens(value).map(token => token.url)
    .filter(url => !NON_IMAGE_EXTENSION.test(url) && (imageContext || IMAGE_EXTENSION.test(url) || LOCAL_IMAGE.test(url))))];
}
function fieldName(node: ts.Node | undefined): string {
  if (!node) return '';
  if (ts.isIdentifier(node) || ts.isStringLiteral(node)) return node.text.replace(/[_-]/g, '');
  if (ts.isJsxNamespacedName(node)) return `${node.namespace.text}${node.name.text}`;
  if (ts.isPropertyAccessExpression(node)) return fieldName(node.name);
  return '';
}
function jsxAttribute(node: ts.Node): ts.JsxAttribute | undefined {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (ts.isJsxAttribute(parent)) return parent;
    if (ts.isJsxElement(parent) || ts.isJsxSelfClosingElement(parent) || ts.isStatement(parent)) break;
  }
  return undefined;
}
function ignoredLiteral(node: ts.Node, source: ts.SourceFile): boolean {
  const attribute = jsxAttribute(node);
  if (attribute) {
    const tag = attribute.parent.parent.tagName.getText(source).toLowerCase();
    const name = fieldName(attribute.name).toLowerCase();
    if (['script', 'iframe', 'audio', 'video', 'source', 'embed', 'object'].includes(tag) && name === 'src') return true;
    if (NON_IMAGE_FIELD.test(name) && !(tag === 'image' && ['href', 'xlinkhref'].includes(name))) return true;
  }
  for (let parent = node.parent; parent; parent = parent.parent) {
    const storageCall = ts.isCallExpression(parent) && (/^(?:useState|useRef)$/.test(parent.expression.getText(source)) || /^React\.(?:useState|useRef)$/.test(parent.expression.getText(source)));
    if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) || ts.isCallExpression(parent) && !storageCall || ts.isNewExpression(parent) ||
        ts.isTemplateExpression(parent) || ts.isLiteralTypeNode(parent) ||
        ts.isBinaryExpression(parent) && [ts.SyntaxKind.PlusToken, ts.SyntaxKind.PlusEqualsToken].includes(parent.operatorToken.kind)) return true;
    if (ts.isPropertyAssignment(parent) || ts.isVariableDeclaration(parent)) {
      if (parent.name === node || NON_IMAGE_FIELD.test(fieldName(parent.name))) return true;
      break;
    }
    if (ts.isStatement(parent) || ts.isJsxAttribute(parent)) break;
  }
  return false;
}
function inImageContext(node: ts.Node): boolean {
  const attribute = jsxAttribute(node);
  if (attribute?.parent.parent.tagName.getText().toLowerCase() === 'image' && /^(?:href|xlinkhref)$/i.test(fieldName(attribute.name))) return true;
  for (let parent = node.parent, depth = 0; parent && depth < 5; parent = parent.parent, depth++) {
    if ((ts.isJsxAttribute(parent) || ts.isPropertyAssignment(parent) || ts.isVariableDeclaration(parent)) && IMAGE_FIELD.test(fieldName(parent.name))) return true;
    if (ts.isBinaryExpression(parent) && IMAGE_FIELD.test(fieldName(parent.left))) return true;
  }
  return false;
}
function decodeHtml(value: string): string {
  return load(`<i data-value="${value.replaceAll('"', '&quot;')}"></i>`)('i').attr('data-value') || '';
}

/** Inspect static image references only; computed URLs remain runtime-checked. */
export function findImageSources(file: ImageSourceFile): ImageSourceReference[] {
  const references: ImageSourceReference[] = [];
  const add = (start: number, end: number, value: string, quoted: boolean, imageContext: boolean, htmlEncoded = false, explicitUrls?: string[]) => {
    const urls = explicitUrls || urlsIn(value, imageContext);
    if (!urls.length) return;
    references.push({ file: file.path, line: file.content.slice(0, start).split('\n').length, start, end, value, urls, quoted, htmlEncoded });
  };
  const cssReferences = (content: string, base = 0): ImageSourceReference[] => {
    const found: ImageSourceReference[] = [];
    const css = postcss.parse(content, { from: file.path });
    css.walkDecls(declaration => {
      if (/^(?:src|font(?:-.+)?)$/i.test(declaration.prop)) return;
      for (let parent: Container | Document | undefined = declaration.parent; parent; parent = parent.parent) if (parent.type === 'atrule' && (parent as AtRule).name.toLowerCase() === 'font-face') return;
      const raw = declaration.raws.value?.raw ?? declaration.value;
      const start = declaration.source?.start?.offset;
      if (start === undefined) throw new Error(`Image inspection cannot locate a CSS declaration in ${file.path}.`);
      const valueStart = start + declaration.prop.length + (declaration.raws.between || ':').length;
      if (content.slice(valueStart, valueStart + raw.length) !== raw) throw new Error(`Image inspection cannot map a CSS declaration in ${file.path}.`);
      const urls = cssUrlTokens(raw).map(token => token.url).filter(url => !NON_IMAGE_EXTENSION.test(url));
      if (urls.length) found.push({ file: file.path, line: file.content.slice(0, base + valueStart).split('\n').length,
        start: base + valueStart, end: base + valueStart + raw.length, value: raw, urls: [...new Set(urls)], quoted: false });
    });
    return found;
  };
  if (/\.(?:[cm]?[jt]sx?|json)$/i.test(file.path)) {
    const kind = /\.json$/i.test(file.path) ? ts.ScriptKind.JSON : /\.[jt]sx$/i.test(file.path) ? ts.ScriptKind.TSX : /\.[cm]?js$/i.test(file.path) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
    const source = ts.createSourceFile(file.path, file.content, ts.ScriptTarget.Latest, true, kind);
    const diagnostics = (source as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics;
    if (diagnostics?.length) throw new Error(`Image inspection could not parse ${file.path}: ${ts.flattenDiagnosticMessageText(diagnostics[0].messageText, ' ')}`);
    const visit = (node: ts.Node) => {
      if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && (node.text.startsWith('/generated-assets/') || !ignoredLiteral(node, source))) {
        const htmlAttribute = ts.isJsxAttribute(node.parent);
        const value = htmlAttribute ? decodeHtml(node.text) : node.text;
        add(node.getStart(source) + (htmlAttribute ? 1 : 0), node.end - (htmlAttribute ? 1 : 0), value, !htmlAttribute,
          inImageContext(node) || /\b(?:url|image-set)\s*\(/i.test(value), htmlAttribute);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  } else if (/\.css$/i.test(file.path)) {
    references.push(...cssReferences(file.content));
  } else if (/\.html?$/i.test(file.path)) {
    const $ = load(file.content, { sourceCodeLocationInfo: true });
    $('*').each((_index, element) => {
      if (element.type !== 'tag' && element.type !== 'script' && element.type !== 'style') return;
      const location = element.sourceCodeLocation as typeof element.sourceCodeLocation & { attrs?: Record<string, { startOffset: number; endOffset: number }> };
      if (!location) return;
      const tag = element.name.toLowerCase();
      for (const [name, value] of Object.entries(element.attribs)) {
        const imageAttribute = tag === 'img' && ['src', 'srcset'].includes(name) || tag === 'source' && name === 'srcset' && element.parent?.type === 'tag' && element.parent.name === 'picture' ||
          tag === 'video' && name === 'poster' || tag === 'image' && ['href', 'xlink:href'].includes(name);
        if (!imageAttribute && name !== 'style') continue;
        const attribute = location.attrs?.[name];
        if (!attribute) throw new Error(`Image inspection cannot locate HTML attribute ${name} in ${file.path}.`);
        const original = file.content.slice(attribute.startOffset, attribute.endOffset);
        const match = /^[^=]+\s*=\s*(?:(["'])([\s\S]*)\1|([^\s>]+))$/.exec(original);
        if (!match) throw new Error(`Image inspection cannot parse HTML attribute ${name} in ${file.path}.`);
        const raw = match[2] ?? match[3];
        const start = attribute.startOffset + original.indexOf('=') + 1 + original.slice(original.indexOf('=') + 1).search(/\S/) + (match[1] ? 1 : 0);
        const urls = name === 'style' ? [...new Set(cssReferences(value).flatMap(ref => ref.urls))] : undefined;
        add(start, start + raw.length, value, false, true, true, urls);
      }
      if (tag === 'style' && location.startTag && location.endTag) {
        const start = location.startTag.endOffset;
        references.push(...cssReferences(file.content.slice(start, location.endTag.startOffset), start));
      }
    });
  }
  return references.sort((a, b) => a.start - b.start);
}

function htmlValue(value: string): string {
  return value.replace(/[&"'<>\s]/g, character => ({ '&': '&amp;', '"': '&quot;', "'": '&#39;', '<': '&lt;', '>': '&gt;' }[character] || `&#${character.charCodeAt(0)};`));
}

export function rewriteImageSources(file: ImageSourceFile, references: ImageSourceReference[], replacements: ReadonlyMap<string, string>): string {
  let content = file.content;
  let previousStart = content.length;
  for (const ref of [...references].sort((a, b) => b.start - a.start)) {
    if (ref.file !== file.path || ref.start < 0 || ref.end > previousStart || ref.end < ref.start) throw new Error(`Image rewrite received overlapping or invalid source ranges for ${file.path}.`);
    previousStart = ref.start;
    let value = ref.value;
    for (const token of valueTokens(ref.value).sort((a, b) => b.start - a.start)) {
      const replacement = ref.urls.includes(token.url) ? replacements.get(token.url) : undefined;
      if (replacement) value = value.slice(0, token.start) + replacement + value.slice(token.end);
    }
    if (value !== ref.value) {
      const replacement = ref.quoted ? JSON.stringify(value) : ref.htmlEncoded ? htmlValue(value) : value;
      content = content.slice(0, ref.start) + replacement + content.slice(ref.end);
    }
  }
  return content;
}
