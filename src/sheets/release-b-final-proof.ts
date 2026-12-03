import { isPilotJobId, pilotUuid } from '../admin/serial-pilot-identity';
import { sha256Hex } from '../shared/ids';
import type { Env, SheetsSyncJob } from '../types';
import { assertContinuousDailyActivated } from './continuous-daily-route';
import { InvocationBindingBudget } from './invocation-binding-budget';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { releaseBDetailPlanDigest } from './release-b-detail-admission';
import { matchesReleaseBFinalPauseEvidence, type ReleaseBFinalPauseEvidence } from './release-b-final-pause';
import { proveReleaseBFinalProvider, type FinalProjection } from './release-b-final-postimage';
import { bindReleaseBLeaseScope } from './release-b-queue';
import { planStableExpenseProjections } from './stable-expense-projection-plan';
import { readReleaseBFinalProofSource } from './stable-expense-source';

type ProofEnv=Env&{ ISSUE348_ROUND_B_FINAL_PROOF_ENABLED?:string };
export type ReleaseBFinalProofSelection={
  roundId:string;fingerprint:string;jobId:string;operationToken:string;leaseToken:string;admissionToken:string;
  planDigest:string;pauseDigest:string;grantDigest:string;externalFenceDigest:string;
};
type Selection=ReleaseBFinalProofSelection;
type Scope=ReleaseBFinalPauseEvidence&{predecessor_ready_digest:string;dispatch_grant_digest:string;dispatch_fence:string;epoch_id:string;expense_id:string};
export type ReleaseBFinalProofEvidence=Scope&{seal_token:string;projection_manifest:string;manifest_digest:string;provider_digest:string;proof_digest:string};

const reconcile={outcome:'RECONCILE'} as const;
const digest=/^[a-f0-9]{64}$/;
const hash=(s:string)=>sha256Hex(new TextEncoder().encode(s).buffer);
const now="strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const integrity='EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proof_integrity)';
const authority=`FROM serial_pilot_release_b_final_proof_authority p
  WHERE p.spreadsheet_id=? AND p.final_proof_worker=? AND p.final_proof_reader=? AND p.expense_id=? AND p.trace_id=?
    AND p.notice_sheet_name=? AND p.daily_sheet_id=? AND p.daily_sheet_name=? AND p.raw_sheet_id=? AND p.raw_sheet_name=?
    AND p.detail_sheet_id=? AND p.detail_sheet_name=? AND p.round_id=? AND p.incident_fingerprint=? AND p.job_id=?
    AND p.operation_token=? AND p.lease_token=? AND p.admission_token=? AND p.plan_digest=? AND p.pause_digest=?
    AND p.final_proof_grant_digest=? AND p.final_proof_fence=? AND ${integrity}`;
const witnessed=`AND p.stage_index=? AND p.item_count=? AND p.source_revision=? AND p.source_digest=? AND p.plan_json=?
  AND p.attempt_token=? AND p.dispatch_token=? AND p.request_digest=?`;
const fresh='AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proofs q WHERE q.operation_token=p.operation_token)';

function selectionKey(selection:Selection) {
  const {roundId,fingerprint,jobId,operationToken,leaseToken,admissionToken,planDigest,pauseDigest,grantDigest,externalFenceDigest}=selection;
  if(![roundId,operationToken,leaseToken,admissionToken].every(value=>pilotUuid.test(value))||!isPilotJobId(jobId,false)||
    ![fingerprint,planDigest,pauseDigest,grantDigest,externalFenceDigest].every(value=>digest.test(value))) return null;
  return [roundId,fingerprint,jobId,operationToken,leaseToken,admissionToken,planDigest,pauseDigest,grantDigest,externalFenceDigest] as const;
}

export function releaseBFinalProofReaderDigest(email:string) {
  return hash(JSON.stringify(['MP348_RELEASE_B_FINAL_PROOF_READER_V1',email]));
}

function originalPauseMatches(book:string,request:Selection,scope:Scope) {
  return matchesReleaseBFinalPauseEvidence(book,{...request,readyDigest:scope.predecessor_ready_digest,
    grantDigest:scope.dispatch_grant_digest,externalFenceDigest:scope.dispatch_fence},scope);
}

function readProjectionManifest(text:string,scope:Scope,ordered:readonly string[]):FinalProjection[]|null {
  const rows:unknown=JSON.parse(text);
  if(!Array.isArray(rows)||rows.length!==ordered.length+2||ordered.length!==scope.item_count||ordered.length>500) return null;
  const projections:FinalProjection[]=[];
  const operations=new Set<string>();
  for(const [index,row] of rows.entries()) {
    if(!Array.isArray(row)||row.length!==19) return null;
    const [ordinal,entity_id,projection,sheet_id,sheet_name,source_version,source_revision,source_digest,operation_token,
      target_row,before_rows,width,marker,payload_digest,prepare_token,dispatch_token,request_digest,preimage_digest,proof_digest]=row;
    const expected=index===0?['DAILY',scope.daily_sheet_id,scope.daily_sheet_name]:index===1?
      ['EXPENSE_RAW',scope.raw_sheet_id,scope.raw_sheet_name]:['DETAIL',scope.detail_sheet_id,scope.detail_sheet_name];
    const entity=index<2?scope.expense_id:`${scope.expense_id}|${ordered[index-2]}`;
    if(ordinal!==index||entity_id!==entity||projection!==expected[0]||sheet_id!==expected[1]||sheet_name!==expected[2]||
      source_version!==1||source_revision!==scope.source_revision||source_digest!==scope.source_digest||operations.has(operation_token)||
      ![operation_token,prepare_token,dispatch_token].every(value=>typeof value==='string'&&pilotUuid.test(value))||
      ![payload_digest,request_digest,preimage_digest,proof_digest].every(value=>typeof value==='string'&&digest.test(value))||
      typeof marker!=='string'||marker.length<1||marker.length>512||![target_row,before_rows,width].every(Number.isSafeInteger)||
      before_rows<2||before_rows>5000||target_row<2||target_row>before_rows+1||(index===0?width<29||width>100:width!==26)) return null;
    operations.add(operation_token);
    projections.push({ordinal,entity_id,projection,sheet_id,sheet_name,source_version,source_revision,source_digest,operation_token,
      target_row,before_rows,width,marker,payload_digest,prepare_token,dispatch_token,request_digest,preimage_digest,proof_digest});
  }
  return projections;
}

function finalDigest(book:string,request:Selection,scope:Scope,seal:string,manifest:string,provider:string) {
  const {roundId,fingerprint,jobId,operationToken,leaseToken,admissionToken,planDigest,pauseDigest,grantDigest,externalFenceDigest}=request;
  return hash(JSON.stringify(['MP348_RELEASE_B_FINAL_PROOF_V1',book,roundId,fingerprint,jobId,scope.epoch_id,
    operationToken,leaseToken,admissionToken,planDigest,pauseDigest,scope.predecessor_ready_digest,scope.predecessor_proof_digest,
    grantDigest,externalFenceDigest,scope.source_revision,scope.source_digest,scope.stage_index,scope.item_count,seal,manifest,provider]));
}

/** Authenticate the original seal and its ordered manifest for a later scoped stage. */
export async function verifyReleaseBFinalProofEvidence(book:string,request:Selection,row:ReleaseBFinalProofEvidence) {
  const ordered:unknown=JSON.parse(row.plan_json);
  if(!Array.isArray(ordered)||
    await releaseBDetailPlanDigest(book,request.roundId,row.plan_ready_digest,row.source_revision,row.source_digest,ordered)!==request.planDigest||
    !await originalPauseMatches(book,request,row)||await hash(row.projection_manifest)!==row.manifest_digest||
    await finalDigest(book,request,row,row.seal_token,row.manifest_digest,row.provider_digest)!==row.proof_digest) return null;
  return readProjectionManifest(row.projection_manifest,row,ordered);
}

/** D1-only historical evidence after a replacement Worker or grant expiry. */
export async function readReleaseBFinalProof(env:Env,selection:Selection,servedVersion:string) {
  const request={...selection},key=selectionKey(request),{DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  const stable=()=>env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===servedVersion&&
    env.ISSUE348_ROUND_READ_ENABLED==='true';
  if(!key||!book||!pilotUuid.test(servedVersion)||!stable()) return reconcile;
  try {
    const row=await db.prepare(`SELECT p.* FROM serial_pilot_release_b_final_proof_lineage p
      WHERE p.spreadsheet_id=? AND p.round_id=? AND p.incident_fingerprint=? AND p.job_id=? AND p.operation_token=?
        AND p.lease_token=? AND p.admission_token=? AND p.plan_digest=? AND p.pause_digest=?
        AND p.final_proof_grant_digest=? AND p.final_proof_fence=? AND ${integrity}`).bind(book,...key).first<ReleaseBFinalProofEvidence>();
    if(!row) return reconcile;
    if(!await verifyReleaseBFinalProofEvidence(book,request,row)||!stable()) return reconcile;
    return {outcome:'FINAL_PROOF_HISTORY',stage:'FINAL',itemCount:row.item_count,proofDigest:row.proof_digest} as const;
  } catch {
    return reconcile;
  }
}

/** The approved workbook writer exclusion spans the complete fresh read and proof insert. */
export async function observeReleaseBFinalProof(env:ProofEnv,job:SheetsSyncJob,selection:Selection) {
  try {
    const request={...selection},key=selectionKey(request),version=env.CF_VERSION_METADATA?.id,email=env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    if(!key||!version||!pilotUuid.test(version)||!email||!
      /^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(email)||job.kind!=='SHEETS_SYNC') return reconcile;
    const profile=captureReleaseBAdoptionProfile(env);
    if(!profile||env.ISSUE348_ROUND_B_FINAL_PROOF_ENABLED!=='true') return reconcile;
    const bound=await bindReleaseBLeaseScope(env,job);
    if(!bound) return reconcile;
    const stable=()=>bound.stable()&&profile()&&env.CF_VERSION_METADATA?.id===version&&env.GOOGLE_SERVICE_ACCOUNT_EMAIL===email&&
      env.ISSUE348_ROUND_B_FINAL_PROOF_ENABLED==='true';
    const [,,,entity,trace,...tabs]=bound.args;
    const sheets={...env,DB:new InvocationBindingBudget({d1:50,queue:1}).wrapD1(bound.db)};
    const {DB:db,GOOGLE_SPREADSHEET_ID:book}=sheets,reader=await releaseBFinalProofReaderDigest(email);
    const pins=[book,version,reader,entity,trace,...tabs,...key];
    const scope=await db.prepare(`SELECT p.* ${authority} ${fresh}`).bind(...pins).first<Scope>();
    if(!scope||!stable()||!await originalPauseMatches(book,request,scope)||!await assertContinuousDailyActivated(sheets)||!stable()) return reconcile;
    const {roundId,operationToken,admissionToken,planDigest,pauseDigest,grantDigest,externalFenceDigest}=request;
    const args=[...pins,scope.stage_index,scope.item_count,scope.source_revision,scope.source_digest,scope.plan_json,
      scope.attempt_token,scope.dispatch_token,scope.request_digest];
    const live=`${authority} ${witnessed}`;
    const allow=async()=>stable()&&(await db.prepare(`SELECT 1 AS ok ${live} ${fresh}`)
      .bind(...args).first<{ok:number}>())?.ok===1&&stable();
    const readSource=()=>readReleaseBFinalProofSource(sheets,job,operationToken,
      {roundId,grantDigest,planDigest,pauseDigest,admissionToken,worker:version,reader,externalFenceDigest});
    const source=await readSource();
    if(!source||source.revision!==scope.source_revision||source.digest!==scope.source_digest||!stable()) return reconcile;
    const ordered=planStableExpenseProjections(source).details.map(item=>item.itemId);
    if(JSON.stringify(ordered)!==scope.plan_json||scope.stage_index!==ordered.length+1||
      await releaseBDetailPlanDigest(book,roundId,scope.plan_ready_digest,source.revision,source.digest,ordered)!==planDigest||!stable()) return reconcile;
    const candidate=await db.prepare(`SELECT m.projection_manifest
      FROM serial_pilot_release_b_final_proof_manifests m WHERE m.round_id=? AND m.operation_token=?`)
      .bind(roundId,operationToken).first<{projection_manifest:string|null}>();
    if(!candidate?.projection_manifest||candidate.projection_manifest.length>524288||!stable()) return reconcile;
    const manifest=candidate.projection_manifest,projections=readProjectionManifest(manifest,scope,ordered);
    if(!projections) return reconcile;
    const verified=await proveReleaseBFinalProvider(sheets,job,scope,source,projections,{stable,allow,readSource});
    if(!verified||!stable()) return reconcile;
    const seal=crypto.randomUUID(),manifestDigest=await hash(manifest),providerDigest=verified.providerDigest;
    const proofDigest=await finalDigest(book,request,scope,seal,manifestDigest,providerDigest);
    const apply=db.prepare(`INSERT INTO serial_pilot_release_b_final_proofs
      (operation_token,round_id,admission_token,grant_digest,seal_token,pause_digest,projection_manifest,
       manifest_digest,provider_digest,proof_digest,verified_at)
      SELECT p.operation_token,p.round_id,p.admission_token,p.final_proof_grant_digest,?,p.pause_digest,?,?,?,?,${now}
      ${live} ${fresh}`).bind(seal,manifest,manifestDigest,providerDigest,proofDigest,...args);
    verified.oauth.tokenFor(sheets);
    if(!stable()) return reconcile;
    try { await apply.run(); } catch { /* Only the same sealed readback can establish a commit. */ }
    const result=await db.prepare(`SELECT 1 AS ok ${live}
      AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proofs q WHERE q.operation_token=p.operation_token AND q.round_id=p.round_id
        AND q.admission_token=p.admission_token AND q.grant_digest=p.final_proof_grant_digest AND q.pause_digest=p.pause_digest
        AND q.seal_token=? AND q.projection_manifest=? AND q.manifest_digest=? AND q.provider_digest=? AND q.proof_digest=?)`)
      .bind(...args,seal,manifest,manifestDigest,providerDigest,proofDigest).first<{ok:number}>();
    return result?.ok===1&&stable()?{outcome:'FINAL_PROOF_RECORDED',stage:'FINAL',itemCount:scope.item_count,proofDigest} as const:reconcile;
  } catch {
    return reconcile;
  }
}
