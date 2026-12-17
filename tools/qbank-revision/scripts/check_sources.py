#!/usr/bin/env python3
"""Validate cited sources for revised questions.

- OpenHarmony pinned commit blob/raw: fetch raw markdown, require evidence verbatim.
- developer.huawei.com: follow <link rel=alternate type=text/markdown> when present,
  then require evidence; otherwise require HTTP 200 and record a warning.
- device.harmonyos.com / developer.huawei.com.cn: official, reachability only.
"""
import json,sys,os,re,urllib.request,concurrent.futures,hashlib

CACHE='.local/work/urlcache'
os.makedirs(CACHE,exist_ok=True)
COMMIT='e771923d996724968a5ca0ee364feafe8eff08d7'
RAW=f'https://raw.githubusercontent.com/openharmony/docs/{COMMIT}/'
BLOB=f'https://github.com/openharmony/docs/blob/{COMMIT}/'

def fetch(url,timeout=40):
    key=hashlib.sha256(url.encode()).hexdigest()
    path=os.path.join(CACHE,key)
    if os.path.exists(path):
        return open(path,encoding='utf-8',errors='ignore').read()
    req=urllib.request.Request(url,headers={'User-Agent':'Mozilla/5.0 qbank-source-check'})
    with urllib.request.urlopen(req,timeout=timeout) as r:
        data=r.read()
    text=data.decode('utf-8',errors='ignore')
    open(path,'w',encoding='utf-8').write(text)
    return text

def normalize(text):
    text=re.sub(r'!?\[([^\]]*)\]\([^)]*\)',r'\1',text)
    text=re.sub(r'<[^>]+>','',text)
    text=text.replace('\\','').replace('**','').replace('`','')
    text=re.sub(r'[ \t\r\n\u3000]+','',text)
    return text

def raw_of(url):
    if url.startswith(BLOB):
        return RAW+url[len(BLOB):]
    return url

def official(url):
    return (url.startswith(BLOB) or url.startswith(RAW)
            or 'developer.huawei.com' in url or 'device.harmonyos.com' in url)

def resolve(url):
    """Return (text, kind) where kind is raw-md | huawei-md | huawei-page | page."""
    if url.startswith(BLOB) or url.startswith(RAW):
        return fetch(raw_of(url)),'raw-md'
    page=fetch(url)
    if 'developer.huawei.com' in url or 'developer.huawei.com.cn' in url:
        m=re.search(r'type="text/markdown"\s+href="([^"]+)"',page)
        if m and m.group(1).startswith('http') and not m.group(1).endswith('/...') and m.group(1)!='...':
            md=fetch(m.group(1))
            if md.lstrip().startswith('#') or not md.lstrip().startswith('<!DOCTYPE'):
                return md,'huawei-md'
        return page,'huawei-page'
    if 'device.harmonyos.com' in url:return page,'huawei-page'
    return page,'page'

def main(files):
    entries=[]
    for f in files:
        data=json.load(open(f))
        if isinstance(data,dict) and 'questions' in data: data=data['questions']
        for row in data:
            for s in row.get('sources') or []:
                entries.append((f,row.get('question_id'),s.get('url',''),s.get('evidence','')))
    urls=sorted({e[2] for e in entries if e[2]})
    texts={}
    def load(u):
        try: return u,resolve(u)
        except Exception: return u,('','error')
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
        for u,t in ex.map(load,urls):
            texts[u]=t
    problems=[];warnings=[]
    for f,qid,url,evidence in entries:
        if not url:
            problems.append({'file':f,'question_id':qid,'url':url,'issue':'missing url'}); continue
        if not official(url):
            problems.append({'file':f,'question_id':qid,'url':url,'issue':'non-official host'}); continue
        text,kind=texts.get(url,('','error'))
        if not text:
            problems.append({'file':f,'question_id':qid,'url':url,'issue':'unreachable/empty'}); continue
        if kind=='huawei-page':
            warnings.append({'file':f,'question_id':qid,'url':url,'issue':'huawei page without markdown; reachable only'})
            continue
        if evidence:
            if normalize(evidence) not in normalize(text):
                problems.append({'file':f,'question_id':qid,'url':url,'issue':'evidence not found','evidence':evidence[:60]})
    print(json.dumps({'entries':len(entries),'urls':len(urls),'problems':problems,'warnings':warnings},ensure_ascii=False,indent=1))
    return 1 if problems else 0

if __name__=='__main__':
    sys.exit(main(sys.argv[1:]))
