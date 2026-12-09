import asyncio
import base64
import json
import os
from datetime import datetime
from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.staticfiles import StaticFiles
from google import genai
from google.genai import types

ROOT = Path(__file__).resolve().parent
load_dotenv(ROOT / '.env')
app = FastAPI()

@app.get('/api/prompt')
async def prompt():
    return {'prompt': (ROOT / 'prompts/system.txt').read_text()}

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
        config = types.LiveConnectConfig(response_modalities=['AUDIO'], system_instruction=setup['prompt'], proactivity=types.ProactivityConfig(proactive_audio=True, proactive_video=bool(setup.get('proactive', True))), input_audio_transcription=types.AudioTranscriptionConfig(), output_audio_transcription=types.AudioTranscriptionConfig())
        logs = ROOT / 'logs'
        logs.mkdir(exist_ok=True)
        path = logs / (datetime.now().strftime('%Y%m%d-%H%M%S-%f') + '.jsonl')
        async def event(kind, **fields):
            record = {'time':datetime.now().astimezone().isoformat(), 'type':kind, **fields}
            with path.open('a') as f:
                f.write(json.dumps(record, ensure_ascii=False)+'\n')
            await ws.send_json(record)
        async with client.aio.live.connect(model='gemini-4-live', config=config) as session:
            await event('connected')
            async def upstream():
                while True:
                    msg = await ws.receive_json()
                    kind = msg.get('type')
                    if kind == 'stop': return
                    if kind in ('audio','video'):
                        blob = types.Blob(data=base64.b64decode(msg['data'], validate=True), mime_type='audio/pcm;rate=16000' if kind=='audio' else 'image/jpeg')
                        await session.send_realtime_input(**{kind:blob})
            async def downstream():
                while True:
                    async for response in session.receive():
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
        for task in tasks: task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        if client: await client.aio.aclose()
        try: await ws.close()
        except Exception: pass

app.mount('/', StaticFiles(directory=ROOT / 'frontend', html=True), name='frontend')
