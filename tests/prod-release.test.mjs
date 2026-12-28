// #299: Production migrate / deploy / rollback_worker. Every refusal must
// happen before a write, and output must carry no ids or Production numbers.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {runOperation,varChanges,fingerprintOf,heldRawStateSql,ReleaseStop,DB,WORKER,BUCKET} from '../scripts/prod-release.mjs';
import {localMigrations,sha256Hex} from '../scripts/prod-ops-snapshot.mjs';
import {HISTORICAL_DAILY_PIN,parseProbeEvidence,settlementDigest} from '../scripts/prod-historical-daily-probe.mjs';

const SHA='fdb3cc24e9e440a4bdcaa6842aed5984f56f96c6',S=SHA.slice(0,7);
const V0='d0000000-0000-4000-8000-000000000000',V1='e1111111-1111-4111-8111-111111111111',V2='f2222222-2222-4222-8222-222222222222';
const LOCAL=['0001_init.sql','0023_stable_recovery_admission.sql','0024_next.sql','0061_last.sql'];
const CONFIG={name:WORKER,vars:{APP_ENV:'production',FLAG_A_ENABLED:'false'}};

/** A fake wrangler + Cloudflare API with Production-like state. */
function world({local=LOCAL,claims=[],ledger=LOCAL.slice(0,2),live=V0,liveVars={APP_ENV:'production',FLAG_A_ENABLED:'false'},settingsVars=liveVars,
  historicalState={guards:3,held_daily:1,claims:1,epochs:0,processing:0,owner_ops:0,audits:0},
  pilotState={guards:3,held_daily:1,claims:1,epochs:0,processing:0,owner_ops:0,audits:1,handoffs:0},
  pilotRows,bridgeRows,heldRawRows,heldRaw429Rows=[],inspectReply={},bridgeReply={},extraBindings=[],fail={}}={}){
  const calls=[],r2=new Map(),w={ledger:[...ledger],live,calls,r2,lines:[],sleeps:[],statusFailures:fail.statusFailures??0,deployed:false};
  w.run=(args,opts)=>{
    calls.push(args.join(' '));
    const [a,b]=args;
    if(a==='d1'&&b==='execute'&&args.at(-1).includes('held_raw_lineage')){
      const results=args.at(-1).includes('STABLE_NOTICE_READ:HTTP_429')?heldRaw429Rows:heldRawRows??[heldRawEvidence];
      return JSON.stringify([{success:true,results}]);
    }
    if(a==='d1'&&b==='execute'&&args.at(-1).includes('AS bridge_root'))return JSON.stringify([{success:true,results:bridgeRows??[eligibleBridgeState]}]);
    if(a==='d1'&&b==='execute'&&args.at(-1).includes('AS handoffs'))return JSON.stringify([{success:true,results:pilotRows??[pilotState]}]);
    if(a==='d1'&&b==='execute'&&args.at(-1).includes('AS guards'))return JSON.stringify([{success:true,results:[historicalState]}]);
    if(a==='d1'&&b==='execute'&&args.at(-1).includes('stable_workbook_claims')){if(fail.claim)throw Error('x');return JSON.stringify([{success:true,results:claims}]);}
    if(a==='d1'&&b==='execute'){if(fail.ledger)throw Error('x');return JSON.stringify([{success:true,results:w.ledger.map(migration=>({migration}))}]);}
    if(a==='d1'&&b==='migrations'){assert.equal(opts?.input,'y\n');const pending=local.filter(n=>!w.ledger.includes(n));for(const n of pending.slice(0,fail.applyAfter??pending.length))w.ledger.push(n);if(fail.apply)throw Error('x');return 'private wrangler output '+V1;}
    if(a==='deployments'){if(fail.status)throw Error('x');if(w.deployed&&w.statusFailures>0){w.statusFailures--;throw Error('x');}return JSON.stringify({versions:fail.split?[{version_id:w.live,percentage:90},{version_id:V2,percentage:10}]:[{version_id:w.live,percentage:100}]});}
    if(a==='deploy'&&b==='--dry-run'){if(fail.dryRun)throw Error('x');if(fail.moveAfterDryRun)w.live=V2;return '';}
    if(a==='deploy'){w.deployed=true;if(!fail.deployNoChange)w.live=fail.unrelatedDeploy?V2:V1;if(!fail.bindingReadback)for(const [i,arg] of args.entries())if(arg==='--var'){const [name,value]=args[i+1].split(':');liveVars[name]=value;}if(fail.deploy)throw Error('x');return fail.missingVersion?'https://private.example':`https://private.example\nCurrent Version ID: ${V1}\n`;}
    if(a==='rollback'){w.deployed=true;if(!fail.rollbackNoChange)w.live=args[1];if(fail.rollback)throw Error('x');return '';}
    if(a==='r2'){const key=args[3],file=args.find(x=>x.startsWith('--file=')).slice(7);
      if(args[2]==='put'){if(fail.r2Put)throw Error('x');r2.set(key,readFileSync(file,'utf8'));return '';}
      if(args[2]==='get'){if(!r2.has(key))throw Error('missing');writeFileSync(file,r2.get(key));return '';}}
    throw Error('unexpected call '+args.join(' '));
  };
  w.api=async path=>{
    if(fail.api)return{success:false};
    const base=`/workers/scripts/${WORKER}`;
    const bindings=vars=>[...Object.entries(vars).map(([name,text])=>({type:'plain_text',name,text})),{type:'secret_text',name:'GOOGLE_PRIVATE_KEY_BASE64'},...extraBindings];
    if(path===`${base}/deployments`)return {success:true,result:{deployments:[{versions:[{version_id:w.live,percentage:100}]}]}};
    if(path===`${base}/versions/${w.live}`)return {success:true,result:{id:fail.immutableId??w.live,resources:{bindings:bindings(liveVars)}}};
    assert.equal(path,`${base}/settings`);
    return{success:true,result:{bindings:bindings(settingsVars)}};
  };
  w.inspectCalls=[];
  w.send=async (url,options)=>{
    const path=new URL(url).pathname;
    if(path.endsWith('/deployments')){
      assert.equal(options.method,'GET');
      return Response.json(await w.api(`/workers/scripts/${WORKER}/deployments`));
    }
    const evidence=parseProbeEvidence(historicalEvidence);
    if(path==='/admin/stable-sync/normal-pilot-readback'){
      assert.equal(options.method,'POST');
      assert.equal(options.headers['x-malipang-expected-worker-version'],w.live);
      assert.equal(options.headers.Authorization,'Bearer admin-test-only');
      assert.deepEqual(JSON.parse(options.body),{action:'FULL_READBACK',historicalReceipt:evidence.receipt,
       preimageDigest:evidence.preimageDigest,externalWritersFenced:true,ownerSupervising:true});
      w.inspectCalls.push('FULL_READBACK');
      return Response.json({ok:true,outcome:'MATCHED_ALL',servedVersion:w.live,...bridgeReply});
    }
    assert.equal(path,'/admin/stable-sync/exact-daily-settlement');
    assert.equal(options.method,'POST');
    assert.equal(options.headers['x-malipang-expected-worker-version'],w.live);
    assert.equal(options.headers.authorization,'Bearer admin-test-only');
    const request=JSON.parse(options.body);
    assert.deepEqual(request,{fingerprint:evidence.receipt.incidentFingerprint,action:'INSPECT_HISTORICAL'});
    w.inspectCalls.push(request.action);
    return Response.json({ok:true,outcome:'INSPECTED',servedVersion:w.live,projectionState:'VERIFIED',
     fingerprint:evidence.receipt.incidentFingerprint,historicalReceiptDigest:evidence.pin,
     preimageDigest:evidence.preimageDigest,historicalSettlementDigest:settlementDigest(evidence),...inspectReply});
  };
  w.go=(op,confirmation,extra={})=>runOperation(op,{run:w.run,api:w.api,send:extra.send??w.send,sleep:async ms=>{w.sleeps.push(ms);},local,config:extra.config??CONFIG,verifyBackup:extra.verifyBackup,env:{EXPECTED_SHA:SHA,CONFIRMATION:confirmation,GITHUB_RUN_ID:'44300000001',GITHUB_RUN_ATTEMPT:extra.attempt??'1',...extra.env},say:l=>w.lines.push(l)});
  w.text=()=>w.lines.join('\n');
  w.writes=()=>calls.filter(c=>/^(d1 migrations|deploy$|rollback|r2 object put)/.test(c));
  return w;
}
// Deploy and rollback start with every migration applied.
const dw=(o={})=>world({ledger:LOCAL,...o});
const historicalEvidence=JSON.stringify({receipt:{incidentFingerprint:'1'.repeat(64),archiveIdentityDigest:'2'.repeat(64),
 archiveGridDigest:'3'.repeat(64),approvedDeltaDigest:'4'.repeat(64),liveGridDigest:'5'.repeat(64)},preimageDigest:'6'.repeat(64)});
const historicalOpts={env:{HISTORICAL_DAILY_PROBE:'true',MALIPANG_HISTORICAL_DAILY_PROBE:historicalEvidence}};

const settleLedger=[...LOCAL.slice(0,-1),'0068_issue296_historical_daily_audit.sql'];
const settleConfig={...CONFIG,vars:{...CONFIG.vars,STABLE_RECOVERY_GATE_ENABLED:'false',MONTHLY_REPORT_OPERATOR_ENABLED:'true'}};
const settlePin='EXACT_DAILY_HISTORICAL_SETTLEMENT_SHA256';
const settleChanges=[settlePin,'EXACT_DAILY_SETTLEMENT_ENABLED','MONTHLY_REPORT_OPERATOR_ENABLED','STABLE_RECOVERY_GATE_ENABLED'].join(',');
const settleOptions={config:settleConfig,verifyBackup:async()=>Date.now(),env:{HISTORICAL_DAILY_SETTLEMENT:'true',
 MALIPANG_HISTORICAL_DAILY_PROBE:historicalEvidence,EXPECTED_WORKER_VERSION_SHA256:sha256Hex(V0),BACKUP_RUN_ID:'1234',GITHUB_TOKEN:'fixture'}};
const settlementWorld=(extra={})=>world({local:settleLedger,ledger:settleLedger,
 liveVars:{...settleConfig.vars,[HISTORICAL_DAILY_PIN]:parseProbeEvidence(historicalEvidence).pin},...extra});

const pilotChanges='CONTINUOUS_NORMAL_EXPENSE_RECOVERY_ENABLED,CONTINUOUS_NORMAL_QUEUE_PILOT_ENABLED';
const pilotConfirmation=`DEPLOY ${S} CHANGES ${pilotChanges}`;
const pilotConfig={...settleConfig,vars:{...settleConfig.vars,SHEETS_SYNC_ENABLED:'true',STABLE_PHASE1_ENABLED:'true',
 STABLE_SHEETS_PACING_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',
 CONTINUOUS_DAILY_SHEET:'รายวันต่อเนื่อง_แบบร่าง'}};
const pilotOptions={...settleOptions,config:pilotConfig,env:{...settleOptions.env,HISTORICAL_DAILY_SETTLEMENT:'false',HISTORICAL_DAILY_PILOT:'true',
 GITHUB_SHA:SHA,GITHUB_REF:'refs/heads/main',CLOUDFLARE_ACCOUNT_ID:'fixture',CLOUDFLARE_API_TOKEN:'fixture',
 MALIPANG_WORKER_URL:'https://worker.example.test',MALIPANG_ADMIN_TOKEN:'admin-test-only'}};
const pilotBaseVars=()=>{const e=parseProbeEvidence(historicalEvidence);return {...pilotConfig.vars,[HISTORICAL_DAILY_PIN]:e.pin,
 [settlePin]:settlementDigest(e),EXACT_DAILY_SETTLEMENT_ENABLED:'true',STABLE_RECOVERY_GATE_ENABLED:'true',
 MONTHLY_REPORT_OPERATOR_ENABLED:'false'};};
const pilotWorld=(extra={})=>settlementWorld({liveVars:pilotBaseVars(),...extra});
const eligiblePilotState={guards:3,held_daily:1,claims:1,epochs:0,processing:0,owner_ops:0,audits:1,handoffs:0};

const bridgeBinding='HISTORICAL_SERIAL_ROOT_WORKER_VERSION';
const bridgeConfirmation=`DEPLOY ${S} CHANGES ${bridgeBinding}`;
const bridgeOptions={...pilotOptions,env:{...pilotOptions.env,HISTORICAL_DAILY_PILOT:'false',
 HISTORICAL_DAILY_SERIAL_BRIDGE:'true',HISTORICAL_BRIDGE_OWNER_AND_FENCE:'true'}};
const bridgeBaseVars=()=>({...pilotBaseVars(),CONTINUOUS_NORMAL_EXPENSE_RECOVERY_ENABLED:'false',
 CONTINUOUS_NORMAL_QUEUE_PILOT_ENABLED:'true'});
const bridgeWorld=(extra={})=>settlementWorld({liveVars:bridgeBaseVars(),...extra});
const eligibleBridgeState={guards:3,held_daily:0,claims:0,epochs:0,processing:0,owner_ops:0,audits:1,
 bridge_root:1,bridge_children:0,bridge_writes:0};

test('historical serial bridge preserves the completed pilot and binds only its immutable prior Worker',async()=>{
 const w=bridgeWorld(),evidence=parseProbeEvidence(historicalEvidence);
 assert.equal(await w.go('preflight',`PREFLIGHT ${S}`,bridgeOptions),0,w.text());
 assert.equal(await w.go('deploy',bridgeConfirmation,bridgeOptions),0,w.text());
 assert.deepEqual(w.inspectCalls,['FULL_READBACK','FULL_READBACK']);
 assert.match(w.text(),new RegExp(`config_changes: ${bridgeBinding}\n`));
 assert.match(w.text(),/historical_serial_bridge_bindings: MATCH/);
 const deploy=w.calls.find(c=>c.startsWith('deploy --var'));
 assert.ok(deploy.includes(`--var ${bridgeBinding}:${V0}`));
 assert.ok(deploy.includes(`--var ${HISTORICAL_DAILY_PIN}:${evidence.pin}`));
 assert.ok(deploy.includes(`--var ${settlePin}:${settlementDigest(evidence)}`));
 assert.deepEqual(JSON.parse(w.r2.get(`${BUCKET}/release-versions/44300000001.json`)),{sha:SHA,prior:V0,deployed:V1});
 for(const privateValue of [V0,V1,evidence.pin,evidence.preimageDigest,evidence.receipt.incidentFingerprint,
  settlementDigest(evidence),'admin-test-only'])assert.ok(!w.text().includes(privateValue));
});

test('historical serial bridge refuses unsupported phase, stale data or the wrong Worker before deployment',async()=>{
 const badState=Object.entries({held_daily:1,claims:1,epochs:1,processing:1,owner_ops:1,audits:0,
   bridge_root:2,bridge_children:1,bridge_writes:1,guards:'3'}).map(([name,value])=>
    [{bridgeRows:[{...eligibleBridgeState,[name]:value}]},bridgeOptions,'HISTORICAL_SERIAL_BRIDGE_STATE_UNVERIFIED']);
 for(const [overrides,opts,code] of [
  ...badState,
  [{live:V2},bridgeOptions,'HISTORICAL_SERIAL_BRIDGE_WORKER_CHANGED'],
  [{fail:{immutableId:V2}},bridgeOptions,'LIVE_SETTINGS_UNREADABLE'],
  [{liveVars:{...bridgeBaseVars(),[bridgeBinding]:V0}},bridgeOptions,'HISTORICAL_SERIAL_BRIDGE_CONFIG_DRIFT'],
  [{extraBindings:[{name:bridgeBinding,type:'secret_text'}]},bridgeOptions,'HISTORICAL_SERIAL_BRIDGE_CONFIG_DRIFT'],
  [{},{...bridgeOptions,config:{...pilotConfig,vars:{...pilotConfig.vars,[bridgeBinding]:V2}}},'HISTORICAL_SERIAL_BRIDGE_CONFIG_DRIFT'],
  [{liveVars:{...bridgeBaseVars(),[settlePin]:'f'.repeat(64)}},bridgeOptions,'HISTORICAL_SERIAL_BRIDGE_CONFIG_DRIFT'],
  [{liveVars:{...bridgeBaseVars(),CONTINUOUS_NORMAL_QUEUE_PILOT_ENABLED:'false'}},bridgeOptions,'HISTORICAL_SERIAL_BRIDGE_CONFIG_DRIFT'],
  [{ledger:settleLedger.slice(0,-1)},bridgeOptions,'HISTORICAL_SERIAL_BRIDGE_LEDGER_MISMATCH'],
  [{bridgeReply:{servedVersion:V2,private:'opaque-proof-fixture'}},bridgeOptions,'HISTORICAL_SERIAL_BRIDGE_EVIDENCE_UNVERIFIED'],
  [{bridgeReply:{outcome:'UNVERIFIED'}},bridgeOptions,'HISTORICAL_SERIAL_BRIDGE_EVIDENCE_UNVERIFIED'],
  [{},{...bridgeOptions,verifyBackup:async()=>Date.now()-3600001},'HISTORICAL_SERIAL_BRIDGE_BACKUP_UNVERIFIED'],
  [{},{...bridgeOptions,env:{...bridgeOptions.env,HISTORICAL_BRIDGE_OWNER_AND_FENCE:'false'}},'HISTORICAL_SERIAL_BRIDGE_MODE_INVALID'],
  [{},{...bridgeOptions,env:{...bridgeOptions.env,GITHUB_REF:'refs/heads/legacy'}},'HISTORICAL_SERIAL_BRIDGE_MODE_INVALID'],
 ]){
  const w=bridgeWorld(overrides);
  assert.equal(await w.go('deploy',bridgeConfirmation,opts),1,w.text());
  assert.match(w.text(),new RegExp(code));
  assert.ok(!w.deployed);
  assert.doesNotMatch(w.text(),/opaque-proof-fixture/);
 }
 const legacy=bridgeWorld();
 assert.equal(await legacy.go('migrate',`MIGRATE ${S} FROM 0067 TO 0068`,bridgeOptions),1);
 assert.deepEqual(legacy.calls,[]);
});

test('historical serial bridge keeps rollback unarmed after an unproven deployment',async()=>{
 const w=bridgeWorld({fail:{unrelatedDeploy:true}});
 assert.equal(await w.go('deploy',bridgeConfirmation,bridgeOptions),1,w.text());
 assert.match(w.text(),/HISTORICAL_SERIAL_BRIDGE_DEPLOY_IDENTITY_UNVERIFIED/);
 assert.deepEqual(JSON.parse(w.r2.get(`${BUCKET}/release-versions/44300000001.json`)),{sha:SHA,prior:V0,deployed:null});
});

test('historical serial bridge rechecks idle state after the provider proof',async()=>{
 for(const op of ['preflight','deploy']){
  const w=bridgeWorld(),run=w.run;
  w.run=(args,options)=>{
   if(w.inspectCalls.length&&args.at(-1).includes('AS bridge_root'))
    return JSON.stringify([{success:true,results:[{...eligibleBridgeState,bridge_writes:1}]}]);
   return run(args,options);
  };
  const confirmation=op==='preflight'?`PREFLIGHT ${S}`:bridgeConfirmation;
  assert.equal(await w.go(op,confirmation,bridgeOptions),1,w.text());
  assert.match(w.text(),/HISTORICAL_SERIAL_BRIDGE_STATE_UNVERIFIED/);
  assert.equal(w.deployed,false);
  assert.deepEqual(w.inspectCalls,['FULL_READBACK']);
 }
});

const heldRawBinding='SERIAL_HELD_RAW_RECOVERY_SHA256';
const heldRawConfirmation=`DEPLOY ${S} CHANGES ${heldRawBinding}`;
const heldRawEvidence={job_id:'sync_'+V1,fingerprint:'a'.repeat(64),worker_version:V0,epoch_id:'normal_pilot296_'+V1,
 operation_token:V2,notice_stamp:'2026-11-29 18:12:00',notice_identity:'[123,"name1","name2"]'};
const heldRawPin=sha256Hex(JSON.stringify(['MP296_SERIAL_HELD_RAW_V1',...Object.values(heldRawEvidence)]));
const heldRawOpts={...pilotOptions,env:{...pilotOptions.env,HISTORICAL_DAILY_PILOT:'false',
 SERIAL_HELD_RAW_RECOVERY_SHA256:heldRawPin,SERIAL_HELD_RAW_OWNER_AND_FENCE:'true',MALIPANG_HISTORICAL_DAILY_PROBE:''}};
const heldRawLive=()=>({...bridgeBaseVars(),[bridgeBinding]:V2});
const heldRawWorld=(extra={})=>settlementWorld({liveVars:heldRawLive(),...extra});
const undoBinding='PRE_CUTOVER_UNDO_RECOVERY_SHA256';
const undoChanges=['MONTHLY_REPORT_OPERATOR_ENABLED',undoBinding,'STABLE_RECOVERY_GATE_ENABLED'].join(',');
const undoConfig={...pilotConfig,vars:{...pilotConfig.vars,STABLE_SCOPED_REVIEW_ENABLED:'true'}};
const undoEvidence={
 spreadsheet_id:'fixture-book',claim_token:'fixture-undo-pause',claim_created_at:'2020-03-01T00:00:00.000Z',claim_updated_at:'2020-03-01T00:00:01.000Z',
 notice_stamp:'2020-03-01 07:00:00',notice_identity:'fixture-notice',confirm_job:'job-one',confirm_trace:'trace-one',confirm_updated_at:'2020-02-28T00:00:00.000Z',
 undo_job:'job-two',undo_trace:'trace-two',undo_updated_at:'2020-03-01T00:00:01.400Z',expense_id:'exp_fixture',source_date:'2020-01-01',source_payment:'transfer',
 source_created_at:'2020-01-01T00:00:00.000Z',source_updated_at:'2020-01-01T00:00:01.000Z',cutover_at:'2020-02-01T00:00:00.000Z',
};
const undoPin=sha256Hex(JSON.stringify(['issue296-pre-cutover-undo-v1',...Object.values(undoEvidence)]));
const undoOptions={config:undoConfig,verifyBackup:async()=>Date.now(),
 send:async()=>({ok:true,json:async()=>({ref:'refs/heads/main',object:{type:'commit',sha:SHA}})}),env:{
 GITHUB_SHA:SHA,GITHUB_REF:'refs/heads/main',GITHUB_TOKEN:'fixture',EXPECTED_WORKER_VERSION_SHA256:sha256Hex(V0),BACKUP_RUN_ID:'1234',
 PRE_CUTOVER_UNDO_RECOVERY_SHA256:undoPin,PRE_CUTOVER_UNDO_OWNER_AND_FENCE:'true',
}};
const undoWorld=(rows=[undoEvidence],extra={})=>{
 const w=settlementWorld({liveVars:{...undoConfig.vars},...extra}),run=w.run;
 w.run=(args,options)=>args[0]==='d1'&&args[1]==='execute'&&args.at(-1).includes(' AS confirm_job')?
  JSON.stringify([{success:true,results:rows.map(row=>({...row,source_revision:1}))}]):run(args,options);
 return w;
};

test('pre-cutover Undo deploy enables only the exact historical recovery scope and retains private rollback',async()=>{
 const w=undoWorld();
 assert.equal(await w.go('preflight',`PREFLIGHT ${S}`,undoOptions),0,w.text());
 assert.equal(await w.go('deploy',`DEPLOY ${S} CHANGES ${undoChanges}`,undoOptions),0,w.text());
 const deploy=w.calls.find(value=>value.startsWith('deploy --var'));
 assert.ok(deploy.includes(`--var ${undoBinding}:${undoPin}`));
 assert.ok(deploy.includes('--var STABLE_RECOVERY_GATE_ENABLED:true'));
 assert.ok(deploy.includes('--var MONTHLY_REPORT_OPERATOR_ENABLED:false'));
 assert.equal((deploy.match(/--var/g)||[]).length,3);
 assert.ok(!w.text().includes(undoPin)&&!w.text().includes(undoEvidence.claim_token));
 assert.deepEqual(JSON.parse(w.r2.get(`${BUCKET}/release-versions/44300000001.json`)),{sha:SHA,prior:V0,deployed:V1});
});

test('historical expense admission requires an idle host and deploys only the pinned recovery profile',async()=>{
 const pin='e'.repeat(64),binding='HISTORICAL_EXPENSE_RECOVERY_SHA256';
 const config={...undoConfig,vars:{...undoConfig.vars,STABLE_REDRIVE_HOLD_ENABLED:'true'}};
 const options={...undoOptions,config,env:{
  GITHUB_SHA:SHA,GITHUB_REF:'refs/heads/main',GITHUB_TOKEN:'fixture',EXPECTED_WORKER_VERSION_SHA256:sha256Hex(V0),BACKUP_RUN_ID:'1234',
  [binding]:pin,HISTORICAL_EXPENSE_OWNER_AND_FENCE:'true',
 }};
 const make=claims=>{
  const w=settlementWorld({liveVars:{...config.vars}}),run=w.run;
  w.run=(args,opt)=>args[0]==='d1'&&args[1]==='execute'&&args.at(-1).includes(' AS cutovers')?
   JSON.stringify([{success:true,results:[{claims,epochs:0,processing:0,cutovers:1}]}]):run(args,opt);
  return w;
 };
 const confirmation=`DEPLOY ${S} CHANGES ${binding},MONTHLY_REPORT_OPERATOR_ENABLED,STABLE_RECOVERY_GATE_ENABLED`;
 const idle=make(0),busy=make(1);
 assert.equal(await idle.go('preflight',`PREFLIGHT ${S}`,options),0,idle.text());
 assert.equal(await idle.go('deploy',confirmation,options),0,idle.text());
 assert.ok(idle.calls.some(call=>call.includes(`--var ${binding}:${pin}`)));
 assert.ok(!idle.text().includes(pin));
 assert.equal(await busy.go('deploy',confirmation,options),1,busy.text());
 assert.match(busy.text(),/HISTORICAL_EXPENSE_RECOVERY_STATE_UNVERIFIED/);
 assert.equal(busy.deployed,false);
 const mixed=make(0);
 assert.equal(await mixed.go('deploy',confirmation,{...options,env:{...options.env,HISTORICAL_DAILY_PILOT:'true'}}),1,mixed.text());
 assert.deepEqual(mixed.calls,[]);
});

test('pre-cutover Undo deploy refuses ambiguous or changed evidence, approval, bindings and backup',async()=>{
 for(const [w,options,code] of [
  [undoWorld([]),undoOptions,'STATE_UNVERIFIED'],
  [undoWorld([undoEvidence,undoEvidence]),undoOptions,'STATE_UNVERIFIED'],
  [undoWorld([{...undoEvidence,undo_job:'different'}]),undoOptions,'STATE_UNVERIFIED'],
  [undoWorld(),{...undoOptions,env:{...undoOptions.env,PRE_CUTOVER_UNDO_OWNER_AND_FENCE:'false'}},'MODE_INVALID'],
  [undoWorld([undoEvidence],{liveVars:{...undoConfig.vars,[undoBinding]:undoPin}}),undoOptions,'CONFIG_DRIFT'],
  [undoWorld(),{...undoOptions,verifyBackup:async()=>0},'BACKUP_UNVERIFIED'],
  [undoWorld(),{...undoOptions,send:async()=>({ok:true,json:async()=>({ref:'refs/heads/main',object:{type:'commit',sha:'f'.repeat(40)}})})},'MAIN_CHANGED'],
 ]){
  assert.equal(await w.go('deploy',`DEPLOY ${S} CHANGES ${undoChanges}`,options),1,w.text());
  assert.match(w.text(),new RegExp(code));
  assert.equal(w.deployed,false);
  assert.doesNotMatch(w.text(),new RegExp(undoPin));
 }
});

const heldRaw429Evidence={...heldRawEvidence,notice_stamp:null,notice_identity:null,
 claim_created_at:'2026-11-29T11:10:00.000Z',admitted_at:'2026-11-29T11:10:01.174Z'};
function heldRaw429Options(r){
 const proof=sha256Hex(JSON.stringify(['MP296_SERIAL_HELD_RAW_429_V1',r.job_id,r.fingerprint,r.worker_version,
  r.epoch_id,r.operation_token,r.claim_created_at,r.admitted_at]));
 return {...heldRawOpts,env:{...heldRawOpts.env,SERIAL_HELD_RAW_RECOVERY_SHA256:proof}};
}

test('held RAW release derives only its pin from the exact private row and preserves the serving pilot bindings',async()=>{
 const w=heldRawWorld();
 assert.equal(await w.go('preflight',`PREFLIGHT ${S}`,heldRawOpts),0,w.text());
 assert.equal(await w.go('deploy',heldRawConfirmation,heldRawOpts),0,w.text());
 const deploy=w.calls.find(c=>c.startsWith('deploy --var'));
 const evidence=parseProbeEvidence(historicalEvidence);
 assert.ok(deploy.includes(`--var ${heldRawBinding}:${heldRawPin}`));
 assert.ok(deploy.includes(`--var ${bridgeBinding}:${V2}`));
 assert.ok(deploy.includes(`--var ${HISTORICAL_DAILY_PIN}:${evidence.pin}`));
 assert.ok(deploy.includes(`--var ${settlePin}:${settlementDigest(evidence)}`));
 assert.deepEqual(w.inspectCalls,[]);
 assert.match(w.text(),new RegExp(`config_changes: ${heldRawBinding}\n`));
 assert.deepEqual(JSON.parse(w.r2.get(`${BUCKET}/release-versions/44300000001.json`)),{sha:SHA,prior:V0,deployed:V1});
 for(const value of [heldRawPin,evidence.pin,settlementDigest(evidence),...Object.values(heldRawEvidence)])
  assert.ok(!w.text().includes(value),value);
});

test('held RAW release refuses a changed incident, flags, prior Worker, ledger, approval or backup',async()=>{
 for(const [world,opts,reason] of [
  [{heldRawRows:[]},heldRawOpts,'STATE_UNVERIFIED'],
  [{heldRawRows:[heldRawEvidence,heldRawEvidence]},heldRawOpts,'STATE_UNVERIFIED'],
  [{heldRawRows:[{...heldRawEvidence,worker_version:V2}]},heldRawOpts,'STATE_UNVERIFIED'],
  [{heldRawRows:[{...heldRawEvidence,notice_stamp:'2026-11-29 18:12:01'}]},heldRawOpts,'STATE_UNVERIFIED'],
  [{heldRawRows:[{...heldRawEvidence,notice_identity:'private bad identity'}]},heldRawOpts,'STATE_UNVERIFIED'],
  [{live:V2},heldRawOpts,'WORKER_CHANGED'],
  [{ledger:settleLedger.slice(0,-1)},heldRawOpts,'LEDGER_MISMATCH'],
  [{liveVars:{...heldRawLive(),CONTINUOUS_NORMAL_EXPENSE_RECOVERY_ENABLED:'true'}},heldRawOpts,'CONFIG_DRIFT'],
  [{liveVars:{...heldRawLive(),[bridgeBinding]:V0}},heldRawOpts,'CONFIG_DRIFT'],
  [{extraBindings:[{name:heldRawBinding,type:'secret_text'}]},heldRawOpts,'CONFIG_DRIFT'],
  [{liveVars:{...heldRawLive(),[heldRawBinding]:heldRawPin}},heldRawOpts,'CONFIG_DRIFT'],
  [{},{...heldRawOpts,verifyBackup:async()=>Date.now()-3600001},'BACKUP_UNVERIFIED'],
  [{},{...heldRawOpts,env:{...heldRawOpts.env,SERIAL_HELD_RAW_RECOVERY_SHA256:'BAD'}},'MODE_INVALID'],
  [{},{...heldRawOpts,env:{...heldRawOpts.env,SERIAL_HELD_RAW_OWNER_AND_FENCE:'false'}},'MODE_INVALID'],
  [{},{...heldRawOpts,env:{...heldRawOpts.env,GITHUB_REF:'refs/heads/legacy'}},'MODE_INVALID'],
 ]){
  const w=heldRawWorld(world);
  assert.equal(await w.go('deploy',heldRawConfirmation,opts),1,w.text());
  assert.match(w.text(),new RegExp(`SERIAL_HELD_RAW_RECOVERY_${reason}`));
  assert.equal(w.deployed,false);
  assert.doesNotMatch(w.text(),/private bad identity/);
 }
 const w=heldRawWorld();
 assert.equal(await w.go('migrate',`MIGRATE ${S} FROM 0067 TO 0068`,heldRawOpts),1);
 assert.deepEqual(w.calls,[]);
});

test('held RAW 429 release binds the exact unrecorded pause window without printing it',async()=>{
 const opts=heldRaw429Options(heldRaw429Evidence);
 const w=heldRawWorld({heldRawRows:[],heldRaw429Rows:[heldRaw429Evidence]});
 assert.equal(await w.go('preflight',`PREFLIGHT ${S}`,opts),0,w.text());
 assert.equal(await w.go('deploy',heldRawConfirmation,opts),0,w.text());
 const {SERIAL_HELD_RAW_RECOVERY_SHA256:pin}=opts.env;
 const deploy=w.calls.find(c=>c.startsWith('deploy --var'));
 assert.ok(deploy.includes(`--var ${heldRawBinding}:${pin}`));
 for(const value of [pin,...Object.values(heldRaw429Evidence).filter(Boolean)])assert.ok(!w.text().includes(value),value);
 const invalid=[
  {...heldRaw429Evidence,notice_stamp:heldRawEvidence.notice_stamp},
  {...heldRaw429Evidence,notice_identity:heldRawEvidence.notice_identity},
  {...heldRaw429Evidence,admitted_at:'2026-11-29T11:10:05.001Z'},
  {...heldRaw429Evidence,admitted_at:'2026-11-29T11:09:59.999Z'},
  {...heldRaw429Evidence,admitted_at:'2026-11-29T11:10:01Z'},
 ];
 for(const row of invalid){
  const denied=heldRawWorld({heldRawRows:[],heldRaw429Rows:[row]});
  assert.equal(await denied.go('deploy',heldRawConfirmation,heldRaw429Options(row)),1,denied.text());
  assert.match(denied.text(),/SERIAL_HELD_RAW_RECOVERY_STATE_UNVERIFIED/);
  assert.equal(denied.deployed,false);
 }
 const wrong=heldRawWorld({heldRawRows:[],heldRaw429Rows:[heldRaw429Evidence]});
 assert.equal(await wrong.go('deploy',heldRawConfirmation,heldRawOpts),1,wrong.text());
 assert.match(wrong.text(),/SERIAL_HELD_RAW_RECOVERY_STATE_UNVERIFIED/);
 assert.equal(wrong.deployed,false);
});

test('held RAW eligibility SQL selects the exact unbranched release-schema tip and rejects a competing RAW intent',()=>{
 const db=new DatabaseSync(':memory:');
 try{
  for(const file of localMigrations())db.exec(readFileSync(new URL('../migrations/'+file,import.meta.url),'utf8'));
  const select=db.prepare(heldRawStateSql(V0,V2));
  const select429=db.prepare(heldRawStateSql(V0,V2,true));
  assert.deepEqual(select.all(),[]);
  assert.deepEqual(select429.all(),[]);
  // Seed an already admitted historical job; the ordinary admission trigger
  // accepts only untouched jobs when the initial canary and cutover exist.
  db.exec('DROP TRIGGER continuous_normal_recovery_insert');
  const book='fixture-book',expense='exp_fixture',stamp='2026-11-29T11:10:00.000Z',digest='b'.repeat(64);
  const dailyOp='daily-operation-fixture',marker='INSERT_'+'1'.repeat(32),rootJob=V0,rootToken='root-token-fixture';
  const held=heldRawEvidence;
  const insertAudit=db.prepare('INSERT INTO admin_audit(id,action,entity_key,reason,before_json,after_json,created_at) VALUES(?,?,?,?,?,?,?)');
  const rootScope={book,oldToken:rootToken};
  insertAudit.run('issue296:parked:'+rootToken,'ISSUE296_PAUSED_NOTICE_HANDOVER',rootJob,held.fingerprint,
   JSON.stringify(rootScope),JSON.stringify({version:V2}),stamp);
  insertAudit.run('issue296:serial:'+rootJob,'ISSUE296_SERIAL_EXPENSE_HANDOVER',held.job_id,held.fingerprint,
   JSON.stringify({...rootScope,predecessorJobId:rootJob}),JSON.stringify({version:held.worker_version,epoch:held.epoch_id}),stamp);
  db.prepare(`INSERT INTO expense_events(expense_id,message_id,line_user_id,description,amount_satang,payment_key,
   source_wallet,category,transaction_date,status,version,created_at) VALUES(?,'fixture-message','fixture-user','fixture',100,
   'CASH','SHOP_CASH','fixture','2026-11-29','CONFIRMED',1,?)`).run(expense,stamp);
  db.prepare(`INSERT INTO sync_jobs(job_id,entity_type,entity_key,entity_version,trace_id,status,attempt_count,last_error,updated_at)
   VALUES(?,'EXPENSE',?,1,'fixture-trace','REVIEW',2,'STABLE_SYNC_REVIEW',?)`).run(held.job_id,expense,stamp);
  db.prepare(`INSERT INTO stable_recovery_epochs VALUES(?,?,'ARMED','EXPENSE',?,1,?,?)`).run(held.epoch_id,book,expense,stamp,stamp);
  db.prepare(`INSERT INTO continuous_normal_recovery_admissions VALUES(?,?,?,1,?)`).run(held.epoch_id,book,expense,stamp);
  db.prepare(`INSERT INTO stable_recovery_operations VALUES(?,?,'VERIFIED',?,?),(?,?,'ADMITTED',?,NULL)`)
   .run(dailyOp,held.epoch_id,stamp,stamp,held.operation_token,held.epoch_id,heldRaw429Evidence.admitted_at);
  db.prepare(`INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,notice_stamp,notice_identity,
   created_at,updated_at,phase,review_reason) VALUES(?,?,'REVIEW',?,?,?,?,'BEGIN_NOTICE','STABLE_NOTICE_UNVERIFIED')`)
   .run(book,held.operation_token,held.notice_stamp,held.notice_identity,stamp,stamp);
  const journal=db.prepare("INSERT INTO stable_projection_writes VALUES(?,'EXPENSE',?,?,31,'fixture',1,?,?,'IN_FLIGHT',?)");
  journal.run(book,expense,'DAILY',digest,dailyOp,stamp);
  db.prepare('INSERT INTO atomic_daily_marker_reservations VALUES(?,31,?,?,1,?,?)').run(book,marker,expense,dailyOp,stamp);
  db.prepare(`INSERT INTO continuous_daily_write_evidence VALUES(?,?,31,'fixture',1,?,?,?,5,5,29,?,?,?)`)
   .run(book,expense,digest,dailyOp,marker,digest,digest,stamp);
  db.prepare("UPDATE stable_projection_writes SET state='VERIFIED' WHERE operation_token=?").run(dailyOp);
  db.prepare(`INSERT INTO stable_expense_projection_preimages VALUES(?,'EXPENSE',?,'DAILY',31,'fixture',1,?,29,?,?)`)
   .run(book,expense,digest,digest,stamp);
  assert.deepEqual(select.all().map(row=>({...row})),[held]);
  assert.deepEqual(select429.all(),[]);
  const claim=db.prepare(`UPDATE stable_workbook_claims SET review_reason=?,notice_stamp=?,notice_identity=?,
   created_at=?,updated_at=? WHERE operation_token=?`);
  const reason='STABLE_NOTICE_READ:HTTP_429',reviewed='2026-11-29T11:10:04.000Z';
  const change=(why=reason,noticeStamp=null,identity=null,created=stamp,reviewedAt=reviewed)=>
   claim.run(why,noticeStamp,identity,created,reviewedAt,held.operation_token);
  change();
  assert.deepEqual(select.all(),[]);
  assert.deepEqual(select429.all().map(row=>({...row})),[heldRaw429Evidence]);
  for(const args of [
   ['STABLE_NOTICE_READ:HTTP_503'],
   ['STABLE_NOTICE_UNVERIFIED'],
   [reason,held.notice_stamp],
   [reason,null,held.notice_identity],
   [reason,null,null,'2026-11-29T11:09:56.173Z'],
   [reason,null,null,'2026-11-29T11:10:01.175Z'],
   [reason,null,null,stamp,heldRaw429Evidence.admitted_at],
  ]){
   change(...args);
   assert.deepEqual(select429.all(),[]);
  }
  change(reason,null,null,'2026-11-29T11:09:56.174Z');
  assert.equal(select429.all().length,1,'5.000s is allowed');
  change(reason,null,null,heldRaw429Evidence.admitted_at);
  assert.equal(select429.all().length,1,'0.000s is allowed');
  change();
  journal.run(book,expense,'EXPENSE_RAW',digest,held.operation_token,stamp);
  assert.deepEqual(select.all(),[]);
  assert.deepEqual(select429.all(),[]);
 }finally{db.close();}
});

test('held RAW release stops on incident drift at dispatch and does not arm rollback for an unrelated version',async()=>{
 const changing=heldRawWorld(),run=changing.run,record=`${BUCKET}/release-versions/44300000001.json`;
 changing.run=(args,options)=>{
  if(changing.r2.has(record)&&args.at(-1).includes('held_raw_lineage'))
   return JSON.stringify([{success:true,results:[{...heldRawEvidence,operation_token:V1}]}]);
  return run(args,options);
 };
 assert.equal(await changing.go('deploy',heldRawConfirmation,heldRawOpts),1,changing.text());
 assert.match(changing.text(),/SERIAL_HELD_RAW_RECOVERY_STATE_UNVERIFIED/);
 assert.equal(changing.deployed,false);
 assert.equal(JSON.parse(changing.r2.get(record)).deployed,null);

 const unrelated=heldRawWorld({fail:{unrelatedDeploy:true}});
 assert.equal(await unrelated.go('deploy',heldRawConfirmation,heldRawOpts),1,unrelated.text());
 assert.match(unrelated.text(),/SERIAL_HELD_RAW_RECOVERY_DEPLOY_IDENTITY_UNVERIFIED/);
 assert.equal(JSON.parse(unrelated.r2.get(record)).deployed,null);
});

test('historical pilot accepts only the exact settled held source and two pilot flag changes',async()=>{
 const w=pilotWorld(),evidence=parseProbeEvidence(historicalEvidence);
 assert.equal(await w.go('preflight',`PREFLIGHT ${S}`,pilotOptions),0,w.text());
 assert.equal(w.inspectCalls.length,1);
 assert.equal(await w.go('deploy',pilotConfirmation,pilotOptions),0,w.text());
 assert.ok(w.inspectCalls.length>=3,'rechecks exact historical evidence before deploy');
 assert.match(w.text(),new RegExp(`config_changes: ${pilotChanges}`));
 assert.match(w.text(),/historical_pilot_bindings: MATCH/);
 const deploy=w.calls.find(c=>c.startsWith('deploy --var'));
 assert.ok(deploy.includes('--var CONTINUOUS_NORMAL_EXPENSE_RECOVERY_ENABLED:false'));
 assert.ok(deploy.includes('--var CONTINUOUS_NORMAL_QUEUE_PILOT_ENABLED:true'));
 assert.ok(deploy.includes(`--var ${HISTORICAL_DAILY_PIN}:${evidence.pin}`));
 assert.ok(deploy.includes(`--var ${settlePin}:${settlementDigest(evidence)}`));
 assert.deepEqual(JSON.parse(w.r2.get(`${BUCKET}/release-versions/44300000001.json`)),{sha:SHA,prior:V0,deployed:V1});
 for(const privateValue of [evidence.pin,settlementDigest(evidence),evidence.preimageDigest,
  evidence.receipt.incidentFingerprint,'admin-test-only',V0,V1])assert.ok(!w.text().includes(privateValue));
});

test('historical pilot accepts only the current reviewed #348 release schema when the entire ledger matches',async()=>{
 const local=localMigrations(),tail=['0068_issue296_historical_daily_audit.sql','0069_issue348_scoped_round_results.sql',
  '0070_issue348_scoped_round_open.sql','0071_issue348_scoped_round_legacy_fence.sql',
  '0072_issue348_scoped_round_retirement.sql','0073_issue348_release_b_reservation.sql',
    '0074_issue348_release_b_writer_grants.sql','0075_issue348_release_b_failure_fence.sql','0076_issue348_release_b_adoption.sql',
    '0077_issue348_release_b_daily_intent.sql','0078_issue348_release_c_park.sql',
    '0079_issue348_release_b_daily_proof.sql','0080_issue348_release_c_adoption.sql',
    '0081_issue348_release_b_daily_ready.sql','0082_issue348_release_b_raw_admission.sql',
    '0083_issue348_release_b_raw_pause.sql','0084_issue348_release_b_raw_ledger.sql','0085_issue348_release_b_raw_proof.sql',
    '0086_issue348_release_b_raw_ready.sql','0087_issue348_release_b_detail_admission.sql',
    '0088_issue348_release_b_detail_pause.sql','0089_issue348_release_b_detail_ledger.sql',
    '0090_issue348_release_b_detail_proof.sql','0091_issue348_release_b_detail_ready.sql',
    '0092_issue348_release_b_detail_continuation.sql','0093_issue348_release_b_final_admission.sql',
    '0094_issue348_release_b_final_pause.sql','0095_issue348_release_b_final_proof.sql','0096_issue348_release_b_final_close.sql',
     '0097_issue348_release_c_after_b.sql','0098_issue348_release_c_pause.sql',
     '0099_issue348_release_c_after_b_adoption.sql','0100_issue348_release_c_daily_intent.sql',
     '0101_issue348_release_c_daily_proof.sql','0102_issue348_release_c_daily_ready.sql',
     '0103_issue348_release_c_raw_admission.sql','0104_issue348_release_c_raw_pause.sql','0105_issue348_release_c_raw_ledger.sql','0106_issue348_release_c_raw_proof.sql','0107_issue348_release_c_raw_ready.sql','0108_issue348_release_c_detail_admission.sql','0109_issue348_release_c_detail_pause.sql','0110_issue348_release_c_detail_ledger.sql','0111_issue348_release_c_detail_proof.sql','0112_issue348_release_c_detail_ready.sql','0113_issue348_release_c_detail_continuation.sql','0114_issue348_release_c_detail_recurring_pause.sql','0115_issue348_release_c_detail_recurring_ledger.sql','0116_issue348_release_c_final_admission.sql','0117_issue348_release_c_final_notice.sql','0118_issue348_release_c_final_close.sql','0119_issue348_release_c_detail_recurring_ready.sql','0120_issue348_release_round_mixed_close.sql','0121_issue348_release_c_park_bridge.sql','0122_issue348_release_c_park_execution.sql','0123_issue348_release_c_detail_recurring_continuation.sql','0124_issue348_release_c_final_recurring.sql',
     '0125_issue348_round_origin_settlement.sql','0126_issue348_protected_round_close.sql','0127_issue348_round_open_approval.sql','0128_issue348_b_adoption_approval.sql','0129_issue348_b_daily_dispatch_approval.sql',
     '0130_issue348_c_park_recurring_detail.sql'];
 assert.deepEqual(local.slice(-tail.length),tail);
 const exact=pilotWorld({local,ledger:local});
 assert.equal(await exact.go('preflight',`PREFLIGHT ${S}`,pilotOptions),0,exact.text());
 assert.equal(await exact.go('deploy',pilotConfirmation,pilotOptions),0,exact.text());

 const notApplied=pilotWorld({local,ledger:local.slice(0,-1)});
 const unreviewed=[...local,'0074_unreviewed.sql'];
 const unknown=pilotWorld({local:unreviewed,ledger:unreviewed});
 const gap=local.filter(name=>name!==tail[1]);
 for(const w of [notApplied,unknown,pilotWorld({local:gap,ledger:gap})]){
  assert.equal(await w.go('preflight',`PREFLIGHT ${S}`,pilotOptions),1,w.text());
  assert.match(w.text(),/HISTORICAL_PILOT_LEDGER_MISMATCH/);
  assert.deepEqual(w.writes(),[]);
 }
});

test('historical pilot stops before writes on drift, missing audit/hold, malformed counts or backup',async()=>{
 const invalidState=Object.entries({guards:2,held_daily:0,claims:2,epochs:1,processing:1,owner_ops:1,audits:0,handoffs:1})
  .map(([key,value])=>[{pilotState:{...eligiblePilotState,[key]:value}},pilotOptions,'STATE_UNVERIFIED']);
 const invalidProof=Object.entries({ok:false,outcome:'HELD',servedVersion:V2,projectionState:'IN_FLIGHT',
  fingerprint:'f'.repeat(64),historicalReceiptDigest:'f'.repeat(64),
  preimageDigest:'f'.repeat(64),historicalSettlementDigest:'f'.repeat(64)})
  .map(([key,value])=>[{inspectReply:{[key]:value,privateRow:'opaque-payload-test'}},pilotOptions,'EVIDENCE_UNVERIFIED']);
 for(const [overrides,opts,code] of [
  ...invalidState,...invalidProof,
  [{pilotState:{...eligiblePilotState,audits:'1'}},pilotOptions,'STATE_UNVERIFIED'],
  [{pilotRows:[eligiblePilotState,eligiblePilotState]},pilotOptions,'STATE_UNVERIFIED'],
  [{live:V2},pilotOptions,'WORKER_CHANGED'],
  [{ledger:settleLedger.slice(0,-1)},pilotOptions,'LEDGER_MISMATCH'],
  [{liveVars:{...pilotBaseVars(),[HISTORICAL_DAILY_PIN]:'f'.repeat(64)}},pilotOptions,'CONFIG_DRIFT'],
  [{liveVars:{...pilotBaseVars(),[settlePin]:'f'.repeat(64)}},pilotOptions,'CONFIG_DRIFT'],
  [{liveVars:{...pilotBaseVars(),CONTINUOUS_NORMAL_EXPENSE_RECOVERY_ENABLED:'true'}},pilotOptions,'CONFIG_DRIFT'],
  [{liveVars:{...pilotBaseVars(),CONTINUOUS_NORMAL_QUEUE_PILOT_ENABLED:'true'}},pilotOptions,'CONFIG_DRIFT'],
  [{liveVars:{...pilotBaseVars(),FLAG_A_ENABLED:'true'}},pilotOptions,'CONFIG_DRIFT'],
  ...['SERIAL_ATTESTED_HANDOFF_ENABLED','CONTINUOUS_REVOKE_REVIEW_RUNNER_ENABLED','EXPENSE_PROVIDER_DIAGNOSTIC_ENABLED']
   .map(name=>[{liveVars:{...pilotBaseVars(),[name]:'true'}},
    {...pilotOptions,config:{...pilotConfig,vars:{...pilotConfig.vars,[name]:'true'}}},'CONFIG_DRIFT']),
  [{}, {...pilotOptions,verifyBackup:async()=>Date.now()-3600001},'BACKUP_UNVERIFIED'],
  [{}, {...pilotOptions,env:{...pilotOptions.env,BACKUP_RUN_ID:''}},'BACKUP_UNVERIFIED'],
  [{}, {...pilotOptions,env:{...pilotOptions.env,HISTORICAL_DAILY_SETTLEMENT:'true'}},'MODE_INVALID'],
 ]){
  const w=pilotWorld(overrides);
  assert.equal(await w.go('deploy',pilotConfirmation,opts),1,w.text());
  assert.match(w.text(),new RegExp(`stop: HISTORICAL_PILOT_${code}`));
  assert.equal(w.calls.filter(c=>c.startsWith('deploy --var')).length,0);
  assert.deepEqual(w.writes(),[]);
  assert.doesNotMatch(w.text(),/opaque-payload-test/);
 }
});

test('historical pilot stops on authorization drift before the deployment and on unproven versions after it',async()=>{
 const changing=pilotWorld(),send=changing.send;
 changing.send=async (...args)=>{
  if(new URL(args[0]).pathname.endsWith('/exact-daily-settlement')&&changing.inspectCalls.length===1){
   return Response.json({ok:false,outcome:'HELD',private:'opaque-payload-test'},{status:409});
  }
  return send(...args);
 };
 assert.equal(await changing.go('deploy',pilotConfirmation,pilotOptions),1,changing.text());
 assert.match(changing.text(),/HISTORICAL_PILOT_EVIDENCE_UNVERIFIED/);
 assert.equal(changing.calls.filter(c=>c.startsWith('deploy --var')).length,0);
 assert.doesNotMatch(changing.text(),/opaque-payload-test/);
 const mismatched=pilotWorld({fail:{immutableId:V2}});
 assert.equal(await mismatched.go('deploy',pilotConfirmation,pilotOptions),1,mismatched.text());
 assert.match(mismatched.text(),/LIVE_SETTINGS_UNREADABLE/);
 assert.deepEqual(mismatched.writes(),[]);

 const unrelated=pilotWorld({fail:{unrelatedDeploy:true}});
 assert.equal(await unrelated.go('deploy',pilotConfirmation,pilotOptions),1,unrelated.text());
 assert.match(unrelated.text(),/HISTORICAL_PILOT_DEPLOY_IDENTITY_UNVERIFIED/);
 assert.deepEqual(JSON.parse(unrelated.r2.get(`${BUCKET}/release-versions/44300000001.json`)),{sha:SHA,prior:V0,deployed:null});
});

test('historical settlement profile derives both pins privately and changes exactly four bindings',async()=>{
 const w=settlementWorld(),evidence=parseProbeEvidence(historicalEvidence),write=settlementDigest(evidence);
 assert.equal(await w.go('preflight',`PREFLIGHT ${S}`,settleOptions),0,w.text());
 assert.match(w.text(),new RegExp(`config_changes: ${settleChanges}`));
 assert.equal(w.calls.filter(c=>c.startsWith('deploy --dry-run')).length,1);
 assert.equal(await w.go('deploy',`DEPLOY ${S} CHANGES ${settleChanges}`,settleOptions),0,w.text());
 const deploy=w.calls.find(c=>c.startsWith('deploy --var'));
 assert.ok(deploy.includes(`--var ${HISTORICAL_DAILY_PIN}:${evidence.pin}`));
 assert.ok(deploy.includes(`--var ${settlePin}:${write}`));
 assert.ok(deploy.includes('--var MONTHLY_REPORT_OPERATOR_ENABLED:false'));
 assert.match(w.text(),/historical_settlement_bindings: MATCH/);
 for(const secret of [evidence.pin,write,evidence.preimageDigest,V0,V1])assert.ok(!w.text().includes(secret));
});

test('historical settlement refuses version drift, schema drift, missing guards, changed hold, and stale backup',async()=>{
 const confirm=`DEPLOY ${S} CHANGES ${settleChanges}`;
 const pin=parseProbeEvidence(historicalEvidence).pin;
 for(const [overrides,options,reason] of [
  [{live:V2},settleOptions,'HISTORICAL_SETTLEMENT_WORKER_CHANGED'],
  [{ledger:settleLedger.slice(0,-1)},settleOptions,'HISTORICAL_SETTLEMENT_LEDGER_MISMATCH'],
  [{historicalState:{guards:2,held_daily:1,audits:0}},settleOptions,'HISTORICAL_SETTLEMENT_STATE_UNVERIFIED'],
  [{historicalState:{guards:3,held_daily:0,audits:0}},settleOptions,'HISTORICAL_SETTLEMENT_STATE_UNVERIFIED'],
  [{liveVars:{...settleConfig.vars,[HISTORICAL_DAILY_PIN]:'f'.repeat(64)}},settleOptions,'HISTORICAL_SETTLEMENT_CONFIG_DRIFT'],
  [{liveVars:{...settleConfig.vars,[HISTORICAL_DAILY_PIN]:pin,FLAG_A_ENABLED:'true'}},settleOptions,'HISTORICAL_SETTLEMENT_CONFIG_DRIFT'],
  [{liveVars:{...settleConfig.vars,[HISTORICAL_DAILY_PIN]:pin,CONTINUOUS_NORMAL_QUEUE_PILOT_ENABLED:'true'}},
   {...settleOptions,config:{...settleConfig,vars:{...settleConfig.vars,CONTINUOUS_NORMAL_QUEUE_PILOT_ENABLED:'true'}}},
   'HISTORICAL_SETTLEMENT_CONFIG_DRIFT'],
  [{}, {...settleOptions,verifyBackup:async()=>Date.now()-3600001},'HISTORICAL_SETTLEMENT_BACKUP_UNVERIFIED'],
  [{}, {...settleOptions,env:{...settleOptions.env,HISTORICAL_DAILY_PROBE:'true'}},'HISTORICAL_SETTLEMENT_MODE_INVALID'],
 ]){
  const w=settlementWorld(overrides);
  assert.equal(await w.go('deploy',confirm,options),1,w.text());
  assert.match(w.text(),new RegExp(`stop: ${reason}`));
  assert.equal(w.calls.filter(c=>c.startsWith('deploy --var')).length,0);
  assert.equal(w.writes().length,0);
 }
 const after=settlementWorld({fail:{bindingReadback:true}});
 assert.equal(await after.go('deploy',confirm,settleOptions),1,after.text());
 assert.match(after.text(),/HISTORICAL_SETTLEMENT_READBACK_UNVERIFIED/);
 assert.equal(after.calls.filter(c=>c.startsWith('deploy --var')).length,1);
 assert.equal(JSON.parse([...after.r2.values()][0]).deployed,V1);
});

test('historical settlement cannot record an unrelated or unproven deployment as its rollback target',async()=>{
 for(const fail of [{unrelatedDeploy:true},{missingVersion:true},{deploy:true}]){
  const w=settlementWorld({fail});
  assert.equal(await w.go('deploy',`DEPLOY ${S} CHANGES ${settleChanges}`,settleOptions),1,w.text());
  assert.match(w.text(),/HISTORICAL_SETTLEMENT_DEPLOY_IDENTITY_UNVERIFIED/);
  assert.equal(w.calls.filter(c=>c.startsWith('deploy --var')).length,1);
  assert.equal(JSON.parse([...w.r2.values()][0]).deployed,null);
  assert.equal(await w.go('rollback_worker',`ROLLBACK ${S} BEFORE RUN 44300000001`),1,w.text());
  assert.equal(w.calls.filter(c=>c.startsWith('rollback ')).length,0);
 }
});

test('historical probe release compares and passes only the privately derived pin to Wrangler',async()=>{
 const w=dw(),pin=parseProbeEvidence(historicalEvidence).pin,flag=`--var ${HISTORICAL_DAILY_PIN}:${pin}`;
 assert.equal(await w.go('preflight',`PREFLIGHT ${S}`,historicalOpts),0,w.text());
 assert.ok(w.calls.includes(`deploy --dry-run ${flag}`));
 assert.equal(await w.go('deploy',`DEPLOY ${S} CHANGES ${HISTORICAL_DAILY_PIN}`,historicalOpts),0,w.text());
 assert.ok(w.calls.includes(`deploy ${flag}`));
 assert.ok(w.text().includes(`config_changes: ${HISTORICAL_DAILY_PIN}`));
 assert.ok(!w.text().includes(pin));
});

test('historical probe release rejects missing evidence, pending D1 migrations, and unrelated config drift',async()=>{
 const empty=dw();
 assert.equal(await empty.go('preflight',`PREFLIGHT ${S}`,{env:{HISTORICAL_DAILY_PROBE:'true'}}),1);
 assert.equal(empty.calls.length,0);
 const migration=world();
 assert.equal(await migration.go('preflight',`PREFLIGHT ${S}`,historicalOpts),1);
 assert.equal(migration.writes().length,0);
 const extraMigration=world({ledger:[...LOCAL,'0062_unreviewed.sql']});
 assert.equal(await extraMigration.go('deploy',`DEPLOY ${S} CHANGES ${HISTORICAL_DAILY_PIN}`,historicalOpts),1);
 assert.equal(extraMigration.writes().length,0);
 const drift=dw({liveVars:{...CONFIG.vars,FLAG_A_ENABLED:'true'}});
 assert.equal(await drift.go('deploy',`DEPLOY ${S} CHANGES ${HISTORICAL_DAILY_PIN},FLAG_A_ENABLED`,historicalOpts),1);
 assert.ok(!drift.calls.some(call=>call.startsWith('deploy ')));
 assert.equal(drift.writes().length,0);
});

test('historical probe preflight and deploy use the active immutable settings after a rollback',async()=>{
 const pin=parseProbeEvidence(historicalEvidence).pin;
 const liveVars={...CONFIG.vars,[HISTORICAL_DAILY_PIN]:pin};
 const settingsVars={...liveVars,EXACT_DAILY_SETTLEMENT_ENABLED:'true',[settlePin]:'7'.repeat(64)};
 const w=dw({liveVars,settingsVars});
 assert.equal(await w.go('preflight',`PREFLIGHT ${S}`,historicalOpts),0,w.text());
 assert.match(w.text(),/config_changes: NONE/);
 assert.equal(await w.go('deploy',`DEPLOY ${S} CHANGES NONE`,historicalOpts),0,w.text());
 assert.match(w.text(),/historical_probe_bindings: MATCH/);
 assert.equal(JSON.parse([...w.r2.values()].at(-1)).prior,V0);
});

test('historical probe release stops if the active version moves before deploy or cannot be proven afterward',async()=>{
 const liveVars={...CONFIG.vars,[HISTORICAL_DAILY_PIN]:parseProbeEvidence(historicalEvidence).pin};
 for(const operation of ['preflight','deploy']){
  const changed=dw({liveVars:{...liveVars},fail:{moveAfterDryRun:true}});
  const confirmation=operation==='preflight'?`PREFLIGHT ${S}`:`DEPLOY ${S} CHANGES NONE`;
  assert.equal(await changed.go(operation,confirmation,historicalOpts),1,changed.text());
  assert.match(changed.text(),/stop: HISTORICAL_PROBE_WORKER_CHANGED/);
  assert.deepEqual(changed.writes(),[]);
 }
 const unrelated=dw({liveVars:{...liveVars},fail:{unrelatedDeploy:true}});
 assert.equal(await unrelated.go('deploy',`DEPLOY ${S} CHANGES NONE`,historicalOpts),1,unrelated.text());
 assert.match(unrelated.text(),/stop: HISTORICAL_PROBE_DEPLOY_IDENTITY_UNVERIFIED/);
 assert.equal(JSON.parse([...unrelated.r2.values()][0]).deployed,null);
});
test('historical audit preflight allows the exact pending 0068 only with unchanged deployed settings',async()=>{
 const prefix=['0001_init.sql','0066_scoped_hold_incident.sql','0067_monthly_report_journal.sql'];
 const audit='0068_issue296_historical_daily_audit.sql',local=[...prefix,audit];
 const pin=parseProbeEvidence(historicalEvidence).pin;
 const liveVars={...CONFIG.vars,[HISTORICAL_DAILY_PIN]:pin};
 const clean=world({local,ledger:prefix.slice(),liveVars});
 assert.equal(await clean.go('preflight',`PREFLIGHT ${S}`,historicalOpts),0,clean.text());
 assert.match(clean.text(),/expected_migrate_confirmation: MIGRATE [a-f0-9]+ FROM 0067 TO 0068/);
 assert.match(clean.text(),/config_changes: NONE/);
 assert.equal(clean.deployed,false);
 assert.ok(!clean.writes().some(call=>call.startsWith('d1 migrations')));
 assert.equal(await clean.go('deploy',`DEPLOY ${S} CHANGES NONE`,historicalOpts),1);
 assert.match(clean.text(),/HISTORICAL_PROBE_LEDGER_MISMATCH/);
 assert.equal(clean.deployed,false);
 assert.equal(await clean.go('migrate',`MIGRATE ${S} FROM 0067 TO 0068`),0,clean.text());
 assert.deepEqual(clean.ledger,local);
 assert.equal(await clean.go('deploy',`DEPLOY ${S} CHANGES NONE`,historicalOpts),0,clean.text());

 for(const vars of [CONFIG.vars,{...liveVars,[HISTORICAL_DAILY_PIN]:'f'.repeat(64)},
   {...liveVars,FLAG_A_ENABLED:'true'},{...liveVars,EXACT_DAILY_SETTLEMENT_ENABLED:'true'}]){
  const drift=world({local,ledger:prefix,liveVars:vars});
  assert.equal(await drift.go('preflight',`PREFLIGHT ${S}`,historicalOpts),1,drift.text());
  assert.match(drift.text(),/HISTORICAL_PROBE_CONFIG_DRIFT/);
  assert.deepEqual(drift.writes(),[]);
 }
 for(const variant of [
   {local,ledger:[prefix[0],prefix[2]]},
   {local,ledger:[prefix[1],prefix[0],prefix[2]]},
   {local,ledger:[...prefix,prefix[2]]},
   {local:[...prefix,'0068_serial_round_evidence.sql'],ledger:prefix},
   {local:[...prefix,audit,'0069_other.sql'],ledger:prefix},
   {local:[...prefix.slice(0,-1),'0067_renamed.sql',audit],ledger:[...prefix.slice(0,-1),'0067_renamed.sql']},
 ]){
  const stale=world({...variant,liveVars});
  assert.equal(await stale.go('preflight',`PREFLIGHT ${S}`,historicalOpts),1,stale.text());
  assert.match(stale.text(),/HISTORICAL_PROBE_LEDGER_MISMATCH/);
  assert.deepEqual(stale.writes(),[]);
 }
});

const noIds=w=>{const t=w.text();for(const id of [V0,V1,V2])assert.equal(t.includes(id),false,t);assert.equal(t.includes('private'),false,t);
  // Only migration names, the short SHA, run ids in an expected confirmation and 64-hex hashes may carry digits.
  assert.equal(t.replace(/\b\d{4}_[a-z0-9_]+\.sql\b/g,'').replace(/\b[0-9a-f]{64}\b/g,'').replace(/_sha256:/g,':').replace(/: (0|1-9|10\+)$/gm,':').replace(/SINGLE_VERSION_100/g,'').replace(/after 3 reads/g,'').replace(/live_version_sha256/g,'').replace(new RegExp(S,'g'),'').replace(/\b(FROM|TO) \d{4}\b/g,'').match(/\d/),null,t);};

test('migrate applies only when the confirmation names the live head and the last file',async()=>{
  const w=world();
  assert.equal(await w.go('migrate',`MIGRATE ${S} FROM 0023 TO 0061`),0,w.text());
  assert.deepEqual(w.ledger,LOCAL);
  assert.match(w.text(),/ledger_head_before: 0023_stable_recovery_admission\.sql/);assert.match(w.text(),/pending_before: 0024_next\.sql 0061_last\.sql/);
  assert.match(w.text(),/pending_after: none/);assert.match(w.text(),/migrate: PASS/);noIds(w);
  assert.equal(w.calls.filter(c=>c.startsWith('d1 migrations apply')).length,1);
  assert.equal(w.calls.find(c=>c.startsWith('d1 migrations')),`d1 migrations apply ${DB} --remote`);
});

test('migrate refuses before applying on a stale or wrong request',async()=>{
  for(const [setup,confirmation,code] of [
    [{},`MIGRATE ${S} FROM 0022 TO 0061`,'CONFIRMATION_MISMATCH'],
    [{},`MIGRATE ${S} FROM 0023 TO 0060`,'CONFIRMATION_MISMATCH'],
    [{},`MIGRATE 0000000 FROM 0023 TO 0061`,'CONFIRMATION_MISMATCH'],
    [{ledger:LOCAL},`MIGRATE ${S} FROM 0061 TO 0061`,'NOTHING_TO_APPLY'],
    [{ledger:[...LOCAL.slice(0,2),'0099_unknown.sql']},`MIGRATE ${S} FROM 0099 TO 0061`,'LEDGER_HAS_MIGRATION_NOT_IN_THIS_COMMIT'],
    [{ledger:['0001_init.sql','0024_next.sql']},`MIGRATE ${S} FROM 0024 TO 0061`,'PENDING_FILE_OLDER_THAN_HEAD'],
    [{ledger:[]},`MIGRATE ${S} FROM 0000 TO 0061`,'LEDGER_EMPTY'],
    [{fail:{ledger:true}},`MIGRATE ${S} FROM 0023 TO 0061`,'LEDGER_UNREADABLE'],
  ]){
    const w=world(setup);assert.equal(await w.go('migrate',confirmation),1);
    assert.match(w.text(),new RegExp(`stop: ${code}`),w.text());assert.deepEqual(w.writes(),[],code);noIds(w);
  }
  const w=world();await w.go('migrate',`MIGRATE ${S} FROM 0022 TO 0061`);assert.match(w.text(),new RegExp(`expected_confirmation: MIGRATE ${S} FROM 0023 TO 0061`));
});

test('migrate that stops midway reads the ledger back and reports what is left',async()=>{
  const w=world({fail:{apply:true,applyAfter:1}});
  assert.equal(await w.go('migrate',`MIGRATE ${S} FROM 0023 TO 0061`),1);
  assert.match(w.text(),/applied_now: 0024_next\.sql/);assert.match(w.text(),/pending_after: 0061_last\.sql/);assert.match(w.text(),/migrate: INCOMPLETE/);
  assert.equal(w.calls.filter(c=>c.startsWith('d1 migrations')).length,1,'never retried');noIds(w);
  // An error after every file applied is still not a PASS.
  const x=world({fail:{apply:true}});assert.equal(await x.go('migrate',`MIGRATE ${S} FROM 0023 TO 0061`),1);assert.match(x.text(),/pending_after: none/);assert.match(x.text(),/INCOMPLETE/);
});

test('var changes compare values without returning them',()=>{
  const live=new Map([['A','1'],['B','x'],['GONE','y']]);
  assert.deepEqual(varChanges(live,{A:'1',B:'z',NEW_ENABLED:'true'}),['B','GONE','NEW_ENABLED']);
  assert.deepEqual(varChanges(new Map([['A','1']]),{A:'1'}),[]);
  assert.throws(()=>varChanges(live,{A:1}),e=>e instanceof ReleaseStop&&e.message==='CONFIG_VARS_INVALID');
  assert.throws(()=>varChanges(live,{'bad name':'1'}),e=>e instanceof ReleaseStop);
});

test('deploy stores the replaced version in R2 before deploying and prints only a hash',async()=>{
  const w=dw();
  assert.equal(await w.go('deploy',`DEPLOY ${S} CHANGES NONE`),0,w.text());
  const firstPut=w.calls.findIndex(c=>c.startsWith('r2 object put')),realDeploy=w.calls.indexOf('deploy');
  assert.ok(firstPut>=0&&firstPut<realDeploy,'record stored before the deploy');
  assert.ok(w.calls.indexOf('deploy --dry-run')<firstPut,'dry run first');
  const record=JSON.parse(w.r2.get(`${BUCKET}/release-versions/44300000001.json`));
  assert.deepEqual(record,{sha:SHA,prior:V0,deployed:V1});
  assert.match(w.text(),/config_changes: NONE/);assert.match(w.text(),new RegExp(`deployed_version_sha256: ${sha256Hex(V1)}`));assert.match(w.text(),/deploy: PASS/);noIds(w);
});

test('deploy confirmation must list exactly the vars that change against the live Worker',async()=>{
  const config={name:WORKER,vars:{APP_ENV:'production',FLAG_A_ENABLED:'true',FLAG_B_ENABLED:'true'}};
  const w=dw();assert.equal(await w.go('deploy',`DEPLOY ${S} CHANGES NONE`,{config}),1);
  assert.match(w.text(),/config_changes: FLAG_A_ENABLED,FLAG_B_ENABLED/);assert.match(w.text(),new RegExp(`expected_confirmation: DEPLOY ${S} CHANGES FLAG_A_ENABLED,FLAG_B_ENABLED`));
  assert.deepEqual(w.writes(),[]);assert.equal(w.text().includes('true'),false,'values are never printed');
  const ok=dw();assert.equal(await ok.go('deploy',`DEPLOY ${S} CHANGES FLAG_A_ENABLED,FLAG_B_ENABLED`,{config}),0,ok.text());
  // A var removed from config would be deleted by wrangler deploy: it must be named too.
  const removed=dw({liveVars:{APP_ENV:'production',FLAG_A_ENABLED:'false',OLD_VAR:'x'}});
  assert.equal(await removed.go('deploy',`DEPLOY ${S} CHANGES NONE`),1);assert.match(removed.text(),/config_changes: OLD_VAR/);assert.deepEqual(removed.writes(),[]);
});

test('deploy refuses before any write when the state is not exactly as expected',async()=>{
  for(const [setup,code,extra] of [
    [{ledger:LOCAL.slice(0,3)},'PENDING_MIGRATIONS'],
    [{fail:{split:true}},'WORKER_NOT_SINGLE_VERSION'],
    [{fail:{status:true}},'WORKER_STATUS_UNREADABLE'],
    [{fail:{api:true}},'LIVE_SETTINGS_UNREADABLE'],
    [{fail:{dryRun:true}},'DRY_RUN_FAILED'],
    [{fail:{r2Put:true}},'RECORD_WRITE_FAILED'],
    [{},'RERUN_NOT_ALLOWED_DISPATCH_A_NEW_RUN',{attempt:'2'}],
    [{},'CONFIG_WORKER_NAME_MISMATCH',{config:{name:'other',vars:{}}}],
  ]){
    const w=dw(setup);assert.equal(await w.go('deploy',`DEPLOY ${S} CHANGES NONE`,extra),1,code);
    assert.match(w.text(),new RegExp(`stop: ${code}`),w.text());
    assert.equal(w.calls.includes('deploy'),false,code);noIds(w);
  }
  const w=dw({ledger:LOCAL.slice(0,3)});await w.go('deploy',`DEPLOY ${S} CHANGES NONE`);assert.match(w.text(),/pending_migrations: 0061_last\.sql/);
});

test('a lost deploy ACK is resolved by reading the live version, never by deploying again',async()=>{
  const changed=dw({fail:{deploy:true}});
  assert.equal(await changed.go('deploy',`DEPLOY ${S} CHANGES NONE`),0);assert.match(changed.text(),/deploy_ack: LOST \(live version changed\)/);
  assert.equal(changed.calls.filter(c=>c==='deploy').length,1);
  const same=dw({fail:{deploy:true,deployNoChange:true}});
  assert.equal(await same.go('deploy',`DEPLOY ${S} CHANGES NONE`),1);assert.match(same.text(),/deploy: FAIL \(live version unchanged after 3 reads\)/);
  assert.equal(same.calls.filter(c=>c==='deploy').length,1);
  const quiet=dw({fail:{deployNoChange:true}});assert.equal(await quiet.go('deploy',`DEPLOY ${S} CHANGES NONE`),1);assert.match(quiet.text(),/deploy: UNKNOWN/);
  // The prior version stays stored even when the follow-up record write fails.
  const rec=dw();
  rec.run=(orig=>(args,o)=>{if(args[0]==='r2'&&args[2]==='put'&&rec.r2.size>=1)throw Error('x');return orig(args,o);})(rec.run);
  assert.equal(await rec.go('deploy',`DEPLOY ${S} CHANGES NONE`),0);assert.match(rec.text(),/rollback_record_update: FAIL/);
  assert.equal(JSON.parse([...rec.r2.values()][0]).prior,V0);
  for(const w of [changed,same,quiet,rec])noIds(w);
});

test('deploy polls the live version up to three times before concluding',async()=>{
  // Status unreadable twice after the deploy, then readable: PASS after waiting.
  const slow=dw({fail:{statusFailures:2}});
  assert.equal(await slow.go('deploy',`DEPLOY ${S} CHANGES NONE`),0,slow.text());assert.deepEqual(slow.sleeps,[10000,10000]);
  assert.equal(slow.calls.filter(c=>c==='deploy').length,1);
  // Never readable: UNKNOWN with the instruction not to deploy again.
  const dark=dw({fail:{statusFailures:9}});
  assert.equal(await dark.go('deploy',`DEPLOY ${S} CHANGES NONE`),1);assert.match(dark.text(),/deploy: UNKNOWN — status unreadable after 3 reads; do not dispatch another deploy/);
  assert.equal(dark.calls.filter(c=>c==='deployments status --json').length,4,'one read before and three after the deploy');
  // Unchanged on every read: three reads, then FAIL/UNKNOWN; never a second deploy.
  const same=dw({fail:{deployNoChange:true}});
  assert.equal(await same.go('deploy',`DEPLOY ${S} CHANGES NONE`),1);assert.match(same.text(),/unchanged after 3 reads/);assert.deepEqual(same.sleeps,[10000,10000]);
  assert.equal(same.calls.filter(c=>c==='deploy').length,1);
  for(const w of [slow,dark,same])noIds(w);
});

test('rollback_worker returns to the recorded prior version only from that run\'s version',async()=>{
  const w=dw();await w.go('deploy',`DEPLOY ${S} CHANGES NONE`);w.lines.length=0;
  assert.equal(await w.go('rollback_worker',`ROLLBACK ${S} BEFORE RUN 44300000001`),0,w.text());
  assert.equal(w.live,V0);assert.ok(w.calls.some(c=>c.startsWith(`rollback ${V0} --yes`)));
  assert.match(w.text(),new RegExp(`live_version_sha256: ${sha256Hex(V0)}`));assert.match(w.text(),/rollback_worker: PASS/);noIds(w);
  // Already back, another deploy since, unknown run, wrong text: refused without a rollback call.
  for(const [prep,confirmation,code] of [
    [()=>{},`ROLLBACK ${S} BEFORE RUN 44300000001`,'ALREADY_AT_PRIOR_VERSION'],
    [x=>{x.live=V2;},`ROLLBACK ${S} BEFORE RUN 44300000001`,'LIVE_VERSION_NOT_FROM_THAT_RUN'],
    [()=>{},`ROLLBACK ${S} BEFORE RUN 1`,'RECORD_UNREADABLE'],
    [()=>{},`ROLLBACK 0000000 BEFORE RUN 44300000001`,'CONFIRMATION_MISMATCH'],
  ]){
    prep(w);const before=w.calls.filter(c=>c.startsWith('rollback')).length;w.lines.length=0;
    assert.equal(await w.go('rollback_worker',confirmation),1);assert.match(w.text(),new RegExp(`stop: ${code}`),w.text());
    assert.equal(w.calls.filter(c=>c.startsWith('rollback')).length,before,code);w.live=V0;
  }
  // A record without the deployed version cannot prove which version to replace.
  const x=dw();x.r2.set(`${BUCKET}/release-versions/44300000001.json`,JSON.stringify({sha:SHA,prior:V0,deployed:null}));x.live=V1;
  assert.equal(await x.go('rollback_worker',`ROLLBACK ${S} BEFORE RUN 44300000001`),1);assert.match(x.text(),/stop: DEPLOYED_VERSION_NOT_RECORDED/);
  const lost=dw();await lost.go('deploy',`DEPLOY ${S} CHANGES NONE`);lost.run=(o=>(a,p)=>{if(a[0]==='rollback'){o(a,p);throw Error('x');}return o(a,p);})(lost.run);lost.lines.length=0;
  assert.equal(await lost.go('rollback_worker',`ROLLBACK ${S} BEFORE RUN 44300000001`),0);assert.match(lost.text(),/rollback_ack: LOST/);
});

test('preflight reads every input and probes R2 without any D1 or Worker write',async()=>{
  const w=world();
  assert.equal(await w.go('preflight',`PREFLIGHT ${S}`),0,w.text());
  assert.match(w.text(),/ledger_head: 0023_stable_recovery_admission\.sql/);assert.match(w.text(),/pending_migrations: 1-9/);
  assert.match(w.text(),new RegExp(`expected_migrate_confirmation: MIGRATE ${S} FROM 0023 TO 0061`));
  assert.match(w.text(),new RegExp(`live_version_sha256: ${sha256Hex(V0)}`));assert.match(w.text(),/config_changes: NONE/);assert.match(w.text(),/dry_run: PASS/);assert.match(w.text(),/rollback_record_probe: PASS/);assert.match(w.text(),/preflight: PASS/);
  assert.equal(w.calls.some(c=>/^(d1 migrations|deploy$|rollback)/.test(c)),false);
  assert.deepEqual([...w.r2.keys()],[`${BUCKET}/release-versions/preflight-44300000001.json`]);
  assert.equal(w.live,V0);assert.deepEqual(w.ledger,LOCAL.slice(0,2));noIds(w);
  for(const [setup,code] of [[{fail:{api:true}},'LIVE_SETTINGS_UNREADABLE'],[{fail:{r2Put:true}},'RECORD_WRITE_FAILED'],[{fail:{split:true}},'WORKER_NOT_SINGLE_VERSION'],[{fail:{dryRun:true}},'DRY_RUN_FAILED']]){
    const x=world(setup);assert.equal(await x.go('preflight',`PREFLIGHT ${S}`),1);assert.match(x.text(),new RegExp(`stop: ${code}`));assert.equal(x.calls.some(c=>/^(d1 migrations|deploy$|rollback)/.test(c)),false);
  }
  const y=world();assert.equal(await y.go('preflight',`PREFLIGHT 0000000`),1);assert.deepEqual(y.calls,[]);
});

const CLAIM={spreadsheet_id:'sheet-synthetic',operation_token:'token-synthetic',notice_stamp:'stamp',notice_identity:'identity',created_at:'2026-11-14T00:00:00.000Z',phase:'OPERATION',review_reason:'STABLE_DAILY_REVIEW',claims:1};
test('review_fingerprint prints only the hash START_REVIEW computes, for exactly one matching claim',async()=>{
  const w=world({claims:[CLAIM]});
  assert.equal(await w.go('review_fingerprint',`FINGERPRINT ${S}`),0,w.text());
  // The operator hashes JSON.stringify([book,token,stamp,identity,created_at,phase,reason]).
  const want=sha256Hex(JSON.stringify(['sheet-synthetic','token-synthetic','stamp','identity','2026-11-14T00:00:00.000Z','OPERATION','STABLE_DAILY_REVIEW']));
  assert.equal(fingerprintOf(CLAIM),want);assert.match(w.text(),new RegExp(`review_fingerprint: ${want}`));
  for(const v of ['sheet-synthetic','token-synthetic','stamp','identity','2026-11-14'])assert.equal(w.text().includes(v),false,v);
  assert.equal(w.calls.every(c=>c.startsWith('d1 execute')),true);assert.equal(w.calls.length,1);
  for(const [claims,code] of [[[],'NOT_EXACTLY_ONE_MATCHING_CLAIM'],[[CLAIM,CLAIM],'NOT_EXACTLY_ONE_MATCHING_CLAIM'],[[{...CLAIM,claims:2}],'NOT_EXACTLY_ONE_MATCHING_CLAIM'],[[{...CLAIM,notice_identity:null}],'CLAIM_FIELD_MISSING']]){
    const x=world({claims});assert.equal(await x.go('review_fingerprint',`FINGERPRINT ${S}`),1);assert.match(x.text(),new RegExp(`stop: ${code}`));assert.doesNotMatch(x.text(),/review_fingerprint: [0-9a-f]/);
  }
  const bad=world({claims:[CLAIM]});assert.equal(await bad.go('review_fingerprint','FINGERPRINT 0000000'),1);assert.deepEqual(bad.calls,[]);
});

test('the fingerprint fields and order match startPrewriteReview and trigger 0031',()=>{
  const op=readFileSync(new URL('../src/admin/continuous-cutover-operator.ts',import.meta.url),'utf8');
  assert.ok(op.includes('JSON.stringify([book,c.operation_token,c.notice_stamp,c.notice_identity,c.created_at,c.phase,c.review_reason])'));
  const src=readFileSync(new URL('../scripts/prod-release.mjs',import.meta.url),'utf8');
  assert.ok(src.includes('JSON.stringify([c.spreadsheet_id,c.operation_token,c.notice_stamp,c.notice_identity,c.created_at,c.phase,c.review_reason])'));
  // The claim lookup uses spreadsheet_id = GOOGLE_SPREADSHEET_ID, so the row's id is the operator's book.
  assert.ok(op.includes("FROM stable_workbook_claims WHERE spreadsheet_id=? AND state='REVIEW' AND phase='OPERATION'"));
  assert.match(readFileSync(new URL('../migrations/0031_continuous_cutover_operator.sql',import.meta.url),'utf8'),/c\.review_reason='STABLE_DAILY_REVIEW'/);
});

test('unknown operations and invalid SHA stop with a fixed code',async()=>{
  const w=world();assert.equal(await w.go('nuke','x'),1);assert.match(w.text(),/## Production release: unknown\n- stop: UNKNOWN_OPERATION/);
  const bad=world();assert.equal(await runOperation('migrate',{run:bad.run,api:bad.api,local:LOCAL,env:{EXPECTED_SHA:'abc',CONFIRMATION:'x'},say:l=>bad.lines.push(l)}),1);assert.match(bad.text(),/stop: EXPECTED_SHA_INVALID/);
});

const issue348Flags=[
  'ISSUE348_ROUND_B_DAILY_PROOF_ENABLED','ISSUE348_ROUND_B_DAILY_READY_ENABLED',
  'ISSUE348_ROUND_B_DETAIL_ADMISSION_ENABLED','ISSUE348_ROUND_B_DETAIL_CONTINUATION_ENABLED','ISSUE348_ROUND_B_DETAIL_LEDGER_ENABLED',
  'ISSUE348_ROUND_B_DETAIL_PAUSE_ENABLED','ISSUE348_ROUND_B_DETAIL_PROOF_ENABLED','ISSUE348_ROUND_B_DETAIL_READY_ENABLED',
  'ISSUE348_ROUND_B_FINAL_ADMISSION_ENABLED','ISSUE348_ROUND_B_FINAL_CLOSE_ENABLED','ISSUE348_ROUND_B_FINAL_PAUSE_ENABLED','ISSUE348_ROUND_B_FINAL_PROOF_ENABLED',
  'ISSUE348_ROUND_B_RAW_ADMISSION_ENABLED','ISSUE348_ROUND_B_RAW_LEDGER_ENABLED',
  'ISSUE348_ROUND_B_RAW_PAUSE_ENABLED','ISSUE348_ROUND_B_RAW_PROOF_ENABLED','ISSUE348_ROUND_B_RAW_READY_ENABLED',
  'ISSUE348_ROUND_B_RESERVATION_ENABLED',
  'ISSUE348_ROUND_CLOSE_ENABLED','ISSUE348_ROUND_C_AFTER_B_ADOPTION_ENABLED','ISSUE348_ROUND_C_AFTER_B_ENABLED','ISSUE348_ROUND_C_DAILY_ENABLED','ISSUE348_ROUND_C_DAILY_PROOF_ENABLED','ISSUE348_ROUND_C_DAILY_READY_ENABLED','ISSUE348_ROUND_C_DETAIL_STAGES_V1_ENABLED','ISSUE348_ROUND_C_FINAL_ADMISSION_ENABLED','ISSUE348_ROUND_C_FINAL_NOTICE_ENABLED','ISSUE348_ROUND_C_FROM_PARK_ENABLED','ISSUE348_ROUND_C_PARK_ADOPTION_ENABLED','ISSUE348_ROUND_C_PARK_BRIDGE_ENABLED','ISSUE348_ROUND_C_PAUSE_ENABLED','ISSUE348_ROUND_C_RAW_ADMISSION_ENABLED',
  'ISSUE348_ROUND_C_RAW_LEDGER_ENABLED','ISSUE348_ROUND_C_RAW_PAUSE_ENABLED','ISSUE348_ROUND_C_RAW_PROOF_ENABLED','ISSUE348_ROUND_C_RAW_READY_ENABLED',
  'ISSUE348_ROUND_MIXED_CLOSE_ENABLED',
  'ISSUE348_ROUND_OPEN_ENABLED','ISSUE348_ROUND_ORIGIN_ENABLED','ISSUE348_ROUND_READ_ENABLED',
  'ISSUE348_ROUND_TYPED_STAGES_ENABLED',
];
const issue348Confirmation=`DEPLOY ${S} CHANGES ${issue348Flags.join(',')}`;
const issue348D1='12345678-1234-4321-8765-123456789abc';
const issue348Config={...CONFIG,d1_databases:[{binding:'DB',database_name:DB,database_id:issue348D1}],
  vars:{...CONFIG.vars,RUNTIME_MODE:'production',SHEETS_SYNC_ENABLED:'true',STABLE_PHASE1_ENABLED:'true',
    STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',STABLE_SHEETS_PACING_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',
    STABLE_RECOVERY_GATE_ENABLED:'false',MONTHLY_REPORT_OPERATOR_ENABLED:'true'}};
const issue348Ledger=localMigrations();
const issue348World=(extra={})=>world({
  local:issue348Ledger,ledger:issue348Ledger,liveVars:{...issue348Config.vars},
  extraBindings:[{type:'d1',name:'DB',database_id:issue348D1}],...extra,
});
const productionChange={state:'open',user:{login:'Eak-dev'},title:'[Production] Release #348',body:'Commit SHA: '+SHA};
const productionChangeUrl='https://api.github.com/repos/Eak-dev/malipang-shop/issues/438';
const issue348Options={config:issue348Config,verifyBackup:async()=>Date.now(),
  send:async url=>{
    if(url===productionChangeUrl)return Response.json(productionChange);
    assert.equal(url,'https://api.github.com/repos/Eak-dev/malipang-shop/git/ref/heads/main');
    return Response.json({ref:'refs/heads/main',object:{type:'commit',sha:SHA}});
  },
  env:{ISSUE348_ROUND_PROFILE:'true',ISSUE348_ROUND_OWNER_AND_FENCE:'true',
    EXPECTED_WORKER_VERSION_SHA256:sha256Hex(V0),GITHUB_REF:'refs/heads/main',GITHUB_SHA:SHA,
    GITHUB_REPOSITORY:'Eak-dev/malipang-shop',GITHUB_RUN_ATTEMPT:'1',GITHUB_TOKEN:'fixture',
    BACKUP_RUN_ID:'1234',PRODUCTION_CHANGE:'438'}};

test('#348 round profile is opt-in and deploys only the approved early round bindings',async()=>{
  const defaultWorld=issue348World();
  assert.equal(await defaultWorld.go('deploy',`DEPLOY ${S} CHANGES NONE`,{config:issue348Config}),0,defaultWorld.text());
  assert.equal(defaultWorld.calls.filter(call=>call.includes('--var')).length,0);

  const w=issue348World();
  const flags=issue348Flags.map(name=>`--var ${name}:true`).join(' ');
  assert.equal(await w.go('preflight',`PREFLIGHT ${S}`,issue348Options),0,w.text());
  assert.equal(w.deployed,false);
  assert.equal(await w.go('deploy',issue348Confirmation,issue348Options),0,w.text());
  assert.ok(w.calls.includes(`deploy --dry-run ${flags}`));
  assert.ok(w.calls.includes(`deploy ${flags}`));
  assert.equal(w.calls.filter(call=>call.startsWith('d1')&&!call.includes('FROM d1_migrations')).length,0);
  assert.deepEqual(JSON.parse(w.r2.get(`${BUCKET}/release-versions/44300000001.json`)),{sha:SHA,prior:V0,deployed:V1});
  assert.match(w.text(),/issue348_round_bindings: MATCH/);
  assert.match(w.text(),new RegExp(`- deployed_version_sha256: ${sha256Hex(V1)}\n- deploy: PASS`));
  for(const value of [V0,V1,issue348D1])assert.ok(!w.text().includes(value));
});

test('#348 refuses to mix the grouped profile with a configured individual DETAIL switch',async()=>{
  const config={...issue348Config,vars:{...issue348Config.vars,ISSUE348_ROUND_C_DETAIL_READY_ENABLED:'false'}};
  const w=issue348World({liveVars:{...config.vars}});
  assert.equal(await w.go('preflight',`PREFLIGHT ${S}`,{...issue348Options,config}),1);
  assert.match(w.text(),/ISSUE348_ROUND_CONFIG_DRIFT/);
  assert.equal(w.deployed,false);
});

test('#348 preflight counts proposed text variables and retained secrets before deploying',async()=>{
  const count=128-issue348Flags.length-Object.keys(issue348Config.vars).length-1;
  const secrets=Array.from({length:count},(_,i)=>({name:'TEST_SECRET_'+i,type:'secret_text'}));
  for(const excess of [false,true]){
    const bindings=[{type:'d1',name:'DB',database_id:issue348D1},...secrets];
    if(excess)bindings.push({type:'secret_text',name:'ONE_TOO_MANY'});
    const w=issue348World({extraBindings:bindings});
    assert.equal(await w.go('preflight',`PREFLIGHT ${S}`,issue348Options),excess?1:0,w.text());
    if(excess)assert.match(w.text(),/ISSUE348_ROUND_VARIABLE_LIMIT/);
    assert.equal(w.deployed,false);
  }
});

test('#348 round profile stops before Worker deployment on wrong authority, evidence, or config',async()=>{
  for(const [overrides,opt,code] of [
    [{},{env:{...issue348Options.env,ISSUE348_ROUND_OWNER_AND_FENCE:'false'}},'MODE_INVALID'],
    [{},{env:{...issue348Options.env,ISSUE348_ROUND_PROFILE:'false'}},'MODE_INVALID'],
    [{},{env:{...issue348Options.env,GITHUB_REF:'refs/heads/topic'}},'MODE_INVALID'],
    [{},{env:{...issue348Options.env,GITHUB_REPOSITORY:'fork/malipang-shop'}},'MODE_INVALID'],
    [{},{env:{...issue348Options.env,HISTORICAL_DAILY_PROBE:'true'}},'MODE_INVALID'],
    [{},{env:{...issue348Options.env,EXPECTED_WORKER_VERSION_SHA256:sha256Hex(V2)}},'WORKER_CHANGED'],
    [{},{env:{...issue348Options.env,BACKUP_RUN_ID:''}},'BACKUP_UNVERIFIED'],
    [{},{verifyBackup:async()=>Date.now()-3600001},'BACKUP_UNVERIFIED'],
    [{},{env:{...issue348Options.env,PRODUCTION_CHANGE:''}},'CHANGE_UNVERIFIED'],
    [{},{send:async()=>Response.json({...productionChange,body:'Commit SHA: '+'0'.repeat(40)})},'CHANGE_UNVERIFIED'],
    [{},{send:async url=>url===productionChangeUrl?Response.json(productionChange)
      :Response.json({ref:'refs/heads/main',object:{type:'commit',sha:'0'.repeat(40)}})},'MAIN_CHANGED'],
    [{ledger:issue348Ledger.slice(0,-1)},{},'LEDGER_MISMATCH'],
    [{extraBindings:[{type:'d1',name:'DB',database_id:V2}]},{},'CONFIG_DRIFT'],
    [{extraBindings:[{type:'d1',name:'DB',database_id:issue348D1},
      {type:'secret_text',name:'ISSUE348_ROUND_B_DAILY_READY_ENABLED'}]},{},'CONFIG_DRIFT'],
    [{liveVars:{...issue348Config.vars,ISSUE348_ROUND_C_RESERVATION_ENABLED:'true'}},{},'CONFIG_DRIFT'],
    [{liveVars:{...issue348Config.vars,FLAG_A_ENABLED:'true'}},{},'CONFIG_DRIFT'],
  ]){
    const w=issue348World(overrides);
    assert.equal(await w.go('deploy',issue348Confirmation,{...issue348Options,...opt}),1,w.text());
    assert.match(w.text(),new RegExp(`ISSUE348_ROUND_${code}`));
    assert.equal(w.deployed,false);
  }
  const w=issue348World();
  assert.equal(await w.go('migrate',`MIGRATE ${S} FROM 0128 TO 0129`,issue348Options),1);
  assert.deepEqual(w.calls,[]);
  let reads=0;
  const closed=issue348World();
  const send=async url=>{
    if(url===productionChangeUrl){
      reads++;
      return Response.json({...productionChange,state:reads===1?'open':'closed'});
    }
    return issue348Options.send(url);
  };
  assert.equal(await closed.go('deploy',issue348Confirmation,{...issue348Options,send}),1);
  assert.equal(reads,2);
  assert.equal(closed.deployed,false);
  assert.match(closed.text(),/ISSUE348_ROUND_CHANGE_UNVERIFIED/);
});

test('#348 round profile validates actual deployment identity and immutable binding readback',async()=>{
  for(const [fail,code] of [
    [{unrelatedDeploy:true},'DEPLOY_IDENTITY_UNVERIFIED'],
    [{bindingReadback:true},'READBACK_UNVERIFIED'],
  ]){
    const w=issue348World({fail});
    assert.equal(await w.go('deploy',issue348Confirmation,issue348Options),1,w.text());
    assert.match(w.text(),new RegExp(`ISSUE348_ROUND_${code}`));
    assert.doesNotMatch(w.text(),/- deploy: PASS/);
  }
});

test('the live wrangler.jsonc parses as the deploy config',()=>{
  const config=JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
  assert.equal(config.name,WORKER);
  assert.doesNotThrow(()=>varChanges(new Map(),config.vars));
});

test('release workflow is manual-only, main-only, gated, pinned and scopes the token to the script step',()=>{
  const wf=readFileSync(new URL('../.github/workflows/prod-release-migrate-deploy.yml',import.meta.url),'utf8');
  const on=wf.slice(wf.indexOf('\non:'),wf.indexOf('\npermissions:'));
  assert.match(on,/workflow_dispatch:/);assert.doesNotMatch(on,/\n {2}(push|pull_request|schedule|workflow_run):/);
  assert.match(wf,/if: github\.ref == 'refs\/heads\/main'/);assert.match(wf,/environment: production/);assert.match(wf,/permissions:\n {2}contents: read/);
  assert.match(wf,/npm ci --ignore-scripts/);assert.match(wf,/persist-credentials: false/);assert.match(wf,/group: malipang-release-control/);
  for(const line of wf.split('\n').filter(l=>/uses:/.test(l)))assert.match(line,/uses: [\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/,line);
  const job=wf.slice(wf.indexOf('\n  release:'),wf.indexOf('\n    steps:'));assert.doesNotMatch(job,/CLOUDFLARE_/,'token must not be set at job level');
  const steps=wf.split('\n      - ').slice(1);
  for(const step of steps){
    const usesToken=/CLOUDFLARE_API_TOKEN/.test(step),runsScript=/node scripts\/prod-release\.mjs/.test(step);
    assert.equal(usesToken,runsScript,step.split('\n')[0]);
    if(/MALIPANG_ADMIN_TOKEN/.test(step)&&!runsScript){
      assert.match(step,/^name: Verify live Payroll attendance report\n\s+if: inputs\.operation == 'deploy' && inputs\.verify_payroll_attendance_report\n/);
      assert.match(step,/node scripts\/verify-prod-payroll-attendance-report\.mjs "\$RUNNER_TEMP\/production-release-proof\.txt"/);
    }
    if(/run: .*\|/.test(step))assert.match(step,/shell: bash/);
  }
  // No wrangler call outside the script, so every write goes through its checks.
  assert.doesNotMatch(wf,/npx wrangler|wrangler (d1|deploy|rollback|r2|versions|secret)/);
  assert.match(wf,/\[ "\$EXPECTED_SHA" = "\$GITHUB_SHA" \]/);
  const inputs=[...on.matchAll(/^ {6}([a-z_0-9]+):$/gm)].map(m=>m[1]);
  assert.deepEqual(inputs,['operation','expected_sha','confirmation','historical_daily_probe',
   'historical_daily_settlement','historical_daily_pilot','historical_daily_serial_bridge',
   'historical_bridge_owner_and_fence','serial_held_raw_recovery_sha256','serial_held_raw_owner_and_fence',
   'pre_cutover_undo_recovery_sha256','pre_cutover_undo_owner_and_fence',
   'historical_expense_recovery_sha256','historical_expense_owner_and_fence',
   'issue348_round_profile','issue348_round_owner_and_fence','issue348_production_change',
   'expected_worker_version_sha256','backup_run_id','verify_payroll_attendance_report']);
  assert.match(wf,/permissions:\n {2}contents: read\n {2}actions: read\n {2}issues: read/);
  assert.match(wf,/name: Verify current main for historical activation\n\s+if: inputs\.historical_daily_settlement \|\| inputs\.historical_daily_pilot \|\| inputs\.historical_daily_serial_bridge \|\| inputs\.serial_held_raw_recovery_sha256 != ''[\s\S]+git ls-remote origin refs\/heads\/main/);
  assert.match(wf,/MALIPANG_HISTORICAL_DAILY_PROBE: \$\{\{ \(inputs\.historical_daily_probe \|\| inputs\.historical_daily_settlement \|\| inputs\.historical_daily_pilot \|\| inputs\.historical_daily_serial_bridge\) && secrets\.MALIPANG_HISTORICAL_DAILY_PROBE \|\| '' \}\}/);
  assert.match(wf,/MALIPANG_ADMIN_TOKEN: \$\{\{ \(inputs\.historical_daily_pilot \|\| inputs\.historical_daily_serial_bridge\) && secrets\.MALIPANG_ADMIN_TOKEN \|\| '' \}\}/);
});

test('the workflow pins confirmation, modes, version hash and backup inputs',()=>{
  const wf=readFileSync(new URL('../.github/workflows/prod-release-migrate-deploy.yml',import.meta.url),'utf8');
  const script=wf.slice(wf.indexOf('set -euo pipefail'),wf.indexOf('      - uses: actions/checkout')).split('\n').map(l=>l.replace(/^ {10}/,'')).join('\n');
  const check=(operation,confirmation,sha=SHA,mode='false',extra={})=>{
    const r=JSON.parse(JSON.stringify(process.env));
    return import('node:child_process').then(({spawnSync})=>spawnSync('bash',['-c',script],{env:{...r,EXPECTED_SHA:sha,GITHUB_SHA:SHA,OPERATION:operation,CONFIRMATION:confirmation,HISTORICAL_DAILY_PROBE:mode,HISTORICAL_DAILY_SETTLEMENT:'false',HISTORICAL_DAILY_PILOT:'false',HISTORICAL_DAILY_SERIAL_BRIDGE:'false',GITHUB_REF:'refs/heads/main',...extra}}).status);
  };
  const release={HISTORICAL_DAILY_SETTLEMENT:'true',GITHUB_RUN_ATTEMPT:'1',EXPECTED_WORKER_VERSION_SHA256:sha256Hex(V0)};
  const pilot={...release,HISTORICAL_DAILY_SETTLEMENT:'false',HISTORICAL_DAILY_PILOT:'true'};
  const bridge={...release,HISTORICAL_DAILY_SETTLEMENT:'false',HISTORICAL_DAILY_SERIAL_BRIDGE:'true',
   HISTORICAL_BRIDGE_OWNER_AND_FENCE:'true'};
  const heldRaw={...release,HISTORICAL_DAILY_SETTLEMENT:'false',
   SERIAL_HELD_RAW_RECOVERY_SHA256:heldRawPin,SERIAL_HELD_RAW_OWNER_AND_FENCE:'true'};
  return Promise.all([
    check('preflight',`PREFLIGHT ${S}`,SHA,'false',heldRaw).then(s=>assert.equal(s,0)),
    check('preflight',`PREFLIGHT ${S}`,SHA,'false',{...heldRaw,SERIAL_HELD_RAW_RECOVERY_SHA256:''}).then(s=>assert.notEqual(s,0)),
    check('preflight',`PREFLIGHT ${S}`,SHA,'false',{...heldRaw,SERIAL_HELD_RAW_OWNER_AND_FENCE:'false'}).then(s=>assert.notEqual(s,0)),
    check('preflight',`PREFLIGHT ${S}`,SHA,'false',{...heldRaw,HISTORICAL_DAILY_SERIAL_BRIDGE:'true'}).then(s=>assert.notEqual(s,0)),
    check('preflight',`PREFLIGHT ${S}`,SHA,'false',{...heldRaw,GITHUB_REF:'refs/heads/legacy'}).then(s=>assert.notEqual(s,0)),
    check('deploy',heldRawConfirmation,SHA,'false',heldRaw).then(s=>assert.notEqual(s,0)),
    check('deploy',heldRawConfirmation,SHA,'false',{...heldRaw,BACKUP_RUN_ID:'1234'}).then(s=>assert.equal(s,0)),
    check('deploy',`DEPLOY ${S} CHANGES NONE`,SHA,'false',{...heldRaw,BACKUP_RUN_ID:'1234'}).then(s=>assert.notEqual(s,0)),
    check('rollback_worker',`ROLLBACK ${S} BEFORE RUN 44300000001`,SHA,'false',heldRaw).then(s=>assert.notEqual(s,0)),
    check('preflight',`PREFLIGHT ${S}`,SHA,'false',issue348Options.env).then(s=>assert.equal(s,0)),
    check('preflight',`PREFLIGHT ${S}`,SHA,'true',issue348Options.env).then(s=>assert.notEqual(s,0)),
    check('preflight',`PREFLIGHT ${S}`,SHA,'false',{...issue348Options.env,ISSUE348_ROUND_OWNER_AND_FENCE:'false'}).then(s=>assert.notEqual(s,0)),
    check('migrate',`MIGRATE ${S} FROM 0128 TO 0129`,SHA,'false',issue348Options.env).then(s=>assert.notEqual(s,0)),
    check('deploy',issue348Confirmation,SHA,'false',{...issue348Options.env,BACKUP_RUN_ID:''}).then(s=>assert.notEqual(s,0)),
    check('deploy',issue348Confirmation,SHA,'false',{...issue348Options.env,GITHUB_RUN_ATTEMPT:'1'}).then(s=>assert.equal(s,0)),
    check('migrate',`MIGRATE ${S} FROM 0023 TO 0061`).then(s=>assert.equal(s,0)),
    check('preflight',`PREFLIGHT ${S}`).then(s=>assert.equal(s,0)),
    check('preflight',`PREFLIGHT ${S}`,SHA,'true').then(s=>assert.equal(s,0)),
    check('preflight',`PREFLIGHT ${S}`,SHA,'false',release).then(s=>assert.equal(s,0)),
    check('preflight',`PREFLIGHT ${S}`,SHA,'true',release).then(s=>assert.notEqual(s,0)),
    check('preflight',`PREFLIGHT ${S}`,SHA,'false',{...release,GITHUB_RUN_ATTEMPT:'2'}).then(s=>assert.notEqual(s,0)),
    check('deploy',`DEPLOY ${S} CHANGES ${settleChanges}`,SHA,'false',{...release,BACKUP_RUN_ID:''}).then(s=>assert.notEqual(s,0)),
    check('deploy',`DEPLOY ${S} CHANGES ${settleChanges}`,SHA,'false',{...release,BACKUP_RUN_ID:'1234'}).then(s=>assert.equal(s,0)),
    check('preflight',`PREFLIGHT ${S}`,SHA,'false',pilot).then(s=>assert.equal(s,0)),
    check('preflight',`PREFLIGHT ${S}`,SHA,'true',pilot).then(s=>assert.notEqual(s,0)),
    check('preflight',`PREFLIGHT ${S}`,SHA,'false',{...pilot,HISTORICAL_DAILY_SETTLEMENT:'true'}).then(s=>assert.notEqual(s,0)),
    check('migrate',`MIGRATE ${S} FROM 0023 TO 0061`,SHA,'false',pilot).then(s=>assert.notEqual(s,0)),
    check('deploy',pilotConfirmation,SHA,'false',{...pilot,BACKUP_RUN_ID:''}).then(s=>assert.notEqual(s,0)),
    check('deploy',pilotConfirmation,SHA,'false',{...pilot,BACKUP_RUN_ID:'1234'}).then(s=>assert.equal(s,0)),
    check('preflight',`PREFLIGHT ${S}`,SHA,'false',bridge).then(s=>assert.equal(s,0)),
    check('preflight',`PREFLIGHT ${S}`,SHA,'true',bridge).then(s=>assert.notEqual(s,0)),
    check('preflight',`PREFLIGHT ${S}`,SHA,'false',{...bridge,HISTORICAL_DAILY_PILOT:'true'}).then(s=>assert.notEqual(s,0)),
    check('preflight',`PREFLIGHT ${S}`,SHA,'false',{...bridge,HISTORICAL_BRIDGE_OWNER_AND_FENCE:'false'}).then(s=>assert.notEqual(s,0)),
    check('preflight',`PREFLIGHT ${S}`,SHA,'false',{...bridge,GITHUB_REF:'refs/heads/legacy'}).then(s=>assert.notEqual(s,0)),
    check('preflight',`PREFLIGHT ${S}`,SHA,'false',{...bridge,GITHUB_RUN_ATTEMPT:'2'}).then(s=>assert.notEqual(s,0)),
    check('migrate',`MIGRATE ${S} FROM 0023 TO 0061`,SHA,'false',bridge).then(s=>assert.notEqual(s,0)),
    check('deploy',bridgeConfirmation,SHA,'false',{...bridge,BACKUP_RUN_ID:''}).then(s=>assert.notEqual(s,0)),
    check('deploy',bridgeConfirmation,SHA,'false',{...bridge,BACKUP_RUN_ID:'1234'}).then(s=>assert.equal(s,0)),
    check('migrate',`MIGRATE ${S} FROM 0023 TO 0061`,SHA,'true').then(s=>assert.notEqual(s,0)),
    check('review_fingerprint',`FINGERPRINT ${S}`).then(s=>assert.equal(s,0)),
    check('preflight',`PREFLIGHT ${S} x`).then(s=>assert.notEqual(s,0)),
    check('review_fingerprint',`PREFLIGHT ${S}`).then(s=>assert.notEqual(s,0)),
    check('deploy',`DEPLOY ${S} CHANGES NONE`).then(s=>assert.equal(s,0)),
    check('deploy',`DEPLOY ${S} CHANGES A_ENABLED,B_VAR`).then(s=>assert.equal(s,0)),
    check('rollback_worker',`ROLLBACK ${S} BEFORE RUN 44300000001`).then(s=>assert.equal(s,0)),
    check('migrate',`DEPLOY ${S} CHANGES NONE`).then(s=>assert.notEqual(s,0)),
    check('deploy',`DEPLOY ${S} CHANGES NONE; rm -rf /`).then(s=>assert.notEqual(s,0)),
    check('deploy',`DEPLOY 0000000 CHANGES NONE`).then(s=>assert.notEqual(s,0)),
    check('migrate',`MIGRATE ${S} FROM 0023 TO 0061`,'0'.repeat(40)).then(s=>assert.notEqual(s,0)),
    check('other','x').then(s=>assert.notEqual(s,0)),
  ]);
});
