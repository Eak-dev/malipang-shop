import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {email,successorJobId,round,worker} from './helpers/issue348-release-b-fixture.mjs';
import {
  assertCDetailAdmission,
  assertCDetailLedgerRetained,
  assertCDetailProved,
  assertCRawAdmitted,
  assertCRawLedgerRetained,
  orderedSuccessorDetailIds,
  protectedCAdoptionFixtures,
  protectedCDailyFences,
  require,
  setupCDetailAdmission,
  setupCDetailLedger,
  setupCDetailProof,
  setupCRawAdmission,
  setupCRawLedger,
  setupCRawProof,
  setupCRawReady,
  successorDetailItems
} from './issue348-round-fixtures.mjs';

test('scoped C RAW admission parked native race and ACK loss',async t=>{
  protectedCDailyFences.set(t,'af'.repeat(32));
  const h=await setupCRawAdmission(t,{workerd:true,parked:true,seedGrant:false});
  const {runCRawAdmission}=await import('../scripts/prod-issue348-c-raw-admission.mjs');
  const {releaseCRawAdmissionReaderDigest,readReleaseCRawAdmission}=require('../dist/sheets/release-c-raw-admission.js');
  const hash=x=>createHash('sha256').update(x).digest('hex');
  const p=h.ready,posts=h.posts(),reads=h.reads(),version=h.env.CF_VERSION_METADATA.id;
  assert.equal(p.close_token,null);
  assert.equal(await h.read('SELECT round_id FROM issue348_b_daily_dispatch_approval_uses'),null);
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',ISSUE348_ROUND_READ_ENABLED:'true'});
  const {handleAdmin}=require('../dist/admin/handler.js');
  const auth='synthetic-private-token-'.repeat(3);
  Object.assign(h.env,{ADMIN_TOKEN:auth,ISSUE348_ROUND_TYPED_STAGES_ENABLED:'true',ISSUE348_ROUND_ORIGIN_ENABLED:'true'});
  let requests=0,committed=0,winner,selectionUsed;
  const db={prepare:h.db.prepare.bind(h.db),batch:async args=>{
    const responses=await h.db.batch(args);
    if(args.length===3&&responses[2].results?.[0]?.receipt_digest){
      committed++;
      throw Error('synthetic D1 acknowledgement loss');
    }
    return responses;
  }};
  const ctx={sha:hash('main'),version,databaseId:'test',backupCreatedAt:Date.now(),
    env:{ORIGIN_FINGERPRINT:p.incident_fingerprint,ORIGIN_FENCE_SHA256:p.c_ready_observer_fence,ORIGIN_WRITER_SHA256:hash(email),
      ROUND_C_DAILY_READY_SHA256:p.c_ready_digest,ROUND_ID_SHA256:hash(round),EXPECTED_WORKER_VERSION_SHA256:hash(version)},
    d1:async(sql,args=[])=>{return (await h.db.prepare(sql).bind(...args.map(String)).all()).results;},
    verifyProfile:async()=>{},requireOwnerApproval:async()=>{},preflightWrite:async()=>{},
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),cRawReaderSha256:await releaseCRawAdmissionReaderDigest(email)}),
    admin:async call=>{
      assert.equal(call.stage,'C_RAW_ADMIT');
      assert.equal(call.mode,'RUN');
      requests++;
      selectionUsed=call.selection;
      const invoke=async()=>{
        const response=await handleAdmin(new Request('https://test.invalid/admin/stable-sync/serial-round-recovery',{
          method:'POST',headers:{authorization:'Bearer '+auth,'x-malipang-expected-worker-version':version},body:JSON.stringify(call),
        }),{...h.env,DB:db},{});
        return response.json();
      };
      const attempts=await Promise.all([invoke(),invoke()]);
      [winner]=attempts.filter(row=>row.outcome==='C_RAW_ADMITTED');
      assert.equal(attempts.filter(row=>row.outcome==='C_RAW_ADMITTED').length,1);
      throw Error('synthetic lost transport acknowledgement');
    },
  };
  const run=phase=>runCRawAdmission({...ctx,phase},{round_id:round,spreadsheet_id:'book'});
  assert.equal((await run('C_PREPARE_RAW_ADMISSION')).status,'C_RAW_ADMISSION_PREPARED');
  assert.equal(h.reads(),reads);
  const receipt=await run('C_RAW_ADMISSION');
  assert.equal(receipt.status,'C_RAW_ADMISSION_RECORDED');
  assert.equal(receipt.cRawAdmissionSha256,winner.receiptDigest);
  assert.equal(committed,1);
  assert.equal(requests,1);
  await assertCRawAdmitted(h,winner);
  assert.ok(h.reads()>reads);
  assert.equal(h.posts(),posts);
  const afterRead=h.reads();
  await h.revoke(selectionUsed.grantDigest);
  h.env.CF_VERSION_METADATA={id:h.replacement};
  assert.equal((await readReleaseCRawAdmission(h.env,selectionUsed,h.replacement)).receiptDigest,winner.receiptDigest);
  assert.deepEqual(await run('C_RAW_ADMISSION_READ'),receipt);
  assert.deepEqual(await run('C_RAW_ADMISSION'),receipt);
  assert.equal(h.reads(),afterRead);
  assert.equal(h.posts(),posts);
  assert.equal(requests,1);
});

test('scoped C RAW admission completed B missing protected 0129 fails before grant',async t=>{
  protectedCDailyFences.set(t,'9d'.repeat(32));
  const h=await setupCRawAdmission(t,{workerd:true,parked:false,pace:false,seedGrant:false});
  const {runCRawAdmission}=await import('../scripts/prod-issue348-c-raw-admission.mjs');
  const p=h.ready,posts=h.posts(),reads=h.reads();
  assert.ok(p.close_token);
  assert.equal(await h.read('SELECT round_id FROM issue348_b_daily_dispatch_approval_uses'),null);
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',ISSUE348_ROUND_READ_ENABLED:'true'});
  const ctx={phase:'C_RAW_ADMISSION',env:{ORIGIN_FINGERPRINT:p.incident_fingerprint,ORIGIN_FENCE_SHA256:p.c_ready_observer_fence,
      ROUND_C_DAILY_READY_SHA256:p.c_ready_digest},
    d1:async(sql,args=[])=>{assert.match(sql,/^SELECT /);return (await h.db.prepare(sql).bind(...args.map(String)).all()).results;}};
  await assert.rejects(runCRawAdmission(ctx,{round_id:round,spreadsheet_id:'book'}),/LINEAGE_REQUIRED/);
  assert.equal(await h.read('SELECT round_id FROM serial_pilot_release_c_raw_grants'),null);
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts);
});

for(const workerd of [false,true])test('protected C RAW PAUSE sends once and recovers both lost replies '+(workerd?'Workerd':'SQLite'),async t=>{
  const {runCRawPause}=await import('../scripts/prod-issue348-c-raw-pause.mjs');
  const {transitionReleaseCRawPause,releaseCRawPauseReaderDigest}=require('../dist/sheets/release-c-raw-pause.js');
  const fence='ac'.repeat(32),hash=value=>createHash('sha256').update(value).digest('hex');
  const h=await setupCRawAdmission(t,{parked:true,workerd,rawFence:fence});
  const admitted=await h.run();
  await assertCRawAdmitted(h,admitted);
  await h.revoke();
  const p=await h.read('SELECT * FROM serial_pilot_release_c_raw_initial');
  const version='78884422-2222-4222-8222-222222222222',posts=h.posts(),reads=h.reads();
  if(!workerd)h.setFinalNoticeClock((await h.read("SELECT strftime('%Y-%m-%d %H:%M:%S','now','+7 hours') AS stamp")).stamp);
  h.configureClose({stage:'C_RAW_PAUSE'});
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',CF_VERSION_METADATA:{id:version},ISSUE348_ROUND_C_RAW_PAUSE_ENABLED:'true'});
  const jobC={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const env={ORIGIN_FINGERPRINT:p.incident_fingerprint,ROUND_ID_SHA256:hash(round),ORIGIN_FENCE_SHA256:fence,
    ORIGIN_WRITER_SHA256:hash(email),ROUND_C_RAW_ADMISSION_SHA256:admitted.receiptDigest,
    EXPECTED_WORKER_VERSION_SHA256:hash(version),PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'};
  const scope={round_id:round,spreadsheet_id:'book'};
  let approval,calls=0,adminFailure,lostD1=false;
  const ctx={env,version,sha:'a'.repeat(40),databaseId:'synthetic',backupCreatedAt:Date.now(),
    d1:async(sql,params=[])=>{
      const reply=await h.db.prepare(sql).bind(...params.map(String)).all();
      assert.equal(reply.success,true);
      return reply.results;
    },
    verifyProfile:async(version,flags)=>assert.equal(flags.ISSUE348_ROUND_C_RAW_PAUSE_ENABLED,'true'),
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),
      cRawPauseDispatchReaderSha256:await releaseCRawPauseReaderDigest(email,'DISPATCH'),
      cRawPauseObserveReaderSha256:await releaseCRawPauseReaderDigest(email,'OBSERVE')}),
    requireOwnerApproval:async value=>assert.equal(value,approval),preflightWrite:async()=>{},
    admin:async({action,stage,mode,jobId,selection})=>{
      try{
        assert.deepEqual([action,stage,jobId],['RUN_SCOPED_STAGE','C_RAW_PAUSE',successorJobId]);
        calls++;
        const run=(changes={},env=h.env)=>transitionReleaseCRawPause(env,jobC,{...selection,...changes},mode);
        const before=h.reads();
        if(mode==='DISPATCH'){
          for(const change of [{rawReceiptDigest:'0'.repeat(64)},{operationToken:worker},{leaseToken:worker},
            {externalFenceDigest:'0'.repeat(64)},{grantDigest:'0'.repeat(64)}]){
            assert.deepEqual(await run(change),{outcome:'RECONCILE'});
          }
        }
        assert.deepEqual(await run({},{...h.env,ISSUE348_ROUND_C_RAW_PAUSE_ENABLED:undefined}),{outcome:'RECONCILE'});
        assert.equal(h.reads(),before);
        if(mode==='DISPATCH'){
          assert.deepEqual(await run(),{outcome:'RECONCILE'});
          assert.deepEqual(await run(),{outcome:'RECONCILE'});
        }else{
          const db={prepare:sql=>h.db.prepare(sql),batch:async statements=>{
            const applied=await h.db.batch(statements);
            if(statements.length!==2||!applied[1].results?.[0]?.pause_digest)return applied;
            assert.equal(applied[1].results.length,1);
            lostD1=true;
            throw Error('lost D1 reply');
          }};
          const outcome=await run({},{...h.env,DB:db});
          assert.ok(lostD1,'the observation batch must commit before its ACK is lost');
          assert.equal(outcome.outcome,'C_RAW_PAUSE_RECORDED');
        }
      }catch(error){adminFailure=error;}
      throw Error('lost Worker acknowledgement');
    },
  };
  const run=async(phase,changes={})=>{
    try{return await runCRawPause({...ctx,phase,env:{...env,...changes}},scope);}
    finally{if(adminFailure)throw adminFailure;}
  };
  await assert.rejects(run('C_RAW_PAUSE_DISPATCH',{ROUND_C_RAW_ADMISSION_SHA256:'0'.repeat(64)}),/ADMISSION_DRIFT/);
  await assert.rejects(run('C_RAW_PAUSE_DISPATCH',{ORIGIN_FENCE_SHA256:'0'.repeat(64)}),/FENCE_DRIFT/);
  assert.deepEqual([calls,h.posts(),h.reads()],[0,posts,reads]);
  const plan=await run('C_PREPARE_RAW_PAUSE_DISPATCH');
  approval='Approved #348 C RAW PAUSE DISPATCH SHA-256: '+plan.approvalSha256;
  assert.equal((await run('C_RAW_PAUSE_DISPATCH')).status,'C_RAW_PAUSE_NEEDS_OBSERVATION');
  assert.equal((await run('C_RAW_PAUSE_DISPATCH')).status,'C_RAW_PAUSE_NEEDS_OBSERVATION');
  assert.equal(h.posts(),posts+1);
  assert.equal(calls,1);
  const pending=await run('C_PREPARE_RAW_PAUSE_OBSERVE');
  assert.equal(pending.status,'C_RAW_PAUSE_APPROVAL_PENDING');
  await h.db.prepare("UPDATE serial_pilot_release_c_raw_pause_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grant_digest=?")
    .bind(plan.approvalSha256).run();
  const observation=await run('C_PREPARE_RAW_PAUSE_OBSERVE');
  assert.notEqual(observation.approvalSha256,plan.approvalSha256);
  approval='Approved #348 C RAW PAUSE OBSERVE SHA-256: '+observation.approvalSha256;
  const recorded=await run('C_RAW_PAUSE_OBSERVE');
  assert.equal(lostD1,true);
  const result=await h.read('SELECT pause_digest FROM serial_pilot_release_c_raw_pause_results');
  assert.deepEqual(recorded,{status:'C_RAW_PAUSE_RECORDED',cJobSha256:hash(successorJobId),cRawPauseSha256:result.pause_digest});
  const after=h.reads();
  ctx.version='77774422-2222-4222-8222-222222222222';
  assert.deepEqual(await run('C_RAW_PAUSE_READ'),recorded);
  assert.deepEqual(await run('C_RAW_PAUSE_DISPATCH'),recorded);
  assert.deepEqual([h.posts(),h.reads(),calls,h.queue.length],[posts+1,after,2,0]);
  assert.equal(await h.read("SELECT 1 FROM stable_projection_writes WHERE entity_id='exp_c' AND projection='RAW'"),null);
});

for(const workerd of [false,true])test('protected 0105 C RAW send preserves one immutable request after '+
  (workerd?'lost provider and Worker replies (Workerd)':'late D1 spend revocation (SQLite)'),async t=>{
  const h=await setupCRawLedger(t,{parked:true,workerd}),posts=h.posts(),reads=h.reads();
  const {runCRawSend}=await import('../scripts/prod-issue348-c-raw-send.mjs');
  const {readReleaseCRawLedger,releaseCRawLedgerWriterDigest}=require('../dist/sheets/release-c-raw-ledger.js');
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const pin=h.p.raw_pause_digest,fence=h.p.raw_pause_observer_fence;
  assert.equal(await h.read('SELECT round_id FROM issue348_b_daily_dispatch_approval_uses'),null);
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',ISSUE348_ROUND_READ_ENABLED:'true'});
  // The dormant fixture's legacy hand-issued grant has a different fence.
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  await h.revoke();
  const approvalScope={round_id:round,spreadsheet_id:'book'};
  let approval,selection,requests=0,interrupted=false;
  const db={prepare:h.db.prepare.bind(h.db),batch:async statements=>{
    const results=await h.db.batch(statements);
    if(!workerd&&results.some(row=>row.results[0]?.dispatch_token)){
      interrupted=true;
      await h.db.prepare(`UPDATE serial_pilot_release_c_raw_ledger_grants
        SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grant_digest=?`).bind(selection.grantDigest).run();
    }
    return results;
  }};
  const ctx={sha:'a'.repeat(40),version:h.writer,databaseId:'synthetic',backupCreatedAt:Date.now(),
    env:{ORIGIN_FINGERPRINT:h.p.incident_fingerprint,ORIGIN_FENCE_SHA256:fence,ORIGIN_WRITER_SHA256:hash(email),
      ROUND_C_RAW_PAUSE_SHA256:pin,ROUND_ID_SHA256:hash(round),EXPECTED_WORKER_VERSION_SHA256:hash(h.writer)},
    d1:async(sql,args=[])=>{const result=await h.db.prepare(sql).bind(...args.map(String)).all();return result.results;},
    preflightWrite:async()=>{},verifyProfile:async()=>{},
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),cRawLedgerWriterSha256:await releaseCRawLedgerWriterDigest(email)}),
    requireOwnerApproval:async phrase=>assert.equal(phrase,'Approved #348 C RAW send SHA-256: '+approval),
    admin:async call=>{
      requests++;
      assert.equal(call.action,'RUN_SCOPED_STAGE');
      assert.equal(call.stage,'C_RAW_SEND');
      assert.equal(call.mode,'RUN');
      assert.equal(call.jobId,successorJobId);
      selection=call.selection;
      assert.deepEqual(selection,{roundId:round,cJobId:successorJobId,pauseDigest:pin,operationToken:h.p.raw_operation_token,
        leaseToken:h.p.raw_lease_token,grantDigest:approval,externalFenceDigest:fence});
      const results=await Promise.all([h.run(selection,{...h.env,DB:db}),h.run(selection,{...h.env,DB:db})]);
      assert.ok(results.every(row=>row.outcome==='RECONCILE'));
      if(workerd)throw Error('synthetic lost Worker reply after provider commit');
      return {ok:true,body:{servedVersion:h.writer,outcome:'RECONCILE'}};
    },
  };
  const run=phase=>runCRawSend({...ctx,phase},approvalScope);
  const plan=await run('C_PREPARE_RAW_SEND');
  assert.equal(plan.status,'C_RAW_SEND_PREPARED');
  approval=plan.approvalSha256;
  assert.equal(h.reads(),reads);
  const outcome=await run('C_RAW_SEND');
  assert.equal(outcome.status,'C_RAW_SEND_NEEDS_PROOF');
  const dispatch=await assertCRawLedgerRetained(h,true);
  assert.equal(outcome.cRawRequestSha256,dispatch.ledger_request_digest);
  assert.equal(h.posts(),posts+Number(workerd));
  assert.equal(interrupted,!workerd);
  assert.equal(requests,1);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_raw_ledger_preparations')).n,1);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_raw_ledger_spends')).n,1);
  const observedReads=h.reads();
  if(workerd)await h.db.prepare(`UPDATE serial_pilot_release_c_raw_ledger_grants
    SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grant_digest=?`).bind(approval).run();
  h.env.CF_VERSION_METADATA={id:h.replacement};
  assert.deepEqual(await readReleaseCRawLedger(h.env,selection,h.replacement),{
    outcome:'C_RAW_LEDGER_HISTORY',requestDigest:dispatch.ledger_request_digest,evidence:'DISPATCH_RECORDED'});
  assert.deepEqual(await run('C_RAW_SEND_READ'),outcome);
  assert.deepEqual(await run('C_RAW_SEND'),outcome);
  assert.equal(requests,1);
  assert.equal(h.reads(),observedReads);
  assert.equal(h.posts(),posts+Number(workerd));
});

for(const [parked,workerd,label] of [[true,true,'Workerd parked'],[false,false,'SQLite completed B']])
test('protected C RAW READY '+label+' pins proof and reconciles one dispatch after lost ACKs',async t=>{
  const {runCRawReady}=await import('../scripts/prod-issue348-c-raw-ready.mjs');
  const {transitionReleaseCRawReady,releaseCRawReadyReaderDigest}=require('../dist/sheets/release-c-raw-ready.js');
  if(!parked)protectedCAdoptionFixtures.add(t);
  protectedCDailyFences.set(t,parked?'af'.repeat(32):'e'.repeat(64));
  const h=await setupCRawReady(t,{parked,workerd,seedRawReadyGrant:false});
  const proof=h.positiveRaw;
  assert.equal((await h.read('SELECT COUNT(*) AS count FROM issue348_b_daily_dispatch_approval_uses')).count,parked?0:1);
  const reader=await releaseCRawReadyReaderDigest(email,'OBSERVE');
  const writer=await releaseCRawReadyReaderDigest(email,'DISPATCH');
  assert.notEqual(writer,reader);
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const scope={round_id:round,spreadsheet_id:'book'};
  const fence=proof.raw_proof_fence,actions=[],approvals=[];
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const version='74442222-2222-4222-8222-222222222222';
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',ISSUE348_ROUND_C_RAW_READY_ENABLED:'true',
    CF_VERSION_METADATA:{id:version},ISSUE348_ROUND_READ_ENABLED:'true'});
  let approved,historical=false;
  const ctx={sha:'a'.repeat(40),version,databaseId:'mock-d1',backupCreatedAt:Date.now(),DB:h.db,
    env:{ORIGIN_FINGERPRINT:(await h.read('SELECT incident_fingerprint FROM serial_pilot_release_b_reservations')).incident_fingerprint,ROUND_ID_SHA256:hash(round),ROUND_C_RAW_PROOF_SHA256:proof.raw_proof_digest,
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
      assert.equal(flags.ISSUE348_ROUND_C_RAW_READY_ENABLED,'true');
    },
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),
      cRawReadyDispatchReaderSha256:writer,cRawReadyObserveReaderSha256:reader}),
    requireOwnerApproval:async value=>assert.equal(value,'Approved #348 C RAW READY '+approvals.at(-1)+' SHA-256: '+approved),
    preflightWrite:async()=>{},
    admin:async request=>{
      assert.equal(request.stage,'C_RAW_READY');
      assert.equal(request.jobId,successorJobId);
      assert.equal(request.selection.rawProofDigest,proof.raw_proof_digest);
      actions.push(request.mode);
      const body=await transitionReleaseCRawReady(h.env,cJob,request.selection,request.mode);
      assert.equal(body.outcome,request.mode==='DISPATCH'?'RECONCILE':'C_RAW_READY_RECORDED');
      if(request.mode==='OBSERVE'||parked)throw Error('synthetic admin ACK lost');
      return {ok:true,body:{...body,servedVersion:version}};
    },
  };
  const run=(phase,extra={})=>runCRawReady({...ctx,phase,...extra},scope);
  const posts=h.posts();
  for(const [name,value] of [['ROUND_C_RAW_PROOF_SHA256','1'.repeat(64)],['ORIGIN_FENCE_SHA256','2'.repeat(64)]])
    await assert.rejects(run('C_PREPARE_RAW_READY_DISPATCH',{env:{...ctx.env,[name]:value}}),/PROOF|FENCE|SCOPE|LINEAGE/);
  await assert.rejects(run('C_PREPARE_RAW_READY_DISPATCH',{getScope:async()=>({
    ...await ctx.getScope(),cRawReadyObserveReaderSha256:writer})}),/SCOPE_DRIFT/);
  historical=true;
  assert.equal((await run('C_PREPARE_RAW_READY_DISPATCH')).status,'C_RAW_READY_HISTORICAL_RECONCILE');
  historical=false;
  assert.equal((await run('C_RAW_READY_OBSERVE')).status,'C_RAW_READY_NOT_OBSERVED');
  const first=await run('C_PREPARE_RAW_READY_DISPATCH');
  assert.equal(first.status,'C_RAW_READY_PREPARED');
  approved=first.approvalSha256;
  approvals.push('DISPATCH');
  assert.deepEqual(actions,[]);
  await assert.rejects(run('C_RAW_READY_DISPATCH',{backupCreatedAt:Date.now()-3600001}),/BACKUP_EXPIRED/);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_raw_ready_grants')).n,0);
  const spent=await run('C_RAW_READY_DISPATCH');
  assert.equal(spent.status,'C_RAW_READY_NEEDS_OBSERVATION');
  assert.deepEqual(await run('C_RAW_READY_DISPATCH'),spent);
  assert.equal(h.posts(),posts+1);
  assert.deepEqual(actions,['DISPATCH']);
  if(parked){
    // A lost dispatch ACK leaves the writer approved until separately retired.
    assert.equal((await run('C_PREPARE_RAW_READY_OBSERVE')).status,'C_RAW_READY_APPROVAL_PENDING');
    await h.revokeReady(approved);
  }
  const second=await run('C_PREPARE_RAW_READY_OBSERVE');
  assert.equal(second.status,'C_RAW_READY_PREPARED');
  assert.notEqual(second.approvalSha256,approved);
  approvals.push('OBSERVE');
  approved=second.approvalSha256;
  const result=await run('C_RAW_READY_OBSERVE');
  assert.equal(result.status,'C_RAW_READY_RECORDED');
  assert.match(result.cRawReadySha256,/^[a-f0-9]{64}$/);
  const retained=await h.read('SELECT * FROM serial_pilot_release_c_raw_ready_cursor');
  assert.equal(result.cRawReadySha256,retained.raw_ready_digest);
  assert.equal(retained.raw_ready_dispatch_fence,fence);
  assert.equal(retained.raw_ready_observer_fence,fence);
  assert.notEqual(retained.raw_ready_dispatch_grant_digest,retained.raw_ready_observer_grant_digest);
  assert.equal(retained.raw_ready_next_stage,'DETAIL');
  assert.equal((await h.read('SELECT state FROM stable_recovery_operations WHERE operation_token=?',retained.raw_operation_token)).state,'ADMITTED');
  assert.equal(await h.read("SELECT entity_id FROM stable_projection_writes WHERE entity_id='exp_c' AND projection='DETAIL'"),null);
  historical=true;
  const reads=h.reads();
  assert.deepEqual(await run('C_RAW_READY_READ',{version:h.replacement}),result);
  assert.deepEqual(await run('C_RAW_READY_DISPATCH'),result);
  assert.deepEqual(actions,['DISPATCH','OBSERVE']);
  assert.equal(h.posts(),posts+1);
  assert.equal(h.reads(),reads);
  assert.equal(h.queue.length,0);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_raw_ready_spends')).n,1);
  assert.equal((await h.read('SELECT count(*) AS n FROM serial_pilot_release_c_raw_ready_grants')).n,2);
  assert.ok(!JSON.stringify(result).includes(proof.raw_lease_token));
});

test('protected C RAW proof rejects the original spend under a different fence before provider reads',async t=>{
  const h=await setupCRawProof(t,{parked:true}),reads=h.reads(),posts=h.posts();
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production'});
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts);
  assert.equal(await h.read('SELECT proof_digest FROM serial_pilot_release_c_raw_proofs'),null);
});

for(const [parked,workerd,label] of [[true,true,'Workerd parked'],[false,false,'SQLite completed B']])
test('protected C RAW proof '+label+' observes one retired spend through lost ACKs and Worker replacement',async t=>{
  const {runCRawProof}=await import('../scripts/prod-issue348-c-raw-proof.mjs');
  const {releaseCRawProofReaderDigest,observeReleaseCRawProof}=require('../dist/sheets/release-c-raw-proof.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const fence=parked?'af'.repeat(32):'e'.repeat(64);
  protectedCDailyFences.set(t,fence);
  if(!parked)protectedCAdoptionFixtures.add(t);
  const h=await setupCRawLedger(t,{parked,workerd});
  assert.deepEqual(await h.run(),{outcome:'RECONCILE'});
  const retained=await assertCRawLedgerRetained(h,true);
  const spend=await h.read('SELECT * FROM serial_pilot_release_c_raw_ledger_spent');
  const version='71112222-aaaa-4aaa-8aaa-111111111111';
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const reader=await releaseCRawProofReaderDigest(email),scope={round_id:round,spreadsheet_id:'book'};
  const posts=h.posts(),reads=h.reads(),calls=[];
  const before=await h.state(),pacing=await h.pacing();
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',CF_VERSION_METADATA:{id:version},
    ISSUE348_ROUND_C_RAW_PROOF_ENABLED:'true',ISSUE348_ROUND_READ_ENABLED:'true'});
  let approved,commands=0,observed=false,late=false;
  const ctx={
    version,sha:'1'.repeat(40),databaseId:'mock-db',backupCreatedAt:Date.now(),DB:h.db,
    env:{ORIGIN_FINGERPRINT:retained.incident_fingerprint,ROUND_ID_SHA256:hash(round),ROUND_C_RAW_REQUEST_SHA256:retained.ledger_request_digest,
      EXPECTED_WORKER_VERSION_SHA256:hash(version),ORIGIN_FENCE_SHA256:fence,ORIGIN_WRITER_SHA256:hash(email),
      PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
    d1:async(sql,values=[])=>{
      if(sql.includes('INSERT INTO'))commands++;
      const query=late?sql.replaceAll("strftime('%Y-%m','now','+7 hours')","strftime('%Y-%m','now','+7 hours','+1 month')"):sql;
      return (await h.db.prepare(query).bind(...values.map(String)).all()).results;
    },
    verifyProfile:async(id,flags)=>{
      assert.equal(id,version);assert.equal(flags.ISSUE348_ROUND_C_RAW_PROOF_ENABLED,'true');
    },
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),cRawProofReaderSha256:reader}),
    requireOwnerApproval:async confirmation=>assert.equal(confirmation,'Approved #348 C RAW proof SHA-256: '+approved),
    preflightWrite:async()=>{},
    admin:async body=>{
      calls.push(body.stage);
      assert.equal(body.action,'RUN_SCOPED_STAGE');
      assert.equal(body.mode,'OBSERVE');
      assert.equal(body.jobId,successorJobId);
      const selection=body.selection;
      assert.equal(selection.operationToken,retained.raw_operation_token);
      assert.equal(selection.leaseToken,retained.raw_lease_token);
      assert.equal(selection.prepareToken,retained.ledger_prepare_token);
      assert.equal(selection.dispatchToken,spend.ledger_dispatch_token);
      assert.equal(selection.requestDigest,retained.ledger_request_digest);
      const budget=new InvocationBindingBudget({d1:50,queue:1});
      const env={...h.env,DB:budget.wrapD1(h.db)};
      const evidence=await observeReleaseCRawProof(env,cJob,selection);
      assert.equal(evidence.outcome,'C_RAW_VERIFIED');
      observed=true;
      t.diagnostic('C RAW proof Production D1 '+budget.snapshot().used.d1);
      throw Error('synthetic Worker response dropped after immutable C RAW proof');
    },
  };
  const run=(phase,extra={})=>runCRawProof({...ctx,phase,...extra},scope);
  assert.equal((await run('C_PREPARE_RAW_PROOF')).status,'C_RAW_PROOF_WRITER_PENDING');
  await assert.rejects(run('C_PREPARE_RAW_PROOF',{env:{...ctx.env,ROUND_C_RAW_REQUEST_SHA256:'a'.repeat(64)}}),/REQUEST_DRIFT/);
  await assert.rejects(run('C_PREPARE_RAW_PROOF',{env:{...ctx.env,ORIGIN_FENCE_SHA256:'2'.repeat(64)}}),/FENCE|LINEAGE/);
  assert.equal(h.reads(),reads);
  assert.equal(commands,0);
  await h.revoke();
  if(!workerd){
    const clock=new DatabaseSync(':memory:'),after=new Date(Date.parse(retained.raw_lease_until)+1000).toISOString();
    t.after(()=>clock.close());
    h.sql.function('strftime',{varargs:true},(...values)=>clock.prepare(
      `SELECT strftime(${values.map(()=>'?').join(',')}) AS value`).get(...values.map(v=>v==='now'?after:v)).value);
    assert.equal((await h.read("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now') AS now")).now>retained.raw_lease_until,true);
  }
  late=true;
  assert.equal((await run('C_PREPARE_RAW_PROOF')).status,'C_RAW_PROOF_HISTORICAL_RECONCILE');
  late=false;
  const prepared=await run('C_PREPARE_RAW_PROOF');
  assert.equal(prepared.status,'C_RAW_PROOF_PREPARED');
  approved=prepared.approvalSha256;
  assert.equal(commands,0);
  await assert.rejects(run('C_OBSERVE_RAW_PROOF',{backupCreatedAt:Date.now()-3600001}),/BACKUP_EXPIRED/);
  const ack=await run('C_OBSERVE_RAW_PROOF');
  assert.equal(observed,true);
  assert.equal(ack.status,'C_RAW_VERIFIED');
  assert.match(ack.cRawProofSha256,/^[0-9a-f]{64}$/);
  const receipt=await h.read('SELECT * FROM serial_pilot_release_c_raw_proof_positive');
  assert.equal(ack.cRawProofSha256,receipt.raw_proof_digest);
  assert.equal(receipt.raw_operation_token,retained.raw_operation_token);
  assert.equal(receipt.raw_lease_token,retained.raw_lease_token);
  assert.equal(receipt.ledger_dispatch_token,spend.ledger_dispatch_token);
  assert.equal(receipt.ledger_request_digest,retained.ledger_request_digest);
  assert.equal(receipt.ledger_state,'VERIFIED');
  assert.deepEqual(await h.state(),before);
  assert.deepEqual(await h.pacing(),pacing);
  assert.equal((await h.read('SELECT state FROM stable_recovery_operations WHERE operation_token=?',retained.raw_operation_token)).state,'ADMITTED');
  assert.equal(h.posts(),posts);
  assert.equal(h.queue.length,0);
  const count=h.reads();
  late=true;
  assert.deepEqual(await run('C_RAW_PROOF_READ',{version:h.replacement}),ack);
  assert.deepEqual(await run('C_OBSERVE_RAW_PROOF'),ack);
  assert.deepEqual(calls,['C_RAW_PROOF']);
  assert.equal(commands,1);
  assert.equal(h.reads(),count);
  assert.equal(h.posts(),posts);
  assert.ok(!JSON.stringify(ack).includes(retained.raw_lease_token));
});

for(const [parked,nonempty] of [[true,false],[false,true]])test('protected C DETAIL admission authenticates the 0108 cursor after lost ACKs '+(parked?'parked zero':'completed multiple'),async t=>{
  const fence=parked?'af'.repeat(32):'e'.repeat(64);
  protectedCDailyFences.set(t,fence);
  if(!parked)protectedCAdoptionFixtures.add(t);
  const h=await setupCDetailAdmission(t,{parked,workerd:true,items:nonempty?successorDetailItems:[],seedAdmissionGrant:false});
  const {runCDetailAdmission}=await import('../scripts/prod-issue348-c-detail-admission.mjs');
  const {releaseCDetailAdmissionReaderDigest,admitReleaseCDetail,readReleaseCDetailAdmission,cDetailAdmissionOrigin}=
    require('../dist/sheets/release-c-detail-admission.js');
  const source=h.prior,posts=h.posts(),reads=h.reads(),version=h.env.CF_VERSION_METADATA.id;
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',ISSUE348_ROUND_READ_ENABLED:'true'});
  if(nonempty){
    const {group,stages}=require('../scripts/issue348-detail-profile.cjs');
    for(const stage of stages)delete h.env[stage];
    h.env[group]='true';
  }
  const origin=cDetailAdmissionOrigin(source,true);
  assert.equal((await h.db.prepare(origin.sql).bind(...origin.args).first())?.ok,1);
  const scope={round_id:round,spreadsheet_id:'book'};
  let requests=0,committed=0,applied,selection,approval,states=[];
  const db={prepare:h.db.prepare.bind(h.db),batch:async items=>{
    const response=await h.db.batch(items);
    if(response.some(item=>item.results[0]?.receipt_digest)){
      committed++;
      throw Error('synthetic committed operation ACK lost');
    }
    return response;
  }};
  const ctx={sha:hash('main'),version,databaseId:'test',backupCreatedAt:Date.now(),env:{ORIGIN_FINGERPRINT:source.incident_fingerprint,
    ORIGIN_FENCE_SHA256:fence,ORIGIN_WRITER_SHA256:hash(email),ROUND_ID_SHA256:hash(round),EXPECTED_WORKER_VERSION_SHA256:hash(version),
    ROUND_C_RAW_READY_SHA256:source.raw_ready_digest},
    d1:async(sql,args=[])=>{return (await h.db.prepare(sql).bind(...args.map(String)).all()).results;},
    verifyProfile:async()=>{},preflightWrite:async()=>{},requireOwnerApproval:async phrase=>assert.equal(phrase,'Approved #348 C DETAIL admission SHA-256: '+approval),
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),cDetailAdmissionReaderSha256:await releaseCDetailAdmissionReaderDigest(email)}),
    admin:async call=>{
      requests++;
      selection=call.selection;
      assert.equal(call.stage,'C_DETAIL_ADMIT');
      assert.equal(call.jobId,successorJobId);
      const deniedReads=h.reads();
      const altered=await admitReleaseCDetail(h.env,cJob,{...selection,externalFenceDigest:'3a'.repeat(32)});
      assert.equal(altered.outcome,'UNVERIFIED');
      assert.equal(h.reads(),deniedReads);
      const pair=await Promise.all([0,1].map(()=>admitReleaseCDetail({...h.env,DB:db},cJob,selection)));
      states=pair.map(entry=>entry.outcome);
      applied=pair.find(entry=>entry.outcome!=='UNVERIFIED');
      throw Error('synthetic transport reply missing');
    },
  };
  const run=phase=>runCDetailAdmission({...ctx,phase},scope);
  const stale={...ctx,phase:'C_DETAIL_ADMISSION',env:{...ctx.env,ROUND_C_RAW_READY_SHA256:'ab'.repeat(32)}};
  await assert.rejects(runCDetailAdmission(stale,scope),/READY_DRIFT/);
  const shifted={...ctx,phase:'C_DETAIL_ADMISSION',env:{...ctx.env,ORIGIN_FENCE_SHA256:'ab'.repeat(32)}};
  await assert.rejects(runCDetailAdmission(shifted,scope),/FENCE_DRIFT/);
  assert.equal(await h.read('SELECT grant_digest FROM serial_pilot_release_c_detail_admission_grants'),null);
  const plan=await run('C_PREPARE_DETAIL_ADMISSION');
  assert.equal(plan.status,'C_DETAIL_ADMISSION_PREPARED');
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts);
  assert.equal(plan.itemCount,nonempty?orderedSuccessorDetailIds.length:0);
  approval=plan.approvalSha256;
  const observed=await run('C_DETAIL_ADMISSION');
  assert.equal(requests,1);
  assert.equal(committed,1);
  assert.equal(states.filter(x=>x==='UNVERIFIED').length,1);
  assert.equal(observed.status,'C_DETAIL_ADMISSION_RECORDED');
  assert.equal(observed.cDetailAdmissionSha256,applied.receiptDigest);
  assert.equal(observed.cDetailPlanSha256,applied.planDigest);
  await assertCDetailAdmission(h,applied,nonempty?orderedSuccessorDetailIds:[]);
  await h.db.prepare(`UPDATE serial_pilot_release_c_detail_admission_grants
    SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grant_digest=?`).bind(approval).run();
  const after=h.reads();
  h.env.CF_VERSION_METADATA={id:h.replacement};
  assert.equal((await readReleaseCDetailAdmission(h.env,selection,h.replacement)).receiptDigest,applied.receiptDigest);
  assert.deepEqual(await run('C_DETAIL_ADMISSION_READ'),observed);
  assert.deepEqual(await run('C_DETAIL_ADMISSION'),observed);
  assert.equal(h.reads(),after);
  assert.equal(h.posts(),posts);
  assert.equal(requests,1);
});

for(const workerd of [false,true])test('protected C DETAIL PAUSE sends once and recovers both lost replies '+(workerd?'Workerd':'SQLite'),async t=>{
  const {runCDetailPause}=await import('../scripts/prod-issue348-c-detail-pause.mjs');
  const {transitionReleaseCDetailPause,releaseCDetailPauseReaderDigest}=require('../dist/sheets/release-c-detail-pause.js');
  const fence='af'.repeat(32),hash=value=>createHash('sha256').update(value).digest('hex');
  protectedCDailyFences.set(t,fence);
  const h=await setupCDetailAdmission(t,{workerd,parked:true,items:successorDetailItems});
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production'});
  const admitted=await h.run();
  await assertCDetailAdmission(h,admitted,orderedSuccessorDetailIds);
  await h.revokeDetail();
  const p=await h.read('SELECT * FROM serial_pilot_release_c_detail_initial');
  const version='78884422-2222-4222-8222-222222222222',posts=h.posts(),reads=h.reads();
  const beforeState=await h.state(),beforePacing=await h.pacing();
  if(!workerd)h.setFinalNoticeClock((await h.read("SELECT strftime('%Y-%m-%d %H:%M:%S','now','+7 hours') AS stamp")).stamp);
  h.configureClose({stage:'C_DETAIL_PAUSE'});
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',CF_VERSION_METADATA:{id:version},ISSUE348_ROUND_C_DETAIL_PAUSE_ENABLED:'true'});
  const jobC={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const env={ORIGIN_FINGERPRINT:p.incident_fingerprint,ROUND_ID_SHA256:hash(round),ORIGIN_FENCE_SHA256:fence,
    ORIGIN_WRITER_SHA256:hash(email),ROUND_C_DETAIL_ADMISSION_SHA256:admitted.receiptDigest,
    EXPECTED_WORKER_VERSION_SHA256:hash(version),PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'};
  const scope={round_id:round,spreadsheet_id:'book'};
  let approval,calls=0,adminFailure,lostD1=false;
  const ctx={env,version,sha:'a'.repeat(40),databaseId:'synthetic',backupCreatedAt:Date.now(),
    d1:async(sql,params=[])=>{
      const reply=await h.db.prepare(sql).bind(...params.map(String)).all();
      assert.equal(reply.success,true);
      return reply.results;
    },
    verifyProfile:async(version,flags)=>assert.equal(flags.ISSUE348_ROUND_C_DETAIL_PAUSE_ENABLED,'true'),
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),
      cDetailPauseDispatchReaderSha256:await releaseCDetailPauseReaderDigest(email,'DISPATCH'),
      cDetailPauseObserveReaderSha256:await releaseCDetailPauseReaderDigest(email,'OBSERVE')}),
    requireOwnerApproval:async value=>assert.equal(value,approval),preflightWrite:async()=>{},
    admin:async({action,stage,mode,jobId,selection})=>{
      try{
        assert.deepEqual([action,stage,jobId],['RUN_SCOPED_STAGE','C_DETAIL_PAUSE',successorJobId]);
        assert.equal(selection.stageIndex,1);
        assert.equal(selection.itemId,orderedSuccessorDetailIds[0]);
        assert.equal(selection.planDigest,admitted.planDigest);
        calls++;
        const run=(changes={},env=h.env)=>transitionReleaseCDetailPause(env,jobC,{...selection,...changes},mode);
        const before=h.reads();
        if(mode==='DISPATCH'){
          for(const change of [{stageIndex:2},{itemId:orderedSuccessorDetailIds[1]},
            {planDigest:'0'.repeat(64)},{receiptDigest:'0'.repeat(64)},{operationToken:worker},{leaseToken:worker},
            {externalFenceDigest:'0'.repeat(64)},{grantDigest:'0'.repeat(64)}]){
            assert.deepEqual(await run(change),{outcome:'RECONCILE'});
          }
        }
        assert.deepEqual(await run({},{...h.env,ISSUE348_ROUND_C_DETAIL_PAUSE_ENABLED:undefined}),{outcome:'RECONCILE'});
        assert.equal(h.reads(),before);
        if(mode==='DISPATCH'){
          assert.deepEqual(await run(),{outcome:'RECONCILE'});
          assert.deepEqual(await run(),{outcome:'RECONCILE'});
        }else{
          const db={prepare:sql=>h.db.prepare(sql),batch:async statements=>{
            const applied=await h.db.batch(statements);
            if(statements.length!==2||!applied[1].results?.[0]?.pause_digest)return applied;
            assert.equal(applied[1].results.length,1);
            lostD1=true;
            throw Error('lost D1 reply');
          }};
          const outcome=await run({},{...h.env,DB:db});
          assert.ok(lostD1,'the observation batch must commit before its ACK is lost');
          assert.equal(outcome.outcome,'C_DETAIL_PAUSE_RECORDED');
        }
      }catch(error){adminFailure=error;}
      throw Error('lost Worker acknowledgement');
    },
  };
  const run=async(phase,changes={})=>{
    try{return await runCDetailPause({...ctx,phase,env:{...env,...changes}},scope);}
    finally{if(adminFailure)throw adminFailure;}
  };
  await assert.rejects(run('C_DETAIL_PAUSE_DISPATCH',{ROUND_C_DETAIL_ADMISSION_SHA256:'0'.repeat(64)}),/ADMISSION_DRIFT/);
  await assert.rejects(run('C_DETAIL_PAUSE_DISPATCH',{ORIGIN_FENCE_SHA256:'0'.repeat(64)}),/FENCE_DRIFT/);
  assert.deepEqual([calls,h.posts(),h.reads()],[0,posts,reads]);
  const plan=await run('C_PREPARE_DETAIL_PAUSE_DISPATCH');
  approval='Approved #348 C DETAIL PAUSE DISPATCH SHA-256: '+plan.approvalSha256;
  assert.equal((await run('C_DETAIL_PAUSE_DISPATCH')).status,'C_DETAIL_PAUSE_NEEDS_OBSERVATION');
  assert.equal((await run('C_DETAIL_PAUSE_DISPATCH')).status,'C_DETAIL_PAUSE_NEEDS_OBSERVATION');
  assert.equal(h.posts(),posts+1);
  assert.equal(calls,1);
  const pending=await run('C_PREPARE_DETAIL_PAUSE_OBSERVE');
  assert.equal(pending.status,'C_DETAIL_PAUSE_APPROVAL_PENDING');
  await h.db.prepare("UPDATE serial_pilot_release_c_detail_pause_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grant_digest=?")
    .bind(plan.approvalSha256).run();
  const observation=await run('C_PREPARE_DETAIL_PAUSE_OBSERVE');
  assert.notEqual(observation.approvalSha256,plan.approvalSha256);
  approval='Approved #348 C DETAIL PAUSE OBSERVE SHA-256: '+observation.approvalSha256;
  const recorded=await run('C_DETAIL_PAUSE_OBSERVE');
  assert.equal(lostD1,true);
  const result=await h.read('SELECT pause_digest FROM serial_pilot_release_c_detail_pause_results');
  assert.deepEqual(recorded,{status:'C_DETAIL_PAUSE_RECORDED',cJobSha256:hash(successorJobId),cDetailPauseSha256:result.pause_digest,
    cDetailStageIndex:1,itemCount:3,cDetailPlanSha256:admitted.planDigest});
  const [jobAfter,claimAfter,epochAfter]=await h.state();
  assert.deepEqual(jobAfter,beforeState[0]);
  assert.equal(claimAfter.operation_token,beforeState[1].operation_token);
  assert.deepEqual(epochAfter,beforeState[2]);
  assert.deepEqual(await h.pacing(),beforePacing);
  const after=h.reads();
  ctx.version='77774422-2222-4222-8222-222222222222';
  assert.deepEqual(await run('C_DETAIL_PAUSE_READ'),recorded);
  assert.deepEqual(await run('C_DETAIL_PAUSE_DISPATCH'),recorded);
  assert.deepEqual([h.posts(),h.reads(),calls,h.queue.length],[posts+1,after,2,0]);
  assert.equal(await h.read("SELECT 1 FROM stable_projection_writes WHERE entity_id='exp_c' AND projection='DETAIL'"),null);
});

for(const [parked,workerd,label] of [[true,true,'Workerd parked'],[false,false,'SQLite completed B']])
test('protected C DETAIL send '+label+' retains one exact first item after lost acknowledgements',async t=>{
  const {runCDetailSend}=await import('../scripts/prod-issue348-c-detail-send.mjs');
  const {dispatchReleaseCDetailLedger,readReleaseCDetailLedger,releaseCDetailLedgerWriterDigest}=require('../dist/sheets/release-c-detail-ledger.js');
  const {decodeLedgerCarrier}=require('../dist/sheets/atomic-expense-ledger-template.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const fence=parked?'af'.repeat(32):'e'.repeat(64);
  protectedCDailyFences.set(t,fence);
  if(!parked)protectedCAdoptionFixtures.add(t);
  const h=await setupCDetailLedger(t,{parked,workerd,detailAppend:!parked,seedLedgerGrant:false});
  const p=h.attached,hash=value=>createHash('sha256').update(value).digest('hex');
  const version=h.writer,writer=await releaseCDetailLedgerWriterDigest(email);
  const scope={round_id:round,spreadsheet_id:'book'},reads=h.reads(),posts=h.posts(),calls=[];
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',ISSUE348_ROUND_READ_ENABLED:'true'});
  const cJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  let approved,selection,grants=0,late=false,usage;
  const ctx={
    version,sha:'1'.repeat(40),databaseId:'mock-d1',backupCreatedAt:Date.now(),
    env:{ORIGIN_FINGERPRINT:p.incident_fingerprint,ROUND_ID_SHA256:hash(round),ROUND_C_DETAIL_PAUSE_SHA256:p.detail_pause_digest,
      ROUND_C_RAW_READY_SHA256:p.ready_digest,EXPECTED_WORKER_VERSION_SHA256:hash(version),ORIGIN_FENCE_SHA256:fence,
      ORIGIN_WRITER_SHA256:hash(email),PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'},
    d1:async(sql,values=[])=>{
      if(sql.includes('INSERT INTO'))grants++;
      const query=late?sql.replaceAll("strftime('%Y-%m','now','+7 hours')","strftime('%Y-%m','now','+7 hours','+1 month')"):sql;
      return (await h.db.prepare(query).bind(...values.map(String)).all()).results;
    },
    verifyProfile:async(id,flags)=>{
      assert.equal(id,version);assert.equal(flags.ISSUE348_ROUND_C_DETAIL_LEDGER_ENABLED,'true');
    },
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),cDetailLedgerWriterSha256:writer}),
    requireOwnerApproval:async line=>assert.equal(line,'Approved #348 C DETAIL send SHA-256: '+approved),
    preflightWrite:async()=>{},
    admin:async body=>{
      calls.push(body.stage);
      assert.equal(body.action,'RUN_SCOPED_STAGE');
      assert.equal(body.mode,'RUN');
      assert.equal(body.jobId,successorJobId);
      selection=body.selection;
      assert.deepEqual(selection,{roundId:round,cJobId:successorJobId,receiptDigest:p.receipt_digest,
        planDigest:p.plan_digest,pauseDigest:p.detail_pause_digest,operationToken:p.operation_token,leaseToken:p.lease_token,
        stageIndex:1,itemId:orderedSuccessorDetailIds[0],externalFenceDigest:fence,grantDigest:approved});
      const observe=overrides=>dispatchReleaseCDetailLedger(h.env,cJob,{...selection,...overrides});
      for(const bad of [{itemId:orderedSuccessorDetailIds[1]},{stageIndex:2},{planDigest:'a'.repeat(64)},
        {leaseToken:p.raw_lease_token},{externalFenceDigest:'7'.repeat(64)}])
        assert.deepEqual(await observe(bad),{outcome:'RECONCILE'});
      assert.equal(h.reads(),reads);
      assert.equal(h.posts(),posts);
      const budget=new InvocationBindingBudget({d1:50,queue:1});
      const env={...h.env,DB:budget.wrapD1(h.db)};
      assert.deepEqual(await dispatchReleaseCDetailLedger(env,cJob,selection),{outcome:'RECONCILE'});
      usage=budget.snapshot().used.d1;
      throw Error('synthetic Worker reply dropped after provider ACK loss');
    },
  };
  const run=(phase,override={})=>runCDetailSend({...ctx,phase,...override},scope);
  for(const field of ['ROUND_C_DETAIL_PAUSE_SHA256','ROUND_C_RAW_READY_SHA256'])
    await assert.rejects(run('C_PREPARE_DETAIL_SEND',{env:{...ctx.env,[field]:'1'.repeat(64)}}),/PIN_DRIFT/);
  await assert.rejects(run('C_PREPARE_DETAIL_SEND',{env:{...ctx.env,ORIGIN_FENCE_SHA256:'2'.repeat(64)}}),/FENCE_DRIFT/);
  late=true;
  assert.equal((await run('C_PREPARE_DETAIL_SEND')).status,'C_DETAIL_SEND_HISTORICAL_RECONCILE');
  late=false;
  const preview=await run('C_PREPARE_DETAIL_SEND');
  approved=preview.approvalSha256;
  assert.equal(preview.status,'C_DETAIL_SEND_PREPARED');
  assert.equal(grants,0);
  assert.equal(h.posts(),posts);
  await assert.rejects(run('C_DETAIL_SEND',{backupCreatedAt:Date.now()-3600001}),/BACKUP_EXPIRED/);
  const sent=await run('C_DETAIL_SEND');
  assert.ok(usage<=49,'the typed stage reserves one D1 lookup');
  t.diagnostic('C first DETAIL send protected D1 '+usage);
  assert.equal(sent.status,'C_DETAIL_SEND_NEEDS_PROOF');
  assert.equal(h.posts(),posts+1);
  const d=await assertCDetailLedgerRetained(h,true);
  const original=await h.read('SELECT * FROM serial_pilot_release_c_detail_ledger_spent');
  assert.equal(sent.cDetailRequestSha256,d.ledger_request_digest);
  const payload=h.detailGrid.formula[original.ledger_target_row-1][25];
  const marker=decodeLedgerCarrier(payload);
  assert.equal(marker.writeMarker,original.ledger_marker);
  assert.equal(marker.itemId,orderedSuccessorDetailIds[0]);
  assert.equal(marker.expenseId,p.c_expense_id);
  assert.equal(original.ledger_write_mode,parked?'REPLACE':'APPEND');
  const after=h.reads();
  assert.deepEqual(await dispatchReleaseCDetailLedger(h.env,cJob,selection),{outcome:'RECONCILE'});
  h.env.CF_VERSION_METADATA={id:h.replacement};
  late=true;
  assert.deepEqual(await run('C_DETAIL_SEND_READ',{version:h.replacement}),sent);
  assert.deepEqual(await run('C_DETAIL_SEND'),sent);
  assert.deepEqual(await readReleaseCDetailLedger(h.env,selection,h.replacement),{
    outcome:'C_DETAIL_LEDGER_HISTORY',requestDigest:d.ledger_request_digest,evidence:'DISPATCH_RECORDED'});
  assert.deepEqual(calls,['C_DETAIL_SEND']);
  assert.equal(grants,1);
  assert.equal(h.reads(),after);
  assert.equal(h.posts(),posts+1);
  assert.ok(!JSON.stringify(sent).includes(p.first_item_id));
});

for(const [parked,workerd] of [[true,true],[false,true]])test('protected 0111 C DETAIL proves one spent row after ACK loss '+(parked?'parked':'completed multiple'),async t=>{
  const {runCDetailProof}=await import('../scripts/prod-issue348-c-detail-proof.mjs');
  const {releaseCDetailProofReaderDigest,observeReleaseCDetailProof,readReleaseCDetailProof}=require('../dist/sheets/release-c-detail-proof.js');
  const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
  const fence=parked?'af'.repeat(32):'e'.repeat(64);
  protectedCDailyFences.set(t,fence);
  if(!parked)protectedCAdoptionFixtures.add(t);
  const h=await setupCDetailProof(t,{parked,workerd,items:successorDetailItems,seedProofGrant:false});
  const p=await h.read('SELECT * FROM serial_pilot_release_c_detail_ledger_spent'),posts=h.posts();
  assert.equal(p.stage_index,1);
  assert.equal(p.first_item_id,orderedSuccessorDetailIds[0]);
  assert.ok(JSON.parse(p.plan_json).length>1);
  const version=h.proofWorker,sha=value=>createHash('sha256').update(value).digest('hex');
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',ISSUE348_ROUND_C_DETAIL_PROOF_ENABLED:'true',
    ISSUE348_ROUND_READ_ENABLED:'true',CF_VERSION_METADATA:{id:version}});
  const scope={round_id:round,spreadsheet_id:'book'},job={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  let approval,selection,applied,commits=0,requests=0;
  const db={prepare:h.db.prepare.bind(h.db),batch:async items=>{
    const result=await h.db.batch(items);
    if(result.some(row=>row.results[0]?.proof_digest)){
      commits++;
      throw Error('synthetic lost D1 acknowledgement');
    }
    return result;
  }};
  const ctx={sha:'1'.repeat(40),databaseId:'synthetic',version,backupCreatedAt:Date.now(),
    env:{ORIGIN_FINGERPRINT:p.incident_fingerprint,ORIGIN_FENCE_SHA256:fence,ROUND_C_DETAIL_REQUEST_SHA256:p.ledger_request_digest,
      ROUND_C_DETAIL_STAGE_INDEX:'1',ORIGIN_WRITER_SHA256:sha(email),EXPECTED_WORKER_VERSION_SHA256:sha(version),ROUND_ID_SHA256:sha(round)},
    d1:async(sql,args=[])=>(await h.db.prepare(sql).bind(...args.map(String)).all()).results,
    verifyProfile:async()=>{},preflightWrite:async()=>{},requireOwnerApproval:async phrase=>assert.equal(phrase,'Approved #348 C DETAIL proof SHA-256: '+approval),
    getScope:async()=>({workbookSha256:sha('book'),writerSha256:sha(email),cDetailProofReaderSha256:await releaseCDetailProofReaderDigest(email)}),
    admin:async request=>{
      requests++;
      assert.equal(request.stage,'C_DETAIL_PROOF');
      assert.equal(request.mode,'OBSERVE');
      selection=request.selection;
      const baseline=h.reads();
      for(const mismatch of [{stageIndex:2},{externalFenceDigest:'a4'.repeat(32)},{requestDigest:'ef'.repeat(32)}])
        assert.deepEqual(await observeReleaseCDetailProof(h.env,job,{...selection,...mismatch}),{outcome:'RECONCILE'});
      assert.equal(h.reads(),baseline);
      const budget=new InvocationBindingBudget({d1:50,queue:1});
      applied=await observeReleaseCDetailProof({...h.env,DB:budget.wrapD1(db)},job,selection);
      t.diagnostic('protected 0111 D1 '+budget.snapshot().used.d1);
      assert.equal(applied.outcome,'C_DETAIL_VERIFIED');
      throw Error('synthetic transport reply lost');
    }};
  const run=phase=>runCDetailProof({...ctx,phase},scope);
  assert.equal((await run('C_PREPARE_DETAIL_PROOF')).status,'C_DETAIL_PROOF_WRITER_PENDING');
  await h.revokeLedger();
  const plan=await run('C_PREPARE_DETAIL_PROOF');
  assert.equal(plan.status,'C_DETAIL_PROOF_PREPARED');
  approval=plan.approvalSha256;
  const result=await run('C_OBSERVE_DETAIL_PROOF');
  assert.equal(requests,1);
  assert.equal(commits,1);
  assert.equal(result.cDetailProofSha256,applied.proofDigest);
  await assertCDetailProved({...h,spent:p},applied);
  const reads=h.reads();
  await h.db.prepare(`UPDATE serial_pilot_release_c_detail_proof_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE grant_digest=?`).bind(approval).run();
  h.env.CF_VERSION_METADATA={id:h.replacement};
  h.env.ISSUE348_ROUND_C_DETAIL_PROOF_ENABLED='false';
  assert.equal((await readReleaseCDetailProof(h.env,selection,h.replacement)).proofDigest,applied.proofDigest);
  assert.deepEqual(await run('C_DETAIL_PROOF_READ'),result);
  assert.deepEqual(await run('C_OBSERVE_DETAIL_PROOF'),result);
  assert.equal(h.reads(),reads);
  assert.equal(h.posts(),posts);
  assert.equal(requests,1);
});

for(const workerd of [false,true])test('protected C DETAIL READY sends once and recovers both lost replies '+(workerd?'Workerd':'SQLite'),async t=>{
  const {runCDetailReady}=await import('../scripts/prod-issue348-c-detail-ready.mjs');
  const {transitionReleaseCDetailReady,releaseCDetailReadyReaderDigest}=require('../dist/sheets/release-c-detail-ready.js');
  const fence='af'.repeat(32),hash=value=>createHash('sha256').update(value).digest('hex');
  protectedCDailyFences.set(t,fence);
  const h=await setupCDetailProof(t,{workerd,parked:true,items:successorDetailItems});
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production'});
  const proof=await h.runProof();
  await assertCDetailProved(h,proof);
  const p=await h.read('SELECT incident_fingerprint FROM serial_pilot_release_c_detail_proof_positive');
  const version='78884422-2222-4222-8222-222222222222',posts=h.posts(),reads=h.reads();
  const beforeState=await h.state(),beforePacing=await h.pacing();
  const {stableNoticeTimestamp}=require('../dist/sheets/stable-edit-notice.js');
  if(workerd){
    if(stableNoticeTimestamp()===h.attached.detail_pause_stamp)await new Promise(resolve=>setTimeout(resolve,1050-Date.now()%1000));
  }else{
    const clock=new DatabaseSync(':memory:');
    t.after(()=>clock.close());
    const following=new Date(Date.parse((await h.read("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now') AS now")).now)+1000).toISOString();
    t.mock.method(Date,'now',()=>Date.parse(following));
    h.sql.function('strftime',{varargs:true},(...args)=>clock.prepare(
      `SELECT strftime(${args.map(()=>'?').join(',')}) AS value`).get(...args.map(value=>value==='now'?following:value)).value);
    h.setFinalNoticeClock((await h.read("SELECT strftime('%Y-%m-%d %H:%M:%S','now','+7 hours') AS stamp")).stamp);
  }
  h.configureClose({stage:'C_DETAIL_READY'});
  Object.assign(h.env,{APP_ENV:'production',RUNTIME_MODE:'production',CF_VERSION_METADATA:{id:version},ISSUE348_ROUND_C_DETAIL_READY_ENABLED:'true'});
  const jobC={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:'exp_c',entityVersion:1,traceId:'trace-c'};
  const env={ORIGIN_FINGERPRINT:p.incident_fingerprint,ROUND_ID_SHA256:hash(round),ORIGIN_FENCE_SHA256:fence,
    ORIGIN_WRITER_SHA256:hash(email),ROUND_C_DETAIL_PROOF_SHA256:proof.proofDigest,
    EXPECTED_WORKER_VERSION_SHA256:hash(version),PRODUCTION_CHANGE:'123',DEPLOY_RUN_ID:'456',BACKUP_RUN_ID:'789'};
  const scope={round_id:round,spreadsheet_id:'book'};
  let approval,calls=0,adminFailure,lostD1=false;
  const ctx={env,version,sha:'a'.repeat(40),databaseId:'synthetic',backupCreatedAt:Date.now(),
    d1:async(sql,params=[])=>{
      const reply=await h.db.prepare(sql).bind(...params.map(String)).all();
      assert.equal(reply.success,true);
      return reply.results;
    },
    verifyProfile:async(version,flags)=>assert.equal(flags.ISSUE348_ROUND_C_DETAIL_READY_ENABLED,'true'),
    getScope:async()=>({workbookSha256:hash('book'),writerSha256:hash(email),
      cDetailReadyDispatchReaderSha256:await releaseCDetailReadyReaderDigest(email,'DISPATCH'),
      cDetailReadyObserveReaderSha256:await releaseCDetailReadyReaderDigest(email,'OBSERVE')}),
    requireOwnerApproval:async value=>assert.equal(value,approval),preflightWrite:async()=>{},
    admin:async({action,stage,mode,jobId,selection})=>{
      try{
        assert.deepEqual([action,stage,jobId],['RUN_SCOPED_STAGE','C_DETAIL_READY',successorJobId]);
        assert.equal(selection.stageIndex,1);
        assert.equal(selection.itemId,orderedSuccessorDetailIds[0]);
        assert.equal(selection.planDigest,h.attached.plan_digest);
        assert.equal(selection.proofDigest,proof.proofDigest);
        calls++;
        const run=(changes={},env=h.env)=>transitionReleaseCDetailReady(env,jobC,{...selection,...changes},mode);
        const before=h.reads();
        if(mode==='DISPATCH'){
          for(const change of [{stageIndex:2},{itemId:orderedSuccessorDetailIds[1]},
            {proofDigest:'0'.repeat(64)},{planDigest:'0'.repeat(64)},{receiptDigest:'0'.repeat(64)},{operationToken:worker},{leaseToken:worker},
            {externalFenceDigest:'0'.repeat(64)},{grantDigest:'0'.repeat(64)}]){
            assert.deepEqual(await run(change),{outcome:'RECONCILE'});
          }
        }
        assert.deepEqual(await run({},{...h.env,ISSUE348_ROUND_C_DETAIL_READY_ENABLED:undefined}),{outcome:'RECONCILE'});
        assert.equal(h.reads(),before);
        if(mode==='DISPATCH'){
          const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
          const quota=new InvocationBindingBudget({d1:50,queue:1});
          assert.deepEqual(await run({},{...h.env,DB:quota.wrapD1(h.db)}),{outcome:'RECONCILE'});
          t.diagnostic('0112 dispatch D1 '+quota.snapshot().used.d1);
          assert.ok(quota.snapshot().used.d1<50);
          assert.equal(h.posts(),posts+1,'single dispatch, D1 calls '+quota.snapshot().used.d1);
          assert.deepEqual(await run(),{outcome:'RECONCILE'});
        }else{
          const db={prepare:sql=>h.db.prepare(sql),batch:async statements=>{
            const applied=await h.db.batch(statements);
            if(statements.length!==3||!applied.at(-1).results?.[0]?.ready_digest)return applied;
            assert.equal(applied.at(-1).results.length,1);
            lostD1=true;
            throw Error('lost D1 reply');
          }};
          const {InvocationBindingBudget}=require('../dist/sheets/invocation-binding-budget.js');
          const quota=new InvocationBindingBudget({d1:50,queue:1});
          const outcome=await run({},{...h.env,DB:quota.wrapD1(db)});
          t.diagnostic('0112 observation D1 '+quota.snapshot().used.d1);
          assert.ok(quota.snapshot().used.d1<50);
          assert.ok(lostD1,'the observation batch must commit before its ACK is lost');
          assert.equal(outcome.outcome,'C_DETAIL_READY_RECORDED');
        }
      }catch(error){adminFailure=error;}
      throw Error('lost Worker acknowledgement');
    },
  };
  const run=async(phase,changes={})=>{
    try{return await runCDetailReady({...ctx,phase,env:{...env,...changes}},scope);}
    finally{if(adminFailure)throw adminFailure;}
  };
  await assert.rejects(run('C_DETAIL_READY_DISPATCH',{ROUND_C_DETAIL_PROOF_SHA256:'0'.repeat(64)}),/PROOF_DRIFT/);
  await assert.rejects(run('C_DETAIL_READY_DISPATCH',{ORIGIN_FENCE_SHA256:'0'.repeat(64)}),/FENCE_DRIFT/);
  assert.deepEqual([calls,h.posts(),h.reads()],[0,posts,reads]);
  await assert.rejects(run('C_PREPARE_DETAIL_READY_DISPATCH'),/ORIGIN_REQUIRED/);
  await h.revokeProof();
  const plan=await run('C_PREPARE_DETAIL_READY_DISPATCH');
  approval='Approved #348 C DETAIL READY DISPATCH SHA-256: '+plan.approvalSha256;
  assert.equal((await run('C_DETAIL_READY_DISPATCH')).status,'C_DETAIL_READY_NEEDS_OBSERVATION');
  assert.equal((await run('C_DETAIL_READY_DISPATCH')).status,'C_DETAIL_READY_NEEDS_OBSERVATION');
  assert.equal(h.posts(),posts+1);
  assert.equal(calls,1);
  const pending=await run('C_PREPARE_DETAIL_READY_OBSERVE');
  assert.equal(pending.status,'C_DETAIL_READY_APPROVAL_PENDING');
  await h.db.prepare("UPDATE serial_pilot_release_c_detail_ready_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grant_digest=?")
    .bind(plan.approvalSha256).run();
  const observation=await run('C_PREPARE_DETAIL_READY_OBSERVE');
  assert.notEqual(observation.approvalSha256,plan.approvalSha256);
  approval='Approved #348 C DETAIL READY OBSERVE SHA-256: '+observation.approvalSha256;
  const recorded=await run('C_DETAIL_READY_OBSERVE').catch(async error=>{
    const row=await h.read(`SELECT (SELECT count(*) FROM serial_pilot_release_c_detail_ready_grants) AS granted,
      (SELECT count(*) FROM serial_pilot_release_c_detail_ready_results) AS sealed,
      (SELECT count(*) FROM serial_pilot_release_c_detail_ready_positive) AS retained`);
    t.diagnostic(JSON.stringify({calls,lostD1,...row}));
    throw error;
  });
  assert.equal(lostD1,true);
  const result=await h.read('SELECT ready_digest FROM serial_pilot_release_c_detail_ready_results');
  assert.deepEqual(recorded,{status:'C_DETAIL_READY_RECORDED',cJobSha256:hash(successorJobId),cDetailReadySha256:result.ready_digest,
    cDetailStageIndex:1,cDetailPlanSha256:h.attached.plan_digest});
  const [jobAfter,claimAfter,epochAfter]=await h.state();
  assert.deepEqual(jobAfter,beforeState[0]);
  assert.equal(claimAfter.operation_token,beforeState[1].operation_token);
  assert.deepEqual(epochAfter,beforeState[2]);
  assert.deepEqual(await h.pacing(),beforePacing);
  const after=h.reads();
  ctx.version='77774422-2222-4222-8222-222222222222';
  assert.deepEqual(await run('C_DETAIL_READY_READ'),recorded);
  assert.deepEqual(await run('C_DETAIL_READY_DISPATCH'),recorded);
  assert.deepEqual([h.posts(),h.reads(),calls,h.queue.length],[posts+1,after,2,0]);
  const ready=require('../dist/sheets/release-c-detail-ready.js');
  const row=await h.read('SELECT * FROM serial_pilot_release_c_detail_ready_positive');
  const past=await ready.loadCDetailReadyOrigin(h.db,'book',row,false);
  assert.ok(past);
  assert.equal((await h.read(past.sql,...past.args))?.ok,1);
  const active=await ready.loadCDetailReadyOrigin(h.db,'book',row,true);
  assert.ok(active);
  t.diagnostic('0112 live origin bindings '+active.args.length);
  assert.ok(active.args.length<=83);
  assert.equal(await h.read(active.sql,...active.args),null);
  await h.db.prepare("UPDATE serial_pilot_release_c_detail_ready_grants SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE grant_digest=?")
    .bind(observation.approvalSha256).run();
  assert.equal((await h.read(active.sql,...active.args)).ok,1);
  assert.equal(await ready.loadCDetailReadyOrigin(h.db,'book',{...row,detail_ready_dispatch_fence:'f0'.repeat(32)},true),null);
});
