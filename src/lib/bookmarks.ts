export interface Bookmark {
  url: string;
  slug: string;
}

export type StorageReader = Pick<Storage, 'getItem'>;
export type StorageWriter = Pick<Storage, 'setItem'>;
export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export const STORAGE_KEY = 'mona-bookmarks';
export const SLUG_PREFIX = 'mona-';
export const SEPARATOR = ' :: ';
export const BASE62_ALPHABET =
  '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

const SLUG_PATTERN = /^mona-[0-9a-zA-Z]+$/;

export function normalizeUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  let candidate: string;
  if (/^https?:\/\//i.test(trimmed)) {
    candidate = trimmed;
  } else if (/^\/\//.test(trimmed)) {
    candidate = `https:${trimmed}`;
  } else if (/^[a-zA-Z][a-zA-Z\d+\-.]*:(?!\d+(?:[/?#]|$))/.test(trimmed)) {
    // Reject non-HTTP(S) schemes such as javascript:, data:, ftp:, or mailto:.
    return null;
  } else {
    candidate = `https://${trimmed}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  if (
    !parsed.hostname ||
    (!parsed.hostname.includes('.') &&
      parsed.hostname !== 'localhost' &&
      !parsed.hostname.startsWith('['))
  ) {
    return null;
  }

  // Strip the synthetic trailing slash on bare origins so "example.com" and
  // "https://example.com" normalize to the exact same canonical string.
  if (parsed.pathname === '/' && !parsed.search && !parsed.hash) {
    return parsed.toString().slice(0, -1);
  }

  return parsed.toString();
}

export function toBase62(value: number, minLength = 4): string {
  if (!Number.isFinite(value) || value < 0) {
    return BASE62_ALPHABET[0].repeat(Math.max(1, minLength));
  }

  let n = Math.floor(value);
  let out = '';
  const base = BASE62_ALPHABET.length;

  do {
    out = BASE62_ALPHABET[n % base] + out;
    n = Math.floor(n / base);
  } while (n > 0);

  return out.padStart(minLength, BASE62_ALPHABET[0]);
}

function randomBase62(length: number): string {
  const bytes = new Uint8Array(length);
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
    cryptoApi.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }

  let result = '';
  for (let i = 0; i < length; i++) {
    result += BASE62_ALPHABET[bytes[i] % BASE62_ALPHABET.length];
  }
  return result;
}

export function generateSlug(
  existingSlugs?: Iterable<string>,
  length = 4,
): string {
  const used = new Set(existingSlugs ?? []);
  const safeLength = Math.max(4, Math.floor(length));

  for (let attempt = 0; attempt < 32; attempt++) {
    const slug = `${SLUG_PREFIX}${randomBase62(safeLength)}`;
    if (!used.has(slug)) {
      return slug;
    }
  }

  let fallbackLength = safeLength + 2;
  while (true) {
    for (let attempt = 0; attempt < 32; attempt++) {
      const slug = `${SLUG_PREFIX}${randomBase62(fallbackLength)}`;
      if (!used.has(slug)) {
        return slug;
      }
    }
    fallbackLength += 1;
  }
}

export function isValidSlug(value: unknown): value is string {
  return typeof value === 'string' && SLUG_PATTERN.test(value.trim());
}

export function sanitizeBookmark(entry: unknown): Bookmark | null {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
    return null;
  }

  const record = entry as Record<string, unknown>;
  const url = normalizeUrl(record.url);
  if (!url) {
    return null;
  }

  if (!isValidSlug(record.slug)) {
    return null;
  }

  return {
    url,
    slug: record.slug.trim(),
  };
}

export function parseBookmarks(raw: string | null | undefined): Bookmark[] {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }

  if (!Array.isArray(parsed)) {
    return [];
  }

  const valid: Bookmark[] = [];
  const seenSlugs = new Set<string>();
  for (const item of parsed) {
    const bookmark = sanitizeBookmark(item);
    if (bookmark && !seenSlugs.has(bookmark.slug)) {
      seenSlugs.add(bookmark.slug);
      valid.push(bookmark);
    }
  }
  return valid;
}

export function loadBookmarks(storage?: StorageReader | null): Bookmark[] {
  if (!storage) {
    return [];
  }

  try {
    return parseBookmarks(storage.getItem(STORAGE_KEY));
  } catch {
    return [];
  }
}

export function saveBookmarks(
  bookmarks: readonly Bookmark[],
  storage?: StorageWriter | null,
): boolean {
  if (!storage) {
    return false;
  }

  const sanitized: Bookmark[] = [];
  const seenSlugs = new Set<string>();
  for (const item of bookmarks) {
    const clean = sanitizeBookmark(item);
    if (clean && !seenSlugs.has(clean.slug)) {
      seenSlugs.add(clean.slug);
      sanitized.push(clean);
    }
  }

  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(sanitized));
    return true;
  } catch {
    return false;
  }
}

export type AddBookmarkResult =
  | { ok: true; bookmark: Bookmark; bookmarks: Bookmark[]; duplicate: boolean }
  | { ok: false; error: string };

export function addBookmark(
  rawUrl: string,
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null,
): AddBookmarkResult {
  const url = normalizeUrl(rawUrl);
  if (!url) {
    return {
      ok: false,
      error: 'Enter a valid URL (for example, https://example.com or example.com).',
    };
  }

  const existing = loadBookmarks(storage);
  const duplicate = existing.find((item) => item.url === url);
  if (duplicate) {
    return { ok: true, bookmark: duplicate, bookmarks: existing, duplicate: true };
  }

  const slug = generateSlug(existing.map((b) => b.slug));
  const bookmark: Bookmark = { url, slug };
  const next = [...existing, bookmark];
  saveBookmarks(next, storage);

  return { ok: true, bookmark, bookmarks: next, duplicate: false };
}

export function removeBookmark(
  slug: string,
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null,
): Bookmark[] {
  const existing = loadBookmarks(storage);
  const next = existing.filter((item) => item.slug !== slug);
  saveBookmarks(next, storage);
  return next;
}

export function clearBookmarks(
  storage?: Pick<Storage, 'removeItem'> | null,
): void {
  if (!storage) {
    return;
  }

  try {
    storage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore storage access errors so the UI remains responsive.
  }
}

export function formatBookmark(bookmark: Bookmark): string {
  return `${bookmark.url}${SEPARATOR}${bookmark.slug}`;
}

export function filterBookmarks(
  bookmarks: readonly Bookmark[],
  query: string,
): Bookmark[] {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return [...bookmarks];
  }

  return bookmarks.filter(
    (bookmark) =>
      bookmark.url.toLowerCase().includes(needle) ||
      bookmark.slug.toLowerCase().includes(needle),
  );
}
