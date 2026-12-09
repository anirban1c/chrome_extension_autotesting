# Site Autotester

[![Release](https://github.com/anirban1c/chrome_extension_autotesting/actions/workflows/release.yml/badge.svg?branch=main)](https://github.com/anirban1c/chrome_extension_autotesting/actions/workflows/release.yml)
[![Latest release](https://img.shields.io/github/v/tag/anirban1c/chrome_extension_autotesting?sort=semver&label=release)](https://github.com/anirban1c/chrome_extension_autotesting/tags)
[![Manifest version](https://img.shields.io/github/manifest-json/v/anirban1c/chrome_extension_autotesting?label=manifest)](manifest.json)
[![Chrome](https://img.shields.io/badge/Chrome-116%2B-4285F4?logo=googlechrome&logoColor=white)](https://www.google.com/chrome/)
[![License: LGPL v3+](https://img.shields.io/badge/license-LGPL--3.0--or--later-blue)](LICENSE)

> [!CAUTION]
> **Use at your own risk. This is an experiment, not a product.** It was built as an exercise in finding good uses of Claude, and much of the code is AI-generated. It has not had an independent security review, and it comes with **no warranty** (see [License](#license)).
>
> **Do not use it with sensitive data or against production systems.** In particular:
> - The extension can read and change **every site you visit** (`<all_urls>`) and runs tests in your real browser session, with your logged-in cookies. A test can click, submit forms and change data on any site it opens.
> - Recorded values other than passwords, one-time codes and card numbers (usernames, emails, search terms and so on) are **saved as plain text** in your Chrome profile and included in exports.
> - **Save values for scheduled runs** stores variable values, including passwords, **unencrypted** in your Chrome profile.
> - Screenshots and videos capture whatever the page shows. Blurring covers variable values in text and fields only, not values inside images or canvas, or values that are not variables.
> - Publishing sends tests, and the variable values you choose, to Splunk Observability Cloud with your API token.
>
> Use test accounts, test data and non-production environments. Review exports before you share them.

Inspired by the [New Relic Synthetics Recorder Chrome extension](https://newrelic.com/blog/dem/efficiently-generate-synthetic-monitors-with-the-synthetics-recorder-chrome-extension). This project is independent and is not affiliated with or endorsed by New Relic or Splunk.

A Chrome extension (Manifest V3, no build step) that records, runs and reports browser tests, and publishes them as **Splunk Observability Cloud Synthetics browser tests**. Tests use Splunk's step vocabulary and selector model, so what you run locally is what Splunk runs. It sends no data anywhere except to the Splunk API, and only when you publish.

## Install
1. Open `chrome://extensions` and turn on Developer mode.
2. Choose **Load unpacked** and select this folder. From Windows with WSL, use the `\\wsl$\...` path or a copy of the folder.
3. Click the extension icon to open the side panel (Chrome 116+).

## Use
1. **New**, then enter a name and start URL.
2. Add steps by hand, or press **Record**, use the site, and press **Stop recording**. An empty start URL records the active tab.
3. Add assertions, for example `Assert text contains` after a login. Without one, a login test only proves the button could be clicked.
4. Fill in any variables and press **Run test**. Keep the panel open and the test tab in front; closing the panel aborts the run.
5. **Export HTML** or **Export JSON** for the report. Earlier runs are under **History**. A failed step ends the run and takes a screenshot.
6. Choose under **Video** whether a run keeps a video (see Video).

## Video
**Record video** records the test tab while a test runs. It works for manual and scheduled runs.
- **Off**: no video.
- **Keep when the run does not pass**: kept for failed, stopped and errored runs. This is the default for new tests.
- **Always keep**: every run keeps its video.

Tests saved before this setting existed, and imported files without it, use Off.

Videos are made as small as possible: about two frames a second, at most 960 px wide, encoded as VP9 WebM at a low bitrate. A still page adds almost nothing. The last frame is held briefly at the end. A short run is a few KB, and a minute is usually well under 1 MB.

The video is attached to the report:
- It plays in the panel.
- It is embedded in **Export HTML**.
- It is included in **Export JSON** as a `data:video/webm;base64,…` value.
- **Download video** saves the `.webm` file.

Videos are kept in History, in your Chrome profile.

Scheduled runs encode their video in an offscreen document, which needs the `offscreen` permission. After updating the extension, reload it in `chrome://extensions`. If you load a copy of the folder, update the copy too.

As in screenshots, variable values are blurred where the page shows them as text or in fields. A frame is left out when they cannot be hidden, for example while a page loads. Frames are taken only while the test tab is the front tab of its window. A covered or minimised window can give stale or missing frames.

## Steps and selectors
Steps are Splunk browser-test steps: `go_to_url`, `click_element`, `enter_value`, `select_option` (by text, value or index), `accept_alert`, `wait`, `run_javascript`, `store_variable_from_element`, `store_variable_from_javascript`, `assert_element_present` / `not_present` / `visible` / `not_visible`, and `assert_text_present` / `not_present` (text anywhere on the page). Each step has an optional name, which becomes its name in Splunk. **Wait for navigation** makes the step wait for the page load it starts. The recorder sets it on clicks that load a page.

Element steps have an ordered list of up to 10 selectors. Each selector is `id`, `name`, `css`, `xpath`, `link` (exact link text) or `jspath`. The first selector that matches is used, as in Splunk. A run that matched a later selector says so in the report. Use **◎** to see how many elements a selector matches in the active tab.

The recorder follows Splunk Lantern's [Selectors for multi-step browser tests](https://lantern.splunk.com/Observability_Use_Cases/Understand_Journeys/Running_Synthetic_browser_tests/Selectors_for_multi-step_browser_tests). It records, in order:
- Stable ids.
- Test and ARIA attributes, such as `button[aria-label="Sign in"]` or `a[data-testid="header_CTA-text"]`.
- `name`, placeholder and title attributes.
- Link text.
- XPath that combines attributes, `starts-with(@id,'checkInDate')` for ids with a generated suffix, or an exact label match.
- For elements inside an open shadow root, a `jspath` such as `document.querySelector("app-login").shadowRoot.querySelector("a")`.

Generated ids and class names (`ember123`, `:r1:`, `css-1x2y3z`) and absolute paths are never used. When nothing stable exists, the recorder falls back to a short path anchored at the nearest stable ancestor. A path with no such anchor is marked fragile, with a dashed outline. Replace it before publishing.

Variables:
- `{{custom.name}}` refers to a value stored earlier in the run by a `store_variable_*` step.
- `{{name}}` and `{{env.name}}` are your variables (see Secrets).

To dismiss a popup that may or may not appear, use a `run_javascript` step such as `if(document.querySelector('button[data-click="close"]')){document.querySelector('button[data-click="close"]').click();}`.

Tests saved by version 0.1 are upgraded automatically: `text=Label` becomes an XPath and link selector, and `Assert text contains` becomes a page-wide `assert_text_present`.

## Publish to Splunk Synthetics
1. **Splunk settings**: choose your realm, such as `us1`, and paste an **org access token with the API permission**. Your Splunk user needs the admin or power role.
   - **Save and test connection** lists the available locations.
   - The token stays in memory until the browser closes. With **Remember**, it is also stored unencrypted in your Chrome profile. Only extension pages can read it.
   - The token is never exported or put in reports. **Forget** removes it.
2. In a test, under **Publish to Splunk Synthetics**:
   - **Load locations and devices**.
   - Choose locations, a device and a frequency.
   - Choose **Active** if Splunk should run the test on its schedule.
3. **Preview JSON** shows the exact request body and any warnings. **Publish** first calls Splunk's validate endpoint, then creates the test. Later publishes update the same Splunk test, or create it again if it was deleted in Splunk.

Notes:
- The start URL becomes the first `go_to_url` step.
- `{{name}}` is published as `{{env.name}}`, a Splunk **global variable**. Values never leave your browser. Create the listed global variables in Synthetics first, and mark secrets as hidden.
- Splunk's public locations cannot reach `localhost` or private networks. Use a private location for those.
- Exported test files keep the publish settings, but not the Splunk test id.
- The API is `https://api.{realm}.signalfx.com/v2/synthetics`. **Custom API URL** lets you override it.

## Schedule
Tick **Run on a schedule** on a test and choose weekdays and a local time. Each run opens a separate window and closes it afterwards; closing that window early fails the run. Results appear under **History** (the last 20 runs per test, manual and scheduled).

- Chrome must be running and the computer awake. A run more than 10 minutes late is recorded as `missed` and not run. A run cut off by Chrome stopping is recorded as `interrupted`.
- Runs never overlap: scheduled runs wait for manual runs and recordings.
- Runs share your login session, so a scheduled logout logs you out of that site too.
- A covered or minimised window, or a locked screen, can slow the page or prevent a screenshot.
- Exported files leave out the schedule.

## Secrets
Use `{{name}}` in a value. Variable values belong to one test, stay in memory until the browser closes (unless you save them, below), are redacted from reports, and are blurred in screenshots where the page shows them as text or in fields (not inside images or canvas). Very short values may over-redact. Recorded password, one-time-code and card fields become variables automatically. **Other recorded values, such as usernames, are saved as plain text and exported**; replace them with variables if they are sensitive.

**Save values for scheduled runs** keeps a test's values unencrypted in your Chrome profile, so scheduled runs work after a restart. It is off by default; use test accounts. Turning it off or deleting the test removes them.

## Limits
- Events are synthetic: sites that require trusted input may ignore them.
- No iframes, closed shadow DOM, file uploads, multi-selects or CAPTCHAs. New tabs opened by a site are not followed.
- `run_javascript` and `store_variable_from_javascript` run in the page. Sites whose Content Security Policy forbids `eval` block them locally, although Splunk can still run them.
- Locally, `jspath` supports only `document.querySelector(...)`, `.querySelectorAll(...)[n]` and `.shadowRoot` chains. Splunk evaluates any expression.
- `accept_alert` accepts `alert`, `confirm` and `prompt` dialogs opened by a step's action. Dialogs opened while a page loads are not caught locally.
- `chrome://` and Web Store pages cannot be tested.
- Recording misses typed-URL navigation and clicks made before a page is ready.
- Runs use the current browser session, so begin login tests logged out.
- HTTP error pages count as loaded; assert on their content.

## Development
`npm install`, `npm test` (unit), `npx playwright install chromium` once, then `npm run test:e2e`.

## Releasing
Every push to `main` runs `.github/workflows/release.yml`:

1. **test**: unit tests.
2. **security-scan**: Semgrep SAST (`p/javascript`, `p/security-audit`, `p/xss`). Results go to GitHub code scanning and a Markdown report (`security-report` artifact and run summary). Any ERROR finding stops the release (`SEMGREP_FAIL_ON` sets the threshold).
3. **version**: next semver from [Conventional Commits](https://www.conventionalcommits.org/) since the last `v*` tag: `fix:`/`perf:` → patch, `feat:` → minor, `feat!:` or `BREAKING CHANGE:` → major. No such commits, no release.
4. **package**: stamps the version into `manifest.json`/`package.json` and zips the shipped files.
5. **publish**: waits for approval on the `chrome-web-store` environment, uploads and publishes to the Chrome Web Store, then commits the version bump and pushes tag `vX.Y.Z`.

Run it locally: `node scripts/next-version.mjs`, `node scripts/package.mjs 0.3.0` (stamps files in place; `git checkout -- manifest.json package.json package-lock.json` to undo).

One-time setup:
- Upload the first version by hand in the Chrome Web Store developer dashboard to get the extension ID.
- Create OAuth credentials and a refresh token for the Chrome Web Store API ([guide](https://github.com/fregante/chrome-webstore-upload-keys)).
- In GitHub → Settings → Environments, create `chrome-web-store` with **required reviewers**, the variable `CWS_EXTENSION_ID`, and secrets `CWS_PUBLISHER_ID`, `CWS_CLIENT_ID`, `CWS_CLIENT_SECRET`, `CWS_REFRESH_TOKEN`.
- If `main` is protected, let GitHub Actions push to it (for the release commit and tag).

## Versions
Versions follow [semantic versioning](https://semver.org/) and are cut by the release pipeline (see [Releasing](#releasing)). Each release is tagged `vX.Y.Z`; the [tags](https://github.com/anirban1c/chrome_extension_autotesting/tags) list every version, and the version in `manifest.json` is the one Chrome shows in `chrome://extensions`.

| Version | Notes |
|---|---|
| 0.2.0 | Splunk Synthetics-native tests, publishing to Splunk Observability Cloud, and run videos. Last version before the release pipeline. |
| 0.1.0 | First version: record, run, schedule and report browser tests. |

## License
Copyright (C) 2026 anirban1c

This program is free software: you can redistribute it and/or modify it under the terms of the GNU Lesser General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.

This program is distributed in the hope that it will be useful, but **WITHOUT ANY WARRANTY**; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU Lesser General Public License for more details.

The license texts are in [LICENSE](LICENSE) (LGPL v3) and [COPYING](COPYING) (GPL v3, which the LGPL builds on).
