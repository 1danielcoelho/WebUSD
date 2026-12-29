// The editor for a layer as text. Only loaded once it is needed.
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, HighlightStyle, indentUnit, StreamLanguage, syntaxHighlighting } from '@codemirror/language';
import { openSearchPanel, search, searchKeymap } from '@codemirror/search';
import { EditorState, Text, Transaction } from '@codemirror/state';
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import type { Draft } from '../app';

const WORDS = /^(?:def|over|class|variantSet|variants|references|payload|inherits|specializes|subLayers|prepend|append|delete|add|reorder|custom|uniform|varying|rel|timeSamples|connect|doc|None|true|false)\b/;

/** Colours for .usda files. */
const usda = StreamLanguage.define<{ quote: string }>({
  startState: () => ({ quote: '' }),
  token(s, state) {
    if (state.quote) {
      while (!s.eol()) {
        if (s.match(state.quote)) { state.quote = ''; break; }
        if (s.next() === '\\') s.next();
      }
      return 'string';
    }
    if (s.eatSpace()) return null;
    if (s.match(/^("""|''')/)) {
      state.quote = s.current();
      return 'string';
    }
    if (s.match(/^"(?:[^"\\]|\\.)*"?|^'(?:[^'\\]|\\.)*'?/)) return 'string';
    if (s.match(/^#.*|^\/\/.*/)) return 'comment';
    if (s.match(/^@@@.*?@@@|^@[^@]*@?/)) return 'link';
    if (s.match(/^<[^>]*>?/)) return 'labelName';
    if (s.match(WORDS)) return 'keyword';
    if (!s.match(/^[\p{L}\p{N}_:.+-]+/u)) s.next();
    return null;
  },
  languageData: { commentTokens: { line: '#' }, closeBrackets: { brackets: ['(', '[', '{', '"'] } },
});
const colors = HighlightStyle.define([
  { tag: tags.string, color: '#a9cf94' }, { tag: tags.link, color: '#e8a77c' }, { tag: tags.labelName, color: '#82bfe0' },
  { tag: tags.comment, color: '#8b929b' }, { tag: tags.keyword, color: '#d0a8e6' }]);

/** What is remembered of a text that was typed but not applied. */
interface Typed extends Draft { state: EditorState; base: Text }

export class TextEditor {
  private view: EditorView;
  /** The layer that is shown. */
  private id = '';
  /** What the layer says. The text on screen may differ from that. */
  private latest = Text.empty;
  private draft: Typed | null = null;

  /**
   * @param onDraft tells when the text starts and stops to differ from the layer.
   * @param onApply for the key that applies the changes.
   */
  constructor(host: HTMLElement, private onDraft: (id: string, draft: Draft | null) => void, onApply: () => void) {
    // All of this belongs to the view. A state outlives it as part of a draft, so nothing in there may know about it.
    this.view = new EditorView({ parent: host, dispatchTransactions: (all, view) => {
      view.update(all);
      if (all.some((t) => t.docChanged)) this.changed();
      else if (this.draft) this.draft.state = view.state;
    } });
    this.view.dom.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      e.stopPropagation();
      onApply();
    }, true);
  }
  destroy() { this.view.destroy(); }

  /** Shows a layer, or takes over how it has changed. */
  show(id: string, text: string, readOnly: boolean, draft: Draft | null) {
    const next = Text.of(text.split('\n'));
    if (this.id !== id) {
      this.id = id;
      this.draft = draft as Typed | null;
      this.latest = this.draft?.base ?? next;
      this.view.setState(this.draft?.state ?? start(next, readOnly));
    } else if (this.draft && !draft) this.draft = null; // it was applied
    if (this.draft) {
      this.latest = next;
      return;
    }
    this.latest = next;
    this.replace(next, false);
  }
  /** Whether the layer has changed since the user started to type. */
  get isStale() { return !!this.draft && !this.draft.base.eq(this.latest); }

  /** Goes back to what the layer says. */
  revert() { this.replace(this.latest, true); }
  find() { openSearchPanel(this.view); }
  /** Puts the cursor somewhere, and scrolls there. */
  goTo(line: number, column: number) {
    const { doc } = this.view.state;
    const at = doc.line(Math.min(Math.max(line, 1), doc.lines));
    const anchor = Math.min(at.from + column - 1, at.to);
    this.view.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: 'center' }) });
    this.view.focus();
  }

  /** Changes the text to another one, but only where it differs, so that the view stays. */
  private replace(next: Text, undoable: boolean) {
    const now = this.view.state.doc;
    if (now.eq(next)) return this.changed();
    const a = now.toString(), b = next.toString();
    let from = 0, end = 0;
    const most = Math.min(a.length, b.length);
    while (from < most && a.charCodeAt(from) === b.charCodeAt(from)) ++from;
    while (end < most - from && a.charCodeAt(a.length - 1 - end) === b.charCodeAt(b.length - 1 - end)) ++end;
    this.view.dispatch({ changes: { from, to: a.length - end, insert: b.slice(from, b.length - end) },
      annotations: Transaction.addToHistory.of(undoable) });
  }

  private changed() {
    const { state } = this.view;
    if (state.doc.eq(this.latest)) {
      if (this.draft) this.onDraft(this.id, this.draft = null);
    } else if (this.draft) this.draft.state = state;
    else {
      const draft: Typed = { state, base: this.latest, text: () => draft.state.doc.toString() };
      this.onDraft(this.id, this.draft = draft);
    }
  }
}

function start(doc: Text, readOnly: boolean) {
  return EditorState.create({ doc, extensions: [
    EditorState.readOnly.of(readOnly), lineNumbers(), highlightActiveLine(), highlightActiveLineGutter(),
    history(), drawSelection(), bracketMatching(), search({ top: true }),
    usda, syntaxHighlighting(colors), indentUnit.of('    '), EditorState.tabSize.of(4),
    keymap.of([...searchKeymap, ...historyKeymap, ...defaultKeymap, indentWithTab]),
    EditorView.contentAttributes.of({ 'aria-label': 'Text of the layer', spellcheck: 'false' }),
    EditorView.theme({}, { dark: true }),
  ] });
}
