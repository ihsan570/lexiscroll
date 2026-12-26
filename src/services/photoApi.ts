import { db } from "../db/database";
import type {
  LexiEntry,
  LexiPhoto,
  LexiPhotoMetadata,
  LexiPhotoNoMatch,
  LexiPhotoSource,
} from "../types/lexiscroll";

interface PixabayHit {
  id: number;
  pageURL: string;
  user: string;
  webformatURL?: string;
  previewURL?: string;
}

interface PixabayResponse {
  hits: unknown[];
}

interface OpenverseImage {
  id: string;
  url: string;
  creator?: string | null;
  foreign_landing_url: string;
}

interface OpenverseResponse {
  results: unknown[];
}

const MAX_PHOTO_AGE = 24 * 60 * 60 * 1000;
const PIXABAY_TIMEOUT = 8_000;
const PIXABAY_API_KEY = import.meta.env.VITE_PIXABAY_API_KEY?.trim();
const PHOTO_SOURCES: LexiPhotoSource[] = ["pixabay", "openverse"];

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
    (isHttpsUrl(value.webformatURL) || isHttpsUrl(value.previewURL))
  );
}

function isPhotoSource(value: unknown): value is LexiPhotoSource {
  return value === "pixabay" || value === "openverse";
}

function isOpenverseImage(value: unknown): value is OpenverseImage {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    isHttpsUrl(value.url) &&
    (value.creator === undefined ||
      value.creator === null ||
      typeof value.creator === "string") &&
    isHttpsUrl(value.foreign_landing_url)
  );
}

function isPixabayResponse(value: unknown): value is PixabayResponse {
  return isRecord(value) && Array.isArray(value.hits);
}

function isOpenverseResponse(value: unknown): value is OpenverseResponse {
  return isRecord(value) && Array.isArray(value.results);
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

async function fetchOpenverse(term: string): Promise<OpenverseResponse> {
  const url = new URL("https://api.openverse.org/v1/images/");
  url.searchParams.set("q", term);
  url.searchParams.set("page_size", "3");
  url.searchParams.set("mature", "false");

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PIXABAY_TIMEOUT);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) {
      throw new Error(`Openverse lookup failed with HTTP ${response.status}.`);
    }

    const payload: unknown = await response.json();
    if (!isOpenverseResponse(payload)) {
      throw new Error("Openverse returned an invalid response.");
    }
    return payload;
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error("Openverse lookup timed out after 8 seconds.");
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function toPixabayPhoto(hit: PixabayHit, fetchedAt: number): LexiPhoto {
  const url = isHttpsUrl(hit.webformatURL)
    ? hit.webformatURL
    : hit.previewURL;
  if (!isHttpsUrl(url)) {
    throw new Error("Pixabay returned an image without a usable URL.");
  }
  return {
    source: "pixabay",
    id: String(hit.id),
    url,
    user: hit.user,
    pageURL: hit.pageURL,
    fetchedAt,
  };
}

function toOpenversePhoto(
  image: OpenverseImage,
  fetchedAt: number,
): LexiPhoto {
  return {
    source: "openverse",
    id: image.id,
    url: image.url,
    user: image.creator || "Openverse",
    pageURL: image.foreign_landing_url,
    fetchedAt,
  };
}

function normalizePhotoMetadata(
  value: unknown,
): LexiPhotoMetadata | null | undefined {
  if (value === undefined || value === null) {
    return value;
  }
  if (!isRecord(value) || typeof value.fetchedAt !== "number") {
    return undefined;
  }

  if (value.noMatch === true) {
    const sources: LexiPhotoSource[] = Array.isArray(value.noMatchSources)
      ? value.noMatchSources.filter(isPhotoSource)
      : ["pixabay"];
    return {
      noMatch: true,
      fetchedAt: value.fetchedAt,
      noMatchSources: sources,
    };
  }

  const id =
    typeof value.id === "string" || typeof value.id === "number"
      ? String(value.id)
      : "";
  const source = isPhotoSource(value.source) ? value.source : "pixabay";
  if (
    !id ||
    !isHttpsUrl(value.url) ||
    typeof value.user !== "string" ||
    !isHttpsUrl(value.pageURL)
  ) {
    return undefined;
  }
  return {
    source,
    id,
    url: value.url,
    user: value.user,
    pageURL: value.pageURL,
    fetchedAt: value.fetchedAt,
  };
}

function photoMetadataMatches(
  stored: unknown,
  normalized: LexiPhotoMetadata,
): boolean {
  if (!isRecord(stored) || typeof stored.fetchedAt !== "number") {
    return false;
  }
  if ("noMatch" in normalized) {
    const storedSources = stored.noMatchSources;
    return (
      stored.noMatch === true &&
      Array.isArray(storedSources) &&
      storedSources.every(isPhotoSource) &&
      storedSources.length === normalized.noMatchSources?.length &&
      normalized.noMatchSources?.every(
        (source) => storedSources.includes(source),
      ) === true
    );
  }
  return (
    stored.source === normalized.source &&
    stored.id === normalized.id &&
    stored.url === normalized.url &&
    stored.user === normalized.user &&
    stored.pageURL === normalized.pageURL &&
    stored.fetchedAt === normalized.fetchedAt
  );
}

function isRecentPhoto(photo: LexiPhoto, now: number): boolean {
  return (
    (photo.source !== "pixabay" ||
      !photo.url.toLowerCase().includes("pixabay.com/get/")) &&
    now - photo.fetchedAt < MAX_PHOTO_AGE
  );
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
  if (!navigator.onLine) {
    return entry;
  }

  const storedEntry = (await db.entries.get(entry.id)) ?? entry;
  const photoLookup = await db.photos.get(entry.id);
  const rawSavedPhoto =
    storedEntry.photo !== undefined
      ? storedEntry.photo
      : photoLookup?.photo;
  const normalizedPhoto = normalizePhotoMetadata(rawSavedPhoto);
  let currentEntry = storedEntry;
  let savedPhoto = normalizedPhoto;

  if (savedPhoto === null) {
    savedPhoto = {
      noMatch: true,
      fetchedAt: photoLookup?.fetchedAt ?? Date.now(),
      noMatchSources: ["pixabay"],
    };
  }

  if (
    savedPhoto &&
    !photoMetadataMatches(storedEntry.photo, savedPhoto)
  ) {
    currentEntry = await persistPhoto(
      currentEntry,
      savedPhoto,
      upsertEntries,
    );
  }

  if (savedPhoto && !("noMatch" in savedPhoto)) {
    if (isRecentPhoto(savedPhoto, Date.now())) {
      return currentEntry;
    }

    if (savedPhoto.source === "pixabay") {
      if (!PIXABAY_API_KEY) {
        return currentEntry;
      }
      try {
        const refreshed = await fetchPixabay({ id: savedPhoto.id });
        const hit = refreshed.hits.find(
          (candidate) =>
            isPixabayHit(candidate) &&
            String(candidate.id) === savedPhoto.id,
        );
        return hit && isPixabayHit(hit)
          ? persistPhoto(
              currentEntry,
              toPixabayPhoto(hit, Date.now()),
              upsertEntries,
            )
          : currentEntry;
      } catch (error) {
        console.warn(
          `Could not refresh the saved Pixabay image for "${entry.term}".`,
          error,
        );
        return currentEntry;
      }
    }

    try {
      const refreshed = await fetchOpenverse(currentEntry.term);
      const image = refreshed.results.find(
        (candidate) =>
          isOpenverseImage(candidate) && candidate.id === savedPhoto.id,
      );
      return image && isOpenverseImage(image)
        ? persistPhoto(
            currentEntry,
            toOpenversePhoto(image, Date.now()),
            upsertEntries,
          )
        : currentEntry;
    } catch (error) {
      console.warn(
        `Could not refresh the saved Openverse image for "${entry.term}".`,
        error,
      );
      return currentEntry;
    }
  }

  const failedSources = new Set(
    savedPhoto?.noMatchSources ?? [],
  );
  if (savedPhoto && "noMatch" in savedPhoto && !savedPhoto.noMatchSources) {
    failedSources.add("pixabay");
  }

  if (PIXABAY_API_KEY && !failedSources.has("pixabay")) {
    try {
      const response = await fetchPixabay({
        q: currentEntry.term,
        image_type: "photo",
        orientation: "vertical",
        safesearch: "true",
        per_page: "3",
      });
      const firstHit = response.hits[0];
      if (firstHit !== undefined) {
        if (!isPixabayHit(firstHit)) {
          throw new Error("Pixabay returned an invalid image result.");
        }
        return persistPhoto(
          currentEntry,
          toPixabayPhoto(firstHit, Date.now()),
          upsertEntries,
        );
      }
      failedSources.add("pixabay");
    } catch (error) {
      console.warn(
        `Pixabay lookup failed for "${currentEntry.term}"; trying Openverse.`,
        error,
      );
      failedSources.add("pixabay");
    }
  }

  if (!failedSources.has("openverse")) {
    try {
      const response = await fetchOpenverse(currentEntry.term);
      const firstImage = response.results[0];
      if (firstImage !== undefined) {
        if (!isOpenverseImage(firstImage)) {
          throw new Error("Openverse returned an invalid image result.");
        }
        return persistPhoto(
          currentEntry,
          toOpenversePhoto(firstImage, Date.now()),
          upsertEntries,
        );
      }
      failedSources.add("openverse");
    } catch (error) {
      console.warn(
        `Openverse lookup failed for "${currentEntry.term}".`,
        error,
      );
      failedSources.add("openverse");
    }
  }

  const noMatch: LexiPhotoNoMatch = {
    noMatch: true,
    fetchedAt: Date.now(),
    noMatchSources: PHOTO_SOURCES.filter((source) =>
      failedSources.has(source),
    ),
  };
  return photoMetadataMatches(currentEntry.photo, noMatch)
    ? currentEntry
    : persistPhoto(currentEntry, noMatch, upsertEntries);
}
