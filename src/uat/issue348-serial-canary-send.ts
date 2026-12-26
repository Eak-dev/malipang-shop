import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {pilotUuid} from '../admin/serial-pilot-identity';
import {insertDailyExpenseUnderClaim} from '../sheets/insert-daily-writer';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {readStableExpenseSource} from '../sheets/stable-expense-source';
import {holdStableSyncJob} from '../sheets/stable-phase1-dispatch';
import {retainForReview} from '../sheets/stable-workbook-claim';
import type {SheetsSyncJob} from '../types';
import {parseUatCutoverTabs,uatReadAuthorization,uatWorkbookCutoverEnv} from './issue348-serial-cutover-config';
import {canaryDailyPauseIntegrity,type UatCanaryCutoverContext,type UatCanaryDailyEnv} from './issue348-serial-canary-daily';

export interface UatCanaryDailySendEnv extends UatCanaryDailyEnv {
  ISSUE348_UAT_CANARY_DAILY_SEND_ENABLED?:string;
}
const unavailable={status:409,body:{error:'CANARY_DAILY_SEND_NOT_READY'}};
const unknown={status:503,body:{error:'CANARY_DAILY_SEND_UNVERIFIED'}};
const integrity=`(SELECT count(*) FROM sqlite_master WHERE type='trigger' AND tbl_name='issue348_uat_canary_daily_sends'
  AND name IN ('issue348_uat_canary_daily_send_insert','issue348_uat_canary_daily_send_accept','issue348_uat_canary_daily_send_no_delete'))=3
  AND ${canaryDailyPauseIntegrity}`;
const requireChange="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END AS ok";

export async function controlUatCanaryDailySend(readOnly:boolean,env:UatCanaryDailySendEnv,context:UatCanaryCutoverContext){
  const {db,book,binding,claim,proof,version,stable,readySql,readyArgs}=context;
  const observed=(state:'ACCEPTED'|'IN_FLIGHT')=>({status:200,body:{state,proofSha256:proof,workerVersion:version}});
  const cutover=()=>db.prepare(readySql).bind(...readyArgs);
  const cutoverGuard=()=>db.prepare(`SELECT CASE WHEN EXISTS(${readySql}) THEN 1 ELSE json_extract('invalid','$') END AS ok`)
    .bind(...readyArgs);
  const bound=`FROM issue348_uat_canary_daily_pauses p JOIN issue348_uat_canary_daily_grants g
      ON g.claim_token=p.claim_token AND g.job_id=p.job_id AND g.worker_version=p.worker_version AND g.isolation_sha256=p.isolation_sha256
    JOIN stable_recovery_epochs e ON e.epoch_id=p.epoch_id AND e.spreadsheet_id=?
    JOIN sync_jobs j ON j.job_id=p.job_id AND j.entity_type=e.target_type AND j.entity_key=e.target_key
      AND j.entity_version=e.target_version AND j.entity_type='EXPENSE' AND j.entity_version=1`;
  const pause=`p.claim_token=? AND g.binding_sha256=? AND g.proof_sha256=? AND p.prepared_at IS NOT NULL AND ${integrity}`;
  const pauseArgs=[book,claim,binding,proof];
  const sendReceipt=()=>db.prepare(`SELECT CASE WHEN s.accepted_at IS NULL THEN 'IN_FLIGHT'
    WHEN EXISTS(SELECT 1 FROM continuous_daily_write_evidence y JOIN stable_projection_writes x
      ON x.spreadsheet_id=y.spreadsheet_id AND x.entity_id=y.entity_id AND x.source_version=y.source_version
        AND x.source_digest=y.source_digest AND x.operation_token=y.operation_token AND x.sheet_id=y.sheet_id
        AND x.sheet_name=y.sheet_name AND x.entity_type='EXPENSE' AND x.projection='DAILY'
        AND x.state IN ('IN_FLIGHT','REVIEW','VERIFIED')
      WHERE y.spreadsheet_id=e.spreadsheet_id AND y.entity_id=j.entity_key AND y.source_version=1 AND y.operation_token=p.operation_token)
    THEN 'ACCEPTED' END AS state ${bound}
    JOIN issue348_uat_canary_daily_sends s ON s.operation_token=p.operation_token
    WHERE ${pause}`).bind(...pauseArgs);
  const read=async()=>{
    if(!stable())return null;
    const [released,saved]=await db.batch<{state:'ACCEPTED'|'IN_FLIGHT'|null}>([cutover(),sendReceipt()]);
    return released?.success===true&&released.results?.length===1&&saved?.success===true&&saved.results?.length===1&&stable()
      ?saved.results[0]?.state??null:null;
  };
  if(readOnly){const status=await read();return status?observed(status):unknown;}

  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64,tabs=env.ISSUE348_UAT_CUTOVER_TABS;
  const ids=parseUatCutoverTabs(tabs);
  const valid=()=>stable()&&env.ISSUE348_UAT_CANARY_DAILY_SEND_ENABLED==='true'&&env.ISSUE348_UAT_CUTOVER_TABS===tabs&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  if(!ids||!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!valid())return unavailable;
  const writerHash=await serialUatDigest([serialUatNamespace,'canary-daily-writer',writer]);
  const live=`SELECT p.operation_token,p.lease_token,j.entity_key,j.trace_id,g.expires_at,g.isolation_sha256 ${bound}
    JOIN continuous_daily_cutovers d ON d.spreadsheet_id=e.spreadsheet_id AND d.state='ACTIVE' AND d.claim_token=p.claim_token
      AND d.legacy_sheet_id=? AND d.continuous_sheet_id=? AND d.raw_sheet_id=? AND d.detail_sheet_id=?
    JOIN stable_workbook_claims w ON w.spreadsheet_id=d.spreadsheet_id AND w.operation_token=p.operation_token AND w.state='HELD'
      AND w.notice_stamp=p.notice_stamp AND w.notice_identity=p.notice_identity
    JOIN stable_recovery_operations o ON o.epoch_id=e.epoch_id AND o.operation_token=p.operation_token AND o.state='ADMITTED'
    JOIN continuous_canary_operator c ON c.spreadsheet_id=d.spreadsheet_id AND c.state='ARMED_CONFIRM'
      AND c.expense_id=j.entity_key AND c.trace_id=j.trace_id
    JOIN expense_events src ON src.expense_id=j.entity_key AND src.status='CONFIRMED' AND src.version=1
      AND src.trace_id=j.trace_id AND src.transaction_date=c.transaction_date
      AND substr(src.transaction_date,1,7)=strftime('%Y-%m','now','+7 hours')
      AND src.serial_source_namespace IS NULL
      AND src.description='[SYSTEM TEST] Synthetic expense - cancel after verification' AND src.amount_satang=100
    WHERE ${pause} AND p.worker_version=? AND g.writer_sha256=? AND g.revoked_at IS NULL
      AND strftime('%Y-%m-%dT%H:%M:%fZ','now')<g.expires_at
      AND e.state='ARMED' AND j.status='PROCESSING' AND j.attempt_count=1 AND j.serial_provenance_version=0
      AND j.serial_lease_generation=0 AND j.lease_token=p.lease_token AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')`;
  const args=[book,ids.legacyDailyId,ids.dailyId,ids.rawId,ids.detailId,claim,binding,proof,version,writerHash];
  const [released,liveGrants]=await db.batch<{
    operation_token:string;lease_token:string;entity_key:string;trace_id:string;expires_at:string;isolation_sha256:string;
  }>([cutover(),db.prepare(live).bind(...args)]);
  const grant=released?.success&&released.results?.length===1&&liveGrants?.success&&liveGrants.results?.length===1?liveGrants.results[0]:null;
  if(!grant||!pilotUuid.test(grant.operation_token)||!pilotUuid.test(grant.lease_token)||!valid())return unavailable;
  const already=await read();
  if(already)return valid()?observed(already):unknown;
  const operation=grant.operation_token,lease=grant.lease_token;
  const selected=`EXISTS(SELECT 1 FROM (${live}) WHERE operation_token=? AND lease_token=? AND isolation_sha256=? AND expires_at=?)`;
  const pinned=[...args,operation,lease,grant.isolation_sha256,grant.expires_at];
  const intent=db.prepare(`INSERT INTO issue348_uat_canary_daily_sends(operation_token,started_at)
     SELECT ?,strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE ${selected}
      AND NOT EXISTS(SELECT 1 FROM issue348_uat_canary_daily_sends WHERE operation_token=?)`).bind(operation,...pinned,operation);
  const [exact,stored]=await db.batch([cutoverGuard(),intent]);
  if(exact?.success!==true||stored?.success!==true||!valid())return unknown;
  if(stored.meta?.changes!==1){const state=await read();return state?observed(state):unknown;}
  const owns=`SELECT 1 AS ok WHERE ${selected} AND EXISTS(SELECT 1 FROM issue348_uat_canary_daily_sends
    WHERE operation_token=? AND accepted_at IS NULL)`;
  const liveArgs=[...pinned,operation];
  const authorize=async()=>{
    if(!valid())return false;
    const [ready,owned]=await db.batch<{ok:number}>([cutover(),db.prepare(owns).bind(...liveArgs)]);
    return ready?.success===true&&ready.results?.length===1&&owned?.success===true&&owned.results?.[0]?.ok===1&&valid();
  };
  const guard=()=>db.prepare(`SELECT CASE WHEN EXISTS(${owns}) THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...liveArgs);
  const sheets=Object.assign(uatWorkbookCutoverEnv(db,book,writer,key,ids),{
    SHEETS_SYNC_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',
    SERIAL_JOB_PROVENANCE_ENABLED:'true',EXPENSE_OUTBOX_SOURCE_GUARD_ENABLED:'true',STABLE_REDRIVE_HOLD_ENABLED:'true',
  });
  const job:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:grant.entity_key,entityVersion:1,traceId:grant.trace_id};
  const budget=new ReviewRequestBudget(48,'invocation');
  let accepted=false;
  try{
    const source=await readStableExpenseSource(sheets,job,lease,operation);
    if(!source||!valid())throw Error('CANARY_DAILY_SOURCE_UNVERIFIED');
    await insertDailyExpenseUnderClaim(sheets,job,lease,operation,source,sheets.CONTINUOUS_DAILY_SHEET!,ids.dailyId,undefined,budget,{
      authorize, authorizeRead:uatReadAuthorization(authorize,valid,Date.parse(grant.expires_at)), intentGuard:guard(),
      accepted:async()=>{
        const done=db.prepare(`UPDATE issue348_uat_canary_daily_sends SET accepted_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE operation_token=? AND accepted_at IS NULL`).bind(operation);
        const result=await db.batch([cutoverGuard(),guard(),done,db.prepare(requireChange)]);
        if(result.length!==4||result.some(row=>!row.success))throw Error('CANARY_DAILY_SEND_ACK_UNVERIFIED');
        accepted=true;
      },
    });
  }catch(error){
    if(!accepted||!(error instanceof Error)||error.message!=='INSERT_DAILY_SNAPSHOT_UNVERIFIED'){
      const saved=await read().catch(()=>null);
      if(saved==='ACCEPTED')return observed(saved);
      await retainForReview(db,book,operation,'OPERATION',error);
      await holdStableSyncJob(sheets,job,lease,'STABLE_SYNC_REVIEW');
      return observed('IN_FLIGHT');
    }
  }
  return valid()&&await read()==='ACCEPTED'?observed('ACCEPTED'):unknown;
}
