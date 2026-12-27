import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ArrowLeft,
  Bookmark,
  Check,
  Clapperboard,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useAppNavigation, type AppTab } from "./NavigationContext";
import { useAppData } from "./AppDataContext";
import YouGlishSheet from "./YouGlishSheet";
import {
  db,
  toggleLexiCardSaved,
  toggleLexiCardMastered,
} from "../db/database";
import {
  cacheDictionaryEntries,
  fetchDictionaryEntry,
  getDictionaryTermPrefix,
  groupOnlineWordEntries,
  normalizeDictionaryTerm,
} from "../services/dictionaryApi";
import {
  buildFeedQueue,
  selectDiverseFeedEntries,
  shuffleFeedItems,
} from "../services/feedQueue";
import { ensureEntryPhoto, recoverEntryPhoto } from "../services/photoApi";
import { speakText } from "../services/tts";
import { useHorizontalSwipe } from "../hooks/useHorizontalSwipe";
import type {
  FeedMixRatios,
  LexiCard,
  LexiEntry,
  LexiPhoto,
} from "../types/lexiscroll";

export interface FeedViewFilter {
  scope?: "for-you" | "saved" | "due" | "mastered";
  initialEntryId?: string;
}

interface FeedViewProps {
  filter?: FeedViewFilter;
  onBack?: () => void;
  persistedForYouState?: FeedPersistentState | null;
  onForYouStateChange?: (
    state: FeedPersistentState,
    persistImmediately?: boolean,
  ) => void;
}

type FeedScope = NonNullable<FeedViewFilter["scope"]>;

export interface FeedQueueItem {
  entry: LexiEntry;
  key: string;
  absoluteIndex: number;
}

export interface FeedSession {
  key: string;
  snapshot: FeedQueueItem[];
  appended: FeedQueueItem[];
  totalLoaded: number;
  canAppend: boolean;
}

export interface FeedPersistentState {
  generation: number;
  session: FeedSession;
  activeIndex: number;
  forYouScrollTop: number;
}

interface DatamuseWord {
  word: string;
}

const FEED_BATCH_SIZE = 10;
const MAX_RETAINED_APPEND_ITEMS = 30;
const ONLINE_CANDIDATE_LIMIT = 10;
const ONLINE_LOOKUP_CONCURRENCY = 5;
const ONLINE_SEED_TOPICS = [
  "architecture",
  "emotion",
  "strategy",
  "science",
  "cinema",
  "nature",
  "history",
  "music",
  "travel",
  "psychology",
  "craft",
  "ethics",
  "astronomy",
  "cooking",
  "economics",
  "language",
  "mathematics",
  "sports",
  "geography",
  "technology",
  "mythology",
  "medicine",
  "law",
  "education",
  "art",
  "weather",
  "ocean",
  "agriculture",
  "business",
  "friendship",
  "design",
  "politics",
  "literature",
  "ecology",
  "fashion",
  "engineering",
  "photography",
  "dance",
];
let nextOnlineTopicIndex = 0;

function getNextOnlineTopics(): string[] {
  const topicCount = 6 + Math.floor(Math.random() * 3);
  const topics = Array.from(
    { length: topicCount },
    (_, index) =>
      ONLINE_SEED_TOPICS[
        (nextOnlineTopicIndex + index) % ONLINE_SEED_TOPICS.length
      ],
  );
  nextOnlineTopicIndex =
    (nextOnlineTopicIndex + topicCount) % ONLINE_SEED_TOPICS.length;
  return topics;
}

async function fetchOnlineFeedEntries(
  queuedTerms: ReadonlySet<string>,
  recentlyShown: LexiEntry[],
  signal: AbortSignal,
): Promise<LexiEntry[]> {
  const knownTerms = new Set(
    (await db.entries.toArray()).map((entry) =>
      normalizeDictionaryTerm(entry.term),
    ),
  );
  for (const term of queuedTerms) {
    knownTerms.add(normalizeDictionaryTerm(term));
  }

  const selectedPrefixes = new Set(
    recentlyShown
      .map((entry) => getDictionaryTermPrefix(entry.term))
      .filter(Boolean),
  );
  const topicCandidates = await Promise.all(
    getNextOnlineTopics().map(async (topic) => {
      try {
        const relation = Math.random() < 0.5 ? "ml" : "rel_trg";
        const response = await fetch(
          `https://api.datamuse.com/words?${relation}=${encodeURIComponent(topic)}&max=20`,
          { signal },
        );
        if (!response.ok) {
          throw new Error(
            `Datamuse lookup failed with HTTP ${response.status}.`,
          );
        }

        const payload: unknown = await response.json();
        if (!Array.isArray(payload)) {
          throw new Error("Datamuse returned an invalid response.");
        }
        return shuffleFeedItems(
          payload
            .filter(
              (item): item is DatamuseWord =>
                typeof item === "object" &&
                item !== null &&
                "word" in item &&
                typeof item.word === "string",
            )
            .map((item) => item.word.trim())
            .filter(Boolean),
        );
      } catch (error) {
        if (signal.aborted) {
          throw error;
        }
        console.error(`Datamuse topic lookup failed for "${topic}".`, error);
        return [];
      }
    }),
  );

  const candidateTerms: string[] = [];
  for (const topicWords of topicCandidates) {
    const topicLimit = 1 + Math.floor(Math.random() * 2);
    let topicCount = 0;
    for (const term of topicWords) {
      const key = normalizeDictionaryTerm(term);
      const prefix = getDictionaryTermPrefix(term);
      if (
        !key ||
        !prefix ||
        knownTerms.has(key) ||
        selectedPrefixes.has(prefix)
      ) {
        continue;
      }

      knownTerms.add(key);
      selectedPrefixes.add(prefix);
      candidateTerms.push(term);
      topicCount += 1;
      if (
        topicCount >= topicLimit ||
        candidateTerms.length >= ONLINE_CANDIDATE_LIMIT
      ) {
        break;
      }
    }
    if (candidateTerms.length >= ONLINE_CANDIDATE_LIMIT) {
      break;
    }
  }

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
          return await fetchDictionaryEntry(term, signal, { persist: false });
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

  return groupOnlineWordEntries(fetchedEntries.slice(0, FEED_BATCH_SIZE));
}

const scopes: Array<{ id: FeedScope; label: string }> = [
  { id: "for-you", label: "For You" },
  { id: "saved", label: "Saved" },
  { id: "due", label: "Due" },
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

export default function FeedView({
  filter = {},
  onBack,
  persistedForYouState,
  onForYouStateChange,
}: FeedViewProps) {
  const {
    activeTab,
    openProfile,
    navigateToTab,
    registerBackAction,
  } = useAppNavigation();
  const { entries, cards, settings, refreshData, upsertEntries } = useAppData();
  const savedFeedState =
    onBack || filter.initialEntryId ? null : persistedForYouState;
  const [scope, setScope] = useState<FeedScope>(
    savedFeedState
      ? "for-you"
      : isFeedScope(filter.scope)
        ? filter.scope
        : "for-you",
  );
  const [scopeSlideDirection, setScopeSlideDirection] = useState<
    "forward" | "backward" | null
  >(null);
  const generation = savedFeedState?.generation ?? 0;
  const [activeIndex, setActiveIndex] = useState(
    savedFeedState?.activeIndex ?? 0,
  );
  const [clipTerm, setClipTerm] = useState<string | null>(null);
  const clipBackActionId = useId();
  const [loadError, setLoadError] = useState<string | null>(null);
  const [appendError, setAppendError] = useState<string | null>(null);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [autoPronounce, setAutoPronounce] = useState(false);
  const [isOnline, setIsOnline] = useState(() => navigator.onLine);
  const [failedPhotoUrls, setFailedPhotoUrls] = useState<Set<string>>(
    () => new Set(),
  );
  const photoFallbacksStarted = useRef(new Set<string>());
  const scrollerRef = useRef<HTMLDivElement>(null);
  const lastKnownScrollTop = useRef(savedFeedState?.forYouScrollTop ?? 0);
  const forYouCardHeight = useRef(0);
  const forYouPosition = useRef({
    activeIndex: savedFeedState?.activeIndex ?? 0,
    scrollTop: savedFeedState?.forYouScrollTop ?? 0,
  });
  const scopeRef = useRef(scope);
  const previousActiveTab = useRef<AppTab | null>(null);
  const previousScope = useRef(scope);
  const cardRefs = useRef(new Map<string, HTMLElement>());
  const photoRequests = useRef(new Set<string>());
  const lastInitialTarget = useRef<string | null>(null);
  const lastAutoPronounced = useRef<string | null>(null);
  const batchIndex = useRef(1);
  const isAppending = useRef(false);
  const closeClip = useCallback(() => setClipTerm(null), []);

  useEffect(() => {
    registerBackAction(
      clipBackActionId,
      "clip",
      clipTerm === null ? null : closeClip,
    );
    return () => registerBackAction(clipBackActionId, "clip", null);
  }, [clipBackActionId, clipTerm, closeClip, registerBackAction]);
  const feedMixValue = settings.find((setting) => setting.key === "feedMix")?.value;
  const ratios = useMemo(
    () => getFeedMix(feedMixValue),
    [feedMixValue],
  );

  const queue = useMemo(
    () =>
      buildFeedQueue(entries, cards, {
        scope: scope === "for-you" ? "for-you" : scope,
        ratios,
        batchSize: FEED_BATCH_SIZE,
      }),
    [entries, cards, scope, ratios],
  );
  const sessionKey = `${scope}:${generation}`;
  const [session, setSession] = useState<FeedSession>(() => {
    if (savedFeedState?.session.key === sessionKey) {
      return savedFeedState.session;
    }
    return {
      key: sessionKey,
      snapshot: queue.map((entry, index) => ({
    entry,
    key: `${entry.id}-0-${index}`,
    absoluteIndex: index,
      })),
      appended: [],
      totalLoaded: queue.length,
      canAppend: true,
    };
  });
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
  const entriesById = useMemo(
    () => new Map(entries.map((entry) => [entry.id, entry])),
    [entries],
  );
  const recoverFailedPhoto = useCallback(
    (entry: LexiEntry, photo: LexiPhoto) => {
      const fallbackKey = `${entry.id}\u0000${photo.source}`;
      if (photoFallbacksStarted.current.has(fallbackKey)) {
        return;
      }
      photoFallbacksStarted.current.add(fallbackKey);
      void recoverEntryPhoto(
        entry,
        photo.source,
        photo.url,
        upsertEntries,
      ).catch((error: unknown) => {
        console.error(`Could not recover a photo for "${entry.term}".`, error);
      });
    },
    [upsertEntries],
  );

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
      !isOnline ||
      (activeTab !== "feed" && !onBack)
    ) {
      return;
    }

    const nearbyItems = feedItems.slice(activeIndex, activeIndex + 2);
    for (const item of nearbyItems) {
      const entry = entriesById.get(item.entry.id) ?? item.entry;
      const photo = entry.photo;
      if (
        photo &&
        !("noMatch" in photo) &&
        failedPhotoUrls.has(photo.url)
      ) {
        recoverFailedPhoto(entry, photo);
        continue;
      }
      if (
        photoRequests.current.has(entry.id)
      ) {
        continue;
      }

      photoRequests.current.add(entry.id);
      void ensureEntryPhoto(entry, upsertEntries)
        .catch((error: unknown) => {
          console.error(`Could not load a photo for "${entry.term}".`, error);
        })
        .finally(() => photoRequests.current.delete(entry.id));
    }
  }, [
    activeIndex,
    activeTab,
    entriesById,
    failedPhotoUrls,
    feedItems,
    isOnline,
    onBack,
    upsertEntries,
    recoverFailedPhoto,
  ]);

  const persistForYouState = useCallback(
    (
      nextActiveIndex: number,
      scrollTop: number,
      persistImmediately = false,
    ) => {
      if (
        scope === "for-you" &&
        !onBack &&
        !filter.initialEntryId &&
        onForYouStateChange
      ) {
        onForYouStateChange({
          generation,
          session: currentSession,
          activeIndex: nextActiveIndex,
          forYouScrollTop: scrollTop,
        }, persistImmediately);
      }
    },
    [
      currentSession,
      filter.initialEntryId,
      generation,
      onBack,
      onForYouStateChange,
      scope,
    ],
  );

  useEffect(() => {
    persistForYouState(activeIndex, lastKnownScrollTop.current);
  }, [activeIndex, persistForYouState]);

  useEffect(() => {
    const enteringFeed =
      activeTab === "feed" && previousActiveTab.current !== "feed";
    const enteringForYouScope =
      scope === "for-you" && previousScope.current !== "for-you";
    previousActiveTab.current = activeTab;
    previousScope.current = scope;
    if (
      (!enteringFeed && !enteringForYouScope) ||
      scope !== "for-you" ||
      onBack ||
      filter.initialEntryId
    ) {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      const scroller = scrollerRef.current;
      if (!scroller || scroller.clientHeight === 0) {
        return;
      }
      forYouCardHeight.current = scroller.clientHeight;
      const endSlideCount =
        isLoadingMore ||
        appendError ||
        (currentSession.canAppend && activeIndex >= feedItems.length - 1)
          ? 1
          : 0;
      const lastIndex = Math.max(0, feedItems.length + endSlideCount - 1);
      const restoredTop = Math.min(
        forYouPosition.current.scrollTop,
        lastIndex * scroller.clientHeight,
      );
      scroller.scrollTop = restoredTop;
      const restoredIndex = Math.round(restoredTop / scroller.clientHeight);
      setActiveIndex(restoredIndex);
      lastKnownScrollTop.current = restoredTop;
      forYouPosition.current = {
        activeIndex: restoredIndex,
        scrollTop: restoredTop,
      };
      persistForYouState(restoredIndex, restoredTop, true);
    });

    return () => window.cancelAnimationFrame(frame);
  }, [
    activeTab,
    appendError,
    feedItems.length,
    filter.initialEntryId,
    isLoadingMore,
    onBack,
    persistForYouState,
    scope,
    currentSession.canAppend,
    activeIndex,
  ]);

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
    if (
      !scroller ||
      scroller.clientHeight === 0 ||
      scroller.getClientRects().length === 0
    ) {
      return;
    }
    const nextActiveIndex = Math.round(
      scroller.scrollTop / scroller.clientHeight,
    );
    forYouCardHeight.current = scroller.clientHeight;
    setActiveIndex(nextActiveIndex);
    lastKnownScrollTop.current = scroller.scrollTop;
    if (scope === "for-you") {
      forYouPosition.current = {
        activeIndex: nextActiveIndex,
        scrollTop: scroller.scrollTop,
      };
    }
    persistForYouState(nextActiveIndex, scroller.scrollTop);
  }, [persistForYouState, scope]);

  const appendBatch = useCallback(async () => {
    if (scope !== "for-you" || isAppending.current) {
      return;
    }

    isAppending.current = true;
    setIsLoadingMore(true);
    setAppendError(null);
    const controller = new AbortController();
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 20_000);
    const getRecentlyShownEntries = () => {
      const scroller = scrollerRef.current;
      const visibleIndex =
        scopeRef.current === "for-you" && scroller?.clientHeight
          ? Math.round(scroller.scrollTop / scroller.clientHeight)
          : forYouPosition.current.activeIndex;
      const lastShownIndex = Math.min(visibleIndex, feedItems.length - 1);
      return feedItems
        .slice(Math.max(0, lastShownIndex - 24), lastShownIndex + 1)
        .map((item) => item.entry);
    };
    const getExcludedEntryIds = () => {
      const excluded = new Set(
        feedItems.map((item) => item.entry.id),
      );
      for (const entry of getRecentlyShownEntries()) {
        excluded.add(entry.id);
      }
      return excluded;
    };
    const queuedTerms = new Set(
      feedItems.map((item) => normalizeDictionaryTerm(item.entry.term)),
    );
    let nextEntries: LexiEntry[] = [];
    let onlineEntriesPersisted = false;
    let failureMessage: string | null = null;
    let droppedCount = 0;
    let restoreAfterAppend: { activeIndex: number; scrollTop: number } | null =
      null;

    try {
      if (navigator.onLine) {
        try {
          nextEntries = await fetchOnlineFeedEntries(
            queuedTerms,
            getRecentlyShownEntries(),
            controller.signal,
          );
          const recentEntries = getRecentlyShownEntries();
          const excludedEntryIds = getExcludedEntryIds();
          nextEntries = selectDiverseFeedEntries(
            nextEntries.filter((entry) => !excludedEntryIds.has(entry.id)),
            recentEntries,
            FEED_BATCH_SIZE,
          );
          if (nextEntries.length === 0) {
            throw new Error("No new dictionary entries were found online.");
          }
          await upsertEntries(nextEntries);
          await cacheDictionaryEntries(nextEntries);
          onlineEntriesPersisted = true;
        } catch (error) {
          console.error(
            "Could not load online For You words; using local cards.",
            error,
          );
          nextEntries = [];
          failureMessage = timedOut
            ? "The word search timed out."
            : "Couldn’t load more online words.";
        }
      }

      if (nextEntries.length === 0) {
        const excludedEntryIds = getExcludedEntryIds();
        nextEntries = buildFeedQueue(entries, cards, {
          scope: "for-you",
          ratios,
          batchSize: FEED_BATCH_SIZE,
          excludeEntryIds: excludedEntryIds,
        });
      }
      const uniqueBatchIds = getExcludedEntryIds();
      nextEntries = nextEntries.filter((entry) => {
        if (uniqueBatchIds.has(entry.id)) {
          return false;
        }
        uniqueBatchIds.add(entry.id);
        return true;
      });
      if (!onlineEntriesPersisted) {
        nextEntries = selectDiverseFeedEntries(
          nextEntries,
          getRecentlyShownEntries(),
          FEED_BATCH_SIZE,
        );
      }
    } catch (localError) {
      console.error("Could not build a local For You batch.", localError);
      failureMessage = "Couldn’t load more words.";
    }

    try {
      if (nextEntries.length === 0) {
        setSession({ ...currentSession, canAppend: false });
        setAppendError(
          failureMessage ?? "No more local words are available right now.",
        );
        return;
      }

      if (failureMessage) {
        setAppendError(failureMessage);
      }

      const currentBatch = batchIndex.current;
      batchIndex.current += 1;
      const batch = nextEntries.map((entry, index) => ({
        entry,
        key: `${entry.id}-${currentBatch}-${index}`,
        absoluteIndex: currentSession.totalLoaded + index,
      }));
      const combined = [...currentSession.appended, ...batch];
      droppedCount = Math.max(
        0,
        combined.length - MAX_RETAINED_APPEND_ITEMS,
      );

      const scroller = scrollerRef.current;
      const cardHeight =
        scroller?.clientHeight || forYouCardHeight.current;
      if (cardHeight > 0) {
        const forYouIsActive = scopeRef.current === "for-you";
        const currentScrollTop =
          forYouIsActive && scroller?.clientHeight
            ? scroller.scrollTop
            : forYouPosition.current.scrollTop;
        const visibleIndex =
          forYouIsActive && scroller?.clientHeight
            ? Math.round(currentScrollTop / cardHeight)
            : forYouPosition.current.activeIndex;
        const waitingOnLoader = visibleIndex >= feedItems.length;
        const firstNewIndex =
          currentSession.snapshot.length +
          Math.max(0, currentSession.appended.length - droppedCount);
        const nextIndex = waitingOnLoader
          ? firstNewIndex
          : Math.max(
              0,
              visibleIndex -
                (droppedCount > 0 && visibleIndex >= currentSession.snapshot.length
                  ? droppedCount
                  : 0),
            );
        const nextScrollTop = waitingOnLoader || droppedCount > 0
          ? nextIndex * cardHeight
          : currentScrollTop;
        forYouPosition.current = {
          activeIndex: nextIndex,
          scrollTop: nextScrollTop,
        };
        if (forYouIsActive) {
          lastKnownScrollTop.current = nextScrollTop;
          restoreAfterAppend = forYouPosition.current;
          setActiveIndex(nextIndex);
        }
      }

      const nextSession = {
        key: sessionKey,
        snapshot: currentSession.snapshot,
        appended: combined.slice(droppedCount),
        totalLoaded: currentSession.totalLoaded + batch.length,
        canAppend: true,
      };
      setSession(nextSession);
      if (
        scopeRef.current !== "for-you" &&
        !onBack &&
        !filter.initialEntryId &&
        onForYouStateChange
      ) {
        onForYouStateChange(
          {
            generation,
            session: nextSession,
            activeIndex: forYouPosition.current.activeIndex,
            forYouScrollTop: forYouPosition.current.scrollTop,
          },
          true,
        );
      }
    } finally {
      clearTimeout(timeout);
      window.requestAnimationFrame(() => {
        if (restoreAfterAppend && scopeRef.current === "for-you") {
          const scroller = scrollerRef.current;
          if (scroller) {
            scroller.scrollTop = restoreAfterAppend.scrollTop;
            lastKnownScrollTop.current = restoreAfterAppend.scrollTop;
            forYouPosition.current = {
              activeIndex: restoreAfterAppend.activeIndex,
              scrollTop: restoreAfterAppend.scrollTop,
            };
          }
        }
        setIsLoadingMore(false);
        isAppending.current = false;
      });
    }
  }, [
    cards,
    currentSession,
    entries,
    filter.initialEntryId,
    feedItems,
    generation,
    onBack,
    onForYouStateChange,
    ratios,
    scope,
    sessionKey,
    upsertEntries,
  ]);

  const retryAppend = useCallback(() => {
    setAppendError(null);
    setSession({ ...currentSession, canAppend: true });
    void appendBatch();
  }, [appendBatch, currentSession]);

  useEffect(() => {
    if (
      scope !== "for-you" ||
      !currentSession.canAppend ||
      feedItems.length === 0 ||
      isLoadingMore ||
      appendError ||
      activeIndex < feedItems.length - 4
    ) {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      void appendBatch();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [
    activeIndex,
    appendBatch,
    appendError,
    currentSession.canAppend,
    feedItems,
    isLoadingMore,
    scope,
  ]);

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

  const changeScope = (nextScope: FeedScope) => {
    if (nextScope === scope) {
      return;
    }
    const currentScopeIndex = scopes.findIndex((item) => item.id === scope);
    const nextScopeIndex = scopes.findIndex((item) => item.id === nextScope);
    setScopeSlideDirection(
      currentScopeIndex < nextScopeIndex ? "forward" : "backward",
    );
    if (scope === "for-you") {
      const scroller = scrollerRef.current;
      const scrollTop = scroller?.scrollTop ?? lastKnownScrollTop.current;
      if (scroller?.clientHeight) {
        forYouCardHeight.current = scroller.clientHeight;
      }
      const nextActiveIndex =
        scroller?.clientHeight
          ? Math.round(scrollTop / scroller.clientHeight)
          : activeIndex;
      forYouPosition.current = {
        activeIndex: nextActiveIndex,
        scrollTop,
      };
      persistForYouState(nextActiveIndex, scrollTop, true);
    }

    scopeRef.current = nextScope;
    setScope(nextScope);
    if (nextScope === "for-you") {
      setActiveIndex(forYouPosition.current.activeIndex);
      lastKnownScrollTop.current = forYouPosition.current.scrollTop;
    } else {
      setActiveIndex(0);
      lastKnownScrollTop.current = 0;
      if (scrollerRef.current) {
        scrollerRef.current.scrollTop = 0;
      }
    }
  };

  const feedSwipe = useHorizontalSwipe({
    onSwipe: (direction) => {
      const index = scopes.findIndex((item) => item.id === scope);
      const nextIndex =
        direction === "left"
          ? Math.min(scopes.length - 1, index + 1)
          : Math.max(0, index - 1);
      if (nextIndex !== index) {
        changeScope(scopes[nextIndex].id);
      }
    },
  });

  const backToLibrary = () => {
    if (onBack) {
      onBack();
    } else {
      navigateToTab("library");
    }
  };
  const isAtFeedEnd =
    currentSession.canAppend && activeIndex >= feedItems.length - 1;
  const showLoadingSlide =
    scope === "for-you" && (isLoadingMore || appendError || isAtFeedEnd);
  const showLoadingSpinner =
    isLoadingMore || (!appendError && isAtFeedEnd);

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
                onClick={() => changeScope(item.id)}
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
      </div>

      <div
        key={scope}
        ref={scrollerRef}
        className={`feed-scroller${scopeSlideDirection ? ` scope-slide-in-${scopeSlideDirection}` : ""}`}
        onScroll={handleScroll}
        onTouchStart={feedSwipe.onTouchStart}
        onTouchEnd={feedSwipe.onTouchEnd}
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
                : "Try another feed."}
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
          <>
            {feedItems.map((item, index) => {
              const { entry } = item;
              const card = cardsByEntry.get(entry.id);
              const photoEntry = entriesById.get(entry.id) ?? entry;
              const photoMetadata = photoEntry.photo;
              const photo =
                isOnline &&
                photoMetadata &&
                !("noMatch" in photoMetadata)
                  ? photoMetadata
                  : undefined;
              const visiblePhoto =
                photo && !failedPhotoUrls.has(photo.url) ? photo : undefined;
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
                  data-entry-id={entry.id}
                >
                {visiblePhoto && (
                  <>
                    <img
                      className="feed-card__photo"
                      src={visiblePhoto.url}
                      alt=""
                      aria-hidden="true"
                      loading="lazy"
                      decoding="async"
                      draggable={false}
                      onError={() => {
                        setFailedPhotoUrls((current) => {
                          if (current.has(visiblePhoto.url)) {
                            return current;
                          }
                          const next = new Set(current);
                          next.add(visiblePhoto.url);
                          return next;
                        });
                      }}
                    />
                    <div className="feed-card__photo-scrim" aria-hidden="true" />
                    <a
                      className="feed-card__photo-credit"
                      href={visiblePhoto.pageURL}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`Photo by ${visiblePhoto.user} on ${visiblePhoto.source === "openverse" ? "Openverse" : visiblePhoto.source === "wikimedia" ? "Wikimedia Commons" : "Pixabay"}`}
                    >
                      Photo by {visiblePhoto.user} ·{" "}
                      {visiblePhoto.source === "openverse"
                        ? "Openverse"
                        : visiblePhoto.source === "wikimedia"
                          ? "Wikimedia Commons"
                          : "Pixabay"}
                    </a>
                  </>
                )}
                <div className="feed-card__topline">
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
                  {(entry.partOfSpeech ||
                    (!entry.term.includes(" ") && entry.forms?.length)) && (
                    <span className="feed-card__word-meta">
                      {entry.partOfSpeech && (
                        <span className="feed-card__part-of-speech">
                          {entry.partOfSpeech}
                        </span>
                      )}
                      {!entry.term.includes(" ") &&
                        entry.forms &&
                        entry.forms.length > 0 && (
                        <span className="feed-card__forms-count">
                          +{entry.forms.length} forms
                        </span>
                      )}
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
            })}
            {showLoadingSlide && (
              <section
                className="feed-loading-card"
                role={appendError ? "alert" : "status"}
                aria-live="polite"
              >
                {showLoadingSpinner ? (
                  <>
                    <span
                      className="feed-loading-card__spinner"
                      aria-hidden="true"
                    />
                    <p>Finding more words...</p>
                  </>
                ) : (
                  <>
                    <p>{appendError}</p>
                    <button type="button" onClick={retryAppend}>
                      Tap to retry
                    </button>
                  </>
                )}
              </section>
            )}
          </>
        )}
      </div>

      {clipTerm && (
        <YouGlishSheet term={clipTerm} onClose={closeClip} />
      )}
      {scope !== "for-you" && feedItems.length > 0 && (
        <span className="feed-active-index" aria-live="polite">
          Card {Math.min(activeIndex + 1, feedItems.length)} of {feedItems.length}
        </span>
      )}
    </section>
  );
}
