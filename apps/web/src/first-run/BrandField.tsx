import { useEffect, useRef, useState, type RefObject } from 'react'
import { Mesh, Program, Renderer, Triangle } from 'ogl'
import type { FirstRunRole } from './first-run'
import './first-run-art.css'

const vertex = /* glsl */ `
  attribute vec2 uv;
  attribute vec2 position;
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position, 0.0, 1.0);
  }
`

// One continuous ordered-dither field draws both the atmosphere and the sprout.
// The crown is redrawn procedurally; no character texture or surface image is used.
const fragment = /* glsl */ `
  precision highp float;
  uniform vec2 uResolution;
  uniform float uDpr;
  uniform float uTime;
  uniform vec2 uPointer;
  uniform float uPointerActive;
  uniform vec3 uClick;
  uniform float uRole;
  uniform float uGrowth;
  uniform float uScale;
  uniform float uBase;
  varying vec2 vUv;
  const float PI = 3.14159265359;

  float bayer2(vec2 a) {
    a = floor(a);
    return fract(a.x / 2.0 + a.y * a.y * 0.75);
  }
  float bayer4(vec2 a) {
    return bayer2(0.5 * a) * 0.25 + bayer2(a);
  }
  vec2 turn(vec2 p, float angle) {
    float c = cos(angle);
    float s = sin(angle);
    return mat2(c, -s, s, c) * p;
  }
  float leafDistance(vec2 p, vec2 base, float size, float angle, float width, float bend, out vec2 local) {
    local = turn(p - base, -angle) / size;
    float y = clamp(local.y, 0.0, 1.0);
    float center = bend * sin(y * PI * 0.5);
    float profile = sin(pow(y, 0.9) * PI);
    float side = local.x - center;
    float asymmetry = mix(0.9, 1.08, step(0.0, side));
    float halfWidth = width * pow(max(0.0, profile), 0.82) * asymmetry;
    float sideDistance = abs(side) - halfWidth;
    float caps = max(-local.y, local.y - 1.0);
    return max(sideDistance, caps) * size;
  }
  float revealFromBase(float y, float growth) {
    return smoothstep(y - 0.09, y + 0.025, growth * 1.16);
  }

  void main() {
    float cellSize = 6.0 * uDpr;
    vec2 pixel = gl_FragCoord.xy;
    vec2 cell = floor(pixel / cellSize);
    vec2 p = (pixel - 0.5 * uResolution) / uResolution.y;
    float t = uTime * 0.16;
    vec2 pointerP = (uPointer - 0.5 * uResolution) / uResolution.y;

    float field = 0.46
      + 0.18 * sin(p.x * 4.0 + t)
      + 0.14 * sin(p.y * 5.2 - t * 0.72)
      + 0.10 * sin((p.x - p.y) * 3.2 + t * 0.55);
    field += 0.07 * sin(length(p + vec2(0.28, -0.08)) * 8.0 - t * 0.45);
    float pointerDistance = length(p - pointerP);
    field += exp(-pointerDistance * pointerDistance * 19.0) * uPointerActive * 0.22;

    float clickAge = uTime - uClick.z;
    float clickLive = step(0.0, clickAge) * step(clickAge, 1.7);
    float clickDistance = length(p - (uClick.xy - 0.5 * uResolution) / uResolution.y);
    float ripple = exp(-pow((clickDistance - clickAge * 0.24) * 15.0, 2.0)) * clickLive;
    field += ripple * 0.26;

    // Uniform scale around the rooted base keeps the crown's proportions at every box ratio.
    vec2 sp = (p - vec2(0.0, uBase)) / uScale + vec2(0.0, uBase);
    float wind = sin(t * 0.7) * 0.012 + clamp(pointerP.x, -0.4, 0.4) * uPointerActive * 0.085;
    vec2 leftUV;
    vec2 rightUV;
    float leftDistance = leafDistance(sp, vec2(0.0, -0.12), 0.62, -0.82 + wind, 0.20, -0.14, leftUV);
    float rightDistance = leafDistance(sp, vec2(0.0, -0.12), 0.78, 0.62 + wind * 0.72, 0.18, 0.11, rightUV);
    float stemY = (sp.y - uBase) / (-0.12 - uBase);
    float stemT = clamp(stemY, 0.0, 1.0);
    // The stalk meets the leaf junction dead centre and flares slightly where it meets the ground.
    float stemCenter = 0.026 * sin((1.0 - stemT) * 1.35);
    float stemHalf = 0.016 - 0.0075 * stemT;
    float stemDistance = max(abs(sp.x - stemCenter) - stemHalf, max(-stemY, stemY - 1.0));

    float leftReveal = revealFromBase(leftUV.y, uGrowth);
    float rightReveal = revealFromBase(rightUV.y, clamp((uGrowth - 0.08) / 0.92, 0.0, 1.0));
    float stemReveal = revealFromBase(stemY, uGrowth * 1.3);
    float leftDensity = (1.0 - smoothstep(-0.035, 0.045, leftDistance)) * leftReveal;
    float rightDensity = (1.0 - smoothstep(-0.035, 0.045, rightDistance)) * rightReveal;
    float stemDensity = (1.0 - smoothstep(-0.018, 0.026, stemDistance)) * stemReveal;
    float crown = max(max(leftDensity, rightDensity), stemDensity);

    float threshold = bayer4(cell);
    vec2 localDot = fract(pixel / cellSize) - 0.5;
    float dotShape = 1.0 - smoothstep(0.27, 0.39, length(localDot));

    float crownGrain = 0.91 + 0.09 * sin(sp.y * 11.0 + sp.x * 7.0 - t * 0.35);
    float crownDot = step(threshold, crown * crownGrain);
    float crownInk = crownDot * dotShape * (0.57 + crown * 0.25);

    // The midribs are made by opening the same dot field, never by drawing a solid image.
    float leftMidrib = exp(-abs(leftUV.x + 0.14 * sin(clamp(leftUV.y, 0.0, 1.0) * PI * 0.5)) * 145.0)
      * smoothstep(0.12, 0.25, leftUV.y) * (1.0 - smoothstep(0.72, 0.92, leftUV.y)) * step(leftDistance, 0.0);
    float rightMidrib = exp(-abs(rightUV.x - 0.11 * sin(clamp(rightUV.y, 0.0, 1.0) * PI * 0.5)) * 145.0)
      * smoothstep(0.12, 0.25, rightUV.y) * (1.0 - smoothstep(0.72, 0.92, rightUV.y)) * step(rightDistance, 0.0);
    crownInk *= 1.0 - max(leftMidrib, rightMidrib) * 0.4;

    float backgroundDot = step(threshold, field);
    float backgroundInk = backgroundDot * dotShape * (0.12 + field * 0.30) * (1.0 - crown * 0.72);
    float inkAmount = max(backgroundInk, crownInk);

    vec3 purple = vec3(0.6, 0.623529, 0.909804);
    vec3 mint = vec3(0.647059, 0.843137, 0.780392);
    float backgroundPosition = p.x + sin(p.y * 3.0 + t * 0.5) * 0.26 + uRole * 0.14;
    vec3 backgroundColor = mix(purple, mint, smoothstep(-0.58, 0.62, backgroundPosition));
    vec3 crownColor = mix(purple, mint, smoothstep(-0.15, 0.16, sp.x + sp.y * 0.12));
    vec3 ink = mix(backgroundColor, crownColor, clamp(crown * 1.5, 0.0, 1.0));
    vec3 paper = vec3(0.988235, 0.984314, 0.996078);

    float quiet = 1.0 - 0.66 * (1.0 - smoothstep(0.08, 0.72, vUv.x)) * smoothstep(0.42, 0.9, vUv.y);
    vec3 color = mix(paper, ink, inkAmount * quiet);
    gl_FragColor = vec4(color, 1.0);
  }
`

function useReducedMotionPreference() {
  const [reduced, setReduced] = useState(() => typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches : false)
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    const update = () => setReduced(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  return reduced
}

function DitherBackground({ hostRef, reducedMotion, role }: {
  hostRef: RefObject<HTMLDivElement | null>
  reducedMotion: boolean
  role: FirstRunRole
}) {
  const mountRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const mount = mountRef.current
    const host = hostRef.current
    if (!mount || !host) return

    let renderer: Renderer
    try {
      renderer = new Renderer({ alpha: false, antialias: false, dpr: Math.min(window.devicePixelRatio || 1, 1.5) })
    } catch {
      mount.dataset.fallback = 'true'
      return
    }
    const gl = renderer.gl
    gl.canvas.setAttribute('aria-hidden', 'true')
    mount.appendChild(gl.canvas)

    const geometry = new Triangle(gl)
    const program = new Program(gl, {
      vertex,
      fragment,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uResolution: { value: [1, 1] },
        uDpr: { value: renderer.dpr },
        uTime: { value: reducedMotion ? 4 : 0 },
        uPointer: { value: [0, 0] },
        uPointerActive: { value: 0 },
        uClick: { value: [0, 0, -10] },
        uRole: { value: role === 'teacher' ? 1 : 0 },
        uGrowth: { value: reducedMotion ? 1 : 0 },
        uScale: { value: 0.72 },
        uBase: { value: -0.52 },
      },
    })
    const mesh = new Mesh(gl, { geometry, program })
    const startedAt = performance.now()
    const render = () => renderer.render({ scene: mesh })
    const resize = () => {
      const { width, height } = mount.getBoundingClientRect()
      if (width < 1 || height < 1) return
      renderer.setSize(width, height)
      program.uniforms.uResolution.value = [gl.canvas.width, gl.canvas.height]
      program.uniforms.uDpr.value = renderer.dpr
      program.uniforms.uScale.value = width < 520 ? 0.60 : height < 600 ? 0.60 : 0.72
      program.uniforms.uBase.value = width < 520 ? -0.60 : -0.52
      render()
    }
    const observer = new ResizeObserver(resize)
    observer.observe(mount)
    resize()

    if (reducedMotion) return () => {
      observer.disconnect()
      geometry.remove()
      gl.canvas.remove()
      gl.getExtension('WEBGL_lose_context')?.loseContext()
    }

    let frame = 0
    let visible = true
    let previous = 0
    const tick = (now: number) => {
      frame = 0
      if (!visible || document.hidden) return
      if (now - previous >= 1000 / 30) {
        previous = now
        const progress = Math.min(1, Math.max(0, (now - startedAt - 120) / 1250))
        program.uniforms.uGrowth.value = 1 - Math.pow(1 - progress, 3)
        program.uniforms.uTime.value = now / 1000
        render()
      }
      frame = requestAnimationFrame(tick)
    }
    const start = () => {
      if (!frame && visible && !document.hidden) frame = requestAnimationFrame(tick)
    }
    const onVisibility = () => {
      if (document.hidden) {
        cancelAnimationFrame(frame)
        frame = 0
      } else start()
    }
    const intersection = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting
      if (visible) start()
      else {
        cancelAnimationFrame(frame)
        frame = 0
      }
    })
    intersection.observe(mount)

    const setPointer = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return
      const rect = mount.getBoundingClientRect()
      program.uniforms.uPointer.value = [
        (event.clientX - rect.left) * renderer.dpr,
        (rect.bottom - event.clientY) * renderer.dpr,
      ]
      program.uniforms.uPointerActive.value = 1
    }
    const onLeave = () => { program.uniforms.uPointerActive.value = 0 }
    const onDown = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return
      setPointer(event)
      const [x, y] = program.uniforms.uPointer.value as number[]
      program.uniforms.uClick.value = [x, y, performance.now() / 1000]
    }
    host.addEventListener('pointermove', setPointer)
    host.addEventListener('pointerleave', onLeave)
    host.addEventListener('pointerdown', onDown)
    document.addEventListener('visibilitychange', onVisibility)
    start()

    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      intersection.disconnect()
      host.removeEventListener('pointermove', setPointer)
      host.removeEventListener('pointerleave', onLeave)
      host.removeEventListener('pointerdown', onDown)
      document.removeEventListener('visibilitychange', onVisibility)
      geometry.remove()
      gl.canvas.remove()
      gl.getExtension('WEBGL_lose_context')?.loseContext()
    }
  }, [hostRef, reducedMotion, role])

  return <div ref={mountRef} className="fr-brand-dither" aria-hidden="true" />
}

export function BrandField({ role }: { role: FirstRunRole }) {
  const hostRef = useRef<HTMLDivElement>(null)
  const reducedMotion = useReducedMotionPreference()
  return <div ref={hostRef} className="fr-brand-field" data-role={role} aria-hidden="true">
    <DitherBackground hostRef={hostRef} reducedMotion={reducedMotion} role={role} />
  </div>
}
