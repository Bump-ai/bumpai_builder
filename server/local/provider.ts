import { AIMessage, HumanMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages';
import type { RunnableConfig } from '@langchain/core/runnables';
import { isLocalMode } from './config.js';
import { builderPublishRequest } from '../../src/lib/builder/agent-permissions.js';

export function localProviderMode(): 'live' | 'fixture' {
  const mode = process.env.BUMP_LOCAL_LLM_MODE?.trim() || 'live';
  if (mode !== 'live' && mode !== 'fixture') throw new Error('BUMP_LOCAL_LLM_MODE must be live or fixture');
  return mode;
}

export function isDeterministicLocalProvider(): boolean {
  if (!isLocalMode()) return false;
  return localProviderMode() === 'fixture';
}

/** A selected user-key model must never be replaced by the fixture model. */
export function assertLocalModelExecution(model: { requiresUserKey: boolean }): void {
  if (isDeterministicLocalProvider() && model.requiresUserKey) {
    throw new Error('This local stack is in fixture mode. Restart it in live mode to use the selected AI model.');
  }
}

/** Confirm platform authorization without generating content or logging credentials. */
export async function assertLocalProviderCredentials(request: typeof fetch = fetch): Promise<void> {
  if (!isLocalMode() || isDeterministicLocalProvider()) return;
  const openAIKey = process.env.OPENAI_API_KEY?.trim();
  if (openAIKey) {
    let response: Response;
    try {
      response = await request('https://api.openai.com/v1/models/gpt-6.2-sol', {
        headers: { Authorization: `Bearer ${openAIKey}` },
        signal: AbortSignal.timeout(10000),
        redirect: 'error',
      });
    } catch {
      throw new Error('Could not verify the local OpenAI API key. Check your network connection and restart local development.');
    }
    await response.body?.cancel();
    if (!response.ok) throw new Error(`OpenAI rejected the local credential check (HTTP ${response.status}). Check model access and key permissions.`);
    return;
  }
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || !/^AIza[\w-]{35}$/.test(apiKey)) {
    throw new Error('Live local generation requires a valid BUMP_LOCAL_GEMINI_API_KEY in .local/env or the shell environment.');
  }
  let response: Response;
  try {
    response = await request('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', {
      headers: { 'x-goog-api-key': apiKey },
      signal: AbortSignal.timeout(10000),
      redirect: 'error',
    });
  } catch {
    // Provider/network error objects can contain request headers; never log them.
    throw new Error('Could not verify the local Gemini API key. Check your network connection and restart local development.');
  }
  await response.body?.cancel();
  if (!response.ok) {
    throw new Error(`Gemini rejected the local credential check (HTTP ${response.status}). Check BUMP_LOCAL_GEMINI_API_KEY, Gemini API permissions, and quota.`);
  }
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((part) => typeof part?.text === 'string' ? part.text : '').join('\n');
  return '';
}

function requestedTitle(prompt: string, previous: string): string {
  const quoted = prompt.match(/(?:title|heading|name|named|called)(?:\s+(?:to|is))?\s+["“']([^"”'\n]{1,100})["”']/i)?.[1];
  if (quoted) return quoted;
  const prior = previous.match(/const localTitle = ("(?:[^"\\]|\\.)*");/)?.[1];
  if (prior) { try { return JSON.parse(prior); } catch { /* use initial prompt */ } }
  return prompt.split('\n')[0].replace(/^(?:please\s+)?(?:build|create|make)\s+(?:me\s+)?(?:an?\s+)?/i, '').slice(0, 90) || 'My local app';
}

function localBrand(prompt: string, previous: string): { title: string; accent: string } {
  const colors: Record<string, string> = { blue: '#2563eb', green: '#15803d', red: '#dc2626', purple: '#7c3aed', orange: '#ea580c', pink: '#db2777' };
  const selected = Object.keys(colors).find((name) => new RegExp(`\\b${name}\\b`, 'i').test(prompt));
  const accent = selected ? colors[selected] : previous.match(/const localAccent = "([^"\n]+)";/)?.[1] || '#2563eb';
  return { title: requestedTitle(prompt, previous), accent };
}

export function generateLocalFavicon(prompt: string, previous: string): string {
  const { title, accent } = localBrand(prompt, previous);
  const escapeXml = (value: string) => value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[character]!);
  const initial = [...title.trim()][0]?.toUpperCase() || 'A';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="${escapeXml(accent)}"/><text x="16" y="23" text-anchor="middle" font-family="sans-serif" font-size="22" font-weight="700" fill="white">${escapeXml(initial)}</text></svg>`;
}

export const LOCAL_FIXTURE_ROUTES = "export const APP_ROUTES = ['/'] as const;\n";

export function generateLocalApp(prompt: string, previous: string): string {
  const revision = Number(previous.match(/const localRevision = (\d+);/)?.[1] || 0) + 1;
  const { title, accent } = localBrand(prompt, previous);
  return `import { useState } from 'react';
import { HashRouter, Route, Routes } from 'react-router-dom';
import { BuilderPreviewBridge } from './components/BuilderPreviewBridge';
import { APP_ROUTES } from './app-routes';

const localRevision = ${revision};
const localTitle = ${JSON.stringify(title)};
const localAccent = ${JSON.stringify(accent)};
const localRequest = ${JSON.stringify(prompt.split('\n')[0].slice(0, 300))};

function HomePage() {
  const [count, setCount] = useState(0);
  return <main style={{ minHeight: '100vh', padding: 'clamp(24px, 8vw, 96px)', background: '#f8fafc', color: '#0f172a', fontFamily: 'system-ui, sans-serif' }}>
    <div style={{ maxWidth: 860, margin: '0 auto' }}>
      <p style={{ color: localAccent, fontWeight: 700, letterSpacing: 2, textTransform: 'uppercase' }}>Built with Bump</p>
      <h1 style={{ fontSize: 'clamp(36px, 6vw, 68px)', lineHeight: 1.1, margin: '32px 0 24px' }}>{localTitle}</h1>
      <p style={{ fontSize: 20, lineHeight: 1.6, maxWidth: 640 }}>Your idea is ready to explore. Start with one small action and make it your own.</p>
      <button onClick={() => setCount(value => value + 1)} style={{ marginTop: 28, border: 0, borderRadius: 12, padding: '16px 26px', background: localAccent, color: 'white', fontSize: 18, cursor: 'pointer' }}>Try it · {count}</button>
      <section style={{ marginTop: 72, borderTop: '1px solid #cbd5e1', paddingTop: 24 }}><h2>Latest update</h2><p>{localRequest}</p><p data-testid="local-revision">Revision {localRevision}</p></section>
    </div>
  </main>;
}

export default function App() {
  return <HashRouter><BuilderPreviewBridge routes={APP_ROUTES} /><Routes><Route path="/" element={<HomePage />} /></Routes></HashRouter>;
}
`;
}

/** A deterministic model at the LangGraph boundary. Every tool still executes normally. */
export class LocalDeterministicModel {
  bindTools(tools: unknown) { void tools; return this; }

  async invoke(messages: BaseMessage[], config?: RunnableConfig): Promise<AIMessage> {
    if (!isDeterministicLocalProvider()) throw new Error('Deterministic provider is disabled');
    if (config?.signal?.aborted) throw new Error('AbortError');
    const userIndex = messages.findLastIndex((message) => message instanceof HumanMessage);
    const prompt = textOf(messages[userIndex]?.content);
    const results = messages.slice(userIndex + 1).filter((message) => message instanceof ToolMessage);
    const reply = (content: string, name?: string, args: Record<string, unknown> = {}) => new AIMessage({
      content,
      tool_calls: name ? [{ name, args, id: `local-tool-${results.length}`, type: 'tool_call' }] : [],
      usage_metadata: { input_tokens: 100, output_tokens: 100, total_tokens: 200 },
    });
    const command = prompt.split('\n', 1)[0].trim();
    const publish = builderPublishRequest(command);
    const resume = /^Resume approved Builder action ([a-f\d]{24})\.$/.exec(command);
    if (publish || resume) {
      if (!results.length) return resume ? reply('I’ll run the approved action.', 'resume_approved_action', { id: resume[1] }) : reply('I’ll check publishing permissions.', 'publish_current_project', publish);
      const output = textOf(results.at(-1)?.content);
      if (/Tool execution failed/.test(output)) return reply(output);
      return reply(output.includes('publishedUrl') ? 'The project was published.' : 'The approved action completed.');
    }
    if (['Enable Bump AI Database for this project.', 'Create a new project with Bump AI Database enabled.'].includes(command)) {
      if (!results.length) return reply('I’ll enable the project database.', 'setup_app_database', { provisionOnly: true });
      const result = textOf(results.at(-1)?.content);
      if (!/"success"\s*:\s*true/.test(result)) throw new Error(result);
      return reply('Database enabled. You can open it in More → Database.');
    }
    if (results.length === 0) return reply('I’ll inspect the current app, update its source, and verify the build.', 'read_file', { path: 'src/App.tsx' });
    if (results.length === 1) return reply('I’m applying your update to the app.', 'create_file', {
      path: 'src/App.tsx', content: generateLocalApp(prompt, textOf(results[0].content)),
    });
    const last = textOf(results.at(-1)?.content);
    if (/Tool execution failed|BUILD FAILURE|Compile Failed/.test(last)) throw new Error(last);
    // Follow-ups only change App.tsx. Rewriting public/favicon.svg on every
    // turn makes Vite legitimately full-reload instead of exercising HMR.
    if (/const localRevision = \d+;/.test(textOf(results[0].content))) {
      if (results.length === 2) return reply('I’m verifying the updated app.', 'build_project', { buildType: 'web' });
      return reply('Your update is ready. Build and runtime checks passed.');
    }
    if (results.length === 2) return reply('I’m keeping the fixture app’s route manifest in sync.', 'create_file', {
      path: 'src/app-routes.ts', content: LOCAL_FIXTURE_ROUTES,
    });
    if (results.length === 3) return reply('I’m adding the fixture app’s browser icon.', 'create_file', {
      path: 'public/favicon.svg', content: generateLocalFavicon(prompt, textOf(results[0].content)),
    });
    if (results.length === 4) return reply('I’m recording the fixture’s image decision before verification.', 'prepare_app_images', {
      slots: [], reason: 'The deterministic fixture uses no generated images.',
    });
    if (results.length === 5) return reply('The source is updated. I’m checking compilation and the running app.', 'build_project', { buildType: 'web' });
    return reply('Your app is ready. The source was updated and the real build and runtime checks passed.');
  }
}
