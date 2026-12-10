import hashlib
import json
import re
import urllib.request
from urllib.parse import urlsplit
from pathlib import Path
import pymupdf as fitz

ROOT = Path(__file__).resolve().parent / 'references'
LIMIT = 15 * 1024 * 1024

def official(url):
    p = urlsplit(url)
    return p.scheme == 'https' and p.hostname in {'www.ikea.com','ikea.com'} and p.port in (None,443) and not p.username and not p.password

class Redirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not official(newurl):
            raise ValueError('Redirect outside allowed IKEA hosts')
        return super().redirect_request(req, fp, code, msg, headers, newurl)

def download(url):
    if not official(url): raise ValueError('Only official IKEA HTTPS URLs are supported for automatic download')
    with urllib.request.build_opener(Redirect()).open(urllib.request.Request(url, headers={'User-Agent':'Mozilla/5.0'}), timeout=15) as r:
        data = r.read(LIMIT+1)
    if len(data)>LIMIT or not data.startswith(b'%PDF-'): raise ValueError('Not a PDF or exceeds 15 MB')
    return data

def save(data, mime, name, url=None):
    if len(data)>LIMIT: raise ValueError('Document too large')
    if mime=='application/pdf':
        with fitz.open(stream=data,filetype='pdf') as doc:
            if doc.needs_pass: raise ValueError('Encrypted PDF')
            pages=len(doc)
    else: pages=1
    key=hashlib.sha256(data).hexdigest()
    ROOT.mkdir(exist_ok=True)
    (ROOT/key).write_bytes(data)
    meta={'id':key,'name':name,'mime':mime,'pages':pages,'url':url}
    (ROOT/(key+'.json')).write_text(json.dumps(meta))
    return meta

def get(key):
    if not re.fullmatch('[a-f0-9]{64}',key): raise ValueError('Invalid reference ID')
    return json.loads((ROOT/(key+'.json')).read_text())

def page(key, number):
    meta=get(key)
    if not 1<=number<=meta['pages']: raise ValueError('Page out of range')
    data=(ROOT/key).read_bytes()
    if meta['mime']!='application/pdf': return data,meta['mime']
    with fitz.open(stream=data,filetype='pdf') as doc:
        p=doc[number-1]; scale=min(2,1800/max(p.rect.width,p.rect.height))
        return p.get_pixmap(matrix=fitz.Matrix(scale,scale),alpha=False).tobytes('png'),'image/png'

def listing():
    return [json.loads(p.read_text()) for p in ROOT.glob('*.json')]
