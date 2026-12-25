---
name: lexiscroll-app-project
description: Master scope, architecture, tech stack, data flow, and UI/UX blueprint for LexiScroll, a lightweight, free, zero-backend, APK-packaged vocabulary learning mobile app featuring a TikTok-style vertical feed, scroll-snap Quiz mode, Instagram-style Explore and unified search, Library bookmarks grid, and Word Profile pages. Use whenever the user asks to design, scaffold, code, debug, expand, or reference the LexiScroll app project.
---

# LexiScroll App Project

Master blueprint and technical specification for **LexiScroll** (working title), a personal-use, zero-backend, offline-first Android vocabulary app built in VS Code and packaged as a sideloaded APK.

## When to Use

- Whenever the user asks to scaffold, code, debug, or modify any part of LexiScroll (Feed, Quiz, Explore, Unified Search, Word Profile, Library, Stats/Settings, or Capacitor APK build).
- When designing Dexie.js schemas, `ts-fsrs` spaced repetition logic, bundled JSON datasets, Datamuse autocomplete pipelines, FreeDictionaryAPI.com caching, or YouGlish embed integration for this app.

## Core Architecture and Tech Stack

- **Frontend:** React + Vite + Tailwind CSS (dark-mode-first, minimal typography, one-thumb mobile layout).
- **Packaging:** Capacitor wrapped into an Android `.apk`, compiled automatically via GitHub Actions (no local Android Studio required).
- **Local Storage:** IndexedDB via `Dexie.js` (100% local, offline-ready, instant reads).
- **Spaced Repetition:** `ts-fsrs` running completely client-side. One word/entry maps to one FSRS card by default (`entryId`).
- **Content and API Sources:**
  - **Bundled Static JSON:** Top 5k-10k English words, common idioms, phrasal verbs, category tags, and themed collections (0ms load time, works offline).
  - **Datamuse API (`/sug`):** Free live type-ahead autocomplete and typo-tolerant suggestions (`https://api.datamuse.com/sug?s=<query>&max=10`).
  - **FreeDictionaryAPI.com (On-Demand + Cached):** Fetches full definitions, phonetics, and examples grouped by part of speech for online-only words and caches them permanently in `Dexie.js`.
  - **Audio:** `@capacitor-community/text-to-speech` (offline Android native TTS).
  - **Real Video Context:** Lazy-loaded YouGlish Embedded Widget (never pre-loaded during scroll).
- **Deferred / Out of Scope for v1:** Word-matched background stock photos (e.g., Unsplash API) are intentionally put off for now; keep the Feed in pure dark mode.

## Data Schema (Multi-Meaning Support)

Use a grouped `meanings` array so words with multiple parts of speech (noun, verb, adjective) or heteronyms (e.g., _RE-cord_ vs. _re-CORD_) map 1-to-1 with `FreeDictionaryAPI.com` responses:

```ts
export interface WordMeaning {
  partOfSpeech: string;
  phonetic?: string;
  definitions: Array<{
    definition: string;
    example?: string;
    synonyms?: string[];
  }>;
}

export interface LexiEntry {
  id: string;
  term: string;
  type: "word" | "idiom" | "phrasal_verb";
  phonetic?: string;
  partOfSpeech?: string; // primary POS for Feed
  definition: string; // primary 1-line meaning for Feed
  meanings: WordMeaning[];
  examples: string[];
  tags: string[];
  related?: string[];
  frequencyRank?: number;
  source: "bundled" | "api" | "custom";
}
```

## Navigation Structure (5 Bottom Tabs)

Exact order with **Explore** centered:

1. **Feed:** Vertical scroll-snap discovery stream (Home).
2. **Quiz:** TikTok-style vertical scroll-snap active recall quiz mode.
3. **Explore:** Unified live search, Word of the Day, collections carousel, and 2-column discovery grid (center tab).
4. **Library:** TikTok-style Bookmarks 3-column grid for saved, due, and mastered items plus manual quick-add.
5. **Stats:** Minimal progress overview, feed mix ratios, TTS settings, and JSON backup/restore.

## Screen Specifications

### 1. Feed (Home)

- Opens straight into the vertical discovery stream with no login or dashboard clutter.
- **Native Touch Scrolling:** Uses CSS Scroll Snap (`snap-y snap-mandatory`) for natural thumb swiping with native momentum and 60fps performance. Do not include on-screen up/down navigation buttons in the real app.
- **Reusable Component:** Build `<FeedView/>` to accept a filter prop (`{ scope: 'for-you' | 'saved' | 'due' | 'mastered', type?: 'word' | 'idiom' | 'phrasal_verb', initialEntryId?: string }`) so the exact same TikTok scroll experience can be launched from the Feed top switcher, Library Bookmarks grid, or Explore Collections.
- **Top Floating Switcher & Filter Bar:**
  - Scope switcher (like TikTok's _Following | For You_): `For You` (default 60/30/10 mixed discovery stream) | `Saved` | `Due`.
  - Horizontally scrollable type pills beside it: `All` | `Words` | `Idioms` | `Phrasal Verbs`.
  - Auto-pronounce mute/unmute toggle.
- **Card Layout (100vh CSS Scroll Snap, sliding-window DOM of 5-7 cards):**
  - Top-left: Type badge (`WORD`, `IDIOM`, or `PHRASAL VERB`) and status dot (`New` / `Review`).
  - Center (tappable to open Word Profile): Bold term, phonetic spelling, primary part of speech (plus a subtle pill like `+2 meanings` or `noun · verb` when multiple meanings exist), crisp 1-line definition, and one natural example sentence (`Separable` / `Inseparable` tag for phrasal verbs).
  - Right-side TikTok-style action rail (exact order **top to bottom**):
    1. **Save** (toggles `ts-fsrs` queue)
    2. **Know It** (marks mastered)
    3. **Real Clip** (opens YouGlish Bottom Sheet)
    4. **Listen** (offline TTS)
- **Default Feed Mix (`For You`):** `60% New / 30% Due FSRS / 10% Refreshers`. New items are ordered by frequency rank while skipping `mastered` entries.

### 2. Quiz (Active Recall Mode)

- Uses the same 100vh CSS Scroll Snap vertical flow as the Feed so users flick naturally from question to question.
- **Top Scope Filter:** `Due` (default) | `Saved` | `Mixed`.
- **Offline Quiz Formats:**
  - **Definition -> Word** (4 options; pull distractors of the same `type` and similar POS).
  - **Word -> Definition** (includes phonetic/POS hint for heteronyms).
  - **Fill-in-the-Blank** (uses an entry's example sentence with the target term blanked out).
  - **Listening / Audio Guess** (plays offline Android TTS with no text shown).
  - **Rapid True / False** (`Match` / `Nope` buttons).
- **Live FSRS Grading:** Tapping an answer highlights green/red immediately, shows a quick **View Profile** shortcut, and grades the word's `ts-fsrs` card in `Dexie.js` (`Again` if wrong, `Good` if right). Falls back to bundled starter JSON for distractors when the user's library is small.

### 3. YouGlish Bottom Sheet (Overlay)

- Triggered by the **Real Clip** button with zero page navigation.
- Slides up over the bottom 50-55% of the current card while dimming the top half.
- Unmounts and stops audio immediately when swiped down or dismissed.

### 4. Explore and Unified Search (Center Tab)

- **Unified Live Search Bar (debounced ~200-250ms):**
  - Queries Datamuse `/sug` for live autocomplete and typo correction while merging matching local idioms and phrasal verbs.
  - Cross-checks every suggestion against local `Dexie.js` / bundled JSON and displays status badges: `Mastered` (green check), `Learning` (amber dot), `Saved` (offline/cached icon), or cloud icon (online-only; fetches from FreeDictionaryAPI.com on tap and caches permanently).
  - Falls back silently to local-only matches when offline.
- **Random Discovery Dice Icon:** Next to the search bar; jumps directly to a random unfamiliar Word Profile.
- **Recent Searches:** Compact chips showing the last 5 opened profiles.
- **Empty-Search Explore View:**
  - **Word of the Day Hero Card** (deterministically selected from today's date).
  - **Collections / Packs Carousel** (horizontally scrollable themed decks; tapping a pack launches a filtered mini-feed or profile list).
  - **Category Chips:** `Trending`, `Words`, `Idioms`, `Phrasal Verbs`, `Rare Gems`, `Everyday Spoken`, `Formal`, `Business`.
  - **2-Column Explore Grid** with pull-to-refresh shuffle and subtle type color accents.

### 5. Word Profile (Reusable Screen)

- Accessed from Feed, Quiz, Explore, Search, Library, or Related pills via a single `<WordProfile id="..."/>` component.
- Preserves exact scroll position when navigating back.
- **Header:**
  - Bold term, phonetics, type badge, and status pill (`New` / `Learning` / `Mastered`).
  - Primary action row (same visual slot as Follow/Message on TikTok): **Save / Learning** (toggles `ts-fsrs` queue), **Know It** (marks mastered), and **Listen** (offline TTS).
  - Quick Stats row (same visual slot as Followers/Likes on TikTok): **Rank** (e.g., `#4,210`), **Reviewed** (e.g., `3`), and **Next** (e.g., `in 4 days`).
- **3 Tabs:**
  - **Overview:** Definitions grouped by part of speech (`Noun`, `Verb`, `Adjective`) with clean section headers or mini filter chips, matching example sentences, a per-POS **Listen** button when pronunciation changes, nuance tags (`Separable/Inseparable`, `Literal vs. Figurative`), and a local personal note box.
  - **Clips:** Embedded YouGlish widget directly inside the tab.
  - **Related:** Tappable pills for synonyms, antonyms, word family, and similar idioms that link directly to each term's Word Profile.

### 6. Library (TikTok-Style Bookmarks Grid) & Quick Add

- **3 minimal underline tabs:** `Saved` | `Due` | `Mastered`.
- **Compact 3-column grid** of dark-mode mini-cards showing the bold term, a subtle type color dot (`Word` / `Idiom` / `Phrasal Verb`), and status.
- **Tap-to-Scroll:** Tapping any tile launches `<FeedView/>` filtered to that tab's scope and scrolled straight to that tapped item.
- Includes a local search bar and **+ Add Custom Card** button (with optional auto-fill from FreeDictionaryAPI.com).

### 7. Stats & Settings

- Minimal stats: Total Mastered, Active Learning Queue, Daily Streak, Cards Due Today.
- Feed mix ratio sliders (New / Due / Refresher).
- TTS controls (US / UK accent and speaking speed).
- Local backup and restore: `Export JSON` and `Import JSON`.

## Gotchas

- Never pre-load YouGlish or YouTube iframes on every feed card; lazy-load only when the user taps Real Clip or opens the Clips tab.
- Keep the Feed DOM lightweight using a sliding window of 5-7 cards around the active index for smooth 60fps Android scrolling.
- Never add on-screen up/down navigation buttons to the real Feed or Quiz; rely strictly on native CSS Scroll Snap touch scrolling.
- Always rely on native Android TTS for word audio instead of fragile external MP3 links.
- Never assume FreeDictionaryAPI.com supports autocomplete or full idioms/phrasal verb discovery; use Datamuse `/sug` for autocomplete and bundled static JSON for idioms and phrasal verbs.
- Keep spaced repetition at one FSRS card per entry (`entryId`) even when a word has multiple meanings; use the personal note box for tricky usages.
