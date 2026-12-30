# Running the reconciliation testbench (local is the default in v10)

The testbench is a client-side React app that calls your service **from the browser** and reports
pass/warn/fail per check (manifest validity, reconcile behaviour, suggest/preview/extend, CORS).
There is no server API to POST your URL to.

Decisive platform fact: TEI Publisher v10's CORS echoes the caller `Origin` only if it matches
`config:origin-whitelist`, which by default allows **only `localhost`/`127.0.0.1`**. Therefore:

- **Running the testbench locally is the default and recommended gate** — its origin
  (`http://localhost:3000`) is already whitelisted, so nothing security-relevant changes.
- The **hosted** testbench (`https://reconciliation-api.github.io`) is CORS-**blocked** unless you
  widen the whitelist; avoid unless you specifically need the canonical deployment.

Source: https://github.com/reconciliation-api/testbench

## Run it locally

```bash
git clone https://github.com/reconciliation-api/testbench.git
cd testbench && npm install
npm start          # dev server on http://localhost:3000
# or: npm run build && npx serve -s build
```

Then point it at your service root, `http://localhost:8080/exist/apps/<abbrev>/api/reconcile`, and
run the checks for the version under test. Check out / build the branch matching the spec version
when you need to distinguish 0.2 vs 1.0 behaviour. A human can eyeball the results, or automate
with the headless path below.

## Which protocol version a run actually validates

The bench does **not** have a version selector, and it sends **no** reconciliation-specific
`Accept` header. It derives the protocol version from the manifest it fetched: it loops the
manifest's own `versions` (1.0 bench) and keeps the **last** entry that validates against a schema
it knows, then drives only that version's checks. So:

- One run covers **one** version — the highest one the service advertises that the bench knows.
  A service advertising `["0.2", "1.0-draft"]` is therefore only exercised as 1.0-draft by the 1.0
  bench; the 0.2 checks need the separate 0.2 bench, pointed at an endpoint whose manifest is
  0.2-shaped.
- Because the bench sends no reconciliation `Accept`, a service that selects its representation
  by `Accept` (1.0-draft "Version Negotiation", reconciliation-api/specs #78) must expose some
  other way to ask for the older manifest when the 0.2 bench is used — here, `?version=0.2` on the
  endpoint URL. Worth verifying explicitly: the 0.2 bench should report the 0.2 schema as valid,
  not a 1.0 one.
- Conversely, a 1.0 run passing says nothing about 0.2 conformance. Treat "both benches green" as
  two separate gates.

## Driving both benches headlessly: `run-testbench-cypress.sh`

Both gates are driven by `scripts/run-testbench-cypress.sh` — it installs the driver spec
`assets/testbench-run.cy.js` into a generated-app checkout, runs it through Cypress, copies the
screenshots and the page text out, and removes the spec again. It types the endpoint into
`#endpointField`, waits for the bench's manifest to validate (a stale/wrong manifest renders an
`.alert-warning` naming the offending properties), then runs a name query and requires at least one
result.

```bash
# both benches, into the profile's own artifact tree
scripts/run-testbench-cypress.sh <checkout-dir> <profile>/doc/testbench-runs <yyyy-mm-dd>-<run name>
# -> result-<label>.txt (both versions' page text) + <label>-{1.0,0.2}-{manifest,match}.png
```

Prerequisites: the platform up, **both** bench dev servers running (`:3000` for 1.0 at
`/testbench/1.0`, `:3001` for 0.2 at `/testbench/0.2`), and Node 22. `APP_ABBREV` (default
`tp-reconc`), `EXISTDB_SERVER`, `ENDPOINT`, `BENCH_10_URL`/`BENCH_02_URL` and `KEEP_SPEC=1` adjust
it. The script appends `?version=0.2` for the 0.2 run for the reason described above, and ignores
the 0.2 bench's own `Failed to construct 'URL'` uncaught exception on initial render (its `utils.js`
builds a URL from the still-empty input).

For a one-off manual look, the same spec works interactively (`KEEP_SPEC=1`, then
`npx cypress open`), and the Suggest/Extend tabs can be driven from a copy of it.

## Optional: drive the local testbench headlessly with Playwright

Use only if you want the testbench's verdict captured automatically (most conformance is already
covered headlessly by the Cypress + JSON-Schema layer — see cypress-testing.md). Selectors are not
specified here on purpose; the testbench DOM can change, so inspect it first
(`npx playwright codegen http://localhost:3000`) and adapt.

```bash
npm i -D playwright && npx playwright install chromium
```

```js
// run-testbench.mjs — SKELETON. Verify selectors via codegen before trusting this.
import { chromium } from 'playwright';
const TESTBENCH = process.argv[2];   // http://localhost:3000 (checked out at 0.2 or 1.0)
const ENDPOINT  = process.argv[3];   // http://localhost:8080/exist/apps/<abbrev>/api/reconcile
const OUT       = process.argv[4] ?? 'testbench-result';

const browser = await chromium.launch();
const page = await browser.newPage();
page.on('console', m => console.log('[page]', m.text())); // surfaces fetch/CORS errors
await page.goto(TESTBENCH, { waitUntil: 'networkidle' });
// TODO (from codegen): fill the endpoint field and submit, e.g.
//   await page.getByRole('textbox').first().fill(ENDPOINT);
//   await page.getByRole('button', { name: /test|submit|go/i }).click();
await page.waitForLoadState('networkidle');
await page.screenshot({ path: `${OUT}.png`, fullPage: true });
await import('fs').then(fs => fs.writeFileSync(`${OUT}.txt`, await page.evaluate(() => document.body.innerText)));
await browser.close();
```

Treat a scrape failure as "inconclusive", not "pass". A failing fetch usually appears in the page
console as a CORS/network error — that's why the console is logged. Run it for **both** 0.2 and 1.0.

## Recommended combination

- Every iteration: Cypress API tests + JSON-Schema validation + `cors-check.sh` (fast, headless).
- Before "done": the **local** testbench for **both** 0.2 and 1.0 (human-reviewed or Playwright),
  plus one run against a freshly recreated container / `jinks update --all`.
