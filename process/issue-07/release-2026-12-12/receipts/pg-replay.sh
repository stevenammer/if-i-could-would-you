#!/bin/bash
set -euo pipefail
# Run from builder root, Docker on loopback, fresh local data only.
scratch=$(mktemp -d)
cp -r dev-server.mjs lib netlify test ops "$scratch"
ln -s "$PWD/node_modules" "$scratch/node_modules"
cd "$scratch"
export POSTGRES_PASSWORD=$(openssl rand -hex 20)
server=$(docker run --rm -d -p 127.0.0.1::5432 --tmpfs /var/lib/postgresql/data -e POSTGRES_PASSWORD postgres:16-alpine)
trap 'docker stop -t 1 "$server" >/dev/null' EXIT
export I7PORT=$(docker port "$server" 5432/tcp | cut -d: -f2)
for i in {1..30}; do if docker exec "$server" pg_isready -h 127.0.0.1 -U postgres >/dev/null; then break; fi; sleep 1; done
cat > pg-adapter.mjs <<'NODE'
import {urlSql} from './lib/db.mjs';
import {applyMigrations} from './lib/migrate.mjs';
import {randomBytes} from 'node:crypto';
export async function pgTest(){
 const base='postgresql://postgres:'+process.env.POSTGRES_PASSWORD+'@127.0.0.1:'+process.env.I7PORT+'/';
 const admin=await urlSql(base+'postgres');
 const name='scratch_'+randomBytes(6).toString('hex');
 await admin('CREATE DATABASE '+name); await admin.end();
 const sql=await urlSql(base+name,{max:16});
 await applyMigrations({exec:stmt=>sql(stmt)});
 return sql;
}
NODE
python3 - <<'PY'
from pathlib import Path
p=Path("dev-server.mjs")
s=p.read_text().replace('sql = pgliteSql(await memoryDatabase());', "sql = await (await import('./pg-adapter.mjs')).pgTest();").replace('await ctx.engine.close();', 'await ctx.engine.close(); await sql.end();')
p.write_text(s)
p=Path('test/adversarial-scenarios.test.mjs')
s=p.read_text().replace("const pg = new PGlite();\n  await applyMigrations(pg);\n  const sql = pgliteSql(pg);","const sql = await (await import('../pg-adapter.mjs')).pgTest(); const pg = {close:sql.end};")
assert 'new PGlite' not in s
p.write_text(s)
PY
node --test "$@" test/adversarial-scenarios.test.mjs
