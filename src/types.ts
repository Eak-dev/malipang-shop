export type RuntimeMode = "shadow" | "production";
export type ImageKind = "CLOCK" | "RECEIPT" | "BANK_SLIP" | "ONLINE_ORDER" | "DELIVERY_ORDER" | "UNKNOWN";
export type PunchType = "IN" | "OUT" | "DUPLICATE" | "COMPLETE" | "REVIEW";
export type MissingPunchType = "NONE" | "MISSING_IN" | "MISSING_OUT" | "BOTH";
export type SheetEntityType = "ATTENDANCE_EVENT" | "DAILY_PAYROLL" | "WEEKLY_PAYROLL" | "WAGE_HISTORY" | "SHIFT_SCHEDULE" | "OT_REQUEST" | "EXPENSE" | "PERSONAL_USE" | "SYSTEM_LOG";

export interface Env {
  /** Supplied by the Workers runtime, never trusted from an HTTP client. */
  CF_VERSION_METADATA?: { id: string; tag?: string; timestamp?: string };
  DB: D1Database;
  AI: { run(model: string, input: unknown): Promise<unknown> };
  EVIDENCE: R2Bucket;
  JOB_QUEUE: Queue<QueueJob>;
  ATTENDANCE_COORDINATOR: DurableObjectNamespace;
  APP_ENV: string;
  RUNTIME_MODE: RuntimeMode;
  TIMEZONE: string;
  ATTENDANCE_ENABLED: string;
  EXPENSE_ENABLED: string;
  SHEETS_SYNC_ENABLED: string;
  /** Default off: do not reconstruct expense outbox work after source removal. */
  EXPENSE_OUTBOX_SOURCE_GUARD_ENABLED?: string;
  STABLE_PHASE1_ENABLED?: string;
  /** Default off. Each restores the pre-candidate behaviour when unset. */
  EXPENSE_SAVED_SYNC_NOTE_ENABLED?: string;
  EXPENSE_FORCE_RECONCILE_HOLD_ENABLED?: string;
  STABLE_REDRIVE_HOLD_ENABLED?: string;
  WORKBOOK_BATCH_FAIRNESS_ENABLED?: string;
  SYNC_ALERT_DURABLE_ENABLED?: string;
  /** ISO-8601 UTC instant; incidents opened earlier are never sent. Required with SYNC_ALERT_DURABLE_ENABLED. */
  SYNC_ALERT_DURABLE_SINCE?: string;
  /** Days to keep closed, handled incidents (7-3650, default 30). */
  SYNC_ALERT_INCIDENT_RETENTION_DAYS?: string;
  /** Default off: true restores automatic cancellation of a confirmed expense whose sheet write
   * definitely failed before dispatch. Unset holds the job for review instead (#296). */
  UNWRITTEN_EXPENSE_AUTO_CANCEL_ENABLED?: string;
  STABLE_SCOPED_REVIEW_ENABLED?: string;
  /** Default off: enables the read-only admin expense provider diagnostic route. */
  EXPENSE_PROVIDER_DIAGNOSTIC_ENABLED?: string;
  /** Experimental opt-in; requires the carrier template and migration 0026. */
  CONTINUOUS_PUBLICATION_ENABLED?: string;
  CONTINUOUS_EXPIRED_REVOKE_PHASE_ENABLED?: string;
  CONTINUOUS_CANCEL_FINANCIAL_FINGERPRINT_ENABLED?: string;
  CONTINUOUS_REVOKE_REVIEW_CLOSE_ENABLED?: string;
  CONTINUOUS_REVOKE_REVIEW_RUNNER_ENABLED?: string;
  CONTINUOUS_PROVIDER_CANARY_ENABLED?: string;
  /** Default off: exact synthetic preflight incident recovery only. */
  CANARY_UNWRITTEN_RECOVERY_ENABLED?: string;
  CONTINUOUS_UNDO_SERIALIZATION_ENABLED?: string;
  CONTINUOUS_PUBLICATION_SHEET?: string;
  CONTINUOUS_PUBLICATION_SHEET_ID?: string;
  CONTINUOUS_PUBLICATION_ROWS?: string;
  CONTINUOUS_DAILY_ENABLED?: string;
  /** Temporary, default-off exact DAILY settlement operator. */
  EXACT_DAILY_SETTLEMENT_ENABLED?: string;
  PRE_DISPATCH_DAILY_INCIDENT_SHA256?: string;
  NORMAL_NOTICE_429_RECOVERY_SHA256?: string;
  NORMAL_RAW_TIMEOUT_RECOVERY_SHA256?: string;
  NORMAL_RAW_PREFLIGHT_429_RECOVERY_SHA256?: string;
  NORMAL_EXPIRED_DETAIL_RECOVERY_SHA256?: string;
  NORMAL_DETAIL_PREFLIGHT_RECOVERY_SHA256?: string;
  NORMAL_COMPLETED_NOTICE_RECOVERY_SHA256?: string;
  /** Independently reviewed, incident-specific hash for the read-only historical PROBE. */
  EXACT_DAILY_HISTORICAL_RECEIPT_SHA256?: string;
  /** Separate approval pin for an exact historical DAILY settlement. */
  EXACT_DAILY_HISTORICAL_SETTLEMENT_SHA256?: string;
  HISTORICAL_SERIAL_ROOT_WORKER_VERSION?: string;
  /** Temporary pin for one release-schema serial job held before its RAW stage. */
  SERIAL_HELD_RAW_RECOVERY_SHA256?: string;
  PRE_CUTOVER_UNDO_RECOVERY_SHA256?: string;
  HISTORICAL_EXPENSE_RECOVERY_SHA256?: string;
  /** Separate, default-off approval pin for the Nov 21 historical RAW mirror. */
  ISSUE296_HISTORICAL_ANCHOR_RAW_SHA256?: string;
  CONTINUOUS_NORMAL_EXPENSE_RECOVERY_ENABLED?: string;
  /** Temporary, default-off one-item monthly report operator. */
  MONTHLY_REPORT_OPERATOR_ENABLED?: string;
  CONTINUOUS_NORMAL_QUEUE_PILOT_ENABLED?: string;
  ISSUE348_ROUND_READ_ENABLED?: string;
  ISSUE348_ROUND_CLOSE_ENABLED?: string;
  ISSUE348_ROUND_MIXED_CLOSE_ENABLED?: string;
  ISSUE348_ROUND_TYPED_STAGES_ENABLED?: string;
  ISSUE348_ROUND_OPEN_ENABLED?: string;
  ISSUE348_ROUND_ORIGIN_ENABLED?: string;
  ISSUE348_ROUND_B_RESERVATION_ENABLED?: string;
  ISSUE348_ROUND_B_DAILY_PROOF_ENABLED?: string;
  ISSUE348_ROUND_C_FINAL_NOTICE_ENABLED?: string;
  SERIAL_JOB_PROVENANCE_ENABLED?: string;
  SERIAL_SOURCE_PROVENANCE_ENABLED?: string;
  SERIAL_PILOT_HOLD_ENABLED?: string;
  SERIAL_ATTESTED_HANDOFF_ENABLED?: string;
  SERIAL_MOCK_CONTINUATION_ENABLED?: string;
  SERIAL_MOCK_FINAL_COMPLETION_ENABLED?: string;
  SERIAL_MOCK_CLASSIFICATION_ENABLED?: string;
  /** Optional private mapping of logical DAILY names to physical tab IDs and titles. */
  DAILY_TAB_MAPPING?: string;
  /** Independent opt-in pin for the reviewed 2027 formula revision. */
  DAILY_REPORT_2027?: string;
  CONTINUOUS_DAILY_SHEET?: string;
  CONTINUOUS_DAILY_SHEET_ID?: string;
  CONTINUOUS_RAW_SHEET?: string;
  CONTINUOUS_RAW_SHEET_ID?: string;
  CONTINUOUS_DETAIL_SHEET?: string;
  CONTINUOUS_DETAIL_SHEET_ID?: string;
  /** Default off; requires migration 0024. Captures verified expense-row preimages. */
  STABLE_CANCELLATION_PREIMAGE_ENABLED?: string;
  /** Optional, default-off durable one-workbook-operation recovery canary. */
  STABLE_RECOVERY_GATE_ENABLED?: string;
  /** Unwired, default-off positive-only reviewed expense notice closure. */
  CONTINUOUS_REVIEW_CLOSE_ENABLED?: string;
  CONTINUOUS_NORMAL_NOTICE_HANDOFF_ENABLED?: string;
  CONTINUOUS_NOTICE_DISPATCH_ENABLED?: string;
  CONTINUOUS_NOTICE_DEPLOYMENT_ID?: string;
  NOTICE_QUEUE?: Queue<{dispatchId:string}|{probeId:string}|{revokeReviewDispatchId:string}>;
  /** Opt-in D1-serialized pacing for Google Sheets projection operations. */
  STABLE_SHEETS_PACING_ENABLED?: string;
  STABLE_SHEETS_READ_BUDGET_PER_MINUTE?: string;
  R2_EVIDENCE_ENABLED: string;
  EVIDENCE_RETENTION_ENABLED: string;
  EVIDENCE_RETENTION_DAYS: string;
  EVIDENCE_SHORT_RETENTION_DAYS: string;
  EVIDENCE_RETENTION_BATCH_SIZE: string;
  LINE_LOADING_ENABLED: string;
  LINE_LOADING_SECONDS: string;
  LINE_OWNER_USER_ID: string;
  SHADOW_LINE_OUTPUT: string;
  WORKERS_AI_ENABLED: string;
  WORKERS_AI_MODEL: string;
  OPENAI_FALLBACK_ENABLED: string;
  OPENAI_MODEL: string;
  OPENAI_DAILY_FALLBACK_LIMIT: string;
  ATTENDANCE_STORE_LAT: string;
  ATTENDANCE_STORE_LNG: string;
  ATTENDANCE_ALLOWED_RADIUS_M: string;
  ATTENDANCE_MAX_PHOTO_AGE_MIN: string;
  ATTENDANCE_OVERLAY_MIN_CONFIDENCE: string;
  ATTENDANCE_CLOCK_MIN_CONFIDENCE: string;
  EXTERNAL_API_TIMEOUT_MS: string;
  VISION_TIMEOUT_MS: string;
  SHEET_STAFF_CONFIG: string;
  SHEET_ATTENDANCE_RAW: string;
  SHEET_DAILY_PAYROLL: string;
  SHEET_WEEKLY_PAYROLL: string;
  SHEET_WAGE_HISTORY: string;
  SHEET_SHIFT_SCHEDULE: string;
  SHEET_OT_REQUESTS: string;
  SHEET_EXPENSE_RAW: string;
  /** Private, append-only reporting mirror for owner withdrawals and returns. */
  SHEET_PERSONAL_USE_RAW?: string;
  SHEET_EXPENSE_DAILY: string;
  /** Private item-level purchase ledger.  `รายวัน` remains summary-only. */
  SHEET_PURCHASE_DETAILS?: string;
  SHEET_SYSTEM_LOG: string;
  LINE_CHANNEL_SECRET: string;
  LINE_CHANNEL_ACCESS_TOKEN: string;
  ADMIN_TOKEN: string;
  GOOGLE_SERVICE_ACCOUNT_EMAIL: string;
  GOOGLE_PRIVATE_KEY_BASE64: string;
  GOOGLE_SPREADSHEET_ID: string;
  OPENAI_API_KEY?: string;
}

export interface LineWebhookBody { destination?: string; events?: LineEvent[] }
export interface LineSource { type: string; userId?: string; groupId?: string; roomId?: string }
export interface LineMessage { id: string; type: string; text?: string; contentProvider?: { type: string } }
export interface LineEvent {
  type: string;
  timestamp: number;
  source: LineSource;
  replyToken?: string;
  webhookEventId?: string;
  deliveryContext?: { isRedelivery?: boolean };
  message?: LineMessage;
  postback?: { data: string; params?: { date?: string; datetime?: string; time?: string } };
}

export interface InboundJob { kind: "LINE_EVENT"; event: LineEvent; receivedAtIso: string; traceId: string }
export interface SheetsSyncJob { kind: "SHEETS_SYNC"; entityType: SheetEntityType; entityKey: string; entityVersion: number; traceId: string }
export interface StaffConfigSyncJob { kind: "STAFF_CONFIG_SYNC"; employeeId: string; version: number; traceId: string }
export type LineNotificationPurpose =
  | "ATTENDANCE_RESULT"
  | "ATTENDANCE_REJECTION"
  | "ATTENDANCE_SMOKE"
  | "EMPLOYEE_RESPONSE"
  | "EXPENSE_RESPONSE"
  | "OWNER_RESPONSE"
  | "SYNC_FAILURE";
export interface LineNotificationJob {
  kind: "LINE_NOTIFICATION";
  to: string;
  messages: unknown[];
  purpose: LineNotificationPurpose;
  retryKey: string;
  traceId: string;
}
/** A wake-up hint only; durable REVIEW/DLQ records remain the source. */
export interface SyncAlertSweepJob { kind: "SYNC_ALERT_SWEEP"; traceId: string }
export type QueueJob = InboundJob | SheetsSyncJob | LineNotificationJob | SyncAlertSweepJob;

export interface Employee {
  employeeId: string;
  staffName: string;
  lineUserId: string;
  scheduledIn: string;
  scheduledOut: string;
  dailyWageSatang: number;
  graceMin: number;
  lateDeductionSatang: number;
  earlyDeductionSatang: number;
  canSubmitExpense: boolean;
  status: "ACTIVE" | "INACTIVE";
}

export interface EmployeeImportInput {
  employeeId: string;
  staffName: string;
  lineUserId?: string;
  scheduledIn: string;
  scheduledOut: string;
  dailyWageBaht: number;
  wageEffectiveFrom?: string;
  graceMin: number;
  lateDeductionBaht: number;
  earlyDeductionBaht?: number;
  canSubmitExpense?: boolean;
  status: "ACTIVE" | "INACTIVE";
  role?: "OWNER" | "BRANCH_MANAGER" | "ASSISTANT_MANAGER" | "EMPLOYEE";
  branchId?: string;
}

export interface WageSnapshot {
  wageSourceId: string;
  dailyWageSatang: number;
  effectiveFrom: string;
  effectiveTo: string | null;
}

export interface FixedOtRequestInput {
  employeeId: string;
  workDate: string;
  reason: string;
  plannedStart?: string | null;
  plannedEnd?: string | null;
  fixedAmountBaht: number;
  note?: string;
}

export interface VisionResult {
  kind: ImageKind;
  hour: number | null;
  minute: number | null;
  month: number | null;
  day: number | null;
  weekday: string | null;
  confidence: number;
  clockFullyVisible: boolean | null;
  clockPresent: boolean | null;
  clockConfidence: number;
  overlayPresent: boolean;
  overlayTextWhite: boolean;
  photoDate: string | null;
  photoTime: string | null;
  latitude: number | null;
  longitude: number | null;
  locationText: string;
  overlayRawText: string;
  overlayConfidence: number;
  needsNewPhoto: boolean;
  note: string;
  provider: string;
  raw: unknown;
  document?: ExpenseDocument | null;
  /** Private allowlisted payment diagnostics; never the raw provider response. */
  purchaseEvidenceAttempts?: PurchaseVisionAttempt[];
}

export interface PurchaseVisionAttempt{
  model:string;
  promptVersion:string;
  rawFinalPaidAmountBaht:number|null;
  rawOrderTotalBaht:number|null;
  rawOrderTotalLabel:string;
  rawPaymentStatus:string;
  rawPaymentDate:string;
  rawPaymentDateLabel:string;
  rawPaymentDatePurpose:string;
  normalizedAmountBaht:number|null;
  normalizedPaymentDate:string;
  reasonCodes:string[];
}

export interface ExpenseDocumentItem {
  sellerKey: string;
  productCode: string;
  description: string;
  quantity: number | null;
  unit: string;
  unitPriceBaht: number | null;
  discountBaht: number | null;
  lineTotalBaht: number | null;
  vatBaht: number | null;
  confidence: number;
  needsReview: boolean;
}

export interface PurchaseDocument {
  documentType: "RECEIPT" | "TAX_INVOICE" | "RECEIPT_TAX_INVOICE" | "ONLINE_ORDER" | "DELIVERY_ORDER";
  vendor: string;
  legalVendorName: string;
  documentNumber: string;
  orderId: string;
  documentDate: string;
  paymentDate: string;
  /** Extraction evidence used by deterministic purchase-date normalization. */
  paymentDateFormat?: "YMD" | "DMY" | "UNKNOWN";
  paymentDatePurpose?: "PAYMENT" | "ORDER_PLACED" | "EXPECTED_DELIVERY" | "UNKNOWN";
  /** Printed date label; absent only on older extracted snapshots. */
  paymentDateLabel?: string;
  paymentTime: string;
  currency: string;
  subtotalBaht: number | null;
  shippingBaht: number | null;
  discountBaht: number | null;
  subsidyBaht: number | null;
  vatBaht: number | null;
  grossAmountBaht: number | null;
  finalPaidAmountBaht: number | null;
  /** Visible Online Order total and its printed label, before paid-evidence gating. */
  orderTotalBaht?: number | null;
  orderTotalLabel?: string;
  paymentStatus?: "PAID" | "PENDING" | "UNPAID" | "UNKNOWN";
  paymentMethod: string;
  sourceWalletCandidate: string;
  suggestedDescription: string;
  suggestedCategory: string;
  confidence: number;
  needsReview: boolean;
  reviewReasons: string[];
  items: ExpenseDocumentItem[];
}
export type ExpenseDocument = BankSlipDocument | PurchaseDocument;

export interface BankSlipDocument {
  documentType: "BANK_SLIP";
  channel: "BANK" | "G_WALLET";
  institution: string;
  transactionType: "TRANSFER" | "PAYMENT" | "WALLET_PAYMENT" | "TOPUP" | "UNKNOWN";
  transactionStatus: "SUCCESS" | "FAILED" | "PENDING" | "UNKNOWN";
  printedYear: string;
  paymentDate: string;
  paymentTime: string;
  referenceId: string;
  sender: string;
  senderAccountMasked: string;
  recipient: string;
  recipientAccountMasked: string;
  merchant: string;
  grossAmountBaht: number | null;
  discountAmountBaht: number | null;
  paidAmountBaht: number | null;
  currency: string;
  suggestedDescription: string;
  suggestedCategory: string;
  confidence: number;
  needsReview: boolean;
  note: string;
}

export interface AttendanceCommitRequest {
  traceId: string;
  webhookEventId: string;
  messageId: string;
  receivedAtIso: string;
  employee: Employee;
  reading: VisionResult;
  workDate: string;
  officialTime: string;
  lineTime: string;
  lineDiffMinutes: number;
  photoDateTime: string;
  gpsLat: number;
  gpsLng: number;
  distanceM: number;
  attendanceSource: "PHOTO_TIMESTAMP_GPS";
  clockEvidence: boolean;
  clockConfidence: number;
  overlayRawText: string;
  imageSha256: string;
  imageKey: string;
  validationCode: string;
  validationNote: string;
  validationReview: boolean;
}

export interface AttendanceCommitResult {
  eventId: string;
  punchType: PunchType;
  workDate: string;
  officialTime: string;
  status: "NORMAL" | "REVIEW" | "DUPLICATE" | "ALREADY_COMPLETE";
  lateMinutes: number;
  confirmedWageSatang: number;
  pendingWageSatang: number;
  validationCode: string;
  version: number;
  /** Monotonic version of the employee's weekly payroll aggregate. */
  weeklyVersion?: number;
}
