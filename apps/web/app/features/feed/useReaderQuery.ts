import {createContext,createElement,useContext,useMemo,useState,type ReactNode} from 'react';
import {useLocation,useNavigation} from 'react-router';

type SearchDraft={key:string;value:string};
const DraftContext=createContext<SearchDraft|null>(null);
const EditContext=createContext<(draft:SearchDraft|null)=>void>(()=>{});

export function ReaderQueryProvider({children}:{children:ReactNode}){
  const [draft,setDraft]=useState<SearchDraft|null>(null);
  return createElement(EditContext.Provider,{value:setDraft},createElement(DraftContext.Provider,{value:draft},children));
}
export const useEditReaderQuery=()=>useContext(EditContext);

/** Compose the next action with the latest requested filters, not the still-visible results. */
export function useReaderQuery(query:Record<string,string>){
  const {location}=useNavigation(),current=useLocation(),draft=useContext(DraftContext);
  return useMemo(()=>{
    const target=location?.pathname==='/'?Object.fromEntries(new URLSearchParams(location.search)):query;
    if(!draft||current.pathname!=='/'||draft.key!==(location?.key??current.key))return target;
    const next={...target};
    if(draft.value)next.q=draft.value;else delete next.q;
    return next;
  },[location,current,query,draft]);
}
