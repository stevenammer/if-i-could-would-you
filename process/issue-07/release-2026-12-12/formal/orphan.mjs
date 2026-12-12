import assert from 'node:assert/strict';
import { memoryDatabase } from './lib/migrate.mjs';
import { pgliteSql } from './lib/db.mjs';
import { createLedger } from './lib/ledger.mjs';
const pg=await memoryDatabase();
try {
  const sql=pgliteSql(pg);
  let t=Date.parse('2026-12-08T04:50:00Z');
  const ledger=createLedger(sql,{now:()=>new Date(t)});
  for(const [key,payer,micros] of [['r','reader',600],['s','site',200],['p','reader',100],['u','reader',10]]) {
    assert.ok((await ledger.reserve({key,payer,micros,visitorId:'x',netHash:'n'})).ok);
    if(key!=='u') assert.ok(await ledger.markStarted(key));
  }
  t+=1800000;
  assert.equal(await ledger.settleOrphans(),0);
  assert.ok((await ledger.settle('p',30)).ok);
  t+=1;
  assert.equal(await ledger.settleOrphans(),2);
  assert.equal(await ledger.settleOrphans(),0);
  assert.equal((await ledger.settle('r',50)).ok,false);
  assert.equal((await ledger.reservation('u')).state,'reserved');
  assert.equal((await ledger.totals()).totalSettledMicros,830);
  assert.equal((await ledger.totals()).totalReservedMicros,10);
  assert.equal((await ledger.totals()).days[0].day,'2026-12-07');
  assert.equal(Number((await sql('select settled_micros from ledger_people'))[0].settled_micros),630);
  console.log('PASS strict 30-minute boundary; +1ms sweep; reader/site; cross-ET-day; ordinary settlement before sweep; duplicate sweep; late-settle refusal; unstarted untouched.');
} finally { await pg.close() }
