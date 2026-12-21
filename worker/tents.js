import {emailConfigured, sendEmail} from './email.js';

const tokenPattern = /^[a-f0-9]{64}$/;
const referencePattern = /^tent-[a-f0-9]{32}$/;
const activeBookings = "status IN ('initializing','pending','paid','review')";
const TENT = Object.freeze({
  name:'ECSTASY tent',
  price:1500000,
  instructions:'Includes a bed, two pillows and a blanket.',
});
const tentId = number => number == null ? null : String(number).padStart(4, '0');
const date = () => new Date().toISOString();
const escape = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
const formatPrice = kobo => new Intl.NumberFormat('en-NG', {style:'currency', currency:'NGN'}).format(kobo / 100);

function settings(env) {
  const origin = env.TENT_PUBLIC_ORIGIN?.trim() ||
    (env.VERCEL_ENV === 'preview' && env.TENT_TEST_MODE === '1' && env.VERCEL_BRANCH_URL
      ? 'https://' + env.VERCEL_BRANCH_URL : '');
  if (!origin || !/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(origin)) return null;
  return {...TENT, origin};
}

const whatsappEnabled = env => Boolean(env.BREVO_API_KEY && env.TENT_BREVO_WHATSAPP === '1');
const originFor = (req, env) => settings(env)?.origin || new URL(req.url).origin;
const confirmationURL = (origin, token) => origin + '/tent/' + token;
const findBooking = (db, token) => db.prepare('SELECT * FROM tent_bookings WHERE token=?').bind(token).first();

function publicBooking(row) {
  return {
    status:row.status, name:row.offer_name, amount:row.amount_kobo, tentId:tentId(row.tent_number),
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

async function deliver(env, row, origin, channel) {
  if (channel === 'whatsapp' && !row.whatsapp_opt_in) return;
  const configured = channel === 'email' ? emailConfigured(env) : whatsappEnabled(env);
  if (!configured) return;
  // Claim the channel before contacting the provider. A network timeout may mean
  // the provider received it, so expose the error for an explicit organizer retry.
  const started = date();
  const claimed = await env.DB.prepare(`UPDATE tent_bookings
    SET ${channel}_status='sending', ${channel}_updated_at=?
    WHERE token=? AND status='paid' AND ${channel}_status='pending'`)
    .bind(started, row.token).run();
  if (!claimed.meta.changes) return;
  const id = tentId(row.tent_number);
  const url = confirmationURL(origin, row.token);
  const amount = formatPrice(row.amount_kobo);
  let status = 'submitted';
  try {
    if (channel === 'email') {
      await sendEmail(env, {
        to:row.email, subject:'ECSTASY RAVE tent confirmed · ' + id, key:'tent-' + row.payment_reference,
        html:`<h1>Your ECSTASY tent is confirmed</h1><p>Hi ${escape(row.name)},</p>
          <p>${escape(row.offer_name)}<br><strong>Tent ID ${id}</strong><br>Paid ${escape(amount)}</p>
          <p>${escape(row.instructions).replaceAll('\n', '<br>')}</p>
          <p><a href="${escape(url)}">View your private tent confirmation</a></p>`,
      }, fetch);
    } else {
      const response = await fetch('https://api.brevo.com/v3/events', {
        method:'POST', headers:{'api-key':env.BREVO_API_KEY, 'Content-Type':'application/json'},
        body:JSON.stringify({
          event_name:'ecstasy_tent_paid',
          identifiers:{whatsapp_id:row.phone},
          event_properties:{tent_id:id, tent_name:row.offer_name, amount, instructions:row.instructions, booking_url:url},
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
    .bind(status, date(), row.token, started).run();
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
    tent_number=(SELECT COALESCE(MAX(tent_number),0)+1 FROM tent_bookings), checkout_url=NULL
    WHERE token=? AND status IN ('pending','review')`).bind(date(), row.token).run();
  const paid = await findBooking(env.DB, row.token);
  if (paid.status === 'paid') {
    const work = Promise.allSettled(['email','whatsapp'].map(channel => deliver(env, paid, origin, channel)));
    if (ctx?.waitUntil) ctx.waitUntil(work);
    else await work;
  }
  return paid;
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
  const offer = settings(env);
  const key = env.PAYSTACK_SECRET_KEY;
  const matchingMode = env.VERCEL_ENV === 'production' ? key?.startsWith('sk_live_')
    : env.VERCEL_ENV === 'preview' ? env.TENT_TEST_MODE === '1' && key?.startsWith('sk_test_')
    : Boolean(key);
  const salesOpen = env.TENT_BOOKING_OPEN === '1' && offer && matchingMode;
  if (path === '/api/tents/status' && req.method === 'GET') {
    if (!salesOpen) return json({open:false});
    return json({
      open:true, name:offer.name, amount:offer.price, instructions:offer.instructions,
      whatsapp:whatsappEnabled(env),
    });
  }
  if (path === '/api/tents/checkout' && req.method === 'POST') {
    const input = await body(req);
    if (!salesOpen) return fail('Tent bookings are closed.', 503);
    if (typeof input.token !== 'string' || !tokenPattern.test(input.token)) return fail('Invalid booking request.');
    if (typeof input.ticketToken !== 'string' || !tokenPattern.test(input.ticketToken)) {
      return fail('Enter the private link from your ECSTASY ticket.');
    }
    if (input.privacy !== true || input.website) return fail('Accept the booking and contact information notice.');
    if (input.amount !== offer.price) return fail('The tent price has changed. Reload before paying.', 409);
    await expireUnopenedCheckouts(env.DB);
    const existing = await findBooking(env.DB, input.token);
    if (existing) return json(publicBooking(existing));
    if (!(await rateLimit(req, env, 'tent', 10))) return fail('Too many checkout attempts. Try again later.', 429);

    const reference = 'tent-' + bytesHex(16);
    // Use the confirmed pass as proof and reuse the contact information on it.
    // Guard the write against cancellation and the finite four-digit ID space.
    const emailStatus = emailConfigured(env) ? 'pending' : 'not_configured';
    const whatsappStatus = input.whatsapp !== true ? 'opted_out' : whatsappEnabled(env) ? 'pending' : 'not_configured';
    const row = await env.DB.prepare(`
      INSERT INTO tent_bookings (token,payment_reference,ticket_reference,name,email,phone,whatsapp_opt_in,
        offer_name,instructions,amount_kobo,status,created_at,email_status,whatsapp_status)
      SELECT ?,?,reference,name,email,phone,?,?,?,?,'initializing',?,?,?
      FROM reservations WHERE token=? AND status='confirmed'
        AND (SELECT COUNT(*) FROM tent_bookings WHERE ${activeBookings}) < 9999
      ON CONFLICT DO NOTHING RETURNING email`)
      .bind(input.token, reference, input.whatsapp === true ? 1 : 0, offer.name, offer.instructions, offer.price,
        date(), emailStatus, whatsappStatus, input.ticketToken).first();
    if (!row) {
      const attempt = await findBooking(env.DB, input.token);
      if (attempt) return json(publicBooking(attempt));
      const ticket = await env.DB.prepare("SELECT 1 FROM reservations WHERE token=? AND status='confirmed'")
        .bind(input.ticketToken).first();
      if (!ticket) return fail('This link does not match an active ECSTASY ticket.', 403);
      return fail('No more tent IDs are available. Contact the organizer.', 409);
    }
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
    return json(publicBooking(await findBooking(env.DB, input.token)), 201);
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
  const receipt = path.match(/^\/api\/tents\/([a-f0-9]{64})(\/verify)?$/);
  if (receipt) {
    let row = await findBooking(env.DB, receipt[1]);
    if (!row) return fail('Tent booking not found.', 404);
    if (!receipt[2] && req.method === 'GET') {
      if (row.status === 'initializing') {
        await expireUnopenedCheckouts(env.DB);
        row = await findBooking(env.DB, receipt[1]);
      }
      return json(publicBooking(row));
    }
    if (receipt[2] && req.method === 'POST') {
      await body(req);
      if (row.status === 'pending' && env.PAYSTACK_SECRET_KEY) {
        if (!(await rateLimit(req, env, 'tent-verify', 30))) return fail('Too many payment checks. Try again later.', 429);
        try { row = await verify(env, row, originFor(req, env), ctx); }
        catch { return fail('Payment verification is temporarily unavailable. Check again shortly.', 502); }
      }
      return json(publicBooking(row));
    }
  }
  return fail('Not found.', 404);
}

const adminColumns = ['tent_id','ticket_reference','name','email','phone','offer_name','amount_kobo','status','payment_reference','created_at','paid_at','email_status','whatsapp_status'];
export async function tentAdmin(req, env, ctx, path, {json, fail, body, headers, csvCell}) {
  if ((path === '/api/admin/tents' || path === '/api/admin/tents/export') && req.method === 'GET') {
    const fields = adminColumns.map(field => field === 'tent_id' ? 'tent_number' : field).join(',');
    const rows = await env.DB.prepare('SELECT token AS id,' + fields + ' FROM tent_bookings ORDER BY created_at DESC').all();
    const bookings = rows.results.map(({tent_number, ...row}) => ({...row, tent_id:tentId(tent_number)}));
    if (path === '/api/admin/tents') {
      return json({bookings, email:emailConfigured(env), whatsapp:whatsappEnabled(env)});
    }
    const csv = [adminColumns.join(','), ...bookings.map(row => adminColumns.map(field => csvCell(row[field])).join(','))].join('\r\n');
    return new Response('\ufeff' + csv, {headers:{...headers,'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="ecstasy-tent-bookings.csv"'}});
  }
  const action = path.match(/^\/api\/admin\/tents\/([a-f0-9]{64})\/(email|whatsapp|verify)$/);
  if (action && req.method === 'POST') {
    await body(req);
    const [, id, channel] = action;
    const row = await findBooking(env.DB, id);
    if (!row) return fail('Tent booking not found.', 404);
    if (channel === 'verify') {
      if (!env.PAYSTACK_SECRET_KEY || !['pending','review'].includes(row.status)) return fail('This payment cannot be checked.', 409);
      const result = await verify(env, row, originFor(req, env), ctx);
      return json({status:result.status});
    }
    if (row.status !== 'paid' || (channel === 'whatsapp' && !row.whatsapp_opt_in)) return fail('This message cannot be sent.', 409);
    if (channel === 'email' ? !emailConfigured(env) : !whatsappEnabled(env)) return fail('This channel is not configured.', 503);
    const stale = new Date(Date.now() - 120000).toISOString();
    await env.DB.prepare(`UPDATE tent_bookings SET ${channel}_status='pending' WHERE token=? AND
      (${channel}_status IN ('failed','not_configured') OR (${channel}_status='sending' AND ${channel}_updated_at<?))`)
      .bind(id, stale).run();
    await deliver(env, row, originFor(req, env), channel);
    return json({status:(await findBooking(env.DB, id))[channel + '_status']});
  }
  return fail('Not found.', 404);
}
