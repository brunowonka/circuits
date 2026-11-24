# 002: PixiJS v8 Rendering Engine & Canvas Routing

This decision log resolves all Phase 3 visual, geometric, compiler, interaction, and verification ambiguities across Designer, Tech Lead, and PM governance prior to implementing headless routing and rubber-banding (`web/src/core/`), the cached-geometry PixiJS v8 WebGL2 renderer (`web/src/renderer/`), and the `<PixiCanvas>` viewport integration (`web/src/ui/`). Phase 4 Rust/Wasm simulation (`crates/sim-core/`, `crates/sim-wasm/`) and future peripheral screen textures (`REQ-REND-004`) remain strictly out of scope.

- **Date**: `2026-11-23`
- **Milestone**: `M0 (m0_alignment)` → Phase 3 (`3A` / `3B` / `3C`)
- **Phases Covered**: Phase 3 primary build (+ Phase 4 boundary)
- **Companion Wireframes**: [04-component-catalog-sheet.md](../docs/wireframes/04-component-catalog-sheet.md), [05-renderer-theme-and-canvas-spec.md](../docs/wireframes/05-renderer-theme-and-canvas-spec.md)

---

## 1. Specification & Interface Reconciliations

### 1.1 Top-Left Rotation Pivot & 3x2 Gate Pin Alignment (`catalog.ts` vs. `04-component-catalog-sheet.md`)
- **Ambiguity**: `docs/wireframes/04-component-catalog-sheet.md` previously stated that components rotate *"around its grid bounding-box center"* and drew `3x2u` gate input pins inset at `y = 0.5u` / `1.5u` with external stubs (`x = -0.5u`), whereas `web/src/core/catalog.ts:68-75, 304-347` (`getComponentPinWorldPositions`) places `3x2u` input pins at `(0, 0)` and `(0, 2)` and rotates pins around the top-left corner `(comp.x, comp.y)` of `[rotW x rotH]`.
- **Decision**:
  - **`web/src/core/catalog.ts:304-347` is authoritative.** `(comp.x, comp.y)` is always the safe-integer top-left grid coordinate of the rotated bounding box `[0..rotW] x [0..rotH]`, where `rotW = (rotation === 90 || rotation === 270) ? desc.gridHeight : desc.gridWidth` and `rotH = (rotation === 90 || rotation === 270) ? desc.gridWidth : desc.gridHeight`.
  - Expose `getRotatedFootprint(desc, rotation): { readonly gridWidth: number; readonly gridHeight: number }`.
  - **PixiJS Container Transform (`web/src/renderer/SchematicScene.ts`)**: Outer `componentContainer` sits at `(comp.x * UNIT_PX, comp.y * UNIT_PX)` with `rotation = 0`. Inner `bodyContainer` draws local geometry inside `[0..w*UNIT_PX] x [0..h*UNIT_PX]` and applies the top-left-preserving transform:
    - `0°`: `x = 0, y = 0, rotation = 0` → `(px, py)`
    - `90°`: `x = h * UNIT_PX, y = 0, rotation = +Math.PI / 2` → `(h - py, px)`
    - `180°`: `x = w * UNIT_PX, y = h * UNIT_PX, rotation = Math.PI` → `(w - px, h - py)`
    - `270°`: `x = 0, y = w * UNIT_PX, rotation = -Math.PI / 2` → `(py, w - px)`
  - **`3x2u` Stepped Orthogonal Lead-In Stubs**: `gate_and`, `gate_nand`, `gate_or`, `gate_nor`, and `gate_xor` route internal stepped lead-in stubs from `(0, 0) -> (6, 0) -> (6, 12) -> (entryX, 12)` (`a`) and `(0, 48) -> (6, 48) -> (6, 36) -> (entryX, 36)` (`b`) at `1u = 24px`, keeping all bodies strictly within `[0..72] x [0..48]` so vertical wires passing down `x = 0` never overlap gate inputs.
  - **Upright `0°` `label` Anchors (`REQ-COMP-004`)**: Labels render in `labelLayer` with `rotation = 0` and clearance `margin = isLed ? 14 : isSelected ? 12 : 8` (`14px` clears `io_led`'s `8px` halo overhang):
    - `0°` and `180°`: `x = boxX + boxW / 2, y = boxY - margin, anchor = (0.5, 1.0)` (centered above).
    - `90°` and `270°`: `x = boxX + boxW + margin, y = boxY + boxH / 2, anchor = (0.0, 0.5)` (East-middle, clear of North/South pins on all components).

### 1.2 Canonical `1u = 24px` World Scale & Proportional Geometry Metrics
- **Ambiguity**: `docs/wireframes/04-component-catalog-sheet.svg` uses an enlarged `1u = 28px` inspection scale, whereas `web/src/ui/styles/tokens.css:77` (`--grid-unit-px: 24px`), `SchematicViewport.svelte:18`, and `01-workspace-shell.md` use `24px`.
- **Decision**: Adopt **`UNIT_PX = 24`** (`1u = 24px` at `100%` zoom) as the canonical world-space unit in `web/src/renderer/theme.ts`, while keeping `04-component-catalog-sheet.svg` clearly labeled as `Sheet 1u = 28px / Canonical World 1u = 24px`.
- **Canonical Metrics (`RENDERER_METRICS` in `web/src/renderer/theme.ts`)**:
  ```ts
  export const UNIT_PX = 24 as const;
  export const RENDERER_METRICS = {
    unitPx: UNIT_PX,
    gridMinorDotRadiusPx: 1.2,
    gridMajorLineWidthPx: 1,
    primaryStrokePx: 2,
    ledBezelStrokePx: 1.5,
    wireLowStrokePx: 2,
    wireHighStrokePx: 3,
    wireHoverHaloPx: 4,
    wireSelectedCorePx: 3,
    wireSelectedGlowPx: 7,
    wirePreviewStrokePx: 2.25,
    wireContentionStrokePx: 3.25,
    wireContentionGlowPx: 7,
    junctionDotRadiusPx: 4.5,
    junctionContentionRadiusPx: 5,
    pinDotRadiusPx: 3,
    pinHoverRingRadiusPx: 7,
    pinSnapRadiusUnits: 0.45,        // 10.8px world, min 10px screen
    inversionBubbleRadiusPx: 4.5,
    buttonPlungerRadiusPx: 14,
    buttonCapRadiusPx: 8.5,
    switchRockerWidthPx: 32,
    switchRockerHeightPx: 20,
    switchRockerRxPx: 10,
    switchThumbRadiusPx: 6.5,
    ledLensRadiusPx: 12.5,
    ledHaloRadiusPx: 32,
    selectionCornerSizePx: 6,        // clamped >= 5px screen
    hitTolerancePx: 6,
  } as const;
  ```

### 1.3 Compiler `wireNodes`, Junction Points & Contention Wire Extraction (`compiler.ts`)
- **Ambiguity**: `compileSchematic()` (`web/src/core/compiler.ts:64-75`) previously returned `componentNodes` without `wireNodes`, `junctionPoints`, or `conflictedWireIds` on `MULTI_DRIVER_CONTENTION`, risking duplicated union-find logic inside `web/src/renderer/`.
- **Decision**: Extend `CompileResult` (`ok: true`) and `CompilerDiagnostic` (`MULTI_DRIVER_CONTENTION`) in `web/src/core/compiler.ts` (re-exported via `web/src/core/index.ts`):
  ```ts
  export interface CompilerDiagnostic {
    readonly code: CompilerDiagnosticCode;
    readonly message: string;
    readonly componentId?: ComponentId;
    readonly secondaryComponentId?: ComponentId;
    readonly wireId?: WireId;
    readonly nodeId?: NodeId;
    readonly cycle?: readonly CustomComponentTypeId[];
    /** Root-level wire IDs belonging to the contended net (`MULTI_DRIVER_CONTENTION`). Omit when empty. */
    readonly conflictedWireIds?: readonly WireId[];
  }

  export type CompileResult =
    | {
        readonly ok: true;
        readonly netlist: FlattenedNetlist;
        readonly componentNodes: ReadonlyMap<ComponentId, Readonly<Record<string, NodeId>>>;
        readonly wireNodes: ReadonlyMap<WireId, NodeId>;
        readonly junctionPoints: readonly JunctionPoint[];
        readonly ports: readonly ExtractedPort[];
        readonly primitiveCount: number;
      }
    | {
        readonly ok: false;
        readonly diagnostics: readonly CompilerDiagnostic[];
      };
  ```
- **Implementation Rules**:
  - Track `topLevelWireTokens` inside `compileScope` when `parentPathIds.length === 0`.
  - Populate `wireNodes` from `resolveNodeId(token)` and `junctionPoints = computeJunctionPoints(schematic.wires, wireNodes)`.
  - On `MULTI_DRIVER_CONTENTION`, lazily map `wiresByNode` and include `conflictedWireIds` **only** when non-empty (preserving `exactOptionalPropertyTypes: true` in `web/tsconfig.json`).
  - `WorkspaceLogic` caches `lastValidWireNodes` and `lastValidJunctionPoints` alongside `lastValidComponentNodes` (resetting on `resetSessionForLoadedProject`).

### 1.4 `Snap: 1u` vs. `Snap: OFF` under Safe-Integer `GridX` / `GridY` (`ids.ts`)
- **Ambiguity**: `asGridX`/`asGridY` (`web/src/core/ids.ts:61-74`) and `MoveComponentsCommand` (`commands.ts:90-92`) require safe integers, while `SchematicViewport.svelte:202-209` exposes a `Snap: 1u / OFF` toggle.
- **Decision**: `SchematicDocument` coordinates remain strict safe integers (`1u` lattice). `preferences.snapToGrid` governs **interactive drag/placement preview quantization**:
  - `Snap: 1u` (`true`, default): ghost placement and live component drag previews quantize to `Math.round(world / UNIT_PX)` on every `pointermove`.
  - `Snap: OFF` (`false`): ghost placement and dragged component containers track continuous sub-pixel cursor positions at 60fps during `pointermove` (with a faint `1u` landing outline) and quantize via `Math.round` to integer `GridX`/`GridY` on commit/drop.
  - `Wire (W)` endpoints, `◆` waypoints, and committed rubber-band doglegs always align to integer `1u` grid lines (`REQ-EDIT-004`).

### 1.5 Zoom Step Granularity, Ephemeral Pan & `Fit` Padding / Empty Canvas Rules
- **Ambiguity**: Toolbar `-`/`+` steps by `25%`, mouse wheel requires smooth cursor-centered zoom, `UIPreferences` omits pan coordinates, and `Fit` lacked explicit padding and empty-canvas framing rules.
- **Decision**:
  - **Toolbar `+` / `-` & `Cmd/Ctrl + +/-`**: Retain discrete `±25%` steps centered on the viewport center (`[25, 400]` clamp).
  - **Mouse Wheel / Trackpad**: Smooth cursor-centered multiplicative zoom (`factor = Math.exp(-clampedDeltaY * 0.0015)` or `1.1`/`1/1.1` for discrete wheel steps, with `±1%` minimum delta guard when `deltaY !== 0`), keeping the world point under `(localX, localY)` stationary and syncing `workspace.setZoomPercent(nextPct)`.
  - **Persistence Boundary**: `CameraState = { readonly panX: number; readonly panY: number; readonly zoom: number }`. `panX` and `panY` are ephemeral session state in `web/src/renderer/` (not persisted in `UIPreferences`); `zoomPercent` remains persisted.
  - **`Fit` Camera (`camera.ts:computeFitCamera`)**:
    - **Non-empty schematic**: Compute union AABB of all rotated component boxes (`+16px` label/halo margin) and wire endpoints, fit inside viewport with HUD-clearing padding **`{ top: 68, right: 48, bottom: 68, left: 48 }`**, clamp auto-fit zoom to **`[0.25, 1.50]`**, and center the bounds inside the padded rect.
    - **Empty schematic**: Set **`zoom = 1.0`** (`100%`), **`panX = 48`**, **`panY = 72`** (places world origin `(0, 0)` cleanly below the top-left HUD pill so `(2, 2)` auto-placements appear clearly in the upper-left workspace).
  - **Exported Pure Math Signatures (`web/src/renderer/camera.ts`)**: `screenToWorld`, `worldToScreen`, `screenToGrid`, `zoomAtPoint`, `computeFitCamera`, `getViewportWorldBounds`, and `rectsIntersect`.

### 1.6 Wire Selection, Splitting, Collinear Normalization, Z-Dogleg Rubber-Banding & Duplicate Wire Closure
- **Ambiguity**: `commands.ts` had `AddWiresCommand` without intersection splitting or collinear merging, no rubber-banding planner, and `workspaceLogic.ts:1477-1495` omitted `wireIds` when calling `createDuplicateComponentsCommand`.
- **Decision**:
  - **Selection Semantics**: Clicking a wire selects that individual `WireSegment` (`WireId`, `selectWire(wireId, additive?)`); `Shift`/`Ctrl`/`Cmd+Click` toggles; marquee selection uses **Unified Intersecting** normalized world AABB semantics (selecting all overlapping components and intersecting wire segments).
  - **Manhattan Routing & Splitting (`web/src/core/routing.ts`, `REQ-EDIT-004`, `REQ-EDIT-005`)**:
    - Export `GridPoint`, `OrientationPreference = 'horizontal-first' | 'vertical-first'`, `JunctionPoint`, `buildManhattanPath`, `pointsToWireSegments`, `normalizeWireSegments`, `planWireSplitCommit`, and `computeJunctionPoints`.
    - Split segments when another segment endpoint or component pin lies strictly in their interior; **unbroken perpendicular crossovers never split or merge**.
    - Merge overlapping/abutting collinear segments into minimal runs, breaking at T-junctions / 4-way branches / pin attachments while preserving unchanged `WireId`s.
    - Compute `JunctionPoint`s by counting distinct orthogonal directional rays `{N, S, E, W}` at each deduplicated endpoint; emit where ray count `>= 3`.
    - Interactive `Wire (W)` snap radius is `0.45u` (`10.8px` world, min `10px` screen) prioritized Pin > Existing Wire Segment > Grid; bend waypoints render as `◆` (`half-diag = 5px`).
  - **Rubber-Banding (`web/src/core/rubberband.ts`, `REQ-EDIT-006`)**:
    - Export `computeRubberBandPlan(schematic, movedIds, dx, dy, customIcs, createWireId): RubberBandPlan`.
    - Split any wire containing a moved pin in its interior first. Translate wires wholly attached to moved pins rigidly (preserving `WireId`); stretch collinear single-ended segments in-place; convert perpendicular single-ended shifts into 3-segment orthogonal Z-doglegs (`midX = asGridX(Math.trunc((P'.x + Q.x) / 2))` or `midY` equivalent) to preserve pin exit stubs; run `normalizeWireSegments` against post-move pin/junction points.
  - **Atomic Commands & Duplicate Closure (`web/src/core/commands.ts`, `REQ-EDIT-003`, `REQ-EDIT-008`)**:
    - Add `CommitWireRouteCommand` and `MoveWithRubberBandCommand` snapshotting `previousWires` so `undo()`/`redo()` restore exact `ComponentId`s and `WireId`s.
    - Add `collectInternalWireIds(schematic, componentIds, explicitWireIds?, customIcs?)` collecting connected wire components touching `>= 1` selected pin and `0` unselected pins, and pass it from `WorkspaceLogic.duplicateSelected()` (which works whenever `selectedComponentIds.length > 0 || selectedWireIds.length > 0`) into `createDuplicateComponentsCommand`.

### 1.7 `port_input` / `port_output` Canvas Vector Visuals & Missing-Label Indicator
- **Ambiguity**: `04-component-catalog-sheet.md` omitted visual geometry for `port_input` and `port_output` (`REQ-NET-007`), which were exposed in `web/src/core/catalog.ts:208-233`.
- **Decision**: Render both inside `[0..48] x [0..48]` (`2 x 2u` at `1u = 24px`) using `#161b22` fill and `#b1bac4` `2px` stroke:
  - `port_input` (`out` at `(2u, 1u)`): flat-West pentagon `(4, 10) -> (30, 10) -> (40, 24) -> (30, 38) -> (4, 38)` with centered `"IN"` (`9px` bold mono) and `(40, 24) -> (48, 24)` pin stub.
  - `port_output` (`in` at `(0, 1u)`): West-notched chevron `(8, 10) -> (34, 10) -> (44, 24) -> (34, 38) -> (8, 38) -> (14, 24)` with centered `"OUT"` and `(0, 24) -> (14, 24)` pin stub.
  - **Empty-Label Warning**: When `comp.label.trim().length === 0`, tint the port body border `#f59e0b` (`0xf59e0b`) and render an amber pill (`"! Needs label"`, `#fcd34d` text on `0xd97706` `alpha: 0.22` with `#f59e0b` `1px` border, `rx=3`) at the upright `0°` label anchor.

### 1.8 Zero-Allocation Optimistic Signal Reads & Dark Hardware CAD Renderer Theme
- **Ambiguity**: `workspace.getComponentPinStates(id)` allocates a fresh object per call, and `web/src/renderer/theme.ts` needed locked hex/alpha tokens + LOD + contention overlay rules synchronized with `tokens.css` and `docs/wireframes/05-renderer-theme-and-canvas-spec.md`.
- **Decision**:
  - **Zero-Allocation 60fps Signal Reads (`workspaceLogic.ts`, `workspace.svelte.ts`)**: Expose `lastValidWireNodes`, `lastValidJunctionPoints`, `getPendingSwitchLevel(componentId): LogicLevel | undefined`, and `isButtonHeld(componentId): boolean`. Every frame, `SchematicScene` reads `workspace.nodeStates` and `workspace.telemetry.activeNodeCount` fresh (safe across SAB 2x reallocations) and resolves optimistic `io_switch` / `io_button` states with zero heap allocations.
  - **Dark Hardware CAD Theme (`web/src/renderer/theme.ts`, synced 1:1 with `tokens.css` & Wireframe `05`)**:
    - Backdrop `0x0d1117`; minor `1u` grid dots `0x30363d` (`alpha 0.75`); major `5u` lines `0x21262d` (`alpha 0.85`); body fill `0x161b22`; recess well `0x21262d`; primary symbol outline `0xb1bac4`; LED bezel `0x484f58`; signal Low `0x6e7681`; signal High `0x3b82f6`; wire hover / selected core `0x93c5fd` (with `0x3b82f6` `alpha 0.38` `7px` glow); marquee `0x2563eb` (`alpha 0.14`) / `0x3b82f6` (`alpha 0.95`); contention `0xf85149` dashed `6/3` + `0xdc2626` (`alpha 0.20`) glow; empty-port warning `0xf59e0b` / `0xd97706` / `0xfcd34d`; labels `0xe6edf3` / `0x93c5fd` / `0x8b949e`; `LED_COLOR_TOKENS` + `add` halo (`alpha 0.65` lit); `white: 0xffffff` for tintable cached silhouettes.
  - **Multi-Driver Contention Canvas Overlay**: Highlight `diag.conflictedWireIds`, `r=5px` `#f85149` junctions, ringed conflicting driver pins (`r=3.5px` `#dc2626` / `r=7px` `#f85149`), and a centroid `! N Drivers on Net #M` canvas pill (hidden `< 50%` zoom) alongside the top Svelte error banner.
  - **4-Tier Zoom LOD (`25%–400%`)**:
    - `>= 75%`: full `1u` dots (`alpha 0.75`), `5u` lines, all labels & micro-text, full pins/wires/handles.
    - `51%–74%`: `1u` dots fade (`alpha 0.35`); `5u` lines and all labels/details visible.
    - `35%–50%`: `1u` dots hidden (`<= 50%`); micro-labels (`< 50%`: DIP pin names, `Nt`, `IN`/`OUT`, contention pill) hidden; pin dots hidden `< 45%` unless hovered/snapping; wire screen width clamped `>= 1.25px`.
    - `25%–34%`: primary `label` hidden (`< 35%`) except on selected/errored components; wire screen width `>= 1.25px`; selection handles `>= 5px` screen.

### 1.9 Single-`rAF` Loop Coordination & Race-Safe PixiJS v8 GPU Disposal
- **Ambiguity**: Running PixiJS's default `app.ticker` alongside `workspaceLogic.ts`'s `rafScheduler` would cause double-`rAF` scheduling, stale `nodeStates` frames, and break deterministic `MockRafScheduler` tests; async `app.init()` also risks leaking WebGL contexts if unmounted before resolving.
- **Decision**:
  - Initialize PixiJS `Application` with `autoStart: false` (`preference: 'webgl'`).
  - Add `registerFrameHook(callback: () => void): () => void` to `WorkspaceLogic` and `WorkspaceStore`, invoked at the end of `pollTelemetryNow()` inside `scheduleNextFrame`. `<PixiCanvas>` registers `renderer.renderLiveFrame(...)` + `app.render()`, ensuring strict `SAB -> nodeStates -> PixiJS render` ordering on a single `rAF`.
  - Track `lifecycle: 'idle' | 'initializing' | 'ready' | 'destroyed'` in `PixiSchematicRenderer`; if `destroy()` runs while `await app.init(...)` is pending, tear down `app.destroy(true, { children: true, texture: true })` immediately upon resolution.
  - On incremental scene diffs, call `.destroy({ children: true })` on removed per-instance objects while retaining shared `GraphicsContext`/textures in `assets.ts` until `renderer.destroy()`. Detach all `window`/`canvas` listeners and call `workspace.releaseAllButtons()` on `destroy()` / `blur` / `pointerupoutside` / `pointercancel`.

---

## 2. Architectural & UI Choices

### 2.1 Inspector Mode A2 (Read-Only Subcircuit Peek) & Mode A3 (`Snap Group to Grid` Retirement)
- **Decision**:
  - **Mode A2 (`custom_*` in `PropertyInspector.svelte:375-388`)**: Replace the deferred `Open Source Project` placeholder with an in-place, zero-modal **Read-Only Subcircuit Peek** (`Inspect Internal Circuit` button). `WorkspaceLogic` maintains `peekIcStack: readonly CustomComponentTypeId[]` and `activePeekIc: SubcircuitDefinition | null`, plus `enterIcPeek`, `exitIcPeek`, and `exitAllIcPeek`. While peeking, `<PixiCanvas>` renders `activePeekIc.schematic` read-only with pan/zoom/`Fit` enabled and editing disabled, and `SchematicViewport.svelte` shows a `Viewing Subcircuit: <Name> (Read-Only) [← Back]` banner (`Esc` pops).
  - **Mode A3 (`Snap Group to Grid`)**: Formally retired. Because `ids.ts:61-74` guarantees all `PlacedComponent.x`/`y` are already integers on the `1u` lattice, batch snapping is a mathematical no-op; Mode A3 retains `Rotate Selection +90° (R)`, `Copy / Duplicate (⌘D)`, and `Delete Selected N Items (⌫)`.

### 2.2 Headless Core vs. Pure Renderer Math vs. Thin Svelte `<PixiCanvas>` Adapter
- **Decision**: Enforce strict `ARCH-004`, `ARCH-005`, and `STYLE-TS-003` module boundaries:
  - `web/src/core/` (`routing.ts`, `rubberband.ts`, `compiler.ts`, `commands.ts`) remains 100% pure TypeScript with zero DOM, PixiJS, Worker, or Svelte imports.
  - `web/src/renderer/` splits pure Node-testable geometry/theme math (`theme.ts`, `camera.ts`, `hitTest.ts`) from PixiJS v8 WebGL2 GPU orchestration (`assets.ts`, `SchematicScene.ts`, `interaction.ts`, `PixiSchematicRenderer.ts`).
  - `web/src/ui/components/PixiCanvas.svelte` acts as a thin Svelte 5 mount swapping out `<CanvasPlaceholderList>` at `SchematicViewport.svelte:187-190`.

---

## 3. Deferred Scope & Phase Boundaries

- **`REQ-REND-004` (Peripheral VRAM Texture Streaming)**: Remains `Future / Ext` with `U32_ACTIVE_VRAM_COUNT = 0` (`IPC-004`) until peripheral display components are added to `COMPONENTS.md`.
- **Phase 4 Rust/Wasm Simulation (`crates/sim-core/`, `crates/sim-wasm/`)**: Remains untouched during Phase 3; `MockSimEngine` continues executing simulation ticks behind `SimulationClient`.

---

## 4. Verification Scope & Residual Caveats

- **Node Vitest Execution (`web/vite.config.ts`)**: Vitest remains configured with `environment: 'node'` and zero `jsdom` or `playwright` dependencies so `./scripts/check.sh` runs within `NODE_OPTIONS=--max-old-space-size=256`. All Phase 3 headless routing/rubber-banding/compiler/command logic, pure renderer camera/hit-test/theme math, scene-diff/signal-tint logic (with mock display objects), and `WorkspaceLogic` E2E Tiers 1–5 are verified deterministically in Node.
- **Build & COOP/COEP Header Gate**: `cd web && npm run build` plus dev/static preview verification of `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` (`ARCH-006`).
- **Residual Caveat (Live Browser WebGL2)**: Neither `playwright` nor a Chromium binary (`chromium-browser` / `google-chrome-stable`) is installed in this environment; live WebGL2 canvas rendering and browser pointer-event execution remain a manual smoke check / deferred browser E2E caveat unless Chromium is provisioned in M4.
