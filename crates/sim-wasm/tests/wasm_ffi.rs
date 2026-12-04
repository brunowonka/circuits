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

    // Clocked circuit: new io_clock(halfPeriodTicks=50) added at tick=1 syncs to global Tick(0) phase (remaining=49 -> edge at tick=50)
    assert_eq_val(&engine.step_clock_edge(100), &1, "ClockEdgeReached")?;
    assert_eq_val(&engine.current_tick(), &50, "tick at clock edge")?;
    assert_eq_val(
        &engine.advance_ticks(1_000_000),
        &1_000_050,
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

fn pin_objs(start: u32, count: u32) -> Vec<Value> {
    (start..start + count)
        .map(|n| json!({ "bitWidth": 1, "nodes": [n] }))
        .collect()
}

#[test]
fn comp_011_to_021_ffi_loading_arities_bounds_and_self_contention() -> Result<(), String> {
    let mut engine = WasmSimEngine::new();

    // Load all 11 new components together + io_clock
    let all_new_net = json!({
        "schemaVersion": 1,
        "netlistGeneration": 1,
        "nodeCount": 49,
        "components": [
            { "id": 1, "typeId": "io_clock", "inputs": [], "outputs": pin_objs(0, 1), "params": { "halfPeriodTicks": 5 } },
            { "id": 2, "typeId": "io_input_8", "inputs": [], "outputs": pin_objs(1, 8), "params": { "value": 42 } },
            { "id": 3, "typeId": "ff_d", "inputs": pin_objs(0, 2), "outputs": pin_objs(9, 2), "params": {} },
            { "id": 4, "typeId": "ff_sr", "inputs": pin_objs(0, 3), "outputs": pin_objs(11, 2), "params": {} },
            { "id": 5, "typeId": "ff_jk", "inputs": pin_objs(0, 3), "outputs": pin_objs(13, 2), "params": {} },
            { "id": 6, "typeId": "ff_t", "inputs": pin_objs(0, 2), "outputs": pin_objs(15, 2), "params": {} },
            { "id": 7, "typeId": "seq_latch_8", "inputs": pin_objs(1, 9), "outputs": pin_objs(17, 8), "params": {} },
            { "id": 8, "typeId": "seq_counter_8", "inputs": pin_objs(0, 2), "outputs": pin_objs(25, 8), "params": {} },
            { "id": 9, "typeId": "arith_adder_8", "inputs": pin_objs(1, 17), "outputs": pin_objs(33, 9), "params": {} },
            { "id": 10, "typeId": "io_7seg", "inputs": pin_objs(25, 8), "outputs": [], "params": {} },
            { "id": 11, "typeId": "io_color_led", "inputs": pin_objs(33, 8), "outputs": [], "params": {} },
            { "id": 12, "typeId": "io_scope_8", "inputs": pin_objs(17, 8), "outputs": [], "params": {} }
        ]
    })
    .to_string();

    assert_ok_load(&mut engine, &all_new_net, false, "[]", 64)?;
    assert_eq_val(&engine.node_count(), &49, "all-new node_count")?;
    assert_eq_val(&engine.netlist_generation(), &1, "all-new generation")?;
    if engine.sync_node_states_ptr().is_null() {
        return Err("sync_node_states_ptr must be non-null".to_string());
    }
    assert_eq_val(&engine.step_single_tick(), &1, "step_single_tick")?;
    assert_eq_val(&engine.step_clock_edge(100), &1, "ClockEdgeReached")?;
    assert_eq_val(&engine.advance_ticks(10), &15, "advance_ticks")?;

    // InvalidPinArity checks for all 11 new components
    let arity_cases = [
        ("ff_d", 1, 2),
        ("ff_d", 2, 1),
        ("ff_sr", 2, 2),
        ("ff_jk", 2, 2),
        ("ff_t", 1, 2),
        ("seq_latch_8", 8, 8),
        ("seq_latch_8", 9, 7),
        ("seq_counter_8", 1, 8),
        ("seq_counter_8", 2, 7),
        ("arith_adder_8", 16, 9),
        ("arith_adder_8", 17, 8),
        ("io_input_8", 1, 8),
        ("io_input_8", 0, 7),
        ("io_7seg", 7, 0),
        ("io_7seg", 8, 1),
        ("io_color_led", 7, 0),
        ("io_color_led", 8, 1),
        ("io_scope_8", 7, 0),
        ("io_scope_8", 8, 1),
    ];
    for (type_id, in_cnt, out_cnt) in arity_cases {
        let bad = json!({
            "schemaVersion": 1,
            "netlistGeneration": 2,
            "nodeCount": 32,
            "components": [{
                "id": 1,
                "typeId": type_id,
                "inputs": pin_objs(0, in_cnt),
                "outputs": pin_objs(0, out_cnt),
                "params": {}
            }]
        })
        .to_string();
        assert_diagnostic(
            &engine.load_netlist(&bad, false, "[]", 64),
            "InvalidPinArity",
            Some(1),
            None,
            None,
            &format!("{type_id} arity ({in_cnt}, {out_cnt})"),
        )?;
    }

    // UnsupportedBitWidth and NodeOutOfBounds on high pin indices (cin=16, cout=8, en=8, r2=7)
    let mut bad_adder_in = pin_objs(0, 16);
    bad_adder_in.push(json!({ "bitWidth": 8, "nodes": [16] }));
    let bad_bw = json!({
        "schemaVersion": 1,
        "netlistGeneration": 3,
        "nodeCount": 32,
        "components": [{
            "id": 2,
            "typeId": "arith_adder_8",
            "inputs": bad_adder_in,
            "outputs": pin_objs(17, 9),
            "params": {}
        }]
    })
    .to_string();
    assert_diagnostic(
        &engine.load_netlist(&bad_bw, false, "[]", 64),
        "UnsupportedBitWidth",
        Some(2),
        None,
        None,
        "arith_adder_8 pin 16 bitWidth=8",
    )?;

    let mut bad_latch_in = pin_objs(0, 8);
    bad_latch_in.push(json!({ "bitWidth": 1, "nodes": [16] }));
    let bad_oob = json!({
        "schemaVersion": 1,
        "netlistGeneration": 4,
        "nodeCount": 16,
        "components": [{
            "id": 3,
            "typeId": "seq_latch_8",
            "inputs": bad_latch_in,
            "outputs": pin_objs(8, 8),
            "params": {}
        }]
    })
    .to_string();
    assert_diagnostic(
        &engine.load_netlist(&bad_oob, false, "[]", 64),
        "NodeOutOfBounds",
        Some(3),
        None,
        Some(16),
        "seq_latch_8 pin 8 OOB",
    )?;

    // Self-contention MultiDriverNode on multi-output components (ff_d, io_input_8, arith_adder_8)
    let ff_self = json!({
        "schemaVersion": 1,
        "netlistGeneration": 5,
        "nodeCount": 4,
        "components": [{
            "id": 4,
            "typeId": "ff_d",
            "inputs": pin_objs(0, 2),
            "outputs": [{ "bitWidth": 1, "nodes": [2] }, { "bitWidth": 1, "nodes": [2] }],
            "params": {}
        }]
    })
    .to_string();
    assert_diagnostic(
        &engine.load_netlist(&ff_self, false, "[]", 64),
        "MultiDriverNode",
        Some(4),
        Some(4),
        Some(2),
        "ff_d self-contention",
    )?;

    let input8_self = json!({
        "schemaVersion": 1,
        "netlistGeneration": 6,
        "nodeCount": 8,
        "components": [{
            "id": 5,
            "typeId": "io_input_8",
            "inputs": [],
            "outputs": [
                { "bitWidth": 1, "nodes": [0] },
                { "bitWidth": 1, "nodes": [0] },
                { "bitWidth": 1, "nodes": [2] },
                { "bitWidth": 1, "nodes": [3] },
                { "bitWidth": 1, "nodes": [4] },
                { "bitWidth": 1, "nodes": [5] },
                { "bitWidth": 1, "nodes": [6] },
                { "bitWidth": 1, "nodes": [7] }
            ],
            "params": {}
        }]
    })
    .to_string();
    assert_diagnostic(
        &engine.load_netlist(&input8_self, false, "[]", 64),
        "MultiDriverNode",
        Some(5),
        Some(5),
        Some(0),
        "io_input_8 self-contention",
    )?;

    Ok(())
}

#[test]
fn comp_018_io_input_8_params_value_validation_byte_set_and_preserve_state() -> Result<(), String> {
    let mut engine = WasmSimEngine::new();

    // Valid io_input_8.params.value boundary forms (omitted params, {}, 0, 0.0, 42, 1e2, 255, 255.0)
    let omitted_params = json!({
        "schemaVersion": 1,
        "netlistGeneration": 1,
        "nodeCount": 8,
        "components": [{
            "id": 1,
            "typeId": "io_input_8",
            "inputs": [],
            "outputs": pin_objs(0, 8)
        }]
    })
    .to_string();
    assert_ok_load(&mut engine, &omitted_params, false, "[]", 16)?;

    for valid_val in [
        json!(0),
        json!(0.0),
        json!(42),
        json!(1e2),
        json!(255),
        json!(255.0),
    ] {
        let valid_net = json!({
            "schemaVersion": 1,
            "netlistGeneration": 2,
            "nodeCount": 8,
            "components": [{
                "id": 1,
                "typeId": "io_input_8",
                "inputs": [],
                "outputs": pin_objs(0, 8),
                "params": { "value": valid_val }
            }]
        })
        .to_string();
        assert_ok_load(&mut engine, &valid_net, false, "[]", 16)?;
    }

    // Invalid io_input_8.params.value cases
    for bad_val in [
        json!(-1),
        json!(256),
        json!(256.0),
        json!(1.5),
        json!("42"),
        json!(true),
        Value::Null,
        json!(1e20),
        json!([]),
        json!({}),
    ] {
        let bad_net = json!({
            "schemaVersion": 1,
            "netlistGeneration": 3,
            "nodeCount": 8,
            "components": [{
                "id": 7,
                "typeId": "io_input_8",
                "inputs": [],
                "outputs": pin_objs(0, 8),
                "params": { "value": bad_val }
            }]
        })
        .to_string();
        assert_diagnostic(
            &engine.load_netlist(&bad_net, false, "[]", 16),
            "InvalidParam",
            Some(7),
            None,
            None,
            &format!("bad io_input_8.params.value: {bad_val}"),
        )?;
    }

    // Non-object params on io_input_8
    for bad_params in [json!("bad"), json!([]), json!(123), Value::Null] {
        let bad_net = json!({
            "schemaVersion": 1,
            "netlistGeneration": 4,
            "nodeCount": 8,
            "components": [{
                "id": 8,
                "typeId": "io_input_8",
                "inputs": [],
                "outputs": pin_objs(0, 8),
                "params": bad_params
            }]
        })
        .to_string();
        assert_diagnostic(
            &engine.load_netlist(&bad_net, false, "[]", 16),
            "InvalidParam",
            Some(8),
            None,
            None,
            &format!("non-object params on io_input_8: {bad_params}"),
        )?;
    }

    // ByteSet (input_kind = 3) pokes & type mismatches
    let mix_net = json!({
        "schemaVersion": 1,
        "netlistGeneration": 5,
        "nodeCount": 20,
        "components": [
            { "id": 1, "typeId": "io_input_8", "inputs": [], "outputs": pin_objs(0, 8), "params": { "value": 10 } },
            { "id": 2, "typeId": "io_button", "inputs": [], "outputs": pin_objs(8, 1), "params": {} },
            { "id": 3, "typeId": "io_switch", "inputs": [], "outputs": pin_objs(9, 1), "params": { "defaultState": 0 } },
            { "id": 4, "typeId": "io_clock", "inputs": [], "outputs": pin_objs(10, 1), "params": { "halfPeriodTicks": 5 } },
            { "id": 5, "typeId": "io_scope_8", "inputs": pin_objs(0, 8), "outputs": [], "params": {} }
        ]
    })
    .to_string();
    assert_ok_load(&mut engine, &mix_net, false, "[]", 32)?;

    for val in [0_u8, 1, 42, 172, 255] {
        assert_eq_val(
            &engine.apply_input_poke(1, 3, val),
            &true,
            &format!("ByteSet({val}) on io_input_8"),
        )?;
    }
    assert_eq_val(&engine.current_tick(), &0, "ByteSet does not advance tick")?;
    assert_eq_val(
        &engine.apply_input_poke(1, 1, 1),
        &false,
        "ButtonSet on io_input_8",
    )?;
    assert_eq_val(
        &engine.apply_input_poke(1, 2, 1),
        &false,
        "SwitchSet on io_input_8",
    )?;
    assert_eq_val(
        &engine.apply_input_poke(2, 3, 1),
        &false,
        "ByteSet on io_button",
    )?;
    assert_eq_val(
        &engine.apply_input_poke(3, 3, 1),
        &false,
        "ByteSet on io_switch",
    )?;
    assert_eq_val(
        &engine.apply_input_poke(4, 3, 1),
        &false,
        "ByteSet on io_clock",
    )?;
    assert_eq_val(
        &engine.apply_input_poke(5, 3, 1),
        &false,
        "ByteSet on io_scope_8",
    )?;
    assert_eq_val(
        &engine.apply_input_poke(999, 3, 1),
        &false,
        "ByteSet on unknown id",
    )?;

    // PreserveState reload keeps tick and generation advances
    assert_eq_val(&engine.step_single_tick(), &1, "step_single_tick")?;
    assert_ok_load(&mut engine, &mix_net, true, "[]", 32)?;
    assert_eq_val(&engine.current_tick(), &1, "PreserveState keeps tick=1")?;

    Ok(())
}

#[test]
fn t5_wasm_01_invalid_apply_input_poke_args_and_neg_zero_input8_param() -> Result<(), String> {
    let mut engine = WasmSimEngine::new();
    let net = json!({
        "schemaVersion": 1,
        "netlistGeneration": 1,
        "nodeCount": 12,
        "components": [
            { "id": 1, "typeId": "io_input_8", "inputs": [], "outputs": pin_objs(0, 8), "params": { "value": 42 } },
            { "id": 2, "typeId": "io_button", "inputs": [], "outputs": pin_objs(8, 1), "params": {} },
            { "id": 3, "typeId": "io_switch", "inputs": [], "outputs": pin_objs(9, 1), "params": { "defaultState": 0 } }
        ]
    })
    .to_string();
    assert_ok_load(&mut engine, &net, false, "[]", 16)?;

    assert_eq_val(&engine.apply_input_poke(0, 3, 1), &false, "component_id=0")?;
    for bad_kind in [0_u8, 4, 255] {
        assert_eq_val(
            &engine.apply_input_poke(1, bad_kind, 1),
            &false,
            &format!("invalid input_kind {bad_kind}"),
        )?;
    }
    assert_eq_val(
        &engine.apply_input_poke(2, 1, 2),
        &false,
        "ButtonSet value=2",
    )?;
    assert_eq_val(
        &engine.apply_input_poke(3, 2, 2),
        &false,
        "SwitchSet value=2",
    )?;

    // Raw JSON {"params":{"value":-0}} must be accepted cleanly as 0
    let neg_zero_json = r#"{"schemaVersion":1,"netlistGeneration":2,"nodeCount":8,"components":[{"id":1,"typeId":"io_input_8","inputs":[],"outputs":[{"bitWidth":1,"nodes":[0]},{"bitWidth":1,"nodes":[1]},{"bitWidth":1,"nodes":[2]},{"bitWidth":1,"nodes":[3]},{"bitWidth":1,"nodes":[4]},{"bitWidth":1,"nodes":[5]},{"bitWidth":1,"nodes":[6]},{"bitWidth":1,"nodes":[7]}],"params":{"value":-0}}]}"#;
    assert_ok_load(&mut engine, neg_zero_json, false, "[]", 16)?;
    assert_eq_val(
        &engine.apply_input_poke(1, 3, 0),
        &true,
        "ByteSet(0) after -0 load",
    )?;
    Ok(())
}

#[test]
fn comp_022_to_036_ffi_loading_vram_descriptors_and_memory_rpcs() -> Result<(), String> {
    let pin_objs = |start: u32, count: u32| -> Vec<Value> {
        (start..start + count)
            .map(|n| json!({ "bitWidth": 1, "nodes": [n] }))
            .collect()
    };

    let mut engine = WasmSimEngine::new();

    // Load all 15 new components including MAX_SAFE_COMPONENT_ID on dot matrix
    let net_all = json!({
        "schemaVersion": 1,
        "netlistGeneration": 1,
        "nodeCount": 128,
        "components": [
            { "id": 22, "typeId": "seq_roll_latch_8", "inputs": pin_objs(0, 14), "outputs": pin_objs(0, 9), "params": {} },
            { "id": 23, "typeId": "mux_2to1_1", "inputs": pin_objs(0, 3), "outputs": pin_objs(9, 1), "params": {} },
            { "id": 24, "typeId": "mux_2to1_4", "inputs": pin_objs(0, 9), "outputs": pin_objs(10, 4), "params": {} },
            { "id": 25, "typeId": "mux_2to1_8", "inputs": pin_objs(0, 17), "outputs": pin_objs(14, 8), "params": {} },
            { "id": 26, "typeId": "mux_4to1_1", "inputs": pin_objs(0, 6), "outputs": pin_objs(22, 1), "params": {} },
            { "id": 27, "typeId": "mux_4to1_4", "inputs": pin_objs(0, 18), "outputs": pin_objs(23, 4), "params": {} },
            { "id": 28, "typeId": "gate_and_4", "inputs": pin_objs(0, 4), "outputs": pin_objs(27, 1), "params": {} },
            { "id": 29, "typeId": "gate_and_8", "inputs": pin_objs(0, 8), "outputs": pin_objs(28, 1), "params": {} },
            { "id": 30, "typeId": "gate_nor_4", "inputs": pin_objs(0, 4), "outputs": pin_objs(29, 1), "params": {} },
            { "id": 31, "typeId": "gate_nor_8", "inputs": pin_objs(0, 8), "outputs": pin_objs(30, 1), "params": {} },
            { "id": 32, "typeId": "gate_xnor", "inputs": pin_objs(0, 2), "outputs": pin_objs(31, 1), "params": {} },
            { "id": 33, "typeId": "arith_alu_8", "inputs": pin_objs(0, 19), "outputs": pin_objs(32, 12), "params": {} },
            { "id": 34, "typeId": "io_ascii_display", "inputs": pin_objs(0, 10), "outputs": [], "params": {} },
            {
                "id": 35,
                "typeId": "mem_rw_64k",
                "inputs": pin_objs(0, 26),
                "outputs": pin_objs(44, 8),
                "params": {
                    "readOnly": true,
                    "initialChunks": [{ "offset": 0, "dataB64": "SGVsbG8gV29ybGQgICAgIP8=" }]
                }
            },
            { "id": MAX_SAFE_COMPONENT_ID, "typeId": "io_dot_matrix_16", "inputs": pin_objs(0, 11), "outputs": [], "params": {} }
        ]
    })
    .to_string();
    assert_ok_load(&mut engine, &net_all, false, "[]", 128)?;

    // VRAM descriptor getters (all 9 methods)
    assert_eq_val(&engine.vram_region_count(), &2, "vram_region_count")?;
    assert_eq_val(&engine.vram_component_id(0), &34.0, "slot 0 component_id")?;
    assert_eq_val(&engine.vram_width(0), &25, "slot 0 width")?;
    assert_eq_val(&engine.vram_height(0), &1, "slot 0 height")?;
    assert_eq_val(&engine.vram_pixel_format(0), &1, "slot 0 pixel_format")?;
    assert_eq_val(&engine.vram_stride_bytes(0), &25, "slot 0 stride")?;
    assert_eq_val(&engine.vram_slice_len(0), &25, "slot 0 len")?;
    assert_eq_val(&engine.take_vram_dirty_flag(0), &true, "slot 0 dirty")?;
    assert_eq_val(&engine.take_vram_dirty_flag(0), &false, "slot 0 clean")?;
    if engine.sync_vram_slice_ptr(0).is_null() {
        return Err("slot 0 ptr must not be null".to_string());
    }

    assert_eq_val(
        &engine.vram_component_id(1),
        &(MAX_SAFE_COMPONENT_ID as f64),
        "slot 1 MAX_SAFE_COMPONENT_ID",
    )?;
    assert_eq_val(&engine.vram_width(1), &16, "slot 1 width")?;
    assert_eq_val(&engine.vram_height(1), &16, "slot 1 height")?;
    assert_eq_val(&engine.vram_pixel_format(1), &1, "slot 1 pixel_format")?;
    assert_eq_val(&engine.vram_stride_bytes(1), &16, "slot 1 stride")?;
    assert_eq_val(&engine.vram_slice_len(1), &256, "slot 1 len")?;
    assert_eq_val(&engine.take_vram_dirty_flag(1), &true, "slot 1 dirty")?;
    if engine.sync_vram_slice_ptr(1).is_null() {
        return Err("slot 1 ptr must not be null".to_string());
    }

    // Out-of-range VRAM slot getters return 0 / false / non-null dangling ptr
    for bad_slot in [2_u32, u32::MAX] {
        assert_eq_val(&engine.vram_component_id(bad_slot), &0.0, "oob id")?;
        assert_eq_val(&engine.vram_width(bad_slot), &0, "oob width")?;
        assert_eq_val(&engine.vram_height(bad_slot), &0, "oob height")?;
        assert_eq_val(&engine.vram_pixel_format(bad_slot), &0, "oob fmt")?;
        assert_eq_val(&engine.vram_stride_bytes(bad_slot), &0, "oob stride")?;
        assert_eq_val(&engine.vram_slice_len(bad_slot), &0, "oob len")?;
        assert_eq_val(&engine.take_vram_dirty_flag(bad_slot), &false, "oob dirty")?;
        if engine.sync_vram_slice_ptr(bad_slot).is_null() {
            return Err("oob ptr must not be null".to_string());
        }
    }

    // Memory RPCs: copy_memory_slice & write_memory_slice (including ROM write-through + Reset restore)
    let mut buf17 = [0_u8; 17];
    let err_read = engine.copy_memory_slice(35, 0, &mut buf17);
    if !err_read.is_empty() {
        return Err(format!("copy_memory_slice failed: {err_read}"));
    }
    assert_eq_val(
        &&buf17[..],
        &b"Hello World     \xFF".as_slice(),
        "initial ROM bytes",
    )?;

    let err_write = engine.write_memory_slice(35, 65_535, &[0xAB]);
    if !err_write.is_empty() {
        return Err(format!("write_memory_slice at 65535 failed: {err_write}"));
    }
    let mut last_byte = [0_u8; 1];
    assert_eq_val(
        &engine.copy_memory_slice(35, 65_535, &mut last_byte),
        &String::new(),
        "read 65535",
    )?;
    assert_eq_val(&last_byte, &[0xAB], "wrote 0xAB to ROM 65535")?;

    // Full 64 KiB read/write
    let full_pattern = vec![0x5A_u8; 65_536];
    assert_eq_val(
        &engine.write_memory_slice(35, 0, &full_pattern),
        &String::new(),
        "write full 64KiB",
    )?;
    let mut full_read = vec![0_u8; 65_536];
    assert_eq_val(
        &engine.copy_memory_slice(35, 0, &mut full_read),
        &String::new(),
        "read full 64KiB",
    )?;
    assert_eq_val(&full_read, &full_pattern, "64KiB roundtrip")?;

    // Reset restores initialChunks
    assert_eq_val(&engine.reset("[]"), &String::new(), "reset")?;
    assert_eq_val(
        &engine.copy_memory_slice(35, 0, &mut buf17),
        &String::new(),
        "read after reset",
    )?;
    assert_eq_val(
        &&buf17[..],
        &b"Hello World     \xFF".as_slice(),
        "reset restored ROM",
    )?;

    // Invalid memory RPC args -> INVALID_COMMAND_ARGS
    for bad_res in [
        engine.copy_memory_slice(0, 0, &mut last_byte),
        engine.copy_memory_slice(999, 0, &mut last_byte),
        engine.copy_memory_slice(33, 0, &mut last_byte),
        engine.copy_memory_slice(35, 65_536, &mut last_byte),
        engine.copy_memory_slice(35, 0, &mut []),
        engine.copy_memory_slice(35, 65_535, &mut [0_u8; 2]),
        engine.write_memory_slice(0, 0, &[1]),
        engine.write_memory_slice(999, 0, &[1]),
        engine.write_memory_slice(33, 0, &[1]),
        engine.write_memory_slice(35, 65_536, &[1]),
        engine.write_memory_slice(35, 0, &[]),
        engine.write_memory_slice(35, 65_535, &[1, 2]),
    ] {
        let _ = assert_error_code(&bad_res, "INVALID_COMMAND_ARGS", "memory RPC invalid args")?;
    }

    // Invalid mem_rw_64k JSON params & base64 cases
    for bad_params in [
        json!("not-obj"),
        json!({ "readOnly": "true" }),
        json!({ "initialChunks": "not-array" }),
        json!({ "initialChunks": ["not-obj"] }),
        json!({ "initialChunks": [{ "offset": -1, "dataB64": "QQ==" }] }),
        json!({ "initialChunks": [{ "offset": 65_536, "dataB64": "QQ==" }] }),
        json!({ "initialChunks": [{ "offset": 0, "dataB64": 123 }] }),
        json!({ "initialChunks": [{ "offset": 0, "dataB64": "" }] }),
        json!({ "initialChunks": [{ "offset": 0, "dataB64": "QR==" }] }),
        json!({ "initialChunks": [{ "offset": 65_535, "dataB64": "QUI=" }] }),
        json!({ "initialChunks": [{ "offset": 0, "dataB64": "QQ==" }, { "offset": 0, "dataB64": "Qg==" }] }),
    ] {
        let bad_net = json!({
            "schemaVersion": 1,
            "netlistGeneration": 2,
            "nodeCount": 34,
            "components": [{
                "id": 1,
                "typeId": "mem_rw_64k",
                "inputs": pin_objs(0, 26),
                "outputs": pin_objs(26, 8),
                "params": bad_params
            }]
        })
        .to_string();
        assert_diagnostic(
            &engine.load_netlist(&bad_net, false, "[]", 64),
            "InvalidParam",
            Some(1),
            None,
            None,
            &format!("mem_rw_64k bad params {bad_params}"),
        )?;
    }

    // MultiDriverNode self-contention on arith_alu_8 & InvalidPinArity on new component
    let alu_self = json!({
        "schemaVersion": 1,
        "netlistGeneration": 3,
        "nodeCount": 32,
        "components": [{
            "id": 33,
            "typeId": "arith_alu_8",
            "inputs": pin_objs(0, 19),
            "outputs": [
                { "bitWidth": 1, "nodes": [19] },
                { "bitWidth": 1, "nodes": [20] },
                { "bitWidth": 1, "nodes": [21] },
                { "bitWidth": 1, "nodes": [22] },
                { "bitWidth": 1, "nodes": [23] },
                { "bitWidth": 1, "nodes": [24] },
                { "bitWidth": 1, "nodes": [25] },
                { "bitWidth": 1, "nodes": [26] },
                { "bitWidth": 1, "nodes": [27] },
                { "bitWidth": 1, "nodes": [28] },
                { "bitWidth": 1, "nodes": [29] },
                { "bitWidth": 1, "nodes": [19] }
            ],
            "params": {}
        }]
    })
    .to_string();
    assert_diagnostic(
        &engine.load_netlist(&alu_self, false, "[]", 64),
        "MultiDriverNode",
        Some(33),
        Some(33),
        Some(19),
        "arith_alu_8 self-contention",
    )?;

    Ok(())
}

#[test]
fn comp_037_to_047_ffi_validation_simulation_and_write_memory_sync() -> Result<(), String> {
    let pin_objs = |start: u32, count: u32| -> Vec<Value> {
        (start..start + count)
            .map(|n| json!({ "bitWidth": 1, "nodes": [n] }))
            .collect()
    };

    let mut engine = WasmSimEngine::new();

    // Load all 11 COMP-037..047 kinds in one valid netlist
    let net_all = json!({
        "schemaVersion": 1,
        "netlistGeneration": 1,
        "nodeCount": 128,
        "components": [
            { "id": 37, "typeId": "seq_reg_8", "inputs": pin_objs(0, 11), "outputs": pin_objs(0, 8), "params": {} },
            { "id": 38, "typeId": "seq_reg_4", "inputs": pin_objs(0, 7), "outputs": pin_objs(8, 4), "params": {} },
            { "id": 39, "typeId": "seq_pc_8", "inputs": pin_objs(0, 12), "outputs": pin_objs(12, 9), "params": {} },
            { "id": 40, "typeId": "seq_regfile_4x8", "inputs": pin_objs(0, 17), "outputs": pin_objs(21, 16), "params": {} },
            { "id": 41, "typeId": "seq_ring_4", "inputs": pin_objs(0, 3), "outputs": pin_objs(37, 4), "params": {} },
            { "id": 42, "typeId": "dec_2to4", "inputs": pin_objs(0, 3), "outputs": pin_objs(41, 4), "params": {} },
            { "id": 43, "typeId": "dec_3to8", "inputs": pin_objs(0, 4), "outputs": pin_objs(45, 8), "params": {} },
            { "id": 44, "typeId": "mux_4to1_8", "inputs": pin_objs(0, 34), "outputs": pin_objs(53, 8), "params": {} },
            { "id": 45, "typeId": "mux_8to1_1", "inputs": pin_objs(0, 11), "outputs": pin_objs(61, 1), "params": {} },
            { "id": 46, "typeId": "io_ascii_input", "inputs": [], "outputs": pin_objs(62, 8), "params": {} },
            { "id": 47, "typeId": "io_const_1", "inputs": [], "outputs": pin_objs(70, 1), "params": {} }
        ]
    })
    .to_string();
    assert_ok_load(&mut engine, &net_all, false, "[]", 128)?;

    // Step 1 tick -> io_const_1 settles 1, seq_ring_4 settles t0=1, io_ascii_input outputs 65 ('A'), ByteSet works
    assert_eq_val(&engine.step_single_tick(), &1, "step tick 1")?;
    assert_eq_val(
        &engine.apply_input_poke(46, 3, b'K'),
        &true,
        "ByteSet on io_ascii_input",
    )?;

    // Invalid io_ascii_input params -> InvalidParam
    for bad_params in [
        json!("bad"),
        json!({ "value": 256 }),
        json!({ "value": -1 }),
    ] {
        let bad_ascii = json!({
            "schemaVersion": 1,
            "netlistGeneration": 2,
            "nodeCount": 8,
            "components": [{
                "id": 1,
                "typeId": "io_ascii_input",
                "inputs": [],
                "outputs": pin_objs(0, 8),
                "params": bad_params
            }]
        })
        .to_string();
        assert_diagnostic(
            &engine.load_netlist(&bad_ascii, false, "[]", 64),
            "InvalidParam",
            Some(1),
            None,
            None,
            "io_ascii_input invalid params",
        )?;
    }

    // Self-contention on 16-output seq_regfile_4x8
    let mut rf_outs = pin_objs(17, 15);
    rf_outs.push(json!({ "bitWidth": 1, "nodes": [17] }));
    let rf_self = json!({
        "schemaVersion": 1,
        "netlistGeneration": 3,
        "nodeCount": 33,
        "components": [{
            "id": 40,
            "typeId": "seq_regfile_4x8",
            "inputs": pin_objs(0, 17),
            "outputs": rf_outs,
            "params": {}
        }]
    })
    .to_string();
    assert_diagnostic(
        &engine.load_netlist(&rf_self, false, "[]", 64),
        "MultiDriverNode",
        Some(40),
        Some(40),
        Some(17),
        "seq_regfile_4x8 self-contention",
    )?;

    // write_memory_slice does not advance tick and syncs dout on next tick
    let mem_net = json!({
        "schemaVersion": 1,
        "netlistGeneration": 4,
        "nodeCount": 34,
        "components": [{
            "id": 1,
            "typeId": "mem_rw_64k",
            "inputs": pin_objs(0, 26),
            "outputs": pin_objs(26, 8),
            "params": { "readOnly": false, "initialChunks": [{ "offset": 0, "dataB64": "QQ==" }] }
        }]
    })
    .to_string();
    assert_ok_load(&mut engine, &mem_net, false, "[]", 64)?;
    assert_eq_val(&engine.step_single_tick(), &1, "mem tick 1")?;
    assert_eq_val(
        &engine.write_memory_slice(1, 0, &[0x7A]),
        &String::new(),
        "write_memory_slice",
    )?;
    assert_eq_val(&engine.current_tick(), &1, "tick unchanged after write")?;
    assert_eq_val(&engine.step_single_tick(), &2, "mem tick 2 syncs dout")?;

    Ok(())
}
