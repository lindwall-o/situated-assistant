// Local research capture. MediaRecorder uses the browser's media clock.
let research=null;
function researchEvent(type, fields={}){if(research){const r=research; enqueue(r,"events.jsonl",new Blob([JSON.stringify({ms:performance.now()-r.zero,type,...fields})+"\n"]));}}
async function startResearch(){
 if(research||!ready||!ctx||!stream)return;
 const r={zero:performance.now(),wall:new Date().toISOString(),events:[],recorders:[],frames:[],canvas:document.createElement('canvas'),meta:{id:$('researchId').value,condition:$('researchCondition').value,notes:$('researchNotes').value,prompt:$('prompt').value,task:$('task').value,model:'gemini-4-live',proactive:$('proactive').checked,source:$('videoSource').value}};
 $("recordStart").disabled=true;
 try{
 const res=await fetch("/api/research/start",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...r.meta,started:r.wall})});if(!res.ok)throw Error(await res.text());r.key=(await res.json()).id;r.queue=Promise.resolve();r.seq={};r.pending=0;if(!ready)throw Error("Session closed");r.zero=performance.now();research=r;
 const v=r.meta.source==='network'?$('networkPreview'):$('preview');
 r.canvas.width=v.videoWidth||v.naturalWidth||1024;r.canvas.height=v.videoHeight||v.naturalHeight||768;
 const draw=()=>{try{r.canvas.getContext('2d').drawImage(v,0,0,r.canvas.width,r.canvas.height);}catch{}};draw();r.timer=setInterval(draw,1000/25);
 r.video=r.canvas.captureStream(25);
 r.mic=ctx.createMediaStreamDestination();source.connect(r.mic);
 r.mix=ctx.createMediaStreamDestination();source.connect(r.mix);researchBus.connect(r.mix);
 const add=(name,media)=>{const rec=new MediaRecorder(media);const done=new Promise(resolve=>{rec.onstop=resolve;});rec.ondataavailable=e=>{if(e.data.size)enqueue(r,name+(rec.mimeType.includes('mp4')?'.mp4':'.webm'),e.data);};r.recorders.push({name,rec,done});rec.start(1000);researchEvent('recorder_start',{name,mime:rec.mimeType});};
 add('camera',r.video);add('participant',r.mic.stream);add('gemini',researchOutput.stream);add('interaction',new MediaStream([...r.video.getVideoTracks(),...r.mix.stream.getAudioTracks()]));
 $('recordStart').disabled=true;$('recordStop').disabled=false;$('recordStatus').textContent='Recording locally';
 }catch(e){log('Recording error: '+e.message);if(research)stopResearch();else $('recordStart').disabled=!ready;}
}
function enqueue(r,name,blob){
 if(r.error)return; const seq=r.seq[name]||0;r.seq[name]=seq+1;r.pending+=blob.size;
 if(r.pending>64*1024*1024){r.error='Upload backlog exceeded 64 MB';$('recordStatus').textContent=r.error;return;}
 r.queue=r.queue.then(async()=>{if(r.error)return;const res=await fetch('/api/research/'+r.key+'/chunk/'+name+'/'+seq,{method:'POST',body:blob,signal:AbortSignal.timeout(30000)});if(!res.ok)throw Error(await res.text());}).catch(e=>{r.error=e.message;$('recordStatus').textContent='Recording incomplete: '+e.message;}).finally(()=>{r.pending-=blob.size;});
}
async function stopResearch(){const r=research;if(!r)return;researchEvent('recording_stop');research=null;clearInterval(r.timer);for(const x of r.recorders)if(x.rec.state!=='inactive')x.rec.stop();try{source?.disconnect(r.mic);source?.disconnect(r.mix);researchBus?.disconnect(r.mix);}catch{} $('recordStop').disabled=true;$('recordStart').disabled=true;$('recordStatus').textContent='Saving…';try{await Promise.all(r.recorders.map(x=>x.done));r.video?.getTracks().forEach(t=>t.stop());await r.queue;if(r.error)throw Error(r.error);const res=await fetch('/api/research/'+r.key+'/finish',{method:'POST'});if(!res.ok)throw Error(await res.text());$('recordStatus').textContent='Saved: '+(await res.json()).directory;}catch(e){$('recordStatus').textContent='Incomplete recording retained: '+e.message;}finally{$('recordStart').disabled=!ready;}}
function recordFrame(data){if(!research)return;const r=research;const name=String(r.frameCount||0).padStart(6,'0')+'.jpg';r.frameCount=(r.frameCount||0)+1;enqueue(r,name,new Blob([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],{type:'image/jpeg'}));researchEvent('frame_sent',{file:name});}
$('recordStart').onclick=startResearch;$('recordStop').onclick=stopResearch;
window.addEventListener('beforeunload',e=>{if(research){e.preventDefault();e.returnValue='';}});
