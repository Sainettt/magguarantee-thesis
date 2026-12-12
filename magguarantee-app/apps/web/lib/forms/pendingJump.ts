// «Do uzupełnienia» → jump to the field in the edit form (docs/14 §19.11.7).
//
// A badge-button (§19.11.5) opens one of the four edit forms with
// `focusPendingField` — a pendable key, or `'first'`. Every field that was
// pending when the form opened carries `data-pending-anchor={key}` on its
// wrapper (label + badge + control, `<FormItem>`). Two frames after the open
// the form:
//   1. picks the ANCHOR — the requested key's, else the first anchor in
//      document order (decision 11), else nothing (the form stays as it opened);
//   2. picks the FOCUS TARGET inside it — `[data-jump-target]`, else the first
//      focusable descendant that is not inside a `<label>`;
//   3. scrolls the anchor to the middle of the form body, focuses the target
//      and rings the anchor (decision 16) — 1.5 s, or until focus leaves the
//      anchor under `prefers-reduced-motion`.
//
// The decisions are pure (`choosePendingAnchor`, `chooseJumpTarget`,
// `pendingHighlightPlan`, `pendingScrollOptions`); the DOM layer below them is
// thin and takes its clock / frames / media query from `PendingJumpEnv`, so the
// web vitest (node, no DOM) pins all of it against minimal fakes —
// `pendingJump.test.ts`. React glue: `usePendingJump.ts`.

/** A pendable key of the form's entity, or `'first'` — the first marked field in form order. */
export type PendingJumpRequest = string | 'first';

export const PENDING_JUMP_FIRST = 'first';

export const PENDING_ANCHOR_ATTR = 'data-pending-anchor';
export const PENDING_ANCHOR_SELECTOR = '[data-pending-anchor]';
export const JUMP_TARGET_SELECTOR = '[data-jump-target]';
/** §19.11.7 «Фокус» — what counts as focusable inside an anchor. */
export const JUMP_FOCUSABLE_SELECTOR =
  'input:not([type=hidden]), select, textarea, button, [tabindex="0"]';

// Decision 16 — `rounded-md ring-2 ring-warning/50 ring-offset-2 ring-offset-card
// transition-shadow duration-300` on the anchor. Split so the ring can fade out
// while the shape and the transition are still on.
export const PENDING_JUMP_SHAPE_CLASSES = ['rounded-md'] as const;
export const PENDING_JUMP_RING_CLASSES = [
  'ring-2',
  'ring-warning/50',
  'ring-offset-2',
  'ring-offset-card',
] as const;
export const PENDING_JUMP_TRANSITION_CLASSES = ['transition-shadow', 'duration-300'] as const;
/** The ring stays this long (motion allowed). */
export const PENDING_JUMP_RING_MS = 1500;
/** `duration-300` — the fade-out of the ring before the shape / transition go. */
export const PENDING_JUMP_FADE_MS = 300;

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

// ─── Anchors in the forms ────────────────────────────────

/**
 * `data-pending-anchor` of a field: its key when the key is one of
 * `anchorKeys` — the record's marks (`pendingKeysOf`; the carrier:
 * `carrierEditTolerated`), `[]` in create — else nothing. Tied to the mark,
 * not to the value: the attribute stays when the badge goes out after input.
 */
export function pendingAnchorFor(
  anchorKeys: readonly string[],
): (key: string) => string | undefined {
  return (key) => (anchorKeys.includes(key) ? key : undefined);
}

// ─── Pure decisions ──────────────────────────────────────

/**
 * The anchor to jump to: the one of the requested key, else the first in
 * DOCUMENT order (`anchors` must be in it — `querySelectorAll` is), else
 * `null`. A key without an anchor (rates the viewer may not read, a field not
 * rendered) falls back to the first, as `'first'` does.
 */
export function choosePendingAnchor<A>(
  anchors: readonly A[],
  keyOf: (anchor: A) => string | null,
  request: PendingJumpRequest,
): A | null {
  if (request !== PENDING_JUMP_FIRST) {
    const exact = anchors.find((anchor) => keyOf(anchor) === request);
    if (exact !== undefined) return exact;
  }
  return anchors[0] ?? null;
}

/**
 * The element to focus inside an anchor: the one marked `data-jump-target`,
 * else the first of `focusables` (document order) that is not inside a
 * `<label>`, else `null`.
 */
export function chooseJumpTarget<E>(
  marked: E | null,
  focusables: readonly E[],
  insideLabel: (element: E) => boolean,
): E | null {
  if (marked !== null) return marked;
  return focusables.find((element) => !insideLabel(element)) ?? null;
}

export type PendingHighlightRelease =
  /** Ring off after `ringMs`, then shape + transition off `fadeMs` later. */
  | { kind: 'timer'; ringMs: number; fadeMs: number }
  /** Everything off when focus leaves the anchor. */
  | { kind: 'focusout' };

export interface PendingHighlightPlan {
  /** Put on the anchor at the jump. */
  classes: readonly string[];
  /** Taken off first when the release is a timer (the rest go `fadeMs` later). */
  ringClasses: readonly string[];
  release: PendingHighlightRelease;
}

/**
 * Decision 16: the ring with a 300 ms transition for 1.5 s; under
 * `prefers-reduced-motion` no transition and the ring stays until focus leaves
 * the anchor. Nothing focused (no target found) → the timer either way: a
 * focusout that never comes would leave the ring on for good.
 */
export function pendingHighlightPlan(
  reducedMotion: boolean,
  focused: boolean,
): PendingHighlightPlan {
  if (reducedMotion) {
    return {
      classes: [...PENDING_JUMP_SHAPE_CLASSES, ...PENDING_JUMP_RING_CLASSES],
      ringClasses: PENDING_JUMP_RING_CLASSES,
      release: focused
        ? { kind: 'focusout' }
        : { kind: 'timer', ringMs: PENDING_JUMP_RING_MS, fadeMs: 0 },
    };
  }
  return {
    classes: [
      ...PENDING_JUMP_SHAPE_CLASSES,
      ...PENDING_JUMP_RING_CLASSES,
      ...PENDING_JUMP_TRANSITION_CLASSES,
    ],
    ringClasses: PENDING_JUMP_RING_CLASSES,
    release: { kind: 'timer', ringMs: PENDING_JUMP_RING_MS, fadeMs: PENDING_JUMP_FADE_MS },
  };
}

/** §19.11.7 «Прокрутка» — the anchor to the middle of the form body. */
export function pendingScrollOptions(reducedMotion: boolean): ScrollIntoViewOptions {
  return { block: 'center', behavior: reducedMotion ? 'auto' : 'smooth' };
}

// ─── Thin DOM layer ──────────────────────────────────────

/** Frames, timers and the motion preference — `window` in the app, fakes in tests. */
export interface PendingJumpEnv {
  reducedMotion: () => boolean;
  requestFrame: (callback: () => void) => number;
  cancelFrame: (handle: number) => void;
  setTimer: (callback: () => void, ms: number) => number;
  clearTimer: (handle: number) => void;
}

export function browserPendingJumpEnv(win: Window): PendingJumpEnv {
  return {
    reducedMotion: () =>
      typeof win.matchMedia === 'function' && win.matchMedia(REDUCED_MOTION_QUERY).matches,
    requestFrame: (callback) => win.requestAnimationFrame(() => callback()),
    cancelFrame: (handle) => win.cancelAnimationFrame(handle),
    setTimer: (callback, ms) => win.setTimeout(callback, ms),
    clearTimer: (handle) => win.clearTimeout(handle),
  };
}

export interface PendingJump {
  anchor: HTMLElement;
  /** `null` — nothing focusable in the anchor (the scroll and ring still happen). */
  target: HTMLElement | null;
}

/** `element` sits in a `<label>` that is part of the anchor (an option tile, a checkbox row). */
export function isInsideLabel(element: Element, anchor: Element): boolean {
  const label = element.closest('label');
  return label !== null && anchor.contains(label);
}

/** The anchor and the focus target for `request` inside `container` (the `<form>`). */
export function findPendingJump(
  container: ParentNode,
  request: PendingJumpRequest,
): PendingJump | null {
  const anchors = Array.from(container.querySelectorAll<HTMLElement>(PENDING_ANCHOR_SELECTOR));
  const anchor = choosePendingAnchor(
    anchors,
    (element) => element.getAttribute(PENDING_ANCHOR_ATTR),
    request,
  );
  if (anchor === null) return null;
  const target = chooseJumpTarget(
    anchor.querySelector<HTMLElement>(JUMP_TARGET_SELECTOR),
    Array.from(anchor.querySelectorAll<HTMLElement>(JUMP_FOCUSABLE_SELECTOR)),
    (element) => isInsideLabel(element, anchor),
  );
  return { anchor, target };
}

/**
 * `onOpenAutoFocus` of the form dialog: hold the dialog's own first-field focus
 * only when the jump has somewhere to go — no request, or no anchor at all,
 * and the form opens exactly as without the prop.
 */
export function shouldHoldOpenAutoFocus(
  container: ParentNode | null,
  request: PendingJumpRequest | undefined,
): boolean {
  if (request === undefined || container === null) return false;
  return findPendingJump(container, request) !== null;
}

/**
 * Rings `anchor` per `plan`. Classes the anchor already had are left alone.
 * Returns the stop (idempotent): classes off, timers and listener dropped.
 */
export function startPendingHighlight(
  anchor: HTMLElement,
  plan: PendingHighlightPlan,
  env: Pick<PendingJumpEnv, 'setTimer' | 'clearTimer'>,
): () => void {
  const added = plan.classes.filter((name) => !anchor.classList.contains(name));
  anchor.classList.add(...added);
  const takeOff = (names: readonly string[]) => {
    const own = names.filter((name) => added.includes(name));
    if (own.length > 0) anchor.classList.remove(...own);
  };

  const timers: number[] = [];
  let onFocusOut: ((event: FocusEvent) => void) | null = null;
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    for (const handle of timers) env.clearTimer(handle);
    if (onFocusOut !== null) anchor.removeEventListener('focusout', onFocusOut);
    takeOff(added);
  };

  if (plan.release.kind === 'focusout') {
    onFocusOut = (event) => {
      // Moving inside the anchor (Tak → Nie) keeps the ring.
      if (anchor.contains(event.relatedTarget as Node | null)) return;
      stop();
    };
    anchor.addEventListener('focusout', onFocusOut);
  } else {
    const { ringMs, fadeMs } = plan.release;
    timers.push(env.setTimer(() => takeOff(plan.ringClasses), ringMs));
    timers.push(env.setTimer(stop, ringMs + fadeMs));
  }
  return stop;
}

/**
 * Scroll, focus, ring. `preventScroll` — a plain `focus()` would snap the body
 * to the control at once and cut the smooth scroll short. Returns the
 * highlight's stop.
 */
export function performPendingJump(jump: PendingJump, env: PendingJumpEnv): () => void {
  const reduced = env.reducedMotion();
  jump.anchor.scrollIntoView(pendingScrollOptions(reduced));
  jump.target?.focus({ preventScroll: true });
  return startPendingHighlight(
    jump.anchor,
    pendingHighlightPlan(reduced, jump.target !== null),
    env,
  );
}

/**
 * The jump, two animation frames after the open (after `modal-in` started and
 * the fields mounted — the precedent is `form.setFocus('plannerId')` in
 * `VehicleFormDialog`). `getContainer` is read then, not now. Returns the
 * cancel for a close: pending frames dropped, the ring taken off.
 */
export function schedulePendingJump(
  getContainer: () => ParentNode | null,
  request: PendingJumpRequest,
  env: PendingJumpEnv,
): () => void {
  let frame: number | null = null;
  let stopHighlight: (() => void) | null = null;
  frame = env.requestFrame(() => {
    frame = env.requestFrame(() => {
      frame = null;
      const container = getContainer();
      const jump = container === null ? null : findPendingJump(container, request);
      if (jump !== null) stopHighlight = performPendingJump(jump, env);
    });
  });
  return () => {
    if (frame !== null) env.cancelFrame(frame);
    frame = null;
    stopHighlight?.();
  };
}
