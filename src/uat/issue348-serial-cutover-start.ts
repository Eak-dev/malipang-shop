import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {operateContinuousCutover} from '../admin/continuous-cutover-operator';
import {pilotUuid} from '../admin/serial-pilot-identity';
import type {VerifiedPause} from '../sheets/stable-edit-notice';
import {cutoverStartIntegrity,parseUatCutoverTabs,type UatCutoverEnv} from './issue348-serial-cutover-config';

export interface UatCutoverStartEnv extends UatCutoverEnv {
  ISSUE348_UAT_CUTOVER_START_ENABLED?:string;
}

export const cutoverStartPath='/workbook-cutover/start';
type StartState='STARTING'|'REVIEW'|'HELD';
type StartApproval={expires_at:string;isolation_evidence_sha256:string};
const approvalJoin=`JOIN issue348_uat_cutover_start_approvals p ON p.operation_token=s.operation_token
  AND p.worker_version=s.worker_version AND p.isolation_evidence_sha256=s.isolation_evidence_sha256
 JOIN issue348_uat_binding_guard b ON b.singleton=1 AND b.binding_sha256=p.binding_sha256`;

async function observeStart(db:D1Database,book:string,binding:string,token:string):Promise<StartState|null>{
  const found=await db.prepare(`SELECT o.state AS operatorState,c.state AS claimState,
    (s.held_at IS NOT NULL AND s.notice_stamp=c.notice_stamp AND s.notice_identity=c.notice_identity) AS verifiedPause
   FROM issue348_uat_cutover_starts s ${approvalJoin}
   JOIN continuous_cutover_operator o ON o.operation_token=s.operation_token AND o.origin='NEW'
   JOIN stable_workbook_claims c ON c.operation_token=s.operation_token AND c.spreadsheet_id=o.spreadsheet_id
   WHERE o.spreadsheet_id=? AND b.binding_sha256=? AND s.operation_token=? AND ${cutoverStartIntegrity}`)
    .bind(book,binding,token).first<{operatorState:string;claimState:string;verifiedPause:number|null}>();
  if(!found)return null;
  if(found.operatorState==='REVIEW'||found.claimState==='REVIEW')return 'REVIEW';
  if(found.claimState!=='HELD')return null;
  if(found.operatorState==='STARTING')return 'STARTING';
  return found.operatorState==='HELD'&&found.verifiedPause===1?'HELD':null;
}

export async function controlUatCutoverStart(readOnly:boolean,env:UatCutoverStartEnv,request:Request,binding:string){
  const db=env.UAT_DB,book=env.ISSUE348_UAT_SPREADSHEET_ID,database=env.ISSUE348_UAT_D1_ID;
  const token=request.headers.get('x-uat-cutover-operation')??'',version=env.CF_VERSION_METADATA?.id;
  const conflict=(error:string)=>({status:409,body:{error}});
  const reply=(state:StartState)=>({status:200,body:{state,workerVersion:version}});
  if(!pilotUuid.test(token))return {status:400,body:{error:'CUTOVER_START_INPUT_INVALID'}};
  if(!version||!pilotUuid.test(version)||request.headers.get('x-uat-worker-version')!==version)return conflict('WORKER_VERSION_MISMATCH');
  if(!book||!/^[A-Za-z0-9_-]{20,128}$/.test(book)||!database||!pilotUuid.test(database)||
    await serialUatDigest([serialUatNamespace,database,book])!==binding)return conflict('BINDING_CONFLICT');
  const stable=()=>env.UAT_DB===db&&env.ISSUE348_UAT_SPREADSHEET_ID===book&&env.ISSUE348_UAT_D1_ID===database&&
    env.CF_VERSION_METADATA?.id===version;
  if(readOnly){
    const state=await observeStart(db,book,binding,token);
    return state&&stable()?reply(state):conflict('CUTOVER_START_UNVERIFIED');
  }

  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64;
  const tabs=env.ISSUE348_UAT_CUTOVER_TABS,ids=parseUatCutoverTabs(tabs);
  const scope=()=>stable()&&env.ISSUE348_UAT_CUTOVER_START_ENABLED==='true'&&env.ISSUE348_UAT_CUTOVER_TABS===tabs&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  if(!ids||!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!scope())return conflict('CUTOVER_START_NOT_READY');
  const writerDigest=await serialUatDigest([serialUatNamespace,'cutover-start-writer',writer]);
  const active=`SELECT p.expires_at,p.isolation_evidence_sha256 FROM issue348_uat_cutover_start_approvals p
   JOIN issue348_uat_binding_guard b ON b.singleton=1 AND b.binding_sha256=p.binding_sha256
   WHERE p.worker_version=? AND p.operation_token=? AND p.binding_sha256=? AND p.writer_sha256=? AND p.notice_sheet_id=?
   AND p.revoked_at IS NULL AND strftime('%Y-%m-%dT%H:%M:%fZ','now')<p.expires_at AND ${cutoverStartIntegrity}`;
  const keyArgs=[version,token,binding,writerDigest,ids.legacyDailyId];
  const matches=await db.prepare(active).bind(...keyArgs).all<StartApproval>();
  const approval=matches.success&&matches.results?.length===1?matches.results[0]:null;
  if(!approval||!scope())return conflict('CUTOVER_START_NOT_READY');
  const soleApproved=`WITH active AS (${active}) SELECT 1 FROM active WHERE (SELECT count(*) FROM active)=1
    AND isolation_evidence_sha256=? AND expires_at=?`;
  const approvedArgs=[...keyArgs,approval.isolation_evidence_sha256,approval.expires_at];
  const checks=`EXISTS(${soleApproved})`;
  const pending=`EXISTS(SELECT 1 FROM issue348_uat_cutover_starts s
   JOIN continuous_cutover_operator o ON o.operation_token=s.operation_token AND o.state='STARTING' AND o.origin='NEW'
   JOIN stable_workbook_claims c ON c.operation_token=s.operation_token AND c.spreadsheet_id=o.spreadsheet_id AND c.state='HELD'
   WHERE o.spreadsheet_id=? AND s.operation_token=? AND s.worker_version=? AND s.isolation_evidence_sha256=?`;
  const pendingArgs=[book,token,version,approval.isolation_evidence_sha256];
  const assert=(condition:string,args:(string|number)[])=>db.prepare(`SELECT CASE WHEN ${condition} THEN 1
   ELSE json_extract('invalid','$') END AS ok`).bind(...args);
  const authorize=async()=>scope()&&(await db.prepare(`SELECT 1 AS ok WHERE ${checks} AND ${pending})`)
    .bind(...approvedArgs,...pendingArgs).first<{ok:number}>())?.ok===1&&scope();
  const admit=assert(`${checks} AND NOT EXISTS(SELECT 1 FROM issue348_uat_cutover_starts s WHERE s.operation_token=?)`,[...approvedArgs,token]);
  const record=db.prepare(`INSERT INTO issue348_uat_cutover_starts(operation_token,worker_version,isolation_evidence_sha256,created_at)
    VALUES(?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`).bind(token,version,approval.isolation_evidence_sha256);
  const hold=({stamp,identity}:VerifiedPause)=>[
    assert(`${checks} AND ${pending} AND c.notice_stamp=? AND c.notice_identity=?)`,[...approvedArgs,...pendingArgs,stamp,identity]),
    db.prepare(`UPDATE issue348_uat_cutover_starts SET notice_stamp=?,notice_identity=?,held_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE operation_token=? AND worker_version=? AND isolation_evidence_sha256=? AND held_at IS NULL`)
      .bind(stamp,identity,token,version,approval.isolation_evidence_sha256),
    assert('changes()=1',[]),
  ];
  const sheets={DB:db,GOOGLE_SPREADSHEET_ID:book,GOOGLE_SERVICE_ACCOUNT_EMAIL:writer,GOOGLE_PRIVATE_KEY_BASE64:key,
    APP_ENV:'uat',RUNTIME_MODE:'shadow',SHEET_EXPENSE_DAILY:'รายวัน',STABLE_PHASE1_ENABLED:'true',STABLE_RECOVERY_GATE_ENABLED:'true',
    STABLE_SHEETS_PACING_ENABLED:'true',CONTINUOUS_REPORT_CUTOVER_ENABLED:'true',CONTINUOUS_CUTOVER_OPERATOR_ENABLED:'true',
    CONTINUOUS_DAILY_ENABLED:'false'} as Parameters<typeof operateContinuousCutover>[0];
  await operateContinuousCutover(sheets,'START',undefined,{operationToken:token,admit,record,hold,
    notice:{sheetId:ids.legacyDailyId,authorize}});
  return stable()&&await observeStart(db,book,binding,token)==='HELD'&&stable()?reply('HELD'):
    {status:503,body:{error:'CUTOVER_START_UNVERIFIED'}};
}
