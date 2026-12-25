import { db } from "../db/database";
import type { LexiEntry } from "../types/lexiscroll";

export interface SearchSuggestion {
  term: string;
  type: LexiEntry["type"];
  localEntry?: LexiEntry;
  status: "mastered" | "learning" | "saved" | "cached" | "cloud";
}

interface DatamuseSuggestion {
  word: string;
  score?: number;
}

export async function searchLexiScroll(query: string): Promise<SearchSuggestion[]> {
  const normalized = query.trim().toLowerCase();
  if (!normalized) {
    return [];
  }

  const local = await db.entries
    .filter(
      (entry) =>
        entry.term.toLowerCase().includes(normalized) ||
        Boolean(
          entry.aliases?.some((alias) =>
            alias.toLowerCase().includes(normalized),
          ),
        ),
    )
    .limit(10)
    .toArray();

  const datamuseSuggestions: DatamuseSuggestion[] = [];
  try {
    const response = await fetch(
      `https://api.datamuse.com/sug?s=${encodeURIComponent(normalized)}&max=10`,
    );
    if (response.ok) {
      datamuseSuggestions.push(...((await response.json()) as DatamuseSuggestion[]));
    }
  } catch {
    // Offline search intentionally falls back to local entries.
  }

  const suggestions = new Map<string, SearchSuggestion>();

  for (const entry of local) {
    const aliasMatch = entry.aliases?.find((alias) =>
      alias.toLowerCase().includes(normalized),
    );
    const matchedTerm = entry.term.toLowerCase().includes(normalized)
      ? entry.term
      : aliasMatch ?? entry.term;
    suggestions.set(matchedTerm.toLowerCase(), {
      term: matchedTerm,
      type: entry.type,
      localEntry: entry,
      status: "cached",
    });
  }

  for (const suggestion of datamuseSuggestions) {
    const term = suggestion.word.trim();
    const key = term.toLowerCase();
    if (!term || suggestions.has(key)) {
      continue;
    }
    suggestions.set(key, {
      term,
      type: "word",
      status: "cloud",
    });
  }

  const suggestionsList = [...suggestions.values()];
  await Promise.all(
    suggestionsList.map(async (suggestion) => {
      if (suggestion.localEntry) {
        const card = await db.cards.get(suggestion.localEntry.id);
        if (card?.mastered) {
          suggestion.status = "mastered";
        } else if (card?.saved) {
          suggestion.status = "saved";
        } else if ((card?.reviewCount ?? 0) > 0) {
          suggestion.status = "learning";
        }
      }
    }),
  );

  return suggestionsList.slice(0, 12);
}
