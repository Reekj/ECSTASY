export function localKey(){return sessionStorage.getItem('ecstasy-local-admin')||''}

export async function api<T>(path:string, options:RequestInit={}):Promise<T>{
  const key=path.startsWith('/api/admin/')?localKey():'';
  const headers=new Headers(options.headers);
  if(options.body)headers.set('Content-Type','application/json');
  if(key)headers.set('x-ecstasy-local-admin',key);
  const response=await fetch(path,{...options,credentials:'same-origin',headers});
  const data=await response.json().catch(()=>({error:'Unable to connect to the booking server.'}));
  if(!response.ok)throw new Error(data.error||'Request failed.');
  return data;
}
export const post=<T,>(path:string,data:unknown)=>api<T>(path,{method:'POST',body:JSON.stringify(data)});
export const errorText=(e:unknown)=>e instanceof Error?e.message:'Something went wrong. Please try again.';

export async function downloadAdminCsv(path:string, filename:string){
  const key=localKey();
  const response=await fetch(path,{headers:key?{'x-ecstasy-local-admin':key}:undefined});
  if(!response.ok)throw new Error('Export failed.');
  const url=URL.createObjectURL(await response.blob());
  const link=document.createElement('a');
  link.href=url;
  link.download=filename;
  link.click();
  URL.revokeObjectURL(url);
}
