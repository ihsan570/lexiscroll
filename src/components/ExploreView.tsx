import { useEffect, useMemo, useState } from "react";
import { ArrowUpRight, Search, Shuffle } from "lucide-react";
import { useAppData } from "./AppDataContext";
import { useAppNavigation } from "./NavigationContext";
import { db } from "../db/database";
import { fetchDictionaryEntry } from "../services/dictionaryApi";
import {
  searchLexiScroll,
  type SearchSuggestion,
} from "../services/searchApi";
import type { LexiEntry, SearchHistoryItem } from "../types/lexiscroll";

const statusLabels: Record<SearchSuggestion["status"], string> = {
  mastered: "Mastered",
  learning: "Learning",
  saved: "Saved",
  cached: "Offline",
  cloud: "Online",
};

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

export default function ExploreView() {
  const { entries, cards, refreshData } = useAppData();
  const { openProfile } = useAppNavigation();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("Trending");
  const [results, setResults] = useState<SearchSuggestion[]>([]);
  const [recent, setRecent] = useState<SearchHistoryItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openingTerm, setOpeningTerm] = useState<string | null>(null);
  const wordOfDay = useMemo(() => getWordOfDay(entries), [entries]);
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
  }, []);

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
            return db.searchHistory
              .orderBy("openedAt")
              .reverse()
              .limit(5)
              .toArray();
          }
          return [];
        })
        .then((items) => {
          if (active) {
            setRecent(items);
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
      openProfile(localEntry.id);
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
      openProfile(entry.id);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Could not load that entry.",
      );
    } finally {
      setOpeningTerm(null);
    }
  };

  const discoverRandom = () => {
    const mastered = new Set(
      cards.filter((card) => card.mastered).map((card) => card.entryId),
    );
    const unfamiliar = entries.filter((entry) => !mastered.has(entry.id));
    const entry = unfamiliar[Math.floor(Math.random() * unfamiliar.length)];
    if (entry) {
      openProfile(entry.id);
    }
  };

  const visibleResults = query.trim() ? results : [];

  return (
    <section className="explore-view" aria-label="Explore vocabulary">
      <header className="explore-heading">
        <div>
          <span className="eyebrow">DISCOVER</span>
          <h1>Explore</h1>
        </div>
      </header>

      <div className="explore-search-row">
        <label className="explore-search">
          <Search size={18} />
          <input
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setResults([]);
              setError(null);
            }}
            placeholder="Search words, idioms, phrasal verbs"
            aria-label="Search vocabulary"
            autoComplete="off"
          />
        </label>
        <button
          className="explore-random"
          type="button"
          onClick={discoverRandom}
          aria-label="Discover a random word"
        >
          <Shuffle size={18} />
        </button>
      </div>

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
              {visibleResults.map((suggestion) => (
                <button
                  type="button"
                  className="suggestion"
                  key={suggestion.term}
                  disabled={openingTerm === suggestion.term}
                  onClick={() =>
                    void openTerm(suggestion.term, suggestion.localEntry)
                  }
                >
                  <span className="suggestion__body">
                    <strong>{suggestion.term}</strong>
                    <span data-entry-type={suggestion.type}>
                      {suggestion.type.replace("_", " ")}
                    </span>
                  </span>
                  <span
                    className={`suggestion-status suggestion-status--${suggestion.status}`}
                  >
                    {statusLabels[suggestion.status]}
                  </span>
                  <ArrowUpRight size={16} aria-hidden="true" />
                </button>
              ))}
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
                    (entry) => entry.term.toLowerCase() === item.term,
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
