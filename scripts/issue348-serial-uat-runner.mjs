import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { buildSerialUatFixture, serialUatNamespace } from './issue348-serial-uat-plan.mjs';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const digest = /^[0-9a-f]{64}$/;

class IdentityError extends Error {
  constructor(code) {
    super(`ISSUE348_UAT_IDENTITY_${code}`);
    this.code = code;
  }
}

function hash(parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function runnerBinding(env) {
  const {
    ISSUE348_UAT_WORKER_ORIGIN: workerOrigin,
    ISSUE348_UAT_IDENTITY_TOKEN: token,
    ISSUE348_UAT_D1_ID: databaseId,
    ISSUE348_UAT_SPREADSHEET_ID: spreadsheetId,
  } = env;

  let target;
  try { target = new URL(workerOrigin); }
  catch { throw new IdentityError('INPUT_INVALID'); }

  const local = ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname);
  if (!(target.protocol === 'https:' || (local && target.protocol === 'http:')) ||
      target.username || target.password || target.pathname !== '/' || target.search || target.hash ||
      !/^[A-Za-z0-9_-]{43,128}$/.test(token ?? '') || !uuid.test(databaseId ?? '') ||
      !/^[A-Za-z0-9_-]{20,128}$/.test(spreadsheetId ?? '')) {
    throw new IdentityError('INPUT_INVALID');
  }
  return {origin:target.origin, databaseId, spreadsheetId, headers:{Authorization:`Bearer ${token}`,
    'x-uat-binding-sha256':hash([serialUatNamespace,databaseId,spreadsheetId])}};
}

function runnerIdentity(env) {
  const { origin, databaseId, spreadsheetId, headers } = runnerBinding(env);
  const { ISSUE348_UAT_RUN_ID: runId, ISSUE348_UAT_CASE: caseId, ISSUE348_UAT_PLAN_SHA256: planDigest } = env;
  if (!uuid.test(runId ?? '') || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(caseId ?? '') || !digest.test(planDigest ?? '')) {
    throw new IdentityError('INPUT_INVALID');
  }

  // Worker endpoint/version and credentials can change during a run. The
  // identity remains tied to the same D1, workbook and selected test inputs.
  return {
    origin,
    headers: {
      ...headers,
      'x-uat-run-key': hash([serialUatNamespace, runId]),
      'x-uat-scope-sha256': hash([serialUatNamespace, databaseId, spreadsheetId, caseId, planDigest]),
    },
  };
}

const viewActions = new Map([['PROBE_VIEWS','probe'],['ADOPT_VIEWS','adopt'],['RECOVER_VIEWS','read']]);
const reportActions = new Map([['PROBE_REPORT_STAGE','probe'],['APPLY_REPORT_STAGE','apply'],['RECOVER_REPORT_STAGE','read']]);
const finalizeActions = new Map([
  ['ACTIVATE_CUTOVER',{stage:'ACTIVATE',readOnly:false}],
  ['RELEASE_CUTOVER',{stage:'RELEASE',readOnly:false}],
  ['RECOVER_ACTIVATE_CUTOVER',{stage:'ACTIVATE',readOnly:true}],
  ['RECOVER_RELEASE_CUTOVER',{stage:'RELEASE',readOnly:true}],
  ['ACTIVATE_PROVENANCE',{stage:'PROVENANCE',readOnly:false}],
  ['RECOVER_PROVENANCE',{stage:'PROVENANCE',readOnly:true}],
  ['ACTIVATE_ROUND_FENCE',{stage:'ROUND_FENCE',readOnly:false}],
  ['RECOVER_ROUND_FENCE',{stage:'ROUND_FENCE',readOnly:true}],
]);

function cutoverScope(env){
  const {origin,headers}=runnerBinding(env);
  const {ISSUE348_UAT_WORKER_VERSION:version, ISSUE348_UAT_CUTOVER_OPERATION:claim}=env;
  if(!uuid.test(version??'')||!uuid.test(claim??''))throw new IdentityError('INPUT_INVALID');
  return {origin,version,headers:{...headers,'x-uat-worker-version':version,'x-uat-cutover-operation':claim}};
}

async function runViews(operation, env, fetchImpl) {
  const {origin,version,headers}=cutoverScope(env);
  const manifest=env.ISSUE348_UAT_VIEWS_MANIFEST_SHA256;
  if((operation!=='probe'||manifest)&&!digest.test(manifest??''))throw new IdentityError('INPUT_INVALID');
  const scopedHeaders={...headers,...(manifest?{'x-uat-manifest-sha256':manifest}:{})};
  const request=async path=>{
    const response=await fetchImpl(`${origin}/workbook-cutover/views/${path}`,{method:'POST',redirect:'error',
      signal:AbortSignal.timeout(path==='read'?15000:240000),headers:scopedHeaders});
    if(response.status===401||response.status===403)throw new IdentityError('AUTH_DENIED');
    const result=await response.json();
    if(!response.ok){
      const rejected=['BINDING_CONFLICT','WORKER_VERSION_MISMATCH','VIEWS_NOT_READY','VIEWS_INPUT_INVALID','VIEWS_READBACK_UNVERIFIED'];
      throw new IdentityError(rejected.includes(result?.error)?result.error:'VIEWS_UNVERIFIED');
    }
    if(result?.state!==(path==='probe'?'MATCHED':'VERIFIED')||result?.workerVersion!==version||
      !digest.test(result?.manifestSha256??'')||(manifest&&result.manifestSha256!==manifest))throw new IdentityError('VIEWS_UNVERIFIED');
    return {state:result.state,manifestSha256:result.manifestSha256};
  };
  const read=async()=>{
    try{return await request('read');}
    catch(error){if(error instanceof IdentityError&&error.code!=='VIEWS_UNVERIFIED')throw error;throw new IdentityError('VIEWS_ADOPTION_UNKNOWN');}
  };
  if(operation==='read')return read();
  try{return await request(operation);}
  catch(error){
    if(error instanceof IdentityError&&error.code!=='VIEWS_UNVERIFIED')throw error;
    if(operation==='probe')throw new IdentityError('VIEWS_UNVERIFIED');
  }
  // A mutating request can only be followed by observation of the same claim.
  return read();
}

async function runCutoverStart(readOnly, env, fetchImpl){
  const {origin,version,headers}=cutoverScope(env);
  const request=async read=>{
    const response=await fetchImpl(origin+'/workbook-cutover/start'+(read?'/read':''),{method:'POST',redirect:'error',
      signal:AbortSignal.timeout(read?15000:240000),headers});
    if(response.status===401||response.status===403)throw new IdentityError('AUTH_DENIED');
    const result=await response.json();
    if(!response.ok){
      const rejected=['BINDING_CONFLICT','WORKER_VERSION_MISMATCH','CUTOVER_START_NOT_READY','CUTOVER_START_INPUT_INVALID'];
      throw new IdentityError(rejected.includes(result?.error)?result.error:'CUTOVER_START_UNVERIFIED');
    }
    if(result?.workerVersion!==version||!(result.state==='HELD'||read&&['STARTING','REVIEW'].includes(result.state))){
      throw new IdentityError('CUTOVER_START_UNVERIFIED');
    }
    return {state:result.state};
  };
  if(!readOnly){
    try{return await request(false);}
    catch(error){if(error instanceof IdentityError&&error.code!=='CUTOVER_START_UNVERIFIED')throw error;}
  }
  try{return await request(true);}
  catch(error){
    if(error instanceof IdentityError&&error.code!=='CUTOVER_START_UNVERIFIED')throw error;
    throw new IdentityError('CUTOVER_START_UNKNOWN');
  }
}

async function runReportStage(operation, env, fetchImpl){
  const {origin,version,headers}=cutoverScope(env);
  const {ISSUE348_UAT_REPORT_STAGE:stage,ISSUE348_UAT_REPORT_MANIFEST_SHA256:manifest}=env;
  if(!['DAILY_J','REPORTS'].includes(stage)||((operation!=='probe'||manifest)&&!digest.test(manifest??''))){
    throw new IdentityError('INPUT_INVALID');
  }
  const path=`${origin}/workbook-cutover/report/${stage}`;
  const scopedHeaders={...headers,...(manifest?{'x-uat-manifest-sha256':manifest}:{})};
  const request=async action=>{
    const response=await fetchImpl(`${path}/${action}`,{method:'POST',redirect:'error',
      signal:AbortSignal.timeout(action==='read'?15000:240000),headers:scopedHeaders});
    if(response.status===401||response.status===403)throw new IdentityError('AUTH_DENIED');
    const result=await response.json();
    if(!response.ok){
      const rejected=['BINDING_CONFLICT','WORKER_VERSION_MISMATCH','REPORT_STAGE_NOT_READY','REPORT_STAGE_INPUT_INVALID','REPORT_STAGE_MANIFEST_UNVERIFIED'];
      throw new IdentityError(rejected.includes(result?.error)?result.error:'REPORT_STAGE_UNVERIFIED');
    }
    const allowed=action==='probe'?['MATCHED']:action==='apply'?['VERIFIED']:['VERIFIED','IN_FLIGHT'];
    if(result?.stage!==stage||result.workerVersion!==version||!allowed.includes(result.state)||
       !digest.test(result.manifestSha256??'')||(manifest&&result.manifestSha256!==manifest)||
       !Number.isSafeInteger(result.cellCount)||result.cellCount<1||result.cellCount>1000)throw new IdentityError('REPORT_STAGE_UNVERIFIED');
    return {stage,state:result.state,manifestSha256:result.manifestSha256,cellCount:result.cellCount};
  };
  if(operation!=='read'){
    try{return await request(operation);}
    catch(error){
      if(error instanceof IdentityError&&error.code!=='REPORT_STAGE_UNVERIFIED')throw error;
      if(operation==='probe')throw new IdentityError('REPORT_STAGE_UNVERIFIED');
    }
  }
  try{return await request('read');}
  catch(error){if(error instanceof IdentityError&&error.code!=='REPORT_STAGE_UNVERIFIED')throw error;throw new IdentityError('REPORT_STAGE_UNKNOWN');}
}

async function runCutoverFinalize({stage,readOnly},env,fetchImpl){
  const {origin,version,headers}=cutoverScope(env);
  const proof=env.ISSUE348_UAT_CUTOVER_FINAL_PROOF_SHA256;
  if(!digest.test(proof??''))throw new IdentityError('INPUT_INVALID');
  const provenance=stage==='PROVENANCE',roundFence=stage==='ROUND_FENCE';
  const path=`${origin}/workbook-cutover/${roundFence?'round-fence':provenance?'provenance':`finalize/${stage}`}`;
  const expected=stage==='RELEASE'?'RELEASED':'ACTIVE';
  const code=provenance||roundFence?stage:'CUTOVER_FINAL';
  const sourceNamespace=provenance?
    hash([serialUatNamespace,'source-provenance',headers['x-uat-binding-sha256'],headers['x-uat-cutover-operation']]).slice(0,32):undefined;
  const request=async action=>{
    const response=await fetchImpl(`${path}/${action}`,{method:'POST',redirect:'error',
      signal:AbortSignal.timeout(action==='read'?15000:240000),headers:{...headers,'x-uat-cutover-proof-sha256':proof}});
    if(response.status===401||response.status===403)throw new IdentityError('AUTH_DENIED');
    const result=await response.json();
    if(!response.ok){
      const rejected=['BINDING_CONFLICT','WORKER_VERSION_MISMATCH',`${code}_NOT_READY`,`${code}_INPUT_INVALID`];
      throw new IdentityError(rejected.includes(result?.error)?result.error:`${code}_UNVERIFIED`);
    }
    const observedPending=action==='read'&&stage==='RELEASE'&&result?.state==='IN_FLIGHT';
    if(result?.stage!==stage||result.workerVersion!==version||result.proofSha256!==proof||
      (provenance&&result.sourceNamespace!==sourceNamespace)||(result.state!==expected&&!observedPending))throw new IdentityError(`${code}_UNVERIFIED`);
    if(roundFence){
      const {activationWorkerVersion,activatedAt}=result;
      if(!uuid.test(activationWorkerVersion??'')||(action==='apply'&&activationWorkerVersion!==version)||
        typeof activatedAt!=='string'||!Number.isFinite(Date.parse(activatedAt))||
        new Date(activatedAt).toISOString()!==activatedAt)throw new IdentityError('ROUND_FENCE_UNVERIFIED');
      return {stage,state:result.state,proofSha256:proof,activationWorkerVersion,activatedAt};
    }
    return {stage,state:result.state,proofSha256:proof,...(provenance?{sourceNamespace}:{})};
  };
  if(!readOnly){
    try{return await request('apply');}
    catch(error){if(error instanceof IdentityError&&error.code!==`${code}_UNVERIFIED`)throw error;}
  }
  try{return await request('read');}
  catch(error){
    if(error instanceof IdentityError&&error.code!==`${code}_UNVERIFIED`)throw error;
    throw new IdentityError(`${code}_UNKNOWN`);
  }
}

const canaryActions=new Map([
  ['PREPARE_CANARY',{phase:'PREPARE',after:['DRAFT']}],
  ['CONFIRM_CANARY',{phase:'CONFIRM',after:['CONFIRMED']}],
  ['RECONCILE_CANARY_CONFIRM',{phase:'RECONCILE_CONFIRM',after:['DRAFT','CONFIRMED']}],
  ['ARM_CANARY_CONFIRM',{phase:'ARM_CONFIRM',after:['ARMED_CONFIRM']}],
  ['READ_CANARY',{phase:'read',after:['UNPREPARED','DRAFT','CONFIRMING','CONFIRMED','ARMED_CONFIRM','DUPLICATE_ARMED',
    'DUPLICATE_SEEN','DUPLICATE_VERIFIED','UNDOING','UNDONE','ARMED_UNDO','VERIFIED','ABORTED']}],
  ['PREPARE_CANARY_DAILY',{phase:'daily/prepare',after:['PAUSED']}],
  ['READ_CANARY_DAILY_PAUSE',{phase:'daily/read',after:['PAUSED']}],
  ['DISPATCH_CANARY_DAILY',{phase:'daily/send',after:['ACCEPTED','IN_FLIGHT']}],
  ['READ_CANARY_DAILY_SEND',{phase:'daily/read-send',after:['ACCEPTED','IN_FLIGHT']}],
]);

async function runCanarySetup({phase,after},env,fetchImpl){
  const {origin,version,headers}=cutoverScope(env);
  const proof=env.ISSUE348_UAT_CUTOVER_FINAL_PROOF_SHA256;
  if(!digest.test(proof??''))throw new IdentityError('INPUT_INVALID');
  const send=phase==='daily/send'||phase==='daily/read-send';
  const daily=phase.startsWith('daily/'),read=send?'daily/read-send':daily?'daily/read':'read';
  const code=send?'CANARY_DAILY_SEND':daily?'CANARY_DAILY':'CANARY_SETUP';
  const request=async operation=>{
    const response=await fetchImpl(`${origin}/workbook-cutover/canary/${operation}`,{method:'POST',redirect:'error',
      signal:AbortSignal.timeout(operation==='daily/send'?240000:operation==='daily/prepare'?60000:15000),
      headers:{...headers,'x-uat-cutover-proof-sha256':proof}});
    if(response.status===401||response.status===403)throw new IdentityError('AUTH_DENIED');
    const result=await response.json();
    if(!response.ok){
      const known=['BINDING_CONFLICT','WORKER_VERSION_MISMATCH','CANARY_SETUP_INPUT_INVALID',`${code}_NOT_READY`];
      throw new IdentityError(known.includes(result?.error)?result.error:`${code}_UNVERIFIED`);
    }
    if(result?.workerVersion!==version||result.proofSha256!==proof||!after.includes(result.state)||
       (phase==='RECONCILE_CONFIRM'&&result.state==='DRAFT'&&result.confirmationRecovered!==true))
      throw new IdentityError(`${code}_UNVERIFIED`);
    return {state:result.state,proofSha256:proof,...(result.confirmationRecovered===true?{confirmationRecovered:true}:{})};
  };
  if(phase!==read){
    try{return await request(phase);}
    catch(error){if(error instanceof IdentityError&&error.code!==`${code}_UNVERIFIED`)throw error;}
  }
  try{return await request(read);}
  catch(error){
    if(error instanceof IdentityError&&error.code!==`${code}_UNVERIFIED`)throw error;
    throw new IdentityError(`${code}_UNKNOWN`);
  }
}

const canaryProofActions=new Map([
  ['PROBE_CANARY_DAILY','probe'],['SETTLE_CANARY_DAILY','settle'],['READ_CANARY_DAILY_PROOF','read-proof'],
  ['RELEASE_CANARY_DAILY','release'],['READ_CANARY_DAILY_RELEASE','read-release'],['RECOVER_CANARY_DAILY_RELEASE','recover-release'],
]);

async function runCanaryProof(action,env,fetchImpl){
  const {origin,version,headers}=cutoverScope(env);
  const proof=env.ISSUE348_UAT_CUTOVER_FINAL_PROOF_SHA256;
  const expected=env.ISSUE348_UAT_CANARY_DAILY_PREIMAGE_DIGEST;
  const release=['release','read-release','recover-release'].includes(action);
  const read=release?'read-release':'read-proof',code=release?'CANARY_DAILY_RELEASE':'CANARY_DAILY_PROOF';
  if(!digest.test(proof??'')||((release||action==='settle'||expected!==undefined)&&!digest.test(expected??'')))
    throw new IdentityError('INPUT_INVALID');
  const request=async phase=>{
    const response=await fetchImpl(`${origin}/workbook-cutover/canary/daily/${phase}`,{method:'POST',redirect:'error',
      signal:AbortSignal.timeout(phase===read?15000:120000),
      headers:{...headers,'x-uat-cutover-proof-sha256':proof,...(expected?{'x-uat-canary-daily-preimage':expected}:{})}});
    if(response.status===401||response.status===403)throw new IdentityError('AUTH_DENIED');
    const result=await response.json();
    if(!response.ok){
      const known=['BINDING_CONFLICT','WORKER_VERSION_MISMATCH',`${code}_INPUT_INVALID`,`${code}_NOT_READY`];
      throw new IdentityError(known.includes(result?.error)?result.error:`${code}_UNVERIFIED`);
    }
    const states=release?['RELEASED','IN_FLIGHT']:phase==='probe'?['MATCHED','VERIFIED']:['VERIFIED'];
    if(result?.workerVersion!==version||result.proofSha256!==proof||!states.includes(result.state)||
      !digest.test(result.preimageDigest??'')||(expected&&result.preimageDigest!==expected))
      throw new IdentityError(`${code}_UNVERIFIED`);
    return {state:result.state,preimageDigest:result.preimageDigest,proofSha256:proof};
  };
  if(action==='probe')return request(action);
  if(action!==read){
    try{return await request(action);}
    catch(error){if(error instanceof IdentityError&&error.code!==`${code}_UNVERIFIED`)throw error;}
  }
  try{return await request(read);}
  catch(error){
    if(error instanceof IdentityError&&error.code!==`${code}_UNVERIFIED`)throw error;
    throw new IdentityError(`${code}_UNKNOWN`);
  }
}

async function readCanaryNext(env,fetchImpl){
  const {origin,version,headers}=cutoverScope(env);
  const proof=env.ISSUE348_UAT_CUTOVER_FINAL_PROOF_SHA256;
  const preimage=env.ISSUE348_UAT_CANARY_DAILY_PREIMAGE_DIGEST;
  if(!digest.test(proof??'')||!digest.test(preimage??''))throw new IdentityError('INPUT_INVALID');
  const response=await fetchImpl(`${origin}/workbook-cutover/canary/projection/next`,{method:'POST',redirect:'error',
    signal:AbortSignal.timeout(15000),headers:{...headers,'x-uat-cutover-proof-sha256':proof,'x-uat-canary-daily-preimage':preimage}});
  if(response.status===401||response.status===403)throw new IdentityError('AUTH_DENIED');
  const result=await response.json().catch(()=>null);
  if(!response.ok){
    const known=['BINDING_CONFLICT','WORKER_VERSION_MISMATCH','CANARY_NEXT_INPUT_INVALID','CANARY_NEXT_NOT_READY'];
    throw new IdentityError(known.includes(result?.error)?result.error:'CANARY_NEXT_UNVERIFIED');
  }
  if(result?.workerVersion!==version||result.proofSha256!==proof||result.preimageDigest!==preimage||
    result.state!=='PENDING_PROJECTION'||!['EXPENSE_RAW','DETAIL','FINAL'].includes(result.projection)||
    !Number.isSafeInteger(result.lastAdmissionMs)||result.lastAdmissionMs<=0)
    throw new IdentityError('CANARY_NEXT_UNVERIFIED');
  const {state,projection,lastAdmissionMs}=result;
  return {state,projection,lastAdmissionMs,preimageDigest:preimage,proofSha256:proof};
}

async function runCanaryProjection(send,readOnly,env,fetchImpl){
  const {origin,version,headers}=cutoverScope(env);
  const proof=env.ISSUE348_UAT_CUTOVER_FINAL_PROOF_SHA256,preimage=env.ISSUE348_UAT_CANARY_DAILY_PREIMAGE_DIGEST;
  const projection=env.ISSUE348_UAT_CANARY_PROJECTION;
  if(!digest.test(proof??'')||!digest.test(preimage??'')||!(send?['EXPENSE_RAW','DETAIL']:['EXPENSE_RAW','DETAIL','FINAL']).includes(projection))
    throw new IdentityError('INPUT_INVALID');
  const code=send?'CANARY_PROJECTION_SEND':'CANARY_PROJECTION_PAUSE';
  const read=send?'read-send':'read-pause',write=send?'send':'prepare';
  const request=async phase=>{
    const response=await fetchImpl(`${origin}/workbook-cutover/canary/projection/${phase}`,{method:'POST',redirect:'error',
      signal:AbortSignal.timeout(phase===read?15000:send?240000:60000),
      headers:{...headers,'x-uat-cutover-proof-sha256':proof,'x-uat-canary-daily-preimage':preimage,'x-uat-canary-projection':projection}});
    if(response.status===401||response.status===403)throw new IdentityError('AUTH_DENIED');
    const result=await response.json().catch(()=>null);
    if(!response.ok){
      const known=['BINDING_CONFLICT','WORKER_VERSION_MISMATCH',`${code}_INPUT_INVALID`,`${code}_NOT_READY`];
      throw new IdentityError(known.includes(result?.error)?result.error:`${code}_UNVERIFIED`);
    }
    const projectionDigest=result?.projectionPreimageDigest;
    const state=send?'VERIFIED':'PAUSED';
    if(result?.workerVersion!==version||result.proofSha256!==proof||result.preimageDigest!==preimage||result.projection!==projection||
      ![state,'IN_FLIGHT'].includes(result.state)||(send&&result.state==='VERIFIED'?!digest.test(projectionDigest??''):projectionDigest!==undefined))
      throw new IdentityError(`${code}_UNVERIFIED`);
    return {state:result.state,projection,preimageDigest:preimage,proofSha256:proof,
      ...(projectionDigest?{projectionPreimageDigest:projectionDigest}:{})};
  };
  if(!readOnly){
    try{return await request(write);}
    catch(error){if(error instanceof IdentityError&&error.code!==`${code}_UNVERIFIED`)throw error;}
  }
  try{return await request(read);}
  catch(error){
    if(error instanceof IdentityError&&error.code!==`${code}_UNVERIFIED`)throw error;
    throw new IdentityError(`${code}_UNKNOWN`);
  }
}

const canaryLedgerReleaseActions=new Map([
  ['RELEASE_CANARY_PROJECTION','release'],['READ_CANARY_PROJECTION_RELEASE','read-release'],
  ['RECOVER_CANARY_PROJECTION_RELEASE','recover-release'],
]);

async function runCanaryProjectionRelease(phase,env,fetchImpl){
  const {origin,version,headers}=cutoverScope(env);
  const proof=env.ISSUE348_UAT_CUTOVER_FINAL_PROOF_SHA256,preimage=env.ISSUE348_UAT_CANARY_DAILY_PREIMAGE_DIGEST;
  const projection=env.ISSUE348_UAT_CANARY_PROJECTION,projectionPreimageDigest=env.ISSUE348_UAT_CANARY_PROJECTION_PREIMAGE_DIGEST;
  if(!digest.test(proof??'')||!digest.test(preimage??'')||!digest.test(projectionPreimageDigest??'')||
    !['EXPENSE_RAW','DETAIL'].includes(projection))throw new IdentityError('INPUT_INVALID');
  const code='CANARY_PROJECTION_RELEASE';
  const request=async action=>{
    const response=await fetchImpl(`${origin}/workbook-cutover/canary/projection/${action}`,{method:'POST',redirect:'error',
      signal:AbortSignal.timeout(action==='read-release'?15000:120000),
      headers:{...headers,'x-uat-cutover-proof-sha256':proof,'x-uat-canary-daily-preimage':preimage,
        'x-uat-canary-projection':projection,'x-uat-canary-projection-preimage':projectionPreimageDigest}});
    if(response.status===401||response.status===403)throw new IdentityError('AUTH_DENIED');
    const result=await response.json().catch(()=>null);
    if(!response.ok){
      const known=['BINDING_CONFLICT','WORKER_VERSION_MISMATCH',`${code}_INPUT_INVALID`,`${code}_NOT_READY`];
      throw new IdentityError(known.includes(result?.error)?result.error:`${code}_UNVERIFIED`);
    }
    if(result?.workerVersion!==version||result.proofSha256!==proof||result.preimageDigest!==preimage||
      result.projection!==projection||result.projectionPreimageDigest!==projectionPreimageDigest||!['IN_FLIGHT','RELEASED'].includes(result.state))
      throw new IdentityError(`${code}_UNVERIFIED`);
    return {state:result.state,projection,preimageDigest:preimage,projectionPreimageDigest,proofSha256:proof};
  };
  if(phase!=='read-release'){
    try{return await request(phase);}
    catch(error){if(error instanceof IdentityError&&error.code!==`${code}_UNVERIFIED`)throw error;}
  }
  try{return await request('read-release');}
  catch(error){
    if(error instanceof IdentityError&&error.code!==`${code}_UNVERIFIED`)throw error;
    throw new IdentityError(`${code}_UNKNOWN`);
  }
}

const canaryFinalActions=new Map([
  ['PROBE_CANARY_FINAL','probe'],['SETTLE_CANARY_FINAL','settle'],['READ_CANARY_FINAL_PROOF','read-proof'],
  ['CLOSE_CANARY_FINAL','close'],['READ_CANARY_FINAL_CLOSE','read-close'],['RECOVER_CANARY_FINAL_CLOSE','recover-close'],
]);

async function runCanaryFinal(phase,env,fetchImpl){
  const {origin,version,headers}=cutoverScope(env);
  const proof=env.ISSUE348_UAT_CUTOVER_FINAL_PROOF_SHA256,preimage=env.ISSUE348_UAT_CANARY_DAILY_PREIMAGE_DIGEST;
  const expected=env.ISSUE348_UAT_CANARY_FINAL_PROOF_SHA256;
  const closing=['close','read-close','recover-close'].includes(phase);
  const code=closing?'CANARY_FINAL_CLOSE':'CANARY_FINAL',read=closing?'read-close':'read-proof';
  if(!digest.test(proof??'')||!digest.test(preimage??'')||
    ((phase==='settle'||closing||expected!==undefined)&&!digest.test(expected??'')))throw new IdentityError('INPUT_INVALID');
  const request=async action=>{
    const response=await fetchImpl(`${origin}/workbook-cutover/canary/final/${action}`,{method:'POST',redirect:'error',
      signal:AbortSignal.timeout(action===read?15000:120000),
      headers:{...headers,'x-uat-cutover-proof-sha256':proof,'x-uat-canary-daily-preimage':preimage,
        ...(expected?{'x-uat-canary-final-digest':expected}:{})}});
    if(response.status===401||response.status===403)throw new IdentityError('AUTH_DENIED');
    const result=await response.json().catch(()=>null);
    if(!response.ok){
      const known=['BINDING_CONFLICT','WORKER_VERSION_MISMATCH',`${code}_INPUT_INVALID`,`${code}_NOT_READY`];
      throw new IdentityError(known.includes(result?.error)?result.error:`${code}_UNVERIFIED`);
    }
    const {state,finalProofDigest}=result??{};
    if(result?.workerVersion!==version||result.proofSha256!==proof||result.preimageDigest!==preimage||
      !digest.test(finalProofDigest??'')||(expected&&expected!==finalProofDigest)||
      (closing?!['IN_FLIGHT','RELEASED'].includes(state):state!==(action==='probe'?'MATCHED':'VERIFIED')))throw new IdentityError(`${code}_UNVERIFIED`);
    return {state,preimageDigest:preimage,finalProofDigest,proofSha256:proof};
  };
  if(phase==='probe')return request(phase);
  if(phase!==read){
    try{return await request(phase);}
    catch(error){if(error instanceof IdentityError&&error.code!==`${code}_UNVERIFIED`)throw error;}
  }
  try{return await request(read);}
  catch(error){
    if(error instanceof IdentityError&&error.code!==`${code}_UNVERIFIED`)throw error;
    throw new IdentityError(`${code}_UNKNOWN`);
  }
}

const canaryDuplicateEpoch=/^canary_duplicate_[a-f0-9]{32}$/;
const canaryUndoEpoch=/^canary_epoch_[a-f0-9]{32}$/;
const canaryFollowupActions=new Map([
  ['ARM_CANARY_DUPLICATE',{phase:'arm',states:['DUPLICATE_ARMED','DUPLICATE_SEEN','DUPLICATE_VERIFIED']}],
  ['DELIVER_CANARY_DUPLICATE',{phase:'deliver',states:['DUPLICATE_SEEN','DUPLICATE_VERIFIED']}],
  ['VERIFY_CANARY_DUPLICATE',{phase:'verify',states:['DUPLICATE_VERIFIED']}],
  ['READ_CANARY_DUPLICATE',{phase:'read',states:['ARMED_CONFIRM','DUPLICATE_ARMED','DUPLICATE_SEEN','DUPLICATE_VERIFIED']}],
  ['EXECUTE_CANARY_UNDO',{lifecycle:'undo',phase:'execute',states:['UNDONE','ARMED_UNDO']}],
  ['ARM_CANARY_UNDO',{lifecycle:'undo',phase:'arm',states:['ARMED_UNDO']}],
  ['READ_CANARY_UNDO',{lifecycle:'undo',phase:'read',states:['DUPLICATE_VERIFIED','UNDONE','ARMED_UNDO']}],
  ['PREPARE_CANARY_UNDO_PROJECTION',{lifecycle:'undo-projection',phase:'prepare',states:['PAUSED','IN_FLIGHT']}],
  ['READ_CANARY_UNDO_PROJECTION_PAUSE',{lifecycle:'undo-projection',phase:'read',states:['PAUSED','IN_FLIGHT']}],
  ['DISPATCH_CANARY_UNDO_PROJECTION',{lifecycle:'undo-projection',phase:'send',readPhase:'read-send',
    failureCode:'CANARY_UNDO_SEND',states:['ACCEPTED','IN_FLIGHT']}],
  ['READ_CANARY_UNDO_PROJECTION_SEND',{lifecycle:'undo-projection',phase:'read-send',readPhase:'read-send',
    failureCode:'CANARY_UNDO_SEND',states:['ACCEPTED','IN_FLIGHT']}],
  ['SETTLE_CANARY_UNDO_DAILY',{lifecycle:'undo-projection',phase:'settle',readPhase:'read-proof',
    failureCode:'CANARY_UNDO_PROOF',states:['VERIFIED'],withCancellationProof:true}],
  ['READ_CANARY_UNDO_DAILY_PROOF',{lifecycle:'undo-projection',phase:'read-proof',readPhase:'read-proof',
    failureCode:'CANARY_UNDO_PROOF',states:['VERIFIED'],withCancellationProof:true}],
  ['CLOSE_CANARY_UNDO_FINAL',{lifecycle:'undo-final',phase:'close',readPhase:'read-close',
    failureCode:'CANARY_UNDO_FINAL_CLOSE',states:['RELEASED','IN_FLIGHT'],requiresCancellationProof:true}],
  ['RECOVER_CANARY_UNDO_FINAL_CLOSE',{lifecycle:'undo-final',phase:'recover-close',readPhase:'read-close',
    failureCode:'CANARY_UNDO_FINAL_CLOSE',states:['RELEASED','IN_FLIGHT'],requiresCancellationProof:true}],
  ['READ_CANARY_UNDO_FINAL_CLOSE',{lifecycle:'undo-final',phase:'read-close',readPhase:'read-close',
    failureCode:'CANARY_UNDO_FINAL_CLOSE',states:['RELEASED','IN_FLIGHT'],requiresCancellationProof:true}],
  ['SETTLE_CANARY_UNDO_FINAL',{lifecycle:'undo-final',phase:'prove',readPhase:'read-proof',
    failureCode:'CANARY_UNDO_FINAL',states:['VERIFIED'],withCancellationProof:true}],
  ['READ_CANARY_UNDO_FINAL_PROOF',{lifecycle:'undo-final',phase:'read-proof',readPhase:'read-proof',
    failureCode:'CANARY_UNDO_FINAL',states:['VERIFIED'],withCancellationProof:true}],
  ['SETTLE_CANARY_UNDO_LEDGER',{lifecycle:'undo-projection',phase:'settle',readPhase:'read-proof',
    failureCode:'CANARY_UNDO_PROOF',states:['VERIFIED'],withCancellationProof:true,ledgerProof:true}],
  ['READ_CANARY_UNDO_LEDGER_PROOF',{lifecycle:'undo-projection',phase:'read-proof',readPhase:'read-proof',
    failureCode:'CANARY_UNDO_PROOF',states:['VERIFIED'],withCancellationProof:true,ledgerProof:true}],
  ['RELEASE_CANARY_UNDO_LEDGER',{lifecycle:'undo-projection',phase:'release',readPhase:'read-release',
    failureCode:'CANARY_UNDO_RELEASE',states:['RELEASED','IN_FLIGHT'],requiresCancellationProof:true,ledgerProof:true}],
  ['RECOVER_CANARY_UNDO_LEDGER_RELEASE',{lifecycle:'undo-projection',phase:'recover-release',readPhase:'read-release',
    failureCode:'CANARY_UNDO_RELEASE',states:['RELEASED','IN_FLIGHT'],requiresCancellationProof:true,ledgerProof:true}],
  ['READ_CANARY_UNDO_LEDGER_RELEASE',{lifecycle:'undo-projection',phase:'read-release',readPhase:'read-release',
    failureCode:'CANARY_UNDO_RELEASE',states:['RELEASED','IN_FLIGHT'],requiresCancellationProof:true,ledgerProof:true}],
  ['RELEASE_CANARY_UNDO_DAILY',{lifecycle:'undo-projection',phase:'release',readPhase:'read-release',
    failureCode:'CANARY_UNDO_RELEASE',states:['RELEASED','IN_FLIGHT'],requiresCancellationProof:true}],
  ['RECOVER_CANARY_UNDO_DAILY_RELEASE',{lifecycle:'undo-projection',phase:'recover-release',readPhase:'read-release',
    failureCode:'CANARY_UNDO_RELEASE',states:['RELEASED','IN_FLIGHT'],requiresCancellationProof:true}],
  ['READ_CANARY_UNDO_DAILY_RELEASE',{lifecycle:'undo-projection',phase:'read-release',readPhase:'read-release',
    failureCode:'CANARY_UNDO_RELEASE',states:['RELEASED','IN_FLIGHT'],requiresCancellationProof:true}],
]);

async function runCanaryAfterFinal({lifecycle='duplicate',phase,states,readPhase='read',failureCode,withCancellationProof=false,requiresCancellationProof=false,ledgerProof=false},env,fetchImpl){
  const {origin,version,headers}=cutoverScope(env);
  const proof=env.ISSUE348_UAT_CUTOVER_FINAL_PROOF_SHA256,preimage=env.ISSUE348_UAT_CANARY_DAILY_PREIMAGE_DIGEST;
  const finalProofDigest=env.ISSUE348_UAT_CANARY_FINAL_PROOF_SHA256,epoch=env.ISSUE348_UAT_CANARY_DUPLICATE_EPOCH;
  const finalStage=lifecycle==='undo-final',stage=lifecycle==='undo-projection'||finalStage,undo=lifecycle==='undo'||stage;
  const expectedUndo=undo?env.ISSUE348_UAT_CANARY_UNDO_EPOCH:undefined;
  const projection=stage?env.ISSUE348_UAT_CANARY_PROJECTION:undefined;
  const expectedCancellation=requiresCancellationProof?(finalStage?env.ISSUE348_UAT_CANARY_UNDO_FINAL_PROOF_SHA256:
    ledgerProof?env.ISSUE348_UAT_CANARY_UNDO_LEDGER_PROOF_SHA256:env.ISSUE348_UAT_CANARY_UNDO_DAILY_PROOF_SHA256):undefined;
  const ledgerProjection=['prepare','read','send','read-send'].includes(phase);
  const finalPause=projection==='FINAL'&&(phase==='prepare'||phase==='read');
  const validProjection=finalStage?projection==='FINAL':ledgerProof?['EXPENSE_RAW','DETAIL'].includes(projection):
    projection==='DAILY'||finalPause||(ledgerProjection&&['EXPENSE_RAW','DETAIL'].includes(projection));
  if(!digest.test(proof??'')||!digest.test(preimage??'')||!digest.test(finalProofDigest??'')||
    ((undo||epoch!==undefined||phase==='deliver'||phase==='verify')&&!canaryDuplicateEpoch.test(epoch??''))||
    ((stage||expectedUndo!==undefined)&&!canaryUndoEpoch.test(expectedUndo??''))||(stage&&!validProjection)||
    (requiresCancellationProof&&!digest.test(expectedCancellation??'')))
    throw new IdentityError('INPUT_INVALID');
  const code=failureCode??(stage?'CANARY_UNDO_PAUSE':undo?'CANARY_UNDO':'CANARY_DUPLICATE');
  const request=async operation=>{
    const response=await fetchImpl(`${origin}/workbook-cutover/canary/${lifecycle}/${operation}`,{method:'POST',redirect:'error',
      signal:AbortSignal.timeout(operation===readPhase||phase==='deliver'||(undo&&phase==='arm')?15000:120000),
      headers:{...headers,'x-uat-cutover-proof-sha256':proof,'x-uat-canary-daily-preimage':preimage,
        'x-uat-canary-final-digest':finalProofDigest,...(epoch?{'x-uat-canary-duplicate-epoch':epoch}:{}),
        ...(expectedUndo?{'x-uat-canary-undo-epoch':expectedUndo}:{}),...(projection?{'x-uat-canary-projection':projection}:{}),
        ...(expectedCancellation?{'x-uat-canary-undo-daily-proof':expectedCancellation}:{})}});
    if(response.status===401||response.status===403)throw new IdentityError('AUTH_DENIED');
    const result=await response.json().catch(()=>null);
    if(!response.ok){
      const known=['BINDING_CONFLICT','WORKER_VERSION_MISMATCH',`${code}_INPUT_INVALID`,`${code}_NOT_READY`];
      throw new IdentityError(known.includes(result?.error)?result.error:`${code}_UNVERIFIED`);
    }
    const {state,duplicateEpoch,undoEpoch,cancellationProofDigest}=result??{};
    if(result?.workerVersion!==version||result.proofSha256!==proof||result.finalProofDigest!==finalProofDigest||!states.includes(state)||
      (state==='ARMED_CONFIRM'?duplicateEpoch!==undefined||epoch!==undefined:
        !canaryDuplicateEpoch.test(duplicateEpoch??'')||(epoch&&epoch!==duplicateEpoch))||
      (stage||state==='ARMED_UNDO'?(!canaryUndoEpoch.test(undoEpoch??'')||(expectedUndo&&undoEpoch!==expectedUndo)):
        undoEpoch!==undefined||expectedUndo!==undefined)||(stage&&result.projection!==projection)||
      (withCancellationProof&&!digest.test(cancellationProofDigest??''))||
      (expectedCancellation&&cancellationProofDigest!==expectedCancellation))throw new IdentityError(`${code}_UNVERIFIED`);
    return {state,proofSha256:proof,finalProofDigest,...(duplicateEpoch?{duplicateEpoch}:{}),...(undoEpoch?{undoEpoch}:{}),
      ...(projection?{projection}:{}),...(withCancellationProof||requiresCancellationProof?{cancellationProofDigest}:{})};
  };
  if(phase!==readPhase){
    try{return await request(phase);}
    catch(error){if(error instanceof IdentityError&&error.code!==`${code}_UNVERIFIED`)throw error;}
  }
  try{return await request(readPhase);}
  catch(error){
    if(error instanceof IdentityError&&error.code!==`${code}_UNVERIFIED`)throw error;
    throw new IdentityError(`${code}_UNKNOWN`);
  }
}

export async function runSerialUatIdentity(action, env, fetchImpl = fetch) {
  const afterFinal=canaryFollowupActions.get(action);
  if(afterFinal)return runCanaryAfterFinal(afterFinal,env,fetchImpl);
  const final=canaryFinalActions.get(action);
  if(final)return runCanaryFinal(final,env,fetchImpl);
  const ledgerRelease=canaryLedgerReleaseActions.get(action);
  if(ledgerRelease)return runCanaryProjectionRelease(ledgerRelease,env,fetchImpl);
  if(action==='READ_CANARY_NEXT')return readCanaryNext(env,fetchImpl);
  if(action==='PREPARE_CANARY_PROJECTION'||action==='READ_CANARY_PROJECTION_PAUSE')
    return runCanaryProjection(false,action==='READ_CANARY_PROJECTION_PAUSE',env,fetchImpl);
  if(action==='DISPATCH_CANARY_PROJECTION'||action==='READ_CANARY_PROJECTION_SEND')
    return runCanaryProjection(true,action==='READ_CANARY_PROJECTION_SEND',env,fetchImpl);
  if(action==='START_CUTOVER'||action==='RECOVER_CUTOVER_START')return runCutoverStart(action==='RECOVER_CUTOVER_START',env,fetchImpl);
  const canaryProof=canaryProofActions.get(action);
  if(canaryProof)return runCanaryProof(canaryProof,env,fetchImpl);
  const canary=canaryActions.get(action);
  if(canary)return runCanarySetup(canary,env,fetchImpl);
  const finalize=finalizeActions.get(action);
  if(finalize)return runCutoverFinalize(finalize,env,fetchImpl);
  const reportOperation=reportActions.get(action);
  if(reportOperation)return runReportStage(reportOperation,env,fetchImpl);
  const viewOperation=viewActions.get(action);
  if(viewOperation)return runViews(viewOperation,env,fetchImpl);
  const originActions = ['DISPATCH_ORIGIN', 'RESUME_ORIGIN_DISPATCH', 'INSPECT_ORIGIN', 'PROBE_ORIGIN', 'SETTLE_ORIGIN', 'RECOVER_SETTLE'];
  const bSteps=[
    {code:'B_ADOPTION',receiptVersion:'adoptionWorkerVersion',states:['ADOPTION_RECORDED'],read:'read-b-adoption',
      actions:{ADOPT_B:'adopt-b',RECOVER_B_ADOPTION:'read-b-adoption'}},
    {code:'B_DAILY_SEND',receiptVersion:'sendWorkerVersion',states:['ACCEPTED','IN_FLIGHT'],read:'read-b-daily-send',
      actions:{DISPATCH_B_DAILY:'send-b-daily',RECOVER_B_DAILY_SEND:'read-b-daily-send'}},
    {code:'B_DAILY_PROOF',receiptVersion:'proofWorkerVersion',states:['VERIFIED'],read:'read-b-daily-proof',digest:'proofSha256',
      actions:{SETTLE_B_DAILY:'settle-b-daily',READ_B_DAILY_PROOF:'read-b-daily-proof'}},
    {code:'B_DAILY_READY',receiptVersion:'readyWorkerVersion',states:['RELEASED','IN_FLIGHT'],read:'read-b-daily-ready',
      recovery:'recover-b-daily-ready',
      actions:{RELEASE_B_DAILY:'release-b-daily',RECOVER_B_DAILY_READY:'recover-b-daily-ready',READ_B_DAILY_READY:'read-b-daily-ready'}},
    {code:'B_PROJECTION_PAUSE',receiptVersion:'pauseWorkerVersion',states:['PAUSE_RECORDED','ADMITTED'],read:'read-b-projection-pause',
      projections:['DETAIL','FINAL'],actions:{PAUSE_B_PROJECTION:'pause-b-projection',READ_B_PROJECTION_PAUSE:'read-b-projection-pause'}},
    {code:'B_PROJECTION_SEND',receiptVersion:'sendWorkerVersion',states:['VERIFIED','IN_FLIGHT'],read:'read-b-projection-send',
      projections:['DETAIL'],digest:'preimageSha256',
      actions:{DISPATCH_B_PROJECTION:'send-b-projection',READ_B_PROJECTION_SEND:'read-b-projection-send'}},
    {code:'B_PROJECTION_PROOF',receiptVersion:'proofWorkerVersion',states:['VERIFIED'],read:'read-b-projection-proof',
      projections:['DETAIL'],digest:'preimageSha256',
      actions:{SETTLE_B_PROJECTION:'settle-b-projection',READ_B_PROJECTION_PROOF:'read-b-projection-proof'}},
    {code:'B_PROJECTION_READY',receiptVersion:'readyWorkerVersion',states:['RELEASED','IN_FLIGHT'],read:'read-b-projection-ready',
      recovery:'recover-b-projection-ready',projections:['DETAIL'],
      actions:{RELEASE_B_PROJECTION:'release-b-projection',RECOVER_B_PROJECTION_READY:'recover-b-projection-ready',
        READ_B_PROJECTION_READY:'read-b-projection-ready'}},
    {code:'B_FINAL',receiptVersion:'proofWorkerVersion',states:['VERIFIED'],read:'read-b-final',digest:'proofSha256',
      actions:{VERIFY_B_FINAL:'verify-b-final',READ_B_FINAL:'read-b-final'}},
    {code:'B_FINAL_CLOSE',receiptVersion:'closeWorkerVersion',states:['COMPLETED','IN_FLIGHT'],read:'read-b-final-close',
      recovery:'recover-b-final-close',digest:'proofSha256',digestStates:['COMPLETED','IN_FLIGHT'],
      actions:{CLOSE_B_FINAL:'close-b-final',RECOVER_B_FINAL_CLOSE:'recover-b-final-close',READ_B_FINAL_CLOSE:'read-b-final-close'}},
    {code:'C_RESERVATION',receiptVersion:'reservationWorkerVersion',states:['RESERVED'],read:'read-c-reservation',successor:true,
      actions:{RESERVE_C:'reserve-c',RECOVER_C_RESERVATION:'read-c-reservation'}},
    {code:'PARK_B_TRANSFER',receiptVersion:'reservationWorkerVersion',states:['RESERVED'],read:'read-parked-b-transfer',successor:true,
      predecessorStates:['PARKED'],actions:{PARK_B_AND_RESERVE_C:'park-b-reserve-c',RECOVER_C_AFTER_PARK_B:'read-parked-b-transfer'}},
    {code:'C_DAILY_PAUSE',receiptVersion:'pauseWorkerVersion',states:['PAUSE_RECORDED','ADMITTED'],read:'read-c-daily-pause',successor:true,
      predecessorStates:['VERIFIED','PARKED'],actions:{PAUSE_C_DAILY:'pause-c-daily',READ_C_DAILY_PAUSE:'read-c-daily-pause'}},
    {code:'C_DAILY_SEND',receiptVersion:'sendWorkerVersion',states:['ACCEPTED','IN_FLIGHT'],read:'read-c-daily-send',successor:true,
      predecessorStates:['VERIFIED','PARKED'],actions:{DISPATCH_C_DAILY:'send-c-daily',READ_C_DAILY_SEND:'read-c-daily-send'}},
    {code:'C_DAILY_PROOF',receiptVersion:'proofWorkerVersion',states:['VERIFIED'],read:'read-c-daily-proof',successor:true,
      predecessorStates:['VERIFIED','PARKED'],digest:'proofSha256',actions:{SETTLE_C_DAILY:'settle-c-daily',READ_C_DAILY_PROOF:'read-c-daily-proof'}},
    {code:'C_DAILY_READY',receiptVersion:'readyWorkerVersion',states:['RELEASED','IN_FLIGHT'],read:'read-c-daily-ready',successor:true,
      recovery:'recover-c-daily-ready',predecessorStates:['VERIFIED','PARKED'],
      actions:{RELEASE_C_DAILY:'release-c-daily',RECOVER_C_DAILY_READY:'recover-c-daily-ready',READ_C_DAILY_READY:'read-c-daily-ready'}},
    {code:'C_PROJECTION_PAUSE',receiptVersion:'pauseWorkerVersion',states:['PAUSE_RECORDED','ADMITTED'],read:'read-c-projection-pause',successor:true,
      predecessorStates:['VERIFIED','PARKED'],projections:['DETAIL','FINAL'],actions:{PAUSE_C_PROJECTION:'pause-c-projection',READ_C_PROJECTION_PAUSE:'read-c-projection-pause'}},
    {code:'C_PROJECTION_SEND',receiptVersion:'sendWorkerVersion',states:['VERIFIED','IN_FLIGHT'],read:'read-c-projection-send',successor:true,
      predecessorStates:['VERIFIED','PARKED'],projections:['DETAIL'],digest:'preimageSha256',actions:{DISPATCH_C_PROJECTION:'send-c-projection',READ_C_PROJECTION_SEND:'read-c-projection-send'}},
    {code:'C_PROJECTION_PROOF',receiptVersion:'proofWorkerVersion',states:['VERIFIED'],read:'read-c-projection-proof',successor:true,
      predecessorStates:['VERIFIED','PARKED'],projections:['DETAIL'],digest:'preimageSha256',actions:{SETTLE_C_PROJECTION:'settle-c-projection',READ_C_PROJECTION_PROOF:'read-c-projection-proof'}},
    {code:'C_PROJECTION_READY',receiptVersion:'readyWorkerVersion',states:['RELEASED','IN_FLIGHT'],read:'read-c-projection-ready',successor:true,
      predecessorStates:['VERIFIED','PARKED'],projections:['DETAIL'],recovery:'recover-c-projection-ready',actions:{RELEASE_C_PROJECTION:'release-c-projection',READ_C_PROJECTION_READY:'read-c-projection-ready',RECOVER_C_PROJECTION_READY:'recover-c-projection-ready'}},
    {code:'C_FINAL',receiptVersion:'proofWorkerVersion',states:['VERIFIED'],read:'read-c-final',successor:true,
      predecessorStates:['VERIFIED','PARKED'],digest:'proofSha256',actions:{VERIFY_C_FINAL:'verify-c-final',READ_C_FINAL:'read-c-final'}},
    {code:'C_FINAL_CLOSE',receiptVersion:'closeWorkerVersion',states:['COMPLETED','IN_FLIGHT'],read:'read-c-final-close',successor:true,
      predecessorStates:['VERIFIED','PARKED'],recovery:'recover-c-final-close',digest:'proofSha256',digestStates:['COMPLETED','IN_FLIGHT'],
      actions:{CLOSE_C_FINAL:'close-c-final',RECOVER_C_FINAL_CLOSE:'recover-c-final-close',READ_C_FINAL_CLOSE:'read-c-final-close'}},
  ];
  const bStep=bSteps.find(step=>Object.hasOwn(step.actions,action));
  const fixtureActions=['SEED_FIXTURE','OPEN_ROUND','RECOVER_OPEN','RESERVE_B','RECOVER_B_RESERVATION','READ_ROUND_EVIDENCE','CLOSE_ROUND','SIMULATE_D_REVIEW',
    ...bSteps.flatMap(step=>Object.keys(step.actions)),...originActions];
  if (!['CLAIM_IDENTITY', 'RECOVER_IDENTITY', ...fixtureActions].includes(action)) throw new IdentityError('INPUT_INVALID');
  const { origin, headers } = runnerIdentity(env);

  const request = async operation => {
    let response;
    try {
      response = await fetchImpl(`${origin}/round-identity/${operation}`, {
        method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(10000),
      });
    } catch { throw new IdentityError('UNVERIFIED'); }
    if (response.status === 401 || response.status === 403) throw new IdentityError('AUTH_DENIED');
    if (response.status === 409) {
      const failure = await response.json().catch(() => null);
      throw new IdentityError(failure?.error === 'BINDING_CONFLICT' ? 'BINDING_CONFLICT' : 'SCOPE_CONFLICT');
    }
    if (operation === 'read' && response.status === 404) throw new IdentityError('NOT_FOUND');
    if (!response.ok) throw new IdentityError('UNVERIFIED');

    let result;
    try { result = await response.json(); }
    catch { throw new IdentityError('UNVERIFIED'); }
    if (!result || !uuid.test(result.roundId ?? '') ||
        !(result.state === 'EXISTING' || (operation === 'claim' && result.state === 'FRESH'))) {
      throw new IdentityError('UNVERIFIED');
    }
    return { state: result.state, roundId: result.roundId };
  };

  if (fixtureActions.includes(action)) {
    const { ISSUE348_UAT_RUN_ID: runId, ISSUE348_UAT_CASE: caseId, ISSUE348_UAT_MONTH: month,
      ISSUE348_UAT_PLAN_SHA256: planDigest, ISSUE348_UAT_WORKER_VERSION: version } = env;
    let fixture;
    try { fixture = await buildSerialUatFixture({ runId, caseId, month }); }
    catch { throw new IdentityError('INPUT_INVALID'); }
    if (!uuid.test(version ?? '') || fixture.planSha256 !== planDigest) throw new IdentityError('INPUT_INVALID');
    const { roundId } = await request('read');
    const requestHeaders = { ...headers, 'x-uat-worker-version': version, 'x-uat-round-id': roundId,
      'x-uat-run-id': runId, 'x-uat-case': caseId, 'x-uat-month': month };
    const fixtureRequest = (path, extra, deadlineMs = 15000) => fetchImpl(`${origin}${path}`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(deadlineMs), headers: { ...requestHeaders, ...extra },
    });
    const validMember = (member, role) => member?.role === role && uuid.test(member?.jobId ?? '') &&
      /^exp_[a-f0-9]{32}_[a-f0-9-]{36}$/.test(member?.expenseId ?? '');

    if (originActions.includes(action)) {
      const { ISSUE348_UAT_ORIGIN_FINGERPRINT: fingerprint, ISSUE348_UAT_ORIGIN_PREIMAGE_DIGEST: preimage } = env;
      const settle = action === 'SETTLE_ORIGIN', recover = action === 'RECOVER_SETTLE', inspect = action === 'INSPECT_ORIGIN';
      const resume=action==='RESUME_ORIGIN_DISPATCH', dispatch=action==='DISPATCH_ORIGIN'||resume, unpinned=inspect||dispatch;
      if ((!unpinned && !digest.test(fingerprint ?? '')) || ((settle || recover) && !digest.test(preimage ?? ''))) {
        throw new IdentityError('INPUT_INVALID');
      }
      const originRequest = async (operation, expectedStates) => {
        const extra = { ...(!unpinned ? { 'x-uat-origin-fingerprint': fingerprint } : {}),
          ...(settle || recover ? { 'x-uat-origin-preimage': preimage } : {}) };
        const response = await fixtureRequest(`/round-origin/${operation}`, extra, ['inspect','prepared'].includes(operation) ? 15000 : 240000);
        if (response.status === 401 || response.status === 403) throw new IdentityError('AUTH_DENIED');
        const result = await response.json();
        if (!response.ok) {
          const code = result?.error;
          const rejected = ['ORIGIN_NOT_READY', 'ORIGIN_DISPATCH_NOT_READY', 'ORIGIN_UNVERIFIED', 'WORKER_VERSION_MISMATCH', 'BINDING_CONFLICT', 'SCOPE_CONFLICT'];
          const knownRejection = [400, 409, 503].includes(response.status) && rejected.includes(code);
          throw new IdentityError(knownRejection ? code : 'SETTLEMENT_UNVERIFIED');
        }
        const { state, fingerprint: observed, preimageDigest } = result ?? {};
        if(result?.roundId===roundId&&result.workerVersion===version&&state==='PAUSED'&&expectedStates.includes(state))return {roundId,state};
        if (result?.roundId !== roundId || result?.workerVersion !== version || !expectedStates.includes(state) ||
            !digest.test(observed ?? '') || (!unpinned && observed !== fingerprint) ||
            (state === 'IN_FLIGHT' ? preimageDigest !== null : !digest.test(preimageDigest ?? '')) ||
            ((settle || recover) && preimageDigest !== preimage)) throw new IdentityError('SETTLEMENT_UNVERIFIED');
        return { roundId, state, fingerprint: observed, preimageDigest };
      };
      if(dispatch){
        if(resume)await originRequest('prepared',['PAUSED']);
        else{
          try{await originRequest('prepare',['PAUSED']);}
          catch(error){
            if(error instanceof IdentityError&&error.code!=='SETTLEMENT_UNVERIFIED')throw error;
            try{await originRequest('prepared',['PAUSED']);}
            catch{throw new IdentityError('ORIGIN_DISPATCH_UNKNOWN');}
          }
        }
        try{return await originRequest('dispatch',['IN_FLIGHT']);}
        catch(error){if(error instanceof IdentityError&&error.code!=='SETTLEMENT_UNVERIFIED')throw error;}
        try{return await originRequest('inspect',['IN_FLIGHT','VERIFIED']);}
        catch{throw new IdentityError('ORIGIN_DISPATCH_UNKNOWN');}
      }
      if (inspect || action === 'PROBE_ORIGIN') {
        try { return inspect ? await originRequest('inspect', ['IN_FLIGHT', 'VERIFIED']) : await originRequest('probe', ['MATCHED']); }
        catch (error) { throw error instanceof IdentityError && error.code !== 'SETTLEMENT_UNVERIFIED' ? error : new IdentityError('ORIGIN_UNVERIFIED'); }
      }
      if (settle) {
        try { return await originRequest('settle', ['VERIFIED']); }
        catch (error) { if (error instanceof IdentityError && error.code !== 'SETTLEMENT_UNVERIFIED') throw error; }
      }
      // A missing receipt can be an in-flight commit. Never repeat SETTLE.
      try { return await originRequest('inspect', ['VERIFIED']); }
      catch (error) {
        if (error instanceof IdentityError && error.code !== 'SETTLEMENT_UNVERIFIED') throw error;
        throw new IdentityError('SETTLEMENT_UNKNOWN');
      }
    }

    if(bStep){
      const {code,states,receiptVersion,projections}=bStep;
      const operation=bStep.actions[action],grantId=env[`ISSUE348_UAT_${code}_GRANT_ID`];
      const bJobId=env.ISSUE348_UAT_B_JOB_ID,fingerprint=env.ISSUE348_UAT_ORIGIN_FINGERPRINT;
      const jobId=bStep.successor?env.ISSUE348_UAT_C_JOB_ID:bJobId;
      const isolation=env.ISSUE348_UAT_B_ADOPTION_ISOLATION_SHA256,expiresAt=env.ISSUE348_UAT_B_ADOPTION_EXPIRES_AT;
      if(!uuid.test(grantId??'')||!uuid.test(jobId??'')||!uuid.test(bJobId??'')||(bStep.successor&&jobId===bJobId)||!digest.test(fingerprint??'')||
        (action==='ADOPT_B'&&(!digest.test(isolation??'')||!Number.isFinite(Date.parse(expiresAt))||new Date(expiresAt).toISOString()!==expiresAt)))
        throw new IdentityError('INPUT_INVALID');
      const request=async endpoint=>{
        const adopting=endpoint==='adopt-b';
        const subject=bStep.successor?{'x-uat-c-grant-id':grantId,'x-uat-c-job-id':jobId}:{'x-uat-b-grant-id':grantId};
        const response=await fixtureRequest(`/round-control/${endpoint}`,{...subject,'x-uat-b-job-id':bJobId,
          'x-uat-origin-fingerprint':fingerprint,...(adopting?{'x-uat-b-isolation-sha256':isolation,'x-uat-b-grant-expires-at':expiresAt}:{})},
          endpoint===bStep.read?15000:120000);
        if(response.status===401||response.status===403)throw new IdentityError('AUTH_DENIED');
        const result=await response.json().catch(()=>null);
        if(!response.ok){
          const allowed=['SCOPE_CONFLICT','BINDING_CONFLICT','WORKER_VERSION_MISMATCH',`${code}_INPUT_INVALID`,`${code}_NOT_READY`];
          throw new IdentityError(allowed.includes(result?.error)?result.error:`${code}_UNVERIFIED`);
        }
        const recorded=result?.[receiptVersion];
        const needsDigest=bStep.digest&&(bStep.digestStates??['VERIFIED']).includes(result?.state);
        const proof=needsDigest?result?.[bStep.digest]:undefined;
        if(!states.includes(result?.state)||result.roundId!==roundId||result.jobId!==jobId||result.workerVersion!==version||
          !uuid.test(recorded??'')||(bStep.successor&&result.predecessorJobId!==bJobId)||
          (bStep.predecessorStates&&!bStep.predecessorStates.includes(result.predecessorState))||(needsDigest&&!digest.test(proof??''))||
          (endpoint!==bStep.read&&endpoint!==bStep.recovery&&recorded!==version))throw new IdentityError(`${code}_UNVERIFIED`);
        const details={};
        if(projections){
          const {projection,stageIndex}=result;
          if(!Number.isSafeInteger(stageIndex)||stageIndex<0||stageIndex>501||
            (stageIndex===0?projection!=='EXPENSE_RAW':!projections.includes(projection)))
            throw new IdentityError(`${code}_UNVERIFIED`);
          Object.assign(details,{projection,stageIndex});
        }
        return {state:result.state,roundId,jobId,[receiptVersion]:recorded,...details,...(proof?{[bStep.digest]:proof}:{}),
          ...(bStep.successor?{predecessorJobId:bJobId}:{}),
          ...(bStep.predecessorStates?{predecessorState:result.predecessorState}:{})};
      };
      if(operation!==bStep.read){
        try{return await request(operation);}
        catch(error){if(error instanceof IdentityError&&error.code!==`${code}_UNVERIFIED`)throw error;}
      }
      try{return await request(bStep.read);}
      catch(error){if(error instanceof IdentityError&&error.code!==`${code}_UNVERIFIED`)throw error;throw new IdentityError(`${code}_UNKNOWN`);}
    }

    if(action==='READ_ROUND_EVIDENCE'||action==='CLOSE_ROUND'||action==='SIMULATE_D_REVIEW'){
      const simulating=action==='SIMULATE_D_REVIEW';
      const dJob=env.ISSUE348_UAT_D_JOB_ID;
      if(simulating&&(caseId!=='four-statuses'||!uuid.test(dJob??'')))throw new IdentityError('INPUT_INVALID');
      const closing=action==='CLOSE_ROUND';
      const fingerprint=env.ISSUE348_UAT_ORIGIN_FINGERPRINT;
      if(!digest.test(fingerprint??''))throw new IdentityError('INPUT_INVALID');
      const readEvidence=async path=>{
        const extra={'x-uat-origin-fingerprint':fingerprint};
        if(path==='/round-control/simulate-d-review')extra['x-uat-d-job-id']=dJob;
        const response=await fixtureRequest(path,extra)
          .catch(()=>null);
        if(response?.status===401||response?.status===403)throw new IdentityError('AUTH_DENIED');
        const body=await response?.json().catch(()=>null);
        if(path==='/round-control/simulate-d-review'&&response?.status===409&&
          ['D_REVIEW_NOT_READY','D_REVIEW_HELD','SCOPE_CONFLICT','WORKER_VERSION_MISMATCH'].includes(body?.error))
          throw new IdentityError(body.error);
        if(path==='/round-control/close'&&response?.status===409&&
          ['ROUND_CLOSE_NOT_READY','ROUND_CLOSE_HELD','SCOPE_CONFLICT','WORKER_VERSION_MISMATCH'].includes(body?.error))
          throw new IdentityError(body.error);
        if(!response?.ok||body?.roundId!==roundId||body?.workerVersion!==version||!['OPEN','CLOSED'].includes(body.state)||closing&&body.state!=='CLOSED'||
          body.selected!==fixture.plan.selectedRoles.length||!Array.isArray(body.members)||body.members.length!==body.selected)
          throw new IdentityError('ROUND_EVIDENCE_UNVERIFIED');
        const counts={VERIFIED:0,PARKED:0,RECONCILE:0,NOT_STARTED:0};
        const jobs=body.members.map(row=>row?.jobId);
        if(new Set(jobs).size!==jobs.length)throw new IdentityError('ROUND_EVIDENCE_UNVERIFIED');
        for(const [index,row] of body.members.entries()){
          if(!uuid.test(row?.jobId??'')||row.ordinal!==index||!Object.hasOwn(counts,row.category)||
            !['RECORDED','NO_RECORDED_RESERVATION'].includes(row.reservation)||
            [row.verifiedStages,row.unresolvedStages,row.admittedOperations].some(count=>!Number.isSafeInteger(count)||count<0)||
            (row.successorJobId!==null&&(row.successorJobId!==jobs[index+1]||body.members[index+1]?.reservation!=='RECORDED'))||
            (['VERIFIED','PARKED'].includes(row.category)&&!digest.test(row.proofSha256??''))||
            (row.category==='VERIFIED'&&!uuid.test(row.proofWorkerVersion??''))||
            (body.state==='CLOSED'&&row.closedCategory!==row.category))
            throw new IdentityError('ROUND_EVIDENCE_UNVERIFIED');
          counts[row.category]++;
        }
        if(Object.keys(counts).some(key=>body.counts?.[key]!==counts[key]))throw new IdentityError('ROUND_EVIDENCE_UNVERIFIED');
        const {workerVersion,...evidence}=body;
        return evidence;
      };
      if(simulating){
        // Never replay a mutation on transport failure. Only the original round can confirm it.
        let evidence;
        try{evidence=await readEvidence('/round-control/simulate-d-review');}
        catch(error){
          if(!(error instanceof IdentityError)||error.code!=='ROUND_EVIDENCE_UNVERIFIED')throw error;
          evidence=await readEvidence('/round-control/read-evidence');
        }
        const d=evidence.members[2];
        if(evidence.state!=='OPEN'||d.jobId!==dJob||d.jobState!=='REVIEW'||
          d.reservation!=='NO_RECORDED_RESERVATION'||evidence.members.some((m,i)=>
            m.category!==fixture.plan.expectedCategories[fixture.plan.selectedRoles[i]]))
          throw new IdentityError('D_REVIEW_UNVERIFIED');
        return evidence;
      }
      if(!closing)return readEvidence('/round-control/read-evidence');
      try{return await readEvidence('/round-control/close');}
      catch(error){
        if(!(error instanceof IdentityError)||error.code!=='ROUND_EVIDENCE_UNVERIFIED')throw error;
      }
      try{return await readEvidence('/round-control/read-evidence');}
      catch(error){
        if(!(error instanceof IdentityError)||error.code!=='ROUND_EVIDENCE_UNVERIFIED')throw error;
        throw new IdentityError('ROUND_CLOSE_UNKNOWN');
      }
    }

    if (action !== 'SEED_FIXTURE') {
      const { ISSUE348_UAT_ORIGIN_FINGERPRINT: fingerprint, ISSUE348_UAT_ORIGIN_PREIMAGE_DIGEST: preimage } = env;
      if (!digest.test(fingerprint ?? '') || (['OPEN_ROUND','RESERVE_B'].includes(action) && !digest.test(preimage ?? ''))) {
        throw new IdentityError('INPUT_INVALID');
      }
      const openRequest = async operation => {
        const extra = { 'x-uat-origin-fingerprint': fingerprint,
          ...(action === 'OPEN_ROUND' ? { 'x-uat-origin-preimage': preimage } : {}) };
        const response = await fixtureRequest(`/round-control/${operation}`, extra);
        if (response.status === 401 || response.status === 403) throw new IdentityError('AUTH_DENIED');
        const result = await response.json();
        if (!response.ok) {
          const code = result?.error;
          const rejected = ['OPEN_NOT_READY', 'FIXTURE_UNVERIFIED', 'ORIGIN_UNVERIFIED', 'WORKER_VERSION_MISMATCH',
            'SCOPE_CONFLICT', 'BINDING_CONFLICT'];
          throw new IdentityError(rejected.includes(code) ? code : 'OPEN_UNVERIFIED');
        }
        const { members, state } = result ?? {};
        const roles = fixture.plan.selectedRoles;
        if (result?.roundId !== roundId || result?.workerVersion !== version || !['OPEN', 'CLOSED'].includes(state) ||
            !Array.isArray(members) || members.length !== roles.length ||
            members.some((member, i) => !validMember(member, roles[i])) ||
            new Set(members.map(member => member.jobId)).size !== members.length ||
            new Set(members.map(member => member.expenseId)).size !== members.length) {
          throw new IdentityError('OPEN_UNVERIFIED');
        }
        return { state, roundId, members };
      };
      if(action==='RESERVE_B'||action==='RECOVER_B_RESERVATION'){
        const round=await openRequest('read'),b=round.members[0];
        if(!b||b.role!=='B'||action==='RESERVE_B'&&round.state!=='OPEN')throw new IdentityError('B_RESERVATION_NOT_READY');
        const read=async(operation)=>{
          const response=await fixtureRequest('/round-control/'+operation,{'x-uat-origin-fingerprint':fingerprint,
            ...(operation==='reserve-b'?{'x-uat-origin-preimage':preimage}:{})},operation==='reserve-b'?240000:15000);
          if(response.status===401||response.status===403)throw new IdentityError('AUTH_DENIED');
          const result=await response.json();
          if(!response.ok){
            const rejected=['B_RESERVATION_NOT_READY','SCOPE_CONFLICT','BINDING_CONFLICT','WORKER_VERSION_MISMATCH'];
            throw new IdentityError(rejected.includes(result?.error)?result.error:'B_RESERVATION_UNVERIFIED');
          }
          const {state,jobId,reservationWorkerVersion}=result??{};
          if(result?.roundId!==roundId||result.workerVersion!==version||state!=='RESERVED'||jobId!==b.jobId||
            !uuid.test(reservationWorkerVersion??'')||operation==='reserve-b'&&reservationWorkerVersion!==version)
            throw new IdentityError('B_RESERVATION_UNVERIFIED');
          return {state,roundId,jobId,reservationWorkerVersion};
        };
        if(action==='RESERVE_B'){
          try{return await read('reserve-b');}
          catch(error){if(error instanceof IdentityError&&error.code!=='B_RESERVATION_UNVERIFIED')throw error;}
        }
        try{return await read('read-b-reservation');}
        catch(error){
          if(error instanceof IdentityError&&error.code!=='B_RESERVATION_UNVERIFIED')throw error;
          throw new IdentityError('B_RESERVATION_UNKNOWN');
        }
      }
      if (action === 'OPEN_ROUND') {
        try { return await openRequest('open'); }
        catch (error) {
          if (error instanceof IdentityError && error.code !== 'OPEN_UNVERIFIED') throw error;
        }
      }
      // A request may still be in flight. A missing snapshot never causes
      // another mutating request, even from the explicit recovery command.
      try { return await openRequest('read'); }
      catch (error) {
        if (error instanceof IdentityError && error.code !== 'OPEN_UNVERIFIED') throw error;
        throw new IdentityError('OPEN_UNKNOWN');
      }
    }

    const members = [];
    for (const { role } of fixture.plan.expenses) {
      let result, response;
      try {
        response = await fixtureRequest('/round-fixture/seed', { 'x-uat-role': role });
        result = await response.json();
      } catch { throw new IdentityError('SEED_UNVERIFIED'); }
      if (!response.ok) {
        const code = result?.error;
        throw new IdentityError(['SEED_NOT_READY', 'WORKER_VERSION_MISMATCH', 'SCOPE_CONFLICT', 'BINDING_CONFLICT'].includes(code) ? code : 'SEED_UNVERIFIED');
      }
      const member = result?.member;
      if (result?.roundId !== roundId || result?.workerVersion !== version || !validMember(member, role) ||
          members.some(earlier => earlier.expenseId === member.expenseId || earlier.jobId === member.jobId)) {
        throw new IdentityError('SEED_UNVERIFIED');
      }
      members.push({ role, expenseId: member.expenseId, jobId: member.jobId });
    }
    return { roundId, members };
  }
  if (action === 'RECOVER_IDENTITY') return request('read');
  try { return await request('claim'); }
  catch (error) {
    if (['AUTH_DENIED', 'SCOPE_CONFLICT', 'BINDING_CONFLICT'].includes(error.code)) throw error;
    // The mutation may have reached D1. Resolve only by reading the same key.
    try { return await request('read'); }
    catch { throw new IdentityError('CLAIM_UNKNOWN'); }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    if (process.argv.length !== 3) throw new IdentityError('INPUT_INVALID');
    console.log(JSON.stringify(await runSerialUatIdentity(process.argv[2], process.env)));
  } catch (error) {
    console.error(error instanceof IdentityError ? error.message : 'ISSUE348_UAT_IDENTITY_UNVERIFIED');
    process.exitCode = 1;
  }
}
