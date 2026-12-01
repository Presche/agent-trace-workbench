# Preview Handoff

Open a teammate's build review as a single offline HTML file. The report shows a literal text check and a screenshot from the same browser visit. Compare the build fingerprint to make sure you reproduced the same static files.

Use Node.js 22 or newer and an installed Chromium browser. On Windows with Microsoft Edge, run this from the repository root.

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
