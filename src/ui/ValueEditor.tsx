// Shows a value and lets the user change it, in the way that fits its type.
import { useSignal } from '@preact/signals';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { toast } from '../app';
import { Gesture } from '../edits';
import type { Edit, EditResult } from '../core/types';

export interface EditorProps {
  /** Short text of the value, or "" if there is none. */
  value: string;
  type: string;
  /** Number of items, for arrays. */
  size?: number;
  options?: string[];
  label: string;
  /** Makes the change for a new text. Null if the value cannot be changed. */
  edit: ((text: string) => Edit) | null;
  commit: (e: Edit) => Promise<EditResult>;
  /** Reads the whole value as text, or null if it is too long. */
  load?: () => Promise<string | null>;
}

const NUMBER = /^(uchar|int|uint|int64|uint64|half|float|double|timecode)[234]?$|^(point3|vector3|normal3|texCoord[23]|quat)[hfd]$/;
const INTEGER = /^(uchar|u?int)/;
const numbersIn = (text: string) => text.match(/-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi)?.map(Number) ?? [];
/** A number as it is shown while nobody edits it. The field then has all of it. */
const short = (x: number) => String(Math.abs(x) >= 0.001 ? +x.toFixed(4) : +x.toPrecision(3));

export function ValueEditor(props: EditorProps) {
  const { value, type, size, options, edit, commit, label } = props;
  if (!edit) return <Shown {...props} />;
  const send = (text: string) => void commit(edit(text)).then((r) => {
    if (r.error) toast.value = { text: r.error };
  });
  if (options?.length) return (
    <select class="field choice" aria-label={label} value={value} onChange={(e) => send(e.currentTarget.value)}>
      {[...new Set([value, ...options])].map((o) => <option key={o} value={o}>{o || 'not set'}</option>)}
    </select>
  );
  if (type === 'bool' && value) return (
    <label class="bool"><input type="checkbox" aria-label={label} checked={value === 'true'}
      onChange={(e) => send(String(e.currentTarget.checked))} />{value}</label>
  );
  const numbers = numbersIn(value);
  if (NUMBER.test(type) && numbers.length) {
    const write = (i: number, x: number) => {
      const next = numbers.with(i, x);
      return edit(next.length > 1 ? `(${next.join(', ')})` : String(next[0]));
    };
    return <div class="numbers">{numbers.map((x, i) => (
      <NumberField key={i} value={x} integer={INTEGER.test(type)} label={numbers.length > 1 ? `${label} ${i + 1}` : label}
        write={(n) => write(i, n)} commit={commit} />))}</div>;
  }
  const color = /^color[34]/.test(type) && (size ?? 1) === 1 && numbers.length >= 3;
  return <div class="with-swatch">
    {color && <ColorField numbers={numbers} label={label}
      write={(rgb) => edit(wrap(`(${[...rgb, ...numbers.slice(3)].join(', ')})`, type))} />}
    <TextField {...props} edit={edit} />
  </div>;
}
const wrap = (text: string, type: string) => type.endsWith('[]') ? `[${text}]` : text;

/** A value that cannot be changed here. */
export function Shown({ value, type, size }: { value: string; type?: string; size?: number }) {
  const rgb = type?.startsWith('color3') && (size ?? 1) === 1 ? numbersIn(value) : [];
  return (
    <span class="value">
      {rgb.length === 3 && <i class="swatch" style={{ background: toHex(rgb) }} />}
      {value}
      <Items size={size} />
    </span>
  );
}
const Items = ({ size }: { size?: number }) =>
  size !== undefined && size > 1 ? <small> {size.toLocaleString()} items</small> : null;

/** A number to type into, or to drag sideways. */
function NumberField({ value, integer, label, write, commit }: {
  value: number; integer: boolean; label: string;
  write: (x: number) => Edit; commit: EditorProps['commit'];
}) {
  /** What is being typed or dragged to. Null while there is nothing going on. */
  const draft = useSignal<string | null>(null);
  const focused = useSignal(false);
  const input = useRef<HTMLInputElement>(null);
  const text = draft.value ?? (focused.value ? String(value) : short(value));
  // Fine enough for small numbers, quick enough for large ones.
  const step = integer ? 1 : 10 ** Math.floor(Math.log10(Math.max(Math.abs(value), 0.1)) - 1);
  const round = (x: number) => integer ? Math.round(x) : +x.toPrecision(7);

  const finish = async () => {
    if (draft.value === null) return;
    const x = draft.value.trim() === '' ? NaN : Number(draft.value.replace(',', '.'));
    if (Number.isFinite(x) && round(x) !== value) {
      const r = await commit(write(round(x)));
      if (r.error) toast.value = { text: r.error };
    }
    draft.value = null;
  };
  const drag = (e: PointerEvent) => {
    const el = input.current!;
    if (e.button !== 0 || document.activeElement === el) return;
    e.preventDefault(); // no text cursor before it is clear that this is a click
    el.setPointerCapture(e.pointerId);
    let gesture: Gesture | null = null;
    let at = value, x = e.clientX, far = 0;
    el.onpointermove = (m) => {
      const dx = m.clientX - x;
      x = m.clientX;
      far += Math.abs(dx);
      if (far < 4) return;
      gesture ??= new Gesture();
      at += dx * step * (integer ? 0.1 : 0.25) * (m.shiftKey ? 10 : 1) * (m.altKey ? 0.1 : 1);
      const next = Math.round(at / (step / 10)) * (step / 10);
      draft.value = short(round(next));
      gesture.update(write(round(next)));
    };
    el.onlostpointercapture = async () => {
      el.onpointermove = el.onlostpointercapture = null;
      if (!gesture) {
        focused.value = true;
        el.value = String(value);
        el.focus();
        el.select();
        return;
      }
      await gesture.end();
      draft.value = null;
    };
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter') input.current!.blur();
    else if (e.key === 'Escape') {
      draft.value = null;
      e.stopPropagation();
      input.current!.blur();
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const by = (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1);
      draft.value = String(round((Number(draft.value ?? value) || 0) + by));
    }
  };
  return <input ref={input} class="field number" type="text" inputMode="decimal" spellcheck={false} aria-label={label}
    title={String(value)} value={text} onPointerDown={drag} onFocus={() => { focused.value = true; }}
    onInput={(e) => { draft.value = e.currentTarget.value; }} onKeyDown={onKey} onBlur={() => { focused.value = false; void finish(); }} />;
}

// USD colours are linear, those on screen are not.
const toHex = (rgb: number[]) => '#' + rgb.slice(0, 3).map((c) => {
  const x = Math.min(Math.max(c, 0), 1);
  return Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055)).toString(16).padStart(2, '0');
}).join('');
const fromHex = (hex: string) => [1, 3, 5].map((i) => {
  const x = parseInt(hex.slice(i, i + 2), 16) / 255;
  return +(x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4).toFixed(4);
});

function ColorField({ numbers, label, write }: { numbers: number[]; label: string; write: (rgb: number[]) => Edit }) {
  const gesture = useRef<Gesture | null>(null);
  const input = useRef<HTMLInputElement>(null);
  // Preact's onChange is the browser's own: it comes once the picker closes.
  return <input ref={input} class="swatch" type="color" aria-label={`${label}, pick a colour`} title="Pick a colour"
    value={toHex(numbers)}
    onInput={(e) => (gesture.current ??= new Gesture()).update(write(fromHex(e.currentTarget.value)))}
    onChange={() => { void gesture.current?.end(); gesture.current = null; }} />;
}

/** Text that turns into a field when clicked. */
function TextField({ value, type, size, label, edit, commit, load }: EditorProps & { edit: (text: string) => Edit }) {
  const draft = useSignal<string | null>(null);
  const error = useSignal('');
  const box = useRef<HTMLTextAreaElement>(null);
  const before = useRef('');
  const sending = useRef(false);
  const open = async () => {
    const text = load ? await load() : value;
    if (text === null) {
      toast.value = { text: `This has ${size?.toLocaleString()} items, which is too long to edit here.` };
      return;
    }
    error.value = '';
    before.current = draft.value = text;
  };
  const editing = draft.value !== null;
  useEffect(() => { if (editing) { box.current!.focus(); box.current!.select(); } }, [editing]);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight + 2, 240)}px`;
  });
  if (!editing) return (
    <button class={`value field ${value ? '' : 'none'}`} aria-label={`${label}: ${value || 'not set'}`}
      title={value ? `${value}\nClick to edit` : 'Click to edit'} onClick={() => void open()}>
      <span>{value || 'not set'}<Items size={size} /></span></button>
  );
  const finish = async () => {
    // Leaving the field while a change is under way must not make it twice.
    if (draft.value === null || sending.current) return;
    if (draft.value !== before.current) {
      sending.current = true;
      const r = await commit(edit(draft.value)).finally(() => { sending.current = false; });
      if (!r.ok) {
        error.value = r.error || 'USD did not accept this.';
        return;
      }
    }
    draft.value = null;
  };
  return (
    <span class="text-field">
      <textarea class="field" ref={box} rows={1} spellcheck={type === 'string'} aria-label={label} aria-invalid={!!error.value}
        value={draft.value!} onInput={(e) => { draft.value = e.currentTarget.value; error.value = ''; }}
        onBlur={() => void finish()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void finish(); }
          if (e.key === 'Escape') { e.stopPropagation(); draft.value = null; }
        }} />
      {error.value && <small class="error" role="alert">{error.value} Esc cancels.</small>}
    </span>
  );
}
