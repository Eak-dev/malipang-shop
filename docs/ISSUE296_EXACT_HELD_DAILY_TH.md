# ตรวจผล DAILY ของรายการค้าง #296

**ขอบเขต** งานซิงก์เดิมอยู่ใน REVIEW หลังการส่ง insert ที่มี marker และ journal สถานะ IN_FLIGHT ส่วน failed job เดิมยัง OPEN การอ่าน grid ของ writer รุ่นเดิมรองรับการเพิ่มหนึ่งแถว หลักฐานจำลองสร้างกรณีเพิ่มสองแถวเมื่อมี padding ได้ สาเหตุของผลอ่านแต่แรกใน Production และสถานะปัจจุบันต้องตรวจสด เป้าหมายขั้นนี้คือยืนยันผลที่เขียนไปแล้ว ตรวจสูตร ค่า รายการและยอดที่ D1 คาดไว้ กริดก่อน insert ที่สร้างย้อนจาก postimage แถวว่างท้ายสุด รูปแบบตัวเลขของรายการ notice และรายงาน

**ขั้นตรวจปกติ** เรียก POST /admin/stable-sync/exact-daily-settlement ด้วย admin authorization และ x-malipang-expected-worker-version ที่ได้จากการตรวจ version ที่รับ traffic ทั้งหมด ณ เวลานั้น เปิด EXACT_DAILY_SETTLEMENT_ENABLED เฉพาะขั้นตอนนี้ ส่ง JSON ตามลำดับต่อไปนี้

1. ส่ง `{"action":"INSPECT"}` เพื่ออ่าน fingerprint ของ incident ที่ตรงเงื่อนไขเพียงหนึ่งรายการ ค่า projectionState คือ IN_FLIGHT หรือ VERIFIED หากได้รับ VERIFIED ให้ตรวจ preimageDigest เทียบผล PROBE ที่เก็บไว้
2. ส่ง `{"action":"PROBE","fingerprint":"<hash จาก INSPECT>"}` ต้องได้ MATCHED พร้อม preimageDigest รักษารั้วผู้เขียนตลอดการตรวจ การอ่านซ้ำช่วยตรวจการเปลี่ยนระหว่างรอบ ขอบเขตหลักฐาน DAILY ครอบคลุมสูตร ค่าและรูปแบบตัวเลขที่ระบุ การตรวจนี้ไม่ได้เก็บ notes, validation, protection หรือ comment anchor ของทั้ง grid
3. ก่อน SETTLE ยืนยันสิทธิ์และ gate การเปลี่ยน Production ตาม AGENTS.md ใช้ version ที่รับ traffic ทั้งหมด เปิด STABLE_RECOVERY_GATE_ENABLED ปิด monthly operator และ normal auto-arm และตรวจการสิ้นสุด invocation เดิม ตรวจการพักผู้เขียนภายนอกและผู้ดูแลที่เฝ้าดูในขณะนั้นอีกครั้ง หลังเปลี่ยน Worker ให้ทำ INSPECT และ PROBE สด
4. ส่ง `{"action":"SETTLE","fingerprint":"<hash>","preimageDigest":"<hash จาก PROBE>","externalWritersFenced":true,"ownerSupervising":true}` ตัวดำเนินการตรวจ Google ใหม่ทั้งหมดก่อนบันทึก journal VERIFIED และ preimage ใน D1 transaction เดียว โดยตรวจ exact failed job/claim/source revision และสถานะเดิมภายใน UPDATE
5. ตรวจ INSPECT อีกครั้ง ต้องได้ fingerprint และ preimageDigest ตรงกับ PROBE ตรวจว่า synced job กับ claim เดิมยัง REVIEW, failed job ยัง OPEN, ไม่มี epoch ที่ active, ไม่มีการเพิ่มธุรกรรมหรือเปลี่ยน notice จากขั้นตอนนี้ หากได้รับ UNCERTAIN หรือไม่ได้คำตอบ ให้ตรวจด้วย INSPECT อย่างเดียวและคง gate ต่อไป อย่าส่ง SETTLE ซ้ำจากผลที่ไม่ชัดเจน

**ทดสอบและกู้ต่อ** กรณีจำลองใช้ Miniflare D1 ตรวจผลรับ ACK, ACK หายหลัง commit, rollback ภายใน batch, failed job เปลี่ยนก่อน CAS และการส่งคำขอเก่าหลัง VERIFIED หลังบันทึกให้คง journal และ preimage ซึ่งย้อนค่าไม่ได้ตาม trigger หากขั้นตอนถัดไปยังไม่พร้อม ให้คง claim และงานเดิมใน REVIEW และปิด operator เพื่อระงับการเรียกเพิ่มเติม การย้าย claim, ปล่อย notice และอนุญาตงานทดสอบตัวถัดไปต้องมีหลักฐานและการตรวจผลแยกต่างหาก

## PROBE แบบอ่านอย่างเดียวด้วยสำเนาหลังเหตุ

ผู้จัดเตรียมหลักฐานตรวจเหตุการณ์คัดลอกใน Drive Activity และ `files.version` จาก Drive ก่อนและหลังอ่านกริด ใช้ `prepareHistoricalDailyReceipt` ตรวจกริดเต็มและส่วนต่างที่ตกลงกัน แล้วเตรียม JSON ที่มี `receipt` และ SHA-256 ของแถวที่ตรวจใน `preimageDigest`. เก็บ JSON ใน GitHub Environment `production` ชื่อ `MALIPANG_HISTORICAL_DAILY_PROBE`. ใบรับมีเฉพาะ SHA-256 ห้าค่า.

1. ให้ #296 ระบุ SHA บน `main`, ขอบเขตเหตุเดียว และสิทธิ์สำหรับแต่ละรัน. ใช้ workflow Production release เลือก `historical_daily_probe=true` ตอน `preflight` และ `deploy`. ตัวรันสร้างค่า `EXACT_DAILY_HISTORICAL_RECEIPT_SHA256` จากใบรับและส่งเฉพาะค่านี้ให้ Worker. ถ้าค่า config อื่นต่างจาก Production จะหยุด. เมื่อมี migration ค้าง จะอนุญาตเฉพาะ preflight ตามขั้น audit-only ด้านล่าง. Rollback ใช้ `rollback_worker` กับ run ID ที่บันทึกรุ่นก่อนหน้า.
2. เมื่อ Worker รุ่นที่อนุมัติรับทราฟฟิก 100% ให้รัน `prod-historical-daily-probe.yml` ผ่าน Environment `production` บน SHA เดิม โดยระบุ hash ของ Worker และยืนยันว่าหยุดผู้เขียนภายนอกกับมีเจ้าของเฝ้าดู. ตัวรันส่ง `PROBE` พร้อมใบรับหนึ่งครั้ง แล้วเทียบ fingerprint, receipt digest, preimage digest และรุ่น Worker. ตรวจ deployment ซ้ำก่อนรายงาน `MATCHED`.
3. Worker ค้นเหตุเดิมใน D1 แล้วตรวจกริดหลัก, source, carrier, บัญชี, รายงาน, รูปแบบตัวเลขและ notice ซ้ำ. เมื่อมีเพียง pin อ่านและปิด operator สำหรับ SETTLE ให้ใช้ `PROBE` พร้อมใบรับที่ตรงกัน. Worker รุ่นที่รองรับคำสั่งใหม่ใช้ขั้นตรวจความพร้อมด้านล่างบน profile เดียวกันได้. หากหลักฐานไม่ตรงหรือผลไม่ชัด ให้คง claim เดิมและหยุดเพื่อทบทวน. การบันทึกผลใช้คำอนุมัติแยก.

เมื่อผลยืนยันไม่ได้ log แสดง `PROBE_RESULT_UNVERIFIED` พร้อม HTTP status ถ้าได้รับคำตอบ. สำหรับ HTTP 409 ที่ Worker ตอบ `HELD` จะรายงานชื่อขั้นตรวจที่อยู่ในรายการอนุญาต เช่น `HTTP_409 STAGE_NOTICE`. ข้อมูลใน response ใช้ตรวจในหน่วยความจำ และคำขอคงส่งครั้งเดียว.

## ตรวจความพร้อมก่อน batch แบบอ่านอย่างเดียว

Preflight และ Deploy โหมด `historical_daily_probe=true` เทียบค่ากับ Worker รุ่นที่รับทราฟฟิก 100%. หลัง rollback ค่าจากรุ่นที่เผยแพร่ล่าสุดอาจยังเป็นของรอบก่อนหน้า. หากรุ่นที่รับทราฟฟิกเปลี่ยนระหว่างตรวจ ให้เริ่ม preflight ใหม่. หลัง deploy ให้ยืนยันรุ่นที่ Wrangler รายงานตรงกับ Cloudflare และตรวจค่าจากรุ่นนั้นก่อนเดินต่อ.

ใช้ `CHECK_HISTORICAL_SETTLEMENT` กับเหตุเดิม #296 บน Worker ที่รองรับคำสั่งนี้ โดยปิด `EXACT_DAILY_SETTLEMENT_ENABLED`, ไม่มี `EXACT_DAILY_HISTORICAL_SETTLEMENT_SHA256` และมี pin อ่านตรงใบรับ. ใช้ admin authorization และ Worker version header เดิม. ค่าที่ตั้งจริงและผลตรวจ Production ต้องอ้างรันที่ได้รับอนุมัติ.

1. เลือก `CHECK_HISTORICAL_SETTLEMENT` ใน [`prod-historical-daily-probe.yml`](../.github/workflows/prod-historical-daily-probe.yml) บน `main` ผ่านการอนุมัติใน Environment `production`. ระบุ `expected_sha` แบบเต็ม, `expected_worker_version_sha256` ของรุ่นที่รับทราฟฟิก 100% และ `OWNER APPROVES HISTORICAL DAILY CHECK_HISTORICAL_SETTLEMENT <sha7>`. ยืนยันการกันผู้เขียนภายนอกและเจ้าของเฝ้าดูขณะรันด้วย `external_writers_fenced=true` และ `owner_supervising=true`. เว้น `backup_run_id`. ตัวรันใช้ใบรับและ preimage ที่คาดไว้จาก secret เดิม และส่งคำขอตรวจครั้งเดียว.
2. Worker ตรวจกริดและ source ตามหลักฐานย้อนหลัง เทียบ preimage และตรวจด้วย `SELECT` ว่า claim กับสถานะของเหตุเดิมยังตรงเงื่อนไขก่อนบันทึก ไม่มี preimage หรือ historical audit ที่บันทึกไว้แล้ว และมี audit guards ครบ. ขั้นตรวจจบก่อน batch ที่บันทึก SETTLE และไม่มีการเขียน Sheets.
3. เมื่อหลักฐานทั้งหมดตรงและ Worker ยังเป็นรุ่นเดียวกัน summary แสดง `HISTORICAL_DAILY_CHECK: READY_BEFORE_BATCH`, `WORKER_VERSION_MATCH` และ `EVIDENCE_MATCH`. เมื่อได้ HTTP 409 `HELD` ตัวรันแสดง `CHECK_RESULT_UNVERIFIED HTTP_409` และ `STAGE_<รหัส>` เมื่อรหัสอยู่ในรายการที่อนุญาต เก็บเฉพาะสถานะและรหัสขั้นเพื่อทบทวนโดยคง hold เดิมและไม่ส่งซ้ำอัตโนมัติ.

หากต้องตรวจจังหวะสองคำขอติดกัน ให้ใช้ `CHECK_HISTORICAL_SETTLEMENT_PAIRED` และระบุชื่อคำสั่งนี้ในช่องยืนยัน. ตัวรันส่ง `PROBE` หนึ่งครั้งและรอ `MATCHED` พร้อมหลักฐานตรงกัน ยืนยัน Worker รุ่นเดิม แล้วส่ง `CHECK_HISTORICAL_SETTLEMENT` หนึ่งครั้ง. ใช้ค่าปิดสิทธิ์ SETTLE และขอบเขตพักเขียนเดียวกัน. เมื่อผ่านจะแสดง `HISTORICAL_DAILY_PAIRED_CHECK: MATCHED; READY_BEFORE_BATCH`. กรณีหยุดในขั้นตรวจซ้ำ ตัวรันอาจแสดงรหัสขั้นย่อยและสาเหตุจากรายการที่อนุญาต เช่น `STAGE_FINAL_DAILY_GRID REASON_SHEETS_HTTP_429`. เก็บเฉพาะรหัสและ run ID.

`READY_BEFORE_BATCH` ยืนยันเฉพาะหลักฐานที่อ่านและเงื่อนไขก่อนส่ง batch ที่บันทึกผล ณ เวลาตรวจ. การเปิดสิทธิ์เขียน การอนุมัติ `SETTLE_HISTORICAL` และการตรวจผลหลังเขียนอยู่ในขั้นที่ได้รับอนุมัติแยก. สาเหตุของ HTTP 409 ครั้งเดิมยังต้องพิสูจน์จากหลักฐานของรันนั้น.

## ซ้อม batch บนสำเนาแยก

1. สั่ง [workflow ซ้อม batch](../.github/workflows/issue296-historical-batch-rehearsal.yml) บน `main` ผ่าน Environment `production` ที่อนุมัติแล้ว. กรอก `expected_sha` เป็น SHA เต็มของโค้ดที่ทบทวน, `backup_sha` เป็น SHA เต็มของรันสำรองเดิม และ `backup_run_id` เป็น ID ของรันสำรองและกู้คืนที่ผ่านตั้งแต่ attempt 1 และเก็บสำเนาไว้ใน R2 ส่วนตัว. ยืนยัน `REHEARSE HISTORICAL COPY <sha7>` โดยใช้ 7 ตัวแรกของ `expected_sha`.
2. ตัวรันตรวจหลักฐานที่มาของ backup และใช้ใบรับกับ preimage ที่คาดไว้จาก `MALIPANG_HISTORICAL_DAILY_PROBE`. ตรวจว่า R2 บันทึกวัตถุในช่วงรันสำรองเดิม และไฟล์ที่ดาวน์โหลดตรง ETag ก่อน restore เข้า SQLite ชั่วคราวใน safe mode. จากนั้นตรวจ ledger ของ release, integrity และ foreign keys. ขั้นนี้ไม่มีการ export D1 สด, อ่าน Sheets หรือ deploy Worker.
3. รัน SQL ชุดเดียวกับ batch ของ Worker ในธุรกรรมของสำเนา ตรวจ DAILY เปลี่ยนเป็น `VERIFIED`, preimage กับ audit ตรงหลักฐาน, held claim เดิมและ foreign keys ผ่าน จากนั้น rollback และอ่านกลับว่าสถานะเหตุกับ preimage และ audit กลับสู่ก่อนทดสอบ. ลบไฟล์ชั่วคราวเมื่อจบ.

เก็บ run ID กับผล `HISTORICAL_BATCH_REHEARSAL VERIFIED_ON_COPY`. ถ้าขั้นใดล้ม ให้ใช้เฉพาะรหัสขั้นที่ workflow รายงานเพื่อทบทวน. ผลผ่านยืนยัน SQL บน snapshot ที่ restore. การส่ง batch ผ่าน D1 จริงและสาเหตุของ HTTP 409 เดิมยังต้องอาศัยหลักฐานจากรันจริง.

## ปล่อยเฉพาะ trigger สำหรับบันทึกผลย้อนหลัง

`0068_issue296_historical_daily_audit.sql` เพิ่ม trigger สามตัวบน `admin_audit` เพื่อคุ้มครอง audit ของเหตุนี้. ก่อน apply ให้ใช้ backup ส่วนตัวที่อายุไม่เกินหนึ่งชั่วโมงและตรวจ checksum กับ restore แล้ว ซ้อม migration และการรันซ้ำบนฐานข้อมูลที่ restore พร้อมตรวจ integrity, foreign keys และแถวเดิม.

ในโหมด `historical_daily_probe=true`, preflight ยอมให้ ledger ตรงตามชุด release ถึง `0067_monthly_report_journal.sql` และมี `0068_issue296_historical_daily_audit.sql` ค้างเพียงไฟล์เดียว. ผลต้องระบุ `config_changes: NONE` เพื่อให้ pin อ่านและ settings คงเดิม. ใช้คำยืนยัน `MIGRATE <sha7> FROM 0067 TO 0068` ในขั้น migrate ปกติเมื่อได้รับอนุมัติ. Deploy ยังต้องรอ ledger ครบ และรอบนี้ยืนยัน `DEPLOY <sha7> CHANGES NONE`.

หลัง apply ให้อ่าน ledger และตรวจว่ามี trigger ตรงทั้งสามตัว, audit เดิมและ claim คงอยู่. หากต้องย้อน Worker ให้ใช้รุ่นก่อนจากบันทึก rollback และคง trigger ไว้. เมื่อคงการตั้งค่าอ่านอย่างเดียว Worker รุ่นเดิมรองรับ `PROBE` ส่วนรุ่นที่มีคำสั่งใหม่รองรับ `CHECK_HISTORICAL_SETTLEMENT` เพิ่มด้วย.

## การบันทึกผลย้อนหลังใน D1

`SETTLE_HISTORICAL` ใช้ `fingerprint`, `historicalReceipt`, `preimageDigest` และคำยืนยัน `externalWritersFenced` กับ `ownerSupervising` ของเหตุเดียว. Worker ต้องเป็นรุ่นที่ยืนยันแล้ว เปิด exact DAILY settlement กับ recovery gate และปิดตัวดำเนินการที่อาจแข่งกัน. Pin บันทึกแยกจาก pin อ่าน โดยผูก fingerprint, digest ของใบรับ และ preimage digest จาก PROBE.

### เปิดสิทธิ์บน Worker สำหรับเหตุเดียว

เมื่อเจ้าของอนุมัติรุ่นที่จะใช้ ให้เลือก `historical_daily_settlement=true` ใน `prod-release-migrate-deploy.yml` สำหรับ `preflight` และ `deploy` ทีละรันผ่าน Environment `production`. ระบุ SHA เต็มบน `main` และ SHA-256 ของ Worker รุ่นเดิมที่รับทราฟฟิก 100%. ใบรับจาก Environment สร้าง pin อ่านที่ต้องตรงกับค่าปัจจุบันและสร้าง pin บันทึกโดยไม่ส่งค่าผ่าน workflow inputs.

Preflight ต้องพบ ledger ตรงถึง `0068`, trigger audit ครบ, DAILY เดิม `IN_FLIGHT` กับ claim `REVIEW` เพียงหนึ่งชุด และคิวกับ operator เขียนรายการอื่นอยู่ในสถานะว่าง. ผล diff ต้องเป็น `EXACT_DAILY_HISTORICAL_SETTLEMENT_SHA256,EXACT_DAILY_SETTLEMENT_ENABLED,MONTHLY_REPORT_OPERATOR_ENABLED,STABLE_RECOVERY_GATE_ENABLED` เท่านั้น. โหมดนี้เพิ่ม pin บันทึก เปิด exact DAILY และ recovery gate พร้อมปิด monthly operator.

ก่อน deploy ให้ตรวจ routes, cron และ bindings ที่เกี่ยวข้อง และทำ backup/restore บน SHA เดียวกันในช่วงเงียบที่บันทึกใน #296. รัน deploy ระบุ backup run ID ซึ่งตรวจผ่านและอายุไม่เกินหนึ่งชั่วโมง พร้อมคำยืนยัน `DEPLOY <sha7> CHANGES <รายชื่อสี่ค่าข้างต้น>`. ตัวรันตรวจ hold, Worker และอายุ backup ซ้ำ เก็บ Worker ก่อนหน้าไว้สำหรับ rollback. ต้องพิสูจน์ว่า version จาก Wrangler ตรงกับ version ที่ Cloudflare ส่งทราฟฟิก 100% ก่อนผูก rollback record และตรวจค่าของ version นั้น. หาก deploy หรือ readback ไม่ชัด ให้อ่านสถานะจริงและตรวจ rollback record ก่อนตัดสินใจ.

### ตรวจกริดและบันทึกผลหนึ่งครั้ง

เมื่อเปิดใช้ในขอบเขตที่อนุมัติและ D1 มี trigger จาก migration `0068`, Worker เทียบกริดหลักและหลักฐานเดิมใหม่ก่อนส่ง D1 batch เดียว. Batch เปลี่ยน DAILY จาก `IN_FLIGHT` เป็น `VERIFIED` และเพิ่ม preimage กับ audit ที่แก้หรือลบด้วยคำสั่งปกติไม่ได้. claim, sync job, failed job และ epoch เดิมคงอยู่.

สำหรับขั้นบันทึกและอ่านผล ใน workflow `prod-historical-daily-probe.yml` เลือก `PROBE`, `SETTLE_HISTORICAL` หรือ `INSPECT_HISTORICAL` และยืนยัน `OWNER APPROVES HISTORICAL DAILY <action> <sha7>` พร้อม SHA เต็มและ hash ของ Worker ที่รับทราฟฟิก 100%. ใบรับและ preimage มาจาก secret เดิม. `SETTLE_HISTORICAL` ต้องมี backup/restore ที่ผ่านบน SHA เดียวกันและอายุไม่เกินหนึ่งชั่วโมง พร้อมการพักเขียนและเฝ้าดูที่ยืนยันแล้ว. เมื่อ PROBE สดได้ `MATCHED` ตัวรันรอ 65 วินาที แล้วตรวจ SHA ของ `main`, Worker ที่รับทราฟฟิก 100% และอายุ backup ซ้ำก่อนส่ง SETTLE หนึ่งครั้ง. Worker ตรวจหลักฐาน Sheets และ D1 ทั้งหมดใหม่ตามเดิม.

การอ่านหลัง PROBE ใช้โควตา Google Sheets API ร่วมกัน. เมื่อ 29 พ.ย. 2569 รันอ่านอย่างเดียว [46224188833](https://github.com/Eak-dev/malipang-shop/actions/runs/46224188833) ได้ `MATCHED` แล้วพบ `FINAL_LEGACY_COVERAGE` / `SHEETS_HTTP_429` ใน CHECK. การเว้น 65 วินาทีให้โควตารอบก่อนหมด ใช้กับเส้นทางที่จะส่ง SETTLE. โหมด paired คงจังหวะเดิมสำหรับวินิจฉัย.

ตัวรันใช้ `INSPECT_HISTORICAL` หลังส่ง SETTLE ทั้งเมื่อได้รับและเมื่อไม่ได้รับคำตอบ. ต้องเห็น `VERIFIED`, preimage และ digest ใน audit ตรงหลักฐานที่อนุมัติ. หากผลไม่ครบ ให้คง hold และอ่านด้วย `INSPECT_HISTORICAL` ของ fingerprint เดิมโดยผูก Worker ปัจจุบัน งดส่ง SETTLE ซ้ำ. ขั้นอ่านอย่างเดียวใช้ตรวจผลก่อนพิจารณาส่งต่อหนึ่งรายการตาม [คู่มือคิว](ISSUE296_NORMAL_QUEUE_PILOT_TH.md#ส่งต่องานแรกจากหลักฐานย้อนหลัง).

การเปิด operator, การส่ง SETTLE และการเปิด pilot ใช้คำอนุมัติแยกใน #296. ทดสอบ UAT ด้วย Miniflare ที่ลงเฉพาะ release schema `0068` เพื่อให้ได้ `MATCHED` → `VERIFIED` แม้คำตอบหาย จากนั้นตรวจว่า A ยังเป็น REVIEW และ audit ครบ. หากต้องย้อน Worker ก่อนส่งต่อ ให้ใช้รุ่นหลัง cutover ที่ระบุใน release record และคง audit/trigger. หลังจอง B ต้องกระทบยอด claim, epoch และ journal ของ B ก่อนเลือกรุ่นที่จะย้อน.

เมื่ออ่านกลับยืนยันไม่ได้ log ของ `HISTORICAL_SETTLEMENT_UNKNOWN_NO_RETRY` แสดง HTTP status หรือ `NO_RESPONSE` ของ SETTLE และ INSPECT. สำหรับ SETTLE ที่ตอบ HTTP 409 จะเพิ่ม `HELD` หรือ `UNCERTAIN` และรหัสขั้นจากรายการที่อนุญาตเมื่อ Worker ส่งค่าดังกล่าว. ใช้รหัสนี้เพื่อหาจุดที่ต้องตรวจด้วยการอ่านกลับ. การยืนยันผลยังต้องใช้หลักฐานจาก INSPECT ครบตามเกณฑ์เดิม.

## เติม RAW ของรายการ DAILY ที่ยืนยันแล้ว

กรณีรายการวันที่ 21 พ.ย. 2569 มี DAILY และใบรับเดิมครบ แต่ขาด RAW ใช้ [ตัวดำเนินการเติม RAW](ISSUE296_HISTORICAL_ANCHOR_RAW_TH.md) ที่ตรึงสิทธิ์แยกและเก็บงานกับ failed job เดิมสำหรับตรวจสายการส่งต่อ
