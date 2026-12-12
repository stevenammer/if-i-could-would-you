import {readFileSync, mkdtempSync,appendFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import assert from 'node:assert/strict'
import {startServer,waitStatus} from '../pin/explainers/issue-7-builder/test/helpers.mjs'
const file='copy/CAMO_FINAL_IMPORT.txt',data=readFileSync(file)
const sha=p=>createHash('sha256').update(readFileSync(p)).digest('hex')
assert.equal(sha(file),'f38863d83cd706b44a21a26c5d0b3a9aecaa5c5a5db9a7988a38e24947ed2d6a')
const s=await startServer()
try{
assert(s.ctx.providers.fake)
for(const variant of ['old','fixed']){
 const dir=mkdtempSync(join(tmpdir(),'i7-zip-'))
 try{
 const zip='sync-receipts/'+variant+'/api.zip'
 console.log(variant,sha(zip))
 execFileSync('unzip',['-q',zip,'-d',dir])
 const entry=join(dir,'netlify/functions/api.mjs')
 appendFileSync(entry,'\nexport { createBuilderApp };\n')
 const {createBuilderApp}=await import(entry)
 const route=createBuilderApp(s.ctx)
 for(const mime of variant==='old'?['text/plain']:['text/plain','','application/octet-stream']){
 const c=s.client()
 await c.post('/api/session',{turnstileToken:'t',adult:true})
 const {data:{id}}=await c.post('/api/projects',{skin:'forum'})
 assert(id)
 const form=new FormData()
 form.append('file',new Blob([data],{type:mime}),'CAMO_FINAL_IMPORT.txt')
 form.append('stage','see')
 const r=await route(new Request(s.builderOrigin+'/api/projects/'+id+'/imports/file',{method:'POST',headers:{cookie:c.cookie},body:form}))
 const j=await r.json()
 console.log('multipart',mime||'blank',r.status,j.code||'-',j.keptBytes??0)
 if(variant==='old'){assert(r.status>=400);continue}
 assert.equal(r.status,201);assert(j.keptBytes>22000)
 await waitStatus(c,id)
 const {data:t}=await c.get('/api/projects/'+id+'/thread')
 console.log('attachment count',t.tally.count,'assessment',t.assessmentState.status,'context',t.contextManifest.included.some(e=>e.kind==='import_excerpt'))
 assert.equal(t.tally.count,1)
 assert.equal(t.assessmentState.status,'assessed')
 assert(t.entries.some(e=>e.kind==='attachment'&&e.stage==='see'))
 assert(t.contextManifest.included.some(e=>e.kind==='import_excerpt'))
 }
 }finally{rmSync(dir,{recursive:true,force:true})}
}
}finally{await s.close()}
