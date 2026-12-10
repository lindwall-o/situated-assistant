// Local research capture. MediaRecorder uses the browser's media clock.
let research=null;
function researchEvent(type, fields={}){if(research)research.events.push({ms:performance.now()-research.zero,type,...fields});}
function startResearch(){
 if(research||!ready||!ctx||!stream)return;
 const r={zero:performance.now(),wall:new Date().toISOString(),events:[],recorders:[],frames:[],canvas:document.createElement('canvas'),meta:{id:$('researchId').value,condition:$('researchCondition').value,notes:$('researchNotes').value,prompt:$('prompt').value,task:$('task').value,model:'gemini-4-live',proactive:$('proactive').checked,source:$('videoSource').value}};
 research=r;
 try{
 const v=r.meta.source==='network'?$('networkPreview'):$('preview');
 r.canvas.width=v.videoWidth||v.naturalWidth||1024;r.canvas.height=v.videoHeight||v.naturalHeight||768;
 const draw=()=>{try{r.canvas.getContext('2d').drawImage(v,0,0,r.canvas.width,r.canvas.height);}catch{}};draw();r.timer=setInterval(draw,1000/25);
 r.video=r.canvas.captureStream(25);
 r.mic=ctx.createMediaStreamDestination();source.connect(r.mic);
 r.mix=ctx.createMediaStreamDestination();source.connect(r.mix);researchBus.connect(r.mix);
 const add=(name,media)=>{const chunks=[],rec=new MediaRecorder(media);const done=new Promise(resolve=>{rec.onstop=()=>resolve(new Blob(chunks,{type:rec.mimeType}));});rec.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};r.recorders.push({name,rec,done});rec.start(1000);researchEvent('recorder_start',{name,mime:rec.mimeType});};
 add('camera',r.video);add('participant',r.mic.stream);add('gemini',researchOutput.stream);add('interaction',new MediaStream([...r.video.getVideoTracks(),...r.mix.stream.getAudioTracks()]));
 $('recordStart').disabled=true;$('recordStop').disabled=false;$('recordStatus').textContent='Recording locally';
 }catch(e){log('Recording error: '+e.message);stopResearch();}
}
async function stopResearch(){const r=research;if(!r)return;researchEvent('recording_stop');research=null;clearInterval(r.timer);for(const x of r.recorders)if(x.rec.state!=='inactive')x.rec.stop();try{source?.disconnect(r.mic);source?.disconnect(r.mix);researchBus?.disconnect(r.mix);}catch{} $('recordStop').disabled=true;$('recordStart').disabled=true;$('recordStatus').textContent='Saving…';try{const files=await Promise.all(r.recorders.map(async x=>({name:x.name,blob:await x.done})));r.video?.getTracks().forEach(t=>t.stop());const form=new FormData();form.append('metadata',JSON.stringify({...r.meta,started:r.wall,events:r.events}));for(const f of files)form.append(f.name,f.blob,f.name+(f.blob.type.includes('mp4')?'.mp4':'.webm'));for(const f of r.frames)form.append('frames',f.blob,f.name);const res=await fetch('/api/recordings',{method:'POST',body:form});if(!res.ok)throw Error(await res.text());$('recordStatus').textContent='Saved: '+(await res.json()).directory;}catch(e){$('recordStatus').textContent='Save failed: '+e.message;for(const x of r.recorders){const b=await x.done;const a=document.createElement('a');a.href=URL.createObjectURL(b);a.download=x.name+(b.type.includes('mp4')?'.mp4':'.webm');a.click();}const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify({meta:r.meta,events:r.events})],{type:'application/json'}));a.download='events.json';a.click();}finally{$('recordStart').disabled=!ready;}}
function recordFrame(data){if(!research)return;const ms=performance.now()-research.zero;const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0));research.frames.push({name:String(research.frames.length).padStart(6,'0')+'.jpg',blob:new Blob([bytes],{type:'image/jpeg'})});researchEvent('frame_sent',{ms,file:research.frames.at(-1).name});}
$('recordStart').onclick=startResearch;$('recordStop').onclick=stopResearch;
