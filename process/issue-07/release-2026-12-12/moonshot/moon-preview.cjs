const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const code=fs.readFileSync('final/explainers/issue-7-builder/public/app.mjs','utf8');
const fragment=code.slice(code.indexOf('function setGiftSrc(url)'),code.indexOf("giftFrame().addEventListener('load'"));
assert(fragment.length>150);
const now=Math.floor(Date.now()/1000);
const id='12345678-0000-0000-0000-000000000001';
function url(type='fast',sec=7200,key=id,origin='https://example.invalid'){
 const cap=(now+sec)+'.'+'x'.repeat(32);
 return origin+'/raw/'+key+(type==='fast'?('?cap='+cap):('/c/'+cap+'/'));
}
for(const type of ['fast','best']){
 for(const [name,from,to,keep] of [
  ['empty frame',null,url(type),false],['refreshed',url(type,7193),url(type),true],['new version',url(type),url(type,7200,id.replace(/1$/,'2')),false],
  ['changed host',url(type),url(type,7200,id,'https://other.invalid'),false],['changed mode',url(type),url(type==='fast'?'best':'fast'),false],
  ['near expiry',url(type,60),url(type),false],['expired',url(type,-5),url(type),false],['removed',url(type),null,false]
 ]){
  let current=from;
  const frame={getAttribute:()=>current,set src(s){current=s},removeAttribute(){current=null}};
  const context={giftFrame:()=>frame,giftLoads:1};
  vm.runInNewContext(fragment,context);
  context.setGiftSrc(to);
  assert.equal(current,keep?from:to);
  assert.equal(context.giftLoads,keep?1:0);
  console.log(type,name,'pass');
 }
}
