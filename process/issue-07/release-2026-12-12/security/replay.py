from pathlib import Path
import tempfile,subprocess,shutil,os,sys
src=Path(sys.argv[1]).resolve(); base=Path(__file__).resolve().parent
cases={
'all':None,
'K03':("ledger","if (existing.length) throw new CapRefused('duplicate');",""),
'K19':("jobs","proposalPlan === planText.trim() || ",""),
'K24':("stage-routes","used >= STAGE_LIMITS.discussTurns","used > STAGE_LIMITS.discussTurns"),
'K25':("stage-routes","if (activeDiscuss) {","if (false) {"),
'K53':("thread","entry = { ...entry, body: redactSecrets(entry.body) };",""),
'K58':("spec","!/^https:","!/^https?:"),
}
for key,mut in cases.items():
 with tempfile.TemporaryDirectory() as dest:
  d=Path(dest)
  for part in ['lib','test','netlify','public']:
   shutil.copytree(src/part,d/part)
  for filename in ['dev-server.mjs','package.json']: shutil.copy(src/filename,d/filename)
  (d/'node_modules').symlink_to((src/'node_modules').resolve())
  shutil.copy(base/'survivors.mjs', d)
  if mut:
   file,a,b=mut;p=d/'lib'/(file+'.mjs'); s=p.read_text();assert s.count(a)==1
   p.write_text(s.replace(a,b))
  r=subprocess.run(['node','survivors.mjs',key],cwd=d,capture_output=True,text=True,env={'PATH':os.environ['PATH'],'HOME':dest})
  print(key, 'baseline' if not mut else 'mutation', 'exit',r.returncode,r.stdout.strip(),r.stderr[:550],flush=True)
  if r.returncode and (not mut or key+' '+key not in r.stdout):sys.exit(2)
