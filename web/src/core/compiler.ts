import { getComponentDescriptor, getComponentPinWorldPositions } from './catalog';
import {
  type ComponentId,
  ComponentIdAllocator,
  type GridX,
  type GridY,
  type NodeId,
  type WireId,
  asNodeId,
  isLogicLevel,
} from './ids';
import { cloneMemoryChunks, validateMemoryChunks } from './memory';
import type {
  FlattenedNetlist,
  MemoryChunkDto,
  NetlistComponent,
  NetlistPinBinding,
} from './netlist';
import { type CompiledJunctionPoint, computeJunctionPoints } from './routing';
import {
  type CustomComponentTypeId,
  type CustomIcRegistry,
  type PlacedComponent,
  type PortDescriptor,
  type SchematicDocument,
  type WireSegment,
  getMaxComponentId,
  isAnnotationTypeId,
  isBuiltinComponentTypeId,
  isCustomComponentTypeId,
  isPortMarkerTypeId,
  isTunnelTypeId,
} from './schematic';

export type CompilerDiagnosticCode =
  | 'UNKNOWN_COMPONENT_TYPE'
  | 'NON_ORTHOGONAL_WIRE'
  | 'MULTI_DRIVER_CONTENTION'
  | 'SUBCIRCUIT_CYCLE'
  | 'INVALID_PORT_NAME'
  | 'DUPLICATE_PORT_NAME'
  | 'EMPTY_IC_PORTS'
  | 'INPUT_PORT_DRIVEN_INTERNALLY'
  | 'INVALID_COMPONENT_PARAM'
  | 'DUPLICATE_COMPONENT_ID';

export interface CompilerDiagnostic {
  readonly code: CompilerDiagnosticCode;
  readonly message: string;
  readonly componentId?: ComponentId;
  readonly secondaryComponentId?: ComponentId;
  readonly wireId?: WireId;
  readonly nodeId?: NodeId;
  readonly cycle?: readonly CustomComponentTypeId[];
  /** Root-level wire IDs belonging to the contended net (`MULTI_DRIVER_CONTENTION`). Omit when empty. */
  readonly conflictedWireIds?: readonly WireId[];
}

export interface ExtractedPort {
  readonly componentId: ComponentId;
  readonly name: string;
  readonly direction: 'input' | 'output';
  readonly x: GridX;
  readonly y: GridY;
  readonly bitWidth: 1;
}

export interface ExtractPortsResult {
  readonly inputs: readonly PortDescriptor[];
  readonly outputs: readonly PortDescriptor[];
  readonly ports: readonly ExtractedPort[];
  readonly diagnostics: readonly CompilerDiagnostic[];
}

export interface CompileSuccess {
  readonly ok: true;
  readonly netlist: FlattenedNetlist;
  readonly componentNodes: ReadonlyMap<ComponentId, Readonly<Record<string, NodeId>>>;
  readonly wireNodes: ReadonlyMap<WireId, NodeId>;
  readonly junctionPoints: readonly CompiledJunctionPoint[];
  readonly ports: readonly ExtractedPort[];
  readonly primitiveCount: number;
}

export interface CompileFailure {
  readonly ok: false;
  readonly diagnostics: readonly CompilerDiagnostic[];
}

export type CompileResult = CompileSuccess | CompileFailure;

export interface CompileSchematicOptions {
  readonly netlistGeneration: number;
  readonly customIcs?: CustomIcRegistry;
  readonly allocator?: ComponentIdAllocator;
  readonly internedPaths?: Map<string, ComponentId>;
}

export interface PackageValidationResult {
  readonly ok: boolean;
  readonly inputs: readonly PortDescriptor[];
  readonly outputs: readonly PortDescriptor[];
  readonly ports: readonly ExtractedPort[];
  readonly diagnostics: readonly CompilerDiagnostic[];
}

class UnionFind {
  private readonly parent: number[] = [];
  private readonly rank: number[] = [];

  makeSet(): number {
    const id = this.parent.length;
    this.parent.push(id);
    this.rank.push(0);
    return id;
  }

  find(x: number): number {
    let curr = x;
    while (true) {
      const p = this.parent[curr];
      if (p === undefined || p === curr) {
        break;
      }
      const gp = this.parent[p];
      if (gp !== undefined) {
        this.parent[curr] = gp;
      }
      curr = p;
    }
    return curr;
  }

  union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) {
      return;
    }
    const rankA = this.rank[ra] ?? 0;
    const rankB = this.rank[rb] ?? 0;
    if (rankA < rankB) {
      this.parent[ra] = rb;
    } else if (rankA > rankB) {
      this.parent[rb] = ra;
    } else {
      this.parent[rb] = ra;
      this.rank[ra] = rankA + 1;
    }
  }
}

function isPointOnOrthogonalSegment(px: number, py: number, seg: WireSegment): boolean {
  const minX = Math.min(seg.x1, seg.x2);
  const maxX = Math.max(seg.x1, seg.x2);
  const minY = Math.min(seg.y1, seg.y2);
  const maxY = Math.max(seg.y1, seg.y2);
  return px >= minX && px <= maxX && py >= minY && py <= maxY;
}

interface MergedAxisInterval {
  readonly min: number;
  readonly max: number;
  readonly token: number;
}

function buildMergedAxisBuckets(
  rawBuckets: ReadonlyMap<
    number,
    { readonly min: number; readonly max: number; readonly token: number }[]
  >,
  uf: UnionFind,
): Map<number, readonly MergedAxisInterval[]> {
  const merged = new Map<number, readonly MergedAxisInterval[]>();
  for (const [axisCoord, list] of rawBuckets.entries()) {
    list.sort((a, b) => a.min - b.min || a.max - b.max);
    const first = list[0];
    if (first === undefined) continue;
    const intervals: MergedAxisInterval[] = [];
    let curMin = first.min;
    let curMax = first.max;
    const curToken = first.token;
    let activeToken = curToken;

    for (let i = 1; i < list.length; i++) {
      const item = list[i];
      if (item === undefined) continue;
      if (item.min <= curMax) {
        uf.union(activeToken, item.token);
        if (item.max > curMax) {
          curMax = item.max;
        }
      } else {
        intervals.push({ min: curMin, max: curMax, token: activeToken });
        curMin = item.min;
        curMax = item.max;
        activeToken = item.token;
      }
    }
    intervals.push({ min: curMin, max: curMax, token: activeToken });
    merged.set(axisCoord, intervals);
  }
  return merged;
}

function findMergedIntervalToken(
  intervals: readonly MergedAxisInterval[] | undefined,
  coord: number,
): number | undefined {
  if (intervals === undefined || intervals.length === 0) {
    return undefined;
  }
  let lo = 0;
  let hi = intervals.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const iv = intervals[mid];
    if (iv === undefined) break;
    if (coord < iv.min) {
      hi = mid - 1;
    } else if (coord > iv.max) {
      lo = mid + 1;
    } else {
      return iv.token;
    }
  }
  return undefined;
}

/**
 * Two orthogonal segments connect when an endpoint of either segment lies on the other segment
 * (covers L-corners, T-junctions, 4-way endpoints, and collinear overlaps without short-circuiting
 * unbroken perpendicular crossovers).
 */
function orthogonalSegmentsConnect(a: WireSegment, b: WireSegment): boolean {
  return (
    isPointOnOrthogonalSegment(a.x1, a.y1, b) ||
    isPointOnOrthogonalSegment(a.x2, a.y2, b) ||
    isPointOnOrthogonalSegment(b.x1, b.y1, a) ||
    isPointOnOrthogonalSegment(b.x2, b.y2, a)
  );
}

export function extractSortedPorts(schematic: SchematicDocument): ExtractPortsResult {
  const portComponents = schematic.components
    .filter((comp) => isPortMarkerTypeId(comp.typeId))
    .slice()
    .sort((a, b) => a.y - b.y || a.x - b.x || a.id - b.id);

  const inputs: PortDescriptor[] = [];
  const outputs: PortDescriptor[] = [];
  const ports: ExtractedPort[] = [];
  const diagnostics: CompilerDiagnostic[] = [];
  const seenNames = new Map<string, ComponentId>();

  for (const comp of portComponents) {
    const trimmed = comp.label.trim();
    const direction: 'input' | 'output' = comp.typeId === 'port_input' ? 'input' : 'output';

    if (trimmed.length === 0) {
      diagnostics.push({
        code: 'INVALID_PORT_NAME',
        message: `Subcircuit ${direction} port #${comp.id} requires a non-empty label.`,
        componentId: comp.id,
      });
    } else {
      const existingId = seenNames.get(trimmed);
      if (existingId !== undefined) {
        diagnostics.push({
          code: 'DUPLICATE_PORT_NAME',
          message: `Duplicate subcircuit port name "${trimmed}" on components #${existingId} and #${comp.id}.`,
          componentId: comp.id,
          secondaryComponentId: existingId,
        });
      } else {
        seenNames.set(trimmed, comp.id);
      }
    }

    const portDesc: PortDescriptor = {
      name: trimmed,
      direction,
      x: comp.x,
      y: comp.y,
      bitWidth: 1,
    };
    if (direction === 'input') {
      inputs.push(portDesc);
    } else {
      outputs.push(portDesc);
    }

    ports.push({
      componentId: comp.id,
      name: trimmed,
      direction,
      x: comp.x,
      y: comp.y,
      bitWidth: 1,
    });
  }

  return { inputs, outputs, ports, diagnostics };
}

function collectReferencedCustomTypes(schematic: SchematicDocument): CustomComponentTypeId[] {
  const refs: CustomComponentTypeId[] = [];
  const seen = new Set<CustomComponentTypeId>();
  for (const comp of schematic.components) {
    if (isCustomComponentTypeId(comp.typeId) && !seen.has(comp.typeId)) {
      seen.add(comp.typeId);
      refs.push(comp.typeId);
    }
  }
  return refs;
}

export function detectCustomIcCycle(
  customIcs?: CustomIcRegistry,
  rootSchematic?: SchematicDocument,
  rootTypeId?: CustomComponentTypeId,
): readonly CustomComponentTypeId[] | null {
  const adj = new Map<CustomComponentTypeId, readonly CustomComponentTypeId[]>();
  if (customIcs !== undefined) {
    for (const [typeId, def] of customIcs.entries()) {
      adj.set(typeId, collectReferencedCustomTypes(def.schematic));
    }
  }
  if (rootSchematic !== undefined && rootTypeId !== undefined) {
    adj.set(rootTypeId, collectReferencedCustomTypes(rootSchematic));
  }

  const color = new Map<CustomComponentTypeId, 0 | 1 | 2>();
  const stack: CustomComponentTypeId[] = [];

  const dfs = (node: CustomComponentTypeId): readonly CustomComponentTypeId[] | null => {
    color.set(node, 1);
    stack.push(node);

    const neighbors = adj.get(node) ?? [];
    for (const next of neighbors) {
      const state = color.get(next) ?? 0;
      if (state === 1) {
        const cycleStart = stack.indexOf(next);
        return cycleStart >= 0 ? [...stack.slice(cycleStart), next] : [next, next];
      }
      if (state === 0) {
        const found = dfs(next);
        if (found !== null) {
          return found;
        }
      }
    }

    stack.pop();
    color.set(node, 2);
    return null;
  };

  if (rootSchematic !== undefined && rootTypeId === undefined) {
    for (const ref of collectReferencedCustomTypes(rootSchematic)) {
      if ((color.get(ref) ?? 0) === 0) {
        const cycle = dfs(ref);
        if (cycle !== null) {
          return cycle;
        }
      }
    }
  }

  for (const node of adj.keys()) {
    if ((color.get(node) ?? 0) === 0) {
      const cycle = dfs(node);
      if (cycle !== null) {
        return cycle;
      }
    }
  }

  return null;
}

interface PendingPinToken {
  readonly name: string;
  readonly direction: 'input' | 'output';
  readonly token: number;
}

interface PendingPrimitive {
  readonly id: ComponentId;
  readonly sourceComp: PlacedComponent;
  readonly inputTokens: readonly number[];
  readonly outputTokens: readonly number[];
}

export function compileSchematic(
  schematic: SchematicDocument,
  options: CompileSchematicOptions,
): CompileResult {
  const { netlistGeneration } = options;
  if (
    !Number.isInteger(netlistGeneration) ||
    netlistGeneration < 1 ||
    netlistGeneration > 0xffff_ffff
  ) {
    throw new RangeError(
      `Invalid netlistGeneration: ${String(netlistGeneration)} (expected uint32 >= 1)`,
    );
  }

  const customIcs = options.customIcs;
  const allocator = options.allocator ?? new ComponentIdAllocator();
  if (options.allocator === undefined) {
    const maxId = getMaxComponentId(schematic, customIcs?.values());
    if (maxId !== null) {
      allocator.advancePast(maxId);
    }
  }
  const internedPaths = options.internedPaths ?? new Map<string, ComponentId>();

  const cycle = detectCustomIcCycle(customIcs, schematic);
  if (cycle !== null) {
    return {
      ok: false,
      diagnostics: [
        {
          code: 'SUBCIRCUIT_CYCLE',
          message: `Circular custom IC dependency detected: ${cycle.join(' -> ')}`,
          cycle,
        },
      ],
    };
  }

  const uf = new UnionFind();
  const diagnostics: CompilerDiagnostic[] = [];
  const pendingPrimitives: PendingPrimitive[] = [];
  const topLevelPinTokens = new Map<ComponentId, readonly PendingPinToken[]>();
  const topLevelWireTokens = new Map<WireId, number>();
  const rootPorts = extractSortedPorts(schematic).ports;

  const compileScope = (
    scopeSchematic: SchematicDocument,
    parentPathIds: readonly ComponentId[],
    callerPinBindings: Readonly<{
      inputs: readonly number[];
      outputs: readonly number[];
    }> | null,
  ): void => {
    const wireTokens: { readonly wire: WireSegment; readonly token: number }[] = [];
    const rawHorizByY = new Map<
      number,
      { readonly min: number; readonly max: number; readonly token: number }[]
    >();
    const rawVertByX = new Map<
      number,
      { readonly min: number; readonly max: number; readonly token: number }[]
    >();
    const nonOrthogonalFallback: { readonly wire: WireSegment; readonly token: number }[] = [];

    for (const wire of scopeSchematic.wires) {
      if (wire.x1 !== wire.x2 && wire.y1 !== wire.y2) {
        diagnostics.push({
          code: 'NON_ORTHOGONAL_WIRE',
          message: `Wire "${wire.id}" is non-orthogonal (${wire.x1},${wire.y1}) -> (${wire.x2},${wire.y2}).`,
          wireId: wire.id,
        });
        continue;
      }
      const token = uf.makeSet();
      const wt = { wire, token };
      wireTokens.push(wt);
      if (parentPathIds.length === 0) {
        topLevelWireTokens.set(wire.id, token);
      }

      if (wire.y1 === wire.y2) {
        const minX = wire.x1 < wire.x2 ? wire.x1 : wire.x2;
        const maxX = wire.x1 > wire.x2 ? wire.x1 : wire.x2;
        let bucket = rawHorizByY.get(wire.y1);
        if (bucket === undefined) {
          bucket = [];
          rawHorizByY.set(wire.y1, bucket);
        }
        bucket.push({ min: minX, max: maxX, token });
      } else if (wire.x1 === wire.x2) {
        const minY = wire.y1 < wire.y2 ? wire.y1 : wire.y2;
        const maxY = wire.y1 > wire.y2 ? wire.y1 : wire.y2;
        let bucket = rawVertByX.get(wire.x1);
        if (bucket === undefined) {
          bucket = [];
          rawVertByX.set(wire.x1, bucket);
        }
        bucket.push({ min: minY, max: maxY, token });
      } else {
        nonOrthogonalFallback.push(wt);
      }
    }

    const horizByY = buildMergedAxisBuckets(rawHorizByY, uf);
    const vertByX = buildMergedAxisBuckets(rawVertByX, uf);

    for (const wt of wireTokens) {
      const w = wt.wire;
      if (w.y1 === w.y2) {
        const t1 = findMergedIntervalToken(vertByX.get(w.x1), w.y1);
        if (t1 !== undefined) {
          uf.union(wt.token, t1);
        }
        if (w.x2 !== w.x1) {
          const t2 = findMergedIntervalToken(vertByX.get(w.x2), w.y1);
          if (t2 !== undefined) {
            uf.union(wt.token, t2);
          }
        }
      } else if (w.x1 === w.x2) {
        const t1 = findMergedIntervalToken(horizByY.get(w.y1), w.x1);
        if (t1 !== undefined) {
          uf.union(wt.token, t1);
        }
        const t2 = findMergedIntervalToken(horizByY.get(w.y2), w.x1);
        if (t2 !== undefined) {
          uf.union(wt.token, t2);
        }
      }
    }

    if (nonOrthogonalFallback.length > 0) {
      for (const a of nonOrthogonalFallback) {
        for (const b of wireTokens) {
          if (a.token !== b.token && orthogonalSegmentsConnect(a.wire, b.wire)) {
            uf.union(a.token, b.token);
          }
        }
      }
    }

    const pinCoordLookup = new Map<string, number>();
    const internalInputPortTokens = new Map<ComponentId, number>();
    const internalOutputPortTokens = new Map<ComponentId, number>();
    const tunnelTokensByLabel = new Map<string, number>();
    const seenScopeIds = new Set<ComponentId>();

    for (const comp of scopeSchematic.components) {
      if (seenScopeIds.has(comp.id)) {
        diagnostics.push({
          code: 'DUPLICATE_COMPONENT_ID',
          message: `Duplicate ComponentId #${comp.id} in schematic.`,
          componentId: comp.id,
        });
        continue;
      }
      seenScopeIds.add(comp.id);

      if (getComponentDescriptor(comp.typeId, customIcs) === undefined) {
        diagnostics.push({
          code: 'UNKNOWN_COMPONENT_TYPE',
          message: `Unknown component type "${comp.typeId}" for component #${comp.id}.`,
          componentId: comp.id,
        });
        continue;
      }
      if (isAnnotationTypeId(comp.typeId)) {
        continue;
      }
      const pins = getComponentPinWorldPositions(comp, customIcs);
      const isolatedSet =
        comp.isolatedPins !== undefined && comp.isolatedPins.length > 0
          ? new Set(comp.isolatedPins)
          : null;

      const compInputTokens: number[] = [];
      const compOutputTokens: number[] = [];
      const compAllPins: PendingPinToken[] = [];

      for (const pin of pins) {
        const token = uf.makeSet();
        if (isolatedSet === null || !isolatedSet.has(pin.name)) {
          const coordKey = `${pin.x},${pin.y}`;
          const existingPinToken = pinCoordLookup.get(coordKey);
          if (existingPinToken !== undefined) {
            uf.union(token, existingPinToken);
          } else {
            pinCoordLookup.set(coordKey, token);
          }

          const hTok = findMergedIntervalToken(horizByY.get(pin.y), pin.x);
          if (hTok !== undefined) {
            uf.union(token, hTok);
          }
          const vTok = findMergedIntervalToken(vertByX.get(pin.x), pin.y);
          if (vTok !== undefined) {
            uf.union(token, vTok);
          }
          if (nonOrthogonalFallback.length > 0) {
            for (const wt of nonOrthogonalFallback) {
              if (isPointOnOrthogonalSegment(pin.x, pin.y, wt.wire)) {
                uf.union(token, wt.token);
              }
            }
          }
        }

        if (pin.direction === 'input') {
          compInputTokens.push(token);
        } else {
          compOutputTokens.push(token);
        }
        compAllPins.push({ name: pin.name, direction: pin.direction, token });
      }

      if (parentPathIds.length === 0) {
        topLevelPinTokens.set(comp.id, compAllPins);
      }

      if (isPortMarkerTypeId(comp.typeId)) {
        if (comp.typeId === 'port_input') {
          const outTok = compOutputTokens[0];
          if (outTok !== undefined) {
            internalInputPortTokens.set(comp.id, outTok);
          }
        } else {
          const inTok = compInputTokens[0];
          if (inTok !== undefined) {
            internalOutputPortTokens.set(comp.id, inTok);
          }
        }
        continue;
      }

      if (isTunnelTypeId(comp.typeId)) {
        const key = comp.label.trim();
        const ioTok = compInputTokens[0];
        if (key.length > 0 && ioTok !== undefined) {
          const existingTok = tunnelTokensByLabel.get(key);
          if (existingTok !== undefined) {
            uf.union(ioTok, existingTok);
          } else {
            tunnelTokensByLabel.set(key, ioTok);
          }
        }
        continue;
      }

      if (isBuiltinComponentTypeId(comp.typeId)) {
        let emittedId: ComponentId;
        if (parentPathIds.length === 0) {
          emittedId = comp.id;
        } else {
          const pathKey = `${parentPathIds.join('\x1f')}\x1f${comp.id}`;
          const existing = internedPaths.get(pathKey);
          if (existing !== undefined) {
            emittedId = existing;
          } else {
            emittedId = allocator.allocate();
            internedPaths.set(pathKey, emittedId);
          }
        }
        pendingPrimitives.push({
          id: emittedId,
          sourceComp: comp,
          inputTokens: compInputTokens,
          outputTokens: compOutputTokens,
        });
        continue;
      }

      if (isCustomComponentTypeId(comp.typeId)) {
        const subDef = customIcs?.get(comp.typeId);
        if (subDef === undefined) {
          diagnostics.push({
            code: 'UNKNOWN_COMPONENT_TYPE',
            message: `Missing custom IC definition "${comp.typeId}" for component #${comp.id}.`,
            componentId: comp.id,
          });
          continue;
        }
        compileScope(subDef.schematic, [...parentPathIds, comp.id], {
          inputs: compInputTokens,
          outputs: compOutputTokens,
        });
      }
    }

    if (callerPinBindings !== null) {
      const sortedPorts = extractSortedPorts(scopeSchematic).ports;
      const inPorts = sortedPorts.filter((p) => p.direction === 'input');
      const outPorts = sortedPorts.filter((p) => p.direction === 'output');

      for (let i = 0; i < callerPinBindings.inputs.length; i++) {
        const callerTok = callerPinBindings.inputs[i];
        const port = inPorts[i];
        if (callerTok !== undefined && port !== undefined) {
          const internalTok = internalInputPortTokens.get(port.componentId);
          if (internalTok !== undefined) {
            uf.union(callerTok, internalTok);
          }
        }
      }

      for (let i = 0; i < callerPinBindings.outputs.length; i++) {
        const callerTok = callerPinBindings.outputs[i];
        const port = outPorts[i];
        if (callerTok !== undefined && port !== undefined) {
          const internalTok = internalOutputPortTokens.get(port.componentId);
          if (internalTok !== undefined) {
            uf.union(callerTok, internalTok);
          }
        }
      }
    }
  };

  compileScope(schematic, [], null);

  if (diagnostics.length > 0) {
    return { ok: false, diagnostics };
  }

  // Assign dense NodeIds 0 .. nodeCount - 1 deterministically
  const rootToNodeId = new Map<number, NodeId>();
  const resolveNodeId = (token: number): NodeId => {
    const root = uf.find(token);
    const existing = rootToNodeId.get(root);
    if (existing !== undefined) {
      return existing;
    }
    const next = asNodeId(rootToNodeId.size);
    rootToNodeId.set(root, next);
    return next;
  };

  // Pre-seed root ordering from top-level pins and primitives so NodeIds are deterministic
  for (const prim of pendingPrimitives) {
    for (const tok of prim.inputTokens) resolveNodeId(tok);
    for (const tok of prim.outputTokens) resolveNodeId(tok);
  }
  for (const pinList of topLevelPinTokens.values()) {
    for (const pin of pinList) resolveNodeId(pin.token);
  }

  const wireNodes = new Map<WireId, NodeId>();
  for (const [wireId, token] of topLevelWireTokens.entries()) {
    wireNodes.set(wireId, resolveNodeId(token));
  }

  const componentNodes = new Map<ComponentId, Readonly<Record<string, NodeId>>>();
  for (const [compId, pinList] of topLevelPinTokens.entries()) {
    const record: Record<string, NodeId> = {};
    for (const pin of pinList) {
      record[pin.name] = resolveNodeId(pin.token);
    }
    componentNodes.set(compId, record);
  }

  const emittedComponents: NetlistComponent[] = [];
  const driverByNode = new Map<NodeId, ComponentId>();
  const emittedIds = new Set<ComponentId>();
  let wiresByNode: Map<NodeId, WireId[]> | null = null;

  const getConflictedWires = (nodeId: NodeId): readonly WireId[] | undefined => {
    if (wiresByNode === null) {
      wiresByNode = new Map<NodeId, WireId[]>();
      for (const [wireId, nid] of wireNodes.entries()) {
        let list = wiresByNode.get(nid);
        if (list === undefined) {
          list = [];
          wiresByNode.set(nid, list);
        }
        list.push(wireId);
      }
    }
    return wiresByNode.get(nodeId);
  };

  const toPinBinding = (tok: number): NetlistPinBinding => ({
    bitWidth: 1,
    nodes: [resolveNodeId(tok)],
  });

  for (const prim of pendingPrimitives) {
    if (emittedIds.has(prim.id)) {
      diagnostics.push({
        code: 'DUPLICATE_COMPONENT_ID',
        message: `Duplicate emitted ComponentId #${prim.id}.`,
        componentId: prim.id,
      });
      continue;
    }
    emittedIds.add(prim.id);
    const inputs = prim.inputTokens.map(toPinBinding);
    const outputs = prim.outputTokens.map(toPinBinding);

    for (const outPin of outputs) {
      const outNode = outPin.nodes[0];
      if (outNode === undefined) continue;
      const firstDriver = driverByNode.get(outNode);
      if (firstDriver !== undefined) {
        const conflicted = getConflictedWires(outNode);
        diagnostics.push({
          code: 'MULTI_DRIVER_CONTENTION',
          message: `Node ${outNode} is driven by multiple outputs (components #${firstDriver} and #${prim.id}).`,
          componentId: firstDriver,
          secondaryComponentId: prim.id,
          nodeId: outNode,
          ...(conflicted !== undefined && conflicted.length > 0
            ? { conflictedWireIds: conflicted }
            : {}),
        });
      } else {
        driverByNode.set(outNode, prim.id);
      }
    }

    const typeId = prim.sourceComp.typeId;
    if (!isBuiltinComponentTypeId(typeId)) {
      continue;
    }

    if (typeId === 'io_switch') {
      const rawDefault = prim.sourceComp.params.defaultState ?? 0;
      if (!isLogicLevel(rawDefault)) {
        diagnostics.push({
          code: 'INVALID_COMPONENT_PARAM',
          message: `io_switch #${prim.id} has invalid defaultState: ${String(rawDefault)}.`,
          componentId: prim.id,
        });
        continue;
      }
      emittedComponents.push({
        id: prim.id,
        typeId: 'io_switch',
        inputs,
        outputs,
        params: { defaultState: rawDefault },
      });
    } else if (typeId === 'io_clock') {
      const rawHalf = prim.sourceComp.params.halfPeriodTicks ?? 10;
      if (!Number.isSafeInteger(rawHalf) || rawHalf < 1) {
        diagnostics.push({
          code: 'INVALID_COMPONENT_PARAM',
          message: `io_clock #${prim.id} requires integer halfPeriodTicks >= 1, got ${String(rawHalf)}.`,
          componentId: prim.id,
        });
        continue;
      }
      emittedComponents.push({
        id: prim.id,
        typeId: 'io_clock',
        inputs,
        outputs,
        params: { halfPeriodTicks: rawHalf },
      });
    } else if (typeId === 'io_input_8' || typeId === 'io_ascii_input') {
      const rawValue = prim.sourceComp.params.value;
      if (
        rawValue !== undefined &&
        (typeof rawValue !== 'number' ||
          !Number.isSafeInteger(rawValue) ||
          rawValue < 0 ||
          rawValue > 255)
      ) {
        diagnostics.push({
          code: 'INVALID_COMPONENT_PARAM',
          message: `${typeId} #${prim.id} requires integer value in 0..255, got ${String(rawValue)}.`,
          componentId: prim.id,
        });
        continue;
      }
      emittedComponents.push({
        id: prim.id,
        typeId,
        inputs,
        outputs,
        params: rawValue === undefined ? {} : { value: rawValue === 0 ? 0 : rawValue },
      });
    } else if (typeId === 'mem_rw_64k') {
      const rawReadOnly = prim.sourceComp.params.readOnly;
      if (rawReadOnly !== undefined && typeof rawReadOnly !== 'boolean') {
        diagnostics.push({
          code: 'INVALID_COMPONENT_PARAM',
          message: `mem_rw_64k #${prim.id} requires boolean readOnly, got ${String(rawReadOnly)}.`,
          componentId: prim.id,
        });
        continue;
      }
      const rawChunks = prim.sourceComp.params.initialChunks;
      if (rawChunks !== undefined) {
        try {
          validateMemoryChunks(rawChunks, { requireOrdered: true });
        } catch (err) {
          diagnostics.push({
            code: 'INVALID_COMPONENT_PARAM',
            message: `mem_rw_64k #${prim.id} has invalid initialChunks: ${
              err instanceof Error ? err.message : String(err)
            }`,
            componentId: prim.id,
          });
          continue;
        }
      }
      const wireParams: {
        readOnly?: boolean;
        initialChunks?: readonly MemoryChunkDto[];
      } = {};
      if (rawReadOnly !== undefined) {
        wireParams.readOnly = rawReadOnly;
      }
      if (rawChunks !== undefined && rawChunks.length > 0) {
        wireParams.initialChunks = cloneMemoryChunks(rawChunks);
      }
      emittedComponents.push({
        id: prim.id,
        typeId: 'mem_rw_64k',
        inputs,
        outputs,
        params: wireParams,
      });
    } else {
      switch (typeId) {
        case 'gate_not':
        case 'gate_and':
        case 'gate_nand':
        case 'gate_or':
        case 'gate_nor':
        case 'gate_xor':
        case 'gate_and_4':
        case 'gate_and_8':
        case 'gate_nor_4':
        case 'gate_nor_8':
        case 'gate_xnor':
        case 'mux_2to1_1':
        case 'mux_2to1_4':
        case 'mux_2to1_8':
        case 'mux_4to1_1':
        case 'mux_4to1_4':
        case 'mux_4to1_8':
        case 'mux_8to1_1':
        case 'dec_2to4':
        case 'dec_3to8':
          emittedComponents.push({
            id: prim.id,
            typeId,
            inputs,
            outputs,
            params: {},
          });
          break;
        case 'ff_d':
        case 'ff_sr':
        case 'ff_jk':
        case 'ff_t':
        case 'seq_latch_8':
        case 'seq_counter_8':
        case 'seq_roll_latch_8':
        case 'seq_reg_8':
        case 'seq_reg_4':
        case 'seq_pc_8':
        case 'seq_regfile_4x8':
        case 'seq_ring_4':
        case 'arith_adder_8':
        case 'arith_alu_8':
        case 'io_button':
        case 'io_const_1':
        case 'io_led':
        case 'io_7seg':
        case 'io_color_led':
        case 'io_scope_8':
        case 'io_ascii_display':
        case 'io_dot_matrix_16':
          emittedComponents.push({
            id: prim.id,
            typeId,
            inputs,
            outputs,
            params: {},
          });
          break;
        default: {
          const _exhaustive: never = typeId;
          throw new Error(`Unhandled built-in component type: ${String(_exhaustive)}`);
        }
      }
    }
  }

  if (diagnostics.length > 0) {
    return { ok: false, diagnostics };
  }

  const junctionPoints = computeJunctionPoints(schematic.wires, wireNodes);

  return {
    ok: true,
    netlist: {
      schemaVersion: 1,
      netlistGeneration,
      nodeCount: rootToNodeId.size,
      components: emittedComponents,
    },
    componentNodes,
    wireNodes,
    junctionPoints,
    ports: rootPorts,
    primitiveCount: emittedComponents.length,
  };
}

export function validateCustomIcForPackaging(
  schematic: SchematicDocument,
  targetTypeId: CustomComponentTypeId,
  customIcs?: CustomIcRegistry,
  _allocator?: ComponentIdAllocator,
): PackageValidationResult {
  const extracted = extractSortedPorts(schematic);
  const diagnostics: CompilerDiagnostic[] = [...extracted.diagnostics];

  if (extracted.inputs.length === 0 && extracted.outputs.length === 0) {
    diagnostics.push({
      code: 'EMPTY_IC_PORTS',
      message: 'Custom IC requires at least one Input or Output port marker.',
    });
  }

  const cycle = detectCustomIcCycle(customIcs, schematic, targetTypeId);
  if (cycle !== null) {
    diagnostics.push({
      code: 'SUBCIRCUIT_CYCLE',
      message: `Saving "${targetTypeId}" would create a circular subcircuit dependency: ${cycle.join(' -> ')}`,
      cycle,
    });
  }

  const compileCheck = compileSchematic(schematic, {
    netlistGeneration: 1,
    ...(customIcs !== undefined ? { customIcs } : {}),
  });

  if (!compileCheck.ok) {
    for (const d of compileCheck.diagnostics) {
      if (d.code !== 'SUBCIRCUIT_CYCLE' || cycle === null) {
        diagnostics.push(d);
      }
    }
  } else {
    const drivenNodes = new Set<NodeId>();
    for (const comp of compileCheck.netlist.components) {
      for (const outPin of comp.outputs) {
        for (const nodeId of outPin.nodes) {
          drivenNodes.add(nodeId);
        }
      }
    }

    const inputPortNodes = new Map<NodeId, ComponentId>();
    for (const port of extracted.ports) {
      if (port.direction !== 'input') continue;
      const nodeMap = compileCheck.componentNodes.get(port.componentId);
      const outNode = nodeMap?.out;
      if (outNode === undefined) continue;

      if (drivenNodes.has(outNode)) {
        diagnostics.push({
          code: 'INPUT_PORT_DRIVEN_INTERNALLY',
          message: `Input port "${port.name}" (#${port.componentId}) cannot connect to a net already driven by an internal output.`,
          componentId: port.componentId,
          nodeId: outNode,
        });
      } else {
        const otherInputPort = inputPortNodes.get(outNode);
        if (otherInputPort !== undefined) {
          diagnostics.push({
            code: 'INPUT_PORT_DRIVEN_INTERNALLY',
            message: `Input ports #${otherInputPort} and #${port.componentId} share the same internal net (${outNode}).`,
            componentId: port.componentId,
            secondaryComponentId: otherInputPort,
            nodeId: outNode,
          });
        } else {
          inputPortNodes.set(outNode, port.componentId);
        }
      }
    }
  }

  return {
    ok: diagnostics.length === 0,
    inputs: extracted.inputs,
    outputs: extracted.outputs,
    ports: extracted.ports,
    diagnostics,
  };
}
