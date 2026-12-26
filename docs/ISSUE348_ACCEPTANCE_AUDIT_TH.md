# Issue #348: ตรวจเกณฑ์ในชุดงานร่าง

## เตรียม UAT แยก · 30 พฤศจิกายน 2569

ขั้นแรกเตรียมการเก็บ `roundId` ใน D1 ของ UAT โดยผูกคีย์รันกับ digest ของกรณีทดสอบ ชื่อคีย์และ scope ต้องคงเดิมเมื่ออ่านคืนหลังตัวรันหรือ Worker ถูกแทนที่ การจองที่สำเร็จครั้งแรกคืน `FRESH` คำขอซ้ำที่ scope ตรงคืน `EXISTING` พร้อม `roundId` เดิม ถ้า scope ต่างกันให้หยุดที่ `SCOPE_CONFLICT` หากคำตอบหาย ให้เรียก `/round-identity/read` แบบอ่านอย่างเดียวก่อนตรวจหลักฐานของรอบเดิม

`scripts/issue348-serial-uat-runner.mjs` มีคำสั่ง `CLAIM_IDENTITY` และ `RECOVER_IDENTITY` สำหรับขั้นนี้ ใช้ UUID ของการรันเดิมและ SHA-256 ของแผนกรณีทดสอบเดิมหลังรีสตาร์ต คำตอบจองที่อ่านไม่ได้ทำให้ตัวรันอ่านคืนหนึ่งครั้ง หากยังยืนยันไม่ได้จะจบที่ `ISSUE348_UAT_IDENTITY_CLAIM_UNKNOWN` ผล `EXISTING` ใช้ตามหลักฐานของรอบเดิม การจอง identity ยังไม่เปิดรอบหรือส่งงานไป Sheets

เตรียมค่า `ISSUE348_UAT_WORKER_ORIGIN`, `ISSUE348_UAT_D1_ID` และ `ISSUE348_UAT_SPREADSHEET_ID` จากโปรไฟล์ UAT ที่ตรวจ binding แล้ว ใช้ `ISSUE348_UAT_RUN_ID`, `ISSUE348_UAT_CASE` และ `ISSUE348_UAT_PLAN_SHA256` จาก fixture เดิม เก็บ `ISSUE348_UAT_IDENTITY_TOKEN` ในช่องทาง secret ของสภาพแวดล้อม จากนั้นเรียก `node scripts/issue348-serial-uat-runner.mjs RECOVER_IDENTITY` เพื่ออ่านรอบเดิมหลังรีสตาร์ต ค่าของ Worker หรือ secret อาจเปลี่ยนได้เมื่อยืนยันปลายทางแล้ว ส่วน D1 ชีต กรณี และแผนเดิมต้องตรงกัน

ก่อนเปิดใช้ endpoint ให้ตรึง D1 และชีตที่ตรวจแล้วด้วย marker หนึ่งแถวใน `issue348_uat_binding_guard` Worker ตรวจ digest จาก D1 ก่อนจองหรืออ่าน หาก Worker ผูกฐานคนละตัวที่ไม่มี marker ตรงกัน คำขอจะจบที่ `BINDING_CONFLICT` ผู้ประสานงานต้องตรวจ binding ของ Worker จาก Cloudflare เพิ่มก่อน deploy

```mermaid
sequenceDiagram
    participant R as ตัวรัน UAT
    participant W as Worker identity ของ UAT
    participant D as D1 ของ UAT
    R->>W: POST claim พร้อมคีย์รันและ scope digest
    W->>D: จองคีย์ใหม่และอ่านแถวใน D1 batch เดียว
    D-->>W: roundId และหลักฐานว่ามีการเพิ่มแถวหรือไม่
    W-->>R: FRESH หรือ EXISTING พร้อม roundId เดิม
    opt คำตอบหาย
        R->>W: POST read ด้วยคีย์และ scope เดิม
        W->>D: อ่าน identity เดิม
        W-->>R: คืน roundId หากหลักฐานตรง
    end
```

ทดสอบ schema ในเครื่องด้วย `node scripts/issue348-serial-uat-schema.mjs` และทดสอบด้วย `npm run build:test` ตามด้วย `node --test tests/issue348-serial-uat-*.test.mjs` ตัวอย่างโปรไฟล์ Worker ใช้ค่า D1 ตัวอย่างและปิด route, preview, identity และ seed โดยปริยาย การย้อนการเปลี่ยนแปลงระยะนี้ทำได้ด้วยการปิด Worker และเก็บตารางกับหลักฐานเดิมไว้ การพิสูจน์สิทธิ์ผู้เขียน Sheets และผล UAT ทั้งห้าข้อยังไม่มีหลักฐาน

### เตรียมค่าใช้จ่ายและงานคิวของ fixture ใน D1 UAT

หลังอ่านใบรับ `RELEASED` ให้ใช้ `ACTIVATE_PROVENANCE` กับ claim และ `ISSUE348_UAT_CUTOVER_FINAL_PROOF_SHA256` เดิม ผู้ตรวจบันทึกสิทธิ์ใน `issue348_uat_provenance_approvals` สำหรับรุ่น Worker และ binding ที่ตรวจแล้ว Worker ยืนยันว่า D1 UAT ยังว่างและใบรับปล่อย claim ตรงกัน ก่อนบันทึก source/job provenance เปิด `stable_sync_cutover` และบันทึกใบรับในธุรกรรมเดียว เมื่อคำตอบขาดให้ใช้ `RECOVER_PROVENANCE` อ่านผลเดิมจาก D1 ก่อน seed ตัวกั้นเปิดรอบยังปิดอยู่

การซ้อม Worker bundle บน Workerd ใช้ D1 ในเครื่องและตัวจำลอง Google ตัดคำตอบหลังเปิด provenance แล้วตัวรันอ่านใบรับเดิมจาก D1 ได้ จากนั้น `SEED_FIXTURE` ยืนยันรายการ A, B และ C พร้อมงานคิวสถานะ `PENDING` ที่มี provenance ครบสามรายการ D1 ทดสอบยังไม่มีรอบเปิดและตัวกั้นอื่นอีก 15 ตัวอยู่ครบ

ติดตั้งโครง `0008_issue348_uat_provenance_approval.sql` บน D1 UAT แยกแล้ว การอ่านกลับพบสองตารางและหก trigger ใหม่ ตัวกั้น serial ทั้ง 17 ตัวยังปิด ไม่มี approval, ใบรับ activation, ค่าใช้จ่าย หรืองานคิว `quick_check` ผ่านและไม่พบ foreign key violation

ชุดตรวจในเครื่องสำหรับขั้นนี้ผ่าน 2,919 กรณี ข้าม 6 และชุดเฉพาะผ่าน 109 กรณี ผล UAT จริงยังรอ Worker และบัญชีบริการของชีต UAT

`SEED_FIXTURE` อ่าน identity เดิมก่อนส่งทีละบทบาท โดยใช้ `ISSUE348_UAT_MONTH` จาก fixture และ `ISSUE348_UAT_WORKER_VERSION` จากรุ่น UAT ที่ตรวจแล้ว Worker สร้างแผนจากกรณีและเดือนเดิม ตรวจ digest, รุ่น, คู่ D1 กับชีต และสถานะ provenance ก่อนบันทึก การยืนยันและสร้าง outbox ใช้ตรรกะเดิมใน D1 batch เดียว โดยต้องพบ UUID และหลักฐานที่มาของงานก่อน commit ตัวรันเก็บคู่รหัสค่าใช้จ่ายกับ job ของแต่ละบทบาทไว้เป็นชุดส่งต่อให้ขั้นเปิดรอบ

```mermaid
sequenceDiagram
    participant R as ตัวรัน UAT
    participant W as Worker แยก
    participant D as D1 UAT
    R->>W: ACTIVATE_PROVENANCE หลังได้ RELEASED
    W->>D: ตรวจ approval และบันทึก source/job provenance พร้อมใบรับ
    R->>W: อ่าน roundId เดิม
    loop ทีละบทบาท
        R->>W: ส่งบทบาท กรณี เดือน และ Worker version ที่ตรึงไว้
        W->>D: ตรวจ identity, binding, cutover และ provenance
        alt หลักฐานครบและยังไม่มีรอบ serial
            W->>D: อ่าน draft เดิมหรือสร้าง draft กับ DETAIL และ audit เป็นชุด โดยตรวจซ้ำใน batch
            W->>D: ตรวจซ้ำ ยืนยันค่าใช้จ่าย สร้าง outbox และตรวจที่มาของงานใน batch เดียว
            W-->>R: คืน roundId, รุ่น และ jobId ที่ตรวจแล้ว
        else หลักฐานใช้ไม่ได้
            W-->>R: หยุดที่ scope, version หรือ readiness ที่ตรวจไม่ผ่าน
        end
    end
    Note over R,D: คำตอบหายให้เรียก SEED_FIXTURE ด้วย identity เดิม งานที่ยืนยันแล้วคง jobId เดิม
    Note over W,D: หากตรวจไม่ผ่านให้ย้อน batch ที่เขียนและเก็บ draft ที่มีอยู่เพื่อรับช่วง
```

ผลในเครื่องของชุด UAT ผ่าน 35 กรณี รวม Worker bundle บน Workerd/D1 และกรณีที่ผู้ตรวจอิสระทำซ้ำได้ เมื่อตัวกั้นหายหรือไม่สร้างหลักฐานหลัง cutover ธุรกรรมที่ขาดหลักฐานจะย้อนกลับ เมื่อคืนตัวกั้นแล้วใช้ identity เดิมต่อได้ การอ่านซ้ำปฏิเสธ DETAIL ที่เปลี่ยน และการเปิดรอบแข่งกันหยุด seed ที่ธุรกรรมเขียน ฐานทดสอบเตรียมสถานะ readiness เท่านั้น การเริ่มรอบจริงยังต้องตรวจชุดงานที่จะเปิดและเงื่อนไขผู้เขียนตามเกณฑ์เดิม

ชุด regression ที่รวมการยืนยันค่าใช้จ่ายและ provenance ผ่าน 83 กรณี `npm run check` ผ่าน 2,861 กรณี ข้าม 6 และไม่มีผลล้มเหลว Wrangler dry-run ผ่านทั้งโปรไฟล์หลักและโปรไฟล์ UAT แยก

### ตรวจและบันทึกหลักฐานของ A สำหรับ UAT

`DISPATCH_ORIGIN` ใช้รอบเดิมและงาน A จาก fixture ที่ seed แล้ว ผู้ตรวจบันทึกสิทธิ์ของ A เฉพาะรุ่น Worker, D1, ชีตและบัญชีผู้เขียนที่ตรวจแล้วใน `issue348_uat_origin_dispatch_grants` คำขอแรกจอง intent และ lease ของ A แล้วตั้งป้ายพัก B1:C1 ของแท็บที่อนุมัติ คำขอถัดไปใช้ claim เดิมเมื่อพบหลักฐาน `PAUSED` แล้วจึงบันทึก intent ส่งและเรียกตัวเขียน DAILY เดิมเพียงครั้งเดียว

เมื่อ Google ตอบรับสำเร็จ Worker เก็บใบรับและจำลองหยุดก่อนอ่านแถวกลับสำหรับการเตรียม A ทำให้ claim กับงาน A อยู่ใน `REVIEW` และรายการเขียน DAILY อยู่ใน `IN_FLIGHT` หากคำตอบขั้นแรกหาย ตัวรันอ่านใบรับ `PAUSED` จาก D1 ก่อนดำเนินการต่อ เมื่อรีสตาร์ตใช้ `RESUME_ORIGIN_DISPATCH` ได้เฉพาะเมื่อ D1 ยังยืนยัน `PAUSED` และ lease เดิม หากคำตอบขั้นส่ง DAILY หาย ใช้การอ่าน `INSPECT_ORIGIN` ด้วย round identity เดิม การทดสอบ Google ตอบหายระหว่างเขียน B ใช้กรณีแยก

Workerd ใช้ Worker bundle กับ D1 ในเครื่องและ Google จำลอง พบคำขอตั้งป้ายพักของ A หนึ่งครั้งและคำขอ DAILY หนึ่งครั้ง เมื่อตัดคำตอบทั้งสองขั้น ตัวรันอ่านหลักฐานเดิมและกู้ fingerprint ของ A ได้ การวัดในเครื่องพบการเรียก D1 33 ครั้งในขั้นเตรียมและ 38 ครั้งในขั้นส่ง

ติดตั้งโครง `0009_issue348_uat_origin_dispatch.sql` บน D1 UAT แยกแล้ว การอ่านกลับพบสองตารางและหก trigger ใหม่ ตัวกั้น serial ทั้ง 17 ตัวยังปิด และ `stable_sync_cutover` ยังเป็น `PREPARED` จำนวน approval, ใบรับ dispatch, ค่าใช้จ่าย และงานคิวเป็นศูนย์ `quick_check` ผ่านและไม่พบ foreign key violation

ชุดตรวจในเครื่องรอบ dispatch ผ่าน 2,923 กรณี ข้าม 6 ชุดเฉพาะผ่าน 128 กรณี และชุด UAT ที่เริ่มจาก release schema ผ่าน 64 กรณี

`INSPECT_ORIGIN` ใช้ round identity เดิมเพื่ออ่านหลักฐาน A จาก D1 แล้วคืน fingerprint และสถานะ `IN_FLIGHT` หรือ `VERIFIED` เท่าที่ตรวจได้ `PROBE_ORIGIN` ใช้ fingerprint นั้นตรวจป้ายพักและแถวที่ Google ด้วยตัวตรวจ canonical โดยยอมรับกริดที่เพิ่มหนึ่งแถวหรือเพิ่มสองแถวเมื่อแถวท้ายว่าง ผล `MATCHED` ให้ preimage digest สำหรับ `SETTLE_ORIGIN` ซึ่งอ่าน Google ซ้ำก่อนบันทึก `VERIFIED` และ preimage ใน D1 แล้วคง claim และงาน A ใน `REVIEW`

`PROBE_ORIGIN` และ `SETTLE_ORIGIN` ใช้ `ISSUE348_UAT_ORIGIN_ENABLED` ที่ปิดไว้ตามค่าเริ่มต้น พร้อมบัญชีบริการของ UAT และแถวอนุมัติรุ่น Worker ใน `issue348_uat_origin_approvals` ผู้ตรวจคนละคนกับตัวรันต้องตรวจ binding, ACL และหลักฐานการแยกผู้เขียนก่อนบันทึก digest ของหลักฐานกับเวลาหมดอายุ Worker ตรวจ D1 ทันทีหลัง OAuth และตรวจใหม่ระหว่างอ่านป้ายพัก การอ่านกริดและรายงานของชีตสมมติใช้ผลตรวจ D1 ร่วมกันได้ไม่เกินสองวินาที จากนั้น `SETTLE` ตรวจสิทธิ์พร้อมหลักฐาน A อีกครั้งในธุรกรรมบันทึก ผลการอ่านจาก Worker เพียงอย่างเดียวใช้ยืนยันการแยกผู้เขียนไม่ได้

การซ้อม Worker bundle บน Workerd กับ D1 ในเครื่องและตัวจำลอง Google ตั้งแต่สร้างเหตุพัก A จนถึง `MATCHED` และ `VERIFIED` พบว่า `PROBE` ใช้ D1 35 ครั้ง และ `SETTLE` ใช้ 38 ครั้ง เมื่อตัดคำตอบขั้น `SETTLE` ตัวรันอ่านใบรับเดิมได้ งาน A ยังอยู่ใน `REVIEW` และมี preimage DAILY หนึ่งรายการ

ชุดเต็มผ่าน 2,924 กรณี ข้าม 6 และชุด UAT เฉพาะที่เริ่มจาก release schema ผ่าน 31 กรณี ใน Workerd เดิม `OPEN` ถูกปฏิเสธขณะที่ตัวกั้นปิด เมื่อเปิดเฉพาะตัวกั้นในฐานทดสอบใช้แล้วทิ้ง ตัวรันกู้คำตอบ `OPEN` ที่หายและอ่านสมาชิก B กับ C ตรงชุดเดิม

เมื่อคำตอบ `SETTLE_ORIGIN` หาย ตัวรันอ่านจาก D1 ด้วย round, fingerprint และ preimage เดิมเพียงครั้งเดียว ถ้า `VERIFIED` ตรงจึงใช้เปิดรอบได้ หากยังอ่านยืนยันไม่ได้ให้เก็บ `SETTLEMENT_UNKNOWN` และใช้ `RECOVER_SETTLE` อ่านคู่เดิมต่อ คำสั่งกู้อ่านได้แม้ปิดการเข้าถึง Google และรุ่น Worker เปลี่ยน หลังผู้ใช้ตรึงรุ่นที่รับคำขอใหม่แล้ว

ผลในเครื่อง `npm run check` ผ่าน 2,883 กรณี ข้าม 6 ชุดตรวจเฉพาะผ่าน 69 กรณี และเทสต์ตัวตรวจ A ผ่าน 3 กรณีทั้งในชุดปกติและเมื่อใช้ release schema ทดสอบการถอนสิทธิ์ระหว่าง OAuth แล้ว Worker หยุดก่อนอ่านกริด ส่วน checksum ของตัวตรวจกริด #296 ตรงค่าเดิม Wrangler dry-run ผ่านทั้งโปรไฟล์หลักและโปรไฟล์ UAT

```mermaid
sequenceDiagram
    participant R as ตัวรัน UAT
    participant W as Worker แยก
    participant D as D1 UAT
    participant S as Google Sheets UAT
    R->>W: DISPATCH_ORIGIN ด้วย round identity เดิม
    W->>D: ตรวจสิทธิ์ของ A แล้วจอง intent และ lease
    W->>S: ตั้งป้ายพัก B1:C1 และตรวจกลับ
    W->>D: บันทึก PAUSED ด้วย claim เดิม
    R->>W: ขอส่ง DAILY ด้วย round identity เดิม
    W->>D: จองสิทธิ์ส่งหนึ่งครั้งจาก PAUSED
    W->>S: ส่งคำขอ DAILY หนึ่งครั้ง
    S-->>W: ตอบรับคำขอ
    W->>D: เก็บใบรับและพัก claim กับงาน A ก่อนอ่านแถวกลับ
    R->>W: INSPECT_ORIGIN ด้วย round identity เดิม
    W->>D: อ่าน A ใน fixture กับหลักฐานการพัก
    R->>W: PROBE_ORIGIN และ SETTLE_ORIGIN เมื่อ digest ตรง
    W->>D: ตรวจ approval รุ่น Worker และเวลา UTC
    W->>S: อ่านป้ายพักและแถวเดิมของ A
    W->>D: ตรวจซ้ำและบันทึก VERIFIED กับ preimage ใน batch
    opt คำตอบขาดหาย
        R->>W: อ่านคืนด้วย fingerprint และ preimage เดิม
        W->>D: อ่านใบรับของ A หรือรายงาน SETTLEMENT_UNKNOWN
    end
```

### เปิดรอบ UAT จากหลักฐานของ A

`OPEN_ROUND` ใช้ round identity เดิมและตรึงรุ่น Worker ที่รับคำขอ รับ fingerprint กับ preimage digest จากผล `SETTLE` ของ A ผ่าน `ISSUE348_UAT_ORIGIN_FINGERPRINT` และ `ISSUE348_UAT_ORIGIN_PREIMAGE_DIGEST` Worker ผูกรหัส A กับ fixture จาก D1 และต้องพบ DAILY ที่ `VERIFIED` คู่กับ claim ที่ `REVIEW` และ preimage เดิม ใน D1 batch เดียวกัน Worker ตรวจค่าใช้จ่าย เอกสาร และ DETAIL กับ fixture แล้วเทียบงานทั้งหมดที่เข้าเกณฑ์ตามลำดับกับ B เป็นต้นไปก่อนบันทึกสมาชิก `SEED_FIXTURE` ใช้ลำดับของงานก่อนหน้าจาก D1 เพื่อรักษาลำดับตามกติกาคิวแม้เวลาเขียนตรงกัน ผล `OPEN` ยืนยันการบันทึกชุดงาน การจองสิทธิ์ต้องผ่านขั้นถัดไป

```mermaid
sequenceDiagram
    participant R as ตัวรัน UAT
    participant W as Worker แยก
    participant D as D1 UAT
    R->>W: OPEN_ROUND ด้วย identity เดิมและหลักฐาน A
    W->>D: ตรวจ A ที่ REVIEW และหลักฐาน DAILY
    W->>D: ตรวจ binding, fence, หลักฐาน A และชุดงานตามลำดับใน batch เปิดรอบ
    D-->>W: snapshot สมาชิกจาก B เป็นต้นไป
    alt ได้คำตอบ
        W-->>R: OPEN พร้อมสมาชิกของ round เดิม
    else คำตอบหาย
        R->>W: อ่านคืนด้วย round, fingerprint และ preimage digest เดิม
        W->>D: อ่าน snapshot เดิมโดยไม่มีคำสั่งเปิดรอบ
        D-->>W: ผลที่บันทึกแล้วหรือยังยืนยันไม่ได้
    end
```

หากยังไม่พบ snapshot ให้เก็บ `OPEN_UNKNOWN` และตรวจรอบเดิมต่อ เนื่องจากคำขอก่อนหน้าอาจยังอยู่ระหว่างทำงาน การอ่านคืนอัตโนมัติตรวจ preimage digest เดิมด้วย ส่วนคำสั่งอ่านอย่างเดียว `RECOVER_OPEN` ใช้รุ่น Worker ปัจจุบันที่ตรวจแล้วและ fingerprint เดิม จึงอ่านได้หลังเปลี่ยนรุ่นหรือปิด flag สำหรับเปิดรอบ ผลจากการอ่านนี้ระบุชุดเดิม การตรวจสิทธิ์ของ B หรือ C ต้องอ่าน audit และหลักฐานการจองเพิ่มเติม

ผลในเครื่องรอบเปิดงานและชุด regression ที่เกี่ยวข้องผ่าน 104 กรณี รวมเปิดรอบแข่งบน Workerd/D1 ปฏิเสธรายการและ DETAIL ที่ถูกแก้ และอ่านคืนเมื่อคำตอบหาย `npm run check` ผ่าน 2,870 กรณี ข้าม 6 และไม่มีผลล้มเหลว Wrangler dry-run ผ่านทั้งสองโปรไฟล์

ตรวจบริการทดสอบวันที่ 30 พฤศจิกายน 2569 เวลา 09:08 ICT เปิดตาราง identity และ trigger ป้องกันการแก้ไขสามตัวใน D1 UAT แล้ว การอ่านกลับพบ identity เป็นศูนย์ และยังมี release schema 65 migration ถึง `0068` รวมทั้งจำนวนค่าใช้จ่าย งานซิงก์ และ inbound เป็นศูนย์ ตาราง serial draft ยังไม่มีใน D1 UAT ชีตทดสอบใช้เขตเวลา `Asia/Bangkok` มีสูตร DAILY และยอดเปิดเดือนสมมติสำหรับ พ.ย.–ธ.ค. 2569 กับ ม.ค. 2570 ส่วน RAW และ DETAIL มีสูตรและ marker ว่างที่ไม่ซ้ำแท็บละ 999 แถว อ่านกลับผ่าน Sheets API และพบสิทธิ์เฉพาะเจ้าของ ผลนี้ยืนยันการเตรียมทรัพยากร ผล UAT ยังต้องรันกับ Worker แยกและบัญชีบริการของชีต UAT

รอบตรวจถัดไปพบ marker ของคู่ D1/ชีตหนึ่งแถวและ identity เป็นศูนย์ เพิ่มแท็บต้นทางสมมติ `รายวัน`, `V52_EXPENSE_RAW` และ `รายละเอียดการซื้อ` พร้อมแท็บรวมและรายงาน `97_EXPENSE_CLEAN` ในไฟล์ UAT ผู้ตรวจอ่านสูตรและค่าจริงผ่าน Sheets API และใช้ `verifyLegacyMonthCoverage` ตรวจ พ.ย. 2569, ธ.ค. 2569 และ ม.ค. 2570 ได้ `VERIFIED` ทั้งสามเดือนโดยยอดค่าใช้จ่ายเดิมเป็นศูนย์ ส่วน manifest รับรองรายงานและการทดสอบเขียนจริงยังต้องทำผ่าน Worker UAT การตรวจหน้าตาผ่านเบราว์เซอร์ไม่ได้รับสิทธิ์เปิด Drive จึงยืนยันสูตรและรูปแบบเซลล์จาก API

ทดสอบการคำนวณของ Sheets ด้วยข้อมูลสมมติหนึ่งรายการใน RAW และ DETAIL จากนั้นตรวจแท็บรวมกับ `97_EXPENSE_CLEAN` พบวันที่ ยอด 12.34 บาท แหล่งเงิน หมวด และรหัสตรงกัน คืน marker เดิมทั้งสองช่องและอ่านกลับยืนยันว่ารายงานว่างแล้ว หลักฐานนี้ครอบคลุมสูตรในชีต UAT เท่านั้น การเขียนโดย Worker และผลเกณฑ์ #348 ยังอยู่ระหว่างเตรียม

เวลา 09:52 ICT ติดตั้ง serial draft ทั้ง 12 migration จาก canonical `9c79d90` บน D1 `malipang-issue348-serial-uat` หลังตรวจ marker ของคู่ D1/ชีตและเก็บจุดย้อนกลับ Time Travel การอ่านกลับแยกคำขอยืนยัน schema ใหม่ 143 รายการ คอลัมน์ provenance 3 ช่อง ตัวกั้นทั้ง 17 ตัวยังทำงาน และตาราง activation/หลักฐานที่ตรวจ 12 ตารางยังว่าง การตรวจความสมบูรณ์และ foreign key ผ่าน release ledger ยังมี 65 รายการถึง `0068` และค่าใช้จ่าย inbound งานคิวกับ round identity ยังเป็นศูนย์ การติดตั้งครั้งนี้เป็นเฉพาะ schema ใน D1 UAT การตรวจ Worker ชื่อแยกยังได้ 404 และชีตยังให้สิทธิ์เฉพาะเจ้าของ

เวลา 10:13 ICT อ่านกลับหลังปรับชื่อแท็บ `DAILY` ของไฟล์ UAT เป็น `รายวันต่อเนื่อง_แบบร่าง` เพื่อให้ตัวเขียน ตัวอ่านผล และ report cutover ใช้ชื่อที่ตรวจอยู่แล้ว รหัสแท็บและโครงแท็บทั้ง 10 ตรงเดิม ตัวอย่าง 8 ช่วงเทียบสูตร 145 เซลล์ ค่าที่คำนวณ และรูปแบบตัวเลขได้ตรงกัน named ranges `MLP_DAILY_STATUS` และ `MLP_DAILY_STATUS_TIME` ยังชี้ B1 และ C1 ในแท็บเดิม `รายวัน` ตามลำดับ หลักฐานนี้มาจากบัญชีเจ้าของชีตและครอบคลุมการเตรียมเทมเพลต ผู้เขียน UAT ยังต้องยืนยันแยก [Sheets API สำหรับแก้คุณสมบัติแท็บ](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/request#updatesheetpropertiesrequest)

เพิ่มแท็บรายงานสังเคราะห์ `04_OWNER_MONTH_CLOSE`, `98_FORMULA_REVIEW`, `34_OWNER_DAILY_CASH`, `35_EXPENSE_FLOW_CHECK` และ `30_RECON_DAILY` เพื่อเตรียม preimage สำหรับตัวตรวจ report cutover สูตร 250 เซลล์ผ่านตัววางแผน canonical ในเครื่องและอ่านตรงทุกเซลล์จาก Sheets API โดยค่าที่คำนวณไม่มี error Workbook มี 15 แท็บ

เตรียม preimage ที่ `97_EXPENSE_CLEAN!A2` และ `H2` แล้ว บัญชีเจ้าของชีตทดสอบข้อมูลสมมติหนึ่งแถวด้วยสูตรตั้งต้นและผลแปลง canonical ผลทั้งแปดคอลัมน์ตรงกันทั้งวันที่ รหัส ยอด 12.34 บาท แหล่งเงิน หมวด สถานะ และฐาน add-back Google ตัดเครื่องหมาย quote รอบชื่อแท็บ ASCII ที่รู้จัก จึงใช้ตัวตรวจเดียวกันในขั้น bootstrap และ report health ตรวจสูตรเทียบหลักฐาน หลังอ่านผลแล้วล้างแถวสมมติ คืนสูตรตั้งต้น และอ่านยืนยันว่ารายงานว่าง ขั้น `VIEWS`, `DAILY_J` และ `REPORTS` ที่จะให้ D1 ยืนยันยังรอ Worker UAT [ตัวตรวจ report cutover](../src/sheets/report-cutover-controller.ts)

บัญชีเจ้าของชีตอ่านข้อมูลแบบสูตรและค่าที่คำนวณของ `RAW` และ `DETAIL` ครบแท็บละ 1,000 แถว พบสูตรตรงตัวสร้าง canonical 16,983 และ 19,980 เซลล์ตามลำดับ หัวตารางตรง ค่าที่คำนวณจากแถวข้อมูลว่าง และมี marker ว่างตรงเลขแถวรวม 1,998 ค่าไม่ซ้ำ สูตร VIEW ทั้งคู่ตรงกับตัวสร้าง canonical แต่ละ VIEW มีสูตรหนึ่งเซลล์ ให้หัวตารางครบ และไม่มีค่าที่คำนวณใต้หัวตาราง ขั้นรับแท็บที่เตรียมไว้เข้า D1 ต้องให้ Worker ตรวจเต็มแท็บอีกครั้งและเก็บหลักฐาน `VIEWS` ขณะถือ claim ของไฟล์ทดสอบ

บัญชีเจ้าของอ่านสูตรตั้งต้นสำหรับ `DAILY_J` จาก `J4:J1000` ครบ 997 เซลล์ ทุกสูตรตรงตัวสร้าง canonical และค่าที่คำนวณยังว่าง สำหรับ `REPORTS` ตัววางแผนรวมสูตรที่ตรวจแล้ว 252 เซลล์ใน 6 แท็บ บันทึก digest ของแผนทั้งสองไว้แยกสำหรับให้ผู้ตรวจใช้เทียบเมื่อเริ่ม cutover ขั้นนี้อ่านชีตและวางแผนในเครื่อง ใบรับ `DAILY_J` และ `REPORTS` ยังรอ Worker UAT

ติดตั้ง migration `0003_issue348_uat_origin_approval.sql` บน D1 UAT แยกแล้ว การอ่านกลับพบ approval เป็นศูนย์ ตัวกั้น serial ยังครบ 17 ตัว release ledger ยังเป็น 65 migration และจำนวนงานกับ cutover เป็นศูนย์ การตรวจ D1 ผ่าน `quick_check` ขั้นนี้ติดตั้งโครงสำหรับบันทึกการอนุมัติเท่านั้น รอสิทธิ์ Worker Scripts Write และบัญชีบริการที่เขียนได้เฉพาะชีตทดสอบก่อนใช้บริการจริง

### เตรียม canary บน D1 UAT

หลัง `RELEASED` และเปิด provenance ให้ใช้ proof เดิมเตรียม canary หนึ่งรายการสำหรับสมุด UAT นั้น ผู้ตรวจบันทึกสิทธิ์รายขั้นและรุ่นใน `issue348_uat_canary_setup_grants` Worker ตรวจคู่ D1/ชีต แท็บ และบัญชีผู้เขียนตามสิทธิ์ ทุกธุรกรรมตรวจสิทธิ์ซ้ำ D1 ต้องยังไม่มีรอบหรืองานของ fixture

```mermaid
flowchart LR
  A[เปิด provenance] --> D[PREPARE_CANARY ได้ DRAFT]
  D --> F[CONFIRM_CANARY ได้ CONFIRMED]
  F --> P[ARM_CANARY_CONFIRM ได้ ARMED_CONFIRM]
  P -.-> S[รอส่งและตรวจ canary กับ Sheets]
  F -. คำตอบหาย .-> R[READ_CANARY อ่านสถานะเดิม]
  R -. พบ CONFIRMING .-> C[RECONCILE_CANARY_CONFIRM]
  C -. พบการยกเลิก attempt เดิม .-> D
```

`ARMED_CONFIRM` ยืนยันว่า D1 เปิด epoch ของงาน canary เดิมและงานยัง `PENDING` การส่งแถว การส่งงานซ้ำโดยไม่เกิดการเขียนซ้ำ และการ Undo ต้องเก็บผลจาก Sheets จน canary เป็น `VERIFIED` ก่อน seed เมื่อคำตอบยืนยันหาย ตัวรันอ่าน `READ_CANARY` ครั้งเดียว ถ้าพบ `CONFIRMING` ให้ตรวจด้วย `RECONCILE_CANARY_CONFIRM` ภายใต้สิทธิ์ของขั้นนั้น ผลกลับเป็น `DRAFT` ต้องมี attempt ที่ยกเลิกแล้วและเวลาของ snapshot ผูกกับเอกสารปัจจุบัน

Workerd กับ D1 ในเครื่องผ่านขั้น DRAFT, CONFIRMED และ ARMED_CONFIRM โดยจำลองคำตอบยืนยันหาย ทดสอบสิทธิ์หายและหมดอายุแล้วคำขอหยุดก่อนเขียน การทดสอบระดับธุรกรรมเพิกถอนสิทธิ์ระหว่างจอง attempt และยืนยันค่าใช้จ่าย D1 คง `CONFIRMING` และไม่มีงานคิวจนตรวจคืนสำเร็จ ทั้งสามขั้นไม่เรียก OAuth หรือ Sheets การเปิด epoch จริงและผล canary จากบริการจริงยังรอขั้นส่งงาน

ติดตั้ง migration `0011` บน D1 UAT เท่านั้น การอ่านกลับยืนยันตารางสิทธิ์หนึ่งตาราง trigger สามตัว จำนวนสิทธิ์และ canary เป็นศูนย์ และตัวกั้น serial ยังปิดครบ 17 ตัว ผลนี้เป็นการเตรียม schema ก่อนเปิด Worker

### พักชีตก่อนส่ง DAILY ของ canary

`PREPARE_CANARY_DAILY` ใช้หลัง `ARMED_CONFIRM` และใช้ proof ของ cutover เดิม ผู้ตรวจอนุมัติรุ่น Worker บัญชีผู้เขียน คู่ D1/ชีต และงาน canary หนึ่งงาน Worker จอง claim และ lease ให้ epoch เดิม ตั้งป้ายพักบน B1:C1 ของแท็บที่อนุมัติ แล้วตรวจป้ายก่อนบันทึก `PAUSED` ขั้นนี้เป็นการพักชีต การส่งและยืนยันแถวค่าใช้จ่ายต้องผ่านคำสั่งถัดไป

```mermaid
flowchart LR
  A[ARMED_CONFIRM] --> G[ตรวจสิทธิ์จองงาน canary]
  G --> C[จอง claim และ lease]
  C --> S[ตั้งป้ายพัก B1:C1 แล้วอ่านกลับ]
  S --> P[บันทึก PAUSED ใน D1]
  P -. คำตอบหาย .-> R[READ_CANARY_DAILY_PAUSE อ่านใบรับเดิม]
```

Workerd กับ Google จำลองยืนยันว่าคำขอที่ขาดสิทธิ์หยุดก่อนอ่านหรือเขียนชีต เมื่อส่งคำขอจองแข่งกันสองรายการและตัดคำตอบที่สำเร็จ พบป้ายพักและใบรับอย่างละหนึ่ง งานคง `PROCESSING` และยังไม่มีค่าใช้จ่ายถูกส่งหรือบันทึกใน journal คำขอพักที่สำเร็จใช้ D1 34 ครั้ง การอ่านใบรับเดิมใช้ D1 หนึ่งครั้ง

### ส่ง DAILY ของ canary ภายใต้ claim เดิม

`DISPATCH_CANARY_DAILY` ใช้หลัง `PAUSED` Worker ตรวจรุ่น คู่ D1/ชีต ผู้เขียน สิทธิ์ที่ยังใช้ได้ และ lease เดิม แล้วบันทึก intent ก่อนส่ง DAILY หนึ่งครั้ง `READ_CANARY_DAILY_SEND` อ่าน intent เดิมโดยไม่เรียก Sheets คำตอบ `ACCEPTED` หมายถึงตัวเขียนได้รับคำตอบ Google และจับคู่กับ journal ที่บันทึกไว้ การยืนยันแถวและปล่อยป้ายยังต้องตรวจหลักฐานในขั้นถัดไป

```mermaid
flowchart LR
  P[PAUSED เดิม] --> I[บันทึก intent ส่งครั้งเดียว]
  I --> S[ส่ง DAILY ไป Sheets]
  S -->|Google ตอบรับ| A[เก็บ ACCEPTED]
  S -. คำตอบยังไม่ชัด .-> H[เก็บ IN_FLIGHT และงาน REVIEW]
  A -. คำตอบ Worker หาย .-> R[READ_CANARY_DAILY_SEND]
  H --> R
```

ใน Workerd ที่จำลอง Google คำขอแข่งกันและการเริ่มคำสั่งซ้ำหลังคำตอบหายส่ง DAILY เพียงครั้งเดียว ทั้งกรณีได้รับคำตอบ Google และกรณีจำลองให้ Google เขียนแล้วตัดคำตอบก่อนบันทึก D1 กรณีหลังเก็บ journal `IN_FLIGHT` และ claim กับงานใน `REVIEW` คำขอส่งใช้ D1 31 ครั้งในทั้งสองกรณี ส่วนการอ่านใบรับใช้หนึ่งครั้ง

ติดตั้ง migration `0012` และ `0013` เฉพาะบน D1 UAT และอ่านกลับพบตารางสิทธิ์ ใบรับพัก และใบรับส่งว่างทั้งสามตาราง trigger ครบเก้าตัว และตัวกั้น serial ยังปิดครบ 17 ตัว การตรวจสุขภาพและ foreign key ผ่าน

### พิสูจน์ผล DAILY ของ canary จากชีต

`PROBE_CANARY_DAILY` ตรวจแถว สูตร ค่า รหัสการเขียน และป้ายพักของ claim เดิม สำหรับคำตอบ `ACCEPTED` ใช้ lease ที่รับรองไว้ ส่วน `IN_FLIGHT` ใช้หลักฐานงานที่อยู่ใน `REVIEW` เมื่อพบแถวตรงกัน ให้ใช้ digest ที่ได้กับ `SETTLE_CANARY_DAILY` Worker อ่านชีตซ้ำก่อนบันทึก journal เป็น `VERIFIED` พร้อม preimage ในธุรกรรม D1 เดียว `READ_CANARY_DAILY_PROOF` อ่านหลักฐานเดิมเมื่อคำตอบหาย

```mermaid
flowchart LR
  A[ACCEPTED หรือ REVIEW ที่ยังมี intent] --> P[PROBE ตรวจแถวและป้ายใน Sheets]
  P -->|หลักฐานตรงกัน| M[MATCHED พร้อม preimage digest]
  M --> S[SETTLE ตรวจซ้ำและบันทึกใน D1]
  S --> V[VERIFIED และ preimage]
  S -. คำตอบหาย .-> R[READ_CANARY_DAILY_PROOF อ่าน D1 เดิม]
```

Workerd กับ Google จำลองผ่านทั้งกรณีได้รับคำตอบและกรณีคำตอบ Google ขาดหลังเขียน พบ journal และ preimage ที่ยืนยันแล้วอย่างละหนึ่ง ไม่มีการส่งแถวซ้ำ คำขอ probe ใช้ D1 20 ครั้ง คำขอบันทึกใช้ 22 และการอ่านใบรับใช้หนึ่งครั้ง กรณี Google ขาดคำตอบยังเก็บ claim และงานใน `REVIEW` จนตรวจรับช่วงตามขั้นปล่อยป้าย

### ปล่อยป้ายและคืนคิวหลัง DAILY ของ canary

`RELEASE_CANARY_DAILY` รับ digest ของ preimage ที่บันทึกแล้วและ claim `HELD` ที่มีคำตอบ `ACCEPTED` Worker ตรวจป้ายพักเดิมและบันทึก intent ก่อนเปลี่ยน B1:C1 เป็นป้ายพร้อมในคำขอเดียว เมื่ออ่านทั้งคู่กลับมาตรงตาม intent จึงยืนยัน operation คืนงานเป็น `PENDING` และลบ claim เดิมในธุรกรรม D1 เดียว งานถัดไปยังใช้ epoch เดิม

```mermaid
flowchart LR
  V[DAILY VERIFIED และ claim HELD] --> I[บันทึก intent เปลี่ยนป้าย]
  I --> W[เปลี่ยน B1:C1 เป็นป้ายพร้อม]
  W --> R[อ่านป้ายพร้อมกลับ]
  R --> D[ยืนยัน operation คืนงาน PENDING และปล่อย claim]
  W -. คำตอบ Google ขาด .-> H[คง claim และ intent]
  H --> O[RECOVER_CANARY_DAILY_RELEASE อ่านป้ายเดิม]
  O -->|ตรงทั้งสองช่อง| D
```

`READ_CANARY_DAILY_RELEASE` อ่านใบรับใน D1 เมื่อคำตอบ Worker หาย หาก Sheets อาจเปลี่ยนป้ายแล้ว ให้ใช้ `RECOVER_CANARY_DAILY_RELEASE` ตรวจป้ายและลงผลเดิมโดยไม่มีการส่งคำขอเปลี่ยนป้ายซ้ำ Workerd กับ Google จำลองพบคำขอเปลี่ยนป้ายหนึ่งครั้ง กรณีปกติใช้ D1 14 ครั้ง และกรณีคำตอบ Google ขาดใช้ 9 ครั้งก่อนอ่านคืนและบันทึกด้วย D1 อีก 7 ครั้ง กรณี claim เป็น `REVIEW` ยังต้องตรวจรับช่วงอีกขั้น

D1 UAT ติดตั้งเฉพาะ schema `0014` หลังบันทึก Time Travel bookmark ตรวจกลับพบตาราง release หนึ่งตาราง trigger สามตัว ใบรับศูนย์ และ gate ทั้ง 17 ตัวยังปิดอยู่ `quick_check` ผ่านและไม่มี foreign key ค้าง

`READ_CANARY_NEXT` อ่าน D1 ด้วย preimage ของ DAILY เดิมหลังปล่อย claim และคืนงาน `PENDING` แสดง `EXPENSE_RAW`, `DETAIL` หรือ `FINAL` ตามลำดับที่หลักฐานครบ และส่งเวลารับงานครั้งล่าสุดจากตัวนับ pacing ให้ผู้รันตรวจช่วงรอตามกติกา 75 วินาที คำสั่งอ่านต้องพบ journal, preimage และ operation ของขั้นก่อนหน้า พร้อมหลักฐาน ledger สำหรับ RAW และ DETAIL ถ้ามี claim ค้างหรือ digest เปลี่ยน จะตอบว่าเดินต่อไม่ได้ คำสั่งนี้ใช้ D1 อย่างเดียว จึงยังต้องมีการตรวจป้ายและสิทธิ์ผู้เขียนในขั้นลงมือของแต่ละ projection

### พักชีตสำหรับ projection ถัดไปของ canary

ตั้ง `ISSUE348_UAT_CANARY_PROJECTION` ให้ตรงกับ RAW (`EXPENSE_RAW`), `DETAIL` หรือ `FINAL` ที่ `READ_CANARY_NEXT` แสดง และใช้ preimage ของ DAILY เดิม หลังครบเวลารอ 75 วินาทีและมี grant สำหรับขั้นนั้น `PREPARE_CANARY_PROJECTION` บันทึก intent และ lease ในธุรกรรมเดียว จากนั้นพักป้าย B1:C1 ในชีตเดิม เมื่ออ่านป้ายกลับตรง จึงบันทึกใบรับ `PAUSED` ของ claim เดิม ขั้นนี้ยังไม่เขียนแถวค่าใช้จ่าย

หากคำตอบหาย ให้เรียก `READ_CANARY_PROJECTION_PAUSE` ด้วยขั้นเดิม ถ้าได้ `IN_FLIGHT` ให้หยุดและเก็บหลักฐานเดิมไว้ตรวจ แม้ lease หมดอายุก็ยังต้องยืนยันว่าเกิดอะไรขึ้นก่อนดำเนินต่อ Grant ที่ขาด ถูกเพิกถอน หรือไม่ตรงรุ่น Worker ห้ามนำมาใช้พักชีต

```mermaid
flowchart LR
  P[หลักฐานขั้นก่อนหน้าครบและงาน PENDING] --> G[ตรวจขั้นที่ระบุ grant และเวลารอ]
  G --> I[บันทึก intent และ lease]
  I --> N[พักป้าย B1:C1 และอ่านกลับ]
  N --> R[บันทึกใบรับ PAUSED]
  I -. คำตอบหาย .-> O[อ่านใบรับเดิมจาก D1]
  N -. ผลไม่แน่ชัด .-> O
  O -->|IN_FLIGHT| H[เก็บ claim และตรวจหลักฐาน]
```

Schema `0015` ติดตั้งใน D1 UAT แล้ว ตรวจกลับพบสองตาราง trigger หกตัว และ grant กับใบรับศูนย์ Gate เดิมทั้ง 17 ตัวยังปิดอยู่

### ส่ง RAW และ DETAIL ของ canary ภายใต้ claim เดิม

`DISPATCH_CANARY_PROJECTION` ใช้ขั้น `EXPENSE_RAW` หรือ `DETAIL` เดิมและ preimage ของ DAILY ที่ใช้พักชีต Worker ตรวจ journal ขั้นก่อนหน้า เลข revision ของต้นทาง grant และป้ายพัก แล้วเก็บ intent ถาวรก่อนส่งไปเขียน ledger ด้วยกลไกเดิมของระบบ เมื่ออ่านแถวและบันทึก preimage สำเร็จจะคืน `VERIFIED` พร้อม digest ของ projection นั้นและคง claim เพื่อรอตรวจและปล่อยป้าย

ถ้าคำตอบของ Worker หาย ให้เรียก `READ_CANARY_PROJECTION_SEND` ด้วยขั้นเดิม ถ้าได้ `IN_FLIGHT` ให้เก็บ claim ไว้เพื่อตรวจหลักฐานการเขียน หาก Google เขียนไปแล้วแต่คำตอบขาด คำขออ่านเดิมจะไม่ส่งข้อมูลซ้ำ

```mermaid
flowchart LR
  P[พักชีตและได้ PAUSED] --> I[ตรวจหลักฐานเดิมและเก็บ intent]
  I --> W[ส่ง RAW หรือ DETAIL ครั้งเดียว]
  W --> V[อ่านกลับและบันทึก VERIFIED]
  W -. คำตอบ Google ขาด .-> H[คง claim REVIEW และ journal IN_FLIGHT]
  I -. คำตอบ Worker ขาด .-> R[อ่านใบรับเดิมจาก D1]
  H --> R
```

Workerd กับ Google จำลองในขั้น RAW พบการเขียน ledger ครั้งเดียวทั้งกรณีปกติและกรณีที่คำตอบ Google ขาด การอ่านใบรับใช้ D1 หนึ่งครั้ง เมื่อจำลองการเพิกถอน grant ระหว่าง OAuth หรือระหว่างอ่าน Google ระบบหยุดก่อนส่งคำขอเขียน เมื่อ D1 บันทึกผลแล้วคำตอบขาด ตัวรันอ่านหลักฐานเดิมกลับได้

Schema `0016` ติดตั้งใน D1 UAT แล้วและตรวจกลับพบตารางบันทึกการส่งหนึ่งตาราง trigger สามตัว และใบรับศูนย์ Gate เดิมทั้ง 17 ตัวยังปิดอยู่

### ปล่อยป้ายหลัง RAW และ DETAIL

เมื่อ `DISPATCH_CANARY_PROJECTION` หรือ `READ_CANARY_PROJECTION_SEND` คืน `VERIFIED` ให้ใช้ digest ของ projection นั้นใน `ISSUE348_UAT_CANARY_PROJECTION_PREIMAGE_DIGEST` แล้วเรียก `RELEASE_CANARY_PROJECTION` ภายใต้ขั้นเดิม Worker บันทึก intent ตรวจป้ายพัก และเปลี่ยน B1:C1 เป็นป้ายพร้อมในคำขอเดียว เมื่ออ่านป้ายพร้อมตรงกับ intent จะยืนยัน operation คืนงานเป็น `PENDING` และปล่อย claim เดิมในธุรกรรมเดียวกัน

เมื่อคำตอบ Worker ขาด ให้ใช้ `READ_CANARY_PROJECTION_RELEASE` หาก Google อาจเปลี่ยนป้ายไปแล้ว ให้ใช้ `RECOVER_CANARY_PROJECTION_RELEASE` เพื่อตรวจป้ายและบันทึกผลเดียวกันโดยไม่ส่งคำขอเปลี่ยนป้ายซ้ำ การคืนคิวหลัง RAW ทำให้ `READ_CANARY_NEXT` แสดง DETAIL หลัง DETAIL จึงแสดง FINAL ส่วน claim ที่เป็น `REVIEW` ยังต้องตรวจหลักฐานก่อนปล่อย

Google ตรวจเงื่อนไข B1 และ C1 แยกกัน แม้อยู่ในคำขอเดียว ผู้ตรวจต้องยืนยันว่ามีผู้เขียนป้าย UAT รายเดียวตลอดช่วงที่ grant มีผล หากเปลี่ยนได้ช่องเดียว ระบบจะเก็บ intent และ claim เดิมไว้ เพราะต้องอ่านทั้งสองช่องตรงพร้อมกันก่อนคืนคิว การกู้ผลใช้ grant เดิมและ lease เดิมที่มีอายุ 15 นาทีตั้งแต่พักชีต หากหมดอายุ ถูกเพิกถอน หรือป้ายสองช่องขัดกัน ให้เก็บผลอ่านจาก D1 และให้ผู้ตรวจที่ได้รับสิทธิ์ตรวจป้ายทั้งคู่ในสมุด UAT เดิมก่อนอนุมัติการรับช่วง ผลนี้ยังคงเป็น `IN_FLIGHT` และตัวรันจะหยุดที่ขั้นเดิม

```mermaid
flowchart LR
  E[ตรวจ digest ของ RAW หรือ DETAIL] --> I[เก็บ intent เปลี่ยนป้าย]
  I --> P[เปลี่ยน B1:C1 เป็นป้ายพร้อมครั้งเดียว]
  P --> V[อ่านป้ายพร้อมและยืนยันผล]
  V --> Q[คืนงาน PENDING และปล่อย claim]
  P -. คำตอบ Google ขาด .-> R[อ่านป้ายจาก intent เดิม]
  R -->|ตรง| V
```

### ตรวจ FINAL ของ canary จากชีต

หลังปล่อยป้ายของ RAW และ DETAIL ให้พักชีตสำหรับขั้น FINAL แล้วเรียก `PROBE_CANARY_FINAL` Worker อ่านป้ายพักและตรวจแถว DAILY, RAW, DETAIL รวมทั้งผลจากรายงานด้วยตัวตรวจเดิมของระบบ ระหว่างอ่านชีต Worker ตรวจ grant และ claim ก่อนคำขอแต่ละครั้ง หลักฐานที่คืนใน `MATCHED` ผูก revision ของต้นทาง รายการ journal และ preimage ที่ผ่านการอ่านกลับ

ตั้ง digest ใน `ISSUE348_UAT_CANARY_FINAL_PROOF_SHA256` แล้วเรียก `SETTLE_CANARY_FINAL` Worker ตรวจชีตซ้ำก่อนบันทึกหลักฐานใน D1 หากคำตอบขาด ให้ใช้ `READ_CANARY_FINAL_PROOF` อ่านหลักฐานเดิม ขั้นนี้คง job เป็น `PROCESSING` และเก็บ claim ไว้เพื่อใช้ปล่อยป้ายและปิด epoch ในขั้นต่อไป

```mermaid
flowchart LR
  J[ปล่อยขั้น RAW และ DETAIL แล้ว] --> P[พักชีตขั้น FINAL]
  P --> R[ตรวจ projection และรายงานจากชีต]
  R --> M[คืน digest MATCHED]
  M --> V[ตรวจซ้ำและบันทึก VERIFIED ใน D1]
  V -. คำตอบขาด .-> O[อ่านหลักฐานเดิม]
  V --> H[คง claim ไว้เพื่อปิด FINAL]
```

### ปิด FINAL ของ canary และคืนป้าย

หลัง D1 มีหลักฐาน FINAL ที่ตรวจแล้ว ให้ใช้ digest เดิมกับ `CLOSE_CANARY_FINAL` Worker ตรวจ grant, claim และข้อมูลต้นทางของการยืนยันครั้งแรก แล้วอ่าน projection และรายงานสดซ้ำก่อนเก็บ intent และเปลี่ยนป้าย B1:C1 เป็นพร้อมหนึ่งครั้ง เมื่ออ่านป้ายครบทั้งสองช่อง Worker บันทึก operation เป็น `VERIFIED`, job รุ่น 1 เป็น `COMPLETED` และ epoch เป็น `COMPLETE` พร้อมลบ claim ในธุรกรรมเดียว

เมื่อตัวรันเรียก PROBE, SETTLE และ CLOSE ต่อเนื่อง ให้เว้นช่วงตามกติกา pacing 75 วินาทีเพื่อรักษางบอ่านชีต ถ้าคำตอบ Worker ขาด ให้เรียก `READ_CANARY_FINAL_CLOSE` หาก Google อาจเปลี่ยนป้ายแล้ว ให้ใช้ `RECOVER_CANARY_FINAL_CLOSE` อ่านป้ายของ intent เดิม กู้ได้ในช่วงที่ grant และ lease เดิมยังมีผล ถ้าตรวจป้ายไม่ครบหรือหมดอายุ ระบบเก็บ claim เดิมไว้ ผู้ตรวจต้องรักษาการแยกผู้เขียนตลอดช่วงตามเงื่อนไขปล่อยป้ายของ RAW และ DETAIL

```mermaid
flowchart LR
  V[หลักฐาน FINAL VERIFIED] --> I[เก็บ intent ของป้ายพร้อม]
  I --> W[เปลี่ยน B1:C1 หนึ่งครั้ง]
  W --> P[อ่านทั้งสองช่องกลับ]
  P --> C[ปิด job และ epoch แล้วปล่อย claim]
  C --> D[รอตรวจการส่งงานซ้ำและ Undo]
  W -. คำตอบ Google ขาด .-> O[อ่านป้ายจาก intent เดิม]
  O -->|ตรงทั้งคู่| P
```

วันที่ 30 พฤศจิกายน 2569 ติดตั้งเฉพาะ schema `0018` และ `0019` บน D1 UAT ที่ยืนยันชื่อและ binding แล้ว พบสองตาราง หก trigger และใบรับศูนย์รายการ ตัวกั้น serial ทั้ง 17 ตัวยังปิด ผล `quick_check` ผ่านและไม่พบ foreign key violation

สถานะ canary หลังปิด job รุ่น 1 ยังเป็น `ARMED_CONFIRM` การส่งซ้ำและ Undo ต้องเก็บหลักฐานแยกก่อนให้ canary เป็น `VERIFIED` และก่อน seed งาน A, B และ C

### ส่งงาน canary รุ่น 1 ซ้ำและตรวจหลักฐาน

หลังปิด FINAL ให้อ่าน `READ_CANARY_DUPLICATE` ด้วย digest ของ cutover, DAILY และ FINAL ชุดเดิม ผู้ตรวจยืนยันการแยกผู้เขียนแล้วอนุมัติทีละขั้นใน `issue348_uat_canary_duplicate_grants` โดยผูกหลักฐานกับ FINAL operation รุ่น Worker คู่ D1/ชีต ผู้เขียน และเวลาหมดอายุ ให้มี grant ที่ใช้ได้เพียงหนึ่งใบในแต่ละขั้น

1. `ARM_CANARY_DUPLICATE` อ่านแถวจริงและรายงานซ้ำ แล้วจอง duplicate epoch เดียวใน D1 เก็บค่า `duplicateEpoch` ที่ได้ไว้ใช้ในสองขั้นถัดไป ถ้าคำตอบขาด ให้อ่าน `READ_CANARY_DUPLICATE` จากหลักฐาน FINAL เดิม
2. `DELIVER_CANARY_DUPLICATE` ใช้ epoch เดิมผ่าน endpoint ที่จำกัดผู้เรียกของ Worker UAT ขั้นบันทึกใบรับเดียวกับตัวรับงานปกติบันทึก `DUPLICATE_SEEN` และปิด epoch ซ้ำใน D1 โดยไม่เรียก Google Sheets ตัวรันอ่านสถานะเดิมเมื่อคำตอบขาด
3. `VERIFY_CANARY_DUPLICATE` อ่าน Google Sheets และรายงานอีกครั้งก่อนบันทึก `DUPLICATE_VERIFIED` ตรวจ grant ใหม่ทุกครั้งที่อ่าน provider และในธุรกรรมบันทึก เมื่อพบ terminal dead letter ระบบหยุดรับซ้ำ เมื่อ projection หรือรายงานอ่านกลับไม่ตรงกับหลักฐาน FINAL หรือ grant ถูกเพิกถอน ให้คง `DUPLICATE_SEEN` และตรวจหลักฐานก่อนดำเนินการต่อ

คง job รุ่น 1 และใบรับเดิมไว้เพื่อใช้ในขั้น Undo ต้องตรวจ Undo ครบก่อนเริ่ม seed A, B และ C

วันที่ 30 พฤศจิกายน 2569 ติดตั้งเฉพาะ schema `0020` สำหรับ grant ส่งซ้ำบน D1 UAT ที่ยืนยันแล้ว ตัวกั้น serial ทั้ง 17 ตัวยังปิด grant ยังว่าง และการตรวจฐานผ่าน

### บันทึก Undo และจองงานยกเลิกรุ่น 2 ของ canary

เริ่มเมื่อ `READ_CANARY_DUPLICATE` คืน `DUPLICATE_VERIFIED` ใช้ digest ชุดเดิมและ duplicate epoch เดิม ผู้ตรวจอนุมัติ `EXECUTE` และ `ARM` แยกกันใน `issue348_uat_canary_undo_grants`

1. `EXECUTE_CANARY_UNDO` ตรวจ projection และรายงานสดของรุ่น 1 แล้วใช้ธุรกรรม Undo มาตรฐาน D1 บันทึก audit, งานรุ่น 2, marker `UNDONE` และใบรับที่ผูกกับ revision หลังยกเลิกในธุรกรรมเดียว
2. `ARM_CANARY_UNDO` ตรวจ audit, job และ revision ตามใบรับ แล้วบันทึก epoch ของงานรุ่น 2 ลงใบรับเดิมในธุรกรรมที่เปลี่ยน marker เป็น `ARMED_UNDO`
3. เมื่อคำตอบขาด ใช้ `READ_CANARY_UNDO` อ่านใบรับเดิม คงสถานะให้ตรวจต่อเมื่อพบ revision เปลี่ยน งานอื่นแทรก หรือ epoch ในใบรับใช้ต่อไม่ได้

ขั้นนี้จบที่ `ARMED_UNDO` งานรุ่น 2 ยัง `PENDING` การยกเลิกแถวชีตและการพิสูจน์ canary `VERIFIED` เป็นขั้นที่ต้องครบก่อน seed

วันที่ 30 พฤศจิกายน 2569 ติดตั้งเฉพาะ schema `0021` สำหรับ grant และใบรับ Undo บน D1 UAT ที่ยืนยันแล้ว พบสองตารางและหก trigger ยังไม่มี grant หรือใบรับ ตัวกั้น serial ทั้ง 17 ตัวยังปิด `quick_check` ผ่านและไม่พบ foreign key violation

### พักชีตก่อนยกเลิก DAILY ของ canary

หลัง `ARMED_UNDO` ใช้ `PREPARE_CANARY_UNDO_PROJECTION` ระบุ `DAILY` และใช้ digest กับ duplicate epoch และ Undo epoch จากใบรับเดิม Worker ตรวจ grant ของสมุด UAT ชุดแท็บ รุ่น Worker และผู้เขียน รวมถึง revision หลัง Undo และเวลาพักระหว่างช่วงงานตาม pacing แล้วจอง intent และ lease ในธุรกรรมเดียว

ก่อนส่ง Google ให้ตรงกับป้ายพร้อมจากใบรับ FINAL ทั้งค่า B1:C1 อัตลักษณ์ช่วงและรูปแบบเซลล์ ตรวจซ้ำว่า D1 มีเพียง claim และ operation ของคำขอนี้ เมื่อเปลี่ยนป้ายและอ่านกลับตรงจึงเก็บใบรับ `PAUSED` เมื่อคำตอบหายใช้ `READ_CANARY_UNDO_PROJECTION_PAUSE` อ่าน intent เดิม ถ้าพบ `IN_FLIGHT` ให้คงหลักฐานไว้เพื่อตรวจต่อ ขั้นพักชีตยังไม่มีการยกเลิกแถว DAILY

วันที่ 30 พฤศจิกายน 2569 ติดตั้งเฉพาะ schema `0022` บน D1 UAT ที่ยืนยันแล้ว พบสองตาราง หก trigger ไม่มี grant หรือใบรับพัก และตัวกั้น serial ทั้ง 17 ยังปิด ผลตรวจฐานและ foreign key ผ่าน

### ส่งการยกเลิก DAILY ของ canary หนึ่งครั้ง

ใช้ `DISPATCH_CANARY_UNDO_PROJECTION` สำหรับ `DAILY` ด้วย Undo epoch และ digest เดิม หลังได้ใบรับ `PAUSED` และ grant สำหรับส่งของ operation เดิม Worker จอง send intent พร้อมตัวระบุคำขอก่อนเรียก Google ตรวจ revision, lease และป้ายเดิมก่อนส่ง แล้วตรวจ journal `IN_FLIGHT` กับหลักฐานแถวที่ต้องเปลี่ยนอีกครั้งก่อนเปลี่ยนเซลล์เดียว

เมื่อ Google ตอบรับ บันทึก `ACCEPTED` และคง journal `IN_FLIGHT` จนกว่าจะอ่านหลักฐานยืนยัน ถ้า Google เขียนสำเร็จแต่คำตอบขาด ให้พักงานและ claim เป็น `REVIEW` เมื่อขาดคำตอบ D1 หลังจอง intent ให้พักเฉพาะ intent ที่คำขอนั้นจอง คำขอที่แข่งแพ้อ่านใบรับเดิมได้ ให้ใช้ `READ_CANARY_UNDO_PROJECTION_SEND` เมื่อคำตอบ Worker ขาด และใช้หลักฐานเดิมต่อจาก `IN_FLIGHT`

วันที่ 30 พฤศจิกายน 2569 ติดตั้งเฉพาะ schema `0023` บน D1 UAT ที่ยืนยันแล้ว พบสองตาราง หก trigger ไม่มี grant หรือใบรับส่ง ตัวกั้น serial ทั้ง 17 ตัวยังปิด ผลตรวจฐานและ foreign key ผ่าน

### ยืนยันผลยกเลิก DAILY ของ canary จากแถวเดิม

หลังส่งการยกเลิก ใช้ `SETTLE_CANARY_UNDO_DAILY` ด้วย scope เดิมและ grant สำหรับตรวจหลักฐาน Worker ตรวจว่าเหตุพักกับสถานะงานเป็นของการส่งหรือการรับช่วงที่อนุญาต แล้วอ่านเครื่องหมายยกเลิก แถวคำนวณ รายงาน และป้ายพักตามหลักฐานก่อนส่ง

เมื่อผลอ่านตรง Worker บันทึก digest และ journal `VERIFIED` ในธุรกรรมเดียว ใช้ `READ_CANARY_UNDO_DAILY_PROOF` เมื่อคำตอบขาดหรือหลังเริ่มตัวรันใหม่ ถ้าแถวไม่ตรง เหตุพักอยู่ในงานตรวจอื่น หรือสิทธิ์หมด ให้คง claim ไว้ งานรุ่น 2 ยังรอขั้นคืนป้ายพร้อม จึงยังยกเลิก RAW หรือ DETAIL ต่อไม่ได้

### คืนป้ายพร้อมหลังยืนยันการยกเลิก DAILY

ใช้ `RELEASE_CANARY_UNDO_DAILY` พร้อม digest จาก `SETTLE_CANARY_UNDO_DAILY` และ grant สำหรับคืนป้าย Worker ตรวจหลักฐาน `VERIFIED` และ claim เดิมก่อนบันทึก intent แล้วส่งคำขอเปรียบเทียบและสลับค่าทั้ง B1:C1 ไปยังแท็บ UAT หนึ่งครั้ง เมื่ออ่านทั้งคู่กลับพร้อมอัตลักษณ์และรูปแบบเดิม จึงบันทึก operation เป็น `VERIFIED` คืน job เป็น `PENDING` สำหรับขั้นถัดไป และปล่อยเฉพาะ claim ของ operation นี้ในธุรกรรมเดียว

เมื่อคำตอบหาย ใช้ `READ_CANARY_UNDO_DAILY_RELEASE` อ่านใบรับจาก D1 แม้เริ่ม RAW แล้ว ถ้ายัง `IN_FLIGHT` ใช้ `RECOVER_CANARY_UNDO_DAILY_RELEASE` เพื่ออ่านคู่ป้ายและปิดธุรกรรมตามผล หาก grant เดิมถูกเพิกถอนหรือหมดอายุ ให้ผู้ตรวจอนุมัติ grant กู้เฉพาะ operation และเวลาป้ายพร้อมจาก intent เดิม Grant กู้ใช้ตรวจป้ายและบันทึกผลเท่านั้น ใบรับเก็บ digest ของ grant ที่ใช้ยืนยันผลด้วย หากผลอ่านตรงเพียงเซลล์เดียวให้คง `REVIEW` และตรวจต่อ

วันที่ 30 พฤศจิกายน 2569 ติดตั้งเฉพาะ schema `0024` และ `0025` บน D1 UAT ผลอ่านกลับพบสี่ตาราง สิบสอง trigger และไม่มี grant หรือใบรับ ตัวกั้น serial ทั้ง 17 ตัวยังปิด `quick_check` ผ่าน และไม่พบ foreign key violation

### ส่งและยืนยันการยกเลิก RAW และ DETAIL ของ canary

หลังใบรับคืนป้าย DAILY เป็น `RELEASED` ใช้ `PREPARE_CANARY_UNDO_PROJECTION` เลือก `EXPENSE_RAW` ตรวจป้ายพร้อมจากใบรับ DAILY และจอง lease ของงานรุ่น 2 ตามเวลารอ เมื่อได้ `PAUSED` ให้ใช้ `DISPATCH_CANARY_UNDO_PROJECTION` ด้วย grant ของ operation เดิม การจอง send intent เกิดในธุรกรรมเดียวกับ ledger journal และหลักฐานก่อนส่ง หากการอ่านก่อนจองล้มเหลว ให้คง claim เดิมและตรวจสาเหตุก่อนลองใหม่ หากมี intent เดิมให้ใช้ `READ_CANARY_UNDO_PROJECTION_SEND`

ใช้ `SETTLE_CANARY_UNDO_LEDGER` ตรวจ carrier, ค่าในชีต และรายงานจาก provider แล้วใช้ digest กับ `RELEASE_CANARY_UNDO_LEDGER` เพื่ออ่านป้ายพร้อมสองเซลล์ก่อนปล่อย claim หลัง RAW เป็น `RELEASED` จึงทำขั้นเดียวกันสำหรับ `DETAIL` ของรายการสังเคราะห์ที่ผูกกับ canary ใช้คำสั่ง `READ_CANARY_UNDO_LEDGER_PROOF` และ `READ_CANARY_UNDO_LEDGER_RELEASE` อ่านหลักฐานเดิมจาก D1 ได้แม้เริ่มขั้นถัดไป การกู้ป้ายด้วย `RECOVER_CANARY_UNDO_LEDGER_RELEASE` อ่านค่าเดิมและยืนยันผลตาม intent เดิม

Workerd กับ Google จำลองซ้อม RAW ที่อ่านก่อนส่งล้มเหลวแล้วทำต่อจาก claim เดิม สำเร็จด้วยคำขอเขียน RAW หนึ่งครั้งเมื่อคำตอบ Google ขาด ตรวจพบ carrier ที่แก้ผิด และอ่านใบรับ RAW เดิมได้หลังเริ่ม DETAIL ขั้น DETAIL ส่งยกเลิกและคืนป้ายอย่างละหนึ่งครั้ง เมื่อทั้งสาม journal เป็น `VERIFIED` งานรุ่น 2 รอ FINAL

### ปิด FINAL ของ canary รุ่น 2

หลัง DAILY, RAW และ DETAIL เป็น `RELEASED` ใช้ `PREPARE_CANARY_UNDO_PROJECTION` เลือก `FINAL` จากนั้น `SETTLE_CANARY_UNDO_FINAL` จะอ่านสาม projection และรายงานในสมุดเดิมใต้ป้ายพัก ใช้ `READ_CANARY_UNDO_FINAL_PROOF` อ่าน digest เดิมจาก D1 เมื่อคำตอบขาด ขั้นนี้ยังคง claim และงานรุ่น 2 ไว้เพื่อปิด FINAL

ใช้ `CLOSE_CANARY_UNDO_FINAL` ด้วย grant และ digest เดิม Worker อ่านทั้งสาม projection และรายงานซ้ำก่อนจอง intent คืนป้ายพร้อม หากรายงานยังแสดงรายการยกเลิก ให้คงป้ายพักไว้ เมื่อ Google เขียนแล้วคำตอบหาย ใช้ `RECOVER_CANARY_UNDO_FINAL_CLOSE` อ่านป้ายพร้อมทั้งสองเซลล์และผล provider จาก intent เดิม ใช้ `READ_CANARY_UNDO_FINAL_CLOSE` เมื่อผลปิดถูกบันทึกใน D1 แล้ว เมื่อหลักฐานครบ ธุรกรรมเดียวบันทึก job เป็น `COMPLETED`, epoch เป็น `COMPLETE`, canary เป็น `VERIFIED` และปล่อย claim FINAL เดิม

Workerd กับ Google จำลองผ่านทั้งกรณีได้รับคำตอบและคำตอบ Google หาย พบ Ready POST หนึ่งครั้งต่อกรณี ขั้นปิดปกติใช้ D1 50 calls ขั้นส่งเมื่อคำตอบขาดใช้ 45 calls และขั้นกู้ใช้ 46 calls

### เปิดตัวกั้นรอบจากใบรับ canary เดิม

ใช้ `ACTIVATE_ROUND_FENCE` หลังผู้ตรวจยืนยัน cutover และ provenance ของสมุด UAT พร้อมใบรับปิด FINAL รุ่น 2 ตัวกั้นต้องยังปิดและ D1 ต้องไม่มีรอบ งานที่ถือ lease หรือ claim ค้าง Worker บันทึกตัวกั้นและใบรับในธุรกรรมเดียว เมื่อคำตอบขาดใช้ `RECOVER_ROUND_FENCE` อ่านใบรับเดิมได้จาก Worker รุ่นที่ให้บริการ เมื่อได้ `ACTIVE` จึงเริ่ม seed A และงานที่เลือกไว้ในรอบ

Workerd ซ้อมเปิดตัวกั้นจากใบรับ FINAL ที่ได้ในแบบจำลองและอ่านคืนได้เมื่อคำตอบหาย การเปิดใช้ D1 อย่างเดียว ผลบนบริการจริงยังรอ Worker UAT และบัญชีเขียนชีต UAT

### จอง B จากรอบ UAT ที่เปิดแล้ว

ในการรันบริการจริง ให้เก็บผล canary ของสมุด UAT ที่ `VERIFIED` หลังเปิด provenance และก่อน seed งาน A, B และ C ระบบจองงานตามปกติใช้หลักฐาน canary นี้และยังคงตรวจเงื่อนไขเดิมใน D1 ขั้นตอน canary ครบวงจรผ่านการซ้อมด้วย Workerd และ Google จำลองแล้ว และยังรอหลักฐานจากบริการ UAT

`RESERVE_B` อ่านสมาชิกที่ผนึกไว้ก่อนและเลือก B ลำดับแรกเท่านั้น ใช้ fingerprint และ preimage เดิมของ A พร้อมสิทธิ์ชั่วคราวใน `issue348_uat_b_reservation_grants` ที่ผู้ตรวจแยกยืนยันสำหรับรอบ งาน รุ่น Worker คู่ D1/ชีต และบัญชีผู้เขียน Worker ตรวจว่า canary ของสมุดเดียวกันเป็น `VERIFIED` และ B ยัง `PENDING` โดยไม่เคยถือ lease แล้วอ่านแถว A และป้ายพัก B1:C1 จากแท็บ UAT ที่กำหนด เมื่อหลักฐานตรง D1 จึงเปลี่ยน claim จาก A เป็น `PILOT_RESERVED` ของ B พร้อม audit และ epoch ในธุรกรรมเดียว งาน A คง `REVIEW` และ B คง `PENDING` จนถึงขั้นส่งงาน

```mermaid
sequenceDiagram
    participant R as ตัวรัน UAT
    participant W as Worker แยก
    participant D as D1 UAT
    participant S as Google Sheets UAT
    R->>W: RESERVE_B ด้วยรอบและหลักฐาน A
    W->>D: ตรวจ B ลำดับแรก สิทธิ์ชั่วคราว และ canary VERIFIED
    W->>S: อ่านป้ายพักและตรวจ DAILY ของ A ซ้ำ
    W->>D: ตรวจสิทธิ์อีกครั้งและบันทึก audit, epoch และ claim ของ B ใน batch เดียว
    alt ได้คำตอบ
        W-->>R: RESERVED พร้อมรุ่น Worker ที่จอง
    else คำตอบหาย
        R->>W: อ่านหลักฐานการจองในรอบเดิม
        W->>D: อ่าน audit และสมาชิกที่ผนึกไว้
        D-->>W: คืนหลักฐานเดิมถ้าตรวจได้
    end
```

เมื่อคำตอบหาย ตัวรันอ่านใบรับจาก audit ของรอบเดิมครั้งเดียว `RECOVER_B_RESERVATION` อ่านได้ด้วยรุ่น Worker ที่กำลังให้บริการ และคืนรุ่นเดิมที่จองไว้ใน audit หากยังยืนยันไม่ได้ให้เก็บ `B_RESERVATION_UNKNOWN` เพื่อตรวจต่อ คำสั่งนี้อ่าน D1 อย่างเดียว

การทดสอบบน Workerd กับ Google จำลองยืนยันว่าเมื่อยังไม่มี canary คำขอหยุดก่อนอ่านชีต ใช้ผล canary ที่เตรียมไว้ในฐานทดสอบเพื่อซ้อมคำขอจองสองรายการพร้อมกันและจำลองคำตอบหาย พบ audit และ claim ของ B อย่างละหนึ่ง งาน C ยังไม่มี audit การจอง แต่ละคำขอใช้ D1 38 ครั้ง ผล canary ที่สร้างจากบริการจริงยังรอการทดสอบ

วันที่ 30 พฤศจิกายน 2569 ติดตั้งเฉพาะตารางสิทธิ์จอง B จาก migration `0010` บน D1 UAT ที่ตรวจ binding แล้ว การอ่านกลับพบ trigger คุมการเพิ่ม แก้ และลบสามตัว ไม่มีสิทธิ์จอง B, canary, รอบหรืองานคิว ตัวกั้น serial ทั้ง 17 ตัวยังปิด `quick_check` ผ่าน และไม่พบ foreign key violation

### รับช่วงและพิสูจน์ DAILY ของ B

หลังได้ใบรับ `RESERVED` ใช้ `ADOPT_B` รับ lease แรกพร้อมตรวจช่วงเว้น 75 วินาที ป้ายพักเดิมจาก A และสิทธิ์ของ B ที่ผนึกในรอบ หากคำตอบ Worker หาย ให้อ่าน `RECOVER_B_ADOPTION` จาก D1 เพื่อใช้ใบรับเดิม

`DISPATCH_B_DAILY` ตรวจเดือนกรุงเทพฯ ที่บันทึกตอนจอง B และเก็บ intent กับ journal ในธุรกรรมเดียวก่อนส่งการเขียน DAILY `RECOVER_B_DAILY_SEND` อ่าน intent เดิมโดยไม่ส่งซ้ำ เมื่อ Google เขียนแล้วคำตอบหาย ให้ใช้ `SETTLE_B_DAILY` ภายใต้สิทธิ์อ่านแยกเพื่อตรวจ payload, marker, ตำแหน่ง, รูปแบบ และบัญชีจากภาพหลังเขียน คำสั่งบันทึกหลักฐาน VERIFIED พร้อม preimage ใน D1 โดยยังคง claim ไว้ `READ_B_DAILY_PROOF` อ่านใบรับเดิมได้เมื่อ Worker เปลี่ยนรุ่น

`RELEASE_B_DAILY` คืนป้ายด้วยคู่ B1:C1 หนึ่งครั้งและตรวจคู่ค่าที่อ่านกลับ เมื่อคำตอบหาย ใช้ `RECOVER_B_DAILY_READY` ตรวจคู่ค่าเดิมพร้อมสิทธิ์ที่ตรงกับ stamp และ Worker ที่อ่าน หากป้ายตรงเพียงเซลล์เดียวหรือรูปแบบเปลี่ยน ให้เก็บ claim ไว้ ผล `RELEASED` คืน B เข้าคิวขั้นถัดไปและปล่อย claim ในธุรกรรมเดียว โดย epoch ของ B ยังเปิดและ C ยังไม่มีสิทธิ์จอง

Workerd กับ Google จำลองกู้ DAILY จากการเขียน B ครั้งเดียว และกู้การคืนป้ายหลังเปลี่ยน Worker ด้วย READY POST เดียว ขั้นส่ง DAILY ใช้ D1 29 calls ขั้นพิสูจน์ 44 calls ขั้นคืนป้าย 12 calls และขั้นกู้ 10 calls ผลทดสอบบริการจริงครบเส้นทางยังอยู่ที่ 0 จาก 5 ข้อ

วันที่ 30 พฤศจิกายน 2569 ติดตั้ง schema `0026`–`0032` บน D1 UAT แยกและอ่านกลับได้ครบ 63 รายการ ทั้ง 14 ตารางยังว่าง ตัวกั้น serial ทั้ง 17 ตัวยังปิด ตรวจพบข้อกำหนด FINAL ในทั้งสองตารางพัก และการตรวจความสมบูรณ์กับ foreign key ผ่าน จากนั้นเพิ่ม schema `0033`–`0036` อีก 32 รายการ ทั้ง 8 ตารางใหม่ยังว่างและตัวกั้นปิดครบ 17 ตัว Worker UAT ยังไม่พบ การตรวจสิทธิ์เขียนผ่าน Cloudflare ตอบ 403 และชีตยังมีสิทธิ์เฉพาะเจ้าของ

### ส่ง RAW และ DETAIL แล้วปิด B

`PAUSE_B_PROJECTION` รับสิทธิ์ของขั้นถัดไปตามลำดับที่ผนึกไว้ใน D1 ใช้ใบรับป้ายพร้อมของขั้นก่อนหน้า และตรวจช่วงเว้น 75 วินาทีก่อนจอง lease ใหม่ สำหรับ DETAIL ใช้ลำดับรายการจากเอกสารต้นทางทีละรายการ ผู้ตรวจใช้ `READ_B_PROJECTION_PAUSE` อ่านใบรับหลังตัวรันหยุด

`DISPATCH_B_PROJECTION` ส่ง RAW หรือ DETAIL หนึ่งครั้งและจอง intent พร้อม journal ของตัวเขียนเดิม `SETTLE_B_PROJECTION` อ่านกริด ตัวพา และรายงานจากช่องเดิมเพื่อเก็บหลักฐาน VERIFIED หากคำตอบ Google หายหรืออ่านแล้วเจอข้อมูลต่าง ให้คง claim ตอนอ่านกลับ เมื่อได้หลักฐานตรง ใช้ `RELEASE_B_PROJECTION` คืนป้ายพร้อมและคืนคิวขั้นถัดไป การกู้คำตอบหายใช้ `RECOVER_B_PROJECTION_READY` กับ stamp เดิม

`VERIFY_B_FINAL` ตรวจ DAILY, RAW, DETAIL ครบตามรายการต้นทางและรายงานจาก Google Sheets ก่อนเก็บใบรับ FINAL `CLOSE_B_FINAL` คืนป้ายพร้อมหนึ่งครั้ง แล้วบันทึก B เป็น `COMPLETED`, epoch เป็น `COMPLETE` และปล่อย claim หากคำตอบหาย `RECOVER_B_FINAL_CLOSE` ตรวจป้ายครบทั้งคู่จาก intent เดิมก่อนปิด D1

Workerd กับ Google จำลองผ่าน 12 DETAIL ตามลำดับ ปฏิเสธทั้งการเลือก DETAIL ลำดับผิดและรายงาน FINAL ที่ไม่มี B ยืนยันข้อมูลเดิมได้หลังแก้ความคลาดเคลื่อน และกู้เมื่อคำตอบ RAW หรือป้ายพร้อมหายโดยส่งคำขอเดิมครั้งเดียว ขั้นพิสูจน์ FINAL ใช้ D1 42 calls สำหรับกรณี 12 รายการ

### จอง C จากใบรับปิด B

`RESERVE_C` ตรวจสมาชิก C ลำดับถัดไป เดือนกรุงเทพฯ และใบรับ B FINAL ที่ปิด job กับ epoch ครบแล้ว จากนั้นอ่านป้าย B1:C1 ตาม stamp เดิมก่อนสร้าง audit และ epoch C ในธุรกรรมเดียว `RECOVER_C_RESERVATION` อ่านใบรับเดิมได้หลังเปลี่ยน Worker การจอง C ยังไม่เขียนรายการลงชีต

Workerd กับ Google จำลองปฏิเสธการจองก่อน B ปิด และรับคำขอพร้อมกันสี่รายการโดยได้ audit และ epoch ของ C อย่างละหนึ่ง การกู้ผลจาก Worker รุ่นถัดไปอ่าน D1 อย่างเดียว

### จอง C เมื่อพัก B ก่อนเริ่มเขียน

`PARK_B_AND_RESERVE_C` ใช้ได้กับ fixture ที่กำหนดให้พัก B ผู้ตรวจอิสระผูกสิทธิ์กับหลักฐานการแยกผู้เขียน คู่ D1/ชีต รุ่น Worker และ B/C ตามลำดับที่ผนึกไว้ Worker ตรวจว่า B ยังไม่เคยถือ lease และไม่มี intent, projection หรือข้อผิดพลาดค้าง พร้อมอ่านป้ายพักเดิมจาก A หากค่าเปลี่ยนให้หยุดโดยยังเก็บสิทธิ์ของ B

เมื่อหลักฐานครบ ธุรกรรมเดียวพัก B ใน `REVIEW` ปิด epoch เดิม และสร้าง audit กับ epoch ของ C โดยเก็บ claim และป้ายพักเดิม `RECOVER_C_AFTER_PARK_B` อ่าน D1 เพื่อกู้ผลจากรอบเดิม การซ้อมบน Workerd พบการจองหนึ่งครั้งจากคำขอพร้อมกันสี่รายการ และไม่มีคำขอเขียน Google ในขั้นส่งสิทธิ์

### เรียก Worker UAT ผ่านเครื่องผู้ทดสอบ

Worker UAT ใช้โปรไฟล์แยกที่ปิด public routes ฝั่งผู้ทดสอบใช้ Wrangler Service Binding ที่ชี้ไปยัง `malipang-issue348-serial-uat` จาก relay ที่ฟังเฉพาะ `127.0.0.1` ตัวรันยังตรวจค่าแฮชที่ผูก D1 กับสมุด UAT และคำสั่งรอบยังตรึง Worker version จาก Cloudflare ตามเดิม relay ไม่มี D1 หรือ Google binding ของตัวเอง [Cloudflare Service Binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/) · [Remote bindings](https://developers.cloudflare.com/workers/local-development/#remote-bindings)

เมื่อผู้ปฏิบัติได้สิทธิ์ Wrangler บนบัญชี UAT และตรวจพบ Worker ปลายทางแล้ว ให้เปิด relay ด้วย Wrangler 4.28.1 ที่ repo ตรึงไว้

```sh
./node_modules/.bin/wrangler dev --x-remote-bindings --config wrangler.issue348-serial-relay.jsonc
```

ตั้ง origin ของตัวรันให้ตรงกับ URL loopback ที่ Wrangler เปิด จากนั้นเริ่มด้วยคำสั่งอ่าน identity ของรอบเดิมหรือคำสั่งเตรียมรอบตามกรณี เมื่อเปลี่ยน Worker ให้ตรวจ Worker version ที่ปลายทางและรักษา D1 กับสมุดเดิม การรันทดสอบบริการจริงยังต้องมีสิทธิ์ Google service account เฉพาะสมุด UAT

การซ้อมคำตอบ Google หายใช้ `ISSUE348_UAT_FAULTS_ENABLED=true` เฉพาะ Worker UAT ในกรณี `google-ack-lost` ตัวเขียนส่ง DAILY จริงหนึ่งครั้ง แล้วจำลองขาดคำตอบหลังตรวจโครงสร้าง ACK และก่อนบันทึกการรับใน D1 ใช้ `SETTLE_B_DAILY` ตรวจแถวเดิมโดยอิสระ กรณี `google-ack-stays-unknown` จำลองว่าการอ่านกลับเข้าไม่ถึง ให้ตรวจว่า claim และ intent เดิมยังอยู่ และ C ยังไม่มีการจอง ค่า flag ปริยายปิด

### ติดตาม C และตรวจหลักฐานของรอบ

เมื่อได้ใบรับจอง C ใช้ `PAUSE_C_DAILY` เพื่อรับ lease จากสิทธิ์ที่จองไว้ ถ้า B พักก่อนเริ่มเขียน C ใช้ป้ายพักเดิม หาก B ปิดครบ C ต้องอ่านป้ายพร้อมจากใบรับ FINAL ของ B ก่อนพักชีตอีกครั้ง ใช้ `DISPATCH_C_DAILY` และ `SETTLE_C_DAILY` ตามลำดับ เมื่อคำตอบหายให้อ่านใบรับเดิมและตรวจ projection กับ preimage ในชีตก่อนคืนป้ายด้วย `RELEASE_C_DAILY` หรือกู้การคืนป้ายเดิมด้วย `RECOVER_C_DAILY_READY`

สำหรับ RAW และ DETAIL ทีละชิ้น ใช้ `PAUSE_C_PROJECTION`, `DISPATCH_C_PROJECTION`, `SETTLE_C_PROJECTION` และ `RELEASE_C_PROJECTION` แต่ละขั้นผูกกับใบรับก่อนหน้า การปล่อยป้ายพร้อมต้องมีผลอ่านกลับตรงกัน เมื่อถึง FINAL ให้ `VERIFY_C_FINAL` ทวน DAILY, RAW, DETAIL ทุกชิ้นและรายงาน จากนั้น `CLOSE_C_FINAL` ตรวจป้ายพร้อมก่อนปิด job และ epoch ใน D1 หากคำตอบหาย `RECOVER_C_FINAL_CLOSE` ใช้ intent เดิม ส่วน `READ_C_FINAL_CLOSE` อ่านผลที่บันทึกจาก Worker รุ่นก่อนหน้าได้

ผู้ตรวจใช้ `READ_ROUND_EVIDENCE` กับ round identity เดิมและ fingerprint ของ A คำสั่งอ่านข้อมูลจาก D1 แล้วแสดงสมาชิกตามลำดับ ข้อมูลการจอง สถานะ job และ epoch ขั้นและเวลาที่ตรวจผ่านล่าสุด จำนวนขั้นที่ผ่านและที่ค้าง หลักฐานที่ขาด และคำสั่งอ่านถัดไป ยอดต่อหมวดนับจากรหัสสมาชิกที่ผูกไว้ครั้งเดียว การอ่านขณะรอบยังเปิดแสดงสถานะ `OPEN` และยังต้องเทียบรายงานในชีต UAT กับหลักฐานที่ได้จากการเขียนจริงก่อนรับงาน

### จำลองการพัก D ใน UAT

เฉพาะ fixture สังเคราะห์ \`four-statuses\` บน Worker UAT ส่วนตัวของ #348 หลังเทียบ D1 กับ Sheets แล้ว ต้องพบรอบ OPEN เดิมที่ B พักและส่งต่อให้ C ที่ยืนยัน FINAL แล้ว ส่วน D และ E ต้องยังไม่เริ่ม ไม่มี lease หรือ claim ค้าง ตัวรันใช้ identity, เวอร์ชัน, เดือน, digest ของแผน และ fingerprint ของ A ชุดเดิม

1. เปิด \`ISSUE348_UAT_D_REVIEW_ENABLED=true\` เฉพาะตอนเตรียม Worker ทดสอบนี้ ค่าเริ่มต้นปิด ระบุ \`ISSUE348_UAT_D_JOB_ID\` จากใบรับ seed ของ D ในตัวรัน
2. ใช้ \`node scripts/issue348-serial-uat-runner.mjs SIMULATE_D_REVIEW\` ครั้งเดียว Worker ตรวจสมาชิกและหลักฐานซ้ำในธุรกรรม D1 แล้วจำลองเหตุพักก่อนส่งเฉพาะ D เป็น \`REVIEW\` ด้วยเหตุ \`ISSUE348_UAT_D_SIMULATED_REVIEW\` โดยคงจำนวนครั้งส่งที่ 0 ทริกเกอร์สร้างรายการเตือนใน D1 ทดสอบ เก็บเหตุจำลองนี้แยกจากเหตุจริง
3. หากคำตอบขาดให้ใช้ \`READ_ROUND_EVIDENCE\` กับรอบเดิมและตรวจเหตุใน D1 ห้ามส่งคำสั่งจำลองซ้ำ หากหลักฐานไม่ครบให้คง OPEN เมื่อเห็นสี่สถานะตรงแผน ให้ตรวจ D และ E ไม่มีการจองหรือแถวใน Sheets ตรวจแถวจริงของ C แล้วจึงปิดและอ่านผลซ้ำตามหัวข้อถัดไป
4. เมื่อสิ้นสุดการทดสอบ ปิด flag และเก็บประวัติของรอบไว้ ห้ามเปิดใน Production

### ปิดผลทั้งรอบใน D1 UAT

ติดตั้ง schema UAT ถึง `0055_issue348_uat_round_close.sql` เฉพาะฐานข้อมูลทดสอบจากโปรไฟล์แยก เปิด `ISSUE348_UAT_ROUND_CLOSE_ENABLED` บน Worker ทดสอบที่ผ่านการตรวจ binding แล้ว ตัวรันใช้ round identity เดิม, fingerprint ของ A, เดือนของ fixture และ Worker รุ่นที่กำลังให้บริการ

```bash
node scripts/issue348-serial-uat-runner.mjs READ_ROUND_EVIDENCE
node scripts/issue348-serial-uat-runner.mjs CLOSE_ROUND
node scripts/issue348-serial-uat-runner.mjs READ_ROUND_EVIDENCE
```

`CLOSE_ROUND` ตรวจหลักฐานรายงานและการจองที่เก็บใน D1 ซ้ำในธุรกรรมปิดรอบ จากนั้นบันทึกผลถาวรหนึ่งค่าต่องาน หากหลักฐานเปลี่ยนหรือยังมี lease หรือ claim ที่ยืนยันเจ้าของไม่ได้ ให้เก็บรอบเป็น `OPEN` และอ่านใหม่ก่อนตัดสินใจ `RECONCILE` ของงานที่จองแล้วต้องมี claim ใน `REVIEW` ตรง epoch และคง journal ของงานเดิม เมื่อปิดผลได้ D1 จะกั้น audit จองใหม่ของรอบนั้น คำตอบขาดให้ตัวรันอ่านผลเดิมครั้งเดียว หากยังเห็น `OPEN` ให้ตรวจ claim และหลักฐานเดิมก่อนส่งคำสั่งครั้งใหม่

`READ_ROUND_EVIDENCE` คืนผล `CLOSED` ที่บันทึกไว้แม้รีสตาร์ตหรือเปลี่ยนรุ่น Worker ผลปิดเป็น snapshot ณ เวลาบันทึก ผู้ตรวจเทียบรายงานในชีต UAT และขั้นกู้ที่แนะนำกับหลักฐานปัจจุบันก่อนรับงาน `RECOVER_OPEN` แสดงสถานะปิดตามใบรับ UAT เช่นกัน `CLOSE_C_FINAL` ยังเป็นขั้นปิด job และ epoch ของ C ส่วน `CLOSE_ROUND` เก็บผลทั้งรอบใน ledger เฉพาะ UAT และคงตัวกั้น canonical สำหรับ Production ใช้ฐานและสมุดทดสอบที่เจาะจงต่อหนึ่งกรณีตามกติกาเปิดรอบเดิม

ทดสอบใน UAT ด้วยกรณี B/C ผ่าน FINAL, B พักก่อนเขียนแล้วส่งสิทธิ์ C, C ยังไม่เริ่มเมื่อข้ามเดือน และกรณีคำตอบหายที่ยังคง claim ตรวจผลผ่าน view `issue348_uat_round_results` และ audit เดิม ตรวจด้วยว่าคำขอจองหลังปิดถูกกั้น หากต้องหยุดใช้เส้นทางใหม่ ให้ปิด flag และเก็บ schema, ใบรับ และ claim เดิมสำหรับการตรวจย้อนหลัง

### เริ่ม cutover และเก็บ claim ใน D1 UAT

สร้าง UUID สำหรับ cutover ครั้งเดียวและใช้ค่าเดิมใน `START_CUTOVER`, `RECOVER_CUTOVER_START` และขั้น `VIEWS` ผู้ตรวจอนุมัติ UUID รุ่น Worker คู่ D1/ชีต บัญชีบริการ และรหัสแท็บป้ายพักก่อนเริ่ม Worker จอง claim กับใบรับเริ่มงานในธุรกรรม D1 เดียว จากนั้นตรวจสิทธิ์อีกครั้งก่อนส่งคำขอตั้งป้ายไปยัง B1:C1 ของแท็บที่ระบุด้วยรหัสโดยตรง อ่านกลับ แล้วรอ 15 วินาทีเพื่อตรวจป้ายและตำแหน่งซ้ำ การเข้า `HELD` บันทึก stamp และ identity คู่เดิมในธุรกรรมเดียวกับการเปลี่ยนสถานะ

เมื่อคำตอบหาย `RECOVER_CUTOVER_START` อ่าน D1 ด้วย UUID เดิม ผล `HELD` ต้องตรงกับใบรับที่บันทึกคู่ป้ายไว้ ผล `STARTING` หรือ `REVIEW` ให้คง claim และตรวจเหตุเดิมต่อก่อนส่งคำสั่งใด ๆ การอ่านคืนใช้ได้หลังเปลี่ยนรุ่น Worker หรือปิด flag เขียน เมื่อระบุรุ่นที่รับคำขอปัจจุบัน และส่งเฉพาะคำขออ่าน D1

ซ้อมใน Workerd ด้วย bundle จาก Wrangler และ D1 ในเครื่อง เรียก `START_CUTOVER` และ `PROBE_VIEWS` จากนั้นจำลองคำตอบ `ADOPT_VIEWS` หาย ตัวรันอ่านคืนได้จาก D1 สรุปพบการตั้งป้าย B1:C1 หนึ่งคำขอและใบรับ `VIEWS` หนึ่งรายการ OAuth และ Sheets ใช้ข้อมูลจำลองในการซ้อมนี้

ชุดตรวจในเครื่องล่าสุดผ่าน 2,904 กรณี ข้าม 6 ชุดตรวจที่เกี่ยวข้องผ่าน 119 กรณี และ START/VIEWS บน release schema ผ่าน 19 กรณี Wrangler dry-run ผ่านทั้งสองโปรไฟล์ ติดตั้งโครง `0005_issue348_uat_cutover_start.sql` เฉพาะ D1 UAT หลังเก็บ Time Travel bookmark การอ่านกลับยืนยันสองตาราง หก trigger ตัวกั้น serial 17 ตัว และไม่มี approval, claim, round identity, งานคิว หรือใบรับ cutover การตรวจ D1 ผ่านและไม่พบ foreign key violation

```mermaid
sequenceDiagram
    participant R as ตัวรัน UAT
    participant W as Worker แยก
    participant D as D1 UAT
    participant S as Google Sheets UAT
    R->>W: START_CUTOVER ด้วย UUID ที่เตรียมไว้
    W->>D: ตรวจ approval และจอง claim กับใบรับเริ่มงาน
    W->>S: ตรวจป้ายเดิมและตั้งป้ายพักที่ B1:C1 ของแท็บที่อนุมัติ
    W->>S: อ่าน stamp, identity และตำแหน่งซ้ำหลังรอ 15 วินาที
    W->>D: บันทึกคู่ป้ายเดิมและเข้า HELD ใน batch เดียว
    opt คำตอบขาดหาย
        R->>W: RECOVER_CUTOVER_START ด้วย UUID เดิม
        W->>D: อ่าน STARTING, REVIEW หรือ HELD จากหลักฐานเดิม
    end
```

### รับรอง RAW, DETAIL และ VIEWS ใน D1 UAT

Worker ใช้ `PROBE_VIEWS` เพื่ออ่านกริดครบสี่แท็บและป้ายพักจากชีต UAT หลังเทียบ claim กับคู่ป้าย `HELD` ที่เก็บจาก START ผู้ตรวจอิสระเตรียม digest จากสูตรและ marker ที่เห็นในชีต และบันทึกใน approval รุ่น Worker สำหรับ claim นั้น ผู้รันส่ง `ADOPT_VIEWS` ด้วย digest ที่ตรวจแล้ว Worker อ่านซ้ำ ตรวจรุ่น binding บัญชีบริการ เวลา UTC ของ D1 และ claim ก่อนบันทึก `VIEWS` กับ audit ในธุรกรรมเดียว ขั้นนี้ส่งเฉพาะคำขออ่านไป Sheets การตั้ง freeze แถวและรูปแบบเซลล์อยู่นอกหลักฐานสูตรของขั้นนี้

เมื่อคำตอบ `ADOPT_VIEWS` หาย ตัวรันใช้ `RECOVER_VIEWS` อ่าน D1 ด้วย claim และ digest เดิมหนึ่งครั้ง ถ้ายังอ่านยืนยันไม่ได้จะจบที่ `VIEWS_ADOPTION_UNKNOWN` หลักฐานเดิมอ่านคืนได้หลังเปลี่ยนรุ่น Worker หรือปิด flag เมื่อระบุรุ่นที่รับคำขอในขณะนั้น

ติดตั้ง migration `0004_issue348_uat_view_approval.sql` ใน D1 UAT แยกหลังเก็บ Time Travel bookmark การอ่านกลับยืนยัน trigger 6 ตัวและตัวกั้น serial 17 ตัว `quick_check` ผ่านและไม่พบ foreign key violation จำนวน approval, claim, round identity, งานคิวและใบรับ `VIEWS` ยังเป็นศูนย์ ส่วน Worker UAT ยังรอสิทธิ์อัปโหลดและบัญชีบริการชีต UAT

ชุดตรวจในเครื่องรอบ VIEWS ผ่าน 2,893 กรณี ข้าม 6 หลังเพิ่มการป้องกันการแทนที่ audit ด้วย `UPDATE OR REPLACE` ชุด regression ที่เกี่ยวข้องผ่าน 71 กรณี และเทสต์ VIEWS บน release schema ผ่าน 10 กรณี Wrangler dry-run ผ่านทั้งสองโปรไฟล์

```mermaid
sequenceDiagram
    participant R as ตัวรัน UAT
    participant W as Worker แยก
    participant D as D1 UAT
    participant S as Google Sheets UAT
    R->>W: PROBE_VIEWS ด้วย claim ของ cutover
    W->>D: ตรวจรุ่นและสิทธิ์อ่านตาม claim
    W->>S: อ่านป้ายพัก สูตร และค่าครบสี่แท็บ
    W-->>R: MATCHED พร้อม digest ที่ตรงกับหลักฐานอิสระ
    R->>W: ADOPT_VIEWS ด้วย claim และ digest เดิม
    W->>S: อ่านยืนยันสูตร แถวว่าง และป้ายพักอีกครั้ง
    W->>D: ตรวจสิทธิ์และบันทึก VIEWS กับ audit ใน batch เดียว
    opt คำตอบขาดหาย
        R->>W: RECOVER_VIEWS ด้วย claim และ digest เดิม
        W->>D: อ่าน receipt และ audit โดยไม่ส่งคำขอ Sheets
    end
```

### ปรับสูตร DAILY_J และ REPORTS ในชีต UAT

หลัง D1 ยืนยัน `VIEWS` ให้ใช้ `PROBE_REPORT_STAGE` ตรวจ `DAILY_J` ก่อน เมื่อได้ `MATCHED` ตรง digest ที่ผู้ตรวจอนุมัติจึงใช้ `APPLY_REPORT_STAGE` พร้อม manifest เดิม ขั้น `REPORTS` เริ่มได้เมื่อ `DAILY_J` มีใบรับ `VERIFIED` ของ claim เดียวกัน ตั้ง `ISSUE348_UAT_REPORT_STAGE` และ `ISSUE348_UAT_REPORT_MANIFEST_SHA256` แยกตามขั้น ผู้ตรวจออก approval ตามรุ่น Worker และ digest ของแต่ละขั้น

Worker ตรวจคู่ป้ายพัก สิทธิ์ และสูตรตั้งต้นก่อนบันทึก `IN_FLIGHT` แล้วส่ง `findReplace` แบบตรงทั้งเซลล์ตามตำแหน่งที่อยู่ในแผน อ่านกลับครบก่อนเปลี่ยนเป็น `VERIFIED` และคืนสถานะผู้ดำเนินการเป็น `HELD` ใน D1 batch เดียว ถ้าคำตอบจาก Sheets หรือ Worker ขาดหาย `RECOVER_REPORT_STAGE` อ่าน D1 ด้วยขั้น claim และ digest เดิม ผล `IN_FLIGHT` ให้คงหลักฐานเดิมและตรวจเหตุค้างก่อนส่งคำขอเพิ่มเติม ผล `VERIFIED` ใช้ตรวจสิทธิ์ของขั้นถัดไป

ซ้อม bundle จริงใน Workerd ด้วย D1 ในเครื่องและตัวจำลอง OAuth/Sheets ผ่านตั้งแต่ `START` ถึง `REPORTS` ตัวจำลองรับคำขอตั้งป้ายหนึ่งครั้งและ batch สูตรสองครั้ง ขนาด 997 และ 252 เซลล์ตามลำดับ เมื่อตัดคำตอบของ `ADOPT_VIEWS` และ `APPLY_REPORT_STAGE` สำหรับ `REPORTS` ตัวรันอ่านใบรับเดิมได้ ผลนี้เป็นหลักฐานในเครื่อง ผล UAT ต้องอ่านจาก Worker และชีตทดสอบจริง

ชุดตรวจในเครื่องล่าสุดผ่าน 2,910 กรณี ข้าม 6 ชุดเฉพาะผ่าน 95 กรณี และชุดที่ใช้ release schema ผ่าน 21 กรณี Wrangler dry-run ผ่านสองโปรไฟล์ ติดตั้งโครง `0006_issue348_uat_report_stages.sql` บน D1 UAT หลังเก็บ Time Travel bookmark การอ่านกลับพบสองตาราง หก trigger ตัวกั้น serial 17 ตัว และจำนวน approval, claim, งานคิว คราวทดสอบและใบรับยังเป็นศูนย์ การตรวจ D1 ผ่านและไม่พบ foreign key violation

```mermaid
sequenceDiagram
    participant R as ตัวรัน UAT
    participant W as Worker แยก
    participant D as D1 UAT
    participant S as Google Sheets UAT
    R->>W: PROBE_REPORT_STAGE ด้วย stage และ claim เดิม
    W->>D: ตรวจ approval และใบรับขั้นก่อนหน้า
    W->>S: อ่านป้ายพักและสูตรเป้าหมาย
    W-->>R: MATCHED พร้อม digest ที่ได้รับอนุมัติ
    R->>W: APPLY_REPORT_STAGE ด้วย digest เดิม
    W->>D: บันทึก intent IN_FLIGHT
    W->>S: เปลี่ยนเฉพาะเซลล์ที่สูตรตั้งต้นตรง จากนั้นอ่านกลับ
    W->>D: บันทึก VERIFIED และคืน HELD ใน batch เดียว
    opt คำตอบขาดหาย
        R->>W: RECOVER_REPORT_STAGE
        W->>D: อ่านสถานะของ stage และ digest เดิม
    end
```

### เปิดใช้รายวันต่อเนื่องและปล่อย claim ใน UAT

ก่อนเตรียมข้อมูล A ให้ผู้ตรวจอนุมัติ `ACTIVATE` และ `RELEASE` แยกกันสำหรับรุ่น Worker, claim, binding และบัญชีบริการ UAT เดียวกัน ใช้ `ISSUE348_UAT_CUTOVER_FINAL_PROOF_SHA256` เป็น SHA-256 ของอาร์เรย์ JSON `[namespace, "cutover-final-report-proof", viewsDigest, dailyJDigest, reportsDigest]` โดย `namespace` คือ `malipang-issue348-serial-uat-v1` และ digest ทั้งสามมาจากใบรับ `VERIFIED` ของ claim เดิม

`ACTIVATE_CUTOVER` อ่านสูตรที่ติดตั้งและป้ายพักอีกครั้ง ตรวจรหัสแท็บและ D1 ที่ยังไม่มีรายการค่าใช้จ่าย จากนั้นบันทึก `ACTIVE` ใน D1 และถือ claim เดิมต่อ `RELEASE_CUTOVER` ตรวจหลักฐานซ้ำแล้วจอง intent `IN_FLIGHT` ก่อนเปลี่ยน B1:C1 ของแท็บรายวันที่อนุมัติด้วยคำขอเดียว เมื่อ Google ยืนยันผลครบสองเซลล์และอ่านกลับตรงกัน Worker บันทึก `VERIFIED` เปลี่ยนสถานะ cutover เป็น `COMPLETE` และปล่อย claim ใน D1 batch เดียว

เมื่อคำตอบหาย `RECOVER_ACTIVATE_CUTOVER` และ `RECOVER_RELEASE_CUTOVER` อ่านเฉพาะ D1 ด้วย claim และ digest เดิม ผล `IN_FLIGHT` หมายถึงยังถือ claim อยู่ ให้ตรวจหลักฐานเดิมก่อนดำเนินการต่อ ผล `RELEASED` ใช้ยืนยันว่าจบการเตรียม cutover แล้วจึงเริ่มเตรียม A

การซ้อม Worker bundle บน Workerd ใช้ D1 ในเครื่องและตัวจำลอง Google ผ่านตั้งแต่ `START` ถึง `RELEASE` พบการตั้งป้ายพักและป้ายพร้อมอย่างละครั้ง พร้อม batch สูตร 997 และ 252 เซลล์ เมื่อจำลองคำตอบขาด ตัวรันอ่าน D1 คืนได้ทั้งสองขั้น การทดสอบย่อยจำลองคำตอบ Google ขาดระหว่าง `RELEASE` แล้วพบ claim เดิมยังค้าง `IN_FLIGHT` และมีคำขอเขียนครั้งเดียว ผล UAT ยังต้องยืนยันบน Worker และชีตทดสอบจริง

ติดตั้งเฉพาะโครง `0007_issue348_uat_cutover_finalize.sql` บน D1 UAT แยกหลังเก็บ Time Travel bookmark การอ่านกลับยืนยันสองตาราง หก trigger ตัวกั้น serial 17 ตัว และผล `quick_check` ผ่านโดยไม่มี foreign key violation จำนวน approval, ใบรับ finalization, ค่าใช้จ่าย และงานคิวยังเป็นศูนย์

ชุดตรวจในเครื่องสำหรับขั้นนี้ผ่าน 2,917 กรณี ข้าม 6 ชุดเฉพาะผ่าน 107 กรณี และ Wrangler dry-run ผ่านทั้งโปรไฟล์หลักและ UAT ผลบริการจริงยังอยู่ที่ 0 จาก 5 เกณฑ์

```mermaid
sequenceDiagram
    participant R as ตัวรัน UAT
    participant W as Worker แยก
    participant D as D1 UAT
    participant S as Google Sheets UAT
    R->>W: ACTIVATE_CUTOVER ด้วย claim และ proof เดิม
    W->>S: ตรวจสูตรที่ติดตั้งและป้ายพัก
    W->>D: บันทึก ACTIVE และถือ claim เดิม
    R->>W: RELEASE_CUTOVER ด้วย claim และ proof เดิม
    W->>S: ตรวจสูตรและป้ายพักอีกครั้ง
    W->>D: จอง intent IN_FLIGHT
    W->>S: เปลี่ยน B1:C1 หนึ่งครั้งและอ่านกลับ
    W->>D: บันทึก VERIFIED, COMPLETE และปล่อย claim พร้อมกัน
    opt คำตอบขาดหาย
        R->>W: RECOVER_ACTIVATE_CUTOVER หรือ RECOVER_RELEASE_CUTOVER
        W->>D: อ่านหลักฐาน claim และ proof เดิม
    end
```

### ข้อมูลสมมติและหลักฐานที่ผู้ตรวจต้องเก็บ

สร้างข้อมูลตั้งต้นด้วย `node scripts/issue348-serial-uat-fixture.mjs <run-uuid> <case> <YYYY-MM>` ใช้ `planSha256` เดิมเมื่อรับช่วงรอบเดิม ข้อมูล A เป็นงานตั้งต้นนอกชุดที่เลือก ผลที่ระบุใน fixture คือค่าคาดหวังสำหรับให้ผู้ตรวจเทียบ ผลจริงต้องอ่านจาก D1 กับ Sheets ของรอบนั้น

| เกณฑ์ | กรณีใน fixture | หลักฐานจากบริการทดสอบ |
| --- | --- | --- |
| B สำเร็จหรือพักอย่างปลอดภัย | `success`, `safe-hold` | A ยังมีหลักฐานเดิม B มี job/epoch และแถวที่ยืนยัน หรือมีเหตุพักก่อนส่งคำขอ C จองและปิดรายการตามหลักฐาน |
| Google ตอบไม่ถึงผู้รัน | `google-ack-lost`, `google-ack-stays-unknown` | ระบุจุดตัดคำตอบหลังส่งถึง Sheets ตรวจ claim, intent และแถวเดิม ระหว่างผลไม่ชัดมี C ที่จองแล้วเป็นศูนย์ การรับช่วงภายหลังใช้หลักฐานใหม่และเก็บคำขอเดิม |
| หยุดหลังจอง B/C หรือจองแข่ง | `runner-stops-after-b`, `runner-stops-after-c`, `successor-race` | ใช้ roundId เดิมหลังรีสตาร์ต อ่าน audit และหลักฐาน job/epoch ของการจอง C พบผู้สืบทอดจาก B ได้มากสุดหนึ่ง |
| ข้ามเดือน เปลี่ยนรุ่น และหลาย DETAIL | `cross-month`, `worker-replaced`, `worker-replaced-unreadable`, `many-detail` | เปิดรอบและจอง B ในเดือนของค่าใช้จ่ายทั้งชุด แล้วอ่าน B หลังเข้า `readbackMonth` ตามเดือนที่ผูกไว้ C ยังไม่เริ่มเมื่อพ้นเกณฑ์เดือนปัจจุบัน ตรวจรุ่นที่สร้างหลักฐานและผลทีละ DETAIL แยกกรณี |
| ทวนยอดและคำสั่งถัดไปโดยผู้ตรวจอิสระ | `four-statuses` | อ่านตัวเลือกและผลปิดรอบจาก D1 เทียบกับแถวจริงของงานที่ยืนยัน ตรวจสถานะ claim การจอง C และขั้นถัดไปตามคู่มือ |

ผู้ตรวจใช้ `roundId` จากใบรับ identity ที่ยืนยันไว้แล้วเป็นตัวอ้างอิง ดึง `round_id` และ `evidence.state` จาก `issue348_uat_round_closes` โดยใช้ `evidence.selected` เป็น `selected_count` ใช้ `serial_pilot_round_items` สำหรับ `items` และ `issue348_uat_round_results` สำหรับ `results` โดยตรึงรอบเดียวกัน ดึง `audit` จาก `admin_audit` เฉพาะ `ISSUE296_SERIAL_EXPENSE_HANDOVER` ของรอบเดียวกัน ใช้ `after_json.roundId`, `before_json.predecessorJobId` และ `entity_key` เป็น `round_id`, `predecessor_job_id` และ `successor_job_id` ตามลำดับ ใส่ `predecessorJobId`, `expectedSuccessorJobId` และ `expectedByJob` จากการจับคู่รหัสงานกับ fixture เรียก `node scripts/issue348-serial-uat-results.mjs <round-uuid> <expected-successor-count> <snapshot.json>` โดยใช้ `expectedSuccessorReservations` จาก fixture ตัวตรวจนี้ทวนยอดและ audit ที่บันทึกแล้ว การตัดสินผลคำขอที่ยังอาจค้างต้องอ่านหลักฐาน Sheets และ journal เพิ่ม

## ผลตรวจวันที่ 1 ธันวาคม 2569

### Workerd ในเครื่อง

| กรณี | ผลที่ตรวจได้ |
| --- | --- |
| A พัก แล้ว B และ C ปิด | ตรวจ B ครบ 12 DETAIL และ C ครบ 2 DETAIL ทั้งคู่ผ่าน FINAL และรายงาน |
| A พัก แล้ว B พักก่อนเขียน | C รับป้ายพักเดิมและปิดครบ หลังคำตอบคืนป้ายหาย Worker รุ่นใหม่กู้ intent เดิมด้วยการอ่านกลับ เกิดคำขอคืนป้ายครั้งเดียว |
| Google รับ DAILY ของ B แต่คำตอบหาย | ตัวจำลองส่งคำตอบที่ตรวจโครงสร้างผ่าน แล้ว Worker หยุดก่อนบันทึกการรับใน D1 พบคำขอเขียนครั้งเดียว เมื่ออ่านแถวเดิมตรงจึงยืนยัน B ส่วนชุดที่แถวไม่มี marker หลังอ่านสองครั้งคง claim ใน REVIEW และจอง C เป็นศูนย์ |
| ตัวรันและ Worker เริ่มใหม่ | CLI โปรเซสใหม่อ่านใบจอง B และ C เดิม การแข่งจอง C พร้อมกันสี่คำขอได้หนึ่ง audit และหนึ่ง epoch |
| ข้ามเดือน พ.ย. เป็น ธ.ค. ตามเวลาไทย | B ปิดในเดือน พ.ย. Worker รุ่นใหม่อ่านใบรับเดิมในเดือน ธ.ค. คำขอจอง C ถูกปฏิเสธ และไม่มีคำขอไปยัง Google ระหว่างตรวจ |
| ทวนยอดสี่สถานะ | โปรเซสใหม่อ่านรอบเดิมที่ยัง OPEN ได้ VERIFIED, PARKED, RECONCILE และ NOT_STARTED อย่างละหนึ่งรายการ เทสต์ปิดรอบสี่หมวดของคิวเดิมมีหลักฐานแยก ผลนี้เป็นการอ่านก่อนเพิ่มคำสั่งปิดรอบ UAT |

ชุดฐาน B และการจอง C ผ่าน 3,010 กรณี ข้าม 6 ชุดรวมหลังเพิ่มวงจร C ผ่าน 3,009 ข้าม 6 และมีหนึ่งเทสต์เดิมไม่ผ่าน เมื่อรันไฟล์ที่มีเทสต์นั้นแยก ผ่าน 2 จาก 2 ชุดเฉพาะล่าสุดผ่าน 20 กรณี Typecheck และ Wrangler dry-run ผ่าน

### ตรวจร่วมกับ #296 ก่อน merge

ใช้ฐาน canonical `2fe2cfb793799bc47038464954caaf340344cf4b` ซึ่งรวม #398 และ #399 บนสาขา `codex/issue348-round-close-2fe2cfb` ขอบเขต `DEV_OWNED` ระดับ L0 ในรอบทดสอบนี้ อ่านภาพรวมระบบ หน้า 3 สำหรับการกู้ DETAIL และคืน claim หลัง FINAL และหน้า 8 กับ sequence 6 สำหรับ B → C และการปิดผลรอบ

- ชุดร่วม 16 กรณีผ่าน การกู้ #296 ยืนยัน DETAIL แถวเดิมหลัง lease หมดและคืนคิวโดยไม่เขียน DETAIL ซ้ำ เทสต์คืนป้ายและ claim หลัง FINAL เก็บรายการที่จบแล้วไว้และไม่เขียน projection ซ้ำ
- Workerd กับ Google จำลองปิดรอบสี่สถานะอย่างละหนึ่งจากทาง B พักก่อนเขียนและ C ผ่าน FINAL การแข่งจองสี่คำขอเหลือหนึ่ง audit ตัวรันส่งปิดรอบครั้งเดียวแม้คำตอบหาย และโปรเซสใหม่อ่านผลเดิมจาก D1
- Workerd ตรวจ B ครบ 12 DETAIL และ C ครบ 2 DETAIL ทั้งสองผ่าน FINAL และปิดรอบเป็น `VERIFIED` สองงาน ขั้นปิดรอบไม่ส่งคำขอไปยัง Sheets
- กรณีหลักฐานเปลี่ยนระหว่างตรวจหรือขาดตัวกั้นการจองยังไม่ปิดรอบ ชุด schema ทดสอบใช้ `0055` เฉพาะ UAT ตรวจตัวกั้น canonical 17 ตัวและ foreign keys ผ่าน

### บริการ UAT

D1 แยกเพิ่มเฉพาะ schema ถึง `0054` ตรวจโครงสร้างของชุดที่เพิ่มรวม 243 รายการ ตารางที่ตรวจทั้ง 58 ตารางยังว่าง ตัวกั้น serial ปิดครบ 17 ตัว ตรวจ SQLite และ foreign keys ผ่าน เมื่อค้น Worker ตามชื่อ UAT ได้ HTTP 404 การอัปโหลดก่อนหน้านี้ถูก HTTP 403 เพราะขาด Workers Scripts Write และบัญชีของชีตยังมีสิทธิ์เฉพาะเจ้าของ ผลบริการจริงยังอยู่ที่ **0 จาก 5 เกณฑ์**

## หลักฐานในเครื่อง ณ 23 พฤศจิกายน 2569

สถานะนี้เป็นหลักฐานการพัฒนาในเครื่อง ณ 23 พฤศจิกายน 2569 ไม่ใช่สถานะ Production และ **ยังไม่พร้อมรับงาน #348** การเขียน Google/D1 จริงและการปล่อยรุ่นต้องมีอำนาจและ gate แยกตาม #296 ค่า barrier ใน migration คงปิดโดยปริยาย

| เกณฑ์ | สิ่งที่มีและหลักฐานในเครื่อง | ที่ยังต้องทำก่อนรับงาน |
| --- | --- | --- |
| A เดิมและผลเขียนไม่ชัด | SETTLE ตรวจ preimage/postimage; A และหลักฐานเดิมคง REVIEW/OPEN เมื่อคำตอบ Google หายเก็บ claim/intent, stale delivery ไม่เขียนซ้ำ (provider mock ที่ DAILY/RAW/DETAIL) | พิสูจน์สถานะ provider จริงและ fence รวม writer เดิม/มนุษย์/in-flight ตาม #296; ห้ามอนุมานจากการหาแถวไม่พบครั้งเดียว |
| พัก B และส่งสิทธิ์ C | hold CAS แข่ง lease เก็บ B REVIEW และ claim; test signed oracle จำลองผูก B→C กับ epoch, nonce และ fence; Worker mock ทำ C ผ่าน DAILY, RAW, สอง DETAIL, FINAL | oracle/fence ภายนอกยังไม่มีหลักฐานใช้งานจริง, mock ไม่พิสูจน์การสิ้นสุด request ของ A หรือการกัน writer ตลอด C; เส้นทางสั่งงานจริงต้องผ่าน authority แยก |
| ผลสี่หมวด | D1 จำลองปิด PARKED, VERIFIED, NOT_STARTED, RECONCILE ในรอบเดียว, claim/source/revoke แข่ง close rollback, ACK หายอ่านผลเดิม; 100 รายการผ่าน fixture. `final-whole` ทดสอบ RUN_SERIAL invocation เดียวตั้งแต่เปิดรอบ พัก B ส่งสิทธิ์ C จน Worker ทำ DAILY, RAW, สอง DETAIL, FINAL และ runner บันทึก/ปิดรอบ PARKED + VERIFIED; receipt รอบนี้เป็น 0 ก่อน runner RECORD และเป็น 1 ที่ผูก job/proof/รุ่น C หลังปิด | injected coordinator, provider readback, notice, backup, oracle และ fence เป็น mock; CLI ปกติไม่มี coordinator หรือ durable store และ round-mode หยุดแบบ fail closed; `tests/helpers/serial-local-mock-cli.mjs` เป็น launcher synthetic ที่ไม่รับ URL/key และไม่ใช้ Worker/D1 จริง. fault matrix และ process kill ทั้งเส้นทางยังไม่ครบ; ห้าม activate barriers เพื่อใช้จริง |
| VERIFIED ที่ปิดแยกจากผลรายการ | receipt `pilot-finish-v2` เก็บ canonical inputs; close guard ตรวจ source, journal, preimage, marker, expected set, claim และ audit ใน D1. local D1 positive control ตรวจถอน close guards 5 ตัวและ dependencies 63 ตัวทีละตัว แล้ว rollback | ตรวจชื่อ guard ที่ระบุใน 0079 ไม่ได้พิสูจน์ body ของ DDL หรือทุก guard ทั้งระบบ; barriers ยังปิด และต้องพิสูจน์ trusted Worker/DDL ก่อนรับรอง |
| อ่านข้ามเดือน/รุ่น | READ_HISTORICAL ผูก snapshot เดือน/รุ่นกับ audit/epoch; READ_ROUND อ่าน v2 CLOSED ข้ามรุ่นโดยไม่ส่งหรือจองใหม่; v1 ขาดหลักฐานจึงไม่ผ่าน | สืบทอดสายเพื่อให้สิทธิ์เขียนข้ามรุ่นยัง fail closed; snapshot เก่าไม่มีหลักฐานต้อง RECONCILE และยังต้องทดสอบ migration/version drift แบบครบเส้นทาง |
| ตัวรันถูกตัด | subprocess SIGKILL หลัง synthetic OPEN/B/C, HOLD และ mock transfer commit แล้ว restart ไม่ส่งซ้ำ; identity local ถูกสร้างและ fsync ก่อน SETTLE/OPEN; restart ที่มี marker หยุด reconcile. SIGKILL process group หลัง provider model commit DAILY/RAW/DETAIL แล้วเปิด Miniflare D1 เดิมและส่งข้อความเดิมอีก ทั้ง Worker รุ่นเดิมและรุ่นใหม่ผ่าน 6/6: local mock พัก C เป็น REVIEW เมื่อ lease หมดและ intent ค้างตรงสาย โดยคง claim/intent และไม่ส่ง provider ซ้ำ; ทดสอบ renewal แข่ง hold, lease token และ generation ไม่ตรง. RECOVER_ROUND อ่านเหตุ C ขณะรอบ OPEN ได้โดยไม่ส่ง mutation | Worker code รันใน Node พร้อม local D1/workerd, provider model คงสถานะในไฟล์; ไม่ใช่การ kill production Worker isolate หรือ Google จริง และ fixture จำลองเวลา D1 โดยเปลี่ยน lease พร้อมคืน trigger ใน batch. ยังไม่ได้ทดสอบ external provider process ที่ตอบช้าหลัง kill; การพักข้ามรุ่นเป็นเพียง containment ใน mock ไม่ให้สิทธิ์เขียน. ผลนี้ไม่พิสูจน์คำขอเก่าหยุดหรือ recovery จนปิดรอบทุกจุด; external fence ของ #296 ยังจำเป็น. Identity file ผูกเฉพาะ directory เดิมที่เชื่อถือได้ ไม่ครอบเปลี่ยน/ลบ directory, ย้ายเครื่อง หรือ malicious same-UID |
| หลาย DETAIL และเวลา | Worker mock C ผ่านสอง DETAIL; progress ผูกชุดหลักฐานและมี inactivity/absolute cap | ต้องทดสอบจำนวนมาก, เวลาจริงและข้อจำกัด D1/Worker ภายใต้โหลด; ไม่ถือ Miniflare เป็น quota/latency จริง |
| คู่มือและภาพ | README, HTML, sequence, SVG และ PDF อธิบายขอบเขตของร่างและ gate แยก | PDF ระบบ 8 หน้า, serial 1 หน้า และ sequence 6 หน้าสร้างใหม่; ผู้ประสานงานตรวจ serial หน้า 1 และ sequence หน้า 6 รุ่นล่าสุดแล้วไม่พบ clipping. ผู้ตรวจอิสระตรวจ map หน้า 8 ในรุ่นก่อนแก้ถ้อยคำข้ามรุ่น และตรวจ serial หน้า 1 กับ sequence หน้า 6 รุ่นล่าสุดแล้ว ไม่พบ clipping ในหน้าที่ตรวจ. ไม่ได้ตรวจทุกหน้าหรือเทียบ pixel ต่อ pixel; เผยแพร่ไม่เท่ากับ deploy |
| ตรวจเต็มและ dry-run | `npm run check` exit 0: ผ่าน 2,597, ล้มเหลว 0, ข้าม 6 จาก 2,603 tests; `npx wrangler deploy --dry-run` exit 0 บน revision โค้ดล่าสุดก่อนปรับ audit นี้. D1 partial 0069/0070 ตรวจ rollback, partial commit/rerun และ producer fail closed ผ่าน 4/4 รวม fence/G7; ไม่ใช่หลักฐาน deploy migration จริง | ผู้ตรวจอิสระทบทวน containment ข้ามรุ่นและ OPEN summary แล้วไม่พบ blocker ใหม่ในขอบเขต local mock ภายใต้ข้อจำกัดในตาราง; ยังต้องปิดช่องหลักฐานที่ค้างก่อนรับงาน และ dry-run ไม่ใช่การ deploy หรือหลักฐาน Production |

## หลักฐานที่ใช้รับช่วง

`RECOVER_ROUND` อ่านรอบเดิม ไม่สั่งปิด: ถ้ายัง OPEN ให้หยุดกระทบยอด เพราะ close เดิมอาจยังค้าง. หากยืนยันสาย B → C จาก audit, snapshot และหลักฐานการส่งต่อได้ ให้ติดตาม C ที่จองแล้ว หากคำตอบปิดรอบหายแล้วพบ CLOSED ให้อ่านผลที่บันทึกไว้ในรอบเดิม ทั้งผล VERIFIED, ผลจำลองหรือผลที่ยังต้องกระทบยอด. เริ่มจาก `READ`/`LIST_RECENT` เพื่อดู round และ snapshot; ดู audit, epoch, job, claim และ journal ที่ระบุงานและรุ่นก่อนตัดสินใจ. สถานะ claim ที่แสดงเป็นของทั้งไฟล์และอาจเป็นของงานอื่น. `READ_HISTORICAL`/`READ_ROUND` เป็นการอ่านย้อนหลังเท่านั้น ไม่ใช่ proof ว่าชีตปัจจุบันตรงหรือสิทธิ์จองต่อ; หากไม่มี snapshot หรือหลักฐานขัดกันให้ RECONCILE. `CLOSE_MOCK_ROUND` รับเฉพาะ localhost + flag จำลอง และ Worker ต้องเป็น `APP_ENV=test`; รอบ OPEN ต้องมี coordinator จำลองยืนยัน quiescence ผูก round/รุ่น/fence/nonce ก่อนส่ง ส่วน CLI ปกติไม่มี coordinator; เมื่อคำตอบหาย runner อ่านรอบเดิมโดยไม่ส่งคำสั่งซ้ำ.

หลังรวม test gate รูปจริงเข้ากับ branch: `npm run check` ที่ `f28329a` ได้ 2,597 ผ่าน / 6 ล้ม / 0 ข้าม จาก 2,603; หกข้อเป็น live prerequisites ที่ยังขาดตาม [handoff](LIVE_TEST_INPUTS_HANDOFF_TH.md), ไม่ใช่ผลอ่านภาพจริง. `wrangler deploy --dry-run` ผ่าน. ผล 2,597/0/6 ในตารางเป็นก่อนรวม test gate และเก็บไว้เป็นหลักฐานตามเวลาตรวจ.

## เพิ่มเติม: ตรวจหลักฐาน B ซ้ำใน local mock · 24 พฤศจิกายน 2569

บน integration candidate ที่สืบทอดจาก `1df000b365a8359d64eb893928e55b299e8eb325` การอ่าน context และ batch จอง C ตรวจซ้ำว่า B ยังไม่มีหลักฐานที่ขัดกับการพัก เช่น projection, row index, failed job และ attempt; ผลที่ไม่ชัดยังไม่ให้ส่งซ้ำหรือปล่อย claim. ตัวทดสอบ D1 จำลองทดสอบก่อนอ่านและก่อน batch รวมคีย์ย่อย คีย์คล้ายกัน และ DLQ; Codex ตรวจ 22 กรณีผ่านก่อนเพิ่มกรณี guarded DLQ และอีก 2 กรณี guarded ผ่านที่ test tree หลังแก้ (`beed38b` ต่อด้วยการยอมรับทั้งผล producer RECORDED/UNCERTAIN). Reviewer อิสระทดสอบ guard เดิม 17/17 และ 7 กรณีเพิ่ม 7/7 บน SHA ที่บันทึกใน workspace. ผลเหล่านี้ไม่ใช่หลักฐาน Google, external writer หรือ fence จริง; barriers ยังคงปิดและ UAT/Production ยัง UNKNOWN. การตั้งค่า guarded DLQ ใน fixture เคยบันทึกแถวแล้วคืน UNCERTAIN ซึ่งต้องตรวจแยกจากผล handoff.

ชุดภาพส่วนตัว: manifest อยู่นอก Git; local contract ตรวจเจ็ดรูปและ hash โดยไม่มี live result. ผลคาดหวังของเจ้าของยังแยกจากผลระบบ; ปีในภาพ 02 ยังไม่ยืนยันโดยอิสระ จึงไม่อ้างความถูกต้องของอายุภาพนั้น. Reviewer ตรวจภาพด้วย OCR ในเครื่องเท่านั้น. การรันทั้งชุดและ dry-run ต้องบันทึกใหม่บน SHA ส่งมอบ; ผล `f28329a` หรือ `fcfdba6` ใช้แทนผลล่าสุดไม่ได้. ปลายทางทดสอบ, config ที่เกี่ยวข้อง, หลักฐาน external fence และ gate #296 ยังต้องยืนยันก่อน UAT หรือเขียนจริง.
