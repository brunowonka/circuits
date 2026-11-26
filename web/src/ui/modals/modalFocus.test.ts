import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FOCUSABLE_SELECTOR,
  getFocusableElements,
  setupModalFocus,
  trapModalTabKey,
} from './modalFocus';

interface MockElement {
  isConnected: boolean;
  focusCalls: number;
  focus(): void;
  hasAttribute(name: string): boolean;
  getAttribute(name: string): string | null;
  classList: { contains(cls: string): boolean };
}

function makeMockEl(
  opts: {
    hidden?: boolean;
    ariaHidden?: boolean;
    srHidden?: boolean;
    connected?: boolean;
    displayNone?: boolean;
    visibilityHidden?: boolean;
  } = {},
): HTMLElement & MockElement {
  const el: MockElement & { __displayNone?: boolean; __visibilityHidden?: boolean } = {
    isConnected: opts.connected ?? true,
    focusCalls: 0,
    __displayNone: opts.displayNone ?? false,
    __visibilityHidden: opts.visibilityHidden ?? false,
    focus() {
      el.focusCalls += 1;
    },
    hasAttribute(name: string) {
      return name === 'hidden' && opts.hidden === true;
    },
    getAttribute(name: string) {
      if (name === 'aria-hidden' && opts.ariaHidden === true) {
        return 'true';
      }
      return null;
    },
    classList: {
      contains(cls: string) {
        return cls === 'sr-hidden' && opts.srHidden === true;
      },
    },
  };
  return el as unknown as HTMLElement & MockElement;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('modalFocus helpers', () => {
  it('filters hidden, aria-hidden, sr-hidden, and computed-hidden elements in getFocusableElements', () => {
    const visibleBtn = makeMockEl();
    const srHiddenFile = makeMockEl({ srHidden: true });
    const hiddenAttrEl = makeMockEl({ hidden: true });
    const ariaHiddenEl = makeMockEl({ ariaHidden: true });
    const cssHiddenEl = makeMockEl({ displayNone: true });

    vi.stubGlobal('getComputedStyle', (target: unknown) => {
      const t = target as { __displayNone?: boolean; __visibilityHidden?: boolean };
      return {
        display: t.__displayNone ? 'none' : 'block',
        visibility: t.__visibilityHidden ? 'hidden' : 'visible',
      };
    });

    const container = {
      querySelectorAll: () => [visibleBtn, srHiddenFile, hiddenAttrEl, ariaHiddenEl, cssHiddenEl],
    } as unknown as HTMLElement;

    expect(getFocusableElements(container)).toEqual([visibleBtn]);
  });

  it('traps Tab and Shift+Tab within dialog and pulls focus inside from outside', () => {
    const first = makeMockEl();
    const middle = makeMockEl();
    const srHidden = makeMockEl({ srHidden: true });
    const last = makeMockEl();
    const outside = makeMockEl();
    const all = [first, middle, srHidden, last];

    const dialog = {
      focusCalls: 0,
      focus() {
        dialog.focusCalls += 1;
      },
      querySelectorAll: () => all,
      contains: (target: unknown) => target === dialog || all.includes(target as typeof first),
    } as unknown as HTMLElement & { focusCalls: number };

    // Forward Tab on last element wraps to first
    let prevented = false;
    trapModalTabKey(
      dialog,
      {
        key: 'Tab',
        shiftKey: false,
        preventDefault: () => {
          prevented = true;
        },
      },
      last,
    );
    expect(prevented).toBe(true);
    expect(first.focusCalls).toBe(1);

    // Backward Shift+Tab on first element wraps to last
    prevented = false;
    trapModalTabKey(
      dialog,
      {
        key: 'Tab',
        shiftKey: true,
        preventDefault: () => {
          prevented = true;
        },
      },
      first,
    );
    expect(prevented).toBe(true);
    expect(last.focusCalls).toBe(1);

    // Forward Tab on middle element does not intercept
    prevented = false;
    trapModalTabKey(
      dialog,
      {
        key: 'Tab',
        shiftKey: false,
        preventDefault: () => {
          prevented = true;
        },
      },
      middle,
    );
    expect(prevented).toBe(false);

    // Tab when focus is outside dialog moves focus to first (or last on Shift+Tab)
    prevented = false;
    trapModalTabKey(
      dialog,
      {
        key: 'Tab',
        shiftKey: false,
        preventDefault: () => {
          prevented = true;
        },
      },
      outside,
    );
    expect(prevented).toBe(true);
    expect(first.focusCalls).toBe(2);

    prevented = false;
    trapModalTabKey(
      dialog,
      {
        key: 'Tab',
        shiftKey: true,
        preventDefault: () => {
          prevented = true;
        },
      },
      outside,
    );
    expect(prevented).toBe(true);
    expect(last.focusCalls).toBe(2);

    // Dialog with zero focusable elements focuses dialog container itself
    const emptyDialog = {
      focusCalls: 0,
      focus() {
        emptyDialog.focusCalls += 1;
      },
      querySelectorAll: () => [],
      contains: () => true,
    } as unknown as HTMLElement & { focusCalls: number };
    prevented = false;
    trapModalTabKey(
      emptyDialog,
      {
        key: 'Tab',
        shiftKey: false,
        preventDefault: () => {
          prevented = true;
        },
      },
      emptyDialog,
    );
    expect(prevented).toBe(true);
    expect(emptyDialog.focusCalls).toBe(1);
  });

  it('setupModalFocus focuses preferred initial target or first focusable and skips hidden target', () => {
    const preferred = makeMockEl();
    const fallback = makeMockEl();
    const dialog = {
      focusCalls: 0,
      focus() {
        dialog.focusCalls += 1;
      },
      querySelectorAll: () => [fallback, preferred],
    } as unknown as HTMLElement & { focusCalls: number };

    const cleanup1 = setupModalFocus(
      () => dialog,
      () => preferred,
    );
    expect(preferred.focusCalls).toBe(1);
    expect(fallback.focusCalls).toBe(0);
    cleanup1();

    const hiddenPreferred = makeMockEl({ hidden: true });
    const cleanup2 = setupModalFocus(
      () => dialog,
      () => hiddenPreferred,
    );
    expect(hiddenPreferred.focusCalls).toBe(0);
    expect(fallback.focusCalls).toBe(1);
    cleanup2();
  });

  it('excludes tabindex="-1" inactive WAI-ARIA tab buttons from FOCUSABLE_SELECTOR and Tab wrapping', () => {
    const parts = FOCUSABLE_SELECTOR.split(',').map((s) => s.trim());
    for (const part of parts) {
      expect(part).toContain(':not([tabindex="-1"])');
    }

    const closeBtn = makeMockEl();
    const inactiveSavedTab = makeMockEl();
    const activeSamplesTab = makeMockEl();
    const loadBtn = makeMockEl();

    const tagged = new Map<HTMLElement, { readonly tag: string; readonly tabIndex?: string }>([
      [closeBtn, { tag: 'button' }],
      [inactiveSavedTab, { tag: 'button', tabIndex: '-1' }],
      [activeSamplesTab, { tag: 'button', tabIndex: '0' }],
      [loadBtn, { tag: 'button' }],
    ]);

    const dialog = {
      focusCalls: 0,
      focus() {
        dialog.focusCalls += 1;
      },
      querySelectorAll: (selector: string) => {
        expect(selector).toBe(FOCUSABLE_SELECTOR);
        const results: HTMLElement[] = [];
        for (const [el, meta] of tagged.entries()) {
          if (meta.tag === 'button' && meta.tabIndex !== '-1') {
            results.push(el);
          }
        }
        return results;
      },
      contains: (target: unknown) => target === dialog || tagged.has(target as HTMLElement),
    } as unknown as HTMLElement & { focusCalls: number };

    const focusables = getFocusableElements(dialog);
    expect(focusables).toEqual([closeBtn, activeSamplesTab, loadBtn]);
    expect(focusables).not.toContain(inactiveSavedTab);

    // Shift+Tab from closeBtn wraps to loadBtn (never inactiveSavedTab)
    let prevented = false;
    trapModalTabKey(
      dialog,
      {
        key: 'Tab',
        shiftKey: true,
        preventDefault: () => {
          prevented = true;
        },
      },
      closeBtn,
    );
    expect(prevented).toBe(true);
    expect(loadBtn.focusCalls).toBe(1);
    expect(inactiveSavedTab.focusCalls).toBe(0);

    // Tab from loadBtn wraps to closeBtn
    prevented = false;
    trapModalTabKey(
      dialog,
      {
        key: 'Tab',
        shiftKey: false,
        preventDefault: () => {
          prevented = true;
        },
      },
      loadBtn,
    );
    expect(prevented).toBe(true);
    expect(closeBtn.focusCalls).toBe(1);
  });
});
