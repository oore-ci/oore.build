import { Empty, Page } from '../kit'

export default function NotFound() {
  return (
    <Page title="Not found">
      <Empty
        title="Nothing lives at this address"
        action={{ verb: 'Home', href: '/' }}
      />
    </Page>
  )
}
