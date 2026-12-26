// The CLI uses D1 HTTP for evidence reads only. Each grant rechecks the
// complete evidence in its own guarded INSERT, including the previous grant.
export function roundEvidenceDb(ctx){
  if(typeof ctx.DB?.batch==='function')return ctx.DB;
  const prepare=sql=>{
    const bind=(...args)=>({
      first:async()=>{
        const rows=await ctx.d1(sql,args);
        if(rows.length>1)throw Error('ISSUE348_EVIDENCE_AMBIGUOUS');
        return rows[0]??null;
      },
      all:async()=>({success:true,results:await ctx.d1(sql,args)}),
    });
    return {...bind(),bind};
  };
  return {prepare,batch:queries=>Promise.all(queries.map(query=>query.all()))};
}
