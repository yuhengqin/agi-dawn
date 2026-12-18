import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {createPortal} from 'react-dom';
import {IconMore,IconPencil} from '../../../apps/web/app/components/icons.tsx';
import type {PassageAnnotation} from '../contracts.ts';
import {deleteLabel} from './passage-note.ts';
import {passageHash} from './passage-text.ts';
import {sortPassageMarks} from './PassageEntries.tsx';

interface Props {
  marks: PassageAnnotation[];
  bodyKey: string;
  quotedHashes?: Set<string>;
  onLocate: (mark: PassageAnnotation) => void;
  onEdit: (mark: PassageAnnotation) => void;
  onQuoteToArticle: (mark: PassageAnnotation) => void;
  onDelete: (mark: PassageAnnotation) => void;
}

interface OpenMenuState {
  mark: PassageAnnotation;
  trigger: HTMLButtonElement;
}

function PassageCard({
  mark,
  isStale,
  isAdded,
  menuOpen,
  onLocate,
  onEdit,
  onToggleMenu,
  onOpenMenuFromKey,
}: {
  mark: PassageAnnotation;
  isStale: boolean;
  isAdded: boolean;
  menuOpen: boolean;
  onLocate: (mark: PassageAnnotation) => void;
  onEdit: (mark: PassageAnnotation) => void;
  onToggleMenu: (mark: PassageAnnotation, trigger: HTMLButtonElement, fromKeyboard: boolean) => void;
  onOpenMenuFromKey: (mark: PassageAnnotation, trigger: HTMLButtonElement) => void;
}) {
  const hasNote = mark.note.trim().length > 0;
  const [expanded, setExpanded] = useState(false);
  const [overflow, setOverflow] = useState(false);
  const quoteRef = useRef<HTMLQuoteElement>(null);

  useEffect(() => {
    setExpanded(false);
  }, [mark.quote]);

  useLayoutEffect(() => {
    const el = quoteRef.current;
    if (!el || expanded) return;
    const check = () => setOverflow(el.scrollHeight > el.clientHeight + 2);
    check();
    const observer = new ResizeObserver(check);
    observer.observe(el);
    return () => observer.disconnect();
  }, [expanded, mark.quote, hasNote]);

  return (
    <li
      className="passage-entry-card"
      data-color={mark.color}
      data-has-note={hasNote || undefined}
      data-stale={isStale || undefined}
      data-menu-open={menuOpen || undefined}
    >
      <button
        type="button"
        className="passage-entry-card-locate"
        aria-label={isStale ? '在新版中查找' : '定位原文'}
        onClick={() => onLocate(mark)}
      />
      <div className="passage-entry-card-tools">
        <button
          type="button"
          className={hasNote ? 'passage-entry-card-tool' : 'passage-entry-card-tool is-labeled'}
          data-passage-edit={mark.id}
          aria-label={hasNote ? '编辑笔记' : '添加笔记'}
          title={hasNote ? '编辑笔记' : '添加笔记'}
          onClick={() => onEdit(mark)}
        >
          <IconPencil size={14} />
          {!hasNote && <span>添加笔记</span>}
        </button>
        <button
          type="button"
          className="passage-entry-card-tool"
          aria-label="更多操作"
          title="更多操作"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={event => onToggleMenu(mark, event.currentTarget, event.detail === 0)}
          onKeyDown={event => {
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              onOpenMenuFromKey(mark, event.currentTarget);
            }
          }}
        >
          <IconMore size={14} />
        </button>
      </div>
      <div className="passage-entry-card-quote" data-expanded={expanded || undefined}>
        <blockquote ref={quoteRef} data-color={mark.color}>{mark.quote}</blockquote>
        {(overflow || expanded) && (
          <button
            type="button"
            className="passage-entry-card-expand"
            aria-expanded={expanded}
            onClick={() => setExpanded(v => !v)}
          >
            {expanded ? '收起' : '展开全文'}
          </button>
        )}
      </div>
      {hasNote && <p className="passage-entry-note">{mark.note}</p>}
      {(isStale || isAdded) && (
        <div className="passage-entry-card-meta">
          {isStale && <span className="passage-entry-badge">原文已更新</span>}
          {isAdded && <span className="passage-entry-badge is-added">已添加</span>}
        </div>
      )}
    </li>
  );
}

export default function PassageList({
  marks,
  bodyKey,
  quotedHashes,
  onLocate,
  onEdit,
  onQuoteToArticle,
  onDelete,
}: Props) {
  const ordered = sortPassageMarks(marks, bodyKey);
  const [openMenu, setOpenMenu] = useState<OpenMenuState | null>(null);
  const [menuStyle, setMenuStyle] = useState<CSSProperties>({visibility: 'hidden'});
  const menuRef = useRef<HTMLDivElement>(null);
  const focusFirstRef = useRef(false);

  useEffect(() => {
    if (!openMenu) return;
    const latest = marks.find(m => m.id === openMenu.mark.id);
    if (!latest) {
      setOpenMenu(null);
      return;
    }
    if (latest !== openMenu.mark) {
      setOpenMenu(prev => (prev ? {...prev, mark: latest} : null));
    }
  }, [marks, openMenu]);

  useLayoutEffect(() => {
    if (!openMenu) {
      setMenuStyle({visibility: 'hidden'});
      return;
    }
    const {trigger} = openMenu;
    const panel = menuRef.current;
    if (!panel || !trigger.isConnected) {
      setOpenMenu(null);
      return;
    }
    const scrollHost = trigger.closest<HTMLElement>('.note-window-scroll');
    const updatePosition = () => {
      if (!trigger.isConnected) {
        setOpenMenu(null);
        return;
      }
      const tRect = trigger.getBoundingClientRect();
      if (scrollHost) {
        const sRect = scrollHost.getBoundingClientRect();
        if (tRect.bottom < sRect.top || tRect.top > sRect.bottom) {
          setOpenMenu(null);
          return;
        }
      }
      const pRect = panel.getBoundingClientRect();
      const vw = document.documentElement.clientWidth || window.innerWidth;
      const vh = window.innerHeight;
      const left = Math.round(Math.max(8, Math.min(tRect.right - pRect.width, vw - pRect.width - 8)));
      const placeAbove = tRect.bottom + pRect.height + 6 > vh - 8 && tRect.top - pRect.height - 6 >= 8;
      const top = Math.round(placeAbove ? tRect.top - pRect.height - 6 : Math.min(tRect.bottom + 6, Math.max(8, vh - pRect.height - 8)));
      setMenuStyle({left, top, visibility: 'visible'});
    };
    updatePosition();
    if (focusFirstRef.current) {
      focusFirstRef.current = false;
      const firstItem = panel.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)');
      firstItem?.focus({preventScroll: true});
    }
    const observer = new ResizeObserver(updatePosition);
    observer.observe(panel);
    window.addEventListener('scroll', updatePosition, true);
    window.addEventListener('resize', updatePosition);
    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', updatePosition, true);
      window.removeEventListener('resize', updatePosition);
    };
  }, [openMenu]);

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (target && (menuRef.current?.contains(target) || openMenu.trigger.contains(target))) return;
      setOpenMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        const trigger = openMenu.trigger;
        setOpenMenu(null);
        if (trigger.isConnected) trigger.focus({preventScroll: true});
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [openMenu]);

  const toggleMenu = (mark: PassageAnnotation, trigger: HTMLButtonElement, fromKeyboard: boolean) => {
    setOpenMenu(prev => {
      if (prev?.mark.id === mark.id) return null;
      focusFirstRef.current = fromKeyboard;
      return {mark, trigger};
    });
  };

  const openMenuFromKey = (mark: PassageAnnotation, trigger: HTMLButtonElement) => {
    focusFirstRef.current = true;
    setOpenMenu({mark, trigger});
  };

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Tab') {
      setOpenMenu(null);
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const panel = menuRef.current;
    if (!panel) return;
    const items = [...panel.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')];
    if (!items.length) return;
    event.preventDefault();
    event.stopPropagation();
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    let nextIndex = 0;
    if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = items.length - 1;
    else if (event.key === 'ArrowDown') nextIndex = current < 0 ? 0 : (current + 1) % items.length;
    else nextIndex = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length;
    items[nextIndex]?.focus({preventScroll: true});
  };

  return (
    <>
      <ol className="passage-entries passage-entry-card-list">
        {ordered.map(mark => (
          <PassageCard
            key={mark.id}
            mark={mark}
            isStale={mark.bodyKey !== bodyKey}
            isAdded={!!quotedHashes?.has(passageHash(mark.bodyKey, mark))}
            menuOpen={openMenu?.mark.id === mark.id}
            onLocate={onLocate}
            onEdit={onEdit}
            onToggleMenu={toggleMenu}
            onOpenMenuFromKey={openMenuFromKey}
          />
        ))}
      </ol>
      {openMenu && createPortal(
        <div
          ref={menuRef}
          role="menu"
          className="passage-menu passage-entry-card-menu"
          data-reading-controls
          style={menuStyle}
          onKeyDown={handleMenuKeyDown}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = openMenu.mark;
              setOpenMenu(null);
              onQuoteToArticle(target);
            }}
          >
            添加到文章笔记
          </button>
          <div className="passage-menu-sep" role="separator" />
          <button
            type="button"
            role="menuitem"
            className="passage-menu-danger"
            onClick={() => {
              const target = openMenu.mark;
              setOpenMenu(null);
              onDelete(target);
            }}
          >
            {deleteLabel(openMenu.mark)}
          </button>
        </div>,
        document.body,
      )}
    </>
  );
}
