import {
  type ComponentIdAllocator,
  type CustomIcRegistry,
  type GridX,
  type GridY,
  type LogicLevel,
  type PlacedComponent,
  type ProjectDocument,
  type RotationDeg,
  type SchematicDocument,
  type SubcircuitDefinition,
  type WireSegment,
  asGridX,
  asGridY,
  asSubcircuitId,
  asWireId,
  createCustomIcRegistry,
  createEmptyProject,
  extractSortedPorts,
  getComponentPinWorldPositions,
  getDefaultParams,
  rotateRotationDeg,
} from '../core';

export interface BuiltCircuitFixture {
  readonly schematic: SchematicDocument;
  readonly subcircuits: ReadonlyMap<string, SubcircuitDefinition>;
}

export function makeGridCoords(x: number, y: number): { readonly x: GridX; readonly y: GridY } {
  return { x: asGridX(x), y: asGridY(y) };
}

export function nextRotation(deg: RotationDeg, delta: 90 | -90): RotationDeg {
  return rotateRotationDeg(deg, delta);
}

function createWireCounter(): (prefix: string) => ReturnType<typeof asWireId> {
  let seq = 1;
  return (prefix: string) => asWireId(`${prefix}_w${seq++}`);
}

function getPinWorld(
  comp: PlacedComponent,
  pinName: string,
  customIcs?: CustomIcRegistry,
): { readonly x: GridX; readonly y: GridY } {
  const pins = getComponentPinWorldPositions(comp, customIcs);
  const found = pins.find((p) => p.name === pinName);
  if (found === undefined) {
    throw new Error(`Pin "${pinName}" not found on component ${comp.typeId} (#${comp.id}).`);
  }
  return { x: found.x, y: found.y };
}

function routeManhattan(
  nextWireId: () => ReturnType<typeof asWireId>,
  from: { readonly x: GridX; readonly y: GridY },
  to: { readonly x: GridX; readonly y: GridY },
  midX?: number,
): WireSegment[] {
  const segments: WireSegment[] = [];
  if (from.x === to.x && from.y === to.y) {
    return segments;
  }
  if (from.x === to.x || from.y === to.y) {
    segments.push({
      id: nextWireId(),
      x1: from.x,
      y1: from.y,
      x2: to.x,
      y2: to.y,
      bitWidth: 1,
    });
    return segments;
  }

  const elbowX = asGridX(midX ?? to.x);
  if (elbowX !== from.x) {
    segments.push({
      id: nextWireId(),
      x1: from.x,
      y1: from.y,
      x2: elbowX,
      y2: from.y,
      bitWidth: 1,
    });
  }
  if (from.y !== to.y) {
    segments.push({
      id: nextWireId(),
      x1: elbowX,
      y1: from.y,
      x2: elbowX,
      y2: to.y,
      bitWidth: 1,
    });
  }
  if (elbowX !== to.x) {
    segments.push({
      id: nextWireId(),
      x1: elbowX,
      y1: to.y,
      x2: to.x,
      y2: to.y,
      bitWidth: 1,
    });
  }
  return segments;
}

export function buildEmptyProject(title = 'Untitled Circuit'): ProjectDocument {
  return createEmptyProject('e2e-empty-project', title, '2026-01-01T00:00:00.000Z');
}

export function buildGateSmokeCircuit(alloc: ComponentIdAllocator): BuiltCircuitFixture {
  const nextWire = createWireCounter();
  const swA: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_switch',
    ...makeGridCoords(0, 0),
    rotation: 0,
    label: 'A',
    params: { defaultState: 0 },
  };
  const swB: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_switch',
    ...makeGridCoords(0, 6),
    rotation: 0,
    label: 'B',
    params: { defaultState: 0 },
  };
  const notA: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'gate_not',
    ...makeGridCoords(6, 0),
    rotation: 0,
    label: 'NOT_A',
    params: getDefaultParams('gate_not'),
  };
  const andGate: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'gate_and',
    ...makeGridCoords(6, 4),
    rotation: 0,
    label: 'AND_AB',
    params: getDefaultParams('gate_and'),
  };
  const nandGate: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'gate_nand',
    ...makeGridCoords(6, 8),
    rotation: 0,
    label: 'NAND_AB',
    params: getDefaultParams('gate_nand'),
  };
  const orGate: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'gate_or',
    ...makeGridCoords(6, 12),
    rotation: 0,
    label: 'OR_AB',
    params: getDefaultParams('gate_or'),
  };
  const norGate: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'gate_nor',
    ...makeGridCoords(6, 16),
    rotation: 0,
    label: 'NOR_AB',
    params: getDefaultParams('gate_nor'),
  };
  const xorGate: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'gate_xor',
    ...makeGridCoords(6, 20),
    rotation: 0,
    label: 'XOR_AB',
    params: getDefaultParams('gate_xor'),
  };

  const leds: PlacedComponent[] = [notA, andGate, nandGate, orGate, norGate, xorGate].map(
    (gate, idx) => ({
      id: alloc.allocate(),
      typeId: 'io_led',
      ...makeGridCoords(12, idx * 4),
      rotation: 0,
      label: `LED_${gate.label}`,
      params: { color: 'green' },
    }),
  );

  const aOut = getPinWorld(swA, 'out');
  const bOut = getPinWorld(swB, 'out');
  const wires: WireSegment[] = [
    ...routeManhattan(() => nextWire('smoke'), aOut, getPinWorld(notA, 'in'), 3),
    ...routeManhattan(() => nextWire('smoke'), aOut, getPinWorld(andGate, 'a'), 3),
    ...routeManhattan(() => nextWire('smoke'), bOut, getPinWorld(andGate, 'b'), 4),
    ...routeManhattan(() => nextWire('smoke'), aOut, getPinWorld(nandGate, 'a'), 3),
    ...routeManhattan(() => nextWire('smoke'), bOut, getPinWorld(nandGate, 'b'), 4),
    ...routeManhattan(() => nextWire('smoke'), aOut, getPinWorld(orGate, 'a'), 3),
    ...routeManhattan(() => nextWire('smoke'), bOut, getPinWorld(orGate, 'b'), 4),
    ...routeManhattan(() => nextWire('smoke'), aOut, getPinWorld(norGate, 'a'), 3),
    ...routeManhattan(() => nextWire('smoke'), bOut, getPinWorld(norGate, 'b'), 4),
    ...routeManhattan(() => nextWire('smoke'), aOut, getPinWorld(xorGate, 'a'), 3),
    ...routeManhattan(() => nextWire('smoke'), bOut, getPinWorld(xorGate, 'b'), 4),
  ];

  const gates = [notA, andGate, nandGate, orGate, norGate, xorGate];
  for (let i = 0; i < gates.length; i++) {
    const gate = gates[i];
    const led = leds[i];
    if (gate !== undefined && led !== undefined) {
      wires.push(
        ...routeManhattan(
          () => nextWire('smoke'),
          getPinWorld(gate, 'out'),
          getPinWorld(led, 'in'),
        ),
      );
    }
  }

  return {
    schematic: {
      components: [swA, swB, notA, andGate, nandGate, orGate, norGate, xorGate, ...leds],
      wires,
    },
    subcircuits: new Map(),
  };
}

export function buildHalfAdderSubcircuit(alloc: ComponentIdAllocator): {
  readonly definition: SubcircuitDefinition;
  readonly schematic: SchematicDocument;
} {
  const nextWire = createWireCounter();
  const portA: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'port_input',
    ...makeGridCoords(0, 2),
    rotation: 0,
    label: 'a',
    params: {},
  };
  const portB: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'port_input',
    ...makeGridCoords(0, 6),
    rotation: 0,
    label: 'b',
    params: {},
  };
  const xorGate: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'gate_xor',
    ...makeGridCoords(6, 2),
    rotation: 0,
    label: 'SUM_XOR',
    params: {},
  };
  const andGate: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'gate_and',
    ...makeGridCoords(6, 8),
    rotation: 0,
    label: 'COUT_AND',
    params: {},
  };
  const portSum: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'port_output',
    ...makeGridCoords(14, 2),
    rotation: 0,
    label: 'sum',
    params: {},
  };
  const portCout: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'port_output',
    ...makeGridCoords(14, 8),
    rotation: 0,
    label: 'cout',
    params: {},
  };

  const wires: WireSegment[] = [
    ...routeManhattan(
      () => nextWire('ha'),
      getPinWorld(portA, 'out'),
      getPinWorld(xorGate, 'a'),
      4,
    ),
    ...routeManhattan(
      () => nextWire('ha'),
      getPinWorld(portA, 'out'),
      getPinWorld(andGate, 'a'),
      4,
    ),
    ...routeManhattan(
      () => nextWire('ha'),
      getPinWorld(portB, 'out'),
      getPinWorld(xorGate, 'b'),
      5,
    ),
    ...routeManhattan(
      () => nextWire('ha'),
      getPinWorld(portB, 'out'),
      getPinWorld(andGate, 'b'),
      5,
    ),
    ...routeManhattan(
      () => nextWire('ha'),
      getPinWorld(xorGate, 'out'),
      getPinWorld(portSum, 'in'),
    ),
    ...routeManhattan(
      () => nextWire('ha'),
      getPinWorld(andGate, 'out'),
      getPinWorld(portCout, 'in'),
    ),
  ];

  const schematic: SchematicDocument = {
    components: [portA, portB, xorGate, andGate, portSum, portCout],
    wires,
  };
  const extracted = extractSortedPorts(schematic);
  const definition: SubcircuitDefinition = {
    id: asSubcircuitId('ic-half-adder'),
    typeId: 'custom_half_adder',
    name: 'Half Adder',
    inputs: extracted.inputs.map((p) => ({
      name: p.name,
      direction: 'input',
      x: p.x,
      y: p.y,
      bitWidth: 1,
    })),
    outputs: extracted.outputs.map((p) => ({
      name: p.name,
      direction: 'output',
      x: p.x,
      y: p.y,
      bitWidth: 1,
    })),
    schematic,
    updatedAt: '2026-01-01T00:00:00.000Z',
  };

  return { definition, schematic };
}

export function buildClockedBlinkerCircuit(
  alloc: ComponentIdAllocator,
  options: { readonly halfPeriodTicks?: number; readonly defaultSwitchState?: LogicLevel } = {},
): BuiltCircuitFixture {
  const nextWire = createWireCounter();
  const clock: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_clock',
    ...makeGridCoords(0, 2),
    rotation: 0,
    label: 'CLK',
    params: { halfPeriodTicks: options.halfPeriodTicks ?? 10 },
  };
  const sw: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_switch',
    ...makeGridCoords(0, 6),
    rotation: 0,
    label: 'EN',
    params: { defaultState: options.defaultSwitchState ?? 0 },
  };
  const andGate: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'gate_and',
    ...makeGridCoords(6, 3),
    rotation: 0,
    label: 'GATE',
    params: {},
  };
  const led: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_led',
    ...makeGridCoords(12, 3),
    rotation: 0,
    label: 'BLINK',
    params: { color: 'green' },
  };

  const wires: WireSegment[] = [
    ...routeManhattan(
      () => nextWire('blk'),
      getPinWorld(clock, 'out'),
      getPinWorld(andGate, 'a'),
      4,
    ),
    ...routeManhattan(() => nextWire('blk'), getPinWorld(sw, 'out'), getPinWorld(andGate, 'b'), 4),
    ...routeManhattan(() => nextWire('blk'), getPinWorld(andGate, 'out'), getPinWorld(led, 'in')),
  ];

  return {
    schematic: { components: [clock, sw, andGate, led], wires },
    subcircuits: new Map(),
  };
}

export function buildNandSrLatchCircuit(alloc: ComponentIdAllocator): BuiltCircuitFixture {
  const nextWire = createWireCounter();
  const swS: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_switch',
    ...makeGridCoords(0, 0),
    rotation: 0,
    label: '~S',
    params: { defaultState: 1 },
  };
  const swR: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_switch',
    ...makeGridCoords(0, 8),
    rotation: 0,
    label: '~R',
    params: { defaultState: 1 },
  };
  const nandQ: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'gate_nand',
    ...makeGridCoords(6, 1),
    rotation: 0,
    label: 'U_Q',
    params: {},
  };
  const nandNQ: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'gate_nand',
    ...makeGridCoords(6, 7),
    rotation: 0,
    label: 'U_NQ',
    params: {},
  };
  const ledQ: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_led',
    ...makeGridCoords(14, 1),
    rotation: 0,
    label: 'Q',
    params: { color: 'green' },
  };
  const ledNQ: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_led',
    ...makeGridCoords(14, 7),
    rotation: 0,
    label: '~Q',
    params: { color: 'red' },
  };

  const qOut = getPinWorld(nandQ, 'out');
  const nqOut = getPinWorld(nandNQ, 'out');
  const qB = getPinWorld(nandQ, 'b');
  const nqA = getPinWorld(nandNQ, 'a');

  const wires: WireSegment[] = [
    ...routeManhattan(() => nextWire('nand_sr'), getPinWorld(swS, 'out'), getPinWorld(nandQ, 'a')),
    ...routeManhattan(() => nextWire('nand_sr'), getPinWorld(swR, 'out'), getPinWorld(nandNQ, 'b')),
    ...routeManhattan(() => nextWire('nand_sr'), qOut, getPinWorld(ledQ, 'in')),
    ...routeManhattan(() => nextWire('nand_sr'), nqOut, getPinWorld(ledNQ, 'in')),
    // Cross-couple Q -> U_NQ.a via x=11 -> y=5 -> x=4 -> y=7
    {
      id: nextWire('nand_sr'),
      x1: asGridX(11),
      y1: qOut.y,
      x2: asGridX(11),
      y2: asGridY(5),
      bitWidth: 1,
    },
    {
      id: nextWire('nand_sr'),
      x1: asGridX(11),
      y1: asGridY(5),
      x2: asGridX(4),
      y2: asGridY(5),
      bitWidth: 1,
    },
    {
      id: nextWire('nand_sr'),
      x1: asGridX(4),
      y1: asGridY(5),
      x2: asGridX(4),
      y2: nqA.y,
      bitWidth: 1,
    },
    { id: nextWire('nand_sr'), x1: asGridX(4), y1: nqA.y, x2: nqA.x, y2: nqA.y, bitWidth: 1 },
    // Cross-couple ~Q -> U_Q.b via x=12 -> y=4 -> x=5 -> y=3
    {
      id: nextWire('nand_sr'),
      x1: asGridX(12),
      y1: nqOut.y,
      x2: asGridX(12),
      y2: asGridY(4),
      bitWidth: 1,
    },
    {
      id: nextWire('nand_sr'),
      x1: asGridX(12),
      y1: asGridY(4),
      x2: asGridX(5),
      y2: asGridY(4),
      bitWidth: 1,
    },
    {
      id: nextWire('nand_sr'),
      x1: asGridX(5),
      y1: asGridY(4),
      x2: asGridX(5),
      y2: qB.y,
      bitWidth: 1,
    },
    { id: nextWire('nand_sr'), x1: asGridX(5), y1: qB.y, x2: qB.x, y2: qB.y, bitWidth: 1 },
  ];

  return {
    schematic: { components: [swS, swR, nandQ, nandNQ, ledQ, ledNQ], wires },
    subcircuits: new Map(),
  };
}

export function buildNorSrLatchCircuit(alloc: ComponentIdAllocator): BuiltCircuitFixture {
  const nextWire = createWireCounter();
  const swR: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_switch',
    ...makeGridCoords(0, 0),
    rotation: 0,
    label: 'R',
    params: { defaultState: 0 },
  };
  const swS: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_switch',
    ...makeGridCoords(0, 8),
    rotation: 0,
    label: 'S',
    params: { defaultState: 0 },
  };
  const norQ: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'gate_nor',
    ...makeGridCoords(6, 1),
    rotation: 0,
    label: 'U_Q',
    params: {},
  };
  const norNQ: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'gate_nor',
    ...makeGridCoords(6, 7),
    rotation: 0,
    label: 'U_NQ',
    params: {},
  };
  const ledQ: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_led',
    ...makeGridCoords(14, 1),
    rotation: 0,
    label: 'Q',
    params: { color: 'green' },
  };
  const ledNQ: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_led',
    ...makeGridCoords(14, 7),
    rotation: 0,
    label: '~Q',
    params: { color: 'red' },
  };

  const qOut = getPinWorld(norQ, 'out');
  const nqOut = getPinWorld(norNQ, 'out');
  const qB = getPinWorld(norQ, 'b');
  const nqA = getPinWorld(norNQ, 'a');

  const wires: WireSegment[] = [
    ...routeManhattan(() => nextWire('nor_sr'), getPinWorld(swR, 'out'), getPinWorld(norQ, 'a')),
    ...routeManhattan(() => nextWire('nor_sr'), getPinWorld(swS, 'out'), getPinWorld(norNQ, 'b')),
    ...routeManhattan(() => nextWire('nor_sr'), qOut, getPinWorld(ledQ, 'in')),
    ...routeManhattan(() => nextWire('nor_sr'), nqOut, getPinWorld(ledNQ, 'in')),
    {
      id: nextWire('nor_sr'),
      x1: asGridX(11),
      y1: qOut.y,
      x2: asGridX(11),
      y2: asGridY(5),
      bitWidth: 1,
    },
    {
      id: nextWire('nor_sr'),
      x1: asGridX(11),
      y1: asGridY(5),
      x2: asGridX(4),
      y2: asGridY(5),
      bitWidth: 1,
    },
    {
      id: nextWire('nor_sr'),
      x1: asGridX(4),
      y1: asGridY(5),
      x2: asGridX(4),
      y2: nqA.y,
      bitWidth: 1,
    },
    { id: nextWire('nor_sr'), x1: asGridX(4), y1: nqA.y, x2: nqA.x, y2: nqA.y, bitWidth: 1 },
    {
      id: nextWire('nor_sr'),
      x1: asGridX(12),
      y1: nqOut.y,
      x2: asGridX(12),
      y2: asGridY(4),
      bitWidth: 1,
    },
    {
      id: nextWire('nor_sr'),
      x1: asGridX(12),
      y1: asGridY(4),
      x2: asGridX(5),
      y2: asGridY(4),
      bitWidth: 1,
    },
    {
      id: nextWire('nor_sr'),
      x1: asGridX(5),
      y1: asGridY(4),
      x2: asGridX(5),
      y2: qB.y,
      bitWidth: 1,
    },
    { id: nextWire('nor_sr'), x1: asGridX(5), y1: qB.y, x2: qB.x, y2: qB.y, bitWidth: 1 },
  ];

  return {
    schematic: { components: [swR, swS, norQ, norNQ, ledQ, ledNQ], wires },
    subcircuits: new Map(),
  };
}

export function buildRingOscillatorCircuit(
  alloc: ComponentIdAllocator,
  stages: 3 | 5 = 3,
): BuiltCircuitFixture {
  const nextWire = createWireCounter();
  const gates: PlacedComponent[] = [];
  for (let i = 0; i < stages; i++) {
    gates.push({
      id: alloc.allocate(),
      typeId: 'gate_not',
      ...makeGridCoords(i * 4, 2),
      rotation: 0,
      label: `INV_${i + 1}`,
      params: {},
    });
  }

  const wires: WireSegment[] = [];
  for (let i = 0; i < gates.length - 1; i++) {
    const curr = gates[i];
    const next = gates[i + 1];
    if (curr !== undefined && next !== undefined) {
      wires.push(
        ...routeManhattan(
          () => nextWire('ring'),
          getPinWorld(curr, 'out'),
          getPinWorld(next, 'in'),
        ),
      );
    }
  }

  const first = gates[0];
  const last = gates[gates.length - 1];
  if (first !== undefined && last !== undefined) {
    const lastOut = getPinWorld(last, 'out');
    const firstIn = getPinWorld(first, 'in');
    wires.push(
      {
        id: nextWire('ring'),
        x1: lastOut.x,
        y1: lastOut.y,
        x2: lastOut.x,
        y2: asGridY(6),
        bitWidth: 1,
      },
      {
        id: nextWire('ring'),
        x1: lastOut.x,
        y1: asGridY(6),
        x2: asGridX(-2),
        y2: asGridY(6),
        bitWidth: 1,
      },
      {
        id: nextWire('ring'),
        x1: asGridX(-2),
        y1: asGridY(6),
        x2: asGridX(-2),
        y2: firstIn.y,
        bitWidth: 1,
      },
      {
        id: nextWire('ring'),
        x1: asGridX(-2),
        y1: firstIn.y,
        x2: firstIn.x,
        y2: firstIn.y,
        bitWidth: 1,
      },
    );
  }

  return {
    schematic: { components: gates, wires },
    subcircuits: new Map(),
  };
}

export function buildMultiDriverContentionCircuit(
  alloc: ComponentIdAllocator,
): BuiltCircuitFixture {
  const nextWire = createWireCounter();
  const sw1: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_switch',
    ...makeGridCoords(0, 0),
    rotation: 0,
    label: 'SW1',
    params: { defaultState: 0 },
  };
  const sw2: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_switch',
    ...makeGridCoords(0, 4),
    rotation: 0,
    label: 'SW2',
    params: { defaultState: 1 },
  };
  const not1: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'gate_not',
    ...makeGridCoords(6, 0),
    rotation: 0,
    label: 'NOT1',
    params: {},
  };
  const led1: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_led',
    ...makeGridCoords(10, 0),
    rotation: 0,
    label: 'LED1',
    params: { color: 'red' },
  };

  const sw1Out = getPinWorld(sw1, 'out');
  const sw2Out = getPinWorld(sw2, 'out');
  const not1In = getPinWorld(not1, 'in');
  const wires: WireSegment[] = [
    ...routeManhattan(() => nextWire('md'), sw1Out, not1In),
    // T-junction onto sw1Out -> not1In at (4, 1)
    ...routeManhattan(() => nextWire('md'), sw2Out, { x: asGridX(4), y: not1In.y }, 4),
    ...routeManhattan(() => nextWire('md'), getPinWorld(not1, 'out'), getPinWorld(led1, 'in')),
  ];

  return {
    schematic: { components: [sw1, sw2, not1, led1], wires },
    subcircuits: new Map(),
  };
}

export function buildNestedSubcircuitChain(alloc: ComponentIdAllocator): {
  readonly project: ProjectDocument;
  readonly customIcs: ReadonlyMap<string, SubcircuitDefinition>;
} {
  const nextWire = createWireCounter();

  // Inner IC: single inverter
  const inPIn: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'port_input',
    ...makeGridCoords(0, 2),
    rotation: 0,
    label: 'x',
    params: {},
  };
  const inInv: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'gate_not',
    ...makeGridCoords(4, 2),
    rotation: 0,
    label: 'INV',
    params: {},
  };
  const inPOut: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'port_output',
    ...makeGridCoords(8, 2),
    rotation: 0,
    label: 'y',
    params: {},
  };
  const innerSchematic: SchematicDocument = {
    components: [inPIn, inInv, inPOut],
    wires: [
      ...routeManhattan(
        () => nextWire('inner'),
        getPinWorld(inPIn, 'out'),
        getPinWorld(inInv, 'in'),
      ),
      ...routeManhattan(
        () => nextWire('inner'),
        getPinWorld(inInv, 'out'),
        getPinWorld(inPOut, 'in'),
      ),
    ],
  };
  const innerDef: SubcircuitDefinition = {
    id: asSubcircuitId('ic-inner'),
    typeId: 'custom_ic_inner',
    name: 'IC Inner',
    inputs: [{ name: 'x', direction: 'input', ...makeGridCoords(0, 2), bitWidth: 1 }],
    outputs: [{ name: 'y', direction: 'output', ...makeGridCoords(8, 2), bitWidth: 1 }],
    schematic: innerSchematic,
    updatedAt: '2026-01-01T00:00:00.000Z',
  };

  // Outer IC: double inversion buffer using IC Inner
  const innerRegistry = createCustomIcRegistry([innerDef]);
  const outPIn: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'port_input',
    ...makeGridCoords(0, 2),
    rotation: 0,
    label: 'in',
    params: {},
  };
  const ic1: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'custom_ic_inner',
    ...makeGridCoords(4, 2),
    rotation: 0,
    label: 'U1',
    params: {},
  };
  const ic2: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'custom_ic_inner',
    ...makeGridCoords(10, 2),
    rotation: 0,
    label: 'U2',
    params: {},
  };
  const outPOut: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'port_output',
    ...makeGridCoords(16, 2),
    rotation: 0,
    label: 'out',
    params: {},
  };
  const outerSchematic: SchematicDocument = {
    components: [outPIn, ic1, ic2, outPOut],
    wires: [
      ...routeManhattan(
        () => nextWire('outer'),
        getPinWorld(outPIn, 'out', innerRegistry),
        getPinWorld(ic1, 'x', innerRegistry),
      ),
      ...routeManhattan(
        () => nextWire('outer'),
        getPinWorld(ic1, 'y', innerRegistry),
        getPinWorld(ic2, 'x', innerRegistry),
      ),
      ...routeManhattan(
        () => nextWire('outer'),
        getPinWorld(ic2, 'y', innerRegistry),
        getPinWorld(outPOut, 'in', innerRegistry),
      ),
    ],
  };
  const outerDef: SubcircuitDefinition = {
    id: asSubcircuitId('ic-outer'),
    typeId: 'custom_ic_outer',
    name: 'IC Outer',
    inputs: [{ name: 'in', direction: 'input', ...makeGridCoords(0, 2), bitWidth: 1 }],
    outputs: [{ name: 'out', direction: 'output', ...makeGridCoords(16, 2), bitWidth: 1 }],
    schematic: outerSchematic,
    updatedAt: '2026-01-01T00:00:00.000Z',
  };

  const fullRegistry = createCustomIcRegistry([innerDef, outerDef]);
  const sw: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_switch',
    ...makeGridCoords(0, 2),
    rotation: 0,
    label: 'IN',
    params: { defaultState: 0 },
  };
  const topIc: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'custom_ic_outer',
    ...makeGridCoords(4, 2),
    rotation: 0,
    label: 'BUF',
    params: {},
  };
  const led: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_led',
    ...makeGridCoords(10, 2),
    rotation: 0,
    label: 'OUT',
    params: { color: 'blue' },
  };

  const rootSchematic: SchematicDocument = {
    components: [sw, topIc, led],
    wires: [
      ...routeManhattan(
        () => nextWire('top'),
        getPinWorld(sw, 'out', fullRegistry),
        getPinWorld(topIc, 'in', fullRegistry),
      ),
      ...routeManhattan(
        () => nextWire('top'),
        getPinWorld(topIc, 'out', fullRegistry),
        getPinWorld(led, 'in', fullRegistry),
      ),
    ],
  };

  const project: ProjectDocument = {
    schemaVersion: 1,
    id: 'nested-ic-project',
    title: 'Nested IC Chain',
    schematic: rootSchematic,
    customIcs: [innerDef, outerDef],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };

  const customIcs = new Map<string, SubcircuitDefinition>([
    [innerDef.typeId, innerDef],
    [outerDef.typeId, outerDef],
  ]);

  return { project, customIcs };
}

export function buildOversizedProject(
  alloc: ComponentIdAllocator,
  targetBytes: number,
): ProjectDocument {
  const components: PlacedComponent[] = [];
  let idx = 0;
  const padChunk = 'X'.repeat(256);

  while (true) {
    components.push({
      id: alloc.allocate(),
      typeId: 'gate_not',
      ...makeGridCoords((idx % 20) * 4, Math.floor(idx / 20) * 4),
      rotation: 0,
      label: `OVERSIZED_${idx}_${padChunk}`,
      params: {},
    });
    idx += 1;

    if (idx % 4 === 0 || targetBytes < 2048) {
      const candidate: ProjectDocument = {
        schemaVersion: 1,
        id: 'oversized-project',
        title: 'Large Array Project',
        schematic: { components, wires: [] },
        customIcs: [],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      };
      if (JSON.stringify(candidate).length >= targetBytes) {
        return candidate;
      }
    }
  }
}

export function buildTeeJunctionAndCrossoverCircuit(
  alloc: ComponentIdAllocator,
): BuiltCircuitFixture {
  const nextWire = createWireCounter();

  const swA: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_switch',
    ...makeGridCoords(0, 0),
    rotation: 0,
    label: 'SW_A',
    params: { defaultState: 0 },
  };
  const swB: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_switch',
    ...makeGridCoords(0, 6),
    rotation: 0,
    label: 'SW_B',
    params: { defaultState: 1 },
  };
  const notA: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'gate_not',
    ...makeGridCoords(10, 0),
    rotation: 0,
    label: 'NOT_A',
    params: {},
  };
  const notB: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'gate_not',
    ...makeGridCoords(10, 6),
    rotation: 0,
    label: 'NOT_B',
    params: {},
  };
  const andTap: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'gate_and',
    ...makeGridCoords(10, 12),
    rotation: 0,
    label: 'AND_TAP',
    params: {},
  };
  const ledA: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_led',
    ...makeGridCoords(16, 0),
    rotation: 0,
    label: 'LED_A',
    params: { color: 'green' },
  };
  const ledB: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_led',
    ...makeGridCoords(16, 6),
    rotation: 0,
    label: 'LED_B',
    params: { color: 'blue' },
  };
  const ledTap: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_led',
    ...makeGridCoords(16, 12),
    rotation: 0,
    label: 'LED_TAP',
    params: { color: 'yellow' },
  };

  const swAOut = getPinWorld(swA, 'out');
  const swBOut = getPinWorld(swB, 'out');
  const notAIn = getPinWorld(notA, 'in');
  const notBIn = getPinWorld(notB, 'in');
  const andTapA = getPinWorld(andTap, 'a');
  const andTapB = getPinWorld(andTap, 'b');

  const teeAX = asGridX(6);
  const teeBX = asGridX(4);

  const wires: WireSegment[] = [
    // Net A trunk split at T-junction (6, 1) -> vertical drop crosses Net B at (6, 7) unbroken
    { id: nextWire('tj'), x1: swAOut.x, y1: swAOut.y, x2: teeAX, y2: swAOut.y, bitWidth: 1 },
    { id: nextWire('tj'), x1: teeAX, y1: swAOut.y, x2: notAIn.x, y2: notAIn.y, bitWidth: 1 },
    { id: nextWire('tj'), x1: teeAX, y1: swAOut.y, x2: teeAX, y2: andTapA.y, bitWidth: 1 },
    { id: nextWire('tj'), x1: teeAX, y1: andTapA.y, x2: andTapA.x, y2: andTapA.y, bitWidth: 1 },
    // Net B trunk split at T-junction (4, 7) -> second segment (4, 7)->(10, 7) crosses Net A at (6, 7)
    { id: nextWire('tj'), x1: swBOut.x, y1: swBOut.y, x2: teeBX, y2: swBOut.y, bitWidth: 1 },
    { id: nextWire('tj'), x1: teeBX, y1: swBOut.y, x2: notBIn.x, y2: notBIn.y, bitWidth: 1 },
    { id: nextWire('tj'), x1: teeBX, y1: swBOut.y, x2: teeBX, y2: andTapB.y, bitWidth: 1 },
    { id: nextWire('tj'), x1: teeBX, y1: andTapB.y, x2: andTapB.x, y2: andTapB.y, bitWidth: 1 },
    // Outputs to LEDs
    ...routeManhattan(() => nextWire('tj'), getPinWorld(notA, 'out'), getPinWorld(ledA, 'in')),
    ...routeManhattan(() => nextWire('tj'), getPinWorld(notB, 'out'), getPinWorld(ledB, 'in')),
    ...routeManhattan(() => nextWire('tj'), getPinWorld(andTap, 'out'), getPinWorld(ledTap, 'in')),
  ];

  return {
    schematic: {
      components: [swA, swB, notA, notB, andTap, ledA, ledB, ledTap],
      wires,
    },
    subcircuits: new Map(),
  };
}

export function buildRubberBandFixtureCircuit(alloc: ComponentIdAllocator): BuiltCircuitFixture {
  const nextWire = createWireCounter();

  const swH: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_switch',
    ...makeGridCoords(0, 6),
    rotation: 0,
    label: 'SW_H',
    params: { defaultState: 0 },
  };
  const swV: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_switch',
    ...makeGridCoords(13, 0),
    rotation: 90,
    label: 'SW_V',
    params: { defaultState: 1 },
  };
  const notCluster: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'gate_not',
    ...makeGridCoords(8, 6),
    rotation: 0,
    label: 'CLUSTER_NOT',
    params: {},
  };
  const andCluster: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'gate_and',
    ...makeGridCoords(14, 6),
    rotation: 0,
    label: 'CLUSTER_AND',
    params: {},
  };
  const ledOut: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_led',
    ...makeGridCoords(24, 6),
    rotation: 0,
    label: 'LED_OUT',
    params: { color: 'green' },
  };

  const wires: WireSegment[] = [
    // External horizontal wire anchored to stationary swH
    ...routeManhattan(() => nextWire('rb'), getPinWorld(swH, 'out'), getPinWorld(notCluster, 'in')),
    // External vertical wire anchored to stationary rotated swV
    ...routeManhattan(() => nextWire('rb'), getPinWorld(swV, 'out'), getPinWorld(andCluster, 'a')),
    // Internal multi-segment wire between movable cluster components
    ...routeManhattan(
      () => nextWire('rb'),
      getPinWorld(notCluster, 'out'),
      getPinWorld(andCluster, 'b'),
      12,
    ),
    // External horizontal output wire anchored to stationary ledOut
    ...routeManhattan(
      () => nextWire('rb'),
      getPinWorld(andCluster, 'out'),
      getPinWorld(ledOut, 'in'),
    ),
  ];

  return {
    schematic: {
      components: [swH, swV, notCluster, andCluster, ledOut],
      wires,
    },
    subcircuits: new Map(),
  };
}

export function buildDuplicateClosureCircuit(alloc: ComponentIdAllocator): BuiltCircuitFixture {
  const nextWire = createWireCounter();

  const swIn: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_switch',
    ...makeGridCoords(0, 0),
    rotation: 0,
    label: 'DUP_SW',
    params: { defaultState: 1 },
  };
  const notIn: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'gate_not',
    ...makeGridCoords(6, 2),
    rotation: 0,
    label: 'DUP_NOT',
    params: {},
  };
  const notExt: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'gate_not',
    ...makeGridCoords(14, 2),
    rotation: 0,
    label: 'EXT_NOT',
    params: {},
  };
  const ledExt: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_led',
    ...makeGridCoords(20, 2),
    rotation: 0,
    label: 'EXT_LED',
    params: { color: 'red' },
  };

  const wires: WireSegment[] = [
    // Internal 3-segment L/Z wire inside the [swIn, notIn] subgraph
    ...routeManhattan(() => nextWire('dup'), getPinWorld(swIn, 'out'), getPinWorld(notIn, 'in'), 4),
    // External bridge wire to unselected notExt (must be excluded when duplicating [swIn, notIn])
    ...routeManhattan(() => nextWire('dup'), getPinWorld(notIn, 'out'), getPinWorld(notExt, 'in')),
    // Fully unselected wire
    ...routeManhattan(() => nextWire('dup'), getPinWorld(notExt, 'out'), getPinWorld(ledExt, 'in')),
  ];

  return {
    schematic: {
      components: [swIn, notIn, notExt, ledExt],
      wires,
    },
    subcircuits: new Map(),
  };
}

export function buildRotatedCatalogShowcaseCircuit(
  alloc: ComponentIdAllocator,
): BuiltCircuitFixture {
  const nextWire = createWireCounter();
  const { definition: halfAdderDef } = buildHalfAdderSubcircuit(alloc);
  const subcircuits = createCustomIcRegistry([halfAdderDef]);

  const not0: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'gate_not',
    ...makeGridCoords(0, 0),
    rotation: 0,
    label: 'NOT_0',
    params: getDefaultParams('gate_not'),
  };
  const and90: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'gate_and',
    ...makeGridCoords(8, 0),
    rotation: 90,
    label: 'AND_90',
    params: getDefaultParams('gate_and'),
  };
  const nand180: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'gate_nand',
    ...makeGridCoords(16, 0),
    rotation: 180,
    label: 'NAND_180',
    params: getDefaultParams('gate_nand'),
  };
  const or270: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'gate_or',
    ...makeGridCoords(24, 0),
    rotation: 270,
    label: 'OR_270',
    params: getDefaultParams('gate_or'),
  };
  const nor90: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'gate_nor',
    ...makeGridCoords(32, 0),
    rotation: 90,
    label: 'NOR_90',
    params: getDefaultParams('gate_nor'),
  };
  const xor180: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'gate_xor',
    ...makeGridCoords(40, 0),
    rotation: 180,
    label: 'XOR_180',
    params: getDefaultParams('gate_xor'),
  };

  const btn270: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_button',
    ...makeGridCoords(0, 6),
    rotation: 270,
    label: 'BTN_270',
    params: getDefaultParams('io_button'),
  };
  const sw0: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_switch',
    ...makeGridCoords(8, 6),
    rotation: 0,
    label: 'SW_0',
    params: { defaultState: 1 },
  };
  const clk90: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_clock',
    ...makeGridCoords(16, 6),
    rotation: 90,
    label: 'CLK_90',
    params: { halfPeriodTicks: 5 },
  };
  const led180: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_led',
    ...makeGridCoords(24, 6),
    rotation: 180,
    label: 'LED_180',
    params: { color: 'blue' },
  };
  const led270: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_led',
    ...makeGridCoords(32, 6),
    rotation: 270,
    label: 'LED_270',
    params: { color: 'yellow' },
  };
  const led0: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'io_led',
    ...makeGridCoords(40, 6),
    rotation: 0,
    label: 'LED_0',
    params: { color: 'green' },
  };

  const portInLabeled: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'port_input',
    ...makeGridCoords(0, 12),
    rotation: 0,
    label: 'PORT_IN_LBL',
    params: {},
  };
  const portInUnlabeled: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'port_input',
    ...makeGridCoords(8, 12),
    rotation: 90,
    label: '',
    params: {},
  };
  const portOutLabeled: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'port_output',
    ...makeGridCoords(16, 12),
    rotation: 180,
    label: 'PORT_OUT_LBL',
    params: {},
  };
  const portOutUnlabeled: PlacedComponent = {
    id: alloc.allocate(),
    typeId: 'port_output',
    ...makeGridCoords(24, 12),
    rotation: 270,
    label: '',
    params: {},
  };

  const ha0: PlacedComponent = {
    id: alloc.allocate(),
    typeId: halfAdderDef.typeId,
    ...makeGridCoords(32, 12),
    rotation: 0,
    label: 'HA_0',
    params: {},
  };
  const ha90: PlacedComponent = {
    id: alloc.allocate(),
    typeId: halfAdderDef.typeId,
    ...makeGridCoords(40, 12),
    rotation: 90,
    label: 'HA_90',
    params: {},
  };
  const ha180: PlacedComponent = {
    id: alloc.allocate(),
    typeId: halfAdderDef.typeId,
    ...makeGridCoords(48, 12),
    rotation: 180,
    label: 'HA_180',
    params: {},
  };
  const ha270: PlacedComponent = {
    id: alloc.allocate(),
    typeId: halfAdderDef.typeId,
    ...makeGridCoords(56, 12),
    rotation: 270,
    label: 'HA_270',
    params: {},
  };

  const not0Out = getPinWorld(not0, 'out', subcircuits);
  const and90A = getPinWorld(and90, 'a', subcircuits);
  const sw0Out = getPinWorld(sw0, 'out', subcircuits);
  const led0In = getPinWorld(led0, 'in', subcircuits);
  const clearRow1To2Y = asGridY(10);
  const clearTopY = asGridY(-1);

  const wires: WireSegment[] = [
    // Route above and90 so we never touch and90.b at (8, 0)
    {
      id: nextWire('cat'),
      x1: not0Out.x,
      y1: not0Out.y,
      x2: asGridX(5),
      y2: not0Out.y,
      bitWidth: 1,
    },
    {
      id: nextWire('cat'),
      x1: asGridX(5),
      y1: not0Out.y,
      x2: asGridX(5),
      y2: clearTopY,
      bitWidth: 1,
    },
    {
      id: nextWire('cat'),
      x1: asGridX(5),
      y1: clearTopY,
      x2: and90A.x,
      y2: clearTopY,
      bitWidth: 1,
    },
    { id: nextWire('cat'), x1: and90A.x, y1: clearTopY, x2: and90A.x, y2: and90A.y, bitWidth: 1 },
    // Route along clear corridor y = 10 between sw0 (8, 6) and led0 (40, 6)
    {
      id: nextWire('cat'),
      x1: sw0Out.x,
      y1: sw0Out.y,
      x2: sw0Out.x,
      y2: clearRow1To2Y,
      bitWidth: 1,
    },
    {
      id: nextWire('cat'),
      x1: sw0Out.x,
      y1: clearRow1To2Y,
      x2: led0In.x,
      y2: clearRow1To2Y,
      bitWidth: 1,
    },
    {
      id: nextWire('cat'),
      x1: led0In.x,
      y1: clearRow1To2Y,
      x2: led0In.x,
      y2: led0In.y,
      bitWidth: 1,
    },
  ];

  return {
    schematic: {
      components: [
        not0,
        and90,
        nand180,
        or270,
        nor90,
        xor180,
        btn270,
        sw0,
        clk90,
        led180,
        led270,
        led0,
        portInLabeled,
        portInUnlabeled,
        portOutLabeled,
        portOutUnlabeled,
        ha0,
        ha90,
        ha180,
        ha270,
      ],
      wires,
    },
    subcircuits,
  };
}

export function buildLargeViewportGridCircuit(
  alloc: ComponentIdAllocator,
  cols = 8,
  rows = 8,
): BuiltCircuitFixture {
  if (!Number.isInteger(cols) || cols < 1) {
    throw new RangeError(`Expected integer cols >= 1, got ${String(cols)}`);
  }
  if (!Number.isInteger(rows) || rows < 1) {
    throw new RangeError(`Expected integer rows >= 1, got ${String(rows)}`);
  }

  const nextWire = createWireCounter();
  const components: PlacedComponent[] = [];
  const wires: WireSegment[] = [];

  for (let r = 0; r < rows; r++) {
    let prevComp: PlacedComponent | null = null;
    for (let c = 0; c < cols; c++) {
      const x = c * 6;
      const y = r * 4;
      const comp: PlacedComponent =
        c === 0
          ? {
              id: alloc.allocate(),
              typeId: 'io_switch',
              ...makeGridCoords(x, y),
              rotation: 0,
              label: `ROW_${r}_SW`,
              params: { defaultState: (r % 2) as LogicLevel },
            }
          : {
              id: alloc.allocate(),
              typeId: 'gate_not',
              ...makeGridCoords(x, y),
              rotation: 0,
              label: `G_${r}_${c}`,
              params: {},
            };
      components.push(comp);
      if (prevComp !== null) {
        wires.push(
          ...routeManhattan(
            () => nextWire('grid'),
            getPinWorld(prevComp, 'out'),
            getPinWorld(comp, 'in'),
          ),
        );
      }
      prevComp = comp;
    }
  }

  return {
    schematic: { components, wires },
    subcircuits: new Map(),
  };
}
