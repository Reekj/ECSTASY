import {emailConfigured, sendEmail} from './email.js';
import {hasReplyWindow,metaWhatsApp,sendWhatsApp,whatsappWebhook} from './whatsapp.js';

const tokenPattern = /^[a-f0-9]{64}$/;
const referencePattern = /^tent-[a-f0-9]{32}$/;
const ticketReferencePattern = /^EYC-[A-F0-9]{10}$/;
const requestIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const reservedIds = `(SELECT COALESCE(SUM(COALESCE(m.quantity,1)),0)
  FROM tent_bookings b LEFT JOIN tent_manual_payments m ON b.token=m.booking_token
  WHERE b.status IN ('initializing','pending','paid','review'))`;
const ORGANIZER_WHATSAPP = '2349034737321';
const MAX_TENTS_PER_BOOKING = 100;
const TENT = Object.freeze({
  name:'ECSTASY tent',
  price:1500000,
  instructions:'Includes a bed, two pillows and a blanket.',
});
const quantityOf = row => Number(row.quantity ?? 1);
const idsFor = row => row.tent_number == null ? [] :
  Array.from({length:quantityOf(row)}, (_, index) => String(Number(row.tent_number) + index).padStart(4, '0'));
const date = () => new Date().toISOString();
const escape = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
const formatPrice = kobo => new Intl.NumberFormat('en-NG', {style:'currency', currency:'NGN'}).format(kobo / 100);

function settings(env) {
  const origin = env.TENT_PUBLIC_ORIGIN?.trim() ||
    (env.VERCEL_ENV === 'preview' && env.TENT_TEST_MODE === '1' && env.VERCEL_BRANCH_URL
      ? 'https://' + env.VERCEL_BRANCH_URL : '');
  if (!origin || !/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(origin)) return null;
  return {...TENT, origin, method:env.TENT_PAYMENT_METHOD || 'whatsapp_transfer'};
}

function openTentOffer(env) {
  if (env.TENT_BOOKING_OPEN !== '1') return null;
  const offer = settings(env);
  if (!offer) return null;
  if (offer.method === 'whatsapp_transfer') {
    return env.VERCEL_ENV !== 'preview' || env.TENT_TEST_MODE === '1' ? offer : null;
  }
  const key = env.PAYSTACK_SECRET_KEY;
  const matchingMode = env.VERCEL_ENV === 'production' ? key?.startsWith('sk_live_')
    : env.VERCEL_ENV === 'preview' ? env.TENT_TEST_MODE === '1' && key?.startsWith('sk_test_')
    : Boolean(key);
  return offer.method === 'paystack' && matchingMode ? offer : null;
}

export function tentBookingEmail(env) {
  const offer = openTentOffer(env);
  if (offer?.method !== 'whatsapp_transfer') return '';
  return `<h2>Tent bookings are now open</h2>
    <p>Each tent costs <strong>${escape(formatPrice(offer.price))}</strong>. ${escape(offer.instructions)}</p>
    <ol>
      <li>Open the <a href="${escape(offer.origin + '/tents')}">ECSTASY tent booking page</a>.</li>
      <li>Enter the ticket reference shown above and choose how many tents you want.</li>
      <li>Select <strong>Continue to WhatsApp</strong> and tap <strong>Send</strong> on the prefilled message. An ECSTASY representative will share the bank transfer details and help complete your booking.</li>
    </ol>
    <p>Once we verify your payment, we’ll email you a unique ID for each tent.</p>`;
}

const wantsMeta = env => env.TENT_WHATSAPP_PROVIDER === 'meta';
const whatsappEnabled = env => wantsMeta(env)
  ? Boolean(metaWhatsApp(env))
  : Boolean(env.BREVO_API_KEY && env.TENT_BREVO_WHATSAPP === '1');

function deliveryEnvironment(env, row) {
  if (env.VERCEL_ENV !== 'preview') return env;
  const email = env.TENT_TEST_RECIPIENT_EMAIL?.trim().toLowerCase();
  const phone = env.TENT_TEST_RECIPIENT_PHONE?.trim();
  const allowed = env.TENT_TEST_MODE === '1' && email && /^\+[1-9]\d{7,14}$/.test(phone || '') &&
    (!row || (row.email.toLowerCase() === email && row.phone === phone));
  return {...env, BREVO_API_KEY:allowed ? env.TENT_TEST_BREVO_KEY : '', RESEND_API_KEY:'',
    WHATSAPP_CLOUD_ACCESS_TOKEN:allowed ? env.WHATSAPP_CLOUD_ACCESS_TOKEN : ''};
}

const originFor = (req, env) => settings(env)?.origin || new URL(req.url).origin;
const confirmationURL = (origin, token) => origin + '/tent/' + token;
const findBooking = (db, token) => db.prepare(`SELECT b.*, m.quantity, m.verified_reference
  FROM tent_bookings b LEFT JOIN tent_manual_payments m ON m.booking_token=b.token WHERE b.token=?`).bind(token).first();

export async function ticketTentBookings(db, reference) {
  const rows = await db.prepare(`SELECT b.token,b.status,b.payment_reference,b.tent_number,b.amount_kobo,m.quantity
    FROM tent_bookings b JOIN tent_manual_payments m ON m.booking_token=b.token
    WHERE b.ticket_reference=? ORDER BY b.created_at DESC`).bind(reference).all();
  return rows.results.map(row => ({
    status:row.status, reference:row.payment_reference, quantity:quantityOf(row), amount:row.amount_kobo,
    tentIds:idsFor(row), path:'/tent/'+row.token,
  }));
}

function publicBooking(row,env) {
  const tentIds = idsFor(row);
  const quantity = quantityOf(row);
  let whatsappUrl = null;
  const pending = row.quantity != null && row.status === 'pending';
  const reconnect = row.quantity != null && row.status === 'paid' && row.whatsapp_status === 'waiting_for_whatsapp';
  if (pending || reconnect) {
    const number = (wantsMeta(env) && metaWhatsApp(deliveryEnvironment(env,row))?.number) || ORGANIZER_WHATSAPP;
    const message = pending
      ? `Hi, I would like to book ${quantity} ${quantity === 1 ? 'tent' : 'tents'} for Ecstasy.\nBooking reference ${row.payment_reference}.`
      : `Hi, please send my ECSTASY tent confirmation. Booking reference ${row.payment_reference}.`;
    whatsappUrl = 'https://wa.me/' + number + '?text=' + encodeURIComponent(message);
  }
  return {
    status:row.status, name:row.offer_name, amount:row.amount_kobo, tentId:tentIds[0] || null, tentIds,
    reference:row.payment_reference, quantity, whatsappUrl,
    instructions:row.status === 'paid' ? row.instructions : null,
    checkoutUrl:row.status === 'pending' ? row.checkout_url : null,
    emailStatus:row.email_status, whatsappStatus:row.whatsapp_status,
  };
}

async function paystack(env, path, data) {
  const response = await fetch('https://api.paystack.co/transaction/' + path, {
    method:data ? 'POST' : 'GET',
    headers:{Authorization:'Bearer ' + env.PAYSTACK_SECRET_KEY, 'Content-Type':'application/json'},
    body:data && JSON.stringify(data),
    signal:AbortSignal.timeout(8000),
  });
  const result = await response.json();
  if (!response.ok || result.status !== true || !result.data) throw new Error('Paystack request failed');
  return result.data;
}

async function deliver(env, row, origin, channel, resendId) {
  if (channel === 'whatsapp' && !row.whatsapp_opt_in) return;
  env = deliveryEnvironment(env, row);
  const configured = channel === 'email' ? emailConfigured(env) : whatsappEnabled(env) && (!wantsMeta(env) || row.quantity != null);
  if (!configured) return;
  const meta = channel === 'whatsapp' && wantsMeta(env) ? metaWhatsApp(env) : null;
  if (meta && !(await hasReplyWindow(env.DB,row.token,meta.senderId))) {
    await env.DB.prepare(`UPDATE tent_bookings SET whatsapp_status='waiting_for_whatsapp'
      WHERE token=? AND status='paid' AND whatsapp_status IN ('pending','not_configured')`).bind(row.token).run();
    return;
  }
  // Claim the channel before contacting the provider. A network timeout may mean
  // the provider received it, so expose the error for an explicit organizer retry.
  const started = date();
  const claim = resendId
    ? env.DB.prepare(`UPDATE tent_bookings SET email_status='sending', email_updated_at=?
        WHERE token=? AND status='paid' AND tent_number IS NOT NULL
          AND email_status=? AND email_updated_at IS ?
          AND (email_status<>'sending' OR email_updated_at<?)`)
      .bind(started, row.token, row.email_status, row.email_updated_at, new Date(Date.now()-120000).toISOString())
    : env.DB.prepare(`UPDATE tent_bookings SET ${channel}_status='sending', ${channel}_updated_at=?
        WHERE token=? AND status='paid' AND ${channel}_status IN ('pending','not_configured','waiting_for_whatsapp')`)
      .bind(started, row.token);
  const claimed = await claim.run();
  if (!claimed.meta.changes) return;
  const ids = idsFor(row).join(', ');
  const quantity = quantityOf(row);
  const url = confirmationURL(origin, row.token);
  const amount = formatPrice(row.amount_kobo);
  let status = 'submitted';
  try {
    if (channel === 'email') {
      await sendEmail(env, {
        to:row.email, subject:(env.VERCEL_ENV === 'preview' ? '[TEST] ' : '') +
          'ECSTASY RAVE tent booking confirmed · ' + row.payment_reference,
        key:'tent-' + row.payment_reference + (resendId ? '-resend-' + resendId : ''),
        html:`<h1>Your ECSTASY tent booking is confirmed</h1><p>Thanks for booking, ${escape(row.name)}.</p>
          <p>Booking ${escape(row.payment_reference)}<br>${quantity} ${quantity === 1 ? 'tent' : 'tents'}<br>
          <strong>${quantity === 1 ? 'Tent ID' : 'Tent IDs'} ${ids}</strong><br>Paid ${escape(amount)}</p>
          <p>Each tent includes a bed, two pillows and a blanket.</p>
          <p><a href="${escape(url)}">View your private tent confirmation</a></p>`,
      }, fetch);
    } else if (meta) {
      const test = env.VERCEL_ENV === 'preview' ? 'TEST · ' : '';
      status = await sendWhatsApp(meta,{
        to:row.phone,correlation:row.payment_reference+'|'+started,
        text:`${test}ECSTASY tent booking confirmed\nThank you for booking ${quantity} ${quantity === 1 ? 'tent' : 'tents'}. ${quantity === 1 ? 'Tent ID' : 'Tent IDs'}: ${ids}.\nPaid ${amount}. Each tent includes a bed, two pillows and a blanket.\nBooking reference ${row.payment_reference}.`,
      });
    } else {
      const response = await fetch('https://api.brevo.com/v3/events', {
        method:'POST', headers:{'api-key':env.BREVO_API_KEY, 'Content-Type':'application/json'},
        body:JSON.stringify({
          event_name:'ecstasy_tent_paid',
          identifiers:{whatsapp_id:row.phone},
          event_properties:{
            tent_id:ids, tent_ids:ids, quantity, tent_name:row.offer_name, amount, instructions:row.instructions,
            booking_reference:row.payment_reference, booking_url:url,
          },
        }),
        signal:AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error('Brevo event failed');
      status = 'queued';
    }
  } catch {
    status = 'failed';
  }
  await env.DB.prepare(`UPDATE tent_bookings SET ${channel}_status=?, ${channel}_updated_at=?
    WHERE token=? AND ${channel}_status='sending' AND ${channel}_updated_at=?`)
    .bind(status, meta ? started : date(), row.token, started).run();
  return status;
}

async function fulfill(env, row, transaction, origin, ctx) {
  if (transaction.status !== 'success') return row;
  if (transaction.reference !== row.payment_reference || transaction.currency !== 'NGN' ||
      transaction.amount !== row.amount_kobo) {
    await env.DB.prepare("UPDATE tent_bookings SET status='review' WHERE token=? AND status='pending'").bind(row.token).run();
    return await findBooking(env.DB, row.token);
  }
  // SQLite serializes this write. ID selection and assignment are one statement,
  // so a return page and repeated webhook can never allocate two IDs to one tent.
  await env.DB.prepare(`UPDATE tent_bookings SET status='paid', paid_at=?,
    tent_number=(SELECT COALESCE(MAX(b.tent_number+COALESCE(m.quantity,1)-1),0)+1
      FROM tent_bookings b LEFT JOIN tent_manual_payments m ON b.token=m.booking_token), checkout_url=NULL
    WHERE token=? AND status IN ('pending','review')`).bind(date(), row.token).run();
  const paid = await findBooking(env.DB, row.token);
  if (paid.status === 'paid') await notifyBuyer(env, paid, origin, ctx);
  return paid;
}

async function notifyBuyer(env, row, origin, ctx) {
  const work = Promise.allSettled(['email','whatsapp'].map(channel => deliver(env, row, origin, channel)));
  if (ctx?.waitUntil) ctx.waitUntil(work);
  else await work;
}

async function verify(env, row, origin, ctx) {
  const transaction = await paystack(env, 'verify/' + row.payment_reference);
  return fulfill(env, row, transaction, origin, ctx);
}

async function expireUnopenedCheckouts(db) {
  // An initializing checkout has never returned a payment URL to a buyer.
  const cutoff = new Date(Date.now() - 120000).toISOString();
  await db.prepare("UPDATE tent_bookings SET status='checkout_failed' WHERE status='initializing' AND created_at<?")
    .bind(cutoff).run();
}

async function validSignature(req, raw, env) {
  const encoder = new TextEncoder();
  const header = req.headers.get('paystack-signature');
  let secret = env.PAYSTACK_SECRET_KEY;
  let candidates = [req.headers.get('x-paystack-signature') || ''];
  let message = raw;
  if (env.PAYSTACK_WEBHOOK_SECRET) {
    const fields = (header || '').split(',').map(field => field.trim());
    const timestamp = fields.find(field => /^t=\d+$/.test(field))?.slice(2);
    if (!timestamp || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
    candidates = fields.filter(field => /^v1=whk_[a-zA-Z0-9_-]+:/.test(field)).map(field => field.split(':')[1]);
    const prefix = encoder.encode(timestamp + '.');
    message = new Uint8Array(prefix.length + raw.length);
    message.set(prefix);
    message.set(raw, prefix.length);
    secret = env.PAYSTACK_WEBHOOK_SECRET;
  }
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), {name:'HMAC', hash:'SHA-512'}, false, ['verify']);
  for (const signature of candidates) {
    if (!/^[a-f0-9]{128}$/.test(signature)) continue;
    const bytes = Uint8Array.from(signature.match(/../g), hex => parseInt(hex, 16));
    if (await crypto.subtle.verify('HMAC', key, bytes, message)) return true;
  }
  return false;
}

export async function tentAPI(req, env, ctx, path, helpers) {
  const {json, fail, body, bytesHex, rateLimit} = helpers;
  const offer = openTentOffer(env);
  const bankTransfer = offer?.method === 'whatsapp_transfer';
  if (path === '/api/tents/whatsapp-webhook') {
    const config = wantsMeta(env) && metaWhatsApp(deliveryEnvironment(env));
    return whatsappWebhook(req,env,config,helpers,async (code,phone,timestamp)=>{
      const match = await env.DB.prepare(`SELECT b.token FROM tent_bookings b
        JOIN tent_manual_payments m ON m.booking_token=b.token
        WHERE b.payment_reference=? AND b.phone=? AND b.whatsapp_opt_in=1`).bind(code,phone).first();
      if (!match) return;
      const row = await findBooking(env.DB,match.token);
      if (!metaWhatsApp(deliveryEnvironment(env,row))) return;
      await env.DB.prepare(`INSERT INTO tent_whatsapp_sessions(booking_token,sender_id,last_message_at)
        VALUES (?,?,?) ON CONFLICT(booking_token) DO UPDATE SET sender_id=excluded.sender_id,last_message_at=excluded.last_message_at
        WHERE sender_id<>excluded.sender_id OR last_message_at<excluded.last_message_at`)
        .bind(row.token,config.senderId,timestamp).run();
      const updated = await findBooking(env.DB,row.token);
      if (updated.status === 'paid') {
        const work = deliver(env,updated,originFor(req,env),'whatsapp');
        if (ctx?.waitUntil) ctx.waitUntil(work);
        else await work;
      }
    });
  }
  if (path === '/api/tents/status' && req.method === 'GET') {
    if (!offer) return json({open:false});
    return json({
      open:true, name:offer.name, amount:offer.price, instructions:offer.instructions,
      whatsapp:whatsappEnabled(env), method:offer.method, maxQuantity:bankTransfer ? MAX_TENTS_PER_BOOKING : 1,
    });
  }
  if (path === '/api/tents/checkout' && req.method === 'POST') {
    const input = await body(req);
    if (!offer) return fail('Tent bookings are closed.', 503);
    if (typeof input.token !== 'string' || !tokenPattern.test(input.token)) return fail('Invalid booking request.');
    const ticketToken = typeof input.ticketToken === 'string' && tokenPattern.test(input.ticketToken) ? input.ticketToken : null;
    const ticketReference = typeof input.ticketReference === 'string' ? input.ticketReference.trim().toUpperCase() : '';
    if (!ticketToken && !ticketReferencePattern.test(ticketReference)) return fail('Enter the ECSTASY ticket reference from your confirmation email.');
    const ticketColumn = ticketToken ? 'token' : 'reference';
    const ticketProof = ticketToken ?? ticketReference;
    if (input.privacy !== true || input.website) return fail('Accept the booking and contact information notice.');
    const quantity = bankTransfer ? input.quantity : 1;
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_TENTS_PER_BOOKING) {
      return fail('Choose a valid number of tents.');
    }
    if (input.amount !== offer.price * quantity) return fail('The tent total changed. Reload before continuing.', 409);
    await expireUnopenedCheckouts(env.DB);
    const existing = await findBooking(env.DB, input.token);
    if (existing) return json(publicBooking(existing,env));
    if (!(await rateLimit(req, env, 'tent', 10))) return fail('Too many checkout attempts. Try again later.', 429);

    const reference = bankTransfer ? 'TR' + bytesHex(5).toUpperCase() : 'tent-' + bytesHex(16);
    // Use the confirmed pass as proof and reuse the contact information on it.
    // Guard the write against cancellation and the finite four-digit ID space.
    const deliveryEnv = deliveryEnvironment(env);
    const emailStatus = emailConfigured(deliveryEnv) ? 'pending' : 'not_configured';
    const whatsappStatus = input.whatsapp !== true ? 'opted_out' : whatsappEnabled(deliveryEnv) ? 'pending' : 'not_configured';
    const createBooking = env.DB.prepare(`
      INSERT INTO tent_bookings (token,payment_reference,ticket_reference,name,email,phone,whatsapp_opt_in,
        offer_name,instructions,amount_kobo,status,created_at,email_status,whatsapp_status)
      SELECT ?,?,reference,name,email,phone,?,?,?,?,?,?,?,?
      FROM reservations WHERE ${ticketColumn}=? AND status='confirmed'
        AND ${reservedIds} + ? <= 9999
      ON CONFLICT DO NOTHING`)
      .bind(input.token, reference, input.whatsapp === true ? 1 : 0, offer.name, offer.instructions, offer.price * quantity,
        bankTransfer ? 'pending' : 'initializing', date(), emailStatus, whatsappStatus, ticketProof, quantity);
    if (bankTransfer) {
      const recordQuantity = env.DB.prepare(`INSERT INTO tent_manual_payments(booking_token,quantity)
        SELECT token,? FROM tent_bookings WHERE token=? AND payment_reference=?`)
        .bind(quantity, input.token, reference);
      await env.DB.batch([createBooking, recordQuantity]);
    } else {
      await createBooking.run();
    }
    const row = await findBooking(env.DB, input.token);
    if (!row) {
      const ticket = await env.DB.prepare(`SELECT 1 FROM reservations WHERE ${ticketColumn}=? AND status='confirmed'`)
        .bind(ticketProof).first();
      if (!ticket) return fail('This does not match an active ECSTASY ticket.', 403);
      return fail('No more tent IDs are available. Contact the organizer.', 409);
    }
    if (row.payment_reference !== reference) return json(publicBooking(row,env));
    if (bankTransfer) return json(publicBooking(row,env), 201);
    try {
      const transaction = await paystack(env, 'initialize', {
        email:row.email, amount:String(offer.price), currency:'NGN', reference,
        callback_url:confirmationURL(offer.origin, input.token),
      });
      const checkout = new URL(transaction.authorization_url);
      if (transaction.reference !== reference || checkout.origin !== 'https://checkout.paystack.com' ||
          checkout.username || checkout.password) throw new Error('Invalid checkout URL');
      await env.DB.prepare("UPDATE tent_bookings SET status='pending', checkout_url=? WHERE token=? AND status='initializing'")
        .bind(checkout.href, input.token).run();
    } catch {
      await env.DB.prepare("UPDATE tent_bookings SET status='checkout_failed' WHERE token=? AND status='initializing'")
        .bind(input.token).run();
      return fail('Checkout could not start. Please try again.', 502);
    }
    return json(publicBooking(await findBooking(env.DB, input.token),env), 201);
  }
  if (path === '/api/tents/webhook' && req.method === 'POST') {
    if (!env.PAYSTACK_SECRET_KEY) return fail('Payments unavailable.', 503);
    const raw = new Uint8Array(await req.arrayBuffer());
    if (raw.length > 100000) return fail('Request too large.', 413);
    if (!(await validSignature(req, raw, env))) return fail('Invalid webhook signature.', 401);
    let event;
    try { event = JSON.parse(new TextDecoder().decode(raw)); }
    catch { return fail('Invalid webhook JSON.'); }
    const reference = event?.data?.reference;
    if (event?.event === 'charge.success' && typeof reference === 'string' && referencePattern.test(reference)) {
      const row = await env.DB.prepare('SELECT * FROM tent_bookings WHERE payment_reference=?').bind(reference).first();
      if (row && ['pending','review'].includes(row.status)) await verify(env, row, originFor(req, env), ctx);
    }
    return json({ok:true});
  }
  const receipt = path.match(/^\/api\/tents\/([a-f0-9]{64})(?:\/(verify))?$/);
  if (receipt) {
    let row = await findBooking(env.DB, receipt[1]);
    if (!row) return fail('Tent booking not found.', 404);
    if (!receipt[2] && req.method === 'GET') {
      if (row.status === 'initializing') {
        await expireUnopenedCheckouts(env.DB);
        row = await findBooking(env.DB, receipt[1]);
      }
      return json(publicBooking(row,env));
    }
    if (receipt[2] === 'verify' && req.method === 'POST') {
      await body(req);
      if (row.status === 'pending' && referencePattern.test(row.payment_reference) && env.PAYSTACK_SECRET_KEY) {
        if (!(await rateLimit(req, env, 'tent-verify', 30))) return fail('Too many payment checks. Try again later.', 429);
        try { row = await verify(env, row, originFor(req, env), ctx); }
        catch { return fail('Payment verification is temporarily unavailable. Check again shortly.', 502); }
      }
      return json(publicBooking(row,env));
    }
  }
  return fail('Not found.', 404);
}

const adminColumns = ['tent_id','ticket_reference','name','email','phone','offer_name','amount_kobo','status','payment_reference','created_at','paid_at','email_status','whatsapp_status'];
const manualColumns = ['verified_reference','verified_by'];
export async function tentAdmin(req, env, ctx, path, {json, fail, body, headers, csvCell, owner}) {
  if ((path === '/api/admin/tents' || path === '/api/admin/tents/export') && req.method === 'GET') {
    const fields = adminColumns.map(field => 'b.' + (field === 'tent_id' ? 'tent_number' : field));
    const manualFields = manualColumns.map(field => 'm.' + field);
    const rows = await env.DB.prepare(`SELECT b.token AS id,m.quantity,${[...fields,...manualFields].join(',')}
      FROM tent_bookings b LEFT JOIN tent_manual_payments m ON b.token=m.booking_token
      ORDER BY CASE WHEN b.status='pending' AND m.quantity IS NOT NULL THEN 0 ELSE 1 END, b.created_at DESC`).all();
    const bookings = rows.results.map(({tent_number, ...row}) => {
      const tentIds=idsFor({...row,tent_number});
      return {...row, method:row.quantity == null ? 'paystack' : 'whatsapp_transfer',
        quantity:quantityOf(row), tent_ids:tentIds, tent_id:tentIds[0] || null};
    });
    if (path === '/api/admin/tents') {
      const deliveryEnv = deliveryEnvironment(env);
      return json({bookings, email:emailConfigured(deliveryEnv), whatsapp:whatsappEnabled(deliveryEnv)});
    }
    const columns = [...adminColumns,'quantity','method','tent_ids',...manualColumns];
    const csv = [columns.join(','), ...bookings.map(row => columns.map(field => csvCell(row[field])).join(','))].join('\r\n');
    return new Response('\ufeff' + csv, {headers:{...headers,'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="ecstasy-tent-bookings.csv"'}});
  }
  const action = path.match(/^\/api\/admin\/tents\/([a-f0-9]{64})\/(email|whatsapp|verify|approve-transfer)$/);
  if (action && req.method === 'POST') {
    const data = await body(req);
    const [, id, channel] = action;
    const row = await findBooking(env.DB, id);
    if (!row) return fail('Tent booking not found.', 404);
    if (channel === 'approve-transfer') {
      if (row.quantity == null) return fail('This is not a manual transfer booking.', 409);
      const reference = typeof data.bankReference === 'string' && data.bankReference.length <= 120
        ? data.bankReference.trim().replace(/[\s-]/g,'').toUpperCase() : '';
      if (!/^[A-Z0-9]{6,100}$/.test(reference) || data.creditConfirmed !== true) {
        return fail('Enter the bank’s unique credit reference and confirm receipt of the full amount.');
      }
      try {
        await env.DB.prepare(`UPDATE tent_manual_payments SET verified_reference=?,verified_at=?,verified_by=?
          WHERE booking_token=? AND verified_reference IS NULL
          AND EXISTS (SELECT 1 FROM tent_bookings WHERE token=? AND status='pending' AND tent_number IS NULL)`)
          .bind(reference,date(),owner,id,id).run();
      } catch (error) {
        if (!/unique.+tent_manual_payments\.verified_reference/i.test(String(error))) throw error;
        return fail('This bank credit has already been used for another booking.', 409);
      }
      const paid = await findBooking(env.DB, id);
      if (paid.status !== 'paid' || paid.verified_reference !== reference) return fail('This booking is already processed or unavailable.', 409);
      await notifyBuyer(env, paid, originFor(req, env), ctx);
      return json({status:'paid',tentIds:idsFor(paid)});
    }
    if (channel === 'verify') {
      if (!referencePattern.test(row.payment_reference) || !env.PAYSTACK_SECRET_KEY || !['pending','review'].includes(row.status)) return fail('This payment cannot be checked.', 409);
      const result = await verify(env, row, originFor(req, env), ctx);
      return json({status:result.status});
    }
    if (row.status !== 'paid' || (channel === 'whatsapp' && !row.whatsapp_opt_in)) return fail('This message cannot be sent.', 409);
    const deliveryEnv = deliveryEnvironment(env, row);
    if (channel === 'email' ? !emailConfigured(deliveryEnv) : !whatsappEnabled(deliveryEnv)) return fail('This channel is not configured for this recipient.', 503);
    if (channel === 'email') {
      if (row.tent_number == null) return fail('This booking has no assigned tent IDs.', 409);
      if (data.requestId !== undefined && (typeof data.requestId !== 'string' || !requestIdPattern.test(data.requestId))) {
        return fail('Invalid email resend request.', 400);
      }
      const status = await deliver(env, row, originFor(req, env), 'email', data.requestId ?? crypto.randomUUID());
      if (!status) return fail('An email send is already in progress. Refresh the booking before retrying.', 409);
      if (status === 'failed') return fail('The email provider did not accept the resend. Try again from this booking.', 502);
      return json({status, tentIds:idsFor(row)});
    }
    const stale = new Date(Date.now() - 120000).toISOString();
    await env.DB.prepare(`UPDATE tent_bookings SET ${channel}_status='pending' WHERE token=? AND
      (${channel}_status IN ('failed','not_configured') OR (${channel}_status='sending' AND ${channel}_updated_at<?))`)
      .bind(id, stale).run();
    await deliver(env, row, originFor(req, env), channel);
    return json({status:(await findBooking(env.DB, id))[channel + '_status']});
  }
  return fail('Not found.', 404);
}
