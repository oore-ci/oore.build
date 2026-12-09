// The other Oores this browser knows, and adding one by its address. The
// sign-in page and the account page both offer them.
import { createSignal, For, Show } from 'solid-js'
import { session } from '../data/session'
import { savedInstances } from '../data/session-edit'
import { addressOf } from '../data/sign-in'
import { Button, Field, Row, Section, Sheet, type MenuItem } from '../kit'

type Choice = { id: string } | { baseUrl: string }

export function useOtherOores(choose: (target: Choice) => void) {
  const [adding, setAdding] = createSignal(false)
  const [address, setAddress] = createSignal('')
  const [wrong, setWrong] = createSignal<string>()
  const others = () =>
    savedInstances().filter(({ id }) => id !== session().instance.id)

  const add = () => {
    const origin = addressOf(address())
    if (!origin) {
      setWrong('Enter the address of your Oore')
      return
    }
    setAdding(false)
    setAddress('')
    choose({ baseUrl: origin })
  }
  const item: MenuItem = {
    title: 'Use another Oore',
    onAct: () => {
      setWrong(undefined)
      setAdding(true)
    },
  }

  return {
    item,
    Rows: () => (
      <Show when={others().length > 0}>
        <Section title="Other Oores">
          <For each={others()} keyed={(other) => other.id}>
            {(other) => (
              <Row title={other().label} meta={new URL(other().baseUrl).host}>
                <Button onClick={() => choose({ id: other().id })}>Use</Button>
              </Row>
            )}
          </For>
        </Section>
      </Show>
    ),
    Sheet: () => (
      <Sheet
        open={adding()}
        title="Use another Oore"
        verb="Use"
        error={wrong()}
        onClose={() => setAdding(false)}
        onDone={add}
      >
        <Field
          kind="text"
          label="Address"
          value={address()}
          placeholder="ci.example.com"
          onChange={setAddress}
        />
      </Sheet>
    ),
  }
}
