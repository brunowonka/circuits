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

  it('round-trips COMP-011..COMP-021 and validates value, radix, signed, and activeLow params', () => {
    const base = createEmptyProject('p-expanded', 'Expanded Library', '2026-11-25T00:00:00.000Z');
    const expanded = {
      ...base,
      schematic: {
        components: [
          makeComponent(1, 'ff_d', 0, 0),
          makeComponent(2, 'ff_sr', 4, 0),
          makeComponent(3, 'ff_jk', 8, 0),
          makeComponent(4, 'ff_t', 12, 0),
          makeComponent(5, 'seq_latch_8', 16, 0),
          makeComponent(6, 'seq_counter_8', 22, 0),
          makeComponent(7, 'arith_adder_8', 28, 0),
          makeComponent(8, 'io_input_8', 0, 12, 'IN8', { value: 172, radix: 'hex' }),
          makeComponent(9, 'io_7seg', 8, 12, 'SEG', { color: 'green', activeLow: true }),
          makeComponent(10, 'io_color_led', 16, 12),
          makeComponent(11, 'io_scope_8', 22, 12, 'SC', { radix: 'bin', signed: true }),
          makeComponent(12, 'io_input_8', 0, 24, 'ZERO', { value: -0, radix: 'dec' }),
        ],
        wires: [],
      },
    };

    const parsed = parseProjectDocument(JSON.parse(JSON.stringify(expanded)));
    expect(parsed.schematic.components).toHaveLength(12);
    expect(parsed.schematic.components[7]?.params).toEqual({ value: 172, radix: 'hex' });
    expect(parsed.schematic.components[8]?.params).toEqual({ color: 'green', activeLow: true });
    expect(parsed.schematic.components[10]?.params).toEqual({ radix: 'bin', signed: true });

    const comp11 = expanded.schematic.components[11];
    if (comp11 === undefined) {
      throw new Error('Expected component at index 11');
    }
    const plain = toPlainProjectDocument({
      ...expanded,
      schematic: {
        components: [
          {
            ...comp11,
            params: { value: -0, radix: undefined, signed: undefined, activeLow: undefined },
          },
        ],
        wires: [],
      },
    } as unknown as Parameters<typeof toPlainProjectDocument>[0]);
    const zeroComp = plain.schematic.components[0];
    expect(Object.is(zeroComp?.params.value, 0)).toBe(true);
    expect(Object.hasOwn(zeroComp?.params ?? {}, 'radix')).toBe(false);
    expect(Object.hasOwn(zeroComp?.params ?? {}, 'signed')).toBe(false);
    expect(Object.hasOwn(zeroComp?.params ?? {}, 'activeLow')).toBe(false);

    const expectBadParams = (params: unknown) => {
      expect(() =>
        parseProjectDocument({
          ...base,
          schematic: {
            components: [
              {
                id: 1,
                typeId: 'io_input_8',
                x: 0,
                y: 0,
                rotation: 0,
                label: '',
                params,
              },
            ],
            wires: [],
          },
        }),
      ).toThrow(StorageError);
    };

    for (const badValue of [-1, 256, 1.5, Number.NaN, '42', null]) {
      expectBadParams({ value: badValue });
    }
    for (const badRadix of ['oct', 16, null]) {
      expectBadParams({ radix: badRadix });
    }
    for (const badBool of ['true', 1, null]) {
      expectBadParams({ signed: badBool });
      expectBadParams({ activeLow: badBool });
    }
  });

  it('round-trips anno_box and anno_label in root and custom ICs and rejects invalid annotation params', () => {
    const base = createEmptyProject('p-anno', 'Annotations', '2026-11-25T00:00:00.000Z');
    const ha = makeHalfAdderIc('ic-anno', 'custom_anno_ic', 'Annotated IC');
    const annotatedIc = {
      ...ha,
      schematic: {
        ...ha.schematic,
        components: [
          ...ha.schematic.components,
          makeComponent(10, 'anno_box', 0, 0, 'Inner Group', {
            width: 6,
            height: 4,
            lineStyle: 'solid',
          }),
          makeComponent(11, 'anno_label', 2, 2, 'Inner Note', { fontSize: 'sm' }),
        ],
      },
    };

    const project = {
      ...base,
      schematic: {
        components: [
          makeComponent(1, 'anno_box', 0, 0, 'Min Box', {
            width: 2,
            height: 2,
            lineStyle: 'dashed',
          }),
          makeComponent(2, 'anno_box', 10, 10, 'Max Box', {
            width: 100,
            height: 100,
            lineStyle: 'solid',
          }),
          makeComponent(3, 'anno_label', 4, 4, 'Small', { fontSize: 'sm' }),
          makeComponent(4, 'anno_label', 4, 6, 'Medium', { fontSize: 'md' }),
          makeComponent(5, 'anno_label', 4, 8, 'Large', { fontSize: 'lg' }),
          makeComponent(6, 'anno_label', 4, 10, 'Empty Params', {}),
        ],
        wires: [],
      },
      customIcs: [annotatedIc],
    };

    const parsed = parseProjectDocument(JSON.parse(JSON.stringify(project)));
    expect(parsed).toEqual(project);
    expect(parsed.schemaVersion).toBe(1);

    // Undefined keys stripped and structuredClone-safe
    const plain = toPlainProjectDocument({
      ...base,
      schematic: {
        components: [
          {
            ...makeComponent(1, 'anno_box', 0, 0, 'Group'),
            params: {
              width: 8,
              height: undefined,
              lineStyle: undefined,
              fontSize: undefined,
            },
          },
        ],
        wires: [],
      },
    } as unknown as Parameters<typeof toPlainProjectDocument>[0]);
    const comp0 = plain.schematic.components[0];
    expect(comp0?.params).toEqual({ width: 8 });
    expect(Object.hasOwn(comp0?.params ?? {}, 'height')).toBe(false);
    expect(Object.hasOwn(comp0?.params ?? {}, 'lineStyle')).toBe(false);
    expect(Object.hasOwn(comp0?.params ?? {}, 'fontSize')).toBe(false);
    expect(() => structuredClone(plain)).not.toThrow();

    // Unknown anno_* typeId rejected with StorageError('INVALID_PROJECT_DATA')
    try {
      parseProjectDocument({
        ...base,
        schematic: {
          components: [
            { id: 1, typeId: 'anno_circle', x: 0, y: 0, rotation: 0, label: '', params: {} },
          ],
          wires: [],
        },
      });
      throw new Error('Expected unknown annotation typeId to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(StorageError);
      expect((err as StorageError).code).toBe('INVALID_PROJECT_DATA');
    }

    const expectBadAnnoParams = (typeId: 'anno_box' | 'anno_label', params: unknown) => {
      try {
        parseProjectDocument({
          ...base,
          schematic: {
            components: [{ id: 1, typeId, x: 0, y: 0, rotation: 0, label: '', params }],
            wires: [],
          },
        });
        throw new Error(`Expected invalid params ${JSON.stringify(params)} to throw`);
      } catch (err) {
        expect(err).toBeInstanceOf(StorageError);
        expect((err as StorageError).code).toBe('INVALID_PROJECT_DATA');
      }
    };

    for (const badDim of [1, 0, -4, 101, 4.5, Number.NaN, '8', null]) {
      expectBadAnnoParams('anno_box', { width: badDim });
      expectBadAnnoParams('anno_box', { height: badDim });
    }
    for (const badLineStyle of ['dotted', 'DOUBLE', '', 123, null]) {
      expectBadAnnoParams('anno_box', { lineStyle: badLineStyle });
    }
    for (const badFontSize of ['xl', 'xs', 14, '', null]) {
      expectBadAnnoParams('anno_label', { fontSize: badFontSize });
    }

    // Upright 0 deg invariant: non-zero rotations rejected for annotations in root and Custom ICs
    for (const typeId of ['anno_box', 'anno_label'] as const) {
      const validParams =
        typeId === 'anno_box'
          ? { width: 8, height: 6, lineStyle: 'dashed' as const }
          : { fontSize: 'md' as const };
      for (const badRotation of [90, 180, 270] as const) {
        try {
          parseProjectDocument({
            ...base,
            schematic: {
              components: [
                {
                  id: 1,
                  typeId,
                  x: 0,
                  y: 0,
                  rotation: badRotation,
                  label: 'A',
                  params: validParams,
                },
              ],
              wires: [],
            },
          });
          throw new Error(`Expected root ${typeId} rotation ${badRotation} to throw`);
        } catch (err) {
          expect(err).toBeInstanceOf(StorageError);
          expect((err as StorageError).code).toBe('INVALID_PROJECT_DATA');
        }

        try {
          parseProjectDocument({
            ...base,
            customIcs: [
              {
                ...ha,
                id: asSubcircuitId(`ic-rot-${typeId}-${badRotation}`),
                typeId: `custom_rot_${typeId}_${badRotation}`,
                schematic: {
                  ...ha.schematic,
                  components: [
                    ...ha.schematic.components,
                    {
                      id: 10,
                      typeId,
                      x: 0,
                      y: 0,
                      rotation: badRotation,
                      label: 'A',
                      params: validParams,
                    },
                  ],
                },
              },
            ],
          });
          throw new Error(`Expected Custom IC ${typeId} rotation ${badRotation} to throw`);
        } catch (err) {
          expect(err).toBeInstanceOf(StorageError);
          expect((err as StorageError).code).toBe('INVALID_PROJECT_DATA');
        }
      }
    }
  });
});
