//! Two-stage JSON wire DTO parsing and diagnostic mapping (`IPC_PROTOCOL.md` §3 & §4.3).

use std::collections::{HashMap, HashSet};

use serde::Serialize;
use serde_json::Value;
use sim_core::{
    ComponentId, ComponentKindId, LogicLevel, NetlistError, NodeId, PinDirection, RawComponent,
    RawComponentParams, RawMemoryChunk, RawNetlist, RawPinBinding, ValidatedNetlist,
    MAX_SAFE_COMPONENT_ID, SUPPORTED_SCHEMA_VERSION,
};

pub const CODE_NETLIST_JSON_SYNTAX_ERROR: &str = "NETLIST_JSON_SYNTAX_ERROR";
pub const CODE_NETLIST_VALIDATION_ERROR: &str = "NETLIST_VALIDATION_ERROR";
pub const CODE_ARENA_CAPACITY_EXCEEDED: &str = "ARENA_CAPACITY_EXCEEDED";
pub const CODE_INVALID_COMMAND_ARGS: &str = "INVALID_COMMAND_ARGS";

/// Wire-compatible error payload returned from `WasmSimEngine::load_netlist` and `reset`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WasmCommandErrorDto {
    pub code: &'static str,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub diagnostic: Option<NetlistDiagnosticDto>,
}

/// Structured netlist validation diagnostic matching `web/src/worker/protocol.ts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetlistDiagnosticDto {
    pub kind: &'static str,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub component_id: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub secondary_component_id: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub node_id: Option<u32>,
}

impl WasmCommandErrorDto {
    fn from_netlist_error(err: &NetlistError) -> Self {
        let message = err.to_string();
        Self {
            code: CODE_NETLIST_VALIDATION_ERROR,
            message: message.clone(),
            diagnostic: Some(NetlistDiagnosticDto {
                kind: err.diagnostic_kind(),
                message,
                component_id: err.component_id().map(|id| id.0),
                secondary_component_id: err.secondary_component_id().map(|id| id.0),
                node_id: err.node_id(),
            }),
        }
    }
}

/// Panic-free JSON serialization for `WasmCommandErrorDto`.
pub fn serialize_error_json(dto: &WasmCommandErrorDto) -> String {
    serde_json::to_string(dto).unwrap_or_else(|_| {
        r#"{"code":"NETLIST_VALIDATION_ERROR","message":"Failed to serialize error DTO."}"#
            .to_string()
    })
}

/// Builds an `ARENA_CAPACITY_EXCEEDED` error payload when `node_count > max_nodes`.
pub fn arena_capacity_error(node_count: u32, max_nodes: u32) -> WasmCommandErrorDto {
    WasmCommandErrorDto {
        code: CODE_ARENA_CAPACITY_EXCEEDED,
        message: format!(
            "Netlist requires {node_count} nodes, exceeding arena capacity maxNodes={max_nodes}."
        ),
        diagnostic: None,
    }
}

fn invalid_command_args(message: String) -> WasmCommandErrorDto {
    WasmCommandErrorDto {
        code: CODE_INVALID_COMMAND_ARGS,
        message,
        diagnostic: None,
    }
}

pub fn invalid_memory_rpc_args(message: String) -> WasmCommandErrorDto {
    invalid_command_args(message)
}

fn validation_error_no_diag(message: String) -> WasmCommandErrorDto {
    WasmCommandErrorDto {
        code: CODE_NETLIST_VALIDATION_ERROR,
        message,
        diagnostic: None,
    }
}

fn validation_error_with_diag(
    message: String,
    kind: &'static str,
    diag_message: String,
    component_id: Option<u64>,
    secondary_component_id: Option<u64>,
    node_id: Option<u32>,
) -> WasmCommandErrorDto {
    WasmCommandErrorDto {
        code: CODE_NETLIST_VALIDATION_ERROR,
        message,
        diagnostic: Some(NetlistDiagnosticDto {
            kind,
            message: diag_message,
            component_id,
            secondary_component_id,
            node_id,
        }),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ParsedJsonInt {
    U64(u64),
    TooLargeFloat,
    Negative,
    NonInteger,
    NotANumber,
}

fn parse_json_int(val: Option<&Value>) -> ParsedJsonInt {
    let Some(num) = val.and_then(Value::as_number) else {
        return ParsedJsonInt::NotANumber;
    };
    if let Some(u) = num.as_u64() {
        return ParsedJsonInt::U64(u);
    }
    if num.as_i64().is_some() {
        return ParsedJsonInt::Negative;
    }
    if let Some(f) = num.as_f64() {
        if !f.is_finite() || f.fract() != 0.0 {
            return ParsedJsonInt::NonInteger;
        }
        if f < 0.0 {
            return ParsedJsonInt::Negative;
        }
        if f <= (MAX_SAFE_COMPONENT_ID as f64) {
            return ParsedJsonInt::U64(f as u64);
        }
        return ParsedJsonInt::TooLargeFloat;
    }
    ParsedJsonInt::NotANumber
}

fn parse_u32(val: Option<&Value>) -> Option<u32> {
    match parse_json_int(val) {
        ParsedJsonInt::U64(u) => u32::try_from(u).ok(),
        ParsedJsonInt::TooLargeFloat
        | ParsedJsonInt::Negative
        | ParsedJsonInt::NonInteger
        | ParsedJsonInt::NotANumber => None,
    }
}

fn parse_safe_positive_u64(val: Option<&Value>) -> Option<u64> {
    match parse_json_int(val) {
        ParsedJsonInt::U64(u) if (1..=MAX_SAFE_COMPONENT_ID).contains(&u) => Some(u),
        ParsedJsonInt::U64(_)
        | ParsedJsonInt::TooLargeFloat
        | ParsedJsonInt::Negative
        | ParsedJsonInt::NonInteger
        | ParsedJsonInt::NotANumber => None,
    }
}

/// Parses and validates a JSON array of safe-integer `ComponentId`s (`1..=MAX_SAFE_COMPONENT_ID`).
pub fn parse_held_buttons(json: &str) -> Result<Vec<ComponentId>, WasmCommandErrorDto> {
    let val: Value = serde_json::from_str(json)
        .map_err(|err| invalid_command_args(format!("Invalid heldButtons JSON syntax: {err}")))?;
    let Some(arr) = val.as_array() else {
        return Err(invalid_command_args(
            "Invalid heldButtons: expected JSON array of ComponentIds.".to_string(),
        ));
    };

    let mut ids = Vec::with_capacity(arr.len());
    for (idx, item) in arr.iter().enumerate() {
        let Some(raw_id) = parse_safe_positive_u64(Some(item)) else {
            return Err(invalid_command_args(format!(
                "Invalid heldButtons[{idx}]: expected safe integer in 1..={MAX_SAFE_COMPONENT_ID}."
            )));
        };
        let Some(cid) = ComponentId::new(raw_id) else {
            return Err(invalid_command_args(format!(
                "Invalid heldButtons[{idx}]: ComponentId {raw_id} out of range."
            )));
        };
        ids.push(cid);
    }

    Ok(ids)
}

fn extract_pin_bindings(
    comp_id: ComponentId,
    direction: PinDirection,
    raw_pins: Option<&Value>,
    expected_count: usize,
    node_count: u32,
) -> Result<Vec<RawPinBinding>, WasmCommandErrorDto> {
    let Some(arr) = raw_pins.and_then(Value::as_array) else {
        return Err(validation_error_with_diag(
            format!(
                "Component #{} expected {expected_count} {direction} pins, found non-array.",
                comp_id.0
            ),
            "InvalidPinArity",
            format!("Expected {expected_count} {direction} pins."),
            Some(comp_id.0),
            None,
            None,
        ));
    };

    if arr.len() != expected_count {
        return Err(validation_error_with_diag(
            format!(
                "Component #{} expected {expected_count} {direction} pins, found {}.",
                comp_id.0,
                arr.len()
            ),
            "InvalidPinArity",
            format!("Expected {expected_count} {direction} pins."),
            Some(comp_id.0),
            None,
            None,
        ));
    }

    let mut bindings = Vec::with_capacity(expected_count);
    for raw_pin in arr {
        let Some(pin_obj) = raw_pin.as_object() else {
            return Err(validation_error_with_diag(
                format!("Component #{} has malformed pin binding.", comp_id.0),
                "UnsupportedBitWidth",
                "Malformed pin binding.".to_string(),
                Some(comp_id.0),
                None,
                None,
            ));
        };

        if parse_u32(pin_obj.get("bitWidth")) != Some(1) {
            return Err(validation_error_with_diag(
                format!(
                    "Component #{} requires bitWidth === 1 and nodes.length === 1.",
                    comp_id.0
                ),
                "UnsupportedBitWidth",
                "v1 requires bitWidth === 1 and nodes.length === 1.".to_string(),
                Some(comp_id.0),
                None,
                None,
            ));
        }

        let Some(nodes_arr) = pin_obj.get("nodes").and_then(Value::as_array) else {
            return Err(validation_error_with_diag(
                format!(
                    "Component #{} requires bitWidth === 1 and nodes.length === 1.",
                    comp_id.0
                ),
                "UnsupportedBitWidth",
                "v1 requires bitWidth === 1 and nodes.length === 1.".to_string(),
                Some(comp_id.0),
                None,
                None,
            ));
        };

        let [raw_node_val] = nodes_arr.as_slice() else {
            return Err(validation_error_with_diag(
                format!(
                    "Component #{} requires bitWidth === 1 and nodes.length === 1.",
                    comp_id.0
                ),
                "UnsupportedBitWidth",
                "v1 requires bitWidth === 1 and nodes.length === 1.".to_string(),
                Some(comp_id.0),
                None,
                None,
            ));
        };

        let raw_node_id = match parse_json_int(Some(raw_node_val)) {
            ParsedJsonInt::U64(raw_u64) => match u32::try_from(raw_u64) {
                Ok(node_u32) if node_u32 < node_count => node_u32,
                Ok(node_u32) => {
                    return Err(validation_error_with_diag(
                        format!(
                            "Component #{} references out-of-bounds NodeId {node_u32} (nodeCount={node_count}).",
                            comp_id.0
                        ),
                        "NodeOutOfBounds",
                        format!("NodeId {node_u32} out of bounds [0..{node_count})."),
                        Some(comp_id.0),
                        None,
                        Some(node_u32),
                    ));
                }
                Err(_) => {
                    return Err(validation_error_with_diag(
                        format!(
                            "Component #{} references out-of-bounds NodeId {raw_u64} (nodeCount={node_count}).",
                            comp_id.0
                        ),
                        "NodeOutOfBounds",
                        format!("NodeId {raw_u64} out of bounds [0..{node_count})."),
                        Some(comp_id.0),
                        None,
                        None,
                    ));
                }
            },
            ParsedJsonInt::TooLargeFloat
            | ParsedJsonInt::Negative
            | ParsedJsonInt::NonInteger
            | ParsedJsonInt::NotANumber => {
                return Err(validation_error_with_diag(
                    format!(
                        "Component #{} references out-of-bounds NodeId (nodeCount={node_count}).",
                        comp_id.0
                    ),
                    "NodeOutOfBounds",
                    format!("NodeId out of bounds [0..{node_count})."),
                    Some(comp_id.0),
                    None,
                    None,
                ));
            }
        };

        bindings.push(RawPinBinding {
            bit_width: 1,
            nodes: vec![raw_node_id],
        });
    }

    Ok(bindings)
}

/// Parses and validates a wire netlist JSON string into a `ValidatedNetlist`.
///
/// Stage 1 parses via `serde_json::Value` so JSON syntax errors emit `NETLIST_JSON_SYNTAX_ERROR`.
/// Stage 2 extracts `RawNetlist` structurally in exact parity order with `mockSimEngine.ts`
/// and proves all invariants via `ValidatedNetlist::try_from`.
pub fn parse_netlist_json(netlist_json: &str) -> Result<ValidatedNetlist, WasmCommandErrorDto> {
    let root_val: Value =
        serde_json::from_str(netlist_json).map_err(|err| WasmCommandErrorDto {
            code: CODE_NETLIST_JSON_SYNTAX_ERROR,
            message: err.to_string(),
            diagnostic: None,
        })?;

    let Some(root) = root_val.as_object() else {
        return Err(validation_error_no_diag(
            "Netlist root must be a JSON object.".to_string(),
        ));
    };

    if parse_u32(root.get("schemaVersion")) != Some(SUPPORTED_SCHEMA_VERSION.0) {
        return Err(validation_error_with_diag(
            format!(
                "Unsupported netlist schemaVersion (expected {}).",
                SUPPORTED_SCHEMA_VERSION.0
            ),
            "UnsupportedSchemaVersion",
            format!(
                "Unsupported schemaVersion (expected {}).",
                SUPPORTED_SCHEMA_VERSION.0
            ),
            None,
            None,
            None,
        ));
    }

    let Some(netlist_generation) = parse_u32(root.get("netlistGeneration")).filter(|&v| v >= 1)
    else {
        return Err(validation_error_with_diag(
            "Invalid netlistGeneration (expected uint32 >= 1).".to_string(),
            "InvalidParam",
            "netlistGeneration must be a positive 32-bit integer.".to_string(),
            None,
            None,
            None,
        ));
    };

    let Some(node_count) = parse_u32(root.get("nodeCount")) else {
        return Err(validation_error_with_diag(
            "Invalid nodeCount (expected uint32 >= 0).".to_string(),
            "InvalidParam",
            "nodeCount must be a non-negative 32-bit integer.".to_string(),
            None,
            None,
            None,
        ));
    };

    let Some(raw_components) = root.get("components").and_then(Value::as_array) else {
        return Err(validation_error_no_diag(
            "Netlist components must be an array.".to_string(),
        ));
    };

    let mut seen_ids = HashSet::with_capacity(raw_components.len());
    let mut driver_by_node: HashMap<NodeId, ComponentId> =
        HashMap::with_capacity(raw_components.len());
    let mut components = Vec::with_capacity(raw_components.len());

    for raw_comp_val in raw_components {
        let Some(comp_obj) = raw_comp_val.as_object() else {
            return Err(validation_error_no_diag(
                "Netlist component entry must be an object.".to_string(),
            ));
        };

        let Some(raw_id) = parse_safe_positive_u64(comp_obj.get("id")) else {
            return Err(validation_error_with_diag(
                format!("Invalid ComponentId (must be in 1..={MAX_SAFE_COMPONENT_ID})."),
                "InvalidComponentId",
                format!("ComponentId must be in 1..{MAX_SAFE_COMPONENT_ID}."),
                None,
                None,
                None,
            ));
        };

        let Some(comp_id) = ComponentId::new(raw_id) else {
            return Err(validation_error_with_diag(
                format!("Invalid ComponentId: {raw_id}."),
                "InvalidComponentId",
                format!("ComponentId {raw_id} must be in 1..{MAX_SAFE_COMPONENT_ID}."),
                None,
                None,
                None,
            ));
        };

        if !seen_ids.insert(comp_id) {
            return Err(validation_error_with_diag(
                format!("Duplicate ComponentId: {raw_id}."),
                "DuplicateComponentId",
                format!("Duplicate ComponentId {raw_id}."),
                Some(raw_id),
                None,
                None,
            ));
        }

        let Some(type_id_str) = comp_obj.get("typeId").and_then(Value::as_str) else {
            return Err(validation_error_with_diag(
                format!("Unknown component typeId on #{raw_id}."),
                "UnknownComponentType",
                "Unknown component typeId.".to_string(),
                Some(raw_id),
                None,
                None,
            ));
        };

        let Some(kind_id) = ComponentKindId::from_type_id(type_id_str) else {
            return Err(validation_error_with_diag(
                format!("Unknown component typeId: \"{type_id_str}\" on #{raw_id}."),
                "UnknownComponentType",
                format!("Unknown typeId \"{type_id_str}\"."),
                Some(raw_id),
                None,
                None,
            ));
        };

        let inputs = extract_pin_bindings(
            comp_id,
            PinDirection::Input,
            comp_obj.get("inputs"),
            usize::from(kind_id.input_arity()),
            node_count,
        )?;

        let outputs = extract_pin_bindings(
            comp_id,
            PinDirection::Output,
            comp_obj.get("outputs"),
            usize::from(kind_id.output_arity()),
            node_count,
        )?;

        for out_pin in &outputs {
            if let Some(&raw_out_node) = out_pin.nodes.first() {
                let out_node = NodeId(raw_out_node);
                if let Some(&first_driver) = driver_by_node.get(&out_node) {
                    return Err(validation_error_with_diag(
                        format!(
                            "Node {raw_out_node} driven by both #{} and #{raw_id}.",
                            first_driver.0
                        ),
                        "MultiDriverNode",
                        format!("Multi-driver contention on Node {raw_out_node}."),
                        Some(first_driver.0),
                        Some(raw_id),
                        Some(raw_out_node),
                    ));
                }
                driver_by_node.insert(out_node, comp_id);
            }
        }

        let params_obj = comp_obj.get("params").and_then(Value::as_object);
        let params = match kind_id {
            ComponentKindId::IoSwitch => {
                let default_state_val = params_obj.and_then(|p| p.get("defaultState"));
                let Some(default_state_u8) =
                    parse_u32(default_state_val).and_then(|v| u8::try_from(v).ok())
                else {
                    return Err(validation_error_with_diag(
                        format!("io_switch #{raw_id} requires defaultState 0 | 1."),
                        "InvalidParam",
                        "io_switch.params.defaultState must be 0 or 1.".to_string(),
                        Some(raw_id),
                        None,
                        None,
                    ));
                };
                if LogicLevel::from_u8(default_state_u8).is_none() {
                    return Err(validation_error_with_diag(
                        format!("io_switch #{raw_id} requires defaultState 0 | 1."),
                        "InvalidParam",
                        "io_switch.params.defaultState must be 0 or 1.".to_string(),
                        Some(raw_id),
                        None,
                        None,
                    ));
                }
                RawComponentParams {
                    default_state: Some(default_state_u8),
                    ..RawComponentParams::default()
                }
            }
            ComponentKindId::IoClock => {
                let half_period_val = params_obj.and_then(|p| p.get("halfPeriodTicks"));
                let Some(half_period) = parse_safe_positive_u64(half_period_val) else {
                    return Err(validation_error_with_diag(
                        format!("io_clock #{raw_id} requires integer halfPeriodTicks >= 1."),
                        "InvalidParam",
                        "io_clock.params.halfPeriodTicks must be safe integer >= 1.".to_string(),
                        Some(raw_id),
                        None,
                        None,
                    ));
                };
                RawComponentParams {
                    half_period_ticks: Some(half_period),
                    ..RawComponentParams::default()
                }
            }
            ComponentKindId::IoInput8 | ComponentKindId::IoAsciiInput => {
                let label = kind_id.as_type_id();
                if let Some(raw_params) = comp_obj.get("params") {
                    if !raw_params.is_object() {
                        return Err(validation_error_with_diag(
                            format!("{label} #{raw_id} params must be an object."),
                            "InvalidParam",
                            format!("{label}.params must be an object."),
                            Some(raw_id),
                            None,
                            None,
                        ));
                    }
                }
                let value = match params_obj.and_then(|p| p.get("value")) {
                    None => None,
                    Some(raw_val) => {
                        let Some(parsed_u8) =
                            parse_u32(Some(raw_val)).and_then(|v| u8::try_from(v).ok())
                        else {
                            return Err(validation_error_with_diag(
                                format!("{label} #{raw_id} requires integer value in 0..=255."),
                                "InvalidParam",
                                format!("{label}.params.value must be an integer in 0..=255."),
                                Some(raw_id),
                                None,
                                None,
                            ));
                        };
                        Some(u64::from(parsed_u8))
                    }
                };
                RawComponentParams {
                    value,
                    ..RawComponentParams::default()
                }
            }
            ComponentKindId::MemRw64k => {
                if let Some(raw_params) = comp_obj.get("params") {
                    if !raw_params.is_object() {
                        return Err(validation_error_with_diag(
                            format!("mem_rw_64k #{raw_id} params must be an object."),
                            "InvalidParam",
                            "mem_rw_64k.params must be an object.".to_string(),
                            Some(raw_id),
                            None,
                            None,
                        ));
                    }
                }
                let read_only = match params_obj.and_then(|p| p.get("readOnly")) {
                    None => None,
                    Some(raw_ro) => {
                        let Some(b) = raw_ro.as_bool() else {
                            return Err(validation_error_with_diag(
                                format!("mem_rw_64k #{raw_id} readOnly must be a boolean."),
                                "InvalidParam",
                                "mem_rw_64k.params.readOnly must be a boolean.".to_string(),
                                Some(raw_id),
                                None,
                                None,
                            ));
                        };
                        Some(b)
                    }
                };
                let initial_chunks = match params_obj.and_then(|p| p.get("initialChunks")) {
                    None => None,
                    Some(raw_chunks_val) => {
                        let Some(arr) = raw_chunks_val.as_array() else {
                            return Err(validation_error_with_diag(
                                format!("mem_rw_64k #{raw_id} initialChunks must be an array."),
                                "InvalidParam",
                                "mem_rw_64k.params.initialChunks must be an array.".to_string(),
                                Some(raw_id),
                                None,
                                None,
                            ));
                        };
                        let mut chunks = Vec::with_capacity(arr.len());
                        for (idx, chunk_val) in arr.iter().enumerate() {
                            let Some(chunk_obj) = chunk_val.as_object() else {
                                return Err(validation_error_with_diag(
                                    format!(
                                        "mem_rw_64k #{raw_id} initialChunks[{idx}] must be an object."
                                    ),
                                    "InvalidParam",
                                    "initialChunks entry must be an object.".to_string(),
                                    Some(raw_id),
                                    None,
                                    None,
                                ));
                            };
                            let Some(offset) =
                                parse_u32(chunk_obj.get("offset")).filter(|&o| o <= 65_535)
                            else {
                                return Err(validation_error_with_diag(
                                    format!(
                                        "mem_rw_64k #{raw_id} initialChunks[{idx}].offset must be an integer in 0..=65535."
                                    ),
                                    "InvalidParam",
                                    "initialChunks.offset must be an integer in 0..=65535."
                                        .to_string(),
                                    Some(raw_id),
                                    None,
                                    None,
                                ));
                            };
                            let Some(data_b64) = chunk_obj.get("dataB64").and_then(Value::as_str)
                            else {
                                return Err(validation_error_with_diag(
                                    format!(
                                        "mem_rw_64k #{raw_id} initialChunks[{idx}].dataB64 must be a string."
                                    ),
                                    "InvalidParam",
                                    "initialChunks.dataB64 must be a base64 string.".to_string(),
                                    Some(raw_id),
                                    None,
                                    None,
                                ));
                            };
                            chunks.push(RawMemoryChunk {
                                offset: u64::from(offset),
                                data_b64: data_b64.to_string(),
                            });
                        }
                        Some(chunks)
                    }
                };
                RawComponentParams {
                    read_only,
                    initial_chunks,
                    ..RawComponentParams::default()
                }
            }
            ComponentKindId::GateNot
            | ComponentKindId::GateAnd
            | ComponentKindId::GateNand
            | ComponentKindId::GateOr
            | ComponentKindId::GateNor
            | ComponentKindId::GateXor
            | ComponentKindId::GateAnd4
            | ComponentKindId::GateAnd8
            | ComponentKindId::GateNor4
            | ComponentKindId::GateNor8
            | ComponentKindId::GateXnor
            | ComponentKindId::Mux2To1_1
            | ComponentKindId::Mux2To1_4
            | ComponentKindId::Mux2To1_8
            | ComponentKindId::Mux4To1_1
            | ComponentKindId::Mux4To1_4
            | ComponentKindId::FfD
            | ComponentKindId::FfSr
            | ComponentKindId::FfJk
            | ComponentKindId::FfT
            | ComponentKindId::SeqLatch8
            | ComponentKindId::SeqCounter8
            | ComponentKindId::SeqRollLatch8
            | ComponentKindId::ArithAdder8
            | ComponentKindId::ArithAlu8
            | ComponentKindId::IoButton
            | ComponentKindId::IoLed
            | ComponentKindId::Io7Seg
            | ComponentKindId::IoColorLed
            | ComponentKindId::IoScope8
            | ComponentKindId::IoAsciiDisplay
            | ComponentKindId::IoDotMatrix16
            | ComponentKindId::SeqReg8
            | ComponentKindId::SeqReg4
            | ComponentKindId::SeqPc8
            | ComponentKindId::SeqRegfile4x8
            | ComponentKindId::SeqRing4
            | ComponentKindId::Dec2To4
            | ComponentKindId::Dec3To8
            | ComponentKindId::Mux4To1_8
            | ComponentKindId::Mux8To1_1
            | ComponentKindId::IoConst1 => RawComponentParams::default(),
        };

        components.push(RawComponent {
            id: raw_id,
            type_id: type_id_str.to_string(),
            inputs,
            outputs,
            params,
        });
    }

    let raw = RawNetlist {
        schema_version: SUPPORTED_SCHEMA_VERSION.0,
        netlist_generation,
        node_count,
        components,
    };

    ValidatedNetlist::try_from(raw).map_err(|err| WasmCommandErrorDto::from_netlist_error(&err))
}
