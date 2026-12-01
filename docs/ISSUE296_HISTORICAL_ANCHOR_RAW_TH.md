# เติม RAW ของรายการ DAILY ย้อนหลังวันที่ 21 พฤศจิกายน 2569

[Issue #296](https://github.com/Eak-dev/malipang-shop/issues/296) มีรายการยืนยันรุ่น 1 ที่ DAILY ผ่านการบันทึกผลย้อนหลังแล้ว หลักฐานรอบเดิมใช้สถานะงาน `REVIEW / STABLE_SYNC_REVIEW` ครั้งที่ 1 และ failed job `OPEN / STABLE_JOB_HOLD_UNCERTAIN` พร้อมเวลาที่ตรงกับ audit ส่งต่อ เมื่อยังไม่มี RAW และไม่มี DETAIL ที่ต้องเขียน ให้เติมเฉพาะ RAW ผ่านตัวดำเนินการนี้ รายงานรวมและ `97_EXPENSE_CLEAN` คำนวณจากแถว RAW ที่อ่านกลับได้

ขอบเขตมีหนึ่งแถวในแท็บ RAW ต่อเนื่อง ป้ายพักแก้ไข ใบรับ และหลักฐาน projection ใน D1 ความเสี่ยงสูง ระดับ L4 สำหรับการกู้ projection ย้อนหลังใน Production งานเดิม ธุรกรรม รุ่นข้อมูล failed job และ audit ส่งต่อคงอยู่ตามเดิม ไม่ส่งงานเข้าคิว ไม่สร้าง recovery epoch และไม่ใช้คำสั่ง reconcile แบบกว้าง งานพัฒนาทดสอบใช้ release schema ถึง `0068` การใช้งานจริงต้องอ้างผลตรวจ Production และคำอนุมัติของรอบนั้น

## ขอบเขตที่อนุมัติ

- ตรวจ [แผนผังหน้า 3, 5 และ 6](system-flow/system-map.html) และ [ลำดับที่ 7](system-flow/serial-sequence.md#7-กู้-daily-ย้อนหลังแล้วจอง-b-หนึ่งรายการ) ควบคู่กับ [การบันทึก DAILY ย้อนหลัง](ISSUE296_EXACT_HELD_DAILY_TH.md#การบันทึกผลย้อนหลังใน-d1) การส่งต่อเดิมจบก่อนเริ่มเติม RAW
- ใช้ [ตัวเลือกข้อมูลจาก D1](../src/admin/historical-anchor-raw-state.ts) บนสำเนาส่วนตัวที่ตรวจความถูกต้องแล้ว เลือกเพียง workbook ที่อนุมัติและต้องได้หนึ่งรายการ ตรวจ audit DAILY, preimage, งานและ failed job เดิม รวมทั้ง marker ของ DAILY และ fingerprint จาก audit ส่งต่อ ห้ามบันทึกข้อมูลแถวหรือรหัสรายการจากสำเนาใน log สาธารณะ
- ผูกสิทธิ์ RAW กับ SHA-256 ของ JSON UTF-8 แบบ compact ตามลำดับ `["issue296-historical-anchor-raw-v1", workbook, historicalDailyAuditId, expenseId, originalDailyFailedFingerprint, originalDailyReceiptDigest, originalDailySettlementDigest, dailyPreimageDigest]` ใส่ digest ที่ตรวจแล้วเป็น binding `ISSUE296_HISTORICAL_ANCHOR_RAW_SHA256` ใน Worker ชั่วคราวที่อนุมัติ และเป็น secret `MALIPANG_HISTORICAL_ANCHOR_RAW_PIN` ใน Environment `production` เงื่อนไขใช้วันที่ธุรกรรมเดิมจึงครอบคลุมรอบทำงานที่ข้ามเที่ยงคืน
- เปิด recovery gate, phase 1, pacing, preimage, redrive hold, continuous DAILY และ Sheets sync พร้อมปิด monthly report operator, normal expense recovery, pilot, publication และ notice handoff ระหว่างรอบ ต้องไม่มี claim, epoch ทำงาน, งาน PROCESSING หรือ intent อื่นที่ยังค้าง สิทธิ์รับงานย้อนหลังที่ตรึงชุดไว้สามารถคงค่าได้ตามโปรไฟล์ที่อนุมัติ ดำเนินการทีละรอบใน Environment เดียวกัน
- ใช้ release workflow ปล่อยโค้ดและ binding เฉพาะรายการในโปรไฟล์คิวปกติหลังตรวจ diff และสำรองข้อมูล จากนั้นเปิดและตรวจโปรไฟล์ชั่วคราวแบบเดียวกับการรับงานย้อนหลัง #391 โปรไฟล์เปลี่ยน `HISTORICAL_EXPENSE_RECOVERY_SHA256`, `MONTHLY_REPORT_OPERATOR_ENABLED` และ `STABLE_RECOVERY_GATE_ENABLED` เมื่อจบรอบใช้ release record คืน Worker โปรไฟล์ปกติของ SHA เดียวกัน [ขั้นตอนเปิดโปรไฟล์](ISSUE296_NORMAL_QUEUE_PILOT_TH.md#คืนคิวค่าใช้จ่ายที่พักก่อนเปลี่ยนแท็บ)
- ใช้ [workflow เฉพาะรายการ](../.github/workflows/prod-historical-anchor-raw.yml) ผ่าน Environment `production` บน canonical `main` ใส่ SHA เต็มและ SHA-256 ของ Worker ที่รับทราฟฟิก 100% ใช้ข้อความ `OWNER APPROVES HISTORICAL ANCHOR RAW <action> <sha7>` และยืนยันว่ากันผู้เขียนอื่นแล้ว คำขอก่อนหน้าสิ้นสุด และเจ้าของเฝ้าดูตลอดรอบ ขั้นเขียนใช้ backup/restore จาก SHA เดียวกัน ผ่านการตรวจ checksum และอายุไม่เกินหนึ่งชั่วโมง ตัวรันเว้น 75 วินาทีก่อนขั้นที่อ่านหรือเขียนชีต และตรวจรุ่นกับอายุ backup อีกครั้งก่อนส่ง

## ตรวจและเติมแถว

| คำสั่ง | ผลที่ต้องตรวจ |
| --- | --- |
| `PROBE` | `READY` และ `proof_sha256` เมื่อ DAILY ตรง source, marker และ preimage เดิม พบ DAILY หนึ่งครั้ง RAW เก่าและใหม่, RAW รวม, DETAIL และ clean สำหรับคีย์นี้ว่าง และมีช่อง RAW ตามแบบที่ระบบเขียนได้ |
| `MIRROR` | ใช้ proof จาก PROBE เดิม ตัวดำเนินการตรวจซ้ำ จอง workbook และ pacing ตั้งป้ายพักและตรวจเงื่อนไขซ้ำ จากนั้นจอง marker, journal และใบรับการส่ง RAW ใน D1 batch เดียวในจุดสุดท้ายก่อนส่ง RAW แบบเปลี่ยน marker ตรงเซลล์หนึ่งครั้ง `RAW_SENT` แสดงว่า Google ตอบรับคำขอ |
| `VERIFY` | ใช้ proof เดิมและ backup ที่ยังผ่านเกณฑ์ ตรวจกริดและค่าจริงว่ามี DAILY หนึ่ง, RAW หนึ่ง, RAW รวมหนึ่ง, clean ที่มาจาก RAW หนึ่ง และ DETAIL ศูนย์ เทียบเต็มแถวกับ marker, source และ digest ที่จองไว้ บันทึก preimage และใบรับ ตั้งป้ายพร้อมแก้ไขและอ่านผลกลับก่อนปล่อย claim |
| `INSPECT` | อ่านลำดับใบรับใน D1 ด้วย proof เดิมเพื่อดู `NOT_STARTED`, `RESERVED`, `PAUSE_DISPATCHED`, `DISPATCHED`, `RAW_VERIFIED`, `ABORTING`, `NOTICE_DISPATCHED`, `ABORTED` หรือ `VERIFIED` โดยไม่แก้ข้อมูล |

บนเทสต์ที่ใช้ Google client จริง `MIRROR` ใช้ 35 คำขอรวม OAuth เมื่อเริ่มโดยไม่มี token และ `VERIFY` ใช้ 16 คำขอเมื่อมี token หรือ 17 เมื่อขอ token ใหม่ แต่ละคำสั่งจำกัดคำขอ Google ด้วยงบ 40 รายการ เทสต์นับ statement ของ D1 ได้ไม่เกิน 43 สำหรับ MIRROR และ 34 สำหรับ VERIFY

เมื่อได้ `VERIFIED` ตรวจนับซ้ำว่า RAW และ clean ไม่มีแถวซ้ำ, รายงาน DAILY/DETAIL คงตามหลักฐานเดิม, งานและ failed job ยังเป็นรายการเดิม และไม่มี claim ของรอบนี้ค้าง ใบรับใหม่ใช้ prefix `issue296:historical-daily:` เพื่อรับการคุ้มครองการแก้ ลบ และแทนที่จาก trigger เดิม ผลและเวลาที่เผยแพร่ใช้จำนวนรวมกับรหัสรัน

## เมื่อผลคลุมเครือและการย้อนกลับ

หากคำตอบของ MIRROR หรือ VERIFY หาย ตัวรันอ่าน `INSPECT` ของ proof เดิมได้ครั้งเดียว การพบ `DISPATCHED` ให้ใช้ VERIFY เพื่อตรวจผลจริง RAW ที่ไม่มีหลักฐานยืนยันคง claim และ journal ไว้ การพบ `NOTICE_DISPATCHED` ใช้ VERIFY อ่านป้ายผลลัพธ์ที่ตรึงไว้แล้ว ทั้งสองกรณีไม่มีการส่ง RAW ซ้ำ

หากพบ `RESERVED` หรือ `PAUSE_DISPATCHED` และไม่มีใบรับ `DISPATCHED` ให้ตรวจผ่าน VERIFY หลังยืนยันว่าคำขอก่อนหน้าสิ้นสุด เมื่อ claim อยู่ REVIEW หรือครบสี่นาทีจากการจอง Worker บันทึก `ABORTING` เพื่อปิดสิทธิ์ส่ง RAW ก่อนเริ่มกระทบยอด เมื่อมีใบรับส่งป้ายพักและยังอ่านเจอป้ายเดิม ให้รออย่างน้อยสี่นาทีจากเวลาที่บันทึกการส่งก่อนปล่อย claim หากพบ postimage ของป้ายพักที่ตรึงไว้ ให้คืนป้ายพร้อมแก้ไขหนึ่งครั้งแล้วอ่านกลับก่อนปล่อย claim ผล `ABORTED` หมายถึงยุติรอบนี้และยังไม่ได้เติม RAW หากป้ายตรงไม่ได้ ให้คง claim เพื่อเจ้าของตรวจต่อ

หาก `RAW_VERIFIED` แล้วแต่การอ่านก่อนส่งป้ายพร้อมแก้ไขล้มเหลว ให้ใช้ VERIFY ต่อได้เมื่อยังไม่มี `NOTICE_DISPATCHED` เมื่อมีใบรับแล้วให้ตรวจ postimage ที่ตรึงไว้เท่านั้น

ก่อนมี `RESERVED` หรือหลังได้ `VERIFIED` หรือ `ABORTED` จึงพิจารณาย้อน Worker ไปยังรุ่นในบันทึก release และตรวจค่าคืน ระหว่างรอผลให้คงรุ่นเดิมและการกันผู้เขียนจนกระทบยอดได้พร้อมเจ้าของ การย้อน Worker ไม่ย้อนธุรกรรมหรือแถวรายงานที่เกิดแล้ว

เทสต์ในเครื่องใช้ `MALIPANG_TEST_SCHEMA=release node --test tests/historical-anchor-raw.test.mjs tests/prod-historical-anchor-raw.test.mjs` หลัง `npm run build:test` ครอบคลุมสิทธิ์, หลักฐานเปลี่ยน, คู่แข่ง, คำตอบหายและการตรวจผลซ้ำ
