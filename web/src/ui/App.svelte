<script lang="ts">
const isolated = globalThis.crossOriginIsolated === true;
const secureContext = globalThis.isSecureContext === true;
const hasSab = typeof SharedArrayBuffer === 'function';

const statusLabel =
  isolated && hasSab
    ? 'Enabled (SharedArrayBuffer Ready)'
    : !secureContext
      ? 'Blocked by Insecure Origin (open via http://localhost over SSH tunnel or HTTPS)'
      : 'Missing COOP/COEP Headers';
</script>

<main class="shell">
  <h1>Circuits — Digital Logic Simulator</h1>
  <p>
    Cross-Origin Isolation (<code>ARCH-006</code>):
    <strong>{statusLabel}</strong>
  </p>
</main>

<style>
  .shell {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    padding: 2rem;
    background: #0d1117;
    color: #e6edf3;
    min-height: 100vh;
    box-sizing: border-box;
  }
</style>
