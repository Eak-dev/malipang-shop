import test from 'node:test';import assert from 'node:assert/strict';import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),auth=require('../dist/sheets/google-auth.js'),client=require('../dist/sheets/client.js'),{ReviewRequestBudget}=require('../dist/sheets/review-request-budget.js'),{capturePublicationBatchSnapshot,publicationSnapshotRange}=require('../dist/sheets/publication-batch-snapshot.js');
test('batch snapshot counts real HTTP calls and never passes the explicit budget',async()=>{
 const token=auth.getGoogleAccessToken,fetcher=globalThis.fetch;let calls=0;
 try{
  auth.getGoogleAccessToken=async()=> 'synthetic';
  globalThis.fetch=async url=>{calls++;if(String(url).includes('values:batchGet'))return Response.json({valueRanges:[{values:[['a'],[1]]},{values:[['b'],[2]]}]});return Response.json({spreadsheetId:'book',sheets:[{properties:{sheetId:1,title:'daily',gridProperties:{rowCount:2,columnCount:1}}},{properties:{sheetId:2,title:'raw',gridProperties:{rowCount:2,columnCount:1}}}]});};
  const env={DB:{},GOOGLE_SPREADSHEET_ID:'book',STABLE_SHEETS_PACING_ENABLED:'true'},specs=[{sheetId:1,sheetName:'daily',rows:2,columns:1},{sheetId:2,sheetName:'raw',rows:2,columns:1}],budget=new ReviewRequestBudget(4);
  const result=await capturePublicationBatchSnapshot(env,specs,budget);assert.equal(calls,4);assert.equal(budget.used,4);assert.deepEqual(result.formula,[[['a'],[1]],[['b'],[2]]]);
  calls=0;const small=new ReviewRequestBudget(3);await assert.rejects(capturePublicationBatchSnapshot(env,specs,small),/BUDGET_EXHAUSTED/);assert.equal(calls,3);assert.equal(small.used,3);
 }finally{auth.getGoogleAccessToken=token;globalThis.fetch=fetcher;}
});
test('snapshot rejects duplicate sheet identities before network activity',async()=>{
 const budget=new ReviewRequestBudget(4),spec={sheetId:1,sheetName:'daily',rows:2,columns:1};
 await assert.rejects(capturePublicationBatchSnapshot({DB:{},GOOGLE_SPREADSHEET_ID:'book'},[spec,spec],budget),/SNAPSHOT_INVALID/);assert.equal(budget.used,0);
});
test('distinct bounded ranges on one sheet are fetched in the same batches',async()=>{
 const token=auth.getGoogleAccessToken,fetcher=globalThis.fetch;let calls=0,queries=[];
 try{
  auth.getGoogleAccessToken=async()=> 'synthetic';globalThis.fetch=async url=>{calls++;if(String(url).includes('values:batchGet')){queries.push(new URL(url).searchParams.getAll('ranges'));return Response.json({valueRanges:[{values:[['a']]},{values:[['b']]}]});}return Response.json({spreadsheetId:'book',sheets:[{properties:{sheetId:1,title:'daily',gridProperties:{rowCount:10,columnCount:4}}}]});};
  const env={DB:{},GOOGLE_SPREADSHEET_ID:'book',STABLE_SHEETS_PACING_ENABLED:'true'},base={sheetId:1,sheetName:'daily',rows:10,columns:4},specs=[{...base,startRow:1,endRow:1,startColumn:1,endColumn:1},{...base,startRow:5,endRow:5,startColumn:3,endColumn:3}],budget=new ReviewRequestBudget(4);
  await capturePublicationBatchSnapshot(env,specs,budget);assert.equal(calls,4);assert.deepEqual(queries[0],["'daily'!A1:A1","'daily'!C5:C5"]);
 }finally{auth.getGoogleAccessToken=token;globalThis.fetch=fetcher;}
});
test('OAuth cache miss and one retry count against the same explicit budget',async()=>{
 const token=auth.getGoogleAccessToken,fetcher=globalThis.fetch,wait=client.sheetsReadRetryTiming.wait;let calls=0,tokenFetched=false;
 try{
  auth.getGoogleAccessToken=async(_env,budget)=>{if(!tokenFetched){budget.consumeRead();tokenFetched=true;}return 'synthetic';};client.sheetsReadRetryTiming.wait=async()=>{};
  globalThis.fetch=async url=>{calls++;if(calls===1)return new Response('',{status:503});if(String(url).includes('values:batchGet'))return Response.json({valueRanges:[{values:[['a']]}]});return Response.json({spreadsheetId:'book',sheets:[{properties:{sheetId:1,title:'daily',gridProperties:{rowCount:2,columnCount:1}}}]});};
  const env={DB:{},GOOGLE_SPREADSHEET_ID:'book'},specs=[{sheetId:1,sheetName:'daily',rows:2,columns:1}],budget=new ReviewRequestBudget(6);
  await capturePublicationBatchSnapshot(env,specs,budget);assert.equal(calls,5);assert.equal(budget.used,6);
  calls=0;tokenFetched=false;const short=new ReviewRequestBudget(5);await assert.rejects(capturePublicationBatchSnapshot(env,specs,short),/BUDGET_EXHAUSTED/);assert.equal(calls,4);assert.equal(short.used,5);
 }finally{auth.getGoogleAccessToken=token;globalThis.fetch=fetcher;client.sheetsReadRetryTiming.wait=wait;}
});
test('snapshot slices bounded ranges and rejects disagreement in overlapping evidence',()=>{
 const specs=[{sheetId:1,sheetName:'daily',rows:2,columns:2},{sheetId:1,sheetName:'daily',rows:2,columns:2,startRow:2,endRow:2,startColumn:2,endColumn:2}],snapshot={specs,metadata:[],formula:[[['a','b'],['c','d']],[['d']]],effective:[[['a','b'],['c','d']],[['d']]]};
 assert.deepEqual(publicationSnapshotRange(snapshot,1,2,2,2,2,'FORMULA'),[['d']]);snapshot.formula[1][0][0]='changed';assert.throws(()=>publicationSnapshotRange(snapshot,1,2,2,2,2,'FORMULA'),/OVERLAP/);assert.throws(()=>publicationSnapshotRange(snapshot,2,1,1,1,1,'FORMULA'),/MISSING/);
});
test('postimage read slots remain inaccessible until the mutation has finished',()=>{
 const budget=new ReviewRequestBudget(5);assert.equal(budget.reservePost(2),true);assert.equal(budget.reserveMutation(),true);budget.consumeRead();budget.consumeRead();assert.throws(()=>budget.consumeRead(),/BUDGET_EXHAUSTED/);const ticket=budget.claimMutation();ticket.consume();assert.equal(budget.postReserved,2);assert.throws(()=>budget.consumeRead(),/BUDGET_EXHAUSTED/);budget.releasePost();budget.consumeRead();budget.consumeRead();assert.equal(budget.used,5);
});

test('mapped snapshot pairs typed cells and independent formulas in four authorized reads',async()=>{
 const token=auth.getGoogleAccessToken,fetcher=globalThis.fetch;
 const env={DB:{},GOOGLE_SPREADSHEET_ID:'book',STABLE_SHEETS_PACING_ENABLED:'true',
  CONTINUOUS_DAILY_SHEET:'current',CONTINUOUS_DAILY_SHEET_ID:'1',SHEET_EXPENSE_DAILY:'history',
  DAILY_TAB_MAPPING:JSON.stringify({book:'book',current:{id:1,title:'new_current'},archive:{id:2,title:'old_data'}})};
 const props=['new_current','old_data'].map((title,i)=>({sheetId:i+1,title,gridProperties:{rowCount:4,columnCount:2}}));
 const spec={sheetId:1,sheetName:'current',rows:4,columns:2};
 const specs=[{...spec,endRow:1},{...spec,startRow:3,endRow:3},{...spec,sheetId:2,sheetName:'history',endRow:1}];
 const literal="='old_data'!A1";
 const ranges=["'new_current'!A1:B1","'new_current'!A3:B3","'old_data'!A1:B1"];
 try{
  auth.getGoogleAccessToken=async()=> 'synthetic';
  for(const mode of ['ok','exact','429','duplicate','shift','missing','error','drift','wrong-range']){
   let calls=0,authorized=0;
   const exact=mode==='exact'||mode==='wrong-range';
   globalThis.fetch=async(url,init)=>{
    calls++;assert.equal(init.method,'GET');
    const u=new URL(url),q=u.searchParams;
    if(!q.has('ranges'))return Response.json({spreadsheetId:'book',sheets:props.map(properties=>({properties}))});
    assert.deepEqual(q.getAll('ranges'),ranges);
    if(q.has('includeGridData')){
     assert.match(q.get('fields'),/effectiveValue/);
     if(mode==='429')return new Response('{}',{status:429});
     const cells=[{userEnteredValue:{formulaValue:literal},effectiveValue:{numberValue:0}},{effectiveValue:{stringValue:literal}}];
     if(mode==='error')cells[0].effectiveValue={errorValue:{type:'REF'}};
     const data=[{startRow:2},{rowData:[{values:cells}]}];
     if(mode==='duplicate')data.push({});
     if(mode==='shift')data[0].startRow++;
     if(mode==='missing')data.pop();
     const history={rowData:[{values:[{effectiveValue:{boolValue:false}},{effectiveValue:{numberValue:45678}}]}]};
     return Response.json({spreadsheetId:'book',sheets:[{properties:props[1],data:[history]},{properties:props[0],data}]});
    }
    assert.equal(q.get('valueRenderOption'),'FORMULA');
    const values=[[[mode==='drift'?'=1':literal,literal]],[],[[false,'synthetic-date']]];
    return Response.json({spreadsheetId:'book',valueRanges:ranges.map((range,i)=>({
     range:mode==='wrong-range'?ranges[0]:range,majorDimension:'ROWS',values:values[i]}))});
   };
   const budget=new ReviewRequestBudget(4),lease={tokenFor:()=> 'synthetic'};
   const read=()=>capturePublicationBatchSnapshot(env,specs,budget,lease,exact?async()=>{authorized++;return true}:undefined);
   if(mode==='ok'||mode==='exact'){
    const out=await read();
    assert.deepEqual(out.formula,[[["='history'!A1",literal]],[],[[false,'synthetic-date']]]);
    assert.deepEqual(out.effective,[[[0,literal]],[],[[false,45678]]]);
    assert.equal(authorized,exact?4:0);assert.equal(calls,4);
   }else if(mode==='429'){
    await assert.rejects(read(),e=>e instanceof client.SheetsHttpError&&e.status===429);
    assert.equal(calls,2);
   }else await assert.rejects(read(),/IDENTITY_UNVERIFIED|SNAPSHOT_CHANGED/);
   assert.equal(budget.used,calls);
  }
 }finally{auth.getGoogleAccessToken=token;globalThis.fetch=fetcher;}
});
