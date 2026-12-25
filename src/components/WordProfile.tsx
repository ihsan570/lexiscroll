import { useEffect, useState } from "react";
import {
  ArrowLeft,
  Bookmark,
  Check,
  Volume2,
} from "lucide-react";
import { useAppData } from "./AppDataContext";
import { useAppNavigation } from "./NavigationContext";
import {
  db,
  toggleLexiCardSaved,
  toggleLexiCardMastered,
} from "../db/database";
import {
  enrichDictionaryEntry,
  fetchDictionaryEntry,
} from "../services/dictionaryApi";
import { speakText } from "../services/tts";
import type { LexiEntry } from "../types/lexiscroll";
import YouGlishWidget from "./YouGlishWidget";

interface WordProfileProps {
  id: string;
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

export default function WordProfile({ id, onBack }: WordProfileProps) {
  const { entries, cards, refreshData, upsertEntries } = useAppData();
  const { openProfile } = useAppNavigation();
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
  const [noteState, setNoteState] = useState<{ id: string; text: string } | null>(
    null,
  );
  const [noteSaved, setNoteSaved] = useState(true);
  const [actionError, setActionError] = useState<string | null>(null);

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
          if (active) {
            setProfileLoad({
              id,
              entry: stored,
              loading: true,
              notFound: false,
            });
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

  const note = noteState?.id === entryId ? noteState.text : "";
  const status = card?.mastered
    ? "Mastered"
    : card?.saved || card?.reviewCount
      ? "Learning"
      : "New";
  const synonyms = [
    ...new Set(
      entry.meanings.flatMap((meaning) =>
        meaning.definitions.flatMap((definition) => definition.synonyms ?? []),
      ),
    ),
  ];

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

  const saveNote = async () => {
    try {
      await db.personalNotes.put({
        entryId,
        note,
        updatedAt: Date.now(),
      });
      setNoteState({ id: entryId, text: note });
      setNoteSaved(true);
      setActionError(null);
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : "Could not save this note.",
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
      <header className="profile-header">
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
            <span className="entry-card__type" data-entry-type={entry.type}>
              {entry.type.replace("_", " ")}
            </span>
            {entry.nuance && (
              <span className="profile-nuance">{entry.nuance}</span>
            )}
          </div>
          <div className="profile-title-row">
            <div>
              <h1>{entry.term}</h1>
              {entry.phonetic && <p className="phonetic">{entry.phonetic}</p>}
            </div>
            <span className={`profile-status profile-status--${status.toLowerCase()}`}>
              {status}
            </span>
          </div>
          {entry.partOfSpeech && (
            <p className="part-of-speech">{entry.partOfSpeech}</p>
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
              onClick={() => void playPronunciation(entry.term)}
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
              {entry.meanings.map((meaning, index) => (
                <section
                  className="meaning-block"
                  key={`${meaning.partOfSpeech}-${index}`}
                >
                  <div className="meaning-heading">
                    <div>
                      <h3>{meaning.partOfSpeech}</h3>
                      {meaning.phonetic && (
                        <span className="meaning-phonetic">{meaning.phonetic}</span>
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
                        <p className="profile-example">“{definition.example}”</p>
                      )}
                    </div>
                  ))}
                </section>
              ))}
            </section>
            <section className="profile-section">
              <h2>Personal note</h2>
              <textarea
                className="profile-note"
                value={note}
                onChange={(event) => {
                  setNoteState({ id: entryId, text: event.target.value });
                  setNoteSaved(false);
                }}
                placeholder="Add a note about how you use this word…"
                rows={4}
              />
              <button
                className="profile-note__save"
                type="button"
                disabled={noteSaved}
                onClick={() => void saveNote()}
              >
                {noteSaved ? "Saved" : "Save note"}
              </button>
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
            <YouGlishWidget term={entry.term} />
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

      {actionError && (
        <p className="profile-error" role="alert">
          {actionError}
        </p>
      )}
    </section>
  );
}
