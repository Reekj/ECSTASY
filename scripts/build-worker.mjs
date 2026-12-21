import fs from 'node:fs/promises';
import path from 'node:path';
import {build} from 'esbuild';
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.webp':'image/webp','.png':'image/png','.ttf':'font/ttf','.mp3':'audio/mpeg','.svg':'image/svg+xml','.woff2':'font/woff2'};
const assetMap={};
async function walk(p,root){for(const e of await fs.readdir(p,{withFileTypes:true})){const file=path.join(p,e.name);if(e.isDirectory())await walk(file,root);else assetMap['/'+path.relative(root,file).replaceAll(path.sep,'/')]=[mime[path.extname(file)]||'application/octet-stream',(await fs.readFile(file)).toString('base64')]}}
await walk('dist/client','dist/client');
const code=`import {handleAPI} from './worker/index.js';
const assets=${JSON.stringify(assetMap)};
const security={'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Frame-Options':'SAMEORIGIN'};
function bytes(s){const raw=atob(s);return Uint8Array.from(raw,c=>c.charCodeAt(0))}
export default {async fetch(req,env,ctx){const path=new URL(req.url).pathname;
if(path==='/api'||path.startsWith('/api/'))return handleAPI(req,env,ctx);
if(req.method!=='GET'&&req.method!=='HEAD')return new Response('Method not allowed',{status:405});
if(path.startsWith('/assets/')&&!assets[path])return new Response('Not found',{status:404});
if(!assets[path]&&path!=='/'&&path!=='/admin'&&path!=='/tents'&&!/^\\/(?:ticket|tent)\\/[a-f0-9]{64}$/.test(path))return new Response('Not found',{status:404});
const entry=assets[path]||assets['/index.html'];const h={...security,'Content-Type':entry[0],'Cache-Control':path.startsWith('/assets/')?'public,max-age=3600':'no-store'};
if(!path.startsWith('/assets/'))h['X-Robots-Tag']='noindex, nofollow';
const data=bytes(entry[1]);let status=200,body=data;
const range=req.headers.get('range');if(range&&entry[0].startsWith('audio/')){const m=range.match(/^bytes=(\\d+)-(\\d*)$/);if(m){const start=Number(m[1]),end=m[2]?Math.min(Number(m[2]),data.length-1):data.length-1;if(start<=end){body=data.slice(start,end+1);status=206;h['Content-Range']='bytes '+start+'-'+end+'/'+data.length;h['Accept-Ranges']='bytes';}}}
h['Content-Length']=String(body.length);return new Response(req.method==='HEAD'?null:body,{status,headers:h})}};
`;
await fs.mkdir('dist/server',{recursive:true});
await build({stdin:{contents:code,resolveDir:process.cwd(),sourcefile:'worker-entry.js'},bundle:true,platform:'browser',format:'esm',target:'es2022',minify:true,outfile:'dist/server/index.js',logLevel:'info'});
await fs.mkdir('dist/.openai',{recursive:true});
await fs.copyFile('.openai/hosting.json','dist/.openai/hosting.json');
const m=await import(path.resolve('dist/server/index.js'));if(typeof m.default.fetch!=='function')throw new Error('Invalid worker build.');
