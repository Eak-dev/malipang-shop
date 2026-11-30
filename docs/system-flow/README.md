# แผนผังระบบ MaliPang

ทุก Issue และงานใหม่ให้อ่านภาพรวมและส่วนที่เกี่ยวข้องก่อนเริ่มวิเคราะห์ วางแผน หรือแก้ไข

![เส้นทางจาก LINE ผ่าน Worker และ D1 ถึงรายงาน Google Sheets](overview.svg)

[เปิดแผนผังฉบับ PDF 8 หน้า](system-map.pdf) · [ต้นฉบับรายละเอียด (HTML)](system-map.html)

| หน้า | ใช้ตอบคำถาม |
| --- | --- |
| 1 | เหตุการณ์จาก LINE ไปถึงรายงานร้านผ่านระบบใดบ้าง |
| 2 | งานพนักงาน ลงเวลา ค่าแรง ค่าใช้จ่าย และของใช้ส่วนตัว ใช้ข้อมูลอะไร |
| 3 | ค่าใช้จ่ายเข้าคิว ตรวจผล และกู้การจอง DAILY ที่หยุดก่อนส่งอย่างไร |
| 4 | ล็อกเดิมขวางงานใด และตัวเลขที่ตรวจได้ ณ เวลานั้นหมายถึงอะไร |
| 5 | ตรวจความพร้อมก่อนบันทึก DAILY อย่างไร และส่วนใดยังอยู่ใน REVIEW |
| 6 | ติดตามงานทดลองหนึ่งรายการและตรวจหลักฐานก่อนขยายคิวอย่างไร |
| 7 | ใช้ไฟล์โค้ดและหลักฐานใดตรวจพฤติกรรมแต่ละส่วน |
| 8 | ร่าง #348: ผนึกรอบ พัก B, mock handoff C และผลสี่หมวดภายใต้ gate |

หน้า 3 และ [sequence 9](serial-sequence.md#9-พัก-undo-ก่อนถือสิทธิ์เขียนไฟล์) แสดงจุดตรวจ Undo ที่ยกเลิกก่อน continuous cutover เมื่อเข้าเกณฑ์ Worker พักงานยืนยันและ Undo ใน D1 พร้อมกันก่อนถือ lease และ claim คิวของรายการอื่นยังเดินตามกติกาปกติ

หน้า 3 และ [sequence 10](serial-sequence.md#10-กู้-claim-ของ-undo-ก่อน-continuous-cutover) แสดงการกู้ claim ที่ค้างก่อนตัวแก้ออก โดยยืนยัน D1 และชีต จองป้ายครั้งเดียว อ่านตราที่ตรงกัน แล้วบันทึกการพักงานรุ่น 1 และปิด claim ใน D1 batch เดียว เมื่อผลไม่ชัดให้ตรวจหลักฐานเดิมผ่าน `INSPECT` ก่อนคืนโปรไฟล์คิวปกติ. [ขั้นปฏิบัติ #296](../ISSUE296_NORMAL_QUEUE_PILOT_TH.md#กู้-claim-ของ-undo-ก่อน-continuous-cutover-หนึ่งรายการ)

หน้า 3 แสดงการกู้ DAILY ที่หยุดก่อนส่งของ #296 ตรวจกริดเดิมและแถวข้างเคียง → ส่งด้วย marker เดิมครั้งเดียว → อ่านแถวและป้ายกลับ → ปล่อย claim พร้อมคืนงานเดิมเข้าคิว หากผลไม่ชัดให้ตรวจใบรับเดิมผ่าน `INSPECT` [ขั้นปฏิบัติ](../ISSUE296_PRE_DISPATCH_DAILY_RECOVERY_TH.md)

หน้า 3 แสดงจุดตรวจของงานยืนยันที่พักก่อนเปลี่ยนแท็บ `PROBE` ตรวจ D1 และชีต `ADMIT` บันทึกการรับงานเดิมเป็น `PENDING` เมื่อผลไม่ชัดให้ตรวจ `INSPECT` ด้วยหลักฐานเดิม หลังคืนโปรไฟล์ปกติ Worker ตรวจรายงานก่อนเขียนและส่งงานผ่าน DAILY, RAW, DETAIL และ FINAL [ขั้นปฏิบัติ #296](../ISSUE296_NORMAL_QUEUE_PILOT_TH.md#คืนคิวค่าใช้จ่ายที่พักก่อนเปลี่ยนแท็บ)

หน้า 2 แสดงการกรอกข้อมูลสลิปใน local test #348 ดู [ขั้นตอน Bank Slip](../07_ARCHITECTURE_AND_OPERATING_MODEL_TH.md#53-bank-slip) ภาพรวม SVG แสดงการตรวจสลิปและรอการยืนยัน ส่วนคิวหน้า 3 เริ่มหลังผู้ใช้ยืนยันค่าใช้จ่าย

## เมื่อส่งต่อหลายรายการหลังพักงานเดิม

สำหรับ UAT #348 เริ่ม cutover ด้วย claim และป้ายพัก B1:C1 แล้วรับรอง `VIEWS` และปรับ `DAILY_J` กับ `REPORTS` ตาม digest ของแต่ละขั้น `ACTIVATE` ตรวจสูตรที่ติดตั้งแล้วบันทึก `ACTIVE` ใน D1 ส่วน `RELEASE` ตรวจป้ายพร้อมก่อนปล่อย claim เมื่อได้ `RELEASED` จึงเปิดการบันทึกที่มาของรายการและงานคิวก่อน seed จากนั้น `DISPATCH_ORIGIN` สร้างเหตุพักของ A จากคำขอ DAILY โดยใช้ round identity เดิม เมื่อคำตอบขาดให้อ่านหลักฐานเดิมจาก D1 และให้ `OPEN` ยืนยันชุดงานหลังตรวจ A การจอง B ต้องมี canary ของสมุด UAT ที่ `VERIFIED` ซึ่งต้องเตรียมก่อน seed หลัง DAILY คืนคิว ให้ตรวจหลักฐานขั้นก่อนหน้าและพักชีตสำหรับ RAW, DETAIL หรือ FINAL ทีละขั้น ส่ง RAW และ DETAIL หนึ่งครั้งภายใต้ claim เดิม เมื่ออ่านกลับตรงจึงปล่อยป้ายและคืนคิวก่อนอ่านขั้นต่อไป FINAL อ่านทั้งสาม projection กับรายงานก่อนบันทึก digest ใน D1 แล้วตรวจป้ายพร้อมก่อนปิด job รุ่น 1 และ epoch หากขาดคำตอบให้อ่านใบรับของขั้นเดิม ขั้นส่งซ้ำจอง epoch อ่านผลรับซ้ำใน D1 แล้วตรวจรายงานสด ก่อนบันทึก Undo กับใบรับ audit, job, revision และ epoch รุ่น 2 พักป้ายก่อนยกเลิก DAILY รุ่น 2 หลังตรวจป้ายพร้อมตามใบรับ FINAL จอง intent แล้วส่งยกเลิก DAILY ครั้งเดียวใต้ claim เดิม หากคำตอบขาดให้อ่านเครื่องหมายยกเลิกเดิมและเก็บหลักฐาน VERIFIED โดยคง claim ไว้ คืนป้าย B1:C1 หลังตรวจคู่ค่าเดิมและอ่านกลับตรงทั้งสองเซลล์ จึงคืนคิวและปล่อย claim ของ DAILY ใบรับอ่านต่อได้หลังเริ่ม RAW ขั้น RAW และ DETAIL จอง send intent พร้อม journal ส่งหนึ่งครั้ง อ่าน carrier และตรวจป้ายพร้อมก่อนคืนคิวให้ FINAL เมื่อมีหลักฐานครบ `RESERVE_B` อ่านแถว A และสลับ claim ใน D1 เมื่อคำตอบหายให้กู้ใบรับการจองจาก audit ของรอบเดิม [เริ่ม cutover](../ISSUE348_ACCEPTANCE_AUDIT_TH.md#เริ่ม-cutover-และเก็บ-claim-ใน-d1-uat) · [รับรอง VIEWS](../ISSUE348_ACCEPTANCE_AUDIT_TH.md#รับรอง-raw-detail-และ-views-ใน-d1-uat) · [ปรับสูตรรายงาน](../ISSUE348_ACCEPTANCE_AUDIT_TH.md#ปรับสูตร-daily_j-และ-reports-ในชีต-uat) · [บันทึก ACTIVE และปล่อย claim](../ISSUE348_ACCEPTANCE_AUDIT_TH.md#เปิดใช้รายวันต่อเนื่องและปล่อย-claim-ใน-uat) · [เตรียมรายการและงานคิว](../ISSUE348_ACCEPTANCE_AUDIT_TH.md#เตรียมค่าใช้จ่ายและงานคิวของ-fixture-ใน-d1-uat) · [สร้างเหตุพักและตรวจหลักฐาน A](../ISSUE348_ACCEPTANCE_AUDIT_TH.md#ตรวจและบันทึกหลักฐานของ-a-สำหรับ-uat) · [เปิดรอบ](../ISSUE348_ACCEPTANCE_AUDIT_TH.md#เปิดรอบ-uat-จากหลักฐานของ-a) · [เตรียม canary](../ISSUE348_ACCEPTANCE_AUDIT_TH.md#เตรียม-canary-บน-d1-uat) · [พักชีตก่อนส่ง canary](../ISSUE348_ACCEPTANCE_AUDIT_TH.md#พักชีตก่อนส่ง-daily-ของ-canary) · [ส่ง DAILY ของ canary](../ISSUE348_ACCEPTANCE_AUDIT_TH.md#ส่ง-daily-ของ-canary-ภายใต้-claim-เดิม) · [พิสูจน์ผล DAILY ของ canary](../ISSUE348_ACCEPTANCE_AUDIT_TH.md#พิสูจน์ผล-daily-ของ-canary-จากชีต) · [ปล่อยป้ายและคืนคิว](../ISSUE348_ACCEPTANCE_AUDIT_TH.md#ปล่อยป้ายและคืนคิวหลัง-daily-ของ-canary) · [พักชีตสำหรับขั้นถัดไป](../ISSUE348_ACCEPTANCE_AUDIT_TH.md#พักชีตสำหรับ-projection-ถัดไปของ-canary) · [ส่ง RAW และ DETAIL](../ISSUE348_ACCEPTANCE_AUDIT_TH.md#ส่ง-raw-และ-detail-ของ-canary-ภายใต้-claim-เดิม) · [ปล่อยป้ายหลัง RAW และ DETAIL](../ISSUE348_ACCEPTANCE_AUDIT_TH.md#ปล่อยป้ายหลัง-raw-และ-detail) · [ตรวจ FINAL จากชีต](../ISSUE348_ACCEPTANCE_AUDIT_TH.md#ตรวจ-final-ของ-canary-จากชีต) · [ปิด FINAL และคืนป้าย](../ISSUE348_ACCEPTANCE_AUDIT_TH.md#ปิด-final-ของ-canary-และคืนป้าย) · [จอง B](../ISSUE348_ACCEPTANCE_AUDIT_TH.md#จอง-b-จากรอบ-uat-ที่เปิดแล้ว)

คนรับช่วงให้อ่าน [Sequence diagram พร้อมจุดตรวจเมื่อหยุด](serial-sequence.md) เพื่อดูว่าใครเรียกใคร และต้องพบหลักฐานใดก่อนจองรายการถัดไป

หน้า 5–6 แสดงการตรวจงานเดิมและการทดลองหนึ่งรายการ หลังรับหลักฐาน FULL_READBACK ของ B ให้ดู [ภาพการจองงานถัดไป](serial-expense.svg) หรือ [ฉบับ PDF](serial-expense.pdf) ควบคู่กับ [ขั้นตอนและเงื่อนไข RUN_SERIAL](../ISSUE296_NORMAL_QUEUE_PILOT_TH.md#run_serial) หากคำตอบหายจะตรวจประวัติการจองก่อนดำเนินการต่อ

หน้า 5–6 และ [sequence 7](serial-sequence.md#7-กู้-daily-ย้อนหลังแล้วจอง-b-หนึ่งรายการ) ระบุการกู้เฉพาะเหตุ #296. หลัง PROBE สดตอบ `MATCHED` ตัวรันรอ 65 วินาที แล้วตรวจ canonical `main`, Worker ที่รับทราฟฟิกทั้งหมด และอายุ backup/restore ซ้ำก่อนส่ง `SETTLE_HISTORICAL` หนึ่งครั้ง. Worker ตรวจหลักฐานเต็มอีกครั้งก่อนเขียน D1 และตัวรันอ่าน `INSPECT_HISTORICAL` แม้คำตอบหาย. [ขั้นปฏิบัติ](../ISSUE296_EXACT_HELD_DAILY_TH.md#การบันทึกผลย้อนหลังใน-d1)

ก่อนจอง B ต้องยืนยัน A เป็น `VERIFIED` พร้อม preimage และ audit ที่ตรงใบรับ และตรวจว่า claim A ยังอยู่ใน REVIEW. เปิด profile pilot ด้วยการเปลี่ยนสอง flag ตามที่อนุมัติ แล้วส่งต่อหนึ่งรายการ. เมื่อ B ปิดงาน ให้ใช้ `FULL_READBACK` บน Worker รุ่นเดียวกันอ่าน DAILY, RAW และ DETAIL เทียบ D1. ผล `PILOT_HISTORICAL_PROJECTIONS_MATCHED` เป็นหลักฐานก่อนผู้ดูแลอนุมัติขยายคิว. ก่อนจองสามารถย้อน Worker ได้ตามบันทึก release หากจองแล้วให้คงรุ่นที่อนุมัติและอ่านหลักฐานเดิมเพื่อกระทบยอด. [ขั้นส่งต่องานแรก](../ISSUE296_NORMAL_QUEUE_PILOT_TH.md#ส่งต่องานแรกจากหลักฐานย้อนหลัง)

หน้า 5 และ sequence 7 แสดง `CHECK_HISTORICAL_SETTLEMENT` สำหรับการอ่านก่อนเปิดสิทธิ์บันทึก ตรวจกริดและเงื่อนไข D1 แล้วจบที่ `READY_BEFORE_BATCH` หรือ `HELD` โดยไม่เขียน D1 หรือ Sheets. [ขั้นตอนตรวจ](../ISSUE296_EXACT_HELD_DAILY_TH.md#ตรวจความพร้อมก่อน-batch-แบบอ่านอย่างเดียว)

นอก round-mode `RUN_SERIAL` ยอมรับรหัสงานจาก D1 สองรูปแบบคือ UUID และ `sync_<uuid>` โดยคงรหัสเต็มในชุดที่เลือก เงื่อนไขจอง และ audit. การเปลี่ยนนี้ใช้ schema release เดิม. รัน Production `46227907499` หยุดก่อนจองผู้สืบทอด จากงานเข้าเกณฑ์ 39 รายการ งานลำดับ 36 ที่สร้างตอน CONFIRM ใช้ `sync_<uuid>` ส่วนงานที่เหลือใช้ UUID. [ผลรัน](https://github.com/Eak-dev/malipang-shop/actions/runs/46227907499)

การรับช่วงข้ามรุ่นใช้เฉพาะ B แรกที่จบแล้วจากการส่งต่อย้อนหลัง. Worker รุ่นเดิมตรวจ audit A และเทียบ B ครบสาม projection ขณะไฟล์ว่างจากงานที่กำลังทำและยังไม่มีลูก. ผ่าน Preflight และ backup/restore ของ SHA เดียวกันก่อน deploy โดยคง flag ของ pilot และเพิ่ม pin `HISTORICAL_SERIAL_ROOT_WORKER_VERSION`. Worker รุ่นใหม่ต้องตรวจ B และหลักฐานการจองเดิมซ้ำด้วยสิทธิ์ปัจจุบันก่อนจองลูกหนึ่งรายการใน D1. จากจุดนั้นสายงานผูกกับรุ่นใหม่. หากคำตอบไม่ชัดให้พักและอ่าน audit เดิม การย้อนกลับไป Worker รุ่น pilot เดิมทำได้ก่อนจองลูกเท่านั้น. [ขั้นตอน RUN_SERIAL](../ISSUE296_NORMAL_QUEUE_PILOT_TH.md#run_serial)

หน้า 6 และ [sequence 8](serial-sequence.md#8-กู้เฉพาะ-raw-ของงานที่พัก) แสดงการกู้ RAW ของงานเดียว. เมื่อ stamp และ identity ยังว่างหลัง HTTP 429 ให้ PROBE และ RESUME ตรวจป้ายเดิมที่ B1:C1 เทียบกรอบ 0–5 วินาทีของ claim กับ operation ใน D1. RESUME หลังรอ 65 วินาทีบันทึกหลักฐานป้ายใน CAS ก่อนเขียน RAW ครั้งเดียว. เมื่อ INSPECT ยืนยัน FINAL และ audit เดิม ให้คืน Worker รุ่น bridge ใช้ FINISH_PILOT ยืนยันงานที่ 40 แล้วคืนโปรไฟล์ปกติ. การกู้เฉพาะงานเกิดที่ทางผู้ดูแล จึงใช้ภาพรวม SVG เดิม. [ขั้นตอนกู้ RAW](../ISSUE296_NORMAL_QUEUE_PILOT_TH.md#กู้เฉพาะ-raw-ของงานที่พัก)

`CHECK_HISTORICAL_SETTLEMENT_PAIRED` ใน workflow ส่ง `PROBE` ก่อน เมื่อได้ `MATCHED` ตรงใบรับและรุ่น Worker ที่ตรึงไว้จึงตรวจรุ่นซ้ำและส่งคำสั่ง `CHECK_HISTORICAL_SETTLEMENT` หนึ่งครั้งทันที. ทั้งสองโหมดใช้เมื่อปิด SETTLE. หากการอ่านยืนยันช่วงท้ายจบที่ `HELD` ตัวรันรายงานเฉพาะขั้นย่อยและเหตุผลที่อยู่ในรายการอนุญาต.

รันตรวจแบบคู่ `46224188833` บนโค้ด `29448ec` พบ HTTP 409 ที่ `FINAL_LEGACY_COVERAGE` โดยมีเหตุ `SHEETS_HTTP_429`. หลักฐานนี้มาจากการอ่านยืนยันกริดเดิมซ้ำ. [รันตรวจ](https://github.com/Eak-dev/malipang-shop/actions/runs/46224188833)

หน้า 5 และ sequence 7 แสดงการซ้อม SQL ของ Worker บน SQLite ที่ restore จาก R2 ส่วนตัว. ตัวรันตรวจผลแล้ว rollback และลบสำเนาชั่วคราว. ผล `VERIFIED_ON_COPY` ใช้อ้างเฉพาะ snapshot ที่ตรวจ. เส้นทางงานจริงในภาพรวม SVG คงเดิม. [ขั้นตอนซ้อม batch](../ISSUE296_EXACT_HELD_DAILY_TH.md#ซ้อม-batch-บนสำเนาแยก)

การเปิด Worker ก่อน SETTLE ใช้โหมด `historical_daily_settlement` ซึ่งตรวจ SHA, Worker รุ่นเดิม, backup, ledger, claim และค่าที่เปลี่ยนได้ก่อน deploy. ขั้นเปิดนี้ไม่ส่งคำสั่งให้ D1 บันทึกผลย้อนหลัง. [ขั้นเปิด Worker](../ISSUE296_EXACT_HELD_DAILY_TH.md#เปิดสิทธิ์บน-worker-สำหรับเหตุเดียว)

round-mode ทดลองต้องมี identity store เฉพาะเครื่องบันทึก roundId ก่อน SETTLE/OPEN; marker เดิมหรืออ่านไม่ชัดให้หยุด ไม่สร้างรอบใหม่แม้ LIST_OPEN ว่าง. เมื่อ restart พบ OPEN ให้ RECONCILE; ถ้ารอบ CLOSED ใช้ READ_ROUND อ่านผลเดิม. CLI/workflow ปกติไม่มี store และ fail closed.

ส่วน B/C ในหน้า 8 และ sequence 6 แสดงร่างทดสอบ #348 หลังพัก B ถ้าหลักฐานขัดกันก่อนเซ็น context เป็น null และงดจอง ถ้าขัดกันหลังเซ็นก่อนส่ง batch ให้คืน HELD หากพบใน batch จะ rollback โดยคง claim เดิม เมื่อได้ UNCERTAIN ให้หยุดจอง ตรวจหลักฐานเดิม และห้ามส่งซ้ำ ส่วน oracle/fence เป็นแบบจำลอง ตัวกั้นยังทำงาน และการอ่านข้ามเดือนหรือรุ่นให้ได้เฉพาะหลักฐานเดิม [Acceptance audit](../ISSUE348_ACCEPTANCE_AUDIT_TH.md)

## ที่มาของข้อมูล

ตรวจเส้นทางคิวกับโค้ดบน `main` ที่ `05fd3eb` ซึ่งรวม #342 และ #343 แล้ว เมื่อรอบติดตามหมดเวลา ผู้ดูแลใช้ `FINISH_PILOT` อ่านผลของงานเดิมต่อได้ การนับว่าสำเร็จต้องตรวจทั้งสถานะงาน รอบการเขียน และค่า DAILY ที่อ่านกลับจากชีตเทียบ D1 ดู [ตัวรัน](../../scripts/prod-normal-queue-pilot.mjs) และ [ขั้นตอนคิวปกติ](../ISSUE296_NORMAL_QUEUE_PILOT_TH.md)

ตัวเลขหน้างานหน้า 4 เป็นผลตรวจย้อนหลังวันที่ 22 พฤศจิกายน 2569 เวลา 07:17 น. ตามเวลาไทย เมื่อต้องใช้สถานะ Production ปัจจุบัน ให้ตรวจแหล่งจริงและระบุเวลาตรวจใหม่

## จุดตัดสินใจที่ตรวจเทียบกับโค้ดใน #346

- **ข้อยืนยันจาก LINE** เมื่อผ่านเงื่อนไข ระบบบันทึกค่าใช้จ่ายและงานส่งชีตที่เปิดใช้ในชุดคำสั่ง D1 เดียวกัน แล้วจึงส่งข้อความเข้าคิว ดู [การยืนยัน](../../src/expense/confirm.ts) และ [ผู้ส่งข้อความหลังบันทึก](../../src/expense/service.ts)
- **งานที่มาถึงระหว่างล็อกไฟล์** ตัวกู้คิวหยุดก่อน enqueue ส่วนตัวรับข้อความที่พบไฟล์อยู่ใน REVIEW เก็บงานใน D1 และจบข้อความด้วย BLOCKED/ACK สำหรับ BUSY และ CONTINUE จึงส่งข้อความกลับเข้าคิว โดย CONTINUE หน่วง 90 วินาที ดู [การกู้คิว](../../src/db/repositories.ts), [การเลือกงาน](../../src/sheets/stable-phase1-dispatch.ts) และ [ตัวรับข้อความ](../../src/index.ts)
- **การส่งมอบงานทดลอง** HANDOVER_ONE ผ่านการตรวจแล้วจึงเปลี่ยน claim และจองหนึ่งงานใน D1 ตัวกู้คิวส่งงานเมื่อเข้าเกณฑ์ ส่วนตัวรันเริ่มติดตามทันที หากคำตอบการจองหายจะตรวจ audit ของงานนั้นก่อน การติดตามหมดเวลาจบเฉพาะรอบสังเกต ดู [การจองและสถานะ](../../src/admin/parked-expense-handover.ts), [การเทียบแถว DAILY](../../src/admin/normal-pilot-readback.ts) และ [ตัวติดตาม](../../scripts/prod-normal-queue-pilot.mjs)
- **ขอบเขตการใช้งาน** ค่า `STABLE_RECOVERY_GATE_ENABLED` ใน [config ที่ตรวจ](../../wrangler.jsonc) เป็น `false` และเส้นทางทดลองต้องเปิด `CONTINUOUS_NORMAL_QUEUE_PILOT_ENABLED` ด้วย การตรวจโค้ดครั้งนี้ไม่ได้อ่านค่า deployment หรือคิว Production ใหม่

## เมื่อ flow เปลี่ยน

ผู้ทำงานแก้ภาพรวม SVG และส่วนที่ได้รับผลใน HTML ให้ตรงกับโค้ดใน PR เดียวกัน พร้อมปรับเส้นทางสำเร็จ พัก ลองใหม่ และผลจบตามที่เปลี่ยน ส่งออก PDF จาก HTML ด้วยคำสั่งพิมพ์ของเบราว์เซอร์ เปิดการพิมพ์พื้นหลัง ปิดหัวและท้ายกระดาษ และตรวจจำนวนหน้าตรงกับสารบัญ หากแจกภาพหรือ ZIP ให้สร้างใหม่จากต้นฉบับรุ่นเดียวกัน ผู้ทบทวนเทียบแผนผังกับโค้ดและผลทดสอบก่อนปิดงาน. ภาพรวม `overview.svg` คงเดิมเพราะเส้นทางระดับ LINE → Worker → D1 → Sheets ไม่เปลี่ยน; จุดตัดสินใจของรอบอยู่ในภาพและ sequence เฉพาะทาง.
