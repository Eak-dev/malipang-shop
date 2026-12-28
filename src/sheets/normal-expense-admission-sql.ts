// The caller supplies the same cutover (c) and expense (e) aliases. Workbook
// claim and predecessor checks belong to the specific queue or round writer.
export const normalExpensePreparedWorkbookSql=`
 EXISTS(SELECT 1 FROM continuous_canary_operator t WHERE t.spreadsheet_id=c.spreadsheet_id AND t.state='VERIFIED' AND t.expense_id<>e.expense_id)
 AND EXISTS(SELECT 1 FROM continuous_cutover_operator o WHERE o.spreadsheet_id=c.spreadsheet_id AND o.state='COMPLETE')`;

export const normalExpenseNoPriorWorkSql=`
 NOT EXISTS(SELECT 1 FROM stable_recovery_epochs r WHERE r.spreadsheet_id=c.spreadsheet_id
   AND r.target_type='EXPENSE' AND r.target_key=e.expense_id AND r.target_version=e.version)
 AND NOT EXISTS(SELECT 1 FROM failed_jobs f WHERE f.queue_name='malipang-jobs' AND f.job_key IN ('EXPENSE:'||e.expense_id||':1','EXPENSE:'||e.expense_id||':2'))
 AND NOT EXISTS(SELECT 1 FROM sync_jobs other WHERE other.entity_type='EXPENSE' AND other.entity_key=e.expense_id AND other.entity_version NOT IN (1,2))
 AND NOT EXISTS(SELECT 1 FROM stable_expense_cancellation_writes p WHERE p.entity_type='EXPENSE'
   AND (p.entity_id=e.expense_id OR substr(p.entity_id,1,length(e.expense_id)+1)=e.expense_id||'|'))`;

export const unwrittenExpenseSql=`
 NOT EXISTS(SELECT 1 FROM stable_projection_writes p WHERE p.entity_type='EXPENSE'
   AND (p.entity_id=e.expense_id OR substr(p.entity_id,1,length(e.expense_id)+1)=e.expense_id||'|'))
 AND NOT EXISTS(SELECT 1 FROM sheet_row_index i WHERE i.entity_key=e.expense_id OR substr(i.entity_key,1,length(e.expense_id)+1)=e.expense_id||'|')`;
