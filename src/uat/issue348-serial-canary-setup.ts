import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {operateContinuousCanary} from '../admin/continuous-canary-operator';
import {pilotUuid} from '../admin/serial-pilot-identity';
import {parseUatCutoverTabs,uatWorkbookCutoverEnv} from './issue348-serial-cutover-config';
import {uatCutoverFinalReceiptSql} from './issue348-serial-cutover-finalize';
import {controlUatCanaryDaily,type UatCanaryCutoverContext} from './issue348-serial-canary-daily';
import {controlUatCanaryDailySend} from './issue348-serial-canary-send';
import {controlUatCanaryDailyProof} from './issue348-serial-canary-proof';
import {controlUatCanaryProjectionPause} from './issue348-serial-canary-projection';
import {controlUatCanaryLedgerSend} from './issue348-serial-canary-ledger-send';
import {controlUatCanaryLedgerRelease} from './issue348-serial-canary-ledger-release';
import {canaryFinalClosureReceipt,controlUatCanaryFinal} from './issue348-serial-canary-final';
import {readUatCanaryNext} from './issue348-serial-canary-next';
import {controlUatCanaryDailyRelease,type UatCanaryDailyReleaseEnv} from './issue348-serial-canary-release';

import {controlUatCanaryDuplicate} from './issue348-serial-canary-duplicate';
import {controlUatCanaryUndo} from './issue348-serial-canary-undo';
import {controlUatCanaryUndoPause} from './issue348-serial-canary-undo-pause';
import {controlUatCanaryUndoSend} from './issue348-serial-canary-undo-send';
import {controlUatCanaryUndoProof} from './issue348-serial-canary-undo-proof';
import {controlUatCanaryUndoRelease} from './issue348-serial-canary-undo-release';
import {controlUatCanaryUndoFinalProof,type UatCanaryUndoFinalEnv} from './issue348-serial-canary-undo-final';
import {controlUatCanaryUndoFinalClose} from './issue348-serial-canary-undo-final-close';

type Phase='PREPARE'|'CONFIRM'|'RECONCILE_CONFIRM'|'ARM_CONFIRM';
type Operation=Phase|'read'|'daily/prepare'|'daily/read'|'daily/send'|'daily/read-send'|'daily/probe'|'daily/settle'|'daily/read-proof'|
  'daily/release'|'daily/read-release'|'daily/recover-release'|'projection/next'|'projection/prepare'|'projection/read-pause'|'projection/send'|'projection/read-send'|'projection/release'|'projection/read-release'|'projection/recover-release'|'final/probe'|'final/settle'|'final/read-proof'|'final/close'|'final/read-close'|'final/recover-close'|'duplicate/arm'|'duplicate/deliver'|'duplicate/verify'|'duplicate/read'|'undo/execute'|'undo/arm'|'undo/read'|'undo-projection/prepare'|'undo-projection/read'|'undo-projection/send'|'undo-projection/read-send'|'undo-projection/settle'|'undo-projection/read-proof'|'undo-projection/release'|'undo-projection/read-release'|'undo-projection/recover-release'|'undo-final/prove'|'undo-final/read-proof'|'undo-final/close'|'undo-final/read-close'|'undo-final/recover-close';
export interface UatCanarySetupEnv extends UatCanaryDailyReleaseEnv,UatCanaryUndoFinalEnv {
  ISSUE348_UAT_CANARY_SETUP_ENABLED?:string;
}
const path=/^\/workbook-cutover\/canary\/(read|PREPARE|CONFIRM|RECONCILE_CONFIRM|ARM_CONFIRM|duplicate\/(?:arm|deliver|verify|read)|undo\/(?:execute|arm|read)|undo-final\/(?:prove|read-proof|close|read-close|recover-close)|undo-projection\/(?:prepare|read|send|read-send|settle|read-proof|release|read-release|recover-release)|final\/(?:probe|settle|read-proof|close|read-close|recover-close)|projection\/(?:next|prepare|read-pause|send|read-send|release|read-release|recover-release)|daily\/(?:prepare|read|send|read-send|probe|settle|read-proof|release|read-release|recover-release))$/;
const sha=/^[0-9a-f]{64}$/;
const integrity=`(SELECT count(*) FROM sqlite_master WHERE type='trigger' AND tbl_name='issue348_uat_canary_setup_grants'
  AND name IN ('issue348_uat_canary_setup_grant_insert','issue348_uat_canary_setup_grant_revoke','issue348_uat_canary_setup_grant_no_delete'))=3`;
const complete:Record<Phase,readonly string[]>={
  PREPARE:['DRAFT'],CONFIRM:['CONFIRMED'],RECONCILE_CONFIRM:['DRAFT','CONFIRMED'],ARM_CONFIRM:['ARMED_CONFIRM'],
};

export function parseUatCanarySetupPath(urlPath:string){
  return (path.exec(urlPath)?.[1] as Operation|undefined)??null;
}

export async function controlUatCanarySetup(phase:Operation,env:UatCanarySetupEnv,request:Request,binding:string){
  const db=env.UAT_DB,book=env.ISSUE348_UAT_SPREADSHEET_ID,database=env.ISSUE348_UAT_D1_ID,version=env.CF_VERSION_METADATA?.id;
  const claim=request.headers.get('x-uat-cutover-operation')??'',proof=request.headers.get('x-uat-cutover-proof-sha256')??'';
  const conflict=(error:string)=>({status:409,body:{error}});
  const unavailable=()=>conflict('CANARY_SETUP_NOT_READY');
  const unknown=()=>({status:503,body:{error:'CANARY_SETUP_UNVERIFIED'}});
  const observed=({state,recovered}:{state:string;recovered:number})=>({status:200,
    body:{state,proofSha256:proof,workerVersion:version,...(recovered===1?{confirmationRecovered:true}:{})}});
  if(!pilotUuid.test(claim)||!sha.test(proof))return {status:400,body:{error:'CANARY_SETUP_INPUT_INVALID'}};
  if(!version||!pilotUuid.test(version)||request.headers.get('x-uat-worker-version')!==version)return conflict('WORKER_VERSION_MISMATCH');
  if(!book||!/^[A-Za-z0-9_-]{20,128}$/.test(book)||!database||!pilotUuid.test(database)||
    await serialUatDigest([serialUatNamespace,database,book])!==binding)return conflict('BINDING_CONFLICT');
  const stable=()=>env.UAT_DB===db&&env.ISSUE348_UAT_D1_ID===database&&env.ISSUE348_UAT_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===version;
  const namespace=(await serialUatDigest([serialUatNamespace,'source-provenance',binding,claim])).slice(0,32);
  const base=`FROM issue348_uat_provenance_receipt r
    JOIN issue348_uat_provenance_approvals a ON a.worker_version=r.worker_version AND a.claim_token=r.claim_token
      AND a.isolation_evidence_sha256=r.isolation_evidence_sha256
    JOIN issue348_uat_binding_guard b ON b.singleton=1 AND b.binding_sha256=a.binding_sha256
    JOIN serial_source_provenance_activation s ON s.singleton=1 AND s.namespace=r.namespace AND s.activated_at=r.activated_at
    JOIN serial_job_provenance_activation j ON j.singleton=1 AND j.spreadsheet_id=s.spreadsheet_id AND j.activated_at=r.activated_at
    JOIN continuous_daily_cutovers c ON c.spreadsheet_id=s.spreadsheet_id AND c.state='ACTIVE'
    LEFT JOIN continuous_canary_operator w ON w.spreadsheet_id=c.spreadsheet_id`;
  const pinned=`r.singleton=1 AND r.claim_token=? AND r.namespace=? AND a.report_proof_sha256=? AND b.binding_sha256=?
    AND s.spreadsheet_id=? AND EXISTS(SELECT 1 FROM stable_sync_cutover WHERE singleton=1 AND state='ACTIVE')
    AND (${uatCutoverFinalReceiptSql})='RELEASED'`;
  const expected=[claim,namespace,proof,binding,book,binding,book,claim,'RELEASE',proof];
  const context:UatCanaryCutoverContext={db,book,binding,claim,proof,version,stable,readySql:`SELECT 1 ${base} WHERE ${pinned}`,readyArgs:expected};
  if(phase==='daily/prepare'||phase==='daily/read')return controlUatCanaryDaily(phase==='daily/read',env,context);
  if(phase==='daily/send'||phase==='daily/read-send')return controlUatCanaryDailySend(phase==='daily/read-send',env,context);
  if(phase==='daily/probe'||phase==='daily/settle'||phase==='daily/read-proof'){
    const action=phase==='daily/probe'?'probe':phase==='daily/settle'?'settle':'read-proof';
    return controlUatCanaryDailyProof(action,env,context,request.headers.get('x-uat-canary-daily-preimage'));
  }
  if(phase==='daily/release'||phase==='daily/read-release'||phase==='daily/recover-release'){
    const action=phase==='daily/release'?'release':phase==='daily/read-release'?'read-release':'recover-release';
    return controlUatCanaryDailyRelease(action,env,context,request.headers.get('x-uat-canary-daily-preimage'));
  }
  if(phase==='projection/next'){
    const tabs=env.ISSUE348_UAT_CUTOVER_TABS;
    return readUatCanaryNext({...context,stable:()=>stable()&&env.ISSUE348_UAT_CUTOVER_TABS===tabs},
      tabs,request.headers.get('x-uat-canary-daily-preimage'));
  }
  if(phase==='projection/prepare'||phase==='projection/read-pause'){
    return controlUatCanaryProjectionPause(phase==='projection/read-pause',env,context,
      request.headers.get('x-uat-canary-projection'),request.headers.get('x-uat-canary-daily-preimage'));
  }
  if(phase==='projection/send'||phase==='projection/read-send'){
    return controlUatCanaryLedgerSend(phase==='projection/read-send',env,context,
      request.headers.get('x-uat-canary-projection'),request.headers.get('x-uat-canary-daily-preimage'));
  }
  if(phase==='projection/release'||phase==='projection/read-release'||phase==='projection/recover-release'){
    const action=phase==='projection/release'?'release':phase==='projection/recover-release'?'recover-release':'read-release';
    return controlUatCanaryLedgerRelease(action,env,context,request.headers.get('x-uat-canary-projection'),
      request.headers.get('x-uat-canary-daily-preimage'),request.headers.get('x-uat-canary-projection-preimage'));
  }
  if(phase==='final/probe'||phase==='final/settle'||phase==='final/read-proof'){
    const action=phase==='final/probe'?'probe':phase==='final/settle'?'settle':'read-proof';
    return controlUatCanaryFinal(action,env,context,request.headers.get('x-uat-canary-daily-preimage'),
      request.headers.get('x-uat-canary-final-digest'));
  }
  if(phase==='final/close'||phase==='final/read-close'||phase==='final/recover-close'){
    const action=phase==='final/close'?'release':phase==='final/recover-close'?'recover-release':'read-release';
    const preimage=request.headers.get('x-uat-canary-daily-preimage');
    return controlUatCanaryLedgerRelease(action,env,context,'FINAL',preimage,request.headers.get('x-uat-canary-final-digest'),
      canaryFinalClosureReceipt(context,preimage??''));
  }
  if(phase==='duplicate/arm'||phase==='duplicate/deliver'||phase==='duplicate/verify'||phase==='duplicate/read'){
    const action=phase==='duplicate/arm'?'arm':phase==='duplicate/deliver'?'deliver':phase==='duplicate/verify'?'verify':'read';
    return controlUatCanaryDuplicate(action,env,context,request.headers.get('x-uat-canary-daily-preimage'),
      request.headers.get('x-uat-canary-final-digest'),request.headers.get('x-uat-canary-duplicate-epoch'));
  }
  if(phase==='undo/execute'||phase==='undo/arm'||phase==='undo/read'){
    const action=phase==='undo/execute'?'execute':phase==='undo/arm'?'arm':'read';
    return controlUatCanaryUndo(action,env,context,request.headers.get('x-uat-canary-daily-preimage'),
      request.headers.get('x-uat-canary-final-digest'),request.headers.get('x-uat-canary-duplicate-epoch'),
      request.headers.get('x-uat-canary-undo-epoch'));
  }
  if(phase==='undo-final/close'||phase==='undo-final/read-close'||phase==='undo-final/recover-close'){
    const action=phase==='undo-final/close'?'release':phase==='undo-final/read-close'?'read-release':'recover-release';
    return controlUatCanaryUndoFinalClose(action,env,context,request.headers.get('x-uat-canary-projection'),
      request.headers.get('x-uat-canary-daily-preimage'),request.headers.get('x-uat-canary-final-digest'),
      request.headers.get('x-uat-canary-duplicate-epoch'),request.headers.get('x-uat-canary-undo-epoch'),
      request.headers.get('x-uat-canary-undo-daily-proof'));
  }
  if(phase==='undo-final/prove'||phase==='undo-final/read-proof'){
    if(request.headers.get('x-uat-canary-projection')!=='FINAL')return {status:400,body:{error:'CANARY_UNDO_FINAL_INPUT_INVALID'}};
    return controlUatCanaryUndoFinalProof(phase==='undo-final/read-proof',env,context,
      request.headers.get('x-uat-canary-daily-preimage'),request.headers.get('x-uat-canary-final-digest'),
      request.headers.get('x-uat-canary-duplicate-epoch'),request.headers.get('x-uat-canary-undo-epoch'));
  }
  if(phase==='undo-projection/prepare'||phase==='undo-projection/read'){
    return controlUatCanaryUndoPause(phase==='undo-projection/read',env,context,request.headers.get('x-uat-canary-projection'),
      request.headers.get('x-uat-canary-daily-preimage'),request.headers.get('x-uat-canary-final-digest'),
      request.headers.get('x-uat-canary-duplicate-epoch'),request.headers.get('x-uat-canary-undo-epoch'));
  }
  if(phase==='undo-projection/send'||phase==='undo-projection/read-send'){
    return controlUatCanaryUndoSend(phase==='undo-projection/read-send',env,context,request.headers.get('x-uat-canary-projection'),
      request.headers.get('x-uat-canary-daily-preimage'),request.headers.get('x-uat-canary-final-digest'),
      request.headers.get('x-uat-canary-duplicate-epoch'),request.headers.get('x-uat-canary-undo-epoch'));
  }
  if(phase==='undo-projection/settle'||phase==='undo-projection/read-proof'){
    return controlUatCanaryUndoProof(phase==='undo-projection/read-proof',env,context,request.headers.get('x-uat-canary-projection'),
      request.headers.get('x-uat-canary-daily-preimage'),request.headers.get('x-uat-canary-final-digest'),
      request.headers.get('x-uat-canary-duplicate-epoch'),request.headers.get('x-uat-canary-undo-epoch'));
  }
  if(phase==='undo-projection/release'||phase==='undo-projection/read-release'||phase==='undo-projection/recover-release'){
    const action=phase==='undo-projection/release'?'release':phase==='undo-projection/read-release'?'read-release':'recover-release';
    return controlUatCanaryUndoRelease(action,env,context,request.headers.get('x-uat-canary-projection'),
      request.headers.get('x-uat-canary-daily-preimage'),request.headers.get('x-uat-canary-final-digest'),
      request.headers.get('x-uat-canary-duplicate-epoch'),request.headers.get('x-uat-canary-undo-epoch'),
      request.headers.get('x-uat-canary-undo-daily-proof'));
  }
  const observe=()=>db.prepare(`SELECT COALESCE(w.state,'UNPREPARED') AS state,
    (w.state='DRAFT' AND EXISTS(SELECT 1 FROM continuous_canary_confirm_attempts x
      JOIN expense_documents d ON d.document_id=x.document_id AND d.expense_id=x.expense_id AND d.status='WAITING_CONFIRM'
        AND d.updated_at=x.recovered_updated_at AND d.normalized_json=x.snapshot_normalized_json
      WHERE x.spreadsheet_id=w.spreadsheet_id AND x.expense_id=w.expense_id AND x.document_id=w.document_id
        AND x.state='INVALIDATED')) AS recovered
    ${base} WHERE ${pinned}`).bind(...expected).first<{state:string;recovered:number}>();
  const phaseState=await observe();
  if(!phaseState||!stable())return unavailable();
  if(phase==='read')return observed(phaseState);

  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,tabs=env.ISSUE348_UAT_CUTOVER_TABS;
  const ids=parseUatCutoverTabs(tabs);
  const valid=()=>stable()&&env.ISSUE348_UAT_CANARY_SETUP_ENABLED==='true'&&env.ISSUE348_UAT_CUTOVER_TABS===tabs&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer;
  if(!ids||!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!valid())return unavailable();
  const writerHash=await serialUatDigest([serialUatNamespace,'canary-setup-writer',writer]);
  const live=`SELECT g.isolation_sha256,g.expires_at ${base}
    JOIN issue348_uat_canary_setup_grants g ON g.claim_token=r.claim_token AND g.binding_sha256=b.binding_sha256
      AND g.proof_sha256=a.report_proof_sha256
    WHERE ${pinned} AND g.phase=? AND g.worker_version=? AND g.writer_sha256=? AND g.revoked_at IS NULL
      AND strftime('%Y-%m-%dT%H:%M:%fZ','now')<g.expires_at AND ${integrity}
      AND c.legacy_sheet_id=? AND c.continuous_sheet_id=? AND c.raw_sheet_id=? AND c.detail_sheet_id=?
      AND NOT EXISTS(SELECT 1 FROM expense_events e WHERE w.expense_id IS NULL OR e.expense_id<>w.expense_id)
      AND NOT EXISTS(SELECT 1 FROM sync_jobs x WHERE w.expense_id IS NULL OR x.entity_type<>'EXPENSE' OR x.entity_key<>w.expense_id)
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_rounds)`;
  const args=[...expected,phase,version,writerHash,ids.legacyDailyId,ids.dailyId,ids.rawId,ids.detailId];
  const candidates=await db.prepare(live).bind(...args).all<{isolation_sha256:string;expires_at:string}>();
  const grant=candidates.success&&candidates.results?.length===1?candidates.results[0]:null;
  if(!grant||!valid())return unavailable();
  const transactionGuard=()=>db.prepare(`WITH grants AS (${live}) SELECT CASE WHEN (SELECT count(*) FROM grants)=1
    AND EXISTS(SELECT 1 FROM grants WHERE isolation_sha256=? AND expires_at=?)
    THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...args,grant.isolation_sha256,grant.expires_at);
  const sheets=Object.assign(uatWorkbookCutoverEnv(db,book,writer,'',ids),{
    CONTINUOUS_CANARY_OPERATOR_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',
    SHEETS_SYNC_ENABLED:'true',SERIAL_JOB_PROVENANCE_ENABLED:'true',
  });
  await operateContinuousCanary(sheets,phase,{valid,transactionGuard});
  const result=await observe();
  return valid()&&result&&complete[phase].includes(result.state)&&
    (phase!=='RECONCILE_CONFIRM'||result.state!=='DRAFT'||result.recovered===1)?observed(result):unknown();
}
