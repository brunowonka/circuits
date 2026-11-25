#![forbid(unsafe_code)]

//! Thin WebAssembly FFI boundary (`sim-wasm`) bridging JSON netlists into `sim-core`.

mod dto;

use serde::{Deserialize, Serialize};
use sim_core::{
    ComponentId, InputKind, LoadMode, LogicLevel, NetlistGeneration, PokeOutcome, SimEngine,
    TickCount, MAX_SAFE_COMPONENT_ID,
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

    /// Applies an SPSC poke (`input_kind`: 1 = ButtonSet, 2 = SwitchSet; `level`: 0 | 1) at `current_tick`.
    pub fn apply_input_poke(&mut self, component_id: u64, input_kind: u8, level: u8) -> bool {
        let Some(cid) = ComponentId::new(component_id) else {
            return false;
        };
        let Some(kind) = InputKind::from_u8(input_kind) else {
            return false;
        };
        let Some(lvl) = LogicLevel::from_u8(level) else {
            return false;
        };
        matches!(
            self.engine.apply_input_poke(cid, kind, lvl),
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
}
