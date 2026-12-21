import http from 'node:http';
import {makeDB} from './local-db.mjs';
import {handleAPI} from '../worker/index.js';
import fs from 'node:fs/promises';
import path from 'node:path';
const DB=makeDB(process.env.LOCAL_DB_PATH||'.local/ecstasy.sqlite');
const port=Number(process.env.API_PORT||8787);
const env={...process.env,DB,LOCAL_DEV:'1'};
const staticMode=process.argv.includes('--static');
const root=path.resolve('dist/client');
const mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.png':'image/png','.webp':'image/webp','.ttf':'font/ttf','.mp3':'audio/mpeg'};
const server=http.createServer(async(req,res)=>{
  try{
    const url=new URL(req.url,'http://'+req.headers.host);const parts=[];
    for await(const chunk of req){parts.push(chunk);if(parts.reduce((a,c)=>a+c.length,0)>15000){res.writeHead(413);res.end('Request too large');return}}
    if(url.pathname.startsWith('/api/')){
      const h=new Headers();for(const [k,v] of Object.entries(req.headers)){if(v!==undefined&&!k.startsWith('oai-authenticated-user-'))h.set(k,Array.isArray(v)?v.join(','):v)}
      h.set('x-local-client-ip',req.socket.remoteAddress||'local');
      const request=new Request(url,{method:req.method,headers:h,body:['GET','HEAD'].includes(req.method)?undefined:Buffer.concat(parts)});
      const pending=[];const resp=await handleAPI(request,env,{waitUntil(p){pending.push(p)}});
      res.writeHead(resp.status,Object.fromEntries(resp.headers));res.end(Buffer.from(await resp.arrayBuffer()));void Promise.allSettled(pending);return;
    }
    if(!staticMode){res.writeHead(404);res.end('Local API server. Open the Vite frontend.');return}
    let file=path.resolve(root,'.'+url.pathname);if(!file.startsWith(root+path.sep)&&file!==root){res.writeHead(403);res.end();return}
    if(['/','/admin','/tents'].includes(url.pathname)||/^\/(ticket|tent)\/[a-f0-9]{64}$/.test(url.pathname))file=path.join(root,'index.html');
    const data=await fs.readFile(file),h={'Content-Type':mime[path.extname(file)]||'application/octet-stream','Referrer-Policy':'no-referrer','Cache-Control':'no-store'};let status=200,output=data;
    if(path.extname(file)==='.mp3'){h['Accept-Ranges']='bytes';const r=req.headers.range?.match(/^bytes=(\d+)-(\d*)$/);if(r){const start=Number(r[1]),end=r[2]?Math.min(Number(r[2]),data.length-1):data.length-1;if(start>end){res.writeHead(416,{'Content-Range':'bytes */'+data.length});res.end();return}status=206;output=data.subarray(start,end+1);h['Content-Range']='bytes '+start+'-'+end+'/'+data.length;}}
    h['Content-Length']=String(output.length);res.writeHead(status,h);res.end(req.method==='HEAD'?undefined:output);
  }catch(e){res.writeHead(e.code==='ENOENT'?404:500);res.end(e.code==='ENOENT'?'Not found':'Local server error');console.error(e.message)}
});
server.listen(port,'127.0.0.1',()=>console.log('ECSTASY API listening at http://127.0.0.1:'+port));process.once('SIGINT',()=>server.close(()=>{DB.close();process.exit()}));
