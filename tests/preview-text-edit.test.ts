import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { text } from "node:stream/consumers";
import test from "node:test";
import { findPreviewTextEdit, parsePreviewTextEdit, planPreviewTextEdits, previewTextChanges } from "../server/services/PreviewTextEdit";
import { previewInteractionsHtml } from "../server/agent/preview-interactions-html";
import { parsePreviewAnchor, previewChatContext, previewPageKey, readPreviewMessage } from "../src/lib/builder/preview-interactions";
import { normalizeHistory } from "../src/lib/builder/wire-normalizer";

const edit = { before: "Hello & welcome", after: 'New {text} <safe> "quoted"', tag: "h1", files: [] };
const agent = (files: Record<string, string>) => async <T>(endpoint: string, body: unknown) => {
  if (endpoint === "tree") return { files: Object.keys(files).map(path => ({ path, type: "file" })) } as T;
  return { content: files[(body as { path: string }).path] } as T;
};

test("inline editing replaces only matched text and escapes source syntax", async () => {
  const original = "const Hero = () => <h1>Hello &amp; welcome</h1>;";
  const result = await findPreviewTextEdit(agent({ "src/Hero.tsx": original }), edit);
  assert.deepEqual(result, {
    path: "src/Hero.tsx",
    expectedContent: original,
    content: 'const Hero = () => <h1>{"New {text} \\u003csafe> \\"quoted\\""}</h1>;',
  });
  const html = "<html><body><h1>Hello &amp; welcome</h1></body></html>";
  const [change] = previewTextChanges("index.html", html, edit);
  assert.equal(html.slice(0, change.start) + change.replacement + html.slice(change.end),
    '<html><body><h1>New {text} &lt;safe&gt; "quoted"</h1></body></html>');
});

test("inline editing declines ambiguous and unmatched source", async () => {
  const heading = "export const Heading = () => <h1>Hello &amp; welcome</h1>;";
  const files = { "src/Old.tsx": heading, "src/Current.tsx": heading };
  assert.equal(await findPreviewTextEdit(agent(files), edit), null);
  assert.equal((await findPreviewTextEdit(agent(files), { ...edit, files: ["src/Current.tsx"] }))?.path, "src/Current.tsx");
  assert.equal(await findPreviewTextEdit(agent({ "src/data.ts": "export const greeting={title:'Hello & welcome'}" }), edit), null);
  assert.deepEqual(parsePreviewTextEdit({ ...edit, files: ["../private.ts", "src/Hero.tsx", "node_modules/example/src/Hero.tsx"] })?.files, ["src/Hero.tsx"]);
});

test("a visual edit batch matches original spans and supports a single-use local text constant", async () => {
  const original = 'const title = "Alpha"; const Page = () => <><h1>{title}</h1><p>Beta</p></>;';
  const files = agent({ "src/Page.tsx": original });
  const heading = { before: "Alpha", after: "Beta", tag: "h1", files: [] };
  const [result] = await planPreviewTextEdits(files, [heading, { before: "Beta", after: "Alpha", tag: "p", files: [] }]) ?? [];
  assert.equal(result?.content, 'const title = "Beta"; const Page = () => <><h1>{title}</h1><p>{"Alpha"}</p></>;');
  assert.equal(await planPreviewTextEdits(files, [heading, { ...heading, after: "Gamma" }]), null);
  assert.equal(await findPreviewTextEdit(agent({ "src/Page.tsx": original + ' console.log(title);' }), heading), null);
});

test("preview bridge injection handles split tags and Unicode without replacing application markup", async () => {
  const bytes = Buffer.from("<!doctype html><html><head><title>Café</title></HEAD><body>Ready</body></html>");
  const transformed = Readable.from([...bytes].map(byte => Buffer.from([byte]))).pipe(previewInteractionsHtml());
  assert.equal(await text(transformed),
    '<!doctype html><html><head><title>Café</title><script defer src="/__bump_preview_interactions.js"></script></HEAD><body>Ready</body></html>');
});

test("preview feedback accepts bounded coordinates and excludes private URL parameters from chat", () => {
  assert.equal(parsePreviewAnchor({ x: Infinity, y: 2, rx: 0, ry: 0, selector: "#hero" }), null);
  assert.equal(previewPageKey("/?token=secret#/about?access_token=other"), "/about");
  const context = previewChatContext({
    elements: [{ tag: "h1", selector: "#hero", text: "Homepage", files: [] }],
    drawing: null,
  }, "/?token=secret#/about?access_token=other");
  assert.match(context.prompt, /\/about/);
  assert.doesNotMatch(context.prompt, /secret|access_token/);
});

test("saved preview messages separate readable chat from the original Builder context", () => {
  const element = { tag: "input", selector: "#footer input", text: "", files: ["src/Footer.tsx"] };
  const anchor = { selector: element.selector, x: 1, y: 2, rx: 0.25, ry: 0.5 };
  const createdAt = "2026-11-25T00:00:00Z";
  const { prompt, files } = previewChatContext({
    elements: [element],
    drawing: { count: 2, redo: 0, image: "data:image/png;base64,AA==", targets: [element] },
    textEdits: [{ element, before: "Email", after: "Your lovely email address" }],
    commentThread: { id: "thread", authorId: "user", text: "Rename this", createdAt, route: "/", anchor, resolved: false, replies: [] },
  }, "/");
  const text = 'Change the heading.\n\nThis should say "Your lovely email address".';
  const [saved] = normalizeHistory([{ role: "human", content: text + "\n\n" + prompt, files }]);
  const display = readPreviewMessage(saved.text);
  assert.equal(display?.text, text);
  assert.equal(display?.suffix, prompt);
  assert.match(display.suffix, /candidateSourceFiles[\s\S]*src\/Footer.tsx/);
  assert.match(display.suffix, /"replacementText": "Your lovely email address"/);
  assert.deepEqual(display.context.elements.map(item => item.tag), ["input"]);
  assert.deepEqual(display.context.drawing, { count: 2 });
  assert.deepEqual(display.context.commentThread, { text: "Rename this" });
  assert.equal(display.attachmentNames[0], "preview-annotation.png");
  assert.equal(saved.files?.[0].url, files[0].url);
});

test("preview display handles context-only messages and leaves ordinary or malformed text alone", () => {
  const { prompt } = previewChatContext({
    elements: [{ tag: "input", selector: "#email", text: "", files: [] }], drawing: null,
  }, "/");
  assert.equal(readPreviewMessage(prompt)?.text, "");
  assert.equal(readPreviewMessage("A regular message."), null);
  assert.equal(readPreviewMessage("Example:\n\n" + prompt + "\nKeep this sentence."), null);
  assert.equal(readPreviewMessage(prompt.slice(0, -1)), null);
});

