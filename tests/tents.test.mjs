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
    TENT_BOOKING_OPEN:'1',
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
