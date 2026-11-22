import { describe, expect, it } from 'vitest';
import {
  BUILTIN_CATALOG,
  LED_COLOR_TOKENS,
  PORT_MARKER_CATALOG,
  buildCustomIcDescriptor,
  getComponentDescriptor,
  getDefaultParams,
  normalizeCustomIcTypeId,
  searchCatalog,
} from './catalog';
import { asGridX, asGridY, asSubcircuitId } from './ids';
import {
  type SubcircuitDefinition,
  createCustomIcRegistry,
  createEmptySchematic,
} from './schematic';

describe('core component catalog (COMP-001..COMP-010)', () => {
  it('defines all 10 built-in components with exact footprints, pins, and actuators', () => {
    expect(BUILTIN_CATALOG).toHaveLength(10);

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
    expect(searchCatalog('adder', registry).map((d) => d.typeId)).toEqual(['custom_half_adder']);
  });

  it('normalizes custom IC typeIds and returns cloned default params', () => {
    expect(normalizeCustomIcTypeId('4-Bit Adder!')).toBe('custom_4_bit_adder');
    expect(normalizeCustomIcTypeId('   ---   ')).toBe('custom_ic');

    const p1 = getDefaultParams('io_switch');
    const p2 = getDefaultParams('io_switch');
    expect(p1).toEqual({ defaultState: 0 });
    expect(p1).not.toBe(p2);
  });
});
