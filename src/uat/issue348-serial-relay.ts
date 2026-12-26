interface RelayEnv {
  ISSUE348_UAT_WORKER?:{fetch(request:Request):Promise<Response>};
}

const loopback=new Set(['127.0.0.1','localhost','[::1]']);

export default {
  async fetch(request:Request,{ISSUE348_UAT_WORKER:worker}:RelayEnv):Promise<Response>{
    const url=new URL(request.url);
    if(!loopback.has(url.hostname)||url.search||request.method!=='POST')return new Response(null,{status:404});
    if(!worker)return new Response(null,{status:503});
    try{
      const internal=new URL('https://malipang-issue348-serial-uat.invalid');
      internal.pathname=url.pathname;
      return await worker.fetch(new Request(internal,request));
    }catch{
      return Response.json({error:'UAT_RELAY_UNVERIFIED'},{status:502,headers:{'Cache-Control':'no-store'}});
    }
  },
};
