// 循阶空态线稿：2:1 正交相机，只画可见面。
// 几何与已验收的六张图一致；改形状前先确认投影、遮挡顺序和圆角侧壁的可见段。
const C = Math.cos(Math.PI / 6)
const TAU = Math.PI * 2
const n = (v: number) => Math.round(v * 1000) / 1000

export type ArtKey = 'tasks' | 'library' | 'review' | 'inbox' | 'courses' | 'connect' | 'locked'
export interface ArtShape { d: string; cls: string; fillRule?: 'evenodd'; strokeWidth?: number }
export interface Art { viewBox: string; transform: string; shapes: ArtShape[] }
type Point = [number, number, number?]

class Scene {
  shapes: ArtShape[] = []
  pts: [number, number][] = []

  P(x: number, y: number, z = 0): [number, number] {
    const p: [number, number] = [(x - y) * C, (x + y) * 0.5 - z]
    this.pts.push(p)
    return p
  }

  add(shape: ArtShape) { this.shapes.push(shape); return this }

  pathD(points: Point[], close = false) {
    return points.map(([x, y, z = 0], i) => {
      const [px, py] = this.P(x, y, z)
      return `${i ? 'L' : 'M'}${n(px)} ${n(py)}`
    }).join(' ') + (close ? ' Z' : '')
  }

  path(points: Point[], cls = 'ln', close = false) {
    return this.add({ d: this.pathD(points, close), cls })
  }

  poly(points: Point[], cls = 'face') { return this.path(points, cls, true) }
  line(a: Point, b: Point, cls = 'detail') { return this.path([a, b], cls) }

  box(x: number, y: number, z: number, w: number, d: number, h: number,
    opt: { top?: string; front?: string; right?: string } = {}) {
    const { top = 'face', front = 'side', right = 'side' } = opt
    const p = (a: number, b: number, c: number): Point => [x + a, y + b, z + c]
    this.poly([p(w, 0, h), p(w, d, h), p(w, d, 0), p(w, 0, 0)], right)
    this.poly([p(0, d, h), p(w, d, h), p(w, d, 0), p(0, d, 0)], front)
    this.poly([p(0, 0, h), p(w, 0, h), p(w, d, h), p(0, d, h)], top)
    return this
  }

  prism(ring: [number, number][], z: number, h: number, opt: { top?: string; side?: string } = {}) {
    const { top = 'face', side = 'side' } = opt
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length]
      const dx = b[0] - a[0], dy = b[1] - a[1]
      // 平面环按逆时针排；外法线为 [dy, -dx]，只画朝向观察者的侧面。
      if (dy - dx > 0) this.poly([[a[0], a[1], z], [b[0], b[1], z], [b[0], b[1], z + h], [a[0], a[1], z + h]], side)
    }
    this.poly(ring.map(([x, y]) => [x, y, z + h] as Point), top)
    return this
  }

  roundedXZ(x0: number, z0: number, w: number, h: number, r: number, y: number, steps = 7): Point[] {
    const pts: Point[] = []
    const corner = (cx: number, cz: number, a0: number) => {
      for (let i = 0; i <= steps; i++) {
        const a = a0 + Math.PI / 2 * i / steps
        pts.push([cx + Math.cos(a) * r, y, cz + Math.sin(a) * r])
      }
    }
    corner(x0 + w - r, z0 + h - r, 0)
    corner(x0 + r, z0 + h - r, Math.PI / 2)
    corner(x0 + r, z0 + r, Math.PI)
    corner(x0 + w - r, z0 + r, Math.PI * 1.5)
    return pts
  }

  roundedYZ(x: number, y0: number, z0: number, w: number, h: number, r: number, steps = 7): Point[] {
    return this.roundedXZ(y0, z0, w, h, r, x, steps).map(([y, fixed, z]) => [fixed, y, z] as Point)
  }

  roundedFaceYZ(x: number, y0: number, z0: number, w: number, h: number, r: number, cls = 'face') {
    return this.path(this.roundedYZ(x, y0, z0, w, h, r), cls, true)
  }

  roundedPrismXZ(x0: number, z0: number, w: number, h: number, r: number, y0: number, depth: number) {
    const ring = this.roundedXZ(x0, z0, w, h, r, 0)
    const visible = ring.map((a, i) => {
      const b = ring[(i + 1) % ring.length]
      return (b[2]! - a[2]!) - (b[0] - a[0]) > 0
    })
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length]
      if (!visible[i]) continue
      this.poly([[a[0], y0, a[2]], [b[0], y0, b[2]], [b[0], y0 + depth, b[2]], [a[0], y0 + depth, a[2]]], 'side-fill')
      this.line([a[0], y0, a[2]], [b[0], y0, b[2]], 'ln')
      if (!visible[(i - 1 + ring.length) % ring.length]) this.line([a[0], y0, a[2]], [a[0], y0 + depth, a[2]], 'ln')
    }
    this.path(ring.map(([x, , z]) => [x, y0 + depth, z] as Point), 'face', true)
  }

  circleXY(cx: number, cy: number, z: number, r: number, cls = 'detail', steps = 32) {
    const pts: Point[] = []
    for (let i = 0; i < steps; i++) {
      const a = i / steps * TAU
      pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r, z])
    }
    return this.path(pts, cls, true)
  }

  tube(points: Point[], outer = 4.4, inner = 2.4) {
    const d = this.pathD(points)
    this.add({ d, cls: 'tube-out', strokeWidth: outer })
    this.add({ d, cls: 'tube-in', strokeWidth: inner })
  }

  bezier(p0: Point, p1: Point, p2: Point, p3: Point, steps = 40): Point[] {
    const pts: Point[] = []
    for (let i = 0; i <= steps; i++) {
      const t = i / steps, u = 1 - t
      pts.push([0, 1, 2].map(k => u ** 3 * p0[k]! + 3 * u * u * t * p1[k]! + 3 * u * t * t * p2[k]! + t ** 3 * p3[k]!) as Point)
    }
    return pts
  }

  // 统一落进 240×168 画布：内容按包围盒等比缩放并居中，留 18 的安全边。
  finish(): Art {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const [x, y] of this.pts) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x)
      minY = Math.min(minY, y); maxY = Math.max(maxY, y)
    }
    const pad = 18, W = 240, H = 168
    const scale = Math.min((W - pad * 2) / (maxX - minX), (H - pad * 2) / (maxY - minY))
    const tx = W / 2 - (minX + maxX) / 2 * scale
    const ty = H / 2 - (minY + maxY) / 2 * scale
    return {
      viewBox: `0 0 ${W} ${H}`,
      transform: `translate(${n(tx)} ${n(ty)}) scale(${n(scale)})`,
      shapes: this.shapes,
    }
  }
}

export function scene(key: ArtKey): Art { return builders[key]() }

const builders: Record<ArtKey, () => Art> = {
  // 任务：写字板、被弹簧夹压住的纸、三条印刷清单（空清单，不做伪勾选）。
  tasks() {
    const s = new Scene()
    s.box(-2.1, -3.35, 0, 4.2, 6.7, 0.24)
    s.box(-1.82, -2.92, 0.24, 3.64, 5.94, 0.06)
    s.box(-1.05, -3.27, 0.24, 2.1, 0.52, 0.16)
    s.box(-0.58, -3.18, 0.4, 1.16, 0.3, 0.1)
    s.line([-0.4, -3.03, 0.505], [0.4, -3.03, 0.505], 'detail')
    const z = 0.305
    s.line([-1.3, -2.18, z], [1.22, -2.18, z], 'ink')
    s.line([-1.3, -1.76, z], [0.4, -1.76, z], 'detail')
    for (const y of [-0.9, 0.72, 2.34]) {
      const x = -1.35, size = 0.58
      s.path([[x, y, z], [x + size, y, z], [x + size, y + size, z], [x, y + size, z]], 'detail', true)
      s.line([-0.52, y + 0.29, z], [1.27, y + 0.29, z], 'detail')
    }
    return s.finish()
  },

  // 资料：四份有厚度的文件，向后错层，每份带真实索引舌片。
  library() {
    const s = new Scene()
    const w = 4.6, d = 5.0, t = 0.14
    for (let i = 0; i < 4; i++) {
      const x = -2.2 - i * 0.18
      const y = -1.1 - i * 0.48
      const z = i * 0.18
      const tabX = x + 3.25 - (i % 2) * 0.35
      s.box(tabX, y - 0.45, z, 0.95, 0.45, t)
      s.box(x, y, z, w, d, t)
      s.line([x + 0.14, y + d + 0.002, z + t * 0.52], [x + w - 0.14, y + d + 0.002, z + t * 0.52], 'detail')
    }
    const x = -2.74, y = -2.54, z = 0.68
    s.line([x + 0.48, y + 0.76, z], [x + 2.65, y + 0.76, z], 'ink')
    for (const [i, yy] of [1.55, 2.22, 2.89].entries()) {
      s.line([x + 0.48, y + yy, z], [x + (i === 2 ? 2.55 : 3.45), y + yy, z], 'detail')
    }
    s.path([[x + 0.48, y + 3.7, z], [x + 1.55, y + 3.7, z], [x + 1.55, y + 4.25, z], [x + 0.48, y + 4.25, z]], 'detail', true)
    return s.finish()
  },

  // 审阅：低边收件托盘。远壁 → 纸面与笔 → 近壁，遮挡顺序固定。
  review() {
    const s = new Scene()
    const x = -2.6, y = -2.25, w = 5.2, d = 4.5, wall = 0.18
    s.box(x, y, 0, w, d, 0.12)
    s.box(x, y, 0.12, w, wall, 0.72)
    s.box(x, y + wall, 0.12, wall, d - wall, 0.58)
    for (let i = 0; i < 3; i++) s.box(-2.28 + i * 0.04, -1.75 + i * 0.04, 0.12 + i * 0.06, 4.35, 3.45, 0.06)
    const z = 0.305
    s.line([-1.78, -1.16, z], [0.62, -1.16, z], 'ink')
    s.line([-1.78, -0.55, z], [0.9, -0.55, z], 'detail')
    s.line([-1.78, 0.06, z], [0.55, 0.06, z], 'detail')
    s.line([-1.78, 0.67, z], [0.15, 0.67, z], 'detail')
    s.path([[-1.78, 1.12, z], [-0.42, 1.12, z], [-0.42, 1.5, z], [-1.78, 1.5, z]], 'detail', true)
    s.box(1.35, -0.78, z, 0.24, 2.15, 0.1)
    s.prism([[1.35, 1.37], [1.59, 1.37], [1.47, 1.7]], z, 0.1)
    s.poly([[1.431, 1.603, z + 0.102], [1.509, 1.603, z + 0.102], [1.47, 1.7, z + 0.102]], 'sunk')
    s.line([1.35, -0.55, z + 0.102], [1.59, -0.55, z + 0.102], 'detail')
    s.box(x + w - wall, y + wall, 0.12, wall, d - wall, 0.58)
    s.box(x + wall, y + d - wall, 0.12, w - wall * 2, wall, 0.22)
    return s.finish()
  },

  // 收件箱：空托盘。前口留一道取件缺口，底板上什么都没有——空本身就是这句话。
  inbox() {
    const s = new Scene()
    const x = -2.45, y = -2.05, w = 4.9, d = 4.1, wall = 0.2
    s.box(x, y, 0, w, d, 0.14, { top: 'side' })
    s.box(x, y, 0.14, w, wall, 1.1)
    s.box(x, y + wall, 0.14, wall, d - wall, 0.72)
    s.box(x + w - wall, y + wall, 0.14, wall, d - wall, 0.72)
    const notch = 1.44, seg = (w - wall * 2 - notch) / 2
    s.box(x + wall, y + d - wall, 0.14, seg, wall, 0.5)
    s.box(x + wall + seg + notch, y + d - wall, 0.14, seg, wall, 0.5)
    s.line([x + wall + seg, y + d - wall, 0.141], [x + wall + seg + notch, y + d - wall, 0.141], 'detail')
    return s.finish()
  },

  // 课程：两本有封面、页块和书脊的书；书签只挂在上书前口。
  courses() {
    const s = new Scene()
    const book = (x: number, y: number, z: number, w: number, d: number, pageH: number, coverH: number) => {
      s.box(x - 0.08, y - 0.08, z, w + 0.16, d + 0.16, coverH)
      s.box(x, y, z + coverH, w, d, pageH, { front: 'face', right: 'face' })
      s.box(x - 0.08, y - 0.08, z + coverH + pageH, w + 0.16, d + 0.16, coverH)
      s.poly([
        [x - 0.02, y + d + 0.082, z + coverH],
        [x + w + 0.02, y + d + 0.082, z + coverH],
        [x + w + 0.02, y + d + 0.082, z + coverH + pageH],
        [x - 0.02, y + d + 0.082, z + coverH + pageH],
      ], 'detail-face')
      for (const zz of [z + coverH + 0.12, z + coverH + pageH - 0.12]) {
        s.line([x + 0.12, y + d + 0.084, zz], [x + w - 0.12, y + d + 0.084, zz], 'detail')
      }
      for (const f of [0.25, 0.5, 0.75]) {
        const zz = z + coverH + pageH * f
        s.line([x + w + 0.002, y + 0.15, zz], [x + w + 0.002, y + d - 0.15, zz], 'detail')
      }
    }
    book(-2.65, -1.9, 0, 5.3, 3.8, 0.62, 0.11)
    book(-1.95, -1.35, 0.84, 4.35, 3.05, 0.5, 0.1)
    const z = 1.545
    s.line([-1.38, -0.72, z], [1.15, -0.72, z], 'ink')
    s.line([-1.38, -0.22, z], [0.45, -0.22, z], 'detail')
    s.poly([
      [2.485, 0.63, 1.34], [2.485, 0.94, 1.34],
      [2.485, 0.94, 0.9], [2.485, 0.785, 1.03], [2.485, 0.63, 0.9],
    ], 'face')
    s.line([2.487, 0.63, 1.28], [2.487, 0.94, 1.28], 'detail')
    return s.finish()
  },

  // 连接：插脚和插孔共用 y/z 坐标，沿 x 轴拔出，保留真实装配关系。
  connect() {
    const s = new Scene()
    const cable = s.bezier([1.67, 0, 1.57], [2.25, 0.15, 1.4], [2.4, 1.0, 0.35], [1.75, 1.55, 0.12])
    s.tube(cable, 4.4, 2.4)
    s.box(-2.5, -1.35, 0, 0.28, 2.7, 3.1)
    s.roundedFaceYZ(-2.215, -1.16, 0.18, 2.32, 2.74, 0.18, 'face')
    for (const yy of [-0.49, 0.27]) s.roundedFaceYZ(-2.21, yy, 1.26, 0.22, 0.62, 0.075, 'sunk')
    for (const yy of [-0.46, 0.3]) s.box(-1.65, yy, 1.29, 1.1, 0.16, 0.56)
    s.box(-0.55, -0.68, 0.82, 1.65, 1.36, 1.55)
    s.roundedFaceYZ(1.105, -0.5, 1.0, 1.0, 1.18, 0.16, 'detail-face')
    s.box(1.1, -0.24, 1.33, 0.32, 0.48, 0.48)
    s.box(1.42, -0.18, 1.39, 0.25, 0.36, 0.36)
    return s.finish()
  },

  // 锁定：挂锁；圆角锁体、半圆锁梁插入顶部两个孔位，正面连续钥匙孔。
  locked() {
    const s = new Scene()
    s.roundedPrismXZ(-1.65, 0, 3.3, 1.85, 0.28, -0.72, 1.44)
    const r = 0.78, shoulder = 2.55
    s.circleXY(-r, 0, 1.852, 0.17, 'sunk')
    s.circleXY(r, 0, 1.852, 0.17, 'sunk')
    const shackle: Point[] = [[-r, 0, 1.86], [-r, 0, shoulder]]
    for (let i = 0; i <= 36; i++) {
      const a = Math.PI - Math.PI * i / 36
      shackle.push([Math.cos(a) * r, 0, shoulder + Math.sin(a) * r])
    }
    shackle.push([r, 0, 1.86])
    s.tube(shackle, 7.2, 4.2)
    const y = 0.725, cx = 0, cz = 1.02, kr = 0.19
    const key: Point[] = []
    for (let i = 0; i <= 24; i++) {
      const a = Math.PI - Math.PI * i / 24
      key.push([cx + Math.cos(a) * kr, y, cz + Math.sin(a) * kr])
    }
    key.push([0.075, y, 0.87], [0.13, y, 0.5], [-0.13, y, 0.5], [-0.075, y, 0.87])
    s.path(key, 'sunk', true)
    return s.finish()
  },
}
