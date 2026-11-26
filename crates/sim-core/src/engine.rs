//! Pure event-driven unit-delay digital logic simulation engine (`REQ-SIM-001`–`011`, `COMP-001`–`021`).

use std::collections::{HashMap, HashSet};

use crate::netlist::ValidatedNetlist;
use crate::types::{
    ByteValue, ComponentId, ComponentKind, ComponentKindId, HalfPeriodTicks, InputKind,
    InputPayload, LoadMode, LogicLevel, NetlistGeneration, NodeCount, NodeId, PinIndex,
    PokeOutcome, StepClockOutcome, Tick, TickCount,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum GateKind {
    Not { input: NodeId },
    And { a: NodeId, b: NodeId },
    Nand { a: NodeId, b: NodeId },
    Or { a: NodeId, b: NodeId },
    Nor { a: NodeId, b: NodeId },
    Xor { a: NodeId, b: NodeId },
}

impl GateKind {
    const fn kind_id(self) -> ComponentKindId {
        match self {
            Self::Not { .. } => ComponentKindId::GateNot,
            Self::And { .. } => ComponentKindId::GateAnd,
            Self::Nand { .. } => ComponentKindId::GateNand,
            Self::Or { .. } => ComponentKindId::GateOr,
            Self::Nor { .. } => ComponentKindId::GateNor,
            Self::Xor { .. } => ComponentKindId::GateXor,
        }
    }

    fn eval(self, node_states: &[LogicLevel]) -> LogicLevel {
        match self {
            Self::Not { input } => read_node(node_states, input).invert(),
            Self::And { a, b } => match (read_node(node_states, a), read_node(node_states, b)) {
                (LogicLevel::High, LogicLevel::High) => LogicLevel::High,
                (LogicLevel::Low, LogicLevel::Low)
                | (LogicLevel::Low, LogicLevel::High)
                | (LogicLevel::High, LogicLevel::Low) => LogicLevel::Low,
            },
            Self::Nand { a, b } => match (read_node(node_states, a), read_node(node_states, b)) {
                (LogicLevel::High, LogicLevel::High) => LogicLevel::Low,
                (LogicLevel::Low, LogicLevel::Low)
                | (LogicLevel::Low, LogicLevel::High)
                | (LogicLevel::High, LogicLevel::Low) => LogicLevel::High,
            },
            Self::Or { a, b } => match (read_node(node_states, a), read_node(node_states, b)) {
                (LogicLevel::Low, LogicLevel::Low) => LogicLevel::Low,
                (LogicLevel::Low, LogicLevel::High)
                | (LogicLevel::High, LogicLevel::Low)
                | (LogicLevel::High, LogicLevel::High) => LogicLevel::High,
            },
            Self::Nor { a, b } => match (read_node(node_states, a), read_node(node_states, b)) {
                (LogicLevel::Low, LogicLevel::Low) => LogicLevel::High,
                (LogicLevel::Low, LogicLevel::High)
                | (LogicLevel::High, LogicLevel::Low)
                | (LogicLevel::High, LogicLevel::High) => LogicLevel::Low,
            },
            Self::Xor { a, b } => match (read_node(node_states, a), read_node(node_states, b)) {
                (LogicLevel::Low, LogicLevel::High) | (LogicLevel::High, LogicLevel::Low) => {
                    LogicLevel::High
                }
                (LogicLevel::Low, LogicLevel::Low) | (LogicLevel::High, LogicLevel::High) => {
                    LogicLevel::Low
                }
            },
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct GateRuntime {
    kind: GateKind,
    out_node: NodeId,
    current_output: LogicLevel,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FlipFlopKind {
    D { d: NodeId },
    Sr { s: NodeId, r: NodeId },
    Jk { j: NodeId, k: NodeId },
    T { t: NodeId },
}

impl FlipFlopKind {
    const fn kind_id(self) -> ComponentKindId {
        match self {
            Self::D { .. } => ComponentKindId::FfD,
            Self::Sr { .. } => ComponentKindId::FfSr,
            Self::Jk { .. } => ComponentKindId::FfJk,
            Self::T { .. } => ComponentKindId::FfT,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct FlipFlopRuntime {
    kind: FlipFlopKind,
    clk_node: NodeId,
    q_node: NodeId,
    q_bar_node: NodeId,
    stored_q: LogicLevel,
    prev_clk: LogicLevel,
    out_q_current: LogicLevel,
    out_q_bar_current: LogicLevel,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Latch8Runtime {
    d_nodes: [NodeId; 8],
    en_node: NodeId,
    q_nodes: [NodeId; 8],
    stored_value: ByteValue,
    out_current: ByteValue,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Counter8Runtime {
    clk_node: NodeId,
    rst_node: NodeId,
    q_nodes: [NodeId; 8],
    count: ByteValue,
    prev_clk: LogicLevel,
    out_current: ByteValue,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Adder8Runtime {
    a_nodes: [NodeId; 8],
    b_nodes: [NodeId; 8],
    cin_node: NodeId,
    sum_nodes: [NodeId; 8],
    cout_node: NodeId,
    current_sum: ByteValue,
    current_cout: LogicLevel,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EvalUnitRuntime {
    Gate(GateRuntime),
    FlipFlop(FlipFlopRuntime),
    Latch8(Latch8Runtime),
    Counter8(Counter8Runtime),
    Adder8(Adder8Runtime),
}

impl EvalUnitRuntime {
    fn evaluate(&self, node_states: &[LogicLevel], unit_idx: usize) -> Option<PendingUnitUpdate> {
        match self {
            Self::Gate(g) => {
                let next_output = g.kind.eval(node_states);
                if next_output != g.current_output {
                    Some(PendingUnitUpdate::Gate {
                        unit_idx,
                        next_output,
                    })
                } else {
                    None
                }
            }
            Self::FlipFlop(ff) => {
                let curr_clk = read_node(node_states, ff.clk_node);
                let rising = ff.prev_clk == LogicLevel::Low && curr_clk == LogicLevel::High;
                let next_q = if rising {
                    match ff.kind {
                        FlipFlopKind::D { d } => read_node(node_states, d),
                        FlipFlopKind::Sr { s, r } => {
                            match (read_node(node_states, s), read_node(node_states, r)) {
                                (LogicLevel::Low, LogicLevel::Low)
                                | (LogicLevel::High, LogicLevel::High) => ff.stored_q,
                                (LogicLevel::High, LogicLevel::Low) => LogicLevel::High,
                                (LogicLevel::Low, LogicLevel::High) => LogicLevel::Low,
                            }
                        }
                        FlipFlopKind::Jk { j, k } => {
                            match (read_node(node_states, j), read_node(node_states, k)) {
                                (LogicLevel::Low, LogicLevel::Low) => ff.stored_q,
                                (LogicLevel::High, LogicLevel::Low) => LogicLevel::High,
                                (LogicLevel::Low, LogicLevel::High) => LogicLevel::Low,
                                (LogicLevel::High, LogicLevel::High) => ff.stored_q.invert(),
                            }
                        }
                        FlipFlopKind::T { t } => match read_node(node_states, t) {
                            LogicLevel::Low => ff.stored_q,
                            LogicLevel::High => ff.stored_q.invert(),
                        },
                    }
                } else {
                    ff.stored_q
                };
                let next_q_bar = next_q.invert();
                if next_q != ff.out_q_current
                    || next_q_bar != ff.out_q_bar_current
                    || next_q != ff.stored_q
                    || curr_clk != ff.prev_clk
                {
                    Some(PendingUnitUpdate::FlipFlop {
                        unit_idx,
                        next_q,
                        next_q_bar,
                        next_prev_clk: curr_clk,
                    })
                } else {
                    None
                }
            }
            Self::Latch8(latch) => {
                let next_value = if read_node(node_states, latch.en_node) == LogicLevel::High {
                    read_byte(&latch.d_nodes, node_states)
                } else {
                    latch.stored_value
                };
                if next_value != latch.out_current || next_value != latch.stored_value {
                    Some(PendingUnitUpdate::Latch8 {
                        unit_idx,
                        next_value,
                    })
                } else {
                    None
                }
            }
            Self::Counter8(ctr) => {
                let curr_clk = read_node(node_states, ctr.clk_node);
                let rst = read_node(node_states, ctr.rst_node);
                let next_count = if rst == LogicLevel::High {
                    ByteValue::ZERO
                } else if ctr.prev_clk == LogicLevel::Low && curr_clk == LogicLevel::High {
                    ByteValue(ctr.count.0.wrapping_add(1))
                } else {
                    ctr.count
                };
                if next_count != ctr.out_current
                    || next_count != ctr.count
                    || curr_clk != ctr.prev_clk
                {
                    Some(PendingUnitUpdate::Counter8 {
                        unit_idx,
                        next_count,
                        next_prev_clk: curr_clk,
                    })
                } else {
                    None
                }
            }
            Self::Adder8(adder) => {
                let a_val = u16::from(read_byte(&adder.a_nodes, node_states).0);
                let b_val = u16::from(read_byte(&adder.b_nodes, node_states).0);
                let cin_val = u16::from(read_node(node_states, adder.cin_node).as_u8());
                let total = a_val + b_val + cin_val;
                let next_sum = ByteValue(u8::try_from(total & 0xFF).unwrap_or(0));
                let next_cout = if total > 0xFF {
                    LogicLevel::High
                } else {
                    LogicLevel::Low
                };
                if next_sum != adder.current_sum || next_cout != adder.current_cout {
                    Some(PendingUnitUpdate::Adder8 {
                        unit_idx,
                        next_sum,
                        next_cout,
                    })
                } else {
                    None
                }
            }
        }
    }

    fn needs_tick_work(&self, node_states: &[LogicLevel]) -> bool {
        self.evaluate(node_states, 0).is_some()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PendingUnitUpdate {
    Gate {
        unit_idx: usize,
        next_output: LogicLevel,
    },
    FlipFlop {
        unit_idx: usize,
        next_q: LogicLevel,
        next_q_bar: LogicLevel,
        next_prev_clk: LogicLevel,
    },
    Latch8 {
        unit_idx: usize,
        next_value: ByteValue,
    },
    Counter8 {
        unit_idx: usize,
        next_count: ByteValue,
        next_prev_clk: LogicLevel,
    },
    Adder8 {
        unit_idx: usize,
        next_sum: ByteValue,
        next_cout: LogicLevel,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct ButtonRuntime {
    out_node: NodeId,
    current_output: LogicLevel,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct SwitchRuntime {
    out_node: NodeId,
    default_state: LogicLevel,
    current_output: LogicLevel,
    has_been_actuated: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct ClockRuntime {
    out_node: NodeId,
    half_period: HalfPeriodTicks,
    ticks_until_next_edge: u64,
    current_output: LogicLevel,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Input8Runtime {
    out_nodes: [NodeId; 8],
    default_value: ByteValue,
    current_value: ByteValue,
    has_been_actuated: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ComponentRuntimeRef {
    EvalUnit(usize),
    Button(usize),
    Switch(usize),
    Clock(usize),
    Input8(usize),
    Observer,
}

fn read_node(node_states: &[LogicLevel], node: NodeId) -> LogicLevel {
    usize::try_from(node.0)
        .ok()
        .and_then(|idx| node_states.get(idx).copied())
        .unwrap_or(LogicLevel::Low)
}

fn write_node(node_states: &mut [LogicLevel], node: NodeId, level: LogicLevel) {
    if let Ok(idx) = usize::try_from(node.0) {
        if let Some(slot) = node_states.get_mut(idx) {
            *slot = level;
        }
    }
}

fn read_byte(nodes: &[NodeId; 8], node_states: &[LogicLevel]) -> ByteValue {
    let mut acc: u8 = 0;
    for (i, &node) in nodes.iter().enumerate() {
        if read_node(node_states, node) == LogicLevel::High {
            acc |= 1_u8 << i;
        }
    }
    ByteValue(acc)
}

fn write_byte(node_states: &mut [LogicLevel], nodes: &[NodeId; 8], byte: ByteValue) {
    for (i, &node) in nodes.iter().enumerate() {
        let pin = PinIndex(u8::try_from(i).unwrap_or(0));
        write_node(node_states, node, byte.bit(pin));
    }
}

fn push_unique_fanout(fanout: &mut [Vec<usize>], input_node: NodeId, unit_idx: usize) {
    if let Ok(idx) = usize::try_from(input_node.0) {
        if let Some(list) = fanout.get_mut(idx) {
            if list.last().copied() != Some(unit_idx) {
                list.push(unit_idx);
            }
        }
    }
}

fn enqueue_unit(
    queue: &mut Vec<usize>,
    scheduled_epoch: &mut [u64],
    enqueue_epoch: u64,
    unit_idx: usize,
) {
    if let Some(slot) = scheduled_epoch.get_mut(unit_idx) {
        if *slot != enqueue_epoch {
            *slot = enqueue_epoch;
            queue.push(unit_idx);
        }
    }
}

fn enqueue_fanout(
    fanout: &[Vec<usize>],
    node: NodeId,
    queue: &mut Vec<usize>,
    scheduled_epoch: &mut [u64],
    enqueue_epoch: u64,
) {
    if let Ok(node_idx) = usize::try_from(node.0) {
        if let Some(targets) = fanout.get(node_idx) {
            for &unit_idx in targets {
                enqueue_unit(queue, scheduled_epoch, enqueue_epoch, unit_idx);
            }
        }
    }
}

fn advance_epoch(scheduled_epoch: &mut [u64], enqueue_epoch: &mut u64) {
    if *enqueue_epoch == u64::MAX {
        scheduled_epoch.fill(0);
        *enqueue_epoch = 1;
    } else {
        *enqueue_epoch += 1;
    }
}

/// Pure event-driven unit-delay digital logic simulation engine.
///
/// Every primitive evaluation unit has a 1-tick propagation delay (`1 tick = 1 gate delay`).
/// Interactive input pokes take effect immediately at `current_tick` (0 delay) and
/// enqueue downstream fanout units for `current_tick + 1`.
#[derive(Debug, Clone)]
pub struct SimEngine {
    active_netlist: Option<ValidatedNetlist>,
    node_count: NodeCount,
    node_states: Vec<LogicLevel>,
    eval_units: Vec<EvalUnitRuntime>,
    buttons: Vec<ButtonRuntime>,
    switches: Vec<SwitchRuntime>,
    clocks: Vec<ClockRuntime>,
    inputs_8: Vec<Input8Runtime>,
    component_lookup: HashMap<ComponentId, ComponentRuntimeRef>,
    fanout: Vec<Vec<usize>>,
    current_queue: Vec<usize>,
    next_queue: Vec<usize>,
    scheduled_epoch: Vec<u64>,
    enqueue_epoch: u64,
    pending_updates: Vec<PendingUnitUpdate>,
    current_tick: Tick,
}

impl Default for SimEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl SimEngine {
    /// Creates an empty unloaded `SimEngine` at `Tick(0)` with `NodeCount(0)`.
    #[must_use]
    pub fn new() -> Self {
        Self {
            active_netlist: None,
            node_count: NodeCount(0),
            node_states: Vec::new(),
            eval_units: Vec::new(),
            buttons: Vec::new(),
            switches: Vec::new(),
            clocks: Vec::new(),
            inputs_8: Vec::new(),
            component_lookup: HashMap::new(),
            fanout: Vec::new(),
            current_queue: Vec::new(),
            next_queue: Vec::new(),
            scheduled_epoch: Vec::new(),
            enqueue_epoch: 1,
            pending_updates: Vec::new(),
            current_tick: Tick(0),
        }
    }

    /// Loads a `ValidatedNetlist` using either `LoadMode::ColdReset` or `LoadMode::PreserveState`.
    ///
    /// On `ColdReset`, `current_tick` resets to `Tick(0)`, switches start at `default_state`,
    /// `io_input_8` starts at `default_value`, buttons listed in `held_buttons` start `High`,
    /// clocks start `Low`, gates/sequential units start `Low`, and an initial evaluation pass
    /// queues any unit with pending Tick `0 -> 1` work.
    ///
    /// On `PreserveState`, `current_tick` is preserved, `held_buttons` is ignored, surviving
    /// components keyed strictly by `(ComponentId, ComponentKindId)` restore their state and outputs
    /// onto the new netlist nodes before a post-restore evaluation pass.
    pub fn load_netlist(
        &mut self,
        netlist: ValidatedNetlist,
        mode: LoadMode,
        held_buttons: &[ComponentId],
    ) {
        self.apply_netlist(&netlist, mode, held_buttons);
        self.active_netlist = Some(netlist);
    }

    /// Resets the active netlist to `Tick(0)` (`LoadMode::ColdReset`) using `held_buttons`.
    ///
    /// When no netlist is loaded, this is a safe no-op returning `Tick(0)`.
    pub fn reset(&mut self, held_buttons: &[ComponentId]) -> Tick {
        self.current_tick = Tick(0);
        if let Some(netlist) = self.active_netlist.take() {
            self.apply_netlist(&netlist, LoadMode::ColdReset, held_buttons);
            self.active_netlist = Some(netlist);
        }
        self.current_tick
    }

    /// Applies a 0-delay interactive input poke at `current_tick`.
    ///
    /// Returns `PokeOutcome::Ignored` with zero state mutation if no netlist is loaded,
    /// `component_id` is unknown, or `(kind, payload, component)` mismatches.
    /// For `InputKind::SwitchSet` on `IoSwitch` and `InputKind::ByteSet` on `IoInput8`,
    /// `has_been_actuated` is set unconditionally.
    /// Downstream fanout units are enqueued into `current_queue` only for output nodes whose level changed.
    pub fn apply_input_poke(
        &mut self,
        component_id: ComponentId,
        kind: InputKind,
        payload: InputPayload,
    ) -> PokeOutcome {
        let Some(&runtime_ref) = self.component_lookup.get(&component_id) else {
            return PokeOutcome::Ignored;
        };

        match (kind, payload, runtime_ref) {
            (InputKind::ButtonSet, InputPayload::Bit(level), ComponentRuntimeRef::Button(idx)) => {
                let Some(btn) = self.buttons.get_mut(idx) else {
                    return PokeOutcome::Ignored;
                };
                let prev = btn.current_output;
                btn.current_output = level;
                write_node(&mut self.node_states, btn.out_node, level);
                if level != prev {
                    enqueue_fanout(
                        &self.fanout,
                        btn.out_node,
                        &mut self.current_queue,
                        &mut self.scheduled_epoch,
                        self.enqueue_epoch,
                    );
                }
                PokeOutcome::Applied
            }
            (InputKind::SwitchSet, InputPayload::Bit(level), ComponentRuntimeRef::Switch(idx)) => {
                let Some(sw) = self.switches.get_mut(idx) else {
                    return PokeOutcome::Ignored;
                };
                let prev = sw.current_output;
                sw.has_been_actuated = true;
                sw.current_output = level;
                write_node(&mut self.node_states, sw.out_node, level);
                if level != prev {
                    enqueue_fanout(
                        &self.fanout,
                        sw.out_node,
                        &mut self.current_queue,
                        &mut self.scheduled_epoch,
                        self.enqueue_epoch,
                    );
                }
                PokeOutcome::Applied
            }
            (InputKind::ByteSet, InputPayload::Byte(byte), ComponentRuntimeRef::Input8(idx)) => {
                let Some(inp) = self.inputs_8.get_mut(idx) else {
                    return PokeOutcome::Ignored;
                };
                let prev = inp.current_value;
                inp.has_been_actuated = true;
                inp.current_value = byte;
                for (i, &out_node) in inp.out_nodes.iter().enumerate() {
                    let pin = PinIndex(u8::try_from(i).unwrap_or(0));
                    let new_bit = byte.bit(pin);
                    let old_bit = prev.bit(pin);
                    write_node(&mut self.node_states, out_node, new_bit);
                    if new_bit != old_bit {
                        enqueue_fanout(
                            &self.fanout,
                            out_node,
                            &mut self.current_queue,
                            &mut self.scheduled_epoch,
                            self.enqueue_epoch,
                        );
                    }
                }
                PokeOutcome::Applied
            }
            (
                InputKind::ButtonSet,
                InputPayload::Bit(_),
                ComponentRuntimeRef::EvalUnit(_)
                | ComponentRuntimeRef::Switch(_)
                | ComponentRuntimeRef::Clock(_)
                | ComponentRuntimeRef::Input8(_)
                | ComponentRuntimeRef::Observer,
            )
            | (
                InputKind::SwitchSet,
                InputPayload::Bit(_),
                ComponentRuntimeRef::EvalUnit(_)
                | ComponentRuntimeRef::Button(_)
                | ComponentRuntimeRef::Clock(_)
                | ComponentRuntimeRef::Input8(_)
                | ComponentRuntimeRef::Observer,
            )
            | (
                InputKind::ByteSet,
                InputPayload::Byte(_),
                ComponentRuntimeRef::EvalUnit(_)
                | ComponentRuntimeRef::Button(_)
                | ComponentRuntimeRef::Switch(_)
                | ComponentRuntimeRef::Clock(_)
                | ComponentRuntimeRef::Observer,
            )
            | (InputKind::ButtonSet | InputKind::SwitchSet, InputPayload::Byte(_), _)
            | (InputKind::ByteSet, InputPayload::Bit(_), _) => PokeOutcome::Ignored,
        }
    }

    /// Executes one deterministic 4-phase simulation tick (`T -> T + 1`) and returns `current_tick()`.
    pub fn step_single_tick(&mut self) -> Tick {
        // Phase 1: Evaluate queued units against tick T node_states.
        self.pending_updates.clear();
        for &unit_idx in &self.current_queue {
            if let Some(unit) = self.eval_units.get(unit_idx) {
                if let Some(update) = unit.evaluate(&self.node_states, unit_idx) {
                    self.pending_updates.push(update);
                }
            }
        }
        self.current_queue.clear();

        // Advance epoch before Phases 3-4 so units evaluated in Phase 1 (e.g. 1-gate NOT self-loop)
        // can cleanly re-enqueue into next_queue for T + 2.
        advance_epoch(&mut self.scheduled_epoch, &mut self.enqueue_epoch);

        // Phase 2: Advance current_tick from T to T + 1 (saturating at u64::MAX).
        self.current_tick = Tick(self.current_tick.0.saturating_add(1));

        // Phase 3: Decrement and toggle due io_clocks at T + 1, queuing fanout for T + 2.
        for clk in &mut self.clocks {
            clk.ticks_until_next_edge = clk.ticks_until_next_edge.saturating_sub(1);
            if clk.ticks_until_next_edge == 0 {
                clk.current_output = clk.current_output.invert();
                clk.ticks_until_next_edge = clk.half_period.get();
                write_node(&mut self.node_states, clk.out_node, clk.current_output);
                enqueue_fanout(
                    &self.fanout,
                    clk.out_node,
                    &mut self.next_queue,
                    &mut self.scheduled_epoch,
                    self.enqueue_epoch,
                );
            }
        }

        // Phase 4: Commit pending unit updates at T + 1, queuing fanout for T + 2 only on changed output pins.
        for update in self.pending_updates.drain(..) {
            match update {
                PendingUnitUpdate::Gate {
                    unit_idx,
                    next_output,
                } => {
                    if let Some(EvalUnitRuntime::Gate(gate)) = self.eval_units.get_mut(unit_idx) {
                        gate.current_output = next_output;
                        write_node(&mut self.node_states, gate.out_node, next_output);
                        enqueue_fanout(
                            &self.fanout,
                            gate.out_node,
                            &mut self.next_queue,
                            &mut self.scheduled_epoch,
                            self.enqueue_epoch,
                        );
                    }
                }
                PendingUnitUpdate::FlipFlop {
                    unit_idx,
                    next_q,
                    next_q_bar,
                    next_prev_clk,
                } => {
                    if let Some(EvalUnitRuntime::FlipFlop(ff)) = self.eval_units.get_mut(unit_idx) {
                        ff.stored_q = next_q;
                        ff.prev_clk = next_prev_clk;
                        if next_q != ff.out_q_current {
                            ff.out_q_current = next_q;
                            write_node(&mut self.node_states, ff.q_node, next_q);
                            enqueue_fanout(
                                &self.fanout,
                                ff.q_node,
                                &mut self.next_queue,
                                &mut self.scheduled_epoch,
                                self.enqueue_epoch,
                            );
                        }
                        if next_q_bar != ff.out_q_bar_current {
                            ff.out_q_bar_current = next_q_bar;
                            write_node(&mut self.node_states, ff.q_bar_node, next_q_bar);
                            enqueue_fanout(
                                &self.fanout,
                                ff.q_bar_node,
                                &mut self.next_queue,
                                &mut self.scheduled_epoch,
                                self.enqueue_epoch,
                            );
                        }
                    }
                }
                PendingUnitUpdate::Latch8 {
                    unit_idx,
                    next_value,
                } => {
                    if let Some(EvalUnitRuntime::Latch8(latch)) = self.eval_units.get_mut(unit_idx)
                    {
                        let prev_out = latch.out_current;
                        latch.stored_value = next_value;
                        latch.out_current = next_value;
                        for (i, &q_node) in latch.q_nodes.iter().enumerate() {
                            let pin = PinIndex(u8::try_from(i).unwrap_or(0));
                            let new_bit = next_value.bit(pin);
                            if new_bit != prev_out.bit(pin) {
                                write_node(&mut self.node_states, q_node, new_bit);
                                enqueue_fanout(
                                    &self.fanout,
                                    q_node,
                                    &mut self.next_queue,
                                    &mut self.scheduled_epoch,
                                    self.enqueue_epoch,
                                );
                            }
                        }
                    }
                }
                PendingUnitUpdate::Counter8 {
                    unit_idx,
                    next_count,
                    next_prev_clk,
                } => {
                    if let Some(EvalUnitRuntime::Counter8(ctr)) = self.eval_units.get_mut(unit_idx)
                    {
                        let prev_out = ctr.out_current;
                        ctr.count = next_count;
                        ctr.prev_clk = next_prev_clk;
                        ctr.out_current = next_count;
                        for (i, &q_node) in ctr.q_nodes.iter().enumerate() {
                            let pin = PinIndex(u8::try_from(i).unwrap_or(0));
                            let new_bit = next_count.bit(pin);
                            if new_bit != prev_out.bit(pin) {
                                write_node(&mut self.node_states, q_node, new_bit);
                                enqueue_fanout(
                                    &self.fanout,
                                    q_node,
                                    &mut self.next_queue,
                                    &mut self.scheduled_epoch,
                                    self.enqueue_epoch,
                                );
                            }
                        }
                    }
                }
                PendingUnitUpdate::Adder8 {
                    unit_idx,
                    next_sum,
                    next_cout,
                } => {
                    if let Some(EvalUnitRuntime::Adder8(adder)) = self.eval_units.get_mut(unit_idx)
                    {
                        let prev_sum = adder.current_sum;
                        let prev_cout = adder.current_cout;
                        adder.current_sum = next_sum;
                        adder.current_cout = next_cout;
                        for (i, &sum_node) in adder.sum_nodes.iter().enumerate() {
                            let pin = PinIndex(u8::try_from(i).unwrap_or(0));
                            let new_bit = next_sum.bit(pin);
                            if new_bit != prev_sum.bit(pin) {
                                write_node(&mut self.node_states, sum_node, new_bit);
                                enqueue_fanout(
                                    &self.fanout,
                                    sum_node,
                                    &mut self.next_queue,
                                    &mut self.scheduled_epoch,
                                    self.enqueue_epoch,
                                );
                            }
                        }
                        if next_cout != prev_cout {
                            write_node(&mut self.node_states, adder.cout_node, next_cout);
                            enqueue_fanout(
                                &self.fanout,
                                adder.cout_node,
                                &mut self.next_queue,
                                &mut self.scheduled_epoch,
                                self.enqueue_epoch,
                            );
                        }
                    }
                }
            }
        }

        std::mem::swap(&mut self.current_queue, &mut self.next_queue);
        self.current_tick
    }

    /// Advances the simulation by `ticks` using $O(1)$ idle and clock-edge fast-forwarding.
    pub fn advance_ticks(&mut self, ticks: TickCount) -> Tick {
        let mut remaining = ticks.0;
        if remaining == 0 {
            return self.current_tick;
        }

        while remaining > 0 {
            if self.clear_idle_queue() {
                match self.min_ticks_until_clock_edge() {
                    None => {
                        self.current_tick = Tick(self.current_tick.0.saturating_add(remaining));
                        break;
                    }
                    Some(min_edge) => {
                        if min_edge > 1 {
                            let jump = remaining.min(min_edge.saturating_sub(1));
                            for clk in &mut self.clocks {
                                clk.ticks_until_next_edge =
                                    clk.ticks_until_next_edge.saturating_sub(jump);
                            }
                            self.current_tick = Tick(self.current_tick.0.saturating_add(jump));
                            remaining = remaining.saturating_sub(jump);
                            if remaining == 0 {
                                break;
                            }
                        }
                    }
                }
            }
            self.step_single_tick();
            remaining = remaining.saturating_sub(1);
        }

        self.current_tick
    }

    /// Advances until the next `io_clock` edge, bounded by `max_active_ticks` active gate ticks.
    ///
    /// Returns `(outcome, ticks_advanced, current_tick)`.
    pub fn step_clock_edge(
        &mut self,
        max_active_ticks: TickCount,
    ) -> (StepClockOutcome, TickCount, Tick) {
        if self.clocks.is_empty() {
            return (StepClockOutcome::NoClocks, TickCount(0), self.current_tick);
        }

        let mut active_ticks: u64 = 0;
        let mut ticks_advanced: u64 = 0;

        loop {
            let Some(min_edge) = self.min_ticks_until_clock_edge() else {
                return (StepClockOutcome::NoClocks, TickCount(0), self.current_tick);
            };

            if self.clear_idle_queue() {
                if min_edge > 1 {
                    let jump = min_edge.saturating_sub(1);
                    for clk in &mut self.clocks {
                        clk.ticks_until_next_edge = clk.ticks_until_next_edge.saturating_sub(jump);
                    }
                    self.current_tick = Tick(self.current_tick.0.saturating_add(jump));
                    ticks_advanced = ticks_advanced.saturating_add(jump);
                }
                self.step_single_tick();
                ticks_advanced = ticks_advanced.saturating_add(1);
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

    /// Returns the current simulation tick.
    #[must_use]
    pub const fn current_tick(&self) -> Tick {
        self.current_tick
    }

    /// Returns the active dense node count (`NodeCount(0)` when unloaded).
    #[must_use]
    pub const fn node_count(&self) -> NodeCount {
        self.node_count
    }

    /// Returns the active netlist generation, or `None` when unloaded.
    #[must_use]
    pub fn netlist_generation(&self) -> Option<NetlistGeneration> {
        self.active_netlist
            .as_ref()
            .map(ValidatedNetlist::netlist_generation)
    }

    /// Returns the current `LogicLevel` of `node`, or `None` if `node` is out of bounds.
    #[must_use]
    pub fn node_state(&self, node: NodeId) -> Option<LogicLevel> {
        usize::try_from(node.0)
            .ok()
            .and_then(|idx| self.node_states.get(idx).copied())
    }

    /// Copies `min(node_count, dst.len())` node states as `0 | 1` bytes into `dst`,
    /// zero-filling any remaining trailing bytes in `dst`.
    pub fn copy_node_states_to(&self, dst: &mut [u8]) {
        let count = self.node_states.len().min(dst.len());
        if let (Some(src_slice), Some(dst_slice)) =
            (self.node_states.get(..count), dst.get_mut(..count))
        {
            for (src_level, dst_byte) in src_slice.iter().zip(dst_slice.iter_mut()) {
                *dst_byte = src_level.as_u8();
            }
        }
        if let Some(tail) = dst.get_mut(count..) {
            tail.fill(0);
        }
    }

    fn min_ticks_until_clock_edge(&self) -> Option<u64> {
        self.clocks
            .iter()
            .map(|clk| clk.ticks_until_next_edge)
            .min()
    }

    fn clear_idle_queue(&mut self) -> bool {
        if self.current_queue.is_empty() {
            return true;
        }
        let has_pending_work = self.current_queue.iter().any(|&unit_idx| {
            self.eval_units
                .get(unit_idx)
                .is_some_and(|unit| unit.needs_tick_work(&self.node_states))
        });
        if has_pending_work {
            return false;
        }
        self.current_queue.clear();
        advance_epoch(&mut self.scheduled_epoch, &mut self.enqueue_epoch);
        true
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

        let prev_lookup = std::mem::take(&mut self.component_lookup);
        let prev_eval_units = std::mem::take(&mut self.eval_units);
        let prev_buttons = std::mem::take(&mut self.buttons);
        let prev_switches = std::mem::take(&mut self.switches);
        let prev_clocks = std::mem::take(&mut self.clocks);
        let prev_inputs_8 = std::mem::take(&mut self.inputs_8);

        let held_set: HashSet<ComponentId> = if preserve {
            HashSet::new()
        } else {
            held_buttons.iter().copied().collect()
        };

        let node_count_usize = usize::try_from(netlist.node_count().0).unwrap_or(usize::MAX);
        let mut next_node_states = vec![LogicLevel::Low; node_count_usize];
        let mut next_fanout = vec![Vec::new(); node_count_usize];
        let mut next_eval_units = Vec::new();
        let mut next_buttons = Vec::new();
        let mut next_switches = Vec::new();
        let mut next_clocks = Vec::new();
        let mut next_inputs_8 = Vec::new();
        let mut next_lookup = HashMap::with_capacity(netlist.components().len());

        for comp in netlist.components() {
            let comp_id = comp.id();
            let prev_ref = if preserve {
                prev_lookup.get(&comp_id).copied()
            } else {
                None
            };

            match comp.kind() {
                ComponentKind::GateNot { input, output } => {
                    let gate_kind = GateKind::Not { input };
                    let current_output =
                        restore_gate_output(prev_ref, &prev_eval_units, gate_kind.kind_id());
                    write_node(&mut next_node_states, output, current_output);
                    let unit_idx = next_eval_units.len();
                    next_eval_units.push(EvalUnitRuntime::Gate(GateRuntime {
                        kind: gate_kind,
                        out_node: output,
                        current_output,
                    }));
                    push_unique_fanout(&mut next_fanout, input, unit_idx);
                    next_lookup.insert(comp_id, ComponentRuntimeRef::EvalUnit(unit_idx));
                }
                ComponentKind::GateAnd { a, b, output } => {
                    let _ = push_two_input_gate(
                        comp_id,
                        GateKind::And { a, b },
                        a,
                        b,
                        output,
                        prev_ref,
                        &prev_eval_units,
                        &mut next_node_states,
                        &mut next_eval_units,
                        &mut next_fanout,
                        &mut next_lookup,
                    );
                }
                ComponentKind::GateNand { a, b, output } => {
                    let _ = push_two_input_gate(
                        comp_id,
                        GateKind::Nand { a, b },
                        a,
                        b,
                        output,
                        prev_ref,
                        &prev_eval_units,
                        &mut next_node_states,
                        &mut next_eval_units,
                        &mut next_fanout,
                        &mut next_lookup,
                    );
                }
                ComponentKind::GateOr { a, b, output } => {
                    let _ = push_two_input_gate(
                        comp_id,
                        GateKind::Or { a, b },
                        a,
                        b,
                        output,
                        prev_ref,
                        &prev_eval_units,
                        &mut next_node_states,
                        &mut next_eval_units,
                        &mut next_fanout,
                        &mut next_lookup,
                    );
                }
                ComponentKind::GateNor { a, b, output } => {
                    let _ = push_two_input_gate(
                        comp_id,
                        GateKind::Nor { a, b },
                        a,
                        b,
                        output,
                        prev_ref,
                        &prev_eval_units,
                        &mut next_node_states,
                        &mut next_eval_units,
                        &mut next_fanout,
                        &mut next_lookup,
                    );
                }
                ComponentKind::GateXor { a, b, output } => {
                    let _ = push_two_input_gate(
                        comp_id,
                        GateKind::Xor { a, b },
                        a,
                        b,
                        output,
                        prev_ref,
                        &prev_eval_units,
                        &mut next_node_states,
                        &mut next_eval_units,
                        &mut next_fanout,
                        &mut next_lookup,
                    );
                }
                ComponentKind::FfD { d, clk, q, q_bar } => {
                    push_flip_flop(
                        comp_id,
                        FlipFlopKind::D { d },
                        clk,
                        q,
                        q_bar,
                        &[d, clk],
                        prev_ref,
                        &prev_eval_units,
                        &mut next_node_states,
                        &mut next_eval_units,
                        &mut next_fanout,
                        &mut next_lookup,
                    );
                }
                ComponentKind::FfSr {
                    s,
                    clk,
                    r,
                    q,
                    q_bar,
                } => {
                    push_flip_flop(
                        comp_id,
                        FlipFlopKind::Sr { s, r },
                        clk,
                        q,
                        q_bar,
                        &[s, clk, r],
                        prev_ref,
                        &prev_eval_units,
                        &mut next_node_states,
                        &mut next_eval_units,
                        &mut next_fanout,
                        &mut next_lookup,
                    );
                }
                ComponentKind::FfJk {
                    j,
                    clk,
                    k,
                    q,
                    q_bar,
                } => {
                    push_flip_flop(
                        comp_id,
                        FlipFlopKind::Jk { j, k },
                        clk,
                        q,
                        q_bar,
                        &[j, clk, k],
                        prev_ref,
                        &prev_eval_units,
                        &mut next_node_states,
                        &mut next_eval_units,
                        &mut next_fanout,
                        &mut next_lookup,
                    );
                }
                ComponentKind::FfT { t, clk, q, q_bar } => {
                    push_flip_flop(
                        comp_id,
                        FlipFlopKind::T { t },
                        clk,
                        q,
                        q_bar,
                        &[t, clk],
                        prev_ref,
                        &prev_eval_units,
                        &mut next_node_states,
                        &mut next_eval_units,
                        &mut next_fanout,
                        &mut next_lookup,
                    );
                }
                ComponentKind::SeqLatch8 { d, en, q } => {
                    let (stored_value, out_current) = match prev_ref {
                        Some(ComponentRuntimeRef::EvalUnit(old_idx)) => {
                            match prev_eval_units.get(old_idx) {
                                Some(EvalUnitRuntime::Latch8(old)) => {
                                    (old.stored_value, old.out_current)
                                }
                                Some(
                                    EvalUnitRuntime::Gate(_)
                                    | EvalUnitRuntime::FlipFlop(_)
                                    | EvalUnitRuntime::Counter8(_)
                                    | EvalUnitRuntime::Adder8(_),
                                )
                                | None => (ByteValue::ZERO, ByteValue::ZERO),
                            }
                        }
                        Some(
                            ComponentRuntimeRef::Button(_)
                            | ComponentRuntimeRef::Switch(_)
                            | ComponentRuntimeRef::Clock(_)
                            | ComponentRuntimeRef::Input8(_)
                            | ComponentRuntimeRef::Observer,
                        )
                        | None => (ByteValue::ZERO, ByteValue::ZERO),
                    };
                    write_byte(&mut next_node_states, &q, out_current);
                    let unit_idx = next_eval_units.len();
                    next_eval_units.push(EvalUnitRuntime::Latch8(Latch8Runtime {
                        d_nodes: d,
                        en_node: en,
                        q_nodes: q,
                        stored_value,
                        out_current,
                    }));
                    for node in d {
                        push_unique_fanout(&mut next_fanout, node, unit_idx);
                    }
                    push_unique_fanout(&mut next_fanout, en, unit_idx);
                    next_lookup.insert(comp_id, ComponentRuntimeRef::EvalUnit(unit_idx));
                }
                ComponentKind::SeqCounter8 { clk, rst, q } => {
                    let (count, prev_clk, out_current) = match prev_ref {
                        Some(ComponentRuntimeRef::EvalUnit(old_idx)) => {
                            match prev_eval_units.get(old_idx) {
                                Some(EvalUnitRuntime::Counter8(old)) => {
                                    (old.count, old.prev_clk, old.out_current)
                                }
                                Some(
                                    EvalUnitRuntime::Gate(_)
                                    | EvalUnitRuntime::FlipFlop(_)
                                    | EvalUnitRuntime::Latch8(_)
                                    | EvalUnitRuntime::Adder8(_),
                                )
                                | None => (ByteValue::ZERO, LogicLevel::Low, ByteValue::ZERO),
                            }
                        }
                        Some(
                            ComponentRuntimeRef::Button(_)
                            | ComponentRuntimeRef::Switch(_)
                            | ComponentRuntimeRef::Clock(_)
                            | ComponentRuntimeRef::Input8(_)
                            | ComponentRuntimeRef::Observer,
                        )
                        | None => (ByteValue::ZERO, LogicLevel::Low, ByteValue::ZERO),
                    };
                    write_byte(&mut next_node_states, &q, out_current);
                    let unit_idx = next_eval_units.len();
                    next_eval_units.push(EvalUnitRuntime::Counter8(Counter8Runtime {
                        clk_node: clk,
                        rst_node: rst,
                        q_nodes: q,
                        count,
                        prev_clk,
                        out_current,
                    }));
                    push_unique_fanout(&mut next_fanout, clk, unit_idx);
                    push_unique_fanout(&mut next_fanout, rst, unit_idx);
                    next_lookup.insert(comp_id, ComponentRuntimeRef::EvalUnit(unit_idx));
                }
                ComponentKind::ArithAdder8 {
                    a,
                    b,
                    cin,
                    sum,
                    cout,
                } => {
                    let (current_sum, current_cout) = match prev_ref {
                        Some(ComponentRuntimeRef::EvalUnit(old_idx)) => {
                            match prev_eval_units.get(old_idx) {
                                Some(EvalUnitRuntime::Adder8(old)) => {
                                    (old.current_sum, old.current_cout)
                                }
                                Some(
                                    EvalUnitRuntime::Gate(_)
                                    | EvalUnitRuntime::FlipFlop(_)
                                    | EvalUnitRuntime::Latch8(_)
                                    | EvalUnitRuntime::Counter8(_),
                                )
                                | None => (ByteValue::ZERO, LogicLevel::Low),
                            }
                        }
                        Some(
                            ComponentRuntimeRef::Button(_)
                            | ComponentRuntimeRef::Switch(_)
                            | ComponentRuntimeRef::Clock(_)
                            | ComponentRuntimeRef::Input8(_)
                            | ComponentRuntimeRef::Observer,
                        )
                        | None => (ByteValue::ZERO, LogicLevel::Low),
                    };
                    write_byte(&mut next_node_states, &sum, current_sum);
                    write_node(&mut next_node_states, cout, current_cout);
                    let unit_idx = next_eval_units.len();
                    next_eval_units.push(EvalUnitRuntime::Adder8(Adder8Runtime {
                        a_nodes: a,
                        b_nodes: b,
                        cin_node: cin,
                        sum_nodes: sum,
                        cout_node: cout,
                        current_sum,
                        current_cout,
                    }));
                    for node in a {
                        push_unique_fanout(&mut next_fanout, node, unit_idx);
                    }
                    for node in b {
                        push_unique_fanout(&mut next_fanout, node, unit_idx);
                    }
                    push_unique_fanout(&mut next_fanout, cin, unit_idx);
                    next_lookup.insert(comp_id, ComponentRuntimeRef::EvalUnit(unit_idx));
                }
                ComponentKind::IoButton { output } => {
                    let current_output = if preserve {
                        match prev_ref {
                            Some(ComponentRuntimeRef::Button(old_idx)) => prev_buttons
                                .get(old_idx)
                                .map_or(LogicLevel::Low, |old| old.current_output),
                            Some(
                                ComponentRuntimeRef::EvalUnit(_)
                                | ComponentRuntimeRef::Switch(_)
                                | ComponentRuntimeRef::Clock(_)
                                | ComponentRuntimeRef::Input8(_)
                                | ComponentRuntimeRef::Observer,
                            )
                            | None => LogicLevel::Low,
                        }
                    } else if held_set.contains(&comp_id) {
                        LogicLevel::High
                    } else {
                        LogicLevel::Low
                    };
                    write_node(&mut next_node_states, output, current_output);
                    let btn_idx = next_buttons.len();
                    next_buttons.push(ButtonRuntime {
                        out_node: output,
                        current_output,
                    });
                    next_lookup.insert(comp_id, ComponentRuntimeRef::Button(btn_idx));
                }
                ComponentKind::IoSwitch {
                    output,
                    default_state,
                } => {
                    let (current_output, has_been_actuated) = if preserve {
                        match prev_ref {
                            Some(ComponentRuntimeRef::Switch(old_idx)) => {
                                if let Some(old) = prev_switches.get(old_idx) {
                                    let out =
                                        if !old.has_been_actuated && self.current_tick == Tick(0) {
                                            default_state
                                        } else {
                                            old.current_output
                                        };
                                    (out, old.has_been_actuated)
                                } else {
                                    (default_state, false)
                                }
                            }
                            Some(
                                ComponentRuntimeRef::EvalUnit(_)
                                | ComponentRuntimeRef::Button(_)
                                | ComponentRuntimeRef::Clock(_)
                                | ComponentRuntimeRef::Input8(_)
                                | ComponentRuntimeRef::Observer,
                            )
                            | None => (default_state, false),
                        }
                    } else {
                        (default_state, false)
                    };
                    write_node(&mut next_node_states, output, current_output);
                    let sw_idx = next_switches.len();
                    next_switches.push(SwitchRuntime {
                        out_node: output,
                        default_state,
                        current_output,
                        has_been_actuated,
                    });
                    next_lookup.insert(comp_id, ComponentRuntimeRef::Switch(sw_idx));
                }
                ComponentKind::IoClock {
                    output,
                    half_period,
                } => {
                    let (current_output, ticks_until_next_edge) = if preserve {
                        match prev_ref {
                            Some(ComponentRuntimeRef::Clock(old_idx)) => {
                                if let Some(old) = prev_clocks.get(old_idx) {
                                    let remaining = if half_period == old.half_period {
                                        old.ticks_until_next_edge
                                    } else {
                                        old.ticks_until_next_edge.min(half_period.get()).max(1)
                                    };
                                    (old.current_output, remaining)
                                } else {
                                    sync_clock_to_global_tick(self.current_tick, half_period)
                                }
                            }
                            Some(
                                ComponentRuntimeRef::EvalUnit(_)
                                | ComponentRuntimeRef::Button(_)
                                | ComponentRuntimeRef::Switch(_)
                                | ComponentRuntimeRef::Input8(_)
                                | ComponentRuntimeRef::Observer,
                            )
                            | None => sync_clock_to_global_tick(self.current_tick, half_period),
                        }
                    } else {
                        sync_clock_to_global_tick(self.current_tick, half_period)
                    };
                    write_node(&mut next_node_states, output, current_output);
                    let clk_idx = next_clocks.len();
                    next_clocks.push(ClockRuntime {
                        out_node: output,
                        half_period,
                        ticks_until_next_edge,
                        current_output,
                    });
                    next_lookup.insert(comp_id, ComponentRuntimeRef::Clock(clk_idx));
                }
                ComponentKind::IoInput8 {
                    outputs,
                    default_value,
                } => {
                    let (current_value, has_been_actuated) = if preserve {
                        match prev_ref {
                            Some(ComponentRuntimeRef::Input8(old_idx)) => {
                                if let Some(old) = prev_inputs_8.get(old_idx) {
                                    let val = if default_value != old.default_value
                                        || (!old.has_been_actuated && self.current_tick == Tick(0))
                                    {
                                        default_value
                                    } else {
                                        old.current_value
                                    };
                                    (val, old.has_been_actuated)
                                } else {
                                    (default_value, false)
                                }
                            }
                            Some(
                                ComponentRuntimeRef::EvalUnit(_)
                                | ComponentRuntimeRef::Button(_)
                                | ComponentRuntimeRef::Switch(_)
                                | ComponentRuntimeRef::Clock(_)
                                | ComponentRuntimeRef::Observer,
                            )
                            | None => (default_value, false),
                        }
                    } else {
                        (default_value, false)
                    };
                    write_byte(&mut next_node_states, &outputs, current_value);
                    let inp_idx = next_inputs_8.len();
                    next_inputs_8.push(Input8Runtime {
                        out_nodes: outputs,
                        default_value,
                        current_value,
                        has_been_actuated,
                    });
                    next_lookup.insert(comp_id, ComponentRuntimeRef::Input8(inp_idx));
                }
                ComponentKind::IoLed { .. }
                | ComponentKind::Io7Seg { .. }
                | ComponentKind::IoColorLed { .. }
                | ComponentKind::IoScope8 { .. } => {
                    next_lookup.insert(comp_id, ComponentRuntimeRef::Observer);
                }
            }
        }

        self.node_count = netlist.node_count();
        self.node_states = next_node_states;
        self.eval_units = next_eval_units;
        self.buttons = next_buttons;
        self.switches = next_switches;
        self.clocks = next_clocks;
        self.inputs_8 = next_inputs_8;
        self.component_lookup = next_lookup;
        self.fanout = next_fanout;

        self.current_queue.clear();
        self.next_queue.clear();
        self.pending_updates.clear();
        self.scheduled_epoch = vec![0; self.eval_units.len()];
        self.enqueue_epoch = 1;

        for (unit_idx, unit) in self.eval_units.iter().enumerate() {
            if unit.needs_tick_work(&self.node_states) {
                enqueue_unit(
                    &mut self.current_queue,
                    &mut self.scheduled_epoch,
                    self.enqueue_epoch,
                    unit_idx,
                );
            }
        }
    }
}

const fn sync_clock_to_global_tick(
    current_tick: Tick,
    half_period: HalfPeriodTicks,
) -> (LogicLevel, u64) {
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

fn restore_gate_output(
    prev_ref: Option<ComponentRuntimeRef>,
    prev_eval_units: &[EvalUnitRuntime],
    expected_kind_id: ComponentKindId,
) -> LogicLevel {
    match prev_ref {
        Some(ComponentRuntimeRef::EvalUnit(old_idx)) => {
            prev_eval_units.get(old_idx).map_or(LogicLevel::Low, |old| {
                if let EvalUnitRuntime::Gate(gate) = old {
                    if gate.kind.kind_id() == expected_kind_id {
                        gate.current_output
                    } else {
                        LogicLevel::Low
                    }
                } else {
                    LogicLevel::Low
                }
            })
        }
        Some(
            ComponentRuntimeRef::Button(_)
            | ComponentRuntimeRef::Switch(_)
            | ComponentRuntimeRef::Clock(_)
            | ComponentRuntimeRef::Input8(_)
            | ComponentRuntimeRef::Observer,
        )
        | None => LogicLevel::Low,
    }
}

#[allow(clippy::too_many_arguments)]
fn push_two_input_gate(
    comp_id: ComponentId,
    gate_kind: GateKind,
    a: NodeId,
    b: NodeId,
    output: NodeId,
    prev_ref: Option<ComponentRuntimeRef>,
    prev_eval_units: &[EvalUnitRuntime],
    next_node_states: &mut [LogicLevel],
    next_eval_units: &mut Vec<EvalUnitRuntime>,
    next_fanout: &mut [Vec<usize>],
    next_lookup: &mut HashMap<ComponentId, ComponentRuntimeRef>,
) -> usize {
    let current_output = restore_gate_output(prev_ref, prev_eval_units, gate_kind.kind_id());
    write_node(next_node_states, output, current_output);
    let unit_idx = next_eval_units.len();
    next_eval_units.push(EvalUnitRuntime::Gate(GateRuntime {
        kind: gate_kind,
        out_node: output,
        current_output,
    }));
    push_unique_fanout(next_fanout, a, unit_idx);
    push_unique_fanout(next_fanout, b, unit_idx);
    next_lookup.insert(comp_id, ComponentRuntimeRef::EvalUnit(unit_idx));
    unit_idx
}

#[allow(clippy::too_many_arguments)]
fn push_flip_flop(
    comp_id: ComponentId,
    ff_kind: FlipFlopKind,
    clk_node: NodeId,
    q_node: NodeId,
    q_bar_node: NodeId,
    input_nodes: &[NodeId],
    prev_ref: Option<ComponentRuntimeRef>,
    prev_eval_units: &[EvalUnitRuntime],
    next_node_states: &mut [LogicLevel],
    next_eval_units: &mut Vec<EvalUnitRuntime>,
    next_fanout: &mut [Vec<usize>],
    next_lookup: &mut HashMap<ComponentId, ComponentRuntimeRef>,
) {
    let (stored_q, prev_clk, out_q_current, out_q_bar_current) = match prev_ref {
        Some(ComponentRuntimeRef::EvalUnit(old_idx)) => match prev_eval_units.get(old_idx) {
            Some(EvalUnitRuntime::FlipFlop(old)) if old.kind.kind_id() == ff_kind.kind_id() => (
                old.stored_q,
                old.prev_clk,
                old.out_q_current,
                old.out_q_bar_current,
            ),
            Some(
                EvalUnitRuntime::Gate(_)
                | EvalUnitRuntime::FlipFlop(_)
                | EvalUnitRuntime::Latch8(_)
                | EvalUnitRuntime::Counter8(_)
                | EvalUnitRuntime::Adder8(_),
            )
            | None => (
                LogicLevel::Low,
                LogicLevel::Low,
                LogicLevel::Low,
                LogicLevel::Low,
            ),
        },
        Some(
            ComponentRuntimeRef::Button(_)
            | ComponentRuntimeRef::Switch(_)
            | ComponentRuntimeRef::Clock(_)
            | ComponentRuntimeRef::Input8(_)
            | ComponentRuntimeRef::Observer,
        )
        | None => (
            LogicLevel::Low,
            LogicLevel::Low,
            LogicLevel::Low,
            LogicLevel::Low,
        ),
    };
    write_node(next_node_states, q_node, out_q_current);
    write_node(next_node_states, q_bar_node, out_q_bar_current);
    let unit_idx = next_eval_units.len();
    next_eval_units.push(EvalUnitRuntime::FlipFlop(FlipFlopRuntime {
        kind: ff_kind,
        clk_node,
        q_node,
        q_bar_node,
        stored_q,
        prev_clk,
        out_q_current,
        out_q_bar_current,
    }));
    for &node in input_nodes {
        push_unique_fanout(next_fanout, node, unit_idx);
    }
    next_lookup.insert(comp_id, ComponentRuntimeRef::EvalUnit(unit_idx));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::netlist::{RawComponent, RawComponentParams, RawNetlist, RawPinBinding};

    fn single_not_loop_netlist() -> Result<ValidatedNetlist, crate::netlist::NetlistError> {
        ValidatedNetlist::try_from(RawNetlist {
            schema_version: 1,
            netlist_generation: 1,
            node_count: 1,
            components: vec![RawComponent {
                id: 1,
                type_id: "gate_not".to_string(),
                inputs: vec![RawPinBinding {
                    bit_width: 1,
                    nodes: vec![0],
                }],
                outputs: vec![RawPinBinding {
                    bit_width: 1,
                    nodes: vec![0],
                }],
                params: RawComponentParams::default(),
            }],
        })
    }

    #[test]
    fn enqueue_epoch_rollover_at_u64_max_preserves_ring_oscillation() -> Result<(), String> {
        let netlist = single_not_loop_netlist().map_err(|err| err.to_string())?;
        let mut engine = SimEngine::new();
        engine.load_netlist(netlist, LoadMode::ColdReset, &[]);

        // Force epoch right at u64::MAX so the next tick exercises rollover.
        engine.enqueue_epoch = u64::MAX;
        engine.scheduled_epoch.fill(u64::MAX);

        assert_eq!(engine.step_single_tick(), Tick(1));
        assert_eq!(engine.enqueue_epoch, 1);
        assert_eq!(engine.node_state(NodeId(0)), Some(LogicLevel::High));
        assert_eq!(engine.current_queue, vec![0]);

        assert_eq!(engine.step_single_tick(), Tick(2));
        assert_eq!(engine.enqueue_epoch, 2);
        assert_eq!(engine.node_state(NodeId(0)), Some(LogicLevel::Low));
        assert_eq!(engine.current_queue, vec![0]);

        assert_eq!(engine.step_single_tick(), Tick(3));
        assert_eq!(engine.node_state(NodeId(0)), Some(LogicLevel::High));
        Ok(())
    }

    #[test]
    fn current_tick_saturates_cleanly_at_u64_max() -> Result<(), String> {
        let netlist = single_not_loop_netlist().map_err(|err| err.to_string())?;
        let mut engine = SimEngine::new();
        engine.load_netlist(netlist, LoadMode::ColdReset, &[]);

        engine.current_tick = Tick(u64::MAX - 1);
        assert_eq!(engine.step_single_tick(), Tick(u64::MAX));
        assert_eq!(engine.node_state(NodeId(0)), Some(LogicLevel::High));

        // Further ticks saturate at Tick(u64::MAX) without panic while still evaluating logic.
        assert_eq!(engine.step_single_tick(), Tick(u64::MAX));
        assert_eq!(engine.node_state(NodeId(0)), Some(LogicLevel::Low));

        assert_eq!(engine.advance_ticks(TickCount(10)), Tick(u64::MAX));
        assert_eq!(engine.node_state(NodeId(0)), Some(LogicLevel::Low));
        Ok(())
    }

    #[test]
    fn clear_idle_queue_epoch_rollover_at_u64_max_allows_subsequent_poke() -> Result<(), String> {
        let netlist = ValidatedNetlist::try_from(RawNetlist {
            schema_version: 1,
            netlist_generation: 1,
            node_count: 3,
            components: vec![
                RawComponent {
                    id: 1,
                    type_id: "io_switch".to_string(),
                    inputs: vec![],
                    outputs: vec![RawPinBinding {
                        bit_width: 1,
                        nodes: vec![0],
                    }],
                    params: RawComponentParams {
                        default_state: Some(0),
                        ..RawComponentParams::default()
                    },
                },
                RawComponent {
                    id: 2,
                    type_id: "gate_not".to_string(),
                    inputs: vec![RawPinBinding {
                        bit_width: 1,
                        nodes: vec![0],
                    }],
                    outputs: vec![RawPinBinding {
                        bit_width: 1,
                        nodes: vec![1],
                    }],
                    params: RawComponentParams::default(),
                },
                RawComponent {
                    id: 3,
                    type_id: "gate_and".to_string(),
                    inputs: vec![
                        RawPinBinding {
                            bit_width: 1,
                            nodes: vec![1],
                        },
                        RawPinBinding {
                            bit_width: 1,
                            nodes: vec![0],
                        },
                    ],
                    outputs: vec![RawPinBinding {
                        bit_width: 1,
                        nodes: vec![2],
                    }],
                    params: RawComponentParams::default(),
                },
            ],
        })
        .map_err(|err| err.to_string())?;

        let mut engine = SimEngine::new();
        engine.load_netlist(netlist, LoadMode::ColdReset, &[]);

        // Tick(1): gate_not(0)->1 enqueues gate_and(1, 0)->0 as a masked no-op in current_queue.
        assert_eq!(engine.step_single_tick(), Tick(1));
        assert_eq!(engine.node_state(NodeId(1)), Some(LogicLevel::High));
        assert_eq!(engine.node_state(NodeId(2)), Some(LogicLevel::Low));
        assert_eq!(engine.current_queue, vec![1]);

        // Force enqueue_epoch and scheduled_epoch right at u64::MAX before advance_ticks triggers clear_idle_queue().
        engine.enqueue_epoch = u64::MAX;
        engine.scheduled_epoch.fill(u64::MAX);

        assert_eq!(engine.advance_ticks(TickCount(2)), Tick(3));
        assert_eq!(engine.enqueue_epoch, 1);
        assert_eq!(engine.scheduled_epoch, vec![0, 0]);
        assert!(engine.current_queue.is_empty());

        // Subsequent poke must not be deduplicated away by stale u64::MAX scheduled_epoch.
        assert_eq!(
            engine.apply_input_poke(
                ComponentId(1),
                InputKind::SwitchSet,
                InputPayload::Bit(LogicLevel::High)
            ),
            PokeOutcome::Applied
        );
        assert!(engine.current_queue.contains(&1));

        assert_eq!(engine.step_single_tick(), Tick(4));
        assert_eq!(engine.node_state(NodeId(2)), Some(LogicLevel::High));
        assert_eq!(engine.node_state(NodeId(1)), Some(LogicLevel::Low));
        Ok(())
    }

    #[test]
    fn clock_half_period_five_continues_toggling_past_u64_max_saturation() -> Result<(), String> {
        let netlist = ValidatedNetlist::try_from(RawNetlist {
            schema_version: 1,
            netlist_generation: 1,
            node_count: 1,
            components: vec![RawComponent {
                id: 1,
                type_id: "io_clock".to_string(),
                inputs: vec![],
                outputs: vec![RawPinBinding {
                    bit_width: 1,
                    nodes: vec![0],
                }],
                params: RawComponentParams {
                    half_period_ticks: Some(5),
                    ..RawComponentParams::default()
                },
            }],
        })
        .map_err(|err| err.to_string())?;

        let mut engine = SimEngine::new();
        engine.load_netlist(netlist, LoadMode::ColdReset, &[]);
        engine.current_tick = Tick(u64::MAX - 2);

        // First edge advances 5 ticks (saturating tick at u64::MAX) and toggles Low -> High.
        assert_eq!(
            engine.step_clock_edge(TickCount(0)),
            (
                StepClockOutcome::ClockEdgeReached,
                TickCount(5),
                Tick(u64::MAX)
            )
        );
        assert_eq!(engine.node_state(NodeId(0)), Some(LogicLevel::High));

        // Advancing 10 ticks while already at Tick(u64::MAX) toggles twice (High -> Low -> High).
        assert_eq!(engine.advance_ticks(TickCount(10)), Tick(u64::MAX));
        assert_eq!(engine.node_state(NodeId(0)), Some(LogicLevel::High));

        // Next edge toggles High -> Low in 5 ticks while remaining saturated at Tick(u64::MAX).
        assert_eq!(
            engine.step_clock_edge(TickCount(0)),
            (
                StepClockOutcome::ClockEdgeReached,
                TickCount(5),
                Tick(u64::MAX)
            )
        );
        assert_eq!(engine.node_state(NodeId(0)), Some(LogicLevel::Low));
        Ok(())
    }

    #[test]
    fn t5_rs_01_epoch_rollover_and_clear_idle_queue_with_m4_sequential_units() -> Result<(), String>
    {
        // Clock (node 0, half_period=2), Switch rst/en (node 1, 0), Input8 D (nodes 2..9 = 0x5A)
        // ff_d (id 4): d=node2, clk=node0 -> q=10, q_bar=11
        // seq_latch_8 (id 5): d=2..9, en=node1 -> q=12..19
        // seq_counter_8 (id 6): clk=node0, rst=node1 -> q=20..27
        // arith_adder_8 (id 7): a=12..19, b=20..27, cin=node1 -> sum=28..35, cout=36
        let pin = |n: u32| RawPinBinding {
            bit_width: 1,
            nodes: vec![n],
        };
        let pins = |start: u32, count: u32| -> Vec<RawPinBinding> {
            (start..start + count).map(pin).collect()
        };
        let mut latch_in = pins(2, 8);
        latch_in.push(pin(1));
        let mut adder_in = pins(12, 8);
        adder_in.extend(pins(20, 8));
        adder_in.push(pin(1));

        let netlist = ValidatedNetlist::try_from(RawNetlist {
            schema_version: 1,
            netlist_generation: 1,
            node_count: 37,
            components: vec![
                RawComponent {
                    id: 1,
                    type_id: "io_clock".to_string(),
                    inputs: vec![],
                    outputs: vec![pin(0)],
                    params: RawComponentParams {
                        half_period_ticks: Some(2),
                        ..RawComponentParams::default()
                    },
                },
                RawComponent {
                    id: 2,
                    type_id: "io_switch".to_string(),
                    inputs: vec![],
                    outputs: vec![pin(1)],
                    params: RawComponentParams {
                        default_state: Some(0),
                        ..RawComponentParams::default()
                    },
                },
                RawComponent {
                    id: 3,
                    type_id: "io_input_8".to_string(),
                    inputs: vec![],
                    outputs: pins(2, 8),
                    params: RawComponentParams {
                        value: Some(0x5A),
                        ..RawComponentParams::default()
                    },
                },
                RawComponent {
                    id: 4,
                    type_id: "ff_d".to_string(),
                    inputs: vec![pin(2), pin(0)],
                    outputs: vec![pin(10), pin(11)],
                    params: RawComponentParams::default(),
                },
                RawComponent {
                    id: 5,
                    type_id: "seq_latch_8".to_string(),
                    inputs: latch_in,
                    outputs: pins(12, 8),
                    params: RawComponentParams::default(),
                },
                RawComponent {
                    id: 6,
                    type_id: "seq_counter_8".to_string(),
                    inputs: vec![pin(0), pin(1)],
                    outputs: pins(20, 8),
                    params: RawComponentParams::default(),
                },
                RawComponent {
                    id: 7,
                    type_id: "arith_adder_8".to_string(),
                    inputs: adder_in,
                    outputs: pins(28, 9),
                    params: RawComponentParams::default(),
                },
            ],
        })
        .map_err(|err| err.to_string())?;

        let mut engine = SimEngine::new();
        engine.load_netlist(netlist, LoadMode::ColdReset, &[]);

        // Step to Tick(2): clock rises Low -> High, queuing ff_d and seq_counter_8 for Tick(3).
        assert_eq!(
            engine.step_clock_edge(TickCount(10)),
            (StepClockOutcome::ClockEdgeReached, TickCount(2), Tick(2))
        );
        // Step Tick(3): ff_d captures d=0 (0x5A bit0=0), seq_counter_8 increments 0 -> 1.
        assert_eq!(engine.step_single_tick(), Tick(3));
        assert_eq!(engine.node_state(NodeId(20)), Some(LogicLevel::High)); // count=1

        // Force enqueue_epoch and scheduled_epoch right at u64::MAX, and put a masked no-op in current_queue
        // by poking io_switch=0 (same) and testing clear_idle_queue() + step_clock_edge() falling edge recovery.
        engine.enqueue_epoch = u64::MAX;
        engine.scheduled_epoch.fill(u64::MAX);

        // step_clock_edge reaches falling edge at Tick(4) (clock High -> Low, half_period=2)
        assert_eq!(
            engine.step_clock_edge(TickCount(10)),
            (StepClockOutcome::ClockEdgeReached, TickCount(1), Tick(4))
        );
        assert_eq!(engine.node_state(NodeId(0)), Some(LogicLevel::Low));
        assert_eq!(engine.enqueue_epoch, 1);

        // Step Tick(5) so counter/ff settle on falling edge (count stays 1, prev_clk=Low).
        assert_eq!(engine.step_single_tick(), Tick(5));
        assert_eq!(engine.node_state(NodeId(20)), Some(LogicLevel::High));
        assert_eq!(engine.node_state(NodeId(21)), Some(LogicLevel::Low));

        // Force epoch at u64::MAX again right before advance_ticks triggers Tick(6) rising edge,
        // Tick(7) counter update, Tick(8) falling edge + adder settle, and Tick(9) falling-edge prev_clk settle.
        engine.enqueue_epoch = u64::MAX;
        engine.scheduled_epoch.fill(u64::MAX);
        assert_eq!(engine.advance_ticks(TickCount(4)), Tick(9));
        assert_eq!(engine.node_state(NodeId(21)), Some(LogicLevel::High));
        assert_eq!(engine.node_state(NodeId(20)), Some(LogicLevel::Low));
        assert_eq!(engine.node_state(NodeId(29)), Some(LogicLevel::High)); // adder sum = 2

        // Flip input_8 bit 0 (0x5A -> 0x5B) while clk=0: enqueues ff_d as a masked no-op in current_queue.
        assert_eq!(
            engine.apply_input_poke(
                ComponentId(3),
                InputKind::ByteSet,
                InputPayload::Byte(ByteValue(0x5B)),
            ),
            PokeOutcome::Applied
        );
        assert!(!engine.current_queue.is_empty());

        // Force u64::MAX right before clear_idle_queue() rolls epoch over (u64::MAX -> 1) and zeroes scheduled_epoch.
        engine.enqueue_epoch = u64::MAX;
        engine.scheduled_epoch.fill(u64::MAX);
        assert!(engine.clear_idle_queue());
        assert_eq!(engine.enqueue_epoch, 1);
        assert!(engine.current_queue.is_empty());

        // Post-rollover pokes must not be deduplicated away.
        assert_eq!(
            engine.apply_input_poke(
                ComponentId(2),
                InputKind::SwitchSet,
                InputPayload::Bit(LogicLevel::High),
            ),
            PokeOutcome::Applied
        );
        assert_eq!(
            engine.apply_input_poke(
                ComponentId(3),
                InputKind::ByteSet,
                InputPayload::Byte(ByteValue(0x03)),
            ),
            PokeOutcome::Applied
        );
        assert_eq!(engine.step_single_tick(), Tick(10));
        // Latch captured 0x03 (en=1), Counter reset to 0 (rst=1), Adder computes 0x03 + 0 + 1 (cin=1) at Tick(11)
        assert_eq!(engine.node_state(NodeId(20)), Some(LogicLevel::Low));
        assert_eq!(engine.node_state(NodeId(21)), Some(LogicLevel::Low));
        assert_eq!(engine.node_state(NodeId(12)), Some(LogicLevel::High));
        assert_eq!(engine.node_state(NodeId(13)), Some(LogicLevel::High));
        assert_eq!(engine.step_single_tick(), Tick(11));
        // sum = 0x03 + 0x00 + 1 = 0x04 -> bit 2 (node 30) is High
        assert_eq!(engine.node_state(NodeId(28)), Some(LogicLevel::Low));
        assert_eq!(engine.node_state(NodeId(29)), Some(LogicLevel::Low));
        assert_eq!(engine.node_state(NodeId(30)), Some(LogicLevel::High));
        Ok(())
    }

    #[test]
    fn sync_clock_to_global_tick_handles_u64_max_boundaries_without_overflow() -> Result<(), String>
    {
        use std::num::NonZeroU64;

        let hp1 = HalfPeriodTicks(NonZeroU64::MIN);
        let hp5 = HalfPeriodTicks(NonZeroU64::new(5).ok_or("non-zero 5")?);
        let hp_max = HalfPeriodTicks(NonZeroU64::MAX);

        // At Tick(u64::MAX - 3) (even):
        let t_near_max = Tick(u64::MAX - 3);
        assert_eq!(
            sync_clock_to_global_tick(t_near_max, hp1),
            (LogicLevel::Low, 1)
        );
        assert_eq!(
            sync_clock_to_global_tick(t_near_max, hp5),
            (LogicLevel::Low, 3)
        );
        assert_eq!(
            sync_clock_to_global_tick(t_near_max, hp_max),
            (LogicLevel::Low, 3)
        );

        // At Tick(u64::MAX) (odd, exact multiple of 5 and u64::MAX):
        let t_max = Tick(u64::MAX);
        assert_eq!(sync_clock_to_global_tick(t_max, hp1), (LogicLevel::High, 1));
        assert_eq!(sync_clock_to_global_tick(t_max, hp5), (LogicLevel::High, 5));
        assert_eq!(
            sync_clock_to_global_tick(t_max, hp_max),
            (LogicLevel::High, u64::MAX)
        );

        // Verify live PreserveState reload at saturated Tick(u64::MAX) and Tick(u64::MAX - 3).
        let netlist_empty = ValidatedNetlist::try_from(RawNetlist {
            schema_version: 1,
            netlist_generation: 1,
            node_count: 1,
            components: vec![],
        })
        .map_err(|err| err.to_string())?;
        let netlist_clocks = ValidatedNetlist::try_from(RawNetlist {
            schema_version: 1,
            netlist_generation: 2,
            node_count: 3,
            components: vec![
                RawComponent {
                    id: 1,
                    type_id: "io_clock".to_string(),
                    inputs: vec![],
                    outputs: vec![RawPinBinding {
                        bit_width: 1,
                        nodes: vec![0],
                    }],
                    params: RawComponentParams {
                        default_state: None,
                        half_period_ticks: Some(1),
                        value: None,
                    },
                },
                RawComponent {
                    id: 2,
                    type_id: "io_clock".to_string(),
                    inputs: vec![],
                    outputs: vec![RawPinBinding {
                        bit_width: 1,
                        nodes: vec![1],
                    }],
                    params: RawComponentParams {
                        default_state: None,
                        half_period_ticks: Some(5),
                        value: None,
                    },
                },
                RawComponent {
                    id: 3,
                    type_id: "io_clock".to_string(),
                    inputs: vec![],
                    outputs: vec![RawPinBinding {
                        bit_width: 1,
                        nodes: vec![2],
                    }],
                    params: RawComponentParams {
                        default_state: None,
                        half_period_ticks: Some(u64::MAX),
                        value: None,
                    },
                },
            ],
        })
        .map_err(|err| err.to_string())?;

        let mut engine = SimEngine::new();
        engine.load_netlist(netlist_empty.clone(), LoadMode::ColdReset, &[]);
        engine.current_tick = t_near_max;
        engine.load_netlist(netlist_clocks.clone(), LoadMode::PreserveState, &[]);
        assert_eq!(engine.node_state(NodeId(0)), Some(LogicLevel::Low));
        assert_eq!(engine.node_state(NodeId(1)), Some(LogicLevel::Low));
        assert_eq!(engine.node_state(NodeId(2)), Some(LogicLevel::Low));
        assert_eq!(engine.clocks.len(), 3);
        assert_eq!(engine.clocks[0].ticks_until_next_edge, 1);
        assert_eq!(engine.clocks[1].ticks_until_next_edge, 3);
        assert_eq!(engine.clocks[2].ticks_until_next_edge, 3);

        engine.load_netlist(netlist_empty, LoadMode::ColdReset, &[]);
        engine.current_tick = t_max;
        engine.load_netlist(netlist_clocks, LoadMode::PreserveState, &[]);
        assert_eq!(engine.node_state(NodeId(0)), Some(LogicLevel::High));
        assert_eq!(engine.node_state(NodeId(1)), Some(LogicLevel::High));
        assert_eq!(engine.node_state(NodeId(2)), Some(LogicLevel::High));
        assert_eq!(engine.clocks[0].ticks_until_next_edge, 1);
        assert_eq!(engine.clocks[1].ticks_until_next_edge, 5);
        assert_eq!(engine.clocks[2].ticks_until_next_edge, u64::MAX);
        Ok(())
    }
}
