# Operations สำหรับผู้ดูแลคนเดียว

## ทุกวัน

1. เปิด `/health` เพื่อตรวจ configuration
2. เปิด `/admin/readiness` เพื่อตรวจ D1, LINE, Google Sheets และ R2 จริง
3. เปิด `/admin/status`
4. ตรวจ `openFailedJobs` และ sync ที่ FAILED
5. ตรวจ `V52_DAILY_PAYROLL` แถว REVIEW ก่อนจ่ายเงิน

## งานตามรอบและ latency diagnostics

- `GET /admin/operations/summary` เป็น read-only หลัง admin auth เดิม แยก failed events 24 ชั่วโมงล่าสุดออกจาก failures เก่า แสดง side-effect outboxes, cron freshness, V2 latency และ held Online Orders โดยไม่คืน payload/ตัวตนหรือส่งข้อความ
- `ok=true` หมายถึงอ่าน diagnostics ได้ ให้ตรวจ `status` อีกชั้น: ATTENTION ต้องตรวจสาเหตุ, UNKNOWN ยังไม่มี telemetry ครบ, OK ผ่านเงื่อนไขด้าน operations ที่ระบุ ไม่แทน dependency readiness หรือการกระทบยอด
- หลัง deploy ก่อน cron ใหม่รอบแรก scheduled steps อาจ UNKNOWN; หากเกิน 15 นาทีให้ตรวจ invocation/cron metrics ใช้ last outcome รายขั้น ไม่ใช้เพียงผลขั้นก่อนหน้า Wage refresh กับ payroll finalize ยังพึ่งกัน แต่ failure ของกลุ่มนี้จะไม่ข้ามการกู้ชีท/ข้อความอิสระ
- `expense_image_queue_wait_ms` เก่าเคยนับรวม download/Vision ใช้เฉพาะ label `INGRESS_TO_START_V2` เมื่อตรวจคิว ส่วน `expense_image_total_ms` คือ processing และ `expense_image_end_to_end_ms` คือเวลาตั้งแต่รับ webhook ถึงจบ อย่าบวก classification/extraction ซ้ำเพราะวัดงาน Vision เดียวกัน
- ผล audit retention ที่มี error แสดง FAILED รายขั้นแต่ยังเป็น best effort ตามเดิม ไม่มี retention policy/delete เปลี่ยน ดู [ผลวิเคราะห์/ข้อจำกัด/UAT/rollback](24_SYSTEM_RELIABILITY_REVIEW_TH.md)

## Runtime audit โดยไม่เปิดเผย secret

- ใช้ workflow `runtime-audit.yml` บน protected `main` พร้อม confirmation `AUDIT-RUNTIME-READONLY`; workflow ใช้ secret เดิมของ environment `production` โดยไม่ต้องนำค่า token ออกมาให้ผู้ตรวจ
- Artifact เก็บเฉพาะ allowlisted booleans, HTTP status, runtime mode, aggregate job counts และ Worker version ID/เวลา; ไม่เก็บ OA identity, email, spreadsheet ID, raw error หรือ response ดิบ
- Schema ที่ไม่ตรง, redirect, timeout หรือ endpoint ไม่ผ่านต้อง fail closed; ไม่ถือว่าการมี artifact เท่ากับ PASS
- เป็น GET-only diagnostic ไม่แก้ business records, Sheets หรือ replay queue แต่ probe อาจบันทึก operational metrics ใน D1
- Audit นี้ไม่ทดแทนการตรวจ active Worker/traffic/source, backup/restore, queue/DLQ, stale jobs และการเปรียบเทียบ failed jobs ก่อน/หลัง release

## Sheets ไม่อัปเดต

ข้อมูล D1 ยังเป็นข้อมูลจริง แก้สาเหตุก่อน (เช่น สิทธิ์ Service Account หรือ quota) แล้วเรียก:

```bash
curl -X POST 'https://<worker>/admin/retry-sync' -H 'Authorization: Bearer <ADMIN_TOKEN>'
```

คำสั่งนี้เป็น **manual recovery** สำหรับงาน Sheets ที่ยังค้าง แต่ **ค่าเริ่มต้นจะไม่รวม Terminal DLQ** เพื่อหลีกเลี่ยงการ re-drive งานที่ต้องตรวจยอดก่อน (การเปลี่ยน Default นี้ได้รับอนุมัติจาก Owner สำหรับ PR #247 ใน DEV_OWNED) ส่วน Cron ปกติยังไม่หยิบงาน Terminal DLQ กลับมาส่งอัตโนมัติ

หากจำเป็นต้องกู้ **Terminal DLQ** หลังตรวจ `sync_jobs`, `failed_jobs`, D1 business status, journal และ stable ID ใน Sheets ว่าไม่ซ้ำแล้ว ให้ใช้การเรียกแบบ **explicit opt-in** ที่รักษาความสามารถเดิมไว้:

```bash
curl -X POST 'https://<worker>/admin/retry-sync' \
  -H 'Authorization: Bearer <ADMIN_TOKEN>' \
  -H 'Content-Type: application/json' \
  -d '{"includeTerminalDlq":true}'
```

**คำเตือน:** `includeTerminalDlq:true` อนุญาตให้พิจารณา re-drive Terminal DLQ ที่เข้าเงื่อนไขทั้งหมดของ Recovery Scheduler ไม่ใช่การเลือกเฉพาะหนึ่ง Expense ID หรือการพิสูจน์ว่าทุกรายการปลอดภัย ควรใช้เฉพาะเมื่อ Owner อนุมัติการกู้ Production แยก โดยตรวจหลักฐานและยืนยันผลหลังทำเสมอ ห้ามใช้เพียงเพราะระบบรายงานไม่ตรง หากยังล้มให้ตรวจ `failed_jobs.error` ก่อนเรียกซ้ำ

หากมี `REVIEW` workbook claim หรือ Recovery Gate ที่ยังเปิดอยู่ Endpoint จะยังไม่ส่งงานออกตาม Safety Gate ของระบบ.

ก่อน Backfill ช่วงวันที่ ให้ตรวจคีย์ ตำแหน่งปลายทาง และสูตรของทุกแท็บที่จะเขียน หากพบประวัติ Payroll ผิด ให้ใช้ขั้นตอน [Payroll sheet history](#payroll-sheet-history).

```bash
curl -X POST 'https://<worker>/admin/reconcile-sheets' \
  -H 'Authorization: Bearer <ADMIN_TOKEN>' \
  -H 'Content-Type: application/json' \
  -d '{"fromDate":"2026-07-01","toDate":"2026-07-31","limitPerType":200}'
```

คำสั่งนี้สร้างงานส่งรายงานจาก D1 หลายประเภทในช่วงเดียวกัน รวมถึง Payroll และค่าใช้จ่าย จึงต้องตรวจผลจากชีตหลังคิวจบ.

### Payroll sheet history

ผลตรวจ 1 ธ.ค. 2569 พบ 26 คีย์รายวันซ้ำ (27 แถวส่วนเกิน), 33 คีย์รายวันที่มีใน D1 แต่ขาดในชีต, ยอดยืนยันรายวันต่าง 39 แถว และยอดจ่ายรายสัปดาห์ต่าง 12 แถว. ในคีย์รายวันที่ขาด พบ 32 ตัวชี้ไปยังแถวที่มีข้อมูลของคีย์อื่น และอีกหนึ่งงานวันที่ 5 พ.ย. ยัง `PENDING` ณ เวลาตรวจ. แถวใหม่ที่ตรวจในช่วง 19 พ.ย.–1 ธ.ค. ตรงกับ D1. ตัวเลขนี้เป็นหลักฐาน ณ วันตรวจ. [#408](https://github.com/Eak-dev/malipang-shop/issues/408)

1. อ่าน D1 เฉพาะช่วงที่จะซ่อมจาก `attendance_daily`, `payroll_weekly`, `sheet_row_index`, `sheet_cursors` และ `sync_jobs`. จับคู่ `employee_id|work_date` กับ A:B ของ `V52_DAILY_PAYROLL` และ `employee_id|week_start` กับ B:C ของ `V52_WEEKLY_PAYROLL` โดยงวดเริ่มวันพฤหัสบดี. บันทึกเวอร์ชันล่าสุดและสถานะคิวแยกจากผลในชีต.
2. อ่านช่วง A:Z และ A:Q ตามลำดับจาก Sheets แบบ `FORMULA` และ `UNFORMATTED_VALUE`. เทียบ `confirmed_wage_satang` กับ L รายวัน และ `confirmed_amount_satang` กับ F รายสัปดาห์หลังแปลงบาทเป็นสตางค์. ระบุคีย์ซ้ำ คีย์ขาด ยอดต่าง และตัวชี้คลาดในแผนส่วนตัว. ตรวจงาน `PENDING` แยกจากแถวที่ต้องซ่อม.
3. ผูกแผนกับชื่อและ ID ของแท็บ คีย์ เวอร์ชัน เลขแถว ค่าก่อนแก้ สูตร และค่าที่คาดจาก D1. ทดสอบบนสำเนาแยกก่อนเสนอการเขียนจริง. คงสำเนาชีตที่อ่านคืนได้และใช้ [ขั้นสำรองและซ้อมคืน D1](SYNC_RELEASE_RUNBOOK_TH.md) ตามช่วงที่ได้รับอนุมัติ. เปิดเผยเฉพาะผลรวม.
4. สำหรับ Production Change ที่อนุมัติแล้ว ให้จัดช่วงที่ควบคุมผู้เขียนร่วมได้และตรวจค่าก่อนแก้ใหม่. Sheets ต้องอ่านและเขียนคนละคำขอ ผู้เขียนภายนอกจึงอาจเปลี่ยนแถวระหว่างนั้น. ใช้เฉพาะช่วงที่อนุมัติ เลือกแถวที่พิสูจน์คีย์ได้หรือจองช่องว่างที่ยืนยันแล้ว และกระทบยอดตัวชี้กับชีตโดยรักษาเลขแถวและสูตร. คงข้อมูลธุรกรรมและยอด Payroll ใน D1. หากผลเขียนคลุมเครือ ให้อ่านกลับก่อนลองซ้ำและใช้ค่าก่อนแก้สำหรับการกู้ที่ได้รับอนุมัติ.
5. อ่านกลับตามคีย์และเวอร์ชัน เทียบยอด ตรวจว่าแถวที่อนุมัติมีเพียงหนึ่งแถวและตัวชี้ตรง. เทียบผลรวม D1 และแถวนอกขอบเขตกับก่อนแก้. สถานะ `COMPLETED` ใช้ประกอบการตรวจคิว ต้องอ่านค่าจากชีตด้วย. [การแก้รอบ ส.ค. #148](https://github.com/Eak-dev/malipang-shop/issues/148) · [สถานะซิงก์สด #251](https://github.com/Eak-dev/malipang-shop/issues/251)

ตัวเขียน Payroll ตรวจแถวหลังยืนยันตัวตนกับ Google และตรวจสิทธิ์งานกับตัวชี้เดิมก่อนส่ง. ถ้าคีย์ขัดกัน มีสูตร หรือยืนยันผลอ่านไม่ได้ ให้ตรวจงาน `REVIEW` และรหัส `PAYROLL_SHEET_*` ของรายการนั้น. การอ่านสะดุดชั่วคราวเก็บงานเดิมเป็น `PENDING` พร้อมเวลาลองใหม่. ใช้ผลกระทบยอดเฉพาะรายการก่อนคืนงานเข้าคิว.

UAT ใช้ชีตและ D1 จำลองที่มีแถวคีย์ตรง แถวว่าง และแถวที่ชี้ผิด. อ่านผลหลังซิงก์ว่าเขียนเฉพาะสองกรณีแรก แถวชี้ผิดคงค่าก่อนส่ง งานนั้นเข้า `REVIEW` และงานของคีย์อื่นยังเดินต่อ. หากย้อน release ให้ใช้ Worker รุ่นก่อนตาม Production Change และเก็บหลักฐานงานที่พักไว้เพื่อกระทบยอดก่อนคืนงาน. หากย้อนการซ่อมข้อมูล ให้ใช้ค่าก่อนแก้เฉพาะแถวและตัวชี้ในขอบเขตที่อนุมัติแล้วอ่านผลกลับ.

## Expense document review และ recovery

- เจ้าของพิมพ์ `รายการค้าง` ใน LINE ส่วนตัวเพื่อดู Online Order ที่ค้าง แยกเหตุผลยอด/วันชำระ/สถานะ/ตัวตนคำสั่งซื้อ/อาจซ้ำ พร้อมอายุรายการค้าง ไม่ส่งรูปซ้ำเพื่อหวังให้ระบบยกระดับเอง
- `GET /admin/expenses/review-summary` ใช้ admin authorization เดิมและคืนเฉพาะจำนวนรวม จำนวนที่เติมข้อมูลได้/ต้องตรวจแยก อายุค้างสูงสุด และจำนวนต่อ reason code รวมสถิติการอ่านซ้ำ/สถานะ AI ต่างกัน ไม่คืนข้อมูลเจ้าของ เลขเอกสาร หรือ R2 key เหตุผลหนึ่งรายการอาจมีหลายข้อ จึงห้ามรวม reason counts เป็นจำนวนเอกสาร
- เมื่อจำนวนค้างหรืออายุสูงขึ้น ให้ดู reason ที่เพิ่มก่อน: `AMOUNT_*` ตรวจยอดหลังส่วนลด, `PAYMENT_*` ให้เจ้าของยืนยันจากการชำระจริง, `ORDER_*`/`MULTIPLE_SELLERS`/`EVIDENCE_INCOMPLETE` ตรวจเอกสารแยก, `POSSIBLE_DUPLICATE` เทียบ Expense เดิม ห้ามข้ามการป้องกันซ้ำ; ดู [runbook และ rollout](23_OWNER_ONLINE_ORDER_REVIEW_TH.md)

- Receipt/Tax Invoice/Online Order ที่เป็น `WAITING_CONFIRM` แสดงเฉพาะ field ที่ยังค้างจริงบน Flex (payment, รายการ, หมวดหมู่, วันที่) และ Worker เป็นผู้บังคับ validation ก่อนบันทึกเสมอ
- หาก `รายการ` ค้าง ผู้ใช้กดรับข้อความเดิมหรือกดพิมพ์แก้ได้; `expense_pending_edits` เก็บ pending edit ต่อ LINE account เพียงหนึ่งรายการ อายุ 15 นาที และข้อความถัดไปอัปเดตได้เฉพาะ draft ที่ยัง `WAITING_CONFIRM` เท่านั้น
- Delivery Order เดี่ยวและเอกสารที่ยอด/วันที่จ่ายไม่ครบเป็น `WAITING_REVIEW`; ห้ามสร้างยอดเองจากราคา list หรือ expected delivery
- เมื่อ Receipt/Tax Invoice ถูกยืนยัน `รายวัน` จะลงหนึ่งแถว summary จาก final paid เสมอ. ตรวจ `V52_EXPENSE_RAW` ว่ามีหนึ่ง summary row และตรวจ `รายละเอียดการซื้อ` ว่ามีหนึ่งแถวต่อ item ที่อยู่ใน D1. Adjustment ระดับเอกสารไม่ถูกแจกเดาให้สินค้า.
- หากเดือนใน `รายวัน` เต็ม ระบบขยาย row ก่อน `รวม` อัตโนมัติแบบ formula-safe. ถ้า Sheets ตอบ error ให้ปล่อย sync job retry; ห้ามแทรกแถวหรือย้าย total ด้วยมือระหว่าง job กำลัง retry
- ตรวจ D1 `expense_events`, `expense_documents`, `expense_document_items`, `expense_document_cases`, `expense_document_links` และ `expense_audit_log` ก่อน reconcile เสมอ. Detail mapping ใช้ `Expense_ID|Item_ID` จึงเขียนซ้ำไม่ได้. Undo/CANCELLED อัปเดตเฉพาะ detail row ของ Expense เป็น CANCELLED แต่คงหลักฐานและ audit ไว้
- รายการเก่าจะไม่ถูกแปลงอัตโนมัติ. หากตรวจสอบ Expense ที่ระบุชัด ให้ใช้ `POST /admin/reconcile-expense-items` พร้อม `{"expenseId":"<id>"}` เพื่อทำให้ `รายวัน` เหลือ summary หนึ่งแถวและเขียน detail ledger จาก D1 เท่านั้น; ไม่เรียก OCR/Vision และไม่สร้าง Expense ใหม่. ตรวจ mapping, สูตรรายเดือน และ `V52_EXPENSE_RAW` หลังทำทุกครั้ง.

## LINE Reply และ Push quota

ผลจาก event พนักงาน ทั้ง Attendance, Expense และ postback ใช้ Reply API กับ `replyToken` ของ event เดิมเป็นหลัก จึงไม่ถูกนับในโควตาข้อความ Push รายเดือน และไม่ตั้งใจหน่วงคำตอบปกติไป Queue เมื่อ reply token ยังใช้ได้

หากไม่มี reply token หรือ Reply API ตอบล้มเหลว ระบบจะสร้าง `LINE_NOTIFICATION` Push fallback แบบ deterministic/durable โดยไม่ย้อนกลับไปรัน Vision, Commit Attendance, Payroll หรือ Sheets อีก การ retry notification จึงไม่สร้าง Punch หรือ Expense ซ้ำ

Cron จะกู้ outbox ที่ค้างจาก Queue enqueue ล้มเหลวแบบ atomic และใช้ retry key เดิม การกู้นี้ส่งเฉพาะ payload ผลลัพธ์เดิม ไม่ replay LINE event หรือธุรกรรม ส่วน outbox ที่เป็น `LINE_PUSH_QUOTA_EXHAUSTED` จะไม่ถูก Cron กู้ซ้ำทุก 5 นาที

หาก Push ตอบ 429 เพราะโควตารายเดือนหมด ระบบจัดประเภทเป็น `LINE_PUSH_QUOTA_EXHAUSTED`, เก็บ failed job/metric ให้ตรวจได้ และหยุด retry ถี่ เพราะเงื่อนไขนี้ไม่ฟื้นจนกว่าโควตาจะกลับมา ส่วน 429 แบบ rate limit ชั่วคราวยังใช้ bounded backoff ตามเดิม

ตรวจ `/admin/status` หรือ `/admin/readiness` เพื่อดู target limit, consumption และสถานะ Push การหมดโควตา Push แสดง `DEGRADED/EXHAUSTED` แต่ไม่ทำให้ readiness ล้ม หาก LINE authentication และ Reply capability ยังผ่าน

`POST /admin/attendance/notification-smoke` เป็นการทดสอบ Push fallback เท่านั้น และจำกัดกับ `OWN001` (Eak) ไม่ใช่หลักฐานว่า Reply API ทำงาน การยืนยัน Reply path ต้องใช้ event inbound ปัจจุบันที่มี reply token และตรวจว่าไม่มี Push fallback job ถูกสร้างเมื่อ Reply สำเร็จ

Flex ที่ผู้ใช้ต้องกด `Save` หรือ `Cancel` เพื่อให้ Workflow เดินต่อยังเป็น actionable notification แบบ strict หากส่งไม่สำเร็จ Queue จะ retry และกรณีสลิปเดิมมี `WAITING_CONFIRM` อยู่แล้ว ระบบจะส่งการ์ดเดิมซ้ำแทนการสร้าง Expense ซ้ำหรือปฏิเสธว่าเป็นสลิปซ้ำ

ตรวจ D1 ก่อนเสมอว่าธุรกรรมถูกสร้างหรือไม่ ห้าม replay Event โดยเดา ส่วน LINE operation ที่จำเป็นต่อการทำงาน เช่น ดาวน์โหลดรูปหลักฐานและ Owner DLQ alert ยังคงถือว่าเป็น error และเข้าสู่ retry ตามปกติ

## แก้เวลาเข้า–ออก

```bash
curl -X POST 'https://<worker>/admin/attendance/correct' \
  -H 'Authorization: Bearer <ADMIN_TOKEN>' \
  -H 'Content-Type: application/json' \
  -d '{"employeeId":"EMP001","workDate":"2026-07-20","timeIn":"04:05","timeOut":"16:00","reason":"ตรวจจากรูปหลักฐานแล้ว"}'
```

การแก้ไขจะคำนวณ Daily/Weekly ใหม่, sync Durable Object และบันทึก `admin_audit`

## Rollback

เปลี่ยน LINE Webhook กลับ URL เดิม ห้ามลบ D1/R2 และ export `failed_jobs`, `inbound_events`, `admin_audit` ก่อนแก้ระบบ
