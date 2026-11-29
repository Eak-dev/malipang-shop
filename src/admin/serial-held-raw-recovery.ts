import type {Env,SheetsSyncJob} from '../types';
import {sha256Hex} from '../shared/ids';
import {readOriginalPauseInWindow,stableNoticeStyleFingerprint} from '../sheets/stable-edit-notice';
import {batchGetSheetEffectiveSerialValues,batchGetSheetFormulaValues,continuousSheetsReadPolicy,getSheetGridInfo} from '../sheets/client';
import {columnName} from '../sheets/daily-expense';
import {stableDailyExpenseKey} from '../sheets/daily-stable-row-plan';
import {decodeAtomicDailyPayload} from '../sheets/atomic-daily-template';
import {stableExpensePreimageDigest} from '../sheets/stable-expense-preimage';
import {runStableExpenseJob} from '../sheets/stable-expense-job';
import {holdStableSyncJob} from '../sheets/stable-phase1-dispatch';
import {stableSourceIntegrity} from '../sheets/stable-source-cutover';
import {reserveHeldRawPacing,stablePacingValid} from '../sheets/stable-sheet-pacing';
import {parkedAuditAction,serialAuditAction,pilotWriteJoins} from '../sheets/parked-notice-adoption';
import {dailyIncidentScope} from './exact-daily-settlement';
import {historicalPilotProfile} from './historical-pilot-root';
import {verifyNormalPilotRow} from './normal-pilot-readback';
import {finishStatus} from './serial-expense-handover';
import {isPilotJobId,pilotUuid} from './serial-pilot-identity';

export const serialHeldRawPath='/admin/stable-sync/serial-held-raw-recovery';
const receiptAction='ISSUE296_SERIAL_HELD_RAW_RECOVERY';
const hex=/^[0-9a-f]{64}$/;
const receiptId=(fingerprint:string)=>'issue296:held-raw:'+fingerprint;
type Input={action:'PROBE'|'RESUME'|'INSPECT';fingerprint:string;pauseDigest?:string};
type Outcome='MATCHED'|'ADVANCED'|'RESOLVED'|'UNVERIFIED';
type ProbeProof={outcome:'MATCHED';pauseDigest:string};

export function parseSerialHeldRawRecovery(body:unknown):Input|null{
 if(!body||typeof body!=='object'||Array.isArray(body))return null;
 const {action,fingerprint,pauseDigest}=body as Record<string,unknown>,size=Object.keys(body).length;
 if((action!=='PROBE'&&action!=='RESUME'&&action!=='INSPECT')||typeof fingerprint!=='string'||!hex.test(fingerprint))return null;
 if(size===2&&pauseDigest===undefined)return {action,fingerprint};
 if(action==='RESUME'&&size===3&&typeof pauseDigest==='string'&&hex.test(pauseDigest))return {action,fingerprint,pauseDigest};
 return null;
}

type Held={
 audit:string;jobId:string;fingerprint:string;version:string;epoch:string;entity:string;trace:string;
 token:string;stamp:string|null;identity:string|null;reason:string;claimCreated:string;admittedAt:string;earliest:string;latest:string;
 claimUpdated:string;jobUpdated:string;revision:number;sourceDigest:string;dailyToken:string;
 marker:string;preimageDigest:string;width:number;
};
type Pause={stamp:string;identity:string;style:string};
const noticeReadThrottled='STABLE_NOTICE_READ:HTTP_429';
const canonicalInstant=(value:string)=>/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)&&
 Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;
const pauseProof=(pin:string,pause:Pause)=>sha256Hex(new TextEncoder().encode(
 JSON.stringify(['MP296_UNSAVED_PAUSE_OBSERVATION_V1',pin,pause.stamp,pause.identity,pause.style])).buffer);
const targetsEntity=(t:string)=>`(${t}=j.entity_key OR substr(${t},1,length(j.entity_key)+1)=j.entity_key||'|')`;
// Reuse this snapshot for both prospective verification and the in-transaction
// guard. The prior DAILY operation and the paused RAW operation are distinct.
const held=`WITH held AS MATERIALIZED (
 SELECT a.id AS audit,j.job_id AS jobId,a.reason AS fingerprint,json_extract(a.after_json,'$.version') AS version,
   ep.epoch_id AS epoch,j.entity_key AS entity,j.trace_id AS trace,c.operation_token AS token,c.notice_stamp AS stamp,c.notice_identity AS identity,
   c.review_reason AS reason,c.created_at AS claimCreated,op.admitted_at AS admittedAt,
   strftime('%Y-%m-%d %H:%M:%S',c.created_at,'+7 hours') AS earliest,
   strftime('%Y-%m-%d %H:%M:%S',op.admitted_at,'+7 hours') AS latest,
   c.updated_at AS claimUpdated,j.updated_at AS jobUpdated,rev.revision,p.source_digest AS sourceDigest,p.operation_token AS dailyToken,
   m.marker,pi.preimage_digest AS preimageDigest,pi.preimage_width AS width
 FROM stable_workbook_claims c
 JOIN stable_recovery_operations op ON op.operation_token=c.operation_token AND op.state='ADMITTED'
 JOIN stable_recovery_epochs ep ON ep.epoch_id=op.epoch_id AND ep.spreadsheet_id=c.spreadsheet_id AND ep.state='ARMED'
 JOIN continuous_normal_recovery_admissions ca ON ca.epoch_id=ep.epoch_id AND ca.spreadsheet_id=ep.spreadsheet_id
   AND ca.expense_id=ep.target_key AND ca.source_version=ep.target_version
 JOIN sync_jobs j ON j.entity_type='EXPENSE' AND j.entity_type=ep.target_type AND j.entity_key=ep.target_key AND j.entity_version=ep.target_version
 JOIN expense_events e ON e.expense_id=j.entity_key AND e.version=j.entity_version AND e.version=1 AND e.status='CONFIRMED'
 JOIN continuous_daily_post_cutover_expenses post ON post.spreadsheet_id=ep.spreadsheet_id AND post.expense_id=j.entity_key
 JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=post.spreadsheet_id AND cut.state='ACTIVE'
 JOIN admin_audit a ON a.action='${serialAuditAction}' AND a.entity_key=j.job_id AND a.id='issue296:serial:'||json_extract(a.before_json,'$.predecessorJobId')
   AND json_extract(a.before_json,'$.book')=c.spreadsheet_id AND json_extract(a.after_json,'$.epoch')=ep.epoch_id
   AND json_type(a.after_json,'$.roundId') IS NULL
 JOIN admin_audit root ON root.action='${parkedAuditAction}' AND root.reason=a.reason
   AND json_extract(root.before_json,'$.book')=c.spreadsheet_id AND json_extract(root.before_json,'$.oldToken')=json_extract(a.before_json,'$.oldToken')
   AND json_extract(root.after_json,'$.version')=? AND json_type(root.after_json,'$.roundId') IS NULL
 JOIN sync_jobs parent ON parent.job_id=json_extract(a.before_json,'$.predecessorJobId') AND parent.status='COMPLETED'
 JOIN stable_recovery_epochs prior ON prior.spreadsheet_id=c.spreadsheet_id AND prior.target_type=parent.entity_type
   AND prior.target_key=parent.entity_key AND prior.target_version=parent.entity_version AND prior.state='COMPLETE'
 JOIN stable_projection_writes p ON p.spreadsheet_id=c.spreadsheet_id AND p.entity_type='EXPENSE' AND p.entity_id=j.entity_key
   AND p.projection='DAILY' AND p.source_version=j.entity_version AND p.state='VERIFIED' AND p.operation_token<>c.operation_token
 JOIN stable_recovery_operations firstOp ON firstOp.epoch_id=ep.epoch_id AND firstOp.operation_token=p.operation_token AND firstOp.state='VERIFIED'
 ${pilotWriteJoins}
 JOIN stable_expense_projection_preimages pi ON pi.spreadsheet_id=p.spreadsheet_id AND pi.entity_type=p.entity_type
   AND pi.entity_id=p.entity_id AND pi.projection=p.projection AND pi.sheet_id=p.sheet_id AND pi.sheet_name=p.sheet_name
   AND pi.source_version=p.source_version AND pi.source_digest=p.source_digest
 JOIN stable_source_revision rev ON rev.singleton=1
 WHERE c.spreadsheet_id=? AND p.sheet_id=? AND p.sheet_name=? AND ${stableSourceIntegrity}
   AND ep.epoch_id GLOB 'normal_pilot296_*' AND j.entity_version=1 AND j.status='REVIEW' AND j.last_error='STABLE_SYNC_REVIEW'
   AND j.attempt_count=2 AND j.lease_token IS NULL AND j.lease_until IS NULL AND j.next_attempt_at IS NULL
   AND c.state='REVIEW' AND c.phase='BEGIN_NOTICE'
   AND ((c.review_reason='STABLE_NOTICE_UNVERIFIED' AND length(c.notice_stamp)>0 AND length(c.notice_identity)>0)
     OR (c.review_reason='STABLE_NOTICE_READ:HTTP_429' AND c.notice_stamp IS NULL AND c.notice_identity IS NULL
       AND julianday(op.admitted_at)>=julianday(c.created_at) AND julianday(c.updated_at)>julianday(op.admitted_at)
       AND round((julianday(op.admitted_at)-julianday(c.created_at))*86400000) BETWEEN 0 AND 5000))
   AND (SELECT count(*) FROM stable_workbook_claims)=1
   AND (SELECT count(*) FROM stable_recovery_epochs WHERE spreadsheet_id=c.spreadsheet_id AND state IN ('ARMED','REVIEW'))=1
   AND (SELECT count(*) FROM stable_recovery_operations WHERE epoch_id=ep.epoch_id)=2
   AND NOT EXISTS(SELECT 1 FROM admin_audit child WHERE child.action='${serialAuditAction}'
     AND (child.entity_key=j.job_id AND child.id<>a.id OR child.id='issue296:serial:'||j.job_id))
   AND NOT EXISTS(SELECT 1 FROM sync_jobs WHERE status='PROCESSING')
   AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox WHERE status='PROCESSING')
   AND NOT EXISTS(SELECT 1 FROM stable_projection_writes x WHERE x.spreadsheet_id=c.spreadsheet_id
     AND (x.state<>'VERIFIED' OR (x.entity_type='EXPENSE' AND ${targetsEntity('x.entity_id')} AND x.projection<>'DAILY')))
   AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence l WHERE l.spreadsheet_id=c.spreadsheet_id AND ${targetsEntity('l.entity_id')})
   AND NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations m2 WHERE m2.spreadsheet_id=c.spreadsheet_id
     AND ${targetsEntity('m2.entity_id')} AND (m2.operation_token<>p.operation_token OR m2.sheet_id<>p.sheet_id OR m2.entity_id<>p.entity_id))
   AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes x WHERE x.spreadsheet_id=c.spreadsheet_id AND x.state<>'VERIFIED')
   AND NOT EXISTS(SELECT 1 FROM continuous_publication_intents x WHERE x.spreadsheet_id=c.spreadsheet_id AND x.state<>'VERIFIED')
   AND NOT EXISTS(SELECT 1 FROM expense_document_items i WHERE i.expense_id=j.entity_key)
   AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.status='OPEN'
     AND f.job_key='EXPENSE:'||j.entity_key||':1')
   AND NOT EXISTS(SELECT 1 FROM admin_audit WHERE id=?)
 LIMIT 2
)`;
const snapshotArgs=(env:Env,pin:string)=>[env.HISTORICAL_SERIAL_ROOT_WORKER_VERSION,env.GOOGLE_SPREADSHEET_ID,
 Number(env.CONTINUOUS_DAILY_SHEET_ID),env.CONTINUOUS_DAILY_SHEET,receiptId(pin)];

async function readHeld(env:Env,pin:string):Promise<Held|null>{
 const result=await env.DB.prepare(held+' SELECT * FROM held').bind(...snapshotArgs(env,pin)).all<Held>();
 const row=result.results?.[0];
 if(result.success!==true||result.results?.length!==1||!row||!isPilotJobId(row.jobId,false)||
    !hex.test(row.fingerprint)||!pilotUuid.test(row.version)||!hex.test(row.sourceDigest))return null;
 if(row.reason===noticeReadThrottled&&![row.claimCreated,row.admittedAt,row.claimUpdated].every(canonicalInstant))return null;
 const key=[row.jobId,row.fingerprint,row.version,row.epoch,row.token];
 const identity=row.reason===noticeReadThrottled
  ?['MP296_SERIAL_HELD_RAW_429_V1',...key,row.claimCreated,row.admittedAt]
  :['MP296_SERIAL_HELD_RAW_V1',...key,row.stamp,row.identity];
 return await sha256Hex(new TextEncoder().encode(JSON.stringify(identity)).buffer)===pin?row:null;
}

async function readCurrentPause(env:Env,row:Held):Promise<Pause|null>{
 if(row.stamp===null&&row.identity===null&&row.reason===noticeReadThrottled&&row.earliest&&row.latest)
  return readOriginalPauseInWindow(env,row.earliest,row.latest);
 if(!row.stamp||!row.identity)return null;
 const style=await stableNoticeStyleFingerprint(env,row.identity,'พักแก้ไฟล์',row.stamp,undefined,true);
 return style?{stamp:row.stamp,identity:row.identity,style}:null;
}

/** Repeat exact current-row proof after the runner's quota interval. The full
 * accounting read stays in PROBE and FINAL. This bounded verifier checks the
 * original carrier and retained formula preimage before acquiring the lease. */
async function verifyCurrentDaily(env:Env,row:Held):Promise<boolean>{
 const sheet=env.CONTINUOUS_DAILY_SHEET!;
 const grid=await getSheetGridInfo(env,sheet,continuousSheetsReadPolicy);
 if(grid.sheetId!==Number(env.CONTINUOUS_DAILY_SHEET_ID)||grid.rowCount<4||grid.rowCount>5000||
    grid.columnCount!==row.width||row.width<29||row.width>100)return false;
 const range="'"+sheet.replaceAll("'","''")+"'!A1:"+columnName(row.width)+grid.rowCount;
 const [formula,effective]=await Promise.all([
  batchGetSheetFormulaValues(env,[range],continuousSheetsReadPolicy),
  batchGetSheetEffectiveSerialValues(env,[range],continuousSheetsReadPolicy),
 ]);
 if(formula.length!==1||effective.length!==1||!Array.isArray(formula[0])||!Array.isArray(effective[0])||
    [formula[0],effective[0]].some(rows=>rows.length>grid.rowCount||rows.some(cells=>!Array.isArray(cells)||cells.length>row.width)))return false;
 const matches=formula[0].flatMap((cells,index)=>{
  const carrier=decodeAtomicDailyPayload(cells[24]);
  return carrier?.expenseId===row.entity||carrier?.operationMarker===row.marker?[{cells,index,carrier}]:[];
 });
 const match=matches[0];
 if(matches.length!==1||!match?.carrier||match.index<3||match.carrier.expenseId!==row.entity||match.carrier.operationMarker!==row.marker||
    await stableExpensePreimageDigest(match.cells,row.width)!==row.preimageDigest)return false;
 const visible=effective[0][match.index];
 return visible?.[24]===match.cells[24]&&visible?.[23]===stableDailyExpenseKey(row.entity)&&
   JSON.stringify(await getSheetGridInfo(env,sheet,continuousSheetsReadPolicy))===JSON.stringify(grid);
}

async function inspect(env:Env,pin:string,served:string):Promise<Outcome>{
 const result=await env.DB.prepare(`SELECT j.job_id AS jobId,j.status,a.reason AS fingerprint,
  json_extract(a.after_json,'$.version') AS version
  FROM admin_audit receipt JOIN admin_audit a ON a.id=json_extract(receipt.before_json,'$.reservation') AND a.action=?
  JOIN sync_jobs j ON j.job_id=receipt.entity_key AND j.job_id=a.entity_key
  JOIN stable_recovery_epochs ep ON ep.epoch_id=json_extract(a.after_json,'$.epoch') AND ep.spreadsheet_id=?
    AND ep.target_type=j.entity_type AND ep.target_key=j.entity_key AND ep.target_version=j.entity_version
  JOIN stable_recovery_operations op ON op.epoch_id=ep.epoch_id AND op.operation_token=json_extract(receipt.before_json,'$.operation')
    AND op.state='VERIFIED'
  JOIN stable_projection_writes p ON p.operation_token=op.operation_token AND p.spreadsheet_id=ep.spreadsheet_id
    AND p.entity_type=j.entity_type AND p.entity_id=j.entity_key AND p.source_version=j.entity_version
    AND p.projection='EXPENSE_RAW' AND p.state='VERIFIED'
  WHERE receipt.id=? AND receipt.action=? AND receipt.reason=? AND json_extract(receipt.after_json,'$.executor')=? LIMIT 2`)
  .bind(serialAuditAction,env.GOOGLE_SPREADSHEET_ID,receiptId(pin),receiptAction,pin,served)
  .all<{jobId:string;status:string;fingerprint:string;version:string}>();
 const row=result.results?.[0];
 if(result.success!==true||result.results?.length!==1||!row)return 'UNVERIFIED';
 const finished=await finishStatus(env,{jobId:row.jobId,fingerprint:row.fingerprint},row.version);
 if(typeof finished==='object'&&finished.outcome==='JOB_COMPLETE')return 'RESOLVED';
 return finished==='IN_PROGRESS'?'ADVANCED':'UNVERIFIED';
}

async function resume(env:Env,row:Held,pin:string,served:string,pause:Pause,valid:()=>boolean):Promise<Outcome>{
 const db=env.DB,book=env.GOOGLE_SPREADSHEET_ID,lease=crypto.randomUUID(),now=Date.now();
 const stamp=new Date(now).toISOString(),until=new Date(now+15*60000).toISOString();
 const job:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:row.entity,entityVersion:1,traceId:row.trace};
 const match=Object.keys(row) as (keyof Held)[];
 if(!valid())return 'UNVERIFIED';
 // All changes commit together, with an immutable reservation reference in
 // the receipt. Neither the claim token nor the ADMITTED operation changes.
 const results=await db.batch([
  db.prepare(held+` INSERT INTO admin_audit(id,action,entity_key,reason,before_json,after_json,created_at)
   SELECT ?,?,jobId,?,json_object('reservation',audit,'operation',token,'phase','BEGIN_NOTICE','reason',reason),
     json_object('executor',?,'lease',?,'stage','EXPENSE_RAW'),? FROM held
   WHERE (SELECT count(*) FROM held)=1 AND ${match.map(k=>k+' IS ?').join(' AND ')}`)
   .bind(...snapshotArgs(env,pin),receiptId(pin),receiptAction,pin,served,lease,stamp,...match.map(k=>row[k])),
  db.prepare(`UPDATE stable_workbook_claims SET state='HELD',review_reason=NULL,updated_at=?,notice_stamp=?,notice_identity=?
   WHERE changes()=1 AND spreadsheet_id=? AND operation_token=? AND state='REVIEW'
   AND phase='BEGIN_NOTICE' AND review_reason=? AND notice_stamp IS ? AND notice_identity IS ? AND updated_at=?`)
   .bind(stamp,pause.stamp,pause.identity,book,row.token,row.reason,row.stamp,row.identity,row.claimUpdated),
  db.prepare(`UPDATE sync_jobs SET status='PROCESSING',lease_token=?,lease_until=?,updated_at=?,last_error=NULL
   WHERE changes()=1 AND job_id=? AND status='REVIEW' AND lease_token IS NULL AND lease_until IS NULL AND updated_at=?`)
   .bind(lease,until,stamp,row.jobId,row.jobUpdated),
  reserveHeldRawPacing(env,row.token,row.epoch,now),
  db.prepare("SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid-json','$') END AS ok"),
 ]);
 if(!valid()||results.length!==5||results.some(result=>result.success!==true))return 'UNVERIFIED';
 try{
  if(await runStableExpenseJob(env,job,lease,undefined,{token:row.token,sourceDigest:row.sourceDigest,noticeStyle:pause.style})!=='CONTINUE'||!valid())return 'UNVERIFIED';
 }catch{
  // The workbook guard holds the original token on ambiguity. Never call
  // the provider writer again on this receipt, even if status is unreadable.
  try{await holdStableSyncJob(env,job,lease,'STABLE_SYNC_REVIEW');}catch{/* The original lease still fences ambiguity. */}
  return 'UNVERIFIED';
 }
 return 'ADVANCED';
}

export async function operateSerialHeldRawRecovery(env:Env,input:Input,served:string):Promise<Outcome|ProbeProof>{
 const db=env.DB,scope=dailyIncidentScope(env),pin=env.SERIAL_HELD_RAW_RECOVERY_SHA256,root=env.HISTORICAL_SERIAL_ROOT_WORKER_VERSION;
 const valid=()=>env.DB===db&&dailyIncidentScope(env)===scope&&env.SERIAL_HELD_RAW_RECOVERY_SHA256===pin&&
   env.HISTORICAL_SERIAL_ROOT_WORKER_VERSION===root&&historicalPilotProfile(env,served)&&stablePacingValid(env);
 if(!pin||pin!==input.fingerprint||!root||!pilotUuid.test(root)||served===root||!valid())return 'UNVERIFIED';
 try{
  if(input.action==='INSPECT'){
   const outcome=await inspect(env,pin,served);
   return valid()?outcome:'UNVERIFIED';
  }
  const row=await readHeld(env,pin);
  if(!row||row.version===served||!valid())return 'UNVERIFIED';
  // PROBE performs the full DAILY readback. RESUME independently rechecks
  // current DAILY identity and preimage in its own bounded quota interval.
  if(input.action==='PROBE'&&!await verifyNormalPilotRow(env,{jobId:row.jobId,fingerprint:row.fingerprint},false,row.version))return 'UNVERIFIED';
  if(input.action==='RESUME'&&!await verifyCurrentDaily(env,row))return 'UNVERIFIED';
  const pause=await readCurrentPause(env,row);
  if(!pause||!valid())return 'UNVERIFIED';
  const digest=row.reason===noticeReadThrottled?await pauseProof(pin,pause):undefined;
  if(!valid())return 'UNVERIFIED';
  if(input.action==='PROBE'){
   if(JSON.stringify(await readHeld(env,pin))!==JSON.stringify(row)||!valid())return 'UNVERIFIED';
   return digest?{outcome:'MATCHED',pauseDigest:digest}:'MATCHED';
  }
  if(input.pauseDigest!==digest)return 'UNVERIFIED';
  return await resume(env,row,pin,served,pause,valid);
 }catch{return 'UNVERIFIED';}
}
