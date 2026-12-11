import { test, expect, type Page } from '@playwright/test'
import { createTestUser, deleteTestUser } from './helpers'

/**
 * Small-screen check for the operator surfaces.
 *
 * Until now no end-to-end test set a viewport, so every panel ran at the
 * Playwright default (1280x720). Operators open approvals and the run feed
 * away from the desk, and a panel that scrolls sideways hides its own controls.
 *
 * The contract: the page itself never scrolls sideways at 390 px (phone) or
 * 768 px (tablet). Inner scroll containers are allowed and not asserted.
 *
 * Run: pnpm exec playwright test tests/panels-responsive.spec.ts
 */

const OPERATOR_PASS = 'responsive-e2e-pass-1!!'
let operator: { id: number; username: string } | null = null

test.beforeAll(async ({ request }) => {
  operator = await createTestUser(request, { role: 'admin', password: OPERATOR_PASS })
})

test.afterAll(async ({ request }) => {
  if (operator) await deleteTestUser(request, operator.id).catch(() => {})
})

async function login(page: Page) {
  await page.goto('/login')
  await page.getByLabel('Username').fill(operator!.username)
  await page.getByLabel('Password').fill(OPERATOR_PASS)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL(/\/$/)
}

async function openPanel(page: Page, path: string, headingName: string) {
  await page.goto(path)
  // exact: a panel can also render a sub-heading that starts with its name.
  const heading = page.getByRole('heading', { name: headingName, exact: true })
  const onboarding = page.getByRole('dialog', { name: /Mission Control onboarding/i })
  const skip = onboarding.getByRole('button', { name: 'Skip setup' })
  await expect(heading.or(skip)).toBeVisible({ timeout: 15_000 })
  if (await skip.isVisible().catch(() => false)) {
    await skip.click()
    await expect(onboarding).toBeHidden({ timeout: 15_000 })
  }
  await expect(heading).toBeVisible()
}

/** Horizontal overflow of the document itself, in CSS pixels. */
async function horizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(() => {
    const doc = document.documentElement
    return Math.max(0, doc.scrollWidth - doc.clientWidth)
  })
}

test.describe('operator surfaces at phone width (390x844)', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('login page fits the screen', async ({ page }) => {
    await page.goto('/login')
    await expect(page.getByLabel('Username')).toBeVisible()
    expect(await horizontalOverflow(page)).toBe(0)
  })

  test('runs panel fits the screen and keeps its header controls', async ({ page }) => {
    await login(page)
    await openPanel(page, '/runs', 'Runs & Execution')
    await expect(page.getByRole('button', { name: 'Refresh' })).toBeVisible()
    expect(await horizontalOverflow(page)).toBe(0)
  })
})

test.describe('operator surface at tablet width (768x1024)', () => {
  test.use({ viewport: { width: 768, height: 1024 } })

  test('project command fits the screen', async ({ page }) => {
    await login(page)
    await openPanel(page, '/command', 'Project Command')
    expect(await horizontalOverflow(page)).toBe(0)
  })
})
