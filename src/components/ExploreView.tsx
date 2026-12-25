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
  const [results, setResults] = useState<SearchSuggestion[]>([]);
  const [recent, setRecent] = useState<SearchHistoryItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openingTerm, setOpeningTerm] = useState<string | null>(null);
  const wordOfDay = useMemo(() => getWordOfDay(entries), [entries]);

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
        <button
          className="explore-random"
          type="button"
          onClick={discoverRandom}
          aria-label="Discover a random word"
        >
          <Shuffle size={18} />
        </button>
      </header>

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
                    <span>{suggestion.type.replace("_", " ")}</span>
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

          <section className="explore-collection">
            <div className="explore-section-heading">
              <h2>Explore the deck</h2>
              <span>{entries.length} entries</span>
            </div>
            <div className="explore-grid">
              {entries.map((entry) => (
                <button
                  type="button"
                  className="entry-card entry-card--compact"
                  key={entry.id}
                  onClick={() => openProfile(entry.id)}
                >
                  <span className="entry-card__type">
                    {entry.type.replace("_", " ")}
                  </span>
                  <span className="entry-card__term">{entry.term}</span>
                  <span className="entry-card__definition">{entry.definition}</span>
                </button>
              ))}
            </div>
          </section>
        </>
      )}
    </section>
  );
}
