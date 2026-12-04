import { describe, expect, it } from 'vitest';
import {
  ALU_OPCODE_TABLE,
  ANNOTATION_CATALOG,
  BUILTIN_CATALOG,
  LED_COLOR_TOKENS,
  PALETTE_CATEGORY_ORDER,
  PORT_MARKER_CATALOG,
  TUNNEL_CATALOG,
  buildCustomIcDescriptor,
  findOverlappingPinNames,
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
import { asComponentId, asGridX, asGridY, asSubcircuitId, asWireId } from './ids';
import {
  MAX_NOTE_TEXT_LENGTH,
  type PlacedComponent,
  type SubcircuitDefinition,
  createCustomIcRegistry,
  createEmptySchematic,
  isAnnotationTypeId,
  isNoteAnnotationTypeId,
  isResizableAnnotationTypeId,
  normalizeNoteText,
} from './schematic';

describe('core component catalog (COMP-001..COMP-047)', () => {
  it('defines all 47 built-in components with exact footprints, pins, and actuators', () => {
    expect(BUILTIN_CATALOG).toHaveLength(47);
    expect(PALETTE_CATEGORY_ORDER).toEqual([
      'Logic Gates',
      'Multiplexers',
      'Sequential',
      'Memory',
      'Arithmetic',
      'Inputs & Sources',
      'Indicators & Displays',
      'Subcircuit Ports',
      'Annotations',
      'Custom ICs',
    ]);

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

  it('defines ANNOTATION_CATALOG (anno_box, anno_label, anno_note, anno_inline_note) with default params/labels and zero pins', () => {
    expect(BUILTIN_CATALOG).toHaveLength(47);
    expect(PORT_MARKER_CATALOG).toHaveLength(2);
    expect(TUNNEL_CATALOG).toHaveLength(1);
    expect(ANNOTATION_CATALOG).toHaveLength(4);
    expect(getAllCatalogDescriptors()).toHaveLength(54);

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

    const noteDesc = getComponentDescriptor('anno_note');
    expect(noteDesc).toMatchObject({
      typeId: 'anno_note',
      reqId: 'REQ-EDIT-010',
      name: 'Note',
      category: 'Annotations',
      gridWidth: 2,
      gridHeight: 2,
      inputs: [],
      outputs: [],
      hasInnerActuator: false,
      isAnnotation: true,
      defaultLabel: 'Note',
      defaultParams: { text: '' },
    });

    const inlineNoteDesc = getComponentDescriptor('anno_inline_note');
    expect(inlineNoteDesc).toMatchObject({
      typeId: 'anno_inline_note',
      reqId: 'REQ-EDIT-010',
      name: 'Inline Note',
      category: 'Annotations',
      gridWidth: 10,
      gridHeight: 6,
      inputs: [],
      outputs: [],
      hasInnerActuator: false,
      isAnnotation: true,
      defaultLabel: 'Inline Note',
      defaultParams: { width: 10, height: 6, lineStyle: 'dashed', fontSize: 'sm', text: '' },
    });

    const b1 = getDefaultParams('anno_box');
    const b2 = getDefaultParams('anno_box');
    expect(b1).toEqual({ width: 8, height: 6, lineStyle: 'dashed' });
    expect(b1).not.toBe(b2);

    const l1 = getDefaultParams('anno_label');
    const l2 = getDefaultParams('anno_label');
    expect(l1).toEqual({ fontSize: 'md' });
    expect(l1).not.toBe(l2);

    const n1 = getDefaultParams('anno_note');
    const n2 = getDefaultParams('anno_note');
    expect(n1).toEqual({ text: '' });
    expect(n1).not.toBe(n2);

    const in1 = getDefaultParams('anno_inline_note');
    const in2 = getDefaultParams('anno_inline_note');
    expect(in1).toEqual({ width: 10, height: 6, lineStyle: 'dashed', fontSize: 'sm', text: '' });
    expect(in1).not.toBe(in2);

    expect(getDefaultLabel('anno_box')).toBe('Group');
    expect(getDefaultLabel('anno_label')).toBe('Label');
    expect(getDefaultLabel('anno_note')).toBe('Note');
    expect(getDefaultLabel('anno_inline_note')).toBe('Inline Note');
    expect(getDefaultLabel('gate_not')).toBe('');
    expect(getDefaultLabel('custom_half_adder')).toBe('');

    for (const typeId of ['anno_box', 'anno_label', 'anno_note', 'anno_inline_note'] as const) {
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

    expect(searchCatalog('Annotations').map((d) => d.typeId)).toEqual([
      'anno_box',
      'anno_label',
      'anno_note',
      'anno_inline_note',
    ]);
    expect(searchCatalog('Box').map((d) => d.typeId)).toEqual(['anno_box']);
    expect(searchCatalog('Label').map((d) => d.typeId)).toEqual(['anno_label']);
    expect(searchCatalog('Note').map((d) => d.typeId)).toEqual(['anno_note', 'anno_inline_note']);
    expect(searchCatalog('Inline Note').map((d) => d.typeId)).toEqual(['anno_inline_note']);
    expect(searchCatalog('REQ-EDIT-009').map((d) => d.typeId)).toEqual(['anno_box', 'anno_label']);
    expect(searchCatalog('REQ-EDIT-010').map((d) => d.typeId)).toEqual([
      'anno_note',
      'anno_inline_note',
    ]);
  });

  it('provides annotation type guards and normalizeNoteText helper', () => {
    expect(MAX_NOTE_TEXT_LENGTH).toBe(16_384);

    for (const typeId of ['anno_box', 'anno_label', 'anno_note', 'anno_inline_note']) {
      expect(isAnnotationTypeId(typeId)).toBe(true);
    }
    expect(isAnnotationTypeId('gate_not')).toBe(false);
    expect(isAnnotationTypeId('anno_circle')).toBe(false);

    expect(isNoteAnnotationTypeId('anno_note')).toBe(true);
    expect(isNoteAnnotationTypeId('anno_inline_note')).toBe(true);
    expect(isNoteAnnotationTypeId('anno_box')).toBe(false);
    expect(isNoteAnnotationTypeId('anno_label')).toBe(false);

    expect(isResizableAnnotationTypeId('anno_box')).toBe(true);
    expect(isResizableAnnotationTypeId('anno_inline_note')).toBe(true);
    expect(isResizableAnnotationTypeId('anno_note')).toBe(false);
    expect(isResizableAnnotationTypeId('anno_label')).toBe(false);

    expect(normalizeNoteText('line1\r\nline2\rline3\n\tindented')).toBe(
      'line1\nline2\nline3\n\tindented',
    );
    expect(normalizeNoteText('a\u0000b\u0008c\u000bd\u000ce\u001ff\u007fg')).toBe('abcdefg');
    expect(normalizeNoteText('keep \t tab and \n newline — αβγ 🚀')).toBe(
      'keep \t tab and \n newline — αβγ 🚀',
    );
    expect(normalizeNoteText('')).toBe('');
  });

  it('defines COMP-022..COMP-036 descriptors, exact pins/coords, ALU_OPCODE_TABLE, and rotated pin positions', () => {
    // Wide gates & XNOR
    const and4 = getComponentDescriptor('gate_and_4');
    expect(and4).toMatchObject({
      reqId: 'COMP-028',
      category: 'Logic Gates',
      gridWidth: 3,
      gridHeight: 5,
      hasInnerActuator: false,
      defaultParams: {},
    });
    expect(and4?.inputs.map((p) => [p.name, p.index, p.localX, p.localY])).toEqual([
      ['in0', 0, 0, 1],
      ['in1', 1, 0, 2],
      ['in2', 2, 0, 3],
      ['in3', 3, 0, 4],
    ]);
    expect(and4?.outputs).toEqual([
      { name: 'out', direction: 'output', index: 0, bitWidth: 1, localX: 3, localY: 2 },
    ]);

    const and8 = getComponentDescriptor('gate_and_8');
    expect(and8).toMatchObject({
      reqId: 'COMP-029',
      category: 'Logic Gates',
      gridWidth: 3,
      gridHeight: 9,
      hasInnerActuator: false,
      defaultParams: {},
    });
    expect(and8?.inputs).toHaveLength(8);
    expect(and8?.inputs[0]).toMatchObject({ name: 'in0', index: 0, localX: 0, localY: 1 });
    expect(and8?.inputs[7]).toMatchObject({ name: 'in7', index: 7, localX: 0, localY: 8 });
    expect(and8?.outputs).toEqual([
      { name: 'out', direction: 'output', index: 0, bitWidth: 1, localX: 3, localY: 4 },
    ]);

    const nor4 = getComponentDescriptor('gate_nor_4');
    expect(nor4).toMatchObject({
      reqId: 'COMP-030',
      category: 'Logic Gates',
      gridWidth: 3,
      gridHeight: 5,
      hasInnerActuator: false,
      defaultParams: {},
    });
    expect(nor4?.inputs.map((p) => p.name)).toEqual(['in0', 'in1', 'in2', 'in3']);
    expect(nor4?.outputs[0]).toMatchObject({ name: 'out', localX: 3, localY: 2 });

    const nor8 = getComponentDescriptor('gate_nor_8');
    expect(nor8).toMatchObject({
      reqId: 'COMP-031',
      category: 'Logic Gates',
      gridWidth: 3,
      gridHeight: 9,
      hasInnerActuator: false,
      defaultParams: {},
    });
    expect(nor8?.inputs).toHaveLength(8);
    expect(nor8?.outputs[0]).toMatchObject({ name: 'out', localX: 3, localY: 4 });

    const xnor = getComponentDescriptor('gate_xnor');
    expect(xnor).toMatchObject({
      reqId: 'COMP-032',
      category: 'Logic Gates',
      gridWidth: 3,
      gridHeight: 2,
      hasInnerActuator: false,
      defaultParams: {},
    });
    expect(xnor?.inputs.map((p) => [p.name, p.localX, p.localY])).toEqual([
      ['a', 0, 0],
      ['b', 0, 2],
    ]);
    expect(xnor?.outputs.map((p) => [p.name, p.localX, p.localY])).toEqual([['out', 3, 1]]);

    // Multiplexers (COMP-023..COMP-027)
    const mux2_1 = getComponentDescriptor('mux_2to1_1');
    expect(mux2_1).toMatchObject({
      reqId: 'COMP-023',
      category: 'Multiplexers',
      gridWidth: 3,
      gridHeight: 5,
      hasInnerActuator: false,
      defaultParams: {},
    });
    expect(mux2_1?.inputs.map((p) => [p.name, p.index, p.localX, p.localY])).toEqual([
      ['a', 0, 0, 1],
      ['b', 1, 0, 2],
      ['sel', 2, 0, 4],
    ]);
    expect(mux2_1?.outputs.map((p) => [p.name, p.index, p.localX, p.localY])).toEqual([
      ['out', 0, 3, 2],
    ]);

    const mux2_4 = getComponentDescriptor('mux_2to1_4');
    expect(mux2_4).toMatchObject({
      reqId: 'COMP-024',
      category: 'Multiplexers',
      gridWidth: 4,
      gridHeight: 12,
      hasInnerActuator: false,
      defaultParams: {},
    });
    expect(mux2_4?.inputs).toHaveLength(9);
    expect(mux2_4?.inputs[0]).toMatchObject({ name: 'a0', index: 0, localX: 0, localY: 1 });
    expect(mux2_4?.inputs[4]).toMatchObject({ name: 'b0', index: 4, localX: 0, localY: 6 });
    expect(mux2_4?.inputs[8]).toMatchObject({ name: 'sel', index: 8, localX: 0, localY: 11 });
    expect(mux2_4?.outputs.map((p) => [p.name, p.index, p.localX, p.localY])).toEqual([
      ['out0', 0, 4, 4],
      ['out1', 1, 4, 5],
      ['out2', 2, 4, 6],
      ['out3', 3, 4, 7],
    ]);

    const mux2_8 = getComponentDescriptor('mux_2to1_8');
    expect(mux2_8).toMatchObject({
      reqId: 'COMP-025',
      category: 'Multiplexers',
      gridWidth: 4,
      gridHeight: 20,
      hasInnerActuator: false,
      defaultParams: {},
    });
    expect(mux2_8?.inputs).toHaveLength(17);
    expect(mux2_8?.inputs[0]).toMatchObject({ name: 'a0', index: 0, localX: 0, localY: 1 });
    expect(mux2_8?.inputs[8]).toMatchObject({ name: 'b0', index: 8, localX: 0, localY: 10 });
    expect(mux2_8?.inputs[16]).toMatchObject({ name: 'sel', index: 16, localX: 0, localY: 19 });
    expect(mux2_8?.outputs).toHaveLength(8);
    expect(mux2_8?.outputs[0]).toMatchObject({ name: 'out0', index: 0, localX: 4, localY: 6 });
    expect(mux2_8?.outputs[7]).toMatchObject({ name: 'out7', index: 7, localX: 4, localY: 13 });

    const mux4_1 = getComponentDescriptor('mux_4to1_1');
    expect(mux4_1).toMatchObject({
      reqId: 'COMP-026',
      category: 'Multiplexers',
      gridWidth: 3,
      gridHeight: 8,
      hasInnerActuator: false,
      defaultParams: {},
    });
    expect(mux4_1?.inputs.map((p) => [p.name, p.index, p.localX, p.localY])).toEqual([
      ['a', 0, 0, 1],
      ['b', 1, 0, 2],
      ['c', 2, 0, 3],
      ['d', 3, 0, 4],
      ['sel0', 4, 0, 6],
      ['sel1', 5, 0, 7],
    ]);
    expect(mux4_1?.outputs).toEqual([
      { name: 'out', direction: 'output', index: 0, bitWidth: 1, localX: 3, localY: 4 },
    ]);

    const mux4_4 = getComponentDescriptor('mux_4to1_4');
    expect(mux4_4).toMatchObject({
      reqId: 'COMP-027',
      category: 'Multiplexers',
      gridWidth: 4,
      gridHeight: 23,
      hasInnerActuator: false,
      defaultParams: {},
    });
    expect(mux4_4?.inputs).toHaveLength(18);
    expect(mux4_4?.inputs[0]).toMatchObject({ name: 'a0', index: 0, localX: 0, localY: 1 });
    expect(mux4_4?.inputs[4]).toMatchObject({ name: 'b0', index: 4, localX: 0, localY: 6 });
    expect(mux4_4?.inputs[8]).toMatchObject({ name: 'c0', index: 8, localX: 0, localY: 11 });
    expect(mux4_4?.inputs[12]).toMatchObject({ name: 'd0', index: 12, localX: 0, localY: 16 });
    expect(mux4_4?.inputs[16]).toMatchObject({ name: 'sel0', index: 16, localX: 0, localY: 21 });
    expect(mux4_4?.inputs[17]).toMatchObject({ name: 'sel1', index: 17, localX: 0, localY: 22 });
    expect(mux4_4?.outputs[0]).toMatchObject({ name: 'out0', index: 0, localX: 4, localY: 9 });
    expect(mux4_4?.outputs[3]).toMatchObject({ name: 'out3', index: 3, localX: 4, localY: 12 });

    // Rolling 8-bit latch (COMP-022)
    const rollLatch = getComponentDescriptor('seq_roll_latch_8');
    expect(rollLatch).toMatchObject({
      reqId: 'COMP-022',
      category: 'Sequential',
      gridWidth: 5,
      gridHeight: 16,
      hasInnerActuator: false,
      defaultParams: {},
    });
    expect(rollLatch?.inputs).toHaveLength(14);
    expect(rollLatch?.inputs[0]).toMatchObject({ name: 'd0', index: 0, localX: 0, localY: 1 });
    expect(rollLatch?.inputs.slice(8).map((p) => [p.name, p.index, p.localX, p.localY])).toEqual([
      ['load', 8, 0, 10],
      ['dir', 9, 0, 11],
      ['cin', 10, 0, 12],
      ['thru_c', 11, 0, 13],
      ['clk', 12, 0, 14],
      ['rst', 13, 0, 15],
    ]);
    expect(rollLatch?.outputs).toHaveLength(9);
    expect(rollLatch?.outputs[0]).toMatchObject({ name: 'q0', index: 0, localX: 5, localY: 1 });
    expect(rollLatch?.outputs[8]).toMatchObject({ name: 'cout', index: 8, localX: 5, localY: 10 });

    // 8-bit ALU (COMP-033)
    const alu = getComponentDescriptor('arith_alu_8');
    expect(alu).toMatchObject({
      reqId: 'COMP-033',
      category: 'Arithmetic',
      gridWidth: 6,
      gridHeight: 22,
      hasInnerActuator: false,
      defaultParams: {},
    });
    expect(alu?.inputs).toHaveLength(19);
    expect(alu?.inputs[0]).toMatchObject({ name: 'a0', index: 0, localX: 0, localY: 1 });
    expect(alu?.inputs[8]).toMatchObject({ name: 'b0', index: 8, localX: 0, localY: 10 });
    expect(alu?.inputs.slice(16).map((p) => [p.name, p.index, p.localX, p.localY])).toEqual([
      ['op0', 16, 0, 19],
      ['op1', 17, 0, 20],
      ['op2', 18, 0, 21],
    ]);
    expect(alu?.outputs).toHaveLength(12);
    expect(alu?.outputs[0]).toMatchObject({ name: 'out0', index: 0, localX: 6, localY: 5 });
    expect(alu?.outputs.slice(8).map((p) => [p.name, p.index, p.localX, p.localY])).toEqual([
      ['zero', 8, 6, 14],
      ['carry', 9, 6, 15],
      ['neg', 10, 6, 16],
      ['ovf', 11, 6, 17],
    ]);
    expect(ALU_OPCODE_TABLE.map((row) => [row.bits, row.mnemonic])).toEqual([
      ['000', 'ADD'],
      ['001', 'SUB'],
      ['010', 'ROL'],
      ['011', 'ROR'],
      ['100', 'AND'],
      ['101', 'OR'],
      ['110', 'XOR'],
      ['111', 'NEG'],
    ]);
    for (const row of ALU_OPCODE_TABLE) {
      expect(alu?.description).toContain(row.bits);
      expect(alu?.description).toContain(row.mnemonic);
    }
    expect(alu?.description).toContain('zero (Z)');
    expect(alu?.description).toContain('neg (N)');

    // Memory (COMP-035)
    const mem = getComponentDescriptor('mem_rw_64k');
    expect(mem).toMatchObject({
      reqId: 'COMP-035',
      category: 'Memory',
      gridWidth: 7,
      gridHeight: 30,
      hasInnerActuator: false,
      defaultParams: { readOnly: false },
    });
    expect(mem?.inputs).toHaveLength(26);
    expect(mem?.inputs[0]).toMatchObject({ name: 'a0', index: 0, localX: 0, localY: 1 });
    expect(mem?.inputs[15]).toMatchObject({ name: 'a15', index: 15, localX: 0, localY: 16 });
    expect(mem?.inputs[16]).toMatchObject({ name: 'din0', index: 16, localX: 0, localY: 18 });
    expect(mem?.inputs[23]).toMatchObject({ name: 'din7', index: 23, localX: 0, localY: 25 });
    expect(mem?.inputs[24]).toMatchObject({ name: 'rw', index: 24, localX: 0, localY: 27 });
    expect(mem?.inputs[25]).toMatchObject({ name: 'clk', index: 25, localX: 0, localY: 28 });
    expect(mem?.outputs).toHaveLength(8);
    expect(mem?.outputs[0]).toMatchObject({ name: 'dout0', index: 0, localX: 7, localY: 10 });
    expect(mem?.outputs[7]).toMatchObject({ name: 'dout7', index: 7, localX: 7, localY: 17 });

    // ASCII Rolling Display (COMP-034)
    const ascii = getComponentDescriptor('io_ascii_display');
    expect(ascii).toMatchObject({
      reqId: 'COMP-034',
      category: 'Indicators & Displays',
      gridWidth: 15,
      gridHeight: 12,
      hasInnerActuator: false,
      defaultParams: {},
    });
    expect(ascii?.inputs).toHaveLength(10);
    expect(ascii?.inputs[0]).toMatchObject({ name: 'd0', index: 0, localX: 0, localY: 1 });
    expect(ascii?.inputs[8]).toMatchObject({ name: 'clk', index: 8, localX: 0, localY: 10 });
    expect(ascii?.inputs[9]).toMatchObject({ name: 'rst', index: 9, localX: 0, localY: 11 });
    expect(ascii?.outputs).toEqual([]);

    // 16x16 Dot Matrix (COMP-036)
    const dotMatrix = getComponentDescriptor('io_dot_matrix_16');
    expect(dotMatrix).toMatchObject({
      reqId: 'COMP-036',
      category: 'Indicators & Displays',
      gridWidth: 14,
      gridHeight: 14,
      hasInnerActuator: false,
      defaultParams: { color: 'red' },
    });
    expect(dotMatrix?.inputs).toHaveLength(11);
    expect(dotMatrix?.inputs[0]).toMatchObject({ name: 'a0', index: 0, localX: 0, localY: 1 });
    expect(dotMatrix?.inputs[8]).toMatchObject({ name: 'val', index: 8, localX: 0, localY: 10 });
    expect(dotMatrix?.inputs[9]).toMatchObject({ name: 'clk', index: 9, localX: 0, localY: 11 });
    expect(dotMatrix?.inputs[10]).toMatchObject({ name: 'rst', index: 10, localX: 0, localY: 12 });
    expect(dotMatrix?.outputs).toEqual([]);

    // searchCatalog continues filtering on name/category/typeId/reqId only (not description)
    expect(searchCatalog('Multiplexers').map((d) => d.typeId)).toEqual([
      'mux_2to1_1',
      'mux_2to1_4',
      'mux_2to1_8',
      'mux_4to1_1',
      'mux_4to1_4',
      'mux_4to1_8',
      'mux_8to1_1',
      'dec_2to4',
      'dec_3to8',
    ]);
    expect(searchCatalog('Memory').map((d) => d.typeId)).toEqual(['mem_rw_64k']);
    expect(searchCatalog('logic').map((d) => d.typeId)).not.toContain('arith_alu_8');

    // Pin world positions across 0/90/180/270 for asymmetric footprints
    const checkRotation = (
      typeId: PlacedComponent['typeId'],
      pinName: string,
      expectedByRot: Record<0 | 90 | 180 | 270, [number, number]>,
    ) => {
      for (const rot of [0, 90, 180, 270] as const) {
        const pins = getComponentPinWorldPositions({
          id: asComponentId(1),
          typeId,
          x: asGridX(10),
          y: asGridY(20),
          rotation: rot,
          label: '',
          params: {},
        });
        const pin = pins.find((p) => p.name === pinName);
        expect([pin?.x, pin?.y]).toEqual(expectedByRot[rot]);
      }
    };

    checkRotation('seq_roll_latch_8', 'cout', {
      0: [15, 21 + 9], // (5, 10) -> (15, 30)
      90: [10 + 16 - 10, 20 + 5], // (16, 25)
      180: [10 + 5 - 5, 20 + 16 - 10], // (10, 26)
      270: [10 + 10, 20 + 5 - 5], // (20, 20)
    });
    checkRotation('mux_4to1_4', 'sel1', {
      0: [10, 42], // (0, 22)
      90: [10 + 23 - 22, 20], // (11, 20)
      180: [10 + 4, 20 + 23 - 22], // (14, 21)
      270: [10 + 22, 20 + 4], // (32, 24)
    });
    checkRotation('arith_alu_8', 'ovf', {
      0: [16, 37], // (6, 17)
      90: [10 + 22 - 17, 26], // (15, 26)
      180: [10, 20 + 22 - 17], // (10, 25)
      270: [10 + 17, 20], // (27, 20)
    });
    checkRotation('mem_rw_64k', 'clk', {
      0: [10, 48], // (0, 28)
      90: [10 + 30 - 28, 20], // (12, 20)
      180: [17, 20 + 30 - 28], // (17, 22)
      270: [10 + 28, 27], // (38, 27)
    });
    checkRotation('io_dot_matrix_16', 'rst', {
      0: [10, 32], // (0, 12)
      90: [10 + 14 - 12, 20], // (12, 20)
      180: [24, 20 + 14 - 12], // (24, 22)
      270: [10 + 12, 34], // (22, 34)
    });
    checkRotation('gate_xnor', 'b', {
      0: [10, 22], // (0, 2)
      90: [10, 20],
      180: [13, 20],
      270: [12, 23],
    });
  });

  it('findOverlappingPinNames detects wires, existing/extra components, rotations, and custom ICs while excluding self and annotations', () => {
    const customHalfAdder: SubcircuitDefinition = {
      id: asSubcircuitId('ic-ha'),
      typeId: 'custom_half_adder',
      name: 'Half Adder',
      inputs: [
        { name: 'a', direction: 'input', x: asGridX(0), y: asGridY(0), bitWidth: 1 },
        { name: 'b', direction: 'input', x: asGridX(0), y: asGridY(2), bitWidth: 1 },
      ],
      outputs: [{ name: 'sum', direction: 'output', x: asGridX(4), y: asGridY(1), bitWidth: 1 }],
      schematic: createEmptySchematic(),
      updatedAt: '2026-11-28T00:00:00Z',
    };
    const registry = createCustomIcRegistry([customHalfAdder]);

    const schematic = {
      components: [
        {
          id: asComponentId(1),
          typeId: 'io_switch' as const,
          x: asGridX(0),
          y: asGridY(0),
          rotation: 0 as const,
          label: '',
          params: {},
        }, // out at (2, 1)
        {
          id: asComponentId(2),
          typeId: 'gate_not' as const,
          x: asGridX(10),
          y: asGridY(10),
          rotation: 0 as const,
          label: '',
          params: {},
        }, // in at (10, 11), out at (13, 11)
      ],
      wires: [
        {
          id: asWireId('h'),
          x1: asGridX(4),
          y1: asGridY(1),
          x2: asGridX(9),
          y2: asGridY(1),
          bitWidth: 1 as const,
        },
        {
          id: asWireId('v'),
          x1: asGridX(15),
          y1: asGridY(4),
          x2: asGridX(15),
          y2: asGridY(9),
          bitWidth: 1 as const,
        },
        {
          id: asWireId('z'),
          x1: asGridX(20),
          y1: asGridY(5),
          x2: asGridX(20),
          y2: asGridY(5),
          bitWidth: 1 as const,
        },
        {
          id: asWireId('diag'),
          x1: asGridX(30),
          y1: asGridY(30),
          x2: asGridX(35),
          y2: asGridY(35),
          bitWidth: 1 as const,
        },
      ],
    };

    // gate_not at (5, 0): in=(5,1) overlaps 'h', out=(8,1) overlaps 'h'
    expect(
      findOverlappingPinNames(schematic, {
        id: asComponentId(3),
        typeId: 'gate_not',
        x: asGridX(5),
        y: asGridY(0),
        rotation: 0,
        label: '',
        params: {},
      }),
    ).toEqual(['in', 'out']);

    // Self-overlap exclusion even when comp is already in schematic
    expect(findOverlappingPinNames(schematic, schematic.components[1] as PlacedComponent)).toEqual(
      [],
    );

    // Vertical wire & zero-length wire & rotation 90
    // gate_not rotated 90 at (13, 5): gridWidth=3, gridHeight=2 => in=(14,5), out=(14,8); at (14, 5): in=(15,5) on 'v', out=(15,8) on 'v'
    expect(
      findOverlappingPinNames(schematic, {
        id: asComponentId(4),
        typeId: 'gate_not',
        x: asGridX(14),
        y: asGridY(5),
        rotation: 90,
        label: '',
        params: {},
      }),
    ).toEqual(['in', 'out']);

    // Zero-length wire at (20,5): io_led at (20,4) has in=(20,5)
    expect(
      findOverlappingPinNames(schematic, {
        id: asComponentId(5),
        typeId: 'io_led',
        x: asGridX(20),
        y: asGridY(4),
        rotation: 0,
        label: '',
        params: {},
      }),
    ).toEqual(['in']);

    // Non-orthogonal guard: interior of diag AABB does NOT overlap, endpoint DOES overlap
    expect(
      findOverlappingPinNames(schematic, {
        id: asComponentId(6),
        typeId: 'io_led',
        x: asGridX(32),
        y: asGridY(31),
        rotation: 0,
        label: '',
        params: {},
      }),
    ).toEqual([]);
    expect(
      findOverlappingPinNames(schematic, {
        id: asComponentId(7),
        typeId: 'io_led',
        x: asGridX(30),
        y: asGridY(29),
        rotation: 0,
        label: '',
        params: {},
      }),
    ).toEqual(['in']);

    // Custom IC + extraComponents overlap (and self-exclusion in extraComponents)
    const sibling: PlacedComponent = {
      id: asComponentId(99),
      typeId: 'io_switch',
      x: asGridX(2),
      y: asGridY(1),
      rotation: 0,
      label: '',
      params: {},
    }; // out=(4,2)
    expect(
      findOverlappingPinNames(
        schematic,
        {
          id: asComponentId(8),
          typeId: 'custom_half_adder',
          x: asGridX(4),
          y: asGridY(0),
          rotation: 0,
          label: '',
          params: {},
        }, // a=(4,1) on 'h', b=(4,2) on sibling.out, sum=(8,1) on 'h'
        registry,
        [sibling],
      ),
    ).toEqual(['a', 'b', 'sum']);

    // Annotations always return []
    expect(
      findOverlappingPinNames(schematic, {
        id: asComponentId(9),
        typeId: 'anno_box',
        x: asGridX(0),
        y: asGridY(0),
        rotation: 0,
        label: '',
        params: {},
      }),
    ).toEqual([]);
  });

  it('defines COMP-037..COMP-047 and TUNNEL_CATALOG (anno_tunnel) with exact pins, categories, defaultParams, and rotated coordinates', () => {
    const reg8 = getComponentDescriptor('seq_reg_8');
    expect(reg8).toMatchObject({
      reqId: 'COMP-037',
      name: '8-Bit Register',
      category: 'Sequential',
      gridWidth: 5,
      gridHeight: 13,
      hasInnerActuator: false,
      defaultParams: {},
    });
    expect(reg8?.inputs).toHaveLength(11);
    expect(reg8?.inputs[0]).toMatchObject({ name: 'd0', index: 0, localX: 0, localY: 1 });
    expect(reg8?.inputs[7]).toMatchObject({ name: 'd7', index: 7, localX: 0, localY: 8 });
    expect(reg8?.inputs.slice(8).map((p) => [p.name, p.index, p.localX, p.localY])).toEqual([
      ['we', 8, 0, 10],
      ['clk', 9, 0, 11],
      ['rst', 10, 0, 12],
    ]);
    expect(reg8?.outputs).toHaveLength(8);
    expect(reg8?.outputs[0]).toMatchObject({ name: 'q0', index: 0, localX: 5, localY: 1 });
    expect(reg8?.outputs[7]).toMatchObject({ name: 'q7', index: 7, localX: 5, localY: 8 });

    const reg4 = getComponentDescriptor('seq_reg_4');
    expect(reg4).toMatchObject({
      reqId: 'COMP-038',
      name: '4-Bit Register',
      category: 'Sequential',
      gridWidth: 5,
      gridHeight: 9,
      hasInnerActuator: false,
      defaultParams: {},
    });
    expect(reg4?.inputs.map((p) => [p.name, p.index, p.localX, p.localY])).toEqual([
      ['d0', 0, 0, 1],
      ['d1', 1, 0, 2],
      ['d2', 2, 0, 3],
      ['d3', 3, 0, 4],
      ['we', 4, 0, 6],
      ['clk', 5, 0, 7],
      ['rst', 6, 0, 8],
    ]);
    expect(reg4?.outputs.map((p) => [p.name, p.index, p.localX, p.localY])).toEqual([
      ['q0', 0, 5, 1],
      ['q1', 1, 5, 2],
      ['q2', 2, 5, 3],
      ['q3', 3, 5, 4],
    ]);

    const pc8 = getComponentDescriptor('seq_pc_8');
    expect(pc8).toMatchObject({
      reqId: 'COMP-039',
      name: '8-Bit Program Counter',
      category: 'Sequential',
      gridWidth: 5,
      gridHeight: 14,
      hasInnerActuator: false,
      defaultParams: {},
    });
    expect(pc8?.inputs).toHaveLength(12);
    expect(pc8?.inputs.slice(8).map((p) => [p.name, p.index, p.localX, p.localY])).toEqual([
      ['load', 8, 0, 10],
      ['inc', 9, 0, 11],
      ['clk', 10, 0, 12],
      ['rst', 11, 0, 13],
    ]);
    expect(pc8?.outputs).toHaveLength(9);
    expect(pc8?.outputs[0]).toMatchObject({ name: 'q0', index: 0, localX: 5, localY: 1 });
    expect(pc8?.outputs[7]).toMatchObject({ name: 'q7', index: 7, localX: 5, localY: 8 });
    expect(pc8?.outputs[8]).toMatchObject({ name: 'cout', index: 8, localX: 5, localY: 11 });

    const regfile = getComponentDescriptor('seq_regfile_4x8');
    expect(regfile).toMatchObject({
      reqId: 'COMP-040',
      name: '4x8 Register File',
      category: 'Sequential',
      gridWidth: 7,
      gridHeight: 22,
      hasInnerActuator: false,
      defaultParams: {},
    });
    expect(regfile?.inputs).toHaveLength(17);
    expect(regfile?.inputs[0]).toMatchObject({ name: 'din0', index: 0, localX: 0, localY: 1 });
    expect(regfile?.inputs[7]).toMatchObject({ name: 'din7', index: 7, localX: 0, localY: 8 });
    expect(regfile?.inputs.slice(8).map((p) => [p.name, p.index, p.localX, p.localY])).toEqual([
      ['wa0', 8, 0, 10],
      ['wa1', 9, 0, 11],
      ['we', 10, 0, 12],
      ['ra0', 11, 0, 14],
      ['ra1', 12, 0, 15],
      ['rb0', 13, 0, 17],
      ['rb1', 14, 0, 18],
      ['clk', 15, 0, 20],
      ['rst', 16, 0, 21],
    ]);
    expect(regfile?.outputs).toHaveLength(16);
    expect(regfile?.outputs[0]).toMatchObject({ name: 'qa0', index: 0, localX: 7, localY: 1 });
    expect(regfile?.outputs[7]).toMatchObject({ name: 'qa7', index: 7, localX: 7, localY: 8 });
    expect(regfile?.outputs[8]).toMatchObject({ name: 'qb0', index: 8, localX: 7, localY: 10 });
    expect(regfile?.outputs[15]).toMatchObject({ name: 'qb7', index: 15, localX: 7, localY: 17 });

    const ring4 = getComponentDescriptor('seq_ring_4');
    expect(ring4).toMatchObject({
      reqId: 'COMP-041',
      name: '4-Phase Ring Counter',
      category: 'Sequential',
      gridWidth: 4,
      gridHeight: 6,
      hasInnerActuator: false,
      defaultParams: {},
    });
    expect(ring4?.inputs.map((p) => [p.name, p.index, p.localX, p.localY])).toEqual([
      ['clk', 0, 0, 1],
      ['halt', 1, 0, 3],
      ['rst', 2, 0, 4],
    ]);
    expect(ring4?.outputs.map((p) => [p.name, p.index, p.localX, p.localY])).toEqual([
      ['t0', 0, 4, 1],
      ['t1', 1, 4, 2],
      ['t2', 2, 4, 3],
      ['t3', 3, 4, 4],
    ]);

    const dec2 = getComponentDescriptor('dec_2to4');
    expect(dec2).toMatchObject({
      reqId: 'COMP-042',
      name: '2:4 Decoder',
      category: 'Multiplexers',
      gridWidth: 4,
      gridHeight: 6,
      hasInnerActuator: false,
      defaultParams: {},
    });
    expect(dec2?.inputs.map((p) => [p.name, p.index, p.localX, p.localY])).toEqual([
      ['sel0', 0, 0, 2],
      ['sel1', 1, 0, 3],
      ['en', 2, 0, 5],
    ]);
    expect(dec2?.outputs.map((p) => [p.name, p.index, p.localX, p.localY])).toEqual([
      ['y0', 0, 4, 1],
      ['y1', 1, 4, 2],
      ['y2', 2, 4, 3],
      ['y3', 3, 4, 4],
    ]);

    const dec3 = getComponentDescriptor('dec_3to8');
    expect(dec3).toMatchObject({
      reqId: 'COMP-043',
      name: '3:8 Decoder',
      category: 'Multiplexers',
      gridWidth: 4,
      gridHeight: 10,
      hasInnerActuator: false,
      defaultParams: {},
    });
    expect(dec3?.inputs.map((p) => [p.name, p.index, p.localX, p.localY])).toEqual([
      ['sel0', 0, 0, 3],
      ['sel1', 1, 0, 4],
      ['sel2', 2, 0, 5],
      ['en', 3, 0, 8],
    ]);
    expect(dec3?.outputs).toHaveLength(8);
    expect(dec3?.outputs[0]).toMatchObject({ name: 'y0', index: 0, localX: 4, localY: 1 });
    expect(dec3?.outputs[7]).toMatchObject({ name: 'y7', index: 7, localX: 4, localY: 8 });

    const mux4_8 = getComponentDescriptor('mux_4to1_8');
    expect(mux4_8).toMatchObject({
      reqId: 'COMP-044',
      name: '4:1 MUX (8-Bit)',
      category: 'Multiplexers',
      gridWidth: 5,
      gridHeight: 39,
      hasInnerActuator: false,
      defaultParams: {},
    });
    expect(mux4_8?.inputs).toHaveLength(34);
    expect(mux4_8?.inputs[0]).toMatchObject({ name: 'a0', index: 0, localX: 0, localY: 1 });
    expect(mux4_8?.inputs[8]).toMatchObject({ name: 'b0', index: 8, localX: 0, localY: 10 });
    expect(mux4_8?.inputs[16]).toMatchObject({ name: 'c0', index: 16, localX: 0, localY: 19 });
    expect(mux4_8?.inputs[24]).toMatchObject({ name: 'd0', index: 24, localX: 0, localY: 28 });
    expect(mux4_8?.inputs[32]).toMatchObject({ name: 'sel0', index: 32, localX: 0, localY: 37 });
    expect(mux4_8?.inputs[33]).toMatchObject({ name: 'sel1', index: 33, localX: 0, localY: 38 });
    expect(mux4_8?.outputs).toHaveLength(8);
    expect(mux4_8?.outputs[0]).toMatchObject({ name: 'out0', index: 0, localX: 5, localY: 15 });
    expect(mux4_8?.outputs[7]).toMatchObject({ name: 'out7', index: 7, localX: 5, localY: 22 });

    const mux8_1 = getComponentDescriptor('mux_8to1_1');
    expect(mux8_1).toMatchObject({
      reqId: 'COMP-045',
      name: '8:1 MUX (1-Bit)',
      category: 'Multiplexers',
      gridWidth: 4,
      gridHeight: 13,
      hasInnerActuator: false,
      defaultParams: {},
    });
    expect(mux8_1?.inputs).toHaveLength(11);
    expect(mux8_1?.inputs[0]).toMatchObject({ name: 'in0', index: 0, localX: 0, localY: 1 });
    expect(mux8_1?.inputs[7]).toMatchObject({ name: 'in7', index: 7, localX: 0, localY: 8 });
    expect(mux8_1?.inputs[8]).toMatchObject({ name: 'sel0', index: 8, localX: 0, localY: 10 });
    expect(mux8_1?.inputs[10]).toMatchObject({ name: 'sel2', index: 10, localX: 0, localY: 12 });
    expect(mux8_1?.outputs).toEqual([
      { name: 'out', direction: 'output', index: 0, bitWidth: 1, localX: 4, localY: 5 },
    ]);

    const asciiIn = getComponentDescriptor('io_ascii_input');
    expect(asciiIn).toMatchObject({
      reqId: 'COMP-046',
      name: 'ASCII Key Input',
      category: 'Inputs & Sources',
      gridWidth: 5,
      gridHeight: 9,
      inputs: [],
      hasInnerActuator: true,
      defaultParams: { value: 65 },
    });
    expect(asciiIn?.outputs).toHaveLength(8);
    expect(asciiIn?.outputs[0]).toMatchObject({ name: 'out0', index: 0, localX: 5, localY: 1 });
    expect(asciiIn?.outputs[7]).toMatchObject({ name: 'out7', index: 7, localX: 5, localY: 8 });
    const asciiP1 = getDefaultParams('io_ascii_input');
    const asciiP2 = getDefaultParams('io_ascii_input');
    expect(asciiP1).toEqual({ value: 65 });
    expect(asciiP1).not.toBe(asciiP2);

    const const1 = getComponentDescriptor('io_const_1');
    expect(const1).toMatchObject({
      reqId: 'COMP-047',
      name: 'Constant HIGH (1)',
      category: 'Inputs & Sources',
      gridWidth: 2,
      gridHeight: 2,
      inputs: [],
      outputs: [{ name: 'out', direction: 'output', index: 0, bitWidth: 1, localX: 2, localY: 1 }],
      hasInnerActuator: false,
      defaultParams: {},
    });

    const tunnel = getComponentDescriptor('anno_tunnel');
    expect(tunnel).toMatchObject({
      typeId: 'anno_tunnel',
      reqId: 'REQ-NET-008',
      name: 'Net Tunnel',
      category: 'Subcircuit Ports',
      gridWidth: 2,
      gridHeight: 2,
      inputs: [{ name: 'io', direction: 'input', index: 0, bitWidth: 1, localX: 0, localY: 1 }],
      outputs: [],
      hasInnerActuator: false,
      defaultLabel: '',
      defaultParams: {},
    });
    expect(tunnel?.isAnnotation).toBeUndefined();
    expect(tunnel?.isPortMarker).toBeUndefined();

    // Verify anno_tunnel pin coordinates across 0/90/180/270 rotations
    expect(
      ([0, 90, 180, 270] as const).map((rotation) => {
        const pins = getComponentPinWorldPositions({
          id: asComponentId(500),
          typeId: 'anno_tunnel',
          x: asGridX(10),
          y: asGridY(20),
          rotation,
          label: 'BUS',
          params: {},
        });
        return [rotation, pins[0]?.x, pins[0]?.y];
      }),
    ).toEqual([
      [0, 10, 21],
      [90, 11, 20],
      [180, 12, 21],
      [270, 11, 22],
    ]);

    expect(searchCatalog('decoder').map((d) => d.typeId)).toEqual(['dec_2to4', 'dec_3to8']);
    expect(searchCatalog('ascii').map((d) => d.typeId)).toEqual([
      'io_ascii_input',
      'io_ascii_display',
    ]);
    expect(searchCatalog('Subcircuit Ports').map((d) => d.typeId)).toEqual([
      'port_input',
      'port_output',
      'anno_tunnel',
    ]);
  });
});
