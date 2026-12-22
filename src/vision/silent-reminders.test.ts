import { expect, test } from 'vitest'
import { SilentReminders, reminderRule } from './silent-reminders'
import type { Candidate } from './silent-reminders'
import type { MealEvent, Quality } from './meal-events'

function simulation(cooldown?: number) {
  const reminders = new SilentReminders(cooldown)
  let now = 0
  let epoch = 1
  const advance = (to: number, quality: Quality = 'valid') => {
    reminders.observe(now, epoch, quality)
    while (now < to) {
      now = Math.min(to, now + 250)
      reminders.observe(now, epoch, quality)
    }
  }
  const event = (sec: number, delay = 0) => {
    const at = sec * 1000
    const decoded: MealEvent = {
      eventId: `${epoch}:${at}`, observationEpoch: epoch, contactAtMs: at,
      confirmedAtMs: at + 100, quality: 'continuous-single-target',
    }
    advance(at + 100 + delay)
    return reminders.accept(decoded, now)
  }
  const nextEpoch = () => { epoch++ }
  const events = (timestamps: number[]) => timestamps.map((sec) => event(sec)).filter((item): item is Candidate => item !== null)
  return { reminders, advance, event, events, nextEpoch }
}

test('respects warmup, five events, strict shorter-than-ten boundary, and latest interval', () => {
  expect(simulation().events([12, 19, 26, 33, 40])).toEqual([])
  expect(simulation().events([70, 78, 87, 95])).toEqual([])
  expect(simulation().events([70, 78, 87, 95, 105])).toEqual([])
  expect(simulation().events([70, 78, 87, 95, 108])).toEqual([])
  expect(simulation().events([70, 78, 87, 95, 103])[0]?.intervalsMs).toEqual([8000, 9000, 8000, 8000])
})

test('quality loss and new epochs remove the old window, even after total warmup', () => {
  const { events, advance, event, nextEpoch } = simulation()
  events([70, 78, 87, 95])
  advance(96_000, 'unknown')
  nextEpoch()
  expect(event(103)).toBeNull()
  expect(events([111, 119, 127, 135])).toHaveLength(1)
})

test('low coverage or stale confirmation suppresses a candidate', () => {
  const low = simulation()
  low.events([70, 78, 87, 95])
  for (let start = 96_000; start < 103_000; start += 1000) {
    low.advance(start)
    low.advance(start + 750, 'gap')
  }
  expect(low.event(103)).toBeNull()
  const late = simulation()
  late.events([70, 78, 87, 95])
  expect(late.event(103, 1001)).toBeNull()
})

test('waits for a fresh event after the selected cooldown and caps candidates per meal', () => {
  const fewer = simulation(reminderRule.lessFrequentCooldownMs)
  expect(fewer.events([70, 78, 87, 95, 103])).toHaveLength(1)
  expect(fewer.events([200, 208, 216, 224, 232])).toHaveLength(0)
  expect(fewer.events([311, 319, 327, 335, 343])).toHaveLength(1)

  const capped = simulation()
  let count = 0
  for (let round = 0; round < 7; round++) {
    const start = 70 + round * 180
    count += capped.events([start, start + 8, start + 16, start + 24, start + 32]).length
  }
  expect(count).toBe(6)
})
