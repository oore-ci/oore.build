// The other Oores this browser knows, and adding one by its address. The
// sign-in page and the account page both offer them.
import { For, Show } from 'solid-js'
import { session } from '../data/session'
import { savedInstances } from '../data/session-edit'
import { addressOf } from '../data/sign-in'
import { Button, Field, Row, Section, Sheet, type MenuItem } from '../kit'
import { useSheetDraft } from './screen-helpers'

type Choice = { id: string } | { baseUrl: string }

export function useOtherOores(choose: (target: Choice) => void) {
  const sheet = useSheetDraft<{ address: string }>()
  const others = () =>
    savedInstances().filter(({ id }) => id !== session().instance.id)

  const add = () => {
    const origin = addressOf(sheet.draft()?.address ?? '')
    if (!origin) {
      sheet.setMissing('Enter the address of your Oore')
      return
    }
    sheet.closeAnd(() => choose({ baseUrl: origin }))
  }
  const item: MenuItem = {
    title: 'Use another Oore',
    onAct: () => sheet.open({ address: '' }),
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
        open={sheet.isOpen()}
        title="Use another Oore"
        verb="Use"
        error={sheet.missing()}
        onClose={sheet.close}
        onDone={add}
      >
        <Field
          kind="text"
          label="Address"
          value={sheet.draft()?.address ?? ''}
          placeholder="ci.example.com"
          onChange={sheet.field('address')}
        />
      </Sheet>
    ),
  }
}
