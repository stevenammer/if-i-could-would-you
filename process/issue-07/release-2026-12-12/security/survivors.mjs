// Run through replay.py, which creates one new disposable source tree per mutation.
import assert from 'node:assert/strict';
import { createBuilderApp } from './lib/app.mjs';
import { createContext } from './lib/context.mjs';
import { createLedger } from './lib/ledger.mjs';
import { memoryDatabase } from './lib/migrate.mjs';
import { pgliteSql } from './lib/db.mjs';
import { appendEntry } from './lib/thread.mjs';
import { httpsUrl } from './lib/spec.mjs';
import { PASS, SPEC } from './test/helpers.mjs';
import { runJob } from './lib/jobs.mjs';
const select = process.argv[2] || 'all';
const pg = await memoryDatabase(), sql = pgliteSql(pg);
const env = {PROVIDER:'fake', ENGINE:'fake', DATABASE:'pglite', TURNSTILE_SECRET:PASS, BUILDER_ORIGIN:'http://localhost', GIFT_ORIGIN:'http://localhost:8888', NOW:'2026-12-12T06:30:00Z'};
const ctx=createContext({env,sql,enqueue:()=>{}}), app=createBuilderApp(ctx);
let cookie='';
async function send(method,path,data) {
 const r=await app(new Request(env.BUILDER_ORIGIN+'/api/'+path,{method,headers:{cookie,'content-type':'application/json'},body:JSON.stringify(data)}));
 if(r.headers.get('set-cookie')) cookie=r.headers.get('set-cookie').split(';')[0];
 assert.ok(r.ok, path+' '+r.status); return {status:r.status,...await r.json()};
}
async function project(){
 cookie=''; await send('POST','session',{turnstileToken:'t',adult:true});
 const {id}=await send('POST','projects',{skin:'forum'});
 await send('PUT','projects/'+id+'/see',{answers:['Maya','birthday','gift']});
 await send('PUT','projects/'+id+'/spec',{spec:SPEC});
 return id;
}
async function test(k,fn) {
 if(select!==k && select!=='all')return;
 try{await fn();console.log(k,'PASS')}catch(e){console.log(k,e.message.slice(0,200));process.exitCode=1}
}
const comment=id=>send('POST','projects/'+id+'/thread/comment',{stage:'build',message:'Add a blue star.'});
await test('K03',async()=>{
 const ledger=createLedger(sql,{caps:{person:1000}});
 const r={key:'one',micros:900,visitorId:'dup',netHash:'net'};
 assert.ok((await ledger.reserve(r)).ok);
 const response=await ledger.reserve(r);
 assert.equal((await ledger.totals()).totalReservedMicros,900);
 assert.equal(response.reason,'duplicate','K03 duplicate must retain its identity even at cap');
});
await test('K19',async()=>{
 const id=await project();
 const plan='Build plan: Birthday Reveal\n- Add a star.';
 await appendEntry(sql,{projectId:id,stage:'build',kind:'revision',author:'ai',body:plan,meta:{buildPlan:true}});
 let grounded=false;
 ctx.providers.vertex.call=async(req)=>{
   grounded=req.discuss.planText===plan;
   return {kind:'ok',json:{reply:'Done',intent:'change',proposalPlan:' '+plan+' '},usage:{promptTokenCount:2,candidatesTokenCount:1}};
 };
 const r=await comment(id); assert.equal(r.status,202);
 await runJob(ctx,r.jobId);
 assert.ok(grounded);
 const [job]=await sql('SELECT status,result_json FROM jobs WHERE id=$1',[r.jobId]);
 assert.equal(job.status,'done');assert.equal(job.result_json.intent,'change');
 const plans=await sql("SELECT id FROM thread_entries WHERE project_id=$1 AND meta->>'proposedPlan'='true'",[id]);
 assert.equal(plans.length,0,'K19 unchanged grounded plan cannot create a proposal');
});
for(const [k,n,status,reason] of [['K24',20,'done',/discussion limit/],['K25',1,'running',/still answering/]]) await test(k,async()=>{
 const id=await project();
 await sql("INSERT INTO jobs (id,project_id,visitor_id,kind,status,idempotency_key,created_at,stage) SELECT gen_random_uuid(),p.id,p.visitor_id,'discuss',$2,p.id::text||':'||i::text,now(),'send' FROM projects p CROSS JOIN generate_series(1,$3::int) i WHERE p.id=$1",[id,status,n]);
 const r=await comment(id);
 assert.ok(r.queued && r.entry.id);
 assert.equal(r.status,201,k+' discussion must queue without creating another job');
 assert.match(r.note,reason);
 assert.equal((await sql('SELECT count(*)::int AS n FROM jobs WHERE project_id=$1',[id]))[0].n,n);
});
await test('K53',async()=>{
 const id=await project();
 const {entry}=await appendEntry(sql,{projectId:id,stage:'spend',author:'you',kind:'comment',body:'password is syntheticExampleOnly'});
 assert.ok(!entry.body.includes('syntheticExampleOnly'));
 const [row]=await sql('SELECT body FROM thread_entries WHERE id=$1',[entry.id]);
 assert.ok(!row.body.includes('syntheticExampleOnly'),'K53 storage must also redact');
});
await test('K58',async()=>{
 for (const s of ['http://example.test','HTTP://example.org','http://','http://example.test/path?https://','https://','http://x.test:9000']) assert.equal(httpsUrl(s),false);
 assert.ok(httpsUrl('https://example.test'));
});
await ctx.engine.close();await pg.close();
