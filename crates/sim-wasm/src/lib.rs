#![forbid(unsafe_code)]

//! Thin WebAssembly FFI boundary (`sim-wasm`) bridging JSON netlists into `sim-core`.

use serde::{Deserialize, Serialize};
use sim_core::MAX_SAFE_COMPONENT_ID;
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_wire_schema_version() {
        assert_eq!(ipc_protocol_version(), 1);
        assert_eq!(parse_schema_version(r#"{"schemaVersion":1}"#), Ok(1));
        assert!(parse_schema_version("not-json").is_err());
    }
}
