# Vendored PDF writer

PDF output is built with [pdf-lib](https://github.com/Hopding/pdf-lib) 1.17.1 and [@pdf-lib/fontkit](https://github.com/Hopding/fontkit) 1.1.1. Fontkit inflates its tables with [pako](https://github.com/nodeca/pako) 2.1.0.

- pdf-lib license: MIT (see `LICENSE.md`)
- fontkit license: MIT (see `LICENSE-fontkit`). The npm tarball does not ship a license file; the notice matches the package metadata (`license: MIT`, author Andrew Dillon).
- pako license: MIT (see `LICENSE-pako`)

`pdf-lib.esm.js` is `dist/pdf-lib.esm.min.js` with the source-map comment removed so the static site does not request a missing map. `fontkit.js` is `dist/fontkit.es.min.js` with its bare `pako` import pointed at `./pako.js`, which is `dist/pako.esm.mjs`. No other dependencies are rewritten. Text is subset from Liberation Sans in `../pdfjs/standard_fonts/`.
