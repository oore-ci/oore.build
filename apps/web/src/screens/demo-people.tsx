// The demo's sign-in: pick whose eyes to look through. Loaded only by a demo
// build.
import { useNavigate, useSearchParams } from '@solidjs/router'
import { For } from 'solid-js'
import { demoPeople, signInAsDemoPerson } from '../data/demo-people'
import { safeRedirect } from '../data/sign-in'
import { userRole } from '../data/users'
import { Button, Page, Row, Section } from '../kit'

export default function DemoPeople() {
  const navigate = useNavigate()
  const [search] = useSearchParams()
  return (
    <Page title="Explore the demo">
      <Section title="Sign in as">
        <For each={demoPeople} keyed={(person) => person.id}>
          {(person) => (
            <Row title={person().name} meta={userRole(person())}>
              <Button
                onClick={() => {
                  signInAsDemoPerson(person().id)
                  navigate(
                    safeRedirect(
                      String(search.redirect ?? ''),
                      location.origin,
                    ) ?? '/',
                    { replace: true },
                  )
                }}
              >
                Sign in
              </Button>
            </Row>
          )}
        </For>
      </Section>
    </Page>
  )
}
