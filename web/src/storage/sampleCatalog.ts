import { type ImportBundleOptions, importProjectBundle } from './bundle';
import { isPlainObject } from './codec';
import {
  DEFAULT_SAMPLE_MANIFEST_PATH,
  type ProjectRecord,
  SAMPLE_MANIFEST_SCHEMA_VERSION,
  type SampleCatalogEntry,
  type SampleFetchFn,
  type SampleManifest,
  StorageError,
} from './types';

const PROTOCOL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const SAMPLE_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SAMPLE_PATH_RE = /^\/?samples\/[a-z0-9-]+\.json$/;

export interface SampleCatalogServiceOptions {
  readonly fetchFn?: SampleFetchFn;
  readonly baseUrl?: string;
  readonly manifestPath?: string;
}

export interface SampleCatalogRequestOptions {
  readonly signal?: AbortSignal;
}

function hasControlOrWhitespace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || /\s/.test(value[i] ?? '')) {
      return true;
    }
  }
  return false;
}

function validatePathCandidate(
  candidate: string,
  label: string,
  allowLeadingSlash: boolean,
): string {
  if (candidate.length === 0 || hasControlOrWhitespace(candidate)) {
    throw new StorageError(
      'INVALID_SAMPLE_MANIFEST',
      `${label} must be a non-empty path without whitespace or control characters.`,
    );
  }
  if (candidate.includes('\\') || candidate.includes('?') || candidate.includes('#')) {
    throw new StorageError(
      'INVALID_SAMPLE_MANIFEST',
      `${label} contains disallowed backslash, query, or hash characters.`,
    );
  }
  if (candidate.includes('%')) {
    throw new StorageError(
      'INVALID_SAMPLE_MANIFEST',
      `${label} must not contain percent-encoded characters.`,
    );
  }
  if (candidate.includes('//')) {
    throw new StorageError(
      'INVALID_SAMPLE_MANIFEST',
      `${label} must not contain empty or protocol-relative "//" segments.`,
    );
  }
  if (!allowLeadingSlash && candidate.startsWith('/')) {
    throw new StorageError('INVALID_SAMPLE_MANIFEST', `${label} must be a relative path.`);
  }
  const stripped = allowLeadingSlash && candidate.startsWith('/') ? candidate.slice(1) : candidate;
  if (PROTOCOL_SCHEME_RE.test(candidate) || PROTOCOL_SCHEME_RE.test(stripped)) {
    throw new StorageError('INVALID_SAMPLE_MANIFEST', `${label} must not include a URL scheme.`);
  }
  if (stripped.length === 0) {
    throw new StorageError('INVALID_SAMPLE_MANIFEST', `${label} must reference a concrete asset.`);
  }
  const segments = stripped.split('/');
  for (const seg of segments) {
    if (seg.length === 0 || seg === '.' || seg === '..') {
      throw new StorageError(
        'INVALID_SAMPLE_MANIFEST',
        `${label} contains invalid or traversal path segments.`,
      );
    }
  }
  return stripped;
}

function validateSafeRelativePath(
  rawPath: string,
  label: string,
  allowLeadingSlash: boolean,
): string {
  if (typeof rawPath !== 'string') {
    throw new StorageError('INVALID_SAMPLE_MANIFEST', `${label} must be a string.`);
  }
  const normalizedRaw = validatePathCandidate(rawPath, label, allowLeadingSlash);
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch (err) {
    throw new StorageError(
      'INVALID_SAMPLE_MANIFEST',
      `${label} contains invalid percent-encoding.`,
      { cause: err },
    );
  }
  validatePathCandidate(decoded, label, allowLeadingSlash);
  return normalizedRaw;
}

export function resolvePublicAssetUrl(assetPath: string, baseUrl?: string): string {
  const relativePath = validateSafeRelativePath(assetPath, 'assetPath', true);
  const rawBase = baseUrl === undefined ? (import.meta.env?.BASE_URL ?? '/') : baseUrl;
  if (typeof rawBase !== 'string') {
    throw new StorageError('INVALID_SAMPLE_MANIFEST', 'baseUrl must be a string.');
  }
  const trimmedBase = rawBase.trim();
  const effectiveBase = trimmedBase.length === 0 ? '/' : trimmedBase;
  const normalizedBase = effectiveBase.endsWith('/') ? effectiveBase : `${effectiveBase}/`;
  return `${normalizedBase}${relativePath}`;
}

export function parseSampleManifest(jsonText: string): SampleManifest {
  if (typeof jsonText !== 'string') {
    throw new StorageError('INVALID_SAMPLE_MANIFEST', 'Sample manifest must be a JSON string.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    throw new StorageError('INVALID_SAMPLE_MANIFEST', 'Sample manifest is not valid JSON.', {
      cause: err,
    });
  }

  if (!isPlainObject(parsed)) {
    throw new StorageError(
      'INVALID_SAMPLE_MANIFEST',
      'Sample manifest root must be a JSON object.',
    );
  }
  if (parsed.schemaVersion !== SAMPLE_MANIFEST_SCHEMA_VERSION) {
    throw new StorageError(
      'INVALID_SAMPLE_MANIFEST',
      `Unsupported sample manifest schemaVersion: ${String(parsed.schemaVersion)}.`,
    );
  }
  if (!Array.isArray(parsed.samples)) {
    throw new StorageError(
      'INVALID_SAMPLE_MANIFEST',
      'Sample manifest "samples" must be an array.',
    );
  }

  const seenIds = new Set<string>();
  const entries: SampleCatalogEntry[] = [];

  for (let i = 0; i < parsed.samples.length; i += 1) {
    const rawEntry = parsed.samples[i];
    if (!isPlainObject(rawEntry)) {
      throw new StorageError(
        'INVALID_SAMPLE_MANIFEST',
        `Sample manifest entry at index ${i} must be an object.`,
      );
    }

    if (
      typeof rawEntry.id !== 'string' ||
      rawEntry.id !== rawEntry.id.trim() ||
      !SAMPLE_ID_RE.test(rawEntry.id)
    ) {
      throw new StorageError(
        'INVALID_SAMPLE_MANIFEST',
        `Sample manifest entry at index ${i} has invalid id "${String(rawEntry.id)}".`,
      );
    }
    if (seenIds.has(rawEntry.id)) {
      throw new StorageError(
        'INVALID_SAMPLE_MANIFEST',
        `Duplicate sample id "${rawEntry.id}" in sample manifest.`,
      );
    }
    seenIds.add(rawEntry.id);

    if (typeof rawEntry.title !== 'string' || rawEntry.title.trim().length === 0) {
      throw new StorageError(
        'INVALID_SAMPLE_MANIFEST',
        `Sample "${rawEntry.id}" must have a non-empty title.`,
      );
    }

    if (typeof rawEntry.description !== 'string' || rawEntry.description.trim().length === 0) {
      throw new StorageError(
        'INVALID_SAMPLE_MANIFEST',
        `Sample "${rawEntry.id}" must have a non-empty description.`,
      );
    }

    if (
      typeof rawEntry.path !== 'string' ||
      rawEntry.path !== rawEntry.path.trim() ||
      !SAMPLE_PATH_RE.test(rawEntry.path)
    ) {
      throw new StorageError(
        'INVALID_SAMPLE_MANIFEST',
        `Sample "${rawEntry.id}" has invalid path "${String(rawEntry.path)}".`,
      );
    }
    resolvePublicAssetUrl(rawEntry.path, '/');

    let docPath: string | undefined;
    if ('docPath' in rawEntry && rawEntry.docPath !== undefined) {
      if (typeof rawEntry.docPath !== 'string' || rawEntry.docPath !== rawEntry.docPath.trim()) {
        throw new StorageError(
          'INVALID_SAMPLE_MANIFEST',
          `Sample "${rawEntry.id}" has invalid docPath.`,
        );
      }
      validateSafeRelativePath(rawEntry.docPath, `samples[${i}].docPath`, false);
      docPath = rawEntry.docPath;
    }

    entries.push({
      id: rawEntry.id,
      title: rawEntry.title.trim(),
      description: rawEntry.description.trim(),
      path: rawEntry.path,
      ...(docPath !== undefined ? { docPath } : {}),
    });
  }

  return {
    schemaVersion: SAMPLE_MANIFEST_SCHEMA_VERSION,
    samples: entries,
  };
}

function isAbortError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'name' in err &&
    (err as { readonly name?: unknown }).name === 'AbortError'
  );
}

function createAbortError(cause?: unknown): DOMException {
  const err = new DOMException('The operation was aborted.', 'AbortError');
  if (cause !== undefined) {
    Object.assign(err, { cause });
  }
  return err;
}

export class SampleCatalogService {
  private readonly fetchFn: SampleFetchFn | undefined;
  private readonly baseUrl: string | undefined;
  private readonly manifestPath: string;

  constructor(options?: SampleCatalogServiceOptions) {
    this.fetchFn =
      options?.fetchFn ??
      (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : undefined);
    this.baseUrl = options?.baseUrl;
    this.manifestPath = options?.manifestPath ?? DEFAULT_SAMPLE_MANIFEST_PATH;
  }

  resolveAssetUrl(assetPath: string): string {
    return resolvePublicAssetUrl(assetPath, this.baseUrl);
  }

  private async fetchText(url: string, options?: SampleCatalogRequestOptions): Promise<string> {
    if (options?.signal?.aborted) {
      throw createAbortError();
    }
    if (this.fetchFn === undefined) {
      throw new StorageError('SAMPLE_FETCH_FAILED', 'Fetch API is not available.');
    }

    let response: Response;
    try {
      response =
        options?.signal !== undefined
          ? await this.fetchFn(url, { signal: options.signal })
          : await this.fetchFn(url);
    } catch (err) {
      if (isAbortError(err)) {
        throw err;
      }
      if (options?.signal?.aborted) {
        throw createAbortError(err);
      }
      throw new StorageError('SAMPLE_FETCH_FAILED', `Failed to fetch "${url}".`, { cause: err });
    }

    if (!response.ok) {
      throw new StorageError(
        'SAMPLE_FETCH_FAILED',
        `Failed to fetch "${url}": HTTP ${response.status}.`,
      );
    }

    try {
      return await response.text();
    } catch (err) {
      if (isAbortError(err)) {
        throw err;
      }
      if (options?.signal?.aborted) {
        throw createAbortError(err);
      }
      throw new StorageError('SAMPLE_FETCH_FAILED', `Failed to read response text from "${url}".`, {
        cause: err,
      });
    }
  }

  async fetchManifest(options?: SampleCatalogRequestOptions): Promise<SampleManifest> {
    const url = this.resolveAssetUrl(this.manifestPath);
    const jsonText = await this.fetchText(url, options);
    return parseSampleManifest(jsonText);
  }

  async fetchSampleBundleText(
    sampleOrPath: SampleCatalogEntry | string,
    options?: SampleCatalogRequestOptions,
  ): Promise<string> {
    const rawPath = typeof sampleOrPath === 'string' ? sampleOrPath : sampleOrPath.path;
    const url = this.resolveAssetUrl(rawPath);
    return this.fetchText(url, options);
  }

  async fetchSampleProject(
    sampleOrPath: SampleCatalogEntry | string,
    options?: SampleCatalogRequestOptions & { readonly importOptions?: ImportBundleOptions },
  ): Promise<ProjectRecord> {
    const jsonText = await this.fetchSampleBundleText(sampleOrPath, options);
    return importProjectBundle(jsonText, {
      preserveId: false,
      ...options?.importOptions,
    });
  }
}

export function createSampleCatalogService(
  options?: SampleCatalogServiceOptions,
): SampleCatalogService {
  return new SampleCatalogService(options);
}
