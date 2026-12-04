<script lang="ts">
import { getContext, onMount } from 'svelte';
import {
  type ComponentId,
  type ComponentTypeId,
  type CustomComponentTypeId,
  type NodeId,
  type WireId,
  getComponentDescriptor,
} from '../../core';
import { PixiSchematicRenderer, type SchematicRendererState } from '../../renderer';
import type { WorkspaceStore } from '../state/workspace.svelte';

const HUD_TOP_INSET_CONTEXT = Symbol.for('circuits:hud-top-inset');

interface Props {
  workspace: WorkspaceStore;
  hudTopInset?: number;
}

const { workspace, hudTopInset }: Props = $props();
const getContextHudTopInset = getContext<(() => number) | undefined>(HUD_TOP_INSET_CONTEXT);

function resolveHudTopInset(): number {
  return hudTopInset ?? getContextHudTopInset?.() ?? 16;
}

const EMPTY_COMP_NODES: ReadonlyMap<ComponentId, Readonly<Record<string, NodeId>>> = new Map();
const EMPTY_WIRE_NODES: ReadonlyMap<WireId, NodeId> = new Map();
const EMPTY_U8 = new Uint8Array(0);
const EMPTY_HELD = new Set<ComponentId>();
const NO_PENDING_SWITCH = (): undefined => undefined;
const NO_PENDING_BYTE = (): undefined => undefined;

let hostEl: HTMLDivElement | undefined = $state(undefined);
let rendererRef: PixiSchematicRenderer | null = null;
let syncIfChangedRef: (() => void) | null = null;

function buildRendererState(): SchematicRendererState {
  const resolvedHudTopInset = resolveHudTopInset();
  const peek = workspace.activePeekIc;
  if (peek !== null) {
    return {
      components: peek.schematic.components,
      wires: peek.schematic.wires,
      customIcs: workspace.customIcRegistry,
      selectedComponentIds: [],
      selectedWireIds: [],
      compileDiagnostics: [],
      componentNodes: EMPTY_COMP_NODES,
      wireNodes: EMPTY_WIRE_NODES,
      junctionPoints: workspace.activePeekJunctionPoints,
      nodeStates: EMPTY_U8,
      activeNodeCount: 0,
      heldButtons: EMPTY_HELD,
      getPendingSwitchLevel: NO_PENDING_SWITCH,
      getPendingByteInput: NO_PENDING_BYTE,
      toolMode: workspace.effectiveToolMode === 'pan' ? 'pan' : 'select',
      armedTypeId: null,
      ghostRotation: workspace.ghostRotation,
      gridVisible: workspace.preferences.gridVisible,
      snapToGrid: workspace.preferences.snapToGrid,
      zoomPercent: workspace.preferences.zoomPercent,
      pinnedEnabled: false,
      hudTopInset: resolvedHudTopInset,
      armedAsciiInputId: null,
      readOnly: true,
    };
  }

  return {
    components: workspace.project.schematic.components,
    wires: workspace.project.schematic.wires,
    customIcs: workspace.customIcRegistry,
    selectedComponentIds: workspace.selectedComponentIds,
    selectedWireIds: workspace.selectedWireIds,
    compileDiagnostics: workspace.compileDiagnostics,
    componentNodes: workspace.lastValidComponentNodes,
    wireNodes: workspace.lastValidWireNodes,
    junctionPoints: workspace.lastValidJunctionPoints,
    nodeStates: workspace.nodeStates,
    activeNodeCount: workspace.telemetry.activeNodeCount,
    heldButtons: workspace.heldButtons,
    getPendingSwitchLevel: workspace.getPendingSwitchLevel,
    getPendingByteInput: workspace.getPendingByteInput,
    readVramRegion: (id, out) => workspace.readVramRegion(id, out),
    toolMode: workspace.effectiveToolMode,
    armedTypeId: workspace.armedComponentTypeId,
    armedAsciiInputId: workspace.armedAsciiInputId,
    ghostRotation: workspace.ghostRotation,
    gridVisible: workspace.preferences.gridVisible,
    snapToGrid: workspace.preferences.snapToGrid,
    zoomPercent: workspace.preferences.zoomPercent,
    pinnedEnabled: workspace.preferences.pinnedEnabled,
    hudTopInset: resolvedHudTopInset,
    readOnly: false,
  };
}

onMount(() => {
  if (!hostEl) return;

  const renderer = new PixiSchematicRenderer({
    onZoomPercentChange: (pct) => workspace.setZoomPercent(pct),
    onCursorGridPos: (pos) => {
      if (pos === null) {
        workspace.clearCursorGridPos();
      } else {
        workspace.setCursorGridPos(pos.x, pos.y);
      }
    },
    onSelect: (cIds, wIds) => workspace.selectComponents(cIds, wIds),
    onClearSelection: () => workspace.clearSelection(),
    onPlaceArmedComponent: (typeId, x, y, rotation) => {
      workspace.placeComponent(typeId, { x, y }, { rotation });
    },
    onCancelArmedPlacement: () => workspace.armPlacement(null),
    onMoveComponentsRubberBand: (ids, dx, dy) =>
      workspace.moveComponentsWithRubberBand(ids, dx, dy),
    onCommitWireRoute: (points) => workspace.commitWireRoute(points),
    onPressButton: (id) => workspace.pressButton(id),
    onReleaseButton: (id) => workspace.releaseButton(id),
    onReleaseAllButtons: () => workspace.releaseAllButtons(),
    onToggleSwitch: (id) => workspace.toggleSwitch(id),
    onStepByteInput: (id, delta) => workspace.stepByteInput(id, delta),
    onResizeAnnotationBox: (componentId, x, y, width, height) => {
      workspace.updateComponentProps(componentId, {
        x,
        y,
        params: { width, height },
      });
    },
    onOpenMemoryDetail: (componentId) => {
      if (workspace.activePeekIc !== null) return;
      workspace.openMemoryDetail(componentId);
    },
    onOpenNoteEditor: (componentId) => {
      workspace.openNoteEditor(componentId);
    },
    onToggleAsciiCapture: (componentId) => {
      workspace.toggleArmAsciiInput(componentId);
    },
  });
  rendererRef = renderer;

  let prevComponents = workspace.project.schematic.components;
  let prevWires = workspace.project.schematic.wires;
  let prevCustomIcs = workspace.project.customIcs;
  let prevSelectedComps = workspace.selectedComponentIds;
  let prevSelectedWires = workspace.selectedWireIds;
  let prevDiagnostics = workspace.compileDiagnostics;
  let prevCompNodes = workspace.lastValidComponentNodes;
  let prevWireNodes = workspace.lastValidWireNodes;
  let prevJunctions = workspace.lastValidJunctionPoints;
  let prevToolMode = workspace.effectiveToolMode;
  let prevArmed = workspace.armedComponentTypeId;
  let prevArmedAscii = workspace.armedAsciiInputId;
  let prevGhostRot = workspace.ghostRotation;
  let prevGridVisible = workspace.preferences.gridVisible;
  let prevSnapToGrid = workspace.preferences.snapToGrid;
  let prevZoomPercent = workspace.preferences.zoomPercent;
  let prevPinnedEnabled = workspace.preferences.pinnedEnabled;
  let prevHudTopInset = resolveHudTopInset();
  let prevPeekStack: readonly CustomComponentTypeId[] = workspace.peekIcStack;
  let hasSyncedOnce = false;

  const syncIfChanged = (): void => {
    const nextComponents = workspace.project.schematic.components;
    const nextWires = workspace.project.schematic.wires;
    const nextCustomIcs = workspace.project.customIcs;
    const nextSelectedComps = workspace.selectedComponentIds;
    const nextSelectedWires = workspace.selectedWireIds;
    const nextDiagnostics = workspace.compileDiagnostics;
    const nextCompNodes = workspace.lastValidComponentNodes;
    const nextWireNodes = workspace.lastValidWireNodes;
    const nextJunctions = workspace.lastValidJunctionPoints;
    const nextToolMode = workspace.effectiveToolMode;
    const nextArmed = workspace.armedComponentTypeId;
    const nextArmedAscii = workspace.armedAsciiInputId;
    const nextGhostRot = workspace.ghostRotation;
    const nextGridVisible = workspace.preferences.gridVisible;
    const nextSnapToGrid = workspace.preferences.snapToGrid;
    const nextZoomPercent = workspace.preferences.zoomPercent;
    const nextPinnedEnabled = workspace.preferences.pinnedEnabled;
    const nextHudTopInset = resolveHudTopInset();
    const nextPeekStack = workspace.peekIcStack;

    const peekChanged = hasSyncedOnce && prevPeekStack !== nextPeekStack;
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
      prevArmedAscii !== nextArmedAscii ||
      prevGhostRot !== nextGhostRot ||
      prevGridVisible !== nextGridVisible ||
      prevSnapToGrid !== nextSnapToGrid ||
      prevZoomPercent !== nextZoomPercent ||
      prevPinnedEnabled !== nextPinnedEnabled ||
      prevHudTopInset !== nextHudTopInset ||
      peekChanged;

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
    prevArmedAscii = nextArmedAscii;
    prevGhostRot = nextGhostRot;
    prevGridVisible = nextGridVisible;
    prevSnapToGrid = nextSnapToGrid;
    prevZoomPercent = nextZoomPercent;
    prevPinnedEnabled = nextPinnedEnabled;
    prevHudTopInset = nextHudTopInset;
    prevPeekStack = nextPeekStack;

    renderer.syncState(buildRendererState());
    if (peekChanged) {
      renderer.fitToView();
    }
  };

  syncIfChangedRef = syncIfChanged;
  syncIfChanged();

  const unsubscribe = workspace.logic.subscribe(() => {
    syncIfChanged();
  });

  const unregisterFit = workspace.registerFitHandler(() => {
    renderer.fitToView();
  });

  const unregisterFrame = workspace.registerFrameHook(() => {
    if (workspace.activePeekIc !== null) {
      return;
    }
    renderer.updateLiveSignals({
      nodeStates: workspace.nodeStates,
      activeNodeCount: workspace.telemetry.activeNodeCount,
      heldButtons: workspace.heldButtons,
      getPendingSwitchLevel: workspace.getPendingSwitchLevel,
      getPendingByteInput: workspace.getPendingByteInput,
      readVramRegion: (id, out) => workspace.readVramRegion(id, out),
    });
  });

  let resizeObserver: ResizeObserver | null = null;
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        renderer.resize(entry.contentRect.width, entry.contentRect.height);
      }
    });
    resizeObserver.observe(hostEl);
  }

  void renderer.init(hostEl).catch((err: unknown) => {
    console.error('Failed to initialize PixiSchematicRenderer:', err);
  });

  return () => {
    syncIfChangedRef = null;
    resizeObserver?.disconnect();
    unsubscribe();
    unregisterFrame();
    unregisterFit();
    rendererRef = null;
    renderer.destroy();
  };
});

$effect(() => {
  void resolveHudTopInset();
  syncIfChangedRef?.();
});

function handleDragOver(event: DragEvent): void {
  if (workspace.activePeekIc !== null) return;
  event.preventDefault();
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = 'copy';
  }
}

function handleDrop(event: DragEvent): void {
  event.preventDefault();
  if (workspace.activePeekIc !== null || rendererRef === null) return;
  const rawTypeId =
    event.dataTransfer?.getData('application/x-circuits-typeid') ||
    event.dataTransfer?.getData('text/plain') ||
    '';
  if (rawTypeId.length === 0) return;

  const typeId = rawTypeId as ComponentTypeId;
  const desc = getComponentDescriptor(typeId, workspace.customIcRegistry);
  if (!desc) return;

  const coords = rendererRef.screenToGrid(event.clientX, event.clientY);
  if (coords === null) return;
  workspace.placeComponent(typeId, coords);
}
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  bind:this={hostEl}
  class="pixi-canvas-host"
  ondragover={handleDragOver}
  ondrop={handleDrop}
></div>

<style>
  .pixi-canvas-host {
    width: 100%;
    height: 100%;
    position: relative;
    overflow: hidden;
  }
</style>
