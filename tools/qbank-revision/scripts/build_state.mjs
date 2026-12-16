import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {validateStandardQuestion}=require('/Users/star/GitHubProjects/题库/artifacts/self-host/qbank-auth/intake.cjs');
const {releaseName}=require('/Users/star/GitHubProjects/题库/artifacts/self-host/qbank-auth/projection.cjs');

const args=Object.fromEntries(process.argv.slice(2).map(v=>{const i=v.indexOf('=');return [v.slice(0,i).replace(/^--/,''),v.slice(i+1)];}));
const statePath=args.state, scopePath=args.scope, resultsDir=args.results, outPath=args.out, note=args.note;
if(!statePath||!scopePath||!resultsDir||!outPath||!note){console.error('usage: --state= --scope= --results= --out= --note=');process.exit(2);}
const state=JSON.parse(fs.readFileSync(statePath,'utf8'));
const scope=JSON.parse(fs.readFileSync(scopePath,'utf8'));
const scopeIds=new Set(scope.map(q=>q.question_id));
const results=new Map();
for(const name of fs.readdirSync(resultsDir).filter(n=>n.endsWith('.json'))){
  let rows;
  try{rows=JSON.parse(fs.readFileSync(path.join(resultsDir,name),'utf8'));}catch{continue;}
  if(!Array.isArray(rows))continue;
  for(const r of rows) if(r&&r.question_id) results.set(r.question_id,r);
}
const missing=[...scopeIds].filter(id=>!results.has(id));
if(missing.length){console.error('missing results',missing.length,missing.slice(0,5));process.exit(3);}
const extra=[...results.keys()].filter(id=>!scopeIds.has(id));
const at=new Date().toISOString();
const before=new Map(state.formal.map(q=>[q.question_id,JSON.stringify(q)]));
const revised=[];
let changed=0,conflicts=0,low=0;
const normalizeAnswer=(q,r)=>{
  let a=r.answer;
  if(q.type==='true_false'){
    if(typeof a==='boolean')return a;
    const s=String(a).trim().toLowerCase();
    if(['true','正确','对','是'].includes(s))return true;
    if(['false','错误','错','否'].includes(s))return false;
    return Boolean(a);
  }
  if(typeof a==='string')a=Array.from(a.toUpperCase()).filter(ch=>/[A-Z]/.test(ch));
  if(!Array.isArray(a))throw new Error('invalid answer '+q.question_id);
  a=[...new Set(a.map(v=>String(v).toUpperCase()))].sort();
  return a;
};
for(const q of state.formal){
  if(!scopeIds.has(q.question_id))continue;
  const r=results.get(q.question_id);
  const oldAnswer=JSON.stringify(q.answer);
  let exp=String(r.explanation||'');
  if(q.type==='true_false') exp=exp.replace(/核对答案：(?:true|false)(。)?/,'核对答案：'+(normalizeAnswer(q,r)?'正确':'错误')+'$1');
  r.answer=normalizeAnswer(q,r);
  const answerChanged=JSON.stringify(r.answer)!==oldAnswer;
  if(answerChanged&&!exp.includes('答案冲突')) exp=exp.replace('复核状态：已核对。\n\n','复核状态：已核对。\n\n答案冲突：原答案“'+(Array.isArray(JSON.parse(oldAnswer))?JSON.parse(oldAnswer).join('、'):(JSON.parse(oldAnswer)?'正确':'错误'))+'”与资料来源“'+(Array.isArray(r.answer)?r.answer.join('、'):(r.answer?'正确':'错误'))+'”不同，已按资料替换。\n\n');
  exp=exp.replace(/https:\/\/developer\.huawei\.com\/consumer\/cn\/doc\/([^\s)）]+\.md)/g,(m,path)=>'https://developer.huawei.com/consumer/cn/doc/'+path.replace(/\.md$/,''));
  q.answer=r.answer;
  let needsReview=r.confidence==='low';
  let issue=String(r.note||'').trim()||'官方资料未直接覆盖，保留待核对';
  if(q.type==='multiple'&&Array.isArray(r.answer)&&r.answer.length<2){needsReview=true;issue='多选题按资料仅有 1 个正确项，题源类型/选项存疑，保留待核对';}
  if(q.type==='single'&&(!Array.isArray(r.answer)||r.answer.length!==1)){needsReview=true;issue='单选题答案数量与题型不符，保留待核对';}
  if(q.type==='true_false'&&typeof r.answer!=='boolean'){needsReview=true;issue='判断题答案格式异常，保留待核对';}
  if(needsReview) exp=exp.replace('复核状态：已核对。','复核状态：需人工审验。');
  q.explanation=exp;
  q.status=needsReview?'needs_review':'verified';
  q.issues=needsReview?[issue]:[];
  const tags=(q.tags||[]).filter(t=>!['待核对答案','未核对答案'].includes(t));
  for(const t of ['答案复核','答案解析补充']) if(!tags.includes(t)) tags.push(t);
  if(answerChanged){if(!tags.includes('答案冲突'))tags.push('答案冲突');conflicts++;}
  q.tags=tags;
  q.base_revision=Number(q.base_revision||1)+1;
  q.updated_at=at;
  validateStandardQuestion(q,state.name);
  const after=JSON.stringify(q);
  if(after!==before.get(q.question_id)){revised.push(q.question_id);changed++;}
  if(r.confidence==='low')low++;
}
if(extra.length)console.error('note: extra result ids outside scope',extra.length);
state.revision=state.revision+1;
state.release_version=state.release_version+1;
state.release_version_label=`v${state.release_version}`;
state.updated_at=at;state.merged_at=at;
state.release_id=crypto.createHash('sha256').update(JSON.stringify(state.formal)).digest('hex');
state.release_name=releaseName(at,state.name,'答案与解析复核',state.release_version,state.bank_id,state.release_id);
state.rollback=null;state.rollback_at=null;
state.operation_event={kind:'state',operator:{account_id:null,real_name:'令星煜',nickname:null,auth_type:null},note,batch_id:null,
  question_count:state.formal.length,duplicate_count:0,added:[],revised:revised.sort(),removed:[]};
if(revised.length!==scopeIds.size){console.error('revised count mismatch',revised.length,scopeIds.size);process.exit(4);}
const bytes=Buffer.byteLength(JSON.stringify(state));
if(bytes>4*1024*1024){console.error('state too large',bytes);process.exit(5);}
fs.mkdirSync(path.dirname(outPath),{recursive:true});
fs.writeFileSync(outPath,JSON.stringify(state));
console.log(JSON.stringify({bank:state.name,revision:state.revision,release_version:state.release_version_label,questions:state.formal.length,revised:revised.length,answers_changed:conflicts,low_confidence:low,bytes},null,1));
