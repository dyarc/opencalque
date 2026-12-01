import { expect, test, type Page } from '@playwright/test'
import { canvas, command, failOnErrors, openEditor, recordSaves, startWith } from './support'

/**
 * A tablet: a finger and a stylus on a screen that has no wheel and no right button. What a mouse
 * does with its wheel, two fingers do here; what it does with its right button, a finger held
 * still; and a stylus is a pointer of its own, whose tip is precise and whose other end erases.
 *
 * Chromium reports the two fingers and the stylus through the debugger's protocol, as a screen
 * would; the eraser is the one thing the protocol cannot put down, so it is dispatched as the
 * pointer event Chrome sends for one (`button` 5, the eraser's bit in `buttons`).
 */

test.use({ viewport: { width: 1024, height: 768 }, hasTouch: true, isMobile: true })

failOnErrors()

/** What the view shows, as the view bar says it: pixels of the screen to a millimetre of the drawing. */
const zoom = async (page: Page) => Number(await page.locator('.zoom-scale').first().getAttribute('data-zoom'))

/** The browser's own protocol, for the touches a page cannot make with its own API. */
async function debuggerFor(page: Page) {
  const kept = (page as unknown as { debugger?: Promise<unknown> }).debugger
  if (!kept) (page as unknown as { debugger?: Promise<unknown> }).debugger = page.context().newCDPSession(page)
  return (await (page as unknown as { debugger: Promise<any> }).debugger) as any
}

/** Fingers on the drawing, where a screen puts them: two of them when a pinch is meant. */
async function fingers(page: Page, type: 'touchStart' | 'touchMove' | 'touchEnd', at: [number, number][]) {
  const debuggerSession = await debuggerFor(page)
  await debuggerSession.send('Input.dispatchTouchEvent', { type, touchPoints: at.map(([x, y], index) => ({ x, y, id: index + 1 })) })
}

/** The tip of a stylus, put down where the drawing is: the pointer events Chrome sends for one. */
async function stylus(page: Page, at: [number, number]) {
  const box = (await canvas(page).boundingBox())!
  const debuggerSession = await debuggerFor(page)
  const x = box.x + at[0]
  const y = box.y + at[1]
  const sent = { pointerType: 'pen', button: 'left' as const, clickCount: 1 }
  await debuggerSession.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, ...sent })
  await debuggerSession.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, buttons: 1, ...sent })
  await page.waitForTimeout(40)
  await debuggerSession.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, buttons: 0, ...sent })
  await page.waitForTimeout(80)
}

/** The eraser at the other end of a stylus: what Chrome sends for it, dispatched as it would send it. */
async function eraser(page: Page, at: [number, number]) {
  await page.evaluate(([x, y]) => {
    const element = document.querySelector('.stage canvas')!
    const box = element.getBoundingClientRect()
    const pen = {
      bubbles: true,
      cancelable: true,
      clientX: box.left + x,
      clientY: box.top + y,
      pointerId: 77,
      pointerType: 'pen',
      isPrimary: true,
      button: 5,
      buttons: 32,
      pressure: 0.5,
      width: 1,
      height: 1,
    }
    element.dispatchEvent(new PointerEvent('pointerdown', pen))
    element.dispatchEvent(new PointerEvent('pointerup', { ...pen, buttons: 0 }))
  }, at)
  await page.waitForTimeout(200)
}

/** The drawing as it was saved last. */
async function saved(page: Page) {
  await page.keyboard.press('Control+s')
  return JSON.parse(await page.evaluate(() => (window as any).saves.at(-1)))
}

const walls = (doc: any) => Object.values(doc.nodes).filter((node: any) => node.type === 'wall')

test('two fingers pinch the drawing, which needs no wheel: the view zooms about their middle and follows it', async ({ page }) => {
  await startWith(page)
  await openEditor(page)
  const before = await zoom(page)
  // Put down apart, then pulled apart: what a pinch of two fingers does on a trackpad too.
  await fingers(page, 'touchStart', [[400, 400], [560, 400]])
  await page.waitForTimeout(60)
  await fingers(page, 'touchMove', [[280, 400], [680, 400]])
  await page.waitForTimeout(60)
  await fingers(page, 'touchEnd', [])
  expect(await zoom(page)).toBeGreaterThan(before * 1.5)

  // Two fingers that only move together move the view, without zooming it.
  const moved = await zoom(page)
  await fingers(page, 'touchStart', [[300, 400], [500, 400]])
  await page.waitForTimeout(60)
  await fingers(page, 'touchMove', [[340, 440], [540, 440]])
  await page.waitForTimeout(60)
  await fingers(page, 'touchEnd', [])
  expect(await zoom(page)).toBeCloseTo(moved, 5)
})

test('a finger held still opens the menu a right click opens, and letting go leaves it open', async ({ page }) => {
  await startWith(page)
  await openEditor(page)
  await fingers(page, 'touchStart', [[500, 400]])
  await page.waitForTimeout(900)
  await expect(page.locator('.context-menu')).toBeVisible()
  await fingers(page, 'touchEnd', [])
  // Let go, it stays: a menu is chosen from with another finger.
  await expect(page.locator('.context-menu')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.context-menu')).toHaveCount(0)

  // Held and moved, it is a drag of the pointer and no menu comes.
  await fingers(page, 'touchStart', [[500, 400]])
  await page.waitForTimeout(200)
  await fingers(page, 'touchMove', [[560, 400]])
  await page.waitForTimeout(700)
  await fingers(page, 'touchEnd', [])
  await expect(page.locator('.context-menu')).toHaveCount(0)
})

test('a stylus draws a wall, and the eraser at its other end takes it away', async ({ page }) => {
  await startWith(page)
  await recordSaves(page)
  await openEditor(page)
  await command(page, 'w')
  await stylus(page, [300, 300])
  await stylus(page, [700, 300])
  await page.keyboard.press('Escape')
  expect(walls(await saved(page))).toHaveLength(1)

  await eraser(page, [500, 300])
  expect(walls(await saved(page))).toHaveLength(0)
})

test('a finger draws nothing and selects nothing: what is drawn and chosen is the stylus’s', async ({ page }) => {
  await startWith(page)
  await recordSaves(page)
  await openEditor(page)

  /** A tap of a finger, at a place in the drawing's own corner of the canvas. */
  const tapFinger = async (at: [number, number]) => {
    const box = (await canvas(page).boundingBox())!
    await fingers(page, 'touchStart', [[box.x + at[0], box.y + at[1]]])
    await fingers(page, 'touchEnd', [])
    await page.waitForTimeout(150)
  }

  // Two taps of a finger where a wall would be, with the wall tool in hand: no wall.
  await command(page, 'w')
  await tapFinger([300, 300])
  await tapFinger([700, 300])
  expect(walls(await saved(page))).toHaveLength(0)

  // The stylus draws one, and a finger put on it selects nothing: Delete takes nothing away.
  await stylus(page, [300, 300])
  await stylus(page, [700, 300])
  await page.keyboard.press('Escape')
  expect(walls(await saved(page))).toHaveLength(1)
  await command(page, 'v')
  await tapFinger([500, 300])
  await page.keyboard.press('Shift+X')
  expect(walls(await saved(page))).toHaveLength(1)

  // The stylus put on it selects it, and Delete takes it away.
  await stylus(page, [500, 300])
  await page.keyboard.press('Shift+X')
  expect(walls(await saved(page))).toHaveLength(0)
})
