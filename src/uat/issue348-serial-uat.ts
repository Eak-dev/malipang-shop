import { pilotUuid } from '../admin/serial-pilot-identity';
import { buildSerialUatFixture, serialUatDigest, serialUatNamespace } from '../../scripts/issue348-serial-uat-plan.mjs';
import { seedSerialUatExpense,serialUatExpenseIdentity } from './issue348-serial-seed';
import { controlUatFixtureRound } from './issue348-serial-round';
import { controlUatOrigin, type OriginAction } from './issue348-serial-origin';
import { controlUatViews, viewsActions, type UatViewsEnv } from './issue348-serial-views';
import { controlUatCutoverStart, cutoverStartPath, type UatCutoverStartEnv } from './issue348-serial-cutover-start';
import { controlUatReportStage, parseUatReportStagePath, type UatReportStagesEnv } from './issue348-serial-report-stages';
import { controlUatFinalize, parseUatFinalizePath, type UatFinalizeEnv } from './issue348-serial-cutover-finalize';
import { controlUatRoundFence, uatRoundFencePath, type UatRoundFenceEnv } from './issue348-serial-round-fence';
import { controlUatProvenance, uatProvenancePath, type UatProvenanceEnv } from './issue348-serial-provenance';
import { dispatchUatOrigin, type UatOriginDispatchEnv } from './issue348-serial-origin-dispatch';
import { controlUatReserveB,type UatReserveBEnv } from './issue348-serial-reserve-b';
import {adoptUatReservedBPause,readUatBAdoption,type UatAdoptionEnv} from './issue348-serial-adopt-b';
import {controlUatBDailySend,type UatBDailySendEnv} from './issue348-serial-b-daily-send';
import {controlUatBDailyProof,type UatBDailyProofEnv} from './issue348-serial-b-daily-proof';
import {controlUatBDailyReady,type UatBDailyReadyEnv} from './issue348-serial-b-daily-ready';
import {controlUatBProjectionPause,type UatBProjectionPauseEnv} from './issue348-serial-b-projection-pause';
import {controlUatBProjectionSend,type UatBProjectionSendEnv} from './issue348-serial-b-projection-send';
import {controlUatBProjectionProof,type UatBProjectionProofEnv} from './issue348-serial-b-projection-proof';
import {controlUatBProjectionReady,type UatBProjectionReadyEnv} from './issue348-serial-b-projection-ready';
import {controlUatBFinal,type UatBFinalEnv} from './issue348-serial-b-final';
import {controlUatBFinalClose,type UatBFinalCloseEnv} from './issue348-serial-b-final-close';
import {controlUatReserveC,type UatReserveCEnv} from './issue348-serial-reserve-c';
import {controlUatParkB,type UatParkBEnv} from './issue348-serial-park-b';
import { controlUatCanarySetup,parseUatCanarySetupPath,type UatCanarySetupEnv } from './issue348-serial-canary-setup';

interface IdentityEnv extends UatRoundFenceEnv, UatCutoverStartEnv, UatViewsEnv, UatReportStagesEnv, UatFinalizeEnv, UatProvenanceEnv, UatOriginDispatchEnv, UatReserveBEnv, UatCanarySetupEnv, UatAdoptionEnv, UatBDailySendEnv, UatBDailyProofEnv, UatBDailyReadyEnv, UatBProjectionPauseEnv, UatBProjectionSendEnv, UatBProjectionProofEnv, UatBProjectionReadyEnv, UatBFinalEnv, UatBFinalCloseEnv, UatReserveCEnv, UatParkBEnv {
  ISSUE348_UAT_IDENTITY_ENABLED?: string;
  ISSUE348_UAT_IDENTITY_TOKEN?: string;
  ISSUE348_UAT_SEED_ENABLED?: string;
  ISSUE348_UAT_OPEN_ENABLED?: string;
}

interface IdentityRow {
  scope_sha256: string | null;
  round_id: string | null;
}

const digest = /^[0-9a-f]{64}$/;
const tokenFormat = /^[A-Za-z0-9_-]{43,128}$/;

function authorized(request: Request, token: string): boolean {
  const expected = `Bearer ${token}`;
  const received = request.headers.get('authorization') ?? '';
  if (received.length !== expected.length) return false;
  let difference = 0;
  for (let index = 0; index < expected.length; index++) {
    difference |= received.charCodeAt(index) ^ expected.charCodeAt(index);
  }
  return difference === 0;
}

function reply(status: number, body: object): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

function identityResponse(row: IdentityRow, scope: string, state: 'FRESH' | 'EXISTING'): Response {
  if (!row.scope_sha256 || !row.round_id || !digest.test(row.scope_sha256) || !pilotUuid.test(row.round_id)) {
    return reply(503, { error: 'IDENTITY_UNVERIFIED' });
  }
  if (row.scope_sha256 !== scope) return reply(409, { error: 'SCOPE_CONFLICT' });
  return reply(200, { state, roundId: row.round_id });
}

type FixtureAction = 'seed' | 'open' | 'read' | 'prepare' | 'prepared' | 'dispatch' | 'reserve-b' | 'read-b-reservation' | 'adopt-b' | 'read-b-adoption' | 'send-b-daily' | 'read-b-daily-send' | 'settle-b-daily' | 'read-b-daily-proof' | 'release-b-daily' | 'recover-b-daily-ready' | 'read-b-daily-ready' | 'pause-b-projection' | 'read-b-projection-pause' | 'send-b-projection' | 'read-b-projection-send' | 'settle-b-projection' | 'read-b-projection-proof' | 'release-b-projection' | 'recover-b-projection-ready' | 'read-b-projection-ready' | 'verify-b-final' | 'read-b-final' | 'close-b-final' | 'recover-b-final-close' | 'read-b-final-close' | 'reserve-c' | 'read-c-reservation' | 'park-b-reserve-c' | 'read-parked-b-transfer' | OriginAction;
const actions = new Map<string, FixtureAction>([
  ['/round-fixture/seed', 'seed'], ['/round-control/open', 'open'], ['/round-control/read', 'read'],
  ['/round-origin/inspect', 'inspect'], ['/round-origin/probe', 'probe'], ['/round-origin/settle', 'settle'],
  ['/round-origin/prepare', 'prepare'], ['/round-origin/prepared', 'prepared'], ['/round-origin/dispatch', 'dispatch'],
  ['/round-control/reserve-b','reserve-b'], ['/round-control/read-b-reservation','read-b-reservation'],
  ['/round-control/adopt-b','adopt-b'], ['/round-control/read-b-adoption','read-b-adoption'],
  ['/round-control/send-b-daily','send-b-daily'], ['/round-control/read-b-daily-send','read-b-daily-send'],
  ['/round-control/settle-b-daily','settle-b-daily'], ['/round-control/read-b-daily-proof','read-b-daily-proof'],
  ['/round-control/release-b-daily','release-b-daily'], ['/round-control/recover-b-daily-ready','recover-b-daily-ready'],
  ['/round-control/read-b-daily-ready','read-b-daily-ready'],
  ['/round-control/pause-b-projection','pause-b-projection'], ['/round-control/read-b-projection-pause','read-b-projection-pause'],
  ['/round-control/send-b-projection','send-b-projection'], ['/round-control/read-b-projection-send','read-b-projection-send'],
  ['/round-control/settle-b-projection','settle-b-projection'], ['/round-control/read-b-projection-proof','read-b-projection-proof'],
  ['/round-control/release-b-projection','release-b-projection'], ['/round-control/recover-b-projection-ready','recover-b-projection-ready'],
  ['/round-control/read-b-projection-ready','read-b-projection-ready'],
  ['/round-control/verify-b-final','verify-b-final'], ['/round-control/read-b-final','read-b-final'],
  ['/round-control/close-b-final','close-b-final'], ['/round-control/recover-b-final-close','recover-b-final-close'],
  ['/round-control/read-b-final-close','read-b-final-close'],
  ['/round-control/reserve-c','reserve-c'], ['/round-control/read-c-reservation','read-c-reservation'],
  ['/round-control/park-b-reserve-c','park-b-reserve-c'], ['/round-control/read-parked-b-transfer','read-parked-b-transfer'],
]);

async function fixtureAction(action: FixtureAction, request: Request, env: IdentityEnv, runKey: string, scope: string,
  binding: string): Promise<Response> {
  if (action === 'seed' && env.ISSUE348_UAT_SEED_ENABLED !== 'true') return reply(503, { error: 'SEED_NOT_READY' });
  if (action === 'open' && env.ISSUE348_UAT_OPEN_ENABLED !== 'true') return reply(503, { error: 'OPEN_NOT_READY' });
  if (action === 'reserve-b' && env.ISSUE348_UAT_B_RESERVATION_ENABLED !== 'true') return reply(409, { error: 'B_RESERVATION_NOT_READY' });
  const originDispatch=action==='prepare'||action==='prepared'||action==='dispatch';
  if (originDispatch && action!=='prepared' && env.ISSUE348_UAT_ORIGIN_DISPATCH_ENABLED !== 'true')
    return reply(409, { error: 'ORIGIN_DISPATCH_NOT_READY' });
  const version = env.CF_VERSION_METADATA?.id;
  if (!version || !pilotUuid.test(version) || request.headers.get('x-uat-worker-version') !== version) {
    return reply(409, { error: 'WORKER_VERSION_MISMATCH' });
  }
  const database = env.ISSUE348_UAT_D1_ID, workbook = env.ISSUE348_UAT_SPREADSHEET_ID;
  if (!database || !pilotUuid.test(database) || !workbook || !/^[A-Za-z0-9_-]{20,128}$/.test(workbook) ||
      await serialUatDigest([serialUatNamespace, database, workbook]) !== binding) {
    return reply(409, { error: 'BINDING_CONFLICT' });
  }
  const runId = request.headers.get('x-uat-run-id') ?? '';
  const caseId = request.headers.get('x-uat-case') ?? '';
  const month = request.headers.get('x-uat-month') ?? '';
  const roundId = request.headers.get('x-uat-round-id') ?? '';
  let fixture;
  try { fixture = await buildSerialUatFixture({ runId, caseId, month }); }
  catch { return reply(400, { error: 'FIXTURE_INPUT_INVALID' }); }
  if (!pilotUuid.test(roundId) || await serialUatDigest([serialUatNamespace, runId]) !== runKey ||
      await serialUatDigest([serialUatNamespace, database, workbook, caseId, fixture.planSha256]) !== scope) {
    return reply(409, { error: 'SCOPE_CONFLICT' });
  }

  const db = env.UAT_DB;
  const fixtureSql = `SELECT s.namespace FROM issue348_uat_round_identity r JOIN issue348_uat_binding_guard b
    ON b.singleton=1 AND b.binding_sha256=?
    JOIN serial_source_provenance_activation s ON s.singleton=1 AND s.spreadsheet_id=?
    WHERE r.run_key=? AND r.scope_sha256=? AND r.round_id=?`;
  const readySql = `${fixtureSql}
      AND EXISTS (SELECT 1 FROM continuous_daily_cutovers c JOIN serial_job_provenance_activation j
        ON j.singleton=1 AND j.spreadsheet_id=c.spreadsheet_id WHERE c.spreadsheet_id=s.spreadsheet_id AND c.state='ACTIVE')
      AND NOT EXISTS (SELECT 1 FROM sqlite_master WHERE type='trigger' AND name IN ('serial_source_provenance_not_ready','serial_job_provenance_not_ready'))
      AND (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN (
        'serial_source_provenance_no_update','serial_source_provenance_no_delete','serial_source_provenance_no_replace',
        'serial_source_provenance_namespace_guard','serial_source_provenance_insert_guard','serial_source_provenance_update_guard',
        'serial_source_provenance_delete_guard','serial_source_job_birth_guard',
        'serial_job_provenance_insert_guard','serial_job_provenance_update_guard','serial_job_provenance_delete_guard',
        'serial_job_provenance_activation_no_update','serial_job_provenance_activation_no_delete','serial_job_provenance_activation_no_replace',
        'continuous_daily_post_no_delete','continuous_daily_post_no_update','continuous_daily_post_no_replace','continuous_daily_record_post_cutover'))=18
      AND NOT EXISTS (SELECT 1 FROM serial_pilot_rounds x WHERE x.round_id=r.round_id OR x.state IN ('PREPARING','OPEN'))`;
  const readiness = [binding, workbook, runKey, scope, roundId];
  const failed = (error: string) => reply(409, { error });
  const guard = (sql: string, namespace: string) => db.prepare(`SELECT CASE WHEN (${sql})=?
    THEN 1 ELSE json_extract('invalid','$') END AS ok`).bind(...readiness, namespace);
  if (action === 'seed') {
    const role = request.headers.get('x-uat-role');
    const position = fixture.plan.expenses.findIndex(entry => entry.role === role);
    const expense = fixture.plan.expenses[position];
    if (!expense) return failed('SCOPE_CONFLICT');
    const ready = await db.prepare(readySql).bind(...readiness).first<{ namespace: string }>().catch(() => null);
    if (!ready || !/^[0-9a-f]{32}$/.test(ready.namespace)) return failed('SEED_NOT_READY');
    const member = await seedSerialUatExpense(db, workbook, ready.namespace, roundId, expense,
      fixture.plan.expenses[position - 1], guard(readySql, ready.namespace));
    return reply(200, { roundId, workerVersion: version, member });
  }

  const fingerprint = request.headers.get('x-uat-origin-fingerprint') ?? '';
  const preimageDigest = request.headers.get('x-uat-origin-preimage');
  if ((((action !== 'inspect' && !originDispatch) || fingerprint || preimageDigest !== null) && !digest.test(fingerprint)) ||
      ((action === 'open' || action === 'settle' || action==='reserve-b' || preimageDigest !== null) && !digest.test(preimageDigest ?? ''))) {
    return reply(400, { error: 'FIXTURE_INPUT_INVALID' });
  }
  const saved = await db.prepare(fixtureSql).bind(...readiness).first<{ namespace: string }>();
  if (!saved || !/^[0-9a-f]{32}$/.test(saved.namespace)) return failed('SCOPE_CONFLICT');
  if (action === 'inspect' || action === 'probe' || action === 'settle' || originDispatch) {
    const expense = fixture.plan.expenses[0];
    if (!expense || expense.role !== 'A') return failed('ORIGIN_UNVERIFIED');
    const context = { db, binding, workbook, roundId, version,
      namespace: saved.namespace, expense, ...(fingerprint ? { fingerprint } : {}),
      ...(preimageDigest !== null ? { preimageDigest } : {}),
      readiness: guard(readySql, saved.namespace) };
    if(originDispatch){
      const dispatched=await dispatchUatOrigin(action,env,context);
      if('error'in dispatched)return reply(dispatched.error==='ORIGIN_DISPATCH_NOT_READY'?409:503,{error:dispatched.error});
      if('paused'in dispatched)return reply(200,{state:'PAUSED',roundId,workerVersion:version});
    }
    const result = await controlUatOrigin(originDispatch?'inspect':action, env, context);
    if(action==='dispatch'&&(!('receipt'in result)||result.receipt?.state!=='IN_FLIGHT'))return reply(503,{error:'ORIGIN_DISPATCH_UNVERIFIED'});
    return 'receipt' in result ? reply(200, result.receipt) : failed(result.error);
  }
  const parkB=action==='park-b-reserve-c'||action==='read-parked-b-transfer';
  if(parkB||action==='reserve-c'||action==='read-c-reservation'){
    const code=parkB?'PARK_B_TRANSFER':'C_RESERVATION';
    const grantId=request.headers.get('x-uat-c-grant-id')??'',bJobId=request.headers.get('x-uat-b-job-id')??'';
    const cJobId=request.headers.get('x-uat-c-job-id')??'';
    if(![grantId,bJobId,cJobId].every(id=>pilotUuid.test(id)))return reply(400,{error:`${code}_INPUT_INVALID`});
    const expense=fixture.plan.expenses.find(member=>member.role==='C');
    if(!expense||parkB&&!['safe-hold','four-statuses'].includes(caseId))return failed(`${code}_NOT_READY`);
    const {expenseId:cExpenseId}=await serialUatExpenseIdentity(saved.namespace,roundId,expense);
    const pin={roundId,bJobId,cJobId,cExpenseId,grantId,binding,month,fingerprint};
    const result=parkB?await controlUatParkB(action==='read-parked-b-transfer',env,pin):
      await controlUatReserveC(action==='read-c-reservation',env,pin);
    if(result.state==='NOT_READY')return failed(`${code}_NOT_READY`);
    return result.state==='UNKNOWN'?reply(503,{error:`${code}_UNVERIFIED`}):reply(200,{...result,workerVersion:version});
  }
  const readyAction=action==='release-b-daily'?'write':action==='recover-b-daily-ready'?'recover':action==='read-b-daily-ready'?'read':null;
  const pausing=action==='pause-b-projection'||action==='read-b-projection-pause';
  const ledgerSend=action==='send-b-projection'||action==='read-b-projection-send';
  const ledgerProof=action==='settle-b-projection'||action==='read-b-projection-proof';
  const ledgerReadyAction=action==='release-b-projection'?'write':action==='recover-b-projection-ready'?'recover':action==='read-b-projection-ready'?'read':null;
  const finalProof=action==='verify-b-final'||action==='read-b-final';
  const finalClose=action==='close-b-final'?'write':action==='recover-b-final-close'?'recover':action==='read-b-final-close'?'read':null;
  if(finalClose||finalProof||ledgerReadyAction||ledgerProof||ledgerSend||pausing||readyAction||action==='adopt-b'||action==='read-b-adoption'||action==='send-b-daily'||action==='read-b-daily-send'||
     action==='settle-b-daily'||action==='read-b-daily-proof'){
    const adopting=action==='adopt-b'||action==='read-b-adoption';
    const proving=action==='settle-b-daily'||action==='read-b-daily-proof';
    const code=finalClose?'B_FINAL_CLOSE':finalProof?'B_FINAL':ledgerReadyAction?'B_PROJECTION_READY':ledgerProof?'B_PROJECTION_PROOF':ledgerSend?'B_PROJECTION_SEND':pausing?'B_PROJECTION_PAUSE':readyAction?'B_DAILY_READY':adopting?'B_ADOPTION':proving?'B_DAILY_PROOF':'B_DAILY_SEND';
    const grantId=request.headers.get('x-uat-b-grant-id')??'',jobId=request.headers.get('x-uat-b-job-id')??'';
    if(!pilotUuid.test(grantId)||!pilotUuid.test(jobId))return reply(400,{error:`${code}_INPUT_INVALID`});
    const chosen=await db.prepare(`SELECT j.entity_key,j.trace_id FROM serial_pilot_round_items i
      JOIN serial_pilot_round_bindings b ON b.round_id=i.round_id AND b.spreadsheet_id=? AND b.fingerprint=?
      JOIN sync_jobs j ON j.job_id=i.job_id AND j.entity_type='EXPENSE' AND j.entity_version=1
      WHERE i.round_id=? AND i.ordinal=0 AND i.job_id=?`).bind(workbook,fingerprint,roundId,jobId).first<{entity_key:string;trace_id:string}>();
    if(!chosen)return failed(`${code}_NOT_READY`);
    const pin={roundId,jobId,grantId,binding};
    if(finalClose){
      const result=await controlUatBFinalClose(finalClose,env,{...pin,month});
      if(result.state==='NOT_READY')return failed('B_FINAL_CLOSE_NOT_READY');
      return result.state==='UNKNOWN'?reply(503,{error:'B_FINAL_CLOSE_UNVERIFIED'}):reply(200,{...result,workerVersion:version});
    }
    if(finalProof){
      const result=await controlUatBFinal(action==='read-b-final',env,{...pin,month});
      if(result.state==='NOT_READY')return failed('B_FINAL_NOT_READY');
      return result.state==='UNKNOWN'?reply(503,{error:'B_FINAL_UNVERIFIED'}):reply(200,{...result,workerVersion:version});
    }
    if(ledgerReadyAction){
      const result=await controlUatBProjectionReady(ledgerReadyAction,env,{...pin,month});
      if(result.state==='NOT_READY')return failed('B_PROJECTION_READY_NOT_READY');
      return result.state==='UNKNOWN'?reply(503,{error:'B_PROJECTION_READY_UNVERIFIED'}):reply(200,{...result,workerVersion:version});
    }
    if(ledgerProof){
      const result=await controlUatBProjectionProof(action==='read-b-projection-proof',env,{...pin,month});
      if(result.state==='NOT_READY')return failed('B_PROJECTION_PROOF_NOT_READY');
      return result.state==='UNKNOWN'?reply(503,{error:'B_PROJECTION_PROOF_UNVERIFIED'}):reply(200,{...result,workerVersion:version});
    }
    if(ledgerSend){
      const result=await controlUatBProjectionSend(action==='read-b-projection-send',env,{...pin,month});
      if(result.state==='NOT_READY')return failed('B_PROJECTION_SEND_NOT_READY');
      return result.state==='UNKNOWN'?reply(503,{error:'B_PROJECTION_SEND_UNVERIFIED'}):reply(200,{...result,workerVersion:version});
    }
    if(pausing){
      const result=await controlUatBProjectionPause(action==='read-b-projection-pause',env,{...pin,month});
      if(result.state==='NOT_READY')return failed('B_PROJECTION_PAUSE_NOT_READY');
      return result.state==='UNKNOWN'?reply(503,{error:'B_PROJECTION_PAUSE_UNVERIFIED'}):reply(200,{...result,workerVersion:version});
    }
    if(readyAction){
      const result=await controlUatBDailyReady(readyAction,env,{...pin,month});
      if(result.state==='NOT_READY')return failed('B_DAILY_READY_NOT_READY');
      return result.state==='UNKNOWN'?reply(503,{error:'B_DAILY_READY_UNVERIFIED'}):reply(200,{...result,workerVersion:version});
    }
    if(proving){
      const result=await controlUatBDailyProof(action==='read-b-daily-proof',env,{...pin,month});
      if(result.state==='NOT_READY')return failed('B_DAILY_PROOF_NOT_READY');
      return result.state==='UNKNOWN'?reply(503,{error:'B_DAILY_PROOF_UNVERIFIED'}):reply(200,{...result,workerVersion:version});
    }
    if(!adopting){
      const result=await controlUatBDailySend(action==='read-b-daily-send',env,{...pin,month});
      if(result.state==='NOT_READY')return failed('B_DAILY_SEND_NOT_READY');
      return result.state==='UNKNOWN'?reply(503,{error:'B_DAILY_SEND_UNVERIFIED'}):reply(200,{...result,workerVersion:version});
    }
    if(action==='adopt-b'){
      const isolationSha256=request.headers.get('x-uat-b-isolation-sha256')??'',expiresAt=request.headers.get('x-uat-b-grant-expires-at')??'';
      if(!digest.test(isolationSha256)||!Number.isFinite(Date.parse(expiresAt))||new Date(expiresAt).toISOString()!==expiresAt)
        return reply(400,{error:'B_ADOPTION_INPUT_INVALID'});
      const result=await adoptUatReservedBPause(env,{...pin,fingerprint,workerVersion:version,isolationSha256,expiresAt,
        job:{kind:'SHEETS_SYNC',entityType:'EXPENSE',entityVersion:1,entityKey:chosen.entity_key,traceId:chosen.trace_id}});
      if(result==='NOT_READY')return failed('B_ADOPTION_NOT_READY');
    }
    const receipt=await readUatBAdoption(env,pin);
    return receipt?reply(200,{...receipt,state:'ADOPTION_RECORDED',workerVersion:version}):reply(503,{error:'B_ADOPTION_UNVERIFIED'});
  }
  if(action==='reserve-b'||action==='read-b-reservation'){
    const selected=await controlUatFixtureRound({db,workbook,namespace:saved.namespace,roundId,expenses:fixture.plan.expenses,fingerprint,preimageDigest});
    const expense=fixture.plan.expenses[1],b='receipt'in selected?selected.receipt.members[0]:null;
    if(!b||b.role!=='B'||!expense||expense.role!=='B')return failed('B_RESERVATION_NOT_READY');
    const result=await controlUatReserveB(action==='read-b-reservation',env,{db,workbook,binding,roundId,version,namespace:saved.namespace,
      fingerprint,preimageDigest,b,expense});
    return 'receipt'in result?reply(200,{...result.receipt,workerVersion:version}):failed(result.error);
  }
  const openReadySql = `${readySql}
    AND EXISTS (SELECT 1 FROM serial_pilot_round_fence_activation WHERE singleton=1)
    AND NOT EXISTS (SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='serial_pilot_fence_not_ready')
    AND (SELECT count(*) FROM sqlite_master WHERE type='trigger' AND name IN ('serial_pilot_fence_open',
      'serial_pilot_fence_reservation','serial_pilot_round_insert','serial_pilot_round_transition','serial_pilot_items_insert',
      'serial_pilot_items_no_update','serial_pilot_items_no_delete','serial_pilot_bindings_insert',
      'serial_pilot_bindings_no_update','serial_pilot_bindings_no_delete'))=10`;
  const result = await controlUatFixtureRound({ db, workbook, namespace: saved.namespace, roundId,
    expenses: fixture.plan.expenses, fingerprint, preimageDigest }, action === 'open' ? guard(openReadySql, saved.namespace) : undefined);
  return 'receipt' in result ? reply(200, { ...result.receipt, workerVersion: version }) : failed(result.error);
}

export default {
  async fetch(request: Request, env: IdentityEnv): Promise<Response> {
    const path = new URL(request.url).pathname;
    const action = actions.get(path),viewsAction=viewsActions.get(path),reportStage=parseUatReportStagePath(path),finalize=parseUatFinalizePath(path);
    const recoverStart=path===`${cutoverStartPath}/read`,cutoverStart=path===cutoverStartPath||recoverStart;
    const provenanceRead=path===`${uatProvenancePath}/read`,provenance=provenanceRead||path===`${uatProvenancePath}/apply`;
    const roundFenceRead=path===`${uatRoundFencePath}/read`,roundFence=roundFenceRead||path===`${uatRoundFencePath}/apply`;
    const canarySetup=parseUatCanarySetupPath(path);
    if (!action && !viewsAction && !cutoverStart && !reportStage && !finalize && !provenance && !roundFence && !canarySetup && !['/round-identity/claim', '/round-identity/read'].includes(path)) {
      return reply(404, { error: 'NOT_FOUND' });
    }
    if (request.method !== 'POST') return reply(405, { error: 'METHOD_NOT_ALLOWED' });
    const token = env.ISSUE348_UAT_IDENTITY_TOKEN ?? '';
    if (env.ISSUE348_UAT_IDENTITY_ENABLED !== 'true' || !env.UAT_DB || !tokenFormat.test(token)) {
      return reply(503, { error: 'IDENTITY_DISABLED' });
    }
    if (!authorized(request, token)) return reply(401, { error: 'UNAUTHORIZED' });

    const binding = request.headers.get('x-uat-binding-sha256') ?? '';
    if (canarySetup) {
      if (!digest.test(binding)) return reply(400,{error:'CANARY_SETUP_INPUT_INVALID'});
      try {
        const result=await controlUatCanarySetup(canarySetup,env,request,binding);
        return reply(result.status,result.body);
      } catch {
        return reply(503,{error:'CANARY_SETUP_UNVERIFIED'});
      }
    }
    if (roundFence) {
      if (!digest.test(binding)) return reply(400,{error:'ROUND_FENCE_INPUT_INVALID'});
      try {
        const result=await controlUatRoundFence(roundFenceRead,env,request,binding);
        return reply(result.status,result.body);
      } catch {
        return reply(503,{error:'ROUND_FENCE_UNVERIFIED'});
      }
    }
    if (provenance) {
      if (!digest.test(binding)) return reply(400,{error:'PROVENANCE_INPUT_INVALID'});
      try {
        const result=await controlUatProvenance(provenanceRead,env,request,binding);
        return reply(result.status,result.body);
      } catch {
        return reply(503,{error:'PROVENANCE_UNVERIFIED'});
      }
    }
    if (finalize) {
      if (!digest.test(binding)) return reply(400,{error:'CUTOVER_FINAL_INPUT_INVALID'});
      try {
        const result=await controlUatFinalize(finalize,env,request,binding);
        return reply(result.status,result.body);
      } catch {
        return reply(503,{error:'CUTOVER_FINAL_UNVERIFIED'});
      }
    }
    if (reportStage) {
      if (!digest.test(binding)) return reply(400,{error:'REPORT_STAGE_INPUT_INVALID'});
      try {
        const result=await controlUatReportStage(reportStage,env,request,binding);
        return reply(result.status,result.body);
      } catch {
        return reply(503,{error:'REPORT_STAGE_UNVERIFIED'});
      }
    }
    if (cutoverStart) {
      if (!digest.test(binding)) return reply(400,{error:'CUTOVER_START_INPUT_INVALID'});
      try {
        const result=await controlUatCutoverStart(recoverStart,env,request,binding);
        return reply(result.status,result.body);
      } catch {
        return reply(503,{error:'CUTOVER_START_UNVERIFIED'});
      }
    }
    if (viewsAction) {
      if (!digest.test(binding)) return reply(400, { error: 'VIEWS_INPUT_INVALID' });
      try {
        const result=await controlUatViews(viewsAction,env,request,binding);
        return reply(result.status,result.body);
      } catch {
        return reply(503, { error: 'VIEWS_UNVERIFIED' });
      }
    }
    const runKey = request.headers.get('x-uat-run-key') ?? '';
    const scope = request.headers.get('x-uat-scope-sha256') ?? '';
    if (!digest.test(runKey) || !digest.test(scope) || !digest.test(binding)) {
      return reply(400, { error: 'INVALID_IDENTITY_REQUEST' });
    }

    try {
      if (action) return await fixtureAction(action, request, env, runKey, scope, binding);
      const db = env.UAT_DB;
      const lookup = db.prepare(`
        SELECT i.scope_sha256, i.round_id FROM issue348_uat_binding_guard b
        LEFT JOIN issue348_uat_round_identity i ON i.run_key = ?
        WHERE b.singleton = 1 AND b.binding_sha256 = ?
      `).bind(runKey, binding);
      if (path === '/round-identity/read') {
        const row = await lookup.first<IdentityRow>();
        if (!row) return reply(409, { error: 'BINDING_CONFLICT' });
        if (row.round_id === null && row.scope_sha256 === null) return reply(404, { error: 'IDENTITY_NOT_FOUND' });
        return identityResponse(row, scope, 'EXISTING');
      }

      const roundId = crypto.randomUUID();
      const insert = db.prepare(`
        INSERT INTO issue348_uat_round_identity (run_key, scope_sha256, round_id)
        SELECT ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM issue348_uat_binding_guard WHERE singleton = 1 AND binding_sha256 = ?)
          AND NOT EXISTS (SELECT 1 FROM issue348_uat_round_identity WHERE run_key = ?)
      `).bind(runKey, scope, roundId, binding, runKey);
      const [claim, read] = await db.batch<IdentityRow>([insert, lookup]);
      const changes = claim?.meta.changes;
      if (!claim?.success || !read?.success || !Array.isArray(read.results) || (changes !== 0 && changes !== 1)) {
        return reply(503, { error: 'IDENTITY_UNVERIFIED' });
      }
      const row = read.results[0];
      if (read.results.length === 0 && changes === 0) return reply(409, { error: 'BINDING_CONFLICT' });
      if (read.results.length !== 1 || !row || (changes === 1 && row.round_id !== roundId)) {
        return reply(503, { error: 'IDENTITY_UNVERIFIED' });
      }
      return identityResponse(row, scope, changes === 1 ? 'FRESH' : 'EXISTING');
    } catch {
      const error = action === 'seed' ? 'SEED_UNVERIFIED' : action === 'open' || action === 'read' ? 'OPEN_UNVERIFIED' :
        action === 'dispatch' || action === 'prepare' || action === 'prepared' ? 'ORIGIN_DISPATCH_UNVERIFIED' :
        action === 'park-b-reserve-c' || action === 'read-parked-b-transfer' ? 'PARK_B_TRANSFER_UNVERIFIED' :
        action === 'reserve-c' || action === 'read-c-reservation' ? 'C_RESERVATION_UNVERIFIED' :
        action === 'reserve-b' || action === 'read-b-reservation' ? 'B_RESERVATION_UNVERIFIED' :
        action === 'adopt-b' || action === 'read-b-adoption' ? 'B_ADOPTION_UNVERIFIED' :
        action === 'send-b-daily' || action === 'read-b-daily-send' ? 'B_DAILY_SEND_UNVERIFIED' :
        action === 'settle-b-daily' || action === 'read-b-daily-proof' ? 'B_DAILY_PROOF_UNVERIFIED' :
        action === 'close-b-final' || action === 'recover-b-final-close' || action === 'read-b-final-close' ? 'B_FINAL_CLOSE_UNVERIFIED' :
        action === 'verify-b-final' || action === 'read-b-final' ? 'B_FINAL_UNVERIFIED' :
        action === 'release-b-projection' || action === 'recover-b-projection-ready' || action === 'read-b-projection-ready' ? 'B_PROJECTION_READY_UNVERIFIED' :
        action === 'settle-b-projection' || action === 'read-b-projection-proof' ? 'B_PROJECTION_PROOF_UNVERIFIED' :
        action === 'send-b-projection' || action === 'read-b-projection-send' ? 'B_PROJECTION_SEND_UNVERIFIED' :
        action === 'pause-b-projection' || action === 'read-b-projection-pause' ? 'B_PROJECTION_PAUSE_UNVERIFIED' :
        action === 'release-b-daily' || action === 'recover-b-daily-ready' || action === 'read-b-daily-ready' ? 'B_DAILY_READY_UNVERIFIED' :
        action === 'settle' ? 'SETTLEMENT_UNVERIFIED' : action ? 'ORIGIN_UNVERIFIED' : 'IDENTITY_UNVERIFIED';
      return reply(503, { error });
    }
  },
};
