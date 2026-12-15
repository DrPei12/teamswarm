import { useEffect, useRef, useState } from "react";
import logo16 from "../../../branding/logo-16.png";
import logo24 from "../../../branding/logo-24.png";
import logo32 from "../../../branding/logo-32.png";
import logo48 from "../../../branding/logo-48.png";
import logo64 from "../../../branding/logo-64.png";
import logo128 from "../../../branding/logo-128.png";
import { HostDodecaAvatar } from "../../features/host/HostDodecaAvatar";
import { useReducedEffects } from "../Effects";

const marks = { 16: logo16, 20: logo24, 24: logo24, 32: logo32, 48: logo48 };
const retina = { 16: logo32, 20: logo48, 24: logo48, 32: logo64, 48: logo128 };

// Shared theme observer so animated SwarmMarks switch cleanly between
// Dark (WebGL dispersion crystal) and Light (warm copper dodecahedron).
type ThemeListener = (dark: boolean) => void;
const themeListeners = new Set<ThemeListener>();
let themeObserver: MutationObserver | null = null;

function readIsDarkTheme(): boolean {
  return (
    typeof document !== "undefined" &&
    document.documentElement.dataset.theme === "dark"
  );
}

function subscribeTheme(fn: ThemeListener): () => void {
  themeListeners.add(fn);
  if (
    !themeObserver &&
    typeof MutationObserver !== "undefined" &&
    typeof document !== "undefined"
  ) {
    themeObserver = new MutationObserver(() => {
      const dark = readIsDarkTheme();
      for (const listener of themeListeners) listener(dark);
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
  }
  return () => {
    themeListeners.delete(fn);
    if (!themeListeners.size && themeObserver) {
      themeObserver.disconnect();
      themeObserver = null;
    }
  };
}

function useIsDarkTheme(): boolean {
  const [dark, setDark] = useState(readIsDarkTheme);
  useEffect(() => {
    setDark(readIsDarkTheme());
    return subscribeTheme(setDark);
  }, []);
  return dark;
}

// Exact regular dodecahedron geometry (20 vertices, 30 edges) normalized to unit radius
// for the warm Claude-harmonized Light mode animated Host mark.
const PHI = (1 + Math.sqrt(5)) / 2;
const INV_PHI = 1 / PHI;
const NORM = Math.sqrt(3);

type Vec3 = [number, number, number];

const RAW_VERTICES: Vec3[] = [
  [-1, -1, -1],
  [-1, -1, 1],
  [-1, 1, -1],
  [-1, 1, 1],
  [1, -1, -1],
  [1, -1, 1],
  [1, 1, -1],
  [1, 1, 1],
  [0, -INV_PHI, -PHI],
  [0, -INV_PHI, PHI],
  [0, INV_PHI, -PHI],
  [0, INV_PHI, PHI],
  [-INV_PHI, -PHI, 0],
  [-INV_PHI, PHI, 0],
  [INV_PHI, -PHI, 0],
  [INV_PHI, PHI, 0],
  [-PHI, 0, -INV_PHI],
  [-PHI, 0, INV_PHI],
  [PHI, 0, -INV_PHI],
  [PHI, 0, INV_PHI],
];

const VERTICES: Vec3[] = RAW_VERTICES.map(([x, y, z]) => [
  x / NORM,
  y / NORM,
  z / NORM,
]);

const EDGE_LEN = 2 / PHI / NORM;
const EDGES: [number, number][] = [];
for (let i = 0; i < VERTICES.length; i++) {
  for (let j = i + 1; j < VERTICES.length; j++) {
    const dx = VERTICES[i][0] - VERTICES[j][0];
    const dy = VERTICES[i][1] - VERTICES[j][1];
    const dz = VERTICES[i][2] - VERTICES[j][2];
    if (Math.abs(Math.hypot(dx, dy, dz) - EDGE_LEN) < 0.02) {
      EDGES.push([i, j]);
    }
  }
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

type TickListener = (now: number) => void;
const tickListeners = new Set<TickListener>();
let rafId: number | null = null;

function tick(now: number) {
  rafId = null;
  if (!tickListeners.size) return;
  for (const fn of tickListeners) fn(now);
  if (tickListeners.size) rafId = requestAnimationFrame(tick);
}

function subscribeTick(fn: TickListener): () => void {
  tickListeners.add(fn);
  if (rafId === null) rafId = requestAnimationFrame(tick);
  return () => {
    tickListeners.delete(fn);
    if (!tickListeners.size && rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  };
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function strokeContinuousEdge(
  ctx: CanvasRenderingContext2D,
  pa: { x: number; y: number },
  pb: { x: number; y: number },
  z: number,
  backLineW: number,
  frontLineW: number,
) {
  const depth = smoothstep(-0.92, 0.92, z);
  const r = Math.round(lerp(136, 252, depth));
  const g = Math.round(lerp(118, 244, depth));
  const b = Math.round(lerp(102, 234, depth));
  const alpha = lerp(0.15, 0.92, depth);
  const width = lerp(backLineW, frontLineW, depth);

  ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(pa.x, pa.y);
  ctx.lineTo(pb.x, pb.y);
  ctx.stroke();
}

function renderWarmDodecahedron(
  ctx: CanvasRenderingContext2D,
  size: number,
  radius: number,
  angleY: number,
  angleX: number,
  angleZ: number,
  breath: number,
) {
  const half = size / 2;
  const clampedR = Math.min(radius, half);

  ctx.clearRect(0, 0, size, size);
  ctx.save();

  drawRoundedRect(ctx, 0, 0, size, size, clampedR);
  ctx.clip();

  const base = ctx.createLinearGradient(0, 0, size, size);
  base.addColorStop(0, "#101113");
  base.addColorStop(0.55, "#1d1b1a");
  base.addColorStop(1, "#3b2820");
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, size, size);

  const ribbon = ctx.createRadialGradient(
    size * 0.68,
    size * 0.68,
    size * 0.04,
    size * 0.62,
    size * 0.62,
    size * 0.78,
  );
  ribbon.addColorStop(0, "rgba(217, 119, 87, 0.26)");
  ribbon.addColorStop(0.55, "rgba(240, 184, 147, 0.08)");
  ribbon.addColorStop(1, "rgba(182, 83, 53, 0)");
  ctx.fillStyle = ribbon;
  ctx.fillRect(0, 0, size, size);

  const cosY = Math.cos(angleY);
  const sinY = Math.sin(angleY);
  const cosX = Math.cos(angleX);
  const sinX = Math.sin(angleX);
  const cosZ = Math.cos(angleZ);
  const sinZ = Math.sin(angleZ);
  const camDist = 3.25;
  const scale = size * 0.37;

  const projected = VERTICES.map(([vx, vy, vz]) => {
    const x1 = vx * cosY - vz * sinY;
    const z1 = vx * sinY + vz * cosY;
    const y2 = vy * cosX - z1 * sinX;
    const z2 = vy * sinX + z1 * cosX;
    const x3 = x1 * cosZ - y2 * sinZ;
    const y3 = x1 * sinZ + y2 * cosZ;
    const p = camDist / (camDist - z2);
    return { x: half + x3 * scale * p, y: half + y3 * scale * p, z: z2, p };
  });

  const sortedEdges = EDGES.map(([a, b]) => ({
    a,
    b,
    z: (projected[a].z + projected[b].z) * 0.5,
  })).sort((u, v) => u.z - v.z);

  const backLineW = Math.max(0.6, size * 0.019);
  const frontLineW = Math.max(0.95, size * 0.031);
  const spokeLineW = Math.max(0.65, size * 0.023);

  ctx.lineCap = "round";

  for (const e of sortedEdges) {
    if (e.z >= 0) break;
    strokeContinuousEdge(
      ctx,
      projected[e.a],
      projected[e.b],
      e.z,
      backLineW,
      frontLineW,
    );
  }

  ctx.save();
  ctx.globalCompositeOperation = "lighter";

  for (const pt of projected) {
    const w = smoothstep(0.1, 0.72, pt.z);
    if (w <= 0.008) continue;
    const grad = ctx.createLinearGradient(half, half, pt.x, pt.y);
    grad.addColorStop(
      0,
      `rgba(255, 206, 162, ${(0.58 * w * breath).toFixed(3)})`,
    );
    grad.addColorStop(0.55, `rgba(224, 126, 88, ${(0.34 * w).toFixed(3)})`);
    grad.addColorStop(1, `rgba(248, 212, 182, ${(0.14 * w).toFixed(3)})`);
    ctx.strokeStyle = grad;
    ctx.lineWidth = spokeLineW * lerp(0.55, 1.15, w);
    ctx.beginPath();
    ctx.moveTo(half, half);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
  }

  const outerAuraR = size * 0.34 * (0.96 + 0.04 * breath);
  const outerAura = ctx.createRadialGradient(
    half,
    half,
    0,
    half,
    half,
    outerAuraR,
  );
  outerAura.addColorStop(
    0,
    `rgba(224, 122, 84, ${(0.34 * breath).toFixed(3)})`,
  );
  outerAura.addColorStop(
    0.45,
    `rgba(217, 119, 87, ${(0.11 * breath).toFixed(3)})`,
  );
  outerAura.addColorStop(1, "rgba(217, 119, 87, 0)");
  ctx.fillStyle = outerAura;
  ctx.beginPath();
  ctx.arc(half, half, outerAuraR, 0, Math.PI * 2);
  ctx.fill();

  const midAuraR = size * 0.175 * (0.97 + 0.03 * breath);
  const midAura = ctx.createRadialGradient(half, half, 0, half, half, midAuraR);
  midAura.addColorStop(0, `rgba(255, 205, 160, ${(0.72 * breath).toFixed(3)})`);
  midAura.addColorStop(
    0.42,
    `rgba(228, 126, 86, ${(0.32 * breath).toFixed(3)})`,
  );
  midAura.addColorStop(1, "rgba(217, 119, 87, 0)");
  ctx.fillStyle = midAura;
  ctx.beginPath();
  ctx.arc(half, half, midAuraR, 0, Math.PI * 2);
  ctx.fill();

  const hotCoreR = Math.max(2.2, size * 0.095);
  const hotCore = ctx.createRadialGradient(half, half, 0, half, half, hotCoreR);
  hotCore.addColorStop(0, "rgba(255, 250, 244, 0.96)");
  hotCore.addColorStop(0.38, "rgba(255, 214, 174, 0.68)");
  hotCore.addColorStop(0.75, "rgba(224, 124, 86, 0.18)");
  hotCore.addColorStop(1, "rgba(217, 119, 87, 0)");
  ctx.fillStyle = hotCore;
  ctx.beginPath();
  ctx.arc(half, half, hotCoreR, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();

  for (const e of sortedEdges) {
    if (e.z < 0) continue;
    strokeContinuousEdge(
      ctx,
      projected[e.a],
      projected[e.b],
      e.z,
      backLineW,
      frontLineW,
    );
  }

  if (size >= 18) {
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    const glowR = Math.max(2.4, size * 0.068);
    const sparkR = Math.max(1.1, size * 0.028);
    for (const pt of projected) {
      const vw = smoothstep(-0.12, 0.85, pt.z);
      if (vw <= 0.01) continue;

      const halo = ctx.createRadialGradient(
        pt.x,
        pt.y,
        0,
        pt.x,
        pt.y,
        glowR * lerp(0.7, 1.15, vw),
      );
      halo.addColorStop(0, `rgba(255, 212, 176, ${(0.38 * vw).toFixed(3)})`);
      halo.addColorStop(0.5, `rgba(220, 134, 96, ${(0.12 * vw).toFixed(3)})`);
      halo.addColorStop(1, "rgba(220, 134, 96, 0)");
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, glowR * lerp(0.7, 1.15, vw), 0, Math.PI * 2);
      ctx.fill();

      const spark = ctx.createRadialGradient(
        pt.x,
        pt.y,
        0,
        pt.x,
        pt.y,
        sparkR * lerp(0.75, 1.15, vw),
      );
      spark.addColorStop(0, `rgba(255, 251, 245, ${(0.92 * vw).toFixed(3)})`);
      spark.addColorStop(
        0.55,
        `rgba(255, 232, 206, ${(0.36 * vw).toFixed(3)})`,
      );
      spark.addColorStop(1, "rgba(255, 220, 188, 0)");
      ctx.fillStyle = spark;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, sparkR * lerp(0.75, 1.15, vw), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  ctx.restore();

  ctx.save();
  const inset = 0.5;
  drawRoundedRect(
    ctx,
    inset,
    inset,
    size - inset * 2,
    size - inset * 2,
    Math.max(2, clampedR - inset),
  );
  ctx.strokeStyle = "rgba(232, 206, 178, 0.16)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
}

function WarmDodecahedron({
  className,
  size,
  radius,
  active,
}: {
  className: string;
  size: number;
  radius: number;
  active: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const reducedMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    renderWarmDodecahedron(ctx, size, radius, 0.42, 0.34, 0, 1);
    if (reducedMotion || !active) return;

    let visible = true;
    let unsubscribe: (() => void) | null = null;

    const onFrame = (now: number) => {
      const t = (now / 26000) * Math.PI * 2;
      const angleY = 0.42 + t;
      const angleX = 0.34 + Math.sin(t * 0.71) * 0.26;
      const angleZ = Math.cos(t * 0.43) * 0.09;
      const breath = 0.96 + 0.04 * Math.sin(now / 2200);
      renderWarmDodecahedron(ctx, size, radius, angleY, angleX, angleZ, breath);
    };

    const start = () => {
      if (!unsubscribe) unsubscribe = subscribeTick(onFrame);
    };
    const stop = () => {
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
    };

    start();

    let observer: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver(
        (entries) => {
          const isVis = entries[0]?.isIntersecting ?? true;
          if (isVis !== visible) {
            visible = isVis;
            if (visible) start();
            else stop();
          }
        },
        { threshold: 0.01 },
      );
      observer.observe(canvas);
    }

    return () => {
      stop();
      observer?.disconnect();
    };
  }, [size, radius, active]);

  return (
    <canvas
      ref={canvasRef}
      className={`swarm-mark swarm-mark-animated swarm-mark-warm ${className}`.trim()}
      width={size}
      height={size}
      style={{ width: size, height: size, borderRadius: radius }}
      aria-hidden="true"
    />
  );
}

export function SwarmMark({
  className = "",
  size = 24,
  animated = false,
  active = true,
  radius,
}: {
  className?: string;
  size?: number;
  animated?: boolean;
  active?: boolean;
  radius?: number;
}) {
  const isDark = useIsDarkTheme();

  const quiet = useReducedEffects();
  if (animated && !quiet) {
    const resolvedRadius = radius ?? Math.max(6, Math.round(size * 0.25));
    if (isDark) {
      return (
        <HostDodecaAvatar
          size={size}
          radius={resolvedRadius}
          active={active}
          paused={!active}
          className={`swarm-mark swarm-mark-animated ${className}`.trim()}
        />
      );
    }
    return (
      <WarmDodecahedron
        size={size}
        radius={resolvedRadius}
        active={active}
        className={className}
      />
    );
  }
  const markKey = (size in marks ? size : 24) as keyof typeof marks;
  return (
    <img
      className={`swarm-mark ${className}`}
      src={marks[markKey]}
      srcSet={`${marks[markKey]} 1x, ${retina[markKey]} 2x`}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      draggable={false}
    />
  );
}
