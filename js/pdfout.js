import { decodeXml, joinPath, zipGet } from './cover.js';
import { decodeGif } from './gif.js';
import { readEpubDocument } from './epubdoc.js';
import { encodePng } from './png.js';
import fontkit from '../vendor/pdf-lib/fontkit.js';
import {
  PDFArray,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  rgb,
} from '../vendor/pdf-lib/pdf-lib.esm.js';

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN_X = 64;
const MARGIN_TOP = 62;
const MARGIN_BOTTOM = 54;
const BODY_SIZE = 11;
const BODY_LEADING = 15;
const INK = rgb(0.12, 0.09, 0.07);
const MUTED = rgb(0.38, 0.32, 0.26);

const FONT_FILES = {
  regular: 'LiberationSans-Regular.ttf',
  bold: 'LiberationSans-Bold.ttf',
  italic: 'LiberationSans-Italic.ttf',
  boldItalic: 'LiberationSans-BoldItalic.ttf',
};

const fontBytesCache = new Map();

function cleanLanguage(value) {
  const match = String(value || '')
    .trim()
    .toLowerCase()
    .match(/^[a-z]{2,3}(?:-[a-z0-9]{2,8})?/);
  return match ? match[0] : 'en';
}

async function readAsset(url) {
  if (url.protocol === 'file:') {
    const { readFile } = await import('node:fs/promises');
    return new Uint8Array(await readFile(url));
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error('Could not load the PDF font.');
  return new Uint8Array(await response.arrayBuffer());
}

async function fontBytes(name) {
  if (!fontBytesCache.has(name)) {
    const url = new URL(`../vendor/pdfjs/standard_fonts/${name}`, import.meta.url);
    fontBytesCache.set(name, readAsset(url));
  }
  return fontBytesCache.get(name);
}

function sniffImage(bytes) {
  if (!bytes || bytes.length < 6) return '';
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'jpeg';
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'png';
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'gif';
  return '';
}

function bytesEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function findTagEnd(html, start) {
  let quote = '';
  for (let i = start + 1; i < html.length; i++) {
    const ch = html[i];
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '>') return i;
  }
  return html.length - 1;
}

function tagName(tag) {
  const match = String(tag).match(/^<\/?\s*([a-zA-Z][\w:-]*)/);
  return match ? match[1].toLowerCase() : '';
}

function attr(tag, name) {
  const match = String(tag).match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i'));
  return match ? decodeXml(match[1]) : '';
}

function extractBody(html) {
  const lower = html.toLowerCase();
  const bodyAt = lower.indexOf('<body');
  if (bodyAt < 0) return html;
  const start = findTagEnd(html, bodyAt) + 1;
  const end = lower.lastIndexOf('</body>');
  if (end > start) return html.slice(start, end);
  return html.slice(start);
}

function decodeText(value) {
  return decodeXml(String(value || ''))
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\s+/g, ' ');
}

function compactRuns(runs) {
  const out = [];
  for (const run of runs) {
    const text = String(run.text || '').replace(/\s+/g, ' ');
    if (!text) continue;
    const prev = out[out.length - 1];
    if (prev && prev.bold === run.bold && prev.italic === run.italic) prev.text += text;
    else out.push({ text, bold: !!run.bold, italic: !!run.italic });
  }
  if (out.length) {
    out[0].text = out[0].text.replace(/^\s+/, '');
    out[out.length - 1].text = out[out.length - 1].text.replace(/\s+$/, '');
    if (!out[0].text) out.shift();
    if (out.length && !out[out.length - 1].text) out.pop();
  }
  return out.filter((run) => run.text);
}

function imageBytes(src, dir, files) {
  if (!src) return null;
  const value = decodeXml(src).trim();
  if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(value)) {
    const payload = value.slice(value.indexOf(',') + 1).replace(/\s+/g, '');
    try {
      const binary = atob(payload);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return bytes;
    } catch {
      return null;
    }
  }
  if (/^[a-z]+:/i.test(value)) return null;
  return zipGet(files, joinPath(dir, value.split('#')[0]));
}

function blocksFromHtml(html, dir, files) {
  const body = extractBody(html);
  const blocks = [];
  let runs = [];
  let bold = 0;
  let italic = 0;
  let block = null;
  let skip = 0;
  const listStack = [];

  const closeBlock = () => {
    const cleaned = compactRuns(runs);
    runs = [];
    if (!block) {
      if (cleaned.length) blocks.push({ type: 'paragraph', runs: cleaned });
      return;
    }
    if (cleaned.length) {
      if (block.type === 'heading') blocks.push({ type: 'heading', level: block.level, runs: cleaned });
      else blocks.push({ type: 'paragraph', runs: cleaned });
    }
    block = null;
  };

  const openBlock = (type, level) => {
    if (block || runs.length) closeBlock();
    block = { type, level };
  };

  let i = 0;
  while (i < body.length) {
    if (body.startsWith('<!--', i)) {
      const end = body.indexOf('-->', i + 4);
      i = end < 0 ? body.length : end + 3;
      continue;
    }
    if (body[i] !== '<') {
      const next = body.indexOf('<', i);
      const raw = body.slice(i, next < 0 ? body.length : next);
      i = next < 0 ? body.length : next;
      if (skip) continue;
      const text = decodeText(raw);
      if (!text) continue;
      if (!block) block = { type: 'paragraph' };
      runs.push({ text, bold: bold > 0, italic: italic > 0 });
      continue;
    }
    const end = findTagEnd(body, i);
    const tag = body.slice(i, end + 1);
    i = end + 1;
    const name = tagName(tag);
    const closing = /^<\s*\//.test(tag);
    if (!name) continue;
    if (name === 'script' || name === 'style' || name === 'svg' || name === 'math') {
      if (!closing && !/\/>\s*$/.test(tag)) skip += 1;
      else if (closing) skip = Math.max(0, skip - 1);
      continue;
    }
    if (skip) continue;
    if (name === 'br' || name === 'hr') {
      closeBlock();
      continue;
    }
    if (name === 'img' && !closing) {
      closeBlock();
      const bytes = imageBytes(attr(tag, 'src'), dir, files);
      if (bytes) blocks.push({ type: 'image', bytes, alt: decodeText(attr(tag, 'alt')) });
      continue;
    }
    if (/^h[1-6]$/.test(name)) {
      if (!closing) openBlock('heading', Number(name[1]));
      else closeBlock();
      continue;
    }
    if (name === 'b' || name === 'strong') {
      bold += closing ? -1 : 1;
      if (bold < 0) bold = 0;
      continue;
    }
    if (name === 'i' || name === 'em' || name === 'cite') {
      italic += closing ? -1 : 1;
      if (italic < 0) italic = 0;
      continue;
    }
    if (name === 'ul' || name === 'ol') {
      if (!closing) listStack.push({ ordered: name === 'ol', index: 1 });
      else listStack.pop();
      continue;
    }
    if (name === 'li') {
      if (!closing) {
        const list = listStack[listStack.length - 1];
        const prefix = list && list.ordered ? `${list.index++}. ` : '• ';
        openBlock('paragraph');
        runs.push({ text: prefix, bold: false, italic: false });
      } else closeBlock();
      continue;
    }
    if (name === 'p' || name === 'div' || name === 'blockquote' || name === 'tr' || name === 'pre') {
      if (!closing) openBlock('paragraph');
      else closeBlock();
    }
  }
  closeBlock();
  return blocks;
}

function plainRuns(runs) {
  return runs.map((run) => run.text).join('');
}

function singleImage(blocks) {
  const images = blocks.filter((block) => block.type === 'image');
  const text = blocks
    .filter((block) => block.type !== 'image')
    .map((block) => plainRuns(block.runs))
    .join('')
    .trim();
  if (images.length === 1 && text.length < 8) return images[0];
  return null;
}

const glyphCache = new WeakMap();

function canEncode(font, char) {
  let cache = glyphCache.get(font);
  if (!cache) {
    cache = new Map();
    glyphCache.set(font, cache);
  }
  if (cache.has(char)) return cache.get(char);
  let ok = true;
  try {
    font.encodeText(char);
  } catch {
    ok = false;
  }
  cache.set(char, ok);
  return ok;
}

function sanitize(font, text) {
  let out = '';
  for (const char of text) {
    const code = char.codePointAt(0);
    if (code < 32) {
      if (code === 9) out += ' ';
      continue;
    }
    out += canEncode(font, char) ? char : '?';
  }
  return out;
}

function chooseFont(fonts, run) {
  if (run.bold && run.italic) return fonts.boldItalic || fonts.bold || fonts.regular;
  if (run.bold) return fonts.bold || fonts.regular;
  if (run.italic) return fonts.italic || fonts.regular;
  return fonts.regular;
}

function wrapRuns(runs, fonts, size, maxWidth) {
  const tokens = [];
  for (const run of runs) {
    const font = chooseFont(fonts, run);
    const text = sanitize(font, run.text);
    const parts = text.split(/(\s+)/);
    for (const part of parts) {
      if (!part) continue;
      tokens.push({ text: part, font, space: /^\s+$/.test(part) });
    }
  }
  const lines = [];
  let line = [];
  let width = 0;
  const push = () => {
    if (line.length) lines.push(line);
    line = [];
    width = 0;
  };
  for (const token of tokens) {
    if (token.space) {
      if (!line.length) continue;
      const spaceWidth = token.font.widthOfTextAtSize(' ', size);
      if (width + spaceWidth > maxWidth) {
        push();
        continue;
      }
      line.push({ text: ' ', font: token.font });
      width += spaceWidth;
      continue;
    }
    const tokenWidth = token.font.widthOfTextAtSize(token.text, size);
    if (tokenWidth <= maxWidth - width) {
      line.push({ text: token.text, font: token.font });
      width += tokenWidth;
      continue;
    }
    if (line.length) push();
    if (tokenWidth <= maxWidth) {
      line.push({ text: token.text, font: token.font });
      width = tokenWidth;
      continue;
    }
    let piece = '';
    for (const char of token.text) {
      const next = piece + char;
      if (token.font.widthOfTextAtSize(next, size) > maxWidth && piece) {
        lines.push([{ text: piece, font: token.font }]);
        piece = char;
      } else piece = next;
    }
    if (piece) {
      line.push({ text: piece, font: token.font });
      width = token.font.widthOfTextAtSize(piece, size);
    }
  }
  push();
  return lines;
}

async function embedPicture(pdfDoc, bytes) {
  const kind = sniffImage(bytes);
  try {
    if (kind === 'jpeg') return await pdfDoc.embedJpg(bytes);
    if (kind === 'png') return await pdfDoc.embedPng(bytes);
    if (kind === 'gif') {
      const gif = decodeGif(bytes);
      if (gif) return await pdfDoc.embedPng(encodePng(gif.width, gif.height, gif.rgba, 4));
    }
  } catch {
    /* Fall through to a canvas re-encode when the original bytes are not a clean JPEG or PNG. */
  }
  const jpeg = await canvasJpeg(bytes);
  if (!jpeg) return null;
  return pdfDoc.embedJpg(jpeg);
}

async function canvasJpeg(bytes) {
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') return null;
  try {
    const bitmap = await createImageBitmap(new Blob([bytes]));
    try {
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = canvas.getContext('2d', { alpha: false }) || canvas.getContext('2d');
      if (!ctx) return null;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, bitmap.width, bitmap.height);
      ctx.drawImage(bitmap, 0, 0);
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.86 });
      return new Uint8Array(await blob.arrayBuffer());
    } finally {
      bitmap.close();
    }
  } catch {
    return null;
  }
}

function addOutline(pdfDoc, entries) {
  if (!entries.length) return;
  const context = pdfDoc.context;
  const outlinesRef = context.nextRef();
  const itemRefs = entries.map(() => context.nextRef());
  entries.forEach((entry, index) => {
    const page = pdfDoc.getPages()[entry.pageIndex];
    if (!page) return;
    const dest = PDFArray.withContext(context);
    dest.push(page.ref);
    dest.push(PDFName.of('Fit'));
    const dict = context.obj({});
    dict.set(PDFName.of('Title'), PDFHexString.fromText(String(entry.title || 'Section').slice(0, 180)));
    dict.set(PDFName.of('Parent'), outlinesRef);
    dict.set(PDFName.of('Dest'), dest);
    if (index > 0) dict.set(PDFName.of('Prev'), itemRefs[index - 1]);
    if (index + 1 < entries.length) dict.set(PDFName.of('Next'), itemRefs[index + 1]);
    context.assign(itemRefs[index], dict);
  });
  const outlines = context.obj({});
  outlines.set(PDFName.of('Type'), PDFName.of('Outlines'));
  outlines.set(PDFName.of('First'), itemRefs[0]);
  outlines.set(PDFName.of('Last'), itemRefs[itemRefs.length - 1]);
  outlines.set(PDFName.of('Count'), PDFNumber.of(entries.length));
  context.assign(outlinesRef, outlines);
  pdfDoc.catalog.set(PDFName.of('Outlines'), outlinesRef);
}

/**
 * Build a reflowed PDF from an EPUB document.
 * @param {Uint8Array} epubBytes
 */
export async function epubToPdf(epubBytes) {
  const book = await readEpubDocument(epubBytes);
  const pdfDoc = await PDFDocument.create();
  pdfDoc.registerFontkit(fontkit);
  const fonts = {};
  for (const [slot, file] of Object.entries(FONT_FILES)) {
    const bytes = await fontBytes(file);
    fonts[slot] = await pdfDoc.embedFont(bytes, { subset: true });
  }
  const regular = fonts.regular;
  const contentWidth = PAGE_W - MARGIN_X * 2;
  const maxImageHeight = PAGE_H - MARGIN_TOP - MARGIN_BOTTOM;
  let page = null;
  let cursor = 0;
  let fresh = true;
  const outline = [];
  let titleDrawn = false;

  const newPage = () => {
    page = pdfDoc.addPage([PAGE_W, PAGE_H]);
    cursor = PAGE_H - MARGIN_TOP;
    fresh = true;
    return page;
  };

  const need = (height) => {
    if (!page || cursor - height < MARGIN_BOTTOM) newPage();
  };

  const drawLines = (lines, size, leading, color, gapAfter) => {
    if (!lines.length) return;
    need(leading);
    for (const line of lines) {
      need(leading);
      let x = MARGIN_X;
      const baseline = cursor - size;
      for (const piece of line) {
        if (!piece.text) continue;
        page.drawText(piece.text, { x, y: baseline, size, font: piece.font, color });
        x += piece.font.widthOfTextAtSize(piece.text, size);
      }
      cursor -= leading;
      fresh = false;
    }
    cursor -= gapAfter;
  };

  const drawTitleBlock = () => {
    if (titleDrawn) return;
    titleDrawn = true;
    const title = book.metadata.title || 'Untitled';
    const lines = wrapRuns([{ text: title, bold: true, italic: false }], fonts, 20, contentWidth);
    drawLines(lines, 20, 26, INK, 4);
    if (book.metadata.authors.length) {
      const authorLines = wrapRuns(
        [{ text: book.metadata.authors.join(', '), bold: false, italic: true }],
        fonts,
        12,
        contentWidth,
      );
      drawLines(authorLines, 12, 16, MUTED, 8);
    }
    cursor -= 8;
  };

  const drawImage = async (bytes, fullPage) => {
    let embedded = null;
    try {
      embedded = await embedPicture(pdfDoc, bytes);
    } catch {
      embedded = null;
    }
    if (!embedded) return false;
    const side = fullPage ? 36 : MARGIN_X;
    const bottom = fullPage ? 46 : MARGIN_BOTTOM;
    const boxW = PAGE_W - side * 2;
    const boxH = fullPage ? PAGE_H - side - bottom : maxImageHeight;
    let width = boxW;
    let height = embedded.height * (width / embedded.width);
    if (height > boxH) {
      height = boxH;
      width = embedded.width * (height / embedded.height);
    }
    if (fullPage || !page || cursor - height < MARGIN_BOTTOM) newPage();
    const x = (PAGE_W - width) / 2;
    const y = fullPage ? bottom + (boxH - height) / 2 : cursor - height;
    page.drawImage(embedded, { x: fullPage ? x : MARGIN_X, y, width, height });
    if (!fullPage) cursor = y - 12;
    else cursor = MARGIN_BOTTOM;
    fresh = false;
    return true;
  };

  const chapters = [];
  for (const chapter of book.chapters) {
    chapters.push({ chapter, blocks: blocksFromHtml(chapter.html, chapter.dir, book.files) });
  }
  const comic = chapters.length > 0 && chapters.every((entry) => singleImage(entry.blocks));
  if (book.cover && book.cover.length && !comic) {
    const firstImage = chapters.flatMap((entry) => entry.blocks).find((block) => block.type === 'image');
    if (!firstImage || !bytesEqual(firstImage.bytes, book.cover)) {
      const placed = await drawImage(book.cover, true);
      if (placed) outline.push({ title: 'Cover', pageIndex: pdfDoc.getPageCount() - 1 });
    }
  }

  for (let index = 0; index < chapters.length; index++) {
    const { blocks } = chapters[index];
    if (!blocks.length) continue;
    const only = singleImage(blocks);
    if (only) {
      const placed = await drawImage(only.bytes, true);
      if (!placed) {
        throw new Error('Could not place an image in the PDF. JPEG, PNG, and GIF pictures are supported.');
      }
      outline.push({ title: only.alt || `Page ${index + 1}`, pageIndex: pdfDoc.getPageCount() - 1 });
      continue;
    }
    if (!fresh) newPage();
    if (!comic && !titleDrawn) drawTitleBlock();
    const heading = blocks.find((block) => block.type === 'heading');
    const label = heading ? plainRuns(heading.runs) : `Section ${index + 1}`;
    outline.push({ title: label, pageIndex: Math.max(0, pdfDoc.getPageCount() - 1) });
    for (const block of blocks) {
      if (block.type === 'image') {
        const placed = await drawImage(block.bytes, false);
        if (!placed) {
          throw new Error('Could not place an image in the PDF. JPEG, PNG, and GIF pictures are supported.');
        }
        continue;
      }
      const size = block.type === 'heading' ? (block.level === 1 ? 18 : block.level === 2 ? 15 : 13) : BODY_SIZE;
      const leading = block.type === 'heading' ? size + 6 : BODY_LEADING;
      const fontRuns = block.runs.map((run) => ({
        ...run,
        bold: block.type === 'heading' ? true : run.bold,
      }));
      if (!fresh && block.type === 'heading') cursor -= 8;
      drawLines(wrapRuns(fontRuns, fonts, size, contentWidth), size, leading, INK, block.type === 'heading' ? 6 : 8);
    }
  }

  if (!pdfDoc.getPageCount()) {
    newPage();
    drawLines(
      wrapRuns([{ text: book.metadata.title || 'Empty book', bold: true, italic: false }], fonts, 18, contentWidth),
      18,
      24,
      INK,
      0,
    );
  }

  const pages = pdfDoc.getPages();
  pages.forEach((pdfPage, index) => {
    const label = String(index + 1);
    const width = regular.widthOfTextAtSize(label, 9);
    pdfPage.drawText(label, {
      x: (PAGE_W - width) / 2,
      y: 28,
      size: 9,
      font: regular,
      color: MUTED,
    });
  });

  try {
    addOutline(pdfDoc, outline.filter((entry) => entry.title));
  } catch {
    /* A readable PDF is still useful without bookmarks. */
  }

  const title = book.metadata.title || 'Untitled';
  pdfDoc.setTitle(title);
  if (book.metadata.authors.length) pdfDoc.setAuthor(book.metadata.authors.join(', '));
  try {
    pdfDoc.setLanguage(cleanLanguage(book.metadata.language));
  } catch {
    /* Some engines reject unusual language tags. */
  }
  if (book.metadata.description) pdfDoc.setSubject(book.metadata.description.slice(0, 800));
  pdfDoc.setCreator('ebook_converter');
  pdfDoc.setProducer('ebook_converter');

  const saved = await pdfDoc.save({ useObjectStreams: false });
  if (!saved || !saved.length) throw new Error('PDF writer produced an empty file.');
  return {
    bytes: saved,
    info: {
      title,
      authors: book.metadata.authors,
      language: cleanLanguage(book.metadata.language),
      pages: pdfDoc.getPageCount(),
    },
  };
}
