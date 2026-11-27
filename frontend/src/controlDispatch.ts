export type Action='patch'|'output'|'start'|'stop'|'response'|'separation'|'distortion';
export interface Intent {id:number;target:string;action:Action;payload?:unknown}
export function mergePatch<T extends {generator?:object}>(base:T,patch:T):T{
 return {...base,...patch,...(patch.generator?{generator:{...base.generator,...patch.generator}}:{})};
}
/** Send the first edit immediately; retain only the latest unsent slider values.
 * Stop bypasses in-flight commands. Intent snapshots drive pending UI, not audio. */
export class ControlDispatch {
 private sequence=0;
 private epoch=0;
 private active:Intent|null=null;
 private queue:Intent[]=[];
 private stops:Intent[]=[];
 private superseded=new Set<number>();
 constructor(private send:(intent:Intent)=>Promise<void>,private changed:(intents:Intent[])=>void,
  private failed:(error:unknown,intent:Intent)=>void){}
 private emit(){this.changed([...(this.active&&!this.superseded.has(this.active.id)?[this.active]:[]),...this.queue,...this.stops].sort((a,b)=>a.id-b.id));}
 enqueue(target:string,action:Action,payload?:unknown){
  if(action==='stop'){
   this.queue=this.queue.filter(i=>i.target!==target);
   if(this.active?.target===target)this.superseded.add(this.active.id);
   if(this.stops.some(i=>i.target===target)){this.emit();return;}
   const intent={id:++this.sequence,target,action,payload};this.stops.push(intent);this.emit();void this.execute(intent,true);return;
  }
  const last=this.queue.at(-1);
  if(action==='patch'&&last?.action==='patch'&&last.target===target){
   last.payload=mergePatch(last.payload as object,payload as object);this.emit();return;
  }
  this.queue.push({id:++this.sequence,target,action,payload});this.emit();this.pump();
 }
 private pump(){if(this.active||this.stops.length)return;this.active=this.queue.shift()??null;if(this.active){this.emit();void this.execute(this.active,false);}}
 private async execute(intent:Intent,stop:boolean){
  const epoch=this.epoch;
  try{await this.send(intent);}catch(error){if(epoch===this.epoch&&!this.superseded.has(intent.id))this.failed(error,intent);}
  finally{if(epoch===this.epoch){this.superseded.delete(intent.id);if(stop)this.stops=this.stops.filter(i=>i!==intent);else this.active=null;this.emit();this.pump();}}
 }
 discardQueued(){this.queue=[];this.emit();}
 reset(){this.epoch++;this.queue=[];this.stops=[];this.active=null;this.superseded.clear();this.emit();}
}
