/**
 * The two signs of the water cadastre that KP Front draws for its points (its symbol names): the
 * overground hydrant, a ring with a dot, and the valve, two triangles that meet. Drawn on a canvas
 * in the layer's colour, so MapLibre gets the image the moment it asks.
 */

const SIGNS = {
  'SI Ueberflurhydrant': (pen: CanvasRenderingContext2D) => {
    pen.beginPath()
    pen.arc(0, 0, 0.6, 0, 2 * Math.PI)
    pen.lineWidth = 0.17
    pen.stroke()
    pen.beginPath()
    pen.arc(0, 0, 0.22, 0, 2 * Math.PI)
    pen.fill()
  },
  'SI Schieber': (pen: CanvasRenderingContext2D) => {
    for (const side of [-0.77, 0.77]) {
      pen.beginPath()
      pen.moveTo(0, 0)
      pen.lineTo(-0.55, side)
      pen.lineTo(0.55, side)
      pen.closePath()
      pen.fill()
    }
  },
} as const

export type Sign = keyof typeof SIGNS
export const isSign = (name: string | null): name is Sign => name !== null && name in SIGNS

/** KP Front's picture size: the layer's `icon-size` steps count on it. */
const PIXELS = 64

/** One sign, `PIXELS` square for `pixelRatio: 2`. The box is 1.8 wide around the centre. */
export function drawSign(sign: Sign, color: string): ImageData {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = PIXELS
  const pen = canvas.getContext('2d')
  if (!pen) return new ImageData(PIXELS, PIXELS)
  pen.translate(PIXELS / 2, PIXELS / 2)
  pen.scale(PIXELS / 1.8, PIXELS / 1.8)
  pen.fillStyle = pen.strokeStyle = color
  SIGNS[sign](pen)
  return pen.getImageData(0, 0, PIXELS, PIXELS)
}
