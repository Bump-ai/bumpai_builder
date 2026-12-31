/**
 * Manual native DeepSeek BYOK smoke test.
 * Run: npx tsx server/tests/deepseek-native-smoke.ts
 */

import assert from 'node:assert/strict';
import 'dotenv/config';
import { HumanMessage, ToolMessage } from '@langchain/core/messages';
import { DynamicStructuredTool } from '@langchain/core/tools';
import { z } from 'zod';
import { KimiChatOpenAICompletions } from '../services/KimiChatOpenAICompletions.js';

const apiKey = process.env.DEEPSEEK_API_KEY;
if (!apiKey) throw new Error('DEEPSEEK_API_KEY is missing from .env');

const models = ['deepseek-flash', 'deepseek-v4-pro'];
const echoTool = new DynamicStructuredTool({
  name: 'echo_text',
  description: 'Echo text exactly as supplied.',
  schema: z.object({ text: z.string() }),
  func: async ({ text }) => text,
});

async function main() {
  for (const modelName of models) {
    const model = new KimiChatOpenAICompletions({
    model: modelName,
    apiKey,
    configuration: { baseURL: 'https://api.deepseek.com' },
    modelKwargs: { thinking: { type: 'disabled' } },
    streaming: true,
    temperature: 1.0,
    });

    const hello = await model.invoke([new HumanMessage('Reply with exactly: hello')]);
    assert.match(String(hello.content).toLowerCase(), /hello/);

    const withTools = model.bindTools([echoTool], { tool_choice: 'required' });
    const requested = await withTools.invoke([
      new HumanMessage('Use echo_text once with the text deepseek-tool-ok.'),
    ]);
    const call = requested.tool_calls?.[0];
    assert.equal(call?.name, 'echo_text');
    assert.equal(call?.args?.text, 'deepseek-tool-ok');

    const result = await (echoTool as any).invoke(call.args);
    const completed = await withTools.invoke([
      new HumanMessage('Use echo_text once with the text deepseek-tool-ok.'),
      requested,
      new ToolMessage({
        content: String(result),
        tool_call_id: call.id ?? 'deepseek-tool-call',
        name: call.name,
      }),
    ], { tool_choice: 'none' });
    assert.match(String(completed.content), /deepseek-tool-ok/i);
    console.log(`[PASS] ${modelName}: hello, streaming adapter, tool call, and tool-result continuation`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
