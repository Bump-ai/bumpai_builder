import {randomUUID} from 'node:crypto';
import {AppFunctionSlot} from '../../models/AppFunction.mongoose.js';
import {databaseConfig,AppDatabaseError} from './config.js';
export async function reserveArchiveCapacity() {
  const owner=randomUUID(),environment=databaseConfig().environment;await AppFunctionSlot.init();
  for(let slot=0;slot<(environment==='prod'?2:1);slot++){
    const key=`database-archive:${environment}:${slot}`;
    try {
      const reserved=await AppFunctionSlot.findOneAndUpdate({key,until:{$lte:new Date()}},{$set:{owner,until:new Date(Date.now()+10*60_000)}},{upsert:true,returnDocument:'after'}).lean();
      if(reserved)return async()=>{await AppFunctionSlot.updateOne({key,owner},{$set:{until:new Date(0)}});};
    }catch(error:any){if(error.code!==11000)throw error;}
  }
  throw new AppDatabaseError('Archive capacity is busy. Retry after the running snapshot finishes.','APP_DATABASE_ARCHIVE_BUSY',503);
}
