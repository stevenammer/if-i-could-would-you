#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/proofs"
lean --version
lake build
lake env lean -DwarningAsError=true Release.lean
{
  echo 'import Ledger'
  cat Release.lean | tail -n +2
  for ns in Ledger Release; do
    awk -v ns="$ns" '/^theorem /{print "#print axioms " ns "." $2}' "$ns.lean"
  done
} > Audit.generated.lean
lake env lean -DwarningAsError=true Audit.generated.lean > audit.generated.log
cat audit.generated.log
python3 - <<'PY'
import re,pathlib
s=pathlib.Path('audit.generated.log').read_text()
axioms=set(x for line in re.findall(r'depends on axioms:\s*\[([^\]]*)\]',s) for x in re.split(r',\s*',line))
n=sum(len(re.findall(r'^theorem ',pathlib.Path(f+'.lean').read_text(),re.M)) for f in ['Ledger','Release'])
assert s.count('depends on axioms:')+s.count('does not depend on any axioms') == n
assert axioms <= {'propext','Classical.choice','Quot.sound'}, axioms
print('Audited',n,'theorems. Dependencies:',sorted(axioms))
PY
