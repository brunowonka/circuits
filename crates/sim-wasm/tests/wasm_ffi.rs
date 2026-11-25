#![forbid(unsafe_code)]

use serde_json::{json, Value};
use sim_core::MAX_SAFE_COMPONENT_ID;
use sim_wasm::{
    ipc_protocol_version, max_safe_component_id, parse_schema_version, WasmSimEngine,
    IPC_PROTOCOL_VERSION,
};

fn parse_error_json(raw: &str) -> Result<Value, String> {
    if raw.is_empty() {
        return Err("expected non-empty error JSON, got empty string".to_string());
    }
    serde_json::from_str::<Value>(raw).map_err(|err| format!("error JSON parse failed: {err}"))
}

fn assert_eq_val<T: PartialEq + core::fmt::Debug>(
    actual: &T,
    expected: &T,
    ctx: &str,
) -> Result<(), String> {
    if actual != expected {
        return Err(format!("{ctx}: expected {expected:?}, got {actual:?}"));
    }
    Ok(())
}

fn assert_ok_load(
    engine: &mut WasmSimEngine,
    netlist_json: &str,
    preserve_state: bool,
    held_buttons_json: &str,
    max_nodes: u32,
) -> Result<(), String> {
    let res = engine.load_netlist(netlist_json, preserve_state, held_buttons_json, max_nodes);
    if !res.is_empty() {
        return Err(format!("expected load_netlist success, got error: {res}"));
    }
    Ok(())
}

fn assert_error_code(raw_err: &str, expected_code: &str, ctx: &str) -> Result<Value, String> {
    let val = parse_error_json(raw_err)?;
    let code = val
        .get("code")
        .and_then(Value::as_str)
        .ok_or_else(|| format!("{ctx}: missing string `code` in {raw_err}"))?;
    assert_eq_val(&code, &expected_code, ctx)?;
    let msg = val
        .get("message")
        .and_then(Value::as_str)
        .ok_or_else(|| format!("{ctx}: missing string `message` in {raw_err}"))?;
    if msg.is_empty() {
        return Err(format!("{ctx}: `message` must not be empty"));
    }
    Ok(val)
}

fn assert_diagnostic(
    raw_err: &str,
    expected_kind: &str,
    expected_component_id: Option<u64>,
    expected_secondary_id: Option<u64>,
    expected_node_id: Option<u32>,
    ctx: &str,
) -> Result<(), String> {
    let val = assert_error_code(raw_err, "NETLIST_VALIDATION_ERROR", ctx)?;
    let diag = val
        .get("diagnostic")
        .and_then(Value::as_object)
        .ok_or_else(|| format!("{ctx}: missing `diagnostic` object in {raw_err}"))?;

    let kind = diag
        .get("kind")
        .and_then(Value::as_str)
        .ok_or_else(|| format!("{ctx}: missing `diagnostic.kind` in {raw_err}"))?;
    assert_eq_val(&kind, &expected_kind, ctx)?;

    let diag_msg = diag
        .get("message")
        .and_then(Value::as_str)
        .ok_or_else(|| format!("{ctx}: missing `diagnostic.message` in {raw_err}"))?;
    if diag_msg.is_empty() {
        return Err(format!("{ctx}: `diagnostic.message` must not be empty"));
    }

    match expected_component_id {
        Some(expected_id) => {
            let actual = diag.get("componentId").and_then(Value::as_u64);
            assert_eq_val(&actual, &Some(expected_id), ctx)?;
        }
        None => {
            if diag.contains_key("componentId") {
                return Err(format!(
                    "{ctx}: expected `componentId` to be omitted when None, got {raw_err}"
                ));
            }
        }
    }

    match expected_secondary_id {
        Some(expected_sec) => {
            let actual = diag.get("secondaryComponentId").and_then(Value::as_u64);
            assert_eq_val(&actual, &Some(expected_sec), ctx)?;
        }
        None => {
            if diag.contains_key("secondaryComponentId") {
                return Err(format!(
                    "{ctx}: expected `secondaryComponentId` to be omitted when None, got {raw_err}"
                ));
            }
        }
    }

    match expected_node_id {
        Some(expected_node) => {
            let actual = diag
                .get("nodeId")
                .and_then(Value::as_u64)
                .and_then(|v| u32::try_from(v).ok());
            assert_eq_val(&actual, &Some(expected_node), ctx)?;
        }
        None => {
            if diag.contains_key("nodeId") {
                return Err(format!(
                    "{ctx}: expected `nodeId` to be omitted when None, got {raw_err}"
                ));
            }
        }
    }

    Ok(())
}

fn minimal_valid_inverter_json(generation: u32) -> String {
    json!({
        "schemaVersion": 1,
        "netlistGeneration": generation,
        "nodeCount": 2,
        "components": [
            {
                "id": 1,
                "typeId": "io_switch",
                "inputs": [],
                "outputs": [{ "bitWidth": 1, "nodes": [0] }],
                "params": { "defaultState": 0 }
            },
            {
                "id": 2,
                "typeId": "gate_not",
                "inputs": [{ "bitWidth": 1, "nodes": [0] }],
                "outputs": [{ "bitWidth": 1, "nodes": [1] }],
                "params": {}
            }
        ]
    })
    .to_string()
}

#[test]
fn phase1_exports_and_initial_state_are_preserved() -> Result<(), String> {
    assert_eq_val(&IPC_PROTOCOL_VERSION, &1, "IPC_PROTOCOL_VERSION")?;
    assert_eq_val(&ipc_protocol_version(), &1, "ipc_protocol_version()")?;
    assert_eq_val(
        &max_safe_component_id(),
        &(MAX_SAFE_COMPONENT_ID as f64),
        "max_safe_component_id()",
    )?;
    assert_eq_val(
        &parse_schema_version(r#"{"schemaVersion":1}"#),
        &Ok(1),
        "parse_schema_version valid",
    )?;
    if parse_schema_version("not-json").is_ok() {
        return Err("parse_schema_version must reject malformed JSON".to_string());
    }

    let mut engine = WasmSimEngine::default();
    assert_eq_val(&engine.current_tick(), &0, "initial tick")?;
    assert_eq_val(&engine.node_count(), &0, "initial node_count")?;
    assert_eq_val(&engine.netlist_generation(), &0, "initial generation")?;
    if engine.sync_node_states_ptr().is_null() {
        return Err(
            "sync_node_states_ptr must return non-null dangling ptr when empty".to_string(),
        );
    }

    for slot in [0_u32, 1, 7, u32::MAX] {
        assert_eq_val(&engine.vram_region_count(), &0, "vram_region_count")?;
        assert_eq_val(
            &engine.take_vram_dirty_flag(slot),
            &false,
            "take_vram_dirty_flag",
        )?;
        assert_eq_val(&engine.vram_slice_len(slot), &0, "vram_slice_len")?;
        if engine.sync_vram_slice_ptr(slot).is_null() {
            return Err("sync_vram_slice_ptr must never return null".to_string());
        }
    }

    Ok(())
}

#[test]
fn json_syntax_vs_non_object_vs_wrong_field_types() -> Result<(), String> {
    let mut engine = WasmSimEngine::new();

    for syntax_bad in ["", "{bad json", "1e400", "[1, 2,"] {
        let err = engine.load_netlist(syntax_bad, false, "[]", 64);
        let val = assert_error_code(&err, "NETLIST_JSON_SYNTAX_ERROR", syntax_bad)?;
        if val.get("diagnostic").is_some() {
            return Err(format!(
                "{syntax_bad}: NETLIST_JSON_SYNTAX_ERROR must omit diagnostic, got {err}"
            ));
        }
    }

    for non_obj in ["null", "[]", "42", "true", "\"hello\""] {
        let err = engine.load_netlist(non_obj, false, "[]", 64);
        let val = assert_error_code(&err, "NETLIST_VALIDATION_ERROR", non_obj)?;
        if val.get("diagnostic").is_some() {
            return Err(format!(
                "{non_obj}: non-object root must omit diagnostic, got {err}"
            ));
        }
    }

    let wrong_schema_type =
        r#"{"schemaVersion":"1","netlistGeneration":1,"nodeCount":0,"components":[]}"#;
    assert_diagnostic(
        &engine.load_netlist(wrong_schema_type, false, "[]", 64),
        "UnsupportedSchemaVersion",
        None,
        None,
        None,
        "schemaVersion as string",
    )?;

    let wrong_gen_type =
        r#"{"schemaVersion":1,"netlistGeneration":"1","nodeCount":0,"components":[]}"#;
    assert_diagnostic(
        &engine.load_netlist(wrong_gen_type, false, "[]", 64),
        "InvalidParam",
        None,
        None,
        None,
        "netlistGeneration as string",
    )?;

    let wrong_node_count_type =
        r#"{"schemaVersion":1,"netlistGeneration":1,"nodeCount":"0","components":[]}"#;
    assert_diagnostic(
        &engine.load_netlist(wrong_node_count_type, false, "[]", 64),
        "InvalidParam",
        None,
        None,
        None,
        "nodeCount as string",
    )?;

    let non_array_components =
        r#"{"schemaVersion":1,"netlistGeneration":1,"nodeCount":0,"components":{}}"#;
    let err = engine.load_netlist(non_array_components, false, "[]", 64);
    let val = assert_error_code(&err, "NETLIST_VALIDATION_ERROR", "components as object")?;
    if val.get("diagnostic").is_some() {
        return Err("non-array components must omit diagnostic".to_string());
    }

    for bad_comp in ["null", "[]", "123", "\"gate_not\""] {
        let payload = format!(
            r#"{{"schemaVersion":1,"netlistGeneration":1,"nodeCount":0,"components":[{bad_comp}]}}"#
        );
        let err = engine.load_netlist(&payload, false, "[]", 64);
        let val = assert_error_code(&err, "NETLIST_VALIDATION_ERROR", bad_comp)?;
        if val.get("diagnostic").is_some() {
            return Err(format!(
                "{bad_comp}: non-object component must omit diagnostic"
            ));
        }
    }

    Ok(())
}

#[test]
fn all_nine_netlist_diagnostic_kinds_and_camel_case_json() -> Result<(), String> {
    let mut engine = WasmSimEngine::new();

    // 1. UnsupportedSchemaVersion
    for bad_schema in [
        json!(0),
        json!(2),
        json!(-1),
        json!(1.5),
        json!(1e20),
        Value::Null,
    ] {
        let netlist = json!({
            "schemaVersion": bad_schema,
            "netlistGeneration": 1,
            "nodeCount": 0,
            "components": []
        })
        .to_string();
        assert_diagnostic(
            &engine.load_netlist(&netlist, false, "[]", 64),
            "UnsupportedSchemaVersion",
            None,
            None,
            None,
            "UnsupportedSchemaVersion",
        )?;
    }

    // 2. InvalidComponentId
    for bad_id in [
        json!(0),
        json!(-1),
        json!(1.5),
        json!(MAX_SAFE_COMPONENT_ID + 1),
        json!(1e20),
        json!("1"),
        Value::Null,
    ] {
        let netlist = json!({
            "schemaVersion": 1,
            "netlistGeneration": 1,
            "nodeCount": 1,
            "components": [{
                "id": bad_id,
                "typeId": "io_button",
                "inputs": [],
                "outputs": [{ "bitWidth": 1, "nodes": [0] }],
                "params": {}
            }]
        })
        .to_string();
        assert_diagnostic(
            &engine.load_netlist(&netlist, false, "[]", 64),
            "InvalidComponentId",
            None,
            None,
            None,
            "InvalidComponentId",
        )?;
    }

    // 3. DuplicateComponentId
    let dup_id = json!({
        "schemaVersion": 1,
        "netlistGeneration": 1,
        "nodeCount": 2,
        "components": [
            { "id": 10, "typeId": "io_button", "inputs": [], "outputs": [{ "bitWidth": 1, "nodes": [0] }], "params": {} },
            { "id": 10, "typeId": "io_button", "inputs": [], "outputs": [{ "bitWidth": 1, "nodes": [1] }], "params": {} }
        ]
    })
    .to_string();
    assert_diagnostic(
        &engine.load_netlist(&dup_id, false, "[]", 64),
        "DuplicateComponentId",
        Some(10),
        None,
        None,
        "DuplicateComponentId",
    )?;

    // 4. UnknownComponentType
    for bad_type in [json!("gate_magic"), json!(123), Value::Null] {
        let netlist = json!({
            "schemaVersion": 1,
            "netlistGeneration": 1,
            "nodeCount": 1,
            "components": [{
                "id": 4,
                "typeId": bad_type,
                "inputs": [],
                "outputs": [],
                "params": {}
            }]
        })
        .to_string();
        assert_diagnostic(
            &engine.load_netlist(&netlist, false, "[]", 64),
            "UnknownComponentType",
            Some(4),
            None,
            None,
            "UnknownComponentType",
        )?;
    }

    // 5. InvalidPinArity (including non-array inputs on 0-arity io_button)
    let bad_zero_arity_non_array = json!({
        "schemaVersion": 1,
        "netlistGeneration": 1,
        "nodeCount": 1,
        "components": [{
            "id": 5,
            "typeId": "io_button",
            "inputs": "bad",
            "outputs": [{ "bitWidth": 1, "nodes": [0] }],
            "params": {}
        }]
    })
    .to_string();
    assert_diagnostic(
        &engine.load_netlist(&bad_zero_arity_non_array, false, "[]", 64),
        "InvalidPinArity",
        Some(5),
        None,
        None,
        "io_button non-array inputs",
    )?;

    let bad_gate_arity = json!({
        "schemaVersion": 1,
        "netlistGeneration": 1,
        "nodeCount": 2,
        "components": [{
            "id": 6,
            "typeId": "gate_not",
            "inputs": [],
            "outputs": [{ "bitWidth": 1, "nodes": [1] }],
            "params": {}
        }]
    })
    .to_string();
    assert_diagnostic(
        &engine.load_netlist(&bad_gate_arity, false, "[]", 64),
        "InvalidPinArity",
        Some(6),
        None,
        None,
        "gate_not 0 inputs",
    )?;

    let bad_led_outputs = json!({
        "schemaVersion": 1,
        "netlistGeneration": 1,
        "nodeCount": 2,
        "components": [{
            "id": 7,
            "typeId": "io_led",
            "inputs": [{ "bitWidth": 1, "nodes": [0] }],
            "outputs": [{ "bitWidth": 1, "nodes": [1] }],
            "params": {}
        }]
    })
    .to_string();
    assert_diagnostic(
        &engine.load_netlist(&bad_led_outputs, false, "[]", 64),
        "InvalidPinArity",
        Some(7),
        None,
        None,
        "io_led 1 output",
    )?;

    // 6. UnsupportedBitWidth
    for bad_pin in [
        Value::Null,
        json!([]),
        json!(42),
        json!({ "bitWidth": 2, "nodes": [0] }),
        json!({ "bitWidth": "1", "nodes": [0] }),
        json!({ "bitWidth": 1, "nodes": [] }),
        json!({ "bitWidth": 1, "nodes": [0, 1] }),
        json!({ "bitWidth": 1, "nodes": "bad" }),
    ] {
        let netlist = json!({
            "schemaVersion": 1,
            "netlistGeneration": 1,
            "nodeCount": 2,
            "components": [{
                "id": 8,
                "typeId": "io_led",
                "inputs": [bad_pin],
                "outputs": [],
                "params": {}
            }]
        })
        .to_string();
        assert_diagnostic(
            &engine.load_netlist(&netlist, false, "[]", 64),
            "UnsupportedBitWidth",
            Some(8),
            None,
            None,
            "UnsupportedBitWidth",
        )?;
    }

    // 7. NodeOutOfBounds
    let oob_u32 = json!({
        "schemaVersion": 1,
        "netlistGeneration": 1,
        "nodeCount": 2,
        "components": [{
            "id": 9,
            "typeId": "io_led",
            "inputs": [{ "bitWidth": 1, "nodes": [2] }],
            "outputs": [],
            "params": {}
        }]
    })
    .to_string();
    assert_diagnostic(
        &engine.load_netlist(&oob_u32, false, "[]", 64),
        "NodeOutOfBounds",
        Some(9),
        None,
        Some(2),
        "NodeOutOfBounds u32",
    )?;

    for oob_non_u32 in [
        json!(-1),
        json!(1.5),
        json!("0"),
        json!(4_294_967_296_u64),
        json!(1e20),
    ] {
        let netlist = json!({
            "schemaVersion": 1,
            "netlistGeneration": 1,
            "nodeCount": 2,
            "components": [{
                "id": 9,
                "typeId": "io_led",
                "inputs": [{ "bitWidth": 1, "nodes": [oob_non_u32] }],
                "outputs": [],
                "params": {}
            }]
        })
        .to_string();
        assert_diagnostic(
            &engine.load_netlist(&netlist, false, "[]", 64),
            "NodeOutOfBounds",
            Some(9),
            None,
            None,
            "NodeOutOfBounds non-u32 omits nodeId",
        )?;
    }

    // 8. MultiDriverNode
    let multi_driver = json!({
        "schemaVersion": 1,
        "netlistGeneration": 1,
        "nodeCount": 2,
        "components": [
            { "id": 11, "typeId": "io_button", "inputs": [], "outputs": [{ "bitWidth": 1, "nodes": [1] }], "params": {} },
            { "id": 22, "typeId": "io_switch", "inputs": [], "outputs": [{ "bitWidth": 1, "nodes": [1] }], "params": { "defaultState": 0 } }
        ]
    })
    .to_string();
    assert_diagnostic(
        &engine.load_netlist(&multi_driver, false, "[]", 64),
        "MultiDriverNode",
        Some(11),
        Some(22),
        Some(1),
        "MultiDriverNode",
    )?;

    // 9. InvalidParam (header + io_switch + io_clock)
    for bad_gen in [json!(0), json!(-1), json!(1.5), json!(4_294_967_296_u64)] {
        let netlist = json!({
            "schemaVersion": 1,
            "netlistGeneration": bad_gen,
            "nodeCount": 0,
            "components": []
        })
        .to_string();
        assert_diagnostic(
            &engine.load_netlist(&netlist, false, "[]", 64),
            "InvalidParam",
            None,
            None,
            None,
            "header netlistGeneration InvalidParam",
        )?;
    }

    for bad_nodes in [json!(-1), json!(1.5), json!(4_294_967_296_u64)] {
        let netlist = json!({
            "schemaVersion": 1,
            "netlistGeneration": 1,
            "nodeCount": bad_nodes,
            "components": []
        })
        .to_string();
        assert_diagnostic(
            &engine.load_netlist(&netlist, false, "[]", 64),
            "InvalidParam",
            None,
            None,
            None,
            "header nodeCount InvalidParam",
        )?;
    }

    for bad_default in [
        Value::Null,
        json!(2),
        json!(-1),
        json!(0.5),
        json!("1"),
        json!(true),
    ] {
        let netlist = json!({
            "schemaVersion": 1,
            "netlistGeneration": 1,
            "nodeCount": 1,
            "components": [{
                "id": 12,
                "typeId": "io_switch",
                "inputs": [],
                "outputs": [{ "bitWidth": 1, "nodes": [0] }],
                "params": { "defaultState": bad_default }
            }]
        })
        .to_string();
        assert_diagnostic(
            &engine.load_netlist(&netlist, false, "[]", 64),
            "InvalidParam",
            Some(12),
            None,
            None,
            "io_switch defaultState InvalidParam",
        )?;
    }

    for bad_hp in [
        Value::Null,
        json!(0),
        json!(-4),
        json!(2.5),
        json!("10"),
        json!(MAX_SAFE_COMPONENT_ID + 1),
        json!(1e20),
    ] {
        let netlist = json!({
            "schemaVersion": 1,
            "netlistGeneration": 1,
            "nodeCount": 1,
            "components": [{
                "id": 13,
                "typeId": "io_clock",
                "inputs": [],
                "outputs": [{ "bitWidth": 1, "nodes": [0] }],
                "params": { "halfPeriodTicks": bad_hp }
            }]
        })
        .to_string();
        assert_diagnostic(
            &engine.load_netlist(&netlist, false, "[]", 64),
            "InvalidParam",
            Some(13),
            None,
            None,
            "io_clock halfPeriodTicks InvalidParam",
        )?;
    }

    Ok(())
}

#[test]
fn json_number_edge_cases_and_validation_precedence() -> Result<(), String> {
    let mut engine = WasmSimEngine::new();

    // Valid JS-equivalent float/exponent representations + stripped visual fields
    let float_int_netlist = format!(
        r#"{{
            "schemaVersion": 1.0,
            "netlistGeneration": 1e0,
            "nodeCount": 2.0,
            "extraRoot": "ignored",
            "components": [
                {{
                    "id": 1.0,
                    "typeId": "io_switch",
                    "inputs": [],
                    "outputs": [{{ "bitWidth": 1.0, "nodes": [0.0] }}],
                    "params": {{ "defaultState": 1.0, "extra": true }},
                    "x": 10,
                    "y": 20
                }},
                {{
                    "id": {MAX_SAFE_COMPONENT_ID},
                    "typeId": "io_clock",
                    "inputs": [],
                    "outputs": [{{ "bitWidth": 1, "nodes": [1] }}],
                    "params": {{ "halfPeriodTicks": {MAX_SAFE_COMPONENT_ID} }}
                }}
            ]
        }}"#
    );
    assert_ok_load(&mut engine, &float_int_netlist, false, "[]", 16)?;
    assert_eq_val(&engine.node_count(), &2, "float_int node_count")?;
    assert_eq_val(&engine.netlist_generation(), &1, "float_int generation")?;

    // Valid 1e5 ID and u32::MAX nodeCount when max_nodes allows
    let exp_netlist = r#"{
        "schemaVersion": 1,
        "netlistGeneration": 2,
        "nodeCount": 1,
        "components": [
            {
                "id": 1e5,
                "typeId": "io_clock",
                "inputs": [],
                "outputs": [{ "bitWidth": 1, "nodes": [0] }],
                "params": { "halfPeriodTicks": 1e2 }
            }
        ]
    }"#;
    assert_ok_load(&mut engine, exp_netlist, false, "[]", 16)?;
    assert_eq_val(
        &engine.apply_input_poke(100_000, 1, 1),
        &false,
        "io_clock ignores pokes",
    )?;

    // Precedence 1: schemaVersion: 2 + bad netlistGeneration -> UnsupportedSchemaVersion
    let prec_schema = r#"{
        "schemaVersion": 2,
        "netlistGeneration": "bad",
        "nodeCount": "bad",
        "components": "bad"
    }"#;
    assert_diagnostic(
        &engine.load_netlist(prec_schema, false, "[]", 64),
        "UnsupportedSchemaVersion",
        None,
        None,
        None,
        "schema precedence",
    )?;

    // Precedence 2: comp 1 InvalidParam + comp 2 id:"bad" -> InvalidParam on comp 1
    let prec_comp = json!({
        "schemaVersion": 1,
        "netlistGeneration": 1,
        "nodeCount": 2,
        "components": [
            {
                "id": 1,
                "typeId": "io_switch",
                "inputs": [],
                "outputs": [{ "bitWidth": 1, "nodes": [0] }],
                "params": { "defaultState": 2 }
            },
            {
                "id": "bad",
                "typeId": "io_button",
                "inputs": [],
                "outputs": [{ "bitWidth": 1, "nodes": [1] }],
                "params": {}
            }
        ]
    })
    .to_string();
    assert_diagnostic(
        &engine.load_netlist(&prec_comp, false, "[]", 64),
        "InvalidParam",
        Some(1),
        None,
        None,
        "sequential component precedence",
    )?;

    // Precedence 3: bitWidth: 2 + nodes: [999] -> UnsupportedBitWidth before NodeOutOfBounds
    let prec_pin = json!({
        "schemaVersion": 1,
        "netlistGeneration": 1,
        "nodeCount": 1,
        "components": [{
            "id": 3,
            "typeId": "io_led",
            "inputs": [{ "bitWidth": 2, "nodes": [999] }],
            "outputs": [],
            "params": {}
        }]
    })
    .to_string();
    assert_diagnostic(
        &engine.load_netlist(&prec_pin, false, "[]", 64),
        "UnsupportedBitWidth",
        Some(3),
        None,
        None,
        "bitWidth before NodeOutOfBounds",
    )?;

    // Precedence 4: invalid netlist with nodeCount > max_nodes -> NETLIST_VALIDATION_ERROR first
    let prec_cap = json!({
        "schemaVersion": 2,
        "netlistGeneration": 1,
        "nodeCount": 500,
        "components": []
    })
    .to_string();
    assert_diagnostic(
        &engine.load_netlist(&prec_cap, false, "[]", 4),
        "UnsupportedSchemaVersion",
        None,
        None,
        None,
        "validation before ARENA_CAPACITY_EXCEEDED",
    )?;

    Ok(())
}

#[test]
fn held_buttons_json_validation_and_reset_atomicity() -> Result<(), String> {
    let mut engine = WasmSimEngine::new();

    // Reset while unloaded is a safe no-op
    assert_eq_val(&engine.reset("[]"), &String::new(), "unloaded reset")?;
    assert_eq_val(&engine.current_tick(), &0, "unloaded reset tick")?;

    let button_circuit = json!({
        "schemaVersion": 1,
        "netlistGeneration": 5,
        "nodeCount": 2,
        "components": [
            {
                "id": 1,
                "typeId": "io_button",
                "inputs": [],
                "outputs": [{ "bitWidth": 1, "nodes": [0] }],
                "params": {}
            },
            {
                "id": 2,
                "typeId": "gate_not",
                "inputs": [{ "bitWidth": 1, "nodes": [0] }],
                "outputs": [{ "bitWidth": 1, "nodes": [1] }],
                "params": {}
            }
        ]
    })
    .to_string();

    // Valid held_buttons_json forms (including floats, MAX_SAFE_COMPONENT_ID, duplicates)
    let max_id_arr = format!("[1.0, {MAX_SAFE_COMPONENT_ID}, 1]");
    assert_ok_load(&mut engine, &button_circuit, false, &max_id_arr, 16)?;
    assert_eq_val(&engine.step_single_tick(), &1, "step after held button")?;

    // Invalid held_buttons_json must fail even with preserve_state == true
    for bad_held in [
        "",
        "{bad",
        "null",
        "{}",
        "1",
        "[0]",
        "[-1]",
        "[1.5]",
        "[9007199254740992]",
        "[1e20]",
        "[\"1\"]",
    ] {
        let err_load = engine.load_netlist(&button_circuit, true, bad_held, 16);
        assert_error_code(&err_load, "INVALID_COMMAND_ARGS", bad_held)?;

        let err_reset = engine.reset(bad_held);
        assert_error_code(&err_reset, "INVALID_COMMAND_ARGS", bad_held)?;
    }

    // Prior state preserved after all failed resets/loads
    assert_eq_val(
        &engine.current_tick(),
        &1,
        "tick preserved after invalid reset",
    )?;
    assert_eq_val(
        &engine.netlist_generation(),
        &5,
        "generation preserved after invalid reset",
    )?;

    // Valid reset restores tick to 0 and applies held buttons
    assert_eq_val(&engine.reset("[1]"), &String::new(), "valid reset([1])")?;
    assert_eq_val(&engine.current_tick(), &0, "tick reset to 0")?;

    Ok(())
}

#[test]
fn load_netlist_transactional_atomicity_across_all_error_modes() -> Result<(), String> {
    let mut engine = WasmSimEngine::new();
    let initial = minimal_valid_inverter_json(7);
    assert_ok_load(&mut engine, &initial, false, "[]", 16)?;
    assert_eq_val(&engine.advance_ticks(3), &3, "advance to tick 3")?;
    assert_eq_val(&engine.node_count(), &2, "initial node count")?;
    assert_eq_val(&engine.netlist_generation(), &7, "initial generation")?;

    // 1. INVALID_COMMAND_ARGS
    let err_args = engine.load_netlist(&minimal_valid_inverter_json(8), false, "[0]", 16);
    assert_error_code(&err_args, "INVALID_COMMAND_ARGS", "atomicity invalid args")?;

    // 2. NETLIST_JSON_SYNTAX_ERROR
    let err_syn = engine.load_netlist("{bad", false, "[]", 16);
    assert_error_code(&err_syn, "NETLIST_JSON_SYNTAX_ERROR", "atomicity syntax")?;

    // 3. NETLIST_VALIDATION_ERROR
    let bad_schema = json!({
        "schemaVersion": 2,
        "netlistGeneration": 9,
        "nodeCount": 2,
        "components": []
    })
    .to_string();
    assert_diagnostic(
        &engine.load_netlist(&bad_schema, false, "[]", 16),
        "UnsupportedSchemaVersion",
        None,
        None,
        None,
        "atomicity validation",
    )?;

    // 4a. ARENA_CAPACITY_EXCEEDED (nodeCount > max_nodes)
    let too_many_nodes = json!({
        "schemaVersion": 1,
        "netlistGeneration": 10,
        "nodeCount": 3,
        "components": []
    })
    .to_string();
    let err_cap = engine.load_netlist(&too_many_nodes, false, "[]", 2);
    let val_cap = assert_error_code(&err_cap, "ARENA_CAPACITY_EXCEEDED", "atomicity capacity")?;
    if val_cap.get("diagnostic").is_some() {
        return Err("ARENA_CAPACITY_EXCEEDED must omit diagnostic".to_string());
    }

    // 4b. ARENA_CAPACITY_EXCEEDED with u32::MAX nodeCount (must not OOM)
    let huge_nodes = json!({
        "schemaVersion": 1,
        "netlistGeneration": 11,
        "nodeCount": u32::MAX,
        "components": []
    })
    .to_string();
    let err_huge = engine.load_netlist(&huge_nodes, false, "[]", 16);
    assert_error_code(&err_huge, "ARENA_CAPACITY_EXCEEDED", "atomicity u32::MAX")?;

    // Original circuit must be 100% intact
    assert_eq_val(
        &engine.current_tick(),
        &3,
        "tick preserved after all errors",
    )?;
    assert_eq_val(&engine.node_count(), &2, "node_count preserved")?;
    assert_eq_val(&engine.netlist_generation(), &7, "generation preserved")?;
    assert_eq_val(
        &engine.step_single_tick(),
        &4,
        "original engine still steps",
    )?;

    // Exact boundary nodeCount == max_nodes succeeds
    assert_ok_load(&mut engine, &too_many_nodes, false, "[]", 3)?;
    assert_eq_val(&engine.node_count(), &3, "exact max_nodes boundary")?;
    assert_eq_val(&engine.netlist_generation(), &10, "new generation applied")?;

    Ok(())
}

#[test]
fn ffi_stepping_pokes_preserve_state_and_vram_stubs() -> Result<(), String> {
    let mut engine = WasmSimEngine::new();

    // Circuit without clocks -> step_clock_edge returns 2 (NoClocks)
    let no_clock_circuit = json!({
        "schemaVersion": 1,
        "netlistGeneration": 1,
        "nodeCount": 3,
        "components": [
            { "id": 1, "typeId": "io_button", "inputs": [], "outputs": [{ "bitWidth": 1, "nodes": [0] }], "params": {} },
            { "id": 2, "typeId": "io_switch", "inputs": [], "outputs": [{ "bitWidth": 1, "nodes": [1] }], "params": { "defaultState": 0 } },
            { "id": 3, "typeId": "gate_and", "inputs": [{ "bitWidth": 1, "nodes": [0] }, { "bitWidth": 1, "nodes": [1] }], "outputs": [{ "bitWidth": 1, "nodes": [2] }], "params": {} }
        ]
    })
    .to_string();
    assert_ok_load(&mut engine, &no_clock_circuit, false, "[]", 16)?;
    assert_eq_val(&engine.step_clock_edge(100), &2, "NoClocks outcome")?;

    // Valid pokes
    assert_eq_val(
        &engine.apply_input_poke(1, 1, 1),
        &true,
        "valid button poke",
    )?;
    assert_eq_val(
        &engine.apply_input_poke(2, 2, 1),
        &true,
        "valid switch poke",
    )?;

    // Invalid pokes return false without changing tick
    assert_eq_val(&engine.apply_input_poke(0, 1, 1), &false, "id=0")?;
    assert_eq_val(
        &engine.apply_input_poke(MAX_SAFE_COMPONENT_ID + 1, 1, 1),
        &false,
        "id > MAX_SAFE_COMPONENT_ID",
    )?;
    assert_eq_val(&engine.apply_input_poke(999, 1, 1), &false, "unknown id")?;
    assert_eq_val(
        &engine.apply_input_poke(1, 2, 1),
        &false,
        "button with SwitchSet",
    )?;
    assert_eq_val(
        &engine.apply_input_poke(2, 1, 1),
        &false,
        "switch with ButtonSet",
    )?;
    assert_eq_val(&engine.apply_input_poke(3, 1, 1), &false, "gate poke")?;
    assert_eq_val(&engine.apply_input_poke(1, 0, 1), &false, "input_kind=0")?;
    assert_eq_val(&engine.apply_input_poke(1, 3, 1), &false, "input_kind=3")?;
    assert_eq_val(&engine.apply_input_poke(1, 1, 2), &false, "level=2")?;
    assert_eq_val(&engine.current_tick(), &0, "pokes do not advance tick")?;

    // advance_ticks(0) idempotent, step_single_tick advances by 1
    assert_eq_val(&engine.advance_ticks(0), &0, "advance_ticks(0)")?;
    assert_eq_val(&engine.step_single_tick(), &1, "step_single_tick")?;

    // PreserveState reload keeps tick=1 and switch state
    let preserved_circuit = json!({
        "schemaVersion": 1,
        "netlistGeneration": 2,
        "nodeCount": 4,
        "components": [
            { "id": 1, "typeId": "io_button", "inputs": [], "outputs": [{ "bitWidth": 1, "nodes": [0] }], "params": {} },
            { "id": 2, "typeId": "io_switch", "inputs": [], "outputs": [{ "bitWidth": 1, "nodes": [1] }], "params": { "defaultState": 0 } },
            { "id": 3, "typeId": "gate_and", "inputs": [{ "bitWidth": 1, "nodes": [0] }, { "bitWidth": 1, "nodes": [1] }], "outputs": [{ "bitWidth": 1, "nodes": [2] }], "params": {} },
            { "id": 4, "typeId": "io_clock", "inputs": [], "outputs": [{ "bitWidth": 1, "nodes": [3] }], "params": { "halfPeriodTicks": 50 } }
        ]
    })
    .to_string();
    assert_ok_load(&mut engine, &preserved_circuit, true, "[]", 16)?;
    assert_eq_val(&engine.current_tick(), &1, "preserve_state keeps tick")?;
    assert_eq_val(&engine.netlist_generation(), &2, "generation updated")?;
    if engine.sync_node_states_ptr().is_null() {
        return Err("sync_node_states_ptr must be non-null for 4 nodes".to_string());
    }

    // Clocked circuit: step_clock_edge reaches edge (1) and budget exhausted (3) on busy oscillator
    assert_eq_val(&engine.step_clock_edge(100), &1, "ClockEdgeReached")?;
    assert_eq_val(&engine.current_tick(), &51, "tick at clock edge")?;
    assert_eq_val(
        &engine.advance_ticks(1_000_000),
        &1_000_051,
        "O(1) fast-forward",
    )?;

    let busy_osc_and_clock = json!({
        "schemaVersion": 1,
        "netlistGeneration": 3,
        "nodeCount": 2,
        "components": [
            {
                "id": 1,
                "typeId": "gate_not",
                "inputs": [{ "bitWidth": 1, "nodes": [0] }],
                "outputs": [{ "bitWidth": 1, "nodes": [0] }],
                "params": {}
            },
            {
                "id": 2,
                "typeId": "io_clock",
                "inputs": [],
                "outputs": [{ "bitWidth": 1, "nodes": [1] }],
                "params": { "halfPeriodTicks": 100 }
            }
        ]
    })
    .to_string();
    assert_ok_load(&mut engine, &busy_osc_and_clock, false, "[]", 16)?;
    assert_eq_val(&engine.step_clock_edge(5), &3, "BudgetExhausted outcome")?;
    assert_eq_val(&engine.current_tick(), &5, "tick after budget=5")?;

    // Empty 0-node netlist sync_node_states_ptr stays non-null
    let zero_nodes = json!({
        "schemaVersion": 1,
        "netlistGeneration": 4,
        "nodeCount": 0,
        "components": []
    })
    .to_string();
    assert_ok_load(&mut engine, &zero_nodes, false, "[]", 16)?;
    if engine.sync_node_states_ptr().is_null() {
        return Err("sync_node_states_ptr must be non-null for 0 nodes".to_string());
    }

    Ok(())
}

#[test]
fn ffi_adversarial_boundaries_max_nodes_zero_preserve_atomicity_pin1_params_and_u8_max_poke(
) -> Result<(), String> {
    let mut engine = WasmSimEngine::new();

    // 1. max_nodes == 0 exact boundary (nodeCount: 0 succeeds, nodeCount: 1 fails)
    let zero_nodes = json!({
        "schemaVersion": 1,
        "netlistGeneration": 1,
        "nodeCount": 0,
        "components": []
    })
    .to_string();
    assert_ok_load(&mut engine, &zero_nodes, false, "[]", 0)?;
    assert_eq_val(&engine.node_count(), &0, "max_nodes=0 accepts 0 nodes")?;

    let one_node = json!({
        "schemaVersion": 1,
        "netlistGeneration": 2,
        "nodeCount": 1,
        "components": []
    })
    .to_string();
    assert_error_code(
        &engine.load_netlist(&one_node, false, "[]", 0),
        "ARENA_CAPACITY_EXCEEDED",
        "max_nodes=0 rejects 1 node",
    )?;
    assert_eq_val(&engine.node_count(), &0, "node_count stays 0")?;
    assert_eq_val(&engine.netlist_generation(), &1, "gen stays 1")?;

    // 2. preserve_state = true transactional atomicity across all 4 error modes + sync_node_states_ptr
    let switch_inv = json!({
        "schemaVersion": 1,
        "netlistGeneration": 7,
        "nodeCount": 2,
        "components": [
            { "id": 1, "typeId": "io_switch", "inputs": [], "outputs": [{ "bitWidth": 1, "nodes": [0] }], "params": { "defaultState": 0 } },
            { "id": 2, "typeId": "gate_not", "inputs": [{ "bitWidth": 1, "nodes": [0] }], "outputs": [{ "bitWidth": 1, "nodes": [1] }], "params": {} }
        ]
    })
    .to_string();
    assert_ok_load(&mut engine, &switch_inv, false, "[]", 16)?;
    assert_eq_val(&engine.apply_input_poke(1, 2, 1), &true, "poke switch High")?;
    assert_eq_val(&engine.step_single_tick(), &1, "step to tick 1")?;

    // apply_input_poke(u64::MAX, u8::MAX, u8::MAX) returns false without mutating state
    assert_eq_val(
        &engine.apply_input_poke(u64::MAX, u8::MAX, u8::MAX),
        &false,
        "u64::MAX / u8::MAX poke returns false",
    )?;
    assert_eq_val(
        &engine.current_tick(),
        &1,
        "tick unchanged after invalid poke",
    )?;

    let ptr_before = engine.sync_node_states_ptr();
    if ptr_before.is_null() {
        return Err(
            "sync_node_states_ptr must be non-null before preserve_state errors".to_string(),
        );
    }

    // 2a. INVALID_COMMAND_ARGS with preserve_state = true
    assert_error_code(
        &engine.load_netlist(&one_node, true, "[0]", 16),
        "INVALID_COMMAND_ARGS",
        "preserve_state INVALID_COMMAND_ARGS",
    )?;

    // 2b. NETLIST_JSON_SYNTAX_ERROR with preserve_state = true
    assert_error_code(
        &engine.load_netlist("{bad", true, "[]", 16),
        "NETLIST_JSON_SYNTAX_ERROR",
        "preserve_state NETLIST_JSON_SYNTAX_ERROR",
    )?;

    // 2c. NETLIST_VALIDATION_ERROR with preserve_state = true
    let bad_val = json!({
        "schemaVersion": 1,
        "netlistGeneration": 8,
        "nodeCount": 2,
        "components": [
            { "id": 1, "typeId": "io_clock", "inputs": [], "outputs": [{ "bitWidth": 1, "nodes": [0] }], "params": { "halfPeriodTicks": 0 } }
        ]
    })
    .to_string();
    assert_diagnostic(
        &engine.load_netlist(&bad_val, true, "[]", 16),
        "InvalidParam",
        Some(1),
        None,
        None,
        "preserve_state NETLIST_VALIDATION_ERROR",
    )?;

    // 2d. ARENA_CAPACITY_EXCEEDED with preserve_state = true
    let too_big = json!({
        "schemaVersion": 1,
        "netlistGeneration": 9,
        "nodeCount": 20,
        "components": []
    })
    .to_string();
    assert_error_code(
        &engine.load_netlist(&too_big, true, "[]", 16),
        "ARENA_CAPACITY_EXCEEDED",
        "preserve_state ARENA_CAPACITY_EXCEEDED",
    )?;

    assert_eq_val(
        &engine.current_tick(),
        &1,
        "tick preserved after preserve_state failures",
    )?;
    assert_eq_val(
        &engine.node_count(),
        &2,
        "node_count preserved after preserve_state failures",
    )?;
    assert_eq_val(
        &engine.netlist_generation(),
        &7,
        "generation preserved after preserve_state failures",
    )?;
    let ptr_after = engine.sync_node_states_ptr();
    assert_eq_val(
        &ptr_after,
        &ptr_before,
        "sync_node_states_ptr unchanged after preserve_state failures",
    )?;

    // 3. PinIndex(1) UnsupportedBitWidth on a 2-input gate
    let bad_pin1 = json!({
        "schemaVersion": 1,
        "netlistGeneration": 10,
        "nodeCount": 3,
        "components": [{
            "id": 3,
            "typeId": "gate_and",
            "inputs": [
                { "bitWidth": 1, "nodes": [0] },
                { "bitWidth": 2, "nodes": [1] }
            ],
            "outputs": [{ "bitWidth": 1, "nodes": [2] }],
            "params": {}
        }]
    })
    .to_string();
    assert_diagnostic(
        &engine.load_netlist(&bad_pin1, false, "[]", 16),
        "UnsupportedBitWidth",
        Some(3),
        None,
        None,
        "PinIndex(1) UnsupportedBitWidth on 2-input gate",
    )?;

    // 4. Non-object params ("bad", [], 123) on io_switch and io_clock
    for bad_params in [json!("bad"), json!([]), json!(123)] {
        let bad_switch = json!({
            "schemaVersion": 1,
            "netlistGeneration": 11,
            "nodeCount": 1,
            "components": [{
                "id": 4,
                "typeId": "io_switch",
                "inputs": [],
                "outputs": [{ "bitWidth": 1, "nodes": [0] }],
                "params": bad_params
            }]
        })
        .to_string();
        assert_diagnostic(
            &engine.load_netlist(&bad_switch, false, "[]", 16),
            "InvalidParam",
            Some(4),
            None,
            None,
            "non-object params on io_switch",
        )?;

        let bad_clock = json!({
            "schemaVersion": 1,
            "netlistGeneration": 12,
            "nodeCount": 1,
            "components": [{
                "id": 5,
                "typeId": "io_clock",
                "inputs": [],
                "outputs": [{ "bitWidth": 1, "nodes": [0] }],
                "params": bad_params
            }]
        })
        .to_string();
        assert_diagnostic(
            &engine.load_netlist(&bad_clock, false, "[]", 16),
            "InvalidParam",
            Some(5),
            None,
            None,
            "non-object params on io_clock",
        )?;
    }

    Ok(())
}
