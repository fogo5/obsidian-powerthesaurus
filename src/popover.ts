import { setIcon, setTooltip, type Editor, type EditorPosition } from "obsidian";
import type { EditorView } from "@codemirror/view";
import { matchCasing } from "match-casing";
import { getTags, search, type Context, type Entry, type Tags } from "./datamuse";

export interface PopoverOptions {
  editor: Editor;
  /** Range of the word being replaced, and the word itself. */
  from: EditorPosition;
  to: EditorPosition;
  word: string;
  context: Context;
  /** Results for `word`, already fetched by the caller. */
  entries: Entry[];
  maxResults: number;
  showTags: boolean;
  onClose: () => void;
}

/**
 * One screen of results; exploring a word pushes a new page, picking a topic
 * replaces it with a variant. While a page loads it keeps showing the
 * previous results and tags (dimmed), so nothing jumps.
 */
interface Page {
  term: string;
  topic: string | null;
  entries: Entry[];
  tags: Tags | null;
  status: "loading" | "ready" | "error";
  tagsLoading: boolean;
}

type Kind = "word" | "phrase";

const KINDS: [Kind, string][] = [
  ["word", "Words"],
  ["phrase", "Phrases"],
];
const POS: [pos: string, short: string, plural: string][] = [
  ["n", "noun", "Nouns"],
  ["v", "verb", "Verbs"],
  ["adj", "adj.", "Adjectives"],
  ["adv", "adv.", "Adverbs"],
];
const POS_SHORT: Record<string, string> = Object.fromEntries(POS.map(([p, short]) => [p, short]));

const PANEL_WIDTH = 420;
const PANEL_HEIGHT = 480;
const SKELETON_CHIPS = [64, 48, 72, 56, 44, 60];

const isPhrase = (e: Entry) => e.term.includes(" ");

/**
 * A Power Thesaurus-style panel under the word: search, filters, topic tags,
 * and a list of results that can be expanded for definitions or explored.
 *
 * The layout is fixed once open (fixed height, every filter button always
 * present, one reserved row for tags), so data arriving never moves things.
 *
 * Keys work while the editor keeps focus: ↑/↓ move, Enter/Tab replace,
 * → explores the highlighted word, ← goes back, Esc closes. Any other key
 * typed into the editor closes the panel.
 */
export class ThesaurusPopover {
  private readonly cm: EditorView;
  private readonly doc: Document;
  private readonly win: Window;
  private readonly el: HTMLElement;
  private readonly headerEl: HTMLElement;
  private readonly searchEl: HTMLInputElement;
  private readonly filterButtons = new Map<string, HTMLButtonElement>();
  private readonly tagBarEl: HTMLElement | null = null;
  private readonly listEl: HTMLElement;

  private history: Page[] = [];
  private page: Page;
  private kind: Kind | null = null;
  private pos: string | null = null;
  private filterText = "";
  private sortAlpha = false;
  private expanded = new Set<string>();
  private visible: Entry[] = [];
  private active = -1;
  private closed = false;

  static open(opts: PopoverOptions): ThesaurusPopover | null {
    const cm = (opts.editor as Editor & { cm?: EditorView }).cm;
    const coords = cm?.coordsAtPos(opts.editor.posToOffset(opts.from));
    if (!cm || !coords) return null;
    return new ThesaurusPopover(opts, cm, coords);
  }

  private constructor(
    private readonly opts: PopoverOptions,
    cm: EditorView,
    coords: { left: number; top: number; bottom: number }
  ) {
    this.cm = cm;
    this.doc = cm.dom.ownerDocument;
    this.win = this.doc.defaultView ?? window;
    this.page = {
      term: opts.word,
      topic: null,
      entries: opts.entries,
      tags: null,
      status: "ready",
      tagsLoading: opts.showTags,
    };

    this.el = this.doc.body.createDiv({ cls: "pt-panel" });
    this.headerEl = this.el.createDiv({ cls: "pt-header" });

    // Search + sort
    const searchBar = this.el.createDiv({ cls: "pt-search" });
    setIcon(searchBar.createSpan({ cls: "pt-search-icon" }), "search");
    this.searchEl = searchBar.createEl("input", {
      cls: "pt-search-input",
      attr: { type: "text", placeholder: "Filter results", spellcheck: "false" },
    });
    this.searchEl.addEventListener("input", () => {
      this.filterText = this.searchEl.value.trim().toLowerCase();
      this.renderList();
    });
    const sortBtn = searchBar.createEl("button", { cls: "pt-icon-btn clickable-icon" });
    setIcon(sortBtn, "arrow-up-down");
    setTooltip(sortBtn, "Sort: relevance / A–Z");
    sortBtn.addEventListener("click", () => {
      this.sortAlpha = !this.sortAlpha;
      sortBtn.toggleClass("is-active", this.sortAlpha);
      this.renderList();
    });

    // Filters: built once, always all present; unavailable ones are disabled.
    const filters = this.el.createDiv({ cls: "pt-filters" });
    const kinds = filters.createDiv({ cls: "pt-segment" });
    for (const [kind, label] of KINDS) {
      this.addFilterButton(kinds, kind, label, () => {
        this.kind = this.kind === kind ? null : kind;
        this.renderFilters();
        this.renderList();
      });
    }
    const posGroup = filters.createDiv({ cls: "pt-segment" });
    for (const [pos, , label] of POS) {
      this.addFilterButton(posGroup, pos, label, () => {
        this.pos = this.pos === pos ? null : pos;
        this.renderFilters();
        this.renderList();
      });
    }

    // Topic tags: one reserved row that scrolls sideways.
    if (opts.showTags) {
      const tagBar = this.el.createDiv({ cls: "pt-tagbar" });
      tagBar.addEventListener(
        "wheel",
        (e) => {
          if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
          tagBar.scrollLeft += e.deltaY;
          e.preventDefault();
        },
        { passive: false }
      );
      this.tagBarEl = tagBar;
    }

    // List, with a thin progress line on top while loading.
    const listWrap = this.el.createDiv({ cls: "pt-list-wrap" });
    listWrap.createDiv({ cls: "pt-progress" });
    this.listEl = listWrap.createDiv({ cls: "pt-list" });

    const footer = this.el.createDiv({ cls: "pt-footer" });
    footer.createEl("a", {
      cls: "pt-powered-by",
      text: "Powered by Datamuse",
      href: "https://www.datamuse.com/api/",
    });

    // Keep focus (and the selection) in the editor when clicking the panel,
    // except for the search box.
    this.el.addEventListener("pointerdown", (e) => {
      if (e.target !== this.searchEl) e.preventDefault();
    });

    this.place(coords);
    this.render();

    this.win.addEventListener("keydown", this.onKeyDown, true);
    this.doc.addEventListener("pointerdown", this.onPointerDownOutside, true);
    this.cm.scrollDOM.addEventListener("scroll", this.close, { passive: true });
    this.win.addEventListener("resize", this.close);

    this.loadTags(this.page);
  }

  private addFilterButton(parent: HTMLElement, key: string, label: string, onClick: () => void) {
    const b = parent.createEl("button", { cls: "pt-chip", text: label });
    b.addEventListener("click", () => !b.disabled && onClick());
    this.filterButtons.set(key, b);
  }

  // ---- navigation & loading ------------------------------------------------

  private explore(term: string) {
    this.history.push(this.page);
    // Keep the current results and tags on screen (dimmed) until the new ones arrive.
    this.page = { ...this.page, term, topic: null, status: "loading", tagsLoading: this.opts.showTags };
    this.resetFilters();
    this.load();
  }

  private back() {
    const prev = this.history.pop();
    if (!prev) return;
    this.page = prev;
    this.resetFilters();
    this.render();
  }

  /** Rank the results towards a topic word; clicking the active one clears it. */
  private setTopic(topic: string | null) {
    if (topic === this.page.topic) topic = null;
    this.page = { ...this.page, topic, status: "loading", tagsLoading: this.opts.showTags };
    this.active = -1;
    this.load();
  }

  private async load() {
    const page = this.page;
    this.render();
    try {
      page.entries = await search(page.term, {
        context: this.opts.context,
        topic: page.topic,
        max: this.opts.maxResults,
      });
      page.status = "ready";
    } catch (e) {
      console.error("Power Thesaurus: lookup failed", e);
      page.status = "error";
      page.tagsLoading = false;
    }
    if (page !== this.page || this.closed) return;
    this.render();
    if (page.status === "ready") this.loadTags(page);
  }

  private async loadTags(page: Page) {
    if (!this.opts.showTags || !page.entries.length) {
      page.tagsLoading = false;
    } else {
      page.tagsLoading = true;
      page.tags = await getTags(page.term, page.entries);
      page.tagsLoading = false;
    }
    if (page !== this.page || this.closed) return;
    this.renderTagBar();
    this.renderList();
  }

  private resetFilters() {
    this.kind = null;
    this.pos = null;
    this.filterText = "";
    this.searchEl.value = "";
    this.expanded.clear();
    this.active = -1;
  }

  private replace(entry: Entry) {
    const { editor, from, to, word } = this.opts;
    editor.replaceRange(matchCasing(entry.term, word), from, to);
    this.close();
    editor.focus();
  }

  // ---- rendering -----------------------------------------------------------

  private render() {
    this.el.toggleClass("is-loading", this.page.status === "loading");
    this.renderHeader();
    this.renderFilters();
    this.renderTagBar();
    this.renderList();
  }

  private renderHeader() {
    const h = this.headerEl;
    h.empty();
    if (this.history.length) {
      const backBtn = h.createEl("button", { cls: "pt-icon-btn clickable-icon" });
      setIcon(backBtn, "arrow-left");
      setTooltip(backBtn, `Back to “${this.history[this.history.length - 1].term}”`);
      backBtn.addEventListener("click", () => this.back());
    }
    const title = h.createDiv({ cls: "pt-title" });
    title.createSpan({ cls: "pt-title-term", text: this.page.term });
    title.createSpan({ cls: "pt-title-sub", text: "synonyms" });
    if (this.page.term !== this.opts.word) {
      title.createSpan({ cls: "pt-title-replacing", text: `replacing “${this.opts.word}”` });
    }

    const ptLink = h.createEl("a", {
      cls: "pt-icon-btn clickable-icon",
      href: `https://www.powerthesaurus.org/${encodeURIComponent(this.page.term.toLowerCase())}/synonyms`,
    });
    setIcon(ptLink, "external-link");
    setTooltip(ptLink, "Open on powerthesaurus.org");
  }

  /** Only toggles state on the fixed set of buttons. */
  private renderFilters() {
    const { entries } = this.page;
    const available: Record<string, boolean> = {
      word: entries.some((e) => !isPhrase(e)),
      phrase: entries.some(isPhrase),
    };
    for (const [pos] of POS) available[pos] = entries.some((e) => e.partsOfSpeech.includes(pos));

    for (const [key, b] of this.filterButtons) {
      const active = key === this.kind || key === this.pos;
      b.toggleClass("is-active", active);
      // An active filter stays clickable so it can be turned off.
      b.disabled = !available[key] && !active;
    }
  }

  private renderTagBar() {
    const bar = this.tagBarEl;
    if (!bar) return;
    const { tags, topic, tagsLoading } = this.page;
    bar.empty();
    bar.toggleClass("is-loading", tagsLoading);

    if (!tags) {
      // Placeholder chips: same height as real ones, faint, slow pulse.
      for (const w of SKELETON_CHIPS) {
        bar.createSpan({ cls: "pt-chip-skeleton", attr: { style: `width: ${w}px` } });
      }
      return;
    }

    const chips = topic && !tags.top.includes(topic) ? [topic, ...tags.top] : tags.top;
    if (!chips.length) {
      bar.createSpan({ cls: "pt-tagbar-empty", text: "No topic tags" });
      return;
    }
    for (const t of chips) {
      const b = bar.createEl("button", { cls: "pt-tag-chip", text: `#${t}` });
      b.toggleClass("is-active", t === topic);
      setTooltip(b, t === topic ? "Clear topic" : `Rank results by the topic “${t}”`);
      b.addEventListener("click", () => this.setTopic(t));
    }
  }

  private renderList() {
    const list = this.listEl;
    const scrollTop = list.scrollTop;
    list.empty();
    const { status, entries, tags, topic } = this.page;

    if (status === "error") {
      list.createDiv({ cls: "pt-status", text: "Lookup failed. Check your connection." });
      return;
    }

    this.visible = entries.filter(
      (e) =>
        (!this.kind || isPhrase(e) === (this.kind === "phrase")) &&
        (!this.pos || e.partsOfSpeech.includes(this.pos)) &&
        (!this.filterText || e.term.toLowerCase().includes(this.filterText))
    );
    if (this.sortAlpha) {
      this.visible = [...this.visible].sort((a, b) => a.term.localeCompare(b.term));
    }
    if (this.filterText) {
      // Words starting with the filter text come first (the sort is stable).
      const starts = (e: Entry) => (e.term.toLowerCase().startsWith(this.filterText) ? 0 : 1);
      this.visible = [...this.visible].sort((a, b) => starts(a) - starts(b));
    }
    if (this.active >= this.visible.length) this.active = this.visible.length - 1;

    if (!this.visible.length) {
      if (status === "ready") {
        list.createDiv({ cls: "pt-status", text: entries.length ? "No matches." : "No results." });
      }
      return;
    }

    this.visible.forEach((entry, i) => {
      const row = list.createDiv({ cls: "pt-row" });
      row.toggleClass("is-selected", i === this.active);
      const expanded = this.expanded.has(entry.term);
      row.toggleClass("is-expanded", expanded);

      const main = row.createDiv({ cls: "pt-row-main" });
      main.addEventListener("pointermove", () => this.setActive(i, false));
      main.addEventListener("click", () => this.replace(entry));

      const dot = main.createSpan({ cls: "pt-dot" });
      dot.toggleClass("is-synonym", entry.isSynonym);
      setTooltip(dot, entry.isSynonym ? "Synonym" : "Related word");

      main.createSpan({ cls: "pt-term", text: entry.term });

      // Tags sit left of the fixed-width part-of-speech column, so they can
      // appear later without moving anything else.
      const tagsEl = main.createDiv({ cls: "pt-tags" });
      for (const t of tags?.byTerm.get(entry.term) ?? []) {
        const tag = tagsEl.createSpan({ cls: "pt-tag", text: `#${t}` });
        tag.toggleClass("is-active", t === topic);
        tag.addEventListener("click", (e) => {
          e.stopPropagation();
          this.setTopic(t);
        });
      }
      const pos = entry.partsOfSpeech[0];
      main.createSpan({ cls: "pt-pos", text: pos ? POS_SHORT[pos] : "" });

      const chevron = main.createEl("button", { cls: "pt-icon-btn pt-chevron clickable-icon" });
      setIcon(chevron, expanded ? "chevron-up" : "chevron-down");
      chevron.addEventListener("click", (e) => {
        e.stopPropagation();
        if (expanded) this.expanded.delete(entry.term);
        else this.expanded.add(entry.term);
        this.renderList();
      });

      if (expanded) this.renderDetails(row.createDiv({ cls: "pt-row-details" }), entry);
    });

    // Re-rendering (e.g. when tags arrive) shouldn't scroll the list.
    list.scrollTop = scrollTop;
  }

  private renderDetails(el: HTMLElement, entry: Entry) {
    if (entry.definitions.length) {
      const defs = el.createEl("ol", { cls: "pt-defs" });
      for (const d of entry.definitions.slice(0, 4)) {
        const li = defs.createEl("li");
        if (POS_SHORT[d.pos]) li.createSpan({ cls: "pt-def-pos", text: POS_SHORT[d.pos] });
        li.appendText(d.text);
      }
    } else {
      el.createDiv({ cls: "pt-defs-empty", text: "No definition available." });
    }

    const actions = el.createDiv({ cls: "pt-actions" });
    const replaceBtn = actions.createEl("button", { cls: "mod-cta", text: "Replace" });
    replaceBtn.addEventListener("click", () => this.replace(entry));
    const exploreBtn = actions.createEl("button", { text: `Synonyms of “${entry.term}” →` });
    exploreBtn.addEventListener("click", () => this.explore(entry.term));
  }

  private visibleRow(i: number) {
    return i >= 0 ? (this.listEl.children[i] as HTMLElement | undefined) : undefined;
  }

  private setActive(i: number, scroll = true) {
    if (i === this.active) return;
    this.visibleRow(this.active)?.removeClass("is-selected");
    this.active = i;
    const row = this.visibleRow(i);
    row?.addClass("is-selected");
    if (scroll) row?.scrollIntoView({ block: "nearest" });
  }

  /** Fixed size, below the word if there's room, otherwise above it. */
  private place(coords: { left: number; top: number; bottom: number }) {
    const { innerWidth, innerHeight } = this.win;
    const below = innerHeight - coords.bottom - 12;
    const above = coords.top - 12;
    const placeBelow = below >= Math.min(PANEL_HEIGHT, 320) || below >= above;
    const width = Math.min(PANEL_WIDTH, innerWidth - 16);
    const height = Math.min(PANEL_HEIGHT, placeBelow ? below : above);

    this.el.style.width = `${width}px`;
    this.el.style.height = `${height}px`;
    this.el.style.left = `${Math.max(8, Math.min(coords.left, innerWidth - width - 8))}px`;
    if (placeBelow) this.el.style.top = `${coords.bottom + 4}px`;
    else this.el.style.bottom = `${innerHeight - coords.top + 4}px`;
  }

  // ---- events --------------------------------------------------------------

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    const inSearch = e.target === this.searchEl;
    const loading = this.page.status === "loading";
    const handled = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    const n = this.visible.length;
    const current = this.visible[this.active];

    switch (e.key) {
      case "ArrowDown":
        if (!n) return;
        handled();
        return this.setActive((this.active + 1) % n);
      case "ArrowUp":
        if (!n) return;
        handled();
        return this.setActive((this.active - 1 + n) % n);
      case "Enter":
      case "Tab": {
        const pick = current ?? (inSearch ? this.visible[0] : undefined);
        if (!pick) return inSearch ? undefined : this.close();
        handled();
        // Don't pick from the previous results while new ones load.
        return loading ? undefined : this.replace(pick);
      }
      case "ArrowRight":
        if (!current) break;
        handled();
        return loading ? undefined : this.explore(current.term);
      case "ArrowLeft":
        if (!this.history.length || (inSearch && !current)) break;
        handled();
        return this.back();
      case "Escape":
        handled();
        return this.close();
      case "Shift":
      case "Control":
      case "Alt":
      case "Meta":
        return;
    }
    // Typing goes to the search box when it has focus; anywhere else it
    // means the user went back to writing.
    if (!inSearch) this.close();
  };

  private onPointerDownOutside = (e: PointerEvent) => {
    if (!this.el.contains(e.target as Node | null)) this.close();
  };

  close = () => {
    if (this.closed) return;
    this.closed = true;
    this.el.remove();
    this.win.removeEventListener("keydown", this.onKeyDown, true);
    this.doc.removeEventListener("pointerdown", this.onPointerDownOutside, true);
    this.cm.scrollDOM.removeEventListener("scroll", this.close);
    this.win.removeEventListener("resize", this.close);
    this.opts.onClose();
  };
}
