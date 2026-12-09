# Oore web design

How the web app in `apps/web` looks and how a screen is built. The identity
(logo, colours, type, voice) is in `shared/brand/BRAND.md`. Decided in
[#1097](https://github.com/oore-ci/oore.build/issues/1097).

One flat surface. Everything is a row. Colour reports state and nothing else.

## The rules

One flat surface. Everything is a row. Colour reports state and nothing else.

1. No boxes. There is no card, panel or well; the only filled block is a log.
2. Screens write no `class`, no `style` and no HTML element except a link.
   Lint: `kit/no-class`, `kit/kit-only`.
3. The kit is closed: fifteen parts. `src/kit/kit.test.js` pins its exports.
   Every control in them is a UI SDK component (`@ui-sdk/solid`): a press is
   its `Button`, a text box its `Input`, a label its `FieldLabel` or `Label`,
   and so on. Nothing in the app writes a native `<button>`, `<input>`,
   `<label>` or other control, or a widget `role` by hand (`kit/sdk-controls`).
   Plain elements are for what the SDK has no component for: links, the
   table, state marks.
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

## Building a screen

- A screen is a `Page` with at most three `Section`s of `Row`s. Its title,
  one state line, a few facts and one lead action sit at the top; other
  actions go in the page menu.
- Forms are a `Sheet` of `Field`s. A destructive action asks through
  `Confirm`, which says what will be lost.
- A warning that must be read before acting is the page's amber state line.
- Sentences live in `src/data`, next to the rule that decides when they show,
  so they can be tested. A screen holds labels.
- Light, dark and system appearance all work; every colour is a token.
- Phones: a row's trailing text drops under its title, a trailing button
  stays on the right.

## Adding to the kit

A screen that cannot be built from the kit is a reason to change the kit, in
its own change: add the part, add its name to `kit.test.js`, and say in the
pull request why the existing parts were not enough. Field kinds still to
come, each with the first screen that needs it: multi, file and dates.

## Checking a change

Run the demo (`make dev-demo`) and walk the changed screen on a desktop and a
phone width, in light and dark, with the browser console open: Solid's
development warnings are bugs. `make validate-frontend` runs the lint rules,
the tests and the build check.
