import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { batchUpdateSpreadsheetWithReply } from './client';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { createGoogleOAuthLease } from './google-auth';
import { InvocationBindingBudget } from './invocation-binding-budget';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { loadCFinalAdmissionOrigin, releaseCFinalAdmissionDigest, type ReleaseCFinalAdmissionSelection } from './release-c-final-admission';
import { readReleaseCFinalManifest } from './release-c-final-manifest';
import { proveScopedFinalProvider } from './release-final-postimage';
import { ReviewRequestBudget } from './review-request-budget';
import { stableNoticeCompareAndSwapRequests, stableNoticeTimestamp } from './stable-edit-notice';
import { planStableExpenseProjections } from './stable-expense-projection-plan';
import { readReleaseCFinalNoticeSource } from './stable-expense-source';

type Phase='PAUSE'|'READY';
type Mode='DISPATCH'|'OBSERVE';
type NoticeEnv=Env&{ISSUE348_ROUND_C_FINAL_NOTICE_ENABLED?:string};
export type ReleaseCFinalNoticeSelection={
  roundId:string;cJobId:string;admissionToken:string;admissionDigest:string;operationToken:string;leaseToken:string;
  phase:Phase;grantDigest:string;externalFenceDigest:string;
};
type Selection=ReleaseCFinalNoticeSelection;
type Scope=Parameters<typeof readReleaseCFinalManifest>[1]&{
  c_epoch_id:string;origin_notice_identity:string;notice_style_digest:string;pause_stamp:string;notice_sheet_id:number;notice_sheet_name:string;
  previous_status:string;previous_stamp:string;next_status:string;observer_attempt_token:string|null;
  provider_digest:string;manifest_digest:string;scope_witness:string;
  posting_month:string;lease_until:string;grant_expires:string;
};
type Attempt={
  attempt_token:string;grant_digest:string;previous_status:string;previous_stamp:string;
  next_status:string;next_stamp:string;request_body:string;request_digest:string;dispatch_token:string|null;
};
type Receipt=Omit<Attempt,'grant_digest'>&{
  observation_token:string;observation_digest:string;manifest_digest:string;provider_digest:string;scope_witness:string;verified_at:string;
  origin_grant_digest:string;worker_version:string;reader_digest:string;
};

const reconcile={outcome:'RECONCILE'} as const;
const digest=/^[a-f0-9]{64}$/;
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const hash=(value:string)=>sha256Hex(new TextEncoder().encode(value).buffer);
const historyKey=`r.spreadsheet_id=? AND r.round_id=? AND r.c_job_id=? AND r.admission_token=? AND r.admission_digest=?
  AND r.operation_token=? AND r.lease_token=? AND r.phase=? AND r.observation_grant_digest=? AND r.external_fence_digest=?`;
const authority=`FROM serial_pilot_release_c_final_notice_authority p WHERE p.spreadsheet_id=? AND p.c_expense_id=? AND p.c_trace_id=?
  AND p.notice_sheet_name=? AND p.daily_sheet_id=? AND p.daily_sheet_name=? AND p.raw_sheet_id=? AND p.raw_sheet_name=?
  AND p.detail_sheet_id=? AND p.detail_sheet_name=? AND p.round_id=? AND p.c_job_id=? AND p.admission_token=? AND p.admission_digest=?
  AND p.operation_token=? AND p.lease_token=? AND p.phase=? AND p.notice_grant_digest=? AND p.external_fence_digest=?
  AND p.worker_version=? AND p.reader_digest=? AND p.mode=?`;
const witness=`AND p.scope_witness=? AND p.manifest_digest=? AND p.provider_digest=?
  AND p.previous_status=? AND p.previous_stamp=? AND p.next_status=?`;
const original=`EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_attempts a WHERE a.round_id=p.round_id AND a.phase=p.phase
  AND a.attempt_token=? AND a.request_digest=? AND a.previous_status=p.previous_status AND a.previous_stamp=p.previous_stamp
  AND a.next_status=p.next_status AND (p.mode='OBSERVE' OR a.grant_digest=p.notice_grant_digest))`;
const spent=`EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_spends s
  WHERE s.attempt_token=? AND s.dispatch_token=? AND s.request_digest=?)`;

function selectionKey(request:Selection){
  const {roundId,cJobId,admissionToken,admissionDigest,operationToken,leaseToken,phase,grantDigest,externalFenceDigest}=request;
  if(![roundId,admissionToken,operationToken,leaseToken].every(id=>pilotUuid.test(id))||!isPilotJobId(cJobId,false)||
    (phase!=='PAUSE'&&phase!=='READY')||![admissionDigest,grantDigest,externalFenceDigest].every(id=>digest.test(id)))return null;
  return [roundId,cJobId,admissionToken,admissionDigest,operationToken,leaseToken,phase,grantDigest,externalFenceDigest] as const;
}

export function releaseCFinalNoticeReaderDigest(email:string,phase:Phase,mode:Mode){
  return hash(JSON.stringify(['MP348_RELEASE_C_FINAL_NOTICE_READER_V1',phase,mode,email]));
}

export function releaseCFinalNoticeRequestDigest(book:string,key:NonNullable<ReturnType<typeof selectionKey>>,attempt:string,grant:string,body:string){
  return hash(JSON.stringify(['MP348_RELEASE_C_FINAL_NOTICE_REQUEST_V1',book,...key.slice(0,7),attempt,grant,body]));
}

export function releaseCFinalNoticeObservationDigest(book:string,key:NonNullable<ReturnType<typeof selectionKey>>,scope:Pick<Scope,'scope_witness'|'manifest_digest'|'provider_digest'>,
  attempt:Pick<Attempt,'attempt_token'|'dispatch_token'|'request_digest'|'next_status'|'next_stamp'>,worker:string,reader:string,token:string){
  return hash(JSON.stringify(['MP348_RELEASE_C_FINAL_NOTICE_OBSERVATION_V1',book,...key,scope.scope_witness,
    scope.manifest_digest,scope.provider_digest,attempt.attempt_token,attempt.dispatch_token,attempt.request_digest,
    attempt.next_status,attempt.next_stamp,worker,reader,token]));
}

function receipt(phase:Phase,record:Receipt){
  return {outcome:'C_FINAL_NOTICE_OBSERVED',phase,observationDigest:record.observation_digest,verifiedAt:record.verified_at} as const;
}

async function readExactReceipt(db:D1Database,book:string,key:NonNullable<ReturnType<typeof selectionKey>>){
  const applied=key[6]==='READY'?`AND EXISTS(SELECT 1 FROM serial_pilot_release_c_final_close_integrity)
    AND EXISTS(SELECT 1 FROM serial_pilot_release_c_final_closed done
      WHERE done.round_id=r.round_id AND done.operation_token=r.operation_token AND done.observation_token=r.observation_token)`:'';
  const record=await db.prepare(`SELECT r.*,a.grant_digest AS origin_grant_digest FROM serial_pilot_release_c_final_notice_receipts r
    JOIN serial_pilot_release_c_final_notice_attempts a ON a.attempt_token=r.attempt_token WHERE ${historyKey}
      AND EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_integrity) ${applied}`).bind(book,...key).first<Receipt>();
  return record&&pilotUuid.test(record.observation_token)&&pilotUuid.test(record.worker_version)&&digest.test(record.reader_digest)&&
    await releaseCFinalNoticeRequestDigest(book,key,record.attempt_token,record.origin_grant_digest,record.request_body)===record.request_digest&&
    await releaseCFinalNoticeObservationDigest(book,key,record,record,record.worker_version,record.reader_digest,record.observation_token)===record.observation_digest
    ?record:null;
}

const productionScope=(env:Env)=>env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
type Parent=Pick<Selection,'roundId'|'cJobId'|'admissionToken'|'admissionDigest'|'operationToken'|'leaseToken'|'externalFenceDigest'|'phase'>;

/** The original 0116 admission owns both phases and the same workbook fence. */
export async function loadCFinalNoticeOrigin(db:D1Database,book:string,request:Parent,live:boolean){
  const a=await db.prepare(`SELECT a.admission_token,a.scope_witness,a.manifest_digest,a.provider_digest,
    a.projection_manifest,g.predecessor,g.cursor_digest,g.plan_digest,g.receipt_digest,g.grant_digest
    FROM serial_pilot_release_c_final_admissions a
    JOIN serial_pilot_release_c_final_admission_grants g ON g.round_id=a.round_id AND g.grant_digest=a.grant_digest
    WHERE g.spreadsheet_id=? AND g.round_id=? AND g.c_job_id=? AND g.operation_token=? AND g.lease_token=?
      AND a.admission_token=? AND a.admission_digest=? AND g.external_fence_digest=?
      AND g.approved_at<=a.recorded_at AND a.recorded_at<g.expires_at AND (g.revoked_at IS NULL OR a.recorded_at<=g.revoked_at)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_c_final_admission_integrity)`)
    .bind(book,request.roundId,request.cJobId,request.operationToken,request.leaseToken,request.admissionToken,
      request.admissionDigest,request.externalFenceDigest).first<{admission_token:string;scope_witness:string;
        provider_digest:string;manifest_digest:string;projection_manifest:string;predecessor:ReleaseCFinalAdmissionSelection['predecessor'];
        cursor_digest:string;plan_digest:string;receipt_digest:string;grant_digest:string}>();
  if(!a||!digest.test(a.grant_digest)||!digest.test(a.manifest_digest)||!digest.test(a.provider_digest)||
    typeof a.projection_manifest!=='string'||await hash(a.projection_manifest)!==a.manifest_digest)return null;
  const key=[request.roundId,request.cJobId,a.predecessor,a.cursor_digest,a.plan_digest,a.receipt_digest,
    request.operationToken,request.leaseToken,a.grant_digest,request.externalFenceDigest] as const;
  if(await releaseCFinalAdmissionDigest(book,key,a)!==request.admissionDigest)return null;
  const prior=await loadCFinalAdmissionOrigin(db,book,{...request,predecessor:a.predecessor,cursorDigest:a.cursor_digest,
    planDigest:a.plan_digest,receiptDigest:a.receipt_digest,grantDigest:a.grant_digest},live);
  if(!prior)return null;
  const retiredNotice=request.phase==='READY'?`
    AND EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_receipts paused
      JOIN serial_pilot_release_c_final_notice_attempts attempt ON attempt.round_id=paused.round_id
        AND attempt.phase=paused.phase AND attempt.attempt_token=paused.attempt_token
      JOIN serial_pilot_release_c_final_notice_spends spend ON spend.attempt_token=attempt.attempt_token
        AND spend.dispatch_token=paused.dispatch_token AND spend.request_digest=paused.request_digest
      JOIN serial_pilot_release_c_final_notice_grants sender ON sender.grant_digest=attempt.grant_digest
        AND sender.phase='PAUSE' AND sender.mode='DISPATCH' AND sender.external_fence_digest=paused.external_fence_digest
        AND sender.admission_token=paused.admission_token AND sender.admission_digest=paused.admission_digest
        AND sender.round_id=paused.round_id AND sender.approved_at<=attempt.prepared_at AND spend.started_at<sender.expires_at
        AND (sender.revoked_at IS NULL OR spend.started_at<=sender.revoked_at)
      WHERE paused.round_id=a.round_id AND paused.phase='PAUSE' AND paused.admission_token=a.admission_token
        AND paused.admission_digest=a.admission_digest AND paused.external_fence_digest=g.external_fence_digest
        AND a.recorded_at<=attempt.prepared_at AND spend.started_at<=paused.verified_at
        AND EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_integrity)
        ${live?`AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_grants active WHERE active.round_id=paused.round_id
          AND active.phase='PAUSE' AND active.revoked_at IS NULL AND active.expires_at>${now})`:''})`:'';
  // The longest recurring DETAIL chain already consumes most of the 100
  // D1 bindings. Keep the admission identity and grant in one bound tuple.
  const pins=JSON.stringify([request.roundId,request.admissionToken,request.admissionDigest,request.externalFenceDigest,a.grant_digest]);
  const sql=`WITH admitted AS MATERIALIZED (${prior.sql}), admission_pins AS MATERIALIZED (SELECT ? AS tuple)
    SELECT 1 AS ok FROM admitted WHERE EXISTS(SELECT 1 FROM serial_pilot_release_c_final_admissions a
      JOIN serial_pilot_release_c_final_admission_grants g ON g.round_id=a.round_id AND g.grant_digest=a.grant_digest
      CROSS JOIN admission_pins pin
      WHERE a.round_id=json_extract(pin.tuple,'$[0]')
        AND json_array(a.round_id,a.admission_token,a.admission_digest,g.external_fence_digest,g.grant_digest)=pin.tuple
        AND g.approved_at<=a.recorded_at AND a.recorded_at<g.expires_at
        AND (g.revoked_at IS NULL OR a.recorded_at<=g.revoked_at)
        ${live?`AND (g.revoked_at IS NOT NULL OR g.expires_at<=${now})`:''} ${retiredNotice})`;
  return {sql,args:[...prior.args,pins],admission:a};
}

/** Read the exact persisted result with the currently authenticated Worker. */
export async function readReleaseCFinalNotice(env:Env,selection:Selection,servedVersion:string){
  const key=selectionKey(selection),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  const production=productionScope(env);
  const stable=()=>productionScope(env)===production&&env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&
    env.ISSUE348_ROUND_READ_ENABLED==='true';
  if(!key||!book||!pilotUuid.test(servedVersion)||!stable())return reconcile;
  try{
    if(production){
      const origin=await loadCFinalNoticeOrigin(db,book,selection,false);
      if(!origin||(await db.prepare(origin.sql).bind(...origin.args).first<{ok:number}>())?.ok!==1)return reconcile;
    }
    const found=await readExactReceipt(db,book,key);
    return found&&stable()?receipt(key[6],found):reconcile;
  }catch{return reconcile;}
}

/** A dispatch spends once before sending the paired compare-and-swap. A separate
 * observer proves the same immutable grid and the exact resulting pair. */
export async function transitionReleaseCFinalNotice(env:NoticeEnv,job:SheetsSyncJob,selection:Selection,mode:Mode){
  try{
    const request={...selection},key=selectionKey(request),worker=env.CF_VERSION_METADATA?.id,email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    if(!key||!worker||!pilotUuid.test(worker)||!email||!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email)||
      job.kind!=='SHEETS_SYNC'||(mode!=='DISPATCH'&&mode!=='OBSERVE'))return reconcile;
    const profile=captureReleaseBAdoptionProfile(env),bound=await bindReleaseBLeaseScope(env,job);
    if(!profile||!bound)return reconcile;
    const production=productionScope(env);
    const captured=()=>productionScope(env)===production&&bound.stable()&&profile()&&env.CF_VERSION_METADATA?.id===worker&&env.GOOGLE_SERVICE_ACCOUNT_EMAIL===email&&
      env.ISSUE348_ROUND_C_FINAL_NOTICE_ENABLED==='true';
    if(!captured())return reconcile;
    const db=new InvocationBindingBudget({d1:50,queue:1}).wrapD1(bound.db),sheets={...env,DB:db};
    const [book,,,expense,trace,...tabs]=bound.args;
    if(typeof book!=='string')return reconcile;
    const {phase,roundId,operationToken}=request;
    const reader=await releaseCFinalNoticeReaderDigest(email,phase,mode);
    const args=[book,expense,trace,...tabs,...key,worker,reader,mode];
    const origin=production?await loadCFinalNoticeOrigin(db,book,request,true):null;
    if(production&&(!origin||!captured()))return reconcile;
    const ancestry=()=>origin&&db.prepare(origin.sql).bind(...origin.args);
    const valid=async()=>!origin||(await ancestry()?.first<{ok:number}>())?.ok===1;
    if(!await valid()||!captured())return reconcile;
    const guard=()=>origin&&db.prepare(`WITH ancestry AS MATERIALIZED (${origin.sql})
      SELECT CASE WHEN EXISTS(SELECT 1 FROM ancestry) THEN 1 ELSE json_extract('invalid-json','$') END AS ok`).bind(...origin.args);
    const guarded=async<T>(mutation:D1PreparedStatement)=>{
      const check=guard();
      if(!check)return mutation.first<T>();
      const result=await db.batch<T>([check,mutation]);
      return result.length===2&&result.every(row=>row.success)&&result[1]?.results?.length===1?result[1].results[0]:null;
    };
    const recorded=async()=>{
      const found=await readExactReceipt(db,book,key);
      return found&&found.worker_version===worker&&found.reader_digest===reader&&captured()?receipt(phase,found):null;
    };
    if(!await db.prepare(`SELECT 1 AS ok WHERE EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_integrity)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_c_final_admission_integrity)`).first<{ok:number}>()||!captured())return reconcile;
    if(mode==='OBSERVE'){
      const prior=await recorded();
      if(prior)return prior;
    }
    const scope=await db.prepare(`SELECT p.*,(SELECT expires_at FROM serial_pilot_release_c_final_notice_grants
      WHERE grant_digest=p.notice_grant_digest) AS grant_expires ${authority}`).bind(...args).first<Scope>();
    if(!scope||!captured())return reconcile;
    // A D1 spend can commit just before expiry and arrive after the deadline.
    // Recheck the live clock at every provider boundary, including the final ACK.
    const deadline=Math.min(Date.parse(scope.grant_expires),mode==='DISPATCH'?Date.parse(scope.lease_until):Infinity);
    const stable=()=>{
      const at=Date.now();
      return captured()&&(!production||at<deadline&&new Date(at+7*3600000).toISOString().slice(0,7)===scope.posting_month);
    };
    if(!stable()||!await assertContinuousDailyActivated(sheets)||!stable())return reconcile;
    const pins=[...args,scope.scope_witness,scope.manifest_digest,scope.provider_digest,scope.previous_status,scope.previous_stamp,scope.next_status];
    const live=`${authority} ${witness}`;
    const readSource=()=>readReleaseCFinalNoticeSource(sheets,job,operationToken,{...request,worker,reader,mode});
    const source=await readSource();
    if(!source||source.revision!==scope.c_source_revision||source.digest!==scope.c_source_digest||!stable()||
      JSON.stringify(planStableExpenseProjections(source).details.map(item=>item.itemId))!==scope.plan_json)return reconcile;
    const projections=await readReleaseCFinalManifest(db,scope);
    if(!projections||await hash(projections.manifest)!==scope.manifest_digest||!stable())return reconcile;
    const existing=await db.prepare(`SELECT a.*,s.dispatch_token FROM serial_pilot_release_c_final_notice_attempts a
      LEFT JOIN serial_pilot_release_c_final_notice_spends s ON s.attempt_token=a.attempt_token AND s.request_digest=a.request_digest
      WHERE a.round_id=? AND a.phase=?`).bind(roundId,phase).first<Attempt>();
    if(mode==='DISPATCH'?existing!==null:!existing?.dispatch_token||existing.attempt_token!==scope.observer_attempt_token)return reconcile;
    const budget=new ReviewRequestBudget(32,'invocation'),oauth=await createGoogleOAuthLease(sheets,budget,60_000);
    const requestsFor=(stamp:string)=>stableNoticeCompareAndSwapRequests(scope.notice_sheet_id,
      [scope.previous_status,scope.previous_stamp],[scope.next_status,stamp]);
    const authorize=async(predicate:string,parameters:string[])=>{
      if(!stable())return false;
      const current=db.prepare(`SELECT 1 AS ok ${live} AND ${predicate}`).bind(...pins,...parameters);
      const prior=ancestry();
      if(!prior)return (await current.first<{ok:number}>())?.ok===1&&stable();
      const reply=await db.batch<{ok:number}>([prior,current]);
      return reply.length===2&&reply.every(row=>row.success&&row.results?.length===1&&row.results[0]?.ok===1)&&stable();
    };
    const prove=async(status:string,stamp:string,predicate:string,parameters:string[])=>{
      const allow=()=>authorize(predicate,parameters);
      const checked=await proveScopedFinalProvider('C',sheets,job,{...scope,raw_rows:projections.rawRows,detail_rows:projections.detailRows},
        source,projections.projections,{stable,allow,readSource},{notice:{status,stamp},budget,oauth});
      return checked?.providerDigest===scope.provider_digest;
    };
    if(mode==='OBSERVE'&&existing?.dispatch_token){
      if(existing.previous_status!==scope.previous_status||existing.previous_stamp!==scope.previous_stamp||
        existing.next_status!==scope.next_status||JSON.stringify({requests:requestsFor(existing.next_stamp)})!==existing.request_body||
        await releaseCFinalNoticeRequestDigest(book,key,existing.attempt_token,existing.grant_digest,existing.request_body)!==existing.request_digest||!stable())return reconcile;
      const attemptPins=[existing.attempt_token,existing.request_digest];
      const dispatchPins=[existing.attempt_token,existing.dispatch_token,existing.request_digest];
      if(production){
        const active=await db.prepare(`SELECT 1 AS ok FROM serial_pilot_release_c_final_notice_grants writer
          JOIN serial_pilot_release_c_final_notice_attempts a ON a.grant_digest=writer.grant_digest AND a.round_id=writer.round_id
          JOIN serial_pilot_release_c_final_notice_spends s ON s.attempt_token=a.attempt_token AND s.request_digest=a.request_digest
          WHERE writer.round_id=? AND writer.phase=? AND writer.mode='DISPATCH' AND a.phase=writer.phase
            AND writer.admission_token=? AND writer.admission_digest=? AND writer.external_fence_digest=?
            AND a.attempt_token=? AND s.dispatch_token=? AND a.request_digest=?
            AND writer.approved_at<=a.prepared_at AND s.started_at<writer.expires_at
            AND (writer.revoked_at IS NULL OR s.started_at<=writer.revoked_at)
            AND (writer.revoked_at IS NOT NULL OR writer.expires_at<=${now})`)
          .bind(roundId,phase,request.admissionToken,request.admissionDigest,request.externalFenceDigest,...dispatchPins).first<{ok:number}>();
        if(active?.ok!==1||!stable())return reconcile;
      }
      if(!await prove(existing.next_status,existing.next_stamp,`${original} AND ${spent}`,[...attemptPins,...dispatchPins]))return reconcile;
      const observationToken=crypto.randomUUID(),observed=await releaseCFinalNoticeObservationDigest(book,key,scope,existing,worker,reader,observationToken);
      oauth.tokenFor(sheets);
      if(!stable())return reconcile;
      const apply=db.prepare(`INSERT INTO serial_pilot_release_c_final_notice_observations
        (round_id,phase,attempt_token,dispatch_token,observation_grant_digest,request_digest,observation_token,observation_digest,verified_at)
        SELECT p.round_id,p.phase,?,?,p.notice_grant_digest,?,?,?,${now} ${live} AND ${original} AND ${spent}`)
        .bind(existing.attempt_token,existing.dispatch_token,existing.request_digest,observationToken,observed,...pins,...attemptPins,...dispatchPins);
      try{
        const check=guard();
        if(check)await db.batch([check,apply]);
        else await apply.run();
      }catch{/* A time-out can have committed the exact original observation. */}
      return await recorded()??reconcile;
    }
    const stamp=stableNoticeTimestamp();
    if(stamp===scope.previous_stamp||!stable()||!budget.reserveMutation())return reconcile;
    try{
      const attempt=crypto.randomUUID(),dispatch=crypto.randomUUID(),requests=requestsFor(stamp),body=JSON.stringify({requests});
      const bodyDigest=await releaseCFinalNoticeRequestDigest(book,key,attempt,request.grantDigest,body);
      if(!stable())return reconcile;
      const prepare=db.prepare(`INSERT INTO serial_pilot_release_c_final_notice_attempts
        (round_id,phase,grant_digest,attempt_token,previous_status,previous_stamp,next_status,next_stamp,request_body,request_digest,prepared_at)
        SELECT p.round_id,p.phase,p.notice_grant_digest,?,p.previous_status,p.previous_stamp,p.next_status,?,?,?,${now}
        ${live} AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_attempts a WHERE a.round_id=p.round_id AND a.phase=p.phase)
        RETURNING attempt_token`).bind(attempt,stamp,body,bodyDigest,...pins);
      const prepared=await guarded<{attempt_token:string}>(prepare);
      if(prepared?.attempt_token!==attempt||!stable())return reconcile;
      const spend=db.prepare(`INSERT INTO serial_pilot_release_c_final_notice_spends
        (attempt_token,dispatch_token,request_digest,started_at)
        SELECT ?,?,?,${now} ${live} AND ${original} RETURNING dispatch_token`)
        .bind(attempt,dispatch,bodyDigest,...pins,attempt,bodyDigest);
      await batchUpdateSpreadsheetWithReply(sheets,requests,async()=>{
        if(!await prove(scope.previous_status,scope.previous_stamp,original,[attempt,bodyDigest]))throw Error('C_FINAL_NOTICE_PREIMAGE');
        oauth.tokenFor(sheets);
        if(!stable()||(await guarded<{dispatch_token:string}>(spend))?.dispatch_token!==dispatch||
          !await authorize(`${original} AND ${spent}`,[attempt,bodyDigest,attempt,dispatch,bodyDigest]))throw Error('C_FINAL_NOTICE_SPEND');
        oauth.tokenFor(sheets);
      },budget,oauth);
    }finally{budget.releaseMutation();}
    return reconcile;
  }catch{return reconcile;}
}
