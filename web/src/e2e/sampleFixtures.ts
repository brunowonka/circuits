import { vi } from 'vitest';
import sevenSegSampleRaw from '../../public/samples/7-segment-encoder.json?raw';
import adderSampleRaw from '../../public/samples/8-bit-adder-with-gates.json?raw';
import counterSampleRaw from '../../public/samples/8-bit-counter-with-gates.json?raw';
import dotMatrixSampleRaw from '../../public/samples/dot-matrix-switch-scanner.json?raw';
import flipFlopsSampleRaw from '../../public/samples/flip-flops-with-gates.json?raw';
import helloWorldSampleRaw from '../../public/samples/hello-world-memory-display.json?raw';
import manifestRaw from '../../public/samples/manifest.json?raw';
import aluSampleRaw from '../../public/samples/simple-8-bit-alu.json?raw';
import cpuSampleRaw from '../../public/samples/simple-cpu-ascii-dot-matrix.json?raw';
import type { ComponentTypeId, LogicLevel, PlacedComponent, SchematicDocument } from '../core';
import {
  type PixiApplicationLike,
  PixiSchematicRenderer,
  type SchematicRendererCallbacks,
  type SchematicRendererState,
} from '../renderer';
import type { SampleFetchFn } from '../storage';
import type { WorkspaceLogic } from '../ui/state/workspaceLogic';

export const SAMPLE_SLUGS = [
  '8-bit-adder-with-gates',
  '8-bit-counter-with-gates',
  'flip-flops-with-gates',
  '7-segment-encoder',
  'hello-world-memory-display',
  'dot-matrix-switch-scanner',
  'simple-8-bit-alu',
  'simple-cpu-ascii-dot-matrix',
] as const;

export type SampleSlug = (typeof SAMPLE_SLUGS)[number];

export const SAMPLE_MANIFEST_RAW: string = manifestRaw;

export const SAMPLE_BUNDLE_RAW_BY_SLUG: Readonly<Record<SampleSlug, string>> = {
  '8-bit-adder-with-gates': adderSampleRaw,
  '8-bit-counter-with-gates': counterSampleRaw,
  'flip-flops-with-gates': flipFlopsSampleRaw,
  '7-segment-encoder': sevenSegSampleRaw,
  'hello-world-memory-display': helloWorldSampleRaw,
  'dot-matrix-switch-scanner': dotMatrixSampleRaw,
  'simple-8-bit-alu': aluSampleRaw,
  'simple-cpu-ascii-dot-matrix': cpuSampleRaw,
};

export interface SevenSegPinVector {
  readonly a: LogicLevel;
  readonly b: LogicLevel;
  readonly c: LogicLevel;
  readonly d: LogicLevel;
  readonly e: LogicLevel;
  readonly f: LogicLevel;
  readonly g: LogicLevel;
  readonly dp: LogicLevel;
}

export const SEVEN_SEG_DIGIT_TRUTH_TABLE: readonly SevenSegPinVector[] = [
  { a: 1, b: 1, c: 1, d: 1, e: 1, f: 1, g: 0, dp: 0 }, // 0
  { a: 0, b: 1, c: 1, d: 0, e: 0, f: 0, g: 0, dp: 0 }, // 1
  { a: 1, b: 1, c: 0, d: 1, e: 1, f: 0, g: 1, dp: 0 }, // 2
  { a: 1, b: 1, c: 1, d: 1, e: 0, f: 0, g: 1, dp: 0 }, // 3
  { a: 0, b: 1, c: 1, d: 0, e: 0, f: 1, g: 1, dp: 0 }, // 4
  { a: 1, b: 0, c: 1, d: 1, e: 0, f: 1, g: 1, dp: 0 }, // 5
  { a: 1, b: 0, c: 1, d: 1, e: 1, f: 1, g: 1, dp: 0 }, // 6
  { a: 1, b: 1, c: 1, d: 0, e: 0, f: 0, g: 0, dp: 0 }, // 7
  { a: 1, b: 1, c: 1, d: 1, e: 1, f: 1, g: 1, dp: 0 }, // 8
  { a: 1, b: 1, c: 1, d: 1, e: 0, f: 1, g: 1, dp: 0 }, // 9
];

export const SEVEN_SEG_BLANK_VECTOR: SevenSegPinVector = {
  a: 0,
  b: 0,
  c: 0,
  d: 0,
  e: 0,
  f: 0,
  g: 0,
  dp: 0,
};

export interface SampleFetchOverrides {
  readonly basePathPrefix?: string;
  readonly manifestText?: string;
  readonly manifestStatus?: number;
  readonly manifestError?: Error;
  readonly manifestDelayMs?: number;
  readonly sampleTextOverrides?: Readonly<Record<string, string>>;
  readonly sampleStatusOverrides?: Readonly<Record<string, number>>;
  readonly sampleErrorOverrides?: Readonly<Record<string, Error>>;
  readonly sampleDelayMs?: number;
  readonly customResponse?: (url: string, init?: RequestInit) => Promise<Response> | Response;
  readonly onRequest?: (url: string, init?: RequestInit) => void;
  readonly onAbort?: (url: string) => void;
}

function createAbortDomError(): DOMException {
  return new DOMException('The operation was aborted.', 'AbortError');
}

async function waitWithAbort(
  delayMs: number,
  url: string,
  signal: AbortSignal | undefined,
  onAbort?: (url: string) => void,
): Promise<void> {
  if (signal?.aborted) {
    onAbort?.(url);
    throw createAbortDomError();
  }
  if (delayMs <= 0) {
    return;
  }
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const onAbortEvent = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      onAbort?.(url);
      reject(createAbortDomError());
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbortEvent);
      resolve();
    }, delayMs);
    signal?.addEventListener('abort', onAbortEvent, { once: true });
  });
}

function normalizeSamplePath(url: string, basePathPrefix: string | undefined): string {
  const cleanPrefix = basePathPrefix === undefined ? '' : basePathPrefix.replace(/\/+$/, '');
  if (cleanPrefix.length > 0 && url.startsWith(cleanPrefix)) {
    const stripped = url.slice(cleanPrefix.length);
    return stripped.startsWith('/') ? stripped : `/${stripped}`;
  }
  return url;
}

export function createSampleFetchFn(overrides: SampleFetchOverrides = {}): SampleFetchFn {
  return async (input: string, init?: RequestInit): Promise<Response> => {
    overrides.onRequest?.(input, init);
    const signal = init?.signal ?? undefined;
    if (signal?.aborted) {
      overrides.onAbort?.(input);
      throw createAbortDomError();
    }

    if (overrides.customResponse !== undefined) {
      return await overrides.customResponse(input, init);
    }

    const normalizedPath = normalizeSamplePath(input, overrides.basePathPrefix);

    if (normalizedPath === '/samples/manifest.json') {
      await waitWithAbort(overrides.manifestDelayMs ?? 0, input, signal, overrides.onAbort);
      if (overrides.manifestError !== undefined) {
        throw overrides.manifestError;
      }
      const status = overrides.manifestStatus ?? 200;
      const body =
        overrides.manifestText ??
        (status >= 200 && status < 300 ? SAMPLE_MANIFEST_RAW : `HTTP ${status}`);
      return new Response(body, {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const match = /^\/samples\/([a-z0-9-]+)\.json$/.exec(normalizedPath);
    if (match !== null) {
      const slug = match[1] ?? '';
      await waitWithAbort(overrides.sampleDelayMs ?? 0, input, signal, overrides.onAbort);

      const errOverride = overrides.sampleErrorOverrides?.[slug];
      if (errOverride !== undefined) {
        throw errOverride;
      }
      const statusOverride = overrides.sampleStatusOverrides?.[slug];
      const textOverride = overrides.sampleTextOverrides?.[slug];
      const defaultText = (SAMPLE_BUNDLE_RAW_BY_SLUG as Readonly<Record<string, string>>)[slug];

      if (statusOverride !== undefined) {
        return new Response(textOverride ?? defaultText ?? `HTTP ${statusOverride}`, {
          status: statusOverride,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (textOverride !== undefined) {
        return new Response(textOverride, {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (defaultText !== undefined) {
        return new Response(defaultText, {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }

    return new Response(`Not Found: ${input}`, { status: 404 });
  };
}

export function findComponentByLabel(
  schematic: SchematicDocument,
  label: string,
  typeId?: ComponentTypeId,
): PlacedComponent {
  const matches = schematic.components.filter(
    (c) => c.label === label && (typeId === undefined || c.typeId === typeId),
  );
  if (matches.length !== 1 || matches[0] === undefined) {
    throw new Error(
      `Expected unique component with label "${label}"${typeId ? ` (typeId=${typeId})` : ''}, found ${matches.length}.`,
    );
  }
  return matches[0];
}

export function findComponentInBox(
  schematic: SchematicDocument,
  boxLabel: string,
  targetLabel: string,
  typeId?: ComponentTypeId,
): PlacedComponent {
  const box = findComponentByLabel(schematic, boxLabel, 'anno_box');
  const width = box.params.width ?? 8;
  const height = box.params.height ?? 6;
  const minX = box.x;
  const maxX = box.x + width;
  const minY = box.y;
  const maxY = box.y + height;

  const matches = schematic.components.filter(
    (c) =>
      c.typeId !== 'anno_box' &&
      c.label === targetLabel &&
      (typeId === undefined || c.typeId === typeId) &&
      c.x >= minX &&
      c.x <= maxX &&
      c.y >= minY &&
      c.y <= maxY,
  );
  if (matches.length !== 1 || matches[0] === undefined) {
    throw new Error(
      `Expected unique component "${targetLabel}"${typeId ? ` (${typeId})` : ''} inside anno_box "${boxLabel}" [${minX}..${maxX}, ${minY}..${maxY}], found ${matches.length}.`,
    );
  }
  return matches[0];
}

export function readScopeByte(
  workspace: WorkspaceLogic,
  componentId: PlacedComponent['id'],
): number {
  const pins = workspace.getComponentPinStates(componentId);
  let value = 0;
  for (let bit = 0; bit < 8; bit++) {
    if ((pins[`in${bit}`] ?? 0) === 1) {
      value |= 1 << bit;
    }
  }
  return value;
}

export function readLedLevel(
  workspace: WorkspaceLogic,
  componentId: PlacedComponent['id'],
): LogicLevel {
  return workspace.getComponentPinStates(componentId).in === 1 ? 1 : 0;
}

export function readSevenSegPins(
  workspace: WorkspaceLogic,
  componentId: PlacedComponent['id'],
): SevenSegPinVector {
  const pins = workspace.getComponentPinStates(componentId);
  return {
    a: pins.a === 1 ? 1 : 0,
    b: pins.b === 1 ? 1 : 0,
    c: pins.c === 1 ? 1 : 0,
    d: pins.d === 1 ? 1 : 0,
    e: pins.e === 1 ? 1 : 0,
    f: pins.f === 1 ? 1 : 0,
    g: pins.g === 1 ? 1 : 0,
    dp: pins.dp === 1 ? 1 : 0,
  };
}

export function readSevenSegLitCount(pins: SevenSegPinVector): number {
  return pins.a + pins.b + pins.c + pins.d + pins.e + pins.f + pins.g + pins.dp;
}

export interface DisplayNodeLike {
  readonly children?: readonly DisplayNodeLike[];
  readonly text?: string;
  readonly tint?: number;
  readonly alpha?: number;
  readonly visible?: boolean;
  readonly blendMode?: string;
  readonly x?: number;
  readonly y?: number;
}

export function createFakePixiApp(
  viewportWidth = 1000,
  viewportHeight = 700,
): {
  readonly app: PixiApplicationLike;
  readonly stage: DisplayNodeLike;
} {
  const stageChildren: DisplayNodeLike[] = [];
  const stageObj = {
    children: stageChildren,
    addChild: (...items: DisplayNodeLike[]) => {
      stageChildren.push(...items);
      return items[0];
    },
    removeChild: (...items: DisplayNodeLike[]) => {
      for (const item of items) {
        const idx = stageChildren.indexOf(item);
        if (idx >= 0) {
          stageChildren.splice(idx, 1);
        }
      }
      return items[0];
    },
  };
  const canvas = {
    style: {} as CSSStyleDeclaration,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      width: viewportWidth,
      height: viewportHeight,
      right: viewportWidth,
      bottom: viewportHeight,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }),
  } as unknown as HTMLCanvasElement;

  const app: PixiApplicationLike = {
    stage: stageObj as unknown as PixiApplicationLike['stage'],
    canvas,
    renderer: { resize: vi.fn() },
    init: vi.fn(async () => {}),
    render: vi.fn(),
    destroy: vi.fn(),
  };
  return { app, stage: stageObj };
}

export function createMockHost(width = 1000, height = 700): HTMLElement {
  return {
    clientWidth: width,
    clientHeight: height,
    appendChild: vi.fn(),
  } as unknown as HTMLElement;
}

export function walkDisplayTree(
  root: DisplayNodeLike,
  visit: (node: DisplayNodeLike) => void,
): void {
  visit(root);
  if (root.children !== undefined) {
    for (const child of root.children) {
      walkDisplayTree(child, visit);
    }
  }
}

export function collectDisplayTexts(root: DisplayNodeLike): string[] {
  const texts: string[] = [];
  walkDisplayTree(root, (node) => {
    if (typeof node.text === 'string') {
      texts.push(node.text);
    }
  });
  return texts;
}

export function getWorldLayers(stage: DisplayNodeLike): {
  readonly annotationBackLayer: DisplayNodeLike | undefined;
  readonly wireLayer: DisplayNodeLike | undefined;
  readonly junctionLayer: DisplayNodeLike | undefined;
  readonly componentLayer: DisplayNodeLike | undefined;
  readonly labelLayer: DisplayNodeLike | undefined;
  readonly overlayLayer: DisplayNodeLike | undefined;
} {
  const worldContainer = stage.children?.[1];
  const layers = worldContainer?.children ?? [];
  return {
    annotationBackLayer: layers[0],
    wireLayer: layers[1],
    junctionLayer: layers[2],
    componentLayer: layers[3],
    labelLayer: layers[4],
    overlayLayer: layers[5],
  };
}

export function buildRendererStateFromWorkspace(
  workspace: WorkspaceLogic,
  zoomPercent = workspace.preferences.zoomPercent,
): SchematicRendererState {
  return {
    components: workspace.activeProject.schematic.components,
    wires: workspace.activeProject.schematic.wires,
    customIcs: workspace.customIcRegistry,
    selectedComponentIds: workspace.selectedComponentIds,
    selectedWireIds: workspace.selectedWireIds,
    compileDiagnostics: workspace.compileDiagnostics,
    componentNodes: workspace.lastValidComponentNodes,
    wireNodes: workspace.lastValidWireNodes,
    junctionPoints: workspace.lastValidJunctionPoints,
    nodeStates: workspace.nodeStates,
    activeNodeCount: workspace.lastValidNetlist?.nodeCount ?? 0,
    heldButtons: workspace.heldButtons,
    getPendingSwitchLevel: workspace.getPendingSwitchLevel,
    getPendingByteInput: workspace.getPendingByteInput,
    readVramRegion: (id, out) => workspace.readVramRegion(id, out),
    toolMode: workspace.toolMode,
    armedTypeId: workspace.armedComponentTypeId,
    ghostRotation: workspace.ghostRotation,
    gridVisible: workspace.preferences.gridVisible,
    snapToGrid: workspace.preferences.snapToGrid,
    zoomPercent,
    readOnly: workspace.activePeekIc !== null,
  };
}

export function subscribeSampleRenderer(
  workspace: WorkspaceLogic,
  renderer: PixiSchematicRenderer,
): () => void {
  let hasSyncedOnce = false;
  let prevComponents = workspace.activeProject.schematic.components;
  let prevWires = workspace.activeProject.schematic.wires;
  let prevCustomIcs = workspace.activeProject.customIcs;
  let prevSelectedComps = workspace.selectedComponentIds;
  let prevSelectedWires = workspace.selectedWireIds;
  let prevDiagnostics = workspace.compileDiagnostics;
  let prevCompNodes = workspace.lastValidComponentNodes;
  let prevWireNodes = workspace.lastValidWireNodes;
  let prevJunctions = workspace.lastValidJunctionPoints;
  let prevToolMode = workspace.toolMode;
  let prevArmed = workspace.armedComponentTypeId;
  let prevGhostRot = workspace.ghostRotation;
  let prevGridVisible = workspace.preferences.gridVisible;
  let prevSnapToGrid = workspace.preferences.snapToGrid;
  let prevZoomPercent = workspace.preferences.zoomPercent;
  let prevReadOnly = workspace.activePeekIc !== null;

  return workspace.subscribe(() => {
    const nextComponents = workspace.activeProject.schematic.components;
    const nextWires = workspace.activeProject.schematic.wires;
    const nextCustomIcs = workspace.activeProject.customIcs;
    const nextSelectedComps = workspace.selectedComponentIds;
    const nextSelectedWires = workspace.selectedWireIds;
    const nextDiagnostics = workspace.compileDiagnostics;
    const nextCompNodes = workspace.lastValidComponentNodes;
    const nextWireNodes = workspace.lastValidWireNodes;
    const nextJunctions = workspace.lastValidJunctionPoints;
    const nextToolMode = workspace.toolMode;
    const nextArmed = workspace.armedComponentTypeId;
    const nextGhostRot = workspace.ghostRotation;
    const nextGridVisible = workspace.preferences.gridVisible;
    const nextSnapToGrid = workspace.preferences.snapToGrid;
    const nextZoomPercent = workspace.preferences.zoomPercent;
    const nextReadOnly = workspace.activePeekIc !== null;

    const changed =
      !hasSyncedOnce ||
      prevComponents !== nextComponents ||
      prevWires !== nextWires ||
      prevCustomIcs !== nextCustomIcs ||
      prevSelectedComps !== nextSelectedComps ||
      prevSelectedWires !== nextSelectedWires ||
      prevDiagnostics !== nextDiagnostics ||
      prevCompNodes !== nextCompNodes ||
      prevWireNodes !== nextWireNodes ||
      prevJunctions !== nextJunctions ||
      prevToolMode !== nextToolMode ||
      prevArmed !== nextArmed ||
      prevGhostRot !== nextGhostRot ||
      prevGridVisible !== nextGridVisible ||
      prevSnapToGrid !== nextSnapToGrid ||
      prevZoomPercent !== nextZoomPercent ||
      prevReadOnly !== nextReadOnly;

    if (!changed) {
      return;
    }

    hasSyncedOnce = true;
    prevComponents = nextComponents;
    prevWires = nextWires;
    prevCustomIcs = nextCustomIcs;
    prevSelectedComps = nextSelectedComps;
    prevSelectedWires = nextSelectedWires;
    prevDiagnostics = nextDiagnostics;
    prevCompNodes = nextCompNodes;
    prevWireNodes = nextWireNodes;
    prevJunctions = nextJunctions;
    prevToolMode = nextToolMode;
    prevArmed = nextArmed;
    prevGhostRot = nextGhostRot;
    prevGridVisible = nextGridVisible;
    prevSnapToGrid = nextSnapToGrid;
    prevZoomPercent = nextZoomPercent;
    prevReadOnly = nextReadOnly;

    renderer.syncState(buildRendererStateFromWorkspace(workspace));
  });
}

export async function createSampleRenderer(
  workspace: WorkspaceLogic,
  onZoomPercentChange: (zoomPercent: number) => void = (z) => workspace.setZoomPercent(z),
  viewportWidth = 1000,
  viewportHeight = 700,
): Promise<{
  readonly renderer: PixiSchematicRenderer;
  readonly stage: DisplayNodeLike;
}> {
  const { app, stage } = createFakePixiApp(viewportWidth, viewportHeight);
  const callbacks: SchematicRendererCallbacks = {
    onZoomPercentChange,
    onCursorGridPos: vi.fn(),
    onSelect: vi.fn(),
    onClearSelection: vi.fn(),
    onPlaceArmedComponent: vi.fn(),
    onCancelArmedPlacement: vi.fn(),
    onMoveComponentsRubberBand: vi.fn(),
    onCommitWireRoute: vi.fn(),
    onPressButton: vi.fn(),
    onReleaseButton: vi.fn(),
    onReleaseAllButtons: vi.fn(),
    onToggleSwitch: vi.fn(),
  };
  const renderer = new PixiSchematicRenderer(callbacks, { createApplication: () => app });
  await renderer.init(createMockHost(viewportWidth, viewportHeight));
  return { renderer, stage };
}
