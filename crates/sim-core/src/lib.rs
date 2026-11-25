#![forbid(unsafe_code)]

//! Pure zero-dependency digital circuit simulation core (`sim-core`).

pub mod engine;
pub mod netlist;
pub mod types;

pub use engine::SimEngine;

pub use netlist::{
    NetlistError, RawComponent, RawComponentParams, RawNetlist, RawPinBinding, ValidatedComponent,
    ValidatedNetlist,
};
pub use types::{
    BitWidth, ByteValue, ComponentId, ComponentKind, ComponentKindId, HalfPeriodTicks, InputKind,
    InputPayload, LoadMode, LogicLevel, NetlistGeneration, NodeCount, NodeId, OutputNodes,
    PinDirection, PinIndex, PokeOutcome, SchemaVersion, StepClockOutcome, Tick, TickCount,
    MAX_SAFE_COMPONENT_ID, SUPPORTED_SCHEMA_VERSION,
};
