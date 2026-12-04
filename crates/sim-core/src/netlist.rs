//! Untrusted raw netlist DTOs and construction-time validation (`STYLE-RS-004`).

use std::collections::{HashMap, HashSet};
use std::fmt;

use crate::types::{
    BitWidth, ByteValue, ComponentId, ComponentKind, ComponentKindId, HalfPeriodTicks, LogicLevel,
    MemoryChunk, MemoryOffset, NetlistGeneration, NodeCount, NodeId, PinDirection, PinIndex,
    SchemaVersion, SUPPORTED_SCHEMA_VERSION,
};

/// Untrusted wire-level pin binding (`bitWidth` + LSB-first `nodes`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawPinBinding {
    pub bit_width: u32,
    pub nodes: Vec<u32>,
}

/// Untrusted sparse initial memory chunk (`IPC_PROTOCOL.md` §3.1).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawMemoryChunk {
    pub offset: u64,
    pub data_b64: String,
}

/// Untrusted wire-level component parameter bag.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RawComponentParams {
    pub default_state: Option<u8>,
    pub half_period_ticks: Option<u64>,
    pub value: Option<u64>,
    pub read_only: Option<bool>,
    pub initial_chunks: Option<Vec<RawMemoryChunk>>,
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
#[derive(Debug, Clone, PartialEq, Eq)]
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
    pub const fn kind(&self) -> &ComponentKind {
        &self.kind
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

fn take_exact_nodes<const N: usize>(
    component_id: ComponentId,
    direction: PinDirection,
    nodes: &[NodeId],
    expected: usize,
) -> Result<[NodeId; N], NetlistError> {
    <[NodeId; N]>::try_from(nodes).map_err(|_| NetlistError::InvalidPinArity {
        component_id,
        direction,
        expected,
        found: nodes.len(),
    })
}

const fn decode_b64_char(b: u8) -> Option<u8> {
    match b {
        b'A'..=b'Z' => Some(b - b'A'),
        b'a'..=b'z' => Some(b - b'a' + 26),
        b'0'..=b'9' => Some(b - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

fn decode_rfc4648_base64(b64: &str) -> Result<Vec<u8>, String> {
    const MAX_ENCODED_LEN: usize = 87_384; // ceil(65536 / 3) * 4

    let bytes = b64.as_bytes();
    if bytes.is_empty() {
        return Err("dataB64 must decode to at least 1 byte".to_string());
    }
    if bytes.len() % 4 != 0 {
        return Err("dataB64 length must be a multiple of 4".to_string());
    }
    if bytes.len() > MAX_ENCODED_LEN {
        return Err(format!(
            "dataB64 encoded length {} exceeds maximum {MAX_ENCODED_LEN} bytes for 64 KiB",
            bytes.len()
        ));
    }

    let Some(last_quantum) = bytes.get(bytes.len() - 4..) else {
        return Err("invalid base64 quantum".to_string());
    };
    let &[_c0, _c1, c2, c3] = last_quantum else {
        return Err("invalid base64 quantum".to_string());
    };

    let pad_count = match (c2, c3) {
        (b'=', b'=') => 2_usize,
        (b'=', _) => return Err("invalid base64 padding: '=' must appear only at end".to_string()),
        (_, b'=') => 1_usize,
        _ => 0_usize,
    };

    let decoded_len = (bytes.len() / 4) * 3 - pad_count;
    if decoded_len == 0 || decoded_len > 65_536 {
        return Err(format!(
            "decoded chunk length {decoded_len} out of bounds 1..=65536"
        ));
    }

    let mut out = Vec::with_capacity(decoded_len);
    let num_quanta = bytes.len() / 4;

    for (q_idx, chunk) in bytes.chunks_exact(4).enumerate() {
        let &[q0, q1, q2, q3] = chunk else {
            return Err("invalid base64 quantum".to_string());
        };
        let is_last = q_idx + 1 == num_quanta;

        let Some(v0) = decode_b64_char(q0) else {
            return Err("dataB64 contains invalid base64 character".to_string());
        };
        let Some(v1) = decode_b64_char(q1) else {
            return Err("dataB64 contains invalid base64 character".to_string());
        };

        if is_last && pad_count == 2 {
            if (v1 & 0x0F) != 0 {
                return Err(
                    "dataB64 has non-zero canonical padding bits in final quantum".to_string(),
                );
            }
            out.push((v0 << 2) | (v1 >> 4));
        } else if is_last && pad_count == 1 {
            let Some(v2) = decode_b64_char(q2) else {
                return Err("dataB64 contains invalid base64 character".to_string());
            };
            if (v2 & 0x03) != 0 {
                return Err(
                    "dataB64 has non-zero canonical padding bits in final quantum".to_string(),
                );
            }
            out.push((v0 << 2) | (v1 >> 4));
            out.push((v1 << 4) | (v2 >> 2));
        } else {
            let Some(v2) = decode_b64_char(q2) else {
                return Err("dataB64 contains invalid base64 character".to_string());
            };
            let Some(v3) = decode_b64_char(q3) else {
                return Err("dataB64 contains invalid base64 character".to_string());
            };
            out.push((v0 << 2) | (v1 >> 4));
            out.push((v1 << 4) | (v2 >> 2));
            out.push((v2 << 6) | v3);
        }
    }

    Ok(out)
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
                    let [input] = take_exact_nodes::<1>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let [output] = take_exact_nodes::<1>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::GateNot { input, output }
                }
                ComponentKindId::GateAnd => {
                    let [a, b] = take_exact_nodes::<2>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let [output] = take_exact_nodes::<1>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::GateAnd { a, b, output }
                }
                ComponentKindId::GateNand => {
                    let [a, b] = take_exact_nodes::<2>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let [output] = take_exact_nodes::<1>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::GateNand { a, b, output }
                }
                ComponentKindId::GateOr => {
                    let [a, b] = take_exact_nodes::<2>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let [output] = take_exact_nodes::<1>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::GateOr { a, b, output }
                }
                ComponentKindId::GateNor => {
                    let [a, b] = take_exact_nodes::<2>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let [output] = take_exact_nodes::<1>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::GateNor { a, b, output }
                }
                ComponentKindId::GateXor => {
                    let [a, b] = take_exact_nodes::<2>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let [output] = take_exact_nodes::<1>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::GateXor { a, b, output }
                }
                ComponentKindId::GateAnd4 => {
                    let inputs = take_exact_nodes::<4>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let [output] = take_exact_nodes::<1>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::GateAnd4 { inputs, output }
                }
                ComponentKindId::GateAnd8 => {
                    let inputs = take_exact_nodes::<8>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let [output] = take_exact_nodes::<1>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::GateAnd8 { inputs, output }
                }
                ComponentKindId::GateNor4 => {
                    let inputs = take_exact_nodes::<4>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let [output] = take_exact_nodes::<1>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::GateNor4 { inputs, output }
                }
                ComponentKindId::GateNor8 => {
                    let inputs = take_exact_nodes::<8>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let [output] = take_exact_nodes::<1>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::GateNor8 { inputs, output }
                }
                ComponentKindId::GateXnor => {
                    let [a, b] = take_exact_nodes::<2>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let [output] = take_exact_nodes::<1>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::GateXnor { a, b, output }
                }
                ComponentKindId::Mux2To1_1 => {
                    let [a, b, sel] = take_exact_nodes::<3>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let [output] = take_exact_nodes::<1>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::Mux2To1_1 { a, b, sel, output }
                }
                ComponentKindId::Mux2To1_4 => {
                    let [a0, a1, a2, a3, b0, b1, b2, b3, sel] = take_exact_nodes::<9>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let outputs = take_exact_nodes::<4>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::Mux2To1_4 {
                        a: [a0, a1, a2, a3],
                        b: [b0, b1, b2, b3],
                        sel,
                        outputs,
                    }
                }
                ComponentKindId::Mux2To1_8 => {
                    let [a0, a1, a2, a3, a4, a5, a6, a7, b0, b1, b2, b3, b4, b5, b6, b7, sel] =
                        take_exact_nodes::<17>(
                            comp_id,
                            PinDirection::Input,
                            &input_nodes,
                            expected_inputs,
                        )?;
                    let outputs = take_exact_nodes::<8>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::Mux2To1_8 {
                        a: [a0, a1, a2, a3, a4, a5, a6, a7],
                        b: [b0, b1, b2, b3, b4, b5, b6, b7],
                        sel,
                        outputs,
                    }
                }
                ComponentKindId::Mux4To1_1 => {
                    let [a, b, c, d, sel0, sel1] = take_exact_nodes::<6>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let [output] = take_exact_nodes::<1>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::Mux4To1_1 {
                        a,
                        b,
                        c,
                        d,
                        sel0,
                        sel1,
                        output,
                    }
                }
                ComponentKindId::Mux4To1_4 => {
                    let [a0, a1, a2, a3, b0, b1, b2, b3, c0, c1, c2, c3, d0, d1, d2, d3, sel0, sel1] =
                        take_exact_nodes::<18>(
                            comp_id,
                            PinDirection::Input,
                            &input_nodes,
                            expected_inputs,
                        )?;
                    let outputs = take_exact_nodes::<4>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::Mux4To1_4 {
                        a: [a0, a1, a2, a3],
                        b: [b0, b1, b2, b3],
                        c: [c0, c1, c2, c3],
                        d: [d0, d1, d2, d3],
                        sel0,
                        sel1,
                        outputs,
                    }
                }
                ComponentKindId::FfD => {
                    let [d, clk] = take_exact_nodes::<2>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let [q, q_bar] = take_exact_nodes::<2>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::FfD { d, clk, q, q_bar }
                }
                ComponentKindId::FfSr => {
                    let [s, clk, r] = take_exact_nodes::<3>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let [q, q_bar] = take_exact_nodes::<2>(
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
                    let [j, clk, k] = take_exact_nodes::<3>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let [q, q_bar] = take_exact_nodes::<2>(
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
                    let [t, clk] = take_exact_nodes::<2>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let [q, q_bar] = take_exact_nodes::<2>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::FfT { t, clk, q, q_bar }
                }
                ComponentKindId::SeqLatch8 => {
                    let [d0, d1, d2, d3, d4, d5, d6, d7, en] = take_exact_nodes::<9>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let q = take_exact_nodes::<8>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::SeqLatch8 {
                        d: [d0, d1, d2, d3, d4, d5, d6, d7],
                        en,
                        q,
                    }
                }
                ComponentKindId::SeqCounter8 => {
                    let [clk, rst] = take_exact_nodes::<2>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let q = take_exact_nodes::<8>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::SeqCounter8 { clk, rst, q }
                }
                ComponentKindId::SeqRollLatch8 => {
                    let [d0, d1, d2, d3, d4, d5, d6, d7, load, dir, cin, thru_c, clk, rst] =
                        take_exact_nodes::<14>(
                            comp_id,
                            PinDirection::Input,
                            &input_nodes,
                            expected_inputs,
                        )?;
                    let [q0, q1, q2, q3, q4, q5, q6, q7, cout] = take_exact_nodes::<9>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::SeqRollLatch8 {
                        d: [d0, d1, d2, d3, d4, d5, d6, d7],
                        load,
                        dir,
                        cin,
                        thru_c,
                        clk,
                        rst,
                        q: [q0, q1, q2, q3, q4, q5, q6, q7],
                        cout,
                    }
                }
                ComponentKindId::ArithAdder8 => {
                    let [a0, a1, a2, a3, a4, a5, a6, a7, b0, b1, b2, b3, b4, b5, b6, b7, cin] =
                        take_exact_nodes::<17>(
                            comp_id,
                            PinDirection::Input,
                            &input_nodes,
                            expected_inputs,
                        )?;
                    let [s0, s1, s2, s3, s4, s5, s6, s7, cout] = take_exact_nodes::<9>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::ArithAdder8 {
                        a: [a0, a1, a2, a3, a4, a5, a6, a7],
                        b: [b0, b1, b2, b3, b4, b5, b6, b7],
                        cin,
                        sum: [s0, s1, s2, s3, s4, s5, s6, s7],
                        cout,
                    }
                }
                ComponentKindId::ArithAlu8 => {
                    let [a0, a1, a2, a3, a4, a5, a6, a7, b0, b1, b2, b3, b4, b5, b6, b7, op0, op1, op2] =
                        take_exact_nodes::<19>(
                            comp_id,
                            PinDirection::Input,
                            &input_nodes,
                            expected_inputs,
                        )?;
                    let [o0, o1, o2, o3, o4, o5, o6, o7, zero, carry, neg, ovf] =
                        take_exact_nodes::<12>(
                            comp_id,
                            PinDirection::Output,
                            &output_nodes,
                            expected_outputs,
                        )?;
                    ComponentKind::ArithAlu8 {
                        a: [a0, a1, a2, a3, a4, a5, a6, a7],
                        b: [b0, b1, b2, b3, b4, b5, b6, b7],
                        op: [op0, op1, op2],
                        out: [o0, o1, o2, o3, o4, o5, o6, o7],
                        zero,
                        carry,
                        neg,
                        ovf,
                    }
                }
                ComponentKindId::MemRw64k => {
                    let all_in = take_exact_nodes::<26>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let dout = take_exact_nodes::<8>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    let read_only = comp.params.read_only.unwrap_or(false);
                    let raw_chunks = comp.params.initial_chunks.as_deref().unwrap_or(&[]);
                    let mut initial_chunks = Vec::with_capacity(raw_chunks.len());
                    let mut intervals: Vec<(usize, usize)> = Vec::with_capacity(raw_chunks.len());

                    for (idx, chunk) in raw_chunks.iter().enumerate() {
                        let Ok(offset_u16) = u16::try_from(chunk.offset) else {
                            return Err(NetlistError::InvalidParam {
                                component_id: Some(comp_id),
                                param: "initialChunks",
                                reason: format!(
                                    "initialChunks[{idx}].offset {} out of bounds 0..=65535",
                                    chunk.offset
                                ),
                            });
                        };
                        let data = decode_rfc4648_base64(&chunk.data_b64).map_err(|reason| {
                            NetlistError::InvalidParam {
                                component_id: Some(comp_id),
                                param: "initialChunks",
                                reason: format!("initialChunks[{idx}].dataB64: {reason}"),
                            }
                        })?;
                        let start = usize::from(offset_u16);
                        let end = start.saturating_add(data.len());
                        let Some(validated_chunk) =
                            MemoryChunk::new(MemoryOffset(offset_u16), data)
                        else {
                            return Err(NetlistError::InvalidParam {
                                component_id: Some(comp_id),
                                param: "initialChunks",
                                reason: format!(
                                    "initialChunks[{idx}] range [{start}..{end}) exceeds 65536 bytes"
                                ),
                            });
                        };
                        intervals.push((start, end));
                        initial_chunks.push(validated_chunk);
                    }

                    intervals.sort_unstable();
                    for pair in intervals.windows(2) {
                        if let [prev, next] = pair {
                            if prev.1 > next.0 {
                                return Err(NetlistError::InvalidParam {
                                    component_id: Some(comp_id),
                                    param: "initialChunks",
                                    reason: format!(
                                        "overlapping or duplicate initialChunks ranges [{}..{}) and [{}..{})",
                                        prev.0, prev.1, next.0, next.1
                                    ),
                                });
                            }
                        }
                    }

                    ComponentKind::MemRw64k {
                        addr: [
                            all_in[0], all_in[1], all_in[2], all_in[3], all_in[4], all_in[5],
                            all_in[6], all_in[7], all_in[8], all_in[9], all_in[10], all_in[11],
                            all_in[12], all_in[13], all_in[14], all_in[15],
                        ],
                        din: [
                            all_in[16], all_in[17], all_in[18], all_in[19], all_in[20], all_in[21],
                            all_in[22], all_in[23],
                        ],
                        rw: all_in[24],
                        clk: all_in[25],
                        dout,
                        read_only,
                        initial_chunks,
                    }
                }
                ComponentKindId::IoButton => {
                    let [output] = take_exact_nodes::<1>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::IoButton { output }
                }
                ComponentKindId::IoSwitch => {
                    let [output] = take_exact_nodes::<1>(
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
                    let [output] = take_exact_nodes::<1>(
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
                    let outputs = take_exact_nodes::<8>(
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
                    let [input] = take_exact_nodes::<1>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    ComponentKind::IoLed { input }
                }
                ComponentKindId::Io7Seg => {
                    let segments = take_exact_nodes::<8>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    ComponentKind::Io7Seg { segments }
                }
                ComponentKindId::IoColorLed => {
                    let inputs = take_exact_nodes::<8>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    ComponentKind::IoColorLed { inputs }
                }
                ComponentKindId::IoScope8 => {
                    let inputs = take_exact_nodes::<8>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    ComponentKind::IoScope8 { inputs }
                }
                ComponentKindId::IoAsciiDisplay => {
                    let [d0, d1, d2, d3, d4, d5, d6, d7, clk, rst] = take_exact_nodes::<10>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    ComponentKind::IoAsciiDisplay {
                        d: [d0, d1, d2, d3, d4, d5, d6, d7],
                        clk,
                        rst,
                    }
                }
                ComponentKindId::IoDotMatrix16 => {
                    let [a0, a1, a2, a3, a4, a5, a6, a7, val, clk, rst] = take_exact_nodes::<11>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    ComponentKind::IoDotMatrix16 {
                        a: [a0, a1, a2, a3, a4, a5, a6, a7],
                        val,
                        clk,
                        rst,
                    }
                }
                ComponentKindId::SeqReg8 => {
                    let [d0, d1, d2, d3, d4, d5, d6, d7, we, clk, rst] = take_exact_nodes::<11>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let q = take_exact_nodes::<8>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::SeqReg8 {
                        d: [d0, d1, d2, d3, d4, d5, d6, d7],
                        we,
                        clk,
                        rst,
                        q,
                    }
                }
                ComponentKindId::SeqReg4 => {
                    let [d0, d1, d2, d3, we, clk, rst] = take_exact_nodes::<7>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let q = take_exact_nodes::<4>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::SeqReg4 {
                        d: [d0, d1, d2, d3],
                        we,
                        clk,
                        rst,
                        q,
                    }
                }
                ComponentKindId::SeqPc8 => {
                    let [d0, d1, d2, d3, d4, d5, d6, d7, load, inc, clk, rst] =
                        take_exact_nodes::<12>(
                            comp_id,
                            PinDirection::Input,
                            &input_nodes,
                            expected_inputs,
                        )?;
                    let [q0, q1, q2, q3, q4, q5, q6, q7, cout] = take_exact_nodes::<9>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::SeqPc8 {
                        d: [d0, d1, d2, d3, d4, d5, d6, d7],
                        load,
                        inc,
                        clk,
                        rst,
                        q: [q0, q1, q2, q3, q4, q5, q6, q7],
                        cout,
                    }
                }
                ComponentKindId::SeqRegfile4x8 => {
                    let [din0, din1, din2, din3, din4, din5, din6, din7, wa0, wa1, we, ra0, ra1, rb0, rb1, clk, rst] =
                        take_exact_nodes::<17>(
                            comp_id,
                            PinDirection::Input,
                            &input_nodes,
                            expected_inputs,
                        )?;
                    let [qa0, qa1, qa2, qa3, qa4, qa5, qa6, qa7, qb0, qb1, qb2, qb3, qb4, qb5, qb6, qb7] =
                        take_exact_nodes::<16>(
                            comp_id,
                            PinDirection::Output,
                            &output_nodes,
                            expected_outputs,
                        )?;
                    ComponentKind::SeqRegfile4x8 {
                        din: [din0, din1, din2, din3, din4, din5, din6, din7],
                        wa: [wa0, wa1],
                        we,
                        ra: [ra0, ra1],
                        rb: [rb0, rb1],
                        clk,
                        rst,
                        qa: [qa0, qa1, qa2, qa3, qa4, qa5, qa6, qa7],
                        qb: [qb0, qb1, qb2, qb3, qb4, qb5, qb6, qb7],
                    }
                }
                ComponentKindId::SeqRing4 => {
                    let [clk, halt, rst] = take_exact_nodes::<3>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let t = take_exact_nodes::<4>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::SeqRing4 { clk, halt, rst, t }
                }
                ComponentKindId::Dec2To4 => {
                    let [sel0, sel1, en] = take_exact_nodes::<3>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let y = take_exact_nodes::<4>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::Dec2To4 {
                        sel: [sel0, sel1],
                        en,
                        y,
                    }
                }
                ComponentKindId::Dec3To8 => {
                    let [sel0, sel1, sel2, en] = take_exact_nodes::<4>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let y = take_exact_nodes::<8>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::Dec3To8 {
                        sel: [sel0, sel1, sel2],
                        en,
                        y,
                    }
                }
                ComponentKindId::Mux4To1_8 => {
                    let all_in = take_exact_nodes::<34>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let outputs = take_exact_nodes::<8>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::Mux4To1_8 {
                        a: [
                            all_in[0], all_in[1], all_in[2], all_in[3], all_in[4], all_in[5],
                            all_in[6], all_in[7],
                        ],
                        b: [
                            all_in[8], all_in[9], all_in[10], all_in[11], all_in[12], all_in[13],
                            all_in[14], all_in[15],
                        ],
                        c: [
                            all_in[16], all_in[17], all_in[18], all_in[19], all_in[20], all_in[21],
                            all_in[22], all_in[23],
                        ],
                        d: [
                            all_in[24], all_in[25], all_in[26], all_in[27], all_in[28], all_in[29],
                            all_in[30], all_in[31],
                        ],
                        sel0: all_in[32],
                        sel1: all_in[33],
                        outputs,
                    }
                }
                ComponentKindId::Mux8To1_1 => {
                    let [i0, i1, i2, i3, i4, i5, i6, i7, sel0, sel1, sel2] = take_exact_nodes::<11>(
                        comp_id,
                        PinDirection::Input,
                        &input_nodes,
                        expected_inputs,
                    )?;
                    let [output] = take_exact_nodes::<1>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::Mux8To1_1 {
                        ins: [i0, i1, i2, i3, i4, i5, i6, i7],
                        sel: [sel0, sel1, sel2],
                        output,
                    }
                }
                ComponentKindId::IoAsciiInput => {
                    let outputs = take_exact_nodes::<8>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    let default_value = match comp.params.value {
                        None => ByteValue(65),
                        Some(raw_val) => match u8::try_from(raw_val) {
                            Ok(v) => ByteValue(v),
                            Err(_) => {
                                return Err(NetlistError::InvalidParam {
                                    component_id: Some(comp_id),
                                    param: "value",
                                    reason:
                                        "io_ascii_input.params.value must be an integer in 0..=255"
                                            .to_string(),
                                });
                            }
                        },
                    };
                    ComponentKind::IoAsciiInput {
                        outputs,
                        default_value,
                    }
                }
                ComponentKindId::IoConst1 => {
                    let [output] = take_exact_nodes::<1>(
                        comp_id,
                        PinDirection::Output,
                        &output_nodes,
                        expected_outputs,
                    )?;
                    ComponentKind::IoConst1 { output }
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
