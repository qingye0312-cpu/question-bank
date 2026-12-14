import {memo, useLayoutEffect, useRef, useState} from 'react';

export type CanvasTextPart = {text: string; color?: number};

type Line = {text: string; x: number; line: number; color?: number; link?: boolean};
type CanvasLink = {href: string; x: number; y: number; width: number; height: number};
type Layout = {
  lines: Line[];
  lineHeight: number;
  width: number;
  height: number;
  font: string;
  color: string;
  maxLines: number;
  clipped: boolean;
  links: CanvasLink[];
};

const LIGHT = [
  ['#f1dda7', '#3b2c08'], ['#c9e2f0', '#203a4a'], ['#d8d3ee', '#322b4a'],
  ['#f0cad2', '#4a2530'], ['#c7e5cf', '#20392a'], ['#eadcc0', '#3f3320'],
];
const DARK = [
  ['#5a4925', '#f4e5c2'], ['#253a48', '#d5e8f2'], ['#302b45', '#dfd8f1'],
  ['#3b2730', '#f0c7d2'], ['#24382c', '#c9e5d1'], ['#3a3424', '#ede0c3'],
];
const NO_LINE_START = new Set(Array.from('。，、；：！？）》」』】〉…,.!?;:)]}％%'));
const TOP_PADDING = 3;
const BOTTOM_PADDING = 3;

function tokens(text: string): string[] {
  return text.match(/\n|[^\S\n]+|[\u3400-\u9fff]|[^\s\u3400-\u9fff]+/g) || [];
}

function mergeLinks(links: CanvasLink[]): CanvasLink[] {
  const result: CanvasLink[] = [];
  for (const link of [...links].sort((a, b) => a.href.localeCompare(b.href) || a.y - b.y || a.x - b.x)) {
    const previous = result[result.length - 1];
    if (previous && previous.href === link.href && Math.abs(previous.y - link.y) < 0.5 && link.x <= previous.x + previous.width + 0.75) {
      previous.width = Math.max(previous.width, link.x + link.width - previous.x);
    } else {
      result.push({...link});
    }
  }
  return result;
}

function computeLayout(element: HTMLCanvasElement, parts: CanvasTextPart[], maxLines: number): Layout | null {
  const box = element.clientWidth || element.parentElement?.clientWidth || 0;
  if (!box) return null;
  const css = getComputedStyle(element);
  const fontSize = Number.parseFloat(css.fontSize) || 16;
  const lineHeight = css.lineHeight === 'normal' ? fontSize * 1.65 : Number.parseFloat(css.lineHeight) || fontSize * 1.6;
  const font = css.font || `${css.fontSize} ${css.fontFamily}`;
  const maxWidth = Math.max(1, box - 1);
  const context = element.getContext('2d');
  if (!context) return null;
  context.font = font;
  let line = 0;
  let x = 0;
  let clipped = false;
  const lines: Line[] = [];
  const links: CanvasLink[] = [];
  for (const part of parts) {
    for (const token of tokens(part.text)) {
      if (token === '\n') {
        line += 1;
        x = 0;
        continue;
      }
      const linkMatch = token.match(/https?:\/\/[^\s）)】\]，。；;]+/);
      const href = linkMatch?.[0];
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
        if (piece.trim() || x > 0) lines.push({text: piece, x, line, color: part.color, link: !!href});
        if (href) links.push({href, x, y: TOP_PADDING + line * lineHeight, width: measured, height: lineHeight});
        x += measured;
      }
      if (clipped) break;
    }
    if (clipped) break;
  }
  const visibleLines = clipped ? maxLines : line + 1;
  return {
    lines,
    lineHeight,
    width: box,
    // Keep breathing room above/below the glyph box so fallback CJK fonts
    // never look clipped at the first or last line.
    height: Math.max(1, visibleLines * lineHeight + TOP_PADDING + BOTTOM_PADDING),
    font,
    color: css.color || '#17251f',
    maxLines,
    clipped,
    links: mergeLinks(links),
  };
}

function paint(element: HTMLCanvasElement, layout: Layout): void {
  if (!layout || !Array.isArray(layout.lines)) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const height = layout.height;
  element.width = Math.max(1, Math.round(layout.width * dpr));
  element.height = Math.max(1, Math.round(height * dpr));
  element.style.height = `${height}px`;
  const context = element.getContext('2d');
  if (!context) return;
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.font = layout.font;
  context.textBaseline = 'top';
  const dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const palette = dark ? DARK : LIGHT;
  for (const item of layout.lines) {
    if (item.color === undefined || item.color < 0) continue;
    const [background, foreground] = palette[item.color % palette.length];
    const metrics = context.measureText(item.text);
    context.fillStyle = background;
    context.fillRect(item.x, TOP_PADDING + item.line * layout.lineHeight, metrics.width, layout.lineHeight);
    context.fillStyle = foreground;
    context.fillText(item.text, item.x, TOP_PADDING + item.line * layout.lineHeight);
  }
  for (const item of layout.lines) {
    if (item.color !== undefined && item.color >= 0) continue;
    context.fillStyle = layout.color;
    const y = TOP_PADDING + item.line * layout.lineHeight;
    context.fillText(item.text, item.x, y);
    if (item.link) {
      const metrics = context.measureText(item.text);
      context.fillRect(item.x, y + layout.lineHeight - 2, metrics.width, 1);
    }
  }
  if (layout.clipped && layout.maxLines > 0) {
    context.fillStyle = layout.color;
    context.fillText('…', Math.max(0, layout.width - 1 - context.measureText('…').width), TOP_PADDING + (layout.maxLines - 1) * layout.lineHeight);
  }
}

let visibilityObserver: IntersectionObserver | undefined;
const visibilityCallbacks = new Map<Element, (visible: boolean) => void>();
function watchVisibility(element: Element, callback: (visible: boolean) => void): void {
  if (!visibilityObserver) {
    visibilityObserver = new IntersectionObserver(entries => {
      for (const entry of entries) visibilityCallbacks.get(entry.target)?.(entry.isIntersecting);
    }, {root: null, rootMargin: '300px 0px', threshold: 0});
  }
  visibilityCallbacks.set(element, callback);
  visibilityObserver.observe(element);
}
function unwatchVisibility(element: Element): void {
  visibilityCallbacks.delete(element);
  visibilityObserver?.unobserve(element);
}

const resizeCallbacks = new Set<() => void>();
let resizeBound = false;
function onWindowResize(): void {
  resizeCallbacks.forEach(callback => callback());
}
function watchResize(callback: () => void): () => void {
  resizeCallbacks.add(callback);
  if (!resizeBound) {
    window.addEventListener('resize', onWindowResize);
    resizeBound = true;
  }
  return () => {
    resizeCallbacks.delete(callback);
    if (!resizeCallbacks.size && resizeBound) {
      window.removeEventListener('resize', onWindowResize);
      resizeBound = false;
    }
  };
}

function partsEqual(left: CanvasTextPart[], right: CanvasTextPart[]): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index].text !== right[index].text || left[index].color !== right[index].color) return false;
  }
  return true;
}

function CanvasTextImpl({parts, className = '', ariaLabel = '题目内容', maxLines = 0, lazy = false, linkify = false}: {
  parts: CanvasTextPart[];
  className?: string;
  ariaLabel?: string;
  maxLines?: number;
  lazy?: boolean;
  linkify?: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const layout = useRef<Layout | null>(null);
  const [links, setLinks] = useState<CanvasLink[]>([]);
  const visible = useRef(!lazy);

  useLayoutEffect(() => {
    const element = canvas.current;
    if (!element) return;
    let active = true;
    let frame = 0;
    let resizeTimer = 0;

    const render = (force = false) => {
      if (!active) return;
      const next = computeLayout(element, parts, maxLines);
      if (!next) {
        frame = requestAnimationFrame(() => render(force));
        return;
      }
      layout.current = next;
      if (linkify) setLinks(next.links);
      if (lazy && !visible.current) {
        element.width = 1;
        element.height = 1;
        element.style.height = `${next.height}px`;
        return;
      }
      paint(element, next);
    };

    const clear = () => {
      element.width = 1;
      element.height = 1;
      const next = layout.current;
      if (next) element.style.height = `${next.height}px`;
    };

    render();

    if (lazy) {
      watchVisibility(element, isVisible => {
        visible.current = isVisible;
        if (isVisible) render();
        else clear();
      });
      const unwatch = watchResize(() => {
        window.clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(() => render(), 80);
      });
      return () => {
        active = false;
        cancelAnimationFrame(frame);
        window.clearTimeout(resizeTimer);
        unwatch();
        unwatchVisibility(element);
      };
    }

    const observer = new ResizeObserver(entries => {
      const next = entries[0]?.contentRect.width || 0;
      if (next && Math.abs(next - (layout.current?.width || 0)) > 0.5) render();
    });
    observer.observe(element);
    const scheme = window.matchMedia('(prefers-color-scheme: dark)');
    const onScheme = () => render();
    scheme.addEventListener?.('change', onScheme);
    return () => {
      active = false;
      cancelAnimationFrame(frame);
      observer.disconnect();
      scheme.removeEventListener?.('change', onScheme);
    };
  }, [parts, maxLines, lazy, linkify]);

  return <span className="canvas-text-wrap">
    <canvas ref={canvas} className={`canvas-text ${className}`} role="img" aria-label={ariaLabel}/>
    {linkify && links.map((link, index) => <a key={`${link.href}-${index}`} href={link.href} target="_blank" rel="noreferrer noopener" title={link.href}
      aria-label={`打开链接 ${link.href}`} style={{left: link.x, top: link.y, width: link.width, height: link.height}}/>)}
  </span>;
}

export const CanvasText = memo(CanvasTextImpl, (previous, next) => previous.className === next.className
  && previous.ariaLabel === next.ariaLabel
  && previous.maxLines === next.maxLines
  && previous.lazy === next.lazy
  && previous.linkify === next.linkify
  && partsEqual(previous.parts, next.parts));
