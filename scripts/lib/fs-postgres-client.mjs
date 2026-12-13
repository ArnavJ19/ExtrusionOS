import { spawn, spawnSync } from 'node:child_process';

// Slow local machines (Docker Desktop on Windows) can raise this; CI keeps the default.
const statementTimeout=Number(process.env.FS_REPLAY_SQL_TIMEOUT_MS)||180000;

export function localFsPostgres() {
  const container=process.env.FS_REPLAY_DOCKER_CONTAINER;
  let executable=process.env.FS_REPLAY_PSQL||'psql',args=['-X','-qAt','-v','ON_ERROR_STOP=1'];
  if(container){
    if(!/^extrusionos-fs-[a-z0-9-]+$/.test(container))throw Error('Unexpected FS replay container name');
    const docker=process.env.FS_REPLAY_DOCKER_BIN||'docker';
    const inspected=spawnSync(docker,['inspect','--type','container',container],{encoding:'utf8',timeout:15000,windowsHide:true});
    if(inspected.status!==0||JSON.parse(inspected.stdout)[0]?.Config?.Labels?.['codex.fs-replay']!=='true'){
      throw Error('The container must be labeled codex.fs-replay=true');
    }
    executable=docker;args=['exec','-i',container,'psql',...args,'-U','postgres','-d','fs_replay'];
  }else{
    const value=process.env.FS_REPLAY_DATABASE_URL;
    if(!value)throw Error('Set FS_REPLAY_DATABASE_URL to a fresh local PostgreSQL 17 database named fs_replay');
    const url=new URL(value);
    if(!['postgres:','postgresql:'].includes(url.protocol)||!['localhost','127.0.0.1','[::1]'].includes(url.hostname)||url.pathname!=='/fs_replay'||url.search||url.hash)throw Error('Only a local fs_replay database without connection overrides is allowed');
    args.push('--dbname',value);
  }
  const sql=input=>{
    const result=spawnSync(executable,args,{input,encoding:'utf8',timeout:statementTimeout,maxBuffer:16*1024*1024,windowsHide:true});
    if(result.status!==0){
      const migration=result.stdout?.split(/\r?\n/).findLast(line=>line.startsWith('Replay '));
      throw Error([migration,result.stderr||result.error?.message||'PostgreSQL verification failed'].filter(Boolean).join('\n'));
    }
    return result.stdout.trim();
  };
  const session=()=>{
    const child=spawn(executable,args,{stdio:['pipe','pipe','pipe'],windowsHide:true});
    let stdout='',stderr='';
    child.stdout.on('data',data=>{stdout+=data;});child.stderr.on('data',data=>{stderr+=data;});
    const timer=setTimeout(()=>child.kill(),60000);
    const completed=new Promise((resolve,reject)=>{
      child.on('error',error=>{clearTimeout(timer);reject(error);});
      child.on('close',code=>{clearTimeout(timer);if(code===0)resolve(stdout.trim());else reject(Error(stderr||`psql exited ${code}`));});
    });
    return {child,completed,output:()=>stdout};
  };
  return {sql,session};
}
