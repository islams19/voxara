/**
 * Avatar animation rig.
 *
 * Drives the SVG avatar parts (mouth visemes, jaw, lips, eyes, brows, head,
 * shoulders, blush) from the smoothed loudness of the real generated audio.
 * When Device voices are used there is no audio envelope, so the main loop
 * feeds a speech-like synthetic level instead.
 */
import { renderAvatarSvg, type AvatarId } from './avatars';

interface RigRefs {
  head: SVGGElement | null;
  body: SVGGElement | null;
  eyes: SVGGElement | null;
  browL: SVGPathElement | null;
  browR: SVGPathElement | null;
  mouth: SVGGElement | null;
  cavity: SVGEllipseElement | null;
  clipShape: SVGEllipseElement | null;
  tongue: SVGEllipseElement | null;
  teeth: SVGGElement | null;
  lipTop: SVGPathElement | null;
  lipBottom: SVGPathElement | null;
  blush: SVGEllipseElement[];
}

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

function query<T extends Element>(root: ParentNode, selector: string): T | null {
  return root.querySelector<T>(selector);
}

export class AvatarRig {
  private readonly mount: HTMLElement;
  private readonly reduced: boolean;
  private refs: RigRefs | null = null;
  private nextBlinkAt = 0;
  private blinkStartedAt = -1;
  private currentAvatar: AvatarId | null = null;
  private lastMouthOpen = -1;

  constructor(mount: HTMLElement, reducedMotion: boolean) {
    this.mount = mount;
    this.reduced = reducedMotion;
  }

  get avatarId(): AvatarId | null {
    return this.currentAvatar;
  }

  /** Renders the requested avatar and (re)binds the animation rig. */
  mountAvatar(id: AvatarId, options: { enter?: boolean } = {}): void {
    this.currentAvatar = id;
    this.mount.innerHTML = renderAvatarSvg(id, { enter: options.enter !== false });
    const svg = this.mount.querySelector('svg');

    if (!svg) {
      this.refs = null;
      return;
    }

    this.refs = {
      head: query<SVGGElement>(svg, '.rig-head'),
      body: query<SVGGElement>(svg, '.rig-body'),
      eyes: query<SVGGElement>(svg, '.rig-eyes'),
      browL: query<SVGPathElement>(svg, '.rig-brow-l'),
      browR: query<SVGPathElement>(svg, '.rig-brow-r'),
      mouth: query<SVGGElement>(svg, '.rig-mouth'),
      cavity: query<SVGEllipseElement>(svg, '.m-cavity'),
      clipShape: query<SVGEllipseElement>(svg, '.m-clip-shape'),
      tongue: query<SVGEllipseElement>(svg, '.m-tongue'),
      teeth: query<SVGGElement>(svg, '.m-teeth'),
      lipTop: query<SVGPathElement>(svg, '.m-lip-top'),
      lipBottom: query<SVGPathElement>(svg, '.m-lip-bottom'),
      blush: Array.from(svg.querySelectorAll<SVGEllipseElement>('.rig-blush')),
    };

    this.blinkStartedAt = -1;
    this.nextBlinkAt = performance.now() + 1400 + Math.random() * 2200;
    this.lastMouthOpen = -1;
    this.pose(performance.now(), 0, false);
  }

  /** Advances blink logic; called every animation frame. */
  tick(now: number): void {
    if (now >= this.nextBlinkAt && this.blinkStartedAt < 0) {
      this.blinkStartedAt = now;
      this.nextBlinkAt = now + 2400 + Math.random() * 3600;
    }
  }

  /**
   * Poses the whole rig for the current smoothed loudness `level` (0..1).
   * `speaking` indicates whether audio is actively playing (not paused).
   */
  pose(now: number, level: number, speaking: boolean): void {
    const r = this.refs;
    if (!r) return;

    const t = now / 1000;
    const motion = this.reduced ? 0.22 : 1;
    const energy = speaking ? clamp01(level) : 0;

    /* ------------------------------- Mouth ------------------------------- */
    if (r.mouth) {
      // Subtle viseme variety: syllables alternately widen (spread) and
      // narrow (rounded) the mouth while it opens with real audio energy.
      const spread = Math.sin(t * 9.1 + 0.4) * 0.085 + Math.sin(t * 14.3 + 1.7) * 0.05;
      const width = 1 + spread * energy;
      r.mouth.setAttribute('transform', `translate(260 336) scale(${width.toFixed(3)} 1)`);
    }
    const open = energy;
    if (Math.abs(open - this.lastMouthOpen) > 0.002) {
      this.lastMouthOpen = open;
      const cavityRx = 20.5 + 2.5 * open;
      const cavityRy = 2.4 + 9.5 * open;
      const cavityCy = 3.5 + 1.5 * open;

      if (r.cavity) {
        r.cavity.setAttribute('rx', cavityRx.toFixed(2));
        r.cavity.setAttribute('ry', cavityRy.toFixed(2));
        r.cavity.setAttribute('cy', cavityCy.toFixed(2));
      }
      if (r.clipShape) {
        r.clipShape.setAttribute('rx', cavityRx.toFixed(2));
        r.clipShape.setAttribute('ry', cavityRy.toFixed(2));
        r.clipShape.setAttribute('cy', cavityCy.toFixed(2));
      }
      if (r.tongue) {
        r.tongue.setAttribute('cy', (12.8 - 5.2 * open).toFixed(2));
        r.tongue.setAttribute('ry', (6.2 + 1.2 * open).toFixed(2));
        r.tongue.setAttribute('rx', (13 + 1.4 * open).toFixed(2));
      }
      if (r.teeth) {
        r.teeth.setAttribute('transform', `translate(0 ${(-4.2 * open).toFixed(2)})`);
      }
      if (r.lipTop) {
        r.lipTop.setAttribute('transform', `translate(0 ${(-6.4 * open).toFixed(2)})`);
      }
      if (r.lipBottom) {
        r.lipBottom.setAttribute('transform', `translate(0 ${(6.8 * open).toFixed(2)})`);
      }
    }

    /* ------------------------------- Eyes -------------------------------- */
    let blink = 1;
    if (this.blinkStartedAt >= 0) {
      const p = (now - this.blinkStartedAt) / 160;
      if (p >= 1) {
        this.blinkStartedAt = -1;
      } else {
        blink = 1 - Math.abs(Math.sin(Math.PI * p)) * 0.93;
      }
    }
    if (r.eyes) {
      r.eyes.style.transform = `scaleY(${blink.toFixed(3)})`;
    }

    /* ------------------------------ Eyebrows ------------------------------ */
    const browLift = energy * (1.6 + Math.sin(t * 6.1) * 0.55) + (energy > 0.05 ? 0.5 : 0) + (1 - blink) * 0.6;
    if (r.browL) r.browL.style.transform = `translateY(${(-browLift).toFixed(2)}px)`;
    if (r.browR) r.browR.style.transform = `translateY(${(-browLift * 0.92).toFixed(2)}px)`;

    /* ------------------------------- Blush ------------------------------- */
    const blushOpacity = 0.15 + energy * 0.2 + Math.sin(t * 1.2) * 0.02 * motion;
    for (const cheek of r.blush) cheek.setAttribute('opacity', blushOpacity.toFixed(3));

    /* ---------------------------- Head & body ---------------------------- */
    const headRot = motion * (Math.sin(t * 0.7) * 0.9 + Math.sin(t * 0.31 + 1) * 0.5 + energy * Math.sin(t * 5.6) * 0.9);
    const headX = motion * (Math.sin(t * 0.55) * 1.3 + energy * Math.sin(t * 3.1 + 0.4) * 1.1);
    const headY = motion * (energy * (-2.3 + Math.sin(t * 7.1) * 0.9) + Math.sin(t * 1.25) * 0.5);
    if (r.head) {
      r.head.style.transform = `translate(${headX.toFixed(2)}px, ${headY.toFixed(2)}px) rotate(${headRot.toFixed(2)}deg)`;
    }

    const breath = Math.sin(t * 1.5) * 0.007 * motion;
    const bodyY = motion * energy * 1.5;
    if (r.body) {
      r.body.style.transform = `translateY(${bodyY.toFixed(2)}px) scale(${(1 + breath).toFixed(4)}, ${(1 + breath * 0.65).toFixed(4)})`;
    }
  }
}
