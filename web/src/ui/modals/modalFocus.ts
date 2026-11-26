export const FOCUSABLE_SELECTOR = [
  'button:not([disabled]):not([tabindex="-1"])',
  '[href]:not([tabindex="-1"])',
  'input:not([disabled]):not([type="hidden"]):not([tabindex="-1"])',
  'select:not([disabled]):not([tabindex="-1"])',
  'textarea:not([disabled]):not([tabindex="-1"])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function isElementVisible(el: HTMLElement): boolean {
  if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') {
    return false;
  }
  if (el.classList.contains('sr-hidden')) {
    return false;
  }
  if (typeof globalThis.getComputedStyle === 'function') {
    const style = globalThis.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') {
      return false;
    }
  }
  return true;
}

export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const candidates = container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
  const result: HTMLElement[] = [];
  for (const el of candidates) {
    if (isElementVisible(el)) {
      result.push(el);
    }
  }
  return result;
}

export function trapModalTabKey(
  dialog: HTMLElement | undefined,
  event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'preventDefault'>,
  activeElementOverride?: HTMLElement | null,
): void {
  if (event.key !== 'Tab' || dialog === undefined) {
    return;
  }
  const focusables = getFocusableElements(dialog);
  if (focusables.length === 0) {
    event.preventDefault();
    dialog.focus();
    return;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active =
    activeElementOverride !== undefined
      ? activeElementOverride
      : typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

  if (active === null || !dialog.contains(active)) {
    event.preventDefault();
    (event.shiftKey ? last : first)?.focus();
    return;
  }

  if (event.shiftKey) {
    if (active === first || active === dialog) {
      event.preventDefault();
      last?.focus();
    }
    return;
  }

  if (active === last) {
    event.preventDefault();
    first?.focus();
  }
}

export function setupModalFocus(
  getDialog: () => HTMLElement | undefined,
  getInitialTarget?: () => HTMLElement | undefined,
): () => void {
  const prevFocused =
    typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;

  const dialog = getDialog();
  const initialTarget = getInitialTarget?.();
  if (initialTarget !== undefined && isElementVisible(initialTarget)) {
    initialTarget.focus();
  } else if (dialog !== undefined) {
    const focusables = getFocusableElements(dialog);
    const first = focusables[0];
    if (first !== undefined) {
      first.focus();
    } else {
      dialog.focus();
    }
  }

  return () => {
    if (prevFocused?.isConnected) {
      prevFocused.focus();
    }
  };
}
