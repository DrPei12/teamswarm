import { useEffect, useRef, type CSSProperties } from "react";

export interface HostDodecaAvatarProps {
  /** Display size in CSS pixels (square). Defaults to 24 to match compact chat avatars. */
  size?: number;
  /** Border radius in CSS pixels. Defaults to 7 (rounded square badge). */
  radius?: number;
  /** Energized "thinking / streaming" state: slightly faster rotation and livelier edge pulses. */
  active?: boolean;
  /** Pause animation while keeping the rendered crystal visible. */
  paused?: boolean;
  /** Optional accessible label. Defaults to decorative (aria-hidden). */
  ariaLabel?: string;
  className?: string;
  style?: CSSProperties;
}

type Subscriber = {
  active: boolean;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D | null;
  paused: boolean;
  size: number;
  visible: boolean;
};

// ============================================================================
// Shared Single-WebGL-Context Offscreen Renderer
// Supports dozens of <HostDodecaAvatar /> instances on one page with 1 context.
// Zero external dependencies (pure React + WebGL1).
// ============================================================================
const RENDER_SIZE = 160;
const DODECA_RADIUS = 2.65;
const PACKET_COUNT = 6;
const PACKET_SEGS = 6;
const PHI = (1 + Math.sqrt(5)) / 2;
const INV_PHI = 1 / PHI;

function vSub(a: number[], b: number[]) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function vAdd(a: number[], b: number[]) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}
function vScale(a: number[], s: number) {
  return [a[0] * s, a[1] * s, a[2] * s];
}
function vDot(a: number[], b: number[]) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function vCross(a: number[], b: number[]) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}
function vNorm(a: number[]) {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}

function buildDodeca(radius: number) {
  const raw: number[][] = [];
  for (const x of [-1, 1])
    for (const y of [-1, 1]) for (const z of [-1, 1]) raw.push([x, y, z]);
  for (const a of [-1, 1])
    for (const b of [-1, 1]) {
      raw.push([0, a * INV_PHI, b * PHI]);
      raw.push([a * INV_PHI, b * PHI, 0]);
      raw.push([a * PHI, 0, b * INV_PHI]);
    }
  const vertices = raw.map((v) => vScale(vNorm(v), radius));
  const expected = (2 / (PHI * Math.sqrt(3))) * radius;
  const edges: Array<[number, number]> = [];
  const adj: number[][] = Array.from({ length: 20 }, () => []);
  for (let i = 0; i < 20; i += 1) {
    for (let j = i + 1; j < 20; j += 1) {
      const d = Math.hypot(...vSub(vertices[i], vertices[j]));
      if (Math.abs(d - expected) < radius * 0.06) {
        edges.push([i, j]);
        adj[i].push(j);
        adj[j].push(i);
      }
    }
  }
  const rawNormals: number[][] = [];
  for (const a of [-1, 1])
    for (const b of [-1, 1]) {
      rawNormals.push([0, a, b * PHI]);
      rawNormals.push([a, b * PHI, 0]);
      rawNormals.push([b * PHI, 0, a]);
    }
  const faces = rawNormals.map((nRaw) => {
    const normal = vNorm(nRaw);
    const ranked = vertices
      .map((v, idx) => ({ dot: vDot(v, normal), idx, v }))
      .sort((a, b) => b.dot - a.dot)
      .slice(0, 5);
    let center = [0, 0, 0];
    ranked.forEach((r) => {
      center = vAdd(center, r.v);
    });
    center = vScale(center, 0.2);
    const ref = Math.abs(normal[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const u = vNorm(vCross(ref, normal));
    const w = vCross(normal, u);
    ranked.sort(
      (a, b) =>
        Math.atan2(vDot(vSub(a.v, center), w), vDot(vSub(a.v, center), u)) -
        Math.atan2(vDot(vSub(b.v, center), w), vDot(vSub(b.v, center), u)),
    );
    return { normal, verts: ranked.map((r) => r.v) };
  });
  return { adj, edges, faces, vertices };
}

function perspectiveMatrix(
  fovDeg: number,
  aspect: number,
  near: number,
  far: number,
) {
  const f = 1.0 / Math.tan((fovDeg * Math.PI) / 360);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect,
    0,
    0,
    0,
    0,
    f,
    0,
    0,
    0,
    0,
    (far + near) * nf,
    -1,
    0,
    0,
    2 * far * near * nf,
    0,
  ]);
}

function buildRotMat(rx: number, ry: number, rz: number) {
  const cx = Math.cos(rx),
    sx = Math.sin(rx);
  const cy = Math.cos(ry),
    sy = Math.sin(ry);
  const cz = Math.cos(rz),
    sz = Math.sin(rz);
  return [
    cy * cz,
    sx * sy * cz - cx * sz,
    cx * sy * cz + sx * sz,
    cy * sz,
    sx * sy * sz + cx * cz,
    cx * sy * sz - sx * cz,
    -sy,
    sx * cy,
    cx * cy,
  ];
}

function modelViewMatrix(r: number[], camZ: number) {
  return new Float32Array([
    r[0],
    r[3],
    r[6],
    0,
    r[1],
    r[4],
    r[7],
    0,
    r[2],
    r[5],
    r[8],
    0,
    0,
    0,
    -camZ,
    1,
  ]);
}

class SharedDodecaEngine {
  private subscribers = new Set<Subscriber>();
  private offscreen: HTMLCanvasElement | null = null;
  private gl: WebGLRenderingContext | null = null;
  private rafId = 0;
  private lastTime = 0;
  private idleTime = 0;
  private activeTime = 0;
  private reducedMotion = false;
  private dodeca = buildDodeca(DODECA_RADIUS);
  private projMat = perspectiveMatrix(40, 1, 0.1, 60);

  private quadBuf: WebGLBuffer | null = null;
  private glassPosBuf: WebGLBuffer | null = null;
  private glassNormBuf: WebGLBuffer | null = null;
  private glassVertCount = 0;

  private ePosBuf: WebGLBuffer | null = null;
  private eNextBuf: WebGLBuffer | null = null;
  private eSideBuf: WebGLBuffer | null = null;
  private eAlongBuf: WebGLBuffer | null = null;
  private eWidthBuf: WebGLBuffer | null = null;
  private eColBuf: WebGLBuffer | null = null;
  private eAlphaBuf: WebGLBuffer | null = null;
  private eIdxBuf: WebGLBuffer | null = null;

  private pPos = new Float32Array(PACKET_COUNT * (PACKET_SEGS + 1) * 2 * 3);
  private pNext = new Float32Array(PACKET_COUNT * (PACKET_SEGS + 1) * 2 * 3);
  private pPosBuf: WebGLBuffer | null = null;
  private pNextBuf: WebGLBuffer | null = null;
  private pSideBuf: WebGLBuffer | null = null;
  private pAlongBuf: WebGLBuffer | null = null;
  private pWidthBuf: WebGLBuffer | null = null;
  private pColBuf: WebGLBuffer | null = null;
  private pAlphaBuf: WebGLBuffer | null = null;
  private pIdxBuf: WebGLBuffer | null = null;
  private packets: Array<{
    from: number;
    prev: number;
    speed: number;
    t: number;
    to: number;
  }> = [];

  private vCenterBuf: WebGLBuffer | null = null;
  private vCornerBuf: WebGLBuffer | null = null;
  private vColBuf: WebGLBuffer | null = null;
  private vSizeBuf: WebGLBuffer | null = null;
  private vPhaseBuf: WebGLBuffer | null = null;
  private vEnergy = new Float32Array(20 * 4);
  private vEnergyBuf: WebGLBuffer | null = null;
  private vIdxBuf: WebGLBuffer | null = null;
  private vertexEnergy = new Float32Array(20);

  private sceneFBO: {
    fbo: WebGLFramebuffer;
    tex: WebGLTexture;
    w: number;
    h: number;
  } | null = null;
  private bloomA: {
    fbo: WebGLFramebuffer;
    tex: WebGLTexture;
    w: number;
    h: number;
  } | null = null;
  private bloomB: {
    fbo: WebGLFramebuffer;
    tex: WebGLTexture;
    w: number;
    h: number;
  } | null = null;

  private bgProg: WebGLProgram | null = null;
  private glassProg: WebGLProgram | null = null;
  private ribbonProg: WebGLProgram | null = null;
  private hubProg: WebGLProgram | null = null;
  private brightProg: WebGLProgram | null = null;
  private blurProg: WebGLProgram | null = null;
  private compProg: WebGLProgram | null = null;

  private init() {
    if (this.gl || typeof window === "undefined") return;
    this.reducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;

    const canvas = document.createElement("canvas");
    canvas.width = RENDER_SIZE;
    canvas.height = RENDER_SIZE;
    const gl = canvas.getContext("webgl", {
      alpha: false,
      antialias: false,
      powerPreference: "high-performance",
    });
    if (!gl) return;
    this.offscreen = canvas;
    this.gl = gl;

    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return s;
    };
    const makeProgram = (vs: string, fs: string) => {
      const p = gl.createProgram()!;
      gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
      gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
      gl.linkProgram(p);
      return p;
    };
    const makeBuf = (
      data: BufferSource,
      usage: number = gl.STATIC_DRAW,
      target: number = gl.ARRAY_BUFFER,
    ) => {
      const b = gl.createBuffer()!;
      gl.bindBuffer(target, b);
      gl.bufferData(target, data, usage);
      return b;
    };
    const createFBO = (w: number, h: number) => {
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        w,
        h,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        null,
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const fbo = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D,
        tex,
        0,
      );
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return { fbo, h, tex, w };
    };

    this.sceneFBO = createFBO(RENDER_SIZE, RENDER_SIZE);
    this.bloomA = createFBO(RENDER_SIZE / 2, RENDER_SIZE / 2);
    this.bloomB = createFBO(RENDER_SIZE / 2, RENDER_SIZE / 2);

    // 1) Pure Black Void + Subtle Optical Core Halo
    this.bgProg = makeProgram(
      `precision highp float; attribute vec2 aQuad; varying vec2 vUv;
       void main(){ vUv = aQuad*0.5+0.5; gl_Position = vec4(aQuad,0.0,1.0); }`,
      `precision highp float; uniform float uBoost; varying vec2 vUv;
       void main(){
         vec2 p = vUv - 0.5;
         float r2 = dot(p, p);
         float halo = exp(-r2 * 14.0) * (0.045 + uBoost * 0.035);
         gl_FragColor = vec4(vec3(0.45, 0.64, 0.92) * halo, 1.0);
       }`,
    );

    // 2) Chromatic Dispersion Fresnel Crystal Glass Shell
    this.glassProg = makeProgram(
      `precision highp float; uniform mat4 uProj; uniform mat4 uMV;
       attribute vec3 aPos; attribute vec3 aNormal;
       varying vec3 vViewPos; varying vec3 vViewNormal; varying vec3 vLocal;
       void main(){
         vec4 vp = uMV * vec4(aPos, 1.0);
         vViewPos = vp.xyz; vViewNormal = normalize((uMV * vec4(aNormal, 0.0)).xyz); vLocal = aPos;
         gl_Position = uProj * vp;
       }`,
      `precision highp float; uniform float uTime; uniform float uBoost;
       varying vec3 vViewPos; varying vec3 vViewNormal; varying vec3 vLocal;
       void main(){
         vec3 V = normalize(-vViewPos); vec3 N = normalize(vViewNormal);
         float ndv = abs(dot(N, V));
         float fR = pow(1.0 - ndv, 3.4);
         float fG = pow(1.0 - ndv, 2.9);
         float fB = pow(1.0 - ndv, 2.4);
         vec3 keyDir = normalize(vec3(-0.55, 0.72, 0.58));
         vec3 rimDir = normalize(vec3(0.68, -0.45, 0.42));
         float specKey = pow(max(0.0, dot(reflect(-keyDir, N), V)), 34.0) * 0.44;
         float specRim = pow(max(0.0, dot(reflect(-rimDir, N), V)), 18.0) * 0.18;
         float sheen = pow(0.5 + 0.5 * sin(dot(vLocal, vec3(1.1, 1.4, 0.9)) - uTime * 0.8), 4.0) * 0.07;
         vec3 col = vec3(fR * 0.95 + specRim, fG * 0.94 + sheen, fB * 1.12 + sheen) * (0.85 + uBoost * 0.25)
                  + vec3(0.96, 0.99, 1.0) * specKey + vec3(1.0, 0.88, 0.72) * specRim;
         float alpha = clamp(0.03 + fG * 0.22 + specKey * 0.8 + specRim * 0.45 + sheen, 0.0, 0.58);
         gl_FragColor = vec4(col, alpha);
       }`,
    );

    // 3) Optical Fiber Edges + Comet Signal Packets
    this.ribbonProg = makeProgram(
      `precision highp float; uniform mat4 uProj; uniform mat4 uMV; uniform float uRes;
       attribute vec3 aPos; attribute vec3 aNext; attribute float aSide; attribute float aAlong;
       attribute float aWidth; attribute vec3 aCol; attribute float aAlpha;
       varying vec2 vUv; varying vec3 vCol; varying float vAlpha; varying float vDepth;
       void main(){
         vec4 vp0 = uMV * vec4(aPos, 1.0); vec4 vp1 = uMV * vec4(aNext, 1.0);
         vec4 cp0 = uProj * vp0; vec4 cp1 = uProj * vp1;
         vec2 ndc0 = cp0.xy / max(cp0.w, 0.001); vec2 ndc1 = cp1.xy / max(cp1.w, 0.001);
         vec2 dir = ndc1 - ndc0; float len = length(dir);
         dir = len > 0.0001 ? dir / len : vec2(1.0, 0.0);
         vec2 perp = vec2(-dir.y, dir.x);
         float persp = 8.4 / max(3.5, -vp0.z);
         vec2 offset = perp * (aSide * aWidth * persp * 2.0 / uRes);
         gl_Position = cp0 + vec4(offset * cp0.w, 0.0, 0.0);
         vUv = vec2(aAlong, aSide * 0.5 + 0.5); vCol = aCol; vAlpha = aAlpha;
         vDepth = clamp((-vp0.z - 5.6) / 5.4, 0.0, 1.0);
       }`,
      `precision highp float; uniform float uTime; uniform float uMode; uniform float uBoost;
       varying vec2 vUv; varying vec3 vCol; varying float vAlpha; varying float vDepth;
       void main(){
         float d = abs(vUv.y - 0.5) * 2.0; if (d > 1.0) discard;
         float core = exp(-d * d * 26.0);
         float halo = exp(-d * d * 4.5) * 0.36;
         float profile = core * 1.18 + halo;
         if (uMode > 0.5) {
           float alongFade = pow(clamp(vUv.x, 0.0, 1.0), 2.2);
           vec3 col = mix(vCol, vec3(1.0), clamp(core * 0.85 * vUv.x, 0.0, 1.0));
           gl_FragColor = vec4(col * (1.35 + uBoost * 0.45), profile * alongFade * vAlpha);
         } else {
           float depthFocus = mix(1.12, 0.22, vDepth);
           float shimmer = 0.86 + 0.14 * sin(vUv.x * 9.42 - uTime * 1.5);
           vec3 col = mix(vCol, vec3(1.0), core * 0.65);
           gl_FragColor = vec4(col * (1.05 + uBoost * 0.2), profile * shimmer * depthFocus * vAlpha);
         }
       }`,
    );

    // 4) 20 Starlight Diffraction Vertex Hubs
    this.hubProg = makeProgram(
      `precision highp float; uniform mat4 uProj; uniform mat4 uMV; uniform float uRes; uniform float uTime;
       attribute vec3 aCenter; attribute vec2 aCorner; attribute vec3 aCol;
       attribute float aSize; attribute float aPhase; attribute float aEnergy;
       varying vec2 vUv; varying vec3 vCol; varying float vEnergy; varying float vDepth; varying float vTw;
       void main(){
         vec4 vp = uMV * vec4(aCenter, 1.0); vec4 cp = uProj * vp;
         float persp = 8.4 / max(3.5, -vp.z);
         float tw = 0.86 + 0.14 * sin(uTime * 2.2 + aPhase);
         float px = aSize * persp * (1.0 + aEnergy * 0.36);
         vec2 ndcOffset = aCorner * px * (2.0 / uRes);
         gl_Position = cp + vec4(ndcOffset * cp.w, 0.0, 0.0);
         vUv = aCorner * 0.5 + 0.5; vCol = aCol; vEnergy = aEnergy;
         vDepth = clamp((-vp.z - 5.6) / 5.4, 0.0, 1.0); vTw = tw;
       }`,
      `precision highp float; varying vec2 vUv; varying vec3 vCol; varying float vEnergy; varying float vDepth; varying float vTw;
       void main(){
         vec2 p = vUv - 0.5; float dist = length(p); if (dist > 0.5) discard;
         float core = exp(-dist * dist * 105.0);
         float corona = exp(-dist * dist * 18.0) * (0.28 + vEnergy * 0.22);
         float spH = exp(-abs(p.y) * 44.0) * exp(-abs(p.x) * 4.2);
         float spV = exp(-abs(p.x) * 44.0) * exp(-abs(p.y) * 5.2);
         float spikes = (spH + spV * 0.8) * (0.62 + vEnergy * 0.35) * smoothstep(0.5, 0.06, dist);
         float depthFocus = mix(1.05, 0.34, vDepth);
         vec3 col = mix(vCol, vec3(1.0), clamp(core * 0.88 + spikes * 0.45, 0.0, 1.0));
         float alpha = clamp((core * 1.2 + corona + spikes) * vTw * depthFocus, 0.0, 0.98);
         gl_FragColor = vec4(col * (1.1 + vEnergy * 0.4), alpha);
       }`,
    );

    // 5) HDR Bloom & ACES Filmic Composite
    this.brightProg = makeProgram(
      `precision highp float; attribute vec2 aQuad; varying vec2 vUv;
       void main(){ vUv = aQuad*0.5+0.5; gl_Position = vec4(aQuad,0.0,1.0); }`,
      `precision highp float; uniform sampler2D uTex; varying vec2 vUv;
       void main(){
         vec3 c = texture2D(uTex, vUv).rgb;
         float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
         gl_FragColor = vec4(c * smoothstep(0.38, 0.92, lum), 1.0);
       }`,
    );
    this.blurProg = makeProgram(
      `precision highp float; attribute vec2 aQuad; varying vec2 vUv;
       void main(){ vUv = aQuad*0.5+0.5; gl_Position = vec4(aQuad,0.0,1.0); }`,
      `precision highp float; uniform sampler2D uTex; uniform vec2 uDir; varying vec2 vUv;
       void main(){
         vec3 s = texture2D(uTex, vUv).rgb * 0.227027;
         s += texture2D(uTex, vUv + uDir * 1.384615).rgb * 0.316216;
         s += texture2D(uTex, vUv - uDir * 1.384615).rgb * 0.316216;
         s += texture2D(uTex, vUv + uDir * 3.230769).rgb * 0.070270;
         s += texture2D(uTex, vUv - uDir * 3.230769).rgb * 0.070270;
         gl_FragColor = vec4(s, 1.0);
       }`,
    );
    this.compProg = makeProgram(
      `precision highp float; attribute vec2 aQuad; varying vec2 vUv;
       void main(){ vUv = aQuad*0.5+0.5; gl_Position = vec4(aQuad,0.0,1.0); }`,
      `precision highp float; uniform sampler2D uScene; uniform sampler2D uBloom; varying vec2 vUv;
       vec3 acesFilm(vec3 x){ return clamp((x*(2.51*x+0.03))/(x*(2.43*x+0.59)+0.14),0.0,1.0); }
       void main(){
         vec3 hdr = texture2D(uScene, vUv).rgb + texture2D(uBloom, vUv).rgb * 0.56;
         gl_FragColor = vec4(acesFilm(hdr * 1.08), 1.0);
       }`,
    );

    this.quadBuf = makeBuf(
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
    );

    // Build Glass Buffers
    const glassPos: number[] = [];
    const glassNorm: number[] = [];
    for (const f of this.dodeca.faces) {
      const v0 = f.verts[0];
      for (let k = 1; k < 4; k += 1) {
        glassPos.push(...v0, ...f.verts[k], ...f.verts[k + 1]);
        glassNorm.push(...f.normal, ...f.normal, ...f.normal);
      }
    }
    this.glassPosBuf = makeBuf(new Float32Array(glassPos));
    this.glassNormBuf = makeBuf(new Float32Array(glassNorm));
    this.glassVertCount = glassPos.length / 3;

    // Build 30 Edge Ribbon Buffers (sized for crisp visibility at 20px-48px)
    const ec = this.dodeca.edges.length;
    const ePos = new Float32Array(ec * 4 * 3);
    const eNext = new Float32Array(ec * 4 * 3);
    const eSide = new Float32Array(ec * 4);
    const eAlong = new Float32Array(ec * 4);
    const eWidth = new Float32Array(ec * 4);
    const eCol = new Float32Array(ec * 4 * 3);
    const eAlpha = new Float32Array(ec * 4);
    const eIdx = new Uint16Array(ec * 6);
    this.dodeca.edges.forEach(([a, b], idx) => {
      const va = this.dodeca.vertices[a],
        vb = this.dodeca.vertices[b];
      const base = idx * 4;
      const pts = [
        { along: 0, p: va, side: -1 },
        { along: 0, p: va, side: 1 },
        { along: 1, p: vb, side: -1 },
        { along: 1, p: vb, side: 1 },
      ];
      pts.forEach((pt, k) => {
        const vi = base + k;
        ePos[vi * 3] = pt.p[0];
        ePos[vi * 3 + 1] = pt.p[1];
        ePos[vi * 3 + 2] = pt.p[2];
        eNext[vi * 3] = pt.along === 0 ? vb[0] : vb[0] + (vb[0] - va[0]);
        eNext[vi * 3 + 1] = pt.along === 0 ? vb[1] : vb[1] + (vb[1] - va[1]);
        eNext[vi * 3 + 2] = pt.along === 0 ? vb[2] : vb[2] + (vb[2] - va[2]);
        eSide[vi] = pt.side;
        eAlong[vi] = pt.along;
        eWidth[vi] = 4.6;
        eCol[vi * 3] = 0.8;
        eCol[vi * 3 + 1] = 0.9;
        eCol[vi * 3 + 2] = 1.0;
        eAlpha[vi] = 0.78;
      });
      const io = idx * 6;
      eIdx[io] = base;
      eIdx[io + 1] = base + 1;
      eIdx[io + 2] = base + 2;
      eIdx[io + 3] = base + 1;
      eIdx[io + 4] = base + 3;
      eIdx[io + 5] = base + 2;
    });
    this.ePosBuf = makeBuf(ePos);
    this.eNextBuf = makeBuf(eNext);
    this.eSideBuf = makeBuf(eSide);
    this.eAlongBuf = makeBuf(eAlong);
    this.eWidthBuf = makeBuf(eWidth);
    this.eColBuf = makeBuf(eCol);
    this.eAlphaBuf = makeBuf(eAlpha);
    this.eIdxBuf = makeBuf(eIdx, gl.STATIC_DRAW, gl.ELEMENT_ARRAY_BUFFER);

    // Build 6 Comet Signal Packets
    const pVertPerPkt = (PACKET_SEGS + 1) * 2;
    const pTotalVerts = PACKET_COUNT * pVertPerPkt;
    const pSide = new Float32Array(pTotalVerts);
    const pAlong = new Float32Array(pTotalVerts);
    const pWidth = new Float32Array(pTotalVerts);
    const pCol = new Float32Array(pTotalVerts * 3);
    const pAlpha = new Float32Array(pTotalVerts);
    const pIdx = new Uint16Array(PACKET_COUNT * PACKET_SEGS * 6);

    this.packets = Array.from({ length: PACKET_COUNT }, (_, idx) => {
      const from = (idx * 3) % 20;
      const nb = this.dodeca.adj[from];
      return {
        from,
        prev: -1,
        speed: 0.75 + (idx % 3) * 0.22,
        t: idx / PACKET_COUNT,
        to: nb[idx % nb.length],
      };
    });
    for (let p = 0; p < PACKET_COUNT; p += 1) {
      const col = p % 3 === 0 ? [1.0, 0.88, 0.72] : [0.62, 0.84, 1.0];
      const vBase = p * pVertPerPkt;
      for (let s = 0; s <= PACKET_SEGS; s += 1) {
        const frac = s / PACKET_SEGS;
        for (let sideIdx = 0; sideIdx < 2; sideIdx += 1) {
          const vi = vBase + s * 2 + sideIdx;
          pSide[vi] = sideIdx === 0 ? -1 : 1;
          pAlong[vi] = frac;
          pWidth[vi] = 1.6 + frac * 5.0;
          pCol[vi * 3] = col[0];
          pCol[vi * 3 + 1] = col[1];
          pCol[vi * 3 + 2] = col[2];
          pAlpha[vi] = 0.92;
        }
      }
      for (let s = 0; s < PACKET_SEGS; s += 1) {
        const io = (p * PACKET_SEGS + s) * 6;
        const b = vBase + s * 2;
        pIdx[io] = b;
        pIdx[io + 1] = b + 1;
        pIdx[io + 2] = b + 2;
        pIdx[io + 3] = b + 1;
        pIdx[io + 4] = b + 3;
        pIdx[io + 5] = b + 2;
      }
    }
    this.pPosBuf = makeBuf(this.pPos, gl.DYNAMIC_DRAW);
    this.pNextBuf = makeBuf(this.pNext, gl.DYNAMIC_DRAW);
    this.pSideBuf = makeBuf(pSide);
    this.pAlongBuf = makeBuf(pAlong);
    this.pWidthBuf = makeBuf(pWidth);
    this.pColBuf = makeBuf(pCol);
    this.pAlphaBuf = makeBuf(pAlpha);
    this.pIdxBuf = makeBuf(pIdx, gl.STATIC_DRAW, gl.ELEMENT_ARRAY_BUFFER);

    // Build 20 Vertex Diffraction Hubs
    const corners = [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ];
    const vCenter = new Float32Array(20 * 4 * 3);
    const vCorner = new Float32Array(20 * 4 * 2);
    const vCol = new Float32Array(20 * 4 * 3);
    const vSize = new Float32Array(20 * 4);
    const vPhase = new Float32Array(20 * 4);
    const vIdx = new Uint16Array(20 * 6);
    for (let i = 0; i < 20; i += 1) {
      const v = this.dodeca.vertices[i];
      const col =
        i % 4 === 0
          ? [1.0, 0.88, 0.72]
          : i % 2 === 0
            ? [1.0, 0.99, 0.98]
            : [0.65, 0.86, 1.0];
      const base = i * 4;
      for (let k = 0; k < 4; k += 1) {
        const vi = base + k;
        vCenter[vi * 3] = v[0];
        vCenter[vi * 3 + 1] = v[1];
        vCenter[vi * 3 + 2] = v[2];
        vCorner[vi * 2] = corners[k][0];
        vCorner[vi * 2 + 1] = corners[k][1];
        vCol[vi * 3] = col[0];
        vCol[vi * 3 + 1] = col[1];
        vCol[vi * 3 + 2] = col[2];
        vSize[vi] = 15.5;
        vPhase[vi] = i * 1.37;
      }
      const io = i * 6;
      vIdx[io] = base;
      vIdx[io + 1] = base + 1;
      vIdx[io + 2] = base + 2;
      vIdx[io + 3] = base;
      vIdx[io + 4] = base + 2;
      vIdx[io + 5] = base + 3;
    }
    this.vCenterBuf = makeBuf(vCenter);
    this.vCornerBuf = makeBuf(vCorner);
    this.vColBuf = makeBuf(vCol);
    this.vSizeBuf = makeBuf(vSize);
    this.vPhaseBuf = makeBuf(vPhase);
    this.vEnergyBuf = makeBuf(this.vEnergy, gl.DYNAMIC_DRAW);
    this.vIdxBuf = makeBuf(vIdx, gl.STATIC_DRAW, gl.ELEMENT_ARRAY_BUFFER);

    gl.disable(gl.DEPTH_TEST);
  }

  private bindAttr(buf: WebGLBuffer | null, loc: number, sz: number) {
    const gl = this.gl;
    if (!gl || !buf || loc < 0) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, sz, gl.FLOAT, false, 0, 0);
  }

  private renderVariant(t: number, dt: number, isActive: boolean) {
    const gl = this.gl;
    if (!gl || !this.sceneFBO || !this.bloomA || !this.bloomB) return;

    const speedMul = isActive ? 1.85 : 1.0;
    const boost = isActive ? 1.0 : 0.0;

    for (let v = 0; v < 20; v += 1) {
      this.vertexEnergy[v] = Math.max(0, this.vertexEnergy[v] - dt * 1.5);
    }

    const pVertPerPkt = (PACKET_SEGS + 1) * 2;
    for (let p = 0; p < PACKET_COUNT; p += 1) {
      const pkt = this.packets[p];
      if (!this.reducedMotion) {
        pkt.t += pkt.speed * speedMul * dt;
        if (pkt.t >= 1) {
          this.vertexEnergy[pkt.to] = 1.0;
          const cands = this.dodeca.adj[pkt.to].filter((n) => n !== pkt.prev);
          const next =
            cands[Math.floor(Math.random() * cands.length)] ??
            this.dodeca.adj[pkt.to][0];
          pkt.prev = pkt.from;
          pkt.from = pkt.to;
          pkt.to = next;
          pkt.t = 0;
        }
      }
      const va = this.dodeca.vertices[pkt.from],
        vb = this.dodeca.vertices[pkt.to];
      const dx = vb[0] - va[0],
        dy = vb[1] - va[1],
        dz = vb[2] - va[2];
      const vBase = p * pVertPerPkt;
      const tailLen = 0.42;
      for (let s = 0; s <= PACKET_SEGS; s += 1) {
        const frac = s / PACKET_SEGS;
        const u = Math.max(0, pkt.t - (1 - frac) * tailLen);
        const px = va[0] + dx * u,
          py = va[1] + dy * u,
          pz = va[2] + dz * u;
        const nx = px + dx * 0.1,
          ny = py + dy * 0.1,
          nz = pz + dz * 0.1;
        for (let sideIdx = 0; sideIdx < 2; sideIdx += 1) {
          const vi = (vBase + s * 2 + sideIdx) * 3;
          this.pPos[vi] = px;
          this.pPos[vi + 1] = py;
          this.pPos[vi + 2] = pz;
          this.pNext[vi] = nx;
          this.pNext[vi + 1] = ny;
          this.pNext[vi + 2] = nz;
        }
      }
    }

    for (let v = 0; v < 20; v += 1) {
      const en = this.vertexEnergy[v];
      const b = v * 4;
      this.vEnergy[b] = en;
      this.vEnergy[b + 1] = en;
      this.vEnergy[b + 2] = en;
      this.vEnergy[b + 3] = en;
    }

    const rx = 0.28 + Math.sin(t * 0.42) * 0.05;
    const ry = 0.45 + t * (isActive ? 0.56 : 0.28);
    const rz = 0.06 + Math.cos(t * 0.31) * 0.04;
    const mvMat = modelViewMatrix(buildRotMat(rx, ry, rz), 8.4);

    // PASS A: Offscreen Scene
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneFBO.fbo);
    gl.viewport(0, 0, this.sceneFBO.w, this.sceneFBO.h);

    gl.disable(gl.BLEND);
    gl.useProgram(this.bgProg);
    gl.uniform1f(gl.getUniformLocation(this.bgProg!, "uBoost"), boost);
    this.bindAttr(this.quadBuf, gl.getAttribLocation(this.bgProg!, "aQuad"), 2);
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    // Crystal Faces
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.glassProg);
    gl.uniformMatrix4fv(
      gl.getUniformLocation(this.glassProg!, "uProj"),
      false,
      this.projMat,
    );
    gl.uniformMatrix4fv(
      gl.getUniformLocation(this.glassProg!, "uMV"),
      false,
      mvMat,
    );
    gl.uniform1f(gl.getUniformLocation(this.glassProg!, "uTime"), t);
    gl.uniform1f(gl.getUniformLocation(this.glassProg!, "uBoost"), boost);
    this.bindAttr(
      this.glassPosBuf,
      gl.getAttribLocation(this.glassProg!, "aPos"),
      3,
    );
    this.bindAttr(
      this.glassNormBuf,
      gl.getAttribLocation(this.glassProg!, "aNormal"),
      3,
    );
    gl.drawArrays(gl.TRIANGLES, 0, this.glassVertCount);

    // Optical Fiber Edges
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    gl.useProgram(this.ribbonProg);
    gl.uniformMatrix4fv(
      gl.getUniformLocation(this.ribbonProg!, "uProj"),
      false,
      this.projMat,
    );
    gl.uniformMatrix4fv(
      gl.getUniformLocation(this.ribbonProg!, "uMV"),
      false,
      mvMat,
    );
    gl.uniform1f(gl.getUniformLocation(this.ribbonProg!, "uRes"), RENDER_SIZE);
    gl.uniform1f(gl.getUniformLocation(this.ribbonProg!, "uTime"), t);
    gl.uniform1f(gl.getUniformLocation(this.ribbonProg!, "uMode"), 0.0);
    gl.uniform1f(gl.getUniformLocation(this.ribbonProg!, "uBoost"), boost);
    this.bindAttr(
      this.ePosBuf,
      gl.getAttribLocation(this.ribbonProg!, "aPos"),
      3,
    );
    this.bindAttr(
      this.eNextBuf,
      gl.getAttribLocation(this.ribbonProg!, "aNext"),
      3,
    );
    this.bindAttr(
      this.eSideBuf,
      gl.getAttribLocation(this.ribbonProg!, "aSide"),
      1,
    );
    this.bindAttr(
      this.eAlongBuf,
      gl.getAttribLocation(this.ribbonProg!, "aAlong"),
      1,
    );
    this.bindAttr(
      this.eWidthBuf,
      gl.getAttribLocation(this.ribbonProg!, "aWidth"),
      1,
    );
    this.bindAttr(
      this.eColBuf,
      gl.getAttribLocation(this.ribbonProg!, "aCol"),
      3,
    );
    this.bindAttr(
      this.eAlphaBuf,
      gl.getAttribLocation(this.ribbonProg!, "aAlpha"),
      1,
    );
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.eIdxBuf);
    gl.drawElements(
      gl.TRIANGLES,
      this.dodeca.edges.length * 6,
      gl.UNSIGNED_SHORT,
      0,
    );

    // Comet Signal Packets
    gl.uniform1f(gl.getUniformLocation(this.ribbonProg!, "uMode"), 1.0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.pPosBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.pPos);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.pNextBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.pNext);
    this.bindAttr(
      this.pPosBuf,
      gl.getAttribLocation(this.ribbonProg!, "aPos"),
      3,
    );
    this.bindAttr(
      this.pNextBuf,
      gl.getAttribLocation(this.ribbonProg!, "aNext"),
      3,
    );
    this.bindAttr(
      this.pSideBuf,
      gl.getAttribLocation(this.ribbonProg!, "aSide"),
      1,
    );
    this.bindAttr(
      this.pAlongBuf,
      gl.getAttribLocation(this.ribbonProg!, "aAlong"),
      1,
    );
    this.bindAttr(
      this.pWidthBuf,
      gl.getAttribLocation(this.ribbonProg!, "aWidth"),
      1,
    );
    this.bindAttr(
      this.pColBuf,
      gl.getAttribLocation(this.ribbonProg!, "aCol"),
      3,
    );
    this.bindAttr(
      this.pAlphaBuf,
      gl.getAttribLocation(this.ribbonProg!, "aAlpha"),
      1,
    );
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.pIdxBuf);
    gl.drawElements(
      gl.TRIANGLES,
      PACKET_COUNT * PACKET_SEGS * 6,
      gl.UNSIGNED_SHORT,
      0,
    );

    // 20 Diffraction Vertex Hubs
    gl.useProgram(this.hubProg);
    gl.uniformMatrix4fv(
      gl.getUniformLocation(this.hubProg!, "uProj"),
      false,
      this.projMat,
    );
    gl.uniformMatrix4fv(
      gl.getUniformLocation(this.hubProg!, "uMV"),
      false,
      mvMat,
    );
    gl.uniform1f(gl.getUniformLocation(this.hubProg!, "uRes"), RENDER_SIZE);
    gl.uniform1f(gl.getUniformLocation(this.hubProg!, "uTime"), t);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vEnergyBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.vEnergy);
    this.bindAttr(
      this.vCenterBuf,
      gl.getAttribLocation(this.hubProg!, "aCenter"),
      3,
    );
    this.bindAttr(
      this.vCornerBuf,
      gl.getAttribLocation(this.hubProg!, "aCorner"),
      2,
    );
    this.bindAttr(this.vColBuf, gl.getAttribLocation(this.hubProg!, "aCol"), 3);
    this.bindAttr(
      this.vSizeBuf,
      gl.getAttribLocation(this.hubProg!, "aSize"),
      1,
    );
    this.bindAttr(
      this.vPhaseBuf,
      gl.getAttribLocation(this.hubProg!, "aPhase"),
      1,
    );
    this.bindAttr(
      this.vEnergyBuf,
      gl.getAttribLocation(this.hubProg!, "aEnergy"),
      1,
    );
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.vIdxBuf);
    gl.drawElements(gl.TRIANGLES, 20 * 6, gl.UNSIGNED_SHORT, 0);

    // PASS B: HDR Bloom
    gl.disable(gl.BLEND);
    gl.viewport(0, 0, this.bloomA.w, this.bloomA.h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomA.fbo);
    gl.useProgram(this.brightProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneFBO.tex);
    gl.uniform1i(gl.getUniformLocation(this.brightProg!, "uTex"), 0);
    this.bindAttr(
      this.quadBuf,
      gl.getAttribLocation(this.brightProg!, "aQuad"),
      2,
    );
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    gl.useProgram(this.blurProg);
    this.bindAttr(
      this.quadBuf,
      gl.getAttribLocation(this.blurProg!, "aQuad"),
      2,
    );
    const dirLoc = gl.getUniformLocation(this.blurProg!, "uDir");
    const texLoc = gl.getUniformLocation(this.blurProg!, "uTex");
    for (let iter = 0; iter < 2; iter += 1) {
      const spread = 1.0 + iter * 1.15;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomB.fbo);
      gl.bindTexture(gl.TEXTURE_2D, this.bloomA.tex);
      gl.uniform1i(texLoc, 0);
      gl.uniform2f(dirLoc, spread / this.bloomA.w, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.bloomA.fbo);
      gl.bindTexture(gl.TEXTURE_2D, this.bloomB.tex);
      gl.uniform1i(texLoc, 0);
      gl.uniform2f(dirLoc, 0, spread / this.bloomA.h);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    }

    // PASS C: ACES Filmic Composite to Offscreen Canvas
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, RENDER_SIZE, RENDER_SIZE);
    gl.useProgram(this.compProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneFBO.tex);
    gl.uniform1i(gl.getUniformLocation(this.compProg!, "uScene"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.bloomA.tex);
    gl.uniform1i(gl.getUniformLocation(this.compProg!, "uBloom"), 1);
    this.bindAttr(
      this.quadBuf,
      gl.getAttribLocation(this.compProg!, "aQuad"),
      2,
    );
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  private blitTo(subs: Subscriber[]) {
    if (!this.offscreen) return;
    for (const sub of subs) {
      const ctx = sub.ctx;
      if (!ctx) continue;
      const w = sub.canvas.width;
      const h = sub.canvas.height;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(this.offscreen, 0, 0, w, h);
    }
  }

  private tick = (now: number) => {
    this.rafId = 0;
    if (document.hidden || this.subscribers.size === 0) return;

    const dt = this.lastTime
      ? Math.min((now - this.lastTime) / 1000, 0.05)
      : 0.016;
    this.lastTime = now;

    const idleTargets: Subscriber[] = [];
    const activeTargets: Subscriber[] = [];
    let needsNextFrame = false;

    this.subscribers.forEach((sub) => {
      if (!sub.visible) return;
      if (sub.active) activeTargets.push(sub);
      else idleTargets.push(sub);
      if (!sub.paused && !this.reducedMotion) needsNextFrame = true;
    });

    if (idleTargets.length > 0) {
      if (!this.reducedMotion) this.idleTime += dt;
      this.renderVariant(this.idleTime, dt, false);
      this.blitTo(idleTargets);
    }
    if (activeTargets.length > 0) {
      if (!this.reducedMotion) this.activeTime += dt;
      this.renderVariant(this.activeTime, dt, true);
      this.blitTo(activeTargets);
    }

    if (needsNextFrame) {
      this.rafId = window.requestAnimationFrame(this.tick);
    }
  };

  public start() {
    this.init();
    if (!this.gl || this.rafId || document.hidden) return;
    this.lastTime = performance.now();
    this.rafId = window.requestAnimationFrame(this.tick);
  }

  public subscribe(sub: Subscriber) {
    this.subscribers.add(sub);
    this.start();
    return () => {
      this.subscribers.delete(sub);
      if (this.subscribers.size === 0 && this.rafId) {
        window.cancelAnimationFrame(this.rafId);
        this.rafId = 0;
      }
    };
  }
}

let sharedEngine: SharedDodecaEngine | null = null;
function getEngine() {
  if (!sharedEngine) sharedEngine = new SharedDodecaEngine();
  return sharedEngine;
}

export function HostDodecaAvatar({
  size = 24,
  radius = 7,
  active = false,
  paused = false,
  ariaLabel,
  className,
  style,
}: HostDodecaAvatarProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const subRef = useRef<Subscriber | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);

    const sub: Subscriber = {
      active,
      canvas,
      ctx: canvas.getContext("2d", { alpha: false }),
      paused,
      size,
      visible: true,
    };
    subRef.current = sub;
    const engine = getEngine();
    const unsubscribe = engine.subscribe(sub);

    const observer = new IntersectionObserver(
      ([entry]) => {
        sub.visible = entry.isIntersecting;
        if (sub.visible) engine.start();
      },
      { threshold: 0.01 },
    );
    observer.observe(canvas);

    const onVis = () => {
      if (!document.hidden && sub.visible) engine.start();
    };
    document.addEventListener("visibilitychange", onVis);

    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      unsubscribe();
      subRef.current = null;
    };
  }, [size]);

  useEffect(() => {
    if (!subRef.current) return;
    subRef.current.active = active;
    subRef.current.paused = paused;
    if (!paused) getEngine().start();
  }, [active, paused]);

  return (
    <span
      className={className}
      aria-label={ariaLabel}
      aria-hidden={ariaLabel ? undefined : true}
      style={{
        display: "inline-flex",
        width: size,
        height: size,
        flexShrink: 0,
        borderRadius: radius,
        overflow: "hidden",
        backgroundColor: "#000000",
        boxShadow: "inset 0 0 0 1px rgba(255, 255, 255, 0.08)",
        ...style,
      }}
    >
      <canvas
        ref={canvasRef}
        style={{
          display: "block",
          width: "100%",
          height: "100%",
        }}
      />
    </span>
  );
}

export default HostDodecaAvatar;
