# ebook_converter

**Use it here: [https://vicholz.github.io/ebook_converter/](https://vicholz.github.io/ebook_converter/)**

Browser-only converter for **EPUB**, **MOBI** (also PRC / AZW), **AZW3**, **PDF**, **CBZ**, and **CBR**. Pick an output of Kindle **AZW3**, **EPUB**, older Kindle **MOBI**, or **PDF**. Drop one file or a whole stack. Conversion happens in this tab with WebAssembly. Nothing is uploaded.

## Features

- Output format picker: AZW3, EPUB, MOBI, or PDF. AZW3 stays the default
- DRM-free AZW3 can be converted to EPUB, MOBI, or PDF, and the other way around where the engine supports it
- PDF input keeps the title and author when the file has them, plus paragraphs, headings inferred from text size, and embedded pictures. Image-only pages become pictures. There is no OCR
- PDF output is a reflowed document with chapters, headings, paragraphs, and embedded images, including one picture per comic page
- Bulk queue: add many ebooks or comics, convert them one after another
- Per-file download plus **Download all as ZIP**
- Cover images, chapter lists, and embedded pictures are kept when the destination format can hold them
- CBZ and CBR comics become one page per image, with the first page used as the cover
- DRM-free files only — encrypted Kindle books, Adobe DRM EPUBs, and password-protected comics will fail
- Works from any static web server, including GitHub Pages. There is no upload service

## Run locally

Any static file server is enough. From this directory:

```bash
python3 -m http.server 8000
```

Then open [http://localhost:8000](http://localhost:8000). Opening `index.html` as a `file://` URL will not load the converter.

Check the converters with:

```bash
node --test tests/convert.test.mjs tests/pdf.test.mjs
node tests/browser.mjs
```

The browser script needs Chrome. It converts a CBZ fixture to AZW3, EPUB, MOBI, and PDF, checks a text PDF round trip, and checks the format picker.

## How it works

The UI is vanilla HTML, CSS, and JavaScript. A Web Worker loads a vendored [boko](https://github.com/zacharydenton/boko) WASM module. boko reads EPUB, AZW3, MOBI, and KFX, and writes AZW3 and EPUB. It does not write MOBI or PDF. MOBI output is a MOBI6 PalmDB built in this page from the book’s EPUB form: metadata, a table of contents, PalmDOC-compressed HTML, and JPEG, PNG, or GIF images. PDF output is built the same way with vendored [pdf-lib](https://github.com/Hopding/pdf-lib) and Liberation Sans, so the file can hold more than the WinAnsi Latin set.

PDF input is read with vendored [PDF.js](https://github.com/mozilla/pdf.js). Text is grouped into lines, paragraphs, and headings, bookmarks become chapter titles when the PDF has them, and embedded page images are kept. That becomes an EPUB, then the selected output. Choosing PDF for a file that is already a PDF keeps the original bytes.

CBZ (ZIP) and CBR (RAR) comics are unpacked in the browser with vendored [libarchive](https://github.com/ofk/libarchive-wasm), turned into a page-by-page EPUB, then converted to the selected output. JPEG, PNG, and GIF pages are kept; WebP, BMP, and AVIF pages are re-encoded as JPEG. Bulk ZIP files are built in the browser with uncompressed (STORE) zip records.

Choosing EPUB for a file that is already an EPUB keeps the original bytes. Every other selected output is a newly built file, except PDF input converted to PDF, which also keeps the original bytes.

## Limits

- DRM is not removed. Amazon-encrypted AZW3/MOBI/KFX and Adobe-encrypted EPUB fail with an error.
- MOBI output is the older MOBI6 format used by early Kindles. It keeps the title, authors, language, cover, chapter list, basic headings and paragraphs, and embedded JPEG/PNG/GIF images. It does not keep CSS, fixed-layout pages, or embedded fonts. AZW3 remains the fuller Kindle format.
- PDF output is reflowed. It keeps headings, paragraphs, bold and italic, pictures, and chapter bookmarks. It does not keep the source page geometry, CSS, fixed layout, or embedded fonts. Text is drawn with Liberation Sans. Characters outside that font, including most CJK, are replaced.
- PDF input uses the text layer. Scanned pages that contain images are turned into pictures. A PDF with neither text nor images fails with a clear message. This page does not run OCR, and it does not reconstruct multi-column pages perfectly.
- Password-protected PDFs fail. The converter does not ask for a password.
- KFX can be read by the engine, but this page does not offer KFX as an output or as a file you can drop in.
- Very large comics and PDFs are capped at 2000 pages.

## License

GPL-3.0-or-later, because the conversion engine is boko (GPL-3.0-or-later). The comic unpacker is libarchive-wasm (MIT) with libarchive (BSD-2-Clause). PDF reading is PDF.js (Apache-2.0). PDF writing is pdf-lib (MIT) with @pdf-lib/fontkit (MIT) and pako (MIT). Liberation Sans, shipped for PDF text, stays under its own license in `vendor/pdfjs/standard_fonts/`. See `LICENSE`, `vendor/boko/`, `vendor/libarchive/`, `vendor/pdfjs/`, and `vendor/pdf-lib/`.
