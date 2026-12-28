# LexiScroll

LexiScroll is a local-first English vocabulary learning app for Android. It turns
discovering and reviewing words into a short-form, vertical scrolling experience:
the same familiar swipe flow is used for vocabulary discovery, active recall, and
saved-word review.

The app is built for personal use, requires no account or backend, and stores
learning progress on the device. The web app is packaged with Capacitor as an
Android APK, so the same React code runs in a browser and on Android.

> **Current scope:** LexiScroll is an offline-capable React application with
> bundled starter content, local progress tracking, live online lookup, and a
> generated debug APK workflow. It is not a hosted or subscription-based service.

## What you can do

LexiScroll currently provides five main areas:

1. **Feed** - A native scroll-snap vertical vocabulary stream with New, Saved,
   Due, and mastered card states. A reusable feed view can open a deck at a
   selected entry and supports save, mastered, text-to-speech, and real-clip
   actions.
2. **Quiz** - Vertical active-recall practice for Due, Saved, or Mixed cards.
   Supported formats include definition-to-word, word-to-definition,
   fill-in-the-blank, listening, and true/false questions. Answers are graded
   immediately and update the FSRS card.
3. **Search / Explore** - Debounced local and Datamuse search, recent searches,
   a deterministic Word of the Day, discovery cards, status indicators, and
   on-demand FreeDictionaryAPI.com lookup with permanent local caching.
4. **Library** - Saved, Due, and Mastered tabs with a compact three-column card
   grid, local filtering, and a custom-card dialog.
5. **Stats** - Mastered and learning totals, streak and due-card summaries,
   configurable feed mix, US/UK TTS preferences, backup/restore, reset, and
   cached-online-entry cleanup.

## Learning model

- One `LexiEntry` maps to one FSRS card identified by `entryId`.
- Saved and mastered states are tracked separately from review scheduling.
- `ts-fsrs` calculates due dates and schedules new reviews after Again, Hard,
  or Good grades.
- Word families and inflected forms can be merged into a canonical entry.
- Multi-meaning entries use grouped meanings and keep one card across noun,
  verb, adjective, and other parts of speech.
- Personal notes, search history, settings, and dictionary lookups are local.

## Offline-first behavior

LexiScroll starts with a bundled starter deck of 10 entries:

| Entry type | Count |
| --- | ---: |
| Words | 6 |
| Idioms | 2 |
| Phrasal verbs | 2 |

The starter deck, learning data, personal notes, settings, and search history are
stored in IndexedDB through Dexie. A seeded card is created for each bundled entry.

Network services are enhancements rather than requirements:

- **Datamuse `/sug`** provides autocomplete and typo-tolerant suggestions.
- **Datamuse word relations** can add frequency and related-term data.
- **FreeDictionaryAPI.com** supplies on-demand definitions, phonetics, examples,
  and synonyms, which are cached in IndexedDB.
- **YouGlish** supplies real-video usage examples through a lazy-loaded bottom
  sheet. Its iframe is only mounted after the user requests it.
- **Android native TTS** and browser speech synthesis provide pronunciation.
- **Pixabay, Openverse, and Wikimedia Commons** integrations can provide optional
  visual enrichment when available; the main vocabulary experience does not
  depend on images.

Offline search falls back to local entries. If a network lookup is unavailable,
the app continues to work with bundled and previously cached data.

## Data model

The core entry shape is defined in
[`src/types/lexiscroll.ts`](src/types/lexiscroll.ts). It includes:

- Entry identity, term, entry type, source, and frequency rank
- Primary feed definition and primary part of speech
- Grouped meanings for multiple parts of speech
- Examples, tags, related terms, aliases, inflected forms, and optional nuance
- Optional cached photo metadata

The Dexie database is in
[`src/db/database.ts`](src/db/database.ts). It maintains these stores:

| Store | Purpose |
| --- | --- |
| `entries` | Bundled, API, and custom vocabulary entries |
| `cards` | FSRS state, save state, mastery state, and review count |
| `dictionaryCache` | Permanently cached online dictionary entries |
| `photos` | Optional cached visual metadata |
| `personalNotes` | Entry-specific user notes |
| `settings` | TTS and feed preferences |
| `searchHistory` | Recently opened search terms |

The database supports JSON export and import, reset to the starter deck, cached
API-entry cleanup, and migration across schema versions.

## Technology

- React 19 and TypeScript
- Vite 8
- Tailwind CSS 4
- Dexie 4 / IndexedDB
- `ts-fsrs`
- Lucide React icons
- Capacitor 9 for Android packaging
- Capacitor Text-to-Speech
- GitHub Actions for debug APK builds

## Project structure

```text
src/
  App.tsx                 App shell, tabs, data context, and profile routing
  components/             Feed, Quiz, Search, Library, Stats, Profile, and overlays
  data/starterDeck.json   Bundled starter vocabulary
  db/database.ts          Dexie schema and local learning operations
  hooks/                  Touch and swipe behavior
  services/               Search, dictionary, TTS, feed, and optional photo services
  types/lexiscroll.ts     Shared application types
  utils/                  Word form and inflection helpers
android/                  Generated Capacitor Android project
.github/workflows/        GitHub Actions APK build
```

## Local development

Requirements:

- Node.js 24 or newer
- npm
- Android Studio or the Android SDK only when installing/running the native app

Install dependencies:

```bash
npm ci
```

Start the Vite development server:

```bash
npm run dev
```

Run the available project checks:

```bash
npm run lint
npm run build
```

Preview the production web build:

```bash
npm run preview
```

## Android APK

Build the web assets and synchronize them into the Android project:

```bash
npm run build
npx cap sync android
```

On Windows, build a debug APK with:

```powershell
cd android
.\gradlew.bat assembleDebug
```

The resulting APK is:

```text
android/app/build/outputs/apk/debug/app-debug.apk
```

For a live native build workflow, you can also run:

```bash
npx cap open android
```

Capacitor app configuration is in
[`capacitor.config.ts`](capacitor.config.ts). The Android application ID is
`com.personal.lexiscroll`.

## Automated APK builds

The workflow in
[`.github/workflows/build-apk.yml`](.github/workflows/build-apk.yml) runs on pushes
to `main`, pull requests, and manual dispatches. It:

1. Uses Node.js 24 and Java 21
2. Installs dependencies with `npm ci`
3. Builds the Vite app
4. Syncs the Android project
5. Runs `gradlew assembleDebug`
6. Uploads `lexiscroll-app-debug` as a downloadable GitHub Actions artifact

## Optional environment configuration

The repository does not require API keys for the core learning experience.
Optional Pixabay visual enrichment can be enabled with a build-time variable:

```env
VITE_PIXABAY_API_KEY=your_pixabay_key
```

The GitHub Actions workflow reads this value from the
`VITE_PIXABAY_API_KEY` repository secret. Do not place secrets directly in source
code or commit a `.env` file.

## Privacy and data ownership

- No account or backend database is used.
- Vocabulary, cards, notes, settings, cache, and history stay in browser
  IndexedDB on the device.
- Online dictionary and autocomplete requests go only to the configured public
  APIs.
- JSON backup and restore lets a user move or preserve their local data.

## Content and implementation notes

- Screen scrolling uses native CSS scroll snap rather than custom up/down controls.
- Feed rendering should remain bounded around the active card for low DOM weight.
- YouGlish is mounted only on request and is unmounted when dismissed.
- Native Android TTS is preferred on the packaged app; browser speech synthesis is
  used for web development.
- FSRS card state remains one card per entry even for words with many meanings.
- Idioms and phrasal verbs are primarily sourced from bundled content.
- The starter deck is intentionally small and may expand independently of the
  application shell.
