import { db } from "../db/database";
import type {
  LexiEntry,
  LexiPhoto,
  LexiPhotoMetadata,
  LexiPhotoNoMatch,
} from "../types/lexiscroll";

interface PixabayHit {
  id: number;
  pageURL: string;
  user: string;
  webformatURL?: string;
  largeImageURL?: string;
}

interface PixabayResponse {
  hits: unknown[];
}

const MAX_PHOTO_AGE = 24 * 60 * 60 * 1000;
const PIXABAY_TIMEOUT = 8_000;
const PIXABAY_API_KEY = import.meta.env.VITE_PIXABAY_API_KEY?.trim();

export const hasPixabayApiKey = Boolean(PIXABAY_API_KEY);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

function isPixabayHit(value: unknown): value is PixabayHit {
  return (
    isRecord(value) &&
    typeof value.id === "number" &&
    isHttpsUrl(value.pageURL) &&
    typeof value.user === "string" &&
    (isHttpsUrl(value.largeImageURL) || isHttpsUrl(value.webformatURL))
  );
}

function isPixabayResponse(value: unknown): value is PixabayResponse {
  return isRecord(value) && Array.isArray(value.hits);
}

async function fetchPixabay(
  parameters: Record<string, string>,
): Promise<PixabayResponse> {
  if (!PIXABAY_API_KEY) {
    throw new Error("Pixabay API key is not configured.");
  }

  const url = new URL("https://pixabay.com/api/");
  url.searchParams.set("key", PIXABAY_API_KEY);
  for (const [key, value] of Object.entries(parameters)) {
    url.searchParams.set(key, value);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PIXABAY_TIMEOUT);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) {
      throw new Error(`Pixabay lookup failed with HTTP ${response.status}.`);
    }

    const payload: unknown = await response.json();
    if (!isPixabayResponse(payload)) {
      throw new Error("Pixabay returned an invalid response.");
    }
    return payload;
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error("Pixabay lookup timed out after 8 seconds.");
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function toPhoto(hit: PixabayHit, fetchedAt: number): LexiPhoto {
  const url = hit.largeImageURL ?? hit.webformatURL;
  if (!url) {
    throw new Error("Pixabay returned an image without a usable URL.");
  }
  return {
    id: hit.id,
    url,
    user: hit.user,
    pageURL: hit.pageURL,
    fetchedAt,
  };
}

function isRecentPhoto(photo: LexiPhoto, now: number): boolean {
  return now - photo.fetchedAt < MAX_PHOTO_AGE;
}

async function persistPhoto(
  entry: LexiEntry,
  photo: LexiPhotoMetadata | null,
  upsertEntries: (entries: LexiEntry[]) => Promise<void>,
): Promise<LexiEntry> {
  const updatedEntry = { ...entry, photo };
  await upsertEntries([updatedEntry]);
  return updatedEntry;
}

export async function ensureEntryPhoto(
  entry: LexiEntry,
  upsertEntries: (entries: LexiEntry[]) => Promise<void>,
): Promise<LexiEntry> {
  if (!PIXABAY_API_KEY || !navigator.onLine) {
    return entry;
  }

  const storedEntry = (await db.entries.get(entry.id)) ?? entry;
  const photoLookup = await db.photos.get(entry.id);
  const savedPhoto =
    storedEntry.photo !== undefined
      ? storedEntry.photo
      : photoLookup?.photo;

  if (savedPhoto === null) {
    return storedEntry.photo === null
      ? storedEntry
      : persistPhoto(storedEntry, null, upsertEntries);
  }
  if (savedPhoto && "noMatch" in savedPhoto) {
    return storedEntry.photo === savedPhoto
      ? storedEntry
      : persistPhoto(storedEntry, savedPhoto, upsertEntries);
  }
  if (savedPhoto && isRecentPhoto(savedPhoto, Date.now())) {
    return storedEntry.photo === savedPhoto
      ? storedEntry
      : persistPhoto(storedEntry, savedPhoto, upsertEntries);
  }

  if (savedPhoto) {
    const refreshed = await fetchPixabay({ id: String(savedPhoto.id) });
    const hit = refreshed.hits.find(
      (candidate) =>
        isPixabayHit(candidate) && candidate.id === savedPhoto.id,
    );
    if (!hit || !isPixabayHit(hit)) {
      return storedEntry;
    }
    return persistPhoto(storedEntry, toPhoto(hit, Date.now()), upsertEntries);
  }

  const response = await fetchPixabay({
    q: storedEntry.term,
    image_type: "photo",
    orientation: "vertical",
    safesearch: "true",
    per_page: "3",
  });
  const firstHit = response.hits[0];
  const fetchedAt = Date.now();
  if (firstHit === undefined) {
    const noMatch: LexiPhotoNoMatch = { noMatch: true, fetchedAt };
    return persistPhoto(storedEntry, noMatch, upsertEntries);
  }
  if (!isPixabayHit(firstHit)) {
    throw new Error("Pixabay returned an invalid image result.");
  }
  return persistPhoto(storedEntry, toPhoto(firstHit, fetchedAt), upsertEntries);
}
