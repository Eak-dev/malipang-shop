/** #440. Only this authenticated REPORTS manifest has a reviewed successor.
 * The digest commits to every sheet ID, coordinate and original formula hash.
 * Other installations continue to require their own unchanged manifest. */
export const reviewedReportsDigest = 'a17e9255e95127b0f6f10f7ffd5453839b8d917d8ba629e69be29d5884ed5dce';

const originalGate = 'OR($B$2="2026-11",$B$2="2026-12")';
const unifiedGate = 'OR($B$2="2026-11",$B$2="2026-12",LEFT($B$2,4)="2027")';
const month = 'IF(ISNUMBER($C$2),DATE(YEAR($C$2),MONTH($C$2),1),DATEVALUE($C$2&"-01"))';
const futureMonth = `=IF(AND(${month}>=DATE(2027,1,1),${month}>TODAY()),"",`;

/** Recover the input to the existing per-cell digest check. Never fall back
 * to the unmodified cell at an upgraded address, even for a full rollback. */
export function reportPreimage2027(cell: {sheetName:string; row:number; column:number}, formula:string):string {
 const {sheetName,row,column}=cell;
 if(sheetName==='34_OWNER_DAILY_CASH' && row>=46 && row<=76 && [2,3,4,6].includes(column)){
  // Both original arms and the suppression of the additional DAILY sum.
  const parts=formula.split(unifiedGate);
  if(parts.length!==4 || formula.includes(originalGate))throw Error('REPORT_HEALTH_FORMULA');
  return parts.join(originalGate);
 }
 if(sheetName==='04_OWNER_MONTH_CLOSE' && row===19 && column===2){
  if(!formula.startsWith(futureMonth) || !formula.endsWith(')'))throw Error('REPORT_HEALTH_FORMULA');
  return '='+formula.slice(futureMonth.length,-1);
 }
 return formula;
}
