import { verifyReleaseCAfterBAdoptionEvidence, type ReleaseCAfterBAdoptionEvidence } from './release-c-after-b-adoption';
import { verifyReleaseCParkedExecution } from './release-c-park-bridge';
import type { ReleaseCPauseEvidence } from './release-c-pause';

type ProviderPause='close_token'|'close_digest'|'c_pause_attempt_token'|'c_pause_request_digest'|'c_pause_dispatch_token';
export type ReleaseCExecutionEvidence =
  | ReleaseCAfterBAdoptionEvidence
  | (Omit<ReleaseCAfterBAdoptionEvidence,ProviderPause>&{[key in ProviderPause]:null});

export async function verifyReleaseCExecutionEvidence(db:D1Database,book:string,p:ReleaseCExecutionEvidence){
  if(p.close_token===null)return verifyReleaseCParkedExecution(db,book,p);
  const pause=await db.prepare(`SELECT p.* FROM serial_pilot_release_c_pause_positive p
    WHERE p.spreadsheet_id=? AND p.round_id=? AND p.receipt_digest=? AND p.c_pause_digest=? AND p.c_claim_token=?
      AND EXISTS(SELECT 1 FROM serial_pilot_release_c_after_b_adoption_integrity)`)
    .bind(book,p.round_id,p.receipt_digest,p.pause_digest,p.c_claim_token).first<ReleaseCPauseEvidence>();
  return pause&&await verifyReleaseCAfterBAdoptionEvidence(book,{
    roundId:p.round_id,fingerprint:p.incident_fingerprint,bJobId:p.b_job_id,bCloseToken:p.close_token,bCloseDigest:p.close_digest,
    cJobId:p.c_job_id,cClaimToken:p.c_claim_token,cEpochId:p.c_epoch_id,cSourceDigest:p.c_source_digest,
    reservationDigest:p.receipt_digest,pauseDigest:p.pause_digest,grantDigest:p.grant_digest,externalFenceDigest:p.external_fence_digest,
  },p,pause);
}
