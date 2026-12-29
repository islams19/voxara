/**
 * Stage canvas: drifting particles + a radial voice spectrum that reacts to
 * the real loudness envelope of the generated audio.
 */

interface Rgb {
  r: number;
  g: number;
  b: number;
}

interface Particle {
  x: number;
  y: number;
  depth: number;
  size: number;
  phase: number;
  speed: number;
}

const TAU = Math.PI * 2;

function hexToRgb(hex: string): Rgb {
  const value = hex.replace('#', '');
  const full = value.length === 3 ? value.split('').map((c) => c + c).join('') : value;
  const num = Number.parseInt(full, 16);
  if (!Number.isFinite(num)) return { r: 255, g: 255, b: 255 };
  return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
}

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return {
    r: Math.round(a.r + (b.r - a.r) * t),
    g: Math.round(a.g + (b.g - a.g) * t),
    b: Math.round(a.b + (b.b - a.b) * t),
  };
}

function rgba(c: Rgb, alpha: number): string {
  return `rgba(${c.r}, ${c.g}, ${c.b}, ${alpha.toFixed(3)})`;
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

export class StageVisualizer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly reducedMotion: boolean;
  private readonly particles: Particle[] = [];
  private readonly resizeObserver: ResizeObserver | null = null;
  private accentA: Rgb = hexToRgb('#ff9270');
  private accentB: Rgb = hexToRgb('#ffd166');
  private width = 0;
  private height = 0;
  private dpr = 1;

  constructor(canvas: HTMLCanvasElement, stage: HTMLElement, reducedMotion: boolean) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: true });
    this.reducedMotion = reducedMotion;

    const rand = seededRandom(0x5eed1234);
    for (let i = 0; i < 42; i++) {
      this.particles.push({
        x: rand(),
        y: rand(),
        depth: 0.25 + rand() * 0.75,
        size: 0.7 + rand() * 1.7,
        phase: rand() * TAU,
        speed: 0.5 + rand() * 1.4,
      });
    }

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(stage);
    }
    this.resize();
  }

  setAccent(colorA: string, colorB: string): void {
    this.accentA = hexToRgb(colorA);
    this.accentB = hexToRgb(colorB);
  }

  resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const width = Math.max(0, rect.width);
    const height = Math.max(0, rect.height);
    const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
    if (width === 0 || height === 0) return;
    if (width === this.width && height === this.height && dpr === this.dpr) return;

    this.width = width;
    this.height = height;
    this.dpr = dpr;
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    if (this.ctx) this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  render(nowMs: number, level: number, speaking: boolean): void {
    const ctx = this.ctx;
    if (!ctx || this.width === 0 || this.height === 0) return;

    const t = nowMs / 1000;
    const motion = this.reducedMotion ? 0.35 : 1;
    const w = this.width;
    const h = this.height;

    ctx.clearRect(0, 0, w, h);

    /* ----------------------------- Particles ----------------------------- */
    for (const p of this.particles) {
      const driftX = Math.sin(t * 0.18 * p.speed + p.phase) * 0.035 * motion;
      const rise = this.reducedMotion ? 0 : t * 0.0065 * p.depth * p.speed;
      const px = (((p.x + driftX) % 1) + 1) % 1 * w;
      const py = ((((p.y - rise) % 1) + 1) % 1) * h;
      const twinkle = 0.5 + 0.5 * Math.sin(t * p.speed * 1.1 + p.phase);
      const alpha = Math.min(0.82, (0.12 + 0.24 * p.depth) * (0.55 + 0.45 * twinkle) + level * 0.28 * p.depth + (speaking ? 0.05 : 0));
      const radius = p.size * (0.8 + 0.2 * twinkle + level * 0.4);
      ctx.beginPath();
      ctx.arc(px, py, radius, 0, TAU);
      ctx.fillStyle = `rgba(255, 255, 255, ${alpha.toFixed(3)})`;
      ctx.fill();
    }

    /* -------------------------- Radial spectrum -------------------------- */
    const cx = w / 2;
    const cy = h * 0.455;
    const minDim = Math.min(w, h);
    const base = minDim * 0.318;
    const maxLen = Math.max(14, minDim * 0.105);
    const bars = 96;
    ctx.lineCap = 'round';

    // A faint continuous orbit line grounds the bars.
    ctx.beginPath();
    ctx.arc(cx, cy, base - 6, 0, TAU);
    ctx.strokeStyle = `rgba(255, 255, 255, ${(0.055 + level * 0.06).toFixed(3)})`;
    ctx.lineWidth = 1;
    ctx.stroke();

    for (let i = 0; i < bars; i++) {
      const angle = (i / bars) * TAU - Math.PI / 2;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);

      const n1 = Math.abs(Math.sin(i * 0.31 + t * 2.25));
      const n2 = Math.abs(Math.sin(i * 0.11 - t * 1.65 + 2.1));
      const n3 = Math.abs(Math.sin(i * 0.77 + t * 5.2));
      const shimmer = 0.24 * n1 + 0.34 * n2 + 0.2 * n3 + 0.22;

      const idlePulse = 0.5 + 0.5 * Math.sin(t * 1.3 + i * 0.19);
      const idleLen = (this.reducedMotion ? 1.3 : 1.8) + idlePulse * 1.5;
      const speakLen = level * maxLen * shimmer * (0.62 + 0.38 * n1) * 1.55;

      const r0 = base + Math.sin(t * 1.7 + i * 0.21) * (0.5 + level * 1.4) * motion;
      const len = Math.max(1.1, idleLen * (1 - Math.min(0.85, level)) + speakLen);

      // Alternate violet→coral across the ring with a gentle hue shift.
      const blend = 0.5 + 0.5 * Math.sin(angle * 2 + 0.6);
      const color = mix(this.accentA, this.accentB, blend);
      const alpha = Math.min(0.92, 0.14 + level * (0.3 + 0.5 * shimmer));

      ctx.beginPath();
      ctx.moveTo(cx + cos * r0, cy + sin * r0);
      ctx.lineTo(cx + cos * (r0 + len), cy + sin * (r0 + len));
      ctx.strokeStyle = rgba(color, alpha);
      ctx.lineWidth = 2 + level * 0.9 + (i % 2 === 0 ? 0.35 : 0);
      ctx.stroke();
    }

    // Subtle concentric echo ring that expands with loud passages.
    if (level > 0.04) {
      const echoRadius = base + 10 + level * 14 * motion;
      ctx.beginPath();
      ctx.arc(cx, cy, echoRadius, 0, TAU);
      ctx.strokeStyle = rgba(this.accentB, 0.1 + level * 0.1);
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
  }
}
