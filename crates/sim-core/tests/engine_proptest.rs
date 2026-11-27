//! Property-based (`proptest`) & differential-oracle tests for `SimEngine` (`STYLE-TEST-002`).

use std::collections::{HashMap, HashSet};

use proptest::prelude::*;
use proptest::test_runner::{Config, TestRunner};
use sim_core::{
    ByteValue, ComponentId, ComponentKind, ComponentKindId, HalfPeriodTicks, InputKind,
    InputPayload, LoadMode, LogicLevel, NetlistGeneration, NodeCount, NodeId, PinIndex,
    PokeOutcome, RawComponent, RawComponentParams, RawMemoryChunk, RawNetlist, RawPinBinding,
    SimEngine, StepClockOutcome, Tick, TickCount, ValidatedNetlist, VramSlot,
};

#[derive(Debug, Clone)]
struct GeneratedCircuit {
    netlist: ValidatedNetlist,
    comp_ids: Vec<u64>,
    clock_nodes: Vec<NodeId>,
}

#[derive(Debug, Clone)]
enum SimOp {
    Poke {
        comp_idx: usize,
        kind: InputKind,
        payload: InputPayload,
    },
    StepSingleTick,
    AdvanceTicks(u64),
    StepClockEdge(u64),
    Reset(Vec<u64>),
    ReloadPreserve(GeneratedCircuit),
}

fn pin(node: u32) -> RawPinBinding {
    RawPinBinding {
        bit_width: 1,
        nodes: vec![node],
    }
}

fn arb_logic_level() -> impl Strategy<Value = LogicLevel> {
    prop_oneof![Just(LogicLevel::Low), Just(LogicLevel::High)]
}

fn arb_input_kind() -> impl Strategy<Value = InputKind> {
    prop_oneof![
        Just(InputKind::ButtonSet),
        Just(InputKind::SwitchSet),
        Just(InputKind::ByteSet),
    ]
}

fn arb_input_payload() -> impl Strategy<Value = InputPayload> {
    prop_oneof![
        arb_logic_level().prop_map(InputPayload::Bit),
        (0_u8..=255_u8).prop_map(|b| InputPayload::Byte(ByteValue(b))),
    ]
}

fn arb_kind_tag() -> impl Strategy<Value = u8> {
    0_u8..36_u8
}

fn output_count_for_tag(kind_tag: u8) -> u32 {
    match kind_tag {
        0..=8 | 22 | 25 | 27..=31 => 1,
        10..=13 => 2,
        23 | 26 => 4,
        14 | 15 | 17 | 24 | 34 => 8,
        16 | 21 => 9,
        32 => 12,
        _ => 0,
    }
}

/// Builds a valid `ValidatedNetlist` from random component specs covering all 21 `ComponentKindId`s.
/// Output nodes are assigned disjointly (single-driver invariant) across `0..node_count`,
/// while input nodes are chosen freely in `0..node_count` (producing undriven inputs,
/// self-loops, shared fanout, SR latches, flip-flops, counters, latches, adders, and ring oscillators).
fn build_generated_circuit(
    generation: u32,
    extra_nodes: u32,
    specs: Vec<(u64, u8, Vec<u32>, u8, u64)>,
) -> Option<GeneratedCircuit> {
    let mut seen_ids = HashSet::new();
    let mut unique_specs = Vec::new();
    let mut output_drivers: u32 = 0;

    for spec in specs {
        let (raw_id, kind_tag, in_seeds, def_byte, half_p) = spec;
        if raw_id == 0 || !seen_ids.insert(raw_id) {
            continue;
        }
        output_drivers = output_drivers.saturating_add(output_count_for_tag(kind_tag));
        unique_specs.push((raw_id, kind_tag, in_seeds, def_byte, half_p));
    }

    let node_count = output_drivers.saturating_add(extra_nodes).max(1);
    let mut next_out_node: u32 = 0;
    let mut raw_components = Vec::with_capacity(unique_specs.len());
    let mut comp_ids = Vec::with_capacity(unique_specs.len());
    let mut clock_nodes = Vec::new();

    for (raw_id, kind_tag, in_seeds, def_byte, half_p) in unique_specs {
        let pick_in = |idx: usize| -> RawPinBinding {
            let seed = in_seeds.get(idx).copied().unwrap_or(0);
            pin(seed % node_count)
        };
        let mut alloc_out = |count: u32| -> Vec<RawPinBinding> {
            let mut v = Vec::with_capacity(usize::try_from(count).unwrap_or(0));
            for _ in 0..count {
                v.push(pin(next_out_node));
                next_out_node += 1;
            }
            v
        };

        let mut inputs = Vec::new();
        let mut outputs = Vec::new();
        let mut params = RawComponentParams::default();

        let type_id = match kind_tag {
            0 => {
                inputs.push(pick_in(0));
                outputs = alloc_out(1);
                "gate_not"
            }
            1 => {
                inputs.push(pick_in(0));
                inputs.push(pick_in(1));
                outputs = alloc_out(1);
                "gate_and"
            }
            2 => {
                inputs.push(pick_in(0));
                inputs.push(pick_in(1));
                outputs = alloc_out(1);
                "gate_nand"
            }
            3 => {
                inputs.push(pick_in(0));
                inputs.push(pick_in(1));
                outputs = alloc_out(1);
                "gate_or"
            }
            4 => {
                inputs.push(pick_in(0));
                inputs.push(pick_in(1));
                outputs = alloc_out(1);
                "gate_nor"
            }
            5 => {
                inputs.push(pick_in(0));
                inputs.push(pick_in(1));
                outputs = alloc_out(1);
                "gate_xor"
            }
            6 => {
                outputs = alloc_out(1);
                "io_button"
            }
            7 => {
                outputs = alloc_out(1);
                params.default_state = Some(def_byte & 1);
                "io_switch"
            }
            8 => {
                outputs = alloc_out(1);
                let out_id = outputs
                    .first()
                    .and_then(|p| p.nodes.first())
                    .copied()
                    .unwrap_or(0);
                params.half_period_ticks = Some(half_p.max(1));
                clock_nodes.push(NodeId(out_id));
                "io_clock"
            }
            9 => {
                inputs.push(pick_in(0));
                "io_led"
            }
            10 => {
                inputs.push(pick_in(0));
                inputs.push(pick_in(1));
                outputs = alloc_out(2);
                "ff_d"
            }
            11 => {
                inputs.push(pick_in(0));
                inputs.push(pick_in(1));
                inputs.push(pick_in(2));
                outputs = alloc_out(2);
                "ff_sr"
            }
            12 => {
                inputs.push(pick_in(0));
                inputs.push(pick_in(1));
                inputs.push(pick_in(2));
                outputs = alloc_out(2);
                "ff_jk"
            }
            13 => {
                inputs.push(pick_in(0));
                inputs.push(pick_in(1));
                outputs = alloc_out(2);
                "ff_t"
            }
            14 => {
                for i in 0..9 {
                    inputs.push(pick_in(i));
                }
                outputs = alloc_out(8);
                "seq_latch_8"
            }
            15 => {
                inputs.push(pick_in(0));
                inputs.push(pick_in(1));
                outputs = alloc_out(8);
                "seq_counter_8"
            }
            16 => {
                for i in 0..17 {
                    inputs.push(pick_in(i));
                }
                outputs = alloc_out(9);
                "arith_adder_8"
            }
            17 => {
                outputs = alloc_out(8);
                if (def_byte & 1) == 0 {
                    params.value = Some(u64::from(def_byte));
                }
                "io_input_8"
            }
            18 => {
                for i in 0..8 {
                    inputs.push(pick_in(i));
                }
                "io_7seg"
            }
            19 => {
                for i in 0..8 {
                    inputs.push(pick_in(i));
                }
                "io_color_led"
            }
            20 => {
                for i in 0..8 {
                    inputs.push(pick_in(i));
                }
                "io_scope_8"
            }
            21 => {
                for i in 0..14 {
                    inputs.push(pick_in(i));
                }
                outputs = alloc_out(9);
                "seq_roll_latch_8"
            }
            22 => {
                for i in 0..3 {
                    inputs.push(pick_in(i));
                }
                outputs = alloc_out(1);
                "mux_2to1_1"
            }
            23 => {
                for i in 0..9 {
                    inputs.push(pick_in(i));
                }
                outputs = alloc_out(4);
                "mux_2to1_4"
            }
            24 => {
                for i in 0..17 {
                    inputs.push(pick_in(i));
                }
                outputs = alloc_out(8);
                "mux_2to1_8"
            }
            25 => {
                for i in 0..6 {
                    inputs.push(pick_in(i));
                }
                outputs = alloc_out(1);
                "mux_4to1_1"
            }
            26 => {
                for i in 0..18 {
                    inputs.push(pick_in(i));
                }
                outputs = alloc_out(4);
                "mux_4to1_4"
            }
            27 => {
                for i in 0..4 {
                    inputs.push(pick_in(i));
                }
                outputs = alloc_out(1);
                "gate_and_4"
            }
            28 => {
                for i in 0..8 {
                    inputs.push(pick_in(i));
                }
                outputs = alloc_out(1);
                "gate_and_8"
            }
            29 => {
                for i in 0..4 {
                    inputs.push(pick_in(i));
                }
                outputs = alloc_out(1);
                "gate_nor_4"
            }
            30 => {
                for i in 0..8 {
                    inputs.push(pick_in(i));
                }
                outputs = alloc_out(1);
                "gate_nor_8"
            }
            31 => {
                inputs.push(pick_in(0));
                inputs.push(pick_in(1));
                outputs = alloc_out(1);
                "gate_xnor"
            }
            32 => {
                for i in 0..19 {
                    inputs.push(pick_in(i));
                }
                outputs = alloc_out(12);
                "arith_alu_8"
            }
            33 => {
                for i in 0..10 {
                    inputs.push(pick_in(i));
                }
                "io_ascii_display"
            }
            34 => {
                for i in 0..26 {
                    inputs.push(pick_in(i));
                }
                outputs = alloc_out(8);
                params.read_only = Some((def_byte & 1) == 1);
                params.initial_chunks = Some(vec![RawMemoryChunk {
                    offset: u64::from(def_byte),
                    data_b64: "SGVsbG8=".to_string(),
                }]);
                "mem_rw_64k"
            }
            _ => {
                for i in 0..11 {
                    inputs.push(pick_in(i));
                }
                "io_dot_matrix_16"
            }
        };

        comp_ids.push(raw_id);
        raw_components.push(RawComponent {
            id: raw_id,
            type_id: type_id.to_string(),
            inputs,
            outputs,
            params,
        });
    }

    let netlist = ValidatedNetlist::try_from(RawNetlist {
        schema_version: 1,
        netlist_generation: generation.max(1),
        node_count,
        components: raw_components,
    })
    .ok()?;

    Some(GeneratedCircuit {
        netlist,
        comp_ids,
        clock_nodes,
    })
}

fn arb_circuit(generation: u32) -> impl Strategy<Value = GeneratedCircuit> {
    (
        0_u32..=6_u32,
        prop::collection::vec(
            (
                1_u64..=24_u64,
                arb_kind_tag(),
                prop::collection::vec(0_u32..128_u32, 26..=26),
                0_u8..=255_u8,
                1_u64..=12_u64,
            ),
            1..=16,
        ),
    )
        .prop_filter_map("valid generated circuit", move |(extra, specs)| {
            build_generated_circuit(generation, extra, specs)
        })
}

fn arb_sim_op() -> impl Strategy<Value = SimOp> {
    prop_oneof![
        3 => (0_usize..32_usize, arb_input_kind(), arb_input_payload())
            .prop_map(|(comp_idx, kind, payload)| SimOp::Poke { comp_idx, kind, payload }),
        2 => Just(SimOp::StepSingleTick),
        2 => (0_u64..=25_u64).prop_map(SimOp::AdvanceTicks),
        2 => (0_u64..=15_u64).prop_map(SimOp::StepClockEdge),
        1 => prop::collection::vec(1_u64..=26_u64, 0..=6).prop_map(SimOp::Reset),
        1 => arb_circuit(2).prop_map(SimOp::ReloadPreserve),
    ]
}

fn arb_differential_op() -> impl Strategy<Value = SimOp> {
    arb_sim_op()
}

fn snapshot_nodes(engine: &SimEngine) -> Vec<u8> {
    let len = usize::try_from(engine.node_count().0).unwrap_or(0);
    let mut buf = vec![0_u8; len];
    engine.copy_node_states_to(&mut buf);
    buf
}

fn apply_op_on_engine(
    engine: &mut SimEngine,
    active_ids: &mut Vec<u64>,
    op: &SimOp,
) -> (
    Option<PokeOutcome>,
    Option<(StepClockOutcome, TickCount, Tick)>,
) {
    match op {
        SimOp::Poke {
            comp_idx,
            kind,
            payload,
        } => {
            let target_id = if active_ids.is_empty() {
                ComponentId(1)
            } else {
                let raw = active_ids
                    .get(*comp_idx % active_ids.len())
                    .copied()
                    .unwrap_or(1);
                ComponentId(raw)
            };
            (
                Some(engine.apply_input_poke(target_id, *kind, *payload)),
                None,
            )
        }
        SimOp::StepSingleTick => {
            engine.step_single_tick();
            (None, None)
        }
        SimOp::AdvanceTicks(n) => {
            engine.advance_ticks(TickCount(*n));
            (None, None)
        }
        SimOp::StepClockEdge(budget) => {
            let res = engine.step_clock_edge(TickCount(*budget));
            (None, Some(res))
        }
        SimOp::Reset(held) => {
            let held_ids: Vec<ComponentId> = held.iter().copied().map(ComponentId).collect();
            engine.reset(&held_ids);
            (None, None)
        }
        SimOp::ReloadPreserve(circ) => {
            *active_ids = circ.comp_ids.clone();
            engine.load_netlist(circ.netlist.clone(), LoadMode::PreserveState, &[]);
            (None, None)
        }
    }
}

/// Naive full-scan reference engine (no event queues or epoch counters) covering all 36 `ComponentKindId`s.
#[derive(Debug, Clone)]
enum OracleComp {
    Gate {
        kind: ComponentKind,
        out_node: NodeId,
        current_output: LogicLevel,
    },
    FlipFlop {
        kind: ComponentKind,
        stored_q: LogicLevel,
        prev_clk: LogicLevel,
        out_q: LogicLevel,
        out_q_bar: LogicLevel,
    },
    Latch8 {
        d: [NodeId; 8],
        en: NodeId,
        q: [NodeId; 8],
        stored_value: ByteValue,
        out_current: ByteValue,
    },
    Counter8 {
        clk: NodeId,
        rst: NodeId,
        q: [NodeId; 8],
        count: ByteValue,
        prev_clk: LogicLevel,
        out_current: ByteValue,
    },
    RollLatch8 {
        d: [NodeId; 8],
        load: NodeId,
        dir: NodeId,
        cin: NodeId,
        thru_c: NodeId,
        clk: NodeId,
        rst: NodeId,
        q: [NodeId; 8],
        cout: NodeId,
        stored_value: ByteValue,
        stored_cout: LogicLevel,
        prev_clk: LogicLevel,
        out_current: ByteValue,
        out_cout: LogicLevel,
    },
    Adder8 {
        a: [NodeId; 8],
        b: [NodeId; 8],
        cin: NodeId,
        sum: [NodeId; 8],
        cout: NodeId,
        current_sum: ByteValue,
        current_cout: LogicLevel,
    },
    Mux {
        kind: ComponentKind,
        out_u8: u8,
    },
    Alu8 {
        a: [NodeId; 8],
        b: [NodeId; 8],
        op: [NodeId; 3],
        out: [NodeId; 8],
        zero: NodeId,
        carry: NodeId,
        neg: NodeId,
        ovf: NodeId,
        current_out: ByteValue,
        current_zero: LogicLevel,
        current_carry: LogicLevel,
        current_neg: LogicLevel,
        current_ovf: LogicLevel,
    },
    MemRw64k {
        addr: [NodeId; 16],
        din: [NodeId; 8],
        rw: NodeId,
        clk: NodeId,
        dout: [NodeId; 8],
        read_only: bool,
        mem: Vec<u8>,
        prev_clk: LogicLevel,
        dout_current: ByteValue,
    },
    AsciiDisplay {
        d: [NodeId; 8],
        clk: NodeId,
        rst: NodeId,
        buf: [u8; 25],
        prev_clk: LogicLevel,
    },
    DotMatrix16 {
        a: [NodeId; 8],
        val: NodeId,
        clk: NodeId,
        rst: NodeId,
        pixels: [u8; 256],
        prev_clk: LogicLevel,
    },
    Button {
        out_node: NodeId,
        current_output: LogicLevel,
    },
    Switch {
        out_node: NodeId,
        current_output: LogicLevel,
        has_been_actuated: bool,
    },
    Clock {
        out_node: NodeId,
        half_period: HalfPeriodTicks,
        ticks_until_next_edge: u64,
        current_output: LogicLevel,
    },
    Input8 {
        out_nodes: [NodeId; 8],
        default_value: ByteValue,
        current_value: ByteValue,
        has_been_actuated: bool,
    },
    Observer(ComponentKindId),
}

impl OracleComp {
    const fn kind_id(&self) -> ComponentKindId {
        match self {
            Self::Gate { kind, .. } | Self::FlipFlop { kind, .. } | Self::Mux { kind, .. } => {
                kind.kind_id()
            }
            Self::Latch8 { .. } => ComponentKindId::SeqLatch8,
            Self::Counter8 { .. } => ComponentKindId::SeqCounter8,
            Self::RollLatch8 { .. } => ComponentKindId::SeqRollLatch8,
            Self::Adder8 { .. } => ComponentKindId::ArithAdder8,
            Self::Alu8 { .. } => ComponentKindId::ArithAlu8,
            Self::MemRw64k { .. } => ComponentKindId::MemRw64k,
            Self::AsciiDisplay { .. } => ComponentKindId::IoAsciiDisplay,
            Self::DotMatrix16 { .. } => ComponentKindId::IoDotMatrix16,
            Self::Button { .. } => ComponentKindId::IoButton,
            Self::Switch { .. } => ComponentKindId::IoSwitch,
            Self::Clock { .. } => ComponentKindId::IoClock,
            Self::Input8 { .. } => ComponentKindId::IoInput8,
            Self::Observer(id) => *id,
        }
    }
}

#[derive(Debug, Clone)]
enum OracleUpdate {
    Gate(usize, LogicLevel),
    FlipFlop {
        idx: usize,
        next_q: LogicLevel,
        next_q_bar: LogicLevel,
        next_prev_clk: LogicLevel,
    },
    Latch8(usize, ByteValue),
    Counter8(usize, ByteValue, LogicLevel),
    RollLatch8 {
        idx: usize,
        next_val: ByteValue,
        next_cout: LogicLevel,
        next_prev_clk: LogicLevel,
    },
    Adder8(usize, ByteValue, LogicLevel),
    Mux(usize, u8),
    Alu8 {
        idx: usize,
        next_out: ByteValue,
        next_zero: LogicLevel,
        next_carry: LogicLevel,
        next_neg: LogicLevel,
        next_ovf: LogicLevel,
    },
    MemRw64k {
        idx: usize,
        next_dout: ByteValue,
        next_prev_clk: LogicLevel,
        write: Option<(u16, u8)>,
    },
    AsciiDisplay {
        idx: usize,
        next_buf: [u8; 25],
        next_prev_clk: LogicLevel,
    },
    DotMatrix16 {
        idx: usize,
        next_pixels: Box<[u8; 256]>,
        next_prev_clk: LogicLevel,
    },
}

fn oracle_read_node(nodes: &[LogicLevel], id: NodeId) -> LogicLevel {
    usize::try_from(id.0)
        .ok()
        .and_then(|i| nodes.get(i).copied())
        .unwrap_or(LogicLevel::Low)
}

fn oracle_read_nibble(nodes: &[LogicLevel], ids: &[NodeId; 4]) -> u8 {
    let mut acc = 0_u8;
    for (i, &id) in ids.iter().enumerate() {
        if oracle_read_node(nodes, id) == LogicLevel::High {
            acc |= 1_u8 << i;
        }
    }
    acc
}

fn oracle_read_byte(nodes: &[LogicLevel], ids: &[NodeId; 8]) -> ByteValue {
    let mut acc = 0_u8;
    for (i, &id) in ids.iter().enumerate() {
        if oracle_read_node(nodes, id) == LogicLevel::High {
            acc |= 1_u8 << i;
        }
    }
    ByteValue(acc)
}

fn oracle_read_u16(nodes: &[LogicLevel], ids: &[NodeId; 16]) -> u16 {
    let mut acc = 0_u16;
    for (i, &id) in ids.iter().enumerate() {
        if oracle_read_node(nodes, id) == LogicLevel::High {
            acc |= 1_u16 << i;
        }
    }
    acc
}

fn oracle_eval_unit(idx: usize, comp: &OracleComp, nodes: &[LogicLevel]) -> Option<OracleUpdate> {
    match comp {
        OracleComp::Gate {
            kind,
            current_output,
            ..
        } => {
            let next = match kind {
                ComponentKind::GateNot { input, .. } => oracle_read_node(nodes, *input).invert(),
                ComponentKind::GateAnd { a, b, .. } => {
                    if oracle_read_node(nodes, *a) == LogicLevel::High
                        && oracle_read_node(nodes, *b) == LogicLevel::High
                    {
                        LogicLevel::High
                    } else {
                        LogicLevel::Low
                    }
                }
                ComponentKind::GateNand { a, b, .. } => {
                    if oracle_read_node(nodes, *a) == LogicLevel::High
                        && oracle_read_node(nodes, *b) == LogicLevel::High
                    {
                        LogicLevel::Low
                    } else {
                        LogicLevel::High
                    }
                }
                ComponentKind::GateOr { a, b, .. } => {
                    if oracle_read_node(nodes, *a) == LogicLevel::High
                        || oracle_read_node(nodes, *b) == LogicLevel::High
                    {
                        LogicLevel::High
                    } else {
                        LogicLevel::Low
                    }
                }
                ComponentKind::GateNor { a, b, .. } => {
                    if oracle_read_node(nodes, *a) == LogicLevel::Low
                        && oracle_read_node(nodes, *b) == LogicLevel::Low
                    {
                        LogicLevel::High
                    } else {
                        LogicLevel::Low
                    }
                }
                ComponentKind::GateXor { a, b, .. } => {
                    if oracle_read_node(nodes, *a) != oracle_read_node(nodes, *b) {
                        LogicLevel::High
                    } else {
                        LogicLevel::Low
                    }
                }
                ComponentKind::GateAnd4 { inputs, .. } => {
                    if inputs
                        .iter()
                        .all(|&n| oracle_read_node(nodes, n) == LogicLevel::High)
                    {
                        LogicLevel::High
                    } else {
                        LogicLevel::Low
                    }
                }
                ComponentKind::GateAnd8 { inputs, .. } => {
                    if inputs
                        .iter()
                        .all(|&n| oracle_read_node(nodes, n) == LogicLevel::High)
                    {
                        LogicLevel::High
                    } else {
                        LogicLevel::Low
                    }
                }
                ComponentKind::GateNor4 { inputs, .. } => {
                    if inputs
                        .iter()
                        .all(|&n| oracle_read_node(nodes, n) == LogicLevel::Low)
                    {
                        LogicLevel::High
                    } else {
                        LogicLevel::Low
                    }
                }
                ComponentKind::GateNor8 { inputs, .. } => {
                    if inputs
                        .iter()
                        .all(|&n| oracle_read_node(nodes, n) == LogicLevel::Low)
                    {
                        LogicLevel::High
                    } else {
                        LogicLevel::Low
                    }
                }
                ComponentKind::GateXnor { a, b, .. } => {
                    if oracle_read_node(nodes, *a) == oracle_read_node(nodes, *b) {
                        LogicLevel::High
                    } else {
                        LogicLevel::Low
                    }
                }
                _ => LogicLevel::Low,
            };
            if next != *current_output {
                Some(OracleUpdate::Gate(idx, next))
            } else {
                None
            }
        }
        OracleComp::FlipFlop {
            kind,
            stored_q,
            prev_clk,
            out_q,
            out_q_bar,
        } => {
            let clk_node = match kind {
                ComponentKind::FfD { clk, .. }
                | ComponentKind::FfSr { clk, .. }
                | ComponentKind::FfJk { clk, .. }
                | ComponentKind::FfT { clk, .. } => *clk,
                _ => return None,
            };
            let curr_clk = oracle_read_node(nodes, clk_node);
            let rising = *prev_clk == LogicLevel::Low && curr_clk == LogicLevel::High;
            let next_q = if rising {
                match kind {
                    ComponentKind::FfD { d, .. } => oracle_read_node(nodes, *d),
                    ComponentKind::FfSr { s, r, .. } => {
                        match (oracle_read_node(nodes, *s), oracle_read_node(nodes, *r)) {
                            (LogicLevel::Low, LogicLevel::Low)
                            | (LogicLevel::High, LogicLevel::High) => *stored_q,
                            (LogicLevel::High, LogicLevel::Low) => LogicLevel::High,
                            (LogicLevel::Low, LogicLevel::High) => LogicLevel::Low,
                        }
                    }
                    ComponentKind::FfJk { j, k, .. } => {
                        match (oracle_read_node(nodes, *j), oracle_read_node(nodes, *k)) {
                            (LogicLevel::Low, LogicLevel::Low) => *stored_q,
                            (LogicLevel::High, LogicLevel::Low) => LogicLevel::High,
                            (LogicLevel::Low, LogicLevel::High) => LogicLevel::Low,
                            (LogicLevel::High, LogicLevel::High) => stored_q.invert(),
                        }
                    }
                    ComponentKind::FfT { t, .. } => match oracle_read_node(nodes, *t) {
                        LogicLevel::Low => *stored_q,
                        LogicLevel::High => stored_q.invert(),
                    },
                    _ => *stored_q,
                }
            } else {
                *stored_q
            };
            let next_q_bar = next_q.invert();
            if next_q != *out_q
                || next_q_bar != *out_q_bar
                || next_q != *stored_q
                || curr_clk != *prev_clk
            {
                Some(OracleUpdate::FlipFlop {
                    idx,
                    next_q,
                    next_q_bar,
                    next_prev_clk: curr_clk,
                })
            } else {
                None
            }
        }
        OracleComp::Latch8 {
            d,
            en,
            stored_value,
            out_current,
            ..
        } => {
            let next_val = if oracle_read_node(nodes, *en) == LogicLevel::High {
                oracle_read_byte(nodes, d)
            } else {
                *stored_value
            };
            if next_val != *out_current || next_val != *stored_value {
                Some(OracleUpdate::Latch8(idx, next_val))
            } else {
                None
            }
        }
        OracleComp::Counter8 {
            clk,
            rst,
            count,
            prev_clk,
            out_current,
            ..
        } => {
            let curr_clk = oracle_read_node(nodes, *clk);
            let rst_lvl = oracle_read_node(nodes, *rst);
            let next_count = if rst_lvl == LogicLevel::High {
                ByteValue::ZERO
            } else if *prev_clk == LogicLevel::Low && curr_clk == LogicLevel::High {
                ByteValue(count.0.wrapping_add(1))
            } else {
                *count
            };
            if next_count != *out_current || next_count != *count || curr_clk != *prev_clk {
                Some(OracleUpdate::Counter8(idx, next_count, curr_clk))
            } else {
                None
            }
        }
        OracleComp::RollLatch8 {
            d,
            load,
            dir,
            cin,
            thru_c,
            clk,
            rst,
            stored_value,
            stored_cout,
            prev_clk,
            out_current,
            out_cout,
            ..
        } => {
            let curr_clk = oracle_read_node(nodes, *clk);
            let rst_lvl = oracle_read_node(nodes, *rst);
            let (next_val, next_cout) = if rst_lvl == LogicLevel::High {
                (ByteValue::ZERO, LogicLevel::Low)
            } else if *prev_clk == LogicLevel::Low && curr_clk == LogicLevel::High {
                if oracle_read_node(nodes, *load) == LogicLevel::High {
                    (oracle_read_byte(nodes, d), LogicLevel::Low)
                } else {
                    let thru = oracle_read_node(nodes, *thru_c) == LogicLevel::High;
                    let c = oracle_read_node(nodes, *cin).as_u8();
                    if oracle_read_node(nodes, *dir) == LogicLevel::Low {
                        let msb = (stored_value.0 >> 7) & 1;
                        let bit_in = if thru { c } else { msb };
                        (
                            ByteValue((stored_value.0 << 1) | bit_in),
                            if msb != 0 {
                                LogicLevel::High
                            } else {
                                LogicLevel::Low
                            },
                        )
                    } else {
                        let lsb = stored_value.0 & 1;
                        let bit_in = if thru { c } else { lsb };
                        (
                            ByteValue((stored_value.0 >> 1) | (bit_in << 7)),
                            if lsb != 0 {
                                LogicLevel::High
                            } else {
                                LogicLevel::Low
                            },
                        )
                    }
                }
            } else {
                (*stored_value, *stored_cout)
            };
            if next_val != *out_current
                || next_cout != *out_cout
                || next_val != *stored_value
                || next_cout != *stored_cout
                || curr_clk != *prev_clk
            {
                Some(OracleUpdate::RollLatch8 {
                    idx,
                    next_val,
                    next_cout,
                    next_prev_clk: curr_clk,
                })
            } else {
                None
            }
        }
        OracleComp::Adder8 {
            a,
            b,
            cin,
            current_sum,
            current_cout,
            ..
        } => {
            let total = u16::from(oracle_read_byte(nodes, a).0)
                + u16::from(oracle_read_byte(nodes, b).0)
                + u16::from(oracle_read_node(nodes, *cin).as_u8());
            let next_sum = ByteValue(u8::try_from(total & 0xFF).unwrap_or(0));
            let next_cout = if total > 0xFF {
                LogicLevel::High
            } else {
                LogicLevel::Low
            };
            if next_sum != *current_sum || next_cout != *current_cout {
                Some(OracleUpdate::Adder8(idx, next_sum, next_cout))
            } else {
                None
            }
        }
        OracleComp::Mux { kind, out_u8 } => {
            let next = match kind {
                ComponentKind::Mux2To1_1 { a, b, sel, .. } => {
                    if oracle_read_node(nodes, *sel) == LogicLevel::Low {
                        oracle_read_node(nodes, *a).as_u8()
                    } else {
                        oracle_read_node(nodes, *b).as_u8()
                    }
                }
                ComponentKind::Mux2To1_4 { a, b, sel, .. } => {
                    if oracle_read_node(nodes, *sel) == LogicLevel::Low {
                        oracle_read_nibble(nodes, a)
                    } else {
                        oracle_read_nibble(nodes, b)
                    }
                }
                ComponentKind::Mux2To1_8 { a, b, sel, .. } => {
                    if oracle_read_node(nodes, *sel) == LogicLevel::Low {
                        oracle_read_byte(nodes, a).0
                    } else {
                        oracle_read_byte(nodes, b).0
                    }
                }
                ComponentKind::Mux4To1_1 {
                    a,
                    b,
                    c,
                    d,
                    sel0,
                    sel1,
                    ..
                } => {
                    let s = (oracle_read_node(nodes, *sel1).as_u8() << 1)
                        | oracle_read_node(nodes, *sel0).as_u8();
                    let chosen = match s {
                        0 => *a,
                        1 => *b,
                        2 => *c,
                        _ => *d,
                    };
                    oracle_read_node(nodes, chosen).as_u8()
                }
                ComponentKind::Mux4To1_4 {
                    a,
                    b,
                    c,
                    d,
                    sel0,
                    sel1,
                    ..
                } => {
                    let s = (oracle_read_node(nodes, *sel1).as_u8() << 1)
                        | oracle_read_node(nodes, *sel0).as_u8();
                    let chosen = match s {
                        0 => a,
                        1 => b,
                        2 => c,
                        _ => d,
                    };
                    oracle_read_nibble(nodes, chosen)
                }
                _ => 0,
            };
            if next != *out_u8 {
                Some(OracleUpdate::Mux(idx, next))
            } else {
                None
            }
        }
        OracleComp::Alu8 {
            a,
            b,
            op,
            current_out,
            current_zero,
            current_carry,
            current_neg,
            current_ovf,
            ..
        } => {
            let av = oracle_read_byte(nodes, a).0;
            let bv = oracle_read_byte(nodes, b).0;
            let op_code = oracle_read_node(nodes, op[0]).as_u8()
                | (oracle_read_node(nodes, op[1]).as_u8() << 1)
                | (oracle_read_node(nodes, op[2]).as_u8() << 2);
            let (out_u8, c_flag, v_flag) = match op_code {
                0 => {
                    let sum = u16::from(av) + u16::from(bv);
                    let out = u8::try_from(sum & 0xFF).unwrap_or(0);
                    (out, sum > 0xFF, ((!(av ^ bv)) & (av ^ out) & 0x80) != 0)
                }
                1 => {
                    let out = av.wrapping_sub(bv);
                    (out, av < bv, ((av ^ bv) & (av ^ out) & 0x80) != 0)
                }
                2 => (av.rotate_left(1), (av & 0x80) != 0, false),
                3 => (av.rotate_right(1), (av & 1) != 0, false),
                4 => (av & bv, false, false),
                5 => (av | bv, false, false),
                6 => (av ^ bv, false, false),
                _ => ((!av).wrapping_add(1), av != 0, av == 0x80),
            };
            let next_out = ByteValue(out_u8);
            let next_zero = if out_u8 == 0 {
                LogicLevel::High
            } else {
                LogicLevel::Low
            };
            let next_carry = if c_flag {
                LogicLevel::High
            } else {
                LogicLevel::Low
            };
            let next_neg = if (out_u8 & 0x80) != 0 {
                LogicLevel::High
            } else {
                LogicLevel::Low
            };
            let next_ovf = if v_flag {
                LogicLevel::High
            } else {
                LogicLevel::Low
            };
            if next_out != *current_out
                || next_zero != *current_zero
                || next_carry != *current_carry
                || next_neg != *current_neg
                || next_ovf != *current_ovf
            {
                Some(OracleUpdate::Alu8 {
                    idx,
                    next_out,
                    next_zero,
                    next_carry,
                    next_neg,
                    next_ovf,
                })
            } else {
                None
            }
        }
        OracleComp::MemRw64k {
            addr,
            din,
            rw,
            clk,
            read_only,
            mem,
            prev_clk,
            dout_current,
            ..
        } => {
            let curr_clk = oracle_read_node(nodes, *clk);
            if *prev_clk == LogicLevel::Low && curr_clk == LogicLevel::High {
                let a_val = oracle_read_u16(nodes, addr);
                if oracle_read_node(nodes, *rw) == LogicLevel::Low {
                    let b = mem.get(usize::from(a_val)).copied().unwrap_or(0);
                    Some(OracleUpdate::MemRw64k {
                        idx,
                        next_dout: ByteValue(b),
                        next_prev_clk: curr_clk,
                        write: None,
                    })
                } else {
                    let write = if *read_only {
                        None
                    } else {
                        Some((a_val, oracle_read_byte(nodes, din).0))
                    };
                    Some(OracleUpdate::MemRw64k {
                        idx,
                        next_dout: *dout_current,
                        next_prev_clk: curr_clk,
                        write,
                    })
                }
            } else if curr_clk != *prev_clk {
                Some(OracleUpdate::MemRw64k {
                    idx,
                    next_dout: *dout_current,
                    next_prev_clk: curr_clk,
                    write: None,
                })
            } else {
                None
            }
        }
        OracleComp::AsciiDisplay {
            d,
            clk,
            rst,
            buf,
            prev_clk,
        } => {
            let curr_clk = oracle_read_node(nodes, *clk);
            let rst_lvl = oracle_read_node(nodes, *rst);
            let mut next_buf = *buf;
            if rst_lvl == LogicLevel::High {
                next_buf.fill(0x20);
                if next_buf != *buf || curr_clk != *prev_clk {
                    Some(OracleUpdate::AsciiDisplay {
                        idx,
                        next_buf,
                        next_prev_clk: curr_clk,
                    })
                } else {
                    None
                }
            } else if *prev_clk == LogicLevel::Low && curr_clk == LogicLevel::High {
                let byte = oracle_read_byte(nodes, d).0;
                match byte {
                    0x00 => {}
                    0xFF => next_buf.fill(0x20),
                    0x20..=0x7E => {
                        next_buf.copy_within(1..25, 0);
                        next_buf[24] = byte;
                    }
                    0x01..=0x1F | 0x7F..=0xFE => {
                        next_buf.copy_within(1..25, 0);
                        next_buf[24] = b'?';
                    }
                }
                Some(OracleUpdate::AsciiDisplay {
                    idx,
                    next_buf,
                    next_prev_clk: curr_clk,
                })
            } else if curr_clk != *prev_clk {
                Some(OracleUpdate::AsciiDisplay {
                    idx,
                    next_buf,
                    next_prev_clk: curr_clk,
                })
            } else {
                None
            }
        }
        OracleComp::DotMatrix16 {
            a,
            val,
            clk,
            rst,
            pixels,
            prev_clk,
        } => {
            let curr_clk = oracle_read_node(nodes, *clk);
            let rst_lvl = oracle_read_node(nodes, *rst);
            let mut next_pixels = Box::new(*pixels);
            if rst_lvl == LogicLevel::High {
                next_pixels.fill(0x00);
                if *next_pixels != *pixels || curr_clk != *prev_clk {
                    Some(OracleUpdate::DotMatrix16 {
                        idx,
                        next_pixels,
                        next_prev_clk: curr_clk,
                    })
                } else {
                    None
                }
            } else if *prev_clk == LogicLevel::Low && curr_clk == LogicLevel::High {
                let addr = usize::from(oracle_read_byte(nodes, a).0);
                let v = if oracle_read_node(nodes, *val) == LogicLevel::High {
                    0xFF
                } else {
                    0x00
                };
                if let Some(p) = next_pixels.get_mut(addr) {
                    *p = v;
                }
                Some(OracleUpdate::DotMatrix16 {
                    idx,
                    next_pixels,
                    next_prev_clk: curr_clk,
                })
            } else if curr_clk != *prev_clk {
                Some(OracleUpdate::DotMatrix16 {
                    idx,
                    next_pixels,
                    next_prev_clk: curr_clk,
                })
            } else {
                None
            }
        }
        OracleComp::Button { .. }
        | OracleComp::Switch { .. }
        | OracleComp::Clock { .. }
        | OracleComp::Input8 { .. }
        | OracleComp::Observer(_) => None,
    }
}

struct NaiveOracle {
    active_netlist: Option<ValidatedNetlist>,
    node_count: NodeCount,
    node_states: Vec<LogicLevel>,
    comps: Vec<OracleComp>,
    lookup: HashMap<ComponentId, usize>,
    current_tick: Tick,
}

const fn oracle_sync_clock(current_tick: Tick, half_period: HalfPeriodTicks) -> (LogicLevel, u64) {
    let h = half_period.get();
    let t = current_tick.0;
    let current_output = if (t / h) % 2 == 0 {
        LogicLevel::Low
    } else {
        LogicLevel::High
    };
    let ticks_until_next_edge = h - (t % h);
    (current_output, ticks_until_next_edge)
}

impl NaiveOracle {
    fn new() -> Self {
        Self {
            active_netlist: None,
            node_count: NodeCount(0),
            node_states: Vec::new(),
            comps: Vec::new(),
            lookup: HashMap::new(),
            current_tick: Tick(0),
        }
    }

    fn write_node(nodes: &mut [LogicLevel], node: NodeId, level: LogicLevel) {
        if let Ok(idx) = usize::try_from(node.0) {
            if let Some(slot) = nodes.get_mut(idx) {
                *slot = level;
            }
        }
    }

    fn write_nibble(nodes: &mut [LogicLevel], ids: &[NodeId; 4], nibble: u8) {
        for (i, &node) in ids.iter().enumerate() {
            let lvl = if ((nibble >> i) & 1) != 0 {
                LogicLevel::High
            } else {
                LogicLevel::Low
            };
            Self::write_node(nodes, node, lvl);
        }
    }

    fn write_byte(nodes: &mut [LogicLevel], ids: &[NodeId; 8], byte: ByteValue) {
        for (i, &node) in ids.iter().enumerate() {
            Self::write_node(
                nodes,
                node,
                byte.bit(PinIndex(u8::try_from(i).unwrap_or(0))),
            );
        }
    }

    fn load_netlist(
        &mut self,
        netlist: ValidatedNetlist,
        mode: LoadMode,
        held_buttons: &[ComponentId],
    ) {
        self.apply_netlist(&netlist, mode, held_buttons);
        self.active_netlist = Some(netlist);
    }

    fn reset(&mut self, held_buttons: &[ComponentId]) {
        self.current_tick = Tick(0);
        if let Some(netlist) = self.active_netlist.take() {
            self.apply_netlist(&netlist, LoadMode::ColdReset, held_buttons);
            self.active_netlist = Some(netlist);
        }
    }

    fn apply_netlist(
        &mut self,
        netlist: &ValidatedNetlist,
        mode: LoadMode,
        held_buttons: &[ComponentId],
    ) {
        let preserve = match mode {
            LoadMode::ColdReset => {
                self.current_tick = Tick(0);
                false
            }
            LoadMode::PreserveState => true,
        };
        let prev_comps = std::mem::take(&mut self.comps);
        let prev_lookup = std::mem::take(&mut self.lookup);
        let held_set: HashSet<ComponentId> = if preserve {
            HashSet::new()
        } else {
            held_buttons.iter().copied().collect()
        };

        let n_len = usize::try_from(netlist.node_count().0).unwrap_or(0);
        let mut next_nodes = vec![LogicLevel::Low; n_len];
        let mut next_comps = Vec::with_capacity(netlist.components().len());
        let mut next_lookup = HashMap::with_capacity(netlist.components().len());

        for comp in netlist.components() {
            let prev = if preserve {
                prev_lookup
                    .get(&comp.id())
                    .and_then(|&idx| prev_comps.get(idx))
                    .filter(|old| old.kind_id() == comp.kind().kind_id())
            } else {
                None
            };

            let runtime = match comp.kind() {
                ComponentKind::GateNot { output, .. }
                | ComponentKind::GateAnd { output, .. }
                | ComponentKind::GateNand { output, .. }
                | ComponentKind::GateOr { output, .. }
                | ComponentKind::GateNor { output, .. }
                | ComponentKind::GateXor { output, .. }
                | ComponentKind::GateAnd4 { output, .. }
                | ComponentKind::GateAnd8 { output, .. }
                | ComponentKind::GateNor4 { output, .. }
                | ComponentKind::GateNor8 { output, .. }
                | ComponentKind::GateXnor { output, .. } => {
                    let out = match prev {
                        Some(OracleComp::Gate { current_output, .. }) => *current_output,
                        _ => LogicLevel::Low,
                    };
                    Self::write_node(&mut next_nodes, *output, out);
                    OracleComp::Gate {
                        kind: comp.kind().clone(),
                        out_node: *output,
                        current_output: out,
                    }
                }
                ComponentKind::Mux2To1_1 { output, .. }
                | ComponentKind::Mux4To1_1 { output, .. } => {
                    let out_u8 = match prev {
                        Some(OracleComp::Mux { out_u8, .. }) => *out_u8,
                        _ => 0,
                    };
                    Self::write_node(
                        &mut next_nodes,
                        *output,
                        if out_u8 != 0 {
                            LogicLevel::High
                        } else {
                            LogicLevel::Low
                        },
                    );
                    OracleComp::Mux {
                        kind: comp.kind().clone(),
                        out_u8,
                    }
                }
                ComponentKind::Mux2To1_4 { outputs, .. }
                | ComponentKind::Mux4To1_4 { outputs, .. } => {
                    let out_u8 = match prev {
                        Some(OracleComp::Mux { out_u8, .. }) => *out_u8,
                        _ => 0,
                    };
                    Self::write_nibble(&mut next_nodes, outputs, out_u8);
                    OracleComp::Mux {
                        kind: comp.kind().clone(),
                        out_u8,
                    }
                }
                ComponentKind::Mux2To1_8 { outputs, .. } => {
                    let out_u8 = match prev {
                        Some(OracleComp::Mux { out_u8, .. }) => *out_u8,
                        _ => 0,
                    };
                    Self::write_byte(&mut next_nodes, outputs, ByteValue(out_u8));
                    OracleComp::Mux {
                        kind: comp.kind().clone(),
                        out_u8,
                    }
                }
                ComponentKind::FfD { q, q_bar, .. }
                | ComponentKind::FfSr { q, q_bar, .. }
                | ComponentKind::FfJk { q, q_bar, .. }
                | ComponentKind::FfT { q, q_bar, .. } => {
                    let (stored_q, prev_clk, out_q, out_q_bar) = match prev {
                        Some(OracleComp::FlipFlop {
                            stored_q,
                            prev_clk,
                            out_q,
                            out_q_bar,
                            ..
                        }) => (*stored_q, *prev_clk, *out_q, *out_q_bar),
                        _ => (
                            LogicLevel::Low,
                            LogicLevel::Low,
                            LogicLevel::Low,
                            LogicLevel::Low,
                        ),
                    };
                    Self::write_node(&mut next_nodes, *q, out_q);
                    Self::write_node(&mut next_nodes, *q_bar, out_q_bar);
                    OracleComp::FlipFlop {
                        kind: comp.kind().clone(),
                        stored_q,
                        prev_clk,
                        out_q,
                        out_q_bar,
                    }
                }
                ComponentKind::SeqLatch8 { d, en, q } => {
                    let (stored_value, out_current) = match prev {
                        Some(OracleComp::Latch8 {
                            stored_value,
                            out_current,
                            ..
                        }) => (*stored_value, *out_current),
                        _ => (ByteValue::ZERO, ByteValue::ZERO),
                    };
                    Self::write_byte(&mut next_nodes, q, out_current);
                    OracleComp::Latch8 {
                        d: *d,
                        en: *en,
                        q: *q,
                        stored_value,
                        out_current,
                    }
                }
                ComponentKind::SeqCounter8 { clk, rst, q } => {
                    let (count, prev_clk, out_current) = match prev {
                        Some(OracleComp::Counter8 {
                            count,
                            prev_clk,
                            out_current,
                            ..
                        }) => (*count, *prev_clk, *out_current),
                        _ => (ByteValue::ZERO, LogicLevel::Low, ByteValue::ZERO),
                    };
                    Self::write_byte(&mut next_nodes, q, out_current);
                    OracleComp::Counter8 {
                        clk: *clk,
                        rst: *rst,
                        q: *q,
                        count,
                        prev_clk,
                        out_current,
                    }
                }
                ComponentKind::SeqRollLatch8 {
                    d,
                    load,
                    dir,
                    cin,
                    thru_c,
                    clk,
                    rst,
                    q,
                    cout,
                } => {
                    let (stored_value, stored_cout, prev_clk, out_current, out_cout) = match prev {
                        Some(OracleComp::RollLatch8 {
                            stored_value,
                            stored_cout,
                            prev_clk,
                            out_current,
                            out_cout,
                            ..
                        }) => (
                            *stored_value,
                            *stored_cout,
                            *prev_clk,
                            *out_current,
                            *out_cout,
                        ),
                        _ => (
                            ByteValue::ZERO,
                            LogicLevel::Low,
                            LogicLevel::Low,
                            ByteValue::ZERO,
                            LogicLevel::Low,
                        ),
                    };
                    Self::write_byte(&mut next_nodes, q, out_current);
                    Self::write_node(&mut next_nodes, *cout, out_cout);
                    OracleComp::RollLatch8 {
                        d: *d,
                        load: *load,
                        dir: *dir,
                        cin: *cin,
                        thru_c: *thru_c,
                        clk: *clk,
                        rst: *rst,
                        q: *q,
                        cout: *cout,
                        stored_value,
                        stored_cout,
                        prev_clk,
                        out_current,
                        out_cout,
                    }
                }
                ComponentKind::ArithAdder8 {
                    a,
                    b,
                    cin,
                    sum,
                    cout,
                } => {
                    let (current_sum, current_cout) = match prev {
                        Some(OracleComp::Adder8 {
                            current_sum,
                            current_cout,
                            ..
                        }) => (*current_sum, *current_cout),
                        _ => (ByteValue::ZERO, LogicLevel::Low),
                    };
                    Self::write_byte(&mut next_nodes, sum, current_sum);
                    Self::write_node(&mut next_nodes, *cout, current_cout);
                    OracleComp::Adder8 {
                        a: *a,
                        b: *b,
                        cin: *cin,
                        sum: *sum,
                        cout: *cout,
                        current_sum,
                        current_cout,
                    }
                }
                ComponentKind::ArithAlu8 {
                    a,
                    b,
                    op,
                    out,
                    zero,
                    carry,
                    neg,
                    ovf,
                } => {
                    let (current_out, current_zero, current_carry, current_neg, current_ovf) =
                        match prev {
                            Some(OracleComp::Alu8 {
                                current_out,
                                current_zero,
                                current_carry,
                                current_neg,
                                current_ovf,
                                ..
                            }) => (
                                *current_out,
                                *current_zero,
                                *current_carry,
                                *current_neg,
                                *current_ovf,
                            ),
                            _ => (
                                ByteValue::ZERO,
                                LogicLevel::Low,
                                LogicLevel::Low,
                                LogicLevel::Low,
                                LogicLevel::Low,
                            ),
                        };
                    Self::write_byte(&mut next_nodes, out, current_out);
                    Self::write_node(&mut next_nodes, *zero, current_zero);
                    Self::write_node(&mut next_nodes, *carry, current_carry);
                    Self::write_node(&mut next_nodes, *neg, current_neg);
                    Self::write_node(&mut next_nodes, *ovf, current_ovf);
                    OracleComp::Alu8 {
                        a: *a,
                        b: *b,
                        op: *op,
                        out: *out,
                        zero: *zero,
                        carry: *carry,
                        neg: *neg,
                        ovf: *ovf,
                        current_out,
                        current_zero,
                        current_carry,
                        current_neg,
                        current_ovf,
                    }
                }
                ComponentKind::MemRw64k {
                    addr,
                    din,
                    rw,
                    clk,
                    dout,
                    read_only,
                    initial_chunks,
                } => {
                    let (mem, prev_clk, dout_current) = match prev {
                        Some(OracleComp::MemRw64k {
                            mem,
                            prev_clk,
                            dout_current,
                            ..
                        }) => (mem.clone(), *prev_clk, *dout_current),
                        _ => {
                            let mut mem = vec![0_u8; 65_536];
                            for chunk in initial_chunks {
                                let start = usize::from(chunk.offset().0);
                                let end = start.saturating_add(chunk.data().len());
                                if let Some(dst) = mem.get_mut(start..end) {
                                    dst.copy_from_slice(chunk.data());
                                }
                            }
                            (mem, LogicLevel::Low, ByteValue::ZERO)
                        }
                    };
                    Self::write_byte(&mut next_nodes, dout, dout_current);
                    OracleComp::MemRw64k {
                        addr: *addr,
                        din: *din,
                        rw: *rw,
                        clk: *clk,
                        dout: *dout,
                        read_only: *read_only,
                        mem,
                        prev_clk,
                        dout_current,
                    }
                }
                ComponentKind::IoButton { output } => {
                    let out = if preserve {
                        match prev {
                            Some(OracleComp::Button { current_output, .. }) => *current_output,
                            _ => LogicLevel::Low,
                        }
                    } else if held_set.contains(&comp.id()) {
                        LogicLevel::High
                    } else {
                        LogicLevel::Low
                    };
                    Self::write_node(&mut next_nodes, *output, out);
                    OracleComp::Button {
                        out_node: *output,
                        current_output: out,
                    }
                }
                ComponentKind::IoSwitch {
                    output,
                    default_state,
                } => {
                    let (out, actuated) = match prev {
                        Some(OracleComp::Switch {
                            current_output,
                            has_been_actuated,
                            ..
                        }) => {
                            let val = if !*has_been_actuated && self.current_tick == Tick(0) {
                                *default_state
                            } else {
                                *current_output
                            };
                            (val, *has_been_actuated)
                        }
                        _ => (*default_state, false),
                    };
                    Self::write_node(&mut next_nodes, *output, out);
                    OracleComp::Switch {
                        out_node: *output,
                        current_output: out,
                        has_been_actuated: actuated,
                    }
                }
                ComponentKind::IoClock {
                    output,
                    half_period,
                } => {
                    let (out, remaining) = match prev {
                        Some(OracleComp::Clock {
                            half_period: old_hp,
                            ticks_until_next_edge,
                            current_output,
                            ..
                        }) => {
                            let rem = if *old_hp == *half_period {
                                *ticks_until_next_edge
                            } else {
                                (*ticks_until_next_edge).min(half_period.get()).max(1)
                            };
                            (*current_output, rem)
                        }
                        _ => oracle_sync_clock(self.current_tick, *half_period),
                    };
                    Self::write_node(&mut next_nodes, *output, out);
                    OracleComp::Clock {
                        out_node: *output,
                        half_period: *half_period,
                        ticks_until_next_edge: remaining,
                        current_output: out,
                    }
                }
                ComponentKind::IoInput8 {
                    outputs,
                    default_value,
                } => {
                    let (current_value, has_been_actuated) = match prev {
                        Some(OracleComp::Input8 {
                            default_value: old_def,
                            current_value,
                            has_been_actuated,
                            ..
                        }) => {
                            let val = if *default_value != *old_def
                                || (!*has_been_actuated && self.current_tick == Tick(0))
                            {
                                *default_value
                            } else {
                                *current_value
                            };
                            (val, *has_been_actuated)
                        }
                        _ => (*default_value, false),
                    };
                    Self::write_byte(&mut next_nodes, outputs, current_value);
                    OracleComp::Input8 {
                        out_nodes: *outputs,
                        default_value: *default_value,
                        current_value,
                        has_been_actuated,
                    }
                }
                ComponentKind::IoLed { .. }
                | ComponentKind::Io7Seg { .. }
                | ComponentKind::IoColorLed { .. }
                | ComponentKind::IoScope8 { .. } => OracleComp::Observer(comp.kind().kind_id()),
                ComponentKind::IoAsciiDisplay { d, clk, rst } => {
                    let (buf, prev_clk) = match prev {
                        Some(OracleComp::AsciiDisplay { buf, prev_clk, .. }) => (*buf, *prev_clk),
                        _ => ([0x20_u8; 25], LogicLevel::Low),
                    };
                    OracleComp::AsciiDisplay {
                        d: *d,
                        clk: *clk,
                        rst: *rst,
                        buf,
                        prev_clk,
                    }
                }
                ComponentKind::IoDotMatrix16 { a, val, clk, rst } => {
                    let (pixels, prev_clk) = match prev {
                        Some(OracleComp::DotMatrix16 {
                            pixels, prev_clk, ..
                        }) => (*pixels, *prev_clk),
                        _ => ([0x00_u8; 256], LogicLevel::Low),
                    };
                    OracleComp::DotMatrix16 {
                        a: *a,
                        val: *val,
                        clk: *clk,
                        rst: *rst,
                        pixels,
                        prev_clk,
                    }
                }
            };

            let idx = next_comps.len();
            next_comps.push(runtime);
            next_lookup.insert(comp.id(), idx);
        }

        self.node_count = netlist.node_count();
        self.node_states = next_nodes;
        self.comps = next_comps;
        self.lookup = next_lookup;
    }

    fn apply_input_poke(
        &mut self,
        component_id: ComponentId,
        kind: InputKind,
        payload: InputPayload,
    ) -> PokeOutcome {
        let Some(&idx) = self.lookup.get(&component_id) else {
            return PokeOutcome::Ignored;
        };
        let Some(comp) = self.comps.get_mut(idx) else {
            return PokeOutcome::Ignored;
        };
        match (kind, payload, comp) {
            (
                InputKind::ButtonSet,
                InputPayload::Bit(level),
                OracleComp::Button {
                    out_node,
                    current_output,
                },
            ) => {
                *current_output = level;
                Self::write_node(&mut self.node_states, *out_node, level);
                PokeOutcome::Applied
            }
            (
                InputKind::SwitchSet,
                InputPayload::Bit(level),
                OracleComp::Switch {
                    out_node,
                    current_output,
                    has_been_actuated,
                    ..
                },
            ) => {
                *has_been_actuated = true;
                *current_output = level;
                Self::write_node(&mut self.node_states, *out_node, level);
                PokeOutcome::Applied
            }
            (
                InputKind::ByteSet,
                InputPayload::Byte(byte),
                OracleComp::Input8 {
                    out_nodes,
                    current_value,
                    has_been_actuated,
                    ..
                },
            ) => {
                *has_been_actuated = true;
                *current_value = byte;
                Self::write_byte(&mut self.node_states, out_nodes, byte);
                PokeOutcome::Applied
            }
            _ => PokeOutcome::Ignored,
        }
    }

    fn step_single_tick(&mut self) {
        let mut updates = Vec::new();
        for (idx, comp) in self.comps.iter().enumerate() {
            if let Some(u) = oracle_eval_unit(idx, comp, &self.node_states) {
                updates.push(u);
            }
        }

        self.current_tick = Tick(self.current_tick.0.saturating_add(1));

        for comp in &mut self.comps {
            if let OracleComp::Clock {
                out_node,
                half_period,
                ticks_until_next_edge,
                current_output,
            } = comp
            {
                *ticks_until_next_edge = ticks_until_next_edge.saturating_sub(1);
                if *ticks_until_next_edge == 0 {
                    *current_output = current_output.invert();
                    *ticks_until_next_edge = half_period.get();
                    Self::write_node(&mut self.node_states, *out_node, *current_output);
                }
            }
        }

        for update in updates {
            match update {
                OracleUpdate::Gate(idx, next_val) => {
                    if let Some(OracleComp::Gate {
                        out_node,
                        current_output,
                        ..
                    }) = self.comps.get_mut(idx)
                    {
                        *current_output = next_val;
                        Self::write_node(&mut self.node_states, *out_node, next_val);
                    }
                }
                OracleUpdate::FlipFlop {
                    idx,
                    next_q,
                    next_q_bar,
                    next_prev_clk,
                } => {
                    if let Some(OracleComp::FlipFlop {
                        kind,
                        stored_q,
                        prev_clk,
                        out_q,
                        out_q_bar,
                    }) = self.comps.get_mut(idx)
                    {
                        *stored_q = next_q;
                        *prev_clk = next_prev_clk;
                        *out_q = next_q;
                        *out_q_bar = next_q_bar;
                        if let ComponentKind::FfD { q, q_bar, .. }
                        | ComponentKind::FfSr { q, q_bar, .. }
                        | ComponentKind::FfJk { q, q_bar, .. }
                        | ComponentKind::FfT { q, q_bar, .. } = *kind
                        {
                            Self::write_node(&mut self.node_states, q, next_q);
                            Self::write_node(&mut self.node_states, q_bar, next_q_bar);
                        }
                    }
                }
                OracleUpdate::Latch8(idx, next_val) => {
                    if let Some(OracleComp::Latch8 {
                        q,
                        stored_value,
                        out_current,
                        ..
                    }) = self.comps.get_mut(idx)
                    {
                        *stored_value = next_val;
                        *out_current = next_val;
                        Self::write_byte(&mut self.node_states, q, next_val);
                    }
                }
                OracleUpdate::Counter8(idx, next_count, next_prev_clk) => {
                    if let Some(OracleComp::Counter8 {
                        q,
                        count,
                        prev_clk,
                        out_current,
                        ..
                    }) = self.comps.get_mut(idx)
                    {
                        *count = next_count;
                        *prev_clk = next_prev_clk;
                        *out_current = next_count;
                        Self::write_byte(&mut self.node_states, q, next_count);
                    }
                }
                OracleUpdate::RollLatch8 {
                    idx,
                    next_val,
                    next_cout,
                    next_prev_clk,
                } => {
                    if let Some(OracleComp::RollLatch8 {
                        q,
                        cout,
                        stored_value,
                        stored_cout,
                        prev_clk,
                        out_current,
                        out_cout,
                        ..
                    }) = self.comps.get_mut(idx)
                    {
                        *stored_value = next_val;
                        *stored_cout = next_cout;
                        *prev_clk = next_prev_clk;
                        *out_current = next_val;
                        *out_cout = next_cout;
                        Self::write_byte(&mut self.node_states, q, next_val);
                        Self::write_node(&mut self.node_states, *cout, next_cout);
                    }
                }
                OracleUpdate::Adder8(idx, next_sum, next_cout) => {
                    if let Some(OracleComp::Adder8 {
                        sum,
                        cout,
                        current_sum,
                        current_cout,
                        ..
                    }) = self.comps.get_mut(idx)
                    {
                        *current_sum = next_sum;
                        *current_cout = next_cout;
                        Self::write_byte(&mut self.node_states, sum, next_sum);
                        Self::write_node(&mut self.node_states, *cout, next_cout);
                    }
                }
                OracleUpdate::Mux(idx, next_val) => {
                    if let Some(OracleComp::Mux { kind, out_u8 }) = self.comps.get_mut(idx) {
                        *out_u8 = next_val;
                        match kind {
                            ComponentKind::Mux2To1_1 { output, .. }
                            | ComponentKind::Mux4To1_1 { output, .. } => {
                                Self::write_node(
                                    &mut self.node_states,
                                    *output,
                                    if next_val != 0 {
                                        LogicLevel::High
                                    } else {
                                        LogicLevel::Low
                                    },
                                );
                            }
                            ComponentKind::Mux2To1_4 { outputs, .. }
                            | ComponentKind::Mux4To1_4 { outputs, .. } => {
                                Self::write_nibble(&mut self.node_states, outputs, next_val);
                            }
                            ComponentKind::Mux2To1_8 { outputs, .. } => {
                                Self::write_byte(
                                    &mut self.node_states,
                                    outputs,
                                    ByteValue(next_val),
                                );
                            }
                            _ => {}
                        }
                    }
                }
                OracleUpdate::Alu8 {
                    idx,
                    next_out,
                    next_zero,
                    next_carry,
                    next_neg,
                    next_ovf,
                } => {
                    if let Some(OracleComp::Alu8 {
                        out,
                        zero,
                        carry,
                        neg,
                        ovf,
                        current_out,
                        current_zero,
                        current_carry,
                        current_neg,
                        current_ovf,
                        ..
                    }) = self.comps.get_mut(idx)
                    {
                        *current_out = next_out;
                        *current_zero = next_zero;
                        *current_carry = next_carry;
                        *current_neg = next_neg;
                        *current_ovf = next_ovf;
                        Self::write_byte(&mut self.node_states, out, next_out);
                        Self::write_node(&mut self.node_states, *zero, next_zero);
                        Self::write_node(&mut self.node_states, *carry, next_carry);
                        Self::write_node(&mut self.node_states, *neg, next_neg);
                        Self::write_node(&mut self.node_states, *ovf, next_ovf);
                    }
                }
                OracleUpdate::MemRw64k {
                    idx,
                    next_dout,
                    next_prev_clk,
                    write,
                } => {
                    if let Some(OracleComp::MemRw64k {
                        dout,
                        mem,
                        prev_clk,
                        dout_current,
                        ..
                    }) = self.comps.get_mut(idx)
                    {
                        *prev_clk = next_prev_clk;
                        if let Some((a_val, byte_val)) = write {
                            if let Some(slot) = mem.get_mut(usize::from(a_val)) {
                                *slot = byte_val;
                            }
                        }
                        *dout_current = next_dout;
                        Self::write_byte(&mut self.node_states, dout, next_dout);
                    }
                }
                OracleUpdate::AsciiDisplay {
                    idx,
                    next_buf,
                    next_prev_clk,
                } => {
                    if let Some(OracleComp::AsciiDisplay { buf, prev_clk, .. }) =
                        self.comps.get_mut(idx)
                    {
                        *buf = next_buf;
                        *prev_clk = next_prev_clk;
                    }
                }
                OracleUpdate::DotMatrix16 {
                    idx,
                    next_pixels,
                    next_prev_clk,
                } => {
                    if let Some(OracleComp::DotMatrix16 {
                        pixels, prev_clk, ..
                    }) = self.comps.get_mut(idx)
                    {
                        *pixels = *next_pixels;
                        *prev_clk = next_prev_clk;
                    }
                }
            }
        }
    }

    fn advance_ticks(&mut self, ticks: u64) {
        for _ in 0..ticks {
            self.step_single_tick();
        }
    }

    fn has_pending_gate_change(&self) -> bool {
        self.comps
            .iter()
            .enumerate()
            .any(|(idx, comp)| oracle_eval_unit(idx, comp, &self.node_states).is_some())
    }

    fn min_ticks_until_clock_edge(&self) -> Option<u64> {
        self.comps
            .iter()
            .filter_map(|comp| match comp {
                OracleComp::Clock {
                    ticks_until_next_edge,
                    ..
                } => Some(*ticks_until_next_edge),
                OracleComp::Gate { .. }
                | OracleComp::FlipFlop { .. }
                | OracleComp::Latch8 { .. }
                | OracleComp::Counter8 { .. }
                | OracleComp::RollLatch8 { .. }
                | OracleComp::Adder8 { .. }
                | OracleComp::Mux { .. }
                | OracleComp::Alu8 { .. }
                | OracleComp::MemRw64k { .. }
                | OracleComp::AsciiDisplay { .. }
                | OracleComp::DotMatrix16 { .. }
                | OracleComp::Button { .. }
                | OracleComp::Switch { .. }
                | OracleComp::Input8 { .. }
                | OracleComp::Observer(_) => None,
            })
            .min()
    }

    fn step_clock_edge(
        &mut self,
        max_active_ticks: TickCount,
    ) -> (StepClockOutcome, TickCount, Tick) {
        if self.min_ticks_until_clock_edge().is_none() {
            return (StepClockOutcome::NoClocks, TickCount(0), self.current_tick);
        }

        let mut active_ticks: u64 = 0;
        let mut ticks_advanced: u64 = 0;

        loop {
            let Some(min_edge) = self.min_ticks_until_clock_edge() else {
                return (StepClockOutcome::NoClocks, TickCount(0), self.current_tick);
            };

            if !self.has_pending_gate_change() {
                for _ in 0..min_edge {
                    self.step_single_tick();
                    ticks_advanced = ticks_advanced.saturating_add(1);
                }
                return (
                    StepClockOutcome::ClockEdgeReached,
                    TickCount(ticks_advanced),
                    self.current_tick,
                );
            }

            if active_ticks >= max_active_ticks.0 {
                return (
                    StepClockOutcome::BudgetExhausted,
                    TickCount(ticks_advanced),
                    self.current_tick,
                );
            }

            self.step_single_tick();
            active_ticks = active_ticks.saturating_add(1);
            ticks_advanced = ticks_advanced.saturating_add(1);

            if min_edge == 1 {
                return (
                    StepClockOutcome::ClockEdgeReached,
                    TickCount(ticks_advanced),
                    self.current_tick,
                );
            }
        }
    }

    fn vram_slices(&self) -> Vec<&[u8]> {
        self.comps
            .iter()
            .filter_map(|c| match c {
                OracleComp::AsciiDisplay { buf, .. } => Some(&buf[..]),
                OracleComp::DotMatrix16 { pixels, .. } => Some(&pixels[..]),
                _ => None,
            })
            .collect()
    }

    fn node_bytes(&self) -> Vec<u8> {
        self.node_states.iter().map(|lvl| lvl.as_u8()).collect()
    }

    fn netlist_generation(&self) -> Option<NetlistGeneration> {
        self.active_netlist
            .as_ref()
            .map(ValidatedNetlist::netlist_generation)
    }
}

#[test]
fn prop_determinism() -> Result<(), String> {
    let mut runner = TestRunner::new(Config::default());
    let strategy = (
        arb_circuit(1),
        prop::collection::vec(1_u64..=26_u64, 0..=4),
        prop::collection::vec(arb_sim_op(), 1..=30),
    );
    runner
        .run(&strategy, |(circuit, held, ops)| {
            let held_ids: Vec<ComponentId> = held.iter().copied().map(ComponentId).collect();
            let mut eng_a = SimEngine::new();
            let mut eng_b = SimEngine::new();
            eng_a.load_netlist(circuit.netlist.clone(), LoadMode::ColdReset, &held_ids);
            eng_b.load_netlist(circuit.netlist, LoadMode::ColdReset, &held_ids);

            let mut ids_a = circuit.comp_ids.clone();
            let mut ids_b = circuit.comp_ids;

            for op in &ops {
                let res_a = apply_op_on_engine(&mut eng_a, &mut ids_a, op);
                let res_b = apply_op_on_engine(&mut eng_b, &mut ids_b, op);
                prop_assert_eq!(res_a, res_b);
                prop_assert_eq!(eng_a.current_tick(), eng_b.current_tick());
                prop_assert_eq!(eng_a.node_count(), eng_b.node_count());
                prop_assert_eq!(eng_a.netlist_generation(), eng_b.netlist_generation());
                prop_assert_eq!(snapshot_nodes(&eng_a), snapshot_nodes(&eng_b));
            }
            Ok(())
        })
        .map_err(|err| format!("prop_determinism failed: {err}"))
}

#[test]
fn prop_zero_tick_idempotency() -> Result<(), String> {
    let mut runner = TestRunner::new(Config::default());
    let strategy = (
        arb_circuit(1),
        prop::collection::vec(arb_sim_op(), 0..=15),
        prop::collection::vec(arb_sim_op(), 1..=10),
    );
    runner
        .run(&strategy, |(circuit, setup_ops, tail_ops)| {
            let mut eng = SimEngine::new();
            eng.load_netlist(circuit.netlist, LoadMode::ColdReset, &[]);
            let mut ids = circuit.comp_ids;
            for op in &setup_ops {
                apply_op_on_engine(&mut eng, &mut ids, op);
            }

            let mut stepped = eng.clone();
            let mut unstepped = eng;
            let mut ids_stepped = ids.clone();
            let mut ids_unstepped = ids;

            let before = stepped.current_tick();
            prop_assert_eq!(stepped.advance_ticks(TickCount(0)), before);
            prop_assert_eq!(snapshot_nodes(&stepped), snapshot_nodes(&unstepped));

            for op in &tail_ops {
                let res_a = apply_op_on_engine(&mut stepped, &mut ids_stepped, op);
                let res_b = apply_op_on_engine(&mut unstepped, &mut ids_unstepped, op);
                prop_assert_eq!(res_a, res_b);
                prop_assert_eq!(stepped.current_tick(), unstepped.current_tick());
                prop_assert_eq!(snapshot_nodes(&stepped), snapshot_nodes(&unstepped));
            }
            Ok(())
        })
        .map_err(|err| format!("prop_zero_tick_idempotency failed: {err}"))
}

#[test]
fn prop_batch_split_and_tick_by_tick_equivalence() -> Result<(), String> {
    let mut runner = TestRunner::new(Config::default());
    let strategy = (
        arb_circuit(1),
        prop::collection::vec(arb_sim_op(), 0..=12),
        0_u64..=40_u64,
        0_u64..=40_u64,
    );
    runner
        .run(&strategy, |(circuit, setup_ops, a, b)| {
            let mut eng = SimEngine::new();
            eng.load_netlist(circuit.netlist, LoadMode::ColdReset, &[]);
            let mut ids = circuit.comp_ids;
            for op in &setup_ops {
                apply_op_on_engine(&mut eng, &mut ids, op);
            }

            let mut eng_combined = eng.clone();
            let mut eng_split = eng.clone();
            let mut eng_stepped = eng;

            let total = a + b;
            let tick_combined = eng_combined.advance_ticks(TickCount(total));
            eng_split.advance_ticks(TickCount(a));
            let tick_split = eng_split.advance_ticks(TickCount(b));
            for _ in 0..total {
                eng_stepped.step_single_tick();
            }

            prop_assert_eq!(tick_combined, tick_split);
            prop_assert_eq!(tick_combined, eng_stepped.current_tick());
            prop_assert_eq!(snapshot_nodes(&eng_combined), snapshot_nodes(&eng_split));
            prop_assert_eq!(snapshot_nodes(&eng_combined), snapshot_nodes(&eng_stepped));

            // Confirm subsequent ticks remain identical too.
            eng_combined.step_single_tick();
            eng_split.step_single_tick();
            eng_stepped.step_single_tick();
            prop_assert_eq!(snapshot_nodes(&eng_combined), snapshot_nodes(&eng_split));
            prop_assert_eq!(snapshot_nodes(&eng_combined), snapshot_nodes(&eng_stepped));
            Ok(())
        })
        .map_err(|err| format!("prop_batch_split_and_tick_by_tick_equivalence failed: {err}"))
}

#[test]
fn prop_preserve_state_identity_reload_invariance() -> Result<(), String> {
    let mut runner = TestRunner::new(Config::default());
    let strategy = (
        arb_circuit(1),
        prop::collection::vec(arb_sim_op(), 0..=15),
        prop::collection::vec(1_u64..=26_u64, 0..=6),
        prop::collection::vec(arb_sim_op(), 1..=10),
    );
    runner
        .run(
            &strategy,
            |(circuit, setup_ops, arbitrary_held, tail_ops)| {
                let mut active_circuit = circuit.clone();
                let mut eng = SimEngine::new();
                eng.load_netlist(circuit.netlist, LoadMode::ColdReset, &[]);
                let mut ids = circuit.comp_ids;
                for op in &setup_ops {
                    if let SimOp::ReloadPreserve(new_circ) = op {
                        active_circuit = new_circ.clone();
                    }
                    apply_op_on_engine(&mut eng, &mut ids, op);
                }

                let mut reloaded = eng.clone();
                let mut untouched = eng;
                let held_ids: Vec<ComponentId> =
                    arbitrary_held.iter().copied().map(ComponentId).collect();
                reloaded.load_netlist(active_circuit.netlist, LoadMode::PreserveState, &held_ids);

                prop_assert_eq!(reloaded.current_tick(), untouched.current_tick());
                prop_assert_eq!(snapshot_nodes(&reloaded), snapshot_nodes(&untouched));

                let mut ids_r = ids.clone();
                let mut ids_u = ids;
                for op in &tail_ops {
                    let res_r = apply_op_on_engine(&mut reloaded, &mut ids_r, op);
                    let res_u = apply_op_on_engine(&mut untouched, &mut ids_u, op);
                    prop_assert_eq!(res_r, res_u);
                    prop_assert_eq!(reloaded.current_tick(), untouched.current_tick());
                    prop_assert_eq!(snapshot_nodes(&reloaded), snapshot_nodes(&untouched));
                }
                Ok(())
            },
        )
        .map_err(|err| format!("prop_preserve_state_identity_reload_invariance failed: {err}"))
}

#[test]
fn prop_step_clock_edge_invariants() -> Result<(), String> {
    let mut runner = TestRunner::new(Config::default());
    let strategy = (
        arb_circuit(1),
        prop::collection::vec(arb_sim_op(), 0..=10),
        0_u64..=20_u64,
    );
    runner
        .run(&strategy, |(circuit, setup_ops, budget)| {
            let mut active_clock_nodes = circuit.clock_nodes.clone();
            let mut eng = SimEngine::new();
            eng.load_netlist(circuit.netlist, LoadMode::ColdReset, &[]);
            let mut ids = circuit.comp_ids;
            for op in &setup_ops {
                if let SimOp::ReloadPreserve(new_circ) = op {
                    active_clock_nodes = new_circ.clock_nodes.clone();
                }
                apply_op_on_engine(&mut eng, &mut ids, op);
            }

            let mut reference = eng.clone();
            let before_tick = eng.current_tick();
            let (outcome, advanced, after_tick) = eng.step_clock_edge(TickCount(budget));

            prop_assert_eq!(before_tick.0.saturating_add(advanced.0), after_tick.0);

            let read_clocks = |e: &SimEngine| -> Vec<Option<LogicLevel>> {
                active_clock_nodes
                    .iter()
                    .map(|&n| e.node_state(n))
                    .collect()
            };

            match outcome {
                StepClockOutcome::NoClocks => {
                    prop_assert!(active_clock_nodes.is_empty());
                    prop_assert_eq!(advanced, TickCount(0));
                    prop_assert_eq!(after_tick, before_tick);
                }
                StepClockOutcome::ClockEdgeReached => {
                    prop_assert!(!active_clock_nodes.is_empty());
                    prop_assert!(advanced.0 >= 1);
                    let mut saw_earlier_edge = false;
                    let mut prev_clocks = read_clocks(&reference);
                    for step_idx in 0..advanced.0 {
                        reference.step_single_tick();
                        let next_clocks = read_clocks(&reference);
                        let toggled = next_clocks != prev_clocks;
                        if step_idx + 1 < advanced.0 && toggled {
                            saw_earlier_edge = true;
                        }
                        if step_idx + 1 == advanced.0 {
                            prop_assert!(
                                toggled,
                                "final tick of ClockEdgeReached must toggle a clock"
                            );
                        }
                        prev_clocks = next_clocks;
                    }
                    prop_assert!(!saw_earlier_edge, "must stop at first clock edge");
                    prop_assert_eq!(snapshot_nodes(&eng), snapshot_nodes(&reference));
                }
                StepClockOutcome::BudgetExhausted => {
                    prop_assert!(!active_clock_nodes.is_empty());
                    prop_assert_eq!(advanced.0, budget);
                    let mut prev_clocks = read_clocks(&reference);
                    for _ in 0..advanced.0 {
                        reference.step_single_tick();
                        let next_clocks = read_clocks(&reference);
                        prop_assert_eq!(next_clocks.as_slice(), prev_clocks.as_slice());
                        prev_clocks = next_clocks;
                    }
                    prop_assert_eq!(snapshot_nodes(&eng), snapshot_nodes(&reference));
                }
            }
            Ok(())
        })
        .map_err(|err| format!("prop_step_clock_edge_invariants failed: {err}"))
}

#[test]
fn prop_differential_parity_against_naive_full_scan_oracle() -> Result<(), String> {
    let mut runner = TestRunner::new(Config::default());
    let strategy = (
        arb_circuit(1),
        prop::collection::vec(1_u64..=26_u64, 0..=5),
        prop::collection::vec(arb_differential_op(), 1..=35),
    );
    runner
        .run(&strategy, |(circuit, initial_held, ops)| {
            let held_ids: Vec<ComponentId> =
                initial_held.iter().copied().map(ComponentId).collect();
            let mut engine = SimEngine::new();
            let mut oracle = NaiveOracle::new();
            engine.load_netlist(circuit.netlist.clone(), LoadMode::ColdReset, &held_ids);
            oracle.load_netlist(circuit.netlist, LoadMode::ColdReset, &held_ids);

            let mut active_ids = circuit.comp_ids;
            prop_assert_eq!(snapshot_nodes(&engine), oracle.node_bytes());

            for op in ops {
                match op {
                    SimOp::Poke {
                        comp_idx,
                        kind,
                        payload,
                    } => {
                        let target_id = if active_ids.is_empty() {
                            ComponentId(1)
                        } else {
                            let raw = active_ids
                                .get(comp_idx % active_ids.len())
                                .copied()
                                .unwrap_or(1);
                            ComponentId(raw)
                        };
                        let eng_out = engine.apply_input_poke(target_id, kind, payload);
                        let ora_out = oracle.apply_input_poke(target_id, kind, payload);
                        prop_assert_eq!(eng_out, ora_out);
                    }
                    SimOp::StepSingleTick => {
                        engine.step_single_tick();
                        oracle.step_single_tick();
                    }
                    SimOp::AdvanceTicks(n) => {
                        engine.advance_ticks(TickCount(n));
                        oracle.advance_ticks(n);
                    }
                    SimOp::StepClockEdge(budget) => {
                        let eng_res = engine.step_clock_edge(TickCount(budget));
                        let ora_res = oracle.step_clock_edge(TickCount(budget));
                        prop_assert_eq!(eng_res, ora_res);
                    }
                    SimOp::Reset(held) => {
                        let ids: Vec<ComponentId> = held.into_iter().map(ComponentId).collect();
                        engine.reset(&ids);
                        oracle.reset(&ids);
                    }
                    SimOp::ReloadPreserve(new_circ) => {
                        active_ids = new_circ.comp_ids;
                        engine.load_netlist(new_circ.netlist.clone(), LoadMode::PreserveState, &[]);
                        oracle.load_netlist(new_circ.netlist, LoadMode::PreserveState, &[]);
                    }
                }

                prop_assert_eq!(engine.current_tick(), oracle.current_tick);
                prop_assert_eq!(engine.node_count(), oracle.node_count);
                prop_assert_eq!(engine.netlist_generation(), oracle.netlist_generation());
                prop_assert_eq!(snapshot_nodes(&engine), oracle.node_bytes());
                let ora_vram = oracle.vram_slices();
                prop_assert_eq!(
                    usize::try_from(engine.vram_region_count()).unwrap_or(0),
                    ora_vram.len()
                );
                for (slot_idx, expected_slice) in ora_vram.iter().enumerate() {
                    let slot = VramSlot(u32::try_from(slot_idx).unwrap_or(0));
                    prop_assert_eq!(engine.vram_slice(slot), Some(*expected_slice));
                }
            }
            Ok(())
        })
        .map_err(|err| {
            format!("prop_differential_parity_against_naive_full_scan_oracle failed: {err}")
        })
}

#[test]
fn prop_mid_run_clock_sync_matches_cold_start_reference() -> Result<(), String> {
    let mut runner = TestRunner::new(Config::default());
    let strategy = (
        arb_circuit(1),
        prop::collection::vec(arb_sim_op(), 0..=10),
        0_u64..=120_u64,
        1_u64..=50_u64,
        1_u64..=150_u64,
    );
    runner
        .run(
            &strategy,
            |(base_circuit, setup_ops, pre_advance, half_period, follow_steps)| {
                let mut live_engine = SimEngine::new();
                live_engine.load_netlist(base_circuit.netlist, LoadMode::ColdReset, &[]);
                let mut active_ids = base_circuit.comp_ids;
                for op in &setup_ops {
                    apply_op_on_engine(&mut live_engine, &mut active_ids, op);
                }
                live_engine.advance_ticks(TickCount(pre_advance));
                let insert_tick = live_engine.current_tick();

                // IDs 9001..=9004 are disjoint from arb_circuit IDs (1..=24), so io_clock 9001 is un-migrated.
                let sync_netlist = ValidatedNetlist::try_from(RawNetlist {
                    schema_version: 1,
                    netlist_generation: 99,
                    node_count: 4,
                    components: vec![
                        RawComponent {
                            id: 9001,
                            type_id: "io_clock".to_string(),
                            inputs: vec![],
                            outputs: vec![pin(0)],
                            params: RawComponentParams {
                                half_period_ticks: Some(half_period),
                                ..RawComponentParams::default()
                            },
                        },
                        RawComponent {
                            id: 9002,
                            type_id: "gate_not".to_string(),
                            inputs: vec![pin(0)],
                            outputs: vec![pin(1)],
                            params: RawComponentParams::default(),
                        },
                        RawComponent {
                            id: 9003,
                            type_id: "io_switch".to_string(),
                            inputs: vec![],
                            outputs: vec![pin(2)],
                            params: RawComponentParams {
                                default_state: Some(1),
                                ..RawComponentParams::default()
                            },
                        },
                        RawComponent {
                            id: 9004,
                            type_id: "gate_and".to_string(),
                            inputs: vec![pin(0), pin(2)],
                            outputs: vec![pin(3)],
                            params: RawComponentParams::default(),
                        },
                    ],
                })
                .map_err(|err| TestCaseError::fail(err.to_string()))?;

                live_engine.load_netlist(sync_netlist.clone(), LoadMode::PreserveState, &[]);

                let mut cold_engine = SimEngine::new();
                cold_engine.load_netlist(sync_netlist, LoadMode::ColdReset, &[]);
                cold_engine.advance_ticks(TickCount(insert_tick.0));

                prop_assert_eq!(live_engine.current_tick(), cold_engine.current_tick());
                prop_assert_eq!(
                    live_engine.node_state(NodeId(0)),
                    cold_engine.node_state(NodeId(0))
                );

                for _ in 0..follow_steps {
                    let live_t = live_engine.step_single_tick();
                    let cold_t = cold_engine.step_single_tick();
                    prop_assert_eq!(live_t, cold_t);
                    prop_assert_eq!(
                        live_engine.node_state(NodeId(0)),
                        cold_engine.node_state(NodeId(0))
                    );
                    prop_assert_eq!(
                        live_engine.node_state(NodeId(1)),
                        cold_engine.node_state(NodeId(1))
                    );
                    prop_assert_eq!(
                        live_engine.node_state(NodeId(3)),
                        cold_engine.node_state(NodeId(3))
                    );
                }

                let live_edge = live_engine.step_clock_edge(TickCount(200));
                let cold_edge = cold_engine.step_clock_edge(TickCount(200));
                prop_assert_eq!(live_edge, cold_edge);
                prop_assert_eq!(snapshot_nodes(&live_engine), snapshot_nodes(&cold_engine));
                Ok(())
            },
        )
        .map_err(|err| {
            format!("prop_mid_run_clock_sync_matches_cold_start_reference failed: {err}")
        })
}

fn encode_base64_for_test(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0];
        let b1 = chunk.get(1).copied().unwrap_or(0);
        let b2 = chunk.get(2).copied().unwrap_or(0);
        out.push(char::from(TABLE[usize::from(b0 >> 2)]));
        out.push(char::from(
            TABLE[usize::from(((b0 & 0x03) << 4) | (b1 >> 4))],
        ));
        if chunk.len() > 1 {
            out.push(char::from(
                TABLE[usize::from(((b1 & 0x0F) << 2) | (b2 >> 6))],
            ));
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(char::from(TABLE[usize::from(b2 & 0x3F)]));
        } else {
            out.push('=');
        }
    }
    out
}

#[test]
fn prop_rfc4648_base64_initial_chunks_roundtrip() -> Result<(), String> {
    use sim_core::MemoryOffset;

    let mut runner = TestRunner::new(Config::default());
    let strategy = (
        0_u16..=65_000_u16,
        prop::collection::vec(0_u8..=255_u8, 1..=512),
    );
    runner
        .run(&strategy, |(offset, payload)| {
            let b64 = encode_base64_for_test(&payload);
            let inputs: Vec<RawPinBinding> = (0_u32..26).map(pin).collect();
            let outputs: Vec<RawPinBinding> = (26_u32..34).map(pin).collect();
            let netlist = ValidatedNetlist::try_from(RawNetlist {
                schema_version: 1,
                netlist_generation: 1,
                node_count: 34,
                components: vec![RawComponent {
                    id: 1,
                    type_id: "mem_rw_64k".to_string(),
                    inputs,
                    outputs,
                    params: RawComponentParams {
                        read_only: Some(false),
                        initial_chunks: Some(vec![RawMemoryChunk {
                            offset: u64::from(offset),
                            data_b64: b64,
                        }]),
                        ..RawComponentParams::default()
                    },
                }],
            })
            .map_err(|err| TestCaseError::fail(err.to_string()))?;

            let mut eng = SimEngine::new();
            eng.load_netlist(netlist, LoadMode::ColdReset, &[]);
            let mut out = vec![0_u8; payload.len()];
            eng.copy_memory_slice(ComponentId(1), MemoryOffset(offset), &mut out)
                .map_err(|err| TestCaseError::fail(err.to_string()))?;
            prop_assert_eq!(out, payload);
            Ok(())
        })
        .map_err(|err| format!("prop_rfc4648_base64_initial_chunks_roundtrip failed: {err}"))
}
