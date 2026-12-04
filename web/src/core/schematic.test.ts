import { describe, expect, it } from 'vitest';
import { getComponentPinWorldPositions } from './catalog';
import { asComponentId, asGridX, asGridY, asSubcircuitId } from './ids';
import {
  PINNABLE_IO_TYPE_IDS,
  type PlacedComponent,
  type SubcircuitDefinition,
  createCustomIcRegistry,
  createEmptyProject,
  createEmptySchematic,
  getMaxComponentId,
  isAnnotationTypeId,
  isBuiltinComponentTypeId,
  isCustomComponentTypeId,
  isPinnableIoType,
  isPortMarkerTypeId,
  isTunnelTypeId,
  rotateRotationDeg,
} from './schematic';

describe('core schematic helpers & pin rotations', () => {
  it('computes world pin coordinates across 0/90/180/270 rotations for 2x2 and 3x2 parts', () => {
    const baseNot: PlacedComponent = {
      id: asComponentId(1),
      typeId: 'gate_not',
      x: asGridX(10),
      y: asGridY(20),
      rotation: 0,
      label: '',
      params: {},
    };

    expect(getComponentPinWorldPositions(baseNot).map((p) => [p.name, p.x, p.y])).toEqual([
      ['in', 10, 21],
      ['out', 12, 21],
    ]);
    expect(
      getComponentPinWorldPositions({ ...baseNot, rotation: 90 }).map((p) => [p.name, p.x, p.y]),
    ).toEqual([
      ['in', 11, 20],
      ['out', 11, 22],
    ]);
    expect(
      getComponentPinWorldPositions({ ...baseNot, rotation: 180 }).map((p) => [p.name, p.x, p.y]),
    ).toEqual([
      ['in', 12, 21],
      ['out', 10, 21],
    ]);
    expect(
      getComponentPinWorldPositions({ ...baseNot, rotation: 270 }).map((p) => [p.name, p.x, p.y]),
    ).toEqual([
      ['in', 11, 22],
      ['out', 11, 20],
    ]);

    const baseAnd: PlacedComponent = {
      id: asComponentId(2),
      typeId: 'gate_and',
      x: asGridX(0),
      y: asGridY(0),
      rotation: 0,
      label: '',
      params: {},
    };
    expect(getComponentPinWorldPositions(baseAnd).map((p) => [p.name, p.x, p.y])).toEqual([
      ['a', 0, 0],
      ['b', 0, 2],
      ['out', 3, 1],
    ]);
    expect(
      getComponentPinWorldPositions({ ...baseAnd, rotation: 90 }).map((p) => [p.name, p.x, p.y]),
    ).toEqual([
      ['a', 2, 0],
      ['b', 0, 0],
      ['out', 1, 3],
    ]);
  });

  it('rotates custom IC pins accurately', () => {
    const icDef: SubcircuitDefinition = {
      id: asSubcircuitId('ic-buf'),
      typeId: 'custom_buf',
      name: 'Buf',
      inputs: [{ name: 'in0', direction: 'input', x: asGridX(0), y: asGridY(0), bitWidth: 1 }],
      outputs: [{ name: 'out0', direction: 'output', x: asGridX(4), y: asGridY(0), bitWidth: 1 }],
      schematic: createEmptySchematic(),
      updatedAt: '2026-11-22T00:00:00Z',
    };
    const registry = createCustomIcRegistry([icDef]);
    const comp: PlacedComponent = {
      id: asComponentId(3),
      typeId: 'custom_buf',
      x: asGridX(4),
      y: asGridY(5),
      rotation: 180,
      label: 'U1',
      params: {},
    };
    expect(getComponentPinWorldPositions(comp, registry).map((p) => [p.name, p.x, p.y])).toEqual([
      ['in0', 8, 6],
      ['out0', 4, 6],
    ]);
  });

  it('finds max ComponentId across root schematic and custom ICs', () => {
    const project = createEmptyProject('p1', 'Test', '2026-11-22T00:00:00Z');
    expect(getMaxComponentId(project.schematic, project.customIcs)).toBeNull();

    const ic: SubcircuitDefinition = {
      id: asSubcircuitId('ic-1'),
      typeId: 'custom_sub',
      name: 'Sub',
      inputs: [],
      outputs: [],
      schematic: {
        components: [
          {
            id: asComponentId(42),
            typeId: 'gate_not',
            x: asGridX(0),
            y: asGridY(0),
            rotation: 0,
            label: '',
            params: {},
          },
        ],
        wires: [],
      },
      updatedAt: '2026-11-22T00:00:00Z',
    };

    const maxId = getMaxComponentId(
      {
        components: [
          {
            id: asComponentId(5),
            typeId: 'io_led',
            x: asGridX(0),
            y: asGridY(0),
            rotation: 0,
            label: '',
            params: { color: 'red' },
          },
        ],
        wires: [],
      },
      [ic],
    );
    expect(maxId).toBe(42);
    expect(rotateRotationDeg(0, -90)).toBe(270);
    expect(rotateRotationDeg(270, 90)).toBe(0);
  });

  it('classifies anno_box and anno_label exclusively via isAnnotationTypeId', () => {
    expect(isAnnotationTypeId('anno_box')).toBe(true);
    expect(isAnnotationTypeId('anno_label')).toBe(true);
    for (const nonAnnotation of ['gate_not', 'port_input', 'custom_foo', 'anno_unknown', '']) {
      expect(isAnnotationTypeId(nonAnnotation)).toBe(false);
    }

    for (const annoType of ['anno_box', 'anno_label'] as const) {
      expect(isBuiltinComponentTypeId(annoType)).toBe(false);
      expect(isPortMarkerTypeId(annoType)).toBe(false);
      expect(isCustomComponentTypeId(annoType)).toBe(false);
    }
  });

  it('classifies anno_tunnel exclusively via isTunnelTypeId and all 11 COMP-037..047 via isBuiltinComponentTypeId', () => {
    expect(isTunnelTypeId('anno_tunnel')).toBe(true);
    for (const nonTunnel of [
      'anno_box',
      'anno_label',
      'anno_note',
      'anno_inline_note',
      'port_input',
      'port_output',
      'gate_not',
      'custom_tunnel',
      '',
    ]) {
      expect(isTunnelTypeId(nonTunnel)).toBe(false);
    }

    expect(isAnnotationTypeId('anno_tunnel')).toBe(false);
    expect(isBuiltinComponentTypeId('anno_tunnel')).toBe(false);
    expect(isPortMarkerTypeId('anno_tunnel')).toBe(false);
    expect(isCustomComponentTypeId('anno_tunnel')).toBe(false);

    for (const newBuiltin of [
      'seq_reg_8',
      'seq_reg_4',
      'seq_pc_8',
      'seq_regfile_4x8',
      'seq_ring_4',
      'dec_2to4',
      'dec_3to8',
      'mux_4to1_8',
      'mux_8to1_1',
      'io_ascii_input',
      'io_const_1',
    ] as const) {
      expect(isBuiltinComponentTypeId(newBuiltin)).toBe(true);
      expect(isTunnelTypeId(newBuiltin)).toBe(false);
      expect(isAnnotationTypeId(newBuiltin)).toBe(false);
    }
  });

  it('allows zoom pinning exclusively for the 10 interactive IO types via PINNABLE_IO_TYPE_IDS / isPinnableIoType', () => {
    const expectedEligible = [
      'io_button',
      'io_switch',
      'io_input_8',
      'io_ascii_input',
      'io_led',
      'io_7seg',
      'io_color_led',
      'io_scope_8',
      'io_ascii_display',
      'io_dot_matrix_16',
    ] as const;
    expect(PINNABLE_IO_TYPE_IDS.size).toBe(10);
    for (const typeId of expectedEligible) {
      expect(PINNABLE_IO_TYPE_IDS.has(typeId)).toBe(true);
      expect(isPinnableIoType(typeId)).toBe(true);
    }
    for (const excluded of [
      'io_clock',
      'io_const_1',
      'anno_tunnel',
      'port_input',
      'port_output',
      'mem_rw_64k',
      'arith_adder_8',
      'arith_alu_8',
      'gate_not',
      'gate_and',
      'mux_2to1_1',
      'ff_d',
      'seq_counter_8',
      'anno_box',
      'anno_label',
      'custom_my_ic',
      '',
    ]) {
      expect(isPinnableIoType(excluded)).toBe(false);
    }
  });
});
