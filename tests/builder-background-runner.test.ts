import assert from 'node:assert/strict';
import test from 'node:test';
import { ServerMockBuilderClient } from '../src/lib/builder/server-client.js';
import { emptyMockSnapshot } from '../src/lib/builder/mock-store.js';
import { canSubmitInitialBuilderRequest } from '../src/lib/builder/initial-request.js';
import { normalizeHistory } from '../src/lib/builder/wire-normalizer.js';
import { loadProductionBootstrap } from '../src/lib/builder/web-app-api.js';
import { clearBuilderAccessToken } from '../src/lib/api/authenticated-fetch.js';
import { DEFAULT_MODEL_ID } from '../src/lib/builder/platform-models.js';
import { readBuilderModelPreference } from '../src/lib/builder/model-preference.js';

function fixture() {
  const sent: any[] = [];
  const client = Object.assign(Object.create(ServerMockBuilderClient.prototype), {
    projectId: 'project', mode: 'web-app', disposed: false, authenticated: false, socketConnectTimer: null, requestVersion: 0,
    snapshot: { ...emptyMockSnapshot('project'), sessionId: 'session', hasSuccessfulBuild: true,
      staticPreviewUrl: 'https://saved.test/', livePreviewUrl: null, podStatus: 'stopped', previewMode: 'static', activeRequestId: null },
    sendWire(message: any) { sent.push(message); }, emitSnapshot() {}, startPresence() {}, flushPendingGeneration() {}, scheduleResumePoll() {},
  }) as any;
  return { client, sent };
}

test('editing requests a runner without submitting an AI prompt or disturbing generation state', () => {
  const { client, sent } = fixture();
  assert.equal(client.startPreview(), false, 'unauthenticated requests are not advertised as started');
  client.authenticated = true;
  assert.equal(client.startPreview(), true);
  assert.deepEqual(sent, [{ type: 'start_dev_server', payload: { projectId: 'project', sessionId: 'session', background: false } }]);
  assert.equal(client.snapshot.activeRequestId, null);
  client.snapshot.podStatus = 'ready';
  assert.equal(client.startPreview(), true);
  assert.equal(sent.length, 1, 'ready runners are reused without allocating again');
});

test('a failed first build never shows a ready runner’s starter preview', () => {
  const { client } = fixture();
  Object.assign(client.snapshot, { hasSuccessfulBuild: false, staticPreviewUrl: null, livePreviewUrl: 'https://starter.test/',
    podStatus: 'ready', previewMode: 'none', phase: 'failed', error: 'The OpenAI platform key is unavailable.' });
  client.reduceWireEvent({ type: 'internal_preview_updated', success: false, url: 'https://unverified.test/' });
  assert.equal(client.snapshot.previewMode, 'none');
  assert.equal(client.snapshot.staticPreviewUrl, null);
  assert.equal(client.snapshot.hasSuccessfulBuild, false);
  assert.equal(client.snapshot.error, 'The OpenAI platform key is unavailable.');
  client.reduceWireEvent({ type: 'generation_settled', hasSuccessfulBuild: true });
  assert.equal(client.snapshot.hasSuccessfulBuild, true);
});

test('the former implicit Gemini preference becomes Sol while deliberate model choices persist', () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null };
  assert.equal(readBuilderModelPreference(storage), 'gpt-6.2-sol');
  values.set('bumpai_model', 'gemini-4-carbon');
  assert.equal(readBuilderModelPreference(storage), 'gpt-6.2-sol');
  values.set('bumpai_model', 'deepseek:deepseek-v4-flash');
  assert.equal(readBuilderModelPreference(storage), 'deepseek:deepseek-flash');
  values.set('bumpai_model_preference', 'gemini-4-carbon');
  assert.equal(readBuilderModelPreference(storage), 'gemini-4-neon');
});

test('background static refresh never ends a newer prompt or changes its live iframe', () => {
  const { client } = fixture();
  Object.assign(client.snapshot, { activeRequestId: 'new-prompt', phase: 'generating', buildDetected: true,
    livePreviewUrl: 'https://live.test/', podStatus: 'ready', previewMode: 'live' });
  client.reduceWireEvent({ type: 'internal_preview_updated', background: true, success: true, url: 'https://saved.test/?v=3', version: 3 });
  assert.equal(client.snapshot.activeRequestId, 'new-prompt');
  assert.equal(client.snapshot.phase, 'generating');
  assert.equal(client.snapshot.livePreviewUrl, 'https://live.test/');
  assert.equal(client.snapshot.previewMode, 'live');
  assert.equal(client.snapshot.staticPreviewUrl, 'https://saved.test/?v=3');
});

test('generation settles after source save without waiting for the static fallback build', () => {
  const { client } = fixture();
  Object.assign(client.snapshot, { activeRequestId: 'prompt', phase: 'preparing', buildDetected: true,
    livePreviewUrl: 'https://live.test/', podStatus: 'ready', previewMode: 'live' });
  client.reduceWireEvent({ type: 'generation_settled', requestId: 'older-prompt', hasSuccessfulBuild: true });
  assert.equal(client.snapshot.activeRequestId, 'prompt');
  client.reduceWireEvent({ type: 'generation_settled', requestId: 'prompt', hasSuccessfulBuild: true, draftSaved: true });
  assert.equal(client.snapshot.activeRequestId, null);
  assert.equal(client.snapshot.phase, 'ready');
  assert.equal(client.snapshot.previewMode, 'live');
  assert.equal(client.snapshot.staticPreviewUrl, 'https://saved.test/');
});

test('an active timeline merges saved and live steps by ID and waits for settlement', () => {
  const { client } = fixture();
  const requestId = 'current';
  const event = (stepId: string, label: string) => ({
    type: 'run_activity', role: 'run_activity', requestId, stepId, label, timestamp: '2026-11-11T12:00:00Z',
  });
  const first = event('run-tool-first', 'Read src/App.tsx');
  const gap = event('run-tool-gap', 'Read src/routes.ts');
  const live = event('run-tool-live', 'Edited src/App.tsx');
  const bootstrap = {
    projectId: 'project', aiProjectId: 'ai', sessionId: 'session', projectStatus: 'active',
    podStatus: 'stopped', hasSuccessfulBuild: true, staticPreviewUrl: null, livePreviewUrl: null,
    messages: normalizeHistory([first]), files: [], references: [], tasks: [],
    activeRequest: { requestId, status: 'streaming', buildDetected: false },
  };
  client.applyBootstrap(bootstrap);
  client.reduceWireEvent(live);
  client.reduceWireEvent({ type: 'active_run_history', requestId, activities: [first, gap, live] });
  client.applyBootstrap(bootstrap);
  assert.deepEqual(client.snapshot.messages.map((message: { id: string }) => message.id), [first.stepId, live.stepId, gap.stepId]);
  client.reduceWireEvent({ type: 'stream_done', requestId });
  assert.equal(client.snapshot.activeRequestId, requestId, 'Provider completion does not finish the active run');
  client.reduceWireEvent({ type: 'generation_settled', requestId, runCard: { title: 'Updated the notebook', savedSource: true } });
  assert.equal(client.snapshot.activeRequestId, null);
  assert.equal(client.snapshot.runCards[requestId].savedSource, true);
});
test('opening a built project silently requests once, reconnects never create a wake loop', () => {
  const { client, sent } = fixture();
  client.reduceWireEvent({ type: 'authenticated' });
  client.reduceWireEvent({ type: 'authenticated' });
  assert.equal(sent.filter(m => m.type === 'start_dev_server').length, 1);
  assert.equal(sent.find(m => m.type === 'start_dev_server').payload.background, true);
  assert.equal(client.snapshot.activeRequestId, null);
  client.reduceWireEvent({ type: 'runner_status_update', state: 'none' });
  client.reduceWireEvent({ type: 'authenticated' });
  assert.equal(sent.filter(m => m.type === 'start_dev_server').length, 1);
});
test('a new unbuilt project remains runner free until prompting', () => {
  const { client, sent } = fixture();
  client.snapshot.hasSuccessfulBuild = false;
  client.reduceWireEvent({ type: 'authenticated' });
  assert.equal(sent.filter(m => m.type === 'start_dev_server').length, 0);
});

test('a prompt selects the background-ready live runner and run events retain its URL', () => {
  const { client } = fixture();
  client.reduceWireEvent({ type: 'runner_status_update', state: 'ready', previewUrl: 'https://live.test/' });
  assert.equal(client.snapshot.previewMode, 'static');
  const requestId = client.generate({ prompt: 'Change the footer', files: [], model: DEFAULT_MODEL_ID, mode: 'build' });
  assert.equal(client.snapshot.previewMode, 'live');
  for (const event of [
    { type: 'stream_done', requestId },
    { type: 'generation_settled', requestId, hasSuccessfulBuild: true },
    { type: 'internal_preview_updated', background: true, url: 'https://saved.test/?v=latest' },
  ]) {
    client.reduceWireEvent(event);
    assert.equal(client.snapshot.livePreviewUrl, 'https://live.test/');
    assert.equal(client.snapshot.previewMode, 'live');
  }
  client.reduceWireEvent({ type: 'runner_status_update', state: 'none' });
  assert.equal(client.snapshot.previewMode, 'static');
  assert.equal(client.snapshot.staticPreviewUrl, 'https://saved.test/?v=latest');
});
test('background readiness keeps saved preview until editing, then live persists until drain', () => {
  const { client } = fixture();
  client.reduceWireEvent({ type: 'runner_status_update', state: 'active', previewUrl: 'https://live.test/' });
  assert.equal(client.snapshot.previewMode, 'static');
  client.reduceWireEvent({ type: 'preview_url_update', url: 'https://live.test/', hasSuccessfulBuild: true });
  assert.equal(client.snapshot.previewMode, 'static', 'URL discovery is not a request to switch');
  client.reduceWireEvent({ type: 'internal_preview_updated', background: true, url: 'https://saved.test/?v=1' });
  assert.equal(client.snapshot.previewMode, 'static');
  client.authenticated = true;
  client.startPreview();
  assert.equal(client.snapshot.previewMode, 'live');
  client.reduceWireEvent({ type: 'internal_preview_updated', success: true, url: 'https://saved.test/?v=2' });
  assert.equal(client.snapshot.previewMode, 'live');
  client.reduceWireEvent({ type: 'runner_status_update', state: 'draining' });
  assert.equal(client.snapshot.previewMode, 'static');
  assert.equal(client.snapshot.livePreviewUrl, null);
  assert.equal(client.snapshot.podStatus, 'stopped');
  client.reduceWireEvent({ type: 'runner_status_update', state: 'active', previewUrl: 'https://next.test/' });
  assert.equal(client.snapshot.previewMode, 'static', 'a later background wake cannot reopen live preview');
});

test('history recovery preserves live runtime, but cannot resurrect a drained runner', () => {
  const { client } = fixture();
  client.livePreviewRequested = true;
  client.reduceWireEvent({ type: 'runner_status_update', state: 'active', previewUrl: 'https://live.test/' });
  const bootstrap = { projectId: 'project', aiProjectId: 'ai', sessionId: 'session', projectStatus: 'active',
    podStatus: 'stopped', hasSuccessfulBuild: true, staticPreviewUrl: 'https://saved.test/?v=2', livePreviewUrl: null,
    messages: [], files: [], references: [], tasks: [], activeRequest: null };
  client.applyBootstrap(bootstrap);
  assert.equal(client.snapshot.previewMode, 'live');
  assert.equal(client.snapshot.livePreviewUrl, 'https://live.test/');
  assert.equal(client.snapshot.podStatus, 'ready');
  client.reduceWireEvent({ type: 'runner_status_update', state: 'draining' });
  client.applyBootstrap(bootstrap);
  assert.equal(client.snapshot.previewMode, 'static');
  assert.equal(client.snapshot.livePreviewUrl, null);
  client.applyBootstrap({ ...bootstrap, sessionId: 'replacement-session' });
  assert.equal(client.snapshot.podStatus, 'stopped');
});

test('late build, stream, and publish events cannot settle or change a newer prompt', () => {
  const { client, sent } = fixture();
  client.snapshot.activeRequestId = 'new';
  client.snapshot.phase = 'generating';
  for (const event of [
    { type: 'request_status', requestId: 'old', data: { status: 'streaming' } },
    { type: 'build_step', requestId: 'old', step: { role: 'publish', status: 'in-progress' } },
    { type: 'stream_done', requestId: 'old' },
    { type: 'internal_preview_updated', requestId: 'old', success: true, url: 'https://saved.test/?v=2' },
  ]) {
    client.reduceWireEvent(event);
    assert.equal(client.snapshot.activeRequestId, 'new', event.type);
    assert.equal(client.snapshot.phase, 'generating', event.type);
  }
  assert.equal(client.snapshot.staticPreviewUrl, 'https://saved.test/?v=2');
  assert.deepEqual(sent, [], 'receiving events must never submit a prompt');
});

test('URL before pod readiness selects live once ready and falls back on an explicit stop', () => {
  const { client } = fixture();
  client.livePreviewRequested = true;
  client.reduceWireEvent({ type: 'preview_url_update', url: 'https://live.test/', isAlreadyRunning: true });
  assert.equal(client.snapshot.previewMode, 'static');
  client.reduceWireEvent({ type: 'pod_status', status: 'ready' });
  assert.equal(client.snapshot.previewMode, 'live');
  client.reduceWireEvent({ type: 'stream_done', requestId: 'conversation' });
  assert.equal(client.snapshot.previewMode, 'live', 'a conversation-only turn must retain HMR');
  client.reduceWireEvent({ type: 'pod_status', status: 'stopped' });
  assert.equal(client.snapshot.previewMode, 'static');
  assert.equal(client.snapshot.livePreviewUrl, null);
});
test('a prompt that loses to drain is retained with the same request ID', () => {
  const { client } = fixture();
  client.submittedInput = { requestId: 'req-1', input: { prompt: 'Change the title' } };
  client.snapshot.activeRequestId = 'req-1';
  client.reduceWireEvent({ type: 'error', code: 'RUNNER_DRAINING', requestId: 'req-1' });
  assert.equal(client.pendingInput, client.submittedInput);
  assert.equal(client.snapshot.activeRequestId, 'req-1');
  assert.equal(client.snapshot.error, null);
});

test('a delayed drain response cannot resubmit a cancelled prompt', () => {
  const { client } = fixture();
  client.submittedInput = { requestId: 'cancelled', input: { prompt: 'Change the title' } };
  client.snapshot.phase = 'cancelled';
  client.reduceWireEvent({ type: 'error', code: 'RUNNER_DRAINING', requestId: 'cancelled' });
  assert.equal(client.pendingInput ?? null, null);
  assert.equal(client.snapshot.activeRequestId, null);
});

test('Main restart before admission reconnects once per response and preserves the approved request', () => {
  const { client } = fixture();
  const original = { requestId: 'req-1', input: { prompt: 'Change title' }, approvedPlanBuild: true };
  client.submittedInput = original;
  client.snapshot.activeRequestId = original.requestId;
  client.socket = {};
  let connections = 0;
  client.scheduleSocketReconnect = () => { connections++; };
  const rejected = { type: 'error', code: 'SERVER_RESTARTING', requestId: 'req-1' };
  client.reduceWireEvent(rejected);
  client.reduceWireEvent(rejected);
  assert.equal(connections, 1);
  assert.equal(client.pendingInput, original);
  assert.equal(client.pendingInput.approvedPlanBuild, true);
  assert.equal(client.snapshot.activeRequestId, 'req-1');
  client.submittedInput = { ...original, restartRetries: 3 };
  client.pendingInput = null;
  client.reduceWireEvent(rejected);
  assert.equal(connections, 1);
  assert.equal(client.snapshot.activeRequestId, null);
});

test('metadata before delayed history cannot authorize an initial send; hydrated prior turns block it', () => {
  const { client } = fixture();
  client.snapshot = { ...emptyMockSnapshot('project'), historyLoaded: false, sessionId: 'session' };
  assert.equal(canSubmitInitialBuilderRequest('project', client.snapshot), false);
  client.applyBootstrap({ projectId: 'project', aiProjectId: 'ai', sessionId: 'session', projectStatus: 'active', podStatus: 'ready', hasSuccessfulBuild: false,
    staticPreviewUrl: null, livePreviewUrl: null, messages: [{id:'initial',sender:'user',text:'Build Gather Round',timestamp:'2026-10-28T00:00:00Z',kind:'message'}], files:[],references:[],tasks:[],activeRequest:null });
  assert.equal(client.snapshot.historyLoaded, true);
  assert.equal(canSubmitInitialBuilderRequest('project', client.snapshot), false);
  const fresh = emptyMockSnapshot('new-project');
  assert.equal(canSubmitInitialBuilderRequest('new-project', fresh), true);
  assert.equal(canSubmitInitialBuilderRequest('other-project', fresh), false);
  assert.equal(canSubmitInitialBuilderRequest('new-project', {...fresh,activeRequestId:'in-flight'}), false);
  const reviewedImport = { prompt: 'Rebuild my selected website pages from approved import 00000000-0000-4000-8000-000000000001.' };
  assert.equal(canSubmitInitialBuilderRequest('project', client.snapshot, reviewedImport), true, 'A user-reviewed page batch can continue an existing project');
  assert.equal(canSubmitInitialBuilderRequest('project', { ...client.snapshot, activeRequestId: 'active' }, reviewedImport), false);
  assert.equal(canSubmitInitialBuilderRequest('project', { ...client.snapshot, historyLoaded: false }, reviewedImport), false);
  assert.equal(canSubmitInitialBuilderRequest('other-project', client.snapshot, reviewedImport), false);
});

test('real production bootstrap keeps automatic submission blocked while resume history is delayed', async t => {
  const {client}=fixture();
  client.snapshot={...emptyMockSnapshot('project'),historyLoaded:false};
  clearBuilderAccessToken();
  let ready!:()=>void,release!:()=>void;
  const metadataReady=new Promise<void>(resolve=>{ready=resolve;});
  const historyReady=new Promise<void>(resolve=>{release=resolve;});
  t.mock.method(globalThis,'fetch',async (url: RequestInfo | URL)=>{
    const pathname=new URL(String(url),'https://fixture.test').pathname;
    if(pathname==='/api/auth/token')return Response.json({token:'synthetic-builder-token'});
    if(pathname==='/api/projects/project')return Response.json({_id:'project',aiProjectId:'ai',sessionId:'session',status:'active',description:'Build Gather Round',hasSuccessfulBuild:false});
    if(pathname==='/api/projects/project/tasks')return Response.json({tasks:[]});
    if(pathname==='/api/project/resume/ai'){
      await historyReady;
      return Response.json({sessionId:'session',isAiActive:false,history:[{role:'human',content:'Build Gather Round',requestId:'original'}]});
    }
    throw Error(`Unexpected fixture request ${pathname}`);
  });
  const loading=loadProductionBootstrap('project',0,project=>{
    client.snapshot={...client.snapshot,sessionId:project.sessionId,aiProjectId:project.aiProjectId};
    ready();
  });
  try{
    await metadataReady;
    assert.equal(client.snapshot.messages.length,0);
    assert.equal(canSubmitInitialBuilderRequest('project',client.snapshot),false);
    release();client.applyBootstrap(await loading);
    assert.equal(client.snapshot.messages[0].text,'Build Gather Round');
    assert.equal(canSubmitInitialBuilderRequest('project',client.snapshot),false);
  } finally {release();await loading;clearBuilderAccessToken();}
});

test('terminal failure appears live exactly once and stays single after persisted history hydration', () => {
  const { client } = fixture();
  client.snapshot.activeRequestId = 'failed';
  const error = 'Stopped after 10 build_project attempts. Changes are preserved.';
  client.reduceWireEvent({type:'error',requestId:'failed',error});
  client.reduceWireEvent({type:'error',requestId:'failed',error});
  assert.equal(client.snapshot.messages.filter((m:any)=>m.kind==='error').length,1);
  assert.equal(client.snapshot.messages.at(-1).text,error);
  assert.equal(client.snapshot.activeRequestId,null);
  client.applyBootstrap({ projectId: 'project', aiProjectId: 'ai', sessionId: 'session', projectStatus: 'active', podStatus: 'ready', hasSuccessfulBuild: false,
    staticPreviewUrl: null, livePreviewUrl: null, messages: normalizeHistory([{role:'assistant',content:error,requestId:'failed',stepId:'generation-error-failed'}]), files:[],references:[],tasks:[],activeRequest:null });
  assert.equal(client.snapshot.messages.filter((m:any)=>m.kind==='error').length,1);
});

test('late failure and terminal status cannot cancel or resubmit a newer prompt', () => {
  const { client } = fixture();
  client.snapshot.activeRequestId = 'new';
  client.snapshot.phase = 'generating';
  client.pendingInput = {requestId:'new',input:{prompt:'Only my new request'}};
  client.reduceWireEvent({type:'error',requestId:'old',error:'Old build failed'});
  client.reduceWireEvent({type:'request_status',requestId:'old',data:{status:'error'}});
  assert.equal(client.snapshot.activeRequestId,'new');
  assert.equal(client.snapshot.phase,'generating');
  assert.equal(client.pendingInput.requestId,'new');
  assert.equal(client.snapshot.messages.at(-1).requestId,'old');
});

test('a newly admitted request recovers its saved terminal error after all live events disappear', async t => {
  const {client}=fixture();
  delete client.scheduleResumePoll;
  client.projectId='project';
  client.resumePollTimer=null;
  client.snapshot={...emptyMockSnapshot('project'),sessionId:'session',aiProjectId:'ai',activeRequestId:'server-request',phase:'building'};
  const previousWindow=globalThis.window;
  const delays:number[]=[];
  Object.defineProperty(globalThis,'window',{configurable:true,value:{setTimeout(_callback:unknown,delay:number){delays.push(delay);return 1;},clearTimeout(){}}});
  t.after(()=>{if(previousWindow)Object.defineProperty(globalThis,'window',{configurable:true,value:previousWindow});else Reflect.deleteProperty(globalThis,'window');clearBuilderAccessToken();});
  clearBuilderAccessToken();
  let historyReads=0;
  const failure='Stopped after 10 build_project attempts. Changes are preserved.';
  t.mock.method(globalThis,'fetch',async(url:RequestInfo|URL,options?:RequestInit)=>{
    assert.equal(options?.method||'GET','GET','recovery must never send a generation command');
    const target=new URL(String(url),'https://fixture.test');
    if(target.pathname==='/api/auth/token')return Response.json({token:'synthetic-builder-token'});
    if(target.pathname==='/api/projects/project')return Response.json({_id:'project',aiProjectId:'ai',sessionId:'session',status:'active',hasSuccessfulBuild:false});
    if(target.pathname==='/api/projects/project/tasks')return Response.json({tasks:[]});
    if(target.pathname==='/api/project/resume/ai'){
      if(target.searchParams.get('stateOnly')==='true')return Response.json({sessionId:'session',isAiActive:false});
      historyReads++;
      return Response.json({sessionId:'session',isAiActive:false,history:[{role:'assistant',content:failure,requestId:'server-request',stepId:'generation-error-server-request'}]});
    }
    throw Error(`Unexpected fixture request ${target.pathname}`);
  });
  client.handleWireSideEffects({type:'request_status',requestId:'server-request',data:{status:'streaming'}});
  assert.deepEqual(delays,[3000],'new work must arm the watcher without a page refresh');
  await client.pollResumeState();
  assert.equal(historyReads,1);
  assert.equal(client.snapshot.activeRequestId,null);
  assert.equal(client.snapshot.messages[0].text,failure);
  assert.equal(client.snapshot.messages[0].kind,'error');
});

test('a recovery read cannot overwrite a new prompt started while it was in flight', async t => {
  const {client}=fixture();
  client.snapshot.aiProjectId='ai';client.snapshot.activeRequestId='old';
  clearBuilderAccessToken();
  let release!:(response:Response)=>void;
  const response=new Promise<Response>(resolve=>{release=resolve;});
  t.mock.method(globalThis,'fetch',async(url:RequestInfo|URL)=>{
    if(String(url).includes('/api/auth/token'))return Response.json({token:'synthetic-builder-token'});
    return response;
  });
  const reading=client.pollResumeState();
  client.requestVersion++;
  client.snapshot.activeRequestId='new';
  client.snapshot.phase='generating';
  release(Response.json({sessionId:'session',isAiActive:false}));
  await reading;
  assert.equal(client.snapshot.activeRequestId,'new');
  assert.equal(client.snapshot.phase,'generating');
  clearBuilderAccessToken();
});

test('a terminal error status without its message keeps history recovery armed', () => {
  const {client}=fixture();
  client.snapshot.activeRequestId='server-request';
  client.resumePollTimer=null;
  let armed=0;client.scheduleResumePoll=()=>{armed++;};
  const event={type:'request_status',requestId:'server-request',data:{status:'error'}};
  client.reduceWireEvent(event);
  client.handleWireSideEffects(event);
  assert.equal(client.snapshot.activeRequestId,'server-request');
  assert.equal(armed,1);
  client.reduceWireEvent({type:'error',requestId:'server-request',error:'The detailed failure'});
  assert.equal(client.snapshot.activeRequestId,null);
  assert.equal(client.snapshot.messages.at(-1).text,'The detailed failure');
});

test('a silent tab reads missed steps during an active build and recovers the completed run without resubmitting it', async t => {
  const { client, sent } = fixture();
  client.snapshot.aiProjectId = 'ai';
  client.snapshot.activeRequestId = 'run';
  client.snapshot.creditsBalance = 41;
  client.snapshot.fileTree = [{ path: 'src/App.tsx' }];
  client.lastRunActivity = Date.now() - 60_000;
  let active = true;
  let historyReads = 0;
  clearBuilderAccessToken();
  t.after(clearBuilderAccessToken);
  t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL, options?: RequestInit) => {
    assert.equal(options?.method ?? 'GET', 'GET');
    const target = new URL(String(url), 'https://fixture.test');
    if (target.pathname === '/api/auth/token') return Response.json({ token: 'fixture' });
    if (target.pathname === '/api/projects/project') return Response.json({ _id: 'project', aiProjectId: 'ai', sessionId: 'session', hasSuccessfulBuild: true });
    if (target.pathname.endsWith('/tasks')) return Response.json({ tasks: [] });
    assert.equal(target.pathname, '/api/project/resume/ai');
    assert.equal(options?.cache, 'no-store');
    const state = { sessionId: 'session', isAiActive: active, activeRequest: active ? { requestId: 'run', status: 'streaming' } : null };
    if (target.search) return Response.json(state);
    historyReads++;
    return Response.json({ ...state, history: active
      ? [{ type: 'run_activity', role: 'run_activity', label: 'Created src/store.css', stepId: 'run-tool-css', requestId: 'run' }]
      : [{ role: 'assistant', content: 'Built Circuit Supply', requestId: 'run' }] });
  });
  await client.pollResumeState();
  assert.equal(client.snapshot.activeRequestId, 'run');
  assert.ok(client.snapshot.messages.some((message: any) => message.activity?.label === 'Created src/store.css'));
  assert.equal(client.snapshot.fileTree[0].path, 'src/App.tsx');
  await client.pollResumeState();
  assert.equal(historyReads, 1, 'ordinary state checks do not repeatedly fetch history');
  active = false;
  await client.pollResumeState();
  assert.equal(client.snapshot.activeRequestId, null);
  assert.equal(client.snapshot.creditsBalance, null, 'use the refreshed workspace balance after missing settlement');
  assert.ok(client.snapshot.messages.some((message: any) => message.text === 'Built Circuit Supply'));
  assert.deepEqual(sent, []);
});

test('an active tab reconnects a silent transport while a recent heartbeat keeps the connection', () => {
  const { client } = fixture();
  client.authenticated = true;
  client.socket = {};
  client.snapshot.activeRequestId = 'run';
  let reconnects = 0;
  client.scheduleSocketReconnect = () => { reconnects++; };
  client.lastTransportActivity = Date.now();
  client.checkTransportHealth();
  assert.equal(reconnects, 0);
  client.lastTransportActivity -= 80_000;
  client.checkTransportHealth();
  assert.equal(reconnects, 1);
  client.httpTransport = true;
  client.httpStreamAbort = new AbortController();
  client.checkTransportHealth();
  assert.equal(client.httpStreamAbort.signal.aborted, true);
});
