from pathlib import Path as P
from subprocess import check_output
import re
target=P('receipts/final-target').read_text().strip()
assert target=='1c6cbbf7a9e7529e71b76c034d091e747c39bf18'
def git(*args):
 return check_output(['git','-C','ship',*args])
assert git('rev-parse','HEAD').decode().strip()==target and git('status','--porcelain')==b''
for orig,new,name in [('fe2f19b','54cd6fc','regenerated'),('54cd6fc',target,'repairs'),('fe2f19b',target,'complete-release')]:
 assert git('diff','--binary',orig,new)==P('receipts',name+'.patch').read_bytes()
assert P('source/reader-thread.patch').read_bytes()==P('receipts/regenerated.patch').read_bytes()
def read(name):return P('receipts',name+'.log').read_text()
# Reconcile only the diagnosed loopback reset, and require an unchanged rerun
# of that whole file as well as the controlled and observed connection receipts.
tap=read('ship-suite')
case='ctx.upstream passed in also wins over PROVIDER=fake'
assert '# tests 933\n' in tap and '# cancelled 0\n# skipped 0\n# todo 0' in tap
if '# pass 933\n# fail 0\n' in tap:
 print('All integrated tests passed')
else:
 assert re.findall(r'^not ok .*',tap,re.M)==['not ok 404 - '+case]
 assert '# pass 932\n# fail 1\n' in tap and '502 !== 200' in tap
 assert 'test upstream ECONNRESET' in read('gateway-observation')
 assert 'ok 4 - '+case in read('gateway-standalone')
 assert 'ok 4 - '+case in read('gateway-keepalive')
 print('933 integrated, 932 passed, 1 mock connection reset. Entire upstream suite required again.')
for name,count in [('gateway-standalone',4),('gateway-keepalive',4),('images-release',6),('pg-release',16)]:
 s=read(name)
 assert f'# pass {count}\n# fail 0\n# cancelled 0\n# skipped 0' in s,name
 print(name,count,'pass')
assert 'Audited 48 theorems.' in read('proofs-release') and '300 random traces' in read('ship-suite')
assert read('replay-release').count('mutation exit 1')==5 and 'K58 mutation exit 0' in read('replay-release')
for name,marker in [('stages-ship','all stages runs ok'),('adaptive','all adaptive runs ok'),('visual','visual journey ok'),('learn','learn e2e: ok'),('chameleon','chameleon journey ok')]:
 assert marker in read(name),name
expected={'chromium forum +fix/revert','firefox forum +fix/revert','chromium terminal','firefox terminal','chromium forum Best','chromium terminal Best','firefox forum Best'}
if 'FAILED' not in read('smoke-ship'):
 assert set(re.findall(r'^(.*): ok$',read('smoke-ship'),re.M))==expected
else:
 assert re.findall(r'^(.*): FAILED',read('smoke-ship'),re.M)==['firefox forum Best']
 assert 'locator.check: Clicking the checkbox did not change its state' in read('smoke-ship')
 assert 'firefox forum Best: ok' in read('smoke-ff-best')
 assert set(re.findall(r'^(.*): ok$',read('smoke-ship')+'\n'+read('smoke-ff-best'),re.M))==expected
 print('7 browser cases passed across two invocations, Firefox Best repeated after initial age control click failure')
assert read('preview-logic').count('pass')==16
assert set(git('diff','--name-only','cbd5bed',target).decode().splitlines())=={'explainers/issue-7-builder/lib/engine/gateway.mjs','explainers/issue-7-builder/test/api.test.mjs','explainers/issue-7-builder/public/app.mjs','explainers/issue-7-builder/e2e/smoke.mjs'}
assert all(x in read('crosschecks-release') for x in ['stale fix project/fix 409','calls: 30','paid: 203556'])
print('Release gate verified',target)
