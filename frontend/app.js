const $=id=>document.getElementById(id);
let ws,stream,ctx,node,source,frameTimer,ready=false,next=0,active=new Set(),generation=0;
function log(text){const p=document.createElement('div');p.textContent=new Date().toLocaleTimeString()+'  '+text;$('log').append(p);$('log').scrollTop=$('log').scrollHeight;}
function b64(buffer){let s='';for(const b of new Uint8Array(buffer))s+=String.fromCharCode(b);return btoa(s);}
function send(type,data){if(ready&&ws?.readyState===WebSocket.OPEN&&ws.bufferedAmount<1000000)ws.send(JSON.stringify({type,data}));}
async function devices(){const list=await navigator.mediaDevices.enumerateDevices();for(const [id,kind] of [['camera','videoinput'],['mic','audioinput']]){const el=$(id),old=el.value;el.replaceChildren(new Option('System default',''));for(const d of list.filter(d=>d.kind===kind))el.add(new Option(d.label||kind+' '+(el.length),d.deviceId));if([...el.options].some(o=>o.value===old))el.value=old;}}
function clearAudio(){for(const s of active){try{s.stop();}catch{}}active.clear();next=0;}
function playback(data){const raw=atob(data),n=Math.floor(raw.length/2),buffer=ctx.createBuffer(1,n,24000),out=buffer.getChannelData(0);for(let i=0;i<n;i++){let v=raw.charCodeAt(2*i)|(raw.charCodeAt(2*i+1)<<8);if(v>=32768)v-=65536;out[i]=v/32768;}const s=ctx.createBufferSource();s.buffer=buffer;s.connect(ctx.destination);if(next<ctx.currentTime)next=ctx.currentTime+0.12;s.start(next);next+=buffer.duration;active.add(s);s.onended=()=>active.delete(s);}
async function stop(){generation++;ready=false;clearInterval(frameTimer);clearAudio();const old=ws;ws=null;if(old){if(old.readyState===WebSocket.OPEN)old.send(JSON.stringify({type:'stop'}));old.close();}node?.disconnect();source?.disconnect();stream?.getTracks().forEach(t=>t.stop());stream=null;$('preview').srcObject=null;const c=ctx;ctx=null;if(c&&c.state!=='closed')await c.close();$('status').textContent='Disconnected';$('start').disabled=false;$('stop').disabled=true;$('level').value=0;}
async function start(){const token=++generation;$('start').disabled=true;$('stop').disabled=false;$('status').textContent='Connecting';try{ctx=new AudioContext();await ctx.resume();const audio={echoCancellation:true,noiseSuppression:true,autoGainControl:true,channelCount:1};if($('mic').value)audio.deviceId={exact:$('mic').value};const video={width:{ideal:1024},height:{ideal:768}};if($('camera').value)video.deviceId={exact:$('camera').value};const media=await navigator.mediaDevices.getUserMedia({audio,video});if(token!==generation){media.getTracks().forEach(t=>t.stop());return;}stream=media;$('preview').srcObject=stream;await devices();if(token!==generation)return;const settings=stream.getAudioTracks()[0].getSettings();$('diagnostics').textContent='Echo cancellation: '+(settings.echoCancellation??'unknown')+' | Noise suppression: '+(settings.noiseSuppression??'unknown')+' | '+ctx.sampleRate+' Hz capture context';await ctx.audioWorklet.addModule('capture.js');if(token!==generation)return;source=ctx.createMediaStreamSource(stream);node=new AudioWorkletNode(ctx,'capture');const silent=ctx.createGain();silent.gain.value=0;source.connect(node).connect(silent).connect(ctx.destination);node.port.onmessage=e=>{const samples=new Int16Array(e.data);let sum=0;for(const v of samples)sum+=(v/32768)**2;$('level').value=Math.min(1,Math.sqrt(sum/samples.length)*4);if($('mute').checked)samples.fill(0);send('audio',b64(samples.buffer));};const socket=new WebSocket((location.protocol==='https:'?'wss:':'ws:')+'//'+location.host+'/live');ws=socket;socket.onopen=()=>socket.send(JSON.stringify({prompt:$('prompt').value,task:$('task').value,proactive:$('proactive').checked}));socket.onmessage=e=>{if(ws!==socket)return;const m=JSON.parse(e.data);if(m.type==='connected'){ready=true;$('status').textContent='Connected';log('Session started');}else if(m.type==='task_loading'){$('taskStatus').textContent='Retrieving: '+m.text;log('Retrieving task: '+m.text);}else if(m.type==='task_context'){const t=m.task;$('taskStatus').textContent=t.status;$('task').value=t.goal+'\n\n'+t.instructions;$('sources').replaceChildren();for(const item of t.sources||[]){const a=document.createElement('a');a.href=item.url;a.textContent=item.title;a.target='_blank';a.rel='noopener noreferrer';$('sources').append(a,document.createElement('br'));}log('Task retrieval: '+t.status);}else if(m.type==='audio'){playback(m.data);}else if(m.type==='interrupted'){clearAudio();log('Server interruption');}else if(m.type==='user'||m.type==='gemini'){log(m.type.toUpperCase()+': '+m.text);}else if(m.type==='error'){log('ERROR: '+m.text);stop();}else if(m.type==='turn_complete'){log('Turn completed');}};socket.onclose=()=>{if(ws===socket)stop();};socket.onerror=()=>log('WebSocket error');const canvas=document.createElement('canvas');frameTimer=setInterval(()=>{const v=$('preview');if(!ready||!v.videoWidth)return;canvas.width=Math.min(1024,v.videoWidth);canvas.height=Math.round(v.videoHeight*canvas.width/v.videoWidth);canvas.getContext('2d').drawImage(v,0,0,canvas.width,canvas.height);send('video',canvas.toDataURL('image/jpeg',0.8).split(',')[1]);},1000);}catch(e){if(token===generation){log(e.message);await stop();}}}
$('start').onclick=start;$('stop').onclick=stop;fetch('/api/prompt').then(r=>r.json()).then(d=>$('prompt').value=localStorage.getItem('generalPrompt')??d.prompt).catch(e=>log(e.message));devices().catch(()=>{});

$('task').value=localStorage.getItem('savedTask')||'';
$('savePrompt').onclick=()=>{localStorage.setItem('generalPrompt',$('prompt').value);log('General prompt saved locally; applies on next session.');};
$('saveTask').onclick=()=>{localStorage.setItem('savedTask',$('task').value);log('Task saved locally.');};
$('applyTask').onclick=()=>{if(ready){send('task',$('task').value);log('Task context sent');}else log('Task context will be sent at session start');};

let documentUrl;
$('document').onchange=()=>{
    if(documentUrl) URL.revokeObjectURL(documentUrl);
    const file=$('document').files[0];
    $('documentPreview').style.display=file?'block':'none';
    if(file){documentUrl=URL.createObjectURL(file);$('documentPreview').src=documentUrl;}
};
$('analyseDocument').onclick=async()=>{
    const file=$('document').files[0];
    if(!file)return;
    if(file.size>15*1024*1024){$('documentStatus').textContent='Maximum size is 15 MB';return;}
    $('analyseDocument').disabled=true;
    $('documentStatus').textContent='Analysing reference document…';
    try{
        const response=await fetch('/api/document',{method:'POST',headers:{'Content-Type':file.type,'X-Document-Name':encodeURIComponent(file.name)},body:file});
        const result=await response.json();
        if(!response.ok)throw Error(result.detail||'Analysis failed');
        $('task').value=file.name+'\n\n'+result.instructions;
        $('sources').replaceChildren();
        $('taskStatus').textContent='document_analysis';
        $('documentStatus').textContent='Analysis ready. Review it, then click Apply task context.';
        log('Reference document analysed: '+file.name);
    }catch(e){$('documentStatus').textContent=e.message;}
    finally{$('analyseDocument').disabled=false;}
};
