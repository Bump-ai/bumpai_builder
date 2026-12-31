import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

const root = process.cwd();

test('chat paste preserves image attachments but inserts copied preview text as plain text', async () => {
  const [source, chatPanel, messageBubble] = await Promise.all([
    readFile(path.join(root, 'src/components/builder/chat/prompt-input.tsx'), 'utf8'),
    readFile(path.join(root, 'src/components/builder/chat/chat-panel.tsx'), 'utf8'),
    readFile(path.join(root, 'src/components/builder/chat/message-bubble.tsx'), 'utf8'),
  ]);

  assert.match(source, /if \(dropped\.length\)[\s\S]*?void stage\(dropped\);[\s\S]*?return;/);
  assert.match(source, /clipboardData\.getData\("text\/plain"\)/);
  assert.match(source, /e\.preventDefault\(\);[\s\S]*?insertPlainText/);
  assert.match(source, /document\.createTextNode\(line\)/);
  assert.doesNotMatch(source, /clipboardData\.getData\(["']text\/html["']\)/);
  assert.match(source, /select-text whitespace-pre-wrap/);

  assert.match(chatPanel, /window\.getSelection\(\)\?\.toString\(\)/);
  assert.match(chatPanel, /clipboardData\.setData\("text\/plain", selectedText\)/);
  assert.match(chatPanel, /cursor-text select-text overflow-y-auto/);
  assert.match(messageBubble, /cursor-text select-text rounded-2xl/);
  assert.match(messageBubble, /isUser && "selection:bg-white\/35 selection:text-white"/);
});

test('builder model and key controls stay compact while Build remains fully labelled', async () => {
  const [compactTrigger, modelSelector, keySelector, modeSelector, promptInput] = await Promise.all([
    readFile(path.join(root, 'src/components/builder/chat/compact-selector-trigger.tsx'), 'utf8'),
    readFile(path.join(root, 'src/components/builder/chat/model-selector.tsx'), 'utf8'),
    readFile(path.join(root, 'src/components/builder/chat/unified-key-selector.tsx'), 'utf8'),
    readFile(path.join(root, 'src/components/builder/chat/mode-selector.tsx'), 'utf8'),
    readFile(path.join(root, 'src/components/builder/chat/prompt-input.tsx'), 'utf8'),
  ]);

  assert.match(compactTrigger, /group\/selector/);
  assert.match(compactTrigger, /max-w-0[\s\S]*?sm:group-hover\/selector:max-w-36/);
  assert.match(modelSelector, /icon=\{<Bot \/>\}/);
  assert.match(modelSelector, /Current model/);
  assert.match(modelSelector, /activeMobileGroup/);
  assert.match(modelSelector, /All model providers/);
  assert.match(modelSelector, /className="hidden sm:block"/);
  assert.match(keySelector, /icon=\{<KeyRound \/>\}/);
  assert.match(keySelector, /Current key/);
  assert.match(keySelector, /Uses Bump AI&apos;s key · no setup/);
  assert.match(keySelector, /whitespace-normal/);
  assert.match(modeSelector, /min-w-16 shrink-0[\s\S]*?whitespace-nowrap/);
  assert.match(modeSelector, /<span>\{current\.label\}<\/span>/);
  assert.match(promptInput, /"overflow-visible"/);
});
