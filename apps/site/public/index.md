---
title: Oore CI | Your Mac mini is a Flutter CI server
description: Open-source, self-hosted CI for Flutter teams. Build, sign and ship to testers, Google Play and the App Store on Macs you own, with no per-minute bill.
canonical: https://oore.build/
---

# Your Mac mini is a Flutter CI server

Build, sign and ship to testers, Google Play and the App Store on hardware you own. No per-minute bill, and your signing keys stay on your Macs.

- Open source, MIT licensed
- Public alpha
- Android, iOS and macOS targets
- GitHub, GitLab and local Git sources

[Install Oore](#install) · [Try the live demo](https://demo.oore.build) · [Read the documentation](https://docs.oore.build)

## Why teams pick Oore

1. **Built at Zerodha.** Made by the team behind India's largest stockbroker and used there to build its Flutter apps on its own Macs.
2. **Signing keys stay on your Mac.** Keystores and certificates live in Oore. The runner injects them at build time, so nothing is committed to the repo.
3. **One tool from commit to store.** Builds, tester installs, environments with approvals, staged rollouts and Apple review status, in one place.

## Cost: stop paying for macOS by the minute

A team running 20 iOS builds a day at 15 minutes each, 22 working days a month, uses about 6,600 macOS minutes a month.

| Option                                                                            | Monthly cost for 6,600 macOS minutes |
| --------------------------------------------------------------------------------- | ------------------------------------ |
| Codemagic, $0.095/min on an M2 Mac, capped by the $3,990/year unlimited team plan | about $333                           |
| GitHub Actions, hosted Mac at $0.062/min                                          | about $409                           |
| Xcode Cloud, 250-hour plan (Apple platforms only)                                 | $99.99                               |
| Oore on one Mac mini                                                              | the Mac, once                        |

An $899 Mac mini running Oore pays for itself in about 2.7 months against the cheaper of Codemagic and GitHub Actions. The calculator on the page assumes each Mac builds 12 hours a working day, one build at a time. Hardware only: power, your time and Apple's developer fee are not counted. Prices checked December 2026 from [Codemagic pricing](https://docs.codemagic.io/billing/pricing/), [GitHub Actions runner pricing](https://docs.github.com/en/billing/reference/actions-runner-pricing) and [Xcode Cloud plans](https://developer.apple.com/xcode-cloud/get-started).

## How it compares

| Tool           | Where builds run                                    | macOS cost                                        | Platforms                                            | Source           |
| -------------- | --------------------------------------------------- | ------------------------------------------------- | ---------------------------------------------------- | ---------------- |
| Oore           | Your Macs, directly or in VMs                       | Free. You buy the Mac once                        | Android, iOS and macOS in one pipeline               | Open source, MIT |
| Codemagic      | Codemagic's cloud                                   | $0.095/min on an M2 Mac, or $3,990/year unlimited | Android, iOS, macOS and more                         | Closed           |
| GitHub Actions | GitHub's cloud, or a self-hosted runner on your Mac | $0.062/min on a hosted Mac                        | Any, with signing and store upload scripts you write | Runner only      |
| Xcode Cloud    | Apple's cloud                                       | 25 hours a month free, then from $49.99/month     | Apple platforms only                                 | Closed           |

A self-hosted GitHub Actions runner gives you the machine. You still write the signing, tester installs, store uploads and rollouts yourself. Oore is those parts. How Oore runs repository code and handles signing is in the [runner trust model](https://docs.oore.build/concepts/runner-trust).

## Everything between git push and the store, in one tool

What you would otherwise glue together from hosted runners, fastlane and a tester portal. Oore works without fastlane, and alongside it if you already use it.

- **Pipelines live in the repo.** A `.oore.yaml` file names your workflows. Pushes and pull requests fan out to every workflow they trigger, and PR checks report app size. [Pipeline files](https://docs.oore.build/build/pipelines/oore-yaml)
- **Sign once per project.** Keep Android keystores and iOS certificates in the project signing library and let each workflow sign by name. [Signing library](https://docs.oore.build/build/sign/project-library)
- **Testers install from the browser.** QA signs in on their phone and installs the latest build: Android directly, registered iPhones from Safari or Chrome, with no TestFlight wait. Feedback lands on the build. [Testers](https://docs.oore.build/build/distribute/testers)
- **Ship to Play and the App Store.** Promote a build from internal to beta to production with approvers per environment. Set rollouts to an exact percentage and see review status. [Environments](https://docs.oore.build/build/distribute/environments)
- **Scale out on your own Macs.** Run several builds at once on one Mac, add runners on other Macs, and isolate builds in VMs that start from a warm image per project (two VMs per Mac, Apple's limit). [VM isolation](https://docs.oore.build/operate/runners/vm-isolation)
- **CI your coding agent can drive.** The `oore` CLI has stable exit codes and JSON output, and an MCP server in preview. Agents can start a build, read why it failed and try again. [Automate](https://docs.oore.build/build/automate)

Releases: internal, beta and production on Google Play, TestFlight and the App Store; approvers per environment; staged rollouts to an exact percentage, which on Google Play rise on schedule and halt if the crash rate passes your threshold; store refusals and Apple review status shown on the release.

## Install

Start with one Mac. The script installs the `oore` CLI. Then `oore install` sets up the daemon, the runner and the web UI, and continues into guided setup.

```sh
curl -fsSL https://oore.build/install | bash
oore install
```

Needs a Mac with admin access, Xcode and Flutter. Alpha means APIs, config formats and CLI flags can still change in 0.1.x.

[Installation guide](https://docs.oore.build/start/install) · [Known limitations](https://docs.oore.build/reference/known-limitations) · [GitHub](https://github.com/oore-ci/oore.build)
