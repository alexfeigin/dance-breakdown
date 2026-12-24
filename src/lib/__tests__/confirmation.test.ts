import { afterEach, expect, it } from 'vitest'
import { ask, confirmation, tell } from '../../composables/confirmation'

const settle = () => new Promise(resolve => setTimeout(resolve))
const question = (title: string) => ({ title, message: '', action: 'Go' })
const answer = async (go: boolean) => {
  confirmation.value!.finish(go && { alternative: false })
  await settle()
}
afterEach(async () => { while (confirmation.value) await answer(false) })

it('shows a message after the question that is open, without answering it', async () => {
  const first = ask(question('Delete?'))
  void tell('Failed', 'One')
  void tell('Failed too', 'Two')
  await settle()
  expect(confirmation.value!.title).toBe('Delete?')
  await answer(true)
  await expect(first).resolves.toBe(true)
  expect(confirmation.value!.title).toBe('Failed')
  await answer(true)
  expect(confirmation.value!.title).toBe('Failed too')
  await answer(true)
  expect(confirmation.value).toBeUndefined()
})

it('asks the next question of a flow after the message, instead of cancelling it', async () => {
  const flow = ask(question('First')).then(yes => yes && ask(question('Second')))
  void tell('Failed', 'Meanwhile')
  await answer(true)
  const titles = [confirmation.value!.title]
  await answer(true)
  titles.push(confirmation.value!.title)
  expect(titles.sort()).toEqual(['Failed', 'Second'])
  await answer(true)
  await expect(flow).resolves.toBe(true)
})

it('drops a second question, and one whose reason ends while it waits for a message', async () => {
  void ask(question('First'))
  await expect(ask(question('Second'))).resolves.toBe(false)
  await answer(true)
  void tell('Failed', '')
  const lifetime = new AbortController()
  const waiting = ask(question('Third'), lifetime.signal)
  lifetime.abort()
  await expect(waiting).resolves.toBe(false)
  expect(confirmation.value!.title).toBe('Failed')
})
