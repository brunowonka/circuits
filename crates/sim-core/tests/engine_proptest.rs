//! Property-based (`proptest`) & differential-oracle tests for `SimEngine` (`STYLE-TEST-002`).

use std::collections::{HashMap, HashSet};

use proptest::prelude::*;
use proptest::test_runner::{Config, TestRunner};
use sim_core::{
    ComponentId, ComponentKind, ComponentKindId, HalfPeriodTicks, InputKind, LoadMode, LogicLevel,
    NetlistGeneration, NodeCount, NodeId, PokeOutcome, RawComponent, RawComponentParams,
    RawNetlist, RawPinBinding, SimEngine, StepClockOutcome, Tick, TickCount, ValidatedNetlist,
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
        level: LogicLevel,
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
    prop_oneof![Just(InputKind::ButtonSet), Just(InputKind::SwitchSet)]
}

fn arb_kind_tag() -> impl Strategy<Value = u8> {
    0_u8..10_u8
}

/// Builds a valid `ValidatedNetlist` from random component specs.
/// Output nodes are assigned disjointly (single-driver invariant) across `0..node_count`,
/// while input nodes are chosen freely in `0..node_count` (producing undriven inputs,
/// self-loops, shared fanout, SR latches, and ring oscillators).
fn build_generated_circuit(
    generation: u32,
    extra_nodes: u32,
    specs: Vec<(u64, u8, u32, u32, u8, u64)>,
) -> Option<GeneratedCircuit> {
    let mut seen_ids = HashSet::new();
    let mut unique_specs = Vec::new();
    let mut output_drivers: u32 = 0;

    for spec in specs {
        let (raw_id, kind_tag, in_a, in_b, def_bit, half_p) = spec;
        if raw_id == 0 || !seen_ids.insert(raw_id) {
            continue;
        }
        // Kind tag 9 is io_led (0 outputs); all others have 1 output.
        if kind_tag != 9 {
            output_drivers = output_drivers.saturating_add(1);
        }
        unique_specs.push((raw_id, kind_tag, in_a, in_b, def_bit, half_p));
    }

    let node_count = output_drivers.saturating_add(extra_nodes).max(1);
    let mut next_out_node: u32 = 0;
    let mut raw_components = Vec::with_capacity(unique_specs.len());
    let mut comp_ids = Vec::with_capacity(unique_specs.len());
    let mut clock_nodes = Vec::new();

    for (raw_id, kind_tag, in_a, in_b, def_bit, half_p) in unique_specs {
        let a = in_a % node_count;
        let b = in_b % node_count;
        let mut inputs = Vec::new();
        let mut outputs = Vec::new();
        let mut params = RawComponentParams::default();

        let type_id = match kind_tag {
            0 => {
                let out = next_out_node;
                next_out_node += 1;
                inputs.push(pin(a));
                outputs.push(pin(out));
                "gate_not"
            }
            1 => {
                let out = next_out_node;
                next_out_node += 1;
                inputs.push(pin(a));
                inputs.push(pin(b));
                outputs.push(pin(out));
                "gate_and"
            }
            2 => {
                let out = next_out_node;
                next_out_node += 1;
                inputs.push(pin(a));
                inputs.push(pin(b));
                outputs.push(pin(out));
                "gate_nand"
            }
            3 => {
                let out = next_out_node;
                next_out_node += 1;
                inputs.push(pin(a));
                inputs.push(pin(b));
                outputs.push(pin(out));
                "gate_or"
            }
            4 => {
                let out = next_out_node;
                next_out_node += 1;
                inputs.push(pin(a));
                inputs.push(pin(b));
                outputs.push(pin(out));
                "gate_nor"
            }
            5 => {
                let out = next_out_node;
                next_out_node += 1;
                inputs.push(pin(a));
                inputs.push(pin(b));
                outputs.push(pin(out));
                "gate_xor"
            }
            6 => {
                let out = next_out_node;
                next_out_node += 1;
                outputs.push(pin(out));
                "io_button"
            }
            7 => {
                let out = next_out_node;
                next_out_node += 1;
                outputs.push(pin(out));
                params.default_state = Some(def_bit & 1);
                "io_switch"
            }
            8 => {
                let out = next_out_node;
                next_out_node += 1;
                outputs.push(pin(out));
                params.half_period_ticks = Some(half_p.max(1));
                clock_nodes.push(NodeId(out));
                "io_clock"
            }
            _ => {
                inputs.push(pin(a));
                "io_led"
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
                0_u32..32_u32,
                0_u32..32_u32,
                0_u8..=1_u8,
                1_u64..=12_u64,
            ),
            1..=18,
        ),
    )
        .prop_filter_map("valid generated circuit", move |(extra, specs)| {
            build_generated_circuit(generation, extra, specs)
        })
}

fn arb_sim_op() -> impl Strategy<Value = SimOp> {
    prop_oneof![
        3 => (0_usize..32_usize, arb_input_kind(), arb_logic_level())
            .prop_map(|(comp_idx, kind, level)| SimOp::Poke { comp_idx, kind, level }),
        2 => Just(SimOp::StepSingleTick),
        2 => (0_u64..=25_u64).prop_map(SimOp::AdvanceTicks),
        2 => (0_u64..=15_u64).prop_map(SimOp::StepClockEdge),
        1 => prop::collection::vec(1_u64..=26_u64, 0..=6).prop_map(SimOp::Reset),
        1 => arb_circuit(2).prop_map(SimOp::ReloadPreserve),
    ]
}

fn arb_differential_op() -> impl Strategy<Value = SimOp> {
    prop_oneof![
        3 => (0_usize..32_usize, arb_input_kind(), arb_logic_level())
            .prop_map(|(comp_idx, kind, level)| SimOp::Poke { comp_idx, kind, level }),
        2 => Just(SimOp::StepSingleTick),
        2 => (0_u64..=25_u64).prop_map(SimOp::AdvanceTicks),
        2 => (0_u64..=15_u64).prop_map(SimOp::StepClockEdge),
        1 => prop::collection::vec(1_u64..=26_u64, 0..=6).prop_map(SimOp::Reset),
        1 => arb_circuit(2).prop_map(SimOp::ReloadPreserve),
    ]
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
            level,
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
                Some(engine.apply_input_poke(target_id, *kind, *level)),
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

/// Naive full-scan reference engine (no event queues or epoch counters; mirrors `MockSimEngine`).
#[derive(Debug, Clone)]
enum OracleComp {
    Gate {
        kind: ComponentKind,
        out_node: NodeId,
        current_output: LogicLevel,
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
    Led,
}

impl OracleComp {
    const fn kind_id(&self) -> ComponentKindId {
        match self {
            Self::Gate { kind, .. } => kind.kind_id(),
            Self::Button { .. } => ComponentKindId::IoButton,
            Self::Switch { .. } => ComponentKindId::IoSwitch,
            Self::Clock { .. } => ComponentKindId::IoClock,
            Self::Led => ComponentKindId::IoLed,
        }
    }
}

fn oracle_eval_gate(kind: ComponentKind, nodes: &[LogicLevel]) -> LogicLevel {
    let read = |id: NodeId| -> LogicLevel {
        usize::try_from(id.0)
            .ok()
            .and_then(|i| nodes.get(i).copied())
            .unwrap_or(LogicLevel::Low)
    };
    match kind {
        ComponentKind::GateNot { input, .. } => read(input).invert(),
        ComponentKind::GateAnd { a, b, .. } => {
            if read(a) == LogicLevel::High && read(b) == LogicLevel::High {
                LogicLevel::High
            } else {
                LogicLevel::Low
            }
        }
        ComponentKind::GateNand { a, b, .. } => {
            if read(a) == LogicLevel::High && read(b) == LogicLevel::High {
                LogicLevel::Low
            } else {
                LogicLevel::High
            }
        }
        ComponentKind::GateOr { a, b, .. } => {
            if read(a) == LogicLevel::High || read(b) == LogicLevel::High {
                LogicLevel::High
            } else {
                LogicLevel::Low
            }
        }
        ComponentKind::GateNor { a, b, .. } => {
            if read(a) == LogicLevel::Low && read(b) == LogicLevel::Low {
                LogicLevel::High
            } else {
                LogicLevel::Low
            }
        }
        ComponentKind::GateXor { a, b, .. } => {
            if read(a) != read(b) {
                LogicLevel::High
            } else {
                LogicLevel::Low
            }
        }
        ComponentKind::IoButton { .. }
        | ComponentKind::IoSwitch { .. }
        | ComponentKind::IoClock { .. }
        | ComponentKind::IoLed { .. } => LogicLevel::Low,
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
                | ComponentKind::GateXor { output, .. } => {
                    let out = match prev {
                        Some(OracleComp::Gate { current_output, .. }) => *current_output,
                        _ => LogicLevel::Low,
                    };
                    Self::write_node(&mut next_nodes, output, out);
                    OracleComp::Gate {
                        kind: comp.kind(),
                        out_node: output,
                        current_output: out,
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
                    Self::write_node(&mut next_nodes, output, out);
                    OracleComp::Button {
                        out_node: output,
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
                                default_state
                            } else {
                                *current_output
                            };
                            (val, *has_been_actuated)
                        }
                        _ => (default_state, false),
                    };
                    Self::write_node(&mut next_nodes, output, out);
                    OracleComp::Switch {
                        out_node: output,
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
                            let rem = if *old_hp == half_period {
                                *ticks_until_next_edge
                            } else {
                                (*ticks_until_next_edge).min(half_period.get()).max(1)
                            };
                            (*current_output, rem)
                        }
                        _ => (LogicLevel::Low, half_period.get()),
                    };
                    Self::write_node(&mut next_nodes, output, out);
                    OracleComp::Clock {
                        out_node: output,
                        half_period,
                        ticks_until_next_edge: remaining,
                        current_output: out,
                    }
                }
                ComponentKind::IoLed { .. } => OracleComp::Led,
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
        level: LogicLevel,
    ) -> PokeOutcome {
        let Some(&idx) = self.lookup.get(&component_id) else {
            return PokeOutcome::Ignored;
        };
        let Some(comp) = self.comps.get_mut(idx) else {
            return PokeOutcome::Ignored;
        };
        match (kind, comp) {
            (
                InputKind::ButtonSet,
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
            _ => PokeOutcome::Ignored,
        }
    }

    fn step_single_tick(&mut self) {
        let mut next_gate_outputs = Vec::new();
        for (idx, comp) in self.comps.iter().enumerate() {
            if let OracleComp::Gate {
                kind,
                current_output,
                ..
            } = comp
            {
                let eval = oracle_eval_gate(*kind, &self.node_states);
                if eval != *current_output {
                    next_gate_outputs.push((idx, eval));
                }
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

        for (idx, next_val) in next_gate_outputs {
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
    }

    fn advance_ticks(&mut self, ticks: u64) {
        for _ in 0..ticks {
            self.step_single_tick();
        }
    }

    fn has_pending_gate_change(&self) -> bool {
        self.comps.iter().any(|comp| match comp {
            OracleComp::Gate {
                kind,
                current_output,
                ..
            } => oracle_eval_gate(*kind, &self.node_states) != *current_output,
            OracleComp::Button { .. }
            | OracleComp::Switch { .. }
            | OracleComp::Clock { .. }
            | OracleComp::Led => false,
        })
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
                | OracleComp::Button { .. }
                | OracleComp::Switch { .. }
                | OracleComp::Led => None,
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
                        level,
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
                        let eng_out = engine.apply_input_poke(target_id, kind, level);
                        let ora_out = oracle.apply_input_poke(target_id, kind, level);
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
            }
            Ok(())
        })
        .map_err(|err| {
            format!("prop_differential_parity_against_naive_full_scan_oracle failed: {err}")
        })
}
