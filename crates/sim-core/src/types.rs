//! Pure domain newtypes and component/simulation enums (`STYLE-RS-003`, `STYLE-RS-005`).

use std::fmt;
use std::num::{NonZeroU32, NonZeroU64};

/// Maximum valid `ComponentId` (`(1 << 53) - 1 == 9_007_199_254_740_991`, matching JS `Number.MAX_SAFE_INTEGER`).
pub const MAX_SAFE_COMPONENT_ID: u64 = (1_u64 << 53) - 1;

/// Supported wire netlist `schemaVersion` (`IPC_PROTOCOL.md` §3.1).
pub const SUPPORTED_SCHEMA_VERSION: SchemaVersion = SchemaVersion(1);

/// Wire schema version wrapper.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct SchemaVersion(pub u32);

/// Dense `0..node_count - 1` index into the 1-bit simulation node array.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct NodeId(pub u32);

/// Total count of dense 1-bit simulation nodes (`0..=u32::MAX`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct NodeCount(pub u32);

/// Monotonic non-zero netlist generation counter (`1..=u32::MAX`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct NetlistGeneration(pub NonZeroU32);

impl NetlistGeneration {
    /// Returns `Some(NetlistGeneration)` iff `raw >= 1`.
    #[must_use]
    pub const fn new(raw: u32) -> Option<Self> {
        match NonZeroU32::new(raw) {
            Some(nz) => Some(Self(nz)),
            None => None,
        }
    }

    /// Returns the underlying non-zero `u32` generation value.
    #[must_use]
    pub const fn get(self) -> u32 {
        self.0.get()
    }
}

/// Stable monotonic component identity (`1..=MAX_SAFE_COMPONENT_ID`, proven by `ValidatedNetlist`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct ComponentId(pub u64);

impl ComponentId {
    /// Returns `Some(ComponentId(raw))` iff `1 <= raw && raw <= MAX_SAFE_COMPONENT_ID`.
    #[must_use]
    pub const fn new(raw: u64) -> Option<Self> {
        if raw >= 1 && raw <= MAX_SAFE_COMPONENT_ID {
            Some(Self(raw))
        } else {
            None
        }
    }
}

/// Component-local input or output pin slot index.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct PinIndex(pub u8);

/// Wire pin bit-width (`1` in v1 per `REQ-NET-003` and `REQ-SIM-003`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct BitWidth(pub u32);

impl BitWidth {
    /// Standard 1-bit primitive pin width.
    pub const ONE: Self = Self(1);
}

/// Discrete simulation timestamp (`1 tick == 1 primitive gate propagation delay`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Tick(pub u64);

/// Relative simulation tick delta / budget count.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct TickCount(pub u64);

/// Validated non-zero clock half-period in simulation ticks (`period == 2 * half_period`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct HalfPeriodTicks(pub NonZeroU64);

impl HalfPeriodTicks {
    /// Returns `Some(HalfPeriodTicks)` iff `raw >= 1`.
    #[must_use]
    pub const fn new(raw: u64) -> Option<Self> {
        match NonZeroU64::new(raw) {
            Some(nz) => Some(Self(nz)),
            None => None,
        }
    }

    /// Returns the underlying non-zero `u64` half-period in ticks.
    #[must_use]
    pub const fn get(self) -> u64 {
        self.0.get()
    }
}

/// Strict 2-state binary signal value (`REQ-SIM-001`).
#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum LogicLevel {
    Low = 0,
    High = 1,
}

impl LogicLevel {
    /// Returns the logical complement (`0 -> 1`, `1 -> 0`) using exhaustive matching (`STYLE-RS-005`).
    #[must_use]
    pub const fn invert(self) -> Self {
        match self {
            Self::Low => Self::High,
            Self::High => Self::Low,
        }
    }

    /// Converts a raw `0 | 1` byte into a `LogicLevel`.
    #[must_use]
    pub const fn from_u8(raw: u8) -> Option<Self> {
        match raw {
            0 => Some(Self::Low),
            1 => Some(Self::High),
            _ => None,
        }
    }

    /// Converts this `LogicLevel` to its raw `0 | 1` byte representation.
    #[must_use]
    pub const fn as_u8(self) -> u8 {
        match self {
            Self::Low => 0,
            Self::High => 1,
        }
    }
}

/// Validated 8-bit unsigned byte value (`0..=255`, `COMP-018`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
pub struct ByteValue(pub u8);

impl ByteValue {
    /// Zero byte (`0x00`).
    pub const ZERO: Self = Self(0);

    /// Extracts bit `pin` (`0..=7`, LSB-first) as `LogicLevel` (`Low` if `pin.0 >= 8`).
    #[must_use]
    pub const fn bit(self, pin: PinIndex) -> LogicLevel {
        if pin.0 < 8 && ((self.0 >> pin.0) & 1) != 0 {
            LogicLevel::High
        } else {
            LogicLevel::Low
        }
    }
}

/// Direction of a component pin slot.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum PinDirection {
    Input,
    Output,
}

impl PinDirection {
    /// Returns `"input"` or `"output"`.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Input => "input",
            Self::Output => "output",
        }
    }
}

impl fmt::Display for PinDirection {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Interactive input poke kind (`IPC_PROTOCOL.md` §6.1).
#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum InputKind {
    ButtonSet = 1,
    SwitchSet = 2,
    ByteSet = 3,
}

impl InputKind {
    /// Decodes a wire `InputKind` byte (`1 = ButtonSet`, `2 = SwitchSet`, `3 = ByteSet`).
    #[must_use]
    pub const fn from_u8(raw: u8) -> Option<Self> {
        match raw {
            1 => Some(Self::ButtonSet),
            2 => Some(Self::SwitchSet),
            3 => Some(Self::ByteSet),
            _ => None,
        }
    }

    /// Encodes this `InputKind` as its wire `u8` tag.
    #[must_use]
    pub const fn as_u8(self) -> u8 {
        match self {
            Self::ButtonSet => 1,
            Self::SwitchSet => 2,
            Self::ByteSet => 3,
        }
    }
}

/// Typed payload for `SimEngine::apply_input_poke` (`STYLE-RS-003`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum InputPayload {
    Bit(LogicLevel),
    Byte(ByteValue),
}

/// Outcome of `SimEngine::step_clock_edge` (`IPC_PROTOCOL.md` §4.2).
#[repr(u32)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum StepClockOutcome {
    ClockEdgeReached = 1,
    NoClocks = 2,
    BudgetExhausted = 3,
}

impl StepClockOutcome {
    /// Encodes this outcome to the numeric FFI tag (`1 = ClockEdgeReached`, `2 = NoClocks`, `3 = BudgetExhausted`).
    #[must_use]
    pub const fn as_u32(self) -> u32 {
        match self {
            Self::ClockEdgeReached => 1,
            Self::NoClocks => 2,
            Self::BudgetExhausted => 3,
        }
    }
}

/// Netlist load / hot-reload mode (`IPC_PROTOCOL.md` §3.4).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum LoadMode {
    ColdReset,
    PreserveState,
}

/// Outcome of applying an interactive input poke to the engine.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum PokeOutcome {
    Applied,
    Ignored,
}

/// Discriminant identifying each built-in component kind (`COMP-001`–`021`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ComponentKindId {
    GateNot,
    GateAnd,
    GateNand,
    GateOr,
    GateNor,
    GateXor,
    FfD,
    FfSr,
    FfJk,
    FfT,
    SeqLatch8,
    SeqCounter8,
    ArithAdder8,
    IoButton,
    IoSwitch,
    IoClock,
    IoInput8,
    IoLed,
    Io7Seg,
    IoColorLed,
    IoScope8,
}

impl ComponentKindId {
    /// Maps a canonical wire `typeId` string to its `ComponentKindId`.
    #[must_use]
    pub fn from_type_id(type_id: &str) -> Option<Self> {
        match type_id {
            "gate_not" => Some(Self::GateNot),
            "gate_and" => Some(Self::GateAnd),
            "gate_nand" => Some(Self::GateNand),
            "gate_or" => Some(Self::GateOr),
            "gate_nor" => Some(Self::GateNor),
            "gate_xor" => Some(Self::GateXor),
            "ff_d" => Some(Self::FfD),
            "ff_sr" => Some(Self::FfSr),
            "ff_jk" => Some(Self::FfJk),
            "ff_t" => Some(Self::FfT),
            "seq_latch_8" => Some(Self::SeqLatch8),
            "seq_counter_8" => Some(Self::SeqCounter8),
            "arith_adder_8" => Some(Self::ArithAdder8),
            "io_button" => Some(Self::IoButton),
            "io_switch" => Some(Self::IoSwitch),
            "io_clock" => Some(Self::IoClock),
            "io_input_8" => Some(Self::IoInput8),
            "io_led" => Some(Self::IoLed),
            "io_7seg" => Some(Self::Io7Seg),
            "io_color_led" => Some(Self::IoColorLed),
            "io_scope_8" => Some(Self::IoScope8),
            _ => None,
        }
    }

    /// Returns the canonical wire `typeId` string (`COMPONENTS.md` `COMP-001`–`021`).
    #[must_use]
    pub const fn as_type_id(self) -> &'static str {
        match self {
            Self::GateNot => "gate_not",
            Self::GateAnd => "gate_and",
            Self::GateNand => "gate_nand",
            Self::GateOr => "gate_or",
            Self::GateNor => "gate_nor",
            Self::GateXor => "gate_xor",
            Self::FfD => "ff_d",
            Self::FfSr => "ff_sr",
            Self::FfJk => "ff_jk",
            Self::FfT => "ff_t",
            Self::SeqLatch8 => "seq_latch_8",
            Self::SeqCounter8 => "seq_counter_8",
            Self::ArithAdder8 => "arith_adder_8",
            Self::IoButton => "io_button",
            Self::IoSwitch => "io_switch",
            Self::IoClock => "io_clock",
            Self::IoInput8 => "io_input_8",
            Self::IoLed => "io_led",
            Self::Io7Seg => "io_7seg",
            Self::IoColorLed => "io_color_led",
            Self::IoScope8 => "io_scope_8",
        }
    }

    /// Returns the exact expected input pin count for this component kind.
    #[must_use]
    pub const fn input_arity(self) -> u8 {
        match self {
            Self::GateNot | Self::IoLed => 1,
            Self::GateAnd
            | Self::GateNand
            | Self::GateOr
            | Self::GateNor
            | Self::GateXor
            | Self::FfD
            | Self::FfT
            | Self::SeqCounter8 => 2,
            Self::FfSr | Self::FfJk => 3,
            Self::Io7Seg | Self::IoColorLed | Self::IoScope8 => 8,
            Self::SeqLatch8 => 9,
            Self::ArithAdder8 => 17,
            Self::IoButton | Self::IoSwitch | Self::IoClock | Self::IoInput8 => 0,
        }
    }

    /// Returns the exact expected output pin count for this component kind.
    #[must_use]
    pub const fn output_arity(self) -> u8 {
        match self {
            Self::GateNot
            | Self::GateAnd
            | Self::GateNand
            | Self::GateOr
            | Self::GateNor
            | Self::GateXor
            | Self::IoButton
            | Self::IoSwitch
            | Self::IoClock => 1,
            Self::FfD | Self::FfSr | Self::FfJk | Self::FfT => 2,
            Self::SeqLatch8 | Self::SeqCounter8 | Self::IoInput8 => 8,
            Self::ArithAdder8 => 9,
            Self::IoLed | Self::Io7Seg | Self::IoColorLed | Self::IoScope8 => 0,
        }
    }

    /// Returns the ordered input pin names defined by `COMPONENTS.md`.
    #[must_use]
    pub const fn input_pin_names(self) -> &'static [&'static str] {
        match self {
            Self::GateNot | Self::IoLed => &["in"],
            Self::GateAnd | Self::GateNand | Self::GateOr | Self::GateNor | Self::GateXor => {
                &["a", "b"]
            }
            Self::FfD => &["d", "clk"],
            Self::FfSr => &["s", "clk", "r"],
            Self::FfJk => &["j", "clk", "k"],
            Self::FfT => &["t", "clk"],
            Self::SeqLatch8 => &["d0", "d1", "d2", "d3", "d4", "d5", "d6", "d7", "en"],
            Self::SeqCounter8 => &["clk", "rst"],
            Self::ArithAdder8 => &[
                "a0", "a1", "a2", "a3", "a4", "a5", "a6", "a7", "b0", "b1", "b2", "b3", "b4", "b5",
                "b6", "b7", "cin",
            ],
            Self::Io7Seg => &["a", "b", "c", "d", "e", "f", "g", "dp"],
            Self::IoColorLed => &["b0", "b1", "g0", "g1", "g2", "r0", "r1", "r2"],
            Self::IoScope8 => &["in0", "in1", "in2", "in3", "in4", "in5", "in6", "in7"],
            Self::IoButton | Self::IoSwitch | Self::IoClock | Self::IoInput8 => &[],
        }
    }

    /// Returns the ordered output pin names defined by `COMPONENTS.md`.
    #[must_use]
    pub const fn output_pin_names(self) -> &'static [&'static str] {
        match self {
            Self::GateNot
            | Self::GateAnd
            | Self::GateNand
            | Self::GateOr
            | Self::GateNor
            | Self::GateXor
            | Self::IoButton
            | Self::IoSwitch
            | Self::IoClock => &["out"],
            Self::FfD | Self::FfSr | Self::FfJk | Self::FfT => &["q", "q_bar"],
            Self::SeqLatch8 | Self::SeqCounter8 => {
                &["q0", "q1", "q2", "q3", "q4", "q5", "q6", "q7"]
            }
            Self::ArithAdder8 => &[
                "sum0", "sum1", "sum2", "sum3", "sum4", "sum5", "sum6", "sum7", "cout",
            ],
            Self::IoInput8 => &[
                "out0", "out1", "out2", "out3", "out4", "out5", "out6", "out7",
            ],
            Self::IoLed | Self::Io7Seg | Self::IoColorLed | Self::IoScope8 => &[],
        }
    }
}

/// Zero-allocation stack container holding up to 9 component output `NodeId`s in pin-index order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct OutputNodes {
    nodes: [NodeId; 9],
    len: u8,
}

impl OutputNodes {
    const EMPTY: Self = Self {
        nodes: [NodeId(0); 9],
        len: 0,
    };

    /// Returns the populated output `NodeId`s in pin-index order.
    #[must_use]
    pub fn as_slice(&self) -> &[NodeId] {
        self.nodes.get(..usize::from(self.len)).unwrap_or(&[])
    }

    /// Returns the number of output `NodeId`s (`0..=9`).
    #[must_use]
    pub const fn len(&self) -> usize {
        self.len as usize
    }

    /// Returns `true` when this component has zero output pins.
    #[must_use]
    pub const fn is_empty(&self) -> bool {
        self.len == 0
    }
}

/// Validated component kind carrying its proven pin `NodeId`s and parameters (`STYLE-RS-004`, `STYLE-RS-005`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ComponentKind {
    GateNot {
        input: NodeId,
        output: NodeId,
    },
    GateAnd {
        a: NodeId,
        b: NodeId,
        output: NodeId,
    },
    GateNand {
        a: NodeId,
        b: NodeId,
        output: NodeId,
    },
    GateOr {
        a: NodeId,
        b: NodeId,
        output: NodeId,
    },
    GateNor {
        a: NodeId,
        b: NodeId,
        output: NodeId,
    },
    GateXor {
        a: NodeId,
        b: NodeId,
        output: NodeId,
    },
    FfD {
        d: NodeId,
        clk: NodeId,
        q: NodeId,
        q_bar: NodeId,
    },
    FfSr {
        s: NodeId,
        clk: NodeId,
        r: NodeId,
        q: NodeId,
        q_bar: NodeId,
    },
    FfJk {
        j: NodeId,
        clk: NodeId,
        k: NodeId,
        q: NodeId,
        q_bar: NodeId,
    },
    FfT {
        t: NodeId,
        clk: NodeId,
        q: NodeId,
        q_bar: NodeId,
    },
    SeqLatch8 {
        d: [NodeId; 8],
        en: NodeId,
        q: [NodeId; 8],
    },
    SeqCounter8 {
        clk: NodeId,
        rst: NodeId,
        q: [NodeId; 8],
    },
    ArithAdder8 {
        a: [NodeId; 8],
        b: [NodeId; 8],
        cin: NodeId,
        sum: [NodeId; 8],
        cout: NodeId,
    },
    IoButton {
        output: NodeId,
    },
    IoSwitch {
        output: NodeId,
        default_state: LogicLevel,
    },
    IoClock {
        output: NodeId,
        half_period: HalfPeriodTicks,
    },
    IoInput8 {
        outputs: [NodeId; 8],
        default_value: ByteValue,
    },
    IoLed {
        input: NodeId,
    },
    Io7Seg {
        segments: [NodeId; 8],
    },
    IoColorLed {
        inputs: [NodeId; 8],
    },
    IoScope8 {
        inputs: [NodeId; 8],
    },
}

impl ComponentKind {
    /// Returns the discriminant `ComponentKindId` for identity/type matching across hot-reloads.
    #[must_use]
    pub const fn kind_id(self) -> ComponentKindId {
        match self {
            Self::GateNot { .. } => ComponentKindId::GateNot,
            Self::GateAnd { .. } => ComponentKindId::GateAnd,
            Self::GateNand { .. } => ComponentKindId::GateNand,
            Self::GateOr { .. } => ComponentKindId::GateOr,
            Self::GateNor { .. } => ComponentKindId::GateNor,
            Self::GateXor { .. } => ComponentKindId::GateXor,
            Self::FfD { .. } => ComponentKindId::FfD,
            Self::FfSr { .. } => ComponentKindId::FfSr,
            Self::FfJk { .. } => ComponentKindId::FfJk,
            Self::FfT { .. } => ComponentKindId::FfT,
            Self::SeqLatch8 { .. } => ComponentKindId::SeqLatch8,
            Self::SeqCounter8 { .. } => ComponentKindId::SeqCounter8,
            Self::ArithAdder8 { .. } => ComponentKindId::ArithAdder8,
            Self::IoButton { .. } => ComponentKindId::IoButton,
            Self::IoSwitch { .. } => ComponentKindId::IoSwitch,
            Self::IoClock { .. } => ComponentKindId::IoClock,
            Self::IoInput8 { .. } => ComponentKindId::IoInput8,
            Self::IoLed { .. } => ComponentKindId::IoLed,
            Self::Io7Seg { .. } => ComponentKindId::Io7Seg,
            Self::IoColorLed { .. } => ComponentKindId::IoColorLed,
            Self::IoScope8 { .. } => ComponentKindId::IoScope8,
        }
    }

    /// Returns the canonical wire `typeId` string for this component.
    #[must_use]
    pub const fn as_type_id(self) -> &'static str {
        self.kind_id().as_type_id()
    }

    /// Visits every driven output `NodeId` of this component in pin-index order without heap allocation.
    pub fn for_each_output_node(self, mut visit: impl FnMut(NodeId)) {
        match self {
            Self::GateNot { output, .. }
            | Self::GateAnd { output, .. }
            | Self::GateNand { output, .. }
            | Self::GateOr { output, .. }
            | Self::GateNor { output, .. }
            | Self::GateXor { output, .. }
            | Self::IoButton { output }
            | Self::IoSwitch { output, .. }
            | Self::IoClock { output, .. } => visit(output),
            Self::FfD { q, q_bar, .. }
            | Self::FfSr { q, q_bar, .. }
            | Self::FfJk { q, q_bar, .. }
            | Self::FfT { q, q_bar, .. } => {
                visit(q);
                visit(q_bar);
            }
            Self::SeqLatch8 { q: nodes, .. }
            | Self::SeqCounter8 { q: nodes, .. }
            | Self::IoInput8 { outputs: nodes, .. } => {
                for node in nodes {
                    visit(node);
                }
            }
            Self::ArithAdder8 { sum, cout, .. } => {
                for node in sum {
                    visit(node);
                }
                visit(cout);
            }
            Self::IoLed { .. }
            | Self::Io7Seg { .. }
            | Self::IoColorLed { .. }
            | Self::IoScope8 { .. } => {}
        }
    }

    /// Returns all driven output `NodeId`s in pin-index order in a stack-allocated `OutputNodes`.
    #[must_use]
    pub const fn output_nodes(self) -> OutputNodes {
        match self {
            Self::GateNot { output, .. }
            | Self::GateAnd { output, .. }
            | Self::GateNand { output, .. }
            | Self::GateOr { output, .. }
            | Self::GateNor { output, .. }
            | Self::GateXor { output, .. }
            | Self::IoButton { output }
            | Self::IoSwitch { output, .. }
            | Self::IoClock { output, .. } => {
                let mut out = OutputNodes::EMPTY;
                out.nodes[0] = output;
                out.len = 1;
                out
            }
            Self::FfD { q, q_bar, .. }
            | Self::FfSr { q, q_bar, .. }
            | Self::FfJk { q, q_bar, .. }
            | Self::FfT { q, q_bar, .. } => {
                let mut out = OutputNodes::EMPTY;
                out.nodes[0] = q;
                out.nodes[1] = q_bar;
                out.len = 2;
                out
            }
            Self::SeqLatch8 { q: nodes, .. }
            | Self::SeqCounter8 { q: nodes, .. }
            | Self::IoInput8 { outputs: nodes, .. } => OutputNodes {
                nodes: [
                    nodes[0],
                    nodes[1],
                    nodes[2],
                    nodes[3],
                    nodes[4],
                    nodes[5],
                    nodes[6],
                    nodes[7],
                    NodeId(0),
                ],
                len: 8,
            },
            Self::ArithAdder8 { sum, cout, .. } => OutputNodes {
                nodes: [
                    sum[0], sum[1], sum[2], sum[3], sum[4], sum[5], sum[6], sum[7], cout,
                ],
                len: 9,
            },
            Self::IoLed { .. }
            | Self::Io7Seg { .. }
            | Self::IoColorLed { .. }
            | Self::IoScope8 { .. } => OutputNodes::EMPTY,
        }
    }
}
