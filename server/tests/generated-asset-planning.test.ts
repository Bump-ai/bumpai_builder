import test from 'node:test';
import assert from 'node:assert/strict';
import { AIMessage } from '@langchain/core/messages';
import { ChatGoogleGenerativeAI } from '@langchain/google-genai';
import { generateVisualAssetPlan } from '../services/PlanningService.js';
import { validateAppImageSlots } from '../services/AppImagePlan.js';
import { readFile } from 'node:fs/promises';
import { transform } from 'esbuild';
import vm from 'node:vm';
import path from 'node:path';
import { Mutex } from 'async-mutex';

/** Execute the actual tool with isolated persistence/image boundaries, without starting API singletons. */
async function imageToolFixture(options: {saved?:any;fail?:boolean;aborted?:boolean} = {}) {
  let saved=options.saved, writes=0, plans=0, preparations=0;
  const source=await readFile(new URL('../tools/PrepareAppImagesTool.ts',import.meta.url),'utf8');
  const compiled=await transform(source,{loader:'ts',format:'cjs',target:'node24'});
  const exported={exports:{}};
  const dependencies:any={
    'node:path':path, 'async-mutex':{Mutex},
    '../models/ProjectMetadata.mongoose.js':{__esModule:true,default:{findOne:()=>({select:()=>({lean:async()=>({initialBuildImages:saved})})}),updateOne:async(_q:any,update:any)=>{writes++;saved=update.$set.initialBuildImages;return {matchedCount:1};}}},
    '../services/SocketManager.js':{sendToSession(){}},
    '../services/AppImagePlan.js':{validateAppImageSlots},
    '../services/PlanningService.js':{generateVisualAssetPlan:async()=>{plans++;return {assets:[],reason:'No imagery is needed.'};}},
    '../services/BuildImagePreparation.js':{prepareAppImages:async()=>{preparations++;if(options.aborted)throw Error('AbortError');return {assets:[],failures:options.fail?1:0};}},
  };
  vm.runInNewContext(compiled.code,{module:exported,exports:exported.exports,require:(name:string)=>{if(!(name in dependencies))throw Error(`Unexpected dependency ${name}`);return dependencies[name];},process:{env:{}},Date,console});
  const Tool=(exported.exports as any).PrepareAppImagesTool;
  const create=(approved=false)=>new Tool('/work/project-fixture','session',approved);
  return {create,stats:()=>({saved,writes,plans,preparations})};
}

test('a zero-image decision persists across repair instances without another planner or preparation', async()=>{
  const f=await imageToolFixture(),first=f.create();
  first.configureFirstBuildPlanner({prompt:'Build an events app',modelId:'fixture',apiKey:'fixture',conversationId:'fixture'});
  assert.equal((await first.execute({})).decisionRecorded,true);
  const repair=f.create();assert.equal(await repair.restoreFirstBuildDecision(),true);
  assert.equal((await repair.execute({})).decisionRecorded,true);
  assert.equal(f.stats().writes,1);assert.equal(f.stats().plans,1);assert.equal(f.stats().preparations,1);
});

test('restoration preserves exact image URLs and does not replace a newly approved Plan', async()=>{
  const generated=[{assetKey:'hero',title:'Hero',purpose:'Header',publicUrl:'https://assets.example.test/exact-hash.png',publicPath:'public/generated-assets/exact-hash.png'}];
  const f=await imageToolFixture({saved:{completedAt:new Date(),reason:'Requested hero.',generated}}),repair=f.create();
  assert.equal(await repair.restoreFirstBuildDecision(),true);
  assert.equal((await repair.execute({})).generated[0].publicUrl,generated[0].publicUrl);
  assert.equal(repair.generatedCount,0);
  assert.equal(await f.create(true).restoreFirstBuildDecision(),false);
  assert.equal(f.stats().plans,0);assert.equal(f.stats().preparations,0);
});

test('explicit image slots on an unverified app do not replan from its original prompt', async()=>{
  const f=await imageToolFixture(),tool=f.create();
  tool.configureFirstBuildPlanner({prompt:'Old creator request',modelId:'fixture',apiKey:'fixture',conversationId:'fixture'});
  await tool.execute({slots:[{assetKey:'new-hero',title:'Requested hero',prompt:'A newly requested illustration',purpose:'Header'}],reason:'The current request asks for a new header image.'});
  assert.equal(f.stats().plans,0);
  assert.equal(f.stats().preparations,1);
  assert.equal(f.stats().writes,0,'a later image edit must not overwrite the initial decision receipt');
});

test('failed and aborted image preparation cannot create a completed decision receipt', async()=>{
  for(const options of [{fail:true},{aborted:true}]){
    const f=await imageToolFixture(options),tool=f.create();
    tool.configureFirstBuildPlanner({prompt:'Build an app',modelId:'fixture',apiKey:'fixture',conversationId:'fixture'});
    if(options.aborted)await assert.rejects(tool.execute({}),/AbortError/);
    else assert.equal((await tool.execute({})).decisionRecorded,false);
    assert.equal(tool.decisionRecorded,false);assert.equal(f.stats().writes,0);
    assert.equal(await f.create().restoreFirstBuildDecision(),false);
  }
});

test('image keys remain unique after filename normalization', () => {
  const slot = { title: 'Watch', prompt: 'A fictional watch', purpose: 'Catalog card' };
  assert.throws(() => validateAppImageSlots([
    { ...slot, assetKey: 'Watch Blue' },
    { ...slot, assetKey: 'watch-blue' },
  ]), /duplicated/);
});

test('Plan mode can explicitly choose zero images without keyword matching', async (context) => {
  const invoke = context.mock.method(ChatGoogleGenerativeAI.prototype, 'invoke', async () => new AIMessage(JSON.stringify({
    needsImages: false, reason: 'The requested app is a data table.', assets: [],
  })));
  const decision = await generateVisualAssetPlan('Build an invoice dashboard', '# Invoice dashboard', {}, 'gemini-3.8-flash', 'test-key');
  assert.equal(invoke.mock.callCount(), 1);
  assert.equal(decision.needsImages, false);
  assert.deepEqual(decision.assets, []);
});

test('Plan mode accepts structured product-specific image slots', async (context) => {
  let instructions = '';
  context.mock.method(ChatGoogleGenerativeAI.prototype, 'invoke', async (messages: Array<[string, string]>) => {
    instructions = messages[0][1];
    return new AIMessage(JSON.stringify({
      needsImages: true, reason: 'A fictional catalog needs product photography.',
      assets: [
        { assetKey: 'watch-blue', title: 'Blue watch', prompt: 'Blue fictional wristwatch on a neutral studio background', purpose: 'Blue watch catalog card', aspectRatio: '4:3' },
        { assetKey: 'watch-gold', title: 'Gold watch', prompt: 'Gold fictional wristwatch on a neutral studio background', purpose: 'Gold watch catalog card', aspectRatio: '4:3' },
      ],
    }));
  });
  const decision = await generateVisualAssetPlan('Build a fictional watch store', '# Two sample watches', {}, 'gemini-3.8-flash', 'test-key');
  assert.deepEqual(decision.assets.map(asset => asset.assetKey), ['watch-blue', 'watch-gold']);
  assert.match(instructions, /zero to eight new raster images/i);
  assert.match(instructions, /Preserve supplied and existing originals/);
});

test('invalid structured image decisions fail rather than silently inventing catalog images', async (context) => {
  context.mock.method(ChatGoogleGenerativeAI.prototype, 'invoke', async () => new AIMessage(JSON.stringify({
    needsImages: true, reason: 'Catalog', assets: [],
  })));
  await assert.rejects(
    generateVisualAssetPlan('Build a shop', '# Shop', {}, 'gemini-3.8-flash', 'test-key'),
    /inconsistent image slots/,
  );
});

test('Plan image decisions need an available coding-model key', async () => {
  await assert.rejects(
    generateVisualAssetPlan('Build a shop', '# Shop', {}, 'gemini-3.8-flash', ''),
    /model key is required/,
  );
});
