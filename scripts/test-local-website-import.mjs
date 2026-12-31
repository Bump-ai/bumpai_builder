// Real local MongoDB/Redis and application routes/tools; source HTTP and runner writes are fixtures.
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { once } from 'node:events';
import express from 'express';
import mongoose from 'mongoose';
import sharp from 'sharp';
import { localEnvironment } from './local-env.mjs';
const env = localEnvironment();
const mongo = new URL(env.MONGODB_URI);
assert.ok(['127.0.0.1', 'localhost'].includes(mongo.hostname), 'Only local MongoDB is allowed');
const database = 'bump_website_import_test_' + randomBytes(6).toString('hex');
mongo.pathname = '/' + database;
Object.assign(process.env, env, { NODE_ENV: 'test', BUMPAI_ENVIRONMENT: database, REDIS_URI: '', WEBSITE_IMPORT_WORKER_TOKEN: randomBytes(32).toString('hex') });
const { createWebsiteImportTools } = await import('../server/tools/WebsiteImportTools.ts');
const { RemoteExecutionService } = await import('../server/services/RemoteExecutionService.ts');
process.env.REDIS_URI = env.REDIS_URI;
const { WebsiteCrawler } = await import('../server/services/website-import/crawler.ts');
const { websiteImports } = await import('../server/routes/websiteImportRoutes.ts');
const { default: Job } = await import('../server/models/WebsiteImport.mongoose.ts');
const { default: Project } = await import('../server/models/ProjectMetadata.mongoose.ts');
const { prepareWebsiteReferenceBuild } = await import('../server/services/website-import/build.ts');
const requests = [];
const source = 'https://studio.fixture.test';
const png = await sharp({ create: { width: 2, height: 2, channels: 4, background: '#557755' } }).png().toBuffer();
const held = new Map();
let refuseCapture = false;
const worker = express(); worker.use(express.json());
worker.post('/crawl', async (req, res) => {
  assert.equal(req.headers.authorization, `Bearer ${process.env.WEBSITE_IMPORT_WORKER_TOKEN}`);
  if (refuseCapture && req.body.operation === 'capture') {
    refuseCapture = false;
    return res.status(503).json({ code: 'BUSY' });
  }
  const slot = held.get(new URL(req.body.url).origin);
  if (slot) { slot.arrived(); await slot.wait; }
  const crawler = new WebsiteCrawler(req.body.url, { paceMs: 0, io: {
    resolveHostname: async () => [{ address: '93.184.216.34', family: 4 }],
    request: async options => {
      const path = String(options.path); requests.push(path);
      const body = path === '/robots.txt' ? Buffer.from('User-agent: *\nAllow: /') : path === '/garden.png' ? png : Buffer.from(`<html><head><title>Studio ${path}</title></head><body><h1>Garden Studio</h1><p>Beautiful garden design for local families and communities.</p><a href="/about">About</a><a href="/services">Services</a><img src="/garden.png"></body></html>`);
      return { statusCode: 200, headers: { 'content-type': path === '/robots.txt' ? 'text/plain' : path === '/garden.png' ? 'image/png' : 'text/html', 'content-length': String(body.length) }, body: Readable.from([body]) };
    },
  } });
  try { res.json(req.body.operation === 'discover' ? await crawler.discover(req.body.url) : await crawler.capture(req.body.candidates)); }
  catch (error) { res.status(422).json({ error: error.message }); }
});
const workerServer = worker.listen(0, '127.0.0.1'); await once(workerServer, 'listening');
process.env.WEBSITE_IMPORT_WORKER_URL = `http://127.0.0.1:${workerServer.address().port}`;
const app = express(); app.use(express.json());
app.use((req, _res, next) => { req.userId = req.headers['x-test-user'] || 'local|import-owner'; next(); });
app.use('/imports', websiteImports);
const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
const root = `http://127.0.0.1:${server.address().port}/imports`;
async function call(path, body, user = 'local|import-owner') {
  const response = await fetch(root + path, { signal: AbortSignal.timeout(15_000), method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', 'x-test-user': user }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
}
const discover = (url, user) => call('/discover', { url, permission: true }, user);
const assertBusy = (response, message) => {
  assert.equal(response.status, 503, JSON.stringify(response.body));
  assert.equal(response.body.fields.code, 'WEBSITE_IMPORT_BUSY');
  assert.match(response.body.error, message);
};
async function checkCapacity() {
  const pending = [];
  async function occupy(slot) {
    const url = `https://slot-${slot}.fixture.test`;
    const arrived = Promise.withResolvers(), wait = Promise.withResolvers();
    held.set(url, { arrived: arrived.resolve, wait: wait.promise, release: wait.resolve });
    const result = discover(url, `local|slot-${slot}`);
    pending.push(result);
    await Promise.race([arrived.promise, result.then(r => assert.fail(`Slot ${slot} was rejected before it reached the worker: ${JSON.stringify(r)}`))]);
    return { result, release: wait.resolve, url };
  }
  try {
    const first = await occupy(1);
    assertBusy(await discover('https://other.fixture.test', 'local|slot-1'), /account or website/);
    assertBusy(await discover(first.url, 'local|different-user'), /account or website/);
    await occupy(2);
    await occupy(3);
    const before = requests.length;
    assertBusy(await discover('https://slot-4.fixture.test', 'local|slot-4'), /at capacity/);
    assert.equal(requests.length, before, 'The fourth operation made no source requests');
    first.release();
    assert.equal((await first.result).status, 200);
    assert.equal((await discover('https://slot-4.fixture.test', 'local|slot-4')).status, 200, 'A finished operation frees a slot');
  } finally {
    for (const slot of held.values()) slot.release();
    held.clear();
    const results = await Promise.allSettled(pending);
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason;
      assert.equal(result.value.status, 200);
    }
  }
}
let exitCode = 0;
try {
  await mongoose.connect(mongo.href);
  const id = new mongoose.Types.ObjectId();
  const project = await Project.create({ workspaceId: new mongoose.Types.ObjectId(), userId: 'local|import-owner', creatorId: 'local|import-owner', name: 'Import fixture', aiProjectId: id, projectPath: '/fixture/' + id });
  assert.equal((await call('/discover', { url: source, permission: false })).status, 422);
  assert.equal(requests.length, 0);
  const discovery = await call('/discover', { url: source, permission: true });
  assert.equal(discovery.status, 200, JSON.stringify(discovery.body));
  assert.deepEqual(requests, ['/robots.txt', '/']);
  const job = discovery.body.id;
  assert.equal((await call('/' + job, undefined, 'local|other')).status, 404);
  assert.equal((await call(`/${job}/capture`, { candidateIds: [randomUUID()] })).status, 422);
  const selection = discovery.body.candidates.slice(0, 2).map(c => c.id);
  refuseCapture = true;
  assertBusy(await call(`/${job}/capture`, { candidateIds: selection }), /at capacity/);
  assert.equal((await call('/' + job)).body.status, 'selecting', 'A busy worker leaves the page review open');
  assert.deepEqual(requests, ['/robots.txt', '/']);
  const captured = await call(`/${job}/capture`, { candidateIds: selection });
  assert.equal(captured.status, 200, JSON.stringify(captured.body));
  const count = requests.length;
  assert.equal((await call(`/${job}/capture`, { candidateIds: selection })).status, 200);
  assert.equal(requests.length, count, 'Ready capture is idempotent; no repeat source requests');
  const bound = await call(`/${job}/bind/${project._id}`, {});
  assert.equal(bound.status, 200, JSON.stringify(bound.body));
  await prepareWebsiteReferenceBuild(String(id), job, false);
  const preparedProject = await Project.findById(project._id).lean();
  assert.ok(preparedProject.initialBuildImages.completedAt);
  assert.deepEqual(preparedProject.initialBuildImages.generated, []);
  await assert.rejects(prepareWebsiteReferenceBuild(String(id), randomUUID(), false), /unavailable/);
  const tools = createWebsiteImportTools(String(id), 'local|import-owner');
  const run = (name, args = {}) => tools.find(t => t.name === name).execute(args);
  const summary = await run('get_website_import'); assert.equal(summary.pages.length, 2);
  assert.equal((await run('read_imported_page', { page_id: selection[1] })).success, true);
  assert.equal((await run('read_imported_page', { page_id: randomUUID() })).success, false);
  const writes = [];
  RemoteExecutionService.writeBase64File = async (projectId, path, data) => { writes.push({ projectId, path, data }); };
  const assets = await run('list_import_assets'); assert.equal(assets.assets.length, 1);
  assert.deepEqual(Buffer.from(writes[0].data, 'base64'), png);
  assert.equal(writes[0].projectId, String(id));
  const other = createWebsiteImportTools(String(id), 'local|other');
  await assert.rejects(other.find(t => t.name === 'get_website_import').execute({}), /owner|admin|backend/i);
  const review = await run('request_import_pages'); assert.equal(review.pages.length, 1);
  const reviewId = new URL(review.reviewUrl, 'http://localhost').searchParams.get('websiteImport');
  const pending = await call('/' + reviewId); assert.equal(pending.body.targetProjectId, String(project._id));
  assert.equal(pending.body.candidates.length, 1);
  assert.equal(requests.length, count, 'Agent tools do not make source HTTP requests');
  await Job.updateOne({ _id: reviewId }, { $set: { expiresAt: new Date(0) } });
  assert.equal((await call('/' + reviewId)).status, 404);
  await checkCapacity();
  console.log('PASS capacity: three concurrent imports; fourth refused; same user/origin refused; slots released; busy capture can retry the same selection.');
  console.log('PASS local API/tool integration: persisted discovery, reviewed capture, idempotency, project binding, cross-user denial, approved page reads, image staging, additional-page review, expiry. No public website requests.');
} catch (error) { console.error(error); exitCode = 1; }
finally {
  if (mongoose.connection.readyState === 1 && mongoose.connection.name === database && /^bump_website_import_test_[a-f0-9]{12}$/.test(database)) await mongoose.connection.dropDatabase();
  await mongoose.disconnect(); server.close(); workerServer.close();
  process.exit(exitCode);
}
