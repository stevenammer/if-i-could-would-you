// Observe the loopback test connection lifetime without changing the upstream, app or assertions.
const dc=require('node:diagnostics_channel');
const ids=new WeakMap();let n=0;
for(const name of ['undici:client:sendHeaders','undici:request:error','undici:client:connected']){
 dc.channel(name).subscribe(({socket, error,request})=>{
  if(!String(request?.origin||'').includes('127.0.0.1')&&!socket?.remoteAddress?.includes('127.0.0.1'))return;
  if(socket&&!ids.has(socket)){
    ids.set(socket,++n); const id=n;
    socket.on('close',()=>console.log(Date.now(),'closed',id));
  }
  console.log(Date.now(),name,ids.get(socket),request?.path?.includes('chat/completions')?'test upstream':'other',error?.code,error?.cause?.code);
 })
}
