import {
  type CustomComponentTypeId,
  type PlacedComponent,
  type SchematicDocument,
  type SubcircuitDefinition,
  type SubcircuitId,
  asSubcircuitId,
  createCustomIcRegistry,
  detectCustomIcCycle,
  isCustomComponentTypeId,
} from '../core';
import {
  createDefaultId,
  deriveCopyTitle,
  isPlainObject,
  parseProjectDocument,
  parseSubcircuitDefinition,
  toPlainProjectDocument,
} from './codec';
import {
  DEFAULT_STORAGE_BACKEND,
  PROJECT_BUNDLE_FORMAT,
  type ProjectBundleV1,
  type ProjectInput,
  type ProjectRecord,
  STORAGE_SCHEMA_VERSION,
  type StorageBackend,
  StorageError,
} from './types';

export interface ExportBundleOptions {
  readonly exportedAt?: string;
  readonly pretty?: boolean;
}

export interface ImportBundleOptions {
  readonly backend?: StorageBackend;
  readonly preserveId?: boolean;
  readonly existingProjectIds?: ReadonlySet<string>;
  readonly existingProjectTitles?: ReadonlySet<string>;
  readonly existingCustomIcTypeIds?: ReadonlySet<CustomComponentTypeId>;
  readonly existingSubcircuitIds?: ReadonlySet<SubcircuitId>;
  readonly generateId?: () => string;
  readonly now?: () => string;
}

export function collectTransitiveCustomIcs(
  project: ProjectInput,
  resolveCustomIc: (typeId: string) => SubcircuitDefinition | undefined,
): readonly SubcircuitDefinition[] {
  const plainProject = toPlainProjectDocument(project);
  const localMap = new Map<CustomComponentTypeId, SubcircuitDefinition>();
  for (const ic of plainProject.customIcs) {
    localMap.set(ic.typeId, ic);
  }

  const queue: CustomComponentTypeId[] = [];
  for (const comp of plainProject.schematic.components) {
    if (isCustomComponentTypeId(comp.typeId)) {
      queue.push(comp.typeId);
    }
  }

  const visited = new Set<CustomComponentTypeId>();
  const seenSubcircuitIds = new Set<SubcircuitId>();
  const collected: SubcircuitDefinition[] = [];

  let head = 0;
  while (head < queue.length) {
    const typeId = queue[head];
    head += 1;
    if (typeId === undefined || visited.has(typeId)) {
      continue;
    }
    visited.add(typeId);

    const rawDef = localMap.get(typeId) ?? resolveCustomIc(typeId);
    if (rawDef === undefined) {
      throw new StorageError(
        'MISSING_CUSTOM_IC_DEFINITION',
        `Missing custom IC definition for "${typeId}" while exporting project "${plainProject.id}".`,
      );
    }
    const plainDef = parseSubcircuitDefinition(rawDef, `customIc(${typeId})`);
    if (plainDef.typeId !== typeId) {
      throw new StorageError(
        'INVALID_BUNDLE_SCHEMA',
        `Custom IC typeId mismatch: expected "${typeId}", got "${plainDef.typeId}".`,
      );
    }
    if (seenSubcircuitIds.has(plainDef.id)) {
      throw new StorageError(
        'INVALID_PROJECT_DATA',
        `Duplicate custom IC id "${plainDef.id}" encountered while exporting project "${plainProject.id}".`,
      );
    }
    seenSubcircuitIds.add(plainDef.id);
    collected.push(plainDef);

    for (const comp of plainDef.schematic.components) {
      if (isCustomComponentTypeId(comp.typeId) && !visited.has(comp.typeId)) {
        queue.push(comp.typeId);
      }
    }
  }

  collected.sort((a, b) => a.typeId.localeCompare(b.typeId));

  const registry = createCustomIcRegistry(collected);
  const cycle = detectCustomIcCycle(registry, plainProject.schematic);
  if (cycle !== null) {
    throw new StorageError(
      'SUBCIRCUIT_CYCLE',
      `Cannot export project "${plainProject.id}" with circular custom IC dependency: ${cycle.join(' -> ')}`,
      { cycle },
    );
  }

  return collected;
}

export function exportProjectBundle(
  project: ProjectInput,
  resolveCustomIc: (typeId: string) => SubcircuitDefinition | undefined,
  options?: ExportBundleOptions,
): string {
  const plainProject = toPlainProjectDocument(project);
  const customIcs = collectTransitiveCustomIcs(plainProject, resolveCustomIc);
  const bundle: ProjectBundleV1 = {
    format: PROJECT_BUNDLE_FORMAT,
    schemaVersion: STORAGE_SCHEMA_VERSION,
    exportedAt: options?.exportedAt ?? new Date().toISOString(),
    project: {
      ...plainProject,
      customIcs: [],
    },
    customIcs,
  };
  return options?.pretty === false ? JSON.stringify(bundle) : JSON.stringify(bundle, null, 2);
}

function remapSchematicCustomTypes(
  schematic: SchematicDocument,
  typeIdRemap: ReadonlyMap<CustomComponentTypeId, CustomComponentTypeId>,
): SchematicDocument {
  if (typeIdRemap.size === 0) {
    return schematic;
  }
  const components: PlacedComponent[] = schematic.components.map((comp) => {
    if (!isCustomComponentTypeId(comp.typeId)) {
      return comp;
    }
    const nextTypeId = typeIdRemap.get(comp.typeId);
    if (nextTypeId === undefined) {
      return comp;
    }
    return {
      ...comp,
      typeId: nextTypeId,
    };
  });
  return {
    components,
    wires: schematic.wires,
  };
}

function allocateUniqueId(generateId: () => string, used: ReadonlySet<string> | undefined): string {
  for (let attempt = 0; attempt < 1024; attempt++) {
    const candidate = generateId();
    if (candidate.trim().length > 0 && (used === undefined || !used.has(candidate))) {
      return candidate;
    }
  }
  return `${generateId()}-${Date.now().toString(36)}`;
}

export function importProjectBundle(
  jsonText: string,
  options?: ImportBundleOptions,
): ProjectRecord {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    throw new StorageError('INVALID_BUNDLE_JSON', 'Bundle file is not valid JSON.', {
      cause: err,
    });
  }

  if (!isPlainObject(parsed)) {
    throw new StorageError('INVALID_BUNDLE_SCHEMA', 'Bundle root must be a JSON object.');
  }
  if (parsed.format !== PROJECT_BUNDLE_FORMAT) {
    throw new StorageError(
      'INVALID_BUNDLE_SCHEMA',
      `Unsupported bundle format: ${String(parsed.format)} (expected "${PROJECT_BUNDLE_FORMAT}").`,
    );
  }
  if (parsed.schemaVersion !== STORAGE_SCHEMA_VERSION) {
    throw new StorageError(
      'INVALID_BUNDLE_SCHEMA',
      `Unsupported bundle schemaVersion: ${String(parsed.schemaVersion)} (expected ${STORAGE_SCHEMA_VERSION}).`,
    );
  }
  if (typeof parsed.exportedAt !== 'string' || parsed.exportedAt.trim().length === 0) {
    throw new StorageError(
      'INVALID_BUNDLE_SCHEMA',
      'Bundle must include a non-empty exportedAt timestamp.',
    );
  }
  if (!Array.isArray(parsed.customIcs)) {
    throw new StorageError('INVALID_BUNDLE_SCHEMA', 'Bundle customIcs must be an array.');
  }

  const validatedProject = parseProjectDocument(parsed.project);

  const icByType = new Map<CustomComponentTypeId, SubcircuitDefinition>();
  const seenSubcircuitIds = new Set<SubcircuitId>();
  for (let i = 0; i < parsed.customIcs.length; i++) {
    const def = parseSubcircuitDefinition(parsed.customIcs[i], `bundle.customIcs[${i}]`);
    if (icByType.has(def.typeId)) {
      throw new StorageError(
        'INVALID_BUNDLE_SCHEMA',
        `Duplicate custom IC typeId "${def.typeId}" in bundle customIcs.`,
      );
    }
    if (seenSubcircuitIds.has(def.id)) {
      throw new StorageError(
        'INVALID_BUNDLE_SCHEMA',
        `Duplicate custom IC id "${def.id}" in bundle customIcs.`,
      );
    }
    seenSubcircuitIds.add(def.id);
    icByType.set(def.typeId, def);
  }

  for (const localDef of validatedProject.customIcs) {
    const existing = icByType.get(localDef.typeId);
    if (existing !== undefined) {
      if (JSON.stringify(existing) !== JSON.stringify(localDef)) {
        throw new StorageError(
          'INVALID_BUNDLE_SCHEMA',
          `Conflicting custom IC definition for "${localDef.typeId}" between bundle.project and bundle.customIcs.`,
        );
      }
    } else {
      if (seenSubcircuitIds.has(localDef.id)) {
        throw new StorageError(
          'INVALID_BUNDLE_SCHEMA',
          `Duplicate custom IC id "${localDef.id}" between bundle.project and bundle.customIcs.`,
        );
      }
      seenSubcircuitIds.add(localDef.id);
      icByType.set(localDef.typeId, localDef);
    }
  }

  const mergedIcs = Array.from(icByType.values());

  // Ensure every custom_* component referenced in the project or any bundled IC exists.
  const verifyCustomRefs = (schematic: SchematicDocument, context: string): void => {
    for (const comp of schematic.components) {
      if (isCustomComponentTypeId(comp.typeId) && !icByType.has(comp.typeId)) {
        throw new StorageError(
          'MISSING_CUSTOM_IC_DEFINITION',
          `${context} references missing custom IC "${comp.typeId}".`,
        );
      }
    }
  };

  verifyCustomRefs(validatedProject.schematic, 'Bundle project schematic');
  for (const ic of mergedIcs) {
    verifyCustomRefs(ic.schematic, `Bundled custom IC "${ic.typeId}"`);
  }

  const registry = createCustomIcRegistry(mergedIcs);
  const cycle = detectCustomIcCycle(registry, validatedProject.schematic);
  if (cycle !== null) {
    throw new StorageError(
      'SUBCIRCUIT_CYCLE',
      `Imported bundle contains a circular custom IC dependency: ${cycle.join(' -> ')}`,
      { cycle },
    );
  }

  const generateId = options?.generateId ?? createDefaultId;

  let resolvedId = validatedProject.id;
  if (options?.preserveId === false || options?.existingProjectIds?.has(resolvedId)) {
    resolvedId = allocateUniqueId(generateId, options?.existingProjectIds);
  }

  let resolvedTitle = validatedProject.title;
  const existingTitles = options?.existingProjectTitles;
  if (existingTitles?.has(resolvedTitle)) {
    resolvedTitle = deriveCopyTitle(resolvedTitle, existingTitles, 'Imported');
  }

  const usedTypeIds = new Set<string>(options?.existingCustomIcTypeIds ?? []);
  for (const ic of mergedIcs) {
    if (!options?.existingCustomIcTypeIds?.has(ic.typeId)) {
      usedTypeIds.add(ic.typeId);
    }
  }

  const usedSubcircuitIds = new Set<string>(options?.existingSubcircuitIds ?? []);
  for (const ic of mergedIcs) {
    if (!options?.existingSubcircuitIds?.has(ic.id)) {
      usedSubcircuitIds.add(ic.id);
    }
  }

  const typeIdRemap = new Map<CustomComponentTypeId, CustomComponentTypeId>();
  const subcircuitIdRemap = new Map<SubcircuitId, SubcircuitId>();

  for (const ic of mergedIcs) {
    if (options?.existingCustomIcTypeIds?.has(ic.typeId)) {
      let suffix = 2;
      while (usedTypeIds.has(`${ic.typeId}_${suffix}`)) {
        suffix += 1;
      }
      const nextTypeId = `${ic.typeId}_${suffix}` as CustomComponentTypeId;
      usedTypeIds.add(nextTypeId);
      typeIdRemap.set(ic.typeId, nextTypeId);
    }

    if (options?.existingSubcircuitIds?.has(ic.id)) {
      const nextSubId = asSubcircuitId(allocateUniqueId(generateId, usedSubcircuitIds));
      usedSubcircuitIds.add(nextSubId);
      subcircuitIdRemap.set(ic.id, nextSubId);
    }
  }

  const remappedSchematic = remapSchematicCustomTypes(validatedProject.schematic, typeIdRemap);
  const remappedCustomIcs: SubcircuitDefinition[] = mergedIcs.map((ic) => {
    const nextTypeId = typeIdRemap.get(ic.typeId) ?? ic.typeId;
    const nextSubId = subcircuitIdRemap.get(ic.id) ?? ic.id;
    const nextSchematic = remapSchematicCustomTypes(ic.schematic, typeIdRemap);
    return {
      ...ic,
      id: nextSubId,
      typeId: nextTypeId,
      schematic: nextSchematic,
    };
  });

  const resolvedUpdatedAt = options?.now !== undefined ? options.now() : validatedProject.updatedAt;

  return {
    schemaVersion: STORAGE_SCHEMA_VERSION,
    id: resolvedId,
    title: resolvedTitle,
    schematic: remappedSchematic,
    customIcs: remappedCustomIcs,
    createdAt: validatedProject.createdAt,
    updatedAt: resolvedUpdatedAt,
    backend: options?.backend ?? DEFAULT_STORAGE_BACKEND,
  };
}
