/** A readable label only. Audio capability decisions never use the UA. */
export function defaultDeviceName(ua:string):string{
 const browser=/Edg(?:A|iOS)?\//.test(ua)?'Edge':/Firefox\/|FxiOS\//.test(ua)?'Firefox':/OPR\//.test(ua)?'Opera':/Chrome\/|CriOS\//.test(ua)?'Chrome':/Safari\//.test(ua)?'Safari':'Browser';
 const platform=/Android/.test(ua)?'Android':/iPhone|iPod/.test(ua)?'iPhone':/iPad/.test(ua)?'iPad':/Windows/.test(ua)?'Windows':/Macintosh|Mac OS X/.test(ua)?'Mac':/Linux/.test(ua)?'Linux':'device';
 return `${browser} · ${platform}`;
}
export function playbackDeviceLabel(device:{name:string;id:string}){return `${device.name} · ${device.id.slice(-4)}`;}

/** Stable across unordered snapshots and unrelated state publications. */
export function orderedPlaybackDevices<T extends {id:string;name:string;online:boolean}>(devices:readonly T[],selfId:string):T[]{
 return [...devices].sort((a,b)=>{
  if(a.id===selfId||b.id===selfId)return a.id===b.id?0:a.id===selfId?-1:1;
  if(a.online!==b.online)return a.online?-1:1;
  const left=a.name.toLowerCase(),right=b.name.toLowerCase();
  return left<right?-1:left>right?1:a.id<b.id?-1:a.id>b.id?1:0;
 });
}
