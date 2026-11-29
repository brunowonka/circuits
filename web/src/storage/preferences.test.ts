import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_UI_PREFERENCES,
  MAX_ZOOM_PERCENT,
  MIN_ZOOM_PERCENT,
  PreferencesStore,
  UI_PREFERENCES_STORAGE_KEY,
  ZOOM_STOPS,
  loadPreferences,
  savePreferences,
  stepZoomPercent,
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
        paletteCollapsed: true,
        zoomPercent: 150,
        pinnedEnabled: false,
      },
      mem,
    );

    expect(store.load()).toEqual({
      gridVisible: false,
      snapToGrid: true,
      paletteCollapsed: true,
      zoomPercent: 150,
      pinnedEnabled: false,
    });

    const updated = store.update({
      zoomPercent: 200,
      paletteCollapsed: false,
      pinnedEnabled: true,
    });
    expect(updated).toEqual({
      gridVisible: false,
      snapToGrid: true,
      paletteCollapsed: false,
      zoomPercent: 200,
      pinnedEnabled: true,
    });
    expect(loadPreferences(mem)).toEqual(updated);
  });

  it('clamps zoomPercent strictly within 1..400 and falls back on non-finite values', () => {
    const mem = new MemoryStorage();
    const store = new PreferencesStore(mem);

    store.save({ ...DEFAULT_UI_PREFERENCES, zoomPercent: MIN_ZOOM_PERCENT });
    expect(store.load().zoomPercent).toBe(1);

    store.save({ ...DEFAULT_UI_PREFERENCES, zoomPercent: MAX_ZOOM_PERCENT });
    expect(store.load().zoomPercent).toBe(400);

    store.save({ ...DEFAULT_UI_PREFERENCES, zoomPercent: 0 });
    expect(store.load().zoomPercent).toBe(1);

    store.save({ ...DEFAULT_UI_PREFERENCES, zoomPercent: -15 });
    expect(store.load().zoomPercent).toBe(1);

    store.save({ ...DEFAULT_UI_PREFERENCES, zoomPercent: 10 });
    expect(store.load().zoomPercent).toBe(10);

    store.save({ ...DEFAULT_UI_PREFERENCES, zoomPercent: 999 });
    expect(store.load().zoomPercent).toBe(400);

    store.save({ ...DEFAULT_UI_PREFERENCES, zoomPercent: 125.6 });
    expect(store.load().zoomPercent).toBe(126);

    store.save({ ...DEFAULT_UI_PREFERENCES, zoomPercent: Number.NaN });
    expect(store.load().zoomPercent).toBe(100);
  });

  it('steps through adaptive ZOOM_STOPS from 1% to 400%, snaps off-stop values, and clamps boundaries', () => {
    expect(ZOOM_STOPS).toEqual([
      1, 2, 5, 10, 15, 20, 25, 50, 75, 100, 125, 150, 175, 200, 225, 250, 275, 300, 325, 350, 375,
      400,
    ]);

    // Walk all stops upward from 1% -> 400%
    let up = 1;
    const walkedUp = [up];
    while (up < 400) {
      up = stepZoomPercent(up, 1);
      walkedUp.push(up);
    }
    expect(walkedUp).toEqual([...ZOOM_STOPS]);
    expect(stepZoomPercent(400, 1)).toBe(400);

    // Walk all stops downward from 400% -> 1%
    let down = 400;
    const walkedDown = [down];
    while (down > 1) {
      down = stepZoomPercent(down, -1);
      walkedDown.push(down);
    }
    expect(walkedDown).toEqual([...ZOOM_STOPS].reverse());
    expect(stepZoomPercent(1, -1)).toBe(1);

    // Off-stop values snap to strictly adjacent stops
    expect(stepZoomPercent(30, -1)).toBe(25);
    expect(stepZoomPercent(30, 1)).toBe(50);
    expect(stepZoomPercent(13, -1)).toBe(10);
    expect(stepZoomPercent(13, 1)).toBe(15);
    expect(stepZoomPercent(3, -1)).toBe(2);
    expect(stepZoomPercent(3, 1)).toBe(5);

    // Non-finite and out-of-range inputs normalize before stepping
    expect(stepZoomPercent(Number.NaN, 1)).toBe(125);
    expect(stepZoomPercent(Number.NaN, -1)).toBe(75);
    expect(stepZoomPercent(-50, 1)).toBe(2);
    expect(stepZoomPercent(-50, -1)).toBe(1);
    expect(stepZoomPercent(999, 1)).toBe(400);
    expect(stepZoomPercent(999, -1)).toBe(375);
  });

  it('safely ignores legacy defaultBackend and unknown fields, preserves valid fields during partial corruption, and drops legacy fields on save', () => {
    const mem = new MemoryStorage();
    mem.setItem(
      UI_PREFERENCES_STORAGE_KEY,
      JSON.stringify({
        gridVisible: false,
        snapToGrid: 'yes',
        defaultBackend: 'localstorage',
        paletteCollapsed: true,
        zoomPercent: 'huge',
        unknownLegacyField: 42,
      }),
    );

    const loaded = loadPreferences(mem);
    expect(loaded).toEqual({
      gridVisible: false,
      snapToGrid: true,
      paletteCollapsed: true,
      zoomPercent: 100,
      pinnedEnabled: true,
    });
    expect('defaultBackend' in loaded).toBe(false);

    // Subsequent update writes clean 5-field UIPreferences without legacy defaultBackend.
    const store = new PreferencesStore(mem);
    store.update({ zoomPercent: 125 });
    const rawSaved = JSON.parse(mem.getItem(UI_PREFERENCES_STORAGE_KEY) ?? '{}') as Record<
      string,
      unknown
    >;
    expect(rawSaved).toEqual({
      gridVisible: false,
      snapToGrid: true,
      paletteCollapsed: true,
      zoomPercent: 125,
      pinnedEnabled: true,
    });
    expect('defaultBackend' in rawSaved).toBe(false);

    // Non-boolean pinnedEnabled also falls back safely to default true
    mem.setItem(
      UI_PREFERENCES_STORAGE_KEY,
      JSON.stringify({
        gridVisible: true,
        snapToGrid: true,
        paletteCollapsed: false,
        zoomPercent: 100,
        pinnedEnabled: 'no',
      }),
    );
    expect(loadPreferences(mem).pinnedEnabled).toBe(true);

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
