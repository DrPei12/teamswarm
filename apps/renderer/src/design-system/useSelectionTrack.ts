import {
  useRef,
  type PointerEvent as PointerInput,
  type MouseEvent as MouseInput,
} from "react";

const selector =
  'button[role="tab"],button[role="radio"],button[data-glass-option]';
function optionAt(root: HTMLElement, target: EventTarget | null) {
  const button =
    target instanceof Element
      ? target.closest<HTMLButtonElement>(selector)
      : null;
  return button &&
    root.contains(button) &&
    !button.matches(':disabled,[aria-disabled="true"],[data-disabled]')
    ? button
    : null;
}

/** A short tap is a native click. A continuous drag may end on another
 * enabled choice in this group. Artwork never controls focus or selection. */
export function useSelectionTrack() {
  const start = useRef<{
    id: number;
    button: HTMLButtonElement;
    root: HTMLElement;
  } | null>(null);
  const suppress = useRef<HTMLElement | null>(null);
  return {
    onPointerDown(event: PointerInput<HTMLElement>) {
      if (!event.isPrimary || event.button !== 0) return;
      suppress.current = null;
      const button = optionAt(event.currentTarget, event.target);
      if (!button) return;
      start.current = {
        id: event.pointerId,
        button,
        root: event.currentTarget,
      };
      if (button.hasPointerCapture?.(event.pointerId) === false)
        button.setPointerCapture(event.pointerId);
    },
    onPointerUp(event: PointerInput<HTMLElement>) {
      const from = start.current;
      if (
        !from ||
        from.id !== event.pointerId ||
        from.root !== event.currentTarget
      )
        return;
      start.current = null;
      const choice = optionAt(
        from.root,
        document.elementFromPoint(event.clientX, event.clientY),
      );
      if (choice === from.button) return;
      // Browsers dispatch a compatibility click to the capture target even
      // when released outside it. Consume only that pointer click.
      suppress.current = from.root;
      if (
        choice &&
        !choice.matches(
          '[aria-selected="true"], [aria-checked="true"], [aria-pressed="true"]',
        )
      ) {
        choice.focus({ preventScroll: true });
        choice.click();
      }
    },
    onPointerCancel(event: PointerInput<HTMLElement>) {
      if (start.current?.id === event.pointerId) start.current = null;
    },
    onClickCapture(event: MouseInput<HTMLElement>) {
      if (event.detail === 0 || suppress.current !== event.currentTarget)
        return;
      suppress.current = null;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
