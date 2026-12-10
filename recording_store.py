import json, re, shutil, uuid
from datetime import datetime
from pathlib import Path
from fastapi import HTTPException, Request
from starlette.datastructures import UploadFile

ROOT=Path(__file__).resolve().parent
async def save_recording(request: Request):
    if request.headers.get('origin') not in {'http://localhost:8000','http://127.0.0.1:8000'}:
        raise HTTPException(403,'Invalid origin')
    async with request.form(max_files=10000, max_part_size=32*1024*1024) as form:
        meta=json.loads(form['metadata'])
        label=re.sub(r'[^a-zA-Z0-9_-]','_',str(meta.get('id','')))[:60] or 'session'
        directory=ROOT/'recordings'/(datetime.now().strftime('%Y%m%d-%H%M%S')+'_'+label+'_'+uuid.uuid4().hex[:8])
        directory.mkdir(parents=True)
        (directory/'frames').mkdir()
        (directory/'references').mkdir()
        events=meta.pop('events',[])
        (directory/'session.json').write_text(json.dumps(meta,indent=2,ensure_ascii=False))
        (directory/'general_prompt.txt').write_text(meta.get('prompt',''))
        with (directory/'events.jsonl').open('w') as f:
            for e in events:f.write(json.dumps(e,ensure_ascii=False)+'\n')
        keys=set(re.findall(r'\b[a-f0-9]{64}\b',json.dumps([meta,events])))
        for key in keys:
            for name in (key,key+'.json'):
                src=ROOT/'references'/name
                if src.is_file():shutil.copyfile(src,directory/'references'/name)
        for field,item in form.multi_items():
            if not isinstance(item,UploadFile):continue
            name=item.filename or ''
            if field=='frames' and re.fullmatch(r'\d{6}\.jpg',name):target=directory/'frames'/name
            elif field in {'camera','participant','gemini','interaction'} and name in {field+'.webm',field+'.mp4'}:target=directory/name
            else:continue
            with target.open('wb') as f:
                while chunk:=await item.read(1024*1024):f.write(chunk)
        return {'directory':str(directory.relative_to(ROOT))}

# Incremental sessions; each upload is an independently persisted chunk.
from fastapi import APIRouter
from fastapi.responses import FileResponse
import os
router = APIRouter(prefix='/api/research')
BASE = ROOT / 'recordings'

def origin(request):
    if request.headers.get('origin') not in {'http://localhost:8000','http://127.0.0.1:8000'}:
        raise HTTPException(403,'Invalid origin')

def session_path(key):
    if not re.fullmatch(r'[A-Za-z0-9_-]+',key): raise HTTPException(404)
    p=BASE/key
    if not p.is_dir() or p.is_symlink(): raise HTTPException(404)
    return p

def write_json(path, value):
    tmp=path.with_suffix('.tmp'); tmp.write_text(json.dumps(value,ensure_ascii=False,indent=2)); tmp.replace(path)

@router.post('/start')
async def start(request: Request):
    origin(request); meta=await request.json()
    label=re.sub(r'[^A-Za-z0-9_-]','_',str(meta.get('id','')))[:60] or 'session'
    key=datetime.now().strftime('%Y%m%d-%H%M%S')+'_'+label+'_'+uuid.uuid4().hex[:8]
    p=BASE/key; p.mkdir(parents=True); (p/'frames').mkdir(); (p/'references').mkdir()
    meta['status']='incomplete'; write_json(p/'session.json',meta)
    (p/'general_prompt.txt').write_text(meta.get('prompt','')); (p/'events.jsonl').touch()
    return {'id':key}

@router.post('/{key}/chunk/{name}/{seq}')
async def chunk(key: str,name: str,seq: int,request: Request):
    origin(request); p=session_path(key)
    if seq<0 or not re.fullmatch(r'(camera|participant|gemini|interaction)\.(webm|mp4)|events\.jsonl|\d{6}\.jpg',name): raise HTTPException(400)
    data=await request.body()
    if len(data)>32*1024*1024: raise HTTPException(413)
    if json.loads((p/'session.json').read_text()).get('status')!='incomplete': raise HTTPException(409)
    if name.endswith('.jpg'):
        (p/'frames'/name).write_bytes(data); return {'ok':True}
    cursor=p/('.'+name+'.cursor'); expected=int(cursor.read_text()) if cursor.exists() else 0
    if seq!=expected: raise HTTPException(409,'Unexpected chunk sequence')
    with (p/name).open('ab') as f: f.write(data); f.flush(); os.fsync(f.fileno())
    cursor.write_text(str(seq+1))
    return {'ok':True}

@router.post('/{key}/finish')
async def finish(key: str,request: Request):
    origin(request); p=session_path(key); meta=json.loads((p/'session.json').read_text())
    events=(p/'events.jsonl').read_text(); keys=set(re.findall(r'\b[a-f0-9]{64}\b',json.dumps(meta)+events))
    for k in keys:
        for name in (k,k+'.json'):
            src=ROOT/'references'/name
            if src.is_file(): shutil.copyfile(src,p/'references'/name)
    meta['status']='complete'; write_json(p/'session.json',meta); return {'directory':str(p.relative_to(ROOT))}

@router.get('/sessions')
async def sessions():
    result=[]
    for p in sorted(BASE.glob('*'),reverse=True):
        if p.is_symlink() or not p.is_dir(): continue
        try: result.append({'key':p.name,'meta':json.loads((p/'session.json').read_text())})
        except (OSError,ValueError): continue
    return result

@router.get('/{key}/files')
async def files(key: str):
    p=session_path(key)
    return [str(f.relative_to(p)) for f in sorted(p.rglob('*')) if f.is_file() and not f.is_symlink() and not f.name.startswith('.')]

@router.get('/{key}/file/{name:path}')
async def file(key: str,name: str):
    p=session_path(key); f=(p/name).resolve()
    if not f.is_relative_to(p.resolve()) or not f.is_file() or f.name.startswith('.'): raise HTTPException(404)
    return FileResponse(f,headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'},media_type='application/octet-stream' if f.suffix not in {'.webm','.mp4','.jpg','.json','.jsonl','.txt','.pdf'} else None)
