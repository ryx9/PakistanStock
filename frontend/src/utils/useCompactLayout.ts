import { useEffect, useState } from 'react';

export function useCompactLayout(breakpointPx = 640): boolean {
  const [compact, setCompact] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < breakpointPx : false
  );

  useEffect(() => {
    const onResize = () => {
      setCompact(window.innerWidth < breakpointPx);
    };
    window.addEventListener('resize', onResize, { passive: true });
    return () => window.removeEventListener('resize', onResize);
  }, [breakpointPx]);

  return compact;
}
