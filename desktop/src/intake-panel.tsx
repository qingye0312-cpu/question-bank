import {useEffect,useRef,useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {save} from '@tauri-apps/plugin-dialog';
import {ArrowLeft,Check,Clipboard,Plus,Upload} from 'lucide-react';
import type {Bank,Question} from './types';
import {displayTime,emptyReply,findSimilarQuestion,isAuditWebUrl,type IntakeMetadata} from '../shared/intake';
import {isBlankDraft,type DraftRecord} from '../shared/draft';
import type {UploadJob} from '../shared/queue';
import {ModelEditor} from './model-editor';
import {dismissActionMenus} from './dismissible-menus';
import {CloudLogin} from './cloud/login';
import {cloudAccess,enqueueDrafts,desktopJobs,retryDesktopJobs,runDesktopQueue} from './cloud-client';
import {useIntake} from './intake/use-intake';
import {MODEL_PROMPT} from './generated/client-assets';
import './intake/intake.css';
const statuses={queued:'等待上传',uploading:'上传中',retry:'等待自动重试',paused:'需要登录',failed:'需要处理',done:'回执已保存'};
type IncompletePrompt={completed:number;incomplete:number;needsLogin:boolean;local?:boolean};
type Props={banks:Bank[];bankId:string;initial?:string;initialRecordId?:string;startManual?:boolean;initialTab?:'edit'|'records';initialNotice?:string;onClose:()=>void;onSaved:(bankId:string)=>Promise<void>;onBusy:(busy:boolean)=>void};
export function IntakePanel({banks,bankId,initial='',initialRecordId='',startManual=false,initialTab='edit',initialNotice='',onClose,onSaved,onBusy}:Props){
 const [target,setTarget]=useState(bankId||banks[0]?.id||''),[tab,setTab]=useState(initialTab),[query,setQuery]=useState(''),[filter,setFilter]=useState('all');
 const [jobs,setJobs]=useState<UploadJob[]>([]),[preparing,setPreparing]=useState(false),[navigating,setNavigating]=useState(false),[login,setLogin]=useState(false),[incompletePrompt,setIncompletePrompt]=useState<IncompletePrompt|null>(null),[notice,setNotice]=useState(initialNotice),[uploadConfirm,setUploadConfirm]=useState(false),[uploadNote,setUploadNote]=useState('');
 const trackedUploads=useRef(new Map<string,number>()),notifiedUploads=useRef(new Set<string>()),previousJobStatus=useRef(new Map<string,string>());
 const composing=useRef(false);
 const model=useIntake(target,initial,initialRecordId,startManual),d=model.current,targetBank=banks.find(b=>b.id===target),localTarget=targetBank?.read_only===false;
 const [bankQuestions,setBankQuestions]=useState<Question[]|null>(null);
 const jobFor=(r:DraftRecord)=>jobs.find(j=>j.id===r.submissionId);
 const awaitingUpload=(r:DraftRecord)=>!r.removed&&!r.publishedAt&&!r.blocked&&(!r.submissionId||jobFor(r)?.status!=='done');
 const pending=model.records.filter(awaitingUpload),uploadable=pending.filter(r=>!r.submissionId),incomplete=uploadable.filter(r=>r.issues.length),locked=!!d.submissionId||preparing||navigating;
 const recordStatus=(r:DraftRecord)=>r.removed?'已删除':r.blocked?'已拦截':r.publishedAt?'已纳入云端首版':r.submissionId?(jobFor(r)?.status==='done'?'已上传 · 已自动合并':'已提交 · '+(jobFor(r)?statuses[jobFor(r)!.status]:'待找回回执')):r.issues.length?'待补全':localTarget?'待提交到本地题库':'待上传';
 async function action(fn:()=>Promise<void>){try{model.setError('');await fn()}catch(e){model.setError(String(e))}}
 async function navigate(fn:()=>Promise<void>){if(navigating||preparing)return;setNavigating(true);try{await action(fn)}finally{setNavigating(false)}}
 const refreshJobs=async()=>{const latest=await desktopJobs();setJobs(latest);for(const job of latest){const count=trackedUploads.current.get(job.id);if(count&&job.status==='done'&&!notifiedUploads.current.has(job.id)){notifiedUploads.current.add(job.id);setNotice(`${count} 题上传成功并已合并到云端，已从待上传列表移除。`);}else if(count&&['failed','paused'].includes(job.status)&&previousJobStatus.current.get(job.id)!==job.status){setNotice(`${count} 题暂未上传成功，仍保留在待处理列表中。`);}previousJobStatus.current.set(job.id,job.status);}return latest;};
 useEffect(()=>{void refreshJobs().catch(e=>model.setError(String(e)));const tick=()=>void refreshJobs().catch(()=>{});window.addEventListener('qbank-upload-change',tick);const t=setInterval(tick,3000);return()=>{clearInterval(t);window.removeEventListener('qbank-upload-change',tick)}},[]);
 useEffect(()=>{
  let alive=true;setBankQuestions(null);
  void invoke<Question[]>('bank_questions',{bankId:target}).then(items=>{if(alive)setBankQuestions(items)}).catch(e=>{if(alive){setBankQuestions([]);model.setError(`加载题库查重数据失败：${String(e)}`)}});
  return ()=>{alive=false};
 },[target]);
 useEffect(()=>{
  if(!model.ready||!d.reply||d.submissionId)return;
  const reply=d.reply,meaningful=!!(reply.stem.trim()||reply.options.some(option=>option.content.trim()));
  if(!meaningful){if(d.blocked)model.change({blocked:''});return;}
  let reason='';
  if(!isAuditWebUrl(reply.source_url)) reason='缺少审核依据网页链接：请填写题目选项和答案的审核网页链接（source_url）后才会进入待上传。';
  else if(bankQuestions){
   const candidates=[
    ...bankQuestions.map(q=>({origin:'题库',type:q.type,stem:q.stem,options:q.options})),
    ...model.records.filter(record=>record.id!==d.id&&!record.removed&&record.reply).map(record=>({origin:'待上传',type:record.reply!.type,stem:record.reply!.stem,options:record.reply!.options})),
   ];
   const match=findSimilarQuestion(reply,candidates);
   if(match) reason=`疑似重复：与${match.item.origin==='题库'?'题库已有题':'待上传列表本题'}高度相似（题干相似度 ${Math.round(match.stemSimilarity*100)}${match.optionsComparable?`，选项相似度 ${Math.round(match.optionSimilarity*100)}%`:''}）。已阻止进入待上传；请修改或清除内容。`;
  }
  if((d.blocked||'')!==reason)model.change({blocked:reason});
 },[d.id,d.reply,d.blocked,model.records,model.ready,bankQuestions,target]);
 async function flush(){await model.flush();}
 async function leave(){const records=await model.reload();for(const record of records)if(!record.removed&&!record.publishedAt&&!record.submissionId&&isBlankDraft(record))await model.remove(record);await onSaved(target);onClose();}
 useEffect(()=>{const escape=(e:KeyboardEvent)=>{if(e.key!=='Escape')return;e.preventDefault();e.stopImmediatePropagation();if(dismissActionMenus(document,true))return;if(preparing||navigating)return;if(uploadConfirm){setUploadConfirm(false);return;}if(login){setLogin(false);return;}if(incompletePrompt){setIncompletePrompt(null);return;}void navigate(leave)};window.addEventListener('keydown',escape,true);return()=>window.removeEventListener('keydown',escape,true)});
 useEffect(()=>{const saveBeforeHide=()=>{void model.flush().catch(()=>{})};window.addEventListener('blur',saveBeforeHide);return()=>window.removeEventListener('blur',saveBeforeHide)},[model.flush]);
 async function submitLocal(){if(preparing||navigating)return;setPreparing(true);onBusy(true);try{await action(async()=>{
  await flush();const items=await model.reload(),selection=items.filter(r=>!r.removed&&!r.publishedAt&&!r.blocked&&!r.submissionId);
  if(!selection.length)return;
  const incomplete=selection.filter(r=>r.issues.length),completed=selection.filter(r=>!r.issues.length);
  if(incomplete.length){setTab('records');setFilter('invalid');}
  if(!completed.length){setIncompletePrompt({completed:0,incomplete:incomplete.length,needsLogin:false,local:true});return;}
  const count=await invoke<number>('draft_commit_local',{bankId:target,expected:completed.map(r=>({id:r.id,revision:r.revision}))});
  await model.reload();await onSaved(target);await model.next();setTab(incomplete.length?'records':'edit');setNotice(`${count} 道题已提交到本地题库，可立即搜索。`);
  if(incomplete.length)setIncompletePrompt({completed:count,incomplete:incomplete.length,needsLogin:false,local:true});
 });}finally{setPreparing(false);onBusy(false);}}
 async function upload(note=''){if(preparing||navigating)return;setPreparing(true);onBusy(true);try{await action(async()=>{
  await flush();const items=await model.reload(),selection=items.filter(r=>!r.removed&&!r.publishedAt&&!r.blocked&&!r.submissionId);
  if(!selection.length)return;
  const incomplete=selection.filter(r=>r.issues.length),completed=selection.filter(r=>!r.issues.length);
  if(incomplete.length){setTab('records');setFilter('invalid');}
  if(!completed.length){setIncompletePrompt({completed:0,incomplete:incomplete.length,needsLogin:false});return;}
  if(!cloudAccess()){if(incomplete.length)setIncompletePrompt({completed:completed.length,incomplete:incomplete.length,needsLogin:true});else setLogin(true);return;}
  const job=await enqueueDrafts(target,completed.map(r=>({id:r.id,revision:r.revision})),note);trackedUploads.current.set(job.id,completed.length);await model.reload();const latestJobs=await refreshJobs();await model.next();setTab(incomplete.length?'records':'edit');if(latestJobs.find(j=>j.id===job.id)?.status!=='done')setNotice(`本批 ${completed.length} 题已提交，上传成功后会自动从待上传列表清除。`);if(incomplete.length)setIncompletePrompt({completed:completed.length,incomplete:incomplete.length,needsLogin:false});void runDesktopQueue().catch(e=>model.setError(String(e)));
 });}finally{setPreparing(false);onBusy(false);}}
 function requestUpload(){if(preparing||navigating||!uploadable.length)return;setUploadNote('');setUploadConfirm(true)}
 function confirmUpload(){const note=uploadNote.trim();setUploadConfirm(false);void upload(note)}
 async function clearContent(){if(locked)return;await action(async()=>{await model.remove(d);setNotice('内容已清除')})}
 async function exportFile(){await flush();const path=await save({defaultPath:`${new Date().toISOString().slice(0,10)}_录题.qbank-upload.json`,filters:[{name:'压缩增量包',extensions:['json']}]});if(path){await invoke('draft_export',{bankId:target,path});setNotice('文件已导出；题目仍可编辑，未触发上传。');}}
 const blockedRecords=model.records.filter(r=>!r.removed&&!r.publishedAt&&!r.submissionId&&r.blocked);
 const shown=model.records.filter(r=>{if(r.removed)return false;const matches=!query||r.reply?.stem.includes(query);if(r.blocked)return filter==='blocked'&&matches;return awaitingUpload(r)&&matches&&(filter==='all'||filter==='invalid'&&r.issues.length&&!r.submissionId||filter==='pending'&&!r.submissionId)});
 const recoverable=localTarget?[]:jobs.filter(j=>j.bankId===target&&['failed','paused'].includes(j.status));
 return <section className="intake-workspace" aria-label="录题工作区">
  <header className="intake-header"><button aria-label="返回题库" disabled={preparing||navigating} onClick={()=>void navigate(leave)}><ArrowLeft/>返回</button><div><h2>{tab==='records'?(localTarget?'待提交列表':'待上传列表'):'录入新题'}</h2><small>{tab==='records'?'已保存到本机 · 核对后处理':localTarget?'自动存本机 · 完成后提交到本地题库':'自动存本机 · 完成后统一上传'}</small></div><select aria-label="录入题库" value={target} disabled={!model.ready||preparing||navigating} onChange={e=>{const id=e.target.value;void navigate(async()=>{await flush();setTarget(id)})}}>{banks.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></header>
  <nav className="intake-tabs" aria-label="录题导航">{([['edit','录题'],['records',`${localTarget?'待提交':'待上传'} ${pending.length}`]] as const).map(([id,title])=><button key={id} aria-pressed={tab===id} onClick={()=>void navigate(async()=>{await flush();setTab(id)})}>{title}</button>)}</nav>
  <div className="intake-body">
   {!model.ready?<p role="status">读取本地记录…</p>:tab==='edit'?<div className="intake-work-columns">
    <aside className="intake-source-pane"><div className="intake-tools"><button onClick={()=>void action(async()=>{await navigator.clipboard.writeText(MODEL_PROMPT);setNotice('提示词已复制')})}>复制提示词</button><button disabled={locked} onClick={()=>void action(async()=>{const c=await invoke<{text?:string}>('ocr_clipboard');if(!c.text)throw Error('剪贴板没有文字');model.paste(c.text)})}><Clipboard/>粘贴题目</button><button disabled={locked||!model.hasContent} onClick={()=>void clearContent()}>清除内容</button></div><label>题目原文<textarea aria-label="题目原文" spellCheck={false} value={d.raw} disabled={locked} placeholder="粘贴一道题，右侧自动显示可编辑内容" onCompositionStart={()=>{composing.current=true}} onCompositionEnd={e=>{composing.current=false;model.paste(e.currentTarget.value)}} onChange={e=>composing.current?model.change({raw:e.target.value,sourceIssues:[{field:"raw",message:"原文输入中，完成后自动识别"}]}):model.paste(e.target.value)}/></label><small>原文完整保留，识别不完整也会保存。</small><button disabled={locked} onClick={()=>model.change({reply:emptyReply(),sourceIssues:[]})}><Plus/>手工录题</button>
     {!!d.sourceIssues.length&&<div role="alert" className="intake-issues">{d.sourceIssues.map((i,n)=><p key={n}>{i.message}</p>)}{d.reply&&<button disabled={locked} onClick={()=>model.change({sourceIssues:[]})}>已核对原文，以右侧编辑内容为准</button>}</div>}
    </aside><article className="intake-question-pane">
     {d.reply?<><div className="intake-section-heading"><b>核对题目</b><small>首次录入 {displayTime(d.recordedAt)}</small></div>{d.blocked&&<div className="intake-issues" role="alert"><p>{d.blocked}</p><button type="button" disabled={locked} onClick={()=>void clearContent()}>清除内容</button></div>}<ModelEditor key={d.id} value={d.reply} disabled={locked} onChange={reply=>model.change({reply})}/><MetadataFields value={d.metadata} disabled={locked} onChange={metadata=>model.change({metadata})}/>{!!d.issues.length&&<div className="intake-issues" role="status">{d.issues.map((i,n)=><p key={n}>{i.message}</p>)}</div>}</>:<div className="intake-empty"><Clipboard/><h3>从一道题开始</h3><p>粘贴后在这里核对题干、选项和答案。每个部分都可以修改。</p></div>}
   </article></div>:<div className="intake-records"><div className="intake-record-toolbar"><input aria-label="搜索待处理题目" placeholder="搜索题目" value={query} onChange={e=>setQuery(e.target.value)}/><select aria-label="待处理题目类型" value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">全部待处理</option><option value="pending">尚未提交</option><option value="invalid">待补全</option><option value="blocked">被拦截{blockedRecords.length?`（${blockedRecords.length}）`:''}</option></select></div>{recoverable.length>0&&<div className="intake-upload-recovery"><span>{recoverable.length} 批上传未完成，题目仍保留，可恢复上传。</span><button disabled={preparing||navigating} onClick={()=>void action(async()=>{if(!cloudAccess()){setLogin(true);return;}await retryDesktopJobs(target,true);void runDesktopQueue().catch(e=>model.setError(String(e)));await refreshJobs()})}>恢复上传</button></div>}{!shown.length&&<p className="intake-empty">{filter==='blocked'?'没有被拦截的题目。':pending.length?'当前没有符合筛选条件的待处理题目。':blockedRecords.length?`待上传列表已清空；另有 ${blockedRecords.length} 道题被拦截，可在“被拦截”中查看。`:localTarget?'待提交列表已清空，可以继续录入下一题。':'待上传列表已清空，可以继续录入下一题。'}</p>}{shown.map((r,i)=><article className="intake-record-card" key={r.id}><span className="intake-index">{i+1}</span><div><button className="intake-record-title" onClick={()=>void navigate(async()=>{await model.select(r);setTab('edit')})}>{r.reply?.stem||'未完成的题目'}</button><p>{recordStatus(r)} · {displayTime(r.recordedAt)}</p>{r.blocked?<small>{r.blocked}</small>:r.issues.length>0&&!r.submissionId&&<small>{r.issues[0].message}</small>}{r.submissionId&&jobFor(r)?.error&&<small>{jobFor(r)?.error}</small>}</div><div className="intake-record-actions"><button disabled={preparing||navigating} onClick={()=>void navigate(async()=>{await model.select(r);setTab('edit')})}>{r.submissionId?'查看':'修改'}</button>{!r.submissionId&&<button className="intake-record-delete" disabled={preparing||navigating} onClick={()=>void navigate(async()=>{await model.remove(r)})}>删除</button>}</div></article>)}<details><summary>导出本地题目</summary><button disabled={preparing||navigating} onClick={()=>void navigate(exportFile)}>导出待处理题目</button><p>{localTarget?'导出文件仅用于备份或迁移；提交后题目会加入当前本地题库。':'导出文件仅用于备份或迁移，上传仍需当前维护者会话。'}</p></details></div>}
  </div>
  {(model.error||notice)&&<div className={`intake-feedback ${model.error?'error':''}`} role={model.error?'alert':'status'}>{model.error||notice}</div>}
  <footer className="intake-footer"><button className="save-status" onClick={()=>void action(flush)}>{model.saving}</button><span>{pending.length} 题待{localTarget?'提交':'上传'}{incomplete.length?` · ${incomplete.length} 题待补全`:''}</span><button disabled={!model.ready||preparing||navigating} onClick={()=>void navigate(async()=>{await flush();await model.next();setTab('edit')})}>下一题</button><button className="primary" disabled={!model.ready||preparing||navigating||!targetBank||!uploadable.length} onClick={()=>localTarget?void submitLocal():requestUpload()}>{localTarget?<Check/>:<Upload/>}{preparing?localTarget?'正在提交…':'准备上传…':localTarget?'提交到本地题库':uploadable.length?`上传 ${uploadable.length} 题`:pending.length?'上传处理中':'上传 0 题'}</button></footer>
  {uploadConfirm&&<div className="modal-backdrop"><section className="modal upload-confirm" role="alertdialog" aria-modal="true" aria-labelledby="upload-confirm-title"><button className="close-modal" onClick={()=>setUploadConfirm(false)} aria-label="关闭上传确认">×</button><h2 id="upload-confirm-title">是否确认上传？</h2><p>当前题库：<b>{targetBank?.name}</b><br/>将提交 {uploadable.filter(record=>!record.issues.length).length} 道完整题目到云端上传队列。{incomplete.length?` ${incomplete.length} 道未完成题目不会上传。`:''}</p><label>备注（可选）<textarea rows={4} maxLength={500} value={uploadNote} onChange={event=>setUploadNote(event.target.value)} placeholder="例如：本次补充 26 道未审核题"/></label><div className="upload-confirm-count">{uploadNote.length} / 500</div><div className="intake-incomplete-actions"><button disabled={preparing} onClick={()=>setUploadConfirm(false)}>取消</button><button className="primary" disabled={preparing} onClick={confirmUpload}><Upload/>确认上传</button></div></section></div>}
  {login&&<div className="modal-backdrop"><section className="modal"><button className="close-modal" onClick={()=>setLogin(false)} aria-label="关闭登录">×</button><h2>上传授权</h2><CloudLogin onChange={()=>{if(cloudAccess()){setLogin(false);setNotice('登录成功，请点击上传提交已完成题目。')}}}/></section></div>}
  {incompletePrompt&&<div className="modal-backdrop"><section className="modal" role="alertdialog" aria-modal="true" aria-labelledby="intake-incomplete-title" aria-describedby="intake-incomplete-copy"><button className="close-modal" onClick={()=>setIncompletePrompt(null)} aria-label="关闭未完成题目提示">×</button><h2 id="intake-incomplete-title">{incompletePrompt.needsLogin?'需要登录':incompletePrompt.completed?'部分提交完成':'有题目未完成'}</h2><p id="intake-incomplete-copy">{incompletePrompt.local?`${incompletePrompt.completed?`${incompletePrompt.completed} 道完整题已提交到本地题库。 `:'当前没有完整题目可提交到本地题库。 '}${incompletePrompt.incomplete} 道未完成题仍保留在待提交列表中，请补全后再提交。`:incompletePrompt.completed>0&&incompletePrompt.needsLogin?`${incompletePrompt.completed} 道完整题尚未提交，请登录后再次点击上传。 `:incompletePrompt.completed>0?`${incompletePrompt.completed} 道完整题已提交至云端上传队列。 `:'当前没有完整题目可上传。 '}{!incompletePrompt.local&&`${incompletePrompt.incomplete} 道未完成题未上传，仍保留在待上传列表中，请补全后再上传。`}</p><div className="intake-incomplete-actions">{incompletePrompt.needsLogin&&<button className="primary" onClick={()=>{setIncompletePrompt(null);setLogin(true)}}>去登录</button>}<button onClick={()=>setIncompletePrompt(null)}>{incompletePrompt.needsLogin?'稍后':'知道了'}</button></div></section></div>}
 </section>;
}
function MetadataFields({value,disabled,onChange}:{value:IntakeMetadata;disabled:boolean;onChange:(v:IntakeMetadata)=>void}){
 return <details className="intake-metadata"><summary>更多信息 · 章节、标签、难度</summary><fieldset disabled={disabled}>{(['chapter','applicable_version','external_id'] as const).map((key,i)=><label key={key}>{['章节','适用版本','外部编号'][i]}<input value={value[key]} onChange={e=>onChange({...value,[key]:e.target.value})}/></label>)}<label>标签（用 | 分隔）<input value={value.tags.join('|')} onChange={e=>onChange({...value,tags:e.target.value.split('|')})}/></label><label>难度<select value={value.difficulty} onChange={e=>onChange({...value,difficulty:e.target.value as IntakeMetadata['difficulty']})}><option value="">未设置</option><option value="easy">简单</option><option value="medium">中等</option><option value="hard">困难</option></select></label></fieldset></details>;
}
