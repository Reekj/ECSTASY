export const emailConfigured=env=>Boolean(
  (env.BREVO_API_KEY&&env.BREVO_SENDER_EMAIL)||(env.RESEND_API_KEY&&env.TICKET_FROM_EMAIL)
);

export async function sendEmail(env,{to,bcc=[],subject,html,attachment,key},fetcher){
  const headers={'Content-Type':'application/json'};
  const brevo=env.BREVO_API_KEY&&env.BREVO_SENDER_EMAIL;
  let url,payload;
  if(brevo){
    url='https://api.brevo.com/v3/smtp/email';
    headers['api-key']=env.BREVO_API_KEY;
    // Keep the same key on retry while staying within Brevo's size limit.
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(key));
    const idempotencyKey=Array.from(new Uint8Array(digest,0,16),byte=>byte.toString(16).padStart(2,'0')).join('');
    payload={
      sender:{name:'ECSTASY RAVE',email:env.BREVO_SENDER_EMAIL},
      replyTo:{email:env.BREVO_SENDER_EMAIL},
      to:[{email:to}],
      subject,
      htmlContent:html,
      headers:{idempotencyKey},
    };
    if(bcc.length)payload.bcc=bcc.map(email=>({email}));
    if(attachment)payload.attachment=[{name:attachment.filename,content:attachment.content}];
  }else{
    url='https://api.resend.com/emails';
    headers.Authorization='Bearer '+env.RESEND_API_KEY;
    headers['Idempotency-Key']=key;
    payload={from:env.TICKET_FROM_EMAIL,to:[to],subject,html};
    if(bcc.length)payload.bcc=bcc;
    if(attachment)payload.attachments=[attachment];
  }
  const response=await fetcher(url,{
    method:'POST',headers,body:JSON.stringify(payload),signal:AbortSignal.timeout(15000),
  });
  const data=await response.json().catch(()=>({}));
  if(brevo&&response.status===400&&data.code==='duplicate_parameter')return '';
  if(!response.ok)throw new Error('Email provider returned HTTP '+response.status);
  return String((brevo?data.messageId:data.id)||'');
}
