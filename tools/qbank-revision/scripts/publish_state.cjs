'use strict';
// Publish one prebuilt state JSON to the production qbank-auth store.
// Usage: node publish_state.cjs <state.json> <expected-current-revision> [root]
const fs=require('node:fs');
const path=require('node:path');
const {createFileStore}=require('/home/orangepi/qbank/app/qbank-auth/fs-store.cjs');
const {appendOperation}=require('/home/orangepi/qbank/app/qbank-auth/operations.cjs');

(async()=>{
  const [stateFile,expectedRaw,root='/home/orangepi/qbank/data/qbank-auth']=process.argv.slice(2);
  const expected=Number(expectedRaw);
  if(!stateFile||!Number.isSafeInteger(expected))throw new Error('usage: publish_state.cjs <state.json> <expected-revision> [root]');
  const next=JSON.parse(fs.readFileSync(stateFile,'utf8'));
  if(!next||next.format!=='qbank-state-1')throw new Error('invalid state format');
  if(next.revision!==expected+1)throw new Error(`state revision ${next.revision} != expected+1 ${expected+1}`);
  const store=createFileStore({root});
  const current=await store.readState(next.bank_id);
  if(!current)throw new Error('current state missing');
  if(current.revision!==expected)throw new Error(`revision conflict: current ${current.revision}, expected ${expected}`);
  if(!await store.createState(next))throw new Error('state already exists (revision collision)');
  const verified=await store.readState(next.bank_id);
  if(verified.revision!==next.revision||verified.release_id!==next.release_id)throw new Error('published state verification failed');
  let pipeline=await store.readOperations(next.bank_id);
  if(!pipeline)throw new Error('operation pipeline missing');
  if(pipeline.current_revision<verified.revision){
    const updated=appendOperation(pipeline,verified,verified.operation_event);
    if(!await store.writeOperations(updated))throw new Error('pipeline write rejected');
    pipeline=updated;
  }
  if(pipeline.current_revision!==verified.revision)throw new Error(`pipeline revision ${pipeline.current_revision} != state ${verified.revision}`);
  const last=pipeline.revisions[pipeline.revisions.length-1];
  console.log(JSON.stringify({bank_id:verified.bank_id,name:verified.name,revision:verified.revision,release_version:verified.release_version_label,
    questions:verified.formal.length,release_id:verified.release_id,release_name:verified.release_name,
    operation:{revision:last.revision,kind:last.kind,operator:last.operator,note:last.note,revised_count:last.revised_count,changed_count:last.changed_count,question_count:last.question_count}},null,1));
})().catch(error=>{console.error('PUBLISH_ERROR',error.message);process.exit(1);});
