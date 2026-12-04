import { useEffect, useState } from 'react';

/** 订阅一个媒体查询；用于在窄屏改文案（CSS 改不了 placeholder） */
export function useMediaQuery(query: string): boolean {
  const read = () => (typeof window === 'undefined' ? false : window.matchMedia(query).matches);
  const [matches, setMatches] = useState(read);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia(query);
    const update = () => setMatches(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, [query]);

  return matches;
}

/** CSS owns the responsive thresholds; JavaScript reads the same computed flags. */
function useLayoutFlag(name: string): boolean {
  const read = () => typeof window !== 'undefined' &&
    getComputedStyle(document.documentElement).getPropertyValue(name).trim() === '1';
  const [value, setValue] = useState(read);
  useEffect(() => {
    const update = () => setValue(read());
    update();
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
    };
  }, [name]);
  return value;
}

export function useSinglePaneLayout(): boolean { return useLayoutFlag('--single-layout'); }
export function useDrawerLayout(): boolean { return useLayoutFlag('--drawer-layout'); }
