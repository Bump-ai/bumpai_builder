import assert from 'node:assert/strict';
import test from 'node:test';
import { load } from 'cheerio';
import { findImageSources, rewriteImageSources, type ImageSourceFile } from '../validation/imageSources.js';

const local = `/imported-assets/${'a'.repeat(64)}.png`;
const otherLocal = `/imported-assets/${'b'.repeat(64)}.webp`;
const inspect = (content: string, path = 'src/App.tsx') => {
  const file = { path, content };
  const references = findImageSources(file);
  return { file, references, urls: [...new Set(references.flatMap(reference => reference.urls))] };
};
const rewrite = (file: ImageSourceFile, replacements: Array<[string, string]>) => rewriteImageSources(file, findImageSources(file), new Map(replacements));

test('finds JSX and data literals, extensionless image fields and nested catalogue image variants', () => {
  const result = inspect(`
const cards = [{ image: 'https://cdn.example.test/cards/25', images: { small: 'https://cdn.example.test/small', large: '//cdn.example.test/large' } }];
const view = <img src="https://cdn.example.test/main.png" srcSet={'https://cdn.example.test/one.webp 1x, https://cdn.example.test/two.webp 2x'} />;
const art = 'https://cdn.example.test/art.jpg';
`);
  assert.deepEqual(result.urls, ['https://cdn.example.test/cards/25', 'https://cdn.example.test/small', '//cdn.example.test/large', 'https://cdn.example.test/main.png', 'https://cdn.example.test/one.webp', 'https://cdn.example.test/two.webp', 'https://cdn.example.test/art.jpg']);
  assert.equal(result.references[0].line, 2);
  assert.ok(result.references.every(reference => reference.file === 'src/App.tsx'));
  const json = inspect(JSON.stringify({ imageUrl: 'https://cdn.example.test/without-extension', title: 'https://cdn.example.test/text.png' }), 'public/cards.json');
  assert.deepEqual(json.urls, ['https://cdn.example.test/without-extension']);
});

test('does not rewrite comments, imports, links, API calls, scripts or video/audio resources', () => {
  const result = inspect(`
import asset from 'https://cdn.example.test/import.png';
export { default as asset } from 'https://cdn.example.test/export.png';
// image: 'https://cdn.example.test/comment.png'
/* <img src="https://cdn.example.test/block.png" /> */
const config = { apiUrl: 'https://api.example.test/endpoint.png', attributionUrl: 'https://cdn.example.test/credit.png', caption: 'https://cdn.example.test/text.png' };
fetch('https://api.example.test/data.png'); axios.get('https://api.example.test/other.png');
import('https://cdn.example.test/dynamic-import.png'); require('https://cdn.example.test/required.png');
const asset = transform('https://cdn.example.test/transformed.png');
const ui = <><a href="https://cdn.example.test/link.png" /><Link to={'https://cdn.example.test/route.png'} /><script src="https://cdn.example.test/javascript.png" /><video src="https://cdn.example.test/video" /><audio src="https://cdn.example.test/audio" /><source src="https://cdn.example.test/movie" /><img src="https://cdn.example.test/script.js" /></>;
type Literal = 'https://cdn.example.test/type.png';
`);
  assert.deepEqual(result.urls, []);
  assert.equal(rewriteImageSources(result.file, result.references, new Map()), result.file.content);
});

test('static useState/useRef initial values are eligible without treating URL builders or fetch as storage', () => {
  const result = inspect(`const [photo] = useState('https://cdn.example.test/state.png'); const ref = React.useRef('https://cdn.example.test/ref.png'); const source = buildUrl('https://cdn.example.test/base.png');`);
  assert.deepEqual(result.urls, ['https://cdn.example.test/state.png', 'https://cdn.example.test/ref.png']);
});

test('dynamic templates and concatenated URL bases remain unchanged, while complete static templates are rewritten', () => {
  const content = "const image = `https://cdn.example.test/${id}.png`; const source = 'https://cdn.example.test/base.png' + suffix; const css = `url(https://cdn.example.test/${id}.webp)`; const fixed = `https://cdn.example.test/fixed.png`;";
  const result = inspect(content);
  assert.deepEqual(result.urls, ['https://cdn.example.test/fixed.png']);
  const changed = rewrite(result.file, [['https://cdn.example.test/fixed.png', local]]);
  assert.ok(changed.includes('`https://cdn.example.test/${id}.png`'));
  assert.ok(changed.includes("'https://cdn.example.test/base.png' + suffix"));
  assert.ok(changed.includes(JSON.stringify(local)));
});

test('escaped JS/JSON URL literals rewrite their complete token without corrupting surrounding syntax', () => {
  const content = String.raw`const image = 'https:\/\/cdn.example.test\/card\u002Epng'; const unchanged = "a\\b";`;
  const result = inspect(content, 'src/cards.ts');
  assert.deepEqual(result.urls, ['https://cdn.example.test/card.png']);
  const changed = rewrite(result.file, [['https://cdn.example.test/card.png', local]]);
  assert.ok(changed.includes(`const image = ${JSON.stringify(local)}`));
  assert.ok(changed.includes(String.raw`const unchanged = "a\\b"`));
  assert.deepEqual(findImageSources({ ...result.file, content: changed }).flatMap(reference => reference.urls), [local]);
});

test('JSX style URLs and image-set values are replaced without altering other style content', () => {
  const result = inspect(`const ui = <div style={{ backgroundImage: 'linear-gradient(red, blue), url("https://cdn.example.test/bg")', maskImage: 'image-set("https://cdn.example.test/mask.png" 1x, url(https://cdn.example.test/mask-2.png) 2x)' }} />;`);
  assert.deepEqual(result.urls, ['https://cdn.example.test/bg', 'https://cdn.example.test/mask.png', 'https://cdn.example.test/mask-2.png']);
  const changed = rewrite(result.file, result.urls.map(url => [url, local]));
  assert.ok(changed.includes('linear-gradient(red, blue)'));
  assert.equal(findImageSources({ ...result.file, content: changed }).flatMap(reference => reference.urls).filter(url => url.startsWith('http')).length, 0);
});

test('CSS uses parsed declarations and excludes @import, font-face, comments and string content', () => {
  const result = inspect(`
@import url('https://fonts.googleapis.com/css2?family=Inter');
@font-face { font-family: Example; src: url('https://fonts.example.test/extensionless') format('woff2'); }
/* background: url(https://cdn.example.test/comment.png); */
.hero { background: linear-gradient(red, blue), url("https://cdn.example.test/hero"); }
.gallery { background-image: image-set("https://cdn.example.test/one.png" 1x, url('https://cdn.example.test/two.png') 2x); }
.text::after { content: "https://cdn.example.test/quoted.png"; }
.font { --font: url(https://cdn.example.test/font.woff2); }
`, 'src/index.css');
  assert.deepEqual(result.urls, ['https://cdn.example.test/hero', 'https://cdn.example.test/one.png', 'https://cdn.example.test/two.png']);
  const changed = rewrite(result.file, result.urls.map(url => [url, local]));
  assert.ok(changed.includes("@import url('https://fonts.googleapis.com/css2?family=Inter')"));
  assert.ok(changed.includes("src: url('https://fonts.example.test/extensionless')"));
  assert.ok(changed.includes('linear-gradient(red, blue)'));
});

test('CSS escaped URLs and parentheses are decoded for import and replaced at exact token spans', () => {
  const result = inspect(String.raw`.a { background: url("https\3a //cdn.example.test/a\2e png"); mask-image: url(https://cdn.example.test/shape\(1\).png); }`, 'src/style.css');
  assert.deepEqual(result.urls, ['https://cdn.example.test/a.png', 'https://cdn.example.test/shape(1).png']);
  const changed = rewrite(result.file, result.urls.map(url => [url, local]));
  assert.deepEqual(findImageSources({ ...result.file, content: changed }).flatMap(reference => reference.urls), [local, local]);
});

test('HTML inspects real image tags, picture source sets, video posters, inline/block styles and SVG image href', () => {
  const html = `<!doctype html><html><head><style>.hero { background:url('https://cdn.example.test/css.png') }</style></head><body>
<!-- <img src="https://cdn.example.test/comment.png"> -->
<script>const fake = '<img src="https://cdn.example.test/script.png">';</script>
<a href="https://cdn.example.test/link.png">Link</a><link href="https://fonts.example.test/font.png">
<img src=https://cdn.example.test/plain.png srcset="https://cdn.example.test/one.png 1x, https://cdn.example.test/two.png 2x">
<picture><source srcset="https://cdn.example.test/picture.webp 1x"></picture>
<video src="https://cdn.example.test/movie" poster="https://cdn.example.test/poster"><source src="https://cdn.example.test/video-source"></video>
<div style="background: url(&quot;https://cdn.example.test/inline?x=1&amp;y=2&quot;); color: red"></div>
<svg><image href="https://cdn.example.test/raster"></image></svg>
</body></html>`;
  const result = inspect(html, 'index.html');
  assert.deepEqual(result.urls, ['https://cdn.example.test/css.png', 'https://cdn.example.test/plain.png', 'https://cdn.example.test/one.png', 'https://cdn.example.test/two.png', 'https://cdn.example.test/picture.webp', 'https://cdn.example.test/poster', 'https://cdn.example.test/inline?x=1&y=2', 'https://cdn.example.test/raster']);
  const changed = rewrite(result.file, result.urls.map(url => [url, local]));
  const $ = load(changed);
  assert.equal($('img').attr('src'), local);
  assert.equal($('img').attr('srcset'), `${local} 1x, ${local} 2x`);
  assert.equal($('div').attr('style'), `background: url("${local}"); color: red`);
  assert.equal($('video').attr('src'), 'https://cdn.example.test/movie');
  assert.equal($('video').attr('poster'), local);
  assert.ok($('script').text().includes('https://cdn.example.test/script.png'));
  assert.equal($('image').attr('href'), local);
});

test('HTML and JSX decode ampersands, numeric/named entities and safely re-encode remaining candidates', () => {
  const html = `<img srcset="https://cdn.example.test/a?x=1&amp;y=2 1x, https://cdn.example.test/b?x=3&amp;y=4 2x">`;
  const result = inspect(html, 'index.html');
  const changed = rewrite(result.file, [['https://cdn.example.test/a?x=1&y=2', local]]);
  assert.equal(load(changed)('img').attr('srcset'), `${local} 1x, https://cdn.example.test/b?x=3&y=4 2x`);
  assert.ok(changed.includes('&amp;y=4'));
  const jsx = inspect(`const ui = <img src="https:&#47;&#47;cdn.example.test/card?x=1&amp;y=2" />;`);
  assert.deepEqual(jsx.urls, ['https://cdn.example.test/card?x=1&y=2']);
  const updated = rewrite(jsx.file, [[jsx.urls[0], local]]);
  assert.ok(updated.includes(`src="${local}"`));
});

test('URL prefixes are never partially rewritten when a longer candidate has no verified replacement', () => {
  const first = 'https://cdn.example.test/card.png';
  const longer = `${first}?variant=large`;
  const result = inspect(`const ui = <img srcSet={'${first} 1x, ${longer} 2x'} />;`);
  const changed = rewrite(result.file, [[first, local]]);
  assert.ok(changed.includes(`${local} 1x, ${longer} 2x`));
  const complete = rewrite(result.file, [[first, local], [longer, otherLocal]]);
  assert.ok(complete.includes(`${local} 1x, ${otherLocal} 2x`));
});

test('srcset commas inside URLs are preserved; no-space URL commas remain one browser URL token', () => {
  const result = inspect(`<img srcset="https://cdn.example.test/a?crop=1,2,3 1x, https://cdn.example.test/b.png 2x">`, 'index.html');
  assert.deepEqual(result.urls, ['https://cdn.example.test/a?crop=1,2,3', 'https://cdn.example.test/b.png']);
  const adjacent = inspect(`<img srcset="https://cdn.example.test/a.png,https://cdn.example.test/b.png">`, 'index.html');
  assert.deepEqual(adjacent.urls, ['https://cdn.example.test/a.png,https://cdn.example.test/b.png']);
});

test('already imported hashes are checked, rewritten idempotently and never matched as path prefixes', () => {
  const result = inspect(`const ui = <><img src="${local}" /><img src="${local}-not-a-file" /><img src="/ordinary-local.png" /></>;`);
  assert.deepEqual(result.urls, [local]);
  assert.equal(rewrite(result.file, [[local, local]]), result.file.content);
  const changed = rewrite(result.file, [[local, otherLocal]]);
  assert.ok(changed.includes(`src="${otherLocal}"`));
  assert.ok(changed.includes(`src="${local}-not-a-file"`));
});

test('syntax and invalid rewrite ranges fail explicitly instead of silently skipping source verification', () => {
  assert.throws(() => inspect('const image = "unterminated', 'src/broken.ts'), /could not parse src\/broken.ts/);
  assert.throws(() => inspect('.hero { background: url("broken); }', 'src/broken.css'), /Unclosed string/);
  const result = inspect('const image = "https://cdn.example.test/a.png";');
  assert.throws(() => rewriteImageSources(result.file, [...result.references, ...result.references], new Map()), /overlapping or invalid/);
});
