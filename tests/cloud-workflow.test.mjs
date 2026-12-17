import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {parseDelta,validateStandardQuestion,parseModelReply,sha256,deltaPackage} from '../desktop/shared/intake.ts';
import {readManifest,readQuestionFile,readOperationsFile} from '../desktop/shared/sync.ts';
import {encodeUpload} from '../tools/encode-upload.mjs';
import {buildConfirmedUpload} from '../web/src/intake-upload.ts';

const require=createRequire(import.meta.url);
const {createHandler}=require('../cloud/qbank-auth/service.cjs');
const fixture=fs.readFileSync(new URL('./fixtures/intake/mobile-delta.json',import.meta.url),'utf8');
const {delta,questions}=parseDelta(fixture),id=delta.bank_id;
const key='b'.repeat(64);

function setup(){
  const states=new Map(),latest=new Map(),records=new Map(),operationFiles=new Map();
  const env={QBANK_SESSION_SECRET:'a'.repeat(64),
    QBANK_UPLOAD_ENABLED:'true',QBANK_SYNC_ENABLED:'true',QBANK_CLOUD_CREATORS:JSON.stringify(['maintainer-tests']),
    QBANK_BANKS:JSON.stringify([{bank_id:id,name:delta.name}]),
    QBANK_MAINTAINERS:JSON.stringify([{id:'maintainer-tests',key_sha256:sha256(key),grants:{[id]:['upload','merge']}}]),
    QBANK_DESKTOP_LATEST_PATH:fileURLToPath(new URL('../package.json',import.meta.url))};
  const store={
    async readState(bank){return latest.has(bank)?structuredClone(latest.get(bank)):null;},
    async readStateAt(bank,revision){const s=states.get(`${bank}/${revision}`);return s?structuredClone(s):null;},
    async listStates(bank){return [...states.values()].filter(s=>s.bank_id===bank).sort((a,b)=>b.revision-a.revision).map(s=>structuredClone(s));},
    async createState(state){const k=`${state.bank_id}/${state.revision}`;if(states.has(k))return false;const current=latest.get(state.bank_id);if(current&&current.revision>=state.revision)return false;states.set(k,structuredClone(state));latest.set(state.bank_id,structuredClone(state));return true;},
    async readOperations(bank){return operationFiles.has(bank)?structuredClone(operationFiles.get(bank)):null;},
    async writeOperations(file){operationFiles.set(file.bank_id,structuredClone(file));return true;},
    async createSubmission(k,r){if(records.has(k))return {record:records.get(k),created:false};records.set(k,structuredClone(r));return {record:r,created:true};},
  };
  const handler=createHandler({env:()=>env,store,parseDelta,validateStandardQuestion,parseModelReply});
  const call=async(method,path,body,token)=>{const r=await handler({httpMethod:method,path,headers:{'content-type':'application/json',...(token?{authorization:`Bearer ${token}`}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:r.statusCode,data:JSON.parse(r.body)};};
  const login=async()=>(await call('POST','/v1/auth/desktop',{key})).data.access_token;
  return {call,login,store,states,records,env};
}

async function seed(s,token,extra={}){
  const base={...questions[0],question_id:randomUUID(),stem:'Initial base question',status:'verified',...extra};
  const result=await s.call('POST',`/v1/banks/${id}/seed`,{base_revision:0,questions:[base]},token);
  assert.equal(result.status,200,JSON.stringify(result.data));
  return base;
}

test('anonymous catalogue exposes the current manifest while operation records require permission',async()=>{
  const s=setup();
  assert.equal((await s.call('GET','/v1/catalog')).status,200);
  assert.equal((await s.call('POST','/v1/auth/wechat',{code:'removed'})).status,404);
  assert.equal((await s.call('POST','/v1/uploads',encodeUpload(fixture))).status,401);
});

test('one compressed Base64 upload is decoded, decompressed, merged, recompressed and versioned atomically',async()=>{
  const s=setup(),token=await s.login();
  const base=await seed(s,token);
  const response=await s.call('POST','/v1/uploads',encodeUpload(fixture),token);
  assert.equal(response.status,201,JSON.stringify(response.data));
  assert.equal(response.data.receipt.status,'merged');
  assert.equal(response.data.receipt.added_count,1);
  assert.equal(response.data.merged,true);
  const manifest=readManifest((await s.call('GET',`/v1/banks/${id}/manifest`)).data);
  assert.equal(manifest.revision,2);
  assert.equal(manifest.release_version,2);
  assert.equal(manifest.question_count,2);
  const fileResponse=await s.call('GET',`/v1/banks/${id}/question-file`);assert.equal(fileResponse.status,200,JSON.stringify(fileResponse.data));
  const questionFile=readQuestionFile(fileResponse.data,manifest);
  assert.equal(questionFile.questions.length,2);
  assert.equal(questionFile.questions.some(q=>q.question_id===base.question_id),true);
  assert.equal(questionFile.questions.find(q=>q.question_id===questions[0].question_id)?.status,'unreviewed');
  assert.ok(manifest.release_name.includes('_合并_v2_'));
  const history=await s.call('GET',`/v1/banks/${id}/history`,undefined,token);
  assert.equal(history.status,404);
  const duplicate=await s.call('POST','/v1/uploads',encodeUpload(fixture),token);
  assert.equal(duplicate.status,200);
  assert.equal(duplicate.data.receipt.status,'duplicate');
  assert.equal((await s.store.readState(id)).merge_history.length,1);
});

test('a package built by the web intake is accepted by the real upload and merge path',async()=>{
  const s=setup(),token=await s.login();await seed(s,token);
  const text=JSON.stringify({
    format:'qbank-photo-question-1',type:'single',stem:'网页构建包验收题',
    options:[{key:'A',content:'选项 A'},{key:'B',content:'选项 B'}],answer:['A'],answer_origin:'inferred',
    explanation:'网页构建包解析',source_url:'https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/arkts-state',
    model:{name:'验收模型',version:'1.0',version_source:'user'},warnings:[],
  });
  const built=buildConfirmedUpload({bank_id:id,name:delta.name},text);
  const response=await s.call('POST','/v1/uploads',built.body,token);
  assert.equal(response.status,201,JSON.stringify(response.data));
  assert.equal(response.data.receipt.added_count,1);
  const state=await s.store.readState(id);
  assert.equal(state.formal.some(question=>question.question_id===built.question.question_id),true);
  assert.equal(state.formal.find(question=>question.question_id===built.question.question_id)?.stem,'网页构建包验收题');
});

test('simultaneous uploads to one bank are serialized without losing either question',async()=>{
  const s=setup(),token=await s.login();const base=await seed(s,token);
  const incoming=Array.from({length:6},(_,index)=>({...questions[0],question_id:randomUUID(),stem:`并发上传题 ${index+1}`}));
  const packageFor=question=>encodeUpload(deltaPackage(id,delta.name,randomUUID(),[question],new Date().toISOString()));
  const results=await Promise.all(incoming.map(question=>s.call('POST','/v1/uploads',packageFor(question),token)));
  for(const result of results){
    assert.equal(result.status,201,JSON.stringify(result.data));
    assert.equal(result.data.receipt.added_count,1);
  }
  const state=await s.store.readState(id);
  assert.equal(state.revision,7);
  assert.equal(state.formal.length,7);
  assert.equal(state.merge_history.length,6);
  assert.deepEqual(new Set(state.formal.map(question=>question.question_id)),
    new Set([base.question_id,...incoming.map(question=>question.question_id)]));
});

test('the same batch submitted concurrently merges once and returns one duplicate receipt',async()=>{
  const s=setup(),token=await s.login();await seed(s,token);
  const question={...questions[0],question_id:randomUUID(),stem:'同一批次并发上传'};
  const raw=deltaPackage(id,delta.name,randomUUID(),[question],new Date().toISOString());
  const packet=encodeUpload(raw);
  const [a,b]=await Promise.all([
    s.call('POST','/v1/uploads',packet,token),
    s.call('POST','/v1/uploads',packet,token),
  ]);
  assert.deepEqual([a.status,b.status].sort(),[200,201]);
  assert.deepEqual([a.data.receipt.status,b.data.receipt.status].sort(),['duplicate','merged']);
  const state=await s.store.readState(id);
  assert.equal(state.revision,2);
  assert.equal(state.formal.length,2);
  assert.equal(state.merge_history.length,1);
});

test('preserve-status upload inserts unreviewed questions into the formal question file',async()=>{
 const s=setup(),token=await s.login();await seed(s,token);
 const note='补充 26 道未审核题';
 const response=await s.call('POST','/v1/uploads',{...encodeUpload(fixture),status_mode:'preserve',note:`  ${note}  `},token);
 assert.equal(response.status,201,JSON.stringify(response.data));
 assert.equal(response.data.receipt.note,note);
 const submission=s.records.get(`inbox/${id}/${JSON.parse(fixture).batch_id}.json`);
 assert.equal(submission.note,note);
 const state=await s.store.readState(id),question=state.formal.find(item=>item.question_id===questions[0].question_id);
 assert.equal(question.status,'unreviewed');
 assert.equal(state.merge_history.at(-1).note,note);
 const manifest=readManifest((await s.call('GET',`/v1/banks/${id}/manifest`)).data);
 assert.equal(manifest.question_count,2);
 const questionFile=readQuestionFile((await s.call('GET',`/v1/banks/${id}/question-file`)).data,manifest);
 assert.equal(questionFile.questions.find(item=>item.question_id===questions[0].question_id).status,'unreviewed');
 const operations=readOperationsFile((await s.call('GET',`/v1/banks/${id}/operations-file`,undefined,token)).data,manifest);
 assert.equal(operations.revisions.find(item=>item.revision===2).note,note);
 const oversized=await s.call('POST','/v1/uploads',{...encodeUpload(fixture),status_mode:'preserve',note:'字'.repeat(501)},token);
 assert.equal(oversized.status,422);
 assert.equal(oversized.data.error.code,'CONFIRMATION_INVALID');
});

test('same batch is idempotent, bad content never partially merges, and old versions roll back',async()=>{
  const s=setup(),token=await s.login();
  const base=await seed(s,token);
  const changed={...questions[0],question_id:randomUUID(),stem:'新增后可回退的题目'};
  const text=deltaPackage(id,delta.name,randomUUID(),[changed],new Date().toISOString());
  assert.equal((await s.call('POST','/v1/uploads',encodeUpload(text),token)).status,201);
  let manifest=readManifest((await s.call('GET',`/v1/banks/${id}/manifest`)).data);
  assert.equal(manifest.release_version,2);
  const current=await s.store.readState(id);
  const rollback=await s.call('POST',`/v1/banks/${id}/rollback`,{operation_id:randomUUID(),base_revision:current.revision,target_revision:1},token);
  assert.equal(rollback.status,200,JSON.stringify(rollback.data));
  manifest=readManifest(rollback.data);
  assert.equal(manifest.question_count,1);
  const fileResponse=await s.call('GET',`/v1/banks/${id}/question-file`);assert.equal(fileResponse.status,200,JSON.stringify(fileResponse.data));
  const questionFile=readQuestionFile(fileResponse.data,manifest);
  assert.equal(questionFile.questions.length,1);
  assert.equal(questionFile.questions[0].question_id,base.question_id);
  assert.equal(questionFile.rollback_of,1);
  const conflict={...questions[0],question_id:randomUUID(),stem:'冲突批次'};
  const conflictText=deltaPackage(id,delta.name,randomUUID(),[conflict],new Date().toISOString());
  const packet=encodeUpload(conflictText);
  const altered={...packet,package:{...packet.package,sha256:'0'.repeat(64)}};
  assert.equal((await s.call('POST','/v1/uploads',altered,token)).status,422);
  assert.equal((await s.store.readState(id)).formal.some(q=>q.stem==='冲突批次'),false);
});

test('question validation remains strict while direct merge has no review queue',()=>{
  const reply={format:'qbank-photo-question-1',type:'single',stem:'Test',options:[{key:'A',content:'one'},{key:'B',content:'two'}],answer:['A'],answer_origin:'inferred',explanation:'',source_url:'https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/arkts-state',warnings:[],model:{name:'test',version:'1',version_source:'user'}};
  assert.throws(()=>parseModelReply(JSON.stringify({...reply,answer:['C']})));
  assert.throws(()=>validateStandardQuestion({...questions[0],status:'queued'},delta.name));
});

test('rollback after a bank rename keeps its current name and preserves the older immutable version',async()=>{
 const s=setup(),token=await s.login(),base=await seed(s,token);
 const previous=await s.store.readState(id),name='HarmonyOS 高级认证';
 const renamed={...structuredClone(previous),name,revision:2,release_version:2,
  formal:previous.formal.map(q=>({...q,bank:name,tags:[...q.tags,'06月25日录入']}))};
 renamed.release_id=sha256(JSON.stringify(renamed.formal));
 renamed.operation_event={revision:2,operated_at:renamed.updated_at,kind:'state',operator:{account_id:'maintainer-tests',real_name:'maintainer-tests',nickname:null,auth_type:'key'},note:null,question_count:renamed.formal.length,duplicate_count:0,added:[],revised:[base.question_id],removed:[]};
 assert.equal(await s.store.createState(renamed),true);
 s.env.QBANK_BANKS=JSON.stringify([{bank_id:id,name}]);
 const current=readManifest((await s.call('GET',`/v1/banks/${id}/manifest`)).data);
 const questionFile=readQuestionFile((await s.call('GET',`/v1/banks/${id}/question-file`)).data,current);
 assert.equal(questionFile.name,name);assert.ok(questionFile.questions[0].tags.includes('06月25日录入'));
 const response=await s.call('POST',`/v1/banks/${id}/rollback`,{operation_id:randomUUID(),base_revision:2,target_revision:1},token);
 assert.equal(response.status,200,JSON.stringify(response.data));
 const restored=readQuestionFile((await s.call('GET',`/v1/banks/${id}/question-file`)).data,readManifest(response.data));
 assert.equal(restored.revision,3);assert.equal(restored.name,name);assert.deepEqual(restored.questions[0].options,base.options);
 assert.equal(restored.questions[0].bank,name);assert.equal(restored.questions[0].question_id,base.question_id);
 assert.equal(response.data.release_id,sha256(JSON.stringify([{...base,bank:name}])));
 assert.deepEqual(await s.store.readStateAt(id,1),previous);
});

test('answer conflicts enter pending review while the formal bank keeps its original answer',async()=>{
 const s=setup(),token=await s.login();const base=await seed(s,token);
 const added={...questions[0],question_id:randomUUID(),stem:'本批新题'};
 const other=base.options.find(o=>!base.answer.includes(o.key)).key;
 const conflict={...questions[0],question_id:randomUUID(),stem:base.stem,answer:[other]};
 const text=deltaPackage(id,delta.name,randomUUID(),[added,conflict],new Date().toISOString());
 const response=await s.call('POST','/v1/uploads',encodeUpload(text),token);
 assert.equal(response.status,201,JSON.stringify(response.data));
 assert.equal(response.data.receipt.pending_count,1);
 assert.equal(response.data.receipt.added_count,1);
 let state=await s.store.readState(id);
 assert.equal(state.formal.length,2);
 assert.deepEqual(state.formal.find(q=>q.question_id===base.question_id).answer,base.answer);
 const pending=await s.call('GET',`/v1/banks/${id}/pending-answers`,undefined,token);
 assert.equal(pending.status,200,JSON.stringify(pending.data));
 assert.equal(pending.data.pending_answers.length,1);
 const item=pending.data.pending_answers[0];
 const resolved=await s.call('POST',`/v1/banks/${id}/pending-answers/resolve`,{base_revision:pending.data.revision,decisions:[{id:item.id,choice:'upload'}]},token);
 assert.equal(resolved.status,200,JSON.stringify(resolved.data));
 assert.equal(resolved.data.pending_count,0);
 state=await s.store.readState(id);
 assert.deepEqual(state.formal.find(q=>q.question_id===base.question_id).answer,[other]);
 assert.equal(state.formal.find(q=>q.question_id===base.question_id).external_id,base.external_id);
 assert.equal(state.pending_answers.length,0);
});

test('a pending answer can be dismissed while the formal answer stays unchanged',async()=>{
 const s=setup(),token=await s.login();const base=await seed(s,token);
 const other=base.options.find(o=>!base.answer.includes(o.key)).key;
 const text=deltaPackage(id,delta.name,randomUUID(),[{...questions[0],question_id:randomUUID(),stem:base.stem,answer:[other]}],new Date().toISOString());
 const response=await s.call('POST','/v1/uploads',encodeUpload(text),token);
 assert.equal(response.status,201,JSON.stringify(response.data));
 const pending=await s.call('GET',`/v1/banks/${id}/pending-answers`,undefined,token);
 const item=pending.data.pending_answers[0];
 const resolved=await s.call('POST',`/v1/banks/${id}/pending-answers/resolve`,{base_revision:pending.data.revision,decisions:[{id:item.id,choice:'original'}]},token);
 assert.equal(resolved.status,200,JSON.stringify(resolved.data));
 const state=await s.store.readState(id);
 assert.deepEqual(state.formal.find(q=>q.question_id===base.question_id).answer,base.answer);
 assert.equal(state.pending_answers.length,0);
});

test('replaying a merged batch stays idempotent until rollback, then can merge again',async()=>{
 const s=setup(),token=await s.login();await seed(s,token);
 const first=await s.call('POST','/v1/uploads',encodeUpload(fixture),token);assert.equal(first.status,201);
 const another=deltaPackage(id,delta.name,randomUUID(),[{...questions[0],question_id:randomUUID(),stem:'第二批新题'}],new Date().toISOString());
 assert.equal((await s.call('POST','/v1/uploads',encodeUpload(another),token)).status,201);
 const beforeRollback=await s.call('POST','/v1/uploads',encodeUpload(fixture),token);
 assert.equal(beforeRollback.status,200);assert.equal(beforeRollback.data.receipt.status,'duplicate');assert.equal(beforeRollback.data.version.revision,3);
 for(const field of ['revision','release_version','release_name','merged_at','accepted_at'])assert.equal(beforeRollback.data.receipt[field],first.data.receipt[field],field);
 assert.equal((await s.call('POST',`/v1/banks/${id}/rollback`,{operation_id:randomUUID(),base_revision:3,target_revision:1},token)).status,200);
 const afterRollback=await s.call('POST','/v1/uploads',encodeUpload(fixture),token);
 assert.equal(afterRollback.status,200);assert.equal(afterRollback.data.receipt.status,'merged');assert.equal(afterRollback.data.receipt.added_count,1);assert.equal(afterRollback.data.version.revision,5);assert.equal(afterRollback.data.version.release_version,2);
 assert.equal((await s.store.readState(id)).formal.length,2);
});

test('reading flagged source material does not relax new-upload validation',async()=>{
 const unknown={...questions[0],status:'needs_review',issues:['源文档未提供答案'],answer:null};
 assert.doesNotThrow(()=>validateStandardQuestion(unknown,delta.name));
 assert.throws(()=>validateStandardQuestion({...unknown,status:'verified'},delta.name));
 const repeated={...questions[0],options:questions[0].options.map(o=>({...o,content:'重复选项'}))};
 assert.doesNotThrow(()=>validateStandardQuestion(repeated,delta.name));
 const s=setup(),token=await s.login();await seed(s,token);
 for(const question of [unknown,repeated]){
  const raw=deltaPackage(id,delta.name,randomUUID(),[question],new Date().toISOString());
  assert.throws(()=>encodeUpload(raw));
  const packet={format:'qbank-confirmed-upload-1',package:{format:'qbank-upload-1',encoding:'gzip+base64',uncompressed_size:Buffer.byteLength(raw),sha256:sha256(raw),data:gzipSync(Buffer.from(raw)).toString('base64')}};
  assert.equal((await s.call('POST','/v1/uploads',packet,token)).status,422);
 }
 assert.equal((await s.store.readState(id)).revision,1);
});

test('pure question and operation files describe every full revision without inheriting rollback markers',async()=>{
 const s=setup(),token=await s.login();const base=await seed(s,token);
 const added={...questions[0],question_id:randomUUID(),stem:'协议新题'};
 const text=deltaPackage(id,delta.name,randomUUID(),[added],new Date().toISOString());
 assert.equal((await s.call('POST','/v1/uploads',encodeUpload(text),token)).status,201);
 let manifest=readManifest((await s.call('GET',`/v1/banks/${id}/manifest`)).data);
 assert.ok(manifest.question_file_sha256);assert.ok(manifest.operations_file_sha256);assert.equal(manifest.question_count,2);
 const questionFile=readQuestionFile((await s.call('GET',`/v1/banks/${id}/question-file`)).data,manifest);
 assert.equal(questionFile.questions.length,2);assert.equal('formal' in questionFile,false);
 assert.equal((await s.call('GET',`/v1/banks/${id}/operations-file`)).status,401);
 let operations=readOperationsFile((await s.call('GET',`/v1/banks/${id}/operations-file`,undefined,token)).data,manifest);
 assert.deepEqual(operations.revisions.map(item=>item.kind),['seed','merge']);
 const firstMerge=operations.revisions.find(item=>item.kind==='merge');
 assert.equal(firstMerge.added[0],added.question_id);
 assert.equal(operations.question_index[added.question_id],2);
 const current=await s.store.readState(id);
 assert.equal((await s.call('POST',`/v1/banks/${id}/rollback`,{operation_id:randomUUID(),base_revision:current.revision,target_revision:1},token)).status,200);
 const rollbackState=await s.store.readState(id);assert.equal(rollbackState.rollback.target_revision,1);
 const next={...questions[0],question_id:randomUUID(),stem:'回退后正式上传'};
 assert.equal((await s.call('POST','/v1/uploads',encodeUpload(deltaPackage(id,delta.name,randomUUID(),[next],new Date().toISOString())),token)).status,201);
 manifest=readManifest((await s.call('GET',`/v1/banks/${id}/manifest`)).data);
 operations=readOperationsFile((await s.call('GET',`/v1/banks/${id}/operations-file`,undefined,token)).data,manifest);
 assert.deepEqual(operations.revisions.map(item=>item.kind),['seed','merge','rollback','merge']);
 assert.equal(operations.revisions.find(item=>item.kind==='rollback')?.rollback_of,1);
});

test('quality status repair creates one reversible version and never changes or fabricates question content',async()=>{
 const {repairBankStatus}=require('../tools/self-host/repair-bank-status.cjs');const {releaseName}=require('../cloud/qbank-auth/projection.cjs');
 const s=setup(),base={...questions[0],answer:null,status:'verified',issues:['原始资料没有答案']};
 const state={format:'qbank-state-1',bank_id:id,name:delta.name,revision:1,release_version:1,formal:[base],pending:[],resolved:[],batches:[],merge_history:[]};await s.store.createState(state);
 const run=()=>repairBankStatus({store:s.store,bankId:id,validateQuestion:validateStandardQuestion,releaseName});
 const result=await run();assert.equal(result.changed,1);assert.equal(result.revision,2);
 const current=await s.store.readState(id);assert.deepEqual(current.formal[0],{...base,status:'needs_review'});assert.equal((await s.store.readStateAt(id,1)).formal[0].status,'verified');
 assert.equal((await run()).changed,0);assert.equal((await s.store.listStates(id)).length,2);
 const invalid=setup();await invalid.store.createState({...state,formal:[{...base,stem:''}]});
 await assert.rejects(()=>repairBankStatus({store:invalid.store,bankId:id,validateQuestion:validateStandardQuestion,releaseName}));assert.equal((await invalid.store.listStates(id)).length,1);
});

test('a highest-permission maintainer can add a reference page and approve an unreviewed question',async()=>{
  const s=setup(),token=await s.login();
  const base=await seed(s,token,{status:'needs_review',issues:['待人工审验'],explanation:'解析：待审核题目。\n\n复核状态：需人工审验。'});
  const before=await s.store.readState(id);
  const changed={question_id:base.question_id,status:'verified',reference_url:'https://example.com/harmony-spec',reference_title:'官方规范'};
  const bad=await s.call('POST',`/v1/banks/${id}/review`,{base_revision:before.revision,changes:[{...changed,reference_url:'javascript:alert(1)'}]},token);
  assert.equal(bad.status,422);
  const response=await s.call('POST',`/v1/banks/${id}/review`,{base_revision:before.revision,changes:[changed],note:'人工审题通过'},token);
  assert.equal(response.status,200,JSON.stringify(response.data));
  const state=await s.store.readState(id);
  assert.equal(state.revision,before.revision+1);
  assert.equal(state.release_version,before.release_version+1);
  const question=state.formal.find(item=>item.question_id===base.question_id);
  assert.equal(question.status,'verified');
  assert.equal(question.issues.length,0);
  assert.match(question.explanation,/官方核对依据：/);
  assert.match(question.explanation,/https:\/\/example\.com\/harmony-spec/);
  assert.match(question.explanation,/复核状态：已核对。/);
  assert.equal(question.base_revision,(base.base_revision||1)+1);
  assert.equal(state.operation_event.kind,'state');
  assert.equal(state.operation_event.note,'人工审题通过');
  assert.deepEqual(state.operation_event.revised,[base.question_id]);
  const operations=await s.store.readOperations(id);
  assert.equal(operations.current_revision,state.revision);
  assert.equal(operations.revisions.at(-1).kind,'state');
  assert.equal(operations.revisions.at(-1).changed_count,1);
});

test('a review change can correct the formal answer in place',async()=>{
  const s=setup(),token=await s.login();
  const base=await seed(s,token,{status:'verified'});
  const before=await s.store.readState(id);
  const other=base.options.find(option=>!base.answer.includes(option.key));
  const response=await s.call('POST',`/v1/banks/${id}/review`,{base_revision:before.revision,changes:[{question_id:base.question_id,status:'verified',answer:[other.key],explanation:'核对答案：'+other.key+'。\n\n复核状态：已核对。'}],note:'修正答案'},token);
  assert.equal(response.status,200,JSON.stringify(response.data));
  const state=await s.store.readState(id);
  const question=state.formal.find(item=>item.question_id===base.question_id);
  assert.deepEqual(question.answer,[other.key]);
  assert.equal(question.external_id,base.external_id);
  assert.equal(question.base_revision,(base.base_revision||1)+1);
  assert.equal(state.operation_event.note,'修正答案');
  assert.deepEqual(state.operation_event.revised,[base.question_id]);
});

test('a unified review upload accepts staged final fields and rejects a stale base revision',async()=>{
  const s=setup(),token=await s.login();
  const base=await seed(s,token,{status:'needs_review',issues:['待人工审验'],explanation:'解析：待审核。\n\n复核状态：需人工审验。'});
  const finalExplanation='解析：待审核。\n\n复核状态：已核对。\n\n官方核对依据：\n官方文档：https://example.com/staged-doc';
  const before=await s.store.readState(id);
  const response=await s.call('POST',`/v1/banks/${id}/review`,{base_revision:before.revision,note:'统一上传待审核题目',changes:[{
    question_id:base.question_id,status:'verified',explanation:finalExplanation,issues:[],expected_base_revision:base.base_revision,
  }]},token);
  assert.equal(response.status,200,JSON.stringify(response.data));
  const state=await s.store.readState(id);
  assert.equal(state.release_version,before.release_version+1);
  const question=state.formal.find(item=>item.question_id===base.question_id);
  assert.equal(question.explanation,finalExplanation);
  assert.equal(question.status,'verified');
  assert.equal(question.issues.length,0);
  const stale=await s.call('POST',`/v1/banks/${id}/review`,{base_revision:state.revision,changes:[{
    question_id:base.question_id,status:'verified',explanation:finalExplanation,issues:[],expected_base_revision:base.base_revision,
  }]},token);
  assert.equal(stale.status,409);
  assert.equal(stale.data.error.code,'QUESTION_CONFLICT');
});

test('a review batch can delete a question and records it as removed',async()=>{
  const s=setup(),token=await s.login();
  const keep={...questions[0],question_id:randomUUID(),stem:'保留题目'};
  const remove={...questions[0],question_id:randomUUID(),stem:'待删除题目'};
  const seeded=await s.call('POST',`/v1/banks/${id}/seed`,{base_revision:0,questions:[keep,remove]},token);
  assert.equal(seeded.status,200,JSON.stringify(seeded.data));
  const before=await s.store.readState(id);
  const response=await s.call('POST',`/v1/banks/${id}/review`,{base_revision:before.revision,note:'删除不合格题目',changes:[{
    question_id:remove.question_id,delete:true,expected_base_revision:before.formal.find(item=>item.question_id===remove.question_id).base_revision,
  }]},token);
  assert.equal(response.status,200,JSON.stringify(response.data));
  const state=await s.store.readState(id);
  assert.equal(state.formal.length,1);
  assert.equal(state.formal[0].question_id,keep.question_id);
  assert.equal(state.release_version,before.release_version+1);
  assert.deepEqual(state.operation_event.removed,[remove.question_id]);
  assert.deepEqual(state.operation_event.revised,[]);
  assert.equal(state.operation_event.note,'删除不合格题目');
  const operations=await s.store.readOperations(id);
  assert.equal(operations.revisions.at(-1).removed_count,1);
  assert.ok(!Object.hasOwn(operations.question_index,remove.question_id));
});
