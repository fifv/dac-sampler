const blockedMessage='Browser blocked audio playback. Tap Enable remote playback on the playback device, then retry.';
const listeners=new Set<(blocked:boolean)=>void>();
export function subscribePlaybackAccess(listener:(blocked:boolean)=>void){listeners.add(listener);return()=>{listeners.delete(listener);};}
function report(blocked:boolean){for(const listener of listeners)listener(blocked);}
export class PlaybackBlockedError extends Error {constructor(){super(blockedMessage);this.name='PlaybackBlockedError';}}
type ResumableContext={readonly state:string;resume:()=>Promise<void>};

/** Observe an actual resume attempt; routing/device errors never reach this helper. */
export async function resumePlayback(context:ResumableContext,timeoutMs=3000):Promise<void>{
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{
  await Promise.race([context.resume(),new Promise<never>((_,reject)=>{
   timer=setTimeout(()=>reject(context.state==='suspended'?new PlaybackBlockedError():new Error('Audio playback could not start. Check the playback device.')),timeoutMs);
  })]);
  // Intentional cancellation closes the context; the caller checks its generation.
  if(context.state==='closed')return;
  if(context.state==='suspended')throw new PlaybackBlockedError();
  if(context.state!=='running')throw new Error('Audio playback was interrupted. Check the playback device and retry.');
  report(false);
 }catch(error){
  if(context.state!=='closed'&&(error instanceof PlaybackBlockedError||(error instanceof Error&&error.name==='NotAllowedError'))){
   report(true);throw new PlaybackBlockedError();
  }
  throw error;
 }finally{clearTimeout(timer);}
}

/** Background tabs are allowed; a real audio interruption invalidates capture. */
export function watchPlayback(context:AudioContext,current:()=>boolean,interrupted:()=>void){
 context.addEventListener('statechange',()=>{if(current()&&context.state!=='running')interrupted();});
}
