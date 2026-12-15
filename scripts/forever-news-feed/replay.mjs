import { editStory, editPatch } from './desk.mjs'
import { renderStory } from './story.mjs'
import { availableBudget } from './sol.mjs'

// A private binding only. No publishing bindings, live queues, or receipts.
export async function replayBatch({ ai, input, storage }) {
  const budget = () => availableBudget(storage)
  if (input.kind === 'budget') return { available: await budget() }
  const reserve = async () => await budget() >= 1_500_000
  try {
    if (input.kind === 'news') {
      const item = input.item
      const render = digest => renderStory(item, digest)
      const digest = await editStory({ ai, item, render, reserve })
      return { digest, visible: render(digest), available: await budget() }
    }
    if (input.kind === 'patch') return { ...await editPatch({ ai, input: input.input, reserve }), available: await budget() }
    throw Error('Invalid replay')
  } catch (error) {
    if (error.code === 'HOLD') return { held: true, issues: error.issues, available: await budget() }
    throw error
  }
}
