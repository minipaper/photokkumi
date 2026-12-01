import { clampEmoticonOutputSize, resampleRgbaPremul } from '../shared/emoticon'
import { bundledFont, fontFamilyList } from '../shared/fonts'
import {
  captionLines, dividerLayout, type BubbleStyle, type CaptionSpec, type DividerIcon, type DividerSpec
} from '../shared/maker-extra'
import { mix, type Ctx } from './sticker-draw'

/**
 * Drawing for the 구분선 and 캐릭터 문구 kinds. Icons are drawn here with canvas paths (own artwork, no image files).
 * Preview, cards and the saved PNG all come from renderDivider() / renderCaption().
 */
export const fontBold = (font: string) => !!bundledFont(font)?.files[700]
const fontCss = (font: string, size: number) => `${fontBold(font) ? 700 : 400} ${size}px ${fontFamilyList(font)}`

/** One divider icon centered at (cx, cy) inside a box of radius r, filled with `color`/`point` and outlined. */
export function drawDividerIcon(c: Ctx, icon: DividerIcon, cx: number, cy: number, r: number, color: string, point: string, outline: string) {
  c.save()
  c.translate(cx, cy)
  c.lineWidth = Math.max(1.6, r * 0.13); c.strokeStyle = outline; c.fillStyle = color
  c.lineJoin = 'round'; c.lineCap = 'round'; c.setLineDash([])
  const paint = () => { c.fill(); c.stroke() }
  const ellipse = (x: number, y: number, rx: number, ry: number, rotation: number, fill = color) => {
    c.fillStyle = fill; c.beginPath(); c.ellipse(x, y, rx, ry, rotation, 0, Math.PI * 2); paint()
  }
  const disc = (x: number, y: number, radius: number, fill = color) => ellipse(x, y, radius, radius, 0, fill)
  switch (icon) {
    case 'heart':
      c.beginPath(); c.moveTo(0, r * 0.74)
      c.bezierCurveTo(-r * 1.15, r * 0.05, -r * 0.92, -r * 0.98, 0, -r * 0.3)
      c.bezierCurveTo(r * 0.92, -r * 0.98, r * 1.15, r * 0.05, 0, r * 0.74)
      c.closePath(); paint()
      c.fillStyle = point; c.beginPath(); c.ellipse(-r * 0.4, -r * 0.3, r * 0.14, r * 0.09, -0.6, 0, Math.PI * 2); c.fill()
      break
    case 'star':
      c.beginPath()
      for (let i = 0; i < 10; i++) {
        const angle = i * Math.PI / 5 - Math.PI / 2, radius = i % 2 ? r * 0.46 : r * 0.94
        c.lineTo(Math.cos(angle) * radius, Math.sin(angle) * radius + r * 0.06)
      }
      c.closePath(); paint()
      break
    case 'daisy':
      for (let i = 0; i < 8; i++) {
        const angle = i / 8 * Math.PI * 2
        ellipse(Math.cos(angle) * r * 0.52, Math.sin(angle) * r * 0.52, r * 0.36, r * 0.2, angle)
      }
      disc(0, 0, r * 0.3, point)
      break
    case 'blossom':
      // Five petals with a small notch at the tip, a darker center and short stamens.
      for (let i = 0; i < 5; i++) {
        c.save(); c.rotate(i / 5 * Math.PI * 2)
        c.fillStyle = color; c.beginPath(); c.moveTo(0, 0)
        c.bezierCurveTo(-r * 0.55, -r * 0.25, -r * 0.42, -r * 0.88, -r * 0.12, -r * 0.92)
        c.lineTo(0, -r * 0.78); c.lineTo(r * 0.12, -r * 0.92)
        c.bezierCurveTo(r * 0.42, -r * 0.88, r * 0.55, -r * 0.25, 0, 0)
        c.closePath(); paint(); c.restore()
      }
      disc(0, 0, r * 0.2, point)
      break
    case 'tulip':
      c.beginPath(); c.moveTo(0, r * 0.15); c.lineTo(0, r * 0.88); c.stroke()
      ellipse(-r * 0.34, r * 0.6, r * 0.34, r * 0.15, -0.5, point)
      ellipse(r * 0.34, r * 0.6, r * 0.34, r * 0.15, 0.5, point)
      c.fillStyle = color; c.beginPath(); c.moveTo(-r * 0.55, -r * 0.6); c.lineTo(-r * 0.22, -r * 0.25); c.lineTo(0, -r * 0.75)
      c.lineTo(r * 0.22, -r * 0.25); c.lineTo(r * 0.55, -r * 0.6)
      c.quadraticCurveTo(r * 0.66, r * 0.32, 0, r * 0.32); c.quadraticCurveTo(-r * 0.66, r * 0.32, -r * 0.55, -r * 0.6)
      c.closePath(); paint()
      break
    case 'leaf':
      c.rotate(-0.45)
      c.beginPath(); c.moveTo(-r * 0.85, 0); c.quadraticCurveTo(0, -r * 0.78, r * 0.88, 0); c.quadraticCurveTo(0, r * 0.78, -r * 0.85, 0)
      c.closePath(); paint()
      c.strokeStyle = outline; c.beginPath(); c.moveTo(-r * 0.75, 0); c.lineTo(r * 0.55, 0); c.stroke()
      c.lineWidth *= 0.7; c.strokeStyle = point
      for (const x of [-0.25, 0.15]) { c.beginPath(); c.moveTo(x * r, 0); c.lineTo((x + 0.22) * r, -r * 0.22); c.moveTo(x * r, 0); c.lineTo((x + 0.22) * r, r * 0.22); c.stroke() }
      break
    case 'sprout':
      c.beginPath(); c.moveTo(0, r * 0.85); c.lineTo(0, -r * 0.05); c.stroke()
      ellipse(-r * 0.42, -r * 0.28, r * 0.44, r * 0.24, -0.45)
      ellipse(r * 0.42, -r * 0.28, r * 0.44, r * 0.24, 0.45, point)
      break
    case 'sparkle':
      c.beginPath(); c.moveTo(0, -r * 0.95)
      c.quadraticCurveTo(r * 0.12, -r * 0.12, r * 0.95, 0); c.quadraticCurveTo(r * 0.12, r * 0.12, 0, r * 0.95)
      c.quadraticCurveTo(-r * 0.12, r * 0.12, -r * 0.95, 0); c.quadraticCurveTo(-r * 0.12, -r * 0.12, 0, -r * 0.95)
      c.closePath(); paint()
      disc(r * 0.62, -r * 0.62, r * 0.1, point)
      break
    case 'clover':
      for (let i = 0; i < 4; i++) {
        const angle = i * Math.PI / 2 - Math.PI / 4
        c.save(); c.rotate(angle)
        // Heart-shaped leaf pointing at the center.
        c.fillStyle = color; c.beginPath(); c.moveTo(0, 0)
        c.bezierCurveTo(-r * 0.55, -r * 0.12, -r * 0.5, -r * 0.72, 0, -r * 0.52)
        c.bezierCurveTo(r * 0.5, -r * 0.72, r * 0.55, -r * 0.12, 0, 0)
        c.closePath(); paint(); c.restore()
      }
      c.strokeStyle = outline; c.beginPath(); c.moveTo(0, r * 0.1); c.quadraticCurveTo(r * 0.12, r * 0.6, r * 0.42, r * 0.92); c.stroke()
      disc(0, 0, r * 0.1, point)
      break
    case 'ribbon':
      for (const side of [-1, 1]) {
        c.fillStyle = color; c.beginPath(); c.moveTo(0, 0)
        c.bezierCurveTo(side * r * 0.95, -r * 0.85, side * r * 1.05, r * 0.55, 0, r * 0.1); c.closePath(); paint()
        c.beginPath(); c.moveTo(side * r * 0.1, r * 0.15); c.lineTo(side * r * 0.45, r * 0.82); c.lineTo(side * r * 0.2, r * 0.72); c.closePath()
        c.fillStyle = point; paint()
      }
      disc(0, 0, r * 0.22, point)
      break
    case 'cloud':
      c.beginPath()
      c.arc(-r * 0.45, r * 0.12, r * 0.36, Math.PI * 0.5, Math.PI * 1.5)
      c.arc(-r * 0.08, -r * 0.2, r * 0.42, Math.PI * 1.05, Math.PI * 1.9)
      c.arc(r * 0.45, r * 0.06, r * 0.4, Math.PI * 1.4, Math.PI * 0.5)
      c.closePath(); paint()
      c.fillStyle = point; c.beginPath(); c.ellipse(-r * 0.2, -r * 0.18, r * 0.16, r * 0.08, -0.3, 0, Math.PI * 2); c.fill()
      break
    case 'sun':
      for (let i = 0; i < 8; i++) {
        const angle = i / 8 * Math.PI * 2
        c.beginPath(); c.moveTo(Math.cos(angle) * r * 0.66, Math.sin(angle) * r * 0.66); c.lineTo(Math.cos(angle) * r * 0.95, Math.sin(angle) * r * 0.95); c.stroke()
      }
      disc(0, 0, r * 0.48)
      disc(0, 0, r * 0.22, point)
      break
    case 'moon': {
      // Crescent: the outer circle minus a circle shifted to the upper right (outer arc, then the inner arc back).
      const outer = r * 0.82, inner = r * 0.66, ix = r * 0.42, iy = -r * 0.2
      const d = Math.hypot(ix, iy), toward = Math.atan2(iy, ix)
      const spread = Math.acos((outer * outer - inner * inner + d * d) / (2 * d * outer))
      const a = { x: Math.cos(toward + spread) * outer, y: Math.sin(toward + spread) * outer }
      const b = { x: Math.cos(toward - spread) * outer, y: Math.sin(toward - spread) * outer }
      const from = Math.atan2(b.y - iy, b.x - ix), to = Math.atan2(a.y - iy, a.x - ix)
      const mid = from + (((to - from) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2) / 2
      const clockwiseInside = Math.hypot(ix + Math.cos(mid) * inner, iy + Math.sin(mid) * inner) < outer
      c.beginPath(); c.arc(0, 0, outer, toward + spread, toward - spread + Math.PI * 2, false)
      c.arc(ix, iy, inner, from, to, !clockwiseInside)
      c.closePath(); paint()
      disc(-r * 0.4, r * 0.12, r * 0.08, point)
      break
    }
    case 'drop':
      c.beginPath(); c.moveTo(0, -r * 0.88)
      c.bezierCurveTo(r * 0.72, -r * 0.05, r * 0.72, r * 0.85, 0, r * 0.85)
      c.bezierCurveTo(-r * 0.72, r * 0.85, -r * 0.72, -r * 0.05, 0, -r * 0.88)
      c.closePath(); paint()
      c.fillStyle = point; c.beginPath(); c.ellipse(-r * 0.22, r * 0.25, r * 0.1, r * 0.18, 0.3, 0, Math.PI * 2); c.fill()
      break
    case 'paw':
      ellipse(0, r * 0.3, r * 0.5, r * 0.4, 0, point)
      for (const [x, y, rotation] of [[-0.56, -0.15, -0.25], [-0.2, -0.52, -0.08], [0.2, -0.52, 0.08], [0.56, -0.15, 0.25]]) ellipse(x * r, y * r, r * 0.2, r * 0.26, rotation)
      break
    case 'coffee':
      // Handle on the right, rounded mug body, coffee surface/band and two steam curls.
      c.beginPath(); c.arc(r * 0.44, r * 0.14, r * 0.28, -Math.PI * 0.5, Math.PI * 0.5); c.stroke()
      c.fillStyle = color; c.beginPath(); c.roundRect(-r * 0.58, -r * 0.24, r * 1.02, r * 0.94, [r * 0.12, r * 0.12, r * 0.34, r * 0.34]); paint()
      c.fillStyle = point; c.beginPath(); c.roundRect(-r * 0.52, r * 0.04, r * 0.9, r * 0.26, r * 0.08); c.fill(); c.stroke()
      c.lineWidth *= 0.8
      for (const x of [-0.24, 0.1]) {
        c.beginPath(); c.moveTo(x * r, -r * 0.42)
        c.quadraticCurveTo((x - 0.1) * r, -r * 0.6, x * r, -r * 0.78); c.stroke()
      }
      break
    case 'cake':
      c.fillStyle = color; c.beginPath()
      c.moveTo(-r * 0.72, -r * 0.18); c.lineTo(r * 0.72, -r * 0.18); c.lineTo(r * 0.72, r * 0.68); c.lineTo(-r * 0.72, r * 0.68)
      c.closePath(); paint()
      // Cream layer stripe and angled top.
      c.fillStyle = point; c.beginPath(); c.rect(-r * 0.72, r * 0.18, r * 1.44, r * 0.2); paint()
      c.fillStyle = color; c.beginPath(); c.moveTo(-r * 0.72, -r * 0.18); c.lineTo(r * 0.2, -r * 0.62); c.lineTo(r * 0.72, -r * 0.18); c.closePath(); paint()
      disc(-r * 0.02, -r * 0.46, r * 0.24, point)
      break
    case 'cherry':
      c.beginPath()
      c.moveTo(-r * 0.36, r * 0.18); c.quadraticCurveTo(-r * 0.22, -r * 0.48, r * 0.14, -r * 0.76)
      c.moveTo(r * 0.38, r * 0.22); c.quadraticCurveTo(r * 0.32, -r * 0.36, r * 0.14, -r * 0.76); c.stroke()
      ellipse(r * 0.42, -r * 0.62, r * 0.3, r * 0.14, 0.35, point)
      disc(-r * 0.38, r * 0.38, r * 0.36, color)
      disc(r * 0.36, r * 0.44, r * 0.36, color)
      c.fillStyle = '#ffffff'
      c.beginPath(); c.arc(-r * 0.5, r * 0.26, r * 0.08, 0, Math.PI * 2); c.arc(r * 0.24, r * 0.32, r * 0.08, 0, Math.PI * 2); c.fill()
      break
    case 'strawberry':
      c.fillStyle = color; c.beginPath(); c.moveTo(0, r * 0.84)
      c.bezierCurveTo(-r * 0.84, r * 0.36, -r * 0.82, -r * 0.48, 0, -r * 0.44)
      c.bezierCurveTo(r * 0.82, -r * 0.48, r * 0.84, r * 0.36, 0, r * 0.84); c.closePath(); paint()
      // Calyx leaves on top.
      c.fillStyle = point; c.beginPath(); c.moveTo(0, -r * 0.4)
      c.lineTo(-r * 0.48, -r * 0.62); c.lineTo(-r * 0.16, -r * 0.56); c.lineTo(0, -r * 0.84)
      c.lineTo(r * 0.16, -r * 0.56); c.lineTo(r * 0.48, -r * 0.62); c.closePath(); paint()
      c.fillStyle = outline
      for (const [x, y] of [[-0.28, -0.04], [0, 0.06], [0.28, -0.04], [-0.16, 0.36], [0.16, 0.36]]) {
        c.beginPath(); c.arc(x * r, y * r, r * 0.06, 0, Math.PI * 2); c.fill()
      }
      break
    case 'donut':
      // Ring path (outer clockwise, inner counter-clockwise) keeps the center hole transparent.
      c.fillStyle = color; c.beginPath()
      c.arc(0, 0, r * 0.82, 0, Math.PI * 2, false)
      c.arc(0, 0, r * 0.28, 0, Math.PI * 2, true)
      c.fill()
      // Icing on top half.
      c.fillStyle = point; c.beginPath()
      c.arc(0, 0, r * 0.82, Math.PI * 0.95, Math.PI * 2.05, false)
      c.quadraticCurveTo(r * 0.55, r * 0.24, r * 0.32, r * 0.06)
      c.arc(0, 0, r * 0.28, 0, Math.PI, true)
      c.quadraticCurveTo(-r * 0.55, r * 0.24, -r * 0.81, r * 0.12)
      c.closePath(); c.fill()
      c.beginPath(); c.arc(0, 0, r * 0.82, 0, Math.PI * 2); c.stroke()
      c.beginPath(); c.arc(0, 0, r * 0.28, 0, Math.PI * 2); c.stroke()
      c.fillStyle = '#ffffff'
      for (const [x, y] of [[-0.42, -0.44], [0, -0.56], [0.42, -0.44]]) {
        c.beginPath(); c.arc(x * r, y * r, r * 0.07, 0, Math.PI * 2); c.fill()
      }
      break
    case 'icecream':
      // Cone below, scoop on top.
      c.fillStyle = point; c.beginPath()
      c.moveTo(-r * 0.44, r * 0.04); c.lineTo(r * 0.44, r * 0.04); c.lineTo(0, r * 0.88); c.closePath(); paint()
      c.fillStyle = color; c.beginPath()
      c.arc(0, -r * 0.22, r * 0.52, Math.PI, 0, false)
      c.arc(r * 0.36, -r * 0.06, r * 0.2, -Math.PI * 0.3, Math.PI * 0.85, false)
      c.arc(0, r * 0.02, r * 0.2, 0, Math.PI, false)
      c.arc(-r * 0.36, -r * 0.06, r * 0.2, Math.PI * 0.15, Math.PI * 1.3, false)
      c.closePath(); paint()
      break
    case 'candy':
      c.rotate(-0.5)
      for (const side of [-1, 1]) {
        c.fillStyle = point; c.beginPath()
        c.moveTo(side * r * 0.44, 0); c.lineTo(side * r * 0.92, -r * 0.38); c.lineTo(side * r * 0.84, 0); c.lineTo(side * r * 0.92, r * 0.38)
        c.closePath(); paint()
      }
      disc(0, 0, r * 0.5, color)
      c.strokeStyle = point; c.lineWidth *= 1.1
      c.beginPath(); c.arc(0, 0, r * 0.24, -0.4, Math.PI * 1.2); c.stroke()
      break
    case 'diamond':
      c.fillStyle = color; c.beginPath()
      c.moveTo(-r * 0.52, -r * 0.62); c.lineTo(r * 0.52, -r * 0.62); c.lineTo(r * 0.86, -r * 0.14); c.lineTo(0, r * 0.78); c.lineTo(-r * 0.86, -r * 0.14)
      c.closePath(); paint()
      c.fillStyle = point; c.beginPath()
      c.moveTo(-r * 0.32, -r * 0.62); c.lineTo(r * 0.32, -r * 0.62); c.lineTo(r * 0.36, -r * 0.14); c.lineTo(0, r * 0.72); c.lineTo(-r * 0.36, -r * 0.14)
      c.closePath(); c.fill()
      c.beginPath()
      c.moveTo(-r * 0.86, -r * 0.14); c.lineTo(r * 0.86, -r * 0.14)
      c.moveTo(-r * 0.34, -r * 0.14); c.lineTo(0, r * 0.78); c.lineTo(r * 0.34, -r * 0.14)
      c.moveTo(-r * 0.52, -r * 0.62); c.lineTo(-r * 0.34, -r * 0.14); c.moveTo(r * 0.52, -r * 0.62); c.lineTo(r * 0.34, -r * 0.14)
      c.stroke()
      break
    case 'crown':
      c.fillStyle = color; c.beginPath()
      c.moveTo(-r * 0.72, r * 0.58); c.lineTo(-r * 0.82, -r * 0.28); c.lineTo(-r * 0.34, r * 0.12)
      c.lineTo(0, -r * 0.54); c.lineTo(r * 0.34, r * 0.12); c.lineTo(r * 0.82, -r * 0.28); c.lineTo(r * 0.72, r * 0.58)
      c.closePath(); paint()
      c.beginPath(); c.moveTo(-r * 0.72, r * 0.34); c.lineTo(r * 0.72, r * 0.34); c.stroke()
      for (const [x, y] of [[-0.82, -0.34], [0, -0.6], [0.82, -0.34]]) disc(x * r, y * r, r * 0.12, point)
      break
    case 'butterfly':
      for (const side of [-1, 1]) {
        ellipse(side * r * 0.48, -r * 0.24, r * 0.44, r * 0.34, side * -0.35, color)
        ellipse(side * r * 0.38, r * 0.34, r * 0.3, r * 0.24, side * 0.35, point)
      }
      ellipse(0, r * 0.06, r * 0.13, r * 0.44, 0, outline)
      c.lineWidth *= 0.8
      c.beginPath()
      c.moveTo(-r * 0.05, -r * 0.36); c.quadraticCurveTo(-r * 0.22, -r * 0.72, -r * 0.34, -r * 0.74)
      c.moveTo(r * 0.05, -r * 0.36); c.quadraticCurveTo(r * 0.22, -r * 0.72, r * 0.34, -r * 0.74); c.stroke()
      break
    case 'gift':
      c.fillStyle = color; c.beginPath(); c.roundRect(-r * 0.66, -r * 0.28, r * 1.32, r * 1.0, r * 0.12); paint()
      c.fillStyle = color; c.beginPath(); c.roundRect(-r * 0.74, -r * 0.42, r * 1.48, r * 0.32, r * 0.1); paint()
      c.fillStyle = point; c.beginPath(); c.rect(-r * 0.14, -r * 0.42, r * 0.28, r * 1.14); paint()
      ellipse(-r * 0.26, -r * 0.6, r * 0.24, r * 0.14, 0.3, point)
      ellipse(r * 0.26, -r * 0.6, r * 0.24, r * 0.14, -0.3, point)
      break
    case 'bell':
      disc(0, r * 0.62, r * 0.2, point)
      c.fillStyle = color; c.beginPath()
      c.moveTo(-r * 0.72, r * 0.52)
      c.bezierCurveTo(-r * 0.54, r * 0.28, -r * 0.56, -r * 0.56, 0, -r * 0.62)
      c.bezierCurveTo(r * 0.56, -r * 0.56, r * 0.54, r * 0.28, r * 0.72, r * 0.52)
      c.closePath(); paint()
      disc(0, -r * 0.72, r * 0.12, point)
      break
    case 'note':
      c.beginPath()
      c.moveTo(-r * 0.26, r * 0.44); c.lineTo(-r * 0.26, -r * 0.56); c.lineTo(r * 0.62, -r * 0.72); c.lineTo(r * 0.62, r * 0.28); c.stroke()
      c.fillStyle = point; c.beginPath()
      c.moveTo(-r * 0.26, -r * 0.56); c.lineTo(r * 0.62, -r * 0.72); c.lineTo(r * 0.62, -r * 0.46); c.lineTo(-r * 0.26, -r * 0.3); c.closePath(); paint()
      ellipse(-r * 0.46, r * 0.48, r * 0.28, r * 0.2, -0.3, color)
      ellipse(r * 0.42, r * 0.34, r * 0.28, r * 0.2, -0.3, color)
      break
    case 'camera':
      c.fillStyle = point; c.beginPath(); c.roundRect(-r * 0.36, -r * 0.66, r * 0.72, r * 0.28, r * 0.1); paint()
      c.fillStyle = color; c.beginPath(); c.roundRect(-r * 0.82, -r * 0.44, r * 1.64, r * 1.12, r * 0.2); paint()
      disc(0, r * 0.12, r * 0.38, point)
      disc(0, r * 0.12, r * 0.18, '#ffffff')
      disc(r * 0.54, -r * 0.2, r * 0.08, point)
      break
    case 'plane':
      c.rotate(-0.65)
      // Wings and tail in point color, fuselage on top in main color.
      c.fillStyle = point; c.beginPath()
      c.moveTo(r * 0.18, 0); c.lineTo(-r * 0.22, -r * 0.82); c.lineTo(-r * 0.42, -r * 0.76); c.lineTo(-r * 0.14, 0)
      c.lineTo(-r * 0.42, r * 0.76); c.lineTo(-r * 0.22, r * 0.82); c.closePath(); paint()
      c.fillStyle = point; c.beginPath()
      c.moveTo(-r * 0.48, 0); c.lineTo(-r * 0.84, -r * 0.38); c.lineTo(-r * 0.76, 0); c.lineTo(-r * 0.84, r * 0.38); c.closePath(); paint()
      c.fillStyle = color; c.beginPath(); c.ellipse(0, 0, r * 0.84, r * 0.2, 0, 0, Math.PI * 2); paint()
      break
    case 'pin':
      c.fillStyle = color; c.beginPath()
      c.arc(0, -r * 0.2, r * 0.6, Math.PI * 0.82, Math.PI * 0.18, false)
      c.quadraticCurveTo(r * 0.44, r * 0.32, 0, r * 0.84)
      c.quadraticCurveTo(-r * 0.44, r * 0.32, -r * 0.5, r * 0.12)
      c.closePath(); paint()
      disc(0, -r * 0.2, r * 0.24, point)
      break
    case 'book':
      c.fillStyle = color; c.beginPath(); c.roundRect(-r * 0.84, -r * 0.56, r * 1.68, r * 1.18, r * 0.14); paint()
      c.fillStyle = point; c.beginPath()
      c.moveTo(0, -r * 0.44); c.quadraticCurveTo(-r * 0.42, -r * 0.64, -r * 0.72, -r * 0.44)
      c.lineTo(-r * 0.72, r * 0.48); c.quadraticCurveTo(-r * 0.42, r * 0.3, 0, r * 0.48)
      c.quadraticCurveTo(r * 0.42, r * 0.3, r * 0.72, r * 0.48); c.lineTo(r * 0.72, -r * 0.44)
      c.quadraticCurveTo(r * 0.42, -r * 0.64, 0, -r * 0.44); c.closePath(); paint()
      c.beginPath(); c.moveTo(0, -r * 0.44); c.lineTo(0, r * 0.48); c.stroke()
      c.lineWidth *= 0.7
      for (const y of [-0.14, 0.1]) {
        c.beginPath(); c.moveTo(-r * 0.52, y * r); c.lineTo(-r * 0.18, y * r); c.moveTo(r * 0.18, y * r); c.lineTo(r * 0.52, y * r); c.stroke()
      }
      break
    case 'envelope':
      c.fillStyle = color; c.beginPath(); c.roundRect(-r * 0.82, -r * 0.54, r * 1.64, r * 1.08, r * 0.14); paint()
      c.beginPath(); c.moveTo(-r * 0.78, -r * 0.48); c.lineTo(0, r * 0.12); c.lineTo(r * 0.78, -r * 0.48); c.stroke()
      disc(0, r * 0.12, r * 0.18, point)
      break
    case 'snowflake':
      // Six arms with short V-branches; drawn twice (outline then main color) for a crisp sticker look.
      for (const [stroke, width] of [[outline, c.lineWidth * 2.2], [color, c.lineWidth * 1.0]] as const) {
        c.strokeStyle = stroke; c.lineWidth = width
        for (let i = 0; i < 6; i++) {
          c.save(); c.rotate(i * Math.PI / 3)
          c.beginPath(); c.moveTo(0, 0); c.lineTo(0, -r * 0.86)
          c.moveTo(-r * 0.24, -r * 0.66); c.lineTo(0, -r * 0.46); c.lineTo(r * 0.24, -r * 0.66); c.stroke()
          c.restore()
        }
      }
      c.strokeStyle = outline; c.lineWidth = Math.max(1.6, r * 0.13)
      disc(0, 0, r * 0.2, point)
      break
    case 'maple':
      c.beginPath(); c.moveTo(0, r * 0.36); c.lineTo(0, r * 0.88); c.stroke()
      c.fillStyle = color; c.beginPath()
      c.moveTo(0, -r * 0.88); c.lineTo(r * 0.2, -r * 0.36); c.lineTo(r * 0.68, -r * 0.44); c.lineTo(r * 0.42, -r * 0.04)
      c.lineTo(r * 0.8, r * 0.22); c.lineTo(r * 0.32, r * 0.32); c.lineTo(r * 0.34, r * 0.56); c.lineTo(0, r * 0.4)
      c.lineTo(-r * 0.34, r * 0.56); c.lineTo(-r * 0.32, r * 0.32); c.lineTo(-r * 0.8, r * 0.22); c.lineTo(-r * 0.42, -r * 0.04)
      c.lineTo(-r * 0.68, -r * 0.44); c.lineTo(-r * 0.2, -r * 0.36); c.closePath(); paint()
      c.strokeStyle = point; c.lineWidth *= 0.75
      c.beginPath(); c.moveTo(0, r * 0.34); c.lineTo(0, -r * 0.46)
      c.moveTo(0, r * 0.1); c.lineTo(-r * 0.36, -r * 0.14); c.moveTo(0, r * 0.1); c.lineTo(r * 0.36, -r * 0.14); c.stroke()
      break
    case 'rainbow':
      // Outer and inner arches + two little clouds at the feet.
      c.fillStyle = color; c.beginPath()
      c.arc(0, r * 0.38, r * 0.78, Math.PI, 0, false)
      c.arc(0, r * 0.38, r * 0.48, 0, Math.PI, true); c.closePath(); paint()
      c.fillStyle = point; c.beginPath()
      c.arc(0, r * 0.38, r * 0.48, Math.PI, 0, false)
      c.arc(0, r * 0.38, r * 0.22, 0, Math.PI, true); c.closePath(); paint()
      ellipse(-r * 0.56, r * 0.42, r * 0.26, r * 0.18, 0, '#ffffff')
      ellipse(r * 0.56, r * 0.42, r * 0.26, r * 0.18, 0, '#ffffff')
      break
    case 'umbrella':
      c.beginPath(); c.moveTo(0, -r * 0.84); c.lineTo(0, r * 0.66)
      c.arc(-r * 0.18, r * 0.66, r * 0.18, 0, Math.PI, false); c.stroke()
      c.fillStyle = color; c.beginPath()
      c.arc(0, r * 0.1, r * 0.8, Math.PI, 0, false)
      c.arc(r * 0.53, r * 0.1, r * 0.27, 0, Math.PI, true)
      c.arc(0, r * 0.1, r * 0.27, 0, Math.PI, true)
      c.arc(-r * 0.53, r * 0.1, r * 0.27, 0, Math.PI, true)
      c.closePath(); paint()
      c.fillStyle = point; c.beginPath()
      c.moveTo(0, -r * 0.7); c.quadraticCurveTo(r * 0.32, -r * 0.32, r * 0.27, r * 0.1)
      c.arc(0, r * 0.1, r * 0.27, 0, Math.PI, true)
      c.quadraticCurveTo(-r * 0.32, -r * 0.32, 0, -r * 0.7); c.closePath(); paint()
      break
    case 'cat':
      // Pointed ears + round face.
      c.fillStyle = color; c.beginPath()
      c.moveTo(-r * 0.68, -r * 0.1); c.lineTo(-r * 0.64, -r * 0.76); c.lineTo(-r * 0.2, -r * 0.46)
      c.quadraticCurveTo(0, -r * 0.52, r * 0.2, -r * 0.46)
      c.lineTo(r * 0.64, -r * 0.76); c.lineTo(r * 0.68, -r * 0.1)
      c.bezierCurveTo(r * 0.82, r * 0.48, r * 0.42, r * 0.74, 0, r * 0.74)
      c.bezierCurveTo(-r * 0.42, r * 0.74, -r * 0.82, r * 0.48, -r * 0.68, -r * 0.1)
      c.closePath(); paint()
      c.fillStyle = point
      for (const side of [-1, 1]) {
        c.beginPath(); c.moveTo(side * r * 0.54, -r * 0.26); c.lineTo(side * r * 0.52, -r * 0.58); c.lineTo(side * r * 0.3, -r * 0.4); c.closePath(); c.fill()
      }
      c.fillStyle = outline
      c.beginPath(); c.arc(-r * 0.28, r * 0.04, r * 0.08, 0, Math.PI * 2); c.arc(r * 0.28, r * 0.04, r * 0.08, 0, Math.PI * 2); c.fill()
      c.fillStyle = point; c.beginPath(); c.arc(0, r * 0.18, r * 0.08, 0, Math.PI * 2); c.fill()
      c.lineWidth *= 0.75
      c.beginPath(); c.moveTo(-r * 0.14, r * 0.32); c.quadraticCurveTo(0, r * 0.44, r * 0.14, r * 0.32); c.stroke()
      break
    case 'bear':
      for (const side of [-1, 1]) {
        disc(side * r * 0.56, -r * 0.48, r * 0.28, color)
        c.fillStyle = point; c.beginPath(); c.arc(side * r * 0.56, -r * 0.48, r * 0.14, 0, Math.PI * 2); c.fill()
      }
      ellipse(0, r * 0.1, r * 0.72, r * 0.64, 0, color)
      ellipse(0, r * 0.26, r * 0.32, r * 0.24, 0, point)
      c.fillStyle = outline
      c.beginPath(); c.arc(-r * 0.28, -r * 0.04, r * 0.08, 0, Math.PI * 2); c.arc(r * 0.28, -r * 0.04, r * 0.08, 0, Math.PI * 2); c.fill()
      c.beginPath(); c.ellipse(0, r * 0.18, r * 0.12, r * 0.08, 0, 0, Math.PI * 2); c.fill()
      break
    case 'smile':
      disc(0, 0, r * 0.8, color)
      c.fillStyle = point
      c.beginPath(); c.ellipse(-r * 0.44, r * 0.14, r * 0.15, r * 0.1, 0, 0, Math.PI * 2)
      c.ellipse(r * 0.44, r * 0.14, r * 0.15, r * 0.1, 0, 0, Math.PI * 2); c.fill()
      c.fillStyle = outline
      c.beginPath(); c.arc(-r * 0.28, -r * 0.14, r * 0.09, 0, Math.PI * 2); c.arc(r * 0.28, -r * 0.14, r * 0.09, 0, Math.PI * 2); c.fill()
      c.beginPath(); c.arc(0, r * 0.04, r * 0.34, Math.PI * 0.18, Math.PI * 0.82); c.stroke()
      break
    case 'pencil':
      c.rotate(-0.785)
      // Eraser cap on the right, yellow body, sharpened tip on the left.
      c.fillStyle = point; c.beginPath(); c.roundRect(r * 0.48, -r * 0.24, r * 0.38, r * 0.48, [0, r * 0.14, r * 0.14, 0]); paint()
      c.fillStyle = color; c.beginPath(); c.rect(-r * 0.42, -r * 0.24, r * 0.9, r * 0.48); paint()
      c.fillStyle = '#fff2d6'; c.beginPath()
      c.moveTo(-r * 0.42, -r * 0.24); c.lineTo(-r * 0.88, 0); c.lineTo(-r * 0.42, r * 0.24); c.closePath(); paint()
      c.fillStyle = outline; c.beginPath()
      c.moveTo(-r * 0.68, -r * 0.11); c.lineTo(-r * 0.88, 0); c.lineTo(-r * 0.68, r * 0.11); c.closePath(); c.fill()
      c.beginPath(); c.moveTo(r * 0.36, -r * 0.24); c.lineTo(r * 0.36, r * 0.24); c.stroke()
      break
    case 'bulb':
      c.fillStyle = point; c.beginPath(); c.roundRect(-r * 0.24, r * 0.36, r * 0.48, r * 0.42, [0, 0, r * 0.16, r * 0.16]); paint()
      c.fillStyle = color; c.beginPath()
      c.arc(0, -r * 0.14, r * 0.52, Math.PI * 0.72, Math.PI * 0.28, false)
      c.quadraticCurveTo(r * 0.26, r * 0.26, r * 0.24, r * 0.4)
      c.lineTo(-r * 0.24, r * 0.4)
      c.quadraticCurveTo(-r * 0.26, r * 0.26, -r * 0.33, r * 0.26)
      c.closePath(); paint()
      c.lineWidth *= 0.8
      c.beginPath()
      c.moveTo(-r * 0.18, r * 0.56); c.lineTo(r * 0.18, r * 0.56)
      c.moveTo(0, -r * 0.86); c.lineTo(0, -r * 0.74)
      c.moveTo(-r * 0.74, -r * 0.42); c.lineTo(-r * 0.62, -r * 0.34)
      c.moveTo(r * 0.74, -r * 0.42); c.lineTo(r * 0.62, -r * 0.34); c.stroke()
      break
    case 'gradcap':
      // Cap skull underneath, diamond mortarboard on top, tassel on the right.
      c.fillStyle = color; c.beginPath()
      c.moveTo(-r * 0.48, -r * 0.04); c.lineTo(-r * 0.44, r * 0.44)
      c.quadraticCurveTo(0, r * 0.64, r * 0.44, r * 0.44); c.lineTo(r * 0.48, -r * 0.04); c.closePath(); paint()
      c.fillStyle = color; c.beginPath()
      c.moveTo(0, -r * 0.62); c.lineTo(r * 0.86, -r * 0.16); c.lineTo(0, r * 0.26); c.lineTo(-r * 0.86, -r * 0.16); c.closePath(); paint()
      c.beginPath(); c.moveTo(0, -r * 0.16); c.lineTo(r * 0.74, -r * 0.06); c.lineTo(r * 0.74, r * 0.44); c.stroke()
      disc(r * 0.74, r * 0.52, r * 0.13, point)
      break
    case 'memo':
      c.fillStyle = color; c.beginPath(); c.roundRect(-r * 0.66, -r * 0.62, r * 1.32, r * 1.38, r * 0.14); paint()
      c.fillStyle = point; c.beginPath(); c.roundRect(-r * 0.66, -r * 0.62, r * 1.32, r * 0.34, [r * 0.14, r * 0.14, 0, 0]); paint()
      for (const x of [-0.36, 0, 0.36]) {
        c.beginPath(); c.moveTo(x * r, -r * 0.78); c.lineTo(x * r, -r * 0.48); c.stroke()
      }
      c.lineWidth *= 0.8
      for (const y of [-0.04, 0.22, 0.48]) {
        c.beginPath(); c.moveTo(-r * 0.42, y * r); c.lineTo(r * 0.42, y * r); c.stroke()
      }
      break
    case 'apple':
      c.beginPath(); c.moveTo(0, -r * 0.42); c.quadraticCurveTo(r * 0.04, -r * 0.72, r * 0.18, -r * 0.82); c.stroke()
      ellipse(r * 0.32, -r * 0.64, r * 0.26, r * 0.13, -0.35, point)
      c.fillStyle = color; c.beginPath(); c.moveTo(0, -r * 0.36)
      c.bezierCurveTo(-r * 0.48, -r * 0.66, -r * 0.9, -r * 0.06, -r * 0.64, r * 0.46)
      c.bezierCurveTo(-r * 0.46, r * 0.82, -r * 0.12, r * 0.82, 0, r * 0.68)
      c.bezierCurveTo(r * 0.12, r * 0.82, r * 0.46, r * 0.82, r * 0.64, r * 0.46)
      c.bezierCurveTo(r * 0.9, -r * 0.06, r * 0.48, -r * 0.66, 0, -r * 0.36); c.closePath(); paint()
      c.fillStyle = '#ffffff'; c.beginPath(); c.ellipse(-r * 0.36, -r * 0.08, r * 0.1, r * 0.18, 0.3, 0, Math.PI * 2); c.fill()
      break
    case 'clock':
      disc(0, 0, r * 0.8, color)
      disc(0, 0, r * 0.58, point)
      c.beginPath(); c.moveTo(0, 0); c.lineTo(0, -r * 0.36); c.moveTo(0, 0); c.lineTo(r * 0.28, r * 0.14); c.stroke()
      disc(0, 0, r * 0.08, outline)
      break
    case 'magnifier':
      c.save(); c.rotate(0.785)
      c.fillStyle = point; c.beginPath(); c.roundRect(r * 0.3, -r * 0.14, r * 0.66, r * 0.28, r * 0.14); paint()
      c.restore()
      disc(-r * 0.16, -r * 0.16, r * 0.56, color)
      disc(-r * 0.16, -r * 0.16, r * 0.38, '#ffffff')
      c.strokeStyle = color; c.lineWidth *= 0.8
      c.beginPath(); c.arc(-r * 0.16, -r * 0.16, r * 0.24, Math.PI * 1.15, Math.PI * 1.55); c.stroke()
      break
    case 'medal':
      // Two ribbon strips above a round medal.
      c.fillStyle = point; c.beginPath()
      c.moveTo(-r * 0.52, -r * 0.82); c.lineTo(-r * 0.1, -r * 0.82); c.lineTo(r * 0.12, -r * 0.1); c.lineTo(-r * 0.22, -r * 0.1); c.closePath(); paint()
      c.fillStyle = point; c.beginPath()
      c.moveTo(r * 0.52, -r * 0.82); c.lineTo(r * 0.1, -r * 0.82); c.lineTo(-r * 0.12, -r * 0.1); c.lineTo(r * 0.22, -r * 0.1); c.closePath(); paint()
      disc(0, r * 0.26, r * 0.54, color)
      c.lineWidth *= 0.75
      c.beginPath(); c.arc(0, r * 0.26, r * 0.32, 0, Math.PI * 2); c.stroke()
      break
    case 'backpack':
      c.beginPath(); c.arc(0, -r * 0.62, r * 0.2, Math.PI, 0, false); c.stroke()
      c.fillStyle = color; c.beginPath(); c.roundRect(-r * 0.66, -r * 0.54, r * 1.32, r * 1.32, [r * 0.44, r * 0.44, r * 0.18, r * 0.18]); paint()
      c.fillStyle = point; c.beginPath(); c.roundRect(-r * 0.46, r * 0.08, r * 0.92, r * 0.54, r * 0.14); paint()
      c.beginPath(); c.moveTo(-r * 0.3, r * 0.28); c.lineTo(r * 0.3, r * 0.28); c.stroke()
      break
    case 'check':
      disc(0, 0, r * 0.8, color)
      c.fillStyle = point; c.beginPath(); c.arc(0, 0, r * 0.58, 0, Math.PI * 2); c.fill()
      c.lineWidth *= 1.45
      c.beginPath(); c.moveTo(-r * 0.32, r * 0.02); c.lineTo(-r * 0.08, r * 0.28); c.lineTo(r * 0.36, -r * 0.24); c.stroke()
      break
  }
  c.restore()
}

/** Draws the divider into a context sized `layout.width × layout.height`. */
export function drawDivider(c: Ctx, spec: DividerSpec) {
  const text = spec.text.trim()
  c.font = fontCss(spec.font, spec.textSize)
  const layout = dividerLayout(spec, text ? c.measureText(text).width : 0)
  c.clearRect(0, 0, layout.width, layout.height)
  for (const x of layout.icons) drawDividerIcon(c, spec.icon, x, layout.cy, layout.size / 2, spec.color, spec.point, spec.outline)
  if (layout.text) {
    c.save()
    c.font = fontCss(spec.font, layout.text.size)
    c.textAlign = 'center'; c.textBaseline = 'middle'; c.lineJoin = 'round'
    // A thin white edge keeps the text readable on dark blog themes.
    c.lineWidth = Math.max(2, layout.text.size * 0.16); c.strokeStyle = '#ffffff'
    const y = layout.cy + layout.text.size * 0.04
    c.strokeText(text, layout.width / 2, y)
    c.fillStyle = spec.textColor; c.fillText(text, layout.width / 2, y)
    c.restore()
  }
  return layout
}
export function renderDivider(spec: DividerSpec): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas를 만들 수 없습니다.')
  context.font = fontCss(spec.font, spec.textSize)
  const text = spec.text.trim()
  const layout = dividerLayout(spec, text ? context.measureText(text).width : 0)
  canvas.width = layout.width; canvas.height = layout.height
  drawDivider(context, spec)
  return canvas
}

/** The character image the caption sits on: any drawable with its pixel size. */
export interface CaptionImage { source: CanvasImageSource; width: number; height: number }
/** Where the character is drawn on a caption canvas of `size` px. */
export function captionImageRect(spec: Pick<CaptionSpec, 'scale' | 'offsetX' | 'offsetY'>, image: { width: number; height: number }, size: number) {
  const fit = size * 0.78 * spec.scale
  const ratio = Math.min(fit / Math.max(1, image.width), fit / Math.max(1, image.height))
  const w = image.width * ratio, h = image.height * ratio
  return { x: (size - w) / 2 + size * spec.offsetX, y: (size - h) / 2 + size * spec.offsetY, w, h }
}
/** The image recolored to one flat color (its alpha kept): the die-cut border is drawn from copies of it. */
function silhouette(image: CaptionImage, w: number, h: number, color: string) {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(w)); canvas.height = Math.max(1, Math.round(h))
  const context = canvas.getContext('2d')!
  context.drawImage(image.source, 0, 0, canvas.width, canvas.height)
  context.globalCompositeOperation = 'source-in'
  context.fillStyle = color; context.fillRect(0, 0, canvas.width, canvas.height)
  return canvas
}
function drawBubble(c: Ctx, style: BubbleStyle, width: number, height: number, fill: string, unit: number) {
  if (style === 'none') return
  const padX = unit * 28, padY = unit * 16, bw = width + padX * 2, bh = height + padY * 2
  c.save()
  c.fillStyle = fill; c.strokeStyle = mix(fill, '#000000', 0.45); c.lineWidth = unit * 4.5; c.lineJoin = 'round'; c.lineCap = 'round'
  c.beginPath()
  if (style === 'pill') c.roundRect(-bw / 2, -bh / 2, bw, bh, Math.min(bh / 2, unit * 34))
  else if (style === 'cloud') {
    const rx = bw / 2, ry = bh / 2, bumps = 12, bulge = unit * 12
    for (let i = 0; i <= bumps; i++) {
      const a1 = i / bumps * Math.PI * 2, a2 = (i + 0.5) / bumps * Math.PI * 2, a3 = (i + 1) / bumps * Math.PI * 2
      if (i === 0) c.moveTo(Math.cos(a1) * rx, Math.sin(a1) * ry)
      if (i < bumps) c.quadraticCurveTo(Math.cos(a2) * (rx + bulge), Math.sin(a2) * (ry + bulge), Math.cos(a3) * rx, Math.sin(a3) * ry)
    }
  } else if (style === 'burst') {
    const spikes = 16
    for (let i = 0; i < spikes * 2; i++) {
      const angle = i / (spikes * 2) * Math.PI * 2, out = i % 2 === 0
      c.lineTo(Math.cos(angle) * (bw / 2 + (out ? unit * 18 : -unit * 2)), Math.sin(angle) * (bh / 2 + (out ? unit * 18 : -unit * 2)))
    }
  } else {
    // 형광펜 밑줄: a translucent thick stroke under the lower half of the text.
    c.globalAlpha = 0.85; c.strokeStyle = fill; c.lineWidth = Math.max(unit * 14, height * 0.34)
    c.moveTo(-width / 2 - unit * 10, height * 0.22); c.lineTo(width / 2 + unit * 10, height * 0.22); c.stroke()
    c.restore(); return
  }
  // roundRect closes itself and starts a new subpath at its corner: closing again would stroke a dot there (round caps).
  if (style !== 'pill') c.closePath()
  c.fill(); c.stroke()
  c.restore()
}
/** Draws a caption sticker (character + optional die-cut border + text) on a transparent square canvas. */
export function drawCaption(c: Ctx, spec: CaptionSpec, image: CaptionImage | null) {
  const size = spec.canvas, unit = size / 600
  c.clearRect(0, 0, size, size)
  if (image) {
    const rect = captionImageRect(spec, image, size)
    if (spec.border > 0) {
      const shape = silhouette(image, rect.w, rect.h, '#ffffff'), offset = spec.border * unit
      c.save()
      c.shadowColor = 'rgba(40, 30, 20, 0.18)'; c.shadowBlur = Math.max(3, offset * 0.6); c.shadowOffsetY = 2 * unit
      for (let i = 0; i < 28; i++) { const a = i / 28 * Math.PI * 2; c.drawImage(shape, rect.x + Math.cos(a) * offset, rect.y + Math.sin(a) * offset, rect.w, rect.h) }
      c.restore()
      for (let i = 0; i < 28; i++) { const a = i / 28 * Math.PI * 2; c.drawImage(shape, rect.x + Math.cos(a) * offset, rect.y + Math.sin(a) * offset, rect.w, rect.h) }
    }
    c.drawImage(image.source, rect.x, rect.y, rect.w, rect.h)
  }
  const lines = captionLines(spec.text)
  if (!lines.some(Boolean)) return
  const fontSize = spec.textSize * unit, lineHeight = fontSize * 1.15
  c.save()
  c.translate(spec.x * size, spec.y * size); c.rotate(spec.rotation * Math.PI / 180)
  c.font = fontCss(spec.font, fontSize); c.textAlign = 'center'; c.textBaseline = 'middle'
  const width = Math.max(...lines.map(line => c.measureText(line).width))
  drawBubble(c, spec.bubble, width, lineHeight * lines.length, spec.bubbleColor, unit)
  const top = -(lines.length - 1) * lineHeight / 2
  lines.forEach((line, index) => {
    const y = top + index * lineHeight
    if (spec.outline) {
      c.lineJoin = 'round'; c.lineCap = 'round'; c.strokeStyle = '#ffffff'; c.lineWidth = spec.outlineWidth * unit
      c.strokeText(line, 0, y)
    }
    c.fillStyle = spec.textColor; c.fillText(line, 0, y)
  })
  c.restore()
}
export function renderCaption(spec: CaptionSpec, image: CaptionImage | null): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = spec.canvas
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas를 만들 수 없습니다.')
  drawCaption(context, spec, image)
  return canvas
}

/** Downscales (or resizes) a rendered square emoticon canvas in premultiplied-alpha space without dark fringes. */
export function resizeEmoticonCanvas(source: HTMLCanvasElement, targetSize: number): HTMLCanvasElement {
  const size = clampEmoticonOutputSize(targetSize)
  if (source.width === size && source.height === size) return source
  const srcCtx = source.getContext('2d')
  if (!srcCtx) throw new Error('Canvas를 읽을 수 없습니다.')
  const srcData = srcCtx.getImageData(0, 0, source.width, source.height)
  const resized = resampleRgbaPremul({ data: srcData.data, width: source.width, height: source.height }, size, size)
  const out = document.createElement('canvas')
  out.width = out.height = size
  const outCtx = out.getContext('2d')
  if (!outCtx) throw new Error('Canvas를 만들 수 없습니다.')
  outCtx.putImageData(new ImageData(new Uint8ClampedArray(resized.data), size, size), 0, 0)
  return out
}
