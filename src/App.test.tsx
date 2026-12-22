import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { App } from './App'

test('renders the MindfulMeal landing page', () => {
  const html = renderToStaticMarkup(<App />)

  expect(html).toMatch(/<h1[^>]*>MindfulMeal<\/h1>/)
})
