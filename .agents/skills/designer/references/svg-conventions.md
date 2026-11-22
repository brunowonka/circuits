# Low-Fidelity SVG Conventions & Reusable Snippets

Use these conventions when authoring `.svg` wireframe artboards in `docs/wireframes/assets/`.

## 1. Canonical `<svg>` Header & Embedded `<style>`

```xml
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 800" width="1280" height="800" role="img" aria-labelledby="title desc">
  <title id="title">Screen Title — Low-Fi Wireframe</title>
  <desc id="desc">Brief structural description of the wireframe artboard.</desc>
  <defs>
    <style>
      .bg-canvas { fill: #F8F9FA; }
      .panel { fill: #FFFFFF; stroke: #ADB5BD; stroke-width: 1.5; }
      .panel-subtle { fill: #F1F3F5; stroke: #CED4DA; stroke-width: 1; }
      .ctrl { fill: #E9ECEF; stroke: #ADB5BD; stroke-width: 1.25; }
      .ctrl-primary { fill: #DBEAFE; stroke: #2563EB; stroke-width: 1.5; }
      .ctrl-danger { fill: #FEE2E2; stroke: #DC2626; stroke-width: 1.5; }
      .dashed { stroke-dasharray: 4 3; }
      .actuator-zone { fill: #EFF6FF; stroke: #2563EB; stroke-width: 1.25; stroke-dasharray: 3 2; }
      .wire-low { fill: none; stroke: #6C757D; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
      .wire-high { fill: none; stroke: #2563EB; stroke-width: 3; stroke-linecap: round; stroke-linejoin: round; }
      .wire-error { fill: none; stroke: #DC2626; stroke-width: 3; stroke-dasharray: 6 3; }
      .gate-body { fill: #FFFFFF; stroke: #212529; stroke-width: 2; stroke-linejoin: round; }
      .pin-stub { stroke: #212529; stroke-width: 2; stroke-linecap: round; }
      .pin-dot { fill: #FFFFFF; stroke: #212529; stroke-width: 1.5; }
      .junction-low { fill: #6C757D; }
      .junction-high { fill: #2563EB; }
      .txt-h1 { font: 700 15px ui-sans-serif, system-ui, -apple-system, sans-serif; fill: #212529; }
      .txt-h2 { font: 700 12px ui-sans-serif, system-ui, -apple-system, sans-serif; fill: #343A40; letter-spacing: 0.04em; }
      .txt-body { font: 500 12px ui-sans-serif, system-ui, -apple-system, sans-serif; fill: #212529; }
      .txt-muted { font: 400 11px ui-sans-serif, system-ui, -apple-system, sans-serif; fill: #6C757D; }
      .txt-mono { font: 500 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; fill: #212529; }
      .txt-mono-sm { font: 500 10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; fill: #495057; }
      .txt-accent { font: 600 11px ui-sans-serif, system-ui, -apple-system, sans-serif; fill: #2563EB; }
      .txt-danger { font: 600 11px ui-sans-serif, system-ui, -apple-system, sans-serif; fill: #DC2626; }
      .callout-circle { fill: #FEF3C7; stroke: #D97706; stroke-width: 1.75; }
      .callout-num { font: 700 11px ui-monospace, SFMono-Regular, monospace; fill: #92400E; text-anchor: middle; dominant-baseline: central; }
    </style>

    <!-- 24px Schematic Grid Pattern -->
    <pattern id="grid24" width="24" height="24" patternUnits="userSpaceOnUse">
      <circle cx="12" cy="12" r="1.1" fill="#CED4DA" />
    </pattern>
  </defs>
  <!-- Content -->
</svg>
```

## 2. Numbered Callout Badge Pattern

Place numbered callout badges near the top-left or trailing edge of annotated regions so they never obscure pin labels or control text:

```xml
<g transform="translate(260, 22)">
  <circle cx="0" cy="0" r="10" class="callout-circle" />
  <text x="0" y="0" class="callout-num">1</text>
</g>
```

## 3. Component Grid & Pin Alignment (`COMPONENTS.md`)

When sketching schematic components on a grid of unit `U` (e.g., `U = 24` or `U = 28`):
- **`2 x 2` footprint** (`io_button`, `io_switch`, `io_clock`, `io_led`, `gate_not`): Bounding box is `2U` wide by `2U` tall. Single West/East pin sits at vertical midpoint `y = 1U`.
- **`3 x 2` footprint** (`gate_and`, `gate_nand`, `gate_or`, `gate_nor`, `gate_xor`): Bounding box is `3U` wide by `2U` tall. Symmetric West inputs `a` and `b` sit on grid intersections (e.g., `y = 0.5U` / `1.5U` or top/bottom grid tracks), and East output `out` sits at midpoint `y = 1U`.
- **Inversion Bubble** (`gate_not`, `gate_nand`, `gate_nor`): Circle of radius `4px` at the East apex before the East output stub.
- **Hybrid Hit-Zone (`REQ-EDIT-007`)**: Render outer component housing with solid `.gate-body` stroke (select/drag frame) and inner plunger/rocker with `.actuator-zone` dashed rectangle/circle (live simulation input poke).

## 4. XML Escaping Checklist

Raw `&`, `<`, and `>` inside `<text>` elements break XML parsers! Always escape:
- `&` as `&amp;` (e.g., `Inputs &amp; Sources`, `Run &amp; Step`)
- `<` as `&lt;` and `>` as `&gt;` (e.g., `halfPeriodTicks &gt;= 1`)
