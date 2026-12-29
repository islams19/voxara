import type { Chunk } from './text';

/**
 * Highlight overlay for the script editor.
 *
 * The `<textarea>` stays on top for native editing/caret/selection. Directly
 * behind it, a pixel-identical mirror renders the same characters inside
 * `.hl-chunk` / `.hl-word` spans. The textarea text is transparent there, so
 * the mirror's highlight backgrounds show through behind the real letters.
 *
 * The mirror is built exclusively with DOM APIs + textContent, so user text
 * can never be interpreted as HTML.
 */
export class HighlightController {
  private readonly textarea: HTMLTextAreaElement;
  private readonly mirror: HTMLElement;
  private chunkEls: HTMLElement[] = [];
  private wordEls: HTMLElement[][] = [];
  private activeChunkEl: HTMLElement | null = null;
  private activeWordEl: HTMLElement | null = null;
  private activeChunk = -1;
  private activeWord = -1;

  constructor(textarea: HTMLTextAreaElement, mirror: HTMLElement) {
    this.textarea = textarea;
    this.mirror = mirror;
    this.textarea.addEventListener('scroll', this.handleScroll, { passive: true });
    window.addEventListener('resize', this.handleScroll, { passive: true });
  }

  private handleScroll = (): void => {
    this.mirror.scrollTop = this.textarea.scrollTop;
    this.mirror.scrollLeft = this.textarea.scrollLeft;
  };

  /** Rebuilds the mirror from the current textarea value and chunk plan. */
  mount(raw: string, chunks: Chunk[]): void {
    const fragment = document.createDocumentFragment();
    const chunkEls: HTMLElement[] = [];
    const wordEls: HTMLElement[][] = [];
    let cursor = 0;

    for (const chunk of chunks) {
      if (chunk.start > cursor) {
        fragment.appendChild(document.createTextNode(raw.slice(cursor, chunk.start)));
      } else if (chunk.start < cursor) {
        // Defensive: chunks should never overlap, but keep DOM text aligned if they do.
        continue;
      }

      const chunkEl = document.createElement('span');
      chunkEl.className = 'hl-chunk';
      chunkEl.dataset.chunk = String(chunk.index);

      const wordsInChunk: HTMLElement[] = [];
      let localCursor = 0;
      for (let w = 0; w < chunk.words.length; w++) {
        const word = chunk.words[w];
        const localStart = word.start - chunk.start;
        const localEnd = word.end - chunk.start;
        if (localStart < localCursor) continue;
        if (localStart > localCursor) {
          chunkEl.appendChild(document.createTextNode(chunk.text.slice(localCursor, localStart)));
        }
        const wordEl = document.createElement('span');
        wordEl.className = 'hl-word';
        wordEl.dataset.chunk = String(chunk.index);
        wordEl.dataset.word = String(w);
        wordEl.textContent = chunk.text.slice(localStart, localEnd);
        chunkEl.appendChild(wordEl);
        wordsInChunk.push(wordEl);
        localCursor = localEnd;
      }
      if (localCursor < chunk.text.length) {
        chunkEl.appendChild(document.createTextNode(chunk.text.slice(localCursor)));
      }

      fragment.appendChild(chunkEl);
      chunkEls.push(chunkEl);
      wordEls.push(wordsInChunk);
      cursor = chunk.end;
    }

    if (cursor < raw.length) fragment.appendChild(document.createTextNode(raw.slice(cursor)));

    this.activeChunkEl = null;
    this.activeWordEl = null;
    this.activeChunk = -1;
    this.activeWord = -1;
    this.chunkEls = chunkEls;
    this.wordEls = wordEls;
    this.mirror.replaceChildren(fragment);
    this.handleScroll();
  }

  /** Removes all spans and highlight classes (called on stop / edit / clear). */
  clear(): void {
    this.activeChunkEl?.classList.remove('is-active-chunk');
    this.activeWordEl?.classList.remove('is-active-word');
    this.activeChunkEl = null;
    this.activeWordEl = null;
    this.activeChunk = -1;
    this.activeWord = -1;
    this.chunkEls = [];
    this.wordEls = [];
    this.mirror.replaceChildren();
    this.mirror.scrollTop = this.textarea.scrollTop;
  }

  setActiveChunk(index: number): void {
    if (index === this.activeChunk && this.activeChunkEl) return;
    this.activeChunkEl?.classList.remove('is-active-chunk');
    this.activeChunk = index;
    this.activeChunkEl = this.chunkEls[index] ?? null;
    this.activeChunkEl?.classList.add('is-active-chunk');
  }

  setActiveWord(chunkIndex: number, wordIndex: number): void {
    const key = `${chunkIndex}:${wordIndex}`;
    if (key === `${this.activeChunk}:${this.activeWord}` && this.activeWordEl) return;

    this.activeWordEl?.classList.remove('is-active-word');
    this.activeChunk = chunkIndex;
    this.activeWord = wordIndex;
    this.activeWordEl = this.wordEls[chunkIndex]?.[wordIndex] ?? null;
    if (!this.activeWordEl) return;

    this.activeWordEl.classList.add('is-active-word');
    this.ensureWordVisible(this.activeWordEl);
  }

  clearActiveWord(): void {
    this.activeWordEl?.classList.remove('is-active-word');
    this.activeWordEl = null;
    this.activeWord = -1;
  }

  /** Gently keeps the highlighted word inside the visible editor viewport. */
  private ensureWordVisible(wordEl: HTMLElement): void {
    const ta = this.textarea;
    const viewTop = ta.scrollTop;
    const viewHeight = ta.clientHeight;
    if (viewHeight <= 0) return;
    const wordTop = wordEl.offsetTop;
    const wordBottom = wordTop + wordEl.offsetHeight;
    const padTop = 26;
    const padBottom = 34;

    if (wordTop < viewTop + padTop || wordBottom > viewTop + viewHeight - padBottom) {
      const maxScroll = Math.max(0, ta.scrollHeight - viewHeight);
      const target = Math.max(0, Math.min(maxScroll, wordTop - viewHeight * 0.34));
      ta.scrollTop = target;
      this.mirror.scrollTop = target;
    }
  }

  destroy(): void {
    this.textarea.removeEventListener('scroll', this.handleScroll);
    window.removeEventListener('resize', this.handleScroll);
    this.clear();
  }
}
