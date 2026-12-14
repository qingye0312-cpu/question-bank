import {useEffect, useLayoutEffect, useRef} from 'react';

export type CanvasTextPart = {text: string; color?: number};

const LIGHT = [
  ['#f1dda7', '#3b2c08'], ['#c9e2f0', '#203a4a'], ['#d8d3ee', '#322b4a'],
  ['#f0cad2', '#4a2530'], ['#c7e5cf', '#20392a'], ['#eadcc0', '#3f3320'],
];
const NO_LINE_START = new Set(Array.from('。，、；：！？）》」』】〉…,.!?;:)]}％%'));

const DARK = [
  ['#5a4925', '#f4e5c2'], ['#253a48', '#d5e8f2'], ['#302b45', '#dfd8f1'],
  ['#3b2730', '#f0c7d2'], ['#24382c', '#c9e5d1'], ['#3a3424', '#ede0c3'],
];

function tokens(text: string): string[] {
  return text.match(/\n|[^\S\n]+|[\u3400-\u9fff]|[^\s\u3400-\u9fff]+/g) || [];
}

export function CanvasText({parts, className = '', ariaLabel = '题目内容', maxLines = 0}: {
  parts: CanvasTextPart[];
  className?: string;
  ariaLabel?: string;
  maxLines?: number;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const width = useRef(0);

  useLayoutEffect(() => {
    const element = canvas.current;
    if (!element) return;
    let frame = 0;

    const draw = () => {
      const css = getComputedStyle(element);
      const box = element.clientWidth || element.parentElement?.clientWidth || 0;
      if (!box) {
        frame = requestAnimationFrame(draw);
        return;
      }
      width.current = box;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const font = css.font || `${css.fontSize} ${css.fontFamily}`;
      const fontSize = Number.parseFloat(css.fontSize) || 16;
      const lineHeight = css.lineHeight === 'normal' ? fontSize * 1.65 : Number.parseFloat(css.lineHeight) || fontSize * 1.6;
      const dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      const palette = dark ? DARK : LIGHT;

      element.width = Math.max(1, Math.round(box * dpr));
      element.height = 1;
      const context = element.getContext('2d');
      if (!context) return;
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      context.font = font;
      context.textBaseline = 'top';
      const maxWidth = Math.max(1, box - 1);

      let line = 0;
      let x = 0;
      let drawn = false;
      let clipped = false;
      const lines: {text: string; x: number; line: number; color?: number}[] = [];
      for (const part of parts) {
        for (const token of tokens(part.text)) {
          if (token === '\n') {
            line += 1;
            x = 0;
            continue;
          }
          const pieces = context.measureText(token).width > maxWidth ? Array.from(token) : [token];
          for (const piece of pieces) {
            const measured = context.measureText(piece).width;
            if (piece.trim() && x > 0 && x + measured > maxWidth && !NO_LINE_START.has(piece)) {
              line += 1;
              x = 0;
            }
            if (maxLines > 0 && line >= maxLines) {
              clipped = true;
              break;
            }
            if (piece.trim() || x > 0) lines.push({text: piece, x, line, color: part.color});
            x += measured;
            drawn = true;
          }
          if (clipped) break;
        }
        if (clipped) break;
      }

      const totalLines = clipped ? maxLines : line + 1;
      const height = Math.max(1, totalLines * lineHeight);
      element.height = Math.round(height * dpr);
      element.style.height = `${height}px`;
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      context.font = font;
      context.textBaseline = 'top';
      context.fillStyle = css.color || (dark ? '#e9f0e9' : '#17251f');
      let lastLine = 0;
      for (const item of lines) {
        if (item.color === undefined) continue;
        const [background, foreground] = palette[item.color % palette.length];
        const metrics = context.measureText(item.text);
        context.fillStyle = background;
        context.fillRect(item.x, item.line * lineHeight, metrics.width, lineHeight);
        context.fillStyle = foreground;
        context.fillText(item.text, item.x, item.line * lineHeight);
        lastLine = item.line;
      }
      for (const item of lines) {
        if (item.color !== undefined) continue;
        context.fillStyle = css.color || (dark ? '#e9f0e9' : '#17251f');
        context.fillText(item.text, item.x, item.line * lineHeight);
        lastLine = item.line;
      }
      if (clipped && lastLine >= 0) {
        const y = (maxLines - 1) * lineHeight;
        context.fillStyle = css.color || (dark ? '#e9f0e9' : '#17251f');
        context.fillText('…', Math.max(0, maxWidth - context.measureText('…').width), y);
      }
      if (!drawn) element.style.height = '0px';
    };

    draw();
    const observer = new ResizeObserver(entries => {
      const next = entries[0]?.contentRect.width || 0;
      if (next && Math.abs(next - width.current) > 0.5) draw();
    });
    observer.observe(element);
    const scheme = window.matchMedia('(prefers-color-scheme: dark)');
    const onScheme = () => draw();
    scheme.addEventListener?.('change', onScheme);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      scheme.removeEventListener?.('change', onScheme);
    };
  }, [parts, maxLines]);

  return <canvas ref={canvas} className={`canvas-text ${className}`} role="img" aria-label={ariaLabel} />;
}
