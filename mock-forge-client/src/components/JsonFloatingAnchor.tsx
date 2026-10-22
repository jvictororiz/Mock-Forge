import React, { useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { computeJsonFloatingPlacement, findJsonScrollParent } from '../utils/jsonFloatingPosition';

const FLOATING_Z_INDEX = 1000;

const HIDDEN_STYLE: React.CSSProperties = {
  position: 'fixed',
  top: -9999,
  left: -9999,
  zIndex: FLOATING_Z_INDEX,
  visibility: 'hidden',
  pointerEvents: 'none',
};

function sameAnchorStyle(current: React.CSSProperties, next: React.CSSProperties): boolean {
  return current.top === next.top
    && current.bottom === next.bottom
    && current.right === next.right
    && current.visibility === next.visibility;
}

export function JsonFloatingAnchor({
  containerRef,
  placement,
  inset = 12,
  active = true,
  children,
}: {
  containerRef: React.RefObject<HTMLElement>;
  placement: 'top' | 'bottom';
  inset?: number;
  active?: boolean;
  children: React.ReactNode;
}) {
  const [style, setStyle] = useState<React.CSSProperties>(HIDDEN_STYLE);

  useLayoutEffect(() => {
    if (!active) {
      setStyle((current) => (sameAnchorStyle(current, HIDDEN_STYLE) ? current : HIDDEN_STYLE));
      return;
    }

    let setupFrame = 0;
    let observer: ResizeObserver | null = null;
    let scrollParent: HTMLElement | null = null;

    const updatePosition = () => {
      const container = containerRef.current;
      if (!container) return;

      const viewportRect = scrollParent
        ? scrollParent.getBoundingClientRect()
        : {
            top: 0,
            left: 0,
            right: window.innerWidth,
            bottom: window.innerHeight,
          };
      const nextPlacement = computeJsonFloatingPlacement(
        container.getBoundingClientRect(),
        viewportRect,
        placement,
        inset,
      );
      const next: React.CSSProperties = !nextPlacement.visible
        ? HIDDEN_STYLE
        : {
            position: 'fixed',
            ...(nextPlacement.top !== undefined ? { top: nextPlacement.top } : {}),
            ...(nextPlacement.bottom !== undefined ? { bottom: nextPlacement.bottom } : {}),
            right: nextPlacement.right,
            zIndex: FLOATING_Z_INDEX,
            visibility: 'visible',
            pointerEvents: 'auto',
          };

      setStyle((current) => (sameAnchorStyle(current, next) ? current : next));
    };

    const setup = () => {
      const container = containerRef.current;
      if (!container) {
        setupFrame = window.requestAnimationFrame(setup);
        return;
      }

      scrollParent = findJsonScrollParent(container);
      updatePosition();
      scrollParent?.addEventListener('scroll', updatePosition, { passive: true });
      window.addEventListener('resize', updatePosition);

      observer = new ResizeObserver(updatePosition);
      observer.observe(container);
      if (scrollParent) observer.observe(scrollParent);
    };

    setup();

    return () => {
      window.cancelAnimationFrame(setupFrame);
      scrollParent?.removeEventListener('scroll', updatePosition);
      window.removeEventListener('resize', updatePosition);
      observer?.disconnect();
    };
  }, [active, containerRef, placement, inset]);

  return createPortal(
    <div style={style}>
      {children}
    </div>,
    document.body,
  );
}
