import { BufferImageSource, GraphicsContext, TextStyle, Texture } from 'pixi.js';
import type { AnnotationFontSize } from '../core';
import {
  RENDERER_COLORS,
  RENDERER_METRICS,
  RENDERER_STROKES,
  RENDERER_TYPOGRAPHY,
  UNIT_PX,
} from './theme';

export interface RendererAssets {
  destroyed: boolean;
  readonly ledHaloTexture: Texture;
  readonly gridDotTexture: Texture;

  // Shared primitive geometry contexts (tintable white 0xFFFFFF unless explicitly static)
  readonly unitWireContext: GraphicsContext;
  readonly junctionDotContext: GraphicsContext;
  readonly contentionJunctionContext: GraphicsContext;
  readonly pinDotFillContext: GraphicsContext;
  readonly pinDotRingContext: GraphicsContext;
  readonly selectionCornerContext: GraphicsContext;

  // Pin stub & stepped lead-in contexts (all 0xFFFFFF 2px stroke)
  readonly stubNotIn: GraphicsContext;
  readonly stubNotOut: GraphicsContext;
  readonly stubAndA: GraphicsContext;
  readonly stubAndB: GraphicsContext;
  readonly stubAndOut: GraphicsContext;
  readonly stubNandOut: GraphicsContext;
  readonly stubOrA: GraphicsContext;
  readonly stubOrB: GraphicsContext;
  readonly stubOrOut: GraphicsContext;
  readonly stubNorA: GraphicsContext;
  readonly stubNorB: GraphicsContext;
  readonly stubNorOut: GraphicsContext;
  readonly stubXorA: GraphicsContext;
  readonly stubXorB: GraphicsContext;
  readonly stubXorOut: GraphicsContext;
  readonly stubIoOut: GraphicsContext;
  readonly stubLedIn: GraphicsContext;
  readonly stubPortInputOut: GraphicsContext;
  readonly stubPortOutputIn: GraphicsContext;
  readonly stubIcPin: GraphicsContext;

  // Component body & actuator contexts
  readonly gateNotBody: GraphicsContext;
  readonly gateAndBody: GraphicsContext;
  readonly gateNandBody: GraphicsContext;
  readonly gateOrBody: GraphicsContext;
  readonly gateNorBody: GraphicsContext;
  readonly gateXorBody: GraphicsContext;

  readonly buttonHousing: GraphicsContext;
  readonly buttonPlungerZone: GraphicsContext;
  readonly buttonCap: GraphicsContext;

  readonly switchHousing: GraphicsContext;
  readonly switchRockerBorder: GraphicsContext;
  readonly switchThumb: GraphicsContext;

  readonly clockHousing: GraphicsContext;
  readonly clockWaveGlyph: GraphicsContext;

  readonly ledBezel: GraphicsContext;
  readonly ledLens: GraphicsContext;
  readonly ledSpecular: GraphicsContext;

  readonly portInputFill: GraphicsContext;
  readonly portInputOutline: GraphicsContext;
  readonly portOutputFill: GraphicsContext;
  readonly portOutputOutline: GraphicsContext;

  // COMP-011..COMP-021 shared contexts
  readonly ffBody3x3: GraphicsContext;
  readonly ffBody3x4: GraphicsContext;
  readonly latch8Body: GraphicsContext;
  readonly counter8Body: GraphicsContext;
  readonly adder8Body: GraphicsContext;
  readonly clkChevron: GraphicsContext;
  readonly qBarOverbar: GraphicsContext;

  readonly input8Housing: GraphicsContext;
  readonly input8ZoneBorder: GraphicsContext;
  readonly input8ZoneFill: GraphicsContext;
  readonly input8ArrowUp: GraphicsContext;
  readonly input8ArrowDown: GraphicsContext;

  readonly sevenSegHousing: GraphicsContext;
  readonly seg7Horiz: GraphicsContext;
  readonly seg7Vert: GraphicsContext;
  readonly seg7Dp: GraphicsContext;
  readonly seg7HorizHalo: GraphicsContext;
  readonly seg7VertHalo: GraphicsContext;
  readonly seg7DpHalo: GraphicsContext;

  readonly colorLedHousing: GraphicsContext;
  readonly colorLedLens: GraphicsContext;
  readonly colorLedSpecular: GraphicsContext;

  readonly scope8Housing: GraphicsContext;
  readonly scopeBitPip: GraphicsContext;

  readonly unknownFallback: GraphicsContext;
  readonly customIcBodies: Map<number, GraphicsContext>;

  // Shared TextStyles
  readonly labelStyle: TextStyle;
  readonly microLabelStyle: TextStyle;
  readonly warningBadgeStyle: TextStyle;
  readonly contentionBadgeStyle: TextStyle;
  readonly icTitleStyle: TextStyle;
  readonly byteReadoutStyle: TextStyle;
  readonly badgeMicroStyle: TextStyle;
  readonly annoBoxHeaderStyle: TextStyle;
  readonly annoLabelStyles: Readonly<Record<AnnotationFontSize, TextStyle>>;
}

function createLedHaloTexture(): Texture {
  const size = RENDERER_METRICS.ledHaloRadiusPx * 2; // 64
  const half = size / 2;
  const pixels = new Uint8Array(size * size * 4);

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const dx = px + 0.5 - half;
      const dy = py + 0.5 - half;
      const dist = Math.hypot(dx, dy) / half;
      const falloff = dist >= 1 ? 0 : (1 - dist) ** 2.2;
      const v = Math.round(255 * falloff);
      const idx = (py * size + px) * 4;
      pixels[idx] = v;
      pixels[idx + 1] = v;
      pixels[idx + 2] = v;
      pixels[idx + 3] = v;
    }
  }

  const source = new BufferImageSource({
    resource: pixels,
    width: size,
    height: size,
    format: 'rgba8unorm',
    alphaMode: 'premultiplied-alpha',
    scaleMode: 'linear',
  });
  return new Texture({ source });
}

function createGridDotTexture(): Texture {
  const size = UNIT_PX; // 24
  const half = size / 2;
  const r = RENDERER_METRICS.gridMinorDotRadiusPx; // 1.2
  const pixels = new Uint8Array(size * size * 4);

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const dx = px + 0.5 - half;
      const dy = py + 0.5 - half;
      const dist = Math.hypot(dx, dy);
      const cov = Math.max(0, Math.min(1, r + 0.5 - dist));
      const v = Math.round(255 * cov);
      const idx = (py * size + px) * 4;
      pixels[idx] = v;
      pixels[idx + 1] = v;
      pixels[idx + 2] = v;
      pixels[idx + 3] = v;
    }
  }

  const source = new BufferImageSource({
    resource: pixels,
    width: size,
    height: size,
    format: 'rgba8unorm',
    alphaMode: 'premultiplied-alpha',
    addressMode: 'repeat',
    scaleMode: 'linear',
  });
  return new Texture({ source });
}

function makeStubLine(x1: number, y1: number, x2: number, y2: number): GraphicsContext {
  return new GraphicsContext().moveTo(x1, y1).lineTo(x2, y2).stroke({
    width: RENDERER_METRICS.primaryStrokePx,
    color: RENDERER_COLORS.white,
    cap: 'round',
    join: 'round',
  });
}

function makeSteppedLeadTop(entryX: number): GraphicsContext {
  return new GraphicsContext().moveTo(0, 0).lineTo(6, 0).lineTo(6, 12).lineTo(entryX, 12).stroke({
    width: RENDERER_METRICS.primaryStrokePx,
    color: RENDERER_COLORS.white,
    cap: 'round',
    join: 'round',
  });
}

function makeSteppedLeadBottom(entryX: number): GraphicsContext {
  return new GraphicsContext().moveTo(0, 48).lineTo(6, 48).lineTo(6, 36).lineTo(entryX, 36).stroke({
    width: RENDERER_METRICS.primaryStrokePx,
    color: RENDERER_COLORS.white,
    cap: 'round',
    join: 'round',
  });
}

function makeButtonPlungerZoneContext(): GraphicsContext {
  const ctx = new GraphicsContext();
  const r = 13.5;
  const segments = 17;
  const step = (Math.PI * 2) / segments;
  const dashArc = step * 0.6;
  for (let i = 0; i < segments; i++) {
    const startAngle = i * step;
    const endAngle = startAngle + dashArc;
    ctx.moveTo(Math.cos(startAngle) * r, Math.sin(startAngle) * r);
    ctx.arc(0, 0, r, startAngle, endAngle);
  }
  ctx.stroke({
    width: 1.5,
    color: RENDERER_COLORS.white,
    cap: 'butt',
  });
  return ctx;
}

function addDashedSpan(
  ctx: GraphicsContext,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  dashLen: number,
  gapLen: number,
): void {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len <= 0) return;
  const ux = dx / len;
  const uy = dy / len;
  let pos = 0;
  while (pos < len) {
    const end = Math.min(len, pos + dashLen);
    ctx.moveTo(x1 + ux * pos, y1 + uy * pos);
    ctx.lineTo(x1 + ux * end, y1 + uy * end);
    pos = end + gapLen;
  }
}

function makeDashedZoneBorderContext(w: number, h: number, rx: number): GraphicsContext {
  const ctx = new GraphicsContext();
  const [dash, gap] = RENDERER_STROKES.actuatorZoneDash;
  addDashedSpan(ctx, rx, 0, w - rx, 0, dash, gap);
  addDashedSpan(ctx, w, rx, w, h - rx, dash, gap);
  addDashedSpan(ctx, w - rx, h, rx, h, dash, gap);
  addDashedSpan(ctx, 0, h - rx, 0, rx, dash, gap);
  ctx.moveTo(0, rx).arc(rx, rx, rx, Math.PI, -Math.PI / 2);
  ctx.moveTo(w - rx, 0).arc(w - rx, rx, rx, -Math.PI / 2, 0);
  ctx.moveTo(w, h - rx).arc(w - rx, h - rx, rx, 0, Math.PI / 2);
  ctx.moveTo(rx, h).arc(rx, h - rx, rx, Math.PI / 2, Math.PI);
  ctx.stroke({
    width: 1.5,
    color: RENDERER_COLORS.white,
    cap: 'butt',
  });
  return ctx;
}

function makeCustomIcBodyContext(gridHeight: number): GraphicsContext {
  const heightPx = gridHeight * UNIT_PX;
  return new GraphicsContext()
    .roundRect(8, 4, 80, heightPx - 8, 5)
    .fill(RENDERER_COLORS.bodyFill)
    .stroke({
      width: RENDERER_METRICS.primaryStrokePx,
      color: RENDERER_COLORS.symbolStroke,
    })
    .moveTo(40, 4)
    .arc(48, 4, 8, Math.PI, 0, true)
    .fill(RENDERER_COLORS.recessWell)
    .stroke({ width: 1.5, color: RENDERER_COLORS.ledBezel });
}

export function getOrCreateCustomIcBodyContext(
  assets: RendererAssets,
  gridHeight: number,
): GraphicsContext {
  const existing = assets.customIcBodies.get(gridHeight);
  if (existing !== undefined && !existing.destroyed) {
    return existing;
  }
  const created = makeCustomIcBodyContext(gridHeight);
  assets.customIcBodies.set(gridHeight, created);
  return created;
}

export function createRendererAssets(): RendererAssets {
  const bodyFill = RENDERER_COLORS.bodyFill;
  const symbolStroke = RENDERER_COLORS.symbolStroke;
  const strokeOpts = {
    width: RENDERER_METRICS.primaryStrokePx,
    color: symbolStroke,
    join: 'round' as const,
  };

  return {
    destroyed: false,
    ledHaloTexture: createLedHaloTexture(),
    gridDotTexture: createGridDotTexture(),

    unitWireContext: new GraphicsContext().rect(-0.5, -0.5, 1, 1).fill(RENDERER_COLORS.white),
    junctionDotContext: new GraphicsContext()
      .circle(0, 0, RENDERER_METRICS.junctionDotRadiusPx)
      .fill(RENDERER_COLORS.white),
    contentionJunctionContext: new GraphicsContext()
      .circle(0, 0, RENDERER_METRICS.junctionContentionRadiusPx)
      .fill(RENDERER_COLORS.dangerBright),
    pinDotFillContext: new GraphicsContext()
      .circle(0, 0, RENDERER_METRICS.pinDotRadiusPx)
      .fill(RENDERER_COLORS.white),
    pinDotRingContext: new GraphicsContext().circle(0, 0, RENDERER_METRICS.pinDotRadiusPx).stroke({
      width: RENDERER_STROKES.pinDotStrokePx,
      color: RENDERER_COLORS.white,
    }),
    selectionCornerContext: new GraphicsContext()
      .rect(
        -RENDERER_METRICS.selectionCornerSizePx / 2,
        -RENDERER_METRICS.selectionCornerSizePx / 2,
        RENDERER_METRICS.selectionCornerSizePx,
        RENDERER_METRICS.selectionCornerSizePx,
      )
      .fill(RENDERER_COLORS.selectionHandleFill)
      .stroke({
        width: RENDERER_STROKES.selectionHandleBorderPx,
        color: RENDERER_COLORS.selectionHandleBorder,
      }),

    stubNotIn: makeStubLine(0, 24, 10, 24),
    stubNotOut: makeStubLine(40, 24, 48, 24),
    stubAndA: makeSteppedLeadTop(14),
    stubAndB: makeSteppedLeadBottom(14),
    stubAndOut: makeStubLine(60, 24, 72, 24),
    stubNandOut: makeStubLine(65, 24, 72, 24),
    stubOrA: makeSteppedLeadTop(18),
    stubOrB: makeSteppedLeadBottom(18),
    stubOrOut: makeStubLine(62, 24, 72, 24),
    stubNorA: makeSteppedLeadTop(16),
    stubNorB: makeSteppedLeadBottom(16),
    stubNorOut: makeStubLine(65, 24, 72, 24),
    stubXorA: makeSteppedLeadTop(16),
    stubXorB: makeSteppedLeadBottom(16),
    stubXorOut: makeStubLine(63, 24, 72, 24),
    stubIoOut: makeStubLine(41, 24, 48, 24),
    stubLedIn: makeStubLine(0, 24, 7, 24),
    stubPortInputOut: makeStubLine(40, 24, 48, 24),
    stubPortOutputIn: makeStubLine(0, 24, 14, 24),
    stubIcPin: makeStubLine(0, 0, 8, 0),

    gateNotBody: new GraphicsContext()
      .poly([10, 8, 31, 24, 10, 40])
      .fill(bodyFill)
      .stroke(strokeOpts)
      .circle(35.5, 24, RENDERER_METRICS.inversionBubbleRadiusPx)
      .fill(bodyFill)
      .stroke(strokeOpts),

    gateAndBody: new GraphicsContext()
      .moveTo(14, 4)
      .lineTo(40, 4)
      .arc(40, 24, 20, -Math.PI / 2, Math.PI / 2)
      .lineTo(14, 44)
      .closePath()
      .fill(bodyFill)
      .stroke(strokeOpts),

    gateNandBody: new GraphicsContext()
      .moveTo(14, 4)
      .lineTo(36, 4)
      .arc(36, 24, 20, -Math.PI / 2, Math.PI / 2)
      .lineTo(14, 44)
      .closePath()
      .fill(bodyFill)
      .stroke(strokeOpts)
      .circle(60.5, 24, RENDERER_METRICS.inversionBubbleRadiusPx)
      .fill(bodyFill)
      .stroke(strokeOpts),

    gateOrBody: new GraphicsContext()
      .moveTo(14, 4)
      .quadraticCurveTo(46, 4, 62, 24)
      .quadraticCurveTo(46, 44, 14, 44)
      .quadraticCurveTo(22, 24, 14, 4)
      .closePath()
      .fill(bodyFill)
      .stroke(strokeOpts),

    gateNorBody: new GraphicsContext()
      .moveTo(12, 4)
      .quadraticCurveTo(41, 4, 56, 24)
      .quadraticCurveTo(41, 44, 12, 44)
      .quadraticCurveTo(20, 24, 12, 4)
      .closePath()
      .fill(bodyFill)
      .stroke(strokeOpts)
      .circle(60.5, 24, RENDERER_METRICS.inversionBubbleRadiusPx)
      .fill(bodyFill)
      .stroke(strokeOpts),

    gateXorBody: new GraphicsContext()
      .moveTo(18, 4)
      .quadraticCurveTo(48, 4, 63, 24)
      .quadraticCurveTo(48, 44, 18, 44)
      .quadraticCurveTo(26, 24, 18, 4)
      .closePath()
      .fill(bodyFill)
      .stroke(strokeOpts)
      .moveTo(12, 4)
      .quadraticCurveTo(20, 24, 12, 44)
      .stroke({
        width: RENDERER_METRICS.primaryStrokePx,
        color: symbolStroke,
        cap: 'round',
      }),

    buttonHousing: new GraphicsContext()
      .roundRect(3, 5, 38, 38, 5)
      .fill(bodyFill)
      .stroke(strokeOpts)
      .circle(22, 24, RENDERER_METRICS.buttonPlungerRadiusPx)
      .fill(RENDERER_COLORS.recessWell)
      .stroke({
        width: RENDERER_METRICS.ledBezelStrokePx,
        color: RENDERER_COLORS.ledBezel,
      }),
    buttonPlungerZone: makeButtonPlungerZoneContext(),
    buttonCap: new GraphicsContext()
      .circle(0, 0, RENDERER_METRICS.buttonCapRadiusPx)
      .fill(RENDERER_COLORS.white),

    switchHousing: new GraphicsContext()
      .roundRect(3, 5, 38, 38, 5)
      .fill(bodyFill)
      .stroke(strokeOpts)
      .roundRect(
        6,
        14,
        RENDERER_METRICS.switchRockerWidthPx,
        RENDERER_METRICS.switchRockerHeightPx,
        RENDERER_METRICS.switchRockerRxPx,
      )
      .fill(RENDERER_COLORS.recessWell),
    switchRockerBorder: new GraphicsContext()
      .roundRect(
        6,
        14,
        RENDERER_METRICS.switchRockerWidthPx,
        RENDERER_METRICS.switchRockerHeightPx,
        RENDERER_METRICS.switchRockerRxPx,
      )
      .stroke({
        width: RENDERER_METRICS.ledBezelStrokePx,
        color: RENDERER_COLORS.white,
      }),
    switchThumb: new GraphicsContext()
      .circle(0, 0, RENDERER_METRICS.switchThumbRadiusPx)
      .fill(RENDERER_COLORS.white),

    clockHousing: new GraphicsContext()
      .roundRect(3, 5, 38, 38, 5)
      .fill(bodyFill)
      .stroke(strokeOpts),
    clockWaveGlyph: new GraphicsContext()
      .moveTo(10, 22)
      .lineTo(15, 22)
      .lineTo(15, 13)
      .lineTo(22, 13)
      .lineTo(22, 22)
      .lineTo(29, 22)
      .lineTo(29, 13)
      .lineTo(34, 13)
      .stroke({
        width: RENDERER_METRICS.primaryStrokePx,
        color: RENDERER_COLORS.white,
        cap: 'round',
        join: 'round',
      }),

    ledBezel: new GraphicsContext()
      .roundRect(7, 5, 38, 38, 9)
      .fill(bodyFill)
      .stroke({
        width: RENDERER_METRICS.ledBezelStrokePx,
        color: RENDERER_COLORS.ledBezel,
      })
      .circle(26, 24, 15)
      .fill(RENDERER_COLORS.recessWell)
      .stroke({
        width: RENDERER_METRICS.ledBezelStrokePx,
        color: RENDERER_COLORS.ledBezel,
      }),
    ledLens: new GraphicsContext()
      .circle(26, 24, RENDERER_METRICS.ledLensRadiusPx)
      .fill(RENDERER_COLORS.white),
    ledSpecular: new GraphicsContext()
      .circle(22, 20, RENDERER_STROKES.ledSpecularRadiusPx)
      .fill(RENDERER_COLORS.white),

    portInputFill: new GraphicsContext()
      .poly([4, 10, 30, 10, 40, 24, 30, 38, 4, 38])
      .fill(bodyFill),
    portInputOutline: new GraphicsContext().poly([4, 10, 30, 10, 40, 24, 30, 38, 4, 38]).stroke({
      width: RENDERER_METRICS.primaryStrokePx,
      color: RENDERER_COLORS.white,
      join: 'round',
    }),
    portOutputFill: new GraphicsContext()
      .poly([8, 10, 34, 10, 44, 24, 34, 38, 8, 38, 14, 24])
      .fill(bodyFill),
    portOutputOutline: new GraphicsContext()
      .poly([8, 10, 34, 10, 44, 24, 34, 38, 8, 38, 14, 24])
      .stroke({
        width: RENDERER_METRICS.primaryStrokePx,
        color: RENDERER_COLORS.white,
        join: 'round',
      }),

    ffBody3x3: new GraphicsContext()
      .roundRect(8, 4, 56, 64, RENDERER_METRICS.icCornerRadiusPx)
      .fill(bodyFill)
      .stroke(strokeOpts),

    ffBody3x4: new GraphicsContext()
      .roundRect(8, 4, 56, 88, RENDERER_METRICS.icCornerRadiusPx)
      .fill(bodyFill)
      .stroke(strokeOpts),

    latch8Body: new GraphicsContext()
      .roundRect(8, 4, 80, 256, RENDERER_METRICS.icCornerRadiusPx)
      .fill(bodyFill)
      .stroke(strokeOpts)
      .moveTo(11, 216)
      .lineTo(85, 216)
      .stroke({ width: 1, color: RENDERER_COLORS.dividerStroke }),

    counter8Body: new GraphicsContext()
      .roundRect(8, 4, 80, 208, RENDERER_METRICS.icCornerRadiusPx)
      .fill(bodyFill)
      .stroke(strokeOpts),

    adder8Body: new GraphicsContext()
      .roundRect(8, 4, 104, 472, RENDERER_METRICS.icCornerRadiusPx)
      .fill(bodyFill)
      .stroke(strokeOpts)
      .moveTo(11, 216)
      .lineTo(58, 216)
      .moveTo(11, 432)
      .lineTo(58, 432)
      .moveTo(62, 336)
      .lineTo(109, 336)
      .stroke({ width: 1, color: RENDERER_COLORS.dividerStroke }),

    clkChevron: new GraphicsContext().moveTo(0, -5).lineTo(7, 0).lineTo(0, 5).stroke({
      width: RENDERER_STROKES.clkChevronStrokePx,
      color: symbolStroke,
      join: 'round',
      cap: 'round',
    }),

    qBarOverbar: new GraphicsContext().moveTo(-4, 0).lineTo(4, 0).stroke({
      width: RENDERER_STROKES.qBarOverbarPx,
      color: RENDERER_COLORS.white,
      cap: 'round',
    }),

    input8Housing: new GraphicsContext()
      .roundRect(8, 4, 104, 208, 5)
      .fill(bodyFill)
      .stroke(strokeOpts)
      .roundRect(14, 74, 76, 68, RENDERER_METRICS.icCornerRadiusPx)
      .fill(RENDERER_COLORS.oledWellFill)
      .stroke({ width: 1.25, color: RENDERER_COLORS.ledBezel })
      .roundRect(34, 80, 36, 14, 3)
      .fill(RENDERER_COLORS.badgeBg)
      .stroke({ width: 1, color: RENDERER_COLORS.ledBezel }),
    input8ZoneBorder: makeDashedZoneBorderContext(76, 46, RENDERER_METRICS.icCornerRadiusPx),
    input8ZoneFill: new GraphicsContext()
      .roundRect(0, 0, 76, 46, RENDERER_METRICS.icCornerRadiusPx)
      .fill(RENDERER_COLORS.white),
    input8ArrowUp: new GraphicsContext().poly([-7, 5, 0, -6, 7, 5]).fill(RENDERER_COLORS.white),
    input8ArrowDown: new GraphicsContext().poly([-7, -5, 7, -5, 0, 6]).fill(RENDERER_COLORS.white),

    sevenSegHousing: new GraphicsContext()
      .roundRect(8, 4, 104, 208, 5)
      .fill(bodyFill)
      .stroke(strokeOpts)
      .roundRect(28, 14, 80, 188, RENDERER_METRICS.icCornerRadiusPx)
      .fill(RENDERER_COLORS.oledWellFill)
      .stroke({ width: 1.25, color: RENDERER_COLORS.ledBezel }),
    seg7Horiz: new GraphicsContext()
      .poly([-18, 0, -13, -5, 13, -5, 18, 0, 13, 5, -13, 5])
      .fill(RENDERER_COLORS.white),
    seg7Vert: new GraphicsContext()
      .poly([0, -32, 5, -27, 5, 27, 0, 32, -5, 27, -5, -27])
      .fill(RENDERER_COLORS.white),
    seg7Dp: new GraphicsContext().circle(0, 0, 4.5).fill(RENDERER_COLORS.white),
    seg7HorizHalo: new GraphicsContext()
      .poly([-22, 0, -15, -8, 15, -8, 22, 0, 15, 8, -15, 8])
      .fill(RENDERER_COLORS.white),
    seg7VertHalo: new GraphicsContext()
      .poly([0, -36, 8, -29, 8, 29, 0, 36, -8, 29, -8, -29])
      .fill(RENDERER_COLORS.white),
    seg7DpHalo: new GraphicsContext().circle(0, 0, 9).fill(RENDERER_COLORS.white),

    colorLedHousing: new GraphicsContext()
      .roundRect(8, 4, 80, 208, 6)
      .fill(bodyFill)
      .stroke(strokeOpts)
      .circle(56, 108, RENDERER_METRICS.colorLedBezelRadiusPx)
      .fill(RENDERER_COLORS.recessWell)
      .stroke({
        width: RENDERER_METRICS.ledBezelStrokePx,
        color: RENDERER_COLORS.ledBezel,
      }),
    colorLedLens: new GraphicsContext()
      .circle(56, 108, RENDERER_METRICS.colorLedLensRadiusPx)
      .fill(RENDERER_COLORS.white),
    colorLedSpecular: new GraphicsContext()
      .circle(50, 102, RENDERER_STROKES.colorLedSpecularRadiusPx)
      .fill(RENDERER_COLORS.white),

    scope8Housing: new GraphicsContext()
      .roundRect(8, 4, 104, 208, 5)
      .fill(bodyFill)
      .stroke(strokeOpts)
      .roundRect(28, 16, 80, 184, RENDERER_METRICS.icCornerRadiusPx)
      .fill(RENDERER_COLORS.oledWellFill)
      .stroke({ width: 1.25, color: RENDERER_COLORS.ledBezel })
      .roundRect(70, 22, 32, 14, 3)
      .fill(RENDERER_COLORS.badgeBg)
      .stroke({ width: 1, color: RENDERER_COLORS.ledBezel }),
    scopeBitPip: new GraphicsContext()
      .roundRect(
        -RENDERER_METRICS.scopePipSizePx / 2,
        -RENDERER_METRICS.scopePipSizePx / 2,
        RENDERER_METRICS.scopePipSizePx,
        RENDERER_METRICS.scopePipSizePx,
        1.5,
      )
      .fill(RENDERER_COLORS.white),

    unknownFallback: new GraphicsContext().roundRect(2, 2, 44, 44, 4).fill(bodyFill).stroke({
      width: RENDERER_METRICS.primaryStrokePx,
      color: RENDERER_COLORS.warningBright,
    }),

    customIcBodies: new Map<number, GraphicsContext>(),

    labelStyle: new TextStyle({
      fontFamily: RENDERER_TYPOGRAPHY.fontMono,
      fontSize: RENDERER_TYPOGRAPHY.primaryLabelSizePx,
      fontWeight: RENDERER_TYPOGRAPHY.primaryLabelWeight,
      fill: RENDERER_COLORS.white,
    }),
    microLabelStyle: new TextStyle({
      fontFamily: RENDERER_TYPOGRAPHY.fontMono,
      fontSize: RENDERER_TYPOGRAPHY.secondaryLabelSizePx,
      fontWeight: RENDERER_TYPOGRAPHY.secondaryLabelWeight,
      fill: RENDERER_COLORS.white,
    }),
    warningBadgeStyle: new TextStyle({
      fontFamily: RENDERER_TYPOGRAPHY.fontMono,
      fontSize: RENDERER_TYPOGRAPHY.secondaryLabelSizePx,
      fontWeight: '600',
      fill: RENDERER_COLORS.warningText,
    }),
    contentionBadgeStyle: new TextStyle({
      fontFamily: RENDERER_TYPOGRAPHY.fontSans,
      fontSize: RENDERER_TYPOGRAPHY.badgeLabelSizePx,
      fontWeight: RENDERER_TYPOGRAPHY.badgeLabelWeight,
      fill: RENDERER_COLORS.dangerText,
    }),
    icTitleStyle: new TextStyle({
      fontFamily: RENDERER_TYPOGRAPHY.fontMono,
      fontSize: RENDERER_TYPOGRAPHY.badgeLabelSizePx,
      fontWeight: RENDERER_TYPOGRAPHY.badgeLabelWeight,
      fill: RENDERER_COLORS.labelPrimary,
    }),
    byteReadoutStyle: new TextStyle({
      fontFamily: RENDERER_TYPOGRAPHY.fontMono,
      fontSize: RENDERER_TYPOGRAPHY.byteReadoutSizePx,
      fontWeight: RENDERER_TYPOGRAPHY.byteReadoutWeight,
      fill: RENDERER_COLORS.white,
    }),
    badgeMicroStyle: new TextStyle({
      fontFamily: RENDERER_TYPOGRAPHY.fontMono,
      fontSize: RENDERER_TYPOGRAPHY.badgeMicroSizePx,
      fontWeight: RENDERER_TYPOGRAPHY.badgeMicroWeight,
      fill: RENDERER_COLORS.white,
    }),
    annoBoxHeaderStyle: new TextStyle({
      fontFamily: RENDERER_TYPOGRAPHY.fontMono,
      fontSize: RENDERER_TYPOGRAPHY.annoBoxHeaderSizePx,
      fontWeight: RENDERER_TYPOGRAPHY.annoBoxHeaderWeight,
      fill: RENDERER_COLORS.white,
    }),
    annoLabelStyles: {
      sm: new TextStyle({
        fontFamily: RENDERER_TYPOGRAPHY.fontMono,
        fontSize: RENDERER_TYPOGRAPHY.annoLabelSizes.sm,
        fontWeight: '600',
        fill: RENDERER_COLORS.white,
      }),
      md: new TextStyle({
        fontFamily: RENDERER_TYPOGRAPHY.fontMono,
        fontSize: RENDERER_TYPOGRAPHY.annoLabelSizes.md,
        fontWeight: '600',
        fill: RENDERER_COLORS.white,
      }),
      lg: new TextStyle({
        fontFamily: RENDERER_TYPOGRAPHY.fontMono,
        fontSize: RENDERER_TYPOGRAPHY.annoLabelSizes.lg,
        fontWeight: '700',
        fill: RENDERER_COLORS.white,
      }),
    },
  };
}

export function destroyRendererAssets(assets: RendererAssets): void {
  if (assets.destroyed) {
    return;
  }
  assets.destroyed = true;

  assets.ledHaloTexture.destroy(true);
  assets.gridDotTexture.destroy(true);

  const contexts: GraphicsContext[] = [
    assets.unitWireContext,
    assets.junctionDotContext,
    assets.contentionJunctionContext,
    assets.pinDotFillContext,
    assets.pinDotRingContext,
    assets.selectionCornerContext,
    assets.stubNotIn,
    assets.stubNotOut,
    assets.stubAndA,
    assets.stubAndB,
    assets.stubAndOut,
    assets.stubNandOut,
    assets.stubOrA,
    assets.stubOrB,
    assets.stubOrOut,
    assets.stubNorA,
    assets.stubNorB,
    assets.stubNorOut,
    assets.stubXorA,
    assets.stubXorB,
    assets.stubXorOut,
    assets.stubIoOut,
    assets.stubLedIn,
    assets.stubPortInputOut,
    assets.stubPortOutputIn,
    assets.stubIcPin,
    assets.gateNotBody,
    assets.gateAndBody,
    assets.gateNandBody,
    assets.gateOrBody,
    assets.gateNorBody,
    assets.gateXorBody,
    assets.buttonHousing,
    assets.buttonPlungerZone,
    assets.buttonCap,
    assets.switchHousing,
    assets.switchRockerBorder,
    assets.switchThumb,
    assets.clockHousing,
    assets.clockWaveGlyph,
    assets.ledBezel,
    assets.ledLens,
    assets.ledSpecular,
    assets.portInputFill,
    assets.portInputOutline,
    assets.portOutputFill,
    assets.portOutputOutline,
    assets.ffBody3x3,
    assets.ffBody3x4,
    assets.latch8Body,
    assets.counter8Body,
    assets.adder8Body,
    assets.clkChevron,
    assets.qBarOverbar,
    assets.input8Housing,
    assets.input8ZoneBorder,
    assets.input8ZoneFill,
    assets.input8ArrowUp,
    assets.input8ArrowDown,
    assets.sevenSegHousing,
    assets.seg7Horiz,
    assets.seg7Vert,
    assets.seg7Dp,
    assets.seg7HorizHalo,
    assets.seg7VertHalo,
    assets.seg7DpHalo,
    assets.colorLedHousing,
    assets.colorLedLens,
    assets.colorLedSpecular,
    assets.scope8Housing,
    assets.scopeBitPip,
    assets.unknownFallback,
    ...assets.customIcBodies.values(),
  ];

  for (const ctx of contexts) {
    if (!ctx.destroyed) {
      ctx.destroy(true);
    }
  }
  assets.customIcBodies.clear();

  assets.labelStyle.destroy();
  assets.microLabelStyle.destroy();
  assets.warningBadgeStyle.destroy();
  assets.contentionBadgeStyle.destroy();
  assets.icTitleStyle.destroy();
  assets.byteReadoutStyle.destroy();
  assets.badgeMicroStyle.destroy();
  assets.annoBoxHeaderStyle.destroy();
  assets.annoLabelStyles.sm.destroy();
  assets.annoLabelStyles.md.destroy();
  assets.annoLabelStyles.lg.destroy();
}
