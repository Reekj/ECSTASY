import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
export function makeDB(filename=':memory:'){
  if(filename!==':memory:')fs.mkdirSync(path.dirname(filename),{recursive:true});
  const database=new DatabaseSync(filename);database.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
  database.exec('CREATE TABLE IF NOT EXISTS _local_migrations (filename TEXT PRIMARY KEY)');
  for(const file of fs.readdirSync(new URL('../drizzle/',import.meta.url)).filter(f=>f.endsWith('.sql')).sort()){
    if(database.prepare('SELECT filename FROM _local_migrations WHERE filename=?').get(file))continue;
    database.exec('BEGIN');
    try{database.exec(fs.readFileSync(new URL('../drizzle/'+file,import.meta.url),'utf8').replaceAll('--> statement-breakpoint',''));database.prepare('INSERT INTO _local_migrations VALUES (?)').run(file);database.exec('COMMIT')}catch(e){database.exec('ROLLBACK');throw e}
  }
  function prepare(sql,values=[]){
    return {query:{sql,values},bind(...args){return prepare(sql,args)},async first(){return database.prepare(sql).get(...values)||null},async all(){return {results:database.prepare(sql).all(...values)}},async run(){const r=database.prepare(sql).run(...values);return {meta:{changes:Number(r.changes)}}}};
  }
  return {prepare,async batch(statements){
    database.exec('BEGIN');
    try {
      const results=statements.map(({query:{sql,values}})=>database.prepare(sql).run(...values));
      database.exec('COMMIT');
      return results;
    } catch(error) {
      database.exec('ROLLBACK');
      throw error;
    }
  },close:()=>database.close()};
}
