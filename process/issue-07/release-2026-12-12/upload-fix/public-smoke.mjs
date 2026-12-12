import {chromium} from '../ship/explainers/issue-7-builder/node_modules/playwright/index.mjs';
import assert from 'node:assert/strict';
import {mkdirSync} from 'node:fs';
const builder='https://if-i-could-issue-7.netlify.app', gifts='https://if-i-could-gifts.netlify.app';
const browser=await chromium.launch();
const dir='sync-receipts/live';
mkdirSync(dir,{recursive:true});
try{
for(const width of [390,1280]){
 const context=await browser.newContext({viewport:{width,height:width===390?844:900},hasTouch:width===390,isMobile:width===390});
 const page=await context.newPage();
 const errors=[];
 page.on('pageerror',e=>errors.push(e.name));
 page.on('console',m=>{if(m.type()==='error')errors.push(m.type()+' '+m.text().replace(/https?:\/\/\S+/g,'[url]').slice(0,130))});
 const goto=async (base,path,shot)=>{
  const r=await page.goto(base+path,{waitUntil:'load',timeout:45000});
  assert.equal(r.status(),200);
  await page.locator('body').waitFor({state:'visible'});
  if(path.startsWith('/?')){await page.locator('#disclosures').waitFor({state:'visible'});assert(!await page.locator('#agree').isChecked());assert.equal(await page.locator('input[name=adult]:checked').count(),0)}
  if(path==='/play/sample'){
   const frame=page.frameLocator('iframe[data-gift]');
   const button=frame.locator('#reveal');
   await button.waitFor();
   assert((await page.locator('iframe[data-gift]').getAttribute('src')).startsWith(gifts+'/raw/'));
   assert(!await frame.locator('#surprise').isVisible());
   await (width===390?button.tap():button.click());
   await frame.locator('#surprise').waitFor({state:'visible'});
  }
  const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
  console.log(width,base,path,r.status(),shot,'overflow',overflow,'errors',errors.length);
  await page.screenshot({path:dir+'/'+width+'-'+shot+'.png'});
  assert(overflow<=1);
 };
 await goto(builder,'/','landing');
 await goto(builder,'/?start=see&new=1','disclosures');
 await goto(builder,'/builds/','builds');
 await goto(builder,'/learn/','learn');
 await goto(builder,'/play/sample','preview');
 await goto(gifts,'/play/sample','recipient');
 await context.close();
 console.log('Page and console errors',JSON.stringify(errors));assert.deepEqual(errors.filter(e=>e!=="error Unrecognized Content-Security-Policy directive 'webrtc'."),[]);
}
}finally{await browser.close()}
