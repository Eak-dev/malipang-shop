import { paymentOptionForPair } from '../expense/document';
import type { Env } from '../types';
import { withProviderReadAuthority } from './approved-sheet-read';
import { insertContinuousDailyRowRequests } from './append-daily-template';
import { encodeAtomicDailyPayload } from './atomic-daily-template';
import { getSpreadsheetSheetProperties } from './client';
import { readContinuousReportHealth } from './continuous-report-health';
import { verifyDailyCarrierEvidence } from './daily-carrier-auth';
import { columnName, legacySourceWallet } from './daily-expense';
import { batchGetExactSheetValues } from './exact-range-read';
import type { GoogleOAuthLease } from './google-auth';
import { assertDailyInsertOpening, inspectLegacyDailyIds, planDailyInsertPlacement, verifiedInsertDailyPayment } from './insert-daily-writer';
import { verifyLegacyMonthCoverage } from './legacy-month-coverage';
import { verifyMixedDailyAccounting } from './mixed-daily-accounting';
import type { ReviewRequestBudget } from './review-request-budget';
import { stableNoticeStyleFingerprint } from './stable-edit-notice';
import { planStableExpenseProjections } from './stable-expense-projection-plan';
import type { StableExpenseSource } from './stable-expense-source';
import type { DailyWriteSnapshot } from './continuous-daily-write-evidence';

export type ScopedDailyPreimageScope = {
  claim_token:string; posting_month:string;
  origin_notice_identity:string; origin_notice_stamp:string; notice_style_digest:string;
  notice_sheet_id:number; notice_sheet_name:string; daily_sheet_id:number; daily_sheet_name:string;
  raw_sheet_id:number; raw_sheet_name:string; detail_sheet_id:number; detail_sheet_name:string;
};

export type ScopedDailyGrid={sheetId:number;sheetName:string;rowCount:number;columnCount:number;before:DailyWriteSnapshot};

export function planScopedDailyInsert(source:StableExpenseSource,scope:Pick<ScopedDailyPreimageScope,'posting_month'>,grid:ScopedDailyGrid,
  marker:string) {
  const {record}=planStableExpenseProjections(source);
  const date=/^(\d{4})-(\d{2})-(\d{2})$/.exec(record.transactionDate);
  if(!date||!paymentOptionForPair(record.paymentKey,record.sourceWallet)) return null;
  const expenseId=source.expense.expense_id;
  if(typeof expenseId!=='string') return null;
  const {sheetId,rowCount,columnCount,before}=grid;
  const payment=verifiedInsertDailyPayment(before.formula,record.paymentKey,Number(date[1]),Number(date[2]),Number(date[3]));
  if(String(payment.postingYear)+'-'+String(payment.postingMonth).padStart(2,'0')!==scope.posting_month) return null;
  const {row,blankTail}=planDailyInsertPlacement(before,{sheetId,rowCount,columnCount},expenseId);
  const payload=encodeAtomicDailyPayload({
    expenseId,postingYear:payment.postingYear,postingMonth:payment.postingMonth,postingDay:payment.postingDay,
    description:record.description.trim(),amountColumn:payment.amountColumn,amountSatang:Number(source.expense.amount_satang),
    category:record.category.trim(),wallet:legacySourceWallet(record.paymentKey,record.sourceWallet),operationMarker:marker,
  });
  const coordinates={sheetId,row,rowCount,columnCount};
  const requestBody=JSON.stringify({requests:insertContinuousDailyRowRequests(sheetId,row,rowCount,payload,undefined,blankTail)});
  return {coordinates,blankTail,payload,requestBody};
}

type ReadAuthority = {
  budget:ReviewRequestBudget; oauth:GoogleOAuthLease; authorizeRead:()=>Promise<boolean>;
  stable:()=>boolean; readSource:()=>Promise<StableExpenseSource|null>;
};

/** Exact formula/effective DAILY and legacy preimage. The current typed actor
 * supplies its own grant, original claim and source for every provider read. */
export function scopedDailyPreimageReader(env:Env,scope:ScopedDailyPreimageScope,source:StableExpenseSource,expense:string,
  itemIds:string[],authority:ReadAuthority,strictTabs=false) {
  const {budget,oauth,authorizeRead,readSource,stable}=authority;
  const date=/^(\d{4})-(\d{2})-(\d{2})$/.exec(String(source.expense.transaction_date));
  const paymentKey=String(source.expense.payment_key);
  if(!date||!paymentOptionForPair(paymentKey,String(source.expense.source_wallet))) throw Error('SCOPED_DAILY_PAYMENT');
  const policy = {kind:'continuous-expense',budget,oauthLease:oauth,authorizeOnceWithOAuthLease:true,authorizeRead,exactRanges:true} as const;
  const metadata = async () => {
    const tabs = [
      [scope.notice_sheet_id,scope.notice_sheet_name],[scope.daily_sheet_id,scope.daily_sheet_name],
      [scope.raw_sheet_id,scope.raw_sheet_name],[scope.detail_sheet_id,scope.detail_sheet_name],
    ] as const;
    const actual = await withProviderReadAuthority(env,policy,checked => getSpreadsheetSheetProperties(env,checked));
    const selected = tabs.map(([id,title]) => actual.find(tab => tab.sheetId===id && tab.title===title));
    if (selected.some(tab => !tab)||strictTabs&&tabs.some(([id,title])=>actual.filter(tab=>tab.sheetId===id||tab.title===title).length!==1))
      throw Error('SCOPED_DAILY_TAB_UNVERIFIED');
    return {tabs:selected.filter(tab=>tab!==undefined),legacy:selected[0]!,daily:selected[1]!};
  };
  return async (preparedHere:boolean) => {
    const {tabs,legacy,daily} = await metadata();
    const {sheetId,title:sheetName,rowCount,columnCount} = daily;
    if (rowCount<5 || rowCount>=5000 || columnCount<29 || columnCount>100 ||
        legacy.rowCount<6 || legacy.rowCount>5000 || legacy.columnCount<24 || legacy.columnCount>100) {
      throw Error('SCOPED_DAILY_GRID');
    }
    const ranges = [
      `'${sheetName.replaceAll("'","''")}'!A1:${columnName(columnCount)}${rowCount}`,
      `'รายวัน'!A1:X${legacy.rowCount}`,
    ];
    const [formula,legacyFormula] = await withProviderReadAuthority(env,policy,p => batchGetExactSheetValues(env,ranges,'FORMULA',p));
    const [effective,legacyEffective] = await withProviderReadAuthority(env,policy,p => batchGetExactSheetValues(env,ranges,'EFFECTIVE',p));
    if (!formula || !effective || !legacyFormula || !legacyEffective ||
        [legacyFormula,legacyEffective].some(values => values.length>legacy.rowCount || values.some(row => row.length>24))) {
      throw Error('SCOPED_DAILY_GRID_UNVERIFIED');
    }
    const before = {formula,effective};
    const payment = verifiedInsertDailyPayment(formula,paymentKey,Number(date[1]),Number(date[2]),Number(date[3]));
    const {postingYear:year,postingMonth:month} = payment;
    if (String(year)+'-'+String(month).padStart(2,'0')!==scope.posting_month) throw Error('SCOPED_DAILY_MONTH_DRIFT');
    const coverage = verifyLegacyMonthCoverage({
      formula:legacyFormula.map(row => row.slice(0,21)),effective:legacyEffective.map(row => row.slice(0,21)),
      rowCount:legacy.rowCount,columnCount:21,year,month,complete:true,
    });
    if (coverage.status!=='VERIFIED' ||
        !inspectLegacyDailyIds([legacyFormula.map(row => row.slice(23,24))],
          [legacyEffective.map(row => row.slice(23,24))],legacy.rowCount,expense)) {
      throw Error('SCOPED_DAILY_LEGACY_UNVERIFIED');
    }
    assertDailyInsertOpening(formula,year,month,{...coverage,year,month});
    const absent = preparedHere ? {entityId:expense,operationToken:scope.claim_token,absent:true as const} : undefined;
    if (!verifyMixedDailyAccounting(before,rowCount,columnCount,year,month,{...coverage,year,month}) ||
        !await verifyDailyCarrierEvidence(env,sheetName,sheetId,columnCount,formula,absent) ||
        await readContinuousReportHealth(env,{expenseId:expense,absent:true,absentFromViews:true,itemIds},undefined,policy)!=='OK' ||
        JSON.stringify((await metadata()).tabs)!==JSON.stringify(tabs)) {
      throw Error('SCOPED_DAILY_EVIDENCE_UNVERIFIED');
    }
    const freshSource = await readSource();
    if (freshSource?.digest!==source.digest || freshSource.revision!==source.revision ||
        freshSource.fingerprint!==source.fingerprint || !stable()) throw Error('SCOPED_DAILY_SOURCE_DRIFT');
    const style = await stableNoticeStyleFingerprint(env,scope.origin_notice_identity,'พักแก้ไฟล์',scope.origin_notice_stamp,
      budget,true,scope.notice_sheet_id,authorizeRead,oauth,strictTabs?
      tabs.map(tab=>({sheetId:tab.sheetId,title:tab.title,rows:tab.rowCount,columns:tab.columnCount,ledger:tab.sheetId===scope.raw_sheet_id||tab.sheetId===scope.detail_sheet_id})):
      undefined);
    if (style!==scope.notice_style_digest || !stable()) throw Error('SCOPED_DAILY_PAUSE_UNVERIFIED');
    return {grid:{sheetId,sheetName,rowCount,columnCount,before},legacy:{formula:legacyFormula,effective:legacyEffective},tabs};
  };
}
