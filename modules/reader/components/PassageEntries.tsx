import type {ReactNode} from 'react';
import type {PassageAnnotation} from '../contracts.ts';
import './passages.css';

export default function PassageEntries({marks,bodyKey,actions}:{marks:PassageAnnotation[];bodyKey?:string;actions:(mark:PassageAnnotation)=>ReactNode}){
  const ordered=[...marks].sort((a,b)=>Number(b.bodyKey===bodyKey)-Number(a.bodyKey===bodyKey)
    ||a.bodyKey.localeCompare(b.bodyKey)||a.start-b.start||a.end-b.end);
  return <ol className="passage-entries">{ordered.map(mark=><li key={mark.id}>
    <blockquote><i data-color={mark.color} aria-hidden="true"/>{mark.quote}</blockquote>
    {mark.note.trim()&&<p className="passage-entry-note">{mark.note}</p>}
    <div className="passage-entry-actions">{bodyKey&&bodyKey!==mark.bodyKey&&<span>早前版本</span>}{actions(mark)}</div>
  </li>)}</ol>;
}
