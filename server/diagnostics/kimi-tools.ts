/**
 * Manual live diagnostic for Kimi K2.6 tool call fix.
 * Run: npx tsx server/diagnostics/kimi-tools.ts
 * Stops on first failure.
 */

import { KimiChatOpenAICompletions } from '../services/KimiChatOpenAICompletions.js';
import { DynamicStructuredTool } from '@langchain/core/tools';
import { z } from 'zod';
import { HumanMessage, ToolMessage, BaseMessage } from '@langchain/core/messages';
import 'dotenv/config';

if (process.env.BUMP_RUN_LIVE_PROVIDER_DIAGNOSTIC !== 'true') {
  throw new Error('Paid live diagnostic: explicitly set BUMP_RUN_LIVE_PROVIDER_DIAGNOSTIC=true to run.');
}
const API_KEY = process.env.OPENCODE_API_KEY?.trim() || '';
if (!API_KEY) throw new Error('OPENCODE_API_KEY is required for this manual diagnostic.');

function createTool(name: string, description: string, schema: z.ZodObject<any>, handler: (input: any) => Promise<string>): DynamicStructuredTool {
  return new DynamicStructuredTool({ name, description, schema, func: handler });
}

const getTimeTool = createTool('get_current_time', 'Get the current date and time.', z.object({}), async () => JSON.stringify({ time: new Date().toISOString() }));
const getWeatherTool = createTool('get_weather', 'Get weather for a city.', z.object({ city: z.string() }), async ({ city }) => JSON.stringify({ city, temp: 22 }));

const tools = [getTimeTool, getWeatherTool];

const MODEL = 'glm-5.1'; // or 'kimi-k2.6'

const model = new KimiChatOpenAICompletions({
  model: MODEL,
  apiKey: API_KEY,
  configuration: { baseURL: 'https://opencode.ai/zen/go/v1' },
  streaming: true,
  temperature: 1.0,
});

const modelWithTools = model.bindTools(tools);
const toolMap = new Map<string, DynamicStructuredTool>();
for (const t of tools) toolMap.set(t.name, t);

async function runAgent(prompt: string, maxRounds: number = 10): Promise<string> {
  let messages: BaseMessage[] = [new HumanMessage(prompt)];

  for (let round = 1; round <= maxRounds; round++) {
    console.log(`\n[ROUND ${round}] 🧠 LLM call with ${messages.length} messages`);

    const response = await modelWithTools.invoke(messages);
    messages = [...messages, response];

    if (response.tool_calls?.length) {
      console.log(`[ROUND ${round}] 🧠 Tool calls:`, response.tool_calls.map((t: any) => t.name));
      console.log(`[ROUND ${round}] 🧠 reasoning_content captured: ${!!response.additional_kwargs?.reasoning_content}`);

      const toolMessages: ToolMessage[] = [];
      for (const tc of response.tool_calls) {
        const toolInstance = toolMap.get(tc.name) as any;
        if (!toolInstance) {
          toolMessages.push(new ToolMessage({ content: `Tool "${tc.name}" not found`, tool_call_id: tc.id!, name: tc.name }));
          continue;
        }
        const result = await toolInstance.invoke(tc.args);
        toolMessages.push(new ToolMessage({ content: result as string, tool_call_id: tc.id!, name: tc.name }));
        console.log(`[ROUND ${round}] 🛠️ ${tc.name}: ${(result as string).substring(0, 80)}`);
      }
      messages = [...messages, ...toolMessages];
      continue;
    }

    const text = typeof response.content === 'string' ? response.content : JSON.stringify(response.content);
    console.log(`[ROUND ${round}] ✅ Response: ${text.substring(0, 200)}`);
    return text;
  }
  throw new Error('Max rounds reached');
}

async function main() {
  console.log('🚀 Kimi K2.6 Tool Call Test');
  console.log(`📡 Endpoint: https://opencode.ai/zen/go/v1`);
  console.log('🔑 API key loaded: yes');
  console.log('');

  const tests = [
    ['Simple text', 'Say hello in 3 words.'],
    ['Single tool call', 'What time is it? Use get_current_time.'],
    ['Tool call + follow-up (BUG TRIGGER)', 'What\'s the weather in Tokyo? Use get_weather.'],
  ];

  for (const [name, prompt] of tests) {
    console.log(`\n${'='.repeat(60)}`);
    console.log(`TEST: ${name}`);
    console.log(`PROMPT: "${prompt}"`);
    console.log('='.repeat(60));

    try {
      await runAgent(prompt);
      console.log(`\n✅ PASSED: ${name}`);
    } catch (e: any) {
      console.error(`\n❌ FAILED: ${name}`);
      console.error(`Error: ${e.message}`);
      if (e.message?.includes('reasoning_content')) {
        console.error('💡 Kimi K2.6 reasoning_content bug confirmed!');
      }
      process.exit(1);
    }
  }

  console.log('\n✅ All tests passed!');
  process.exit(0);
}

main().catch(e => { console.error('Fatal:', e); process.exit(1); });
