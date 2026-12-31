import assert from 'node:assert/strict';
import test from 'node:test';
import { validateAppSql, sqlParameters } from '../services/app-database/sql.js';
import { parseTableDefinitions } from '../services/app-database/schema.js';
test('application SQL permits parameterized reads, aggregates, joins and bounded DML', () => {
  for (const sql of ['SELECT id,content FROM app.notes WHERE id=$1 LIMIT 20', 'SELECT count(*) FROM app.notes', 'SELECT n.id,p.title FROM app.notes n JOIN app.posts p ON n.id=p.id', 'SELECT lower(content) FROM app.notes']) assert.ok(validateAppSql(sql,'read').tables.length);
  for (const sql of ['INSERT INTO app.notes(content) VALUES($1) RETURNING id', 'UPDATE app.notes SET content=$1 WHERE id=$2 RETURNING id', 'DELETE FROM app.notes WHERE id=$1']) assert.ok(validateAppSql(sql,'write').tables.length);
});
test('SQL read tool rejects mutations, administrative objects, functions and unsupported escape paths', () => {
  for (const sql of ["SELECT pg_read_file('/etc/passwd') FROM app.notes", 'SELECT pg_sleep(60) FROM app.notes', 'SELECT * FROM auth.users', 'SELECT * FROM public.notes', 'SELECT * FROM pg_catalog.pg_authid', "SELECT 'notes'::regclass FROM app.notes", "SELECT content::app.secret FROM app.notes", "SELECT set_config('bump.user_id','victim',true) FROM app.notes", 'SELECT * INTO app.copy FROM app.notes', 'SELECT * FROM app.notes FOR UPDATE', 'WITH x AS (DELETE FROM app.notes RETURNING *) SELECT * FROM x', 'SELECT * FROM app.notes; DELETE FROM app.notes', 'DELETE FROM app.notes WHERE id=$1', 'COPY app.notes TO STDOUT', 'SELECT pg_catalog.count(*) FROM app.notes']) assert.throws(()=>validateAppSql(sql,'read'),Error,sql);
  assert.throws(()=>validateAppSql('UPDATE app.notes SET content=$1','write'));
  assert.throws(()=>validateAppSql('DELETE FROM app.notes','write'));
});
test('managed migrations accept bounded explicit models and reject credentials, reserved fields and unsupported changes', () => {
  assert.equal(parseTableDefinitions([{ name: 'orders', access: 'private', columns: [{ name: 'amount', type: 'decimal', nullable: false }] }])[0].columns[0].type,'decimal');
  for (const value of [[], [{ name: 'notes', access: 'public_write', columns: [] }], [{ name: 'auth.users', access: 'private', columns: [] }], [{ name: 'notes', access: 'private', columns: [{ name: 'user_id', type: 'text', nullable: false }] }], [{ name: 'notes', access: 'private', columns: [], connectionString: 'forbidden' }]]) assert.throws(()=>parseTableDefinitions(value));
  assert.throws(()=>sqlParameters(Array.from({length:101},()=>null)));
});
