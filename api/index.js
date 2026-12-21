// Vercel Function: every /api/* request is rewritten here (see vercel.json).
import {waitUntil} from '@vercel/functions';
import {handleAPI} from '../worker/index.js';
import {getDB} from '../lib/turso-db.js';

async function handle(request){
  const url=new URL(request.url);
  const sub=url.searchParams.get('__path');
  url.searchParams.delete('__path');
  if(sub!==null)url.pathname='/api/'+sub.replace(/^\/+/,'');
  const init={method:request.method,headers:request.headers};
  if(!['GET','HEAD'].includes(request.method)){init.body=await request.arrayBuffer();}
  const req=new Request(url,init);
  const env={...process.env};
  const testMode=env.VERCEL_ENV==='preview'&&env.TENT_TEST_MODE==='1';
  if(testMode){
    // Keep preview delivery restricted to tent confirmations for an exact test contact.
    env.TENT_TEST_BREVO_KEY=env.BREVO_API_KEY;
    env.BREVO_API_KEY='';
    env.RESEND_API_KEY='';
  }
  let DB=null;
  try{DB=await getDB(testMode);}catch(e){console.error('Database connection failed:',e?.name||'Error');}
  return handleAPI(req,{...env,DB},{waitUntil});
}
export const GET=handle,POST=handle,PUT=handle,PATCH=handle,DELETE=handle,HEAD=handle;
