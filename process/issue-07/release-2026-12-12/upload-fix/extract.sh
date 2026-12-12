set -euo pipefail
export IMPORT="$PWD/copy/CAMO_FINAL_IMPORT.txt" PDF="$PWD/generated-test-fixture.pdf"
for variant in old fixed; do
dir=$(mktemp -d)
unzip -q "sync-receipts/$variant/api.zip" -d "$dir"
(
cd "$dir"
printf "\nexport { extractFile };\n" >> netlify/functions/api.mjs
cat > probe.mjs <<'NODE'
import {extractFile} from './netlify/functions/api.mjs'
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const bytes=readFileSync(process.env.IMPORT)
assert.equal(createHash('sha256').update(bytes).digest('hex'),'f38863d83cd706b44a21a26c5d0b3a9aecaa5c5a5db9a7988a38e24947ed2d6a')
const log=[]
for(const [name, mime, file] of [['CAMO_FINAL_IMPORT.txt','text/plain',bytes],['text.txt','',bytes],['plan.md','text/markdown',Buffer.from('A minimal sample plan')],['check.pdf','application/pdf',readFileSync(process.env.PDF)]]){
const r=await extractFile({name,mime,bytes:file},undefined,{log:v=>log.push(v)})
console.log(process.argv[2],mime||'empty MIME',file.length,r.ok,r.code||'ok',r.text?.length||0,log.at(-1)?.event||'no error')
if(process.argv[2]==='old'){assert.equal(log.at(-1)?.event,'worker_not_found');break}
assert(r.ok&&r.text.length)
if(file===bytes){
const normalize=s=>s.replace(/\r\n/g,'\n').trim()
console.log('Complete normalized text match',normalize(r.text)===normalize(bytes.toString()))
assert.equal(normalize(r.text)===normalize(bytes.toString()),true)
}
}
NODE
env -i PATH="$PATH" LAMBDA_TASK_ROOT="$dir" IMPORT="$IMPORT" PDF="$PDF" node probe.mjs "$variant"
)
rm -r -- "$dir"
done
