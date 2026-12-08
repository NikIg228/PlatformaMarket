"use client";
import {useEffect,useRef,useState} from 'react';
export function usePurchaseSticky(){
  const ref=useRef<HTMLElement>(null);
  const [fits,setFits]=useState(false);
  useEffect(()=>{
    const element=ref.current;
    if(!element)return;
    const measure=()=>setFits(element.getBoundingClientRect().height+120<window.innerHeight);
    const observer=new ResizeObserver(measure);observer.observe(element);
    window.addEventListener('resize',measure);measure();
    return()=>{observer.disconnect();window.removeEventListener('resize',measure);};
  },[]);
  return {ref,fits};
}
