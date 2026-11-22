import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_UI_PREFERENCES,
  MAX_ZOOM_PERCENT,
  MIN_ZOOM_PERCENT,
  PreferencesStore,
  UI_PREFERENCES_STORAGE_KEY,
  loadPreferences,
  savePreferences,
} from './index';
import { MemoryStorage } from './storageTestHelpers';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('storage/preferences', () => {
  it('returns DEFAULT_UI_PREFERENCES when storage is empty or null', () => {
    const emptyStore = new PreferencesStore(new MemoryStorage());
    expect(emptyStore.load()).toEqual(DEFAULT_UI_PREFERENCES);
    expect(loadPreferences(null)).toEqual(DEFAULT_UI_PREFERENCES);
  });

  it('persists and reloads valid UIPreferences and supports partial update()', () => {
    const mem = new MemoryStorage();
    const store = new PreferencesStore(mem);

    savePreferences(
      {
        gridVisible: false,
        snapToGrid: true,
        defaultBackend: 'localstorage',
        paletteCollapsed: true,
        zoomPercent: 150,
      },
      mem,
    );

    expect(store.load()).toEqual({
      gridVisible: false,
      snapToGrid: true,
      defaultBackend: 'localstorage',
      paletteCollapsed: true,
      zoomPercent: 150,
    });

    const updated = store.update({ zoomPercent: 200, paletteCollapsed: false });
    expect(updated).toEqual({
      gridVisible: false,
      snapToGrid: true,
      defaultBackend: 'localstorage',
      paletteCollapsed: false,
      zoomPercent: 200,
    });
    expect(loadPreferences(mem)).toEqual(updated);
  });

  it('clamps zoomPercent strictly within 25..400 and falls back on non-finite values', () => {
    const mem = new MemoryStorage();
    const store = new PreferencesStore(mem);

    store.save({ ...DEFAULT_UI_PREFERENCES, zoomPercent: MIN_ZOOM_PERCENT });
    expect(store.load().zoomPercent).toBe(25);

    store.save({ ...DEFAULT_UI_PREFERENCES, zoomPercent: MAX_ZOOM_PERCENT });
    expect(store.load().zoomPercent).toBe(400);

    store.save({ ...DEFAULT_UI_PREFERENCES, zoomPercent: 10 });
    expect(store.load().zoomPercent).toBe(25);

    store.save({ ...DEFAULT_UI_PREFERENCES, zoomPercent: 999 });
    expect(store.load().zoomPercent).toBe(400);

    store.save({ ...DEFAULT_UI_PREFERENCES, zoomPercent: 125.6 });
    expect(store.load().zoomPercent).toBe(126);

    store.save({ ...DEFAULT_UI_PREFERENCES, zoomPercent: Number.NaN });
    expect(store.load().zoomPercent).toBe(100);
  });

  it('preserves valid fields during partial JSON corruption and falls back on malformed JSON', () => {
    const mem = new MemoryStorage();
    mem.setItem(
      UI_PREFERENCES_STORAGE_KEY,
      JSON.stringify({
        gridVisible: false,
        snapToGrid: 'yes',
        defaultBackend: 'dropbox',
        paletteCollapsed: true,
        zoomPercent: 'huge',
      }),
    );

    expect(loadPreferences(mem)).toEqual({
      gridVisible: false,
      snapToGrid: true,
      defaultBackend: 'indexeddb',
      paletteCollapsed: true,
      zoomPercent: 100,
    });

    for (const badRaw of ['{bad-json', 'null', '[]', '42']) {
      mem.setItem(UI_PREFERENCES_STORAGE_KEY, badRaw);
      expect(loadPreferences(mem)).toEqual(DEFAULT_UI_PREFERENCES);
    }
  });

  it('never throws on SecurityError or QuotaExceededError', () => {
    const fullStorage = new MemoryStorage({ maxBytes: 10 });
    const store = new PreferencesStore(fullStorage);
    expect(store.save({ ...DEFAULT_UI_PREFERENCES, zoomPercent: 120 })).toBe(false);
    expect(() => savePreferences(DEFAULT_UI_PREFERENCES, fullStorage)).not.toThrow();

    const throwingStorage = new MemoryStorage({
      onGetItem: () => {
        throw new DOMException('Denied', 'SecurityError');
      },
      onSetItem: () => {
        throw new DOMException('Denied', 'SecurityError');
      },
    });
    const secStore = new PreferencesStore(throwingStorage);
    expect(secStore.load()).toEqual(DEFAULT_UI_PREFERENCES);
    expect(secStore.save(DEFAULT_UI_PREFERENCES)).toBe(false);

    vi.stubGlobal('localStorage', {
      get length() {
        throw new DOMException('Blocked', 'SecurityError');
      },
    });
    expect(loadPreferences()).toEqual(DEFAULT_UI_PREFERENCES);
  });
});
