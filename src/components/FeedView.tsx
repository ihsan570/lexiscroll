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
  ensureLexiCard,
  setLexiCardSaved,
  toggleLexiCardMastered,
} from "../db/database";
import { buildFeedQueue } from "../services/feedQueue";
import { speakText } from "../services/tts";
import type {
  FeedMixRatios,
  LexiCard,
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
  const { entries, cards, settings, refreshData } = useAppData();
  const [scope, setScope] = useState<FeedScope>(
    isFeedScope(filter.scope) ? filter.scope : "for-you",
  );
  const [type, setType] = useState<FeedType>(filter.type ?? "all");
  const [activeIndex, setActiveIndex] = useState(0);
  const [clipTerm, setClipTerm] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [autoPronounce, setAutoPronounce] = useState(false);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef(new Map<string, HTMLElement>());
  const lastInitialTarget = useRef<string | null>(null);
  const lastAutoPronounced = useRef<string | null>(null);
  const ratios = getFeedMix(
    settings.find((setting) => setting.key === "feedMix")?.value,
  );

  const queue = useMemo(
    () =>
      buildFeedQueue(entries, cards, {
        scope: scope === "for-you" ? "for-you" : scope,
        type: type === "all" ? undefined : type,
        ratios,
      }),
    [entries, cards, scope, type, ratios],
  );
  const cardsByEntry = useMemo(
    () => new Map(cards.map((card) => [card.entryId, card])),
    [cards],
  );

  useEffect(() => {
    const lastIndex = Math.max(0, queue.length - 1);
    // Keep local scroll state within the bounds of the externally filtered queue.
    // oxlint-disable-next-line react/set-state-in-effect
    setActiveIndex((current) => Math.min(current, lastIndex));

    const scroller = scrollerRef.current;
    if (!scroller) {
      return;
    }
    if (queue.length === 0) {
      scroller.scrollTop = 0;
      return;
    }

    const maxScrollTop = lastIndex * scroller.clientHeight;
    if (scroller.scrollTop > maxScrollTop) {
      scroller.scrollTop = maxScrollTop;
    }
  }, [queue.length]);

  useEffect(() => {
    const entry = queue[activeIndex];
    if (
      !autoPronounce ||
      !entry ||
      lastAutoPronounced.current === entry.id
    ) {
      return;
    }

    lastAutoPronounced.current = entry.id;
    void speakText({ text: entry.term }).catch((error: unknown) =>
      setLoadError(
        error instanceof Error ? error.message : "Could not play pronunciation.",
      ),
    );
  }, [activeIndex, autoPronounce, queue]);

  useEffect(() => {
    const targetId = filter.initialEntryId;
    if (!targetId || lastInitialTarget.current === targetId || queue.length === 0) {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      const initialCard = cardRefs.current.get(targetId);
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
        scrollToCard(cardRefs.current.get(queue[0].id));
        lastInitialTarget.current = targetId;
      }
    });

    return () => window.cancelAnimationFrame(frame);
  }, [filter.initialEntryId, queue]);

  const handleScroll = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller || scroller.clientHeight === 0) {
      return;
    }
    setActiveIndex(Math.round(scroller.scrollTop / scroller.clientHeight));
  }, []);

  const updateCard = useCallback(
    async (entryId: string, action: "save" | "master") => {
      try {
        const card = cardsByEntry.get(entryId);
        await ensureLexiCard(entryId);
        const updated =
          action === "save"
            ? await setLexiCardSaved(entryId, !card?.saved)
            : await toggleLexiCardMastered(entryId);

        if (updated) {
          await refreshData();
        }
      } catch (error) {
        setLoadError(
          error instanceof Error ? error.message : "Could not update this card.",
        );
      }
    },
    [cardsByEntry, refreshData],
  );

  const resetPosition = () => {
    setActiveIndex(0);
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
        ) : queue.length === 0 ? (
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
          queue.map((entry, index) => {
            const card = cardsByEntry.get(entry.id);
            return (
              <article
                key={entry.id}
                ref={(element) => {
                  if (element) {
                    cardRefs.current.set(entry.id, element);
                  } else {
                    cardRefs.current.delete(entry.id);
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
                    onClick={() => void updateCard(entry.id, "save")}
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
                    onClick={() => void updateCard(entry.id, "master")}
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

                <span className="feed-card__counter">
                  {index + 1} <span>/</span> {queue.length}
                </span>
              </article>
            );
          })
        )}
      </div>

      {clipTerm && (
        <YouGlishSheet term={clipTerm} onClose={() => setClipTerm(null)} />
      )}
      {queue.length > 0 && (
        <span className="feed-active-index" aria-live="polite">
          Card {Math.min(activeIndex + 1, queue.length)} of {queue.length}
        </span>
      )}
    </section>
  );
}
