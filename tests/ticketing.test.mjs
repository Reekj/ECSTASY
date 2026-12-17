import test from 'node:test';
import assert from 'node:assert/strict';
import {makeDB} from '../scripts/local-db.mjs';
import {handleAPI,delivery} from '../worker/index.js';
import {PDFDocument} from 'pdf-lib';
import jsQR from 'jsqr';
const envFor=()=>({DB:makeDB(),LOCAL_DEV:'1',LOCAL_ADMIN_TOKEN:'test-secret'});
const call=async(env,route,method='GET',data,admin=false,ip='127.0.0.1',extraHeaders={})=>{
  const headers={'cf-connecting-ip':ip,...extraHeaders};
  if(data!==undefined)headers['content-type']='application/json';
  if(admin)headers['x-ecstasy-local-admin']='test-secret';
  return handleAPI(new Request('https://event.example'+route,{method,headers,body:data===undefined?undefined:JSON.stringify(data)}),env);
};
const reg=(i=1)=>({name:'Test Attendee '+i,email:'test'+i+'@example.com',phone:'+234805'+String(i).padStart(7,'0'),ack:true,privacy:true});
const open=env=>call(env,'/api/admin/settings','POST',{open:true},true);
const book=(env,i=1)=>call(env,'/api/register','POST',reg(i),false,'10.1.0.'+(i%250+1));
test('private admin, closed registration, validation and duplicate safeguards',async()=>{
 const env=envFor();
 assert.equal((await call(env,'/api/admin/overview')).status,401);
 assert.equal((await book(env)).status,409);
 assert.equal((await open(env)).status,200);
 assert.equal((await call(env,'/api/register','POST',{...reg(1),privacy:false})).status,400);
 assert.equal((await call(env,'/api/register','POST',reg(1),false,'1.2.3.4',{origin:'https://other.example'})).status,403);
 const r=await book(env);assert.equal(r.status,201);
 const t=(await r.json()).ticket;assert.equal(t.token.length,64);assert.equal(t.emailStatus,'not_configured');
 assert.equal((await call(env,'/api/register','POST',{...reg(2),email:'TEST1@EXAMPLE.COM'})).status,409);
 assert.equal((await call(env,'/api/register','POST',{...reg(3),phone:'08050000001'})).status,409);
 const state=await(await call(env,'/api/status')).json();assert.equal(state.remaining,84);
 env.DB.close();
});
test('concurrent registrations do not exceed 85 seats',async()=>{
 const env=envFor();await open(env);
 const responses=await Promise.all(Array.from({length:100},(_,i)=>book(env,i+1)));
 assert.equal(responses.filter(r=>r.status===201).length,85);
 assert.equal(responses.filter(r=>r.status===409).length,15);
 const {stats,attendees}=await(await call(env,'/api/admin/overview','GET',undefined,true)).json();
 assert.equal(stats.registered,85);assert.equal(stats.remaining,0);assert.equal(attendees.length,85);
 env.DB.close();
});
test('QR decodes correctly, PDF downloads, and concurrent check-in is single use',async()=>{
 const env=envFor();await open(env);
 const t=(await (await book(env)).json()).ticket;
 const qr=await call(env,'/api/ticket/'+t.token+'/qr.svg');assert.equal(qr.status,200);
 const svg=await qr.text();const size=Number(svg.match(/viewBox="0 0 (\d+) \d+"/)[1]),scale=5,w=size*scale;
 const rgba=new Uint8ClampedArray(w*w*4).fill(255);
 for(const m of svg.matchAll(/M(\d+) (\d+)h1v1h-1z/g)){const x=Number(m[1])*scale,y=Number(m[2])*scale;for(let j=0;j<scale;j++)for(let i=0;i<scale;i++){const off=((y+j)*w+x+i)*4;rgba[off]=rgba[off+1]=rgba[off+2]=0}}
 assert.equal(jsQR(rgba,w,w).data,'ECSTASY:'+t.token);
 const p=await call(env,'/api/ticket/'+t.token+'/pass.pdf');assert.equal(p.status,200);assert.equal((await PDFDocument.load(await p.arrayBuffer())).getPageCount(),1);
 assert.equal((await call(env,'/api/admin/scan','POST',{code:t.token})).status,401);
 const scans=await Promise.all([call(env,'/api/admin/scan','POST',{code:'ECSTASY:'+t.token},true),call(env,'/api/admin/scan','POST',{code:t.reference},true)]);
 const statuses=await Promise.all(scans.map(r=>r.json()));assert.deepEqual(statuses.map(s=>s.result).sort(),['already','valid']);
 const row=(await (await call(env,'/api/admin/overview','GET',undefined,true)).json()).attendees[0];
 assert.equal((await call(env,'/api/admin/reservations/'+row.id+'/cancel','POST',{},true)).status,409);
 env.DB.close();
});
test('cancellation, CSV export and email sending payload (mock provider)',async()=>{
 const env=envFor();await open(env);
 const t=(await(await book(env)).json()).ticket;
 const row=await env.DB.prepare('SELECT * FROM reservations WHERE token=?').bind(t.token).first();
 let calls=0;
 const mock=async(url,opts)=>{calls++;assert.equal(url,'https://api.resend.com/emails');const p=JSON.parse(opts.body);assert.deepEqual(p.to,[row.email]);assert.ok(p.html.includes('NIWA JETTY BEFORE 5 PM WAT'));assert.ok(p.attachments[0].content.startsWith('JVBER'));return new Response(JSON.stringify({id:'test-mail-id'}),{status:200})};
 const mailEnv={...env,RESEND_API_KEY:'test',TICKET_FROM_EMAIL:'ECSTASY <test@example.com>'};
 await Promise.all([delivery(mailEnv,row,'https://event.example',mock),delivery(mailEnv,row,'https://event.example',mock)]);
 assert.equal(calls,1);
 assert.equal((await (await call(env,'/api/ticket/'+t.token)).json()).emailStatus,'sent');
 assert.equal((await call(env,'/api/admin/export')).status,401);
 const csv=await(await call(env,'/api/admin/export','GET',undefined,true)).text();assert.ok(csv.includes('test1@example.com'));assert.ok(csv.includes("'"+row.phone));
 assert.equal((await call(env,'/api/admin/reservations/'+row.id+'/cancel','POST',{},true)).status,200);
 assert.equal((await (await call(env,'/api/admin/scan','POST',{code:t.reference},true)).json()).result,'cancelled');
 assert.equal((await call(env,'/api/ticket/'+t.token+'/pass.pdf')).status,410);
 assert.equal((await (await call(env,'/api/status')).json()).remaining,85);
 env.DB.close()
});
