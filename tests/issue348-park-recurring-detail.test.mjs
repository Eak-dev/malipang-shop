import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {workerdFixture} from './helpers/issue348-release-b-fixture.mjs';
import {migrationFiles} from './helpers/migration-files.mjs';

const file='0130_issue348_c_park_recurring_detail.sql';
const family='serial_pilot_release_c_detail_recurring_';
const changed=['ledger_scope','ready_hold','ledger_integrity','ready_integrity',
  'continuation_schema_2','continuation_schema_3'].map(name=>family+name);
const sql=readFileSync(new URL('../migrations/'+file,import.meta.url),'utf8');

test('0130 changes only the two recurring holds and their four exact schema witnesses',t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  for(const migration of migrationFiles({draft:false})){
    if(migration.name===file)break;
    db.exec(readFileSync(migration.url,'utf8'));
  }
  const snapshot=()=>new Map(db.prepare('SELECT name,sql FROM sqlite_schema WHERE sql IS NOT NULL').all()
    .map(row=>[row.name,row.sql]));
  const prior=snapshot();
  db.exec(sql);
  const current=snapshot();
  assert.equal(prior.size,current.size);
  assert.deepEqual([...prior.keys()].filter(name=>prior.get(name)!==current.get(name)).sort(),[...changed].sort());
  for(const name of ['ledger_scope','ready_hold']){
    const query=current.get(family+name);
    assert.match(query,/serial_pilot_release_c_execution_origins sealed/);
    assert.match(query,/adopted.park_bridge_digest=reserved.park_bridge_digest/);
    assert.match(query,/q.c_claim_token=p.c_claim_token AND q.c_epoch_id=p.c_epoch_id/);
    assert.match(query,/json_extract\(sealed.lineage,'\$\.c_source_digest'\)=p.c_source_digest/);
    db.prepare('SELECT 1 FROM '+family+name+' LIMIT 1');
  }
  const ok=name=>db.prepare('SELECT 1 AS ok FROM '+family+name+'_integrity').get()?.ok;
  for(const kind of ['ledger','ready','continuation'])assert.equal(ok(kind),1);
  db.exec(sql);
  assert.deepEqual(snapshot(),current);
  db.exec('DROP VIEW '+family+'ledger_scope');
  db.exec(prior.get(family+'ledger_scope'));
  assert.equal(ok('ledger'),undefined);
  assert.equal(ok('continuation'),undefined);
});

test('0130 compiles both rewritten holds and their exact catalogue under Workerd',async t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  for(const migration of migrationFiles({draft:false}))db.exec(readFileSync(migration.url,'utf8'));
  const productionShape=await workerdFixture(t,db);
  for(const view of ['ledger_scope','ready_hold']){
    const result=await productionShape.prepare('SELECT 1 AS ok FROM '+family+view+' LIMIT 1').all();
    assert.ok(result.success);
    assert.deepEqual(result.results,[]);
  }
  for(const stage of ['ledger','ready','continuation']){
    const witness=await productionShape.prepare('SELECT 1 AS ok FROM '+family+stage+'_integrity').first();
    assert.equal(witness?.ok,1);
  }
});
