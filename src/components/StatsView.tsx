import { useEffect, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import { Database, Download, FileUp, Save, Trash2, Volume2 } from "lucide-react";
import type { Card } from "ts-fsrs";
import { useAppData } from "./AppDataContext";
import {
  cleanupCachedOnlineEntries,
  db,
  resetDatabase as resetDatabaseStorage,
} from "../db/database";
import { speakText } from "../services/tts";
import type {
  DictionaryCache,
  FeedMixRatios,
  LexiCard,
  LexiEntry,
  LexiPhotoLookup,
  LexiPhotoMetadata,
  LexiSetting,
  PersonalNote,
  SearchHistoryItem,
  TtsPreferences,
  WordMeaning,
  WordForm,
} from "../types/lexiscroll";

const defaultMix: FeedMixRatios = { new: 60, due: 30, refresh: 10 };
const defaultTts: TtsPreferences = { language: "en-US", rate: 1 };

interface StatsViewProps {
  onResetFeedState: () => void;
}

interface BackupPayload {
  schemaVersion: 1;
  exportedAt: string;
  entries: LexiEntry[];
  cards: LexiCard[];
  settings: LexiSetting[];
  personalNotes: PersonalNote[];
  dictionaryCache: DictionaryCache[];
  searchHistory: SearchHistoryItem[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readMix(value: unknown): FeedMixRatios {
  if (
    isRecord(value) &&
    typeof value.new === "number" &&
    typeof value.due === "number" &&
    typeof value.refresh === "number" &&
    value.new + value.due + value.refresh === 100
  ) {
    return {
      new: value.new,
      due: value.due,
      refresh: value.refresh,
    };
  }
  return defaultMix;
}

function readTts(value: unknown): TtsPreferences {
  if (
    isRecord(value) &&
    (value.language === "en-US" || value.language === "en-GB") &&
    typeof value.rate === "number" &&
    value.rate >= 0.6 &&
    value.rate <= 1.4
  ) {
    return { language: value.language, rate: value.rate };
  }
  return defaultTts;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isMeaning(value: unknown): value is WordMeaning {
  return (
    isRecord(value) &&
    typeof value.partOfSpeech === "string" &&
    Array.isArray(value.definitions) &&
    value.definitions.every(
      (definition) =>
        isRecord(definition) &&
        typeof definition.definition === "string" &&
        (definition.example === undefined ||
          typeof definition.example === "string") &&
        (definition.synonyms === undefined ||
          isStringArray(definition.synonyms)),
    )
  );
}

function isWordForm(value: unknown): value is WordForm {
  return (
    isRecord(value) &&
    typeof value.term === "string" &&
    typeof value.partOfSpeech === "string" &&
    typeof value.definition === "string" &&
    (value.phonetic === undefined || typeof value.phonetic === "string") &&
    (value.example === undefined || typeof value.example === "string") &&
    (value.synonyms === undefined || isStringArray(value.synonyms))
  );
}

function isPhotoMetadata(value: unknown): value is LexiPhotoMetadata | null {
  if (value === null) {
    return true;
  }
  if (!isRecord(value) || typeof value.fetchedAt !== "number") {
    return false;
  }
  const isHttpsUrl = (url: unknown) => {
    if (typeof url !== "string") {
      return false;
    }
    try {
      return new URL(url).protocol === "https:";
    } catch {
      return false;
    }
  };
  if (value.noMatch === true) {
    return (
      value.noMatchSources === undefined ||
      (Array.isArray(value.noMatchSources) &&
        value.noMatchSources.every(
          (source) =>
            source === "pixabay" ||
            source === "openverse" ||
            source === "wikimedia",
        ))
    );
  }
  return (
    (typeof value.id === "string" || typeof value.id === "number") &&
    (value.source === undefined ||
      value.source === "pixabay" ||
      value.source === "openverse" ||
      value.source === "wikimedia") &&
    isHttpsUrl(value.url) &&
    typeof value.user === "string" &&
    isHttpsUrl(value.pageURL)
  );
}

function isEntry(value: unknown): value is LexiEntry {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.term === "string" &&
    typeof value.definition === "string" &&
    Array.isArray(value.meanings) &&
    value.meanings.every(isMeaning) &&
    isStringArray(value.examples) &&
    isStringArray(value.tags) &&
    (value.source === "bundled" ||
      value.source === "api" ||
      value.source === "custom") &&
    (value.related === undefined || isStringArray(value.related)) &&
    (value.forms === undefined ||
      (Array.isArray(value.forms) && value.forms.every(isWordForm))) &&
    (value.aliases === undefined || isStringArray(value.aliases)) &&
    (value.familyFetched === undefined ||
      typeof value.familyFetched === "boolean") &&
    (value.photo === undefined || isPhotoMetadata(value.photo))
  );
}

function asValidDate(value: unknown): Date | null {
  if (typeof value !== "string" && typeof value !== "number") {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function reviveCard(value: unknown): LexiCard | null {
  if (
    !isRecord(value) ||
    typeof value.entryId !== "string" ||
    typeof value.saved !== "boolean" ||
    typeof value.mastered !== "boolean" ||
    typeof value.reviewCount !== "number" ||
    typeof value.updatedAt !== "number" ||
    !isRecord(value.fsrsCard)
  ) {
    return null;
  }

  const due = asValidDate(value.fsrsCard.due);
  const fsrs = value.fsrsCard;
  const requiredNumbers = [
    fsrs.stability,
    fsrs.difficulty,
    fsrs.scheduled_days,
    fsrs.learning_steps,
    fsrs.reps,
    fsrs.lapses,
    fsrs.state,
  ];
  if (!due || !requiredNumbers.every((item) => typeof item === "number")) {
    return null;
  }

  const lastReview =
    fsrs.last_review === undefined || fsrs.last_review === null
      ? undefined
      : asValidDate(fsrs.last_review);
  if (fsrs.last_review != null && !lastReview) {
    return null;
  }

  return {
    entryId: value.entryId,
    saved: value.saved,
    mastered: value.mastered,
    reviewCount: value.reviewCount,
    updatedAt: value.updatedAt,
    fsrsCard: {
      due,
      stability: fsrs.stability as number,
      difficulty: fsrs.difficulty as number,
      scheduled_days: fsrs.scheduled_days as number,
      learning_steps: fsrs.learning_steps as number,
      reps: fsrs.reps as number,
      lapses: fsrs.lapses as number,
      state: fsrs.state as Card["state"],
      ...(lastReview ? { last_review: lastReview } : {}),
    },
  };
}

function readBackup(value: unknown): BackupPayload {
  if (
    !isRecord(value) ||
    value.schemaVersion !== 1 ||
    !Array.isArray(value.entries) ||
    !value.entries.every(isEntry) ||
    !Array.isArray(value.cards) ||
    !Array.isArray(value.settings) ||
    !value.settings.every(
      (setting) => isRecord(setting) && typeof setting.key === "string",
    ) ||
    !Array.isArray(value.personalNotes) ||
    !value.personalNotes.every(
      (note) =>
        isRecord(note) &&
        typeof note.entryId === "string" &&
        typeof note.note === "string" &&
        typeof note.updatedAt === "number",
    ) ||
    !Array.isArray(value.dictionaryCache) ||
    !value.dictionaryCache.every(
      (item) =>
        isRecord(item) &&
        typeof item.term === "string" &&
        isEntry(item.entry) &&
        typeof item.cachedAt === "number",
    ) ||
    !Array.isArray(value.searchHistory) ||
    !value.searchHistory.every(
      (item) =>
        isRecord(item) &&
        typeof item.term === "string" &&
        typeof item.openedAt === "number",
    )
  ) {
    throw new Error("This file is not a supported LexiScroll backup.");
  }

  const cards = value.cards.map(reviveCard);
  if (cards.some((card) => card === null)) {
    throw new Error("The backup contains an invalid review card.");
  }

  return {
    schemaVersion: 1,
    exportedAt:
      typeof value.exportedAt === "string" ? value.exportedAt : "",
    entries: value.entries,
    cards: cards as LexiCard[],
    settings: value.settings as LexiSetting[],
    personalNotes: value.personalNotes as PersonalNote[],
    dictionaryCache: value.dictionaryCache as DictionaryCache[],
    searchHistory: value.searchHistory as SearchHistoryItem[],
  };
}

function adjustMix(
  current: FeedMixRatios,
  key: keyof FeedMixRatios,
  value: number,
): FeedMixRatios {
  const nextValue = Math.max(0, Math.min(100, value));
  const otherKeys = (Object.keys(current) as Array<keyof FeedMixRatios>).filter(
    (item) => item !== key,
  );
  const otherTotal = current[otherKeys[0]] + current[otherKeys[1]];
  const remaining = 100 - nextValue;
  const first =
    otherTotal === 0
      ? Math.round(remaining / 2)
      : Math.round((remaining * current[otherKeys[0]]) / otherTotal);
  return {
    ...current,
    [key]: nextValue,
    [otherKeys[0]]: first,
    [otherKeys[1]]: remaining - first,
  };
}

export default function StatsView({ onResetFeedState }: StatsViewProps) {
  const { entries, cards, settings, now, refreshData } = useAppData();
  const [mix, setMix] = useState(() =>
    readMix(settings.find((setting) => setting.key === "feedMix")?.value),
  );
  const [tts, setTts] = useState(() =>
    readTts(settings.find((setting) => setting.key === "tts")?.value),
  );
  const [mixDirty, setMixDirty] = useState(false);
  const [ttsDirty, setTtsDirty] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [storageMessage, setStorageMessage] = useState<string | null>(null);
  const [storageBusy, setStorageBusy] = useState(false);
  const [resetPending, setResetPending] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const storageMessageTimer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (storageMessageTimer.current !== null) {
        window.clearTimeout(storageMessageTimer.current);
      }
    },
    [],
  );

  const showStorageMessage = (text: string) => {
    setStorageMessage(text);
    if (storageMessageTimer.current !== null) {
      window.clearTimeout(storageMessageTimer.current);
    }
    storageMessageTimer.current = window.setTimeout(() => {
      setStorageMessage(null);
      storageMessageTimer.current = null;
    }, 4_000);
  };

  const masteredCount = cards.filter((card) => card.mastered).length;
  const activeCount = cards.filter((card) => card.saved && !card.mastered).length;
  const dueCount = cards.filter(
    (card) =>
      card.reviewCount > 0 &&
      !card.mastered &&
      card.fsrsCard.due.getTime() <= now,
  ).length;
  const streakSetting = settings.find(
    (setting) => setting.key === "dailyStreak",
  )?.value;
  const streak =
    typeof streakSetting === "number" && Number.isFinite(streakSetting)
      ? streakSetting
      : 0;

  const saveSettings = async () => {
    try {
      await db.settings.bulkPut([
        { key: "feedMix", value: mix },
        { key: "tts", value: tts },
      ]);
      await refreshData();
      setMixDirty(false);
      setTtsDirty(false);
      setMessage("Settings saved.");
      setError(null);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Could not save settings.",
      );
    }
  };

  const cleanUpCache = async () => {
    setStorageBusy(true);
    setError(null);
    setMessage(null);
    setStorageMessage(null);
    try {
      const removedCount = await cleanupCachedOnlineEntries();
      await refreshData();
      showStorageMessage(`Removed ${removedCount} cached words.`);
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not clean up cached words.",
      );
    } finally {
      setStorageBusy(false);
    }
  };

  const resetEverything = async () => {
    setStorageBusy(true);
    setError(null);
    setMessage(null);
    setStorageMessage(null);
    try {
      await resetDatabaseStorage();
      setMix(defaultMix);
      setTts(defaultTts);
      setMixDirty(false);
      setTtsDirty(false);
      setResetPending(false);
      try {
        await refreshData();
      } finally {
        onResetFeedState();
      }
      showStorageMessage("Database reset. Starter words restored.");
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Could not reset the database.",
      );
    } finally {
      setStorageBusy(false);
    }
  };

  const testVoice = async () => {
    try {
      await speakText({
        text: "Welcome to LexiScroll.",
        lang: tts.language,
        rate: tts.rate,
      });
      setMessage("Playing a sample with your selected voice.");
      setError(null);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Could not play the sample voice.",
      );
      setMessage(null);
    }
  };

  const exportBackup = async () => {
    try {
      const [
        backupEntries,
        backupCards,
        backupSettings,
        personalNotes,
        dictionaryCache,
        searchHistory,
      ] = await Promise.all([
        db.entries.toArray(),
        db.cards.toArray(),
        db.settings.toArray(),
        db.personalNotes.toArray(),
        db.dictionaryCache.toArray(),
        db.searchHistory.toArray(),
      ]);
      const backup: BackupPayload = {
        schemaVersion: 1,
        exportedAt: new Date().toISOString(),
        entries: backupEntries,
        cards: backupCards,
        settings: backupSettings,
        personalNotes,
        dictionaryCache,
        searchHistory,
      };
      const file = new Blob([JSON.stringify(backup, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      link.download = `lexiscroll-backup-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      URL.revokeObjectURL(url);
      setMessage("Backup exported.");
      setError(null);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Could not export backup.",
      );
    }
  };

  const importBackup = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }

    try {
      const payload = readBackup(JSON.parse(await file.text()) as unknown);
      const existingIds = new Set(
        (await db.entries.toCollection().primaryKeys()).map(String),
      );
      const knownIds = new Set([
        ...existingIds,
        ...payload.entries.map((entry) => entry.id),
      ]);
      if (payload.cards.some((card) => !knownIds.has(card.entryId))) {
        throw new Error("The backup has review cards without matching entries.");
      }

      await db.transaction(
        "rw",
        [
          db.entries,
          db.cards,
          db.settings,
          db.personalNotes,
          db.dictionaryCache,
          db.photos,
          db.searchHistory,
        ],
        async () => {
          const [existingEntries, existingPhotos] = await Promise.all([
            db.entries.bulkGet(payload.entries.map((entry) => entry.id)),
            db.photos.bulkGet(payload.entries.map((entry) => entry.id)),
          ]);
          const importedEntries = payload.entries.map((entry, index) => {
            if (entry.photo !== undefined) {
              return entry;
            }
            const savedPhoto =
              existingEntries[index]?.photo !== undefined
                ? existingEntries[index].photo
                : existingPhotos[index]?.photo;
            return savedPhoto === undefined
              ? entry
              : { ...entry, photo: savedPhoto };
          });
          await db.entries.bulkPut(importedEntries);
          const photoLookups: LexiPhotoLookup[] = importedEntries.flatMap(
            (entry) =>
              entry.photo === undefined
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
          await db.cards.bulkPut(payload.cards);
          await db.settings.bulkPut(payload.settings);
          await db.personalNotes.bulkPut(payload.personalNotes);
          await db.dictionaryCache.bulkPut(payload.dictionaryCache);
          await db.searchHistory.bulkPut(payload.searchHistory);
        },
      );
      await refreshData();
      setMix(
        readMix(payload.settings.find((setting) => setting.key === "feedMix")?.value),
      );
      setTts(
        readTts(payload.settings.find((setting) => setting.key === "tts")?.value),
      );
      setMixDirty(false);
      setTtsDirty(false);
      setMessage("Backup merged with your local library.");
      setError(null);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Could not import this backup.",
      );
      setMessage(null);
    } finally {
      event.target.value = "";
    }
  };

  return (
    <section className="stats-view" aria-label="Stats and settings">
      <header className="page-heading">
        <span className="eyebrow">YOUR PROGRESS</span>
        <h1>Stats</h1>
        <p>A small look at what you’ve learned so far.</p>
      </header>

      <div className="stats-grid">
        <div className="stats-card" data-kpi="mastered">
          <span>Total mastered</span>
          <strong>{masteredCount}</strong>
        </div>
        <div className="stats-card" data-kpi="learning">
          <span>Learning queue</span>
          <strong>{activeCount}</strong>
        </div>
        <div className="stats-card" data-kpi="streak">
          <span>Daily streak</span>
          <strong>{streak} <small>days</small></strong>
        </div>
        <div className="stats-card" data-kpi="due">
          <span>Due today</span>
          <strong>{dueCount}</strong>
        </div>
      </div>

      <section className="settings-section">
        <div className="settings-heading">
          <div>
            <h2>Feed Mix Ratio</h2>
            <p>Choose the balance for For You.</p>
          </div>
          <span className="settings-total">
            {mix.new + mix.due + mix.refresh}%
          </span>
        </div>
        {([
          ["new", "New"],
          ["due", "Due reviews"],
          ["refresh", "Refreshers"],
        ] as const).map(([key, label]) => (
          <label className="range-setting" key={key}>
            <span>
              {label} <strong>{mix[key]}%</strong>
            </span>
            <input
              type="range"
              min="0"
              max="100"
              step="1"
              value={mix[key]}
              onChange={(event) => {
                setMix((current) =>
                  adjustMix(current, key, Number(event.target.value)),
                );
                setMixDirty(true);
                setMessage(null);
              }}
            />
          </label>
        ))}
      </section>

      <section className="settings-section">
        <div className="settings-heading">
          <div>
            <h2>Offline TTS Voice</h2>
            <p>Choose a voice and speaking speed for pronunciation.</p>
          </div>
        </div>
        <div className="tts-language-toggle" role="group" aria-label="TTS accent">
          {([
            ["en-US", "US"],
            ["en-GB", "UK"],
          ] as const).map(([language, label]) => (
            <button
              key={language}
              type="button"
              aria-pressed={tts.language === language}
              className={tts.language === language ? "is-active" : ""}
              onClick={() => {
                setTts((current) => ({ ...current, language }));
                setTtsDirty(true);
                setMessage(null);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <label className="range-setting">
          <span>
            Speaking speed <strong>{tts.rate.toFixed(1)}×</strong>
          </span>
          <input
            type="range"
            min="0.6"
            max="1.4"
            step="0.1"
            value={tts.rate}
            onChange={(event) => {
              setTts((current) => ({
                ...current,
                rate: Number(event.target.value),
              }));
              setTtsDirty(true);
              setMessage(null);
            }}
          />
        </label>
        <button
          className="tts-test-button"
          type="button"
          onClick={() => void testVoice()}
        >
          <Volume2 size={16} />
          Test Voice
        </button>
      </section>

      {(mixDirty || ttsDirty) && (
        <button
          className="settings-save"
          type="button"
          onClick={() => void saveSettings()}
        >
          <Save size={16} />
          Save settings
        </button>
      )}

      <section className="settings-section backup-section">
        <div className="settings-heading">
          <div>
            <h2>Local backup</h2>
            <p>Export or merge a JSON backup on this device.</p>
          </div>
        </div>
        <div className="backup-actions">
          <button type="button" onClick={() => void exportBackup()}>
            <Download size={17} />
            Export JSON
          </button>
          <button type="button" onClick={() => fileInput.current?.click()}>
            <FileUp size={17} />
            Import JSON
          </button>
          <input
            ref={fileInput}
            className="visually-hidden"
            type="file"
            accept="application/json,.json"
            onChange={(event) => void importBackup(event)}
          />
        </div>
        <p className="backup-note">
          Import merges records and replaces matching IDs. Local records not in the file stay on this device.
        </p>
      </section>

      <section className="settings-section storage-section">
        <div className="settings-heading">
          <div>
            <h2>Database &amp; Storage</h2>
            <p>Remove unused online words or reset this device’s local data.</p>
          </div>
        </div>
        <div className="storage-actions">
          <button
            type="button"
            disabled={storageBusy || resetPending}
            onClick={() => void cleanUpCache()}
          >
            <Trash2 size={16} />
            {storageBusy && !resetPending ? "Working..." : "Clean Up Cache"}
          </button>
          {!resetPending ? (
            <button
              className="storage-reset-button"
              type="button"
              disabled={storageBusy}
              onClick={() => {
                setResetPending(true);
                setStorageMessage(null);
              }}
            >
              <Database size={16} />
              Reset Database
            </button>
          ) : (
            <div className="storage-reset-confirmation" role="alert">
              <p>Reset all progress and cached words? This cannot be undone.</p>
              <div>
                <button
                  type="button"
                  disabled={storageBusy}
                  onClick={() => setResetPending(false)}
                >
                  Cancel
                </button>
                <button
                  className="storage-reset-button"
                  type="button"
                  disabled={storageBusy}
                  onClick={() => void resetEverything()}
                >
                  {storageBusy ? "Resetting..." : "Reset Everything"}
                </button>
              </div>
            </div>
          )}
        </div>
        {storageMessage && (
          <p className="settings-message" role="status">
            {storageMessage}
          </p>
        )}
      </section>

      {message && (
        <p className="settings-message" role="status">
          {message}
        </p>
      )}
      {error && (
        <p className="settings-error" role="alert">
          {error}
        </p>
      )}
      <p className="stats-entry-count">{entries.length} entries in your deck</p>
    </section>
  );
}
