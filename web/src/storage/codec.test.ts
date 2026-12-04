import { describe, expect, it } from 'vitest';
import {
  MAX_NOTE_TEXT_LENGTH,
  MAX_SAFE_COMPONENT_ID,
  asComponentId,
  asGridX,
  asGridY,
  asSubcircuitId,
  createEmptyProject,
  encodeBase64,
  mergeComponentParams,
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

    const summary = summarizeProject(parsed);
    expect(summary).toEqual({
      id: 'p-roundtrip',
      title: 'Adder Project',
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
      componentCount: 3,
      wireCount: 1,
      customIcCount: 1,
    });
  });

  it('strips Proxy wrappers, transient legacy metadata, and undefined optional keys', () => {
    const base = makeSampleProject('p-proxy', 'Proxy Test');
    const compWithNegZero = makeComponent(10, 'io_clock', -0, -0, 'CLK', {
      halfPeriodTicks: 5,
    });
    const compWithNegZeroState = makeComponent(11, 'io_switch', 2, 2, 'SW', {
      defaultState: -0 as 0,
    });
    const rawWithUndefinedParams = {
      ...base,
      backend: 'legacy',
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

  it('round-trips anno_note and anno_inline_note, normalizes text, preserves schemaVersion 1 compatibility, and validates text/rotation constraints', () => {
    const base = createEmptyProject('p-notes', 'Multiline Notes', '2026-11-29T00:00:00.000Z');
    const ha = makeHalfAdderIc('ic-notes', 'custom_noted_ic', 'Noted IC');
    const notedIc = {
      ...ha,
      schematic: {
        ...ha.schematic,
        components: [
          ...ha.schematic.components,
          makeComponent(10, 'anno_note', 0, 4, 'IC Note', { text: 'Note line 1\nNote line 2' }),
          makeComponent(11, 'anno_inline_note', 4, 0, 'IC Inline', {
            width: 12,
            height: 6,
            lineStyle: 'dashed',
            fontSize: 'sm',
            text: 'Inline line 1\n\tIndented',
          }),
        ],
      },
    };

    const maxLenText = 'a'.repeat(MAX_NOTE_TEXT_LENGTH);
    const project = {
      ...base,
      schematic: {
        components: [
          makeComponent(1, 'anno_note', 2, 2, 'Compact', { text: 'Alpha\nBeta' }),
          makeComponent(2, 'anno_note', 6, 2, 'Empty', { text: '' }),
          makeComponent(3, 'anno_note', 10, 2, 'Legacy No Text', {}),
          makeComponent(4, 'anno_inline_note', 0, 10, 'Opcode Ref', {
            width: 18,
            height: 10,
            lineStyle: 'solid',
            fontSize: 'sm',
            text: '000 ADD : A + B\n001 SUB : A - B',
          }),
          makeComponent(5, 'anno_inline_note', 20, 10, 'Max Boundary', {
            width: 10,
            height: 6,
            lineStyle: 'dashed',
            fontSize: 'lg',
            text: maxLenText,
          }),
        ],
        wires: [],
      },
      customIcs: [notedIc],
    };

    const parsed = parseProjectDocument(JSON.parse(JSON.stringify(project)));
    expect(parsed).toEqual(project);
    expect(parsed.schemaVersion).toBe(1);
    expect(Object.hasOwn(parsed.schematic.components[2]?.params ?? {}, 'text')).toBe(false);
    expect(Object.hasOwn(parsed.schematic.components[1]?.params ?? {}, 'text')).toBe(true);
    expect(parsed.schematic.components[1]?.params.text).toBe('');

    // Legacy project without params.text on anno_box / anno_label loads cleanly
    const legacyParsed = parseProjectDocument({
      ...base,
      schematic: {
        components: [
          makeComponent(1, 'anno_box', 0, 0, 'Box', { width: 8, height: 6, lineStyle: 'dashed' }),
          makeComponent(2, 'anno_label', 2, 2, 'Label', { fontSize: 'md' }),
        ],
        wires: [],
      },
    });
    expect(Object.hasOwn(legacyParsed.schematic.components[0]?.params ?? {}, 'text')).toBe(false);
    expect(Object.hasOwn(legacyParsed.schematic.components[1]?.params ?? {}, 'text')).toBe(false);

    // Normalizes CRLF/CR -> LF and strips forbidden ASCII control chars while keeping \t and \n
    const normalizedParsed = parseProjectDocument({
      ...base,
      schematic: {
        components: [
          makeComponent(1, 'anno_note', 0, 0, 'Norm', {
            text: 'A\r\n\tB\rC\u0000\u0008\u000b\u000c\u001f\u007fD',
          }),
        ],
        wires: [],
      },
    });
    expect(normalizedParsed.schematic.components[0]?.params.text).toBe('A\n\tB\nCD');

    // Round-trips mergeComponentParams-truncated surrogate-pair strings through parseProjectDocument cleanly
    const truncatedStraddling = mergeComponentParams(
      {},
      { text: `${'a'.repeat(MAX_NOTE_TEXT_LENGTH - 1)}😀` },
    );
    const truncatedDoublePair = mergeComponentParams(
      { width: 10, height: 6, lineStyle: 'dashed', fontSize: 'sm' },
      { text: `${'a'.repeat(MAX_NOTE_TEXT_LENGTH - 2)}😀😀` },
    );
    const roundTrippedTruncated = parseProjectDocument(
      JSON.parse(
        JSON.stringify({
          ...base,
          schematic: {
            components: [
              makeComponent(1, 'anno_note', 0, 0, 'Straddling', truncatedStraddling),
              makeComponent(2, 'anno_inline_note', 4, 0, 'Double Pair', truncatedDoublePair),
            ],
            wires: [],
          },
        }),
      ),
    );
    expect(roundTrippedTruncated.schematic.components[0]?.params.text).toBe(
      'a'.repeat(MAX_NOTE_TEXT_LENGTH - 1),
    );
    expect(roundTrippedTruncated.schematic.components[1]?.params.text).toBe(
      `${'a'.repeat(MAX_NOTE_TEXT_LENGTH - 2)}😀`,
    );
    expect(() =>
      encodeURIComponent(roundTrippedTruncated.schematic.components[0]?.params.text ?? ''),
    ).not.toThrow();
    expect(() =>
      encodeURIComponent(roundTrippedTruncated.schematic.components[1]?.params.text ?? ''),
    ).not.toThrow();

    // toPlainProjectDocument omits undefined text and keeps empty ''
    const plain = toPlainProjectDocument({
      ...base,
      schematic: {
        components: [
          {
            ...makeComponent(1, 'anno_note', 0, 0, 'Undef'),
            params: { text: undefined },
          },
          makeComponent(2, 'anno_note', 4, 0, 'Empty', { text: '' }),
        ],
        wires: [],
      },
    } as unknown as Parameters<typeof toPlainProjectDocument>[0]);
    expect(plain.schematic.components[0]?.params).toEqual({});
    expect(Object.hasOwn(plain.schematic.components[0]?.params ?? {}, 'text')).toBe(false);
    expect(plain.schematic.components[1]?.params).toEqual({ text: '' });
    expect(() => structuredClone(plain)).not.toThrow();

    // Reject non-string params.text
    for (const badText of [null, 123, {}, [], true]) {
      try {
        parseProjectDocument({
          ...base,
          schematic: {
            components: [
              {
                id: 1,
                typeId: 'anno_note',
                x: 0,
                y: 0,
                rotation: 0,
                label: 'Bad',
                params: { text: badText },
              },
            ],
            wires: [],
          },
        });
        throw new Error(`Expected non-string text ${String(badText)} to throw`);
      } catch (err) {
        expect(err).toBeInstanceOf(StorageError);
        expect((err as StorageError).code).toBe('INVALID_PROJECT_DATA');
      }
    }

    // Reject params.text exceeding MAX_NOTE_TEXT_LENGTH after normalization
    try {
      parseProjectDocument({
        ...base,
        schematic: {
          components: [
            makeComponent(1, 'anno_inline_note', 0, 0, 'Too Long', {
              width: 10,
              height: 6,
              lineStyle: 'dashed',
              fontSize: 'sm',
              text: 'a'.repeat(MAX_NOTE_TEXT_LENGTH + 1),
            }),
          ],
          wires: [],
        },
      });
      throw new Error('Expected overlong params.text to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(StorageError);
      expect((err as StorageError).code).toBe('INVALID_PROJECT_DATA');
    }

    // Upright 0 deg invariant for anno_note and anno_inline_note in root and Custom ICs
    for (const typeId of ['anno_note', 'anno_inline_note'] as const) {
      const validParams =
        typeId === 'anno_note'
          ? { text: 'hello' }
          : {
              width: 10,
              height: 6,
              lineStyle: 'dashed' as const,
              fontSize: 'sm' as const,
              text: 'hello',
            };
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
                  label: 'N',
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
                id: asSubcircuitId(`ic-note-rot-${typeId}-${badRotation}`),
                typeId: `custom_note_rot_${typeId}_${badRotation}`,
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
                      label: 'N',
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

  it('round-trips COMP-022..COMP-036 and strictly validates mem_rw_64k readOnly and initialChunks', () => {
    const base = createEmptyProject('p-mem-ext', 'Phase 8 Parts', '2026-11-26T00:00:00.000Z');
    const fullChunkB64 = encodeBase64(new Uint8Array(65_536).fill(0x55));

    const project = {
      ...base,
      schematic: {
        components: [
          makeComponent(1, 'seq_roll_latch_8', 0, 0),
          makeComponent(2, 'mux_2to1_1', 10, 0),
          makeComponent(3, 'mux_2to1_4', 20, 0),
          makeComponent(4, 'mux_2to1_8', 30, 0),
          makeComponent(5, 'mux_4to1_1', 40, 0),
          makeComponent(6, 'mux_4to1_4', 50, 0),
          makeComponent(7, 'gate_and_4', 60, 0),
          makeComponent(8, 'gate_and_8', 70, 0),
          makeComponent(9, 'gate_nor_4', 80, 0),
          makeComponent(10, 'gate_nor_8', 90, 0),
          makeComponent(11, 'gate_xnor', 100, 0),
          makeComponent(12, 'arith_alu_8', 110, 0),
          makeComponent(13, 'io_ascii_display', 120, 0),
          makeComponent(14, 'io_dot_matrix_16', 140, 0, 'DM', { color: 'blue' }),
          makeComponent(15, 'mem_rw_64k', 160, 0, 'ROM', {
            readOnly: true,
            initialChunks: [
              { offset: 0, dataB64: 'SGVsbG8gV29ybGQgICAgIP8=' },
              { offset: 65_535, dataB64: 'fg==' },
            ],
          }),
          makeComponent(16, 'mem_rw_64k', 180, 0, 'FULL', {
            readOnly: false,
            initialChunks: [{ offset: 0, dataB64: fullChunkB64 }],
          }),
        ],
        wires: [],
      },
    };

    const parsed = parseProjectDocument(JSON.parse(JSON.stringify(project)));
    expect(parsed.schematic.components).toHaveLength(16);
    expect(parsed.schematic.components[13]?.params).toEqual({ color: 'blue' });
    expect(parsed.schematic.components[14]?.params).toEqual({
      readOnly: true,
      initialChunks: [
        { offset: 0, dataB64: 'SGVsbG8gV29ybGQgICAgIP8=' },
        { offset: 65_535, dataB64: 'fg==' },
      ],
    });
    expect(parsed.schematic.components[15]?.params).toEqual({
      readOnly: false,
      initialChunks: [{ offset: 0, dataB64: fullChunkB64 }],
    });

    // Empty initialChunks, undefined keys, -0 offset, Proxy wrappers, and extra chunk keys stripped
    const plain = toPlainProjectDocument({
      ...base,
      schematic: {
        components: [
          new Proxy(
            {
              ...makeComponent(1, 'mem_rw_64k', 0, 0, 'EMPTY'),
              params: { readOnly: undefined, initialChunks: [] },
            },
            {},
          ),
          {
            ...makeComponent(2, 'mem_rw_64k', 10, 0, 'NORM'),
            params: {
              readOnly: true,
              initialChunks: [
                Object.assign({ offset: -0, dataB64: 'AQ==' }, { extra: 'drop-me' }),
              ] as unknown as readonly { offset: number; dataB64: string }[],
            },
          },
        ],
        wires: [],
      },
    } as unknown as Parameters<typeof toPlainProjectDocument>[0]);

    const c0 = plain.schematic.components[0];
    expect(c0?.params).toEqual({});
    expect(Object.hasOwn(c0?.params ?? {}, 'readOnly')).toBe(false);
    expect(Object.hasOwn(c0?.params ?? {}, 'initialChunks')).toBe(false);

    const c1 = plain.schematic.components[1];
    expect(c1?.params).toEqual({
      readOnly: true,
      initialChunks: [{ offset: 0, dataB64: 'AQ==' }],
    });
    expect(Object.is(c1?.params.initialChunks?.[0]?.offset, 0)).toBe(true);
    expect(Object.hasOwn(c1?.params.initialChunks?.[0] ?? {}, 'extra')).toBe(false);
    expect(() => structuredClone(plain)).not.toThrow();

    // Rejection cases
    const expectBadMemParams = (params: unknown) => {
      try {
        parseProjectDocument({
          ...base,
          schematic: {
            components: [
              { id: 1, typeId: 'mem_rw_64k', x: 0, y: 0, rotation: 0, label: '', params },
            ],
            wires: [],
          },
        });
        throw new Error(`Expected invalid mem_rw_64k params ${JSON.stringify(params)} to throw`);
      } catch (err) {
        expect(err).toBeInstanceOf(StorageError);
        expect((err as StorageError).code).toBe('INVALID_PROJECT_DATA');
      }
    };

    expectBadMemParams({ readOnly: 'true' });
    expectBadMemParams({ readOnly: 1 });
    expectBadMemParams({ initialChunks: 'not-array' });
    expectBadMemParams({ initialChunks: [null] });
    expectBadMemParams({ initialChunks: [{ offset: -1, dataB64: 'AQ==' }] });
    expectBadMemParams({ initialChunks: [{ offset: 65_536, dataB64: 'AQ==' }] });
    expectBadMemParams({ initialChunks: [{ offset: 1.5, dataB64: 'AQ==' }] });
    expectBadMemParams({ initialChunks: [{ offset: Number.NaN, dataB64: 'AQ==' }] });
    expectBadMemParams({ initialChunks: [{ offset: 0, dataB64: '' }] });
    expectBadMemParams({ initialChunks: [{ offset: 0, dataB64: 'SGVs bG8=' }] });
    expectBadMemParams({ initialChunks: [{ offset: 0, dataB64: 'SGVsbG8' }] });
    expectBadMemParams({ initialChunks: [{ offset: 0, dataB64: 'SGVs-G8=' }] });
    expectBadMemParams({ initialChunks: [{ offset: 0, dataB64: 'SG=sbG8=' }] });
    expectBadMemParams({ initialChunks: [{ offset: 0, dataB64: 'AB==' }] });
    expectBadMemParams({ initialChunks: [{ offset: 0, dataB64: 'SGVsbG9=' }] });
    expectBadMemParams({ initialChunks: [{ offset: 0, dataB64: `${'AAAA'.repeat(21_845)}AAA=` }] });
    expectBadMemParams({ initialChunks: [{ offset: 65_535, dataB64: 'AQI=' }] });
    expectBadMemParams({
      initialChunks: [
        { offset: 0, dataB64: 'AQI=' },
        { offset: 1, dataB64: 'Aw==' },
      ],
    });
    expectBadMemParams({
      initialChunks: [
        { offset: 10, dataB64: 'AQ==' },
        { offset: 0, dataB64: 'Ag==' },
      ],
    });
  });

  it('round-trips valid isolatedPins, omits empty/undefined isolatedPins, and rejects invalid isolatedPins', () => {
    const base = createEmptyProject('p-iso', 'Isolated Pins', '2026-11-28T00:00:00.000Z');
    const doc = {
      ...base,
      schematic: {
        components: [
          { ...makeComponent(1, 'gate_and', 2, 2, 'AND1'), isolatedPins: ['a', 'out'] },
          makeComponent(2, 'io_switch', 0, 0, 'SW1'),
        ],
        wires: [],
      },
    };
    const parsed = parseProjectDocument(JSON.parse(JSON.stringify(doc)));
    expect(parsed.schematic.components[0]?.isolatedPins).toEqual(['a', 'out']);
    expect(Object.hasOwn(parsed.schematic.components[1] ?? {}, 'isolatedPins')).toBe(false);

    const plain = toPlainProjectDocument({
      ...base,
      schematic: {
        components: [
          new Proxy({ ...makeComponent(1, 'gate_not', 0, 0), isolatedPins: [] }, {}),
          { ...makeComponent(2, 'gate_not', 6, 0), isolatedPins: undefined },
        ],
        wires: [],
      },
    } as unknown as Parameters<typeof toPlainProjectDocument>[0]);
    expect(Object.hasOwn(plain.schematic.components[0] ?? {}, 'isolatedPins')).toBe(false);
    expect(Object.hasOwn(plain.schematic.components[1] ?? {}, 'isolatedPins')).toBe(false);
    expect(() => structuredClone(plain)).not.toThrow();

    for (const badIsolatedPins of ['a', 123, null, [''], ['  '], [42], ['in', 'in']]) {
      try {
        parseProjectDocument({
          ...base,
          schematic: {
            components: [
              {
                id: 1,
                typeId: 'gate_not',
                x: 0,
                y: 0,
                rotation: 0,
                label: '',
                params: {},
                isolatedPins: badIsolatedPins,
              },
            ],
            wires: [],
          },
        });
        throw new Error(
          `Expected invalid isolatedPins ${JSON.stringify(badIsolatedPins)} to throw`,
        );
      } catch (err) {
        expect(err).toBeInstanceOf(StorageError);
        expect((err as StorageError).code).toBe('INVALID_PROJECT_DATA');
      }
    }
  });

  it('round-trips params.pinned across eligible 9 IO types & customIcs, omits false, preserves schemaVersion 1, and rejects invalid/non-pinnable pinned', () => {
    const base = createEmptyProject('p-pin-codec', 'Pinned Codec', '2026-11-28T00:00:00.000Z');
    const ic = {
      id: asSubcircuitId('ic-pin'),
      typeId: 'custom_pin_ic' as const,
      name: 'PinIC',
      inputs: [],
      outputs: [],
      schematic: {
        components: [
          {
            ...makeComponent(50, 'io_led', 0, 0, 'IC_LED'),
            params: { color: 'green', pinned: true },
          },
        ],
        wires: [],
      },
      updatedAt: '2026-11-28T00:00:00.000Z',
    };
    const doc = {
      ...base,
      customIcs: [ic],
      schematic: {
        components: [
          { ...makeComponent(1, 'io_button', 0, 0, 'B'), params: { pinned: true } },
          {
            ...makeComponent(2, 'io_switch', 4, 0, 'S'),
            params: { defaultState: 1, pinned: true },
          },
          { ...makeComponent(3, 'io_input_8', 8, 0, 'I'), params: { value: 7, pinned: true } },
          { ...makeComponent(4, 'io_led', 16, 0, 'L'), params: { color: 'red', pinned: true } },
          { ...makeComponent(5, 'io_7seg', 20, 0, 'D7'), params: { pinned: true } },
          { ...makeComponent(6, 'io_color_led', 28, 0, 'RGB'), params: { pinned: true } },
          { ...makeComponent(7, 'io_scope_8', 36, 0, 'SC'), params: { pinned: true } },
          { ...makeComponent(8, 'io_ascii_display', 44, 0, 'ASC'), params: { pinned: true } },
          { ...makeComponent(9, 'io_dot_matrix_16', 62, 0, 'DM'), params: { pinned: true } },
          {
            ...makeComponent(10, 'io_switch', 0, 6, 'S_UNPIN'),
            params: { defaultState: 0, pinned: false },
          },
          makeComponent(11, 'io_clock', 4, 6, 'CLK'),
        ],
        wires: [],
      },
    };

    const parsed = parseProjectDocument(JSON.parse(JSON.stringify(doc)));
    expect(parsed.schemaVersion).toBe(1);
    for (let i = 0; i < 9; i++) {
      expect(parsed.schematic.components[i]?.params.pinned).toBe(true);
    }
    expect(Object.hasOwn(parsed.schematic.components[9]?.params ?? {}, 'pinned')).toBe(false);
    expect(Object.hasOwn(parsed.schematic.components[10]?.params ?? {}, 'pinned')).toBe(false);
    expect(parsed.customIcs[0]?.schematic.components[0]?.params.pinned).toBe(true);

    const plain = toPlainProjectDocument(parsed);
    expect(() => structuredClone(plain)).not.toThrow();
    expect(plain.schematic.components[0]?.params.pinned).toBe(true);

    for (const badType of [
      'io_clock',
      'gate_not',
      'mem_rw_64k',
      'port_input',
      'anno_box',
      'custom_pin_ic',
    ]) {
      try {
        parseProjectDocument({
          ...base,
          schematic: {
            components: [
              {
                id: 1,
                typeId: badType,
                x: 0,
                y: 0,
                rotation: 0,
                label: '',
                params: { pinned: true },
              },
            ],
            wires: [],
          },
        });
        throw new Error(`Expected pinned: true on ${badType} to throw`);
      } catch (err) {
        expect(err).toBeInstanceOf(StorageError);
        expect((err as StorageError).code).toBe('INVALID_PROJECT_DATA');
      }
    }

    for (const badVal of ['true', 1, null, {}]) {
      try {
        parseProjectDocument({
          ...base,
          schematic: {
            components: [
              {
                id: 1,
                typeId: 'io_button',
                x: 0,
                y: 0,
                rotation: 0,
                label: '',
                params: { pinned: badVal },
              },
            ],
            wires: [],
          },
        });
        throw new Error(`Expected non-boolean pinned ${JSON.stringify(badVal)} to throw`);
      } catch (err) {
        expect(err).toBeInstanceOf(StorageError);
        expect((err as StorageError).code).toBe('INVALID_PROJECT_DATA');
      }
    }
  });

  it('round-trips COMP-037..COMP-047 and anno_tunnel (0/90/180/270), validates io_ascii_input value, and enforces pinned eligibility', () => {
    const base = createEmptyProject('p-cpu-lib', 'CPU Components', '2026-12-01T00:00:00.000Z');
    const ha = makeHalfAdderIc('ic-cpu-tunnel', 'custom_cpu_tunnel_ic', 'CPU Tunnel IC');
    const icWithTunnelsAndNewParts = {
      ...ha,
      schematic: {
        ...ha.schematic,
        components: [
          ...ha.schematic.components,
          { ...makeComponent(10, 'anno_tunnel', 2, 4, 'INNER_BUS'), rotation: 90 as const },
          makeComponent(11, 'seq_reg_4', 8, 4, 'R4'),
          makeComponent(12, 'io_const_1', 16, 4, 'VCC'),
        ],
      },
    };

    const project = {
      ...base,
      customIcs: [icWithTunnelsAndNewParts],
      schematic: {
        components: [
          makeComponent(1, 'seq_reg_8', 0, 0, 'REG8'),
          makeComponent(2, 'seq_reg_4', 10, 0, 'REG4'),
          makeComponent(3, 'seq_pc_8', 20, 0, 'PC'),
          makeComponent(4, 'seq_regfile_4x8', 30, 0, 'RF'),
          makeComponent(5, 'seq_ring_4', 42, 0, 'RING'),
          makeComponent(6, 'dec_2to4', 50, 0, 'D24'),
          makeComponent(7, 'dec_3to8', 58, 0, 'D38'),
          makeComponent(8, 'mux_4to1_8', 66, 0, 'M4_8'),
          makeComponent(9, 'mux_8to1_1', 76, 0, 'M8_1'),
          makeComponent(10, 'io_ascii_input', 84, 0, 'KBD', { value: 65, pinned: true }),
          makeComponent(11, 'io_ascii_input', 92, 0, 'KBD_ZERO', { value: -0 }),
          makeComponent(12, 'io_const_1', 100, 0, 'HIGH'),
          { ...makeComponent(13, 'anno_tunnel', 104, 0, 'D0'), rotation: 0 as const },
          { ...makeComponent(14, 'anno_tunnel', 108, 0, 'D1'), rotation: 90 as const },
          { ...makeComponent(15, 'anno_tunnel', 112, 0, 'D2'), rotation: 180 as const },
          { ...makeComponent(16, 'anno_tunnel', 116, 0, 'D3'), rotation: 270 as const },
        ],
        wires: [],
      },
    };

    const parsed = parseProjectDocument(JSON.parse(JSON.stringify(project)));
    expect(parsed.schematic.components).toHaveLength(16);
    expect(parsed.schematic.components[9]?.params).toEqual({ value: 65, pinned: true });
    expect(Object.is(parsed.schematic.components[10]?.params.value, 0)).toBe(true);
    expect(parsed.schematic.components[12]?.rotation).toBe(0);
    expect(parsed.schematic.components[13]?.rotation).toBe(90);
    expect(parsed.schematic.components[14]?.rotation).toBe(180);
    expect(parsed.schematic.components[15]?.rotation).toBe(270);
    expect(
      parsed.customIcs[0]?.schematic.components[ha.schematic.components.length]?.rotation,
    ).toBe(90);

    const plain = toPlainProjectDocument(parsed);
    expect(() => structuredClone(plain)).not.toThrow();

    // Reject out-of-range / non-integer io_ascii_input.params.value
    for (const badValue of [-1, 256, 1.5, Number.NaN, 'A', null]) {
      expect(() =>
        parseProjectDocument({
          ...base,
          schematic: {
            components: [
              {
                id: 1,
                typeId: 'io_ascii_input',
                x: 0,
                y: 0,
                rotation: 0,
                label: 'KBD',
                params: { value: badValue },
              },
            ],
            wires: [],
          },
        }),
      ).toThrow(StorageError);
    }

    // Reject params.pinned: true on io_const_1 and anno_tunnel
    for (const ineligible of ['io_const_1', 'anno_tunnel'] as const) {
      expect(() =>
        parseProjectDocument({
          ...base,
          schematic: {
            components: [
              {
                id: 1,
                typeId: ineligible,
                x: 0,
                y: 0,
                rotation: 0,
                label: 'X',
                params: { pinned: true },
              },
            ],
            wires: [],
          },
        }),
      ).toThrow(StorageError);
    }
  });
});
