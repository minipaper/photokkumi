import { BADGE_SAFE_ZONE } from '../shared/illust-badge'
import { useLayoutEffect, useRef, useState } from 'react'
import { Group, Image, Layer, Rect, Stage, Transformer } from 'react-konva'
import type Konva from 'konva'
import { ILLUST_BACKDROP, type IllustPlacement, type IllustSize } from '../shared/illust-compose'

export interface IllustCutout {
  id: string
  sourceName: string
  bitmap: ImageBitmap
  feather: number
  feathered?: ImageBitmap
  flipped: boolean
  placement: IllustPlacement
}

export async function featherIllust(bitmap: ImageBitmap, radius: number) {
  if (!radius) return undefined
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
  const context = canvas.getContext('2d')!
  context.filter = `blur(${radius}px)`
  context.drawImage(bitmap, 0, 0)
  return canvas.transferToImageBitmap()
}

function drawIllustBackdrop(context: OffscreenCanvasRenderingContext2D, size: IllustSize) {
  const gradient = context.createLinearGradient(0, 0, 0, size.height)
  for (const [offset, color] of ILLUST_BACKDROP) gradient.addColorStop(offset, color)
  context.fillStyle = gradient
  context.fillRect(0, 0, size.width, size.height)
}

export function containIllustResult(bitmap: ImageBitmap, size: IllustSize): ImageBitmap {
  const canvas = new OffscreenCanvas(size.width, size.height)
  const context = canvas.getContext('2d')!
  drawIllustBackdrop(context, size)
  const scale = Math.min(size.width / bitmap.width, size.height / bitmap.height)
  const width = bitmap.width * scale, height = bitmap.height * scale
  context.imageSmoothingQuality = 'high'
  context.drawImage(bitmap, (size.width - width) / 2, (size.height - height) / 2, width, height)
  return canvas.transferToImageBitmap()
}

export function composeIllustBitmap(layers: readonly IllustCutout[], size: IllustSize): ImageBitmap {
  const canvas = new OffscreenCanvas(size.width, size.height)
  const context = canvas.getContext('2d')!
  drawIllustBackdrop(context, size)
  context.imageSmoothingQuality = 'high'
  for (const { bitmap, feathered, flipped, placement } of layers) {
    context.save()
    context.translate(placement.x, placement.y)
    context.rotate(placement.rotation * Math.PI / 180)
    if (flipped) context.scale(-1, 1)
    context.drawImage(feathered ?? bitmap, -placement.width / 2, -placement.height / 2, placement.width, placement.height)
    context.restore()
  }
  return canvas.transferToImageBitmap()
}

interface Props {
  layers: IllustCutout[]
  selectedId: string | null
  size: IllustSize
  showTitleArea: boolean
  disabled: boolean
  onSelect(id: string): void
  onChange(id: string, placement: IllustPlacement): void
}

const gradientStops = ILLUST_BACKDROP.flat()
export function IllustCanvas({ layers, selectedId, size, showTitleArea, disabled, onSelect, onChange }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const nodes = useRef(new Map<string, Konva.Group>())
  const transformer = useRef<Konva.Transformer>(null)
  const [available, setAvailable] = useState({ width: 0, height: 0 })
  const scale = Math.min(available.width / size.width, available.height / size.height)

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([{ contentRect: { width, height } }]) => setAvailable({ width, height }))
    observer.observe(host.current!)
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    const node = selectedId ? nodes.current.get(selectedId) : undefined
    transformer.current?.nodes(node && !disabled ? [node] : [])
  }, [layers, selectedId, disabled, scale])

  return <div className="illust-canvas-host" ref={host}>
    {scale > 0 && <div className="illust-canvas" role="group" aria-label="일러스트 콜라주 캔버스">
      <Stage width={size.width * scale} height={size.height * scale}>
        <Layer>
          <Group scaleX={scale} scaleY={scale}>
            <Rect width={size.width} height={size.height} listening={false}
              fillLinearGradientStartPoint={{ x: 0, y: 0 }} fillLinearGradientEndPoint={{ x: 0, y: size.height }}
              fillLinearGradientColorStops={gradientStops} />
            {layers.map(({ id, placement, bitmap, feathered, flipped }) => <Group key={id}
              ref={node => { if (node) nodes.current.set(id, node); else nodes.current.delete(id) }}
              x={placement.x} y={placement.y} rotation={placement.rotation} draggable={!disabled}
              onPointerDown={() => { if (!disabled) onSelect(id) }}
              onDragEnd={event => onChange(id, { ...placement, x: event.target.x(), y: event.target.y() })}
              onTransformEnd={event => {
                const node = event.target
                const next = {
                  x: node.x(), y: node.y(), rotation: node.rotation(),
                  width: placement.width * node.scaleX(), height: placement.height * node.scaleY()
                }
                node.scale({ x: 1, y: 1 })
                onChange(id, next)
              }}>
              <Image width={placement.width} height={placement.height} offsetX={placement.width / 2}
                offsetY={placement.height / 2} scaleX={flipped ? -1 : 1} image={feathered ?? bitmap} />
            </Group>)}
            {showTitleArea && <Rect x={size.width * BADGE_SAFE_ZONE.x} y={size.height * BADGE_SAFE_ZONE.y}
              width={size.width * BADGE_SAFE_ZONE.width} height={size.height * BADGE_SAFE_ZONE.height} dash={[16, 12]}
              stroke="#655990" strokeWidth={2 / scale} opacity={0.75} listening={false} />}
          </Group>
          {selectedId && !disabled && <Transformer ref={transformer} flipEnabled={false} keepRatio
            enabledAnchors={['top-left', 'top-right', 'bottom-left', 'bottom-right']}
            boundBoxFunc={(previous, next) => {
              const min = 16 * scale
              const max = Math.max(size.width, size.height) * 2 * scale
              return next.width < min || next.height < min || next.width > max || next.height > max ? previous : next
            }} />}
        </Layer>
      </Stage>
    </div>}
  </div>
}
