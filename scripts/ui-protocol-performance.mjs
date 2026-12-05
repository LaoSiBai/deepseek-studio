import { chromium } from 'playwright-core';
import { browserPath, studioUrl } from './browser-config.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
const browser=await chromium.launch({executablePath:browserPath,headless:true});const results={};
try{
 for(const protocol of ['openai-chat','minimax-chat','deepseek-responses','anthropic-messages']){
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:2});const page=await context.newPage();await page.goto(studioUrl,{waitUntil:'networkidle'});
  await page.getByRole('button',{name:'设置',exact:true}).tap();const dialog=page.getByRole('dialog',{name:'连接设置'});await dialog.locator('.ds-advanced__block').filter({hasText:'协议'}).locator('select').selectOption(protocol);await dialog.getByRole('button',{name:'关闭连接设置'}).tap();
  const imageBytes=await page.evaluate(async()=>{const canvas=document.createElement('canvas');canvas.width=1200;canvas.height=1200;const ctx=canvas.getContext('2d'),image=ctx.createImageData(1200,1200);let seed=0x12345678;for(let i=0;i<image.data.length;i+=4){seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;image.data[i]=seed&255;image.data[i+1]=(seed>>>8)&255;image.data[i+2]=(seed>>>16)&255;image.data[i+3]=255;}ctx.putImageData(image,0,0);const blob=await new Promise(r=>canvas.toBlob(r,'image/png'));const data=new DataTransfer();data.items.add(new File([blob],'fixture.png',{type:'image/png'}));const input=document.querySelector('.ds-msg input[type=file][accept*=image]');input.files=data.files;input.dispatchEvent(new Event('change',{bubbles:true}));return blob.size;});
  await page.locator('.ds-msg .ds-image img').waitFor();await page.waitForTimeout(1500);
  const metrics=await page.evaluate(async()=>{const tasks=[];const observer=new PerformanceObserver(list=>list.getEntries().forEach(e=>tasks.push(Math.round(e.duration))));observer.observe({type:'longtask',buffered:false});const field=document.querySelector('.ds-msg textarea'),setter=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set,t=performance.now();for(let i=0;i<30;i++){setter.call(field,'x'.repeat(i+1));field.dispatchEvent(new Event('input',{bubbles:true}));await new Promise(r=>requestAnimationFrame(r));}const elapsedMs=Math.round(performance.now()-t);await new Promise(r=>setTimeout(r,300));observer.disconnect();return {elapsedMs,longTaskCount:tasks.length,longestTaskMs:Math.max(0,...tasks)};});
  results[protocol]={imageBytes,...metrics};await context.close();
 }
 console.log(JSON.stringify(results,null,2));if(process.env.PROTOCOL_PERF_OUTPUT){const out=path.resolve(process.env.PROTOCOL_PERF_OUTPUT);await mkdir(path.dirname(out),{recursive:true});await writeFile(out,JSON.stringify(results,null,2)+'\n')}
}finally{await browser.close()}
