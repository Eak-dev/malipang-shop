import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {releaseBFixture,email,jobId,successorJobId,round,workerdFixture} from './helpers/issue348-release-b-fixture.mjs';
import {
  assertCDailyReady,
  assertCDailyRetained,
  assertCDailyVerified,
  assertCPauseObserved,
  assertCRawAdmitted,
  assertCRawLedgerRetained,
  assertCRawPauseAttached,
  assertCRawReady,
  assertCRawVerified,
  assertFinalClosed,
  fullDailyCarrierFixtures,
  protectedCAdoptionFixtures,
  protectedCDailyFences,
  require,
  setupCAfterB,
  setupCCompletedAdoption,
  setupCDaily,
  setupCDailyProof,
  setupCDailyReady,
  setupCPause,
  setupCRawAdmission,
  setupCRawLedger,
  setupCRawPause,
  setupCRawProof,
  setupCRawReady,
  setupFinalClose,
  setupFinalProof
} from './issue348-round-fixtures.mjs';

async function assertSuccessorReserved(h,result,original){
  assert.equal(result.outcome,'C_RESERVED');
  assert.equal(result.predecessor,'COMPLETED_B');
  assert.equal(result.predecessorJobId,jobId);
  assert.equal(result.successorJobId,successorJobId);
  const [current,claim,epoch,admission]=await h.state();
  assert.deepEqual(current,original);
  const row=await h.read('SELECT * FROM serial_pilot_release_c_after_b_reservations');
  assert.equal(row.receipt_digest,result.receiptDigest);
  assert.equal(row.b_close_digest,h.b.close_digest);
  assert.equal(claim.operation_token,row.c_claim_token);
  assert.equal(claim.state,'HELD');
  assert.equal(claim.notice_stamp,null);
  assert.equal(claim.notice_identity,null);
  assert.equal(epoch.epoch_id,row.c_epoch_id);
  assert.equal(epoch.state,'ARMED');
  assert.equal(admission.expense_id,'exp_c');
  assert.equal(await h.read('SELECT operation_token FROM stable_recovery_operations WHERE epoch_id=?',epoch.epoch_id),null);
  assert.equal(await h.read('SELECT c_job_id FROM serial_pilot_release_c_park_reservations'),null);
  assert.equal(await h.read('SELECT lease_token FROM serial_pilot_release_c_adoptions'),null);
  assert.equal((await h.read('SELECT state FROM serial_pilot_rounds WHERE round_id=?',round)).state,'OPEN');
  assert.equal(h.queue.length,0);
}

test('release C reserves only ordered member one after completed B',async t=>{
  const h=await setupCAfterB(t);
  Object.assign(h.env,{STABLE_RECOVERY_GATE_ENABLED:'false',MONTHLY_REPORT_OPERATOR_ENABLED:'true'});
  const [original]=await h.state();
  const posts=h.posts(),prepare=h.db.prepare;
  h.db.prepare=function(sql){
    const statement=prepare.call(this,sql);
    if(sql.startsWith('INSERT INTO serial_pilot_release_c_after_b_reservations')){
      const run=statement.run.bind(statement);
      statement.run=async()=>{await run();throw Error('synthetic committed C reservation ACK lost');};
    }
    return statement;
  };
  assert.deepEqual(await h.run({cJobId:jobId}),{outcome:'RECONCILE'});
  const [one,two]=await Promise.all([h.run(),h.run()]);
  await assertSuccessorReserved(h,one,original);
  assert.deepEqual(two,one);
  await assert.rejects(h.db.prepare("UPDATE sync_jobs SET status='PROCESSING', attempt_count=attempt_count+1 WHERE job_id=?")
    .bind(successorJobId).run(),/RELEASE_B_QUEUE_FENCED/);
  h.env.CF_VERSION_METADATA={id:'79997777-7777-4777-8777-777777777777'};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const reads=h.reads();
  assert.deepEqual(await h.history(),one);
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts);
});

test('release C holds when completed B READY, D1 source, or workbook exclusion changes',async t=>{
  for(const kind of ['ready','source','epoch','failed']) await t.test(kind,async sub=>{
    const h=await setupCAfterB(sub);
    const original=await h.state(),reads=h.reads(),posts=h.posts();
    if(kind==='ready') h.changeNoticeStamp('2026-12-03 12:00:00');
    if(kind==='source') {
      await h.db.prepare("UPDATE expense_events SET description='C changed after authorization' WHERE expense_id='exp_c'").run();
    }
    if(kind==='epoch'){
      await h.db.prepare(`INSERT INTO stable_recovery_epochs(epoch_id,spreadsheet_id,state,target_type,target_key,target_version,created_at,updated_at)
        VALUES('other-workbook-epoch','book','ARMED','EXPENSE','exp_other',1,'now','now')`).run();
    }
    if(kind==='failed'){
      await h.db.prepare(`INSERT INTO failed_jobs (id,queue_name,job_key,trace_id,payload_json,error,status,created_at,updated_at)
        VALUES('synthetic-c-failure','malipang-jobs','EXPENSE:exp_c:1','trace-c','{}','UNSETTLED','OPEN','now','now')`).run();
    }
    assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
    assert.equal(await h.read('SELECT c_job_id FROM serial_pilot_release_c_after_b_reservations'),null);
    assert.equal(h.posts(),posts);
    if(kind==='ready') assert.ok(h.reads()>reads);
    else assert.equal(h.reads(),reads);
    const after=await h.state();
    assert.deepEqual(after[0],original[0]);
    assert.equal(after[2],null);
    assert.equal(after[3],null);
    assert.equal(after[1],null);
  });
});

test('release C cannot reserve a successor already present in the sealed B report snapshot',async t=>{
  const proof=await setupFinalProof(t);
  proof.addReportedSuccessor();
  assert.equal((await proof.run()).outcome,'FINAL_PROOF_RECORDED');
  const close=await setupFinalClose(t,{provedFinal:proof});
  assert.deepEqual(await close.run('DISPATCH'),{outcome:'RECONCILE'});
  await close.switchReader();
  await assertFinalClosed(close,await close.run('OBSERVE'));
  const h=await setupCAfterB(t,{closedB:close});
  const original=await h.state(),reads=h.reads(),posts=h.posts();
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.ok(h.reads()>reads);
  assert.equal(h.posts(),posts);
  assert.equal(await h.read('SELECT c_job_id FROM serial_pilot_release_c_after_b_reservations'),null);
  assert.deepEqual(await h.state(),original);
});

test('release C PAUSE observes one exact paired send while C remains pending',async t=>{
  const h=await setupCPause(t,{writerExpires:true});
  await assert.rejects(h.issue('DISPATCH','e4'.repeat(32),h.observer),/PAUSE grant unverified/);
  const reads=h.reads(),posts=h.posts();
  assert.deepEqual(await h.run('DISPATCH',{cSourceDigest:'e5'.repeat(32)}),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  const results=await Promise.all([h.run('DISPATCH'),h.run('DISPATCH')]);
  assert.deepEqual(results,[{outcome:'RECONCILE'},{outcome:'RECONCILE'}]);
  assert.equal(h.posts(),posts+1);
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
  await h.switchReader();
  assert.deepEqual(await h.run('OBSERVE',{}, {...h.env,CF_VERSION_METADATA:{id:h.writer}}),{outcome:'RECONCILE'});

  const prepare=h.db.prepare;
  h.db.prepare=function(sql){
    const statement=prepare.call(this,sql);
    if(sql.startsWith('INSERT INTO serial_pilot_release_c_pause_results')){
      const run=statement.run.bind(statement);
      statement.run=async()=>{await run();throw Error('synthetic committed C PAUSE result ACK lost');};
    }
    return statement;
  };
  const {result,budget}=await h.metered('OBSERVE');
  await assertCPauseObserved(h,result);
  t.diagnostic('C PAUSE OBSERVE D1 calls '+budget.used.d1);
  assert.equal(h.posts(),posts+1);
  h.env.CF_VERSION_METADATA={id:'76667777-7777-4777-8777-777777777777'};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const historyReads=h.reads();
  assert.deepEqual(await h.history(),result);
  assert.deepEqual(await h.history(h.readerGrant),result);
  h.env.DB=await workerdFixture(t,h.sql);
  assert.deepEqual(await h.history(),result);
  assert.equal(h.reads(),historyReads);
});

test('release C PAUSE retains the pending job when the physical notice is partial',async t=>{
  const h=await setupCPause(t,{partial:true});
  const posts=h.posts();
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  await h.switchReader();
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
  assert.deepEqual(await h.history(),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  assert.deepEqual(await h.state(),h.before);
});

test('release C PAUSE rejects late predecessor projection drift',async t=>{
  const h=await setupCPause(t);
  const posts=h.posts();
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  await h.switchReader();
  h.driftLate('daily');
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
  assert.equal(await h.read('SELECT c_claim_token FROM serial_pilot_release_c_pause_results'),null);
  assert.deepEqual(await h.state(),h.before);
});

test('release C PAUSE keeps the original spend and sends nothing when revocation wins before POST',async t=>{
  const h=await setupCPause(t);
  const posts=h.posts(),prepare=h.db.prepare;
  h.db.prepare=function(sql){
    const statement=prepare.call(this,sql);
    if(sql.startsWith('INSERT INTO serial_pilot_release_c_pause_spends')){
      const first=statement.first.bind(statement);
      statement.first=async()=>{
        const spend=await first();
        assert.ok(spend);
        await h.revokeWriter();
        return spend;
      };
    }
    return statement;
  };
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts);
  assert.ok(await h.read('SELECT dispatch_token FROM serial_pilot_release_c_pause_spends'));
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts);
  assert.deepEqual(await h.state(),h.before);
});

function interceptCAdoptionBatch(db,hook){
  const commits=new WeakSet();
  return {
    prepare(sql){
      const statement=db.prepare(sql);
      if(!sql.startsWith('INSERT INTO serial_pilot_release_c_after_b_adoptions'))return statement;
      return {bind(...args){
        const selected=statement.bind(...args);
        commits.add(selected);
        return selected;
      }};
    },
    batch(statements){
      const apply=()=>db.batch(statements);
      return statements.some(statement=>commits.has(statement))?hook(apply):apply();
    },
  };
}

async function assertCompletedCAdopted(h,result,pacing){
  assert.equal(result.outcome,'C_ADOPTED');
  const receipt=await h.read('SELECT * FROM serial_pilot_release_c_after_b_adoptions');
  const [current,claim,epoch,admission]=await h.state();
  assert.equal(current.status,'PROCESSING');
  assert.equal(current.attempt_count,1);
  assert.equal(current.lease_token,receipt.lease_token);
  assert.equal(current.lease_token,result.leaseToken);
  assert.equal(current.lease_until,result.leaseUntil);
  assert.equal(result.receiptDigest,receipt.adoption_digest);
  assert.equal(result.operationToken,claim.operation_token);
  assert.equal(claim.operation_token,h.pause.c_claim_token);
  assert.equal(claim.state,'HELD');
  assert.equal(claim.notice_stamp,h.pause.c_pause_stamp);
  assert.equal(claim.notice_identity,h.pause.origin_notice_identity);
  assert.deepEqual(epoch,h.before[2]);
  assert.deepEqual(admission,h.before[3]);
  assert.equal(epoch.state,'ARMED');
  const operation=await h.read('SELECT * FROM stable_recovery_operations WHERE operation_token=?',claim.operation_token);
  assert.equal(operation.epoch_id,epoch.epoch_id);
  assert.equal(operation.state,'ADMITTED');
  assert.equal(operation.admitted_at,receipt.adopted_at);
  assert.equal((await h.pacing()).total_admissions,pacing.total_admissions+1);
  assert.equal((await h.read('SELECT status FROM sync_jobs WHERE job_id=?',jobId)).status,'COMPLETED');
  assert.equal(await h.read('SELECT lease_token FROM serial_pilot_release_c_adoptions'),null);
  assert.equal(h.queue.length,0);
}

test('release C completed-B adoption requires the sealed PAUSE and grants the first lease once',async t=>{
  const h=await setupCCompletedAdoption(t);
  const pace=await h.pacing(),posts=h.posts();
  await assert.rejects(h.issue('9e'.repeat(32),h.writer),/adoption grant unverified/);
  const reads=h.reads();
  assert.deepEqual(await h.run({pauseDigest:'9e'.repeat(32)}),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  let ackLost=false;
  h.env.DB=interceptCAdoptionBatch(h.db,async apply=>{await apply();ackLost=true;throw Error('synthetic committed adoption ACK lost');});
  const results=await Promise.all([h.metered(),h.metered()]);
  const winner=results.find(entry=>entry.result.outcome==='C_ADOPTED');
  assert.ok(winner);
  assert.equal(ackLost,true);
  assert.equal(results.filter(entry=>entry.result.outcome==='C_ADOPTED').length,1);
  t.diagnostic('C adoption D1 calls '+winner.budget.used.d1);
  await assertCompletedCAdopted(h,winner.result,pace);
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts);

  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  h.env.CF_VERSION_METADATA={id:h.observer};
  await h.revoke();
  const historyReads=h.reads(),known=await h.history();
  assert.equal(known.outcome,'C_ADOPTION_RECORDED');
  assert.equal(known.receiptDigest,winner.result.receiptDigest);
  assert.equal(Object.hasOwn(known,'leaseToken'),false);
  assert.equal((await h.readPause()).outcome,'C_PAUSE_OBSERVED');
  assert.equal(h.reads(),historyReads);
  await assert.rejects(h.db.prepare("UPDATE stable_recovery_operations SET state='VERIFIED',verified_at='now' WHERE operation_token=?")
    .bind(h.pause.c_claim_token).run(),/release C provider operation fenced/);
  await assert.rejects(h.db.prepare("UPDATE sync_jobs SET lease_token='old' WHERE job_id=?").bind(successorJobId).run(),/RELEASE_B_QUEUE_FENCED/);
});

test('release C completed-B adoption holds on changed PAUSE, pacing denial and revocation during commit',async t=>{
  const h=await setupCCompletedAdoption(t);
  const posts=h.posts();
  assert.deepEqual(await h.run({}, {...h.env,CF_VERSION_METADATA:{id:h.observer}}),{outcome:'RECONCILE'});
  h.changeNoticeStamp(h.pause.recorded_ready_stamp);
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  h.changeNoticeStamp(h.pause.c_pause_stamp);
  await h.pace(0);
  const currentPacing=await h.pacing();
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.deepEqual(await h.pacing(),currentPacing);
  await h.pace(150);
  const agedPacing=await h.pacing();
  let reachedCommit=false;
  h.env.DB=interceptCAdoptionBatch(h.db,async apply=>{reachedCommit=true;await h.revoke();return apply();});
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(reachedCommit,true);
  assert.deepEqual(await h.pacing(),agedPacing);
  assert.deepEqual(await h.state(),h.before);
  assert.equal(await h.read('SELECT lease_token FROM serial_pilot_release_c_after_b_adoptions'),null);
  assert.equal(h.posts(),posts);
});

test('release C completed-B adoption retains a revoked committed lease for history only',async t=>{
  const h=await setupCCompletedAdoption(t);
  h.env.DB=interceptCAdoptionBatch(h.db,async apply=>{await apply();await h.revoke();throw Error('synthetic applied then revoked ACK lost');});
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.ok(await h.read('SELECT lease_token FROM serial_pilot_release_c_after_b_adoptions'));
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  h.env.CF_VERSION_METADATA={id:h.observer};
  assert.equal((await h.history()).outcome,'C_ADOPTION_RECORDED');
  assert.equal((await h.state())[0].status,'PROCESSING');
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
});

test('Production C completed-B adoption rejects legacy B DAILY history before a provider read',async t=>{
  const h=await setupCCompletedAdoption(t);
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',STABLE_RECOVERY_GATE_ENABLED:'false',
    MONTHLY_REPORT_OPERATOR_ENABLED:'true'});
  const reads=h.reads(),posts=h.posts();
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts);
  assert.deepEqual(await h.state(),h.before);
});

test('protected completed-B C adoption returns one Workerd lease receipt through lost ACK and replacement reads',async t=>{
  const {runCAfterBAdoption}=await import('../scripts/prod-issue348-c-after-b-adoption.mjs');
  const {handleAdmin}=require('../dist/admin/handler.js');
  const auth='synthetic-private-token-'.repeat(3);
  protectedCAdoptionFixtures.add(t);
  const h=await setupCCompletedAdoption(t,{seedAdoptionGrant:false});
  const pause=h.pause,version=h.adoptionVersion;
  Object.assign(h.env,{ADMIN_TOKEN:auth,ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true'});
  assert.equal((await h.read('SELECT count(*) AS n FROM issue348_b_daily_dispatch_approval_uses')).n,1);
  const db=await workerdFixture(t,h.sql);
  h.adoptionClock.mock.restore();
  // SQLite rehearses the earlier B pacing gap with an advanced clock. Align
  // its immutable PAUSE receipt with Workerd's clock before issuing a grant.
  const resumeIn=Date.parse(pause.c_pause_verified_at)-Date.now()+50;
  assert.ok(resumeIn<95_000);
  if(resumeIn>0)await new Promise(resolve=>setTimeout(resolve,resumeIn));
  assert.equal((await db.prepare(`SELECT ?<=strftime('%Y-%m-%dT%H:%M:%fZ','now') AS ready`)
    .bind(pause.c_pause_verified_at).first()).ready,1);
  h.env.DB={
    prepare(sql){
      const instrument=stmt=>({
        bind(...args){return instrument(stmt.bind(...args));},
        async first(...args){try{return await stmt.first(...args);}catch(error){t.diagnostic('Worker D1: '+error.message);throw error;}},
        async all(){try{return await stmt.all();}catch(error){t.diagnostic('Worker D1: '+error.message);throw error;}},
        run:()=>stmt.run(),
        statement:stmt,
      });
      return instrument(db.prepare(sql));
    },
    async batch(statements){
      try{return await db.batch(statements.map(statement=>statement.statement));}
      catch(error){t.diagnostic('Worker batch: '+error.message);throw error;}
    },
  };
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const scope={round_id:round,spreadsheet_id:'book'};
  const actions=[],writes=[];
  let approved,loseAck=true,queryDb=db;
  const ctx={
    sha:'a'.repeat(40),version,databaseId:'synthetic-d1',backupCreatedAt:Date.now(),DB:db,
    env:{ORIGIN_FINGERPRINT:pause.incident_fingerprint,ROUND_ID_SHA256:hash(round),
      ROUND_C_INITIAL_PAUSE_SHA256:pause.c_pause_digest,ORIGIN_WRITER_SHA256:hash(email),
      ORIGIN_FENCE_SHA256:pause.c_pause_observer_fence,EXPECTED_WORKER_VERSION_SHA256:hash(version),
      PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
    d1:async(sql,params=[])=>{
      if(sql.includes('INSERT INTO'))writes.push('GRANT');
      try{
        const result=await queryDb.prepare(sql).bind(...params.map(String)).all();
        assert.equal(result.success,true);
        return result.results;
      }catch(error){t.diagnostic('Operator D1: '+error.message);throw error;}
    },
    verifyProfile:async(id,flags)=>{
      assert.equal(id,version);
      assert.equal(flags.ISSUE348_ROUND_C_AFTER_B_ADOPTION_ENABLED,'true');
    },
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),cAfterBAdoptionWriterSha256:h.adoptionWriter}),
    requireOwnerApproval:async value=>assert.equal(value,'Approved #348 C adoption SHA-256: '+approved),
    preflightWrite:async()=>{},
    admin:async body=>{
      actions.push(body.stage);
      assert.equal(body.mode,'RUN');
      assert.equal(body.jobId,successorJobId);
      assert.equal(body.selection.pauseDigest,pause.c_pause_digest);
      const reply=await handleAdmin(new Request('https://example.invalid/admin/stable-sync/serial-round-recovery',{
        method:'POST',headers:{authorization:'Bearer '+auth,'x-malipang-expected-worker-version':version},
        body:JSON.stringify(body),
      }),h.env,{});
      const result=await reply.json();
      assert.equal(reply.status,200,JSON.stringify(result));
      assert.equal(result.outcome,'C_ADOPTED');
      if(loseAck){loseAck=false;throw Error('synthetic Worker ACK lost');}
      return {ok:true,body:result};
    },
  };
  const posts=h.posts();
  await assert.rejects(runCAfterBAdoption({...ctx,phase:'C_PREPARE_ADOPTION',
    env:{...ctx.env,ROUND_C_INITIAL_PAUSE_SHA256:'9'.repeat(64)}},scope),/PAUSE|NOT_READY/);
  await assert.rejects(runCAfterBAdoption({...ctx,phase:'C_PREPARE_ADOPTION',
    env:{...ctx.env,ORIGIN_FENCE_SHA256:'8'.repeat(64)}},scope),/NOT_READY/);
  const rollover=32*24*60*60;
  queryDb=h.db;
  h.advanceTime(rollover);
  await assert.rejects(runCAfterBAdoption({...ctx,phase:'C_PREPARE_ADOPTION'},scope),/NOT_READY/);
  h.advanceTime(-rollover);
  queryDb=db;
  assert.deepEqual(writes,[]);
  const prepared=await runCAfterBAdoption({...ctx,phase:'C_PREPARE_ADOPTION'},scope);
  assert.equal(prepared.status,'C_ADOPTION_PREPARED');
  approved=prepared.approvalSha256;
  assert.deepEqual(writes,[]);
  const result=await runCAfterBAdoption({...ctx,phase:'C_ADOPT'},scope).catch(async error=>{
    const [grant,adopted]=await Promise.all(['grants','adoptions'].map(table=>
      db.prepare('SELECT count(*) AS n FROM serial_pilot_release_c_after_b_adoption'+(table==='grants'?'_grants':'s')).first()));
    t.diagnostic(`Grant rows ${grant.n}, adoption rows ${adopted.n}, Worker calls ${actions.length}`);
    throw error;
  });
  assert.equal(result.status,'C_ADOPTION_RECORDED');
  assert.match(result.cAdoptionSha256,/^[a-f0-9]{64}$/);
  assert.deepEqual(actions,['C_COMPLETED_B_ADOPT']);
  assert.deepEqual(writes,['GRANT']);
  const historical=await runCAfterBAdoption({...ctx,version:h.observer,phase:'C_ADOPTION_READ'},scope);
  assert.deepEqual(historical,result);
  assert.deepEqual(await runCAfterBAdoption({...ctx,phase:'C_ADOPT'},scope),result);
  assert.equal(h.posts(),posts);
  const row=await db.prepare('SELECT * FROM serial_pilot_release_c_after_b_adoptions').first();
  assert.equal(row.adoption_digest,result.cAdoptionSha256);
  assert.equal(row.pause_digest,pause.c_pause_digest);
  assert.ok(row.lease_token);
  assert.ok(!JSON.stringify(result).includes(row.lease_token));
  assert.equal((await db.prepare('SELECT count(*) AS n FROM serial_pilot_release_c_after_b_adoptions').first()).n,1);
  assert.equal((await db.prepare('SELECT attempt_count FROM sync_jobs WHERE job_id=?').bind(successorJobId).first()).attempt_count,1);
  assert.equal(h.queue.length,0);
});

function interceptCDailyAcknowledgement(db,kind,hook){
  return {
    prepare(sql){
      const statement=db.prepare(sql);
      if(!sql.startsWith(`INSERT INTO serial_pilot_release_c_daily_${kind}`))return statement;
      return {bind(...args){
        const target=statement.bind(...args);
        return {first:(...fields)=>hook(()=>target.first(...fields))};
      }};
    },
    batch:statements=>db.batch(statements),
  };
}

test('release C DAILY requires one immutable scoped preparation and spend',async t=>{
  const h=await setupCDaily(t),posts=h.posts();
  await assert.rejects(h.issue('ff'.repeat(32),h.observer),/DAILY grant unverified/);
  const reads=h.reads();
  assert.deepEqual(await h.run({leaseToken:h.observer}),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  const both=await Promise.all([h.metered(),h.metered()]);
  assert.deepEqual(both.map(entry=>entry.result),[{outcome:'RECONCILE'},{outcome:'RECONCILE'}]);
  t.diagnostic('C DAILY race D1 calls '+both.map(entry=>entry.budget.used.d1).join('/'));
  assert.equal(h.posts(),posts+1);
  const d=await assertCDailyRetained(h,true);
  const {decodeAtomicDailyPayload}=require('../dist/sheets/atomic-daily-template.js');
  assert.equal(h.daily.formula.filter(row=>decodeAtomicDailyPayload(row[24])?.expenseId==='exp_b').length,1);
  assert.equal(h.daily.formula.filter(row=>decodeAtomicDailyPayload(row[24])?.operationMarker===d.marker).length,1);
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  await h.revoke();
  await assertCDailyRetained(h,true);
  await assert.rejects(h.db.prepare("UPDATE stable_projection_writes SET state='VERIFIED' WHERE rowid=?").bind(d.journal_rowid).run(),/release C projection journal fenced/);
});

test('release C DAILY never sends after its exact prepare or spend acknowledgement is lost',async t=>{
  for(const kind of ['preparations','dispatches']) await t.test(kind,async sub=>{
    const h=await setupCDaily(sub),posts=h.posts();
    let ackLost=false;
    h.env.DB=interceptCDailyAcknowledgement(h.db,kind,async applied=>{
      assert.ok(await applied());
      ackLost=true;
      throw Error('synthetic D1 acknowledgement lost');
    });
    assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
    assert.equal(ackLost,true);
    await assertCDailyRetained(h,kind==='dispatches');
    assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
    assert.equal(h.posts(),posts);
  });
});

test('release C DAILY rechecks the current grant after a spend and retains the original hold',async t=>{
  const h=await setupCDaily(t),posts=h.posts();
  h.changeNoticeStamp(h.pause.recorded_ready_stamp);
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(await h.read('SELECT prepare_token FROM serial_pilot_release_c_daily_preparations'),null);
  h.changeNoticeStamp(h.pause.c_pause_stamp);
  let won=false;
  h.env.DB=interceptCDailyAcknowledgement(h.db,'dispatches',async apply=>{
    const row=await apply();
    await h.revoke();
    won=!!row;
    return row;
  });
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(won,true);
  await assertCDailyRetained(h,true);
  assert.equal(h.posts(),posts);
});

test('protected parked C DAILY recovers the exact spend and verifies once through the authenticated Worker after ACK loss',async t=>{
  fullDailyCarrierFixtures.add(t);
  const h=await setupCDaily(t,{workerd:true,parked:true,seedGrant:false});
  const {runCDailySend}=await import('../scripts/prod-issue348-c-daily-send.mjs');
  const {runCDailyProof}=await import('../scripts/prod-issue348-c-daily-proof.mjs');
  const {handleAdmin}=require('../dist/admin/handler.js');
  const auth='synthetic-private-token-'.repeat(3),hash=value=>createHash('sha256').update(value).digest('hex');
  const d1=async(sql,parameters=[])=>{
    const r=await h.db.prepare(sql).bind(...parameters.map(String)).all();
    assert.equal(r.success,true);
    return r.results;
  };
  const origin=await h.read('SELECT * FROM serial_pilot_release_c_after_b_adoption_lineage');
  const roundScope={round_id:round,spreadsheet_id:'book'};
  const environment={ORIGIN_FINGERPRINT:origin.incident_fingerprint,ORIGIN_FENCE_SHA256:origin.external_fence_digest,
    ORIGIN_WRITER_SHA256:hash(email),ROUND_C_ADOPTION_SHA256:origin.adoption_digest,ROUND_ID_SHA256:hash(round),
    PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'};
  Object.assign(h.env,{ADMIN_TOKEN:auth,APP_ENV:'production',RUNTIME_MODE:'production',
    ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true',ISSUE348_ROUND_ORIGIN_ENABLED:'true',
    STABLE_PHASE1_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',STABLE_SHEETS_PACING_ENABLED:'true',
    CONTINUOUS_DAILY_ENABLED:'true',STABLE_RECOVERY_GATE_ENABLED:'false',MONTHLY_REPORT_OPERATOR_ENABLED:'true'});
  let approval;
  const stages=[];
  const run=async(fn,phase)=>{
    const version=h.env.CF_VERSION_METADATA.id;
    const send=async body=>{
      const response=await handleAdmin(new Request('https://test.invalid/admin/stable-sync/serial-round-recovery',{
        method:'POST',headers:{authorization:'Bearer '+auth,'x-malipang-expected-worker-version':version},
        body:JSON.stringify(body),
      }),h.env,{});
      return {ok:response.ok,body:await response.json()};
    };
    return fn({phase,sha:'a'.repeat(40),version,databaseId:'synthetic-db',backupCreatedAt:Date.now(),
      env:{...environment,EXPECTED_WORKER_VERSION_SHA256:hash(version)},d1,
      getScope:async()=>{
        const answer=await send({action:'READ_SCOPED_ORIGIN_SCOPE'});
        assert.equal(answer.body.outcome,'SCOPE_VERIFIED');
        return answer.body;
      },
      verifyProfile:async()=>{},requireOwnerApproval:async value=>assert.equal(value,approval),preflightWrite:async()=>{},
      admin:async body=>{
        stages.push(body.stage);
        const response=await send(body);
        assert.equal(response.ok,true,JSON.stringify(response.body));
        if(body.stage==='C_DAILY_PROOF')throw Error('synthetic Worker reply lost');
        return response;
      },
    },roundScope);
  };
  const posts=h.posts();
  const prepared=await run(runCDailySend,'C_PREPARE_DAILY_SEND');
  assert.equal(prepared.status,'C_DAILY_SEND_PREPARED');
  approval='Approved #348 C DAILY send SHA-256: '+prepared.approvalSha256;
  const sent=await run(runCDailySend,'C_DAILY_SEND');
  assert.equal(sent.status,'C_DAILY_SEND_NEEDS_PROOF');
  assert.equal(sent.cDailyRequestSha256,(await h.read('SELECT request_digest FROM serial_pilot_release_c_daily_spent')).request_digest);
  assert.deepEqual(await run(runCDailySend,'C_DAILY_SEND'),sent);
  assert.equal(h.posts(),posts+1);
  await assertCDailyRetained(h,true);
  const proof=await setupCDailyProof(t,{workerd:true,dispatched:h});
  environment.ROUND_C_DAILY_REQUEST_SHA256=sent.cDailyRequestSha256;
  const preview=await run(runCDailyProof,'C_PREPARE_DAILY_PROOF');
  assert.equal(preview.status,'C_DAILY_PROOF_PREPARED');
  approval='Approved #348 C DAILY proof SHA-256: '+preview.approvalSha256;
  const receipt=await run(runCDailyProof,'C_OBSERVE_DAILY_PROOF');
  assert.equal(receipt.status,'C_DAILY_VERIFIED');
  await assertCDailyVerified(proof,{outcome:'C_DAILY_VERIFIED',proofDigest:receipt.cDailyProofSha256});
  h.env.CF_VERSION_METADATA={id:proof.replacement};
  const reads=h.reads();
  assert.deepEqual(await run(runCDailyProof,'C_DAILY_PROOF_READ'),receipt);
  assert.deepEqual(await run(runCDailySend,'C_DAILY_SEND_READ'),sent);
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts+1);
  assert.deepEqual(stages,['C_DAILY_SEND','C_DAILY_PROOF']);
});

test('release C DAILY proof seals only the original positive posting',async t=>{
  const h=await setupCDailyProof(t),posts=h.posts(),reads=h.reads();
  await assert.rejects(h.issue('dd'.repeat(32),h.replacement),/proof grant unverified/);
  assert.deepEqual(await h.run({requestDigest:'dd'.repeat(32)}),{outcome:'RECONCILE'});
  assert.deepEqual(await h.run({}, {...h.env,CF_VERSION_METADATA:{id:h.replacement}}),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  let lost=false;
  h.env.DB=interceptCDailyAcknowledgement(h.db,'proofs',async apply=>{
    assert.ok(await apply());
    lost=true;
    throw Error('synthetic committed C DAILY proof ACK lost');
  });
  const {result,budget}=await h.metered();
  await assertCDailyVerified(h,result);
  assert.equal(lost,true);
  t.diagnostic('C DAILY proof D1 calls '+budget.used.d1);
  await h.revokeProof();
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const beforeRead=h.reads();
  assert.deepEqual(await h.history(),result);
  assert.equal(h.reads(),beforeRead);
  assert.equal(h.posts(),posts);
});

test('release C DAILY proof holds the journal when display or the final paired PAUSE drifts',async t=>{
  const h=await setupCDailyProof(t),posts=h.posts();
  const cells=h.daily.effective[h.spent.target_row-1],payload=cells[24];
  cells[24]=null;
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  cells[24]=payload;
  h.driftGroupedCPause();
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(h.groupedCPauseDrifted(),true);
  assert.equal(await h.read('SELECT proof_digest FROM serial_pilot_release_c_daily_proofs'),null);
  await assertCDailyRetained(h,true);
  assert.equal(h.posts(),posts);
});

test('release C DAILY proof remains read-only with the original expired lease and denies a revoked settlement',async t=>{
  const h=await setupCDailyProof(t,{age:true}),posts=h.posts();
  const current=await h.read("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now') AS clock");
  assert.ok(current.clock>h.spent.lease_until);
  let reached=false;
  h.env.DB=interceptCDailyAcknowledgement(h.db,'proofs',async apply=>{
    reached=true;
    await h.revokeProof();
    return apply();
  });
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(reached,true);
  assert.equal(await h.read('SELECT proof_digest FROM serial_pilot_release_c_daily_proofs'),null);
  await assertCDailyRetained(h,true);
  assert.equal(h.posts(),posts);
});

test('protected C DAILY READY refuses a completed-B chain without its approved 0129 DAILY spend',async t=>{
  protectedCDailyFences.set(t,'9d'.repeat(32));
  const h=await setupCDailyReady(t),posts=h.posts(),reads=h.reads();
  assert.equal(h.proof.proof_fence,h.proof.daily_fence);
  assert.equal(h.proof.proof_fence,h.proof.external_fence_digest);
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production'});
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts);
  assert.equal(await h.read('SELECT attempt_token FROM serial_pilot_release_c_daily_ready_attempts'),null);
});

for(const [parked,workerd,label] of [[true,true,'Workerd parked'],[false,false,'SQLite completed B']])
test('protected C DAILY READY '+label+' pins proof and reconciles one dispatch after lost ACKs',async t=>{
  const {runCDailyReady}=await import('../scripts/prod-issue348-c-daily-ready.mjs');
  const {transitionReleaseCDailyReady,releaseCDailyReadyReaderDigest}=require('../dist/sheets/release-c-daily-ready.js');
  if(!parked)protectedCAdoptionFixtures.add(t);
  protectedCDailyFences.set(t,parked?'af'.repeat(32):'e'.repeat(64));
  const h=await setupCDailyReady(t,{parked,workerd,seedReadyGrant:false});
  const {proof}=h;
  assert.equal(proof.close_token===null,parked);
  assert.equal((await h.read('SELECT count(*) AS n FROM issue348_b_daily_dispatch_approval_uses')).n,parked?0:1);
  const reader=await releaseCDailyReadyReaderDigest(email,'OBSERVE');
  const writer=await releaseCDailyReadyReaderDigest(email,'DISPATCH');
  assert.notEqual(writer,reader);
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const scope={round_id:round,spreadsheet_id:'book'};
  const fence=proof.proof_fence,actions=[],approvals=[];
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const version='74442222-2222-4222-8222-222222222222';
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',ISSUE348_ROUND_C_DAILY_READY_ENABLED:'true',
    CF_VERSION_METADATA:{id:version},ISSUE348_ROUND_READ_ENABLED:'true'});
  let approved,historical=false;
  const ctx={sha:'a'.repeat(40),version,databaseId:'mock-d1',backupCreatedAt:Date.now(),DB:h.db,
    env:{ORIGIN_FINGERPRINT:proof.incident_fingerprint,ROUND_ID_SHA256:hash(round),ROUND_C_DAILY_PROOF_SHA256:proof.proof_digest,
      ORIGIN_WRITER_SHA256:hash(email),ORIGIN_FENCE_SHA256:fence,EXPECTED_WORKER_VERSION_SHA256:hash(version),
      PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
    d1:async(sql,params=[])=>{
      const query=historical?sql.replaceAll("strftime('%Y-%m','now','+7 hours')","strftime('%Y-%m','now','+7 hours','+1 month')"):sql;
      const result=await h.db.prepare(query).bind(...params.map(String)).all();
      assert.equal(result.success,true);
      return result.results;
    },
    verifyProfile:async(id,flags)=>{
      assert.equal(id,version);
      assert.equal(flags.ISSUE348_ROUND_C_DAILY_READY_ENABLED,'true');
    },
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),
      cDailyReadyDispatchReaderSha256:writer,cDailyReadyObserveReaderSha256:reader}),
    requireOwnerApproval:async value=>assert.equal(value,'Approved #348 C DAILY READY '+approvals.at(-1)+' SHA-256: '+approved),
    preflightWrite:async()=>{},
    admin:async request=>{
      assert.equal(request.stage,'C_DAILY_READY');
      assert.equal(request.jobId,successorJobId);
      assert.equal(request.selection.proofDigest,proof.proof_digest);
      actions.push(request.mode);
      const body=await transitionReleaseCDailyReady(h.env,cJob,request.selection,request.mode);
      assert.equal(body.outcome,request.mode==='DISPATCH'?'RECONCILE':'C_DAILY_READY_RECORDED');
      if(request.mode==='OBSERVE'||parked)throw Error('synthetic admin ACK lost');
      return {ok:true,body:{...body,servedVersion:version}};
    },
  };
  const run=(phase,extra={})=>runCDailyReady({...ctx,phase,...extra},scope);
  const posts=h.posts();
  for(const [name,value] of [['ROUND_C_DAILY_PROOF_SHA256','1'.repeat(64)],['ORIGIN_FENCE_SHA256','2'.repeat(64)]])
    await assert.rejects(run('C_PREPARE_DAILY_READY_DISPATCH',{env:{...ctx.env,[name]:value}}),/PROOF|FENCE|SCOPE|LINEAGE/);
  await assert.rejects(run('C_PREPARE_DAILY_READY_DISPATCH',{getScope:async()=>({
    ...await ctx.getScope(),cDailyReadyObserveReaderSha256:writer})}),/SCOPE_DRIFT/);
  historical=true;
  assert.equal((await run('C_PREPARE_DAILY_READY_DISPATCH')).status,'C_DAILY_READY_HISTORICAL_RECONCILE');
  historical=false;
  assert.equal((await run('C_DAILY_READY_OBSERVE')).status,'C_DAILY_READY_NOT_OBSERVED');
  const first=await run('C_PREPARE_DAILY_READY_DISPATCH');
  assert.equal(first.status,'C_DAILY_READY_PREPARED');
  approved=first.approvalSha256;
  approvals.push('DISPATCH');
  assert.deepEqual(actions,[]);
  await assert.rejects(run('C_DAILY_READY_DISPATCH',{backupCreatedAt:Date.now()-3600001}),/BACKUP_EXPIRED/);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_daily_ready_grants')).n,0);
  const spent=await run('C_DAILY_READY_DISPATCH');
  assert.equal(spent.status,'C_DAILY_READY_NEEDS_OBSERVATION');
  assert.deepEqual(await run('C_DAILY_READY_DISPATCH'),spent);
  assert.equal(h.posts(),posts+1);
  assert.deepEqual(actions,['DISPATCH']);
  if(parked){
    // A lost dispatch ACK leaves the writer approved until separately retired.
    assert.equal((await run('C_PREPARE_DAILY_READY_OBSERVE')).status,'C_DAILY_READY_APPROVAL_PENDING');
    await h.revoke(approved);
  }
  const second=await run('C_PREPARE_DAILY_READY_OBSERVE');
  assert.equal(second.status,'C_DAILY_READY_PREPARED');
  assert.notEqual(second.approvalSha256,approved);
  approvals.push('OBSERVE');
  approved=second.approvalSha256;
  const result=await run('C_DAILY_READY_OBSERVE');
  assert.equal(result.status,'C_DAILY_READY_RECORDED');
  assert.match(result.cDailyReadySha256,/^[a-f0-9]{64}$/);
  const retained=await h.read('SELECT * FROM serial_pilot_release_c_daily_ready_cursor');
  assert.equal(result.cDailyReadySha256,retained.c_ready_digest);
  assert.equal(retained.c_ready_next_stage,'EXPENSE_RAW');
  assert.equal(retained.c_ready_dispatch_fence,fence);
  assert.equal(retained.c_ready_observer_fence,fence);
  assert.notEqual(retained.c_ready_dispatch_grant_digest,retained.c_ready_observer_grant_digest);
  const current=await h.read('SELECT status,lease_token,last_error FROM sync_jobs WHERE job_id=?',successorJobId);
  assert.deepEqual({...current},{status:'PENDING',lease_token:null,last_error:'ISSUE348_RELEASE_C_RAW_READY'});
  historical=true;
  const reads=h.reads();
  assert.deepEqual(await run('C_DAILY_READY_READ',{version:h.replacement}),result);
  assert.deepEqual(await run('C_DAILY_READY_DISPATCH'),result);
  assert.deepEqual(actions,['DISPATCH','OBSERVE']);
  assert.equal(h.posts(),posts+1);
  assert.equal(h.reads(),reads);
  assert.equal(h.queue.length,0);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_daily_ready_spends')).n,1);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_daily_ready_grants')).n,2);
  assert.ok(!JSON.stringify(result).includes(proof.lease_token));
});

test('release C DAILY READY settles only its original verified DAILY and exact paired notice',async t=>{
  const h=await setupCDailyReady(t),posts=h.posts(),reads=h.reads();
  await assert.rejects(h.issue('DISPATCH','ad'.repeat(32),h.observer),/READY grant unverified/);
  assert.deepEqual(await h.run('DISPATCH',{proofDigest:'ad'.repeat(32)}),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  const race=await Promise.all([h.metered('DISPATCH'),h.metered('DISPATCH')]);
  assert.ok(race.every(entry=>entry.result.outcome==='RECONCILE'));
  assert.equal(h.posts(),posts+1);
  assert.deepEqual(await h.state(),h.before);
  await h.chooseObserver();
  assert.deepEqual(await h.run('OBSERVE',{}, {...h.env,CF_VERSION_METADATA:{id:h.writer}}),{outcome:'RECONCILE'});
  let lost=false;
  h.env.DB=interceptCDailyAcknowledgement(h.db,'ready_results',async apply=>{
    assert.ok(await apply());
    lost=true;
    throw Error('synthetic committed C DAILY READY receipt ACK lost');
  });
  const {result,budget}=await h.metered('OBSERVE');
  await assertCDailyReady(h,result);
  assert.equal(lost,true);
  t.diagnostic('C DAILY READY race/observe D1 '+race.map(entry=>entry.budget.used.d1).join('/')+'/'+budget.used.d1);
  await h.revoke(h.readerGrant);
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const readBeforeHistory=h.reads();
  const expected={outcome:'C_DAILY_READY_HISTORY',successorJobId:result.successorJobId,readyDigest:result.readyDigest,verifiedAt:result.verifiedAt};
  assert.deepEqual(await h.history(),expected);
  assert.deepEqual(await h.history(h.readerGrant),expected);
  assert.equal((await h.readDailyProof()).outcome,'C_DAILY_VERIFIED');
  assert.equal(h.reads(),readBeforeHistory);
  assert.equal(h.posts(),posts+1);
  await assert.rejects(h.db.prepare("UPDATE sync_jobs SET status='PROCESSING',lease_token='stale' WHERE job_id=?").bind(successorJobId).run(),
    /RELEASE_B_QUEUE_FENCED/);
});

test('release C DAILY READY retains the C hold for partial READY or late paired notice drift',async t=>{
  for(const partial of [true,false])await t.test(partial?'partial':'late snapshot',async sub=>{
    const h=await setupCDailyReady(sub,{partial}),posts=h.posts();
    assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
    assert.equal(h.posts(),posts+1);
    await h.chooseObserver();
    if(!partial){
      const cells=h.daily.formula[h.proof.target_row-1],original=cells[24];
      h.driftCarrierOnFinalCNotice();
      assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
      assert.equal(cells[24],null);
      assert.equal(await h.read('SELECT ready_digest FROM serial_pilot_release_c_daily_ready_results'),null);
      cells[24]=original;
      h.driftGroupedCPause();
    }
    assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
    if(!partial)assert.equal(h.groupedCPauseDrifted(),true);
    assert.equal(await h.read('SELECT ready_digest FROM serial_pilot_release_c_daily_ready_results'),null);
    assert.deepEqual(await h.state(),h.before);
    assert.equal(h.posts(),posts+1);
  });
});

test('release C DAILY READY retains the original spend when late authorization is lost',async t=>{
  const h=await setupCDailyReady(t),posts=h.posts();
  let committed=false;
  h.env.DB=interceptCDailyAcknowledgement(h.db,'ready_spends',async apply=>{
    const result=await apply();
    committed=!!result;
    await h.revoke(h.writerGrant);
    return result;
  });
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(committed,true);
  assert.ok(await h.read('SELECT dispatch_token FROM serial_pilot_release_c_daily_ready_spent'));
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts);
  assert.deepEqual(await h.state(),h.before);
});

test('release C RAW admission installs an independently checked release schema',t=>{
  const h=releaseBFixture(t);
  assert.equal(h.sqlite.prepare('SELECT verified FROM serial_pilot_release_c_raw_integrity').get()?.verified,1);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS count FROM serial_pilot_release_c_raw_admissions').get().count,0);
});

function interceptCRawAdmission(db,hook){
  return {
    prepare(sql){
      const statement=db.prepare(sql);
      if(!sql.startsWith('INSERT INTO serial_pilot_release_c_raw_admissions'))return statement;
      return {bind(...args){
        const target=statement.bind(...args);
        return {first:(...fields)=>hook(()=>target.first(...fields))};
      }};
    },
    batch:statements=>db.batch(statements),
  };
}

test('release C RAW admission atomically wins one claim and recovers its lost exact ACK',async t=>{
  const h=await setupCRawAdmission(t),posts=h.posts();
  const beforeRead=h.reads();
  await assert.rejects(h.issue('23'.repeat(32),h.writer),/RAW grant unverified/);
  assert.deepEqual(await h.run({readyDigest:'24'.repeat(32)}),{outcome:'RECONCILE'});
  assert.equal(h.reads(),beforeRead);
  let lost=0;
  h.env.DB=interceptCRawAdmission(h.db,async apply=>{
    const row=await apply();
    if(row){lost++;throw Error('synthetic RAW admission committed and its reply was lost');}
    return row;
  });
  const runs=await Promise.all([h.metered(),h.metered()]);
  const [winner]=runs.filter(({result})=>result.outcome==='C_RAW_ADMITTED');
  assert.equal(runs.filter(({result})=>result.outcome==='C_RAW_ADMITTED').length,1);
  assert.equal(lost,1);
  await assertCRawAdmitted(h,winner.result);
  t.diagnostic('release C RAW admission race D1 '+runs.map(entry=>entry.budget.used.d1).join('/'));
  assert.equal(h.posts(),posts);
  await h.revoke();
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const reads=h.reads();
  assert.deepEqual(await h.history(),{outcome:'C_RAW_ADMISSION_RECORDED',successorJobId,
    receiptDigest:winner.result.receiptDigest,admittedAt:winner.result.admittedAt});
  assert.equal((await h.readDailyProof()).outcome,'C_DAILY_VERIFIED');
  assert.equal((await h.readDailyReady()).outcome,'C_DAILY_READY_HISTORY');
  assert.equal(h.reads(),reads);
  await assert.rejects(h.db.prepare("UPDATE stable_workbook_claims SET notice_stamp='stale' WHERE spreadsheet_id='book'").run(),/RAW claim fenced/);
  await assert.rejects(h.db.prepare("UPDATE sync_jobs SET lease_token='stale' WHERE job_id=?").bind(successorJobId).run(),/RELEASE_B_QUEUE_FENCED/);
});

test('release C RAW admission keeps the old sentinel on wrong READY, invalid pacing, concurrent drift or failed apply',async t=>{
  const h=await setupCRawAdmission(t,{pace:false}),posts=h.posts();
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.deepEqual(await h.state(),h.original);
  await h.age();
  h.changeNoticeStamp(h.ready.c_pause_stamp);
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  h.changeNoticeStamp(h.ready.c_ready_stamp);
  const carrier=h.daily.formula[h.ready.target_row-1],value=carrier[24];
  carrier[24]=null;
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  carrier[24]=value;
  h.sql.exec(`CREATE TRIGGER synthetic_c_raw_operation_failure BEFORE INSERT ON stable_recovery_operations
    WHEN NEW.epoch_id='${h.ready.c_epoch_id}'
    BEGIN SELECT RAISE(ABORT,'synthetic RAW operation refused'); END;`);
  let reached=false;
  h.env.DB=interceptCRawAdmission(h.db,async apply=>{reached=true;return apply();});
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(reached,true);
  assert.deepEqual(await h.state(),h.original);
  assert.deepEqual(await h.pacing(),h.pacingWitness);
  h.sql.exec('DROP TRIGGER synthetic_c_raw_operation_failure');
  h.env.DB=interceptCRawAdmission(h.db,async apply=>{
    await h.revoke();
    return apply();
  });
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.deepEqual(await h.state(),h.original);
  assert.deepEqual(await h.pacing(),h.pacingWitness);
  const replacement='89'.repeat(32);
  await h.issue(replacement);
  h.env.DB=interceptCRawAdmission(h.db,async apply=>{
    await h.db.prepare("UPDATE stable_source_revision SET revision=revision+1 WHERE singleton=1").run();
    return apply();
  });
  assert.deepEqual(await h.run({grantDigest:replacement}),{outcome:'RECONCILE'});
  assert.deepEqual(await h.state(),h.original);
  assert.deepEqual(await h.pacing(),h.pacingWitness);
  assert.equal(await h.read('SELECT receipt_digest FROM serial_pilot_release_c_raw_admissions'),null);
  assert.equal(h.posts(),posts);
});

test('release C RAW PAUSE installs an independently checked release schema',t=>{
  const h=releaseBFixture(t);
  assert.equal(h.sqlite.prepare('SELECT verified FROM serial_pilot_release_c_raw_pause_integrity').get()?.verified,1);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS count FROM serial_pilot_release_c_raw_pause_results').get().count,0);
});

function interceptCRawPause(db,suffix,hook){
  return {
    prepare(sql){
      const statement=db.prepare(sql);
      if(!sql.startsWith(`INSERT INTO serial_pilot_release_c_raw_pause_${suffix}`))return statement;
      return {bind(...args){
        const target=statement.bind(...args);
        return {first:(...fields)=>hook(()=>target.first(...fields))};
      }};
    },
    batch:statements=>db.batch(statements),
  };
}

test('release C RAW PAUSE attaches once after exact late proof and a replacement observer',async t=>{
  const h=await setupCRawPause(t),posts=h.posts();
  await assert.rejects(h.issue('DISPATCH','44'.repeat(32),h.observer),/RAW PAUSE grant unverified/);
  h.changeNoticeStamp(h.p.c_pause_stamp);
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(await h.read('SELECT attempt_token FROM serial_pilot_release_c_raw_pause_attempts'),null);
  h.changeNoticeStamp(h.p.c_ready_stamp);
  const sends=await Promise.all([h.metered('DISPATCH'),h.metered('DISPATCH')]);
  assert.ok(sends.every(({result})=>result.outcome==='RECONCILE'));
  assert.equal(h.posts(),posts+1);
  assert.deepEqual(await h.state(),h.beforePause);
  await h.chooseObserver();
  const undo=h.addUnexpectedCRaw();
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
  undo();
  const undoReport=h.addReportedCRaw();
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
  undoReport();
  let undoLateRaw;
  h.atFinalCNotice(()=>{undoLateRaw=h.addUnexpectedCRaw();});
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
  assert.equal(typeof undoLateRaw,'function');
  undoLateRaw();
  const cells=h.daily.formula[h.p.target_row-1],original=cells[24];
  h.driftCarrierOnFinalCNotice();
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
  assert.equal(cells[24],null);
  cells[24]=original;
  assert.equal(await h.read('SELECT pause_digest FROM serial_pilot_release_c_raw_pause_results'),null);
  assert.deepEqual(await h.state(),h.beforePause);
  let lost=false;
  h.env.DB=interceptCRawPause(h.db,'results',async apply=>{
    assert.ok(await apply());
    lost=true;
    throw Error('synthetic RAW PAUSE attach committed but reply lost');
  });
  const {result,budget}=await h.metered('OBSERVE');
  await assertCRawPauseAttached(h,result);
  assert.equal(lost,true);
  t.diagnostic('release C RAW PAUSE D1 '+sends.map(entry=>entry.budget.used.d1).join('/')+'/'+budget.used.d1);
  await h.revoke(h.readerGrant);
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const reads=h.reads();
  assert.equal((await h.history()).pauseDigest,result.pauseDigest);
  assert.equal((await h.history(h.readerGrant)).pauseDigest,result.pauseDigest);
  assert.equal((await h.readRawAdmission()).outcome,'C_RAW_ADMISSION_RECORDED');
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts+1);
  await assert.rejects(h.db.prepare("UPDATE stable_workbook_claims SET notice_stamp='stale' WHERE spreadsheet_id='book'").run(),/RAW claim fenced/);
});

test('release C RAW PAUSE cannot attach a partial pair',async t=>{
  const h=await setupCRawPause(t,{partial:true}),posts=h.posts();
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  await h.chooseObserver();
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
  assert.equal(await h.read('SELECT pause_digest FROM serial_pilot_release_c_raw_pause_results'),null);
  assert.deepEqual(await h.state(),h.beforePause);
  assert.deepEqual(await h.pacing(),h.paceBeforePause);
});

test('release C RAW PAUSE retains the original spend on late withdrawal without sending',async t=>{
  const h=await setupCRawPause(t),posts=h.posts();
  let reached=false;
  h.env.DB=interceptCRawPause(h.db,'spends',async apply=>{
    const spent=await apply();
    assert.ok(spent);
    reached=true;
    await h.revoke();
    return spent;
  });
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(reached,true);
  assert.ok(await h.read('SELECT dispatch_token FROM serial_pilot_release_c_raw_pause_spent'));
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts);
  assert.deepEqual(await h.state(),h.beforePause);
});

test('release C RAW ledger installs an independently checked release schema',t=>{
  const h=releaseBFixture(t);
  assert.equal(h.sqlite.prepare('SELECT verified FROM serial_pilot_release_c_raw_ledger_integrity').get()?.verified,1);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS count FROM serial_pilot_release_c_raw_ledger_preparations').get().count,0);
});

function interceptCRawLedger(db,suffix,hook){
  return {
    prepare(sql){
      const statement=db.prepare(sql);
      if(!sql.startsWith(`INSERT INTO serial_pilot_release_c_raw_ledger_${suffix}`))return statement;
      return {bind(...args){
        const target=statement.bind(...args);
        return {first:(...fields)=>hook(()=>target.first(...fields))};
      }};
    },
    batch:statements=>db.batch(statements),
  };
}

test('release C RAW ledger persists one exact business send across a lost provider reply',async t=>{
  const h=await setupCRawLedger(t),posts=h.posts(),reads=h.reads();
  await assert.rejects(h.issue('a7'.repeat(32),h.observer),/RAW ledger grant unverified/);
  assert.deepEqual(await h.run({pauseDigest:'22'.repeat(32)}),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  const pair=await Promise.all([h.metered(),h.metered()]);
  assert.ok(pair.every(({result})=>result.outcome==='RECONCILE'));
  assert.equal(h.posts(),posts+1);
  const d=await assertCRawLedgerRetained(h,true);
  const {decodeLedgerCarrier}=require('../dist/sheets/atomic-expense-ledger-template.js');
  assert.equal(h.raw.formula.filter(row=>decodeLedgerCarrier(row[25])?.expenseId==='exp_b').length,1);
  assert.equal(h.raw.formula.filter(row=>decodeLedgerCarrier(row[25])?.writeMarker===d.ledger_marker).length,1);
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  await h.revoke();
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  assert.deepEqual(await h.history(),{outcome:'C_RAW_LEDGER_HISTORY',requestDigest:d.ledger_request_digest,evidence:'DISPATCH_RECORDED'});
  assert.equal((await h.readRawPause()).outcome,'C_RAW_PAUSE_HISTORY');
  assert.equal(h.posts(),posts+1);
  // Independent guards can reject the same unauthorized transition in either order.
  await assert.rejects(h.db.prepare("UPDATE stable_projection_writes SET state='VERIFIED' WHERE rowid=?")
    .bind(d.ledger_journal_rowid).run(),/release C (RAW journal retained|projection journal fenced)/);
  const retained=await h.db.prepare('SELECT state FROM stable_projection_writes WHERE rowid=?')
    .bind(d.ledger_journal_rowid).first();
  assert.equal(retained?.state,'IN_FLIGHT');
  t.diagnostic('release C RAW ledger race D1 '+pair.map(entry=>entry.budget.used.d1).join('/'));
});

test('release C RAW ledger preserves preparation and sends nothing after a lost D1 reply',async t=>{
  for(const suffix of ['preparations','spends'])await t.test(suffix,async sub=>{
    const h=await setupCRawLedger(sub),posts=h.posts();
    let lost=false;
    h.env.DB=interceptCRawLedger(h.db,suffix,async apply=>{
      assert.ok(await apply());
      lost=true;
      throw Error('synthetic C RAW D1 reply lost');
    });
    assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
    assert.equal(lost,true);
    await assertCRawLedgerRetained(h,suffix==='spends');
    assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
    assert.equal(h.posts(),posts);
  });
});

test('release C RAW ledger refuses drift before preparation and after the final spend',async t=>{
  const h=await setupCRawLedger(t),posts=h.posts();
  const undo=h.addReportedCRaw();
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(await h.read('SELECT prepare_token FROM serial_pilot_release_c_raw_ledger_preparations'),null);
  undo();
  let spent=false;
  h.env.DB=interceptCRawLedger(h.db,'spends',async apply=>{
    const row=await apply();
    spent=!!row;
    await h.revoke();
    return row;
  });
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(spent,true);
  await assertCRawLedgerRetained(h,true);
  assert.equal(h.posts(),posts);
});

test('release C RAW ledger rejects an expired grant and detects a final DAILY preimage change',async t=>{
  const h=await setupCRawLedger(t),posts=h.posts(),reads=h.reads();
  const {expires_at:expiry}=await h.read('SELECT expires_at FROM serial_pilot_release_c_raw_ledger_grants');
  const db=new DatabaseSync(':memory:'),at=new Date(Date.parse(expiry)+1000).toISOString();
  t.after(()=>db.close());
  h.sql.function('strftime',{varargs:true},(...args)=>db.prepare(
    `SELECT strftime(${args.map(()=>'?').join(',')}) AS value`).get(...args.map(value=>value==='now'?at:value)).value);
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  assert.equal(await h.read('SELECT prepare_token FROM serial_pilot_release_c_raw_ledger_preparations'),null);
  const replacement='a8'.repeat(32);
  await h.issue(replacement,h.writer);
  let prepared=false;
  h.env.DB=interceptCRawLedger(h.db,'preparations',async apply=>{
    const row=await apply();
    assert.ok(row);
    prepared=true;
    h.daily.formula[h.p.target_row-1][24]=null;
    return row;
  });
  assert.deepEqual(await h.run({grantDigest:replacement}),{outcome:'RECONCILE'});
  assert.equal(prepared,true);
  await assertCRawLedgerRetained(h,false);
  assert.equal(h.posts(),posts);
});

test('release C RAW proof installs an independently checked release schema',t=>{
  const h=releaseBFixture(t);
  assert.equal(h.sqlite.prepare('SELECT verified FROM serial_pilot_release_c_raw_proof_integrity').get()?.verified,1);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS count FROM serial_pilot_release_c_raw_proofs').get().count,0);
});

function interceptCRawProof(db,hook){
  return {
    prepare(sql){
      const statement=db.prepare(sql);
      if(!sql.startsWith('INSERT INTO serial_pilot_release_c_raw_proofs'))return statement;
      return {bind(...args){
        const target=statement.bind(...args);
        return {first:(...fields)=>hook(()=>target.first(...fields))};
      }};
    },
    batch:statements=>db.batch(statements),
  };
}

test('release C RAW proof reads the same spent row once and recovers a lost D1 receipt',async t=>{
  const h=await setupCRawProof(t,{ageHeldLease:true}),posts=h.posts(),reads=h.reads();
  await assert.rejects(h.issue('a1'.repeat(32),h.replacement),/RAW proof grant unverified/);
  assert.deepEqual(await h.run({dispatchToken:h.replacement}),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  assert.ok((await h.read("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now') AS now")).now>h.d.raw_lease_until);
  let lost=false;
  h.env.DB=interceptCRawProof(h.db,async apply=>{
    assert.ok(await apply());
    lost=true;
    throw Error('synthetic committed C RAW proof reply lost');
  });
  const {result,budget}=await h.metered();
  await assertCRawVerified(h,result);
  assert.equal(lost,true);
  assert.equal(h.posts(),posts);
  await h.revokeProof();
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const after=h.reads();
  assert.deepEqual(await h.history(),{outcome:'C_RAW_PROOF_HISTORY',successorJobId,
    proofDigest:result.proofDigest,verifiedAt:result.verifiedAt});
  assert.equal((await h.readLedger()).evidence,'DISPATCH_RECORDED');
  assert.equal(h.reads(),after);
  assert.equal(h.posts(),posts);
  t.diagnostic('release C RAW proof D1 '+budget.used.d1);
});

test('release C RAW proof holds on late carrier or DAILY drift and a revoked settlement',async t=>{
  const h=await setupCRawProof(t),posts=h.posts();
  const raw=h.raw.formula[h.d.ledger_target_row-1],rawBefore=raw[25];
  const adjacent=h.raw.effective[h.d.ledger_target_row-2],adjacentBefore=adjacent[17];
  adjacent[17]='synthetic adjacent row changed';
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  adjacent[17]=adjacentBefore;
  h.atFinalCNotice(()=>{raw[25]=null;});
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(raw[25],null);
  raw[25]=rawBefore;
  const report=h.expenseClean.find(row=>row[1]==='exp_c'),amount=report[3];
  h.atFinalCNotice(()=>{report[3]=0;});
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(report[3],0);
  report[3]=amount;
  const day=h.daily.formula[h.p.target_row-1],dayBefore=day[24];
  h.driftCarrierOnFinalCNotice();
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(day[24],null);
  day[24]=dayBefore;
  let reached=false;
  h.env.DB=interceptCRawProof(h.db,async apply=>{reached=true;await h.revokeProof();return apply();});
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(reached,true);
  assert.equal(await h.read('SELECT proof_digest FROM serial_pilot_release_c_raw_proofs'),null);
  await assertCRawLedgerRetained(h,true);
  assert.equal(h.posts(),posts);
});

test('release C RAW READY installs an independently checked release schema',t=>{
  const h=releaseBFixture(t);
  assert.equal(h.sqlite.prepare('SELECT verified FROM serial_pilot_release_c_raw_ready_integrity').get()?.verified,1);
  assert.equal(h.sqlite.prepare('SELECT count(*) AS count FROM serial_pilot_release_c_raw_ready_cursor').get().count,0);
  h.sqlite.exec(`DROP TRIGGER serial_pilot_release_c_raw_ready_result_guard;
    CREATE TRIGGER serial_pilot_release_c_raw_ready_result_guard BEFORE INSERT ON serial_pilot_release_c_raw_ready_results
    BEGIN SELECT 1; END;`);
  assert.equal(h.sqlite.prepare('SELECT verified FROM serial_pilot_release_c_raw_ready_integrity').get(),undefined);
});

function interceptCRawReady(db,suffix,hook){
  return {
    prepare(sql){
      const statement=db.prepare(sql);
      if(!sql.startsWith(`INSERT INTO serial_pilot_release_c_raw_ready_${suffix}`))return statement;
      return {bind(...args){
        const target=statement.bind(...args);
        return {first:(...fields)=>hook(()=>target.first(...fields))};
      }};
    },
    batch:statements=>db.batch(statements),
  };
}

test('protected C RAW READY rejects an unfenced chain before Google access or a notice attempt',async t=>{
  const h=await setupCRawReady(t),posts=h.posts(),reads=h.reads();
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production'});
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts);
  assert.equal(h.reads(),reads);
  assert.equal(await h.read('SELECT attempt_token FROM serial_pilot_release_c_raw_ready_attempts'),null);
});

test('release C RAW READY sends once and records only its exact DETAIL planning cursor',async t=>{
  const h=await setupCRawReady(t),posts=h.posts();
  await assert.rejects(h.issue('DISPATCH','c1'.repeat(32),h.replacement),/RAW READY grant unverified/);
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  await h.chooseObserver();
  const carrier=h.raw.formula[h.positiveRaw.ledger_target_row-1],marker=carrier[25];
  h.atFinalCNotice(()=>{carrier[25]=null;});
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
  carrier[25]=marker;
  assert.equal(await h.read('SELECT round_id FROM serial_pilot_release_c_raw_ready_results'),null);
  let lost=false;
  h.env.DB=interceptCRawReady(h.db,'results',async apply=>{
    assert.ok(await apply());
    lost=true;
    throw Error('synthetic committed RAW READY receipt lost');
  });
  const {result,budget}=await h.metered('OBSERVE');
  await assertCRawReady(h,result);
  assert.equal(lost,true);
  await h.revokeReady(h.readerGrant);
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_READ_ENABLED='true';
  const reads=h.reads();
  assert.deepEqual(await h.history(),{outcome:'C_RAW_READY_HISTORY',successorJobId,readyDigest:result.readyDigest,verifiedAt:result.verifiedAt});
  assert.deepEqual(await h.history(h.readerGrant),await h.history());
  assert.equal((await h.readRawProof()).proofDigest,h.positiveRaw.raw_proof_digest);
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts+1);
  t.diagnostic('C RAW READY OBSERVE D1='+budget.used.d1);
});

test('release C RAW READY holds on a partially applied physical pair',async t=>{
  const h=await setupCRawReady(t,{partial:true}),posts=h.posts();
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  await h.chooseObserver();
  assert.deepEqual(await h.run('OBSERVE'),{outcome:'RECONCILE'});
  assert.equal(await h.read('SELECT round_id FROM serial_pilot_release_c_raw_ready_cursor'),null);
  assert.deepEqual(await h.state(),h.beforeReady);
  assert.equal(h.posts(),posts+1);
});

test('release C RAW READY consumes the original spend without posting after late withdrawal',async t=>{
  const h=await setupCRawReady(t),posts=h.posts();
  let spent=false;
  h.env.DB=interceptCRawReady(h.db,'spends',async apply=>{
    const original=await apply();
    spent=!!original;
    await h.revokeReady();
    return original;
  });
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(spent,true);
  assert.equal(h.posts(),posts);
  assert.ok(await h.read('SELECT round_id FROM serial_pilot_release_c_raw_ready_spends'));
  assert.equal(await h.read('SELECT round_id FROM serial_pilot_release_c_raw_ready_results'),null);
  assert.deepEqual(await h.state(),h.beforeReady);
  assert.deepEqual(await h.run('DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts);
});
