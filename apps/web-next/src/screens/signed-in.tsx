// Where the identity provider sends people back to. Trades its code for a
// session and moves on.
import { useNavigate } from '@solidjs/router'
import { createSignal, onSettled, Show } from 'solid-js'
import { refusal } from '../data/refusal'
import { finishSignIn, returningToSetup } from '../data/sign-in-actions'
import { Empty, Page, Pending } from '../kit'

export default function SignedIn() {
  const navigate = useNavigate()
  const [refused, setRefused] = createSignal<string>()
  // Read before the round trip's notes are cleared.
  const again = returningToSetup() ? '/setup' : '/login'
  const finish = async () => {
    try {
      navigate(await finishSignIn(location.search), { replace: true })
    } catch (cause) {
      setRefused(
        refusal(
          cause,
          cause instanceof Error ? cause.message : 'Could not sign in',
        ),
      )
    }
  }
  onSettled(() => {
    void finish()
  })
  return (
    <Show when={refused()} fallback={<Pending />}>
      {(line) => (
        <Page title="Sign in">
          <Empty title={line()} action={{ verb: 'Start again', href: again }} />
        </Page>
      )}
    </Show>
  )
}
