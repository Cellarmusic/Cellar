/* Replaces the Electron preload bridge (window.native) on Android.
   Library + wallpapers live in IndexedDB; music stays where it is on the phone
   and is streamed through a token-protected loopback server in the native plugin. */
(()=>{
let _cs=null;const CS=new Proxy({},{get:(_,k)=>(...a)=>{try{const C=window.Capacitor;if(!C)throw new Error('Capacitor bridge not available (page opened outside the Android app, or <head> missing)');_cs=_cs||(C.registerPlugin?C.registerPlugin('CellarStorage'):C.Plugins&&C.Plugins.CellarStorage);if(!_cs)throw new Error('Android plugin not installed: run fix-android.ps1, then rebuild in Android Studio');return _cs[k](...a)}catch(e){return Promise.reject(e)}}});
const db=new Promise((res,rej)=>{const r=indexedDB.open('cellar',1);r.onupgradeneeded=()=>{r.result.createObjectStore('kv');r.result.createObjectStore('wp')};r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error)});
const tx=async(s,m,f)=>{const d=await db;return new Promise((res,rej)=>{const t=d.transaction(s,m),q=f(t.objectStore(s));t.oncomplete=()=>res(q&&q.result);t.onerror=()=>rej(t.error)})};
const get=(s,k)=>tx(s,'readonly',o=>o.get(k)),put=(s,k,v)=>tx(s,'readwrite',o=>o.put(v,k)),del=(s,k)=>tx(s,'readwrite',o=>o.delete(k));
try{navigator.storage?.persist?.()}catch{}

let base='',_rd=null;const getReady=()=>_rd||(_rd=CS.start().then(r=>{base=`http://127.0.0.1:${r.port}/${r.token}/f?u=`;CS.addListener('media',e=>{window.onNativeMedia&&window.onNativeMedia(e.action)})}).catch(e=>{_rd=null;throw e}));
/* a track "path" is  <encoded content URI>/<file name>  so the app's name-from-path logic keeps working */
const toUri=p=>decodeURIComponent(p.slice(0,p.lastIndexOf('/')));
const mk=f=>({path:encodeURIComponent(f.uri)+'/'+f.name,size:f.size,root:f.root});

const wpUrls=new Map(),AUDW=/^\.(png|jpe?g|webp|gif|bmp|avif|mp4|webm)$/;
const wpMake=async f=>{if(wpUrls.has(f))return;const b=await get('wp',f);if(b)wpUrls.set(f,URL.createObjectURL(b))};

window.native={
  media:o=>getReady().then(()=>CS.media(o)).catch(()=>{}),
  notifPerm:()=>CS.notifPerm().catch(()=>{}),
  url:p=>{getReady().catch(()=>{});return base+encodeURIComponent(toUri(p))},
  async load(){return(await get('kv','library'))||{folders:[],tracks:[]}},
  saveIdx:d=>put('kv','library',d),
  async pickDir(){await getReady();const r=await CS.pickDir();return r&&r.uri||null},
  async scan(roots,isRoot){await getReady();if(!isRoot)return[];const r=await CS.scan({roots});return r.files.map(mk)},
  async read(p,n){await getReady();const r=await fetch(base+encodeURIComponent(toUri(p)),n?{headers:{Range:`bytes=0-${n-1}`}}:{});return new Uint8Array(await r.arrayBuffer())},
  trash:p=>CS.delete({uri:toUri(p)}),
  copy:async()=>{},
  pathOf:f=>f,                       // wallpaper picker hands File objects straight through
  wpDir:async()=>'',
  async wpLoad(){const d=await get('kv','wallpaper');if(d)for(const w of d.items||[])await wpMake(w.file);return d||null},
  wpSave:d=>put('kv','wallpaper',d),
  wpUrl:f=>wpUrls.get(f)||'',
  async wpAdd(files){const added=[],skipped=[];
    for(const f of files){const name=f.name,ext=(name.match(/\.\w+$/)||[''])[0].toLowerCase();
      if(!AUDW.test(ext)){skipped.push({name,reason:'unsupported type'});continue}
      try{const id=Math.random().toString(36).slice(2,10),file=id+ext;await put('wp',file,f);await wpMake(file);
        added.push({id,name:name.replace(/\.\w+$/,''),file,size:f.size,type:/^\.(mp4|webm)$/.test(ext)?'video':'image'})}
      catch(e){skipped.push({name,reason:e.message})}}
    return{added,skipped}},
  async wpDel(f){URL.revokeObjectURL(wpUrls.get(f));wpUrls.delete(f);await del('wp',f)}
};
})();
