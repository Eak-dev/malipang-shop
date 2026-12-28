import type {Env} from '../types';
import type {ContinuousSheetsReadPolicy} from './client';
import {createGoogleOAuthLease} from './google-auth';

export async function withProviderReadAuthority<Policy extends ContinuousSheetsReadPolicy|undefined,Result>(
  env:Env, policy:Policy, read:(policy:Policy)=>Promise<Result>,
):Promise<Result>{
  if(!policy?.authorizeRead)return read(policy);
  const {authorizeRead,budget}=policy;
  if(policy.authorizeOnceWithOAuthLease){
    if(env.STABLE_SHEETS_PACING_ENABLED!=='true'||!budget||!policy.oauthLease||!await authorizeRead())
      throw Error('SHEETS_READ_AUTHORITY_EXPIRED');
    return read(policy);
  }
  // Scoped reads use one request. Pin OAuth across the final D1 check so the
  // Sheets client cannot refresh its token after that check.
  if(env.STABLE_SHEETS_PACING_ENABLED!=='true'||!budget||!await authorizeRead())throw Error('SHEETS_READ_AUTHORITY_EXPIRED');
  const oauthLease=policy.oauthLease??await createGoogleOAuthLease(env,budget,60000);
  if(!await authorizeRead())throw Error('SHEETS_READ_AUTHORITY_EXPIRED');
  return read({...policy,oauthLease});
}
