import { describe, expect, it } from 'vitest';
import {
  type CustomComponentTypeId,
  type SubcircuitDefinition,
  asGridX,
  asGridY,
  asSubcircuitId,
  compileSchematic,
  createCustomIcRegistry,
  createEmptyProject,
} from '../core';
import {
  PROJECT_BUNDLE_FORMAT,
  STORAGE_SCHEMA_VERSION,
  StorageError,
  collectTransitiveCustomIcs,
  exportProjectBundle,
  importProjectBundle,
} from './index';
import { makeComponent, makeHalfAdderIc, makeWire } from './storageTestHelpers';

function makeThreeLevelIcHierarchy(): {
  readonly icA: SubcircuitDefinition;
  readonly icB: SubcircuitDefinition;
  readonly icC: SubcircuitDefinition;
  readonly unusedIc: SubcircuitDefinition;
} {
  // Level 3: custom_c (NOT gate)
  const icC: SubcircuitDefinition = {
    id: asSubcircuitId('sub-c'),
    typeId: 'custom_c',
    name: 'Level C Inverter',
    inputs: [{ name: 'in', direction: 'input', x: asGridX(0), y: asGridY(0), bitWidth: 1 }],
    outputs: [{ name: 'out', direction: 'output', x: asGridX(4), y: asGridY(0), bitWidth: 1 }],
    schematic: {
      components: [
        makeComponent(1, 'port_input', 0, 0, 'in'),
        makeComponent(2, 'gate_not', 2, 0),
        makeComponent(3, 'port_output', 4, 0, 'out'),
      ],
      wires: [makeWire('wc1', 1, 0, 1, 0), makeWire('wc2', 3, 0, 3, 0)],
    },
    updatedAt: '2026-11-22T00:00:00.000Z',
  };

  // Level 2: custom_b uses custom_c
  const icB: SubcircuitDefinition = {
    id: asSubcircuitId('sub-b'),
    typeId: 'custom_b',
    name: 'Level B Buffer',
    inputs: [{ name: 'in', direction: 'input', x: asGridX(0), y: asGridY(0), bitWidth: 1 }],
    outputs: [{ name: 'out', direction: 'output', x: asGridX(6), y: asGridY(0), bitWidth: 1 }],
    schematic: {
      components: [
        makeComponent(1, 'port_input', 0, 0, 'in'),
        makeComponent(2, 'custom_c', 2, 0),
        makeComponent(3, 'custom_c', 4, 0),
        makeComponent(4, 'port_output', 6, 0, 'out'),
      ],
      wires: [
        makeWire('wb1', 1, 0, 2, 0),
        makeWire('wb2', 3, 0, 4, 0),
        makeWire('wb3', 5, 0, 5, 0),
      ],
    },
    updatedAt: '2026-11-22T00:00:00.000Z',
  };

  // Level 1: custom_a uses custom_b
  const icA: SubcircuitDefinition = {
    id: asSubcircuitId('sub-a'),
    typeId: 'custom_a',
    name: 'Level A Wrapper',
    inputs: [{ name: 'in', direction: 'input', x: asGridX(0), y: asGridY(0), bitWidth: 1 }],
    outputs: [{ name: 'out', direction: 'output', x: asGridX(4), y: asGridY(0), bitWidth: 1 }],
    schematic: {
      components: [
        makeComponent(1, 'port_input', 0, 0, 'in'),
        makeComponent(2, 'custom_b', 2, 0),
        makeComponent(3, 'port_output', 4, 0, 'out'),
      ],
      wires: [makeWire('wa1', 1, 0, 2, 0), makeWire('wa2', 3, 0, 3, 0)],
    },
    updatedAt: '2026-11-22T00:00:00.000Z',
  };

  const unusedIc = makeHalfAdderIc('sub-unused', 'custom_unused', 'Unused IC');
  return { icA, icB, icC, unusedIc };
}

describe('storage/bundle', () => {
  it('exports and re-imports transitive 3-level custom IC closure while excluding unused registry ICs', () => {
    const { icA, icB, icC, unusedIc } = makeThreeLevelIcHierarchy();
    const externalRegistry = new Map<string, SubcircuitDefinition>([
      [icB.typeId, icB],
      [icC.typeId, icC],
      [unusedIc.typeId, unusedIc],
    ]);

    const base = createEmptyProject('proj-nested', 'Nested IC Project', '2026-11-22T01:00:00.000Z');
    const project = {
      ...base,
      schematic: {
        components: [
          makeComponent(1, 'io_switch', 0, 0, 'IN', { defaultState: 1 }),
          makeComponent(2, 'custom_a', 2, 0, 'U1'),
          makeComponent(3, 'io_led', 4, 0, 'OUT', { color: 'green' }),
        ],
        wires: [makeWire('w-in', 1, 0, 2, 0), makeWire('w-out', 3, 0, 3, 0)],
      },
      customIcs: [icA],
    };

    const collected = collectTransitiveCustomIcs(project, (typeId) => externalRegistry.get(typeId));
    expect(collected.map((ic) => ic.typeId)).toEqual(['custom_a', 'custom_b', 'custom_c']);

    const jsonText = exportProjectBundle(project, (typeId) => externalRegistry.get(typeId), {
      exportedAt: '2026-11-22T05:00:00.000Z',
    });
    const rawBundle = JSON.parse(jsonText) as {
      format: string;
      schemaVersion: number;
      customIcs: readonly SubcircuitDefinition[];
    };
    expect(rawBundle.format).toBe(PROJECT_BUNDLE_FORMAT);
    expect(rawBundle.schemaVersion).toBe(STORAGE_SCHEMA_VERSION);
    expect(rawBundle.customIcs.map((ic) => ic.typeId)).toEqual([
      'custom_a',
      'custom_b',
      'custom_c',
    ]);

    const imported = importProjectBundle(jsonText);
    expect(imported.customIcs.map((ic) => ic.typeId)).toEqual(['custom_a', 'custom_b', 'custom_c']);

    const origCompiled = compileSchematic(project.schematic, {
      netlistGeneration: 1,
      customIcs: createCustomIcRegistry([icA, icB, icC]),
    });
    const importedCompiled = compileSchematic(imported.schematic, {
      netlistGeneration: 1,
      customIcs: createCustomIcRegistry(imported.customIcs),
    });

    expect(origCompiled.ok).toBe(true);
    expect(importedCompiled.ok).toBe(true);
    if (origCompiled.ok && importedCompiled.ok) {
      expect(importedCompiled.primitiveCount).toBe(origCompiled.primitiveCount);
      expect(importedCompiled.netlist.nodeCount).toBe(origCompiled.netlist.nodeCount);
      expect(importedCompiled.netlist.components.length).toBe(
        origCompiled.netlist.components.length,
      );
    }
  });

  it('rejects missing custom ICs and circular custom IC dependencies on export and import', () => {
    const base = createEmptyProject('proj-err', 'Broken IC Project', '2026-11-22T01:00:00.000Z');
    const missingRefProj = {
      ...base,
      schematic: {
        components: [makeComponent(1, 'custom_missing', 0, 0)],
        wires: [],
      },
    };
    expect(() => exportProjectBundle(missingRefProj, () => undefined)).toThrowError(StorageError);
    try {
      exportProjectBundle(missingRefProj, () => undefined);
    } catch (err) {
      expect((err as StorageError).code).toBe('MISSING_CUSTOM_IC_DEFINITION');
    }

    const cycleA: SubcircuitDefinition = {
      id: asSubcircuitId('cyc-a'),
      typeId: 'custom_cycle_a',
      name: 'Cycle A',
      inputs: [],
      outputs: [],
      schematic: {
        components: [makeComponent(1, 'custom_cycle_b', 0, 0)],
        wires: [],
      },
      updatedAt: '2026-11-22T00:00:00.000Z',
    };
    const cycleB: SubcircuitDefinition = {
      id: asSubcircuitId('cyc-b'),
      typeId: 'custom_cycle_b',
      name: 'Cycle B',
      inputs: [],
      outputs: [],
      schematic: {
        components: [makeComponent(1, 'custom_cycle_a', 0, 0)],
        wires: [],
      },
      updatedAt: '2026-11-22T00:00:00.000Z',
    };

    const cyclicProj = {
      ...base,
      schematic: {
        components: [makeComponent(1, 'custom_cycle_a', 0, 0)],
        wires: [],
      },
      customIcs: [cycleA, cycleB],
    };

    try {
      exportProjectBundle(cyclicProj, () => undefined);
      expect.unreachable('Expected SUBCIRCUIT_CYCLE error');
    } catch (err) {
      expect(err).toBeInstanceOf(StorageError);
      expect((err as StorageError).code).toBe('SUBCIRCUIT_CYCLE');
      expect((err as StorageError).cycle).toBeDefined();
    }

    // Crafted cyclic bundle JSON must also be rejected on import
    const craftedCyclicBundle = JSON.stringify({
      format: PROJECT_BUNDLE_FORMAT,
      schemaVersion: STORAGE_SCHEMA_VERSION,
      exportedAt: '2026-11-22T00:00:00.000Z',
      project: { ...cyclicProj, customIcs: [] },
      customIcs: [cycleA, cycleB],
    });
    try {
      importProjectBundle(craftedCyclicBundle);
      expect.unreachable('Expected SUBCIRCUIT_CYCLE on import');
    } catch (err) {
      expect((err as StorageError).code).toBe('SUBCIRCUIT_CYCLE');
    }
  });

  it('rejects malformed JSON, invalid bundle envelopes, and invalid schematic payloads on import', () => {
    expect(() => importProjectBundle('{invalid')).toThrowError(StorageError);

    expect(() =>
      importProjectBundle(
        JSON.stringify({
          format: 'wrong-format',
          schemaVersion: 1,
          exportedAt: '2026-11-22T00:00:00.000Z',
          project: createEmptyProject('p1', 'P1'),
          customIcs: [],
        }),
      ),
    ).toThrowError(StorageError);

    expect(() =>
      importProjectBundle(
        JSON.stringify({
          format: PROJECT_BUNDLE_FORMAT,
          schemaVersion: 2,
          exportedAt: '2026-11-22T00:00:00.000Z',
          project: createEmptyProject('p1', 'P1'),
          customIcs: [],
        }),
      ),
    ).toThrowError(StorageError);

    // Missing custom IC referenced in bundle project
    const base = createEmptyProject('p-miss', 'Missing IC', '2026-11-22T00:00:00.000Z');
    expect(() =>
      importProjectBundle(
        JSON.stringify({
          format: PROJECT_BUNDLE_FORMAT,
          schemaVersion: 1,
          exportedAt: '2026-11-22T00:00:00.000Z',
          project: {
            ...base,
            schematic: {
              components: [makeComponent(1, 'custom_ghost', 0, 0)],
              wires: [],
            },
          },
          customIcs: [],
        }),
      ),
    ).toThrowError(StorageError);
  });

  it('resolves project ID, title, SubcircuitId, and custom_* typeId collisions across root and nested schematics', () => {
    const { icA, icB, icC } = makeThreeLevelIcHierarchy();
    const base = createEmptyProject('proj-1', 'My Circuit', '2026-11-22T01:00:00.000Z');
    const project = {
      ...base,
      schematic: {
        components: [makeComponent(1, 'custom_a', 2, 0)],
        wires: [],
      },
      customIcs: [icA, icB, icC],
    };

    const jsonText = exportProjectBundle(project, () => undefined, {
      exportedAt: '2026-11-22T02:00:00.000Z',
    });

    const imported = importProjectBundle(jsonText, {
      backend: 'indexeddb',
      existingProjectIds: new Set(['proj-1']),
      existingProjectTitles: new Set(['My Circuit', 'My Circuit (Imported)']),
      existingCustomIcTypeIds: new Set<CustomComponentTypeId>(['custom_b', 'custom_c']),
      existingSubcircuitIds: new Set([icB.id]),
      generateId: (() => {
        let seq = 1;
        return () => `generated-${seq++}`;
      })(),
      now: () => '2026-11-22T03:00:00.000Z',
    });

    expect(imported.id).toBe('generated-1');
    expect(imported.title).toBe('My Circuit (Imported 2)');
    expect(imported.updatedAt).toBe('2026-11-22T03:00:00.000Z');
    expect(imported.backend).toBe('indexeddb');

    const importedTypes = imported.customIcs.map((ic) => ic.typeId);
    expect(importedTypes).toEqual(['custom_a', 'custom_b_2', 'custom_c_2']);

    const importedIcA = imported.customIcs.find((ic) => ic.typeId === 'custom_a');
    expect(importedIcA?.schematic.components.find((c) => c.id === 2)?.typeId).toBe('custom_b_2');

    const importedIcB = imported.customIcs.find((ic) => ic.typeId === 'custom_b_2');
    expect(importedIcB?.id).toBe('generated-2');
    expect(importedIcB?.schematic.components.find((c) => c.id === 2)?.typeId).toBe('custom_c_2');
    expect(importedIcB?.schematic.components.find((c) => c.id === 3)?.typeId).toBe('custom_c_2');

    // Remapped schematic & nested ICs must still compile cleanly!
    const compiled = compileSchematic(imported.schematic, {
      netlistGeneration: 1,
      customIcs: createCustomIcRegistry(imported.customIcs),
    });
    expect(compiled.ok).toBe(true);
  });

  it('rejects bundled custom ICs with mismatched port markers, duplicate port names, or duplicate SubcircuitIds', () => {
    const base = createEmptyProject('proj-bad-ic', 'Bad IC', '2026-11-22T00:00:00.000Z');
    const validHa = makeHalfAdderIc('sub-1', 'custom_ha', 'Half Adder');

    // 1. Declared inputs/outputs do not match ic.schematic port markers
    const badPortMarkersBundle = JSON.stringify({
      format: PROJECT_BUNDLE_FORMAT,
      schemaVersion: STORAGE_SCHEMA_VERSION,
      exportedAt: '2026-11-22T00:00:00.000Z',
      project: { ...base, customIcs: [] },
      customIcs: [
        {
          ...validHa,
          schematic: {
            components: [makeComponent(1, 'gate_not', 2, 0)],
            wires: [],
          },
        },
      ],
    });
    expect(() => importProjectBundle(badPortMarkersBundle)).toThrowError(StorageError);

    // 2. Swapped/mismatched port name vs schematic marker
    const wrongPortNameBundle = JSON.stringify({
      format: PROJECT_BUNDLE_FORMAT,
      schemaVersion: STORAGE_SCHEMA_VERSION,
      exportedAt: '2026-11-22T00:00:00.000Z',
      project: { ...base, customIcs: [] },
      customIcs: [
        {
          ...validHa,
          inputs: [
            { name: 'wrong_name', direction: 'input', x: asGridX(0), y: asGridY(0), bitWidth: 1 },
            { name: 'b', direction: 'input', x: asGridX(0), y: asGridY(2), bitWidth: 1 },
          ],
        },
      ],
    });
    expect(() => importProjectBundle(wrongPortNameBundle)).toThrowError(StorageError);

    // 3. Duplicate SubcircuitId across bundle.customIcs
    const dupSubIdInBundle = JSON.stringify({
      format: PROJECT_BUNDLE_FORMAT,
      schemaVersion: STORAGE_SCHEMA_VERSION,
      exportedAt: '2026-11-22T00:00:00.000Z',
      project: { ...base, customIcs: [] },
      customIcs: [
        makeHalfAdderIc('dup-sub', 'custom_ha_1', 'HA 1'),
        makeHalfAdderIc('dup-sub', 'custom_ha_2', 'HA 2'),
      ],
    });
    expect(() => importProjectBundle(dupSubIdInBundle)).toThrowError(StorageError);

    // 4. Duplicate SubcircuitId between bundle.project.customIcs and bundle.customIcs
    const dupSubIdCross = JSON.stringify({
      format: PROJECT_BUNDLE_FORMAT,
      schemaVersion: STORAGE_SCHEMA_VERSION,
      exportedAt: '2026-11-22T00:00:00.000Z',
      project: {
        ...base,
        customIcs: [makeHalfAdderIc('dup-sub', 'custom_ha_1', 'HA 1')],
      },
      customIcs: [makeHalfAdderIc('dup-sub', 'custom_ha_2', 'HA 2')],
    });
    expect(() => importProjectBundle(dupSubIdCross)).toThrowError(StorageError);
  });

  it('round-trips mem_rw_64k initialChunks in ProjectBundleV1 at root and inside Custom IC and rejects tampered bundles', () => {
    const romIc: SubcircuitDefinition = {
      id: asSubcircuitId('ic-rom-wrap'),
      typeId: 'custom_rom_wrap',
      name: 'ROM Wrapper',
      inputs: [{ name: 'clk', direction: 'input', x: asGridX(0), y: asGridY(0), bitWidth: 1 }],
      outputs: [{ name: 'd0', direction: 'output', x: asGridX(10), y: asGridY(0), bitWidth: 1 }],
      schematic: {
        components: [
          makeComponent(1, 'port_input', 0, 0, 'clk'),
          makeComponent(2, 'mem_rw_64k', 2, 0, 'INNER_ROM', {
            readOnly: true,
            initialChunks: [{ offset: 0, dataB64: 'SGVsbG8=' }],
          }),
          makeComponent(3, 'port_output', 10, 0, 'd0'),
        ],
        wires: [],
      },
      updatedAt: '2026-11-26T00:00:00.000Z',
    };

    const base = createEmptyProject('proj-mem', 'Memory Bundle', '2026-11-26T00:00:00.000Z');
    const project = {
      ...base,
      schematic: {
        components: [
          makeComponent(1, 'mem_rw_64k', 0, 0, 'MAIN_ROM', {
            readOnly: true,
            initialChunks: [{ offset: 0, dataB64: 'SGVsbG8gV29ybGQgICAgIP8=' }],
          }),
          makeComponent(2, 'custom_rom_wrap', 12, 0, 'U1'),
        ],
        wires: [],
      },
      customIcs: [romIc],
    };

    const jsonText = exportProjectBundle(project, () => undefined, {
      exportedAt: '2026-11-26T01:00:00.000Z',
    });
    const imported = importProjectBundle(jsonText);

    expect(imported.schematic.components[0]?.params).toEqual({
      readOnly: true,
      initialChunks: [{ offset: 0, dataB64: 'SGVsbG8gV29ybGQgICAgIP8=' }],
    });
    expect(imported.customIcs[0]?.schematic.components[1]?.params).toEqual({
      readOnly: true,
      initialChunks: [{ offset: 0, dataB64: 'SGVsbG8=' }],
    });

    const compiled = compileSchematic(imported.schematic, {
      netlistGeneration: 1,
      customIcs: createCustomIcRegistry(imported.customIcs),
    });
    expect(compiled.ok).toBe(true);
    if (compiled.ok) {
      expect(compiled.primitiveCount).toBe(2);
      expect(compiled.netlist.components[0]?.params).toEqual({
        readOnly: true,
        initialChunks: [{ offset: 0, dataB64: 'SGVsbG8gV29ybGQgICAgIP8=' }],
      });
      expect(compiled.netlist.components[1]?.params).toEqual({
        readOnly: true,
        initialChunks: [{ offset: 0, dataB64: 'SGVsbG8=' }],
      });
    }

    // Tampered bundle with overlapping or non-canonical initialChunks must be rejected
    const parsedBundle = JSON.parse(jsonText) as Record<string, unknown>;
    const tamperedOverlapping = structuredClone(parsedBundle) as {
      project: { schematic: { components: Array<{ params: unknown }> } };
    };
    const firstComp = tamperedOverlapping.project.schematic.components[0];
    if (firstComp) {
      firstComp.params = {
        readOnly: true,
        initialChunks: [
          { offset: 0, dataB64: 'AQI=' },
          { offset: 1, dataB64: 'Aw==' },
        ],
      };
    }
    expect(() => importProjectBundle(JSON.stringify(tamperedOverlapping))).toThrowError(
      StorageError,
    );

    const tamperedNonCanonical = structuredClone(parsedBundle) as {
      project: { schematic: { components: Array<{ params: unknown }> } };
    };
    const firstComp2 = tamperedNonCanonical.project.schematic.components[0];
    if (firstComp2) {
      firstComp2.params = {
        readOnly: true,
        initialChunks: [{ offset: 0, dataB64: 'AB==' }],
      };
    }
    expect(() => importProjectBundle(JSON.stringify(tamperedNonCanonical))).toThrowError(
      StorageError,
    );
  });
});
