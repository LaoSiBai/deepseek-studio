import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { browserPath } from './browser-config.mjs';
const url = process.env.STUDIO_URL || 'http://127.0.0.1:5300/';
const chrome = browserPath;
const browser = await chromium.launch({ executablePath: chrome, headless: true });
const stats = {};
async function open() { const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }); const page = await context.newPage(); await page.goto(url, { waitUntil: 'networkidle' }); return { context, page }; }
async function observe(page) { await page.evaluate(() => { window.__longs = []; window.__observer = new PerformanceObserver((list) => { for (const e of list.getEntries()) window.__longs.push(Math.round(e.duration)); }); window.__observer.observe({ type: 'longtask', buffered: false }); }); }
async function finish(page) { return page.evaluate(async () => { await new Promise((r) => setTimeout(r, 300)); window.__observer.disconnect(); return { longTaskCount: window.__longs.length, longestTaskMs: Math.max(0, ...window.__longs), longTaskTotalMs: window.__longs.reduce((a,b)=>a+b,0) }; }); }
try {
  {
    const {context,page} = await open();
    await page.waitForTimeout(350);
    await page.evaluate(() => {
      const workspace = JSON.parse(localStorage.getItem('dss.workspace.v1'));
      workspace.messages = Array.from({length:150}, (_,i) => ({id:'stress-'+i, role:'user', content:'上下文内容'.repeat(160)}));
      localStorage.setItem('dss.workspace.v1', JSON.stringify(workspace));
      const preset = {id:'p',name:'压力预设',createdAt:1,updatedAt:1,endpoint:workspace.endpoint,params:{},extraBody:'',messages:workspace.messages.slice(0,4)};
      localStorage.setItem('dss.presets.v1', JSON.stringify(Array.from({length:80},(_,i)=>({...preset,id:'p'+i}))));
      const record = {id:'r',at:1,label:'压力历史',endpoint:workspace.endpoint,params:{},extraBody:'',messages:workspace.messages.slice(0,2),status:200,durationMs:1,ttftMs:1,usage:null,finishReason:'stop',content:'x'.repeat(12000),reasoning:'',requestBody:'{}',stream:true};
      localStorage.setItem('dss.history.v1', JSON.stringify(Array.from({length:40},(_,i)=>({...record,id:'r'+i}))));
    });
    const loadStart=Date.now(); await page.reload({waitUntil:'networkidle'}); const loadMs=Date.now()-loadStart;
    assert.equal(await page.locator('.ds-msg').count(),150,'all messages preserved');
    await observe(page);
    const elapsedMs=await page.evaluate(async()=>{const el=document.querySelector('.ds-msg textarea');const setter=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set;const t=performance.now();for(let i=0;i<20;i++){setter.call(el,'x'.repeat(i+1));el.dispatchEvent(new Event('input',{bubbles:true}));await new Promise(r=>requestAnimationFrame(r));}return Math.round(performance.now()-t)});
    stats.contextHistory={loadMs,elapsedMs,...await finish(page)};
    assert.equal(await page.locator('.ds-msg textarea').first().inputValue(),'x'.repeat(20));
    await context.close();
  }
  {
    const {context,page}=await open();
    await page.locator('.ds-worktabs button').filter({hasText:'请求体'}).tap();
    const huge=JSON.stringify({model:'stress',messages:[],payload:'x'.repeat(1_000_000),revision:0});
    await page.locator('.ds-codearea').fill(huge); await page.waitForTimeout(700);
    await observe(page);
    const elapsedMs=await page.evaluate(async()=>{const el=document.querySelector('.ds-codearea');const setter=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set;const initial=el.value;const t=performance.now();for(let i=0;i<10;i++){setter.call(el,initial.replace('"revision":0', '"revision":'+i));el.dispatchEvent(new Event('input',{bubbles:true}));await new Promise(r=>requestAnimationFrame(r));}return Math.round(performance.now()-t)});
    stats.largeRaw={bytes:huge.length,elapsedMs,...await finish(page)};
    assert.match((await page.locator('.ds-codearea').inputValue()).slice(-30), /"revision":9/);
    await page.locator('.ds-codearea').evaluate((el) => {
      const cursor = el.value.indexOf('","revision"');
      el.focus(); el.setSelectionRange(cursor, cursor);
    });
    await observe(page);
    const typingStart = Date.now();
    for (let i = 0; i < 10; i += 1) await page.keyboard.insertText('x');
    stats.largeRawTyping={bytes:huge.length,elapsedMs:Date.now()-typingStart,...await finish(page)};
    assert.equal(JSON.parse(await page.locator('.ds-codearea').inputValue()).payload.length, 1_000_010);
    await context.close();
  }
  {
    const {context,page}=await open();
    const imageBytes = await page.evaluate(async () => {
      const canvas=document.createElement('canvas');canvas.width=700;canvas.height=700;
      const ctx=canvas.getContext('2d');const image=ctx.createImageData(700,700);let seed=0x98765432;
      for(let i=0;i<image.data.length;i+=4){seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;image.data[i]=seed&255;image.data[i+1]=(seed>>>8)&255;image.data[i+2]=(seed>>>16)&255;image.data[i+3]=255;}
      ctx.putImageData(image,0,0);const blob=await new Promise(r=>canvas.toBlob(r,'image/png'));
      const transfer=new DataTransfer();for(let i=0;i<3;i++)transfer.items.add(new File([blob],`fixture-${i}.png`,{type:'image/png'}));
      const input=document.querySelector('.ds-msg input[type=file][accept*=image]');input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));return blob.size;
    });
    await page.waitForFunction(()=>document.querySelectorAll('.ds-msg .ds-image img').length===3);await page.waitForTimeout(1200);
    await observe(page);
    const elapsedMs=await page.evaluate(async()=>{const el=document.querySelector('.ds-msg textarea');const setter=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set;const t=performance.now();for(let i=0;i<20;i++){setter.call(el,'x'.repeat(i+1));el.dispatchEvent(new Event('input',{bubbles:true}));await new Promise(r=>requestAnimationFrame(r));}return Math.round(performance.now()-t)});
    stats.multipleImages={count:3,imageBytes,elapsedMs,...await finish(page)};
    await page.locator('.ds-worktabs button').filter({hasText:'请求体'}).tap();
    const imageCount=await page.locator('.ds-codearea').evaluate(el=>JSON.parse(el.value).messages[0].content.filter(item=>item.type==='image_url').length);
    assert.equal(imageCount,3,'all image attachments remain in the request');
    await context.close();
  }
  {
    const {context,page}=await open();
    const frame='data: {"choices":[{"delta":{"content":"x"}}]}\n\n';
    const frameCount = Number(process.env.STRESS_FRAMES || 5000);
    const body=frame.repeat(frameCount)+'data: {"choices":[{"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
    await page.route('**/api/proxy', route=>route.fulfill({status:200,contentType:'text/event-stream',body}));
    await page.locator('.ds-msg textarea').first().fill('long stream');
    await observe(page);const start=Date.now();await page.locator('.ds-mobile-actions .ds-send').tap();
    await page.locator('.ds-response .ds-status').getByText('HTTP 200').waitFor({timeout:30000});
    stats.longStream={frames:frameCount,elapsedMs:Date.now()-start,...await finish(page)};
    await page.locator('.ds-response__tabs button').filter({hasText:'流式帧'}).tap();
    assert.equal(await page.locator('.ds-frame').count(),600,'only recent 600 frames rendered');
    assert.match(await page.locator('.ds-frames__cut').innerText(),/600/);
    assert.equal(Number(await page.locator('.ds-response__tabs button').filter({hasText:'流式帧'}).locator('.ds-tab__count').innerText()),frameCount+2,'all frame records are retained');
    await page.locator('.ds-response__tabs button').filter({hasText:'原始响应'}).tap();
    const rawFrameCount=await page.locator('.ds-response__body pre').evaluate(el=>(el.textContent.match(/data: /g)||[]).length);
    assert.equal(rawFrameCount,frameCount+2,'raw response retains every event');
    await context.close();
  }
  {
    const {context,page}=await open();
    const markdown=Array.from({length:500},(_,i)=>`## 标题 ${i}\n\n这是包含 **格式**、行内代码和说明的长响应段落 ${i}。`).join('\n\n');
    const event=JSON.stringify({choices:[{delta:{content:markdown},finish_reason:'stop'}]});
    await page.route('**/api/proxy',route=>route.fulfill({status:200,contentType:'text/event-stream',body:`data: ${event}\n\ndata: [DONE]\n\n`}));
    await page.locator('.ds-msg textarea').first().fill('long markdown');
    await observe(page);const start=Date.now();await page.locator('.ds-mobile-actions .ds-send').tap();
    await page.locator('.ds-response .ds-status').getByText('HTTP 200').waitFor({timeout:30000});
    await page.locator('.ds-response .ds-md h2').last().waitFor({timeout:30000});
    stats.longMarkdown={blocks:500,characters:markdown.length,elapsedMs:Date.now()-start,...await finish(page)};
    assert.equal(await page.locator('.ds-response .ds-md h2').count(),500,'long Markdown is rendered completely');
    assert.equal(await page.locator('.ds-response .ds-md h2').last().innerText(),'标题 499');
    await context.close();
  }
  console.log(JSON.stringify(stats,null,2));
  if(process.env.STRESS_OUTPUT){const out=path.resolve(process.env.STRESS_OUTPUT);await mkdir(path.dirname(out),{recursive:true});await writeFile(out,JSON.stringify(stats,null,2)+'\n');}
} finally {await browser.close()}
