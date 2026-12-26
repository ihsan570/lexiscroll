export interface WordDefinition {
  definition: string;
  example?: string;
  synonyms?: string[];
}

export interface WordMeaning {
  partOfSpeech: string;
  phonetic?: string;
  definitions: WordDefinition[];
}

export interface WordForm {
  term: string;
  partOfSpeech: string;
  phonetic?: string;
  definition: string;
  example?: string;
  synonyms?: string[];
}

export type LexiEntryType = "word" | "idiom" | "phrasal_verb";
export type LexiEntrySource = "bundled" | "api" | "custom";

export type LexiPhotoSource = "pixabay" | "openverse" | "wikimedia";

export interface LexiPhoto {
  source: LexiPhotoSource;
  id: string;
  url: string;
  user: string;
  pageURL: string;
  fetchedAt: number;
}

export interface LexiPhotoNoMatch {
  noMatch: true;
  fetchedAt: number;
  noMatchSources?: LexiPhotoSource[];
}

export type LexiPhotoMetadata = LexiPhoto | LexiPhotoNoMatch;

export interface LexiPhotoLookup {
  entryId: string;
  term: string;
  photo: LexiPhotoMetadata | null;
  fetchedAt: number;
}

export interface LexiEntry {
  id: string;
  term: string;
  type?: LexiEntryType;
  phonetic?: string;
  partOfSpeech?: string;
  definition: string;
  meanings: WordMeaning[];
  examples: string[];
  tags: string[];
  related?: string[];
  forms?: WordForm[];
  aliases?: string[];
  familyFetched?: boolean;
  photo?: LexiPhotoMetadata | null;
  frequencyRank?: number;
  source: LexiEntrySource;
  nuance?: "Separable" | "Inseparable" | "Literal" | "Figurative";
}

import type { Card } from "ts-fsrs";

export interface LexiCard {
  entryId: string;
  fsrsCard: Card;
  saved: boolean;
  mastered: boolean;
  reviewCount: number;
  updatedAt: number;
}

export interface DictionaryCache {
  term: string;
  entry: LexiEntry;
  cachedAt: number;
}

export interface PersonalNote {
  entryId: string;
  note: string;
  updatedAt: number;
}

export interface LexiSetting {
  key: string;
  value: unknown;
}

export interface FeedMixRatios {
  new: number;
  due: number;
  refresh: number;
}

export interface TtsPreferences {
  language: "en-US" | "en-GB";
  rate: number;
}

export interface SearchHistoryItem {
  term: string;
  openedAt: number;
}
