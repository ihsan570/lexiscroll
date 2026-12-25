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

function createDefaultLexiCard(entryId: string): LexiCard {
  return {
    entryId,
    fsrsCard: createEmptyCard(new Date()) as Card,
    saved: false,
    mastered: false,
    reviewCount: 0,
    updatedAt: Date.now(),
  };
}

async function getOrCreateLexiCard(entryId: string): Promise<LexiCard> {
  const existing = await db.cards.get(entryId);
  if (existing) {
    return existing;
  }

  const card = createDefaultLexiCard(entryId);
  await db.cards.put(card);
  return card;
}

export async function seedDatabase(): Promise<void> {
  await db.entries.bulkPut(starterDeck as LexiEntry[]);

  const existingIds = new Set(await db.cards.toCollection().primaryKeys());
  const seedCards: LexiCard[] = (starterDeck as LexiEntry[])
    .filter((entry) => !existingIds.has(entry.id))
    .map((entry) => createDefaultLexiCard(entry.id));

  if (seedCards.length > 0) {
    await db.cards.bulkPut(seedCards);
  }
}

export async function ensureLexiCard(
  entryId: string,
): Promise<LexiCard> {
  return db.transaction("rw", db.cards, async () => {
    return getOrCreateLexiCard(entryId);
  });
}

export async function upsertLexiEntries(
  entries: LexiEntry[],
): Promise<void> {
  await db.transaction("rw", db.entries, db.cards, async () => {
    for (const entry of entries) {
      await db.entries.put(entry);
      await getOrCreateLexiCard(entry.id);
    }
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

export async function toggleLexiCardSaved(
  entry: LexiEntry,
): Promise<LexiCard> {
  return db.transaction("rw", db.entries, db.cards, async () => {
    await db.entries.put(entry);
    const card = await getOrCreateLexiCard(entry.id);
    const updated: LexiCard = {
      ...card,
      saved: !card.saved,
      updatedAt: Date.now(),
    };
    await db.cards.put(updated);
    return updated;
  });
}

export async function toggleLexiCardMastered(
  entry: LexiEntry,
): Promise<LexiCard> {
  return db.transaction("rw", db.entries, db.cards, async () => {
    await db.entries.put(entry);
    const card = await getOrCreateLexiCard(entry.id);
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

