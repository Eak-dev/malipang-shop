export const pilotUuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const prefixedUuid=/^sync_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function isPilotJobId(value:unknown,round:boolean):value is string{
 return typeof value==='string'&&(pilotUuid.test(value)||!round&&prefixedUuid.test(value));
}
