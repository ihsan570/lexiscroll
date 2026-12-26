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

type PhotoSource = LexiPhotoSource;

class PhotoHttpError extends Error {
  readonly source: PhotoSource;
  readonly status: number;

  constructor(source: PhotoSource, status: number) {
    const name =
      source === "pixabay"
        ? "Pixabay"
        : source === "openverse"
          ? "Openverse"
          : "Wikimedia Commons";
    super(`${name} lookup failed with HTTP ${status}.`);
    this.source = source;
    this.status = status;
  }
}

const MAX_PHOTO_AGE = 24 * 60 * 60 * 1000;
const PIXABAY_TIMEOUT = 8_000;
const SOURCE_COOLDOWN = 60_000;
const PIXABAY_API_KEY = import.meta.env.VITE_PIXABAY_API_KEY?.trim();
const PHOTO_SOURCES: PhotoSource[] = ["pixabay", "openverse", "wikimedia"];
const sourceCooldownUntil: Partial<Record<PhotoSource, number>> = {};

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
  return (
    value === "pixabay" ||
    value === "openverse" ||
    value === "wikimedia"
  );
}

function getCooldownDuration(response: Response): number {
  const retryAfter = response.headers.get("Retry-After");
  if (retryAfter !== null) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.max(SOURCE_COOLDOWN, seconds * 1000);
    }
    const retryAt = Date.parse(retryAfter);
    if (Number.isFinite(retryAt)) {
      return Math.max(SOURCE_COOLDOWN, retryAt - Date.now());
    }
  }
  return SOURCE_COOLDOWN;
}

function createPhotoHttpError(
  source: PhotoSource,
  response: Response,
): PhotoHttpError {
  if (response.status === 429) {
    sourceCooldownUntil[source] = Date.now() + getCooldownDuration(response);
  }
  return new PhotoHttpError(source, response.status);
}

function isSourceCoolingDown(source: PhotoSource): boolean {
  const cooldownUntil = sourceCooldownUntil[source];
  if (cooldownUntil === undefined) {
    return false;
  }
  if (cooldownUntil <= Date.now()) {
    delete sourceCooldownUntil[source];
    return false;
  }
  return true;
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
      throw createPhotoHttpError("pixabay", response);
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
      throw createPhotoHttpError("openverse", response);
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

async function fetchWikimedia(term: string): Promise<LexiPhoto | undefined> {
  const url = new URL("https://commons.wikimedia.org/w/api.php");
  url.searchParams.set("action", "query");
  url.searchParams.set("generator", "search");
  url.searchParams.set("gsrnamespace", "6");
  url.searchParams.set("gsrsearch", term);
  url.searchParams.set("gsrlimit", "3");
  url.searchParams.set("prop", "imageinfo");
  url.searchParams.set("iiprop", "url|user");
  url.searchParams.set("iiurlwidth", "800");
  url.searchParams.set("format", "json");
  url.searchParams.set("origin", "*");

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PIXABAY_TIMEOUT);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) {
      throw createPhotoHttpError("wikimedia", response);
    }
    const payload: unknown = await response.json();
    if (!isRecord(payload) || !isRecord(payload.query)) {
      throw new Error("Wikimedia Commons returned an invalid response.");
    }
    const pages = payload.query.pages;
    if (!isRecord(pages)) {
      return undefined;
    }
    for (const value of Object.values(pages)) {
      if (
        !isRecord(value) ||
        typeof value.pageid !== "number" ||
        typeof value.title !== "string" ||
        !Array.isArray(value.imageinfo)
      ) {
        continue;
      }
      for (const imageInfo of value.imageinfo) {
        if (!isRecord(imageInfo)) {
          continue;
        }
        const imageUrl = isHttpsUrl(imageInfo.thumburl)
          ? imageInfo.thumburl
          : imageInfo.url;
        if (!isHttpsUrl(imageUrl)) {
          continue;
        }
        return {
          source: "wikimedia",
          id: String(value.pageid),
          url: imageUrl,
          user:
            typeof imageInfo.user === "string"
              ? imageInfo.user
              : "Wikimedia Commons",
          pageURL: `https://commons.wikimedia.org/wiki/${encodeURIComponent(value.title)}`,
          fetchedAt: Date.now(),
        };
      }
    }
    return undefined;
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error("Wikimedia Commons lookup timed out after 8 seconds.");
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

async function fetchFirstPhoto(
  source: PhotoSource,
  term: string,
): Promise<LexiPhoto | undefined> {
  if (source === "pixabay") {
    if (!PIXABAY_API_KEY) {
      return undefined;
    }
    const response = await fetchPixabay({
      q: term,
      image_type: "photo",
      orientation: "vertical",
      safesearch: "true",
      per_page: "3",
    });
    const firstHit = response.hits[0];
    if (firstHit === undefined) {
      return undefined;
    }
    if (!isPixabayHit(firstHit)) {
      throw new Error("Pixabay returned an invalid image result.");
    }
    return toPixabayPhoto(firstHit, Date.now());
  }

  if (source === "openverse") {
    const response = await fetchOpenverse(term);
    const firstImage = response.results[0];
    if (firstImage === undefined) {
      return undefined;
    }
    if (!isOpenverseImage(firstImage)) {
      throw new Error("Openverse returned an invalid image result.");
    }
    return toOpenversePhoto(firstImage, Date.now());
  }
  return fetchWikimedia(term);
}

function getPhotoSourceName(source: PhotoSource): string {
  return source === "pixabay"
    ? "Pixabay"
    : source === "openverse"
      ? "Openverse"
      : "Wikimedia Commons";
}

interface PhotoSearchResult {
  photo?: LexiPhoto;
  noMatchSources: Set<PhotoSource>;
  rateLimited: boolean;
  attempted: boolean;
}

async function searchPhotoSources(
  term: string,
  skippedSources: ReadonlySet<PhotoSource> = new Set(),
  knownNoMatchSources: ReadonlySet<PhotoSource> = new Set(),
): Promise<PhotoSearchResult> {
  const noMatchSources = new Set(knownNoMatchSources);
  let rateLimited = false;
  let attempted = false;

  for (const source of PHOTO_SOURCES) {
    if (
      skippedSources.has(source) ||
      noMatchSources.has(source) ||
      (source === "pixabay" && !PIXABAY_API_KEY)
    ) {
      continue;
    }
    if (isSourceCoolingDown(source)) {
      rateLimited = true;
      continue;
    }

    attempted = true;
    try {
      const photo = await fetchFirstPhoto(source, term);
      if (photo) {
        return { photo, noMatchSources, rateLimited, attempted };
      }
      noMatchSources.add(source);
    } catch (error) {
      if (error instanceof PhotoHttpError && error.status === 429) {
        rateLimited = true;
        console.warn(
          `${getPhotoSourceName(source)} is rate-limited; cooling it down before retrying.`,
          error,
        );
        continue;
      }
      noMatchSources.add(source);
      console.warn(
        `${getPhotoSourceName(source)} lookup failed for "${term}".`,
        error,
      );
    }
  }

  return { noMatchSources, rateLimited, attempted };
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
      stored.fetchedAt === normalized.fetchedAt &&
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
    "noMatch" in savedPhoto &&
    Date.now() - savedPhoto.fetchedAt >= MAX_PHOTO_AGE
  ) {
    savedPhoto = undefined;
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
      if (PIXABAY_API_KEY && !isSourceCoolingDown("pixabay")) {
        try {
          const refreshed = await fetchPixabay({ id: savedPhoto.id });
          const hit = refreshed.hits.find(
            (candidate) =>
              isPixabayHit(candidate) &&
              String(candidate.id) === savedPhoto.id,
          );
          if (hit && isPixabayHit(hit)) {
            return persistPhoto(
              currentEntry,
              toPixabayPhoto(hit, Date.now()),
              upsertEntries,
            );
          }
        } catch (error) {
          console.warn(
            `Could not refresh the saved Pixabay image for "${entry.term}".`,
            error,
          );
        }
      }
    } else if (
      savedPhoto.source === "openverse" &&
      !isSourceCoolingDown("openverse")
    ) {
      try {
        const refreshed = await fetchOpenverse(currentEntry.term);
        const image = refreshed.results.find(
          (candidate) =>
            isOpenverseImage(candidate) && candidate.id === savedPhoto.id,
        );
        if (image && isOpenverseImage(image)) {
          return persistPhoto(
            currentEntry,
            toOpenversePhoto(image, Date.now()),
            upsertEntries,
          );
        }
      } catch (error) {
        console.warn(
          `Could not refresh the saved Openverse image for "${entry.term}".`,
          error,
        );
      }
    }

    const skippedSources =
      savedPhoto.source === "wikimedia"
        ? new Set<PhotoSource>()
        : new Set<PhotoSource>([savedPhoto.source]);
    const fallback = await searchPhotoSources(
      currentEntry.term,
      skippedSources,
    );
    return fallback.photo
      ? persistPhoto(currentEntry, fallback.photo, upsertEntries)
      : currentEntry;
  }

  const failedSources = new Set(savedPhoto?.noMatchSources ?? []);
  if (savedPhoto && "noMatch" in savedPhoto && !savedPhoto.noMatchSources) {
    failedSources.add("pixabay");
  }

  const search = await searchPhotoSources(
    currentEntry.term,
    failedSources,
    failedSources,
  );
  if (search.photo) {
    return persistPhoto(currentEntry, search.photo, upsertEntries);
  }
  if (search.rateLimited || !search.attempted) {
    return currentEntry;
  }

  const noMatch: LexiPhotoNoMatch = {
    noMatch: true,
    fetchedAt: Date.now(),
    noMatchSources: PHOTO_SOURCES.filter((source) =>
      search.noMatchSources.has(source),
    ),
  };
  return persistPhoto(currentEntry, noMatch, upsertEntries);
}

export async function recoverEntryPhoto(
  entry: LexiEntry,
  failedSource: LexiPhotoSource,
  failedUrl: string,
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
  const savedPhoto = normalizePhotoMetadata(rawSavedPhoto);
  if (
    !savedPhoto ||
    "noMatch" in savedPhoto ||
    savedPhoto.source !== failedSource ||
    savedPhoto.url !== failedUrl
  ) {
    return storedEntry;
  }

  const failedSources = new Set<PhotoSource>([failedSource]);
  const search = await searchPhotoSources(
    storedEntry.term,
    failedSources,
    failedSources,
  );
  if (search.photo) {
    return persistPhoto(storedEntry, search.photo, upsertEntries);
  }
  if (search.rateLimited || !search.attempted) {
    return storedEntry;
  }

  const noMatch: LexiPhotoNoMatch = {
    noMatch: true,
    fetchedAt: Date.now(),
    noMatchSources: PHOTO_SOURCES.filter((source) =>
      search.noMatchSources.has(source),
    ),
  };
  return persistPhoto(storedEntry, noMatch, upsertEntries);
}
