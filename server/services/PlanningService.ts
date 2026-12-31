import { recordPlanningUsage } from './planningUsage.js';
import { createOpenAIBuilderModel, geminiThinkingConfig, openCodeChatReasoning } from './builderReasoning.js';
import { normalizeReasoningEffort } from '../../src/lib/builder/reasoning-effort.js';
import { BuilderGeminiModel } from './BuilderGeminiModel.js';
import { assertLocalModelExecution, isDeterministicLocalProvider } from '../local/provider.js';
import { ChatOpenAI } from '@langchain/openai';
import { ChatAnthropic } from '@langchain/anthropic';
import { KimiChatOpenAICompletions } from './KimiChatOpenAICompletions.js';
import { getModelConfig } from '../config/llm_models.js';
import type { IPlanningQuestion } from '../models/ProjectMetadata.mongoose.js';
import { providerBrokerRoute } from './credentials/CredentialBrokerClient.js';
import { openCodeClientOptions } from './OpenCodeClientOptions.js';

import { validateAppImageSlots, type AppImageSlot } from './AppImagePlan.js';
import { needsPlanIntroQuestion, planIntroGreeting, planVagueBuildReply, planningAcknowledgement, visiblePlanReply } from '../../src/lib/builder/planning-copy.js';
import { explicitlyRequestsSupabase } from './supabase/generation-policy.js';

const APP_AUTH_PLANNING_GUIDANCE = 'When the creator requests app-user accounts or private pages, plan Bump-managed authentication through setup_app_auth. It returns provider availability and integration instructions for email/password, Google and Bump AI. Do not add accounts by default or invent working sessions. Bump AI Database authorizes native app sessions through PostgreSQL RLS; use setup_app_database and its returned instructions for saved records. Infer each table’s read/write audience from the app workflow: personal ownership, shared signed-in community, or deliberately public content. Build uses plan_app_database_access before migrations and tests intended sharing as well as denied access; unsupported sharing must be reported rather than silently made private.';
const SUPABASE_PLANNING_GUIDANCE = 'The creator explicitly selected Supabase. Plan data and visitor accounts with setup_supabase_data and setup_supabase_auth once the project is connected. Use the project’s verified RLS rules for persistent data and verify both permitted and denied access.';

const APP_DESIGN_PLANNING_GUIDANCE = 'Preserve the user’s explicit style, brand, reference, and requested functionality. Default to a minimal interface with one clear primary action or purpose per screen, a small number of necessary visible regions, generous whitespace, a restrained neutral palette with one accent color, and one readable type family. Keep necessary data-rich screens useful and scannable; simplification must not remove important information, controls, routes, or interaction states. Choose a composition archetype around the actual workflow, a restrained surface and border strategy, and conventions to avoid. A signature element, landing page, overview dashboard, statistic strip, card grid, decorative panel, or badge is not required. Use progressive disclosure for secondary settings, advanced filters, and infrequent actions while keeping the primary workflow directly accessible. Reuse consistent structures across related screens. Add imagery or effects only for a content or interaction purpose.';

const APP_IMAGE_PLANNING_GUIDANCE = 'Plan only images that serve the requested app. Zero generated images is valid. Preserve supplied uploads and exact catalog originals; identify fictional products separately from real inventory. Describe intended image slots in the plan without generating pixels. The approved plan will supply a structured zero-to-eight image decision for Build.';

export interface PlanningResult {
  questions: IPlanningQuestion[];
  plan: string;
}

export type VisualAssetSpec = AppImageSlot;

export interface VisualAssetPlan {
  needsImages: boolean;
  reason: string;
  assets: VisualAssetSpec[];
}

export type PlanConversationDecision =
  | { kind: 'intro'; reply: string }
  | { kind: 'questions'; reply: string; questions: IPlanningQuestion[] }
  | { kind: 'conversation'; reply: string };

function contentText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value.map((part) => {
      if (typeof part === 'string') return part;
      if (part && typeof part === 'object' && 'text' in part) return String((part as { text?: unknown }).text ?? '');
      return '';
    }).join('');
  }
  return '';
}

function parseJson<T>(text: string): T | null {
  let cleaned = text.trim();
  if (cleaned.startsWith('```') && cleaned.endsWith('```')) {
    const firstLineEnd = cleaned.indexOf('\n');
    if (firstLineEnd >= 0) cleaned = cleaned.slice(firstLineEnd + 1, -3).trim();
  }
  try { return JSON.parse(cleaned) as T; } catch { /* try the first JSON object */ }
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(cleaned.slice(start, end + 1)) as T; } catch { return null; }
}

function embeddedPlanToolCall(text: string): { name: string; args: Record<string, unknown> } | null {
  const marker = '<|tool_call|>';
  const start = text.indexOf(marker);
  if (start < 0) return null;
  const body = text.slice(start + marker.length).split(marker, 1)[0];
  const parsed = parseJson<{ name?: unknown; arguments?: unknown; args?: unknown }>(body);
  if (parsed?.name !== 'ask_project_type' && parsed?.name !== 'ask_planning_questions') return null;
  const rawArgs = parsed.arguments ?? parsed.args;
  const args = typeof rawArgs === 'string' ? parseJson<Record<string, unknown>>(rawArgs) : rawArgs;
  return { name: parsed.name, args: args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {} };
}

function occasionallyAskColor(prompt: string): boolean {
  // Keep fallback questions stable across reconnects while varying the optional
  // visual prompt between different app ideas.
  const normalized = prompt.trim().toLowerCase();
  let hash = 0;
  for (const character of normalized) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return hash % 3 === 0;
}

function colorQuestion(): IPlanningQuestion {
  return {
    id: 'color-palette',
    question: 'Do you have a preferred color palette or brand mood? (Optional)',
    options: [
      { id: 'warm', label: 'Warm and energetic', description: 'Friendly reds, oranges, yellows, or other lively accents.' },
      { id: 'cool', label: 'Cool and focused', description: 'Blues, greens, purples, or a calm technology-oriented feel.' },
      { id: 'neutral', label: 'Neutral and understated', description: 'A restrained base with one deliberate accent color.' },
      { id: 'custom', label: 'I have a palette in mind', description: 'Share colors, hex codes, or a visual reference.' },
    ],
    allowCustom: true,
  };
}

function fallbackQuestions(prompt: string): IPlanningQuestion[] {
  const subject = prompt.trim().replace(/\s+/g, ' ').slice(0, 72) || 'this application';
  const questions: IPlanningQuestion[] = [
    {
      id: 'scope',
      question: `What should the first version of ${subject} include?`,
      options: [
        { id: 'focused', label: 'A focused MVP', description: 'One polished primary flow with only the essentials.' },
        { id: 'multi-page', label: 'Several complete pages', description: 'A fuller site with separate routes for the main areas.' },
        { id: 'custom', label: 'Something else', description: 'Describe the exact scope you have in mind.' },
      ],
      allowCustom: true,
    },
    {
      id: 'composition',
      question: 'Which structure best supports what people need to do?',
      options: [
        { id: 'task-first', label: 'Task-first', description: 'Lead with the primary action or tool and keep supporting content secondary.' },
        { id: 'editorial', label: 'Editorial', description: 'Use narrative pacing, expressive typography, and strong image-to-text relationships.' },
        { id: 'exploratory', label: 'Exploratory', description: 'Center browsing, filtering, comparing, or discovering content.' },
        { id: 'custom', label: 'A specific structure', description: 'Describe a layout, reference, or interaction pattern to build around.' },
      ],
      allowCustom: true,
    },
    {
      id: 'pages',
      question: 'How many pages should the first version include?',
      options: [
        { id: 'single', label: 'One focused page', description: 'A polished single-page experience with clear sections and one primary flow.' },
        { id: 'few-pages', label: 'A few dedicated pages', description: 'A home page plus focused pages for the most important sections.' },
        { id: 'full-site', label: 'A complete multi-page site', description: 'Separate, SEO-friendly routes for the main areas of the product or site.' },
      ],
      allowCustom: true,
    },
    {
      id: 'content',
      question: 'What content or data should the experience use?',
      options: [
        { id: 'realistic-demo', label: 'Realistic demo content', description: 'Use believable content and mock data to make the app feel complete.' },
        { id: 'user-content', label: 'User-provided content', description: 'Design around content users will add or manage.' },
        { id: 'custom', label: 'Something specific', description: 'Tell us what content or data matters.' },
      ],
      allowCustom: true,
    },
  ];
  if (occasionallyAskColor(prompt)) questions.splice(2, 0, colorQuestion());
  return questions;
}

function fallbackPlan(prompt: string, answers: Record<string, string>): string {
  const scope = answers.scope || 'a focused first version';
  const composition = answers.composition || answers['visual-direction'] || 'a project-specific composition based on the primary user journey';
  const palette = answers['color-palette'];
  const visual = palette ? `${composition} using ${palette}` : composition;
  const pages = answers.pages || 'a focused set of pages for the main user journey';
  const content = answers.content || 'realistic content that demonstrates the main flow';
  const plan = `# Implementation plan

## 1. Product goal
Build **${prompt.trim() || 'the requested web app'}** as ${scope}, with the requested functionality working from start to finish.

## 2. Information architecture
- Page strategy: ${pages}.
- Choose an entry route that serves the primary task. A working app can open directly into its workspace; add a landing page only when the request or user journey calls for one.
- Keep main navigation compact, with dedicated routes for the requested destinations and a clear active state.
- Use progressive disclosure for secondary controls without hiding essential information or frequent actions.

## 3. Focused visual system
${APP_DESIGN_PLANNING_GUIDANCE}
- Composition archetype: ${visual}.
- Surface strategy: group content with whitespace, typography, alignment, and simple dividers. Use containment only when it helps the task.
- Boundary policy: keep default borders thin and low-contrast; avoid nested boxes, stacked effects, and individually boxed header controls.
- Avoided conventions: omit filler sections, unrequested statistics, decorative badges, repeated helper labels, and competing primary actions.
- Use semantic color and spacing tokens consistently, preserving any explicit palette or visual reference.

### Image sources
- Keep supplied and catalog originals tied to the correct item, subject, and variant, with their source and attribution information.
- Decide on zero to eight new images for actual app slots. Preserve real inventory originals; fictional sample products can use distinct generated images.
- Verify required images before calling the app ready. If an original cannot be recovered, identify the missing asset instead of substituting a different image.
- Images supplied later by users or an API show an honest unavailable state if loading fails, while retaining the item's identity and useful content.

## 4. Content and data
- Use ${content}.
- Keep repeated content in structured data. Prefer a clear list or table when it supports scanning and comparison; use cards only when separate containment helps.
- Provide meaningful labels, validation messages, and calls to action. Show helper text where people need it rather than repeating it everywhere.

## 5. Interaction details
- Make the primary journey work end to end with clear feedback after meaningful actions.
- Include hover, focus, pressed, disabled, and keyboard states for interactive controls.
- Provide loading, empty, error, and success states and purposeful transitions that do not delay the user.

## 6. Responsive and accessible behavior
- Verify the key routes at mobile, tablet, and desktop widths.
- Use semantic landmarks, labelled controls, keyboard navigation, visible focus, sufficient contrast, and reduced-motion-friendly transitions.
- Keep important content available without relying on hover or color alone.

## 7. Implementation sequence
1. Establish the requested route map, primary action, content priorities, surface policy, typography, and restrained visual tokens.
2. Build the primary workflow around the selected composition.
3. Add the other requested pages, reusable components, and realistic data without expanding the scope for decoration.
4. Add loading, empty, error, success, and responsive states.
5. Remove unnecessary sections, labels, borders, and effects, then verify the complete functionality, navigation, and accessibility.

## 8. Acceptance criteria
- Every requested page and route is reachable through the UI and direct navigation.
- The primary flow works from start to finish with clear feedback.
- The user's explicit style or reference is respected; otherwise the interface is focused and minimal.
- Necessary data-rich screens retain useful information and controls, and secondary actions are easy to discover.
- No route has placeholder-only content or an unexplained blank state.
- The app remains usable on mobile and desktop and follows BumpAI React/Vite conventions.`;
  const backend = explicitlyRequestsSupabase(prompt)
    ? "Use Supabase for requested persistent data and visitor accounts once the workspace connector is enabled and a project is connected. Follow setup_supabase_data and setup_supabase_auth and verify database access under RLS."
    : "Infer the minimal persistent entities from the app's requested workflows. Use Bump AI Database through setup_app_database and managed migrations when saving is required; wire real reads/writes and verify that changes survive refresh. Requested visitor accounts use setup_app_auth. Native app sessions authorize private records through RLS. Static sites need no backend.";
  return `${plan}\n\n## 9. Saved data and accounts\n- ${backend}\n- Preserve existing real integrations when a backend is unavailable. Continue independent frontend work and explain temporary prototype interactions honestly. Never simulate working login or durable saving, collect demo passwords, or seed records without the creator's request.`;
}

function createModel(modelId: string, apiKey: string, conversationId?: string, reasoningEffort?: unknown): any {
  const config = getModelConfig(modelId);
  const brokerRoute = providerBrokerRoute(config);
  if (config.provider === 'openai') return createOpenAIBuilderModel(config, apiKey, reasoningEffort, brokerRoute?.baseUrl);
  if (config.provider === 'opencode') {
    const clientOptions = openCodeClientOptions(conversationId);
    if (config.protocol === 'responses') return new ChatOpenAI({ model: config.modelString, apiKey, configuration: { baseURL: brokerRoute?.baseUrl || 'https://opencode.ai/zen/go/v1', ...clientOptions }, useResponsesApi: true, reasoning: { effort: normalizeReasoningEffort(reasoningEffort) } });
    if (config.protocol === 'messages') return new ChatAnthropic({ model: config.modelString, apiKey, anthropicApiUrl: brokerRoute?.anthropicApiUrl || 'https://opencode.ai/zen/go', clientOptions, temperature: 1.0 });
    return new KimiChatOpenAICompletions({ model: config.modelString, apiKey, configuration: { baseURL: brokerRoute?.baseUrl || 'https://opencode.ai/zen/go/v1', ...clientOptions }, temperature: 1.0, modelKwargs: openCodeChatReasoning(config.id, reasoningEffort) });
  }
  if (config.provider === 'ollama') return new KimiChatOpenAICompletions({ model: config.modelString, apiKey, configuration: { baseURL: brokerRoute?.baseUrl || 'https://ollama.com/v1' }, temperature: 0.4 });
  if (config.provider === 'deepseek') return new KimiChatOpenAICompletions({ model: config.modelString, apiKey, configuration: { baseURL: brokerRoute?.baseUrl || 'https://api.deepseek.com' }, modelKwargs: { thinking: { type: 'disabled' } }, temperature: 0.4 });
  return new BuilderGeminiModel({ apiKey, model: config.modelString, ...(brokerRoute ? { baseUrl: brokerRoute.baseUrl } : {}), temperature: 0.4, thinkingConfig: geminiThinkingConfig(modelId, reasoningEffort) });
}

export async function generatePlanningQuestions(prompt: string, modelId: string, apiKey: string, conversationId?: string, reasoningEffort?: unknown): Promise<IPlanningQuestion[]> {
  assertLocalModelExecution(getModelConfig(modelId));
  const fallback = fallbackQuestions(prompt);
  if (isDeterministicLocalProvider() || !apiKey) return fallback;
  try {
    const model = createModel(modelId, apiKey, conversationId, reasoningEffort);
    const response = await model.invoke([
      ['system', `You are BumpAI's product-planning interviewer. Ask exactly 3 to 5 questions before implementation. Make them specific to the user's request, avoid repeating information already provided, and always include one question about the desired number of pages/routes plus one question about the experience's composition or structure (for example task-first, editorial, exploratory, comparison-led, immersive, or a custom reference). Infer persistence and account needs from product features. Do not ask technical database questions, request table/column/SQL/RLS definitions or keys, or ask whether routine saved-data features need a backend. Ask about unresolved user-visible behavior only when it matters. Do not reduce visual direction to only colors. Occasionally include one optional palette or brand-mood question when useful; do not ask it for every app. Return JSON only: {"questions":[{"id":"stable-kebab-id","question":"...","options":[{"id":"...","label":"...","description":"..."}],"allowCustom":true}]}. Each question must have 2 to 4 options. Never write code and never propose more than five questions.`],
      ['human', prompt],
    ]);
    recordPlanningUsage(conversationId, modelId, response.usage_metadata);
    const parsed = parseJson<{ questions?: IPlanningQuestion[] }>(contentText(response.content));
    const questions = parsed?.questions?.filter((q) => q && typeof q.question === 'string' && Array.isArray(q.options)).slice(0, 5) ?? [];
    const hasPageQuestion = questions.some((question) => /page|route|screen/i.test(`${question.id} ${question.question}`));
    const hasCompositionQuestion = questions.some((question) => /composition|layout|structure|arrange|explor|visual direction/i.test(`${question.id} ${question.question}`));
    if (questions.length >= 3 && hasPageQuestion && hasCompositionQuestion) return questions;
    const pageQuestion = fallback.find((question) => question.id === 'pages');
    const compositionQuestion = fallback.find((question) => question.id === 'composition');
    const required = [
      ...(hasPageQuestion || !pageQuestion ? [] : [pageQuestion]),
      ...(hasCompositionQuestion || !compositionQuestion ? [] : [compositionQuestion]),
    ];
    const completed = [...questions.slice(0, Math.max(0, 5 - required.length)), ...required];
    return completed.length >= 3 ? completed : fallback;
  } catch (error) {
    console.warn('[PlanningService] question generation failed; using fallback questions', error);
    return fallback;
  }
}

/** Plan-mode question cards are produced by a model tool call, then validated before display. */
export async function generatePlanningQuestionsWithTool(prompt: string, modelId: string, apiKey: string, conversationId?: string, reasoningEffort?: unknown): Promise<IPlanningQuestion[]> {
  assertLocalModelExecution(getModelConfig(modelId));
  const fallback = fallbackQuestions(prompt).filter(question => question.id !== 'color-palette').slice(0, 4);
  if (isDeterministicLocalProvider() || !apiKey) return fallback;
  try {
    const model = createModel(modelId, apiKey, conversationId, reasoningEffort);
    const tool = {
      name: 'ask_planning_questions',
      description: 'Show exactly four focused, app-specific questions as separate answer cards in BumpAI Plan mode. This tool presents questions; it never edits project files.',
      parameters: {
        type: 'object',
        properties: {
          questions: {
            type: 'array', minItems: 4, maxItems: 4,
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                question: { type: 'string' },
                options: {
                  type: 'array', minItems: 2, maxItems: 4,
                  items: {
                    type: 'object',
                    properties: { id: { type: 'string' }, label: { type: 'string' }, description: { type: 'string' } },
                    required: ['id', 'label'],
                  },
                },
                allowCustom: { type: 'boolean' },
              },
              required: ['id', 'question', 'options', 'allowCustom'],
            },
          },
        },
        required: ['questions'],
      },
    };
    const response = await model.bindTools([tool]).invoke([
      ['system', 'You are BumpAI’s Plan interviewer. Call ask_planning_questions with exactly four concise questions tailored to the user’s app idea. One must cover pages/routes, one must cover layout or composition, and the others must clarify the most important user-visible behavior and content. Do not ask about database schemas, code, keys, or routine infrastructure. Each question needs two to four distinct options and allowCustom true. Do not write a plan or create files.'],
      ['human', prompt],
    ]);
    recordPlanningUsage(conversationId, modelId, response.usage_metadata);
    const call = response.tool_calls?.find((item: { name: string }) => item.name === 'ask_planning_questions');
    const questions = (call?.args as { questions?: IPlanningQuestion[] } | undefined)?.questions;
    if (!Array.isArray(questions) || questions.length !== 4) return fallback;
    const ids = new Set<string>();
    for (const question of questions) {
      if (!question || typeof question.id !== 'string' || !question.id.trim() || ids.has(question.id)
        || typeof question.question !== 'string' || !question.question.trim()
        || !Array.isArray(question.options) || question.options.length < 2 || question.options.length > 4
        || question.options.some(option => !option || typeof option.id !== 'string' || typeof option.label !== 'string' || !option.label.trim())) return fallback;
      ids.add(question.id);
      question.allowCustom = true;
    }
    if (!questions.some(question => /page|route|screen/i.test(`${question.id} ${question.question}`))
      || !questions.some(question => /layout|composition|structure|visual/i.test(`${question.id} ${question.question}`))) return fallback;
    return questions;
  } catch (error) {
    console.warn('[PlanningService] planning-question tool call failed; using fallback questions', error);
    return fallback;
  }
}

/** Let the model interpret the turn before choosing a question tool or a plain chat reply. */
export async function respondToPlanConversation(
  prompt: string,
  history: Array<{ role: 'human' | 'assistant'; content: string }>,
  firstName: string | undefined,
  modelId: string,
  apiKey: string,
  conversationId?: string,
  reasoningEffort?: unknown,
): Promise<PlanConversationDecision> {
  assertLocalModelExecution(getModelConfig(modelId));
  const fallback = (): PlanConversationDecision => needsPlanIntroQuestion(prompt)
    ? { kind: 'intro', reply: /\b(?:build|create|make|design)\b/i.test(prompt) ? planVagueBuildReply : planIntroGreeting(firstName) }
    : { kind: 'questions', reply: planningAcknowledgement(prompt), questions: fallbackQuestions(prompt).filter(question => question.id !== 'color-palette').slice(0, 4) };
  if (isDeterministicLocalProvider() || !apiKey) return fallback();
  try {
    const questionShape = {
      type: 'object',
      properties: {
        id: { type: 'string' }, question: { type: 'string' },
        options: { type: 'array', minItems: 2, maxItems: 4, items: {
          type: 'object', properties: { id: { type: 'string' }, label: { type: 'string' }, description: { type: 'string' } }, required: ['id', 'label'],
        } },
        allowCustom: { type: 'boolean' },
      },
      required: ['id', 'question', 'options', 'allowCustom'],
    };
    const tools = [
      {
        name: 'ask_project_type',
        description: 'Show the single project-type starter card when the user greets you, asks for help, or wants to build but has not said what. The server supplies its options.',
        parameters: { type: 'object', properties: { reply: { type: 'string', description: 'A natural chat reply to the actual user message, before the card.' } }, required: ['reply'] },
      },
      {
        name: 'ask_planning_questions',
        description: 'Show exactly four tailored follow-up cards when the user has supplied a concrete app or site idea. This does not build or preview anything.',
        parameters: { type: 'object', properties: {
          reply: { type: 'string', description: 'A natural acknowledgement of the specific idea, telling the user you will ask a few questions.' },
          questions: { type: 'array', minItems: 4, maxItems: 4, items: questionShape },
        }, required: ['reply', 'questions'] },
      },
    ];
    const recent = history.filter(message => message.content.trim()).slice(-8);
    const response = await createModel(modelId, apiKey, conversationId, reasoningEffort).bindTools(tools).invoke([
      ['system', `You are BumpAI in Plan mode, speaking to ${firstName || 'the creator'}. Understand the user's latest message in the context of the conversation. Respond to ordinary conversation naturally; do not reinterpret a greeting, question, or vague wish to build as the name of an app. If they greet you, greet them by first name when known and call ask_project_type so the single card asks what they want to build. If they say they want to build something but give no concrete idea, first say you can help and that you will ask a few questions, then call ask_project_type. If they provide a specific website or app idea, call ask_planning_questions with exactly four concise, tailored questions: one about pages/routes, one about layout/composition, and two about unresolved user-visible behavior or content. Each question needs two to four useful options and allows a custom answer. If the user is just chatting or asking something unrelated to a build, reply in plain text without a tool call. Do not call a tool for every message. Never claim to have built, previewed, or generated anything in Plan mode. Never treat the user's exact sentence as an app title unless they clearly named one. Avoid asking technical database or API-key questions.`],
      ...recent.map(message => [message.role === 'human' ? 'human' : 'assistant', message.content] as [string, string]),
      ['human', prompt],
    ]);
    recordPlanningUsage(conversationId, modelId, response.usage_metadata);
    const rawContent = contentText(response.content);
    const firstTextPart = Array.isArray(response.content)
      ? response.content.map((part: unknown) => visiblePlanReply(contentText([part]))).find(Boolean) || ''
      : '';
    const call = response.tool_calls?.find((item: { name: string }) => item.name === 'ask_project_type' || item.name === 'ask_planning_questions')
      || embeddedPlanToolCall(rawContent);
    const args = call?.args as { reply?: unknown; questions?: unknown } | undefined;
    const reply = (typeof args?.reply === 'string' ? visiblePlanReply(args.reply) : '')
      || firstTextPart || visiblePlanReply(rawContent).slice(0, 1000);
    if (call?.name === 'ask_project_type') return { kind: 'intro', reply: reply || planIntroGreeting(firstName) };
    if (call?.name === 'ask_planning_questions') {
      const questions = args?.questions;
      if (Array.isArray(questions) && questions.length === 4
        && questions.every(question => question && typeof question.id === 'string' && typeof question.question === 'string' && question.question.trim()
          && Array.isArray(question.options) && question.options.length >= 2 && question.options.length <= 4
          && question.options.every((option: { id?: unknown; label?: unknown }) => typeof option.id === 'string' && typeof option.label === 'string' && option.label.trim()))
        && new Set(questions.map(question => question.id)).size === 4
        && questions.some(question => /page|route|screen/i.test(`${question.id} ${question.question}`))
        && questions.some(question => /layout|composition|structure|visual/i.test(`${question.id} ${question.question}`))) {
        return { kind: 'questions', reply: reply || 'I can help with that. Answer a few questions so I can shape the plan around your idea.', questions: questions.map(question => ({ ...question, allowCustom: true })) };
      }
      return fallback();
    }
    if (rawContent.includes('<|tool_call|>')) return fallback();
    const conversationalReply = (firstTextPart || visiblePlanReply(rawContent)).slice(0, 2000);
    if (needsPlanIntroQuestion(prompt)) return { kind: 'intro', reply: conversationalReply || (fallback() as { reply: string }).reply };
    if (conversationalReply) return { kind: 'conversation', reply: conversationalReply };
    return fallback();
  } catch (error) {
    console.warn('[PlanningService] conversation routing failed; using fallback', error);
    return fallback();
  }
}

export async function generatePlan(prompt: string, questions: IPlanningQuestion[], answers: Record<string, string>, modelId: string, apiKey: string, conversationId?: string, reasoningEffort?: unknown): Promise<string> {
  assertLocalModelExecution(getModelConfig(modelId));
  if (isDeterministicLocalProvider() || !apiKey) return fallbackPlan(prompt, answers);
  try {
    const backend = explicitlyRequestsSupabase(prompt) ? SUPABASE_PLANNING_GUIDANCE : APP_AUTH_PLANNING_GUIDANCE;
    const model = createModel(modelId, apiKey, conversationId, reasoningEffort);
    const response = await model.invoke([
      ['system', 'You are BumpAI\'s product planner. Produce an implementation-ready Markdown plan for a React/Vite web app, with detail proportionate to the requested scope. Do not modify code or expand the scope to fill a word target. Include product goal, explicit page/route map, content/data, interaction states, responsive/accessibility concerns, implementation sequence, and concrete acceptance criteria. Explain the primary action, visible content priorities, restrained surface strategy, and avoided conventions. Use clear numbered headings and bullets. Return Markdown only. ' + APP_DESIGN_PLANNING_GUIDANCE + ' ' + backend + ' ' + APP_IMAGE_PLANNING_GUIDANCE],
      ['human', `Original request:\n${prompt}\n\nClarifying questions and answers:\n${questions.map((q) => `- ${q.question}: ${answers[q.id] || 'Skipped'}`).join('\n')}`],
    ]);
    recordPlanningUsage(conversationId, modelId, response.usage_metadata);
    const plan = contentText(response.content).trim();
    return plan || fallbackPlan(prompt, answers);
  } catch (error) {
    console.warn('[PlanningService] plan generation failed; using fallback plan', error);
    return fallbackPlan(prompt, answers);
  }
}

export async function revisePlan(plan: string, instruction: string, modelId: string, apiKey: string, conversationId?: string, reasoningEffort?: unknown): Promise<string> {
  assertLocalModelExecution(getModelConfig(modelId));
  if (isDeterministicLocalProvider() || !apiKey) return `${plan}\n\n> Revision requested: ${instruction}`;
  try {
    const backend = explicitlyRequestsSupabase(instruction) || explicitlyRequestsSupabase(plan) ? SUPABASE_PLANNING_GUIDANCE : APP_AUTH_PLANNING_GUIDANCE;
    const model = createModel(modelId, apiKey, conversationId, reasoningEffort);
    const response = await model.invoke([
      ['system', 'Revise the provided Markdown implementation plan according to the user instruction. Preserve requested functionality, explicit visual choices, and useful interaction detail unless the user asks to change them. Keep the revision focused on that instruction. Return the complete revised Markdown plan only. Do not write code. ' + APP_DESIGN_PLANNING_GUIDANCE + ' ' + backend + ' ' + APP_IMAGE_PLANNING_GUIDANCE],
      ['human', `Current plan:\n${plan}\n\nRequested revision:\n${instruction}`],
    ]);
    recordPlanningUsage(conversationId, modelId, response.usage_metadata);
    return contentText(response.content).trim() || plan;
  } catch (error) {
    console.warn('[PlanningService] plan revision failed; retaining current plan', error);
    return plan;
  }
}

export async function generateVisualAssetPlan(
  prompt: string,
  plan: string,
  answers: Record<string, string>,
  modelId: string,
  apiKey: string,
  conversationId?: string,
  reasoningEffort?: unknown,
): Promise<VisualAssetPlan> {
  assertLocalModelExecution(getModelConfig(modelId));
  if (isDeterministicLocalProvider()) {
    return { needsImages: false, reason: 'The local fixture selected no generated image slots.', assets: [] };
  }
  if (!apiKey) throw new Error('An AI model key is required to decide the approved plan image slots.');
  const model = createModel(modelId, apiKey, conversationId, reasoningEffort);
  const response = await model.invoke([
    ['system', 'You are BumpAI\'s app image planner. Return JSON only: {"needsImages":boolean,"reason":"brief explanation","assets":[{"assetKey":"unique-stable-key","title":"short title","prompt":"one-image generation prompt","purpose":"exact app or product slot","altText":"accessible description","aspectRatio":"4:3"}]}. Decide from the creator request, answers, and approved implementation plan whether the app benefits from zero to eight new raster images. Zero is valid for utility apps, dashboards, source-provided inventory, or a request that does not need new imagery. For fictional catalogs, give each distinct product its own matching image. Preserve supplied and existing originals; never invent a replacement for an exact real product, person, document, or logo. Do not generate icons, screenshots, or diagrams. Keep prompts specific and free of external URLs and readable text. This is a planning decision only; do not create images.'],
    ['human', `Original request:
${prompt}

Clarifying answers:
${Object.entries(answers).map(([key, value]) => `- ${key}: ${value}`).join('\n')}

Approved implementation plan:
${plan}`],
  ]);
  recordPlanningUsage(conversationId, modelId, response.usage_metadata);
  const parsed = parseJson<Partial<VisualAssetPlan>>(contentText(response.content));
  if (!parsed || typeof parsed.reason !== 'string' || typeof parsed.needsImages !== 'boolean') {
    throw new Error('The image planner did not return a valid structured decision.');
  }
  const assets = validateAppImageSlots(parsed.assets);
  if (parsed.needsImages !== (assets.length > 0)) {
    throw new Error('The image planner returned inconsistent image slots.');
  }
  return { needsImages: parsed.needsImages, reason: parsed.reason.trim(), assets };
}
