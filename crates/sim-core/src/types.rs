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

/// Discriminant identifying each built-in component kind (`COMP-001`–`047`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ComponentKindId {
    GateNot,
    GateAnd,
    GateNand,
    GateOr,
    GateNor,
    GateXor,
    GateAnd4,
    GateAnd8,
    GateNor4,
    GateNor8,
    GateXnor,
    Mux2To1_1,
    Mux2To1_4,
    Mux2To1_8,
    Mux4To1_1,
    Mux4To1_4,
    FfD,
    FfSr,
    FfJk,
    FfT,
    SeqLatch8,
    SeqCounter8,
    SeqRollLatch8,
    ArithAdder8,
    ArithAlu8,
    MemRw64k,
    IoButton,
    IoSwitch,
    IoClock,
    IoInput8,
    IoLed,
    Io7Seg,
    IoColorLed,
    IoScope8,
    IoAsciiDisplay,
    IoDotMatrix16,
    SeqReg8,
    SeqReg4,
    SeqPc8,
    SeqRegfile4x8,
    SeqRing4,
    Dec2To4,
    Dec3To8,
    Mux4To1_8,
    Mux8To1_1,
    IoAsciiInput,
    IoConst1,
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
            "gate_and_4" => Some(Self::GateAnd4),
            "gate_and_8" => Some(Self::GateAnd8),
            "gate_nor_4" => Some(Self::GateNor4),
            "gate_nor_8" => Some(Self::GateNor8),
            "gate_xnor" => Some(Self::GateXnor),
            "mux_2to1_1" => Some(Self::Mux2To1_1),
            "mux_2to1_4" => Some(Self::Mux2To1_4),
            "mux_2to1_8" => Some(Self::Mux2To1_8),
            "mux_4to1_1" => Some(Self::Mux4To1_1),
            "mux_4to1_4" => Some(Self::Mux4To1_4),
            "ff_d" => Some(Self::FfD),
            "ff_sr" => Some(Self::FfSr),
            "ff_jk" => Some(Self::FfJk),
            "ff_t" => Some(Self::FfT),
            "seq_latch_8" => Some(Self::SeqLatch8),
            "seq_counter_8" => Some(Self::SeqCounter8),
            "seq_roll_latch_8" => Some(Self::SeqRollLatch8),
            "arith_adder_8" => Some(Self::ArithAdder8),
            "arith_alu_8" => Some(Self::ArithAlu8),
            "mem_rw_64k" => Some(Self::MemRw64k),
            "io_button" => Some(Self::IoButton),
            "io_switch" => Some(Self::IoSwitch),
            "io_clock" => Some(Self::IoClock),
            "io_input_8" => Some(Self::IoInput8),
            "io_led" => Some(Self::IoLed),
            "io_7seg" => Some(Self::Io7Seg),
            "io_color_led" => Some(Self::IoColorLed),
            "io_scope_8" => Some(Self::IoScope8),
            "io_ascii_display" => Some(Self::IoAsciiDisplay),
            "io_dot_matrix_16" => Some(Self::IoDotMatrix16),
            "seq_reg_8" => Some(Self::SeqReg8),
            "seq_reg_4" => Some(Self::SeqReg4),
            "seq_pc_8" => Some(Self::SeqPc8),
            "seq_regfile_4x8" => Some(Self::SeqRegfile4x8),
            "seq_ring_4" => Some(Self::SeqRing4),
            "dec_2to4" => Some(Self::Dec2To4),
            "dec_3to8" => Some(Self::Dec3To8),
            "mux_4to1_8" => Some(Self::Mux4To1_8),
            "mux_8to1_1" => Some(Self::Mux8To1_1),
            "io_ascii_input" => Some(Self::IoAsciiInput),
            "io_const_1" => Some(Self::IoConst1),
            _ => None,
        }
    }

    /// Returns the canonical wire `typeId` string (`COMPONENTS.md` `COMP-001`–`047`).
    #[must_use]
    pub const fn as_type_id(self) -> &'static str {
        match self {
            Self::GateNot => "gate_not",
            Self::GateAnd => "gate_and",
            Self::GateNand => "gate_nand",
            Self::GateOr => "gate_or",
            Self::GateNor => "gate_nor",
            Self::GateXor => "gate_xor",
            Self::GateAnd4 => "gate_and_4",
            Self::GateAnd8 => "gate_and_8",
            Self::GateNor4 => "gate_nor_4",
            Self::GateNor8 => "gate_nor_8",
            Self::GateXnor => "gate_xnor",
            Self::Mux2To1_1 => "mux_2to1_1",
            Self::Mux2To1_4 => "mux_2to1_4",
            Self::Mux2To1_8 => "mux_2to1_8",
            Self::Mux4To1_1 => "mux_4to1_1",
            Self::Mux4To1_4 => "mux_4to1_4",
            Self::FfD => "ff_d",
            Self::FfSr => "ff_sr",
            Self::FfJk => "ff_jk",
            Self::FfT => "ff_t",
            Self::SeqLatch8 => "seq_latch_8",
            Self::SeqCounter8 => "seq_counter_8",
            Self::SeqRollLatch8 => "seq_roll_latch_8",
            Self::ArithAdder8 => "arith_adder_8",
            Self::ArithAlu8 => "arith_alu_8",
            Self::MemRw64k => "mem_rw_64k",
            Self::IoButton => "io_button",
            Self::IoSwitch => "io_switch",
            Self::IoClock => "io_clock",
            Self::IoInput8 => "io_input_8",
            Self::IoLed => "io_led",
            Self::Io7Seg => "io_7seg",
            Self::IoColorLed => "io_color_led",
            Self::IoScope8 => "io_scope_8",
            Self::IoAsciiDisplay => "io_ascii_display",
            Self::IoDotMatrix16 => "io_dot_matrix_16",
            Self::SeqReg8 => "seq_reg_8",
            Self::SeqReg4 => "seq_reg_4",
            Self::SeqPc8 => "seq_pc_8",
            Self::SeqRegfile4x8 => "seq_regfile_4x8",
            Self::SeqRing4 => "seq_ring_4",
            Self::Dec2To4 => "dec_2to4",
            Self::Dec3To8 => "dec_3to8",
            Self::Mux4To1_8 => "mux_4to1_8",
            Self::Mux8To1_1 => "mux_8to1_1",
            Self::IoAsciiInput => "io_ascii_input",
            Self::IoConst1 => "io_const_1",
        }
    }

    /// Returns the exact expected input pin count for this component kind.
    #[must_use]
    pub const fn input_arity(self) -> u8 {
        match self {
            Self::IoButton
            | Self::IoSwitch
            | Self::IoClock
            | Self::IoInput8
            | Self::IoAsciiInput
            | Self::IoConst1 => 0,
            Self::GateNot | Self::IoLed => 1,
            Self::GateAnd
            | Self::GateNand
            | Self::GateOr
            | Self::GateNor
            | Self::GateXor
            | Self::GateXnor
            | Self::FfD
            | Self::FfT
            | Self::SeqCounter8 => 2,
            Self::Mux2To1_1 | Self::FfSr | Self::FfJk | Self::SeqRing4 | Self::Dec2To4 => 3,
            Self::GateAnd4 | Self::GateNor4 | Self::Dec3To8 => 4,
            Self::Mux4To1_1 => 6,
            Self::SeqReg4 => 7,
            Self::GateAnd8 | Self::GateNor8 | Self::Io7Seg | Self::IoColorLed | Self::IoScope8 => 8,
            Self::Mux2To1_4 | Self::SeqLatch8 => 9,
            Self::IoAsciiDisplay => 10,
            Self::IoDotMatrix16 | Self::SeqReg8 | Self::Mux8To1_1 => 11,
            Self::SeqPc8 => 12,
            Self::SeqRollLatch8 => 14,
            Self::Mux2To1_8 | Self::ArithAdder8 | Self::SeqRegfile4x8 => 17,
            Self::Mux4To1_4 => 18,
            Self::ArithAlu8 => 19,
            Self::MemRw64k => 26,
            Self::Mux4To1_8 => 34,
        }
    }

    /// Returns the exact expected output pin count for this component kind.
    #[must_use]
    pub const fn output_arity(self) -> u8 {
        match self {
            Self::IoLed
            | Self::Io7Seg
            | Self::IoColorLed
            | Self::IoScope8
            | Self::IoAsciiDisplay
            | Self::IoDotMatrix16 => 0,
            Self::GateNot
            | Self::GateAnd
            | Self::GateNand
            | Self::GateOr
            | Self::GateNor
            | Self::GateXor
            | Self::GateAnd4
            | Self::GateAnd8
            | Self::GateNor4
            | Self::GateNor8
            | Self::GateXnor
            | Self::Mux2To1_1
            | Self::Mux4To1_1
            | Self::Mux8To1_1
            | Self::IoButton
            | Self::IoSwitch
            | Self::IoClock
            | Self::IoConst1 => 1,
            Self::FfD | Self::FfSr | Self::FfJk | Self::FfT => 2,
            Self::Mux2To1_4 | Self::Mux4To1_4 | Self::SeqReg4 | Self::SeqRing4 | Self::Dec2To4 => 4,
            Self::Mux2To1_8
            | Self::SeqLatch8
            | Self::SeqCounter8
            | Self::MemRw64k
            | Self::IoInput8
            | Self::SeqReg8
            | Self::Dec3To8
            | Self::Mux4To1_8
            | Self::IoAsciiInput => 8,
            Self::SeqRollLatch8 | Self::ArithAdder8 | Self::SeqPc8 => 9,
            Self::ArithAlu8 => 12,
            Self::SeqRegfile4x8 => 16,
        }
    }

    /// Returns the ordered input pin names defined by `COMPONENTS.md`.
    #[must_use]
    pub const fn input_pin_names(self) -> &'static [&'static str] {
        match self {
            Self::GateNot | Self::IoLed => &["in"],
            Self::GateAnd
            | Self::GateNand
            | Self::GateOr
            | Self::GateNor
            | Self::GateXor
            | Self::GateXnor => &["a", "b"],
            Self::GateAnd4 | Self::GateNor4 => &["in0", "in1", "in2", "in3"],
            Self::GateAnd8 | Self::GateNor8 | Self::IoScope8 => {
                &["in0", "in1", "in2", "in3", "in4", "in5", "in6", "in7"]
            }
            Self::Mux2To1_1 => &["a", "b", "sel"],
            Self::Mux2To1_4 => &["a0", "a1", "a2", "a3", "b0", "b1", "b2", "b3", "sel"],
            Self::Mux2To1_8 => &[
                "a0", "a1", "a2", "a3", "a4", "a5", "a6", "a7", "b0", "b1", "b2", "b3", "b4", "b5",
                "b6", "b7", "sel",
            ],
            Self::Mux4To1_1 => &["a", "b", "c", "d", "sel0", "sel1"],
            Self::Mux4To1_4 => &[
                "a0", "a1", "a2", "a3", "b0", "b1", "b2", "b3", "c0", "c1", "c2", "c3", "d0", "d1",
                "d2", "d3", "sel0", "sel1",
            ],
            Self::Mux4To1_8 => &[
                "a0", "a1", "a2", "a3", "a4", "a5", "a6", "a7", "b0", "b1", "b2", "b3", "b4", "b5",
                "b6", "b7", "c0", "c1", "c2", "c3", "c4", "c5", "c6", "c7", "d0", "d1", "d2", "d3",
                "d4", "d5", "d6", "d7", "sel0", "sel1",
            ],
            Self::Mux8To1_1 => &[
                "in0", "in1", "in2", "in3", "in4", "in5", "in6", "in7", "sel0", "sel1", "sel2",
            ],
            Self::Dec2To4 => &["sel0", "sel1", "en"],
            Self::Dec3To8 => &["sel0", "sel1", "sel2", "en"],
            Self::FfD => &["d", "clk"],
            Self::FfSr => &["s", "clk", "r"],
            Self::FfJk => &["j", "clk", "k"],
            Self::FfT => &["t", "clk"],
            Self::SeqLatch8 => &["d0", "d1", "d2", "d3", "d4", "d5", "d6", "d7", "en"],
            Self::SeqCounter8 => &["clk", "rst"],
            Self::SeqRollLatch8 => &[
                "d0", "d1", "d2", "d3", "d4", "d5", "d6", "d7", "load", "dir", "cin", "thru_c",
                "clk", "rst",
            ],
            Self::SeqReg8 => &[
                "d0", "d1", "d2", "d3", "d4", "d5", "d6", "d7", "we", "clk", "rst",
            ],
            Self::SeqReg4 => &["d0", "d1", "d2", "d3", "we", "clk", "rst"],
            Self::SeqPc8 => &[
                "d0", "d1", "d2", "d3", "d4", "d5", "d6", "d7", "load", "inc", "clk", "rst",
            ],
            Self::SeqRegfile4x8 => &[
                "din0", "din1", "din2", "din3", "din4", "din5", "din6", "din7", "wa0", "wa1", "we",
                "ra0", "ra1", "rb0", "rb1", "clk", "rst",
            ],
            Self::SeqRing4 => &["clk", "halt", "rst"],
            Self::ArithAdder8 => &[
                "a0", "a1", "a2", "a3", "a4", "a5", "a6", "a7", "b0", "b1", "b2", "b3", "b4", "b5",
                "b6", "b7", "cin",
            ],
            Self::ArithAlu8 => &[
                "a0", "a1", "a2", "a3", "a4", "a5", "a6", "a7", "b0", "b1", "b2", "b3", "b4", "b5",
                "b6", "b7", "op0", "op1", "op2",
            ],
            Self::MemRw64k => &[
                "a0", "a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8", "a9", "a10", "a11", "a12",
                "a13", "a14", "a15", "din0", "din1", "din2", "din3", "din4", "din5", "din6",
                "din7", "rw", "clk",
            ],
            Self::Io7Seg => &["a", "b", "c", "d", "e", "f", "g", "dp"],
            Self::IoColorLed => &["b0", "b1", "g0", "g1", "g2", "r0", "r1", "r2"],
            Self::IoAsciiDisplay => &["d0", "d1", "d2", "d3", "d4", "d5", "d6", "d7", "clk", "rst"],
            Self::IoDotMatrix16 => &[
                "a0", "a1", "a2", "a3", "a4", "a5", "a6", "a7", "val", "clk", "rst",
            ],
            Self::IoButton
            | Self::IoSwitch
            | Self::IoClock
            | Self::IoInput8
            | Self::IoAsciiInput
            | Self::IoConst1 => &[],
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
            | Self::GateAnd4
            | Self::GateAnd8
            | Self::GateNor4
            | Self::GateNor8
            | Self::GateXnor
            | Self::Mux2To1_1
            | Self::Mux4To1_1
            | Self::Mux8To1_1
            | Self::IoButton
            | Self::IoSwitch
            | Self::IoClock
            | Self::IoConst1 => &["out"],
            Self::Mux2To1_4 | Self::Mux4To1_4 => &["out0", "out1", "out2", "out3"],
            Self::Mux2To1_8 | Self::Mux4To1_8 => &[
                "out0", "out1", "out2", "out3", "out4", "out5", "out6", "out7",
            ],
            Self::Dec2To4 => &["y0", "y1", "y2", "y3"],
            Self::Dec3To8 => &["y0", "y1", "y2", "y3", "y4", "y5", "y6", "y7"],
            Self::FfD | Self::FfSr | Self::FfJk | Self::FfT => &["q", "q_bar"],
            Self::SeqReg4 => &["q0", "q1", "q2", "q3"],
            Self::SeqRing4 => &["t0", "t1", "t2", "t3"],
            Self::SeqLatch8 | Self::SeqCounter8 | Self::SeqReg8 => {
                &["q0", "q1", "q2", "q3", "q4", "q5", "q6", "q7"]
            }
            Self::SeqRollLatch8 | Self::SeqPc8 => {
                &["q0", "q1", "q2", "q3", "q4", "q5", "q6", "q7", "cout"]
            }
            Self::SeqRegfile4x8 => &[
                "qa0", "qa1", "qa2", "qa3", "qa4", "qa5", "qa6", "qa7", "qb0", "qb1", "qb2", "qb3",
                "qb4", "qb5", "qb6", "qb7",
            ],
            Self::ArithAdder8 => &[
                "sum0", "sum1", "sum2", "sum3", "sum4", "sum5", "sum6", "sum7", "cout",
            ],
            Self::ArithAlu8 => &[
                "out0", "out1", "out2", "out3", "out4", "out5", "out6", "out7", "zero", "carry",
                "neg", "ovf",
            ],
            Self::MemRw64k => &[
                "dout0", "dout1", "dout2", "dout3", "dout4", "dout5", "dout6", "dout7",
            ],
            Self::IoInput8 | Self::IoAsciiInput => &[
                "out0", "out1", "out2", "out3", "out4", "out5", "out6", "out7",
            ],
            Self::IoLed
            | Self::Io7Seg
            | Self::IoColorLed
            | Self::IoScope8
            | Self::IoAsciiDisplay
            | Self::IoDotMatrix16 => &[],
        }
    }
}

/// Maximum number of discrete 1-bit output pins on any built-in component (`seq_regfile_4x8` has 16).
pub const MAX_COMPONENT_OUTPUTS: usize = 16;

/// Zero-allocation stack container holding up to 16 component output `NodeId`s in pin-index order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct OutputNodes {
    nodes: [NodeId; MAX_COMPONENT_OUTPUTS],
    len: u8,
}

impl OutputNodes {
    const EMPTY: Self = Self {
        nodes: [NodeId(0); MAX_COMPONENT_OUTPUTS],
        len: 0,
    };

    const fn from_1(n0: NodeId) -> Self {
        let mut out = Self::EMPTY;
        out.nodes[0] = n0;
        out.len = 1;
        out
    }

    const fn from_2(n0: NodeId, n1: NodeId) -> Self {
        let mut out = Self::EMPTY;
        out.nodes[0] = n0;
        out.nodes[1] = n1;
        out.len = 2;
        out
    }

    const fn from_4(n: [NodeId; 4]) -> Self {
        let mut out = Self::EMPTY;
        out.nodes[0] = n[0];
        out.nodes[1] = n[1];
        out.nodes[2] = n[2];
        out.nodes[3] = n[3];
        out.len = 4;
        out
    }

    const fn from_8(n: [NodeId; 8]) -> Self {
        let mut out = Self::EMPTY;
        out.nodes[0] = n[0];
        out.nodes[1] = n[1];
        out.nodes[2] = n[2];
        out.nodes[3] = n[3];
        out.nodes[4] = n[4];
        out.nodes[5] = n[5];
        out.nodes[6] = n[6];
        out.nodes[7] = n[7];
        out.len = 8;
        out
    }

    const fn from_9(n: [NodeId; 8], last: NodeId) -> Self {
        let mut out = Self::from_8(n);
        out.nodes[8] = last;
        out.len = 9;
        out
    }

    const fn from_12(n: [NodeId; 8], n8: NodeId, n9: NodeId, n10: NodeId, n11: NodeId) -> Self {
        let mut out = Self::from_8(n);
        out.nodes[8] = n8;
        out.nodes[9] = n9;
        out.nodes[10] = n10;
        out.nodes[11] = n11;
        out.len = 12;
        out
    }

    /// Constructs an `OutputNodes` containing 16 output `NodeId`s in pin-index order.
    #[must_use]
    pub const fn from_16(n: [NodeId; 16]) -> Self {
        Self { nodes: n, len: 16 }
    }

    /// Returns the populated output `NodeId`s in pin-index order.
    #[must_use]
    pub fn as_slice(&self) -> &[NodeId] {
        self.nodes.get(..usize::from(self.len)).unwrap_or(&[])
    }

    /// Returns the number of output `NodeId`s (`0..=16`).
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

/// Zero-based index into the engine's deterministic VRAM region table (`IPC_PROTOCOL.md` §5.6).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct VramSlot(pub u32);

/// Pixel encoding for a peripheral VRAM region (`IPC_PROTOCOL.md` §5.6).
#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum VramPixelFormat {
    R8Unorm = 1,
    Rgba8Unorm = 2,
}

impl VramPixelFormat {
    /// Returns the wire `PIXEL_FORMAT` `u16` discriminant (`1 = R8_UNORM`, `2 = RGBA8_UNORM`).
    #[must_use]
    pub const fn as_u16(self) -> u16 {
        match self {
            Self::R8Unorm => 1,
            Self::Rgba8Unorm => 2,
        }
    }
}

/// Immutable descriptor for an active VRAM-backed peripheral (`IPC_PROTOCOL.md` §5.6).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct VramRegionInfo {
    pub component_id: ComponentId,
    pub width: u16,
    pub height: u16,
    pub pixel_format: VramPixelFormat,
    pub stride_bytes: u16,
    pub byte_length: u32,
}

/// Dirty-frame indicator returned by `SimEngine::take_vram_dirty`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum VramDirtyState {
    Clean,
    Dirty,
}

impl VramDirtyState {
    /// Returns `true` iff the VRAM buffer changed since the last read.
    #[must_use]
    pub const fn is_dirty(self) -> bool {
        match self {
            Self::Clean => false,
            Self::Dirty => true,
        }
    }
}

/// Validated byte address (`0..=65535`) inside a 64 KiB `mem_rw_64k` image (`COMP-035`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct MemoryOffset(pub u16);

/// Validated non-empty initial byte chunk for `mem_rw_64k` (`1..=65536` bytes within `0..65536`).
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct MemoryChunk {
    offset: MemoryOffset,
    data: Vec<u8>,
}

impl MemoryChunk {
    /// Constructs a `MemoryChunk`, returning `None` if `data` is empty or `offset + data.len() > 65536`.
    #[must_use]
    pub fn new(offset: MemoryOffset, data: Vec<u8>) -> Option<Self> {
        if data.is_empty() || usize::from(offset.0).saturating_add(data.len()) > 65_536 {
            return None;
        }
        Some(Self { offset, data })
    }

    /// Returns the starting byte offset (`0..=65535`).
    #[must_use]
    pub const fn offset(&self) -> MemoryOffset {
        self.offset
    }

    /// Returns the non-empty chunk byte slice.
    #[must_use]
    pub fn data(&self) -> &[u8] {
        &self.data
    }
}

/// Failure returned by `SimEngine::copy_memory_slice` and `write_memory_slice`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MemoryAccessError {
    ComponentNotFound { component_id: ComponentId },
    NotAMemoryComponent { component_id: ComponentId },
    EmptySlice,
    OutOfBounds { offset: MemoryOffset, length: usize },
}

impl fmt::Display for MemoryAccessError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ComponentNotFound { component_id } => {
                write!(f, "memory component #{} was not found", component_id.0)
            }
            Self::NotAMemoryComponent { component_id } => {
                write!(
                    f,
                    "component #{} is not a mem_rw_64k memory",
                    component_id.0
                )
            }
            Self::EmptySlice => f.write_str("memory slice length must be >= 1"),
            Self::OutOfBounds { offset, length } => write!(
                f,
                "memory slice [{}..{}) exceeds 65536-byte address space",
                offset.0,
                usize::from(offset.0).saturating_add(*length)
            ),
        }
    }
}

impl std::error::Error for MemoryAccessError {}

/// Validated component kind carrying its proven pin `NodeId`s and parameters (`STYLE-RS-004`, `STYLE-RS-005`).
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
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
    GateAnd4 {
        inputs: [NodeId; 4],
        output: NodeId,
    },
    GateAnd8 {
        inputs: [NodeId; 8],
        output: NodeId,
    },
    GateNor4 {
        inputs: [NodeId; 4],
        output: NodeId,
    },
    GateNor8 {
        inputs: [NodeId; 8],
        output: NodeId,
    },
    GateXnor {
        a: NodeId,
        b: NodeId,
        output: NodeId,
    },
    Mux2To1_1 {
        a: NodeId,
        b: NodeId,
        sel: NodeId,
        output: NodeId,
    },
    Mux2To1_4 {
        a: [NodeId; 4],
        b: [NodeId; 4],
        sel: NodeId,
        outputs: [NodeId; 4],
    },
    Mux2To1_8 {
        a: [NodeId; 8],
        b: [NodeId; 8],
        sel: NodeId,
        outputs: [NodeId; 8],
    },
    Mux4To1_1 {
        a: NodeId,
        b: NodeId,
        c: NodeId,
        d: NodeId,
        sel0: NodeId,
        sel1: NodeId,
        output: NodeId,
    },
    Mux4To1_4 {
        a: [NodeId; 4],
        b: [NodeId; 4],
        c: [NodeId; 4],
        d: [NodeId; 4],
        sel0: NodeId,
        sel1: NodeId,
        outputs: [NodeId; 4],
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
    SeqRollLatch8 {
        d: [NodeId; 8],
        load: NodeId,
        dir: NodeId,
        cin: NodeId,
        thru_c: NodeId,
        clk: NodeId,
        rst: NodeId,
        q: [NodeId; 8],
        cout: NodeId,
    },
    ArithAdder8 {
        a: [NodeId; 8],
        b: [NodeId; 8],
        cin: NodeId,
        sum: [NodeId; 8],
        cout: NodeId,
    },
    ArithAlu8 {
        a: [NodeId; 8],
        b: [NodeId; 8],
        op: [NodeId; 3],
        out: [NodeId; 8],
        zero: NodeId,
        carry: NodeId,
        neg: NodeId,
        ovf: NodeId,
    },
    MemRw64k {
        addr: [NodeId; 16],
        din: [NodeId; 8],
        rw: NodeId,
        clk: NodeId,
        dout: [NodeId; 8],
        read_only: bool,
        initial_chunks: Vec<MemoryChunk>,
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
    IoAsciiDisplay {
        d: [NodeId; 8],
        clk: NodeId,
        rst: NodeId,
    },
    IoDotMatrix16 {
        a: [NodeId; 8],
        val: NodeId,
        clk: NodeId,
        rst: NodeId,
    },
    SeqReg8 {
        d: [NodeId; 8],
        we: NodeId,
        clk: NodeId,
        rst: NodeId,
        q: [NodeId; 8],
    },
    SeqReg4 {
        d: [NodeId; 4],
        we: NodeId,
        clk: NodeId,
        rst: NodeId,
        q: [NodeId; 4],
    },
    SeqPc8 {
        d: [NodeId; 8],
        load: NodeId,
        inc: NodeId,
        clk: NodeId,
        rst: NodeId,
        q: [NodeId; 8],
        cout: NodeId,
    },
    SeqRegfile4x8 {
        din: [NodeId; 8],
        wa: [NodeId; 2],
        we: NodeId,
        ra: [NodeId; 2],
        rb: [NodeId; 2],
        clk: NodeId,
        rst: NodeId,
        qa: [NodeId; 8],
        qb: [NodeId; 8],
    },
    SeqRing4 {
        clk: NodeId,
        halt: NodeId,
        rst: NodeId,
        t: [NodeId; 4],
    },
    Dec2To4 {
        sel: [NodeId; 2],
        en: NodeId,
        y: [NodeId; 4],
    },
    Dec3To8 {
        sel: [NodeId; 3],
        en: NodeId,
        y: [NodeId; 8],
    },
    Mux4To1_8 {
        a: [NodeId; 8],
        b: [NodeId; 8],
        c: [NodeId; 8],
        d: [NodeId; 8],
        sel0: NodeId,
        sel1: NodeId,
        outputs: [NodeId; 8],
    },
    Mux8To1_1 {
        ins: [NodeId; 8],
        sel: [NodeId; 3],
        output: NodeId,
    },
    IoAsciiInput {
        outputs: [NodeId; 8],
        default_value: ByteValue,
    },
    IoConst1 {
        output: NodeId,
    },
}

impl ComponentKind {
    /// Returns the discriminant `ComponentKindId` for identity/type matching across hot-reloads.
    #[must_use]
    pub const fn kind_id(&self) -> ComponentKindId {
        match self {
            Self::GateNot { .. } => ComponentKindId::GateNot,
            Self::GateAnd { .. } => ComponentKindId::GateAnd,
            Self::GateNand { .. } => ComponentKindId::GateNand,
            Self::GateOr { .. } => ComponentKindId::GateOr,
            Self::GateNor { .. } => ComponentKindId::GateNor,
            Self::GateXor { .. } => ComponentKindId::GateXor,
            Self::GateAnd4 { .. } => ComponentKindId::GateAnd4,
            Self::GateAnd8 { .. } => ComponentKindId::GateAnd8,
            Self::GateNor4 { .. } => ComponentKindId::GateNor4,
            Self::GateNor8 { .. } => ComponentKindId::GateNor8,
            Self::GateXnor { .. } => ComponentKindId::GateXnor,
            Self::Mux2To1_1 { .. } => ComponentKindId::Mux2To1_1,
            Self::Mux2To1_4 { .. } => ComponentKindId::Mux2To1_4,
            Self::Mux2To1_8 { .. } => ComponentKindId::Mux2To1_8,
            Self::Mux4To1_1 { .. } => ComponentKindId::Mux4To1_1,
            Self::Mux4To1_4 { .. } => ComponentKindId::Mux4To1_4,
            Self::FfD { .. } => ComponentKindId::FfD,
            Self::FfSr { .. } => ComponentKindId::FfSr,
            Self::FfJk { .. } => ComponentKindId::FfJk,
            Self::FfT { .. } => ComponentKindId::FfT,
            Self::SeqLatch8 { .. } => ComponentKindId::SeqLatch8,
            Self::SeqCounter8 { .. } => ComponentKindId::SeqCounter8,
            Self::SeqRollLatch8 { .. } => ComponentKindId::SeqRollLatch8,
            Self::ArithAdder8 { .. } => ComponentKindId::ArithAdder8,
            Self::ArithAlu8 { .. } => ComponentKindId::ArithAlu8,
            Self::MemRw64k { .. } => ComponentKindId::MemRw64k,
            Self::IoButton { .. } => ComponentKindId::IoButton,
            Self::IoSwitch { .. } => ComponentKindId::IoSwitch,
            Self::IoClock { .. } => ComponentKindId::IoClock,
            Self::IoInput8 { .. } => ComponentKindId::IoInput8,
            Self::IoLed { .. } => ComponentKindId::IoLed,
            Self::Io7Seg { .. } => ComponentKindId::Io7Seg,
            Self::IoColorLed { .. } => ComponentKindId::IoColorLed,
            Self::IoScope8 { .. } => ComponentKindId::IoScope8,
            Self::IoAsciiDisplay { .. } => ComponentKindId::IoAsciiDisplay,
            Self::IoDotMatrix16 { .. } => ComponentKindId::IoDotMatrix16,
            Self::SeqReg8 { .. } => ComponentKindId::SeqReg8,
            Self::SeqReg4 { .. } => ComponentKindId::SeqReg4,
            Self::SeqPc8 { .. } => ComponentKindId::SeqPc8,
            Self::SeqRegfile4x8 { .. } => ComponentKindId::SeqRegfile4x8,
            Self::SeqRing4 { .. } => ComponentKindId::SeqRing4,
            Self::Dec2To4 { .. } => ComponentKindId::Dec2To4,
            Self::Dec3To8 { .. } => ComponentKindId::Dec3To8,
            Self::Mux4To1_8 { .. } => ComponentKindId::Mux4To1_8,
            Self::Mux8To1_1 { .. } => ComponentKindId::Mux8To1_1,
            Self::IoAsciiInput { .. } => ComponentKindId::IoAsciiInput,
            Self::IoConst1 { .. } => ComponentKindId::IoConst1,
        }
    }

    /// Returns the canonical wire `typeId` string for this component.
    #[must_use]
    pub const fn as_type_id(&self) -> &'static str {
        self.kind_id().as_type_id()
    }

    /// Visits every driven output `NodeId` of this component in pin-index order without heap allocation.
    pub fn for_each_output_node(&self, mut visit: impl FnMut(NodeId)) {
        match *self {
            Self::GateNot { output, .. }
            | Self::GateAnd { output, .. }
            | Self::GateNand { output, .. }
            | Self::GateOr { output, .. }
            | Self::GateNor { output, .. }
            | Self::GateXor { output, .. }
            | Self::GateAnd4 { output, .. }
            | Self::GateAnd8 { output, .. }
            | Self::GateNor4 { output, .. }
            | Self::GateNor8 { output, .. }
            | Self::GateXnor { output, .. }
            | Self::Mux2To1_1 { output, .. }
            | Self::Mux4To1_1 { output, .. }
            | Self::Mux8To1_1 { output, .. }
            | Self::IoButton { output }
            | Self::IoSwitch { output, .. }
            | Self::IoClock { output, .. }
            | Self::IoConst1 { output } => visit(output),
            Self::FfD { q, q_bar, .. }
            | Self::FfSr { q, q_bar, .. }
            | Self::FfJk { q, q_bar, .. }
            | Self::FfT { q, q_bar, .. } => {
                visit(q);
                visit(q_bar);
            }
            Self::Mux2To1_4 { outputs: nodes, .. }
            | Self::Mux4To1_4 { outputs: nodes, .. }
            | Self::SeqReg4 { q: nodes, .. }
            | Self::SeqRing4 { t: nodes, .. }
            | Self::Dec2To4 { y: nodes, .. } => {
                for node in nodes {
                    visit(node);
                }
            }
            Self::Mux2To1_8 { outputs: nodes, .. }
            | Self::Mux4To1_8 { outputs: nodes, .. }
            | Self::SeqLatch8 { q: nodes, .. }
            | Self::SeqCounter8 { q: nodes, .. }
            | Self::SeqReg8 { q: nodes, .. }
            | Self::Dec3To8 { y: nodes, .. }
            | Self::MemRw64k { dout: nodes, .. }
            | Self::IoInput8 { outputs: nodes, .. }
            | Self::IoAsciiInput { outputs: nodes, .. } => {
                for node in nodes {
                    visit(node);
                }
            }
            Self::SeqRollLatch8 { q, cout, .. } | Self::SeqPc8 { q, cout, .. } => {
                for node in q {
                    visit(node);
                }
                visit(cout);
            }
            Self::ArithAdder8 { sum, cout, .. } => {
                for node in sum {
                    visit(node);
                }
                visit(cout);
            }
            Self::ArithAlu8 {
                out,
                zero,
                carry,
                neg,
                ovf,
                ..
            } => {
                for node in out {
                    visit(node);
                }
                visit(zero);
                visit(carry);
                visit(neg);
                visit(ovf);
            }
            Self::SeqRegfile4x8 { qa, qb, .. } => {
                for node in qa {
                    visit(node);
                }
                for node in qb {
                    visit(node);
                }
            }
            Self::IoLed { .. }
            | Self::Io7Seg { .. }
            | Self::IoColorLed { .. }
            | Self::IoScope8 { .. }
            | Self::IoAsciiDisplay { .. }
            | Self::IoDotMatrix16 { .. } => {}
        }
    }

    /// Returns all driven output `NodeId`s in pin-index order in a stack-allocated `OutputNodes`.
    #[must_use]
    pub const fn output_nodes(&self) -> OutputNodes {
        match *self {
            Self::GateNot { output, .. }
            | Self::GateAnd { output, .. }
            | Self::GateNand { output, .. }
            | Self::GateOr { output, .. }
            | Self::GateNor { output, .. }
            | Self::GateXor { output, .. }
            | Self::GateAnd4 { output, .. }
            | Self::GateAnd8 { output, .. }
            | Self::GateNor4 { output, .. }
            | Self::GateNor8 { output, .. }
            | Self::GateXnor { output, .. }
            | Self::Mux2To1_1 { output, .. }
            | Self::Mux4To1_1 { output, .. }
            | Self::Mux8To1_1 { output, .. }
            | Self::IoButton { output }
            | Self::IoSwitch { output, .. }
            | Self::IoClock { output, .. }
            | Self::IoConst1 { output } => OutputNodes::from_1(output),
            Self::FfD { q, q_bar, .. }
            | Self::FfSr { q, q_bar, .. }
            | Self::FfJk { q, q_bar, .. }
            | Self::FfT { q, q_bar, .. } => OutputNodes::from_2(q, q_bar),
            Self::Mux2To1_4 { outputs: nodes, .. }
            | Self::Mux4To1_4 { outputs: nodes, .. }
            | Self::SeqReg4 { q: nodes, .. }
            | Self::SeqRing4 { t: nodes, .. }
            | Self::Dec2To4 { y: nodes, .. } => OutputNodes::from_4(nodes),
            Self::Mux2To1_8 { outputs: nodes, .. }
            | Self::Mux4To1_8 { outputs: nodes, .. }
            | Self::SeqLatch8 { q: nodes, .. }
            | Self::SeqCounter8 { q: nodes, .. }
            | Self::SeqReg8 { q: nodes, .. }
            | Self::Dec3To8 { y: nodes, .. }
            | Self::MemRw64k { dout: nodes, .. }
            | Self::IoInput8 { outputs: nodes, .. }
            | Self::IoAsciiInput { outputs: nodes, .. } => OutputNodes::from_8(nodes),
            Self::SeqRollLatch8 { q, cout, .. } | Self::SeqPc8 { q, cout, .. } => {
                OutputNodes::from_9(q, cout)
            }
            Self::ArithAdder8 { sum, cout, .. } => OutputNodes::from_9(sum, cout),
            Self::ArithAlu8 {
                out,
                zero,
                carry,
                neg,
                ovf,
                ..
            } => OutputNodes::from_12(out, zero, carry, neg, ovf),
            Self::SeqRegfile4x8 { qa, qb, .. } => OutputNodes::from_16([
                qa[0], qa[1], qa[2], qa[3], qa[4], qa[5], qa[6], qa[7], qb[0], qb[1], qb[2], qb[3],
                qb[4], qb[5], qb[6], qb[7],
            ]),
            Self::IoLed { .. }
            | Self::Io7Seg { .. }
            | Self::IoColorLed { .. }
            | Self::IoScope8 { .. }
            | Self::IoAsciiDisplay { .. }
            | Self::IoDotMatrix16 { .. } => OutputNodes::EMPTY,
        }
    }
}
