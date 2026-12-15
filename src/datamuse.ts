import { requestUrl } from "obsidian";

export interface Entry {
  term: string;
  /** Parts of speech reported by Datamuse: n, v, adj, adv. */
  partsOfSpeech: string[];
  /** True when Datamuse marks the word as a strict (WordNet) synonym. */
  isSynonym: boolean;
  definitions: { pos: string; text: string }[];
}

/** Words on either side of the looked-up word, used by Datamuse for ranking. */
export interface Context {
  lc?: string;
  rc?: string;
}

export interface Tags {
  /** Most common tags across all results, for the filter bar. */
  top: string[];
  /** Up to three tags per result word. */
  byTerm: Map<string, string[]>;
}

interface DatamuseWord {
  word: string;
  tags?: string[];
  defs?: string[];
}

const API_URL = "https://api.datamuse.com/words";
const POS_TAGS = new Set(["n", "v", "adj", "adv"]);
const WORD = String.raw`[\p{L}\p{N}'’-]+`;
const LEFT_CONTEXT = new RegExp(`(${WORD})\\s+$`, "u");
const RIGHT_CONTEXT = new RegExp(`^\\s+(${WORD})`, "u");
// Frequent but meaningless "trigger" words that would otherwise become tags.
const TAG_STOPLIST = new Set([
  "thee", "thou", "thy", "thine", "ye", "whoever", "whom", "whose", "unto",
  "noun", "nouns", "verb", "verbs", "adjective", "adjectives", "adverb", "adverbs",
  "synonym", "synonyms", "word", "words", "meaning", "plural", "phrase", "phrases",
]);

async function query(params: Record<string, string | undefined>): Promise<DatamuseWord[]> {
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) search.set(k, v);
  const res = await requestUrl({ url: `${API_URL}?${search}` });
  return res.json as DatamuseWord[];
}

/**
 * Only whitespace may separate the context words from the term; punctuation
 * counts as a clause break.
 */
export function getContext(line: string, from: number, to: number): Context {
  return {
    lc: line.slice(0, from).match(LEFT_CONTEXT)?.[1],
    rc: line.slice(to).match(RIGHT_CONTEXT)?.[1],
  };
}

/**
 * Words with a similar meaning ("means like"), ranked using the sentence
 * context and, optionally, a topic word that steers towards one sense.
 */
export async function search(
  term: string,
  { context = {}, topic, max }: { context?: Context; topic?: string | null; max: number }
): Promise<Entry[]> {
  const words = await query({
    ml: term,
    md: "dp",
    max: String(max),
    lc: context.lc,
    rc: context.rc,
    topics: topic ?? undefined,
  });
  const lowerTerm = term.toLowerCase();

  return words
    .filter((w) => w.word.toLowerCase() !== lowerTerm)
    .map((w) => {
      const tags = (w.tags ?? []).map((t) => t.toLowerCase());
      return {
        term: w.word,
        partsOfSpeech: tags.filter((t) => POS_TAGS.has(t)),
        isSynonym: tags.includes("syn"),
        definitions: (w.defs ?? []).map((d) => {
          const [pos, text] = d.split("\t");
          return { pos, text: text?.trim() ?? pos };
        }),
      };
    });
}

const triggerCache = new Map<string, Promise<string[]>>();

/** Words statistically associated with `word` in text ("triggers"). */
function getTriggers(word: string): Promise<string[]> {
  let result = triggerCache.get(word);
  if (!result) {
    // md=p marks proper nouns ("prop"); names make poor topic tags.
    result = query({ rel_trg: word, md: "p", max: "30" })
      .then((ws) => ws.filter((w) => !w.tags?.includes("prop")).map((w) => w.word))
      .catch(() => {
        triggerCache.delete(word);
        return [];
      });
    triggerCache.set(word, result);
  }
  return result;
}

/** Runs `fn` over `items` with at most `limit` calls in flight. */
async function mapLimited<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>) {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

const variants = (w: string) => {
  const l = w.toLowerCase();
  return [l, `${l}s`, `${l}es`, l.replace(/e?s$/, "")];
};

/**
 * Datamuse has no topic tags like Power Thesaurus, so approximate them: a
 * word associated with several of the results (e.g. "allegiance" for pledge,
 * vow and affirmation) works as a label for that group of meanings.
 */
export async function getTags(term: string, entries: Entry[], maxTop = 8): Promise<Tags> {
  const terms = entries.map((e) => e.term);
  const triggers = await mapLimited(terms, 4, getTriggers);

  const excluded = new Set([term, ...terms].flatMap(variants));
  const counts = new Map<string, number>();
  const lists = triggers.map((list) => {
    const kept = [...new Set(list.map((t) => t.toLowerCase()))].filter(
      (t) => !excluded.has(t) && !TAG_STOPLIST.has(t) && !t.includes(" ")
    );
    for (const t of kept) counts.set(t, (counts.get(t) ?? 0) + 1);
    return kept;
  });

  const shared = (t: string) => (counts.get(t) ?? 0) >= 2;
  const byCount = (a: string, b: string) => counts.get(b)! - counts.get(a)!;

  const byTerm = new Map<string, string[]>();
  lists.forEach((list, i) => byTerm.set(terms[i], list.filter(shared).sort(byCount).slice(0, 3)));

  const top = [...counts.keys()].filter(shared).sort(byCount).slice(0, maxTop);
  return { top, byTerm };
}
