import type { Env, SheetsSyncJob } from '../types';
import { InvocationBindingBudget } from '../sheets/invocation-binding-budget';
import { admitReleaseCFinal, readReleaseCFinalAdmission, type ReleaseCFinalAdmissionSelection } from '../sheets/release-c-final-admission';
import { readReleaseCFinalNotice, transitionReleaseCFinalNotice, type ReleaseCFinalNoticeSelection } from '../sheets/release-c-final-notice';
import { bridgeReleaseCParkedAdoption,prepareReleaseCParkBridge,readReleaseCParkBridge,
  type ReleaseCParkBridgePinnedSelection,type ReleaseCParkBridgePreview,type ReleaseCParkBridgeSelection } from '../sheets/release-c-park-bridge';
import { adoptReleaseB } from '../sheets/release-b-adoption';
import { readReleaseBAdoption } from '../sheets/release-b-adoption-history';
import { readReleaseBDailyProof, verifyReleaseBDailyProof } from '../sheets/release-b-daily-proof';
import { dispatchReleaseBDaily } from '../sheets/release-b-daily-provider';
import { settleReleaseBDailyReady } from '../sheets/release-b-daily-ready';
import { adoptReleaseC,type ReleaseCParkAdoptionPinnedSelection } from '../sheets/release-c-adoption';
import { adoptReleaseCAfterB, readReleaseCAfterBAdoption } from '../sheets/release-c-after-b-adoption';
import { dispatchReleaseCDaily } from '../sheets/release-c-daily-provider';
import { observeReleaseCDailyProof, readReleaseCDailyProof } from '../sheets/release-c-daily-proof';
import { readReleaseCDailyReady, transitionReleaseCDailyReady } from '../sheets/release-c-daily-ready';
import { readReleaseCPause, transitionReleaseCPause } from '../sheets/release-c-pause';
import { prepareReleaseBReservation, reserveReleaseRoundB } from './serial-round-b-reservation';
import { prepareReleaseCAfterB, readReleaseCAfterB, reserveReleaseCAfterB } from './serial-round-c-after-b';
import { prepareReleaseCPark, readOriginalReleaseCPark, recordReleaseCPark } from './serial-round-c-reservation';
import { admitReleaseBRaw, readReleaseBRawAdmission } from '../sheets/release-b-raw-admission';
import { transitionReleaseBRawPause } from '../sheets/release-b-raw-pause';
import { dispatchReleaseBRawLedger, readReleaseBRawLedger } from '../sheets/release-b-raw-ledger';
import { observeReleaseBRawProof, readReleaseBRawProof } from '../sheets/release-b-raw-proof';
import { transitionReleaseBRawReady, readReleaseBRawReady } from '../sheets/release-b-raw-ready';
import { admitReleaseBDetail, readReleaseBDetailAdmission } from '../sheets/release-b-detail-admission';
import { transitionReleaseBDetailPause, readReleaseBDetailPause } from '../sheets/release-b-detail-pause';
import { dispatchReleaseBDetailLedger, readReleaseBDetailLedger } from '../sheets/release-b-detail-ledger';
import { observeReleaseBDetailProof, readReleaseBDetailProof } from '../sheets/release-b-detail-proof';
import { transitionReleaseBDetailReady, readReleaseBDetailReady } from '../sheets/release-b-detail-ready';
import { continueReleaseBDetail, readReleaseBDetailContinuation } from '../sheets/release-b-detail-continuation';
import { admitReleaseBFinal, readReleaseBFinalAdmission } from '../sheets/release-b-final-admission';
import { transitionReleaseBFinalPause, readReleaseBFinalPause } from '../sheets/release-b-final-pause';
import { observeReleaseBFinalProof, readReleaseBFinalProof } from '../sheets/release-b-final-proof';
import { transitionReleaseBFinalClose, readReleaseBFinalClose } from '../sheets/release-b-final-close';
import { admitReleaseCRaw, readReleaseCRawAdmission } from '../sheets/release-c-raw-admission';
import { transitionReleaseCRawPause, readReleaseCRawPause } from '../sheets/release-c-raw-pause';
import { dispatchReleaseCRawLedger, readReleaseCRawLedger } from '../sheets/release-c-raw-ledger';
import { observeReleaseCRawProof, readReleaseCRawProof } from '../sheets/release-c-raw-proof';
import { transitionReleaseCRawReady, readReleaseCRawReady } from '../sheets/release-c-raw-ready';
import { admitReleaseCDetail, readReleaseCDetailAdmission } from '../sheets/release-c-detail-admission';
import { transitionReleaseCDetailPause, readReleaseCDetailPause } from '../sheets/release-c-detail-pause';
import { dispatchReleaseCDetailLedger, readReleaseCDetailLedger } from '../sheets/release-c-detail-ledger';
import { observeReleaseCDetailProof, readReleaseCDetailProof } from '../sheets/release-c-detail-proof';
import { transitionReleaseCDetailReady, readReleaseCDetailReady } from '../sheets/release-c-detail-ready';
import { continueReleaseCDetail, readReleaseCDetailContinuation } from '../sheets/release-c-detail-continuation';
import { readReleaseCRecurringDetailPause, transitionReleaseCRecurringDetailPause } from '../sheets/release-c-detail-recurring-pause';
import { dispatchReleaseCRecurringDetailLedger, observeReleaseCRecurringDetailLedger,
  readReleaseCRecurringDetailLedgerProof } from '../sheets/release-c-detail-recurring-ledger';
import { readReleaseCRecurringDetailReady, transitionReleaseCRecurringDetailReady } from '../sheets/release-c-detail-recurring-ready';
import { continueReleaseCRecurringDetail, readReleaseCRecurringDetailContinuation } from '../sheets/release-c-detail-recurring-continuation';
import { isPilotJobId, pilotUuid } from './serial-pilot-identity';

type Mode='RUN'|'DISPATCH'|'OBSERVE'|'READ';
type Executor<S>=(env:Env,job:SheetsSyncJob,selection:S,version:string,approvalDigest?:string)=>Promise<object>;
type Call=Record<Mode,Executor<never>|undefined>;
type Rule='job'|'uuid'|'sha'|'cEpoch'|'predecessor'|'noticePhase'|'sourceStage'|'ordinal'|'recurringOrdinal'|'continuedOrdinal'|'item';
type Stage={ordinal:0|1;fields:Record<string,Rule>;actions:Partial<Call>};
const hash=/^[a-f0-9]{64}$/;
const allowed={
  job:(value:unknown)=>typeof value==='string'&&isPilotJobId(value,false),
  uuid:(value:unknown)=>typeof value==='string'&&pilotUuid.test(value),
  sha:(value:unknown)=>typeof value==='string'&&hash.test(value),
  cEpoch:(value:unknown)=>typeof value==='string'&&value.startsWith('normal_scoped348_c_')&&pilotUuid.test(value.slice(19)),
  predecessor:(value:unknown)=>value==='EMPTY_DETAIL'||value==='DETAIL',
  sourceStage:(value:unknown)=>value==='EXPENSE_RAW'||value==='DETAIL',
  ordinal:(value:unknown)=>typeof value==='number'&&Number.isInteger(value)&&value>=1&&value<=500,
  recurringOrdinal:(value:unknown)=>typeof value==='number'&&Number.isInteger(value)&&value>=2&&value<=500,
  continuedOrdinal:(value:unknown)=>typeof value==='number'&&Number.isInteger(value)&&value>=2&&value<500,
  item:(value:unknown)=>typeof value==='string'&&/^item_[A-Za-z0-9_-]{1,128}$/.test(value),
  noticePhase:(value:unknown)=>value==='PAUSE'||value==='READY',
} satisfies Record<Rule,(value:unknown)=>boolean>;

function stage<S extends {roundId:string}>(ordinal:0|1,fields:{[K in keyof S]-?:Rule},actions:Partial<Record<Mode,Executor<S>>>):Stage{
  return {ordinal,fields,actions};
}

const afterB={roundId:'uuid',fingerprint:'sha',bJobId:'job',bCloseToken:'uuid',bCloseDigest:'sha',cJobId:'job',
  cSourceDigest:'sha',grantDigest:'sha',externalFenceDigest:'sha'} as const;
const cPause={...afterB,cClaimToken:'uuid',cEpochId:'cEpoch',reservationDigest:'sha'} as const;
const cDaily={roundId:'uuid',cJobId:'job',adoptionDigest:'sha',leaseToken:'uuid',grantDigest:'sha',externalFenceDigest:'sha'} as const;
const cRecurring={roundId:'uuid',cJobId:'job',receiptDigest:'sha',planDigest:'sha',continuationDigest:'sha',
  operationToken:'uuid',leaseToken:'uuid',stageIndex:'recurringOrdinal',itemId:'item',grantDigest:'sha',externalFenceDigest:'sha'} as const;
const productionParkAdoption=stage<ReleaseCParkAdoptionPinnedSelection>(1,
  {roundId:'uuid',fingerprint:'sha',jobId:'job',grantDigest:'sha',externalFenceDigest:'sha',bProofDigest:'sha',cParkReceiptDigest:'sha'},
  {RUN:adoptReleaseC});
const productionParkBridge=stage<ReleaseCParkBridgePinnedSelection>(1,
  {roundId:'uuid',cJobId:'job',claimToken:'uuid',leaseToken:'uuid',grantDigest:'sha',externalFenceDigest:'sha',
    bProofDigest:'sha',cParkReceiptDigest:'sha'},
  {RUN:bridgeReleaseCParkedAdoption,READ:(env,_job,selection,version)=>readReleaseCParkBridge(env,selection,version)});
const stages:Record<string,Stage>={
  B_RESERVE_PREPARE:stage<Parameters<typeof prepareReleaseBReservation>[1]>(0,
    {roundId:'uuid',fingerprint:'sha',jobId:'job',externalFenceDigest:'sha'},
    {OBSERVE:(env,_job,selection,version)=>prepareReleaseBReservation(env,selection,version)}),
  B_RESERVE:stage<Parameters<typeof reserveReleaseRoundB>[1]>(0,
    {roundId:'uuid',fingerprint:'sha',jobId:'job',grantDigest:'sha',proofDigest:'sha'},
    {RUN:(env,_job,selection,version)=>reserveReleaseRoundB(env,selection,version)}),
  B_ADOPT:stage<{roundId:string}>(0,{roundId:'uuid'},
    {RUN:(env,job,selection,_version,approvalDigest)=>adoptReleaseB(env,job,selection.roundId,approvalDigest),
      READ:(env,job,selection,version)=>readReleaseBAdoption(env,job,selection.roundId,version)}),
  B_DAILY_SEND:stage<{roundId:string;leaseToken:string}>(0,{roundId:'uuid',leaseToken:'uuid'},
    {RUN:(env,job,selection,_version,approvalDigest)=>dispatchReleaseBDaily(env,job,{outcome:'ADOPTED',...selection},approvalDigest)}),
  B_DAILY_PROOF:stage<Parameters<typeof verifyReleaseBDailyProof>[1]>(0,
    {roundId:'uuid',grantDigest:'sha',requestDigest:'sha'},
    {OBSERVE:(env,_job,selection,version)=>verifyReleaseBDailyProof(env,selection,version),
      READ:(env,_job,selection,version)=>readReleaseBDailyProof(env,selection,version)}),
  B_DAILY_READY:stage<Parameters<typeof settleReleaseBDailyReady>[1]>(0,
    {roundId:'uuid',grantDigest:'sha',proofDigest:'sha',externalFenceDigest:'sha'},
    {DISPATCH:(env,_job,selection,version)=>settleReleaseBDailyReady(env,selection,version,'DISPATCH'),
      OBSERVE:(env,_job,selection,version)=>settleReleaseBDailyReady(env,selection,version,'OBSERVE')}),
  B_RAW_ADMIT:stage<Parameters<typeof admitReleaseBRaw>[2]>(0,
    {roundId:'uuid',fingerprint:'sha',jobId:'job',readyDigest:'sha',grantDigest:'sha',externalFenceDigest:'sha'},
    {RUN:admitReleaseBRaw,
      READ:(env,_job,selection)=>readReleaseBRawAdmission(env,selection)}),
  B_RAW_PAUSE:stage<Parameters<typeof transitionReleaseBRawPause>[2]>(0,
    {roundId:'uuid',fingerprint:'sha',jobId:'job',readyDigest:'sha',admissionGrantDigest:'sha',operationToken:'uuid',
      leaseToken:'uuid',grantDigest:'sha',externalFenceDigest:'sha'},
    {DISPATCH:(env,job,selection)=>transitionReleaseBRawPause(env,job,selection,'DISPATCH'),
      OBSERVE:(env,job,selection)=>transitionReleaseBRawPause(env,job,selection,'OBSERVE')}),
  B_RAW_SEND:stage<Parameters<typeof dispatchReleaseBRawLedger>[2]>(0,
    {roundId:'uuid',fingerprint:'sha',jobId:'job',operationToken:'uuid',leaseToken:'uuid',pauseDigest:'sha',
      grantDigest:'sha',externalFenceDigest:'sha'},
    {RUN:dispatchReleaseBRawLedger,
      READ:(env,_job,selection)=>readReleaseBRawLedger(env,selection)}),
  B_RAW_PROOF:stage<Parameters<typeof observeReleaseBRawProof>[2]>(0,
    {roundId:'uuid',fingerprint:'sha',jobId:'job',operationToken:'uuid',leaseToken:'uuid',pauseDigest:'sha',
      grantDigest:'sha',externalFenceDigest:'sha',prepareToken:'uuid',dispatchToken:'uuid',requestDigest:'sha'},
    {OBSERVE:observeReleaseBRawProof,
      READ:(env,_job,selection,version)=>readReleaseBRawProof(env,selection,version)}),
  B_RAW_READY:stage<Parameters<typeof transitionReleaseBRawReady>[2]>(0,
    {roundId:'uuid',fingerprint:'sha',jobId:'job',operationToken:'uuid',leaseToken:'uuid',proofDigest:'sha',
      grantDigest:'sha',externalFenceDigest:'sha'},
    {DISPATCH:(env,job,selection)=>transitionReleaseBRawReady(env,job,selection,'DISPATCH'),
      OBSERVE:(env,job,selection)=>transitionReleaseBRawReady(env,job,selection,'OBSERVE'),
      READ:(env,_job,selection)=>readReleaseBRawReady(env,selection)}),
  B_DETAIL_ADMIT:stage<Parameters<typeof admitReleaseBDetail>[2]>(0,
    {roundId:'uuid',fingerprint:'sha',jobId:'job',readyDigest:'sha',grantDigest:'sha',externalFenceDigest:'sha'},
    {RUN:admitReleaseBDetail,
      READ:(env,_job,selection)=>readReleaseBDetailAdmission(env,selection)}),
  B_DETAIL_PAUSE:stage<Parameters<typeof transitionReleaseBDetailPause>[2]>(0,
    {roundId:'uuid',fingerprint:'sha',jobId:'job',readyDigest:'sha',planDigest:'sha',operationToken:'uuid',
      leaseToken:'uuid',grantDigest:'sha',externalFenceDigest:'sha'},
    {DISPATCH:(env,job,selection)=>transitionReleaseBDetailPause(env,job,selection,'DISPATCH'),
      OBSERVE:(env,job,selection)=>transitionReleaseBDetailPause(env,job,selection,'OBSERVE'),
      READ:(env,_job,selection)=>readReleaseBDetailPause(env,selection)}),
  B_DETAIL_SEND:stage<Parameters<typeof dispatchReleaseBDetailLedger>[2]>(0,
    {roundId:'uuid',fingerprint:'sha',jobId:'job',operationToken:'uuid',leaseToken:'uuid',planDigest:'sha',
      pauseDigest:'sha',grantDigest:'sha',externalFenceDigest:'sha'},
    {RUN:dispatchReleaseBDetailLedger,
      READ:(env,_job,selection)=>readReleaseBDetailLedger(env,selection)}),
  B_DETAIL_PROOF:stage<Parameters<typeof observeReleaseBDetailProof>[2]>(0,
    {roundId:'uuid',fingerprint:'sha',jobId:'job',operationToken:'uuid',leaseToken:'uuid',planDigest:'sha',
      pauseDigest:'sha',grantDigest:'sha',externalFenceDigest:'sha',prepareToken:'uuid',dispatchToken:'uuid',
      requestDigest:'sha'},
    {OBSERVE:observeReleaseBDetailProof,
      READ:(env,_job,selection,version)=>readReleaseBDetailProof(env,selection,version)}),
  B_DETAIL_READY:stage<Parameters<typeof transitionReleaseBDetailReady>[2]>(0,
    {roundId:'uuid',fingerprint:'sha',jobId:'job',operationToken:'uuid',leaseToken:'uuid',planDigest:'sha',
      pauseDigest:'sha',proofDigest:'sha',grantDigest:'sha',externalFenceDigest:'sha'},
    {DISPATCH:(env,job,selection)=>transitionReleaseBDetailReady(env,job,selection,'DISPATCH'),
      OBSERVE:(env,job,selection)=>transitionReleaseBDetailReady(env,job,selection,'OBSERVE'),
      READ:(env,_job,selection,version)=>readReleaseBDetailReady(env,selection,version)}),
  B_DETAIL_CONTINUE:stage<Parameters<typeof continueReleaseBDetail>[2]>(0,
    {roundId:'uuid',fingerprint:'sha',jobId:'job',priorOperationToken:'uuid',readyDigest:'sha',planDigest:'sha',
      grantDigest:'sha',externalFenceDigest:'sha'},
    {RUN:continueReleaseBDetail,
      READ:(env,_job,selection,version)=>readReleaseBDetailContinuation(env,selection,version)}),
  B_FINAL_ADMIT:stage<Parameters<typeof admitReleaseBFinal>[2]>(0,
    {roundId:'uuid',fingerprint:'sha',jobId:'job',priorOperationToken:'uuid',sourceStage:'sourceStage',readyDigest:'sha',
      planDigest:'sha',grantDigest:'sha',externalFenceDigest:'sha'},
    {RUN:admitReleaseBFinal,
      READ:(env,_job,selection,version)=>readReleaseBFinalAdmission(env,selection,version)}),
  B_FINAL_PAUSE:stage<Parameters<typeof transitionReleaseBFinalPause>[2]>(0,
    {roundId:'uuid',fingerprint:'sha',jobId:'job',readyDigest:'sha',planDigest:'sha',operationToken:'uuid',
      leaseToken:'uuid',grantDigest:'sha',externalFenceDigest:'sha'},
    {DISPATCH:(env,job,selection)=>transitionReleaseBFinalPause(env,job,selection,'DISPATCH'),
      OBSERVE:(env,job,selection)=>transitionReleaseBFinalPause(env,job,selection,'OBSERVE'),
      READ:(env,_job,selection,version)=>readReleaseBFinalPause(env,selection,version)}),
  B_FINAL_PROOF:stage<Parameters<typeof observeReleaseBFinalProof>[2]>(0,
    {roundId:'uuid',fingerprint:'sha',jobId:'job',operationToken:'uuid',leaseToken:'uuid',admissionToken:'uuid',
      planDigest:'sha',pauseDigest:'sha',grantDigest:'sha',externalFenceDigest:'sha'},
    {OBSERVE:observeReleaseBFinalProof,
      READ:(env,_job,selection,version)=>readReleaseBFinalProof(env,selection,version)}),
  B_FINAL_CLOSE:stage<Parameters<typeof transitionReleaseBFinalClose>[2]>(0,
    {roundId:'uuid',fingerprint:'sha',jobId:'job',operationToken:'uuid',leaseToken:'uuid',admissionToken:'uuid',
      planDigest:'sha',pauseDigest:'sha',proofSealToken:'uuid',proofDigest:'sha',grantDigest:'sha',
      externalFenceDigest:'sha'},
    {DISPATCH:(env,job,selection)=>transitionReleaseBFinalClose(env,job,selection,'DISPATCH'),
      OBSERVE:(env,job,selection)=>transitionReleaseBFinalClose(env,job,selection,'OBSERVE'),
      READ:(env,_job,selection,version)=>readReleaseBFinalClose(env,selection,version)}),
  C_RAW_ADMIT:stage<Parameters<typeof admitReleaseCRaw>[2]>(1,
    {roundId:'uuid',cJobId:'job',readyDigest:'sha',grantDigest:'sha',externalFenceDigest:'sha'},
    {RUN:admitReleaseCRaw,
      READ:(env,_job,selection,version)=>readReleaseCRawAdmission(env,selection,version)}),
  C_RAW_PAUSE:stage<Parameters<typeof transitionReleaseCRawPause>[2]>(1,
    {roundId:'uuid',cJobId:'job',rawReceiptDigest:'sha',operationToken:'uuid',leaseToken:'uuid',grantDigest:'sha',
      externalFenceDigest:'sha'},
    {DISPATCH:(env,job,selection)=>transitionReleaseCRawPause(env,job,selection,'DISPATCH'),
      OBSERVE:(env,job,selection)=>transitionReleaseCRawPause(env,job,selection,'OBSERVE'),
      READ:(env,_job,selection,version)=>readReleaseCRawPause(env,selection,version)}),
  C_RAW_SEND:stage<Parameters<typeof dispatchReleaseCRawLedger>[2]>(1,
    {roundId:'uuid',cJobId:'job',pauseDigest:'sha',operationToken:'uuid',leaseToken:'uuid',grantDigest:'sha',
      externalFenceDigest:'sha'},
    {RUN:dispatchReleaseCRawLedger,
      READ:(env,_job,selection,version)=>readReleaseCRawLedger(env,selection,version)}),
  C_RAW_PROOF:stage<Parameters<typeof observeReleaseCRawProof>[2]>(1,
    {roundId:'uuid',cJobId:'job',pauseDigest:'sha',operationToken:'uuid',leaseToken:'uuid',prepareToken:'uuid',
      dispatchToken:'uuid',requestDigest:'sha',grantDigest:'sha',externalFenceDigest:'sha'},
    {OBSERVE:observeReleaseCRawProof,
      READ:(env,_job,selection,version)=>readReleaseCRawProof(env,selection,version)}),
  C_RAW_READY:stage<Parameters<typeof transitionReleaseCRawReady>[2]>(1,
    {roundId:'uuid',cJobId:'job',rawProofDigest:'sha',operationToken:'uuid',leaseToken:'uuid',grantDigest:'sha',
      externalFenceDigest:'sha'},
    {DISPATCH:(env,job,selection)=>transitionReleaseCRawReady(env,job,selection,'DISPATCH'),
      OBSERVE:(env,job,selection)=>transitionReleaseCRawReady(env,job,selection,'OBSERVE'),
      READ:(env,_job,selection,version)=>readReleaseCRawReady(env,selection,version)}),
  C_DETAIL_ADMIT:stage<Parameters<typeof admitReleaseCDetail>[2]>(1,
    {roundId:'uuid',cJobId:'job',readyDigest:'sha',rawOperationToken:'uuid',rawLeaseToken:'uuid',grantDigest:'sha',
      externalFenceDigest:'sha'},
    {RUN:admitReleaseCDetail,
      READ:(env,_job,selection,version)=>readReleaseCDetailAdmission(env,selection,version)}),
  C_DETAIL_PAUSE:stage<Parameters<typeof transitionReleaseCDetailPause>[2]>(1,
    {roundId:'uuid',cJobId:'job',receiptDigest:'sha',planDigest:'sha',operationToken:'uuid',leaseToken:'uuid',
      stageIndex:'ordinal',itemId:'item',grantDigest:'sha',externalFenceDigest:'sha'},
    {DISPATCH:(env,job,selection)=>transitionReleaseCDetailPause(env,job,selection,'DISPATCH'),
      OBSERVE:(env,job,selection)=>transitionReleaseCDetailPause(env,job,selection,'OBSERVE'),
      READ:(env,_job,selection,version)=>readReleaseCDetailPause(env,selection,version)}),
  C_DETAIL_SEND:stage<Parameters<typeof dispatchReleaseCDetailLedger>[2]>(1,
    {roundId:'uuid',cJobId:'job',receiptDigest:'sha',planDigest:'sha',pauseDigest:'sha',operationToken:'uuid',
      leaseToken:'uuid',stageIndex:'ordinal',itemId:'item',grantDigest:'sha',externalFenceDigest:'sha'},
    {RUN:dispatchReleaseCDetailLedger,
      READ:(env,_job,selection,version)=>readReleaseCDetailLedger(env,selection,version)}),
  C_DETAIL_PROOF:stage<Parameters<typeof observeReleaseCDetailProof>[2]>(1,
    {roundId:'uuid',cJobId:'job',receiptDigest:'sha',planDigest:'sha',pauseDigest:'sha',operationToken:'uuid',
      leaseToken:'uuid',stageIndex:'ordinal',itemId:'item',grantDigest:'sha',externalFenceDigest:'sha',prepareToken:'uuid',
      dispatchToken:'uuid',requestDigest:'sha'},
    {OBSERVE:observeReleaseCDetailProof,
      READ:(env,_job,selection,version)=>readReleaseCDetailProof(env,selection,version)}),
  C_DETAIL_READY:stage<Parameters<typeof transitionReleaseCDetailReady>[2]>(1,
    {roundId:'uuid',cJobId:'job',receiptDigest:'sha',planDigest:'sha',pauseDigest:'sha',proofDigest:'sha',
      operationToken:'uuid',leaseToken:'uuid',stageIndex:'ordinal',itemId:'item',grantDigest:'sha',
      externalFenceDigest:'sha'},
    {DISPATCH:(env,job,selection)=>transitionReleaseCDetailReady(env,job,selection,'DISPATCH'),
      OBSERVE:(env,job,selection)=>transitionReleaseCDetailReady(env,job,selection,'OBSERVE'),
      READ:(env,_job,selection,version)=>readReleaseCDetailReady(env,selection,version)}),
  C_DETAIL_CONTINUE:stage<Parameters<typeof continueReleaseCDetail>[2]>(1,
    {roundId:'uuid',cJobId:'job',receiptDigest:'sha',planDigest:'sha',priorReadyDigest:'sha',priorProofDigest:'sha',
      priorOperationToken:'uuid',priorLeaseToken:'uuid',priorStageIndex:'ordinal',priorItemId:'item',grantDigest:'sha',
      externalFenceDigest:'sha'},
    {RUN:continueReleaseCDetail,
      READ:(env,_job,selection,version)=>readReleaseCDetailContinuation(env,selection,version)}),
  C_DETAIL_RECURRING_PAUSE:stage<Parameters<typeof transitionReleaseCRecurringDetailPause>[2]>(1,cRecurring,
    {DISPATCH:(env,job,selection)=>transitionReleaseCRecurringDetailPause(env,job,selection,'DISPATCH'),
      OBSERVE:(env,job,selection)=>transitionReleaseCRecurringDetailPause(env,job,selection,'OBSERVE'),
      READ:(env,_job,selection,version)=>readReleaseCRecurringDetailPause(env,selection,version)}),
  C_DETAIL_RECURRING_SEND:stage<Parameters<typeof dispatchReleaseCRecurringDetailLedger>[2]>(1,{...cRecurring,pauseDigest:'sha'},
    {RUN:dispatchReleaseCRecurringDetailLedger}),
  C_DETAIL_RECURRING_PROOF:stage<Parameters<typeof observeReleaseCRecurringDetailLedger>[2]>(1,
    {...cRecurring,pauseDigest:'sha',prepareToken:'uuid',dispatchToken:'uuid',requestDigest:'sha'},
    {OBSERVE:observeReleaseCRecurringDetailLedger,
      READ:(env,_job,selection,version)=>readReleaseCRecurringDetailLedgerProof(env,selection,version)}),
  C_DETAIL_RECURRING_READY:stage<Parameters<typeof transitionReleaseCRecurringDetailReady>[2]>(1,{...cRecurring,pauseDigest:'sha',proofDigest:'sha'},
    {DISPATCH:(env,job,selection)=>transitionReleaseCRecurringDetailReady(env,job,selection,'DISPATCH'),
      OBSERVE:(env,job,selection)=>transitionReleaseCRecurringDetailReady(env,job,selection,'OBSERVE'),
      READ:(env,_job,selection,version)=>readReleaseCRecurringDetailReady(env,selection,version)}),
  C_DETAIL_RECURRING_CONTINUE:stage<Parameters<typeof continueReleaseCRecurringDetail>[2]>(1,
    {roundId:'uuid',cJobId:'job',receiptDigest:'sha',planDigest:'sha',continuationDigest:'sha',priorOperationToken:'uuid',
      priorLeaseToken:'uuid',priorStageIndex:'continuedOrdinal',priorItemId:'item',priorReadyDigest:'sha',priorProofDigest:'sha',
      grantDigest:'sha',externalFenceDigest:'sha'},
    {RUN:continueReleaseCRecurringDetail,
      READ:(env,_job,selection,version)=>readReleaseCRecurringDetailContinuation(env,selection,version)}),
  C_FROM_PARK_PREPARE:stage<Parameters<typeof prepareReleaseCPark>[1]>(1,
    {roundId:'uuid',fingerprint:'sha',bJobId:'job',cJobId:'job',bProofDigest:'sha',externalFenceDigest:'sha'},
    {OBSERVE:(env,_job,selection)=>prepareReleaseCPark(env,selection)}),
  C_FROM_PARK:stage<Parameters<typeof recordReleaseCPark>[1]>(1,
    {roundId:'uuid',fingerprint:'sha',bJobId:'job',cJobId:'job',grantDigest:'sha',proofDigest:'sha',
      externalFenceDigest:'sha',pauseStyleDigest:'sha'},
    {RUN:(env,_job,selection)=>recordReleaseCPark(env,selection),READ:(env,_job,selection)=>readOriginalReleaseCPark(env,selection)}),
  C_PARK_ADOPT:stage<Parameters<typeof adoptReleaseC>[2]>(1,
    {roundId:'uuid',fingerprint:'sha',jobId:'job',grantDigest:'sha',externalFenceDigest:'sha'},{RUN:adoptReleaseC}),
  C_FROM_COMPLETED_B_PREPARE:stage<Parameters<typeof prepareReleaseCAfterB>[2]>(0,
    {roundId:'uuid',fingerprint:'sha',bJobId:'job',bCloseToken:'uuid',bCloseDigest:'sha',cJobId:'job',externalFenceDigest:'sha'},
    {OBSERVE:prepareReleaseCAfterB}),
  C_FROM_COMPLETED_B:stage<Parameters<typeof reserveReleaseCAfterB>[2]>(0,afterB,
    {RUN:reserveReleaseCAfterB,READ:(env,_job,selection,version)=>readReleaseCAfterB(env,selection,version)}),
  C_INITIAL_PAUSE:stage<Parameters<typeof transitionReleaseCPause>[2]>(1,cPause,
    {DISPATCH:(env,job,selection)=>transitionReleaseCPause(env,job,selection,'DISPATCH'),
      OBSERVE:(env,job,selection)=>transitionReleaseCPause(env,job,selection,'OBSERVE'),
      READ:(env,_job,selection,version)=>readReleaseCPause(env,selection,version)}),
  C_COMPLETED_B_ADOPT:stage<Parameters<typeof adoptReleaseCAfterB>[2]>(1,{...cPause,pauseDigest:'sha'},
    {RUN:adoptReleaseCAfterB,READ:(env,_job,selection,version)=>readReleaseCAfterBAdoption(env,selection,version)}),
  C_DAILY_SEND:stage<Parameters<typeof dispatchReleaseCDaily>[2]>(1,cDaily,{RUN:dispatchReleaseCDaily}),
  C_DAILY_PROOF:stage<Parameters<typeof observeReleaseCDailyProof>[2]>(1,{...cDaily,dispatchToken:'uuid',requestDigest:'sha'},
    {OBSERVE:observeReleaseCDailyProof,READ:(env,_job,selection,version)=>readReleaseCDailyProof(env,selection,version)}),
  C_DAILY_READY:stage<Parameters<typeof transitionReleaseCDailyReady>[2]>(1,{...cDaily,proofDigest:'sha'},
    {DISPATCH:(env,job,selection)=>transitionReleaseCDailyReady(env,job,selection,'DISPATCH'),
      OBSERVE:(env,job,selection)=>transitionReleaseCDailyReady(env,job,selection,'OBSERVE'),
      READ:(env,_job,selection,version)=>readReleaseCDailyReady(env,selection,version)}),
  C_PARK_BRIDGE_PREPARE:stage<ReleaseCParkBridgePreview>(1,
    {roundId:'uuid',cJobId:'job',claimToken:'uuid',leaseToken:'uuid',bProofDigest:'sha',cParkReceiptDigest:'sha'},
    {OBSERVE:prepareReleaseCParkBridge}),
  C_PARK_BRIDGE:stage<ReleaseCParkBridgeSelection>(1,
    {roundId:'uuid',cJobId:'job',claimToken:'uuid',leaseToken:'uuid',grantDigest:'sha',externalFenceDigest:'sha'},
    {RUN:bridgeReleaseCParkedAdoption,READ:(env,_job,selection,version)=>readReleaseCParkBridge(env,selection,version)}),
  C_FINAL_ADMIT:stage<ReleaseCFinalAdmissionSelection>(1,
    {roundId:'uuid',cJobId:'job',predecessor:'predecessor',cursorDigest:'sha',planDigest:'sha',receiptDigest:'sha',
      operationToken:'uuid',leaseToken:'uuid',grantDigest:'sha',externalFenceDigest:'sha'},
    {RUN:admitReleaseCFinal,READ:(env,_job,selection,version)=>readReleaseCFinalAdmission(env,selection,version)}),
  C_FINAL_NOTICE:stage<ReleaseCFinalNoticeSelection>(1,
    {roundId:'uuid',cJobId:'job',admissionToken:'uuid',admissionDigest:'sha',operationToken:'uuid',leaseToken:'uuid',
      phase:'noticePhase',grantDigest:'sha',externalFenceDigest:'sha'},
    {DISPATCH:(env,job,selection)=>transitionReleaseCFinalNotice(env,job,selection,'DISPATCH'),
      OBSERVE:(env,job,selection)=>transitionReleaseCFinalNotice(env,job,selection,'OBSERVE'),
      READ:(env,_job,selection,version)=>readReleaseCFinalNotice(env,selection,version)}),
};

function object(value:unknown):value is Record<string,unknown>{
  return typeof value==='object'&&value!==null&&!Array.isArray(value);
}

export async function handleReleaseRoundStage(env:Env,body:Record<string,unknown>,version:string|null){
  const {DB:db,GOOGLE_SPREADSHEET_ID:book}=env;
  const reply=(status:number,details:object)=>Response.json({...details,servedVersion:version},{status,headers:{'cache-control':'no-store'}});
  const unavailable=()=>reply(409,{ok:false,outcome:'RECONCILE'});
  const allowedStage=()=>env.ISSUE348_ROUND_TYPED_STAGES_ENABLED==='true';
  const isProduction=()=>env.APP_ENV==='production'||env.RUNTIME_MODE==='production';
  const production=isProduction();
  const stable=()=>allowedStage()&&env.DB===db&&env.GOOGLE_SPREADSHEET_ID===book&&env.CF_VERSION_METADATA?.id===version&&
    isProduction()===production;
  if(!allowedStage())return reply(404,{ok:false});
  const {stage,mode,jobId,selection,approvalDigest}=body;
  const approvedContinuation=(stage==='B_ADOPT'||stage==='B_DAILY_SEND')&&mode==='RUN'&&typeof approvalDigest==='string'&&hash.test(approvalDigest);
  if(Object.keys(body).length!==(approvedContinuation?6:5)||typeof stage!=='string'||!Object.hasOwn(stages,stage)||
    typeof mode!=='string'||!['RUN','DISPATCH','OBSERVE','READ'].includes(mode)||typeof jobId!=='string'||!isPilotJobId(jobId,false)||
    !object(selection))return reply(400,{ok:false});
  const definition=production&&stage==='C_PARK_BRIDGE'?productionParkBridge
    : production&&stage==='C_PARK_ADOPT'?productionParkAdoption:stages[stage]!;
  const run=definition.actions[mode as Mode];
  const fields=Object.entries(definition.fields);
  const targetJob=definition.ordinal===0?selection.jobId??selection.bJobId:selection.cJobId??selection.jobId;
  if(!run||Object.keys(selection).length!==fields.length||
    !fields.every(([name,rule])=>Object.hasOwn(selection,name)&&allowed[rule](selection[name]))||
    (targetJob!==undefined&&targetJob!==jobId))return reply(400,{ok:false});
  // Later Production write stages need protected continuation authority.
  const observesBDaily=stage==='B_DAILY_PROOF'&&mode==='OBSERVE';
  const updatesBDailyReady=stage==='B_DAILY_READY'&&(mode==='DISPATCH'||mode==='OBSERVE');
  const admitsBRaw=stage==='B_RAW_ADMIT'&&mode==='RUN';
  const pausesBRaw=stage==='B_RAW_PAUSE'&&(mode==='DISPATCH'||mode==='OBSERVE');
  const sendsBRaw=stage==='B_RAW_SEND'&&mode==='RUN';
  const observesBRaw=stage==='B_RAW_PROOF'&&mode==='OBSERVE';
  const settlesBRaw=stage==='B_RAW_READY'&&(mode==='DISPATCH'||mode==='OBSERVE');
  const admitsBDetail=stage==='B_DETAIL_ADMIT'&&mode==='RUN';
  const pausesBDetail=stage==='B_DETAIL_PAUSE'&&(mode==='DISPATCH'||mode==='OBSERVE');
  const sendsBDetail=stage==='B_DETAIL_SEND'&&mode==='RUN';
  const observesBDetail=stage==='B_DETAIL_PROOF'&&mode==='OBSERVE';
  const settlesBDetail=stage==='B_DETAIL_READY'&&(mode==='DISPATCH'||mode==='OBSERVE');
  const continuesBDetail=stage==='B_DETAIL_CONTINUE'&&mode==='RUN';
  const admitsBFinal=stage==='B_FINAL_ADMIT'&&mode==='RUN';
  const pausesBFinal=stage==='B_FINAL_PAUSE'&&(mode==='DISPATCH'||mode==='OBSERVE');
  const observesBFinal=stage==='B_FINAL_PROOF'&&mode==='OBSERVE';
  const closesBFinal=stage==='B_FINAL_CLOSE'&&(mode==='DISPATCH'||mode==='OBSERVE');
  const reservesCAfterB=(stage==='C_FROM_COMPLETED_B'&&mode==='RUN')||
    (stage==='C_FROM_COMPLETED_B_PREPARE'&&mode==='OBSERVE');
  const pausesCAfterB=stage==='C_INITIAL_PAUSE'&&(mode==='DISPATCH'||mode==='OBSERVE');
  const reservesCFromPark=(stage==='C_FROM_PARK'&&mode==='RUN')||(stage==='C_FROM_PARK_PREPARE'&&mode==='OBSERVE');
  const sendsCDaily=stage==='C_DAILY_SEND'&&mode==='RUN';
  const adoptsCAfterB=stage==='C_COMPLETED_B_ADOPT'&&mode==='RUN';
  const bridgesCFromPark=(stage==='C_PARK_BRIDGE'&&mode==='RUN')||(stage==='C_PARK_BRIDGE_PREPARE'&&mode==='OBSERVE');
  const observesCDaily=stage==='C_DAILY_PROOF'&&mode==='OBSERVE';
  const updatesCDailyReady=stage==='C_DAILY_READY'&&(mode==='DISPATCH'||mode==='OBSERVE');
  const admitsCRaw=stage==='C_RAW_ADMIT'&&mode==='RUN';
  const adoptsCFromPark=stage==='C_PARK_ADOPT'&&mode==='RUN';
  const pausesCRaw=stage==='C_RAW_PAUSE'&&(mode==='DISPATCH'||mode==='OBSERVE');
  const sendsCRaw=stage==='C_RAW_SEND'&&mode==='RUN';
  const observesCRaw=stage==='C_RAW_PROOF'&&mode==='OBSERVE';
  const admitsCFinal=stage==='C_FINAL_ADMIT'&&mode==='RUN';
  const updatesCFinal=stage==='C_FINAL_NOTICE'&&(mode==='DISPATCH'||mode==='OBSERVE');
  const sendsCRecurringDetail=stage==='C_DETAIL_RECURRING_SEND'&&mode==='RUN';
  const observesCRecurringDetail=stage==='C_DETAIL_RECURRING_PROOF'&&mode==='OBSERVE';
  const updatesCRecurringDetail=stage==='C_DETAIL_RECURRING_READY'&&(mode==='DISPATCH'||mode==='OBSERVE');
  const continuesCRecurringDetail=stage==='C_DETAIL_RECURRING_CONTINUE'&&mode==='RUN';
  const pausesCRecurringDetail=stage==='C_DETAIL_RECURRING_PAUSE'&&(mode==='DISPATCH'||mode==='OBSERVE');
  const continuesCDetail=stage==='C_DETAIL_CONTINUE'&&mode==='RUN';
  const sendsCDetail=stage==='C_DETAIL_SEND'&&mode==='RUN';
  const observesCDetail=stage==='C_DETAIL_PROOF'&&mode==='OBSERVE';
  const updatesCDetailReady=stage==='C_DETAIL_READY'&&(mode==='DISPATCH'||mode==='OBSERVE');
  const pausesCDetail=stage==='C_DETAIL_PAUSE'&&(mode==='DISPATCH'||mode==='OBSERVE');
  const admitsCDetail=stage==='C_DETAIL_ADMIT'&&mode==='RUN';
  const settlesCRaw=stage==='C_RAW_READY'&&(mode==='DISPATCH'||mode==='OBSERVE');
  const protectedStage=approvedContinuation||observesBDaily||updatesBDailyReady||admitsBRaw||pausesBRaw||sendsBRaw||
    observesBRaw||settlesBRaw||admitsBDetail||pausesBDetail||sendsBDetail||observesBDetail||settlesBDetail||continuesBDetail||
    admitsBFinal||pausesBFinal||observesBFinal||closesBFinal||reservesCAfterB||pausesCAfterB||reservesCFromPark||sendsCDaily||adoptsCAfterB||bridgesCFromPark||observesCDaily||
    updatesCDailyReady||admitsCRaw||pausesCRaw||sendsCRaw||observesCRaw||settlesCRaw||admitsCDetail||pausesCDetail||sendsCDetail||observesCDetail||updatesCDetailReady||continuesCDetail||pausesCRecurringDetail||
    sendsCRecurringDetail||observesCRecurringDetail||updatesCRecurringDetail||continuesCRecurringDetail||
    admitsCFinal||updatesCFinal||adoptsCFromPark;
  if(production&&mode!=='READ'&&stage!=='B_RESERVE_PREPARE'&&stage!=='B_RESERVE'&&!protectedStage)
    return unavailable();
  if(!book||!version||!pilotUuid.test(version)||!stable())return unavailable();
  try{
    const budget=new InvocationBindingBudget({d1:50,queue:1});
    const invoked={...env,DB:budget.wrapD1(db)};
    const scoped=await invoked.DB.prepare(`SELECT j.entity_key,j.trace_id FROM serial_pilot_release_round_scopes scope
      JOIN serial_pilot_rounds r ON r.round_id=scope.round_id
      JOIN serial_pilot_round_items i ON i.round_id=r.round_id AND i.ordinal=? AND i.job_id=?
      JOIN sync_jobs j ON j.job_id=i.job_id AND j.entity_type='EXPENSE' AND j.entity_version=1
      WHERE scope.round_id=? AND scope.spreadsheet_id=? AND (r.state='OPEN' OR (?='READ' AND r.state='CLOSED'))
        AND ( ? IS NULL OR scope.fingerprint=? )`)
      .bind(definition.ordinal,jobId,selection.roundId,book,mode,selection.fingerprint??null,selection.fingerprint??null)
      .first<{entity_key:string;trace_id:string}>();
    if(!scoped?.entity_key||!scoped.trace_id||!stable())return unavailable();
    const job:SheetsSyncJob={kind:'SHEETS_SYNC',entityType:'EXPENSE',entityKey:scoped.entity_key,entityVersion:1,traceId:scoped.trace_id};
    const result=await run(invoked,job,selection as never,version,approvedContinuation?approvalDigest:undefined);
    return stable()?reply(200,result):unavailable();
  }catch{return unavailable();}
}
