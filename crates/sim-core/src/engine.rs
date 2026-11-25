//! Pure event-driven unit-delay digital logic simulation engine (`REQ-SIM-001`–`011`, `COMP-001`–`010`).

use std::collections::{HashMap, HashSet};

use crate::netlist::ValidatedNetlist;
use crate::types::{
    ComponentId, ComponentKind, ComponentKindId, HalfPeriodTicks, InputKind, LoadMode, LogicLevel,
    NetlistGeneration, NodeCount, NodeId, PokeOutcome, StepClockOutcome, Tick, TickCount,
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
struct LedRuntime {
    in_node: NodeId,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ComponentRuntimeRef {
    Gate(usize),
    Button(usize),
    Switch(usize),
    Clock(usize),
    Led(usize),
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

fn push_fanout(fanout: &mut [Vec<usize>], input_node: NodeId, gate_idx: usize) {
    if let Ok(idx) = usize::try_from(input_node.0) {
        if let Some(list) = fanout.get_mut(idx) {
            list.push(gate_idx);
        }
    }
}

fn enqueue_gate(
    queue: &mut Vec<usize>,
    scheduled_epoch: &mut [u64],
    enqueue_epoch: u64,
    gate_idx: usize,
) {
    if let Some(slot) = scheduled_epoch.get_mut(gate_idx) {
        if *slot != enqueue_epoch {
            *slot = enqueue_epoch;
            queue.push(gate_idx);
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
            for &gate_idx in targets {
                enqueue_gate(queue, scheduled_epoch, enqueue_epoch, gate_idx);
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
/// Every primitive gate has a 1-tick propagation delay (`1 tick = 1 gate delay`).
/// Interactive input pokes take effect immediately at `current_tick` (0 delay) and
/// enqueue downstream fanout gates for `current_tick + 1`.
#[derive(Debug, Clone)]
pub struct SimEngine {
    active_netlist: Option<ValidatedNetlist>,
    node_count: NodeCount,
    node_states: Vec<LogicLevel>,
    gates: Vec<GateRuntime>,
    buttons: Vec<ButtonRuntime>,
    switches: Vec<SwitchRuntime>,
    clocks: Vec<ClockRuntime>,
    leds: Vec<LedRuntime>,
    component_lookup: HashMap<ComponentId, ComponentRuntimeRef>,
    fanout: Vec<Vec<usize>>,
    current_queue: Vec<usize>,
    next_queue: Vec<usize>,
    scheduled_epoch: Vec<u64>,
    enqueue_epoch: u64,
    pending_writes: Vec<(usize, LogicLevel)>,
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
            gates: Vec::new(),
            buttons: Vec::new(),
            switches: Vec::new(),
            clocks: Vec::new(),
            leds: Vec::new(),
            component_lookup: HashMap::new(),
            fanout: Vec::new(),
            current_queue: Vec::new(),
            next_queue: Vec::new(),
            scheduled_epoch: Vec::new(),
            enqueue_epoch: 1,
            pending_writes: Vec::new(),
            current_tick: Tick(0),
        }
    }

    /// Loads a `ValidatedNetlist` using either `LoadMode::ColdReset` or `LoadMode::PreserveState`.
    ///
    /// On `ColdReset`, `current_tick` resets to `Tick(0)`, switches start at `default_state`,
    /// buttons listed in `held_buttons` start `High`, clocks start `Low`, gates start `Low`, and
    /// an initial gate evaluation pass queues gates whose output differs from `Low`.
    ///
    /// On `PreserveState`, `current_tick` is preserved, `held_buttons` is ignored, surviving
    /// components keyed strictly by `(ComponentId, ComponentKindId)` restore their outputs onto
    /// the new netlist nodes before a post-restore gate evaluation pass.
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
    /// `component_id` is unknown, or `(kind, component)` mismatches.
    /// For `InputKind::SwitchSet` on `IoSwitch`, `has_been_actuated` is set unconditionally.
    /// Downstream fanout gates are enqueued into `current_queue` iff `level != prev_output`.
    pub fn apply_input_poke(
        &mut self,
        component_id: ComponentId,
        kind: InputKind,
        level: LogicLevel,
    ) -> PokeOutcome {
        let Some(&runtime_ref) = self.component_lookup.get(&component_id) else {
            return PokeOutcome::Ignored;
        };

        match (kind, runtime_ref) {
            (InputKind::ButtonSet, ComponentRuntimeRef::Button(idx)) => {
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
            (InputKind::SwitchSet, ComponentRuntimeRef::Switch(idx)) => {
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
            (
                InputKind::ButtonSet,
                ComponentRuntimeRef::Gate(_)
                | ComponentRuntimeRef::Switch(_)
                | ComponentRuntimeRef::Clock(_)
                | ComponentRuntimeRef::Led(_),
            )
            | (
                InputKind::SwitchSet,
                ComponentRuntimeRef::Gate(_)
                | ComponentRuntimeRef::Button(_)
                | ComponentRuntimeRef::Clock(_)
                | ComponentRuntimeRef::Led(_),
            ) => PokeOutcome::Ignored,
        }
    }

    /// Executes one deterministic 4-phase simulation tick (`T -> T + 1`) and returns `current_tick()`.
    pub fn step_single_tick(&mut self) -> Tick {
        // Phase 1: Evaluate queued gates against tick T node_states.
        self.pending_writes.clear();
        for &gate_idx in &self.current_queue {
            if let Some(gate) = self.gates.get(gate_idx) {
                let next_level = gate.kind.eval(&self.node_states);
                if next_level != gate.current_output {
                    self.pending_writes.push((gate_idx, next_level));
                }
            }
        }
        self.current_queue.clear();

        // Advance epoch before Phases 3-4 so gates evaluated in Phase 1 (e.g. 1-gate NOT self-loop)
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

        // Phase 4: Commit pending gate writes at T + 1, queuing fanout for T + 2.
        for &(gate_idx, next_level) in &self.pending_writes {
            if let Some(gate) = self.gates.get_mut(gate_idx) {
                gate.current_output = next_level;
                write_node(&mut self.node_states, gate.out_node, next_level);
                enqueue_fanout(
                    &self.fanout,
                    gate.out_node,
                    &mut self.next_queue,
                    &mut self.scheduled_epoch,
                    self.enqueue_epoch,
                );
            }
        }
        self.pending_writes.clear();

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
        let has_pending_change = self.current_queue.iter().any(|&gate_idx| {
            self.gates
                .get(gate_idx)
                .is_some_and(|gate| gate.kind.eval(&self.node_states) != gate.current_output)
        });
        if has_pending_change {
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
        let prev_gates = std::mem::take(&mut self.gates);
        let prev_buttons = std::mem::take(&mut self.buttons);
        let prev_switches = std::mem::take(&mut self.switches);
        let prev_clocks = std::mem::take(&mut self.clocks);
        let _prev_leds = std::mem::take(&mut self.leds);

        let held_set: HashSet<ComponentId> = if preserve {
            HashSet::new()
        } else {
            held_buttons.iter().copied().collect()
        };

        let node_count_usize = usize::try_from(netlist.node_count().0).unwrap_or(usize::MAX);
        let mut next_node_states = vec![LogicLevel::Low; node_count_usize];
        let mut next_fanout = vec![Vec::new(); node_count_usize];
        let mut next_gates = Vec::new();
        let mut next_buttons = Vec::new();
        let mut next_switches = Vec::new();
        let mut next_clocks = Vec::new();
        let mut next_leds = Vec::new();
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
                        restore_gate_output(prev_ref, &prev_gates, gate_kind.kind_id());
                    write_node(&mut next_node_states, output, current_output);
                    let gate_idx = next_gates.len();
                    next_gates.push(GateRuntime {
                        kind: gate_kind,
                        out_node: output,
                        current_output,
                    });
                    push_fanout(&mut next_fanout, input, gate_idx);
                    next_lookup.insert(comp_id, ComponentRuntimeRef::Gate(gate_idx));
                }
                ComponentKind::GateAnd { a, b, output } => {
                    let gate_kind = GateKind::And { a, b };
                    let gate_idx = push_two_input_gate(
                        comp_id,
                        gate_kind,
                        a,
                        b,
                        output,
                        prev_ref,
                        &prev_gates,
                        &mut next_node_states,
                        &mut next_gates,
                        &mut next_fanout,
                        &mut next_lookup,
                    );
                    let _ = gate_idx;
                }
                ComponentKind::GateNand { a, b, output } => {
                    let gate_kind = GateKind::Nand { a, b };
                    let _ = push_two_input_gate(
                        comp_id,
                        gate_kind,
                        a,
                        b,
                        output,
                        prev_ref,
                        &prev_gates,
                        &mut next_node_states,
                        &mut next_gates,
                        &mut next_fanout,
                        &mut next_lookup,
                    );
                }
                ComponentKind::GateOr { a, b, output } => {
                    let gate_kind = GateKind::Or { a, b };
                    let _ = push_two_input_gate(
                        comp_id,
                        gate_kind,
                        a,
                        b,
                        output,
                        prev_ref,
                        &prev_gates,
                        &mut next_node_states,
                        &mut next_gates,
                        &mut next_fanout,
                        &mut next_lookup,
                    );
                }
                ComponentKind::GateNor { a, b, output } => {
                    let gate_kind = GateKind::Nor { a, b };
                    let _ = push_two_input_gate(
                        comp_id,
                        gate_kind,
                        a,
                        b,
                        output,
                        prev_ref,
                        &prev_gates,
                        &mut next_node_states,
                        &mut next_gates,
                        &mut next_fanout,
                        &mut next_lookup,
                    );
                }
                ComponentKind::GateXor { a, b, output } => {
                    let gate_kind = GateKind::Xor { a, b };
                    let _ = push_two_input_gate(
                        comp_id,
                        gate_kind,
                        a,
                        b,
                        output,
                        prev_ref,
                        &prev_gates,
                        &mut next_node_states,
                        &mut next_gates,
                        &mut next_fanout,
                        &mut next_lookup,
                    );
                }
                ComponentKind::IoButton { output } => {
                    let current_output = if preserve {
                        match prev_ref {
                            Some(ComponentRuntimeRef::Button(old_idx)) => prev_buttons
                                .get(old_idx)
                                .map_or(LogicLevel::Low, |old| old.current_output),
                            Some(
                                ComponentRuntimeRef::Gate(_)
                                | ComponentRuntimeRef::Switch(_)
                                | ComponentRuntimeRef::Clock(_)
                                | ComponentRuntimeRef::Led(_),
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
                                ComponentRuntimeRef::Gate(_)
                                | ComponentRuntimeRef::Button(_)
                                | ComponentRuntimeRef::Clock(_)
                                | ComponentRuntimeRef::Led(_),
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
                                    (LogicLevel::Low, half_period.get())
                                }
                            }
                            Some(
                                ComponentRuntimeRef::Gate(_)
                                | ComponentRuntimeRef::Button(_)
                                | ComponentRuntimeRef::Switch(_)
                                | ComponentRuntimeRef::Led(_),
                            )
                            | None => (LogicLevel::Low, half_period.get()),
                        }
                    } else {
                        (LogicLevel::Low, half_period.get())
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
                ComponentKind::IoLed { input } => {
                    let led_idx = next_leds.len();
                    next_leds.push(LedRuntime { in_node: input });
                    next_lookup.insert(comp_id, ComponentRuntimeRef::Led(led_idx));
                }
            }
        }

        self.node_count = netlist.node_count();
        self.node_states = next_node_states;
        self.gates = next_gates;
        self.buttons = next_buttons;
        self.switches = next_switches;
        self.clocks = next_clocks;
        self.leds = next_leds;
        self.component_lookup = next_lookup;
        self.fanout = next_fanout;

        self.current_queue.clear();
        self.next_queue.clear();
        self.pending_writes.clear();
        self.scheduled_epoch = vec![0; self.gates.len()];
        self.enqueue_epoch = 1;

        for (gate_idx, gate) in self.gates.iter().enumerate() {
            if gate.kind.eval(&self.node_states) != gate.current_output {
                enqueue_gate(
                    &mut self.current_queue,
                    &mut self.scheduled_epoch,
                    self.enqueue_epoch,
                    gate_idx,
                );
            }
        }
    }
}

fn restore_gate_output(
    prev_ref: Option<ComponentRuntimeRef>,
    prev_gates: &[GateRuntime],
    expected_kind_id: ComponentKindId,
) -> LogicLevel {
    match prev_ref {
        Some(ComponentRuntimeRef::Gate(old_idx)) => {
            prev_gates.get(old_idx).map_or(LogicLevel::Low, |old| {
                if old.kind.kind_id() == expected_kind_id {
                    old.current_output
                } else {
                    LogicLevel::Low
                }
            })
        }
        Some(
            ComponentRuntimeRef::Button(_)
            | ComponentRuntimeRef::Switch(_)
            | ComponentRuntimeRef::Clock(_)
            | ComponentRuntimeRef::Led(_),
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
    prev_gates: &[GateRuntime],
    next_node_states: &mut [LogicLevel],
    next_gates: &mut Vec<GateRuntime>,
    next_fanout: &mut [Vec<usize>],
    next_lookup: &mut HashMap<ComponentId, ComponentRuntimeRef>,
) -> usize {
    let current_output = restore_gate_output(prev_ref, prev_gates, gate_kind.kind_id());
    write_node(next_node_states, output, current_output);
    let gate_idx = next_gates.len();
    next_gates.push(GateRuntime {
        kind: gate_kind,
        out_node: output,
        current_output,
    });
    push_fanout(next_fanout, a, gate_idx);
    if b != a {
        push_fanout(next_fanout, b, gate_idx);
    }
    next_lookup.insert(comp_id, ComponentRuntimeRef::Gate(gate_idx));
    gate_idx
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
                        half_period_ticks: None,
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
            engine.apply_input_poke(ComponentId(1), InputKind::SwitchSet, LogicLevel::High),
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
                    default_state: None,
                    half_period_ticks: Some(5),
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
}
