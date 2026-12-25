#!/usr/bin/env python3
import json,glob,os

def norm(a):
    if isinstance(a,bool):return a
    return tuple(sorted(a)) if isinstance(a,list) else ('BAD',str(a))

def main():
    batches={os.path.basename(p)[:-5]:json.load(open(p)) for p in glob.glob('.local/round2/batches/*.json') if not p.endswith('manifest.json')}
    adjud={}
    for p in glob.glob('.local/round2/adjudicated/*.json'):
        for r in json.load(open(p)): adjud[r['question_id']]=r
    out={'basic':[],'advanced':[]}
    conflicts=[]
    for bid,b in sorted(batches.items()):
        rp=f'.local/round2/results/{bid}.json'
        if not os.path.exists(rp):
            print('MISSING',bid);continue
        batch_ids={q['question_id'] for q in b['questions']}
        for r in json.load(open(rp)):
            qid=r['question_id']
            if qid not in batch_ids:
                print('TYPO/EXTRA ignored',bid,qid);continue
            if qid in adjud:r=adjud[qid]
            bank='basic' if bid.startswith('basic') else 'advanced'
            out[bank].append(r)
            if r.get('answer_changed'):conflicts.append({'batch':bid,'question_id':qid,'old':r.get('old_answer'),'new':r.get('answer')})
    qid_bank={q['question_id']:('basic' if bid.startswith('basic') else 'advanced') for bid,b in batches.items() for q in b['questions']}
    present={r['question_id'] for rows in out.values() for r in rows}
    for qid,r in adjud.items():
        if qid not in present and qid in qid_bank:
            out[qid_bank[qid]].append(r)
    for bank,rows in out.items():
        # order by batch then original order
        rows.sort(key=lambda r:r['question_id'])
        os.makedirs('.local/round2/final',exist_ok=True)
        json.dump(rows,open(f'.local/round2/final/{bank}.json','w'),ensure_ascii=False,indent=1)
        print(bank,len(rows))
    print('conflicts',len(conflicts))
    json.dump(conflicts,open('.local/round2/conflicts.json','w'),ensure_ascii=False,indent=1)

if __name__=='__main__':main()
