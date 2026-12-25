import Dexie, { type Table } from "dexie";
import { createEmptyCard, FSRS, Rating, type Card } from "ts-fsrs";
import starterDeck from "../data/starterDeck.json";
import type {
  DictionaryCache,
  LexiCard,
  LexiEntry,
  LexiSetting,
  PersonalNote,
  SearchHistoryItem,
} from "../types/lexiscroll";

export class LexiScrollDatabase extends Dexie {
  entries!: Table<LexiEntry, string>;
  cards!: Table<LexiCard, string>;
  dictionaryCache!: Table<DictionaryCache, string>;
  personalNotes!: Table<PersonalNote, string>;
  settings!: Table<LexiSetting, string>;
  searchHistory!: Table<SearchHistoryItem, string>;

  constructor() {
    super("LexiScroll");
    this.version(1).stores({
      entries: "id, term, type, source, frequencyRank",
      cards: "entryId, saved, mastered, updatedAt",
      dictionaryCache: "term, cachedAt",
      personalNotes: "entryId, updatedAt",
      settings: "key",
      searchHistory: "term, openedAt",
    });
  }
}

export const db = new LexiScrollDatabase();

export async function seedDatabase(): Promise<void> {
  await db.entries.bulkPut(starterDeck as LexiEntry[]);

  const existingIds = new Set(await db.cards.toCollection().primaryKeys());
  const seedCards: LexiCard[] = (starterDeck as LexiEntry[])
    .filter((entry) => !existingIds.has(entry.id))
    .map((entry) => ({
      entryId: entry.id,
      fsrsCard: createEmptyCard(new Date()) as Card,
      saved: false,
      mastered: false,
      reviewCount: 0,
      updatedAt: Date.now(),
    }));

  if (seedCards.length > 0) {
    await db.cards.bulkPut(seedCards);
  }
}

export async function ensureLexiCard(
  entryId: string,
): Promise<LexiCard> {
  return db.transaction("rw", db.cards, async () => {
    const existing = await db.cards.get(entryId);
    if (existing) {
      return existing;
    }

    const card: LexiCard = {
      entryId,
      fsrsCard: createEmptyCard(new Date()) as Card,
      saved: false,
      mastered: false,
      reviewCount: 0,
      updatedAt: Date.now(),
    };
    await db.cards.add(card);
    return card;
  });
}

export async function gradeLexiCard(
  entryId: string,
  grade: "again" | "good",
): Promise<LexiCard | undefined> {
  const card = await db.cards.get(entryId);
  if (!card) {
    return undefined;
  }

  const scheduler = new FSRS();
  const result = scheduler.next(
    card.fsrsCard,
    new Date(),
    grade === "good" ? Rating.Good : Rating.Again,
  );

  const updated: LexiCard = {
    ...card,
    fsrsCard: result.card,
    reviewCount: card.reviewCount + 1,
    updatedAt: Date.now(),
  };
  await db.cards.put(updated);
  return updated;
}

export async function setLexiCardSaved(
  entryId: string,
  saved: boolean,
): Promise<LexiCard | undefined> {
  const card = await db.cards.get(entryId);
  if (!card) {
    return undefined;
  }

  const updated: LexiCard = {
    ...card,
    saved,
    updatedAt: Date.now(),
  };
  await db.cards.put(updated);
  return updated;
}

export async function toggleLexiCardMastered(
  entryId: string,
): Promise<LexiCard | undefined> {
  return db.transaction("rw", db.cards, async () => {
    const card = await db.cards.get(entryId);
    if (!card) {
      return undefined;
    }

    const wasMastered = card.mastered;
    const updated: LexiCard = {
      ...card,
      mastered: !wasMastered,
      ...(wasMastered
        ? {
            fsrsCard: createEmptyCard(new Date()) as Card,
            reviewCount: 0,
          }
        : {}),
      updatedAt: Date.now(),
    };
    await db.cards.put(updated);
    return updated;
  });
}

