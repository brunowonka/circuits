import { describe, expect, it } from 'vitest';
import { LED_COLOR_TOKENS, type LedColor } from '../core';
import {
  RENDERER_ALPHAS,
  RENDERER_ANNO_NOTE,
  RENDERER_COLORS,
  RENDERER_LED_COLORS,
  RENDERER_METRICS,
  RENDERER_STROKES,
  RENDERER_TYPOGRAPHY,
  UNIT_PX,
} from './theme';

function parseCssHexTokens(cssText: string): Record<string, number> {
  const tokens: Record<string, number> = {};
  const re = /(--[a-z0-9-]+):\s*#([0-9a-fA-F]{6})\s*;/g;
  let match = re.exec(cssText);
  while (match !== null) {
    const name = match[1];
    const hex = match[2];
    if (name !== undefined && hex !== undefined) {
      tokens[name] = Number.parseInt(hex, 16);
    }
    match = re.exec(cssText);
  }
  return tokens;
}

describe('theme.ts', () => {
  it('sets canonical UNIT_PX = 24 and positive finite metrics', () => {
    expect(UNIT_PX).toBe(24);
    expect(RENDERER_METRICS.unitPx).toBe(24);
    expect(RENDERER_METRICS.inversionBubbleRadiusPx).toBe(4.5);

    for (const [key, val] of Object.entries(RENDERER_METRICS)) {
      expect(Number.isFinite(val), `metric ${key} must be finite`).toBe(true);
      expect(val, `metric ${key} must be > 0`).toBeGreaterThan(0);
    }
  });

  it('keeps all color tokens as valid 24-bit integers and all alpha tokens in [0, 1]', () => {
    for (const [key, val] of Object.entries(RENDERER_COLORS)) {
      expect(Number.isInteger(val), `color ${key} must be integer`).toBe(true);
      expect(val, `color ${key} >= 0`).toBeGreaterThanOrEqual(0x000000);
      expect(val, `color ${key} <= 0xffffff`).toBeLessThanOrEqual(0xffffff);
    }
    for (const [key, val] of Object.entries(RENDERER_ALPHAS)) {
      expect(Number.isFinite(val), `alpha ${key} must be finite`).toBe(true);
      expect(val, `alpha ${key} >= 0`).toBeGreaterThanOrEqual(0);
      expect(val, `alpha ${key} <= 1`).toBeLessThanOrEqual(1);
    }
    expect(RENDERER_STROKES.wireMinScreenWidthPx).toBe(1.25);
    expect(RENDERER_STROKES.selectionHandleMinScreenPx).toBe(5);
    expect(RENDERER_TYPOGRAPHY.labelMarginDefaultPx).toBe(8);
    expect(RENDERER_TYPOGRAPHY.labelMarginSelectedPx).toBe(12);
    expect(RENDERER_TYPOGRAPHY.labelMarginLedPx).toBe(14);
  });

  it('maintains 1:1 numeric parity with web/src/ui/styles/tokens.css', async () => {
    const fsSpec = 'node:fs';
    const fs = (await import(/* @vite-ignore */ fsSpec)) as {
      readFileSync(path: URL, encoding: 'utf8'): string;
    };
    const tokensCss = fs.readFileSync(new URL('../ui/styles/tokens.css', import.meta.url), 'utf8');
    const cssTokens = parseCssHexTokens(tokensCss);

    expect(RENDERER_COLORS.backdrop).toBe(cssTokens['--bg-canvas']);
    expect(RENDERER_COLORS.bodyFill).toBe(cssTokens['--bg-panel']);
    expect(RENDERER_COLORS.panelSubtle).toBe(cssTokens['--bg-panel-subtle']);
    expect(RENDERER_COLORS.recessWell).toBe(cssTokens['--bg-ctrl']);
    expect(RENDERER_COLORS.ctrlHover).toBe(cssTokens['--bg-ctrl-hover']);
    expect(RENDERER_COLORS.gridMinorDot).toBe(cssTokens['--border-default']);
    expect(RENDERER_COLORS.gridMajorLine).toBe(cssTokens['--border-subtle']);
    expect(RENDERER_COLORS.symbolStroke).toBe(cssTokens['--text-secondary']);
    expect(RENDERER_COLORS.ledBezel).toBe(cssTokens['--border-strong']);
    expect(RENDERER_COLORS.labelPrimary).toBe(cssTokens['--text-primary']);
    expect(RENDERER_COLORS.labelSelected).toBe(cssTokens['--accent-text']);
    expect(RENDERER_COLORS.labelSecondary).toBe(cssTokens['--text-muted']);
    expect(RENDERER_COLORS.signalLow).toBe(cssTokens['--signal-low']);
    expect(RENDERER_COLORS.signalHigh).toBe(cssTokens['--signal-high']);
    expect(RENDERER_COLORS.accentPrimary).toBe(cssTokens['--accent-primary']);
    expect(RENDERER_COLORS.accentBright).toBe(cssTokens['--accent-bright']);
    expect(RENDERER_COLORS.accentText).toBe(cssTokens['--accent-text']);
    expect(RENDERER_COLORS.dangerBase).toBe(cssTokens['--danger-base']);
    expect(RENDERER_COLORS.dangerBright).toBe(cssTokens['--danger-bright']);
    expect(RENDERER_COLORS.dangerText).toBe(cssTokens['--danger-text']);
    expect(RENDERER_COLORS.warningBase).toBe(cssTokens['--warning-base']);
    expect(RENDERER_COLORS.warningBright).toBe(cssTokens['--warning-bright']);
    expect(RENDERER_COLORS.warningText).toBe(cssTokens['--warning-text']);
    expect(RENDERER_COLORS.successBase).toBe(cssTokens['--success-base']);
    expect(RENDERER_COLORS.successBright).toBe(cssTokens['--success-bright']);
    expect(RENDERER_COLORS.successText).toBe(cssTokens['--success-text']);
  });

  it('maintains 1:1 parity between RENDERER_LED_COLORS and core LED_COLOR_TOKENS', () => {
    const colors: readonly LedColor[] = ['red', 'green', 'yellow', 'blue'];
    for (const color of colors) {
      const expectedLit = Number.parseInt(LED_COLOR_TOKENS[color].lit.slice(1), 16);
      const expectedUnlit = Number.parseInt(LED_COLOR_TOKENS[color].unlit.slice(1), 16);
      expect(RENDERER_LED_COLORS[color].lit).toBe(expectedLit);
      expect(RENDERER_LED_COLORS[color].unlit).toBe(expectedUnlit);
    }
  });

  it('defines canonical COMP-011..COMP-021 peripheral tokens including #1E2430 unlit color LED', () => {
    expect(RENDERER_COLORS.colorLedUnlit).toBe(0x1e2430);
    expect(RENDERER_COLORS.oledWellFill).toBe(0x0d1117);
    expect(RENDERER_COLORS.scopePipOff).toBe(0x484f58);
    expect(RENDERER_METRICS.colorLedBezelRadiusPx).toBe(24);
    expect(RENDERER_METRICS.colorLedLensRadiusPx).toBe(18);
    expect(RENDERER_METRICS.scopePipSizePx).toBe(6);
    expect(RENDERER_STROKES.qBarOverbarPx).toBe(1.25);
    expect(RENDERER_TYPOGRAPHY.byteReadoutSizePx).toBe(12);
    expect(RENDERER_TYPOGRAPHY.badgeMicroSizePx).toBe(8);
  });

  it('defines canonical visual annotation tokens matching 08-visual-annotations spec', () => {
    expect(RENDERER_COLORS.annoBoxFill).toBe(0x161b22);
    expect(RENDERER_COLORS.annoBoxStroke).toBe(0x6e7681);
    expect(RENDERER_COLORS.annoLabelDefault).toBe(0xe6edf3);
    expect(RENDERER_COLORS.annoLabelSelected).toBe(0x93c5fd);
    expect(RENDERER_COLORS.annoLabelPlaceholder).toBe(0x8b949e);
    expect(RENDERER_ALPHAS.annoBoxFill).toBe(0.25);
    expect(RENDERER_ALPHAS.annoLabelPlaceholder).toBe(0.65);
    expect(RENDERER_STROKES.annoBoxStrokePx).toBe(1.5);
    expect(RENDERER_STROKES.annoBoxDash).toEqual([6, 4]);
    expect(RENDERER_STROKES.annoBoxCornerRadiusPx).toBe(4);
    expect(RENDERER_TYPOGRAPHY.annoBoxHeaderSizePx).toBe(11);
    expect(RENDERER_TYPOGRAPHY.annoLabelSizes).toEqual({ sm: 12, md: 14, lg: 18 });
  });

  it('defines canonical COMP-022..COMP-036 tokens for MUX, ALU, Memory, ASCII, and Dot Matrix', () => {
    expect(RENDERER_METRICS.dotMatrixCellPx).toBe(14);
    expect(RENDERER_METRICS.dotMatrixViewportPx).toBe(224);
    expect(RENDERER_METRICS.muxTrapezoidInsetPx).toBe(8);
    expect(RENDERER_METRICS.muxTrapezoidVerticalMarginPx).toBe(6);
    expect(RENDERER_COLORS.aluPillFill).toBe(0x1e3a5f);
    expect(RENDERER_COLORS.aluPillBorder).toBe(0x3b82f6);
    expect(RENDERER_COLORS.aluPillText).toBe(0x93c5fd);
    expect(RENDERER_COLORS.memRamBadgeFill).toBe(0x2563eb);
    expect(RENDERER_COLORS.memRomBadgeFill).toBe(0xd97706);
    expect(RENDERER_COLORS.asciiWellBorder).toBe(0x484f58);
    expect(RENDERER_COLORS.asciiTextLit).toBe(0x93c5fd);
    expect(RENDERER_COLORS.dotMatrixBezelFill).toBe(0x1c2128);
    expect(RENDERER_COLORS.dotMatrixUnlitCell).toBe(0x0d1117);
    expect(RENDERER_COLORS.dotMatrixGridOverlay).toBe(0x30363d);
    expect(RENDERER_ALPHAS.memBadgeFill).toBe(0.22);
    expect(RENDERER_ALPHAS.aluPillFill).toBe(0.28);
    expect(RENDERER_ALPHAS.dotMatrixGridOverlay).toBe(0.45);
    expect(RENDERER_TYPOGRAPHY.asciiDisplaySizePx).toBe(13);
    expect(RENDERER_TYPOGRAPHY.asciiDisplayWeight).toBe('600');
  });

  it('defines canonical dark-CAD anno_note and anno_inline_note tokens matching 14-multiline-notes spec', () => {
    expect(RENDERER_COLORS.annoNoteCardFill).toBe(0x161b22);
    expect(RENDERER_COLORS.annoNoteFlapFill).toBe(0x1c2128);
    expect(RENDERER_COLORS.annoNoteCardStroke).toBe(0xb1bac4);
    expect(RENDERER_COLORS.annoNoteFlapStroke).toBe(0x6e7681);
    expect(RENDERER_COLORS.annoNoteBadge).toBe(0x8b949e);
    expect(RENDERER_COLORS.annoNoteHover).toBe(0x60a5fa);
    expect(RENDERER_COLORS.annoNoteSelected).toBe(0x93c5fd);
    expect(RENDERER_COLORS.annoNoteDivider).toBe(0x30363d);
    expect(RENDERER_COLORS.annoNoteLinePopulated).toBe(0xe6edf3);
    expect(RENDERER_COLORS.annoNoteLineEmpty).toBe(0x484f58);

    expect(RENDERER_METRICS.annoNoteSizePx).toBe(48);
    expect(RENDERER_METRICS.annoNoteCardInsetPx).toBe(6);
    expect(RENDERER_METRICS.annoNoteCardSizePx).toBe(36);
    expect(RENDERER_METRICS.annoNoteDogEarPx).toBe(10);
    expect(RENDERER_METRICS.annoInlineNotePadXPx).toBe(8);
    expect(RENDERER_METRICS.annoInlineNoteHeaderHeightPx).toBe(24);
    expect(RENDERER_METRICS.annoInlineNoteBodyTopWithHeaderPx).toBe(30);
    expect(RENDERER_METRICS.annoInlineNoteBodyTopNoHeaderPx).toBe(8);
    expect(RENDERER_METRICS.annoInlineNoteBottomPadPx).toBe(8);

    expect(RENDERER_STROKES.annoNoteCardStrokePx).toBe(1.75);
    expect(RENDERER_STROKES.annoNoteFlapStrokePx).toBe(1.25);
    expect(RENDERER_STROKES.annoNoteLineStrokePx).toBe(1.75);
    expect(RENDERER_STROKES.annoNoteEmptyLineStrokePx).toBe(1.5);
    expect(RENDERER_STROKES.annoNoteEmptyLineDash).toEqual([3, 2]);

    expect(RENDERER_TYPOGRAPHY.annoNoteBadgeSizePx).toBe(7);
    expect(RENDERER_TYPOGRAPHY.annoNoteBadgeWeight).toBe('700');
    expect(RENDERER_TYPOGRAPHY.annoInlineNoteLineHeightFactor).toBe(1.4);

    expect(RENDERER_ANNO_NOTE.colors.flapFill).toBe(0x1c2128);
    expect(RENDERER_ANNO_NOTE.colors.border).toBe(0x6e7681);
    expect(RENDERER_ANNO_NOTE.colors.foldAndBadge).toBe(0x8b949e);
    expect(RENDERER_ANNO_NOTE.colors.hoverAccent).toBe(0x60a5fa);
    expect(RENDERER_ANNO_NOTE.colors.selectedAccent).toBe(0x93c5fd);
    expect(RENDERER_ANNO_NOTE.colors.headerDivider).toBe(0x30363d);
    expect(RENDERER_ANNO_NOTE.metrics.padXPx).toBe(8);
    expect(RENDERER_ANNO_NOTE.metrics.headerHeightPx).toBe(24);
    expect(RENDERER_ANNO_NOTE.metrics.bodyTopWithHeaderPx).toBe(30);
    expect(RENDERER_ANNO_NOTE.metrics.bodyTopNoHeaderPx).toBe(8);
    expect(RENDERER_ANNO_NOTE.metrics.bottomPadPx).toBe(8);
    expect(RENDERER_ANNO_NOTE.metrics.lineHeightFactor).toBe(1.4);
  });
});
