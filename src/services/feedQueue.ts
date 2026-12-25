import type { LexiEntry, LexiEntryType, LexiCard } from "../types/lexiscroll";

export interface FeedFilter {
  scope: "for-you" | "saved" | "due" | "mastered";
  type?: LexiEntryType;
  ratios?: {
    new: number;
    due: number;
    refresh: number;
  };
}

function shuffle<T>(items: T[]): T[] {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [result[index], result[swapIndex]] = [result[swapIndex], result[index]];
  }
  return result;
}

function takeIds(
  entries: LexiEntry[],
  count: number,
): LexiEntry[] {
  return entries.slice(0, Math.max(0, count));
}

export function buildFeedQueue(
  entries: LexiEntry[],
  cards: LexiCard[],
  filter: FeedFilter,
): LexiEntry[] {
  const filteredEntries =
    filter.type && filter.type !== undefined
      ? entries.filter((entry) => entry.type === filter.type)
      : entries;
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
        return card && card.reviewCount > 0 && !card.mastered &&
          card.fsrsCard.due.getTime() <= now;
      })
      .sort((a, b) => {
        const aDue = cardsByEntry.get(a.id)?.fsrsCard.due.getTime() ?? 0;
        const bDue = cardsByEntry.get(b.id)?.fsrsCard.due.getTime() ?? 0;
        return aDue - bDue;
      });
  }

  const ratios = filter.ratios ?? { new: 60, due: 30, refresh: 10 };
  const totalRatio = ratios.new + ratios.due + ratios.refresh;
  const eligibleEntries = filteredEntries.filter(
    (entry) => !cardsByEntry.get(entry.id)?.mastered,
  );
  const targetCount = eligibleEntries.length;

  const newEntries = eligibleEntries
    .filter((entry) => {
      const card = cardsByEntry.get(entry.id);
      return !card || card.reviewCount === 0;
    })
    .sort((a, b) => (a.frequencyRank ?? Number.MAX_SAFE_INTEGER) -
      (b.frequencyRank ?? Number.MAX_SAFE_INTEGER));

  const dueEntries = eligibleEntries
    .filter((entry) => {
      const card = cardsByEntry.get(entry.id);
      return card && card.reviewCount > 0 &&
        card.fsrsCard.due.getTime() <= Date.now();
    })
    .sort((a, b) => {
      const aDue = cardsByEntry.get(a.id)?.fsrsCard.due.getTime() ?? 0;
      const bDue = cardsByEntry.get(b.id)?.fsrsCard.due.getTime() ?? 0;
      return aDue - bDue;
    });

  const refreshers = shuffle(
    eligibleEntries.filter((entry) => !newEntries.includes(entry) &&
      !dueEntries.includes(entry) &&
      !cardsByEntry.get(entry.id)?.mastered),
  );

  const newCount = totalRatio > 0
    ? Math.round((targetCount * ratios.new) / totalRatio)
    : 0;
  const dueCount = totalRatio > 0
    ? Math.round((targetCount * ratios.due) / totalRatio)
    : 0;
  const refreshCount = totalRatio > 0
    ? Math.max(0, targetCount - newCount - dueCount)
    : 0;

  const queue = [
    ...takeIds(newEntries, newCount),
    ...takeIds(dueEntries, dueCount),
    ...takeIds(refreshers, refreshCount),
  ];

  const selectedIds = new Set(queue.map((entry) => entry.id));
  const remaining = eligibleEntries
    .filter((entry) => !selectedIds.has(entry.id))
    .sort((a, b) => (a.frequencyRank ?? Number.MAX_SAFE_INTEGER) -
      (b.frequencyRank ?? Number.MAX_SAFE_INTEGER));

  queue.push(...takeIds(remaining, targetCount - queue.length));
  return queue.slice(0, targetCount);
}
