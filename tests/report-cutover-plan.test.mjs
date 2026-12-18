import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {preparedReportSnapshots as fixture} from './helpers/report-cutover-preimages.mjs';
const require=createRequire(import.meta.url);
const {planContinuousReportCutover,planManualDailyBudgetUpgrade,reportFormulaCompareAndSwapRequests}=require('../dist/sheets/report-cutover-plan.js');
const {continuousDailyHelperFormulas}=require('../dist/sheets/continuous-daily-plan.js');

const titles={rawNew:'raw_new',detailNew:'detail_new',rawCombined:'raw_all',detailCombined:'detail_all'};
test('plans each affected report cell with exact preimage and one-cell conditional writes',()=>{
 const snapshots=fixture(),changes=planContinuousReportCutover(snapshots,titles);
 assert.equal(changes.length,252);
 assert.equal(new Set(changes.map(x=>`${x.sheetId}:${x.row}:${x.column}`)).size,252);
 const clean=changes.find(x=>x.sheetName==='97_EXPENSE_CLEAN'&&x.row===2&&x.column===1);
 assert.match(clean.after,/MATCH\("MALIPANG_EXPENSE:"&ids/);
 assert.match(clean.after,/'raw_all'!A2:A/);
 const req=reportFormulaCompareAndSwapRequests(changes),one=req.find(x=>x.findReplace.range.sheetId===2&&x.findReplace.range.startColumnIndex===0);
 assert.equal(req.length,252);assert.equal(one.findReplace.find,clean.before);assert.equal(one.findReplace.replacement,clean.after);
 assert.equal(one.findReplace.matchEntireCell,true);assert.equal(one.findReplace.includeFormulas,true);assert.equal(one.findReplace.range.endRowIndex-one.findReplace.range.startRowIndex,1);
});
test('changed preimages, incomplete sheets and duplicated coordinates are rejected',()=>{
 const broken=fixture();broken.flow.formula[4][1]='=0';assert.throws(()=>planContinuousReportCutover(broken,titles),/PREIMAGE/);
 const missing=fixture();missing.recon.columnCount=19;assert.throws(()=>planContinuousReportCutover(missing,titles),/SNAPSHOT/);
 const changes=planContinuousReportCutover(fixture(),titles);assert.throws(()=>reportFormulaCompareAndSwapRequests([changes[0],changes[0]]),/DUPLICATE/);
});
test('manual budget migration accepts only the exact default of each physical row',()=>{
 const s={sheetId:7,sheetName:'รายวันต่อเนื่อง_แบบร่าง',rowCount:10,columnCount:29,formula:Array.from({length:10},()=>[])};
 for(let row=4;row<=10;row++)s.formula[row-1][9]=continuousDailyHelperFormulas(row)[9];
 const changes=planManualDailyBudgetUpgrade(s),requests=reportFormulaCompareAndSwapRequests(changes);
 assert.equal(changes.length,7);assert.equal(requests.length,7);
 assert.equal(requests[0].findReplace.range.startRowIndex,3);assert.equal(requests[0].findReplace.range.startColumnIndex,9);
 assert.match(changes[0].after,/INDEX\(I:I,ROW\(\)\)/);
 s.formula[5][9]=continuousDailyHelperFormulas(5)[9];
 assert.throws(()=>planManualDailyBudgetUpgrade(s),/PREIMAGE/);
});
