import { isPlainObject } from './codec';
import {
  DEFAULT_UI_PREFERENCES,
  DEFAULT_ZOOM_PERCENT,
  MAX_ZOOM_PERCENT,
  MIN_ZOOM_PERCENT,
  type StorageLike,
  type UIPreferences,
} from './types';

export const UI_PREFERENCES_STORAGE_KEY = 'circuits:ui-preferences:v1' as const;

export function getDefaultLocalStorage(): StorageLike | null {
  try {
    const candidate = (globalThis as { readonly localStorage?: unknown }).localStorage;
    if (
      typeof candidate === 'object' &&
      candidate !== null &&
      typeof (candidate as StorageLike).getItem === 'function' &&
      typeof (candidate as StorageLike).setItem === 'function' &&
      typeof (candidate as StorageLike).removeItem === 'function'
    ) {
      return candidate as StorageLike;
    }
    return null;
  } catch {
    return null;
  }
}

export function normalizeZoomPercent(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_ZOOM_PERCENT;
  }
  return Math.min(MAX_ZOOM_PERCENT, Math.max(MIN_ZOOM_PERCENT, Math.round(raw)));
}

export function parseUIPreferences(raw: unknown): UIPreferences {
  if (!isPlainObject(raw)) {
    return { ...DEFAULT_UI_PREFERENCES };
  }

  return {
    gridVisible:
      typeof raw.gridVisible === 'boolean' ? raw.gridVisible : DEFAULT_UI_PREFERENCES.gridVisible,
    snapToGrid:
      typeof raw.snapToGrid === 'boolean' ? raw.snapToGrid : DEFAULT_UI_PREFERENCES.snapToGrid,
    defaultBackend:
      raw.defaultBackend === 'indexeddb' || raw.defaultBackend === 'localstorage'
        ? raw.defaultBackend
        : DEFAULT_UI_PREFERENCES.defaultBackend,
    paletteCollapsed:
      typeof raw.paletteCollapsed === 'boolean'
        ? raw.paletteCollapsed
        : DEFAULT_UI_PREFERENCES.paletteCollapsed,
    zoomPercent: normalizeZoomPercent(raw.zoomPercent),
  };
}

export class PreferencesStore {
  private readonly storage: StorageLike | null;
  private readonly key: string;

  constructor(storage?: StorageLike | null, key = UI_PREFERENCES_STORAGE_KEY) {
    this.storage = storage === undefined ? getDefaultLocalStorage() : storage;
    this.key = key;
  }

  hasSaved(): boolean {
    if (this.storage === null) {
      return false;
    }
    try {
      return this.storage.getItem(this.key) !== null;
    } catch {
      return false;
    }
  }

  load(): UIPreferences {
    if (this.storage === null) {
      return { ...DEFAULT_UI_PREFERENCES };
    }
    let rawText: string | null;
    try {
      rawText = this.storage.getItem(this.key);
    } catch {
      return { ...DEFAULT_UI_PREFERENCES };
    }
    if (rawText === null) {
      return { ...DEFAULT_UI_PREFERENCES };
    }
    try {
      const parsed: unknown = JSON.parse(rawText);
      return parseUIPreferences(parsed);
    } catch {
      return { ...DEFAULT_UI_PREFERENCES };
    }
  }

  save(prefs: UIPreferences): boolean {
    if (this.storage === null) {
      return false;
    }
    const normalized = parseUIPreferences(prefs);
    try {
      this.storage.setItem(this.key, JSON.stringify(normalized));
      return true;
    } catch {
      return false;
    }
  }

  update(patch: Partial<UIPreferences>): UIPreferences {
    const current = this.load();
    const merged: UIPreferences = parseUIPreferences({
      gridVisible: patch.gridVisible !== undefined ? patch.gridVisible : current.gridVisible,
      snapToGrid: patch.snapToGrid !== undefined ? patch.snapToGrid : current.snapToGrid,
      defaultBackend:
        patch.defaultBackend !== undefined ? patch.defaultBackend : current.defaultBackend,
      paletteCollapsed:
        patch.paletteCollapsed !== undefined ? patch.paletteCollapsed : current.paletteCollapsed,
      zoomPercent: patch.zoomPercent !== undefined ? patch.zoomPercent : current.zoomPercent,
    });
    this.save(merged);
    return merged;
  }

  reset(): UIPreferences {
    if (this.storage !== null) {
      try {
        this.storage.removeItem(this.key);
      } catch {
        // Ignore SecurityError / unavailable storage on reset.
      }
    }
    return { ...DEFAULT_UI_PREFERENCES };
  }
}

export function loadPreferences(storage?: StorageLike | null): UIPreferences {
  return new PreferencesStore(storage).load();
}

export function savePreferences(prefs: UIPreferences, storage?: StorageLike | null): void {
  new PreferencesStore(storage).save(prefs);
}
