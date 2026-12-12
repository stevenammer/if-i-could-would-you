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
import { createGateway } from './lib/engine/gateway.mjs';
import { bedrockProvider } from './lib/providers/bedrock.mjs';
import { readFileSync } from 'node:fs';
const product=readFileSync(new URL('./public/app.mjs',import.meta.url),'utf8');
console.log('approval calls with spec binding:',product.split('\n').filter(l=>l.includes('/approve`')).map(l=>/expectedSpecHash|expectedSpecRev/.test(l)));
const id=await project();
const slug='projects/'+id;
const view=await send('GET',slug);
const edited=await send('PUT',slug+'/spec',{spec:{...SPEC,title:'Other tab changed the plan'}});
assert.notEqual(edited.specHash,view.specHash);
await assert.rejects(send('POST',slug+'/approve',{tier:'fast',operation:'build',budgetMicros:400000,expectedSpecHash:view.specHash}),/409/);
console.log('stale hash supplied: rejected 409');
const a=await send('POST',slug+'/approve',{tier:'fast',operation:'build',budgetMicros:400000});
const b=await send('POST',slug+'/build',{tier:'fast',turnstileToken:'test',approvalId:a.approvalId,specHash:a.specHash});
console.log('hash omitted:',a.status,'job:',b.status,'approved plan matches reviewed?',a.specHash===view.specHash,'matches edited?',a.specHash===edited.specHash);
await runJob(ctx,b.jobId);
const origin=await send('GET',slug);
assert.equal(origin.currentVersion,1);
const first=await send('POST',slug+'/approve',{tier:'fast',operation:'fix',expectedSpecHash:edited.specHash});
const second=await send('POST',slug+'/approve',{tier:'fast',operation:'fix',expectedSpecHash:edited.specHash});
const fix=(a)=>send('POST',slug+'/fix',{tier:'fast',turnstileToken:'test',approvalId:a.approvalId,tapped:'star',expected:'star',got:'blue'});
const run=await fix(first);await runJob(ctx,run.jobId);
assert.equal((await send('GET',slug)).currentVersion,2);
try {
 const old=await fix(second);
 const [bound]=await sql("SELECT a.source_version AS approved, j.input_json->'sourceVersion' AS target FROM approvals a JOIN jobs j ON j.approval_id=a.id WHERE j.id=$1",[old.jobId]);
 console.log('stale fix',old.status,'approved source',bound.approved,'actual source',bound.target);
} catch(e){ console.log('stale fix',e.message.replace(/projects\/[a-f0-9-]+/,'project')); }
const gw=createGateway(ctx);
const rid='cap-test';
await sql("INSERT INTO engine_runs (run_id,state,max_micros,calls,created_at,updated_at) VALUES ($1,'running',1000000,29,now(),now())",[rid]);
const invoke=()=>gw.fetch(new Request('http://localhost/v1/chat/completions',{method:'POST',headers:{'x-run-id':rid,authorization:'Bearer '+rid},body:JSON.stringify({messages:[{role:'user',content:'testing'}],max_tokens:4})}));
const results=await Promise.all([invoke(),invoke()]);
console.log('parallel attempts at 29/30',results.map(r=>r.status),(await sql('SELECT calls,state FROM engine_runs WHERE run_id=$1',[rid]))[0]);
await assert.rejects(bedrockProvider({env:{}}).call({}),e=>e.sent===false&&e.status===403);
console.log('Bedrock missing credentials refuses before send');
import { ProviderError } from './lib/providers/errors.mjs';
for(const supplied of [false,true]){
 const p='projects/'+await project();
 const x=await send('POST',p+'/approve',{tier:'fast',operation:'build',budgetMicros:400000});
 const y=await send('POST',p+'/build',{tier:'fast',turnstileToken:'test',approvalId:x.approvalId,specHash:x.specHash});
 await runJob(ctx,y.jobId);
 const f=await send('POST',p+'/approve',{tier:'fast',operation:'fix',...(supplied?{budgetMicros:294912}:{})});
 const z=await send('POST',p+'/fix',{tier:'fast',turnstileToken:'test',approvalId:f.approvalId,tapped:'star',expected:'star',got:'blue'});
 const original=ctx.providers.vertex.call;
 ctx.providers.vertex.call=async()=>{throw new ProviderError(503,'overloaded')};
 await runJob(ctx,z.jobId);ctx.providers.vertex.call=original;
 const [amount]=await sql("SELECT COUNT(*)::int AS calls,SUM(actual_micros)::int AS paid FROM reservations WHERE job_id=$1 AND payer='reader'",[z.jobId]);
 console.log('Fast fix 503 supplied budget?',supplied,'approval budget',f.budgetMicros,amount);
}
await ctx.engine.close();await pg.close();
