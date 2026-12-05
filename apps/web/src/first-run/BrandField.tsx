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
  uniform vec4 uPlate;
  uniform float uSpread;
  uniform float uDust;
  varying vec2 vUv;
  const float PI = 3.14159265359;

  float bayer2(vec2 a) {
    a = floor(a);
    return fract(a.x / 2.0 + a.y * a.y * 0.75);
  }
  float bayer4(vec2 a) {
    return bayer2(0.5 * a) * 0.25 + bayer2(a);
  }
  // 64 steps instead of 16, so a fading field can thin below one grain per 4x4 block.
  float bayer8(vec2 a) {
    return bayer4(0.5 * a) * 0.25 + bayer2(a);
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
  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }
  float noise2(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
      mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
  }

  void main() {
    float cellSize = 6.0 * uDpr;
    vec2 pixel = gl_FragCoord.xy;
    vec2 cell = floor(pixel / cellSize);
    // The plate box travels in from the DOM, so the field can spill across the whole page.
    vec2 plateMin = uPlate.xy;
    vec2 plateMax = uPlate.zw;
    vec2 core = max(plateMax - plateMin, vec2(8.0));
    vec2 plateUv = (pixel - plateMin) / core;
    vec2 p = (pixel - 0.5 * (plateMin + plateMax)) / core.y;
    float t = uTime * 0.16;
    vec2 pointerP = (uPointer - 0.5 * (plateMin + plateMax)) / core.y;

    float field = 0.52
      + 0.17 * sin(p.x * 4.0 + t)
      + 0.13 * sin(p.y * 5.2 - t * 0.72)
      + 0.09 * sin((p.x - p.y) * 3.2 + t * 0.55);
    field += 0.055 * sin(length(p + vec2(0.28, -0.08)) * 8.0 - t * 0.45);
    float pointerDistance = length(p - pointerP);
    field += exp(-pointerDistance * pointerDistance * 19.0) * uPointerActive * 0.22;

    // The field stays whole across the whole plate, then thins out through a drifting coast outside it.
    float drift = t * 0.11;
    float coast = noise2(plateUv * vec2(2.2, 2.8) + vec2(3.1, 1.7) + vec2(drift, -drift * 0.6)) * 0.54
      + noise2(plateUv * vec2(5.4, 6.6) + vec2(-2.3, 4.4) + vec2(-drift * 0.8, drift * 0.4)) * 0.28
      + noise2(plateUv * vec2(9.2, 10.8) + vec2(1.4, -3.8) + vec2(drift * 1.3, drift * 0.5)) * 0.18;
    // Distance from the plate box in CSS px; the field thins with distance instead of ending at a box.
    vec2 outward = max(plateMin - pixel, pixel - plateMax) / uDpr;
    outward.x *= mix(1.0, 1.75, step(plateMax.x, pixel.x));
    float outside = max(outward.x, outward.y);
    // Near the plate the coast sways the edge; further out the fade evens into a clean screen.
    float waviness = exp(-outside / (uSpread * 1.6));
    float spread = uSpread * mix(1.0, 0.82 + 0.30 * coast, waviness);
    float travel = max(outside, 0.0) / spread;
    // A fast fringe off the plate plus a long, thin dust that carries the field to the page edges.
    float fringe = exp(-pow(travel * 1.25, 2.0));
    float dust = uDust * 0.15 * exp(-pow(travel * 0.21, 1.05));
    float dissolve = min(1.0, fringe + dust);

    float clickAge = uTime - uClick.z;
    float clickLive = step(0.0, clickAge) * step(clickAge, 1.7);
    float clickDistance = length(p - (uClick.xy - 0.5 * uResolution) / uResolution.y);
    float ripple = exp(-pow((clickDistance - clickAge * 0.24) * 15.0, 2.0)) * clickLive;
    field += ripple * 0.26;

    // Uniform scale around the rooted base keeps the crown's proportions at every box ratio.
    vec2 sp = (p - vec2(0.0, uBase)) / uScale + vec2(0.0, uBase);
    vec2 leftUV;
    vec2 rightUV;
    float leftDistance = leafDistance(sp, vec2(0.0, -0.12), 0.62, -0.82, 0.20, -0.14, leftUV);
    float rightDistance = leafDistance(sp, vec2(0.0, -0.12), 0.78, 0.62, 0.18, 0.11, rightUV);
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
    // Grains shrink as well as thin out, so the edge reads as spray, not a cut.
    float grainScale = mix(0.82, 1.0, dissolve);
    float dotShape = 1.0 - smoothstep(0.27 * grainScale, 0.39 * grainScale, length(localDot));
    // The sprout prints with a heavier grain than the atmosphere.
    float crownShape = 1.0 - smoothstep(0.30 * grainScale, 0.44 * grainScale, length(localDot));

    // The stalk stays rooted to the bottom edge; everything else thins with the coast.
    float rooted = max(crown * dissolve, stemDensity);
    // bayer4 can land on exactly 0, so a zero-coverage cell would still ink; gate it.
    float crownDot = step(threshold, rooted) * step(0.002, rooted);
    float crownInk = crownDot * crownShape * (0.66 + crown * 0.26);

    // The midribs are made by opening the same dot field, never by drawing a solid image.
    float leftMidrib = exp(-abs(leftUV.x + 0.14 * sin(clamp(leftUV.y, 0.0, 1.0) * PI * 0.5)) * 145.0)
      * smoothstep(0.12, 0.25, leftUV.y) * (1.0 - smoothstep(0.72, 0.92, leftUV.y)) * step(leftDistance, 0.0);
    float rightMidrib = exp(-abs(rightUV.x - 0.11 * sin(clamp(rightUV.y, 0.0, 1.0) * PI * 0.5)) * 145.0)
      * smoothstep(0.12, 0.25, rightUV.y) * (1.0 - smoothstep(0.72, 0.92, rightUV.y)) * step(rightDistance, 0.0);
    crownInk *= 1.0 - max(leftMidrib, rightMidrib) * 0.4;

    // The far field drops the drifting sine and thins evenly, so the right column stays tidy.
    float farness = 1.0 - exp(-outside / (uSpread * 1.2));
    float coverage = mix(field, 0.52, farness * 0.88) * dissolve;
    float backgroundDot = step(bayer8(cell), coverage) * step(0.004, coverage);
    float backgroundInk = backgroundDot * dotShape * (0.19 + field * 0.38)
      * (1.0 - crown * 0.72) * mix(0.76, 1.0, dissolve);
    float inkAmount = max(backgroundInk, crownInk);

    vec3 purple = vec3(0.6, 0.623529, 0.909804);
    vec3 mint = vec3(0.647059, 0.843137, 0.780392);
    float backgroundPosition = p.x + sin(p.y * 3.0 + t * 0.5) * 0.26 + uRole * 0.14;
    vec3 backgroundColor = mix(purple, mint, smoothstep(-0.58, 0.62, backgroundPosition));
    vec3 crownColor = mix(purple, mint, smoothstep(-0.15, 0.16, sp.x + sp.y * 0.12));
    vec3 ink = mix(backgroundColor, crownColor, clamp(crown * 1.5, 0.0, 1.0));
    vec3 paper = vec3(1.0);

    float quiet = 1.0 - 0.62 * (1.0 - smoothstep(0.08, 0.72, plateUv.x)) * smoothstep(0.42, 0.9, plateUv.y);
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
    // A remount (React strict mode, a role change) must not leave the previous
    // canvas behind: two stacked opaque canvases show as a hard-edged patch.
    mount.replaceChildren(gl.canvas)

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
        uPlate: { value: [0, 0, 1, 1] },
        uSpread: { value: 150 },
        uDust: { value: 1 },
      },
    })
    const mesh = new Mesh(gl, { geometry, program })
    const startedAt = performance.now()
    const render = () => renderer.render({ scene: mesh })
    // The plate travels in from the DOM every frame: the fixed canvas has to follow layout and scroll.
    // The plate box is the artwork's coordinate frame. Measure the grid cell
    // itself: an inner box whose containing block misses (an animation frame, a
    // stylesheet that has not applied yet) would otherwise stretch to the page
    // and shift the sprout off centre.
    const plateElement = (host.closest('.fr-plate') as HTMLElement | null) ?? host
    const syncLayout = () => {
      const plate = plateElement.getBoundingClientRect()
      if (plate.width < 1 || plate.height < 1) return
      const canvasBox = gl.canvas.getBoundingClientRect()
      // Plate rect in canvas pixels, y flipped to match gl_FragCoord.
      const x = (plate.left - canvasBox.left) * renderer.dpr
      const right = (plate.right - canvasBox.left) * renderer.dpr
      const bottom = (canvasBox.bottom - plate.bottom) * renderer.dpr
      const top = (canvasBox.bottom - plate.top) * renderer.dpr
      program.uniforms.uPlate.value = [x, bottom, right, top]
      // The halo reaches about a quarter plate height, but never further than the page has margin.
      const room = Math.min(
        plate.left - canvasBox.left,
        canvasBox.right - plate.right,
        plate.top - canvasBox.top,
        canvasBox.bottom - plate.bottom,
      )
      program.uniforms.uSpread.value = Math.max(40, Math.min(plate.height * 0.24, room * 1.6))
      // The long dust needs page around the plate; stacked layouts get the tight fringe only.
      program.uniforms.uDust.value = Math.min(1, Math.max(0, (canvasBox.width - plate.width) / 420))
      program.uniforms.uScale.value = plate.width < 520 ? 0.60 : plate.height < 600 ? 0.60 : 0.72
      program.uniforms.uBase.value = plate.width < 520 ? -0.60 : -0.52
    }
    let size = { width: 0, height: 0, dpr: 0 }
    // The window can settle after the first paint (initial size, zoom, a display
    // change). A drawing buffer left smaller than its CSS box shows as a blank
    // rectangle, so every frame re-checks the box instead of trusting one resize.
    const resize = () => {
      const { width, height } = mount.getBoundingClientRect()
      if (width < 1 || height < 1) return
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
      if (width === size.width && height === size.height && dpr === size.dpr) return
      size = { width, height, dpr }
      renderer.dpr = dpr
      renderer.setSize(width, height)
      program.uniforms.uResolution.value = [gl.canvas.width, gl.canvas.height]
      program.uniforms.uDpr.value = renderer.dpr
      syncLayout()
      render()
    }
    const observer = new ResizeObserver(resize)
    observer.observe(mount)
    resize()
    // One more pass after the first layout settles (fonts, grid) so the plate box is final.
    requestAnimationFrame(resize)
    void document.fonts?.ready.then(() => { resize(); syncLayout(); render() })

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
        resize()
        syncLayout()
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
