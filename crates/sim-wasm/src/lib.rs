#![forbid(unsafe_code)]

//! Thin WebAssembly FFI boundary (`sim-wasm`) bridging JSON netlists into `sim-core`.

mod dto;

use serde::{Deserialize, Serialize};
use sim_core::{
    ByteValue, ComponentId, InputKind, InputPayload, LoadMode, LogicLevel, NetlistGeneration,
    PokeOutcome, SimEngine, TickCount, MAX_SAFE_COMPONENT_ID,
};
use wasm_bindgen::prelude::*;

/// Normative IPC & netlist wire schema version (`IPC_PROTOCOL.md`).
pub const IPC_PROTOCOL_VERSION: u32 = 1;

/// Minimal wire envelope header used during FFI handshake/validation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WireEnvelopeProbe {
    pub schema_version: u32,
}

/// Returns the supported UI <-> Worker IPC protocol version (`1`).
#[wasm_bindgen]
#[must_use]
pub fn ipc_protocol_version() -> u32 {
    IPC_PROTOCOL_VERSION
}

/// Returns the maximum JS-safe `ComponentId` accepted by `sim-core`.
#[wasm_bindgen]
#[must_use]
pub fn max_safe_component_id() -> f64 {
    MAX_SAFE_COMPONENT_ID as f64
}

/// Parses a minimal netlist JSON probe to verify `schemaVersion == 1`.
pub fn parse_schema_version(json: &str) -> Result<u32, String> {
    let probe: WireEnvelopeProbe = serde_json::from_str(json).map_err(|err| err.to_string())?;
    Ok(probe.schema_version)
}

/// WebAssembly FFI wrapper around `sim_core::SimEngine` with contiguous linear-memory staging.
#[wasm_bindgen]
pub struct WasmSimEngine {
    engine: SimEngine,
    staging_nodes: Vec<u8>,
}

impl Default for WasmSimEngine {
    fn default() -> Self {
        Self::new()
    }
}

#[wasm_bindgen]
impl WasmSimEngine {
    /// Creates an empty unloaded `WasmSimEngine` at `Tick(0)` with `0` nodes.
    #[wasm_bindgen(constructor)]
    #[must_use]
    pub fn new() -> Self {
        Self {
            engine: SimEngine::new(),
            staging_nodes: Vec::new(),
        }
    }

    /// Atomically parses, validates, checks `node_count <= max_nodes`, and loads netlist.
    /// Returns `""` on success, or JSON `WasmCommandErrorDto` on failure (without mutating state).
    pub fn load_netlist(
        &mut self,
        netlist_json: &str,
        preserve_state: bool,
        held_buttons_json: &str,
        max_nodes: u32,
    ) -> String {
        let held_buttons = match dto::parse_held_buttons(held_buttons_json) {
            Ok(ids) => ids,
            Err(err) => return dto::serialize_error_json(&err),
        };

        let validated = match dto::parse_netlist_json(netlist_json) {
            Ok(netlist) => netlist,
            Err(err) => return dto::serialize_error_json(&err),
        };

        let node_count = validated.node_count().0;
        if node_count > max_nodes {
            let err = dto::arena_capacity_error(node_count, max_nodes);
            return dto::serialize_error_json(&err);
        }

        let Ok(node_count_usize) = usize::try_from(node_count) else {
            let err = dto::arena_capacity_error(node_count, max_nodes);
            return dto::serialize_error_json(&err);
        };

        let mode = if preserve_state {
            LoadMode::PreserveState
        } else {
            LoadMode::ColdReset
        };
        self.engine.load_netlist(validated, mode, &held_buttons);
        self.staging_nodes.resize(node_count_usize, 0);
        String::new()
    }

    /// Resets active netlist to `Tick(0)` using pre-reconciled `held_buttons_json` (`"[1,4]"`).
    /// Returns `""` on success, or JSON `WasmCommandErrorDto` (`INVALID_COMMAND_ARGS`) on bad JSON/ID.
    pub fn reset(&mut self, held_buttons_json: &str) -> String {
        let held_buttons = match dto::parse_held_buttons(held_buttons_json) {
            Ok(ids) => ids,
            Err(err) => return dto::serialize_error_json(&err),
        };

        let _ = self.engine.reset(&held_buttons);
        String::new()
    }

    /// Applies an SPSC poke (`input_kind`: 1 = ButtonSet, 2 = SwitchSet, 3 = ByteSet; `value`: 0 | 1 or 0..=255) at `current_tick`.
    pub fn apply_input_poke(&mut self, component_id: u64, input_kind: u8, value: u8) -> bool {
        let Some(cid) = ComponentId::new(component_id) else {
            return false;
        };
        let Some(kind) = InputKind::from_u8(input_kind) else {
            return false;
        };
        let payload = match kind {
            InputKind::ButtonSet | InputKind::SwitchSet => {
                let Some(lvl) = LogicLevel::from_u8(value) else {
                    return false;
                };
                InputPayload::Bit(lvl)
            }
            InputKind::ByteSet => InputPayload::Byte(ByteValue(value)),
        };
        matches!(
            self.engine.apply_input_poke(cid, kind, payload),
            PokeOutcome::Applied
        )
    }

    /// Steps 1 gate-delay tick (`StepTick`). Returns updated `current_tick`.
    pub fn step_single_tick(&mut self) -> u64 {
        self.engine.step_single_tick().0
    }

    /// Advances up to `ticks` simulation ticks (using O(1) idle clock jumps per REQ-SIM-008).
    /// Returns updated `current_tick`.
    pub fn advance_ticks(&mut self, ticks: u64) -> u64 {
        self.engine.advance_ticks(TickCount(ticks)).0
    }

    /// Steps to next clock edge (`StepClockEdge`), bounded by `max_active_ticks`.
    /// Outcome code: 1 = clock_edge_reached, 2 = no_clocks, 3 = budget_exhausted.
    pub fn step_clock_edge(&mut self, max_active_ticks: u64) -> u32 {
        self.engine
            .step_clock_edge(TickCount(max_active_ticks))
            .0
            .as_u32()
    }

    /// Returns the current simulation tick.
    #[must_use]
    pub fn current_tick(&self) -> u64 {
        self.engine.current_tick().0
    }

    /// Returns the active dense node count (`0` when unloaded).
    #[must_use]
    pub fn node_count(&self) -> u32 {
        self.engine.node_count().0
    }

    /// Returns `netlistGeneration` of the active netlist (`0` if no netlist loaded).
    #[must_use]
    pub fn netlist_generation(&self) -> u32 {
        self.engine
            .netlist_generation()
            .map_or(0, NetlistGeneration::get)
    }

    /// Copies `0..node_count` into `self.staging_nodes` and returns pointer into Wasm linear memory.
    pub fn sync_node_states_ptr(&mut self) -> *const u8 {
        let count = usize::try_from(self.engine.node_count().0).unwrap_or(usize::MAX);
        self.staging_nodes.resize(count, 0);
        if self.staging_nodes.is_empty() {
            return core::ptr::NonNull::<u8>::dangling().as_ptr();
        }
        self.engine.copy_node_states_to(&mut self.staging_nodes);
        self.staging_nodes.as_ptr()
    }

    /// Peripheral VRAM staging getters (`IPC-004`; returns `0` / `false` / dangling ptr in v1).
    #[must_use]
    pub fn vram_region_count(&self) -> u32 {
        0
    }

    pub fn take_vram_dirty_flag(&mut self, _slot: u32) -> bool {
        false
    }

    #[must_use]
    pub fn vram_slice_len(&self, _slot: u32) -> u32 {
        0
    }

    pub fn sync_vram_slice_ptr(&mut self, _slot: u32) -> *const u8 {
        core::ptr::NonNull::<u8>::dangling().as_ptr()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_wire_schema_version() {
        assert_eq!(ipc_protocol_version(), 1);
        assert_eq!(parse_schema_version(r#"{"schemaVersion":1}"#), Ok(1));
        assert!(parse_schema_version("not-json").is_err());
    }

    #[test]
    fn sync_node_states_ptr_populates_staging_and_resizes() {
        let mut engine = WasmSimEngine::new();
        let empty_ptr = engine.sync_node_states_ptr();
        assert_eq!(
            empty_ptr,
            core::ptr::NonNull::<u8>::dangling().as_ptr() as *const u8
        );
        assert!(engine.staging_nodes.is_empty());

        let netlist_a = r#"{
            "schemaVersion": 1,
            "netlistGeneration": 1,
            "nodeCount": 3,
            "components": [
                { "id": 1, "typeId": "io_switch", "inputs": [], "outputs": [{ "bitWidth": 1, "nodes": [0] }], "params": { "defaultState": 1 } },
                { "id": 2, "typeId": "gate_not", "inputs": [{ "bitWidth": 1, "nodes": [0] }], "outputs": [{ "bitWidth": 1, "nodes": [1] }], "params": {} }
            ]
        }"#;
        assert_eq!(engine.load_netlist(netlist_a, false, "[]", 8), "");
        assert_eq!(engine.staging_nodes.len(), 3);

        let ptr_a0 = engine.sync_node_states_ptr();
        assert_eq!(ptr_a0, engine.staging_nodes.as_ptr());
        assert_eq!(engine.staging_nodes, vec![1, 0, 0]);

        assert_eq!(engine.step_single_tick(), 1);
        let ptr_a1 = engine.sync_node_states_ptr();
        assert_eq!(ptr_a1, engine.staging_nodes.as_ptr());
        assert_eq!(engine.staging_nodes, vec![1, 0, 0]);

        let netlist_b = r#"{
            "schemaVersion": 1,
            "netlistGeneration": 2,
            "nodeCount": 2,
            "components": [
                { "id": 1, "typeId": "io_switch", "inputs": [], "outputs": [{ "bitWidth": 1, "nodes": [0] }], "params": { "defaultState": 1 } },
                { "id": 2, "typeId": "gate_not", "inputs": [{ "bitWidth": 1, "nodes": [0] }], "outputs": [{ "bitWidth": 1, "nodes": [1] }], "params": {} }
            ]
        }"#;
        assert_eq!(engine.load_netlist(netlist_b, false, "[]", 8), "");
        assert_eq!(engine.step_single_tick(), 1);
        let ptr_b = engine.sync_node_states_ptr();
        assert_eq!(ptr_b, engine.staging_nodes.as_ptr());
        assert_eq!(engine.staging_nodes, vec![1, 0]);

        // Load empty 0-node netlist -> staging_nodes shrinks to 0 and returns dangling ptr
        let netlist_empty = r#"{
            "schemaVersion": 1,
            "netlistGeneration": 3,
            "nodeCount": 0,
            "components": []
        }"#;
        assert_eq!(engine.load_netlist(netlist_empty, false, "[]", 8), "");
        let ptr_empty = engine.sync_node_states_ptr();
        assert!(engine.staging_nodes.is_empty());
        assert_eq!(
            ptr_empty,
            core::ptr::NonNull::<u8>::dangling().as_ptr() as *const u8
        );
    }

    #[test]
    fn preserve_state_failure_preserves_staging_nodes_across_all_error_codes() {
        let mut engine = WasmSimEngine::new();
        let netlist = r#"{
            "schemaVersion": 1,
            "netlistGeneration": 7,
            "nodeCount": 2,
            "components": [
                { "id": 1, "typeId": "io_switch", "inputs": [], "outputs": [{ "bitWidth": 1, "nodes": [0] }], "params": { "defaultState": 0 } },
                { "id": 2, "typeId": "gate_not", "inputs": [{ "bitWidth": 1, "nodes": [0] }], "outputs": [{ "bitWidth": 1, "nodes": [1] }], "params": {} }
            ]
        }"#;
        assert_eq!(engine.load_netlist(netlist, false, "[]", 8), "");
        assert!(engine.apply_input_poke(1, 2, 1));
        assert_eq!(engine.step_single_tick(), 1);
        let _ = engine.sync_node_states_ptr();
        assert_eq!(engine.staging_nodes, vec![1, 0]);

        assert!(!engine.load_netlist(netlist, true, "[0]", 8).is_empty());
        assert!(!engine.load_netlist("{bad", true, "[]", 8).is_empty());
        assert!(!engine
            .load_netlist(
                r#"{"schemaVersion":2,"netlistGeneration":8,"nodeCount":2,"components":[]}"#,
                true,
                "[]",
                8
            )
            .is_empty());
        assert!(!engine
            .load_netlist(
                r#"{"schemaVersion":1,"netlistGeneration":9,"nodeCount":12,"components":[]}"#,
                true,
                "[]",
                8
            )
            .is_empty());

        let _ = engine.sync_node_states_ptr();
        assert_eq!(engine.current_tick(), 1);
        assert_eq!(engine.node_count(), 2);
        assert_eq!(engine.netlist_generation(), 7);
        assert_eq!(engine.staging_nodes, vec![1, 0]);
    }

    fn pins_json(start: u32, count: u32) -> String {
        let items: Vec<String> = (start..start + count)
            .map(|n| format!(r#"{{"bitWidth":1,"nodes":[{n}]}}"#))
            .collect();
        format!("[{}]", items.join(","))
    }

    #[test]
    fn staging_nodes_reflects_comp_011_to_021_behaviors_via_ffi() {
        let mut engine = WasmSimEngine::new();

        // 1. io_input_8 -> arith_adder_8 -> io_color_led & io_scope_8
        let adder_net = format!(
            r#"{{
                "schemaVersion": 1,
                "netlistGeneration": 1,
                "nodeCount": 26,
                "components": [
                    {{ "id": 1, "typeId": "io_input_8", "inputs": [], "outputs": {out_a}, "params": {{ "value": 255 }} }},
                    {{ "id": 2, "typeId": "io_input_8", "inputs": [], "outputs": {out_b}, "params": {{}} }},
                    {{ "id": 3, "typeId": "io_switch", "inputs": [], "outputs": [{{"bitWidth":1,"nodes":[16]}}], "params": {{ "defaultState": 0 }} }},
                    {{ "id": 4, "typeId": "arith_adder_8", "inputs": {in_add}, "outputs": {out_add}, "params": {{}} }},
                    {{ "id": 5, "typeId": "io_color_led", "inputs": {in_sink}, "outputs": [], "params": {{}} }},
                    {{ "id": 6, "typeId": "io_scope_8", "inputs": {in_sink}, "outputs": [], "params": {{}} }}
                ]
            }}"#,
            out_a = pins_json(0, 8),
            out_b = pins_json(8, 8),
            in_add = pins_json(0, 17),
            out_add = pins_json(17, 9),
            in_sink = pins_json(17, 8),
        );
        assert_eq!(engine.load_netlist(&adder_net, false, "[]", 64), "");
        let _ = engine.sync_node_states_ptr();
        assert_eq!(&engine.staging_nodes[0..8], &[1, 1, 1, 1, 1, 1, 1, 1]);
        assert_eq!(&engine.staging_nodes[8..16], &[0, 0, 0, 0, 0, 0, 0, 0]);

        // ByteSet poke b = 1 while paused (0-delay), then step 1 tick -> 255 + 1 = 0, cout = 1
        assert!(engine.apply_input_poke(2, 3, 1));
        assert_eq!(engine.current_tick(), 0);
        let _ = engine.sync_node_states_ptr();
        assert_eq!(&engine.staging_nodes[8..16], &[1, 0, 0, 0, 0, 0, 0, 0]);

        assert_eq!(engine.step_single_tick(), 1);
        let _ = engine.sync_node_states_ptr();
        assert_eq!(&engine.staging_nodes[17..25], &[0, 0, 0, 0, 0, 0, 0, 0]);
        assert_eq!(engine.staging_nodes[25], 1);

        // 2. ff_d, ff_sr (S=1,R=1 hold), ff_jk (toggle), ff_t (toggle) + seq_latch_8 + seq_counter_8 + io_7seg
        let seq_net = format!(
            r#"{{
                "schemaVersion": 1,
                "netlistGeneration": 2,
                "nodeCount": 36,
                "components": [
                    {{ "id": 1, "typeId": "io_clock", "inputs": [], "outputs": [{{"bitWidth":1,"nodes":[0]}}], "params": {{ "halfPeriodTicks": 10 }} }},
                    {{ "id": 2, "typeId": "io_switch", "inputs": [], "outputs": [{{"bitWidth":1,"nodes":[1]}}], "params": {{ "defaultState": 1 }} }},
                    {{ "id": 3, "typeId": "io_switch", "inputs": [], "outputs": [{{"bitWidth":1,"nodes":[2]}}], "params": {{ "defaultState": 1 }} }},
                    {{ "id": 4, "typeId": "io_switch", "inputs": [], "outputs": [{{"bitWidth":1,"nodes":[3]}}], "params": {{ "defaultState": 0 }} }},
                    {{ "id": 5, "typeId": "ff_d", "inputs": [{{"bitWidth":1,"nodes":[1]}},{{"bitWidth":1,"nodes":[0]}}], "outputs": [{{"bitWidth":1,"nodes":[4]}},{{"bitWidth":1,"nodes":[5]}}], "params": {{}} }},
                    {{ "id": 6, "typeId": "ff_sr", "inputs": [{{"bitWidth":1,"nodes":[1]}},{{"bitWidth":1,"nodes":[0]}},{{"bitWidth":1,"nodes":[2]}}], "outputs": [{{"bitWidth":1,"nodes":[6]}},{{"bitWidth":1,"nodes":[7]}}], "params": {{}} }},
                    {{ "id": 7, "typeId": "ff_jk", "inputs": [{{"bitWidth":1,"nodes":[1]}},{{"bitWidth":1,"nodes":[0]}},{{"bitWidth":1,"nodes":[2]}}], "outputs": [{{"bitWidth":1,"nodes":[8]}},{{"bitWidth":1,"nodes":[9]}}], "params": {{}} }},
                    {{ "id": 8, "typeId": "ff_t", "inputs": [{{"bitWidth":1,"nodes":[1]}},{{"bitWidth":1,"nodes":[0]}}], "outputs": [{{"bitWidth":1,"nodes":[10]}},{{"bitWidth":1,"nodes":[11]}}], "params": {{}} }},
                    {{ "id": 9, "typeId": "io_input_8", "inputs": [], "outputs": {in_byte}, "params": {{ "value": 172 }} }},
                    {{ "id": 10, "typeId": "seq_latch_8", "inputs": {in_latch}, "outputs": {out_latch}, "params": {{}} }},
                    {{ "id": 11, "typeId": "seq_counter_8", "inputs": [{{"bitWidth":1,"nodes":[0]}},{{"bitWidth":1,"nodes":[3]}}], "outputs": {out_ctr}, "params": {{}} }},
                    {{ "id": 12, "typeId": "io_7seg", "inputs": {out_ctr}, "outputs": [], "params": {{}} }}
                ]
            }}"#,
            in_byte = pins_json(12, 8),
            in_latch = r#"[{"bitWidth":1,"nodes":[12]},{"bitWidth":1,"nodes":[13]},{"bitWidth":1,"nodes":[14]},{"bitWidth":1,"nodes":[15]},{"bitWidth":1,"nodes":[16]},{"bitWidth":1,"nodes":[17]},{"bitWidth":1,"nodes":[18]},{"bitWidth":1,"nodes":[19]},{"bitWidth":1,"nodes":[1]}]"#,
            out_latch = pins_json(20, 8),
            out_ctr = pins_json(28, 8),
        );
        assert_eq!(engine.load_netlist(&seq_net, false, "[]", 64), "");
        assert_eq!(engine.step_single_tick(), 1);
        let _ = engine.sync_node_states_ptr();
        // At Tick 1: all FFs settled to Q=0, Q_bar=1; latch captured 172 (0xAC = 00110101 LSB-first)
        assert_eq!(&engine.staging_nodes[4..12], &[0, 1, 0, 1, 0, 1, 0, 1]);
        assert_eq!(&engine.staging_nodes[20..28], &[0, 0, 1, 1, 0, 1, 0, 1]);

        // Step through 2 rising edges (Ticks 10 and 30) using step_clock_edge + 1 settle tick
        assert_eq!(engine.step_clock_edge(100), 1); // Tick 10: clk 0->1
        assert_eq!(engine.step_single_tick(), 11);
        let _ = engine.sync_node_states_ptr();
        // ff_d=1, ff_sr holds 0 (S=1,R=1), ff_jk=1, ff_t=1, counter=1
        assert_eq!(&engine.staging_nodes[4..12], &[1, 0, 0, 1, 1, 0, 1, 0]);
        assert_eq!(&engine.staging_nodes[28..36], &[1, 0, 0, 0, 0, 0, 0, 0]);

        // Falling edge at Tick 20, then 2nd rising edge at Tick 30
        assert_eq!(engine.step_clock_edge(100), 1); // Tick 20: clk 1->0
        assert_eq!(engine.step_clock_edge(100), 1); // Tick 30: clk 0->1 (idle guard preserved falling edge!)
        assert_eq!(engine.step_single_tick(), 31);
        let _ = engine.sync_node_states_ptr();
        // ff_jk=0, ff_t=0, counter=2
        assert_eq!(&engine.staging_nodes[8..12], &[0, 1, 0, 1]);
        assert_eq!(&engine.staging_nodes[28..36], &[0, 1, 0, 0, 0, 0, 0, 0]);
    }
}
