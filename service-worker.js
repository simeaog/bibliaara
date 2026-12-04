/* Bíblia ARA RC66-02: cache progressivo e download integral opcional. */
const CACHE_NAME='biblia-ara-v19-rc66-02-mesa-estudo-v4-ui-fixa';
const CORE=['./index.html','./css/leitor.css','./js/bootstrap.js','./js/leitor.js','./js/estudo.js','./manifest.webmanifest','./icon-180.png','./icon-192.png','./icon-512.png','./offline-manifest.json','./dados/catalogo.json','./dados/notas/indice_geral.json','./dados/biblia/livro_01_Gn.json','./dados/notas/fe-reformada/Gn.json','./dados/referencias/fe-reformada/marcadores_Gn.json'];
const scopeURL=path=>new URL(path,self.registration.scope).href;
const REVISION='rc66-02-tipo-v4-ui-fixa';
const VERSIONED=new Set(['./css/leitor.css','./js/bootstrap.js','./js/leitor.js'].map(scopeURL));
const COMPLETE=scopeURL('./__offline_complete__');
let activeDownload=null;
self.addEventListener('install',event=>event.waitUntil((async()=>{
  const cache=await caches.open(CACHE_NAME);
  await cache.addAll(CORE.map(url=>new Request(scopeURL(url),{cache:'reload'})));
  // Preserve o conteúdo visitado e/ou baixado das versões anteriores.
  for(const name of (await caches.keys()).filter(k=>k.startsWith('biblia-ara-')&&k!==CACHE_NAME).reverse()){
    const old=await caches.open(name);
    for(const req of await old.keys()){
      if(!req.url.startsWith(self.registration.scope)||req.url===COMPLETE)continue;
      const oldURL=new URL(req.url);oldURL.search='';
      if(VERSIONED.has(oldURL.href)&&req.url!==oldURL.href)continue;
      if(!await cache.match(req)){const res=await old.match(req);if(res)await cache.put(req,res);}
    }
  }
  await self.skipWaiting();
})()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  await Promise.all((await caches.keys()).filter(k=>k.startsWith('biblia-ara-')&&k!==CACHE_NAME).map(k=>caches.delete(k)));
  await self.clients.claim();
})()));
self.addEventListener('fetch',event=>{
  const req=event.request;if(req.method!=='GET'||!req.url.startsWith(self.registration.scope))return;
  const url=new URL(req.url);
  event.respondWith((async()=>{
    const cache=await caches.open(CACHE_NAME);
    // Evita servir um index.html antigo salvo sob a URL raiz na versão anterior.
    if(req.mode==='navigate'&&(url.pathname===new URL(self.registration.scope).pathname||url.pathname===new URL(scopeURL('./index.html')).pathname)){
      try{const fresh=await fetch(req,{cache:'no-cache'});if(fresh.ok){await cache.put(scopeURL('./index.html'),fresh.clone()).catch(()=>{});return fresh;}}catch(e){}
      const shell=await cache.match(scopeURL('./index.html'));if(shell)return shell;
    }
    if(url.searchParams.get('v')===REVISION){
      const canonical=new URL(url.href);canonical.search='';
      if(VERSIONED.has(canonical.href)){
        const cached=await cache.match(canonical.href);if(cached)return cached;
        const fresh=await fetch(req);if(fresh.ok)await cache.put(canonical.href,fresh.clone()).catch(()=>{});return fresh;
      }
    }
    // Dados JSON mantêm a política network-first, inclusive após download integral.
    if(url.pathname.endsWith('.json')){
      try{const response=await fetch(req);if(response.ok)await cache.put(req,response.clone()).catch(()=>{});return response;}
      catch(e){const saved=await cache.match(req);if(saved)return saved;throw e;}
    }
    const cached=await cache.match(req);if(cached)return cached;
    try{const res=await fetch(req);if(res.ok)await cache.put(req,res.clone()).catch(()=>{});return res;}
    catch(e){if(req.mode==='navigate')return await cache.match(scopeURL('./index.html'))||Response.error();throw e;}
  })());
});
async function inventory(cache){
  const r=await cache.match(scopeURL('./offline-manifest.json'));
  if(!r)throw new Error('Inventário offline indisponível. Recarregue com internet.');
  const m=await r.json();if(!Array.isArray(m.files)||!m.files.length)throw new Error('Inventário inválido.');return m;
}
async function status(cache,m){
  const keys=new Set((await cache.keys()).map(r=>r.url));
  const files=m.files.filter(f=>keys.has(scopeURL(f.path)));
  const marker=await cache.match(COMPLETE);
  const version=marker?await marker.text():'';
  return {type:'done',cached:files.length,total:m.files.length,bytes:files.reduce((a,f)=>a+f.bytes,0),complete:files.length===m.files.length&&version===m.version};
}
self.addEventListener('message',event=>{
  const type=event.data?.type,port=event.ports[0];
  if(type==='BIBLE_OFFLINE_CANCEL'){activeDownload?.abort();return;}
  if(!port||!['BIBLE_OFFLINE_STATUS','BIBLE_OFFLINE_DOWNLOAD'].includes(type))return;
  const send=m=>{try{port.postMessage(m);}catch(e){}};
  event.waitUntil((async()=>{
    try{
      const cache=await caches.open(CACHE_NAME),m=await inventory(cache);
      if(type==='BIBLE_OFFLINE_STATUS'){send(await status(cache,m));return;}
      if(activeDownload){send({type:'error',message:'Já existe um download em andamento.'});return;}
      const controller=new AbortController();activeDownload=controller;
      try{
        await cache.delete(COMPLETE);
        // Reaproveita conteúdo idêntico já baixado; busca os ausentes ou divergentes.
        // Falhas preservam arquivos já guardados.
        let index=0,finished=0,bytes=0,failed=0;
        const queue=async()=>{
          while(index<m.files.length&&!controller.signal.aborted){
            const file=m.files[index++];
            try{
              const verify=async res=>{
                if(!res?.ok)return false;
                const data=await res.clone().arrayBuffer();
                if(data.byteLength!==file.bytes)return false;
                const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),x=>x.toString(16).padStart(2,'0')).join('');
                return hash===file.sha256;
              };
              const previous=await cache.match(scopeURL(file.path));
              if(!await verify(previous)){
                const req=new Request(scopeURL(file.path),{cache:'reload',signal:controller.signal});
                const res=await fetch(req);if(!res.ok)throw new Error('HTTP '+res.status);
                if(!await verify(res))throw new Error('Arquivo diferente do inventário: '+file.path);
                await cache.put(scopeURL(file.path),res);
              }
              bytes+=file.bytes;
            }catch(e){failed++;console.warn('Offline:',file.path,e);}
            finished++;send({type:'progress',finished,total:m.files.length,bytes,failed});
          }
        };
        await Promise.all(Array.from({length:3},queue));
        if(!failed&&!controller.signal.aborted&&finished===m.files.length)await cache.put(COMPLETE,new Response(m.version));
        send({...await status(cache,m),cancelled:controller.signal.aborted,failed});
      }finally{activeDownload=null;}
    }catch(e){send({type:'error',message:e.message||'Falha no download offline.'});}
  })());
});
