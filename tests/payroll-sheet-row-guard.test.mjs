import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {expenseSqlite} from './helpers/expense-sqlite.mjs';

const require=createRequire(import.meta.url);
const worker=require('../dist/index.js').default;
const auth=require('../dist/sheets/google-auth.js');
const notice=require('../dist/sheets/stable-edit-notice.js');
const book='synthetic-payroll-book';
const employee='EMP_FIXTURE';
const day='2026-11-30';
const week='2026-11-26';
const now='2026-12-01T00:00:00.000Z';

function fixture(t,{weekly=false,stable=true}={}){
  const h=expenseSqlite();
  const sheet=weekly?'V52_WEEKLY_PAYROLL':'V52_DAILY_PAYROLL';
  const job={
    kind:'SHEETS_SYNC',
    entityType:weekly?'WEEKLY_PAYROLL':'DAILY_PAYROLL',
    entityKey:employee+'|'+(weekly?week:day),
    entityVersion:3,
    traceId:'synthetic-payroll-trace'
  };
  const row=17;
  const cells=weekly?'A17:Q17':'A17:Z17';
  const keyCells=weekly?'B2:C':'A2:B';
  const keyRow=weekly?['2026-12-02',week,employee]:[day,employee];
  const keyValues=weekly?[week,employee]:[day,employee];
  Object.assign(h.env,{
    GOOGLE_SPREADSHEET_ID:book,
    SHEET_DAILY_PAYROLL:'V52_DAILY_PAYROLL',
    SHEET_WEEKLY_PAYROLL:'V52_WEEKLY_PAYROLL',
    STABLE_PHASE1_ENABLED:String(stable),
    STABLE_SHEETS_PACING_ENABLED:'true'
  });
  h.sqlite.prepare("INSERT INTO employees(employee_id,staff_name,line_user_id,scheduled_in,scheduled_out,updated_at) VALUES(?,'Synthetic Employee','synthetic-line','08:00','17:00',?)").run(employee,now);
  h.sqlite.prepare("INSERT INTO attendance_daily(employee_id,work_date,scheduled_in,scheduled_out,grace_min,late_deduction_satang,early_deduction_satang,confirmed_wage_satang,pay_status,version,updated_at) VALUES(?,?,'08:00','17:00',0,0,0,56789,'CONFIRMED',3,?)").run(employee,day,now);
  h.sqlite.prepare("INSERT INTO payroll_weekly(employee_id,week_start,pay_sunday,pay_date,confirmed_amount_satang,status,version,updated_at) VALUES(?,?,'2026-12-02','2026-12-02',123456,'CONFIRMED',3,?)").run(employee,week,now);
  h.sqlite.prepare('INSERT INTO sheet_row_index(sheet_name,entity_key,row_number) VALUES(?,?,?)').run(sheet,job.entityKey,row);
  h.sqlite.prepare("INSERT INTO failed_jobs(id,queue_name,trace_id,job_key,payload_json,error,status,attempt_count,created_at,updated_at) VALUES('prior-error','malipang-jobs',?,?,'{}','SYNTHETIC_TRANSIENT','OPEN',1,?,?)").run(job.traceId,job.entityType+':'+job.entityKey+':3',now,now);

  const reads=[],writes=[];
  const responseState={target:keyRow.slice(),keys:[],status:200,afterRead:()=>{}};
  let ends=0,acks=0,retries=0;
  const {fetch}=globalThis;
  const {getGoogleAccessToken}=auth;
  const {beginStableNotice,endStableNotice}=notice;
  auth.getGoogleAccessToken=async()=> 'synthetic-token';
  notice.beginStableNotice=async(_env,_token,_expected,authorize)=>{await authorize?.();};
  notice.endStableNotice=async()=>{ends++;};
  globalThis.fetch=async(input,init)=>{
    const url=new URL(input);
    assert.equal(url.origin,'https://sheets.googleapis.com');
    if(init?.method==='GET'){
      assert.equal(url.pathname,'/v4/spreadsheets/'+book+'/values:batchGet');
      assert.equal(url.searchParams.get('valueRenderOption'),'FORMULA');
      const ranges=url.searchParams.getAll('ranges');
      reads.push(...ranges);
      if(responseState.status!==200)return new Response('synthetic unavailable',{status:responseState.status,headers:{'Retry-After':'240'}});
      if(responseState.body)return responseState.body();
      const valueRanges=ranges.map(range=>{
        if(range==="'" +sheet+"'!"+cells){
          return {
            range:responseState.returnedRange??sheet+'!'+cells,
            majorDimension:'ROWS',
            ...(responseState.target.length?{values:[responseState.target]}:{})
          };
        }
        assert.equal(range,"'"+sheet+"'!"+keyCells);
        return {range:sheet+'!'+keyCells+'500',majorDimension:'ROWS',values:responseState.keys};
      });
      await responseState.afterRead();
      return Response.json({spreadsheetId:book,valueRanges});
    }
    assert.equal(init?.method,'POST');
    assert.equal(url.pathname,'/v4/spreadsheets/'+book+'/values:batchUpdate');
    writes.push(JSON.parse(init.body));
    return Response.json({});
  };
  t.after(()=>{
    globalThis.fetch=fetch;
    auth.getGoogleAccessToken=getGoogleAccessToken;
    notice.beginStableNotice=beginStableNotice;
    notice.endStableNotice=endStableNotice;
    h.close();
  });

  return {
    ...h,job,reads,writes,responseState,keyRow,keyValues,
    target:"'"+sheet+"'!"+cells,keys:"'"+sheet+"'!"+keyCells,
    async deliver(body=job){
      await worker.queue({queue:'malipang-jobs',messages:[{body,attempts:1,ack(){acks++;},retry(){retries++;}}]},h.env,{});
    },
    advancePacing:()=>h.sqlite.prepare('UPDATE stable_sheet_pacing SET window_minute=0,reserved_units=0,last_admission_ms=0').run(),
    sync:()=>h.sqlite.prepare('SELECT status,last_error,next_attempt_at,lease_token FROM sync_jobs WHERE entity_type=? AND entity_key=?').get(job.entityType,job.entityKey),
    failure:()=>h.sqlite.prepare("SELECT status FROM failed_jobs WHERE id='prior-error'").get().status,
    claims:()=>h.sqlite.prepare('SELECT COUNT(*) AS n FROM stable_workbook_claims').get().n,
    ends:()=>ends,
    acks:()=>acks,
    retries:()=>retries
  };
}

for(const weekly of [false,true]){
  const label=weekly?'weekly':'daily';
  test(label+' payroll holds a stale occupied index and releases the workbook',async t=>{
    const h=fixture(t,{weekly});
    h.responseState.target[weekly?2:1]='OTHER_FIXTURE_EMPLOYEE';
    await h.deliver();
    assert.deepEqual(h.reads,[h.target]);
    assert.deepEqual(h.writes,[]);
    assert.equal(h.sync().status,'REVIEW');
    assert.equal(h.sync().last_error,'PAYROLL_SHEET_ROW_CONFLICT');
    assert.equal(h.sync().lease_token,null);
    assert.equal(h.failure(),'OPEN');
    assert.equal(h.claims(),0);
    assert.equal(h.ends(),1);

    await h.deliver();
    assert.equal(h.acks(),2);
    assert.equal(h.reads.length,1);
    assert.equal(h.failure(),'OPEN');

    if(!weekly){
      h.env.SHEET_ATTENDANCE_RAW='V52_ATTENDANCE_RAW';
      h.sqlite.prepare("INSERT INTO attendance_events(event_id,webhook_event_id,message_id,employee_id,work_date,punch_type,status,validation_code,created_at,version) VALUES('synthetic-other-job','synthetic-webhook','synthetic-message',?,?,'IN','VALID','OK',?,1)").run(employee,day,now);
      h.advancePacing();
      await h.deliver({...h.job,entityType:'ATTENDANCE_EVENT',entityKey:'synthetic-other-job',entityVersion:1});
      assert.match(h.writes[0].data[0].range,/^'V52_ATTENDANCE_RAW'!/);
      assert.equal(h.sync().status,'REVIEW');
    }
  });

  test(label+' payroll updates its own key and writes the D1 confirmed amount',async t=>{
    const h=fixture(t,{weekly,stable:false});
    await h.deliver();
    assert.deepEqual(h.reads,[h.target]);
    assert.equal(h.writes.length,1);
    assert.equal(h.writes[0].valueInputOption,'RAW');
    assert.equal(h.writes[0].data[0].range,h.target);
    const values=h.writes[0].data[0].values[0];
    assert.deepEqual(values.slice(0,h.keyRow.length),h.keyRow);
    assert.equal(values[weekly?5:11],weekly?1234.56:567.89);
    assert.equal(h.sync().status,'COMPLETED');
  });
}

test('a verified blank payroll slot can be filled if no row already has the key',async t=>{
  const h=fixture(t,{stable:false});
  h.sqlite.prepare('DELETE FROM sheet_row_index WHERE entity_key=?').run(h.job.entityKey);
  h.sqlite.prepare("INSERT INTO sheet_cursors(sheet_name,next_row) VALUES('V52_DAILY_PAYROLL',17)").run();
  h.responseState.target=[];
  h.responseState.keys=[['2026-11-29','OTHER_FIXTURE_EMPLOYEE']];
  await h.deliver();
  assert.deepEqual(h.reads,[h.target,h.target,h.keys]);
  assert.equal(h.writes.length,1);
  assert.equal(h.sync().status,'COMPLETED');
});

test('a blank slot is held if the payroll key exists at a different row',async t=>{
  const h=fixture(t,{stable:false,weekly:true});
  h.responseState.target=[];
  h.responseState.keys=[h.keyValues];
  await h.deliver();
  assert.equal(h.sync().status,'REVIEW');
  assert.equal(h.sync().last_error,'PAYROLL_SHEET_ROW_CONFLICT');
  assert.equal(h.writes.length,0);
  await h.deliver();
  assert.equal(h.failure(),'OPEN');
});

test('a different payroll key arriving after the first blank read cannot be overwritten',async t=>{
  const h=fixture(t);
  const otherKey=[day,'OTHER_FIXTURE_EMPLOYEE'];
  h.responseState.target=[];
  h.responseState.afterRead=()=>{
    h.responseState.target=otherKey;
    h.responseState.keys=Array.from({length:16},(_,index)=>index===15?otherKey:[]);
  };
  await h.deliver();
  assert.equal(h.sync().status,'REVIEW');
  assert.equal(h.sync().last_error,'PAYROLL_SHEET_ROW_CONFLICT');
  assert.equal(h.writes.length,0);
  assert.equal(h.claims(),0);
});

test('a blank slot does not prove absence if a row for the same employee has an unverified date',async t=>{
  const h=fixture(t,{stable:false});
  h.responseState.target=[];
  h.responseState.keys=[['30/11/2026',employee]];
  await h.deliver();
  assert.equal(h.sync().status,'REVIEW');
  assert.equal(h.sync().last_error,'PAYROLL_SHEET_READ_UNVERIFIED');
  assert.equal(h.writes.length,0);
});

test('separate keys with a formula do not prevent filling an unrelated blank slot',async t=>{
  const h=fixture(t,{stable:false});
  h.responseState.target=[];
  h.responseState.keys=[['=DATE(2026,11,29)','OTHER_FIXTURE_EMPLOYEE'],['2026-11-28','=CONCAT("EMP","FIXTURE")']];
  await h.deliver();
  assert.equal(h.sync().status,'COMPLETED');
  assert.equal(h.writes.length,1);
});

test('a formula in the writable span blocks even a same-key payroll update',async t=>{
  const h=fixture(t);
  h.responseState.target[25]='=IF(TRUE,"","")';
  await h.deliver();
  assert.equal(h.sync().status,'REVIEW');
  assert.equal(h.sync().last_error,'PAYROLL_SHEET_FORMULA_CONFLICT');
  assert.equal(h.writes.length,0);
  assert.equal(h.claims(),0);
});
test('an unverifiable provider range cannot prove a payroll row blank',async t=>{
  const h=fixture(t);
  h.responseState.target=[];
  h.responseState.returnedRange='OtherTab!A17:Z17';
  await h.deliver();
  assert.equal(h.sync().status,'REVIEW');
  assert.equal(h.sync().last_error,'PAYROLL_SHEET_READ_UNVERIFIED');
  assert.equal(h.writes.length,0);
  assert.equal(h.claims(),0);
});

test('a transient payroll preflight read defers the same job with no workbook hold',async t=>{
  const h=fixture(t);
  h.responseState.status=429;
  const started=Date.now();
  await h.deliver();
  const deferred=h.sync();
  assert.equal(deferred.status,'PENDING');
  assert.equal(deferred.last_error,'PAYROLL_SHEET_READ_DEFERRED');
  assert.ok(Date.parse(deferred.next_attempt_at)>=started+240_000);
  assert.equal(deferred.lease_token,null);
  assert.equal(h.writes.length,0);
  assert.equal(h.claims(),0);
  assert.equal(h.failure(),'OPEN');

  h.responseState.status=200;
  h.sqlite.prepare('UPDATE sync_jobs SET last_error=NULL WHERE entity_key=?').run(h.job.entityKey);
  h.advancePacing();
  await h.deliver();
  assert.equal(h.reads.length,1);
  assert.equal(h.failure(),'OPEN');

  h.advancePacing();
  h.sqlite.prepare('UPDATE sync_jobs SET next_attempt_at=? WHERE entity_key=?').run(now,h.job.entityKey);
  await h.deliver();
  assert.equal(h.writes.length,1);
  assert.equal(h.sync().status,'COMPLETED');
});

test('a job lease lost during payroll read cannot write or act for the new owner',async t=>{
  const h=fixture(t,{stable:false});
  h.env.JOB_QUEUE.send=async()=>{};
  h.responseState.afterRead=()=>{
    h.sqlite.prepare('UPDATE sync_jobs SET lease_token=? WHERE entity_key=?').run('replacement-lease',h.job.entityKey);
  };
  await h.deliver();
  assert.equal(h.writes.length,0);
  assert.equal(h.sync().status,'PROCESSING');
  assert.equal(h.sync().lease_token,'replacement-lease');
  assert.equal(h.failure(),'OPEN');
});

test('an exact duplicate must preserve failure evidence while a payroll lease is processing',async t=>{
  const h=fixture(t,{stable:false});
  h.env.JOB_QUEUE.send=async()=>{};
  h.responseState.target=[day,'OTHER_FIXTURE_EMPLOYEE'];
  const observed=Promise.withResolvers();
  const resume=Promise.withResolvers();
  h.responseState.afterRead=()=>{observed.resolve();return resume.promise;};
  const original=h.deliver();
  await observed.promise;
  try{
    assert.equal(h.sync().status,'PROCESSING');
    await h.deliver();
    assert.equal(h.failure(),'OPEN');
  }finally{
    resume.resolve();
    await original;
  }
  assert.equal(h.sync().status,'REVIEW');
  assert.equal(h.failure(),'OPEN');
  assert.equal(h.writes.length,0);
});

test('a failed D1 pre-dispatch read defers only its payroll job',async t=>{
  const h=fixture(t);
  const prepare=h.DB.prepare;
  h.DB.prepare=function(sql){
    const statement=prepare.call(this,sql);
    if(sql.includes('LEFT JOIN sheet_row_index'))statement.first=async()=>{throw Error('synthetic D1 read outage');};
    return statement;
  };
  await h.deliver();
  assert.equal(h.sync().status,'PENDING');
  assert.equal(h.sync().last_error,'PAYROLL_SHEET_READ_DEFERRED');
  assert.ok(h.sync().next_attempt_at);
  assert.equal(h.retries(),0);
  assert.equal(h.writes.length,0);
  assert.equal(h.claims(),0);
  assert.equal(h.failure(),'OPEN');
});

test('a stalled payroll provider body defers the job within the read deadline',async t=>{
  const h=fixture(t);
  h.env.EXTERNAL_API_TIMEOUT_MS='100';
  h.responseState.body=()=>{
    let finish;
    return new Response(new ReadableStream({
      start(controller){finish=setTimeout(()=>controller.close(),350);},
      cancel(){clearTimeout(finish);}
    }));
  };
  await h.deliver();
  assert.equal(h.sync().status,'PENDING');
  assert.equal(h.sync().last_error,'PAYROLL_SHEET_READ_DEFERRED');
  assert.equal(h.writes.length,0);
  assert.equal(h.claims(),0);
  assert.equal(h.retries(),0);
});

test('payroll preflight uses durable attempt count for a newly delivered quota retry',async t=>{
  const h=fixture(t);
  h.sqlite.prepare("INSERT INTO sync_jobs(job_id,entity_type,entity_key,entity_version,trace_id,status,attempt_count,updated_at) VALUES('existing-job',?,?,?,?,'PENDING',3,?)")
    .run(h.job.entityType,h.job.entityKey,h.job.entityVersion,h.job.traceId,now);
  h.responseState.status=429;
  const started=Date.now();
  await h.deliver();
  assert.equal(h.sync().status,'PENDING');
  assert.ok(Date.parse(h.sync().next_attempt_at)>=started+480_000);
  assert.equal(h.writes.length,0);
});

test('a row mapping that changes during preflight cannot authorize the old row',async t=>{
  const h=fixture(t);
  h.responseState.afterRead=()=>{
    h.sqlite.prepare('UPDATE sheet_row_index SET row_number=18 WHERE entity_key=?').run(h.job.entityKey);
  };
  await h.deliver();
  assert.equal(h.sync().status,'REVIEW');
  assert.equal(h.sync().last_error,'PAYROLL_SHEET_ROW_CONFLICT');
  assert.equal(h.writes.length,0);
  assert.equal(h.claims(),0);
});
