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
});
