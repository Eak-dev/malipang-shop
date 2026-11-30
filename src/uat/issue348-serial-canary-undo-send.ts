import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {cancelAtomicDailyCandidateUnderClaim} from '../sheets/atomic-daily-cancellation-candidate';
import {createGoogleOAuthLease} from '../sheets/google-auth';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {stableNoticeStyleFingerprint} from '../sheets/stable-edit-notice';
import type {SheetsSyncJob} from '../types';
import type {UatCanaryCutoverContext} from './issue348-serial-canary-daily';
import {armedUndo,type UatCanaryUndoPauseEnv} from './issue348-serial-canary-undo-pause';
import {parseUatCutoverTabs,uatWorkbookCutoverEnv} from './issue348-serial-cutover-config';

export interface UatCanaryUndoSendEnv extends UatCanaryUndoPauseEnv {
  ISSUE348_UAT_CANARY_UNDO_SEND_ENABLED?:string;
}
type State='IN_FLIGHT'|'ACCEPTED';
const sha=/^[a-f0-9]{64}$/;
const duplicatePattern=/^canary_duplicate_[a-f0-9]{32}$/;
const undoPattern=/^canary_epoch_[a-f0-9]{32}$/;
const requireChange="SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid','$') END AS ok";
const unavailable={status:409,body:{error:'CANARY_UNDO_SEND_NOT_READY'}};
const unknown={status:503,body:{error:'CANARY_UNDO_SEND_UNVERIFIED'}};
const integrity=`(SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND
  name IN ('issue348_uat_canary_undo_send_grant_insert','issue348_uat_canary_undo_send_grant_revoke','issue348_uat_canary_undo_send_grant_no_delete',
    'issue348_uat_canary_undo_daily_send_insert','issue348_uat_canary_undo_daily_send_accept','issue348_uat_canary_undo_daily_send_no_delete'))=6`;

export function undoDailyPauseScope(context:UatCanaryCutoverContext,
  identity:{preimage:string;finalProof:string;duplicateEpoch:string;undoEpoch:string},
  ids:NonNullable<ReturnType<typeof parseUatCutoverTabs>>,retained=false){
  const {version,binding}=context;
  const {preimage,finalProof,duplicateEpoch,undoEpoch}=identity;
  const stage=armedUndo(context,{preimage,finalProof,duplicateEpoch,undoEpoch},ids,retained?'retained-daily':'daily');
  const pause=`SELECT j.*,p.operation_token,p.lease_token AS pause_lease,p.notice_stamp,p.notice_identity,
    grant.expires_at AS pause_expiry,grant.revoked_at AS pause_revoked,grant.writer_sha256 AS pause_writer
    FROM (${stage.sql}) j JOIN issue348_uat_canary_undo_pauses p ON p.undo_epoch_id=j.undo_epoch_id
    JOIN issue348_uat_canary_undo_pause_grants grant ON grant.undo_epoch_id=p.undo_epoch_id AND grant.projection=p.projection
      AND grant.worker_version=p.worker_version AND grant.isolation_sha256=p.isolation_sha256
    WHERE p.worker_version=? AND p.projection='DAILY' AND p.prepared_at IS NOT NULL AND grant.binding_sha256=? AND ${integrity}`;
  return {pause,bound:[...stage.args,version,binding]};
}

export async function controlUatCanaryUndoSend(readOnly:boolean,env:UatCanaryUndoSendEnv,context:UatCanaryCutoverContext,
  projection:string|null,preimage:string|null,finalProof:string|null,duplicateEpoch:string|null,undoEpoch:string|null){
  if(projection!=='DAILY'||!preimage||!sha.test(preimage)||!finalProof||!sha.test(finalProof)||!duplicateEpoch||
    !duplicatePattern.test(duplicateEpoch)||!undoEpoch||!undoPattern.test(undoEpoch))return {status:400,body:{error:'CANARY_UNDO_SEND_INPUT_INVALID'}};
  const {db,book,binding,version,stable,readySql,readyArgs,proof}=context;
  const tabs=env.ISSUE348_UAT_CUTOVER_TABS,ids=parseUatCutoverTabs(tabs);
  if(!ids)return unavailable;
  const sameScope=()=>stable()&&env.ISSUE348_UAT_CUTOVER_TABS===tabs;
  const observed=(state:State)=>({status:200,body:{state,projection,duplicateEpoch,undoEpoch,
    finalProofDigest:finalProof,proofSha256:proof,workerVersion:version}});
  const cutover=()=>db.prepare(readySql).bind(...readyArgs);
  const guard=(sql:string,args:unknown[])=>db.prepare(`SELECT CASE WHEN EXISTS(${sql}) THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...args);
  const cutoverGuard=()=>guard(readySql,readyArgs);
  const {pause,bound}=undoDailyPauseScope(context,{preimage,finalProof,duplicateEpoch,undoEpoch},ids);
  const read=async()=>{
    if(!sameScope())return null;
    const stored=db.prepare(`WITH active AS (${pause})
      SELECT CASE WHEN s.accepted_at IS NOT NULL AND EXISTS(SELECT 1 FROM stable_expense_cancellation_writes w
        JOIN continuous_daily_cancel_evidence e ON e.spreadsheet_id=w.spreadsheet_id AND e.operation_token=w.operation_token
          AND e.entity_id=w.entity_id AND e.cancellation_version=w.cancellation_version AND e.original_digest=w.preimage_digest
        WHERE w.spreadsheet_id=? AND w.entity_type='EXPENSE' AND w.entity_id=p.expense_id AND w.projection='DAILY'
          AND w.operation_token=p.operation_token AND w.cancellation_version=2 AND w.previous_version=1
          AND w.state IN ('IN_FLIGHT','VERIFIED') AND e.source_revision=p.source_revision)
        THEN 'ACCEPTED' ELSE 'IN_FLIGHT' END AS state
      FROM active p JOIN issue348_uat_canary_undo_daily_sends s ON s.operation_token=p.operation_token AND s.worker_version=?
      JOIN issue348_uat_canary_undo_send_grants g ON g.operation_token=s.operation_token AND g.worker_version=s.worker_version
        AND g.isolation_sha256=s.isolation_sha256 AND g.binding_sha256=?`).bind(...bound,book,version,binding);
    const [released,saved]=await db.batch<{state:State}>([cutover(),stored]);
    return released?.success===true&&released.results?.length===1&&saved?.success===true&&saved.results?.length===1&&sameScope()
      ?saved.results[0]!.state:null;
  };
  const previous=await read();
  if(previous)return observed(previous);
  if(readOnly)return unknown;

  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64;
  const valid=()=>sameScope()&&env.ISSUE348_UAT_CANARY_UNDO_SEND_ENABLED==='true'&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  if(!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||!key||!valid())return unavailable;
  const [writerHash,pauseWriter]=await Promise.all([serialUatDigest([serialUatNamespace,'canary-undo-send-writer',writer]),
    serialUatDigest([serialUatNamespace,'canary-undo-pause-writer',writer])]);
  const live=`WITH active AS (${pause})
    SELECT p.*,g.isolation_sha256,g.expires_at FROM active p JOIN issue348_uat_canary_undo_send_grants g ON g.operation_token=p.operation_token
    JOIN stable_workbook_claims c ON c.spreadsheet_id=? AND c.operation_token=p.operation_token AND c.state='HELD'
      AND c.notice_stamp=p.notice_stamp AND c.notice_identity=p.notice_identity
    JOIN stable_recovery_operations o ON o.operation_token=c.operation_token AND o.epoch_id=p.undo_epoch_id AND o.state='ADMITTED'
    WHERE p.status='PROCESSING' AND p.attempt_count=1 AND p.lease_token=p.pause_lease
      AND p.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND p.pause_writer=? AND p.pause_revoked IS NULL
      AND p.pause_expiry>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND g.worker_version=? AND g.binding_sha256=? AND g.writer_sha256=? AND g.revoked_at IS NULL
      AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims w WHERE w.spreadsheet_id IS NOT c.spreadsheet_id
        OR w.operation_token IS NOT c.operation_token OR w.state IS NOT 'HELD')
      AND NOT EXISTS(SELECT 1 FROM stable_recovery_operations x WHERE (x.epoch_id=p.undo_epoch_id OR x.state='ADMITTED')
        AND (x.epoch_id IS NOT p.undo_epoch_id OR x.operation_token IS NOT p.operation_token OR x.state IS NOT 'ADMITTED'))`;
  const liveArgs=[...bound,book,pauseWriter,version,binding,writerHash];
  type Target={operation_token:string;pause_lease:string;notice_stamp:string;notice_identity:string;style_sha256:string;
    expense_id:string;trace_id:string;undo_job_id:string;expires_at:string;isolation_sha256:string;source_revision:number};
  const [released,targets]=await db.batch<Target>([cutover(),db.prepare(live).bind(...liveArgs)]);
  const target=released?.success===true&&released.results?.length===1&&targets?.success===true&&targets.results?.length===1?targets.results[0]:null;
  if(!target||!valid()||!sha.test(target.style_sha256))return unavailable;
  const operation=target.operation_token,lease=target.pause_lease,sendToken=crypto.randomUUID();
  const selected=`SELECT 1 FROM (${live}) WHERE operation_token=? AND pause_lease=? AND isolation_sha256=? AND expires_at=? AND source_revision=?`;
  const selectedArgs=[...liveArgs,operation,lease,target.isolation_sha256,target.expires_at,target.source_revision];
  const started=`SELECT 1 FROM issue348_uat_canary_undo_daily_sends
    WHERE operation_token=? AND worker_version=? AND isolation_sha256=? AND send_token=? AND accepted_at IS NULL`;
  const startedArgs=[operation,version,target.isolation_sha256,sendToken];
  const owning=(startedAlready:boolean)=>`SELECT 1 WHERE EXISTS(${selected}) AND ${startedAlready?'':'NOT '}EXISTS(${started})`;
  const ownerArgs=[...selectedArgs,...startedArgs];
  const auth=()=>[cutoverGuard(),guard(owning(true),ownerArgs)];
  const authorize=async(...evidence:D1PreparedStatement[])=>{
    if(!valid())return false;
    const statements=[cutover(),db.prepare(owning(true)).bind(...ownerArgs),...evidence];
    const ready=await db.batch(statements);
    return ready.length===statements.length&&ready.every(row=>row.success===true&&row.results?.length===1)&&valid();
  };
  const hold=async()=>{
    const batch=await db.batch([cutoverGuard(),guard(started,startedArgs),
      db.prepare(`UPDATE stable_workbook_claims SET state='REVIEW',phase='OPERATION',review_reason='ATOMIC_CANCEL_OUTCOME_UNKNOWN'
        WHERE spreadsheet_id=? AND operation_token=? AND state='HELD' AND notice_stamp=? AND notice_identity=?`)
        .bind(book,operation,target.notice_stamp,target.notice_identity),
      db.prepare(requireChange),
      db.prepare(`UPDATE sync_jobs SET status='REVIEW',last_error='STABLE_SYNC_REVIEW',lease_token=NULL,lease_until=NULL,next_attempt_at=NULL,
        updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE job_id=? AND entity_type='EXPENSE' AND entity_key=? AND entity_version=2
         AND status='PROCESSING' AND lease_token=?`).bind(target.undo_job_id,target.expense_id,lease),
      db.prepare(requireChange),
    ]);
    return batch.length===6&&batch.every(row=>row.success===true);
  };
  try{
    const reserve=db.prepare(`INSERT INTO issue348_uat_canary_undo_daily_sends(operation_token,worker_version,isolation_sha256,send_token,started_at)
      VALUES(?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`).bind(...startedArgs);
    const result=await db.batch([cutoverGuard(),guard(owning(false),ownerArgs),reserve,db.prepare(requireChange)]);
    if(result.length!==4||result.some(row=>row.success!==true)||!valid())return unknown;
  }catch{
    const same=await read();
    if(same==='IN_FLIGHT'){
      // The losing caller may see another invocation's durable send. Contain
      // only the reservation this invocation attempted before seeing the ACK.
      const mine=await db.prepare(started).bind(...startedArgs).first();
      if(mine&&(!sameScope()||!await hold().catch(()=>false)))return unknown;
    }
    return same?observed(same):unknown;
  }

  const sheets=Object.assign(uatWorkbookCutoverEnv(db,book,writer,key,ids),{
    SHEETS_SYNC_ENABLED:'true',CONTINUOUS_DAILY_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',
    SERIAL_JOB_PROVENANCE_ENABLED:'true',STABLE_REDRIVE_HOLD_ENABLED:'true',
  });
  const job:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:target.expense_id,entityVersion:2,traceId:target.trace_id};
  const budget=new ReviewRequestBudget(48,'invocation');
  try{
    if(!await authorize())throw Error('CANARY_UNDO_SEND_NOT_READY');
    const oauthLease=await createGoogleOAuthLease(sheets,budget,60000);
    const paused=async()=>await stableNoticeStyleFingerprint(sheets,target.notice_identity,'พักแก้ไฟล์',target.notice_stamp,
      budget,true,ids.legacyDailyId,authorize,oauthLease)===target.style_sha256&&await authorize();
    await cancelAtomicDailyCandidateUnderClaim(sheets,job,lease,operation,sheets.CONTINUOUS_DAILY_SHEET!,ids.dailyId,undefined,budget,
      {authorize,paused,guards:auth,policy:{kind:'continuous-expense',budget,oauthLease,authorizeRead:authorize,authorizeOnceWithOAuthLease:true},
        accepted:async()=>{
          const result=await db.batch([...auth(),db.prepare(`UPDATE issue348_uat_canary_undo_daily_sends
            SET accepted_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE operation_token=? AND send_token=? AND accepted_at IS NULL`).bind(operation,sendToken),
            db.prepare(requireChange)]);
          if(result.length!==4||result.some(row=>row.success!==true))throw Error('CANARY_UNDO_SEND_UNVERIFIED');
        },
      });
  }catch{
    const current=await read().catch(()=>null);
    if(current==='ACCEPTED')return observed(current);
    if(!sameScope()||!await hold().catch(()=>false))return unknown;
    return observed('IN_FLIGHT');
  }
  const retained=await read();
  return retained?observed(retained):unknown;
}
