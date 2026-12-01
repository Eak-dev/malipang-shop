import type { OrderReviewView } from "./online-order-review";

export interface HeldExpenseDocument {
  document_id: string;
  document_type: string;
  created_at: string;
  vendor: string;
  review_note: string;
  linked: number;
}

export interface PendingReviewCursor {
  documentId: string;
  createdAt: string | null;
}

export type PendingExpenseReview =
  | { kind: "order"; view: OrderReviewView }
  | { kind: "document"; document: HeldExpenseDocument };

const documentTypes = new Map([
  ["RECEIPT", "ใบเสร็จ / ใบแจ้งหนี้"],
  ["TAX_INVOICE", "ใบกำกับภาษี"],
  ["RECEIPT_TAX_INVOICE", "ใบเสร็จ / ใบกำกับภาษี"],
  ["BANK_SLIP", "สลิปธนาคาร / กระเป๋าเงิน"],
  ["DELIVERY_ORDER", "ใบส่งสินค้า"],
]);

// Only translate known validation messages. Older notes can contain free text from vision.
const purchaseReasons = new Map([
  ["Missing final paid amount", "ยังไม่พบยอดชำระจริง"],
  ["Missing or invalid payment date", "ยังไม่พบวันที่ชำระที่ใช้ได้"],
]);

const slipReasons = new Map([
  ["successful status", "ยังไม่ยืนยันว่ารายการสำเร็จ"],
  ["payment date", "วันที่ชำระ"],
  ["payment time", "เวลาชำระ"],
  ["reference ID", "เลขอ้างอิง"],
  ["recipient or merchant", "ผู้รับเงินหรือร้านค้า"],
  ["THB currency", "สกุลเงินบาท"],
  ["paid amount", "ยอดชำระจริง"],
  ["valid paid amount", "ยอดชำระจริง"],
  ["amount reconciliation", "ยอดชำระกับยอดรวมไม่สอดคล้องกัน"],
]);

export function heldExpenseDetails(document: HeldExpenseDocument) {
  const type = documentTypes.get(document.document_type) ?? "เอกสารค่าใช้จ่ายอื่น";
  if (document.linked) {
    return { type, reason: "เอกสารเชื่อมกับค่าใช้จ่ายเดิมแล้ว", next: "ตรวจหลักฐานและค่าใช้จ่ายเดิมก่อนดำเนินการ" };
  }
  if (document.document_type === "DELIVERY_ORDER") {
    return { type, reason: "เป็นหลักฐานการส่งสินค้า", next: "ตรวจหลักฐานการชำระเงินจริงและรายการซื้อที่เกี่ยวข้อง" };
  }
  if (document.document_type === "BANK_SLIP") {
    const prefix = "Missing or invalid: ";
    const fields = document.review_note.startsWith(prefix)
      ? document.review_note.slice(prefix.length).split(", ").map(field => slipReasons.get(field)).filter(Boolean)
      : [];
    return {
      type,
      reason: fields.length ? `ข้อมูลที่ต้องตรวจ: ${[...new Set(fields)].join(" • ")}` : "หลักฐานการจ่ายยังตรวจไม่ครบ",
      next: "ตรวจสลิปฉบับเต็ม ยอด วันชำระ เลขอ้างอิง และสถานะการจ่าย",
    };
  }
  const reasons = document.review_note.split("; ").map(reason => purchaseReasons.get(reason)).filter(Boolean);
  return {
    type,
    reason: reasons.length ? reasons.join(" • ") : "ต้องตรวจหลักฐานเพิ่มเติม",
    next: reasons.length || documentTypes.has(document.document_type)
      ? "ตรวจหลักฐานการชำระเงินจริงและวันที่ชำระ"
      : "ตรวจประเภทเอกสารและหลักฐานต้นฉบับ",
  };
}
