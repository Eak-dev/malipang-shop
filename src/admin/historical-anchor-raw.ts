import type {Env} from '../types';
import {authenticateCarrierLedgerSnapshot} from '../sheets/atomic-expense-ledger-auth';
import {writeHistoricalAnchorRawUnderClaim} from '../sheets/atomic-expense-ledger-writer';
import {assertContinuousDailyActivated} from '../sheets/continuous-daily-route';
import {matchesCommittedLedgerMutation} from '../sheets/continuous-ledger-write-evidence';
import type {ContinuousReportReadPolicy} from '../sheets/continuous-report-health';
import {proveHistoricalAnchorRaw} from '../sheets/historical-anchor-raw-proof';
import {ReviewRequestBudget} from '../sheets/review-request-budget';
import {beginStableNotice, endStableNotice, readStableNoticePostimage, stableNoticeReady} from '../sheets/stable-edit-notice';
import {prepareStableExpensePreimage, stableExpensePreimageDigest} from '../sheets/stable-expense-preimage';
import {readVerifiedExpenseNeighbor, type StableExpenseSource} from '../sheets/stable-expense-source';
import {preparePacedWorkbookReservation, stablePacingValid} from '../sheets/stable-sheet-pacing';
import {dailyIncidentScope} from './exact-daily-settlement';
import {
  anchorRawAbortGuard, anchorRawClaimPhase, anchorRawDigest, anchorRawGuard, anchorRawGuardHeld, anchorRawHash, anchorRawPauseDrainGuard, anchorRawReadyGuard, anchorRawReceipt,
  assertOneAnchorRawChange, readAnchorRawStage, readHistoricalAnchor, readReservedAnchorRaw,
  type AnchorRawAttempt, type AnchorRawDispatch, type AnchorRawIdentity, type AnchorRawStage, type AnchorRawState, type HistoricalAnchor, type SqlGuard,
} from './historical-anchor-raw-state';

export const historicalAnchorRawPath = '/admin/stable-sync/historical-anchor-raw';
const now = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const off = (v: string | undefined) => v === undefined || v === 'false';
type Input = {fingerprint:string} & ({action:'PROBE'} | {action:'MIRROR'|'VERIFY'|'INSPECT';proofDigest:string});
type Outcome = {outcome:AnchorRawStage|'HELD'|'NOT_STARTED'|'RAW_SENT'|'DISPATCH_UNKNOWN'} | {outcome:'READY';proofDigest:string};
const held:Outcome = {outcome:'HELD'};

function parse(body: unknown): Input | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const v = body as Record<string,unknown>, n = Object.keys(v).length;
  if (typeof v.fingerprint !== 'string' || !anchorRawHash.test(v.fingerprint) ||
      v.externalWritersFenced !== true || v.ownerSupervising !== true) return null;
  if (v.action === 'PROBE' && n === 4) return {action:v.action,fingerprint:v.fingerprint};
  if ((v.action === 'MIRROR' || v.action === 'VERIFY' || v.action === 'INSPECT') && n === 5 &&
      typeof v.proofDigest === 'string' && anchorRawHash.test(v.proofDigest)) {
    return {action:v.action,fingerprint:v.fingerprint,proofDigest:v.proofDigest};
  }
  return null;
}

function anchorRawProfile(env: Env, version: string, fingerprint:string): boolean {
  const e = env as Env & {
    CONTINUOUS_CUTOVER_OPERATOR_ENABLED?:string; CONTINUOUS_CANARY_OPERATOR_ENABLED?:string;
    CONTINUOUS_VIEWS_INCIDENT_RECOVERY_ENABLED?:string; CONTINUOUS_CUTOVER_PREWRITE_REVIEW_ENABLED?:string;
  };
  return !!version && e.CF_VERSION_METADATA?.id === version && e.ISSUE296_HISTORICAL_ANCHOR_RAW_SHA256 === fingerprint &&
    e.APP_ENV === 'production' && e.RUNTIME_MODE === 'production' && !!e.GOOGLE_SPREADSHEET_ID &&
    e.STABLE_REDRIVE_HOLD_ENABLED === 'true' && e.STABLE_RECOVERY_GATE_ENABLED === 'true' && stablePacingValid(e) &&
    e.STABLE_CANCELLATION_PREIMAGE_ENABLED === 'true' && e.SHEETS_SYNC_ENABLED === 'true' &&
    e.CONTINUOUS_DAILY_ENABLED === 'true' && e.MONTHLY_REPORT_OPERATOR_ENABLED === 'false' &&
    [e.CONTINUOUS_NORMAL_EXPENSE_RECOVERY_ENABLED,e.CONTINUOUS_NORMAL_QUEUE_PILOT_ENABLED,e.CONTINUOUS_PUBLICATION_ENABLED,
     e.CONTINUOUS_NORMAL_NOTICE_HANDOFF_ENABLED,e.CONTINUOUS_REVIEW_CLOSE_ENABLED,e.CONTINUOUS_NOTICE_DISPATCH_ENABLED,
     e.CONTINUOUS_CANARY_OPERATOR_ENABLED,e.CONTINUOUS_PROVIDER_CANARY_ENABLED,e.CANARY_UNWRITTEN_RECOVERY_ENABLED,
     e.UNWRITTEN_EXPENSE_AUTO_CANCEL_ENABLED,e.CONTINUOUS_REVOKE_REVIEW_CLOSE_ENABLED,e.CONTINUOUS_REVOKE_REVIEW_RUNNER_ENABLED,
     e.CONTINUOUS_CUTOVER_OPERATOR_ENABLED,e.CONTINUOUS_CUTOVER_PREWRITE_REVIEW_ENABLED,e.CONTINUOUS_VIEWS_INCIDENT_RECOVERY_ENABLED,
     e.SERIAL_ATTESTED_HANDOFF_ENABLED,e.EXACT_DAILY_SETTLEMENT_ENABLED].every(off) &&
    !e.SERIAL_HELD_RAW_RECOVERY_SHA256 && !e.PRE_CUTOVER_UNDO_RECOVERY_SHA256;
}

async function batch(db:D1Database, statements:D1PreparedStatement[]) {
  const results = await db.batch(statements);
  if (results.length !== statements.length || results.some(r => !r.success)) throw Error('ANCHOR_RAW_BATCH_UNKNOWN');
}

async function reserve(env:Env, anchor:HistoricalAnchor, attempt:AnchorRawAttempt, revision:number):Promise<void> {
  const db = env.DB, book = anchor.row.spreadsheet_id;
  const guard = anchorRawGuard(anchor, revision);
  const [initPacing,reservePacing] = preparePacedWorkbookReservation(env,attempt.claim);
  await batch(db,[
    anchorRawReceipt(db,anchor,'RESERVED',attempt,guard),
    db.prepare(`INSERT INTO stable_workbook_claims(spreadsheet_id,operation_token,state,phase,created_at,updated_at)
      SELECT ?,?,'HELD',?,${now},${now} WHERE changes()=1`).bind(book,attempt.claim,anchorRawClaimPhase),
    assertOneAnchorRawChange(db),
    initPacing,reservePacing,assertOneAnchorRawChange(db),
  ]);
}

type RawEvidence = {state:'IN_FLIGHT'|'VERIFIED';before_rows:number};
async function readRawEvidence(db:D1Database, anchor:HistoricalAnchor, attempt:AnchorRawAttempt, dispatch:AnchorRawDispatch):Promise<RawEvidence|null> {
  const r = anchor.row;
  return db.prepare(`SELECT p.state,l.before_rows FROM continuous_ledger_write_evidence l
    JOIN stable_projection_writes p ON p.spreadsheet_id=l.spreadsheet_id AND p.entity_type='EXPENSE' AND p.entity_id=l.entity_id
      AND p.projection=l.projection AND p.sheet_id=l.sheet_id AND p.sheet_name=l.sheet_name AND p.source_version=l.source_version
      AND p.operation_token=l.operation_token AND p.source_digest=? AND p.state IN ('IN_FLIGHT','VERIFIED')
    JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=l.spreadsheet_id AND m.sheet_id=l.sheet_id
      AND m.entity_id=l.entity_id AND m.source_version=l.source_version AND m.operation_token=l.operation_token
    WHERE l.spreadsheet_id=? AND l.entity_id=? AND l.operation_token=? AND l.sheet_id=? AND l.sheet_name=?
      AND l.projection='EXPENSE_RAW' AND l.operation_kind='CONFIRM' AND l.source_version=1 AND l.write_mode='REPLACE'
      AND l.marker=? AND l.payload_digest=? AND l.before_digest=? AND l.target_row=?
      AND substr(m.marker,1,length('MPL1_EMPTY_'||l.target_row||'_'))='MPL1_EMPTY_'||l.target_row||'_' `)
    .bind(r.source_digest,r.spreadsheet_id,r.entity_id,attempt.claim,r.raw_sheet_id,r.raw_sheet_name,
      dispatch.marker,dispatch.payloadDigest,dispatch.beforeDigest,dispatch.row).first<RawEvidence>();
}

async function completeNotice(env:Env, anchor:AnchorRawIdentity, state:AnchorRawState,
  guard:SqlGuard, policy:ContinuousReportReadPolicy, valid:()=>boolean):Promise<string|null> {
  const db=env.DB, {book}=anchor, {attempt,noticeDigest}=state, {claim}=attempt;
  if(noticeDigest){
    // A missing or changed postimage cannot authorize another notice.
    return await readStableNoticePostimage(env,policy.budget)===noticeDigest&&valid()?noticeDigest:null;
  }
  const resume=await db.prepare(`UPDATE stable_workbook_claims SET state='HELD',review_reason=NULL,updated_at=${now}
    WHERE spreadsheet_id=? AND operation_token=? AND phase=? AND ${guard.sql} RETURNING operation_token`)
    .bind(book,claim,anchorRawClaimPhase,...guard.args).first<{operation_token:string}>();
  if(!valid()||resume?.operation_token!==claim)return null;
  let intended:string|undefined;
  const observed=await endStableNotice(env,claim,true,undefined,undefined,true,async postimageDigest=>{
    if(!valid()||!(await anchorRawReceipt(db,anchor,'NOTICE_DISPATCHED',{postimageDigest},guard).first<{id:string}>())?.id||!valid()){
      throw Error('ANCHOR_RAW_READY_DISPATCH_UNVERIFIED');
    }
    intended=postimageDigest;
  },policy.budget);
  return valid()&&intended&&observed?.postimageDigest===intended?intended:null;
}

async function releaseClaim(db:D1Database, anchor:AnchorRawIdentity, attempt:AnchorRawAttempt,
  guard:SqlGuard, stage:'VERIFIED'|'ABORTED', receipt:unknown):Promise<void> {
  await batch(db,[
    anchorRawReceipt(db,anchor,stage,receipt,guard),
    db.prepare(`DELETE FROM stable_workbook_claims WHERE spreadsheet_id=? AND operation_token=?
      AND phase=? AND changes()=1`).bind(anchor.book,attempt.claim,anchorRawClaimPhase),
    assertOneAnchorRawChange(db),
  ]);
}

function releasedNoticeGuard(anchor:AnchorRawIdentity, guard:SqlGuard, postimageDigest:string):SqlGuard {
  const ready=anchorRawReadyGuard(anchor,postimageDigest);
  return {sql:`${guard.sql} AND ${ready.sql}`,args:[...guard.args,...ready.args]};
}

// This operation can only restore the existing notice and release its own
// claim. It never becomes raw authority, even if the former preimage returns.
async function abortBeforeRaw(env:Env,anchor:AnchorRawIdentity,state:AnchorRawState,policy:ContinuousReportReadPolicy,
  valid:()=>boolean):Promise<Outcome> {
  const db=env.DB,{book}=anchor,{attempt,pause,noticeDigest}=state,{claim}=attempt;
  if(!state.aborting){
    const gate=anchorRawAbortGuard(anchor,attempt,true);
    if(!valid()||!(await anchorRawReceipt(db,anchor,'ABORTING',{},gate).first<{id:string}>())?.id)return held;
  }
  const guard=anchorRawAbortGuard(anchor,attempt);
  if(!valid()||!await anchorRawGuardHeld(db,guard))return held;

  let ready:string|null=null,releaseGuard=guard;
  if(noticeDigest){
    ready=await completeNotice(env,anchor,state,guard,policy,valid);
    if(!ready)return held;
  }else if(pause){
    const actual=await readStableNoticePostimage(env,policy.budget);
    if(!valid())return held;
    if(actual===pause.postimageDigest){
      const attached=await db.prepare(`UPDATE stable_workbook_claims SET notice_stamp=?,notice_identity=?,updated_at=${now}
        WHERE spreadsheet_id=? AND operation_token=? AND phase=? AND
          (notice_stamp IS NULL AND notice_identity IS NULL OR notice_stamp=? AND notice_identity=?) AND ${guard.sql}
        RETURNING operation_token`).bind(pause.stamp,pause.identity,book,claim,anchorRawClaimPhase,
        pause.stamp,pause.identity,...guard.args).first<{operation_token:string}>();
      if(!valid()||attached?.operation_token!==claim)return held;
      ready=await completeNotice(env,anchor,state,guard,policy,valid);
      if(!ready)return held;
    }else{
      if(actual!==pause.beforeDigest)return held;
      const drained=anchorRawPauseDrainGuard(anchor);
      releaseGuard={sql:`${guard.sql} AND ${drained.sql}`,args:[...guard.args,...drained.args]};
      if(!await anchorRawGuardHeld(db,releaseGuard))return held;
    }
  }else if(!await stableNoticeReady(env,policy.budget))return held;

  if(!valid())return held;
  await releaseClaim(db,anchor,attempt,ready?releasedNoticeGuard(anchor,releaseGuard,ready):releaseGuard,'ABORTED',{noticeDigest:ready});
  return {outcome:'ABORTED'};
}

async function verifyRaw(env:Env, anchor:HistoricalAnchor, state:AnchorRawState,
  source:StableExpenseSource, policy:ContinuousReportReadPolicy, valid:()=>boolean):Promise<Outcome> {
  const {attempt,dispatch,rawPreimage} = state;
  if (!dispatch) return held;
  const db = env.DB, r = anchor.row, book = r.spreadsheet_id, id = r.entity_id, claim = attempt.claim;
  const guard = anchorRawGuard(anchor,source.revision,attempt,'verify');
  const readEvidence = () => readRawEvidence(db,anchor,attempt,dispatch);
  const evidence = await readEvidence();
  if (!evidence || !valid() || !await anchorRawGuardHeld(db,guard)) return held;

  const proof = await proveHistoricalAnchorRaw(env,anchor,source,{...policy,postWriteRead:true},dispatch.marker);
  const row = proof.raw.formula[dispatch.row-1] ?? [], payload = row[25];
  if (proof.rawRow !== dispatch.row || proof.rawGrid.rowCount !== evidence.before_rows || typeof payload !== 'string' ||
      !await matchesCommittedLedgerMutation(proof.raw,{sheetId:r.raw_sheet_id,row:dispatch.row,beforeRows:evidence.before_rows,
        projection:'EXPENSE_RAW',kind:'CONFIRM',mode:'REPLACE'},payload,dispatch.beforeDigest,dispatch.payloadDigest)) return held;
  await authenticateCarrierLedgerSnapshot(env,proof.raw,evidence.before_rows,'EXPENSE_RAW',r.raw_sheet_name,r.raw_sheet_id,
    {entityId:id,version:1,claim,payload,kind:'CONFIRMED'});
  const preimage = await stableExpensePreimageDigest(row,26);
  if (!valid() || (await readEvidence())?.state !== evidence.state || (rawPreimage !== null && rawPreimage !== preimage)) return held;

  if (evidence.state === 'IN_FLIGHT') {
    const update = db.prepare(`UPDATE stable_projection_writes SET state='VERIFIED',updated_at=${now}
      WHERE spreadsheet_id=? AND entity_type='EXPENSE' AND entity_id=? AND projection='EXPENSE_RAW'
      AND source_version=1 AND source_digest=? AND operation_token=? AND state='IN_FLIGHT' AND ${guard.sql}`)
      .bind(book,id,r.source_digest,claim,...guard.args);
    const preimageStatement = prepareStableExpensePreimage(db,{book,entity:id,projection:'EXPENSE_RAW',sheetId:r.raw_sheet_id,
      sheetName:r.raw_sheet_name,version:1,sourceDigest:r.source_digest,width:26},preimage);
    await batch(db,[update,preimageStatement,
      anchorRawReceipt(db,anchor,'RAW_VERIFIED',{preimage,providerDigest:proof.digest},{sql:'changes()=1',args:[]}),assertOneAnchorRawChange(db)]);
  } else if (!rawPreimage) return held;
  if (!valid()) return held;

  const readyGuard={
    sql:`${guard.sql} AND EXISTS(SELECT 1 FROM stable_expense_projection_preimages
      WHERE spreadsheet_id=? AND entity_type='EXPENSE' AND entity_id=? AND projection='EXPENSE_RAW' AND preimage_digest=?)`,
    args:[...guard.args,book,id,preimage],
  };
  const confirmedNotice=await completeNotice(env,anchor,state,readyGuard,policy,valid);
  if(!confirmedNotice||!valid())return held;
  await releaseClaim(db,anchor,attempt,releasedNoticeGuard(anchor,readyGuard,confirmedNotice),'VERIFIED',{
    preimage,providerDigest:proof.digest,noticeDigest:confirmedNotice,rows:{daily:1,raw:1,combinedRaw:1,detail:0,clean:1}
  });
  return {outcome:'VERIFIED'};
}

async function retainClaim(db:D1Database,book:string,claim:string):Promise<void> {
  await db.prepare(`UPDATE stable_workbook_claims SET state='REVIEW',review_reason='HISTORICAL_ANCHOR_RAW_UNCERTAIN',updated_at=${now}
    WHERE spreadsheet_id=? AND operation_token=? AND state='HELD' AND phase=?`)
    .bind(book,claim,anchorRawClaimPhase).run().catch(()=>{});
}

export async function operateHistoricalAnchorRaw(env:Env,body:unknown,version:string):Promise<Outcome> {
  const input = parse(body), db = env.DB, book = env.GOOGLE_SPREADSHEET_ID;
  if (!input || !book) return held;
  const pin = input.fingerprint, deadline = Date.now()+210_000;
  const scope = () => JSON.stringify([dailyIncidentScope(env), env.STABLE_SHEETS_READ_BUDGET_PER_MINUTE]);
  const initial = scope();
  const valid = () => env.DB === db && Date.now() < deadline && scope() === initial && anchorRawProfile(env,version,pin);
  if (!valid()) return held;

  let claimed:string|undefined, observedDispatch:()=>Promise<boolean> = async()=>false;
  try {
    const budget = new ReviewRequestBudget(40,'invocation');
    const policy = {kind:'continuous-expense',exactRanges:true,budget} as const;
    let state:AnchorRawState|null=null;
    if(input.action==='INSPECT'||input.action==='VERIFY'){
      const reserved=await readReservedAnchorRaw(env,pin);
      if(!valid())return held;
      if(reserved)state=await readAnchorRawStage(db,reserved,version,input.proofDigest);
      if(!valid())return held;
      if(input.action==='INSPECT')return {outcome:state?.stage??'NOT_STARTED'};
      if(!state||!reserved)return held;
      if(state.stage==='ABORTED'||state.stage==='VERIFIED')return {outcome:state.stage};
      if(!state.dispatch)return await abortBeforeRaw(env,reserved,state,policy,valid);
    }
    const anchor = await readHistoricalAnchor(env,pin);
    if (!anchor || !valid() || !await assertContinuousDailyActivated(env) || !valid()) return held;
    if(input.action==='MIRROR'){
      const current=await readAnchorRawStage(db,anchor,version,input.proofDigest);
      if(current)return {outcome:current.stage};
    }
    const source = await readVerifiedExpenseNeighbor(env,anchor.job,anchor.row.source_digest);
    if (!source || !valid()) return held;
    if (input.action === 'VERIFY') return state ? await verifyRaw(env,anchor,state,source,policy,valid) : held;
    const guard = anchorRawGuard(anchor,source.revision);
    const observe = () => proveHistoricalAnchorRaw(env,anchor,source,policy);
    const observationDigest=(d:string)=>anchorRawDigest([
      'issue296-historical-anchor-raw-proof-v1',pin,version,anchor.row.job_updated,source.digest,d
    ]);
    if (!await anchorRawGuardHeld(db,guard) || !await stableNoticeReady(env,policy.budget) || !valid()) return held;
    const baseline = await observe(), proofDigest = await observationDigest(baseline.digest);
    if (!valid() || !await anchorRawGuardHeld(db,guard) || !valid()) return held;
    if (input.action === 'PROBE') return {outcome:'READY',proofDigest};
    if (proofDigest !== input.proofDigest) return held;

    const attempt = {claim:crypto.randomUUID(),version,proofDigest};
    claimed = attempt.claim;
    observedDispatch = async () => !!(await readAnchorRawStage(db,anchor,version,proofDigest))?.dispatch;
    await reserve(env,anchor,attempt,source.revision);
    await beginStableNotice(env,attempt.claim,undefined,undefined,true,budget,false,async observation=>{
      const pauseGuard=anchorRawGuard(anchor,source.revision,attempt);
      if(!valid()||!(await anchorRawReceipt(db,anchor,'PAUSE_DISPATCHED',observation,pauseGuard).first<{id:string}>())?.id||!valid()){
        throw Error('ANCHOR_RAW_PAUSE_UNVERIFIED');
      }
    });
    if (!valid()) throw Error('ANCHOR_RAW_CONFIG_CHANGED');
    await writeHistoricalAnchorRawUnderClaim(env,source,{anchor,attempt,revision:source.revision},baseline,async()=>{
      const current=await observe();
      if(await observationDigest(current.digest)!==proofDigest||!valid()){
        throw Error('ANCHOR_RAW_PROVIDER_DRIFT');
      }
    },valid,budget);
    if (!valid()) throw Error('ANCHOR_RAW_POST_UNVERIFIED');
    return {outcome:'RAW_SENT'};
  } catch {
    if (claimed) await retainClaim(db,book,claimed);
    return await observedDispatch().catch(()=>false) ? {outcome:'DISPATCH_UNKNOWN'} : held;
  }
}
