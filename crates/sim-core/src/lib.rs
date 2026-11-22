#![forbid(unsafe_code)]

//! Pure zero-dependency digital circuit simulation core (`sim-core`).

use std::num::NonZeroU64;

/// Maximum valid `ComponentId` (`(1 << 53) - 1 == 9_007_199_254_740_991`, matching JS `Number.MAX_SAFE_INTEGER`).
pub const MAX_SAFE_COMPONENT_ID: u64 = (1_u64 << 53) - 1;

/// Dense `0..node_count - 1` index into the 1-bit simulation node array.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct NodeId(pub u32);

/// Stable monotonic component identity (`1..=MAX_SAFE_COMPONENT_ID`, proven by `ValidatedNetlist`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct ComponentId(pub u64);

/// Component-local input or output pin slot index.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct PinIndex(pub u8);

/// Discrete simulation timestamp (`1 tick == 1 primitive gate propagation delay`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Tick(pub u64);

/// Validated non-zero clock half-period in simulation ticks (`period == 2 * half_period`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct HalfPeriodTicks(pub NonZeroU64);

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
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn logic_level_inverts_exhaustively() {
        assert_eq!(LogicLevel::Low.invert(), LogicLevel::High);
        assert_eq!(LogicLevel::High.invert(), LogicLevel::Low);
        assert_eq!(MAX_SAFE_COMPONENT_ID, 9_007_199_254_740_991);
    }
}
