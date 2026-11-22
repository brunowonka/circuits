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
