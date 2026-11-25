//! Untrusted raw netlist DTOs and construction-time validation (`STYLE-RS-004`).

use std::collections::{HashMap, HashSet};
use std::fmt;

use crate::types::{
    BitWidth, ByteValue, ComponentId, ComponentKind, ComponentKindId, HalfPeriodTicks, LogicLevel,
    NetlistGeneration, NodeCount, NodeId, PinDirection, PinIndex, SchemaVersion,
    SUPPORTED_SCHEMA_VERSION,
};

/// Untrusted wire-level pin binding (`bitWidth` + LSB-first `nodes`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawPinBinding {
    pub bit_width: u32,
    pub nodes: Vec<u32>,
}

/// Untrusted wire-level component parameter bag.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RawComponentParams {
    pub default_state: Option<u8>,
    pub half_period_ticks: Option<u64>,
    pub value: Option<u64>,
}

/// Untrusted wire-level component descriptor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawComponent {
    pub id: u64,
    pub type_id: String,
    pub inputs: Vec<RawPinBinding>,
    pub outputs: Vec<RawPinBinding>,
    pub params: RawComponentParams,
}

/// Untrusted wire-level flattened netlist (`IPC_PROTOCOL.md` §3.1).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawNetlist {
    pub schema_version: u32,
    pub netlist_generation: u32,
    pub node_count: u32,
    pub components: Vec<RawComponent>,
}

/// Validation failure proving why a `RawNetlist` cannot be converted into `ValidatedNetlist` (`IPC_PROTOCOL.md` §3.3).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NetlistError {
    UnsupportedSchemaVersion {
        found: u32,
    },
    InvalidComponentId {
        raw_id: u64,
    },
    DuplicateComponentId {
        component_id: ComponentId,
    },
    UnknownComponentType {
        component_id: ComponentId,
        type_id: String,
    },
    InvalidPinArity {
        component_id: ComponentId,
        direction: PinDirection,
        expected: usize,
        found: usize,
    },
    UnsupportedBitWidth {
        component_id: ComponentId,
        pin: PinIndex,
        found_bit_width: u32,
        found_nodes: usize,
    },
    NodeOutOfBounds {
        component_id: ComponentId,
        node_id: u32,
        node_count: u32,
    },
    MultiDriverNode {
        node_id: NodeId,
        first_driver: ComponentId,
        second_driver: ComponentId,
    },
    InvalidParam {
        component_id: Option<ComponentId>,
        param: &'static str,
        reason: String,
    },
}

impl NetlistError {
    /// Returns the stable `NetlistDiagnosticKind` string matching `IPC_PROTOCOL.md` §3.3.
    #[must_use]
    pub const fn diagnostic_kind(&self) -> &'static str {
        match self {
            Self::UnsupportedSchemaVersion { .. } => "UnsupportedSchemaVersion",
            Self::InvalidComponentId { .. } => "InvalidComponentId",
            Self::DuplicateComponentId { .. } => "DuplicateComponentId",
            Self::UnknownComponentType { .. } => "UnknownComponentType",
            Self::InvalidPinArity { .. } => "InvalidPinArity",
            Self::UnsupportedBitWidth { .. } => "UnsupportedBitWidth",
            Self::NodeOutOfBounds { .. } => "NodeOutOfBounds",
            Self::MultiDriverNode { .. } => "MultiDriverNode",
            Self::InvalidParam { .. } => "InvalidParam",
        }
    }

    /// Returns the primary offending `ComponentId`, if any (`None` for header/invalid-ID failures).
    #[must_use]
    pub const fn component_id(&self) -> Option<ComponentId> {
        match self {
            Self::UnsupportedSchemaVersion { .. } | Self::InvalidComponentId { .. } => None,
            Self::DuplicateComponentId { component_id }
            | Self::UnknownComponentType { component_id, .. }
            | Self::InvalidPinArity { component_id, .. }
            | Self::UnsupportedBitWidth { component_id, .. }
            | Self::NodeOutOfBounds { component_id, .. } => Some(*component_id),
            Self::MultiDriverNode { first_driver, .. } => Some(*first_driver),
            Self::InvalidParam { component_id, .. } => *component_id,
        }
    }

    /// Returns the second driver `ComponentId` for `MultiDriverNode` contention diagnostics.
    #[must_use]
    pub const fn secondary_component_id(&self) -> Option<ComponentId> {
        match self {
            Self::MultiDriverNode { second_driver, .. } => Some(*second_driver),
            Self::UnsupportedSchemaVersion { .. }
            | Self::InvalidComponentId { .. }
            | Self::DuplicateComponentId { .. }
            | Self::UnknownComponentType { .. }
            | Self::InvalidPinArity { .. }
            | Self::UnsupportedBitWidth { .. }
            | Self::NodeOutOfBounds { .. }
            | Self::InvalidParam { .. } => None,
        }
    }

    /// Returns the offending `NodeId` raw index when applicable (`NodeOutOfBounds` or `MultiDriverNode`).
    #[must_use]
    pub const fn node_id(&self) -> Option<u32> {
        match self {
            Self::NodeOutOfBounds { node_id, .. } => Some(*node_id),
            Self::MultiDriverNode { node_id, .. } => Some(node_id.0),
            Self::UnsupportedSchemaVersion { .. }
            | Self::InvalidComponentId { .. }
            | Self::DuplicateComponentId { .. }
            | Self::UnknownComponentType { .. }
            | Self::InvalidPinArity { .. }
            | Self::UnsupportedBitWidth { .. }
            | Self::InvalidParam { .. } => None,
        }
    }
}

impl fmt::Display for NetlistError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnsupportedSchemaVersion { found } => write!(
                f,
                "unsupported netlist schemaVersion {found} (expected {})",
                SUPPORTED_SCHEMA_VERSION.0
            ),
            Self::InvalidComponentId { raw_id } => {
                write!(f, "invalid ComponentId {raw_id} (must be in 1..=2^53-1)")
            }
            Self::DuplicateComponentId { component_id } => {
                write!(f, "duplicate ComponentId #{}", component_id.0)
            }
            Self::UnknownComponentType {
                component_id,
                type_id,
            } => write!(
                f,
                "unknown component typeId \"{type_id}\" on component #{}",
                component_id.0
            ),
            Self::InvalidPinArity {
                component_id,
                direction,
                expected,
                found,
            } => write!(
                f,
                "component #{} expected {expected} {direction} pin(s), found {found}",
                component_id.0
            ),
            Self::UnsupportedBitWidth {
                component_id,
                pin,
                found_bit_width,
                found_nodes,
            } => write!(
                f,
                "component #{} pin {} has unsupported bitWidth={found_bit_width} with {found_nodes} node(s) (expected 1-bit pin)",
                component_id.0, pin.0
            ),
            Self::NodeOutOfBounds {
                component_id,
                node_id,
                node_count,
            } => write!(
                f,
                "component #{} references NodeId {node_id} out of bounds [0..{node_count})",
                component_id.0
            ),
            Self::MultiDriverNode {
                node_id,
                first_driver,
                second_driver,
            } => write!(
                f,
                "multi-driver contention on NodeId {} between component #{} and component #{}",
                node_id.0, first_driver.0, second_driver.0
            ),
            Self::InvalidParam {
                component_id: Some(comp_id),
                param,
                reason,
            } => write!(
                f,
                "invalid param `{param}` on component #{}: {reason}",
                comp_id.0
            ),
            Self::InvalidParam {
                component_id: None,
                param,
                reason,
            } => write!(f, "invalid param `{param}`: {reason}"),
        }
    }
}

impl std::error::Error for NetlistError {}

/// Validated component entry whose pin bindings and parameters are proven well-formed (`STYLE-RS-004`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ValidatedComponent {
    id: ComponentId,
    kind: ComponentKind,
}

impl ValidatedComponent {
    /// Returns the component's validated unique `ComponentId`.
    #[must_use]
    pub const fn id(&self) -> ComponentId {
        self.id
    }

    /// Returns the component's validated `ComponentKind` with proven pin `NodeId`s and parameters.
    #[must_use]
    pub const fn kind(&self) -> ComponentKind {
        self.kind
    }
}

/// Validated netlist ready for deterministic `SimEngine` execution (`STYLE-RS-004`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidatedNetlist {
    schema_version: SchemaVersion,
    netlist_generation: NetlistGeneration,
    node_count: NodeCount,
    components: Vec<ValidatedComponent>,
}

impl ValidatedNetlist {
    /// Returns the validated wire schema version (`SchemaVersion(1)`).
    #[must_use]
    pub const fn schema_version(&self) -> SchemaVersion {
        self.schema_version
    }

    /// Returns the validated non-zero netlist generation counter.
    #[must_use]
    pub const fn netlist_generation(&self) -> NetlistGeneration {
        self.netlist_generation
    }

    /// Returns the validated dense node count (`0..=u32::MAX`).
    #[must_use]
    pub const fn node_count(&self) -> NodeCount {
        self.node_count
    }

    /// Returns the validated component slice in netlist order.
    #[must_use]
    pub fn components(&self) -> &[ValidatedComponent] {
        &self.components
    }
}

fn validate_pin_bindings(
    component_id: ComponentId,
    direction: PinDirection,
    bindings: &[RawPinBinding],
    expected: usize,
    node_count: u32,
) -> Result<Vec<NodeId>, NetlistError> {
    if bindings.len() != expected {
        return Err(NetlistError::InvalidPinArity {
            component_id,
            direction,
            expected,
            found: bindings.len(),
        });
    }

    let mut validated = Vec::with_capacity(expected);
    for (idx, binding) in bindings.iter().enumerate() {
        let pin = PinIndex(u8::try_from(idx).unwrap_or(u8::MAX));
        if binding.bit_width != BitWidth::ONE.0 {
            return Err(NetlistError::UnsupportedBitWidth {
                component_id,
                pin,
                found_bit_width: binding.bit_width,
                found_nodes: binding.nodes.len(),
            });
        }
        let &[raw_node_id] = binding.nodes.as_slice() else {
            return Err(NetlistError::UnsupportedBitWidth {
                component_id,
                pin,
                found_bit_width: binding.bit_width,
                found_nodes: binding.nodes.len(),
            });
        };
        if raw_node_id >= node_count {
            return Err(NetlistError::NodeOutOfBounds {
                component_id,
                node_id: raw_node_id,
                node_count,
            });
        }
        validated.push(NodeId(raw_node_id));
    }

    Ok(validated)
}

fn take_one_node(
    component_id: ComponentId,
    direction: PinDirection,
    nodes: &[NodeId],
    expected: usize,
) -> Result<NodeId, NetlistError> {
    let &[node] = nodes else {
        return Err(NetlistError::InvalidPinArity {
            component_id,
            direction,
            expected,
            found: nodes.len(),
        });
    };
    Ok(node)
}

fn take_two_nodes(
    component_id: ComponentId,
    direction: PinDirection,
    nodes: &[NodeId],
    expected: usize,
) -> Result<(NodeId, NodeId), NetlistError> {
    let &[first, second] = nodes else {
        return Err(NetlistError::InvalidPinArity {
            component_id,
            direction,
            expected,
            found: nodes.len(),
        });
    };
    Ok((first, second))
}

fn take_three_nodes(
    component_id: ComponentId,
    direction: PinDirection,
    nodes: &[NodeId],
    expected: usize,
) -> Result<(NodeId, NodeId, NodeId), NetlistError> {
    let &[first, second, third] = nodes else {
        return Err(NetlistError::InvalidPinArity {
            component_id,
            direction,
            expected,
            found: nodes.len(),
        });
    };
    Ok((first, second, third))
}

fn take_eight_nodes(
    component_id: ComponentId,
    direction: PinDirection,
    nodes: &[NodeId],
    expected: usize,
) -> Result<[NodeId; 8], NetlistError> {
    let &[n0, n1, n2, n3, n4, n5, n6, n7] = nodes else {
        return Err(NetlistError::InvalidPinArity {
            component_id,
            direction,
            expected,
            found: nodes.len(),
        });
    };
    Ok([n0, n1, n2, n3, n4, n5, n6, n7])
}

fn take_nine_nodes(
    component_id: ComponentId,
    direction: PinDirection,
    nodes: &[NodeId],
    expected: usize,
) -> Result<([NodeId; 8], NodeId), NetlistError> {
    let &[n0, n1, n2, n3, n4, n5, n6, n7, last] = nodes else {
        return Err(NetlistError::InvalidPinArity {
            component_id,
            direction,
            expected,
            found: nodes.len(),
        });
    };
    Ok(([n0, n1, n2, n3, n4, n5, n6, n7], last))
}

fn take_seventeen_nodes(
    component_id: ComponentId,
    direction: PinDirection,
    nodes: &[NodeId],
    expected: usize,
) -> Result<([NodeId; 8], [NodeId; 8], NodeId), NetlistError> {
    let &[a0, a1, a2, a3, a4, a5, a6, a7, b0, b1, b2, b3, b4, b5, b6, b7, cin] = nodes else {
        return Err(NetlistError::InvalidPinArity {
            component_id,
            direction,
            expected,
            found: nodes.len(),
        });
    };
    Ok((
        [a0, a1, a2, a3, a4, a5, a6, a7],
        [b0, b1, b2, b3, b4, b5, b6, b7],
        cin,
    ))
}

impl TryFrom<RawNetlist> for ValidatedNetlist {
    type Error = NetlistError;

    fn try_from(raw: RawNetlist) -> Result<Self, Self::Error> {
        if raw.schema_version != SUPPORTED_SCHEMA_VERSION.0 {
            return Err(NetlistError::UnsupportedSchemaVersion {
                found: raw.schema_version,
            });
        }

        let Some(netlist_generation) = NetlistGeneration::new(raw.netlist_generation) else {
            return Err(NetlistError::InvalidParam {
                component_id: None,
                param: "netlistGeneration",
                reason: "netlistGeneration must be >= 1".to_string(),
            });
        };

        let node_count = raw.node_count;
        let mut seen_ids = HashSet::with_capacity(raw.components.len());
        // Keyed by NodeId rather than sized by node_count to avoid OOM on large node_count values.
        let mut driver_by_node: HashMap<NodeId, ComponentId> =
            HashMap::with_capacity(raw.components.len());
        let mut validated_components = Vec::with_capacity(raw.components.len());

        for comp in raw.components {
            let Some(comp_id) = ComponentId::new(comp.id) else {
                return Err(NetlistError::InvalidComponentId { raw_id: comp.id });
            };

            if !seen_ids.insert(comp_id) {
                return Err(NetlistError::DuplicateComponentId {
                    component_id: comp_id,
                });
            }

            let Some(kind_id) = ComponentKindId::from_type_id(&comp.type_id) else {
                return Err(NetlistError::UnknownComponentType {
                    component_id: comp_id,
                    type_id: comp.type_id,
                });
            };

            let expected_inputs = usize::from(kind_id.input_arity());
            let input_nodes = validate_pin_bindings(
                comp_id,
                PinDirection::Input,
                &comp.inputs,
                expected_inputs,
                node_count,
            )?;

            let expected_outputs = usize::from(kind_id.output_arity());
            let output_nodes = validate_pin_bindings(
                comp_id,
                PinDirection::Output,
                &comp.outputs,
                expected_outputs,
                node_count,
            )?;

            for &out_node in &output_nodes {
                if let Some(&first_driver) = driver_by_node.get(&out_node) {
                    return Err(NetlistError::MultiDriverNode {
                        node_id: out_node,
                        first_driver,
                        second_driver: comp_id,
                    });
                }
                driver_by_node.insert(out_node, comp_id);
            }

            let kind = match kind_id {
                ComponentKindId::GateNot => {
                    let input =
                        take_one_node(comp_id, PinDirection::Input, &input_nodes, expected_inputs)?;
                    let output = take_one_node(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::GateNot { input, output }
                }
                ComponentKindId::GateAnd => {
                    let (a, b) = take_two_nodes(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let output = take_one_node(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::GateAnd { a, b, output }
                }
                ComponentKindId::GateNand => {
                    let (a, b) = take_two_nodes(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let output = take_one_node(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::GateNand { a, b, output }
                }
                ComponentKindId::GateOr => {
                    let (a, b) = take_two_nodes(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let output = take_one_node(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::GateOr { a, b, output }
                }
                ComponentKindId::GateNor => {
                    let (a, b) = take_two_nodes(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let output = take_one_node(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::GateNor { a, b, output }
                }
                ComponentKindId::GateXor => {
                    let (a, b) = take_two_nodes(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let output = take_one_node(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::GateXor { a, b, output }
                }
                ComponentKindId::FfD => {
                    let (d, clk) = take_two_nodes(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let (q, q_bar) = take_two_nodes(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::FfD { d, clk, q, q_bar }
                }
                ComponentKindId::FfSr => {
                    let (s, clk, r) = take_three_nodes(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let (q, q_bar) = take_two_nodes(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::FfSr {
                        s,
                        clk,
                        r,
                        q,
                        q_bar,
                    }
                }
                ComponentKindId::FfJk => {
                    let (j, clk, k) = take_three_nodes(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let (q, q_bar) = take_two_nodes(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::FfJk {
                        j,
                        clk,
                        k,
                        q,
                        q_bar,
                    }
                }
                ComponentKindId::FfT => {
                    let (t, clk) = take_two_nodes(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let (q, q_bar) = take_two_nodes(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::FfT { t, clk, q, q_bar }
                }
                ComponentKindId::SeqLatch8 => {
                    let (d, en) = take_nine_nodes(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let q = take_eight_nodes(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::SeqLatch8 { d, en, q }
                }
                ComponentKindId::SeqCounter8 => {
                    let (clk, rst) = take_two_nodes(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let q = take_eight_nodes(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::SeqCounter8 { clk, rst, q }
                }
                ComponentKindId::ArithAdder8 => {
                    let (a, b, cin) = take_seventeen_nodes(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let (sum, cout) = take_nine_nodes(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::ArithAdder8 {
                        a,
                        b,
                        cin,
                        sum,
                        cout,
                    }
                }
                ComponentKindId::IoButton => {
                    let output = take_one_node(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::IoButton { output }
                }
                ComponentKindId::IoSwitch => {
                    let output = take_one_node(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    let Some(default_state) =
                        comp.params.default_state.and_then(LogicLevel::from_u8)
                    else {
                        return Err(NetlistError::InvalidParam {
                            component_id: Some(comp_id),
                            param: "defaultState",
                            reason: "io_switch requires defaultState of 0 or 1".to_string(),
                        });
                    };
                    ComponentKind::IoSwitch {
                        output,
                        default_state,
                    }
                }
                ComponentKindId::IoClock => {
                    let output = take_one_node(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    let Some(half_period) =
                        comp.params.half_period_ticks.and_then(HalfPeriodTicks::new)
                    else {
                        return Err(NetlistError::InvalidParam {
                            component_id: Some(comp_id),
                            param: "halfPeriodTicks",
                            reason: "io_clock requires halfPeriodTicks >= 1".to_string(),
                        });
                    };
                    ComponentKind::IoClock {
                        output,
                        half_period,
                    }
                }
                ComponentKindId::IoInput8 => {
                    let outputs = take_eight_nodes(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    let default_value = match comp.params.value {
                        None => ByteValue::ZERO,
                        Some(raw_val) => match u8::try_from(raw_val) {
                            Ok(v) => ByteValue(v),
                            Err(_) => {
                                return Err(NetlistError::InvalidParam {
                                    component_id: Some(comp_id),
                                    param: "value",
                                    reason: "io_input_8.params.value must be an integer in 0..=255"
                                        .to_string(),
                                });
                            }
                        },
                    };
                    ComponentKind::IoInput8 {
                        outputs,
                        default_value,
                    }
                }
                ComponentKindId::IoLed => {
                    let input =
                        take_one_node(comp_id, PinDirection::Input, &input_nodes, expected_inputs)?;
                    ComponentKind::IoLed { input }
                }
                ComponentKindId::Io7Seg => {
                    let segments = take_eight_nodes(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    ComponentKind::Io7Seg { segments }
                }
                ComponentKindId::IoColorLed => {
                    let inputs = take_eight_nodes(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    ComponentKind::IoColorLed { inputs }
                }
                ComponentKindId::IoScope8 => {
                    let inputs = take_eight_nodes(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    ComponentKind::IoScope8 { inputs }
                }
            };

            validated_components.push(ValidatedComponent { id: comp_id, kind });
        }

        Ok(Self {
            schema_version: SUPPORTED_SCHEMA_VERSION,
            netlist_generation,
            node_count: NodeCount(node_count),
            components: validated_components,
        })
    }
}
