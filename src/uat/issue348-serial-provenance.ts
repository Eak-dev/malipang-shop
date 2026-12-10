import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {pilotUuid} from '../admin/serial-pilot-identity';
import {stableCutoverStatements,stableSourceIntegrity} from '../sheets/stable-source-cutover';
import {uatCutoverFinalReceiptSql} from './issue348-serial-cutover-finalize';
import type {UatCutoverEnv} from './issue348-serial-cutover-config';

export interface UatProvenanceEnv extends UatCutoverEnv {
  ISSUE348_UAT_PROVENANCE_ENABLED?:string;
}

export const uatProvenancePath='/workbook-cutover/provenance';
const sha=/^[a-f0-9]{64}$/;
const sourceBarrier='serial_source_provenance_not_ready';
const jobBarrier='serial_job_provenance_not_ready';
const barrierNames=`type='trigger' AND name IN ('${sourceBarrier}','${jobBarrier}')`;
const approvalIntegrity=`(SELECT count(*) FROM sqlite_master WHERE type='trigger' AND
  ((tbl_name='issue348_uat_provenance_approvals' AND name IN ('issue348_uat_provenance_grant_insert',
    'issue348_uat_provenance_grant_revoke','issue348_uat_provenance_grant_no_delete')) OR
   (tbl_name='issue348_uat_provenance_receipt' AND name IN ('issue348_uat_provenance_receipt_insert',
    'issue348_uat_provenance_receipt_no_update','issue348_uat_provenance_receipt_no_delete'))))=6`;
const writerIntegrity=`(SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN (
  'serial_source_provenance_no_update','serial_source_provenance_no_delete','serial_source_provenance_no_replace',
  'serial_source_provenance_namespace_guard','serial_source_provenance_insert_guard','serial_source_provenance_update_guard',
  'serial_source_provenance_delete_guard','serial_source_job_birth_guard','serial_job_provenance_source_gate',
  'serial_job_provenance_insert_guard','serial_job_provenance_update_guard','serial_job_provenance_delete_guard',
  'serial_job_provenance_activation_no_update','serial_job_provenance_activation_no_delete','serial_job_provenance_activation_no_replace',
  'continuous_daily_post_no_delete','continuous_daily_post_no_update','continuous_daily_post_no_replace',
  'continuous_daily_record_post_cutover'))=19`;

export const uatProvenanceIntegrity=`${approvalIntegrity} AND ${writerIntegrity} AND ${stableSourceIntegrity}`;

export async function controlUatProvenance(readOnly:boolean,env:UatProvenanceEnv,request:Request,binding:string){
  const db=env.UAT_DB,book=env.ISSUE348_UAT_SPREADSHEET_ID,database=env.ISSUE348_UAT_D1_ID,version=env.CF_VERSION_METADATA?.id;
  const claim=request.headers.get('x-uat-cutover-operation')??'',proof=request.headers.get('x-uat-cutover-proof-sha256')??'';
  const reject=(error:string)=>({status:409,body:{error}});
  const notReady=()=>reject('PROVENANCE_NOT_READY');
  const unverified=()=>({status:503,body:{error:'PROVENANCE_UNVERIFIED'}});
  if(!pilotUuid.test(claim)||!sha.test(proof))return {status:400,body:{error:'PROVENANCE_INPUT_INVALID'}};
  if(!version||!pilotUuid.test(version)||request.headers.get('x-uat-worker-version')!==version)return reject('WORKER_VERSION_MISMATCH');
  if(!book||!/^[A-Za-z0-9_-]{20,128}$/.test(book)||!database||!pilotUuid.test(database)||
    await serialUatDigest([serialUatNamespace,database,book])!==binding)return reject('BINDING_CONFLICT');
  const stable=()=>env.UAT_DB===db&&env.ISSUE348_UAT_SPREADSHEET_ID===book&&env.ISSUE348_UAT_D1_ID===database&&
    env.CF_VERSION_METADATA?.id===version;
  const eligible=()=>stable()&&env.ISSUE348_UAT_PROVENANCE_ENABLED==='true';
  const sourceNamespace=(await serialUatDigest([serialUatNamespace,'source-provenance',binding,claim])).slice(0,32);
  const activated=()=>({status:200,body:{stage:'PROVENANCE',state:'ACTIVE',proofSha256:proof,sourceNamespace,workerVersion:version}});
  const released=`(${uatCutoverFinalReceiptSql})='RELEASED'`;
  const releasedArgs=[binding,book,claim,'RELEASE',proof];
  const observe=async()=>stable()&&(await db.prepare(`SELECT 1 AS ok FROM issue348_uat_provenance_receipt r
    JOIN issue348_uat_provenance_approvals a ON a.worker_version=r.worker_version AND a.claim_token=r.claim_token
      AND a.isolation_evidence_sha256=r.isolation_evidence_sha256
    JOIN serial_source_provenance_activation s ON s.singleton=1 AND s.namespace=r.namespace AND s.activated_at=r.activated_at
    JOIN serial_job_provenance_activation j ON j.singleton=1 AND j.spreadsheet_id=s.spreadsheet_id AND j.activated_at=r.activated_at
    WHERE r.singleton=1 AND s.spreadsheet_id=? AND r.claim_token=? AND r.namespace=? AND a.binding_sha256=? AND a.report_proof_sha256=?
      AND ${uatProvenanceIntegrity}
      AND EXISTS(SELECT 1 FROM stable_sync_cutover WHERE singleton=1 AND state='ACTIVE')
      AND NOT EXISTS(SELECT 1 FROM sqlite_master WHERE ${barrierNames}) AND ${released}`)
    .bind(book,claim,sourceNamespace,binding,proof,...releasedArgs).first<{ok:number}>())?.ok===1&&stable();
  if(readOnly)return await observe()?activated():reject('PROVENANCE_UNVERIFIED');
  if(!eligible())return notReady();

  const guard=`SELECT a.isolation_evidence_sha256 AS evidence,a.expires_at AS expiry FROM issue348_uat_provenance_approvals a
    WHERE a.worker_version=? AND a.claim_token=? AND a.binding_sha256=? AND a.report_proof_sha256=?
      AND a.revoked_at IS NULL AND strftime('%Y-%m-%dT%H:%M:%fZ','now')<a.expires_at
      AND ${uatProvenanceIntegrity}
      AND (SELECT count(*) FROM sqlite_master WHERE ${barrierNames})=2
      AND (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name GLOB 'serial_*_not_ready')=17
      AND NOT EXISTS(SELECT 1 FROM issue348_uat_provenance_receipt)
      AND NOT EXISTS(SELECT 1 FROM serial_source_provenance_activation)
      AND NOT EXISTS(SELECT 1 FROM serial_job_provenance_activation)
      AND EXISTS(SELECT 1 FROM stable_sync_cutover WHERE singleton=1 AND state='PREPARED')
      AND NOT EXISTS(SELECT 1 FROM stable_pre_cutover_sources)
      AND NOT EXISTS(SELECT 1 FROM expense_events)
      AND NOT EXISTS(SELECT 1 FROM owner_personal_transactions)
      AND NOT EXISTS(SELECT 1 FROM sync_jobs)
      AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims)
      AND NOT EXISTS(SELECT 1 FROM serial_pilot_rounds)
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs WHERE state IN ('ARMED','REVIEW'))
      AND ${released}`;
  const args=[version,claim,binding,proof,...releasedArgs];
  const available=await db.prepare(guard).bind(...args).all<{evidence:string;expiry:string}>();
  const approval=available.success&&available.results?.length===1?available.results[0]:null;
  if(!approval||!eligible())return notReady();

  // DDL and both immutable canonical markers share the guarded transaction.
  const confirm=db.prepare(`WITH pending AS (${guard})
    SELECT CASE WHEN (SELECT count(*) FROM pending)=1 AND EXISTS(SELECT 1 FROM pending WHERE evidence=? AND expiry=?)
    THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...args,approval.evidence,approval.expiry);
  const batch=[
    confirm,db.prepare(`DROP TRIGGER ${sourceBarrier}`),db.prepare(`DROP TRIGGER ${jobBarrier}`),
    db.prepare(`INSERT INTO serial_source_provenance_activation(singleton,spreadsheet_id,namespace,activated_at)
      VALUES(1,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`).bind(book,sourceNamespace),
    db.prepare(`INSERT INTO serial_job_provenance_activation(singleton,spreadsheet_id,activated_at)
      SELECT 1,spreadsheet_id,activated_at FROM serial_source_provenance_activation WHERE singleton=1 AND namespace=?`).bind(sourceNamespace),
    ...stableCutoverStatements({DB:db}),
    db.prepare(`INSERT INTO issue348_uat_provenance_receipt(singleton,worker_version,claim_token,isolation_evidence_sha256,namespace,activated_at)
      SELECT 1,?,?,?,?,activated_at FROM serial_source_provenance_activation WHERE singleton=1 AND namespace=?`)
      .bind(version,claim,approval.evidence,sourceNamespace,sourceNamespace),
    db.prepare("SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END AS ok"),
  ];
  const result=await db.batch(batch);
  if(result.length!==batch.length||result.some(row=>row.success!==true))return unverified();
  return await observe()?activated():unverified();
}
