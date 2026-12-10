// The audit log: who did what, by day, newest first.
import type { AuditLogCategory, AuditLogEntry } from '@oore/client/models'
import {
  getAuditLogActivityOptions,
  listAuditLogsOptions,
} from '@oore/client/solid-query'
import { useSearchParams } from '@solidjs/router'
import { useQueries, useQuery } from '@tanstack/solid-query'
import { createMemo, createSignal, For, Show } from 'solid-js'
import { answer } from '../data/answer'
import {
  activityLine,
  auditDayLabel,
  auditSentence,
  auditTime,
  describeAuditEntry,
  groupAuditEntries,
} from '../data/audit-log'
import { scoped, spared } from '../data/cache'
import { client } from '../data/client'
import { links } from '../data/links'
import { Bad, Button, Empty, Page, Row, Section, Tabs } from '../kit'

const PAGE = 100
const DAYS = 30

function AuditList(props: { category?: AuditLogCategory }) {
  const [pages, setPages] = createSignal(1)
  const asked = useQueries(() => ({
    queries: Array.from({ length: pages() }, (_, page) =>
      scoped(
        listAuditLogsOptions({
          client: client(),
          query: {
            category: props.category,
            limit: PAGE,
            offset: page * PAGE,
          },
        }),
      ),
    ),
  }))
  // The first page is waited for; later ones join the list as they land.
  const entries = createMemo(() =>
    asked.flatMap((page, index): Array<AuditLogEntry> => {
      if (index === 0) return page.data?.entries ?? []
      return page.isSuccess ? page.data.entries : []
    }),
  )
  const total = () => asked[0]?.data?.total ?? 0
  const loadingMore = () =>
    asked.some((page, index) => index > 0 && page.isPending)
  const days = createMemo(() => groupAuditEntries(entries()))

  return (
    <Show
      when={entries().length > 0}
      fallback={<Empty title="Nothing recorded yet" />}
    >
      <For each={days()} keyed={(day) => day.date}>
        {(day) => (
          <Section title={auditDayLabel(day().date)}>
            <For each={day().rows} keyed={(row) => String(row.entry.id)}>
              {(row) => {
                const said = createMemo(() => describeAuditEntry(row().entry))
                const href = createMemo(() => {
                  const id = row().entry.build_id
                  return id ? links.build(id) : undefined
                })
                return (
                  <Row
                    state={said().problem ? 'bad' : 'none'}
                    title={auditSentence(said())}
                    meta={said().meta ?? undefined}
                    href={href()}
                  >
                    <Show when={said().problem}>
                      {(problem) => <Bad>{problem()}</Bad>}
                    </Show>
                    {[
                      row().repeats.length > 0
                        ? `${row().repeats.length + 1} times`
                        : undefined,
                      auditTime(row().entry.created_at),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </Row>
                )
              }}
            </For>
          </Section>
        )}
      </For>
      <Show when={entries().length < total()}>
        <Row title={`${entries().length} of ${total()}`}>
          <Button
            pending={loadingMore()}
            onClick={() => setPages((count) => count + 1)}
          >
            Show more
          </Button>
        </Row>
      </Show>
    </Show>
  )
}

const KINDS = ['all', 'builds', 'settings', 'access'] as const
type Kind = (typeof KINDS)[number]

export default function AuditLog() {
  const [search, setSearch] = useSearchParams()
  const activity = useQuery(() =>
    spared(
      scoped(
        getAuditLogActivityOptions({
          client: client(),
          query: {
            days: DAYS,
            utc_offset_minutes: -new Date().getTimezoneOffset(),
          },
        }),
      ),
    ),
  )
  const kind = (): Kind => KINDS.find((each) => each === search.kind) ?? 'all'
  return (
    <Page title="Audit log" meta={activityLine(answer(activity), DAYS)}>
      <Tabs
        label="Which events"
        value={kind()}
        onChange={(next) =>
          setSearch({ kind: next === 'all' ? undefined : next })
        }
        tabs={[
          { id: 'all', title: 'All', body: () => <AuditList /> },
          {
            id: 'builds',
            title: 'Builds',
            body: () => <AuditList category="builds" />,
          },
          {
            id: 'settings',
            title: 'Settings',
            body: () => <AuditList category="settings" />,
          },
          {
            id: 'access',
            title: 'Access',
            body: () => <AuditList category="access" />,
          },
        ]}
      />
    </Page>
  )
}
