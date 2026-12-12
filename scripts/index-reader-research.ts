// Explicit catch-up for a large private library, using the worker's normal bounded batches.
import {sql,closeDb} from '@agidawn/backend/db';
import {indexResearch} from '../modules/reader/research/indexer.ts';
import {localModelAvailable} from '../modules/reader/research/local.ts';

const args=process.argv.slice(2);
if(args.length!==2||args[0]!=='--database'||!args[1])
  throw new Error('usage: node --env-file=.env scripts/index-reader-research.ts --database <reader database>');
try{
  const [target]=await sql`SELECT current_database() AS name,to_regclass('reader_question_inbox') AS research`;
  if(target!.name!==args[1]||!target!.research)throw new Error('Database name must match and reader research migrations must be applied');
  console.log(JSON.stringify({database:target!.name,semantic:localModelAvailable()}));
  let documents=0,inbox=0;
  for(;;){
    const {indexed,matched}=await indexResearch();
    documents+=indexed;inbox+=matched;
    console.log(JSON.stringify({documents,inbox}));
    if(!indexed)break;
  }
}finally{await closeDb();}
