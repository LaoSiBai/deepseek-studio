import { useLayoutEffect, useRef, type AnimationEvent } from 'react';

/** Keep the indicator attached to the selected control, including after a resize. */
export function useSlidingIndicator(active: string) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const group = ref.current;
    if (!group) return;
    const update = () => {
      const button = group.querySelector<HTMLElement>('button.is-active');
      if (!button) return;
      group.style.setProperty('--indicator-x', `${button.offsetLeft}px`);
      group.style.setProperty('--indicator-width', `${button.offsetWidth}px`);
    };
    update();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(group);
    group.querySelectorAll('button').forEach((button) => observer?.observe(button));
    window.addEventListener('resize', update);
    const frame = requestAnimationFrame(() => group.classList.add('is-measured'));
    return () => { observer?.disconnect(); window.removeEventListener('resize', update); cancelAnimationFrame(frame); };
  }, [active]);
  return ref;
}

/** Preserve direction through unrelated updates such as incoming stream chunks. */
export function useMotionDirection<T extends string>(value: T, order: readonly T[]) {
  const previous = useRef(value);
  const direction = useRef<'forward' | 'backward' | undefined>(undefined);
  if (previous.current !== value) {
    direction.current = order.indexOf(value) > order.indexOf(previous.current) ? 'forward' : 'backward';
    previous.current = value;
  }
  return direction.current;
}

/** A streamed update or a later mode switch must not replay an item's entrance. */
export function finishMotionEntry(event: AnimationEvent<HTMLElement>) {
  if (event.target === event.currentTarget && (event.animationName === 'ds-motion-rise' || event.animationName === 'ds-motion-fade')) {
    event.currentTarget.dataset.motionComplete = 'true';
  }
}
