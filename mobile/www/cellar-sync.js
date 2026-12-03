/* Cellar cloud sync (shared by the desktop and mobile apps).
   Signs in with a Supabase account and keeps settings, playlists, likes, recent history
   and the *list* of songs on each device in step. Music files never leave the device.

   Songs are matched across devices by "artist|title" (lower-cased, accents and
   punctuation stripped), because file paths differ between a PC and a phone.
   Playlist and like entries for songs this device does not have are kept aside
   (playlist.xk, sync.favX) so they are never lost, and come back when the song appears.

   Each section is one row in public.user_sync; the newest change wins per section.
   The app calls: cellarSync.boot() once its library has loaded,
   cellarSync.changed() from save(), cellarSync.libChanged() from persist(). */
(()=>{
const CFG=window.CELLAR_SYNC_CONFIG;
if(!CFG||!window.supabase){console.warn('Cellar sync disabled: missing config or supabase-js');return}
const sb=supabase.createClient(CFG.url,CFG.key,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:false,storageKey:'cellar-auth'}});

const LS={get(k,d){try{return JSON.parse(localStorage.getItem('sync.'+k))??d}catch{return d}},set(k,v){try{localStorage.setItem('sync.'+k,JSON.stringify(v))}catch{}},del(k){try{localStorage.removeItem('sync.'+k)}catch{}}};
const rid=()=>{try{return crypto.randomUUID()}catch{return Date.now().toString(36)+Math.random().toString(36).slice(2)}};
const device=LS.get('device')||(()=>{const d=rid();LS.set('device',d);return d})();
const platform=window.Capacitor?'Phone':'PC';
const LOCAL_CFG=['vol'];                       // settings that stay per device
const SECS=['cfg','pls','fav','hist'];

let user=null,ready=false,applying=false,chan=null,busy=null,again=false,lastSync=LS.get('last',0),lastErr='',remoteLibs=[];
let meta=LS.get('meta',{});const saveMeta=()=>LS.set('meta',meta);

/* ---------- song keys ---------- */
const norm=s=>String(s||'').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g,'').replace(/&/g,' and ').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const keyOf=t=>norm(t.artist)+'|'+norm(t.title);
let km=LS.get('km',{}),byKey=new Map();     // km: local track id -> key (kept for tracks that disappear)
function rebuildMap(){byKey=new Map();for(const t of S.lib||[]){const k=keyOf(t);km[t.id]=k;if(!byKey.has(k))byKey.set(k,t.id)}LS.set('km',km)}
const toKeys=(ids,extra=[])=>{const out=[],seen=new Set;for(const k of [...ids.map(i=>km[i]),...extra])if(k&&!seen.has(k)){seen.add(k);out.push(k)}return out};
const fromKeys=keys=>{const ids=[],xk=[];for(const k of keys||[]){const id=byKey.get(k);id?(ids.includes(id)||ids.push(id)):xk.push(k)}return{ids,xk}};
const uniq=a=>[...new Set(a)];

/* ---------- sections: read from / write into the app state ---------- */
const SEC={
  cfg:{get(){const c={...S.cfg};LOCAL_CFG.forEach(k=>delete c[k]);return c},
       set(v){const keep={};LOCAL_CFG.forEach(k=>{if(k in S.cfg)keep[k]=S.cfg[k]});Object.assign(S.cfg,v||{},keep)}},
  pls:{get(){return S.pls.map(p=>{const{ids,xk,...rest}=p;return{...rest,keys:toKeys(ids||[],xk||[])}})},
       set(v){S.pls.length=0;for(const p of v||[]){const{keys,...rest}=p,r=fromKeys(keys);S.pls.push({...rest,ids:r.ids,xk:r.xk})}},
       merge(loc,rem){const out=(rem||[]).map(p=>({...p})),find=p=>out.find(q=>q.id===p.id)||out.find(q=>q.name===p.name);
         for(const p of loc){const q=find(p);if(q)q.keys=uniq([...q.keys,...p.keys]);else out.push(p)}return out}},
  fav:{get(){return toKeys([...S.fav],LS.get('favX',[]))},
       set(v){const r=fromKeys(v);S.fav.clear();r.ids.forEach(i=>S.fav.add(i));LS.set('favX',r.xk)},
       merge:(loc,rem)=>uniq([...(rem||[]),...loc])},
  hist:{get(){return toKeys(S.hist.slice(0,60))},
        set(v){S.hist=fromKeys(v).ids}}
};
const hh=v=>{const s=JSON.stringify(v);let h=5381;for(let i=0;i<s.length;i++)h=(h*33^s.charCodeAt(i))>>>0;return h.toString(36)+':'+s.length};
const empty=v=>!v||(Array.isArray(v)?!v.length:!Object.keys(v).length);

function refresh(){applying=true;try{save()}catch{}applying=false;
  const call=f=>{try{f()}catch(e){console.warn('Cellar sync refresh',e)}};
  call(()=>accent());call(()=>fx());call(()=>ui());call(()=>userSync());call(()=>render())}

/* bring back playlist / like entries whose songs have now shown up on this device */
function reResolve(){let hit=0;
  for(const p of S.pls)if(p.xk&&p.xk.length){const r=fromKeys(p.xk);if(r.ids.length){p.ids=uniq([...(p.ids||[]),...r.ids]);p.xk=r.xk;hit=1}}
  const fvx=LS.get('favX',[]);if(fvx.length){const r=fromKeys(fvx);if(r.ids.length){r.ids.forEach(i=>S.fav.add(i));LS.set('favX',r.xk);hit=1}}
  if(hit){try{save()}catch{}try{render()}catch{}}}

/* ---------- push / pull ---------- */
const row=(key,v,at)=>({user_id:user.id,key,data:{v,at},device});
async function upsert(rows){const{data,error}=await sb.from('user_sync').upsert(rows).select('key,updated_at');if(error)throw error;return data||[]}

async function push(names){if(!user||!ready||!names.length)return;
  const rows=[],hs={};for(const n of names){const v=SEC[n].get(),at=(meta[n]&&meta[n].dirtyAt)||Date.now();hs[n]=[hh(v),at];rows.push(row(n,v,at))}
  for(const r of await upsert(rows)){const[h,at]=hs[r.key];meta[r.key]={h,at,seen:r.updated_at}}saveMeta()}

async function pushLib(){if(!user||!ready)return;
  const seen=new Set,songs=[];for(const t of S.lib||[]){const k=keyOf(t);if(seen.has(k))continue;seen.add(k);songs.push([k,t.title||'',t.artist||'',t.album||'',Math.round(t.dur||0)])}
  const v={name:platform,platform,songs},h=hh(v);if(LS.get('libh')===h+user.id)return;
  await upsert([row('lib:'+device,v,Date.now())]);LS.set('libh',h+user.id)}

async function pull(){
  const{data,error}=await sb.from('user_sync').select('key,data,device,updated_at');if(error)throw error;
  const map={};remoteLibs=[];for(const r of data||[]){if(r.key.startsWith('lib:')){if(r.key!=='lib:'+device)remoteLibs.push(r)}else map[r.key]=r}
  const toPush=[];let applied=0;
  for(const n of SECS){const r=map[n],m=meta[n]||{},cur=SEC[n].get(),dirty=hh(cur)!==m.h;
    if(!r){if(!empty(cur))toPush.push(n);continue}
    if(r.updated_at===m.seen){if(dirty)toPush.push(n);continue}
    if(!m.seen&&dirty&&SEC[n].merge&&!empty(cur)){            // first sign-in on this device: combine both sides
      SEC[n].set(SEC[n].merge(cur,r.data.v));meta[n]={seen:r.updated_at,dirtyAt:Date.now()};applied=1;toPush.push(n);continue}
    if(!dirty||(r.data.at||0)>=(m.dirtyAt||0)){SEC[n].set(r.data.v);meta[n]={h:hh(SEC[n].get()),at:r.data.at,seen:r.updated_at};applied=1}
    else toPush.push(n)}
  saveMeta();if(applied)refresh();await push(toPush);await pushLib()}

function sync(){if(!user||!ready)return Promise.resolve();if(busy){again=true;return busy}
  busy=(async()=>{try{await pull();lastSync=Date.now();LS.set('last',lastSync);lastErr=''}catch(e){lastErr=e.message||String(e);console.warn('Cellar sync:',e)}
    busy=null;paint();if(again){again=false;return sync()}})();return busy}
let tPull=0,tPush=0,tLib=0;
const later=(t,f,ms)=>{clearTimeout(t);return setTimeout(f,ms)};
const schedSync=(ms=600)=>{tPull=later(tPull,sync,ms)};

function changed(){if(applying||!user||!ready)return;let any=0;const now=Date.now();
  for(const n of SECS){const m=meta[n]||(meta[n]={});if(hh(SEC[n].get())!==m.h){if(!m.dirtyAt)m.dirtyAt=now;any=1}}
  if(any){saveMeta();tPush=later(tPush,sync,2000)}}
function libChanged(){if(!ready)return;rebuildMap();reResolve();if(user)tLib=later(tLib,()=>pushLib().catch(e=>console.warn(e)),4000)}

/* ---------- auth ---------- */
function listen(){if(chan)sb.removeChannel(chan);
  chan=sb.channel('cellar-'+user.id).on('postgres_changes',{event:'*',schema:'public',table:'user_sync',filter:'user_id=eq.'+user.id},
    p=>{if(p.new&&p.new.device===device)return;schedSync(800)}).subscribe()}
async function setUser(u){const was=user&&user.id;user=u||null;
  if(user&&was!==user.id){if(LS.get('uid')!==user.id){meta={};saveMeta();LS.set('uid',user.id)}listen();schedSync(100)}
  if(!user&&chan){sb.removeChannel(chan);chan=null}
  paint();if(ready)try{render()}catch{}}
sb.auth.onAuthStateChange((ev,s)=>{setTimeout(()=>setUser(s&&s.user),0)});
addEventListener('focus',()=>schedSync(300));
document.addEventListener('visibilitychange',()=>{if(!document.hidden)schedSync(300)});
setInterval(()=>schedSync(0),60000);

/* ---------- UI ---------- */
const st=document.createElement('style');st.textContent=`
#md .cs{width:min(420px,92vw)}#md .cs h2{margin:0 0 6px}#md .cs p{color:var(--mu);margin:0 0 16px;line-height:1.5}
#md .cs label{display:block;font-size:12px;color:var(--mu);margin:12px 0 6px}
#md .cs input[type=password]{background:var(--sf);border:1px solid var(--hl);border-radius:var(--r1);padding:10px 12px;width:100%;color:inherit;font:inherit}
#md .cs input[type=password]:focus{outline:none;border-color:var(--ac);box-shadow:0 0 0 3px var(--glow)}
#md .cs .cs-row{display:flex;gap:10px;flex-wrap:wrap;margin-top:18px}#md .cs .cs-row .btn{flex:1}
#md .cs .cs-err{color:#ff8a8a;min-height:18px;margin-top:10px;font-size:13px}#md .cs .cs-ok{color:var(--ac)}
#md .cs .cs-skip{background:none;border:0;color:var(--mu);margin-top:14px;cursor:pointer;font:inherit;text-decoration:underline}
#md .cs .cs-dv{border-top:1px solid var(--hl);padding:10px 0;display:flex;justify-content:space-between;gap:10px;font-size:13px}
#md .cs .cs-ms{max-height:180px;overflow:auto;font-size:12.5px;color:var(--mu);margin-top:6px}#md .cs details{margin-top:10px}`;
document.head.append(st);

const ago=t=>{if(!t)return'never';const s=(Date.now()-t)/1000;return s<60?'just now':s<3600?Math.round(s/60)+' min ago':s<86400?Math.round(s/3600)+' h ago':new Date(t).toLocaleDateString()};
const e=s=>typeof esc==='function'?esc(s):String(s??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
let box=null;
function close(){if(box){box.remove();box=null;document.removeEventListener('keydown',onKey,true)}}
const onKey=ev=>{if(ev.key==='Escape'){ev.stopPropagation();close()}};
function shell(html){close();box=document.createElement('div');box.id='md';box.innerHTML=`<div class="mb cs" role=dialog aria-modal=true>${html}</div>`;
  document.body.append(box);box.onclick=ev=>{if(ev.target===box)close()};document.addEventListener('keydown',onKey,true);return box}

function missing(){const here=new Set((S.lib||[]).map(keyOf)),out=new Map;
  for(const r of remoteLibs)for(const s of (r.data.v.songs||[]))if(!here.has(s[0])&&!out.has(s[0]))out.set(s[0],{t:s[1],a:s[2],from:r.data.v.name});return[...out.values()]}

function paint(){if(!box||!box.dataset.mode)return;box.dataset.mode==='in'?openIn():null}

function openOut(first){const d=shell(`<h2>${first?'Sync Cellar everywhere':'Cellar account'}</h2>
<p>Sign in on your PC and your phone to share playlists, likes and settings. Your music files stay on each device.</p>
<label for=cse>Email</label><input type=text id=cse inputmode=email autocomplete=email spellcheck=false>
<label for=csp>Password</label><input type=password id=csp autocomplete=current-password minlength=6>
<div class=cs-err id=cserr aria-live=polite></div>
<div class=cs-row><button class=btn id=csin>Sign in</button><button class="btn g" id=csup>Create account</button></div>
<button class=cs-skip id=csx>${first?'Not now':'Close'}</button>`);
  d.dataset.mode='out';const em=d.querySelector('#cse'),pw=d.querySelector('#csp'),er=d.querySelector('#cserr'),bs=d.querySelectorAll('.cs-row .btn');
  setTimeout(()=>em.focus(),50);d.querySelector('#csx').onclick=close;
  const run=async up=>{const email=em.value.trim(),password=pw.value;er.className='cs-err';
    if(!/^\S+@\S+\.\S+$/.test(email))return er.textContent='Enter a valid email.';
    if(password.length<6)return er.textContent='Password needs at least 6 characters.';
    bs.forEach(b=>b.disabled=true);er.textContent=up?'Creating account…':'Signing in…';
    try{const r=up?await sb.auth.signUp({email,password}):await sb.auth.signInWithPassword({email,password});if(r.error)throw r.error;
      if(up&&!r.data.session){er.className='cs-err cs-ok';er.textContent='Account made. Check your email to confirm it, then press Sign in.';bs.forEach(b=>b.disabled=false);return}
      close();typeof toast==='function'&&toast('Signed in. Syncing…')}
    catch(x){const m=x.message||String(x);er.textContent=/confirm/i.test(m)?'Confirm your email first (check your inbox), then sign in.':/invalid login/i.test(m)?'Wrong email or password.':m;bs.forEach(b=>b.disabled=false)}};
  bs[0].onclick=()=>run(false);bs[1].onclick=()=>run(true);
  pw.onkeydown=ev=>{if(ev.key==='Enter')run(false)};em.onkeydown=ev=>{if(ev.key==='Enter')pw.focus()}}

function openIn(){const miss=missing(),d=shell(`<h2>Cellar account</h2>
<p>Signed in as <b>${e(user.email)}</b>.<br>${lastErr?'<span style="color:#ff8a8a">Last sync failed: '+e(lastErr)+'</span>':'Last synced '+ago(lastSync)+'.'}</p>
<div class=cs-dv><span>This ${platform.toLowerCase()}</span><span>${(S.lib||[]).length} songs</span></div>
${remoteLibs.map(r=>`<div class=cs-dv><span>${e(r.data.v.name)}</span><span>${(r.data.v.songs||[]).length} songs · ${ago(Date.parse(r.updated_at))}</span></div>`).join('')}
${miss.length?`<details><summary>${miss.length>1?miss.length+' songs':'1 song'} on your other devices ${miss.length>1?'are':'is'} not on this one</summary><div class=cs-ms>${miss.slice(0,300).map(s=>`${e(s.a)} — ${e(s.t)}`).join('<br>')}${miss.length>300?'<br>…':''}</div></details>`:''}
<div class=cs-row><button class=btn id=csnow>Sync now</button><button class="btn g" id=csout>Sign out</button></div>
<button class=cs-skip id=csx>Close</button>`);
  d.dataset.mode='in';d.querySelector('#csx').onclick=close;
  d.querySelector('#csnow').onclick=async ev=>{ev.target.disabled=true;ev.target.textContent='Syncing…';await sync()};
  d.querySelector('#csout').onclick=async()=>{await sb.auth.signOut();LS.del('libh');close();typeof toast==='function'&&toast('Signed out. Your music stays on this device.')}}

function open(first){user?openIn():openOut(first)}

async function boot(){ready=true;rebuildMap();reResolve();
  const{data}=await sb.auth.getSession();await setUser(data.session&&data.session.user);if(user)schedSync(100);
  if(!user&&!LS.get('asked')){LS.set('asked',1);
    const wait=()=>document.getElementById('wel')||document.getElementById('md')?setTimeout(wait,500):openOut(true);setTimeout(wait,800)}}

window.cellarSync={boot,changed,libChanged,open,sync,
  user:()=>user,
  status:()=>user?`Signed in as ${e(user.email)} · synced ${ago(lastSync)}`:'Sync playlists, likes and settings between PC and phone'};
})();
