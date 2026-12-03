import test from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{authenticateCarrierLedgerSnapshot}=require('../dist/sheets/atomic-expense-ledger-auth.js'),{encodeLedgerCarrier}=require('../dist/sheets/atomic-expense-ledger-template.js');
function fixture(count){const formula=[[]],projections=[],cancels=[],proofs=[];let reads=0;for(let i=0;i<count;i++){const entity=`exp_${i}`,operation=`operation_${i}`,marker=`LWC_${i.toString(16).padStart(32,'0')}`,values=Array(17).fill('');values[0]=entity;values[3]=1;values[7]='CONFIRMED';const payload=encodeLedgerCarrier({projection:'EXPENSE_RAW',expenseId:entity,itemId:'',confirmedVersion:1,status:'CONFIRMED',cancelVersion:null,cancelledAt:'',values,writeMarker:marker}),row=Array(26).fill(null);row[25]=payload;formula.push(row);projections.push({entity_id:entity,source_version:1,source_digest:'a'.repeat(64),state:'VERIFIED',operation_token:operation,preimage_digest:createHash('sha256').update(JSON.stringify(row)).digest('hex'),marker_count:1});proofs.push({entity_id:entity,operation_kind:'CONFIRM',source_version:1,operation_token:operation,marker});}
 const watched=a=>new Proxy(a,{get(target,prop,receiver){if(prop==='filter'||prop==='some')throw Error('per-row array scan forbidden');if(typeof prop==='string'&&/^\d+$/.test(prop))reads++;return Reflect.get(target,prop,receiver);}});const results=[projections,cancels,proofs];const db={prepare(){return{bind(){return this;}}},async batch(){return results.map(a=>({success:true,results:watched(a)}));}};const env={DB:db,GOOGLE_SPREADSHEET_ID:'book'};return{env,formula,projections,cancels,proofs,get reads(){return reads},run:()=>authenticateCarrierLedgerSnapshot(env,{formula,effective:[]},count+1,'EXPENSE_RAW','raw',1)};}
test('5,000 sheet rows authenticate with bounded journal/proof iteration',async()=>{const h=fixture(4999);await h.run();assert.ok(h.reads<=4*(h.projections.length+h.cancels.length+h.proofs.length));});
test('duplicate projection or cancellation evidence is rejected',async()=>{for(const which of ['projections','cancels']){const h=fixture(2);if(which==='projections')h.projections.push({...h.projections[0]});else{const c={entity_id:'exp_0',cancellation_version:2,previous_version:1,preimage_digest:'b'.repeat(64),state:'VERIFIED',operation_token:'cancel_token'};h.cancels.push(c,{...c});}await assert.rejects(h.run(),/LEDGER_AUTH_JOURNAL/);}});
test('extraneous journals and missing exact marker evidence are rejected',async()=>{const a=fixture(2);a.projections[1].entity_id='exp_extraneous';await assert.rejects(a.run(),/LEDGER_AUTH_JOURNAL|LEDGER_AUTH_MISSING/);const b=fixture(2);b.proofs[0].marker='LWC_'+('f'.repeat(32));await assert.rejects(b.run(),/LEDGER_AUTH_MARKER/);});

test('a prepared DETAIL row must be absent and is the only absent journal allowed into dispatch proof',async()=>{
 const marker='LWC_'+('a'.repeat(32)),entityId='exp_prepared|item_prepared',claim='typed-detail-lease';
 const projected={entity_id:entityId,source_version:1,state:'IN_FLIGHT',operation_token:claim,preimage_digest:null,marker_count:1};
 const evidence={entity_id:entityId,operation_kind:'CONFIRM',source_version:1,operation_token:claim,marker};
 const projectionResults=[projected];
 const db={prepare(){return{bind(){return this;}}},async batch(){
  return [projectionResults,[],[evidence]].map(results=>({success:true,results}));
 }};
 const env={DB:db,GOOGLE_SPREADSHEET_ID:'book'},prepared={entityId,version:1,claim,marker,kind:'ABSENT'};
 const snapshot={formula:[[],[]],effective:[[],[]]};
 const verify=(candidate,grid=snapshot)=>authenticateCarrierLedgerSnapshot(env,grid,2,'DETAIL','detail',3,candidate);
 await assert.rejects(verify(undefined),/LEDGER_AUTH_MISSING/);
 await verify(prepared);
 await assert.rejects(verify({...prepared,marker:'LWC_'+('b'.repeat(32))}),/LEDGER_AUTH_ABSENCE/);
 const carrier=encodeLedgerCarrier({projection:'DETAIL',expenseId:'exp_prepared',itemId:'item_prepared',status:'CONFIRMED',
  confirmedVersion:1,cancelVersion:null,cancelledAt:'',values:['item_prepared','exp_prepared',...Array(14).fill(''),'CONFIRMED','','',''],writeMarker:marker});
 await assert.rejects(verify(prepared,{...snapshot,formula:[[],Array(25).fill('').concat(carrier)]}),/LEDGER_AUTH_IN_FLIGHT/);
 projectionResults.push({...projected,entity_id:'exp_prepared|item_other'});
 await assert.rejects(verify(prepared),/LEDGER_AUTH_MISSING/);
});
