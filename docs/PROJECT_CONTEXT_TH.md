# จุดเริ่มต้นโปรเจกต์ MalisPang Shop

เอกสารนี้เป็นแผนที่เริ่มต้นสำหรับ repository `Eak-dev/malipang-shop` ทุกงาน ไม่ใช่สถานะ Production แบบสด ให้ตรวจแหล่งหลักฐานที่เกี่ยวข้องก่อนตัดสินใจ และอ่าน AGENTS.md ของ worktree ที่ใช้งานจริงเสมอ

การพัก sync job ใน REVIEW ตรวจแถวที่เปลี่ยนโดยตรงผ่าน `UPDATE RETURNING` แทนจำนวน D1 ที่อาจรวม trigger แจ้งเตือน; ไม่ใช่การกู้รายการเดิมหรือหลักฐานสถานะ Production ดู Issue #296.

ทุกงานให้อ่าน [แผนผังระบบและคิวรายงาน](system-flow/README.md) ก่อนเริ่ม พร้อมอัปเดตส่วนที่เปลี่ยนใน PR เดียวกัน

[#427](https://github.com/Eak-dev/malipang-shop/issues/427) เพิ่มรายงาน Admin แบบอ่านอย่างเดียวสำหรับเวลาเข้าและค่าแรงตามที่บันทึกใน D1 แสดงเกณฑ์วันทำงานกรุงเทพฯ 04:00/03:30 ตั้งแต่ 19 พ.ย. และดาวน์โหลด CSV ได้ ขั้นตรวจหลัง deploy และวิธีเปิดรายงานอยู่ใน [คู่มือ Payroll](14_PAYROLL_POLICY_WAGE_HISTORY_AND_FIXED_OT_TH.md#รายงานเวลาเข้าและค่าแรงที่บันทึก)

งาน UAT แยกของ #348 สำหรับคิวค่าใช้จ่ายใช้ [round identity และการเตรียม fixture ใน D1](ISSUE348_ACCEPTANCE_AUDIT_TH.md#เตรียม-uat-แยก--30-พฤศจิกายน-2569) ตัวรันตรวจ binding และตรึงรุ่น Worker ก่อนยืนยันค่าใช้จ่ายสมมติทีละงานและสร้าง outbox เดิมหลังรีสตาร์ต โปรไฟล์ Worker แยกปิด route, identity และ seed โดยปริยาย การซ้อม Workerd กู้ผล DAILY ของ B เมื่อคำตอบ Google หายและกู้ป้ายพร้อมหลังเปลี่ยน Worker ได้ การทดสอบบริการจริงใช้ Worker และบัญชีบริการ Google Sheets เฉพาะ UAT

เมนู LINE `รายการค้าง` สำหรับเจ้าของที่มีสิทธิ์แสดงเอกสารค่าใช้จ่ายทุกประเภทที่อยู่ใน `WAITING_REVIEW` พร้อมเหตุที่ค้างและสิ่งที่ต้องตรวจ แบ่งหน้าละ 8 เอกสาร Online Order เปิดหน้าตรวจเดิมได้จากรายการ ส่วนเอกสารประเภทอื่นเป็นข้อมูลอ่านอย่างเดียว ดู [คู่มือ LINE](05_LINE_FLEX_FLOW_TH.md#pending-expense-documents), [แผนผังหน้า 2](system-flow/system-map.html#p2) และ [Issue #401](https://github.com/Eak-dev/malipang-shop/issues/401)

ชุด migration ที่ workflow release ใช้อยู่ใน `migrations/` โค้ดชุดนี้เพิ่ม `0069_issue348_scoped_round_results.sql`, `0070_issue348_scoped_round_open.sql`, `0071_issue348_scoped_round_legacy_fence.sql`, `0072_issue348_scoped_round_retirement.sql`, `0073_issue348_release_b_reservation.sql`, `0074_issue348_release_b_writer_grants.sql`, `0075_issue348_release_b_failure_fence.sql`, `0076_issue348_release_b_adoption.sql`, `0077_issue348_release_b_daily_intent.sql`, `0078_issue348_release_c_park.sql`, `0079_issue348_release_b_daily_proof.sql`, `0080_issue348_release_c_adoption.sql`, `0081_issue348_release_b_daily_ready.sql`, `0082_issue348_release_b_raw_admission.sql`, `0083_issue348_release_b_raw_pause.sql`, `0084_issue348_release_b_raw_ledger.sql`, `0085_issue348_release_b_raw_proof.sql`, `0086_issue348_release_b_raw_ready.sql`, `0087_issue348_release_b_detail_admission.sql`, `0088_issue348_release_b_detail_pause.sql`, `0089_issue348_release_b_detail_ledger.sql`, `0090_issue348_release_b_detail_proof.sql`, `0091_issue348_release_b_detail_ready.sql`, `0092_issue348_release_b_detail_continuation.sql`, `0093_issue348_release_b_final_admission.sql`, `0094_issue348_release_b_final_pause.sql`, `0095_issue348_release_b_final_proof.sql`, `0096_issue348_release_b_final_close.sql`, `0097_issue348_release_c_after_b.sql`, `0098_issue348_release_c_pause.sql`, `0099_issue348_release_c_after_b_adoption.sql`, `0100_issue348_release_c_daily_intent.sql`, `0101_issue348_release_c_daily_proof.sql`, `0102_issue348_release_c_daily_ready.sql`, `0103_issue348_release_c_raw_admission.sql` และ `0104_issue348_release_c_raw_pause.sql` ต่อจาก `0068_issue296_historical_daily_audit.sql` ให้ยืนยันว่า Production ติดตั้งถึงไฟล์ใดจาก D1 ledger ในรันของ Environment `production` ส่วน schema serial ทดลอง 0068–0079 อยู่ที่ `migrations-draft/` สำหรับ local และเทสต์ ดู [README ข้อ 15](../README.md#draft-schema-local-only) และ [#356](https://github.com/Eak-dev/malipang-shop/pull/356)

#348 เพิ่ม[การตรวจสิทธิ์จอง B ใน D1](system-flow/serial-sequence.md#ธุรกรรมจอง-b-ที่ทดสอบในเครื่อง) โดยผูกสิทธิ์ที่หมดอายุหรือเพิกถอนได้กับรอบเปิด หลักฐาน A งาน B รุ่น 1 รุ่น Worker ผู้เขียน และชื่อกับ ID แท็บเดิม การทดสอบใช้การอ่านหลักฐาน Google แล้วตรวจสิทธิ์ซ้ำในธุรกรรมที่ผนึกใบจอง สลับ claim และสร้าง epoch กับ admission ผู้ดูแลอ่านใบรับเดิมผ่าน `READ_B_RESERVATION` พร้อมเหตุ `RECONCILE` จาก D1 แม้ lease หมดอายุหรือเปลี่ยนรุ่น Worker ผล Google ต้องตรวจแยก คิวเดิมและ DLQ ตรวจใบจองหรือ epoch ของ B ก่อนเข้าสู่ทางเดิม และ retry โดยคงแถว D1 กับ claim D1 กั้นเส้นทาง outbox และการเปลี่ยน failure ของ B ระหว่างรอบเปิด แม้ Worker ใช้ค่าเก่า และตัวกู้คิวเดิมข้าม B แม้ lease หมดอายุ การทดสอบรับช่วง B อ่านป้ายพักเดิมแล้วเก็บ pacing, lease แรก, claim, operation และใบรับในธุรกรรม D1 เดียว หากยืนยันการรับช่วงไม่ได้ให้คืน `UNVERIFIED` สำหรับ DAILY โค้ดทดสอบบันทึก intent และหลักฐานใน D1 แล้วตรวจขอบเขตเดิมก่อนให้สิทธิ์ส่งครั้งเดียว ตัวเชื่อม DAILY ในชุดทดสอบทวนป้ายพัก กริด และรายงาน แล้วใช้สิทธิ์ส่งคำขอเดิมครั้งเดียว การทดสอบอ่านหลักฐานจากชีตแล้วเก็บ DAILY `VERIFIED`, preimage และใบรับใน D1 พร้อมกัน โดยคง claim จนกว่าจะคืนป้ายพร้อม ขั้นคืนป้ายทดสอบส่งครั้งเดียวและตรวจ DAILY กับ B1:C1 ในอีกคำขอก่อนล้าง lease เดิมและบันทึกขั้นต่อไป การเริ่ม RAW ทดสอบอ่านป้ายและแท็บเป้าหมายก่อนเปลี่ยน claim และเปิด lease ใน D1 ขั้นเตรียม RAW ทดสอบส่งป้ายพักครั้งเดียวและอ่านกลับทั้งสองเซลล์เพื่อบันทึกใบรับ จากนั้นทดสอบเก็บ marker และคำขอ RAW ก่อนตรวจรายงาน กริด และป้ายพักแล้วส่งครั้งเดียว หากคำตอบหาย ให้ตรวจกริดและ marker ของคำขอเดิมจากชีต จากนั้นเก็บ RAW `VERIFIED` และ preimage พร้อมใบรับใน D1 ธุรกรรมเดียว โดยเก็บ claim เดิม ขั้นคืนป้ายพร้อมของ RAW แยกการส่งป้ายกับการอ่านยืนยัน ตรวจ RAW เดิมและป้ายทั้งสองเซลล์ก่อนเก็บใบรับสำหรับ DETAIL โดยยังคง claim และ lease ของ RAW จนกว่าจะรับช่วงด้วยสิทธิ์ของ DETAIL การรับช่วง DETAIL ตรวจป้ายพร้อมและลำดับรายการจากต้นทาง แล้วสลับ claim และ lease ให้รายการแรกในธุรกรรมเดียว หากมีศูนย์รายการให้ D1 บันทึกว่า FINAL เป็นขั้นถัดไปโดยคง RAW hold เดิม เมื่อมี DETAIL ขั้นพักชีตยึดรายการและลำดับที่จองไว้ ตรวจป้ายพร้อมก่อนส่งป้ายพักหนึ่งครั้ง และอ่านกลับสองเซลล์ก่อนบันทึกใบรับใน D1 โดยคง lease และ operation ขั้นส่ง DETAIL เก็บ marker, กริดเดิม และคำขอของรายการที่จองใน D1 ก่อนส่งหนึ่งครั้ง หากผลยังคลุมเครือ การอ่านยืนยันใช้กริด ป้ายพัก และ marker ของคำขอเดิม เมื่อหลักฐานครบให้ผนึก DETAIL VERIFIED, preimage และใบรับใน D1 โดยคง claim และ lease เดิม หลังเปลี่ยน Worker อ่านใบรับเดิมจาก D1 ได้ ขั้นคืนป้ายพร้อมส่งครั้งเดียวและทวน DETAIL ที่ยืนยันแล้วพร้อมป้าย B1:C1 ในอีกคำขอ D1 ระบุ DETAIL ถัดไปตามลำดับที่ตรึงไว้หรือ FINAL โดยคง claim และ lease เดิม ขั้นรับช่วง DETAIL ถัดไปทวนป้ายพร้อม ข้อมูลต้นทาง และใบรับก่อนสลับ claim, lease และ operation ในธุรกรรมเดียว แต่ละรายการใช้ขั้นส่งและอ่านยืนยันเดิม โดยเก็บหลักฐานรายการก่อนหน้า การเริ่ม FINAL ทวนป้ายพร้อมและใบรับของ RAW เมื่อไม่มี DETAIL หรือทวนใบรับ DETAIL ครบตามลำดับ จากนั้นรับช่วง claim และ lease ใน D1 ให้ FINAL ขั้นพักชีตทวนป้ายพร้อมและสิทธิ์ก่อนส่งป้ายพักครั้งเดียว แล้วอ่าน B1:C1 ยืนยันแยกจากการส่งเพื่อบันทึกใบรับ โดยคง claim และ lease ของ FINAL ขั้นตรวจผลอ่านแถว DAILY, RAW และ DETAIL ตามแผน พร้อมทวนรายงานและป้ายพักก่อนเก็บหลักฐาน FINAL ใน D1 ขั้นปิด B ส่งป้ายพร้อมครั้งเดียว แล้วแยกอ่านยืนยันป้ายและหลักฐานเดิมก่อนบันทึก B ว่าเสร็จและคืน claim ในธุรกรรมเดียว โดยรอบยังเปิด การทดสอบพัก B ใช้เฉพาะ B ที่ยังไม่รับช่วงหรือเริ่มส่ง D1 ผนึก B และย้าย claim ไปยัง C ที่รอบเลือกไว้ลำดับถัดไปในธุรกรรมเดียว C ใช้สิทธิ์ปัจจุบันอ่านป้ายพักเดิมและบันทึก lease แรกพร้อมใบรับ การจองและการส่งจากคิวจริงยังปิดระหว่างเตรียมการตรวจผลและสิทธิ์ของ C

หลัง B เสร็จ ขั้นจอง C ทวนหลักฐานปิด B ป้ายพร้อม และข้อมูลต้นทางของ C ในชีตกับ D1 ก่อนเก็บใบจองหนึ่งใบสำหรับสมาชิกถัดไป C ยังเป็น `PENDING` และรอสิทธิ์รับช่วง ผู้ตรวจอ่านใบรับเดิมได้หลังเปลี่ยน Worker ก่อนรับช่วง C ขั้นพักชีตผูกคำขอส่งป้ายพักหนึ่งครั้งกับใบจองเดิมและตรวจสองเซลล์ซ้ำโดยใช้สิทธิ์อ่านแยก การรับช่วงใช้สิทธิ์ใหม่ทวนใบรับเดิมกับป้ายพักและ source ปัจจุบัน จากนั้น D1 บันทึก pacing, lease แรก, claim และ operation พร้อมกัน เมื่อส่ง DAILY ให้ใช้สิทธิ์แยก D1 ผนึก marker และคำขอก่อนส่งหนึ่งครั้ง แล้วใช้สิทธิ์อ่านแยกเพื่อตรวจแถวและ marker จากคำขอเดิม ก่อนให้ D1 บันทึกผล DAILY ว่า VERIFIED พร้อม preimage และใบรับ เมื่อทวนป้ายพร้อมและแถว DAILY แล้ว D1 ปิด lease และบันทึกขั้นถัดไปเป็น RAW โดยคง claim เดิม การเริ่ม RAW ใช้สิทธิ์ใหม่ทวนหลักฐานก่อนเปลี่ยน claim และบันทึก lease กับ operation ในธุรกรรมเดียว ขั้นพัก RAW ทวนหลักฐานและส่งป้ายหนึ่งครั้ง จากนั้นอ่านยืนยันแยกและผูกป้ายกับ claim เดิม

UAT #348 เพิ่ม [การปิดผลทั้งรอบใน D1](ISSUE348_ACCEPTANCE_AUDIT_TH.md#ปิดผลทั้งรอบใน-d1-uat) ด้วย `CLOSE_ROUND` ที่ตรวจหลักฐานซ้ำแล้วผนึกผลหนึ่งค่าต่อสมาชิก ปิดการจองใหม่ในรอบและเก็บ claim ของงานที่ยังต้องกระทบยอด ใช้ `READ_ROUND_EVIDENCE` อ่านผลเดิมหลังคำตอบขาดหรือ Worker เปลี่ยนรุ่น schema `0055` อยู่ในชุด UAT แยก สถานะบริการจริงอ้างผลรันและการเทียบชีตเฉพาะรอบ

#348 เตรียม [การเปิด อ่าน และปิดผลใน release schema](system-flow/serial-sequence.md#อ่านและปิดผลที่ต้องกระทบยอดใน-release-schema) ผ่าน Admin API ที่ตรวจรุ่น Worker ตรงกับคำขอ `OPEN_SCOPED_ROUND` ตรวจ claim กับ preimage ที่ยืนยันแล้วของ A และบันทึกใบรับกับสมาชิกตามลำดับใน D1 พร้อมกัน เมื่อรอบเปิด D1 กั้นการส่งต่องานผ่านช่องทางเดิมสำหรับ claim ของ A ส่งคำขอเปิดรอบเดิมเพื่ออ่านใบรับเมื่อคำตอบหาย `CLOSE_ROUND` บันทึก `RECONCILE` เมื่อสมาชิกอยู่ใน `REVIEW` ไม่มี lease หรือใบจองที่เกี่ยวข้อง และสมุดไม่มี claim ค้าง หากต้องทบทวนชุดงานก่อนจองและ A ยังถือ claim เดิม ใช้ `RETIRE_SCOPED_ROUND` เก็บผล `RECONCILE` และคง claim ไว้ จากนั้น `REOPEN_SCOPED_ROUND` ใช้หลักฐานปัจจุบันเปิดรอบถัดไปหนึ่งรอบต่อรอบต้นทางเมื่อ A ยังยืนยันได้ หาก D1 ยืนยัน Undo ของ A ให้ผนึกผลรอบเดิมและคง claim ไว้กระทบยอด `READ_ROUND_RESULT` อ่านใบรับที่ผนึกแล้ว ทั้งสาม flag เริ่มต้นปิด การจอง B/C และปิดผลจากหลักฐานเชิงบวกต้องผ่านการตรวจของขั้นที่เกี่ยวข้องและ Production Change ของ #348

ขั้นตอนทดสอบรูปส่วนตัวของ [#348](https://github.com/Eak-dev/malipang-shop/issues/348) ใช้ R2 ส่วนตัวกับ GitHub Environment ที่มี reviewer เพื่อประเมินรูปสิบไฟล์ตาม[คู่มือทดสอบ](03_TEST_AND_CUTOVER_TH.md) ผลใน Production ต้องอ้างรันที่ส่งภาพจริง วันเวลาลงเวลาใช้เฉพาะที่อ่านได้จากข้อความ overlay สีขาวและตรงกับที่ตัวอ่านรายงาน ดู[หลักฐานวันเวลาจาก overlay](03_TEST_AND_CUTOVER_TH.md#หลักฐานวันเวลาจาก-overlay) การวินิจฉัยรูป 07 แบบรูปเดียวและเกณฑ์ผ่านอยู่ในหัวข้อ[วินิจฉัยรูป 07](03_TEST_AND_CUTOVER_TH.md#วินิจฉัยรูป-07-แบบรูปเดียว-manual) ([#355](https://github.com/Eak-dev/malipang-shop/pull/355)) workflow วินิจฉัยแบบ staging-only (manual) ดึงแพ็กเดิมหนึ่งครั้งเพื่อบอกว่าการ staging ล้มที่ขั้นใด โดยไม่ส่งภาพให้ตัวประเมิน ดูหัวข้อ[วินิจฉัย staging แพ็กรูปส่วนตัว](03_TEST_AND_CUTOVER_TH.md#วินิจฉัย-staging-แพ็กรูปส่วนตัว-manual) ([#360](https://github.com/Eak-dev/malipang-shop/pull/360)) การมี workflow ไม่ได้แปลว่ารันแล้ว ผลต้องอ้าง run id

#348 มี workflow สำหรับ [UAT เฉพาะรูปลงเวลาที่ยังขาด](03_TEST_AND_CUTOVER_TH.md#uat-เฉพาะรูปลงเวลาที่ยังขาด) ที่ผูกสิทธิ์กับ SHA และรายชื่อที่ Owner อนุมัติ ส่งทีละรูป หยุดเมื่อผลล้มหรือไม่แน่ชัด ต้องมี receipt จากรันจริงเพื่อยืนยันผลรายรูป

ตัวตรวจ `issue348-reader-json-check.yml` ที่เสนอสำหรับ #348 แยกค่า reader ว่าง, JSON ผิดรูปแบบ และ JSON ที่ parse ได้ โดยไม่เปิดเผยค่าและไม่ดึงภาพ ผลเป็นเพียงการตรวจไวยากรณ์ ไม่ยืนยันสิทธิ์ R2; ต้องได้รับอนุมัติ run แยกและผ่าน production environment ดู `docs/03_TEST_AND_CUTOVER_TH.md`

งานต่อของ #348 ในเครื่องทดสอบให้ผู้ใช้เติมข้อมูลที่ขาดในเอกสารสลิปเดิมเมื่อยืนยันการจ่ายได้ จากนั้นตรวจรายการและหมวดใน draft ผู้ใช้ยืนยันหมวด General ที่ระบบเสนอได้ด้วยการเลือกหมวดนั้น แล้วกด Save เอง หากหลักฐานการจ่ายไม่ผ่าน ระบบพักรายการโดยไม่บันทึกค่าใช้จ่าย ดู [ขั้นตอนใน LINE](05_LINE_FLEX_FLOW_TH.md#รูปภาพ) และ [แผนผังหน้า 2](system-flow/system-map.html#p2)

ทางตรวจ [DAILY เดิมของ #296](ISSUE296_EXACT_HELD_DAILY_TH.md#probe-แบบอ่านอย่างเดียวด้วยสำเนาหลังเหตุ) ผูกหลักฐานสำเนาหลังเหตุกับกริดหลักและรุ่น Worker. ทางบันทึกผลย้อนหลังต้องมี pin แยกและ trigger จาก release migration `0068_issue296_historical_daily_audit.sql` จึงบันทึก DAILY, preimage และ audit ใน D1 พร้อมกันโดยคง claim เดิม. ผลตรวจสดต้องอ้างรันจาก Environment production.

Workflow #296 รองรับ `PROBE` → `SETTLE_HISTORICAL` → `INSPECT_HISTORICAL` และ [การจองงานแรกจากหลักฐานย้อนหลัง](ISSUE296_NORMAL_QUEUE_PILOT_TH.md#ส่งต่องานแรกจากหลักฐานย้อนหลัง) ภายใต้คำอนุมัติและ profile แยกกัน. การติดตามงานนอก sealed round ใช้ release schema `0068` และอ่าน audit เดิมเมื่อคำตอบหาย. หาก INSPECT ยืนยันผล SETTLE ไม่ได้ ตัวรันบันทึกเฉพาะสถานะ HTTP, ผล และรหัสขั้นที่อนุญาตตาม [คู่มือ #296](ISSUE296_EXACT_HELD_DAILY_TH.md#ตรวจกริดและบันทึกผลหนึ่งครั้ง). เกณฑ์การเปิด pilot และการกระทบยอดจริงยังอ้างหลักฐาน Production ของแต่ละรอบ.

Worker ที่รองรับ `CHECK_HISTORICAL_SETTLEMENT` ใช้ได้ทั้ง `PROBE` และคำสั่งตรวจใหม่นี้บน profile เดิมที่ปิดสิทธิ์ SETTLE และมีเพียง pin อ่าน. ขั้นตรวจจบที่ `READY_BEFORE_BATCH` หรือ `HELD` โดยไม่ส่ง batch ที่บันทึก D1 และไม่เขียน Sheets. Preflight และ Deploy ของ profile นี้เทียบค่ากับ Worker รุ่นที่รับทราฟฟิก 100% แม้เพิ่ง rollback. ผลตรวจสดต้องอ้างรันที่อนุมัติใน Environment `production`. [ขั้นตอนตรวจ](ISSUE296_EXACT_HELD_DAILY_TH.md#ตรวจความพร้อมก่อน-batch-แบบอ่านอย่างเดียว)

ตัวรัน `CHECK_HISTORICAL_SETTLEMENT_PAIRED` ตรวจจังหวะ `PROBE` ต่อด้วย `CHECK` บน Worker รุ่นเดียวกันขณะปิดสิทธิ์ SETTLE. หากขั้นตรวจซ้ำล้ม ตัวรันรายงานเฉพาะรหัสขั้นและรหัสสาเหตุที่อนุญาต. [ขั้นตอนตรวจ](ISSUE296_EXACT_HELD_DAILY_TH.md#ตรวจความพร้อมก่อน-batch-แบบอ่านอย่างเดียว)

หลัง PROBE สดได้ `MATCHED`, ตัวรัน `SETTLE_HISTORICAL` รอ 65 วินาที แล้วตรวจ main, Worker และอายุ backup ซ้ำก่อนส่งครั้งเดียว. Worker อ่านหลักฐานใหม่ก่อนบันทึกตามเดิม. การตรวจอ่านอย่างเดียววันที่ 29 พ.ย. 2569 พบ Sheets `429` ที่ `FINAL_LEGACY_COVERAGE`. [ผลรัน 46224188833](https://github.com/Eak-dev/malipang-shop/actions/runs/46224188833) · [ขั้นตอนบันทึก](ISSUE296_EXACT_HELD_DAILY_TH.md#ตรวจกริดและบันทึกผลหนึ่งครั้ง)

การซ้อม batch ของ #296 ใช้ SQL ชุดเดียวกับ Worker บน SQLite ที่กู้จาก backup ส่วนตัวที่ระบุ ตรวจผลในธุรกรรมแล้ว rollback. `VERIFIED_ON_COPY` ยืนยันผลบนสำเนานั้น ข้อผิดพลาด HTTP 409 เดิมและการส่ง batch ผ่าน D1 ต้องอาศัยหลักฐานจากรันจริง. [ขั้นตอนซ้อมบนสำเนา](ISSUE296_EXACT_HELD_DAILY_TH.md#ซ้อม-batch-บนสำเนาแยก)

[โหมดเปิด SETTLE สำหรับเหตุเดิม](ISSUE296_EXACT_HELD_DAILY_TH.md#เปิดสิทธิ์บน-worker-สำหรับเหตุเดียว) จำกัด Preflight และ Deploy ด้วย SHA, Worker ที่รับทราฟฟิกทั้งหมด, backup/restore และหลักฐาน D1. อนุญาตให้เปลี่ยนค่าที่ตั้งไว้สี่ชื่อโดยใช้ pin จาก Environment `production`. สถานะการเปิดใช้ต้องอ้างผลรันและ readback ของ Worker จริง.

[โปรไฟล์ pilot หลัง SETTLE](ISSUE296_NORMAL_QUEUE_PILOT_TH.md#ส่งต่องานแรกจากหลักฐานย้อนหลัง) ตรวจผล A, claim เดิมและ ledger ก่อนเปลี่ยนเฉพาะสองค่าเปิด pilot และปิด normal expense recovery. เมื่อ B จบ `FULL_READBACK` ตรวจ DAILY, RAW และ DETAIL กับ D1 บน Worker รุ่นที่จองไว้. ต้องมีผลที่ตรงกันก่อนขยายคิวทีละรายการ.

การกู้การจอง DAILY ที่หยุดก่อนส่งของ #296 ใช้ journal และ marker เดิม จำกัดการส่งด้วยใบรับใน D1 อ่านแถวกับป้ายกลับ แล้วคืนงานเดิมเข้าคิวปกติในขั้นปล่อย claim ผล Production อ้างตามรันและเวลาที่ตรวจจริง [คู่มือกู้ DAILY](ISSUE296_PRE_DISPATCH_DAILY_RECOVERY_TH.md)

เมื่อการอ่านป้ายพักหลัง POST ที่สำเร็จได้ HTTP 429 ในคิวปกติ Worker รอแล้วอ่านป้ายซ้ำได้หนึ่งครั้ง เหตุที่พักไว้แล้วมีทางกู้เฉพาะ claim ซึ่งตรวจ DAILY เดิมและการขาด RAW ก่อนคืนงานเดิมเข้าคิว [คู่มือกู้ป้ายพัก](ISSUE296_PRE_DISPATCH_DAILY_RECOVERY_TH.md#กู้ป้ายพักที่อ่านผลกลับได้-http-429)

ทางเติม RAW สำหรับรายการ DAILY ย้อนหลังวันที่ 21 พ.ย. 2569 ของ #296 ใช้ pin แยกจากใบรับ DAILY ตรวจ source และหลักฐานเดิมก่อนส่ง RAW หนึ่งครั้ง แล้วอ่าน RAW รวมและ clean กลับ งานเดิมยัง REVIEW และ failed job เดิมยัง OPEN ผล Production ต้องอ้างรันจริงจาก Environment `production` [คู่มือเติม RAW](ISSUE296_HISTORICAL_ANCHOR_RAW_TH.md)

หลัง Google ตอบรับการเขียน RAW คิวปกติที่เปิด pacing อ่านผลซ้ำได้หนึ่งครั้งเมื่อหมดเวลา ทางกู้ตรวจ marker และค่าที่เขียนแล้วจากหลักฐานเดิม บันทึก RAW กับ preimage และคืนงานเดิมไปตรวจ FINAL การตรวจสดวันที่ 30 พ.ย. 2569 เวลา 23:07 น. พบ RAW ที่จองหนึ่งแถวและแถวในมุมมองรวมหนึ่งแถว [คู่มือยืนยัน RAW](ISSUE296_PRE_DISPATCH_DAILY_RECOVERY_TH.md#ยืนยัน-raw-ที่เขียนแล้วหลังอ่านผลหมดเวลา)

## ภาพรวมระบบ

ตัวรันคิวค่าใช้จ่ายมีโหมด [RUN_SERIAL](ISSUE296_NORMAL_QUEUE_PILOT_TH.md#run_serial) สำหรับส่งงานหลัง cutover ทีละรายการโดยตรวจแถวเดิมและหลักฐาน D1 ก่อนจองงานถัดไป ดู [แผนผัง](system-flow/serial-expense.svg)

UAT แยกของ #348 ใช้ข้อมูลสมมติ Worker ยืนยันป้ายพัก B1:C1 รับรอง `VIEWS` และปรับสูตรรายงาน `ACTIVATE` อ่านสูตรที่ติดตั้งก่อนบันทึก `ACTIVE` และ `RELEASE` อ่านป้ายพร้อมกลับก่อนปล่อย claim เมื่อได้ `RELEASED` จึงเปิดการบันทึกที่มาของรายการและงานคิวก่อน seed การรันจริงต้องยืนยัน canary ของสมุดเดียวกันก่อน seed เมื่อยืนยัน DAILY แล้ว ขั้น RAW, DETAIL และ FINAL อ่านหลักฐานเดิมจาก D1 และพักชีตทีละขั้นตาม grant และเวลารอ การส่ง RAW หรือ DETAIL ผูกกับ claim เดิมและอ่านใบรับเมื่อตัวรันขาดคำตอบ หลังได้หลักฐานของขั้นนั้นจึงปล่อยป้ายและคืนคิว ขั้น FINAL อ่าน projection และรายงานซ้ำก่อนเก็บหลักฐานใน D1 แล้วตรวจป้ายพร้อมก่อนปิด job รุ่น 1 และ epoch ขั้นส่งซ้ำใช้ตัวรับหลักฐาน D1 เดิมและตรวจรายงานสดก่อน Undo ใบรับรุ่น 2 ตรึง audit, job, revision และ epoch สำหรับอ่านกลับ ขั้นพักก่อนยกเลิก DAILY ตรวจป้ายพร้อมจากใบรับ FINAL แล้วจอง intent เพื่อยกเลิกในชีตครั้งเดียว ถ้าคำตอบขาดให้ตรวจหลักฐานเดิมจากเซลล์ยกเลิกและพัก claim ไว้ เมื่อตรวจป้ายพร้อมกลับครบสองเซลล์จึงปล่อย claim ของ DAILY และคืนคิว ใบรับเดิมอ่านได้เมื่อเริ่ม RAW แล้ว RAW และ DETAIL จอง intent พร้อม journal ใน D1 ส่งหนึ่งครั้ง และอ่าน carrier เดิมก่อนเข้า FINAL ขั้น FINAL ตรวจรายการยกเลิกทั้งสามพร้อมรายงานและป้ายพร้อม บันทึก canary `VERIFIED` แล้วเปิดตัวกั้นรอบจากใบรับใน D1 `DISPATCH_ORIGIN` สร้างเหตุพักหลังส่ง DAILY ของ A จากนั้นเปิดรอบด้วย round identity เดิม `RESERVE_B` อ่าน A ซ้ำแล้วจอง B ลำดับแรกผ่าน D1 และอ่าน audit เดิมเมื่อคำตอบหาย [คู่มือ UAT #348](ISSUE348_ACCEPTANCE_AUDIT_TH.md)

`RUN_SERIAL` นอกรอบผนึกรองรับ UUID และ `sync_<uuid>` จากระบบ โดยผูกกับรหัสงานเดิมใน D1. [ช่องทางรับช่วง B ข้าม Worker](ISSUE296_NORMAL_QUEUE_PILOT_TH.md#รับช่วง-b-ที่จบแล้วบน-worker-รุ่นเดิม) ตรวจ root ที่จบแล้ว, หลักฐานทุกรายการของ B และการจองครั้งเดียวบน Worker ใหม่ก่อนเดินคิวต่อ. เงื่อนไขนี้ใช้กับ root ที่จองจากเหตุเดิม #296 และการตรวจ Production อ้างผลรันแยกตามรุ่น.

ทางกู้เฉพาะ RAW ของ #296/#348 ใช้ Worker ชั่วคราวสำหรับงานเดียวที่ DAILY ผ่านและยังไม่เริ่ม RAW. รันวันที่ 29 พ.ย. 2569 จบ 39 จาก 40 งาน และงานสุดท้ายพักที่ `BEGIN_NOTICE` หลังอ่านป้ายได้ HTTP 429 ก่อนบันทึก stamp กับ identity. PROBE และ RESUME ตรวจป้ายเดิมสดในช่วงเวลาของ claim และ operation จาก D1. RESUME บันทึกหลักฐานป้ายใน CAS ก่อน RAW ครั้งเดียว. หลัง FINAL ให้คืน Worker รุ่น bridge แล้วใช้ FINISH_PILOT ยืนยันงานเดิมก่อน deploy โปรไฟล์ปกติ. [ผลรัน](https://github.com/Eak-dev/malipang-shop/actions/runs/46258490423) · [ขั้นตอนกู้ RAW](ISSUE296_NORMAL_QUEUE_PILOT_TH.md#กู้เฉพาะ-raw-ของงานที่พัก)

ในรอบทดลองที่ผนึกรายการ `ADVANCE_ONE` ตรวจหลักฐานจบ v2 ของงานก่อนหน้าภายในธุรกรรมจอง เพื่อให้ `RECOVER_ROUND` อ่านสิทธิ์ของงานถัดไปจาก D1 ได้เมื่อคำตอบหาย ดู [ลำดับตรวจ B ก่อนจอง C](system-flow/serial-sequence.md#4-ตรวจ-b-จากชีตจริงก่อนส่งสิทธิ์ให้-c)

UAT แยก #348 รับช่วง C จากใบรับปิด B หรือใบรับพัก B ก่อนเขียน C ตรวจ DAILY, RAW, DETAIL ตามลำดับ และ FINAL กับรายงานก่อนคืนป้ายพร้อมและปิดงาน ใบรับเดิมเปิดอ่านได้เมื่อ Worker เปลี่ยนรุ่น `READ_ROUND_EVIDENCE` อ่านผลรายสมาชิกและสิทธิ์จาก D1 ตามรอบเดิม [คำสั่งและหลักฐาน UAT](ISSUE348_ACCEPTANCE_AUDIT_TH.md#ติดตาม-c-และตรวจหลักฐานของรอบ)

เมื่อกลับเข้ารอบ #348 หลังคำตอบการส่งต่อหรือปิดรอบหาย `RECOVER_ROUND` อ่านประวัติการจอง D1 ของรอบเดิมได้ระหว่างที่ยังตรวจหลักฐานการกันผู้เขียนใน Sheets ให้ติดตาม C เมื่อมีสาย B → C ที่ตรวจได้ หรือพักไว้เมื่อผลยังไม่แน่ชัด รอบ CLOSED แสดงผลที่บันทึกไว้ได้ข้ามรุ่นด้วยคำสั่งอ่านครั้งเดียว ดู [คู่มือคิวทดลอง](ISSUE296_NORMAL_QUEUE_PILOT_TH.md) และ [ลำดับรับช่วง](system-flow/serial-sequence.md#5-รับช่วงเมื่อรอบหยุด)

ผลจบรอบของ [งานทดลองคิวปกติ #296](ISSUE296_NORMAL_QUEUE_PILOT_TH.md) ตรวจหลักฐานการพักรายการเดิมและแถวเป้าหมายของงานใหม่ก่อนรายงานผล

ร่าง [Issue #348: ตรวจเกณฑ์](ISSUE348_ACCEPTANCE_AUDIT_TH.md) มีการทดสอบ local `final-whole` ที่ให้ RUN_SERIAL เปิดรอบ พัก B ส่งสิทธิ์ C แบบจำลอง แล้วให้ Worker ทำ DAILY, RAW, สอง DETAIL และ FINAL ก่อนบันทึกผลจบรอบ; provider readback, notice, backup, oracle และ fence เป็น mock. round-mode ทดลองต้องฉีด local identity store และบันทึก marker ก่อน SETTLE/OPEN; marker เดิมหรือไม่ชัดต้องหยุด ไม่ถือ LIST_OPEN ว่างเป็นสิทธิ์เริ่มรอบใหม่. CLI/workflow ปกติไม่มี store จึง fail closed. ผล full check 2,565 ผ่าน, 0 ล้มเหลว, 6 ข้าม และ dry-run exit 0 เป็นผลก่อนเพิ่ม durable identity และต้องตรวจซ้ำ. **ยังไม่รับงาน #348**: หลักฐาน mock ไม่พิสูจน์สถานะ Production หรือการหยุด writer ภายนอก และการเขียน Google/D1 จริงหรือปล่อยรุ่นต้องมี authority และ gate แยกตาม #296; barriers ยังคงปิดโดยปริยาย.

ร่าง #348 ตรวจหลักฐาน B หลังพัก ถ้าขัดกันก่อนเซ็น context เป็น null และงดจอง ถ้าขัดกันหลังเซ็นก่อนส่ง batch ให้คืน HELD หากพบใน batch จะ rollback และเก็บ claim เดิม เมื่อได้ UNCERTAIN ให้หยุดจอง ตรวจหลักฐานเดิม และห้ามส่งซ้ำ ดู [ลำดับรอบจำลอง](system-flow/serial-sequence.md#6-รอบจำลอง-348-พัก-b-จอง-c-และบันทึกผล)

ระบบรับงานจาก LINE OA และ Back Office ผ่าน Cloudflare Worker โดยมี D1 เป็น operational source of truth, Google Sheets เป็นส่วนรายงานและงานปฏิบัติการ, R2 เก็บหลักฐานส่วนตัว และ Queue ช่วยประมวลผลงานเบื้องหลัง ระบบครอบคลุมค่าใช้จ่าย, การลงเวลา, กะ, Payroll, สิทธิ์ผู้ใช้, ข้อมูลภาพ และรายงานของเจ้าของ

- ภาพรวมและวิธีพัฒนา: [README](../README.md), [architecture](07_ARCHITECTURE_AND_OPERATING_MODEL_TH.md), [roadmap](11_IMPLEMENTATION_ROADMAP_TH.md)
- LINE: [flow](05_LINE_FLEX_FLOW_TH.md); expense และบัญชี: [sheet mapping](02_SHEET_MAPPING_TH.md), [expense contract](20_V12_EXPENSE_V2_CONTRACT_TH.md)
- ความเชื่อถือได้ของการซิงก์รายจ่ายและข้อจำกัดการกู้เหตุ 15 พ.ย. 2569: [ผลตรวจและขอบเขต](SYNC_RELIABILITY_INCIDENT_20261115_TH.md)
- ต้นแบบ local เท่านั้นสำหรับ [นับ D1 และ queue ต่อ invocation](INVOCATION_BINDING_BUDGET_WIP.md); ยังไม่ได้เชื่อม Worker หรือเปิดใช้งาน
- พนักงานและ Payroll: [นโยบายค่าแรง](14_PAYROLL_POLICY_WAGE_HISTORY_AND_FIXED_OT_TH.md), [release Payroll](16_WEDNESDAY_PAYROLL_RELEASE_TH.md); สิทธิ์: [identity/access](19_V11_IDENTITY_ACCESS_TH.md)
- [#408](https://github.com/Eak-dev/malipang-shop/issues/408) เพิ่มการตรวจคีย์และสูตรที่แถว Payroll ก่อนส่งไปยัง Sheets. งานที่ยืนยันแถวไม่ได้พักเฉพาะรายการ การอ่านสะดุดชั่วคราวรอลองใหม่ตามเวลา. [ขั้นตอนกระทบยอดย้อนหลัง](04_OPERATIONS_TH.md#payroll-sheet-history)
- ปฏิบัติการและ release: [operations](04_OPERATIONS_TH.md), [release/cutover](08_RELEASE_AND_CUTOVER_PLAN_TH.md), [การทดสอบ](03_TEST_AND_CUTOVER_TH.md)
- การตรวจตัวประเมินข้อความค่าใช้จ่ายบน Production ใช้ [workflow สำหรับข้อมูลจำลอง](03_TEST_AND_CUTOVER_TH.md#ทดสอบตัวประเมินข้อความค่าใช้จ่ายบน-production) โดยผ่านผู้อนุมัติของ GitHub Environment
- ระบบ Legacy: [สถานะ Apps Script](06_LEGACY_APPS_SCRIPT_STATUS_TH.md), [แผนปิดตามขั้นตอน](17_LEGACY_APPS_SCRIPT_STAGED_SHUTDOWN_TH.md)
- เว็บหลังบ้าน: [Epic #175](https://github.com/Eak-dev/malipang-shop/issues/175) และงานย่อยที่เชื่อมโยง

## ดูสถานะและประวัติปัจจุบัน

- [Issues ที่เปิด](https://github.com/Eak-dev/malipang-shop/issues?q=is%3Aissue+is%3Aopen): งานค้าง ขอบเขต และการตัดสินใจ ดูวันที่และสถานะจริงของแต่ละเรื่อง
- [Pull requests ที่เปิด](https://github.com/Eak-dev/malipang-shop/pulls?q=is%3Apr+is%3Aopen): งานที่เสนอและผล review; draft หรือ merge ไม่เท่ากับ deploy
- [ประวัติ main](https://github.com/Eak-dev/malipang-shop/commits/main/): ติดตาม commit และ diff ว่าเพิ่ม แก้ หรือลบอะไร
- [GitHub Actions](https://github.com/Eak-dev/malipang-shop/actions): ผล CI และ release; เทียบ SHA กับหลักฐาน provider ทุกครั้ง
- Production/D1 และผู้ให้บริการ: สถานะที่ใช้งานจริง ณ เวลาที่ตรวจแบบอ่านอย่างเดียว ดูหลักฐานตามลำดับใน AGENTS.md อย่าใช้เอกสารหรือข้อมูลเก่าแทนสถานะสด

ตัวอย่างงานที่ยังต้องตรวจสถานะจากแหล่งจริง: [#248 Sheets Sync](https://github.com/Eak-dev/malipang-shop/issues/248), [#251 Sync Health](https://github.com/Eak-dev/malipang-shop/issues/251), [#242 Payroll Policy](https://github.com/Eak-dev/malipang-shop/issues/242), [#249 Classification](https://github.com/Eak-dev/malipang-shop/issues/249) และ [#175 Web](https://github.com/Eak-dev/malipang-shop/issues/175). รายการนี้ไม่ใช่รายการงานทั้งหมด

## กติกาอัปเดตสำหรับทุกฟีเจอร์

- ทุกงานหรือแชทใหม่ให้อ่าน `AGENTS.md` แล้วอ่านไฟล์นี้ก่อนเริ่มแก้ไข
- ทุกฟีเจอร์ใหม่ให้อัปเดตไฟล์นี้ในชุดการเปลี่ยนแปลงเดียวกัน โดยสรุปความสามารถสั้น ๆ และเชื่อมไปยังเอกสารหรือ Issue ที่เป็นหลักฐาน
- เมื่อแก้หรือลบฟีเจอร์ เปลี่ยนโครงสร้าง การตั้งค่า หรือพฤติกรรมปฏิบัติการที่มีผลต่อภาพรวม ให้ตรวจและปรับหัวข้อที่เกี่ยวข้องในชุดงานเดียวกัน บันทึกรายละเอียดใน PR/commit และเอกสารเฉพาะระบบ
- หากงานไม่มีผลต่อข้อมูลในไฟล์นี้ ให้ระบุเหตุผลในสรุปงาน ไม่สร้างข้อความที่ไม่จำเป็น สถานะ Production ต้องระบุเวลาตรวจและหลักฐานจริง หรือระบุ UNKNOWN
- กติกานี้ให้ผู้พัฒนาหรือ agent ที่ทำงานอัปเดตระหว่างทำงาน ไม่ใช่ระบบ background ที่แก้ไฟล์ได้เอง และไม่รับประกันว่าแหล่งข้อมูลภายนอกจะตรงเสมอ

## งานซิงก์รายวันแบบต่อเนื่องที่กำลังพัฒนา

ขั้นตรวจ [DAILY ของงานค้าง #296](ISSUE296_EXACT_HELD_DAILY_TH.md) เทียบหลักฐานจากชีตและ D1 และบันทึกผลเฉพาะ projection กับ preimage แบบ atomic โดยคง REVIEW และ failed job เดิมไว้ สถานะ Production ต้องตรวจแยกจากการมีโค้ดใน repository.

[การทดลองงานเดียวในคิวปกติ](ISSUE296_NORMAL_QUEUE_PILOT_TH.md) รองรับรับช่วงป้ายพักจากงานเดิมที่ยืนยัน DAILY แล้วด้วย transaction เดียว และจำกัดการเปิด epoch สำหรับค่าใช้จ่ายที่ระบุและต้องตรวจแถวจริงก่อนขยายงาน


มี [ตัวส่งรายงานค่าใช้จ่ายเดือนปัจจุบันจาก D1](ISSUE296_MONTHLY_D1_PREVIEW_TH.md) สำหรับ #296 ซึ่งพักค่าใช้จ่ายรุ่นที่ผูกกับล็อกเดิมและคัดรายการพร้อมและเพิ่มแถวครั้งละหนึ่งรายการ; PREVIEW ที่พักตรวจมีการวินิจฉัยขั้นและคำขอย่อยของ grid แบบไม่เปิดเผยข้อมูล เพื่อหาสาเหตุโดยไม่ให้สิทธิ์เขียนเพิ่ม. สถานะใน repository ไม่ใช่หลักฐานว่า Production deploy หรือเขียนชีตแล้ว.

[PR #291](https://github.com/Eak-dev/malipang-shop/pull/291) ภายใต้ work item [#292](https://github.com/Eak-dev/malipang-shop/issues/292) (แทน PR #289 ที่ปิดแล้ว) เตรียมตัวเขียนชีตรายวันแบบเพิ่มแถวและหลักฐานสำหรับตรวจยืนยันผลเขียนที่ตอบกลับไม่แน่ชัดของ DAILY, RAW, DETAIL และการยกเลิก หลักฐานนี้ใช้ยืนยันผลที่ตรวจพบเท่านั้น และยังไม่อนุญาตส่งซ้ำจากการไม่พบข้อมูล ตัวกู้ยังไม่เชื่อมวงจรปลดสถานะและยังต้องตรวจผลรายงาน งานค้าง ตัวเขียนอื่น และทดสอบ Production ก่อนเปิดใช้ รายละเอียดและสถานะล่าสุดอยู่ใน PR

ข้อจำกัดการ release ของ candidate นี้ (ตรวจ 17 พ.ย. 2569 ยังไม่ได้ deploy หรือรัน migration บน Production): ต้องรัน migration `0024`–`0061` ก่อน deploy Worker เพราะการเลือกงานใน batch ผสมอ่านตาราง `workbook_batch_fairness` (0051) และการแจ้งเหตุใช้ schema `0025`; migration `0048` และ `0055` รันซ้ำเองไม่ได้และพึ่ง ledger ของ D1. พฤติกรรมที่เคยเปลี่ยนโดยไม่มี flag ถูกย้ายไปอยู่หลัง flag ที่ปิดเป็นค่าเริ่มต้นแล้ว (ไม่ตั้งค่า = เหมือน main): `EXPENSE_SAVED_SYNC_NOTE_ENABLED` (ข้อความบนการ์ด LINE หลังบันทึก), `EXPENSE_FORCE_RECONCILE_HOLD_ENABLED` (force reconcile ไม่ส่งงาน `EXPENSE`), `STABLE_REDRIVE_HOLD_ENABLED` (พักงาน `FAILED`/lease หมดอายุเป็น `REVIEW` และปฏิเสธ terminal override ของ admin), `WORKBOOK_BATCH_FAIRNESS_ENABLED` (สลับคิวด้วยตาราง 0051) `SYNC_ALERT_DURABLE_ENABLED` (แจ้งเหตุ DLQ แบบ durable) และ `STABLE_SCOPED_REVIEW_ENABLED` (พักเฉพาะงานแทนทั้ง workbook และใช้ review_reason แบบเจาะจง). Redrive hold ครอบคลุมการ claim ของงานที่ส่งซ้ำจากคิวด้วย. แผน release อยู่ใน [#296](https://github.com/Eak-dev/malipang-shop/issues/296) และ [runbook](SYNC_RELEASE_RUNBOOK_TH.md); รายการ R1–R7 ของ #292 แก้แล้วในโค้ด: แจ้งเหตุ durable ต้องมี `SYNC_ALERT_DURABLE_SINCE` และลบ incident ที่ปิดแล้วตาม `SYNC_ALERT_INCIDENT_RETENTION_DAYS`, migration `0048`/`0055` รันซ้ำได้ยกเว้นการเพิ่มคอลัมน์ (มี `scripts/migration-forward-fix.mjs`), route วินิจฉัยต้องเปิด `EXPENSE_PROVIDER_DIAGNOSTIC_ENABLED`, การอ่าน activation marker ที่ล้มชั่วคราวจะ retry. ค่าใช้จ่ายที่เขียนชีตไม่ได้ก่อนส่งคำขอจะถูกพักรอคนตรวจ ไม่ถูกยกเลิกเอง เว้นแต่ตั้ง `UNWRITTEN_EXPENSE_AUTO_CANCEL_ENABLED=true` (#296 ข้อ 7). ห้าม deploy `wrangler.continuous-notice.jsonc`. หลักฐาน: เทสต์ต้นฉบับของ main ใน `tests/main-parity-*.test.mjs` และ `tests/default-off-behaviour-flags.test.mjs`. ส่วนที่ยังต่างจาก main แม้ flag ปิดและยังไม่ได้พิสูจน์ความเท่ากันทุกกรณี: การบันทึก outbox ของงานที่ถูกพักใน batch เดียวรวมเป็น D1 batch, cron อ่าน schema เพิ่มก่อนข้ามงานที่ flag อื่นปิด และ trigger แจ้งเหตุของ migration 0025 จะบันทึก incident เมื่อรัน migration แล้ว. เครื่องมืออ่านสถานะและสำรอง/ซ้อม migration ถูกถอดจาก PR #291 และเสนอใหม่ใน [#293](https://github.com/Eak-dev/malipang-shop/issues/293): workflow `prod-ops-readonly.yml` สั่งรันด้วยมือจาก `main` ผ่าน environment `production` ที่ต้องอนุมัติ, token อยู่เฉพาะ step ที่รัน wrangler, log ไม่มีตัวเลขของ Production: `scripts/prod-ops-snapshot.mjs` พิมพ์ชื่อ migration ที่ apply แล้ว/ค้าง, ชื่อตาราง, ช่วงจำนวนงานผิดปกติ (0 / 1-9 / 10+), สถานะ recovery epoch และเงื่อนไขอื่นของ `START_REVIEW` (งาน PROCESSING, journal การเขียน, recovery operation, operator, report attempts) เป็นสถานะ + ช่วงจำนวน หรือ `TABLE_ABSENT` เมื่อ migration ยังไม่สร้างตาราง และผลเทียบ Worker version กับ SHA-256 ของรหัสที่คาดไว้ (MATCH/MISMATCH/NOT_CHECKED; input เป็น hash เพราะ Actions พิมพ์ env ของทุก step ลง log) ผ่าน allowlist คอลัมน์ต่อ query; rehearsal พิมพ์เฉพาะผ่าน/ไม่ผ่านต่อขั้นและชื่อ migration และเนื่องจาก export ของ D1 บล็อกคำขออื่นระหว่างทำงาน ต้องรันในช่วงเงียบที่ระบุใน Production Change Issue และ `scripts/prod-ops-backup-rehearsal.sh` เขียน R2 เฉพาะเมื่อเลือก `write_backup`. การรันจริงต้องมี Production Change Issue แยก.

แผนขั้น 6 ของ [#296](https://github.com/Eak-dev/malipang-shop/issues/296) ให้ปิด Cutover Operator, Prewrite Review และ VIEWS Incident Recovery หลัง RELEASE ก่อนเปิด Continuous Daily และ Canary โดยคง Recovery Gate ระหว่างทดสอบ; สถานะ Production ต้องตรวจสดจากผู้ให้บริการและหลักฐาน release ในแต่ละรอบ ดู [runbook](SYNC_RELEASE_RUNBOOK_TH.md).

ขั้น 6 เตรียม workflow Canary แบบ manual ทีละ action ผ่าน production environment พร้อม SHA/version guard และ D1 readback; ผลที่ไม่แน่ชัดต้องหยุดตรวจ ไม่ retry อัตโนมัติ. Workflow เป็นช่องทางปฏิบัติการ ไม่ใช่หลักฐานว่า deploy หรือ Canary ผ่านแล้ว.

Backup rehearsal รองรับสำเนาหลัง cutover ACTIVE และปล่อย claim โดยทดสอบ synthetic claim และการเขียน projection บนสำเนาที่ restore เท่านั้น พร้อมพิสูจน์ว่า trigger ปฏิเสธเป้าหมายแท็บเดิม; สถานะ activation อื่นที่ไม่รองรับต้องหยุด ไม่ใช่หลักฐานว่า Production พร้อมใช้งาน.

ตัวตรวจ report health ยอมรับเฉพาะการที่ Google ตัดอัญประกาศชื่อแท็บ ASCII ที่กำหนด โดยสูตรรวมยังเทียบกับสูตรเป้าหมายและสูตรรายงานแต่ละเซลล์ยังต้องมี SHA-256 ตรง manifest ฉบับสมบูรณ์; ดู [runbook](SYNC_RELEASE_RUNBOOK_TH.md). การแก้โค้ดนี้ไม่ปล่อย workbook REVIEW หรือยืนยันว่า Production หายจาก incident.

การกู้ Canary สังเคราะห์ที่ติดก่อนเขียนรายวันมี operator เฉพาะรายการ พร้อมหลักฐานก่อนส่งและการตรวจผลแบบไม่ retry อัตโนมัติ; ขอบเขต เงื่อนไขและลำดับอยู่ใน [runbook incident](ISSUE296_UNWRITTEN_CANARY_RECOVERY_TH.md). การมีโค้ดหรือ config ใน main ไม่ใช่หลักฐานว่าได้รับอนุมัติหรือดำเนินการใน Production แล้ว.

ขั้นถัดไปของ #296 เตรียมปิด Canary operator และ incident recovery operator หลัง Canary ผ่าน โดยคง recovery gate จนตรวจจบและอนุมัติขั้นปล่อยคิว; การเปลี่ยน config ใน repository ไม่ใช่หลักฐานว่า Canary ผ่านหรือ Production เปลี่ยนแล้ว.

ขั้นปล่อยคิวของ #296 เตรียมปิด recovery gate หลัง Canary และขั้นปิด operator ผ่าน พร้อมคง pacing และ continuous daily; งาน Undo ที่ยังไม่เคยส่งและมีรายการเดิมอยู่ REVIEW โดยไม่มี journal หรือ row index จะถูกพัก REVIEW ก่อนถือ workbook เพื่อไม่ให้ล็อกงานอื่น และยังต้องตรวจผลรายการเดิมแยกตาม [runbook](SYNC_RELEASE_RUNBOOK_TH.md). ต้องตรวจ claim, epoch, journal, failed jobs และผลกระทบ HR/payroll สดก่อน deploy; config ใน repository ไม่ใช่หลักฐานว่าร้านกลับมาใช้งานแล้ว.

การพักเฉพาะรายการที่ยังไม่เขียนใช้แถวที่ `UPDATE ... RETURNING` ส่งกลับเป็นหลักฐาน แทนจำนวนการเปลี่ยนแปลงรวม trigger ของ D1; การแก้จุดนับไม่ปล่อย workbook claim ที่ค้างอยู่และไม่พิสูจน์ผลการกู้ incident ใน Production.

หลังขั้นกู้ incident แบบจำกัดเฉพาะ claim และงานที่ตรึงด้วย hash แผน cleanup นำ operator ชั่วคราวออกและปิด recovery gate โดยคงตารางหลักฐานที่ลบไม่ได้; รายละเอียดใน [incident runbook](ISSUE296_SCOPED_HOLD_INCIDENT_TH.md). โค้ดหรือ config ใน main ไม่ใช่หลักฐานว่า Production กู้สำเร็จหรือคิวกลับมาทำงาน.

## ก่อนเริ่มและเมื่อส่งต่องาน

1. ตรวจ branch, HEAD, uncommitted work และผู้ที่กำลังเขียน worktree ก่อนแก้ไข จากนั้นทำตาม Canonical Main Gate และ task authority ใน AGENTS.md
2. อ่านเอกสารเฉพาะระบบ ตรวจ issue, PR, CI และสถานะ Production เมื่อเกี่ยวข้อง ระบุเวลาตรวจ, SHA/version และข้อมูลที่ยัง UNKNOWN
3. เมื่อมีการเปลี่ยนพฤติกรรมหรือ configuration ให้อัปเดตเอกสารที่เกี่ยวข้องใน PR เดียวกัน; บันทึกสิ่งที่เพิ่ม แก้ ลบ ผลทดสอบ และสถานะ deploy ใน PR/issue ตามสิทธิ์และกติกา repository
4. ส่งต่อด้วยสรุปสั้น: เป้าหมาย, สถานะที่มีหลักฐานพร้อมเวลา, SHA/version, งานที่เหลือ, ข้อห้าม และลิงก์หลักฐาน ห้ามเก็บ credentials, PII หรือ Production payload ใน Git
5. ลดการทำงานซ้ำโดยใช้ผลตรวจเดิมที่ตรงกับ SHA และสภาพปัจจุบัน แต่ไม่ข้ามการตรวจที่จำเป็นหรือกล่าวว่าผ่านเมื่อไม่มีหลักฐาน

หากข้อมูลขัดกัน ให้ยึดลำดับหลักฐานใน AGENTS.md และตรวจความต่างก่อนเปลี่ยน Production; สถานะ issue หรือเอกสารเป็น snapshot ไม่ใช่หลักฐานว่า deploy สำเร็จหรือระบบใช้งานได้ในขณะนั้น

## จุดทำงานหลักของ #248

เลือก `codex/restore-daily-sheet-sync-248` เป็น selected/staging primary จาก canonical main สำหรับงานกู้ Sheets Sync #248 ตาม [แผนและหลักฐาน](ISSUE248_PRIMARY_BRANCH_TH.md) และ [source dispositions](issue248-consolidation.json). ผลของ 19 branch ที่ merge แล้วได้รับผ่าน main; รอบนี้ไม่มี runtime/config หรือฟีเจอร์อื่นเพิ่ม. Work item ยังเป็น MIGRATION_PENDING เพราะงานค้างและ writer handoff ยังไม่ครบ ไม่ได้หมายความว่า branch เก่าพร้อมลบหรือ Production ผ่าน acceptance. ตรวจ base/SHA และแผนล่าสุดจาก PR/ทะเบียนก่อนทำงานต่อ.

## ตรวจ branch และ issues ทั้ง repo — 14 พ.ย. 2026

Ownerอนุมัติ audit/preserve/deleteเฉพาะremoteที่ไม่ใช้งานโดยไม่เปลี่ยนProduction ตาม [ขอบเขตและขั้นตอน](REPO_BRANCH_CLEANUP_TH.md), [branch audit](repo-branch-audit-20261114.json) และ [สถานะissues](issue-status-20261114.json). งานไม่รวม/PRเปิด/ผู้ใช้งานและ#248ที่ยังไม่ส่งมอบต้องรักษาไว้; เป้าหมาย1branchไม่ใช่อำนาจdiscardงานค้างหรือforce-merge. อ่านlivecountsและdeletionevidenceล่าสุดก่อนดำเนินการต่อ.

ผลcleanupรอบ14พ.ย.: ลบremoteเดิม76รายการและยืนยันabsenceครบ, คงbaseline57รายการเพื่อรักษางานจำเป็น. Deliverybranchชั่วคราวจะปลดหลังmerge; จำนวนสดและreceiptสุดท้ายดู [#282](https://github.com/Eak-dev/malipang-shop/issues/282). Goal1branchยังpending, ไม่มีProductionmutation.

## เคลียร์28branchที่รวมแล้ว — รอบส่งมอบ14พ.ย.2026

ตรวจเฉพาะ28integratedrefsตามOwnerสั่งในtask282 จากmain a4ca593. [ผลhandsoffรายbranch](integrated28-handoff-20261114.json):แชท#248ส่งมอบremote16refsแต่g6a-gate-onยังติดdamagedstore จึงเตรียม15refs;อีก13รายการคงไว้รอDeveloper/historicalowner/unknownstoreหรือprimaryที่ยังใช้. ไม่แก้featurecode, ไม่ลบlocalworktrees, ไม่เปลี่ยนProduction/scheduler. ตรวจexecutionล่าสุดใน#282ก่อนใช้snapshotเป็นสถานะสด.

ผลรอบส่งมอบ28branch: ลบremoteเพิ่ม15รายการแบบatomic/expectedSHAและตรวจabsenceแล้วเมื่อ2026-11-14T12:30:43.988009+00:00. อีก13รายการคงไว้พร้อมowner/หลักฐานที่ขาดในรายงาน; localworktrees/ไฟล์ค้างยังอยู่ครบ ไม่เปลี่ยนProduction. Deliverybranchชั่วคราวจะปลดหลังmergeผลส่งมอบ ดูจำนวนสด/receiptล่าสุดใน#282.

การตรวจ prefix ของ notice-close ใช้ `substr` แทน `GLOB` เพื่อรองรับขีดจำกัด pattern ใน Cloudflare D1 โดยคง guard เดิม; รายละเอียดการพิสูจน์และข้อควรระวังอยู่ใน [incident #296](ISSUE296_DAILY_CANARY_INCIDENT_TH.md). สถานะ Production ต้องตรวจจากผู้ให้บริการ.

Canary RAW ที่มี timeout มีทางกู้แบบ positive-only เฉพาะรายการ โดยไม่ส่งข้อมูลรายงานซ้ำและไม่เปิด review ทั่วไป ดู [incident #296](ISSUE296_DAILY_CANARY_INCIDENT_TH.md); การมีโค้ดไม่ยืนยันผล Production.

การปิด notice ตรวจผลลบ claim โดยรองรับจำนวน D1 ที่รวม trigger ปิด alert พร้อมคง guard จำนวน claim โดยตรง; รายละเอียดอยู่ใน [incident #296](ISSUE296_DAILY_CANARY_INCIDENT_TH.md).

การจบงานค่าใช้จ่ายและ Undo รองรับจำนวน D1 ที่รวม trigger ปิด alert โดยคง unique job และ guards เดิม ดู [incident #296](ISSUE296_DAILY_CANARY_INCIDENT_TH.md).

Canary ที่ job COMPLETED แต่ claim ยัง REVIEW จาก D1 นับ alert มี operator เฉพาะรายการพร้อม positive provider proof และ notice intent แบบไม่ retry; ดู [incident #296](ISSUE296_DAILY_CANARY_INCIDENT_TH.md). โค้ดและเทสต์ไม่ใช่หลักฐานว่า Production กู้เสร็จ.

Canary Undo RAW ที่มี timeout มีทางกู้ positive-only เฉพาะรายการ โดยไม่ส่ง Undo ซ้ำ ดู [incident #296](ISSUE296_DAILY_CANARY_INCIDENT_TH.md); สาเหตุ timeout เชิงลึกและ Production status ต้องตรวจสด.

ตัวเขียน DAILY ตรวจ readback เมื่อท้ายกริดว่างได้ทั้งกรณีกริดเพิ่มหนึ่งหรือสองแถว โดยตรวจแถวส่วนเกินว่างทุกคอลัมน์และตรวจ digest ของกริดก่อนเขียนซ้ำก่อนยืนยัน journal; ดู [incident #296](ISSUE296_DAILY_CANARY_INCIDENT_TH.md). โค้ดไม่กู้รายการที่ค้างอยู่เองและไม่ยืนยันสถานะ Production.

การอ่านตรวจผล RAW หลัง POST ตอบรับใช้ deadline อย่างน้อย 45 วินาทีโดยไม่ retry การเขียน; รายละเอียดและข้อจำกัดอยู่ใน [incident #296](ISSUE296_DAILY_CANARY_INCIDENT_TH.md).

เมื่อเปิด scoped review ในโปรไฟล์คิวปกติ งานยืนยันและ Undo ของรายการที่ยกเลิกก่อน continuous cutover จะเข้ารอตรวจพร้อมกัน หากทั้งคู่ยังไม่ถือ lease ไม่มีงานเขียนหรือ index และไม่มีหลักฐาน admission การพักเกิดใน D1 ก่อนรับสิทธิ์เขียนไฟล์ คงรายการธุรกิจเป็น `CANCELLED` และเก็บเหตุ `CONTINUOUS_CANCEL_PRE_CUTOVER_REVIEW` ดู [ลำดับงาน #296](system-flow/serial-sequence.md#9-พัก-undo-ก่อนถือสิทธิ์เขียนไฟล์)

เหตุ #296 ที่ Undo ก่อน cutover ถือ workbook claim ไปแล้วมีตัวกู้เฉพาะเหตุ ตัวกู้ต้องผ่านการตรวจรายการ รุ่น บันทึก Undo ตัวระบุในชีต แถวเก่าที่เกี่ยวข้อง และสูตรรายงาน แล้วจองสิทธิ์ส่งป้ายหนึ่งครั้ง เมื่ออ่านป้ายพร้อมที่มีตราเฉพาะรอบได้ จึงพักงานยืนยันใน `REVIEW` และปิด claim ด้วย D1 batch เดียว งาน Undo คงหลักฐานเดิม. ดู [runbook การกู้](ISSUE296_NORMAL_QUEUE_PILOT_TH.md#กู้-claim-ของ-undo-ก่อน-continuous-cutover-หนึ่งรายการ) และ [sequence 10](system-flow/serial-sequence.md#10-กู้-claim-ของ-undo-ก่อน-continuous-cutover). การมีตัวกู้ใน `main` เป็นหลักฐานฝั่งซอร์ส สถานะเปิดใช้ต้องตรวจ Worker ที่รับทราฟฟิกจริง.

#296 มีทางคืนคิวค่าใช้จ่ายรุ่น 1 ที่พักก่อนย้ายแท็บโดยใช้โปรไฟล์ชั่วคราวและรายการที่อนุมัติแบบระบุ ID เมื่อหลักฐานฝั่ง D1 และชีตผ่าน เจ้าหน้าที่จึงบันทึกการรับงานเดิมกลับเป็น `PENDING` ใน D1 เมื่อคืนโปรไฟล์ปกติ คิวจะเขียนและตรวจ DAILY, RAW, DETAIL และ FINAL โดยคงธุรกรรมเดิม ดู [ขั้นตอน Production](ISSUE296_NORMAL_QUEUE_PILOT_TH.md#คืนคิวค่าใช้จ่ายที่พักก่อนเปลี่ยนแท็บ) และ [แผนผังหน้า 3](system-flow/README.md) ผล Production ต้องอ้างอิงการกระทบยอดสด

เมื่องานที่รับแล้วพักในขั้นก่อนเขียนที่ครั้งที่ 2 ทางกู้ #296 ใช้ `REPROBE` อ่านหลักฐานใหม่ แล้วคืนงานเดิมด้วย `RESUME` และใบรับใน D1 หลังตรวจขอบเขตและหลักฐานการเขียนที่ต้องว่าง ดู [ขั้นตอนคืนงานประวัติ](ISSUE296_NORMAL_QUEUE_PILOT_TH.md#คืนคิวค่าใช้จ่ายที่พักก่อนเปลี่ยนแท็บ)

กรณี #296 ที่ Google ตอบ 429 หลังป้ายพักและก่อนจอง RAW ใช้ pin ของ claim ที่มี DAILY ยืนยันแล้ว ตรวจ RAW/DETAIL ที่ต้องว่างและป้ายพักเดิม แล้วคืนคิวด้วยป้ายและใบรับเฉพาะรอบ ดู [ขั้นตอนกู้ RAW ก่อนเขียน](ISSUE296_PRE_DISPATCH_DAILY_RECOVERY_TH.md#กู้-raw-ที่พักก่อนเขียนหลัง-http-429)

#296 มีทางตรวจ DETAIL ที่ปรากฏในชีตขณะ D1 ยังมีใบจอง เมื่อ lease สิ้นสุดและงานเดิมเข้ารอตรวจแล้ว ให้ยืนยันแถวจากหลักฐานเดิม บันทึก preimage และคืนคิวอีกครั้ง [ขั้นตอนหลัง lease หมด](ISSUE296_PRE_DISPATCH_DAILY_RECOVERY_TH.md#ยืนยัน-detail-หลังสิทธิ์เขียนหมดอายุ)

ทางกู้ #296 สำหรับงาน FINAL ที่ `COMPLETED` แล้วตรวจแถวรายงานเดิมและส่งเฉพาะป้ายพร้อมหลังระยะรอการประมวลผล เมื่ออ่านตรากลับจึงปล่อย claim ให้คิวรายการอื่นทำงานต่อ [ขั้นตอนคืนป้าย](ISSUE296_PRE_DISPATCH_DAILY_RECOVERY_TH.md#คืนป้ายของงานที่จบแล้ว)
