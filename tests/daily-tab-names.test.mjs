import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {dailyNames}=require('../dist/sheets/daily-names.js');
const {bindLayout,validateLayout,parentFormula}=require('../dist/sheets/daily-layout.js');
const binding={book:'test-book',current:{id:5,title:'บันทึกใหม่'},archive:{id:9,title:'ย้อนหลัง_2569'}};
const base={GOOGLE_SPREADSHEET_ID:'test-book',SHEET_EXPENSE_DAILY:'เดือนก่อน',CONTINUOUS_DAILY_SHEET:'สะสม',CONTINUOUS_DAILY_SHEET_ID:'5'};
const env={...base,DAILY_TAB_MAPPING:JSON.stringify(binding)};
const names=dailyNames(env);
const original="=SUM('เดือนก่อน'!D1,สะสม!C2)+N(\"'สะสม'!A1\")";
const mapped="=SUM('ย้อนหลัง_2569'!D1,'บันทึกใหม่'!C2)+N(\"'สะสม'!A1\")";
const normalized="=SUM('เดือนก่อน'!D1,'สะสม'!C2)+N(\"'สะสม'!A1\")";
const post=(body,path=':batchUpdate')=>JSON.parse(names.request(path,{body:JSON.stringify(body)})[1].body);
test('no configuration keeps the existing request identical',()=>{
 const r={body:'raw'};assert.strictEqual(dailyNames(base).request('/values/x',r)[1],r);
 assert.equal(dailyNames(base).range("'สะสม'!C2"),"'สะสม'!C2");
});
test('a wrong workbook or id, collisions and invalid config fail closed',()=>{
 for(const config of [{...binding,book:'other'},{...binding,current:{id:6,title:'ใหม่'}},
    {...binding,archive:{id:5,title:'อื่น'}},{...binding,archive:{id:9,title:'สะสม'}}])
   assert.throws(()=>dailyNames({...env,DAILY_TAB_MAPPING:JSON.stringify(config)}),/IDENTITY/);
 assert.throws(()=>dailyNames({...env,DAILY_TAB_MAPPING:'{'}),/IDENTITY/);
});
test('transport changes only the A1 sheet prefix and preserves named ranges and query flags',()=>{
 const q=new URLSearchParams({valueRenderOption:'FORMULA'});
 for (const k of ["'เดือนก่อน'!D4","สะสม!A1","other!C7","edit_notice"])q.append('ranges',k);
 const [path]=names.request('/values:batchGet?'+q,{});
 const r=new URL('https://example.invalid'+path);
 assert.deepEqual(r.searchParams.getAll('ranges'),["'ย้อนหลัง_2569'!D4","'บันทึกใหม่'!A1","other!C7","edit_notice"]);
 assert.equal(r.searchParams.get('valueRenderOption'),'FORMULA');
 assert.equal(decodeURIComponent(names.request('/values/'+encodeURIComponent('สะสม!B5'),{})[0]),"/values/'บันทึกใหม่'!B5");
});
test('RAW writes do not alter strings which resemble formulas',()=>{
 const data=[{range:'สะสม!Y8',values:[[original,"'สะสม'!C2"]]}];
 const raw=post({valueInputOption:'RAW',data},'/values:batchUpdate');
 assert.equal(raw.data[0].range,"'บันทึกใหม่'!Y8");assert.equal(raw.data[0].values[0][0],original);
 const user=post({valueInputOption:'USER_ENTERED',data},'/values:batchUpdate');
 assert.deepEqual(user.data[0].values[0],[mapped,"'สะสม'!C2"]);
 assert.deepEqual(post({ranges:['สะสม!A1']},'/values:batchClear').ranges,["'บันทึกใหม่'!A1"]);
});
test('formula updates, repeat and exact compare-and-set keep payloads and quoted literals',()=>{
 const cell={userEnteredValue:{formulaValue:original}},literal={userEnteredValue:{stringValue:original}};
 const result=post({requests:[{updateCells:{rows:[{values:[cell,literal]}]}},{repeatCell:{cell}},
  {findReplace:{find:original,replacement:original,includeFormulas:true}},
  {findReplace:{find:original,replacement:original,includeFormulas:false}}]}).requests;
 assert.deepEqual(result[0].updateCells.rows[0].values,[{userEnteredValue:{formulaValue:mapped}},literal]);
 assert.equal(result[1].repeatCell.cell.userEnteredValue.formulaValue,mapped);
 assert.equal(result[2].findReplace.find,mapped);assert.equal(result[3].findReplace.replacement,original);
 assert.equal(names.formulas([[mapped]],[[true]])[0][0],normalized);
 assert.equal(names.formulas([['=' + "'บันทึกใหม่'!A1"]],[[false]])[0][0],"='บันทึกใหม่'!A1");
});
test('the real sheet ID and title are required together; do not synthesize missing tabs',()=>{
 const make=(sheetId,title)=>({properties:{sheetId,title}});
 const good=make(5,'บันทึกใหม่');
 good.data=[{rowData:[{values:[{userEnteredValue:{formulaValue:mapped}},{userEnteredValue:{stringValue:mapped}}]}]}];
 names.metadata({sheets:[good]});assert.equal(good.properties.title,'สะสม');
 const cells=good.data[0].rowData[0].values;
 assert.equal(cells[0].userEnteredValue.formulaValue,normalized);assert.equal(cells[1].userEnteredValue.stringValue,mapped);
 for(const bad of [[make(5,'สะสม')],[make(6,'บันทึกใหม่')],[make(5,'บันทึกใหม่'),make(5,'บันทึกใหม่')]])
  assert.throws(()=>names.metadata({sheets:bad}),/IDENTITY/);
 assert.throws(()=>post({requests:[{addSheet:{properties:{title:'สะสม'}}}]}),/IDENTITY/);
});
test('2027 verification requires both a release pin and the original template',async()=>{
 const gate='OR($B$2="2026-11",$B$2="2026-12",LEFT($B$2,4)="2027")';
 const formula='=AND('+[gate,gate,gate].join(',')+')';
 const date='IF(ISNUMBER($C$2),DATE(YEAR($C$2),MONTH($C$2),1),DATEVALUE($C$2&"-01"))';
 const close='=IF(AND('+date+'>=DATE(2027,1,1),'+date+'>TODAY()),"",1)';
 const hash=async v=>createHash('sha256').update(v).digest('hex');
 const cash=[],records=[],rows=[];
 for(let row=46;row<=76;row++){
  const values=[];
  for(const column of [2,3,4,6]){
   cash.push({sheetId:1,sheetName:'34_OWNER_DAILY_CASH',row,column});
   values[column-2]=formula;records.push([1,row,column,formula]);
  }
  rows.push(values);
 }
 records.push([2,19,2,close]);
 const single={sheetId:2,sheetName:'04_OWNER_MONTH_CLOSE',row:19,column:2};
 const groups=[{entries:cash},{entries:[single]},{entries:Array.from({length:151},(_,i)=>({sheetName:'other',sheetId:3,row:i+1,column:1}))}];
 const pin=await hash(JSON.stringify(records));
 const configured={...env,DAILY_REPORT_2027:JSON.stringify({book:binding.book,manifest:'fixture',layout:pin})};
 assert.throws(()=>bindLayout(configured,'other',groups),/UNVERIFIED/);
 bindLayout(configured,'fixture',groups);
 await validateLayout(groups,[rows,[[close]],[]],hash);
 assert.equal(parentFormula(groups[1],single,close),'=1');
 assert.equal(parentFormula(groups[0],cash[0],formula).includes('2027'),false);
 assert.throws(()=>parentFormula(groups[0],cash[0],'=1'),/UNVERIFIED/);
 rows[0][0]+='+1';
 await assert.rejects(validateLayout(groups,[rows,[[close]],[]],hash),/UNVERIFIED/);
});
test('full inventories require both verified tabs while named ranges may return one',()=>{
 const pair=()=>[{properties:{sheetId:5,title:'บันทึกใหม่'}},{properties:{sheetId:9,title:'ย้อนหลัง_2569'}}];
 assert.deepEqual(names.metadata({sheets:pair()},true).sheets.map(s=>s.properties.title),['สะสม','เดือนก่อน']);
 for(const bad of [{},{sheets:[]},{sheets:pair().slice(0,1)},{sheets:pair().slice(1)}])
  assert.throws(()=>names.metadata(bad,true),/IDENTITY/);
 assert.equal(names.metadata({sheets:pair().slice(1)}).sheets[0].properties.title,'เดือนก่อน');
});
test('reject name collisions, old physical references and tab creation with reserved IDs',()=>{
 for(const collision of [{SHEET_STAFF_CONFIG:'บันทึกใหม่'},{CONTINUOUS_RAW_SHEET_ID:'9'},{CONTINUOUS_DETAIL_SHEET:'ย้อนหลัง_2569'}])
  assert.throws(()=>dailyNames({...env,...collision}),/IDENTITY/);
 for(const properties of [{title:'บันทึกใหม่'},{title:'สะสม'},{title:'other',sheetId:9}])
  assert.throws(()=>post({requests:[{addSheet:{properties}}]}),/IDENTITY/);
 assert.throws(()=>names.formulas([["='สะสม'!B1"]],[[true]]),/IDENTITY/);
 assert.equal(names.formulas([['=N("สะสม!B1")']])[0][0],'=N("สะสม!B1")');
});
test('a changed target during an asynchronous request invalidates dispatch',()=>{
 for(const key of ['GOOGLE_SPREADSHEET_ID','CONTINUOUS_DAILY_SHEET_ID','DAILY_TAB_MAPPING','SHEET_EXPENSE_DAILY']){
   const e={...env},guard=dailyNames(e);
   guard.assertStable();
   e[key]='changed';
   assert.throws(()=>guard.assertStable(),/IDENTITY/);
 }
});

test('synthetic year boundary and reverse rename preserve IDs, budget, history and RAW cells',()=>{
 const config={GOOGLE_SPREADSHEET_ID:'sample',SHEET_EXPENSE_DAILY:'old_log',CONTINUOUS_DAILY_SHEET:'live_log',CONTINUOUS_DAILY_SHEET_ID:'3'};
 const mapping={book:'sample',current:{id:3,title:'next_year'},archive:{id:4,title:'previous_year'}};
 const forward=dailyNames({...config,DAILY_TAB_MAPPING:JSON.stringify(mapping)});
 const formula="=SUM('old_log'!B2,'live_log'!B2)";
 const sample={spreadsheetId:'sample',sheets:[
  {properties:{sheetId:3,title:'live_log'},data:[{rowData:[{values:[
   {userEnteredValue:{formulaValue:formula}},{userEnteredValue:{stringValue:formula}},{userEnteredValue:{numberValue:0}}
  ]},{values:[{userEnteredValue:{stringValue:'2027-01-01'}},{userEnteredValue:{numberValue:7}}]}]}]},
  {properties:{sheetId:4,title:'old_log'},data:[{rowData:[{},{values:[
   {userEnteredValue:{stringValue:'2026-12-31'}},{userEnteredValue:{numberValue:3}}
  ]}]}]}
 ]};
 const copy=structuredClone(sample);
 const edit={requests:[{updateCells:{rows:copy.sheets[0].data[0].rowData}}]};
 const moved=JSON.parse(forward.request(':batchUpdate',{body:JSON.stringify(edit)})[1].body);
 copy.sheets[0].data[0].rowData=moved.requests[0].updateCells.rows;
 copy.sheets[0].properties.title=mapping.current.title;
 assert.throws(()=>forward.metadata(structuredClone(copy),true),/IDENTITY/);
 copy.sheets[1].properties.title=mapping.archive.title;
 const cells=copy.sheets[0].data[0].rowData[0].values;
 assert.equal(cells[0].userEnteredValue.formulaValue,"=SUM('previous_year'!B2,'next_year'!B2)");
 assert.equal(cells[1].userEnteredValue.stringValue,formula);
 assert.equal(forward.range("'live_log'!B2"),"'next_year'!B2");
 assert.deepEqual(copy.sheets[1].data,sample.sheets[1].data);
 const restored=forward.metadata(structuredClone(copy),true);
 assert.deepEqual(restored,sample);
 assert.deepEqual(dailyNames(config).metadata(restored,true),sample);
});
