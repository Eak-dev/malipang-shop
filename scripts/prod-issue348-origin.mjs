import {endNoticePhases,runEndNotice} from './prod-end-notice-437.mjs';
import detailProfile from './issue348-detail-profile.cjs';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import evidence from '../dist/admin/exact-daily-proof-evidence.js';
import settlement from '../dist/admin/exact-daily-settlement.js';
import mixedRound from '../dist/admin/serial-round-mixed-result.js';
import roundOpen from '../dist/admin/serial-round-open.js';
import roundStore from '../dist/admin/serial-round-store.js';
import {bReservationPhases,runBReservation,runBReserveAndAdopt} from './prod-issue348-b-reservation.mjs';
import {bAdoptionPhases,runBAdoption} from './prod-issue348-b-adoption.mjs';
import {bDailyPhases,runBDaily} from './prod-issue348-b-daily.mjs';
import {bDailyProofPhases,runBDailyProof} from './prod-issue348-b-daily-proof.mjs';
import {bDailyReadyPhases,runBDailyReady} from './prod-issue348-b-daily-ready.mjs';
import {bRawAdmissionPhases,runBRawAdmission} from './prod-issue348-b-raw-admission.mjs';
import {bRawPausePhases,runBRawPause} from './prod-issue348-b-raw-pause.mjs';
import {bRawSendPhases,runBRawSend} from './prod-issue348-b-raw-send.mjs';
import {bRawProofPhases,runBRawProof} from './prod-issue348-b-raw-proof.mjs';
import {bRawReadyPhases,runBRawReady} from './prod-issue348-b-raw-ready.mjs';
import {bDetailAdmissionPhases,runBDetailAdmission} from './prod-issue348-b-detail-admission.mjs';
import {bDetailPausePhases,runBDetailPause} from './prod-issue348-b-detail-pause.mjs';
import {bDetailSendPhases,runBDetailSend} from './prod-issue348-b-detail-send.mjs';
import {bDetailProofPhases,runBDetailProof} from './prod-issue348-b-detail-proof.mjs';
import {bDetailReadyPhases,runBDetailReady} from './prod-issue348-b-detail-ready.mjs';
import {bDetailContinuationPhases,runBDetailContinuation} from './prod-issue348-b-detail-continuation.mjs';
import {bFinalAdmissionPhases,runBFinalAdmission} from './prod-issue348-b-final-admission.mjs';
import {bFinalPausePhases,runBFinalPause} from './prod-issue348-b-final-pause.mjs';
import {bFinalProofPhases,runBFinalProof} from './prod-issue348-b-final-proof.mjs';
import {bFinalClosePhases,runBFinalClose} from './prod-issue348-b-final-close.mjs';
import {cAfterBPhases,runCAfterB} from './prod-issue348-c-after-b.mjs';
import {cInitialPausePhases,runCInitialPause} from './prod-issue348-c-initial-pause.mjs';
import {cFromParkPhases,runCFromPark} from './prod-issue348-c-from-park.mjs';
import {cDailySendPhases,runCDailySend} from './prod-issue348-c-daily-send.mjs';
import {cAfterBAdoptionPhases,runCAfterBAdoption} from './prod-issue348-c-after-b-adoption.mjs';
import {cParkBridgePhases,runCParkBridge} from './prod-issue348-c-park-bridge.mjs';
import {cDailyProofPhases,runCDailyProof} from './prod-issue348-c-daily-proof.mjs';
import {cDailyReadyPhases,runCDailyReady} from './prod-issue348-c-daily-ready.mjs';
import {cRawPausePhases,runCRawPause} from './prod-issue348-c-raw-pause.mjs';
import {cRawSendPhases,runCRawSend} from './prod-issue348-c-raw-send.mjs';
import {cRawProofPhases,runCRawProof} from './prod-issue348-c-raw-proof.mjs';
import {cDetailSendPhases,runCDetailSend} from './prod-issue348-c-detail-send.mjs';
import {cDetailProofPhases,runCDetailProof} from './prod-issue348-c-detail-proof.mjs';
import {cDetailReadyPhases,runCDetailReady} from './prod-issue348-c-detail-ready.mjs';
import {cDetailRecurringSendPhases,runCDetailRecurringSend} from './prod-issue348-c-detail-recurring-send.mjs';
import {cDetailRecurringProofPhases,runCDetailRecurringProof} from './prod-issue348-c-detail-recurring-proof.mjs';
import {cDetailRecurringReadyPhases,runCDetailRecurringReady} from './prod-issue348-c-detail-recurring-ready.mjs';
import {cDetailRecurringContinuationPhases,runCDetailRecurringContinuation} from './prod-issue348-c-detail-recurring-continuation.mjs';
import {roundEvidenceDb} from './prod-issue348-round-db.mjs';
import {cFinalAdmissionPhases,runCFinalAdmission} from './prod-issue348-c-final-admission.mjs';
import {cFinalNoticePhases,runCFinalNotice} from './prod-issue348-c-final-notice.mjs';
import {cDetailRecurringPausePhases,runCDetailRecurringPause} from './prod-issue348-c-detail-recurring-pause.mjs';
import {cDetailContinuationPhases,runCDetailContinuation} from './prod-issue348-c-detail-continuation.mjs';
import {cDetailPausePhases,runCDetailPause} from './prod-issue348-c-detail-pause.mjs';
import {cDetailAdmissionPhases,runCDetailAdmission} from './prod-issue348-c-detail-admission.mjs';
import {cRawReadyPhases,runCRawReady} from './prod-issue348-c-raw-ready.mjs';
import {cRawAdmissionPhases,runCRawAdmission} from './prod-issue348-c-raw-admission.mjs';
import {cParkAdoptionPhases,runCParkAdoption} from './prod-issue348-c-park-adoption.mjs';
import {readProductionJobEvidence,requireVerifiedBackup} from './prod-monthly-report.mjs';
import {HISTORICAL_BACKUP_MAX_AGE_MS,historicalBackupFresh} from './prod-historical-daily-probe.mjs';

const repository='eak-dev/malipang-shop';
const github='https://api.github.com/repos/Eak-dev/malipang-shop';
const digest=/^[a-f0-9]{64}$/;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const number=/^[1-9][0-9]{0,19}$/;
const {DAILY_FAILED_INCIDENT_EVIDENCE_SQL,readFailedDailyIncidentEvidence}=evidence;
const fail=code=>{throw new Error('ISSUE348_'+code);};
const hash=value=>createHash('sha256').update(value).digest('hex');
const originPhases=['PREPARE','SETTLE'];
const roundPhases=['ROUND_READ','ROUND_PREPARE_CLOSE','ROUND_CLOSE'];
const openPhases=['ROUND_OPEN_READ','ROUND_PREPARE_OPEN','ROUND_OPEN'];
const bPhases=[...bReservationPhases,...bAdoptionPhases,...bDailyPhases,...bDailyProofPhases,...bDailyReadyPhases,
  ...bRawAdmissionPhases,...bRawPausePhases,...bRawSendPhases,...bRawProofPhases,...bRawReadyPhases,
  ...bDetailAdmissionPhases,...bDetailPausePhases,...bDetailSendPhases,...bDetailProofPhases,...bDetailReadyPhases,...bDetailContinuationPhases,
  ...bFinalAdmissionPhases,...bFinalPausePhases,...bFinalProofPhases,...bFinalClosePhases];
const roundOperators=[...bPhases,...cAfterBPhases,...cInitialPausePhases,...cFromParkPhases,...cDailySendPhases,...cAfterBAdoptionPhases,...cParkBridgePhases,...cDailyProofPhases,...cParkAdoptionPhases,
  ...cDailyReadyPhases,...cRawAdmissionPhases,
  ...cRawPausePhases,...cRawSendPhases,...cRawProofPhases,...cRawReadyPhases,
  ...cDetailAdmissionPhases,...cDetailPausePhases,...cDetailSendPhases,...cDetailProofPhases,...cDetailReadyPhases,...cDetailContinuationPhases,...cDetailRecurringPausePhases,
  ...cDetailRecurringSendPhases,...cDetailRecurringProofPhases,...cDetailRecurringReadyPhases,...cDetailRecurringContinuationPhases,
  ...cFinalAdmissionPhases,...cFinalNoticePhases];
const protectedOperators=roundOperators.filter(phase=>!phase.endsWith('_READ'));
const protectedPhases=['END_NOTICE_RELEASE',...originPhases,'ROUND_PREPARE_CLOSE','ROUND_CLOSE','ROUND_PREPARE_OPEN','ROUND_OPEN',...protectedOperators];
const writes=['END_NOTICE_RELEASE','SETTLE','ROUND_CLOSE','ROUND_OPEN',...protectedOperators.filter(phase=>!/^[BC]_PREPARE_/.test(phase))];

function scopedRoundId(workbook,fingerprint,preimage){
  const bits=hash(JSON.stringify(['malipang-348-round-open-id-v1',workbook,fingerprint,preimage])).slice(0,32);
  return [bits.slice(0,8),bits.slice(8,12),'4'+bits.slice(13,16),'8'+bits.slice(17,20),bits.slice(20)].join('-');
}

export function originApprovalDigest(env,databaseId,workbookSha256){
  return hash(JSON.stringify(['malipang-348-origin-approval-v1',env.EXPECTED_SHA,env.EXPECTED_WORKER_VERSION_SHA256,
    env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,databaseId,workbookSha256,
    env.ORIGIN_FINGERPRINT,env.ORIGIN_PREIMAGE_SHA256,env.ORIGIN_WRITER_SHA256,env.ORIGIN_FENCE_SHA256]));
}

export function validateOriginInputs(env){
  const {ORIGIN_PHASE:phase,EXPECTED_SHA:sha}=env;
  if(!['INSPECT','READBACK',...endNoticePhases,...originPhases,...roundPhases,...openPhases,...roundOperators].includes(phase)||!/^[a-f0-9]{40}$/.test(sha)||
     sha!==env.GITHUB_SHA||env.GITHUB_REF!=='refs/heads/main'||env.GITHUB_REPOSITORY?.toLowerCase()!==repository||
     env.GITHUB_RUN_ATTEMPT!=='1'||!digest.test(env.EXPECTED_WORKER_VERSION_SHA256))fail('PIN_REQUIRED');
  if(endNoticePhases.includes(phase)&&!(env.MALIPANG_ADMIN_TOKEN?.length>=32))fail('AUTH_UNAVAILABLE');
  if(phase==='END_NOTICE_RELEASE'&&(env.EXTERNAL_WRITERS_FENCED!=='true'||
     ![env.ORIGIN_PREIMAGE_SHA256,env.ORIGIN_FENCE_SHA256].every(value=>digest.test(value))))fail('APPROVAL_REQUIRED');
  if(phase!=='INSPECT'&&!digest.test(env.ORIGIN_FINGERPRINT))fail('FINGERPRINT_REQUIRED');
  if([...roundPhases,...roundOperators].includes(phase)&&!digest.test(env.ROUND_ID_SHA256))fail('ROUND_PIN_REQUIRED');
  if(protectedPhases.includes(phase)&&(!number.test(env.PRODUCTION_CHANGE)||!number.test(env.DEPLOY_RUN_ID)||
     !number.test(env.BACKUP_RUN_ID)||env.OWNER_SUPERVISING!=='true'))fail('APPROVAL_REQUIRED');
  if(writes.includes(phase)&&
     env.ORIGIN_CONFIRMATION!=='OWNER APPROVES #348 '+phase+' '+sha.slice(0,7))fail('APPROVAL_REQUIRED');
  if(phase==='ROUND_CLOSE'&&!digest.test(env.ROUND_RESULT_SHA256))fail('ROUND_PROOF_PIN_REQUIRED');
  if((openPhases.includes(phase)&&!digest.test(env.ORIGIN_PREIMAGE_SHA256))||
     (phase==='ROUND_OPEN'&&!digest.test(env.ROUND_SELECTION_SHA256)))fail('ROUND_OPEN_PIN_REQUIRED');
  if(['B_RESERVE','B_RESERVE_ADOPT','B_PREPARE_ADOPTION','B_ADOPT','B_PREPARE_DAILY','B_DAILY_DISPATCH'].includes(phase)&&!digest.test(env.ROUND_B_PROOF_SHA256))fail('B_PROOF_PIN_REQUIRED');
  if(phase==='B_RESERVE_ADOPT'&&!digest.test(env.ROUND_B_ADOPTION_APPROVAL_SHA256))fail('B_ADOPTION_PIN_REQUIRED');
  if(['B_PREPARE_DAILY','B_DAILY_DISPATCH'].includes(phase)&&!digest.test(env.ROUND_B_LEASE_SHA256))fail('B_LEASE_PIN_REQUIRED');
  if(bDailyProofPhases.includes(phase)&&(phase!=='B_DAILY_PROOF_READ'||env.ROUND_B_DAILY_REQUEST_SHA256)&&
    !digest.test(env.ROUND_B_DAILY_REQUEST_SHA256))fail('B_DAILY_REQUEST_PIN_REQUIRED');
  if(bDailyReadyPhases.includes(phase)&&(phase!=='B_DAILY_READY_READ'||env.ROUND_B_DAILY_PROOF_SHA256)&&
    !digest.test(env.ROUND_B_DAILY_PROOF_SHA256))fail('B_DAILY_VERIFICATION_PIN_REQUIRED');
  if(bRawAdmissionPhases.includes(phase)&&(phase!=='B_RAW_ADMISSION_READ'||env.ROUND_B_DAILY_READY_SHA256)&&
    !digest.test(env.ROUND_B_DAILY_READY_SHA256))fail('B_DAILY_READY_PIN_REQUIRED');
  if(bRawPausePhases.includes(phase)&&(phase!=='B_RAW_PAUSE_READ'||env.ROUND_B_RAW_ADMISSION_SHA256)&&
    !digest.test(env.ROUND_B_RAW_ADMISSION_SHA256))fail('B_RAW_ADMISSION_PIN_REQUIRED');
  if(bRawSendPhases.includes(phase)&&(phase!=='B_RAW_SEND_READ'||env.ROUND_B_RAW_PAUSE_SHA256)&&
    !digest.test(env.ROUND_B_RAW_PAUSE_SHA256))fail('B_RAW_PAUSE_PIN_REQUIRED');
  if(bRawProofPhases.includes(phase)&&(phase!=='B_RAW_PROOF_READ'||env.ROUND_B_RAW_REQUEST_SHA256)&&
    !digest.test(env.ROUND_B_RAW_REQUEST_SHA256))fail('B_RAW_REQUEST_PIN_REQUIRED');
  if(bRawReadyPhases.includes(phase)&&(phase!=='B_RAW_READY_READ'||env.ROUND_B_RAW_PROOF_SHA256)&&
    !digest.test(env.ROUND_B_RAW_PROOF_SHA256))fail('B_RAW_PROOF_PIN_REQUIRED');
  if(bDetailAdmissionPhases.includes(phase)&&(phase!=='B_DETAIL_ADMISSION_READ'||env.ROUND_B_RAW_READY_SHA256)&&
    !digest.test(env.ROUND_B_RAW_READY_SHA256))fail('B_RAW_READY_PIN_REQUIRED');
  if([...bDetailPausePhases,...bDetailSendPhases,...bDetailProofPhases,...bDetailReadyPhases].includes(phase)){
    const stage=env.ROUND_B_DETAIL_STAGE_INDEX||'1';
    if(!/^[1-9][0-9]{0,2}$/.test(stage)||Number(stage)>500)fail('B_DETAIL_STAGE_PIN_REQUIRED');
  }
  if(bDetailPausePhases.includes(phase)&&(phase!=='B_DETAIL_PAUSE_READ'||env.ROUND_B_DETAIL_ADMISSION_SHA256)&&
    !digest.test(env.ROUND_B_DETAIL_ADMISSION_SHA256))fail('B_DETAIL_ADMISSION_PIN_REQUIRED');
  if(bDetailSendPhases.includes(phase)&&(phase!=='B_DETAIL_SEND_READ'||env.ROUND_B_DETAIL_PAUSE_SHA256)&&
    !digest.test(env.ROUND_B_DETAIL_PAUSE_SHA256))fail('B_DETAIL_PAUSE_PIN_REQUIRED');
  if(bDetailProofPhases.includes(phase)&&(phase!=='B_DETAIL_PROOF_READ'||env.ROUND_B_DETAIL_REQUEST_SHA256)&&
    !digest.test(env.ROUND_B_DETAIL_REQUEST_SHA256))fail('B_DETAIL_REQUEST_PIN_REQUIRED');
  if(bDetailReadyPhases.includes(phase)&&(phase!=='B_DETAIL_READY_READ'||env.ROUND_B_DETAIL_PROOF_SHA256)&&
    !digest.test(env.ROUND_B_DETAIL_PROOF_SHA256))fail('B_DETAIL_PROOF_PIN_REQUIRED');
  if(bDetailContinuationPhases.includes(phase)){
    const stage=env.ROUND_B_DETAIL_STAGE_INDEX;
    if(!/^[1-9][0-9]{0,2}$/.test(stage)||Number(stage)<2||Number(stage)>500)fail('B_DETAIL_STAGE_PIN_REQUIRED');
    if((phase!=='B_DETAIL_CONTINUATION_READ'||env.ROUND_B_DETAIL_READY_SHA256)&&!digest.test(env.ROUND_B_DETAIL_READY_SHA256))
      fail('B_DETAIL_READY_PIN_REQUIRED');
  }
  if(bFinalAdmissionPhases.includes(phase)&&(phase!=='B_FINAL_ADMISSION_READ'||env.ROUND_B_FINAL_PREDECESSOR_SHA256)&&
    !digest.test(env.ROUND_B_FINAL_PREDECESSOR_SHA256))fail('B_FINAL_PREDECESSOR_PIN_REQUIRED');
  if(bFinalPausePhases.includes(phase)&&(phase!=='B_FINAL_PAUSE_READ'||env.ROUND_B_FINAL_ADMISSION_SHA256)&&
    !digest.test(env.ROUND_B_FINAL_ADMISSION_SHA256))fail('B_FINAL_ADMISSION_PIN_REQUIRED');
  if(bFinalProofPhases.includes(phase)&&(phase!=='B_FINAL_PROOF_READ'||env.ROUND_B_FINAL_PAUSE_SHA256)&&
    !digest.test(env.ROUND_B_FINAL_PAUSE_SHA256))fail('B_FINAL_PAUSE_PIN_REQUIRED');
  if(bFinalClosePhases.includes(phase)&&(phase!=='B_FINAL_CLOSE_READ'||env.ROUND_B_FINAL_PROOF_SHA256)&&
    !digest.test(env.ROUND_B_FINAL_PROOF_SHA256))fail('B_FINAL_PROOF_PIN_REQUIRED');
  if(cAfterBPhases.includes(phase)&&(phase!=='C_FROM_COMPLETED_B_READ'||env.ROUND_C_COMPLETED_B_SHA256)&&
    !digest.test(env.ROUND_C_COMPLETED_B_SHA256))fail('C_COMPLETED_B_PIN_REQUIRED');
  if(cInitialPausePhases.includes(phase)&&(phase!=='C_INITIAL_PAUSE_READ'||env.ROUND_C_RESERVATION_SHA256)&&
    !digest.test(env.ROUND_C_RESERVATION_SHA256))fail('C_RESERVATION_PIN_REQUIRED');
  if(cFromParkPhases.includes(phase)){
    if((phase!=='C_FROM_PARK_READ'||env.ROUND_B_PROOF_SHA256)&&!digest.test(env.ROUND_B_PROOF_SHA256))
      fail('C_FROM_PARK_B_PROOF_PIN_REQUIRED');
    if((phase==='C_FROM_PARK'||env.ROUND_C_PARK_PROOF_SHA256)&&!digest.test(env.ROUND_C_PARK_PROOF_SHA256))
      fail('C_FROM_PARK_PROOF_PIN_REQUIRED');
  }
  if(cDailyReadyPhases.includes(phase)&&(phase!=='C_DAILY_READY_READ'||env.ROUND_C_DAILY_PROOF_SHA256)&&
    !digest.test(env.ROUND_C_DAILY_PROOF_SHA256))fail('C_DAILY_PROOF_PIN_REQUIRED');
  if(cRawPausePhases.includes(phase)&&(phase!=='C_RAW_PAUSE_READ'||env.ROUND_C_RAW_ADMISSION_SHA256)&&
    !digest.test(env.ROUND_C_RAW_ADMISSION_SHA256))fail('C_RAW_ADMISSION_PIN_REQUIRED');
  if(cRawSendPhases.includes(phase)&&(phase!=='C_RAW_SEND_READ'||env.ROUND_C_RAW_PAUSE_SHA256)&&
    !digest.test(env.ROUND_C_RAW_PAUSE_SHA256))fail('C_RAW_PAUSE_PIN_REQUIRED');
  if(cRawProofPhases.includes(phase)&&(phase!=='C_RAW_PROOF_READ'||env.ROUND_C_RAW_REQUEST_SHA256)&&
    !digest.test(env.ROUND_C_RAW_REQUEST_SHA256))fail('C_RAW_REQUEST_PIN_REQUIRED');
  if(cDetailSendPhases.includes(phase)){
    for(const value of [env.ROUND_C_DETAIL_PAUSE_SHA256,env.ROUND_C_RAW_READY_SHA256])
      if((phase!=='C_DETAIL_SEND_READ'||value)&&!digest.test(value))fail('C_DETAIL_SEND_PIN_REQUIRED');
    if((env.ROUND_C_DETAIL_STAGE_INDEX||'1')!=='1')fail('C_DETAIL_STAGE_REQUIRED');
  }
  const recurringPins=cDetailRecurringPausePhases.includes(phase)?[env.ROUND_C_DETAIL_CONTINUATION_SHA256]
    : cDetailRecurringSendPhases.includes(phase)?[env.ROUND_C_DETAIL_PAUSE_SHA256,env.ROUND_C_DETAIL_CONTINUATION_SHA256]
    : cDetailRecurringProofPhases.includes(phase)?[env.ROUND_C_DETAIL_RECURRING_REQUEST_SHA256]
    : cDetailRecurringReadyPhases.includes(phase)?[env.ROUND_C_DETAIL_RECURRING_PROOF_SHA256]
    : cDetailRecurringContinuationPhases.includes(phase)?[env.ROUND_C_DETAIL_READY_SHA256]:null;
  if(recurringPins){
    const stage=env.ROUND_C_DETAIL_STAGE_INDEX;
    const last=cDetailRecurringContinuationPhases.includes(phase)?499:500;
    if(!/^[1-9][0-9]{0,2}$/.test(stage)||Number(stage)<2||Number(stage)>last)fail('C_DETAIL_STAGE_REQUIRED');
    if(recurringPins.some(value=>(!phase.endsWith('_READ')||value)&&!digest.test(value)))fail('C_DETAIL_EVIDENCE_PIN_REQUIRED');
  }
  if(cFinalAdmissionPhases.includes(phase)){
    const index=env.ROUND_C_DETAIL_STAGE_INDEX??'1';
    if(!/^[1-9][0-9]{0,2}$/.test(index)||Number(index)>500)fail('C_DETAIL_STAGE_REQUIRED');
  }
  if(cFinalAdmissionPhases.includes(phase)||cFinalNoticePhases.includes(phase)){
    const pins=cFinalAdmissionPhases.includes(phase)?[env.ROUND_C_FINAL_CURSOR_SHA256]:[env.ROUND_C_FINAL_ADMISSION_SHA256];
    if(phase.includes('_FINAL_READY_'))pins.push(env.ROUND_C_FINAL_PRIOR_SHA256);
    if(pins.some(pin=>(!phase.endsWith('_READ')||pin)&&!digest.test(pin)))fail('C_FINAL_PIN_REQUIRED');
  }
  const detailPins=cDetailPausePhases.includes(phase)?[env.ROUND_C_DETAIL_ADMISSION_SHA256]
    : cDetailProofPhases.includes(phase)?[env.ROUND_C_DETAIL_REQUEST_SHA256]
    : cDetailReadyPhases.includes(phase)?[env.ROUND_C_DETAIL_PROOF_SHA256]
    : cDetailContinuationPhases.includes(phase)?[env.ROUND_C_DETAIL_READY_SHA256]:null;
  if(detailPins){
    if(detailPins.some(value=>(!phase.endsWith('_READ')||value)&&!digest.test(value)))fail('C_DETAIL_EVIDENCE_PIN_REQUIRED');
    if((env.ROUND_C_DETAIL_STAGE_INDEX||'1')!=='1')fail('C_DETAIL_STAGE_REQUIRED');
  }
  if(cDetailAdmissionPhases.includes(phase)&&(phase!=='C_DETAIL_ADMISSION_READ'||env.ROUND_C_RAW_READY_SHA256)&&
    !digest.test(env.ROUND_C_RAW_READY_SHA256))fail('C_RAW_READY_PIN_REQUIRED');
  if(cRawReadyPhases.includes(phase)&&(phase!=='C_RAW_READY_READ'||env.ROUND_C_RAW_PROOF_SHA256)&&
    !digest.test(env.ROUND_C_RAW_PROOF_SHA256))fail('C_RAW_PROOF_PIN_REQUIRED');
  if(cRawAdmissionPhases.includes(phase)&&(phase!=='C_RAW_ADMISSION_READ'||env.ROUND_C_DAILY_READY_SHA256)&&
    !digest.test(env.ROUND_C_DAILY_READY_SHA256))fail('C_DAILY_READY_PIN_REQUIRED');
  if(cDailyProofPhases.includes(phase)&&(phase!=='C_DAILY_PROOF_READ'||env.ROUND_C_DAILY_REQUEST_SHA256)&&
    !digest.test(env.ROUND_C_DAILY_REQUEST_SHA256))fail('C_DAILY_REQUEST_PIN_REQUIRED');
  if(cDailySendPhases.includes(phase)&&(phase!=='C_DAILY_SEND_READ'||env.ROUND_C_ADOPTION_SHA256)&&
    !digest.test(env.ROUND_C_ADOPTION_SHA256))fail('C_ADOPTION_PIN_REQUIRED');
  if(cAfterBAdoptionPhases.includes(phase)&&(phase!=='C_ADOPTION_READ'||env.ROUND_C_INITIAL_PAUSE_SHA256)&&
    !digest.test(env.ROUND_C_INITIAL_PAUSE_SHA256))fail('C_INITIAL_PAUSE_PIN_REQUIRED');
  if(cParkBridgePhases.includes(phase)||cParkAdoptionPhases.includes(phase)){
    const readOnly=phase.endsWith('_READ');
    if((!readOnly||env.ROUND_B_PROOF_SHA256)&&!digest.test(env.ROUND_B_PROOF_SHA256))
      fail('C_PARK_BRIDGE_B_PROOF_PIN_REQUIRED');
    if((!readOnly||env.ROUND_C_PARK_SHA256)&&!digest.test(env.ROUND_C_PARK_SHA256))
      fail('C_PARK_BRIDGE_RESERVATION_PIN_REQUIRED');
  }
  if(protectedOperators.includes(phase)&&(env.EXTERNAL_WRITERS_FENCED!=='true'||
    ![env.ORIGIN_FENCE_SHA256,env.ORIGIN_WRITER_SHA256].every(value=>digest.test(value))))fail('APPROVAL_REQUIRED');
  if(originPhases.includes(phase)&&(env.EXTERNAL_WRITERS_FENCED!=='true'||
     ![env.ORIGIN_PREIMAGE_SHA256,env.ORIGIN_FENCE_SHA256,env.ORIGIN_WRITER_SHA256].every(value=>digest.test(value))))fail('APPROVAL_REQUIRED');
  if(!/^[a-f0-9]{32}$/.test(env.CLOUDFLARE_ACCOUNT_ID)||!env.CLOUDFLARE_API_TOKEN||!env.GITHUB_TOKEN||
     (protectedPhases.includes(phase)&&!(env.MALIPANG_ADMIN_TOKEN?.length>=32)))fail('AUTH_UNAVAILABLE');
  const url=URL.parse(env.MALIPANG_WORKER_URL||'');
  if(!url||url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)fail('WORKER_URL_INVALID');
  return {phase,sha,base:url.origin};
}

// Only this operator writes grants. D1 rechecks the exact incident in the same
// INSERT; the Worker independently verifies the full fingerprint and postimage.
const insertGrant='INSERT INTO issue348_round_origin_grants(grant_id,spreadsheet_id,worker_version,writer_sha256,external_fence_sha256,'+
  'notice_sheet_id,daily_sheet_id,daily_sheet_name,fingerprint,job_id,expense_id,source_revision,source_digest,preimage_digest,expires_at)\n'+
  "SELECT ?,e.spreadsheet_id,?,?,?,k.legacy_sheet_id,e.sheet_id,e.sheet_name,?,e.job_id,e.entity_id,e.source_revision,e.source_digest,?,"+
  "min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+10 minutes'),?) FROM ("+DAILY_FAILED_INCIDENT_EVIDENCE_SQL+") e "+
  "JOIN continuous_daily_cutovers k ON k.spreadsheet_id=e.spreadsheet_id AND k.state='ACTIVE' "+
  "AND k.continuous_sheet_id=e.sheet_id AND k.continuous_sheet_name=e.sheet_name "+
  "WHERE e.projection_state='IN_FLIGHT' AND e.source_version=1 AND e.job_id=? AND e.claim_token=? AND e.failed_id=? AND e.source_revision=CAST(? AS INTEGER) "+
  "AND e.source_digest=? AND k.legacy_sheet_id=CAST(? AS INTEGER) "+
  "AND NOT EXISTS(SELECT 1 FROM issue348_round_origin_grants g WHERE g.spreadsheet_id=e.spreadsheet_id AND g.fingerprint=?) "+
  "AND NOT EXISTS(SELECT 1 FROM admin_audit a WHERE a.entity_key=e.entity_id AND a.action='ISSUE296_HISTORICAL_DAILY_SETTLED') "+
  "AND strftime('%Y-%m-%dT%H:%M:%fZ','now')<? "+
  'RETURNING grant_id';

export function issueOriginGrant(d1,{grantId,version,writer,fence,fingerprint,preimage,original,cutover,backupCreatedAt}){
  const backupExpiresAt=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
  return d1(insertGrant,[grantId,version,writer,fence,fingerprint,preimage,backupExpiresAt,
    cutover.spreadsheet_id,original.job_id,original.claim_token,original.failed_id,original.source_revision,original.source_digest,
    cutover.legacy_sheet_id,fingerprint,backupExpiresAt]);
}

export async function runOrigin(env,send=fetch){
  const {phase,sha,base}=validateOriginInputs(env);
  const config=JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
  const database=config.d1_databases?.find(item=>item.binding==='DB'&&item.database_name==='malipang-v5-2');
  if(config.name!=='malipang-backend-v5-2'||!uuid.test(database?.database_id))fail('BINDINGS_INVALID');

  const get=async(url,token,body,code)=>{
    const response=await send(url,{method:body?'POST':'GET',
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      ...body?{body:JSON.stringify(body)}:{},redirect:'error',signal:AbortSignal.timeout(30000)});
    if(!response.ok)fail(code);
    return response.json();
  };
  const gh=path=>get(github+path,env.GITHUB_TOKEN,undefined,'GITHUB_UNAVAILABLE');
  const verifyMain=async()=>{
    const ref=await gh('/git/ref/heads/main');
    if(ref.ref!=='refs/heads/main'||ref.object?.type!=='commit'||ref.object.sha!==sha)fail('MAIN_DRIFT');
  };
  const cloudflare='https://api.cloudflare.com/client/v4/accounts/'+env.CLOUDFLARE_ACCOUNT_ID;
  const cf=(path,body)=>get(cloudflare+path,env.CLOUDFLARE_API_TOKEN,body,'CLOUDFLARE_UNAVAILABLE');
  const liveVersion=async()=>{
    const data=await cf('/workers/scripts/'+config.name+'/deployments?per_page=2');
    const versions=data.result?.deployments?.[0]?.versions;
    const id=versions?.[0]?.version_id;
    if(data.success!==true||versions?.length!==1||versions[0].percentage!==100||!uuid.test(id)||
       hash(id)!==env.EXPECTED_WORKER_VERSION_SHA256)fail('WORKER_DRIFT');
    return id;
  };
  const verifyProfile=async(version,extra={})=>{
    const data=await cf('/workers/scripts/'+config.name+'/versions/'+version);
    const bindings=data.result?.resources?.bindings;
    const expected={ISSUE348_ROUND_ORIGIN_ENABLED:'true',STABLE_RECOVERY_GATE_ENABLED:'false',
      MONTHLY_REPORT_OPERATOR_ENABLED:'true',APP_ENV:'production',RUNTIME_MODE:'production',...extra};
    const db=Array.isArray(bindings)?bindings.filter(binding=>binding.name==='DB'):[];
    if(data.success!==true||data.result?.id!==version||!Array.isArray(bindings)||db?.length!==1||
       db[0].type!=='d1'||(db[0].database_id??db[0].id)!==database.database_id||
       Object.entries(expected).some(([name,value])=>{
      const key=detailProfile.stageBindingName(bindings,name);
      if(key===null)return true;
      const found=bindings.filter(binding=>binding.name===key);
      return found.length!==1||found[0].type!=='plain_text'||found[0].text!==value;
    }))fail('PROFILE_DRIFT');
  };
  const d1=async(sql,params=[])=>{
    const data=await cf('/d1/database/'+database.database_id+'/query',{sql,params:params.map(String)});
    const first=data.result?.[0];
    if(data.success!==true||data.result?.length!==1||first?.success!==true||!Array.isArray(first.results))fail('D1_UNVERIFIED');
    return first.results;
  };

  await verifyMain();
  let backupCreatedAt;
  if(protectedPhases.includes(phase)){
    const change=await gh('/issues/'+env.PRODUCTION_CHANGE);
    const approvedSha=new RegExp('^\\s*(?:[-*]\\s*)?(?:Commit SHA|Approved commit):\\s*'+sha+'\\s*$','im');
    if(change.state!=='open'||change.pull_request||change.user?.login?.toLowerCase()!=='eak-dev'||
       !change.title?.startsWith('[Production]')||
       !/(^|[^0-9])#348\b/.test((change.title||'')+'\n'+(change.body||''))||
       !approvedSha.test(change.body||''))fail('CHANGE_UNVERIFIED');
    if(phase==='END_NOTICE_RELEASE'&&!/(^|[^0-9])#437\b/.test(change.body))fail('CHANGE_UNVERIFIED');
    const deployment=await readProductionJobEvidence(env,send,env.DEPLOY_RUN_ID,'release').catch(()=>fail('DEPLOYMENT_UNVERIFIED'));
    const deployedHashes=[...deployment.log.matchAll(/- deployed_version_sha256: ([a-f0-9]{64})(?:\r?\n|$)/g)];
    if(deployment.run.path!=='.github/workflows/prod-release-migrate-deploy.yml'||
       deployment.run.event!=='workflow_dispatch'||deployment.run.head_sha!==sha||deployment.run.status!=='completed'||
       deployment.run.conclusion!=='success'||deployment.job.status!=='completed'||deployment.job.conclusion!=='success'||
       !deployment.job.steps?.some(step=>step.name==='Release operation'&&step.conclusion==='success')||
       !/- deploy: PASS(?:\r?\n|$)/.test(deployment.log)||deployedHashes.length!==1||
       deployedHashes[0][1]!==env.EXPECTED_WORKER_VERSION_SHA256)fail('DEPLOYMENT_UNVERIFIED');
    backupCreatedAt=await requireVerifiedBackup(env,send,HISTORICAL_BACKUP_MAX_AGE_MS);
  }
  const version=await liveVersion();
  const migrations=readdirSync(new URL('../migrations/',import.meta.url)).filter(name=>/^\d{4}_.+\.sql$/.test(name)).sort();
  const applied=(await d1('SELECT name FROM d1_migrations ORDER BY id')).map(row=>row.name);
  if(applied.length!==migrations.length||applied.some((name,index)=>name!==migrations[index]))fail('LEDGER_DRIFT');

  const fingerprint=env.ORIGIN_FINGERPRINT;
  const DB=roundEvidenceDb({d1});
  const admin=async request=>{
    const reply=await send(base+'/admin/stable-sync/serial-round-recovery',{
      method:'POST',headers:{authorization:'Bearer '+env.MALIPANG_ADMIN_TOKEN,'content-type':'application/json',
        'x-malipang-expected-worker-version':version},body:JSON.stringify(request),
      redirect:'error',signal:AbortSignal.timeout(240000),
    });
    return {ok:reply.ok,body:await reply.json()};
  };
  const getScope=async()=>{
    const scope=await admin({action:'READ_SCOPED_ORIGIN_SCOPE'});
    if(!scope.ok||scope.body.ok!==true||scope.body.outcome!=='SCOPE_VERIFIED'||scope.body.servedVersion!==version)fail('SCOPE_DRIFT');
    return scope.body;
  };
  const requireOwnerApproval=async approval=>{
    const pageSize=100;
    for(let page=1;;page++){
      const comments=await gh('/issues/'+env.PRODUCTION_CHANGE+'/comments?per_page='+pageSize+'&page='+page);
      if(!Array.isArray(comments))fail('ORIGIN_APPROVAL_UNVERIFIED');
      if(comments.some(comment=>comment.user?.login?.toLowerCase()==='eak-dev'&&
        comment.author_association==='OWNER'&&comment.body?.split(/\r?\n/).some(line=>line.trim()===approval)))return;
      if(comments.length<pageSize)fail('ORIGIN_APPROVAL_UNVERIFIED');
    }
  };
  const preflightWrite=async()=>{
    await verifyMain();
    await liveVersion();
    if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
  };

  if(endNoticePhases.includes(phase)){
    return runEndNotice({env,version,base,send,d1,verifyProfile,requireOwnerApproval,preflightWrite,backupCreatedAt});
  }
  if([...roundPhases,...roundOperators].includes(phase)){
    const matches=await d1(`SELECT s.round_id, s.spreadsheet_id, r.state FROM serial_pilot_release_round_scopes s
      JOIN serial_pilot_rounds r ON r.round_id=s.round_id AND r.state IN ('OPEN','CLOSED')
      WHERE s.fingerprint=? ORDER BY s.round_id LIMIT 101`,[fingerprint]);
    if(matches.length>100)fail('ROUND_AMBIGUOUS');
    const matched=matches.filter(row=>uuid.test(row.round_id)&&hash(row.round_id)===env.ROUND_ID_SHA256);
    if(matched.length===0)return {status:'ROUND_NOT_OBSERVED'};
    if(matched.length!==1||!matched[0].spreadsheet_id)fail('ROUND_UNVERIFIED');
    const selected=matched[0],scope=[selected.round_id,selected.spreadsheet_id,fingerprint];
    if(roundOperators.includes(phase)){
      const run=phase==='B_RESERVE_ADOPT'?runBReserveAndAdopt
        : bReservationPhases.includes(phase)?runBReservation
        : bAdoptionPhases.includes(phase)?runBAdoption
        : bDailyPhases.includes(phase)?runBDaily
        : bDailyProofPhases.includes(phase)?runBDailyProof
        : bDailyReadyPhases.includes(phase)?runBDailyReady
        : bRawAdmissionPhases.includes(phase)?runBRawAdmission
        : bRawPausePhases.includes(phase)?runBRawPause
        : bRawSendPhases.includes(phase)?runBRawSend
        : bRawProofPhases.includes(phase)?runBRawProof
        : bRawReadyPhases.includes(phase)?runBRawReady
        : bDetailAdmissionPhases.includes(phase)?runBDetailAdmission
        : bDetailPausePhases.includes(phase)?runBDetailPause
        : bDetailSendPhases.includes(phase)?runBDetailSend
        : bDetailProofPhases.includes(phase)?runBDetailProof
        : bDetailReadyPhases.includes(phase)?runBDetailReady
        : bDetailContinuationPhases.includes(phase)?runBDetailContinuation
        : bFinalAdmissionPhases.includes(phase)?runBFinalAdmission
        : bFinalPausePhases.includes(phase)?runBFinalPause
        : bFinalProofPhases.includes(phase)?runBFinalProof
        : bFinalClosePhases.includes(phase)?runBFinalClose
        : cAfterBPhases.includes(phase)?runCAfterB
        : cInitialPausePhases.includes(phase)?runCInitialPause
        : cFromParkPhases.includes(phase)?runCFromPark
        : cDailySendPhases.includes(phase)?runCDailySend
        : cAfterBAdoptionPhases.includes(phase)?runCAfterBAdoption
        : cParkBridgePhases.includes(phase)?runCParkBridge
        : cParkAdoptionPhases.includes(phase)?runCParkAdoption
        : cDailyProofPhases.includes(phase)?runCDailyProof
        : cDailyReadyPhases.includes(phase)?runCDailyReady
        : cRawAdmissionPhases.includes(phase)?runCRawAdmission
        : cRawPausePhases.includes(phase)?runCRawPause
        : cRawSendPhases.includes(phase)?runCRawSend
        : cRawProofPhases.includes(phase)?runCRawProof
        : cRawReadyPhases.includes(phase)?runCRawReady
        : cDetailAdmissionPhases.includes(phase)?runCDetailAdmission
        : cDetailPausePhases.includes(phase)?runCDetailPause
        : cDetailSendPhases.includes(phase)?runCDetailSend
        : cDetailProofPhases.includes(phase)?runCDetailProof
        : cDetailReadyPhases.includes(phase)?runCDetailReady
        : cDetailContinuationPhases.includes(phase)?runCDetailContinuation
        : cDetailRecurringPausePhases.includes(phase)?runCDetailRecurringPause
        : cDetailRecurringSendPhases.includes(phase)?runCDetailRecurringSend
        : cDetailRecurringProofPhases.includes(phase)?runCDetailRecurringProof
        : cDetailRecurringReadyPhases.includes(phase)?runCDetailRecurringReady
        : cDetailRecurringContinuationPhases.includes(phase)?runCDetailRecurringContinuation
        : cFinalAdmissionPhases.includes(phase)?runCFinalAdmission:runCFinalNotice;
      return run({phase,sha,version,databaseId:database.database_id,env,d1,DB,admin,
        verifyProfile,getScope,requireOwnerApproval,preflightWrite,backupCreatedAt},selected);
    }
    const sealed=await mixedRound.readMixedReleaseRound(DB,scope);
    if(sealed){
      if(phase==='ROUND_CLOSE'&&sealed.resultDigest!==env.ROUND_RESULT_SHA256)fail('ROUND_PROOF_DRIFT');
      return {status:'ROUND_CLOSED',resultDigest:sealed.resultDigest};
    }
    const [previous]=await d1(`SELECT grant_digest,result_digest,
      CASE WHEN expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') THEN 'PENDING' ELSE 'EXPIRED' END state
      FROM serial_pilot_release_round_close_grants WHERE round_id=? AND spreadsheet_id=? AND fingerprint=?
        ORDER BY rowid DESC LIMIT 1`,scope);
    if(previous&&(!digest.test(previous.grant_digest)||!digest.test(previous.result_digest)||
      !['PENDING','EXPIRED'].includes(previous.state)))fail('ROUND_READBACK_REQUIRED');
    if(phase==='ROUND_READ'||previous?.state==='PENDING'){
      if(!previous)return {status:'ROUND_RESULT_NOT_OBSERVED'};
      const observed=await mixedRound.readMixedReleaseRound(DB,scope);
      if(observed){
        if(phase==='ROUND_CLOSE'&&observed.resultDigest!==env.ROUND_RESULT_SHA256)fail('ROUND_PROOF_DRIFT');
        return {status:'ROUND_CLOSED',resultDigest:observed.resultDigest};
      }
      return {status:'ROUND_CLOSE_GRANT_'+previous.state,resultDigest:previous.result_digest};
    }
    const priorDigest=previous?.grant_digest??'';

    await verifyProfile(version,{ISSUE348_ROUND_READ_ENABLED:'true',ISSUE348_ROUND_CLOSE_ENABLED:'true',
      ISSUE348_ROUND_MIXED_CLOSE_ENABLED:'true'});
    const workbook=hash(selected.spreadsheet_id);
    if((await getScope()).workbookSha256!==workbook)fail('SCOPE_DRIFT');
    const command={roundId:selected.round_id,fingerprint};
    const preview=await admin({action:'PREPARE_ROUND_CLOSE',...command});
    const resultDigest=preview.body.resultDigest;
    if(!preview.ok||preview.body.ok!==true||preview.body.servedVersion!==version||
       preview.body.outcome!=='READY'||!digest.test(resultDigest))fail('ROUND_NOT_READY');
    const pending=await mixedRound.readMixedCloseCandidate(DB,scope);
    if(!pending||pending.resultDigest!==resultDigest)fail('ROUND_PROOF_DRIFT');
    const approvalSha256=hash(JSON.stringify(['malipang-348-round-close-approval-v2',sha,env.EXPECTED_WORKER_VERSION_SHA256,
      env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,database.database_id,workbook,fingerprint,
      env.ROUND_ID_SHA256,resultDigest,priorDigest]));
    if(phase==='ROUND_PREPARE_CLOSE')return {status:'ROUND_READY',resultDigest,approvalSha256};
    if(resultDigest!==env.ROUND_RESULT_SHA256)fail('ROUND_PROOF_DRIFT');
    await requireOwnerApproval('Approved #348 round close SHA-256: '+approvalSha256);
    await preflightWrite();
    const backupExpiresAt=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
    try{
      const issued=await d1(`INSERT INTO serial_pilot_release_round_close_grants
        (grant_digest,round_id,spreadsheet_id,fingerprint,result_digest,worker_version,expires_at)
        SELECT ?,m.round_id,m.spreadsheet_id,m.fingerprint,?,?,min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+10 minutes'),?)
        FROM serial_pilot_release_round_mixed_ready m WHERE m.round_id=? AND m.spreadsheet_id=? AND m.fingerprint=?
          AND m.revision=CAST(? AS INTEGER) AND m.member_evidence=?
          AND strftime('%Y-%m-%dT%H:%M:%fZ','now')<?
          AND COALESCE((SELECT g.grant_digest FROM serial_pilot_release_round_close_grants g WHERE g.round_id=m.round_id
            ORDER BY g.rowid DESC LIMIT 1),'')=?
          AND NOT EXISTS(SELECT 1 FROM serial_pilot_release_round_close_grants g WHERE g.round_id=m.round_id
            AND g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        RETURNING grant_digest`,[approvalSha256,resultDigest,version,backupExpiresAt,...scope,
          pending.revision,pending.member_evidence,backupExpiresAt,priorDigest]);
      if(issued.length!==1||issued[0].grant_digest!==approvalSha256)fail('ROUND_READBACK_REQUIRED');
      await preflightWrite();
      const reply=await admin({action:'CLOSE_ROUND',...command,expectedResultDigest:resultDigest,closeGrantDigest:approvalSha256});
      const stored=await mixedRound.readMixedReleaseRound(DB,scope);
      if(!reply.ok||reply.body.ok!==true||reply.body.outcome!=='CLOSED'||reply.body.servedVersion!==version||
         reply.body.resultDigest!==resultDigest||stored?.resultDigest!==resultDigest)fail('ROUND_READBACK_REQUIRED');
      return {status:'ROUND_CLOSED',resultDigest};
    }catch{
      fail('ROUND_READBACK_REQUIRED');
    }
  }

  if(openPhases.includes(phase)){
    const preimage=env.ORIGIN_PREIMAGE_SHA256;
    const readOpened=async()=>{
      const records=await d1(`SELECT o.round_id,o.spreadsheet_id,r.state,r.selected_count,g.jobs_sha256,
        (SELECT json_group_array(job_id) FROM (
          SELECT job_id FROM serial_pilot_round_items WHERE round_id=r.round_id ORDER BY ordinal
        )) AS ordered_jobs
        FROM issue348_round_open_approval_uses u JOIN issue348_round_open_approvals g
          ON g.round_id=u.round_id AND g.grant_digest=u.grant_digest
        JOIN serial_pilot_release_round_open_receipts o ON o.round_id=u.round_id AND o.spreadsheet_id=g.spreadsheet_id
          AND o.preimage_digest=g.preimage_digest AND o.opened_by_version=g.worker_version
        JOIN serial_pilot_release_round_scopes s ON s.round_id=o.round_id AND s.spreadsheet_id=o.spreadsheet_id
          AND s.source_revision=g.source_revision AND s.fingerprint=g.fingerprint
        JOIN serial_pilot_round_bindings b ON b.round_id=s.round_id AND b.spreadsheet_id=s.spreadsheet_id AND b.fingerprint=s.fingerprint
        JOIN serial_pilot_rounds r ON r.round_id=s.round_id AND r.state IN ('OPEN','CLOSED')
        WHERE g.fingerprint=? AND g.preimage_digest=? AND EXISTS(SELECT 1 FROM serial_pilot_release_round_retirement_integrity)
          AND EXISTS(SELECT 1 FROM issue348_round_open_approval_integrity)
        LIMIT 2`,[fingerprint,preimage]);
      if(records.length===0)return null;
      if(records.length!==1)fail('ROUND_OPEN_READBACK_REQUIRED');
      const row=records[0],jobs=JSON.parse(row.ordered_jobs);
      if(!row.spreadsheet_id||row.round_id!==scopedRoundId(row.spreadsheet_id,fingerprint,preimage)||
         !roundOpen.isReleaseRoundSelection(jobs)||!jobs.length||jobs.length!==row.selected_count||
         row.jobs_sha256!==await roundOpen.releaseRoundSelectionDigest(jobs))fail('ROUND_OPEN_READBACK_REQUIRED');
      if(phase==='ROUND_OPEN'&&row.jobs_sha256!==env.ROUND_SELECTION_SHA256)fail('ROUND_OPEN_PROOF_DRIFT');
      return {status:'ROUND_'+row.state,roundIdSha256:hash(row.round_id),jobsSha256:row.jobs_sha256,selectedCount:jobs.length};
    };

    const existing=await readOpened();
    if(existing)return existing;
    const previousGrants=await d1(`SELECT g.grant_digest,g.round_id,g.spreadsheet_id,g.jobs_sha256,
      CASE WHEN g.revoked_at IS NOT NULL THEN 'REVOKED'
        WHEN g.expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now') THEN 'EXPIRED' ELSE 'PENDING' END state
      FROM issue348_round_open_approvals g WHERE g.fingerprint=? AND g.preimage_digest=?
        AND g.rowid=(SELECT max(p.rowid) FROM issue348_round_open_approvals p WHERE p.round_id=g.round_id) LIMIT 2`,
      [fingerprint,preimage]);
    const previous=previousGrants[0];
    if(previousGrants.length>1||previous&&(!digest.test(previous.grant_digest)||!digest.test(previous.jobs_sha256)||
       !previous.spreadsheet_id||previous.round_id!==scopedRoundId(previous.spreadsheet_id,fingerprint,preimage)||
       !['PENDING','EXPIRED','REVOKED'].includes(previous.state)))fail('ROUND_OPEN_READBACK_REQUIRED');
    if(phase==='ROUND_OPEN_READ'||previous?.state==='PENDING'){
      if(previous)return await readOpened()??{status:'ROUND_OPEN_GRANT_'+previous.state,
        roundIdSha256:hash(previous.round_id),jobsSha256:previous.jobs_sha256};
      return {status:'ROUND_OPEN_NOT_OBSERVED'};
    }
    await verifyProfile(version,{ISSUE348_ROUND_OPEN_ENABLED:'true'});
    const cutovers=await d1("SELECT spreadsheet_id, legacy_sheet_id, continuous_sheet_id, continuous_sheet_name FROM continuous_daily_cutovers WHERE state='ACTIVE' LIMIT 2");
    if(cutovers.length!==1||!cutovers[0].spreadsheet_id)fail('CUTOVER_UNVERIFIED');
    const cutover=cutovers[0],book=cutover.spreadsheet_id,workbookSha256=hash(book);
    if((await getScope()).workbookSha256!==workbookSha256)fail('SCOPE_DRIFT');
    const roundId=scopedRoundId(book,fingerprint,preimage),roundIdSha256=hash(roundId);
    if(previous&&previous.round_id!==roundId)fail('ROUND_OPEN_READBACK_REQUIRED');
    const priorDigest=previous?.grant_digest??'';
    const incident=await readFailedDailyIncidentEvidence({DB,GOOGLE_SPREADSHEET_ID:book},fingerprint);
    if(!incident||incident.projection_state!=='VERIFIED'||incident.source_version!==1||
       incident.sheet_id!==cutover.continuous_sheet_id||incident.sheet_name!==cutover.continuous_sheet_name)fail('ROUND_OPEN_ORIGIN_HELD');
    const prepared=await admin({action:'PREPARE_SCOPED_ROUND_OPEN',fingerprint,preimageDigest:preimage});
    const {jobs,jobsSha256,sourceRevision}=prepared.body;
    if(!prepared.ok||prepared.body.ok!==true||prepared.body.outcome!=='PREPARED'||prepared.body.servedVersion!==version||
       !roundOpen.isReleaseRoundSelection(jobs)||!jobs.length||jobsSha256!==await roundOpen.releaseRoundSelectionDigest(jobs)||
       sourceRevision!==incident.source_revision)fail('ROUND_OPEN_NOT_READY');
    const approvalSha256=hash(JSON.stringify(['malipang-348-round-open-approval-v2',sha,env.EXPECTED_WORKER_VERSION_SHA256,
      env.PRODUCTION_CHANGE,env.DEPLOY_RUN_ID,env.BACKUP_RUN_ID,database.database_id,workbookSha256,fingerprint,preimage,
      roundIdSha256,sourceRevision,jobsSha256,priorDigest]));
    if(phase==='ROUND_PREPARE_OPEN')
      return {status:'ROUND_OPEN_READY',roundIdSha256,jobsSha256,approvalSha256,selectedCount:jobs.length};
    if(jobsSha256!==env.ROUND_SELECTION_SHA256)fail('ROUND_OPEN_PROOF_DRIFT');
    await requireOwnerApproval('Approved #348 round open SHA-256: '+approvalSha256);
    await preflightWrite();
    const origin=settlement.verifiedHeldDailyGuard(incident,preimage);
    if(!historicalBackupFresh(backupCreatedAt))fail('BACKUP_EXPIRED');
    const backupExpiresAt=new Date(backupCreatedAt+HISTORICAL_BACKUP_MAX_AGE_MS).toISOString();
    try{
      const issued=await d1(`INSERT INTO issue348_round_open_approvals
        (grant_digest,round_id,spreadsheet_id,fingerprint,preimage_digest,source_revision,jobs_sha256,worker_version,expires_at)
        SELECT ?,?,?,?,?,CAST(? AS INTEGER),?,?,min(strftime('%Y-%m-%dT%H:%M:%fZ','now','+10 minutes'),?)
        WHERE ${origin.sql} AND (${roundStore.protectedReleaseSerialSelectionSql})=?
          AND ${roundOpen.releaseRoundOpenAvailableSql}
          AND EXISTS(SELECT 1 FROM issue348_round_open_approval_integrity)
          AND COALESCE((SELECT grant_digest FROM issue348_round_open_approvals WHERE round_id=? ORDER BY rowid DESC LIMIT 1),'')=?
          AND NOT EXISTS(SELECT 1 FROM issue348_round_open_approvals WHERE round_id=? AND revoked_at IS NULL
            AND expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
          AND strftime('%Y-%m-%dT%H:%M:%fZ','now')<?
        RETURNING grant_digest`,[approvalSha256,roundId,book,fingerprint,preimage,sourceRevision,jobsSha256,version,backupExpiresAt,
          ...origin.args,book,JSON.stringify(jobs),book,incident.claim_token,book,roundId,priorDigest,roundId,backupExpiresAt]);
      if(issued.length!==1||issued[0].grant_digest!==approvalSha256)fail('ROUND_OPEN_READBACK_REQUIRED');
      await preflightWrite();
      const reply=await admin({action:'OPEN_SCOPED_ROUND',roundId,fingerprint,preimageDigest:preimage,jobs,grantDigest:approvalSha256});
      const retained=await readOpened();
      if(!reply.ok||reply.body.ok!==true||reply.body.servedVersion!==version||reply.body.roundId!==roundId||
         reply.body.selected!==jobs.length||!retained||!['OPEN','CLOSED'].includes(reply.body.outcome))fail('ROUND_OPEN_READBACK_REQUIRED');
      return retained;
    }catch{
      fail('ROUND_OPEN_READBACK_REQUIRED');
    }
  }

  if(phase==='READBACK'){
    // The original grant and receipt belong to canonical D1 even if the
    // Worker has since changed version, profile, database or active workbook.
    const grants=await d1('SELECT grant_id, worker_version, preimage_digest FROM issue348_round_origin_grants WHERE fingerprint=? LIMIT 2',[fingerprint]);
    if(grants.length===0)return {status:'NO_GRANT'};
    if(grants.length!==1||!uuid.test(grants[0].grant_id))fail('GRANT_AMBIGUOUS');
    const rows=await d1(`SELECT r.grant_id FROM issue348_round_origin_receipts r
      JOIN issue348_round_origin_grants g ON g.grant_id=r.grant_id AND g.spreadsheet_id=r.spreadsheet_id
        AND g.fingerprint=r.fingerprint AND g.job_id=r.job_id AND g.expense_id=r.expense_id
        AND g.source_revision=r.source_revision AND g.source_digest=r.source_digest
        AND g.preimage_digest=r.preimage_digest AND g.external_fence_sha256=r.external_fence_sha256
        AND g.worker_version=r.worker_version
      WHERE r.grant_id=? AND r.fingerprint=?`,[grants[0].grant_id,fingerprint]);
    if(rows.length===1&&rows[0].grant_id===grants[0].grant_id)return {status:'SETTLED'};
    if(rows.length===0){
      const exists=await d1('SELECT 1 AS present FROM issue348_round_origin_receipts WHERE grant_id=?',[grants[0].grant_id]);
      if(exists.length===0)return {status:'RECEIPT_NOT_OBSERVED'};
    }
    fail('READBACK_UNVERIFIED');
  }

  const cutovers=await d1("SELECT spreadsheet_id, legacy_sheet_id, continuous_sheet_id, continuous_sheet_name FROM continuous_daily_cutovers WHERE state='ACTIVE' LIMIT 2");
  if(cutovers.length!==1||!cutovers[0].spreadsheet_id)fail('CUTOVER_UNVERIFIED');
  const cutover=cutovers[0],book=cutover.spreadsheet_id;
  const findGrant=async()=>d1('SELECT grant_id, worker_version, preimage_digest FROM issue348_round_origin_grants WHERE spreadsheet_id=? AND fingerprint=? LIMIT 2',[book,fingerprint]);
  const isExactReceipt=(reply,grant)=>reply.ok&&reply.body.ok===true&&reply.body.outcome==='SETTLED'&&
    reply.body.servedVersion===version&&reply.body.receipt?.grantId===grant.grant_id&&
    reply.body.receipt.fingerprint===fingerprint&&reply.body.receipt.workerVersion===grant.worker_version&&
    reply.body.receipt.preimageDigest===grant.preimage_digest;

  const original=await readFailedDailyIncidentEvidence({DB,GOOGLE_SPREADSHEET_ID:book},phase==='INSPECT'?undefined:fingerprint);
  const matching=original&&original.source_version===1&&original.sheet_id===cutover.continuous_sheet_id&&
    original.sheet_name===cutover.continuous_sheet_name;
  const historical=matching&&(await d1("SELECT 1 AS present FROM admin_audit WHERE entity_key=? AND action='ISSUE296_HISTORICAL_DAILY_SETTLED' LIMIT 1",[original.entity_id])).length!==0;
  if(phase==='INSPECT'){
    if(!matching||historical)return {status:'NO_ELIGIBLE_A'};
    const fingerprintSha256=await evidence.failedDailyIncidentFingerprint(original);
    if(original.projection_state==='IN_FLIGHT')return {status:'ORIGIN_FOUND',fingerprintSha256};
    if(original.projection_state!=='VERIFIED')return {status:'NO_ELIGIBLE_A'};
    const images=await d1("SELECT preimage_digest FROM stable_expense_projection_preimages WHERE spreadsheet_id=? "+
      "AND entity_type='EXPENSE' AND projection='DAILY' AND entity_id=? AND sheet_id=CAST(? AS INTEGER) AND sheet_name=? "+
      "AND source_version=1 AND source_digest=? AND preimage_width=CAST(? AS INTEGER)",
      [book,original.entity_id,original.sheet_id,original.sheet_name,original.source_digest,original.before_columns]);
    if(images.length!==1||!digest.test(images[0].preimage_digest))return {status:'NO_ELIGIBLE_A'};
    const guard=settlement.verifiedHeldDailyGuard(original,images[0].preimage_digest);
    const rows=await d1(`SELECT 1 AS present WHERE ${guard.sql}`,guard.args);
    return rows.length===1?{status:'ORIGIN_VERIFIED',fingerprintSha256,preimageSha256:images[0].preimage_digest}:
      {status:'NO_ELIGIBLE_A'};
  }
  if(!matching||historical||original.projection_state!=='IN_FLIGHT')fail('ORIGIN_UNVERIFIED');
  if((await findGrant()).length)fail('READBACK_REQUIRED');
  await verifyProfile(version);
  const scope=await getScope();
  const workbook=hash(book);
  if(scope.workbookSha256!==workbook||scope.writerSha256!==env.ORIGIN_WRITER_SHA256)fail('SCOPE_DRIFT');
  const approvalSha256=originApprovalDigest(env,database.database_id,workbook);
  if(phase==='PREPARE')return {status:'APPROVAL_READY',approvalSha256};
  await requireOwnerApproval('Approved #348 A operation SHA-256: '+approvalSha256);
  await preflightWrite();
  const grantId=randomUUID(),preimage=env.ORIGIN_PREIMAGE_SHA256,fence=env.ORIGIN_FENCE_SHA256;
  try{
    const issued=await issueOriginGrant(d1,{grantId,version,writer:env.ORIGIN_WRITER_SHA256,fence,fingerprint,preimage,
      original,cutover,backupCreatedAt});
    if(issued.length!==1||issued[0].grant_id!==grantId)fail('GRANT_UNVERIFIED');
    await preflightWrite();
    const reply=await admin({action:'SETTLE_SCOPED_ORIGIN',grantId,fingerprint,
      jobId:original.job_id,preimageDigest:preimage,externalFenceDigest:fence,externalWritersFenced:true,ownerSupervising:true,
    });
    if(!isExactReceipt(reply,{grant_id:grantId,worker_version:version,preimage_digest:preimage})||
       reply.body.receipt.jobId!==original.job_id||reply.body.receipt.externalFenceDigest!==fence)fail('RECEIPT_UNVERIFIED');
    return {status:'SETTLED'};
  }catch{
    // The grant or original settlement may have committed. Never dispatch a
    // second operation; leave the existing grant for read-only recovery.
    fail('READBACK_REQUIRED');
  }
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    const result=await runOrigin(process.env);
    console.log('ISSUE348_'+result.status);
    if(result.noticeProof)console.log('END_NOTICE proof SHA-256: '+result.noticeProof);
    if(result.approvalSha256)console.log('Approval SHA-256: '+result.approvalSha256);
    if(result.adoptionApprovalSha256)console.log('B adoption approval SHA-256: '+result.adoptionApprovalSha256);
    if(result.fingerprintSha256)console.log('Original A fingerprint: '+result.fingerprintSha256);
    if(result.preimageSha256)console.log('Verified original DAILY preimage SHA-256: '+result.preimageSha256);
    if(result.resultDigest)console.log('Round result SHA-256: '+result.resultDigest);
    if(result.roundIdSha256)console.log('Round ID SHA-256: '+result.roundIdSha256);
    if(result.jobsSha256)console.log('Ordered selection SHA-256: '+result.jobsSha256);
    if(result.jobSha256)console.log('B job SHA-256: '+result.jobSha256);
    if(result.bProofSha256)console.log('B reservation proof SHA-256: '+result.bProofSha256);
    if(result.bLeaseSha256)console.log('B lease SHA-256: '+result.bLeaseSha256);
    if(result.bDailyRequestSha256)console.log('B DAILY request SHA-256: '+result.bDailyRequestSha256);
    if(result.bDailyProofSha256)console.log('B DAILY verification proof SHA-256: '+result.bDailyProofSha256);
    if(result.bDailyReadySha256)console.log('B DAILY READY SHA-256: '+result.bDailyReadySha256);
    if(result.bRawAdmissionSha256)console.log('B RAW admission SHA-256: '+result.bRawAdmissionSha256);
    if(result.bRawPauseSha256)console.log('B RAW PAUSE SHA-256: '+result.bRawPauseSha256);
    if(result.bRawRequestSha256)console.log('B RAW request SHA-256: '+result.bRawRequestSha256);
    if(result.bRawProofSha256)console.log('B RAW proof SHA-256: '+result.bRawProofSha256);
    if(result.bRawReadySha256)console.log('B RAW READY SHA-256: '+result.bRawReadySha256);
    if(result.bDetailAdmissionSha256)console.log('B DETAIL admission SHA-256: '+result.bDetailAdmissionSha256);
    if(result.bDetailPlanSha256)console.log('B DETAIL plan SHA-256: '+result.bDetailPlanSha256);
    if(result.bDetailPauseSha256)console.log('B DETAIL PAUSE SHA-256: '+result.bDetailPauseSha256);
    if(result.bDetailRequestSha256)console.log('B DETAIL request SHA-256: '+result.bDetailRequestSha256);
    if(result.bDetailProofSha256)console.log('B DETAIL proof SHA-256: '+result.bDetailProofSha256);
    if(result.bDetailReadySha256)console.log('B DETAIL READY SHA-256: '+result.bDetailReadySha256);
    if(result.bDetailContinuationSha256)console.log('B DETAIL continuation SHA-256: '+result.bDetailContinuationSha256);
    if(result.bFinalAdmissionSha256)console.log('B FINAL admission SHA-256: '+result.bFinalAdmissionSha256);
    if(result.bFinalPauseSha256)console.log('B FINAL PAUSE SHA-256: '+result.bFinalPauseSha256);
    if(result.bFinalProofSha256)console.log('B FINAL proof SHA-256: '+result.bFinalProofSha256);
    if(result.bFinalCloseSha256)console.log('B FINAL close SHA-256: '+result.bFinalCloseSha256);
    if(result.bJobSha256)console.log('B job SHA-256: '+result.bJobSha256);
    if(result.cParkProofSha256)console.log('C parked-B source proof SHA-256: '+result.cParkProofSha256);
    if(result.cParkSha256)console.log('C parked-B reservation SHA-256: '+result.cParkSha256);
    if(result.cJobSha256)console.log('C job SHA-256: '+result.cJobSha256);
    if(result.cReservationSha256)console.log('C reservation SHA-256: '+result.cReservationSha256);
    if(result.cAdoptionSha256)console.log('C adoption SHA-256: '+result.cAdoptionSha256);
    if(result.cParkAdoptionSha256)console.log('C parked adoption SHA-256: '+result.cParkAdoptionSha256);
    if(result.cParkBridgeSha256)console.log('C parked-B bridge SHA-256: '+result.cParkBridgeSha256);
    if(result.cDailyProofSha256)console.log('C DAILY proof SHA-256: '+result.cDailyProofSha256);
    if(result.cDailyReadySha256)console.log('C DAILY READY SHA-256: '+result.cDailyReadySha256);
    if(result.cRawPauseSha256)console.log('C RAW PAUSE SHA-256: '+result.cRawPauseSha256);
    if(result.cRawRequestSha256)console.log('C RAW request SHA-256: '+result.cRawRequestSha256);
    if(result.cRawProofSha256)console.log('C RAW proof SHA-256: '+result.cRawProofSha256);
    if(result.cDetailRecurringRequestSha256)console.log('C recurring DETAIL request SHA-256: '+result.cDetailRecurringRequestSha256);
    if(result.cDetailRecurringProofSha256)console.log('C recurring DETAIL proof SHA-256: '+result.cDetailRecurringProofSha256);
    if(result.cDetailRecurringReadySha256)console.log('C recurring DETAIL READY SHA-256: '+result.cDetailRecurringReadySha256);
    if(result.cFinalAdmissionSha256)console.log('C FINAL admission SHA-256: '+result.cFinalAdmissionSha256);
    if(result.cFinalObservationSha256)console.log('C FINAL notice observation SHA-256: '+result.cFinalObservationSha256);
    if(result.cDetailAdmissionSha256)console.log('C DETAIL admission SHA-256: '+result.cDetailAdmissionSha256);
    if(result.cDetailRequestSha256)console.log('C DETAIL request SHA-256: '+result.cDetailRequestSha256);
    if(result.cDetailProofSha256)console.log('C DETAIL proof SHA-256: '+result.cDetailProofSha256);
    if(result.cDetailReadySha256)console.log('C DETAIL READY SHA-256: '+result.cDetailReadySha256);
    if(result.cDetailContinuationSha256)console.log('C DETAIL continuation SHA-256: '+result.cDetailContinuationSha256);
    if(result.cDetailPauseSha256)console.log('C DETAIL PAUSE SHA-256: '+result.cDetailPauseSha256);
    if(result.cDetailStageIndex!==undefined)console.log('C DETAIL item index: '+result.cDetailStageIndex);
    if(result.cDetailPlanSha256)console.log('C DETAIL plan SHA-256: '+result.cDetailPlanSha256);
    if(result.cRawReadySha256)console.log('C RAW READY SHA-256: '+result.cRawReadySha256);
    if(result.cRawAdmissionSha256)console.log('C RAW admission SHA-256: '+result.cRawAdmissionSha256);
    if(result.cDailyRequestSha256)console.log('C DAILY request SHA-256: '+result.cDailyRequestSha256);
    if(result.cInitialPauseSha256)console.log('C initial PAUSE SHA-256: '+result.cInitialPauseSha256);
    if(result.bDetailStageIndex!==undefined)console.log('B DETAIL stage index: '+result.bDetailStageIndex);
    if(result.nextStage)console.log('Next stage: '+result.nextStage);
    if(result.nextStageIndex!=null)console.log('Next DETAIL stage index: '+result.nextStageIndex);
    if(result.itemCount!==undefined)console.log('B DETAIL item count: '+result.itemCount);
    if(result.selectedCount!==undefined)console.log('Selected members: '+result.selectedCount);
  }catch(error){
    const code=/^(?:ISSUE348|MONTHLY)_[A-Z0-9_]+$/.test(error?.message||'')?error.message:'ISSUE348_UNVERIFIED';
    console.error(code);
    process.exitCode=1;
  }
}
