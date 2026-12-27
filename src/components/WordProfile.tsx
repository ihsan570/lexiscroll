import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  ArrowLeft,
  Bookmark,
  Check,
  NotebookPen,
  Volume2,
  X,
} from "lucide-react";
import { useAppData } from "./AppDataContext";
import { useAppNavigation } from "./NavigationContext";
import {
  db,
  gradeLexiCard,
  mergeWordFamilyEntries,
  toggleLexiCardSaved,
  toggleLexiCardMastered,
} from "../db/database";
import {
  discoverWordFamily,
  enrichDictionaryEntry,
  fetchDictionaryEntry,
} from "../services/dictionaryApi";
import { ensureEntryPhoto, recoverEntryPhoto } from "../services/photoApi";
import { speakText } from "../services/tts";
import type { LexiEntry } from "../types/lexiscroll";
import { wordStemsMatch } from "../utils/wordForms";
import YouGlishWidget from "./YouGlishWidget";

interface WordProfileProps {
  id: string;
  initialFormTerm?: string;
  onBack: () => void;
}

type ProfileTab = "overview" | "clips" | "related";

interface ProfileEntryLoad {
  id: string;
  entry?: LexiEntry;
  loading: boolean;
  notFound: boolean;
  error?: string;
}

function getLookupTerm(id: string): string {
  const term = id.trim();
  return term.toLowerCase().startsWith("api-")
    ? term.slice(4).trim()
    : term;
}

function getNextReview(card: ReturnType<typeof useAppData>["cards"][number] | undefined): string {
  if (!card || card.reviewCount === 0) {
    return "New";
  }
  const delta = card.fsrsCard.due.getTime() - Date.now();
  if (delta <= 0) {
    return "Due now";
  }
  const minutes = Math.ceil(delta / 60_000);
  if (minutes < 60) {
    return `in ${minutes} min`;
  }
  const hours = Math.ceil(minutes / 60);
  if (hours < 24) {
    return `in ${hours} hr`;
  }
  return `in ${Math.ceil(hours / 24)} days`;
}

export default function WordProfile({
  id,
  initialFormTerm,
  onBack,
}: WordProfileProps) {
  const { entries, cards, now, refreshData, upsertEntries } = useAppData();
  const { openProfile, registerBackAction } = useAppNavigation();
  const lookupTerm = getLookupTerm(id);
  const contextualEntry =
    entries.find((item) => item.id === id) ??
    entries.find(
      (item) => item.term.trim().toLowerCase() === lookupTerm.toLowerCase(),
    );
  const [profileLoad, setProfileLoad] = useState<ProfileEntryLoad>(() => ({
    id,
    loading: true,
    notFound: false,
  }));
  const entry =
    contextualEntry ??
    (profileLoad.id === id ? profileLoad.entry : undefined);
  const loading =
    !entry && (profileLoad.id !== id || profileLoad.loading);
  const notFound =
    !loading && profileLoad.id === id && profileLoad.notFound;
  const hasLoadError =
    !loading && profileLoad.id === id && Boolean(profileLoad.error);
  const entryId = entry?.id ?? id;
  const card = cards.find((item) => item.entryId === entryId);
  const [activeTab, setActiveTab] = useState<ProfileTab>("overview");
  const [formSelection, setFormSelection] = useState<{
    entryId: string;
    routeFormTerm?: string;
    selectedTerm: string;
  } | null>(null);
  const [noteState, setNoteState] = useState<{ id: string; text: string } | null>(
    null,
  );
  const note = noteState?.id === entryId ? noteState.text : "";
  const [noteSaved, setNoteSaved] = useState(true);
  const isNoteSaved = noteState?.id === entryId ? noteSaved : true;
  const [noteSheetEntryId, setNoteSheetEntryId] = useState<string | null>(null);
  const noteSheetOpen = noteSheetEntryId === entryId;
  const [isSavingNote, setIsSavingNote] = useState(false);
  const noteBackActionId = useId();
  const [actionError, setActionError] = useState<string | null>(null);
  const [findingFormsForTerm, setFindingFormsForTerm] = useState<string | null>(
    null,
  );
  const [isOnline, setIsOnline] = useState(() => navigator.onLine);
  const [failedPhotoUrls, setFailedPhotoUrls] = useState<Set<string>>(
    () => new Set(),
  );
  const photoFallbacksStarted = useRef(new Set<string>());
  const familyDiscoveryStarted = useRef(new Set<string>());
  const photoLookupStarted = useRef(new Set<string>());
  const hardGradeVisitId = useRef<string | null>(null);

  useEffect(() => {
    if (
      !entry ||
      !card ||
      hardGradeVisitId.current === entryId
    ) {
      return;
    }
    if (
      card.saved &&
      !card.mastered &&
      card.fsrsCard.due.getTime() <= now
    ) {
      hardGradeVisitId.current = entryId;
      void gradeLexiCard(entryId, "hard")
        .then(() => refreshData())
        .catch((error: unknown) => {
          console.error(`Could not grade "${entry.term}" as Hard.`, error);
        });
    }
  }, [entry, entryId, card, now, refreshData]);

  const saveNote = useCallback(async (): Promise<boolean> => {
    if (isSavingNote) {
      return true;
    }
    setIsSavingNote(true);
    try {
      await db.personalNotes.put({
        entryId,
        note,
        updatedAt: Date.now(),
      });
      setNoteState({ id: entryId, text: note });
      setNoteSaved(true);
      setActionError(null);
      return true;
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : "Could not save this note.",
      );
      return false;
    } finally {
      setIsSavingNote(false);
    }
  }, [
    entryId,
    isSavingNote,
    note,
    setActionError,
    setIsSavingNote,
    setNoteSaved,
    setNoteState,
  ]);

  const closeNoteSheet = useCallback(async () => {
    if (await saveNote()) {
      setNoteSheetEntryId(null);
    }
  }, [saveNote, setNoteSheetEntryId]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const loadEntry = async () => {
      try {
        const byId =
          (await db.entries.get(id)) ??
          (await db.entries.get(id.toLowerCase()));
        const stored =
          byId ??
          (await db.entries
            .where("term")
            .equalsIgnoreCase(lookupTerm.toLowerCase())
            .first());
        if (stored) {
          const mergeResult =
            !stored.term.includes(" ")
              ? await mergeWordFamilyEntries(stored.id)
              : { entry: stored, changed: false };
          const profileEntry = mergeResult.entry ?? stored;
          if (active) {
            setProfileLoad({
              id,
              entry: profileEntry,
              loading: true,
              notFound: false,
            });
          }
          if (mergeResult.changed) {
            await refreshData();
          }
          return;
        }

        const fetched = await fetchDictionaryEntry(
          lookupTerm,
          controller.signal,
        );
        if (!fetched) {
          if (active) {
            setProfileLoad({ id, loading: true, notFound: true });
          }
          return;
        }

        if (active) {
          setProfileLoad({
            id,
            entry: fetched,
            loading: true,
            notFound: false,
          });
        }
        await refreshData();
      } catch (error) {
        if (active) {
          console.error(`Could not load the definition for "${lookupTerm}".`, error);
          setProfileLoad((current) => ({
            id,
            entry: current.id === id ? current.entry : undefined,
            loading: true,
            notFound: false,
            error:
              error instanceof Error
                ? error.message
                : "Could not load the online definition.",
          }));
        }
      } finally {
        if (active) {
          setProfileLoad((current) =>
            current.id === id ? { ...current, loading: false } : current,
          );
        }
      }
    };

    void loadEntry();
    return () => {
      active = false;
      controller.abort();
    };
  }, [id, lookupTerm, refreshData]);

  useEffect(() => {
    const updateOnlineStatus = () => setIsOnline(navigator.onLine);
    window.addEventListener("online", updateOnlineStatus);
    window.addEventListener("offline", updateOnlineStatus);
    return () => {
      window.removeEventListener("online", updateOnlineStatus);
      window.removeEventListener("offline", updateOnlineStatus);
    };
  }, []);

  useEffect(() => {
    if (
      !entry ||
      !isOnline ||
      photoLookupStarted.current.has(entry.id)
    ) {
      return;
    }

    photoLookupStarted.current.add(entry.id);
    void ensureEntryPhoto(entry, upsertEntries)
      .catch((error: unknown) => {
        console.error(`Could not load a photo for "${entry.term}".`, error);
      })
      .finally(() => photoLookupStarted.current.delete(entry.id));
  }, [entry, isOnline, upsertEntries]);

  useEffect(() => {
    const currentEntry = entry;
    if (
      profileLoad.id !== id ||
      profileLoad.loading ||
      !currentEntry ||
      currentEntry.term.includes(" ") ||
      currentEntry.familyFetched ||
      !isOnline ||
      familyDiscoveryStarted.current.has(currentEntry.id)
    ) {
      return;
    }

    const entryId = currentEntry.id;
    familyDiscoveryStarted.current.add(entryId);
    setFindingFormsForTerm(currentEntry.term);
    const markedEntry = { ...currentEntry, familyFetched: true };
    const persistFamilyEntry = async (familyEntry: LexiEntry) => {
      await upsertEntries([familyEntry]);
      if (familyEntry.source !== "api") {
        return;
      }
      try {
        const cachedTerms = [
          familyEntry.term,
          ...(familyEntry.aliases ?? []),
          ...(familyEntry.forms ?? []).map((form) => form.term),
        ].map((term) => term.trim().toLowerCase());
        const cachedRecords = await Promise.all(
          [...new Set(cachedTerms)].map((term) => db.dictionaryCache.get(term)),
        );
        const cachedAt = Date.now();
        const updatedRecords = cachedRecords.flatMap((record) =>
          record
            ? [{ ...record, entry: familyEntry, cachedAt }]
            : [],
        );
        const canonicalTerm = familyEntry.term.trim().toLowerCase();
        if (!updatedRecords.some((record) => record.term === canonicalTerm)) {
          updatedRecords.push({
            term: canonicalTerm,
            entry: familyEntry,
            cachedAt,
          });
        }
        await db.dictionaryCache.bulkPut(updatedRecords);
      } catch (error) {
        console.error(
          `Could not update the cached word "${familyEntry.term}".`,
          error,
        );
        setActionError(
          error instanceof Error
            ? error.message
            : "Could not update the cached word.",
        );
      }
    };

    void (async () => {
      try {
        await persistFamilyEntry(markedEntry);
      } catch (error) {
        console.error(
          `Could not mark word-family discovery for "${currentEntry.term}".`,
          error,
        );
        setActionError(
          error instanceof Error
            ? error.message
            : "Could not prepare word-family discovery.",
        );
        setFindingFormsForTerm((term) =>
          term === currentEntry.term ? null : term,
        );
        return;
      }

      try {
        const discoveredEntry = await discoverWordFamily(markedEntry);
        await persistFamilyEntry(discoveredEntry);
      } catch (error) {
        console.error(
          `Could not discover word forms for "${currentEntry.term}".`,
          error,
        );
        setActionError(
          error instanceof Error
            ? error.message
            : "Could not discover related word forms.",
        );
      } finally {
        setFindingFormsForTerm((term) =>
          term === currentEntry.term ? null : term,
        );
      }
    })();
  }, [
    entry,
    familyDiscoveryStarted,
    id,
    isOnline,
    profileLoad.id,
    profileLoad.loading,
    upsertEntries,
  ]);

  useEffect(() => {
    let active = true;
    db.personalNotes
      .get(entryId)
      .then((note) => {
        if (active) {
          setNoteState({ id: entryId, text: note?.note ?? "" });
          setNoteSaved(true);
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setActionError(
            error instanceof Error ? error.message : "Could not load this note.",
          );
        }
      });

    return () => {
      active = false;
    };
  }, [entryId]);

  useEffect(() => {
    registerBackAction(
      noteBackActionId,
      "note",
      noteSheetOpen ? () => void closeNoteSheet() : null,
    );
    return () => registerBackAction(noteBackActionId, "note", null);
  }, [
    closeNoteSheet,
    noteBackActionId,
    noteSheetOpen,
    registerBackAction,
  ]);

  useEffect(() => {
    if (
      !entry ||
      entry.source !== "api" ||
      !navigator.onLine ||
      ((entry.related?.length ?? 0) >= 3 && entry.frequencyRank != null)
    ) {
      return;
    }

    let active = true;
    const controller = new AbortController();
    void enrichDictionaryEntry(entry, controller.signal)
      .then(async (enrichedEntry) => {
        if (!active || enrichedEntry === entry) {
          return;
        }

        await upsertEntries([enrichedEntry]);
        await db.dictionaryCache.put({
          term: enrichedEntry.term.trim().toLowerCase(),
          entry: enrichedEntry,
          cachedAt: Date.now(),
        });
      })
      .catch((error: unknown) => {
        if (active && !controller.signal.aborted) {
          console.error(
            `Could not backfill Datamuse metadata for "${entry.term}".`,
            error,
          );
        }
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [entry, upsertEntries]);

  if (!entry) {
    return (
      <section className="profile-page" aria-label="Word profile">
        <header className="profile-header">
          <button
            type="button"
            className="icon-button"
            onClick={onBack}
            aria-label="Back"
          >
            <ArrowLeft size={21} />
          </button>
          <span>WORD PROFILE</span>
          <span className="profile-header__spacer" />
        </header>
        <div
          className="profile-message"
          role={hasLoadError ? "alert" : "status"}
        >
          {loading ? (
            <>
              <span className="loading-dot" />
              <p>Loading definition…</p>
            </>
          ) : notFound ? (
            <>
              <p>Definition not found online.</p>
              <p>Add a custom definition to use this word.</p>
            </>
          ) : (
            <>
              <p>Couldn’t load the online definition.</p>
              <p>Please check your connection and try again.</p>
            </>
          )}
        </div>
      </section>
    );
  }

  const status = card?.mastered
    ? "Mastered"
    : card?.saved || card?.reviewCount
      ? "Learning"
      : "New";
  const selectedRouteFormTerm =
    initialFormTerm ?? (entry.id !== id ? lookupTerm : undefined);
  const requestedFormTerm =
    formSelection?.entryId === entry.id &&
    formSelection.routeFormTerm === selectedRouteFormTerm
      ? formSelection.selectedTerm
      : selectedRouteFormTerm;
  const activeForm = entry.forms?.find(
    (form) =>
      form.term.trim().toLowerCase() ===
      requestedFormTerm?.trim().toLowerCase(),
  );
  const selectedFormTerm = activeForm?.term ?? entry.term;
  const displayTerm = activeForm?.term ?? entry.term;
  const displayPhonetic = activeForm
    ? activeForm.phonetic
    : entry.phonetic;
  const displayPartOfSpeech = activeForm
    ? activeForm.partOfSpeech
    : entry.partOfSpeech;
  const displayDefinition = activeForm?.definition ?? entry.definition;
  const displayExample = activeForm ? activeForm.example : entry.examples[0];
  const isFindingForms = Boolean(
    findingFormsForTerm &&
      wordStemsMatch(findingFormsForTerm, entry.term),
  );
  const synonyms = [
    ...new Set(
      activeForm?.synonyms ??
        entry.meanings.flatMap((meaning) =>
          meaning.definitions.flatMap(
            (definition) => definition.synonyms ?? [],
          ),
        ),
    ),
  ];
  const profilePhoto =
    isOnline &&
    entry.photo &&
    !("noMatch" in entry.photo) &&
    !failedPhotoUrls.has(entry.photo.url)
      ? entry.photo
      : undefined;

  const runAction = async (action: "save" | "master") => {
    try {
      if (action === "save") {
        await toggleLexiCardSaved(entry);
      } else {
        await toggleLexiCardMastered(entry);
      }
      await refreshData();
      setActionError(null);
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : "Could not update this card.",
      );
    }
  };

  const playPronunciation = async (text: string) => {
    try {
      await speakText({ text });
      setActionError(null);
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : "Could not play pronunciation.",
      );
    }
  };

  const openRelated = async (term: string) => {
    const localEntry = entries.find(
      (item) => item.term.toLowerCase() === term.toLowerCase(),
    );
    if (localEntry) {
      openProfile(localEntry.id);
      return;
    }

    try {
      const fetched = await fetchDictionaryEntry(term);
      if (!fetched) {
        setActionError(`No profile is available for “${term}”.`);
        return;
      }
      await refreshData();
      openProfile(fetched.id);
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : "Could not load that profile.",
      );
    }
  };

  return (
    <section className="profile-page" aria-label="Word profile">
      {profilePhoto && (
        <div className="profile-hero">
          <img
            className="profile-hero__image"
            src={profilePhoto.url}
            alt=""
            aria-hidden="true"
            decoding="async"
            draggable={false}
            onError={() => {
              const fallbackKey = `${entry.id}\u0000${profilePhoto.source}`;
              setFailedPhotoUrls((current) => {
                if (current.has(profilePhoto.url)) {
                  return current;
                }
                const next = new Set(current);
                next.add(profilePhoto.url);
                return next;
              });
              if (photoFallbacksStarted.current.has(fallbackKey)) {
                return;
              }
              photoFallbacksStarted.current.add(fallbackKey);
              void recoverEntryPhoto(
                entry,
                profilePhoto.source,
                profilePhoto.url,
                upsertEntries,
              ).catch((error: unknown) => {
                console.error(
                  `Could not recover a photo for "${entry.term}".`,
                  error,
                );
              });
            }}
          />
          <div className="profile-hero__scrim" aria-hidden="true" />
          <a
            className="profile-hero__credit"
            href={profilePhoto.pageURL}
            target="_blank"
            rel="noreferrer"
            aria-label={`Photo by ${profilePhoto.user} on ${profilePhoto.source === "openverse" ? "Openverse" : profilePhoto.source === "wikimedia" ? "Wikimedia Commons" : "Pixabay"}`}
          >
            Photo by {profilePhoto.user} ·{" "}
            {profilePhoto.source === "openverse"
              ? "Openverse"
              : profilePhoto.source === "wikimedia"
                ? "Wikimedia Commons"
                : "Pixabay"}
          </a>
        </div>
      )}
      <header
        className={`profile-header${profilePhoto ? " profile-header--photo" : ""}`}
      >
        <button
          type="button"
          className="icon-button"
          onClick={onBack}
          aria-label="Back to previous screen"
        >
          <ArrowLeft size={21} />
        </button>
        <span>WORD PROFILE</span>
        <span className="profile-header__spacer" />
      </header>

      <article className="profile-content">
        <div className="profile-intro">
          <div className="profile-intro__pills">
            {entry.nuance && (
              <span className="profile-nuance">{entry.nuance}</span>
            )}
          </div>
          <div className="profile-title-row">
            <div>
              <h1>{displayTerm}</h1>
              {displayPhonetic && (
                <p className="phonetic">{displayPhonetic}</p>
              )}
            </div>
            <span className={`profile-status profile-status--${status.toLowerCase()}`}>
              {status}
            </span>
          </div>
          {displayPartOfSpeech && (
            <p className="part-of-speech">{displayPartOfSpeech}</p>
          )}
          {!entry.term.includes(" ") && entry.forms && entry.forms.length > 0 && (
            <div className="profile-word-description">
              <p>{displayDefinition}</p>
              {displayExample && <p>“{displayExample}”</p>}
            </div>
          )}

          <div className="profile-actions">
            <button
              type="button"
              className={card?.saved ? "is-selected" : ""}
              onClick={() => void runAction("save")}
            >
              <Bookmark size={16} fill={card?.saved ? "currentColor" : "none"} />
              {card?.saved ? "Learning" : "Save"}
            </button>
            <button
              type="button"
              className={card?.mastered ? "is-selected" : ""}
              aria-label={
                card?.mastered ? "Remove mastered status" : "Mark as mastered"
              }
              aria-pressed={Boolean(card?.mastered)}
              onClick={() => void runAction("master")}
            >
              <Check size={17} />
              {card?.mastered ? "Mastered" : "Know It"}
            </button>
            <button
              type="button"
              onClick={() => void playPronunciation(displayTerm)}
            >
              <Volume2 size={17} />
              Listen
            </button>
          </div>

          <div className="profile-stats">
            <div>
              <span>{entry.source === "api" ? "Freq. / million" : "Rank"}</span>
              <strong>
                {entry.frequencyRank != null
                  ? entry.source === "api"
                    ? entry.frequencyRank.toLocaleString()
                    : `#${entry.frequencyRank.toLocaleString()}`
                  : entry.source === "api"
                    ? "Web"
                    : "—"}
              </strong>
            </div>
            <div>
              <span>Reviewed</span>
              <strong>
                {card?.fsrsCard.reps ?? card?.reviewCount ?? 0}
              </strong>
            </div>
            <div>
              <span>Next</span>
              <strong>{getNextReview(card)}</strong>
            </div>
          </div>
        </div>

        {!entry.term.includes(" ") &&
          ((entry.forms?.length ?? 0) > 0 || isFindingForms) && (
            <div className="profile-form-tabs">
              <div
                className="profile-form-tabs__list"
                role="tablist"
                aria-label="Word forms"
              >
                {[entry.term, ...(entry.forms ?? []).map((form) => form.term)].map(
                  (term) => (
                    <button
                      key={term}
                      type="button"
                      role="tab"
                      aria-selected={selectedFormTerm === term}
                      className={selectedFormTerm === term ? "is-active" : ""}
                      onClick={() =>
                        setFormSelection({
                          entryId: entry.id,
                          routeFormTerm: selectedRouteFormTerm,
                          selectedTerm: term,
                        })
                      }
                    >
                      {term}
                    </button>
                  ),
                )}
              </div>
              {isFindingForms && (
                <span className="profile-family-loading" role="status">
                  <span className="loading-dot" />
                  Finding forms...
                </span>
              )}
            </div>
          )}

        <div className="profile-tabs" role="tablist" aria-label="Word profile sections">
          {(["overview", "clips", "related"] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={activeTab === tab}
              className={activeTab === tab ? "is-active" : ""}
              onClick={() => setActiveTab(tab)}
            >
              {tab[0].toUpperCase() + tab.slice(1)}
            </button>
          ))}
        </div>

        {activeTab === "overview" && (
          <div className="profile-tab-content">
            <section className="profile-section">
              <h2>Overview</h2>
              {activeForm ? (
                <section className="meaning-block">
                  <div className="meaning-heading">
                    <div>
                      <h3>{activeForm.partOfSpeech}</h3>
                      {activeForm.phonetic && (
                        <span className="meaning-phonetic">
                          {activeForm.phonetic}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      className="meaning-listen"
                      onClick={() => void playPronunciation(displayTerm)}
                      aria-label={`Listen to ${activeForm.partOfSpeech} ${displayTerm}`}
                    >
                      <Volume2 size={16} />
                      Listen
                    </button>
                  </div>
                  <div className="definition-block">
                    <p>{activeForm.definition}</p>
                    {activeForm.example && (
                      <p className="profile-example">
                        “{activeForm.example}”
                      </p>
                    )}
                  </div>
                </section>
              ) : (
                entry.meanings.map((meaning, index) => (
                  <section
                    className="meaning-block"
                    key={`${meaning.partOfSpeech}-${index}`}
                  >
                    <div className="meaning-heading">
                      <div>
                        <h3>{meaning.partOfSpeech}</h3>
                        {meaning.phonetic && (
                          <span className="meaning-phonetic">
                            {meaning.phonetic}
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        className="meaning-listen"
                        onClick={() => void playPronunciation(entry.term)}
                        aria-label={`Listen to ${meaning.partOfSpeech} ${entry.term}`}
                      >
                        <Volume2 size={16} />
                        Listen
                      </button>
                    </div>
                    {meaning.definitions.map((definition, definitionIndex) => (
                      <div
                        className="definition-block"
                        key={`${definition.definition}-${definitionIndex}`}
                      >
                        <p>{definition.definition}</p>
                        {definition.example && (
                          <p className="profile-example">
                            “{definition.example}”
                          </p>
                        )}
                      </div>
                    ))}
                  </section>
                ))
              )}
            </section>
            {entry.tags.length > 0 && (
              <div className="tag-row" aria-label="Categories">
                {entry.tags.map((tag) => (
                  <span className="tag" key={tag}>
                    {tag}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {activeTab === "clips" && (
          <section className="profile-clips">
            <h2>Real examples</h2>
            <YouGlishWidget term={displayTerm} />
          </section>
        )}

        {activeTab === "related" && (
          <section className="profile-section profile-related">
            {synonyms.length > 0 && (
              <>
                <h2>Synonyms</h2>
                <div className="tag-row">
                  {synonyms.map((term) => (
                    <button
                      className="tag tag--subtle"
                      type="button"
                      key={term}
                      onClick={() => void openRelated(term)}
                    >
                      {term}
                    </button>
                  ))}
                </div>
              </>
            )}
            {entry.related && entry.related.length > 0 && (
              <>
                <h2 className={synonyms.length > 0 ? "related-heading" : ""}>
                  Related terms
                </h2>
                <div className="tag-row">
                  {entry.related.map((term) => (
                    <button
                      className="tag tag--subtle"
                      type="button"
                      key={term}
                      onClick={() => void openRelated(term)}
                    >
                      {term}
                    </button>
                  ))}
                </div>
              </>
            )}
            {synonyms.length === 0 && !entry.related?.length && (
              <p className="muted-copy">No related terms are available yet.</p>
            )}
          </section>
        )}
      </article>

      <button
        className="profile-note-fab"
        type="button"
        aria-label="Open personal note"
        aria-haspopup="dialog"
        aria-expanded={noteSheetOpen}
        onClick={() => setNoteSheetEntryId(entryId)}
      >
        <NotebookPen size={21} />
        {isNoteSaved && note.trim() && (
          <span className="profile-note-fab__dot" />
        )}
      </button>

      {noteSheetOpen && (
        <div
          className="profile-note-scrim"
          onClick={() => void closeNoteSheet()}
        >
          <section
            className="profile-note-sheet"
            role="dialog"
            aria-modal="true"
            aria-labelledby="profile-note-title"
            onClick={(event) => event.stopPropagation()}
          >
            <header className="profile-note-sheet__header">
              <h2 id="profile-note-title">Personal note</h2>
              <button
                className="profile-note-sheet__close"
                type="button"
                aria-label="Save and close personal note"
                onClick={() => void closeNoteSheet()}
              >
                <X size={20} />
              </button>
            </header>
            <textarea
              className="profile-note"
              value={note}
              onChange={(event) => {
                setNoteState({ id: entryId, text: event.target.value });
                setNoteSaved(false);
              }}
              placeholder="Add a note about how you use this word..."
              rows={5}
              disabled={isSavingNote}
              autoFocus
            />
            {actionError && (
              <p className="profile-error" role="alert">
                {actionError}
              </p>
            )}
            <footer className="profile-note-sheet__footer">
              <span
                className={`profile-note-sheet__status ${
                  isNoteSaved ? "is-saved" : ""
                }`}
                role="status"
              >
                {isNoteSaved ? "Saved" : "Unsaved changes"}
              </span>
              <button
                className="profile-note-sheet__done"
                type="button"
                disabled={isSavingNote}
                onClick={() => void closeNoteSheet()}
              >
                {isSavingNote ? "Saving…" : "Done"}
              </button>
            </footer>
          </section>
        </div>
      )}

      {actionError && (
        <p className="profile-error" role="alert">
          {actionError}
        </p>
      )}
    </section>
  );
}
