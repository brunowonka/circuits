import { describe, expect, it } from 'vitest';
import {
  ANNOTATION_CATALOG,
  BUILTIN_CATALOG,
  LED_COLOR_TOKENS,
  PORT_MARKER_CATALOG,
  buildCustomIcDescriptor,
  formatByteValue,
  getAllCatalogDescriptors,
  getComponentDescriptor,
  getComponentPinWorldPositions,
  getDefaultLabel,
  getDefaultParams,
  normalizeCustomIcTypeId,
  rgb332ToColor,
  rgb332ToRgb,
  searchCatalog,
} from './catalog';
import { asComponentId, asGridX, asGridY, asSubcircuitId } from './ids';
import {
  type PlacedComponent,
  type SubcircuitDefinition,
  createCustomIcRegistry,
  createEmptySchematic,
} from './schematic';

describe('core component catalog (COMP-001..COMP-021)', () => {
  it('defines all 21 built-in components with exact footprints, pins, and actuators', () => {
    expect(BUILTIN_CATALOG).toHaveLength(21);

    const notGate = getComponentDescriptor('gate_not');
    expect(notGate).toMatchObject({
      reqId: 'COMP-001',
      category: 'Logic Gates',
      gridWidth: 2,
      gridHeight: 2,
      hasInnerActuator: false,
    });
    expect(notGate?.inputs).toEqual([
      { name: 'in', direction: 'input', index: 0, bitWidth: 1, localX: 0, localY: 1 },
    ]);
    expect(notGate?.outputs).toEqual([
      { name: 'out', direction: 'output', index: 0, bitWidth: 1, localX: 2, localY: 1 },
    ]);

    for (const [idx, typeId] of (
      ['gate_and', 'gate_nand', 'gate_or', 'gate_nor', 'gate_xor'] as const
    ).entries()) {
      const gate = getComponentDescriptor(typeId);
      expect(gate?.reqId).toBe(`COMP-00${idx + 2}`);
      expect(gate?.gridWidth).toBe(3);
      expect(gate?.gridHeight).toBe(2);
      expect(gate?.inputs.map((p) => p.name)).toEqual(['a', 'b']);
      expect(gate?.outputs.map((p) => p.name)).toEqual(['out']);
    }

    const button = getComponentDescriptor('io_button');
    expect(button?.hasInnerActuator).toBe(true);
    expect(button?.inputs).toHaveLength(0);
    expect(button?.outputs).toHaveLength(1);

    const sw = getComponentDescriptor('io_switch');
    expect(sw?.hasInnerActuator).toBe(true);
    expect(sw?.defaultParams).toEqual({ defaultState: 0 });

    const clk = getComponentDescriptor('io_clock');
    expect(clk?.hasInnerActuator).toBe(false);
    expect(clk?.defaultParams).toEqual({ halfPeriodTicks: 10 });

    const led = getComponentDescriptor('io_led');
    expect(led?.defaultParams).toEqual({ color: 'red' });
    expect(led?.inputs).toHaveLength(1);
    expect(led?.outputs).toHaveLength(0);
  });

  it('defines normative COMP-010 LED hex tokens', () => {
    expect(LED_COLOR_TOKENS).toEqual({
      red: { lit: '#FF2E4C', unlit: '#3D1018' },
      green: { lit: '#22FF66', unlit: '#0E3B1D' },
      yellow: { lit: '#FFD426', unlit: '#3D330D' },
      blue: { lit: '#2EA8FF', unlit: '#0E2A40' },
    });
  });

  it('defines port_input and port_output schematic markers', () => {
    expect(PORT_MARKER_CATALOG).toHaveLength(2);
    const inPort = getComponentDescriptor('port_input');
    const outPort = getComponentDescriptor('port_output');
    expect(inPort?.isPortMarker).toBe(true);
    expect(inPort?.outputs).toHaveLength(1);
    expect(outPort?.isPortMarker).toBe(true);
    expect(outPort?.inputs).toHaveLength(1);
  });

  it('builds custom IC descriptors with 4 x max(2, max(in, out) + 1) footprint', () => {
    const icDef: SubcircuitDefinition = {
      id: asSubcircuitId('ic-1'),
      typeId: 'custom_half_adder',
      name: 'Half Adder',
      inputs: [
        { name: 'a', direction: 'input', x: asGridX(0), y: asGridY(0), bitWidth: 1 },
        { name: 'b', direction: 'input', x: asGridX(0), y: asGridY(2), bitWidth: 1 },
      ],
      outputs: [
        { name: 'sum', direction: 'output', x: asGridX(8), y: asGridY(0), bitWidth: 1 },
        { name: 'carry', direction: 'output', x: asGridX(8), y: asGridY(2), bitWidth: 1 },
        { name: 'err', direction: 'output', x: asGridX(8), y: asGridY(4), bitWidth: 1 },
      ],
      schematic: createEmptySchematic(),
      updatedAt: '2026-11-22T00:00:00Z',
    };

    const desc = buildCustomIcDescriptor(icDef);
    expect(desc.gridWidth).toBe(4);
    expect(desc.gridHeight).toBe(4);
    expect(desc.inputs.map((p) => [p.name, p.localX, p.localY])).toEqual([
      ['a', 0, 1],
      ['b', 0, 2],
    ]);
    expect(desc.outputs.map((p) => [p.name, p.localX, p.localY])).toEqual([
      ['sum', 4, 1],
      ['carry', 4, 2],
      ['err', 4, 3],
    ]);

    const registry = createCustomIcRegistry([icDef]);
    expect(getComponentDescriptor('custom_half_adder', registry)?.name).toBe('Half Adder');
    expect(searchCatalog('adder', registry).map((d) => d.typeId)).toEqual([
      'arith_adder_8',
      'custom_half_adder',
    ]);
  });

  it('normalizes custom IC typeIds and returns cloned default params', () => {
    expect(normalizeCustomIcTypeId('4-Bit Adder!')).toBe('custom_4_bit_adder');
    expect(normalizeCustomIcTypeId('   ---   ')).toBe('custom_ic');

    const p1 = getDefaultParams('io_switch');
    const p2 = getDefaultParams('io_switch');
    expect(p1).toEqual({ defaultState: 0 });
    expect(p1).not.toBe(p2);
  });

  it('defines COMP-011..COMP-021 descriptors, LSB-first coordinates, and rotated pin positions', () => {
    const ffD = getComponentDescriptor('ff_d');
    expect(ffD).toMatchObject({
      reqId: 'COMP-011',
      category: 'Sequential',
      gridWidth: 3,
      gridHeight: 3,
      hasInnerActuator: false,
      defaultParams: {},
    });
    expect(ffD?.inputs.map((p) => [p.name, p.localX, p.localY])).toEqual([
      ['d', 0, 1],
      ['clk', 0, 2],
    ]);
    expect(ffD?.outputs.map((p) => [p.name, p.localX, p.localY])).toEqual([
      ['q', 3, 1],
      ['q_bar', 3, 2],
    ]);

    const ffSr = getComponentDescriptor('ff_sr');
    expect(ffSr).toMatchObject({
      reqId: 'COMP-012',
      category: 'Sequential',
      gridWidth: 3,
      gridHeight: 4,
    });
    expect(ffSr?.inputs.map((p) => [p.name, p.localX, p.localY])).toEqual([
      ['s', 0, 1],
      ['clk', 0, 2],
      ['r', 0, 3],
    ]);
    expect(ffSr?.outputs.map((p) => [p.name, p.localX, p.localY])).toEqual([
      ['q', 3, 1],
      ['q_bar', 3, 3],
    ]);

    const ffJk = getComponentDescriptor('ff_jk');
    expect(ffJk?.reqId).toBe('COMP-013');
    expect(ffJk?.inputs.map((p) => p.name)).toEqual(['j', 'clk', 'k']);
    expect(ffJk?.outputs.map((p) => p.name)).toEqual(['q', 'q_bar']);

    const ffT = getComponentDescriptor('ff_t');
    expect(ffT?.reqId).toBe('COMP-014');
    expect(ffT?.gridWidth).toBe(3);
    expect(ffT?.gridHeight).toBe(3);
    expect(ffT?.inputs.map((p) => p.name)).toEqual(['t', 'clk']);

    const latch8 = getComponentDescriptor('seq_latch_8');
    expect(latch8).toMatchObject({
      reqId: 'COMP-015',
      category: 'Sequential',
      gridWidth: 4,
      gridHeight: 11,
      hasInnerActuator: false,
    });
    expect(latch8?.inputs).toHaveLength(9);
    expect(latch8?.inputs[0]).toMatchObject({ name: 'd0', index: 0, localX: 0, localY: 1 });
    expect(latch8?.inputs[7]).toMatchObject({ name: 'd7', index: 7, localX: 0, localY: 8 });
    expect(latch8?.inputs[8]).toMatchObject({ name: 'en', index: 8, localX: 0, localY: 10 });
    expect(latch8?.outputs[0]).toMatchObject({ name: 'q0', index: 0, localX: 4, localY: 1 });
    expect(latch8?.outputs[7]).toMatchObject({ name: 'q7', index: 7, localX: 4, localY: 8 });

    const ctr8 = getComponentDescriptor('seq_counter_8');
    expect(ctr8).toMatchObject({
      reqId: 'COMP-016',
      category: 'Sequential',
      gridWidth: 4,
      gridHeight: 9,
      hasInnerActuator: false,
    });
    expect(ctr8?.inputs.map((p) => [p.name, p.localX, p.localY])).toEqual([
      ['clk', 0, 3],
      ['rst', 0, 5],
    ]);
    expect(ctr8?.outputs).toHaveLength(8);

    const adder8 = getComponentDescriptor('arith_adder_8');
    expect(adder8).toMatchObject({
      reqId: 'COMP-017',
      category: 'Arithmetic',
      gridWidth: 5,
      gridHeight: 20,
      hasInnerActuator: false,
    });
    expect(adder8?.inputs).toHaveLength(17);
    expect(adder8?.inputs[0]).toMatchObject({ name: 'a0', index: 0, localX: 0, localY: 1 });
    expect(adder8?.inputs[8]).toMatchObject({ name: 'b0', index: 8, localX: 0, localY: 10 });
    expect(adder8?.inputs[16]).toMatchObject({ name: 'cin', index: 16, localX: 0, localY: 19 });
    expect(adder8?.outputs).toHaveLength(9);
    expect(adder8?.outputs[0]).toMatchObject({ name: 'sum0', index: 0, localX: 5, localY: 6 });
    expect(adder8?.outputs[8]).toMatchObject({ name: 'cout', index: 8, localX: 5, localY: 15 });

    const input8 = getComponentDescriptor('io_input_8');
    expect(input8).toMatchObject({
      reqId: 'COMP-018',
      category: 'Inputs & Sources',
      gridWidth: 5,
      gridHeight: 9,
      hasInnerActuator: true,
      defaultParams: { value: 0, radix: 'dec' },
    });
    expect(input8?.inputs).toHaveLength(0);
    expect(input8?.outputs[0]).toMatchObject({ name: 'out0', index: 0, localX: 5, localY: 1 });
    expect(input8?.outputs[7]).toMatchObject({ name: 'out7', index: 7, localX: 5, localY: 8 });

    const sevenSeg = getComponentDescriptor('io_7seg');
    expect(sevenSeg).toMatchObject({
      reqId: 'COMP-019',
      category: 'Indicators & Displays',
      gridWidth: 5,
      gridHeight: 9,
      hasInnerActuator: false,
      defaultParams: { color: 'red', activeLow: false },
    });
    expect(sevenSeg?.inputs.map((p) => p.name)).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'dp']);

    const colorLed = getComponentDescriptor('io_color_led');
    expect(colorLed).toMatchObject({
      reqId: 'COMP-020',
      category: 'Indicators & Displays',
      gridWidth: 4,
      gridHeight: 9,
      hasInnerActuator: false,
      defaultParams: {},
    });
    expect(colorLed?.inputs.map((p) => p.name)).toEqual([
      'b0',
      'b1',
      'g0',
      'g1',
      'g2',
      'r0',
      'r1',
      'r2',
    ]);

    const scope8 = getComponentDescriptor('io_scope_8');
    expect(scope8).toMatchObject({
      reqId: 'COMP-021',
      category: 'Indicators & Displays',
      gridWidth: 5,
      gridHeight: 9,
      hasInnerActuator: false,
      defaultParams: { radix: 'dec', signed: false },
    });
    expect(scope8?.inputs.map((p) => p.name)).toEqual([
      'in0',
      'in1',
      'in2',
      'in3',
      'in4',
      'in5',
      'in6',
      'in7',
    ]);

    // Verify 90/180/270 rotation transforms on ff_d (3x3)
    const placedFf: PlacedComponent = {
      id: asComponentId(100),
      typeId: 'ff_d',
      x: asGridX(10),
      y: asGridY(10),
      rotation: 90,
      label: 'FF',
      params: {},
    };
    expect(getComponentPinWorldPositions(placedFf).map((p) => [p.name, p.x, p.y])).toEqual([
      ['d', 12, 10],
      ['clk', 11, 10],
      ['q', 12, 13],
      ['q_bar', 11, 13],
    ]);
  });

  it('formats byte values across bin/dec/signed-dec/hex and decodes RGB332 accurately', () => {
    expect(formatByteValue(0xac, 'bin')).toBe('10101100');
    expect(formatByteValue(0xac, 'dec', false)).toBe('172');
    expect(formatByteValue(0xac, 'dec', true)).toBe('-84');
    expect(formatByteValue(0x7f, 'dec', true)).toBe('127');
    expect(formatByteValue(0x80, 'dec', true)).toBe('-128');
    expect(formatByteValue(0x0a, 'hex')).toBe('0x0A');
    expect(formatByteValue(0xac, 'hex', true)).toBe('0xAC');

    expect(rgb332ToRgb(0x00)).toEqual({ r: 0, g: 0, b: 0 });
    expect(rgb332ToColor(0x00)).toBe(0x000000);
    expect(rgb332ToColor(0xff)).toBe(0xffffff);
    expect(rgb332ToColor(0xe0)).toBe(0xff0000);
    expect(rgb332ToColor(0x1c)).toBe(0x00ff00);
    expect(rgb332ToColor(0x03)).toBe(0x0000ff);
  });

  it('defines ANNOTATION_CATALOG (anno_box, anno_label) with default params/labels and zero pins', () => {
    expect(BUILTIN_CATALOG).toHaveLength(21);
    expect(PORT_MARKER_CATALOG).toHaveLength(2);
    expect(ANNOTATION_CATALOG).toHaveLength(2);
    expect(getAllCatalogDescriptors()).toHaveLength(25);

    const boxDesc = getComponentDescriptor('anno_box');
    expect(boxDesc).toMatchObject({
      typeId: 'anno_box',
      reqId: 'REQ-EDIT-009',
      name: 'Box',
      category: 'Annotations',
      gridWidth: 8,
      gridHeight: 6,
      inputs: [],
      outputs: [],
      hasInnerActuator: false,
      isAnnotation: true,
      defaultLabel: 'Group',
      defaultParams: { width: 8, height: 6, lineStyle: 'dashed' },
    });

    const labelDesc = getComponentDescriptor('anno_label');
    expect(labelDesc).toMatchObject({
      typeId: 'anno_label',
      reqId: 'REQ-EDIT-009',
      name: 'Label',
      category: 'Annotations',
      gridWidth: 4,
      gridHeight: 1,
      inputs: [],
      outputs: [],
      hasInnerActuator: false,
      isAnnotation: true,
      defaultLabel: 'Label',
      defaultParams: { fontSize: 'md' },
    });

    const b1 = getDefaultParams('anno_box');
    const b2 = getDefaultParams('anno_box');
    expect(b1).toEqual({ width: 8, height: 6, lineStyle: 'dashed' });
    expect(b1).not.toBe(b2);

    const l1 = getDefaultParams('anno_label');
    const l2 = getDefaultParams('anno_label');
    expect(l1).toEqual({ fontSize: 'md' });
    expect(l1).not.toBe(l2);

    expect(getDefaultLabel('anno_box')).toBe('Group');
    expect(getDefaultLabel('anno_label')).toBe('Label');
    expect(getDefaultLabel('gate_not')).toBe('');
    expect(getDefaultLabel('custom_half_adder')).toBe('');

    for (const typeId of ['anno_box', 'anno_label'] as const) {
      for (const rotation of [0, 90, 180, 270] as const) {
        expect(
          getComponentPinWorldPositions({
            id: asComponentId(1),
            typeId,
            x: asGridX(3),
            y: asGridY(4),
            rotation,
            label: '',
            params: {},
          }),
        ).toEqual([]);
      }
    }

    expect(searchCatalog('Annotations').map((d) => d.typeId)).toEqual(['anno_box', 'anno_label']);
    expect(searchCatalog('Box').map((d) => d.typeId)).toEqual(['anno_box']);
    expect(searchCatalog('Label').map((d) => d.typeId)).toEqual(['anno_label']);
    expect(searchCatalog('REQ-EDIT-009').map((d) => d.typeId)).toEqual(['anno_box', 'anno_label']);
  });
});
