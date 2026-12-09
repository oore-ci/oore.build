# web-next

The Solid 2.0 rebuild of the Oore web app, proposed in
[#1097](https://github.com/oore-ci/oore.build/issues/1097). It lands beside
`apps/web` one step at a time and replaces it in the last step. Until then
nothing ships from this folder.

```sh
make dev-web-next-demo   # the app on the demo dataset, port 3100
make dev-web-next        # against a daemon on 127.0.0.1:8787 (OORED_URL to change)
make validate-web-next   # lint, tests, build, budget
```

## The rules

One flat surface. Everything is a row. Colour reports state and nothing else.

1. No boxes. There is no card, panel or well; the only filled block is a log.
2. Screens write no `class`, no `style` and no HTML element except a link.
   Lint: `kit/no-class`, `kit/kit-only`.
3. The kit is closed: fifteen parts. `src/kit/kit.test.js` pins its exports.
4. No helper text. No part has a hint, description or subtitle prop, and a
   string of more than eight words fails lint (`kit/no-prose`), outside a
   confirm's consequence and an empty line.
5. Colour is for failed (red) and needs you (amber). Buttons are ink. Every
   colour is a token in `kit.css`; the kit test fails on any other.
6. At most three sections in a route or tab (`kit/max-sections`).
7. Nothing renders empty: a section with no rows is not drawn, and a link in
   `shell/places.ts` arrives with its screen.
8. A budget, in `budget.json`: the runtime dependencies allowed, the script a
   first paint may download, the size of the one stylesheet.
   `tools/check-build.ts` fails the build that breaks it.

## Layout

| Folder        | Holds                                                                                                                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/kit`     | The fifteen parts and the one stylesheet: Page, Section, Row, Table, State, Button, Menu, Field, Tabs, Sheet, Confirm, Notice, Empty, Steps, Log. Values a row may hold: Bad, Mono, Copy.  |
| `src/shell`   | The sidebar, search, and the Notice for a state that blocks the whole app.                                                                                                                 |
| `src/data`    | The session, the typed client, the query cache and live events. Server data comes from `@oore/client/solid-query`; wrap generated options in `scoped()` so keys carry the active instance. |
| `src/screens` | One file per route. Built from the kit only.                                                                                                                                               |
| `tools`       | The lint plugin and the build check.                                                                                                                                                       |

## Adding to the kit

A screen that cannot be built from the kit is a reason to change the kit, in
its own change: add the part, add its name to `kit.test.js`, and say in the
pull request why the existing parts were not enough. Field kinds still to
come, each with the first screen that needs it: multi, file, dates, and a
searchable select. The QR value arrives the same way.

## Demo mode

`VITE_DEMO_MODE=true` answers the API in the browser from the dataset in
`apps/web/src/demo`, reached through the `web-src/` alias until the cutover
moves it here. The production build must not contain it; the build check
looks.

## Solid 2.0 notes

- JSX types come from `@solidjs/web`. Props are never destructured.
- A query's `data` is async: read it under a `<Loading>` boundary.
- ARIA booleans are strings (`aria-pressed="true"`).
- UI SDK docs ship in `node_modules/@ui-sdk/solid/docs/llms.txt`, Solid's in
  `node_modules/solid-js/CHEATSHEET.md`.
