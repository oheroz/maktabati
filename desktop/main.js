const {app,BrowserWindow,shell,Menu,ipcMain,net,dialog,session,nativeTheme}=require('electron');
const path=require('path'),fs=require('fs'),os=require('os'),{execFile,execFileSync,spawn}=require('child_process');
app.setName('Maktabati');
process.on('uncaughtException',e=>{try{fs.appendFileSync(path.join(app.getPath('userData'),'errors.log'),new Date().toISOString()+' '+(e&&e.stack||e)+'\n')}catch(_){}});
try{const ad=app.getPath('appData'),nu=path.join(ad,'Maktabati'),old=path.join(ad,'Folio');if(!fs.existsSync(nu)&&fs.existsSync(old))fs.cpSync(old,nu,{recursive:true});app.setPath('userData',nu)}catch(e){}
app.commandLine.appendSwitch('autoplay-policy','no-user-gesture-required');
if(!app.requestSingleInstanceLock()){app.quit();return}
const IS_MAC=process.platform==='darwin';
let win,pendingQ=[],rendererReady=false;
function pdfFromPath(p){if(!p||!/\.pdf$/i.test(p))return null;try{return{name:path.basename(p),data:new Uint8Array(fs.readFileSync(p))}}catch(e){return null}}
function pdfFromArgv(argv){return pdfFromPath(argv.slice(1).find(a=>/\.pdf$/i.test(a)&&fs.existsSync(a)))}
{const f=pdfFromArgv(process.argv);if(f)pendingQ.push(f)}
function deliver(f){
  if(!f)return;
  if(win&&!win.isDestroyed()&&rendererReady){if(win.isMinimized())win.restore();win.show();win.focus();win.webContents.send('folio:open',f)}
  else pendingQ.push(f);
}
/* macOS hands files over with open-file (Finder double-click, Open With, dropping on the Dock icon), often before the window exists */
app.on('open-file',(e,p)=>{e.preventDefault();deliver(pdfFromPath(p))});
/* net.request, not net.fetch: fetch throws (uncaught, in the main process) when a reply header
   holds non-Latin text, e.g. Drive's Content-Disposition for a file with an Arabic name */
function getBytes(url,maxBytes=800*1024*1024){
  return new Promise((resolve,reject)=>{
    let done=false;const fin=(f,v)=>{if(!done){done=true;clearTimeout(t);f(v)}};
    const req=net.request({url,redirect:'follow'});
    const t=setTimeout(()=>{try{req.abort()}catch(e){}fin(reject,new Error('timed out'))},10*60*1000);
    req.on('response',res=>{
      if(res.statusCode<200||res.statusCode>=300){res.on('data',()=>{});fin(reject,new Error('HTTP '+res.statusCode));return}
      const parts=[];let n=0;
      res.on('data',c=>{n+=c.length;if(n>maxBytes){try{req.abort()}catch(e){}fin(reject,new Error('file too large'));return}parts.push(c)});
      res.on('end',()=>fin(resolve,new Uint8Array(Buffer.concat(parts))));
      res.on('error',e=>fin(reject,e));
    });
    req.on('error',e=>fin(reject,e));req.on('abort',()=>fin(reject,new Error('aborted')));
    req.end();
  });
}
ipcMain.handle('folio:download',async(_e,id)=>{
  if(typeof id!=='string'||!/^[A-Za-z0-9_-]{20,64}$/.test(id))throw new Error('bad id');
  const url=id.length>40?`https://docs.google.com/document/d/${id}/export?format=pdf`:`https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`;
  const b=await getBytes(url);
  if(b.length<5||String.fromCharCode(b[0],b[1],b[2],b[3])!=='%PDF')throw new Error('not a pdf');
  return b;
});
/* edited books folder: kept outside the app so uninstalling never deletes it */
const DIRNAME='Maktabati Edited Books';
const cfgPath=()=>path.join(app.getPath('userData'),'maktabati.json');
function readCfg(){try{return JSON.parse(fs.readFileSync(cfgPath(),'utf8'))}catch(e){return{}}}
function writeCfg(c){try{fs.mkdirSync(path.dirname(cfgPath()),{recursive:true});const t=cfgPath()+'.tmp';fs.writeFileSync(t,JSON.stringify(c,null,1));fs.renameSync(t,cfgPath())}catch(e){}}
function regBooksDir(){if(process.platform!=='win32')return null;try{const o=execFileSync('reg',['query','HKCU\\Software\\Maktabati','/v','BooksDir'],{encoding:'utf8',windowsHide:true});const m=o.match(/BooksDir\s+REG_\w+\s+(.+)/);return m?m[1].trim():null}catch(e){return null}}
function setRegBooksDir(p){if(process.platform!=='win32')return;execFile('reg',['add','HKCU\\Software\\Maktabati','/v','BooksDir','/t','REG_SZ','/d',p,'/f'],{windowsHide:true},()=>{})}
function booksDir(){const c=readCfg();return c.booksDir||regBooksDir()||path.join(app.getPath('desktop'),DIRNAME)}
const safeName=n=>String(n||'Book').replace(/[\\/:*?"<>|\x00-\x1f]+/g,' ').replace(/\s+/g,' ').trim().slice(0,150)||'Book';
ipcMain.handle('folio:booksDir',()=>booksDir());
/* the window's own title bar follows the app's theme, not only the computer's */
ipcMain.on('folio:theme',(_e,t)=>{nativeTheme.themeSource=t==='dark'||t==='light'?t:'system'});
ipcMain.handle('folio:saveEdited',async(_e,name,bytes)=>{
  const dir=booksDir();fs.mkdirSync(dir,{recursive:true});
  const file=path.join(dir,safeName(name)+'.pdf'),tmp=file+'.tmp';
  await fs.promises.writeFile(tmp,Buffer.from(bytes));await fs.promises.rename(tmp,file);return file;
});
ipcMain.handle('folio:chooseBooksDir',async()=>{
  const r=await dialog.showOpenDialog(win,{title:'Choose where to keep your edited books',defaultPath:booksDir(),properties:['openDirectory','createDirectory']});
  if(r.canceled||!r.filePaths[0])return null;
  let p=r.filePaths[0];if(path.basename(p)!==DIRNAME)p=path.join(p,DIRNAME);
  const inside=(a,b)=>{const rel=path.relative(b,a);return !rel.startsWith('..')&&!path.isAbsolute(rel)};
  if(inside(p,app.getPath('userData'))||inside(p,path.dirname(process.execPath))){dialog.showMessageBox(win,{type:'warning',message:'Please choose a folder outside the Maktabati program and data folders, so your books are never removed on uninstall.'});return null}
  fs.mkdirSync(p,{recursive:true});const c=readCfg();c.booksDir=p;writeCfg(c);setRegBooksDir(p);return p;
});
ipcMain.handle('folio:openBooksDir',async()=>{const d=booksDir();fs.mkdirSync(d,{recursive:true});return shell.openPath(d)});
function regGet(v){if(process.platform!=='win32')return null;try{const o=execFileSync('reg',['query','HKCU\\Software\\Maktabati','/v',v],{encoding:'utf8',windowsHide:true});const x=o.match(new RegExp(v+'\\s+REG_\\w+\\s+(.+)'));return x?x[1].trim():null}catch(e){return null}}
function regDel(v){if(process.platform!=='win32')return;try{execFileSync('reg',['delete','HKCU\\Software\\Maktabati','/v',v,'/f'],{windowsHide:true})}catch(e){}}
async function wipeAll(){
  try{await session.defaultSession.clearStorageData()}catch(e){}
  try{await session.defaultSession.clearCache()}catch(e){}
  try{fs.rmSync(cfgPath(),{force:true})}catch(e){}
}
ipcMain.handle('folio:resetAll',async()=>{await wipeAll();app.relaunch();app.exit(0)});
/* updates: app content is fetched from the oheroz/maktabati repo, no reinstall needed */
const crypto=require('crypto');
const RAW=process.env.MAKTABATI_UPDATE_URL||'https://raw.githubusercontent.com/oheroz/maktabati/main/update/';
const VER_RE=/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const verNum=v=>{const m=VER_RE.exec(String(v||''));return m?{n:[+m[1],+m[2],+m[3]],pre:m[4]?m[4].split('.'):null}:{n:[0,0,0],pre:null}};
const newer=(a,b)=>{const x=verNum(a),y=verNum(b);for(let i=0;i<3;i++)if(x.n[i]!==y.n[i])return x.n[i]>y.n[i];if(!x.pre||!y.pre)return!x.pre&&!!y.pre;for(let i=0;i<Math.max(x.pre.length,y.pre.length);i++){const p=x.pre[i],q=y.pre[i];if(p===undefined)return false;if(q===undefined)return true;if(p===q)continue;const pn=/^\d+$/.test(p),qn=/^\d+$/.test(q);if(pn&&qn)return +p>+q;if(pn!==qn)return qn;return p>q}return false};
const contentRoot=()=>path.join(app.getPath('userData'),'content');
function activeContent(){
  const c=readCfg();const bundled={dir:__dirname,version:app.getVersion()};
  if(c.contentVersion&&newer(c.contentVersion,app.getVersion())){const d=path.join(contentRoot(),c.contentVersion);if(fs.existsSync(path.join(d,'index.html')))return{dir:d,version:c.contentVersion}}
  return bundled;
}
let updInfo=null;
async function checkUpdate(){
  const cur=activeContent().version;
  try{
    const q=s=>/^https?:/.test(RAW)?s:'';
    const r=await net.fetch(RAW+'manifest.json'+q('?t='+Date.now()),{headers:{'User-Agent':'Maktabati','Cache-Control':'no-cache'}});
    if(!r.ok)return{state:'latest',current:cur};
    const j=await r.json();
    if(!j.version||!VER_RE.test(j.version)||!newer(j.version,cur)||j.version===readCfg().badContent)return{state:'latest',current:cur};
    if(j.minShell&&newer(j.minShell,app.getVersion()))return{state:'installer',current:cur,version:j.version,notes:j.notes||'',url:(IS_MAC?j.installerMac:j.installer)||'https://github.com/oheroz/maktabati'};
    updInfo=j;return{state:'available',current:cur,version:j.version,notes:String(j.notes||'').slice(0,600)};
  }catch(e){return{state:'error',current:cur}}
}
ipcMain.handle('folio:checkUpdate',()=>checkUpdate());
ipcMain.handle('folio:version',()=>activeContent().version);
ipcMain.handle('folio:openInstallerPage',(_e,u)=>{if(/^https:\/\/github\.com\/oheroz\/maktabati/.test(u))shell.openExternal(u)});
ipcMain.handle('folio:installUpdate',async()=>{
  const j=updInfo;if(!j)throw new Error('no update');
  const files=Object.entries(j.files||{});if(!files.length)throw new Error('empty');
  const fin=path.join(contentRoot(),j.version),tmp=fin+'.part';fs.rmSync(tmp,{recursive:true,force:true});
  let done=0;
  for(const[rel,sha]of files){
    if(rel.includes('..')||path.isAbsolute(rel))throw new Error('bad path');
    const r=await net.fetch(RAW+'app/'+rel.split('/').map(encodeURIComponent).join('/')+(/^https?:/.test(RAW)?'?v='+j.version:''),{headers:{'User-Agent':'Maktabati'}});
    if(!r.ok)throw new Error('HTTP '+r.status+' '+rel);
    const buf=Buffer.from(await r.arrayBuffer());
    if(crypto.createHash('sha256').update(buf).digest('hex')!==sha)throw new Error('checksum '+rel);
    const out=path.join(tmp,rel);fs.mkdirSync(path.dirname(out),{recursive:true});fs.writeFileSync(out,buf);
    done++;if(win&&!win.isDestroyed())win.webContents.send('folio:updProgress',Math.round(done/files.length*100));
  }
  fs.rmSync(fin,{recursive:true,force:true});fs.renameSync(tmp,fin);
  const c=readCfg();const prev=c.contentVersion;c.contentVersion=j.version;writeCfg(c);
  try{for(const d of fs.readdirSync(contentRoot()))if(d!==j.version&&d!==prev)fs.rmSync(path.join(contentRoot(),d),{recursive:true,force:true})}catch(e){}
  setTimeout(()=>{if(win&&!win.isDestroyed())win.loadFile(path.join(fin,'index.html'))},400);
  return true;
});
let quitting=false,health=null;
ipcMain.on('folio:flushed',()=>{quitting=true;if(win&&!win.isDestroyed())win.close()});
ipcMain.handle('folio:pending',()=>{
  rendererReady=true;clearTimeout(health);const f=pendingQ.shift()||null,rest=pendingQ.splice(0);
  if(rest.length)setTimeout(()=>rest.forEach(deliver),1500);
  return f;
});
function macMenu(){
  app.setAboutPanelOptions({applicationName:'Maktabati',applicationVersion:activeContent().version,version:''});
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {role:'appMenu'},
    {label:'Edit',submenu:[{role:'undo'},{role:'redo'},{type:'separator'},{role:'cut'},{role:'copy'},{role:'paste'},{role:'pasteAndMatchStyle'},{role:'delete'},{role:'selectAll'}]},
    {label:'View',submenu:[{role:'togglefullscreen'}]},
    {role:'windowMenu'}
  ]));
}
function create(){
  win=new BrowserWindow({width:1400,height:900,minWidth:720,minHeight:500,backgroundColor:'#0e1014',title:'Maktabati',
    icon:path.join(__dirname,'icon.png'),autoHideMenuBar:true,show:false,
    webPreferences:{preload:path.join(__dirname,'preload.js'),contextIsolation:true,sandbox:true,spellcheck:true}});
  if(IS_MAC)macMenu();else Menu.setApplicationMenu(null);
  quitting=false;rendererReady=false;
  win.once('ready-to-show',()=>{win.maximize();win.show()});
  win.on('close',e=>{if(quitting)return;e.preventDefault();quitting=true;win.webContents.send('folio:flush');setTimeout(()=>{if(win&&!win.isDestroyed())win.destroy()},15000)});
  win.loadFile(path.join(activeContent().dir,'index.html'));
  win.webContents.on('did-start-loading',()=>{rendererReady=false});
  const rollback=()=>{clearTimeout(health);const c=readCfg();if(c.contentVersion){c.badContent=c.contentVersion;delete c.contentVersion;writeCfg(c);if(win&&!win.isDestroyed())win.loadFile(path.join(__dirname,'index.html'))}};
  win.webContents.on('did-fail-load',(_e,code,_d,_u,isMain)=>{if(isMain&&code!==-3)rollback()});
  /* downloaded content that never says it started (folio:pending) within 30 s is rolled back; a page that already said so before its load event finished is fine */
  win.webContents.on('did-finish-load',()=>{clearTimeout(health);if(!rendererReady&&activeContent().dir!==__dirname)health=setTimeout(rollback,30000)});
  win.webContents.setWindowOpenHandler(({url})=>{if(/^https?:/i.test(url))shell.openExternal(url);return{action:'deny'}});
  win.webContents.on('will-navigate',(e,url)=>{
    /* the app may move between its own pages (index.html and classic/, the previous version); nothing else loads in the window */
    if(url.startsWith('file:')){try{const p=require('url').fileURLToPath(url),own=d=>{const r=path.relative(d,p);return !!r&&!r.startsWith('..')&&!path.isAbsolute(r)&&/\.html$/i.test(p)};if(own(activeContent().dir)||own(__dirname))return}catch(_){}}
    e.preventDefault();if(/^https?:/i.test(url))shell.openExternal(url)});
  win.webContents.on('before-input-event',(e,i)=>{
    if(i.type!=='keyDown')return;
    if(i.key==='F11'){win.setFullScreen(!win.isFullScreen());e.preventDefault()}
    if((i.control&&i.shift&&i.key.toLowerCase()==='i')||(IS_MAC&&i.meta&&i.alt&&i.code==='KeyI'))win.webContents.toggleDevTools();
  });
  win.webContents.session.on('will-download',(e,item)=>{
    item.setSaveDialogOptions({title:'Save',defaultPath:path.join(app.getPath('documents'),item.getFilename())});
  });
}
app.on('second-instance',(_e,argv)=>{
  const f=pdfFromArgv(argv);
  if(win&&!win.isDestroyed()){if(win.isMinimized())win.restore();win.focus()}
  deliver(f);
});
app.whenReady().then(async()=>{if(regGet('FreshInstall')==='1'){await wipeAll();regDel('FreshInstall')}create();
  const tell=async()=>{const u=await checkUpdate();if((u.state==='available'||u.state==='installer')&&win&&!win.isDestroyed())win.webContents.send('folio:update',u)};
  if(process.env.MAKTABATI_SMOKE)smoke(process.env.MAKTABATI_SMOKE);else{setTimeout(tell,6000);setInterval(tell,6*3600*1000)}
});
app.on('activate',()=>{if(!win||win.isDestroyed())create()});
/* build-machine check only: runs when MAKTABATI_SMOKE names an output folder */
async function smoke(out){
  fs.mkdirSync(out,{recursive:true});
  const log=s=>fs.appendFileSync(path.join(out,'smoke.txt'),s+'\n'),wait=ms=>new Promise(r=>setTimeout(r,ms));
  const js=s=>win.webContents.executeJavaScript(s,true).then(v=>JSON.stringify(v)).catch(e=>'ERR '+e.message);
  const shot=async n=>{try{const im=await win.webContents.capturePage();fs.writeFileSync(path.join(out,n+'.png'),im.toPNG());log('shot '+n+' '+JSON.stringify(im.getSize()))}catch(e){log('shot '+n+' failed '+e.message)}};
  try{
    log('platform '+process.platform+' '+process.arch+' electron '+process.versions.electron+' shell '+app.getVersion()+' content '+activeContent().version);
    log('menu '+JSON.stringify((Menu.getApplicationMenu()||{items:[]}).items.map(m=>m.label)));
    log('booksDir '+booksDir());
    await wait(9000);await shot('1-welcome');
    log('page '+await js("({platform:navigator.platform,bridge:typeof window.folioDesktop,pin:(document.querySelector('#onbPin span')||{}).textContent,title:document.title})"));
    await js("document.querySelectorAll('[data-onb=next]')[0].click()");await wait(800);
    await js("document.querySelectorAll('[data-onb=next]')[1].click()");await wait(800);
    await js("document.querySelector('[data-onb=done]').click()");await wait(2500);
    await shot('2-library');
    fs.writeFileSync(path.join(out,'ready'),'1');
    for(let i=0;i<40&&!fs.existsSync(path.join(out,'opened'));i++)await wait(1000);
    await wait(9000);await shot('3-opened-pdf');
    for(let i=0;i<20&&!fs.existsSync(path.join(out,'captured'));i++)await wait(1000);
    log('after open '+await js("({title:(document.querySelector('#fname')||document.querySelector('#bLib')||{}).textContent||'',home:!document.querySelector('#home')||document.querySelector('#home').hidden})"));
    log('shortcut label '+await js("(()=>{const m=document.createElement('div');document.body.appendChild(m);m.textContent='Undo (Ctrl+Z)';return new Promise(r=>setTimeout(()=>{const t=m.textContent;m.remove();r(t)},300))})()"));
  }catch(e){log('smoke error '+(e.stack||e))}
  log('done');app.exit(0);
}
app.on('window-all-closed',()=>app.quit());
