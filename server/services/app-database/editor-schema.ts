import {createHash,randomUUID} from 'node:crypto';
import {parse,toSql} from 'pgsql-ast-parser';
import type {AppDatabaseTableInput,AppDatabaseColumnInput} from '../../../src/types/app-database.js';
import {AppDatabaseQuery} from '../../models/AppDatabase.mongoose.js';
import {AppDatabaseError,appIdentifier} from './config.js';
import {withProjectTransaction} from './postgres.js';
import {applyDatabaseMigration,parseTableDefinitions} from './schema.js';
import {requireProjectBackend} from './service.js';
import {signDatabaseReview,verifyDatabaseReview} from './reviews.js';
function fail():never {throw new AppDatabaseError('Supported managed SQL: CREATE TABLE with typed columns, ALTER TABLE ADD nullable COLUMN, CREATE [UNIQUE] INDEX on named columns, or CREATE VIEW as a simple projection of one managed table. Grants, raw policies, defaults, expressions, destructive DDL and protected schemas are not supported.','APP_DATABASE_MANAGED_SQL_REQUIRED');}
const keys=(value:any,allowed:string[])=>{if(!value||typeof value!=='object'||Object.keys(value).some(key=>!allowed.includes(key)))fail();};
const relation=(value:any)=>{keys(value,['name','schema']);if(value.schema&&value.schema!=='app')fail();return appIdentifier(value.name);};
const types:Record<string,AppDatabaseColumnInput['type']>={text:'text',integer:'integer',int:'integer',boolean:'boolean',bool:'boolean',uuid:'uuid',timestamptz:'timestamp','timestamp with time zone':'timestamp',numeric:'decimal',decimal:'decimal',jsonb:'json','double precision':'number'};
function column(value:any):AppDatabaseColumnInput {
  keys(value,['kind','name','dataType','constraints']);keys(value.name,['name']);keys(value.dataType,['name']);
  if(value.kind!=='column'||!types[value.dataType.name]||(value.constraints??[]).some((constraint:any)=>{keys(constraint,['type']);return !['not null','null'].includes(constraint.type);} ))fail();
  return {name:appIdentifier(value.name.name),type:types[value.dataType.name],nullable:!(value.constraints??[]).some((constraint:any)=>constraint.type==='not null')};
}
export function translateManagedSql(sql:unknown,definitions:AppDatabaseTableInput[]) {
  if(typeof sql!=='string'||!sql.trim()||Buffer.byteLength(sql)>16384)fail();
  let statements:any[];try{statements=parse(sql as string);}catch{fail();}
  if(statements!.length!==1)fail();const statement=statements![0];let table:AppDatabaseTableInput;
  if(statement.type==='create table') {
    keys(statement,['type','name','columns']);const name=relation(statement.name);if(definitions.some(table=>table.name===name))throw new AppDatabaseError('This table already exists. Inspect its definition before changing it.');
    if(!Array.isArray(statement.columns))fail();table={name,access:'private',columns:statement.columns.map(column)};
  }else if(statement.type==='alter table') {
    keys(statement,['type','table','changes']);const name=relation(statement.table),prior=definitions.find(table=>table.name===name&&!table.viewOf);if(!prior||statement.changes?.length!==1)fail();
    const change=statement.changes[0];keys(change,['type','column']);if(change.type!=='add column')fail();const added=column(change.column);if(!added.nullable)throw new AppDatabaseError('Added columns must be nullable to preserve existing records.');table={...prior,columns:[...prior.columns,added]};
  }else if(statement.type==='create index') {
    keys(statement,['type','unique','indexName','table','expressions']);const name=relation(statement.table),prior=definitions.find(table=>table.name===name&&!table.viewOf);if(!prior||!Array.isArray(statement.expressions))fail();keys(statement.indexName,['name']);
    const columns=statement.expressions.map((entry:any)=>{keys(entry,['expression']);keys(entry.expression,['type','name']);if(entry.expression.type!=='ref')fail();return appIdentifier(entry.expression.name);});
    table={...prior,indexes:[...(prior!.indexes??[]),{name:appIdentifier(statement.indexName.name),columns,unique:statement.unique===true}]};
  }else if(statement.type==='create view') {
    keys(statement,['type','name','query']);const name=relation(statement.name);if(definitions.some(table=>table.name===name))fail();const query=statement.query;keys(query,['type','columns','from']);if(query.type!=='select'||query.from?.length!==1||!Array.isArray(query.columns))fail();keys(query.from[0],['type','name']);if(query.from[0].type!=='table')fail();const source=relation(query.from[0].name),prior=definitions.find(table=>table.name===source&&!table.viewOf);if(!prior)fail();
    let names=query.columns.map((entry:any)=>{keys(entry,['expr']);keys(entry.expr,['type','name']);if(entry.expr.type!=='ref')fail();return entry.expr.name;});
    if(names.length===1&&names[0]==='*')names=prior!.columns.map(column=>column.name);
    if(new Set(names).size!==names.length||names.some((name:string)=>!['id','created_at','user_id'].includes(name)&&!prior!.columns.some(column=>column.name===name)))fail();
    table={name,access:prior!.access,viewOf:source,columns:prior!.columns.filter(column=>names.includes(column.name))};
  }else return fail();
  return {sql:toSql.statement(statement),tables:parseTableDefinitions([table!])};
}
async function prepared(projectId:string,sql:unknown) {
  await requireProjectBackend(projectId);
  return withProjectTransaction(projectId,'owner',async client=>{
    const revision=(await client.query('SELECT revision FROM bump_internal.state')).rows[0].revision,definitions=(await client.query('SELECT definition FROM bump_internal.tables ORDER BY name')).rows.map(row=>row.definition);
    return {...translateManagedSql(sql,definitions),revision};
  },undefined,true);
}
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export async function reviewEditorSchema(projectId:string,actor:string,input:any) {
  const migration=await prepared(projectId,input?.sql),binding=await requireProjectBackend(projectId);
  return {...migration,token:signDatabaseReview(projectId,actor,'editor-schema',{hash:hash(migration),authEpoch:binding.authEpoch}),instructions:['This SQL is translated to a verified additive Bump migration, never executed as raw owner SQL.','New tables are private with generated id/created_at/user_id and enforced RLS. Change policies through managed definitions.','View projections include generated identity/ownership fields and inherit source RLS. Index names are local managed names, prefixed by their table in PostgreSQL.','Inspect the proposed definition. A schema/backend change invalidates this review. Schema operations are atomic and cannot be stopped from the read-query cancel control.']};
}
export async function executeEditorSchema(projectId:string,actor:string,input:any) {
  if(!input||Object.keys(input).some(key=>!['id','sql','reviewToken','confirmed'].includes(key))||!/^[a-f0-9-]{36}$/.test(input.id)||input.confirmed!==true)throw new AppDatabaseError('Review and confirm this managed migration.');
  const reviewed=verifyDatabaseReview(input.reviewToken,projectId,actor,'editor-schema'),migration=await prepared(projectId,input.sql),binding=await requireProjectBackend(projectId);
  if(reviewed.hash!==hash(migration)||reviewed.authEpoch!==binding.authEpoch)throw new AppDatabaseError('Schema, SQL or backend changed after review. Review again.','APP_DATABASE_REVIEW_REQUIRED',409);
  await AppDatabaseQuery.init();try{await AppDatabaseQuery.create({projectId,actor,id:input.id,mode:'schema',status:'running',tables:migration.tables.map(table=>table.name),hash:hash(migration),expiresAt:new Date(Date.now()+7*86400000)});}catch(error:any){if(error.code===11000)throw new AppDatabaseError('This migration request already ran. Inspect the schema before retrying.','APP_DATABASE_CONFLICT',409);throw error;}
  const started=performance.now();
  try{const result=await applyDatabaseMigration(projectId,migration.tables,migration.revision);await AppDatabaseQuery.updateOne({projectId,id:input.id},{$set:{status:'completed',durationMs:Math.round(performance.now()-started)}});return result;}
  catch(error){await AppDatabaseQuery.updateOne({projectId,id:input.id},{$set:{status:'failed',durationMs:Math.round(performance.now()-started),errorCode:error instanceof AppDatabaseError?error.code:'APP_DATABASE_MIGRATION_FAILED'}});throw error;}
}
