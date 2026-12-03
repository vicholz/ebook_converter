import { buildZipBytes } from './zip.js';
import { encodePng } from './png.js';

const MAX_PAGES = 2000;
const MAX_EDGE = 2560;
const encoder = new TextEncoder();

let pdfjsPromise = null;

function ensureDocumentShim() {
  if (typeof globalThis.document !== 'undefined') return;
  const element = () => ({
    style: {},
    sheet: { insertRule() {} },
    setAttribute() {},
    appendChild() {},
    removeChild() {},
    addEventListener() {},
    removeEventListener() {},
  });
  globalThis.document = {
    currentScript: null,
    documentElement: element(),
    head: element(),
    body: element(),
    createElement: element,
    createElementNS: element,
    fonts: { add() {}, ready: Promise.resolve() },
  };
}

function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = (async () => {
      ensureDocumentShim();
      await import('../vendor/pdfjs/pdf.worker.min.js');
      return import('../vendor/pdfjs/pdf.min.js');
    })();
  }
  return pdfjsPromise;
}

function assetUrl(path) {
  return new URL(path, import.meta.url).href;
}

function documentOptions(data) {
  return {
    data,
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
    cMapUrl: assetUrl('../vendor/pdfjs/cmaps/'),
    cMapPacked: true,
    standardFontDataUrl: assetUrl('../vendor/pdfjs/standard_fonts/'),
    wasmUrl: assetUrl('../vendor/pdfjs/wasm/'),
    iccUrl: assetUrl('../vendor/pdfjs/iccs/'),
  };
}

function utf8(text) {
  return encoder.encode(text);
}

function xmlEscape(value) {
  return String(value)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function cleanLanguage(value) {
  const match = String(value || '')
    .trim()
    .toLowerCase()
    .match(/^[a-z]{2,3}(?:-[a-z0-9]{2,8})?/);
  return match ? match[0] : 'en';
}

function titleFromFilename(name) {
  const base = String(name || '')
    .replace(/\.[^/.]+$/, '')
    .replace(/[_]+/g, ' ')
    .trim();
  return base || 'Document';
}

function cleanLine(value) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim();
}

function authorsFrom(value) {
  return cleanLine(value)
    .split(/\s*(?:;|&|\band\b)\s*/i)
    .map((part) => part.trim())
    .filter(Boolean);
}

function epubModified(date = new Date()) {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function pad(n) {
  return String(n).padStart(4, '0');
}

function copyBytes(bytes) {
  return bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes);
}

function readablePdfError(err) {
  const name = err && err.name ? err.name : '';
  const message = err && err.message ? err.message : String(err || '');
  if (name === 'PasswordException' || /password|encrypted/i.test(message)) {
    return new Error('This PDF is password-protected. Only unlocked PDFs can be converted.');
  }
  if (name === 'InvalidPDFException' || /invalid pdf|pdf structure/i.test(message)) {
    return new Error('This file is not a readable PDF.');
  }
  return err instanceof Error ? err : new Error(message);
}

async function openPdf(bytes) {
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument(documentOptions(copyBytes(bytes)));
  try {
    const doc = await task.promise;
    return { pdfjs, task, doc };
  } catch (err) {
    try {
      await task.destroy();
    } catch {
      /* The loading task is already failed. */
    }
    throw readablePdfError(err);
  }
}

async function metadataOf(doc) {
  const { info, metadata } = await doc.getMetadata();
  const xmp = (name) => {
    try {
      return metadata && metadata.get ? metadata.get(name) : '';
    } catch {
      return '';
    }
  };
  const title = cleanLine(info && (info.Title || info.title)) || cleanLine(xmp('dc:title'));
  const author = cleanLine(info && (info.Author || info.author)) || cleanLine(xmp('dc:creator'));
  const language = cleanLanguage(
    (info && (info.Language || info.language)) || xmp('dc:language') || (doc._pdfInfo && '') || 'en',
  );
  return {
    title,
    authors: authorsFrom(author),
    language,
  };
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)];
}

function bodySize(lines) {
  const buckets = new Map();
  for (const line of lines) {
    const key = Math.round(line.size * 2) / 2;
    buckets.set(key, (buckets.get(key) || 0) + line.text.length);
  }
  let best = 12;
  let score = -1;
  for (const [size, weight] of buckets) {
    if (weight > score) {
      score = weight;
      best = size;
    }
  }
  return best;
}

function linesFromItems(items) {
  const glyphs = [];
  for (const item of items) {
    if (!item || typeof item.str !== 'string') continue;
    if (!item.str.trim()) continue;
    const transform = item.transform || [1, 0, 0, 1, 0, 0];
    const size = Math.hypot(transform[2], transform[3]) || item.height || 12;
    glyphs.push({
      str: item.str,
      x: transform[4] || 0,
      y: transform[5] || 0,
      width: item.width || Math.max(size * 0.4, item.str.length * size * 0.45),
      size,
    });
  }
  glyphs.sort((a, b) => b.y - a.y || a.x - b.x);
  const lines = [];
  for (const glyph of glyphs) {
    const last = lines[lines.length - 1];
    const tolerance = Math.max(2, (last ? last.size : glyph.size) * 0.45);
    if (last && Math.abs(last.y - glyph.y) <= tolerance) {
      last.items.push(glyph);
    } else {
      lines.push({ y: glyph.y, size: glyph.size, items: [glyph] });
    }
  }
  for (const line of lines) {
    line.items.sort((a, b) => a.x - b.x);
    line.size = median(line.items.map((item) => item.size)) || line.size;
    let text = '';
    let prev = null;
    for (const item of line.items) {
      if (prev) {
        const gap = item.x - (prev.x + prev.width);
        if (gap > prev.size * 0.18 && !text.endsWith(' ') && !item.str.startsWith(' ')) text += ' ';
      }
      text += item.str;
      prev = item;
    }
    line.text = cleanLine(text);
  }
  return lines.filter((line) => line.text);
}

function isHeading(line, body) {
  if (!line.text || line.text.length > 90) return false;
  if (line.size < body + 1.5) return false;
  if (line.size < body * 1.28) return false;
  if (/[.!?]$/.test(line.text) && line.text.length > 48) return false;
  return true;
}

function headingLevel(line, body) {
  if (line.size >= body * 1.7) return 1;
  if (line.size >= body * 1.45) return 2;
  return 3;
}

function blocksFromLines(lines) {
  if (!lines.length) return [];
  const body = bodySize(lines);
  const heading = lines.map((line) => isHeading(line, body));
  const gaps = [];
  for (let i = 1; i < lines.length; i++) {
    if (heading[i] || heading[i - 1]) continue;
    const gap = lines[i - 1].y - lines[i].y;
    if (gap > 0.5) gaps.push(gap);
  }
  const typical = median(gaps) || body * 1.25;
  const breakGap = Math.max(typical * 1.65, body * 1.5);
  const blocks = [];
  let paragraph = null;
  const flush = () => {
    if (paragraph && paragraph.text) blocks.push(paragraph);
    paragraph = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (heading[i]) {
      flush();
      blocks.push({ type: 'h', level: headingLevel(line, body), text: line.text });
      continue;
    }
    const prev = i > 0 ? lines[i - 1] : null;
    const gap = prev ? prev.y - line.y : 0;
    const broken = !paragraph || heading[i - 1] || gap > breakGap;
    if (broken) {
      flush();
      paragraph = { type: 'p', text: line.text };
    } else if (paragraph.text.endsWith('-') && /^[a-z]/.test(line.text) && paragraph.text.length > 40) {
      paragraph.text = `${paragraph.text.slice(0, -1)}${line.text}`;
    } else {
      paragraph.text = `${paragraph.text} ${line.text}`;
    }
  }
  flush();
  return blocks;
}

function storeGet(store, name) {
  return new Promise((resolve) => {
    try {
      if (!store || !store.has || !store.has(name)) {
        resolve(null);
        return;
      }
      store.get(name, (value) => resolve(value || null));
    } catch {
      resolve(null);
    }
  });
}

function expandPixels(image) {
  if (!image || !image.width || !image.height || !image.data) return null;
  const width = image.width;
  const height = image.height;
  const data = image.data;
  const kind = image.kind;
  if (kind === 3 || data.length === width * height * 4) return { width, height, data, channels: 4 };
  if (kind === 2 || data.length === width * height * 3) return { width, height, data, channels: 3 };
  if (data.length === width * height) return { width, height, data, channels: 1 };
  const rowBytes = Math.ceil(width / 8);
  if (kind === 1 && data.length >= rowBytes * height) {
    const gray = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const bit = (data[y * rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1;
        gray[y * width + x] = bit ? 255 : 0;
      }
    }
    return { width, height, data: gray, channels: 1 };
  }
  return null;
}

function downsample(image, maxEdge) {
  const edge = Math.max(image.width, image.height);
  if (edge <= maxEdge) return image;
  const scale = maxEdge / edge;
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const channels = image.channels;
  const out = new Uint8Array(width * height * channels);
  for (let y = 0; y < height; y++) {
    const sy = Math.min(image.height - 1, Math.floor(y / scale));
    for (let x = 0; x < width; x++) {
      const sx = Math.min(image.width - 1, Math.floor(x / scale));
      const from = (sy * image.width + sx) * channels;
      const to = (y * width + x) * channels;
      for (let c = 0; c < channels; c++) out[to + c] = image.data[from + c];
    }
  }
  return { width, height, data: out, channels };
}

async function imagesFromPage(page, pdfjs) {
  const ops = pdfjs.OPS || {};
  const paint = new Set(
    [ops.paintImageXObject, ops.paintJpegXObject, ops.paintImageXObjectRepeat, ops.paintInlineImageXObject].filter(
      (value) => value !== undefined,
    ),
  );
  let list;
  try {
    list = await page.getOperatorList();
  } catch {
    return [];
  }
  const found = [];
  const seen = new Set();
  for (let i = 0; i < list.fnArray.length; i++) {
    if (!paint.has(list.fnArray[i])) continue;
    const arg = list.argsArray[i] && list.argsArray[i][0];
    let image = null;
    if (typeof arg === 'string') {
      if (seen.has(arg)) continue;
      seen.add(arg);
      image = (await storeGet(page.objs, arg)) || (await storeGet(page.commonObjs, arg));
    } else if (arg && typeof arg === 'object') {
      image = arg;
    }
    const pixels = expandPixels(image);
    if (!pixels) continue;
    found.push(pixels);
  }
  return found;
}

async function renderCover(page) {
  if (typeof OffscreenCanvas !== 'function') return null;
  try {
    const base = page.getViewport({ scale: 1 });
    const edge = Math.max(base.width, base.height) || 1;
    const scale = Math.min(1.4, 900 / edge);
    const viewport = page.getViewport({ scale });
    const canvas = new OffscreenCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)));
    const ctx = canvas.getContext('2d', { alpha: false }) || canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, canvas: null, viewport }).promise;
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.82 });
    return new Uint8Array(await blob.arrayBuffer());
  } catch {
    return null;
  }
}

function keepImage(image, textLength) {
  const edge = Math.max(image.width, image.height);
  if (!edge) return false;
  if (edge < 4 && textLength > 0) return false;
  if (edge < 24 && textLength > 200) return false;
  return true;
}

async function pagePicture(image) {
  const scaled = downsample(image, MAX_EDGE);
  return encodePng(scaled.width, scaled.height, scaled.data, scaled.channels);
}

async function outlineTitles(doc) {
  const titles = new Map();
  let outline = null;
  try {
    outline = await doc.getOutline();
  } catch {
    outline = null;
  }
  async function walk(items) {
    for (const item of items || []) {
      try {
        let dest = item.dest;
        if (typeof dest === 'string') dest = await doc.getDestination(dest);
        if (Array.isArray(dest) && dest[0]) {
          const index = await doc.getPageIndex(dest[0]);
          const title = cleanLine(item.title);
          if (Number.isInteger(index) && title && !titles.has(index)) titles.set(index, title);
        }
      } catch {
        /* A broken bookmark should not drop the page. */
      }
      if (item.items && item.items.length) await walk(item.items);
    }
  }
  await walk(outline);
  return titles;
}

function buildEpub(chapters, meta, cover) {
  const id = crypto.randomUUID();
  const language = cleanLanguage(meta.language);
  const title = meta.title || 'Document';
  const modified = epubModified();
  const files = [
    { name: 'mimetype', data: utf8('application/epub+zip'), utf8: false },
    {
      name: 'META-INF/container.xml',
      data: utf8(`<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
`),
    },
  ];
  const manifest = [
    '    <item id="style" href="styles.css" media-type="text/css"/>',
    '    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
    '    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>',
  ];
  const spine = [];
  const navItems = [];
  const ncxPoints = [];
  let coverId = '';
  if (cover && cover.bytes) {
    coverId = 'cover-image';
    const ext = cover.kind === 'jpeg' ? 'jpg' : 'png';
    manifest.push(
      `    <item id="${coverId}" href="images/cover.${ext}" media-type="${cover.kind === 'jpeg' ? 'image/jpeg' : 'image/png'}" properties="cover-image"/>`,
    );
    files.push({ name: `OEBPS/images/cover.${ext}`, data: cover.bytes });
  }

  chapters.forEach((chapter, index) => {
    const n = index + 1;
    const pageName = `page${pad(n)}.xhtml`;
    const pageId = `page-${pad(n)}`;
    const label = chapter.title || `Page ${n}`;
    manifest.push(`    <item id="${pageId}" href="${pageName}" media-type="application/xhtml+xml"/>`);
    spine.push(`    <itemref idref="${pageId}"/>`);
    navItems.push(`      <li><a href="${pageName}">${xmlEscape(label)}</a></li>`);
    ncxPoints.push(`    <navPoint id="nav${n}" playOrder="${n}">
      <navLabel><text>${xmlEscape(label)}</text></navLabel>
      <content src="${pageName}"/>
    </navPoint>`);
    const body = [];
    let imageCount = 0;
    for (const block of chapter.blocks) {
      if (block.type === 'h') {
        const level = Math.min(3, Math.max(1, block.level || 1));
        body.push(`  <h${level}>${xmlEscape(block.text)}</h${level}>`);
      } else if (block.type === 'p') {
        body.push(`  <p>${xmlEscape(block.text)}</p>`);
      } else if (block.type === 'img') {
        imageCount += 1;
        const imageName = `images/p${pad(n)}-${imageCount}.png`;
        const imageId = `img-${pad(n)}-${imageCount}`;
        const props = !coverId && index === 0 && imageCount === 1 ? ' properties="cover-image"' : '';
        if (!coverId && index === 0 && imageCount === 1) coverId = imageId;
        manifest.push(`    <item id="${imageId}" href="${imageName}" media-type="image/png"${props}/>`);
        files.push({ name: `OEBPS/${imageName}`, data: block.bytes });
        body.push(`  <p><img alt="${xmlEscape(block.alt || label)}" src="${imageName}"/></p>`);
      }
    }
    files.push({
      name: `OEBPS/${pageName}`,
      data: utf8(`<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="${xmlEscape(language)}">
<head>
  <title>${xmlEscape(label)}</title>
  <link rel="stylesheet" type="text/css" href="styles.css"/>
</head>
<body>
${body.join('\n')}
</body>
</html>
`),
    });
  });

  const creators = (meta.authors || [])
    .map((author) => `    <dc:creator>${xmlEscape(author)}</dc:creator>`)
    .join('\n');
  files.push({
    name: 'OEBPS/styles.css',
    data: utf8(`html, body { margin: 0; padding: 0 0.6em; }
body { line-height: 1.45; }
img { max-width: 100%; height: auto; }
h1, h2, h3 { line-height: 1.25; }
`),
  });
  files.push({
    name: 'OEBPS/nav.xhtml',
    data: utf8(`<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${xmlEscape(language)}">
<head><title>${xmlEscape(title)}</title></head>
<body>
  <nav epub:type="toc" id="toc">
    <ol>
${navItems.join('\n')}
    </ol>
  </nav>
</body>
</html>
`),
  });
  files.push({
    name: 'OEBPS/toc.ncx',
    data: utf8(`<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="urn:uuid:${id}"/>
    <meta name="dtb:depth" content="1"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>${xmlEscape(title)}</text></docTitle>
  <navMap>
${ncxPoints.join('\n')}
  </navMap>
</ncx>
`),
  });
  files.push({
    name: 'OEBPS/content.opf',
    data: utf8(`<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:${id}</dc:identifier>
    <dc:title>${xmlEscape(title)}</dc:title>
    <dc:language>${xmlEscape(language)}</dc:language>
${creators ? `${creators}\n` : ''}    <meta property="dcterms:modified">${modified}</meta>
${coverId ? `    <meta name="cover" content="${coverId}"/>\n` : ''}  </metadata>
  <manifest>
${manifest.join('\n')}
  </manifest>
  <spine toc="ncx">
${spine.join('\n')}
  </spine>
</package>
`),
  });

  return buildZipBytes(files);
}

/**
 * Read title, authors, language, and page count from a PDF.
 * @param {Uint8Array} bytes
 */
export async function readPdfInfo(bytes) {
  const { task, doc } = await openPdf(bytes);
  try {
    const meta = await metadataOf(doc);
    return {
      title: meta.title,
      authors: meta.authors,
      language: meta.language,
      pages: doc.numPages,
    };
  } finally {
    await task.destroy();
  }
}

/**
 * Turn a PDF into an EPUB of chapters, paragraphs, headings, and pictures.
 * Scanned pages become images. There is no OCR.
 * @param {Uint8Array} bytes
 * @param {{filename?: string, onProgress?: (message: string) => void}} [options]
 */
export async function pdfToEpub(bytes, options = {}) {
  const notify = options.onProgress || (() => {});
  const { task, doc } = await openPdf(bytes);
  try {
    if (doc.numPages > MAX_PAGES) {
      throw new Error(`This PDF has ${doc.numPages} pages. Up to ${MAX_PAGES} pages can be converted at once.`);
    }
    const meta = await metadataOf(doc);
    const bookmarks = await outlineTitles(doc);
    const chapters = [];
    let cover = null;
    for (let number = 1; number <= doc.numPages; number++) {
      notify(`Reading PDF page ${number} of ${doc.numPages}…`);
      const page = await doc.getPage(number);
      let text;
      try {
        text = await page.getTextContent();
      } catch {
        text = { items: [] };
      }
      const lines = linesFromItems(text.items || []);
      const blocks = blocksFromLines(lines);
      const textLength = blocks.reduce((sum, block) => sum + (block.text ? block.text.length : 0), 0);
      let pictures = [];
      try {
        pictures = await imagesFromPage(page, await loadPdfjs());
      } catch {
        pictures = [];
      }
      const useful = pictures.filter((image) => keepImage(image, textLength));
      const imageBlocks = [];
      for (const image of useful) {
        try {
          imageBlocks.push({
            type: 'img',
            bytes: await pagePicture(image),
            alt: bookmarks.get(number - 1) || `Page ${number}`,
          });
        } catch {
          /* Skip a picture that cannot be encoded and keep the rest of the page. */
        }
      }
      const imagePage = imageBlocks.length > 0 && textLength < 40;
      const pageBlocks = imagePage ? imageBlocks : [...blocks, ...imageBlocks];
      if (pageBlocks.length) {
        const heading = pageBlocks.find((block) => block.type === 'h');
        const title = (heading && heading.text) || bookmarks.get(number - 1) || `Page ${number}`;
        chapters.push({ title, blocks: pageBlocks });
      }
      try {
        page.cleanup();
      } catch {
        /* Page cleanup is optional. */
      }
    }
    if (!chapters.length) {
      throw new Error(
        'This PDF has no extractable text or page images. It may be a scan without a text layer, and this converter does not run OCR.',
      );
    }
    const hasImage = chapters.some((chapter) => chapter.blocks.some((block) => block.type === 'img'));
    if (!hasImage) {
      const rendered = await renderCover(await doc.getPage(1));
      if (rendered) cover = { bytes: rendered, kind: 'jpeg' };
    }
    const title = meta.title || titleFromFilename(options.filename);
    return {
      bytes: buildEpub(chapters, { ...meta, title }, cover),
      info: {
        title,
        authors: meta.authors,
        language: meta.language || 'en',
        pages: chapters.length,
      },
    };
  } catch (err) {
    throw readablePdfError(err);
  } finally {
    await task.destroy();
  }
}
