import {useEffect,useMemo,useState} from 'react';
import {AlertTriangle,Check,CheckCircle2,ExternalLink,Link2,RefreshCw,Save,Sparkles} from 'lucide-react';
import {invoke} from '@tauri-apps/api/core';
import type {Bank,Question} from './types';
import {buildGeneratedQuestions,isEvidenceLink,optionEvidence,updateOptionEvidence,validateGeneratedQuestion,type GeneratorKind} from './question-generator';
import './question-generator.css';

type Props = {
  banks: Bank[];
  sourceBankId: string;
  targetBankId: string;
  busy?: boolean;
  onClose: () => void;
  onSaved: (bankId: string, count: number) => Promise<void>;
};

const kindLabels: Record<GeneratorKind,string> = {single: '单选题', multiple: '多选题', true_false: '判断题'};

export function QuestionGenerator({banks,sourceBankId,targetBankId,busy=false,onClose,onSaved}: Props) {
  const localBanks = useMemo(() => banks.filter(bank => !bank.read_only), [banks]);
  const [sourceId,setSourceId] = useState(sourceBankId || banks[0]?.id || '');
  const [targetId,setTargetId] = useState(targetBankId && localBanks.some(bank => bank.id === targetBankId) ? targetBankId : localBanks[0]?.id || '');
  const [kind,setKind] = useState<GeneratorKind>('single');
  const [count,setCount] = useState(3);
  const [questions,setQuestions] = useState<Question[]>([]);
  const [drafts,setDrafts] = useState<Question[]>([]);
  const [loading,setLoading] = useState(false);
  const [saving,setSaving] = useState(false);
  const [error,setError] = useState('');
  const [notice,setNotice] = useState('');

  const sourceBank = banks.find(bank => bank.id === sourceId);
  const targetBank = localBanks.find(bank => bank.id === targetId);

  useEffect(() => {
    if (!sourceId) { setQuestions([]); return; }
    let alive = true;
    setLoading(true);
    setError('');
    void invoke<Question[]>('bank_questions',{bankId:sourceId}).then(value => {
      if (alive) setQuestions(value);
    }).catch(reason => {
      if (alive) { setQuestions([]); setError(String(reason)); }
    }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [sourceId]);

  useEffect(() => {
    if (targetId && localBanks.some(bank => bank.id === targetId)) return;
    setTargetId(localBanks[0]?.id || '');
  }, [localBanks,targetId]);

  function generate() {
    setError('');
    setNotice('');
    if (!sourceBank) { setError('请选择已有题库作为出题资料。'); return; }
    if (!targetBank) { setError('请先创建一个可编辑的本地题库作为保存目标。'); return; }
    const next = buildGeneratedQuestions(questions,{sourceBankId:sourceId,sourceBankName:sourceBank.name,targetBankName:targetBank.name,kind,count});
    if (!next.length) {
      setDrafts([]);
      setError(kind === 'multiple' ? '当前资料中没有足够的多选题答案可生成。' : '当前资料中没有足够的可用题目可生成。');
      return;
    }
    setDrafts(next);
    setNotice(`已根据 ${sourceBank.name} 的 ${next.length} 道资料题生成候选题，请逐题核对。`);
  }

  function updateDraft(index:number, patch:Partial<Question>) {
    setDrafts(current => current.map((question,questionIndex) => questionIndex === index ? {...question,...patch} : question));
  }

  function updateOption(index:number, optionIndex:number, content:string) {
    const question = drafts[index];
    if (!question) return;
    updateDraft(index,{options:question.options.map((option,current) => current === optionIndex ? {...option,content} : option)});
  }

  function updateAnswer(index:number, key:string) {
    const question = drafts[index];
    if (!question) return;
    if (question.type === 'single') updateDraft(index,{answer:[key]});
    else if (question.type === 'multiple') {
      const previous = Array.isArray(question.answer) ? question.answer : [];
      updateDraft(index,{answer:(previous.includes(key) ? previous.filter(item => item !== key) : [...previous,key]).sort()});
    }
  }

  async function save() {
    if (saving || busy) return;
    setError('');
    if (!targetBank) { setError('请先选择可编辑的本地题库。'); return; }
    if (!drafts.length) { setError('请先生成至少一道候选题。'); return; }
    const issues = drafts.flatMap((question,index) => validateGeneratedQuestion(question).map(message => `第 ${index + 1} 题：${message}`));
    if (issues.length) { setError(issues[0]); return; }
    setSaving(true);
    try {
      let saved = 0;
      for (const question of drafts) {
        await invoke('save_question',{bankId:targetId,question});
        saved += 1;
      }
      await onSaved(targetId,saved);
    } catch (reason) {
      setError(`已保存 ${Math.max(0, drafts.length - 1)} 题，剩余题目保存失败：${String(reason)}`);
    } finally {
      setSaving(false);
    }
  }

  return <div className="modal-backdrop question-generator-backdrop" onMouseDown={event=>{if(event.target===event.currentTarget&&!saving&&!busy)onClose()}}>
    <section className="modal large question-generator" role="dialog" aria-modal="true" aria-labelledby="question-generator-title">
      <button className="close-modal" aria-label="关闭自动出题" disabled={saving||busy} onClick={onClose}>×</button>
      <div className="modal-icon"><Sparkles/></div>
      <h2 id="question-generator-title">自动出新题</h2>
      <p>从已有题库资料生成练习变体。每个选择项都会记录一条依据链接；没有依据链接的题目无法保存。</p>
      <div className="generator-controls">
        <label>出题资料
          <select value={sourceId} disabled={loading||saving||busy} onChange={event=>{setSourceId(event.target.value);setDrafts([]);setNotice('')}}>
            {!banks.length&&<option value="">暂无题库</option>}
            {banks.map(bank=><option key={bank.id} value={bank.id}>{bank.name} · {bank.count} 题{bank.read_only?' · 发布快照':''}</option>)}
          </select>
        </label>
        <label>保存到本地题库
          <select value={targetId} disabled={saving||busy||!localBanks.length} onChange={event=>setTargetId(event.target.value)}>
            {!localBanks.length&&<option value="">暂无可编辑题库</option>}
            {localBanks.map(bank=><option key={bank.id} value={bank.id}>{bank.name} · {bank.count} 题</option>)}
          </select>
        </label>
        <label>新题类型
          <select value={kind} disabled={saving||busy} onChange={event=>{setKind(event.target.value as GeneratorKind);setDrafts([]);setNotice('')}}>
            {Object.entries(kindLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label>生成数量
          <input type="number" min={1} max={10} value={count} disabled={saving||busy} onChange={event=>setCount(Math.max(1,Math.min(10,Number(event.target.value)||1)))}/>
        </label>
      </div>
      <div className="generator-actions">
        <button className="primary" disabled={loading||saving||busy||!sourceId||!targetId} onClick={generate}><Sparkles size={16}/>{loading?'读取资料…':'生成候选题'}</button>
        <span>{loading?'正在读取题库资料…':`${questions.length.toLocaleString()} 道资料题可用`}</span>
      </div>
      {error&&<div className="generator-feedback error" role="alert"><AlertTriangle size={16}/><span>{error}</span></div>}
      {notice&&<div className="generator-feedback" role="status"><CheckCircle2 size={16}/><span>{notice}</span></div>}
      {!drafts.length ? <div className="generator-empty"><Link2 size={30}/><b>先生成候选题</b><span>生成后可以逐题修改题干、选项、答案和依据链接。</span></div> : <div className="generator-drafts">
        {drafts.map((question,index)=><article className="generator-draft" key={question.question_id}>
          <header><div><b>候选题 {index + 1}</b><small>{question.sources.filter(source=>source.kind==='generated_option_evidence').length} 条选项依据 · 此答案仅供参考</small></div><span className="generator-source-label">资料：{sourceBank?.name || '未知题库'}</span></header>
          <label>题干<textarea rows={2} value={question.stem} disabled={saving||busy} onChange={event=>updateDraft(index,{stem:event.target.value})}/></label>
          {question.type==='true_false' ? <label>答案<select value={String(question.answer)} disabled={saving||busy} onChange={event=>updateDraft(index,{answer:event.target.value==='true'})}><option value="true">正确</option><option value="false">错误</option></select></label> : <div className="generator-options">
            {question.options.map((option,optionIndex)=>{
              const evidence=optionEvidence(question,option.key)[0];
              const correct=Array.isArray(question.answer)&&question.answer.includes(option.key);
              return <div className={`generator-option ${correct?'is-answer':''}`} key={option.key}>
                <div className="generator-option-main"><button type="button" className="generator-answer-toggle" aria-label={`${option.key} 设为答案`} aria-pressed={correct} disabled={saving||busy} onClick={()=>updateAnswer(index,option.key)}>{correct?<Check size={14}/>:option.key}</button><textarea rows={2} value={option.content} disabled={saving||busy} onChange={event=>updateOption(index,optionIndex,event.target.value)}/></div>
                <div className="generator-evidence"><label><Link2 size={14}/>依据链接<input value={evidence?.url||''} placeholder="https://… 或 qbank://…" disabled={saving||busy} onChange={event=>updateDraft(index,updateOptionEvidence(question,option.key,{url:event.target.value}))}/></label><label>依据摘录<input value={evidence?.quote||''} placeholder="支持该选项的原文或解析" disabled={saving||busy} onChange={event=>updateDraft(index,updateOptionEvidence(question,option.key,{quote:event.target.value}))}/></label>{evidence&&<a href={evidence.url} target="_blank" rel="noreferrer" className={isEvidenceLink(evidence.url)?'':'invalid-link'}><ExternalLink size={13}/>{evidence.title || evidence.url}</a>}</div>
              </div>;
            })}
          </div>}
          <div className="generator-draft-foot"><span className={validateGeneratedQuestion(question).length?'generator-invalid':'generator-valid'}>{validateGeneratedQuestion(question).length?'请补全每个选项的有效依据链接':'每个选项均有依据链接'}</span><small>答案：{Array.isArray(question.answer)?question.answer.join('、'):(question.answer?'正确':'错误')}</small></div>
        </article>)}
      </div>}
      <footer className="generator-footer"><span>自动生成题会以“此答案仅供参考”状态写入本地题库。</span><div><button disabled={saving||busy} onClick={onClose}>取消</button><button className="primary" disabled={saving||busy||!drafts.length||!targetId} onClick={()=>void save()}><Save size={16}/>{saving?'正在保存…':`保存 ${drafts.length} 题`}</button></div></footer>
    </section>
  </div>;
}
