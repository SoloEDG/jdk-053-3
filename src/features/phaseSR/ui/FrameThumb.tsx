import { useEffect, useRef } from 'react';
import type { GrayImage } from '../lib/types';

/** 把浮点灰度帧绘制到 canvas（缩略图） */
export function FrameThumb({ frame, width = 88, height = 88, className }: {
  frame: GrayImage; width?: number; height?: number; className?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    canvas.width = frame.w;
    canvas.height = frame.h;
    const ctx = canvas.getContext('2d')!;
    const img = ctx.createImageData(frame.w, frame.h);
    for (let i = 0; i < frame.data.length; i++) {
      const g = Math.max(0, Math.min(255, Math.round(frame.data[i] * 255)));
      img.data[i * 4] = g;
      img.data[i * 4 + 1] = g;
      img.data[i * 4 + 2] = g;
      img.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }, [frame]);
  return <canvas ref={ref} className={className} style={{ width, height, imageRendering: 'pixelated' }} />;
}
