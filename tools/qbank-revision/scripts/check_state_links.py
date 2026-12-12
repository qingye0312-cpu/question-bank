import json,re,urllib.request,concurrent.futures,sys
URL=re.compile(r'https?://[^\s，。；、）)】]+')
def status(u):
    try:
        req=urllib.request.Request(u,headers={'User-Agent':'Mozilla/5.0'})
        with urllib.request.urlopen(req,timeout=30) as r:return r.status
    except Exception as e:return getattr(e,'code',0)
bad=[];urls=set();qs=0
for b in ['basic','advanced']:
    s=json.load(open(f'.local/work/states/{b}.state.json'))
    scope={q['question_id'] for q in json.load(open(f'.local/analysis/{b}_scope.json'))}
    for q in s['formal']:
        if q['question_id'] in scope:
            qs+=1;urls.update(URL.findall(q['explanation']))
urls=sorted(urls)
with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
    for u,st in zip(urls,ex.map(status,urls)):
        if st!=200:bad.append((u,st))
print(json.dumps({'questions':qs,'urls':len(urls),'bad':bad},ensure_ascii=False,indent=1))
