// D1-style database adapter backed by Turso (libSQL, SQLite-compatible) for Vercel.
import {createClient} from '@libsql/client';
import {MIGRATIONS} from './migrations.js';

let client, ready;
function getClient(testMode){
  if(!client){
    const url=testMode?process.env.TENT_TEST_DATABASE_URL:process.env.TURSO_DATABASE_URL;
    if(!url)return null;
    const authToken=testMode?process.env.TENT_TEST_DATABASE_AUTH_TOKEN:process.env.TURSO_AUTH_TOKEN;
    if(testMode){
      const liveUrl=process.env.TURSO_DATABASE_URL;
      if(!authToken||(liveUrl&&new URL(url).host===new URL(liveUrl).host))return null;
    }
    client=createClient({url,authToken});
  }
  return client;
}
async function migrate(c){
  await c.execute('CREATE TABLE IF NOT EXISTS _migrations (filename TEXT PRIMARY KEY)');
  for(const [file,sql] of MIGRATIONS){
    const done=await c.execute({sql:'SELECT filename FROM _migrations WHERE filename=?',args:[file]});
    if(done.rows.length)continue;
    const statements=sql.split('--> statement-breakpoint').map(s=>s.trim()).filter(Boolean);
    await c.batch([...statements,{sql:'INSERT OR IGNORE INTO _migrations VALUES (?)',args:[file]}],'write');
  }
}
const plain=row=>row?Object.fromEntries(Object.entries(row).map(([k,v])=>[k,typeof v==='bigint'?Number(v):v])):null;

export async function getDB(testMode=false){
  const c=getClient(testMode);
  if(!c)return null;
  if(!ready)ready=migrate(c).catch(e=>{ready=undefined;throw e;});
  await ready;
  function prepare(sql,args=[]){
    return {
      query:{sql,args},
      bind(...values){return prepare(sql,values)},
      async first(){const r=await c.execute({sql,args});return plain(r.rows[0]||null)},
      async all(){const r=await c.execute({sql,args});return {results:r.rows.map(plain)}},
      async run(){const r=await c.execute({sql,args});return {meta:{changes:Number(r.rowsAffected)}}}
    };
  }
  return {prepare,async batch(statements){
    return c.batch(statements.map(statement=>statement.query),'write');
  }};
}
