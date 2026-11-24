import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import ts from 'typescript';
import { chromium } from '@playwright/test';
import * as localCsp from '../lib/security/local-development-csp.ts';

test('configured scanner routes permit consented camera access and other routes deny it', async () => {
  const source=readFileSync(new URL('../next.config.ts',import.meta.url),'utf8');
  const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const exports={};
  new Function('require','exports','__dirname',compiled)(name=>{
    if(name==='./lib/security/local-development-csp') return localCsp;
    throw Error(`Unexpected config dependency ${name}`);
  },exports,process.cwd());
  const rules=await exports.default.headers();
  const server=createServer((request,response)=>{
    for(const rule of rules) if(rule.source==='/(.*)' || rule.source===request.url)
      for(const header of rule.headers) if(header.key==='Permissions-Policy') response.setHeader(header.key,header.value);
    response.setHeader('Content-Type','text/html');response.end('<!doctype html><title>Camera policy test</title>');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({headless:true,args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
  try {
    const context=await browser.newContext({permissions:['camera']});
    const page=await context.newPage();
    for(const route of ['/scan','/mobile/scan','/dashboard']) {
      await page.goto(`http://127.0.0.1:${server.address().port}${route}`);
      const result=await page.evaluate(async()=>{
        try { const stream=await navigator.mediaDevices.getUserMedia({video:true});const count=stream.getVideoTracks().length;stream.getTracks().forEach(track=>track.stop());return count; }
        catch(error) {return error.name;}
      });
      assert.equal(result,route==='/dashboard'?'NotAllowedError':1);
    }
  } finally {await browser.close();await new Promise(resolve=>server.close(resolve));}
});
