import puppeteer from "puppeteer-core";
import fs from "node:fs";
const EDGE="C:\\\\Program Files (x86)\\\\Microsoft\\\\Edge\\\\Application\\\\msedge.exe";
const b=await puppeteer.launch({executablePath:EDGE,headless:"new",args:["--no-sandbox"],defaultViewport:{width:1440,height:900}});
const p=await b.newPage();
await p.goto("http://localhost:5173/dialogue",{waitUntil:"networkidle2",timeout:60000});
await p.waitForSelector('textarea[aria-label="输入创作问题或指令"]',{timeout:30000});
await new Promise(r=>setTimeout(r,1500));
const cards=await p.evaluate(()=>Array.from(document.querySelectorAll(".saios-subcard.is-clickable")).slice(0,8).map(c=>c.textContent.slice(0,30)));
console.log("cards",cards);
await p.evaluate(()=>{const c=Array.from(document.querySelectorAll(".saios-subcard.is-clickable")).find(x=>x.textContent.includes("小说界面任务")); c?.click();});
await new Promise(r=>setTimeout(r,1500));
const info=await p.evaluate(()=>{
  const card=document.querySelector('[aria-label^="多步骤任务"]');
  return {bodyHas:document.body.innerText.includes("冲突依据"), cardText:card?.innerText?.slice(0,300), details:Array.from(document.querySelectorAll("details")).map(d=>({open:d.open, text:d.innerText.slice(0,40)}))};
});
console.log(JSON.stringify(info,null,1));
await p.screenshot({path:"D:\\\\software\\\\code\\\\ideas\\\\yuncai\\\\.tmp\\\\debug-novel-card.png"});
await b.close();
