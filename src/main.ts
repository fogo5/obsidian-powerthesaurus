import {
  App,
  debounce,
  Editor,
  EditorPosition,
  Notice,
  Plugin,
  PluginSettingTab,
  Setting,
} from "obsidian";
import type { EditorView } from "@codemirror/view";
import { getContext, search } from "./datamuse";
import { ThesaurusPopover } from "./popover";

interface Settings {
  showOnSelect: boolean;
  showInMenu: boolean;
  showTags: boolean;
  maxResults: number;
}

const DEFAULT_SETTINGS: Settings = {
  showOnSelect: false,
  showInMenu: true,
  showTags: true,
  maxResults: 30,
};

const COMMAND_ID = "show-synonyms";

/** What selecting with the mouse may look up: one word, letters/'/- only. */
const SINGLE_WORD = /^\p{L}[\p{L}'’-]*$/u;
/** The command also accepts short phrases (Datamuse handles "ice cream"). */
const PHRASE = /^\p{L}[\p{L}'’ -]{0,49}$/u;

export default class PowerThesaurusPlugin extends Plugin {
  settings: Settings = DEFAULT_SETTINGS;
  private popover: ThesaurusPopover | null = null;
  private requestId = 0;

  async onload() {
    this.settings = { ...DEFAULT_SETTINGS, ...(await this.loadData()) };
    this.addSettingTab(new SettingTab(this.app, this));

    this.addCommand({
      id: COMMAND_ID,
      name: "Show synonyms for selection or word at cursor",
      editorCallback: (editor) => this.lookup(editor, true),
    });

    this.registerEvent(
      this.app.workspace.on("editor-menu", (menu, editor) => {
        if (!this.settings.showInMenu) return;
        const target = getTarget(editor, true);
        if (!target) return;
        menu.addItem((item) =>
          item
            .setTitle(`Synonyms for “${target.word}”`)
            .setIcon("book-open")
            .setSection("selection")
            .onClick(() => this.lookup(editor, true))
        );
      })
    );

    this.registerDomEvent(document, "pointerup", this.onPointerUp);
    this.registerEvent(
      this.app.workspace.on("window-open", ({ doc }) =>
        this.registerDomEvent(doc, "pointerup", this.onPointerUp)
      )
    );
  }

  onunload() {
    this.popover?.close();
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  private onPointerUp = (e: PointerEvent) => {
    if (!this.settings.showOnSelect || e.button !== 0) return;
    if (!(e.target as HTMLElement | null)?.closest?.(".cm-content")) return;
    this.lookupAfterSelect(e.target as HTMLElement);
  };

  // Let double-click / drag selections settle before reading them.
  private lookupAfterSelect = debounce(
    (target: HTMLElement) => {
      const editor = this.app.workspace.activeEditor?.editor;
      const cm = (editor as (Editor & { cm?: EditorView }) | undefined)?.cm;
      if (editor && cm?.contentDOM.contains(target)) this.lookup(editor, false);
    },
    150,
    true
  );

  private async lookup(editor: Editor, explicit: boolean) {
    this.popover?.close();
    const target = getTarget(editor, explicit);
    if (!target) {
      if (explicit) new Notice("Select a word to look up synonyms.");
      return;
    }
    const { word, from, to } = target;
    if (explicit) editor.setSelection(from, to);

    const id = ++this.requestId;
    const context = getContext(editor.getLine(from.line), from.ch, to.ch);
    let entries;
    try {
      entries = await search(word, { context, max: this.settings.maxResults });
    } catch (err) {
      console.error("Power Thesaurus: lookup failed", err);
      if (explicit) new Notice(`Synonym lookup failed: ${(err as Error).message ?? err}`);
      return;
    }

    // Drop the result if another lookup started or the user moved on.
    if (id !== this.requestId || editor.getSelection().trim() !== word) return;
    if (editor.getRange(from, to) !== word) return;

    if (!entries.length) {
      if (explicit) new Notice(`No synonyms found for “${word}”.`);
      return;
    }

    const popover = ThesaurusPopover.open({
      editor,
      from,
      to,
      word,
      context,
      entries,
      maxResults: this.settings.maxResults,
      showTags: this.settings.showTags,
      onClose: () => {
        if (this.popover === popover) this.popover = null;
      },
    });
    this.popover = popover;
  }
}

/**
 * The word to look up: the selection (trimmed), or for explicit lookups with
 * no selection, the word under the cursor.
 */
function getTarget(editor: Editor, explicit: boolean) {
  let from: EditorPosition = editor.getCursor("from");
  let to: EditorPosition = editor.getCursor("to");

  if (explicit && !editor.somethingSelected()) {
    const range = editor.wordAt(editor.getCursor());
    if (!range) return null;
    ({ from, to } = range);
  }
  if (from.line !== to.line) return null;

  const raw = editor.getRange(from, to);
  const word = raw.trim();
  if (!(explicit ? PHRASE : SINGLE_WORD).test(word)) return null;

  const lead = raw.length - raw.trimStart().length;
  from = { line: from.line, ch: from.ch + lead };
  to = { line: to.line, ch: from.ch + word.length };
  return { word, from, to };
}

/** Obsidian internals used to show and edit the command's hotkey. */
interface AppInternals {
  hotkeyManager?: { printHotkeyForCommand?(id: string): string };
  setting?: {
    openTabById(id: string): void;
    activeTab?: { searchComponent?: { inputEl: HTMLInputElement } };
  };
}

class SettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: PowerThesaurusPlugin) {
    super(app, plugin);
  }

  display() {
    const { containerEl } = this;
    const { settings } = this.plugin;
    containerEl.empty();

    const app = this.app as App & AppInternals;
    const commandId = `${this.plugin.manifest.id}:${COMMAND_ID}`;
    const hotkey = app.hotkeyManager?.printHotkeyForCommand?.(commandId);

    new Setting(containerEl)
      .setName("Hotkey")
      .setDesc(
        hotkey
          ? `Opens the synonym panel for the selected word, or the word at the cursor: ${hotkey}`
          : "Opens the synonym panel for the selected word, or the word at the cursor. No hotkey set yet."
      )
      .addButton((b) =>
        b.setButtonText(hotkey ? "Change" : "Set hotkey").onClick(() => {
          app.setting?.openTabById("hotkeys");
          const input = app.setting?.activeTab?.searchComponent?.inputEl;
          if (!input) return;
          input.value = this.plugin.manifest.name;
          input.dispatchEvent(new Event("input"));
        })
      );

    new Setting(containerEl)
      .setName("Open when selecting a word")
      .setDesc("Open the panel by itself when you double-click or drag-select a single word.")
      .addToggle((t) =>
        t.setValue(settings.showOnSelect).onChange(async (v) => {
          settings.showOnSelect = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Show in the right-click menu")
      .setDesc("Add “Synonyms for …” to the editor's context menu.")
      .addToggle((t) =>
        t.setValue(settings.showInMenu).onChange(async (v) => {
          settings.showInMenu = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl).setName("Results").setHeading();

    new Setting(containerEl)
      .setName("Number of results")
      .setDesc("How many words to fetch for each lookup.")
      .addSlider((s) =>
        s
          .setLimits(10, 50, 5)
          .setValue(settings.maxResults)
          .setDynamicTooltip()
          .onChange(async (v) => {
            settings.maxResults = v;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Topic tags")
      .setDesc(
        "Label results with related topics such as #allegiance or #mood. Clicking a tag " +
          "ranks the results towards that topic. Each lookup then makes one small extra " +
          "request per result."
      )
      .addToggle((t) =>
        t.setValue(settings.showTags).onChange(async (v) => {
          settings.showTags = v;
          await this.plugin.saveSettings();
        })
      );
  }
}
