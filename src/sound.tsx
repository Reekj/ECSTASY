import {useCallback,useEffect,useRef,useState} from 'react';
export function Sound({loading}:{loading:boolean}){
  const ref=useRef<HTMLAudioElement>(null),intent=useRef(true),[playing,setPlaying]=useState(false),[blocked,setBlocked]=useState(false);
  const play=useCallback(async()=>{if(!ref.current||!intent.current)return;try{ref.current.volume=.42;await ref.current.play();setPlaying(true);setBlocked(false)}catch{setBlocked(true);setPlaying(false)}},[]);
  useEffect(()=>{void play();const unlock=()=>{if(intent.current&&ref.current?.paused)void play()};window.addEventListener('pointerdown',unlock);window.addEventListener('keydown',unlock);return()=>{window.removeEventListener('pointerdown',unlock);window.removeEventListener('keydown',unlock);ref.current?.pause()}},[play]);
  const toggle=(e:React.MouseEvent)=>{e.stopPropagation();if(playing){intent.current=false;ref.current?.pause();setPlaying(false)}else{intent.current=true;void play()}};
  return <><audio ref={ref} src="/assets/birthday-groove.mp3" preload="auto" loop autoPlay onPlay={()=>setPlaying(true)} onPause={()=>setPlaying(false)} onError={()=>setBlocked(true)}/><button className={'sound-toggle '+(loading?'sound-loader':'')} type="button" aria-pressed={playing} onClick={toggle} onPointerDown={e=>e.stopPropagation()} aria-label={playing?'Mute music':'Enable music'}><span className={'sound-wave '+(playing?'on':'')} aria-hidden="true"><i/><i/><i/><i/></span>{playing?'SOUND ON':blocked?'ENABLE SOUND':'SOUND OFF'}</button></>
}
