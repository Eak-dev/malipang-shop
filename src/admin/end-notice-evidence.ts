import {stableSourceIntegrity} from '../sheets/stable-source-cutover';
import {continuousAdmissionIntegrity,continuousDailyCutoverIntegrity,continuousReportCutoverIntegrity} from '../sheets/continuous-daily-cutover';
import type {NormalDailyEvidence} from './normal-raw-timeout-evidence';

export type EndNoticeEvidence=NormalDailyEvidence & {
 notice_identity:string;notice_stamp:string;reviewed_at:string;created_at:string;alert:number;
};
const competing=['continuous_review_notice_close','continuous_notice_status_attempts','continuous_final_notice_cleanup',
 'continuous_normal_notice_handoffs','continuous_notice_dispatches','continuous_cutover_notice_release',
 'continuous_views_incident_recovery','canary_unwritten_recovery','canary_completed_recovery','scoped_hold_incident_recovery',
 'stable_recovery_operations'].map(table=>'NOT EXISTS(SELECT 1 FROM '+table+' n WHERE n.operation_token=c.operation_token)').join(' AND ');

// The stable identity excludes the global source revision. Recheck revision separately in the release transaction.
export const endNoticeSql=`SELECT c.spreadsheet_id book,c.operation_token claim,c.notice_stamp,c.notice_identity,
 c.updated_at reviewed_at,c.created_at,j.job_id,j.trace_id,j.entity_key entity_id,j.entity_version version,
 r.revision,p.sheet_id,p.sheet_name,p.source_digest,p.operation_token,i.preimage_width width,a.incident_id alert,
 json_array(c.spreadsheet_id,c.operation_token,c.notice_stamp,c.notice_identity,c.created_at,c.updated_at,
   j.job_id,j.trace_id,j.entity_key,j.entity_version,j.updated_at,s.updated_at,p.sheet_id,p.sheet_name,p.source_digest,
   p.updated_at,m.marker,i.preimage_width,i.preimage_digest,e.before_digest,e.payload_digest,e.target_row,
   pace.last_admission_ms,pace.total_admissions,a.incident_id,a.opened_at) identity
 FROM stable_workbook_claims c
 JOIN continuous_daily_cutovers cut ON cut.spreadsheet_id=c.spreadsheet_id AND cut.state='ACTIVE'
 JOIN stable_sheet_pacing pace ON pace.spreadsheet_id=c.spreadsheet_id
 JOIN sync_alert_incidents a ON a.kind='WORKBOOK' AND a.source_id=CAST(c.rowid AS TEXT)
   AND a.category='WORKBOOK_REVIEW' AND a.state='OPEN'
 JOIN stable_projection_writes p ON p.spreadsheet_id=c.spreadsheet_id AND p.operation_token=c.operation_token
   AND p.entity_type='EXPENSE' AND p.projection='DAILY' AND p.state='VERIFIED' AND p.source_version=1
   AND p.sheet_id=cut.continuous_sheet_id AND p.sheet_name=cut.continuous_sheet_name
 JOIN continuous_daily_write_evidence e ON e.spreadsheet_id=p.spreadsheet_id AND e.operation_token=c.operation_token
   AND e.entity_id=p.entity_id AND e.source_digest=p.source_digest AND e.source_version=p.source_version
   AND e.sheet_id=p.sheet_id AND e.sheet_name=p.sheet_name
 JOIN atomic_daily_marker_reservations m ON m.spreadsheet_id=p.spreadsheet_id AND m.entity_id=p.entity_id
   AND m.sheet_id=p.sheet_id AND m.source_version=p.source_version AND m.operation_token=c.operation_token
   AND m.marker=e.marker AND m.marker GLOB 'INSERT_*'
 JOIN stable_expense_projection_preimages i ON i.spreadsheet_id=p.spreadsheet_id AND i.entity_type=p.entity_type
   AND i.entity_id=p.entity_id AND i.projection=p.projection AND i.sheet_id=p.sheet_id AND i.sheet_name=p.sheet_name
   AND i.source_version=p.source_version AND i.source_digest=p.source_digest AND i.preimage_width=e.before_columns
 JOIN sync_jobs j ON j.entity_type=p.entity_type AND j.entity_key=p.entity_id AND j.entity_version=p.source_version
   AND j.status='PENDING' AND j.last_error='STABLE_STAGE_CONTINUE' AND j.attempt_count=1
   AND j.next_attempt_at IS NULL AND j.lease_token IS NULL AND j.lease_until IS NULL
   AND julianday(j.updated_at) BETWEEN julianday(c.created_at) AND julianday(c.updated_at)
 JOIN expense_events s ON s.expense_id=j.entity_key AND s.version=j.entity_version AND s.status='CONFIRMED'
 JOIN continuous_daily_post_cutover_expenses post ON post.spreadsheet_id=c.spreadsheet_id AND post.expense_id=s.expense_id
 JOIN stable_source_revision r ON r.singleton=1
 WHERE c.spreadsheet_id=? AND c.state='REVIEW' AND c.phase='END_NOTICE' AND c.review_reason='STABLE_NOTICE_READ:HTTP_429'
 AND c.notice_stamp IS NOT NULL AND c.notice_identity IS NOT NULL AND i.preimage_width BETWEEN 29 AND 100
 AND julianday(c.updated_at)<julianday('now','-20 minutes')
 AND pace.last_admission_ms BETWEEN (strftime('%s',c.created_at)-1)*1000 AND (strftime('%s',c.updated_at)+1)*1000
 AND (SELECT count(*) FROM stable_workbook_claims)=1
 AND ${stableSourceIntegrity} AND ${continuousDailyCutoverIntegrity} AND ${continuousReportCutoverIntegrity} AND ${continuousAdmissionIntegrity}
 AND EXISTS(SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='sync_alert_claim_release')
 AND EXISTS(SELECT 1 FROM sync_jobs WHERE status='REVIEW')
 AND NOT EXISTS(SELECT 1 FROM sync_jobs x WHERE x.status='PROCESSING' OR
   (x.entity_type='EXPENSE' AND x.entity_key=j.entity_key AND x.entity_version<>j.entity_version))
 AND NOT EXISTS(SELECT 1 FROM staff_config_sync_outbox WHERE status='PROCESSING')
 AND NOT EXISTS(SELECT 1 FROM monthly_report_intents WHERE state IN ('IN_FLIGHT','RECEIPT_IN_FLIGHT','REVIEW'))
 AND NOT EXISTS(SELECT 1 FROM stable_recovery_epochs WHERE state IN ('ARMED','REVIEW'))
 AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.status='OPEN' AND (f.trace_id=j.trace_id OR f.job_key='EXPENSE:'||j.entity_key||':1'))
 AND NOT EXISTS(SELECT 1 FROM sheet_row_index x WHERE x.entity_key=j.entity_key OR instr(x.entity_key,j.entity_key||'|')=1)
 AND NOT EXISTS(SELECT 1 FROM stable_projection_writes x WHERE x.state<>'VERIFIED' OR
   (x.operation_token=c.operation_token AND x.rowid<>p.rowid) OR
   (x.entity_type='EXPENSE' AND (x.entity_id=j.entity_key OR instr(x.entity_id,j.entity_key||'|')=1) AND x.rowid<>p.rowid))
 AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes x WHERE x.state<>'VERIFIED' OR
   x.entity_id=j.entity_key OR instr(x.entity_id,j.entity_key||'|')=1)
 AND NOT EXISTS(SELECT 1 FROM continuous_ledger_write_evidence x WHERE x.entity_id=j.entity_key OR instr(x.entity_id,j.entity_key||'|')=1)
 AND ${competing}`;
