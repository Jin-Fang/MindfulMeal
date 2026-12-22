import { expect, test } from '@playwright/test'

test('the production build loads in a browser', async ({ page }) => {
  const response = await page.goto('/')

  expect(response?.ok()).toBe(true)
  await expect(page).toHaveTitle('MindfulMeal')
  await expect(page.getByRole('heading', { name: 'MindfulMeal' })).toBeVisible()
  await expect(page.getByRole('main')).toHaveCSS('display', 'grid')
})
