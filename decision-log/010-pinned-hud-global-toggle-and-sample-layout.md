# 010: Corner-Docked Pinned HUD, Global Pinning Toggle, Sample Pinning & ALU LED Layout

This decision log records the reconciled specification, architectural, UI/UX, PixiJS renderer, persistence, and curated-sample decisions for the **Phase 10 Follow-Up** (`ORIGINAL_REQUEST.md` Follow-Up `2026-11-28`): (1) replacing world-space `overlayLayer.pinnedLayer` reparenting with a top-right corner-anchored screen-space **Pinned HUD** (`pinnedHudLayer`) active across `1%–400%` zoom, (2) adding a non-destructive global **`Pinned: ON / OFF`** toolbar toggle (`P` shortcut, persisted in `UIPreferences.pinnedEnabled` with default `true`), (3) updating `SAMPLE-06` (`dot-matrix-switch-scanner.json`) so only `io_dot_matrix_16` (`id: 366`) is pinned by default, and (4) shifting the four status LEDs in `SAMPLE-07` (`simple-8-bit-alu.json`) to a `4u` vertical pitch (`y = 19, 23, 27, 31`) with descending zero-crossing channels `x = 30, 29, 28, 27`. It supersedes conflicting provisions in [009 §3.3](./009-storage-zoom-pinning-placement-and-alu-sample.md#33-overlaylayerpinnedlayer-rendering-floating-card-tokens-culling--hitboxes), [009 §3.4](./009-storage-zoom-pinning-placement-and-alu-sample.md#34-dot-matrix-switch-scannerjson-sample-06-pinning--t5-p7-14-zoom-rule), and [009 §5.1](./009-storage-zoom-pinning-placement-and-alu-sample.md#51-circuit-identity-wiring--visual-layout) without modifying historical log `009`.

- **Date**: `2026-11-28`
- **Phases Covered**: Phase 10 Follow-Up (`M1`–`M7`)
- **Supersedes / Reconciles**:
  - [009 §3.3](./009-storage-zoom-pinning-placement-and-alu-sample.md#33-overlaylayerpinnedlayer-rendering-floating-card-tokens-culling--hitboxes) (world-center `overlayLayer.pinnedLayer`, `zoom < 1.0`-only gating, reparenting out of `componentLayer`, expanded world-space pan culling, and reverse-painter world hitboxes)
  - [009 §3.4](./009-storage-zoom-pinning-placement-and-alu-sample.md#34-dot-matrix-switch-scannerjson-sample-06-pinning--t5-p7-14-zoom-rule) (default `pinned: true` on `256 × io_switch` in `dot-matrix-switch-scanner.json` and world-space switch shingling behavior)
  - [009 §5.1](./009-storage-zoom-pinning-placement-and-alu-sample.md#51-circuit-identity-wiring--visual-layout) (status LED coordinates `(32, 17/20/23/26)` and `3u` vertical pitch in `simple-8-bit-alu.json`)

---

## 1. Corner-Anchored Pinned HUD (`009 §3.3` Superseded; `REQ-REND-006`, `REQ-REND-005`, `REQ-EDIT-007`, `REQ-UI-003`, `ARCH-005`)

### 1.1 PiP Mirror/Proxy Model vs. World Reparenting
- **Ambiguity**: Reparenting `outerContainer`/`labelContainer` out of `componentLayer`/`labelLayer` into a corner HUD would strip pinned components and their wire connections off the schematic canvas, leaving dangling wire stubs whenever users view, wire, or edit the circuit.
- **Decision**: Adopt a **PiP Mirror/Proxy Model** (`PinnedHudCardEntry`) and **do not reparent** world schematic components:
  - Pinned components stay rendered normally in `componentLayer` / `labelLayer` with their wires, pins, rotation, and world labels intact.
  - Each pinned component (`isPinnableIoType(comp.typeId) && comp.params.pinned === true`) renders a synchronized `100%`-scale upright (`0°`) PiP card (`hudCard`) inside the screen-space corner HUD without wires, pin stubs, pin dots, or pin micro-labels.
  - Because world components remain at their true coordinates, `getEffectiveComponentWorldBounds` no longer inflates `Fit` (`f`) camera framing bounds.

### 1.2 PixiJS Scene Hierarchy (`pinnedHudLayer`)
- **Decision**: Add `pinnedHudLayer: Container` directly as the **3rd child of `this.stage`** (`[gridLayer, worldContainer, pinnedHudLayer]`) in screen pixels (`scale = 1`, `position = (0, 0)`), and remove the obsolete world-space `overlayLayer.pinnedLayer`:
  - `stage.children.length` becomes `3`.
  - `worldContainer.children.length` remains `6` (`[annotationBackLayer, wireLayer, junctionLayer, componentLayer, labelLayer, overlayLayer]`).
  - `overlayLayer.children.length` becomes `4` (`[contentionContainer, selectionOverlayGfx, selectionHandlesContainer, interactiveOverlayGfx]`).
- **Rationale**: Keeping `pinnedHudLayer` in pure screen pixels avoids `1 / zoom` floating-point cancellation jitter at `zoom = 0.01` (`1%`) and isolates screen-space UI chrome from `worldContainer`.

### 1.3 Zoom Behavior (`1%–400%`) & Property Inspector Copy (`REQ-UI-003`)
- **Decision**: The Corner Pinned HUD is active across **all zoom levels (`1%–400%`)** whenever `pinnedEnabled === true` and at least one pinnable component has `params.pinned === true`.
  - **Rationale**: In `dot-matrix-switch-scanner.json`, zooming to `50%–100%+` over the `16×16` switch bank pushes `io_dot_matrix_16` (`(374, 54)`) off-screen; keeping the HUD active across all zoom levels lets users toggle switches comfortably while watching the matrix scan live, and gives immediate visual feedback at default `100%` zoom.
- **Property Inspector Copy (`web/src/ui/components/PropertyInspector.svelte`)**:
  - Heading: **`PINNED HUD DISPLAY`**
  - Checkbox label: **`Pin to corner HUD`**
  - Description: Zoom-independent copy explaining that the main display docks at `100%` scale in the top-right corner HUD without wires (preserving the `9`-type `isPinnableIoType` gate and `activePeekIc !== null` disabled state).

### 1.4 Off-Screen Culling Exemption (`REQ-REND-005`) & Zero-Allocation Updates (`ARCH-005`)
- **Decision**:
  - `SchematicScene.buildComponentEntry()` pre-allocates `hudCard: PinnedHudCardEntry | null` once whenever `comp.params.pinned === true`, reusing shared `GraphicsContext`s from `RendererAssets`.
  - For `io_dot_matrix_16`, `SceneComponentEntry` retains single ownership of `dotMatrixSource` (`BufferImageSource`), `dotMatrixTexture` (`Texture`), `dotMatrixRgbaBuffer`, and `dotMatrixVramStaging`, while `hudCard` mounts a second `Sprite` sharing the exact same `dotMatrixTexture`. Calling `dotMatrixSource.update()` once updates both the world `Sprite` and HUD `Sprite` simultaneously with zero extra VRAM uploads.
  - **Culling Exemption in `updateLiveSignals()`**: Compute both `worldVisible` (against camera `viewBounds`) and `hudVisible = this.pinnedEnabled && c.hudCard !== null && c.hudCard.wrapper.visible`. Skip the component only when `!worldVisible && !hudVisible`:
    - Pin stub/dot `.tint` updates run only if `worldVisible`.
    - Signal computation and `dotMatrixSource.update()` run whenever `worldVisible || hudVisible`.
    - World display objects update when `worldVisible`; `c.hudCard` objects update in-place when `hudVisible` (dirty-checking `lastDisplayedText` / `lastDisplayedByte` on `io_ascii_display`, `io_input_8`, and `io_scope_8` so `.text` mutates only on change).
  - Toggling global `pinnedEnabled` ON/OFF only mutates `pinnedHudLayer.visible` and card positions—zero GPU geometry rebuilds or per-frame heap allocations.
  - `destroyComponentEntryResources()` and `SchematicScene.destroy()` detach `hudCard.wrapper` and destroy its wrapper children without double-destroying shared `RendererAssets` contexts or `entry.dotMatrixTexture`.

### 1.5 Corner Placement, Layout Engine & Interface Contracts (`computePinnedHudLayout`)
- **Decision**: Implement pure deterministic layout in `web/src/renderer/bounds.ts` (`computePinnedHudLayout`):
  - **Anchor & Margins**: Anchored **top-right** (`marginRight = 16`, `marginBottom = 64` clearing `.hud-bottom-right`, `marginLeft = 16`, `marginTop = hudTopInset ?? 16`, `gap = 10`).
  - **Dynamic `hudTopInset`**: `SchematicViewport.svelte` / `PixiCanvas.svelte` passes `hudTopInset` so the tray drops cleanly below `.hud-top-left` (at `60px`) when viewport width would cause overlap (e.g., `1280×800` with `io_dot_matrix_16`), or below `.error-banner` (`errorBannerBottom + 8px`) when shown; defaults to `16px` when omitted or on wide viewports.
  - **Column-Major Leftward Wrapping & Tiny-Viewport Fallback**: Iterates pinned components in deterministic `schematic.components` order, packing top-to-bottom within available height and wrapping to a new column to the **left** when adding the next card would exceed available height. If extreme tiny viewports overflow `availW` or `maxColH`, applies uniform `hudScale = max(0.35, min(1, availW / totalW, availH / maxColH))`.
  - **Label Reserve**: Reserves `PINNED_HUD_LABEL_RESERVE_PX = 16` px **below** any card with non-empty `comp.label.trim()` (compact `10px` mono centered pill tag), keeping `PINNED_DISPLAY_SPECS` `cardW × cardH` exact.
  - **Backdrop & Frame Tokens**: Renders an optional subtle tray backdrop behind active cards (`0x161b22` `alpha 0.88`, `1px` `0x30363d`, `rx = 10`, `8px` padding) and per-card floating frame (`0x1c2128`, `0x010409` skirt, `0x93c5fd` / `#3b82f6` border) inside `pinnedHudLayer`, keeping `PINNED_DISPLAY_SPECS` card rects exact for hit-testing.
  - **Interface Contracts**:
    - `SchematicRendererState`, `SceneSyncInput`, `InteractionContext`, and `HitTestOptions.hud` expose `readonly pinnedEnabled?: boolean` (default `true` when omitted) and `readonly hudTopInset?: number` (default `16` when omitted).
    - `computePinnedHudLayout(components, viewport, pinnedEnabled?, hudTopInset?)` and `hitTestPinnedHudPoint(screenX, screenY, schematic, viewport, pinnedEnabled?, selectedComponentIds?, hudTopInset?)` live in `web/src/renderer/bounds.ts` (and are re-exported from `hitTest.ts` and `index.ts`).

### 1.6 Hit-Testing, Interaction & `activePeekIc` (`REQ-EDIT-007`)
- **Decision**:
  - **Screen-Space Priority**: `hitTestCanvasPoint(..., { hud })` and `CanvasInteractionController` evaluate `hitTestPinnedHudPoint` **first**, before world-space resize handles, actuators, pins, component bodies, wires, annotations, marquee selection, or armed component placement.
  - **Inner Actuators (`io_button`, `io_switch`, `io_input_8` `▲`/`▼`)**: Poke the simulation (`IPC-006`) directly across `select` and `wire` modes, with full pointer-capture, `pointerupoutside`, `pointercancel`, `window.blur`, and mid-press `pinnedEnabled: false` release safety.
  - **Card Body Interactions**:
    - **Single-click**: Selects the component (`Shift`/`Ctrl`/`Cmd+Click` toggles multi-select) without dragging in world space or starting a marquee box.
    - **Double-click (`detail >= 2`)**: Emits `{ type: 'camera-changed', camera }` panning the viewport center onto the component's world center `(worldCx, worldCy)`.
  - **Wire & Armed Placement Guard**: When the pointer is over a HUD card in `wire` mode (not extending an active wire) or with an armed placement component, swallow the event so wires or placements cannot accidentally start behind the HUD.
  - **Custom IC Peek (`activePeekIc !== null`)**: `PixiCanvas.svelte` passes `pinnedEnabled: false` whenever `workspace.activePeekIc !== null` so the root-circuit HUD is hidden and disabled during read-only subcircuit inspection.

---

## 2. Global "Pinned" Toggle (`REQ-REND-006`, `REQ-STOR-002`)

### 2.1 `UIPreferences` Persistence
- **Decision**: Add `readonly pinnedEnabled: boolean` to `UIPreferences` (`web/src/storage/types.ts`) with default **`true`** in `DEFAULT_UI_PREFERENCES`, persisted in `localStorage` (`circuits:ui-preferences:v1`).
- **Backward Compatibility**: `parseUIPreferences()` (`web/src/storage/preferences.ts`) defaults missing or non-boolean `pinnedEnabled` values to `true`, and `PreferencesStore.update()` preserves `pinnedEnabled` when not explicitly patched.

### 2.2 Non-Destructive Toggle Action, `P` Shortcut & Toolbar Placement
- **Decision**:
  - **State Action (`workspaceLogic.ts` / `workspace.svelte.ts`)**: Add `togglePinnedEnabled()` calling `updatePreferences({ pinnedEnabled: !preferences.pinnedEnabled })`. Toggling **MUST NOT** mutate `comp.params.pinned`, set `isDirty`, or push an Undo command.
  - **Keyboard Shortcut**: Bind **`P`** (`lower === 'p' && !shift && !mod && !alt`) in `WorkspaceLogic.handleKeyDown`, guarded by `isTextInputTarget`, `activeModal !== 'none'`, and `peekIcStack.length === 0`.
  - **Toolbar Chrome (`SchematicViewport.svelte`)**: Render an adjacent `.pinned-pill` next to `.tool-pill` inside `.hud-top-left` displaying `Pinned: ON` / `Pinned: OFF`, `aria-pressed={workspace.preferences.pinnedEnabled}`, `disabled={workspace.activePeekIc !== null}`, and tooltip referencing `(P)`.

---

## 3. `SAMPLE-06` (`dot-matrix-switch-scanner.json`) Display-Only Pinning (`009 §3.4` Superseded; `REQ-REND-006`, `REQ-STOR-008`)

- **Ambiguity**: Pinning all `256 × io_switch` components alongside `io_dot_matrix_16` caused world-space clumping (`009 §3.4`) and defeated the PiP monitoring workflow.
- **Decision**:
  - Remove `"pinned": true` from all `256 × io_switch` components (`id: 2..257`) in `web/public/samples/dot-matrix-switch-scanner.json`, restoring `"params": { "defaultState": 0 }`.
  - Keep `"pinned": true` **solely** on `io_dot_matrix_16` (`id: 366`, `"Dot Matrix"`, `"params": { "color": "red", "pinned": true }`).
  - Update `docs/samples/dot-matrix-switch-scanner.md` and sample E2E assertions (`T5-P7-14`, `T2-P9-04`, `P10-R3-04`) to verify `switches.every(sw => sw.params.pinned === undefined)`, `dotMatrix.params.pinned === true`, unobstructed world-space `io_switch` actuator hits at `>= 35%` zoom, and corner-HUD `io_dot_matrix_16` rendering across `1%–400%` zoom (including `Fit`).

---

## 4. `SAMPLE-07` (`simple-8-bit-alu.json`) Non-Overlapping Status LED Layout (`009 §5.1` Superseded; `REQ-STOR-009`)

- **Ambiguity**: At `3u` pitch (`y = 17, 20, 23, 26`) in `simple-8-bit-alu.json`, `io_led` `"ZERO"` rendered its upward label (`labelMarginLedPx = 14px`) overlapping `io_scope_8` `"Result"` (`y = 8..17`), and `"CARRY"`, `"NEG"`, `"OVF"` crowded the LED bezels above them.
- **Decision**:
  - **Status LED Coordinates (`4u` Vertical Pitch at `x = 32`)**:
    - `id: 10` `"ZERO"` (`green`): `(32, 19)` (`in` pin `(32, 20)`, `>= 20px` clear below `Result`)
    - `id: 11` `"CARRY"` (`yellow`): `(32, 23)` (`in` pin `(32, 24)`)
    - `id: 12` `"NEG"` (`blue`): `(32, 27)` (`in` pin `(32, 28)`)
    - `id: 13` `"OVF"` (`red`): `(32, 31)` (`in` pin `(32, 32)`)
  - **Enclosure Box (`anno_box` `id: 3`, `"Output & Status Flags"`)**: Expand `height` from `25` to **`30`** (`(30, 5)`, `width: 10`, spanning `y: 5..35`, staying cleanly above `anno_box` `id: 1` bottom `y = 37`).
  - **Descending Zero-Crossing Channels (`w50..w61`, `x = 30, 29, 28, 27`)**: Clearing `anno_box id: 2` (`x = 26`):
    - `ZERO`: `(24, 18) -> (30, 18) -> (30, 20) -> (32, 20)`
    - `CARRY`: `(24, 19) -> (29, 19) -> (29, 24) -> (32, 24)`
    - `NEG`: `(24, 20) -> (28, 20) -> (28, 28) -> (32, 28)`
    - `OVF`: `(24, 21) -> (27, 21) -> (27, 32) -> (32, 32)`

---

## 5. Traceability, Wireframes & Verification Gates

- **Spec ID Parity (`audit-status.sh`)**: All four follow-up changes map onto existing IDs (`REQ-EDIT-007`, `REQ-REND-005`, `REQ-REND-006`, `REQ-UI-003`, `REQ-STOR-002`, `REQ-STOR-008`, `REQ-STOR-009`, `ARCH-005`, `COMP-007/008/010/018/019/020/021/034/036`, `STYLE-TEST-003`), preserving **`120`** tracked items with 100% parity.
- **Wireframes (`validate-wireframes.py`)**: Updates `01-workspace-shell.{md,svg}`, `05-renderer-theme-and-canvas-spec.{md,svg}`, `13-zoom-pinned-io-components.{md,svg}`, and `docs/wireframes/README.md`, preserving `49/49` core UI/COMP ID coverage and zero orphaned SVGs.
- **E2E File Cap**: Preserves the `<= 40` E2E file cap enforced in `tier1_features.test.ts` and `tier4_scenarios.test.ts` by updating existing test suites rather than adding new E2E files.
