# Power Thesaurus for Obsidian

Press a hotkey on a word while you write, and a list of synonyms opens under it, laid out like [Power Thesaurus](https://www.powerthesaurus.org/). Pick one and it replaces the word with the same capitalisation, so *Oath* becomes *Vow* and *OATH* becomes *VOW*.

![The synonym panel open under the word "Oath"](docs/hero.png)

This is a rewrite of [mgmeyers' plugin](https://github.com/mgmeyers/obsidian-powerthesaurus) of the same name, which no longer works.

## Why it was rewritten

The original plugin got its results from powerthesaurus.org. That site now sits behind Cloudflare's bot protection, which turns away requests that don't come from a browser. The plugin also only worked with Obsidian's old editor, which was replaced in Obsidian 1.0.

The words now come from the free [Datamuse API](https://www.datamuse.com/api/), which needs no account or key. The panel still has a link to the word on powerthesaurus.org, which opens in your browser.

## Features

The panel opens for the selected word, or for the word at the cursor if nothing is selected. You can open it with a hotkey, from the command palette or from the right-click menu. If you want, it can also open by itself when you select a word with the mouse.

Datamuse also gets the words on either side of the one you look up, and uses them to rank the results. For "ran" in "she ran quickly", *hurried*, *sprinted* and *raced* come first, already in the past tense.

Each row shows a word, its part of speech and up to three topic tags. A green dot means a true synonym and a grey dot a word that is only related. Click a row to use that word, or click ⌄ to read its definitions. From there you can also look up the synonyms of that word, and go back with the arrow in the header. Whichever word you pick in the end replaces the one you started from.

Above the list there's a search box that filters the results, a button that sorts them from A to Z, and filters for single words or phrases and for nouns, verbs, adjectives and adverbs. Filters with nothing to show are greyed out.

The topic tags work like the ones on Power Thesaurus. Click a tag, in a row or in the row of tags above the list, and the results are ranked towards that topic. For *oath*, `#allegiance` brings *pledge*, *fealty* and *vow* to the top, and `#profanity` brings *cuss* and *expletive*. Click the tag again to go back. Datamuse has no tags of its own, so the plugin uses words that often appear near several of the results. Most of them are useful, but now and then one is odd.

The panel keeps the same size and layout while it's open. Results and tags fill in the space already set aside for them, and a faint pulse or a thin line above the list shows what is still loading, so nothing moves under the mouse.

## Keys

While the panel is open:

| Key | Does |
| --- | --- |
| <kbd>↑</kbd> / <kbd>↓</kbd> | move through the list |
| <kbd>Enter</kbd> or <kbd>Tab</kbd> | replace the word with the highlighted one |
| <kbd>→</kbd> | look up the synonyms of the highlighted word |
| <kbd>←</kbd> | go back |
| <kbd>Esc</kbd> | close the panel |

Any other key closes the panel and goes to the note as usual. To filter the list by typing, click the search box first. <kbd>Enter</kbd> in the search box picks the first match.

## Settings

The settings tab shows the command's hotkey, with a button that opens Obsidian's hotkey settings at the right command. The plugin doesn't set a hotkey for you.

The panel only opens by itself when you select a word if you turn on *Open when selecting a word*. This works for a single word selected by double-clicking or dragging. You can also take the entry out of the right-click menu, change how many results are fetched (10 to 50, 30 by default), and turn off the topic tags. Tags cost one small extra request to Datamuse for each result, and are cached for as long as Obsidian is open.

## Commands

- *Show synonyms for selection or word at cursor*

## Install

The simplest way is [BRAT](https://github.com/TfTHacker/obsidian42-brat): add `fogo5/obsidian-powerthesaurus` as a beta plugin, and BRAT will keep it updated.

To install by hand, download `main.js`, `manifest.json` and `styles.css` from the latest release, or build them yourself (`npm install && npm run build`, output in `dist/`). Copy them into `<vault>/.obsidian/plugins/obsidian-powerthesaurus/`, then enable *Power Thesaurus* under *Settings → Community plugins*.

The build can also install the plugin for you. `VAULT="/path/to/vault" npm run deploy` builds it and copies it into that vault, and `npm run dev` does the same every time a file changes. If you don't want to type the path each time, put it in a `.vault` file in the repo folder, which git ignores.

The plugin isn't marked desktop-only, but so far it has only been tried on desktop.

---

Large language models were used to help write this project, including the code and this documentation.
