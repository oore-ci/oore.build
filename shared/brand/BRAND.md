# Oore brand

The settled identity for Oore. It applies to the web app, the site, the docs,
the README, and anything else that carries the name. Decided in
[#1098](https://github.com/oore-ci/oore.build/issues/1098).

## Logo

The name is the logo. The word is `oore`, and its two o's are the mark: an open
ring for the source and a solid disc for the build that came out of it.

| File                                                               | Use                                                         |
| ------------------------------------------------------------------ | ----------------------------------------------------------- |
| `wordmark.svg`, `wordmark-dark.svg`                                | The logo. Use it wherever there is room for the word.       |
| `mark.svg`                                                         | The two o's alone, where the word does not fit.             |
| `logo.svg`                                                         | Favicon. Follows the browser's light or dark scheme.        |
| `favicon.ico`, `logo192.png`, `logo512.png`, `logo-avatar-192.png` | Icons on an ink tile, for places that need a filled square. |
| `og-image.png`                                                     | Social card.                                                |

In product code, draw the wordmark inline so it takes the text colour
(`Wordmark` in `apps/web/src/shell`).

- The logo is ink on a light ground or near-white on a dark ground. It is never
  tinted.
- Keep clear space of one o around it.
- Do not put another symbol next to the wordmark, and do not set the name in a
  font next to the mark.
- The wordmark is drawn, not typed. Do not rebuild it from a font.

## Colour

Oore has no brand hue. Colour appears only to report state.

| Role                               | Light     | Dark      |
| ---------------------------------- | --------- | --------- |
| Ground                             | `#FFFFFF` | `#121212` |
| Ink (text, primary buttons, links) | `#171717` | `#F2F2F2` |
| Muted text                         | `#6B6B6B` | `#A3A3A3` |
| Line                               | `#E5E5E5` | `#2A2A2A` |
| Failed                             | `#C4281C` | `#FF7A6B` |
| Needs you                          | `#9A5B00` | `#F0B14A` |

The product tokens live in `apps/web/src/kit/kit.css`. Red and amber never
decorate; they mean failed and needs you.

## Type

- DM Sans for interface and marketing text.
- JetBrains Mono for commands, logs, hashes, and other machine data.

## Name

- The product is Oore. Capital O in sentences.
- Commands are lowercase: `oore`, `oored`, `oore-runner`.
- The line next to the name: Flutter CI on your own machines.

## Voice

- Plain. Words a new teammate knows. No slogans and no exclamation marks.
- Concrete. A number, a file, or a command instead of an adjective.
- Yours. Your machines, your keys, your builds. Oore is the tool, never the hero.
- Honest. Say what failed and what to do next. Say alpha when it is alpha.

| Write                                                        | Not                             |
| ------------------------------------------------------------ | ------------------------------- |
| Your Mac mini is a Flutter CI server.                        | Supercharge your mobile DevOps. |
| Signing certificate expired on 3 December. Upload a new one. | Oops! Something went wrong.     |
| Start build                                                  | Kick off a new pipeline run now |
