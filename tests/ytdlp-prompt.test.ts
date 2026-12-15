import { test } from 'node:test'
import assert from 'node:assert/strict'
import { firstTimeAutoChoice } from '../src/shared/ytdlp-prompt.ts'

test('first time: the checkbox state is saved', () => {
  assert.equal(firstTimeAutoChoice(undefined, true), true)
  assert.equal(firstTimeAutoChoice(undefined, false), false)
})

test('already chosen: nothing is saved', () => {
  assert.equal(firstTimeAutoChoice(true, false), undefined)
  assert.equal(firstTimeAutoChoice(false, true), undefined)
})
