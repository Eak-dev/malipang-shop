import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {continuousOwnerCashFormula} from '../scripts/continuous-daily-report-formulas.mjs';
import {preparedReportSnapshots} from './helpers/report-cutover-preimages.mjs';

const require=createRequire(import.meta.url);
const client=require('../dist/sheets/client.js');
const review=require('../dist/sheets/report-formulas-2027.js');
const {verifyInstalledReportFormulas,verifyContinuousReportRows}=require('../dist/sheets/continuous-report-health.js');
const hash=s=>createHash('sha256').update(s).digest('hex');
const old='OR($B$2="2026-11",$B$2="2026-12")';
const gate='OR($B$2="2026-11",$B$2="2026-12",LEFT($B$2,4)="2027")';
const start='IF(ISNUMBER($C$2),DATE(YEAR($C$2),MONTH($C$2),1),DATEVALUE($C$2&"-01"))';
const close=`=IF(AND(${start}>=DATE(2027,1,1),${start}>TODAY()),"",SUM(B4:B18))`;

function fixture(t){
 const {ownerCash,monthClose}=preparedReportSnapshots();
 const metadata=[ownerCash.sheetName,monthClose.sheetName,'other'].map((title,i)=>({title,sheetId:i+1,rowCount:160,columnCount:10}));
 const entries=[],formula=[[],[],[]],specs=[];
 function add(i,row,column,original,value){
  const {sheetId,title}=metadata[i];
  entries.push({sheetId,sheetName:title,row,column,after:hash(original)});
  specs[i]??={sheetId,sheetName:title,rows:160,columns:10,startRow:row,startColumn:column};
  const cells=formula[i][row-specs[i].startRow]??=[];
  cells[column-specs[i].startColumn]=value;
 }
 for(let row=46;row<=76;row++)for(const [column,name] of [[2,'B'],[3,'C'],[4,'D'],[6,'F']]){
  const original=continuousOwnerCashFormula(ownerCash.formula[row-1][column-1],row,name);
  add(0,row,column,original,original.split(old).join(gate));
 }
 add(1,19,2,'=SUM(B4:B18)',close);
 for(let r=1;r<=151;r++)add(2,r,1,`='RAW'!A${r}`,`=RAW!A${r}`);
 const manifest_json=JSON.stringify(entries),record={manifest_json,manifest_digest:hash(manifest_json),cell_count:entries.length};
 const env={GOOGLE_SPREADSHEET_ID:'fixture',DB:{prepare:()=>({bind:()=>({first:async()=>record})})}};
 const snapshot={metadata,specs,formula,effective:[]};
 // Substitute only the pin in this isolated CommonJS test process. D1 and
 // per-cell hashes are computed and authenticated normally.
 const pin=review.reviewedReportsDigest;
 t.after(()=>{review.reviewedReportsDigest=pin;});
 review.reviewedReportsDigest=record.manifest_digest;
 t.mock.method(client,'batchGetSheetFormulaValues',async()=>formula);
 return {formula,record,metadata,verify:(grouped=false)=>verifyInstalledReportFormulas(env,metadata,undefined,grouped?snapshot:undefined)};
}

test('only the pinned manifest requires the whole 2027 revision on direct and grouped reads',async t=>{
 const {formula,record,metadata,verify}=fixture(t);
 assert.equal(record.cell_count,276);
 assert.deepEqual(await verify(),metadata);
 assert.deepEqual(await verify(true),metadata);
 for(const row of formula[0])for(const c of [0,1,2,4])row[c]=row[c].split(gate).join(old);
 formula[1][0][0]='=SUM(B4:B18)';
 await assert.rejects(verify(),/REPORT_HEALTH_FORMULA/);
 // A different verified manifest continues to require its own exact formulas.
 record.manifest_json+=' ';
 await assert.rejects(verify(),/REPORT_HEALTH_MANIFEST/);
 record.manifest_digest=hash(record.manifest_json);
 assert.deepEqual(await verify(true),metadata);
 formula[1][0][0]=close;
 await assert.rejects(verify(),/REPORT_HEALTH_FORMULA/);
});

test('each cash cell needs all three gates at its own address, including suppression of the new daily sum',async t=>{
 const {formula,verify}=fixture(t);
 for(const [i,row] of formula[0].entries())for(const c of [0,1,2,4]){
  const cell={sheetName:'34_OWNER_DAILY_CASH',row:i+46,column:c+2};
  const original=review.reportPreimage2027(cell,row[c]);
  assert.equal(original.split(old).length,4);
  for(let n=0;n<3;n++){
   const parts=row[c].split(gate);
   parts.splice(n,2,parts[n]+old+parts[n+1]);
   assert.throws(()=>review.reportPreimage2027(cell,parts.join(gate)),/REPORT_HEALTH_FORMULA/);
  }
  for(const offset of [{row:45},{row:77},{column:5},{sheetName:'other'}])
   assert.equal(review.reportPreimage2027({...cell,...offset},row[c]),row[c]);
 }
 const row=formula[0][0],valid=row[0];
 for(const wrong of [row[1],valid.replace('2027','2028'),valid.replace('NA()','0'),valid.replace('ACCUMULATED_CASH','OTHER'),valid+'+1',valid.split(gate).join(old)]){
  row[0]=wrong;
  await assert.rejects(verify(true),/REPORT_HEALTH_FORMULA/);
 }
});

test('B19 allows only the exact future-month guard and the other 151 cells retain full digest checks',async t=>{
 const {formula,verify}=fixture(t);
 for(const wrong of ['=SUM(B4:B18)',close.replace('>TODAY','>=TODAY'),close.replace('2027','2026'),close.replace('""','0'),close.replace('B18','B17'),close+')']){
  formula[1][0][0]=wrong;
  await assert.rejects(verify(),/REPORT_HEALTH_FORMULA/);
 }
 formula[1][0][0]=close;
 formula[2][150][0]+='+1';
 await assert.rejects(verify(true),/REPORT_HEALTH_FORMULA/);
});

test('two equal amounts with distinct IDs are valid, a repeated clean ledger ID is rejected',()=>{
 const header=['Date','Expense_ID / Legacy row','Description','Amount','Wallet','Category','Source','Sales_Addback_Basis'];
 const expense=id=>[46388,id,'test',15.25,'SHOP_BANK','food','V52_CONFIRMED',''];
 const rows={clean:[header,expense('a'),expense('b')],rawIds:[],detailIds:[]};
 assert.equal(verifyContinuousReportRows(rows),'OK');
 rows.clean.push(expense('a'));
 assert.equal(verifyContinuousReportRows(rows),'INVALID');
});
