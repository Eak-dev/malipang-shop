import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import provider from '../dist/sheets/release-c-daily-provider.js';
import {runCDailySend} from '../scripts/prod-issue348-c-daily-send.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const round={round_id:'34567890-abcd-4abc-8abc-000000000001',spreadsheet_id:'synthetic-book'};
const lease='34567890-abcd-4abc-8abc-000000000002';
const claim='34567890-abcd-4abc-8abc-000000000003';
const version='34567890-abcd-4abc-8abc-000000000004';
const close='34567890-abcd-4abc-8abc-000000000005';
const prepared='34567890-abcd-4abc-8abc-000000000006';
const dispatch='34567890-abcd-4abc-8abc-000000000007';
const job='sync_34567890-abcd-4abc-8abc-000000000008',adoption=hash('adoption'),fence=hash('fence');
const writer=hash('writer'),fingerprint=hash('fingerprint');

function fixture({parked=false,protectedB=true,backupCreatedAt=Date.now(),ack='settled'}={}){
  let grant,receipt,raw;
  const events=[];
  const origin={c_job_id:job,adoption_digest:adoption,lease_token:lease,lease_until:'2026-12-20T06:00:00.000Z',
    adopted_at:'2026-12-20T05:55:00.000Z',c_claim_token:claim,c_source_revision:7,c_source_digest:hash('source'),
    posting_month:'2026-12',close_token:parked?null:close,park_bridge_digest:parked?hash('bridge'):null,current_month:1,lease_active:1};
  const env={ROUND_C_ADOPTION_SHA256:adoption,ORIGIN_FENCE_SHA256:fence,ORIGIN_FINGERPRINT:fingerprint,
    ORIGIN_WRITER_SHA256:writer,EXPECTED_WORKER_VERSION_SHA256:hash(version),PRODUCTION_CHANGE:'test',
    DEPLOY_RUN_ID:'123',BACKUP_RUN_ID:'456',ROUND_ID_SHA256:hash(round.round_id)};
  const d1=async(sql,args)=>{
    if(sql.includes('FROM serial_pilot_release_c_after_b_adoption_lineage a')){
      assert.deepEqual(args,[round.round_id,round.spreadsheet_id,fingerprint,fence]);
      return [origin];
    }
    if(sql.startsWith('SELECT 1 AS ok FROM serial_pilot_release_b_daily_dispatches')){
      assert.match(sql,/issue348_b_daily_dispatch_approval_uses/);
      events.push('check B spend');
      return protectedB?[{ok:1}]:[];
    }
    if(sql.startsWith('SELECT d.prepare_token'))return raw?[raw]:[];
    if(sql.startsWith('SELECT a.request_body'))return receipt?[receipt]:[];
    if(sql.startsWith('SELECT 1 AS ok FROM serial_pilot_release_c_daily_scope'))return [{ok:1}];
    if(sql.startsWith('SELECT grant_digest'))return grant?[{grant_digest:grant,state:'PENDING'}]:[];
    if(sql.startsWith('INSERT INTO serial_pilot_release_c_daily_grants')){
      assert.match(sql,/adoption.park_bridge_digest IS NOT NULL OR EXISTS/);
      assert.equal(args[10],lease);
      assert.equal(args[11],claim);
      grant=args[0];
      events.push('issue');
      return [{grant_digest:grant}];
    }
    if(sql.startsWith('UPDATE serial_pilot_release_c_daily_grants')){
      assert.equal(args[0],grant);
      assert.equal(args[3],lease);
      assert.equal(args[5],origin.posting_month);
      assert.match(sql,/strftime\('%Y-%m','now','\+7 hours'\)=\?/);
      events.push('retire');
      return [{grant_digest:grant}];
    }
    assert.fail('unexpected D1 statement');
  };
  const admin=async call=>{
    events.push('admin');
    assert.deepEqual(call,{action:'RUN_SCOPED_STAGE',stage:'C_DAILY_SEND',mode:'RUN',jobId:job,selection:{
      roundId:round.round_id,cJobId:job,adoptionDigest:adoption,leaseToken:lease,grantDigest:grant,externalFenceDigest:fence,
    }});
    if(ack==='before')throw Error('lost without preparation');
    const request_body=JSON.stringify({requests:[{synthetic:'safe fixture'}]});
    receipt={request_body,pause_digest:hash('pause'),pacing_admitted_ms:1000,pacing_total_admissions:5,
      daily_fence:fence,daily_grant_digest:grant,dispatch_token:ack==='prepare'?null:dispatch};
    const requestDigest=await provider.releaseCDailyRequestDigest(round.spreadsheet_id,call.selection,{...origin,...receipt},request_body);
    raw={prepare_token:prepared,request_digest:requestDigest,grant_digest:grant,dispatch_token:receipt.dispatch_token};
    if(ack!=='settled')throw Error('lost after D1 acknowledged');
    return {ok:true,body:{servedVersion:version,outcome:'RECONCILE'}};
  };
  const ctx={env,version,sha:hash('main'),databaseId:'synthetic-db',backupCreatedAt,d1,admin,
    verifyProfile:async(_version,flags)=>assert.equal(flags.ISSUE348_ROUND_C_DAILY_ENABLED,'true'),
    getScope:async()=>({workbookSha256:hash(round.spreadsheet_id),writerSha256:writer,cDailyWriterSha256:hash('scoped writer')}),
    requireOwnerApproval:async confirmation=>{assert.match(confirmation,/^Approved #348 C DAILY send SHA-256: [a-f0-9]{64}$/);},
    preflightWrite:async()=>{},
  };
  return {events,origin,env,receipt:()=>receipt,run:phase=>runCDailySend({...ctx,phase},round)};
}

test('protected C DAILY SEND pins completed B spend and retires only its settled exact writer',async()=>{
  const h=fixture();
  const prepared=await h.run('C_PREPARE_DAILY_SEND');
  assert.equal(prepared.status,'C_DAILY_SEND_PREPARED');
  assert.match(prepared.approvalSha256,/^[a-f0-9]{64}$/);
  const sent=await h.run('C_DAILY_SEND');
  assert.equal(sent.status,'C_DAILY_SEND_NEEDS_PROOF');
  assert.equal(sent.cJobSha256,hash(job));
  assert.match(sent.cDailyRequestSha256,/^[a-f0-9]{64}$/);
  assert.deepEqual(await h.run('C_DAILY_SEND'),sent);
  assert.deepEqual(h.events.filter(event=>event!=='check B spend'),['issue','admin','retire']);
  assert.ok(h.events.includes('check B spend'));
});

test('protected C DAILY SEND recovers only its 0100 receipt after an ambiguous Worker reply',async()=>{
  for(const [ack,status] of [['prepare','C_DAILY_SEND_PREPARATION_RECORDED'],['spend','C_DAILY_SEND_NEEDS_PROOF']]){
    const h=fixture({ack,parked:true,protectedB:false});
    const receipt=await h.run('C_DAILY_SEND');
    assert.equal(receipt.status,status);
    assert.deepEqual(await h.run('C_DAILY_SEND'),receipt);
    h.origin.lease_active=0;
    assert.deepEqual(await h.run('C_DAILY_SEND_READ'),receipt);
    h.origin.current_month=0;
    assert.deepEqual(await h.run('C_DAILY_SEND'),{...receipt,status:'C_DAILY_SEND_HISTORICAL_RECONCILE'});
    assert.deepEqual(h.events,['issue','admin']);
    h.receipt().request_body='{"requests":[]}';
    await assert.rejects(h.run('C_DAILY_SEND_READ'),/READBACK_REQUIRED/);
  }
});

test('protected C DAILY SEND denies missing B lineage, drift, expired backup and no-preparation ambiguity',async()=>{
  let h=fixture({protectedB:false});
  await assert.rejects(h.run('C_DAILY_SEND'),/LINEAGE_REQUIRED/);
  assert.deepEqual(h.events,['check B spend']);
  h=fixture({backupCreatedAt:Date.now()-3_600_001});
  await assert.rejects(h.run('C_DAILY_SEND'),/BACKUP_EXPIRED/);
  assert.equal(h.events.includes('issue'),false);
  h=fixture({ack:'before'});
  await assert.rejects(h.run('C_DAILY_SEND'),/READBACK_REQUIRED/);
  assert.equal((await h.run('C_DAILY_SEND')).status,'C_DAILY_SEND_APPROVAL_PENDING');
  h.env.ROUND_C_ADOPTION_SHA256=hash('other adoption');
  await assert.rejects(h.run('C_DAILY_SEND_READ'),/ADOPTION_DRIFT/);
  assert.equal(h.events.filter(event=>event==='admin').length,1);
});
