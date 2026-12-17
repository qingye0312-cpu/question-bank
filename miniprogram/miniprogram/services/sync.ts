import {authOrigin} from '../config/cloud';
import {readManifest,readQuestionFile,questionFilePath,type CloudManifest,type CloudQuestionFile} from '../core/sync';
import {sha256} from '../core/intake';
import {foregroundGeneration} from './foreground';
const inflight=new Map<string,Promise<boolean>>();
let catalog:CloudManifest[]=[];
let catalogRequest:Promise<CloudManifest[]>|undefined,restoring:Promise<void>|undefined,catalogGeneration=-1,catalogOrigin='';
export function cloudCatalog(){return catalog;}
const path=(id:string)=>`${wx.env.USER_DATA_PATH}/qbank-cloud-${id}.json`;
const preparedPath=(id:string)=>`${wx.env.USER_DATA_PATH}/qbank-cloud-${id}-prepared.json`;
const read=(filePath:string)=>new Promise<string>((resolve,reject)=>wx.getFileSystemManager().readFile({filePath,encoding:'utf8',success:r=>resolve(r.data as string),fail:reject}));
function remove(filePath:string):Promise<void>{
 return new Promise(resolve=>wx.getFileSystemManager().unlink({filePath,success:()=>resolve(),fail:()=>resolve()}));
}
function removeRequired(filePath:string):Promise<void>{
 return new Promise((resolve,reject)=>wx.getFileSystemManager().unlink({filePath,success:()=>resolve(),fail:reject}));
}
function copy(from:string,to:string):Promise<void>{
 return new Promise((resolve,reject)=>wx.getFileSystemManager().copyFile({srcPath:from,destPath:to,success:()=>resolve(),fail:reject}));
}
async function checked(file:string){const wrapper=JSON.parse(await read(file));if(typeof wrapper.payload!=='string'||sha256(wrapper.payload)!==wrapper.sha256)throw Error('云缓存校验失败');return JSON.parse(wrapper.payload);}
async function recovered(file:string){
 let lastError:unknown;
 for(const candidate of [file,`${file}.bak`,`${file}.tmp`]){
  try{return await checked(candidate);}catch(error){lastError=error;}
 }
 throw lastError instanceof Error?lastError:Error('云缓存不可用');
}
async function write(filePath:string,value:unknown){
 const fs=wx.getFileSystemManager(),payload=JSON.stringify(value),data=JSON.stringify({payload,sha256:sha256(payload)}),temporary=`${filePath}.tmp`,backup=`${filePath}.bak`;
 await new Promise<void>((resolve,reject)=>fs.writeFile({filePath:temporary,data,encoding:'utf8',success:()=>resolve(),fail:reject}));
 await checked(temporary);
 try{await new Promise<void>((resolve,reject)=>fs.rename({oldPath:temporary,newPath:filePath,success:()=>resolve(),fail:reject}));}
 catch{
  // Some WeChat file-system versions do not replace an existing destination
  // with rename. Keep a verified backup while switching files.
  await remove(backup);
  await copy(filePath,backup);
  await remove(filePath);
  try{await new Promise<void>((resolve,reject)=>fs.rename({oldPath:temporary,newPath:filePath,success:()=>resolve(),fail:reject}));}
  catch(error){
   await remove(filePath);
   try{await new Promise<void>((resolve,reject)=>fs.rename({oldPath:backup,newPath:filePath,success:()=>resolve(),fail:reject}));}catch{/* recovered() can still read the backup. */}
   throw error;
  }
 }
 await checked(filePath);
 await remove(backup);
}
export type PreparedBankCache={schema_version:'qbank-prepared-1';release_id:string;question_count:number;lines:string[];postings:Record<string,string>};
export type CachedQuestionFile={manifest:CloudManifest;questionFile:CloudQuestionFile;prepared?:PreparedBankCache};

function validPosting(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-z]+(?:\.[0-9a-z]+)*$/.test(value);}
type PreparedQuestions=NonNullable<CloudQuestionFile['questions']>;
function preparedShape(value:unknown,manifest:CloudManifest):value is PreparedBankCache{
 const v=value as Partial<PreparedBankCache>;
 return v.schema_version==='qbank-prepared-1'&&v.release_id===manifest.question_file_sha256&&v.question_count===manifest.question_count
  &&Array.isArray(v.lines)&&v.lines.length===manifest.question_count&&v.lines.every(line=>typeof line==='string'&&line.length>0)
  &&!!v.postings&&typeof v.postings==='object'&&!Array.isArray(v.postings)&&Object.values(v.postings).every(validPosting);
}
function preparedValue(value:unknown,manifest:CloudManifest):{prepared:PreparedBankCache;questions:PreparedQuestions}|null{
 try{
  if(!preparedShape(value,manifest))return null;
  const questions=value.lines.map(line=>{
   const question=JSON.parse(line) as PreparedQuestions[number];
   if(question&&typeof question==='object'&&!Array.isArray(question)&&Object.prototype.hasOwnProperty.call(question,'cloud_layer'))
    delete (question as Record<string,unknown>).cloud_layer;
   return question;
  });
  if(!questions.every(question=>question&&typeof question==='object'&&!Array.isArray(question)&&typeof question.question_id==='string'))return null;
  return {prepared:value,questions};
 }catch{return null;}
}
function preparedQuestionFile(manifest:CloudManifest,questions:PreparedQuestions):CloudQuestionFile{
 return {format:'qbank-question-bank-1',bank_id:manifest.bank_id,name:manifest.name,revision:manifest.revision,
  release_version:manifest.release_version,release_version_label:manifest.release_version_label,updated_at:manifest.updated_at,
  merged_at:manifest.merged_at,release_name:manifest.release_name,release_id:manifest.release_id,rollback_at:manifest.rollback_at,
  rollback_of:manifest.rollback_of,questions};
}
export async function cachedManifest(id:string):Promise<CloudManifest|null>{
 try{
  const c=await recovered(path(id)),manifest=readManifest(c.manifest);
  const wrapper=c.wrapper as Record<string,unknown>|undefined;
  if(manifest.bank_id!==id||!wrapper||wrapper.format!=='qbank-cloud-file-1'||wrapper.encoding!=='gzip+base64'
   ||typeof wrapper.sha256!=='string'||typeof wrapper.data!=='string'||!Number.isSafeInteger(wrapper.uncompressed_size))throw Error('题库身份错误');
  return manifest;
 }catch{return null;}
}
export async function cachedQuestionFile(id:string):Promise<CachedQuestionFile|null>{
 try{
  const c=await recovered(path(id)),manifest=readManifest(c.manifest);if(manifest.bank_id!==id)throw Error('题库身份错误');
  try{
   const prepared=preparedValue(await recovered(preparedPath(id)),manifest);
   if(prepared)return {manifest,prepared:prepared.prepared,questionFile:preparedQuestionFile(manifest,prepared.questions)};
  }catch{/* A missing or damaged prepared cache falls back to the compressed source. */}
  return {manifest,questionFile:readQuestionFile(c.wrapper,manifest)};
 }catch{return null;}
}
export async function cachePreparedBank(id:string,manifest:CloudManifest,lines:string[],postings:Record<string,string>):Promise<boolean>{
 try{
  const current=await cachedManifest(id);
  if(!current||current.question_file_sha256!==manifest.question_file_sha256||current.question_count!==lines.length)return false;
  const value:PreparedBankCache={schema_version:'qbank-prepared-1',release_id:manifest.question_file_sha256,question_count:lines.length,lines,postings};
  if(!preparedShape(value,manifest))return false;
  await write(preparedPath(id),value);return true;
 }catch{return false;}
}
function requestFailureMessage(message:string):string {
 if(/url not in domain|不在.*合法域名|domain list/i.test(message))return '微信 request 合法域名校验未通过，暂用已缓存题库';
 if(/ssl|tls|certificate|证书|err_connection_reset/i.test(message))return '云端 HTTPS 连接失败，继续使用已缓存题库';
 if(/timeout|timed out|超时/i.test(message))return '云端请求超时，继续使用已缓存题库';
 return '无法连接云端，请检查网络或服务状态；已有缓存仍可使用';
}
function request(endpoint:string):Promise<unknown>{
 const origin=authOrigin();if(!origin)return Promise.reject(Error('云端同步尚未配置'));
 return new Promise((resolve,reject)=>wx.request({url:origin+endpoint,method:'GET',timeout:30000,dataType:'json',responseType:'text',success:r=>{
  if(r.statusCode!==200){reject(Error('云端暂不可用，继续使用已缓存题库'));return;}
  try{const text=typeof r.data==='string'?r.data:JSON.stringify(r.data);if(text.length>8388608)throw Error('响应过大');resolve(JSON.parse(text));}catch{reject(Error('云端返回无效数据'));}
 },fail:error=>reject(Error(requestFailureMessage(error.errMsg||'')))}));
}
export function restoreCatalog():Promise<void>{
 if(!restoring)restoring=(async()=>{
  let stored:CloudManifest[]=[];
  try{stored=(await recovered(`${wx.env.USER_DATA_PATH}/qbank-cloud-catalog.json`)).map(readManifest);}catch{/* A missing catalog is normal on first launch. */}
  const cached:CloudManifest[]=[];
  try{
   const names=await new Promise<string[]>((resolve,reject)=>wx.getFileSystemManager().readdir({dirPath:wx.env.USER_DATA_PATH,success:r=>resolve(r.files),fail:reject}));
   for(const name of names){const match=/^qbank-cloud-([0-9a-f-]{36})\.json(?:\.(?:bak|tmp))?$/.exec(name);if(!match)continue;
    try{const value=await recovered(path(match[1])),manifest=readManifest(value.manifest);if(manifest.bank_id===match[1])cached.push(manifest);}catch{/* Ignore one damaged bank without hiding the others. */}}
  }catch{/* Older clients and first launch may not have a readable cache directory. */}
  catalog=[...new Map([...stored,...cached].map(manifest=>[manifest.bank_id,manifest])).values()];
 })();
 return restoring;
}
export function refreshCatalog(force=false):Promise<CloudManifest[]>{
 if(catalogRequest)return catalogRequest;
 const generation=foregroundGeneration(),origin=authOrigin();
 if(!force&&catalogGeneration===generation&&catalogOrigin===origin)return Promise.resolve(catalog);
 const task=(async()=>{
  // Finish disk restoration first, so a slow restore cannot overwrite a fresh directory.
  await restoreCatalog();
  const response=await request('/v1/catalog') as {banks:unknown[]};
  if(!Array.isArray(response.banks)||response.banks.length>100)throw Error('云端目录无效');const next=response.banks.map(readManifest);
  if(new Set(next.map(m=>m.bank_id)).size!==next.length)throw Error('云端目录含重复题库');
  await write(`${wx.env.USER_DATA_PATH}/qbank-cloud-catalog.json`,next);
  catalog=next;catalogGeneration=generation;catalogOrigin=origin;return catalog;
 })();catalogRequest=task;void task.finally(()=>{if(catalogRequest===task)catalogRequest=undefined;}).catch(()=>{});return task;
}
function resetCatalogCache(){catalog=[];catalogGeneration=-1;catalogOrigin='';catalogRequest=undefined;restoring=undefined;}
export async function purgeCloudCache():Promise<number>{
 await Promise.allSettled([...inflight.values(),...(catalogRequest?[catalogRequest]:[])]);
 let names:string[];
 try{names=await new Promise<string[]>((resolve,reject)=>wx.getFileSystemManager().readdir({dirPath:wx.env.USER_DATA_PATH,success:r=>resolve(r.files),fail:reject}));}
 catch{resetCatalogCache();return 0;}
 let removed=0;
 for(const name of names){
  if(!/^qbank-cloud-(?:catalog|[0-9a-f-]{36}(?:-prepared)?)\.json(?:\.(?:bak|tmp))?$/.test(name))continue;
  await removeRequired(`${wx.env.USER_DATA_PATH}/${name}`);removed++;
 }
 resetCatalogCache();
 return removed;
}
async function downloadBank(id:string,advertised:CloudManifest|undefined,force:boolean):Promise<boolean>{
  const manifest=readManifest(advertised||await request(`/v1/banks/${id}/manifest`));if(manifest.bank_id!==id)throw Error('题库身份不符');
 const previous=await cachedManifest(id);
  // Compare the revision and question-file digest. A rollback or server-side
  // restore can replace content while retaining the same release number.
 if(!force&&previous&&manifest.revision===previous.revision&&manifest.question_file_sha256===previous.question_file_sha256)return false;
  // Revision zero is the catalog placeholder for a bank with no formal file.
  if(manifest.revision===0)return false;
 const wrapper=await request(questionFilePath(manifest));readQuestionFile(wrapper,manifest);
 await write(path(id),{manifest,wrapper});
 // The prepared cache is tied to the question-file digest. Remove it only
 // after the new compressed source has been committed, so an interrupted
 // download keeps the previous offline cache usable.
 await remove(preparedPath(id));
 return true;
}
export function syncBank(id:string,advertised?:CloudManifest,force=false):Promise<boolean>{
 const current=inflight.get(id);
 if(current){
  if(!force)return current;
  const task=current.catch(()=>{}).then(()=>downloadBank(id,advertised,true));
  inflight.set(id,task);void task.finally(()=>{if(inflight.get(id)===task)inflight.delete(id);}).catch(()=>{});return task;
 }
 const task=downloadBank(id,advertised,force);inflight.set(id,task);
 void task.finally(()=>{if(inflight.get(id)===task)inflight.delete(id);}).catch(()=>{});return task;
}
export function reloadBank(id:string,advertised?:CloudManifest):Promise<boolean>{
 return syncBank(id,advertised,true);
}
