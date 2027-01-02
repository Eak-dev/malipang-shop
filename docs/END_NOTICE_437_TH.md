# กู้ป้าย END_NOTICE หลัง DAILY ของเหตุ #437

ใช้กับ [งานกู้ #437](https://github.com/Eak-dev/malipang-shop/issues/437) ที่ขวาง [การตรวจ A](https://github.com/Eak-dev/malipang-shop/issues/431) เท่านั้น การอ่านป้ายได้ HTTP 429 อาจเกิดก่อนหรือหลัง Google รับคำขอ ถ้าหลักฐานขัดกันให้รักษาล็อกและตรวจด้วยคน ไม่มีขั้นส่งบิล ป้าย หรือข้อความคิวซ้ำ

หากพบสูตรต่างจากหลักฐาน ให้ทวน[เกณฑ์รายงานปี 2027](system-flow/README.md#สูตรรายงานปี-2027) ทั้งชุด แม้สูตรตรงทุกช่องยังต้องได้ผล PROVED จากการตรวจเหตุเดิมและผ่านเกณฑ์อื่นครบก่อนปลดล็อก

## ตรวจหลักฐานและเตรียมช่วงกู้

1. ตรวจ canonical main, SHA ของการปล่อยที่สำเร็จ, Worker เดียวรับงาน 100%, DB และสมุดที่ใช้งาน, ledger และ flags ตาม [ตัวควบคุม](../scripts/prod-issue348-origin.mjs) ตรวจคิวปกติ DLQ จำนวนงานแยกตามประเภท สถานะ PROCESSING และ lease ถ้ามีคนอื่นทำงานอยู่ให้ติดตามใบรับเดิม
2. อ่าน [เงื่อนไขงานเดียว](../src/admin/end-notice-evidence.ts) แบบ SELECT ด้วยสมุด ACTIVE เก็บเฉพาะ SHA-256 ของข้อความ identity ที่ D1 สร้างเป็น fingerprint ในหลักฐานสาธารณะ ยืนยันตรงกับเหตุที่อนุมัติ ห้ามเลือกงานใหม่ถ้าค่าเปลี่ยน
3. เรียก [workflow](../.github/workflows/prod-issue348-origin.yml) บน main ผ่าน production ด้วย END_NOTICE_INSPECT, expected_sha, expected_worker_version_sha256 และ fingerprint ระบบตรวจ claim, งาน PENDING ขั้นต่อ, DAILY VERIFIED และ preimage, พิกัดและ ID ของป้ายเดิม ค่าพร้อมที่มีงานรอตรวจและเวลาหลังป้ายพักในช่วงก่อนเข้า REVIEW ไม่ถึง 3 วินาที ตรวจเนื้อหา สูตร ยอด แถวเดิม ประวัติและการไม่มี RAW/DETAIL ของงานนี้ ทวนป้ายซ้ำและตรวจ source revision ผล PROVED ให้เก็บค่า proof สำหรับขั้นต่อไป ผลอื่นให้หยุด การตรวจนี้ไม่ใช่การยืนยัน A
4. เปิด Production Change เฉพาะเหตุ ระบุ #437 และ #348, Approved commit ตามรูปแบบของ workflow, ขอบเขตผลกระทบต่อคิวทั้งหมด การเฝ้าดู และทางหยุดงาน ผู้ปฏิบัติการหนึ่งคนเท่านั้น ผู้ดูแลต้องยืนยันช่วง export D1, หยุดผู้เขียนภายนอกและเฝ้างานจริงตลอดช่วงที่จำเป็น ตรวจผล backup ส่วนตัว checksum, restore, integrity, FK, จำนวนแถวและ smoke บน SHA เดียวกัน เหลืออายุเกิน 120 วินาทีจากอายุสูงสุดหนึ่งชั่วโมงก่อนออกสิทธิ์
5. ก่อนปล่อย ตรวจปริมาณงานจริงและสิทธิ์หยุดการระบายคิวเมื่อจำเป็น คง stable pacing และ redrive hold เปิดไว้ ห้ามใช้ retry-sync หรือเร่งคิว ตรวจคิวและ DLQ ซ้ำ บันทึกหลักฐานการกั้นผู้เขียนรอบนี้เป็น fence_sha256 คำนวณ endNoticeApproval จาก [ตัวรัน](../scripts/prod-end-notice-437.mjs) ให้เจ้าของหรือผู้ได้รับมอบหมายตาม AUTO_RELEASE บันทึกบรรทัด `Approved #437 END_NOTICE SHA-256: <digest>` ใน Change เดียวกัน ต้องผูก SHA, Worker, Change, deploy, backup, fingerprint, proof และ fence เดียวกัน
6. END_NOTICE_RELEASE ต้องใส่ข้อมูลขั้นตรวจ พร้อม production_change, deploy_run_id, backup_run_id, preimage_sha256 จาก proof, fence_sha256, owner_supervising และ external_writers_fenced ตามจริง และ `OWNER APPROVES #348 END_NOTICE_RELEASE <sha7>` ทวน inputs ทั้งหมดก่อนอนุมัติ ระบบออกสิทธิ์เฉพาะกิจไม่เกิน 120 วินาทีและไม่เกินอายุ backup ใช้ครั้งเดียว ทวนผลชีตและ D1 ใหม่ [ธุรกรรม](../src/admin/end-notice-recovery.ts) เก็บใบรับ เว้นช่วงผู้เขียนอย่างน้อย 75 วินาที ปลดเฉพาะ claim เดิม และตรวจ alert ปิดในธุรกรรมเดียว ไม่เปลี่ยนสถานะบิลหรืองาน ไม่แก้แถวในชีต ไม่มีการเปิดทางข้ามการตรวจคิวเดิม

## เมื่อคำตอบขาดหายหรือพบความผิดปกติ

- เรียก END_NOTICE_READBACK ด้วย fingerprint เดิม หากพบ RECEIPT ห้ามส่ง RELEASE ซ้ำ แม้ปัจจุบันมีการล็อกใหม่ ใบรับยืนยันผลครั้งเดิมเท่านั้น หากยังไม่มีใบรับ ให้รอจนสิทธิ์หมดและทวน D1, ป้ายและการส่งเดิม ห้ามอนุมานจาก timeout หรือ NO_RECEIPT ว่าเริ่มใหม่ได้
- ก่อน commit ถ้าเงื่อนไขไม่ครบ ธุรกรรมต้องย้อนกลับทั้งหมด ให้คง REVIEW หลัง commit ให้ติดตามคิวปกติ ตรวจ alert, เวลา, งานใหม่และงานค้างทุกประเภท ตรวจ DAILY/RAW/DETAIL กับ D1 ทั้งยอดและจำนวนแถว ตรวจซ้ำและการตกหล่น หากพบข้อขัดแย้งให้หยุดขั้นต่อไปทันที เก็บหลักฐานและใช้แผนหยุดผู้เขียนที่อนุมัติใน Change ห้ามคืนฐานทั้งก้อนหรือใส่ล็อกเก่าทับงานใหม่
- หากต้องย้อน Worker ใช้ rollback record ของ deploy ที่ตรงรุ่นจริงเท่านั้น การย้อน Worker ไม่ย้อนการเขียนข้อมูล ตรวจผลกับใบรับและเลือกแก้ไปข้างหน้าตามหลักฐาน จากนั้นติดตาม A ตามแผน #348

## การทดสอบก่อนปล่อย

ใช้ข้อมูลสมมติในระบบแยก ตรวจทั้ง schema สำหรับพัฒนาและ release โดยรัน `node --test --test-name-pattern='#437' tests/end-notice-437.test.mjs tests/insert-daily-writer.test.mjs` หลัง build:test และทวนด้วย MALIPANG_TEST_SCHEMA=release ตรวจสิทธิ์หมดอายุ ป้ายเปลี่ยน หลักฐานซ้ำ คำตอบหาย และการย้อนกลับก่อน commit จากนั้นตรวจชุดเต็ม CI และ dry-run ตาม AGENTS.md
