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
}

impl InputKind {
    /// Decodes a wire `InputKind` byte (`1 = ButtonSet`, `2 = SwitchSet`).
    #[must_use]
    pub const fn from_u8(raw: u8) -> Option<Self> {
        match raw {
            1 => Some(Self::ButtonSet),
            2 => Some(Self::SwitchSet),
            _ => None,
        }
    }

    /// Encodes this `InputKind` as its wire `u8` tag.
    #[must_use]
    pub const fn as_u8(self) -> u8 {
        match self {
            Self::ButtonSet => 1,
            Self::SwitchSet => 2,
        }
    }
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

/// Discriminant identifying each built-in component kind (`COMP-001`–`010`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ComponentKindId {
    GateNot,
    GateAnd,
    GateNand,
    GateOr,
    GateNor,
    GateXor,
    IoButton,
    IoSwitch,
    IoClock,
    IoLed,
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
            "io_button" => Some(Self::IoButton),
            "io_switch" => Some(Self::IoSwitch),
            "io_clock" => Some(Self::IoClock),
            "io_led" => Some(Self::IoLed),
            _ => None,
        }
    }

    /// Returns the canonical wire `typeId` string (`COMPONENTS.md` `COMP-001`–`010`).
    #[must_use]
    pub const fn as_type_id(self) -> &'static str {
        match self {
            Self::GateNot => "gate_not",
            Self::GateAnd => "gate_and",
            Self::GateNand => "gate_nand",
            Self::GateOr => "gate_or",
            Self::GateNor => "gate_nor",
            Self::GateXor => "gate_xor",
            Self::IoButton => "io_button",
            Self::IoSwitch => "io_switch",
            Self::IoClock => "io_clock",
            Self::IoLed => "io_led",
        }
    }

    /// Returns the exact expected input pin count for this component kind.
    #[must_use]
    pub const fn input_arity(self) -> u8 {
        match self {
            Self::GateNot | Self::IoLed => 1,
            Self::GateAnd | Self::GateNand | Self::GateOr | Self::GateNor | Self::GateXor => 2,
            Self::IoButton | Self::IoSwitch | Self::IoClock => 0,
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
            Self::IoLed => 0,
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
            Self::IoButton | Self::IoSwitch | Self::IoClock => &[],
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
            Self::IoLed => &[],
        }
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
    IoLed {
        input: NodeId,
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
            Self::IoButton { .. } => ComponentKindId::IoButton,
            Self::IoSwitch { .. } => ComponentKindId::IoSwitch,
            Self::IoClock { .. } => ComponentKindId::IoClock,
            Self::IoLed { .. } => ComponentKindId::IoLed,
        }
    }

    /// Returns the canonical wire `typeId` string for this component.
    #[must_use]
    pub const fn as_type_id(self) -> &'static str {
        self.kind_id().as_type_id()
    }

    /// Returns the driven output `NodeId`, or `None` for observational sinks (`IoLed`).
    #[must_use]
    pub const fn output_node(self) -> Option<NodeId> {
        match self {
            Self::GateNot { output, .. }
            | Self::GateAnd { output, .. }
            | Self::GateNand { output, .. }
            | Self::GateOr { output, .. }
            | Self::GateNor { output, .. }
            | Self::GateXor { output, .. }
            | Self::IoButton { output }
            | Self::IoSwitch { output, .. }
            | Self::IoClock { output, .. } => Some(output),
            Self::IoLed { .. } => None,
        }
    }
}
