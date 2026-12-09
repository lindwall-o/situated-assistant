class Capture extends AudioWorkletProcessor {
  constructor(){super();this.sum=0;this.count=0;this.phase=0;this.buf=[];}
  process(inputs){const x=inputs[0]?.[0];if(!x)return true;for(const v of x){this.sum+=v;this.count++;this.phase+=16000;if(this.phase>=sampleRate){this.phase-=sampleRate;const n=Math.max(-1,Math.min(1,this.sum/this.count));this.buf.push(n<0?n*32768:n*32767);this.sum=0;this.count=0;if(this.buf.length===320){const pcm=new Int16Array(this.buf);this.port.postMessage(pcm.buffer,[pcm.buffer]);this.buf=[];}}}return true;}
}
registerProcessor('capture',Capture);
