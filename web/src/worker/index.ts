export type SimulationBridgeErrorCode = 'CROSS_ORIGIN_ISOLATION_MISSING';

export class SimulationBridgeError extends Error {
  readonly code: SimulationBridgeErrorCode;

  constructor(code: SimulationBridgeErrorCode, message: string) {
    super(message);
    this.name = 'SimulationBridgeError';
    this.code = code;
  }
}

/** Verifies COOP/COEP Cross-Origin Isolation before allocating a `SharedArrayBuffer` (`ARCH-006`). */
export function assertCrossOriginIsolated(): void {
  if (globalThis.crossOriginIsolated !== true || typeof SharedArrayBuffer !== 'function') {
    const reason =
      globalThis.isSecureContext === false
        ? 'Browser requires a Secure Context (https:// or http://localhost) before honoring COOP/COEP headers.'
        : 'SharedArrayBuffer requires Cross-Origin-Opener-Policy: same-origin and Cross-Origin-Embedder-Policy: require-corp headers.';
    throw new SimulationBridgeError('CROSS_ORIGIN_ISOLATION_MISSING', reason);
  }
}
