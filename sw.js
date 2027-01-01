const C="sajilo-v1";
self.addEventListener("install",e=>{self.skipWaiting();e.waitUntil(caches.open(C).then(c=>c.addAll(["/","/logo.jpg","/settings.json"])))});
self.addEventListener("activate",e=>e.waitUntil(self.clients.claim()));
self.addEventListener("fetch",e=>{
  const r=e.request,u=new URL(r.url);
  if(r.method!=="GET"||u.pathname.startsWith("/api/")||u.search.includes("ping="))return;
  const img=r.destination==="image";
  if(!img&&u.origin!==location.origin)return;
  const key=img?r.url:u.origin+u.pathname;
  e.respondWith(caches.open(C).then(async c=>{
    const old=await c.match(key);
    const net=fetch(r).then(res=>{if(res.ok||res.type==="opaque")c.put(key,res.clone());return res});
    if(img&&old){net.catch(()=>{});return old}
    if(!old)return net;
    return Promise.race([net,new Promise(ok=>setTimeout(()=>ok(old),3000))]).catch(()=>old);
  }));
});
