import { describe, expect, it } from 'vitest';
import { getComponentPinWorldPositions } from './catalog';
import { asComponentId, asGridX, asGridY, asSubcircuitId } from './ids';
import {
  type PlacedComponent,
  type SubcircuitDefinition,
  createCustomIcRegistry,
  createEmptyProject,
  createEmptySchematic,
  getMaxComponentId,
  isAnnotationTypeId,
  isBuiltinComponentTypeId,
  isCustomComponentTypeId,
  isPortMarkerTypeId,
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
});
