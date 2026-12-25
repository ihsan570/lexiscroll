import { db, upsertLexiEntries } from "../db/database";
import type { LexiEntry, WordMeaning } from "../types/lexiscroll";

interface FreeDictionaryDefinition {
  definition: string;
  example?: string;
  synonyms?: string[];
  antonyms?: string[];
}

interface FreeDictionaryMeaning {
  partOfSpeech: string;
  phonetic?: string;
  definitions: FreeDictionaryDefinition[];
  synonyms?: string[];
  antonyms?: string[];
}

interface FreeDictionaryResponse {
  word: string;
  phonetic?: string;
  phonetics?: Array<{ text?: string }>;
  meanings: FreeDictionaryMeaning[];
}

interface DatamuseResult {
  word: string;
  tags?: string[];
}

export function normalizeDictionaryTerm(term: string): string {
  return term.normalize("NFKC").toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function getDictionaryTermPrefix(term: string): string {
  const normalized = normalizeDictionaryTerm(term);
  const length = Math.min(normalized.length, 5);
  return length === 0 ? "" : `${length}:${normalized.slice(0, 5)}`;
}

export function normalizeDictionaryDefinition(definition: string): string {
  return definition
    .normalize("NFKC")
    .replace(/\([^)]*\)/g, " ")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isDatamuseResult(value: unknown): value is DatamuseResult {
  if (typeof value !== "object" || value === null || !("word" in value)) {
    return false;
  }
  return (
    typeof value.word === "string" &&
    (!("tags" in value) ||
      (Array.isArray(value.tags) &&
        value.tags.every((tag) => typeof tag === "string")))
  );
}

async function fetchDatamuseResults(
  url: string,
  signal?: AbortSignal,
): Promise<DatamuseResult[]> {
  const controller = new AbortController();
  const abortRequest = () => controller.abort();
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 5_000);

  if (signal?.aborted) {
    controller.abort();
  } else {
    signal?.addEventListener("abort", abortRequest, { once: true });
  }

  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) {
      throw new Error(`Datamuse lookup failed with HTTP ${response.status}.`);
    }

    const payload: unknown = await response.json();
    if (!Array.isArray(payload)) {
      throw new Error("Datamuse returned an invalid response.");
    }
    return payload.filter(isDatamuseResult);
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      if (signal?.aborted) {
        throw new Error("Datamuse lookup was cancelled.");
      }
      if (timedOut) {
        throw new Error("Datamuse lookup timed out after 5 seconds.");
      }
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abortRequest);
  }
}

function uniqueRelatedTerms(terms: string[], entryTerm: string): string[] {
  const excluded = normalizeDictionaryTerm(entryTerm);
  const unique = new Map<string, string>();
  for (const candidate of terms) {
    const term = candidate.trim();
    const key = normalizeDictionaryTerm(term);
    if (key && key !== excluded && !unique.has(key)) {
      unique.set(key, term);
    }
  }
  return [...unique.values()].slice(0, 8);
}

export async function enrichDictionaryEntry(
  entry: LexiEntry,
  signal?: AbortSignal,
): Promise<LexiEntry> {
  if (entry.source !== "api") {
    return entry;
  }

  const currentRelated = uniqueRelatedTerms(entry.related ?? [], entry.term);
  const needsRelated = currentRelated.length < 3;
  const needsFrequency = entry.frequencyRank == null;
  if (!needsRelated && !needsFrequency) {
    return entry;
  }

  const relatedUrl =
    `https://api.datamuse.com/words?ml=${encodeURIComponent(entry.term)}&max=8`;
  const frequencyUrl =
    `https://api.datamuse.com/words?sp=${encodeURIComponent(entry.term)}&md=f&max=1`;
  const [relatedResults, frequencyResults] = await Promise.all([
    needsRelated
      ? fetchDatamuseResults(relatedUrl, signal).catch((error: unknown) => {
          if (signal?.aborted) {
            throw error;
          }
          console.error(`Could not fetch related terms for "${entry.term}".`, error);
          return [];
        })
      : Promise.resolve([]),
    needsFrequency
      ? fetchDatamuseResults(frequencyUrl, signal).catch((error: unknown) => {
          if (signal?.aborted) {
            throw error;
          }
          console.error(`Could not fetch frequency for "${entry.term}".`, error);
          return [];
        })
      : Promise.resolve([]),
  ]);

  const related = needsRelated
    ? uniqueRelatedTerms(
        [...currentRelated, ...relatedResults.map((result) => result.word)],
        entry.term,
      )
    : currentRelated;
  const frequencyTag = frequencyResults[0]?.tags?.find((tag) =>
    /^f:\d+(?:\.\d+)?$/i.test(tag),
  );
  const frequencyRank =
    frequencyTag === undefined
      ? entry.frequencyRank
      : Number(frequencyTag.slice(2));
  const relatedChanged =
    needsRelated &&
    (related.length !== (entry.related?.length ?? 0) ||
      related.some((term, index) => term !== entry.related?.[index]));
  const frequencyChanged =
    entry.frequencyRank == null && frequencyRank !== undefined;

  return relatedChanged || frequencyChanged
    ? {
        ...entry,
        ...(needsRelated ? { related } : {}),
        ...(frequencyChanged ? { frequencyRank } : {}),
      }
    : entry;
}

function isFreeDictionaryResponse(
  value: unknown,
): value is FreeDictionaryResponse {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const response = value as Record<string, unknown>;
  return (
    typeof response.word === "string" &&
    Array.isArray(response.meanings) &&
    response.meanings.every((meaning: unknown) => {
      if (typeof meaning !== "object" || meaning === null) {
        return false;
      }
      const item = meaning as Record<string, unknown>;
      return (
        typeof item.partOfSpeech === "string" &&
        Array.isArray(item.definitions) &&
        item.definitions.every(
          (definition: unknown) =>
            typeof definition === "object" &&
            definition !== null &&
            typeof (definition as Record<string, unknown>).definition === "string",
        )
      );
    })
  );
}

async function fetchWordFromApi(
  term: string,
  signal?: AbortSignal,
): Promise<FreeDictionaryResponse[] | null> {
  const controller = new AbortController();
  const abortRequest = () => controller.abort();
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 8_000);

  if (signal?.aborted) {
    controller.abort();
  } else {
    signal?.addEventListener("abort", abortRequest, { once: true });
  }

  try {
    const response = await fetch(
      `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(term)}`,
      { signal: controller.signal },
    );
    if (response.status === 404) {
      return null;
    }
    if (!response.ok) {
      throw new Error(`Dictionary lookup failed with HTTP ${response.status}.`);
    }

    const payload: unknown = await response.json();
    if (!Array.isArray(payload)) {
      throw new Error("The online dictionary returned an invalid response.");
    }
    return payload.filter(isFreeDictionaryResponse);
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      if (signal?.aborted) {
        throw new Error("Dictionary lookup was cancelled.");
      }
      if (timedOut) {
        throw new Error("The online dictionary request timed out after 8 seconds.");
      }
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abortRequest);
  }
}

export async function fetchDictionaryEntry(
  term: string,
  signal?: AbortSignal,
  options: { persist?: boolean } = {},
): Promise<LexiEntry | null> {
  const shouldPersist = options.persist !== false;
  const normalizedTerm = term.trim().toLowerCase();
  if (!normalizedTerm) {
    return null;
  }

  const cached = await db.dictionaryCache.get(normalizedTerm);
  if (cached) {
    const entry = await enrichDictionaryEntry(cached.entry, signal);
    if (shouldPersist) {
      await upsertLexiEntries([entry]);
    }
    if (shouldPersist && entry !== cached.entry) {
      await db.dictionaryCache.put({
        ...cached,
        entry,
        cachedAt: Date.now(),
      });
    }
    return entry;
  }

  const bundled = await db.entries.where("term").equals(normalizedTerm).first();
  if (bundled?.source === "bundled") {
    return bundled;
  }

  const payload = await fetchWordFromApi(normalizedTerm, signal);
  if (!payload) {
    return null;
  }
  const first = payload[0];
  if (!first) {
    return null;
  }

  const meanings: WordMeaning[] = first.meanings.map((meaning) => ({
    partOfSpeech: meaning.partOfSpeech,
    phonetic: meaning.phonetic,
    definitions: meaning.definitions.map((definition) => ({
      definition: definition.definition,
      example: definition.example,
      synonyms: [
        ...new Set([
          ...(definition.synonyms ?? []),
          ...(meaning.synonyms ?? []),
        ]),
      ],
    })),
  }));

  const primary = meanings[0];
  const primaryDefinition = primary?.definitions[0];
  if (!primary || !primaryDefinition) {
    return null;
  }

  const phonetic =
    first.phonetic ?? first.phonetics?.find((item) => item.text)?.text;
  const relatedTerms = new Map<string, string>();
  for (const synonym of meanings.flatMap((meaning) =>
    meaning.definitions.flatMap((definition) => definition.synonyms ?? []),
  )) {
    const term = synonym.trim();
    const key = normalizeDictionaryTerm(term);
    if (key && !relatedTerms.has(key)) {
      relatedTerms.set(key, term);
    }
  }

  const entry: LexiEntry = {
    id: `api-${normalizedTerm}`,
    term: normalizedTerm,
    type: "word",
    phonetic,
    partOfSpeech: primary.partOfSpeech,
    definition: primaryDefinition.definition,
    meanings,
    examples: meanings
      .flatMap((meaning) => meaning.definitions.map((item) => item.example))
      .filter((example): example is string => Boolean(example)),
    tags: [],
    related: [...relatedTerms.values()].slice(0, 8),
    source: "api",
  };

  if (shouldPersist) {
    await upsertLexiEntries([entry]);
    await db.dictionaryCache.put({
      term: normalizedTerm,
      entry,
      cachedAt: Date.now(),
    });
  }

  const enrichedEntry = await enrichDictionaryEntry(entry, signal);
  if (shouldPersist && enrichedEntry !== entry) {
    await upsertLexiEntries([enrichedEntry]);
    await db.dictionaryCache.put({
      term: normalizedTerm,
      entry: enrichedEntry,
      cachedAt: Date.now(),
    });
  }

  return enrichedEntry;
}

export async function cacheDictionaryEntries(
  entries: LexiEntry[],
): Promise<void> {
  if (entries.length === 0) {
    return;
  }
  await db.dictionaryCache.bulkPut(
    entries.map((entry) => ({
      term: entry.term.trim().toLowerCase(),
      entry,
      cachedAt: Date.now(),
    })),
  );
}
