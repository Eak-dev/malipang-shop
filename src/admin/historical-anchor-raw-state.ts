import type {Env, SheetsSyncJob} from '../types';
import {sha256Hex} from '../shared/ids';
import {continuousAdmissionIntegrity, continuousDailyCutoverIntegrity, continuousReportCutoverIntegrity} from '../sheets/continuous-daily-cutover';
import {parkedSourceJoins} from '../sheets/parked-notice-adoption';
import type {StablePauseDispatch} from '../sheets/stable-edit-notice';
import {stableSourceIntegrity} from '../sheets/stable-source-cutover';
import {balancedSqlAnd, failedDailyIncidentFingerprint, type FailedDailyIncidentEvidence} from './exact-daily-proof-evidence';
import {historicalDailySettlementDigest, verifiedHistoricalDailyAudit} from './exact-daily-settlement';

export const anchorRawHash = /^[a-f0-9]{64}$/;
export const anchorRawClaimPhase = 'ISSUE296_HISTORICAL_ANCHOR_RAW';
const anchorDate = '2026-11-21';
const epochIdle = "'ARMED','REVIEW'";
const currentInstant = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

export function anchorRawDigest(value: unknown): Promise<string> {
  return sha256Hex(new TextEncoder().encode(JSON.stringify(value)).buffer);
}

/** Bounded selector for the Nov 21 anchor. The old job and failed row are
 * still live inputs to the historical handover, even with its claim gone. */
const fields = {
  spreadsheet_id: 'w.spreadsheet_id',
  claim_token: 'w.operation_token',
  job_id: 'old.job_id',
  entity_id: 'w.entity_id',
  source_version: 'w.source_version',
  source_revision: "json_extract(a.before_json,'$.revision')",
  source_digest: 'w.source_digest',
  sheet_id: 'w.sheet_id',
  sheet_name: 'w.sheet_name',
  marker: 'd.marker',
  target_row: 'd.target_row',
  before_rows: 'd.before_rows',
  before_columns: 'd.before_columns',
  before_digest: 'd.before_digest',
  payload_digest: 'd.payload_digest',
  notice_stamp: "json_extract(a.before_json,'$.stamp')",
  notice_identity: "json_extract(a.before_json,'$.identity')",
  trace_id: 'old.trace_id',
  projection_state: 'w.state',
  failed_id: 'f.id',
  failed_queue: 'f.queue_name',
  failed_trace: 'f.trace_id',
  failed_key: 'f.job_key',
  failed_payload: 'f.payload_json',
  failed_error: 'f.error',
  failed_attempts: 'f.attempt_count',
  failed_created: 'f.created_at',
  failed_updated: 'f.updated_at',
  failed_resolved: 'f.resolved_at',
  job_updated: 'old.updated_at',
  daily_updated: 'w.updated_at',
  preimage_digest: 'i.preimage_digest',
  daily_audit: 'settled.id',
  daily_receipt: "json_extract(settled.after_json,'$[0]')",
  daily_settlement: "json_extract(settled.after_json,'$[1]')",
  incident: 'a.reason',
  parked_before: 'a.before_json',
  parked_after: 'a.after_json',
  legacy_sheet_id: 'cut.legacy_sheet_id',
  raw_sheet_id: 'cut.raw_sheet_id',
  raw_sheet_name: 'cut.raw_sheet_name',
  detail_sheet_id: 'cut.detail_sheet_id',
  detail_sheet_name: 'cut.detail_sheet_name',
};

type AnchorRow = FailedDailyIncidentEvidence & {
  job_updated: string; daily_updated: string; preimage_digest: string; daily_audit: string;
  daily_receipt: string; daily_settlement: string; incident: string; parked_before: string; parked_after: string;
  legacy_sheet_id: number; raw_sheet_id: number; raw_sheet_name: string; detail_sheet_id: number; detail_sheet_name: string;
};

export const historicalAnchorRawSelect = `SELECT ${Object.entries(fields).map(([key, expr]) => `${expr} AS ${key}`).join(',')}
 FROM admin_audit a ${parkedSourceJoins}
 JOIN expense_events e ON e.expense_id=old.entity_key AND e.version=1 AND e.status='CONFIRMED' AND e.transaction_date='${anchorDate}'
 JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=w.spreadsheet_id AND cut.state='ACTIVE'
   AND cut.continuous_sheet_id=w.sheet_id AND cut.continuous_sheet_name=w.sheet_name
 JOIN continuous_daily_post_cutover_expenses post ON post.spreadsheet_id=w.spreadsheet_id AND post.expense_id=w.entity_id
 JOIN continuous_daily_write_evidence d ON d.spreadsheet_id=w.spreadsheet_id AND d.entity_id=w.entity_id
   AND d.sheet_id=w.sheet_id AND d.sheet_name=w.sheet_name AND d.source_version=w.source_version
   AND d.source_digest=w.source_digest AND d.operation_token=w.operation_token
 JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=d.spreadsheet_id AND m.entity_id=d.entity_id AND m.sheet_id=d.sheet_id
   AND m.operation_token=d.operation_token AND m.source_version=d.source_version AND m.marker=d.marker
 JOIN admin_audit settled ON settled.id='issue296:historical-daily:'||json_array(w.spreadsheet_id,w.operation_token)
   AND settled.action='ISSUE296_HISTORICAL_DAILY_SETTLED' AND settled.entity_key=w.entity_id
   AND settled.reason='APPROVED_HISTORICAL_DAILY_RECEIPT' AND settled.before_json IS NULL
   AND json_extract(settled.after_json,'$[2]')=i.preimage_digest
 WHERE a.action='ISSUE296_PAUSED_NOTICE_HANDOVER' AND a.id='issue296:parked:'||w.operation_token
   AND w.spreadsheet_id=? AND old.attempt_count=1 AND length(f.payload_json)<=4096
   AND ep.state IN ('COMPLETE','CLOSED') AND j.status='COMPLETED'
   AND json_extract(a.before_json,'$.historicalSettlementDigest')=json_extract(settled.after_json,'$[1]')
   AND i.preimage_width=d.before_columns
   AND NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.entity_type='EXPENSE' AND other.entity_key=e.expense_id AND other.job_id<>old.job_id)
   AND NOT EXISTS(SELECT 1 FROM sheet_row_index idx WHERE idx.entity_key=e.expense_id OR instr(idx.entity_key,e.expense_id||'|')=1)`;

export type AnchorRawIdentity = {book:string;entityId:string;auditId:string;fingerprint:string};
export type HistoricalAnchor = AnchorRawIdentity & {row:AnchorRow;job:SheetsSyncJob};
type SqlArg = string | number | null;
export type SqlGuard = {sql: string; args: SqlArg[]};

export async function readHistoricalAnchor(env: Env, fingerprint: string): Promise<HistoricalAnchor | null> {
  const db = env.DB, book = env.GOOGLE_SPREADSHEET_ID;
  const result = await db.prepare(historicalAnchorRawSelect + ' LIMIT 2').bind(book).all<AnchorRow>();
  const r = result.results?.[0];
  if (!result.success || result.results?.length !== 1 || !r ||
      ![r.daily_receipt, r.daily_settlement, r.incident, r.preimage_digest].every(x => anchorRawHash.test(x)) ||
      !Number.isSafeInteger(r.source_revision) || r.source_revision < 0 || !r.notice_stamp || !r.notice_identity) return null;
  const payload = JSON.parse(r.failed_payload);
  if (payload?.kind !== 'SHEETS_SYNC' || payload.entityType !== 'EXPENSE' || payload.entityKey !== r.entity_id ||
      payload.entityVersion !== 1 || payload.traceId !== r.trace_id ||
      await failedDailyIncidentFingerprint(r) !== r.incident ||
      await historicalDailySettlementDigest(r.incident, r.daily_receipt, r.preimage_digest) !== r.daily_settlement) return null;
  const pin = await anchorRawDigest(['issue296-historical-anchor-raw-v1', book, r.daily_audit, r.entity_id,
    r.incident, r.daily_receipt, r.daily_settlement, r.preimage_digest]);
  if (pin !== fingerprint) return null;
  const audit = verifiedHistoricalDailyAudit(r,r.preimage_digest,{receiptDigest:r.daily_receipt,settlementDigest:r.daily_settlement});
  if (!await anchorRawGuardHeld(db,audit) || env.DB !== db || env.GOOGLE_SPREADSHEET_ID !== book) return null;

  return {book,entityId:r.entity_id,auditId:r.daily_audit,row:r,job:payload,fingerprint};
}

// A claim opened before RAW dispatch can be released without authorizing
// the original source again. Only the immutable reservation qualifies.
export async function readReservedAnchorRaw(env:Env, fingerprint:string):Promise<AnchorRawIdentity|null> {
  const db=env.DB, book=env.GOOGLE_SPREADSHEET_ID;
  const suffix="substr(d.id,length('issue296:historical-daily:')+1)";
  const key=`CASE WHEN json_valid(${suffix}) THEN ${suffix} ELSE '[]' END`;
  const rows=await db.prepare(`SELECT d.id AS auditId,d.entity_key AS entityId,d.after_json,
    json_extract(${key},'$[1]') AS token
    FROM admin_audit a JOIN admin_audit d ON a.id=d.id||':anchor-raw:RESERVED' AND a.entity_key=d.entity_key
    WHERE a.action='ISSUE296_HISTORICAL_ANCHOR_RAW_RESERVED' AND a.reason=?
    AND d.action='ISSUE296_HISTORICAL_DAILY_SETTLED' AND d.id GLOB 'issue296:historical-daily:*'
    AND json_extract(${key},'$[0]')=? LIMIT 2`)
    .bind(fingerprint,book).all<{auditId:string;entityId:string;after_json:string;token:string}>();
  if(!rows.success||rows.results?.length!==1)return null;
  const {auditId,entityId,after_json,token}=rows.results[0]!;
  const [receipt,settlement,preimage]=JSON.parse(after_json);
  const guard=verifiedHistoricalDailyAudit({spreadsheet_id:book,entity_id:entityId,claim_token:token},preimage,
    {receiptDigest:receipt,settlementDigest:settlement});
  if(!await anchorRawGuardHeld(db,guard)||env.DB!==db||env.GOOGLE_SPREADSHEET_ID!==book)return null;
  return {book,entityId,auditId,fingerprint};
}

function exactAnchorGuard(r:AnchorRow): SqlGuard {
  const audit = verifiedHistoricalDailyAudit(r, r.preimage_digest, {receiptDigest:r.daily_receipt, settlementDigest:r.daily_settlement});
  const keys = Object.keys(fields) as Array<keyof AnchorRow>;
  return {
    sql: `EXISTS(SELECT 1 FROM (${historicalAnchorRawSelect}) AS anchor WHERE ${balancedSqlAnd(keys.map(key => `anchor.${key} IS ?`))})
      AND ${audit.sql} AND ${stableSourceIntegrity} AND ${continuousDailyCutoverIntegrity}
      AND ${continuousReportCutoverIntegrity} AND ${continuousAdmissionIntegrity}`,
    args: [r.spreadsheet_id, ...keys.map(k => r[k]), ...audit.args],
  };
}

const idle = [
  "NOT EXISTS(SELECT 1 FROM sync_jobs WHERE status='PROCESSING')",
  "NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox WHERE status='PROCESSING')",
  `NOT EXISTS(SELECT 1 FROM stable_recovery_epochs WHERE state IN (${epochIdle}))`,
  "NOT EXISTS(SELECT 1 FROM stable_recovery_operations WHERE state='ADMITTED')",
  "NOT EXISTS(SELECT 1 FROM monthly_report_intents WHERE state IN ('IN_FLIGHT','RECEIPT_IN_FLIGHT','REVIEW'))",
  "NOT EXISTS(SELECT 1 FROM continuous_provider_canary WHERE state IN ('CREATE_IN_FLIGHT','INSERT_IN_FLIGHT'))",
  "NOT EXISTS(SELECT 1 FROM continuous_publication_intents WHERE state IN ('IN_FLIGHT','REVIEW'))",
  "NOT EXISTS(SELECT 1 FROM continuous_notice_dispatches WHERE state IN ('PENDING','RUNNING','HELD'))",
  "NOT EXISTS(SELECT 1 FROM continuous_cutover_operator WHERE state<>'COMPLETE')",
];

const stages = ['RESERVED','PAUSE_DISPATCHED','DISPATCHED','RAW_VERIFIED','ABORTING','NOTICE_DISPATCHED','VERIFIED','ABORTED'] as const;
export type AnchorRawStage = (typeof stages)[number];
const actionFor = (stage: AnchorRawStage) => 'ISSUE296_HISTORICAL_ANCHOR_RAW_' + stage;
// Appending to the anchor ID uses the existing 0068 retention guards.
const idFor = (a:AnchorRawIdentity, stage:AnchorRawStage) => a.auditId + ':anchor-raw:' + stage;

export type AnchorRawAttempt = {claim: string; version: string; proofDigest: string};
export type AnchorRawAuthority = {anchor: HistoricalAnchor; attempt: AnchorRawAttempt; revision: number};
export type AnchorRawDispatch = {marker: string; payloadDigest: string; beforeDigest: string; row: number};
const claimId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
function parseAttempt(value: unknown): AnchorRawAttempt | null {
  if (!value || typeof value !== 'object') return null;
  const a = value as AnchorRawAttempt;
  return Object.keys(a).length === 3 && typeof a.claim === 'string' && claimId.test(a.claim) &&
    typeof a.version === 'string' && claimId.test(a.version) &&
    typeof a.proofDigest === 'string' && anchorRawHash.test(a.proofDigest) ? a : null;
}

export type AnchorRawState = {
  stage:AnchorRawStage;attempt:AnchorRawAttempt;dispatch:AnchorRawDispatch|null;
  rawPreimage:string|null;noticeDigest:string|null;pause:StablePauseDispatch|null;aborting:boolean;
};

export async function readAnchorRawStage(db:D1Database, a:AnchorRawIdentity, version:string, proofDigest:string):Promise<AnchorRawState|null> {
  const rows=await db.prepare(`SELECT id,action,after_json FROM admin_audit
    WHERE id IN (${stages.map(()=>'?').join(',')}) AND entity_key=? AND reason=?`)
    .bind(...stages.map(stage=>idFor(a,stage)),a.entityId,a.fingerprint).all<{id:string;action:string;after_json:string}>();
  const found=rows.results;
  if(!rows.success||!Array.isArray(found))throw Error('ANCHOR_RAW_RECEIPT_UNREADABLE');
  if(!found.length)return null;
  const receipts=new Map<AnchorRawStage,string>();
  for(const row of found){
    const stage=stages.find(stage=>row.id===idFor(a,stage)&&row.action===actionFor(stage));
    if(!stage)throw Error('ANCHOR_RAW_RECEIPT_UNVERIFIED');
    receipts.set(stage,row.after_json);
  }
  const read=(stage:AnchorRawStage)=>{const json=receipts.get(stage);return json===undefined?null:JSON.parse(json);};
  const attempt=parseAttempt(read('RESERVED')),pause=read('PAUSE_DISPATCHED'),dispatch=read('DISPATCHED');
  const rawPreimage=read('RAW_VERIFIED')?.preimage??null,noticeDigest=read('NOTICE_DISPATCHED')?.postimageDigest??null;
  const aborting=receipts.has('ABORTING'),aborted=receipts.has('ABORTED'),verified=receipts.has('VERIFIED');
  if(!attempt||attempt.version!==version||attempt.proofDigest!==proofDigest||
     dispatch&&(!pause||aborting||!/^LWC_[a-f0-9]{32}$/.test(dispatch.marker)||
       !anchorRawHash.test(dispatch.payloadDigest)||!anchorRawHash.test(dispatch.beforeDigest)||!Number.isSafeInteger(dispatch.row)||dispatch.row<2)||
     pause&&(!anchorRawHash.test(pause.postimageDigest)||!anchorRawHash.test(pause.beforeDigest)||
       typeof pause.stamp!=='string'||!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(pause.stamp)||typeof pause.identity!=='string'||!pause.identity)||
     rawPreimage&&(!dispatch||!anchorRawHash.test(rawPreimage))||
     noticeDigest&&(!rawPreimage&&!aborting||!anchorRawHash.test(noticeDigest))||
     aborted&&(!aborting||dispatch||verified)||verified&&(!noticeDigest||!rawPreimage)){
    throw Error('ANCHOR_RAW_RECEIPT_UNVERIFIED');
  }
  const stage=[...stages].reverse().find(stage=>receipts.has(stage))!;
  return {stage,attempt,dispatch,rawPreimage,noticeDigest,pause,aborting};
}

export function anchorRawReadyGuard(anchor:AnchorRawIdentity,postimageDigest:string):SqlGuard {
  return {
    sql:'EXISTS(SELECT 1 FROM admin_audit WHERE id=? AND action=? AND reason=? AND after_json=?)',
    args:[idFor(anchor,'NOTICE_DISPATCHED'),actionFor('NOTICE_DISPATCHED'),anchor.fingerprint,JSON.stringify({postimageDigest})],
  };
}

export function anchorRawReceipt(db: D1Database, a:AnchorRawIdentity, stage: AnchorRawStage, result: unknown, guard: SqlGuard): D1PreparedStatement {
  return db.prepare(`INSERT INTO admin_audit(id,action,entity_key,reason,before_json,after_json,created_at)
    SELECT ?,?,?,?,NULL,?,${currentInstant} WHERE ${guard.sql} RETURNING id`)
    .bind(idFor(a, stage), actionFor(stage), a.entityId, a.fingerprint, JSON.stringify(result), ...guard.args);
}

const proposedScope = "(p.entity_id=? OR instr(p.entity_id,?||'|')=1)";
export function anchorRawGuard(a: HistoricalAnchor, revision: number,
  attempt?: AnchorRawAttempt, stage?: 'write' | 'verify'): SqlGuard {
  const r = a.row, book = r.spreadsheet_id, entity = r.entity_id;
  const own = stage ? ' AND NOT(p.spreadsheet_id=? AND p.entity_id=? AND p.projection=\'EXPENSE_RAW\' AND p.operation_token=?)' : '';
  const ownArgs = stage && attempt ? [book, entity, attempt.claim] : [];
  const anchor = exactAnchorGuard(r);
  const clauses = [anchor.sql, ...idle,
    'EXISTS(SELECT 1 FROM stable_source_revision WHERE singleton=1 AND revision=?)',
    `NOT EXISTS(SELECT 1 FROM stable_projection_writes p WHERE
      ((p.spreadsheet_id=? AND p.state<>'VERIFIED') OR (p.entity_type='EXPENSE' AND ${proposedScope} AND NOT(p.spreadsheet_id=? AND p.entity_id=? AND p.projection='DAILY')))${own})`,
    `NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes p WHERE
      (p.spreadsheet_id=? AND p.state<>'VERIFIED') OR (p.entity_type='EXPENSE' AND ${proposedScope}))`,
    `NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence p WHERE ${proposedScope}${own})`,
    "NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations m WHERE (m.entity_id=? OR instr(m.entity_id,?||'|')=1) AND NOT(m.spreadsheet_id=? AND m.sheet_id=? AND m.operation_token=?)"
      + (stage ? ' AND NOT(m.spreadsheet_id=? AND m.sheet_id=? AND m.entity_id=? AND m.operation_token=?)' : '') + ')',
  ];
  const args: SqlArg[] = [...anchor.args, revision, book, entity, entity, book, entity, ...ownArgs,
    book, entity, entity, entity, entity, ...ownArgs, entity, entity, book, r.sheet_id, r.claim_token,
    ...(stage && attempt ? [book, r.raw_sheet_id, entity, attempt.claim] : [])];
  if (!attempt) {
    clauses.push("NOT EXISTS(SELECT 1 FROM stable_workbook_claims)", "NOT EXISTS(SELECT 1 FROM admin_audit WHERE id=?)");
    args.push(idFor(a, 'RESERVED'));
  } else {
    clauses.push(`EXISTS(SELECT 1 FROM stable_workbook_claims WHERE spreadsheet_id=? AND operation_token=?
       AND phase=? AND ${stage === 'verify' ? "state IN ('HELD','REVIEW')" : "state='HELD'"}
       ${stage ? 'AND notice_stamp IS NOT NULL AND notice_identity IS NOT NULL' : ''})`,
      "EXISTS(SELECT 1 FROM admin_audit WHERE id=? AND action=? AND reason=? AND after_json=?)");
    args.push(book, attempt.claim, anchorRawClaimPhase, idFor(a, 'RESERVED'), actionFor('RESERVED'), a.fingerprint, JSON.stringify(attempt));
  }
  if (attempt && stage !== 'verify') {
    clauses.push("NOT EXISTS(SELECT 1 FROM admin_audit WHERE id IN (?,?))");
    args.push(idFor(a,'DISPATCHED'),idFor(a,'ABORTING'));
  }
  if (stage === 'verify') {
    clauses.push("EXISTS(SELECT 1 FROM admin_audit WHERE id=? AND action=? AND reason=?)");
    args.push(idFor(a, 'DISPATCHED'), actionFor('DISPATCHED'), a.fingerprint);
  }
  return {sql:balancedSqlAnd(clauses), args};
}

export async function anchorRawGuardHeld(db: D1Database, guard: SqlGuard): Promise<boolean> {
  return (await db.prepare(`SELECT 1 ok WHERE ${guard.sql}`).bind(...guard.args).first<{ok:number}>())?.ok === 1;
}

export function assertOneAnchorRawChange(db: D1Database): D1PreparedStatement {
  return db.prepare("SELECT CASE WHEN changes()=1 THEN 1 ELSE json_extract('invalid historical RAW change','$') END");
}

export function prepareAnchorRawDispatch(env:Env,authority:AnchorRawAuthority,dispatch:AnchorRawDispatch):D1PreparedStatement {
  const {anchor,attempt,revision} = authority, r = anchor.row, db = env.DB;
  const base = anchorRawGuard(anchor, revision, attempt, 'write');
  const guard = {sql: `${base.sql} AND EXISTS(SELECT 1 FROM continuous_ledger_write_evidence l
    JOIN stable_projection_writes p ON p.spreadsheet_id=l.spreadsheet_id AND p.entity_type='EXPENSE' AND p.entity_id=l.entity_id
      AND p.projection=l.projection AND p.sheet_id=l.sheet_id AND p.sheet_name=l.sheet_name AND p.source_version=l.source_version
      AND p.operation_token=l.operation_token AND p.source_digest=? AND p.state='IN_FLIGHT'
    WHERE l.spreadsheet_id=? AND l.entity_id=? AND l.operation_token=? AND l.sheet_id=? AND l.sheet_name=?
      AND l.projection='EXPENSE_RAW' AND l.operation_kind='CONFIRM' AND l.source_version=1 AND l.write_mode='REPLACE'
      AND l.marker=? AND l.payload_digest=? AND l.before_digest=? AND l.target_row=?)`,
    args: [...base.args,r.source_digest,r.spreadsheet_id,r.entity_id,attempt.claim,r.raw_sheet_id,r.raw_sheet_name,
      dispatch.marker,dispatch.payloadDigest,dispatch.beforeDigest,dispatch.row]};
  return anchorRawReceipt(db,anchor,'DISPATCHED',dispatch,guard);
}

// No provider RAW POST can follow this CAS. Its one-shot receipt, marker and
// journal would have been inserted atomically in the same durable batch.
export function anchorRawAbortGuard(a:AnchorRawIdentity,attempt:AnchorRawAttempt,opening=false):SqlGuard {
  const {book}=a, {claim}=attempt;
  const clauses=[
    ...idle,
    "EXISTS(SELECT 1 FROM admin_audit WHERE id=? AND action=? AND after_json=?)",
    `EXISTS(SELECT 1 FROM stable_workbook_claims WHERE spreadsheet_id=? AND operation_token=? AND phase=?
      AND ${opening ? "(state='REVIEW' OR created_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now','-4 minutes'))" : "state IN ('HELD','REVIEW')"})`,
    "NOT EXISTS(SELECT 1 FROM admin_audit WHERE id IN (?,?))",
    "NOT EXISTS(SELECT 1 FROM stable_projection_writes WHERE spreadsheet_id=? AND operation_token=?)",
    "NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence WHERE spreadsheet_id=? AND operation_token=?)",
    "NOT EXISTS(SELECT 1 FROM atomic_daily_marker_reservations WHERE spreadsheet_id=? AND operation_token=?)",
  ];
  const args:SqlArg[]=[idFor(a,'RESERVED'),actionFor('RESERVED'),JSON.stringify(attempt),book,claim,anchorRawClaimPhase,
    idFor(a,'DISPATCHED'),idFor(a,'ABORTED'),book,claim,book,claim,book,claim];
  if(!opening){
    clauses.push('EXISTS(SELECT 1 FROM admin_audit WHERE id=? AND action=?)');
    args.push(idFor(a,'ABORTING'),actionFor('ABORTING'));
  }
  return {sql:balancedSqlAnd(clauses),args};
}

export function anchorRawPauseDrainGuard(anchor:AnchorRawIdentity):SqlGuard {
  // Google may finish a timed-out request server-side. An unchanged notice
  // only proves absence after the prior dispatch has had time to settle.
  const cutoff=new Date(Date.now()-240_000).toISOString();
  return {
    sql:"EXISTS(SELECT 1 FROM admin_audit WHERE id=? AND action=? AND reason=? AND julianday(created_at)<=julianday(?))",
    args:[idFor(anchor,'PAUSE_DISPATCHED'),actionFor('PAUSE_DISPATCHED'),anchor.fingerprint,cutoff],
  };
}
