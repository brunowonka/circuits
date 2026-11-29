import { describe, expect, it, vi } from 'vitest';
import {
  createRendererAssets,
  destroyRendererAssets,
  getOrCreateCustomIcBodyContext,
} from './assets';

describe('assets.ts', () => {
  it('creates all shared textures, component contexts, and text styles in Node without DOM canvas', () => {
    const assets = createRendererAssets();
    expect(assets.destroyed).toBe(false);
    expect(assets.ledHaloTexture.destroyed).toBe(false);
    expect(assets.ledHaloTexture.width).toBe(64);
    expect(assets.ledHaloTexture.height).toBe(64);
    expect(assets.gridDotTexture.destroyed).toBe(false);
    expect(assets.gridDotTexture.width).toBe(24);
    expect(assets.gridDotTexture.height).toBe(24);

    // Verify all COMP-001..010 + port + unit contexts exist and are not destroyed
    const sharedContexts = [
      assets.unitWireContext,
      assets.junctionDotContext,
      assets.contentionJunctionContext,
      assets.pinDotFillContext,
      assets.pinDotRingContext,
      assets.selectionCornerContext,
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
      assets.stubWideIn12,
      assets.stubWideIn14,
      assets.stubWideIn15,
      assets.stubWideIn16,
      assets.stubWideIn18,
      assets.stubWideIn19,
      assets.stubAnd4Out,
      assets.stubAnd8Out,
      assets.stubNor4Out,
      assets.stubNor8Out,
      assets.gateXnorBody,
      assets.gateAnd4Body,
      assets.gateAnd8Body,
      assets.gateNor4Body,
      assets.gateNor8Body,
      assets.mux2to1_1Body,
      assets.mux2to1_4Body,
      assets.mux2to1_8Body,
      assets.mux4to1_1Body,
      assets.mux4to1_4Body,
      assets.rollLatch8Body,
      assets.alu8Body,
      assets.mem64kBody,
      assets.memModeBadgeFill,
      assets.memModeBadgeBorder,
      assets.asciiDisplayHousing,
      assets.dotMatrixHousing,
      assets.dotMatrixGridOverlay,
      assets.annoNoteCardFill,
      assets.annoNoteCardOutline,
      assets.annoNoteFlapOutline,
      assets.annoNoteLinesPopulated,
      assets.annoNoteLinesEmpty,
      assets.unknownFallback,
    ];
    for (const ctx of sharedContexts) {
      expect(ctx.destroyed).toBe(false);
    }
    expect(assets.byteReadoutStyle.fontSize).toBe(12);
    expect(assets.badgeMicroStyle.fontSize).toBe(8);
    expect(assets.asciiDisplayStyle.fontSize).toBe(13);
    expect(assets.annoBoxHeaderStyle.fontSize).toBe(11);
    expect(assets.annoNoteBadgeStyle.fontSize).toBe(7);
    expect(assets.annoNoteBadgeStyle.fontWeight).toBe('700');
    expect(assets.annoLabelStyles.sm.fontSize).toBe(12);
    expect(assets.annoLabelStyles.md.fontSize).toBe(14);
    expect(assets.annoLabelStyles.lg.fontSize).toBe(18);
    expect(assets.annoLabelStyles.sm.wordWrap).toBe(false);
    expect(assets.annoLabelStyles.md.wordWrap).toBe(false);
    expect(assets.annoLabelStyles.lg.wordWrap).toBe(false);

    // Custom IC body cache reuses identical height contexts
    const ic3a = getOrCreateCustomIcBodyContext(assets, 3);
    const ic3b = getOrCreateCustomIcBodyContext(assets, 3);
    const ic5 = getOrCreateCustomIcBodyContext(assets, 5);
    expect(ic3a).toBe(ic3b);
    expect(ic5).not.toBe(ic3a);

    const badgeStyleDestroySpy = vi.spyOn(assets.annoNoteBadgeStyle, 'destroy');
    destroyRendererAssets(assets);
    expect(assets.destroyed).toBe(true);
    expect(badgeStyleDestroySpy).toHaveBeenCalledTimes(1);
    expect(assets.ledHaloTexture.destroyed).toBe(true);
    expect(assets.gridDotTexture.destroyed).toBe(true);
    for (const ctx of sharedContexts) {
      expect(ctx.destroyed).toBe(true);
    }
    expect(ic3a.destroyed).toBe(true);
    expect(ic5.destroyed).toBe(true);

    // Idempotent second destroy call
    expect(() => destroyRendererAssets(assets)).not.toThrow();
  });
});
