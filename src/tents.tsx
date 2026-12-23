import React,{useEffect,useState} from 'react';
import {api,downloadAdminCsv,errorText,post} from './api';

type Offer = {open:false}|{open:true,name:string,amount:number,instructions:string,whatsapp:boolean,method:'paystack'|'whatsapp_transfer',maxQuantity:number};
type Booking = {
  status:'initializing'|'pending'|'paid'|'checkout_failed'|'review';
  tentIds:string[];
  quantity:number;
  reference:string;
  whatsappUrl:string|null;
  name:string;
  amount:number;
  instructions:string|null;
  checkoutUrl:string|null;
  emailStatus:string;
  whatsappStatus:string;
};
const money = (kobo:number) => new Intl.NumberFormat('en-NG',{style:'currency',currency:'NGN'}).format(kobo/100);
const storageKey = 'ecstasy-tent-checkout';
const readCheckout = () => {
  try { return sessionStorage.getItem(storageKey) || ''; }
  catch { return ''; }
};
function rememberCheckout(token:string) {
  try { sessionStorage.setItem(storageKey,token); } catch { /* The confirmation URL still works. */ }
}
function privateToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)),byte=>byte.toString(16).padStart(2,'0')).join('');
}

export function useTentOffer() {
  const [offer,setOffer]=useState<Offer|null>(null);
  useEffect(()=>{
    let current=true;
    void api<Offer>('/api/tents/status').then(result=>{if(current)setOffer(result)}).catch(()=>{});
    return ()=>{current=false};
  },[]);
  return offer;
}

export function TentSection({offer}:{offer:Offer|null}) {
  if(!offer?.open)return null;
  return <section className="cream tent-section" id="tents" aria-labelledby="tents-title">
    <div><h2 id="tents-title">BOOK A TENT.</h2><p>{offer.name}</p></div>
    <div className="tent-section-action">
      <strong>{money(offer.amount)}</strong>
      <a className="solid" href="/tents">BOOK A TENT</a>
      <small>An ECSTASY ticket is required.</small>
    </div>
  </section>;
}

function TentShell({children}:{children:React.ReactNode}) {
  return <main className="ticket-page mint"><div className="ticket-page-wrap tent-page-wrap">
    <a href="/" aria-label="Back to ECSTASY"><img className="logo-symbol" src="/assets/logo.png" alt="ECSTASY" width="84" height="54"/></a>
    {children}
    <a className="outline" href="/#tickets">BACK TO ECSTASY</a>
  </div></main>;
}

export function TentCheckout() {
  const [offer,setOffer]=useState<Offer|null>(null);
  const [resume,setResume]=useState('');
  const [passToken,setPassToken]=useState('');
  const [quantity,setQuantity]=useState('1');

  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  useEffect(()=>{
    let current=true;
    void api<Offer>('/api/tents/status').then(result=>{if(current)setOffer(result)}).catch(e=>{if(current)setError(errorText(e))});
    const supplied=new URLSearchParams(location.hash.slice(1)).get('ticket')||'';
    if(/^[a-f0-9]{64}$/.test(supplied)){
      setPassToken(supplied);
      history.replaceState(null,'',location.pathname);
    }
    const saved=readCheckout();
    if(saved)void api<Booking>('/api/tents/'+saved).then(result=>{
      if(current&&result.status!=='checkout_failed')setResume(saved);
    }).catch(()=>{});
    return ()=>{current=false};
  },[]);
  async function checkout(event:React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(busy||!offer?.open)return;
    setError('');
    const form=new FormData(event.currentTarget);
    const ticketReference=String(form.get('ticketReference')||'').trim().toUpperCase();
    if(!passToken&&!/^EYC-[A-F0-9]{10}$/.test(ticketReference)){
      setError('Enter the ECSTASY ticket reference from your confirmation email.');return;
    }
    const count=Number(quantity);
    if(!Number.isInteger(count)||count<1||count>offer.maxQuantity){
      setError('Choose a number of tents between 1 and '+offer.maxQuantity+'.');
      return;
    }
    setBusy(true);
    const token=privateToken();
    rememberCheckout(token);
    try {
      const result=await post<Booking>('/api/tents/checkout',{
        token,...(passToken?{ticketToken:passToken}:{ticketReference}),quantity:count,
        amount:offer.amount*count,privacy:form.has('privacy'),whatsapp:form.has('whatsapp'),website:form.get('website'),
      });
      if(result.checkoutUrl)location.assign(result.checkoutUrl);
      else location.assign('/tent/'+token+(result.whatsappUrl?'#whatsapp':''));
    } catch(e) {
      // Recover the saved checkout if the network dropped after it was created.
      const existing=await api<Booking>('/api/tents/'+token).catch(()=>null);
      if(existing&&existing.status!=='checkout_failed')setResume(token);
      setError(errorText(e));
      setBusy(false);
    }
  }
  return <TentShell><article className="pass tent-card">
    <h1>BOOK A TENT.</h1>
    {error&&<p className="reg-error" role="alert">{error}</p>}
    {resume&&<a className="outline" href={'/tent/'+resume}>VIEW YOUR LAST BOOKING</a>}
    {!offer ? !error&&<p role="status">Checking tent availability…</p> : !offer.open ? <p>Tent bookings are closed.</p> : <>
      <div className="tent-offer"><h2>{offer.name}</h2><strong>{money(offer.amount)} per tent</strong></div>
      <p className="tent-instructions">{offer.instructions}</p>
      <form className="tent-form" onSubmit={checkout}>
        {passToken ? <div className="tent-actions">
          <p>Using the ECSTASY pass you opened this page from.</p>
          <button className="outline" type="button" onClick={()=>setPassToken('')}>USE A DIFFERENT TICKET</button>
        </div> : <div className="tent-fields">
          <label>ECSTASY ticket reference<input name="ticketReference" type="text" autoComplete="off"
            autoCapitalize="characters" spellCheck={false} placeholder="EYC-…" required /></label>
          <small>Find the reference on your pass or in your ticket confirmation email.</small>
        </div>}
        {offer.method==='whatsapp_transfer'&&<div className="tent-fields">
          <label>Number of tents<input name="quantity" type="number" min={1} max={offer.maxQuantity} step={1}
            inputMode="numeric" value={quantity} onChange={event=>setQuantity(event.target.value)} required /></label>
          <strong>Total {money(offer.amount*(Number(quantity)||0))}</strong>
        </div>}
        <input name="website" tabIndex={-1} autoComplete="off" hidden aria-hidden />
        <label className="tent-check"><input name="privacy" type="checkbox" required />Use the contact details on my ticket to process this booking and email my tent confirmation.</label>
        {offer.whatsapp&&<label className="tent-check"><input name="whatsapp" type="checkbox" />Also send my confirmation to the WhatsApp number on my ticket.</label>}
        <button className="solid" type="submit" disabled={busy}>{offer.method==='whatsapp_transfer'
          ? busy?'SAVING BOOKING…':'CONTINUE TO WHATSAPP'
          : busy?'OPENING PAYSTACK…':'PAY '+money(offer.amount)}</button>
      </form>
    </>}
  </article></TentShell>;
}

export function TentConfirmation() {
  const token=location.pathname.split('/')[2]||'';
  const path='/api/tents/'+token;
  const [booking,setBooking]=useState<Booking|null>(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [copied,setCopied]=useState(false);
  useEffect(()=>{
    let current=true;
    rememberCheckout(token);
    const returning=new URLSearchParams(location.search).has('reference')||new URLSearchParams(location.search).has('trxref');
    const openingWhatsApp=location.hash==='#whatsapp';
    if(returning||openingWhatsApp)history.replaceState(null,'',location.pathname);
    const load=returning?post<Booking>(path+'/verify',{}):api<Booking>(path);
    void load.catch(async e=>{
      if(!returning)throw e;
      const result=await api<Booking>(path);
      if(current)setError(errorText(e));
      return result;
    }).then(result=>{
      if(!current)return;
      setBooking(result);
      if(openingWhatsApp&&result.whatsappUrl)location.assign(result.whatsappUrl);
    }).catch(e=>{if(current)setError(errorText(e))});
    return ()=>{current=false};
  },[path,token]);
  useEffect(()=>{
    if(!booking||!['pending','initializing'].includes(booking.status))return;
    const timer=setInterval(()=>{void api<Booking>(path).then(setBooking).catch(()=>{})},5000);
    return ()=>clearInterval(timer);
  },[path,booking?.status]);
  async function checkPayment() {
    setBusy(true);
    setError('');
    try { setBooking(await post<Booking>(path+'/verify',{})); }
    catch(e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }
  async function copyLink() {
    try { await navigator.clipboard.writeText(location.origin+location.pathname);setCopied(true); }
    catch { setError('Copy the booking link from your address bar.'); }
  }
  return <TentShell><article className="pass tent-card">
    <h1>{booking?.status==='paid'?'TENT CONFIRMED.':'YOUR TENT BOOKING.'}</h1>
    {error&&<p className="reg-error" role="alert">{error}</p>}
    {!booking ? !error&&<p role="status">Loading your booking…</p> : <>
      <div className="tent-offer"><h2>{booking.name}</h2><strong>{booking.status==='paid'?'Paid ':''}{money(booking.amount)}</strong></div>
      {booking.status==='paid' ? <>
        <div className="tent-id"><span>{booking.quantity===1?'TENT ID':'TENT IDS'}</span>
          <ul className="tent-id-list">{booking.tentIds.map(id=><li key={id}>{id}</li>)}</ul>
        </div>
        <p className="tent-instructions">{booking.instructions}</p>
        {booking.whatsappStatus==='waiting_for_whatsapp'&&booking.whatsappUrl&&<>
          <p>To receive your confirmation on WhatsApp, send the prefilled message from the number on your ticket.</p>
          <a className="outline" href={booking.whatsappUrl}>REQUEST WHATSAPP CONFIRMATION</a>
        </>}
        <button className="outline" onClick={()=>void copyLink()}>{copied?'LINK COPIED':'COPY PRIVATE BOOKING LINK'}</button>
        <p className="preview-note">Save this private link and show your tent IDs at collection.</p>
      </> : booking.whatsappUrl ? <>
        <p><strong>{booking.quantity} {booking.quantity===1?'tent':'tents'}</strong> · Booking {booking.reference}</p>
        <p>Send the prefilled WhatsApp message to get the organizer’s bank details. Once the organizer confirms payment, we’ll email your tent IDs to the address on your ticket.</p>
        <a className="solid" href={booking.whatsappUrl}>OPEN WHATSAPP</a>
        <button className="outline" onClick={()=>void copyLink()}>{copied?'LINK COPIED':'COPY PRIVATE BOOKING LINK'}</button>
        <p className="preview-note">Save this link to see your tent IDs once payment is approved.</p>
      </> : booking.status==='pending' ? <>
        <p>Payment is awaiting confirmation. If you already paid, check your payment before trying again.</p>
        <div className="tent-actions">
          <button className="solid" disabled={busy} onClick={()=>void checkPayment()}>{busy?'CHECKING…':'CHECK PAYMENT'}</button>
          {booking.checkoutUrl&&<a className="outline" href={booking.checkoutUrl}>RETURN TO PAYSTACK</a>}
        </div>
      </> : booking.status==='review' ? <p>Your payment requires organizer review. Keep this link and your Paystack receipt.</p>
        : booking.status==='initializing' ? <p role="status">Preparing your checkout…</p>
        : <a className="solid" href="/tents">START A NEW CHECKOUT</a>}
    </>}
  </article></TentShell>;
}

type TentRow={
  id:string; ticket_reference:string; name:string; email:string; phone:string;
  amount_kobo:number; status:Booking['status']; payment_reference:string; paid_at:string|null;
  email_status:string; whatsapp_status:string;
  method:'paystack'|'whatsapp_transfer'; quantity:number; tent_ids:string[]; verified_reference:string|null;
};
type TentRecords={bookings:TentRow[],email:boolean,whatsapp:boolean};

export function AdminTents() {
  const [data,setData]=useState<TentRecords|null>(null);
  const [search,setSearch]=useState('');
  const [notice,setNotice]=useState('');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const refresh=async()=>{try{setData(await api<TentRecords>('/api/admin/tents'))}catch(e){setError(errorText(e))}};
  useEffect(()=>{void refresh();const timer=setInterval(refresh,15000);return()=>clearInterval(timer)},[]);
  const rows=data?.bookings.filter(row=>
    [...row.tent_ids,row.ticket_reference,row.name,row.email,row.phone,row.payment_reference,row.verified_reference]
      .some(value=>value?.toLowerCase().includes(search.trim().toLowerCase())),
  )||[];
  async function action(id:string,channel:string,payload:unknown={}) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result=await post<{status:string,tentIds?:string[]}>('/api/admin/tents/'+id+'/'+channel,payload);
      setNotice(channel==='approve-transfer' ? 'Payment approved. Tent IDs '+result.tentIds?.join(', ')+' assigned.'
        : channel==='email' ? 'Confirmation email submitted for delivery with tent IDs '+result.tentIds?.join(', ')+'.'
          : (channel==='verify'?'Payment':'WhatsApp')+' status · '+result.status.replaceAll('_',' '));
    } catch(e) { setError(errorText(e)); }
    finally { await refresh(); setBusy(false); }
  }
  return <section id="tent-records" aria-labelledby="tent-records-title">
    <div className="admin-heading attendee-heading">
      <h2 id="tent-records-title">TENT BOOKINGS ({data?.bookings.length??0})</h2>
      <button className="outline" onClick={()=>void downloadAdminCsv('/api/admin/tents/export','ecstasy-tent-bookings.csv').catch(e=>setError(errorText(e)))}>EXPORT TENT CSV</button>
    </div>
    {error&&<p className="reg-error" role="alert">{error}</p>}
    {notice&&<p className="admin-notice" role="status">{notice}</p>}
    <div className="admin-filters"><input aria-label="Search tent bookings" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search tent ID, ticket, contact or payment reference…"/></div>
    <div className="admin-table-wrap"><table className="admin-table">
      <thead><tr><th>Tent IDs</th><th>Buyer</th><th>Payment</th><th>Email</th><th>WhatsApp</th><th>Actions</th></tr></thead>
      <tbody>{rows.map(row=><tr key={row.id}>
        <td><b>{row.tent_ids.join(', ')||'—'}</b>
          <small>{row.quantity} {row.quantity===1?'tent':'tents'}<br/>{row.ticket_reference}</small></td>
        <td><b>{row.name}</b><small>{row.email}<br/>{row.phone}</small></td>
        <td>{money(row.amount_kobo)} · {row.status.replaceAll('_',' ')}
          <small>{row.method==='whatsapp_transfer'?'WhatsApp transfer':'Paystack'} · {row.payment_reference}</small>
          {row.verified_reference&&<small>Verified credit {row.verified_reference}</small>}
        </td>
        <td>{row.email_status.replaceAll('_',' ')}</td>
        <td>{row.whatsapp_status==='waiting_for_whatsapp'?'Waiting for buyer’s WhatsApp message':row.whatsapp_status.replaceAll('_',' ')}</td>
        <td><div className="table-actions">
          {row.method==='paystack'&&['pending','review'].includes(row.status)&&<button disabled={busy} onClick={()=>void action(row.id,'verify')}>Check payment</button>}
          {row.method==='whatsapp_transfer'&&row.status==='pending'&&<details className="tent-approval">
            <summary>Review transfer</summary>
            <form className="tent-form" onSubmit={event=>{
              event.preventDefault();
              const form=new FormData(event.currentTarget);
              void action(row.id,'approve-transfer',{bankReference:form.get('bankReference'),creditConfirmed:form.has('creditConfirmed')});
            }}>
              <label>Credit reference from your bank<input name="bankReference" autoComplete="off" maxLength={120} required /></label>
              <label className="tent-check"><input name="creditConfirmed" type="checkbox" required />
                I matched the {money(row.amount_kobo)} credit in my bank history to booking {row.payment_reference}.
              </label>
              <button type="submit" disabled={busy}>Approve and assign tent IDs</button>
            </form>
          </details>}
          {row.status==='paid'&&data?.email&&row.tent_ids.length>0&&<button disabled={busy}
            onClick={()=>void action(row.id,'email',{requestId:crypto.randomUUID()})}>Resend confirmation email</button>}
          {row.status==='paid'&&data?.whatsapp&&['pending','sending','failed','not_configured'].includes(row.whatsapp_status)&&<button disabled={busy} onClick={()=>void action(row.id,'whatsapp')}>Retry WhatsApp</button>}
        </div></td>
      </tr>)}
      {!rows.length&&<tr><td colSpan={6}>{data?'No matching tent bookings.':'Loading tent bookings…'}</td></tr>}</tbody>
    </table></div>
  </section>;
}
