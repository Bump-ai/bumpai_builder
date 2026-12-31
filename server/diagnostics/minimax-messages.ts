/**
 * Manual live diagnostic for MiniMax M2.7 via Anthropic-compatible endpoint (Go service).
 * Endpoint: https://opencode.ai/zen/go/v1/messages
 * Run: npx tsx server/diagnostics/minimax-messages.ts
 * Stops on first failure.
 *
 * NOTE: MiniMax M2.7 on Go service uses Anthropic message format.
 * This test uses raw fetch to ensure correct request formatting.
 */

import 'dotenv/config';

if (process.env.BUMP_RUN_LIVE_PROVIDER_DIAGNOSTIC !== 'true') {
  throw new Error('Paid live diagnostic: explicitly set BUMP_RUN_LIVE_PROVIDER_DIAGNOSTIC=true to run.');
}
const API_KEY = process.env.OPENCODE_API_KEY?.trim() || '';
if (!API_KEY) throw new Error('OPENCODE_API_KEY is required for this manual diagnostic.');
const MODEL_NAME = 'minimax-m2.7';
const API_URL = 'https://opencode.ai/zen/go/v1/messages';

interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

interface TextBlock {
  type: 'text';
  text: string;
}

interface ToolUseBlock {
  type: 'tool_use';
  id: string;
  name: string;
  input: Record<string, unknown>;
}

type ContentBlock = TextBlock | ToolUseBlock;

async function callAnthropicAPI(
  messages: Array<{ role: string; content: string | Array<{ type: string; text?: string; tool_use_id?: string; content?: string }> }>,
  tools: Array<{ name: string; description: string; input_schema: Record<string, unknown> }>,
  streaming: boolean
): Promise<{ content: ContentBlock[]; tool_calls?: ToolCall[] }> {
  const body: Record<string, unknown> = {
    model: MODEL_NAME,
    max_tokens: 1024,
    messages,
  };

  if (tools.length > 0) {
    body.tools = tools;
  }

  if (streaming) {
    body.stream = true;
  }

  const response = await fetch(API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`HTTP ${response.status}: ${errorText.substring(0, 500)}`);
  }

  if (streaming) {
    return parseStreamingResponse(response);
  }

  const data = await response.json();
  return { content: data.content || [] };
}

async function parseStreamingResponse(response: Response): Promise<{ content: ContentBlock[] }> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('No response body');

  const decoder = new TextDecoder();
  let buffer = '';
  const contentBlocks: ContentBlock[] = [];
  let currentBlock: Partial<ContentBlock> & { text?: string } = {};

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const line of lines) {
      if (line.startsWith('data: ')) {
        const data = line.slice(6);
        if (data === '[DONE]') continue;

        try {
          const event = JSON.parse(data);
          if (event.type === 'content_block_start') {
            currentBlock = event.content_block || {};
          } else if (event.type === 'content_block_delta') {
            if (event.delta?.text) {
              currentBlock.text = (currentBlock.text || '') + event.delta.text;
            }
          } else if (event.type === 'content_block_stop') {
            if (currentBlock.type) {
              contentBlocks.push(currentBlock as ContentBlock);
            }
            currentBlock = {};
          } else if (event.type === 'message_delta' && event.delta?.content) {
            contentBlocks.push(...event.delta.content);
          }
        } catch {
          // Skip malformed JSON
        }
      }
    }
  }

  if (currentBlock.type) {
    contentBlocks.push(currentBlock as ContentBlock);
  }

  return { content: contentBlocks };
}

const tools = [
  {
    name: 'get_current_time',
    description: 'Get the current date and time.',
    input_schema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'get_weather',
    description: 'Get weather for a city.',
    input_schema: {
      type: 'object',
      properties: { city: { type: 'string' } },
      required: ['city'],
    },
  },
];

const toolHandlers: Record<string, (input: Record<string, unknown>) => string> = {
  get_current_time: () => JSON.stringify({ time: new Date().toISOString() }),
  get_weather: ({ city }) => JSON.stringify({ city, temp: 22 }),
};

async function runAgent(prompt: string, streaming: boolean, maxRounds: number = 10): Promise<string> {
  console.log(`  Using Anthropic endpoint: ${API_URL}`);

  let messages: Array<{ role: string; content: string | Array<{ type: string; text?: string; tool_use_id?: string; content?: string }> }> = [
    { role: 'user', content: prompt },
  ];

  for (let round = 1; round <= maxRounds; round++) {
    console.log(`\n[ROUND ${round}] LLM call (${streaming ? 'streaming' : 'non-streaming'}) with ${messages.length} messages`);

    const result = await callAnthropicAPI(messages, tools, streaming);

    const textBlocks: TextBlock[] = result.content.filter((b): b is TextBlock => b.type === 'text');
    const toolUseBlocks: ToolUseBlock[] = result.content.filter((b): b is ToolUseBlock => b.type === 'tool_use');

    if (toolUseBlocks.length > 0) {
      console.log(`[ROUND ${round}] Tool calls:`, toolUseBlocks.map((t) => t.name));

      const toolResults: Array<{ type: 'tool_result'; tool_use_id: string; content: string }> = [];
      for (const toolUse of toolUseBlocks) {
        const handler = toolHandlers[toolUse.name];
        if (!handler) {
          toolResults.push({ type: 'tool_result', tool_use_id: toolUse.id, content: `Tool "${toolUse.name}" not found` });
          continue;
        }
        const output = handler(toolUse.input);
        toolResults.push({ type: 'tool_result', tool_use_id: toolUse.id, content: output });
        console.log(`[ROUND ${round}] ${toolUse.name}: ${output.substring(0, 80)}`);
      }

      messages.push({
        role: 'assistant',
        content: result.content.map((b) => {
          if (b.type === 'tool_use') {
            return { type: 'tool_use', id: (b as ToolUseBlock).id, name: (b as ToolUseBlock).name, input: (b as ToolUseBlock).input };
          }
          return { type: 'text', text: (b as TextBlock).text || '' };
        }),
      });
      messages.push({ role: 'user', content: toolResults });
      continue;
    }

    const text = textBlocks.map((b) => b.text).join('');
    console.log(`[ROUND ${round}] Response: ${text.substring(0, 200)}`);
    return text;
  }
  throw new Error('Max rounds reached');
}

async function main() {
  console.log('MiniMax M2.7 Anthropic API Test (Go Service)');
  console.log(`Model: ${MODEL_NAME}`);
  console.log(`Endpoint: ${API_URL}`);
  console.log('API key loaded: yes');
  console.log('');

  const tests = [
    ['Simple text', 'Say hello in 3 words.'],
    ['Single tool call', 'What time is it? Use get_current_time.'],
    ['Tool call + follow-up', "What's the weather in Tokyo? Use get_weather."],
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

main().catch((e) => {
  console.error('Fatal:', e);
  process.exit(1);
});
