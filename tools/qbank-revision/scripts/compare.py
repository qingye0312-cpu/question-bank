#!/usr/bin/env python3
import json,glob,os,sys,re

BATCH_DIR='.local/work/batches'
RES_DIR='.local/work/results'
VER_DIR='.local/work/verify'

def norm(a):
    if isinstance(a,bool): return a
    if not isinstance(a,list): return ('BAD',str(a))
    return tuple(sorted(a))

def load_batches():
    return {os.path.basename(p)[:-5]:json.load(open(p)) for p in glob.glob(BATCH_DIR+'/*.json')}

def main():
    batches=load_batches()
    report={'batches':0,'questions':0,'missing_result':[],'missing_verify':[],'answer_disagree':[],'changed':[],'low':[],'format_problems':[]}
    for bid,b in sorted(batches.items()):
        rp=f'{RES_DIR}/{bid}.json'; vp=f'{VER_DIR}/{bid}.json'
        if not os.path.exists(rp): report['missing_result'].append(bid); continue
        results={r.get('question_id'):r for r in json.load(open(rp))}
        verifies={}
        if os.path.exists(vp):
            try: verifies={v.get('question_id'):v for v in json.load(open(vp))}
            except Exception as e: report['format_problems'].append({'batch':bid,'issue':'verify json '+str(e)})
        report['batches']+=1
        for q in b['questions']:
            qid=q['question_id']; report['questions']+=1
            r=results.get(qid)
            if not r: report['missing_result'].append(f'{bid}:{qid}'); continue
            if r.get('answer_changed'): report['changed'].append({'batch':bid,'question_id':qid,'old':q.get('answer'),'new':r.get('answer')})
            if r.get('confidence')=='low': report['low'].append({'batch':bid,'question_id':qid,'note':r.get('note','')})
            exp=r.get('explanation','')
            if not all(k in exp for k in ['核对答案：','解析：','复核状态：已核对。','官方核对依据：','OpenHarmony固定资料版本：']):
                report['format_problems'].append({'batch':bid,'question_id':qid,'issue':'explanation format'})
            if norm(r.get('answer'))!=norm(q.get('answer')) and not r.get('answer_changed'):
                report['format_problems'].append({'batch':bid,'question_id':qid,'issue':'answer changed but flag false'})
            v=verifies.get(qid)
            if not v: report['missing_verify'].append(f'{bid}:{qid}'); continue
            if norm(r.get('answer'))!=norm(v.get('independent_answer')):
                report['answer_disagree'].append({'batch':bid,'question_id':qid,'stem':q['stem'][:70],'revise':r.get('answer'),'verify':v.get('independent_answer'),'revise_evidence':(r.get('sources') or [{}])[0],'verify_evidence':{'url':v.get('source_url'),'evidence':v.get('evidence')}})
    print(json.dumps(report,ensure_ascii=False,indent=1))

if __name__=='__main__': main()
