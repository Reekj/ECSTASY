import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import test from 'node:test';
import {makeDB} from '../scripts/local-db.mjs';
import {handleAPI} from '../worker/index.js';

test('ticket proof, signed payments, unique tent IDs, notifications and private records', async t => {
  const DB = makeDB();
  t.after(()=>DB.close());
  const env = {
    DB, LOCAL_DEV:'1', LOCAL_ADMIN_TOKEN:'tent-test-organizer',
    TENT_BOOKING_OPEN:'1', TENT_PAYMENT_METHOD:'paystack',
    TENT_PUBLIC_ORIGIN:'https://fixture.example', PAYSTACK_SECRET_KEY:'synthetic-secret',
    BREVO_API_KEY:'synthetic-brevo', BREVO_SENDER_EMAIL:'organizer@example.com',
    TENT_BREVO_WHATSAPP:'1',
  };
  for (const [index,letter] of ['a','b','c'].entries()) {
    await DB.prepare(`INSERT INTO reservations (id,reference,token,name,email,phone,arrival_ack,privacy_ack,created_at,status)
      VALUES (?,?,?,?,?,?,1,1,?,?)`).bind('fixture-'+letter,'EYC-000000000'+index,String(index).repeat(64),'Fixture Buyer',
        letter+'@example.com','+234801234567'+(8+index)%10,new Date().toISOString(),letter==='c'?'cancelled':'confirmed').run();
  }
  const ticketTokens={a:'0'.repeat(64),b:'1'.repeat(64),c:'2'.repeat(64)};
  const jobs = [];
  const references = new Map();
  const payments = new Map();
  const emails = [];
  const whatsapps = [];
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    if (url.endsWith('/initialize')) {
      const initiation = JSON.parse(options.body);
      assert.equal(initiation.amount,'1500000');
      assert.equal(initiation.currency,'NGN');
      references.set(initiation.email, initiation.reference);
      return Response.json({status:true,data:{
        authorization_url:'https://checkout.paystack.com/'+initiation.reference, reference:initiation.reference,
      }});
    }
    if (url.includes('/verify/')) {
      const reference = url.split('/').pop();
      return Response.json({status:true,data:{
        reference, amount:1500000, currency:'NGN', status:'pending', ...payments.get(reference),
      }});
    }
    if (url.endsWith('/smtp/email')) {
      emails.push(JSON.parse(options.body));
      return Response.json({messageId:'fixture-email'});
    }
    if (url.endsWith('/v3/events')) {
      whatsapps.push(JSON.parse(options.body));
      return new Response(null,{status:204});
    }
    assert.fail('Unexpected provider request');
  });
  const request = (path,{method='GET',body,admin=false,headers={}}={})=>handleAPI(new Request('https://fixture.example'+path,{
    method,headers:{...(body?{'Content-Type':'application/json'}:{}),...(admin?{'x-ecstasy-local-admin':env.LOCAL_ADMIN_TOKEN}:{}),...headers},
    body:typeof body==='string'?body:body&&JSON.stringify(body),
  }),env,{waitUntil:job=>jobs.push(job)});
  const checkout = (letter,extra={})=>request('/api/tents/checkout',{
    method:'POST',body:{token:letter.repeat(64),ticketToken:ticketTokens[letter],
      amount:1500000,privacy:true,whatsapp:true,...extra},
  });
  const hook = (reference,secret=env.PAYSTACK_SECRET_KEY)=>{
    const body=JSON.stringify({event:'charge.success',data:{reference}});
    return request('/api/tents/webhook',{method:'POST',body,headers:{
      'x-paystack-signature':createHmac('sha512',secret).update(body).digest('hex'),
    }});
  };
  const check = letter=>request('/api/tents/'+letter.repeat(64)+'/verify',{method:'POST',body:{}});
  const receipt = async letter=>(await request('/api/tents/'+letter.repeat(64))).json();

  assert.equal((await checkout('f',{ticketToken:'3'.repeat(64),amount:5000})).status,409);
  assert.equal((await checkout('f',{ticketToken:'3'.repeat(64)})).status,403);
  assert.equal((await checkout('c')).status,403);
  const first=await checkout('a');
  assert.equal(first.status,201);
  assert.equal((await first.json()).tentId,null);
  assert.equal((await checkout('a')).status,200);
  const secondLetter='b';
  assert.equal((await checkout(secondLetter,{whatsapp:false})).status,201);
  const firstRef=references.get('a@example.com');
  const secondRef=references.get(secondLetter+'@example.com');
  assert.equal((await (await request('/api/tents/status')).json()).amount,1500000);
  assert.equal((await hook(firstRef,'incorrect')).status,401);
  assert.equal((await (await check('a')).json()).status,'pending');
  assert.equal((await request('/api/admin/tents/export')).status,401);
  assert.equal((await request('/api/tents/0001')).status,404);

  payments.set(secondRef,{status:'success',amount:5000});
  assert.equal((await (await check(secondLetter)).json()).status,'review');
  assert.equal((await receipt(secondLetter)).tentId,null);
  payments.set(firstRef,{status:'success'});
  const repeated=await Promise.all([hook(firstRef),hook(firstRef),check('a')]);
  assert.ok(repeated.every(response=>response.ok));
  await Promise.all(jobs);
  assert.equal((await receipt('a')).tentId,'0001');
  assert.equal((await receipt('a')).checkoutUrl,null);
  assert.equal((await receipt('a')).instructions,'Includes a bed, two pillows and a blanket.');
  assert.equal(emails.length,1);
  assert.match(emails[0].htmlContent,/Tent ID 0001/);
  assert.equal(whatsapps.length,1);
  assert.equal(whatsapps[0].identifiers.whatsapp_id,'+2348012345678');
  assert.equal(whatsapps[0].event_properties.tent_id,'0001');

  payments.set(secondRef,{status:'success'});
  assert.equal((await hook(secondRef)).status,200);
  await Promise.all(jobs);
  assert.equal((await receipt(secondLetter)).tentId,'0002');
  assert.equal(emails.length,2);
  assert.equal(whatsapps.length,1);
  const exportResponse=await request('/api/admin/tents/export',{admin:true});
  const csv=await exportResponse.text();
  assert.match(csv,/"0001","EYC-0000000000","Fixture Buyer"/);
  assert.match(csv,/"0002","EYC-0000000001","Fixture Buyer"/);
  assert.doesNotMatch(csv,/a{64}|b{64}|c{64}/);
});

test('WhatsApp requests update the ticket and manual approvals assign one ID per tent',async t=>{
  const DB=makeDB();
  t.after(()=>DB.close());
  const env={
    DB,LOCAL_DEV:'1',LOCAL_ADMIN_TOKEN:'tent-fixture-organizer',
    TENT_BOOKING_OPEN:'1',TENT_PAYMENT_METHOD:'whatsapp_transfer',
    TENT_PUBLIC_ORIGIN:'https://fixture.example',
    BREVO_API_KEY:'fixture-api',BREVO_SENDER_EMAIL:'organizer@example.com',TENT_BREVO_WHATSAPP:'1',
    PAYSTACK_SECRET_KEY:'must-never-be-used-for-bank-transfers',
  };
  const ticketToken='1'.repeat(64);
  await DB.prepare('INSERT INTO reservations(id,reference,token,name,email,phone,arrival_ack,privacy_ack,created_at) VALUES (?,?,?,?,?,?,1,1,?)')
    .bind('fixture-ticket','EYC-0000001234',ticketToken,'Test Buyer','buyer@example.com','+2348012345678',new Date().toISOString()).run();
  const sent=[];
  t.mock.method(globalThis,'fetch',async (url,{body})=>{
    assert.ok(url.endsWith('/smtp/email')||url.endsWith('/v3/events'));
    sent.push(JSON.parse(body));
    return url.endsWith('/smtp/email')?Response.json({messageId:'fixture-email'}):new Response(null,{status:204});
  });
  const request=(path,body,admin=false)=>handleAPI(new Request('https://fixture.example'+path,{
    method:body?'POST':'GET',body:body&&JSON.stringify(body),
    headers:{...(body?{'Content-Type':'application/json'}:{}),...(admin?{'x-ecstasy-local-admin':env.LOCAL_ADMIN_TOKEN}:{})},
  }),env);
  const urls=['a','b'].map(letter=>'/api/tents/'+letter.repeat(64));
  const destinations=['a','b'].map(letter=>'/api/admin/tents/'+letter.repeat(64)+'/approve-transfer');
  const resendEmail=letter=>'/api/admin/tents/'+letter.repeat(64)+'/email';
  const credit={bankReference:'BANK-CREDIT-00001',creditConfirmed:true};

  const checkout=(letter,overrides={})=>request('/api/tents/checkout',{
    token:letter.repeat(64),ticketToken,privacy:true,whatsapp:true,quantity:3,amount:4500000,...overrides,
  });
  const pass=async()=>(await request('/api/ticket/'+ticketToken)).json();
  const offer=async()=>(await request('/api/tents/status')).json();
  env.TENT_BREVO_WHATSAPP='0';
  const emailOnly=await offer();
  assert.equal(emailOnly.method,'whatsapp_transfer');
  assert.equal(emailOnly.whatsapp,false);
  env.TENT_BREVO_WHATSAPP='1';
  assert.equal((await offer()).whatsapp,true);
  assert.equal((await checkout('f',{ticketToken:'0'.repeat(64)})).status,403);
  assert.equal((await checkout('f',{ticketToken:undefined,ticketReference:'EYC-0000000000'})).status,403);
  assert.equal((await checkout('f',{ticketToken:undefined,ticketReference:'not a reference'})).status,400);
  assert.equal((await checkout('f',{quantity:0})).status,400);
  assert.equal((await checkout('f',{amount:1500000})).status,409);
  for(const letter of ['a','b']){
    const proof=letter==='a'?{ticketToken:undefined,ticketReference:' eyc-0000001234 '}:{};
    const response=await checkout(letter,proof);
    assert.equal(response.status,201);
    const booking=await response.json();
    assert.equal(booking.status,'pending');
    assert.deepEqual(booking.tentIds,[]);
    assert.equal(booking.checkoutUrl,null);
    assert.equal(booking.amount,4500000);
    const handoff=new URL(booking.whatsappUrl);
    assert.equal(handoff.origin,'https://wa.me');
    assert.equal(handoff.pathname,'/2349034737321');
    assert.equal(handoff.searchParams.get('text'),
      'Hi, I would like to book 3 tents for Ecstasy.\nBooking reference '+booking.reference+'.');
  }
  assert.equal((await checkout('a')).status,200);
  const pending=(await pass()).tentBookings;
  assert.equal(pending.length,2);
  assert.ok(pending.every(booking=>booking.status==='pending'&&booking.quantity===3&&booking.tentIds.length===0));
  assert.equal(sent.length,0);
  assert.equal((await request(resendEmail('a'),{},true)).status,409);
  assert.equal((await request(destinations[0],credit)).status,401);
  assert.equal((await request(destinations[0],{...credit,creditConfirmed:false},true)).status,400);
  assert.equal((await (await request(urls[0]+'/verify',{})).json()).status,'pending');

  const results=await Promise.all(destinations.map((url,index)=>request(url,{
    ...credit,bankReference:index===0?'bank credit 00001':credit.bankReference,
  },true)));
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  const winner=results.findIndex(response=>response.ok);
  const loser=1-winner;
  assert.match((await results[loser].json()).error,/already been used/);
  const paid=await (await request(urls[winner])).json();
  assert.deepEqual(paid.tentIds,['0001','0002','0003']);
  assert.equal(paid.whatsappUrl,null);
  assert.equal((await (await request(urls[loser])).json()).tentId,null);
  assert.equal(sent.length,2);
  assert.match(sent.find(message=>message.htmlContent).htmlContent,/Tent IDs 0001, 0002, 0003/);
  assert.equal(sent.find(message=>message.event_name).event_properties.tent_ids,'0001, 0002, 0003');
  assert.equal(sent.find(message=>message.event_name).event_properties.quantity,3);
  assert.equal((await request(destinations[winner],credit,true)).status,200);
  assert.equal(sent.length,2);
  // Turning delivery on in Preview still blocks a nonmatching test contact.
  env.VERCEL_ENV='preview';
  env.TENT_TEST_MODE='1';
  env.TENT_TEST_BREVO_KEY=env.BREVO_API_KEY;
  env.BREVO_API_KEY='';
  env.TENT_TEST_RECIPIENT_EMAIL='other@example.com';
  env.TENT_TEST_RECIPIENT_PHONE='+2348012345678';
  const next=await request(destinations[loser],{...credit,bankReference:'BANK-CREDIT-00002'},true);
  assert.deepEqual((await next.json()).tentIds,['0004','0005','0006']);
  assert.equal(sent.length,2);
  env.TENT_TEST_RECIPIENT_EMAIL='buyer@example.com';
  assert.equal((await request(destinations[loser],{...credit,bankReference:'BANK-CREDIT-00002'},true)).status,200);
  assert.equal(sent.length,4);
  assert.match(sent.find(message=>message.subject?.startsWith('[TEST]')).htmlContent,/Tent IDs 0004, 0005, 0006/);
  const originalEmail=sent.find(message=>message.subject?.startsWith('[TEST]'));
  const resendPath=resendEmail(['a','b'][loser]);
  const resend={requestId:'9c65c72f-9bc7-4b5d-8f7e-b3069ec21068'};
  assert.equal((await request(resendPath,resend)).status,401);
  const resends=await Promise.all([request(resendPath,resend,true),request(resendPath,resend,true)]);
  assert.deepEqual(resends.map(response=>response.status).sort(),[200,409]);
  assert.deepEqual(await resends.find(response=>response.ok).json(),{status:'submitted',tentIds:['0004','0005','0006']});
  assert.equal(sent.length,5);
  assert.deepEqual(sent[4].to,originalEmail.to);
  assert.equal(sent[4].htmlContent,originalEmail.htmlContent);
  assert.notEqual(sent[4].headers.idempotencyKey,originalEmail.headers.idempotencyKey);
  assert.deepEqual((await (await request(urls[loser])).json()).tentIds,['0004','0005','0006']);
  const tickets=(await pass()).tentBookings;
  assert.ok(tickets.every(booking=>booking.status==='paid'));
  assert.deepEqual(tickets.flatMap(booking=>booking.tentIds).sort(),['0001','0002','0003','0004','0005','0006']);
  const csv=await (await request('/api/admin/tents/export',undefined,true)).text();
  assert.match(csv,/BANKCREDIT00001/);
  assert.match(csv,/BANKCREDIT00002/);
  assert.match(csv,/0004,0005,0006/);
});

test('direct WhatsApp confirms every tent only after approval and a matching signed message', async t=>{
  const DB=makeDB();
  t.after(()=>DB.close());
  const env={
    DB, LOCAL_DEV:'1', LOCAL_ADMIN_TOKEN:'fixture-admin', TENT_BOOKING_OPEN:'1',
    TENT_PUBLIC_ORIGIN:'https://fixture.example', TENT_WHATSAPP_PROVIDER:'meta',
    WHATSAPP_CLOUD_APP_SECRET:'synthetic-meta', WHATSAPP_CLOUD_VERIFY_TOKEN:'fixture-verify',
    WHATSAPP_CLOUD_NUMBER:'15550123456', WHATSAPP_CLOUD_PHONE_ID:'123456789',
    WHATSAPP_CLOUD_ACCESS_TOKEN:'fixture-cloud-token',
  };
  const ticketToken='1'.repeat(64),bookingToken='2'.repeat(64);
  await DB.prepare('INSERT INTO reservations(id,reference,token,name,email,phone,arrival_ack,privacy_ack,created_at) VALUES (?,?,?,?,?,?,1,1,?)')
    .bind('fixture-ticket','EYC-F000000001',ticketToken,'Fixture Buyer','fixture@example.com','+2348012345678',new Date().toISOString()).run();
  const sent=[];
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    assert.equal(url,'https://graph.facebook.com/v27.0/123456789/messages');
    assert.equal(options.headers.Authorization,'Bearer fixture-cloud-token');
    sent.push(JSON.parse(options.body));
    return Response.json({messages:[{id:'wamid.fixture'}]});
  });
  const request=(path,data,headers={})=>handleAPI(new Request('https://fixture.example'+path,{
    method:data?'POST':'GET',body:data&&(typeof data==='string'?data:JSON.stringify(data)),
    headers:{'Content-Type':'application/json',...headers},
  }),env);
  const webhookPath='/api/tents/whatsapp-webhook';
  const handshake=await request(webhookPath+'?hub.mode=subscribe&hub.verify_token=fixture-verify&hub.challenge=1234');
  assert.equal(await handshake.text(),'1234');
  assert.equal((await request(webhookPath+'?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1234')).status,403);
  const checkout=await (await request('/api/tents/checkout',{
    token:bookingToken,ticketToken,quantity:3,amount:4500000,privacy:true,whatsapp:true,
  })).json();
  assert.equal(new URL(checkout.whatsappUrl).hostname,'wa.me');
  assert.equal(new URL(checkout.whatsappUrl).pathname,'/15550123456');
  const event=async (value,secret=env.WHATSAPP_CLOUD_APP_SECRET)=>{
    const body=JSON.stringify({object:'whatsapp_business_account',entry:[{changes:[{field:'messages',
      value:{metadata:{phone_number_id:env.WHATSAPP_CLOUD_PHONE_ID},...value}}]}]});
    return request(webhookPath,body,{'x-hub-signature-256':'sha256='+createHmac('sha256',secret).update(body).digest('hex')});
  };
  const inbound=(from,timestamp=Math.floor(Date.now()/1000))=>({messages:[{
    type:'text',from,timestamp:String(timestamp),text:{body:'Booking reference '+checkout.reference},
  }]});
  const approval=await request('/api/admin/tents/'+bookingToken+'/approve-transfer',
    {bankReference:'SYNTHETIC-CHANGE-1234',creditConfirmed:true},{'x-ecstasy-local-admin':env.LOCAL_ADMIN_TOKEN});
  assert.deepEqual((await approval.json()).tentIds,['0001','0002','0003']);
  const receipt=async()=>(await request('/api/tents/'+bookingToken)).json();
  assert.equal((await receipt()).whatsappStatus,'waiting_for_whatsapp');
  assert.equal((await event(inbound('2348012345678'),'wrong')).status,401);
  await event(inbound('2348012345679'));
  await event(inbound('2348012345678',Math.floor(Date.now()/1000)-86400));
  assert.equal(sent.length,0);

  const valid=inbound('2348012345678');
  await Promise.all([event(valid),event(valid)]);
  assert.equal(sent.length,1);
  assert.equal(sent[0].type,'text');
  assert.equal(sent[0].to,'2348012345678');
  assert.match(sent[0].text.body,/Tent IDs: 0001, 0002, 0003\./);
  assert.match(sent[0].text.body,/45,000/);
  assert.equal((await receipt()).whatsappStatus,'submitted');
  await event({statuses:[{status:'delivered',biz_opaque_callback_data:sent[0].biz_opaque_callback_data}]});
  await event({statuses:[{status:'failed',biz_opaque_callback_data:sent[0].biz_opaque_callback_data}]});
  assert.equal((await receipt()).whatsappStatus,'delivered');
});
