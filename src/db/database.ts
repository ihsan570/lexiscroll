import Dexie, { type Table } from "dexie";
import { createEmptyCard, FSRS, Rating, type Card } from "ts-fsrs";
import starterDeck from "../data/starterDeck.json";
import type {
  DictionaryCache,
  LexiCard,
  LexiEntry,
  LexiPhotoLookup,
  LexiSetting,
  PersonalNote,
  SearchHistoryItem,
} from "../types/lexiscroll";
import {
  getWordStem,
  mergeWordForm,
  wordStemsMatch,
} from "../utils/wordForms";

export class LexiScrollDatabase extends Dexie {
  entries!: Table<LexiEntry, string>;
  cards!: Table<LexiCard, string>;
  dictionaryCache!: Table<DictionaryCache, string>;
  photos!: Table<LexiPhotoLookup, string>;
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
    this.version(2).stores({
      entries: "id, term, type, source, frequencyRank",
      cards: "entryId, saved, mastered, updatedAt",
      dictionaryCache: "term, cachedAt",
      photos: "entryId, term, fetchedAt",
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

export interface WordFamilyMergeResult {
  entry?: LexiEntry;
  changed: boolean;
}

async function mergeWordFamilyEntriesInTransaction(
  entryId: string,
  fallbackEntry?: LexiEntry,
): Promise<WordFamilyMergeResult> {
  const storedRequest = await db.entries.get(entryId);
  const requested = storedRequest ?? fallbackEntry;
  if (!requested || requested.term.includes(" ") || !getWordStem(requested.term)) {
    return { entry: requested, changed: false };
  }

  const family = (await db.entries.toArray())
    .filter((entry) => !entry.term.includes(" "))
    .filter((entry) => wordStemsMatch(entry.term, requested.term));
  if (!storedRequest && family.length === 1) {
    return { entry: family[0], changed: false };
  }
  if (family.length < 2) {
    return { entry: requested, changed: false };
  }

  const [canonical, ...duplicates] = family.sort(
    (left, right) =>
      left.term.length - right.term.length ||
      (right.forms?.length ?? 0) - (left.forms?.length ?? 0) ||
      (left.frequencyRank ?? Number.POSITIVE_INFINITY) -
        (right.frequencyRank ?? Number.POSITIVE_INFINITY) ||
      left.term.localeCompare(right.term),
  );
  if (!canonical) {
    return { entry: requested, changed: false };
  }

  const mergedEntry = duplicates.reduce(
    (current, duplicate) => mergeWordForm(current, duplicate),
    canonical,
  );
  const familyIds = family.map((entry) => entry.id);
  const photoLookups = await db.photos.bulkGet(familyIds);
  const photoCandidates = family.flatMap((entry, index) => {
    const lookup = photoLookups[index];
    const photo =
      entry.photo !== undefined ? entry.photo : lookup?.photo;
    if (photo === undefined) {
      return [];
    }
    return [{
      photo,
      fetchedAt: photo?.fetchedAt ?? lookup?.fetchedAt ?? 0,
    }];
  });
  const selectedPhoto =
    photoCandidates
      .filter((candidate) => candidate.photo !== null && !("noMatch" in candidate.photo))
      .sort((left, right) => right.fetchedAt - left.fetchedAt)[0] ??
    photoCandidates
      .filter((candidate) => candidate.photo !== null)
      .sort((left, right) => right.fetchedAt - left.fetchedAt)[0] ??
    photoCandidates[0];
  const mergedEntryWithPhoto = selectedPhoto
    ? { ...mergedEntry, photo: selectedPhoto.photo }
    : mergedEntry;
  await db.entries.put(mergedEntryWithPhoto);
  if (selectedPhoto) {
    await db.photos.put({
      entryId: canonical.id,
      term: canonical.term,
      photo: selectedPhoto.photo,
      fetchedAt: selectedPhoto.fetchedAt,
    });
  }

  const familyCards = (await db.cards.bulkGet(familyIds)).filter(
    (card): card is LexiCard => card !== undefined,
  );
  const cardWithMostProgress = [...familyCards].sort(
    (left, right) =>
      right.reviewCount - left.reviewCount ||
      right.updatedAt - left.updatedAt,
  )[0];
  const baseCard =
    cardWithMostProgress ?? (await getOrCreateLexiCard(canonical.id));
  const saved = familyCards.some((card) => card.saved);
  const mastered = familyCards.some((card) => card.mastered);
  await db.cards.put({
    ...baseCard,
    entryId: canonical.id,
    saved,
    mastered,
    reviewCount: Math.max(0, ...familyCards.map((card) => card.reviewCount)),
    updatedAt: Math.max(Date.now(), ...familyCards.map((card) => card.updatedAt)),
  });

  const duplicateIds = duplicates.map((entry) => entry.id);
  const notes = (await db.personalNotes.bulkGet(familyIds)).filter(
    (note): note is NonNullable<typeof note> => note !== undefined,
  );
  const latestNote = [...notes].sort(
    (left, right) => right.updatedAt - left.updatedAt,
  )[0];
  if (latestNote) {
    await db.personalNotes.put({ ...latestNote, entryId: canonical.id });
  }

  const caches = await db.dictionaryCache.toArray();
  const familyIdSet = new Set(familyIds);
  const relatedCaches = caches
    .filter((cache) => familyIdSet.has(cache.entry.id))
    .map((cache) => ({ ...cache, entry: mergedEntryWithPhoto }));
  if (relatedCaches.length > 0) {
    await db.dictionaryCache.bulkPut(relatedCaches);
  }

  await Promise.all([
    db.entries.bulkDelete(duplicateIds),
    db.cards.bulkDelete(duplicateIds),
    db.personalNotes.bulkDelete(duplicateIds),
    db.photos.bulkDelete(duplicateIds),
  ]);
  return { entry: mergedEntryWithPhoto, changed: true };
}

export async function mergeWordFamilyEntries(
  entryId: string,
): Promise<WordFamilyMergeResult> {
  return db.transaction(
    "rw",
    db.entries,
    db.cards,
    db.dictionaryCache,
    db.photos,
    db.personalNotes,
    () => mergeWordFamilyEntriesInTransaction(entryId),
  );
}

export async function seedDatabase(): Promise<void> {
  const starterEntries = starterDeck as LexiEntry[];
  const existingEntries = await db.entries.bulkGet(
    starterEntries.map((entry) => entry.id),
  );
  await db.entries.bulkPut(
    starterEntries.map((entry, index) => {
      const existing = existingEntries[index];
      if (!existing) {
        return entry;
      }
      const savedPhoto =
        existing.photo === undefined ? {} : { photo: existing.photo };
      if (
        entry.term.includes(" ") ||
        existing?.term.includes(" ") ||
        (!existing.forms && !existing.aliases && !existing.familyFetched)
      ) {
        return { ...entry, ...savedPhoto };
      }
      return {
        ...entry,
        ...savedPhoto,
        ...(existing.forms ? { forms: existing.forms } : {}),
        ...(existing.aliases ? { aliases: existing.aliases } : {}),
        ...(existing.familyFetched ? { familyFetched: true } : {}),
      };
    }),
  );
  const photoLookups: LexiPhotoLookup[] = existingEntries.flatMap((entry) =>
    entry?.photo === undefined
      ? []
      : [{
          entryId: entry.id,
          term: entry.term,
          photo: entry.photo,
          fetchedAt: entry.photo?.fetchedAt ?? Date.now(),
        }],
  );
  if (photoLookups.length > 0) {
    await db.photos.bulkPut(photoLookups);
  }

  const existingIds = new Set(await db.cards.toCollection().primaryKeys());
  const seedCards: LexiCard[] = starterEntries
    .filter((entry) => !existingIds.has(entry.id))
    .map((entry) => createDefaultLexiCard(entry.id));

  if (seedCards.length > 0) {
    await db.cards.bulkPut(seedCards);
  }
}

export async function cleanupCachedOnlineEntries(): Promise<number> {
  return db.transaction(
    "rw",
    db.entries,
    db.cards,
    db.dictionaryCache,
    db.photos,
    db.personalNotes,
    async () => {
      const onlineEntries = await db.entries
        .where("source")
        .equals("api")
        .toArray();
      const ids = onlineEntries.map((entry) => entry.id);
      if (ids.length === 0) {
        return 0;
      }

      const [cards, notes] = await Promise.all([
        db.cards.bulkGet(ids),
        db.personalNotes.bulkGet(ids),
      ]);
      const removableIds = onlineEntries.flatMap((entry, index) => {
        const card = cards[index];
        const hasProgress =
          card?.saved ||
          card?.mastered ||
          (card !== undefined && card.reviewCount !== 0) ||
          (card?.fsrsCard.reps ?? 0) !== 0 ||
          notes[index] !== undefined;
        return hasProgress ? [] : [entry.id];
      });
      if (removableIds.length === 0) {
        return 0;
      }

      const removableIdSet = new Set(removableIds);
      const cacheTerms = (await db.dictionaryCache.toArray())
        .filter((cache) => removableIdSet.has(cache.entry.id))
        .map((cache) => cache.term);
      await Promise.all([
        db.entries.bulkDelete(removableIds),
        db.cards.bulkDelete(removableIds),
        db.dictionaryCache.bulkDelete(cacheTerms),
        db.photos.bulkDelete(removableIds),
      ]);
      return removableIds.length;
    },
  );
}

export async function resetDatabase(): Promise<void> {
  const starterEntries = starterDeck as LexiEntry[];
  await db.transaction(
    "rw",
    [
      db.entries,
      db.cards,
      db.dictionaryCache,
      db.photos,
      db.personalNotes,
      db.settings,
      db.searchHistory,
    ],
    async () => {
      await Promise.all([
        db.entries.clear(),
        db.cards.clear(),
        db.dictionaryCache.clear(),
        db.photos.clear(),
        db.personalNotes.clear(),
        db.settings.clear(),
        db.searchHistory.clear(),
      ]);
      await db.entries.bulkPut(starterEntries);
      await db.cards.bulkPut(
        starterEntries.map((entry) => createDefaultLexiCard(entry.id)),
      );
    },
  );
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
  await db.transaction(
    "rw",
    db.entries,
    db.cards,
    db.dictionaryCache,
    db.photos,
    db.personalNotes,
    async () => {
      for (const entry of entries) {
        const existing = await db.entries.get(entry.id);
        const existingPhoto =
          existing?.photo !== undefined
            ? existing.photo
            : (await db.photos.get(entry.id))?.photo;
        const persistedEntry =
          entry.photo === undefined && existingPhoto !== undefined
            ? { ...entry, photo: existingPhoto }
            : entry;
        await db.entries.put(persistedEntry);
        if (persistedEntry.photo !== undefined) {
          await db.photos.put({
            entryId: persistedEntry.id,
            term: persistedEntry.term,
            photo: persistedEntry.photo,
            fetchedAt: persistedEntry.photo?.fetchedAt ?? Date.now(),
          });
        }
        await getOrCreateLexiCard(entry.id);
      }
      const wordIds = new Set(
        entries
          .filter((entry) => !entry.term.includes(" "))
          .map((entry) => entry.id),
      );
      for (const entryId of wordIds) {
        await mergeWordFamilyEntriesInTransaction(entryId);
      }
    },
  );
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
  return db.transaction(
    "rw",
    db.entries,
    db.cards,
    db.dictionaryCache,
    db.photos,
    db.personalNotes,
    async () => {
      const result =
        !entry.term.includes(" ")
          ? await mergeWordFamilyEntriesInTransaction(entry.id, entry)
          : { entry, changed: false };
      const targetEntry = result.entry ?? entry;
      await db.entries.put(targetEntry);
      const card = await getOrCreateLexiCard(targetEntry.id);
      const updated: LexiCard = {
        ...card,
        saved: !card.saved,
        updatedAt: Date.now(),
      };
      await db.cards.put(updated);
      return updated;
    },
  );
}

export async function toggleLexiCardMastered(
  entry: LexiEntry,
): Promise<LexiCard> {
  return db.transaction(
    "rw",
    db.entries,
    db.cards,
    db.dictionaryCache,
    db.photos,
    db.personalNotes,
    async () => {
      const result =
        !entry.term.includes(" ")
          ? await mergeWordFamilyEntriesInTransaction(entry.id, entry)
          : { entry, changed: false };
      const targetEntry = result.entry ?? entry;
      await db.entries.put(targetEntry);
      const card = await getOrCreateLexiCard(targetEntry.id);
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
    },
  );
}

