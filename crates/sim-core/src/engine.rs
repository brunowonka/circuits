//! Pure event-driven unit-delay digital logic simulation engine (`REQ-SIM-001`–`011`, `COMP-001`–`047`).

use std::collections::{HashMap, HashSet};

use crate::netlist::ValidatedNetlist;
use crate::types::{
    ByteValue, ComponentId, ComponentKind, ComponentKindId, HalfPeriodTicks, InputKind,
    InputPayload, LoadMode, LogicLevel, MemoryAccessError, MemoryOffset, NetlistGeneration,
    NodeCount, NodeId, PinIndex, PokeOutcome, StepClockOutcome, Tick, TickCount, VramDirtyState,
    VramPixelFormat, VramRegionInfo, VramSlot,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum GateKind {
    Not { input: NodeId },
    And { a: NodeId, b: NodeId },
    Nand { a: NodeId, b: NodeId },
    Or { a: NodeId, b: NodeId },
    Nor { a: NodeId, b: NodeId },
    Xor { a: NodeId, b: NodeId },
    And4 { inputs: [NodeId; 4] },
    And8 { inputs: [NodeId; 8] },
    Nor4 { inputs: [NodeId; 4] },
    Nor8 { inputs: [NodeId; 8] },
    Xnor { a: NodeId, b: NodeId },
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
            Self::And4 { .. } => ComponentKindId::GateAnd4,
            Self::And8 { .. } => ComponentKindId::GateAnd8,
            Self::Nor4 { .. } => ComponentKindId::GateNor4,
            Self::Nor8 { .. } => ComponentKindId::GateNor8,
            Self::Xnor { .. } => ComponentKindId::GateXnor,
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
            Self::And4 { inputs } => {
                if inputs
                    .iter()
                    .all(|&n| read_node(node_states, n) == LogicLevel::High)
                {
                    LogicLevel::High
                } else {
                    LogicLevel::Low
                }
            }
            Self::And8 { inputs } => {
                if inputs
                    .iter()
                    .all(|&n| read_node(node_states, n) == LogicLevel::High)
                {
                    LogicLevel::High
                } else {
                    LogicLevel::Low
                }
            }
            Self::Nor4 { inputs } => {
                if inputs
                    .iter()
                    .all(|&n| read_node(node_states, n) == LogicLevel::Low)
                {
                    LogicLevel::High
                } else {
                    LogicLevel::Low
                }
            }
            Self::Nor8 { inputs } => {
                if inputs
                    .iter()
                    .all(|&n| read_node(node_states, n) == LogicLevel::Low)
                {
                    LogicLevel::High
                } else {
                    LogicLevel::Low
                }
            }
            Self::Xnor { a, b } => {
                if read_node(node_states, a) == read_node(node_states, b) {
                    LogicLevel::High
                } else {
                    LogicLevel::Low
                }
            }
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
struct RollLatch8Runtime {
    d_nodes: [NodeId; 8],
    load_node: NodeId,
    dir_node: NodeId,
    cin_node: NodeId,
    thru_c_node: NodeId,
    clk_node: NodeId,
    rst_node: NodeId,
    q_nodes: [NodeId; 8],
    cout_node: NodeId,
    stored_value: ByteValue,
    stored_cout: LogicLevel,
    prev_clk: LogicLevel,
    out_current: ByteValue,
    out_cout_current: LogicLevel,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Mux2To1_1Runtime {
    a: NodeId,
    b: NodeId,
    sel: NodeId,
    out_node: NodeId,
    current_output: LogicLevel,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Mux2To1_4Runtime {
    a: [NodeId; 4],
    b: [NodeId; 4],
    sel: NodeId,
    out_nodes: [NodeId; 4],
    current_output: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Mux2To1_8Runtime {
    a: [NodeId; 8],
    b: [NodeId; 8],
    sel: NodeId,
    out_nodes: [NodeId; 8],
    current_output: ByteValue,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Mux4To1_1Runtime {
    a: NodeId,
    b: NodeId,
    c: NodeId,
    d: NodeId,
    sel0: NodeId,
    sel1: NodeId,
    out_node: NodeId,
    current_output: LogicLevel,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Mux4To1_4Runtime {
    a: [NodeId; 4],
    b: [NodeId; 4],
    c: [NodeId; 4],
    d: [NodeId; 4],
    sel0: NodeId,
    sel1: NodeId,
    out_nodes: [NodeId; 4],
    current_output: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Alu8Runtime {
    a_nodes: [NodeId; 8],
    b_nodes: [NodeId; 8],
    op_nodes: [NodeId; 3],
    out_nodes: [NodeId; 8],
    zero_node: NodeId,
    carry_node: NodeId,
    neg_node: NodeId,
    ovf_node: NodeId,
    current_out: ByteValue,
    current_zero: LogicLevel,
    current_carry: LogicLevel,
    current_neg: LogicLevel,
    current_ovf: LogicLevel,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Dec2To4Runtime {
    sel: [NodeId; 2],
    en: NodeId,
    out: [NodeId; 4],
    out_current: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Dec3To8Runtime {
    sel: [NodeId; 3],
    en: NodeId,
    out: [NodeId; 8],
    out_current: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Mux4To1_8Runtime {
    a: [NodeId; 8],
    b: [NodeId; 8],
    c: [NodeId; 8],
    d: [NodeId; 8],
    sel: [NodeId; 2],
    out: [NodeId; 8],
    out_current: ByteValue,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Mux8To1_1Runtime {
    ins: [NodeId; 8],
    sel: [NodeId; 3],
    out: NodeId,
    out_current: LogicLevel,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct SeqReg8Runtime {
    d: [NodeId; 8],
    we: NodeId,
    clk: NodeId,
    rst: NodeId,
    q: [NodeId; 8],
    stored_value: u8,
    prev_clk: LogicLevel,
    out_current: ByteValue,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct SeqReg4Runtime {
    d: [NodeId; 4],
    we: NodeId,
    clk: NodeId,
    rst: NodeId,
    q: [NodeId; 4],
    stored_value: u8,
    prev_clk: LogicLevel,
    out_current: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct SeqPc8Runtime {
    d: [NodeId; 8],
    load: NodeId,
    inc: NodeId,
    clk: NodeId,
    rst: NodeId,
    q: [NodeId; 8],
    cout: NodeId,
    count: u8,
    prev_clk: LogicLevel,
    out_current: ByteValue,
    cout_current: LogicLevel,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct SeqRegfile4x8Runtime {
    din: [NodeId; 8],
    wa: [NodeId; 2],
    we: NodeId,
    ra: [NodeId; 2],
    rb: [NodeId; 2],
    clk: NodeId,
    rst: NodeId,
    qa: [NodeId; 8],
    qb: [NodeId; 8],
    regs: [u8; 4],
    prev_clk: LogicLevel,
    qa_current: ByteValue,
    qb_current: ByteValue,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct SeqRing4Runtime {
    clk: NodeId,
    halt: NodeId,
    rst: NodeId,
    t: [NodeId; 4],
    step: u8,
    prev_clk: LogicLevel,
    out_current: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct ConstOneRuntime {
    out_node: NodeId,
    current_output: LogicLevel,
}

#[derive(Debug, Clone)]
struct MemRw64kRuntime {
    addr_nodes: [NodeId; 16],
    din_nodes: [NodeId; 8],
    rw_node: NodeId,
    clk_node: NodeId,
    dout_nodes: [NodeId; 8],
    read_only: bool,
    mem: Vec<u8>,
    prev_clk: LogicLevel,
    dout_current: ByteValue,
}

#[derive(Debug, Clone)]
struct AsciiDisplayRuntime {
    d_nodes: [NodeId; 8],
    clk_node: NodeId,
    rst_node: NodeId,
    buf: [u8; 25],
    prev_clk: LogicLevel,
    dirty: VramDirtyState,
}

#[derive(Debug, Clone)]
struct DotMatrix16Runtime {
    a_nodes: [NodeId; 8],
    val_node: NodeId,
    clk_node: NodeId,
    rst_node: NodeId,
    pixels: Vec<u8>,
    prev_clk: LogicLevel,
    dirty: VramDirtyState,
}

#[derive(Debug, Clone)]
enum VramRegionRuntime {
    AsciiDisplay(AsciiDisplayRuntime),
    DotMatrix16(DotMatrix16Runtime),
}

impl VramRegionRuntime {
    fn slice(&self) -> &[u8] {
        match self {
            Self::AsciiDisplay(disp) => &disp.buf,
            Self::DotMatrix16(dm) => &dm.pixels,
        }
    }

    fn take_dirty(&mut self) -> VramDirtyState {
        let dirty_ref = match self {
            Self::AsciiDisplay(disp) => &mut disp.dirty,
            Self::DotMatrix16(dm) => &mut dm.dirty,
        };
        let prev = *dirty_ref;
        *dirty_ref = VramDirtyState::Clean;
        prev
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AsciiAction {
    None,
    Clear,
    Push(u8),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DotMatrixAction {
    None,
    Clear,
    SetPixel { addr: u8, val: u8 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EvalUnitRuntime {
    Gate(GateRuntime),
    FlipFlop(FlipFlopRuntime),
    Latch8(Latch8Runtime),
    Counter8(Counter8Runtime),
    RollLatch8(RollLatch8Runtime),
    Adder8(Adder8Runtime),
    Mux2To1_1(Mux2To1_1Runtime),
    Mux2To1_4(Mux2To1_4Runtime),
    Mux2To1_8(Mux2To1_8Runtime),
    Mux4To1_1(Mux4To1_1Runtime),
    Mux4To1_4(Mux4To1_4Runtime),
    Alu8(Alu8Runtime),
    Dec2To4(Dec2To4Runtime),
    Dec3To8(Dec3To8Runtime),
    Mux4To1_8(Mux4To1_8Runtime),
    Mux8To1_1(Mux8To1_1Runtime),
    SeqReg8(SeqReg8Runtime),
    SeqReg4(SeqReg4Runtime),
    SeqPc8(SeqPc8Runtime),
    SeqRegfile4x8(SeqRegfile4x8Runtime),
    SeqRing4(SeqRing4Runtime),
    ConstOne(ConstOneRuntime),
    MemRw64k { mem_idx: usize },
    AsciiDisplay { vram_idx: usize },
    DotMatrix16 { vram_idx: usize },
}

impl EvalUnitRuntime {
    fn evaluate(
        &self,
        node_states: &[LogicLevel],
        memories: &[MemRw64kRuntime],
        vram_regions: &[VramRegionRuntime],
        unit_idx: usize,
    ) -> Option<PendingUnitUpdate> {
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
            Self::RollLatch8(rl) => {
                let curr_clk = read_node(node_states, rl.clk_node);
                let rst = read_node(node_states, rl.rst_node);
                let (next_val, next_cout) = if rst == LogicLevel::High {
                    (ByteValue::ZERO, LogicLevel::Low)
                } else if rl.prev_clk == LogicLevel::Low && curr_clk == LogicLevel::High {
                    if read_node(node_states, rl.load_node) == LogicLevel::High {
                        (read_byte(&rl.d_nodes, node_states), LogicLevel::Low)
                    } else {
                        let thru_c = read_node(node_states, rl.thru_c_node) == LogicLevel::High;
                        let cin = read_node(node_states, rl.cin_node).as_u8();
                        if read_node(node_states, rl.dir_node) == LogicLevel::Low {
                            let msb = (rl.stored_value.0 >> 7) & 1;
                            let bit_in = if thru_c { cin } else { msb };
                            let rolled = (rl.stored_value.0 << 1) | bit_in;
                            let cout = if msb != 0 {
                                LogicLevel::High
                            } else {
                                LogicLevel::Low
                            };
                            (ByteValue(rolled), cout)
                        } else {
                            let lsb = rl.stored_value.0 & 1;
                            let bit_in = if thru_c { cin } else { lsb };
                            let rolled = (rl.stored_value.0 >> 1) | (bit_in << 7);
                            let cout = if lsb != 0 {
                                LogicLevel::High
                            } else {
                                LogicLevel::Low
                            };
                            (ByteValue(rolled), cout)
                        }
                    }
                } else {
                    (rl.stored_value, rl.stored_cout)
                };
                if next_val != rl.out_current
                    || next_cout != rl.out_cout_current
                    || next_val != rl.stored_value
                    || next_cout != rl.stored_cout
                    || curr_clk != rl.prev_clk
                {
                    Some(PendingUnitUpdate::RollLatch8 {
                        unit_idx,
                        next_val,
                        next_cout,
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
            Self::Mux2To1_1(mux) => {
                let next_output = if read_node(node_states, mux.sel) == LogicLevel::Low {
                    read_node(node_states, mux.a)
                } else {
                    read_node(node_states, mux.b)
                };
                if next_output != mux.current_output {
                    Some(PendingUnitUpdate::Mux2To1_1 {
                        unit_idx,
                        next_output,
                    })
                } else {
                    None
                }
            }
            Self::Mux2To1_4(mux) => {
                let next_output = if read_node(node_states, mux.sel) == LogicLevel::Low {
                    read_nibble(&mux.a, node_states)
                } else {
                    read_nibble(&mux.b, node_states)
                };
                if next_output != mux.current_output {
                    Some(PendingUnitUpdate::Mux2To1_4 {
                        unit_idx,
                        next_output,
                    })
                } else {
                    None
                }
            }
            Self::Mux2To1_8(mux) => {
                let next_output = if read_node(node_states, mux.sel) == LogicLevel::Low {
                    read_byte(&mux.a, node_states)
                } else {
                    read_byte(&mux.b, node_states)
                };
                if next_output != mux.current_output {
                    Some(PendingUnitUpdate::Mux2To1_8 {
                        unit_idx,
                        next_output,
                    })
                } else {
                    None
                }
            }
            Self::Mux4To1_1(mux) => {
                let s = (read_node(node_states, mux.sel1).as_u8() << 1)
                    | read_node(node_states, mux.sel0).as_u8();
                let selected = match s {
                    0 => mux.a,
                    1 => mux.b,
                    2 => mux.c,
                    _ => mux.d,
                };
                let next_output = read_node(node_states, selected);
                if next_output != mux.current_output {
                    Some(PendingUnitUpdate::Mux4To1_1 {
                        unit_idx,
                        next_output,
                    })
                } else {
                    None
                }
            }
            Self::Mux4To1_4(mux) => {
                let s = (read_node(node_states, mux.sel1).as_u8() << 1)
                    | read_node(node_states, mux.sel0).as_u8();
                let selected = match s {
                    0 => &mux.a,
                    1 => &mux.b,
                    2 => &mux.c,
                    _ => &mux.d,
                };
                let next_output = read_nibble(selected, node_states);
                if next_output != mux.current_output {
                    Some(PendingUnitUpdate::Mux4To1_4 {
                        unit_idx,
                        next_output,
                    })
                } else {
                    None
                }
            }
            Self::Alu8(alu) => {
                let a = read_byte(&alu.a_nodes, node_states).0;
                let b = read_byte(&alu.b_nodes, node_states).0;
                let op = read_node(node_states, alu.op_nodes[0]).as_u8()
                    | (read_node(node_states, alu.op_nodes[1]).as_u8() << 1)
                    | (read_node(node_states, alu.op_nodes[2]).as_u8() << 2);

                let (out_u8, carry_flag, ovf_flag) = match op {
                    0 => {
                        let sum = u16::from(a) + u16::from(b);
                        let out = u8::try_from(sum & 0xFF).unwrap_or(0);
                        let carry = sum > 0xFF;
                        let ovf = ((!(a ^ b)) & (a ^ out) & 0x80) != 0;
                        (out, carry, ovf)
                    }
                    1 => {
                        let out = a.wrapping_sub(b);
                        let carry = a < b;
                        let ovf = ((a ^ b) & (a ^ out) & 0x80) != 0;
                        (out, carry, ovf)
                    }
                    2 => (a.rotate_left(1), (a & 0x80) != 0, false),
                    3 => (a.rotate_right(1), (a & 1) != 0, false),
                    4 => (a & b, false, false),
                    5 => (a | b, false, false),
                    6 => (a ^ b, false, false),
                    _ => ((!a).wrapping_add(1), a != 0, a == 0x80),
                };

                let next_out = ByteValue(out_u8);
                let next_zero = if out_u8 == 0 {
                    LogicLevel::High
                } else {
                    LogicLevel::Low
                };
                let next_carry = if carry_flag {
                    LogicLevel::High
                } else {
                    LogicLevel::Low
                };
                let next_neg = if (out_u8 & 0x80) != 0 {
                    LogicLevel::High
                } else {
                    LogicLevel::Low
                };
                let next_ovf = if ovf_flag {
                    LogicLevel::High
                } else {
                    LogicLevel::Low
                };

                if next_out != alu.current_out
                    || next_zero != alu.current_zero
                    || next_carry != alu.current_carry
                    || next_neg != alu.current_neg
                    || next_ovf != alu.current_ovf
                {
                    Some(PendingUnitUpdate::Alu8 {
                        unit_idx,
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
            Self::Dec2To4(dec) => {
                let next_out = if read_node(node_states, dec.en) == LogicLevel::High {
                    let s = read_node(node_states, dec.sel[0]).as_u8()
                        | (read_node(node_states, dec.sel[1]).as_u8() << 1);
                    1_u8 << s
                } else {
                    0
                };
                if next_out != dec.out_current {
                    Some(PendingUnitUpdate::Dec2To4 { unit_idx, next_out })
                } else {
                    None
                }
            }
            Self::Dec3To8(dec) => {
                let next_out = if read_node(node_states, dec.en) == LogicLevel::High {
                    let s = read_node(node_states, dec.sel[0]).as_u8()
                        | (read_node(node_states, dec.sel[1]).as_u8() << 1)
                        | (read_node(node_states, dec.sel[2]).as_u8() << 2);
                    1_u8 << s
                } else {
                    0
                };
                if next_out != dec.out_current {
                    Some(PendingUnitUpdate::Dec3To8 { unit_idx, next_out })
                } else {
                    None
                }
            }
            Self::Mux4To1_8(mux) => {
                let s = (read_node(node_states, mux.sel[1]).as_u8() << 1)
                    | read_node(node_states, mux.sel[0]).as_u8();
                let selected = match s {
                    0 => &mux.a,
                    1 => &mux.b,
                    2 => &mux.c,
                    _ => &mux.d,
                };
                let next_output = read_byte(selected, node_states);
                if next_output != mux.out_current {
                    Some(PendingUnitUpdate::Mux4To1_8 {
                        unit_idx,
                        next_output,
                    })
                } else {
                    None
                }
            }
            Self::Mux8To1_1(mux) => {
                let s = read_node(node_states, mux.sel[0]).as_u8()
                    | (read_node(node_states, mux.sel[1]).as_u8() << 1)
                    | (read_node(node_states, mux.sel[2]).as_u8() << 2);
                let selected = mux.ins.get(usize::from(s)).copied().unwrap_or(mux.ins[0]);
                let next_output = read_node(node_states, selected);
                if next_output != mux.out_current {
                    Some(PendingUnitUpdate::Mux8To1_1 {
                        unit_idx,
                        next_output,
                    })
                } else {
                    None
                }
            }
            Self::SeqReg8(reg) => {
                let curr_clk = read_node(node_states, reg.clk);
                let rst = read_node(node_states, reg.rst);
                let next_val = if rst == LogicLevel::High {
                    0
                } else if reg.prev_clk == LogicLevel::Low && curr_clk == LogicLevel::High {
                    if read_node(node_states, reg.we) == LogicLevel::High {
                        read_byte(&reg.d, node_states).0
                    } else {
                        reg.stored_value
                    }
                } else {
                    reg.stored_value
                };
                if ByteValue(next_val) != reg.out_current
                    || next_val != reg.stored_value
                    || curr_clk != reg.prev_clk
                {
                    Some(PendingUnitUpdate::SeqReg8 {
                        unit_idx,
                        next_val,
                        next_prev_clk: curr_clk,
                    })
                } else {
                    None
                }
            }
            Self::SeqReg4(reg) => {
                let curr_clk = read_node(node_states, reg.clk);
                let rst = read_node(node_states, reg.rst);
                let next_val = if rst == LogicLevel::High {
                    0
                } else if reg.prev_clk == LogicLevel::Low && curr_clk == LogicLevel::High {
                    if read_node(node_states, reg.we) == LogicLevel::High {
                        read_nibble(&reg.d, node_states)
                    } else {
                        reg.stored_value
                    }
                } else {
                    reg.stored_value
                };
                if next_val != reg.out_current
                    || next_val != reg.stored_value
                    || curr_clk != reg.prev_clk
                {
                    Some(PendingUnitUpdate::SeqReg4 {
                        unit_idx,
                        next_val,
                        next_prev_clk: curr_clk,
                    })
                } else {
                    None
                }
            }
            Self::SeqPc8(pc) => {
                let curr_clk = read_node(node_states, pc.clk);
                let rst = read_node(node_states, pc.rst);
                let load = read_node(node_states, pc.load);
                let inc = read_node(node_states, pc.inc);
                let next_count = if rst == LogicLevel::High {
                    0
                } else if pc.prev_clk == LogicLevel::Low && curr_clk == LogicLevel::High {
                    if load == LogicLevel::High {
                        read_byte(&pc.d, node_states).0
                    } else if inc == LogicLevel::High {
                        pc.count.wrapping_add(1)
                    } else {
                        pc.count
                    }
                } else {
                    pc.count
                };
                let next_cout = if rst == LogicLevel::Low
                    && load == LogicLevel::Low
                    && inc == LogicLevel::High
                    && next_count == 0xFF
                {
                    LogicLevel::High
                } else {
                    LogicLevel::Low
                };
                if ByteValue(next_count) != pc.out_current
                    || next_count != pc.count
                    || next_cout != pc.cout_current
                    || curr_clk != pc.prev_clk
                {
                    Some(PendingUnitUpdate::SeqPc8 {
                        unit_idx,
                        next_count,
                        next_cout,
                        next_prev_clk: curr_clk,
                    })
                } else {
                    None
                }
            }
            Self::SeqRegfile4x8(rf) => {
                let curr_clk = read_node(node_states, rf.clk);
                let rst = read_node(node_states, rf.rst);
                let rising = rf.prev_clk == LogicLevel::Low && curr_clk == LogicLevel::High;
                let mut next_regs = rf.regs;
                if rst == LogicLevel::High {
                    next_regs = [0_u8; 4];
                } else if rising && read_node(node_states, rf.we) == LogicLevel::High {
                    let wa = usize::from(
                        read_node(node_states, rf.wa[0]).as_u8()
                            | (read_node(node_states, rf.wa[1]).as_u8() << 1),
                    );
                    if let Some(slot) = next_regs.get_mut(wa) {
                        *slot = read_byte(&rf.din, node_states).0;
                    }
                }
                let ra = usize::from(
                    read_node(node_states, rf.ra[0]).as_u8()
                        | (read_node(node_states, rf.ra[1]).as_u8() << 1),
                );
                let rb = usize::from(
                    read_node(node_states, rf.rb[0]).as_u8()
                        | (read_node(node_states, rf.rb[1]).as_u8() << 1),
                );
                let next_qa = ByteValue(next_regs.get(ra).copied().unwrap_or(0));
                let next_qb = ByteValue(next_regs.get(rb).copied().unwrap_or(0));
                if next_regs != rf.regs
                    || next_qa != rf.qa_current
                    || next_qb != rf.qb_current
                    || curr_clk != rf.prev_clk
                {
                    Some(PendingUnitUpdate::SeqRegfile4x8 {
                        unit_idx,
                        next_regs,
                        next_qa,
                        next_qb,
                        next_prev_clk: curr_clk,
                    })
                } else {
                    None
                }
            }
            Self::SeqRing4(ring) => {
                let curr_clk = read_node(node_states, ring.clk);
                let rst = read_node(node_states, ring.rst);
                let halt = read_node(node_states, ring.halt);
                let next_step = if rst == LogicLevel::High {
                    0
                } else if ring.prev_clk == LogicLevel::Low
                    && curr_clk == LogicLevel::High
                    && halt == LogicLevel::Low
                {
                    (ring.step + 1) & 3
                } else {
                    ring.step
                };
                let next_out = 1_u8 << next_step;
                if next_out != ring.out_current
                    || next_step != ring.step
                    || curr_clk != ring.prev_clk
                {
                    Some(PendingUnitUpdate::SeqRing4 {
                        unit_idx,
                        next_step,
                        next_out,
                        next_prev_clk: curr_clk,
                    })
                } else {
                    None
                }
            }
            Self::ConstOne(c1) => {
                if c1.current_output != LogicLevel::High {
                    Some(PendingUnitUpdate::ConstOne {
                        unit_idx,
                        next_output: LogicLevel::High,
                    })
                } else {
                    None
                }
            }
            Self::MemRw64k { mem_idx } => {
                let mem_rt = memories.get(*mem_idx)?;
                let curr_clk = read_node(node_states, mem_rt.clk_node);
                let addr = read_u16(&mem_rt.addr_nodes, node_states);
                let rising = mem_rt.prev_clk == LogicLevel::Low && curr_clk == LogicLevel::High;
                let write = if rising
                    && !mem_rt.read_only
                    && read_node(node_states, mem_rt.rw_node) == LogicLevel::High
                {
                    Some((addr, read_byte(&mem_rt.din_nodes, node_states).0))
                } else {
                    None
                };
                let next_dout = if let Some((_, written_val)) = write {
                    ByteValue(written_val)
                } else {
                    ByteValue(mem_rt.mem.get(usize::from(addr)).copied().unwrap_or(0))
                };
                if next_dout != mem_rt.dout_current
                    || curr_clk != mem_rt.prev_clk
                    || write.is_some()
                {
                    Some(PendingUnitUpdate::MemRw64k {
                        mem_idx: *mem_idx,
                        next_dout,
                        next_prev_clk: curr_clk,
                        write,
                    })
                } else {
                    None
                }
            }
            Self::AsciiDisplay { vram_idx } => {
                let Some(VramRegionRuntime::AsciiDisplay(disp)) = vram_regions.get(*vram_idx)
                else {
                    return None;
                };
                let curr_clk = read_node(node_states, disp.clk_node);
                let rst = read_node(node_states, disp.rst_node);
                if rst == LogicLevel::High {
                    let needs_clear = disp.buf.iter().any(|&b| b != 0x20);
                    if needs_clear || curr_clk != disp.prev_clk {
                        Some(PendingUnitUpdate::AsciiDisplay {
                            vram_idx: *vram_idx,
                            action: if needs_clear {
                                AsciiAction::Clear
                            } else {
                                AsciiAction::None
                            },
                            next_prev_clk: curr_clk,
                        })
                    } else {
                        None
                    }
                } else if disp.prev_clk == LogicLevel::Low && curr_clk == LogicLevel::High {
                    let byte = read_byte(&disp.d_nodes, node_states).0;
                    let action = match byte {
                        0x00 => AsciiAction::None,
                        0xFF => {
                            if disp.buf.iter().any(|&b| b != 0x20) {
                                AsciiAction::Clear
                            } else {
                                AsciiAction::None
                            }
                        }
                        0x20..=0x7E => AsciiAction::Push(byte),
                        0x01..=0x1F | 0x7F..=0xFE => AsciiAction::Push(b'?'),
                    };
                    Some(PendingUnitUpdate::AsciiDisplay {
                        vram_idx: *vram_idx,
                        action,
                        next_prev_clk: curr_clk,
                    })
                } else if curr_clk != disp.prev_clk {
                    Some(PendingUnitUpdate::AsciiDisplay {
                        vram_idx: *vram_idx,
                        action: AsciiAction::None,
                        next_prev_clk: curr_clk,
                    })
                } else {
                    None
                }
            }
            Self::DotMatrix16 { vram_idx } => {
                let Some(VramRegionRuntime::DotMatrix16(dm)) = vram_regions.get(*vram_idx) else {
                    return None;
                };
                let curr_clk = read_node(node_states, dm.clk_node);
                let rst = read_node(node_states, dm.rst_node);
                if rst == LogicLevel::High {
                    let needs_clear = dm.pixels.iter().any(|&p| p != 0);
                    if needs_clear || curr_clk != dm.prev_clk {
                        Some(PendingUnitUpdate::DotMatrix16 {
                            vram_idx: *vram_idx,
                            action: if needs_clear {
                                DotMatrixAction::Clear
                            } else {
                                DotMatrixAction::None
                            },
                            next_prev_clk: curr_clk,
                        })
                    } else {
                        None
                    }
                } else if dm.prev_clk == LogicLevel::Low && curr_clk == LogicLevel::High {
                    let addr = read_byte(&dm.a_nodes, node_states).0;
                    let val = if read_node(node_states, dm.val_node) == LogicLevel::High {
                        0xFF
                    } else {
                        0x00
                    };
                    Some(PendingUnitUpdate::DotMatrix16 {
                        vram_idx: *vram_idx,
                        action: DotMatrixAction::SetPixel { addr, val },
                        next_prev_clk: curr_clk,
                    })
                } else if curr_clk != dm.prev_clk {
                    Some(PendingUnitUpdate::DotMatrix16 {
                        vram_idx: *vram_idx,
                        action: DotMatrixAction::None,
                        next_prev_clk: curr_clk,
                    })
                } else {
                    None
                }
            }
        }
    }

    fn needs_tick_work(
        &self,
        node_states: &[LogicLevel],
        memories: &[MemRw64kRuntime],
        vram_regions: &[VramRegionRuntime],
    ) -> bool {
        self.evaluate(node_states, memories, vram_regions, 0)
            .is_some()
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
    RollLatch8 {
        unit_idx: usize,
        next_val: ByteValue,
        next_cout: LogicLevel,
        next_prev_clk: LogicLevel,
    },
    Adder8 {
        unit_idx: usize,
        next_sum: ByteValue,
        next_cout: LogicLevel,
    },
    Mux2To1_1 {
        unit_idx: usize,
        next_output: LogicLevel,
    },
    Mux2To1_4 {
        unit_idx: usize,
        next_output: u8,
    },
    Mux2To1_8 {
        unit_idx: usize,
        next_output: ByteValue,
    },
    Mux4To1_1 {
        unit_idx: usize,
        next_output: LogicLevel,
    },
    Mux4To1_4 {
        unit_idx: usize,
        next_output: u8,
    },
    Alu8 {
        unit_idx: usize,
        next_out: ByteValue,
        next_zero: LogicLevel,
        next_carry: LogicLevel,
        next_neg: LogicLevel,
        next_ovf: LogicLevel,
    },
    Dec2To4 {
        unit_idx: usize,
        next_out: u8,
    },
    Dec3To8 {
        unit_idx: usize,
        next_out: u8,
    },
    Mux4To1_8 {
        unit_idx: usize,
        next_output: ByteValue,
    },
    Mux8To1_1 {
        unit_idx: usize,
        next_output: LogicLevel,
    },
    SeqReg8 {
        unit_idx: usize,
        next_val: u8,
        next_prev_clk: LogicLevel,
    },
    SeqReg4 {
        unit_idx: usize,
        next_val: u8,
        next_prev_clk: LogicLevel,
    },
    SeqPc8 {
        unit_idx: usize,
        next_count: u8,
        next_cout: LogicLevel,
        next_prev_clk: LogicLevel,
    },
    SeqRegfile4x8 {
        unit_idx: usize,
        next_regs: [u8; 4],
        next_qa: ByteValue,
        next_qb: ByteValue,
        next_prev_clk: LogicLevel,
    },
    SeqRing4 {
        unit_idx: usize,
        next_step: u8,
        next_out: u8,
        next_prev_clk: LogicLevel,
    },
    ConstOne {
        unit_idx: usize,
        next_output: LogicLevel,
    },
    MemRw64k {
        mem_idx: usize,
        next_dout: ByteValue,
        next_prev_clk: LogicLevel,
        write: Option<(u16, u8)>,
    },
    AsciiDisplay {
        vram_idx: usize,
        action: AsciiAction,
        next_prev_clk: LogicLevel,
    },
    DotMatrix16 {
        vram_idx: usize,
        action: DotMatrixAction,
        next_prev_clk: LogicLevel,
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
    kind_id: ComponentKindId,
    out_nodes: [NodeId; 8],
    default_value: ByteValue,
    current_value: ByteValue,
    has_been_actuated: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ComponentRuntimeRef {
    EvalUnit(usize),
    Memory { unit_idx: usize, mem_idx: usize },
    Vram { unit_idx: usize, vram_idx: usize },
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

fn read_nibble(nodes: &[NodeId; 4], node_states: &[LogicLevel]) -> u8 {
    let mut acc: u8 = 0;
    for (i, &node) in nodes.iter().enumerate() {
        if read_node(node_states, node) == LogicLevel::High {
            acc |= 1_u8 << i;
        }
    }
    acc
}

fn write_nibble(node_states: &mut [LogicLevel], nodes: &[NodeId; 4], nibble: u8) {
    for (i, &node) in nodes.iter().enumerate() {
        let level = if ((nibble >> i) & 1) != 0 {
            LogicLevel::High
        } else {
            LogicLevel::Low
        };
        write_node(node_states, node, level);
    }
}

fn read_u16(nodes: &[NodeId; 16], node_states: &[LogicLevel]) -> u16 {
    let mut acc: u16 = 0;
    for (i, &node) in nodes.iter().enumerate() {
        if read_node(node_states, node) == LogicLevel::High {
            acc |= 1_u16 << i;
        }
    }
    acc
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
    memories: Vec<MemRw64kRuntime>,
    vram_regions: Vec<VramRegionRuntime>,
    vram_infos: Vec<VramRegionInfo>,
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
            memories: Vec::new(),
            vram_regions: Vec::new(),
            vram_infos: Vec::new(),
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
                | ComponentRuntimeRef::Memory { .. }
                | ComponentRuntimeRef::Vram { .. }
                | ComponentRuntimeRef::Switch(_)
                | ComponentRuntimeRef::Clock(_)
                | ComponentRuntimeRef::Input8(_)
                | ComponentRuntimeRef::Observer,
            )
            | (
                InputKind::SwitchSet,
                InputPayload::Bit(_),
                ComponentRuntimeRef::EvalUnit(_)
                | ComponentRuntimeRef::Memory { .. }
                | ComponentRuntimeRef::Vram { .. }
                | ComponentRuntimeRef::Button(_)
                | ComponentRuntimeRef::Clock(_)
                | ComponentRuntimeRef::Input8(_)
                | ComponentRuntimeRef::Observer,
            )
            | (
                InputKind::ByteSet,
                InputPayload::Byte(_),
                ComponentRuntimeRef::EvalUnit(_)
                | ComponentRuntimeRef::Memory { .. }
                | ComponentRuntimeRef::Vram { .. }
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
                if let Some(update) = unit.evaluate(
                    &self.node_states,
                    &self.memories,
                    &self.vram_regions,
                    unit_idx,
                ) {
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
                PendingUnitUpdate::RollLatch8 {
                    unit_idx,
                    next_val,
                    next_cout,
                    next_prev_clk,
                } => {
                    if let Some(EvalUnitRuntime::RollLatch8(rl)) = self.eval_units.get_mut(unit_idx)
                    {
                        let prev_val = rl.out_current;
                        let prev_cout = rl.out_cout_current;
                        rl.stored_value = next_val;
                        rl.stored_cout = next_cout;
                        rl.prev_clk = next_prev_clk;
                        rl.out_current = next_val;
                        rl.out_cout_current = next_cout;
                        for (i, &q_node) in rl.q_nodes.iter().enumerate() {
                            let pin = PinIndex(u8::try_from(i).unwrap_or(0));
                            let new_bit = next_val.bit(pin);
                            if new_bit != prev_val.bit(pin) {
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
                        if next_cout != prev_cout {
                            write_node(&mut self.node_states, rl.cout_node, next_cout);
                            enqueue_fanout(
                                &self.fanout,
                                rl.cout_node,
                                &mut self.next_queue,
                                &mut self.scheduled_epoch,
                                self.enqueue_epoch,
                            );
                        }
                    }
                }
                PendingUnitUpdate::Mux2To1_1 {
                    unit_idx,
                    next_output,
                } => {
                    if let Some(EvalUnitRuntime::Mux2To1_1(mux)) = self.eval_units.get_mut(unit_idx)
                    {
                        mux.current_output = next_output;
                        write_node(&mut self.node_states, mux.out_node, next_output);
                        enqueue_fanout(
                            &self.fanout,
                            mux.out_node,
                            &mut self.next_queue,
                            &mut self.scheduled_epoch,
                            self.enqueue_epoch,
                        );
                    }
                }
                PendingUnitUpdate::Mux2To1_4 {
                    unit_idx,
                    next_output,
                } => {
                    if let Some(EvalUnitRuntime::Mux2To1_4(mux)) = self.eval_units.get_mut(unit_idx)
                    {
                        let prev = mux.current_output;
                        mux.current_output = next_output;
                        let diff = prev ^ next_output;
                        for (i, &out_node) in mux.out_nodes.iter().enumerate() {
                            if ((diff >> i) & 1) != 0 {
                                let lvl = if ((next_output >> i) & 1) != 0 {
                                    LogicLevel::High
                                } else {
                                    LogicLevel::Low
                                };
                                write_node(&mut self.node_states, out_node, lvl);
                                enqueue_fanout(
                                    &self.fanout,
                                    out_node,
                                    &mut self.next_queue,
                                    &mut self.scheduled_epoch,
                                    self.enqueue_epoch,
                                );
                            }
                        }
                    }
                }
                PendingUnitUpdate::Mux2To1_8 {
                    unit_idx,
                    next_output,
                } => {
                    if let Some(EvalUnitRuntime::Mux2To1_8(mux)) = self.eval_units.get_mut(unit_idx)
                    {
                        let prev = mux.current_output;
                        mux.current_output = next_output;
                        for (i, &out_node) in mux.out_nodes.iter().enumerate() {
                            let pin = PinIndex(u8::try_from(i).unwrap_or(0));
                            let new_bit = next_output.bit(pin);
                            if new_bit != prev.bit(pin) {
                                write_node(&mut self.node_states, out_node, new_bit);
                                enqueue_fanout(
                                    &self.fanout,
                                    out_node,
                                    &mut self.next_queue,
                                    &mut self.scheduled_epoch,
                                    self.enqueue_epoch,
                                );
                            }
                        }
                    }
                }
                PendingUnitUpdate::Mux4To1_1 {
                    unit_idx,
                    next_output,
                } => {
                    if let Some(EvalUnitRuntime::Mux4To1_1(mux)) = self.eval_units.get_mut(unit_idx)
                    {
                        mux.current_output = next_output;
                        write_node(&mut self.node_states, mux.out_node, next_output);
                        enqueue_fanout(
                            &self.fanout,
                            mux.out_node,
                            &mut self.next_queue,
                            &mut self.scheduled_epoch,
                            self.enqueue_epoch,
                        );
                    }
                }
                PendingUnitUpdate::Mux4To1_4 {
                    unit_idx,
                    next_output,
                } => {
                    if let Some(EvalUnitRuntime::Mux4To1_4(mux)) = self.eval_units.get_mut(unit_idx)
                    {
                        let prev = mux.current_output;
                        mux.current_output = next_output;
                        let diff = prev ^ next_output;
                        for (i, &out_node) in mux.out_nodes.iter().enumerate() {
                            if ((diff >> i) & 1) != 0 {
                                let lvl = if ((next_output >> i) & 1) != 0 {
                                    LogicLevel::High
                                } else {
                                    LogicLevel::Low
                                };
                                write_node(&mut self.node_states, out_node, lvl);
                                enqueue_fanout(
                                    &self.fanout,
                                    out_node,
                                    &mut self.next_queue,
                                    &mut self.scheduled_epoch,
                                    self.enqueue_epoch,
                                );
                            }
                        }
                    }
                }
                PendingUnitUpdate::Alu8 {
                    unit_idx,
                    next_out,
                    next_zero,
                    next_carry,
                    next_neg,
                    next_ovf,
                } => {
                    if let Some(EvalUnitRuntime::Alu8(alu)) = self.eval_units.get_mut(unit_idx) {
                        let prev_out = alu.current_out;
                        let prev_zero = alu.current_zero;
                        let prev_carry = alu.current_carry;
                        let prev_neg = alu.current_neg;
                        let prev_ovf = alu.current_ovf;
                        alu.current_out = next_out;
                        alu.current_zero = next_zero;
                        alu.current_carry = next_carry;
                        alu.current_neg = next_neg;
                        alu.current_ovf = next_ovf;

                        for (i, &out_node) in alu.out_nodes.iter().enumerate() {
                            let pin = PinIndex(u8::try_from(i).unwrap_or(0));
                            let new_bit = next_out.bit(pin);
                            if new_bit != prev_out.bit(pin) {
                                write_node(&mut self.node_states, out_node, new_bit);
                                enqueue_fanout(
                                    &self.fanout,
                                    out_node,
                                    &mut self.next_queue,
                                    &mut self.scheduled_epoch,
                                    self.enqueue_epoch,
                                );
                            }
                        }
                        for (flag_node, next_lvl, prev_lvl) in [
                            (alu.zero_node, next_zero, prev_zero),
                            (alu.carry_node, next_carry, prev_carry),
                            (alu.neg_node, next_neg, prev_neg),
                            (alu.ovf_node, next_ovf, prev_ovf),
                        ] {
                            if next_lvl != prev_lvl {
                                write_node(&mut self.node_states, flag_node, next_lvl);
                                enqueue_fanout(
                                    &self.fanout,
                                    flag_node,
                                    &mut self.next_queue,
                                    &mut self.scheduled_epoch,
                                    self.enqueue_epoch,
                                );
                            }
                        }
                    }
                }
                PendingUnitUpdate::Dec2To4 { unit_idx, next_out } => {
                    if let Some(EvalUnitRuntime::Dec2To4(dec)) = self.eval_units.get_mut(unit_idx) {
                        let prev = dec.out_current;
                        dec.out_current = next_out;
                        let diff = prev ^ next_out;
                        for (i, &out_node) in dec.out.iter().enumerate() {
                            if ((diff >> i) & 1) != 0 {
                                let lvl = if ((next_out >> i) & 1) != 0 {
                                    LogicLevel::High
                                } else {
                                    LogicLevel::Low
                                };
                                write_node(&mut self.node_states, out_node, lvl);
                                enqueue_fanout(
                                    &self.fanout,
                                    out_node,
                                    &mut self.next_queue,
                                    &mut self.scheduled_epoch,
                                    self.enqueue_epoch,
                                );
                            }
                        }
                    }
                }
                PendingUnitUpdate::Dec3To8 { unit_idx, next_out } => {
                    if let Some(EvalUnitRuntime::Dec3To8(dec)) = self.eval_units.get_mut(unit_idx) {
                        let prev = dec.out_current;
                        dec.out_current = next_out;
                        let diff = prev ^ next_out;
                        for (i, &out_node) in dec.out.iter().enumerate() {
                            if ((diff >> i) & 1) != 0 {
                                let lvl = if ((next_out >> i) & 1) != 0 {
                                    LogicLevel::High
                                } else {
                                    LogicLevel::Low
                                };
                                write_node(&mut self.node_states, out_node, lvl);
                                enqueue_fanout(
                                    &self.fanout,
                                    out_node,
                                    &mut self.next_queue,
                                    &mut self.scheduled_epoch,
                                    self.enqueue_epoch,
                                );
                            }
                        }
                    }
                }
                PendingUnitUpdate::Mux4To1_8 {
                    unit_idx,
                    next_output,
                } => {
                    if let Some(EvalUnitRuntime::Mux4To1_8(mux)) = self.eval_units.get_mut(unit_idx)
                    {
                        let prev = mux.out_current;
                        mux.out_current = next_output;
                        for (i, &out_node) in mux.out.iter().enumerate() {
                            let pin = PinIndex(u8::try_from(i).unwrap_or(0));
                            let new_bit = next_output.bit(pin);
                            if new_bit != prev.bit(pin) {
                                write_node(&mut self.node_states, out_node, new_bit);
                                enqueue_fanout(
                                    &self.fanout,
                                    out_node,
                                    &mut self.next_queue,
                                    &mut self.scheduled_epoch,
                                    self.enqueue_epoch,
                                );
                            }
                        }
                    }
                }
                PendingUnitUpdate::Mux8To1_1 {
                    unit_idx,
                    next_output,
                } => {
                    if let Some(EvalUnitRuntime::Mux8To1_1(mux)) = self.eval_units.get_mut(unit_idx)
                    {
                        mux.out_current = next_output;
                        write_node(&mut self.node_states, mux.out, next_output);
                        enqueue_fanout(
                            &self.fanout,
                            mux.out,
                            &mut self.next_queue,
                            &mut self.scheduled_epoch,
                            self.enqueue_epoch,
                        );
                    }
                }
                PendingUnitUpdate::SeqReg8 {
                    unit_idx,
                    next_val,
                    next_prev_clk,
                } => {
                    if let Some(EvalUnitRuntime::SeqReg8(reg)) = self.eval_units.get_mut(unit_idx) {
                        let prev_out = reg.out_current;
                        let next_out = ByteValue(next_val);
                        reg.stored_value = next_val;
                        reg.prev_clk = next_prev_clk;
                        reg.out_current = next_out;
                        for (i, &q_node) in reg.q.iter().enumerate() {
                            let pin = PinIndex(u8::try_from(i).unwrap_or(0));
                            let new_bit = next_out.bit(pin);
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
                PendingUnitUpdate::SeqReg4 {
                    unit_idx,
                    next_val,
                    next_prev_clk,
                } => {
                    if let Some(EvalUnitRuntime::SeqReg4(reg)) = self.eval_units.get_mut(unit_idx) {
                        let prev_out = reg.out_current;
                        reg.stored_value = next_val;
                        reg.prev_clk = next_prev_clk;
                        reg.out_current = next_val;
                        let diff = prev_out ^ next_val;
                        for (i, &q_node) in reg.q.iter().enumerate() {
                            if ((diff >> i) & 1) != 0 {
                                let lvl = if ((next_val >> i) & 1) != 0 {
                                    LogicLevel::High
                                } else {
                                    LogicLevel::Low
                                };
                                write_node(&mut self.node_states, q_node, lvl);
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
                PendingUnitUpdate::SeqPc8 {
                    unit_idx,
                    next_count,
                    next_cout,
                    next_prev_clk,
                } => {
                    if let Some(EvalUnitRuntime::SeqPc8(pc)) = self.eval_units.get_mut(unit_idx) {
                        let prev_out = pc.out_current;
                        let prev_cout = pc.cout_current;
                        let next_out = ByteValue(next_count);
                        pc.count = next_count;
                        pc.prev_clk = next_prev_clk;
                        pc.out_current = next_out;
                        pc.cout_current = next_cout;
                        for (i, &q_node) in pc.q.iter().enumerate() {
                            let pin = PinIndex(u8::try_from(i).unwrap_or(0));
                            let new_bit = next_out.bit(pin);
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
                        if next_cout != prev_cout {
                            write_node(&mut self.node_states, pc.cout, next_cout);
                            enqueue_fanout(
                                &self.fanout,
                                pc.cout,
                                &mut self.next_queue,
                                &mut self.scheduled_epoch,
                                self.enqueue_epoch,
                            );
                        }
                    }
                }
                PendingUnitUpdate::SeqRegfile4x8 {
                    unit_idx,
                    next_regs,
                    next_qa,
                    next_qb,
                    next_prev_clk,
                } => {
                    if let Some(EvalUnitRuntime::SeqRegfile4x8(rf)) =
                        self.eval_units.get_mut(unit_idx)
                    {
                        let prev_qa = rf.qa_current;
                        let prev_qb = rf.qb_current;
                        rf.regs = next_regs;
                        rf.prev_clk = next_prev_clk;
                        rf.qa_current = next_qa;
                        rf.qb_current = next_qb;
                        for (i, &qa_node) in rf.qa.iter().enumerate() {
                            let pin = PinIndex(u8::try_from(i).unwrap_or(0));
                            let new_bit = next_qa.bit(pin);
                            if new_bit != prev_qa.bit(pin) {
                                write_node(&mut self.node_states, qa_node, new_bit);
                                enqueue_fanout(
                                    &self.fanout,
                                    qa_node,
                                    &mut self.next_queue,
                                    &mut self.scheduled_epoch,
                                    self.enqueue_epoch,
                                );
                            }
                        }
                        for (i, &qb_node) in rf.qb.iter().enumerate() {
                            let pin = PinIndex(u8::try_from(i).unwrap_or(0));
                            let new_bit = next_qb.bit(pin);
                            if new_bit != prev_qb.bit(pin) {
                                write_node(&mut self.node_states, qb_node, new_bit);
                                enqueue_fanout(
                                    &self.fanout,
                                    qb_node,
                                    &mut self.next_queue,
                                    &mut self.scheduled_epoch,
                                    self.enqueue_epoch,
                                );
                            }
                        }
                    }
                }
                PendingUnitUpdate::SeqRing4 {
                    unit_idx,
                    next_step,
                    next_out,
                    next_prev_clk,
                } => {
                    if let Some(EvalUnitRuntime::SeqRing4(ring)) = self.eval_units.get_mut(unit_idx)
                    {
                        let prev_out = ring.out_current;
                        ring.step = next_step;
                        ring.prev_clk = next_prev_clk;
                        ring.out_current = next_out;
                        let diff = prev_out ^ next_out;
                        for (i, &t_node) in ring.t.iter().enumerate() {
                            if ((diff >> i) & 1) != 0 {
                                let lvl = if ((next_out >> i) & 1) != 0 {
                                    LogicLevel::High
                                } else {
                                    LogicLevel::Low
                                };
                                write_node(&mut self.node_states, t_node, lvl);
                                enqueue_fanout(
                                    &self.fanout,
                                    t_node,
                                    &mut self.next_queue,
                                    &mut self.scheduled_epoch,
                                    self.enqueue_epoch,
                                );
                            }
                        }
                    }
                }
                PendingUnitUpdate::ConstOne {
                    unit_idx,
                    next_output,
                } => {
                    if let Some(EvalUnitRuntime::ConstOne(c1)) = self.eval_units.get_mut(unit_idx) {
                        c1.current_output = next_output;
                        write_node(&mut self.node_states, c1.out_node, next_output);
                        enqueue_fanout(
                            &self.fanout,
                            c1.out_node,
                            &mut self.next_queue,
                            &mut self.scheduled_epoch,
                            self.enqueue_epoch,
                        );
                    }
                }
                PendingUnitUpdate::MemRw64k {
                    mem_idx,
                    next_dout,
                    next_prev_clk,
                    write,
                } => {
                    if let Some(mem_rt) = self.memories.get_mut(mem_idx) {
                        let prev_dout = mem_rt.dout_current;
                        mem_rt.prev_clk = next_prev_clk;
                        if let Some((addr, val)) = write {
                            if let Some(slot) = mem_rt.mem.get_mut(usize::from(addr)) {
                                *slot = val;
                            }
                        }
                        mem_rt.dout_current = next_dout;
                        for (i, &dout_node) in mem_rt.dout_nodes.iter().enumerate() {
                            let pin = PinIndex(u8::try_from(i).unwrap_or(0));
                            let new_bit = next_dout.bit(pin);
                            if new_bit != prev_dout.bit(pin) {
                                write_node(&mut self.node_states, dout_node, new_bit);
                                enqueue_fanout(
                                    &self.fanout,
                                    dout_node,
                                    &mut self.next_queue,
                                    &mut self.scheduled_epoch,
                                    self.enqueue_epoch,
                                );
                            }
                        }
                    }
                }
                PendingUnitUpdate::AsciiDisplay {
                    vram_idx,
                    action,
                    next_prev_clk,
                } => {
                    if let Some(VramRegionRuntime::AsciiDisplay(disp)) =
                        self.vram_regions.get_mut(vram_idx)
                    {
                        disp.prev_clk = next_prev_clk;
                        match action {
                            AsciiAction::None => {}
                            AsciiAction::Clear => {
                                if disp.buf.iter().any(|&b| b != 0x20) {
                                    disp.buf.fill(0x20);
                                    disp.dirty = VramDirtyState::Dirty;
                                }
                            }
                            AsciiAction::Push(ch) => {
                                let old_buf = disp.buf;
                                disp.buf.copy_within(1..25, 0);
                                disp.buf[24] = ch;
                                if disp.buf != old_buf {
                                    disp.dirty = VramDirtyState::Dirty;
                                }
                            }
                        }
                    }
                }
                PendingUnitUpdate::DotMatrix16 {
                    vram_idx,
                    action,
                    next_prev_clk,
                } => {
                    if let Some(VramRegionRuntime::DotMatrix16(dm)) =
                        self.vram_regions.get_mut(vram_idx)
                    {
                        dm.prev_clk = next_prev_clk;
                        match action {
                            DotMatrixAction::None => {}
                            DotMatrixAction::Clear => {
                                if dm.pixels.iter().any(|&p| p != 0) {
                                    dm.pixels.fill(0);
                                    dm.dirty = VramDirtyState::Dirty;
                                }
                            }
                            DotMatrixAction::SetPixel { addr, val } => {
                                if let Some(px) = dm.pixels.get_mut(usize::from(addr)) {
                                    if *px != val {
                                        *px = val;
                                        dm.dirty = VramDirtyState::Dirty;
                                    }
                                }
                            }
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

    /// Returns all active VRAM region descriptors in netlist component order.
    #[must_use]
    pub fn vram_regions(&self) -> &[VramRegionInfo] {
        &self.vram_infos
    }

    /// Returns the number of active VRAM-backed peripherals.
    #[must_use]
    pub fn vram_region_count(&self) -> u32 {
        u32::try_from(self.vram_infos.len()).unwrap_or(u32::MAX)
    }

    /// Returns the immutable descriptor for `slot`, or `None` if out of bounds.
    #[must_use]
    pub fn vram_region_info(&self, slot: VramSlot) -> Option<VramRegionInfo> {
        usize::try_from(slot.0)
            .ok()
            .and_then(|idx| self.vram_infos.get(idx).copied())
    }

    /// Reads and clears the dirty flag for VRAM `slot` (`VramDirtyState::Clean` if out of bounds).
    pub fn take_vram_dirty(&mut self, slot: VramSlot) -> VramDirtyState {
        let Ok(idx) = usize::try_from(slot.0) else {
            return VramDirtyState::Clean;
        };
        self.vram_regions
            .get_mut(idx)
            .map_or(VramDirtyState::Clean, VramRegionRuntime::take_dirty)
    }

    /// Returns the current framebuffer byte slice for VRAM `slot`, or `None` if out of bounds.
    #[must_use]
    pub fn vram_slice(&self, slot: VramSlot) -> Option<&[u8]> {
        usize::try_from(slot.0)
            .ok()
            .and_then(|idx| self.vram_regions.get(idx))
            .map(VramRegionRuntime::slice)
    }

    /// Copies the current framebuffer bytes for VRAM `slot` into `dst`, returning the byte count copied.
    pub fn copy_vram_slice_to(&self, slot: VramSlot, dst: &mut [u8]) -> Option<usize> {
        let src = self.vram_slice(slot)?;
        let count = src.len().min(dst.len());
        if let (Some(src_slice), Some(dst_slice)) = (src.get(..count), dst.get_mut(..count)) {
            dst_slice.copy_from_slice(src_slice);
        }
        Some(count)
    }

    /// Copies a slice from a `mem_rw_64k` component's live 64 KiB array into `out` (`COMP-035`).
    pub fn copy_memory_slice(
        &self,
        component_id: ComponentId,
        offset: MemoryOffset,
        out: &mut [u8],
    ) -> Result<(), MemoryAccessError> {
        let Some(&runtime_ref) = self.component_lookup.get(&component_id) else {
            return Err(MemoryAccessError::ComponentNotFound { component_id });
        };
        let ComponentRuntimeRef::Memory { mem_idx, .. } = runtime_ref else {
            return Err(MemoryAccessError::NotAMemoryComponent { component_id });
        };
        if out.is_empty() {
            return Err(MemoryAccessError::EmptySlice);
        }
        let start = usize::from(offset.0);
        let Some(end) = start.checked_add(out.len()) else {
            return Err(MemoryAccessError::OutOfBounds {
                offset,
                length: out.len(),
            });
        };
        if end > 65_536 {
            return Err(MemoryAccessError::OutOfBounds {
                offset,
                length: out.len(),
            });
        }
        let Some(src) = self
            .memories
            .get(mem_idx)
            .and_then(|m| m.mem.get(start..end))
        else {
            return Err(MemoryAccessError::OutOfBounds {
                offset,
                length: out.len(),
            });
        };
        out.copy_from_slice(src);
        Ok(())
    }

    /// Overwrites a slice in a `mem_rw_64k` component's live 64 KiB array (`COMP-035`).
    ///
    /// Writes succeed regardless of `read_only` (for unlocked Modal D edits) and do not mutate
    /// `current_tick`, `dout_current`, or `node_states`.
    pub fn write_memory_slice(
        &mut self,
        component_id: ComponentId,
        offset: MemoryOffset,
        data: &[u8],
    ) -> Result<(), MemoryAccessError> {
        let Some(&runtime_ref) = self.component_lookup.get(&component_id) else {
            return Err(MemoryAccessError::ComponentNotFound { component_id });
        };
        let ComponentRuntimeRef::Memory { unit_idx, mem_idx } = runtime_ref else {
            return Err(MemoryAccessError::NotAMemoryComponent { component_id });
        };
        if data.is_empty() {
            return Err(MemoryAccessError::EmptySlice);
        }
        let start = usize::from(offset.0);
        let Some(end) = start.checked_add(data.len()) else {
            return Err(MemoryAccessError::OutOfBounds {
                offset,
                length: data.len(),
            });
        };
        if end > 65_536 {
            return Err(MemoryAccessError::OutOfBounds {
                offset,
                length: data.len(),
            });
        }
        let Some(dst) = self
            .memories
            .get_mut(mem_idx)
            .and_then(|m| m.mem.get_mut(start..end))
        else {
            return Err(MemoryAccessError::OutOfBounds {
                offset,
                length: data.len(),
            });
        };
        dst.copy_from_slice(data);
        if let Some(unit) = self.eval_units.get(unit_idx) {
            if unit.needs_tick_work(&self.node_states, &self.memories, &self.vram_regions) {
                enqueue_unit(
                    &mut self.current_queue,
                    &mut self.scheduled_epoch,
                    self.enqueue_epoch,
                    unit_idx,
                );
            }
        }
        Ok(())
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
            self.eval_units.get(unit_idx).is_some_and(|unit| {
                unit.needs_tick_work(&self.node_states, &self.memories, &self.vram_regions)
            })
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
        let mut prev_memories: Vec<Option<MemRw64kRuntime>> = std::mem::take(&mut self.memories)
            .into_iter()
            .map(Some)
            .collect();
        let mut prev_vram_regions: Vec<Option<VramRegionRuntime>> =
            std::mem::take(&mut self.vram_regions)
                .into_iter()
                .map(Some)
                .collect();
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
        let mut next_memories = Vec::new();
        let mut next_vram_regions = Vec::new();
        let mut next_vram_infos = Vec::new();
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
                    let gate_kind = GateKind::Not { input: *input };
                    let current_output =
                        restore_gate_output(prev_ref, &prev_eval_units, gate_kind.kind_id());
                    write_node(&mut next_node_states, *output, current_output);
                    let unit_idx = next_eval_units.len();
                    next_eval_units.push(EvalUnitRuntime::Gate(GateRuntime {
                        kind: gate_kind,
                        out_node: *output,
                        current_output,
                    }));
                    push_unique_fanout(&mut next_fanout, *input, unit_idx);
                    next_lookup.insert(comp_id, ComponentRuntimeRef::EvalUnit(unit_idx));
                }
                ComponentKind::GateAnd { a, b, output } => {
                    let _ = push_two_input_gate(
                        comp_id,
                        GateKind::And { a: *a, b: *b },
                        *a,
                        *b,
                        *output,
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
                        GateKind::Nand { a: *a, b: *b },
                        *a,
                        *b,
                        *output,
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
                        GateKind::Or { a: *a, b: *b },
                        *a,
                        *b,
                        *output,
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
                        GateKind::Nor { a: *a, b: *b },
                        *a,
                        *b,
                        *output,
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
                        GateKind::Xor { a: *a, b: *b },
                        *a,
                        *b,
                        *output,
                        prev_ref,
                        &prev_eval_units,
                        &mut next_node_states,
                        &mut next_eval_units,
                        &mut next_fanout,
                        &mut next_lookup,
                    );
                }
                ComponentKind::GateAnd4 { inputs, output } => {
                    push_multi_input_gate(
                        comp_id,
                        GateKind::And4 { inputs: *inputs },
                        inputs,
                        *output,
                        prev_ref,
                        &prev_eval_units,
                        &mut next_node_states,
                        &mut next_eval_units,
                        &mut next_fanout,
                        &mut next_lookup,
                    );
                }
                ComponentKind::GateAnd8 { inputs, output } => {
                    push_multi_input_gate(
                        comp_id,
                        GateKind::And8 { inputs: *inputs },
                        inputs,
                        *output,
                        prev_ref,
                        &prev_eval_units,
                        &mut next_node_states,
                        &mut next_eval_units,
                        &mut next_fanout,
                        &mut next_lookup,
                    );
                }
                ComponentKind::GateNor4 { inputs, output } => {
                    push_multi_input_gate(
                        comp_id,
                        GateKind::Nor4 { inputs: *inputs },
                        inputs,
                        *output,
                        prev_ref,
                        &prev_eval_units,
                        &mut next_node_states,
                        &mut next_eval_units,
                        &mut next_fanout,
                        &mut next_lookup,
                    );
                }
                ComponentKind::GateNor8 { inputs, output } => {
                    push_multi_input_gate(
                        comp_id,
                        GateKind::Nor8 { inputs: *inputs },
                        inputs,
                        *output,
                        prev_ref,
                        &prev_eval_units,
                        &mut next_node_states,
                        &mut next_eval_units,
                        &mut next_fanout,
                        &mut next_lookup,
                    );
                }
                ComponentKind::GateXnor { a, b, output } => {
                    let _ = push_two_input_gate(
                        comp_id,
                        GateKind::Xnor { a: *a, b: *b },
                        *a,
                        *b,
                        *output,
                        prev_ref,
                        &prev_eval_units,
                        &mut next_node_states,
                        &mut next_eval_units,
                        &mut next_fanout,
                        &mut next_lookup,
                    );
                }
                ComponentKind::Mux2To1_1 { a, b, sel, output } => {
                    let current_output = match prev_ref {
                        Some(ComponentRuntimeRef::EvalUnit(old_idx)) => {
                            match prev_eval_units.get(old_idx) {
                                Some(EvalUnitRuntime::Mux2To1_1(old)) => old.current_output,
                                _ => LogicLevel::Low,
                            }
                        }
                        _ => LogicLevel::Low,
                    };
                    write_node(&mut next_node_states, *output, current_output);
                    let unit_idx = next_eval_units.len();
                    next_eval_units.push(EvalUnitRuntime::Mux2To1_1(Mux2To1_1Runtime {
                        a: *a,
                        b: *b,
                        sel: *sel,
                        out_node: *output,
                        current_output,
                    }));
                    push_unique_fanout(&mut next_fanout, *a, unit_idx);
                    push_unique_fanout(&mut next_fanout, *b, unit_idx);
                    push_unique_fanout(&mut next_fanout, *sel, unit_idx);
                    next_lookup.insert(comp_id, ComponentRuntimeRef::EvalUnit(unit_idx));
                }
                ComponentKind::Mux2To1_4 { a, b, sel, outputs } => {
                    let current_output = match prev_ref {
                        Some(ComponentRuntimeRef::EvalUnit(old_idx)) => {
                            match prev_eval_units.get(old_idx) {
                                Some(EvalUnitRuntime::Mux2To1_4(old)) => old.current_output,
                                _ => 0,
                            }
                        }
                        _ => 0,
                    };
                    write_nibble(&mut next_node_states, outputs, current_output);
                    let unit_idx = next_eval_units.len();
                    next_eval_units.push(EvalUnitRuntime::Mux2To1_4(Mux2To1_4Runtime {
                        a: *a,
                        b: *b,
                        sel: *sel,
                        out_nodes: *outputs,
                        current_output,
                    }));
                    for &node in a.iter().chain(b.iter()) {
                        push_unique_fanout(&mut next_fanout, node, unit_idx);
                    }
                    push_unique_fanout(&mut next_fanout, *sel, unit_idx);
                    next_lookup.insert(comp_id, ComponentRuntimeRef::EvalUnit(unit_idx));
                }
                ComponentKind::Mux2To1_8 { a, b, sel, outputs } => {
                    let current_output = match prev_ref {
                        Some(ComponentRuntimeRef::EvalUnit(old_idx)) => {
                            match prev_eval_units.get(old_idx) {
                                Some(EvalUnitRuntime::Mux2To1_8(old)) => old.current_output,
                                _ => ByteValue::ZERO,
                            }
                        }
                        _ => ByteValue::ZERO,
                    };
                    write_byte(&mut next_node_states, outputs, current_output);
                    let unit_idx = next_eval_units.len();
                    next_eval_units.push(EvalUnitRuntime::Mux2To1_8(Mux2To1_8Runtime {
                        a: *a,
                        b: *b,
                        sel: *sel,
                        out_nodes: *outputs,
                        current_output,
                    }));
                    for &node in a.iter().chain(b.iter()) {
                        push_unique_fanout(&mut next_fanout, node, unit_idx);
                    }
                    push_unique_fanout(&mut next_fanout, *sel, unit_idx);
                    next_lookup.insert(comp_id, ComponentRuntimeRef::EvalUnit(unit_idx));
                }
                ComponentKind::Mux4To1_1 {
                    a,
                    b,
                    c,
                    d,
                    sel0,
                    sel1,
                    output,
                } => {
                    let current_output = match prev_ref {
                        Some(ComponentRuntimeRef::EvalUnit(old_idx)) => {
                            match prev_eval_units.get(old_idx) {
                                Some(EvalUnitRuntime::Mux4To1_1(old)) => old.current_output,
                                _ => LogicLevel::Low,
                            }
                        }
                        _ => LogicLevel::Low,
                    };
                    write_node(&mut next_node_states, *output, current_output);
                    let unit_idx = next_eval_units.len();
                    next_eval_units.push(EvalUnitRuntime::Mux4To1_1(Mux4To1_1Runtime {
                        a: *a,
                        b: *b,
                        c: *c,
                        d: *d,
                        sel0: *sel0,
                        sel1: *sel1,
                        out_node: *output,
                        current_output,
                    }));
                    for node in [*a, *b, *c, *d, *sel0, *sel1] {
                        push_unique_fanout(&mut next_fanout, node, unit_idx);
                    }
                    next_lookup.insert(comp_id, ComponentRuntimeRef::EvalUnit(unit_idx));
                }
                ComponentKind::Mux4To1_4 {
                    a,
                    b,
                    c,
                    d,
                    sel0,
                    sel1,
                    outputs,
                } => {
                    let current_output = match prev_ref {
                        Some(ComponentRuntimeRef::EvalUnit(old_idx)) => {
                            match prev_eval_units.get(old_idx) {
                                Some(EvalUnitRuntime::Mux4To1_4(old)) => old.current_output,
                                _ => 0,
                            }
                        }
                        _ => 0,
                    };
                    write_nibble(&mut next_node_states, outputs, current_output);
                    let unit_idx = next_eval_units.len();
                    next_eval_units.push(EvalUnitRuntime::Mux4To1_4(Mux4To1_4Runtime {
                        a: *a,
                        b: *b,
                        c: *c,
                        d: *d,
                        sel0: *sel0,
                        sel1: *sel1,
                        out_nodes: *outputs,
                        current_output,
                    }));
                    for &node in a.iter().chain(b.iter()).chain(c.iter()).chain(d.iter()) {
                        push_unique_fanout(&mut next_fanout, node, unit_idx);
                    }
                    push_unique_fanout(&mut next_fanout, *sel0, unit_idx);
                    push_unique_fanout(&mut next_fanout, *sel1, unit_idx);
                    next_lookup.insert(comp_id, ComponentRuntimeRef::EvalUnit(unit_idx));
                }
                ComponentKind::FfD { d, clk, q, q_bar } => {
                    push_flip_flop(
                        comp_id,
                        FlipFlopKind::D { d: *d },
                        *clk,
                        *q,
                        *q_bar,
                        &[*d, *clk],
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
                        FlipFlopKind::Sr { s: *s, r: *r },
                        *clk,
                        *q,
                        *q_bar,
                        &[*s, *clk, *r],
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
                        FlipFlopKind::Jk { j: *j, k: *k },
                        *clk,
                        *q,
                        *q_bar,
                        &[*j, *clk, *k],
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
                        FlipFlopKind::T { t: *t },
                        *clk,
                        *q,
                        *q_bar,
                        &[*t, *clk],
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
                                _ => (ByteValue::ZERO, ByteValue::ZERO),
                            }
                        }
                        _ => (ByteValue::ZERO, ByteValue::ZERO),
                    };
                    write_byte(&mut next_node_states, q, out_current);
                    let unit_idx = next_eval_units.len();
                    next_eval_units.push(EvalUnitRuntime::Latch8(Latch8Runtime {
                        d_nodes: *d,
                        en_node: *en,
                        q_nodes: *q,
                        stored_value,
                        out_current,
                    }));
                    for &node in d {
                        push_unique_fanout(&mut next_fanout, node, unit_idx);
                    }
                    push_unique_fanout(&mut next_fanout, *en, unit_idx);
                    next_lookup.insert(comp_id, ComponentRuntimeRef::EvalUnit(unit_idx));
                }
                ComponentKind::SeqCounter8 { clk, rst, q } => {
                    let (count, prev_clk, out_current) = match prev_ref {
                        Some(ComponentRuntimeRef::EvalUnit(old_idx)) => {
                            match prev_eval_units.get(old_idx) {
                                Some(EvalUnitRuntime::Counter8(old)) => {
                                    (old.count, old.prev_clk, old.out_current)
                                }
                                _ => (ByteValue::ZERO, LogicLevel::Low, ByteValue::ZERO),
                            }
                        }
                        _ => (ByteValue::ZERO, LogicLevel::Low, ByteValue::ZERO),
                    };
                    write_byte(&mut next_node_states, q, out_current);
                    let unit_idx = next_eval_units.len();
                    next_eval_units.push(EvalUnitRuntime::Counter8(Counter8Runtime {
                        clk_node: *clk,
                        rst_node: *rst,
                        q_nodes: *q,
                        count,
                        prev_clk,
                        out_current,
                    }));
                    push_unique_fanout(&mut next_fanout, *clk, unit_idx);
                    push_unique_fanout(&mut next_fanout, *rst, unit_idx);
                    next_lookup.insert(comp_id, ComponentRuntimeRef::EvalUnit(unit_idx));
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
                    let (stored_value, stored_cout, prev_clk, out_current, out_cout_current) =
                        match prev_ref {
                            Some(ComponentRuntimeRef::EvalUnit(old_idx)) => {
                                match prev_eval_units.get(old_idx) {
                                    Some(EvalUnitRuntime::RollLatch8(old)) => (
                                        old.stored_value,
                                        old.stored_cout,
                                        old.prev_clk,
                                        old.out_current,
                                        old.out_cout_current,
                                    ),
                                    _ => (
                                        ByteValue::ZERO,
                                        LogicLevel::Low,
                                        LogicLevel::Low,
                                        ByteValue::ZERO,
                                        LogicLevel::Low,
                                    ),
                                }
                            }
                            _ => (
                                ByteValue::ZERO,
                                LogicLevel::Low,
                                LogicLevel::Low,
                                ByteValue::ZERO,
                                LogicLevel::Low,
                            ),
                        };
                    write_byte(&mut next_node_states, q, out_current);
                    write_node(&mut next_node_states, *cout, out_cout_current);
                    let unit_idx = next_eval_units.len();
                    next_eval_units.push(EvalUnitRuntime::RollLatch8(RollLatch8Runtime {
                        d_nodes: *d,
                        load_node: *load,
                        dir_node: *dir,
                        cin_node: *cin,
                        thru_c_node: *thru_c,
                        clk_node: *clk,
                        rst_node: *rst,
                        q_nodes: *q,
                        cout_node: *cout,
                        stored_value,
                        stored_cout,
                        prev_clk,
                        out_current,
                        out_cout_current,
                    }));
                    push_unique_fanout(&mut next_fanout, *clk, unit_idx);
                    push_unique_fanout(&mut next_fanout, *rst, unit_idx);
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
                                _ => (ByteValue::ZERO, LogicLevel::Low),
                            }
                        }
                        _ => (ByteValue::ZERO, LogicLevel::Low),
                    };
                    write_byte(&mut next_node_states, sum, current_sum);
                    write_node(&mut next_node_states, *cout, current_cout);
                    let unit_idx = next_eval_units.len();
                    next_eval_units.push(EvalUnitRuntime::Adder8(Adder8Runtime {
                        a_nodes: *a,
                        b_nodes: *b,
                        cin_node: *cin,
                        sum_nodes: *sum,
                        cout_node: *cout,
                        current_sum,
                        current_cout,
                    }));
                    for &node in a {
                        push_unique_fanout(&mut next_fanout, node, unit_idx);
                    }
                    for &node in b {
                        push_unique_fanout(&mut next_fanout, node, unit_idx);
                    }
                    push_unique_fanout(&mut next_fanout, *cin, unit_idx);
                    next_lookup.insert(comp_id, ComponentRuntimeRef::EvalUnit(unit_idx));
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
                        match prev_ref {
                            Some(ComponentRuntimeRef::EvalUnit(old_idx)) => {
                                match prev_eval_units.get(old_idx) {
                                    Some(EvalUnitRuntime::Alu8(old)) => (
                                        old.current_out,
                                        old.current_zero,
                                        old.current_carry,
                                        old.current_neg,
                                        old.current_ovf,
                                    ),
                                    _ => (
                                        ByteValue::ZERO,
                                        LogicLevel::Low,
                                        LogicLevel::Low,
                                        LogicLevel::Low,
                                        LogicLevel::Low,
                                    ),
                                }
                            }
                            _ => (
                                ByteValue::ZERO,
                                LogicLevel::Low,
                                LogicLevel::Low,
                                LogicLevel::Low,
                                LogicLevel::Low,
                            ),
                        };
                    write_byte(&mut next_node_states, out, current_out);
                    write_node(&mut next_node_states, *zero, current_zero);
                    write_node(&mut next_node_states, *carry, current_carry);
                    write_node(&mut next_node_states, *neg, current_neg);
                    write_node(&mut next_node_states, *ovf, current_ovf);
                    let unit_idx = next_eval_units.len();
                    next_eval_units.push(EvalUnitRuntime::Alu8(Alu8Runtime {
                        a_nodes: *a,
                        b_nodes: *b,
                        op_nodes: *op,
                        out_nodes: *out,
                        zero_node: *zero,
                        carry_node: *carry,
                        neg_node: *neg,
                        ovf_node: *ovf,
                        current_out,
                        current_zero,
                        current_carry,
                        current_neg,
                        current_ovf,
                    }));
                    for &node in a.iter().chain(b.iter()).chain(op.iter()) {
                        push_unique_fanout(&mut next_fanout, node, unit_idx);
                    }
                    next_lookup.insert(comp_id, ComponentRuntimeRef::EvalUnit(unit_idx));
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
                    let restored = match prev_ref {
                        Some(ComponentRuntimeRef::Memory {
                            mem_idx: old_mem_idx,
                            ..
                        }) => prev_memories.get_mut(old_mem_idx).and_then(Option::take),
                        _ => None,
                    };
                    let (mem, prev_clk, dout_current) = if let Some(old) = restored {
                        (old.mem, old.prev_clk, old.dout_current)
                    } else {
                        let mut mem = vec![0_u8; 65_536];
                        for chunk in initial_chunks {
                            let start = usize::from(chunk.offset().0);
                            let end = start.saturating_add(chunk.data().len());
                            if let Some(dst) = mem.get_mut(start..end) {
                                dst.copy_from_slice(chunk.data());
                            }
                        }
                        (mem, LogicLevel::Low, ByteValue::ZERO)
                    };
                    write_byte(&mut next_node_states, dout, dout_current);
                    let mem_idx = next_memories.len();
                    next_memories.push(MemRw64kRuntime {
                        addr_nodes: *addr,
                        din_nodes: *din,
                        rw_node: *rw,
                        clk_node: *clk,
                        dout_nodes: *dout,
                        read_only: *read_only,
                        mem,
                        prev_clk,
                        dout_current,
                    });
                    let unit_idx = next_eval_units.len();
                    next_eval_units.push(EvalUnitRuntime::MemRw64k { mem_idx });
                    for &addr_node in addr {
                        push_unique_fanout(&mut next_fanout, addr_node, unit_idx);
                    }
                    push_unique_fanout(&mut next_fanout, *clk, unit_idx);
                    next_lookup.insert(comp_id, ComponentRuntimeRef::Memory { unit_idx, mem_idx });
                }
                ComponentKind::IoButton { output } => {
                    let current_output = if preserve {
                        match prev_ref {
                            Some(ComponentRuntimeRef::Button(old_idx)) => prev_buttons
                                .get(old_idx)
                                .map_or(LogicLevel::Low, |old| old.current_output),
                            _ => LogicLevel::Low,
                        }
                    } else if held_set.contains(&comp_id) {
                        LogicLevel::High
                    } else {
                        LogicLevel::Low
                    };
                    write_node(&mut next_node_states, *output, current_output);
                    let btn_idx = next_buttons.len();
                    next_buttons.push(ButtonRuntime {
                        out_node: *output,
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
                                            *default_state
                                        } else {
                                            old.current_output
                                        };
                                    (out, old.has_been_actuated)
                                } else {
                                    (*default_state, false)
                                }
                            }
                            _ => (*default_state, false),
                        }
                    } else {
                        (*default_state, false)
                    };
                    write_node(&mut next_node_states, *output, current_output);
                    let sw_idx = next_switches.len();
                    next_switches.push(SwitchRuntime {
                        out_node: *output,
                        default_state: *default_state,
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
                                    let remaining = if *half_period == old.half_period {
                                        old.ticks_until_next_edge
                                    } else {
                                        old.ticks_until_next_edge.min(half_period.get()).max(1)
                                    };
                                    (old.current_output, remaining)
                                } else {
                                    sync_clock_to_global_tick(self.current_tick, *half_period)
                                }
                            }
                            _ => sync_clock_to_global_tick(self.current_tick, *half_period),
                        }
                    } else {
                        sync_clock_to_global_tick(self.current_tick, *half_period)
                    };
                    write_node(&mut next_node_states, *output, current_output);
                    let clk_idx = next_clocks.len();
                    next_clocks.push(ClockRuntime {
                        out_node: *output,
                        half_period: *half_period,
                        ticks_until_next_edge,
                        current_output,
                    });
                    next_lookup.insert(comp_id, ComponentRuntimeRef::Clock(clk_idx));
                }
                ComponentKind::IoInput8 {
                    outputs,
                    default_value,
                }
                | ComponentKind::IoAsciiInput {
                    outputs,
                    default_value,
                } => {
                    let kind_id = comp.kind().kind_id();
                    let (current_value, has_been_actuated) = if preserve {
                        match prev_ref {
                            Some(ComponentRuntimeRef::Input8(old_idx)) => {
                                if let Some(old) = prev_inputs_8
                                    .get(old_idx)
                                    .filter(|old| old.kind_id == kind_id)
                                {
                                    let val = if *default_value != old.default_value
                                        || (!old.has_been_actuated && self.current_tick == Tick(0))
                                    {
                                        *default_value
                                    } else {
                                        old.current_value
                                    };
                                    (val, old.has_been_actuated)
                                } else {
                                    (*default_value, false)
                                }
                            }
                            _ => (*default_value, false),
                        }
                    } else {
                        (*default_value, false)
                    };
                    write_byte(&mut next_node_states, outputs, current_value);
                    let inp_idx = next_inputs_8.len();
                    next_inputs_8.push(Input8Runtime {
                        kind_id,
                        out_nodes: *outputs,
                        default_value: *default_value,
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
                ComponentKind::IoAsciiDisplay { d, clk, rst } => {
                    let restored = match prev_ref {
                        Some(ComponentRuntimeRef::Vram {
                            vram_idx: old_vram_idx,
                            ..
                        }) => prev_vram_regions
                            .get_mut(old_vram_idx)
                            .and_then(Option::take),
                        _ => None,
                    };
                    let (buf, prev_clk) = match restored {
                        Some(VramRegionRuntime::AsciiDisplay(old)) => (old.buf, old.prev_clk),
                        _ => ([0x20_u8; 25], LogicLevel::Low),
                    };
                    let vram_idx = next_vram_regions.len();
                    next_vram_regions.push(VramRegionRuntime::AsciiDisplay(AsciiDisplayRuntime {
                        d_nodes: *d,
                        clk_node: *clk,
                        rst_node: *rst,
                        buf,
                        prev_clk,
                        dirty: VramDirtyState::Dirty,
                    }));
                    next_vram_infos.push(VramRegionInfo {
                        component_id: comp_id,
                        width: 25,
                        height: 1,
                        pixel_format: VramPixelFormat::R8Unorm,
                        stride_bytes: 25,
                        byte_length: 25,
                    });
                    let unit_idx = next_eval_units.len();
                    next_eval_units.push(EvalUnitRuntime::AsciiDisplay { vram_idx });
                    push_unique_fanout(&mut next_fanout, *clk, unit_idx);
                    push_unique_fanout(&mut next_fanout, *rst, unit_idx);
                    next_lookup.insert(comp_id, ComponentRuntimeRef::Vram { unit_idx, vram_idx });
                }
                ComponentKind::IoDotMatrix16 { a, val, clk, rst } => {
                    let restored = match prev_ref {
                        Some(ComponentRuntimeRef::Vram {
                            vram_idx: old_vram_idx,
                            ..
                        }) => prev_vram_regions
                            .get_mut(old_vram_idx)
                            .and_then(Option::take),
                        _ => None,
                    };
                    let (pixels, prev_clk) = match restored {
                        Some(VramRegionRuntime::DotMatrix16(old)) => (old.pixels, old.prev_clk),
                        _ => (vec![0x00_u8; 256], LogicLevel::Low),
                    };
                    let vram_idx = next_vram_regions.len();
                    next_vram_regions.push(VramRegionRuntime::DotMatrix16(DotMatrix16Runtime {
                        a_nodes: *a,
                        val_node: *val,
                        clk_node: *clk,
                        rst_node: *rst,
                        pixels,
                        prev_clk,
                        dirty: VramDirtyState::Dirty,
                    }));
                    next_vram_infos.push(VramRegionInfo {
                        component_id: comp_id,
                        width: 16,
                        height: 16,
                        pixel_format: VramPixelFormat::R8Unorm,
                        stride_bytes: 16,
                        byte_length: 256,
                    });
                    let unit_idx = next_eval_units.len();
                    next_eval_units.push(EvalUnitRuntime::DotMatrix16 { vram_idx });
                    push_unique_fanout(&mut next_fanout, *clk, unit_idx);
                    push_unique_fanout(&mut next_fanout, *rst, unit_idx);
                    next_lookup.insert(comp_id, ComponentRuntimeRef::Vram { unit_idx, vram_idx });
                }
                ComponentKind::SeqReg8 { d, we, clk, rst, q } => {
                    let (stored_value, prev_clk, out_current) = match prev_ref {
                        Some(ComponentRuntimeRef::EvalUnit(old_idx)) => {
                            match prev_eval_units.get(old_idx) {
                                Some(EvalUnitRuntime::SeqReg8(old)) => {
                                    (old.stored_value, old.prev_clk, old.out_current)
                                }
                                _ => (0, LogicLevel::Low, ByteValue::ZERO),
                            }
                        }
                        _ => (0, LogicLevel::Low, ByteValue::ZERO),
                    };
                    write_byte(&mut next_node_states, q, out_current);
                    let unit_idx = next_eval_units.len();
                    next_eval_units.push(EvalUnitRuntime::SeqReg8(SeqReg8Runtime {
                        d: *d,
                        we: *we,
                        clk: *clk,
                        rst: *rst,
                        q: *q,
                        stored_value,
                        prev_clk,
                        out_current,
                    }));
                    push_unique_fanout(&mut next_fanout, *clk, unit_idx);
                    push_unique_fanout(&mut next_fanout, *rst, unit_idx);
                    next_lookup.insert(comp_id, ComponentRuntimeRef::EvalUnit(unit_idx));
                }
                ComponentKind::SeqReg4 { d, we, clk, rst, q } => {
                    let (stored_value, prev_clk, out_current) = match prev_ref {
                        Some(ComponentRuntimeRef::EvalUnit(old_idx)) => {
                            match prev_eval_units.get(old_idx) {
                                Some(EvalUnitRuntime::SeqReg4(old)) => {
                                    (old.stored_value, old.prev_clk, old.out_current)
                                }
                                _ => (0, LogicLevel::Low, 0),
                            }
                        }
                        _ => (0, LogicLevel::Low, 0),
                    };
                    write_nibble(&mut next_node_states, q, out_current);
                    let unit_idx = next_eval_units.len();
                    next_eval_units.push(EvalUnitRuntime::SeqReg4(SeqReg4Runtime {
                        d: *d,
                        we: *we,
                        clk: *clk,
                        rst: *rst,
                        q: *q,
                        stored_value,
                        prev_clk,
                        out_current,
                    }));
                    push_unique_fanout(&mut next_fanout, *clk, unit_idx);
                    push_unique_fanout(&mut next_fanout, *rst, unit_idx);
                    next_lookup.insert(comp_id, ComponentRuntimeRef::EvalUnit(unit_idx));
                }
                ComponentKind::SeqPc8 {
                    d,
                    load,
                    inc,
                    clk,
                    rst,
                    q,
                    cout,
                } => {
                    let (count, prev_clk, out_current, cout_current) = match prev_ref {
                        Some(ComponentRuntimeRef::EvalUnit(old_idx)) => {
                            match prev_eval_units.get(old_idx) {
                                Some(EvalUnitRuntime::SeqPc8(old)) => {
                                    (old.count, old.prev_clk, old.out_current, old.cout_current)
                                }
                                _ => (0, LogicLevel::Low, ByteValue::ZERO, LogicLevel::Low),
                            }
                        }
                        _ => (0, LogicLevel::Low, ByteValue::ZERO, LogicLevel::Low),
                    };
                    write_byte(&mut next_node_states, q, out_current);
                    write_node(&mut next_node_states, *cout, cout_current);
                    let unit_idx = next_eval_units.len();
                    next_eval_units.push(EvalUnitRuntime::SeqPc8(SeqPc8Runtime {
                        d: *d,
                        load: *load,
                        inc: *inc,
                        clk: *clk,
                        rst: *rst,
                        q: *q,
                        cout: *cout,
                        count,
                        prev_clk,
                        out_current,
                        cout_current,
                    }));
                    push_unique_fanout(&mut next_fanout, *load, unit_idx);
                    push_unique_fanout(&mut next_fanout, *inc, unit_idx);
                    push_unique_fanout(&mut next_fanout, *clk, unit_idx);
                    push_unique_fanout(&mut next_fanout, *rst, unit_idx);
                    next_lookup.insert(comp_id, ComponentRuntimeRef::EvalUnit(unit_idx));
                }
                ComponentKind::SeqRegfile4x8 {
                    din,
                    wa,
                    we,
                    ra,
                    rb,
                    clk,
                    rst,
                    qa,
                    qb,
                } => {
                    let (regs, prev_clk, qa_current, qb_current) = match prev_ref {
                        Some(ComponentRuntimeRef::EvalUnit(old_idx)) => {
                            match prev_eval_units.get(old_idx) {
                                Some(EvalUnitRuntime::SeqRegfile4x8(old)) => {
                                    (old.regs, old.prev_clk, old.qa_current, old.qb_current)
                                }
                                _ => ([0_u8; 4], LogicLevel::Low, ByteValue::ZERO, ByteValue::ZERO),
                            }
                        }
                        _ => ([0_u8; 4], LogicLevel::Low, ByteValue::ZERO, ByteValue::ZERO),
                    };
                    write_byte(&mut next_node_states, qa, qa_current);
                    write_byte(&mut next_node_states, qb, qb_current);
                    let unit_idx = next_eval_units.len();
                    next_eval_units.push(EvalUnitRuntime::SeqRegfile4x8(SeqRegfile4x8Runtime {
                        din: *din,
                        wa: *wa,
                        we: *we,
                        ra: *ra,
                        rb: *rb,
                        clk: *clk,
                        rst: *rst,
                        qa: *qa,
                        qb: *qb,
                        regs,
                        prev_clk,
                        qa_current,
                        qb_current,
                    }));
                    for node in [ra[0], ra[1], rb[0], rb[1], *clk, *rst] {
                        push_unique_fanout(&mut next_fanout, node, unit_idx);
                    }
                    next_lookup.insert(comp_id, ComponentRuntimeRef::EvalUnit(unit_idx));
                }
                ComponentKind::SeqRing4 { clk, halt, rst, t } => {
                    let (step, prev_clk, out_current) = match prev_ref {
                        Some(ComponentRuntimeRef::EvalUnit(old_idx)) => {
                            match prev_eval_units.get(old_idx) {
                                Some(EvalUnitRuntime::SeqRing4(old)) => {
                                    (old.step, old.prev_clk, old.out_current)
                                }
                                _ => (0, LogicLevel::Low, 0),
                            }
                        }
                        _ => (0, LogicLevel::Low, 0),
                    };
                    write_nibble(&mut next_node_states, t, out_current);
                    let unit_idx = next_eval_units.len();
                    next_eval_units.push(EvalUnitRuntime::SeqRing4(SeqRing4Runtime {
                        clk: *clk,
                        halt: *halt,
                        rst: *rst,
                        t: *t,
                        step,
                        prev_clk,
                        out_current,
                    }));
                    push_unique_fanout(&mut next_fanout, *clk, unit_idx);
                    push_unique_fanout(&mut next_fanout, *halt, unit_idx);
                    push_unique_fanout(&mut next_fanout, *rst, unit_idx);
                    next_lookup.insert(comp_id, ComponentRuntimeRef::EvalUnit(unit_idx));
                }
                ComponentKind::Dec2To4 { sel, en, y } => {
                    let out_current = match prev_ref {
                        Some(ComponentRuntimeRef::EvalUnit(old_idx)) => {
                            match prev_eval_units.get(old_idx) {
                                Some(EvalUnitRuntime::Dec2To4(old)) => old.out_current,
                                _ => 0,
                            }
                        }
                        _ => 0,
                    };
                    write_nibble(&mut next_node_states, y, out_current);
                    let unit_idx = next_eval_units.len();
                    next_eval_units.push(EvalUnitRuntime::Dec2To4(Dec2To4Runtime {
                        sel: *sel,
                        en: *en,
                        out: *y,
                        out_current,
                    }));
                    push_unique_fanout(&mut next_fanout, sel[0], unit_idx);
                    push_unique_fanout(&mut next_fanout, sel[1], unit_idx);
                    push_unique_fanout(&mut next_fanout, *en, unit_idx);
                    next_lookup.insert(comp_id, ComponentRuntimeRef::EvalUnit(unit_idx));
                }
                ComponentKind::Dec3To8 { sel, en, y } => {
                    let out_current = match prev_ref {
                        Some(ComponentRuntimeRef::EvalUnit(old_idx)) => {
                            match prev_eval_units.get(old_idx) {
                                Some(EvalUnitRuntime::Dec3To8(old)) => old.out_current,
                                _ => 0,
                            }
                        }
                        _ => 0,
                    };
                    write_byte(&mut next_node_states, y, ByteValue(out_current));
                    let unit_idx = next_eval_units.len();
                    next_eval_units.push(EvalUnitRuntime::Dec3To8(Dec3To8Runtime {
                        sel: *sel,
                        en: *en,
                        out: *y,
                        out_current,
                    }));
                    for &node in sel {
                        push_unique_fanout(&mut next_fanout, node, unit_idx);
                    }
                    push_unique_fanout(&mut next_fanout, *en, unit_idx);
                    next_lookup.insert(comp_id, ComponentRuntimeRef::EvalUnit(unit_idx));
                }
                ComponentKind::Mux4To1_8 {
                    a,
                    b,
                    c,
                    d,
                    sel0,
                    sel1,
                    outputs,
                } => {
                    let out_current = match prev_ref {
                        Some(ComponentRuntimeRef::EvalUnit(old_idx)) => {
                            match prev_eval_units.get(old_idx) {
                                Some(EvalUnitRuntime::Mux4To1_8(old)) => old.out_current,
                                _ => ByteValue::ZERO,
                            }
                        }
                        _ => ByteValue::ZERO,
                    };
                    write_byte(&mut next_node_states, outputs, out_current);
                    let unit_idx = next_eval_units.len();
                    next_eval_units.push(EvalUnitRuntime::Mux4To1_8(Mux4To1_8Runtime {
                        a: *a,
                        b: *b,
                        c: *c,
                        d: *d,
                        sel: [*sel0, *sel1],
                        out: *outputs,
                        out_current,
                    }));
                    for &node in a.iter().chain(b.iter()).chain(c.iter()).chain(d.iter()) {
                        push_unique_fanout(&mut next_fanout, node, unit_idx);
                    }
                    push_unique_fanout(&mut next_fanout, *sel0, unit_idx);
                    push_unique_fanout(&mut next_fanout, *sel1, unit_idx);
                    next_lookup.insert(comp_id, ComponentRuntimeRef::EvalUnit(unit_idx));
                }
                ComponentKind::Mux8To1_1 { ins, sel, output } => {
                    let out_current = match prev_ref {
                        Some(ComponentRuntimeRef::EvalUnit(old_idx)) => {
                            match prev_eval_units.get(old_idx) {
                                Some(EvalUnitRuntime::Mux8To1_1(old)) => old.out_current,
                                _ => LogicLevel::Low,
                            }
                        }
                        _ => LogicLevel::Low,
                    };
                    write_node(&mut next_node_states, *output, out_current);
                    let unit_idx = next_eval_units.len();
                    next_eval_units.push(EvalUnitRuntime::Mux8To1_1(Mux8To1_1Runtime {
                        ins: *ins,
                        sel: *sel,
                        out: *output,
                        out_current,
                    }));
                    for &node in ins.iter().chain(sel.iter()) {
                        push_unique_fanout(&mut next_fanout, node, unit_idx);
                    }
                    next_lookup.insert(comp_id, ComponentRuntimeRef::EvalUnit(unit_idx));
                }
                ComponentKind::IoConst1 { output } => {
                    let current_output = match prev_ref {
                        Some(ComponentRuntimeRef::EvalUnit(old_idx)) => {
                            match prev_eval_units.get(old_idx) {
                                Some(EvalUnitRuntime::ConstOne(old)) => old.current_output,
                                _ => LogicLevel::Low,
                            }
                        }
                        _ => LogicLevel::Low,
                    };
                    write_node(&mut next_node_states, *output, current_output);
                    let unit_idx = next_eval_units.len();
                    next_eval_units.push(EvalUnitRuntime::ConstOne(ConstOneRuntime {
                        out_node: *output,
                        current_output,
                    }));
                    next_lookup.insert(comp_id, ComponentRuntimeRef::EvalUnit(unit_idx));
                }
            }
        }

        self.node_count = netlist.node_count();
        self.node_states = next_node_states;
        self.eval_units = next_eval_units;
        self.memories = next_memories;
        self.vram_regions = next_vram_regions;
        self.vram_infos = next_vram_infos;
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
            if unit.needs_tick_work(&self.node_states, &self.memories, &self.vram_regions) {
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
            | ComponentRuntimeRef::Memory { .. }
            | ComponentRuntimeRef::Vram { .. }
            | ComponentRuntimeRef::Observer,
        )
        | None => LogicLevel::Low,
    }
}

#[allow(clippy::too_many_arguments)]
fn push_multi_input_gate(
    comp_id: ComponentId,
    gate_kind: GateKind,
    inputs: &[NodeId],
    output: NodeId,
    prev_ref: Option<ComponentRuntimeRef>,
    prev_eval_units: &[EvalUnitRuntime],
    next_node_states: &mut [LogicLevel],
    next_eval_units: &mut Vec<EvalUnitRuntime>,
    next_fanout: &mut [Vec<usize>],
    next_lookup: &mut HashMap<ComponentId, ComponentRuntimeRef>,
) {
    let current_output = restore_gate_output(prev_ref, prev_eval_units, gate_kind.kind_id());
    write_node(next_node_states, output, current_output);
    let unit_idx = next_eval_units.len();
    next_eval_units.push(EvalUnitRuntime::Gate(GateRuntime {
        kind: gate_kind,
        out_node: output,
        current_output,
    }));
    for &node in inputs {
        push_unique_fanout(next_fanout, node, unit_idx);
    }
    next_lookup.insert(comp_id, ComponentRuntimeRef::EvalUnit(unit_idx));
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
            _ => (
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
            | ComponentRuntimeRef::Memory { .. }
            | ComponentRuntimeRef::Vram { .. }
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
                        half_period_ticks: Some(1),
                        ..RawComponentParams::default()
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
                        half_period_ticks: Some(5),
                        ..RawComponentParams::default()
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
                        half_period_ticks: Some(u64::MAX),
                        ..RawComponentParams::default()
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
