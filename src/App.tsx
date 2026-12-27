import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { App as CapApp } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import BottomNav from "./components/BottomNav";
import {
  AppNavigationContext,
  type AppTab,
} from "./components/NavigationContext";
import { AppDataContext } from "./components/AppDataContext";
import FeedView, { type FeedPersistentState } from "./components/FeedView";
import ExploreView from "./components/ExploreView";
import LibraryView from "./components/LibraryView";
import QuizView from "./components/QuizView";
import StatsView from "./components/StatsView";
import WordProfile from "./components/WordProfile";
import { db, seedDatabase, upsertLexiEntries } from "./db/database";
import type {
  LexiCard,
  LexiEntry,
  LexiSetting,
} from "./types/lexiscroll";
import "./App.css";

const tabCopy: Record<AppTab, { heading: string; description: string }> = {
  feed: {
    heading: "For You",
    description: "A little vocabulary for your next scroll.",
  },
  quiz: {
    heading: "Quick practice",
    description: "Pick a word to start a focused review.",
  },
  explore: {
    heading: "Explore",
    description: "Find a new word, phrase, or useful expression.",
  },
  library: {
    heading: "Your library",
    description: "Your vocabulary deck is ready whenever you are.",
  },
  stats: {
    heading: "Your progress",
    description: "Keep learning at your own pace.",
  },
};
const appTabs: AppTab[] = ["feed", "quiz", "explore", "library", "stats"];

interface ProfileRoute {
  entryId: string;
  formTerm?: string;
}

async function loadEntriesByRank(): Promise<LexiEntry[]> {
  const loadedEntries = await db.entries.toArray();
  return loadedEntries.sort(
    (left, right) =>
      (left.frequencyRank ?? Number.POSITIVE_INFINITY) -
      (right.frequencyRank ?? Number.POSITIVE_INFINITY),
  );
}

interface TabPanelProps {
  tab: AppTab;
  quizSessionKey: string;
  forYouState: FeedPersistentState | null;
  dataResetVersion: number;
  onForYouStateChange: (
    state: FeedPersistentState,
    persistImmediately?: boolean,
  ) => void;
  onResetFeedState: () => void;
}

function TabPanel({
  tab,
  quizSessionKey,
  forYouState,
  dataResetVersion,
  onForYouStateChange,
  onResetFeedState,
}: TabPanelProps) {
  switch (tab) {
    case "feed":
      return (
        <FeedView
          key={dataResetVersion}
          filter={{ scope: "for-you" }}
          persistedForYouState={forYouState}
          onForYouStateChange={onForYouStateChange}
        />
      );
    case "quiz":
      return <QuizView key={quizSessionKey} />;
    case "explore":
      return <ExploreView resetVersion={dataResetVersion} />;
    case "library":
      return <LibraryView />;
    case "stats":
      return <StatsView onResetFeedState={onResetFeedState} />;
  }
}

function App() {
  const [activeTab, setActiveTab] = useState<AppTab>("feed");
  const [profileStack, setProfileStack] = useState<ProfileRoute[]>([]);
  const activeTabRef = useRef(activeTab);
  const profileStackRef = useRef(profileStack);
  const backActionsRef = useRef(
    new Map<string, {
      priority: "note" | "clip" | "modal";
      action: () => void;
    }>(),
  );
  const [entries, setEntries] = useState<LexiEntry[]>([]);
  const [cards, setCards] = useState<LexiCard[]>([]);
  const [settings, setSettings] = useState<LexiSetting[]>([]);
  const [dataNow, setDataNow] = useState(0);
  const [dataReady, setDataReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [forYouFeedState, setForYouFeedState] =
    useState<FeedPersistentState | null>(null);
  const [dataResetVersion, setDataResetVersion] = useState(0);
  const forYouFeedStateRef = useRef<FeedPersistentState | null>(null);
  useLayoutEffect(() => {
    activeTabRef.current = activeTab;
    profileStackRef.current = profileStack;
  }, [activeTab, profileStack]);

  const refreshData = useCallback(async () => {
    await seedDatabase();
    const [loadedEntries, loadedCards, loadedSettings] = await Promise.all([
      loadEntriesByRank(),
      db.cards.toArray(),
      db.settings.toArray(),
    ]);
    setEntries(loadedEntries);
    setCards(loadedCards);
    setSettings(loadedSettings);
    setDataNow(Date.now());
    setDataReady(true);
    setLoadError(null);
  }, []);
  const upsertEntries = useCallback(
    async (newEntries: LexiEntry[]) => {
      await upsertLexiEntries(newEntries);
      await refreshData();
    },
    [refreshData],
  );
  const persistForYouState = useCallback(
    (state: FeedPersistentState, persistImmediately = false) => {
      forYouFeedStateRef.current = state;
      setForYouFeedState((current) => {
        if (
          !persistImmediately &&
          current?.session === state.session &&
          current.activeIndex === state.activeIndex &&
          current.generation === state.generation
        ) {
          return current;
        }
        return state;
      });
    },
    [],
  );
  const resetFeedState = useCallback(() => {
    forYouFeedStateRef.current = null;
    setForYouFeedState(null);
    setDataResetVersion((version) => version + 1);
  }, []);

  useEffect(() => {
    let active = true;
    seedDatabase()
      .then(() =>
        Promise.all([
          loadEntriesByRank(),
          db.cards.toArray(),
          db.settings.toArray(),
        ]),
      )
      .then(([loadedEntries, loadedCards, loadedSettings]) => {
        if (active) {
          setEntries(loadedEntries);
          setCards(loadedCards);
          setSettings(loadedSettings);
          setDataNow(Date.now());
          setDataReady(true);
          setLoadError(null);
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setLoadError(
            error instanceof Error ? error.message : "Could not load your deck.",
          );
        }
      });

    return () => {
      active = false;
    };
  }, [refreshData]);

  const navigateToTab = useCallback((tab: AppTab) => {
    setForYouFeedState(forYouFeedStateRef.current);
    setProfileStack([]);
    setActiveTab(tab);
  }, []);
  const openProfile = useCallback((entryId: string, formTerm?: string) => {
    setProfileStack((current) => [...current, { entryId, formTerm }]);
  }, []);
  const closeProfile = useCallback(() => {
    setProfileStack((current) => current.slice(0, -1));
  }, []);
  const registerBackAction = useCallback(
    (
      id: string,
      priority: "note" | "clip" | "modal",
      action: (() => void) | null,
    ) => {
      if (action) {
        backActionsRef.current.set(id, { priority, action });
      } else {
        backActionsRef.current.delete(id);
      }
    },
    [],
  );

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) {
      return;
    }

    let disposed = false;
    let listener: { remove: () => Promise<void> } | null = null;
    CapApp.addListener("backButton", () => {
      const actions = Array.from(backActionsRef.current.values());
      for (let index = actions.length - 1; index >= 0; index -= 1) {
        if (actions[index].priority === "note") {
          actions[index].action();
          return;
        }
      }

      for (let index = actions.length - 1; index >= 0; index -= 1) {
        if (actions[index].priority === "clip") {
          actions[index].action();
          return;
        }
      }

      if (profileStackRef.current.length > 0) {
        closeProfile();
        return;
      }

      for (let index = actions.length - 1; index >= 0; index -= 1) {
        if (actions[index].priority === "modal") {
          actions[index].action();
          return;
        }
      }

      if (activeTabRef.current !== "feed") {
        navigateToTab("feed");
        return;
      }

      void CapApp.exitApp();
    })
      .then((registeredListener) => {
        if (disposed) {
          void registeredListener.remove();
        } else {
          listener = registeredListener;
        }
      })
      .catch((error: unknown) => {
        console.error("Could not register the native back button listener.", error);
      });

    return () => {
      disposed = true;
      if (listener) {
        void listener.remove();
      }
    };
  }, [closeProfile, navigateToTab]);

  const profileRoute = profileStack[profileStack.length - 1] ?? null;
  const profileId = profileRoute?.entryId ?? null;
  const navigation = useMemo(
    () => ({
      activeTab,
      navigateToTab,
      openProfile,
      closeProfile,
      registerBackAction,
    }),
    [activeTab, navigateToTab, openProfile, closeProfile, registerBackAction],
  );
  const data = useMemo(
    () => ({
      entries,
      cards,
      settings,
      now: dataNow,
      upsertEntries,
      refreshData,
    }),
    [entries, cards, settings, dataNow, upsertEntries, refreshData],
  );
  return (
    <AppNavigationContext.Provider value={navigation}>
      <AppDataContext.Provider value={data}>
        <div className="app-shell">
          <main className="app-main">
            {loadError ? (
              <div className="load-error" role="alert">
                <h1>Couldn’t load your deck</h1>
                <p>{loadError}</p>
              </div>
            ) : !dataReady ? (
              <div className="profile-message" role="status">
                <span className="loading-dot" />
                <p>Loading your vocabulary…</p>
              </div>
            ) : (
              appTabs.map((tab) => (
                <div
                  key={tab}
                  id={`tab-panel-${tab}`}
                  className="tab-panel"
                  role="tabpanel"
                  aria-label={tabCopy[tab].heading}
                  hidden={profileId !== null || tab !== activeTab}
                >
                  <TabPanel
                    tab={tab}
                    quizSessionKey={activeTab === "quiz" ? "quiz-active" : "quiz-inactive"}
                    forYouState={forYouFeedState}
                    dataResetVersion={dataResetVersion}
                    onForYouStateChange={persistForYouState}
                    onResetFeedState={resetFeedState}
                  />
                </div>
              ))
            )}
            {profileId !== null && (
              <WordProfile
                id={profileId}
                initialFormTerm={profileRoute?.formTerm}
                onBack={closeProfile}
              />
            )}
          </main>
          {dataReady && profileId === null && <BottomNav />}
        </div>
      </AppDataContext.Provider>
    </AppNavigationContext.Provider>
  );
}

export default App;
