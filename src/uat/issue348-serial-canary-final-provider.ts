import {serialUatDigest,serialUatNamespace} from '../../scripts/issue348-serial-uat-plan.mjs';
import {createGoogleOAuthLease} from '../sheets/google-auth';
import type {ReviewRequestBudget} from '../sheets/review-request-budget';
import {verifyStableExpenseProjections} from '../sheets/stable-expense-final-check';
import {readCompletedCanaryExpenseSource,readStableExpenseSource} from '../sheets/stable-expense-source';
import type {Env,SheetsSyncJob} from '../types';

type FinalJournal=Parameters<typeof verifyStableExpenseProjections>[3][number]&{preimage_digest:string};
type FinalSource={operation:string;sourceDigest:string;sourceRevision:number;binding:string}&
  ({lease:string}|{jobId:string;epochId:string});

export async function readCanaryFinalJournalProof(env:Env,job:SheetsSyncJob,target:FinalSource){
  const {operation,sourceRevision,sourceDigest,binding}=target;
  const source=await ('lease' in target?readStableExpenseSource(env,job,target.lease,operation):
    readCompletedCanaryExpenseSource(env,job,target.jobId,target.epochId,operation));
  if(!source||source.digest!==sourceDigest||source.revision!==sourceRevision)return null;
  const journals=await env.DB.prepare(`SELECT w.entity_id,w.projection,w.sheet_id,w.sheet_name,w.source_version,w.source_digest,w.state,w.operation_token,i.preimage_digest
    FROM stable_projection_writes w JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=w.spreadsheet_id
      AND i.entity_type=w.entity_type AND i.entity_id=w.entity_id AND i.projection=w.projection AND i.source_version=w.source_version
      AND i.source_digest=w.source_digest AND i.sheet_id=w.sheet_id AND i.sheet_name=w.sheet_name
    WHERE w.spreadsheet_id=? AND w.entity_type='EXPENSE' AND w.source_version=1 AND w.source_digest=? AND w.state='VERIFIED'
    ORDER BY w.projection,w.entity_id`).bind(env.GOOGLE_SPREADSHEET_ID,source.digest).all<FinalJournal>();
  if(journals.success!==true||journals.results?.length!==3)return null;
  const digest=await serialUatDigest([serialUatNamespace,'canary-final-proof',binding,operation,source.revision,source.digest,journals.results]);
  return {source,journals:journals.results,digest};
}

export async function verifyCanaryFinalWorkbook(env:Env,job:SheetsSyncJob,
  proof:NonNullable<Awaited<ReturnType<typeof readCanaryFinalJournalProof>>>,authorize:()=>Promise<boolean>,budget:ReviewRequestBudget){
  if(!await authorize())return false;
  const oauthLease=await createGoogleOAuthLease(env,budget,60000);
  await verifyStableExpenseProjections(env,job,proof.source,proof.journals,undefined,
    {kind:'continuous-expense',budget,oauthLease,authorizeRead:authorize,authorizeOnceWithOAuthLease:true});
  return authorize();
}
