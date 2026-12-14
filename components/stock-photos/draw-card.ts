// Draws one stock photo with its strip on a canvas, in the browser (no server work). The layout comes
// from lib/stock-photos/model.ts cardLayout, the same one the office PC draws, so both look alike.
// Blob photos are served with Access-Control-Allow-Origin: *, so the canvas stays exportable.

import { cardLayout, type StockPhotoItem } from '@/lib/stock-photos/model'

const FONT = "system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif"

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.decoding = 'async'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Photo could not be loaded.'))
    img.src = url
  })
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

const safeName = (t: string) => t.replace(/[^\w.-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'photo'

/** The finished JPEG as a File, ready for the share sheet. */
export async function drawCard(item: StockPhotoItem): Promise<File> {
  const L = cardLayout(item)
  const canvas = document.createElement('canvas')
  canvas.width = L.width
  canvas.height = L.height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('This browser cannot make photos.')
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, L.width, L.height)

  const img = await loadImage(item.photo)
  const p = L.photo
  const scale = Math.min(p.w / img.naturalWidth, p.h / img.naturalHeight)
  const w = img.naturalWidth * scale, h = img.naturalHeight * scale
  ctx.drawImage(img, p.x + (p.w - w) / 2, p.y + (p.h - h) / 2, w, h)

  for (const b of L.boxes) {
    ctx.fillStyle = b.color
    if (b.r) { roundRect(ctx, b.x, b.y, b.w, b.h, b.r); ctx.fill() } else ctx.fillRect(b.x, b.y, b.w, b.h)
  }
  for (const t of L.texts) {
    ctx.font = `${t.bold ? 700 : 400} ${t.size}px ${FONT}`
    ctx.fillStyle = t.color
    ctx.textAlign = t.anchor === 'middle' ? 'center' : t.anchor === 'end' ? 'right' : 'left'
    ctx.textBaseline = 'alphabetic'
    ctx.fillText(t.text, t.x, t.y)
  }

  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.86))
  if (!blob) throw new Error('This browser cannot make photos.')
  return new File([blob], `${safeName(`${item.name}-${item.color}`)}.jpg`, { type: 'image/jpeg' })
}
