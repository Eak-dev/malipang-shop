import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';

const require=createRequire(import.meta.url);
const auth=require('../dist/sheets/google-auth.js');
const layout=require('../dist/sheets/daily-layout.js');
const {ReviewRequestBudget}=require('../dist/sheets/review-request-budget.js');
const {capturePublicationBatchSnapshot}=require('../dist/sheets/publication-batch-snapshot.js');
const {verifyInstalledReportFormulas}=require('../dist/sheets/continuous-report-health.js');
const sha=value=>createHash('sha256').update(value).digest('hex');

test('report-only setting requires typed evidence before either tab is renamed',async t=>{
 const book='example',title='sample_result',text='=1+1';
 const sheets=[{sheetId:7,title,rowCount:1,columnCount:1}];
 const specs=[{sheetId:7,sheetName:title,rows:1,columns:1}];
 const manifest=JSON.stringify([{sheetId:7,sheetName:title,row:1,column:1,after:sha(text)}]);
 const env={GOOGLE_SPREADSHEET_ID:book,DAILY_REPORT_2027:'fixture',STABLE_SHEETS_PACING_ENABLED:'true',
  DB:{prepare(){return {bind(){return this},async first(){
   return {manifest_json:manifest,manifest_digest:sha(manifest),cell_count:1};
  }}}}};
 // Isolate the reader from the separate fixed-coordinate layout checks.
 t.mock.method(layout,'bindLayout',()=>{});
 t.mock.method(auth,'getGoogleAccessToken',async()=> 'synthetic');
 let raw=false,calls=0,authorized=0;
 t.mock.method(globalThis,'fetch',async(input,init)=>{
  calls++;
  assert.equal(init.method,'GET');
  const q=new URL(input).searchParams;
  const properties={sheetId:7,title,gridProperties:{rowCount:1,columnCount:1}};
  if(q.has('includeGridData')){
   const cell=raw?{effectiveValue:{stringValue:text}}:
    {userEnteredValue:{formulaValue:text},effectiveValue:{numberValue:2}};
   return Response.json({spreadsheetId:book,sheets:[{properties,data:[{rowData:[{values:[cell]}]}]}]});
  }
  if(!q.has('ranges'))return Response.json({spreadsheetId:book,sheets:[{properties}]});
  return Response.json({spreadsheetId:book,valueRanges:[{
   range:q.get('ranges'),majorDimension:'ROWS',values:[[text]]
  }]});
 });
 const oauthLease={tokenFor:()=> 'synthetic'},authorizeRead=async()=>{authorized++;return true};
 for(raw of [true,false]){
  for(const mode of ['direct','exact','grouped']){
   calls=authorized=0;
   const limit=mode==='grouped'?4:2,budget=new ReviewRequestBudget(limit);
   const policy={kind:'continuous-expense',budget,oauthLease,authorizeRead,
    authorizeOnceWithOAuthLease:true,...mode==='exact'?{exactRanges:true}:{}};
   const snapshot=mode==='grouped'?await capturePublicationBatchSnapshot(env,specs,budget,oauthLease,authorizeRead):undefined;
   const verify=()=>verifyInstalledReportFormulas(env,sheets,policy,snapshot);
   if(raw)await assert.rejects(verify(),/REPORT_HEALTH_FORMULA/);
   else assert.deepEqual(await verify(),sheets);
   if(snapshot){
    delete snapshot.formulaCells;
    await assert.rejects(verify(),/REPORT_HEALTH_READ/);
   }
   assert.equal(calls,limit);
   assert.equal(budget.used,limit);
   assert.equal(authorized,limit);
  }
 }
});
