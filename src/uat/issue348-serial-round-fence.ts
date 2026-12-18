import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {pilotUuid} from '../admin/serial-pilot-identity';
import {uatCutoverFinalReceiptSql} from './issue348-serial-cutover-finalize';
import type {UatCutoverEnv} from './issue348-serial-cutover-config';
import {uatProvenanceIntegrity} from './issue348-serial-provenance';

export interface UatRoundFenceEnv extends UatCutoverEnv {
  ISSUE348_UAT_ROUND_FENCE_ENABLED?:string;
}

export const uatRoundFencePath='/workbook-cutover/round-fence';
const barrier='serial_pilot_fence_not_ready';
const barrierPresent=`EXISTS(SELECT 1 FROM sqlite_master WHERE type='trigger'
  AND tbl_name='serial_pilot_round_fence_activation' AND name='${barrier}')`;
const integrity=`(SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN (
  'issue348_uat_round_fence_grant_insert','issue348_uat_round_fence_grant_revoke','issue348_uat_round_fence_grant_no_delete',
  'issue348_uat_round_fence_receipt_insert','issue348_uat_round_fence_receipt_no_update','issue348_uat_round_fence_receipt_no_delete',
  'issue348_uat_round_fence_receipt_activate','issue348_uat_round_fence_marker_guard','issue348_uat_round_fence_workbook_guard',
  'serial_pilot_fence_activation_no_update','serial_pilot_fence_activation_no_delete','serial_pilot_fence_activation_no_replace',
  'serial_pilot_fence_activation_no_open','serial_pilot_fence_open','serial_pilot_fence_reservation','serial_pilot_fence_result',
  'serial_pilot_fence_audit_no_replace','serial_pilot_fence_audit_no_update','serial_pilot_fence_audit_no_delete',
  'serial_pilot_round_insert','serial_pilot_round_transition','serial_pilot_round_no_delete',
  'serial_pilot_items_insert','serial_pilot_items_no_update','serial_pilot_items_no_delete',
  'serial_pilot_bindings_insert','serial_pilot_bindings_no_update','serial_pilot_bindings_no_delete',
  'continuous_canary_no_delete','continuous_canary_no_replace','continuous_canary_transition',
  'stable_expense_cancel_preimage_required','stable_expense_cancel_no_delete','stable_expense_cancel_no_replace',
  'stable_expense_cancel_transition','stable_recovery_epoch_transition','stable_recovery_epoch_no_delete',
  'stable_recovery_operation_transition','stable_recovery_operation_no_delete',
  'issue348_uat_canary_daily_grant_insert','issue348_uat_canary_daily_grant_revoke','issue348_uat_canary_daily_grant_no_delete',
  'issue348_uat_canary_daily_pause_insert','issue348_uat_canary_daily_pause_confirm','issue348_uat_canary_daily_pause_no_delete',
  'issue348_uat_canary_undo_final_proof_insert','issue348_uat_canary_undo_final_proof_no_update',
  'issue348_uat_canary_undo_final_proof_no_delete','issue348_uat_canary_undo_final_close_insert',
  'issue348_uat_canary_undo_final_close_verify','issue348_uat_canary_undo_final_close_no_delete'))=51
  AND ${uatProvenanceIntegrity}`;

export async function controlUatRoundFence(readOnly:boolean,env:UatRoundFenceEnv,request:Request,binding:string){
  const db=env.UAT_DB,book=env.ISSUE348_UAT_SPREADSHEET_ID,database=env.ISSUE348_UAT_D1_ID,version=env.CF_VERSION_METADATA?.id;
  const claim=request.headers.get('x-uat-cutover-operation')??'',proof=request.headers.get('x-uat-cutover-proof-sha256')??'';
  const reject=(error:string)=>({status:409,body:{error}});
  const notReady=()=>reject('ROUND_FENCE_NOT_READY');
  const unverified=()=>({status:503,body:{error:'ROUND_FENCE_UNVERIFIED'}});
  if(!pilotUuid.test(claim)||!/^[a-f0-9]{64}$/.test(proof))return {status:400,body:{error:'ROUND_FENCE_INPUT_INVALID'}};
  if(!version||!pilotUuid.test(version)||request.headers.get('x-uat-worker-version')!==version)return reject('WORKER_VERSION_MISMATCH');
  if(!book||!/^[A-Za-z0-9_-]{20,128}$/.test(book)||!database||!pilotUuid.test(database)||
    await serialUatDigest([serialUatNamespace,database,book])!==binding)return reject('BINDING_CONFLICT');
  const stable=()=>env.UAT_DB===db&&env.ISSUE348_UAT_SPREADSHEET_ID===book&&env.ISSUE348_UAT_D1_ID===database&&
    env.CF_VERSION_METADATA?.id===version;
  const eligible=()=>stable()&&env.ISSUE348_UAT_ROUND_FENCE_ENABLED==='true';
  const sourceNamespace=(await serialUatDigest([serialUatNamespace,'source-provenance',binding,claim])).slice(0,32);
  const released=`(${uatCutoverFinalReceiptSql})='RELEASED'`;
  const scopeArgs=[book,claim,binding,proof,sourceNamespace,binding,book,claim,'RELEASE',proof];
  const exactScope=`l.spreadsheet_id=? AND l.claim_token=? AND l.binding_sha256=? AND l.proof_sha256=? AND l.namespace=?
    AND ${released} AND ${integrity}`;
  const observe=async()=>{
    if(!stable())return null;
    const receipt=await db.prepare(`SELECT r.worker_version AS activationWorkerVersion,r.activated_at AS activatedAt
      FROM issue348_uat_round_fence_receipt r
      JOIN serial_pilot_round_fence_activation f ON f.singleton=r.singleton AND f.activated_at=r.activated_at
      JOIN issue348_uat_round_fence_grants g ON g.worker_version=r.worker_version AND g.claim_token=r.claim_token
        AND g.isolation_sha256=r.isolation_sha256
      JOIN issue348_uat_round_fence_lineage l ON l.spreadsheet_id=r.spreadsheet_id AND l.claim_token=g.claim_token
        AND l.binding_sha256=g.binding_sha256 AND l.proof_sha256=g.proof_sha256
        AND l.canary_job_id=g.canary_job_id AND l.undo_epoch_id=g.undo_epoch_id
      WHERE r.singleton=1 AND NOT ${barrierPresent} AND ${exactScope}`)
      .bind(...scopeArgs).first<{activationWorkerVersion:string;activatedAt:string}>();
    return receipt&&stable()?{status:200,body:{stage:'ROUND_FENCE',state:'ACTIVE',proofSha256:proof,workerVersion:version,...receipt}}:null;
  };
  if(readOnly)return await observe()??reject('ROUND_FENCE_UNVERIFIED');
  if(!eligible())return notReady();

  const grantSql=`SELECT l.isolation_sha256,l.expires_at,l.canary_job_id,l.undo_epoch_id
    FROM issue348_uat_round_fence_available l WHERE l.worker_version=? AND ${exactScope} AND ${barrierPresent}`;
  const args=[version,...scopeArgs];
  const available=await db.prepare(grantSql).bind(...args).all<{
    isolation_sha256:string;expires_at:string;canary_job_id:string;undo_epoch_id:string;
  }>();
  const grant=available.success&&available.results?.length===1?available.results[0]:null;
  if(!grant||!eligible())return notReady();

  const confirm=db.prepare(`WITH pending AS (${grantSql}) SELECT CASE WHEN
    (SELECT count(*) FROM pending)=1 AND EXISTS(SELECT 1 FROM pending WHERE isolation_sha256=? AND expires_at=?
      AND canary_job_id=? AND undo_epoch_id=?) THEN 1 ELSE json_extract('invalid','$') END AS ok`)
    .bind(...args,grant.isolation_sha256,grant.expires_at,grant.canary_job_id,grant.undo_epoch_id);
  const batch=[
    confirm,
    db.prepare(`DROP TRIGGER ${barrier}`),
    db.prepare(`INSERT INTO issue348_uat_round_fence_receipt(singleton,worker_version,claim_token,isolation_sha256,spreadsheet_id,activated_at)
      VALUES(1,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`).bind(version,claim,grant.isolation_sha256,book),
  ];
  const result=await db.batch(batch);
  if(result.length!==batch.length||result.some(row=>row.success!==true))return unverified();
  return await observe()??unverified();
}
