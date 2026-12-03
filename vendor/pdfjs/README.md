# Vendored PDF.js

PDF input is read with the legacy build of [PDF.js](https://github.com/mozilla/pdf.js) (`pdfjs-dist`).

- Package: https://www.npmjs.com/package/pdfjs-dist
- Version: 6.5.438
- License: Apache-2.0 (see `LICENSE`)
- Files: `pdf.min.js` and `pdf.worker.min.js` are the legacy `build/pdf.min.mjs` and `build/pdf.worker.min.mjs` bundles, renamed to `.js` so GitHub Pages serves them as JavaScript modules. `cmaps/`, `standard_fonts/`, `wasm/`, and `iccs/` are the matching data files from the same package.

The legacy build is the one PDF.js documents for Node, and it is the same build the page loads in the browser. The converter imports the worker module on the main thread (and inside its own Web Worker) so PDF.js uses its in-process message handler. That avoids a second nested worker, which is unreliable from a module worker on a static host.

`standard_fonts/` includes Liberation Sans, used both by PDF.js and by PDF output. Those font files keep the license in `standard_fonts/LICENSE_LIBERATION`.
