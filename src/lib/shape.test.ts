import { describe, expect, it } from 'vitest'
import { carried, fitPicture, shapeOf, sideOf } from './shape'

describe('the shape of the window', () => {
  it('is nothing in a browser, where no app says', () => {
    expect(shapeOf({})).toEqual({ rail: null, fold: null })
  })

  it('is what the iPhone app set on the page', () => {
    expect(shapeOf({ rail: 'right' })).toEqual({ rail: 'right', fold: null })
    expect(shapeOf({ rail: 'left', fold: 'vertical' })).toEqual({ rail: 'left', fold: 'vertical' })
    expect(shapeOf({ fold: 'horizontal' })).toEqual({ rail: null, fold: 'horizontal' })
  })

  it('takes nothing it doesn’t know, from an app newer than the page', () => {
    expect(shapeOf({ rail: 'top', fold: 'diagonal' })).toEqual({ rail: null, fold: null })
  })
})

describe('a button down the side of the screen', () => {
  const outer = { left: 0, right: 84 }

  it('is on that side, and its menu goes beside it', () => {
    expect(sideOf({ left: 398, right: 442 }, outer, 466)).toBe('right')
    expect(sideOf({ left: 16, right: 60 }, { left: 84, right: 0 }, 475)).toBe('left')
  })

  it('is not, when it sits on the page', () => {
    expect(sideOf({ left: 330, right: 374 }, outer, 466)).toBeNull()
    // Half on the page is on the page.
    expect(sideOf({ left: 360, right: 404 }, outer, 466)).toBeNull()
  })

  it('is never, on a plain screen', () => {
    expect(sideOf({ left: 340, right: 384 }, { left: 0, right: 0 }, 393)).toBeNull()
    expect(sideOf({ left: 0, right: 0 }, { left: 0, right: 0 }, 393)).toBeNull()
  })
})

describe('a picture shown on its own', () => {
  // The closed phone: the camera and clock down the right, 84 wide, 174 down.
  const closed = { w: 466, h: 678 }
  const right = { left: 0, right: 84, top: 174 }
  const near = (box: { x: number; y: number; w: number; h: number }, x: number, y: number, w: number, h: number) => {
    expect(box.x).toBeCloseTo(x, 1)
    expect(box.y).toBeCloseTo(y, 1)
    expect(box.w).toBeCloseTo(w, 1)
    expect(box.h).toBeCloseTo(h, 1)
  }

  it('stays beside the camera when it’s portrait or square', () => {
    near(fitPicture({ w: 1200, h: 1600 }, closed, right), 0, 84.3, 382, 509.3)
    near(fitPicture({ w: 1000, h: 1000 }, closed, right), 0, 148, 382, 382)
  })

  it('goes below the camera, wider than the column, when it’s landscape', () => {
    // 4:3 is held by the height left between the clock and the same again at the bottom.
    near(fitPicture({ w: 1600, h: 1200 }, closed, right), 13, 174, 440, 330)
    // 3:2 and 16:9 run edge to edge, centred top to bottom.
    near(fitPicture({ w: 1800, h: 1200 }, closed, right), 0, 183.7, 466, 310.7)
    near(fitPicture({ w: 1920, h: 1080 }, closed, right), 0, 207.9, 466, 262.1)
  })

  it('is never blown up past its limit, and a small one stays in the column', () => {
    near(fitPicture({ w: 120, h: 80 }, closed, right, undefined, 2), 71, 259, 240, 160)
  })

  it('mirrors with the strip on the left', () => {
    const left = { left: 84, right: 0, top: 124 }
    near(fitPicture({ w: 1920, h: 1080 }, { w: 475, h: 669 }, left), 0, 200.9, 475, 267.2)
    near(fitPicture({ w: 1200, h: 1600 }, { w: 475, h: 669 }, left), 84, 73.8, 391, 521.3)
  })

  it('keeps the viewer’s own margins either way', () => {
    // Open and wide, with the lightbox's room for its controls: 3:2 is bigger beside, 16:9 below.
    const clear = { x: 72, top: 76, bottom: 76 }
    near(fitPicture({ w: 1800, h: 1200 }, { w: 951, h: 669 }, right, clear, 2), 72, 93.5, 723, 482)
    near(fitPicture({ w: 1920, h: 1080 }, { w: 951, h: 669 }, { ...right, top: 124 }, clear, 2), 101.3, 124, 748.4, 421)
  })

  it('clears the strip’s way back too, when it’s an agent’s screen', () => {
    // The phone viewer: its bars above and below, a 12px gutter. The way back stands 174..218, with 8 under it.
    const clear = { x: 12, top: 64, bottom: 81 }
    const deeper = { ...right, top: 174 + 52 }
    // Looked at, a photo may run under the way back's corner; used, the screen starts below it.
    expect(fitPicture({ w: 1440, h: 826 }, closed, right, clear).y).toBeLessThan(218)
    near(fitPicture({ w: 1440, h: 826 }, closed, deeper, clear), 36, 226, 394, 226)
    // A squarer screen is bigger beside the camera then.
    near(fitPicture({ w: 1280, h: 950 }, closed, deeper, clear), 12, 197.6, 358, 265.7)
  })

  it('is exactly the plain fit where nothing is at the sides', () => {
    // As the lightbox fitted a photo before there were sides to mind.
    const before = (n: { w: number; h: number }, vp: { w: number; h: number }) => {
      const mx = vp.w >= 640 ? 72 : 0
      const my = vp.w >= 640 ? 76 : 0
      const scale = Math.min((vp.w - mx * 2) / n.w, (vp.h - my * 2) / n.h, 2)
      const w = n.w * scale
      const h = n.h * scale
      return { x: (vp.w - w) / 2, y: (vp.h - h) / 2, w, h }
    }
    for (const vp of [{ w: 393, h: 852 }, { w: 1280, h: 800 }, { w: 834, h: 1194 }])
      for (const n of [{ w: 1800, h: 1200 }, { w: 1200, h: 1600 }, { w: 1000, h: 1000 }, { w: 120, h: 80 }]) {
        const m = vp.w >= 640 ? 72 : 0
        const v = vp.w >= 640 ? 76 : 0
        const none = { left: 0, right: 0, top: 0 }
        expect(fitPicture(n, vp, none, { x: m, top: v, bottom: v }, 2)).toEqual(before(n, vp))
        // A length the app sets with nothing at the sides changes nothing either.
        expect(fitPicture(n, vp, { ...none, top: 124 }, { x: m, top: v, bottom: v }, 2)).toEqual(before(n, vp))
      }
  })
})

describe('carrying a picture to its new box', () => {
  // The closed phone's 3:2 photo, below the camera, and where it rests once the phone is open.
  const closed = { x: 0, y: 183.7, w: 466, h: 466 / 1.5 }
  const open = { x: 72, y: 93.5, w: 723, h: 482 }
  // Where the transformed box lands on screen, scaled about its middle.
  const shown = (to: typeof open, m: { x: number; y: number; scale: number }) => {
    const w = to.w * m.scale
    const h = to.h * m.scale
    return { x: to.x + to.w / 2 + m.x - w / 2, y: to.y + to.h / 2 + m.y - h / 2, w, h }
  }

  it('starts where the picture was', () => {
    const at = shown(open, carried(closed, open, 1))
    expect(at.x).toBeCloseTo(closed.x)
    expect(at.y).toBeCloseTo(closed.y)
    expect(at.w).toBeCloseTo(closed.w)
    expect(at.h).toBeCloseTo(closed.h)
  })

  it('ends at rest in the new box', () => {
    const rest = carried(closed, open, 0)
    expect([rest.x, rest.y, rest.scale].map((v) => v + 0)).toEqual([0, 0, 1])
  })

  it('goes straight there in between', () => {
    const half = shown(open, carried(closed, open, 0.5))
    expect(half.x).toBeCloseTo((closed.x + open.x) / 2)
    expect(half.w).toBeCloseTo((closed.w + open.w) / 2)
  })

  it('stays put for a box with no size', () => {
    expect(carried({ x: 0, y: 0, w: 0, h: 0 }, open, 1)).toEqual({ x: 0, y: 0, scale: 1 })
    expect(carried(open, { x: 0, y: 0, w: 0, h: 0 }, 1)).toEqual({ x: 0, y: 0, scale: 1 })
  })
})
