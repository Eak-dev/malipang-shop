import { pilotUuid } from '../admin/serial-pilot-identity';
import type { Env, SheetsSyncJob } from '../types';
import { captureReleaseBAdoptionProfile } from './release-b-adoption';
import { releaseBAdoptedDailyOwnerScope, releaseBDailyIntegrity } from './release-b-daily-intent';
import { bindReleaseBLeaseScope } from './release-b-queue';

const reconcile={outcome:'RECONCILE'} as const;

/** Recover the original still-current adoption after its response was lost. */
export async function readReleaseBAdoption(env:Env,job:SheetsSyncJob,roundId:string,servedVersion:string){
  if(!pilotUuid.test(roundId)||!pilotUuid.test(servedVersion)||env.ISSUE348_ROUND_READ_ENABLED!=='true')return reconcile;
  try{
    const bound=await bindReleaseBLeaseScope(env,job),profile=captureReleaseBAdoptionProfile(env);
    if(!bound||!profile)return reconcile;
    const stable=()=>bound.stable()&&profile()&&env.CF_VERSION_METADATA?.id===servedVersion&&env.ISSUE348_ROUND_READ_ENABLED==='true';
    if(!stable())return reconcile;
    const row=await bound.db.prepare(`SELECT b.lease_token ${releaseBAdoptedDailyOwnerScope} AND ${releaseBDailyIntegrity}`)
      .bind(...bound.args,roundId).first<{lease_token:string}>();
    return row&&pilotUuid.test(row.lease_token)&&stable()?{outcome:'ADOPTED',roundId,leaseToken:row.lease_token} as const:reconcile;
  }catch{return reconcile;}
}
