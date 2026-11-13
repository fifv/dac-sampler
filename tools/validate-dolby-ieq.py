"""Offline synthetic test of recovered IEQ math against installed native routines.

Loads the installed DSP library in this test process and invokes only identified
numeric routines with allocated arrays. No audio endpoints, COM audio objects,
settings, playback, patching, or injection. Not a replacement audio processor.
"""
import ctypes as C
import hashlib, json, math, random, struct
from pathlib import Path

PATH=Path('C:/Windows/System32/DriverStore/FileRepository/dax3_swc_aposvc.inf_amd64_53c4ecf8d0cb8069/DolbyAPOv251.dll')
assert hashlib.sha256(PATH.read_bytes()).hexdigest()=='f50b2e724a9001b058e51d3f0b0689ab3bedde6ee961768c8ac24aac492d5d5c'
lib=C.CDLL(str(PATH));base=lib._handle
F=C.c_float;P=C.c_void_p;U=C.c_uint;I=C.c_int
PF=C.POINTER(F)
def func(rva, result, *args):return C.CFUNCTYPE(result,*args)(base+rva)
def f(x):return F(x).value
def table(rva,n):return list((F*n).from_address(base+rva))
keep=[]
def array(values):
    raw=C.create_string_buffer(4*len(values)+31);keep.append(raw)
    arr=(F*len(values)).from_address((C.addressof(raw)+31)&~31)
    arr[:]=values;return arr
def ptrs(values):
    a=(P*len(values))(*values);keep.append(a);return a
class Spectrum(C.Structure):_fields_=[('bands',P),('sum',F),('exponent',I)]
class Outputs(C.Structure):_fields_=[('gains',P),('spectra',P)]
weights=table(0x129bc0,20)
rise=table(0x11ab20,20);slow=table(0x11aac0,20)
fall=table(0x127598,1)[0]
spatial=table(0x127b98,5);norm=table(0x11ab80,20)
native_log=func(0x257f0,F,F)
native_exp=func(0xda30,F,F,F)
native_floor=func(0x25850,I,P,P,P,U)
native_target=func(0x11a60,P,P,U,P)
native_kernel=func(0x2e6d0,None,P,P,P,P,P,F,U,U,I,F,F,F,F,I,I,P,P)
native_transition=func(0x2db30,None,P,P,P,U,I,F,P)

def exp2_approx(x):
    n=math.floor(x);t=x-n
    return math.ldexp(1+.686279296875*t+.25482177734375*t*t+.05889892578125*t*t*t,n)
def log2_approx(x):
    m,e=math.frexp(x)
    return (-4/3*m+4)*m+e-8/3
def regularize(x):
    cube=sum(v**3 for v in x);square=sum(v*v*w for v,w in zip(x,weights))
    r=cube/square if cube>0 and square>0 else 0
    z=[max(v/4,w*r/8) for v,w in zip(x,weights)]
    return z,sum(z)/16
balanced=[157,167,218,218,203,188,192,192,205,213,218,209,193,159,134,97,71,22,-90,-283]
target_raw=array([f(t*f(1/2080)) for t in balanced])
target_mem=C.create_string_buffer(256)
target=Spectrum.from_address(native_target(target_raw,20,target_mem))
target_native=list((F*20).from_address(target.bands))
target_linear=[exp2_approx(x*13)/8 for x in target_raw]
tz,ts=regularize(target_linear);target_python=[v/(16*ts) for v in tz]

rng=random.Random(1808)
errors={'log2_max_absolute':0,'exp2_max_relative':0,'regularizer_max_relative':0,
        'target_max_absolute':max(abs(a-b) for a,b in zip(target_native,target_python)),
        'kernel_history_max_relative':0,'kernel_correction_max_absolute':0,'kernel_output_max_absolute':0}
for _ in range(100):
    x=2**rng.uniform(-30,10)
    errors['log2_max_absolute']=max(errors['log2_max_absolute'],abs(native_log(x)-log2_approx(f(x))))
    x=f(rng.uniform(-20,5))
    errors['exp2_max_relative']=max(errors['exp2_max_relative'],abs(native_exp(x,1)-exp2_approx(x))/exp2_approx(x))
    values=[2**rng.uniform(-20,0) for _ in range(20)]
    a=array(values);z=array([0]*20);s=F()
    assert native_floor(z,C.byref(s),a,20)==0
    expected,total=regularize(list(a))
    errors['regularizer_max_relative']=max(errors['regularizer_max_relative'],*(abs(p-q)/max(abs(q),1e-30) for p,q in zip(list(z)+[s.value],expected+[total])))

tracked=array([0]*20);correction=array([0]*20)
state=ptrs([C.addressof(tracked),C.addressof(correction)])
out=array([0]*20);gain_ptrs=ptrs([C.addressof(out)])
source=array([0]*20);source_spectrum=Spectrum(C.addressof(source),0,0)
floorlog=array([-2]*20);floor_spectrum=Spectrum(C.addressof(floorlog),0,0)
outputs=Outputs(C.addressof(gain_ptrs),C.addressof(source_spectrum))
tracked_py=[0.]*20;correction_py=[0.]*20
c0=.09417834877967834;cmin=-.3436424434185028;cmax=.1661718487739563
exp_scale=93.12004852294922;gain_scale=.04295530542731285/4
def observation(log,gain=0):return exp2_approx((min(cmax,max(cmin,log/4-c0+gain))-cmax)*exp_scale)
for step in range(600):
    for i in range(20):
        source[i]=-.3+.12*math.sin(i*.3+step//80)
        out[i]=0
    reset=step in (0,430);changed=step==310
    g=f(.97 if step<300 else .999);m=f(.7);k=f(1);strength=f(.5)
    if reset:tracked_py=[0.]*20;correction_py=[0.]*20
    rising=[]
    for i in range(20):
        x=observation(source[i]);low=observation(floorlog[i])
        p=tracked_py[i];up=x>=p;rising.append(up)
        tracked_py[i]=(p*rise[i]+x*(1-rise[i])) if up else (low if p<low else max(low,p*fall+x*(1-fall)))
    n,s=regularize(tracked_py)
    for i in range(20):
        desired=log2_approx(16*target_native[i]*s/n[i])*gain_scale*k
        old=correction_py[i]
        if reset or changed:alpha=0
        elif old>desired and rising[i]:alpha=0
        elif desired>old and not rising[i]:alpha=(slow[i]*m+1-m)*g
        else:alpha=g
        correction_py[i]=old*alpha+desired*(1-alpha)
    result=[]
    for i in range(20):
        y=sum(spatial[abs(j-i)]*correction_py[j] for j in range(max(0,i-4),min(20,i+5)))
        result.append((max(-1,y*norm[i])+.0015492858365178108)*strength)
    native_kernel(state,base+0x127588,base+0x1275a0,C.byref(target),C.byref(floor_spectrum),0,20,0,1,strength,g,m,k,reset,changed,C.byref(outputs),None)
    errors['kernel_history_max_relative']=max(errors['kernel_history_max_relative'],*(abs(a-b)/max(abs(b),1e-30) for a,b in zip(tracked,tracked_py)))
    errors['kernel_correction_max_absolute']=max(errors['kernel_correction_max_absolute'],*(abs(a-b) for a,b in zip(correction,correction_py)))
    errors['kernel_output_max_absolute']=max(errors['kernel_output_max_absolute'],*(abs(a-b) for a,b in zip(out,result)))

# Verify the global timing recurrence independently of the main kernel.
class TransitionState(C.Structure):
    _fields_=[('previous',P),('older',P),('quiet_count',I),('pending_reset',I),('g',F)]
class TransitionOutput(C.Structure):
    _fields_=[('reset',I),('resumed',I),('g',F)]
previous=array([-1]*20);older=array([-1]*20);signal=array([0]*20)
transition=TransitionState(C.addressof(previous),C.addressof(older),47,1,.01)
transition_out=TransitionOutput();g_expected=f(.01);ramp_error=0
for step in range(400):
    native_transition(C.byref(transition),base+0x127b40,signal,20,step==0,0,C.byref(transition_out))
    if step==0:g_expected=f(.01)
    else:g_expected=.9853216409683228*g_expected+(1-.9853216409683228)
    ramp_error=max(ramp_error,abs(transition_out.g-g_expected))
assert ramp_error<5e-6
# A gradual move below the activity threshold avoids the separate abrupt-drop detector.
quiet_reset=[]
for step in range(160):
    value=-.006*(step+1) if step<150 else -.9
    signal[:]=[value]*20
    native_transition(C.byref(transition),base+0x127b40,signal,20,0,0,C.byref(transition_out))
    if transition_out.reset:quiet_reset.append({'step':step,'quiet_count':transition.quiet_count})
assert quiet_reset and all(x['quiet_count']==47 for x in quiet_reset)
errors['global_ramp_max_absolute']=ramp_error

dt=256/48000
def half_time(coefficient):return math.log(.5)/math.log(coefficient)*dt
frequencies=[47,141,234,328,469,656,844,1031,1313,1688,2250,3000,3750,4688,5813,7125,9000,11250,13875,19688]
report={'binary':str(PATH),'sha256':hashlib.sha256(PATH.read_bytes()).hexdigest(),
 'synthetic_kernel_updates':600,'math_cases':100,'errors':errors,
 'scope':'Isolated numeric kernel and transition controller. Upstream audio analysis and spectral-change modulation are not executed.',
 'transition_validation':{'active_updates':400,'quiet_reset_events':quiet_reset},
 'target_normalized':target_native,'timing_48k':{'rise':rise,'fall':fall,'slow_correction':slow,
 'block_samples':256,'update_seconds':dt,'input_fall_half_seconds':half_time(fall),
 'rows':[{'hz':hz,'input_rise_half_ms':half_time(a)*1000,'slow_correction_half_s':half_time(b)} for hz,a,b in zip(frequencies,rise,slow)],
 'global_ramp_coefficient':.9853216409683228,'global_ramp_half_seconds':half_time(.9853216409683228),
 'silence_threshold_updates':47,'silence_threshold_seconds':47*dt,
 'caveat':'Equivalent half-times of individual recurrences. Slow correction assumes g=1 and m=1; not total settling times.'},
 'weights':weights,'frequency_smoothing':spatial,'frequency_normalization':norm}
dest=Path('docs/measurements/2026-11-10-dolby-ieq-validation.json')
dest.write_text(json.dumps(report,indent=2)+'\n')
print(json.dumps(errors,indent=2))
assert errors['log2_max_absolute']<1e-5
assert errors['exp2_max_relative']<1e-5
assert errors['regularizer_max_relative']<1e-5
assert errors['target_max_absolute']<1e-6
assert errors['kernel_history_max_relative']<1e-4
assert errors['kernel_correction_max_absolute']<1e-5
assert errors['kernel_output_max_absolute']<1e-5
print('PASS: recovered numeric kernel agrees with native synthetic execution.')
