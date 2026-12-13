import {createHash,randomUUID} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import evidence from '../dist/admin/exact-daily-proof-evidence.js';
import settlement from '../dist/admin/exact-daily-settlement.js';
import mixedRound from '../dist/admin/serial-round-mixed-result.js';
import {readProductionJobEvidence,requireVerifiedBackup} from './prod-monthly-report.mjs';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

const repository='eak-dev/malipang-shop';
const github='https://api.github.com/repos/Eak-dev/malipang-shop';
const digest=/^[a-f0-9]{64}$/;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const number=/^[1-9][0-9]{0,19}$/;
const {DAILY_FAILED_INCIDENT_EVIDENCE_SQL,readFailedDailyIncidentEvidence}=evidence;
const fail=code=>{throw new Error('ISSUE348_'+code);};
const hash=value=>createHash('sha256').update(value).digest('hex');
const originPhases=['PREPARE','SETTLE'];
const roundPhases=['ROUND_READ','ROUND_PREPARE_CLOSE','ROUND_CLOSE'];
const protectedPhases=[...originPhases,'ROUND_PREPARE_CLOSE','ROUND_CLOSE'];

export function originApprovalDigest(env,databaseId,workbookSha256){
  return hash(JSON.stringify(['malipang-348-origin-approval-v1',env.EXPECTED_SHA,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,
    env.ORIGIN_FINGERPRINT,env.ORIGIN_PREIMAGE_SHA256,env.ORIGIN_WRITER_SHA256,env.ORIGIN_FENCE_SHA256]));
}

export function validateOriginInputs(env){
  const {ORIGIN_PHASE:phase,EXPECTED_SHA:sha}=env;
  if(!['INSPECT','READBACK',...originPhases,...roundPhases].includes(phase)||!/^[a-f0-9]{40}$/.test(sha)||
     sha!==env.GITHUB_SHA||env.GITHUB_REF!=='refs/heads/main'||env.GITHUB_REPOSITORY?.toLowerCase()!==repository||
     env.GITHUB_RUN_ATTEMPT!=='1'||!digest.test(env.EXPECTED_WORKER_VERSION_SHA256))fail('PIN_REQUIRED');
  if(phase!=='INSPECT'&&!digest.test(env.ORIGIN_FINGERPRINT))fail('FINGERPRINT_REQUIRED');
  if(roundPhases.includes(phase)&&!digest.test(env.ROUND_ID_SHA256))fail('ROUND_PIN_REQUIRED');
  if(protectedPhases.includes(phase)&&(!number.test(env.PRODUCTION_CHANGE)||!number.test(env.DEPLOY_RUN_ID)||
     !number.test(env.BACKUP_RUN_ID)||env.OWNER_SUPERVISING!=='true'))fail('APPROVAL_REQUIRED');
  if(['SETTLE','ROUND_CLOSE'].includes(phase)&&
     env.ORIGIN_CONFIRMATION!=='OWNER APPROVES #348 '+phase+' '+sha.slice(0,7))fail('APPROVAL_REQUIRED');
  if(phase==='ROUND_CLOSE'&&!digest.test(env.ROUND_RESULT_SHA256))fail('ROUND_PROOF_PIN_REQUIRED');
  if(originPhases.includes(phase)&&(env.EXTERNAL_WRITERS_FENCED!=='true'||
     ![env.ORIGIN_PREIMAGE_SHA256,env.ORIGIN_FENCE_SHA256,env.ORIGIN_WRITER_SHA256].every(value=>digest.test(value))))fail('APPROVAL_REQUIRED');
  if(!/^[a-f0-9]{32}$/.test(env.CLOUDFLARE_ACCOUNT_ID)||!env.CLOUDFLARE_API_TOKEN||!env.GITHUB_TOKEN||
     (protectedPhases.includes(phase)&&!(env.MALIPANG_ADMIN_TOKEN?.length>=32)))fail('AUTH_UNAVAILABLE');
  const url=URL.parse(env.MALIPANG_WORKER_URL||'');
  if(!url||url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)fail('WORKER_URL_INVALID');
  return {phase,sha,base:url.origin};
}

// Only this operator writes grants. D1 rechecks the exact incident in the same
// INSERT; the Worker independently verifies the full fingerprint and postimage.
const insertGrant='INSERT INTO issue348_round_origin_grants(grant_id,spreadsheet_id,worker_version,writer_sha256,external_fence_sha256,'+
  'notice_sheet_id,daily_sheet_id,daily_sheet_name,fingerprint,job_id,expense_id,source_revision,source_digest,preimage_digest,expires_at)\n'+
  "SELECT ?,e.spreadsheet_id,?,?,?,k.legacy_sheet_id,e.sheet_id,e.sheet_name,?,e.job_id,e.entity_id,e.source_revision,e.source_digest,?,"+
  "strftime('%Y-%m-%dT%H:%M:%fZ','now','+10 minutes') FROM ("+DAILY_FAILED_INCIDENT_EVIDENCE_SQL+") e "+
  "JOIN continuous_daily_cutovers k ON k.spreadsheet_id=e.spreadsheet_id AND k.state='ACTIVE' "+
  "AND k.continuous_sheet_id=e.sheet_id AND k.continuous_sheet_name=e.sheet_name "+
  "WHERE e.projection_state='IN_FLIGHT' AND e.source_version=1 AND e.job_id=? AND e.claim_token=? AND e.failed_id=? AND e.source_revision=CAST(? AS INTEGER) "+
  "AND e.source_digest=? AND k.legacy_sheet_id=CAST(? AS INTEGER) "+
  "AND NOT EXISTS(SELECT 1 FROM issue348_round_origin_grants g WHERE g.spreadsheet_id=e.spreadsheet_id AND g.fingerprint=?) "+
  "AND NOT EXISTS(SELECT 1 FROM admin_audit a WHERE a.entity_key=e.entity_id AND a.action='ISSUE296_HISTORICAL_DAILY_SETTLED') "+
  'RETURNING grant_id';

export async function runOrigin(env,send=fetch){
  const {phase,sha,base}=validateOriginInputs(env);
  const config=JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
  const database=config.d1_databases?.find(item=>item.binding==='DB'&&item.database_name==='malipang-v5-2');
  if(config.name!=='malipang-backend-v5-2'||!uuid.test(database?.database_id))fail('BINDINGS_INVALID');

  const get=async(url,token,body,code)=>{
    const response=await send(url,{method:body?'POST':'GET',
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      ...body?{body:JSON.stringify(body)}:{},redirect:'error',signal:AbortSignal.timeout(30000)});
    if(!response.ok)fail(code);
    return response.json();
  };
  const gh=path=>get(github+path,env.GITHUB_TOKEN,undefined,'GITHUB_UNAVAILABLE');
  const verifyMain=async()=>{
    const ref=await gh('/git/ref/heads/main');
    if(ref.ref!=='refs/heads/main'||ref.object?.type!=='commit'||ref.object.sha!==sha)fail('MAIN_DRIFT');
  };
  const cloudflare='https://api.cloudflare.com/client/v4/accounts/'+env.CLOUDFLARE_ACCOUNT_ID;
  const cf=(path,body)=>get(cloudflare+path,env.CLOUDFLARE_API_TOKEN,body,'CLOUDFLARE_UNAVAILABLE');
  const liveVersion=async()=>{
    const data=await cf('/workers/scripts/'+config.name+'/deployments?per_page=2');
    const versions=data.result?.deployments?.[0]?.versions;
    const id=versions?.[0]?.version_id;
    if(data.success!==true||versions?.length!==1||versions[0].percentage!==100||!uuid.test(id)||
       hash(id)!==env.EXPECTED_WORKER_VERSION_SHA256)fail('WORKER_DRIFT');
    return id;
  };
  const verifyProfile=async(version,extra={})=>{
    const data=await cf('/workers/scripts/'+config.name+'/versions/'+version);
    const bindings=data.result?.resources?.bindings;
    const expected={ISSUE348_ROUND_ORIGIN_ENABLED:'true',STABLE_RECOVERY_GATE_ENABLED:'false',
      MONTHLY_REPORT_OPERATOR_ENABLED:'true',APP_ENV:'production',RUNTIME_MODE:'production',...extra};
    const db=Array.isArray(bindings)?bindings.filter(binding=>binding.name==='DB'):[];
    if(data.success!==true||data.result?.id!==version||!Array.isArray(bindings)||db?.length!==1||
       db[0].type!=='d1'||(db[0].database_id??db[0].id)!==database.database_id||
       Object.entries(expected).some(([name,value])=>{
      const found=bindings.filter(binding=>binding.name===name);
      return found.length!==1||found[0].type!=='plain_text'||found[0].text!==value;
    }))fail('PROFILE_DRIFT');
  };
  const d1=async(sql,params=[])=>{
    const data=await cf('/d1/database/'+database.database_id+'/query',{sql,params:params.map(String)});
    const first=data.result?.[0];
    if(data.success!==true||data.result?.length!==1||first?.success!==true||!Array.isArray(first.results))fail('D1_UNVERIFIED');
    return first.results;
  };

  await verifyMain();
  let backupCreatedAt;
  if(protectedPhases.includes(phase)){
    const change=await gh('/issues/'+env.PRODUCTION_CHANGE);
    const approvedSha=new RegExp('^\\s*(?:[-*]\\s*)?(?:Commit SHA|Approved commit):\\s*'+sha+'\\s*$','im');
    if(change.state!=='open'||change.pull_request||change.user?.login?.toLowerCase()!=='eak-dev'||
       !change.title?.startsWith('[Production]')||
       !/(^|[^0-9])#348\b/.test((change.title||'')+'\n'+(change.body||''))||
       !approvedSha.test(change.body||''))fail('CHANGE_UNVERIFIED');
    const deployment=await readProductionJobEvidence(env,send,env.DEPLOY_RUN_ID,'release').catch(()=>fail('DEPLOYMENT_UNVERIFIED'));
    const deployedHashes=[...deployment.log.matchAll(/- deployed_version_sha256: ([a-f0-9]{64})(?:\r?\n|$)/g)];
    if(deployment.run.path!=='.github/workflows/prod-release-migrate-deploy.yml'||
       deployment.run.event!=='workflow_dispatch'||deployment.run.head_sha!==sha||deployment.run.status!=='completed'||
       deployment.run.conclusion!=='success'||deployment.job.status!=='completed'||deployment.job.conclusion!=='success'||
       !deployment.job.steps?.some(step=>step.name==='Release operation'&&step.conclusion==='success')||
       !/- deploy: PASS(?:\r?\n|$)/.test(deployment.log)||deployedHashes.length!==1||
       deployedHashes[0][1]!==env.EXPECTED_WORKER_VERSION_SHA256)fail('DEPLOYMENT_UNVERIFIED');
    backupCreatedAt=await requireVerifiedBackup(env,send,HISTORICAL_BACKUP_MAX_AGE_MS);
  }
  const version=await liveVersion();
  const migrations=readdirSync(new URL('../migrations/',import.meta.url)).filter(name=>/^\d{4}_.+\.sql$/.test(name)).sort();
  const applied=(await d1('SELECT name FROM d1_migrations ORDER BY id')).map(row=>row.name);
  if(applied.length!==migrations.length||applied.some((name,index)=>name!==migrations[index]))fail('LEDGER_DRIFT');

  const fingerprint=env.ORIGIN_FINGERPRINT;
  const DB={prepare:sql=>{
    const rows=params=>d1(sql,params);
    const statement=params=>({first:async()=>(await rows(params))[0]??null,
      all:async()=>({success:true,results:await rows(params)})});
    return {...statement([]),bind:(...params)=>statement(params)};
  }};
  const admin=async request=>{
    const reply=await send(base+'/admin/stable-sync/serial-round-recovery',{
      method:'POST',headers:{authorization:'Bearer '+env.MALIPANG_ADMIN_TOKEN,'content-type':'application/json',
        'x-malipang-expected-worker-version':version},body:JSON.stringify(request),
      redirect:'error',signal:AbortSignal.timeout(240000),
    });
    return {ok:reply.ok,body:await reply.json()};
  };
  const getScope=async()=>{
    const scope=await admin({action:'READ_SCOPED_ORIGIN_SCOPE'});
    if(!scope.ok||scope.body.ok!==true||scope.body.outcome!=='SCOPE_VERIFIED'||scope.body.servedVersion!==version)fail('SCOPE_DRIFT');
    return scope.body;
  };
  const requireOwnerApproval=async approval=>{
    const comments=await gh('/issues/'+env.PRODUCTION_CHANGE+'/comments?per_page=100');
    if(!Array.isArray(comments)||!comments.some(comment=>comment.user?.login?.toLowerCase()==='eak-dev'&&
       comment.author_association==='OWNER'&&comment.body?.split(/\r?\n/).some(line=>line.trim()===approval)))fail('ORIGIN_APPROVAL_UNVERIFIED');
  };
  const preflightWrite=async()=>{
    await verifyMain();
    await liveVersion();
    if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  };

  if(roundPhases.includes(phase)){
    const matches=await d1(`SELECT s.round_id, s.spreadsheet_id, r.state FROM serial_pilot_release_round_scopes s
      JOIN serial_pilot_rounds r ON r.round_id=s.round_id AND r.state IN ('OPEN','CLOSED')
      WHERE s.fingerprint=? ORDER BY s.round_id LIMIT 101`,[fingerprint]);
    if(matches.length>100)fail('ROUND_AMBIGUOUS');
    const matched=matches.filter(row=>uuid.test(row.round_id)&&hash(row.round_id)===env.ROUND_ID_SHA256);
    if(matched.length===0)return {status:'ROUND_NOT_OBSERVED'};
    if(matched.length!==1||!matched[0].spreadsheet_id)fail('ROUND_UNVERIFIED');
    const selected=matched[0],scope=[selected.round_id,selected.spreadsheet_id,fingerprint];
    const sealed=await mixedRound.readMixedReleaseRound(DB,scope);
    if(sealed){
      if(phase==='ROUND_CLOSE'&&sealed.resultDigest!==env.ROUND_RESULT_SHA256)fail('ROUND_PROOF_DRIFT');
      return {status:'ROUND_CLOSED',resultDigest:sealed.resultDigest};
    }
    if(phase==='ROUND_READ')return {status:'ROUND_RESULT_NOT_OBSERVED'};

    await verifyProfile(version,{ISSUE348_ROUND_READ_ENABLED:'true',ISSUE348_ROUND_CLOSE_ENABLED:'true',
      ISSUE348_ROUND_MIXED_CLOSE_ENABLED:'true'});
    const workbook=hash(selected.spreadsheet_id);
    if((await getScope()).workbookSha256!==workbook)fail('SCOPE_DRIFT');
    const command={roundId:selected.round_id,fingerprint};
    const preview=await admin({action:'PREPARE_ROUND_CLOSE',...command});
    const resultDigest=preview.body.resultDigest;
    if(!preview.ok||preview.body.ok!==true||preview.body.servedVersion!==version||
       preview.body.outcome!=='READY'||!digest.test(resultDigest))fail('ROUND_NOT_READY');
    const pending=await mixedRound.readMixedCloseCandidate(DB,scope);
    if(!pending||pending.resultDigest!==resultDigest)fail('ROUND_PROOF_DRIFT');
    const approvalSha256=hash(JSON.stringify(['malipang-348-round-close-approval-v1',sha,env.EXPECTED_WORKER_VERSION_SHA256,
      env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,database.database_id,workbook,fingerprint,
      env.ROUND_ID_SHA256,resultDigest]));
    if(phase==='ROUND_PREPARE_CLOSE')return {status:'ROUND_READY',resultDigest,approvalSha256};
    if(resultDigest!==env.ROUND_RESULT_SHA256)fail('ROUND_PROOF_DRIFT');
    await requireOwnerApproval('Approved #348 round close SHA-256: '+approvalSha256);
    await preflightWrite();
    const grants=await d1('SELECT grant_digest FROM serial_pilot_release_round_close_grants WHERE round_id=?',[selected.round_id]);
    if(grants.length!==0)fail('ROUND_READBACK_REQUIRED');
    if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
    const backupExpiresAt=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
    try{
      const issued=await d1(`INSERT INTO serial_pilot_release_round_close_grants
        (grant_digest,round_id,spreadsheet_id,fingerprint,result_digest,worker_version,expires_at)
        SELECT ?,m.round_id,m.spreadsheet_id,m.fingerprint,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now','+10 minutes')
        FROM serial_pilot_release_round_mixed_ready m WHERE m.round_id=? AND m.spreadsheet_id=? AND m.fingerprint=?
          AND m.revision=CAST(? AS INTEGER) AND m.member_evidence=?
          AND strftime('%Y-%m-%dT%H:%M:%fZ','now')<=?
          AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_close_grants g WHERE g.round_id=m.round_id)
        RETURNING grant_digest`,[approvalSha256,resultDigest,version,...scope,pending.revision,pending.member_evidence,backupExpiresAt]);
      if(issued.length!==1||issued[0].grant_digest!==approvalSha256)fail('ROUND_READBACK_REQUIRED');
      await preflightWrite();
      const reply=await admin({action:'CLOSE_ROUND',...command,expectedResultDigest:resultDigest,closeGrantDigest:approvalSha256});
      const stored=await mixedRound.readMixedReleaseRound(DB,scope);
      if(!reply.ok||reply.body.ok!==true||reply.body.outcome!=='CLOSED'||reply.body.servedVersion!==version||
         reply.body.resultDigest!==resultDigest||stored?.resultDigest!==resultDigest)fail('ROUND_READBACK_REQUIRED');
      return {status:'ROUND_CLOSED',resultDigest};
    }catch{
      fail('ROUND_READBACK_REQUIRED');
    }
  }

  if(phase==='READBACK'){
    // The original grant and receipt belong to canonical D1 even if the
    // Worker has since changed version, profile, database or active workbook.
    const grants=await d1('SELECT grant_id, worker_version, preimage_digest FROM issue348_round_origin_grants WHERE fingerprint=? LIMIT 2',[fingerprint]);
    if(grants.length===0)return {status:'NO_GRANT'};
    if(grants.length!==1||!uuid.test(grants[0].grant_id))fail('GRANT_AMBIGUOUS');
    const rows=await d1(`SELECT r.grant_id FROM issue348_round_origin_receipts r
      JOIN issue348_round_origin_grants g ON g.grant_id=r.grant_id AND g.spreadsheet_id=r.spreadsheet_id
        AND g.fingerprint=r.fingerprint AND g.job_id=r.job_id AND g.expense_id=r.expense_id
        AND g.source_revision=r.source_revision AND g.source_digest=r.source_digest
        AND g.preimage_digest=r.preimage_digest AND g.external_fence_sha256=r.external_fence_sha256
        AND g.worker_version=r.worker_version
      WHERE r.grant_id=? AND r.fingerprint=?`,[grants[0].grant_id,fingerprint]);
    if(rows.length===1&&rows[0].grant_id===grants[0].grant_id)return {status:'SETTLED'};
    if(rows.length===0){
      const exists=await d1('SELECT 1 AS present FROM issue348_round_origin_receipts WHERE grant_id=?',[grants[0].grant_id]);
      if(exists.length===0)return {status:'RECEIPT_NOT_OBSERVED'};
    }
    fail('READBACK_UNVERIFIED');
  }

  const cutovers=await d1("SELECT spreadsheet_id, legacy_sheet_id, continuous_sheet_id, continuous_sheet_name FROM continuous_daily_cutovers WHERE state='ACTIVE' LIMIT 2");
  if(cutovers.length!==1||!cutovers[0].spreadsheet_id)fail('CUTOVER_UNVERIFIED');
  const cutover=cutovers[0],book=cutover.spreadsheet_id;
  const findGrant=async()=>d1('SELECT grant_id, worker_version, preimage_digest FROM issue348_round_origin_grants WHERE spreadsheet_id=? AND fingerprint=? LIMIT 2',[book,fingerprint]);
  const isExactReceipt=(reply,grant)=>reply.ok&&reply.body.ok===true&&reply.body.outcome==='SETTLED'&&
    reply.body.servedVersion===version&&reply.body.receipt?.grantId===grant.grant_id&&
    reply.body.receipt.fingerprint===fingerprint&&reply.body.receipt.workerVersion===grant.worker_version&&
    reply.body.receipt.preimageDigest===grant.preimage_digest;

  const original=await readFailedDailyIncidentEvidence({DB,GOOGLE_SPREADSHEET_ID:book},phase==='INSPECT'?undefined:fingerprint);
  const matching=original&&original.source_version===1&&original.sheet_id===cutover.continuous_sheet_id&&
    original.sheet_name===cutover.continuous_sheet_name;
  const historical=matching&&(await d1("SELECT 1 AS present FROM admin_audit WHERE entity_key=? AND action='ISSUE296_HISTORICAL_DAILY_SETTLED' LIMIT 1",[original.entity_id])).length!==0;
  if(phase==='INSPECT'){
    if(!matching||historical)return {status:'NO_ELIGIBLE_A'};
    const fingerprintSha256=await evidence.failedDailyIncidentFingerprint(original);
    if(original.projection_state==='IN_FLIGHT')return {status:'ORIGIN_FOUND',fingerprintSha256};
    if(original.projection_state!=='VERIFIED')return {status:'NO_ELIGIBLE_A'};
    const images=await d1("SELECT preimage_digest FROM stable_expense_projection_preimages WHERE spreadsheet_id=? "+
      "AND entity_type='EXPENSE' AND projection='DAILY' AND entity_id=? AND sheet_id=CAST(? AS INTEGER) AND sheet_name=? "+
      "AND source_version=1 AND source_digest=? AND preimage_width=CAST(? AS INTEGER)",
      [book,original.entity_id,original.sheet_id,original.sheet_name,original.source_digest,original.before_columns]);
    if(images.length!==1||!digest.test(images[0].preimage_digest))return {status:'NO_ELIGIBLE_A'};
    const guard=settlement.verifiedHeldDailyGuard(original,images[0].preimage_digest);
    const rows=await d1(`SELECT 1 AS present WHERE ${guard.sql}`,guard.args);
    return rows.length===1?{status:'ORIGIN_VERIFIED',fingerprintSha256,preimageSha256:images[0].preimage_digest}:
      {status:'NO_ELIGIBLE_A'};
  }
  if(!matching||historical||original.projection_state!=='IN_FLIGHT')fail('ORIGIN_UNVERIFIED');
  if((await findGrant()).length)fail('READBACK_REQUIRED');
  await verifyProfile(version);
  const scope=await getScope();
  const workbook=hash(book);
  if(scope.workbookSha256!==workbook||scope.writerSha256!==env.ORIGIN_WRITER_SHA256)fail('SCOPE_DRIFT');
  const approvalSha256=originApprovalDigest(env,database.database_id,workbook);
  if(phase==='PREPARE')return {status:'APPROVAL_READY',approvalSha256};
  await requireOwnerApproval('Approved #348 A operation SHA-256: '+approvalSha256);
  await preflightWrite();
  const grantId=randomUUID(),preimage=env.ORIGIN_PREIMAGE_SHA256,fence=env.ORIGIN_FENCE_SHA256;
  try{
    const issued=await d1(insertGrant,[grantId,version,env.ORIGIN_WRITER_SHA256,fence,fingerprint,preimage,
      book,original.job_id,original.claim_token,original.failed_id,original.source_revision,original.source_digest,
      cutover.legacy_sheet_id,fingerprint]);
    if(issued.length!==1||issued[0].grant_id!==grantId)fail('GRANT_UNVERIFIED');
    await preflightWrite();
    const reply=await admin({action:'SETTLE_SCOPED_ORIGIN',grantId,fingerprint,
      jobId:original.job_id,preimageDigest:preimage,externalFenceDigest:fence,externalWritersFenced:true,ownerSupervising:true,
    });
    if(!isExactReceipt(reply,{grant_id:grantId,worker_version:version,preimage_digest:preimage})||
       reply.body.receipt.jobId!==original.job_id||reply.body.receipt.externalFenceDigest!==fence)fail('RECEIPT_UNVERIFIED');
    return {status:'SETTLED'};
  }catch{
    // The grant or original settlement may have committed. Never dispatch a
    // second operation; leave the existing grant for read-only recovery.
    fail('READBACK_REQUIRED');
  }
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    const result=await runOrigin(process.env);
    console.log('ISSUE348_'+result.status);
    if(result.approvalSha256)console.log('Approval SHA-256: '+result.approvalSha256);
    if(result.fingerprintSha256)console.log('Original A fingerprint: '+result.fingerprintSha256);
    if(result.preimageSha256)console.log('Verified original DAILY preimage SHA-256: '+result.preimageSha256);
    if(result.resultDigest)console.log('Round result SHA-256: '+result.resultDigest);
  }catch(error){
    const code=/^(?:ISSUE348|MONTHLY)_[A-Z0-9_]+$/.test(error?.message||'')?error.message:'ISSUE348_UNVERIFIED';
    console.error(code);
    process.exitCode=1;
  }
}
