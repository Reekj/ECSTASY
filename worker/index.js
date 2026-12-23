import QRCode from 'qrcode';
import {PDFDocument,StandardFonts,rgb} from 'pdf-lib';
import {EVENT} from './event.js';
import {LOGO_PNG_BASE64} from './logo.js';
import {emailConfigured,sendEmail} from './email.js';
import {tentAPI,tentAdmin,tentBookingEmail,ticketTentBookings} from './tents.js';
const headers = {'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex, nofollow'};
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{...headers,'Content-Type':'application/json; charset=utf-8'}});
const fail=(message,status=400)=>json({error:message},status);
const time=()=>new Date().toISOString();
const bytesHex=n=>Array.from(crypto.getRandomValues(new Uint8Array(n)),x=>x.toString(16).padStart(2,'0')).join('');
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const safePDF=s=>String(s).normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[^\x20-\x7e]/g,'?');
function adminToken(env){
  if(env.ADMIN_TOKEN&&String(env.ADMIN_TOKEN).length>=16)return String(env.ADMIN_TOKEN);
  if(env.LOCAL_DEV==='1'&&env.LOCAL_ADMIN_TOKEN)return String(env.LOCAL_ADMIN_TOKEN);
  return '';
}
function sameSecret(a,b){if(a.length!==b.length)return false;let d=0;for(let i=0;i<a.length;i++)d|=a.charCodeAt(i)^b.charCodeAt(i);return d===0;}
function auth(req,env){
  const token=adminToken(env),given=req.headers.get('x-ecstasy-local-admin')||'';
  if(token&&given&&sameSecret(given,token))return env.LOCAL_DEV==='1'?'Local organizer':'Organizer';
  const uid=req.headers.get('oai-authenticated-user-id');
  const email=req.headers.get('oai-authenticated-user-email')?.trim().toLowerCase();
  const allow=String(env.ADMIN_EMAILS||'').split(',').map(s=>s.trim().toLowerCase()).filter(Boolean);
  return uid&&email&&allow.includes(email)?email:null;
}
function noCrossOrigin(req){const origin=req.headers.get('origin');return !origin||origin===new URL(req.url).origin;}
async function body(req){
  if(!noCrossOrigin(req))throw Object.assign(new Error('Origin not allowed.'),{status:403});
  if(!req.headers.get('content-type')?.includes('application/json'))throw Object.assign(new Error('Expected JSON.'),{status:415});
  const len=Number(req.headers.get('content-length')||0);
  if(len>12000)throw Object.assign(new Error('Request too large.'),{status:413});
  const raw=await req.text(); if(raw.length>12000)throw Object.assign(new Error('Request too large.'),{status:413});
  let data;try{data=JSON.parse(raw)}catch{throw Object.assign(new Error('Invalid request.'),{status:400})}
  if(!data||typeof data!=='object'||Array.isArray(data))throw Object.assign(new Error('Invalid request.'),{status:400});
  return data;
}
function normalized(p){
  const name=typeof p.name==='string'?p.name.trim().replace(/\s+/g,' '):'';
  const email=typeof p.email==='string'?p.email.trim().toLowerCase():'';
  let phone=typeof p.phone==='string'?p.phone.trim().replace(/[\s().-]/g,''):'';
  if(/^0[789]\d{9}$/.test(phone))phone='+234'+phone.slice(1);
  else if(/^234\d{10}$/.test(phone))phone='+'+phone;
  else if(phone.startsWith('00'))phone='+'+phone.slice(2);
  if(name.length<2||name.length>100||/[\x00-\x1f\x7f]/.test(name))return {error:'Enter your full name.'};
  if(email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return {error:'Enter a valid email address.'};
  if(!/^\+[1-9]\d{7,14}$/.test(phone))return {error:'Use a valid phone number with country code, e.g. +234.'};
  if(p.ack!==true||p.privacy!==true)return {error:'Please acknowledge the arrival deadline and data use notice.'};
  if(p.website)return {error:'Unable to complete registration.'};
  return {name,email,phone};
}
const organizerEmails=env=>[...new Set((env.TICKET_NOTIFY_EMAIL||'').split(',').map(email=>email.trim().toLowerCase()).filter(Boolean))];
const organizerEmailConfigured=env=>emailConfigured(env)&&organizerEmails(env).length>0;
const capacitySql='COALESCE((SELECT capacity FROM event_capacity WHERE id=1), ?)';
async function getStats(db){
  const row=await db.prepare(`
    SELECT COUNT(*) AS total, COUNT(checked_in_at) AS checked_in,
      ${capacitySql} AS capacity,
      (SELECT registration_open FROM event_settings WHERE id=1) AS registration_open
    FROM reservations WHERE status='confirmed'
  `).bind(EVENT.capacity).first();
  const capacity=Number(row.capacity), registered=Number(row.total);
  return {capacity,registered,checkedIn:Number(row.checked_in),remaining:Math.max(0,capacity-registered),open:Boolean(row.registration_open)};
}
async function dbTicket(db,token){
  if(!/^[a-f0-9]{64}$/.test(token))return null;
  return db.prepare(`SELECT *, ${capacitySql} AS event_capacity FROM reservations WHERE token=?`).bind(EVENT.capacity,token).first();
}
function publicTicket(row){return {name:row.name,reference:row.reference,token:row.token,status:row.status,checkedIn:Boolean(row.checked_in_at),emailStatus:row.email_status,createdAt:row.created_at,event:{...EVENT,capacity:Number(row.event_capacity)}};}
function qrMatrix(token){return QRCode.create('ECSTASY:'+token,{errorCorrectionLevel:'M'}).modules;}
function qrSvg(token){
  const m=qrMatrix(token), size=m.size, pad=4, n=size+pad*2;let path='';
  for(let r=0;r<size;r++)for(let c=0;c<size;c++)if(m.get(r,c))path+='M'+(c+pad)+' '+(r+pad)+'h1v1h-1z';
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+n+' '+n+'" shape-rendering="crispEdges"><rect width="'+n+'" height="'+n+'" fill="#fff"/><path d="'+path+'" fill="#000"/></svg>';
}
async function ticketPDF(row){
  const doc=await PDFDocument.create();doc.setTitle('ECSTASY RAVE — '+row.reference);doc.setAuthor('ECSTASY RAVE');
  const page=doc.addPage([420,650]);const bold=await doc.embedFont(StandardFonts.HelveticaBold),regular=await doc.embedFont(StandardFonts.Helvetica);
  const orange=rgb(1,.294,0),black=rgb(.035,.035,.035),mint=rgb(.86,.92,.87),cream=rgb(.965,.93,.85);
  page.drawRectangle({x:0,y:0,width:420,height:650,color:mint});
  page.drawRectangle({x:0,y:449,width:420,height:201,color:orange});
  const t=(text,x,y,size=12,font=regular,color=black)=>page.drawText(safePDF(text),{x,y,size,font,color});
  t('ECSTASY',27,575,48,bold);t('A MULTISENSORY RAVE EXPERIENCE',30,548,12,bold);
  page.drawRectangle({x:306,y:569,width:87,height:64,color:cream});const logo=await doc.embedPng(Uint8Array.from(atob(LOGO_PNG_BASE64),c=>c.charCodeAt(0)));page.drawImage(logo,{x:312,y:579,width:75,height:75*logo.height/logo.width});
  t('GENERAL ADMISSION  /  ADMIT ONE',30,486,15,bold);t('COMPLIMENTARY ACCESS',30,466,10,bold);
  t('ATTENDEE',30,423,10,bold);const name=safePDF(row.name);let nameSize=20;while(bold.widthOfTextAtSize(name,nameSize)>360&&nameSize>10)nameSize--;
  t(name,30,398,nameSize,bold);t(EVENT.date,30,372,13,bold);t('Lighthouse Beach, Tarkwa Bay, Lagos',30,353,12);
  t('ARRIVE AT NIWA JETTY BEFORE 5 PM WAT',30,323,13,bold);t('Boat transfer to Tarkwa Bay. Rave starts at 9 PM WAT.',30,303,10);
  const m=qrMatrix(row.token),dim=172,mod=dim/(m.size+8),x=124,y=86;
  page.drawRectangle({x,y,width:dim,height:dim,color:rgb(1,1,1)});
  for(let r=0;r<m.size;r++)for(let c=0;c<m.size;c++)if(m.get(r,c))page.drawRectangle({x:x+(c+4)*mod,y:y+dim-(r+5)*mod,width:mod+.01,height:mod+.01,color:black});
  t(row.reference,148,62,12,bold);t('Present this unique QR code at entry. One scan per pass.',30,35,10);t('Keep your ticket private. Late arrivals may miss transfer.',30,21,9);
  return doc.save();
}
const toB64=bytes=>{let s='';for(let i=0;i<bytes.length;i+=4096)s+=String.fromCharCode(...bytes.subarray(i,i+4096));return btoa(s);};
async function delivery(env,row,origin,fetcher=fetch){
  if(!emailConfigured(env)){
    await env.DB.prepare("UPDATE reservations SET email_status='not_configured',email_updated_at=? WHERE id=? AND email_status!='sent'").bind(time(),row.id).run();return;
  }
  const claimed=await env.DB.prepare("UPDATE reservations SET email_status='sending', email_attempts=email_attempts+1,email_updated_at=?,email_error=NULL WHERE id=? AND status='confirmed' AND (email_status IN ('pending','failed','not_configured') OR (email_status='sending' AND email_updated_at<?))").bind(time(),row.id,new Date(Date.now()-180000).toISOString()).run();
  if(!claimed.meta?.changes)return;
  try{
    const pdf=await ticketPDF(row);const url=origin+'/ticket/'+row.token;
    const html='<div style="font-family:Arial,sans-serif;background:#dcecdf;padding:24px;color:#080808"><div style="background:#ff4b00;padding:24px"><h1 style="margin:0;font-size:38px">ECSTASY</h1><h2 style="margin:8px 0">YOU\'RE IN.</h2></div><p>Welcome, '+esc(row.name)+'. Your complimentary access pass is confirmed.</p><p><strong>Wednesday, 23 December 2026</strong><br>Lighthouse Beach, Tarkwa Bay, Lagos</p><p><strong>ARRIVE AT NIWA JETTY BEFORE 5 PM WAT.</strong><br>Join the boat transfer to Tarkwa Bay. Rave starts at 9 PM WAT. Late arrivals may miss transfer.</p><p>Ticket reference: '+esc(row.reference)+'</p><p><a style="display:inline-block;background:#080808;color:white;padding:14px 20px;text-decoration:none" href="'+esc(url)+'">VIEW YOUR TICKET</a></p><p>Your printable QR pass is attached. Keep it private and present it at entry.</p>'+
      tentBookingEmail(env)+'<p>ECSTASY RAVE · MUSIC. ART. PEOPLE. EXPERIENCE.</p></div>';
    const messageId=await sendEmail(env,{
      to:row.email,subject:"You're in — ECSTASY RAVE access pass",html,
      attachment:{filename:row.reference+'.pdf',content:toB64(pdf)},key:'ecstasy-'+row.id,
    },fetcher);
    await env.DB.prepare("UPDATE reservations SET email_status='sent',email_updated_at=?,email_provider_id=?,email_error=NULL WHERE id=?").bind(time(),messageId,row.id).run();
  }catch(err){await env.DB.prepare("UPDATE reservations SET email_status='failed',email_updated_at=?,email_error=? WHERE id=?").bind(time(),String(err?.message||'Delivery failed').slice(0,160),row.id).run();}
}
async function notifyOrganizer(env,row,origin,fetcher=fetch){
  const [to,...bcc]=organizerEmails(env);
  const started=time();
  const claimed=await env.DB.prepare(`
    INSERT INTO organizer_notifications (reservation_id,status,updated_at)
    SELECT id,'sending',? FROM reservations WHERE id=? AND status='confirmed'
    ON CONFLICT(reservation_id) DO UPDATE SET status='sending',updated_at=excluded.updated_at,error=NULL
    WHERE organizer_notifications.status='failed'
       OR (organizer_notifications.status='sending' AND organizer_notifications.updated_at<?)
  `).bind(started,row.id,new Date(Date.now()-180000).toISOString()).run();
  if(!claimed.meta?.changes)return;
  let error=null;
  try{
    await sendEmail(env,{
      to,bcc,
      subject:'ECSTASY RAVE booking '+row.reference,
      html:'<h1>New confirmed reservation</h1><p>'+esc(row.name)+' claimed one complimentary pass.</p>'+
        '<p>Ticket reference: '+esc(row.reference)+'</p><p><a href="'+esc(origin+'/admin')+'">Open organizer dashboard</a></p>',
      key:'ecstasy-organizer-'+row.id,
    },fetcher);
  }catch(err){error=String(err?.message||'Delivery failed').slice(0,160);}
  await env.DB.prepare('UPDATE organizer_notifications SET status=?,updated_at=?,error=? WHERE reservation_id=? AND updated_at=?')
    .bind(error?'failed':'sent',time(),error,row.id,started).run();
}
async function rateLimit(req,env,scope='ticket',limit=40){
  // Hash the IP for a short-lived rate bucket; no raw IP is stored.
  const ip=req.headers.get('cf-connecting-ip')||req.headers.get('x-real-ip')||(req.headers.get('x-forwarded-for')||'').split(',')[0].trim()||req.headers.get('x-local-client-ip')||'unknown';
  const hour=Math.floor(Date.now()/3600000);
  const bucket=ip+'|'+hour+(scope==='ticket'?'':'|'+scope);
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(bucket))),b=>b.toString(16).padStart(2,'0')).join('');
  const now=Date.now();const res=await env.DB.prepare('INSERT INTO rate_limits(bucket,hits,expires_at) VALUES(?,1,?) ON CONFLICT(bucket) DO UPDATE SET hits=hits+1 RETURNING hits').bind(hash,now+7200000).first();
  await env.DB.prepare('DELETE FROM rate_limits WHERE expires_at<?').bind(now).run();
  return Number(res?.hits||0)<=limit;
}
async function register(req,env,ctx){
  const data=await body(req);const valid=normalized(data);if(valid.error)return fail(valid.error);
  if(!(await rateLimit(req,env)))return fail('Too many attempts. Try again later.',429);
  const ref='EYC-'+bytesHex(5).toUpperCase(), id=bytesHex(16), token=bytesHex(32);
  const initial=emailConfigured(env)?'pending':'not_configured';
  // One atomic INSERT statement guards both capacity and registration state. Unique
  // email/phone constraints reject concurrent duplicate requests.
  let result;
  try{
    result=await env.DB.prepare(`
      INSERT INTO reservations(id,reference,token,name,email,phone,arrival_ack,privacy_ack,created_at,email_status)
      SELECT ?,?,?,?,?,?,1,1,?,?
      WHERE COALESCE((SELECT registration_open FROM event_settings WHERE id=1),0)=1
        AND (SELECT COUNT(*) FROM reservations WHERE status='confirmed')<${capacitySql}
    `).bind(id,ref,token,valid.name,valid.email,valid.phone,time(),initial,EVENT.capacity).run();
  }catch(err){
    if(/constraint|unique/i.test(String(err)))return fail('A reservation already exists for these contact details. Contact the organizer for help.',409);
    throw err;
  }
  if(!result.meta?.changes){
    const state=await getStats(env.DB);
    if(state.remaining===0)return fail(`All ${state.capacity} passes have been reserved.`,409);
    return fail(state.open?'Ticket availability changed. Please try again.':'Registration is currently closed.',409);
  }
  const row=await dbTicket(env.DB,token);
  if(emailConfigured(env)){
    const origin=new URL(req.url).origin;
    const jobs=[delivery(env,row,origin)];
    if(organizerEmailConfigured(env))jobs.push(notifyOrganizer(env,row,origin));
    const background=Promise.allSettled(jobs).then(results=>{
      for(const result of results)if(result.status==='rejected')console.error('ECSTASY email status could not be recorded.');
    });
    if(ctx?.waitUntil)ctx.waitUntil(background);else await background;
  }
  return json({ticket:publicTicket(row),emailConfigured:emailConfigured(env)},201);
}
const adminFields='id,reference,name,email,phone,created_at,status,checked_in_at,checked_in_by,email_status,email_attempts,email_error';
function csvCell(v){let s=String(v??'');if(/^[\s]*[=+\-@]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';}
function tokenFromScan(v){
  if(typeof v!=='string'||v.length>512)return {};
  const input=v.trim(),match=input.match(/^(?:ECSTASY:)?([a-f0-9]{64})$/i)||input.match(/\/ticket\/([a-f0-9]{64})(?:[/?#].*)?$/i);
  return match?{token:match[1].toLowerCase()}:/^EYC-[A-F0-9]{10}$/i.test(input)?{reference:input.toUpperCase()}:{};
}
async function admin(req,env,ctx,path){
  const owner=auth(req,env);
  if(path==='/api/admin/session'&&req.method==='GET')return json({authorized:Boolean(owner),signedIn:Boolean(req.headers.get('oai-authenticated-user-id')),local:Boolean(adminToken(env))});
  if(!owner)return fail('Organizer access required.',401);
  if(path==='/api/admin/tents'||path.startsWith('/api/admin/tents/'))return tentAdmin(req,env,ctx,path,{json,fail,body,headers,csvCell,owner});
  if(path==='/api/admin/overview'&&req.method==='GET'){
    const notify=organizerEmailConfigured(env);
    const alerts=notify?', n.status AS organizer_email_status, n.error AS organizer_email_error':'';
    const join=notify?' LEFT JOIN organizer_notifications n ON n.reservation_id=reservations.id':'';
    const fields=adminFields.split(',').map(field=>'reservations.'+field).join(',');
    const rows=await env.DB.prepare('SELECT '+fields+alerts+' FROM reservations'+join+' ORDER BY reservations.created_at DESC').all();
    return json({stats:await getStats(env.DB),emailConfigured:emailConfigured(env),organizerEmailConfigured:notify,attendees:rows.results||[]});
  }
  if(path==='/api/admin/export'&&req.method==='GET'){
    const rows=await env.DB.prepare('SELECT '+adminFields+' FROM reservations ORDER BY created_at').all();
    const keys=['reference','name','email','phone','created_at','status','checked_in_at','email_status'];
    const csv=[keys.join(','),...(rows.results||[]).map(r=>keys.map(k=>csvCell(r[k])).join(','))].join('\r\n');
    return new Response('\ufeff'+csv,{headers:{...headers,'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="ecstasy-attendees.csv"'}});
  }
  if(path==='/api/admin/settings'&&req.method==='POST'){
    const data=await body(req);if(typeof data.open!=='boolean')return fail('Invalid setting.');
    await env.DB.prepare('INSERT INTO event_settings(id,registration_open,updated_at) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET registration_open=excluded.registration_open,updated_at=excluded.updated_at').bind(data.open?1:0,time()).run();
    return json({stats:await getStats(env.DB)});
  }
  if(path==='/api/admin/capacity'&&req.method==='POST'){
    const {additional,expectedCapacity}=await body(req);
    if(!Number.isSafeInteger(additional)||additional<1)return fail('Enter a positive whole number of tickets.');
    if(!Number.isSafeInteger(expectedCapacity)||expectedCapacity<1)return fail('A valid current capacity is required.');
    const capacity=expectedCapacity+additional;
    if(!Number.isSafeInteger(capacity))return fail('That would exceed the supported ticket capacity.');
    // Apply once against the capacity the organizer saw, even if requests are retried.
    const result=await env.DB.prepare(`
      INSERT INTO event_capacity(id,capacity)
      SELECT 1, ? WHERE ${capacitySql} = ?
      ON CONFLICT(id) DO UPDATE SET capacity=excluded.capacity
    `).bind(capacity,EVENT.capacity,expectedCapacity).run();
    if(!result.meta?.changes)return fail('Capacity changed. Check the current total before adding tickets again.',409);
    return json({stats:await getStats(env.DB)});
  }
  if(path==='/api/admin/scan'&&req.method==='POST'){
    const p=await body(req),scan=tokenFromScan(p.code);
    if(!scan.token&&!scan.reference)return json({result:'invalid',message:'Invalid ticket code.'});
    // Only a validated scanner or typed ticket reference can perform check-in.
    const field=scan.token?'token':'reference', value=scan.token||scan.reference;
    const row=await env.DB.prepare('SELECT id,reference,name,status,checked_in_at FROM reservations WHERE '+field+'=?').bind(value).first();
    if(!row)return json({result:'invalid',message:'Ticket not recognized.'});
    if(row.status==='cancelled')return json({result:'cancelled',message:'Access revoked.',name:row.name,reference:row.reference});
    const updated=await env.DB.prepare("UPDATE reservations SET checked_in_at=?,checked_in_by=? WHERE id=? AND status='confirmed' AND checked_in_at IS NULL").bind(time(),owner,row.id).run();
    if(!updated.meta?.changes)return json({result:'already',message:'Ticket already used or no longer valid.',name:row.name,reference:row.reference});
    return json({result:'valid',message:'Access granted.',name:row.name,reference:row.reference});
  }
  const match=path.match(/^\/api\/admin\/reservations\/([a-f0-9]{32})\/(cancel|retry-email|retry-organizer-email|ticket)$/);
  if(match){
    const [,id,action]=match;
    const row=await env.DB.prepare('SELECT * FROM reservations WHERE id=?').bind(id).first();if(!row)return fail('Attendee not found.',404);
    if(action==='ticket'&&req.method==='GET')return json({url:new URL(req.url).origin+'/ticket/'+row.token});
    if(req.method!=='POST')return fail('Method not allowed.',405);
    await body(req);
    if(action==='cancel'){
      if(row.checked_in_at)return fail('An admitted attendee cannot be cancelled.',409);
      const result=await env.DB.prepare("UPDATE reservations SET status='cancelled' WHERE id=? AND checked_in_at IS NULL AND status='confirmed'").bind(id).run();
      return result.meta?.changes?json({ok:true}):fail('Ticket is no longer cancellable.',409);
    }
    if(action==='retry-email'){
      if(!emailConfigured(env))return fail('Email delivery is not configured.',503);
      if(row.status!=='confirmed')return fail('Ticket is not active.',409);
      if(row.email_status==='sent')return fail('Email already sent. Copy the ticket link if needed.',409);
      await delivery(env,row,new URL(req.url).origin);const updated=await env.DB.prepare('SELECT email_status FROM reservations WHERE id=?').bind(id).first();return json({emailStatus:updated.email_status});
    }
    if(action==='retry-organizer-email'){
      if(!organizerEmailConfigured(env))return fail('Organizer notifications are not configured.',503);
      if(row.status!=='confirmed')return fail('Ticket is not active.',409);
      await notifyOrganizer(env,row,new URL(req.url).origin);
      const updated=await env.DB.prepare('SELECT status FROM organizer_notifications WHERE reservation_id=?').bind(id).first();
      return json({emailStatus:updated?.status||'not_attempted'});
    }
  }
  return fail('Not found.',404);
}
export async function handleAPI(req,env,ctx){
  const path=new URL(req.url).pathname;
  try{
    if(!env.DB)return fail('Database is unavailable.',503);
    if(path==='/api/status'&&req.method==='GET'){const stats=await getStats(env.DB);return json({open:stats.open,remaining:stats.remaining,capacity:stats.capacity});}
    if(path==='/api/register'&&req.method==='POST')return await register(req,env,ctx);
    if(path.startsWith('/api/tents/'))return await tentAPI(req,env,ctx,path,{json,fail,body,bytesHex,rateLimit,sameSecret});
    if(path.startsWith('/api/admin/'))return await admin(req,env,ctx,path);
    const match=path.match(/^\/api\/ticket\/([a-f0-9]{64})(?:\/(qr\.svg|pass\.pdf))?$/);
    if(match&&req.method==='GET'){
      const row=await dbTicket(env.DB,match[1]);if(!row)return fail('Ticket not found.',404);
      if(match[2]&&row.status!=='confirmed')return fail('Ticket has been cancelled.',410);
      if(match[2]==='qr.svg')return new Response(qrSvg(row.token),{headers:{...headers,'Content-Type':'image/svg+xml; charset=utf-8'}});
      if(match[2]==='pass.pdf')return new Response(await ticketPDF(row),{headers:{...headers,'Content-Type':'application/pdf','Content-Disposition':'attachment; filename="'+row.reference+'.pdf"'}});
      return json({...publicTicket(row),tentBookings:await ticketTentBookings(env.DB,row.reference)});
    }
    return fail('Not found.',404);
  }catch(err){if(err.status)return fail(err.message,err.status);console.error('ECSTASY API error:',err?.name||'Error');return fail('Something went wrong. Please try again.',500);}
}
export {ticketPDF,qrSvg,delivery,normalized};
