import {useEffect, useRef} from 'react';

// A short, irregular "signal interruption" rather than constant flicker.
// Mounted only on the public experience; never modifies ticket/check-in surfaces.
const PULSE_MS = 760;
const between = (min:number,max:number) => min + Math.random()*(max-min);

export function SignalGlitch({enabled}:{enabled:boolean}) {
  const overlay=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const el=overlay.current;
    const shell=el?.parentElement;
    if(!el || !shell || !enabled) return;
    const reduced=window.matchMedia('(prefers-reduced-motion: reduce)');
    let next=0, end=0;
    const clear=()=> {
      window.clearTimeout(next);
      window.clearTimeout(end);
      delete shell.dataset.signalGlitch;
    };
    const schedule=(delay:number)=> {
      window.clearTimeout(next);
      if(reduced.matches || document.hidden) return;
      next=window.setTimeout(pulse,delay);
    };
    function pulse(){
      if(reduced.matches || document.hidden) return;
      // Shift the bands a little every time, so the distortion feels organic.
      el!.style.setProperty('--tear-one',between(17,34).toFixed(2)+'%');
      el!.style.setProperty('--tear-two',between(44,64).toFixed(2)+'%');
      el!.style.setProperty('--tear-three',between(73,88).toFixed(2)+'%');
      el!.style.setProperty('--tear-direction',Math.random()>.5?'1':'-1');
      shell!.dataset.signalGlitch='active';
      end=window.setTimeout(()=>{
        delete shell!.dataset.signalGlitch;
        schedule(between(8500,13500));
      },PULSE_MS);
    }
    const reset=()=>{clear();schedule(between(5000,7500))};
    reduced.addEventListener('change',reset);
    document.addEventListener('visibilitychange',reset);
    schedule(between(4400,6400));
    return ()=>{
      clear();
      reduced.removeEventListener('change',reset);
      document.removeEventListener('visibilitychange',reset);
    };
  },[enabled]);
  return <div className="signal-glitch" aria-hidden="true" ref={overlay}>
    <span className="signal-grain"/>
    <span className="signal-tear signal-tear-one"/>
    <span className="signal-tear signal-tear-two"/>
    <span className="signal-tear signal-tear-three"/>
  </div>;
}
