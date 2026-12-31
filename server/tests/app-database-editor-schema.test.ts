import test from 'node:test';
import assert from 'node:assert/strict';
import {translateManagedSql} from '../services/app-database/editor-schema.js';
test('editor schema SQL translates only the managed additive subset with private defaults',()=>{
  const table=translateManagedSql('CREATE TABLE app.tasks(title text NOT NULL, done boolean)',[]).tables[0];
  assert.equal(table.access,'private');assert.equal(table.columns[0].nullable,false);assert.equal(table.columns[1].nullable,true);
  const added=translateManagedSql('ALTER TABLE app.tasks ADD COLUMN detail text',[table]).tables[0];assert.equal(added.columns.length,3);
  const indexed=translateManagedSql('CREATE UNIQUE INDEX title_unique ON app.tasks(title)',[added]).tables[0];assert.deepEqual(indexed.indexes,[{name:'title_unique',columns:['title'],unique:true}]);
  const view=translateManagedSql('CREATE VIEW app.task_titles AS SELECT title FROM app.tasks',[indexed]).tables[0];assert.equal(view.viewOf,'tasks');assert.equal(view.access,'private');assert.deepEqual(view.columns,[table.columns[0]]);
  for(const sql of ['CREATE TABLE auth.users(secret text)','CREATE TABLE app.escape(id uuid)','CREATE TABLE app.tasks(title text DEFAULT current_user)','CREATE TABLE app.escape(v text); GRANT ALL ON app.tasks TO PUBLIC','ALTER TABLE app.tasks DROP COLUMN title','ALTER TABLE app.tasks ADD COLUMN required text NOT NULL','CREATE INDEX escape ON app.tasks(pg_read_file(title))','CREATE VIEW app.escape AS SELECT current_user FROM app.tasks','CREATE VIEW app.escape AS SELECT title FROM auth.users','CREATE VIEW app.escape AS SELECT title FROM app.tasks WHERE true'])assert.throws(()=>translateManagedSql(sql,[table]),sql);
});
