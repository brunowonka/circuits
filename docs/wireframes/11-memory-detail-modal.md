# 11 — Memory Detail View Modal (`MemoryDetailModal.svelte`)

**Covered Requirements**: `REQ-UI-006` *(proposed)*, `REQ-UI-003`, `REQ-STOR-003`, `REQ-SIM-010`, `REQ-SIM-011`, `IPC-005`, `COMP-035`

## 1. Wireframe Artboard (`1280 x 960`)

![11 — Memory Detail View Modal Low-Fi Wireframe](./assets/11-memory-detail-modal.svg)

---

## 2. Modal Inventory Reconciliation & Sizing Budget

Reconciles [decision-log/001 §1.7](../../decision-log/001-svelte-ui-shell.md#17-exact-3-wireframed-modals-only-no-standalone-settings-or-truth-table-modals) by adding **Modal D (`MemoryDetailModal.svelte`, `activeModal = 'memory-detail'`)** alongside Modals `03A` (`ProjectManagerModal`), `03B` (`PackageIcModal`), and `03C` (`QuotaExceededModal`).

| Region | Selector / Role | Dimensions & Layout | Overflow & Virtualization Behavior |
| :--- | :--- | :--- | :--- |
| **Modal Shell** | `.modal-dialog` (`role="dialog"`, `aria-modal="true"`) | `width: min(1040px, calc(100vw - 32px))`, `max-height: calc(100vh - 48px)` | Centered backdrop; `display: flex; flex-direction: column`; `overflow: hidden`. |
| **Header** | `.modal-header` | `100% width x ~60px height` | Displays component `#ID` / `label`, `RAM`/`ROM` badge, `BE`/`LE` word-order toggle, and `.close-btn`. |
| **Toolbar** | `.memory-toolbar` | `100% width x ~44px height` | Houses `Jump to Address` (`0x0000`–`0xFFFF`), live `Tick` / `ADDR` / `Refresh Live` pill, and `Save edits to Initial Image` toggle. |
| **Virtualized Hex/ASCII Table** | `.memory-table-viewport` | `flex: 1`, `min-height: 280px`, `rowHeight = 36px` | Renders **4 × 32-bit words (`16` bytes) per row** across **`4,096` virtual rows** (`16,384` words = `64 KiB`, `0x0000`–`0xFFF0`). Only visible rows + 4-row overscan (`~20` rows) mount in DOM; zero horizontal scroll. |
| **Action Footer** | `.modal-footer` | `100% width x ~52px height` | Shows word/byte counts + dirty counter on left; `Clear Memory...`, `Restore Initial`, and `Close` on right. |

---

## 3. Numbered Callout Specification

| Callout | UI Element / State | Behavior & Data Contract | Requirement IDs |
| :---: | :--- | :--- | :--- |
| **1** | **Modal D Header & Trigger Paths** | Opened via **Property Inspector** (`Inspect / Edit Memory...` button on `mem_rw_64k`) or **double-clicking** a `mem_rw_64k` body on the canvas in Select mode (`V`). Displays `#ID`, `label`, capacity (`65,536 bytes / 16,384 x 32-bit words`), and `RAM (R/W)` vs `ROM (Read-Only)` badge. | `COMP-035`, `REQ-UI-006` |
| **2** | **32-Bit Word Order Toggle (`Byte-Order BE` \| `LE`)** | Defaults to **`Byte-Order (BE)`** (`[b0, b1, b2, b3]` formatted left-to-right as `B0 B1 B2 B3`) so 32-bit hex words align left-to-right with the 16-byte `ASCII` column. Optional **`Little-Endian (LE)`** mode reverses each 4-byte group (`B3 B2 B1 B0`) for 32-bit numeric inspection while `ASCII` always remains sequential (`b0..b15`). | `COMP-035`, `REQ-UI-006` |
| **3** | **Jump-to-Address (`0x0000`–`0xFFFF`)** | Accepts hex (`0x0010`, `0010`) or decimal (`0..65535`). Submitting (`Go` or `Enter`) validates `0 <= addr <= 65535`, scrolls the virtualizer to center row `addr & 0xFFF0`, and focuses/highlights the target word/byte. Invalid values display an inline `role="alert"` banner without closing. | `REQ-UI-006` |
| **4** | **Live Telemetry Pill & On-Demand `Refresh Live`** | Displays active simulation `Tick`, live decoded wire address (`a0..a15` as `0xXXXX`), and `Running/Paused` status. Clicking **`Refresh Live`** (or opening the modal) issues `ReadMemory(componentId, 0, 65536)` -> `MemoryData` (`IPC_PROTOCOL.md §4.1`). Zero per-frame `postMessage` polling occurs when closed or idle. | `COMP-035`, `IPC-005` |
| **5** | **`Save edits to Initial Image` Toggle** | Default **`checked` (`true`)**. When enabled, every committed edit/clear dispatches **both** `WriteMemory` RPC (updating live Worker RAM immediately) **and** an undoable `UpdateComponentPropsCommand` updating `params.initialChunks` (so edits survive `Reset` and `.json` Save/Export). When unchecked, edits go only to live Worker RAM (`WriteMemory`) and revert on `Reset`. | `COMP-035`, `REQ-STOR-003`, `REQ-SIM-010` |
| **6** | **Virtualized 32-Bit Hybrid Hex / ASCII Table** | Columns: `BASE ADDR` (`0x0000`..`0xFFF0`) \| `WORD +0` \| `WORD +4` \| `WORD +8` \| `WORD +C` \| `ASCII (16 BYTES)`. Non-zero or modified bytes render with subtle amber highlight; the row matching the live `a0..a15` wire address displays a `▶` blue row indicator. Non-printable bytes (`< 0x20` or `>= 0x7F`) render `.` in the ASCII column. | `COMP-035`, `REQ-UI-006` |
| **7** | **Direct Inline 32-Bit Hex Word Editing** | Clicking (or pressing `Enter`/`Space` on) any 32-bit word cell opens an inline hex `<input>` (`1..8` hex digits, optional `0x`, left-padded to 8 digits on commit; respects active `BE`/`LE` byte order). `Enter` commits (`WriteMemory`) and advances to next word; `Tab` moves across cells; `Escape` cancels the inline edit without closing the modal. | `COMP-035`, `REQ-UI-006` |
| **8** | **Action Footer (`Clear Memory...`, `Restore Initial`, `Close`)** | • **`Clear Memory...`**: Prompts via inline 2-step confirmation (`Confirm Clear All` / `Cancel`) before zeroing all `65,536` bytes.<br/>• **`Restore Initial`**: Re-applies `params.initialChunks` (zero-filled elsewhere) to live Worker RAM via `WriteMemory` without mutating `initialChunks`.<br/>• **`Close`**: Closes Modal D and restores focus to the opener. | `COMP-035`, `REQ-SIM-010`, `REQ-UI-006` |
| **9** | **Read-Only (`ROM`) Protection & Unlock Gate** | When `params.readOnly === true`, the modal opens with inline editing, `Clear`, and `Restore` **locked** behind a warning banner (`ROM Protection Active — Cells Locked`) to prevent accidental ROM corruption. Clicking **`Unlock ROM Editing`** unlocks editing for programming ROM contents via `WriteMemory` (`IPC_PROTOCOL.md §4.2.9`). When `activePeekIc !== null` (Custom IC Peek), editing is strictly disabled with no unlock button. | `COMP-035`, `REQ-UI-006` |
| **10** | **Direct Inline ASCII Byte Editing & Validation States** | Clicking any of the `16` ASCII byte slots in a row activates single-byte ASCII input: typing any printable character (`0x20..0x7E`) commits `charCodeAt(0)` via `WriteMemory`, updates the corresponding 32-bit Hex word live, and **auto-advances `+1` byte** for rapid string entry (e.g., `"Hello World"`). `Backspace` steps `-1` byte; `ArrowLeft`/`ArrowRight` moves byte-by-byte. | `COMP-035`, `REQ-UI-006` |
| **11** | **Worker RPC & `modalFocus.ts` Keyboard Contract** | Uses `setupModalFocus()` (initial focus on `Jump to Address` input) and `trapModalTabKey()`. `Escape` precedence: (1) cancel active inline Hex/ASCII cell edit -> (2) dismiss `Clear Memory` confirmation banner -> (3) close modal and restore previous focus. | `REQ-UI-006`, `IPC-005` |

---

## 4. Modal Interaction & `Escape` State Machine

```mermaid
flowchart TD
    Trigger["Inspector 'Inspect / Edit Memory...'<br/>OR Canvas Double-Click on mem_rw_64k"] --> Open["Open Modal D &amp; Focus Jump Input<br/>Dispatch ReadMemory(0, 65536)"]
    Open --> Ready["Render 4,096 Virtual Rows<br/>(Check readOnly ROM lock &amp; activePeekIc)"]

    Ready -- "Click Hex Word Cell" --> EditHex["Inline 8-Hex-Digit Edit<br/>(Enter: WriteMemory + Next Word)"]
    Ready -- "Click ASCII Byte Slot" --> EditAscii["Inline 1-Byte ASCII Edit<br/>(Type char: WriteMemory + Auto +1 Byte)"]
    Ready -- "Click Clear Memory..." --> ConfirmClear["Show Inline 2-Step Clear Banner"]

    EditHex -- "Commit" --> SyncInit{"Save edits to<br/>Initial Image?"}
    EditAscii -- "Commit" --> SyncInit
    ConfirmClear -- "Confirm Clear All" --> SyncInit
    SyncInit -- "Yes" --> CommitBoth["WriteMemory RPC +<br/>UpdateComponentPropsCommand(initialChunks)"]
    SyncInit -- "No" --> CommitLive["WriteMemory RPC Only<br/>(Reverts on Reset)"]

    EditHex -- "Escape" --> Ready
    EditAscii -- "Escape" --> Ready
    ConfirmClear -- "Escape / Cancel" --> Ready
    Ready -- "Escape / Close" --> CloseModal["Close Modal D &amp; Restore Focus"]
```
