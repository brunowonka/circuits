import { describe, expect, it } from 'vitest';
import {
  MAX_SAFE_COMPONENT_ID,
  asComponentId,
  asGridX,
  asGridY,
  asSubcircuitId,
  createEmptyProject,
} from '../core';
import {
  StorageError,
  fromCustomIcRegistry,
  parseProjectDocument,
  summarizeProject,
  toCustomIcRegistry,
  toPlainProjectDocument,
} from './index';
import { makeComponent, makeHalfAdderIc, makeSampleProject, makeWire } from './storageTestHelpers';

describe('storage/codec', () => {
  it('round-trips a full project with custom ICs and CustomIcRegistry through JSON', () => {
    const project = makeSampleProject('p-roundtrip', 'Adder Project');
    const serialized = JSON.stringify(project);
    const parsed = parseProjectDocument(JSON.parse(serialized));

    expect(parsed).toEqual(project);

    const registry = toCustomIcRegistry(parsed);
    expect(registry.size).toBe(1);
    expect(registry.get('custom_half_adder')?.name).toBe('Half Adder');
    expect(fromCustomIcRegistry(registry)).toEqual(project.customIcs);

    const summary = summarizeProject(parsed, 'indexeddb');
    expect(summary).toEqual({
      id: 'p-roundtrip',
      title: 'Adder Project',
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
      componentCount: 3,
      wireCount: 1,
      customIcCount: 1,
      backend: 'indexeddb',
    });
  });

  it('strips Proxy wrappers, backend metadata, and undefined optional keys', () => {
    const base = makeSampleProject('p-proxy', 'Proxy Test');
    const compWithNegZero = makeComponent(10, 'io_clock', -0, -0, 'CLK', {
      halfPeriodTicks: 5,
    });
    const compWithNegZeroState = makeComponent(11, 'io_switch', 2, 2, 'SW', {
      defaultState: -0 as 0,
    });
    const rawWithUndefinedParams = {
      ...base,
      backend: 'localstorage' as const,
      schematic: {
        ...base.schematic,
        components: [
          new Proxy(
            {
              ...compWithNegZero,
              params: {
                halfPeriodTicks: 5,
                defaultState: undefined,
                color: undefined,
              },
            },
            {},
          ),
          compWithNegZeroState,
        ],
      },
    };
    const proxied = new Proxy(rawWithUndefinedParams, {});

    const plain = toPlainProjectDocument(
      proxied as unknown as Parameters<typeof toPlainProjectDocument>[0],
    );
    expect('backend' in plain).toBe(false);
    const comp = plain.schematic.components[0];
    expect(comp).toBeDefined();
    expect(Object.is(comp?.x, 0)).toBe(true);
    expect(Object.is(comp?.y, 0)).toBe(true);
    expect(comp?.params).toEqual({ halfPeriodTicks: 5 });
    expect(Object.hasOwn(comp?.params ?? {}, 'defaultState')).toBe(false);
    expect(Object.hasOwn(comp?.params ?? {}, 'color')).toBe(false);
    expect(Object.is(plain.schematic.components[1]?.params.defaultState, 0)).toBe(true);

    expect(() => structuredClone(plain)).not.toThrow();
  });

  it('accepts ComponentId boundaries at 1 and MAX_SAFE_COMPONENT_ID and rejects out-of-range IDs', () => {
    const valid = createEmptyProject('p-bounds', 'Bounds', '2026-11-22T00:00:00.000Z');
    const boundaryProject = {
      ...valid,
      schematic: {
        components: [
          makeComponent(1, 'gate_not', 0, 0),
          {
            id: asComponentId(MAX_SAFE_COMPONENT_ID),
            typeId: 'gate_and' as const,
            x: asGridX(2),
            y: asGridY(2),
            rotation: 90 as const,
            label: '',
            params: {},
          },
        ],
        wires: [],
      },
    };
    const parsed = parseProjectDocument(boundaryProject);
    expect(parsed.schematic.components[1]?.id).toBe(MAX_SAFE_COMPONENT_ID);

    for (const badId of [0, -1, 1.5, MAX_SAFE_COMPONENT_ID + 1, Number.NaN]) {
      const badPayload = {
        ...valid,
        schematic: {
          components: [
            { id: badId, typeId: 'gate_not', x: 0, y: 0, rotation: 0, label: '', params: {} },
          ],
          wires: [],
        },
      };
      expect(() => parseProjectDocument(badPayload)).toThrow(StorageError);
    }
  });

  it('rejects duplicate ComponentId, duplicate WireId, non-1 bitWidth, and invalid params or rotations', () => {
    const valid = createEmptyProject('p-invalid', 'Invalid', '2026-11-22T00:00:00.000Z');

    // Duplicate ComponentId
    expect(() =>
      parseProjectDocument({
        ...valid,
        schematic: {
          components: [makeComponent(1, 'gate_not', 0, 0), makeComponent(1, 'gate_and', 4, 0)],
          wires: [],
        },
      }),
    ).toThrow(StorageError);

    // Duplicate WireId
    expect(() =>
      parseProjectDocument({
        ...valid,
        schematic: {
          components: [],
          wires: [makeWire('w1', 0, 0, 2, 0), makeWire('w1', 2, 0, 4, 0)],
        },
      }),
    ).toThrow(StorageError);

    // Invalid bitWidth
    expect(() =>
      parseProjectDocument({
        ...valid,
        schematic: {
          components: [],
          wires: [{ id: 'w1', x1: 0, y1: 0, x2: 2, y2: 0, bitWidth: 2 }],
        },
      }),
    ).toThrow(StorageError);

    // Invalid rotation
    expect(() =>
      parseProjectDocument({
        ...valid,
        schematic: {
          components: [
            { id: 1, typeId: 'gate_not', x: 0, y: 0, rotation: 45, label: '', params: {} },
          ],
          wires: [],
        },
      }),
    ).toThrow(StorageError);

    // Invalid clock halfPeriodTicks
    expect(() =>
      parseProjectDocument({
        ...valid,
        schematic: {
          components: [
            {
              id: 1,
              typeId: 'io_clock',
              x: 0,
              y: 0,
              rotation: 0,
              label: '',
              params: { halfPeriodTicks: 0 },
            },
          ],
          wires: [],
        },
      }),
    ).toThrow(StorageError);

    // Invalid LED color
    expect(() =>
      parseProjectDocument({
        ...valid,
        schematic: {
          components: [
            {
              id: 1,
              typeId: 'io_led',
              x: 0,
              y: 0,
              rotation: 0,
              label: '',
              params: { color: 'purple' },
            },
          ],
          wires: [],
        },
      }),
    ).toThrow(StorageError);

    // Wrong schemaVersion
    expect(() => parseProjectDocument({ ...valid, schemaVersion: 2 })).toThrow(StorageError);

    // Duplicate custom IC typeId
    expect(() =>
      parseProjectDocument({
        ...valid,
        customIcs: [makeHalfAdderIc('ic1'), makeHalfAdderIc('ic2')],
      }),
    ).toThrow(StorageError);

    // Duplicate SubcircuitId with distinct typeIds
    expect(() =>
      parseProjectDocument({
        ...valid,
        customIcs: [
          makeHalfAdderIc('dup-sub-id', 'custom_ha_1', 'HA 1'),
          makeHalfAdderIc('dup-sub-id', 'custom_ha_2', 'HA 2'),
        ],
      }),
    ).toThrow(StorageError);

    // Mismatched SubcircuitDefinition ports vs schematic port markers
    const ha = makeHalfAdderIc();
    expect(() =>
      parseProjectDocument({
        ...valid,
        customIcs: [
          {
            ...ha,
            id: asSubcircuitId('bad-ports'),
            schematic: {
              components: [makeComponent(1, 'gate_not', 2, 0)],
              wires: [],
            },
          },
        ],
      }),
    ).toThrow(StorageError);

    // Duplicate port marker names inside SubcircuitDefinition schematic
    expect(() =>
      parseProjectDocument({
        ...valid,
        customIcs: [
          {
            ...ha,
            id: asSubcircuitId('dup-port-names'),
            inputs: [
              { name: 'x', direction: 'input', x: asGridX(0), y: asGridY(0), bitWidth: 1 },
              { name: 'x', direction: 'input', x: asGridX(0), y: asGridY(2), bitWidth: 1 },
            ],
            outputs: [],
            schematic: {
              components: [
                makeComponent(1, 'port_input', 0, 0, 'x'),
                makeComponent(2, 'port_input', 0, 2, 'x'),
              ],
              wires: [],
            },
          },
        ],
      }),
    ).toThrow(StorageError);
  });
});
