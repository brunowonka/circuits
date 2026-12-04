import { describe, expect, it } from 'vitest';
import {
  compileSchematic,
  detectCustomIcCycle,
  extractSortedPorts,
  validateCustomIcForPackaging,
} from './compiler';
import {
  ComponentIdAllocator,
  MAX_SAFE_COMPONENT_ID,
  asComponentId,
  asGridX,
  asGridY,
  asSubcircuitId,
  asWireId,
} from './ids';
import {
  type PlacedComponent,
  type SchematicDocument,
  type SubcircuitDefinition,
  type WireSegment,
  createCustomIcRegistry,
  createEmptySchematic,
} from './schematic';

function wire(id: string, x1: number, y1: number, x2: number, y2: number): WireSegment {
  return {
    id: asWireId(id),
    x1: asGridX(x1),
    y1: asGridY(y1),
    x2: asGridX(x2),
    y2: asGridY(y2),
    bitWidth: 1,
  };
}

function comp(
  id: number,
  typeId: PlacedComponent['typeId'],
  x: number,
  y: number,
  label = '',
  params: PlacedComponent['params'] = {},
): PlacedComponent {
  return {
    id: asComponentId(id),
    typeId,
    x: asGridX(x),
    y: asGridY(y),
    rotation: 0,
    label,
    params,
  };
}

describe('core netlist compiler & custom IC validation', () => {
  it('compiles an empty schematic to 0 nodes and 0 components', () => {
    const result = compileSchematic(createEmptySchematic(), { netlistGeneration: 1 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.netlist).toEqual({
      schemaVersion: 1,
      netlistGeneration: 1,
      nodeCount: 0,
      components: [],
    });
    expect(result.primitiveCount).toBe(0);
    expect(result.componentNodes.size).toBe(0);
  });

  it('strips visual fields (x, y, rotation, label, io_led.color) and maps componentNodes', () => {
    const schematic: SchematicDocument = {
      components: [
        comp(1, 'io_switch', 0, 0, 'SW', { defaultState: 1 }),
        comp(2, 'io_led', 6, 0, 'LED', { color: 'blue' }),
      ],
      wires: [wire('w1', 2, 1, 6, 1)],
    };

    const result = compileSchematic(schematic, { netlistGeneration: 3 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.netlist.netlistGeneration).toBe(3);
    expect(result.netlist.nodeCount).toBe(1);
    expect(result.netlist.components).toEqual([
      {
        id: asComponentId(1),
        typeId: 'io_switch',
        inputs: [],
        outputs: [{ bitWidth: 1, nodes: [result.componentNodes.get(asComponentId(1))?.out] }],
        params: { defaultState: 1 },
      },
      {
        id: asComponentId(2),
        typeId: 'io_led',
        inputs: [{ bitWidth: 1, nodes: [result.componentNodes.get(asComponentId(2))?.in] }],
        outputs: [],
        params: {},
      },
    ]);
    // Verify no visual keys leaked
    const rawLed = result.netlist.components[1] as unknown as Record<string, unknown>;
    expect(rawLed.x).toBeUndefined();
    expect(rawLed.label).toBeUndefined();
    expect((rawLed.params as Record<string, unknown>).color).toBeUndefined();
  });

  it('merges T-junctions, collinear overlaps, and pin-to-pin abutment without crossing short-circuits', () => {
    const schematic: SchematicDocument = {
      components: [
        comp(1, 'io_switch', 0, 0), // out at (2, 1)
        comp(2, 'gate_not', 2, 0), // pin-to-pin abutment: in at (2, 1), out at (4, 1)
        comp(3, 'io_led', 8, 0), // in at (8, 1)
        comp(4, 'io_led', 6, 4), // in at (6, 5)
        comp(5, 'io_button', 3, 2), // out at (5, 3)
      ],
      wires: [
        wire('w1', 4, 1, 8, 1), // connects gate_not out -> led 3 in
        wire('w2', 6, 1, 6, 5), // T-junction at (6,1) -> connects to led 4 in
        wire('w3', 5, 3, 7, 3), // crosses w2 at (6,3) without an endpoint -> stays separate net!
      ],
    };

    const result = compileSchematic(schematic, { netlistGeneration: 1 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const swOut = result.componentNodes.get(asComponentId(1))?.out;
    const notIn = result.componentNodes.get(asComponentId(2))?.in;
    const notOut = result.componentNodes.get(asComponentId(2))?.out;
    const led3In = result.componentNodes.get(asComponentId(3))?.in;
    const led4In = result.componentNodes.get(asComponentId(4))?.in;
    const btnOut = result.componentNodes.get(asComponentId(5))?.out;

    expect(swOut).toBe(notIn);
    expect(notOut).toBe(led3In);
    expect(notOut).toBe(led4In);
    expect(btnOut).not.toBe(notOut);
  });

  it('rejects non-orthogonal wires and multi-driver contention', () => {
    const diagWireRes = compileSchematic(
      { components: [], wires: [wire('diag', 0, 0, 2, 2)] },
      { netlistGeneration: 1 },
    );
    expect(diagWireRes.ok).toBe(false);
    if (!diagWireRes.ok) {
      expect(diagWireRes.diagnostics[0]?.code).toBe('NON_ORTHOGONAL_WIRE');
    }

    const contentionRes = compileSchematic(
      {
        components: [comp(1, 'io_switch', 0, 0), comp(2, 'io_button', 4, 0)],
        wires: [wire('w1', 2, 1, 6, 1)],
      },
      { netlistGeneration: 1 },
    );
    expect(contentionRes.ok).toBe(false);
    if (!contentionRes.ok) {
      expect(contentionRes.diagnostics[0]?.code).toBe('MULTI_DRIVER_CONTENTION');
    }
  });

  it('strips port_input/port_output in root sim and sorts ports Y asc then X asc', () => {
    const schematic: SchematicDocument = {
      components: [
        comp(1, 'port_input', 4, 10, 'b'),
        comp(2, 'port_input', 2, 10, 'a'),
        comp(3, 'port_input', 2, 2, 'clk'),
        comp(4, 'port_output', 12, 6, 'q'),
        comp(5, 'gate_not', 6, 5),
      ],
      wires: [wire('w1', 6, 11, 6, 6), wire('w2', 8, 6, 12, 6), wire('w3', 12, 6, 12, 7)],
    };

    const sorted = extractSortedPorts(schematic);
    expect(sorted.diagnostics).toHaveLength(0);
    expect(sorted.inputs.map((p) => p.name)).toEqual(['clk', 'a', 'b']);
    expect(sorted.outputs.map((p) => p.name)).toEqual(['q']);
    expect(sorted.ports.map((p) => p.name)).toEqual(['clk', 'q', 'a', 'b']);

    const compiled = compileSchematic(schematic, { netlistGeneration: 1 });
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    expect(compiled.primitiveCount).toBe(1);
    expect(compiled.netlist.components.map((c) => c.typeId)).toEqual(['gate_not']);
    expect(compiled.componentNodes.get(asComponentId(4))?.in).toBeDefined();
  });

  it('recursively flattens multi-level custom ICs with path-interned ComponentIds', () => {
    const innerBufIc: SubcircuitDefinition = {
      id: asSubcircuitId('ic-inner'),
      typeId: 'custom_double_inv',
      name: 'Double Inv',
      inputs: [{ name: 'x', direction: 'input', x: asGridX(0), y: asGridY(0), bitWidth: 1 }],
      outputs: [{ name: 'y', direction: 'output', x: asGridX(10), y: asGridY(0), bitWidth: 1 }],
      schematic: {
        components: [
          comp(1, 'port_input', 0, 0, 'x'), // out at (2, 1)
          comp(2, 'gate_not', 2, 0), // in at (2, 1), out at (4, 1)
          comp(3, 'gate_not', 4, 0), // in at (4, 1), out at (6, 1)
          comp(4, 'port_output', 6, 0, 'y'), // in at (6, 1)
        ],
        wires: [],
      },
      updatedAt: '2026-11-22T00:00:00Z',
    };

    const outerIc: SubcircuitDefinition = {
      id: asSubcircuitId('ic-outer'),
      typeId: 'custom_outer',
      name: 'Outer',
      inputs: [{ name: 'in0', direction: 'input', x: asGridX(0), y: asGridY(0), bitWidth: 1 }],
      outputs: [{ name: 'out0', direction: 'output', x: asGridX(10), y: asGridY(0), bitWidth: 1 }],
      schematic: {
        components: [
          comp(10, 'port_input', 0, 0, 'in0'), // out at (2, 1)
          comp(11, 'custom_double_inv', 2, 0), // x at (2, 1), y at (6, 1)
          comp(12, 'port_output', 6, 0, 'out0'), // in at (6, 1)
        ],
        wires: [],
      },
      updatedAt: '2026-11-22T00:00:00Z',
    };

    const registry = createCustomIcRegistry([innerBufIc, outerIc]);
    const allocator = new ComponentIdAllocator();
    allocator.advancePast(asComponentId(200));
    const internedPaths = new Map();

    const root: SchematicDocument = {
      components: [
        comp(100, 'io_switch', 0, 0), // out at (2, 1)
        comp(101, 'custom_outer', 2, 0), // in0 at (2, 1), out0 at (6, 1)
        comp(102, 'custom_outer', 2, 5), // second independent instance
        comp(103, 'io_led', 6, 0), // in at (6, 1)
      ],
      wires: [],
    };

    const first = compileSchematic(root, {
      netlistGeneration: 1,
      customIcs: registry,
      allocator,
      internedPaths,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    // 1 switch + 2 * 2 NOT gates + 1 LED = 6 primitives
    expect(first.primitiveCount).toBe(6);
    const gateIds = first.netlist.components
      .filter((c) => c.typeId === 'gate_not')
      .map((c) => c.id);
    expect(new Set(gateIds).size).toBe(4);
    expect(gateIds.every((id) => id >= 201)).toBe(true);

    // Recompiling preserves exact same interned ComponentIds
    const second = compileSchematic(root, {
      netlistGeneration: 2,
      customIcs: registry,
      allocator,
      internedPaths,
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(
      second.netlist.components.filter((c) => c.typeId === 'gate_not').map((c) => c.id),
    ).toEqual(gateIds);
  });

  it('detects direct and transitive subcircuit cycles and blocks invalid IC packaging', () => {
    const icA: SubcircuitDefinition = {
      id: asSubcircuitId('a'),
      typeId: 'custom_a',
      name: 'A',
      inputs: [],
      outputs: [],
      schematic: { components: [comp(1, 'custom_b', 0, 0)], wires: [] },
      updatedAt: '2026-11-22T00:00:00Z',
    };
    const icB: SubcircuitDefinition = {
      id: asSubcircuitId('b'),
      typeId: 'custom_b',
      name: 'B',
      inputs: [],
      outputs: [],
      schematic: { components: [comp(2, 'custom_a', 0, 0)], wires: [] },
      updatedAt: '2026-11-22T00:00:00Z',
    };
    const cyclicReg = createCustomIcRegistry([icA, icB]);
    expect(detectCustomIcCycle(cyclicReg)).toEqual(['custom_a', 'custom_b', 'custom_a']);

    // Empty ports
    const emptyPkg = validateCustomIcForPackaging(createEmptySchematic(), 'custom_empty');
    expect(emptyPkg.ok).toBe(false);
    expect(emptyPkg.diagnostics.some((d) => d.code === 'EMPTY_IC_PORTS')).toBe(true);

    // Input port driven internally by a gate output
    const drivenInputPkg = validateCustomIcForPackaging(
      {
        components: [
          comp(1, 'port_input', 0, 0, 'in0'), // out at (2,1)
          comp(2, 'gate_not', 2, 0), // out at (4,1)
        ],
        wires: [wire('short', 2, 1, 4, 1)],
      },
      'custom_bad',
    );
    expect(drivenInputPkg.ok).toBe(false);
    expect(drivenInputPkg.diagnostics.some((d) => d.code === 'INPUT_PORT_DRIVEN_INTERNALLY')).toBe(
      true,
    );

    // Blank port name
    const blankNamePkg = validateCustomIcForPackaging(
      { components: [comp(1, 'port_input', 0, 0, '   ')], wires: [] },
      'custom_blank',
    );
    expect(blankNamePkg.ok).toBe(false);
    expect(blankNamePkg.diagnostics.some((d) => d.code === 'INVALID_PORT_NAME')).toBe(true);

    // Cycle rejection during compileSchematic
    const cycleCompile = compileSchematic(
      { components: [comp(1, 'custom_a', 0, 0)], wires: [] },
      { netlistGeneration: 1, customIcs: cyclicReg },
    );
    expect(cycleCompile.ok).toBe(false);
    if (!cycleCompile.ok) {
      expect(cycleCompile.diagnostics[0]?.code).toBe('SUBCIRCUIT_CYCLE');
    }

    // Duplicate port name across input and output
    const dupNamePkg = validateCustomIcForPackaging(
      {
        components: [comp(1, 'port_input', 0, 0, 'x'), comp(2, 'port_output', 4, 0, 'x')],
        wires: [],
      },
      'custom_dup',
    );
    expect(dupNamePkg.ok).toBe(false);
    expect(dupNamePkg.diagnostics.some((d) => d.code === 'DUPLICATE_PORT_NAME')).toBe(true);
  });

  it('compiles root schematic with MAX_SAFE_COMPONENT_ID when no allocator is provided', () => {
    const schematic: SchematicDocument = {
      components: [
        comp(MAX_SAFE_COMPONENT_ID, 'io_switch', 0, 0, 'SW', { defaultState: 1 }),
        comp(1, 'io_led', 4, 0, 'LED'),
      ],
      wires: [wire('w1', 2, 1, 4, 1)],
    };

    const result = compileSchematic(schematic, { netlistGeneration: 1 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.netlist.components.map((c) => c.id)).toEqual([
      asComponentId(MAX_SAFE_COMPONENT_ID),
      asComponentId(1),
    ]);
  });

  it('keeps caller ComponentIdAllocator unmutated during validateCustomIcForPackaging with nested custom ICs', () => {
    const innerIc: SubcircuitDefinition = {
      id: asSubcircuitId('ic-inner'),
      typeId: 'custom_inner',
      name: 'Inner',
      inputs: [{ name: 'a', direction: 'input', x: asGridX(0), y: asGridY(0), bitWidth: 1 }],
      outputs: [{ name: 'y', direction: 'output', x: asGridX(4), y: asGridY(0), bitWidth: 1 }],
      schematic: {
        components: [
          comp(1, 'port_input', 0, 0, 'a'),
          comp(2, 'gate_not', 2, 0),
          comp(3, 'port_output', 4, 0, 'y'),
        ],
        wires: [],
      },
      updatedAt: '2026-11-22T00:00:00Z',
    };

    const registry = createCustomIcRegistry([innerIc]);
    const sessionAllocator = new ComponentIdAllocator();
    sessionAllocator.advancePast(asComponentId(10));
    expect(sessionAllocator.peekNextRaw()).toBe(11);

    const candidateSchematic: SchematicDocument = {
      components: [
        comp(1, 'port_input', 0, 0, 'in0'),
        comp(2, 'custom_inner', 2, 0),
        comp(3, 'port_output', 6, 0, 'out0'),
      ],
      wires: [],
    };

    const validation = validateCustomIcForPackaging(
      candidateSchematic,
      'custom_outer',
      registry,
      sessionAllocator,
    );
    expect(validation.ok).toBe(true);
    expect(sessionAllocator.peekNextRaw()).toBe(11);
  });

  it('populates wireNodes for connected and floating nets and emits junctionPoints with matching NodeId', () => {
    const empty = compileSchematic(createEmptySchematic(), { netlistGeneration: 1 });
    expect(empty.ok).toBe(true);
    if (empty.ok) {
      expect(empty.wireNodes.size).toBe(0);
      expect(empty.junctionPoints).toEqual([]);
    }

    const schematic: SchematicDocument = {
      components: [
        comp(1, 'io_switch', 0, 0), // out at (2, 1)
        comp(2, 'io_led', 8, 0), // in at (8, 1)
        comp(3, 'io_led', 6, 4), // in at (6, 5)
        comp(4, 'io_button', 3, 2), // out at (5, 3)
      ],
      wires: [
        wire('w1', 2, 1, 8, 1), // T-junction at (6, 1)
        wire('w2', 6, 1, 6, 5),
        wire('w_cross', 5, 3, 7, 3), // unbroken crossover across w2 at (6,3)
        wire('w_float', 20, 20, 24, 20), // floating wire
      ],
    };

    const result = compileSchematic(schematic, { netlistGeneration: 1 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const swNode = result.componentNodes.get(asComponentId(1))?.out;
    const btnNode = result.componentNodes.get(asComponentId(4))?.out;
    const floatNode = result.wireNodes.get(asWireId('w_float'));

    expect(swNode).toBeDefined();
    expect(btnNode).toBeDefined();
    expect(floatNode).toBeDefined();
    if (floatNode !== undefined) {
      expect(floatNode).toBeGreaterThanOrEqual(0);
      expect(floatNode).toBeLessThan(result.netlist.nodeCount);
    }

    expect(result.wireNodes.get(asWireId('w1'))).toBe(swNode);
    expect(result.wireNodes.get(asWireId('w2'))).toBe(swNode);
    expect(result.wireNodes.get(asWireId('w_cross'))).toBe(btnNode);
    expect(btnNode).not.toBe(swNode);
    expect(floatNode).not.toBe(swNode);
    expect(floatNode).not.toBe(btnNode);

    expect(result.junctionPoints).toEqual([{ x: asGridX(6), y: asGridY(1), nodeId: swNode }]);
  });

  it('isolates wireNodes and junctionPoints strictly to root schematic wires across custom ICs', () => {
    const innerIc: SubcircuitDefinition = {
      id: asSubcircuitId('ic-junc'),
      typeId: 'custom_split_ic',
      name: 'Split IC',
      inputs: [{ name: 'a', direction: 'input', x: asGridX(0), y: asGridY(0), bitWidth: 1 }],
      outputs: [{ name: 'y', direction: 'output', x: asGridX(8), y: asGridY(0), bitWidth: 1 }],
      schematic: {
        components: [
          comp(1, 'port_input', 0, 0, 'a'), // out (2, 1)
          comp(2, 'gate_not', 4, 0), // in (4, 1), out (6, 1)
          comp(3, 'port_output', 6, 0, 'y'), // in (6, 1)
        ],
        wires: [
          wire('w1', 2, 1, 4, 1), // reuses 'w1' ID internally + internal T-junction
          wire('w_internal_only', 3, 1, 3, 4),
        ],
      },
      updatedAt: '2026-11-23T00:00:00Z',
    };

    const root: SchematicDocument = {
      components: [
        comp(10, 'io_switch', 0, 0), // out (2, 1)
        comp(11, 'custom_split_ic', 4, 0), // in 'a' (4, 1), out 'y' (8, 1)
        comp(12, 'io_led', 10, 0), // in (10, 1)
      ],
      wires: [wire('w1', 2, 1, 4, 1), wire('w_root_out', 8, 1, 10, 1)],
    };

    const res = compileSchematic(root, {
      netlistGeneration: 1,
      customIcs: createCustomIcRegistry([innerIc]),
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect([...res.wireNodes.keys()]).toEqual(['w1', 'w_root_out']);
    expect(res.wireNodes.has(asWireId('w_internal_only'))).toBe(false);
    expect(res.wireNodes.get(asWireId('w1'))).toBe(res.componentNodes.get(asComponentId(10))?.out);
    expect(res.junctionPoints).toEqual([]);
  });

  it('reports conflictedWireIds on MULTI_DRIVER_CONTENTION and omits it when wire-free', () => {
    // 1) Multi-driver contention over wire chain (plus unrelated safe wire + custom IC boundary)
    const passthroughIc: SubcircuitDefinition = {
      id: asSubcircuitId('ic-pt'),
      typeId: 'custom_driver',
      name: 'Driver',
      inputs: [],
      outputs: [{ name: 'out', direction: 'output', x: asGridX(4), y: asGridY(0), bitWidth: 1 }],
      schematic: {
        components: [
          comp(1, 'io_switch', 0, 0), // out (2, 1)
          comp(2, 'port_output', 2, 0, 'out'), // in (2, 1)
        ],
        wires: [],
      },
      updatedAt: '2026-11-23T00:00:00Z',
    };

    const contendedRes = compileSchematic(
      {
        components: [
          comp(1, 'io_switch', 0, 0), // out at (2, 1)
          comp(2, 'custom_driver', 6, 0), // out at (10, 1)
          comp(3, 'io_switch', 0, 10), // out at (2, 11)
          comp(4, 'io_led', 6, 10), // in at (6, 11)
        ],
        wires: [wire('w_c1', 2, 1, 6, 1), wire('w_c2', 6, 1, 10, 1), wire('w_ok', 2, 11, 6, 11)],
      },
      {
        netlistGeneration: 1,
        customIcs: createCustomIcRegistry([passthroughIc]),
      },
    );
    expect(contendedRes.ok).toBe(false);
    if (!contendedRes.ok) {
      const diag = contendedRes.diagnostics.find((d) => d.code === 'MULTI_DRIVER_CONTENTION');
      expect(diag).toBeDefined();
      expect(diag?.nodeId).toBeDefined();
      expect(diag?.conflictedWireIds).toEqual(['w_c1', 'w_c2']);
      expect(diag?.conflictedWireIds?.includes(asWireId('w_ok'))).toBe(false);
    }

    // 2) Zero-wire pin-to-pin abutment contention -> conflictedWireIds omitted (exactOptionalPropertyTypes)
    const pinToPinRes = compileSchematic(
      {
        components: [
          comp(1, 'io_switch', 0, 0), // out at (2, 1)
          {
            id: asComponentId(2),
            typeId: 'io_button',
            x: asGridX(2),
            y: asGridY(0),
            rotation: 180, // out at (2, 1)
            label: '',
            params: {},
          },
        ],
        wires: [],
      },
      { netlistGeneration: 1 },
    );
    expect(pinToPinRes.ok).toBe(false);
    if (!pinToPinRes.ok) {
      const diag = pinToPinRes.diagnostics[0];
      expect(diag?.code).toBe('MULTI_DRIVER_CONTENTION');
      expect(diag?.nodeId).toBeDefined();
      expect(Object.hasOwn(diag ?? {}, 'conflictedWireIds')).toBe(false);
    }
  });

  it('compiles COMP-011..COMP-021 pin bindings, validates io_input_8.value, and strips visual-only params', () => {
    const res = compileSchematic(
      {
        components: [
          comp(1, 'io_input_8', 0, 0, 'A', { value: 172, radix: 'hex' }), // out0..7 @(5,1..8)
          comp(2, 'io_scope_8', 5, 0, 'S', { radix: 'bin', signed: true }), // in0..7 @(5,1..8)
          comp(3, 'io_7seg', 12, 0, 'SEG', { color: 'blue', activeLow: true }),
          comp(4, 'io_color_led', 20, 0),
          comp(5, 'ff_d', 0, 12),
          comp(6, 'ff_sr', 6, 12),
          comp(7, 'ff_jk', 12, 12),
          comp(8, 'ff_t', 18, 12),
          comp(9, 'seq_latch_8', 24, 12),
          comp(10, 'seq_counter_8', 32, 12),
          comp(11, 'arith_adder_8', 40, 12),
          comp(12, 'io_input_8', 0, 30, 'DEFAULT'), // omitted value
        ],
        wires: [],
      },
      { netlistGeneration: 9 },
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const byId = new Map(res.netlist.components.map((c) => [c.id, c]));
    const in8 = byId.get(asComponentId(1));
    expect(in8?.outputs).toHaveLength(8);
    expect(in8?.params).toEqual({ value: 172 });
    expect(Object.hasOwn(in8?.params ?? {}, 'radix')).toBe(false);

    const scope8 = byId.get(asComponentId(2));
    expect(scope8?.inputs).toHaveLength(8);
    expect(scope8?.params).toEqual({});
    expect(in8?.outputs.map((p) => p.nodes[0])).toEqual(scope8?.inputs.map((p) => p.nodes[0]));

    const sevenSeg = byId.get(asComponentId(3));
    expect(sevenSeg?.inputs).toHaveLength(8);
    expect(sevenSeg?.params).toEqual({});

    expect(byId.get(asComponentId(4))?.inputs).toHaveLength(8);
    expect(byId.get(asComponentId(5))?.inputs).toHaveLength(2);
    expect(byId.get(asComponentId(5))?.outputs).toHaveLength(2);
    expect(byId.get(asComponentId(6))?.inputs).toHaveLength(3);
    expect(byId.get(asComponentId(7))?.inputs).toHaveLength(3);
    expect(byId.get(asComponentId(8))?.inputs).toHaveLength(2);
    expect(byId.get(asComponentId(9))?.inputs).toHaveLength(9);
    expect(byId.get(asComponentId(9))?.outputs).toHaveLength(8);
    expect(byId.get(asComponentId(10))?.inputs).toHaveLength(2);
    expect(byId.get(asComponentId(10))?.outputs).toHaveLength(8);
    expect(byId.get(asComponentId(11))?.inputs).toHaveLength(17);
    expect(byId.get(asComponentId(11))?.outputs).toHaveLength(9);

    const in8Default = byId.get(asComponentId(12));
    expect(in8Default?.params).toEqual({});
    expect(Object.hasOwn(in8Default?.params ?? {}, 'value')).toBe(false);

    for (const badVal of [-1, 256, 1.5, Number.NaN]) {
      const badRes = compileSchematic(
        {
          components: [comp(1, 'io_input_8', 0, 0, '', { value: badVal })],
          wires: [],
        },
        { netlistGeneration: 1 },
      );
      expect(badRes.ok).toBe(false);
      if (!badRes.ok) {
        expect(badRes.diagnostics[0]?.code).toBe('INVALID_COMPONENT_PARAM');
        expect(badRes.diagnostics[0]?.componentId).toBe(asComponentId(1));
      }
    }
  });

  it('strips anno_box and anno_label from root and nested Custom IC netlists with zero simulation effect', () => {
    // 1) Annotation-only schematic compiles cleanly to an empty netlist
    const annoOnly = compileSchematic(
      {
        components: [
          comp(1, 'anno_box', 0, 0, 'Group', { width: 10, height: 8, lineStyle: 'dashed' }),
          comp(2, 'anno_label', 2, 2, 'Note', { fontSize: 'lg' }),
        ],
        wires: [],
      },
      { netlistGeneration: 1 },
    );
    expect(annoOnly.ok).toBe(true);
    if (!annoOnly.ok) return;
    expect(annoOnly.netlist).toEqual({
      schemaVersion: 1,
      netlistGeneration: 1,
      nodeCount: 0,
      components: [],
    });
    expect(annoOnly.primitiveCount).toBe(0);
    expect(annoOnly.componentNodes.size).toBe(0);

    // 2) Mixed active circuit + overlapping annotations produces identical nodeCount & primitiveCount
    const baseSchematic: SchematicDocument = {
      components: [
        comp(1, 'io_switch', 0, 0, 'SW', { defaultState: 1 }), // out (2, 1)
        comp(2, 'gate_not', 4, 0), // in (4, 1), out (6, 1)
        comp(3, 'io_led', 8, 0, 'LED'), // in (8, 1)
      ],
      wires: [wire('w1', 2, 1, 4, 1), wire('w2', 6, 1, 8, 1)],
    };
    const baseCompiled = compileSchematic(baseSchematic, { netlistGeneration: 1 });
    expect(baseCompiled.ok).toBe(true);
    if (!baseCompiled.ok) return;

    const annotatedSchematic: SchematicDocument = {
      components: [
        ...baseSchematic.components,
        comp(10, 'anno_box', 0, 0, 'Stage 1', { width: 12, height: 6, lineStyle: 'solid' }),
        comp(11, 'anno_label', 2, 1, 'Overlapping Pin/Wire', { fontSize: 'sm' }),
      ],
      wires: baseSchematic.wires,
    };
    const annotatedCompiled = compileSchematic(annotatedSchematic, { netlistGeneration: 1 });
    expect(annotatedCompiled.ok).toBe(true);
    if (!annotatedCompiled.ok) return;

    expect(annotatedCompiled.primitiveCount).toBe(baseCompiled.primitiveCount);
    expect(annotatedCompiled.netlist.nodeCount).toBe(baseCompiled.netlist.nodeCount);
    expect(annotatedCompiled.netlist.components).toEqual(baseCompiled.netlist.components);
    expect(annotatedCompiled.componentNodes.get(asComponentId(10))).toBeUndefined();
    expect(annotatedCompiled.componentNodes.get(asComponentId(11))).toBeUndefined();

    // 3) Annotations inside a Custom IC are ignored by extractSortedPorts, validateCustomIcForPackaging, and flattening
    const icSchematic: SchematicDocument = {
      components: [
        comp(1, 'port_input', 0, 0, 'in0'), // out (2, 1)
        comp(2, 'gate_not', 4, 0), // in (4, 1), out (6, 1)
        comp(3, 'port_output', 8, 0, 'out0'), // in (8, 1)
        comp(4, 'anno_box', 0, 0, '', { width: 10, height: 5, lineStyle: 'dashed' }),
        comp(5, 'anno_label', 3, 2, '', { fontSize: 'md' }),
      ],
      wires: [wire('wi1', 2, 1, 4, 1), wire('wi2', 6, 1, 8, 1)],
    };
    const extracted = extractSortedPorts(icSchematic);
    expect(extracted.diagnostics).toEqual([]);
    expect(extracted.inputs.map((p) => p.name)).toEqual(['in0']);
    expect(extracted.outputs.map((p) => p.name)).toEqual(['out0']);

    const pkgCheck = validateCustomIcForPackaging(icSchematic, 'custom_inv_annotated');
    expect(pkgCheck.ok).toBe(true);

    const icDef: SubcircuitDefinition = {
      id: asSubcircuitId('ic-anno'),
      typeId: 'custom_inv_annotated',
      name: 'Inv Annotated',
      inputs: pkgCheck.inputs,
      outputs: pkgCheck.outputs,
      schematic: icSchematic,
      updatedAt: '2026-11-25T00:00:00Z',
    };
    const flatWithIc = compileSchematic(
      {
        components: [
          comp(1, 'io_switch', 0, 0), // out (2, 1)
          comp(2, 'custom_inv_annotated', 2, 0), // in0 (2, 1), out0 (6, 1)
          comp(3, 'io_led', 6, 0), // in (6, 1)
        ],
        wires: [],
      },
      { netlistGeneration: 1, customIcs: createCustomIcRegistry([icDef]) },
    );
    expect(flatWithIc.ok).toBe(true);
    if (!flatWithIc.ok) return;
    expect(flatWithIc.primitiveCount).toBe(3);
    expect(flatWithIc.netlist.components.map((c) => c.typeId)).toEqual([
      'io_switch',
      'gate_not',
      'io_led',
    ]);
    const swOut = flatWithIc.componentNodes.get(asComponentId(1))?.out;
    const ledIn = flatWithIc.componentNodes.get(asComponentId(3))?.in;
    expect(swOut).toBeDefined();
    expect(ledIn).toBeDefined();
    expect(swOut).not.toBe(ledIn);
    expect(flatWithIc.netlist.nodeCount).toBe(2);
  });

  it('strips anno_note and anno_inline_note from root and nested Custom IC netlists with zero simulation effect (ARCH-003)', () => {
    const notesOnly = compileSchematic(
      {
        components: [
          comp(1, 'anno_note', 0, 0, 'Compact Note', { text: 'Line 1\nLine 2' }),
          comp(2, 'anno_inline_note', 4, 0, 'Inline Note', {
            width: 14,
            height: 8,
            lineStyle: 'solid',
            fontSize: 'sm',
            text: '000 ADD\n001 SUB',
          }),
        ],
        wires: [],
      },
      { netlistGeneration: 1 },
    );
    expect(notesOnly.ok).toBe(true);
    if (!notesOnly.ok) return;
    expect(notesOnly.netlist).toEqual({
      schemaVersion: 1,
      netlistGeneration: 1,
      nodeCount: 0,
      components: [],
    });
    expect(notesOnly.primitiveCount).toBe(0);
    expect(notesOnly.componentNodes.size).toBe(0);

    const icWithNotes: SchematicDocument = {
      components: [
        comp(1, 'port_input', 0, 0, 'a'),
        comp(2, 'gate_not', 4, 0),
        comp(3, 'port_output', 8, 0, 'y'),
        comp(4, 'anno_note', 2, 2, 'IC Note', { text: 'Internal note\nline 2' }),
        comp(5, 'anno_inline_note', 0, 0, 'IC Region', {
          width: 10,
          height: 6,
          lineStyle: 'dashed',
          fontSize: 'md',
          text: 'Inverter body',
        }),
      ],
      wires: [wire('wi1', 2, 1, 4, 1), wire('wi2', 6, 1, 8, 1)],
    };
    const extracted = extractSortedPorts(icWithNotes);
    expect(extracted.diagnostics).toEqual([]);
    expect(extracted.inputs.map((p) => p.name)).toEqual(['a']);
    expect(extracted.outputs.map((p) => p.name)).toEqual(['y']);

    const pkgCheck = validateCustomIcForPackaging(icWithNotes, 'custom_inv_notes');
    expect(pkgCheck.ok).toBe(true);
    const icDef: SubcircuitDefinition = {
      id: asSubcircuitId('ic-notes'),
      typeId: 'custom_inv_notes',
      name: 'Inv With Notes',
      inputs: pkgCheck.inputs,
      outputs: pkgCheck.outputs,
      schematic: icWithNotes,
      updatedAt: '2026-11-29T00:00:00Z',
    };

    const flatRes = compileSchematic(
      {
        components: [
          comp(1, 'io_switch', 0, 0),
          comp(2, 'custom_inv_notes', 2, 0),
          comp(3, 'io_led', 6, 0),
          comp(10, 'anno_note', 2, 0, 'Overlap Note', { text: 'Overlaps pins' }),
          comp(11, 'anno_inline_note', 0, 0, 'Frame', {
            width: 12,
            height: 6,
            lineStyle: 'dashed',
            fontSize: 'sm',
            text: 'Root note text',
          }),
        ],
        wires: [],
      },
      { netlistGeneration: 2, customIcs: createCustomIcRegistry([icDef]) },
    );
    expect(flatRes.ok).toBe(true);
    if (!flatRes.ok) return;
    expect(flatRes.primitiveCount).toBe(3);
    expect(flatRes.netlist.components.map((c) => c.typeId)).toEqual([
      'io_switch',
      'gate_not',
      'io_led',
    ]);
    expect(flatRes.componentNodes.get(asComponentId(10))).toBeUndefined();
    expect(flatRes.componentNodes.get(asComponentId(11))).toBeUndefined();
  });

  it('compiles COMP-022..COMP-036, strips io_dot_matrix_16.color, emits/omits mem_rw_64k params, and rejects invalid memory params', () => {
    const res = compileSchematic(
      {
        components: [
          comp(1, 'seq_roll_latch_8', 0, 0),
          comp(2, 'mux_2to1_1', 10, 0),
          comp(3, 'mux_2to1_4', 20, 0),
          comp(4, 'mux_2to1_8', 30, 0),
          comp(5, 'mux_4to1_1', 40, 0),
          comp(6, 'mux_4to1_4', 50, 0),
          comp(7, 'gate_and_4', 60, 0),
          comp(8, 'gate_and_8', 70, 0),
          comp(9, 'gate_nor_4', 80, 0),
          comp(10, 'gate_nor_8', 90, 0),
          comp(11, 'gate_xnor', 100, 0),
          comp(12, 'arith_alu_8', 110, 0),
          comp(13, 'io_ascii_display', 120, 0),
          comp(14, 'io_dot_matrix_16', 140, 0, 'DM', { color: 'green' }),
          comp(15, 'mem_rw_64k', 160, 0, 'ROM', {
            readOnly: true,
            initialChunks: [{ offset: 0, dataB64: 'SGVsbG8gV29ybGQgICAgIP8=' }],
          }),
          comp(16, 'mem_rw_64k', 180, 0, 'EMPTY_RAM', {
            readOnly: false,
            initialChunks: [],
          }),
          comp(17, 'mem_rw_64k', 200, 0, 'DEFAULT_MEM', {}),
        ],
        wires: [],
      },
      { netlistGeneration: 12 },
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.primitiveCount).toBe(17);
    const byId = new Map(res.netlist.components.map((c) => [c.id, c]));

    expect(byId.get(asComponentId(1))?.inputs).toHaveLength(14);
    expect(byId.get(asComponentId(1))?.outputs).toHaveLength(9);
    expect(byId.get(asComponentId(2))?.inputs).toHaveLength(3);
    expect(byId.get(asComponentId(3))?.inputs).toHaveLength(9);
    expect(byId.get(asComponentId(3))?.outputs).toHaveLength(4);
    expect(byId.get(asComponentId(4))?.inputs).toHaveLength(17);
    expect(byId.get(asComponentId(4))?.outputs).toHaveLength(8);
    expect(byId.get(asComponentId(5))?.inputs).toHaveLength(6);
    expect(byId.get(asComponentId(6))?.inputs).toHaveLength(18);
    expect(byId.get(asComponentId(6))?.outputs).toHaveLength(4);
    expect(byId.get(asComponentId(7))?.inputs).toHaveLength(4);
    expect(byId.get(asComponentId(8))?.inputs).toHaveLength(8);
    expect(byId.get(asComponentId(9))?.inputs).toHaveLength(4);
    expect(byId.get(asComponentId(10))?.inputs).toHaveLength(8);
    expect(byId.get(asComponentId(11))?.inputs).toHaveLength(2);
    expect(byId.get(asComponentId(12))?.inputs).toHaveLength(19);
    expect(byId.get(asComponentId(12))?.outputs).toHaveLength(12);
    expect(byId.get(asComponentId(13))?.inputs).toHaveLength(10);
    expect(byId.get(asComponentId(13))?.outputs).toHaveLength(0);

    // Visual-only color stripped from io_dot_matrix_16 (ARCH-003)
    const dotMatrix = byId.get(asComponentId(14));
    expect(dotMatrix?.inputs).toHaveLength(11);
    expect(dotMatrix?.outputs).toHaveLength(0);
    expect(dotMatrix?.params).toEqual({});
    expect(Object.hasOwn(dotMatrix?.params ?? {}, 'color')).toBe(false);

    // mem_rw_64k emits readOnly & cloned initialChunks, omits empty [] and undefined
    const rom = byId.get(asComponentId(15));
    expect(rom?.inputs).toHaveLength(26);
    expect(rom?.outputs).toHaveLength(8);
    expect(rom?.params).toEqual({
      readOnly: true,
      initialChunks: [{ offset: 0, dataB64: 'SGVsbG8gV29ybGQgICAgIP8=' }],
    });

    const emptyRam = byId.get(asComponentId(16));
    expect(emptyRam?.params).toEqual({ readOnly: false });
    expect(Object.hasOwn(emptyRam?.params ?? {}, 'initialChunks')).toBe(false);

    const defaultMem = byId.get(asComponentId(17));
    expect(defaultMem?.params).toEqual({});
    expect(Object.hasOwn(defaultMem?.params ?? {}, 'readOnly')).toBe(false);
    expect(Object.hasOwn(defaultMem?.params ?? {}, 'initialChunks')).toBe(false);

    // Invalid mem_rw_64k params produce INVALID_COMPONENT_PARAM
    const badParamsList = [
      { readOnly: 'true' as unknown as boolean },
      { initialChunks: 'not-array' as unknown as [] },
      { initialChunks: [{ offset: -1, dataB64: 'AQ==' }] },
      { initialChunks: [{ offset: 0, dataB64: 'bad!' }] },
      { initialChunks: [{ offset: 65_535, dataB64: 'AQI=' }] },
      {
        initialChunks: [
          { offset: 0, dataB64: 'AQI=' },
          { offset: 1, dataB64: 'Aw==' },
        ],
      },
      {
        initialChunks: [
          { offset: 16, dataB64: 'AQ==' },
          { offset: 0, dataB64: 'Ag==' },
        ],
      },
    ];
    for (const badParams of badParamsList) {
      const badRes = compileSchematic(
        { components: [comp(1, 'mem_rw_64k', 0, 0, 'BAD', badParams)], wires: [] },
        { netlistGeneration: 1 },
      );
      expect(badRes.ok).toBe(false);
      if (!badRes.ok) {
        expect(badRes.diagnostics[0]?.code).toBe('INVALID_COMPONENT_PARAM');
        expect(badRes.diagnostics[0]?.componentId).toBe(asComponentId(1));
      }
    }
  });

  it('connects collinear overlapping wires, zero-length segments, and interior pins while keeping unbroken crossovers isolated', () => {
    // SW1 out at (2, 1), SW2 out at (2, 7)
    // Horizontal chain on y=1: w1 (2,1)->(6,1), w2 (4,1)->(8,1), w3 (8,1)->(12,1)
    // Vertical drop from (10,1)->(10,5) (T-junction at (10,1) interior of w3)
    // Zero-length wire at (10,3) bridging to LED1 in at (10,3)? Place LED1 at (10,2) with in=(10,3) -> wait: LED in is (x, y+1), so LED at (10,2) has in at (10,3).
    // Crossover horizontal wire (6,4)->(14,4) crossing vertical (10,1)->(10,5) without endpoint at (10,4) must stay isolated!
    const compiled = compileSchematic(
      {
        components: [
          comp(1, 'io_switch', 0, 0, 'SW1'), // out (2, 1)
          comp(2, 'io_led', 10, 2, 'LED1'), // in (10, 3) on vertical wire interior
          comp(3, 'io_switch', 4, 3, 'SW2'), // out (6, 4)
          comp(4, 'io_led', 14, 3, 'LED2'), // in (14, 4)
        ],
        wires: [
          wire('h1', 2, 1, 6, 1),
          wire('h2', 4, 1, 8, 1),
          wire('h3', 8, 1, 12, 1),
          wire('v1', 10, 1, 10, 5),
          wire('z1', 10, 3, 10, 3),
          wire('cross', 6, 4, 14, 4),
        ],
      },
      { netlistGeneration: 1 },
    );

    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;

    const sw1Out = compiled.componentNodes.get(asComponentId(1))?.out;
    const led1In = compiled.componentNodes.get(asComponentId(2))?.in;
    const sw2Out = compiled.componentNodes.get(asComponentId(3))?.out;
    const led2In = compiled.componentNodes.get(asComponentId(4))?.in;

    expect(sw1Out).toBeDefined();
    expect(led1In).toBe(sw1Out);
    expect(sw2Out).toBeDefined();
    expect(led2In).toBe(sw2Out);
    expect(sw2Out).not.toBe(sw1Out);
    expect(compiled.wireNodes.get(asWireId('h1'))).toBe(sw1Out);
    expect(compiled.wireNodes.get(asWireId('h3'))).toBe(sw1Out);
    expect(compiled.wireNodes.get(asWireId('v1'))).toBe(sw1Out);
    expect(compiled.wireNodes.get(asWireId('z1'))).toBe(sw1Out);
    expect(compiled.wireNodes.get(asWireId('cross'))).toBe(sw2Out);
  });

  it('keeps isolatedPins electrically disconnected across wires, co-located pins, and custom ICs without emitting isolatedPins in FlattenedNetlist', () => {
    const icDef: SubcircuitDefinition = {
      id: asSubcircuitId('ic-buf-iso'),
      typeId: 'custom_buf_iso',
      name: 'BufIso',
      inputs: [{ name: 'in', direction: 'input', x: asGridX(0), y: asGridY(0), bitWidth: 1 }],
      outputs: [{ name: 'out', direction: 'output', x: asGridX(4), y: asGridY(0), bitWidth: 1 }],
      schematic: {
        components: [comp(1, 'port_input', 0, 0, 'in'), comp(2, 'port_output', 6, 0, 'out')],
        wires: [wire('iw', 2, 1, 6, 1)],
      },
      updatedAt: '2026-11-28T00:00:00Z',
    };
    const registry = createCustomIcRegistry([icDef]);

    // SW1 out=(2,1) -> main (2,1)->(5,1) -> LED1 in=(5,1)
    // SW2 placed with out=(4,1) directly on main, isolatedPins:['out'] -> NO MULTI_DRIVER_CONTENTION!
    // NOT1 placed at (5,0) with in=(5,1) on main (isolatedPins:['in']) and out=(7,1) -> out_w (7,1)->(12,1) -> LED2 in=(12,1)
    // custom_buf_iso placed at (2,0) with in=(2,1) overlapping SW1.out (isolatedPins:['in']) and out=(6,1) (not on main or out_w!)
    const res = compileSchematic(
      {
        components: [
          comp(1, 'io_switch', 0, 0, 'SW1'),
          comp(2, 'io_led', 5, 0, 'LED1'),
          { ...comp(3, 'io_switch', 2, 0, 'SW2'), isolatedPins: ['out'] },
          { ...comp(4, 'gate_not', 5, 0, 'NOT1'), isolatedPins: ['in'] },
          comp(5, 'io_led', 12, 0, 'LED2'),
          { ...comp(6, 'custom_buf_iso', 2, 0, 'IC1'), isolatedPins: ['in'] },
        ],
        wires: [wire('main', 2, 1, 5, 1), wire('out_w', 7, 1, 12, 1)],
      },
      { netlistGeneration: 7, customIcs: registry },
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const mainNode = res.wireNodes.get(asWireId('main'));
    const outWNode = res.wireNodes.get(asWireId('out_w'));
    expect(mainNode).toBeDefined();
    expect(outWNode).toBeDefined();
    expect(outWNode).not.toBe(mainNode);
    expect(res.componentNodes.get(asComponentId(1))?.out).toBe(mainNode);
    expect(res.componentNodes.get(asComponentId(2))?.in).toBe(mainNode);

    const sw2Out = res.componentNodes.get(asComponentId(3))?.out;
    const not1In = res.componentNodes.get(asComponentId(4))?.in;
    const not1Out = res.componentNodes.get(asComponentId(4))?.out;
    const led2In = res.componentNodes.get(asComponentId(5))?.in;
    const ic1In = res.componentNodes.get(asComponentId(6))?.in;
    expect(sw2Out).toBeDefined();
    expect(not1In).toBeDefined();
    expect(ic1In).toBeDefined();
    expect(sw2Out).not.toBe(mainNode);
    expect(not1In).not.toBe(mainNode);
    expect(sw2Out).not.toBe(not1In);
    expect(ic1In).not.toBe(mainNode);
    expect(not1Out).toBe(outWNode);
    expect(led2In).toBe(outWNode);

    for (const emitted of res.netlist.components) {
      expect(Object.hasOwn(emitted, 'isolatedPins')).toBe(false);
    }
  });

  it('strips visual-only params.pinned from FlattenedNetlist across all 10 pinnable IO types (ARCH-003)', () => {
    const pinnedSchematic: SchematicDocument = {
      components: [
        comp(1, 'io_button', 0, 0, 'BTN', { pinned: true }),
        comp(2, 'io_switch', 4, 0, 'SW', { defaultState: 1, pinned: true }),
        comp(3, 'io_input_8', 8, 0, 'IN8', { value: 42, radix: 'hex', pinned: true }),
        comp(4, 'io_ascii_input', 16, 0, 'KBD', { value: 65, pinned: true }),
        comp(5, 'io_led', 24, 0, 'LED', { color: 'green', pinned: true }),
        comp(6, 'io_7seg', 28, 0, 'SEG', { color: 'blue', activeLow: true, pinned: true }),
        comp(7, 'io_color_led', 36, 0, 'RGB', { pinned: true }),
        comp(8, 'io_scope_8', 44, 0, 'SCOPE', { radix: 'dec', signed: true, pinned: true }),
        comp(9, 'io_ascii_display', 52, 0, 'ASCII', { pinned: true }),
        comp(10, 'io_dot_matrix_16', 70, 0, 'DM', { color: 'yellow', pinned: true }),
      ],
      wires: [],
    };
    const res = compileSchematic(pinnedSchematic, { netlistGeneration: 1 });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.netlist.components).toHaveLength(10);
    for (const netComp of res.netlist.components) {
      expect(Object.hasOwn(netComp.params, 'pinned')).toBe(false);
    }
  });

  it('compiles COMP-037..COMP-047 pin bindings and validates io_ascii_input params.value', () => {
    const res = compileSchematic(
      {
        components: [
          comp(1, 'seq_reg_8', 0, 0),
          comp(2, 'seq_reg_4', 10, 0),
          comp(3, 'seq_pc_8', 20, 0),
          comp(4, 'seq_regfile_4x8', 30, 0),
          comp(5, 'seq_ring_4', 45, 0),
          comp(6, 'dec_2to4', 55, 0),
          comp(7, 'dec_3to8', 65, 0),
          comp(8, 'mux_4to1_8', 75, 0),
          comp(9, 'mux_8to1_1', 90, 0),
          comp(10, 'io_ascii_input', 100, 0, 'KBD', { value: 65 }),
          comp(11, 'io_ascii_input', 110, 0, 'KBD_OMIT'),
          comp(12, 'io_const_1', 120, 0, 'VCC'),
        ],
        wires: [],
      },
      { netlistGeneration: 14 },
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.primitiveCount).toBe(12);

    const byId = new Map(res.netlist.components.map((c) => [c.id, c]));
    expect(byId.get(asComponentId(1))?.inputs).toHaveLength(11);
    expect(byId.get(asComponentId(1))?.outputs).toHaveLength(8);
    expect(byId.get(asComponentId(2))?.inputs).toHaveLength(7);
    expect(byId.get(asComponentId(2))?.outputs).toHaveLength(4);
    expect(byId.get(asComponentId(3))?.inputs).toHaveLength(12);
    expect(byId.get(asComponentId(3))?.outputs).toHaveLength(9);
    expect(byId.get(asComponentId(4))?.inputs).toHaveLength(17);
    expect(byId.get(asComponentId(4))?.outputs).toHaveLength(16);
    expect(byId.get(asComponentId(5))?.inputs).toHaveLength(3);
    expect(byId.get(asComponentId(5))?.outputs).toHaveLength(4);
    expect(byId.get(asComponentId(6))?.inputs).toHaveLength(3);
    expect(byId.get(asComponentId(6))?.outputs).toHaveLength(4);
    expect(byId.get(asComponentId(7))?.inputs).toHaveLength(4);
    expect(byId.get(asComponentId(7))?.outputs).toHaveLength(8);
    expect(byId.get(asComponentId(8))?.inputs).toHaveLength(34);
    expect(byId.get(asComponentId(8))?.outputs).toHaveLength(8);
    expect(byId.get(asComponentId(9))?.inputs).toHaveLength(11);
    expect(byId.get(asComponentId(9))?.outputs).toHaveLength(1);
    expect(byId.get(asComponentId(10))?.inputs).toHaveLength(0);
    expect(byId.get(asComponentId(10))?.outputs).toHaveLength(8);
    expect(byId.get(asComponentId(10))?.params).toEqual({ value: 65 });
    expect(byId.get(asComponentId(11))?.params).toEqual({});
    expect(Object.hasOwn(byId.get(asComponentId(11))?.params ?? {}, 'value')).toBe(false);
    expect(byId.get(asComponentId(12))?.inputs).toHaveLength(0);
    expect(byId.get(asComponentId(12))?.outputs).toHaveLength(1);
    expect(byId.get(asComponentId(12))?.params).toEqual({});

    for (const badVal of [-1, 256, 1.5, Number.NaN]) {
      const badRes = compileSchematic(
        {
          components: [comp(1, 'io_ascii_input', 0, 0, 'BAD', { value: badVal })],
          wires: [],
        },
        { netlistGeneration: 1 },
      );
      expect(badRes.ok).toBe(false);
      if (!badRes.ok) {
        expect(badRes.diagnostics[0]?.code).toBe('INVALID_COMPONENT_PARAM');
        expect(badRes.diagnostics[0]?.componentId).toBe(asComponentId(1));
      }
    }
  });

  it('unions same-scope anno_tunnel nets by trimmed case-sensitive label, isolates blank labels & custom ICs, and propagates contention', () => {
    // 1) Same-scope unioning with whitespace trimming, rotation, case-sensitivity, and blank-label isolation
    const sameScopeRes = compileSchematic(
      {
        components: [
          comp(1, 'io_switch', 0, 0, 'SW'), // out @(2,1)
          comp(2, 'anno_tunnel', 2, 0, ' D0 '), // io @(2,1) -> abuts SW.out
          {
            ...comp(3, 'anno_tunnel', 10, 10, 'D0'),
            rotation: 180, // io @(12,11)
          },
          comp(4, 'io_led', 14, 10, 'LED_MATCH'), // in @(14,11)
          comp(5, 'anno_tunnel', 20, 10, 'd0'), // different case -> separate net!
          comp(6, 'io_led', 24, 10, 'LED_CASE'), // in @(24,11)
          comp(7, 'anno_tunnel', 30, 0, ''), // blank
          comp(8, 'anno_tunnel', 30, 10, '   '), // whitespace-only -> must NOT merge with #7
        ],
        wires: [wire('w_rx', 12, 11, 14, 11), wire('w_case', 20, 11, 24, 11)],
      },
      { netlistGeneration: 1 },
    );

    expect(sameScopeRes.ok).toBe(true);
    if (!sameScopeRes.ok) return;

    // anno_tunnel stripped completely from FlattenedNetlist
    expect(sameScopeRes.primitiveCount).toBe(3);
    expect(sameScopeRes.netlist.components.map((c) => c.typeId)).toEqual([
      'io_switch',
      'io_led',
      'io_led',
    ]);

    const swOut = sameScopeRes.componentNodes.get(asComponentId(1))?.out;
    const ledMatchIn = sameScopeRes.componentNodes.get(asComponentId(4))?.in;
    const ledCaseIn = sameScopeRes.componentNodes.get(asComponentId(6))?.in;
    const tunnelTxIo = sameScopeRes.componentNodes.get(asComponentId(2))?.io;
    const tunnelRxIo = sameScopeRes.componentNodes.get(asComponentId(3))?.io;
    const tunnelLowerIo = sameScopeRes.componentNodes.get(asComponentId(5))?.io;
    const tunnelBlank1 = sameScopeRes.componentNodes.get(asComponentId(7))?.io;
    const tunnelBlank2 = sameScopeRes.componentNodes.get(asComponentId(8))?.io;

    expect(swOut).toBeDefined();
    expect(tunnelTxIo).toBe(swOut);
    expect(tunnelRxIo).toBe(swOut);
    expect(ledMatchIn).toBe(swOut);
    expect(tunnelLowerIo).toBeDefined();
    expect(ledCaseIn).toBe(tunnelLowerIo);
    expect(ledCaseIn).not.toBe(swOut);
    expect(tunnelBlank1).toBeDefined();
    expect(tunnelBlank2).toBeDefined();
    expect(tunnelBlank1).not.toBe(tunnelBlank2);
    expect(tunnelBlank1).not.toBe(swOut);

    // 2) Custom IC packaging ignores anno_tunnel & compileScope isolates tunnels across IC boundaries and sibling instances
    const tunnelOnlyPkg = validateCustomIcForPackaging(
      {
        components: [comp(1, 'anno_tunnel', 0, 0, 'BUS')],
        wires: [],
      },
      'custom_tunnel_only',
    );
    expect(tunnelOnlyPkg.ok).toBe(false);
    expect(tunnelOnlyPkg.diagnostics.some((d) => d.code === 'EMPTY_IC_PORTS')).toBe(true);

    const icSchematic: SchematicDocument = {
      components: [
        comp(1, 'port_input', 0, 0, 'a'), // out @(2,1)
        comp(2, 'anno_tunnel', 2, 0, 'BUS'), // internal tunnel 'BUS' @(2,1)
        comp(3, 'anno_tunnel', 6, 0, 'BUS'), // internal tunnel 'BUS' @(6,1)
        comp(4, 'gate_not', 6, 0), // in @(6,1), out @(8,1)
        comp(5, 'port_output', 8, 0, 'y'), // in @(8,1)
        comp(6, 'anno_tunnel', 0, 6, '   '), // blank internal tunnel ignored by extractSortedPorts
      ],
      wires: [],
    };
    const extracted = extractSortedPorts(icSchematic);
    expect(extracted.diagnostics).toEqual([]);
    expect(extracted.inputs.map((p) => p.name)).toEqual(['a']);
    expect(extracted.outputs.map((p) => p.name)).toEqual(['y']);

    const pkgCheck = validateCustomIcForPackaging(icSchematic, 'custom_tunnel_inv');
    expect(pkgCheck.ok).toBe(true);

    const icDef: SubcircuitDefinition = {
      id: asSubcircuitId('ic-tunnel'),
      typeId: 'custom_tunnel_inv',
      name: 'Tunnel Inv',
      inputs: pkgCheck.inputs,
      outputs: pkgCheck.outputs,
      schematic: icSchematic,
      updatedAt: '2026-12-01T00:00:00Z',
    };
    const registry = createCustomIcRegistry([icDef]);

    const isolatedRes = compileSchematic(
      {
        components: [
          comp(1, 'io_switch', 0, 0, 'SW1'), // out @(2,1)
          comp(2, 'anno_tunnel', 2, 0, 'BUS'), // root 'BUS' @(2,1)
          comp(3, 'io_switch', 0, 4, 'SW2'), // out @(2,5)
          comp(4, 'custom_tunnel_inv', 4, 4, 'U1'), // in @(4,5), out @(8,5)
          comp(5, 'io_led', 8, 4, 'LED1'), // in @(8,5)
          comp(6, 'io_switch', 0, 10, 'SW3'), // out @(2,11)
          comp(7, 'custom_tunnel_inv', 4, 10, 'U2'), // in @(4,11), out @(8,11)
          comp(8, 'io_led', 8, 10, 'LED2'), // in @(8,11)
        ],
        wires: [wire('wu1', 2, 5, 4, 5), wire('wu2', 2, 11, 4, 11)],
      },
      { netlistGeneration: 2, customIcs: registry },
    );
    expect(isolatedRes.ok).toBe(true);
    if (!isolatedRes.ok) return;

    const rootBusNode = isolatedRes.componentNodes.get(asComponentId(2))?.io;
    const sw2Out = isolatedRes.componentNodes.get(asComponentId(3))?.out;
    const sw3Out = isolatedRes.componentNodes.get(asComponentId(6))?.out;
    expect(rootBusNode).toBeDefined();
    expect(sw2Out).toBeDefined();
    expect(sw3Out).toBeDefined();
    expect(sw2Out).not.toBe(rootBusNode);
    expect(sw3Out).not.toBe(rootBusNode);
    expect(sw2Out).not.toBe(sw3Out);

    const gates = isolatedRes.netlist.components.filter((c) => c.typeId === 'gate_not');
    expect(gates).toHaveLength(2);
    expect(gates[0]?.inputs[0]?.nodes[0]).toBe(sw2Out);
    expect(gates[1]?.inputs[0]?.nodes[0]).toBe(sw3Out);

    // 3) Multi-driver contention across matching tunnels propagates & reports conflictedWireIds on both sides
    const contentionRes = compileSchematic(
      {
        components: [
          comp(1, 'io_switch', 0, 0, 'SW_A'), // out @(2,1)
          comp(2, 'anno_tunnel', 4, 0, 'SHARED'), // io @(4,1)
          comp(3, 'io_button', 0, 6, 'BTN_B'), // out @(2,7)
          comp(4, 'anno_tunnel', 4, 6, 'SHARED'), // io @(4,7)
        ],
        wires: [wire('w_left', 2, 1, 4, 1), wire('w_right', 2, 7, 4, 7)],
      },
      { netlistGeneration: 1 },
    );
    expect(contentionRes.ok).toBe(false);
    if (!contentionRes.ok) {
      const diag = contentionRes.diagnostics.find((d) => d.code === 'MULTI_DRIVER_CONTENTION');
      expect(diag).toBeDefined();
      expect(diag?.conflictedWireIds).toEqual(['w_left', 'w_right']);
    }

    // 4) isolatedPins on anno_tunnel keeps overlapping wire disconnected
    const isoTunnelRes = compileSchematic(
      {
        components: [
          comp(1, 'io_switch', 0, 0), // out @(2,1)
          comp(2, 'io_led', 6, 0), // in @(6,1)
          { ...comp(3, 'anno_tunnel', 4, 0, 'BUS'), isolatedPins: ['io'] }, // io @(4,1) on wire
          comp(4, 'anno_tunnel', 10, 6, 'BUS'), // io @(10,7)
        ],
        wires: [wire('w_bus', 2, 1, 6, 1)],
      },
      { netlistGeneration: 1 },
    );
    expect(isoTunnelRes.ok).toBe(true);
    if (!isoTunnelRes.ok) return;
    const wireBusNode = isoTunnelRes.wireNodes.get(asWireId('w_bus'));
    const isoTunnelNode = isoTunnelRes.componentNodes.get(asComponentId(3))?.io;
    const peerTunnelNode = isoTunnelRes.componentNodes.get(asComponentId(4))?.io;
    expect(isoTunnelNode).toBe(peerTunnelNode);
    expect(isoTunnelNode).not.toBe(wireBusNode);
  });
});
