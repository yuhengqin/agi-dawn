import {useId,useLayoutEffect,useRef,type ReactNode,type RefObject} from 'react';
import {IconClose} from '../../../apps/web/app/components/icons.tsx';
import {ToastTarget} from '../../../apps/web/app/components/ui/Toast.tsx';

export default function PassageDialog({title,onClose,onSave,returnTo,children}:{title:string;onClose:()=>void;onSave?:()=>void;returnTo:RefObject<HTMLElement|null>;children:ReactNode}){
  const dialog=useRef<HTMLDialogElement>(null),backdropDown=useRef(false),id=useId();
  useLayoutEffect(()=>{
    const element=dialog.current!,opener=document.activeElement;
    element.showModal();
    element.querySelector<HTMLElement>('[data-initial-focus]')?.focus({preventScroll:true});
    return ()=>{
      element.close();
      const target=opener instanceof HTMLElement&&opener!==document.body&&opener.isConnected?opener:returnTo.current;
      target?.focus({preventScroll:true});
    };
  },[returnTo]);
  const outside=(event:{target:EventTarget|null;currentTarget:HTMLDialogElement;clientX:number;clientY:number})=>{
    if(event.target!==event.currentTarget)return false;
    const r=event.currentTarget.getBoundingClientRect();
    return event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom;
  };
  return <dialog ref={dialog} aria-labelledby={id} aria-modal="true" className="passage-dialog"
    onKeyDown={event=>{
      if(onSave&&(event.ctrlKey||event.metaKey)&&!event.altKey&&!event.shiftKey&&event.key.toLowerCase()==='s'){
        event.preventDefault();
        if(!event.nativeEvent.isComposing&&!event.repeat)onSave();
      }
    }}
    onCancel={event=>{event.preventDefault();onClose();}}
    onPointerDown={event=>{backdropDown.current=outside(event);}}
    onClick={event=>{
      const wasBackdrop=backdropDown.current;
      backdropDown.current=false;
      if(wasBackdrop&&outside(event))onClose();
    }}>
    <ToastTarget/>
    <header><h2 id={id}>{title}</h2><button type="button" className="passage-close" aria-label="关闭" onClick={onClose}><IconClose/></button></header>
    {children}
  </dialog>;
}
