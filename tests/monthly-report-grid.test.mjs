import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{parseMonthlyReportGrid}=require('../dist/sheets/monthly-report-grid.js'),{reportBaselineDigest}=require('../dist/sheets/monthly-report-baseline.js');
const client=require('../dist/sheets/client.js'),exact=require('../dist/sheets/exact-range-read.js'),auth=require('../dist/sheets/google-auth.js');
function payload(rows=5){return {spreadsheetId:'book',sheets:[{properties:{sheetId:7,title:'รายวันต่อเนื่อง_แบบร่าง',gridProperties:{rowCount:rows,columnCount:29,frozenRowCount:3}},data:[{rowData:[{values:[{userEnteredValue:{stringValue:'=literal'},effectiveValue:{stringValue:'=literal'},note:'test note',userEnteredFormat:{textFormat:{bold:true}}}]}]}]}]};}
test('normalizes typed grid fields and retains original row metadata extent',async()=>{
 const base=parseMonthlyReportGrid(payload(),'book',7,5),expanded=parseMonthlyReportGrid(payload(7),'book',7,5);assert.equal(base.formula[0][0],'=literal');assert.equal(base.effective[0][0],'=literal');assert.equal(base.notes[0][0],'test note');assert.equal(base.structure.rowMetadata.length,5);assert.deepEqual(base.structure,expanded.structure);assert.equal((await reportBaselineDigest(base)).length,64);
});
test('rejects wrong workbook, missing grid, unexpected range and error values',()=>{
 for(const mode of ['book','sheet','grid','range','error']){const p=payload();if(mode==='book')p.spreadsheetId='other';if(mode==='sheet')p.sheets[0].properties.sheetId=8;if(mode==='grid')delete p.sheets[0].data;if(mode==='range')p.sheets[0].data[0].startRow=1;if(mode==='error')p.sheets[0].data[0].rowData[0].values[0].effectiveValue={errorValue:{type:'ERROR'}};assert.throws(()=>parseMonthlyReportGrid(p,'book',7,5),/MONTHLY_GRID/);}
});
test('provider sparse blank rows and note-only cells normalize without losing content',async()=>{
 const p=payload();p.sheets[0].data[0].rowData=[{}, {}, {values:[{}, {userEnteredValue:{formulaValue:'=""'}}, {note:'synthetic note'}, {userEnteredFormat:{numberFormat:{type:'NUMBER'}}}]}];
 const g=parseMonthlyReportGrid(p,'book',7,5);assert.equal(g.formula[2][1],'=""');assert.equal(g.effective[2][1],null);assert.equal(g.notes[2][2],'synthetic note');assert.equal(g.formats[2][3].numberFormat.type,'NUMBER');assert.equal((await reportBaselineDigest(g)).length,64);
});
test('provider reader independently crosschecks values and sheet dimensions',async()=>{for(const mode of ['ok','partial-grid','missing-range','grid-drift']){
 const oldFetch=globalThis.fetch,oldAuth=auth.getGoogleAccessToken;let metadataReads=0;
 try{auth.getGoogleAccessToken=async()=> 'synthetic-token';globalThis.fetch=async(url)=>{const u=new URL(url),fields=u.searchParams.get('fields')??'';let body;
  if(u.pathname.includes('/values:batchGet')){const formula=u.searchParams.get('valueRenderOption')==='FORMULA';body=mode==='missing-range'&&formula?{valueRanges:[]}:{valueRanges:[{values:[['=literal']]}]};}
  else if(u.searchParams.get('includeGridData')==='true'){body=payload();if(mode==='partial-grid')body.sheets[0].data[0].rowData=[];}
  else if(fields.includes('gridProperties')){metadataReads++;body={sheets:[{properties:{sheetId:7,title:'รายวันต่อเนื่อง_แบบร่าง',gridProperties:{rowCount:mode==='grid-drift'&&metadataReads>1?6:5,columnCount:29}}}]};}
  else throw Error('unexpected synthetic request');return new Response(JSON.stringify(body),{status:200,headers:{'content-type':'application/json'}});
 };
 const env={DB:{},GOOGLE_SPREADSHEET_ID:'book',STABLE_SHEETS_PACING_ENABLED:'true'},run=()=>client.readMonthlyReportGrid(env,7,5,{kind:'continuous-expense'});
 if(mode==='ok'){const g=await run();assert.equal(g.formula[0][0],'=literal');}else await assert.rejects(run(),/MONTHLY_GRID_/);
 }finally{globalThis.fetch=oldFetch;auth.getGoogleAccessToken=oldAuth;}
 }});

test('mapped reader normalizes typed formulas but preserves literal formula-like text',async()=>{
 const oldFetch=globalThis.fetch,oldAuth=auth.getGoogleAccessToken;
 try{
  auth.getGoogleAccessToken=async()=> 'synthetic-token';
  const env={
   DB:{},GOOGLE_SPREADSHEET_ID:'book',SHEET_EXPENSE_DAILY:'archive-logical',
   CONTINUOUS_DAILY_SHEET:payload().sheets[0].properties.title,CONTINUOUS_DAILY_SHEET_ID:'7',
   DAILY_TAB_MAPPING:JSON.stringify({book:'book',current:{id:7,title:'physical_current'},archive:{id:9,title:'physical_archive'}}),
   STABLE_SHEETS_PACING_ENABLED:'true'
  };
  const literal="='physical_current'!A1";
  const grid=()=>({spreadsheetId:'book',sheets:[{properties:{sheetId:7,title:'physical_current',gridProperties:{rowCount:5,columnCount:29,frozenRowCount:3}},data:[{rowData:[{values:[
   {userEnteredValue:{formulaValue:literal},effectiveValue:{stringValue:'typed-result'}},
   {userEnteredValue:{stringValue:literal},effectiveValue:{stringValue:literal}}
  ]}]}]}]});
  const metadata=()=>({spreadsheetId:'book',sheets:[
   {properties:{sheetId:7,title:'physical_current',gridProperties:{rowCount:5,columnCount:29}}},
   {properties:{sheetId:9,title:'physical_archive',gridProperties:{rowCount:5,columnCount:29}}}
  ]});
  let fullReads=0;
  globalThis.fetch=async(url)=>{
   const u=new URL(url),fields=u.searchParams.get('fields')??'';
   if(u.pathname.includes('/values:batchGet')){
    const formula=u.searchParams.get('valueRenderOption')==='FORMULA';
    return Response.json({valueRanges:[{values:formula?[[literal,literal]]:[['typed-result',literal]]}]});
   }
   if(u.searchParams.get('includeGridData')==='true'){fullReads++;return Response.json(grid());}
   if(fields.includes('gridProperties'))return Response.json(metadata());
   throw Error('unexpected synthetic request');
  };
  const parsed=payload();
  parsed.sheets[0].data=grid().sheets[0].data;
  assert.deepEqual(parseMonthlyReportGrid(parsed,'book',7,5).formulaCells[0].slice(0,2),[true,false]);
  const result=await client.readMonthlyReportGrid(env,7,5,{kind:'continuous-expense'});
  assert.equal(result.formula[0][0],`='${env.CONTINUOUS_DAILY_SHEET}'!A1`);
  assert.equal(result.formula[0][1],literal);
  assert.deepEqual(result.formulaCells[0].slice(0,2),[true,false]);
  assert.equal(result.effective[0][0],'typed-result');
  assert.equal(result.effective[0][1],literal);
  assert.equal(fullReads,2);
 }finally{globalThis.fetch=oldFetch;auth.getGoogleAccessToken=oldAuth;}
});

test('mapped formula and exact-range readers obtain typed masks before normalizing',async()=>{
 const oldFetch=globalThis.fetch,oldAuth=auth.getGoogleAccessToken;
 try{
  auth.getGoogleAccessToken=async()=> 'synthetic-token';
  const env={
   DB:{},GOOGLE_SPREADSHEET_ID:'book',SHEET_EXPENSE_DAILY:'archive-logical',
   CONTINUOUS_DAILY_SHEET:'current_logical',CONTINUOUS_DAILY_SHEET_ID:'7',
   DAILY_TAB_MAPPING:JSON.stringify({book:'book',current:{id:7,title:'physical_current'},archive:{id:9,title:'physical_archive'}}),
   STABLE_SHEETS_PACING_ENABLED:'true'
  };
  const literal="='physical_current'!A1",metadata={spreadsheetId:'book',sheets:[{properties:{sheetId:7,title:'physical_current'},data:[{startRow:0,startColumn:0,rowData:[{values:[
   {userEnteredValue:{formulaValue:literal}},{userEnteredValue:{stringValue:literal}}
  ]}]}]}]};
  globalThis.fetch=async(url)=>{
   const u=new URL(url);
   if(u.searchParams.get('includeGridData')==='true')return Response.json(metadata);
   if(u.pathname.includes('/values:batchGet'))return Response.json({spreadsheetId:'book',valueRanges:[{range:"'physical_current'!A1:B1",majorDimension:'ROWS',values:[[literal,literal]]}]});
   throw Error('unexpected synthetic request');
  };
  const range="'current_logical'!A1:B1",policy={kind:'continuous-expense'};
  const regular=await client.batchGetSheetFormulaValues(env,[range],policy);
  assert.equal(regular[0][0][0],"='current_logical'!A1");
  assert.equal(regular[0][0][1],literal);
  const evidence=await exact.batchGetExactSheetValues(env,[range],'FORMULA',policy);
  assert.equal(evidence[0][0][0],"='current_logical'!A1");
  assert.equal(evidence[0][0][1],literal);
 }finally{globalThis.fetch=oldFetch;auth.getGoogleAccessToken=oldAuth;}
});

test('PREVIEW-only diagnostics identify the exact failed grid GET without serializing provider details',async()=>{
 const modes=['GRID_METADATA_INITIAL','GRID_FULL_INITIAL','GRID_VALUES_FORMULA','GRID_VALUES_EFFECTIVE','GRID_FULL_REPEAT','GRID_METADATA_FINAL'];
 for(const mode of modes){const oldFetch=globalThis.fetch,oldAuth=auth.getGoogleAccessToken;let metadataReads=0,fullReads=0;
  try{
   auth.getGoogleAccessToken=async()=> 'synthetic-token';
   globalThis.fetch=async(url)=>{const u=new URL(url),fields=u.searchParams.get('fields')??'';let operation,body;
    if(u.pathname.includes('/values:batchGet')){const formula=u.searchParams.get('valueRenderOption')==='FORMULA';operation=formula?'GRID_VALUES_FORMULA':'GRID_VALUES_EFFECTIVE';body={valueRanges:[{values:[['=literal']]}]};}
    else if(u.searchParams.get('includeGridData')==='true'){operation=++fullReads===1?'GRID_FULL_INITIAL':'GRID_FULL_REPEAT';body=payload();}
    else if(fields.includes('gridProperties')){operation=++metadataReads===1?'GRID_METADATA_INITIAL':'GRID_METADATA_FINAL';body={sheets:[{properties:{sheetId:7,title:'รายวันต่อเนื่อง_แบบร่าง',gridProperties:{rowCount:5,columnCount:29}}}]};}
    else throw Error('unexpected synthetic request');
    if(operation===mode)return Response.json({error:{message:'private provider body'}},{status:400});
    return Response.json(body);
   };
   const env={DB:{},GOOGLE_SPREADSHEET_ID:'book',STABLE_SHEETS_PACING_ENABLED:'true'},run=diagnostic=>client.readMonthlyReportGrid(env,7,5,{kind:'continuous-expense'},diagnostic);
   await assert.rejects(run(true),error=>{assert.ok(error instanceof client.MonthlyGridReadError);assert.equal(error.operation,mode);assert.ok(error.original instanceof client.SheetsHttpError);assert.equal(error.original.status,400);assert.doesNotMatch(error.message,/private/);return true;});
   metadataReads=0;fullReads=0;await assert.rejects(run(false),error=>error instanceof client.SheetsHttpError&&error.status===400);
  }finally{globalThis.fetch=oldFetch;auth.getGoogleAccessToken=oldAuth;}
 }
});

test('mapped formula masks batch ranges in one typed-grid request and accept omitted blank rowData',async()=>{
 const oldFetch=globalThis.fetch,oldAuth=auth.getGoogleAccessToken;
 try{
  auth.getGoogleAccessToken=async()=> 'synthetic-token';
  const env={DB:{},GOOGLE_SPREADSHEET_ID:'book',SHEET_EXPENSE_DAILY:'archive-logical',
   CONTINUOUS_DAILY_SHEET:'current_logical',CONTINUOUS_DAILY_SHEET_ID:'7',
   DAILY_TAB_MAPPING:JSON.stringify({book:'book',current:{id:7,title:'physical_current'},archive:{id:9,title:'physical_archive'}}),
   STABLE_SHEETS_PACING_ENABLED:'true'};
  let gridCalls=0;
  globalThis.fetch=async(url)=>{
   const u=new URL(url);
   if(u.searchParams.get('includeGridData')==='true'){
    gridCalls++;
    assert.deepEqual(u.searchParams.getAll('ranges'),["'physical_current'!A1:A1","'physical_archive'!B2:B2"]);
    return Response.json({spreadsheetId:'book',sheets:[
     {properties:{sheetId:7,title:'physical_current'},data:[{startRow:0,startColumn:0}]},
     {properties:{sheetId:9,title:'physical_archive'},data:[{startRow:1,startColumn:1}]}
    ]});
   }
   throw Error('unexpected synthetic request');
  };
  const masks=await client.batchGetSheetFormulaMasks(env,["'current_logical'!A1:A1","'archive-logical'!B2:B2"],{kind:'continuous-expense'});
  assert.equal(gridCalls,1);assert.deepEqual(masks,[[],[]]);
 }finally{globalThis.fetch=oldFetch;auth.getGoogleAccessToken=oldAuth;}
});

test('mapped formula masks match multiple same-sheet grids by start coordinates',async()=>{
 const oldFetch=globalThis.fetch,oldAuth=auth.getGoogleAccessToken;
 try{
  auth.getGoogleAccessToken=async()=> 'synthetic-token';
  const env={DB:{},GOOGLE_SPREADSHEET_ID:'book',SHEET_EXPENSE_DAILY:'archive-logical',
   CONTINUOUS_DAILY_SHEET:'current_logical',CONTINUOUS_DAILY_SHEET_ID:'7',
   DAILY_TAB_MAPPING:JSON.stringify({book:'book',current:{id:7,title:'physical_current'},archive:{id:9,title:'physical_archive'}}),
   STABLE_SHEETS_PACING_ENABLED:'true'};
  globalThis.fetch=async(url)=>{
   const u=new URL(url);
   if(u.searchParams.get('includeGridData')==='true')return Response.json({spreadsheetId:'book',sheets:[{
    properties:{sheetId:7,title:'physical_current'},
    data:[
     {startRow:0,startColumn:0,rowData:[{values:[{userEnteredValue:{formulaValue:'=A1'}}]}]},
     {startRow:4,startColumn:1}
    ]
   }]});
   throw Error('unexpected synthetic request');
  };
  const masks=await client.batchGetSheetFormulaMasks(env,["'current_logical'!A1:A1","'current_logical'!B5:B5"],{kind:'continuous-expense'});
  assert.deepEqual(masks,[[[true]],[]]);
 }finally{globalThis.fetch=oldFetch;auth.getGoogleAccessToken=oldAuth;}
});

test('mapped formula masks treat omitted zero grid offsets as A1',async()=>{
 const oldFetch=globalThis.fetch,oldAuth=auth.getGoogleAccessToken;
 try{
  auth.getGoogleAccessToken=async()=> 'synthetic-token';
  const env={DB:{},GOOGLE_SPREADSHEET_ID:'book',SHEET_EXPENSE_DAILY:'archive-logical',
   CONTINUOUS_DAILY_SHEET:'current_logical',CONTINUOUS_DAILY_SHEET_ID:'7',
   DAILY_TAB_MAPPING:JSON.stringify({book:'book',current:{id:7,title:'physical_current'},archive:{id:9,title:'physical_archive'}}),
   STABLE_SHEETS_PACING_ENABLED:'true'};
  globalThis.fetch=async(url)=>{
   const u=new URL(url);
   if(u.searchParams.get('includeGridData')==='true')return Response.json({spreadsheetId:'book',sheets:[{
    properties:{sheetId:7,title:'physical_current'},
    data:[{rowData:[{values:[{userEnteredValue:{formulaValue:'=A1'}}]}]}]
   }]});
   throw Error('unexpected synthetic request');
  };
  const masks=await client.batchGetSheetFormulaMasks(env,["'current_logical'!A1:A1"],{kind:'continuous-expense'});
  assert.deepEqual(masks,[[[true]]]);
 }finally{globalThis.fetch=oldFetch;auth.getGoogleAccessToken=oldAuth;}
});
