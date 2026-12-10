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
