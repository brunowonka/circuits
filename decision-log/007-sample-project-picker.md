# 007: Sample Project Picker & Curated Sample Circuits

This decision log records the reconciled specification, static-asset serving, persistence, modal UX/accessibility, wireframe, and digital-logic circuit topology decisions for Phase 7: (1) adding a **Sample Projects** tab to the Project Manager modal (`REQ-UI-005`) backed by a static `/samples/manifest.json` catalog and `/samples/<slug>.json` `ProjectBundleV1` payloads (`REQ-STOR-005`), and (2) shipping four curated, annotated, E2E-verified sample circuits with per-sample requirements documentation (`REQ-STOR-006`). It resolves all 13 identified ambiguities across `REQUIREMENTS.md`, `PLAN.md`, `STATUS.md`, `docs/samples/`, `docs/wireframes/`, `web/public/samples/`, `web/src/storage/`, and `web/src/ui/`.

- **Date**: `2026-11-26`
- **Phases Covered**: Phase 7 — Sample Project Picker & Curated Sample Circuits (`M1` specs/wireframes/decision log, `M2` sample loader & tabbed `ProjectManagerModal`, `M3` static manifest & 4 curated sample JSONs, `M4` E2E verification, adversarial hardening & gate closure)
- **Reconciles / Extends**: `REQUIREMENTS.md` (`REQ-UI-004`, `REQ-UI-005`, `REQ-STOR-003`, `REQ-STOR-005`, `REQ-STOR-006`, `REQ-EDIT-009`), `COMPONENTS.md` (`COMP-001`–`COMP-021`), `PLAN.md`, `STATUS.md`, `docs/wireframes/03-modals-and-persistence.md`, `docs/wireframes/09-sample-project-picker.md`, and [006](./006-clock-sync-and-visual-annotations.md)

---

## 1. Documentation, Requirement IDs & Status Parity (`Ambiguities 1–2`)

### 1.1 Per-Sample Documentation Structure (`Ambiguity 1`)
- **Ambiguity**: `ORIGINAL_REQUEST.md` requires creating a requirements document for each curated sample project ("In the same way we have a requirements doc for each component, we'll also create one for each sample project with its description and requirements"), without specifying directory layout or template structure.
- **Options Considered**:
  1. **Option A — `docs/samples/` Directory (`README.md` + 4 Slug-Matched Docs)**: Mirror `docs/wireframes/` with `docs/samples/README.md` as the index and shared conventions guide, plus four per-sample files (`8-bit-adder-with-gates.md`, `8-bit-counter-with-gates.md`, `flip-flops-with-gates.md`, `7-segment-encoder.md`) structured with `COMPONENTS.md`-level depth.
  2. **Option B — Single Root `SAMPLES.md` File**: Combine all four samples into one root Markdown file alongside `COMPONENTS.md`. (Less modular, does not give each sample a standalone `docPath`, and diverges from `ORIGINAL_REQUEST.md`'s "one for each sample project" framing.)
- **Decision**: **Option A — `docs/samples/README.md` + 4 slug-matched files**:
  - `docs/samples/README.md` (index table, manifest contract, shared grid/annotation rules, E2E expectations)
  - `docs/samples/8-bit-adder-with-gates.md` (`SAMPLE-01`)
  - `docs/samples/8-bit-counter-with-gates.md` (`SAMPLE-02`)
  - `docs/samples/flip-flops-with-gates.md` (`SAMPLE-03`)
  - `docs/samples/7-segment-encoder.md` (`SAMPLE-04`)
  - Each per-sample document mirrors `COMPONENTS.md` rigor with standardized sections: Metadata Header (`Sample ID`, `Slug`, `Bundle Path`, `Normative Coverage`), `1. Description`, `2. Circuit Architecture & Components`, `3. Functional Requirements & Signal Behavior` (normative `MUST` rules, truth tables/Boolean equations, tick-level timing), `4. Organizational Annotations & Layout`, and `5. E2E Verification Criteria`.
- **Rationale & References**: Keeps root spec clutter zero, matches `docs/wireframes/README.md` precedent, aligns 1-to-1 with `manifest.json` `id`/`docPath` fields, and avoids polluting `COMPONENTS.md` (which tracks built-in `COMP-001`–`COMP-021` primitives).

### 1.2 Requirement ID Naming & `audit-status.sh` Parity (`Ambiguity 2`)
- **Ambiguity**: How should the new feature and sample-circuit requirements be numbered in `REQUIREMENTS.md`, `PLAN.md`, and `STATUS.md` given that `.agents/skills/` is immutable and `.agents/skills/pm/scripts/audit-status.sh` hardcodes its 12 Summary Rollup prefixes?
- **Options Considered**:
  1. **Option A — Extend Existing `REQ-UI-*` & `REQ-STOR-*` + Dedicated `SAMPLE-01..04` Table**: Add `REQ-UI-005`, `REQ-STOR-005`, and `REQ-STOR-006` in `REQUIREMENTS.md` (`98 -> 101` tracked items), add Phase 7 to `PLAN.md`, and track individual samples under `## 5. Curated Sample Circuits` in `STATUS.md` using `SAMPLE-01`..`SAMPLE-04`.
  2. **Option B — Introduce `REQ-SAMP-001..N`**: Causes `.agents/skills/pm/scripts/audit-status.sh` (`SPEC_IDS` vs hardcoded 12-prefix `PREFIXES` rollup loop) to desynchronize `TOTAL_ALL` from `STATUS.md` unless `.agents/skills/` is modified (forbidden).
- **Decision**: **Option A**:
  - **`REQUIREMENTS.md`**:
    - `REQ-UI-005` (*Sample Project Picker Tab & Loading Flow*) under `## 6. Application UI Chrome (UI)`.
    - `REQ-STOR-005` (*Static Sample Manifest & Bundle Endpoint*) and `REQ-STOR-006` (*Curated Sample Circuits & Documentation*) under `## 7. Persistence & Portability (STOR)`.
    - Total spec IDs increase cleanly from `98` to `101`; **zero** `REQ-SAMP-*` or un-tracked `REQ-*-NNN`/`COMP-NNN` placeholders may appear anywhere in `REQUIREMENTS.md`, `ARCHITECTURE.md`, `COMPONENTS.md`, or `CODE_STYLE.md`.
  - **`PLAN.md`**: Add `Phase 7 — Sample Project Picker & Curated Sample Circuits` (`M1`..`M4`) to `Strategic Execution Order` and `Detailed Phase Breakdown`, updating companion count to `101`.
  - **`STATUS.md`**: Update `Summary Rollup` (`REQ-UI-*` `5`, `REQ-STOR-*` `6`, `Total` `101`), add `[ ]` rows in Sections `1.6` & `1.7`, and add `## 5. Curated Sample Circuits` tracking `SAMPLE-01`..`SAMPLE-04` (`Docs (M1)`, `Bundle JSON (M3)`, `E2E Verified (M4)`).
- **Rationale & References**: Guarantees 100% parity in `bash .agents/skills/pm/scripts/audit-status.sh` without touching immutable `.agents/skills/`.

---

## 2. Static Serving, Manifest Schema, Bundle Loading & Modal UX (`Ambiguities 3–9`)

### 2.1 Static Manifest URL, Vite `BASE_URL`, Schema & Validation (`Ambiguity 3`)
- **Ambiguity**: Where do static manifest and sample files live, what exact JSON schema governs the manifest, how are paths resolved under Vite `BASE_URL`, and how are malformed manifests or network failures typed?
- **Options Considered**:
  1. **Option A — `web/public/samples/manifest.json` + Strict `SampleManifestV1` + `BASE_URL` Resolver**: Serve `web/public/samples/manifest.json` at `/samples/manifest.json`, resolve URLs with `resolvePublicAssetUrl(path, baseUrl)` using `import.meta.env.BASE_URL`, validate strictly via `parseSampleManifest`, and add typed `StorageErrorCode` values.
  2. **Option B — Hardcoded Root `/samples/...` Strings + Loose JSON Parsing**: Breaks non-root Vite `base` deployments and allows unsafe protocol URLs (`http://`, `//`) or path traversal (`..`).
- **Decision**: **Option A**:
  - **Filesystem & Serving**: Place `web/public/samples/manifest.json` and `web/public/samples/<slug>.json`. Vite copies `web/public/` into `web/dist/` (`web/vite.config.ts`) and `scripts/serve-static.py:16-69` serves `.json` with `application/json; charset=utf-8` + COOP/COEP headers.
  - **URL Resolution (`web/src/storage/`)**: Implement `resolvePublicAssetUrl(assetPath: string, baseUrl = import.meta.env?.BASE_URL ?? '/'): string` so default `'/'` yields `/samples/manifest.json` and subpath deploys (e.g. `base: '/circuits/'`) yield `/circuits/samples/manifest.json`. Reject protocol schemes (`^[a-zA-Z][a-zA-Z0-9+.-]*:` / `//`), query/hash injections, and `..` segments.
  - **Manifest Schema (`SampleManifestV1`)**:
    ```json
    {
      "schemaVersion": 1,
      "samples": [
        {
          "id": "8-bit-adder-with-gates",
          "title": "8-Bit Adder with Gates",
          "description": "...",
          "path": "/samples/8-bit-adder-with-gates.json",
          "docPath": "docs/samples/8-bit-adder-with-gates.md"
        }
      ]
    }
    ```
  - **Validation Rules (`parseSampleManifest(jsonText)`)**:
    - Plain object with `schemaVersion === 1` and `Array.isArray(samples)`.
    - Each item must be a plain object with:
      - `id`: non-empty trimmed string matching `/^[a-z0-9]+(?:-[a-z0-9]+)*$/`, unique across `samples`.
      - `title`: non-empty trimmed string.
      - `description`: non-empty trimmed string.
      - `path`: non-empty trimmed string matching `/^\/?samples\/[a-z0-9-]+\.json$/` (normalized relative to `BASE_URL`, no `..`, no scheme/`//`).
      - `docPath?`: optional; when defined, non-empty trimmed relative path (`exactOptionalPropertyTypes: true` safe: omit property if absent).
  - **Typed Errors (`web/src/storage/types.ts:81-94`)**: Extend `StorageErrorCode` with `'SAMPLE_FETCH_FAILED' | 'INVALID_SAMPLE_MANIFEST'`.
- **Rationale & References**: Keeps `web/src/core/` untouched (`ARCH-004`, `STYLE-TS-003`), integrates cleanly with existing `StorageError` error taxonomy, and prevents SSRF/path-traversal or sub-path deployment breakage.

### 2.2 Sample Bundle Format (`Ambiguity 4`)
- **Ambiguity**: What JSON serialization format must `web/public/samples/<slug>.json` use?
- **Options Considered**:
  1. **Option A — `ProjectBundleV1`**: Identical to `exportProjectBundle()` (`web/src/storage/bundle.ts:122-140`) and validated by `importProjectBundle()` (`bundle.ts:178-361`).
  2. **Option B — Raw `ProjectDocument` without bundle envelope**: Violates `ORIGINAL_REQUEST.md` ("in the same JSON format we use for our save files") and bypasses `importProjectBundle()` validation.
- **Decision**: **Option A** — Every `web/public/samples/<slug>.json` **MUST** be a valid `ProjectBundleV1` JSON (`format: 'circuits-project-bundle'`, `schemaVersion: 1`, `exportedAt`, `project`, `customIcs: []`) passing `importProjectBundle()` and `codec.ts` invariants.
- **Rationale & References**: Reuses the battle-tested `importProjectBundle()` / `parseProjectDocument()` / `parseComponentParams()` validation pipeline (`REQ-STOR-003`, `web/src/storage/bundle.ts`, `web/src/storage/codec.ts`).

### 2.3 Sample Loading Persistence Policy (`Ambiguity 5`)
- **Ambiguity**: Should loading a sample circuit automatically write/insert it into `IndexedDB`/`localStorage` (like `importBundleToBackend`), or open it as a clean in-memory working copy saved only on explicit Save?
- **Options Considered**:
  1. **Option A — Clean In-Memory Working Copy (`importBundle` + `lastSavedAt = null`)**: Parse/validate via `storageService.importBundle(jsonText, { preserveId: false })` (fresh UUID, clean `sample.title` with **no** `(Imported)` suffix) and activate via `resetSessionForLoadedProject(imported, preferences.defaultBackend, null)` (`lastSavedAt = null`, `currentStateRev = 0`, `savedStateRev = 0`, `isDirty = false`).
  2. **Option B — Auto-Persist via `importBundleToBackend()`**: Every sample click inserts a new saved project into `IndexedDB`/`localStorage`, appends `"(Imported)"` / `"(Imported 2)"` on repeated loads, and triggers `QuotaExceededModal` if `localStorage` is active and near ~5 MB.
- **Decision**: **Option A — Clean In-Memory Working Copy**:
  - Load and validate the fetched bundle with `storageService.importBundle(jsonText, { preserveId: false })`.
  - Activate with `resetSessionForLoadedProject(imported, preferences.defaultBackend, null)` (`lastSavedAt = null`, `isDirty = false`).
  - Zero writes to `IndexedDB` or `localStorage` occur during sample browsing/loading; interactive simulation pokes (`io_button`, `io_switch`, `io_input_8`) keep `isDirty === false`; only schematic edits (`currentStateRev !== savedStateRev`) mark `isDirty = true`, and explicit **Save** (`Ctrl/Cmd+S`) persists to `activeBackend` with full `QuotaExceededStorageError` recovery (`REQ-STOR-004`).
- **Rationale & References**: Mirrors `createNewBlankProjectNow()` (`web/src/ui/state/workspaceLogic.ts:1519-1522`), prevents storage pollution and spurious `QuotaExceededModal` interruptions while exploring samples, and preserves clean sample titles (`"8-Bit Adder with Gates"`, not `"8-Bit Adder with Gates (Imported)"`).

### 2.4 Unsaved-Work Prompt (`PendingUnsavedAction`, `Ambiguity 6`)
- **Ambiguity**: How should loading a sample behave when `isDirty === true`, and in what order relative to fetching the sample bundle?
- **Options Considered**:
  1. **Option A — Prompt Before Fetch & Fetch Before Reset**: Add `{ readonly type: 'load-sample'; readonly sample: SampleProjectManifestEntry }` to `PendingUnsavedAction` (`workspaceLogic.ts:119-130`). Trigger prompt before fetching when `isDirty === true`; in `resolvePendingUnsavedAction`, save first on `'save'` (aborting on save failure) or clear prompt on `'discard'`, then fetch & validate the sample bundle **before** calling `resetSessionForLoadedProject()`.
  2. **Option B — Reset Canvas to Blank Before Fetch**: Destroys the user's current workspace even if the sample fetch/parse subsequently fails.
- **Decision**: **Option A**:
  - Extend `PendingUnsavedAction` with `{ readonly type: 'load-sample'; readonly sample: SampleProjectManifestEntry }`.
  - Prompt before fetching when `isDirty === true` (`Save & Continue` / `Discard Edits` / `Cancel`).
  - Always fetch and validate the sample `ProjectBundleV1` **before** calling `resetSessionForLoadedProject()`, so a failed HTTP/network request or corrupt JSON never wipes the user's active canvas.
- **Rationale & References**: Matches `openProjectNow` (`workspaceLogic.ts:1524-1544`) and `importBundleNow` (`workspaceLogic.ts:1546-1570`) safety invariants.

### 2.5 Error, Offline & Stale-Fetch Cancellation (`Ambiguity 7`)
- **Ambiguity**: How are offline/HTTP failures, invalid manifests, invalid sample JSONs, and overlapping async fetches (e.g., rapid double-clicks, modal close, tab switch, or `dispose()`) handled?
- **Options Considered**:
  1. **Option A — Explicit Error/Retry States + Monotonic Request Tokens + `AbortController` + `sessionEpoch`**: Keep manifest errors scoped to the Sample Projects tab with a `Retry` button, keep sample bundle errors in `modalError` (modal stays open), and cancel/ignore stale requests cleanly.
  2. **Option B — Fire-and-Forget `fetch()`**: Vulnerable to out-of-order resolution races and `AbortError` leaks after modal close or `dispose()`.
- **Decision**: **Option A**:
  - **Manifest error / offline**: Set `samplesManifestStatus = 'error'` and `samplesError` inline inside the Sample Projects tab with a **Retry** button (`retryLoadSamplesManifest()` / `loadSamplesManifest({ force: true })`).
  - **Sample bundle error**: Set `modalError` danger banner in `ProjectManagerModal` (reusing existing Dismiss button) and keep the modal open so the user can retry or pick another sample/tab.
  - **Stale-fetch cancellation**:
    - Maintain `manifestRequestToken` + `manifestAbortController` (aborted on `dispose()` or superseded load).
    - Maintain `sampleRequestToken` + `sampleAbortController` + `capturedEpoch = sessionEpoch` in `loadSampleNow()`. Abort and increment/invalidate `sampleRequestToken` on `closeModal()`, tab switch away from Sample Projects (if desired or superseded), `resetSessionForLoadedProject()`, `dispose()`, or starting another sample load.
    - Swallow `AbortError` without overwriting `modalError`; only commit state or clear `loadingSampleId` when `token === currentToken && sessionEpoch === capturedEpoch && !disposed`.
- **Rationale & References**: Prevents race conditions under slow networks, double-clicks, or `Escape`-close while fetching.

### 2.6 Testability via `fetchFn` Injection (`Ambiguity 8`)
- **Ambiguity**: Vitest runs in `environment: 'node'` (`web/vite.config.ts:22`), and `web/src/e2e/tier1_features.test.ts` forbids `node:fs` leaks into runtime modules. How should `WorkspaceLogic` and storage services load `/samples/*` in both browser and Node tests?
- **Options Considered**:
  1. **Option A — Injectable `fetchFn?: SampleFetchFn`**: Inject `fetchFn` into `createSampleCatalogService({ fetchFn, baseUrl })` (`web/src/storage/`) and `WorkspaceLogicOptions` (`workspaceLogic.ts:178-188`), defaulting to `globalThis.fetch?.bind(globalThis)` in production.
  2. **Option B — Conditional `node:fs` imports inside `web/src/storage/`**: Violates browser-only `ARCH-001` and `tier1_features.test.ts` static checks.
- **Decision**: **Option A** — Define `SampleFetchFn = (input: string, init?: RequestInit) => Promise<Response>` in `web/src/storage/` and expose `readonly fetchFn?: SampleFetchFn` on `WorkspaceLogicOptions` and `createSampleCatalogService`. Node Vitest E2E tests inject a fake `fetchFn` backed by Vite `?raw` imports or in-memory fixtures without network calls or `node:fs` runtime imports.
- **Rationale & References**: Cleanly satisfies `ARCH-001`, `web/vite.config.ts`, and `tier1_features.test.ts` source allowlist rules.

### 2.7 `ProjectManagerModal.svelte` Tabbed UX, Accessibility, `fitToView()` & Wireframes (`Ambiguity 9`)
- **Ambiguity**: How should `ProjectManagerModal.svelte` integrate `Sample Projects`, preserve `modalFocus.ts` keyboard trapping, invoke `fitToView()`, and be wireframed?
- **Options Considered**:
  1. **Option A — WAI-ARIA `tablist` (`Saved Projects` | `Sample Projects`), Hide Sidebar on Samples Tab, Post-`notify()` `fitToView()`, & Sequential `09-sample-project-picker.{md,svg}`**: Clean single-column sample browser, full keyboard arrow/Home/End navigation, shared top-of-main banners (`pendingUnsavedAction` & `modalError`), and dedicated wireframe board.
  2. **Option B — Keep 264px Storage Sidebar Visible on Samples Tab / Squeeze into `03-modals-and-persistence.svg`**: Wastes 264px on irrelevant `localStorage`/import controls and overcrowds `03-modals-and-persistence.svg` (`1280 x 900`).
- **Decision**: **Option A**:
  - **Tabs & ARIA**: Add `<div class="modal-tabs" role="tablist" aria-label="Project Manager Views">` below `.modal-header` with **Saved Projects** (`id="pm-tab-saved"`, default active) and **Sample Projects** (`id="pm-tab-samples"`). Support `ArrowLeft`, `ArrowRight`, `Home`, and `End` wrapping + focus move; inactive tab uses `aria-selected="false"` and `tabindex="-1"`.
  - **Layout**: Render `<aside class="modal-sidebar">` only when `activeTab === 'saved'`; apply `grid-template-columns: 1fr` on `.modal-body` when `activeTab === 'samples'` so sample cards get full width.
  - **Shared Banners**: Keep `pendingUnsavedAction` and `modalError` above tabpanel content inside `.modal-main`.
  - **Focus Trap Compatibility**: Verified against `web/src/ui/modals/modalFocus.ts:1-78` — `.close-btn` remains first focusable and `.modal-main` controls remain last focusable, preserving `Tab`/`Shift+Tab` wrapping and `Escape` priority (`pendingUnsavedAction` -> `pendingDeleteTarget` -> `closeModal()`).
  - **`fitToView()` Timing**: In `loadSampleNow()`, call `resetSessionForLoadedProject(imported, preferences.defaultBackend, null)` (which compiles and triggers `notify()`, synchronously updating `PixiCanvas` `renderer.lastState`), close modal (`activeModal = 'none'`, `modalError = null`), `notify()`, and **then** call `fitToView()` (`workspaceLogic.ts:1989-1996`).
  - **Wireframes**: Add sequential `docs/wireframes/09-sample-project-picker.md` + `docs/wireframes/assets/09-sample-project-picker.svg` (`1280 x 900`, matching `.agents/skills/designer/SKILL.md`), cross-link from `docs/wireframes/03-modals-and-persistence.md`, and register in `docs/wireframes/README.md` (`validate-wireframes.py` compliant).
- **Rationale & References**: Gives optimal readability for sample descriptions, maintains strict WAI-ARIA + `modalFocus.ts` compatibility, guarantees `renderer.fitToView()` (`PixiSchematicRenderer.ts:348-369`) sees the newly loaded schematic bounds, and keeps wireframes clean and passing `validate-wireframes.py`.

---

## 3. Curated Sample Circuit Topologies, Logic Equations & Timing (`Ambiguities 10–13`)

All four curated sample circuits obey `COMP-001`–`COMP-021` (`web/src/core/catalog.ts:148-455`) and `compiler.ts`:
- Allowed logic gates are strictly `gate_not`, `gate_and`, `gate_nand`, `gate_or`, `gate_nor`, and `gate_xor` (**no `gate_xnor` and no >2-input gates**).
- Stacked 2-input gates (`a @(0,0)`, `b @(0,2)`) use **vertical spacing `>= 3` grid units** (`dy >= 3`) so adjacent pins never short, and **zero wires** cross unconnected pin coordinates.
- Every sample uses `anno_box` (`width`/`height` in `2..100`, `rotation: 0`, `lineStyle: 'dashed' | 'solid'`) and `anno_label` (`rotation: 0`, `fontSize: 'sm' | 'md' | 'lg'`) to explain functional regions (`REQ-EDIT-009`, `REQ-STOR-006`).

### 3.1 Sample 1: `8-bit-adder-with-gates` (`Ambiguity 10`)
- **Ambiguity**: Exact gate topology, default non-zero `io_input_8` values, and propagation timing comparison vs `arith_adder_8`.
- **Decision**:
  - **Shared Inputs**: Two `io_input_8` components (`A` default `value: 150, radix: 'dec'`; `B` default `value: 120, radix: 'dec'`) -> `150 + 120 = 270 = 14 (0x0E) + Overflow 1`, immediately demonstrating both 8-bit summation and carry/overflow on load.
  - **Gate-Level 8-Bit Ripple-Carry Adder (`37` gates)**:
    - **Bit 0 (Half Adder, 2 gates)** since $C_0 = 0$: `S0 = XOR(A0, B0)`, `C1 = AND(A0, B0)`.
    - **Bits 1..7 (7 × 5-gate Full Adder, 35 gates)**: `X1_i = XOR(Ai, Bi)`, `G1_i = AND(Ai, Bi)`, `Si = XOR(X1_i, Ci)`, `P1_i = AND(X1_i, Ci)`, `C_{i+1} = OR(P1_i, G1_i)`.
    - Outputs: `S0..S7` -> `io_scope_8` (`Gate Sum`, `radix: 'dec', signed: false`), `C8` -> `io_led` (`Overflow`, `color: 'red'`).
  - **Parallel Reference IC**: `arith_adder_8` (`a0..a7` from `A`, `b0..b7` from `B`, `cin` unwired = `0`) -> `io_scope_8` (`IC Sum`) + `io_led` (`Carry Out`, `color: 'red'`).
  - **Timing**: `arith_adder_8` settles in **`1` tick** (`Tick(1)`), whereas the gate-level ripple-carry chain settles worst-case `S7` in **`14` ticks** and `C8` in **`15` ticks** ($1 + 7 \times 2$).
  - **Annotations**: `anno_box` containers for `Shared 8-Bit Inputs`, `Gate-Level 8-Bit Ripple-Carry Adder (37 Gates)`, and `Built-In Reference IC (arith_adder_8)` with `anno_label`s per bit slice (`Bit 0 Half Adder`, `Bits 1..7 Full Adders`, `15-tick ripple vs 1-tick IC`).
- **Rationale & References**: `150 + 120` exercises all carries including `C8` overflow immediately upon opening, while arbitrary pairs (e.g. `0+0`, `255+1`, `85+170`) verify zero-glitch combinational parity.

### 3.2 Sample 2: `8-bit-counter-with-gates` (`Ambiguity 11`)
- **Ambiguity**: How can an 8-bit gate-level counter increment cleanly once per `io_button` press without (a) `Tick(0)` cross-coupled latch oscillation, (b) missing 3-input NAND gates, (c) power-on ripple `Q_bar` clock glitches, or (d) continuous oscillation while `io_button = 1` is held across multiple ticks?
- **Options Considered**:
  1. **Option A — Synchronous 8-Bit Counter with 10-Gate Consensus-MUX Master-Slave Positive-Edge DFFs (`95` gates)**: Shared `io_button` (`CLK`) + shared `CLK_bar = NOT(CLK)` driving 8 Master-Slave DFFs + synchronous carry-enable toggle chain.
  2. **Option B — Ripple Counter (`CLK_{i+1} = Q_bar_i`) or Symmetric Cross-Coupled NAND/NOR Latches**: Fails in `sim-core` (`crates/sim-core/src/engine.rs:1001`) because (i) symmetric NAND/NOR latches initialize all nodes to `0` at `Tick(0)` and oscillate `(0,0) <-> (1,1)`, (ii) classic 6-NAND 7474 requires an unavailable 3-input NAND (`COMP-003` is 2-input only), and (iii) ripple `Q_bar_0` rises `0 -> 1` at `Tick(1)`, falsely clocking Stage 1 at power-on.
- **Decision**: **Option A (`95` gates total)**:
  - **10-Gate Consensus-MUX Master-Slave Positive-Edge DFF** (hazard-free D-latch equation $Q_{\text{next}} = (D \land E) \lor (Q \land \overline{E}) \lor (D \land Q)$ where consensus term $D \land Q$ bridges the 1-tick skew between $E$ and $\overline{E}$):
    - **Master Latch** (`E = CLK_bar`, `E_bar = CLK`): `A_m = AND(D, CLK_bar)`, `B_m = AND(Qm, CLK)`, `C_m = AND(D, Qm)`, `T_m = OR(A_m, B_m)`, `Qm = OR(T_m, C_m)`.
    - **Slave Latch** (`E = CLK`, `E_bar = CLK_bar`): `A_s = AND(Qm, CLK)`, `B_s = AND(Q, CLK_bar)`, `C_s = AND(Qm, Q)`, `T_s = OR(A_s, B_s)`, `Q = OR(T_s, C_s)`.
  - **Shared Clock Inverter (`1` gate)**: `CLK_bar = NOT(CLK)` shared across all 8 DFFs.
  - **8 × Consensus-MUX Master-Slave DFFs (`80` gates)**: `Q0..Q7` -> `io_scope_8` (`Gate Counter`, `radix: 'dec'`).
  - **Synchronous Toggle / Carry-Enable Chain (`14` gates)**:
    - `D0 = NOT(Q0)` (`1` gate)
    - `D1 = XOR(Q1, Q0)` (`1` gate, `T1 = Q0`)
    - For `i = 2..7`: `Ti = AND(T_{i-1}, Q_{i-1})` (`6` `gate_and`), `Di = XOR(Qi, Ti)` (`6` `gate_xor`).
  - **Parallel Reference IC**: `seq_counter_8` (`clk` from `io_button`, `rst` unwired = `0`) -> `io_scope_8` (`IC Counter`, `radix: 'dec'`).
  - **Exact Timing Contract**:
    - **`ColdReset` settling (`CLK = 0`)**: `seq_counter_8` starts at `0x00`; gate counter settles (`D0=1 -> Qm0=1`, `Q0..Q7 = 0x00`) in **`5` ticks** with zero oscillation.
    - **Rising edge (`io_button` pressed `0 -> 1`, minimum hold `>= 4` ticks)**: `seq_counter_8` updates in **`1` tick**; in the gate counter, `Q` transitions `0 -> 1` in **`3` ticks** (`A_s -> T_s -> Q`) and `1 -> 0` in **`4` ticks** (`CLK_bar -> B_s -> T_s -> Q`, due to `CLK_bar` 1-tick lag), so full 8-bit `Gate Counter` settling takes **`4` ticks** (vs `1`-tick `seq_counter_8`), with `io_button` held **`>= 4` ticks**, and holds rock-solid with **zero oscillation** for any hold duration (`4..N` ticks) because `CLK_bar = 0` locks every Master latch.
    - **Falling edge (`io_button` released `1 -> 0`, minimum release `>= 10` ticks Low between button presses)**: When `hold = 4`, `Q0` settles at `t = 4` and the worst-case carry chain `T2..T7 -> D7 -> Master` completes in **`10` ticks** post-release (require **`>= 10` ticks** Low between button presses for full setup before the next rising edge), including wrap-around `255 -> 0`.
  - **Annotations**: `anno_box` regions for `Manual Clock`, `Gate-Level Synchronous 8-Bit Counter (95 Gates)` (`Master-Slave DFFs`, `Carry-Enable Chain`, `4-tick delay vs 1-tick IC`), and `Built-In Reference IC (seq_counter_8)`.
- **Rationale & References**: Verified against `crates/sim-core/src/engine.rs:531-547, 625-807, 1001` (`io_button` 0-delay press, multi-tick `1` hold, and `Tick(0)` all-Low initialization).

### 3.3 Sample 3: `flip-flops-with-gates` (`Ambiguity 12`)
- **Ambiguity**: How should all four gate-level flip-flops (`RS`, `JK`, `D`, `T`) avoid `Tick(0)` latch oscillation, race-around on sustained `io_button = 1` holds, and match `COMP-011`–`COMP-014` (`ff_sr` `11` behavior)?
- **Decision**:
  - **Shared Clock & Inverter**: `1 × io_button` (`Clock`) -> shared `CLK_bar = NOT(CLK)` (`1` `gate_not`) routed to all 4 flip-flop regions.
  - **Four Annotated Regions** (each built around the **10-gate Consensus-MUX Master-Slave DFF** + `Q_bar = NOT(Q)`, individual `io_switch` inputs default `0`, and two `io_led` outputs `Q` [green] and `Q_bar` [yellow]):
    1. **D Flip-Flop (`11` gates)**: `io_switch` (`D`) -> DFF (`D, CLK, CLK_bar`) -> `Q`, `Q_bar`.
    2. **T Flip-Flop (`12` gates)**: `io_switch` (`T`), `D_T = XOR(Q, T)` -> DFF -> `Q`, `Q_bar`. When `T = 1`, toggles **exactly once** per rising edge regardless of `io_button` hold length.
    3. **JK Flip-Flop (`15` gates)**: `io_switch` (`J`), `io_switch` (`K`), `K_bar = NOT(K)`, `D_JK = OR(AND(J, Q_bar), AND(K_bar, Q))` -> DFF -> `Q`, `Q_bar`. (`00`: Hold, `10`: Set, `01`: Reset, `11`: single Toggle per rising edge.)
    4. **RS Flip-Flop (`16` gates)**: `io_switch` (`S`), `io_switch` (`R`), `R_bar = NOT(R)`, `S_only = AND(S, R_bar)`, `Hold_en = OR(S, R_bar)`, `Keep_Q = AND(Hold_en, Q)`, `D_SR = OR(S_only, Keep_Q)` -> DFF -> `Q`, `Q_bar`.
       - Matches `COMP-012` (`COMPONENTS.md:327-331`) strictly: `00 -> Hold`, `10 -> Set (1)`, `01 -> Reset (0)`, **`11 -> Hold (Q+ = Q, Q_bar = !Q)`**.
  - **Timing**:
    - `ColdReset` (`CLK = 0`, switches `= 0`): `Q = 0` (`Tick(0)`), `Q_bar = 1` (`Tick(1)`), `Qm = 0` (`Tick(1)`) — settled in **`2` ticks**.
    - Switch edit while `CLK = 0`: combinational next-state + Master `Qm` setup takes **`>= 7` ticks** (`R -> R_bar -> Hold_en -> Keep_Q -> D_SR -> A_m -> T_m -> Q_m` is **`7` gate delays**).
    - Rising edge (`io_button = 1` held **`>= 5` ticks** when checking both `Q` and `Q_bar`, or `>= 4` ticks for `Q` only): `Q` updates in **`3` ticks (`0 -> 1`) / `4` ticks (`1 -> 0`)**, and `Q_bar` updates in **`4` ticks (`1 -> 0`) / `5` ticks (`0 -> 1`)**; after release (`0`), Master re-arms in **`>= 7` ticks**.
  - **Annotations**: Canonical title `"Flip-Flops with Gates"`; `anno_box` + `anno_label` per flip-flop (`RS Flip-Flop`, `JK Flip-Flop`, `D Flip-Flop`, `T Flip-Flop`) and `Shared Clock Input`, including pin/truth-table notes.
- **Rationale & References**: Guarantees rock-solid single-toggle behavior on `JK=11` and `T=1`, deterministic `ColdReset` without oscillation, and 100% truth-table parity with `COMP-011`–`COMP-014`.

### 3.4 Sample 4: `7-segment-encoder` (`Ambiguity 13`)
- **Ambiguity**: Using only `NOT`, `AND`, `OR`, `XOR`, `NAND` (no `gate_xnor`, no >2-input gates), what must the `> 9` red `io_led` detect (`10..15` vs `10..255`), and what must `io_7seg` display for `10..15` AND `16..255`?
- **Options Considered**:
  1. **Option A — Full 8-Bit `> 9` Red LED (`10..255`) + Blank All `io_7seg` Segments (`a..g = 0`) Whenever `gt9 = 1` (`10..255`)**:
     - `gt9 = b7 | b6 | b5 | b4 | (b3 & (b2 | b1))` (`1` iff `value in 10..255`).
     - `valid = NOT(gt9)` (`1` iff `value in 0..9`).
     - `seg_out = AND(seg_bcd, valid)` for `a..g`, where `seg_bcd` decodes `b3..b0` for `0..9`.
  2. **Option B — Full 8-Bit `> 9` Red LED (`10..255`) + Blank `10..15` Only (`valid_bcd = NOT(b3 & (b2 | b1))`)**:
     - For `16..255`, `io_7seg` still displays `value mod 16` (`0..9`) while the red `> 9` LED is ON (e.g., `16` shows `'0'` alongside `> 9` lit).
- **Decision**: **Option A — Full 8-bit `> 9` red `io_led` (`10..255`) AND blank all `io_7seg` segments (`a..g = 0`) whenever `gt9 = 1` (`10..255`)**:
  - **Components**: `1 × io_input_8` (`value: 0, radix: 'dec'`), `1 × io_7seg` (`color: 'red', activeLow: false`, `dp` unwired = `0`), `1 × io_led` (`color: 'red'`, label `> 9`), and `42` logic gates.
  - **Exact Boolean Equations** (strictly `gate_not`, `gate_and`, `gate_or`, `gate_xor`, `gate_nand`):
    - Shared inverters & subterms (`9` gates):
      - `nb0 = NOT(b0)`, `nb1 = NOT(b1)`, `nb2 = NOT(b2)`
      - `xor20 = XOR(b2, b0)`, `eq20 = NOT(xor20)`
      - `xor10 = XOR(b1, b0)`, `eq10 = NOT(xor10)`
      - `xor21 = XOR(b2, b1)`, `nand10 = NAND(b1, b0)`
    - Full 8-bit `> 9` detector & display-enable (`7` gates):
      - `hi76 = OR(b7, b6)`, `hi54 = OR(b5, b4)`, `hi4_7 = OR(hi76, hi54)`
      - `or21 = OR(b2, b1)`, `bcd_gt9 = AND(b3, or21)`
      - **`gt9 = OR(hi4_7, bcd_gt9)`** -> red `io_led` (`1` for ALL `10..255`, `0` for `0..9`)
      - **`valid = NOT(gt9)`** (`1` for `0..9`, `0` for `10..255`)
    - BCD segment logic for `0..9` (`19` gates):
      - `a_bcd = OR(OR(b3, b1), eq20)` (off for `1, 4`)
      - `b_bcd = OR(nb2, eq10)` (off for `5, 6`)
      - `c_bcd = OR(OR(b2, nb1), b0)` (off for `2`)
      - `d_bcd = OR(OR(b3, AND(nb2, OR(b1, nb0))), AND(b2, xor10))` (off for `1, 4, 7`)
      - `e_bcd = AND(nb0, OR(nb2, b1))` (on for `0, 2, 6, 8`)
      - `f_bcd = OR(b3, OR(AND(nb1, nb0), AND(b2, nand10)))` (off for `1, 2, 3, 7`)
      - `g_bcd = OR(b3, OR(AND(b1, nb0), xor21))` (off for `0, 1, 7`)
    - Output blanking (`7` gates):
      - `a = AND(a_bcd, valid)`, ..., `g = AND(g_bcd, valid)` (`dp` unwired = `0`).
  - **Output Summary Across All 256 Values (`0..255`)**:
    - `0..9`: `io_7seg` displays decimal digit `0`–`9`; `> 9` red `io_led = 0`.
    - `10..15`: `io_7seg` all segments OFF (`0x00`); `> 9` red `io_led = 1`.
    - `16..255`: `io_7seg` all segments OFF (`0x00`); `> 9` red `io_led = 1`.
  - **Timing**: Pure combinational DAG (`0` loops); `> 9` red LED settles in **`3` ticks** (`hi76/hi54/or21 -> hi4_7/bcd_gt9 -> gt9`), and combinational segments `a..g` settle in **`6` ticks** (`d_bcd` has 5 gate levels [`b0 -> nb0 -> OR -> AND -> OR -> d_bcd`] + blanking `AND` = **`6` ticks**, confirmed across all `4096` transitions; `valid` settles at `4` ticks).
  - **Annotations**: `anno_box` regions for `8-Bit Input (0-9 Displayed on 7-Seg)`, `BCD-to-7-Segment Gate Decoder`, `Out-of-Range (> 9) Detector`, and `7-Segment Display & > 9 Indicator`.
- **Rationale & References**: Option A uses the exact same gate count (`42`) and tick latency (`6` ticks) as Option B while avoiding contradictory UI states where `16` lights the `> 9` warning LED simultaneously with displaying `'0'`. The low 4 bits (`b3..b0`) still perform all segment decoding, while `b4..b7` feed only the `> 9` range-blanking detector (`ORIGINAL_REQUEST.md:16`, `COMPONENTS.md:245-260`).

---

## 4. Verification Caveats & Baseline Readiness

- **Baseline Toolchain & Checks**: `web/node_modules/` is installed via `cd web && npm ci` for frontend checks, Vitest, and Wasm E2E execution. Baseline `./scripts/check.sh`, `bash .agents/skills/pm/scripts/audit-status.sh`, and `python3 .agents/skills/designer/scripts/validate-wireframes.py` establish the pre-Phase-7 clean gate before M2/M3/E2E implementation begins.
- **Note for M2/M3/E2E (`web/src/e2e/tier1_features.test.ts`)**: `tier1_features.test.ts:1802-1856` enforces an `allowedE2eSources` allowlist and a `<= 27` file cap (currently at `27` files in `web/src/e2e/`). Adding a new E2E test suite file for Phase 7 must update `tier1_features.test.ts` accordingly (or place Phase 7 E2E tests in a file registered there).
