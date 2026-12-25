import { createEmptyCard, type Card } from "ts-fsrs";
import { db } from "../db/database";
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
): Promise<LexiEntry | null> {
  const normalizedTerm = term.trim().toLowerCase();
  if (!normalizedTerm) {
    return null;
  }

  const cached = await db.dictionaryCache.get(normalizedTerm);
  if (cached) {
    return cached.entry;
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
      synonyms: definition.synonyms ?? meaning.synonyms,
    })),
  }));

  const primary = meanings[0];
  const primaryDefinition = primary?.definitions[0];
  if (!primary || !primaryDefinition) {
    return null;
  }

  const phonetic =
    first.phonetic ?? first.phonetics?.find((item) => item.text)?.text;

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
    related: meanings.flatMap((meaning) =>
      meaning.definitions.flatMap((item) => item.synonyms ?? []),
    ).slice(0, 12),
    source: "api",
  };

  await db.transaction(
    "rw",
    db.entries,
    db.cards,
    db.dictionaryCache,
    async () => {
    await db.entries.put(entry);
    if (!(await db.cards.get(entry.id))) {
      await db.cards.add({
        entryId: entry.id,
        fsrsCard: createEmptyCard(new Date()) as Card,
        saved: false,
        mastered: false,
        reviewCount: 0,
        updatedAt: Date.now(),
      });
    }
    await db.dictionaryCache.put({
      term: normalizedTerm,
      entry,
      cachedAt: Date.now(),
    });
    },
  );

  return entry;
}
