const phone = /^[1-9]\d{7,14}$/;
const replyWindowMs = 24 * 60 * 60 * 1000 - 60_000;

export function metaWhatsApp(env) {
  const {WHATSAPP_CLOUD_ACCESS_TOKEN:token, WHATSAPP_CLOUD_PHONE_ID:senderId,
    WHATSAPP_CLOUD_APP_SECRET:appSecret, WHATSAPP_CLOUD_VERIFY_TOKEN:verifyToken} = env;
  const version = env.WHATSAPP_CLOUD_API_VERSION || 'v27.0';
  const number = env.WHATSAPP_CLOUD_NUMBER;
  if (!token || !appSecret || !verifyToken || !/^\d+$/.test(senderId || '') ||
      !/^v\d+\.0$/.test(version) || !phone.test(number || '')) return null;
  return {token, senderId, appSecret, verifyToken, version, number};
}

export async function hasReplyWindow(db, booking, senderId) {
  const row = await db.prepare('SELECT last_message_at FROM tent_whatsapp_sessions WHERE booking_token=? AND sender_id=?')
    .bind(booking, senderId).first();
  return Boolean(row && Number(row.last_message_at) + replyWindowMs > Date.now());
}

export async function sendWhatsApp(config, {to, text, correlation}) {
  const response = await fetch(`https://graph.facebook.com/${config.version}/${config.senderId}/messages`, {
    method:'POST',
    headers:{Authorization:'Bearer ' + config.token, 'Content-Type':'application/json'},
    body:JSON.stringify({
      messaging_product:'whatsapp', recipient_type:'individual', to:to.slice(1),
      type:'text', text:{body:text, preview_url:false}, biz_opaque_callback_data:correlation,
    }),
    signal:AbortSignal.timeout(10000),
  });
  const data = await response.json().catch(()=>null);
  if (Number(data?.error?.code) === 131047) return 'waiting_for_whatsapp';
  if (!response.ok || !data?.messages?.[0]?.id) throw new Error('WhatsApp submission failed');
  return 'submitted';
}

async function validSignature(req, raw, secret) {
  const header = req.headers.get('x-hub-signature-256') || '';
  if (!/^sha256=[a-f0-9]{64}$/.test(header)) return false;
  const signature = Uint8Array.from(header.slice(7).match(/../g), hex=>parseInt(hex,16));
  const key = await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),
    {name:'HMAC',hash:'SHA-256'},false,['verify']);
  return crypto.subtle.verify('HMAC',key,signature,raw);
}

async function reconcileStatus(db, status) {
  const [code, attempt] = String(status?.biz_opaque_callback_data || '').split('|');
  if (!/^TR[A-F0-9]{10}$/.test(code) || !attempt) return;
  if (status.status === 'delivered' || status.status === 'read') {
    await db.prepare(`UPDATE tent_bookings SET whatsapp_status='delivered'
      WHERE payment_reference=? AND whatsapp_updated_at=?
        AND whatsapp_status IN ('sending','submitted','failed')`).bind(code,attempt).run();
  }
  if (status.status === 'failed') {
    await db.prepare(`UPDATE tent_bookings SET whatsapp_status='failed'
      WHERE payment_reference=? AND whatsapp_updated_at=? AND whatsapp_status IN ('sending','submitted')`)
      .bind(code,attempt).run();
  }
}

export async function whatsappWebhook(req, env, config, {json,fail,sameSecret}, onMessage) {
  if (!config) return fail('WhatsApp unavailable.',503);
  if (req.method === 'GET') {
    const query = new URL(req.url).searchParams;
    const challenge = query.get('hub.challenge');
    if (query.get('hub.mode') !== 'subscribe' || !/^\d{1,40}$/.test(challenge || '') ||
        !sameSecret(query.get('hub.verify_token') || '',config.verifyToken)) return fail('Invalid webhook verification.',403);
    return new Response(challenge,{headers:{'Content-Type':'text/plain','Cache-Control':'no-store'}});
  }
  if (req.method !== 'POST') return fail('Method not allowed.',405);
  const raw = await req.arrayBuffer();
  if (raw.byteLength > 128000) return fail('Request too large.',413);
  if (!(await validSignature(req,raw,config.appSecret))) return fail('Invalid webhook signature.',401);
  let event;
  try { event = JSON.parse(new TextDecoder().decode(raw)); }
  catch { return fail('Invalid webhook JSON.'); }
  if (event.object !== 'whatsapp_business_account') return json({ok:true});
  for (const entry of event.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value;
      if (change.field !== 'messages' || value?.metadata?.phone_number_id !== config.senderId) continue;
      for (const status of value.statuses || []) await reconcileStatus(env.DB,status);
      for (const message of value.messages || []) {
        const candidates = message.type === 'text' && typeof message.text?.body === 'string'
          ? [...new Set(message.text.body.match(/\bTR[A-F0-9]{10}\b/gi)?.map(code=>code.toUpperCase()))] : [];
        const code = candidates.length === 1 && candidates[0];
        const timestamp = Number(message.timestamp) * 1000;
        if (!code || !phone.test(message.from || '') ||
            !Number.isSafeInteger(timestamp) || timestamp > Date.now() + 60_000 ||
            timestamp + replyWindowMs <= Date.now()) continue;
        await onMessage(code,'+' + message.from,timestamp);
      }
    }
  }
  return json({ok:true});
}
