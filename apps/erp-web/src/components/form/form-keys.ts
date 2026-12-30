import type { KeyboardEvent } from "react";

/** Where Enter goes: what can be typed or chosen, and the button that saves. */
const STOPS = "input:not([type=hidden], [type=file]), select, textarea, [type=submit]";

/** Whether the keyboard gets there. Read-only fields have nothing to type. */
const canStop = (field: HTMLElement) =>
  field.tabIndex >= 0 && !field.matches(":disabled, [readonly]") && field.checkVisibility();

/**
 * `onKeyDown` of a form: Enter goes to the next field, and from the last one to the button that
 * saves; Ctrl+Enter (or ⌘) saves from anywhere. So one Enter too many never saves half a form. With a
 * single field there is nowhere to go, and Enter saves as in any page.
 */
export function moveWithKeys(event: KeyboardEvent<HTMLFormElement>) {
  const form = event.currentTarget;
  const target = event.target as HTMLElement;
  // `contains`: React also sends here the keys of a dialog opened from the form. `defaultPrevented`:
  // a list took the Enter, to choose. `isComposing`: the keyboard is still writing an accent.
  if (event.key !== "Enter" || event.defaultPrevented || event.nativeEvent.isComposing || !form.contains(target))
    return;
  const submit = form.querySelector<HTMLButtonElement>("[type=submit]");

  if (event.ctrlKey || event.metaKey) {
    event.preventDefault();
    if (!event.repeat && submit && !submit.disabled) form.requestSubmit(submit);
    return;
  }
  if (target.matches("textarea")) return;
  // Held down, it would run through the form and press the button.
  if (event.repeat) return event.preventDefault();
  if (event.shiftKey || event.altKey || !target.matches("input:not([type=file]), select")) return;

  // The other answers of the same question are not the next field, as with Tab.
  const isSibling = (stop: HTMLElement) =>
    target.matches("[type=radio]") &&
    stop.matches("[type=radio]") &&
    stop.getAttribute("name") === target.getAttribute("name");
  const stops = [...form.querySelectorAll<HTMLElement>(STOPS)].filter(
    (stop) => stop === target || (canStop(stop) && !isSibling(stop)),
  );
  if (stops.filter((stop) => stop !== submit).length === 1) return;
  event.preventDefault();
  const next = stops[stops.indexOf(target) + 1];
  next?.focus();
  // As Tab does, so that typing replaces it.
  if (next instanceof HTMLInputElement) next.select();
}
