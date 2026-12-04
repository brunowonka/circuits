# 13 — Corner-Anchored Pinned Interactive IO Components (`REQ-REND-006`)

**Covered Requirements**: `REQ-REND-006`, `REQ-REND-005`, `REQ-EDIT-007`, `REQ-COMP-004`, `REQ-STOR-002`, `REQ-STOR-003`, `REQ-STOR-008`, `ARCH-003`, `ARCH-005`, `IPC-006`, `COMP-007`, `COMP-008`, `COMP-009`, `COMP-010`, `COMP-018`, `COMP-019`, `COMP-020`, `COMP-021`, `COMP-034`, `COMP-036`, `COMP-046`, `COMP-047`

## 1. Wireframe Artboard (`1280 x 960`)

![13 — Corner-Anchored Pinned Interactive IO Components Low-Fi Wireframe](./assets/13-zoom-pinned-io-components.svg)

> **10th Eligible Type Addendum (`COMP-046` `io_ascii_input`)**: The artboard above shows the initial `9` eligible `io_*` cards; `io_ascii_input` (`COMP-046`, `96 × 148px` Corner HUD card) extends `PINNABLE_IO_TYPE_IDS` from `9` to **`10`** (`io_const_1` `COMP-047` is excluded). See [15-cpu-components-library-and-tunnels.md](./15-cpu-components-library-and-tunnels.md) for the `io_ascii_input` HUD card and armed capture wireframe.

---

## 2. Numbered Callout Specification

| Callout | Panel / Element | Visual, Interaction & Data Contract | Requirement IDs |
| :---: | :--- | :--- | :--- |
| **1** | **Property Inspector Toggle, Global `Pinned` Pill & 10-Type Eligibility** | Single-select `PropertyInspector` (`COMPONENT PARAMETERS` top subsection **`PINNED HUD DISPLAY`**) renders checkbox **`Pin to corner HUD`** only when `isPinnableIoType(typeId)` is `true` (disabled in read-only `activePeekIc`, undoable via `UpdateComponentPropsCommand`). Helper copy clarifies the card docks at `100%` scale in the top-right HUD tray across all zoom and pan views (appending a reminder when global `Pinned` is OFF). Adjacent to `.tool-pill` inside `.hud-top-left`, `.pinned-pill` (**`Pinned: ON`** / **`Pinned: OFF`**, shortcut **`P`**, `disabled={workspace.activePeekIc !== null}`) toggles `UIPreferences.pinnedEnabled` (`REQ-STOR-002`, default `true`) **non-destructively** without mutating component `params.pinned`, `isDirty`, or the Undo stack. Eligible set (**10** `io_*` primitives): `io_button`, `io_switch`, `io_input_8`, **`io_ascii_input`**, `io_led`, `io_7seg`, `io_color_led`, `io_scope_8`, `io_ascii_display`, `io_dot_matrix_16`. **`io_clock` (`COMP-009`), `io_const_1` (`COMP-047`), and all non-IO / annotation / tunnel / custom IC types are excluded**. | `REQ-REND-006`, `REQ-STOR-002`, `REQ-STOR-003`, `ARCH-003`, `COMP-009`, `COMP-046`, `COMP-047` |
| **2** | **10-Component Corner HUD Cards (`100%` Upright `0°`, All Zooms `1%–400%`)** | Whenever `pinnedEnabled === true` and `params.pinned === true`, each eligible IO component renders a synced **PiP mirror card** (`PinnedHudCardEntry`) in the screen-space tray at **`100%` scale, upright `0°`**, across **all zoom levels (`1%–400%`)** using exact `PINNED_DISPLAY_SPECS` `cardW × cardH` dimensions. Each card uses pre-allocated Dark-CAD chrome (`ARCH-005` zero per-frame allocations): elevation skirt `0x010409` (`alpha 0.65`), backdrop `0x1c2128` (`alpha 0.96`), floating border `0x93c5fd` (`alpha 0.55` idle, `0.95` + `0x3b82f6` `0.10` fill hovered; dashed `#3b82f6` when selected; active `#3b82f6` focus ring when `io_ascii_input` is armed), and optional tray dock `0x161b22` (`alpha 0.88`, `1px` `0x30363d`, `rx = 10`, `8px` pad). If `comp.label.trim()` is non-empty, `PINNED_HUD_LABEL_RESERVE_PX = 16` px is reserved **below** the card for a compact `10px` mono centered pill tag (`0px` extra when unlabeled). All pin stubs, pin dots, pin-side micro-labels, and schematic wires are omitted inside HUD cards. | `REQ-REND-006`, `ARCH-005`, `COMP-007`–`021`, `COMP-034`, `COMP-036`, `COMP-046` |
| **3** | **Scene Layering (`stage[2]: pinnedHudLayer`), Safe Layout, Culling Bypass & Screen-First Hit-Testing** | `pinnedHudLayer` sits as the **3rd child of `stage`** (`[gridLayer, worldContainer, pinnedHudLayer]`) in screen pixels (`scale = 1`, `position = (0, 0)`), keeping `worldContainer.children.length === 6` and `overlayLayer.children.length === 4`. World schematic components stay **in-place** in `componentLayer`/`labelLayer` with wires, pins, rotation, and world labels intact; `io_dot_matrix_16` shares one `BufferImageSource` + `Texture` (`dotMatrixTexture`) between world and HUD `Sprite`s (`ARCH-005`). `computePinnedHudLayout` anchors top-right (`marginRight = 16`, `marginBottom = 64` clearing `.hud-bottom-right`, `marginLeft = 16`, `marginTop = hudTopInset ?? 16` where `hudTopInset` dynamically drops to `60px` to clear `.hud-top-left` on narrower viewports or `errorBannerBottom + 8px` below `.error-banner`, `gap = 10`), packs top-to-bottom wrapping columns **leftward**, and applies uniform `hudScale = max(0.35, min(1, availW / totalW, availH / maxColH))` only on extreme tiny viewports. `updateLiveSignals()` skips a component only when `!worldVisible && !hudVisible` (`REQ-REND-005`). `hitTestPinnedHudPoint` runs **first**: inner actuators (`io_button`, `io_switch`, `io_input_8` `▲`/`▼`, `io_ascii_input` `ascii-capture`, `IPC-006`) poke or toggle keyboard capture directly across `select`/`wire` modes; card body single-click selects (`Shift`/`Ctrl+Click` multi-selects) with zero world drag; double-click (`detail >= 2`) pans camera to center world `(worldCx, worldCy)`. Hidden/disabled when `activePeekIc !== null`. | `REQ-REND-006`, `REQ-REND-005`, `REQ-EDIT-007`, `IPC-006`, `COMP-046` |
| **4** | **`dot-matrix-switch-scanner` (`SAMPLE-06`) Display-Only Corner PiP Workflow** | In `web/public/samples/dot-matrix-switch-scanner.json`, **only `io_dot_matrix_16` (`id: 366`, `"Dot Matrix"`)** ships with `params.pinned = true`; all **`256 × io_switch`** (`id: 2..257`) have `params.pinned` omitted (`false`). Users zoom and pan freely onto the `16×16` switch bank (`~50%–75%` zoom) with zero card clumping while the `278×286` (`+16px` `"Dot Matrix"` pill) matrix card stays docked at `100%` in the top-right Corner HUD (`hudTopInset = 60px` at `1280×800`), updating live even when the world matrix at `(374, 54)` is panned off-screen. Pressing `P` toggles the corner HUD off/on non-destructively; double-clicking the matrix card pans straight back to `(374, 54)`. | `REQ-REND-006`, `REQ-STOR-008`, `REQ-EDIT-007`, `COMP-008`, `COMP-036` |

---

## 3. Eligible vs. Excluded IO Component Matrix

| `typeId` (`COMP-*`) | Pinned Eligible | Main Display Content Kept | Omitted Pin/Wire Elements | `PINNED_DISPLAY_SPECS` (`w × h`) | Interactive Actuator & Card Behavior (`1%–400%` when `Pinned: ON`) |
| :--- | :---: | :--- | :--- | :---: | :--- |
| `io_button` (`COMP-007`) | **Yes** | `38×38px` housing + circular plunger | `stubIoOut`, pin dot, schematic wires | **`46 × 46px`** *(+`16px` below if labeled)* | Circular plunger (`r = 13.5px`) pokes (`IPC-006`); frame click selects / dblclick pans |
| `io_switch` (`COMP-008`) | **Yes** | `38×38px` housing + rounded rocker & thumb | `stubIoOut`, pin dot, schematic wires | **`46 × 46px`** *(+`16px` below if labeled)* | Rounded rocker (`32×20px, rx=10`) pokes (`IPC-006`); frame click selects / dblclick pans |
| `io_input_8` (`COMP-018`) | **Yes** | `▲` button + OLED readout (`radix` + value) + `▼` button | `o0..o7` right strip, stubs, dots, wires | **`96 × 200px`** *(+`16px` below if labeled)* | `▲` inc & `▼` dec zones (`76×46px` each) poke; body click selects / dblclick pans |
| `io_ascii_input` (`COMP-046`) | **Yes** | `[KEYCAP]` glyph + char + `0xNN` hex + `TYPE`/`ARMED` ring | `out0..out7` right strip, stubs, dots, wires | **`96 × 148px`** *(+`16px` below if labeled)* | Keycap `ascii-capture` zone (`localX ∈ [14 - 52, 90 - 52], localY ∈ [42 - 108, 148 - 108]`) toggles keyboard capture (`IPC-006`); frame click selects / dblclick pans |
| `io_led` (`COMP-010`) | **Yes** | `38×38px` bezel + lens + specular + additive halo | `stubLedIn`, pin dot, schematic wires | **`46 × 46px`** *(+`16px` below if labeled)* | Single-click selects (`Shift/Ctrl` multi-select); double-click pans to world `(cx, cy)` |
| `io_7seg` (`COMP-019`) | **Yes** | `80×188px` inner bezel + 8 segments & halos | `a..g,dp` left strip, stubs, dots, wires | **`92 × 200px`** *(+`16px` below if labeled)* | Single-click selects (`Shift/Ctrl` multi-select); double-click pans to world `(cx, cy)` |
| `io_color_led` (`COMP-020`) | **Yes** | `56×56px` circular RGB332 bezel + lens + halo | Tall `208px` IC box, `b0..r2`, `RGB332`, stubs | **`68 × 68px`** *(+`16px` below if labeled)* | Single-click selects (`Shift/Ctrl` multi-select); double-click pans to world `(cx, cy)` |
| `io_scope_8` (`COMP-021`) | **Yes** | `80×184px` OLED well + `SCOPE`/radix + value + 8 bit pips | `i0..i7` left strip, stubs, dots, wires | **`92 × 196px`** *(+`16px` below if labeled)* | Single-click selects (`Shift/Ctrl` multi-select); double-click pans to world `(cx, cy)` |
| `io_ascii_display` (`COMP-034`) | **Yes** | `290×96px` header (`ASCII DISPLAY`, `25x1`) + `270×54` OLED | `180px` pin column, `d0..d7/CLK/RST`, `clkChevron` | **`302 × 108px`** *(+`16px` below if labeled)* | Single-click selects (`Shift/Ctrl` multi-select); double-click pans to world `(cx, cy)` |
| `io_dot_matrix_16` (`COMP-036`) | **Yes** | `266×274px` header (`16x16 MATRIX`, `NEAREST`) + `224×224` VRAM | `a0..a7/VAL/CLK/RST`, `clkChevron`, stubs, wires | **`278 × 286px`** *(+`16px` below if labeled)* | Shared `dotMatrixTexture`; click selects; double-click pans to world `(cx, cy)` |
| `io_clock` (`COMP-009`) | **No** | — *(Excluded: non-interactive passive oscillator)* | Always renders solely in world space | — | Toggle hidden in Inspector; `params.pinned` rejected |
| `io_const_1` (`COMP-047`) | **No** | — *(Excluded: non-interactive constant `1` rail)* | Always renders solely in world space | — | Toggle hidden in Inspector; `params.pinned` rejected |

---

## 4. Corner Pinned HUD Lifecycle & Hit-Test Pipeline

```mermaid
flowchart LR
    PinCheck{"pinnedEnabled === true<br/>AND activePeekIc === null<br/>AND comp.params.pinned === true?"}
    PinCheck -- "No" --> WorldOnly["World Space Only: componentLayer + labelLayer<br/>(Scale = camera.zoom; HUD card hidden)"]
    PinCheck -- "Yes (All Zooms 1%-400%)" --> DualView["World Part Stays In-Place (wires/pins intact)<br/>+ Screen-Space PiP Card in stage[2] pinnedHudLayer"]
    DualView --> Layout["computePinnedHudLayout: Top-Right<br/>(marginR=16, marginB=64, marginT=hudTopInset, gap=10)<br/>Column-wrap left; +16px label pill below; hudScale >= 0.35"]
    Layout --> Cull{"!worldVisible AND<br/>!hudVisible?"}
    Cull -- "True" --> Skip["Skip updateLiveSignals (off-screen)"]
    Cull -- "False" --> Render["Sync live signals + shared dotMatrixTexture<br/>to HUD card at 100% scale"]
    Render --> HitTest["hitTestPinnedHudPoint (1st before world):<br/>actuator poke (IPC-006) | click select | dblclick pan"]
```
