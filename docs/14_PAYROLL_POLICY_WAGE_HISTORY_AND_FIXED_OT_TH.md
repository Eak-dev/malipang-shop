# Payroll Policy — ค่าแรงตามวันที่ การหักมาสาย และ OT แบบเหมา

เอกสารนี้อธิบายระบบที่พัฒนาใน Issue #17 / PR #18

> D1 เป็น Source of Truth ส่วน Google Sheets เป็น Input/Reporting interface เท่านั้น

## 1. กติกาค่าแรง

ค่าแรงเป็นรายพนักงานและมีวันที่เริ่มใช้ (`Effective_From`) ห้าม hard-code ค่าแรง 500 บาทหรือยอดครึ่งวัน 250 บาท

ระบบเลือกค่าแรงตามลำดับ:

1. ค้น `employee_wage_history` ด้วย `Employee_ID + Work_Date`
2. ใช้รายการที่ `Effective_From <= Work_Date` และ `Effective_To` ว่างหรือครอบคลุมวันนั้น
3. เมื่อสร้าง Payroll รายวัน ให้บันทึก `Daily_Wage_Snapshot_Baht` และ `Wage_Source_ID`
4. หากค่าแรงเปลี่ยนภายหลัง Payroll เก่าจะไม่ถูกคำนวณใหม่จากค่าแรงปัจจุบัน
5. ห้ามตีความ `Effective_From` รายการแรกเป็นวันเริ่มจ้างโดยอัตโนมัติ เพราะอาจเป็น migration baseline หากต้องตัดค่าแรงก่อนเริ่มงานต้องมีหลักฐานวันเริ่มงานจริงและปรับเฉพาะพนักงาน/วันที่ที่ยืนยันแล้ว พร้อม Audit

### การเปลี่ยนค่าแรง

ใช้ `POST /admin/payroll/wage`

```json
{
  "employeeId": "EMP001",
  "dailyWageBaht": 600,
  "effectiveFrom": "2026-08-01",
  "note": "ปรับค่าแรงเดือนสิงหาคม"
}
```

หรือใส่คอลัมน์ `Wage_Effective_From` ใน `HR_STAFF_CONFIG` ก่อน Import พนักงาน เมื่อ `Daily_Wage` เปลี่ยนจากค่าเดิม ระบบจะปฏิเสธการ Import หากไม่ระบุวันที่เริ่มใช้

## 2. กติกามาสาย

ระบบคำนวณจากเวลาสายจริงเทียบกับ `Scheduled_In` เฉพาะเมื่อพนักงานตั้ง `Deduct_Late = TRUE` เท่านั้น ถ้าเป็น `FALSE` ต้องไม่หักมาสายทุกกรณี และช่วงผ่อนผันใช้ค่า `Grace_Min` ของพนักงาน ไม่ใช้ค่าตายตัว

ตารางด้านล่างเป็นตัวอย่างเมื่อ `Grace_Min = 5` นาที:

| เวลาสายจริง | ยอดหัก |
|---:|---:|
| 0–5 นาที | 0 บาท |
| 6–29 นาที | 50 บาท |
| 30–89 นาที | 100 บาท |
| 90 นาทีขึ้นไป | 50% ของ Daily Wage Snapshot |

ตัวอย่างค่าแรง 550 บาท:

- สาย 6 นาที: หัก 50 บาท เหลือ 500 บาท
- สาย 30 นาที: หัก 100 บาท เหลือ 450 บาท
- สาย 90 นาที: หัก 275 บาท เหลือ 275 บาท

### เวลาเข้าตามวันและยอดหักคงที่

กติกา `LATE_V2_WEEKDAY_FLAT50_FIXED_OT_V1` เลือกตามวันที่ทำงานของกรุงเทพฯ เมื่อมี
`PAYROLL_FIXED_LATE_EFFECTIVE_FROM` รูปแบบ `YYYY-MM-DD` และวันนั้นถึงวันเริ่มใช้แล้ว
ค่าเริ่มต้นของ Worker ไม่ตั้งตัวแปรนี้ วันก่อนเริ่มใช้คำนวณด้วยกติกาเดิม

| วันที่ทำงาน | เวลาเข้าตามเกณฑ์ |
| --- | --- |
| จันทร์–ศุกร์ | 04:00 |
| เสาร์–อาทิตย์ | 03:30 |

เวลาเท่ากับเกณฑ์ทัน และเกินตั้งแต่นาทีแรกนับว่าสาย พนักงานที่เปิดการหักสายเสีย 50 บาทต่อวัน
ยอดหักจำกัดตามค่าแรงวันนั้น ค่าตั้งใน `HR_STAFF_CONFIG` ใช้ `Deduct_Late = TRUE` และ
`Late_Deduction_Baht = 50` สำหรับรายชื่อที่อนุมัติ สิทธิ์ยกเว้นยังใช้ `Deduct_Late = FALSE`
กติกาใหม่นี้มีช่วงผ่อนผัน 0 นาที เมื่อวันเดียวกันมีการลงเวลาไม่ครบ ให้ใช้ยอดสูงกว่าตามข้อ 3

การลงเวลา แก้เวลา พรีวิว Apply และปิดรายการลงเวลาไม่ครบใช้เกณฑ์เดียวกัน D1 เก็บเวลาเข้าเกณฑ์
สถานะเปิดหัก และรหัสกติกาพร้อมผลรายวัน วันใช้กติกาใหม่ที่บันทึกแล้วจะอ่านผลซ้ำตามกติกานั้น
แม้ถอนวันเริ่มใช้หรือเปลี่ยนคอนฟิกพนักงานภายหลัง การสร้างกะเริ่มต้นเลือกเวลาเข้าใหม่ตามวันที่และยังเป็นแบบเพิ่มเฉพาะวันที่ขาด
การลงเวลา แก้เวลา และคำนวณซ้ำตรวจรุ่นของวันก่อนเขียน กรณีมีการแก้พร้อมกันจะย้อนชุดเขียนที่อ่านข้อมูลเก่า
การคำนวณซ้ำอ่านรุ่นล่าสุดแล้วลองใหม่ก่อนส่งรายงาน

**ตรวจและเปิดใช้**

1. ระบุ SHA, วันเริ่มใช้, รายชื่อที่ต้องเปิดหัก และงวดที่อนุญาตให้คำนวณใหม่ใน Production Change พร้อมสำรองและซ้อมกู้ข้อมูล
2. ทดลองใน Shadow จากเวลาก่อนเกณฑ์ ตรงเกณฑ์ เกินหนึ่งนาที สายหลายชั่วโมง และกรณีลงเวลาไม่ครบ รวมถึงงวดที่คร่อมวันเริ่มใช้
3. เทียบ Preview และ Apply บนข้อมูลทดสอบ อ่านค่าจาก D1 และรายงานรายวัน/รายสัปดาห์กลับ ตรวจ `totalConfirmedPayBaht` เทียบยอดยืนยันและ `totalPendingPayBaht` เทียบยอดรอตรวจ
4. หากต้องปรับกะเดิมหรือยอดย้อนหลัง ให้จำกัดรายการที่อนุมัติ ใช้หลักฐานวันทำงาน และตรวจทั้งเวอร์ชัน D1 กับแถว Sheets ก่อนและหลัง

**ย้อนการเปิดใช้** ถอน `PAYROLL_FIXED_LATE_EFFECTIVE_FROM` เพื่อหยุดเลือกกติกาใหม่สำหรับข้อมูลใหม่
คง Worker รุ่นที่รองรับทั้งสองรหัสสำหรับวันที่เคยคำนวณแล้ว และใช้รายการแก้แบบมี audit หากต้องแก้ผลที่บันทึกไป
รายละเอียดงานอยู่ใน [Issue #406](https://github.com/Eak-dev/malipang-shop/issues/406)

## 3. กรณีลงเวลาไม่ครบ

| สถานการณ์ | กติกา |
|---|---|
| มี IN และ OUT | คำนวณมาสายตามขั้น |
| มี IN แต่ไม่มี OUT | หัก 50% ของ Daily Wage Snapshot หลังวันทำงานจบ |
| ไม่มี IN แต่มี OUT | หัก 50% ของ Daily Wage Snapshot หลังวันทำงานจบ |
| ไม่มีทั้ง IN และ OUT | หักเต็มวันและส่ง Review เฉพาะวันที่มี Expected Shift |

### ป้องกันการหักซ้ำ

Late และ Missing Punch ไม่บวกซ้อนกัน ระบบใช้ยอดที่สูงกว่า

ตัวอย่างค่าแรง 500 บาท สาย 35 นาทีและไม่มี OUT:

- Late = 100 บาท
- Missing OUT = 250 บาท
- หักจริง = 250 บาท ไม่ใช่ 350 บาท

### เวลา Finalize

- ระหว่างวัน One-punch จะยังอยู่ `REVIEW`
- Cron จะ Finalize One-punch หลังวันทำงานนั้นผ่านไปแล้ว เพื่อไม่หักระหว่างกะหรือระหว่าง OT
- Both-punch missing จะสร้างได้เฉพาะรายการ `EXPECTED` ใน `HR_SHIFT_SCHEDULE`
- วันหยุดต้องตั้ง `DAY_OFF` เพื่อไม่ให้ถูกมองเป็นขาดงาน

## 4. ตารางกะทำงาน

ใช้ชีท `HR_SHIFT_SCHEDULE`

| คอลัมน์ | ใช้ทำอะไร |
|---|---|
| Work_Date | วันที่ทำงาน YYYY-MM-DD |
| Employee_ID | รหัสพนักงาน |
| Scheduled_In / Scheduled_Out | เวลาเริ่มและสิ้นสุดกะ |
| Status | EXPECTED / DAY_OFF / CANCELLED |
| Note | หมายเหตุ |

นำเข้าด้วย:

```text
POST /admin/import-shifts-from-sheet
```

การ Import จากชีทและการสร้างค่าเริ่มต้นเป็นแบบ **insert-only**: ถ้ามี
`Employee_ID + Work_Date` อยู่แล้ว ระบบจะไม่แก้ Status, เวลา หรือหมายเหตุเดิม
จึงไม่ใช้ Import เป็นช่องทางแก้วันหยุดของ Owner ค่าแรง Snapshot และ Wage Source
จะถูก Resolve เฉพาะตอนสร้างแถวใหม่

สร้างตารางเริ่มต้นด้วย:

```text
POST /admin/shifts/generate-defaults
X-MaliPang-Actor: <admin identity>

{
  "employeeIds": ["EMP001", "EMP002", "EMP003", "EMP004"],
  "fromDate": "2026-07-30",
  "toDate": "2026-12-31",
  "scheduledIn": "04:00",
  "scheduledOut": "16:00",
  "reason": "Owner-approved default schedule"
}
```

แก้วันของพนักงานหนึ่งคนโดยตั้งใจผ่าน endpoint แยก:

```text
POST /admin/shifts/override
X-MaliPang-Actor: <admin identity>

{
  "employeeId": "EMP001",
  "workDate": "2026-08-01",
  "newStatus": "DAY_OFF",
  "reason": "Owner approved day off"
}
```

- รับ Status เฉพาะ `EXPECTED`, `DAY_OFF`, `CANCELLED`
- พนักงานต้องเป็น `ACTIVE`; พนักงาน UAT/Inactive จะถูกปฏิเสธ
- Owner override ไม่เปลี่ยนเวลาโดยอัตโนมัติและกระทบเพียงพนักงาน/วันที่ที่ระบุ
- ทุกการสร้างและ Override เขียนประวัติแบบ append-only ใน `shift_schedule_audit`
- `DAY_OFF` และ `CANCELLED` ไม่สร้าง Missing Punch; Attendance ที่มีอยู่ยังเป็นหลักฐานและไม่เปลี่ยนสถานะกะ

## 5. OT แบบเหมาจำนวนเงิน

OT ไม่เข้าค่าแรงจนกว่าจะผ่านขั้นตอน:

1. Owner Preapproval
2. พนักงานทำงานและส่งรูป OUT ตาม Flow ปกติ
3. Owner Final approval หลังทำงาน

พนักงานไม่ต้องกดยืนยัน OT และไม่เห็นยอด OT ใน LINE

### สร้าง OT

```json
POST /admin/ot/request
{
  "employeeId": "EMP001",
  "workDate": "2026-08-01",
  "reason": "เตรียมไส้เพิ่ม",
  "plannedStart": "16:00",
  "plannedEnd": "18:00",
  "fixedAmountBaht": 200,
  "note": "งานเพิ่มก่อนวันเสาร์"
}
```

### Owner ยืนยันยอดสุดท้าย

```json
POST /admin/ot/finalize
{
  "otId": "<OT_ID>",
  "approved": true,
  "finalAmountBaht": 200,
  "note": "งานเสร็จครบ"
}
```

ระบบจะคำนวณ `Actual_OT_Min` จาก Attendance เพื่อ Audit แต่ยอดจ่ายใช้ Fixed Amount ที่ Owner อนุมัติ

## 6. LINE ของพนักงาน

พนักงานทำเพียงส่งรูปเข้างานตอนเช้าและรูปออกงานตอนเย็น

ข้อความตอบรับแสดงข้อมูลการลงเวลาได้ดังนี้:

- ชื่อ
- วันที่
- เวลาเข้า/ออก
- อ้างอิงเวลาจาก Timestamp บนภาพ
- ผลตรวจ GPS
- ผลยืนยันนาฬิการ้าน
- นาทีสาย
- สถานะปกติหรือสถานะต้องตรวจสอบ

ตัวอย่าง:

```text
บันทึกเวลาเข้างานเรียบร้อยค่ะ
ชื่อ: Eak
วันที่: 2026-07-24
เวลาเข้างาน: 04:27
อ้างอิงเวลา: Timestamp บนภาพ
ตรวจ GPS: ผ่าน
ยืนยันนาฬิการ้าน: ผ่าน
สาย: 17 นาที
สถานะ: ปกติ
```

ห้ามแสดงใน LINE:

- ค่าแรง
- ยอดหัก
- ยอด OT
- ยอดจ่ายสุทธิ
- Daily/Weekly Payroll

ข้อมูลการเงินทั้งหมดดูใน Google Sheets สำหรับ Owner เท่านั้น

## 7. Google Sheets

### Input / master

- `HR_STAFF_CONFIG` เพิ่ม `Wage_Effective_From`
- `HR_SHIFT_SCHEDULE`

### Audit / reporting

- `HR_WAGE_HISTORY`
- `HR_OT_REQUESTS`
- `V52_DAILY_PAYROLL` เพิ่ม Wage Source, Wage Snapshot, Deduction, OT และ Net Pay
- `V52_WEEKLY_PAYROLL` เพิ่ม Base Wage, Deduction, OT, Net Pay และ Pending Review Count

ห้ามแก้แถวรายงาน `V52_*` ด้วยมือ ให้แก้ผ่าน Admin flow หรือ Input sheet ที่กำหนด

## 8. UAT ที่ต้องทำก่อน Deploy จริง

### Wage history

- [ ] พนักงาน A ค่าแรง 500 และพนักงาน B ค่าแรง 600 ในวันเดียวกัน
- [ ] เปลี่ยนค่าแรง A เป็น 650 ในวันถัดไป
- [ ] Payroll วันเก่ายังคง Snapshot 500
- [ ] Payroll วันใหม่ใช้ Snapshot 650
- [ ] Import ค่าแรงที่เปลี่ยนโดยไม่ใส่ Effective Date ถูกปฏิเสธ

### Late boundaries

- [ ] 5 นาที = 0
- [ ] 6 นาที = 50
- [ ] 29 นาที = 50
- [ ] 30 นาที = 100
- [ ] 89 นาที = 100
- [ ] 90 นาที = 50% ของค่าแรงรายบุคคล

### Missing punch

- [ ] IN อย่างเดียว Finalize เป็นครึ่งค่าแรงหลังวันจบ
- [ ] OUT อย่างเดียว Finalize เป็นครึ่งค่าแรงหลังวันจบ
- [ ] Late + Missing ใช้ยอดสูงกว่า ไม่บวกซ้อน
- [ ] Both missing + EXPECTED = เต็มวันและ Review
- [ ] Both missing + DAY_OFF = ไม่สร้าง Payroll ขาดงาน
- [ ] Admin Correction คำนวณใหม่และเก็บ Audit

### Fixed OT

- [ ] Owner สร้าง OT 100 บาท
- [ ] พนักงานไม่ต้องกดปุ่มหรือเห็นยอด OT ใน LINE
- [ ] ก่อน Owner Final ยอด OT ยังไม่เข้า Payroll
- [ ] Owner Final 100 บาทแล้ว Daily/Weekly Payroll เพิ่ม 100 บาท
- [ ] Missing OUT ทำให้ Owner ต้องตรวจ Attendance ก่อนยืนยัน OT

### LINE attendance

- [ ] แสดงชื่อ วันที่ เวลา Timestamp GPS นาฬิการ้าน นาทีสาย และสถานะ
- [ ] ไม่แสดงค่าแรง ยอดหัก OT หรือ Payroll
- [ ] ภาษาไทย อังกฤษ และพม่าครบ

### Reconcile

- [ ] D1 ตรง `HR_WAGE_HISTORY`
- [ ] D1 ตรง `HR_SHIFT_SCHEDULE`
- [ ] D1 ตรง `HR_OT_REQUESTS`
- [ ] Daily/Weekly breakdown ตรงการคำนวณมือ
- [ ] Duplicate/Lost event = 0
- [ ] Queue/Failed/DLQ ค้าง = 0

## 9. ลำดับ Deploy

1. Review และ Merge PR โดยยังไม่ Deploy
2. เปิด Production Change Issue แยก
3. Backup Remote D1 และบันทึก Worker version สำหรับ Rollback
4. Apply Migration `0007` → `0008` → `0009` → `0010` ตามลำดับ
5. ตรวจ tables/columns/indexes
6. Deploy Worker โดยคง `RUNTIME_MODE=shadow`
7. เรียก `/admin/bootstrap-sheets`
8. Import/ตรวจ Wage History และ Shift Schedule
9. UAT ตามรายการด้านบน
10. ตรวจ D1 ↔ Sheets ↔ Payroll มือ
11. จึงพิจารณาเปิดใช้ยอดหักจริง

## 10. Rollback

- Rollback Worker ไป version ก่อนหน้า
- ห้าม Drop ตารางหรือคอลัมน์จาก Migration 0007–0010 ระหว่างเหตุฉุกเฉิน
- ข้อมูลใหม่สามารถคงไว้แต่ Worker เก่าจะไม่ใช้งาน
- ตรวจ Attendance, Daily/Weekly Payroll, Queue และ Sheets หลัง Rollback

Migration `0010` เป็น additive migration: เพิ่มตัวระบุการสร้างใน
`employee_shift_days`, ตาราง Audit และ trigger ป้องกันแก้/ลบ Audit
Rollback ใช้ Worker version เดิมและ forward-fix เท่านั้น ไม่ Drop schema หรือ Audit

## 11. ข้อควรระวัง

กติกาหักค่าจ้างและ OT เป็นนโยบายธุรกิจที่มีความเสี่ยงด้านกฎหมายแรงงาน ควรตรวจสอบกับผู้เชี่ยวชาญก่อนใช้หักเงินจริง
