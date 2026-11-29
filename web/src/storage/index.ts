/** Browser persistence (`IndexedDB`, UI preferences in `localStorage`, portable `.json` bundles) boundary. */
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
  measureUtf8Bytes,
  parseProjectDocument,
  parseSchematicDocument,
  parseSubcircuitDefinition,
  sortProjectSummaries,
  summarizeProject,
  toCustomIcRegistry,
  toPlainProjectDocument,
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
  ProjectStorageService,
  createProjectStorageService,
  type ProjectStorageServiceOptions,
} from './manager';
export {
  PreferencesStore,
  UI_PREFERENCES_STORAGE_KEY,
  ZOOM_STOPS,
  getDefaultLocalStorage,
  loadPreferences,
  normalizeZoomPercent,
  parseUIPreferences,
  savePreferences,
  stepZoomPercent,
} from './preferences';
export {
  SampleCatalogService,
  createSampleCatalogService,
  parseSampleManifest,
  resolvePublicAssetUrl,
  type SampleCatalogRequestOptions,
  type SampleCatalogServiceOptions,
} from './sampleCatalog';
export {
  DEFAULT_SAMPLE_MANIFEST_PATH,
  DEFAULT_UI_PREFERENCES,
  DEFAULT_ZOOM_PERCENT,
  MAX_ZOOM_PERCENT,
  MIN_ZOOM_PERCENT,
  PROJECT_BUNDLE_FORMAT,
  SAMPLE_MANIFEST_SCHEMA_VERSION,
  STORAGE_SCHEMA_VERSION,
  StorageError,
  type ProjectBundleV1,
  type ProjectInput,
  type ProjectRecord,
  type ProjectSummary,
  type SampleCatalogEntry,
  type SampleFetchFn,
  type SampleManifest,
  type SampleManifestV1,
  type SampleProjectManifestEntry,
  type SaveResult,
  type StorageErrorCode,
  type StorageLike,
  type UIPreferences,
} from './types';
