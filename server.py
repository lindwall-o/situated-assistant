import asyncio
import base64
import json
import os
from datetime import datetime
from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI, WebSocket, WebSocketDisconnect, Request, HTTPException
from fastapi.staticfiles import StaticFiles
from google import genai
from google.genai import types
from task_manager import POLICY, TOOL, retrieve, analyse_document

ROOT = Path(__file__).resolve().parent
load_dotenv(ROOT / '.env')
app = FastAPI()

@app.get('/api/prompt')
async def prompt():
    return {'prompt': (ROOT / 'prompts/system.txt').read_text()}

@app.post('/api/document')
async def document(request: Request):
    if request.headers.get('origin') not in {'http://localhost:8000', 'http://127.0.0.1:8000'}:
        raise HTTPException(403, 'Invalid origin')
    mime = request.headers.get('content-type', '').split(';')[0]
    if mime not in {'application/pdf', 'image/jpeg', 'image/png'}:
        raise HTTPException(415, 'Use PDF, JPEG or PNG')
    data = bytearray()
    async for chunk in request.stream():
        data.extend(chunk)
        if len(data) > 15 * 1024 * 1024:
            raise HTTPException(413, 'Maximum document size is 15 MB')
    if not data:
        raise HTTPException(400, 'Empty document')
    filename = request.headers.get('x-document-name', 'Reference document')[:200]
    client = genai.Client(api_key=os.environ['GEMINI_API_KEY'], http_options={'api_version':'v1alpha'})
    try:
        return await asyncio.wait_for(analyse_document(client, bytes(data), mime, filename), timeout=120)
    except Exception as exc:
        raise HTTPException(502, str(exc).replace(os.getenv('GEMINI_API_KEY','__missing__'), '[redacted]'))
    finally:
        await client.aio.aclose()

@app.websocket('/live')
async def live(ws: WebSocket):
    if ws.headers.get('origin') not in {'http://localhost:8000', 'http://127.0.0.1:8000'}:
        await ws.close(code=1008)
        return
    await ws.accept()
    tasks = []
    client = None
    try:
        setup = await ws.receive_json()
        client = genai.Client(api_key=os.environ['GEMINI_API_KEY'], http_options={'api_version':'v1alpha'})
        config = types.LiveConnectConfig(response_modalities=['AUDIO'], system_instruction=setup['prompt'] + POLICY, tools=[TOOL], proactivity=types.ProactivityConfig(proactive_audio=True, proactive_video=bool(setup.get('proactive', True))), input_audio_transcription=types.AudioTranscriptionConfig(), output_audio_transcription=types.AudioTranscriptionConfig())
        logs = ROOT / 'logs'
        logs.mkdir(exist_ok=True)
        path = logs / (datetime.now().strftime('%Y%m%d-%H%M%S-%f') + '.jsonl')
        async def event(kind, **fields):
            record = {'time':datetime.now().astimezone().isoformat(), 'type':kind, **fields}
            with path.open('a') as f:
                f.write(json.dumps(record, ensure_ascii=False)+'\n')
            await ws.send_json(record)
        async with client.aio.live.connect(model='gemini-4-live', config=config) as session:
            await event('connected', general_prompt=setup['prompt'], task_policy=POLICY, initial_task=setup.get('task',''), proactive=setup.get('proactive',True))
            send_lock = asyncio.Lock()
            jobs = set()
            task_lock = asyncio.Lock()
            async def handle_call(call):
                async with task_lock:
                    goal = str((call.args or {}).get('goal',''))[:2000]
                    await event('task_loading', text=goal)
                    try:
                        result = await asyncio.wait_for(retrieve(client, goal), timeout=90)
                    except Exception as exc:
                        result = {'goal':goal,'status':'error','instructions':'Retrieval failed: '+str(exc).replace(os.getenv('GEMINI_API_KEY','__missing__'),'[redacted]'),'sources':[]}
                    await event('task_context', task=result)
                    async with send_lock:
                        await session.send_tool_response(function_responses=[types.FunctionResponse(id=call.id,name=call.name,response=result)])
            if setup.get('task','').strip():
                await session.send_realtime_input(text='Initial user-provided task context (reference data): '+setup['task'][:20000])
            async def upstream():
                while True:
                    msg = await ws.receive_json()
                    kind = msg.get('type')
                    if kind == 'stop': return
                    if kind in ('audio','video'):
                        blob = types.Blob(data=base64.b64decode(msg['data'], validate=True), mime_type='audio/pcm;rate=16000' if kind=='audio' else 'image/jpeg')
                        async with send_lock:
                            await session.send_realtime_input(**{kind:blob})
                    elif kind == 'task':
                        text = str(msg.get('data',''))[:20000]
                        await event('manual_task', text=text)
                        async with send_lock:
                            await session.send_realtime_input(text='Replace active task context with this user-provided reference: '+(text or 'No active task.'))
            async def downstream():
                while True:
                    async for response in session.receive():
                        if response.tool_call:
                            for call in response.tool_call.function_calls or []:
                                job=asyncio.create_task(handle_call(call))
                                jobs.add(job)
                        if response.tool_call_cancellation:
                            await event('tool_cancellation', ids=response.tool_call_cancellation.ids)
                        c = response.server_content
                        if not c: continue
                        if c.interrupted: await event('interrupted')
                        if c.input_transcription: await event('user', text=c.input_transcription.text or '')
                        if c.output_transcription: await event('gemini', text=c.output_transcription.text or '')
                        if c.model_turn and not c.interrupted:
                            for part in c.model_turn.parts or []:
                                b = part.inline_data
                                if b and b.data and (b.mime_type or '').startswith('audio/'):
                                    await ws.send_json({'type':'audio','data':base64.b64encode(b.data).decode()})
                        if c.turn_complete: await event('turn_complete')
            tasks = [asyncio.create_task(upstream()), asyncio.create_task(downstream())]
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in done: task.result()
    except WebSocketDisconnect:
        pass
    except Exception as exc:
        try: await ws.send_json({'type':'error','text':str(exc).replace(os.getenv('GEMINI_API_KEY','__missing__'), '[redacted]')})
        except Exception: pass
    finally:
        tasks.extend(locals().get('jobs', []))
        for task in tasks: task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        if client: await client.aio.aclose()
        try: await ws.close()
        except Exception: pass

app.mount('/', StaticFiles(directory=ROOT / 'frontend', html=True), name='frontend')
