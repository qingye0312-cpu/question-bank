#!/usr/bin/env python3
import json,glob,os,csv
from collections import Counter

batches={os.path.basename(p)[:-5]:json.load(open(p)) for p in glob.glob('.local/work/batches/*.json')}
rows=[]
for bid,b in sorted(batches.items()):
    rp=f'.local/work/results/{bid}.json'
    if not os.path.exists(rp): continue
    results={x['question_id']:x for x in json.load(open(rp))}
    for q in b['questions']:
        r=results.get(q['question_id'])
        if not r: continue
        rows.append({'bank':b['bank'],'batch':bid,'question_id':q['question_id'],'type':q['type'],
                     'stem':q['stem'],'old_answer':json.dumps(q['answer'],ensure_ascii=False),
                     'new_answer':json.dumps(r['answer'],ensure_ascii=False),
                     'changed':bool(r.get('answer_changed')),'confidence':r.get('confidence'),
                     'source_urls':' | '.join(s.get('url','') for s in (r.get('sources') or [])),
                     'explanation':r.get('explanation','')})
# adjudicated overrides
for p in glob.glob('.local/work/adjudicated/*.json'):
    for r in json.load(open(p)):
        for row in rows:
            if row['question_id']==r['question_id']:
                row['new_answer']=json.dumps(r['answer'],ensure_ascii=False);row['changed']=bool(r.get('answer_changed'))
                row['confidence']=r.get('confidence');row['source_urls']=' | '.join(s.get('url','') for s in (r.get('sources') or []))
                row['explanation']=r.get('explanation','')
os.makedirs('.local/work/report',exist_ok=True)
with open('.local/work/report/revisions.csv','w',newline='',encoding='utf-8-sig') as f:
    w=csv.DictWriter(f,fieldnames=list(rows[0].keys()));w.writeheader();w.writerows(rows)
print('rows',len(rows))
print(Counter(r['bank'] for r in rows))
print('changed',sum(r['changed'] for r in rows),'low',sum(r['confidence']=='low' for r in rows))
print('changed list:')
for r in rows:
    if r['changed']: print(' ',r['bank'],r['question_id'],r['old_answer'],'->',r['new_answer'])
