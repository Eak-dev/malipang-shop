import { handleAdmin } from '../admin/handler';
import { pilotUuid } from '../admin/serial-pilot-identity';
import type { Env } from '../types';
import { serialUatDigest, serialUatNamespace } from '../../scripts/issue348-serial-uat-plan.mjs';
import { parseUatCutoverTabs, uatWorkbookCutoverEnv, type UatCutoverEnv } from './issue348-serial-cutover-config';

export const uatReleaseRoundPath='/round-release';
const roundActions=new Set([
  'OPEN_SCOPED_ROUND','REOPEN_SCOPED_ROUND','RETIRE_SCOPED_ROUND','READ_ROUND_RESULT','CLOSE_ROUND',
  'READ_B_RESERVATION','RUN_SCOPED_STAGE',
]);

export interface UatReleaseRoundEnv extends UatCutoverEnv, Partial<Pick<Env,'ISSUE348_ROUND_OPEN_ENABLED'|
  'ISSUE348_ROUND_READ_ENABLED'|'ISSUE348_ROUND_CLOSE_ENABLED'|'ISSUE348_ROUND_B_RESERVATION_ENABLED'>> {
  ISSUE348_UAT_RELEASE_ROUND_ENABLED?:string;
  ISSUE348_UAT_IDENTITY_TOKEN?:string;
}

/** Reuse the actual admin handler on the private synthetic workbook and D1. */
export async function controlUatReleaseRound(request:Request,env:UatReleaseRoundEnv,binding:string,ctx:ExecutionContext) {
  const reject=(status:number,error:string)=>Response.json({error},{status,headers:{'cache-control':'no-store'}});
  if(env.ISSUE348_UAT_RELEASE_ROUND_ENABLED!=='true')return reject(404,'RELEASE_ROUND_DISABLED');
  const {UAT_DB:db,ISSUE348_UAT_D1_ID:database,ISSUE348_UAT_SPREADSHEET_ID:book,
    ISSUE348_UAT_GOOGLE_SERVICE_ACCOUNT_EMAIL:writer,ISSUE348_UAT_GOOGLE_PRIVATE_KEY_BASE64:key,
    ISSUE348_UAT_IDENTITY_TOKEN:token}=env;
  const version=env.CF_VERSION_METADATA?.id,ids=parseUatCutoverTabs(env.ISSUE348_UAT_CUTOVER_TABS);
  if(!version||!pilotUuid.test(version)||request.headers.get('x-uat-worker-version')!==version)
    return reject(409,'WORKER_VERSION_MISMATCH');
  if(!db||!database||!pilotUuid.test(database)||!book||!/^[A-Za-z0-9_-]{20,128}$/.test(book)||!ids||!writer||!key||!token||
      await serialUatDigest([serialUatNamespace,database,book])!==binding)return reject(409,'BINDING_CONFLICT');
  let body:Record<string,unknown>;
  try{
    const raw=await request.text();
    if(raw.length>8192)return reject(413,'RELEASE_ROUND_INPUT_TOO_LARGE');
    const input:unknown=JSON.parse(raw);
    if(typeof input!=='object'||input===null||Array.isArray(input))return reject(400,'RELEASE_ROUND_INPUT_INVALID');
    body=input as Record<string,unknown>;
  }catch{return reject(400,'RELEASE_ROUND_INPUT_INVALID');}
  if(typeof body.action!=='string'||!roundActions.has(body.action))return reject(400,'RELEASE_ROUND_INPUT_INVALID');
  const scopedEnv={
    ...env,...uatWorkbookCutoverEnv(db,book,writer,key,ids),ADMIN_TOKEN:token,CF_VERSION_METADATA:env.CF_VERSION_METADATA,
    STABLE_RECOVERY_GATE_ENABLED:'false',STABLE_CANCELLATION_PREIMAGE_ENABLED:'true',SHEETS_SYNC_ENABLED:'true',
    CONTINUOUS_DAILY_ENABLED:'true',STABLE_SCOPED_REVIEW_ENABLED:'true',
    MONTHLY_REPORT_OPERATOR_ENABLED:'true',TIMEZONE:'Asia/Bangkok',STABLE_SHEETS_READ_BUDGET_PER_MINUTE:'55',
  } as Env;
  const scopedRequest=new Request('https://malipang-issue348-serial-uat.invalid/admin/stable-sync/serial-round-recovery',{
    method:'POST',headers:{authorization:request.headers.get('authorization')??'',
      'content-type':'application/json','x-malipang-expected-worker-version':version},body:JSON.stringify(body),
  });
  return handleAdmin(scopedRequest,scopedEnv,ctx);
}
