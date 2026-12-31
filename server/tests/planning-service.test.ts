import test from 'node:test';
import assert from 'node:assert/strict';
import { AIMessage } from '@langchain/core/messages';
import { ChatGoogleGenerativeAI } from '@langchain/google-genai';
import { generatePlan, generatePlanningQuestions, generatePlanningQuestionsWithTool, respondToPlanConversation, revisePlan } from '../services/PlanningService.js';
import { introPlanningQuestion } from '../services/PlanConversation.js';
import { ChatHistoryManager } from '../chat-history.js';
import { isConversationalPlanOpener, isVaguePlanIntent, needsPlanIntroQuestion, planIntroGreeting, planVagueBuildReply, planningAcknowledgement, visiblePlanReply } from '../../src/lib/builder/planning-copy.js';

test('short conversation opens one named question instead of a four-question app interview', () => {
  assert.equal(isConversationalPlanOpener('Hey, can you help me?'), true);
  assert.equal(isConversationalPlanOpener('How are you?'), true);
  assert.equal(isConversationalPlanOpener('Build a booking app'), false);
  assert.equal(isVaguePlanIntent('i want to build somethin'), true);
  assert.equal(isVaguePlanIntent('I want to build something'), true);
  assert.equal(needsPlanIntroQuestion('Build an app'), true);
  assert.equal(needsPlanIntroQuestion('Build a booking app for salons'), false);
  assert.match(planVagueBuildReply, /ask a few focused questions/);
  assert.equal(planIntroGreeting('Arsh Khan'), 'Hey Arsh! What would you like to build?');
  const question = introPlanningQuestion();
  assert.equal(question.id, 'project-type');
  assert.deepEqual(question.options.map(option => option.id), ['landing-site', 'web-app', 'commerce-booking', 'something-else']);
  assert.equal(question.allowCustom, true);
});

test('the plan interviewer consumes a four-question tool call', async context => {
  const expected = [
    { id: 'goal', question: 'What should visitors do?', options: [{ id: 'browse', label: 'Browse' }, { id: 'buy', label: 'Buy' }], allowCustom: true },
    { id: 'pages', question: 'How many pages?', options: [{ id: 'one', label: 'One' }, { id: 'few', label: 'A few' }], allowCustom: true },
    { id: 'composition', question: 'Which layout works best?', options: [{ id: 'focused', label: 'Focused' }, { id: 'wide', label: 'Wide' }], allowCustom: true },
    { id: 'content', question: 'Which content should appear?', options: [{ id: 'demo', label: 'Demo' }, { id: 'mine', label: 'Mine' }], allowCustom: true },
  ];
  let boundToolName = '';
  context.mock.method(ChatGoogleGenerativeAI.prototype, 'bindTools', function (tools: Array<{ name: string }>) {
    boundToolName = tools[0]?.name;
    return { invoke: async () => new AIMessage({ content: '', tool_calls: [{ id: 'question-call', name: 'ask_planning_questions', args: { questions: expected } }] }) } as any;
  });
  const questions = await generatePlanningQuestionsWithTool('Build a shop for handmade mugs', 'gemini-3.8-flash', 'test-platform-key');
  assert.equal(boundToolName, 'ask_planning_questions');
  assert.deepEqual(questions, expected);
});

test('Plan mode uses model tool choice for vague build intent and keeps casual chat conversational', async context => {
  const questions = [
    { id: 'goal', question: 'What should visitors do?', options: [{ id: 'browse', label: 'Browse' }, { id: 'buy', label: 'Buy' }], allowCustom: true },
    { id: 'pages', question: 'How many pages?', options: [{ id: 'one', label: 'One' }, { id: 'few', label: 'A few' }], allowCustom: true },
    { id: 'composition', question: 'Which layout works best?', options: [{ id: 'focused', label: 'Focused' }, { id: 'wide', label: 'Wide' }], allowCustom: true },
    { id: 'content', question: 'Which content should appear?', options: [{ id: 'demo', label: 'Demo' }, { id: 'mine', label: 'Mine' }], allowCustom: true },
  ];
  let boundTools: string[] = [];
  let seenHistory = false;
  context.mock.method(ChatGoogleGenerativeAI.prototype, 'bindTools', function (tools: Array<{ name: string }>) {
    boundTools = tools.map(tool => tool.name);
    return { invoke: async (messages: Array<[string, string]>) => {
      seenHistory = messages.some(([role, content]) => role === 'assistant' && content === 'Tell me what you have in mind.');
      const latest = messages.at(-1)?.[1];
      if (latest === 'i want to build somethin') return new AIMessage({ content: '', tool_calls: [{ id: 'intro', name: 'ask_project_type', args: { reply: 'I can help you build it. Let’s start with what you have in mind.' } }] });
      if (latest === 'I am just checking in') return new AIMessage('I’m here and ready to help whenever you have an idea.');
      return new AIMessage({ content: '', tool_calls: [{ id: 'details', name: 'ask_planning_questions', args: { reply: 'A bakery site sounds great. I’ll ask a few quick questions.', questions } }] });
    } } as any;
  });
  const history = [{ role: 'assistant' as const, content: 'Tell me what you have in mind.' }];
  const vague = await respondToPlanConversation('i want to build somethin', history, 'Arsh', 'gemini-3.8-flash', 'test-platform-key');
  assert.deepEqual(boundTools, ['ask_project_type', 'ask_planning_questions']);
  assert.equal(seenHistory, true);
  assert.equal(vague.kind, 'intro');
  assert.match(vague.reply, /I can help you build it/);
  const casual = await respondToPlanConversation('I am just checking in', history, 'Arsh', 'gemini-3.8-flash', 'test-platform-key');
  assert.deepEqual(casual, { kind: 'conversation', reply: 'I’m here and ready to help whenever you have an idea.' });
  const concrete = await respondToPlanConversation('Build a bakery site', history, 'Arsh', 'gemini-3.8-flash', 'test-platform-key');
  assert.equal(concrete.kind, 'questions');
  if (concrete.kind === 'questions') assert.deepEqual(concrete.questions, questions);
});

test('text-encoded tool calls trigger the starter card without leaking into chat', async context => {
  const leaked = 'Hi! What would you like to build?<|tool_call|>{"name":"ask_project_type","arguments":{}}<|tool_call|>Hi! What would you like to build?';
  context.mock.method(ChatGoogleGenerativeAI.prototype, 'bindTools', function () {
    return { invoke: async () => new AIMessage(leaked) } as any;
  });
  const result = await respondToPlanConversation('hey', [], 'Arsh', 'gemini-3.8-flash', 'test-platform-key');
  assert.deepEqual(result, { kind: 'intro', reply: 'Hi! What would you like to build?' });
  assert.equal(visiblePlanReply(leaked), 'Hi! What would you like to build?');
  assert.doesNotMatch(result.reply, /tool_call|ask_project_type/);
  const saved = new ChatHistoryManager('legacy-plan-chat');
  saved.addMessage('assistant', leaked, { stepId: 'plan-ack-old-request' });
  assert.equal(saved.toReactFormat()[0].parts[0].text, 'Hi! What would you like to build?');
});

test('a repeated greeting is displayed once, including when restored from history', async context => {
  const repeated = 'Hey! What would you like to build?Hey! What would you like to build?';
  context.mock.method(ChatGoogleGenerativeAI.prototype, 'bindTools', function () {
    return { invoke: async () => new AIMessage({
      content: [{ type: 'text', text: 'Hey! What would you like to build?' }, { type: 'text', text: 'Hey! What would you like to build?' }],
      tool_calls: [{ id: 'intro', name: 'ask_project_type', args: {} }],
    }) } as any;
  });
  const result = await respondToPlanConversation('hey', [], 'Arsh', 'gemini-3.8-flash', 'test-platform-key');
  assert.deepEqual(result, { kind: 'intro', reply: 'Hey! What would you like to build?' });
  const saved = new ChatHistoryManager('duplicate-plan-chat');
  saved.addMessage('assistant', repeated, { stepId: 'plan-ack-duplicate-request' });
  assert.equal(saved.toReactFormat()[0].parts[0].text, 'Hey! What would you like to build?');
});

test('planning acknowledgement names the requested app before asking tailored questions', () => {
  const acknowledgement = planningAcknowledgement('Create a bicycle marketplace for city commuters');
  assert.match(acknowledgement, /bicycle marketplace for city commuters/i);
  assert.match(acknowledgement, /Answer a few questions/i);
});

test('planning fallback returns four or five prompt-specific questions including pages and composition', async () => {
  const questions = await generatePlanningQuestions('Create a recipe marketplace for home cooks', 'gemini-3.1-pro-preview', '');
  assert.ok(questions.length >= 4 && questions.length <= 5);
  assert.ok(questions.some((question) => question.id === 'pages'));
  assert.ok(questions.some((question) => question.id === 'composition'));
  assert.ok(questions.every((question) => question.options.length >= 2));
  assert.ok(questions.every((question) => question.allowCustom === true));
});

test('planning fallback produces an implementation-ready markdown plan', async () => {
  const plan = await generatePlan(
    'Create a recipe marketplace for home cooks',
    [],
    { scope: 'A focused MVP', content: 'Realistic demo content' },
    'gemini-3.1-pro-preview',
    '',
  );
  assert.match(plan, /Implementation plan/);
  assert.match(plan, /Composition archetype/);
  assert.match(plan, /Surface strategy/);
  assert.match(plan, /Avoided conventions/);
  assert.match(plan, /Acceptance criteria/);
  assert.match(plan, /Keep supplied and catalog originals tied to the correct item, subject, and variant/);
  assert.match(plan, /Decide on zero to eight new images for actual app slots/);
  assert.match(plan, /Verify required images before calling the app ready/);
});

test('planning migrates retired Gemini selections and keeps the requested Flash 3.8 route', async (context) => {
  const calledModels: string[] = [];
  context.mock.method(ChatGoogleGenerativeAI.prototype, 'invoke', async function (this: ChatGoogleGenerativeAI) {
    calledModels.push(this.model);
    return new AIMessage('# Provider implementation plan');
  });

  for (const modelId of ['gemini-3.1-pro-preview', 'gemini-4-carbon', 'gemini-3.8-flash', 'gemini-3.7-flash']) {
    const plan = await generatePlan('Build a recipe marketplace', [], {}, modelId, 'test-platform-key');
    assert.equal(plan, '# Provider implementation plan');
  }
  assert.deepEqual(calledModels, ['gemini-3.8-flash', 'gemini-4-neon', 'gemini-3.8-flash', 'gemini-3.8-flash']);
});

test('fallback plans cover implicit persistence while keeping static apps free of unnecessary backend requirements', async () => {
  const implicit = await generatePlan('Build a private journal that remembers my daily notes', [], {}, 'gemini-3.8-flash', '');
  assert.match(implicit, /Saved data and accounts/);
  assert.match(implicit, /Infer the minimal persistent entities/);
  assert.match(implicit, /setup_app_database.*changes survive refresh/);
  assert.match(implicit, /Native app sessions authorize private records through RLS/);
  assert.match(implicit, /Continue independent frontend work/);
  assert.match(implicit, /Never simulate working login or durable saving/);
  const informational = await generatePlan('Build an informational page about our opening hours', [], {}, 'gemini-3.8-flash', '');
  assert.match(informational, /Static sites need no backend/);
  assert.doesNotMatch(informational, /Authentication panel|define.*(?:tables|columns)/);
});

test('live planning and revisions infer first-build backend behavior, and interviews avoid technical database questions', async context => {
  const prompts: string[] = [];
  context.mock.method(ChatGoogleGenerativeAI.prototype, 'invoke', async (messages: any) => {
    const system = String(messages[0][1]);
    prompts.push(system);
    return new AIMessage(system.includes('interviewer') ? JSON.stringify({ questions: [] }) : '# Plan');
  });
  await generatePlan('Build a private journal', [], {}, 'gemini-3.8-flash', 'test-platform-key');
  await revisePlan('# Private journal', 'Add search', 'gemini-3.8-flash', 'test-platform-key');
  await generatePlanningQuestions('Build a private journal', 'gemini-3.8-flash', 'test-platform-key');
  assert.equal(prompts.length, 3);
  for (const prompt of prompts.slice(0, 2)) {
    assert.match(prompt, /setup_app_auth/);
    assert.match(prompt, /email\/password, Google and Bump AI/);
    assert.match(prompt, /Do not add accounts by default/);
    assert.match(prompt, /Bump AI Database authorizes native app sessions through PostgreSQL RLS/);
    assert.doesNotMatch(prompt, /setup_supabase_auth/);
    assert.doesNotMatch(prompt, /Authentication panel/);
    assert.match(prompt, /Plan only images that serve the requested app/);
    assert.match(prompt, /Zero generated images is valid/);
    assert.match(prompt, /Preserve supplied uploads and exact catalog originals/);
    assert.match(prompt, /structured zero-to-eight image decision for Build/);
  }
  assert.match(prompts[2], /Infer persistence and account needs from product features/);
  assert.match(prompts[2], /Do not ask technical database questions/);
  assert.match(prompts[2], /unresolved user-visible behavior only/);
});
