const{app,BrowserWindow,ipcMain,Menu,dialog,protocol,net,shell}=require('electron'),path=require('path'),fs=require('fs/promises'),fsc=require('fs');
protocol.registerSchemesAsPrivileged([{scheme:'cellar',privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true,corsEnabled:true,bypassCSP:true}}]);
ipcMain.handle('trash',(_,p)=>shell.trashItem(p));
const idx=()=>path.join(app.getPath('userData'),'library.json'),AUD=/\.(mp3|flac|wav|m4a|ogg|opus)$/i;
ipcMain.handle('load',async()=>{try{return JSON.parse(await fs.readFile(idx(),'utf8'))}catch{return{folders:[],tracks:[]}}});
ipcMain.handle('save',async(_,d)=>{await fs.writeFile(idx()+'.tmp',JSON.stringify(d));await fs.rename(idx()+'.tmp',idx())});
ipcMain.handle('pickDir',async()=>{const r=await dialog.showOpenDialog({properties:['openDirectory']});return r.canceled?null:r.filePaths[0]});
async function walk(p,root,out){let st;try{st=await fs.stat(p)}catch{return}if(st.isDirectory()){for(const e of await fs.readdir(p).catch(()=>[]))await walk(path.join(p,e),root,out)}else if(AUD.test(p))out.push({path:p,size:st.size,root})}
ipcMain.handle('scan',async(_,ps,isRoot)=>{const out=[];for(const p of ps)await walk(p,isRoot?p:'',out);return out});
ipcMain.handle('read',async(_,p,n)=>{const h=await fs.open(p);try{const{size}=await h.stat(),len=n?Math.min(n,size):size,b=Buffer.alloc(len);await h.read(b,0,len,0);return b}finally{await h.close()}});
ipcMain.handle('copy',(_,s,d,n)=>fs.copyFile(s,path.join(d,n),fsc.constants.COPYFILE_EXCL));
const wdir=()=>path.join(app.getPath('userData'),'wallpapers'),wst=()=>path.join(app.getPath('userData'),'wallpaper.json');
ipcMain.handle('wpDir',()=>wdir());
ipcMain.handle('wpLoad',async()=>{try{return JSON.parse(await fs.readFile(wst(),'utf8'))}catch{return null}});
ipcMain.handle('wpSave',(_,d)=>fs.writeFile(wst(),JSON.stringify(d)));
ipcMain.handle('wpDel',(_,f)=>fs.rm(path.join(wdir(),path.basename(String(f))),{force:true}));
ipcMain.handle('wpAdd',async(_,ps)=>{await fs.mkdir(wdir(),{recursive:true});const added=[],skipped=[];
for(const p of ps){const name=path.basename(p),ext=path.extname(p).toLowerCase();try{
if(!/^\.(png|jpe?g|webp|gif|bmp|avif|mp4|webm)$/.test(ext)){skipped.push({name,reason:'unsupported type'});continue}
const st=await fs.stat(p);if(st.size>2*1024**3){skipped.push({name,reason:'larger than 2 GB'});continue}
const id=Math.random().toString(36).slice(2,10),file=id+ext;await fs.copyFile(p,path.join(wdir(),file));
added.push({id,name:name.replace(/\.\w+$/,''),file,size:st.size,type:/^\.(mp4|webm)$/.test(ext)?'video':'image'})}catch(e){skipped.push({name,reason:e.message})}}
return{added,skipped}});
app.whenReady().then(()=>{Menu.setApplicationMenu(null);
protocol.handle('cellar',async req=>{try{const p=decodeURIComponent(new URL(req.url).pathname.slice(1)),size=(await fs.stat(p)).size,mime={mp3:'audio/mpeg',flac:'audio/flac',wav:'audio/wav',m4a:'audio/mp4',ogg:'audio/ogg',opus:'audio/ogg'}[path.extname(p).slice(1).toLowerCase()]||'application/octet-stream',h={'Content-Type':mime,'Accept-Ranges':'bytes','Access-Control-Allow-Origin':'*'},r=/bytes=(\d*)-(\d*)/.exec(req.headers.get('range')||'');let a=0,b=size-1,c=200;
if(r){a=r[1]?+r[1]:Math.max(0,size-+r[2]);b=r[1]&&r[2]?Math.min(+r[2],size-1):size-1;c=206;h['Content-Range']=`bytes ${a}-${b}/${size}`}h['Content-Length']=String(b-a+1);return new Response(require('stream').Readable.toWeb(fsc.createReadStream(p,{start:a,end:b})),{status:c,headers:h})}catch(e){return new Response('not found',{status:404})}});const w=new BrowserWindow({width:1320,height:840,minWidth:820,minHeight:560,show:false,backgroundColor:'#0b0b0b',title:'Cellar',icon:path.join(__dirname,'icon.ico'),webPreferences:{preload:path.join(__dirname,'preload.js')}});w.webContents.setWindowOpenHandler(({url})=>{if(/^https:\/\//i.test(url))shell.openExternal(url);return{action:'deny'}});w.webContents.on('will-navigate',(e,u)=>{if(!u.startsWith('file:')){e.preventDefault();if(/^https:\/\//i.test(u))shell.openExternal(u)}});w.once('ready-to-show',()=>w.show());setTimeout(()=>{if(!w.isDestroyed()&&!w.isVisible())w.show()},4000);w.loadFile('index.html')});
app.on('window-all-closed',()=>app.quit());
