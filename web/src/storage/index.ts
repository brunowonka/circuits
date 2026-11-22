/** Browser persistence (`IndexedDB`, `localStorage`, portable `.json` bundles) boundary (Phase 2). */
export {
  collectTransitiveCustomIcs,
  exportProjectBundle,
  importProjectBundle,
  type ExportBundleOptions,
  type ImportBundleOptions,
} from './bundle';
export {
  createDefaultId,
  deriveCopyTitle,
  fromCustomIcRegistry,
  parseProjectDocument,
  parseSchematicDocument,
  parseSubcircuitDefinition,
  sortProjectSummaries,
  summarizeProject,
  toCustomIcRegistry,
  toPlainProjectDocument,
  toProjectRecord,
} from './codec';
export {
  INDEXED_DB_NAME,
  INDEXED_DB_PROJECTS_STORE,
  INDEXED_DB_VERSION,
  IndexedDbProjectStore,
  getDefaultIdbFactory,
  type IndexedDbProjectStoreOptions,
} from './indexedDbStore';
export {
  LOCAL_STORAGE_INDEX_KEY,
  LOCAL_STORAGE_PROJECT_KEY_PREFIX,
  LocalStorageProjectStore,
  isQuotaExceededError,
  measureUtf8Bytes,
  type LocalStorageProjectStoreOptions,
  type LocalStorageWriteResult,
} from './localStorageStore';
export {
  ProjectStorageService,
  createProjectStorageService,
  type ProjectStorageServiceOptions,
} from './manager';
export {
  PreferencesStore,
  UI_PREFERENCES_STORAGE_KEY,
  getDefaultLocalStorage,
  loadPreferences,
  normalizeZoomPercent,
  parseUIPreferences,
  savePreferences,
} from './preferences';
export {
  DEFAULT_STORAGE_BACKEND,
  DEFAULT_UI_PREFERENCES,
  DEFAULT_ZOOM_PERCENT,
  LOCAL_STORAGE_ESTIMATED_LIMIT_BYTES,
  MAX_ZOOM_PERCENT,
  MIN_ZOOM_PERCENT,
  PROJECT_BUNDLE_FORMAT,
  QuotaExceededStorageError,
  STORAGE_SCHEMA_VERSION,
  StorageError,
  type ProjectBundleV1,
  type ProjectInput,
  type ProjectRecord,
  type ProjectSummary,
  type SaveResult,
  type StorageBackend,
  type StorageErrorCode,
  type StorageLike,
  type UIPreferences,
} from './types';
