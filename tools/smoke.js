/* Maktabati smoke test: opens the web build in a real browser and walks the main flows.
   Fails on any uncaught page error or console error, or when a flow does not do what it should.

     python3 -m http.server 8199 --directory docs &
     node tools/smoke.js http://localhost:8199/

   Needs Playwright with Chromium (npm i playwright && npx playwright install chromium). */
const {chromium}=require('playwright');
const fs=require('fs'),os=require('os'),path=require('path');
const URL_=process.argv[2]||'http://localhost:8199/';
const BOOKS=path.join(__dirname,'..','docs','books');
const TMP=fs.mkdtempSync(path.join(os.tmpdir(),'mk-smoke-'));
let step='start';const errors=[];
const ok=(c,m)=>{if(!c)throw new Error('check failed: '+m)};
const log=m=>console.log('  ✓ '+m);
(async()=>{
 const browser=await chromium.launch();
 const ctx=await browser.newContext({acceptDownloads:true,viewport:{width:1300,height:850}});
 const p=await ctx.newPage();
 p.on('pageerror',e=>errors.push(`[${step}] page error: ${e.message}`));
 p.on('console',m=>{if(m.type()==='error'&&!/fonts\.g|Failed to load resource|ERR_|net::/.test(m.text()))errors.push(`[${step}] console: ${m.text()}`)});
 const isOpen=()=>p.evaluate(()=>!document.querySelector('#app').classList.contains('nodoc'));
 const waitOpen=()=>p.waitForFunction(()=>!document.querySelector('#app').classList.contains('nodoc')&&document.querySelector('#load').hidden,null,{timeout:45000});

 step='load';
 await p.goto(URL_);await p.waitForSelector('#onb',{state:'attached'});
 ok(await p.evaluate(()=>!!window.pdfjsLib&&!!window.PDFLib),'pdf.js and pdf-lib loaded');log('app loads, PDF engines present');

 step='onboarding';
 await p.evaluate(()=>{localStorage.setItem('folio.settings',JSON.stringify({setup:true,lang:'en'}))});
 await p.reload();await p.waitForTimeout(800);

 step='add books';
 await p.setInputFiles('#fileIn',[path.join(BOOKS,'kashf-ash-shubuhat.pdf'),path.join(BOOKS,'tajweed-level-1.pdf')]);
 await waitOpen();await p.waitForTimeout(1200);
 ok(await p.evaluate(()=>document.querySelectorAll('canvas').length>0),'a page canvas rendered');log('two books added, first one open and rendering');

 step='modes';
 for(const m of['continuous','single','book']){await p.evaluate(m=>document.querySelector(`[data-mode="${m}"]`).click(),m);await p.waitForTimeout(500)}
 await p.keyboard.press('ArrowRight');await p.waitForTimeout(900);
 log('reading modes and page turn');

 step='annotate';
 await p.evaluate(()=>{document.querySelector('#bEdit').click()});await p.waitForTimeout(300);
 await p.keyboard.press('p');
 const box=await p.evaluate(()=>{const r=[...document.querySelectorAll('.pg')].map(e=>e.getBoundingClientRect()).find(r=>r.width>100&&r.height>100);return r&&{x:r.x,y:r.y,w:r.width,h:r.height}});
 ok(box,'found a page on screen');
 await p.mouse.move(box.x+box.w*.3,box.y+box.h*.3);await p.mouse.down();
 for(let i=1;i<=10;i++)await p.mouse.move(box.x+box.w*(.3+i*.02),box.y+box.h*(.3+i*.01));
 await p.mouse.up();await p.waitForTimeout(700);
 const marks=()=>p.evaluate(()=>document.querySelectorAll('.pg svg.ann g[data-id]').length);
 ok(await marks()===1,'pen stroke drawn');
 await p.keyboard.press('Control+z');await p.waitForTimeout(300);ok(await marks()===0,'undo removes the stroke');
 await p.keyboard.press('Control+Shift+z');await p.waitForTimeout(600);ok(await marks()===1,'redo brings it back');
 log('pen stroke, undo, redo');

 step='export';
 await p.evaluate(()=>document.querySelector('#bRead').click());
 const [dl]=await Promise.all([p.waitForEvent('download',{timeout:60000}),p.keyboard.press('Control+s')]);
 const pdfPath=path.join(TMP,'out.pdf');await dl.saveAs(pdfPath);
 const head=fs.readFileSync(pdfPath).subarray(0,5).toString();ok(head==='%PDF-','export is a PDF');
 const pages=await p.evaluate(async b64=>{const bytes=Uint8Array.from(atob(b64),c=>c.charCodeAt(0));const d=await PDFLib.PDFDocument.load(bytes);return d.getPageCount()},fs.readFileSync(pdfPath).toString('base64'));
 ok(pages>0,'exported PDF has pages');log(`export with notes: ${pages} pages`);

 step='persist';
 await p.reload();await waitOpen();await p.waitForTimeout(1200);
 ok(await isOpen(),'last book reopens after reload');log('reload reopens the last book');

 step='arabic';
 await p.evaluate(()=>document.querySelector('#bLang').click());await p.waitForTimeout(400);
 ok(await p.evaluate(()=>document.querySelector('#app').dir==='rtl'),'Arabic switches to right to left');
 await p.evaluate(()=>document.querySelector('#bLang').click());log('Arabic and back');

 step='backup';
 await p.evaluate(()=>document.querySelector('#bClose').click());await p.waitForTimeout(800);
 await p.evaluate(()=>document.querySelector('#bSet').click());await p.waitForSelector('#sBackup');
 const [bk]=await Promise.all([p.waitForEvent('download'),p.click('#sBackup')]);
 const bkPath=path.join(TMP,bk.suggestedFilename());await bk.saveAs(bkPath);
 ok(fs.readFileSync(bkPath).subarray(0,16).toString()==='MAKTABATI-BACKUP','backup file format');
 await p.evaluate(()=>new Promise(r=>{const q=indexedDB.deleteDatabase('folio');q.onsuccess=q.onerror=q.onblocked=()=>r()}));
 await p.evaluate(()=>{localStorage.removeItem('folio.lastfp')});await p.reload();await p.waitForTimeout(1200);
 ok(await p.evaluate(()=>document.querySelectorAll('.tile').length)===0,'library empty after wipe');
 await p.setInputFiles('#bkIn',bkPath);await p.waitForSelector('.mbox .primary');await p.click('.mbox .primary');
 await p.waitForFunction(()=>document.querySelectorAll('.tile').length===2,null,{timeout:30000});
 log('backup, wipe and restore bring both books back');

 step='done';
 await browser.close();
 if(errors.length){console.error('\nErrors:\n'+errors.join('\n'));process.exit(1)}
 console.log('\nSmoke test passed.');
})().catch(e=>{console.error(`\nFailed at "${step}": ${e.message}`);if(errors.length)console.error(errors.join('\n'));process.exit(1)});
