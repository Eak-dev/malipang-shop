# ลำดับการส่งค่าใช้จ่ายจาก D1 ไป Google Sheets

ใช้รับช่วงงาน #296 และ #348 ใน PR #349 อ้างอิงโค้ด `5a72db3` อ่านจากบนลงล่าง ลูกศรทึบคือการเรียกหรือส่งงาน ลูกศรประคือผลที่ตอบกลับ **A** คือรายการเดิมที่พัก **B** คือรายการแรกที่ได้รับสิทธิ์ และ **C** คือรายการถัดไป ทั้งสามเป็นชื่อสมมติ ภาพอธิบายโค้ดใน PR ส่วนสถานะคิวและจำนวนที่ส่งบน Production ต้องตรวจแยกตามเวลาจริง

[เปิดฉบับ PDF](serial-sequence.pdf) · [ภาพรวมระบบ](README.md) · [คู่มือ UAT และการใช้งาน](../ISSUE296_NORMAL_QUEUE_PILOT_TH.md)

[กู้ DAILY ย้อนหลังแล้วจอง B หนึ่งรายการ](#7-กู้-daily-ย้อนหลังแล้วจอง-b-หนึ่งรายการ)

## 1. จากการกดยืนยันใน LINE ถึงงานรอใน D1

```mermaid
sequenceDiagram
    autonumber
    participant L as LINE
    participant H as Webhook
    participant Q as Cloudflare Queue
    participant W as Worker คิว
    participant D as D1
    L->>H: POST /webhook/line พร้อมเหตุการณ์ยืนยัน
    H->>H: ตรวจขนาดและลายเซ็น แล้วแปลงเหตุการณ์
    H->>Q: ส่ง LINE_EVENT เข้าคิว
    H-->>L: HTTP 200 หลังรับเข้าคิว
    Q->>W: ส่ง LINE_EVENT ให้ประมวลผล
    W->>D: ตรวจเหตุการณ์ซ้ำ สิทธิ์ และรุ่นค่าใช้จ่าย
    W->>D: ยืนยันรายการและสร้าง sync_jobs เมื่อเปิดซิงก์
    D-->>W: ธุรกรรมผ่าน งานรายงานเป็น PENDING
    W->>Q: ส่ง SHEETS_SYNC หลังบันทึก D1
    Note over Q,D: ถ้าข้อความปลุกส่งไม่ถึง งาน PENDING ยังอยู่ใน D1
```

HTTP 200 ยืนยันว่า webhook รับเหตุการณ์แล้ว ส่วนยอดที่ร้านยืนยันดูจาก `expense_events` และรุ่นข้อมูลใน D1 เมื่อมี claim ของไฟล์อยู่ใน `REVIEW` ตัวกู้คิวงดส่งงาน ส่วนข้อความที่ถึง Worker แล้วอาจจบด้วย `BLOCKED` และ ACK โดยงานรอยังอยู่ใน D1. [Webhook](../../src/webhook/handler.ts) · [ยืนยันและสร้างงาน](../../src/expense/confirm.ts) · [ปลุกคิวหลังบันทึก](../../src/expense/service.ts) · [ตัวกู้คิว](../../src/db/repositories.ts)

## 2. เลือกชุดงาน พิสูจน์ A และจอง B

```mermaid
sequenceDiagram
    autonumber
    actor O as ผู้ดูแล
    participant R as GitHub Actions
    participant W as Worker Admin
    participant D as D1
    participant S as Google Sheets
    O->>R: เริ่ม RUN_SERIAL
    R->>R: ตรวจ SHA, Worker version และเงื่อนไขการเขียน
    R->>D: อ่านสายการจองจาก audit และเลือกชุดงานรอบนี้
    alt มีงานที่จองล่าสุดแล้ว
        R->>W: ติดตามงานล่าสุดก่อน แม้งานพ้น PENDING แล้ว
    else ยังไม่มีการจอง และพบ B
        R->>W: INSPECT หลักฐาน A
        opt DAILY ของ A ยังเป็น IN_FLIGHT และเข้าเงื่อนไข
            R->>W: PROBE แล้ว SETTLE เมื่อหลักฐานตรงกัน
            W->>S: ตรวจแถวเดิมและหลักฐานการเขียน
            W->>D: บันทึก DAILY ที่พิสูจน์แล้ว คง A ใน REVIEW
        end
        R->>W: HANDOVER_ONE ระบุ B และหลักฐาน A
        W->>S: ตรวจแถวและสถานะไฟล์ก่อนส่งมอบ
        W->>D: บันทึก audit สลับ claim เปิด epoch และจอง B ในธุรกรรมเดียว
        W-->>R: RESERVED
    end
```

ก่อนเริ่ม RUN_SERIAL ตัวรันตรวจผล backup/restore ของ SHA ที่ระบุ การกันผู้เขียนอื่น และการเฝ้าดูของเจ้าของ รวมถึงตรวจว่า Worker รุ่นที่ระบุรับ traffic ทั้งหมด ตัวรันเลือกงานยืนยันรุ่น 1 ของเดือนปัจจุบันตามเวลาไทย หลัง cutover ซึ่งถึงเวลาทำและยังไม่เคยลองส่ง งานที่เข้ามาหลังเลือกชุดจะรอรอบถัดไป ถ้าไม่มีงานให้ติดตามและไม่มีผู้สมัคร ตัวรันจบที่ศูนย์ หาก DAILY ของ A ยืนยันไว้แล้ว จะใช้หลักฐานนั้นเข้าสู่ขั้นจองโดยตรง ถ้าหลักฐานไม่พอ ตัวรันหยุดก่อนจอง B. [ตัวเลือกงานและขั้น SETTLE](../../scripts/prod-normal-queue-pilot.mjs) · [การส่งมอบล็อก](../../src/admin/parked-expense-handover.ts)

การเลือกงานนอก round-mode รับ UUID และ `sync_<uuid>` เท่านั้น โดยส่งรหัสเดิมจาก D1 ตลอดสายรวมถึง audit. รหัสที่ไม่ตรงรูปแบบทำให้หยุดก่อนจอง. [กติกาตัวตนของงาน](../../src/admin/serial-pilot-identity.ts)

## 3. งาน B ถูกเขียนและตรวจทีละขั้น

```mermaid
sequenceDiagram
    autonumber
    participant T as Cron ของ Worker
    participant D as D1
    participant Q as Cloudflare Queue
    participant W as Worker คิว
    participant S as Google Sheets
    T->>D: ตัวกู้คิวตรวจ epoch ที่จองและเงื่อนไขเวลา
    T->>Q: ส่ง SHEETS_SYNC ของ B เมื่อเข้าเกณฑ์
    loop แต่ละขั้นที่ยังขาดของ B
        Q->>W: ส่งงาน B
        W->>D: ตรวจสิทธิ์ รับ lease และ claim ตรวจ journal
        W->>D: บันทึกเจตนาการเขียนของขั้นนั้น
        W->>S: เขียน DAILY หรือ EXPENSE_RAW หรือ DETAIL หนึ่งรายการย่อย
        W->>S: อ่านหลักฐานผลการเขียนของขั้นนั้น
        W->>D: บันทึกผลตรวจรายขั้น
        W->>Q: เมื่อได้ CONTINUE ส่ง B กลับคิว หน่วง 90 วินาที
    end
    Q->>W: รับ B อีกครั้งเพื่อตรวจ FINAL
    W->>S: ตรวจรายงานที่เขียนไว้กับข้อมูลต้นทาง
    W->>D: ปิดงาน COMPLETED และรอบ COMPLETE เมื่อผ่านครบ
```

ตัวส่งกับตัวติดตามในภาพที่ 4 ทำงานคู่ขนานหลังการจอง คิวทำทีละขั้นตามลำดับ DAILY → EXPENSE_RAW → DETAIL ตามจำนวนรายการย่อย → FINAL ระยะ 90 วินาทีใช้กับ `CONTINUE` ส่วน `BUSY` ใช้เวลารอตามเงื่อนไข ถ้าผลเขียนคลุมเครือให้เก็บ journal เพื่อพิสูจน์ผลเดิม ขั้น FINAL ของตัวส่งและการอ่าน DAILY อิสระของตัวติดตามเป็นคนละการตรวจ. [ตัวส่งรายขั้น](../../src/sheets/stable-expense-job.ts) · [ตัวรับและส่งกลับคิว](../../src/index.ts) · [การตรวจแถวรายวัน](../../src/sheets/insert-daily-writer.ts)

## 4. ตรวจ B จากชีตจริงก่อนส่งสิทธิ์ให้ C

```mermaid
sequenceDiagram
    autonumber
    participant R as GitHub Actions
    participant W as Worker Admin
    participant D as D1
    participant S as Google Sheets
    R->>W: FINISH_STATUS ของ B ระบุ jobId และ fingerprint
    W->>D: ตรวจ job, epoch, งานที่เขียน และหลักฐานของ B
    W-->>R: JOB_COMPLETE พร้อม proof ของ B
    R->>W: READBACK ของ B
    W->>S: อ่านสูตร ค่าที่แสดง และตรวจแถวกับ marker ซ้ำ
    W->>D: เทียบต้นทางและตรวจว่าหลักฐานยังคงเดิม
    W-->>R: MATCHED
    R->>W: FINISH_STATUS ของ B ซ้ำ
    W-->>R: JOB_COMPLETE พร้อม proof เดิม
    opt ยังมี C ในชุดและมีเวลาส่งต่อ
        opt รอบทดลองที่ผนึกรายการ
            R->>W: RECORD_VERIFIED บันทึกหลักฐาน v2 ของ B ใน D1
        end
        R->>W: ADVANCE_ONE ระบุ B, proof และ C
        W->>S: อ่าน DAILY ของ B อิสระอีกครั้ง
        Note over W,D: รอบผนึกตรวจหลักฐาน v2 ก่อนส่งธุรกรรมและในธุรกรรมจอง
        W->>D: ตรวจหลักฐานเดิมและจอง C แบบอะตอมมิก
        alt ได้รับคำตอบ
            W-->>R: RESERVED แล้วติดตาม C หรือ HELD หากหลักฐานไม่ครบ
        else คำตอบหาย
            R->>D: อ่าน audit หาคู่ B ไป C และ proof เดิม
            Note over R,D: คู่ตรงทุกค่า จึงติดตาม C ต่อ หากพิสูจน์ไม่ได้ให้จบรอบ
        end
    end
```

โหมดเดิมตรวจ `FINISH_STATUS` ได้สูงสุด 15 ครั้ง ห่างกันครั้งละหนึ่งนาที; โหมดรอบทดลองใช้ progress ของชุดหลักฐานต่อเวลารอเมื่อมีความคืบหน้า โดยมีเพดานเวลารวมและห้ามใช้ progress ให้สิทธิ์เขียน ตัวรันนับ B ว่ายืนยันแล้วหลังอ่าน DAILY ตรงและได้ proof เดิมซ้ำ ส่วนการเลือก C ต้องผ่านการตรวจอีกชั้นที่ Worker ภายในธุรกรรม D1 มีสิทธิ์สร้างการส่งมอบได้เพียงหนึ่งครั้งต่อ B การจอง C ปลุกเส้นทางในภาพที่ 3 เมื่อคิวเข้าเกณฑ์. [ตัวติดตาม](../../scripts/prod-normal-queue-pilot.mjs) · [อ่านแถวแบบระบุงาน](../../src/admin/normal-pilot-readback.ts) · [การจองต่อแบบอะตอมมิก](../../src/admin/serial-expense-handover.ts)

สำหรับ DAILY เดิม #296 ที่ใช้ใบรับสำเนา ผู้ดูแลผ่าน Environment production แล้วรัน PROBE หนึ่งครั้งโดยผูกรุ่น Worker. ตัวรันเทียบหลักฐานก่อนและหลังอ่าน. เมื่อได้ MATCHED ให้คง DAILY และ claim เดิมไว้ แล้วใช้ผลตรวจเพื่อทบทวนการบันทึกผลแยก. [คู่มือ PROBE](../ISSUE296_EXACT_HELD_DAILY_TH.md#probe-แบบอ่านอย่างเดียวด้วยสำเนาหลังเหตุ)

## 5. รับช่วงเมื่อรอบหยุด

| สิ่งที่เห็น | หลักฐานที่ต้องเทียบ | การทำงานต่อ |
| --- | --- | --- |
| คำตอบ SETTLE ปกติของ A หาย | INSPECT ต้องพบ VERIFIED พร้อม fingerprint และ preimage digest เดิม | ตรงจึงตรวจเงื่อนไขจอง B หากหลักฐานเป็น HISTORICAL ให้คง claim เดิม |
| การตรวจ CHECK แบบครั้งเดียวหรือแบบคู่ได้ HELD หรือผลไม่ชัด | HTTP status และรหัสขั้นหรือเหตุผลที่อยู่ในรายการอนุญาต | คง claim เดิมและหยุดทบทวนหลักฐาน |
| หลังรอ 65 วินาที `main` หรือ Worker เปลี่ยน หรือ backup หมดอายุ | SHA, Worker ที่รับทราฟฟิกทั้งหมด และหลักฐาน backup/restore | จบรันก่อนส่ง SETTLE |
| คำตอบ SETTLE_HISTORICAL หายหลังเปิดใช้ที่อนุมัติ | INSPECT_HISTORICAL ตรวจ VERIFIED, preimage และ audit ที่ migration 0068 คุ้มครอง | คง claim เดิม งดส่ง SETTLE ซ้ำและงดจอง B |
| `FULL_READBACK` ของ B ยืนยันไม่ได้ | รุ่น Worker ที่จอง B, หลักฐาน D1 และแถว DAILY, RAW, DETAIL | คง Worker รุ่นเดิมเพื่อกระทบยอดและหยุดก่อนส่งต่อ |
| คำตอบ HANDOVER_ONE หาย | audit การจองแรกต้องมีรายการเดียว ตรงทั้ง jobId ของ B และ fingerprint | ติดตาม B เมื่อพบตรง เก็บสถานะไม่แน่ชัดหากยืนยันไม่ได้ |
| B เป็น JOB_REVIEW หรือ JOB_FAILED | ตัวรันพยายามอ่าน DAILY หนึ่งครั้งและรายงานผลควบคู่กับสถานะงาน | จบรอบก่อนจอง C แม้ DAILY เพียงขั้นเดียวจะตรง |
| B ยัง IN_PROGRESS จนหมดเวลา หรือหลักฐานก่อน/หลังอ่านต่างกัน | ตรวจ job และ epoch ของ B รวมถึงแถว DAILY ของ B | ใช้ FINISH_PILOT ตรวจงานล่าสุดแบบอ่านอย่างเดียว งานในคิวอาจยังทำต่อได้ |
| คำตอบ ADVANCE_ONE หาย | ปลายสายการจองต้องเป็น C และระบุ B, proof และ fingerprint เดิม | คู่ตรงจึงติดตาม C ถ้าขาดหรือต่างให้หยุดและรักษาหลักฐาน |
| รับช่วง B ข้ามรุ่นไม่ได้ หรือไม่ทราบผลจองลูก | เทียบ pin รุ่นเดิม, audit A, หลักฐาน B และ audit การจองลูกที่ตรึง Worker รุ่นใหม่ | หยุดก่อนส่งซ้ำ. ย้อนไปรุ่น pilot เดิมได้เฉพาะเมื่อพิสูจน์ว่ายังไม่ได้จองลูก |
| งานเดียวพักที่ `BEGIN_NOTICE` หลัง DAILY ผ่าน หรือคำตอบ RESUME RAW หาย | เทียบป้ายกับหลักฐานใน D1. งานที่ 40 ใช้ช่วงสร้าง claim ถึงรับ operation เมื่อ stamp กับ identity ยังว่าง | ใช้ทางกู้เฉพาะ RAW เมื่อเข้าเกณฑ์. เมื่อคำตอบหายให้อ่าน INSPECT และงดส่ง RESUME ซ้ำ |
| กลับเข้ารอบเดิมแล้วพบ OPEN | RECOVER_ROUND ตรวจรุ่น Worker แล้วส่ง READ ครั้งเดียวได้ระหว่างตรวจการกันผู้เขียน อ่าน audit กับ snapshot, epoch และหลักฐานส่งต่อของสมาชิก | พบ B → C ให้ติดตาม C และตรวจ claim/journal เดิม หากเห็นแค่ B หรือหลักฐานขาดให้พักและคงความไม่แน่ชัด |
| คำตอบปิดรอบหายแล้วพบ CLOSED | RECOVER_ROUND อ่านผลและ receipt ที่บันทึกในรอบเดิม | ใช้ผลย้อนหลังเพื่อตรวจรายการ โดยส่ง READ ครั้งเดียวและไม่ปิดซ้ำ |
| FINISH_STATUS เป็น NOT_STARTED หรือ UNVERIFIED | ตรวจ audit, jobId, fingerprint, รุ่น Worker และ epoch ของงานที่เลือก | จบรอบพร้อมเหตุผล ตรวจงานเดิมก่อนส่งต่อ |
| ต้องกลับมาส่งต่อ | RUN_SERIAL อ่าน audit ของสายเดิมและตรวจงานที่จองล่าสุดก่อน รวมถึง Worker version ที่รับช่วง | ถ้าผ่านจึงส่งต่องานในชุดของรอบใหม่ ถ้า Worker เปลี่ยนรุ่นให้ตรวจหลักฐานเพื่อกู้ตามคู่มือ |

**อ่านตัวเลขให้ถูกชุด** จำนวนที่ยืนยันและจำนวนค้างในผล RUN_SERIAL อ้างชุดที่เลือกของการเรียกครั้งนั้น งานที่กลับมาตรวจซ้ำอาจถูกนับว่ายืนยันในรอบใหม่ ยอดค่าใช้จ่ายที่ส่งจริงต้องกระทบยอดตามรหัสและรุ่นของรายการ

**คำที่ใช้ตามเหตุ** `sync_jobs` เก็บสถานะของงาน • `lease` คือสิทธิ์ทำงานชั่วคราวเฉพาะงาน • `claim` คือสิทธิ์เขียนไฟล์ร่วม • `epoch` คือรอบที่อนุญาตเป้าหมาย • `fingerprint` ผูกสายกับหลักฐานของ A • `proof` ผูกผลจบกับหลักฐานของงานที่กำลังตรวจ

**ตรวจซ้ำในเครื่อง** ใช้ชุดทดสอบตัวรันสำหรับการเลือกชุดงานและคำตอบหาย และชุดทดสอบ Worker สำหรับ A คง REVIEW, B และ C ปิดครบ, การจองแข่งกัน และแถวที่ไม่ตรงกับ D1. [ทดสอบตัวรัน](../../tests/prod-normal-queue-pilot.test.mjs) · [ทดสอบ Worker และคิว](../../tests/insert-daily-writer.test.mjs)


## 6. รอบจำลอง #348: พัก B, จอง C และบันทึกผล

ภาพนี้เป็น local mock เท่านั้น; barrier ปิดโดยปริยาย และยังไม่มีหลักฐาน external fence ตาม #296. ตัวรัน local test ฉีด coordinator ที่เรียก helper สำหรับ oracle/ลงนาม/โอน C; CLI ปกติไม่มี coordinator และไม่มี route สำหรับลงนามหรือโอนจริง; `CLOSE_MOCK_ROUND` จำกัด localhost และ Worker `APP_ENV=test` ไม่ใช่การสั่ง Production.

```mermaid
sequenceDiagram
    participant R as ตัวรันทดสอบ
    participant T as Fixture ในเครื่อง
    participant W as Worker จำลอง
    participant D as D1 ในเครื่อง
    participant O as Oracle จำลอง
    participant S as Sheets จำลอง
    R->>W: เปิด round และผนึกสมาชิก
    W->>D: ผนึก snapshot แล้วจอง B ในคำสั่งถัดไป
    R->>W: HOLD_RESERVED เมื่อพิสูจน์เงื่อนไขได้
    W->>D: แข่ง lease แล้วให้ B REVIEW และคง claim/epoch
    R->>T: เรียก coordinator ที่ฉีดเฉพาะ local test
    T->>D: อ่านซ้ำว่า B ไม่เคยลองทำและไม่มีหลักฐานผลข้างเคียง
    alt พบหลักฐานขัดกับเงื่อนไขของ hold
        D-->>T: context เป็น null
        T-->>R: หยุดก่อนเซ็นและงดเรียกจอง C
    else การอ่านผ่าน
        T->>O: ขอ attestation จำลองที่ผูก B, C, epoch, nonce และ fence
        O-->>T: ลงนามตามบริบทเดิม
        T->>D: helper อ่าน context ซ้ำหลังเซ็นก่อนส่ง batch
        alt หลักฐานขัดกันก่อนส่ง batch
            T-->>R: HELD คง claim เดิมและงดส่ง batch
        else การอ่านซ้ำผ่าน
            T->>D: ส่ง batch ตรวจ B และจอง C
            alt หลักฐาน B เปลี่ยนหลังอ่านและถูกพบใน batch
                D-->>T: ย้อนทั้ง batch และเก็บ claim เดิม
                T-->>R: UNCERTAIN หยุดจอง ตรวจหลักฐานเดิม ห้ามส่งซ้ำ
            else batch ผ่านและจอง C
                W->>S: C ทำ DAILY, RAW และ DETAIL แต่ละรายการ
                W->>D: เก็บ intent, postimage และผล FINAL ตามขั้น
                alt คำขอหรือผลตอบกลับของ C ไม่ชัด
                    W->>D: เก็บ claim และหลักฐาน REVIEW โดยไม่ส่งซ้ำ
                else หลักฐานพอสำหรับปิดรอบจำลอง
                    R->>W: CLOSE_MOCK_PARKED
                    W->>D: ตรวจ v2 proof และชุดรายการซ้ำ แล้วปิดรอบ
                    D-->>R: VERIFIED / PARKED / NOT_STARTED / RECONCILE
                end
            end
        end
    end
    Note over R,D: identity local ก่อน SETTLE/OPEN เมื่อ restart ให้หยุด ไม่ส่งซ้ำ
    Note over R,S: READ_HISTORICAL / READ_ROUND อ่านย้อนหลัง ไม่ให้สิทธิ์เขียน
```

การอ่านก่อนเซ็นและการอ่านซ้ำของ helper ต้องพบว่า B ยังมี attempt เป็น 0 และไม่มี projection, cancellation, row index, intent, notice handoff, notice dispatch หรือ failed job ตามคีย์ที่กำหนด ถ้าการอ่านก่อนเซ็นคืน context เป็น null ให้หยุดโดยงดเซ็นและงดเรียกจอง C ถ้าการอ่านซ้ำหลังเซ็นไม่ผ่าน ให้ helper คืน HELD โดยงดส่ง batch ถ้าหลักฐาน B ทำให้ batch ไม่ผ่าน ให้ย้อนทั้ง batch และเก็บ claim เดิม เมื่อได้ UNCERTAIN ให้หยุดจอง ตรวจหลักฐานเดิม และห้ามส่งซ้ำ หาก lease ของ C หมดและ intent ค้างตรงสาย ให้พัก C เป็น REVIEW พร้อมเก็บ claim และ intent แม้ Worker เปลี่ยนรุ่น

PARKED หมายถึง B ถูกพักและมี mock handoff ที่บันทึกไว้ ไม่ยืนยันว่า C สำเร็จ; VERIFIED เป็นผลที่ Worker บันทึก ณ เวลาตรวจ ไม่ยืนยันสถานะชีตปัจจุบัน. NOT_STARTED ต้องมี positive birth/lease provenance และไม่มี intent ที่เกี่ยวข้อง; legacy หรือข้อมูลขัดกันเป็น RECONCILE. การปล่อยจริงและเขียน Google/D1 จริงต้องผ่าน authority และ external-writer fence ของ #296 แยกต่างหาก. [Acceptance audit](../ISSUE348_ACCEPTANCE_AUDIT_TH.md) · [ตรวจและโอนสิทธิ์จำลอง](../../src/admin/serial-attested-handoff.ts) · [ทดสอบหลักฐาน B](../../tests/helpers/serial-handoff-b-predicates.mjs) · [รหัสปิดรอบ](../../src/admin/serial-expense-handover.ts)

### ปิดผลทั้งรอบใน Worker UAT แยก

```mermaid
sequenceDiagram
    participant R as ตัวรัน UAT
    participant W as Worker UAT
    participant D as D1 UAT
    R->>W: CLOSE_ROUND ด้วย round identity และ fingerprint ของ A
    W->>D: อ่านสมาชิก ใบจอง ใบรับ FINAL และ claim
    alt มี lease หรือหลักฐานขัดกัน
        D-->>W: ยังปิดไม่ได้
        W-->>R: เก็บรอบ OPEN และคง claim
    else ตรวจหลักฐานครบ
        W->>D: ตรวจซ้ำและบันทึกผลทั้งรอบในธุรกรรมเดียว
        D-->>W: CLOSED และกั้นการจองใหม่
        W-->>R: หนึ่งสถานะต่อสมาชิก
    end
    opt คำตอบขาดหรือ Worker เปลี่ยนรุ่น
        R->>W: READ_ROUND_EVIDENCE
        W->>D: อ่านผลที่บันทึกไว้ของรอบเดิม
        D-->>R: ผลเดิม หรือ OPEN ให้ตรวจหลักฐานต่อ
    end
```

`RECONCILE` คง claim ที่ยืนยันว่าตรง epoch ของงานที่จองและเก็บ journal สำหรับกู้เฉพาะขั้น คำสั่งปิดรอบไม่มีคำขอไปยัง Sheets ผู้ตรวจเทียบผลที่เก็บกับแถวจริงในชีต UAT แยก [คู่มือปิดรอบ](../ISSUE348_ACCEPTANCE_AUDIT_TH.md#ปิดผลทั้งรอบใน-d1-uat)

### อ่านและปิดผลที่ต้องกระทบยอดใน release schema

การเปิด เก็บรอบเดิม และเปิดรอบถัดไปในขั้นนี้ใช้ฐานข้อมูลที่ติดตั้งเฉพาะ release schema

```mermaid
sequenceDiagram
    participant O as ผู้ดูแล
    participant W as Admin API ของ Worker
    participant D as D1
    O->>W: OPEN_SCOPED_ROUND ด้วยหลักฐาน A และชุดงานเรียงลำดับ
    W->>D: ทวน claim, preimage และสมาชิกในธุรกรรมเดียว
    D-->>O: ใบรับเปิดรอบ พร้อมคง claim ของ A
    opt ช่องทางส่งต่องานเดิมพบ claim A ที่ผูกกับรอบเปิด
        D-->>W: ยกเลิกธุรกรรมส่งต่องานเดิมและเก็บ claim ของ A
    end
    opt คำตอบเปิดรอบขาด
        O->>W: ส่งคำขอเปิดเดิมและ roundId เดิม
        W-->>O: ใบรับเดิม
    end
    opt เปลี่ยนชุดงานก่อนจอง โดยตรวจได้ว่า A ยังถือ claim เดิม
        O->>W: RETIRE_SCOPED_ROUND ด้วย roundId และ fingerprint ของรอบเดิม
        W->>D: ตรวจหลักฐาน A และยืนยันว่ารอบยังไม่มีใบจองหรือ lease
        D-->>O: ผนึก RECONCILE พร้อมเก็บ claim ของ A และกันช่องทางเดิม
        alt D1 พบ Undo ของ A ตรงกับรุ่นที่ถูกแทน
            D-->>O: เก็บผลรอบเดิมและคง claim ของ A ให้กระทบยอด
        else A ยังยืนยันได้
            O->>W: REOPEN_SCOPED_ROUND ระบุรอบต้นทาง หลักฐานปัจจุบัน และชุดงานใหม่
            W->>D: เก็บใบรับรอบถัดไปได้หนึ่งรอบต่อรอบต้นทาง
        end
    end
    O->>W: CLOSE_ROUND ตรึงรุ่น Worker, roundId, fingerprint
    W->>D: ตรวจสมุดและ scope ของรอบที่เปิด
    alt สมุดไม่มี claim ค้าง และสมาชิก REVIEW ไม่มี lease หรือใบจองที่เกี่ยวข้อง
        W->>D: บันทึก RECONCILE และปิดรอบในธุรกรรมเดียว
        D-->>W: CLOSED และกั้นการจองที่ตรงกับรอบ
        W-->>O: ผลที่บันทึกไว้
    else หลักฐานยังขัดกัน
        D-->>O: คงรอบ OPEN ให้ตรวจหลักฐานต่อ
    end
    opt คำตอบขาดหรือ Worker เปลี่ยนรุ่น
        O->>W: READ_ROUND_RESULT ด้วยรุ่นปัจจุบันและรอบเดิม
        W->>D: อ่านผลเดิมของสมุดและ fingerprint เดิม
        D-->>O: ผลเดิม หรือ OPEN
    end
```

`ISSUE348_ROUND_OPEN_ENABLED`, `ISSUE348_ROUND_READ_ENABLED` และ `ISSUE348_ROUND_CLOSE_ENABLED` เริ่มต้นปิดและควบคุมคนละคำสั่ง ใบรับเปิดรอบคง claim ของ A ไว้ ขั้นปิดผลส่วนนี้บันทึก `RECONCILE` หรือปิดชุดว่าง งานที่มี claim หรือใบจองต้องผ่านการตรวจหลักฐานของเส้นทางนั้นก่อนปิดรอบ การอนุมัติปล่อยจริงอ้าง SHA และหลักฐานใน Production Change

#### ธุรกรรมจอง B ที่ทดสอบในเครื่อง

Migration `0073` ตรวจว่ารอบยังเปิด B เป็นสมาชิกลำดับแรก และข้อมูลรุ่น 1 ยังตรงกับ D1 โดยไม่มี lease เมื่อแทรกใบจองตรงเงื่อนไข D1 ผนึกใบจอง สลับ claim จาก A ไป B และสร้าง epoch กับ admission ในธุรกรรมเดียว โดยเก็บหลักฐานทางการเงินและความล้มเหลวของ A หาก lease เดิมหรือการปิดรอบเกิดก่อน ธุรกรรมจองจะไม่สำเร็จ

Migration `0074` เพิ่มสิทธิ์ที่หมดอายุหรือเพิกถอนได้สำหรับรอบเดียว โดยผูก claim และ source revision ของ A, งาน B รุ่น 1, รุ่น Worker, ผู้เขียน, ชื่อและ ID ของแท็บ DAILY, RAW, DETAIL และแท็บป้ายพัก รวมทั้งหลักฐานการหยุดผู้เขียนภายนอกและคำขอเดิม Worker ใช้ OAuth ของผู้เขียนที่ระบุเพื่ออ่านหลักฐาน DAILY และป้ายพักเดิมแบบอ่านอย่างเดียว ตรวจหลักฐาน A และสิทธิ์ก่อนอ่านแต่ละครั้งและในธุรกรรม D1 หากสิทธิ์หมดอายุหรือถูกเพิกถอนก่อนบันทึก ให้คง claim ของ A

เมื่อคำตอบขาด ให้ผู้ดูแลที่ยืนยันตัวตนตรึงรุ่น Worker ปัจจุบันและใช้ `READ_B_RESERVATION` พร้อมรอบ รหัสงาน fingerprint และค่าแฮชของสิทธิ์กับหลักฐานเดิม ใบรับคงรุ่น Worker ที่จองไว้แม้เปลี่ยนรุ่นหรือเพิกถอนสิทธิ์ ขั้นจองยังใช้เฉพาะการทดสอบในเครื่อง `RESERVE_SCOPED_B` ยังปิดจนกว่ารองรับสิทธิ์เขียนรายขั้นจากคิวและทางคืน claim ที่ยืนยันได้ว่ายังไม่ส่ง Google

เส้นทางจองเฉพาะรอบใช้ค่าคิวปกติร่วมกับตัวส่งรายเดือนได้ ตัวจองอ่าน journal รายเดือนของสมุดเดียวกันและตรวจซ้ำในคำสั่ง D1 ที่จอง B หรือ C หากมีคำขอ `IN_FLIGHT`, `RECEIPT_IN_FLIGHT` หรือ `REVIEW` ให้คง claim เดิม ตัวส่งรายเดือนตรวจว่า claim และหลักฐาน DAILY ที่จำเป็นยังตรงกันทันทีก่อนส่งคำขอ Google

เมื่อเปิดสิทธิ์จอง B คิวปกติและ DLQ ตรวจใบจองหรือ epoch ของ B รุ่น 1 ก่อนพักข้อความหรือจับ lease แล้วทวนก่อน ACK เมื่อใบรับ FINAL ใน D1 ตรงกับงานที่ปิดแล้วและ trace ของข้อความเดิม ให้ ACK ในคิวปกติและ DLQ หากยังต้องกระทบยอดให้ retry โดยเก็บแถวงาน ใบจอง และ claim เมื่อปิดสิทธิ์จอง คิวใช้จำนวนคำขอ D1 ตามทางเดิม ตัวกั้นใน migration `0075` คืนรหัสเฉพาะเมื่อทางเดิมพยายามสร้าง outbox ของ B และกั้นการเปลี่ยน failure ของ B แม้ Worker ถือค่าเก่าหรือใบจองเพิ่งบันทึก คิว retry ข้อความนั้น ส่วนตัวกู้คิวข้ามงานที่ D1 กั้นและทำงานอื่นต่อได้

Migration `0076` ทดสอบการรับช่วง B โดยอ่านป้ายพักเดิมใน `B1:C1` และทวนรูปแบบกับสิทธิ์ปัจจุบันตลอดขั้นอ่าน ในธุรกรรมเดียว D1 บันทึก pacing, lease แรก, การผูก claim กับป้ายเดิม, operation `ADMITTED` และใบรับ หากคำตอบขาด ให้คำขอเดิมตรวจได้เฉพาะ token ที่เพิ่งสร้าง เมื่อยืนยันผลไม่ได้หรือพบ lease เดิม ให้คืน `UNVERIFIED` และคงหลักฐานไว้ คิวจริงยังไม่เรียกขั้นนี้

Migration `0077` ทดสอบการเก็บคำขอ DAILY ของ B ใน D1 `PREPARED`, marker, journal `IN_FLIGHT` และหลักฐานก่อนเขียนบันทึกในธุรกรรมเดียว ก่อนส่งให้ตรวจขอบเขต แท็บ snapshot และ request body เดิมอีกครั้ง D1 ให้สิทธิ์ส่งได้ครั้งเดียวเฉพาะคำขอที่ได้รับคำยืนยันเดิม หากคำตอบ D1 ขาด ให้คง claim และ intent เพื่อกระทบยอด ตัวเชื่อมในชุดทดสอบทวนป้ายพัก กริดเดือน และรายงานผ่าน OAuth เดิมก่อนส่งคำขอ DAILY ชุดเดิมครั้งเดียว คำตอบ HTTP เป็นหลักฐานประกอบการกระทบยอดและต้องอ่านแถวเดิมก่อนบันทึกผล `VERIFIED` คิวยังไม่เรียกขั้นส่ง Google

Migration `0079` ทดสอบการยืนยันคำขอ DAILY เดิมด้วยสิทธิ์อ่านผลที่ผูกกับรอบและ Worker ปัจจุบัน ตรวจ marker, ยอด, กริด, hash ของ request เดิม และป้ายพัก หากแถวจริงตรงกัน D1 บันทึก `VERIFIED`, preimage และใบรับยืนยันในธุรกรรมเดียว เก็บ claim, lease และ operation ไว้จนกว่าขั้นคืนป้ายพร้อมจะตรวจผ่าน หากผลยังคลุมเครือให้คงหลักฐานเดิมเพื่อกระทบยอด

Migration `0081` ทดสอบคืนป้ายพร้อมของ B เมื่อยืนยัน DAILY เดิมแล้ว การส่งป้ายใช้สิทธิ์ครั้งเดียวหลังตรวจ DAILY และป้ายพัก ผู้ตรวจอีกคำขออ่าน DAILY และป้ายพร้อมทั้ง B1:C1 ใหม่ เมื่อครบจึงล้าง lease เดิม บันทึก operation `VERIFIED` และเก็บใบรับขั้นถัดไปใน D1 พร้อมคง claim ของสมุด หากป้ายหรือ DAILY เปลี่ยนให้เก็บ claim และคำขอเดิมไว้เพื่อกระทบยอด

ก่อนเปิดขั้นคืนป้าย ให้ยืนยันจากสิทธิ์และสถานะของ Google Sheets ว่าผู้เขียนอื่นหยุดเขียนในสมุดนั้นตลอดช่วงส่งและอ่านกลับ ผู้ปฏิบัติยืนยันป้ายพร้อมจากทั้ง B1:C1 และใบรับ D1 ของรอบเดียวกันก่อนเลื่อนไป RAW หากป้ายเปลี่ยนเพียงเซลล์เดียว ให้ถือว่างานยังพักอยู่และตรวจหลักฐานเดิม

Migration `0082` ทดสอบเริ่มขั้น RAW ของ B จากใบรับคืนป้ายเดิม ตรวจแท็บปลายทาง สูตรรายงาน และป้ายทั้งสองเซลล์อีกครั้ง D1 เปลี่ยนผู้ถือ claim ในแถวเดิมพร้อมบันทึก pacing, lease และ operation ของ RAW ในธุรกรรมเดียว หากคำตอบขาด คำขอเดิมตรวจ token ที่เพิ่งสร้างได้ ส่วนใบรับย้อนหลังใช้ยืนยันการรับช่วงที่บันทึกแล้ว ขั้นนี้ทดสอบเฉพาะการเปิด lease ของ RAW

Migration `0083` ทดสอบพักก่อนเขียน RAW โดยเก็บคำขอแก้ป้ายทั้งคู่และสิทธิ์ส่งครั้งเดียวใน D1 ผู้ตรวจอีกคำขอทวนชื่อและ ID แท็บ ขนาดกริด และป้ายพักทั้ง B1:C1 เมื่อผลครบจึงเก็บใบรับว่าพักแล้วพร้อมคง claim และ lease เดิม หากคำตอบขาดให้ตรวจคำขอเดิมและใบรับ D1 ก่อนเริ่มขั้นต่อไป

Migration `0084` เก็บคำขอ RAW, marker, กริดก่อนเขียน และ journal `IN_FLIGHT` ใน D1 ก่อนทวนรายงาน กริด และป้ายพักแล้วส่งครั้งเดียว Migration `0085` ใช้สิทธิ์อ่านปัจจุบันตรวจกริด ป้ายพัก และ marker ของคำขอเดิม ครอบคลุมแถวว่างหรือเพิ่มแถวท้ายกริด หากตรงให้ผนึก RAW `VERIFIED`, preimage และใบรับพร้อมกันใน D1 โดยคง claim และ lease เดิมไว้รอคืนป้ายพร้อม เมื่อ Worker เปลี่ยนรุ่น ชุดทดสอบยังอ่านใบรับเดิมจาก D1 ด้วยขอบเขตเดิม

Migration `0086` แยกสิทธิ์ส่งและสิทธิ์อ่านป้ายพร้อมของ RAW เมื่อยืนยันข้อมูล RAW เดิมและป้ายพร้อม B1:C1 ครบ ให้ D1 บันทึกใบรับที่ระบุว่า DETAIL เป็นขั้นถัดไป โดยคง claim, lease และ operation เดิม ทุกขั้นส่งทวนสิทธิ์ D1 ที่ผูกกับคำขอเดิมหลังได้ผลบันทึกสิทธิ์ส่ง หากหลักฐานเปลี่ยนให้เก็บคำขอเดิมไว้กระทบยอด

Migration `0087` ตรวจป้ายพร้อมและเก็บลำดับ DETAIL จาก D1 หากมีรายการ ให้สลับ claim กับ lease ไปยังรายการแรกพร้อมบันทึก operation เดิม ถ้าไม่มี DETAIL ให้เก็บ RAW hold เดิมและบันทึก FINAL เป็นขั้นถัดไป

Migration `0088` ส่งป้ายพักหนึ่งครั้งตาม DETAIL ที่จอง ตรวจสิทธิ์ D1 ก่อนส่ง และบันทึกใบรับหลังอ่าน PAUSE ครบ B1:C1 โดยคง claim, lease และ operation ของรายการเดิม

Migration `0089` เก็บ marker กริด และคำขอของ DETAIL ที่จองไว้ใน D1 ก่อนทวนป้ายพักและส่งครั้งเดียว หากคำตอบคลุมเครือใช้ journal `IN_FLIGHT` และคำขอเดิมสำหรับตรวจผลจากชีต

Migration `0090` ตรวจกริด ป้ายพัก B1:C1 และ marker ของคำขอ DETAIL ที่จองไว้ หากหลักฐานครบให้ผนึก DETAIL `VERIFIED`, preimage และใบรับในธุรกรรม D1 เดียว โดยคง claim, lease และ operation เดิม อ่านใบรับจาก D1 ได้หลังเปลี่ยน Worker หรือสิทธิ์หมดอายุ

Migration `0091` คืนป้ายพร้อมของ DETAIL ด้วยคำขอเดิมครั้งเดียว แล้วอ่านยืนยันแถวและป้าย B1:C1 แยกจากการส่ง D1 บันทึก DETAIL ถัดไปตามลำดับที่ตรึงไว้หรือ FINAL เมื่อครบ โดยคง claim, lease และ operation เดิมจนกว่าจะรับช่วงด้วยสิทธิ์ของขั้นถัดไป

Migration `0092` รับช่วง DETAIL ถัดไปตามใบรับป้ายพร้อมที่ผูกกับลำดับเดิม ทวนข้อมูลต้นทางและป้าย B1:C1 แล้วสลับ claim, lease, operation และการเว้นช่วงในธุรกรรม D1 เดียว หากคำตอบหายให้ใช้ใบรับเดิม รายการใหม่ทำขั้นพักชีต ส่ง และยืนยันได้โดยเก็บหลักฐานของทุกรายการก่อนหน้า

Migration `0093` เริ่ม FINAL จากใบรับ RAW ที่ระบุว่าไม่มี DETAIL หรือใบรับป้ายพร้อมหลังตรวจครบทุก DETAIL ตามลำดับ ทวนหลักฐานเดิมและป้ายพร้อม B1:C1 แล้วรับช่วง claim, lease และ operation ใน D1 ธุรกรรมเดียว หากคำตอบหายให้อ่านใบรับเดิม ส่วนขั้นตรวจผล FINAL ยังรอตรวจแยก

Migration `0094` ส่งป้ายพักของ FINAL ครั้งเดียวหลังทวนป้ายพร้อมและสิทธิ์ D1 อ่านกลับ B1:C1 แยกจากการส่งเพื่อยืนยันป้ายพักและบันทึกใบรับ โดยคง claim, lease และ operation ของ FINAL และอ่านใบรับเดิมจาก D1 ได้หลังเปลี่ยน Worker

Migration `0095` ตรวจ FINAL โดยอ่าน DAILY, RAW และ DETAIL ทุกรายการตามแผนเดิม ตรวจ marker, preimage, รายงาน และป้ายพัก B1:C1 เมื่อหลักฐานครบให้ผนึกใบรับเดียวใน D1 โดยคง claim และ lease เพื่อรอขั้นปิด อ่านใบรับย้อนหลังจาก D1 ได้หลังเปลี่ยน Worker

Migration `0096` ปิดงาน B โดยส่งป้ายพร้อมตามคำขอเดิมหนึ่งครั้ง จากนั้นอ่านป้ายสองเซลล์และตรวจหลักฐาน FINAL เดิมในอีกคำขอ เมื่อยืนยันได้ D1 บันทึกงาน B เสร็จ ปิด lease และคืน claim พร้อมผนึกใบรับเดียว รอบยังอยู่ในสถานะ OPEN และการอ่านซ้ำคืนใบรับเดิม

Migration `0097` จอง C ลำดับถัดไปหลัง B เสร็จ โดยทวนใบรับปิด B ป้ายพร้อม หลักฐานแถวและรายงานของ B และการที่ C ยังไม่มีแถวในชีต D1 ผนึกใบจอง claim ที่ยังไม่มีป้าย epoch และ admission ในธุรกรรมเดียว งาน C ยังคง `PENDING` รอสิทธิ์รับช่วง คำขอพร้อมกันหรือคำตอบขาดอ่านใบรับเดิมได้หลังเปลี่ยน Worker

Migration `0098` ใช้สิทธิ์ส่งที่ยังมีผลเพื่อตรวจป้ายพร้อม หลักฐาน B และการที่ C ยังไม่มีแถว แล้วเก็บหลักฐานก่อนส่งป้ายพัก B1:C1 หนึ่งครั้ง คำขออ่านแยกใช้สิทธิ์ปัจจุบันทวนค่า ตำแหน่ง และรูปแบบทั้งสองเซลล์ก่อนผนึกใบรับเดิมใน D1 เมื่อคำตอบหายให้ใช้ขั้นอ่านตรวจหลักฐาน C ยังเป็น `PENDING` ระหว่างรอรับช่วง

Migration `0099` รับช่วง C หลัง B เสร็จ โดยใช้สิทธิ์รับช่วงใหม่ทวนใบรับ PAUSE ป้ายจริง และข้อมูลต้นทางปัจจุบัน D1 บันทึก pacing ผูกป้ายเดิมกับ claim ให้ lease แรก และรับ operation บน epoch เดิมในธุรกรรมเดียว ใบรับย้อนหลังใช้ยืนยันว่าเคยรับช่วงได้ ส่วนสิทธิ์ส่ง DAILY ต้องตรวจแยก

Migration `0100` เตรียม DAILY ของ C จาก lease แรกโดยใช้สิทธิ์ส่งแยกและทวนต้นทาง เดือน และป้ายพักก่อนบันทึก marker คำขอเดิม และหลักฐานใน D1 เมื่อถึงจุดส่งให้ตรวจสิทธิ์อีกครั้งและบันทึกการใช้สิทธิ์ก่อนเขียนชีตครั้งเดียว ถ้าคำตอบขาดให้เก็บ claim และ intent เดิมไว้ตรวจผล

Migration `0101` อ่านหลักฐาน DAILY ของ C ด้วยสิทธิ์ใหม่และตรวจคำขอ marker ค่าที่แสดงจริง และป้ายพักเดิม เมื่อหลักฐานตรง D1 บันทึก DAILY ว่า VERIFIED พร้อม preimage และใบรับในธุรกรรมเดียว คง claim และหลักฐานของงานไว้รอคืนป้ายพร้อม หากคำตอบขาดให้อ่านใบรับเดิมแม้เปลี่ยน Worker

Migration `0102` คืนป้ายพร้อมของ C หลังทวนหลักฐาน DAILY ส่ง B1:C1 หนึ่งครั้งแล้วแยกอ่านป้ายและแถวจากคำขอเดิม เมื่อยืนยันได้ D1 ผนึกใบรับสำหรับ RAW ปิด lease แรกและบันทึก operation ว่า VERIFIED งาน C กลับเป็น `PENDING` และสมุดยังถือ claim เดิมเพื่อรอขั้น RAW

Migration `0103` ใช้สิทธิ์ใหม่เพื่อทวนใบรับ DAILY และป้ายพร้อมก่อนเริ่ม RAW ของ C จากนั้น D1 เปลี่ยน claim ของสมุด บันทึก pacing, lease, operation และใบรับในธุรกรรมเดียวบน epoch เดิม ป้ายพร้อมในชีตยังคงระหว่างรอขั้นพัก RAW หากคำตอบขาดให้ตรวจใบรับเดิม

Migration `0104` ทวน DAILY ป้ายพร้อม และการที่ RAW ของ C ยังไม่มีแถว โดยใช้สิทธิ์พัก RAW แยก ส่งป้ายพัก B1:C1 ได้ครั้งเดียว คำขออ่านอีกครั้งทวนป้ายจริงและหลักฐานเดิมก่อนผูกป้ายกับ claim ของ RAW ใน D1 คง lease และ operation เพื่อรอสิทธิ์ส่ง RAW

Migration `0105` ตรวจ DAILY, RAW และรายงานก่อนเก็บกริดเดิม marker และคำขอ RAW ของ C ใน D1 จากนั้นทวนป้ายพักและกริดก่อนบันทึกการใช้สิทธิ์ส่งหนึ่งครั้ง คง journal `IN_FLIGHT` หลังส่งเพื่อรอหลักฐานจากการอ่านกลับ

Migration `0106` ใช้สิทธิ์อ่านแยกทวน marker และคำขอ RAW เดิมกับกริด รายงาน DAILY และป้ายพักที่อ่านกลับ เมื่อหลักฐานตรง D1 ผนึก preimage, journal `VERIFIED` และใบรับในธุรกรรมเดียว โดยคง claim, lease และ operation เดิม

Migration `0107` ทวน DAILY และ RAW ของ C กับป้ายพักก่อนคืนป้ายพร้อม B1:C1 เพียงครั้งเดียว เมื่อสิทธิ์อ่านแยกยืนยันป้ายพร้อมและหลักฐานเดิม D1 เก็บใบรับเริ่มตรวจแผน DETAIL โดยคง claim, lease และ operation ของ RAW

Migration `0108` ทวนป้ายพร้อม ผลเดิม และ DETAIL ในชีต แล้วผนึกรหัสรายการตามลำดับจาก D1 หากแผนว่างให้รอ FINAL โดยคง claim และ lease ของ RAW ถ้ามีรายการให้รับช่วง claim และ lease สำหรับ DETAIL ลำดับแรก พร้อมบันทึก operation ใน epoch เดิม

Migration `0109` ใช้สิทธิ์เฉพาะผูกกับรายการ DETAIL และลำดับในใบจองก่อนส่งป้ายพัก B1:C1 ครั้งเดียว ผู้ตรวจอีกคำขอทวน DAILY, RAW, รายงาน, การไม่มี DETAIL เดิม และป้ายพัก ก่อนผูกป้ายกับ claim ที่คง lease และ operation เดิม

Migration `0110` ทวน DAILY, RAW, ป้ายพัก, กริด และรายงานของ C ก่อนบันทึกคำขอและ marker ของ DETAIL ลำดับแรกใน D1 แล้วทวนหลักฐานอีกครั้งก่อนใช้สิทธิ์ส่งหนึ่งครั้ง หากคำตอบหายให้คง `IN_FLIGHT` เพื่ออ่านกลับจากหลักฐานเดิม

Migration `0111` ใช้สิทธิ์อ่านแยกทวนแถว DETAIL ลำดับแรกและ marker เดิมกับ DAILY, RAW, รายงานและป้ายพัก พร้อมตรวจว่าลำดับถัดไปยังไม่เกิดในชีต หากหลักฐานตรง D1 บันทึก preimage, journal `VERIFIED` และใบรับในธุรกรรมเดียว คง claim, lease และ operation เดิม

Migration `0112` ทวนใบรับ `VERIFIED` ของ DETAIL แรกแล้วจองการส่งป้ายพร้อม B1:C1 ได้ครั้งเดียว ผู้ตรวจใช้สิทธิ์แยกทวนสองเซลล์กับ DAILY, RAW, DETAIL และรายงานของงานเดิมก่อนผนึกใบรับ READY ใน D1 งาน C ยังถือ claim, lease และ operation เดิม

Migration `0113` ทวน READY ของ DETAIL ก่อนหน้า แถวเดิมและแผนเรียงลำดับ หากมีรายการถัดไป D1 ผนึกผลของ operation เดิมแล้วสลับ claim และเปิด lease เฉพาะรายการถัดไปพร้อมใบรับ เมื่อครบแผน D1 เก็บใบรับรอ FINAL โดยคง claim และ lease ของรายการเดิม เมื่อคำตอบ D1 ขาดให้อ่านใบรับเดิม การส่งแถวถัดไปยังต้องผ่านขั้นพัก ส่ง และอ่านกลับตามสิทธิ์ของรายการนั้น

หากอ่านหลักฐานไม่ได้หรือข้อมูลเปลี่ยนหลังจอง ให้คงรอบ OPEN และเก็บใบจอง claim และหลักฐาน lease/intent ที่มีอยู่ Worker ใช้ `READ_B_RESERVATION` อ่าน D1 ครั้งเดียวและคืนใบจองเดิมพร้อม `observation.outcome=RECONCILE` และเหตุที่ตรวจพบ เช่น สิทธิ์หมดอายุ รุ่น Worker เปลี่ยน claim ไม่ตรง lease ค้าง หรือพบ journal ของ B หากอ่านยืนยันขอบเขตเดิมไม่ได้ให้คืน `UNVERIFIED` การพบ journal ที่ D1 ระบุ `VERIFIED` หรือการไม่พบ journal ยังให้ผล `RECONCILE` เพราะคำสั่งนี้อ่านเฉพาะ D1 หากยังอาจเขียนได้หรือหลักฐานขัดกัน ให้คง claim เพื่อกระทบยอด Lease หมดอายุหรือไม่พบ journal เพียงอย่างเดียวยังให้ผล `RECONCILE`

Migration `0078` ทดสอบพัก B ที่ยังไม่รับช่วง โดยตรวจว่าไม่มี lease, operation, intent, marker หรือสิทธิ์ส่งจากขอบเขตนั้น D1 ผนึก `PARKED` กั้นการรับช่วงและส่ง B ต่อ จากนั้นเปลี่ยน claim ไปยัง C ลำดับถัดไปที่อยู่ในรอบเดิม พร้อมบันทึกใบรับเดียวในธุรกรรมเดียว เมื่อคำตอบขาดให้อ่านใบรับเดิม ถ้าพบการรับช่วง B หรือหลักฐานไม่ตรง ให้คง claim เดิมเพื่อกระทบยอด คิวเดิมยังส่ง C ไม่ได้

Migration `0080` ทดสอบรับช่วง C จากใบรับพัก B เดิม ผู้เรียกใช้สิทธิ์ C ที่ยังมีผลและผูกกับ Worker ปัจจุบันเพื่อตรวจป้ายพักใน Google จากนั้น D1 บันทึก pacing, lease แรก, ป้ายของ claim, operation `ADMITTED` และใบรับพร้อมกัน หากคำตอบขาดให้ตรวจ token ที่คำขอเดิมสร้าง ผู้ดูแลยังอ่านใบรับพัก B และจอง C เดิมได้หลังรับช่วง C การส่งจากคิวไป Google ยังปิด

## 7. กู้ DAILY ย้อนหลังแล้วจอง B หนึ่งรายการ

### ซ้อม batch บนสำเนาแยก

```mermaid
sequenceDiagram
    actor O as ผู้ดูแล
    participant R as GitHub Actions
    participant B as R2 ส่วนตัว
    participant C as SQLite ชั่วคราว
    O->>R: อนุมัติ workflow พร้อม SHA และรันสำรองเดิม
    R->>R: ตรวจที่มาของ backup และใบรับที่ตรึงไว้
    R->>B: ดึง backup ที่ระบุ
    R->>C: Restore และตรวจ ledger, integrity และ foreign keys
    R->>C: รัน SQL batch ของ Worker ในธุรกรรม
    R->>C: ตรวจ projection, preimage, audit และ foreign keys
    R->>C: Rollback แล้วเทียบสถานะเดิม
    R->>R: ลบสำเนาชั่วคราว
    R-->>O: VERIFIED_ON_COPY หรือรหัสขั้นที่ล้ม
```

ผลซ้อมยืนยัน SQL บนสำเนา. การส่ง batch ผ่าน D1 จริงและสาเหตุ HTTP 409 เดิมต้องอาศัยหลักฐานจากรันจริง. [คู่มือซ้อม batch](../ISSUE296_EXACT_HELD_DAILY_TH.md#ซ้อม-batch-บนสำเนาแยก)

### ตรวจและกู้รายการจริง

```mermaid
sequenceDiagram
    actor O as ผู้ดูแล
    participant R as GitHub Actions
    participant W as Worker
    participant D as D1
    participant S as Google Sheets
    opt รันตรวจแบบอ่านอย่างเดียวขณะปิดสิทธิ์ SETTLE
        O->>R: อนุมัติ CHECK แบบครั้งเดียวหรือแบบคู่ พร้อมยืนยันพักเขียนและเฝ้าดู
        opt CHECK_HISTORICAL_SETTLEMENT_PAIRED
            R->>W: ส่ง PROBE พร้อม admin authorization ใบรับ และรุ่น Worker ที่ตรึงไว้
            W->>S: อ่านกริดและหลักฐานต้นทาง
            W-->>R: MATCHED เมื่อหลักฐานตรง
            R->>R: ยืนยันใบรับ preimage และ Worker รุ่นเดิมที่รับทราฟฟิกทั้งหมด
            break ผล PROBE ไม่ใช่ MATCHED หลักฐานไม่ตรง หรือ Worker เปลี่ยน
                R-->>O: จบรันก่อนส่ง CHECK
            end
        end
        R->>W: ส่ง CHECK_HISTORICAL_SETTLEMENT หนึ่งครั้งด้วยหลักฐานเดิม
        W->>S: อ่านกริดและหลักฐานต้นทาง
        W->>D: SELECT ตรวจ held claim, preimage และ audit guards
        W-->>R: READY_BEFORE_BATCH หรือ HELD พร้อมขั้นย่อยและเหตุผลที่อนุญาตเมื่ออ่านยืนยันช่วงท้ายไม่ได้
        Note over R,D: จบรันตรวจโดยไม่เขียน D1 หรือ Sheets
    end
    O->>R: อนุมัติเปิด Worker สำหรับ SETTLE ของ A
    R->>D: Preflight ตรวจ ledger, audit guards และ claim เดิม
    R->>R: ตรวจ backup, รุ่นเดิมและรายการค่าที่อนุญาตก่อน Deploy
    R->>W: เปิด SETTLE ของ A แล้วอ่านรุ่นและค่ากลับ
    O->>R: อนุมัติ SETTLE_HISTORICAL พร้อม backup และพักเขียน
    R->>W: PROBE สดกับใบรับและ Worker ที่ตรึงไว้
    W->>S: ตรวจกริด A สูตร และค่าที่แสดง
    W-->>R: MATCHED เมื่อหลักฐานตรง
    R->>R: รอ 65 วินาที แล้วตรวจ canonical main, Worker และอายุ backup/restore
    break เงื่อนไขก่อนส่งเปลี่ยน
        R-->>O: จบรันก่อนส่ง SETTLE
    end
    R->>W: SETTLE_HISTORICAL หนึ่งครั้ง
    W->>S: อ่านและพิสูจน์กริด A ใหม่ครบทุกขั้น
    W->>D: บันทึก VERIFIED, preimage และ audit คง claim A
    R->>W: INSPECT_HISTORICAL แม้คำตอบ SETTLE หาย
    W-->>R: VERIFIED พร้อม preimage และ audit ตรงใบรับ โดย claim A ยังอยู่ใน REVIEW
    break ยืนยันผล A หรือ claim เดิมไม่ได้
        R-->>O: หยุดก่อนเปิด pilot หรือจอง B
    end
    O->>R: อนุมัติ pilot หนึ่งรายการบน Worker สำหรับ pilot
    R->>W: เปิด profile pilot ด้วยสอง flag ที่อนุมัติและตรวจค่ากลับ
    Note over R,W: ก่อนจอง B ใช้รุ่นก่อนหน้าที่บันทึกไว้ได้หากต้อง rollback
    R->>W: HANDOVER_HISTORICAL_ONE ระบุ B และใบรับ A
    W->>D: ตรวจว่าอ่านผล B บน schema 0068 ได้
    W->>S: ตรวจกริด A ใหม่
    W->>D: ตรวจหลักฐาน A ซ้ำในธุรกรรมที่จอง B
    alt หลักฐานครบและจองได้
        W-->>R: RESERVED หรืออ่าน audit เดิมเมื่อคำตอบหาย
        R->>W: ติดตาม B ด้วย FINISH_STATUS และอ่าน DAILY เทียบ D1
        O->>R: อนุมัติ FULL_READBACK หลัง B จบ
        R->>W: ตรวจ B บน Worker รุ่นเดียวกับที่จอง
        W->>D: อ่านหลักฐานการจองและงานจบก่อนและหลังอ่านชีต
        W->>S: เทียบ DAILY, RAW และ DETAIL ของ B กับ D1
        alt ได้ PILOT_HISTORICAL_PROJECTIONS_MATCHED
            R-->>O: ส่งผลให้ผู้ดูแลพิจารณาเปิด serial แยก
        else หลักฐานไม่ตรงหรือผลไม่ชัด
            R-->>O: คง Worker รุ่นเดิมและกระทบยอดก่อนส่งต่อ
        end
    else หลักฐานไม่ตรงหรือผลไม่ชัด
        W-->>R: หยุดและกระทบยอดก่อนส่งคำสั่งอีกครั้ง
    end
```

การตรวจแบบอ่านอย่างเดียว การเปิดสิทธิ์ การบันทึกผลย้อนหลัง และการจอง B ใช้คำอนุมัติแยกกัน. หลังจอง B งาน A ยัง REVIEW และ failed job ยัง OPEN. ผู้ดูแลใช้ผล FULL_READBACK ตัดสินการขยายคิวหลังเทียบครบสาม projection. หากผลจองหรือผลตรวจไม่ชัด ให้คงรุ่น Worker ที่จอง B และกระทบยอดหลักฐานเดิม. [คู่มือตรวจ A](../ISSUE296_EXACT_HELD_DAILY_TH.md#การบันทึกผลย้อนหลังใน-d1) · [คู่มือส่งต่อ B](../ISSUE296_NORMAL_QUEUE_PILOT_TH.md#ส่งต่องานแรกจากหลักฐานย้อนหลัง)

### รับช่วง B ที่จบแล้วเมื่อเปลี่ยน Worker

```mermaid
sequenceDiagram
    actor O as ผู้ดูแล
    participant R as GitHub Actions
    participant P as Worker รุ่น pilot เดิม
    participant W as Worker รุ่นที่ทบทวนใหม่
    participant D as D1
    participant S as Google Sheets
    O->>R: อนุมัติรับช่วงเฉพาะ B แรกที่จบแล้ว
    R->>P: ตรวจ audit A และ FULL_READBACK ของ B
    P->>D: ยืนยัน A, B และว่าไม่มีงานที่กำลังทำหรือลูกที่จองแล้ว
    P->>S: เทียบ DAILY, RAW และ DETAIL ของ B กับ D1
    P-->>R: ยืนยันหลักฐานครบ
    R->>R: Preflight และตรวจ backup/restore ของ SHA เดียวกัน
    R->>W: Deploy โดยคง flag ของ pilot และตรึงรุ่นเดิมหนึ่งค่า
    Note over R,W: ย้อนกลับไปรุ่น pilot เดิมได้เมื่อยืนยันว่ายังไม่ได้จองลูก
    R->>W: ตรวจ B ซ้ำด้วยสิทธิ์และรุ่นที่ใช้งานจริง
    W->>D: เทียบ audit A และการจอง B กับรุ่นเดิมที่ตรึงไว้
    W->>S: พิสูจน์ DAILY, RAW และ DETAIL ของ B ใหม่
    break หลักฐานขาดหรือไม่ตรง
        W-->>R: พักก่อนจองลูก
    end
    W->>D: ตรวจเงื่อนไขซ้ำและจองลูกหนึ่งรายการในธุรกรรมของรุ่นใหม่
    alt ยืนยันผลจองได้
        W-->>R: ติดตามลูกและสายงานต่อด้วยรุ่นใหม่
    else ไม่ทราบผลจอง
        R->>D: อ่าน audit เดิมและพักหากผลยังไม่ชัด
    end
```

การรับช่วงนี้ใช้การจองเดิมของ B และคงรหัสงานเดิมของลูกทั้งรูปแบบ UUID และ `sync_<uuid>`. รูปแบบกับกติกาของ round-mode ทดลองใช้ตามเดิม. [ขั้นตอน RUN_SERIAL](../ISSUE296_NORMAL_QUEUE_PILOT_TH.md#run_serial)

## 8. กู้เฉพาะ RAW ของงานที่พัก

```mermaid
sequenceDiagram
    actor O as ผู้ดูแล
    participant R as GitHub Actions
    participant W as Worker ชั่วคราว
    participant D as D1
    participant S as Google Sheets
    participant P as Worker รุ่น bridge เดิม
    O->>R: อนุมัติกู้งานเดียวและยืนยันการกันผู้เขียน
    R->>D: ตรวจงาน REVIEW ที่ตรึงไว้และว่า RAW ยังไม่มี intent หรือ journal
    R->>R: ตรวจ Preflight, SHA, CI, รุ่น bridge และ backup/restore
    R->>W: Deploy เปลี่ยนเฉพาะ pin สำหรับกู้ RAW
    R->>W: PROBE สด
    W->>S: ตรวจ DAILY และบัญชีเต็มชุด แล้วตรวจป้ายที่ B1:C1 สด
    W->>D: ตรวจ claim, epoch และสิทธิ์เดิม
    Note over W,D: ถ้าทั้งสองช่องยังว่างหลัง HTTP 429 ให้เทียบเวลาป้ายกับช่วงสร้าง claim ถึง ADMITTED ที่ยาวไม่เกิน 5 วินาที
    W-->>R: MATCHED
    R->>R: รอ 65 วินาที แล้วตรวจ main, Worker และอายุ backup ซ้ำ
    break หลักฐานขาดหรือเปลี่ยน
        R-->>O: คง REVIEW และหยุดก่อน RESUME
    end
    R->>W: RESUME ครั้งเดียว
    W->>S: อ่าน carrier และ preimage สูตร DAILY แบบจำกัดขอบเขต แล้วตรวจป้ายและช่วงเวลาอีกครั้ง
    break DAILY หรือป้ายพักเปลี่ยน
        W-->>R: คง REVIEW ก่อน CAS
    end
    W->>D: CAS ด้วย token, epoch และ operation เดิม พร้อม audit และบันทึก stamp กับ identity ที่ตรวจแล้วหากทั้งสองช่องว่าง
    W->>S: ส่ง RAW ผ่านกลไก journal และ guard เดิม โดยคง DAILY กับป้ายพักเดิม
    R->>W: INSPECT แม้คำตอบ RESUME หาย
    opt ADVANCED ยังไม่จบงาน
        W->>S: คิวเดิมตรวจ projection และบัญชีเต็มชุดที่ FINAL
        W->>D: ปิด FINAL ของงานเดิม
        R->>W: อ่าน INSPECT ต่อในกรอบเวลาเดิม
    end
    break ผลไม่ชัด
        R-->>O: เก็บหลักฐานและงดส่ง RESUME ซ้ำ
    end
    W-->>R: RESOLVED
    R->>D: ตรวจว่า audit การจองเดิมยังตรง
    R->>P: Rollback ไป Worker รุ่น bridge เดิม
    R->>P: FINISH_PILOT ของงานที่ 40 ก่อนคืนโปรไฟล์ปกติ
```

งานที่ 40 ใช้หลักฐานจากการจองเดิม คง pilot และ pin เดิมไว้ และใช้ release schema ปัจจุบัน. ผลนับล่าสุดของชุดเดิมคือจบ 39 จาก 40 และทุกงานมีการจองแล้ว. เมื่อจบการกู้ ใช้ FINISH_PILOT และคืนโปรไฟล์ปกติโดยงด RUN_SERIAL ซ้ำ. [ผลรัน](https://github.com/Eak-dev/malipang-shop/actions/runs/46258490423) · [ขั้นตอนกู้ RAW](../ISSUE296_NORMAL_QUEUE_PILOT_TH.md#กู้เฉพาะ-raw-ของงานที่พัก)

## 9. พัก Undo ก่อนถือสิทธิ์เขียนไฟล์

```mermaid
sequenceDiagram
    participant Q as Cloudflare Queue
    participant W as Worker คิว
    participant D as D1
    participant S as Google Sheets
    Q->>W: SHEETS_SYNC รุ่น 1 หรือ 2
    W->>D: ตรวจรายการและงานทั้งสองรุ่นในคำสั่งเดียว
    alt ยกเลิกก่อน cutover และเข้าเกณฑ์พักเฉพาะงาน
        D-->>W: งานทั้งคู่เป็น REVIEW
        W-->>Q: ACK หลังบันทึกสถานะ
        Note over W,S: งดถือ workbook claim และงดขึ้นป้ายพัก
    else ผลคำสั่ง D1 ยังไม่ชัด
        W-->>Q: RETRY ข้อความเดิมก่อนเริ่มเขียน
    else อยู่นอกเกณฑ์พักเฉพาะงาน
        W->>D: ตรวจสิทธิ์และสถานะตามทางปกติ
        opt ผ่านเงื่อนไขเขียนเดิม
            W->>S: เขียนเฉพาะขั้นที่ผ่านเงื่อนไข
        end
    end
```

เส้นทางนี้ใช้เมื่อเปิด scoped review ในโปรไฟล์คิวปกติ งานยืนยันและ Undo ต้องยัง `PENDING` และไม่มี lease หรือ attempt ที่นับแล้ว รายการต้องเป็น `CANCELLED` รุ่น 2 ก่อน continuous cutover และไม่มีรุ่นอื่น ประวัติสมาชิกตอน cutover, admission, journal, intent, row index หรือ failed job เปิด งานทั้งคู่เข้ารอตรวจด้วย `CONTINUOUS_CANCEL_PRE_CUTOVER_REVIEW` ข้อความซ้ำอ่านสถานะเดิม หากคำตอบ D1 หาย คิวลองข้อความเดิมก่อนเริ่มเขียน กรณีมี workbook claim ค้างใช้ขั้นตรวจและกู้เหตุที่ได้รับอนุมัติแยก [ตัวตรวจใน D1](../../src/sheets/continuous-pre-cutover-undo-review.ts) · [การรับงานจากคิว](../../src/sheets/stable-phase1-dispatch.ts)

## 10. กู้ claim ของ Undo ก่อน continuous cutover

```mermaid
sequenceDiagram
    participant R as ผู้ดำเนินการ
    participant W as Worker โปรไฟล์กู้
    participant D as D1
    participant S as Google Sheets
    R->>W: PROBE ตรวจ SHA, Worker และ fingerprint
    W->>D: ตรวจ claim เดิมและ audit Undo รุ่น 1 เป็น 2
    W->>S: อ่านช่วงที่ระบุ แถวเก่า สูตร และป้ายพัก
    W-->>R: READY เมื่อหลักฐานครบ
    R->>W: WRITE_NOTICE หลังรอรอบโควตา
    W->>D: จองการส่งป้ายหนึ่งครั้งสำหรับ claim เดิม
    W->>S: เปลี่ยนเฉพาะ B1 และ C1 พร้อมตราเฉพาะรอบ
    R->>W: INSPECT อ่านกลับแม้คำตอบหาย
    W->>S: ตรวจป้ายพร้อม ตรา และรูปแบบเดิม
    alt หลักฐานตรงทั้งหมด
        W-->>R: NOTICE_MATCHED
        R->>W: COMMIT ตรวจหลักฐานใหม่
        W->>D: บันทึก audit พักรุ่น 1 และปิด claim ใน batch เดียว
        R->>W: INSPECT ยืนยัน D1 และป้ายอีกครั้ง
        W-->>R: COMPLETE ก่อนคืนโปรไฟล์คิวปกติ
    else ผลขาดหรือขัดกัน
        W-->>R: หยุดและเก็บหลักฐานสำหรับกระทบยอด
    end
```

กรณี `NOTICE_UNKNOWN` หรือ `COMMIT_UNKNOWN` ให้ตรวจด้วย `INSPECT` และอ่าน D1 ของรายการเดิม รักษาโปรไฟล์กู้จนยืนยันสถานะได้. การกู้แตะเฉพาะบันทึกปฏิบัติการ งานรุ่น 1 และป้ายในชีต ทั้งสองงานยังอยู่ในรายการรอตรวจ. รายละเอียด Preflight, backup, เฝ้าดู และการคืนโปรไฟล์อยู่ใน [runbook #296](../ISSUE296_NORMAL_QUEUE_PILOT_TH.md#กู้-claim-ของ-undo-ก่อน-continuous-cutover-หนึ่งรายการ).
