import { measureTone, windowSizeForFrequency } from './responseDsp';
export interface CrosstalkReading {
  frequencyHz: number; drivenDbFS: number; leakageDbFS: number;
  crosstalkDb: number; floorDb: number; resolved: boolean;
  integrationSeconds?: number; blocks?: number;
}
export interface CrosstalkBlock {
  real: number; imag: number; drivenAmplitude: number; noiseRatio: number; seconds: number;
}
const db = (amplitude: number) => 20 * Math.log10(Math.max(1e-15, amplitude));
export const crosstalkWindowSize = (hz: number, rate: number, integrationSeconds = 2) =>
  Math.max(integrationSeconds >= 8 ? 65536 : integrationSeconds >= 2 ? 32768 : 16384, windowSizeForFrequency(hz, rate));

/** Hann-weighted sine/cosine/DC least squares, preserving sinusoid amplitude. */
function weightedTone(samples: Float32Array, rate: number, hz: number) {
  const n = samples.length, angle = 2 * Math.PI * hz / rate;
  const stepC = Math.cos(angle), stepS = Math.sin(angle);
  let c=1,s=0,wSum=0,w2Sum=0,xc=0,xs=0,xSum=0,xx=0,cc=0,ss=0,cs=0,cSum=0,sSum=0;
  for(let i=0;i<n;i++) {
    const w=.5-.5*Math.cos(2*Math.PI*i/(n-1)), x=samples[i];
    wSum+=w;w2Sum+=w*w;xSum+=w*x;xx+=w*x*x;xc+=w*x*c;xs+=w*x*s;
    cc+=w*c*c;ss+=w*s*s;cs+=w*c*s;cSum+=w*c;sSum+=w*s;
    const next=c*stepC-s*stepS;s=s*stepC+c*stepS;c=next;
  }
  cc-=cSum*cSum/wSum;ss-=sSum*sSum/wSum;cs-=cSum*sSum/wSum;
  xc-=xSum*cSum/wSum;xs-=xSum*sSum/wSum;
  const determinant=cc*ss-cs*cs;
  const real=(xc*ss-xs*cs)/determinant, imag=(xs*cc-xc*cs)/determinant;
  const residual=Math.max(0,(xx-xSum*xSum/wSum-real*xc-imag*xs)/wSum);
  return { real, imag, amplitude: Math.hypot(real,imag),
    noiseAmplitude: Math.sqrt(4*residual*w2Sum/(wSum*wSum)) };
}

/** Divide simultaneous complex fits before averaging to remove clock/capture phase. */
export function measureCrosstalkBlock(driven: Float32Array, quiet: Float32Array, rate: number, expected: number): CrosstalkBlock {
  if(driven.length!==quiet.length || quiet.some(x=>!Number.isFinite(x)||Math.abs(x)>=.9999)) throw new Error('Invalid or clipped stereo capture');
  const tone=measureTone(driven,rate,expected);
  if(!tone.valid) throw new Error(tone.reason);
  const main=weightedTone(driven,rate,tone.frequencyHz), leak=weightedTone(quiet,rate,tone.frequencyHz);
  const power=main.amplitude**2;
  return { real:(leak.real*main.real+leak.imag*main.imag)/power,
    imag:(leak.imag*main.real-leak.real*main.imag)/power, drivenAmplitude:main.amplitude,
    noiseRatio:Math.max(1e-10,leak.noiseAmplitude)/main.amplitude, seconds:driven.length/rate };
}

/** Vector averaging avoids positive noise-magnitude bias. Scatter includes varying
 * interference; a residual-based term guards against coincidentally low scatter.
 * Six times the larger standard-error estimate is an engineering threshold,
 * not a calibrated confidence bound or a DAC-only separation limit. */
export function summarizeCrosstalk(blocks: readonly CrosstalkBlock[], frequencyHz: number): CrosstalkReading {
  if(!blocks.length) throw new Error('No crosstalk captures');
  const n=blocks.length;
  const real=blocks.reduce((sum,b)=>sum+b.real,0)/n, imag=blocks.reduce((sum,b)=>sum+b.imag,0)/n;
  const magnitude=Math.hypot(real,imag);
  // Adjacent captures have opposite stimulus polarity. First cancel stable
  // uncorrelated pickup within each pair, then estimate repeatability across pairs.
  const pairs: { real: number; imag: number }[] = [];
  for(let i=0;i+1<n;i+=2) pairs.push({real:(blocks[i].real+blocks[i+1].real)/2,imag:(blocks[i].imag+blocks[i+1].imag)/2});
  const ensemble = n>=4 && n%2===0 ? pairs : blocks;
  const count=ensemble.length;
  const scatter=count>1 ? Math.sqrt(ensemble.reduce((sum,b)=>sum+(b.real-real)**2+(b.imag-imag)**2,0)/(count*(count-1))) : 0;
  const residual=Math.sqrt(blocks.reduce((sum,b)=>sum+b.noiseRatio**2,0))/n;
  const threshold=6*Math.max(scatter,residual);
  const drivenDbFS=db(blocks.reduce((sum,b)=>sum+b.drivenAmplitude,0)/n);
  return {frequencyHz,drivenDbFS,leakageDbFS:drivenDbFS+db(magnitude),crosstalkDb:db(magnitude),
    floorDb:db(threshold),resolved:magnitude>threshold,integrationSeconds:blocks.reduce((sum,b)=>sum+b.seconds,0),blocks:n};
}

/** Single-block convenience; live measurement uses repeated captures. */
export function measureCrosstalk(driven: Float32Array, quiet: Float32Array, rate: number, expected: number): CrosstalkReading {
  return summarizeCrosstalk([measureCrosstalkBlock(driven,quiet,rate,expected)],expected);
}
