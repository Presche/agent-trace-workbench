# Preview Handoff

Review a web app change in one offline HTML file. Preview Handoff opens the same page in two static builds, checks the expected text and highlights the pixels that changed. Each screenshot carries its build fingerprint. The person reading the report only needs a browser.

### Compare screenshots you already have

Download [the standalone screenshot comparison page](image-review.html?raw=1) and open it in your browser. Select or drop a before PNG and an after PNG of the same dimensions. The page shows the originals and the number and location of changed pixels. Use **Download overlay PNG** to share the highlighted area. All image processing happens locally.

The browser tool and the build checker share their RGB comparison code. After changing the client or template, rebuild the standalone page with `node experiments/preview-handoff/build-image-review.mjs`.

### Try a regression

The example checkout once showed an order ready for review. After a change, it displays an empty cart. Run this command from the repository root using Node.js 22 or newer and an installed Edge, Chrome or Chromium browser.

```sh
node experiments/preview-handoff/preview.mjs --baseline-site experiments/preview-handoff/demo --site experiments/preview-handoff/demo-regression --output comparison.html --selector h1 --expect "Review your order"
```

Open `comparison.html`. The expected exit code is 1. Switching the two directories and choosing a fresh output filename reports **Newly passing** and exits 0. Supply `--baseline-commit` and `--commit` to record the revisions you built.

The report embeds both screenshots and highlights changed pixels on the candidate. Counts refer to exact pixel changes in the captured viewport. Fonts, animation and timing can also change pixels. The exit code follows the candidate's page check. A difference in color or layout is available for visual review even when the page text passes.

The default viewport is 1280 × 800. Use `--viewport 390x844` to check a narrow layout in both builds. This sets the browser viewport in CSS pixels with a device scale factor of 1. Download and open the [example report](example-comparison.html?raw=1) to inspect the captured differences.

### Check one build

For a single build, omit `--baseline-site`. The CLI checks standard browser installation locations. Use `--browser` to choose an executable or set `PREVIEW_BROWSER` for repeated runs.

```powershell
$edge = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
node experiments/preview-handoff/preview.mjs `
  --site experiments/preview-handoff/demo `
  --browser "$edge" `
  --output preview-report.html `
  --selector h1 `
  --expect "Review your order"
```

Open `preview-report.html`. Use a different output filename and expect `No matching order` to see the failed check. Each completed check writes a report. The command exits with code 1 on a failed check and 2 when the capture or report cannot be produced. It never overwrites an existing report.

To try a project, build it separately and select its static output directory. Supply `--path` for a different page and optionally `--commit` to record the revision you built. The fingerprint is based on filenames and file contents. The report includes the tested page's screenshot, chosen text and observed text. Check these fields before sharing the report.

The experiment checks one page by CSS selector and literal text. The document must return a successful HTTP status with no observed uncaught page exceptions. Use a trusted static build. The tool serves a snapshot on loopback in a temporary browser profile and restricts browser network requests. It does not provide an operating system sandbox. External APIs and server-rendered routes are outside this first experiment.

Set `PREVIEW_BROWSER` to the executable path to run the browser integration test with `node --test experiments/preview-handoff/preview.test.mjs`.
