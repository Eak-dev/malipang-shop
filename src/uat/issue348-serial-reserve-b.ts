import {serialUatDigest,serialUatNamespace,type SerialUatExpense} from '../../scripts/issue348-serial-uat-plan.mjs';
import {operateParkedPilot} from '../admin/parked-expense-handover';
import {pilotUuid} from '../admin/serial-pilot-identity';
import {readRoundReservations,readSerialRound} from '../admin/serial-round-store';
import {parseUatCutoverTabs,uatReadAuthorization,uatWorkbookCutoverEnv,type UatCutoverEnv} from './issue348-serial-cutover-config';
import {confirmedUatExpenseGuard,serialUatExpenseIdentity,serialUatExpenseProof} from './issue348-serial-seed';

export interface UatReserveBEnv extends UatCutoverEnv {
  ISSUE348_UAT_B_RESERVATION_ENABLED?:string;
}

type Context={db:D1Database;workbook:string;binding:string;roundId:string;version:string;namespace:string;
  fingerprint:string;preimageDigest:string|null;b:{jobId:string;expenseId:string};expense:SerialUatExpense};
const unavailable={error:'B_RESERVATION_NOT_READY'} as const;
const unknown={error:'B_RESERVATION_UNVERIFIED'} as const;
const integrity=`(SELECT count(*) FROM sqlite_master WHERE type='trigger' AND tbl_name='issue348_uat_b_reservation_grants'
  AND name IN ('issue348_uat_b_reservation_grant_insert','issue348_uat_b_reservation_grant_revoke','issue348_uat_b_reservation_grant_no_delete'))=3`;

export async function controlUatReserveB(readOnly:boolean,env:UatReserveBEnv,input:Context){
  const {db,workbook,binding,roundId,version,namespace,fingerprint,preimageDigest,b,expense}=input;
  const dbId=env.ISSUE348_UAT_D1_ID,tabs=env.ISSUE348_UAT_CUTOVER_TABS;
  const scope=()=>env.UAT_DB===db&&env.ISSUE348_UAT_D1_ID===dbId&&env.ISSUE348_UAT_SPREADSHEET_ID===workbook&&
    env.CF_VERSION_METADATA?.id===version;
  const receipt=(reservationWorkerVersion:string)=>({receipt:{state:'RESERVED' as const,roundId,jobId:b.jobId,reservationWorkerVersion}});
  if(expense.role!=='B'||!pilotUuid.test(b.jobId)||!scope())return unavailable;
  const snapshot=await readSerialRound(db,roundId);
  if(!snapshot||snapshot.round.recovery_of!==null||snapshot.binding?.spreadsheet_id!==workbook||
      snapshot.binding.fingerprint!==fingerprint||snapshot.items[0]?.job_id!==b.jobId||!scope())return unavailable;
  if(readOnly){
    const observed=await readRoundReservations(db,roundId,snapshot);
    return observed.status==='OBSERVED'&&observed.jobIds[0]===b.jobId&&observed.workerVersion&&scope()?
      receipt(observed.workerVersion):unknown;
  }

  const writer=env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL,key=env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64;
  const valid=()=>scope()&&env.ISSUE348_UAT_B_RESERVATION_ENABLED==='true'&&env.ISSUE348_UAT_CUTOVER_TABS===tabs&&
    env.ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL===writer&&env.ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64===key;
  const ids=parseUatCutoverTabs(tabs);
  if(snapshot.round.state!=='OPEN'||!preimageDigest||!ids||!writer||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(writer)||
      !key||!valid())return unavailable;
  const recorded=await readRoundReservations(db,roundId,snapshot);
  if(recorded.status!=='OBSERVED'||!valid())return unknown;
  if(recorded.jobIds.length)return recorded.jobIds[0]===b.jobId&&recorded.workerVersion===version?receipt(version):unknown;
  const expectedB=await serialUatExpenseIdentity(namespace,roundId,expense);
  if(b.expenseId!==expectedB.expenseId)return unavailable;
  const source=confirmedUatExpenseGuard(db,serialUatExpenseProof(workbook,namespace,expense,expectedB));
  const writerHash=await serialUatDigest([serialUatNamespace,'b-reservation-writer',writer]);
  const live=`SELECT g.isolation_sha256,g.expires_at FROM issue348_uat_b_reservation_grants g
    JOIN issue348_uat_binding_guard b ON b.singleton=1 AND b.binding_sha256=g.binding_sha256
    JOIN serial_pilot_rounds r ON r.round_id=g.round_id AND r.state='OPEN' AND r.recovery_of IS NULL
    JOIN serial_pilot_round_bindings p ON p.round_id=r.round_id AND p.spreadsheet_id=? AND p.fingerprint=?
    JOIN serial_pilot_round_items i ON i.round_id=r.round_id AND i.ordinal=0 AND i.job_id=g.job_id
    JOIN sync_jobs j ON j.job_id=i.job_id AND j.entity_key=? AND j.trace_id=? AND j.entity_type='EXPENSE' AND j.entity_version=1
      AND j.serial_provenance_version=1 AND j.status='PENDING' AND j.attempt_count=0 AND j.serial_lease_generation=0
      AND j.lease_token IS NULL AND j.lease_until IS NULL
    JOIN continuous_daily_cutovers c ON c.spreadsheet_id=p.spreadsheet_id AND c.state='ACTIVE'
      AND c.legacy_sheet_id=? AND c.continuous_sheet_id=? AND c.raw_sheet_id=? AND c.detail_sheet_id=?
    JOIN continuous_canary_operator canary ON canary.spreadsheet_id=p.spreadsheet_id AND canary.state='VERIFIED'
      AND canary.expense_id<>j.entity_key
    WHERE g.round_id=? AND g.job_id=? AND g.worker_version=? AND g.binding_sha256=? AND g.writer_sha256=?
      AND g.revoked_at IS NULL AND strftime('%Y-%m-%dT%H:%M:%fZ','now')<g.expires_at AND ${integrity}
      AND EXISTS(SELECT 1 FROM serial_pilot_round_fence_activation WHERE singleton=1)
      AND NOT EXISTS(SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='serial_pilot_fence_not_ready')`;
  const args=[workbook,fingerprint,b.expenseId,expectedB.traceId,ids.legacyDailyId,ids.dailyId,ids.rawId,ids.detailId,roundId,b.jobId,version,binding,writerHash];
  const grants=await db.prepare(live).bind(...args).all<{isolation_sha256:string;expires_at:string}>();
  const grant=grants.success&&grants.results?.length===1?grants.results[0]:null;
  if(!grant||!valid())return unavailable;
  const pinned=`WITH acceptable AS (${live}) SELECT 1 AS ok FROM acceptable WHERE (SELECT count(*) FROM acceptable)=1
    AND isolation_sha256=? AND expires_at=?`;
  const pins=[...args,grant.isolation_sha256,grant.expires_at];
  const authorize=async()=>valid()&&(await db.prepare(pinned).bind(...pins).first<{ok:number}>())?.ok===1&&valid();
  const approvalGuard=db.prepare(`SELECT CASE WHEN EXISTS(${pinned}) THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...pins);
  const sheets=Object.assign(uatWorkbookCutoverEnv(db,workbook,writer,key,ids),{
    CF_VERSION_METADATA:{id:version},CONTINUOUS_DAILY_ENABLED:'true',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',
    SHEETS_SYNC_ENABLED:'true',CONTINUOUS_NORMAL_QUEUE_PILOT_ENABLED:'true',CONTINUOUS_NORMAL_EXPENSE_RECOVERY_ENABLED:'false',
  });
  const result=await operateParkedPilot(sheets,{action:'HANDOVER_ONE',roundId,jobId:b.jobId,fingerprint,preimageDigest,
    ownerSupervising:true,externalWritersFenced:true},version,{
    noticeSheetId:ids.legacyDailyId,valid,authorize,
    authorizeRead:uatReadAuthorization(authorize,valid,Date.parse(grant.expires_at)),guards:[approvalGuard,source],
  });
  return result.ok&&result.outcome==='RESERVED'&&valid()?receipt(version):unknown;
}
