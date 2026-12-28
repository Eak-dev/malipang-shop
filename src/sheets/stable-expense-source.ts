import type {Env,SheetsSyncJob} from '../types';
import {reviewedJobState,reviewedClaimState,type NormalNoticeAuthority} from './normal-notice-authority';
import {newStableSourcePredicate,stableSourceIntegrity} from './stable-source-cutover';

type Row=Record<string,unknown>;
export interface StableExpenseSource {expense:Row;links:Row[];documents:Row[];items:Row[];revision:number;fingerprint:string;digest:string;}

/** One transactional snapshot, including all documents and item rows which
 * can affect the expense's projections. It is not Sheets write authority. */
export async function readStableExpenseSource(env:Env,job:SheetsSyncJob,lease:string,claim:string):Promise<StableExpenseSource|null>{
 return readSource(env,job,claim,{kind:'leased',lease});
}

/** Read only the exact reviewed daily operation. This does not admit a job,
 * change a claim or authorize a provider request. */
export async function readReviewedDailyExpenseSource(env:Env,job:SheetsSyncJob,claim:string,authority:NormalNoticeAuthority='REVIEW'):Promise<StableExpenseSource|null>{
 return readSource(env,job,claim,{kind:'review',authority});
}
type ReleaseBDailyVerification={kind:'release-b-daily-proof'; roundId:string; grantDigest:string; requestDigest:string; worker:string; reader:string};
type ReleaseBRawVerification={kind:'release-b-raw-proof'; roundId:string; grantDigest:string; requestDigest:string;
 dispatchToken:string; worker:string; reader:string; externalFenceDigest:string};
type ReleaseBRawReadyVerification={kind:'release-b-raw-ready';roundId:string;grantDigest:string;proofDigest:string;
 worker:string;reader:string;externalFenceDigest:string};
type ReleaseBDetailAdmission={kind:'release-b-detail-admission';roundId:string;grantDigest:string;readyDigest:string;
 worker:string;reader:string;externalFenceDigest:string};
type ReleaseBFinalAdmission={kind:'release-b-final-admission';roundId:string;grantDigest:string;planDigest:string;
 sourceStage:'EXPENSE_RAW'|'DETAIL';readyDigest:string;worker:string;reader:string;externalFenceDigest:string};
type ReleaseBDetailContinuation={kind:'release-b-detail-continuation';roundId:string;grantDigest:string;planDigest:string;
 readyDigest:string;worker:string;reader:string;externalFenceDigest:string};
type ReleaseBDetailReady={kind:'release-b-detail-ready';roundId:string;grantDigest:string;planDigest:string;proofDigest:string;
 mode:'DISPATCH'|'OBSERVE';worker:string;reader:string;externalFenceDigest:string};
type ReleaseBDetailProof={kind:'release-b-detail-proof';roundId:string;grantDigest:string;planDigest:string;requestDigest:string;
 dispatchToken:string;worker:string;reader:string;externalFenceDigest:string};
type ReleaseCAfterB={kind:'release-c-after-b';roundId:string;closeDigest:string;cJobId:string;role:'B'|'C';
 authority?:{grantDigest:string;worker:string;reader:string;externalFenceDigest:string}};
type ReleaseCPause={kind:'release-c-pause';roundId:string;cJobId:string;reservationDigest:string;role:'B'|'C';
 grantDigest:string;worker:string;reader:string;externalFenceDigest:string;mode:'DISPATCH'|'OBSERVE'};
type ReleaseCAfterBAdoption={kind:'release-c-after-b-adoption';roundId:string;cJobId:string;reservationDigest:string;pauseDigest:string;
 role:'B'|'C';grantDigest:string;worker:string;writer:string;externalFenceDigest:string};
type ReleaseCDaily={kind:'release-c-daily';roundId:string;adoptionDigest:string;leaseToken:string;grantDigest:string;
 worker:string;writer:string;externalFenceDigest:string};
type ReleaseCDailyProof={kind:'release-c-daily-proof';roundId:string;adoptionDigest:string;leaseToken:string;dispatchToken:string;
 requestDigest:string;grantDigest:string;worker:string;reader:string;externalFenceDigest:string};
type ReleaseCDailyReady={kind:'release-c-daily-ready';roundId:string;adoptionDigest:string;leaseToken:string;proofDigest:string;
 grantDigest:string;worker:string;reader:string;externalFenceDigest:string;mode:'DISPATCH'|'OBSERVE'};
type ReleaseCRawAdmission={kind:'release-c-raw-admission';roundId:string;cJobId:string;readyDigest:string;grantDigest:string;
 worker:string;reader:string;externalFenceDigest:string};
type ReleaseCRawPause={kind:'release-c-raw-pause';roundId:string;cJobId:string;rawReceiptDigest:string;leaseToken:string;
 grantDigest:string;worker:string;reader:string;externalFenceDigest:string;mode:'DISPATCH'|'OBSERVE'};
type ReleaseCRawLedger={kind:'release-c-raw-ledger';roundId:string;cJobId:string;pauseDigest:string;leaseToken:string;
 grantDigest:string;worker:string;writer:string;externalFenceDigest:string};
type ReleaseCRawProof={kind:'release-c-raw-proof';roundId:string;cJobId:string;pauseDigest:string;leaseToken:string;prepareToken:string;dispatchToken:string;
 requestDigest:string;grantDigest:string;worker:string;reader:string;externalFenceDigest:string};
type ReleaseCRawReady={kind:'release-c-raw-ready';roundId:string;cJobId:string;rawProofDigest:string;leaseToken:string;
 grantDigest:string;worker:string;reader:string;externalFenceDigest:string;mode:'DISPATCH'|'OBSERVE'};
type ReleaseCDetailAdmission={kind:'release-c-detail-admission';roundId:string;cJobId:string;readyDigest:string;rawLeaseToken:string;
 grantDigest:string;worker:string;reader:string;externalFenceDigest:string};
type ReleaseCDetailPause={kind:'release-c-detail-pause';roundId:string;cJobId:string;receiptDigest:string;planDigest:string;leaseToken:string;
 stageIndex:number;itemId:string;grantDigest:string;worker:string;reader:string;externalFenceDigest:string;mode:'DISPATCH'|'OBSERVE'};
type ReleaseCDetailLedger={kind:'release-c-detail-ledger';roundId:string;cJobId:string;receiptDigest:string;planDigest:string;
 pauseDigest:string;leaseToken:string;stageIndex:number;itemId:string;grantDigest:string;worker:string;writer:string;externalFenceDigest:string};
type ReleaseCDetailProof=Omit<ReleaseCDetailLedger,'kind'|'writer'>&{kind:'release-c-detail-proof';
 prepareToken:string;dispatchToken:string;requestDigest:string;reader:string};
type ReleaseCDetailReady=Omit<ReleaseCDetailProof,'kind'|'prepareToken'|'dispatchToken'|'requestDigest'>&{
 kind:'release-c-detail-ready';proofDigest:string;mode:'DISPATCH'|'OBSERVE'};
type ReleaseCDetailContinuation={kind:'release-c-detail-continuation';roundId:string;cJobId:string;receiptDigest:string;planDigest:string;
 priorReadyDigest:string;priorProofDigest:string;priorLeaseToken:string;priorStageIndex:number;priorItemId:string;
 grantDigest:string;worker:string;reader:string;externalFenceDigest:string};
type ReleaseCRecurringDetailPause=Omit<ReleaseCDetailPause,'kind'>&{
 kind:'release-c-detail-recurring-pause';continuationDigest:string};
type ReleaseCRecurringDetailLedger=Omit<ReleaseCRecurringDetailPause,'kind'|'reader'>&{
 kind:'release-c-detail-recurring-ledger';pauseDigest:string;actor:string};
type ReleaseCRecurringDetailReady=Omit<ReleaseCRecurringDetailLedger,'kind'|'actor'>&{
 kind:'release-c-detail-recurring-ready';proofDigest:string;reader:string};
type ReleaseCRecurringDetailContinuation=Omit<ReleaseCDetailContinuation,'kind'>&{
 kind:'release-c-detail-recurring-continuation';continuationDigest:string};
type ReleaseCFinalAdmission={kind:'release-c-final-admission';roundId:string;cJobId:string;receiptDigest:string;planDigest:string;
 predecessor:'EMPTY_DETAIL'|'DETAIL';cursorDigest:string;leaseToken:string;grantDigest:string;worker:string;reader:string;externalFenceDigest:string};
type ReleaseCFinalNotice={kind:'release-c-final-notice';roundId:string;cJobId:string;admissionToken:string;admissionDigest:string;
 leaseToken:string;phase:'PAUSE'|'READY';mode:'DISPATCH'|'OBSERVE';grantDigest:string;worker:string;reader:string;externalFenceDigest:string};
type ReleaseBFinalClose={kind:'release-b-final-close';roundId:string;grantDigest:string;planDigest:string;pauseDigest:string;
 proofSealToken:string;proofDigest:string;admissionToken:string;worker:string;reader:string;externalFenceDigest:string;mode:'DISPATCH'|'OBSERVE'};
type ReleaseBFinalProof={kind:'release-b-final-proof';roundId:string;grantDigest:string;planDigest:string;pauseDigest:string;
 admissionToken:string;worker:string;reader:string;externalFenceDigest:string};
type ReleaseBFinalPause={kind:'release-b-final-pause';roundId:string;grantDigest:string;planDigest:string;readyDigest:string;
 admissionToken:string;worker:string;reader:string;externalFenceDigest:string;mode:'DISPATCH'|'OBSERVE'};
type ReleaseBDetailPause={kind:'release-b-detail-pause';roundId:string;grantDigest:string;planDigest:string;
 worker:string;reader:string;externalFenceDigest:string};



/** Snapshot behind the current read/verify grant for the original scoped DAILY
 * spend. A retained lease may be expired and confers no dispatch authority. */
export function readReleaseBDailyProofSource(env:Env,job:SheetsSyncJob,claim:string,scope:Omit<ReleaseBDailyVerification,'kind'>):Promise<StableExpenseSource|null>{
 return readSource(env,job,claim,{...scope,kind:'release-b-daily-proof'});
}

type ReleaseBDailyReadyVerification={kind:'release-b-daily-ready';roundId:string;grantDigest:string;
 proofDigest:string;externalFenceDigest:string;worker:string;reader:string};

/** Source behind a current READY grant, independent of old verifier and lease TTL. */
export function readReleaseBDailyReadySource(env:Env,job:SheetsSyncJob,claim:string,scope:Omit<ReleaseBDailyReadyVerification,'kind'>):Promise<StableExpenseSource|null>{
 return readSource(env,job,claim,{...scope,kind:'release-b-daily-ready'});
}

/** Read the original spent RAW source under current observation authority. */
export function readReleaseBRawProofSource(env:Env,job:SheetsSyncJob,claim:string,scope:Omit<ReleaseBRawVerification,'kind'>):Promise<StableExpenseSource|null>{
 return readSource(env,job,claim,{...scope,kind:'release-b-raw-proof'});
}

/** Read the retained RAW source under the current READY grant. */
export function readReleaseBRawReadySource(env:Env,job:SheetsSyncJob,claim:string,scope:Omit<ReleaseBRawReadyVerification,'kind'>):Promise<StableExpenseSource|null>{
 return readSource(env,job,claim,{...scope,kind:'release-b-raw-ready'});
}

/** Read the canonical ordered DETAIL source under the matching Ready cursor grant. */
export function readReleaseBDetailAdmissionSource(env:Env,job:SheetsSyncJob,claim:string,scope:Omit<ReleaseBDetailAdmission,'kind'>):Promise<StableExpenseSource|null>{
 return readSource(env,job,claim,{...scope,kind:'release-b-detail-admission'});
}

/** Read the complete confirmed source for the exact live FINAL admission grant. */
export function readReleaseBFinalAdmissionSource(env:Env,job:SheetsSyncJob,claim:string,
 scope:Omit<ReleaseBFinalAdmission,'kind'>):Promise<StableExpenseSource|null>{
 return readSource(env,job,claim,{...scope,kind:'release-b-final-admission'});
}

/** Read the held predecessor source for an exact next DETAIL handoff. */
export function readReleaseBDetailContinuationSource(env:Env,job:SheetsSyncJob,claim:string,
 scope:Omit<ReleaseBDetailContinuation,'kind'>):Promise<StableExpenseSource|null>{
 return readSource(env,job,claim,{...scope,kind:'release-b-detail-continuation'});
}

/** Read the same DETAIL source under the current paired READY authority. */
export function readReleaseBDetailReadySource(env:Env,job:SheetsSyncJob,claim:string,scope:Omit<ReleaseBDetailReady,'kind'>):Promise<StableExpenseSource|null>{
 return readSource(env,job,claim,{...scope,kind:'release-b-detail-ready'});
}

/** Read the exact retained DETAIL item source with the current proof reader. */
export function readReleaseBDetailProofSource(env:Env,job:SheetsSyncJob,claim:string,scope:Omit<ReleaseBDetailProof,'kind'>):Promise<StableExpenseSource|null>{
 return readSource(env,job,claim,{...scope,kind:'release-b-detail-proof'});
}

/** Read the canonical current source under an exact first-item or successor PAUSE grant. */
/** Read the exact pending C before a private reservation grant is issued. */
export function readReleaseCAfterBCandidateSource(env:Env,job:SheetsSyncJob,bCloseToken:string,
 scope:Omit<ReleaseCAfterB,'kind'|'role'|'authority'>):Promise<StableExpenseSource|null>{
 return readSource(env,job,bCloseToken,{...scope,kind:'release-c-after-b',role:'C'});
}

/** Read a source under the current typed successor grant. */
export function readReleaseCAfterBSource(env:Env,job:SheetsSyncJob,bCloseToken:string,
 scope:Omit<ReleaseCAfterB,'kind'|'authority'>&{authority:NonNullable<ReleaseCAfterB['authority']>}):Promise<StableExpenseSource|null>{
 return readSource(env,job,bCloseToken,{...scope,kind:'release-c-after-b'});
}

/** Read either original source of the completed-B successor under current PAUSE authority. */
export function readReleaseCPauseSource(env:Env,job:SheetsSyncJob,cClaimToken:string,
 scope:Omit<ReleaseCPause,'kind'>):Promise<StableExpenseSource|null>{
 return readSource(env,job,cClaimToken,{...scope,kind:'release-c-pause'});
}

/** Re-read either canonical source under the separate completed-B C adoption grant. */
export function readReleaseCAfterBAdoptionSource(env:Env,job:SheetsSyncJob,cClaimToken:string,
 scope:Omit<ReleaseCAfterBAdoption,'kind'>):Promise<StableExpenseSource|null>{
 return readSource(env,job,cClaimToken,{...scope,kind:'release-c-after-b-adoption'});
}

/** Confirm the exact source under the current completed-B C DAILY grant. */
export function readReleaseCDailySource(env:Env,job:SheetsSyncJob,cClaimToken:string,scope:Omit<ReleaseCDaily,'kind'>) {
 return readSource(env,job,cClaimToken,{...scope,kind:'release-c-daily'});
}

/** Confirm the same retained C source under a current, independent DAILY reader grant. */
export function readReleaseCDailyProofSource(env:Env,job:SheetsSyncJob,cClaimToken:string,scope:Omit<ReleaseCDailyProof,'kind'>) {
 return readSource(env,job,cClaimToken,{...scope,kind:'release-c-daily-proof'});
}

/** Read C's original DAILY source under its current paired READY grant. */
export function readReleaseCDailyReadySource(env:Env,job:SheetsSyncJob,cClaimToken:string,scope:Omit<ReleaseCDailyReady,'kind'>) {
 return readSource(env,job,cClaimToken,{...scope,kind:'release-c-daily-ready'});
}

/** Read the canonical C source under the still-pending RAW admission. */
export function readReleaseCRawAdmissionSource(env:Env,job:SheetsSyncJob,cClaimToken:string,scope:Omit<ReleaseCRawAdmission,'kind'>) {
 return readSource(env,job,cClaimToken,{...scope,kind:'release-c-raw-admission'});
}

/** Read C's canonical source under the current RAW PAUSE authority. */
export function readReleaseCRawPauseSource(env:Env,job:SheetsSyncJob,claim:string,scope:Omit<ReleaseCRawPause,'kind'>) {
 return readSource(env,job,claim,{...scope,kind:'release-c-raw-pause'});
}

/** Read C's canonical source under the current RAW ledger writer. */
export function readReleaseCRawLedgerSource(env:Env,job:SheetsSyncJob,claim:string,scope:Omit<ReleaseCRawLedger,'kind'>) {
 return readSource(env,job,claim,{...scope,kind:'release-c-raw-ledger'});
}

/** Read the original C source under the independent RAW proof grant. */
export function readReleaseCRawProofSource(env:Env,job:SheetsSyncJob,claim:string,scope:Omit<ReleaseCRawProof,'kind'>) {
 return readSource(env,job,claim,{...scope,kind:'release-c-raw-proof'});
}

export function readReleaseCRawReadySource(env:Env,job:SheetsSyncJob,claim:string,scope:Omit<ReleaseCRawReady,'kind'>) {
 return readSource(env,job,claim,{...scope,kind:'release-c-raw-ready'});
}

export function readReleaseCDetailAdmissionSource(env:Env,job:SheetsSyncJob,claim:string,scope:Omit<ReleaseCDetailAdmission,'kind'>) {
 return readSource(env,job,claim,{...scope,kind:'release-c-detail-admission'});
}

export function readReleaseCDetailPauseSource(env:Env,job:SheetsSyncJob,claim:string,scope:Omit<ReleaseCDetailPause,'kind'>) {
 return readSource(env,job,claim,{...scope,kind:'release-c-detail-pause'});
}

export function readReleaseCDetailLedgerSource(env:Env,job:SheetsSyncJob,claim:string,scope:Omit<ReleaseCDetailLedger,'kind'>) {
 return readSource(env,job,claim,{...scope,kind:'release-c-detail-ledger'});
}

export function readReleaseCDetailProofSource(env:Env,job:SheetsSyncJob,claim:string,scope:Omit<ReleaseCDetailProof,'kind'>) {
 return readSource(env,job,claim,{...scope,kind:'release-c-detail-proof'});
}

export function readReleaseCDetailReadySource(env:Env,job:SheetsSyncJob,claim:string,scope:Omit<ReleaseCDetailReady,'kind'>) {
 return readSource(env,job,claim,{...scope,kind:'release-c-detail-ready'});
}

export function readReleaseCDetailContinuationSource(env:Env,job:SheetsSyncJob,claim:string,scope:Omit<ReleaseCDetailContinuation,'kind'>) {
 return readSource(env,job,claim,{...scope,kind:'release-c-detail-continuation'});
}

export function readReleaseCRecurringDetailContinuationSource(env:Env,job:SheetsSyncJob,claim:string,scope:Omit<ReleaseCRecurringDetailContinuation,'kind'>) {
 return readSource(env,job,claim,{...scope,kind:'release-c-detail-recurring-continuation'});
}

export function readReleaseCRecurringDetailReadySource(env:Env,job:SheetsSyncJob,claim:string,scope:Omit<ReleaseCRecurringDetailReady,'kind'>) {
 return readSource(env,job,claim,{...scope,kind:'release-c-detail-recurring-ready'});
}

export function readReleaseCRecurringDetailLedgerSource(env:Env,job:SheetsSyncJob,claim:string,scope:Omit<ReleaseCRecurringDetailLedger,'kind'>) {
 return readSource(env,job,claim,{...scope,kind:'release-c-detail-recurring-ledger'});
}

export function readReleaseCRecurringDetailPauseSource(env:Env,job:SheetsSyncJob,claim:string,scope:Omit<ReleaseCRecurringDetailPause,'kind'>) {
 return readSource(env,job,claim,{...scope,kind:'release-c-detail-recurring-pause'});
}

export function readReleaseCFinalAdmissionSource(env:Env,job:SheetsSyncJob,claim:string,scope:Omit<ReleaseCFinalAdmission,'kind'>) {
 return readSource(env,job,claim,{...scope,kind:'release-c-final-admission'});
}

export function readReleaseCFinalNoticeSource(env:Env,job:SheetsSyncJob,claim:string,scope:Omit<ReleaseCFinalNotice,'kind'>) {
 return readSource(env,job,claim,{...scope,kind:'release-c-final-notice'});
}

export function readReleaseBFinalCloseSource(env:Env,job:SheetsSyncJob,claim:string,
 scope:Omit<ReleaseBFinalClose,'kind'>):Promise<StableExpenseSource|null>{
 return readSource(env,job,claim,{...scope,kind:'release-b-final-close'});
}

export function readReleaseBFinalProofSource(env:Env,job:SheetsSyncJob,claim:string,
 scope:Omit<ReleaseBFinalProof,'kind'>):Promise<StableExpenseSource|null>{
 return readSource(env,job,claim,{...scope,kind:'release-b-final-proof'});
}

export function readReleaseBFinalPauseSource(env:Env,job:SheetsSyncJob,claim:string,
 scope:Omit<ReleaseBFinalPause,'kind'>):Promise<StableExpenseSource|null>{
 return readSource(env,job,claim,{...scope,kind:'release-b-final-pause'});
}

export function readReleaseBDetailPauseSource(env:Env,job:SheetsSyncJob,claim:string,scope:Omit<ReleaseBDetailPause,'kind'>):Promise<StableExpenseSource|null>{
 return readSource(env,job,claim,{...scope,kind:'release-b-detail-pause'});
}




/** Read-only source for the one observed no-epoch DAILY incident. This does
 * not admit an operation, resolve a failed job or authorize a Sheets write. */
type ObservedDailyReason='INSERT_DAILY_SNAPSHOT_UNVERIFIED'|'INSERT_DAILY_PRE_DISPATCH_CHANGED';
export async function readObservedDailyIncidentSource(env:Env,job:SheetsSyncJob,claim:string,sourceDigest:string,marker:string,
 state:'IN_FLIGHT'|'VERIFIED'='IN_FLIGHT',reason:ObservedDailyReason='INSERT_DAILY_SNAPSHOT_UNVERIFIED'):Promise<StableExpenseSource|null>{
 if(!/^[0-9a-f]{64}$/.test(sourceDigest)||!/^INSERT_[0-9a-f]{32}$/.test(marker))return null;
 const result=await readSource(env,job,claim,{kind:'observed-incident',sourceDigest,marker,state,reason});return result?.digest===sourceDigest?result:null;
}

/** Read only the exact reviewed helper-ledger confirmation; it grants no
 * provider-write authority and cannot select a different expense. */
export async function readReviewedLedgerExpenseSource(env:Env,job:SheetsSyncJob,claim:string,projection:'EXPENSE_RAW'|'DETAIL',entity:string,authority:NormalNoticeAuthority='REVIEW'):Promise<StableExpenseSource|null>{
 if(projection==='EXPENSE_RAW'?entity!==job.entityKey:!entity.startsWith(`${job.entityKey}|item_`)||entity.length>270)return null;
 return readSource(env,job,claim,{kind:'ledger-review',projection,entity,authority});
}

/** Exact source for an immutable FINAL handoff; does not authorize a write. */
export async function readFinalHandoffExpenseSource(env:Env,job:SheetsSyncJob,claim:string):Promise<StableExpenseSource|null>{
 return readSource(env,job,claim,{kind:'final-handoff'});
}

/** Confirmed source for one exact, verified PUBLISH handoff. Read only. */
export async function readPublicationHandoffExpenseSource(env:Env,job:SheetsSyncJob,claim:string,transitionId:string):Promise<StableExpenseSource|null>{
 if(!transitionId)return null;
 return readSource(env,job,claim,{kind:'publication-handoff',transitionId});
}

/** Read the source of an exact completed pilot admission without acquiring a claim. */
export async function readCompletedPilotExpenseSource(env:Env,job:SheetsSyncJob,jobId:string,epochId:string):Promise<StableExpenseSource|null>{
 return readSource(env,job,null,{kind:'completed-pilot',jobId,epochId});
}

export const historicalExpensePreflightReviewReason='HISTORICAL_EXPENSE_PREFLIGHT_UNVERIFIED';
/** Re-read the exact isolated canary v1 source after its FINAL transaction released the claim. */
export async function readCompletedCanaryExpenseSource(env:Env,job:SheetsSyncJob,jobId:string,epochId:string,operation:string):Promise<StableExpenseSource|null>{
 if(env.APP_ENV!=='uat'||env.RUNTIME_MODE!=='shadow'||job.entityVersion!==1||!operation)return null;
 return readSource(env,job,operation,{kind:'completed-canary',jobId,epochId});
}

/** Read a held v1 source without acquiring a lease or granting write authority. */
export function readHeldPreCutoverExpenseSource(env:Env,job:SheetsSyncJob,jobId:string,afterAdmission=false):Promise<StableExpenseSource|null>{
 if(job.entityVersion!==1||!jobId)return Promise.resolve(null);
 return readSource(env,job,null,{kind:'held-pre-cutover',jobId,afterAdmission});
}

/** Read the current confirmed source behind an exact verified expense digest. */
export async function readVerifiedExpenseNeighbor(env:Env,job:SheetsSyncJob,sourceDigest:string):Promise<StableExpenseSource|null>{
 const source=await readSource(env,job,null,{kind:'verified-neighbor',sourceDigest});
 return source?.digest===sourceDigest?source:null;
}

/** Absence must also cover item IDs owned by linked documents. Those items
 * are only evidence here and are outside the expense projection plan. */
export async function readHistoricalExpenseItemIds(env:Env,source:StableExpenseSource):Promise<string[]>{
 const db=env.DB,book=env.GOOGLE_SPREADSHEET_ID;
 const documentIds=source.documents.map(d=>d.document_id);
 const rows=await db.prepare(`SELECT i.item_id FROM stable_source_revision r
  LEFT JOIN expense_document_items i ON i.expense_id=? OR i.document_id IN (SELECT value FROM json_each(?))
  WHERE r.singleton=1 AND r.revision=? ORDER BY i.item_id LIMIT 501`)
  .bind(source.expense.expense_id,JSON.stringify(documentIds),source.revision).all<{item_id:string|null}>();
 if(env.DB!==db||env.GOOGLE_SPREADSHEET_ID!==book||rows.success!==true||!Array.isArray(rows.results)||
    rows.results.length<1||rows.results.length>500)throw Error('HISTORICAL_EXPENSE_ITEM_IDS_UNVERIFIED');
 if(rows.results.length===1&&rows.results[0]!.item_id===null)return [];
 return rows.results.map(({item_id})=>{
  if(typeof item_id!=='string'||!/^item_[A-Za-z0-9_-]{1,128}$/.test(item_id))throw Error('HISTORICAL_EXPENSE_ITEM_IDS_UNVERIFIED');
  return item_id;
 });
}

async function readSource(env:Env,job:SheetsSyncJob,claim:string|null,mode:ReleaseBDailyVerification|ReleaseBDailyReadyVerification|ReleaseBRawVerification|ReleaseBRawReadyVerification|ReleaseBDetailAdmission|ReleaseBDetailPause|ReleaseBFinalPause|ReleaseBFinalProof|ReleaseBFinalClose|ReleaseCAfterB|ReleaseCPause|ReleaseCAfterBAdoption|ReleaseCDaily|ReleaseCDailyProof|ReleaseCDailyReady|ReleaseCRawAdmission|ReleaseCRawPause|ReleaseCRawLedger|ReleaseCRawProof|ReleaseCRawReady|ReleaseCDetailAdmission|ReleaseCDetailPause|ReleaseCRecurringDetailPause|ReleaseCRecurringDetailLedger|ReleaseCRecurringDetailReady|ReleaseCRecurringDetailContinuation|ReleaseCDetailLedger|ReleaseCDetailProof|ReleaseCDetailReady|ReleaseCDetailContinuation|ReleaseCFinalAdmission|ReleaseCFinalNotice|ReleaseBDetailProof|ReleaseBDetailReady|ReleaseBDetailContinuation|ReleaseBFinalAdmission|{kind:'leased';lease:string}|{kind:'review';authority:NormalNoticeAuthority}|{kind:'ledger-review';projection:'EXPENSE_RAW'|'DETAIL';entity:string;authority:NormalNoticeAuthority}|{kind:'final-handoff'}|{kind:'publication-handoff';transitionId:string}|{kind:'observed-incident';sourceDigest:string;marker:string;state:'IN_FLIGHT'|'VERIFIED';reason:ObservedDailyReason}|{kind:'completed-pilot';jobId:string;epochId:string}|{kind:'completed-canary';jobId:string;epochId:string}|{kind:'held-pre-cutover';jobId:string;afterAdmission:boolean}|{kind:'verified-neighbor';sourceDigest:string}):Promise<StableExpenseSource|null>{
 const db=env.DB,book=env.GOOGLE_SPREADSHEET_ID;
 if(job.kind!=='SHEETS_SYNC'||job.entityType!=='EXPENSE'||!/^exp_[A-Za-z0-9_-]{1,128}$/.test(job.entityKey)||!Number.isSafeInteger(job.entityVersion)||job.entityVersion<1||!book||
   (mode.kind!=='completed-pilot'&&mode.kind!=='held-pre-cutover'&&mode.kind!=='verified-neighbor'&&!claim)||(mode.kind==='leased'&&!mode.lease))return null;
 const authority=mode.kind==='release-b-daily-ready'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_ready_authority b WHERE b.spreadsheet_id=? AND b.expense_id=e.expense_id
      AND b.source_version=e.version AND b.trace_id=? AND b.claim_token=? AND b.round_id=? AND b.grant_digest=?
      AND b.proof_digest=? AND b.external_fence_digest=? AND b.ready_worker_version=? AND b.reader_digest=?)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_ready_integrity)`
  :mode.kind==='release-b-daily-proof'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_proof_candidates p WHERE p.spreadsheet_id=? AND p.expense_id=e.expense_id
      AND p.source_version=e.version AND p.trace_id=? AND p.claim_token=? AND p.round_id=? AND p.grant_digest=?
      AND p.request_digest=? AND p.verification_worker_version=? AND p.reader_digest=?)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_b_daily_proof_integrity)`
  :mode.kind==='release-b-raw-proof'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_proof_authority p WHERE p.spreadsheet_id=? AND p.expense_id=e.expense_id
      AND p.source_version=e.version AND p.trace_id=? AND p.raw_operation_token=? AND p.round_id=? AND p.proof_grant_digest=?
      AND p.ledger_request_digest=? AND p.ledger_dispatch_token=? AND p.proof_worker=? AND p.proof_reader=? AND p.proof_fence=?)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_proof_integrity)`
  :mode.kind==='release-b-raw-ready'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_authority p WHERE p.spreadsheet_id=? AND p.expense_id=e.expense_id
      AND p.source_version=e.version AND p.trace_id=? AND p.raw_operation_token=? AND p.round_id=? AND p.ready_grant_digest=?
      AND p.raw_proof_digest=? AND p.ready_worker=? AND p.ready_reader=? AND p.ready_fence=?)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_b_raw_ready_integrity)`
  :mode.kind==='release-b-detail-admission'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_authority p WHERE p.spreadsheet_id=? AND p.expense_id=e.expense_id
      AND p.source_version=e.version AND p.trace_id=? AND p.raw_operation_token=? AND p.round_id=? AND p.detail_grant_digest=?
      AND p.detail_ready_digest=? AND p.detail_worker=? AND p.detail_reader=? AND p.detail_fence=?)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_admission_integrity)`
  :mode.kind==='release-b-final-admission'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_b_final_admission_authority p WHERE p.spreadsheet_id=? AND p.expense_id=e.expense_id
      AND p.source_version=e.version AND p.trace_id=? AND p.operation_token=? AND p.round_id=? AND p.final_admission_grant_digest=?
      AND p.plan_digest=? AND p.ready_digest=? AND p.source_stage=? AND p.final_admission_worker=? AND p.final_admission_reader=?
      AND p.final_admission_fence=?)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_admission_integrity)`
  :mode.kind==='release-b-detail-continuation'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_authority p WHERE p.spreadsheet_id=? AND p.expense_id=e.expense_id
      AND p.source_version=e.version AND p.trace_id=? AND p.operation_token=? AND p.round_id=? AND p.continuation_grant_digest=?
      AND p.plan_digest=? AND p.observation_digest=? AND p.continuation_worker=? AND p.continuation_reader=? AND p.continuation_fence=?)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_continuation_integrity)`
  :mode.kind==='release-b-detail-ready'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_authority p WHERE p.spreadsheet_id=? AND p.expense_id=e.expense_id
      AND p.source_version=e.version AND p.trace_id=? AND p.operation_token=? AND p.round_id=? AND p.ready_grant_digest=?
      AND p.plan_digest=? AND p.detail_proof_digest=? AND p.ready_worker=? AND p.ready_reader=? AND p.ready_fence=? AND p.mode=?)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_ready_integrity)`
  :mode.kind==='release-b-detail-proof'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proof_authority p WHERE p.spreadsheet_id=? AND p.expense_id=e.expense_id
      AND p.source_version=e.version AND p.trace_id=? AND p.operation_token=? AND p.round_id=? AND p.proof_grant_digest=?
      AND p.plan_digest=? AND p.ledger_request_digest=? AND p.ledger_dispatch_token=? AND p.proof_worker=? AND p.proof_reader=?
      AND p.proof_fence=? AND p.ledger_state='IN_FLIGHT')
      AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_proof_integrity)`
  :mode.kind==='release-c-after-b'
  ?`EXISTS(SELECT 1 FROM ${mode.authority?'serial_pilot_release_c_after_b_authority':'serial_pilot_release_c_after_b_scope'} p
      WHERE p.spreadsheet_id=? AND p.${mode.role==='B'?'expense_id':'c_expense_id'}=e.expense_id
      AND e.version=1 AND p.${mode.role==='B'?'trace_id':'c_trace_id'}=? AND p.close_token=? AND p.round_id=? AND p.close_digest=? AND p.c_job_id=?
      ${mode.authority?'AND p.successor_grant_digest=? AND p.successor_worker=? AND p.successor_reader=? AND p.successor_fence=?':''})
      AND EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_integrity)`
  :mode.kind==='release-c-pause'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_authority p
      WHERE p.spreadsheet_id=? AND p.${mode.role==='B'?'expense_id':'c_expense_id'}=e.expense_id
      AND e.version=1 AND p.${mode.role==='B'?'trace_id':'c_trace_id'}=? AND p.c_claim_token=? AND p.round_id=? AND p.c_job_id=?
      AND p.receipt_digest=? AND p.pause_grant_digest=? AND p.pause_worker=? AND p.pause_reader=? AND p.pause_fence=? AND p.mode=?)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_c_pause_integrity)`
  :mode.kind==='release-c-after-b-adoption'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoption_authority p
      WHERE p.spreadsheet_id=? AND p.${mode.role==='B'?'expense_id':'c_expense_id'}=e.expense_id
      AND e.version=1 AND p.${mode.role==='B'?'trace_id':'c_trace_id'}=? AND p.c_claim_token=? AND p.round_id=? AND p.c_job_id=?
      AND p.receipt_digest=? AND p.c_pause_digest=? AND p.adoption_grant_digest=? AND p.adoption_worker=?
      AND p.adoption_writer=? AND p.adoption_fence=?)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoption_integrity)`
  :mode.kind==='release-c-daily'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_authority a WHERE a.spreadsheet_id=? AND a.c_expense_id=e.expense_id
      AND e.version=1 AND a.c_trace_id=? AND a.c_claim_token=? AND a.round_id=? AND a.adoption_digest=? AND a.lease_token=?
      AND a.daily_grant_digest=? AND a.daily_worker=? AND a.daily_writer=? AND a.daily_fence=?)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_integrity)`
  :mode.kind==='release-c-daily-proof'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_proof_authority a WHERE a.spreadsheet_id=? AND a.c_expense_id=e.expense_id
      AND e.version=1 AND a.c_trace_id=? AND a.c_claim_token=? AND a.round_id=? AND a.adoption_digest=? AND a.lease_token=?
      AND a.dispatch_token=? AND a.request_digest=? AND a.proof_grant_digest=? AND a.proof_worker=? AND a.proof_reader=? AND a.proof_fence=?)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_proof_integrity)`
  :mode.kind==='release-c-daily-ready'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_authority a WHERE a.spreadsheet_id=? AND a.c_expense_id=e.expense_id
      AND e.version=1 AND a.c_trace_id=? AND a.c_claim_token=? AND a.round_id=? AND a.adoption_digest=? AND a.lease_token=?
      AND a.proof_digest=? AND a.ready_grant_digest=? AND a.ready_worker=? AND a.ready_reader=? AND a.ready_fence=? AND a.mode=?)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_c_daily_ready_integrity)`
  :mode.kind==='release-c-raw-admission'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_authority a WHERE a.spreadsheet_id=? AND a.c_expense_id=e.expense_id
      AND e.version=1 AND a.c_trace_id=? AND a.c_claim_token=? AND a.round_id=? AND a.c_job_id=? AND a.c_ready_digest=?
      AND a.raw_grant_digest=? AND a.raw_worker=? AND a.raw_reader=? AND a.raw_fence=?)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_integrity)`
  :mode.kind==='release-c-raw-pause'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_authority a WHERE a.spreadsheet_id=? AND a.c_expense_id=e.expense_id
      AND e.version=1 AND a.c_trace_id=? AND a.raw_operation_token=? AND a.round_id=? AND a.c_job_id=? AND a.raw_receipt_digest=?
      AND a.raw_lease_token=? AND a.pause_grant_digest=? AND a.pause_worker=? AND a.pause_reader=? AND a.pause_fence=? AND a.mode=?)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_pause_integrity)`
  :mode.kind==='release-c-raw-ledger'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_authority a WHERE a.spreadsheet_id=? AND a.c_expense_id=e.expense_id
      AND e.version=1 AND a.c_trace_id=? AND a.raw_operation_token=? AND a.round_id=? AND a.c_job_id=? AND a.raw_pause_digest=?
      AND a.raw_lease_token=? AND a.ledger_grant_digest=? AND a.ledger_worker=? AND a.ledger_writer=? AND a.ledger_fence=?)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ledger_integrity)`
  :mode.kind==='release-c-raw-proof'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_proof_authority a WHERE a.spreadsheet_id=? AND a.c_expense_id=e.expense_id
      AND e.version=1 AND a.c_trace_id=? AND a.raw_operation_token=? AND a.round_id=? AND a.c_job_id=? AND a.raw_pause_digest=?
      AND a.raw_lease_token=? AND a.ledger_prepare_token=? AND a.ledger_dispatch_token=? AND a.ledger_request_digest=? AND a.raw_proof_grant_digest=?
      AND a.raw_proof_worker=? AND a.raw_proof_reader=? AND a.raw_proof_fence=?)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_proof_integrity)`
  :mode.kind==='release-c-raw-ready'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_authority a WHERE a.spreadsheet_id=? AND a.c_expense_id=e.expense_id
      AND e.version=1 AND a.c_trace_id=? AND a.raw_operation_token=? AND a.round_id=? AND a.c_job_id=? AND a.raw_proof_digest=?
      AND a.raw_lease_token=? AND a.ready_grant_digest=? AND a.ready_worker=? AND a.ready_reader=? AND a.ready_fence=? AND a.mode=?)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_c_raw_ready_integrity)`
  :mode.kind==='release-c-detail-admission'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_admission_authority a WHERE a.spreadsheet_id=? AND a.c_expense_id=e.expense_id
      AND e.version=1 AND a.c_trace_id=? AND a.raw_operation_token=? AND a.round_id=? AND a.c_job_id=? AND a.raw_ready_digest=?
      AND a.raw_lease_token=? AND a.detail_grant_digest=? AND a.detail_worker=? AND a.detail_reader=? AND a.detail_fence=?)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_admission_integrity)`
  :mode.kind==='release-c-detail-pause'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_authority a WHERE a.spreadsheet_id=? AND a.c_expense_id=e.expense_id
      AND e.version=1 AND a.c_trace_id=? AND a.operation_token=? AND a.round_id=? AND a.c_job_id=? AND a.receipt_digest=?
      AND a.plan_digest=? AND a.lease_token=? AND a.stage_index=? AND a.first_item_id=? AND a.pause_grant_digest=?
      AND a.pause_worker=? AND a.pause_reader=? AND a.pause_fence=? AND a.mode=?)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_pause_integrity)`
  :mode.kind==='release-c-detail-ledger'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_authority a WHERE a.spreadsheet_id=? AND a.c_expense_id=e.expense_id
      AND e.version=1 AND a.c_trace_id=? AND a.operation_token=? AND a.round_id=? AND a.c_job_id=? AND a.receipt_digest=?
      AND a.plan_digest=? AND a.detail_pause_digest=? AND a.lease_token=? AND a.stage_index=? AND a.first_item_id=?
      AND a.ledger_grant_digest=? AND a.ledger_worker=? AND a.ledger_writer=? AND a.ledger_fence=?)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ledger_integrity)`
  :mode.kind==='release-c-detail-proof'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_proof_authority a WHERE a.spreadsheet_id=? AND a.c_expense_id=e.expense_id
      AND e.version=1 AND a.c_trace_id=? AND a.operation_token=? AND a.round_id=? AND a.c_job_id=? AND a.receipt_digest=?
      AND a.plan_digest=? AND a.detail_pause_digest=? AND a.lease_token=? AND a.stage_index=? AND a.first_item_id=?
      AND a.ledger_prepare_token=? AND a.ledger_dispatch_token=? AND a.ledger_request_digest=? AND a.detail_proof_grant_digest=?
      AND a.detail_proof_worker=? AND a.detail_proof_reader=? AND a.detail_proof_fence=?)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_proof_integrity)`
  :mode.kind==='release-c-detail-ready'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ready_authority a WHERE a.spreadsheet_id=? AND a.c_expense_id=e.expense_id
      AND e.version=1 AND a.c_trace_id=? AND a.operation_token=? AND a.round_id=? AND a.c_job_id=? AND a.receipt_digest=?
      AND a.plan_digest=? AND a.detail_pause_digest=? AND a.lease_token=? AND a.stage_index=? AND a.first_item_id=?
      AND a.detail_proof_digest=? AND a.ready_grant_digest=? AND a.ready_worker=? AND a.ready_reader=? AND a.ready_fence=? AND a.mode=?)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_ready_integrity)`
  :mode.kind==='release-c-detail-continuation'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_authority a WHERE a.spreadsheet_id=? AND a.c_expense_id=e.expense_id
      AND e.version=1 AND a.c_trace_id=? AND a.operation_token=? AND a.round_id=? AND a.c_job_id=? AND a.receipt_digest=?
      AND a.plan_digest=? AND a.prior_ready_digest=? AND a.detail_proof_digest=? AND a.lease_token=? AND a.stage_index=? AND a.first_item_id=?
      AND a.continuation_grant_digest=? AND a.continuation_worker=? AND a.continuation_reader=? AND a.continuation_fence=?)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_continuation_integrity)`
  :mode.kind==='release-c-detail-recurring-continuation'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_continuation_authority a
      WHERE a.spreadsheet_id=? AND a.c_expense_id=e.expense_id AND e.version=1 AND a.c_trace_id=? AND a.operation_token=?
      AND a.round_id=? AND a.c_job_id=? AND a.receipt_digest=? AND a.plan_digest=? AND a.continuation_digest=?
      AND a.prior_ready_digest=? AND a.detail_proof_digest=? AND a.lease_token=? AND a.stage_index=? AND a.item_id=?
      AND a.continuation_grant_digest=? AND a.continuation_worker=? AND a.continuation_reader=? AND a.continuation_fence=?)`
  :mode.kind==='release-c-detail-recurring-ready'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ready_authority a WHERE a.spreadsheet_id=? AND a.c_expense_id=e.expense_id
      AND e.version=1 AND a.c_trace_id=? AND a.operation_token=? AND a.round_id=? AND a.c_job_id=? AND a.receipt_digest=?
      AND a.plan_digest=? AND a.continuation_digest=? AND a.detail_pause_digest=? AND a.lease_token=? AND a.stage_index=? AND a.item_id=?
      AND a.detail_proof_digest=? AND a.ready_grant_digest=? AND a.ready_worker=? AND a.ready_reader=? AND a.ready_fence=? AND a.mode=?)`
  :mode.kind==='release-c-detail-recurring-ledger'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_ledger_authority a WHERE a.spreadsheet_id=? AND a.c_expense_id=e.expense_id
      AND e.version=1 AND a.c_trace_id=? AND a.operation_token=? AND a.round_id=? AND a.c_job_id=? AND a.receipt_digest=?
      AND a.plan_digest=? AND a.continuation_digest=? AND a.detail_pause_digest=? AND a.lease_token=? AND a.stage_index=? AND a.item_id=?
      AND a.ledger_grant_digest=? AND a.ledger_worker=? AND a.ledger_actor=? AND a.ledger_fence=? AND a.mode=?)`
  :mode.kind==='release-c-detail-recurring-pause'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_c_detail_recurring_pause_authority a WHERE a.spreadsheet_id=? AND a.c_expense_id=e.expense_id
      AND e.version=1 AND a.c_trace_id=? AND a.operation_token=? AND a.round_id=? AND a.c_job_id=? AND a.receipt_digest=?
      AND a.plan_digest=? AND a.continuation_digest=? AND a.lease_token=? AND a.stage_index=? AND a.item_id=? AND a.pause_grant_digest=?
      AND a.pause_worker=? AND a.pause_reader=? AND a.pause_fence=? AND a.mode=?)`
  :mode.kind==='release-c-final-admission'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_c_final_unconsumed_hold a
      JOIN serial_pilot_release_c_final_admission_grants g ON g.round_id=a.round_id AND g.spreadsheet_id=a.spreadsheet_id
        AND g.c_job_id=a.c_job_id AND g.operation_token=a.operation_token AND g.lease_token=a.lease_token
      WHERE a.spreadsheet_id=? AND a.c_expense_id=e.expense_id AND e.version=1 AND a.c_trace_id=?
        AND a.operation_token=? AND a.round_id=? AND a.c_job_id=? AND g.receipt_digest=? AND g.plan_digest=?
        AND g.predecessor=? AND g.cursor_digest=? AND g.lease_token=? AND g.grant_digest=? AND g.worker_version=?
        AND g.reader_digest=? AND g.external_fence_digest=? AND g.revoked_at IS NULL
        AND g.approved_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now') AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))`
  :mode.kind==='release-c-final-notice'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_c_final_notice_authority p WHERE p.spreadsheet_id=? AND p.c_expense_id=e.expense_id
    AND e.version=1 AND p.c_trace_id=? AND p.operation_token=? AND p.round_id=? AND p.c_job_id=? AND p.admission_token=?
    AND p.admission_digest=? AND p.lease_token=? AND p.phase=? AND p.mode=? AND p.notice_grant_digest=?
    AND p.worker_version=? AND p.reader_digest=? AND p.external_fence_digest=?)`
  :mode.kind==='release-b-final-close'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_authority p WHERE p.spreadsheet_id=? AND p.expense_id=e.expense_id
      AND p.source_version=e.version AND p.trace_id=? AND p.operation_token=? AND p.round_id=? AND p.close_grant_digest=?
      AND p.plan_digest=? AND p.pause_digest=? AND p.seal_token=? AND p.proof_digest=? AND p.admission_token=?
      AND p.close_worker=? AND p.close_reader=? AND p.close_fence=? AND p.mode=?)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_close_integrity)`
  :mode.kind==='release-b-final-proof'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proof_authority p WHERE p.spreadsheet_id=? AND p.expense_id=e.expense_id
      AND p.source_version=e.version AND p.trace_id=? AND p.operation_token=? AND p.round_id=? AND p.final_proof_grant_digest=?
      AND p.plan_digest=? AND p.pause_digest=? AND p.admission_token=? AND p.final_proof_worker=? AND p.final_proof_reader=?
      AND p.final_proof_fence=?)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_proof_integrity)`
  :mode.kind==='release-b-final-pause'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_authority p WHERE p.spreadsheet_id=? AND p.expense_id=e.expense_id
      AND p.source_version=e.version AND p.trace_id=? AND p.operation_token=? AND p.round_id=? AND p.pause_grant_digest=?
      AND p.plan_digest=? AND p.predecessor_ready_digest=? AND p.admission_token=? AND p.pause_worker=? AND p.pause_reader=?
      AND p.pause_fence=? AND p.mode=?)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_b_final_pause_integrity)`
  :mode.kind==='release-b-detail-pause'
  ?`EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_authority p WHERE p.spreadsheet_id=? AND p.expense_id=e.expense_id
      AND p.source_version=e.version AND p.trace_id=? AND p.operation_token=? AND p.round_id=? AND p.pause_grant_digest=?
      AND p.plan_digest=? AND p.pause_worker=? AND p.pause_reader=? AND p.pause_fence=?)
      AND EXISTS(SELECT 1 FROM serial_pilot_release_b_detail_pause_integrity)`
  :mode.kind==='held-pre-cutover'
  ?`EXISTS(SELECT 1 FROM sync_jobs j WHERE j.entity_type='EXPENSE' AND j.entity_key=e.expense_id AND j.entity_version=e.version
    AND j.job_id=? AND j.status='REVIEW' AND j.last_error=? AND j.attempt_count=?
    AND j.lease_token IS NULL AND j.lease_until IS NULL)`
  :mode.kind==='verified-neighbor'
  ?`EXISTS(SELECT 1 FROM stable_projection_writes p WHERE p.spreadsheet_id=? AND p.entity_type='EXPENSE' AND p.entity_id=e.expense_id
    AND p.source_version=e.version AND p.source_digest=? AND p.projection='DAILY' AND p.state='VERIFIED')`
  :mode.kind==='leased'
  ?`EXISTS(SELECT 1 FROM sync_jobs j WHERE j.entity_type='EXPENSE' AND j.entity_key=e.expense_id AND j.entity_version=e.version AND j.status='PROCESSING' AND j.lease_token=? AND j.lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')) AND EXISTS(SELECT 1 FROM stable_workbook_claims c WHERE c.spreadsheet_id=? AND c.operation_token=? AND c.state='HELD')`
  :mode.kind==='completed-pilot'
  ?`EXISTS(SELECT 1 FROM sync_jobs j JOIN stable_recovery_epochs ep ON ep.spreadsheet_id=? AND ep.epoch_id=?
    AND ep.target_type=j.entity_type AND ep.target_key=j.entity_key AND ep.target_version=j.entity_version
    JOIN continuous_normal_recovery_admissions a ON a.epoch_id=ep.epoch_id AND a.spreadsheet_id=ep.spreadsheet_id
      AND a.expense_id=ep.target_key AND a.source_version=ep.target_version
    WHERE j.job_id=? AND j.trace_id=? AND j.entity_type='EXPENSE' AND j.entity_key=e.expense_id AND j.entity_version=e.version
      AND j.status='COMPLETED' AND j.lease_token IS NULL AND j.lease_until IS NULL AND ep.state='COMPLETE')`
  :mode.kind==='completed-canary'
  ?`EXISTS(SELECT 1 FROM sync_jobs j JOIN stable_recovery_epochs ep ON ep.spreadsheet_id=? AND ep.epoch_id=?
    AND ep.target_type=j.entity_type AND ep.target_key=j.entity_key AND ep.target_version=j.entity_version
    JOIN stable_recovery_operations o ON o.epoch_id=ep.epoch_id AND o.operation_token=? AND o.state='VERIFIED'
    JOIN continuous_canary_operator c ON c.spreadsheet_id=ep.spreadsheet_id AND c.expense_id=j.entity_key AND c.trace_id=j.trace_id
    WHERE j.job_id=? AND j.trace_id=? AND j.entity_type='EXPENSE' AND j.entity_key=e.expense_id AND j.entity_version=1
      AND j.status='COMPLETED' AND j.lease_token IS NULL AND j.lease_until IS NULL AND ep.state='COMPLETE'
      AND NOT EXISTS(SELECT 1 FROM stable_workbook_claims w WHERE w.spreadsheet_id=ep.spreadsheet_id))`
  :mode.kind==='observed-incident'
  ?`EXISTS(SELECT 1 FROM sync_jobs j WHERE j.entity_type='EXPENSE' AND j.entity_key=e.expense_id AND j.entity_version=e.version AND j.status='REVIEW' AND j.last_error='STABLE_SYNC_REVIEW' AND j.lease_token IS NULL AND j.lease_until IS NULL) AND EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN stable_projection_writes p ON p.spreadsheet_id=c.spreadsheet_id AND p.entity_type='EXPENSE' AND p.entity_id=e.expense_id AND p.projection='DAILY' AND p.source_version=e.version AND p.operation_token=c.operation_token AND p.state=? JOIN continuous_daily_write_evidence w ON w.spreadsheet_id=p.spreadsheet_id AND w.entity_id=p.entity_id AND w.source_version=p.source_version AND w.source_digest=p.source_digest AND w.operation_token=p.operation_token AND w.sheet_id=p.sheet_id AND w.sheet_name=p.sheet_name JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=w.spreadsheet_id AND m.sheet_id=w.sheet_id AND m.entity_id=w.entity_id AND m.source_version=w.source_version AND m.operation_token=w.operation_token AND m.marker=w.marker WHERE w.source_digest=? AND w.marker=? AND c.spreadsheet_id=? AND c.operation_token=? AND c.state='REVIEW' AND c.phase='OPERATION' AND c.review_reason=? AND (SELECT count(*) FROM stable_workbook_claims)=1) AND NOT EXISTS(SELECT 1 FROM sync_jobs WHERE status='PROCESSING') AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox WHERE status='PROCESSING') AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs WHERE state IN ('ARMED','REVIEW')) AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes x WHERE x.spreadsheet_id=? AND x.entity_type='EXPENSE' AND (x.entity_id=e.expense_id OR substr(x.entity_id,1,length(e.expense_id)+1)=e.expense_id||'|'))`
  :mode.kind==='publication-handoff'
  ?`EXISTS(SELECT 1 FROM sync_jobs j WHERE j.entity_type='EXPENSE' AND j.entity_key=e.expense_id AND j.entity_version=e.version AND ${reviewedJobState('j','HANDOFF')}) AND EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN stable_recovery_epochs epoch ON epoch.spreadsheet_id=c.spreadsheet_id JOIN stable_recovery_operations op ON op.epoch_id=epoch.epoch_id AND op.operation_token=c.operation_token JOIN continuous_publication_intents i ON i.spreadsheet_id=c.spreadsheet_id AND i.claim_token=c.operation_token JOIN continuous_publication_markers m ON m.transition_id=i.transition_id AND m.spreadsheet_id=i.spreadsheet_id AND m.entity_id=i.entity_id AND m.version=i.source_version AND m.marker=i.after_value JOIN continuous_normal_notice_handoffs h ON h.spreadsheet_id=i.spreadsheet_id AND h.operation_token=i.claim_token AND h.projection='PUBLICATION' AND h.journal_entity=i.transition_id AND h.operation_kind='CONFIRM' AND h.expense_id=i.entity_id AND h.source_version=i.source_version WHERE i.transition_id=? AND c.spreadsheet_id=? AND c.operation_token=? AND ${reviewedClaimState('c','HANDOFF')} AND epoch.state='ARMED' AND epoch.target_type='EXPENSE' AND epoch.target_key=e.expense_id AND epoch.target_version=e.version AND op.state='ADMITTED' AND i.entity_id=e.expense_id AND i.source_version=e.version AND i.kind='PUBLISH' AND i.state='VERIFIED' AND m.state='PUBLISHED')`
  :mode.kind==='final-handoff'
  ?`EXISTS(SELECT 1 FROM sync_jobs j WHERE j.entity_type='EXPENSE' AND j.entity_key=e.expense_id AND j.entity_version=e.version AND ${reviewedJobState('j','HANDOFF')}) AND EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN continuous_normal_notice_handoffs h ON h.spreadsheet_id=c.spreadsheet_id AND h.operation_token=c.operation_token JOIN continuous_final_notice_evidence z ON z.operation_token=h.operation_token AND z.spreadsheet_id=h.spreadsheet_id WHERE c.spreadsheet_id=? AND c.operation_token=? AND ${reviewedClaimState('c','HANDOFF')} AND h.projection='FINAL' AND h.operation_kind='CONFIRM' AND h.expense_id=e.expense_id AND h.source_version=e.version AND z.expense_id=h.expense_id AND z.source_version=h.source_version AND z.operation_kind=h.operation_kind)`
  :mode.kind==='ledger-review'
  ?`EXISTS(SELECT 1 FROM sync_jobs j WHERE j.entity_type='EXPENSE' AND j.entity_key=e.expense_id AND j.entity_version=e.version AND ${reviewedJobState('j',mode.authority)}) AND EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN stable_recovery_epochs epoch ON epoch.spreadsheet_id=c.spreadsheet_id JOIN stable_recovery_operations op ON op.epoch_id=epoch.epoch_id AND op.operation_token=c.operation_token JOIN stable_projection_writes p ON p.spreadsheet_id=c.spreadsheet_id AND p.entity_type='EXPENSE' AND p.entity_id=? AND p.projection=? AND p.source_version=e.version AND p.operation_token=c.operation_token JOIN continuous_ledger_write_evidence proof ON proof.spreadsheet_id=p.spreadsheet_id AND proof.entity_id=p.entity_id AND proof.projection=p.projection AND proof.operation_kind='CONFIRM' AND proof.source_version=p.source_version AND proof.operation_token=p.operation_token WHERE c.spreadsheet_id=? AND c.operation_token=? AND ${reviewedClaimState('c',mode.authority)} AND epoch.state IN ('ARMED','REVIEW') AND epoch.target_type='EXPENSE' AND epoch.target_key=e.expense_id AND epoch.target_version=e.version AND op.state='ADMITTED' AND p.state IN ('IN_FLIGHT','VERIFIED'))`
  :`EXISTS(SELECT 1 FROM sync_jobs j WHERE j.entity_type='EXPENSE' AND j.entity_key=e.expense_id AND j.entity_version=e.version AND ${reviewedJobState('j',mode.authority)}) AND EXISTS(SELECT 1 FROM stable_workbook_claims c JOIN stable_recovery_epochs epoch ON epoch.spreadsheet_id=c.spreadsheet_id JOIN stable_recovery_operations op ON op.epoch_id=epoch.epoch_id AND op.operation_token=c.operation_token JOIN stable_projection_writes p ON p.spreadsheet_id=c.spreadsheet_id AND p.entity_type='EXPENSE' AND p.entity_id=e.expense_id AND p.projection='DAILY' AND p.source_version=e.version AND p.operation_token=c.operation_token JOIN continuous_daily_write_evidence proof ON proof.spreadsheet_id=p.spreadsheet_id AND proof.entity_id=p.entity_id AND proof.source_version=p.source_version AND proof.operation_token=p.operation_token WHERE c.spreadsheet_id=? AND c.operation_token=? AND ${reviewedClaimState('c',mode.authority)} AND epoch.state IN ('ARMED','REVIEW') AND epoch.target_type='EXPENSE' AND epoch.target_key=e.expense_id AND epoch.target_version=e.version AND op.state='ADMITTED' AND p.state IN ('IN_FLIGHT','VERIFIED'))`;
 const args=mode.kind==='release-b-daily-ready'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.grantDigest,
     mode.proofDigest,mode.externalFenceDigest,mode.worker,mode.reader]
  :mode.kind==='release-b-daily-proof'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.grantDigest,mode.requestDigest,mode.worker,mode.reader]
  :mode.kind==='release-b-raw-proof'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.grantDigest,mode.requestDigest,
     mode.dispatchToken,mode.worker,mode.reader,mode.externalFenceDigest]
  :mode.kind==='release-b-raw-ready'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.grantDigest,mode.proofDigest,
     mode.worker,mode.reader,mode.externalFenceDigest]
  :mode.kind==='release-b-detail-admission'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.grantDigest,mode.readyDigest,
     mode.worker,mode.reader,mode.externalFenceDigest]
  :mode.kind==='release-b-final-admission'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.grantDigest,mode.planDigest,
     mode.readyDigest,mode.sourceStage,mode.worker,mode.reader,mode.externalFenceDigest]
  :mode.kind==='release-b-detail-continuation'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.grantDigest,mode.planDigest,
     mode.readyDigest,mode.worker,mode.reader,mode.externalFenceDigest]
  :mode.kind==='release-b-detail-ready'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.grantDigest,mode.planDigest,mode.proofDigest,
     mode.worker,mode.reader,mode.externalFenceDigest,mode.mode]
  :mode.kind==='release-b-detail-proof'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.grantDigest,mode.planDigest,mode.requestDigest,
     mode.dispatchToken,mode.worker,mode.reader,mode.externalFenceDigest]
  :mode.kind==='release-c-after-b'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.closeDigest,mode.cJobId,
     ...(mode.authority?[mode.authority.grantDigest,mode.authority.worker,mode.authority.reader,mode.authority.externalFenceDigest]:[])]
  :mode.kind==='release-c-pause'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.cJobId,mode.reservationDigest,
     mode.grantDigest,mode.worker,mode.reader,mode.externalFenceDigest,mode.mode]
  :mode.kind==='release-c-after-b-adoption'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.cJobId,mode.reservationDigest,mode.pauseDigest,
     mode.grantDigest,mode.worker,mode.writer,mode.externalFenceDigest]
  :mode.kind==='release-c-daily'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.adoptionDigest,mode.leaseToken,
     mode.grantDigest,mode.worker,mode.writer,mode.externalFenceDigest]
  :mode.kind==='release-c-daily-proof'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.adoptionDigest,mode.leaseToken,
     mode.dispatchToken,mode.requestDigest,mode.grantDigest,mode.worker,mode.reader,mode.externalFenceDigest]
  :mode.kind==='release-c-daily-ready'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.adoptionDigest,mode.leaseToken,
     mode.proofDigest,mode.grantDigest,mode.worker,mode.reader,mode.externalFenceDigest,mode.mode]
  :mode.kind==='release-c-raw-admission'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.cJobId,mode.readyDigest,mode.grantDigest,
     mode.worker,mode.reader,mode.externalFenceDigest]
  :mode.kind==='release-c-raw-pause'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.cJobId,mode.rawReceiptDigest,mode.leaseToken,
     mode.grantDigest,mode.worker,mode.reader,mode.externalFenceDigest,mode.mode]
  :mode.kind==='release-c-raw-ledger'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.cJobId,mode.pauseDigest,mode.leaseToken,
     mode.grantDigest,mode.worker,mode.writer,mode.externalFenceDigest]
  :mode.kind==='release-c-raw-proof'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.cJobId,mode.pauseDigest,mode.leaseToken,
     mode.prepareToken,mode.dispatchToken,mode.requestDigest,mode.grantDigest,mode.worker,mode.reader,mode.externalFenceDigest]
  :mode.kind==='release-c-raw-ready'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.cJobId,mode.rawProofDigest,mode.leaseToken,
     mode.grantDigest,mode.worker,mode.reader,mode.externalFenceDigest,mode.mode]
  :mode.kind==='release-c-detail-admission'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.cJobId,mode.readyDigest,mode.rawLeaseToken,
     mode.grantDigest,mode.worker,mode.reader,mode.externalFenceDigest]
  :mode.kind==='release-c-detail-pause'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.cJobId,mode.receiptDigest,mode.planDigest,mode.leaseToken,
     mode.stageIndex,mode.itemId,mode.grantDigest,mode.worker,mode.reader,mode.externalFenceDigest,mode.mode]
  :mode.kind==='release-c-detail-ledger'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.cJobId,mode.receiptDigest,mode.planDigest,
     mode.pauseDigest,mode.leaseToken,mode.stageIndex,mode.itemId,mode.grantDigest,mode.worker,mode.writer,mode.externalFenceDigest]
  :mode.kind==='release-c-detail-proof'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.cJobId,mode.receiptDigest,mode.planDigest,
     mode.pauseDigest,mode.leaseToken,mode.stageIndex,mode.itemId,mode.prepareToken,mode.dispatchToken,mode.requestDigest,
     mode.grantDigest,mode.worker,mode.reader,mode.externalFenceDigest]
  :mode.kind==='release-c-detail-ready'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.cJobId,mode.receiptDigest,mode.planDigest,
     mode.pauseDigest,mode.leaseToken,mode.stageIndex,mode.itemId,mode.proofDigest,mode.grantDigest,mode.worker,mode.reader,
     mode.externalFenceDigest,mode.mode]
  :mode.kind==='release-c-detail-continuation'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.cJobId,mode.receiptDigest,mode.planDigest,
     mode.priorReadyDigest,mode.priorProofDigest,mode.priorLeaseToken,mode.priorStageIndex,mode.priorItemId,
     mode.grantDigest,mode.worker,mode.reader,mode.externalFenceDigest]
  :mode.kind==='release-c-detail-recurring-continuation'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.cJobId,mode.receiptDigest,mode.planDigest,
     mode.continuationDigest,mode.priorReadyDigest,mode.priorProofDigest,mode.priorLeaseToken,mode.priorStageIndex,mode.priorItemId,
     mode.grantDigest,mode.worker,mode.reader,mode.externalFenceDigest]
  :mode.kind==='release-c-detail-recurring-ready'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.cJobId,mode.receiptDigest,mode.planDigest,
     mode.continuationDigest,mode.pauseDigest,mode.leaseToken,mode.stageIndex,mode.itemId,mode.proofDigest,
     mode.grantDigest,mode.worker,mode.reader,mode.externalFenceDigest,mode.mode]
  :mode.kind==='release-c-detail-recurring-ledger'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.cJobId,mode.receiptDigest,mode.planDigest,
     mode.continuationDigest,mode.pauseDigest,mode.leaseToken,mode.stageIndex,mode.itemId,mode.grantDigest,mode.worker,mode.actor,mode.externalFenceDigest,mode.mode]
  :mode.kind==='release-c-detail-recurring-pause'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.cJobId,mode.receiptDigest,mode.planDigest,
     mode.continuationDigest,mode.leaseToken,mode.stageIndex,mode.itemId,mode.grantDigest,mode.worker,mode.reader,mode.externalFenceDigest,mode.mode]
  :mode.kind==='release-c-final-admission'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.cJobId,mode.receiptDigest,
     mode.planDigest,mode.predecessor,mode.cursorDigest,mode.leaseToken,mode.grantDigest,mode.worker,mode.reader,mode.externalFenceDigest]
  :mode.kind==='release-c-final-notice'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.cJobId,mode.admissionToken,
     mode.admissionDigest,mode.leaseToken,mode.phase,mode.mode,mode.grantDigest,mode.worker,mode.reader,mode.externalFenceDigest]
  :mode.kind==='release-b-final-close'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.grantDigest,mode.planDigest,
     mode.pauseDigest,mode.proofSealToken,mode.proofDigest,mode.admissionToken,mode.worker,mode.reader,mode.externalFenceDigest,mode.mode]
  :mode.kind==='release-b-final-proof'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.grantDigest,mode.planDigest,
     mode.pauseDigest,mode.admissionToken,mode.worker,mode.reader,mode.externalFenceDigest]
  :mode.kind==='release-b-final-pause'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.grantDigest,mode.planDigest,
     mode.readyDigest,mode.admissionToken,mode.worker,mode.reader,mode.externalFenceDigest,mode.mode]
  :mode.kind==='release-b-detail-pause'
  ? [job.entityKey,job.entityVersion,job.entityKey,book,job.traceId,claim,mode.roundId,mode.grantDigest,mode.planDigest,
     mode.worker,mode.reader,mode.externalFenceDigest]
  :mode.kind==='held-pre-cutover'
  ? [job.entityKey,job.entityVersion,job.entityKey,mode.jobId,
     mode.afterAdmission?historicalExpensePreflightReviewReason:'CONTINUOUS_PRE_CUTOVER_UNRECONCILED',mode.afterAdmission?2:1]
  : mode.kind==='verified-neighbor'?[job.entityKey,job.entityVersion,job.entityKey,book,mode.sourceDigest]:mode.kind==='leased'?[job.entityKey,job.entityVersion,job.entityKey,mode.lease,book,claim]:mode.kind==='completed-pilot'?[job.entityKey,job.entityVersion,job.entityKey,book,mode.epochId,mode.jobId,job.traceId]:mode.kind==='completed-canary'?[job.entityKey,job.entityVersion,job.entityKey,book,mode.epochId,claim,mode.jobId,job.traceId]:mode.kind==='observed-incident'?[job.entityKey,job.entityVersion,job.entityKey,mode.state,mode.sourceDigest,mode.marker,book,claim,mode.reason,book]:mode.kind==='ledger-review'?[job.entityKey,job.entityVersion,job.entityKey,mode.entity,mode.projection,book,claim]:mode.kind==='publication-handoff'?[job.entityKey,job.entityVersion,job.entityKey,mode.transitionId,book,claim]:[job.entityKey,job.entityVersion,job.entityKey,book,claim];
 const statements=[
  db.prepare(`SELECT e.*,r.revision AS __stable_revision FROM expense_events e CROSS JOIN stable_source_revision r WHERE r.singleton=1 AND ${stableSourceIntegrity} AND e.expense_id=? AND e.version=? AND e.status='CONFIRMED' AND ${newStableSourcePredicate('EXPENSE')} AND ${authority}`).bind(...args),
  db.prepare('SELECT * FROM expense_document_links WHERE expense_id=? ORDER BY link_id').bind(job.entityKey),
  db.prepare('SELECT * FROM expense_documents WHERE expense_id=? OR document_id IN (SELECT document_id FROM expense_document_links WHERE expense_id=?) ORDER BY document_id').bind(job.entityKey,job.entityKey),
  db.prepare('SELECT * FROM expense_document_items WHERE expense_id=? ORDER BY created_at,item_id').bind(job.entityKey)
 ];
 try{
  const result=await db.batch(statements);if(env.DB!==db||env.GOOGLE_SPREADSHEET_ID!==book||result.length!==statements.length||result.some(r=>r.success!==true||!Array.isArray(r.results))||result[0]!.results!.length!==1)return null;
  const {__stable_revision:revision,...expense}=result[0]!.results![0] as Row,links=result[1]!.results as Row[],documents=result[2]!.results as Row[],items=result[3]!.results as Row[];
  if(!Number.isSafeInteger(revision)||Number(revision)<0||links.length>500||documents.length>500||items.length>500)return null;
  const primary=links.filter(x=>x.relation_type==='PRIMARY_PURCHASE_DOCUMENT');if(primary.length>1||primary.some(x=>!documents.some(d=>d.document_id===x.document_id)))return null;
  if(!primary.length&&documents.filter(d=>d.expense_id===job.entityKey).length>1)return null;
  // Version 1 source hashes predate migration 0070. Its provenance namespace is
  // checked separately and must not change an existing provider/source digest.
  const {serial_source_namespace: _namespace, ...digestExpense}=expense;
  const fingerprint=JSON.stringify({expense:digestExpense,links,documents,items});if(new TextEncoder().encode(fingerprint).byteLength>256000)return null;
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(fingerprint))),v=>v.toString(16).padStart(2,'0')).join('');
  return {expense,links,documents,items,revision:Number(revision),fingerprint,digest};
 }catch{return null;}
}
