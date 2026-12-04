# 09 — Sample Project Picker Tab & Curated Sample Loading States

**Covered Requirements**: `REQ-UI-005`, `REQ-STOR-005`, `REQ-STOR-006`, `REQ-STOR-009`, `REQ-STOR-010`, `REQ-UI-004`, `REQ-STOR-001`, `REQ-STOR-003`, `REQ-EDIT-009`

## 1. Wireframe Artboard (`1280 x 960`)

![09 — Sample Project Picker Tab & Loading States Low-Fi Wireframe](./assets/09-sample-project-picker.svg)

---

## 2. Regions & Sizing Budget

Extends **Modal A (`ProjectManagerModal.svelte`, `width: min(980px, 100%)`, `max-height: calc(100vh - 48px)`)** from [03-modals-and-persistence.md](./03-modals-and-persistence.md) with a WAI-ARIA tabbed switcher and a full-width sample catalog view:

| Region | Selector / Role | Dimensions & Grid | Overflow & Visibility Behavior |
| :--- | :--- | :--- | :--- |
| **Modal Header** | `.modal-header` | `100% width x ~64px height` | Displays `#pm-modal-title`, updated `.modal-subtitle`, and `.close-btn` (`aria-label="Close Project Manager"`). |
| **Tab Switcher Bar** | `.modal-tabs` (`role="tablist"`) | `100% width x ~40px height` | Positioned directly below `.modal-header` with `Saved Projects` (`id="pm-tab-saved"`, default active) and `Sample Projects` (`id="pm-tab-samples"`). |
| **Modal Body (`Saved Projects` active)** | `.modal-body` | `grid-template-columns: 264px 1fr` | Renders both `<aside class="modal-sidebar">` and `<section class="modal-main">` (see [03-modals-and-persistence.md](./03-modals-and-persistence.md)). |
| **Modal Body (`Sample Projects` active)** | `.modal-body.samples-active` | `grid-template-columns: 1fr` (`~948px` content width) | Hides `<aside class="modal-sidebar">` so sample cards (`title`, `id` slug, `description`, `Load` button) occupy the full modal width. |
| **Shared Alert Banners** | `.modal-main > .confirm-banner` | Full `.modal-main` width; stacks vertically | `pendingUnsavedAction` (warning) and `modalError` (danger) render above the active tabpanel so dirty prompts and errors stay visible across tab switches. |
| **Sample Cards List** | `.sample-list` / `.sample-card` | Vertical stack (`flex-direction: column`, `gap: 10px`) | Scrolls independently inside `.modal-main`; each card uses a 2-column layout (`1fr auto`) with title + monospace slug + description on the left and `Load` / `Loading...` on the right (`8` curated samples). |
| **In-Memory Footnote** | `.bundle-footnote` | `100%` of `.modal-main` width | Explains clean in-memory loading (`isDirty === false`, `lastSavedAt === null`) and explicit `Save (⌘S)` persistence to `IndexedDB`. |

---

## 3. Numbered Callout Specification

| Callout | UI Element / State | Behavior & Data Contract | Requirement IDs |
| :---: | :--- | :--- | :--- |
| **1** | **WAI-ARIA `role="tablist"` (`Saved Projects` \| `Sample Projects`)** | Renders `<div class="modal-tabs" role="tablist" aria-label="Project Manager Views">` directly under `.modal-header`. `Saved Projects` (`id="pm-tab-saved"`) is active by default when the modal opens; switching to `Sample Projects` (`id="pm-tab-samples"`) sets `aria-selected="true"`, `tabindex="0"` on the active tab (`aria-selected="false"`, `tabindex="-1"` on the inactive tab) and triggers `loadSamplesManifest()` if not yet loaded. | `REQ-UI-005`, `REQ-UI-004` |
| **2** | **Full-Width `.modal-body` (Hidden `.modal-sidebar`)** | When `activeTab === 'samples'`, `<aside class="modal-sidebar">` is omitted from the DOM and `.modal-body` collapses from `264px 1fr` to `1fr`, hiding the create/import/`IndexedDB` sidebar and giving sample cards full width. Preserves `modalFocus.ts` focus-trap boundaries (`.close-btn` first, `.modal-main` interactive controls last). | `REQ-UI-005` |
| **3** | **Curated Sample Cards (`.sample-list` / `.sample-card`, `8` Samples)** | Populated from static `/samples/manifest.json` (`SampleManifestV1`, resolved via `resolvePublicAssetUrl(path, baseUrl)` respecting Vite `BASE_URL`). Displays all **8** curated entries (`8-bit-adder-with-gates`, `8-bit-counter-with-gates`, `flip-flops-with-gates`, `7-segment-encoder`, `hello-world-memory-display`, `dot-matrix-switch-scanner`, `simple-8-bit-alu` — **Simple 8-Bit ALU**, `REQ-STOR-009`, and `simple-cpu-ascii-dot-matrix` — **Simple 8-Bit CPU: ASCII Glyph Renderer**, `SAMPLE-08`, `REQ-STOR-010`) with `title`, monospace `id` slug, `description`, and primary `Load` button. | `REQ-UI-005`, `REQ-STOR-005`, `REQ-STOR-006`, `REQ-STOR-009`, `REQ-STOR-010` |
| **4** | **In-Memory Session Footnote (Zero Auto-Persistence)** | Sample bundles (`ProjectBundleV1`) are parsed and validated via `storageService.importBundle(jsonText, { preserveId: false })` and activated via `resetSessionForLoadedProject(imported, null)`. Opens with a fresh UUID, clean `sample.title` (no `"(Imported)"` suffix), `lastSavedAt = null`, and `isDirty = false` — zero writes to `IndexedDB` until the user explicitly invokes **Save** (`Ctrl/Cmd+S`, `REQ-STOR-001`). | `REQ-STOR-005`, `REQ-STOR-003`, `REQ-STOR-001` |
| **5** | **`PendingUnsavedAction` Dirty-Project Confirmation Banner** | Triggered **before** fetching `/samples/<slug>.json` whenever `isDirty === true`. Renders above the tabpanel content in `.modal-main` (`role="alert"`, warning styling) with `Save & Continue` (saves active project to `IndexedDB` first, aborting sample load if save fails), `Discard Edits` (clears prompt and starts sample fetch), and `Cancel` (or `Escape`, keeping active workspace intact). | `REQ-UI-005`, `REQ-UI-004` |
| **6** | **`modalError` Sample Bundle Failure Banner (`role="alert"`)** | Displayed above tabpanel content when fetching or validating `/samples/<slug>.json` fails (`SAMPLE_FETCH_FAILED`, HTTP non-OK, or invalid `ProjectBundleV1` / `codec.ts` schema). Always fetches and validates **before** calling `resetSessionForLoadedProject()`, keeps the modal open with a **Dismiss** button, and leaves the active canvas untouched. | `REQ-UI-005`, `REQ-STOR-005` |
| **7** | **Manifest Error (`role="alert"`) with `Retry`, Loading & Empty States** | Scoped to the `Sample Projects` tabpanel: **`loading`** shows `role="status"` (`"Loading sample projects..."`); **`error`** (`SAMPLE_FETCH_FAILED` / `INVALID_SAMPLE_MANIFEST`) renders a `role="alert"` danger banner with a **Retry** button (`loadSamplesManifest({ force: true })`); **`empty`** (`samples.length === 0`) renders an informative empty-state message. | `REQ-UI-005`, `REQ-STOR-005` |
| **8** | **In-Flight `Loading...` Lock, Stale-Fetch Cancellation & `fitToView()`** | While `loadingSampleId !== null`, the targeted card button displays `Loading...` and **all** sample `Load` buttons are `disabled` to prevent concurrent load races. Monotonic `manifestRequestToken`/`sampleRequestToken`, `AbortController`, and `sessionEpoch` cancel/ignore stale completions on `closeModal()`, `Escape`, `dispose()`, or superseded clicks (swallowing `AbortError`). On success: pauses running simulation, resets session, closes modal, calls `notify()`, and invokes `fitToView()` (`FIT_MIN_ZOOM = 0.01`, `FIT_MAX_ZOOM = 1.50`). | `REQ-UI-005`, `REQ-STOR-005`, `REQ-EDIT-009` |

---

## 4. State & Interaction Matrix

### 4.1 Tab, Focus & Keyboard Navigation Contract (`modalFocus.ts` + WAI-ARIA Tabs)

| Trigger / Key | Current State | Expected Behavior |
| :--- | :--- | :--- |
| **Open Project Manager** | `activeModal = 'project-manager'` | Defaults to `Saved Projects` (`activeTab = 'saved'`); `setupModalFocus` focuses `initialFocusEl` (`+ Create New Blank Project`); `pendingUnsavedAction` and `modalError` cleared on open. |
| **`ArrowLeft` / `ArrowRight`** | Focus on either tab in `role="tablist"` | Moves selection to the sibling tab (wrapping between `Saved Projects` and `Sample Projects`), updates `aria-selected` / `tabindex`, moves DOM `.focus()` to the newly active tab button, and loads `/samples/manifest.json` on first entry to `Sample Projects`. |
| **`Home` / `End`** | Focus on either tab in `role="tablist"` | `Home` activates and focuses `Saved Projects`; `End` activates and focuses `Sample Projects`. |
| **`Tab` / `Shift+Tab`** | Modal open (`activeTab === 'samples'`) | `trapModalTabKey` wraps cleanly inside `.modal-dialog` from `.close-btn` (first focusable) through the active tab, banner buttons (if visible), and `Load` buttons in `.modal-main` (last focusable). Inactive `tabindex="-1"` tab button does not break first/last wrap boundaries. |
| **`Escape`** | `pendingUnsavedAction !== null` | Dismisses `pendingUnsavedAction` first without closing the modal (`workspaceLogic.handleKeyDown`). |
| **`Escape`** | No pending confirmation banner | Aborts any in-flight manifest/sample `AbortController`, invalidates request tokens, and closes the modal (`closeModal()`). |

### 4.2 Sample Loading, Error Recovery & Viewport Fit Flow

```mermaid
flowchart TD
    OpenPM["Open Project Manager Modal<br/>(Default: Saved Projects tab)"] --> SelectSamples["Activate 'Sample Projects' Tab<br/>(Hide .modal-sidebar; grid: 1fr)"]
    SelectSamples --> ManifestCheck{"Manifest cached<br/>&amp; ready?"}

    ManifestCheck -- "No" --> FetchManifest["GET /samples/manifest.json<br/>(resolvePublicAssetUrl + BASE_URL; role='status')"]
    FetchManifest -- "Network / HTTP / Invalid Schema" --> ManifestErr["Show role='alert' Error Banner + Retry<br/>(loadSamplesManifest({ force: true }))"]
    ManifestErr -- "Click Retry" --> FetchManifest
    FetchManifest -- "0 entries" --> EmptyView["Show Empty Manifest Message"]
    FetchManifest -- "Valid SampleManifestV1 (8 entries)" --> RenderCards["Render 8 Sample Cards<br/>(title, slug, description, Load)"]
    ManifestCheck -- "Yes" --> RenderCards

    RenderCards -- "Click Load" --> DirtyCheck{"isDirty === true?"}
    DirtyCheck -- "Yes" --> Prompt["Show PendingUnsavedAction Warning Banner<br/>(Save &amp; Continue / Discard Edits / Cancel)"]
    Prompt -- "Cancel / Esc" --> KeepCurrent["Clear Prompt; Stay on Modal"]
    Prompt -- "Save &amp; Continue" --> TrySave["Save Active Project to IndexedDB"]
    TrySave -- "Save Failed" --> KeepCurrent
    TrySave -- "Save Succeeded" --> FetchBundle
    Prompt -- "Discard Edits" --> FetchBundle
    DirtyCheck -- "No" --> FetchBundle["Disable All Load Buttons ('Loading...')<br/>GET /samples/&lt;slug&gt;.json (AbortController + Token)"]

    FetchBundle -- "Aborted (Close / Esc / Superseded)" --> IgnoreAbort["Swallow AbortError; Preserve Canvas &amp; State"]
    FetchBundle -- "HTTP / Parse / Invalid ProjectBundleV1" --> BundleErr["Show modalError Danger Banner + Dismiss<br/>(Modal stays open; canvas untouched)"]
    FetchBundle -- "Valid ProjectBundleV1" --> Activate["Pause Sim → importBundle(preserveId: false)<br/>→ resetSessionForLoadedProject(..., null)"]
    Activate --> FitClose["Close Modal → notify() → fitToView()<br/>(Clean in-memory copy; isDirty = false)"]
```
