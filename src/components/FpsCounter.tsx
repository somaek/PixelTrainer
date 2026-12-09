/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useRef } from 'react';

interface FpsCounterProps {
  visible: boolean;
}

/**
 * Ultra-lightweight framerate readout anchored to the bottom-right corner.
 * Updates DOM text directly every ~350ms so it causes zero React re-renders per frame,
 * and stops its rAF loop completely when hidden.
 */
export const FpsCounter: React.FC<FpsCounterProps> = ({ visible }) => {
  const valueRef = useRef<HTMLSpanElement | null>(null);
  const dotRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    if (!visible) return;
    let rafId = 0;
    let frames = 0;
    let lastSampleTime = performance.now();

    const tick = (now: number) => {
      frames += 1;
      const elapsed = now - lastSampleTime;
      if (elapsed >= 350) {
        const fps = Math.round((frames * 1000) / elapsed);
        if (valueRef.current) {
          valueRef.current.textContent = `${fps} FPS`;
          valueRef.current.style.color =
            fps >= 50 ? '#6ee7b7' : fps >= 30 ? '#fcd34d' : '#fca5a5';
        }
        if (dotRef.current) {
          dotRef.current.style.backgroundColor =
            fps >= 50 ? '#34d399' : fps >= 30 ? '#fbbf24' : '#f87171';
        }
        frames = 0;
        lastSampleTime = now;
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [visible]);

  if (!visible) return null;

  return (
    <div
      data-testid="fps-counter"
      aria-label="Framerate indicator"
      title="Framerate (press F to toggle)"
      className="pointer-events-none fixed bottom-2 right-2.5 z-[60] flex items-center gap-1.5 px-1.5 py-0.5 rounded bg-slate-950/75 border border-white/15 font-mono text-[10px] font-bold tracking-tight tabular-nums shadow-sm select-none"
    >
      <span
        ref={dotRef}
        className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0"
      />
      <span ref={valueRef} className="text-emerald-300">
        -- FPS
      </span>
    </div>
  );
};
