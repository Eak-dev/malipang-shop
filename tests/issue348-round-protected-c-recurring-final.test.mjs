import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {email,successorJobId,round} from './helpers/issue348-release-b-fixture.mjs';
import {
  assertCDetailContinued,
  assertCRecurringDetailHandoff,
  assertCRecurringDetailPaused,
  fullDailyCarrierFixtures,
  noticeClock,
  orderedSuccessorDetailIds,
  protectedCAdoptionFixtures,
  protectedCDailyFences,
  require,
  setupCDetailContinuation,
  setupCFinalAdmission,
  setupCRecurringDetailHandoff,
  setupCRecurringDetailLedger,
  setupCRecurringDetailPause,
  successorDetailItems,
  verifyMixedRoundReplay
} from './issue348-round-fixtures.mjs';

test('protected 0113 refuses a valid local READY chain before provider access',async t=>{
  const h=await setupCDetailContinuation(t,{single:true,prodProfile:true});
  const posts=h.posts(),reads=h.reads();
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production'});
  assert.deepEqual(await h.runContinuation(),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts);
  assert.equal(h.reads(),reads);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_detail_continuations')).n,0);
});

for(const single of [true,false])test('protected 0113 hands off exactly once despite lost replies '+(single?'FINAL':'DETAIL'),async t=>{
  const {releaseCDetailContinuationReaderDigest,continueReleaseCDetail}=require('../dist/sheets/release-c-detail-continuation.js');
  const fence=single?'af'.repeat(32):'e'.repeat(64),hash=value=>createHash('sha256').update(value).digest('hex');
  protectedCDailyFences.set(t,fence);
  if(!single)protectedCAdoptionFixtures.add(t);
  const h=await setupCDetailContinuation(t,{single,parked:single,prodProfile:true,operatorContinuation:true,workerd:true});
  const {runCDetailContinuation}=await import('../scripts/prod-issue348-c-detail-continuation.mjs');
  const version=h.env.CF_VERSION_METADATA.id,posts=h.posts();
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',ISSUE348_ROUND_READ_ENABLED:'true'});
  const cursor=await h.read('SELECT * FROM serial_pilot_release_c_detail_continuation_scope');
  const env={ORIGIN_FINGERPRINT:cursor.incident_fingerprint,ROUND_ID_SHA256:hash(round),ORIGIN_FENCE_SHA256:fence,
    ORIGIN_WRITER_SHA256:hash(email),ROUND_C_DETAIL_READY_SHA256:h.ready.readyDigest,
    EXPECTED_WORKER_VERSION_SHA256:hash(version),PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'};
  const scope={round_id:round,spreadsheet_id:'book'};
  let approval,calls=0,result,fault,selection,lost=false;
  const ctx={env,version,sha:'a'.repeat(40),databaseId:'synthetic',backupCreatedAt:Date.now(),DB:h.db,
    d1:async(sql,params=[])=>{
      assert.ok(params.length<=100);
      const reply=await h.db.prepare(sql).bind(...params.map(String)).all();
      assert.equal(reply.success,true);
      return reply.results;
    },
    verifyProfile:async(_,flags)=>assert.equal(flags.ISSUE348_ROUND_C_DETAIL_CONTINUATION_ENABLED,'true'),
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),
      cDetailContinuationReaderSha256:await releaseCDetailContinuationReaderDigest(email)}),
    requireOwnerApproval:async value=>assert.equal(value,approval),preflightWrite:async()=>{},
    admin:async({action,stage,mode,jobId,selection:cursor})=>{
      calls++;
      try{
        assert.deepEqual([action,stage,mode,jobId],['RUN_SCOPED_STAGE','C_DETAIL_CONTINUE','RUN',successorJobId]);
        selection=cursor;
        const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
        const budget=new InvocationBindingBudget({d1:49,queue:1});
        const db={prepare:sql=>h.db.prepare(sql),batch:async statements=>{
          const reply=await h.db.batch(statements);
          if(!lost&&reply.length===2&&reply[1].results[0]?.admission_token){lost=true;throw Error('lost D1 acknowledgement');}
          return reply;
        }};
        result=await continueReleaseCDetail({...h.env,DB:budget.wrapD1(db)},
          {kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'},cursor);
        t.diagnostic('protected 0113 D1 '+budget.snapshot().used.d1+' committed before reply loss '+lost);
        assert.ok(budget.snapshot().used.d1<=49);
        assert.ok(['C_DETAIL_FINAL_RECORDED','C_DETAIL_ADMITTED'].includes(result.outcome),result.outcome);
        await assertCDetailContinued(h,result,single);
      }catch(error){fault=error;}
      throw Error('lost Worker reply');
    }};
  const run=(phase,pins={})=>runCDetailContinuation({...ctx,phase,env:{...env,...pins}},scope);
  const prepare='C_PREPARE_DETAIL_CONTINUATION',apply='C_DETAIL_CONTINUATION';
  await assert.rejects(run(prepare,{ROUND_C_DETAIL_READY_SHA256:'b'.repeat(64)}),/READY_DRIFT/);
  await assert.rejects(run(prepare,{ORIGIN_FENCE_SHA256:'0'.repeat(64)}),/FENCE_DRIFT/);
  assert.equal(calls,0);
  const plan=await run(prepare);
  assert.equal(plan.nextStage,single?'FINAL':'DETAIL');
  approval='Approved #348 C DETAIL continuation SHA-256: '+plan.approvalSha256;
  const recorded=await run(apply).catch(error=>{throw fault??error;});
  assert.ifError(fault);
  assert.ok(lost);
  assert.equal(recorded.cDetailContinuationSha256,result.continuationDigest);
  const reads=h.reads();
  h.env.CF_VERSION_METADATA={id:'88883377-9999-4999-8999-999999999999'};
  assert.deepEqual(await run(apply),recorded);
  assert.deepEqual(await run('C_DETAIL_CONTINUATION_READ'),recorded);
  assert.deepEqual(await h.runContinuation({grantDigest:selection.grantDigest,externalFenceDigest:fence}),{outcome:'RECONCILE'});
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_detail_continuations')).n,1);
  assert.deepEqual([h.posts(),h.reads(),calls],[posts,reads,1]);
});

for(const [parked,workerd,label] of [[true,true,'Workerd parked'],[false,false,'SQLite completed B']])
test('protected C recurring DETAIL PAUSE '+label+' retires the one sender before independent attachment',async t=>{
  const fence=parked?'af'.repeat(32):'e'.repeat(64);
  protectedCDailyFences.set(t,fence);
  if(!parked)protectedCAdoptionFixtures.add(t);
  const h=await setupCRecurringDetailPause(t,{prodProfile:true,workerd,parked,seedPauseGrant:false});
  const {runCDetailRecurringPause}=await import('../scripts/prod-issue348-c-detail-recurring-pause.mjs');
  const {releaseCRecurringDetailPauseReaderDigest,transitionReleaseCRecurringDetailPause}=require('../dist/sheets/release-c-detail-recurring-pause.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const p=h.next,version=h.env.CF_VERSION_METADATA.id,hash=s=>createHash('sha256').update(s).digest('hex');
  const scope={round_id:round,spreadsheet_id:'book'},seed=await h.read('SELECT * FROM serial_pilot_release_c_detail_recurring_lineage');
  const posts=h.posts(),reads=h.reads(),calls=[],usage=[];
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',ISSUE348_ROUND_READ_ENABLED:'true'});
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const dispatch=await releaseCRecurringDetailPauseReaderDigest(email,'DISPATCH');
  const observe=await releaseCRecurringDetailPauseReaderDigest(email,'OBSERVE');
  let approved,late=false,grants=0,observed;
  const ctx={version,sha:'1'.repeat(40),databaseId:'mock-d1',backupCreatedAt:Date.now(),DB:h.db,
    env:{ORIGIN_FINGERPRINT:seed.incident_fingerprint,ROUND_ID_SHA256:hash(round),ROUND_C_DETAIL_CONTINUATION_SHA256:p.continuationDigest,
      ROUND_C_DETAIL_STAGE_INDEX:'2',EXPECTED_WORKER_VERSION_SHA256:hash(version),ORIGIN_FENCE_SHA256:fence,ORIGIN_WRITER_SHA256:hash(email),
      PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
    d1:async(sql,args=[])=>{
      const query=late?sql.replaceAll("strftime('%Y-%m','now','+7 hours')","strftime('%Y-%m','now','+7 hours','+1 month')"):sql;
      if(sql.includes('INSERT INTO'))grants++;
      return (await h.db.prepare(query).bind(...args.map(String)).all()).results;
    },
    verifyProfile:async(id,flags)=>{assert.equal(id,version);assert.equal(flags.ISSUE348_ROUND_C_DETAIL_RECURRING_PAUSE_ENABLED,'true');},
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),cDetailRecurringPauseDispatchReaderSha256:dispatch,
      cDetailRecurringPauseObserveReaderSha256:observe}),
    requireOwnerApproval:async line=>assert.equal(line,'Approved #348 C recurring DETAIL PAUSE '+(calls.length?'OBSERVE':'DISPATCH')+' SHA-256: '+approved),
    preflightWrite:async()=>{},
    admin:async body=>{
      assert.equal(body.stage,'C_DETAIL_RECURRING_PAUSE');
      assert.equal(body.jobId,successorJobId);
      const expected=calls.length?'OBSERVE':'DISPATCH';
      calls.push(body.mode);
      assert.equal(body.mode,expected);
      assert.deepEqual(body.selection,{roundId:round,cJobId:successorJobId,receiptDigest:seed.receipt_digest,planDigest:seed.plan_digest,
        continuationDigest:p.continuationDigest,operationToken:p.operationToken,leaseToken:p.leaseToken,stageIndex:2,itemId:orderedSuccessorDetailIds[1],
        grantDigest:approved,externalFenceDigest:fence});
      const budget=new InvocationBindingBudget({d1:50,queue:1}),env={...h.env,DB:budget.wrapD1(h.db)};
      const result=await transitionReleaseCRecurringDetailPause(env,cJob,body.selection,body.mode);
      usage.push(budget.snapshot().used.d1);
      if(body.mode==='OBSERVE')observed=result;
      throw Error('synthetic recurring notice Worker response dropped');
    },
  };
  const run=(phase,overrides={})=>runCDetailRecurringPause({...ctx,phase,...overrides},scope);
  const prepare='C_PREPARE_DETAIL_RECURRING_PAUSE_DISPATCH',send='C_DETAIL_RECURRING_PAUSE_DISPATCH',read='C_DETAIL_RECURRING_PAUSE_READ';
  const observePhase='C_DETAIL_RECURRING_PAUSE_OBSERVE',prepareObservation='C_PREPARE_DETAIL_RECURRING_PAUSE_OBSERVE';
  await assert.rejects(run(prepare,{env:{...ctx.env,ROUND_C_DETAIL_CONTINUATION_SHA256:'a'.repeat(64)}}),/PIN_DRIFT/);
  await assert.rejects(run(prepare,{env:{...ctx.env,ORIGIN_FENCE_SHA256:'2'.repeat(64)}}),/LINEAGE|FENCE/);
  await assert.rejects(run(prepare,{env:{...ctx.env,ROUND_C_DETAIL_STAGE_INDEX:'3'}}),/NOT_READY|PIN_DRIFT|LINEAGE/);
  late=true;
  assert.equal((await run(prepare)).status,'C_DETAIL_RECURRING_PAUSE_HISTORICAL_RECONCILE');
  late=false;
  const prepared=await run(prepare);
  approved=prepared.approvalSha256;
  assert.equal(prepared.status,'C_DETAIL_RECURRING_PAUSE_PREPARED');
  assert.equal(h.reads(),reads);
  assert.equal(grants,0);
  const lost=await run(send);
  t.diagnostic('Protected recurring PAUSE dispatch D1 '+usage.join('/'));
  assert.equal(lost.status,'C_DETAIL_RECURRING_PAUSE_NEEDS_OBSERVATION');
  assert.equal(h.posts(),posts+1);
  assert.equal((await run(send)).status,lost.status);
  assert.equal((await run(prepareObservation)).status,'C_DETAIL_RECURRING_PAUSE_APPROVAL_PENDING');
  assert.equal(grants,1);
  await h.revoke(approved);
  approved=(await run(prepareObservation)).approvalSha256;
  const applied=await run(observePhase);
  await assertCRecurringDetailPaused(h,observed);
  assert.equal(applied.status,'C_DETAIL_RECURRING_PAUSE_RECORDED');
  assert.match(applied.cDetailPauseSha256,/^[a-f0-9]{64}$/);
  await h.revoke(approved);
  const after=h.reads();
  h.env.CF_VERSION_METADATA={id:h.replacement};
  assert.equal((await h.recurringPauseHistory(approved)).pauseDigest,applied.cDetailPauseSha256);
  late=true;
  assert.deepEqual(await run(read,{version:h.replacement}),applied);
  assert.deepEqual(await run(observePhase),applied);
  assert.deepEqual(await run(send),applied);
  assert.deepEqual(calls,['DISPATCH','OBSERVE']);
  assert.equal(grants,2);
  assert.equal(h.posts(),posts+1);
  assert.equal(h.reads(),after);
  assert.equal(usage.length,2);
  assert.ok(usage.every(n=>n<=49));
  t.diagnostic(label+' protected recurring PAUSE D1 '+usage.join('/'));
  assert.ok(!JSON.stringify(applied).includes(p.itemId));
});

test('protected 0116 refuses a local empty plan before issuing any provider request',async t=>{
  const h=await setupCFinalAdmission(t,{workerd:false,parked:true});
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production'});
  const before=[h.reads(),h.posts()];
  assert.deepEqual(await h.runFinal(),{outcome:'RECONCILE'});
  assert.deepEqual([h.reads(),h.posts()],before);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_final_admissions')).n,0);
});

test('protected 0117 refuses a local FINAL receipt before attempting PAUSE',async t=>{
  const h=await setupCFinalAdmission(t,{parked:true});
  const r=await h.runFinal();
  assert.equal(r.outcome,'C_FINAL_ADMITTED');
  await h.revokeFinal();
  const {transitionReleaseCFinalNotice,releaseCFinalNoticeReaderDigest}=require('../dist/sheets/release-c-final-notice.js');
  const grant='87'.repeat(32),fence=h.selection.externalFenceDigest,writer='3388bcda-9999-4999-8999-999999999999';
  const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  await h.db.prepare(`INSERT INTO serial_pilot_release_c_final_notice_grants
    (grant_digest,round_id,admission_token,admission_digest,phase,mode,observer_attempt_token,worker_version,reader_digest,
      external_fence_digest,approved_at,expires_at)
    VALUES(?,?,?,?,'PAUSE','DISPATCH',NULL,?,?,?,${now},strftime('%Y-%m-%dT%H:%M:%fZ','now','+40 seconds'))`)
    .bind(grant,round,r.admissionToken,r.admissionDigest,writer,
      await releaseCFinalNoticeReaderDigest(email,'PAUSE','DISPATCH'),fence).run();
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',CF_VERSION_METADATA:{id:writer},ISSUE348_ROUND_C_FINAL_NOTICE_ENABLED:'true'});
  h.configureClose({stage:'C_FINAL_NOTICE'});
  const before=[h.posts(),h.reads()];
  const request={roundId:round,cJobId:successorJobId,admissionToken:r.admissionToken,admissionDigest:r.admissionDigest,
    operationToken:h.selection.operationToken,leaseToken:h.selection.leaseToken,grantDigest:grant,externalFenceDigest:fence,phase:'PAUSE'};
  assert.deepEqual(await transitionReleaseCFinalNotice(h.env,h.cJob,request,'DISPATCH'),{outcome:'RECONCILE'});
  assert.deepEqual([h.posts(),h.reads()],before);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_final_notice_attempts')).n,0);
});

for(const count of [0,1,3])test('protected 0116 independently proves '+['empty','singleton','two','three'][count]+' DETAIL',async t=>{
  await proveProtectedFinal(t,count);
});

async function proveProtectedFinal(t,count,terminal){
  const withDetail=count===1,operatorFinal=count!==1;
  if(!terminal)protectedCDailyFences.set(t,'af'.repeat(32));
  const h=await setupCFinalAdmission(t,{workerd:true,parked:true,withDetail,withRecurring:count>1?count:false,operatorFinal,terminal});
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production'});
  const posts=h.posts(),reads=h.reads();
  assert.deepEqual(await h.runFinal({externalFenceDigest:'7'.repeat(64)}),{outcome:'RECONCILE'});
  assert.deepEqual([h.posts(),h.reads()],[posts,reads]);
  if(operatorFinal){
    const {runCFinalAdmission}=await import('../scripts/prod-issue348-c-final-admission.mjs');
    const {releaseCFinalAdmissionReaderDigest}=require('../dist/sheets/release-c-final-admission.js');
    const version=h.env.CF_VERSION_METADATA.id;
    const hash=value=>createHash('sha256').update(value).digest('hex');
    const env={ORIGIN_FINGERPRINT:h.scope.incident_fingerprint,ROUND_ID_SHA256:hash(round),
      ORIGIN_FENCE_SHA256:h.selection.externalFenceDigest,ORIGIN_WRITER_SHA256:hash(email),
      ROUND_C_FINAL_CURSOR_SHA256:h.selection.cursorDigest,ROUND_C_DETAIL_STAGE_INDEX:String(Math.max(1,count)),
      EXPECTED_WORKER_VERSION_SHA256:hash(version),
      PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'};
    let approval,record,fault,calls=0;
    const ctx={version,sha:'a'.repeat(40),databaseId:'synthetic',backupCreatedAt:Date.now(),
      d1:async(sql,params=[])=>{
        assert.ok(params.length<=100);
        const rows=await h.db.prepare(sql).bind(...params.map(String)).all();
        assert.ok(rows.success);
        return rows.results;
      },
      verifyProfile:async(_,flags)=>assert.equal(flags.ISSUE348_ROUND_C_FINAL_ADMISSION_ENABLED,'true'),
      getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),
        cFinalAdmissionReaderSha256:await releaseCFinalAdmissionReaderDigest(email)}),
      requireOwnerApproval:async value=>assert.equal(value,approval),preflightWrite:async()=>{},
      admin:async({action,stage,mode,jobId,selection})=>{
        calls++;
        try{
          assert.deepEqual([action,stage,mode,jobId],['RUN_SCOPED_STAGE','C_FINAL_ADMIT','RUN',successorJobId]);
          Object.assign(h.selection,selection);
          record=await h.metered();
          t.diagnostic('protected 0116 D1 '+record.budget.used.d1);
          assert.equal(record.result.outcome,'C_FINAL_ADMITTED');
          assert.equal(record.result.itemCount,count);
          assert.ok(record.budget.used.d1<=49);
        }catch(error){fault=error;}
        throw Error('lost Worker reply');
      }};
    const run=(phase,pins={})=>runCFinalAdmission({...ctx,phase,env:{...env,...pins}},{round_id:round,spreadsheet_id:'book'});
    const prepare='C_PREPARE_FINAL_ADMISSION';
    await assert.rejects(run(prepare,{ROUND_C_FINAL_CURSOR_SHA256:'b'.repeat(64)}),/CURSOR_DRIFT/);
    await assert.rejects(run(prepare,{ORIGIN_FENCE_SHA256:'0'.repeat(64)}),/FENCE_DRIFT/);
    assert.equal(calls,0);
    if(count>1)await assert.rejects(run(prepare,{ROUND_C_DETAIL_STAGE_INDEX:'1'}),/STAGE_REQUIRED/);
    const plan=await run(prepare);
    approval='Approved #348 C FINAL admission SHA-256: '+plan.approvalSha256;
    const receipt=await run('C_FINAL_ADMISSION').catch(error=>{throw fault??error;});
    assert.ifError(fault);
    assert.equal(receipt.cFinalAdmissionSha256,record.result.admissionDigest);
    const reads=h.reads();
    assert.deepEqual(await run('C_FINAL_ADMISSION'),receipt);
    assert.deepEqual(await run('C_FINAL_ADMISSION_READ'),receipt);
    assert.deepEqual([calls,h.reads(),h.posts()],[1,reads,posts]);
    await h.revokeFinal();
    await verifyProtectedFinalNotice(t,h,record.result,ctx,env,!terminal);
    return;
  }
  const {result,budget}=await h.metered();
  t.diagnostic('protected 0116 D1 '+budget.used.d1);
  assert.equal(result.outcome,'C_FINAL_ADMITTED');
  assert.ok(budget.used.d1<=49);
  assert.equal(result.itemCount,count);
  assert.equal(h.posts(),posts);
  assert.ok(h.reads()>reads);
  const verifiedReads=h.reads();
  await h.revokeFinal();
  h.env.CF_VERSION_METADATA={id:h.replacement};
  assert.deepEqual(await h.history(),result);
  assert.equal(h.reads(),verifiedReads);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_final_admissions')).n,1);
  await refuseExpiredFinalSpend(t,h,result);

}

async function refuseExpiredFinalSpend(t,h,admission){
  const {releaseCFinalNoticeReaderDigest,transitionReleaseCFinalNotice}=require('../dist/sheets/release-c-final-notice.js');
  const {stableNoticeTimestamp}=require('../dist/sheets/stable-edit-notice.js');
  if(stableNoticeTimestamp()===h.scope.ready_stamp)await new Promise(resolve=>setTimeout(resolve,1050-Date.now()%1000));
  const grant='87'.repeat(32),worker=h.replacement;
  const {operationToken,leaseToken,externalFenceDigest}=h.selection;
  const key={roundId:round,cJobId:successorJobId,admissionToken:admission.admissionToken,admissionDigest:admission.admissionDigest,
    operationToken,leaseToken,grantDigest:grant,externalFenceDigest,phase:'PAUSE'};
  Object.assign(h.env,{ISSUE348_ROUND_C_FINAL_NOTICE_ENABLED:'true'});
  h.configureClose({stage:'C_FINAL_NOTICE',phase:'PAUSE'});
  const row=await h.db.prepare(`INSERT INTO serial_pilot_release_c_final_notice_grants
    (grant_digest,round_id,admission_token,admission_digest,phase,mode,observer_attempt_token,worker_version,reader_digest,
      external_fence_digest,approved_at,expires_at)
    VALUES(?,?,?,?,'PAUSE','DISPATCH',NULL,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'),
      strftime('%Y-%m-%dT%H:%M:%fZ','now','+40 seconds')) RETURNING expires_at`)
    .bind(grant,round,admission.admissionToken,admission.admissionDigest,worker,
      await releaseCFinalNoticeReaderDigest(email,'PAUSE','DISPATCH'),externalFenceDigest).first();
  const posts=h.posts(),batch=h.db.batch.bind(h.db);
  let delayed=false;
  const db={prepare:h.db.prepare.bind(h.db),batch:async statements=>{
    const result=await batch(statements);
    if(!delayed&&result[1]?.results?.[0]?.dispatch_token){
      delayed=true;
      t.mock.method(Date,'now',()=>Date.parse(row.expires_at));
    }
    return result;
  }};
  assert.deepEqual(await transitionReleaseCFinalNotice({...h.env,DB:db},h.cJob,key,'DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(delayed,true);
  assert.equal(h.posts(),posts);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_final_notice_spends')).n,1);
  assert.deepEqual(await transitionReleaseCFinalNotice(h.env,h.cJob,key,'DISPATCH'),{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts);
}

async function verifyProtectedFinalNotice(t,h,admitted,base,env,workerd){
  const nextNoticeSecond=noticeClock(t,h,workerd);
  const {runCFinalNotice}=await import('../scripts/prod-issue348-c-final-notice.mjs');
  const {releaseCFinalNoticeReaderDigest,transitionReleaseCFinalNotice}=require('../dist/sheets/release-c-final-notice.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const hash=value=>createHash('sha256').update(value).digest('hex');
  Object.assign(h.env,{ISSUE348_ROUND_C_FINAL_NOTICE_ENABLED:'true'});
  const posts=h.posts(),usage=[],calls=[];
  let prior=admitted.admissionDigest,previous=h.scope.ready_stamp;
  for(const phase of ['PAUSE','READY']){
    const writer=phase==='PAUSE'?'3388bcda-9999-4999-8999-999999999999':'3388bcda-6666-4666-8666-666666666666';
    const reader=phase==='PAUSE'?'3388bcda-7777-4777-8777-777777777777':'3388bcda-5555-4555-8555-555555555555';
    h.configureClose({stage:'C_FINAL_NOTICE',phase});
    await nextNoticeSecond(previous);
    let approval,exception,observation;
    const run=async (step,override={})=>{
      const version=step.endsWith('OBSERVE')?reader:writer;
      const ctx={...base,version,phase:step,backupCreatedAt:Date.now(),
        env:{...env,EXPECTED_WORKER_VERSION_SHA256:hash(version),ROUND_C_FINAL_ADMISSION_SHA256:admitted.admissionDigest,
          ROUND_C_FINAL_PRIOR_SHA256:prior,...override},getScope:async()=>({
          workbookSha256:hash('book'),writerSha256:hash(email),
          ['cFinalNotice'+phase+'DispatchReaderSha256']:await releaseCFinalNoticeReaderDigest(email,phase,'DISPATCH'),
          ['cFinalNotice'+phase+'ObserveReaderSha256']:await releaseCFinalNoticeReaderDigest(email,phase,'OBSERVE')}),
        verifyProfile:async(_,flags)=>assert.equal(flags.ISSUE348_ROUND_C_FINAL_NOTICE_ENABLED,'true'),
        requireOwnerApproval:async value=>assert.equal(value,approval),
        admin:async body=>{
          calls.push([body.selection.phase,body.mode]);
          try{
            assert.deepEqual([body.action,body.stage,body.jobId,body.selection.admissionDigest],
              ['RUN_SCOPED_STAGE','C_FINAL_NOTICE',successorJobId,admitted.admissionDigest]);
            const budget=new InvocationBindingBudget({d1:49,queue:1});
            h.env.CF_VERSION_METADATA={id:version};
            const result=await transitionReleaseCFinalNotice({...h.env,DB:budget.wrapD1(h.db)},h.cJob,body.selection,body.mode);
            usage.push(budget.snapshot().used.d1);
            if(body.mode==='OBSERVE'){
              assert.equal(result.outcome,'C_FINAL_NOTICE_OBSERVED');
              observation=result;
            }else assert.equal(result.outcome,'RECONCILE');
          }catch(error){exception=error;}
          throw Error('lost Worker acknowledgement');
        }};
      try{return await runCFinalNotice(ctx,{round_id:round,spreadsheet_id:'book'});}
      finally{if(exception)throw exception;}
    };
    const prefix='C_FINAL_'+phase+'_',prepare='C_PREPARE_FINAL_'+phase+'_';
    await assert.rejects(run(prepare+'DISPATCH',{ROUND_C_FINAL_ADMISSION_SHA256:'0'.repeat(64)}),/PIN_DRIFT/);
    const dispatch=await run(prepare+'DISPATCH');
    approval='Approved #348 C FINAL '+phase+' DISPATCH SHA-256: '+dispatch.approvalSha256;
    const lost=await run(prefix+'DISPATCH');
    assert.equal(lost.status,prefix+'NEEDS_OBSERVATION');
    assert.deepEqual(await run(prefix+'DISPATCH'),lost);
    const spent=await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_final_notice_spends s JOIN serial_pilot_release_c_final_notice_attempts a USING(attempt_token) WHERE a.phase=?',phase);
    assert.equal(spent.n,1);
    await h.db.prepare(`UPDATE serial_pilot_release_c_final_notice_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE round_id=? AND grant_digest=?`).bind(round,dispatch.approvalSha256).run();
    const observe=await run(prepare+'OBSERVE');
    approval='Approved #348 C FINAL '+phase+' OBSERVE SHA-256: '+observe.approvalSha256;
    const retained=await run(prefix+'OBSERVE');
    assert.equal(retained.cFinalObservationSha256,observation.observationDigest);
    assert.deepEqual(await run(prefix+'OBSERVE'),retained);
    await h.db.prepare(`UPDATE serial_pilot_release_c_final_notice_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE round_id=? AND grant_digest=?`).bind(round,observe.approvalSha256).run();
    previous=(await h.read('SELECT next_stamp FROM serial_pilot_release_c_final_notice_receipts WHERE phase=?',phase)).next_stamp;
    prior=observation.observationDigest;
  }
  assert.equal(h.posts(),posts+2);
  assert.deepEqual(calls,[['PAUSE','DISPATCH'],['PAUSE','OBSERVE'],['READY','DISPATCH'],['READY','OBSERVE']]);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_final_closed WHERE round_id=?',round)).n,1);
  await verifyMixedRoundReplay(h,workerd,h.replacement);
  t.diagnostic('protected 0117 D1 '+usage.join('/'));
}

async function setupProtectedCRecurringDetailSend(t,{parked=false,workerd=false,loseSpend=false}={}){
  const {runCDetailRecurringSend}=await import('../scripts/prod-issue348-c-detail-recurring-send.mjs');
  const {dispatchReleaseCRecurringDetailLedger,releaseCRecurringDetailLedgerAuthorityDigest}=require('../dist/sheets/release-c-detail-recurring-ledger.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const fence=parked?'af'.repeat(32):'e'.repeat(64);
  protectedCDailyFences.set(t,fence);
  if(!parked)protectedCAdoptionFixtures.add(t);
  const h=await setupCRecurringDetailLedger(t,{parked,workerd,seedRecurringLedgerGrant:false});
  const p=await h.read('SELECT * FROM serial_pilot_release_c_detail_recurring_pause_positive WHERE operation_token=?',h.next.operationToken);
  assert.equal(p.stage_index,2);
  assert.equal(p.item_id,orderedSuccessorDetailIds[1]);
  const version=h.env.CF_VERSION_METADATA.id,hash=value=>createHash('sha256').update(value).digest('hex');
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',ISSUE348_ROUND_READ_ENABLED:'true'});
  const scope={round_id:round,spreadsheet_id:'book'},job={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const posts=h.posts(),reads=h.reads();
  let selection,approved,usage,grants=0,calls=0,spends=0;
  const db={prepare:h.db.prepare.bind(h.db),batch:async parts=>{
    const results=await h.db.batch(parts);
    if(results.some(row=>row.results[0]?.dispatch_token)){
      spends++;
      if(loseSpend)throw Error('synthetic D1 spend receipt ACK loss');
    }
    return results;
  }};
  const ctx={sha:'1'.repeat(40),databaseId:'fixture',version,backupCreatedAt:Date.now(),DB:h.db,
    env:{ORIGIN_FINGERPRINT:p.incident_fingerprint,ROUND_ID_SHA256:hash(round),ORIGIN_FENCE_SHA256:fence,ORIGIN_WRITER_SHA256:hash(email),
      EXPECTED_WORKER_VERSION_SHA256:hash(version),ROUND_C_DETAIL_PAUSE_SHA256:p.detail_pause_digest,
      ROUND_C_DETAIL_CONTINUATION_SHA256:p.continuation_digest,ROUND_C_DETAIL_STAGE_INDEX:'2'},
    d1:async(sql,args=[])=>{
      const rows=(await h.db.prepare(sql).bind(...args.map(String)).all()).results;
      if(sql.includes('INSERT INTO serial_pilot_release_c_detail_recurring_ledger_grants'))grants++;
      return rows;
    },
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),
      cDetailRecurringLedgerWriterSha256:await releaseCRecurringDetailLedgerAuthorityDigest(email,'DISPATCH')}),
    verifyProfile:async()=>{},preflightWrite:async()=>{},
    requireOwnerApproval:async phrase=>assert.equal(phrase,'Approved #348 C recurring DETAIL send SHA-256: '+approved),
    admin:async request=>{
      calls++;
      assert.equal(request.stage,'C_DETAIL_RECURRING_SEND');
      assert.equal(request.mode,'RUN');
      assert.equal(request.jobId,successorJobId);
      selection=request.selection;
      const invoke=(override={},env=h.env)=>dispatchReleaseCRecurringDetailLedger(env,job,{...selection,...override});
      for(const wrong of [{stageIndex:1},{stageIndex:3},{itemId:p.prior_item_id},{continuationDigest:'a3'.repeat(32)},{externalFenceDigest:'e1'.repeat(32)}])
        assert.deepEqual(await invoke(wrong),{outcome:'RECONCILE'});
      assert.equal(h.reads(),reads);
      const budget=new InvocationBindingBudget({d1:50,queue:1});
      assert.deepEqual(await invoke({},{...h.env,DB:budget.wrapD1(db)}),{outcome:'RECONCILE'});
      usage=budget.snapshot().used.d1;
      throw Error('synthetic Worker reply missing');
    }};
  const run=phase=>runCDetailRecurringSend({...ctx,phase},scope);
  if(parked){
    const {loadCDetailContinuationOrigin}=require('../dist/sheets/release-c-detail-continuation.js');
    let sealed;
    const snapshot={prepare:h.db.prepare.bind(h.db),batch:async statements=>{
      sealed=await h.db.batch(statements);
      return sealed;
    }};
    assert.ok(await loadCDetailContinuationOrigin(snapshot,'book',p,true));
    assert.equal(sealed.length,5);
    const substitute=async(index,patch)=>{
      const responses=sealed.map((row,i)=>i===index?{...row,results:[{...row.results[0],...patch}]}:row);
      const changed={prepare:snapshot.prepare,batch:async()=>responses};
      assert.equal(await loadCDetailContinuationOrigin(changed,'book',p,true),null);
    };
    await substitute(0,{prior_stage_index:2});
    await substitute(1,{detail_ready_digest:'c1'.repeat(32)});
    await substitute(2,{ledger_request_digest:'c2'.repeat(32)});
    await substitute(3,{detail_pause_digest:'c3'.repeat(32)});
    await substitute(4,{raw_ready_digest:'c4'.repeat(32)});
    const bridge=await h.read('SELECT receipt_digest FROM serial_pilot_release_c_park_bridges WHERE round_id=?',round);
    assert.ok(bridge);
    await assert.rejects(async()=>h.db.prepare(`UPDATE serial_pilot_release_c_park_bridges SET receipt_digest=?
      WHERE round_id=?`).bind('12'.repeat(32),round).run(),/bridge receipt immutable/);
    assert.equal((await h.read('SELECT receipt_digest FROM serial_pilot_release_c_park_bridges WHERE round_id=?',round)).receipt_digest,bridge.receipt_digest);
  }
  const exact=ctx.env.ORIGIN_FENCE_SHA256;
  ctx.env.ORIGIN_FENCE_SHA256='e1'.repeat(32);
  await assert.rejects(run('C_DETAIL_RECURRING_SEND'),/FENCE_DRIFT/);
  ctx.env.ORIGIN_FENCE_SHA256=exact;
  assert.equal(grants,0);
  assert.equal(calls,0);
  const plan=await run('C_PREPARE_DETAIL_RECURRING_SEND');
  assert.equal(plan.status,'C_DETAIL_RECURRING_SEND_PREPARED');
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts);
  approved=plan.approvalSha256;
  const receipt=await run('C_DETAIL_RECURRING_SEND');
  assert.equal(receipt.status,'C_DETAIL_RECURRING_SEND_NEEDS_PROOF');
  const p2=await h.spent();
  assert.equal(p2.stage_index,2);
  assert.equal(p2.item_id,orderedSuccessorDetailIds[1]);
  assert.equal(p2.operation_token,p.operation_token);
  assert.equal(p2.ledger_state,'IN_FLIGHT');
  assert.equal(receipt.cDetailRecurringRequestSha256,p2.ledger_request_digest);
  assert.ok(usage>0&&usage<=49);
  t.diagnostic('0115 guarded actor D1 '+usage);
  assert.equal(spends,1);
  assert.equal(grants,1);
  assert.equal(calls,1);
  const after=h.reads();
  assert.deepEqual(await h.send(h.env,{grantDigest:approved}),{outcome:'RECONCILE'});
  await h.revokeBusiness(approved);
  h.env.CF_VERSION_METADATA={id:h.replacement};
  assert.deepEqual(await run('C_DETAIL_RECURRING_SEND_READ'),receipt);
  assert.deepEqual(await run('C_DETAIL_RECURRING_SEND'),receipt);
  assert.equal(h.reads(),after);
  assert.equal(h.posts(),posts+Number(!loseSpend));
  assert.equal(calls,1);
  assert.equal(grants,1);
  assert.deepEqual(await h.state(),h.chosen);
  assert.equal(h.queue.length,0);
  return {...h,p,receipt,selection,approved};
}

test('protected 0115 C recurring DETAIL Workerd binds the parked bridge and handles reply loss without another POST',async t=>{
  await setupProtectedCRecurringDetailSend(t,{parked:true,workerd:true});
});

test('protected 0115 C recurring DETAIL SQLite records missing spend ACK without a POST',async t=>{
  await setupProtectedCRecurringDetailSend(t,{loseSpend:true});
});

async function protectedRecurringObservation(t,{workerd=false,parked=true,items=successorDetailItems}={}){
  const {runCDetailRecurringProof}=await import('../scripts/prod-issue348-c-detail-recurring-proof.mjs');
  const {releaseCRecurringDetailLedgerAuthorityDigest}=require('../dist/sheets/release-c-detail-recurring-ledger.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const fence=parked?'af'.repeat(32):'e'.repeat(64),hash=value=>createHash('sha256').update(value).digest('hex');
  protectedCDailyFences.set(t,fence);
  if(!parked)protectedCAdoptionFixtures.add(t);
  const h=await setupCRecurringDetailLedger(t,{workerd,parked,items});
  const posts=h.posts();
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',ISSUE348_ROUND_READ_ENABLED:'true'});
  const {result:out,budget:usage}=await h.metered(env=>h.send(env));
  t.diagnostic('0115 seeded synthetic spend uses '+usage.used.d1+' bindings');
  assert.deepEqual(out,{outcome:'RECONCILE'});
  assert.equal(h.posts(),posts+1);
  const p=await h.read('SELECT * FROM serial_pilot_release_c_detail_recurring_ledger_spent WHERE operation_token=?',h.next.operationToken);
  const version='88883377-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  assert.equal(p.stage_index,2);
  const reads=h.reads();
  h.env.CF_VERSION_METADATA={id:version};
  let calls=0,approval,lost=false,resolved;
  const db={prepare:h.db.prepare.bind(h.db),batch:async statements=>{
    const committed=await h.db.batch(statements);
    if(committed.at(-1)?.results?.[0]?.proof_digest&&statements.length===3){
      lost=true;
      throw Error('synthetic original proof ACK loss');
    }
    return committed;
  }};
  const env={ORIGIN_FINGERPRINT:p.incident_fingerprint,ROUND_ID_SHA256:hash(round),ORIGIN_FENCE_SHA256:fence,ORIGIN_WRITER_SHA256:hash(email),
    EXPECTED_WORKER_VERSION_SHA256:hash(version),ROUND_C_DETAIL_RECURRING_REQUEST_SHA256:p.ledger_request_digest,ROUND_C_DETAIL_STAGE_INDEX:'2'};
  const ctx={env,DB:h.db,sha:'1'.repeat(40),databaseId:'fixture',version,backupCreatedAt:Date.now(),
    d1:async(sql,args=[])=>{
      const result=await h.db.prepare(sql).bind(...args.map(String)).all();
      assert.ok(result.success);
      return result.results;
    },
    verifyProfile:async(_,flags)=>assert.equal(flags.ISSUE348_ROUND_C_DETAIL_RECURRING_LEDGER_ENABLED,'true'),
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),
      cDetailRecurringProofReaderSha256:await releaseCRecurringDetailLedgerAuthorityDigest(email,'OBSERVE')}),
    preflightWrite:async()=>{},requireOwnerApproval:async phrase=>assert.equal(phrase,approval),
    admin:async({stage,mode,jobId,selection})=>{
      calls++;
      assert.deepEqual([stage,mode,jobId],['C_DETAIL_RECURRING_PROOF','OBSERVE',successorJobId]);
      for(const changes of [{stageIndex:3},{itemId:p.prior_item_id},{externalFenceDigest:'c4'.repeat(32)},{dispatchToken:p.ledger_prepare_token}])
        assert.deepEqual(await h.observe({...selection,...changes}),{outcome:'RECONCILE'});
      assert.equal(h.reads(),reads);
      const budget=new InvocationBindingBudget({d1:50,queue:1});
      resolved=await h.observe(selection,{...h.env,DB:budget.wrapD1(db)});
      t.diagnostic('0115 observer D1 '+budget.snapshot().used.d1);
      throw Error('synthetic lost OBSERVE response');
    }};
  const scope={round_id:round,spreadsheet_id:'book'};
  const run=phase=>runCDetailRecurringProof({...ctx,phase},scope);
  const prepare='C_PREPARE_DETAIL_RECURRING_PROOF';
  assert.equal((await run(prepare)).status,'C_DETAIL_RECURRING_PROOF_WRITER_PENDING');
  await h.revokeBusiness();
  for(const [key,value] of [['ROUND_C_DETAIL_STAGE_INDEX','3'],['ROUND_C_DETAIL_RECURRING_REQUEST_SHA256','33'.repeat(32)],
    ['ORIGIN_FENCE_SHA256','ab'.repeat(32)]]){
    await assert.rejects(runCDetailRecurringProof({...ctx,phase:prepare,env:{...env,[key]:value}},scope),/NOT_READY|REQUEST_DRIFT|FENCE_DRIFT/);
  }
  const plan=await run(prepare);
  assert.equal(plan.status,'C_DETAIL_RECURRING_PROOF_PREPARED');
  assert.equal(h.reads(),reads);
  approval='Approved #348 C recurring DETAIL proof SHA-256: '+plan.approvalSha256;
  const result=await run('C_OBSERVE_DETAIL_RECURRING_PROOF').catch(async err=>{
    const sealed=await h.read('SELECT COUNT(*) AS n FROM serial_pilot_release_c_detail_recurring_ledger_proofs');
    t.diagnostic('0115 synthetic observe attempts '+calls+', reads '+(h.reads()-reads)+', receipts '+sealed.n+', outcome '+resolved?.outcome);
    throw err;
  });
  assert.equal(result.status,'C_RECURRING_DETAIL_LEDGER_VERIFIED');
  assert.equal(result.cDetailRecurringProofSha256,resolved.proofDigest);
  assert.equal(lost,true);
  assert.equal(calls,1);
  assert.equal(h.posts(),posts+1);
  const verified=await h.read('SELECT proof_digest FROM serial_pilot_release_c_detail_recurring_ledger_proofs WHERE operation_token=?',p.operation_token);
  assert.equal(verified.proof_digest,result.cDetailRecurringProofSha256);
  const after=h.reads();
  await h.revokeBusiness(plan.approvalSha256);
  h.env.CF_VERSION_METADATA={id:h.replacement};
  assert.deepEqual(await run('C_DETAIL_RECURRING_PROOF_READ'),result);
  assert.deepEqual(await run('C_OBSERVE_DETAIL_RECURRING_PROOF'),result);
  assert.deepEqual([calls,h.posts(),h.reads(),h.queue.length],[1,posts+1,after,0]);
  return {h,p,ctx,scope,result,fence,hash};
}

for(const workerd of [false,true])test('protected 0115 recurring proof closes exactly one spent row '+(workerd?'Workerd':'SQLite'),async t=>{
  await protectedRecurringObservation(t,{workerd,parked:true});
});

for(const workerd of [false,true])test('protected 0119 recurring READY confirms a terminal ordinal exactly once '+(workerd?'Workerd':'SQLite through FINAL'),async t=>{
  const ready=await completeProtectedTerminalReady(t,workerd);
  if(!workerd)await proveProtectedFinal(t,2,ready);
});

async function completeProtectedTerminalReady(t,workerd){
  const {h,p,ctx,scope,result,fence,hash}=await protectedRecurringObservation(t,{workerd,parked:workerd,items:successorDetailItems.slice(0,2)});
  const {runCDetailRecurringReady}=await import('../scripts/prod-issue348-c-detail-recurring-ready.mjs');
  const {transitionReleaseCRecurringDetailReady,releaseCRecurringDetailReadyReaderDigest,loadCRecurringDetailReadyOrigin}=
    require('../dist/sheets/release-c-detail-recurring-ready.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const {stableNoticeTimestamp}=require('../dist/sheets/stable-edit-notice.js');
  const clock=workerd?null:new DatabaseSync(':memory:');
  if(workerd){
    if(stableNoticeTimestamp()===p.detail_pause_stamp)await new Promise(resolve=>setTimeout(resolve,1100-Date.now()%1000));
  }else{
    const at=await h.read("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now') AS now");
    const future=new Date(Date.parse(at.now)+1000).toISOString();
    t.after(()=>clock.close());
    // Reuse the adoption clock so teardown restores the real clock for the next test.
    h.adoptionClock.mock.mockImplementation(()=>Date.parse(future));
    h.sql.function('strftime',{varargs:true},(...args)=>clock.prepare(
      `SELECT strftime(${args.map(()=>'?').join(',')}) AS value`).get(...args.map(value=>value==='now'?future:value)).value);
    h.setFinalNoticeClock((await h.read("SELECT strftime('%Y-%m-%d %H:%M:%S','now','+7 hours') AS stamp")).stamp);
  }
  const writer='88883377-bbbb-4bbb-8bbb-bbbbbbbbbbbb',reader='88883377-cccc-4ccc-8ccc-cccccccccccc';
  const job={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const posts=h.posts(),reads=h.reads(),pace=await h.pacing(),prior=await h.state();
  h.configureClose({stage:'C_DETAIL_RECURRING_READY',operationToken:p.operation_token});
  h.env.ISSUE348_ROUND_C_DETAIL_RECURRING_READY_ENABLED='true';
  Object.assign(ctx.env,{ROUND_C_DETAIL_RECURRING_PROOF_SHA256:result.cDetailRecurringProofSha256});
  let approval,lost=false,calls=0,error;
  ctx.verifyProfile=async(_,flags)=>assert.equal(flags.ISSUE348_ROUND_C_DETAIL_RECURRING_READY_ENABLED,'true');
  ctx.getScope=async()=>({workbookSha256:hash('book'),writerSha256:hash(email),
    cDetailRecurringReadyDispatchReaderSha256:await releaseCRecurringDetailReadyReaderDigest(email,'DISPATCH'),
    cDetailRecurringReadyObserveReaderSha256:await releaseCRecurringDetailReadyReaderDigest(email,'OBSERVE')});
  ctx.requireOwnerApproval=async phrase=>assert.equal(phrase,approval);
  ctx.admin=async({action,stage,mode,jobId,selection})=>{
    try{
      calls++;
      assert.deepEqual([action,stage,jobId],['RUN_SCOPED_STAGE','C_DETAIL_RECURRING_READY',successorJobId]);
      const run=(changes={},env=h.env)=>transitionReleaseCRecurringDetailReady(env,job,{...selection,...changes},mode);
      for(const changes of [{stageIndex:3},{proofDigest:'a1'.repeat(32)},{itemId:p.prior_item_id},
        {externalFenceDigest:'a2'.repeat(32)},{continuationDigest:'a3'.repeat(32)}])
        assert.deepEqual(await run(changes),{outcome:'RECONCILE'});
      assert.deepEqual(await run({},{...h.env,ISSUE348_ROUND_C_DETAIL_RECURRING_READY_ENABLED:undefined}),{outcome:'RECONCILE'});
      const db={prepare:h.db.prepare.bind(h.db),batch:async statements=>{
        const committed=await h.db.batch(statements);
        if(statements.length===3&&committed.at(-1)?.results?.[0]?.ready_digest){
          lost=true;
          throw Error('synthetic recurring READY receipt ACK loss');
        }
        return committed;
      }};
      const budget=new InvocationBindingBudget({d1:50,queue:1});
      const outcome=await run({},{...h.env,DB:budget.wrapD1(db)});
      t.diagnostic('0119 '+mode+' D1 '+budget.snapshot().used.d1);
      assert.ok(budget.snapshot().used.d1<50);
      if(mode==='DISPATCH'){
        assert.deepEqual(outcome,{outcome:'RECONCILE'});
        assert.equal(h.posts(),posts+1);
        assert.deepEqual(await run(),{outcome:'RECONCILE'});
      }else{
        assert.ok(lost);
        assert.equal(outcome.outcome,'C_RECURRING_DETAIL_READY_RECORDED');
      }
    }catch(e){error=e;throw e;}
    throw Error('synthetic READY reply missing');
  };
  const run=async phase=>{
    const out=await runCDetailRecurringReady({...ctx,phase},scope).catch(async err=>{
      t.diagnostic('0119 synthetic '+phase+' calls '+calls+' posts '+(h.posts()-posts)+' reads '+(h.reads()-reads));
      throw error??err;
    });
    if(error)throw error;
    return out;
  };
  const issue=async(mode,version)=>{
    h.env.CF_VERSION_METADATA={id:version};
    ctx.version=version;
    ctx.env.EXPECTED_WORKER_VERSION_SHA256=hash(version);
    const plan=await run('C_PREPARE_DETAIL_RECURRING_READY_'+mode);
    assert.equal(plan.status,'C_DETAIL_RECURRING_READY_PREPARED');
    approval='Approved #348 C recurring DETAIL READY '+mode+' SHA-256: '+plan.approvalSha256;
    return plan.approvalSha256;
  };
  const revoke=grant=>h.db.prepare("UPDATE serial_pilot_release_c_detail_recurring_ready_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grant_digest=?").bind(grant).run();
  const dispatch=await issue('DISPATCH',writer);
  assert.equal(h.reads(),reads);
  assert.equal((await run('C_DETAIL_RECURRING_READY_DISPATCH')).status,'C_DETAIL_RECURRING_READY_NEEDS_OBSERVATION');
  assert.equal((await run('C_DETAIL_RECURRING_READY_DISPATCH')).status,'C_DETAIL_RECURRING_READY_NEEDS_OBSERVATION');
  assert.equal((await run('C_PREPARE_DETAIL_RECURRING_READY_OBSERVE')).status,'C_DETAIL_RECURRING_READY_APPROVAL_PENDING');
  await revoke(dispatch);
  const observe=await issue('OBSERVE',reader);
  const recorded=await run('C_DETAIL_RECURRING_READY_OBSERVE');
  assert.equal(recorded.status,'C_RECURRING_DETAIL_READY_RECORDED');
  assert.deepEqual([recorded.nextStage,recorded.nextStageIndex],['FINAL',null]);
  const row=await h.read('SELECT * FROM serial_pilot_release_c_detail_recurring_ready_positive WHERE operation_token=?',p.operation_token);
  assert.equal(row.detail_ready_digest,recorded.cDetailRecurringReadySha256);
  assert.equal(row.next_item_id,null);
  const next=await loadCRecurringDetailReadyOrigin(h.db,'book',row,true);
  assert.ok(next&&next.args.length<=95);
  assert.equal(await h.read(next.sql,...next.args),null);
  await revoke(observe);
  assert.equal((await h.read(next.sql,...next.args)).ok,1);
  const after=h.reads();
  ctx.version=h.replacement;
  assert.deepEqual(await run('C_DETAIL_RECURRING_READY_READ'),recorded);
  assert.deepEqual(await run('C_DETAIL_RECURRING_READY_DISPATCH'),recorded);
  assert.equal(JSON.stringify(recorded).includes(p.item_id),false);
  assert.deepEqual([h.posts(),h.reads(),calls,h.queue.length],[posts+1,after,2,0]);
  assert.deepEqual(await h.pacing(),pace);
  assert.deepEqual(await h.state(),prior);
  assert.equal(fence,row.detail_ready_observer_fence);
  return h;
}

for(const [workerd,label] of [[false,'SQLite'],[true,'Workerd']])
test('protected C recurring DETAIL continuation '+label+' retains exactly one third lease after losing the admission ACK',async t=>{
  // The completed-B path must carry the approved B writer fence through C DAILY.
  const parked=workerd,fence=parked?'af'.repeat(32):'e'.repeat(64);
  protectedCDailyFences.set(t,fence);
  if(!parked)protectedCAdoptionFixtures.add(t);
  fullDailyCarrierFixtures.add(t);
  const h=await setupCRecurringDetailHandoff(t,{workerd,parked,seedHandoffGrant:false});
  const {runCDetailRecurringContinuation}=await import('../scripts/prod-issue348-c-detail-recurring-continuation.mjs');
  const {continueReleaseCRecurringDetail,releaseCRecurringDetailContinuationReaderDigest,readReleaseCRecurringDetailContinuation,loadCRecurringDetailAdmissionOrigin}=
    require('../dist/sheets/release-c-detail-recurring-continuation.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const digest=value=>createHash('sha256').update(value).digest('hex'),version=h.env.CF_VERSION_METADATA.id;
  const reader=await releaseCRecurringDetailContinuationReaderDigest(email),scope={round_id:round,spreadsheet_id:'book'};
  const p=await h.read('SELECT * FROM serial_pilot_release_c_detail_recurring_ready_positive WHERE stage_index=2');
  const origin=await h.read('SELECT incident_fingerprint FROM serial_pilot_release_c_detail_recurring_lineage WHERE stage_index=2');
  const posts=h.posts(),calls=[];
  let approved,late=false,grants=0,result,usage,servedSelection;
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',ISSUE348_ROUND_READ_ENABLED:'true'});
  const job={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const ctx={version,sha:'3'.repeat(40),databaseId:'synthetic',backupCreatedAt:Date.now(),
    env:{ORIGIN_FINGERPRINT:origin.incident_fingerprint,ROUND_ID_SHA256:digest(round),ROUND_C_DETAIL_READY_SHA256:p.detail_ready_digest,
      ROUND_C_DETAIL_STAGE_INDEX:'2',EXPECTED_WORKER_VERSION_SHA256:digest(version),ORIGIN_FENCE_SHA256:fence,ORIGIN_WRITER_SHA256:digest(email),
      PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
    d1:async(sql,args=[])=>{
      if(sql.includes('INSERT INTO'))grants++;
      if(late)sql=sql.replaceAll("strftime('%Y-%m','now','+7 hours')","strftime('%Y-%m','now','+7 hours','+1 month')");
      const query=h.db.prepare(sql);
      return (await (args.length?query.bind(...args.map(String)):query).all()).results;
    },
    verifyProfile:async(id,flags)=>{assert.equal(id,version);assert.equal(flags.ISSUE348_ROUND_C_DETAIL_RECURRING_CONTINUATION_ENABLED,'true');},
    getScope:async()=>({workbookSha256:digest('book'),writerSha256:digest(email),cDetailRecurringContinuationReaderSha256:reader}),
    requireOwnerApproval:async line=>assert.equal(line,'Approved #348 C recurring DETAIL continuation SHA-256: '+approved),
    preflightWrite:async()=>{},
    admin:async body=>{
      calls.push(body.stage);
      assert.equal(body.stage,'C_DETAIL_RECURRING_CONTINUE');
      assert.equal(body.jobId,successorJobId);
      servedSelection=body.selection;
      assert.deepEqual(servedSelection,{roundId:round,cJobId:successorJobId,receiptDigest:p.receipt_digest,planDigest:p.plan_digest,
        continuationDigest:p.continuation_digest,priorOperationToken:p.operation_token,priorLeaseToken:p.lease_token,priorItemId:orderedSuccessorDetailIds[1],
        priorStageIndex:2,priorReadyDigest:p.detail_ready_digest,priorProofDigest:p.detail_proof_digest,
        grantDigest:approved,externalFenceDigest:fence});
      const budget=new InvocationBindingBudget({d1:50,queue:1});
      result=await continueReleaseCRecurringDetail({...h.env,DB:budget.wrapD1(h.db)},job,servedSelection);
      usage=budget.snapshot().used.d1;
      throw Error('synthetic recurring DETAIL continuation Worker reply lost');
    },
  };
  const run=(phase,overrides={})=>runCDetailRecurringContinuation({...ctx,phase,...overrides},scope);
  const prepare='C_PREPARE_DETAIL_RECURRING_CONTINUATION',advance='C_DETAIL_RECURRING_CONTINUATION',read='C_DETAIL_RECURRING_CONTINUATION_READ';
  await assert.rejects(run(prepare,{env:{...ctx.env,ROUND_C_DETAIL_READY_SHA256:'1'.repeat(64)}}),/READY_DRIFT/);
  await assert.rejects(run(prepare,{env:{...ctx.env,ORIGIN_FENCE_SHA256:'a'.repeat(64)}}),/ORIGIN|FENCE/);
  await assert.rejects(run(prepare,{env:{...ctx.env,ROUND_C_DETAIL_STAGE_INDEX:'3'}}),/NOT_READY|READY_DRIFT|READBACK/);
  late=true;
  await assert.rejects(run(prepare),/NOT_READY/);
  late=false;
  const prepared=await run(prepare);
  assert.equal(prepared.status,'C_DETAIL_RECURRING_CONTINUATION_PREPARED');
  assert.equal(grants,0);
  approved=prepared.approvalSha256;
  const applied=await run(advance);
  assert.equal(applied.status,'C_DETAIL_RECURRING_CONTINUATION_RECORDED');
  assert.equal(applied.nextStageIndex,3);
  assert.equal(applied.cDetailContinuationSha256,result.handoffDigest);
  await assertCRecurringDetailHandoff(h,result);
  assert.ok(usage<=49);
  assert.equal(h.posts(),posts);
  const after=h.reads(),pace=await h.pacing();
  await h.db.prepare("UPDATE serial_pilot_release_c_detail_recurring_continuation_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grant_digest=?").bind(approved).run();
  const third=await h.read('SELECT * FROM serial_pilot_release_c_detail_recurring_lineage WHERE stage_index=3');
  assert.equal(third.continuation_digest,p.continuation_digest);
  const witness=await loadCRecurringDetailAdmissionOrigin(h.db,'book',third,true);
  assert.equal(witness?.fence,fence);
  assert.equal((await h.db.prepare(witness.sql).bind(...witness.args).first())?.ok,1);
  const swapped=await loadCRecurringDetailAdmissionOrigin(h.db,'book',{...third,item_id:p.item_id},true);
  assert.equal(await h.db.prepare(swapped.sql).bind(...swapped.args).first(),null);
  h.env.CF_VERSION_METADATA={id:h.replacement};
  late=true;
  assert.deepEqual(await run(read,{version:h.replacement}),applied);
  assert.deepEqual(await run(advance),applied);
  assert.equal((await readReleaseCRecurringDetailContinuation(h.env,servedSelection,h.replacement)).handoffDigest,result.handoffDigest);
  assert.deepEqual(await h.pacing(),pace);
  assert.equal(h.reads(),after);
  assert.equal(h.posts(),posts);
  assert.equal(grants,1);
  assert.deepEqual(calls,['C_DETAIL_RECURRING_CONTINUE']);
  assert.ok(!JSON.stringify(applied).includes(p.operation_token));
  t.diagnostic(label+' production recurring DETAIL continuation D1 '+usage);
});
