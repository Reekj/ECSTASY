import {spawn} from 'node:child_process';
const node=process.execPath;
const api=spawn(node,['--env-file-if-exists=.env.local','--watch','scripts/local-server.mjs'],{stdio:'inherit'});
const vite=spawn(node,['node_modules/vite/bin/vite.js','--host','0.0.0.0',...process.argv.slice(2)],{stdio:'inherit'});
let closing=false;const stop=()=>{if(closing)return;closing=true;api.kill();vite.kill()};process.on('SIGINT',stop);process.on('SIGTERM',stop);api.on('exit',stop);vite.on('exit',stop);
