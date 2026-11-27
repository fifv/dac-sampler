import { Children, isValidElement, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, ReactNode, RefObject } from 'react';
import { createPortal } from 'react-dom';
import './select.css';

type Option = { value: string | number; children: ReactNode; disabled?: boolean };
type Props = {
  value: string | number; onValueChange: (value: string) => void; children: ReactNode;
  disabled?: boolean; title?: string; 'aria-label': string; 'data-testid'?: string;
  triggerRef?:RefObject<HTMLButtonElement|null>;
  renderOption?: (value: string, label: ReactNode, location: 'trigger' | 'menu') => ReactNode;
  optionAction?: (value: string) => {label: string; run: () => void} | undefined;
};

/** Shared dropdown: click, keyboard, or press the trigger and slide to an option. */
export function Select({ value, onValueChange, children, disabled, title, triggerRef, renderOption, optionAction, ...aria }: Props) {
  const options = Children.toArray(children).filter(isValidElement<Option>).map(child => child.props);
  const selected = options.findIndex(option => String(option.value) === String(value));
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(selected);
  const [position, setPosition] = useState<CSSProperties>({ visibility: 'hidden' });
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const gesture = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const search = useRef({ text: '', time: 0 });
  const id = useId();
  const close = () => { setOpen(false); gesture.current = null; };
  const choose = (index: number) => {
    if (disabled || !options[index] || options[index].disabled) return;
    onValueChange(String(options[index].value));
    close();
    trigger.current?.focus({ preventScroll: true });
  };
  const show = () => {
    setActive(selected >= 0 ? selected : options.findIndex(option => !option.disabled));
    setOpen(true);
  };

  useEffect(() => { if (disabled) close(); }, [disabled]);
  useEffect(()=>{if(open)setActive(index=>Math.min(index,options.length-1));},[open,options.length]);
  useLayoutEffect(() => {
    if (!open || !trigger.current) return;
    const rect = trigger.current.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom - 8;
    const above = rect.top - 8;
    const upwards = below < Math.min(280, options.length * 32 + 8) && above > below;
    const width = Math.min(Math.max(rect.width, menu.current?.scrollWidth ?? 0, 150), window.innerWidth - 16);
    setPosition({
      left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)), width,
      maxHeight: Math.max(40, Math.min(300, upwards ? above - 4 : below - 4)),
      ...(upwards ? { bottom: window.innerHeight - rect.top + 4 } : { top: rect.bottom + 4 }),
    });
  }, [open, options.length]);

  useEffect(() => {
    if (open) menu.current?.querySelector(`[data-option-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [open, active]);

  useEffect(() => {
    if (!open) return;
    const optionAt = (event: PointerEvent) => {
      const element = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-option-index]');
      return element && menu.current?.contains(element) ? Number(element.dataset.optionIndex) : -1;
    };
    const move = (event: PointerEvent) => {
      if (gesture.current && Math.hypot(event.clientX - gesture.current.x, event.clientY - gesture.current.y) > 4) {
        gesture.current.moved = true;
      }
      const index = optionAt(event);
      if (index >= 0 && !options[index]?.disabled) setActive(index);
    };
    const up = (event: PointerEvent) => {
      const drag = gesture.current;
      gesture.current = null;
      if (!drag?.moved) return;
      const index = optionAt(event);
      if (index >= 0) choose(index);
      else close();
    };
    const outside = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) close();
    };
    const scroll = (event: Event) => { if (!menu.current?.contains(event.target as Node)) close(); };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', close);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('pointercancel', close);
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  });

  const keyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const enabled = options.map((option, index) => option.disabled ? -1 : index).filter(index => index >= 0);
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      if (!enabled.length) return;
      if (!open) { show(); return; }
      const offset = enabled.indexOf(active);
      setActive(event.key === 'Home' ? enabled[0] : event.key === 'End' ? enabled.at(-1)! :
        enabled[(offset + (event.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length]);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (open) choose(active); else show();
    } else if (event.key === 'Delete' && open) {
      const action=options[active]&&optionAction?.(String(options[active].value));
      if(action){event.preventDefault();gesture.current=null;action.run();}
    } else if (event.key === 'Escape') {
      event.preventDefault(); close();
    } else if (event.key === 'Tab') close();
    else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      const now = Date.now();
      search.current = { text: (now - search.current.time < 700 ? search.current.text : '') + event.key.toLowerCase(), time: now };
      const text = (node: ReactNode): string => Children.toArray(node).map(child => isValidElement<{ children?: ReactNode }>(child) ? text(child.props.children) : String(child)).join('');
      const index = options.findIndex(option => !option.disabled && text(option.children).toLowerCase().startsWith(search.current.text));
      if (!open) show();
      if (index >= 0) setActive(index);
    }
  };

  return <span className="custom-select">
    <button {...aria} ref={node=>{trigger.current=node;if(triggerRef)triggerRef.current=node;}} type="button" className="select-trigger" role="combobox"
      aria-expanded={open} aria-haspopup="listbox" aria-controls={open ? id : undefined}
      aria-activedescendant={open && active >= 0 ? `${id}-${active}` : undefined}
      disabled={disabled} title={title} onKeyDown={keyDown}
      onPointerDown={event => {
        if (event.button !== 0 || disabled) return;
        event.preventDefault();
        trigger.current?.focus({ preventScroll: true });
        if (open) { close(); return; }
        gesture.current = { x: event.clientX, y: event.clientY, moved: false };
        show();
      }}
      onClick={event => { if (event.detail === 0) { if (open) close(); else show(); } }}>
      <span className="select-value">{options[selected] ? (renderOption?.(String(options[selected].value), options[selected].children, 'trigger') ?? options[selected].children) : 'Choose…'}</span>
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d={open ? 'm4 10 4-4 4 4' : 'm4 6 4 4 4-4'} /></svg>
    </button>
    {open && createPortal(<div ref={menu} id={id} role="listbox" aria-label={aria['aria-label']}
      className="select-menu" style={position} onPointerDown={event => {
        if (event.button !== 0) return;
        event.preventDefault();
        gesture.current = { x: event.clientX, y: event.clientY, moved: true };
      }}>
      {options.map((option, index) => {const action=optionAction?.(String(option.value));return <div className="select-option-row" key={String(option.value)} role="presentation"><div id={`${id}-${index}`} role="option"
        aria-selected={index === selected} aria-disabled={option.disabled || undefined} data-option-index={index}
        className={`select-option${index === active ? ' highlighted' : ''}${index === selected ? ' selected' : ''}`}
        onClick={event => { event.preventDefault(); choose(index); }}>
        <span>{renderOption?.(String(option.value), option.children, 'menu') ?? option.children}</span>
      </div>{action&&<button type="button" className="select-option-action" aria-label={action.label} title={`${action.label} · Delete key`}
        onPointerDown={event=>{event.stopPropagation();gesture.current=null;}}
        onClick={event=>{event.stopPropagation();action.run();trigger.current?.focus({preventScroll:true});}}>
        <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><path d="M3 4h10M6 4V2h4v2M4 4l.7 10h6.6L12 4M6.5 6.5v5M9.5 6.5v5"/></svg>
      </button>}</div>;})}
    </div>, trigger.current?.closest('dialog') ?? document.body)}
  </span>;
}
