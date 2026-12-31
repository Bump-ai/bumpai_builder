import {createHash} from 'node:crypto';
import {mkdtemp,open,rm,stat} from 'node:fs/promises';
import {createReadStream,createWriteStream} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {createGzip} from 'node:zlib';
import Cursor from 'pg-cursor';
import {gridPlan,csvCell,type GridRequest} from './grid.js';
import {assertDatabaseVerified} from './schema.js';
import {withProjectTransaction} from './postgres.js';
import {appIdentifier,AppDatabaseError,quoteIdentifier as q} from './config.js';
import {reserveArchiveCapacity} from './admission.js';
import {removeArchive,ARCHIVE_MAX_BYTES,type LocalArchive} from './archive.js';
export async function createFilteredCsv(projectId:string,name:string,input:GridRequest):Promise<LocalArchive&{rowCount:number}> {
  const release=await reserveArchiveCapacity();let directory:string|undefined;
  try {
    const schema=await assertDatabaseVerified(projectId),table=schema.tables.find(table=>table.name===appIdentifier(name));if(!table)throw new AppDatabaseError('Table not found.');
    const plan=gridPlan(table,input);directory=await mkdtemp(path.join(tmpdir(),'bump-db-'));const raw=path.join(directory,'data.csv'),filename=path.join(directory,'archive.gz'),handle=await open(raw,'wx',0o600);let bytes=0,count=0;const deadline=Date.now()+300_000;
    const append=async(text:string)=>{const length=Buffer.byteLength(text);bytes+=length;if(length>2*1024*1024||bytes>ARCHIVE_MAX_BYTES||Date.now()>deadline)throw new AppDatabaseError('CSV export exceeded its 512 MB, 2 MB per-record or five-minute limit. Narrow the selection.','APP_DATABASE_ARCHIVE_LIMIT',413);await handle.write(text);};
    try {
      await withProjectTransaction(projectId,'manager',async client=>{
        await append('\uFEFF'+plan.columns.map(csvCell).join(',')+'\r\n');
        const cursor=client.query(new Cursor(`SELECT ${plan.columns.map(q).join(',')} FROM app.${q(table.name)}${plan.where}${plan.order}`,plan.parameters));
        try{while(true){const batch=await cursor.read(8);for(const row of batch){await append(plan.columns.map(column=>csvCell(row[column])).join(',')+'\r\n');count++;}if(batch.length<8)break;}}finally{await cursor.close();}
      },undefined,true,'REPEATABLE READ');
    }finally{await handle.close();}
    const hash=createHash('sha256');await pipeline(createReadStream(raw),createGzip(),new Transform({transform(chunk,_encoding,callback){hash.update(chunk);callback(null,chunk);}}),createWriteStream(filename,{flags:'wx',mode:0o600}),{signal:AbortSignal.timeout(120_000)});await rm(raw);
    return {directory,filename,sizeBytes:(await stat(filename)).size,checksum:hash.digest('hex'),rowCount:count,header:{type:'header',version:2,projectId,revision:schema.revision,includesAccounts:false,definitions:[]}};
  }catch(error){if(directory)await removeArchive({directory});throw error;}
  finally{await release();}
}
