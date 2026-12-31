/**
 * Manual live diagnostic for Qwen3.6 Plus via OpenCode Go's Messages endpoint.
 * Endpoint: https://opencode.ai/zen/go/v1/messages
 * Run: npx tsx server/diagnostics/qwen-tools.ts
 * Stops on first failure.
 */

import { ChatAnthropic } from '@langchain/anthropic';
import { DynamicStructuredTool } from '@langchain/core/tools';
import { z } from 'zod';
import { HumanMessage, ToolMessage, BaseMessage } from '@langchain/core/messages';
import 'dotenv/config';

if (process.env.BUMP_RUN_LIVE_PROVIDER_DIAGNOSTIC !== 'true') {
  throw new Error('Paid live diagnostic: explicitly set BUMP_RUN_LIVE_PROVIDER_DIAGNOSTIC=true to run.');
}
const API_KEY = process.env.OPENCODE_API_KEY?.trim() || '';
if (!API_KEY) throw new Error('OPENCODE_API_KEY is required for this manual diagnostic.');
const MODEL_NAME = 'qwen3.6-plus';
const PROVIDER_ROOT = 'https://opencode.ai/zen/go';

function createTool(name: string, description: string, schema: z.ZodObject<any>, handler: (input: any) => Promise<string>): DynamicStructuredTool {
  return new DynamicStructuredTool({ name, description, schema, func: handler });
}

const getTimeTool = createTool('get_current_time', 'Get the current date and time.', z.object({}), async () => JSON.stringify({ time: new Date().toISOString() }));
const getWeatherTool = createTool('get_weather', 'Get weather for a city.', z.object({ city: z.string() }), async ({ city }) => JSON.stringify({ city, temp: 22 }));

const tools = [getTimeTool, getWeatherTool];

async function runAgent(prompt: string, streaming: boolean, maxRounds: number = 10): Promise<string> {
  console.log(`  Using Anthropic-compatible Messages endpoint`);

  const model = new ChatAnthropic({
    model: MODEL_NAME,
    apiKey: API_KEY,
    anthropicApiUrl: PROVIDER_ROOT,
    streaming,
    temperature: 1.0,
  });

  const modelWithTools = model.bindTools(tools);
  const toolMap = new Map<string, DynamicStructuredTool>();
  for (const t of tools) toolMap.set(t.name, t);

  let messages: BaseMessage[] = [new HumanMessage(prompt)];

  for (let round = 1; round <= maxRounds; round++) {
    console.log(`\n[ROUND ${round}] LLM call (${streaming ? 'streaming' : 'non-streaming'}) with ${messages.length} messages`);

    const response = await modelWithTools.invoke(messages);
    messages = [...messages, response];

    if (response.tool_calls?.length) {
      console.log(`[ROUND ${round}] Tool calls:`, response.tool_calls.map((t: any) => t.name));

      const toolMessages: ToolMessage[] = [];
      for (const tc of response.tool_calls) {
        const toolInstance = toolMap.get(tc.name) as any;
        if (!toolInstance) {
          toolMessages.push(new ToolMessage({ content: `Tool "${tc.name}" not found`, tool_call_id: tc.id!, name: tc.name }));
          continue;
        }
        const result = await toolInstance.invoke(tc.args);
        toolMessages.push(new ToolMessage({ content: result as string, tool_call_id: tc.id!, name: tc.name }));
        console.log(`[ROUND ${round}] ${tc.name}: ${(result as string).substring(0, 80)}`);
      }
      messages = [...messages, ...toolMessages];
      continue;
    }

    const text = typeof response.content === 'string' ? response.content : JSON.stringify(response.content);
    console.log(`[ROUND ${round}] Response: ${text.substring(0, 200)}`);
    return text;
  }
  throw new Error('Max rounds reached');
}

async function main() {
  console.log('Qwen3.6 Plus Tool Call & Streaming Test (Go Service)');
  console.log(`Model: ${MODEL_NAME}`);
  console.log(`Endpoint: ${PROVIDER_ROOT}/v1/messages`);
  console.log('API key loaded: yes');
  console.log('');

  const tests = [
    ['Simple text', 'Say hello in 3 words.'],
    ['Single tool call', 'What time is it? Use get_current_time.'],
    ['Tool call + follow-up', 'What\'s the weather in Tokyo? Use get_weather.'],
  ];

  for (const streaming of [false, true]) {
    console.log(`\n${'='.repeat(60)}`);
    console.log(`${streaming ? 'STREAMING' : 'NON-STREAMING'}`);
    console.log('='.repeat(60));

    for (const [name, prompt] of tests) {
      console.log(`\nTEST: ${name}`);
      console.log(`PROMPT: "${prompt}"`);

      try {
        await runAgent(prompt, streaming);
        console.log(`\nPASSED: ${name} (${streaming ? 'streaming' : 'non-streaming'})`);
      } catch (e: any) {
        console.error(`\nFAILED: ${name} (${streaming ? 'streaming' : 'non-streaming'})`);
        console.error(`Error: ${e.message}`);
        process.exit(1);
      }
    }
  }

  console.log('\nAll tests passed!');
  process.exit(0);
}

main().catch(e => { console.error('Fatal:', e); process.exit(1); });
