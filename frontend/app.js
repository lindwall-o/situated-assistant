let researchBus,researchOutput;
const $=id=>document.getElementById(id);
let videoUrl;
let ws,stream,ctx,node,source,frameTimer,ready=false,next=0,active=new Set(),generation=0;
function log(text){const p=document.createElement('div');p.textContent=new Date().toLocaleTimeString()+'  '+text;$('log').append(p);$('log').scrollTop=$('log').scrollHeight;}
function b64(buffer){let s='';for(const b of new Uint8Array(buffer))s+=String.fromCharCode(b);return btoa(s);}
function send(type,data){if(ready&&ws?.readyState===WebSocket.OPEN&&ws.bufferedAmount<1000000){ws.send(JSON.stringify({type,data}));if(type==='video')recordFrame(data);if(type==='task')researchEvent('manual_task',{text:data});}}
async function devices(){const list=await navigator.mediaDevices.enumerateDevices();for(const [id,kind] of [['camera','videoinput'],['mic','audioinput']]){const el=$(id),old=el.value;el.replaceChildren(new Option('System default',''));for(const d of list.filter(d=>d.kind===kind))el.add(new Option(d.label||kind+' '+(el.length),d.deviceId));if([...el.options].some(o=>o.value===old))el.value=old;}}
function clearAudio(){researchEvent("playback_cleared");for(const s of active){try{s.stop();}catch{}}active.clear();next=0;}
function playback(data){const raw=atob(data),n=Math.floor(raw.length/2),buffer=ctx.createBuffer(1,n,24000),out=buffer.getChannelData(0);for(let i=0;i<n;i++){let v=raw.charCodeAt(2*i)|(raw.charCodeAt(2*i+1)<<8);if(v>=32768)v-=65536;out[i]=v/32768;}const s=ctx.createBufferSource();s.buffer=buffer;s.connect(researchBus);if(next<ctx.currentTime)next=ctx.currentTime+0.12;s.start(next);researchEvent("playback_scheduled",{audioTime:next,delayMs:(next-ctx.currentTime)*1000,duration:buffer.duration});next+=buffer.duration;active.add(s);s.onended=()=>{active.delete(s);researchEvent("playback_ended");};}
async function stop(){generation++;ready=false;$('recordStart').disabled=true;await stopResearch();clearInterval(frameTimer);clearAudio();const old=ws;ws=null;if(old){if(old.readyState===WebSocket.OPEN)old.send(JSON.stringify({type:'stop'}));old.close();}node?.disconnect();source?.disconnect();stream?.getTracks().forEach(t=>t.stop());stream=null;$('preview').pause();$('preview').srcObject=null;$('preview').removeAttribute('src');$('preview').load();$('networkPreview').removeAttribute('src');if(videoUrl){URL.revokeObjectURL(videoUrl);videoUrl=null;}$('videoSource').disabled=false;$('videoFile').disabled=false;const c=ctx;ctx=null;if(c&&c.state!=='closed')await c.close();$('status').textContent='Disconnected';$('start').disabled=false;$('stop').disabled=true;$('level').value=0;}
async function start(){const token=++generation;$('start').disabled=true;$('stop').disabled=false;$('status').textContent='Connecting';try{ctx=new AudioContext();await ctx.resume();researchBus=ctx.createGain();researchOutput=ctx.createMediaStreamDestination();researchBus.connect(ctx.destination);researchBus.connect(researchOutput);const audio={echoCancellation:true,noiseSuppression:true,autoGainControl:true,channelCount:1};if($('mic').value)audio.deviceId={exact:$('mic').value};const video={width:{ideal:1024},height:{ideal:768}};if($('camera').value)video.deviceId={exact:$('camera').value};const mode=$('videoSource').value;$('videoSource').disabled=true;$('videoFile').disabled=true;if(mode==='file'&&!$('videoFile').files[0])throw Error('Choose a video file first');const media=await navigator.mediaDevices.getUserMedia({audio,video:mode==='local'?video:false});if(token!==generation){media.getTracks().forEach(t=>t.stop());return;}stream=media;const preview=$('preview'),img=$('networkPreview');preview.style.display=mode==='network'?'none':'block';img.style.display=mode==='network'?'block':'none';if(mode==='local')preview.srcObject=stream;else if(mode==='network'){img.onerror=()=>{if(token===generation){log('Network camera unavailable; check .env and camera connectivity');stop();}};img.src='/api/camera';}else{videoUrl=URL.createObjectURL($('videoFile').files[0]);preview.src=videoUrl;preview.pause();preview.onended=()=>{if(token===generation){log('Recording ended');stop();}};}await devices();if(token!==generation)return;const settings=stream.getAudioTracks()[0].getSettings();$('diagnostics').textContent='Echo cancellation: '+(settings.echoCancellation??'unknown')+' | Noise suppression: '+(settings.noiseSuppression??'unknown')+' | '+ctx.sampleRate+' Hz capture context';await ctx.audioWorklet.addModule('capture.js');if(token!==generation)return;source=ctx.createMediaStreamSource(stream);node=new AudioWorkletNode(ctx,'capture');const silent=ctx.createGain();silent.gain.value=0;source.connect(node).connect(silent).connect(ctx.destination);node.port.onmessage=e=>{const samples=new Int16Array(e.data);let sum=0;for(const v of samples)sum+=(v/32768)**2;$('level').value=Math.min(1,Math.sqrt(sum/samples.length)*4);if($('mute').checked)samples.fill(0);send('audio',b64(samples.buffer));};const socket=new WebSocket((location.protocol==='https:'?'wss:':'ws:')+'//'+location.host+'/live');ws=socket;socket.onopen=()=>socket.send(JSON.stringify({prompt:$('prompt').value,task:$('task').value,proactive:$('proactive').checked}));socket.onmessage=e=>{if(ws!==socket)return;const m=JSON.parse(e.data);if(m.type!=="audio")researchEvent("server_event",{message:m});if(m.type==='connected'){ready=true;$('recordStart').disabled=false;$('status').textContent='Connected';log('Session started');log('Video source: '+mode);if(mode==='file')preview.play().catch(e=>{log(e.message);stop();});}else if(m.type==='task_loading'){$('taskStatus').textContent='Retrieving: '+m.text;log('Retrieving task: '+m.text);}else if(m.type==='task_context'){const t=m.task;$('taskStatus').textContent=t.status;$('task').value=t.goal+'\n\n'+t.instructions;$('sources').replaceChildren();for(const item of t.sources||[]){const a=document.createElement('a');a.href=item.url;a.textContent=item.title;a.target='_blank';a.rel='noopener noreferrer';$('sources').append(a,document.createElement('br'));}if(t.reference){showReference(t.reference,1);$('task').value+='\nReference ID: '+t.reference.id;}log('Task retrieval: '+t.status);}else if(m.type==='reference_page'){showReference(m.reference,m.page);log('Reference page '+m.page);}else if(m.type==='audio'){playback(m.data);}else if(m.type==='interrupted'){clearAudio();log('Server interruption');}else if(m.type==='user'||m.type==='gemini'){log(m.type.toUpperCase()+': '+m.text);}else if(m.type==='error'){log('ERROR: '+m.text);stop();}else if(m.type==='turn_complete'){log('Turn completed');}};socket.onclose=()=>{if(ws===socket)stop();};socket.onerror=()=>log('WebSocket error');const canvas=document.createElement('canvas');frameTimer=setInterval(()=>{const v=mode==='network'?img:preview;const w=mode==='network'?v.naturalWidth:v.videoWidth,h=mode==='network'?v.naturalHeight:v.videoHeight;if(!ready||!w||!h)return;canvas.width=Math.min(1024,w);canvas.height=Math.round(h*canvas.width/w);canvas.getContext('2d').drawImage(v,0,0,canvas.width,canvas.height);send('video',canvas.toDataURL('image/jpeg',0.8).split(',')[1]);},1000);}catch(e){if(token===generation){log(e.message);await stop();}}}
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
        $('task').value=file.name+'\n\n'+result.instructions;if(result.reference){showReference(result.reference,1);$('task').value+='\nReference ID: '+result.reference.id;}
        $('sources').replaceChildren();
        $('taskStatus').textContent='document_analysis';
        $('documentStatus').textContent='Analysis ready. Review it, then click Apply task context.';
        log('Reference document analysed: '+file.name);
    }catch(e){$('documentStatus').textContent=e.message;}
    finally{$('analyseDocument').disabled=false;}
};

let selectedReference;
async function refreshLibrary(){const r=await fetch('/api/references');const items=await r.json();$('library').replaceChildren(new Option('Choose reference',''));for(const item of items){const o=new Option(item.name,item.id);o.dataset.meta=JSON.stringify(item);$('library').add(o);}if(selectedReference)$('library').value=selectedReference.id;}
function showReference(ref,page){selectedReference=ref;$('pageNumber').max=ref.pages;$('pageNumber').value=page;$('documentPreview').style.display='block';$('documentPreview').src='/api/references/'+ref.id+'/'+page;refreshLibrary().catch(e=>log(e.message));}
$('loadReference').onclick=()=>{const o=$('library').selectedOptions[0];if(o?.dataset.meta){const ref=JSON.parse(o.dataset.meta);showReference(ref,1);$('task').value='Reference: '+ref.name+'\nReference ID: '+ref.id+'\nConsult reference pages as needed.';}};
$('viewPage').onclick=()=>{if(selectedReference)showReference(selectedReference,Math.max(1,Math.min(selectedReference.pages,Number($('pageNumber').value)||1)));};
refreshLibrary().catch(e=>log(e.message));

$('videoSource').onchange=()=>{$('fileRow').hidden=$('videoSource').value!=='file';};
