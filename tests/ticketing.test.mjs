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
 const state=await(await call(env,'/api/status')).json();assert.equal(state.remaining,state.capacity-1);
 env.DB.close();
});
test('concurrent registrations do not exceed 190 seats',async()=>{
 const env=envFor();await open(env);
 const responses=await Promise.all(Array.from({length:205},(_,i)=>book(env,i+1)));
 assert.equal(responses.filter(r=>r.status===201).length,190);
 assert.equal(responses.filter(r=>r.status===409).length,15);
 assert.equal((await responses.find(r=>r.status===409).json()).error,'All 190 passes have been reserved.');
 const {stats,attendees}=await(await call(env,'/api/admin/overview','GET',undefined,true)).json();
 assert.equal(stats.registered,190);assert.equal(stats.remaining,0);assert.equal(attendees.length,190);
 await call(env,'/api/admin/settings','POST',{open:false},true);
 const extend=(additional,admin=true,expectedCapacity=190)=>call(env,'/api/admin/capacity','POST',{additional,expectedCapacity},admin);
 assert.equal((await extend(2,false)).status,401);
 for(const invalid of [0,-1,1.5,'2',Number.MAX_SAFE_INTEGER]){
  assert.equal((await extend(invalid)).status,400);
 }
 const extensions=await Promise.all([extend(2),extend(2)]);
 assert.deepEqual(extensions.map(response=>response.status).sort(),[200,409]);
 assert.deepEqual(await(await call(env,'/api/status')).json(),{open:false,remaining:2,capacity:192});
 assert.equal((await book(env,206)).status,409);
 await open(env);
 const extra=await Promise.all([206,207,208].map(i=>book(env,i)));
 assert.equal(extra.filter(response=>response.status===201).length,2);
 const accepted=await extra.find(response=>response.status===201).json();
 assert.equal(accepted.ticket.event.capacity,192);
 assert.equal((await extra.find(response=>response.status===409).json()).error,'All 192 passes have been reserved.');
 assert.deepEqual(await(await call(env,'/api/status')).json(),{open:true,remaining:0,capacity:192});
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
 const mock=async(url,opts)=>{calls++;assert.equal(url,'https://api.resend.com/emails');const p=JSON.parse(opts.body);assert.deepEqual(p.to,[row.email]);assert.ok(p.html.includes('NIWA JETTY BEFORE 5 PM WAT'));assert.ok(!p.html.includes('Tent bookings are now open'));assert.ok(p.attachments[0].content.startsWith('JVBER'));return new Response(JSON.stringify({id:'test-mail-id'}),{status:200})};
 const mailEnv={...env,RESEND_API_KEY:'test',TICKET_FROM_EMAIL:'ECSTASY <test@example.com>'};
 await Promise.all([delivery(mailEnv,row,'https://event.example',mock),delivery(mailEnv,row,'https://event.example',mock)]);
 assert.equal(calls,1);
 assert.equal((await (await call(env,'/api/ticket/'+t.token)).json()).emailStatus,'sent');
 assert.equal((await call(env,'/api/admin/export')).status,401);
 const csv=await(await call(env,'/api/admin/export','GET',undefined,true)).text();assert.ok(csv.includes('test1@example.com'));assert.ok(csv.includes("'"+row.phone));
 assert.equal((await call(env,'/api/admin/reservations/'+row.id+'/cancel','POST',{},true)).status,200);
 assert.equal((await (await call(env,'/api/admin/scan','POST',{code:t.reference},true)).json()).result,'cancelled');
 assert.equal((await call(env,'/api/ticket/'+t.token+'/pass.pdf')).status,410);
 const status=await (await call(env,'/api/status')).json();
 assert.equal(status.remaining,status.capacity);
 env.DB.close()
});

test('Brevo sends the pass and the organizer alert to multiple inboxes with independent retries',async t=>{
 const organizer='organizer@example.com';
 const coOrganizer='co-organizer@example.com';
 const env={...envFor(),BREVO_API_KEY:'test',BREVO_SENDER_EMAIL:'rave@example.com',TICKET_NOTIFY_EMAIL:`${organizer}, ${coOrganizer}, ORGANIZER@EXAMPLE.COM`,
  TENT_BOOKING_OPEN:'1',TENT_PAYMENT_METHOD:'whatsapp_transfer',TENT_PUBLIC_ORIGIN:'https://event.example'};
 t.after(()=>env.DB.close());
 const requests=[];
 let failAlert=true;
 const mock=t.mock.method(globalThis,'fetch',async(url,options)=>{
  assert.equal(url,'https://api.brevo.com/v3/smtp/email');
  assert.equal(options.headers['api-key'],'test');
  const mail=JSON.parse(options.body);
  assert.equal(mail.sender.email,env.BREVO_SENDER_EMAIL);
  assert.match(mail.headers.idempotencyKey,/^[a-f0-9]{32}$/);
  requests.push(mail);
  if(mail.to[0].email===organizer&&failAlert)return new Response('{}',{status:503});
  return Response.json({messageId:'test-mail-id'},{status:201});
 });

 await open(env);
 const booking=await book(env);
 assert.equal(booking.status,201);
 const {ticket}=await booking.json();
 const attendee=requests.find(mail=>mail.to[0].email===reg().email);
 const alert=requests.find(mail=>mail.to[0].email===organizer);
 assert.deepEqual(alert.to,[{email:organizer}]);
 assert.deepEqual(alert.bcc,[{email:coOrganizer}]);
 assert.equal(attendee.bcc,undefined);
 assert.ok(attendee.htmlContent.includes('/ticket/'+ticket.token));
 assert.ok(attendee.htmlContent.includes(ticket.reference));
 assert.match(attendee.htmlContent,/Tent bookings are now open/);
 assert.match(attendee.htmlContent,/href="https:\/\/event\.example\/tents"/);
 assert.match(attendee.htmlContent,/₦15,000\.00/);
 assert.match(attendee.htmlContent,/Continue to WhatsApp/);
 assert.match(attendee.htmlContent,/unique ID for each tent/);
 assert.equal(attendee.attachment[0].name,ticket.reference+'.pdf');
 assert.ok(attendee.attachment[0].content.startsWith('JVBER'));
 assert.ok(alert.htmlContent.includes(reg().name));
 assert.ok(alert.htmlContent.includes(ticket.reference));
 assert.ok(!alert.htmlContent.includes(ticket.token));
 assert.ok(!alert.htmlContent.includes('Tent bookings are now open'));
 assert.equal(alert.attachment,undefined);
 assert.notEqual(alert.headers.idempotencyKey,attendee.headers.idempotencyKey);

 const overview=async()=> (await call(env,'/api/admin/overview','GET',undefined,true)).json();
 const {attendees:[row]}=await overview();
 assert.equal(row.email_status,'sent');
 assert.equal(row.organizer_email_status,'failed');
 assert.equal((await book(env)).status,409);
 const retry='/api/admin/reservations/'+row.id+'/retry-organizer-email';
 assert.equal((await call(env,retry,'POST',{})).status,401);
 assert.equal(mock.mock.callCount(),2);
 failAlert=false;
 await Promise.all([call(env,retry,'POST',{},true),call(env,retry,'POST',{},true)]);
 assert.equal(mock.mock.callCount(),3);
 assert.equal(requests[2].headers.idempotencyKey,alert.headers.idempotencyKey);
 assert.equal((await overview()).attendees[0].organizer_email_status,'sent');
});
