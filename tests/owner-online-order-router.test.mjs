import test from 'node:test';
import assert from 'node:assert/strict';
import {handleExpenseImage} from '../dist/expense/service.js';
import {receipt,receiptReading} from './helpers/expense-sqlite.mjs';
import {ownerOrderFixture} from './helpers/owner-order-review.mjs';
import {processInbound} from '../dist/router/process-event.js';

async function route(h,event,options){
 return h.capture(()=>processInbound({kind:'LINE_EVENT',event,receivedAtIso:new Date().toISOString(),traceId:'synthetic_owner_review_router'},h.env,{}),options);
}
test('real inbound routing reserves owner review actions, targets date input and deduplicates redelivery',async()=>{
 const h=ownerOrderFixture();try{
  const {row}=await h.receive();
  const event=h.event('fixture_owner',{type:'postback',postback:{data:`a=order_review_input&id=${row.document_id}&v=0&field=date`}});
  await route(h,event);
  const text=h.event('fixture_owner',{message:{id:'synthetic_date_text',type:'text',text:'14/02/69'}});
  await route(h,text);
  assert.equal(JSON.parse((await h.state(row.document_id)).owner_facts_json).date.value,'2026-02-14');
  const audits=h.sqlite.prepare('SELECT COUNT(*) n FROM expense_audit_log').get().n,messages=h.messages.length;
  await route(h,text);assert.equal(h.messages.length,messages);assert.equal(h.sqlite.prepare('SELECT COUNT(*) n FROM expense_audit_log').get().n,audits);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) n FROM expense_events').get().n,0);
  assert.deepEqual(h.sqlite.prepare('SELECT DISTINCT route,status FROM inbound_events').all().map(x=>({...x})),[{route:'EXPENSE_OWNER_REVIEW',status:'COMPLETED'}]);
 }finally{h.close();}
});
test('unknown prefixed actions and unauthorized list commands never fall through to ordinary expense creation',async()=>{
 const h=ownerOrderFixture();try{
  await route(h,h.event('fixture_owner',{type:'postback',postback:{data:'a=order_review_forged&amount=519'}}));
  assert.match(JSON.stringify(h.messages.at(-1)),/เมนูนี้ใช้ไม่ได้/);
  await route(h,h.event('fixture_staff',{message:{id:'synthetic_staff_list',type:'text',text:'รายการค้าง'}}));
  assert.match(JSON.stringify(h.messages.at(-1)),/สำหรับเจ้าของ/);
  await route(h,h.event('fixture_owner',{source:{type:'group',groupId:'synthetic_group',userId:'fixture_owner'},message:{id:'synthetic_group_list',type:'text',text:'รายการค้าง'}}));
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) n FROM expense_events').get().n,0);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) n FROM expense_document_reviews').get().n,0);
  assert.equal(h.sqlite.prepare("SELECT COUNT(*) n FROM inbound_events WHERE route='UNSUPPORTED_CHAT' AND status='IGNORED'").get().n,1);
 }finally{h.close();}
});

function pendingDoc(h,{id,type,status='WAITING_REVIEW',note='',date='2026-02-15T00:00:00.000Z'}){
 h.sqlite.prepare(`INSERT INTO expense_documents(document_id,message_id,line_user_id,document_type,status,vendor_name,review_note,created_at,image_key,ai_json)
   VALUES(?,?,'fixture_staff',?,?,?,?,?,'private_fixture_key','{"private":"private_fixture_payload"}')`).run(id,'msg_'+id,type,status,id,note,date);
}

const response=h=>h.messages.at(-1)?.messages?.[0];
const postback=(message,action)=>message.contents.footer?.contents.find(item=>item.action?.data?.startsWith(action))?.action?.data;

test('owner LINE list includes a receipt classified from an unpaid invoice as read-only',async()=>{
 const h=ownerOrderFixture();try{
  const doc=receipt({vendor:'Synthetic invoice supplier',paymentDate:'',paymentTime:'',finalPaidAmountBaht:null,grossAmountBaht:134.25,documentNumber:'INVOICE-FIXTURE'});
  const event=h.event('fixture_staff',{message:{id:'synthetic_invoice',type:'image'}});
  const actor=await h.actor('fixture_staff');
  await h.capture(()=>handleExpenseImage(h.env,event,receiptReading(doc),'private_fixture_key','synthetic_invoice_trace','synthetic_invoice_hash',actor));
  const before=h.sqlite.prepare('SELECT * FROM expense_documents').all();
  assert.equal(before[0].document_type,'RECEIPT');
  assert.equal(before[0].status,'WAITING_REVIEW');
  assert.equal(before[0].review_note,'Missing final paid amount');
  assert.equal(before[0].final_paid_satang,null);

  await route(h,h.event('fixture_owner',{type:'postback',postback:{data:`a=order_review_open&id=${before[0].document_id}`}}));
  assert.doesNotMatch(JSON.stringify(response(h)),/a=order_review_paid|a=order_review_continue/);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) n FROM expense_document_reviews').get().n,0);

  await route(h,h.event('fixture_owner',{message:{id:'synthetic_invoice_list',type:'text',text:'รายการค้าง'}}));
  const rendered=JSON.stringify(response(h));
  assert.match(rendered,/เอกสารค่าใช้จ่ายรอตรวจ 1 รายการ/);
  assert.match(rendered,/ใบเสร็จ \/ ใบแจ้งหนี้/);
  assert.match(rendered,/Synthetic invoice supplier/);
  assert.match(rendered,/ยังไม่พบยอดชำระจริง/);
  assert.match(rendered,/ตรวจหลักฐานการชำระเงินจริง/);
  assert.doesNotMatch(rendered,/134\.25|private_fixture_key|order_review_open|slip_input|ตรวจแล้ว ทำต่อ/);
  assert.deepEqual(h.sqlite.prepare('SELECT * FROM expense_documents').all(),before);
  for(const table of ['expense_events','expense_document_links','sync_jobs']){
   assert.equal(h.sqlite.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n,0);
  }
 }finally{h.close();}
});

test('owner pages reach all held types with tied times and keep Online Order actions usable',async()=>{
 const h=ownerOrderFixture();try{
  const {row:order}=await h.receive();
  h.sqlite.prepare('UPDATE expense_documents SET created_at=? WHERE document_id=?').run('2026-02-15T00:00:00.000Z',order.document_id);
  const types=['RECEIPT','TAX_INVOICE','RECEIPT_TAX_INVOICE','BANK_SLIP','DELIVERY_ORDER','LEGACY_TYPE','RECEIPT','TAX_INVOICE','BANK_SLIP','RECEIPT'];
  for(const [index,type] of types.entries()){
   pendingDoc(h,{id:'page_fixture_'+index,type,note:type==='BANK_SLIP'?'Missing or invalid: successful status, payment date, reference ID':'raw_private_note'});
  }
  pendingDoc(h,{id:'excluded_confirm',type:'RECEIPT',status:'WAITING_CONFIRM'});
  pendingDoc(h,{id:'excluded_cancel',type:'BANK_SLIP',status:'CANCELLED'});
  pendingDoc(h,{id:'excluded_confirmed',type:'TAX_INVOICE',status:'CONFIRMED'});
  await route(h,h.event('fixture_owner',{message:{id:'synthetic_mixed_list',type:'text',text:'รายการค้าง'}}));
  const first=response(h);
  const next=postback(first,'a=order_review_list&');
  assert.ok(next);
  const firstJson=JSON.stringify(first);
  assert.match(firstJson,/เอกสารค่าใช้จ่ายรอตรวจ 11 รายการ/);
  assert.match(firstJson,/คำสั่งซื้อออนไลน์/);
  assert.match(firstJson,/เติมข้อมูลได้/);
  assert.match(firstJson,/ยังไม่ยืนยันว่าชำระแล้ว/);
  assert.match(firstJson,/ยังไม่ยืนยันว่ารายการสำเร็จ/);
  assert.match(firstJson,/ตรวจสลิปฉบับเต็ม/);

  const open=first.contents.body.contents.find(item=>item.action?.data?.startsWith('a=order_review_open&')).action.data;
  await route(h,h.event('fixture_owner',{type:'postback',postback:{data:open}}));
  assert.match(JSON.stringify(response(h)),/a=order_review_paid/);

  // A live status change and an absent cursor row must not strand the remaining entries.
  const anchor=new URLSearchParams(next).get('after');
  h.sqlite.prepare('DELETE FROM expense_documents WHERE document_id=?').run(anchor);
  await route(h,h.event('fixture_owner',{type:'postback',postback:{data:next}}));
  const second=response(h),secondJson=JSON.stringify(second);
  assert.equal(postback(second,'a=order_review_list&'),undefined);
  for(let index=0;index<types.length;index++){
   const label=new RegExp(`page_fixture_${index}(?![0-9])`);
   assert.equal(Number(label.test(firstJson))+Number(label.test(secondJson)),1);
  }
  assert.match(firstJson+secondJson,/ใบกำกับภาษี/);
  assert.match(firstJson+secondJson,/ใบเสร็จ \/ ใบกำกับภาษี/);
  assert.match(firstJson+secondJson,/ใบส่งสินค้า/);
  assert.match(firstJson+secondJson,/เอกสารค่าใช้จ่ายอื่น/);
  assert.doesNotMatch(firstJson+secondJson,/excluded_|raw_private_note|private_fixture_key|private_fixture_payload/);

  // Pre-upgrade cards carry only an ID. They still reach subsequent documents.
  await route(h,h.event('fixture_owner',{type:'postback',postback:{data:'a=order_review_list&after=page_fixture_7'}}));
  assert.match(JSON.stringify(response(h)),/page_fixture_8/);
 }finally{h.close();}
});

test('held document list and page postbacks require current owner access',async()=>{
 const h=ownerOrderFixture();try{
  pendingDoc(h,{id:'restricted_document',type:'RECEIPT'});
  for(const user of ['fixture_staff','fixture_manager','fixture_unknown']){
   await route(h,h.event(user,{message:{id:'pending_list_'+user,type:'text',text:'รายการค้าง'}}));
   assert.match(JSON.stringify(response(h)),/สำหรับเจ้าของ/);
   assert.doesNotMatch(JSON.stringify(response(h)),/restricted_document/);
  }
  for(let i=0;i<8;i++)pendingDoc(h,{id:'restricted_page_'+i,type:'BANK_SLIP'});
  await route(h,h.event('fixture_owner',{message:{id:'owner_before_revoke',type:'text',text:'รายการค้าง'}}));
  const next=postback(response(h),'a=order_review_list&');
  assert.ok(next);
  h.sqlite.prepare("UPDATE line_identity_bindings SET status='REVOKED' WHERE external_user_id='fixture_owner'").run();
  await route(h,h.event('fixture_owner',{type:'postback',postback:{data:next}}));
  assert.match(JSON.stringify(response(h)),/สำหรับเจ้าของ/);
  assert.doesNotMatch(JSON.stringify(response(h)),/restricted_/);
 }finally{h.close();}
});

test('failed LINE Reply for the pending list uses the notification outbox without posting an expense',async()=>{
 const h=ownerOrderFixture();try{
  pendingDoc(h,{id:'reply_fixture_doc',type:'RECEIPT'});
  const event=h.event('fixture_owner',{message:{id:'synthetic_pending_reply_failure',type:'text',text:'รายการค้าง'}});
  await route(h,event,{failReply:true});
  assert.match(JSON.stringify(response(h)),/reply_fixture_doc/);
  assert.equal(h.queue.length,1);
  assert.equal(h.queue[0].kind,'LINE_NOTIFICATION');
  assert.match(JSON.stringify(h.queue[0].messages),/พิมพ์ รายการค้าง/);
  assert.doesNotMatch(JSON.stringify(h.queue[0].messages),/reply_fixture_doc|เอกสารค่าใช้จ่ายรอตรวจ/);
  assert.equal(h.sqlite.prepare("SELECT COUNT(*) n FROM failed_jobs WHERE job_key LIKE 'LINE_NOTIFICATION:%'").get().n,1);
  assert.equal(h.sqlite.prepare("SELECT COUNT(*) n FROM inbound_events WHERE status='COMPLETED'").get().n,1);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) n FROM expense_events').get().n,0);
  assert.equal(h.sqlite.prepare('SELECT COUNT(*) n FROM sync_jobs').get().n,0);
  const messages=h.messages.length;
  await route(h,event);
  assert.equal(h.messages.length,messages);
  assert.equal(h.sqlite.prepare("SELECT COUNT(*) n FROM failed_jobs WHERE job_key LIKE 'LINE_NOTIFICATION:%'").get().n,1);
 }finally{h.close();}
});
