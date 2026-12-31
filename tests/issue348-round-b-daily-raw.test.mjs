import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {claim,email,epoch,job,jobId,round,worker} from './helpers/issue348-release-b-fixture.mjs';
import {migrationFiles} from './helpers/migration-files.mjs';
import {
  fenceDigest,
  intercept,
  owner,
  rawGrant,
  rawWorker,
  readyGrant,
  readyWorker,
  require,
  setup,
  setupRawAdmission,
  setupRawLedger,
  setupRawPause,
  setupRawProof,
  setupRawReady
} from './issue348-round-fixtures.mjs';

function completed(h) {
  assert.deepEqual({...h.sql.prepare('SELECT status,attempt_count,lease_token,lease_until,last_error FROM sync_jobs WHERE job_id=?').get(jobId)},
    {status:'PENDING',attempt_count:1,lease_token:null,lease_until:null,last_error:'ISSUE348_RELEASE_B_RAW_READY'});
  assert.equal(h.sql.prepare('SELECT state FROM stable_recovery_operations WHERE epoch_id=?').get(epoch).state,'VERIFIED');
  assert.equal(h.sql.prepare('SELECT next_stage FROM serial_pilot_release_b_daily_ready_results').get().next_stage,'EXPENSE_RAW');
  assert.deepEqual(h.sql.prepare('SELECT * FROM stable_workbook_claims WHERE operation_token=?').get(claim),h.sentinel);
}

test('release B DAILY READY acknowledges at most one exact POST and commits only a verified RAW cursor',async t=>{
  const h=await setup(t);
  h.sql.exec("UPDATE serial_pilot_release_b_writer_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')");
  assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
  assert.equal(h.posts(),1);
  assert.equal((await h.read('SELECT status FROM sync_jobs WHERE job_id=?',jobId)).status,'PROCESSING');
  assert.equal((await h.run('OBSERVE')).outcome,'READY_RECORDED');
  completed(h);
  assert.equal((await h.run('DISPATCH')).outcome,'READY_RECORDED');
  assert.equal(h.posts(),1);
  assert.equal(h.queue.length,0);
});

test('release B DAILY READY reconciles a lost or malformed ACK without another POST',async t=>{
  for(const mode of ['lost','malformed','partial','changed-style','after-send']) await t.test(mode,async t=>{
    const h=await setup(t,mode);
    assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
    assert.equal(h.posts(),1);
    assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
    const result=await h.run('OBSERVE');
    assert.equal(h.posts(),1);
    if(mode==='partial'||mode==='changed-style'||mode==='after-send') {
      assert.equal(result.outcome,'RECONCILE');
      assert.equal(h.sql.prepare('SELECT state FROM stable_recovery_operations WHERE epoch_id=?').get(epoch).state,'ADMITTED');
      assert.equal(h.sql.prepare('SELECT count(*) AS n FROM serial_pilot_release_b_daily_ready_results').get().n,0);
    } else {
      assert.equal(result.outcome,'READY_RECORDED');
      completed(h);
    }
  });
});

test('release B DAILY READY leaves committed attempts and spends inert after a lost D1 reply',async t=>{
  for(const phase of ['attempts','spends']) await t.test(phase,async t=>{
    const h=await setup(t);
    intercept(h,'serial_pilot_release_b_daily_ready_'+phase,async run=>{
      await run();
      throw Error('synthetic committed D1 reply lost');
    });
    assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
    assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
    assert.equal((await h.run('OBSERVE')).outcome,'RECONCILE');
    assert.equal(h.posts(),0);
    assert.ok(await h.read('SELECT attempt_token FROM serial_pilot_release_b_daily_ready_attempts'));
    assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_b_daily_ready_spends')).n,Number(phase==='spends'));
    assert.deepEqual(await h.read('SELECT * FROM stable_workbook_claims WHERE operation_token=?',claim),h.sentinel);
  });
});

test('release B DAILY READY leaves no attempt when the provider proof times out before sending',async t=>{
  const h=await setup(t);
  h.mockReportHealth.mock.mockImplementationOnce(async()=>{throw Error('synthetic Google read timeout');});
  assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
  assert.equal(h.posts(),0);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_b_daily_ready_attempts')).n,0);
  assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
  assert.equal(h.posts(),1);
  assert.equal((await h.run('OBSERVE')).outcome,'READY_RECORDED');
});

test('release B DAILY READY spend rejects same-window source, grant and D1 fence drift',async t=>{
  for(const mode of ['source','grant','schema']) await t.test(mode,async t=>{
    const h=await setup(t);
    intercept(h,'serial_pilot_release_b_daily_ready_spends',async run=>{
      if(mode==='source') h.sql.exec("UPDATE expense_events SET description='changed' WHERE expense_id='exp_b'");
      if(mode==='grant') h.sql.exec("UPDATE serial_pilot_release_b_daily_ready_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')");
      if(mode==='schema') h.sql.exec('DROP TRIGGER serial_pilot_release_b_daily_ready_spend_insert');
      return run();
    });
    assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
    assert.equal(h.posts(),0);
    assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_b_daily_ready_spends')).n,0);
    assert.equal((await h.read('SELECT state FROM stable_recovery_operations WHERE epoch_id=?',epoch)).state,'ADMITTED');
  });
});

test('release B DAILY READY uses a fresh observation grant after the old writer was revoked',async t=>{
  const h=await setup(t,'lost');
  assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
  assert.equal(h.posts(),1);
  h.sql.exec("UPDATE serial_pilot_release_b_daily_ready_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')");
  assert.equal((await h.run('OBSERVE')).outcome,'RECONCILE');
  const attempt=await h.read('SELECT attempt_token FROM serial_pilot_release_b_daily_ready_attempts');
  const observerWorker='78888888-8888-4888-8888-888888888888';
  const observerGrant='8'.repeat(64),observerFence='9'.repeat(64);
  h.env.CF_VERSION_METADATA={id:observerWorker};
  h.env.GOOGLE_SERVICE_ACCOUNT_EMAIL='observer@synthetic-book.iam.gserviceaccount.com';
  const reader=await h.releaseBDailyReadyReaderDigest(h.env.GOOGLE_SERVICE_ACCOUNT_EMAIL);
  h.sql.prepare(`INSERT INTO serial_pilot_release_b_daily_ready_grants
    (grant_digest,round_id,proof_digest,owner_grant_digest,worker_version,reader_digest,external_fence_digest,mode,attempt_token,approved_at,expires_at)
    VALUES(?,?,?,?,?,?,?,'OBSERVE',?,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+5 minutes'))`)
    .run(observerGrant,round,h.selection.proofDigest,owner,observerWorker,reader,observerFence,attempt.attempt_token);
  const selection={...h.selection,grantDigest:observerGrant,externalFenceDigest:observerFence};
  assert.equal((await h.settleReleaseBDailyReady(h.env,selection,observerWorker,'DISPATCH')).outcome,'RECONCILE');
  assert.equal((await h.settleReleaseBDailyReady(h.env,{...selection,externalFenceDigest:fenceDigest},observerWorker,'OBSERVE')).outcome,'RECONCILE');
  assert.equal((await h.settleReleaseBDailyReady(h.env,selection,observerWorker,'OBSERVE')).outcome,'READY_RECORDED');
  assert.equal(h.posts(),1);
  completed(h);
});

test('release B DAILY READY retains the grant at a destination rowid and rolls back an incomplete result',async t=>{
  const h=await setup(t);
  h.sql.exec('PRAGMA recursive_triggers=OFF');
  const attacker='9'.repeat(64);
  assert.throws(()=>h.sql.prepare(`INSERT OR REPLACE INTO serial_pilot_release_b_daily_ready_grants
    (rowid,grant_digest,round_id,proof_digest,owner_grant_digest,worker_version,reader_digest,external_fence_digest,mode,attempt_token,approved_at,expires_at)
    SELECT rowid,?,round_id,proof_digest,owner_grant_digest,worker_version,reader_digest,external_fence_digest,mode,attempt_token,approved_at,expires_at
    FROM serial_pilot_release_b_daily_ready_grants WHERE grant_digest=?`).run(attacker,readyGrant),/release B READY grant fenced/);
  h.sql.exec(`CREATE TRIGGER synthetic_ready_operation_failure BEFORE UPDATE ON stable_recovery_operations
    WHEN NEW.state='VERIFIED' BEGIN SELECT RAISE(ABORT,'synthetic operation failure'); END`);
  assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
  assert.equal(h.posts(),1);
  assert.equal((await h.run('OBSERVE')).outcome,'RECONCILE');
  assert.equal((await h.read('SELECT status FROM sync_jobs WHERE job_id=?',jobId)).status,'PROCESSING');
  assert.equal(await h.read('SELECT next_stage FROM serial_pilot_release_b_daily_ready_results'),null);
  assert.deepEqual(await h.read('SELECT * FROM stable_workbook_claims WHERE operation_token=?',claim),h.sentinel);
});

test('release B DAILY READY in Workerd leaves the old claim fence, with ordinary #296 operations intact',async t=>{
  const h=await setup(t,'ack',true);
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const db=h.env.DB;
  const send=new InvocationBindingBudget({d1:50,queue:1});
  h.env.DB=send.wrapD1(db);
  assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
  assert.equal(h.posts(),1);
  const observe=new InvocationBindingBudget({d1:50,queue:1});
  h.env.DB=observe.wrapD1(db);
  assert.equal((await h.run('OBSERVE')).outcome,'READY_RECORDED');
  t.diagnostic('READY D1 calls (including synthetic proof binding charges): dispatch='+send.snapshot().used.d1+
    ' observe='+observe.snapshot().used.d1);
  h.env.DB=db;
  assert.equal((await h.read('SELECT next_stage FROM serial_pilot_release_b_daily_ready_results')).next_stage,'EXPENSE_RAW');
  assert.equal((await h.read('SELECT status FROM sync_jobs WHERE job_id=?',jobId)).status,'PENDING');
  assert.deepEqual({...await h.read('SELECT * FROM stable_workbook_claims WHERE operation_token=?',claim)},{...h.sentinel});
  await assert.rejects(db.prepare("INSERT OR REPLACE INTO stable_workbook_claims(spreadsheet_id,operation_token,state,created_at,updated_at) VALUES('book','stale-worker','HELD','now','now')").run(),/release B workbook claim retained/);
  await db.prepare("INSERT INTO stable_recovery_epochs VALUES('normal_pilot296_legacy','legacy-book','ARMED','EXPENSE','exp_legacy',1,'now','now')").run();
  await db.prepare("INSERT INTO stable_recovery_operations VALUES('legacy-296-op','normal_pilot296_legacy','ADMITTED','now',NULL)").run();
  await db.prepare("UPDATE stable_recovery_operations SET state='VERIFIED',verified_at='now' WHERE operation_token='legacy-296-op'").run();
  assert.equal((await h.read("SELECT state FROM stable_recovery_operations WHERE operation_token='legacy-296-op'")).state,'VERIFIED');
});

test('Production DAILY READY rejects a proof without its approved original DAILY spend',async t=>{
  const h=await setup(t);
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',STABLE_RECOVERY_GATE_ENABLED:'false',
    MONTHLY_REPORT_OPERATOR_ENABLED:'true'});
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),0);
  assert.equal(h.reads(),0);
});

test('protected DAILY READY records exactly one provider write and one Workerd receipt',async t=>{
  const h=await setup(t,'ack',true,undefined,undefined,true);
  const {runBDailyReady}=await import('../scripts/prod-issue348-b-daily-ready.mjs');
  const {handleAdmin}=require('../dist/admin/handler.js');
  const db=h.env.DB;
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const auth='synthetic-private-token-'.repeat(3);
  const scope={round_id:round,spreadsheet_id:'book'};
  Object.assign(h.env,{ADMIN_TOKEN:auth,ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true'});
  let expected,afterRollover=false;
  const actions=[];
  const ctx={sha:'a'.repeat(40),version:readyWorker,databaseId:'synthetic-d1',backupCreatedAt:Date.now(),
    env:{ORIGIN_FINGERPRINT:'a'.repeat(64),ROUND_ID_SHA256:hash(round),ROUND_B_DAILY_PROOF_SHA256:h.selection.proofDigest,
      ORIGIN_WRITER_SHA256:hash(email),ORIGIN_FENCE_SHA256:'e'.repeat(64),EXPECTED_WORKER_VERSION_SHA256:hash(readyWorker),
      PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
    d1:async(sql,params=[])=>{
      const query=afterRollover?sql.replace("strftime('%Y-%m','now','+7 hours')","strftime('%Y-%m','now','+7 hours','+1 month')"):sql;
      const result=await db.prepare(query).bind(...params.map(String)).all();
      assert.equal(result.success,true);
      return result.results;
    },
    verifyProfile:async(version,flags)=>{
      assert.equal(version,readyWorker);
      assert.equal(flags.ISSUE348_ROUND_B_DAILY_READY_ENABLED,'true');
    },
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),bDailyReadyReaderSha256:h.reader}),
    requireOwnerApproval:async(value)=>assert.equal(value,'Approved #348 B DAILY READY DISPATCH SHA-256: '+expected),
    preflightWrite:async()=>{},
    admin:async body=>{
      actions.push(body.mode);
      const reply=await handleAdmin(new Request('https://example.invalid/admin/stable-sync/serial-round-recovery',{
        method:'POST',headers:{authorization:'Bearer '+auth,'x-malipang-expected-worker-version':readyWorker},
        body:JSON.stringify(body),
      }),h.env,{});
      return {ok:reply.ok,body:await reply.json()};
    },
  };
  afterRollover=true;
  assert.equal((await runBDailyReady({...ctx,phase:'B_DAILY_READY_OBSERVE'},scope)).status,'B_DAILY_READY_HISTORICAL_RECONCILE');
  assert.equal(h.reads(),0);
  assert.deepEqual(actions,[]);
  afterRollover=false;
  const prepared=await runBDailyReady({...ctx,phase:'B_PREPARE_DAILY_READY_DISPATCH'},scope);
  assert.equal(prepared.status,'B_DAILY_READY_PREPARED');
  assert.equal(h.posts(),0);
  expected=prepared.approvalSha256;
  const result=await runBDailyReady({...ctx,phase:'B_DAILY_READY_DISPATCH'},scope);
  assert.equal(result.status,'B_DAILY_READY_RECORDED');
  assert.match(result.bDailyReadySha256,/^[a-f0-9]{64}$/);
  assert.deepEqual(actions,['DISPATCH','OBSERVE']);
  assert.equal(h.posts(),1);
  assert.deepEqual(await runBDailyReady({...ctx,phase:'B_DAILY_READY_DISPATCH'},scope),result);
  afterRollover=true;
  assert.deepEqual(await runBDailyReady({...ctx,phase:'B_DAILY_READY_READ'},scope),result);
  assert.equal(h.posts(),1);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_b_daily_ready_results')).n,1);
});

test('release B DAILY READY never dispatches twice across concurrent attempts',async t=>{
  const h=await setup(t);
  const results=await Promise.all([h.run('DISPATCH'),h.run('DISPATCH')]);
  assert.equal(h.posts(),1);
  assert.ok(results.every(result=>result.outcome==='RECONCILE'));
  assert.equal((await h.run('OBSERVE')).outcome,'READY_RECORDED');
  completed(h);
});

test('release B DAILY READY and its RAW successor rerun without changing ready history',async t=>{
  const h=await setup(t);
  assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
  assert.equal((await h.run('OBSERVE')).outcome,'READY_RECORDED');
  const schema=h.sql.prepare("SELECT name,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name");
  const oldSchema=schema.all();
  const proof=await h.read('SELECT * FROM serial_pilot_release_b_daily_ready_results');
  const release=migrationFiles({draft:false});
  const first=release.findIndex(file=>file.name==='0081_issue348_release_b_daily_ready.sql');
  assert.ok(first>=0);
  // Later release migrations extend the same guards. Replay the ordered suffix as one chain.
  for(const file of release.slice(first)) h.sql.exec(readFileSync(file.url,'utf8'));
  assert.deepEqual(schema.all(),oldSchema);
  assert.deepEqual(await h.read('SELECT * FROM serial_pilot_release_b_daily_ready_results'),proof);
  completed(h);
  assert.equal(h.sql.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  assert.deepEqual(h.sql.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('READY refuses to advance after Google-only DAILY carrier drift',async t=>{
  for(const mutate of ['deleteDaily','changeDaily','duplicateDaily']) await t.test(mutate,async t=>{
    const h=await setup(t);
    h[mutate]();
    assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
    assert.equal(h.posts(),0);
    assert.equal(await h.read('SELECT next_stage FROM serial_pilot_release_b_daily_ready_results'),null);
  });
  await t.test('a late edit during final reports',async t=>{
    const h=await setup(t,'late-report-drift');
    assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
    assert.equal(h.posts(),0);
    assert.equal(await h.read('SELECT dispatch_token FROM serial_pilot_release_b_daily_ready_spends'),null);
  });
  await t.test('OBSERVE after a lost READY reply',async t=>{
    const h=await setup(t,'lost');
    assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
    assert.equal(h.posts(),1);
    h.deleteDaily();
    assert.equal((await h.run('OBSERVE')).outcome,'RECONCILE');
    assert.equal(await h.read('SELECT next_stage FROM serial_pilot_release_b_daily_ready_results'),null);
  });
});

test('READY rejects a missing apply action even if its trigger name survives on grants',async t=>{
  const h=await setup(t);
  h.sql.exec(`DROP TRIGGER serial_pilot_release_b_daily_ready_result_apply;
    CREATE TRIGGER serial_pilot_release_b_daily_ready_result_apply AFTER INSERT ON serial_pilot_release_b_daily_ready_grants
    BEGIN SELECT 1; END`);
  assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
  assert.equal(h.posts(),0);
  assert.equal((await h.read('SELECT status FROM sync_jobs WHERE job_id=?',jobId)).status,'PROCESSING');
  assert.equal(await h.read('SELECT next_stage FROM serial_pilot_release_b_daily_ready_results'),null);
});

test('READY refuses overlapping live dispatch grants for different Workers',async t=>{
  const h=await setup(t);
  const issue=()=>h.sql.prepare(`INSERT INTO serial_pilot_release_b_daily_ready_grants
    (grant_digest,round_id,proof_digest,owner_grant_digest,worker_version,reader_digest,external_fence_digest,mode,attempt_token,approved_at,expires_at)
    SELECT ?,round_id,proof_digest,owner_grant_digest,?,reader_digest,external_fence_digest,mode,attempt_token,
      strftime('%Y-%m-%dT%H:%M:%fZ','now'),expires_at FROM serial_pilot_release_b_daily_ready_grants WHERE grant_digest=?`)
    .run('8'.repeat(64),'78888888-8888-4888-8888-888888888888',readyGrant);
  assert.throws(issue,/release B READY grant fenced/);
  const insert='serial_pilot_release_b_daily_ready_grant_insert';
  const stored=h.sql.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(insert).sql;
  h.sql.exec(`DROP TRIGGER ${insert}`);
  try { issue(); } finally { h.sql.exec(stored); }
  assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
  assert.equal(h.posts(),0);
  h.sql.prepare("UPDATE serial_pilot_release_b_daily_ready_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grant_digest=?").run(readyGrant);
  const newWorker='78888888-8888-4888-8888-888888888888';
  h.env.CF_VERSION_METADATA={id:newWorker};
  const selection={...h.selection,grantDigest:'8'.repeat(64)};
  assert.equal((await h.settleReleaseBDailyReady(h.env,selection,newWorker,'DISPATCH')).outcome,'RECONCILE');
  assert.equal(h.posts(),1);
});

test('READY never reports a current cursor from an inert result trigger or a historical receipt',async t=>{
  await t.test('inert trigger on the correct table',async t=>{
    const h=await setup(t);
    assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
    const name='serial_pilot_release_b_daily_ready_result_apply';
    const canonical=h.sql.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(name).sql;
    h.sql.exec(`DROP TRIGGER ${name}; ${canonical.replace('BEGIN','WHEN 0 BEGIN')}`);
    assert.equal((await h.run('OBSERVE')).outcome,'RECONCILE');
    assert.equal((await h.read('SELECT status FROM sync_jobs WHERE job_id=?',jobId)).status,'PROCESSING');
    assert.equal((await h.read('SELECT state FROM stable_recovery_operations WHERE epoch_id=?',epoch)).state,'ADMITTED');
  });
  await t.test('advanced job sees only historical READY proof',async t=>{
    const h=await setup(t);
    assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
    assert.equal((await h.run('OBSERVE')).outcome,'READY_RECORDED');
    const name='serial_pilot_release_b_job_update';
    const canonical=h.sql.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(name).sql;
    h.sql.exec(`DROP TRIGGER ${name}; UPDATE sync_jobs SET status='PROCESSING',attempt_count=2,lease_token='synthetic-RAW'
      WHERE job_id='${jobId}'; ${canonical}`);
    const reads=h.reads();
    assert.equal((await h.run('OBSERVE')).outcome,'READY_HISTORY');
    assert.equal(h.reads(),reads);
    assert.equal(h.posts(),1);
  });
});

test('READY cannot replace a prepared attempt with no recorded spend',async t=>{
  const h=await setup(t);
  intercept(h,'serial_pilot_release_b_daily_ready_attempts',async run=>{
    await run();
    throw Error('synthetic committed prepare response lost');
  });
  assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
  assert.equal(h.posts(),0);
  const attempt=await h.read('SELECT attempt_token FROM serial_pilot_release_b_daily_ready_attempts');
  const issue=(mode,token)=>h.sql.prepare(`INSERT INTO serial_pilot_release_b_daily_ready_grants
    (grant_digest,round_id,proof_digest,owner_grant_digest,worker_version,reader_digest,external_fence_digest,mode,attempt_token,approved_at,expires_at)
    SELECT ?,round_id,proof_digest,owner_grant_digest,worker_version,reader_digest,external_fence_digest,?,?,
      strftime('%Y-%m-%dT%H:%M:%fZ','now'),expires_at FROM serial_pilot_release_b_daily_ready_grants WHERE grant_digest=?`)
    .run('8'.repeat(64),mode,token,readyGrant);
  h.sql.exec("UPDATE serial_pilot_release_b_daily_ready_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')");
  assert.throws(()=>issue('DISPATCH',null),/release B READY grant fenced/);
  assert.throws(()=>issue('OBSERVE',attempt.attempt_token),/release B READY grant fenced/);
});

test('READY proves the current source with a replacement verifier after the DAILY lease and verification grant expire',async t=>{
  const h=await setup(t);
  const clock=new DatabaseSync(':memory:');
  t.after(()=>clock.close());
  const future=new Date(Date.now()+16*60_000).toISOString();
  h.sql.function('strftime',{deterministic:true,varargs:true},(format,time,...modifiers)=>
    clock.prepare(`SELECT strftime(${['?','?',...modifiers.map(()=>'?')].join(',')}) AS at`)
      .get(format,time==='now'?future:time,...modifiers).at);
  assert.equal((await h.read("SELECT lease_until<strftime('%Y-%m-%dT%H:%M:%fZ','now') AS expired FROM serial_pilot_release_b_first_leases")).expired,1);
  const newGrant='b'.repeat(63)+'1';
  h.sql.prepare(`INSERT INTO serial_pilot_release_b_daily_ready_grants
    (grant_digest,round_id,proof_digest,owner_grant_digest,worker_version,reader_digest,external_fence_digest,mode,attempt_token,approved_at,expires_at)
    SELECT ?,round_id,proof_digest,owner_grant_digest,worker_version,reader_digest,external_fence_digest,mode,attempt_token,
      strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 minutes')
    FROM serial_pilot_release_b_daily_ready_grants WHERE grant_digest=?`).run(newGrant,readyGrant);
  const run=kind=>h.settleReleaseBDailyReady(h.env,{...h.selection,grantDigest:newGrant},readyWorker,kind);
  assert.equal((await run('DISPATCH')).outcome,'RECONCILE');
  assert.equal(h.posts(),1);
  assert.equal((await run('OBSERVE')).outcome,'READY_RECORDED');
  completed(h);
});

test('READY rejects notice changes during the final DAILY values read',async t=>{
  await t.test('READY time reverts during OBSERVE',async t=>{
    const h=await setup(t,'late-ready-reversion');
    assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
    assert.equal(h.posts(),1);
    const readJob=()=>h.read('SELECT status,lease_token,lease_until FROM sync_jobs WHERE job_id=?',jobId);
    const original=await readJob();
    assert.equal(original.status,'PROCESSING');
    assert.ok(original.lease_token);
    assert.equal((await h.run('OBSERVE')).outcome,'RECONCILE');
    assert.equal(h.posts(),1);
    assert.equal(await h.read('SELECT next_stage FROM serial_pilot_release_b_daily_ready_results'),null);
    assert.deepEqual(await readJob(),original);
    assert.equal((await h.read('SELECT state FROM stable_recovery_operations WHERE epoch_id=?',epoch)).state,'ADMITTED');
    assert.deepEqual(await h.read('SELECT * FROM stable_workbook_claims WHERE operation_token=?',claim),h.sentinel);
  });
  await t.test('Pause time changes during DISPATCH',async t=>{
    const h=await setup(t,'late-pause-drift');
    assert.equal((await h.run('DISPATCH')).outcome,'RECONCILE');
    assert.equal(h.posts(),0);
    assert.equal(await h.read('SELECT dispatch_token FROM serial_pilot_release_b_daily_ready_spends'),null);
  });
});

test('release B RAW admission advances the exact READY once with no Google write',async t=>{
  const h=await setupRawAdmission(t);
  const original=h.sql.prepare('SELECT * FROM serial_pilot_release_b_daily_ready_results').get();
  const results=await Promise.all([h.admit(),h.admit()]);
  const owners=results.filter(result=>result.outcome==='ADMITTED');
  assert.equal(owners.length,1);
  const row=h.sql.prepare('SELECT * FROM serial_pilot_release_b_raw_admissions').get();
  assert.equal(row.lease_token,owners[0].leaseToken);
  const head=h.sql.prepare("SELECT operation_token,state,phase,notice_stamp FROM stable_workbook_claims WHERE spreadsheet_id='book'").get();
  assert.deepEqual({...head},{operation_token:row.operation_token,state:'HELD',phase:'SERIAL_PILOT_ADOPTED',notice_stamp:null});
  assert.equal(h.sql.prepare('SELECT count(*) AS n FROM stable_recovery_operations WHERE state=\'ADMITTED\'').get().n,1);
  assert.deepEqual(h.sql.prepare('SELECT * FROM serial_pilot_release_b_daily_ready_results').get(),original);
  assert.deepEqual(await h.admit(),{outcome:'UNVERIFIED'});
  assert.equal(h.posts(),1,'the only Google POST was the fixture’s previous READY');
});

test('Production RAW admission needs the protected DAILY spend even with an otherwise valid READY receipt',async t=>{
  const h=await setupRawAdmission(t);
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',STABLE_RECOVERY_GATE_ENABLED:'false',
    MONTHLY_REPORT_OPERATOR_ENABLED:'true'});
  assert.deepEqual(await h.admit(),{outcome:'UNVERIFIED'});
  assert.equal(h.reads(),0);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_b_raw_admissions')).n,0);
});

test('protected RAW admission recovers one original Workerd lease after losing the Worker reply',async t=>{
  const h=await setupRawAdmission(t,{workerd:true,protectedSpend:true});
  const {runBRawAdmission}=await import('../scripts/prod-issue348-b-raw-admission.mjs');
  const {handleAdmin}=require('../dist/admin/handler.js');
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const auth='synthetic-private-token-'.repeat(3);
  const scope={round_id:round,spreadsheet_id:'book'};
  Object.assign(h.env,{ADMIN_TOKEN:auth,ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true'});
  let approval,actions=0;
  const ctx={sha:'a'.repeat(40),version:rawWorker,databaseId:'synthetic-d1',backupCreatedAt:Date.now(),
    env:{ORIGIN_FINGERPRINT:'a'.repeat(64),ROUND_ID_SHA256:hash(round),ROUND_B_DAILY_READY_SHA256:h.ready.observation_digest,
      ORIGIN_WRITER_SHA256:hash(email),ORIGIN_FENCE_SHA256:'e'.repeat(64),EXPECTED_WORKER_VERSION_SHA256:hash(rawWorker),
      PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
    d1:async(sql,params=[])=>{
      const result=await h.db.prepare(sql).bind(...params.map(String)).all();
      assert.equal(result.success,true);
      return result.results;
    },
    verifyProfile:async(version,flags)=>{
      assert.equal(version,rawWorker);
      assert.equal(flags.ISSUE348_ROUND_B_RAW_ADMISSION_ENABLED,'true');
    },
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),bRawReaderSha256:h.rawReader}),
    requireOwnerApproval:async(value)=>assert.equal(value,'Approved #348 B RAW admission SHA-256: '+approval),
    preflightWrite:async()=>{},
    admin:async body=>{
      actions++;
      const reply=await handleAdmin(new Request('https://example.invalid/admin/stable-sync/serial-round-recovery',{
        method:'POST',headers:{authorization:'Bearer '+auth,'x-malipang-expected-worker-version':rawWorker},
        body:JSON.stringify(body),
      }),h.env,{});
      assert.equal((await reply.json()).outcome,'ADMITTED');
      throw Error('synthetic Worker ACK lost');
    },
  };
  const prepared=await runBRawAdmission({...ctx,phase:'B_PREPARE_RAW_ADMISSION'},scope);
  assert.equal(prepared.status,'B_RAW_ADMISSION_PREPARED');
  approval=prepared.approvalSha256;
  assert.equal(h.reads(),0);
  await assert.rejects(runBRawAdmission({...ctx,phase:'B_RAW_ADMISSION'},scope),/ISSUE348_B_RAW_ADMISSION_READBACK_REQUIRED/);
  const result=await runBRawAdmission({...ctx,phase:'B_RAW_ADMISSION_READ'},scope);
  assert.equal(result.status,'B_RAW_ADMISSION_RECORDED');
  assert.match(result.bRawAdmissionSha256,/^[a-f0-9]{64}$/);
  assert.equal(actions,1);
  const reads=h.reads();
  assert.ok(reads>0);
  assert.deepEqual(await runBRawAdmission({...ctx,phase:'B_RAW_ADMISSION'},scope),result);
  assert.equal(h.reads(),reads);
  assert.equal(actions,1);
  assert.equal(h.posts(),1);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_b_raw_admissions')).n,1);
  assert.equal((await h.read('SELECT attempt_count FROM sync_jobs WHERE job_id=?',jobId)).attempt_count,2);
});

function rawAdmissionState(sql) {
  return {
    job:sql.prepare('SELECT * FROM sync_jobs WHERE job_id=?').get(jobId),
    claims:sql.prepare('SELECT * FROM stable_workbook_claims ORDER BY spreadsheet_id').all(),
    operations:sql.prepare('SELECT * FROM stable_recovery_operations ORDER BY operation_token').all(),
    pacing:sql.prepare('SELECT * FROM stable_sheet_pacing ORDER BY spreadsheet_id').all(),
    admissions:sql.prepare('SELECT * FROM serial_pilot_release_b_raw_admissions ORDER BY round_id').all(),
  };
}

test('release B RAW admission retains READY on bad authority, physical drift or partial D1 failure',async t=>{
  const cases=[
    {name:'wrong expense source version',message:{...job,entityVersion:2},beforeProvider:true},
    {name:'wrong exact stage grant',change:h=>{h.selection.grantDigest='e'.repeat(64);},beforeProvider:true},
    {name:'replacement worker without own grant',change:h=>{h.env.CF_VERSION_METADATA={id:worker};},beforeProvider:true},
    {name:'expired fresh grant',options:{grantExpiry:'0.05 seconds'},
      change:()=>new Promise(resolve=>setTimeout(resolve,60)),beforeProvider:true},
    {name:'source revision already changed',change:h=>h.sql.exec('UPDATE stable_source_revision SET revision=revision+1 WHERE singleton=1'),beforeProvider:true},
    {name:'wrong READY label despite matching time',options:{label:'พร้อมแก้ไข'}},
    {name:'wrong exact READY time',options:{clock:'2026-12-03 00:00:00'}},
    {name:'moved named identity',options:{namedRangeDrift:true}},
    {name:'wrong physical RAW sheet',options:{physical:true}},
    {name:'current report formula drift',options:{reportsDrift:true}},
    {name:'READY changed after report read',options:{lateRead:(_h,pair)=>pair===2?['พร้อมแก้ไข','2026-12-03 00:00:01']:undefined}},
    {name:'source changed during last Sheets read',options:{lateRead:(h,pair)=>{
      if(pair===2)h.sql.exec('UPDATE stable_source_revision SET revision=revision+1 WHERE singleton=1');
    }}},
    {name:'insufficient workbook pacing',change:h=>h.sql.prepare("UPDATE stable_sheet_pacing SET last_admission_ms=?").run(Date.now())},
    {name:'operation insertion fails and rolls back pacing, lease and claim',change:h=>h.sql.exec(`CREATE TRIGGER raw_fixture_failure
      BEFORE INSERT ON stable_recovery_operations WHEN NEW.epoch_id='${epoch}'
      BEGIN SELECT RAISE(ABORT,'synthetic RAW operation failure'); END;`)},
  ];
  for(const {name,options,change,beforeProvider,message=job} of cases)await t.test(name,async sub=>{
    const h=await setupRawAdmission(sub,options);
    await change?.(h);
    const before=rawAdmissionState(h.sql);
    assert.deepEqual(await h.admitReleaseBRaw(h.env,message,h.selection),{outcome:'UNVERIFIED'});
    assert.deepEqual(rawAdmissionState(h.sql),before);
    assert.equal(h.reads()===0,Boolean(beforeProvider));
    assert.equal(h.posts(),1);
  });
});

test('release B RAW admission recovers one Workerd D1 ACK without a replay or provider permission',async t=>{
  const h=await setupRawAdmission(t,{workerd:true});
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const {claimSheetSyncJob}=require('../dist/sheets/sync.js');
  let lost=0;
  const lostAck=new Proxy(h.db,{get(target,member){
    const value=Reflect.get(target,member);
    if(member==='batch')return async statements=>{
      await target.batch(statements);
      lost++;
      throw Error('synthetic committed D1 ACK lost');
    };
    return typeof value==='function'?value.bind(target):value;
  }});
  const invocation=new InvocationBindingBudget({d1:50,queue:1});
  const env={...h.env,DB:invocation.wrapD1(lostAck),JOB_QUEUE:invocation.wrapQueue(h.env.JOB_QUEUE)};
  const result=await h.admit(env);
  const counts=invocation.snapshot().used;
  t.diagnostic(`RAW admission used ${counts.d1} real Workerd D1 binding calls and ${h.reads()} mocked provider GETs`);
  assert.equal(result.outcome,'ADMITTED');
  assert.equal(lost,1);
  assert.ok(counts.d1>0&&counts.d1<=50);
  assert.equal(counts.queue,0);
  const row=await h.db.prepare('SELECT * FROM serial_pilot_release_b_raw_admissions').first();
  assert.deepEqual([row.operation_token,row.lease_token],[result.operationToken,result.leaseToken]);
  const original=await h.readReleaseBRawAdmission(h.env,h.selection);
  assert.equal(original.outcome,'ADMISSION_RECORDED');
  const priorReads=h.reads();
  assert.deepEqual(await h.admit(),{outcome:'UNVERIFIED'});
  assert.equal(h.reads(),priorReads);
  await h.db.prepare("UPDATE serial_pilot_release_b_raw_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')").run();
  const stale={...h.env,CF_VERSION_METADATA:{id:worker},ISSUE348_ROUND_B_RAW_ADMISSION_ENABLED:'false',
    ISSUE348_ROUND_B_RESERVATION_ENABLED:'false',STABLE_PHASE1_ENABLED:'false'};
  assert.deepEqual(await h.readReleaseBRawAdmission(stale,h.selection),original);
  assert.deepEqual(await h.readReleaseBRawAdmission(stale,{...h.selection,readyDigest:'e'.repeat(64)}),{outcome:'UNVERIFIED'});
  await assert.rejects(claimSheetSyncJob(stale,job,Date.now()+16*60000),/RELEASE_B_QUEUE_FENCED/);
  await assert.rejects(h.db.prepare('DELETE FROM stable_workbook_claims WHERE operation_token=?')
    .bind(row.operation_token).run(),/release B RAW claim fenced/);
  await assert.rejects(h.db.prepare("UPDATE stable_workbook_claims SET phase='OPERATION' WHERE operation_token=?")
    .bind(row.operation_token).run(),/release B workbook claim retained/);
  await assert.rejects(h.db.prepare("UPDATE stable_recovery_operations SET state='VERIFIED',verified_at='now' WHERE operation_token=?")
    .bind(row.operation_token).run(),/release B provider operation fenced/);
  await assert.rejects(h.db.prepare("INSERT INTO atomic_daily_marker_reservations VALUES('book',3,'synthetic','unscoped',1,?,'now')")
    .bind(row.operation_token).run(),/release B RAW provider marker fenced/);
  await assert.rejects(h.db.prepare(`INSERT INTO stable_projection_writes VALUES
    ('book','EXPENSE','unscoped','EXPENSE_RAW',3,'raw_new',1,?,?,'IN_FLIGHT','now')`)
    .bind('0'.repeat(64),row.operation_token).run(),/release B RAW provider journal fenced/);
  assert.ok(await claimSheetSyncJob(stale,{...job,entityKey:'unscoped',traceId:'ordinary'}));
  assert.equal((await h.db.prepare('SELECT count(*) AS n FROM serial_pilot_release_b_raw_admissions').first()).n,1);
  assert.equal(h.posts(),1);
});

test('release B RAW admission retains immutable evidence on migration rerun',async t=>{
  const h=await setupRawAdmission(t);
  assert.equal((await h.admit()).outcome,'ADMITTED');
  const before=rawAdmissionState(h.sql);
  const original=await h.readReleaseBRawAdmission(h.env,h.selection);
  h.sql.exec(readFileSync(new URL('../migrations/0082_issue348_release_b_raw_admission.sql',import.meta.url),'utf8'));
  assert.deepEqual(rawAdmissionState(h.sql),before);
  assert.deepEqual(await h.readReleaseBRawAdmission(h.env,h.selection),original);
  assert.deepEqual(h.sql.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('release B RAW admission withholds tokens if its grant is revoked while its D1 ACK is lost',async t=>{
  const h=await setupRawAdmission(t);
  const batch=h.DB.batch;
  h.DB.batch=async function(statements){
    await batch.call(this,statements);
    h.sql.exec("UPDATE serial_pilot_release_b_raw_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')");
    throw Error('synthetic ACK lost after grant revocation');
  };
  assert.deepEqual(await h.admit(),{outcome:'UNVERIFIED'});
  const row=h.sql.prepare('SELECT * FROM serial_pilot_release_b_raw_admissions').get();
  assert.ok(row.lease_token);
  assert.deepEqual(await h.admit(),{outcome:'UNVERIFIED'});
  assert.equal((await h.readReleaseBRawAdmission(h.env,h.selection)).outcome,'ADMISSION_RECORDED');
  assert.deepEqual(h.sql.prepare('SELECT * FROM serial_pilot_release_b_raw_admissions').get(),row);
  assert.equal(h.posts(),1);
});

test('release B RAW admits one live grant and rejects the replaced Worker',async t=>{
  const h=await setupRawAdmission(t);
  const replacement='79999999-9999-4999-8999-999999999999';
  const grantDigest='8'.repeat(64);
  const insert=()=>h.sql.prepare(`INSERT INTO serial_pilot_release_b_raw_grants
    SELECT ?,round_id,job_id,ready_digest,?,reader_digest,external_fence_digest,
      strftime('%Y-%m-%dT%H:%M:%fZ','now'),expires_at,NULL
    FROM serial_pilot_release_b_raw_grants WHERE grant_digest=?`).run(grantDigest,replacement,rawGrant);
  assert.throws(insert,/release B RAW grant unverified/);
  h.sql.exec("UPDATE serial_pilot_release_b_raw_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')");
  insert();
  assert.deepEqual(await h.admit(),{outcome:'UNVERIFIED'});
  assert.equal(h.reads(),0);
  assert.equal((await h.admit({...h.env,CF_VERSION_METADATA:{id:replacement}},{...h.selection,grantDigest})).outcome,'ADMITTED');
});

test('release B RAW rejects overlapping grants retained before the guard was repaired',async t=>{
  const h=await setupRawAdmission(t);
  const guard=h.sql.prepare("SELECT sql FROM sqlite_schema WHERE name='serial_pilot_release_b_raw_grant_insert'").get().sql;
  h.sql.exec('DROP TRIGGER serial_pilot_release_b_raw_grant_insert');
  h.sql.prepare(`INSERT INTO serial_pilot_release_b_raw_grants
    SELECT ?,round_id,job_id,ready_digest,?,reader_digest,external_fence_digest,approved_at,expires_at,NULL
    FROM serial_pilot_release_b_raw_grants WHERE grant_digest=?`).run('8'.repeat(64),'79999999-9999-4999-8999-999999999999',rawGrant);
  h.sql.exec(guard);
  assert.deepEqual(await h.admit(),{outcome:'UNVERIFIED'});
  assert.equal(h.reads(),0);
  assert.equal(h.sql.prepare('SELECT count(*) AS n FROM serial_pilot_release_b_raw_admissions').get().n,0);
});

test('release B RAW rejects a wrong-table or no-op apply trigger',async t=>{
  const name='serial_pilot_release_b_raw_admission_apply';
  for(const table of ['stable_sheet_pacing','serial_pilot_release_b_raw_admissions'])await t.test(table,async sub=>{
    const h=await setupRawAdmission(sub);
    h.sql.exec(`DROP TRIGGER ${name}; CREATE TRIGGER ${name} AFTER INSERT ON ${table} BEGIN SELECT 1; END;`);
    assert.deepEqual(await h.admit(),{outcome:'UNVERIFIED'});
    assert.equal(h.reads(),0);
    assert.equal(h.sql.prepare('SELECT count(*) AS n FROM serial_pilot_release_b_raw_admissions').get().n,0);
  });
});

test('release B RAW history rejects an orphan even after canonical schema is restored',async t=>{
  const h=await setupRawAdmission(t);
  const names=['serial_pilot_release_b_raw_admission_guard','serial_pilot_release_b_raw_admission_apply'];
  const ddl=names.map(name=>h.sql.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(name).sql);
  h.sql.exec(names.map(name=>`DROP TRIGGER ${name};`).join(''));
  h.sql.prepare(`INSERT INTO serial_pilot_release_b_raw_admissions
    VALUES(?,?,0,?,?,55,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+15 minutes'))`)
    .run(round,rawGrant,'88888888-8888-4888-8888-888888888888','99999999-9999-4999-8999-999999999999');
  h.sql.exec(ddl.join(';'));
  assert.deepEqual(await h.readReleaseBRawAdmission(h.env,h.selection),{outcome:'UNVERIFIED'});
});

test('release B RAW history retains the exact operation after a later verified transition',async t=>{
  const h=await setupRawAdmission(t);
  const result=await h.admit();
  assert.equal(result.outcome,'ADMITTED');
  const historical=await h.readReleaseBRawAdmission(h.env,h.selection);
  const name='serial_pilot_release_b_adoption_no_operation_update';
  const guard=h.sql.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(name).sql;
  h.sql.exec(`DROP TRIGGER ${name};`);
  h.sql.prepare("UPDATE stable_recovery_operations SET state='VERIFIED',verified_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE operation_token=?")
    .run(result.operationToken);
  h.sql.exec(guard);
  assert.deepEqual(await h.readReleaseBRawAdmission(h.env,h.selection),historical);
  assert.deepEqual(await h.admit(),{outcome:'UNVERIFIED'});
});

test('release B RAW rejects a target rename in the final READY structure read',async t=>{
  const h=await setupRawAdmission(t,{latePhysicalDrift:true});
  const before=rawAdmissionState(h.sql);
  assert.deepEqual(await h.admit(),{outcome:'UNVERIFIED'});
  assert.equal(h.reads(),5);
  assert.equal(h.renames(),1);
  assert.deepEqual(rawAdmissionState(h.sql),before);
});

test('release B RAW rejects a corrupted grant overlap introduced during the last provider read',async t=>{
  const h=await setupRawAdmission(t,{lateRead:(fixture,pair)=>{
    if(pair!==2)return;
    const guard='serial_pilot_release_b_raw_grant_insert';
    const ddl=fixture.sql.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(guard).sql;
    fixture.sql.exec(`DROP TRIGGER ${guard};`);
    fixture.sql.prepare(`INSERT INTO serial_pilot_release_b_raw_grants
      SELECT ?,round_id,job_id,ready_digest,?,reader_digest,external_fence_digest,approved_at,expires_at,NULL
      FROM serial_pilot_release_b_raw_grants WHERE grant_digest=?`).run('8'.repeat(64),'79999999-9999-4999-8999-999999999999',rawGrant);
    fixture.sql.exec(ddl);
  }});
  const before=rawAdmissionState(h.sql);
  assert.deepEqual(await h.admit(),{outcome:'UNVERIFIED'});
  assert.equal(h.reads(),6);
  assert.deepEqual(rawAdmissionState(h.sql),before);
});

test('protected RAW PAUSE reconciles the original Workerd attempt once after Google accepts and loses its reply',async t=>{
  const h=await setupRawPause(t,{workerd:true,mode:'LOST',protectedSpend:true,seedPauseGrant:false});
  const {runBRawPause}=await import('../scripts/prod-issue348-b-raw-pause.mjs');
  const {handleAdmin}=require('../dist/admin/handler.js');
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const auth='synthetic-private-token-'.repeat(3);
  const scope={round_id:round,spreadsheet_id:'book'};
  const admission=hash(JSON.stringify(['malipang-348-b-raw-admission-receipt-v1',round,jobId,h.selection.readyDigest,
    h.selection.grantDigest,h.admitted.operationToken,h.admitted.leaseToken]));
  Object.assign(h.env,{ADMIN_TOKEN:auth,ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true'});
  let approval;
  const actions=[];
  const ctx={sha:'a'.repeat(40),version:rawWorker,databaseId:'synthetic-d1',backupCreatedAt:Date.now(),
    env:{ORIGIN_FINGERPRINT:'a'.repeat(64),ROUND_ID_SHA256:hash(round),ROUND_B_RAW_ADMISSION_SHA256:admission,
      ORIGIN_WRITER_SHA256:hash(email),ORIGIN_FENCE_SHA256:h.selection.externalFenceDigest,EXPECTED_WORKER_VERSION_SHA256:hash(rawWorker),
      PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
    d1:async(sql,params=[])=>{
      const result=await h.db.prepare(sql).bind(...params.map(String)).all();
      assert.equal(result.success,true);
      return result.results;
    },
    verifyProfile:async(version,flags)=>{
      assert.equal(version,rawWorker);
      assert.equal(flags.ISSUE348_ROUND_B_RAW_PAUSE_ENABLED,'true');
    },
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),bRawPauseReaderSha256:h.readerDigest}),
    requireOwnerApproval:async(value)=>assert.equal(value,approval),
    preflightWrite:async()=>{},
    admin:async body=>{
      actions.push(body.mode);
      const reply=await handleAdmin(new Request('https://example.invalid/admin/stable-sync/serial-round-recovery',{
        method:'POST',headers:{authorization:'Bearer '+auth,'x-malipang-expected-worker-version':rawWorker},
        body:JSON.stringify(body),
      }),h.env,{});
      return {ok:reply.ok,body:await reply.json()};
    },
  };
  const prepared=await runBRawPause({...ctx,phase:'B_PREPARE_RAW_PAUSE_DISPATCH'},scope);
  assert.equal(prepared.status,'B_RAW_PAUSE_PREPARED');
  approval='Approved #348 B RAW PAUSE DISPATCH SHA-256: '+prepared.approvalSha256;
  const sent=await runBRawPause({...ctx,phase:'B_RAW_PAUSE_DISPATCH'},scope);
  assert.equal(sent.status,'B_RAW_PAUSE_NEEDS_OBSERVATION');
  assert.equal(h.posts(),1);
  assert.deepEqual(await runBRawPause({...ctx,phase:'B_RAW_PAUSE_DISPATCH'},scope),sent);
  const observe=await runBRawPause({...ctx,phase:'B_PREPARE_RAW_PAUSE_OBSERVE'},scope);
  assert.equal(observe.status,'B_RAW_PAUSE_PREPARED');
  approval='Approved #348 B RAW PAUSE OBSERVE SHA-256: '+observe.approvalSha256;
  const receipt=await runBRawPause({...ctx,phase:'B_RAW_PAUSE_OBSERVE'},scope);
  assert.equal(receipt.status,'B_RAW_PAUSE_RECORDED');
  assert.match(receipt.bRawPauseSha256,/^[a-f0-9]{64}$/);
  assert.deepEqual(await runBRawPause({...ctx,phase:'B_RAW_PAUSE_READ'},scope),receipt);
  assert.deepEqual(actions,['DISPATCH','OBSERVE']);
  assert.equal(h.posts(),1);
  assert.deepEqual(await h.state(),h.before);
});

test('release B RAW PAUSE spends one exact request and positively observes the lost reply in Workerd',async t=>{
  const h=await setupRawPause(t,{workerd:true,mode:'LOST'});
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const send=new InvocationBindingBudget({d1:50,queue:1});
  h.env.DB=send.wrapD1(h.db);
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),1);
  assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_raw_pause_results'),null);
  await h.observeGrant('79999999-9999-4999-8999-999999999999');
  const observe=new InvocationBindingBudget({d1:50,queue:1});
  h.env.DB=observe.wrapD1(h.db);
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'PAUSE_RECORDED',stage:'EXPENSE_RAW'});
  assert.equal(h.posts(),1);
  assert.deepEqual(await h.state(),h.before);
  assert.equal(await h.read('SELECT operation_token FROM continuous_ledger_write_evidence WHERE operation_token=?',h.admitted.operationToken),null);
  assert.equal(h.queue.length,0);
  t.diagnostic('RAW PAUSE D1 calls: dispatch='+send.snapshot().used.d1+' observe='+observe.snapshot().used.d1);
});

test('release B RAW PAUSE retains the lease and prevents replay when PAUSE is partial or stale',async t=>{
  for (const mode of ['PARTIAL','LATE']) await t.test(mode,async t=>{
    const h=await setupRawPause(t,{mode});
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    assert.equal(h.posts(),1);
    if (mode==='LATE') h.driftNotice();
    await h.observeGrant();
    assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
    assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_raw_pause_results'),null);
    assert.deepEqual(await h.state(),h.before);
  });
});

test('release B RAW PAUSE rejects target drift revealed only by the final notice structure',async t=>{
  for (const mode of ['DISPATCH','OBSERVE','grid']) await t.test(mode,async t=>{
    const h=await setupRawPause(t);
    if (mode==='OBSERVE') {
      assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
      assert.equal(h.posts(),1);
      await h.observeGrant();
    }
    let driftReads=0;
    h.afterReport(()=>h.driftTargetInNotice(tabs=>{
      driftReads++;
      if (mode==='grid') tabs[3].properties.gridProperties.columnCount=27;
      else tabs[2].properties.title='renamed-raw';
    }));
    const outcome=await h.run(mode==='grid'?'DISPATCH':mode);
    assert.equal(driftReads,1);
    assert.deepEqual(outcome,{outcome:'RECONCILE'});
    assert.equal(h.posts(),mode==='OBSERVE'?1:0);
    assert.equal(!!await h.read('SELECT dispatch_token FROM serial_pilot_release_b_raw_pause_spends'),mode==='OBSERVE');
    assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_raw_pause_results'),null);
    assert.deepEqual(await h.state(),h.before);
  });
});

test('release B RAW PAUSE refuses overlap, stale target and a misbound guard',async t=>{
  for (const mode of ['overlap','target','schema','profile','pacing']) await t.test(mode,async t=>{
    const h=await setupRawPause(t);
    if (mode==='overlap') await assert.rejects(h.grant(h.db,h.reader,'DISPATCH',null,'79999999-9999-4999-8999-999999999999'),/RAW PAUSE grant/);
    if (mode==='target') h.afterReport(h.driftTarget);
    if (mode==='schema') h.sql.exec(`DROP TRIGGER serial_pilot_release_b_raw_pause_spend_guard;
      CREATE TRIGGER serial_pilot_release_b_raw_pause_spend_guard BEFORE INSERT ON serial_pilot_release_b_raw_pause_spends BEGIN SELECT 1; END;`);
    if (mode==='profile') h.afterReport(()=>{h.env.STABLE_CANCELLATION_PREIMAGE_ENABLED='false'});
    if (mode==='pacing') h.afterReport(()=>h.sql.exec("UPDATE stable_sheet_pacing SET last_admission_ms=last_admission_ms+1 WHERE spreadsheet_id='book'"));
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    assert.equal(h.posts(),mode==='overlap'?1:0);
    assert.equal(!!await h.read('SELECT dispatch_token FROM serial_pilot_release_b_raw_pause_spends'),mode==='overlap');
    const retained=await h.state();
    assert.deepEqual(retained.slice(0,3),h.before.slice(0,3));
    if (mode!=='pacing') assert.deepEqual(retained[3],h.before[3]);
  });
});

test('release B RAW PAUSE consumes a lost D1 spend once and recovers its exact result ACK',async t=>{
  await t.test('lost spend stays inert',async t=>{
    const h=await setupRawPause(t);
    intercept(h,'serial_pilot_release_b_raw_pause_spends',async run=>{
      await run();
      throw Error('synthetic committed spend reply lost');
    });
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    assert.ok(await h.read('SELECT dispatch_token FROM serial_pilot_release_b_raw_pause_spends'));
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    await h.observeGrant();
    assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
    assert.equal(h.posts(),0);
    assert.deepEqual(await h.state(),h.before);
  });
  await t.test('only exact applied receipt resolves a lost result',async t=>{
    const h=await setupRawPause(t);
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    await h.observeGrant();
    const prepare=h.db.prepare;
    h.db.prepare=function(query){
      const statement=prepare.call(this,query);
      if (query.startsWith('INSERT INTO serial_pilot_release_b_raw_pause_results')) {
        const run=statement.run.bind(statement);
        statement.run=async()=>{await run();throw Error('synthetic committed result reply lost')};
      }
      return statement;
    };
    assert.deepEqual(await h.run('OBSERVE'),{outcome:'PAUSE_RECORDED',stage:'EXPENSE_RAW'});
    assert.equal(h.posts(),1);
    assert.deepEqual(await h.state(),h.before);
    const receipt=await h.read('SELECT * FROM serial_pilot_release_b_raw_pause_results');
    h.sql.exec(readFileSync(new URL('../migrations/0083_issue348_release_b_raw_pause.sql',import.meta.url),'utf8'));
    assert.deepEqual(await h.read('SELECT * FROM serial_pilot_release_b_raw_pause_results'),receipt);
    assert.throws(()=>h.sql.exec('UPDATE serial_pilot_release_b_raw_pause_results SET observation_digest=observation_digest'),/RAW PAUSE evidence retained/);
    assert.deepEqual(h.sql.prepare('PRAGMA foreign_key_check').all(),[]);
  });
});

test('release B RAW ledger dispatches one retained canonical row and never marks it verified',async t=>{
  const h=await setupRawLedger(t);
  assert.deepEqual(await h.dispatch(),{outcome:'RECONCILE'});
  const saved=await h.read('SELECT * FROM serial_pilot_release_b_raw_ledger_preparations');
  assert.equal(saved.target_row,2);
  const {requests}=JSON.parse(saved.request_body);
  assert.deepEqual(requests[0].findReplace.range,{sheetId:3,startRowIndex:1,endRowIndex:2,startColumnIndex:25,endColumnIndex:26});
  assert.equal((await h.read("SELECT state FROM stable_projection_writes WHERE projection='EXPENSE_RAW'")).state,'IN_FLIGHT');
  assert.equal((await h.read("SELECT state FROM stable_recovery_operations WHERE operation_token=?",h.admitted.operationToken)).state,'ADMITTED');
  assert.equal(h.posts(),1);
  assert.deepEqual(await h.dispatch(),{outcome:'RECONCILE'});
  assert.equal(h.posts(),1);
});

test('Production RAW send stops before Sheets when the original DAILY spend is unapproved',async t=>{
  const h=await setupRawLedger(t);
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',STABLE_RECOVERY_GATE_ENABLED:'false',
    MONTHLY_REPORT_OPERATOR_ENABLED:'true'});
  assert.deepEqual(await h.dispatch(),{outcome:'UNVERIFIED'});
  assert.equal(h.reads(),0);
  assert.equal(h.posts(),0);
});

test('protected RAW send retains the original Workerd request after Google accepts and loses its reply',async t=>{
  const h=await setupRawLedger(t,{workerd:true,protectedSpend:true,mode:'LOST'});
  const {runBRawSend}=await import('../scripts/prod-issue348-b-raw-send.mjs');
  const {handleAdmin}=require('../dist/admin/handler.js');
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const auth='synthetic-private-token-'.repeat(3);
  const scope={round_id:round,spreadsheet_id:'book'};
  Object.assign(h.env,{ADMIN_TOKEN:auth,ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true'});
  let approval,actions=0;
  const ctx={sha:'a'.repeat(40),version:rawWorker,databaseId:'synthetic-d1',backupCreatedAt:Date.now(),
    env:{ORIGIN_FINGERPRINT:'a'.repeat(64),ROUND_ID_SHA256:hash(round),ROUND_B_RAW_PAUSE_SHA256:h.selection.pauseDigest,
      ORIGIN_WRITER_SHA256:hash(email),ORIGIN_FENCE_SHA256:h.selection.externalFenceDigest,EXPECTED_WORKER_VERSION_SHA256:hash(rawWorker),
      PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
    d1:async(sql,params=[])=>{
      const result=await h.db.prepare(sql).bind(...params.map(String)).all();
      assert.equal(result.success,true);
      return result.results;
    },
    verifyProfile:async(version,flags)=>{
      assert.equal(version,rawWorker);
      assert.equal(flags.ISSUE348_ROUND_B_RAW_LEDGER_ENABLED,'true');
    },
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),bRawLedgerWriterSha256:h.ledgerWriter}),
    requireOwnerApproval:async(value)=>assert.equal(value,'Approved #348 B RAW send SHA-256: '+approval),
    preflightWrite:async()=>{},
    admin:async body=>{
      actions++;
      const reply=await handleAdmin(new Request('https://example.invalid/admin/stable-sync/serial-round-recovery',{
        method:'POST',headers:{authorization:'Bearer '+auth,'x-malipang-expected-worker-version':rawWorker},
        body:JSON.stringify(body),
      }),h.env,{});
      return {ok:reply.ok,body:await reply.json()};
    },
  };
  const prepared=await runBRawSend({...ctx,phase:'B_PREPARE_RAW_SEND'},scope);
  assert.equal(prepared.status,'B_RAW_SEND_PREPARED');
  approval=prepared.approvalSha256;
  assert.equal(h.reads(),0);
  const saved=await runBRawSend({...ctx,phase:'B_RAW_SEND'},scope);
  assert.equal(saved.status,'B_RAW_SEND_NEEDS_PROOF');
  assert.match(saved.bRawRequestSha256,/^[a-f0-9]{64}$/);
  assert.deepEqual(await runBRawSend({...ctx,phase:'B_RAW_SEND'},scope),saved);
  assert.deepEqual(await runBRawSend({...ctx,phase:'B_RAW_SEND_READ'},scope),saved);
  assert.equal(h.posts(),1);
  assert.equal(actions,1);
  assert.ok((await h.read('SELECT revoked_at FROM serial_pilot_release_b_raw_ledger_grants')).revoked_at);
  assert.equal((await h.read("SELECT state FROM stable_projection_writes WHERE projection='EXPENSE_RAW'")).state,'IN_FLIGHT');
});

test('release B RAW ledger retains accepted lost-ACK bytes in Workerd with no replay',async t=>{
  const h=await setupRawLedger(t,{workerd:true,mode:'LOST'});
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const budget=new InvocationBindingBudget({d1:50,queue:1});
  const env={...h.env,DB:budget.wrapD1(h.db),JOB_QUEUE:budget.wrapQueue(h.env.JOB_QUEUE)};
  assert.deepEqual(await h.dispatch(env),{outcome:'RECONCILE'});
  const first=budget.snapshot().used;
  t.diagnostic('RAW ledger binding calls: '+first.d1+' D1, '+h.reads()+' synthetic GETs');
  assert.ok(first.d1>0&&first.d1<=50);
  assert.equal(first.queue,0);
  const d=await h.read('SELECT * FROM serial_pilot_release_b_raw_ledger_preparations');
  const evidence=await h.read("SELECT * FROM continuous_ledger_write_evidence WHERE projection='EXPENSE_RAW'");
  assert.equal(d.target_row,2);
  assert.equal(evidence.before_digest,d.before_digest);
  assert.equal(evidence.payload_digest,d.payload_digest);
  assert.equal(evidence.marker,d.marker);
  assert.equal((await h.read('SELECT marker FROM atomic_daily_marker_reservations WHERE operation_token=?',h.admitted.operationToken)).marker,d.reservation_marker);
  assert.equal((await h.read("SELECT state FROM stable_projection_writes WHERE projection='EXPENSE_RAW'")).state,'IN_FLIGHT');
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_b_raw_ledger_spends')).n,1);
  assert.equal(h.formula[1][25],JSON.parse(d.request_body).requests[0].findReplace.replacement);
  const reads=h.reads();
  assert.deepEqual(await h.dispatch(),{outcome:'RECONCILE'});
  const replacement={...h.env,CF_VERSION_METADATA:{id:worker},ISSUE348_ROUND_B_RAW_LEDGER_ENABLED:'false'};
  assert.deepEqual(await h.readReleaseBRawLedger(replacement,h.selection),{outcome:'RECONCILE',requestDigest:d.request_digest,evidence:'DISPATCH_RECORDED'});
  assert.deepEqual(await h.readReleaseBRawLedger(replacement,{...h.selection,externalFenceDigest:'e'.repeat(64)}),{outcome:'UNVERIFIED'});
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),1);
});

test('release B RAW ledger appends exactly one canonical row after the existing RAW grid in Workerd',async t=>{
  const h=await setupRawLedger(t,{workerd:true,mode:'APPEND'});
  const {decodeLedgerCarrier,ledgerCarrierAppendRequest}=require('../dist/sheets/atomic-expense-ledger-template.js');
  const baseline=structuredClone({formula:h.formula,effective:h.effective,reports:h.reportFormulas});
  assert.deepEqual(await h.dispatch(),{outcome:'RECONCILE'});
  const saved=await h.read('SELECT * FROM serial_pilot_release_b_raw_ledger_preparations');
  assert.equal(saved.write_mode,'APPEND');
  assert.equal(saved.before_rows,baseline.formula.length);
  assert.equal(saved.target_row,baseline.formula.length+1);
  assert.equal(h.formula.length,saved.target_row);
  assert.equal(h.effective.length,saved.target_row);
  const payload=h.formula.at(-1)[25];
  assert.equal(decodeLedgerCarrier(payload)?.writeMarker,saved.marker);
  assert.deepEqual(JSON.parse(saved.request_body),{requests:[ledgerCarrierAppendRequest('EXPENSE_RAW',3,payload)]});
  assert.deepEqual({formula:h.formula.slice(0,-1),effective:h.effective.slice(0,-1),reports:h.reportFormulas},baseline);
  assert.deepEqual(await h.dispatch(),{outcome:'RECONCILE'});
  assert.equal(h.posts(),1);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_b_raw_ledger_spends')).n,1);
});

test('release B RAW ledger reconciles an unacknowledged D1 preparation without sending',async t=>{
  const h=await setupRawLedger(t);
  const batch=h.db.batch.bind(h.db);
  h.db.batch=async statements=>{
    const result=await batch(statements);
    if(statements.some(statement=>statement.sql.includes('INSERT INTO serial_pilot_release_b_raw_ledger_preparations')))
      throw Error('synthetic lost preparation response');
    return result;
  };
  assert.deepEqual(await h.dispatch(),{outcome:'RECONCILE'});
  const saved=await h.read('SELECT request_digest FROM serial_pilot_release_b_raw_ledger_preparations');
  assert.deepEqual(await h.readReleaseBRawLedger(h.env,h.selection),{
    outcome:'RECONCILE',requestDigest:saved.request_digest,evidence:'PREPARED',
  });
  assert.deepEqual(await h.dispatch(),{outcome:'RECONCILE'});
  assert.equal(h.posts(),0);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_b_raw_ledger_spends')).n,0);
});

test('release B RAW ledger blocks unchanged-marker RAW drift during the last reports sweep in Workerd',async t=>{
  const h=await setupRawLedger(t,{workerd:true,mode:'LATE_REPORT_RAW_DRIFT'});
  const originalMarker=h.formula[1][25];
  assert.deepEqual(await h.dispatch(),{outcome:'RECONCILE'});
  const saved=await h.read('SELECT target_row,reservation_marker FROM serial_pilot_release_b_raw_ledger_preparations');
  assert.equal(saved?.target_row,2);
  assert.equal(saved.reservation_marker,originalMarker);
  assert.equal(h.formula[1][25],originalMarker);
  assert.equal(h.formula[1][17],'changed during final report sweep');
  assert.equal(h.posts(),0);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_b_raw_ledger_spends')).n,0);
});

test('release B RAW ledger keeps the original preparation on exact pre-spend drift',async t=>{
  for(const mode of ['ROW_DRIFT','SOURCE_DRIFT','LATE_TAB_DRIFT','REVOKED'])await t.test(mode,async sub=>{
    const h=await setupRawLedger(sub,{mode});
    assert.deepEqual(await h.dispatch(),{outcome:'RECONCILE'});
    assert.equal(h.posts(),0);
    const d=await h.read('SELECT * FROM serial_pilot_release_b_raw_ledger_preparations');
    assert.equal(d.target_row,2);
    assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_b_raw_ledger_spends')).n,0);
    assert.deepEqual(await h.state(),h.before);
    assert.deepEqual(await h.dispatch(),{outcome:'RECONCILE'});
    assert.equal(h.posts(),0);
  });
});

test('release B RAW ledger rejects stale scope and a low D1 allowance',async t=>{
  const h=await setupRawLedger(t);
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const stale={...h.env,CF_VERSION_METADATA:{id:worker}};
  assert.deepEqual(await h.dispatch(stale),{outcome:'UNVERIFIED'});
  assert.equal(h.reads(),0);
  const low=new InvocationBindingBudget({d1:5,queue:1});
  assert.deepEqual(await h.dispatch({...h.env,DB:low.wrapD1(h.db)}),{outcome:'UNVERIFIED'});
  assert.equal(low.snapshot().used.d1,5);
  assert.equal(h.posts(),0);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_b_raw_ledger_preparations')).n,0);
  assert.throws(()=>h.sql.exec(`INSERT INTO serial_pilot_release_b_raw_ledger_grants
    (grant_digest,round_id,operation_token,lease_token,pause_digest,worker_version,writer_digest,external_fence_digest,approved_at,expires_at)
    SELECT '${'e'.repeat(64)}',round_id,operation_token,lease_token,pause_digest,worker_version,writer_digest,external_fence_digest,approved_at,expires_at
    FROM serial_pilot_release_b_raw_ledger_grants`),/RAW ledger grant unverified/);
});

test('release B RAW ledger migration reruns without changing the original prepared evidence',async t=>{
  const h=await setupRawLedger(t);
  assert.deepEqual(await h.dispatch(),{outcome:'RECONCILE'});
  const saved=await h.read('SELECT * FROM serial_pilot_release_b_raw_ledger_preparations');
  assert.ok(saved.prepare_token);
  h.sql.exec(readFileSync(new URL('../migrations/0084_issue348_release_b_raw_ledger.sql',import.meta.url),'utf8'));
  assert.deepEqual(await h.read('SELECT * FROM serial_pilot_release_b_raw_ledger_preparations'),saved);
  assert.equal((await h.read('SELECT verified FROM serial_pilot_release_b_raw_ledger_integrity')).verified,1);
  assert.deepEqual(h.sql.prepare('PRAGMA foreign_key_check').all(),[]);
  h.sql.exec(`DROP TRIGGER serial_pilot_release_b_raw_ledger_prepare_apply;
    CREATE TRIGGER serial_pilot_release_b_raw_ledger_prepare_apply AFTER INSERT ON serial_pilot_release_b_raw_ledger_preparations
    BEGIN SELECT 1; END;`);
  assert.equal(await h.read('SELECT verified FROM serial_pilot_release_b_raw_ledger_integrity'),null);
  assert.deepEqual(await h.readReleaseBRawLedger(h.env,h.selection),{outcome:'UNVERIFIED'});

});

test('release B RAW positive proof seals the original accepted spend exactly once in Workerd',async t=>{
  const h=await setupRawProof(t,{workerd:true});
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const budget=new InvocationBindingBudget({d1:50,queue:1});
  h.env.DB=budget.wrapD1(h.db);
  const original=await h.state();
  assert.deepEqual(await h.observe(),{outcome:'PROOF_RECORDED',stage:'EXPENSE_RAW'});
  assert.equal((await h.read("SELECT state FROM stable_projection_writes WHERE projection='EXPENSE_RAW'")).state,'VERIFIED');
  const proof=await h.read('SELECT * FROM serial_pilot_release_b_raw_proofs');
  assert.equal(proof.dispatch_token,h.sent.dispatch_token);
  assert.equal((await h.read("SELECT preimage_digest FROM stable_expense_projection_preimages WHERE projection='EXPENSE_RAW'")).preimage_digest,proof.preimage_digest);
  assert.deepEqual(await h.state(),original);
  assert.equal(h.posts(),1);
  assert.equal(h.proofPosts(),0);
  assert.equal(h.queue.length,0);
  t.diagnostic('RAW proof D1 calls: '+budget.snapshot().used.d1);
});

test('protected RAW proof reads the original row in Workerd and recovers its lost Worker reply',async t=>{
  const h=await setupRawProof(t,{workerd:true,protectedSpend:true});
  const {runBRawProof}=await import('../scripts/prod-issue348-b-raw-proof.mjs');
  const {handleAdmin}=require('../dist/admin/handler.js');
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const auth='synthetic-private-token-'.repeat(3);
  const scope={round_id:round,spreadsheet_id:'book'};
  Object.assign(h.env,{ADMIN_TOKEN:auth,ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true'});
  let approval,actions=0;
  const ctx={sha:'a'.repeat(40),version:h.workerVersion,databaseId:'synthetic-d1',backupCreatedAt:Date.now(),
    env:{ORIGIN_FINGERPRINT:'a'.repeat(64),ROUND_ID_SHA256:hash(round),ROUND_B_RAW_REQUEST_SHA256:h.selection.requestDigest,
      ORIGIN_WRITER_SHA256:hash(email),ORIGIN_FENCE_SHA256:h.selection.externalFenceDigest,EXPECTED_WORKER_VERSION_SHA256:hash(h.workerVersion),
      PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
    d1:async(sql,params=[])=>{
      const result=await h.db.prepare(sql).bind(...params.map(String)).all();
      assert.equal(result.success,true);
      return result.results;
    },
    verifyProfile:async(version,flags)=>{
      assert.equal(version,h.workerVersion);
      assert.equal(flags.ISSUE348_ROUND_B_RAW_PROOF_ENABLED,'true');
    },
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),bRawProofReaderSha256:h.proofReader}),
    requireOwnerApproval:async(value)=>assert.equal(value,'Approved #348 B RAW proof SHA-256: '+approval),
    preflightWrite:async()=>{},
    admin:async body=>{
      actions++;
      const reply=await handleAdmin(new Request('https://example.invalid/admin/stable-sync/serial-round-recovery',{
        method:'POST',headers:{authorization:'Bearer '+auth,'x-malipang-expected-worker-version':h.workerVersion},
        body:JSON.stringify(body),
      }),h.env,{});
      assert.equal((await reply.json()).outcome,'PROOF_RECORDED');
      throw Error('synthetic Worker response loss');
    },
  };
  const original=await h.state();
  const prepared=await runBRawProof({...ctx,phase:'B_PREPARE_RAW_PROOF'},scope);
  assert.equal(prepared.status,'B_RAW_PROOF_PREPARED');
  assert.equal(h.rawReads(),0);
  approval=prepared.approvalSha256;
  await assert.rejects(runBRawProof({...ctx,phase:'B_OBSERVE_RAW_PROOF'},scope),/ISSUE348_B_RAW_PROOF_READBACK_REQUIRED/);
  const verified=await runBRawProof({...ctx,phase:'B_RAW_PROOF_READ'},scope);
  assert.equal(verified.status,'B_RAW_VERIFIED');
  assert.match(verified.bRawProofSha256,/^[a-f0-9]{64}$/);
  assert.deepEqual(await runBRawProof({...ctx,phase:'B_OBSERVE_RAW_PROOF'},scope),verified);
  assert.equal(actions,1);
  assert.ok(h.rawReads()>0);
  assert.equal(h.proofPosts(),0);
  assert.deepEqual(await h.state(),original);
});

test('release B RAW positive proof holds the exact journal after late provider or authority drift',async t=>{
  for(const drift of ['row','target','pair','source','grant']) await t.test(drift,async sub=>{
    const h=await setupRawProof(sub,{drift});
    assert.deepEqual(await h.observe(),{outcome:'RECONCILE'});
    assert.equal(h.reportsRead(),true);
    assert.equal((await h.read("SELECT state FROM stable_projection_writes WHERE projection='EXPENSE_RAW'")).state,'IN_FLIGHT');
    assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_raw_proofs'),null);
    assert.equal(h.proofPosts(),0);
  });
});

test('release B RAW positive proof observes append under the same expired lease',async t=>{
  const h=await setupRawProof(t,{append:true,expired:true});
  assert.equal(h.sent.ledger_write_mode,'APPEND');
  const prior=await h.state();
  assert.ok(await h.read("SELECT 1 AS expired FROM sync_jobs WHERE job_id=? AND lease_until<=strftime('%Y-%m-%dT%H:%M:%fZ','now')",jobId));
  assert.deepEqual(await h.observe(),{outcome:'PROOF_RECORDED',stage:'EXPENSE_RAW'});
  assert.deepEqual(await h.state(),prior);
  assert.equal(h.proofPosts(),0);
});

test('release B RAW positive proof rejects an equivalent but different APPEND formula',async t=>{
  const h=await setupRawProof(t,{append:true,drift:'append formula'});
  assert.deepEqual(await h.observe(),{outcome:'RECONCILE'});
  assert.equal((await h.read("SELECT state FROM stable_projection_writes WHERE projection='EXPENSE_RAW'")).state,'IN_FLIGHT');
  assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_raw_proofs'),null);
  assert.equal(h.proofPosts(),0);
});

test('release B RAW positive proof excludes overlapping authority and resolves the original D1 reply',async t=>{
  const h=await setupRawProof(t);
  await assert.rejects(h.grant('b'.repeat(64),'71111111-1111-4111-8111-111111111111'),/RAW proof grant unverified/);
  const prepare=h.db.prepare;
  h.db.prepare=function(sql){
    const statement=prepare.call(this,sql);
    if(sql.startsWith('INSERT INTO serial_pilot_release_b_raw_proofs')){
      const run=statement.run.bind(statement);
      statement.run=async()=>{await run();throw Error('synthetic lost proof apply reply')};
    }
    return statement;
  };
  assert.deepEqual(await h.observe(),{outcome:'PROOF_RECORDED',stage:'EXPENSE_RAW'});
  const readCount=h.rawReads();
  assert.deepEqual(await h.observe(),{outcome:'PROOF_RECORDED',stage:'EXPENSE_RAW'});
  assert.equal(h.rawReads(),readCount);
  const result=await h.read('SELECT * FROM serial_pilot_release_b_raw_proofs');
  h.sql.exec(readFileSync(new URL('../migrations/0085_issue348_release_b_raw_proof.sql',import.meta.url),'utf8'));
  h.sql.exec(readFileSync(new URL('../migrations/0090_issue348_release_b_detail_proof.sql',import.meta.url),'utf8'));
  assert.deepEqual(await h.read('SELECT * FROM serial_pilot_release_b_raw_proofs'),result);
  assert.deepEqual(h.sql.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('release B RAW positive proof rejects a same-table inert apply trigger',async t=>{
  const h=await setupRawProof(t);
  assert.throws(()=>h.sql.exec("UPDATE stable_projection_writes SET state='VERIFIED' WHERE projection='EXPENSE_RAW'"),/provider journal fenced/);
  h.sql.exec(`DROP TRIGGER serial_pilot_release_b_raw_proof_apply;
    CREATE TRIGGER serial_pilot_release_b_raw_proof_apply AFTER INSERT ON serial_pilot_release_b_raw_proofs BEGIN SELECT 1; END;`);
  assert.deepEqual(await h.observe(),{outcome:'RECONCILE'});
  assert.equal(h.rawReads(),0);
  assert.equal(h.noticePairs(),0);
  assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_raw_proofs'),null);
});

test('release B RAW positive proof rolls back the journal and receipt if the canonical preimage fails',async t=>{
  const h=await setupRawProof(t);
  const prior=await h.state();
  h.sql.exec(`CREATE TRIGGER synthetic_raw_preimage_failure BEFORE INSERT ON stable_expense_projection_preimages
    WHEN NEW.projection='EXPENSE_RAW' BEGIN SELECT RAISE(ABORT,'synthetic RAW preimage failure'); END;`);
  assert.deepEqual(await h.observe(),{outcome:'RECONCILE'});
  assert.equal(h.reportsRead(),true);
  assert.equal((await h.read("SELECT state FROM stable_projection_writes WHERE projection='EXPENSE_RAW'")).state,'IN_FLIGHT');
  assert.equal(await h.read("SELECT preimage_digest FROM stable_expense_projection_preimages WHERE projection='EXPENSE_RAW'"),null);
  assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_raw_proofs'),null);
  assert.deepEqual(await h.state(),prior);
  assert.equal(h.proofPosts(),0);
});

test('release B RAW proof receipt stays readable after grant and Worker replacement',async t=>{
  const {readReleaseBRawProof}=require('../dist/sheets/release-b-raw-proof.js');
  const h=await setupRawProof(t);
  assert.deepEqual(await h.observe(),{outcome:'PROOF_RECORDED',stage:'EXPENSE_RAW'});
  const original=await h.read('SELECT * FROM serial_pilot_release_b_raw_proofs');
  assert.equal((await h.db.prepare(`UPDATE serial_pilot_release_b_raw_proof_grants
    SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grant_digest=?`).bind(original.grant_digest).run()).success,true);
  const originalWorker=h.env.CF_VERSION_METADATA.id;
  const replacement='77777777-7777-4777-8777-777777777777';
  h.env.CF_VERSION_METADATA={id:replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const seenGoogle=globalThis.fetch.mock.callCount();
  const expected={outcome:'PROOF_RECORDED',stage:'EXPENSE_RAW',proofDigest:original.proof_digest,verifiedByVersion:originalWorker};
  assert.deepEqual(await readReleaseBRawProof(h.env,h.selection,replacement),expected);
  assert.deepEqual(await readReleaseBRawProof(h.env,h.selection,replacement),expected);
  assert.deepEqual(await readReleaseBRawProof(h.env,{...h.selection,requestDigest:'1'.repeat(64)},replacement),{outcome:'RECONCILE'});
  assert.deepEqual(await readReleaseBRawProof(h.env,h.selection,originalWorker),{outcome:'RECONCILE'});
  assert.deepEqual(await readReleaseBRawProof({...h.env,GOOGLE_SPREADSHEET_ID:'unrelated'},h.selection,replacement),{outcome:'RECONCILE'});
  assert.equal(globalThis.fetch.mock.callCount(),seenGoogle);
  assert.deepEqual(await h.read('SELECT * FROM serial_pilot_release_b_raw_proofs'),original);
});

test('protected B RAW READY verifies the original notice and retains its receipt after a late D1 reply',async t=>{
  const h=await setupRawReady(t,{workerd:true,mode:'LOST',protectedSpend:true,seedRawReadyGrant:false});
  const {runBRawReady}=await import('../scripts/prod-issue348-b-raw-ready.mjs');
  const {handleAdmin}=require('../dist/admin/handler.js');
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const auth='synthetic-private-token-'.repeat(3),scope={round_id:round,spreadsheet_id:'book'};
  const version=h.env.CF_VERSION_METADATA.id;
  Object.assign(h.env,{ADMIN_TOKEN:auth,ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true'});
  let approval,lateClock;
  const actions=[];
  const lateDB=new Proxy(h.db,{get(target,member){
    if(member==='batch')return async statements=>{
      const result=await target.batch(statements);
      const saved=await target.prepare('SELECT 1 AS ok FROM serial_pilot_release_b_raw_ready_results').first();
      if(saved?.ok===1&&!lateClock){
        const late=Date.now()+16*60000;
        lateClock=t.mock.method(Date,'now',()=>late);
      }
      return result;
    };
    const value=Reflect.get(target,member);
    return typeof value==='function'?value.bind(target):value;
  }});
  const ctx={sha:'a'.repeat(40),version,databaseId:'synthetic-d1',backupCreatedAt:Date.now(),
    env:{ORIGIN_FINGERPRINT:'a'.repeat(64),ROUND_ID_SHA256:hash(round),ROUND_B_RAW_PROOF_SHA256:h.rawProof.proof_digest,
      ORIGIN_WRITER_SHA256:hash(email),ORIGIN_FENCE_SHA256:h.fence,EXPECTED_WORKER_VERSION_SHA256:hash(version),
      PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
    d1:async(sql,params=[])=>{
      const result=await h.db.prepare(sql).bind(...params.map(String)).all();
      assert.equal(result.success,true);
      return result.results;
    },
    verifyProfile:async(_version,flags)=>assert.equal(flags.ISSUE348_ROUND_B_RAW_READY_ENABLED,'true'),
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),bRawReadyReaderSha256:h.readyReader}),
    requireOwnerApproval:async(value)=>assert.equal(value,approval),
    preflightWrite:async()=>{},
    admin:async body=>{
      actions.push(body.mode);
      const env=body.mode==='OBSERVE'?{...h.env,DB:lateDB}:h.env;
      const reply=await handleAdmin(new Request('https://example.invalid/admin/stable-sync/serial-round-recovery',{
        method:'POST',headers:{authorization:'Bearer '+auth,'x-malipang-expected-worker-version':version},
        body:JSON.stringify(body),
      }),env,{});
      return {ok:reply.ok,body:await reply.json()};
    },
  };
  const run=phase=>runBRawReady({...ctx,phase},scope);
  const prepared=await run('B_PREPARE_RAW_READY_DISPATCH');
  assert.equal(prepared.status,'B_RAW_READY_PREPARED');
  approval='Approved #348 B RAW READY DISPATCH SHA-256: '+prepared.approvalSha256;
  const spent=await run('B_RAW_READY_DISPATCH');
  assert.equal(spent.status,'B_RAW_READY_NEEDS_OBSERVATION');
  assert.deepEqual(await run('B_RAW_READY_DISPATCH'),spent);
  const observe=await run('B_PREPARE_RAW_READY_OBSERVE');
  assert.equal(observe.status,'B_RAW_READY_PREPARED');
  approval='Approved #348 B RAW READY OBSERVE SHA-256: '+observe.approvalSha256;
  await assert.rejects(run('B_RAW_READY_OBSERVE'),/ISSUE348_B_RAW_READY_READBACK_REQUIRED/);
  assert.ok(lateClock);
  lateClock.mock.restore();
  const receipt=await run('B_RAW_READY_READ');
  assert.equal(receipt.status,'B_RAW_READY_RECORDED');
  assert.match(receipt.bRawReadySha256,/^[a-f0-9]{64}$/);
  assert.deepEqual(await run('B_RAW_READY_OBSERVE'),receipt);
  assert.deepEqual(actions,['DISPATCH','OBSERVE']);
  assert.equal(h.posts(),1);
  assert.deepEqual(await h.state(),h.before);
});

test('release B RAW READY observes an exact lost reply and records only the typed DETAIL cursor in Workerd',async t=>{
  const h=await setupRawReady(t,{workerd:true,mode:'LOST'});
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const dispatch=new InvocationBindingBudget({d1:50,queue:1});
  h.env.DB=dispatch.wrapD1(h.db);
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),1);
  assert.equal(await h.read('SELECT next_stage FROM serial_pilot_release_b_raw_ready_results'),null);
  await h.authorizeObserve();
  const observe=new InvocationBindingBudget({d1:50,queue:1});
  h.env.DB=observe.wrapD1(h.db);
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'READY_RECORDED',nextStage:'DETAIL'});
  assert.equal((await h.read('SELECT next_stage FROM serial_pilot_release_b_raw_ready_results')).next_stage,'DETAIL');
  assert.deepEqual(await h.state(),h.before);
  assert.equal(h.queue.length,0);
  t.diagnostic('RAW READY D1 calls: dispatch='+dispatch.snapshot().used.d1+' observe='+observe.snapshot().used.d1);
  h.env.CF_VERSION_METADATA={id:'74444444-4444-4444-8444-444444444444'};
  h.env.ISSUE348_ROUND_B_RAW_READY_ENABLED='false';
  const reads=h.reads();
  assert.equal((await h.history()).outcome,'READY_HISTORY');
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),1);
});

test('release B RAW READY retains RAW and its proof after a partial notice or late provider drift',async t=>{
  for(const mode of ['PARTIAL','pair','raw','target','source']) await t.test(mode,async sub=>{
    const h=await setupRawReady(sub,{mode});
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    assert.equal(h.posts(),1);
    await h.authorizeObserve();
    if(mode!=='PARTIAL') h.setDrift(mode);
    assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
    assert.equal(await h.read('SELECT next_stage FROM serial_pilot_release_b_raw_ready_results'),null);
    assert.deepEqual(await h.state(),h.before);
    assert.equal(h.posts(),1);
  });
});

test('release B RAW READY rejects an overlapping grant and late RAW drift before spending',async t=>{
  const h=await setupRawReady(t);
  await assert.rejects(h.issue('DISPATCH','5'.repeat(64),'74444444-4444-4444-8444-444444444444'),/RAW READY grant unverified/);
  h.setDrift('raw');
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_raw_ready_spends'),null);
  assert.equal(h.posts(),0);
  assert.deepEqual(await h.state(),h.before);
});

test('release B RAW READY keeps an uncertain D1 spend inert and checks the installed result guard',async t=>{
  await t.test('spent acknowledgement lost',async sub=>{
    const h=await setupRawReady(sub);
    intercept(h,'serial_pilot_release_b_raw_ready_spends',async run=>{await run();throw Error('synthetic D1 spend reply lost')});
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    assert.ok(await h.read('SELECT dispatch_token FROM serial_pilot_release_b_raw_ready_spends'));
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    await h.authorizeObserve();
    assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
    assert.equal(h.posts(),0);
    assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_raw_ready_results'),null);
    assert.deepEqual(await h.state(),h.before);
  });
  await t.test('same-table no-op result guard',async sub=>{
    const h=await setupRawReady(sub);
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    await h.authorizeObserve();
    h.sql.exec(`DROP TRIGGER serial_pilot_release_b_raw_ready_result_guard;
      CREATE TRIGGER serial_pilot_release_b_raw_ready_result_guard BEFORE INSERT ON serial_pilot_release_b_raw_ready_results
      BEGIN SELECT 1; END;`);
    const reads=h.reads();
    assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
    assert.equal(h.reads(),reads);
    assert.equal(await h.read('SELECT * FROM serial_pilot_release_b_raw_ready_results'),null);
  });
});

test('release B RAW READY derives the notice from current REVIEW state',async t=>{
  const h=await setupRawReady(t);
  assert.ok(await h.read("SELECT 1 AS ok FROM sync_jobs WHERE job_id='a-job' AND status='REVIEW'"));
  await h.db.prepare("UPDATE sync_jobs SET status='COMPLETED' WHERE job_id='a-job'").run();
  assert.equal(await h.read("SELECT 1 FROM sync_jobs WHERE status='REVIEW'"),null);
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),1);
  assert.equal((await h.read('SELECT ready_status FROM serial_pilot_release_b_raw_ready_attempts')).ready_status,'พร้อมแก้ไข');
});

test('release B RAW READY resolves only the original applied D1 receipt after its reply is lost',async t=>{
  const h=await setupRawReady(t);
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),1);
  await h.authorizeObserve();
  const prepare=h.db.prepare;
  h.db.prepare=function(sql){
    const statement=prepare.call(this,sql);
    if(sql.startsWith('INSERT INTO serial_pilot_release_b_raw_ready_results')){
      const run=statement.run.bind(statement);
      statement.run=async()=>{await run();throw Error('synthetic lost RAW READY result reply')};
    }
    return statement;
  };
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'READY_RECORDED',nextStage:'DETAIL'});
  const reads=h.reads();
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'READY_RECORDED',nextStage:'DETAIL'});
  assert.equal(h.reads(),reads);
  const result=await h.read('SELECT * FROM serial_pilot_release_b_raw_ready_results');
  h.sql.exec(readFileSync(new URL('../migrations/0086_issue348_release_b_raw_ready.sql',import.meta.url),'utf8'));
  assert.deepEqual(await h.read('SELECT * FROM serial_pilot_release_b_raw_ready_results'),result);
  assert.deepEqual(h.sql.prepare('PRAGMA foreign_key_check').all(),[]);
  assert.deepEqual(await h.state(),h.before);
  assert.equal(h.posts(),1);
});

test('release B RAW READY does not POST after authority changes during the spend reply',async t=>{
  const changes={
    revocation:"UPDATE serial_pilot_release_b_raw_ready_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE mode='DISPATCH'",
    source:'UPDATE stable_source_revision SET revision=revision+1 WHERE singleton=1',
  };
  for(const [reason,sql] of Object.entries(changes)) await t.test(reason,async sub=>{
    const h=await setupRawReady(sub);
    intercept(h,'serial_pilot_release_b_raw_ready_spends',async run=>{
      const saved=await run();
      assert.ok(saved.dispatch_token);
      assert.equal((await h.db.prepare(sql).run()).success,true);
      return saved;
    });
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    assert.ok(await h.read('SELECT dispatch_token FROM serial_pilot_release_b_raw_ready_spends'));
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    assert.equal(h.posts(),0);
    assert.equal(await h.read('SELECT next_stage FROM serial_pilot_release_b_raw_ready_results'),null);
    assert.deepEqual(await h.state(),h.before);
  });
});

test('earlier scoped B sends stay inert when the spend reply carries superseded authority',async t=>{
  const stages=[
    ['daily_ready',setup,h=>h.run('DISPATCH')],
    ['raw_pause',setupRawPause,h=>h.run('DISPATCH')],
    ['raw_ledger',setupRawLedger,h=>h.dispatch()],
  ];
  for(const [stage,make,send] of stages) await t.test(stage,async sub=>{
    const h=await make(sub);
    const spends='serial_pilot_release_b_'+stage+'_spends';
    intercept({...h,DB:h.db??h.DB},spends,async run=>{
      const spent=await run();
      assert.ok(spent.dispatch_token);
      h.sql.exec("UPDATE stable_source_revision SET revision=revision+1 WHERE singleton=1");
      return spent;
    });
    assert.equal((await send(h)).outcome,'RECONCILE');
    assert.ok(await h.read('SELECT dispatch_token FROM '+spends));
    assert.equal((await send(h)).outcome,'RECONCILE');
    assert.equal(h.posts(),0);
  });
});
