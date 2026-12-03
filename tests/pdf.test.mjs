import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import test from 'node:test';
import init from '../vendor/boko/boko.js';
import { PDFDocument, StandardFonts } from '../vendor/pdf-lib/pdf-lib.esm.js';
import { convertBook } from '../js/convert.js';
import { friendlyConvertError } from '../js/errors.js';
import { FORMAT_BY_EXT, OUTPUT_FORMATS } from '../js/formats.js';
import { decodeGif } from '../js/gif.js';
import { encodePng } from '../js/png.js';

const PHRASE_A = 'Chapter one unique phrase ALPHA-QUILL';
const PHRASE_B = 'Chapter two unique phrase BETA-QUILL';
const UNICODE = 'Café “harbor” — naïve';
const TITLE = 'Probe Harbor';
const AUTHOR = 'Ada Kindle';

test('PDF is a first-class input and output format', () => {
  assert.equal(FORMAT_BY_EXT.pdf, 'pdf');
  assert.equal(OUTPUT_FORMATS.pdf.extension, 'pdf');
  assert.equal(OUTPUT_FORMATS.pdf.mime, 'application/pdf');
  assert.match(
    friendlyConvertError(new Error('No password given')),
    /password-protected/,
  );
  const gif = Buffer.from(
    '47494638396101000100800000ff000000000021f90401000000002c00000000010001000002024401003b',
    'hex',
  );
  const decoded = decodeGif(gif);
  assert.ok(decoded, 'GIF decoder should read a 1x1 GIF');
  assert.equal(decoded.width, 1);
  assert.equal(decoded.height, 1);
  assert.equal(decoded.rgba[0], 255);
  assert.equal(decoded.rgba.length, 4);
  const png = encodePng(decoded.width, decoded.height, decoded.rgba, 4);
  assert.equal(Buffer.from(png.subarray(0, 8)).toString('hex'), '89504e470d0a1a0a');
});

test('PDF input and output keep text, headings, pictures, and Kindle containers', async () => {
  const picture = solidPng(8, 220, 30, 40);
  const sourcePdf = await textPdf(picture);
  const imagePdf = await imageOnlyPdf();

  const epub = await convertBook(sourcePdf, 'pdf', 'epub', { name: 'probe.pdf' });
  const epubFiles = unzip(epub.bytes);
  const epubText = [...epubFiles.values()].map((file) => file.toString('utf8')).join('\n');
  assert.equal(epubFiles.get('mimetype').toString(), 'application/epub+zip');
  assert.equal(epub.info.title, TITLE);
  assert.deepEqual(epub.info.authors, [AUTHOR]);
  assert.ok(epub.info.pages >= 2);
  assert.match(epubText, new RegExp(PHRASE_A));
  assert.match(epubText, new RegExp(PHRASE_B));
  assert.match(epubText, /Café/);
  assert.match(epubText, /<h1>Arrival<\/h1>/);
  assert.match(epubText, /<h1>Departure<\/h1>/);
  assert.match(epubText, new RegExp(TITLE));
  assert.match(epubText, new RegExp(AUTHOR));
  assert.ok([...epubFiles.values()].some((file) => file.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'));

  const same = await convertBook(sourcePdf, 'pdf', 'pdf', { name: 'probe.pdf' });
  assert.deepEqual(Buffer.from(same.bytes), Buffer.from(sourcePdf));
  assert.equal(same.info.title, TITLE);
  assert.deepEqual(same.info.authors, [AUTHOR]);

  const scanned = await convertBook(imagePdf, 'pdf', 'epub', { name: 'scan.pdf' });
  const scannedFiles = unzip(scanned.bytes);
  const scannedText = [...scannedFiles.values()].map((file) => file.toString('utf8')).join('\n');
  assert.equal(scanned.info.title, 'Scanned Harbor');
  assert.deepEqual(scanned.info.authors, ['Page Scanner']);
  assert.equal(scanned.info.pages, 1);
  assert.match(scannedText, /Page 1|Scanned Harbor/);
  assert.ok([...scannedFiles.values()].some((file) => file.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'));

  const blank = await blankPdf();
  await assert.rejects(() => convertBook(blank, 'pdf', 'epub'), /no extractable text|OCR/);
  await assert.rejects(() => convertBook(Uint8Array.of(1, 2, 3, 4), 'pdf', 'epub'), /readable PDF/);

  const fromEpub = await convertBook(buildEpub(picture), 'epub', 'pdf', { name: 'probe.epub' });
  assert.equal(Buffer.from(fromEpub.bytes.subarray(0, 5)).toString(), '%PDF-');
  assert.ok(Buffer.from(fromEpub.bytes).includes(Buffer.from('%%EOF')));
  assert.equal(fromEpub.info.title, TITLE);
  assert.deepEqual(fromEpub.info.authors, [AUTHOR]);
  const readBack = await readPdf(fromEpub.bytes);
  assert.ok(readBack.pages >= 2, `expected a paginated PDF, got ${readBack.pages} pages`);
  assert.match(readBack.text, new RegExp(PHRASE_A));
  assert.match(readBack.text, new RegExp(PHRASE_B));
  assert.match(readBack.text, /Café/);
  assert.match(readBack.text, /Arrival/);
  assert.match(readBack.text, /Departure/);
  assert.match(readBack.text, /Bold/);
  assert.match(readBack.text, /italic/);
  assert.match(readBack.text, new RegExp(TITLE));
  assert.ok(readBack.images >= 1, 'PDF output should embed the chapter picture');
  assert.ok(readBack.outline.some((title) => /Arrival/.test(title)));
  assert.ok(readBack.outline.some((title) => /Departure/.test(title)));

  await init({ module_or_path: readFileSync(new URL('../vendor/boko/boko_bg.wasm', import.meta.url)) });
  const azw3 = await convertBook(sourcePdf, 'pdf', 'azw3', { name: 'probe.pdf' });
  assert.equal(azw3.info.title, TITLE);
  assert.deepEqual(azw3.info.authors, [AUTHOR]);
  assert.ok(Buffer.from(azw3.bytes).includes(Buffer.from('BOOKMOBI')));
  const azw3Epub = await convertBook(azw3.bytes, 'azw3', 'epub', { name: 'probe.azw3' });
  const azw3Text = [...unzip(azw3Epub.bytes).values()].map((file) => file.toString('utf8')).join('\n');
  assert.match(azw3Text, new RegExp(PHRASE_A));
  assert.match(azw3Text, new RegExp(PHRASE_B));
  assert.match(azw3Text, /Arrival/);

  const mobi = await convertBook(sourcePdf, 'pdf', 'mobi', { name: 'probe.pdf' });
  assert.equal(Buffer.from(mobi.bytes.subarray(60, 68)).toString('latin1'), 'BOOKMOBI');
  assert.equal(mobi.info.title, TITLE);
  assert.deepEqual(mobi.info.authors, [AUTHOR]);
  const mobiEpub = await convertBook(mobi.bytes, 'mobi', 'epub', { name: 'probe.mobi' });
  const mobiText = [...unzip(mobiEpub.bytes).values()].map((file) => file.toString('utf8')).join('\n');
  assert.match(mobiText, new RegExp(PHRASE_A));
  assert.match(mobiText, new RegExp(PHRASE_B));
  assert.match(mobiText, /Departure/);
});

function solidPng(size, r, g, b) {
  const pixels = new Uint8Array(size * size * 3);
  for (let i = 0; i < size * size; i++) {
    pixels[i * 3] = r;
    pixels[i * 3 + 1] = g;
    pixels[i * 3 + 2] = b;
  }
  return encodePng(size, size, pixels, 3);
}

async function textPdf(png) {
  const doc = await PDFDocument.create();
  doc.setTitle(TITLE);
  doc.setAuthor(AUTHOR);
  doc.setLanguage('en');
  const body = await doc.embedFont(StandardFonts.TimesRoman);
  const bold = await doc.embedFont(StandardFonts.TimesRomanBold);
  const image = await doc.embedPng(png);
  const page = doc.addPage([612, 792]);
  page.drawText('Arrival', { x: 72, y: 720, size: 22, font: bold });
  page.drawText(PHRASE_A, { x: 72, y: 680, size: 12, font: body });
  page.drawText(UNICODE, { x: 72, y: 660, size: 12, font: body });
  page.drawImage(image, { x: 72, y: 560, width: 64, height: 64 });
  const next = doc.addPage([612, 792]);
  next.drawText('Departure', { x: 72, y: 720, size: 22, font: bold });
  next.drawText(PHRASE_B, { x: 72, y: 680, size: 12, font: body });
  return doc.save();
}

async function imageOnlyPdf() {
  const doc = await PDFDocument.create();
  doc.setTitle('Scanned Harbor');
  doc.setAuthor('Page Scanner');
  doc.setLanguage('en');
  const image = await doc.embedPng(solidPng(8, 10, 20, 30));
  const page = doc.addPage([300, 400]);
  page.drawImage(image, { x: 40, y: 40, width: 220, height: 300 });
  return doc.save();
}

async function blankPdf() {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return doc.save();
}

async function readPdf(bytes) {
  await import('../vendor/pdfjs/pdf.worker.min.js');
  const pdfjs = await import('../vendor/pdfjs/pdf.min.js');
  const doc = await pdfjs.getDocument({
    data: Uint8Array.from(bytes),
    verbosity: 0,
    isEvalSupported: false,
    disableFontFace: true,
  }).promise;
  let text = '';
  let images = 0;
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    text += `${content.items.map((item) => item.str || '').join('\n')}\n`;
    const ops = await page.getOperatorList();
    for (const fn of ops.fnArray) {
      if (fn === pdfjs.OPS.paintImageXObject || fn === pdfjs.OPS.paintJpegXObject || fn === pdfjs.OPS.paintInlineImageXObject) {
        images += 1;
      }
    }
  }
  const outline = [];
  const walk = (items) => {
    for (const item of items || []) {
      if (item.title) outline.push(item.title);
      walk(item.items);
    }
  };
  try {
    walk(await doc.getOutline());
  } catch {
    /* Outline reading is part of the assertion below. */
  }
  return { text, pages: doc.numPages, images, outline };
}

function buildEpub(png) {
  const xhtml = (title, body) => `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${title}</title></head><body>${body}</body></html>`;
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:probe-harbor</dc:identifier>
    <dc:title>${TITLE}</dc:title>
    <dc:creator>${AUTHOR}</dc:creator>
    <dc:language>en</dc:language>
    <dc:description>A short harbor story.</dc:description>
  </metadata>
  <manifest>
    <item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="pic" href="pic.png" media-type="image/png"/>
  </manifest>
  <spine>
    <itemref idref="c1"/>
    <itemref idref="c2"/>
  </spine>
</package>`;
  return new Uint8Array(zip([
    { name: 'mimetype', data: 'application/epub+zip', store: true },
    { name: 'META-INF/container.xml', data: '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>' },
    { name: 'OEBPS/content.opf', data: opf },
    { name: 'OEBPS/c1.xhtml', data: xhtml('One', `<h1>Arrival</h1><p>${PHRASE_A}</p><p><b>Bold</b> and <i>italic</i> ${UNICODE}</p><img src="pic.png" alt="diagram"/>`) },
    { name: 'OEBPS/c2.xhtml', data: xhtml('Two', `<h1>Departure</h1><p>${PHRASE_B}</p><p>${'harbor '.repeat(900)}tail</p>`) },
    { name: 'OEBPS/nav.xhtml', data: xhtml('Contents', '<nav xmlns:epub="http://www.idpf.org/2007/ops" epub:type="toc"><ol><li><a href="c1.xhtml">Arrival</a></li><li><a href="c2.xhtml">Departure</a></li></ol></nav>') },
    { name: 'OEBPS/pic.png', data: png },
  ]));
}

function u16(n) {
  return Buffer.from([n & 255, (n >>> 8) & 255]);
}

function u32(n) {
  return Buffer.from([n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]);
}

function crc32(buf) {
  let c = ~0;
  for (const byte of buf) c = CRC[(c ^ byte) & 255] ^ (c >>> 8);
  return ~c >>> 0;
}

const CRC = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC[i] = c >>> 0;
}

function zip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name);
    const data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data);
    const method = file.store ? 0 : 8;
    const payload = method === 0 ? data : deflateRawSync(data);
    const flags = file.store ? 0 : 0x800;
    const local = Buffer.concat([
      u32(0x04034b50), u16(20), u16(flags), u16(method), u16(0), u16(0),
      u32(crc32(data)), u32(payload.length), u32(data.length),
      u16(name.length), u16(0), name, payload,
    ]);
    parts.push(local);
    central.push(Buffer.concat([
      u32(0x02014b50), u16(20), u16(20), u16(flags), u16(method), u16(0), u16(0),
      u32(crc32(data)), u32(payload.length), u32(data.length),
      u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), name,
    ]));
    offset += local.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.concat([
    u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length),
    u32(directory.length), u32(offset), u16(0),
  ]);
  return Buffer.concat([...parts, directory, end]);
}

function unzip(bytes) {
  const data = Buffer.from(bytes);
  let eocd = -1;
  for (let i = data.length - 22; i >= 0; i--) {
    if (data.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('not a zip');
  const count = data.readUInt16LE(eocd + 10);
  let offset = data.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let i = 0; i < count; i++) {
    const method = data.readUInt16LE(offset + 10);
    const compSize = data.readUInt32LE(offset + 20);
    const nameLen = data.readUInt16LE(offset + 28);
    const extraLen = data.readUInt16LE(offset + 30);
    const commentLen = data.readUInt16LE(offset + 32);
    const localOff = data.readUInt32LE(offset + 42);
    const name = data.subarray(offset + 46, offset + 46 + nameLen).toString();
    const localNameLen = data.readUInt16LE(localOff + 26);
    const localExtraLen = data.readUInt16LE(localOff + 28);
    const payloadOff = localOff + 30 + localNameLen + localExtraLen;
    const payload = data.subarray(payloadOff, payloadOff + compSize);
    files.set(name, method === 0 ? Buffer.from(payload) : inflateRawSync(payload));
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}
