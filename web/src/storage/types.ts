import type { CustomComponentTypeId, ProjectDocument, SubcircuitDefinition } from '../core';

export const STORAGE_SCHEMA_VERSION = 1 as const;
export const PROJECT_BUNDLE_FORMAT = 'circuits-project-bundle' as const;
export const SAMPLE_MANIFEST_SCHEMA_VERSION = 1 as const;
export const DEFAULT_SAMPLE_MANIFEST_PATH = '/samples/manifest.json' as const;

export const MIN_ZOOM_PERCENT = 25 as const;
export const MAX_ZOOM_PERCENT = 400 as const;
export const DEFAULT_ZOOM_PERCENT = 100 as const;

export const LOCAL_STORAGE_ESTIMATED_LIMIT_BYTES = 5 * 1024 * 1024;

export type StorageBackend = 'indexeddb' | 'localstorage';

export const DEFAULT_STORAGE_BACKEND: StorageBackend = 'indexeddb';

/** Structural Web `Storage` interface (`localStorage` / `MemoryStorage`) without `[key]: any`. */
export interface StorageLike {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  clear(): void;
}

export interface ProjectRecord extends ProjectDocument {
  readonly backend?: StorageBackend;
}

export type ProjectInput = ProjectDocument | ProjectRecord;

export interface ProjectSummary {
  readonly id: string;
  readonly title: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly componentCount: number;
  readonly wireCount: number;
  readonly customIcCount: number;
  readonly backend: StorageBackend;
}

export interface UIPreferences {
  readonly gridVisible: boolean;
  readonly snapToGrid: boolean;
  readonly defaultBackend: StorageBackend;
  readonly paletteCollapsed: boolean;
  readonly zoomPercent: number;
}

export const DEFAULT_UI_PREFERENCES: UIPreferences = {
  gridVisible: true,
  snapToGrid: true,
  defaultBackend: DEFAULT_STORAGE_BACKEND,
  paletteCollapsed: false,
  zoomPercent: DEFAULT_ZOOM_PERCENT,
};

export interface ProjectBundleV1 {
  readonly format: typeof PROJECT_BUNDLE_FORMAT;
  readonly schemaVersion: typeof STORAGE_SCHEMA_VERSION;
  readonly exportedAt: string;
  readonly project: ProjectDocument;
  readonly customIcs: readonly SubcircuitDefinition[];
}

export type SampleFetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export interface SampleCatalogEntry {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly path: string;
  readonly docPath?: string;
}

export interface SampleManifest {
  readonly schemaVersion: typeof SAMPLE_MANIFEST_SCHEMA_VERSION;
  readonly samples: readonly SampleCatalogEntry[];
}

/** Aliases matching decision-log/007 naming. */
export type SampleProjectManifestEntry = SampleCatalogEntry;
export type SampleManifestV1 = SampleManifest;

export type SaveResult =
  | {
      readonly ok: true;
      readonly project: ProjectRecord;
      readonly summary: ProjectSummary;
      readonly backend: StorageBackend;
      readonly payloadBytes: number;
      readonly estimatedUsedBytes: number;
    }
  | {
      readonly ok: false;
      readonly error: QuotaExceededStorageError;
    };

export type StorageErrorCode =
  | 'STORAGE_UNAVAILABLE'
  | 'INDEXEDDB_UNAVAILABLE'
  | 'PROJECT_NOT_FOUND'
  | 'INVALID_PROJECT_DATA'
  | 'INVALID_PROJECT_TITLE'
  | 'CORRUPT_STORAGE_DATA'
  | 'INVALID_BUNDLE_JSON'
  | 'INVALID_BUNDLE_SCHEMA'
  | 'MISSING_CUSTOM_IC_DEFINITION'
  | 'SUBCIRCUIT_CYCLE'
  | 'QUOTA_EXCEEDED'
  | 'INDEXEDDB_ERROR'
  | 'SAMPLE_FETCH_FAILED'
  | 'INVALID_SAMPLE_MANIFEST';

export class StorageError extends Error {
  readonly code: StorageErrorCode;
  readonly cycle?: readonly CustomComponentTypeId[];

  constructor(
    code: StorageErrorCode,
    message: string,
    options?: {
      readonly cause?: unknown;
      readonly cycle?: readonly CustomComponentTypeId[];
    },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'StorageError';
    this.code = code;
    if (options?.cycle !== undefined) {
      this.cycle = options.cycle;
    }
  }
}

export class QuotaExceededStorageError extends StorageError {
  readonly backend: StorageBackend = 'localstorage';
  readonly projectId: string;
  readonly payloadBytes: number;
  readonly estimatedUsedBytes: number;
  readonly estimatedLimitBytes: number;
  readonly rollbackConfirmed: boolean;

  constructor(params: {
    readonly projectId: string;
    readonly payloadBytes: number;
    readonly estimatedUsedBytes: number;
    readonly estimatedLimitBytes: number;
    readonly rollbackConfirmed: boolean;
    readonly message?: string;
    readonly cause?: unknown;
  }) {
    super(
      'QUOTA_EXCEEDED',
      params.message ??
        `localStorage quota exceeded while saving project "${params.projectId}" (${params.payloadBytes} bytes).`,
      params.cause !== undefined ? { cause: params.cause } : undefined,
    );
    this.name = 'QuotaExceededStorageError';
    this.projectId = params.projectId;
    this.payloadBytes = params.payloadBytes;
    this.estimatedUsedBytes = params.estimatedUsedBytes;
    this.estimatedLimitBytes = params.estimatedLimitBytes;
    this.rollbackConfirmed = params.rollbackConfirmed;
  }
}
