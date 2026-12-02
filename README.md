# Site Autotester

A Chrome extension (Manifest V3, no build step) that records and runs test steps on a website and reports the results. It sends no data to any server of its own.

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

Selectors are CSS, or `text=Log out` for an exact button/link label. If several elements match, the first visible one is used.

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
- `chrome://` and Web Store pages cannot be tested.
- Recording misses typed-URL navigation and clicks made before a page is ready.
- Runs use the current browser session, so begin login tests logged out.
- HTTP error pages count as loaded; assert on their content.

## Development
`npm install`, `npm test` (unit), `npx playwright install chromium` once, then `npm run test:e2e`.
