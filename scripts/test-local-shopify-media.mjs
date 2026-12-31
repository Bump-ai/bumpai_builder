// Real project-scoped storage reads; simulated Shopify responses. No merchant credentials.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import mongoose from 'mongoose';
const suffix = randomUUID().replaceAll('-', '');
const database = 'shopify_media_qa_' + suffix;
const bucketName = 'shopify-media-qa-' + suffix;
Object.assign(process.env, { BUMP_LOCAL_MODE: 'true', NODE_ENV: 'test', GCP_BUCKET_NAME: bucketName,
  BUMP_LOCAL_STORAGE_ORIGIN: process.env.BUMP_SHOPIFY_TEST_STORAGE_ORIGIN || 'http://127.0.0.1:14443' });
const { addShopifyProductImages, shopifyImagesInput } = await import('../server/services/shopify/images.ts');
const { shopifyFail } = await import('../server/services/shopify/connection.ts');
const { createStorage } = await import('../server/local/storage.ts');
const { default: GeneratedAsset } = await import('../server/models/GeneratedAsset.mongoose.ts');
const { agentPermissionForTool } = await import('../src/lib/builder/agent-permissions.ts');
const { describeRunTool, connectorTimelineResult } = await import('../server/services/runTimeline.ts');
const project = { _id: new mongoose.Types.ObjectId(), aiProjectId: new mongoose.Types.ObjectId(), userId: 'local|media-owner' };
const attachment = suffix + '-logo.png';
const storagePath = `projects/user-local_media-owner/project-${project.aiProjectId}/chat-images/${attachment}`;
const bytes = await readFile(new URL('../public/logo.png', import.meta.url));
const productId = 'gid://shopify/Product/123';
const domain = 'media-qa.myshopify.com';
const image = { id: 'gid://shopify/MediaImage/456', fileStatus: 'READY', image: { url: 'https://cdn.shopify.com/fixture.png' } };
const files = new Map(), gallery = new Set(['gid://shopify/MediaImage/999']);
let status = 'READY', uploads = 0, creations = 0, deny = false, confirm = true;
const nativeFetch = globalThis.fetch;
globalThis.fetch = async (target, init) => {
  assert.equal(target, 'https://shopify-staged-uploads.storage.googleapis.com/fixture');
  assert.equal(init.headers, undefined, 'Admin credentials are never sent with uploaded bytes');
  assert.ok(init.body instanceof FormData);
  assert.deepEqual(Buffer.from(await init.body.get('file').arrayBuffer()), bytes);
  uploads++;
  return new Response(null, { status: 201 });
};
const admin = async (query, variables) => {
  const action = /^(?:query|mutation) (\w+)/.exec(query)?.[1];
  if (deny) throw shopifyFail('Missing file permission',403);
  if (action === 'ShopifyImageProduct') return {product:{id:productId,title:'Demo Zinc'}};
  if (action === 'ShopifyProductImage') return {files:{nodes:files.has(variables.query.slice(9))?[files.get(variables.query.slice(9))]:[]}};
  if (action === 'ShopifyImageUpload') {
    assert.equal(variables.input[0].resource,'IMAGE');
    return {stagedUploadsCreate:{stagedTargets:[{url:'https://shopify-staged-uploads.storage.googleapis.com/fixture',resourceUrl:'https://shopify-staged-uploads.storage.googleapis.com/fixture/resource',parameters:[]}],userErrors:[]}};
  }
  if (action === 'ShopifyCreateImage') {
    assert.equal(variables.files[0].duplicateResolutionMode,'RAISE_ERROR');
    const row={...image,fileStatus:status}; files.set(variables.files[0].filename,row); creations++;
    return {fileCreate:{files:[row],userErrors:[]}};
  }
  if (action === 'ShopifyImageStatus') return {node:{...image,fileStatus:status}};
  if (action === 'ShopifyAttachImage') {
    assert.deepEqual(Object.keys(variables.files[0]).sort(),['id','referencesToAdd']);
    assert.deepEqual(variables.files[0].referencesToAdd,[productId]);
    if(confirm) gallery.add(image.id);
    return {fileUpdate:{files:[image],userErrors:[]}};
  }
  if (action === 'ShopifyAttachedImage') {
    assert.match(query, /alt image\{url altText\}/);
    return {product:{media:{nodes:confirm?[{id:image.id, alt:'Alt saved in Shopify', image:image.image}]:[]}}};
  }
  throw new Error('Unexpected operation '+action);
};
const bucket = createStorage().bucket(bucketName);
let bucketCreated = false;
try {
  const port = process.env.BUMP_SHOPIFY_TEST_MONGO_PORT || '27018';
  assert.match(port,/^\d{4,5}$/);
  await mongoose.connect('mongodb://127.0.0.1:'+port+'/?directConnection=true',{dbName:database,serverSelectionTimeoutMS:4000});
  await bucket.create(); bucketCreated=true;
  await bucket.file(storagePath).save(bytes,{contentType:'image/png',resumable:false});
  const input=shopifyImagesInput.parse({productId,images:[{attachment,alt:'QA logo'}]});
  assert.equal(agentPermissionForTool('shopify_add_product_images'),'shopifyUpdateProduct');
  assert.throws(()=>shopifyImagesInput.parse({productId,images:[{attachment:'../../private.png'}]}));
  assert.throws(()=>shopifyImagesInput.parse({productId,images:[{filePath:'public/../../private.png'}]}));
  assert.throws(()=>shopifyImagesInput.parse({productId,images:[{filePath:'/app/.env'}]}));
  assert.equal((await addShopifyProductImages(project,domain,admin,input)).success,true);
  const retry=await addShopifyProductImages(project,domain,admin,input);
  assert.equal(retry.success,true); assert.equal(uploads,1); assert.equal(creations,1);
  assert.equal(gallery.size,2,'Existing gallery is preserved');
  const timeline=connectorTimelineResult('shopify_add_product_images',retry,describeRunTool('shopify_add_product_images',input).detail);
  assert.equal(timeline.state,'succeeded'); assert.match(JSON.stringify(timeline),/cdn.shopify.com/);
  const savedImage = timeline.fields.find(field => field.label === 'Saved Shopify images').groups[0];
  assert.equal(savedImage.find(field => field.label === 'Alt text').value, 'Alt saved in Shopify');
  const asset = await GeneratedAsset.create({projectId:project._id,userId:project.userId,batchId:suffix,planRevision:0,assetKey:'logo',title:'Logo',prompt:'Fixture',purpose:'QA',status:'ready',storagePath,mimeType:'image/png',generationModel:'fixture',sequence:0,total:1});
  assert.equal((await addShopifyProductImages(project,domain,admin,{productId,images:[{assetId:String(asset._id),alt:'QA logo'}]})).success,true);
  assert.equal(uploads,1,'Generated asset and attachment with identical bytes converge');
  const foreign={...project,_id:new mongoose.Types.ObjectId(),aiProjectId:new mongoose.Types.ObjectId()};
  assert.equal((await addShopifyProductImages(foreign,domain,admin,{productId,images:[{assetId:String(asset._id)}]})).success,false);
  assert.equal((await addShopifyProductImages(foreign,domain,admin,input)).success,false);
  assert.equal(uploads,1,'Cross-project media never reaches Shopify');
  const privateUrl = await addShopifyProductImages(project,domain,admin,{productId,images:[{url:'https://127.0.0.1/logo.png'}]});
  assert.equal(privateUrl.success,false);
  assert.match(privateUrl.error,/public internet/);
  assert.equal(privateUrl.reconnect,false);
  confirm=false;
  assert.equal((await addShopifyProductImages(project,domain,admin,input)).success,false,'An unconfirmed association cannot report success');
  confirm=true; status='FAILED'; files.clear();
  const failed=await addShopifyProductImages(project,domain,admin,input);
  assert.equal(failed.success,false); assert.match(failed.error,/process/);
  assert.equal(connectorTimelineResult('shopify_add_product_images',failed,describeRunTool('shopify_add_product_images',input).detail).state,'failed');
  status='READY'; files.clear();
  for(const statusCode of [401,403]){
    let reads=0;
    const interrupted=await addShopifyProductImages(project,domain,(query,variables)=>{
      if(query.startsWith('query ShopifyProductImage') && ++reads===2)throw shopifyFail('Authorization changed',statusCode);
      return admin(query,variables);
    },{productId,images:[input.images[0],input.images[0]]});
    assert.equal(interrupted.success,false);assert.equal(interrupted.failedIndex,1);
    assert.equal(interrupted.results[0].success,true,'A completed image survives subsequent authorization failure');
    assert.equal(interrupted.reconnect,statusCode===401);
    if(statusCode===403)assert.equal(interrupted.code,'SHOPIFY_PERMISSION_DENIED');
    const partialTimeline=connectorTimelineResult('shopify_add_product_images',interrupted,describeRunTool('shopify_add_product_images',input).detail);
    assert.equal(partialTimeline.state,'failed');assert.match(JSON.stringify(partialTimeline),/Saved Shopify images/);
  }
  deny=true;
  await assert.rejects(addShopifyProductImages(project,domain,admin,input),/permission/);
  console.log('PASS Shopify media storage ownership, generated assets, append-only gallery, duplicate-free retry, processing/association failure and permission guard');
} finally {
  globalThis.fetch=nativeFetch;
  if(bucketCreated){await bucket.file(storagePath).delete({ignoreNotFound:true});await bucket.delete();}
  if(mongoose.connection.readyState===1&&mongoose.connection.name===database&&/^shopify_media_qa_[a-f0-9]{32}$/.test(database))await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}
