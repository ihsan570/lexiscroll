import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Bookmark,
  Check,
  Clapperboard,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useAppNavigation } from "./NavigationContext";
import { useAppData } from "./AppDataContext";
import YouGlishSheet from "./YouGlishSheet";
import {
  db,
  toggleLexiCardSaved,
  toggleLexiCardMastered,
} from "../db/database";
import { fetchDictionaryEntry } from "../services/dictionaryApi";
import { buildFeedQueue } from "../services/feedQueue";
import { speakText } from "../services/tts";
import type {
  FeedMixRatios,
  LexiCard,
  LexiEntry,
  LexiEntryType,
} from "../types/lexiscroll";

export interface FeedViewFilter {
  scope?: "for-you" | "saved" | "due" | "mastered";
  type?: LexiEntryType;
  initialEntryId?: string;
}

interface FeedViewProps {
  filter?: FeedViewFilter;
  onBack?: () => void;
}

type FeedScope = NonNullable<FeedViewFilter["scope"]>;
type FeedType = "all" | LexiEntryType;

interface FeedQueueItem {
  entry: LexiEntry;
  key: string;
  absoluteIndex: number;
}

interface FeedSession {
  key: string;
  snapshot: FeedQueueItem[];
  appended: FeedQueueItem[];
  totalLoaded: number;
  canAppend: boolean;
}

interface DatamuseWord {
  word: string;
}

const FEED_BATCH_SIZE = 10;
const MAX_RETAINED_APPEND_ITEMS = 30;
const ONLINE_CANDIDATE_LIMIT = 10;
const ONLINE_LOOKUP_CONCURRENCY = 5;

async function fetchOnlineFeedEntries(
  topic: string,
  queuedTerms: ReadonlySet<string>,
): Promise<LexiEntry[]> {
  const response = await fetch(
    `https://api.datamuse.com/words?ml=${encodeURIComponent(topic)}&max=20`,
  );
  if (!response.ok) {
    throw new Error(`Datamuse lookup failed with HTTP ${response.status}.`);
  }

  const payload: unknown = await response.json();
  if (!Array.isArray(payload)) {
    throw new Error("Datamuse returned an invalid response.");
  }

  const knownTerms = new Set(
    (await db.entries.toArray()).map((entry) => entry.term.trim().toLowerCase()),
  );
  for (const term of queuedTerms) {
    knownTerms.add(term.trim().toLowerCase());
  }

  const candidateTerms = payload
    .filter(
      (item): item is DatamuseWord =>
        typeof item === "object" &&
        item !== null &&
        "word" in item &&
        typeof item.word === "string",
    )
    .map((item) => item.word.trim())
    .filter((term) => {
      const key = term.toLowerCase();
      if (!key || knownTerms.has(key)) {
        return false;
      }
      knownTerms.add(key);
      return true;
    })
    .slice(0, ONLINE_CANDIDATE_LIMIT);

  const fetchedEntries: LexiEntry[] = [];
  for (
    let start = 0;
    start < candidateTerms.length && fetchedEntries.length < FEED_BATCH_SIZE;
    start += ONLINE_LOOKUP_CONCURRENCY
  ) {
    const terms = candidateTerms.slice(start, start + ONLINE_LOOKUP_CONCURRENCY);
    const results = await Promise.all(
      terms.map(async (term) => {
        try {
          return await fetchDictionaryEntry(term);
        } catch (error) {
          console.error(`Could not fetch the definition for "${term}".`, error);
          return null;
        }
      }),
    );
    fetchedEntries.push(
      ...results.filter((entry): entry is LexiEntry => entry !== null),
    );
  }

  return fetchedEntries.slice(0, FEED_BATCH_SIZE);
}

const scopes: Array<{ id: FeedScope; label: string }> = [
  { id: "for-you", label: "For You" },
  { id: "saved", label: "Saved" },
  { id: "due", label: "Due" },
];

const typeFilters: Array<{ id: FeedType; label: string }> = [
  { id: "all", label: "All" },
  { id: "word", label: "Words" },
  { id: "idiom", label: "Idioms" },
  { id: "phrasal_verb", label: "Phrasal Verbs" },
];

function isFeedScope(scope: FeedViewFilter["scope"]): scope is FeedScope {
  return (
    scope === "for-you" ||
    scope === "saved" ||
    scope === "due" ||
    scope === "mastered"
  );
}

function getEntryStatus(card: LexiCard | undefined): string {
  if (card?.mastered) {
    return "Mastered";
  }
  if (card && (card.saved || card.reviewCount > 0)) {
    return "Review";
  }
  return "New";
}

function getFeedMix(value: unknown): FeedMixRatios {
  if (
    typeof value === "object" &&
    value !== null &&
    "new" in value &&
    "due" in value &&
    "refresh" in value &&
    typeof value.new === "number" &&
    typeof value.due === "number" &&
    typeof value.refresh === "number" &&
    value.new + value.due + value.refresh === 100
  ) {
    return { new: value.new, due: value.due, refresh: value.refresh };
  }
  return { new: 60, due: 30, refresh: 10 };
}

export default function FeedView({ filter = {}, onBack }: FeedViewProps) {
  const { openProfile, navigateToTab } = useAppNavigation();
  const { entries, cards, settings, refreshData, upsertEntries } = useAppData();
  const [scope, setScope] = useState<FeedScope>(
    isFeedScope(filter.scope) ? filter.scope : "for-you",
  );
  const [type, setType] = useState<FeedType>(filter.type ?? "all");
  const [generation, setGeneration] = useState(0);
  const [activeIndex, setActiveIndex] = useState(0);
  const [clipTerm, setClipTerm] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [autoPronounce, setAutoPronounce] = useState(false);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef(new Map<string, HTMLElement>());
  const lastInitialTarget = useRef<string | null>(null);
  const lastAutoPronounced = useRef<string | null>(null);
  const batchIndex = useRef(1);
  const isAppending = useRef(false);
  const feedMixValue = settings.find((setting) => setting.key === "feedMix")?.value;
  const ratios = useMemo(
    () => getFeedMix(feedMixValue),
    [feedMixValue],
  );

  const queue = useMemo(
    () =>
      buildFeedQueue(entries, cards, {
        scope: scope === "for-you" ? "for-you" : scope,
        type: type === "all" ? undefined : type,
        ratios,
        batchSize: FEED_BATCH_SIZE,
      }),
    [entries, cards, scope, type, ratios],
  );
  const sessionKey = `${scope}:${type}:${generation}`;
  const [session, setSession] = useState<FeedSession>(() => ({
    key: sessionKey,
    snapshot: queue.map((entry, index) => ({
      entry,
      key: `${entry.id}-0-${index}`,
      absoluteIndex: index,
    })),
    appended: [],
    totalLoaded: queue.length,
    canAppend: true,
  }));
  const currentSession = useMemo(
    () =>
      session.key === sessionKey &&
      (session.snapshot.length > 0 || queue.length === 0)
        ? session
        : {
            key: sessionKey,
            snapshot: queue.map((entry, index) => ({
              entry,
              key: `${entry.id}-0-${index}`,
              absoluteIndex: index,
            })),
            appended: [],
            totalLoaded: queue.length,
            canAppend: true,
          },
    [queue, session, sessionKey],
  );
  const feedItems = useMemo(() => {
    if (scope !== "for-you") {
      return queue.map((entry, index) => ({
        entry,
        key: `${entry.id}-0-${index}`,
        absoluteIndex: index,
      }));
    }
    if (currentSession.appended.length === 0) {
      return currentSession.snapshot;
    }
    return [
      ...currentSession.snapshot,
      ...currentSession.appended,
    ];
  }, [currentSession.appended, currentSession.snapshot, queue, scope]);
  const cardsByEntry = useMemo(
    () => new Map(cards.map((card) => [card.entryId, card])),
    [cards],
  );

  useEffect(() => {
    if (
      scope !== "for-you" ||
      queue.length === 0 ||
      (session.key === sessionKey && session.snapshot.length > 0)
    ) {
      return;
    }

    // oxlint-disable-next-line react/set-state-in-effect
    setSession(currentSession);
  }, [currentSession, queue.length, scope, session, sessionKey]);

  useEffect(() => {
    const lastIndex = Math.max(0, feedItems.length - 1);
    // Keep local scroll state within the bounds of the externally filtered queue.
    // oxlint-disable-next-line react/set-state-in-effect
    setActiveIndex((current) => Math.min(current, lastIndex));

    const scroller = scrollerRef.current;
    if (!scroller) {
      return;
    }
    if (feedItems.length === 0) {
      scroller.scrollTop = 0;
      return;
    }

    const maxScrollTop = lastIndex * scroller.clientHeight;
    if (scroller.scrollTop > maxScrollTop) {
      scroller.scrollTop = maxScrollTop;
    }
  }, [feedItems.length]);

  useEffect(() => {
    const item = feedItems[activeIndex];
    const entry = item?.entry;
    if (
      !autoPronounce ||
      !item ||
      lastAutoPronounced.current === item.key
    ) {
      return;
    }

    lastAutoPronounced.current = item.key;
    void speakText({ text: entry.term }).catch((error: unknown) =>
      setLoadError(
        error instanceof Error ? error.message : "Could not play pronunciation.",
      ),
    );
  }, [activeIndex, autoPronounce, feedItems]);

  useEffect(() => {
    const targetId = filter.initialEntryId;
    if (
      !targetId ||
      lastInitialTarget.current === targetId ||
      feedItems.length === 0
    ) {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      const target = feedItems.find((item) => item.entry.id === targetId);
      const initialCard = target
        ? cardRefs.current.get(target.key)
        : undefined;
      const scroller = scrollerRef.current;
      const scrollToCard = (card: HTMLElement | undefined) => {
        if (!card || !scroller) {
          return;
        }
        const cardTop =
          card.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top +
          scroller.scrollTop;
        scroller.scrollTop = cardTop;
      };
      if (initialCard) {
        scrollToCard(initialCard);
        lastInitialTarget.current = targetId;
      } else {
        scrollToCard(
          feedItems[0] ? cardRefs.current.get(feedItems[0].key) : undefined,
        );
        lastInitialTarget.current = targetId;
      }
    });

    return () => window.cancelAnimationFrame(frame);
  }, [filter.initialEntryId, feedItems]);

  const handleScroll = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller || scroller.clientHeight === 0) {
      return;
    }
    setActiveIndex(Math.round(scroller.scrollTop / scroller.clientHeight));
  }, []);

  const appendBatch = useCallback(async () => {
    if (
      scope !== "for-you" ||
      !currentSession.canAppend ||
      isAppending.current
    ) {
      return;
    }

    isAppending.current = true;
    const recentItems = feedItems.slice(-3);
    const excludeEntryIds = new Set(
      recentItems.map((item) => item.entry.id),
    );
    const queuedTerms = new Set(
      feedItems.map((item) => item.entry.term.trim().toLowerCase()),
    );
    let nextEntries: LexiEntry[] = [];

    try {
      if (
        navigator.onLine &&
        (type === "all" || type === "word")
      ) {
        const topic =
          feedItems[activeIndex]?.entry.term ??
          feedItems[feedItems.length - 3]?.entry.term;
        if (topic) {
          nextEntries = await fetchOnlineFeedEntries(topic, queuedTerms);
          if (nextEntries.length === 0) {
            throw new Error("No new dictionary entries were found online.");
          }
          await upsertEntries(nextEntries);
        }
      }

      if (nextEntries.length === 0) {
        nextEntries = buildFeedQueue(entries, cards, {
          scope: "for-you",
          type: type === "all" ? undefined : type,
          ratios,
          batchSize: FEED_BATCH_SIZE,
          excludeEntryIds,
        });
      }
    } catch (error) {
      console.error(
        "Could not load online For You words; using local cards.",
        error,
      );
      try {
        nextEntries = buildFeedQueue(entries, cards, {
          scope: "for-you",
          type: type === "all" ? undefined : type,
          ratios,
          batchSize: FEED_BATCH_SIZE,
          excludeEntryIds,
        });
      } catch (localError) {
        isAppending.current = false;
        setLoadError(
          localError instanceof Error
            ? localError.message
            : "Could not load more cards.",
        );
        return;
      }
    }

    if (nextEntries.length === 0) {
      setSession({ ...currentSession, canAppend: false });
      window.requestAnimationFrame(() => {
        isAppending.current = false;
      });
      return;
    }

    const currentBatch = batchIndex.current;
    batchIndex.current += 1;
    const batch = nextEntries.map((entry, index) => ({
      entry,
      key: `${entry.id}-${currentBatch}-${index}`,
      absoluteIndex: currentSession.totalLoaded + index,
    }));
    const combined = [...currentSession.appended, ...batch];
    const droppedCount = Math.max(
      0,
      combined.length - MAX_RETAINED_APPEND_ITEMS,
    );
    setSession({
      key: sessionKey,
      snapshot: currentSession.snapshot,
      appended: combined.slice(droppedCount),
      totalLoaded: currentSession.totalLoaded + batch.length,
      canAppend: true,
    });

    if (droppedCount > 0) {
      setActiveIndex((current) =>
        current >= currentSession.snapshot.length
          ? Math.max(currentSession.snapshot.length, current - droppedCount)
          : current,
      );
    }
    window.requestAnimationFrame(() => {
      if (droppedCount > 0 && scrollerRef.current) {
        const scroller = scrollerRef.current;
        scroller.scrollTop = Math.max(
          0,
          scroller.scrollTop - droppedCount * scroller.clientHeight,
        );
      }
      isAppending.current = false;
    });
  }, [
    activeIndex,
    cards,
    currentSession,
    entries,
    feedItems,
    ratios,
    scope,
    sessionKey,
    type,
    upsertEntries,
  ]);

  useEffect(() => {
    if (
      scope !== "for-you" ||
      !currentSession.canAppend ||
      feedItems.length === 0
    ) {
      return;
    }

    const scroller = scrollerRef.current;
    const targetItem = feedItems[Math.max(0, feedItems.length - 3)];
    const target = targetItem ? cardRefs.current.get(targetItem.key) : undefined;
    if (!scroller || !target) {
      return;
    }

    const observer = new IntersectionObserver(
      (observations) => {
        if (observations.some((observation) => observation.isIntersecting)) {
          void appendBatch();
        }
      },
      {
        root: scroller,
        rootMargin: "0px 0px 18% 0px",
        threshold: 0.1,
      },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [appendBatch, currentSession.canAppend, feedItems, scope]);

  const updateCard = useCallback(
    async (entry: LexiEntry, action: "save" | "master") => {
      try {
        if (scope === "for-you") {
          setSession(currentSession);
        }
        if (action === "save") {
          await toggleLexiCardSaved(entry);
        } else {
          await toggleLexiCardMastered(entry);
        }

        await refreshData();
      } catch (error) {
        setLoadError(
          error instanceof Error ? error.message : "Could not update this card.",
        );
      }
    },
    [currentSession, refreshData, scope],
  );

  const resetPosition = () => {
    setActiveIndex(0);
    setGeneration((current) => current + 1);
    setLoadError(null);
    lastAutoPronounced.current = null;
    isAppending.current = false;
    if (scrollerRef.current) {
      scrollerRef.current.scrollTop = 0;
    }
  };

  const backToLibrary = () => {
    if (onBack) {
      onBack();
    } else {
      navigateToTab("library");
    }
  };

  return (
    <section className="feed-view" aria-label="Vocabulary feed">
      <div className={`feed-controls${onBack ? " has-back" : ""}`}>
        {onBack && (
          <button
            type="button"
            className="feed-back-button"
            onClick={onBack}
            aria-label="Back to library"
          >
            <ArrowLeft size={19} />
          </button>
        )}
        <div className="feed-control-top">
          <div className="feed-scope-switcher" role="tablist" aria-label="Feed scope">
            {scopes.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={scope === item.id}
                className={scope === item.id ? "is-active" : ""}
                onClick={() => {
                  setScope(item.id);
                  resetPosition();
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className={`feed-auto-toggle${autoPronounce ? " is-active" : ""}`}
            aria-label={`Auto-pronounce ${autoPronounce ? "on" : "off"}`}
            aria-pressed={autoPronounce}
            onClick={() => {
              const next = !autoPronounce;
              if (next) {
                lastAutoPronounced.current = null;
              }
              setAutoPronounce(next);
            }}
          >
            {autoPronounce ? <Volume2 size={17} /> : <VolumeX size={17} />}
          </button>
        </div>
        <div className="feed-type-filters" aria-label="Filter by type">
          {typeFilters.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={type === item.id}
              className={type === item.id ? "is-active" : ""}
              onClick={() => {
                setType(item.id);
                resetPosition();
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <div
        ref={scrollerRef}
        className="feed-scroller"
        onScroll={handleScroll}
        aria-label="Scroll through vocabulary cards"
      >
        {loadError ? (
          <div className="feed-empty" role="alert">
            <p>{loadError}</p>
          </div>
        ) : feedItems.length === 0 ? (
          <div className="feed-empty" role="status">
            <span className="eyebrow">{scope.toUpperCase()}</span>
            <h2>{scope === "due" ? "You’re all caught up" : "Nothing here yet"}</h2>
            <p>
              {scope === "due"
                ? "There are no cards due for review right now."
                : "Try another feed or type filter."}
            </p>
            <button
              type="button"
              className="feed-empty__back"
              onClick={backToLibrary}
            >
              <ArrowLeft size={16} />
              Back to Library
            </button>
          </div>
        ) : (
          feedItems.map((item, index) => {
            const { entry } = item;
            const card = cardsByEntry.get(entry.id);
            return (
              <article
                key={item.key}
                ref={(element) => {
                  if (element) {
                    cardRefs.current.set(item.key, element);
                  } else {
                    cardRefs.current.delete(item.key);
                  }
                }}
                className="feed-card"
                data-entry-type={entry.type}
                data-entry-id={entry.id}
              >
                <div className="feed-card__topline">
                  <span className="feed-type-badge">
                    {entry.type.replace("_", " ")}
                  </span>
                  <span className="feed-status">
                    <span
                      className={`feed-status__dot feed-status__dot--${getEntryStatus(card).toLowerCase()}`}
                    />
                    {getEntryStatus(card)}
                  </span>
                </div>

                <button
                  type="button"
                  className="feed-card__content"
                  onClick={() => openProfile(entry.id)}
                  aria-label={`Open ${entry.term} profile`}
                >
                  {entry.partOfSpeech && (
                    <span className="feed-card__part-of-speech">
                      {entry.partOfSpeech}
                    </span>
                  )}
                  <span className="feed-card__term">{entry.term}</span>
                  {entry.phonetic && (
                    <span className="feed-card__phonetic">{entry.phonetic}</span>
                  )}
                  {entry.meanings.length > 1 && (
                    <span className="feed-card__meanings">
                      +{entry.meanings.length} meanings
                    </span>
                  )}
                  <span className="feed-card__definition">{entry.definition}</span>
                  {entry.examples[0] && (
                    <span className="feed-card__example">
                      “{entry.examples[0]}”
                    </span>
                  )}
                  {entry.nuance && (
                    <span className="feed-card__nuance">{entry.nuance}</span>
                  )}
                  <span className="feed-card__hint">Tap for full profile ›</span>
                </button>

                <aside className="feed-action-rail" aria-label="Card actions">
                  <button
                    type="button"
                    className={card?.saved ? "is-selected" : ""}
                    aria-label={card?.saved ? "Unsave" : "Save"}
                    onClick={() => void updateCard(entry, "save")}
                  >
                    <Bookmark size={20} fill={card?.saved ? "currentColor" : "none"} />
                    <span>Save</span>
                  </button>
                  <button
                    type="button"
                    className={card?.mastered ? "is-selected" : ""}
                    aria-label={
                      card?.mastered ? "Remove mastered status" : "Know It"
                    }
                    aria-pressed={Boolean(card?.mastered)}
                    onClick={() => void updateCard(entry, "master")}
                  >
                    <Check size={21} />
                    <span>{card?.mastered ? "Mastered" : "Know It"}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={`Real Clip for ${entry.term}`}
                    onClick={() => setClipTerm(entry.term)}
                  >
                    <Clapperboard size={20} />
                    <span>Real Clip</span>
                  </button>
                  <button
                    type="button"
                    aria-label={`Listen to ${entry.term}`}
                    onClick={() => {
                      void speakText({ text: entry.term }).catch((error: unknown) =>
                        setLoadError(
                          error instanceof Error
                            ? error.message
                            : "Could not play pronunciation.",
                        ),
                      );
                    }}
                  >
                    <Volume2 size={20} />
                    <span>Listen</span>
                  </button>
                </aside>

                {scope !== "for-you" && (
                  <span className="feed-card__counter">
                    {index + 1}
                    <span>/</span>
                    {feedItems.length}
                  </span>
                )}
              </article>
            );
          })
        )}
      </div>

      {clipTerm && (
        <YouGlishSheet term={clipTerm} onClose={() => setClipTerm(null)} />
      )}
      {scope !== "for-you" && feedItems.length > 0 && (
        <span className="feed-active-index" aria-live="polite">
          Card {Math.min(activeIndex + 1, feedItems.length)} of {feedItems.length}
        </span>
      )}
    </section>
  );
}
