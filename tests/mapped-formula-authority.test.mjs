import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';

const require=createRequire(import.meta.url);
const {withProviderReadAuthority}=require('../dist/sheets/approved-sheet-read.js');
const {ReviewRequestBudget}=require('../dist/sheets/review-request-budget.js');
const {batchGetExactSheetValues}=require('../dist/sheets/exact-range-read.js');
const {batchGetSheetFormulaValues}=require('../dist/sheets/client.js');
const auth=require('../dist/sheets/google-auth.js');

for(const exact of [true,false]){
 test(`mapped ${exact?'exact':'regular'} formula reads recheck authority between GETs`,async t=>{
  const env={DB:{},GOOGLE_SPREADSHEET_ID:'fixture',SHEET_EXPENSE_DAILY:'archive',
   CONTINUOUS_DAILY_SHEET:'active',CONTINUOUS_DAILY_SHEET_ID:'7',STABLE_SHEETS_PACING_ENABLED:'true',
   DAILY_TAB_MAPPING:JSON.stringify({book:'fixture',current:{id:7,title:'new_active'},archive:{id:9,title:'new_archive'}})};
  const ranges=["'active'!A1:B1"],text="='new_active'!A1";
  const lease={tokenFor:()=> 'synthetic'};
  t.mock.method(auth,'getGoogleAccessToken',async(_env,_budget,used)=>{
   assert.equal(used,lease);
   return 'synthetic';
  });
  let calls;
  t.mock.method(globalThis,'fetch',async(input,init)=>{
   assert.equal(init.method,'GET');
   const grid=new URL(input).searchParams.has('includeGridData');
   calls.push(grid?'grid':'values');
   if(grid)return Response.json({spreadsheetId:'fixture',sheets:[{
    properties:{sheetId:7,title:'new_active'},data:[{rowData:[{values:[
     {userEnteredValue:{formulaValue:text}},{userEnteredValue:{stringValue:text}}
    ]}]}]
   }]});
   return Response.json({spreadsheetId:'fixture',valueRanges:[{
    range:"'new_active'!A1:B1",majorDimension:'ROWS',values:[[text,text]]
   }]});
  });

  for(const once of [true,false])for(const mode of ['expired','valid','supplied','short']){
   calls=[];
   const checks=[],budget=new ReviewRequestBudget(mode==='short'?1:2);
   const policy={kind:'continuous-expense',budget,oauthLease:lease,authorizeOnceWithOAuthLease:once,
    authorizeRead:async()=>{checks.push(calls.length);return mode!=='expired'||calls.length===0}};
   const masks=mode==='supplied'?[[[true,false]]]:undefined;
   const read=()=>withProviderReadAuthority(env,policy,p=>exact?
    batchGetExactSheetValues(env,ranges,'FORMULA',p,masks):batchGetSheetFormulaValues(env,ranges,p,masks));
   if(mode==='expired')await assert.rejects(read(),/SHEETS_READ_AUTHORITY_EXPIRED/);
   else if(mode==='short')await assert.rejects(read(),/BUDGET_EXHAUSTED/);
   else assert.deepEqual(await read(),[[["='active'!A1",text]]]);
   const order=exact?['values','grid']:['grid','values'];
   assert.deepEqual(calls,mode==='supplied'?['values']:mode==='valid'?order:order.slice(0,1));
   assert.equal(budget.used,calls.length);
   assert.deepEqual(checks.filter(x=>x===0),once?[0]:[0,0]);
   assert.deepEqual(checks.filter(x=>x>0),mode==='supplied'?[]:once||mode==='expired'?[1]:[1,1]);
  }
 });
}
