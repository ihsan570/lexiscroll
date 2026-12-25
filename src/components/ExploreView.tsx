import { useEffect, useMemo, useState, type MouseEvent } from "react";
import {
  ArrowUpRight,
  Bookmark,
  LoaderCircle,
  Search,
  X,
} from "lucide-react";
import { useAppData } from "./AppDataContext";
import { useAppNavigation } from "./NavigationContext";
import { db, toggleLexiCardSaved } from "../db/database";
import { fetchDictionaryEntry } from "../services/dictionaryApi";
import {
  searchLexiScroll,
  type SearchSuggestion,
} from "../services/searchApi";
import type { LexiEntry, SearchHistoryItem } from "../types/lexiscroll";

const exploreCategories = [
  "Trending",
  "Words",
  "Idioms",
  "Phrasal Verbs",
  "Rare Gems",
  "Everyday Spoken",
  "Formal",
  "Business",
];
const collectionLabels = ["Rare Gems", "Everyday Spoken", "Formal", "Business"];

interface ExploreViewProps {
  resetVersion: number;
}

function getWordOfDay(entries: LexiEntry[]): LexiEntry | undefined {
  if (entries.length === 0) {
    return undefined;
  }
  const date = new Date();
  const dayKey = `${date.getUTCFullYear()}-${date.getUTCMonth() + 1}-${date.getUTCDate()}`;
  let hash = 0;
  for (const character of dayKey) {
    hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  }
  return entries[hash % entries.length];
}

export default function ExploreView({ resetVersion }: ExploreViewProps) {
  const { entries, cards, refreshData, upsertEntries } = useAppData();
  const { openProfile } = useAppNavigation();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("Trending");
  const [results, setResults] = useState<SearchSuggestion[]>([]);
  const [recent, setRecent] = useState<SearchHistoryItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openingTerm, setOpeningTerm] = useState<string | null>(null);
  const [savingTerms, setSavingTerms] = useState<Set<string>>(() => new Set());
  const wordOfDay = useMemo(() => getWordOfDay(entries), [entries]);
  const entriesByTerm = useMemo(
    () => new Map(entries.map((entry) => [entry.term.toLowerCase(), entry])),
    [entries],
  );
  const entriesByAlias = useMemo(
    () =>
      new Map(
        entries.flatMap((entry) =>
          (entry.aliases ?? []).map((alias) => [alias.toLowerCase(), entry] as const),
        ),
      ),
    [entries],
  );
  const cardsByEntryId = useMemo(
    () => new Map(cards.map((card) => [card.entryId, card])),
    [cards],
  );
  const collections = useMemo(
    () =>
      collectionLabels
        .map((label) => ({
          label,
          count: entries.filter((entry) => entry.tags.includes(label)).length,
        }))
        .filter((collection) => collection.count > 0),
    [entries],
  );
  const discoveryEntries = useMemo(() => {
    if (category === "Trending") {
      return entries.slice(0, 8);
    }
    if (category === "Words" || category === "Idioms" || category === "Phrasal Verbs") {
      const type = category === "Phrasal Verbs" ? "phrasal_verb" : category.slice(0, -1).toLowerCase();
      return entries.filter((entry) => entry.type === type);
    }
    return entries.filter((entry) => entry.tags.includes(category));
  }, [category, entries]);

  useEffect(() => {
    let active = true;
    db.searchHistory
      .orderBy("openedAt")
      .reverse()
      .limit(5)
      .toArray()
      .then((items) => {
        if (active) {
          setRecent(items);
        }
      })
      .catch((reason: unknown) => {
        if (active) {
          setError(
            reason instanceof Error ? reason.message : "Could not load searches.",
          );
        }
      });
    return () => {
      active = false;
    };
  }, [resetVersion]);

  useEffect(() => {
    const normalized = query.trim();
    if (!normalized) {
      return;
    }

    let active = true;
    const timer = window.setTimeout(() => {
      setSearching(true);
      setError(null);
      searchLexiScroll(normalized)
        .then((suggestions) => {
          if (active) {
            setResults(suggestions);
          }
        })
        .catch((reason: unknown) => {
          if (active) {
            setError(
              reason instanceof Error ? reason.message : "Search is unavailable.",
            );
          }
        })
        .finally(() => {
          if (active) {
            setSearching(false);
          }
        });
    }, 230);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [query]);

  const openTerm = async (term: string, localEntry?: LexiEntry) => {
    if (localEntry) {
      openProfile(
        localEntry.id,
        localEntry.term.trim().toLowerCase() === term.trim().toLowerCase()
          ? undefined
          : term,
      );
      return;
    }

    setOpeningTerm(term);
    try {
      const entry = await fetchDictionaryEntry(term);
      if (!entry) {
        setError(`No definition is available for “${term}”.`);
        return;
      }
      await refreshData();
      openProfile(
        entry.id,
        entry.term.trim().toLowerCase() === term.trim().toLowerCase()
          ? undefined
          : term,
      );
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Could not load that entry.",
      );
    } finally {
      setOpeningTerm(null);
    }
  };

  const recordSearch = async (term: string) => {
    const normalized = term.trim().toLowerCase();
    if (!normalized) {
      return;
    }

    const item = { term: normalized, openedAt: Date.now() };
    try {
      await db.searchHistory.put(item);
      setRecent((current) =>
        [item, ...current.filter((recentItem) => recentItem.term !== normalized)].slice(
          0,
          5,
        ),
      );
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Could not save this search.",
      );
    }
  };

  const selectSuggestion = (suggestion: SearchSuggestion) => {
    void recordSearch(suggestion.term);
    void openTerm(suggestion.term, suggestion.localEntry);
  };

  const saveSuggestion = async (
    event: MouseEvent<HTMLButtonElement>,
    suggestion: SearchSuggestion,
  ) => {
    event.stopPropagation();
    const key = suggestion.term.toLowerCase();
    if (savingTerms.has(key)) {
      return;
    }

    setSavingTerms((current) => new Set(current).add(key));
    setError(null);
    try {
      let entry =
        entriesByTerm.get(key) ??
        entriesByAlias.get(key) ??
        suggestion.localEntry;
      if (!entry) {
        const fetchedEntry = await fetchDictionaryEntry(suggestion.term);
        if (!fetchedEntry) {
          setError(`No definition is available for “${suggestion.term}”.`);
          return;
        }
        entry = fetchedEntry;
        await upsertEntries([entry]);
      }

      if (suggestion.localEntry || entriesByTerm.has(key)) {
        await toggleLexiCardSaved(entry);
      } else {
        const card = await db.cards.get(entry.id);
        if (!card?.saved) {
          await toggleLexiCardSaved(entry);
        }
      }
      await refreshData();
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Could not save this word.",
      );
    } finally {
      setSavingTerms((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  };

  const visibleResults = query.trim() ? results : [];

  return (
    <section className="explore-view" aria-label="Explore vocabulary">
      <form
        className="explore-search-row"
        onSubmit={(event) => {
          event.preventDefault();
          void recordSearch(query);
        }}
      >
        <div className="explore-search">
          <Search size={18} aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(event) => {
              const value = event.target.value;
              setQuery(value);
              if (!value.trim()) {
                setSearching(false);
              }
              setResults([]);
              setError(null);
            }}
            placeholder="Search words, idioms, phrasal verbs"
            aria-label="Search vocabulary"
            autoComplete="off"
          />
          <button
            className="explore-search-reset"
            type="button"
            onClick={() => {
              setQuery("");
              setResults([]);
              setError(null);
              setCategory("Trending");
            }}
            disabled={!query}
            aria-label="Clear search"
          >
            <X size={16} />
          </button>
        </div>
        <button
          className="visually-hidden"
          type="submit"
          tabIndex={-1}
          aria-hidden="true"
        >
          Search
        </button>
      </form>

      {error && (
        <p className="explore-error" role="alert">
          {error}
        </p>
      )}

      {query.trim() ? (
        <section className="explore-results" aria-label="Search results">
          <div className="explore-section-heading">
            <h2>Suggestions</h2>
            {searching && <span className="muted-copy">Searching…</span>}
          </div>
          {visibleResults.length > 0 ? (
            <div className="suggestion-list">
              {visibleResults.map((suggestion) => {
                const key = suggestion.term.toLowerCase();
                const entry =
                  entriesByTerm.get(key) ??
                  entriesByAlias.get(key) ??
                  suggestion.localEntry;
                const card = entry
                  ? cardsByEntryId.get(entry.id)
                  : undefined;
                const isSaving = savingTerms.has(key);
                const hasProgress = Boolean(card?.mastered || card?.saved || card?.reviewCount);

                return (
                  <div
                    className="suggestion"
                    key={suggestion.term}
                  >
                    <button
                      className="suggestion__open"
                      type="button"
                      disabled={openingTerm === suggestion.term}
                      onClick={() => selectSuggestion(suggestion)}
                    >
                      <span className="suggestion__body">
                        <strong>{suggestion.term}</strong>
                        {hasProgress && (
                          <span
                            className={`suggestion__status-dot ${
                              card?.mastered
                                ? "suggestion__status-dot--mastered"
                                : "suggestion__status-dot--learning"
                            }`}
                            role="img"
                            aria-label={card?.mastered ? "Mastered" : "Learning"}
                          />
                        )}
                      </span>
                    </button>
                    <button
                      className={`suggestion__save${card?.saved ? " is-saved" : ""}`}
                      type="button"
                      aria-label={card?.saved ? `Remove ${suggestion.term} from saved` : `Save ${suggestion.term}`}
                      aria-pressed={Boolean(card?.saved)}
                      disabled={isSaving}
                      onClick={(event) => void saveSuggestion(event, suggestion)}
                    >
                      {isSaving ? (
                        <LoaderCircle
                          className="suggestion__save-spinner"
                          size={17}
                          aria-hidden="true"
                        />
                      ) : (
                        <Bookmark size={17} aria-hidden="true" />
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          ) : !searching ? (
            <div className="explore-empty">
              <p>No matches yet. Try another spelling.</p>
            </div>
          ) : (
            <div className="explore-empty" role="status">
              <span className="loading-dot" />
            </div>
          )}
        </section>
      ) : (
        <>
          {wordOfDay && (
            <button
              type="button"
              className="word-of-day"
              data-entry-type={wordOfDay.type}
              onClick={() => openProfile(wordOfDay.id)}
            >
              <span className="eyebrow">WORD OF THE DAY</span>
              <span className="word-of-day__term">{wordOfDay.term}</span>
              <span className="word-of-day__definition">
                {wordOfDay.definition}
              </span>
              <span className="word-of-day__open">
                Open profile <ArrowUpRight size={15} />
              </span>
            </button>
          )}

          {recent.length > 0 && (
            <section className="recent-searches">
              <h2>Recent searches</h2>
              <div className="recent-searches__list">
                {recent.map((item) => {
                  const localEntry = entries.find(
                    (entry) =>
                      entry.term.toLowerCase() === item.term ||
                      entry.aliases?.some(
                        (alias) => alias.toLowerCase() === item.term,
                      ),
                  );
                  return (
                    <button
                      type="button"
                      key={item.term}
                      onClick={() => void openTerm(item.term, localEntry)}
                    >
                      {item.term}
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {collections.length > 0 && (
            <section className="explore-collections" aria-label="Collections">
              <div className="explore-section-heading">
                <h2>Collections</h2>
                <span>Curated from your deck</span>
              </div>
              <div className="explore-collections__rail">
                {collections.map((collection) => (
                  <button
                    className="explore-collection-card"
                    type="button"
                    key={collection.label}
                    onClick={() => setCategory(collection.label)}
                  >
                    <span className="eyebrow">COLLECTION</span>
                    <strong>{collection.label}</strong>
                    <span>{collection.count} {collection.count === 1 ? "entry" : "entries"}</span>
                  </button>
                ))}
              </div>
            </section>
          )}

          <section className="explore-categories" aria-label="Explore categories">
            <div className="explore-section-heading">
              <h2>Browse by category</h2>
            </div>
            <div className="explore-categories__rail">
              {exploreCategories.map((item) => (
                <button
                  type="button"
                  key={item}
                  aria-pressed={category === item}
                  className={category === item ? "is-active" : ""}
                  onClick={() => setCategory(item)}
                >
                  {item}
                </button>
              ))}
            </div>
          </section>

          <section className="explore-collection">
            <div className="explore-section-heading">
              <h2>{category === "Trending" ? "Trending words" : category}</h2>
              <span>{discoveryEntries.length} entries</span>
            </div>
            <div className="explore-grid">
              {discoveryEntries.map((entry) => (
                <button
                  type="button"
                  className="entry-card entry-card--compact"
                  data-entry-type={entry.type}
                  key={entry.id}
                  onClick={() => openProfile(entry.id)}
                >
                  <span className="entry-card__meta">
                    <span className="entry-card__type" data-entry-type={entry.type}>
                      {entry.type.replace("_", " ")}
                    </span>
                    {entry.frequencyRank && (
                      <span className="entry-card__rank">#{entry.frequencyRank.toLocaleString()}</span>
                    )}
                  </span>
                  <span className="entry-card__term">{entry.term}</span>
                  <span className="entry-card__definition">{entry.definition}</span>
                </button>
              ))}
            </div>
            {discoveryEntries.length === 0 && (
              <div className="explore-empty" role="status">
                <p>No entries in this category yet.</p>
              </div>
            )}
          </section>
        </>
      )}
    </section>
  );
}
