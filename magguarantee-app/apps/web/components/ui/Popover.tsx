'use client';

// Hand-rolled anchored popover. Consistent with the project's no-Radix
// primitive policy (see Sheet.tsx / Dialog.tsx) — docs/14 § Phase 5 names
// shadcn `<Popover>`, but the codebase deliberately hand-rolls portal-based
// primitives to keep the dep set lean. This file fills that role: a portal
// panel positioned under an anchor element, closing on outside-click and
// Escape, with the trigger width exposed as a CSS var so callers can match it.
//
// Deviation logged in the web-agent report.
//
// docs/14 §26.6 (docs/41 stage 3) — additive: the panel is measured against
// `window.visualViewport` (the phone keyboard shrinks it, not the window), it
// opens UPWARD when the room below the anchor is under 240 px and the room
// above is larger (`popoverPlacement.ts`), and the room on the chosen side is
// exposed as `--popover-available-height` for panels that cap their height
// (`max-h-[var(--popover-available-height)]` — `<SearchSelect>`). Panels that
// do not read the variable are unaffected by it. `onOpenChange` also gets the
// close reason (`'escape'` / `'outside'`) — callers that ignore it keep working.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

import { cn } from '@/lib/utils';

import { popoverPlacement, type PopoverSide } from './popoverPlacement';

/** Why the popover closed itself: Escape, or a pointerdown outside the anchor and the panel. */
export type PopoverCloseReason = 'escape' | 'outside';

interface PopoverCtx {
  open: boolean;
  setOpen: (open: boolean, reason?: PopoverCloseReason) => void;
  anchorRef: React.RefObject<HTMLElement | null>;
  contentRef: React.RefObject<HTMLDivElement | null>;
}

const PopoverContext = createContext<PopoverCtx | null>(null);

function usePopover(): PopoverCtx {
  const ctx = useContext(PopoverContext);
  if (!ctx) throw new Error('Popover parts must be used inside <Popover>');
  return ctx;
}

export interface PopoverProps {
  open: boolean;
  /** `reason` is set when the popover closes itself (Escape / outside pointerdown). */
  onOpenChange: (open: boolean, reason?: PopoverCloseReason) => void;
  children: ReactNode;
}

export function Popover({ open, onOpenChange, children }: PopoverProps) {
  const anchorRef = useRef<HTMLElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const value = useMemo<PopoverCtx>(
    () => ({ open, setOpen: onOpenChange, anchorRef, contentRef }),
    [open, onOpenChange],
  );
  return (
    <PopoverContext.Provider value={value}>{children}</PopoverContext.Provider>
  );
}

/**
 * Registers its single child element as the popover anchor. The child is
 * expected to be the interactive trigger (a `<button>`). We attach a ref to
 * it via a wrapping fragment is not possible — so callers pass the trigger as
 * `children` and we measure its DOM node via a wrapper `<div className="contents">`.
 */
export function PopoverAnchor({ children }: { children: ReactNode }) {
  const { anchorRef } = usePopover();
  const setRef = useCallback(
    (node: HTMLDivElement | null) => {
      // `display: contents` wrapper is transparent to layout; we measure the
      // first element child as the real anchor.
      anchorRef.current = (node?.firstElementChild as HTMLElement) ?? node;
    },
    [anchorRef],
  );
  return (
    <div ref={setRef} className="contents">
      {children}
    </div>
  );
}

export interface PopoverContentProps {
  className?: string;
  children?: ReactNode;
  /** Gap between the anchor and the panel, in px. */
  sideOffset?: number;
  /**
   * Horizontal alignment of the panel relative to the anchor.
   * `'start'` (default) pins the panel's left edge to the anchor's left edge;
   * `'end'` pins the panel's right edge to the anchor's right edge so a
   * right-aligned trigger (e.g. a row-actions kebab in a table's last column)
   * opens leftwards and never spills past the viewport's right edge.
   */
  align?: 'start' | 'end';
}

export function PopoverContent({
  className,
  children,
  sideOffset = 4,
  align = 'start',
}: PopoverContentProps) {
  const { open, setOpen, anchorRef, contentRef } = usePopover();
  const [mounted, setMounted] = useState(false);
  const [pos, setPos] = useState<{
    top?: number;
    bottom?: number;
    left?: number;
    right?: number;
    width: number;
    side: PopoverSide;
    availableHeight: number;
  } | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  // Position the panel under (or, short of room, over) the anchor. Re-measure
  // on open and on scroll / resize of the window and of the visual viewport
  // (the phone keyboard), so it tracks the trigger.
  useLayoutEffect(() => {
    if (!open) return;
    const vv = window.visualViewport;
    const measure = () => {
      const anchor = anchorRef.current;
      if (!anchor) return;
      const r = anchor.getBoundingClientRect();
      const viewTop = vv ? vv.offsetTop : 0;
      const viewBottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
      const { side, availableHeight } = popoverPlacement({
        anchorTop: r.top,
        anchorBottom: r.bottom,
        viewTop,
        viewBottom,
        sideOffset,
      });
      setPos({
        // `position: fixed` counts from the layout viewport: opening upward
        // pins the panel's bottom edge `sideOffset` above the anchor.
        ...(side === 'top'
          ? { bottom: document.documentElement.clientHeight - r.top + sideOffset }
          : { top: r.bottom + sideOffset }),
        width: r.width,
        side,
        availableHeight,
        ...(align === 'end'
          ? { right: window.innerWidth - r.right }
          : { left: r.left }),
      });
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    vv?.addEventListener('resize', measure);
    vv?.addEventListener('scroll', measure);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
      vv?.removeEventListener('resize', measure);
      vv?.removeEventListener('scroll', measure);
    };
  }, [open, sideOffset, align, anchorRef]);

  // Outside-click + Escape close.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (
        contentRef.current?.contains(target) ||
        anchorRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false, 'outside');
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false, 'escape');
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open, setOpen, anchorRef, contentRef]);

  if (!mounted || !open || !pos) return null;

  return createPortal(
    <div
      ref={contentRef}
      role="presentation"
      data-side={pos.side}
      style={{
        position: 'fixed',
        ...(pos.top != null ? { top: pos.top } : {}),
        ...(pos.bottom != null ? { bottom: pos.bottom } : {}),
        ...(pos.left != null ? { left: pos.left } : {}),
        ...(pos.right != null ? { right: pos.right } : {}),
        // `--radix-popover-trigger-width` is referenced by docs/14 § Phase 5
        // so MultiSelect can size the panel to the trigger; we expose the
        // same custom-property name for spec compatibility.
        ['--radix-popover-trigger-width' as string]: `${pos.width}px`,
        // docs/14 §26.6 — the room on the chosen side (− 8 px margin).
        ['--popover-available-height' as string]: `${pos.availableHeight}px`,
      }}
      className={cn(
        'z-50 rounded border border-border bg-card shadow-card',
        'animate-modal-pop',
        className,
      )}
    >
      {children}
    </div>,
    document.body,
  );
}
