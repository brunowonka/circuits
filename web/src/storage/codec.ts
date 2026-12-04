import {
  type AnnotationFontSize,
  type AnnotationLineStyle,
  type ComponentId,
  type ComponentParams,
  type ComponentTypeId,
  type CustomComponentTypeId,
  type CustomIcRegistry,
  type DisplayRadix,
  type LedColor,
  type LogicLevel,
  MAX_NOTE_TEXT_LENGTH,
  type MemoryChunkDto,
  type PlacedComponent,
  type PortDescriptor,
  type ProjectDocument,
  type RotationDeg,
  type SchematicDocument,
  type SubcircuitDefinition,
  type SubcircuitId,
  type WireId,
  type WireSegment,
  asComponentId,
  asGridX,
  asGridY,
  asSubcircuitId,
  asWireId,
  createCustomIcRegistry,
  extractSortedPorts,
  isAnnotationTypeId,
  isBuiltinComponentTypeId,
  isCustomComponentTypeId,
  isLogicLevel,
  isPinnableIoType,
  isPortMarkerTypeId,
  isTunnelTypeId,
  normalizeNoteText,
  validateMemoryChunks,
} from '../core';
import {
  type ProjectInput,
  type ProjectSummary,
  STORAGE_SCHEMA_VERSION,
  StorageError,
} from './types';

const UTF8_ENCODER = new TextEncoder();

export function measureUtf8Bytes(text: string): number {
  return UTF8_ENCODER.encode(text).byteLength;
}

const LED_COLORS: ReadonlySet<string> = new Set<LedColor>(['red', 'green', 'yellow', 'blue']);
const RADICES: ReadonlySet<string> = new Set<DisplayRadix>(['bin', 'dec', 'hex']);
const ANNOTATION_LINE_STYLES: ReadonlySet<string> = new Set<AnnotationLineStyle>([
  'dashed',
  'solid',
]);
const ANNOTATION_FONT_SIZES: ReadonlySet<string> = new Set<AnnotationFontSize>(['sm', 'md', 'lg']);

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function failInvalidData(message: string, cause?: unknown): never {
  throw new StorageError(
    'INVALID_PROJECT_DATA',
    message,
    cause !== undefined ? { cause } : undefined,
  );
}

function parseRotation(raw: unknown, context: string): RotationDeg {
  if (raw === 0 || raw === 90 || raw === 180 || raw === 270) {
    return raw === 0 ? 0 : raw;
  }
  failInvalidData(`${context}: invalid rotation ${String(raw)} (expected 0 | 90 | 180 | 270).`);
}

function parseComponentTypeId(raw: unknown, context: string): ComponentTypeId {
  if (
    typeof raw === 'string' &&
    (isBuiltinComponentTypeId(raw) ||
      isPortMarkerTypeId(raw) ||
      isTunnelTypeId(raw) ||
      isAnnotationTypeId(raw) ||
      isCustomComponentTypeId(raw))
  ) {
    return raw;
  }
  failInvalidData(`${context}: invalid component typeId ${String(raw)}.`);
}

function parseComponentParams(
  raw: unknown,
  context: string,
  typeId: ComponentTypeId,
): ComponentParams {
  if (!isPlainObject(raw)) {
    failInvalidData(`${context}: params must be an object.`);
  }
  const clean: {
    defaultState?: LogicLevel;
    halfPeriodTicks?: number;
    color?: LedColor;
    value?: number;
    radix?: DisplayRadix;
    signed?: boolean;
    activeLow?: boolean;
    readOnly?: boolean;
    initialChunks?: readonly MemoryChunkDto[];
    width?: number;
    height?: number;
    lineStyle?: AnnotationLineStyle;
    fontSize?: AnnotationFontSize;
    text?: string;
    pinned?: boolean;
  } = {};

  if ('defaultState' in raw && raw.defaultState !== undefined) {
    if (!isLogicLevel(raw.defaultState)) {
      failInvalidData(`${context}: params.defaultState must be 0 or 1.`);
    }
    clean.defaultState = raw.defaultState === 0 ? 0 : 1;
  }

  if ('halfPeriodTicks' in raw && raw.halfPeriodTicks !== undefined) {
    if (
      typeof raw.halfPeriodTicks !== 'number' ||
      !Number.isSafeInteger(raw.halfPeriodTicks) ||
      raw.halfPeriodTicks < 1
    ) {
      failInvalidData(`${context}: params.halfPeriodTicks must be an integer >= 1.`);
    }
    clean.halfPeriodTicks = raw.halfPeriodTicks;
  }

  if ('color' in raw && raw.color !== undefined) {
    if (typeof raw.color !== 'string' || !LED_COLORS.has(raw.color)) {
      failInvalidData(`${context}: params.color must be red | green | yellow | blue.`);
    }
    clean.color = raw.color as LedColor;
  }

  if ('value' in raw && raw.value !== undefined) {
    if (
      typeof raw.value !== 'number' ||
      !Number.isSafeInteger(raw.value) ||
      raw.value < 0 ||
      raw.value > 255
    ) {
      failInvalidData(`${context}: params.value must be an integer in 0..255.`);
    }
    clean.value = raw.value === 0 ? 0 : raw.value;
  }

  if ('radix' in raw && raw.radix !== undefined) {
    if (typeof raw.radix !== 'string' || !RADICES.has(raw.radix)) {
      failInvalidData(`${context}: params.radix must be bin | dec | hex.`);
    }
    clean.radix = raw.radix as DisplayRadix;
  }

  if ('signed' in raw && raw.signed !== undefined) {
    if (typeof raw.signed !== 'boolean') {
      failInvalidData(`${context}: params.signed must be a boolean.`);
    }
    clean.signed = raw.signed;
  }

  if ('activeLow' in raw && raw.activeLow !== undefined) {
    if (typeof raw.activeLow !== 'boolean') {
      failInvalidData(`${context}: params.activeLow must be a boolean.`);
    }
    clean.activeLow = raw.activeLow;
  }

  if ('readOnly' in raw && raw.readOnly !== undefined) {
    if (typeof raw.readOnly !== 'boolean') {
      failInvalidData(`${context}: params.readOnly must be a boolean.`);
    }
    clean.readOnly = raw.readOnly;
  }

  if ('initialChunks' in raw && raw.initialChunks !== undefined) {
    let validated: ReturnType<typeof validateMemoryChunks>;
    try {
      validated = validateMemoryChunks(raw.initialChunks, { requireOrdered: true });
    } catch (err) {
      failInvalidData(
        `${context}: invalid params.initialChunks: ${
          err instanceof Error ? err.message : String(err)
        }`,
        err,
      );
    }
    if (validated.length > 0) {
      clean.initialChunks = validated.map((chunk) => ({
        offset: chunk.offset,
        dataB64: chunk.dataB64,
      }));
    }
  }

  if ('width' in raw && raw.width !== undefined) {
    if (
      typeof raw.width !== 'number' ||
      !Number.isSafeInteger(raw.width) ||
      raw.width < 2 ||
      raw.width > 100
    ) {
      failInvalidData(`${context}: params.width must be an integer in 2..100.`);
    }
    clean.width = raw.width;
  }

  if ('height' in raw && raw.height !== undefined) {
    if (
      typeof raw.height !== 'number' ||
      !Number.isSafeInteger(raw.height) ||
      raw.height < 2 ||
      raw.height > 100
    ) {
      failInvalidData(`${context}: params.height must be an integer in 2..100.`);
    }
    clean.height = raw.height;
  }

  if ('lineStyle' in raw && raw.lineStyle !== undefined) {
    if (typeof raw.lineStyle !== 'string' || !ANNOTATION_LINE_STYLES.has(raw.lineStyle)) {
      failInvalidData(`${context}: params.lineStyle must be dashed | solid.`);
    }
    clean.lineStyle = raw.lineStyle as AnnotationLineStyle;
  }

  if ('fontSize' in raw && raw.fontSize !== undefined) {
    if (typeof raw.fontSize !== 'string' || !ANNOTATION_FONT_SIZES.has(raw.fontSize)) {
      failInvalidData(`${context}: params.fontSize must be sm | md | lg.`);
    }
    clean.fontSize = raw.fontSize as AnnotationFontSize;
  }

  if ('text' in raw && raw.text !== undefined) {
    if (typeof raw.text !== 'string') {
      failInvalidData(`${context}: params.text must be a string.`);
    }
    const normalizedText = normalizeNoteText(raw.text);
    if (normalizedText.length > MAX_NOTE_TEXT_LENGTH) {
      failInvalidData(
        `${context}: params.text exceeds maximum length of ${MAX_NOTE_TEXT_LENGTH} characters.`,
      );
    }
    clean.text = normalizedText;
  }

  if ('pinned' in raw && raw.pinned !== undefined) {
    if (typeof raw.pinned !== 'boolean') {
      failInvalidData(`${context}: params.pinned must be a boolean.`);
    }
    if (raw.pinned === true) {
      if (!isPinnableIoType(typeId)) {
        failInvalidData(
          `${context}: params.pinned is only supported on eligible interactive IO components (got "${typeId}").`,
        );
      }
      clean.pinned = true;
    }
  }

  return clean;
}

function parsePlacedComponent(
  raw: unknown,
  seenIds: Set<ComponentId>,
  context: string,
): PlacedComponent {
  if (!isPlainObject(raw)) {
    failInvalidData(`${context}: component entry must be an object.`);
  }
  if (typeof raw.id !== 'number') {
    failInvalidData(`${context}: component id must be a number.`);
  }
  let id: ComponentId;
  try {
    id = asComponentId(raw.id);
  } catch (err) {
    failInvalidData(`${context}: invalid component id ${String(raw.id)}.`, err);
  }
  if (seenIds.has(id)) {
    failInvalidData(`${context}: duplicate component id ${id}.`);
  }
  seenIds.add(id);

  const typeId = parseComponentTypeId(raw.typeId, context);

  if (typeof raw.x !== 'number' || typeof raw.y !== 'number') {
    failInvalidData(`${context}: component coordinates must be numbers.`);
  }
  let x: ReturnType<typeof asGridX>;
  let y: ReturnType<typeof asGridY>;
  try {
    x = asGridX(raw.x);
    y = asGridY(raw.y);
  } catch (err) {
    failInvalidData(`${context}: invalid component grid coordinate.`, err);
  }

  const rotation = parseRotation(raw.rotation, context);
  if (isAnnotationTypeId(typeId) && rotation !== 0) {
    failInvalidData(`${context}: annotation "${typeId}" must have rotation 0 (got ${rotation}).`);
  }
  if (typeof raw.label !== 'string') {
    failInvalidData(`${context}: component label must be a string.`);
  }
  const params = parseComponentParams(raw.params, context, typeId);

  let isolatedPins: readonly string[] | undefined;
  if ('isolatedPins' in raw && raw.isolatedPins !== undefined) {
    if (!Array.isArray(raw.isolatedPins)) {
      failInvalidData(`${context}: component isolatedPins must be an array of strings.`);
    }
    const seenPins = new Set<string>();
    const cleanPins: string[] = [];
    for (const item of raw.isolatedPins) {
      if (typeof item !== 'string' || item.trim().length === 0) {
        failInvalidData(`${context}: component isolatedPins entries must be non-empty strings.`);
      }
      if (seenPins.has(item)) {
        failInvalidData(`${context}: duplicate isolatedPins entry "${item}".`);
      }
      seenPins.add(item);
      cleanPins.push(item);
    }
    if (cleanPins.length > 0) {
      isolatedPins = cleanPins;
    }
  }

  return {
    id,
    typeId,
    x,
    y,
    rotation,
    label: raw.label,
    params,
    ...(isolatedPins !== undefined ? { isolatedPins } : {}),
  };
}

function parseWireSegment(raw: unknown, seenIds: Set<WireId>, context: string): WireSegment {
  if (!isPlainObject(raw)) {
    failInvalidData(`${context}: wire entry must be an object.`);
  }
  if (typeof raw.id !== 'string') {
    failInvalidData(`${context}: wire id must be a string.`);
  }
  let id: WireId;
  try {
    id = asWireId(raw.id);
  } catch (err) {
    failInvalidData(`${context}: invalid wire id ${String(raw.id)}.`, err);
  }
  if (seenIds.has(id)) {
    failInvalidData(`${context}: duplicate wire id "${id}".`);
  }
  seenIds.add(id);

  if (
    typeof raw.x1 !== 'number' ||
    typeof raw.y1 !== 'number' ||
    typeof raw.x2 !== 'number' ||
    typeof raw.y2 !== 'number'
  ) {
    failInvalidData(`${context}: wire coordinates must be numbers.`);
  }
  let x1: ReturnType<typeof asGridX>;
  let y1: ReturnType<typeof asGridY>;
  let x2: ReturnType<typeof asGridX>;
  let y2: ReturnType<typeof asGridY>;
  try {
    x1 = asGridX(raw.x1);
    y1 = asGridY(raw.y1);
    x2 = asGridX(raw.x2);
    y2 = asGridY(raw.y2);
  } catch (err) {
    failInvalidData(`${context}: invalid wire grid coordinate.`, err);
  }

  if (x1 !== x2 && y1 !== y2) {
    failInvalidData(`${context}: wire "${id}" must be orthogonal.`);
  }
  if (raw.bitWidth !== 1) {
    failInvalidData(`${context}: wire "${id}" must have bitWidth === 1.`);
  }

  return {
    id,
    x1,
    y1,
    x2,
    y2,
    bitWidth: 1,
  };
}

export function parseSchematicDocument(raw: unknown, context = 'schematic'): SchematicDocument {
  if (!isPlainObject(raw)) {
    failInvalidData(`${context}: schematic must be an object.`);
  }
  if (!Array.isArray(raw.components)) {
    failInvalidData(`${context}: schematic.components must be an array.`);
  }
  if (!Array.isArray(raw.wires)) {
    failInvalidData(`${context}: schematic.wires must be an array.`);
  }

  const seenComponentIds = new Set<ComponentId>();
  const components: PlacedComponent[] = [];
  for (let i = 0; i < raw.components.length; i++) {
    components.push(
      parsePlacedComponent(raw.components[i], seenComponentIds, `${context}.components[${i}]`),
    );
  }

  const seenWireIds = new Set<WireId>();
  const wires: WireSegment[] = [];
  for (let i = 0; i < raw.wires.length; i++) {
    wires.push(parseWireSegment(raw.wires[i], seenWireIds, `${context}.wires[${i}]`));
  }

  return { components, wires };
}

function parsePortDescriptor(
  raw: unknown,
  expectedDirection: 'input' | 'output',
  context: string,
): PortDescriptor {
  if (!isPlainObject(raw)) {
    failInvalidData(`${context}: port descriptor must be an object.`);
  }
  if (typeof raw.name !== 'string' || raw.name.trim().length === 0) {
    failInvalidData(`${context}: port descriptor requires a non-empty name.`);
  }
  if (raw.direction !== expectedDirection) {
    failInvalidData(
      `${context}: expected port direction "${expectedDirection}", got ${String(raw.direction)}.`,
    );
  }
  if (typeof raw.x !== 'number' || typeof raw.y !== 'number') {
    failInvalidData(`${context}: port coordinates must be numbers.`);
  }
  let x: ReturnType<typeof asGridX>;
  let y: ReturnType<typeof asGridY>;
  try {
    x = asGridX(raw.x);
    y = asGridY(raw.y);
  } catch (err) {
    failInvalidData(`${context}: invalid port grid coordinate.`, err);
  }
  if (raw.bitWidth !== 1) {
    failInvalidData(`${context}: port "${raw.name}" must have bitWidth === 1.`);
  }

  return {
    name: raw.name,
    direction: expectedDirection,
    x,
    y,
    bitWidth: 1,
  };
}

export function parseSubcircuitDefinition(
  raw: unknown,
  context = 'customIc',
): SubcircuitDefinition {
  if (!isPlainObject(raw)) {
    failInvalidData(`${context}: custom IC definition must be an object.`);
  }
  if (typeof raw.id !== 'string') {
    failInvalidData(`${context}: custom IC id must be a string.`);
  }
  let id: ReturnType<typeof asSubcircuitId>;
  try {
    id = asSubcircuitId(raw.id);
  } catch (err) {
    failInvalidData(`${context}: invalid subcircuit id ${String(raw.id)}.`, err);
  }

  if (typeof raw.typeId !== 'string' || !isCustomComponentTypeId(raw.typeId)) {
    failInvalidData(`${context}: invalid custom IC typeId ${String(raw.typeId)}.`);
  }
  if (typeof raw.name !== 'string' || raw.name.trim().length === 0) {
    failInvalidData(`${context}: custom IC name must be a non-empty string.`);
  }
  if (!Array.isArray(raw.inputs)) {
    failInvalidData(`${context}: custom IC inputs must be an array.`);
  }
  if (!Array.isArray(raw.outputs)) {
    failInvalidData(`${context}: custom IC outputs must be an array.`);
  }
  if (typeof raw.updatedAt !== 'string') {
    failInvalidData(`${context}: custom IC updatedAt must be a string.`);
  }

  const inputs: PortDescriptor[] = [];
  for (let i = 0; i < raw.inputs.length; i++) {
    inputs.push(parsePortDescriptor(raw.inputs[i], 'input', `${context}.inputs[${i}]`));
  }

  const outputs: PortDescriptor[] = [];
  for (let i = 0; i < raw.outputs.length; i++) {
    outputs.push(parsePortDescriptor(raw.outputs[i], 'output', `${context}.outputs[${i}]`));
  }

  const schematic = parseSchematicDocument(raw.schematic, `${context}.schematic`);

  const extracted = extractSortedPorts(schematic);
  if (extracted.diagnostics.length > 0) {
    failInvalidData(
      `${context}: ${extracted.diagnostics[0]?.message ?? 'invalid subcircuit port markers.'}`,
    );
  }

  const seenPortNames = new Set<string>();
  for (const port of [...inputs, ...outputs]) {
    if (seenPortNames.has(port.name)) {
      failInvalidData(`${context}: duplicate port name "${port.name}".`);
    }
    seenPortNames.add(port.name);
  }

  if (inputs.length !== extracted.inputs.length || outputs.length !== extracted.outputs.length) {
    failInvalidData(
      `${context}: declared ports (${inputs.length} inputs, ${outputs.length} outputs) do not match schematic port markers (${extracted.inputs.length} inputs, ${extracted.outputs.length} outputs).`,
    );
  }

  for (let i = 0; i < inputs.length; i++) {
    const declared = inputs[i];
    const actual = extracted.inputs[i];
    if (
      declared === undefined ||
      actual === undefined ||
      declared.name !== actual.name ||
      declared.direction !== actual.direction
    ) {
      failInvalidData(
        `${context}: input port[${i}] ("${declared?.name ?? ''}") does not match schematic port marker ("${actual?.name ?? ''}").`,
      );
    }
  }

  for (let i = 0; i < outputs.length; i++) {
    const declared = outputs[i];
    const actual = extracted.outputs[i];
    if (
      declared === undefined ||
      actual === undefined ||
      declared.name !== actual.name ||
      declared.direction !== actual.direction
    ) {
      failInvalidData(
        `${context}: output port[${i}] ("${declared?.name ?? ''}") does not match schematic port marker ("${actual?.name ?? ''}").`,
      );
    }
  }

  return {
    id,
    typeId: raw.typeId,
    name: raw.name,
    inputs,
    outputs,
    schematic,
    updatedAt: raw.updatedAt,
  };
}

export function parseProjectDocument(raw: unknown): ProjectDocument {
  if (!isPlainObject(raw)) {
    failInvalidData('Project payload must be an object.');
  }
  if (raw.schemaVersion !== STORAGE_SCHEMA_VERSION) {
    failInvalidData(
      `Unsupported project schemaVersion: ${String(raw.schemaVersion)} (expected ${STORAGE_SCHEMA_VERSION}).`,
    );
  }
  if (typeof raw.id !== 'string' || raw.id.trim().length === 0) {
    failInvalidData('Project id must be a non-empty string.');
  }
  if (typeof raw.title !== 'string' || raw.title.trim().length === 0) {
    failInvalidData('Project title must be a non-empty string.');
  }
  if (typeof raw.createdAt !== 'string') {
    failInvalidData('Project createdAt must be a string.');
  }
  if (typeof raw.updatedAt !== 'string') {
    failInvalidData('Project updatedAt must be a string.');
  }
  if (!Array.isArray(raw.customIcs)) {
    failInvalidData('Project customIcs must be an array.');
  }

  const schematic = parseSchematicDocument(raw.schematic, 'project.schematic');

  const seenIcTypes = new Set<CustomComponentTypeId>();
  const seenIcIds = new Set<SubcircuitId>();
  const customIcs: SubcircuitDefinition[] = [];
  for (let i = 0; i < raw.customIcs.length; i++) {
    const def = parseSubcircuitDefinition(raw.customIcs[i], `project.customIcs[${i}]`);
    if (seenIcTypes.has(def.typeId)) {
      failInvalidData(`Duplicate custom IC typeId "${def.typeId}" in project.`);
    }
    if (seenIcIds.has(def.id)) {
      failInvalidData(`Duplicate custom IC id "${def.id}" in project.`);
    }
    seenIcTypes.add(def.typeId);
    seenIcIds.add(def.id);
    customIcs.push(def);
  }

  return {
    schemaVersion: STORAGE_SCHEMA_VERSION,
    id: raw.id,
    title: raw.title,
    schematic,
    customIcs,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  };
}

/**
 * Strips any reactive Proxy wrappers (e.g., Svelte 5 `$state`), omits unknown/transient properties,
 * omits `undefined` optional properties, and validates all `core/` branded invariants.
 */
export function toPlainProjectDocument(project: ProjectInput): ProjectDocument {
  return parseProjectDocument(project);
}

export function summarizeProject(project: ProjectDocument): ProjectSummary {
  return {
    id: project.id,
    title: project.title,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    componentCount: project.schematic.components.length,
    wireCount: project.schematic.wires.length,
    customIcCount: project.customIcs.length,
  };
}

export function toCustomIcRegistry(project: ProjectDocument): CustomIcRegistry {
  return createCustomIcRegistry(project.customIcs);
}

export function fromCustomIcRegistry(registry: CustomIcRegistry): readonly SubcircuitDefinition[] {
  return Array.from(registry.values());
}

export function createDefaultId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `proj-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function deriveCopyTitle(
  baseTitle: string,
  existingTitles: ReadonlySet<string>,
  suffixLabel = 'Copy',
): string {
  const firstCandidate = `${baseTitle} (${suffixLabel})`;
  if (!existingTitles.has(firstCandidate)) {
    return firstCandidate;
  }
  let index = 2;
  while (true) {
    const candidate = `${baseTitle} (${suffixLabel} ${index})`;
    if (!existingTitles.has(candidate)) {
      return candidate;
    }
    index += 1;
  }
}

export function sortProjectSummaries(summaries: readonly ProjectSummary[]): ProjectSummary[] {
  return [...summaries].sort(
    (a, b) =>
      b.updatedAt.localeCompare(a.updatedAt) ||
      a.title.localeCompare(b.title) ||
      a.id.localeCompare(b.id),
  );
}
