import type { LexiEntry, LexiCard } from "../types/lexiscroll";
import {
  getDictionaryTermPrefix,
  normalizeDictionaryDefinition,
} from "./dictionaryApi";

export interface FeedFilter {
  scope: "for-you" | "saved" | "due" | "mastered";
  ratios?: {
    new: number;
    due: number;
    refresh: number;
  };
  batchSize?: number;
  excludeEntryIds?: ReadonlySet<string>;
}

export function shuffleFeedItems<T>(items: readonly T[]): T[] {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [result[index], result[swapIndex]] = [result[swapIndex], result[index]];
  }
  return result;
}

export function selectDiverseFeedEntries(
  candidates: LexiEntry[],
  recentlyShown: LexiEntry[],
  limit = Number.POSITIVE_INFINITY,
): LexiEntry[] {
  const seenPrefixes = new Set(
    recentlyShown
      .map((entry) => getDictionaryTermPrefix(entry.term))
      .filter(Boolean),
  );
  const accepted: LexiEntry[] = [];

  for (const candidate of shuffleFeedItems(candidates)) {
    const prefix = getDictionaryTermPrefix(candidate.term);
    if (!prefix || seenPrefixes.has(prefix)) {
      continue;
    }

    const definition = normalizeDictionaryDefinition(candidate.definition);
    const repeatsDefinition =
      definition.length > 0 &&
      accepted.some((entry) => {
        const priorDefinition = normalizeDictionaryDefinition(entry.definition);
        return (
          priorDefinition.length > 0 &&
          (definition === priorDefinition ||
            definition.includes(priorDefinition) ||
            priorDefinition.includes(definition))
        );
      });
    if (repeatsDefinition) {
      continue;
    }

    seenPrefixes.add(prefix);
    accepted.push(candidate);
    if (accepted.length >= limit) {
      break;
    }
  }

  return shuffleFeedItems(accepted);
}

function getBatchCounts(
  count: number,
  ratios: NonNullable<FeedFilter["ratios"]>,
): { new: number; due: number; refresh: number } {
  const total = ratios.new + ratios.due + ratios.refresh;
  if (total <= 0) {
    return { new: 0, due: 0, refresh: 0 };
  }

  const exact = {
    new: (count * ratios.new) / total,
    due: (count * ratios.due) / total,
    refresh: (count * ratios.refresh) / total,
  };
  const result = {
    new: Math.floor(exact.new),
    due: Math.floor(exact.due),
    refresh: Math.floor(exact.refresh),
  };
  let remainder = count - result.new - result.due - result.refresh;
  const byRemainder = (Object.keys(exact) as Array<keyof typeof exact>).sort(
    (left, right) =>
      exact[right] - Math.floor(exact[right]) -
      (exact[left] - Math.floor(exact[left])),
  );
  for (let index = 0; remainder > 0; index += 1, remainder -= 1) {
    result[byRemainder[index % byRemainder.length]] += 1;
  }
  return result;
}

function buildForYouBatch(
  entries: LexiEntry[],
  cardsByEntry: Map<string, LexiCard>,
  filter: FeedFilter,
): LexiEntry[] {
  const ratios = filter.ratios ?? { new: 60, due: 30, refresh: 10 };
  const totalRatio = ratios.new + ratios.due + ratios.refresh;
  const excluded = filter.excludeEntryIds ?? new Set<string>();
  const eligible = entries.filter(
    (entry) =>
      !excluded.has(entry.id) &&
      !cardsByEntry.get(entry.id)?.mastered,
  );
  if (eligible.length === 0) {
    return [];
  }

  const targetCount = Math.min(
    eligible.length,
    Math.max(1, Math.floor(filter.batchSize ?? 10)),
  );
  const newEntries = shuffleFeedItems(
    eligible.filter((entry) => {
      const card = cardsByEntry.get(entry.id);
      return !card || card.reviewCount === 0;
    }),
  );
  const dueEntries = eligible
    .filter((entry) => {
      const card = cardsByEntry.get(entry.id);
      return Boolean(
        card &&
          card.saved &&
          !card.mastered &&
          card.fsrsCard.due.getTime() <= Date.now(),
      );
    })
    .sort(
      (a, b) =>
        (cardsByEntry.get(a.id)?.fsrsCard.due.getTime() ?? 0) -
        (cardsByEntry.get(b.id)?.fsrsCard.due.getTime() ?? 0),
    );
  const refreshers = shuffleFeedItems(
    eligible.filter((entry) => {
      const card = cardsByEntry.get(entry.id);
      return (
        card !== undefined &&
        card.saved &&
        !card.mastered &&
        card.reviewCount > 0 &&
        card.fsrsCard.due.getTime() > Date.now()
      );
    }),
  );
  const counts = getBatchCounts(
    targetCount,
    totalRatio > 0 ? ratios : { new: 60, due: 30, refresh: 10 },
  );
  const selected: LexiEntry[] = [];
  const selectedIds = new Set<string>();
  const take = (pool: LexiEntry[], count: number) => {
    for (const entry of pool) {
      if (selected.length >= targetCount || selectedIds.has(entry.id)) {
        continue;
      }
      if (count <= 0) {
        break;
      }
      selected.push(entry);
      selectedIds.add(entry.id);
      count -= 1;
    }
  };

  take(dueEntries, counts.due);
  take(newEntries, counts.new);
  take(refreshers, counts.refresh);

  for (const entry of [...dueEntries, ...newEntries, ...refreshers]) {
    if (selected.length >= targetCount) {
      break;
    }
    if (!selectedIds.has(entry.id)) {
      selected.push(entry);
      selectedIds.add(entry.id);
    }
  }

  return selected;
}

export function buildFeedQueue(
  entries: LexiEntry[],
  cards: LexiCard[],
  filter: FeedFilter,
): LexiEntry[] {
  const filteredEntries = entries;
  const cardsByEntry = new Map(cards.map((card) => [card.entryId, card]));

  if (filter.scope === "saved") {
    return filteredEntries.filter((entry) => cardsByEntry.get(entry.id)?.saved);
  }
  if (filter.scope === "mastered") {
    return filteredEntries.filter((entry) => cardsByEntry.get(entry.id)?.mastered);
  }
  if (filter.scope === "due") {
    const now = Date.now();
    return filteredEntries
      .filter((entry) => {
        const card = cardsByEntry.get(entry.id);
        return card && card.saved && !card.mastered &&
          card.fsrsCard.due.getTime() <= now;
      })
      .sort((a, b) => {
        const aCard = cardsByEntry.get(a.id);
        const bCard = cardsByEntry.get(b.id);
        const aReviewed = (aCard?.reviewCount ?? 0) > 0;
        const bReviewed = (bCard?.reviewCount ?? 0) > 0;
        if (aReviewed !== bReviewed) {
          return aReviewed ? -1 : 1;
        }
        if (aReviewed) {
          const aDue = aCard?.fsrsCard.due.getTime() ?? 0;
          const bDue = bCard?.fsrsCard.due.getTime() ?? 0;
          return aDue - bDue;
        }
        const aUpdated = aCard?.updatedAt ?? 0;
        const bUpdated = bCard?.updatedAt ?? 0;
        return aUpdated - bUpdated ||
          (a.frequencyRank ?? Number.MAX_SAFE_INTEGER) -
            (b.frequencyRank ?? Number.MAX_SAFE_INTEGER);
      });
  }

  return buildForYouBatch(filteredEntries, cardsByEntry, filter);
}
