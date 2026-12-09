# web

The Oore web app: Solid 2.0, UI SDK parts and Solid Query. Read `DESIGN.md` at
the repository root before changing a screen.

```sh
make dev-demo       # the app on the demo dataset, port 3000
make dev-web        # against a daemon on 127.0.0.1:8787 (OORED_URL to change)
make lint-web test-web build-web   # lint, tests, build against the budget
```

## Layout

| Folder        | Holds                                                                                                                                                                                         |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/kit`     | The fifteen parts and the one stylesheet: Page, Section, Row, Table, State, Button, Menu, Field, Tabs, Sheet, Confirm, Notice, Empty, Steps, Log. Values a row may hold: Bad, Mono, Copy, Qr. |
| `src/shell`   | The sidebar, search, and the Notice for a state that blocks the whole app.                                                                                                                    |
| `src/data`    | The session, the typed client, the query cache and live events. Server data comes from `@oore/client/solid-query`; wrap generated options in `scoped()` so keys carry the active instance.    |
| `src/screens` | One file per route. Built from the kit only.                                                                                                                                                  |
| `src/demo`    | The demo dataset and the request handlers that answer the API in the browser.                                                                                                                 |

Every control is a UI SDK component, wrapped by the kit; lint fails on a
native control or a hand-written widget role anywhere in `src`
(`kit/sdk-controls`). Look in `node_modules/@ui-sdk/solid/package.json` for
the component before drawing anything a person presses or types into.

`tools` holds the lint plugins, the build check and `oore-web.js`, the
launcher that serves the built app in a release.

## Demo mode

`VITE_DEMO_MODE=true` answers the API in the browser from `src/demo`; this is
what demo.oore.build runs. A change to a screen changes the demo data with it,
so the change shows there. The production build must not contain the dataset;
the build check looks.

## Solid 2.0 notes

- JSX types come from `@solidjs/web`. Props are never destructured.
- A query's `data` is async: read it under a `<Loading>` boundary.
- ARIA booleans are strings (`aria-pressed="true"`).
- UI SDK docs ship in `node_modules/@ui-sdk/solid/docs/llms.txt`, Solid's in
  `node_modules/solid-js/CHEATSHEET.md`.
