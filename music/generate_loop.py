"""Original temporary synth/rhythm loop. No samples or existing composition used."""
import math, wave
import numpy as np
from pathlib import Path
sr=44100; tempo=120; beats=32; beat=60/tempo; duration=beats*beat; n=int(sr*duration)
t=np.arange(n)/sr; left=np.zeros(n); right=np.zeros(n); rng=np.random.default_rng(20261218)
def mix(sig,pos,pan=0):
    idx=(np.arange(len(sig))+int(pos*sr))%n
    np.add.at(left,idx,sig*np.sqrt((1-pan)/2));np.add.at(right,idx,sig*np.sqrt((1+pan)/2))
# soft underwater pad, layered original notes and periodic modulation
for f,amp,pan in [(55,.095,-.05),(82.5,.038,.65),(130.81,.028,-.7),(164.81,.025,.5),(196,.018,-.3)]:
    cycles=round(f*duration)
    phase=2*np.pi*cycles*t/duration
    pad=(np.sin(phase+0.3*np.sin(2*np.pi*2*t/duration))+0.23*np.sin(phase*2+0.5*np.sin(2*np.pi*3*t/duration)))*amp*(.76+.24*np.sin(2*np.pi*4*t/duration))
    mix(pad,0,pan)
for b in range(beats):
    # muted low kick
    k=np.arange(int(.31*sr))/sr
    kick=.30*np.sin(2*np.pi*(49*k+9*(1-np.exp(-k*35))/35))*np.exp(-k*13)*(1-np.exp(-k*300))
    mix(kick,b*beat)
    # shuffled soft filtered percussion
    for off,vol,pan in [(.5,.025,.35),(.75,.012,-.35)]:
        h=np.arange(int(.065*sr))/sr;noise=rng.normal(0,1,len(h));high=np.diff(noise,prepend=0)
        mix(high*np.exp(-h*68)*vol*(1-np.exp(-h*350)),(b+off)*beat,pan)
    if b%2==0:
        d=np.arange(int(.6*sr))/sr
        notes=[110,110,130.81,98,110,146.83,130.81,98]
        f=notes[(b//2)%len(notes)]
        synth=.061*(np.sin(2*np.pi*f*d)+.24*np.sin(2*np.pi*f*2*d))*np.exp(-d*5)*(1-np.exp(-d*45))
        mix(synth,(b+.75)*beat,-.25)
        mix(synth*.27,(b+1.5)*beat,.55)
out=np.stack([left,right],axis=1);out=np.tanh(out*1.4);out*=.85/ max(.85,np.max(np.abs(out)))
with wave.open('/tmp/ecstasy-original-loop.wav','wb') as w:
    w.setnchannels(2);w.setsampwidth(2);w.setframerate(sr);w.writeframes((out*32767).astype('<i2').tobytes())
