const fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path');
const root=path.resolve(__dirname,'../final/explainers/issue-7-builder');
const {PGlite}=require(require.resolve('@electric-sql/pglite',{paths:[root]}));
const dir=root+'/netlify/database/migrations';
const role=fs.readFileSync(root+'/ops/oracle/i7_worker_role.sql','utf8').replace(":'i7_worker_password'","'dummy-input-never-used'");
(async()=>{const db=new PGlite();try{
 const mig=fs.readdirSync(dir).filter(f=>f.endsWith('.sql')).sort();
 for(const file of mig.slice(0,8))await db.exec(fs.readFileSync(dir+'/'+file,'utf8'));
 await db.exec('CREATE ROLE i7_worker NOLOGIN; GRANT SELECT ON projects TO i7_worker');
 async function check(priv,t,expected){
   let res=await db.query("SELECT has_table_privilege('i7_worker',$1,$2) AS ok",[t,priv]);assert.equal(res.rows[0].ok,expected);
 }
 await db.exec('BEGIN');
 await assert.rejects(db.exec(role),e=>e.code==='42P01');
 await db.exec('ROLLBACK');await check('SELECT','projects',true);await check('UPDATE','jobs',false);
 console.log('PASS role transaction before 0009 fails on missing table and rolls back');
 for(const file of mig.slice(8)) {
   const sql=fs.readFileSync(dir+'/'+file,'utf8');
   await db.exec('BEGIN');await db.exec(sql);await db.exec('ROLLBACK');
   await db.exec(sql);console.log('PASS apply after simulated interrupted transaction',file);
 }
 await db.exec('BEGIN');await db.exec(role);await db.exec('COMMIT');
 await db.exec('BEGIN');await db.exec(role);await db.exec('COMMIT');
 for(const [p,t,b] of [['SELECT','thread_entries',true],['INSERT','thread_entries',true],['UPDATE','thread_entries',false],['DELETE','thread_entries',false],['SELECT','imports',false],['SELECT','spec_revisions',false],['SELECT','shares',false],['UPDATE','jobs',true],['UPDATE','projects',false]])await check(p,t,b);
 console.log('PASS role SQL applied twice including test LOGIN, 9 grant assertions');
 await db.exec('BEGIN');await assert.rejects(db.exec(fs.readFileSync(dir+'/'+mig[8],'utf8')),e=>e.code==='42P07');await db.exec('ROLLBACK');
 console.log('PASS reapplying 0009 rejected as expected');
}finally{await db.close()}})().catch(e=>{console.error(e.message,e.code);process.exitCode=1})
