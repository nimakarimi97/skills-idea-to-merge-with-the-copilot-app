import { describe, expect, it } from 'vitest';
import {
  STORAGE_KEY,
  addBookmark,
  filterBookmarks,
  formatBookmark,
  generateSlug,
  loadBookmarks,
  normalizeUrl,
  parseBookmarks,
  saveBookmarks,
} from '../../lib/bookmarks';

function createMemoryStorage(initial?: Record<string, string>) {
  const store = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  };
}

describe('normalizeUrl', () => {
  it('normalises a URL with and without "https://" to the same saved value', () => {
    expect(normalizeUrl('example.com')).toBe(normalizeUrl('https://example.com'));
    expect(normalizeUrl('www.example.com')).toBe('https://www.example.com');
    expect(normalizeUrl('https://www.example.com/')).toBe('https://www.example.com');
    expect(normalizeUrl('  Example.COM/docs?q=1#top  ')).toBe(
      normalizeUrl('https://example.com/docs?q=1#top'),
    );
  });

  it('preserves explicit http:// URLs and rejects invalid or unsafe schemes', () => {
    expect(normalizeUrl('http://localhost:4321')).toBe('http://localhost:4321');
    expect(normalizeUrl('')).toBeNull();
    expect(normalizeUrl('   ')).toBeNull();
    expect(normalizeUrl('not a url')).toBeNull();
    expect(normalizeUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(normalizeUrl('ftp://example.com/file')).toBeNull();
  });
});

describe('generateSlug', () => {
  it('generates a base62 slug with the "mona-" prefix', () => {
    const slug = generateSlug();
    expect(slug).toMatch(/^mona-[0-9a-zA-Z]{4,}$/);
  });

  it('avoids collisions with existing slugs', () => {
    const existing = new Set(['mona-0000', 'mona-7fk2']);
    const slug = generateSlug(existing);
    expect(slug).toMatch(/^mona-[0-9a-zA-Z]{4,}$/);
    expect(existing.has(slug)).toBe(false);
  });
});

describe('defensive storage loading', () => {
  it('recovers from empty, corrupted, legacy, and non-array "mona-bookmarks" values without throwing', () => {
    expect(loadBookmarks(createMemoryStorage())).toEqual([]);
    expect(loadBookmarks(createMemoryStorage({ [STORAGE_KEY]: '' }))).toEqual([]);
    expect(loadBookmarks(createMemoryStorage({ [STORAGE_KEY]: '   ' }))).toEqual([]);
    expect(loadBookmarks(createMemoryStorage({ [STORAGE_KEY]: '{not-valid-json' }))).toEqual([]);
    expect(loadBookmarks(createMemoryStorage({ [STORAGE_KEY]: 'undefined' }))).toEqual([]);

    // Non-array JSON values
    expect(loadBookmarks(createMemoryStorage({ [STORAGE_KEY]: '{}' }))).toEqual([]);
    expect(
      loadBookmarks(
        createMemoryStorage({
          [STORAGE_KEY]: JSON.stringify({ url: 'https://example.com', slug: 'mona-7fk2' }),
        }),
      ),
    ).toEqual([]);
    expect(loadBookmarks(createMemoryStorage({ [STORAGE_KEY]: '42' }))).toEqual([]);
    expect(loadBookmarks(createMemoryStorage({ [STORAGE_KEY]: '"hello"' }))).toEqual([]);
    expect(loadBookmarks(createMemoryStorage({ [STORAGE_KEY]: 'null' }))).toEqual([]);

    // Legacy string array & legacy object shapes
    expect(
      loadBookmarks(
        createMemoryStorage({
          [STORAGE_KEY]: JSON.stringify(['https://example.com', 'https://github.com']),
        }),
      ),
    ).toEqual([]);
    expect(
      loadBookmarks(
        createMemoryStorage({
          [STORAGE_KEY]: JSON.stringify([{ url: 'https://example.com', short: '7fk2' }]),
        }),
      ),
    ).toEqual([]);
  });

  it('drops malformed array items while keeping and normalising valid {url, slug} entries', () => {
    const raw = JSON.stringify([
      null,
      42,
      'https://legacy-string.example',
      { url: 'https://example.com' },
      { slug: 'mona-1234' },
      { url: 'javascript:alert(1)', slug: 'mona-bad1' },
      { url: 'https://example.com', slug: 'invalid-prefix' },
      { url: 'www.example.com', slug: 'mona-7fk2' },
    ]);

    expect(parseBookmarks(raw)).toEqual([
      { url: 'https://www.example.com', slug: 'mona-7fk2' },
    ]);
  });

  it('recovers if storage.getItem throws', () => {
    const brokenStorage = {
      getItem: () => {
        throw new Error('SecurityError');
      },
    };
    expect(() => loadBookmarks(brokenStorage)).not.toThrow();
    expect(loadBookmarks(brokenStorage)).toEqual([]);
  });

  it('adds and reloads a bookmark using normalized URLs and "mona-" slugs', () => {
    const storage1 = createMemoryStorage();
    const storage2 = createMemoryStorage();
    const res1 = addBookmark('www.example.com', storage1);
    const res2 = addBookmark('https://www.example.com', storage2);

    expect(res1.ok).toBe(true);
    expect(res2.ok).toBe(true);
    if (res1.ok && res2.ok) {
      expect(res1.bookmark.url).toBe('https://www.example.com');
      expect(res2.bookmark.url).toBe('https://www.example.com');
      expect(res1.bookmark.slug).toMatch(/^mona-[0-9a-zA-Z]{4,}$/);
      expect(loadBookmarks(storage1)).toEqual([res1.bookmark]);
      expect(loadBookmarks(storage2)).toEqual([res2.bookmark]);
    }
  });

  it('reuses the existing bookmark and slug when re-adding the same normalized URL', () => {
    const storage = createMemoryStorage();
    const first = addBookmark('www.example.com', storage);
    const second = addBookmark('https://www.example.com/', storage);

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (first.ok && second.ok) {
      expect(first.duplicate).toBe(false);
      expect(second.duplicate).toBe(true);
      expect(second.bookmark).toEqual(first.bookmark);
      expect(loadBookmarks(storage)).toEqual([first.bookmark]);
    }
  });

  it('enforces slug uniqueness when loading and saving bookmarks', () => {
    const raw = JSON.stringify([
      { url: 'https://first.example', slug: 'mona-7fk2' },
      { url: 'https://second.example', slug: 'mona-7fk2' },
      { url: 'https://third.example', slug: 'mona-9abc' },
    ]);

    expect(parseBookmarks(raw)).toEqual([
      { url: 'https://first.example', slug: 'mona-7fk2' },
      { url: 'https://third.example', slug: 'mona-9abc' },
    ]);

    const storage = createMemoryStorage();
    saveBookmarks(
      [
        { url: 'https://first.example', slug: 'mona-7fk2' },
        { url: 'https://second.example', slug: 'mona-7fk2' },
      ],
      storage,
    );
    expect(loadBookmarks(storage)).toEqual([
      { url: 'https://first.example', slug: 'mona-7fk2' },
    ]);
  });
});

describe('formatBookmark', () => {
  it('formats a saved bookmark as "<url> :: <slug>" with the exact " :: " separator', () => {
    expect(
      formatBookmark({ url: 'https://www.example.com', slug: 'mona-7fk2' }),
    ).toBe('https://www.example.com :: mona-7fk2');
  });
});

describe('filterBookmarks', () => {
  const sample = [
    { url: 'https://github.com/features/copilot', slug: 'mona-7fk2' },
    { url: 'https://docs.astro.build/en/getting-started/', slug: 'mona-Astro1' },
    { url: 'https://example.com', slug: 'mona-9xyz' },
  ];

  it('returns all bookmarks when the query is empty or whitespace', () => {
    expect(filterBookmarks(sample, '')).toEqual(sample);
    expect(filterBookmarks(sample, '   ')).toEqual(sample);
  });

  it('filters case-insensitively by URL and mona- slug', () => {
    expect(filterBookmarks(sample, 'COPILOT')).toEqual([sample[0]]);
    expect(filterBookmarks(sample, 'mona-astro1')).toEqual([sample[1]]);
    expect(filterBookmarks(sample, '9XYZ')).toEqual([sample[2]]);
  });

  it('returns an empty list when no bookmarks match', () => {
    expect(filterBookmarks(sample, 'nonexistent')).toEqual([]);
  });
});

