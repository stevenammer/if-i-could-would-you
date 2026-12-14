// CONTRACT v5 section 2: text extraction from a file the reader brought. Every input here is hostile.
// Nothing in a file is ever run: no macros, no scripts, no links followed, no remote loads, no entity expansion.
// The caller (lib/extract.mjs) runs this in a worker thread with a time limit and a memory limit; the zip-bomb bounds
// are enforced here by counting entries and actual inflated bytes, never by trusting the sizes a zip claims.
import { Unzip, UnzipInflate } from 'fflate';
import { parse as parseHtml } from 'parse5';

export const TEXT_EXTS = new Set(['txt', 'md', 'markdown', 'csv', 'tsv', 'yaml', 'yml', 'json', 'xml', 'html', 'htm', 'rtf', 'docx', 'odt', 'pdf']);
export const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'heic']);

export class ExtractError extends Error {
  // `detail` is server-log material only (error name/code/message from the parser that failed, never file
  // content): lib/extract.mjs logs it and strips it before the result reaches any caller or reader.
  constructor(code, message, detail = null) { super(message); this.code = code; this.detail = detail; }
}

// The loggable shape of a parser/worker failure: name, code and a bounded message. Nothing else crosses.
export function errorDetail(error) {
  if (!error || typeof error !== 'object') return { name: 'Error', code: null, message: String(error ?? 'unknown error').slice(0, 300) };
  return {
    name: String(error.name || 'Error').slice(0, 80),
    code: error.code === undefined || error.code === null ? null : String(error.code).slice(0, 80),
    message: String(error.message || error).slice(0, 300),
  };
}

// Reader-facing sentence for a failure on our side (worker died, parser would not load): it must never claim
// the format is unsupported, because the same file may read fine on a retry.
export const WORKER_FAILURE = "We couldn't read that file here. Try again, or paste the text instead.";

export function extOf(name) {
  const m = /\.([a-z0-9]{1,12})$/i.exec(String(name || ''));
  return m ? m[1].toLowerCase() : '';
}

const utf8 = (bytes) => new TextDecoder('utf-8', { fatal: false }).decode(bytes);
// Text the reader can read: no BOM, Unix newlines, no NULs or other control characters (tabs and newlines stay).
export function cleanText(text) {
  return String(text).replace(/^﻿/, '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{4,}/g, '\n\n\n').trim();
}

// Looks like text when it decodes as UTF-8 with almost no replacement characters and no NULs.
export function looksLikeText(bytes) {
  const sample = bytes.subarray(0, 64 * 1024);
  if (sample.includes(0)) return false;
  const text = utf8(sample);
  const bad = (text.match(/�/g) || []).length;
  return bad <= Math.max(2, text.length / 1000);
}

const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'", nbsp: ' ' };
// Only the five XML entities and numeric references. Declared (DTD) entities are never expanded.
export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,6});/gi, (all, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }
    return ENTITIES[e.toLowerCase()] ?? all;
  });
}

// ------------------------------------------------------------------ zip, bounded

export function bomb(message = 'That archive unpacks too big to read safely.') { return new ExtractError('zip_bomb', message); }

// Reads the entries `want(name)` asks for. Every entry counts toward the entry limit; every inflated byte of a wanted
// entry counts toward the size limit as it's produced, and the read stops the moment either is passed.
export function readZip(bytes, want, { maxEntries = 1000, maxBytes = 50 * 1024 * 1024 } = {}) {
  const out = new Map();
  let entries = 0;
  let total = 0;
  let declared = 0;
  const unzip = new Unzip((file) => {
    entries += 1;
    if (entries > maxEntries) throw bomb();
    if (Number.isFinite(file.originalSize)) { declared += file.originalSize; if (declared > maxBytes) throw bomb(); }
    if (!want(file.name)) return;
    const chunks = [];
    file.ondata = (err, chunk, final) => {
      if (err) throw new ExtractError('parse', 'That archive is damaged.', errorDetail(err));
      total += chunk.length;
      if (total > maxBytes) throw bomb();
      chunks.push(chunk);
      if (final) out.set(file.name, concat(chunks));
    };
    file.start();
  });
  unzip.register(UnzipInflate);
  try {
    unzip.push(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), true);
  } catch (error) {
    if (error instanceof ExtractError) throw error;
    throw new ExtractError('parse', 'That archive is damaged.', errorDetail(error));
  }
  return out;
}
function concat(chunks) {
  let n = 0;
  for (const c of chunks) n += c.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}
export const isZip = (bytes) => bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 3 || bytes[2] === 5) ;

// PDF magic: the %PDF-<version> header may sit anywhere in the first 1024 bytes (the spec allows leading
// junk). `strong` also demands the %%EOF trailer near the end, which is what lets magic override a lying
// extension (.txt/.md) without rerouting plain text that merely starts with "%PDF-".
export function isPdf(bytes, strong = false) {
  const head = Buffer.from(bytes.subarray(0, 1024)).toString('latin1');
  if (!/%PDF-\d\.\d/.test(head)) return false;
  if (!strong) return true;
  const tail = Buffer.from(bytes.subarray(Math.max(0, bytes.length - 2048))).toString('latin1');
  return tail.includes('%%EOF');
}

// ------------------------------------------------------------------ images: magic bytes, dimensions, metadata
// An image is what its bytes say it is, never what its name or MIME claim (redteam D5): the
// sniffed type is what reaches the vision provider, dimensions/pixels are bounded before the
// paid call, and photo metadata (EXIF/GPS, text chunks, comments) is stripped from
// PNG/JPEG/GIF/WebP before the bytes leave. HEIC metadata cannot be stripped safely here;
// the privacy page discloses that instead.

export const IMAGE_MAX_DIMENSION = 12_000;
export const IMAGE_MAX_PIXELS = 50_000_000;
const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'mif2', 'msf1', 'heif']);
const ascii = (bytes, at, len) => Buffer.from(bytes.subarray(at, at + len)).toString('latin1');

export function sniffImage(bytes) {
  if (!bytes || bytes.length < 12) return null;
  if (bytes[0] === 0x89 && ascii(bytes, 1, 3) === 'PNG' && bytes[4] === 0x0d && bytes[5] === 0x0a) return 'png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  if (ascii(bytes, 0, 6) === 'GIF87a' || ascii(bytes, 0, 6) === 'GIF89a') return 'gif';
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return 'webp';
  if (ascii(bytes, 4, 4) === 'ftyp' && HEIC_BRANDS.has(ascii(bytes, 8, 4))) return 'heic';
  return null;
}

const u16be = (b, at) => (b[at] << 8) | b[at + 1];
const u32be = (b, at) => ((b[at] << 24) >>> 0) + (b[at + 1] << 16) + (b[at + 2] << 8) + b[at + 3];
const u16le = (b, at) => b[at] | (b[at + 1] << 8);
const u24le = (b, at) => b[at] | (b[at + 1] << 8) | (b[at + 2] << 16);
const u32le = (b, at) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;

export function imageDimensions(kind, bytes) {
  try {
    if (kind === 'png') {
      if (ascii(bytes, 12, 4) !== 'IHDR' || bytes.length < 24) return null;
      return { width: u32be(bytes, 16), height: u32be(bytes, 20) };
    }
    if (kind === 'gif') return { width: u16le(bytes, 6), height: u16le(bytes, 8) };
    if (kind === 'jpeg') {
      let at = 2;
      while (at + 4 <= bytes.length) {
        if (bytes[at] !== 0xff) return null;
        let marker = bytes[at + 1];
        while (marker === 0xff && at + 2 < bytes.length) { at += 1; marker = bytes[at + 1]; }
        if (marker === 0xd9 || marker === 0xda) return null;
        const len = u16be(bytes, at + 2);
        if (len < 2 || at + 2 + len > bytes.length) return null;
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          return { height: u16be(bytes, at + 5), width: u16be(bytes, at + 7) };
        }
        at += 2 + len;
      }
      return null;
    }
    if (kind === 'webp') {
      const fourcc = ascii(bytes, 12, 4);
      if (fourcc === 'VP8X' && bytes.length >= 30) return { width: u24le(bytes, 24) + 1, height: u24le(bytes, 27) + 1 };
      if (fourcc === 'VP8L' && bytes.length >= 25) {
        const bits = u32le(bytes, 21);
        return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
      }
      if (fourcc === 'VP8 ' && bytes.length >= 30) {
        return { width: u16le(bytes, 26) & 0x3fff, height: u16le(bytes, 28) & 0x3fff };
      }
      return null;
    }
    if (kind === 'heic') {
      // The ispe box inside meta/iprp/ipco carries width/height; find it by name.
      for (let at = 4; at + 12 <= bytes.length; at++) {
        if (ascii(bytes, at, 4) === 'ispe') return { width: u32be(bytes, at + 8), height: u32be(bytes, at + 12) };
      }
      return null;
    }
  } catch { return null; }
  return null;
}

const PNG_KEEP = new Set(['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND', 'gAMA', 'cHRM', 'sRGB', 'acTL', 'fcTL', 'fdAT']);
function stripPng(bytes) {
  const parts = [bytes.subarray(0, 8)];
  let at = 8;
  while (at + 12 <= bytes.length) {
    const len = u32be(bytes, at);
    const type = ascii(bytes, at + 4, 4);
    if (at + 12 + len > bytes.length) break;
    if (PNG_KEEP.has(type)) parts.push(bytes.subarray(at, at + 12 + len));
    at += 12 + len;
    if (type === 'IEND') break;
  }
  return concat(parts);
}
function stripJpeg(bytes) {
  const parts = [bytes.subarray(0, 2)];
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) break;
    const marker = bytes[at + 1];
    if (marker === 0xda) { parts.push(bytes.subarray(at)); return concat(parts); } // scan data, to the end
    const len = u16be(bytes, at + 2);
    if (len < 2 || at + 2 + len > bytes.length) break;
    // Drop APP1 (EXIF/XMP), APP12/APP13 (camera/Photoshop notes) and comments; keep the rest.
    if (![0xe1, 0xec, 0xed, 0xfe].includes(marker)) parts.push(bytes.subarray(at, at + 2 + len));
    at += 2 + len;
  }
  parts.push(bytes.subarray(at));
  return concat(parts);
}
function stripGif(bytes) {
  // Walk the block structure; drop comment and application extensions (NETSCAPE looping stays).
  let at = 13;
  if (bytes[10] & 0x80) at += 3 * 2 ** ((bytes[10] & 0x07) + 1);
  const parts = [bytes.subarray(0, at)];
  const subBlocks = (from) => { let p = from; while (p < bytes.length && bytes[p] !== 0) p += 1 + bytes[p]; return Math.min(p + 1, bytes.length); };
  while (at < bytes.length) {
    const tag = bytes[at];
    if (tag === 0x3b) { parts.push(bytes.subarray(at, at + 1)); break; }
    if (tag === 0x21) {
      const label = bytes[at + 1];
      const end = subBlocks(at + 2);
      const netscape = label === 0xff && ascii(bytes, at + 3, 8) === 'NETSCAPE';
      if (label !== 0xfe && (label !== 0xff || netscape)) parts.push(bytes.subarray(at, end));
      at = end;
      continue;
    }
    if (tag === 0x2c) {
      let p = at + 10;
      if (bytes[at + 9] & 0x80) p += 3 * 2 ** ((bytes[at + 9] & 0x07) + 1);
      p += 1; // LZW minimum code size
      const end = subBlocks(p);
      parts.push(bytes.subarray(at, end));
      at = end;
      continue;
    }
    break; // unknown structure: keep the remainder rather than corrupt the picture
  }
  if (at < bytes.length && bytes[at] !== 0x3b) parts.push(bytes.subarray(at));
  return concat(parts);
}
function stripWebp(bytes) {
  const parts = [];
  let at = 12;
  while (at + 8 <= bytes.length) {
    const fourcc = ascii(bytes, at, 4);
    const len = u32le(bytes, at + 4);
    const end = at + 8 + len + (len % 2);
    if (end > bytes.length) break;
    if (fourcc !== 'EXIF' && fourcc !== 'XMP ') {
      const chunk = Uint8Array.from(bytes.subarray(at, end));
      if (fourcc === 'VP8X' && chunk.length > 8) chunk[8] &= ~0x0c; // clear EXIF/XMP feature flags
      parts.push(chunk);
    }
    at = end;
  }
  const body = concat(parts);
  const head = new Uint8Array(12);
  head.set(bytes.subarray(0, 12));
  const riffSize = 4 + body.length;
  head[4] = riffSize & 0xff; head[5] = (riffSize >> 8) & 0xff; head[6] = (riffSize >> 16) & 0xff; head[7] = (riffSize >> 24) & 0xff;
  return concat([head, body]);
}

// Metadata-stripped copy for the vision provider, or the original for HEIC (disclosed).
export function stripImageMetadata(kind, bytes) {
  if (kind === 'png') return stripPng(bytes);
  if (kind === 'jpeg') return stripJpeg(bytes);
  if (kind === 'gif') return stripGif(bytes);
  if (kind === 'webp') return stripWebp(bytes);
  return bytes;
}

// The checked image result, or an ExtractError the reader can act on. Throws before any paid call.
export function checkedImage(bytes) {
  const kind = sniffImage(bytes);
  if (!kind) throw new ExtractError('parse', "That file isn't really a picture we can read. Save it as a PNG or JPEG, or paste the text instead.");
  const dims = imageDimensions(kind, bytes);
  if (!dims || !dims.width || !dims.height) throw new ExtractError('parse', "That picture looks damaged. Save a fresh copy as a PNG or JPEG, or paste the text instead.");
  if (dims.width > IMAGE_MAX_DIMENSION || dims.height > IMAGE_MAX_DIMENSION || dims.width * dims.height > IMAGE_MAX_PIXELS) {
    throw new ExtractError('parse', "That picture is too large to read here. Save a smaller copy, or paste the text instead.");
  }
  const mime = { png: 'image/png', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic' }[kind];
  return { type: 'image', mime, width: dims.width, height: dims.height, bytes: stripImageMetadata(kind, bytes) };
}

// ------------------------------------------------------------------ formats

// Word (.docx): only word/document.xml is read. Paragraphs and breaks become newlines; everything else is dropped.
export function docxText(bytes, limits) {
  const files = readZip(bytes, (n) => n === 'word/document.xml', limits);
  const xml = files.get('word/document.xml');
  if (!xml) throw new ExtractError('parse', 'That document has no text we can find.');
  return xmlToText(utf8(xml), { para: /<\/w:p>/g, br: /<w:(?:br|cr)\b[^>]*\/?>/g, tab: /<w:tab\b[^>]*\/?>/g, keep: /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g });
}

// OpenDocument text (.odt): content.xml only.
export function odtText(bytes, limits) {
  const files = readZip(bytes, (n) => n === 'content.xml', limits);
  const xml = files.get('content.xml');
  if (!xml) throw new ExtractError('parse', 'That document has no text we can find.');
  let s = utf8(xml).replace(/<text:s(?:\s+text:c="(\d{1,4})")?\s*\/>/g, (_, c) => ' '.repeat(Math.min(Number(c) || 1, 50)))
    .replace(/<text:tab\s*\/>/g, '\t').replace(/<text:line-break\s*\/>/g, '\n').replace(/<\/text:(?:p|h)>/g, '\n');
  s = s.replace(/<[^>]*>/g, '');
  return decodeEntities(s);
}

function xmlToText(xml, { para, br, tab, keep }) {
  const marked = xml.replace(para, '\u0001').replace(br, '\u0002').replace(tab, '\u0003');
  const parts = [];
  // Walk the markers and the kept runs in document order.
  const re = new RegExp(`\u0001|\u0002|\u0003|${keep.source}`, 'g');
  let m;
  while ((m = re.exec(marked))) {
    if (m[0] === '\u0001' || m[0] === '\u0002') parts.push('\n');
    else if (m[0] === '\u0003') parts.push('\t');
    else parts.push(decodeEntities(m[1].replace(/<[^>]*>/g, '')));
  }
  return parts.join('');
}

// Plain XML: tags removed, the five entities decoded. A DOCTYPE (and any entities it declares) is dropped unread.
export function xmlText(text) {
  return decodeEntities(text.replace(/<!DOCTYPE[\s\S]*?(\[[\s\S]*?\])?\s*>/gi, '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, c) => c.replace(/</g, '\u0004'))
    .replace(/<\?[\s\S]*?\?>/g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/<\/?[^>]+>/g, ' ')).replace(/\u0004/g, '<');
}

// HTML: parsed by parse5 (a parser only: nothing loads, nothing runs). Text nodes outside script, style, template,
// noscript and head are kept; block elements start new lines.
const SKIP = new Set(['script', 'style', 'template', 'noscript', 'head', 'svg', 'math', 'iframe', 'object']);
const BLOCK = new Set(['p', 'div', 'br', 'li', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'section', 'article', 'header', 'footer', 'pre', 'blockquote', 'table', 'ul', 'ol', 'hr', 'dt', 'dd']);
export function htmlText(text) {
  const doc = parseHtml(text);
  const out = [];
  const stack = [doc];
  while (stack.length) {
    const node = stack.pop();
    if (node === '\n') { out.push('\n'); continue; }
    if (node.nodeName === '#text') { out.push(node.value); continue; }
    if (SKIP.has(node.nodeName)) continue;
    const kids = node.content?.childNodes || node.childNodes || [];
    if (BLOCK.has(node.nodeName)) stack.push('\n');
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
    if (BLOCK.has(node.nodeName)) stack.push('\n');
  }
  return out.join('').replace(/[ \t ]+/g, ' ').replace(/ *\n */g, '\n');
}

// RTF: a small reader. Groups that hold no reader text (fonts, colors, styles, pictures, objects, fields' instructions,
// any \* destination) are skipped; \par and \line are newlines; \'hh is a Windows-1252 byte; \uN is a code point.
const RTF_SKIP = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'fldinst', 'themedata', 'colorschememapping',
  'latentstyles', 'datastore', 'xmlnstbl', 'listtable', 'listoverridetable', 'rsidtbl', 'generator', 'header', 'footer', 'filetbl', 'revtbl']);
const CP1252 = { 0x80: 0x20ac, 0x82: 0x201a, 0x83: 0x192, 0x84: 0x201e, 0x85: 0x2026, 0x86: 0x2020, 0x87: 0x2021, 0x88: 0x2c6, 0x89: 0x2030, 0x8a: 0x160, 0x8b: 0x2039, 0x8c: 0x152, 0x8e: 0x17d, 0x91: 0x2018, 0x92: 0x2019, 0x93: 0x201c, 0x94: 0x201d, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014, 0x98: 0x2dc, 0x99: 0x2122, 0x9a: 0x161, 0x9b: 0x203a, 0x9c: 0x153, 0x9e: 0x17e, 0x9f: 0x178 };
export function rtfText(text) {
  if (!/^\s*\{\\rtf/.test(text)) throw new ExtractError('parse', "That file doesn't look like RTF.");
  const out = [];
  const stack = [];
  let skip = false;
  let uc = 1;
  let pendingSkip = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '{') { stack.push({ skip, uc }); i++; continue; }
    if (ch === '}') { const top = stack.pop(); if (top) { skip = top.skip; uc = top.uc; } i++; continue; }
    if (ch === '\\') {
      const next = text[i + 1];
      if (next === '\\' || next === '{' || next === '}') { if (!skip) out.push(next); i += 2; continue; }
      if (next === '*') { skip = true; i += 2; continue; }
      if (next === "'") {
        const code = parseInt(text.slice(i + 2, i + 4), 16);
        if (!skip && pendingSkip === 0 && Number.isFinite(code)) out.push(String.fromCharCode(CP1252[code] || code));
        else if (pendingSkip > 0) pendingSkip--;
        i += 4; continue;
      }
      if (next === '~') { if (!skip) out.push(' '); i += 2; continue; }
      if (next === '\n' || next === '\r') { if (!skip) out.push('\n'); i += 2; continue; }
      const m = /^\\([a-z]{1,32})(-?\d{1,10})? ?/i.exec(text.slice(i, i + 48));
      if (!m) { i += 2; continue; }
      const word = m[1];
      const arg = m[2] === undefined ? null : Number(m[2]);
      i += m[0].length;
      if (RTF_SKIP.has(word)) { skip = true; continue; }
      if (skip) continue;
      if (word === 'par' || word === 'line' || word === 'row' || word === 'sect' || word === 'page') out.push('\n');
      else if (word === 'tab' || word === 'cell') out.push('\t');
      else if (word === 'uc' && arg !== null) uc = Math.max(0, Math.min(arg, 4));
      else if (word === 'u' && arg !== null) { out.push(String.fromCodePoint((arg < 0 ? arg + 65536 : arg) & 0x1fffff || 0xfffd)); pendingSkip = uc; }
      else if (word === 'emdash' || word === 'endash') out.push('-');
      else if (word === 'lquote' || word === 'rquote') out.push("'");
      else if (word === 'ldblquote' || word === 'rdblquote') out.push('"');
      else if (word === 'bullet') out.push('*');
      continue;
    }
    if (ch === '\r' || ch === '\n') { i++; continue; }
    if (pendingSkip > 0) { pendingSkip--; i++; continue; }
    if (!skip) out.push(ch);
    i++;
  }
  return out.join('');
}

// ------------------------------------------------------------------ chat exports (ChatGPT and Claude)

// A ChatGPT export: conversations with a `mapping` of message nodes. The thread the reader last saw is current_node,
// walked back through its parents.
function chatgptConversation(c) {
  const mapping = c.mapping && typeof c.mapping === 'object' ? c.mapping : {};
  let id = typeof c.current_node === 'string' && mapping[c.current_node] ? c.current_node : null;
  const chain = [];
  const seen = new Set();
  if (!id) {
    // No current node: follow first children from the root.
    const root = Object.keys(mapping).find((k) => !mapping[k]?.parent);
    for (let k = root; k && !seen.has(k) && seen.size < 20_000; k = mapping[k]?.children?.[0]) { seen.add(k); chain.push(mapping[k]); }
  } else {
    for (let k = id; k && !seen.has(k) && seen.size < 20_000; k = mapping[k]?.parent) { seen.add(k); chain.unshift(mapping[k]); }
  }
  const messages = [];
  for (const node of chain) {
    const m = node?.message;
    const role = m?.author?.role;
    if (role !== 'user' && role !== 'assistant') continue;
    const parts = Array.isArray(m.content?.parts) ? m.content.parts.filter((p) => typeof p === 'string') : typeof m.content?.text === 'string' ? [m.content.text] : [];
    const text = parts.join('\n').trim();
    if (text) messages.push({ role, text });
  }
  return { ref: String(c.conversation_id || c.id || ''), title: String(c.title || ''), messages, provider: 'ChatGPT' };
}
// A Claude export: conversations with `chat_messages` from `human` and `assistant`.
function claudeConversation(c) {
  const messages = [];
  for (const m of Array.isArray(c.chat_messages) ? c.chat_messages : []) {
    const role = m?.sender === 'human' ? 'user' : m?.sender === 'assistant' ? 'assistant' : null;
    if (!role) continue;
    let text = typeof m.text === 'string' ? m.text : '';
    if (!text && Array.isArray(m.content)) text = m.content.filter((p) => p?.type === 'text' && typeof p.text === 'string').map((p) => p.text).join('\n');
    if (text.trim()) messages.push({ role, text: text.trim() });
  }
  return { ref: String(c.uuid || c.id || ''), title: String(c.name || c.title || ''), messages, provider: 'Claude' };
}
export function chatExport(value, { maxConversations = 500 } = {}) {
  const list = Array.isArray(value) ? value : value && typeof value === 'object' && (value.mapping || value.chat_messages) ? [value] : null;
  if (!list || !list.length) return null;
  const kind = list.every((c) => c && typeof c === 'object' && c.mapping && typeof c.mapping === 'object') ? 'chatgpt'
    : list.every((c) => c && typeof c === 'object' && Array.isArray(c.chat_messages)) ? 'claude' : null;
  if (!kind) return null;
  const used = new Set();
  return list.slice(0, maxConversations).map((c, i) => {
    const conv = kind === 'chatgpt' ? chatgptConversation(c) : claudeConversation(c);
    let ref = /^[A-Za-z0-9_-]{1,64}$/.test(conv.ref) ? conv.ref : `c${i + 1}`;
    if (used.has(ref)) ref = `c${i + 1}`;
    used.add(ref);
    const title = cleanText(conv.title).slice(0, 120) || `Conversation ${i + 1}`;
    const text = cleanText([title, ...conv.messages.map((m) => `${m.role === 'user' ? 'Me' : conv.provider}: ${m.text}`)].join('\n\n'));
    return { ref, title, provider: conv.provider, messages: conv.messages.length, text, bytes: Buffer.byteLength(text) };
  });
}

// ------------------------------------------------------------------ the dispatcher

// Returns { type: 'text', text } | { type: 'chat', conversations } | { type: 'image', mime }.
// Throws ExtractError('unsupported' | 'parse' | 'zip_bomb' | 'empty' | 'worker_error'). The code is the honest
// failure class: 'unsupported' only when we truly have no reader for the format, 'parse' when the file is a
// format we read but damaged or mislabeled, 'worker_error' when our side failed (parser would not load).
//
// Dispatch is extension first, corrected by magic bytes and MIME where the extension is missing, unknown, or
// provably lying: a real PDF (header + %%EOF) reads as a PDF even named .txt/.md or extensionless (Android
// pickers hand over both), zip bytes under a text name are refused as the archive they are rather than read
// as text, and a .docx/.odt/.zip without zip magic is damaged, not unsupported. Plain text that merely
// starts with "%PDF-" keeps reading as text under a text name (weak magic never overrides an extension).
export async function extractCore({ name, mime = '', bytes, limits = {} }) {
  const ext = extOf(name);
  const type = String(mime || '').toLowerCase().split(';')[0].trim();
  const zipLimits = { maxEntries: limits.zipMaxEntries ?? 1000, maxBytes: limits.zipMaxUncompressedBytes ?? 50 * 1024 * 1024 };
  // Images are decided by magic bytes: a picture under a text name still reads as a picture,
  // and a script/text/HTML file named .png is refused here, before any paid vision call.
  if (IMAGE_EXTS.has(ext) || /^image\/(png|jpe?g|webp|gif|heic|heif)$/i.test(mime) || sniffImage(bytes)) return checkedImage(bytes);
  const pdfMagic = isPdf(bytes);
  const zipMagic = isZip(bytes);
  const mimePdf = type === 'application/pdf' || type === 'application/x-pdf';
  const mimeDocx = type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const mimeOdt = type === 'application/vnd.oasis.opendocument.text';
  const mimeZip = type === 'application/zip' || type === 'application/x-zip-compressed';
  // Which container reader, if any, the evidence points at. Strong PDF magic beats every name; a .pdf name
  // or (with no usable extension) a PDF header/MIME goes to the PDF reader so a damaged PDF says so.
  const container = isPdf(bytes, true) || ext === 'pdf' || (!TEXT_EXTS.has(ext) && (pdfMagic || mimePdf)) ? 'pdf'
    : ext === 'docx' || (!TEXT_EXTS.has(ext) && mimeDocx) ? 'docx'
    : ext === 'odt' || (!TEXT_EXTS.has(ext) && mimeOdt) ? 'odt'
    : ext === 'zip' || (!TEXT_EXTS.has(ext) && (zipMagic || mimeZip)) ? 'zip'
    : null;
  let text;
  if (container === 'pdf') text = await pdfText(bytes);
  else if (container === 'docx' || container === 'odt') {
    if (!zipMagic) throw new ExtractError('parse', `That ${container === 'docx' ? 'Word document' : 'document'} is damaged, or it isn't really a .${container} file. Paste the text or save it as PDF.`);
    text = container === 'docx' ? docxText(bytes, zipLimits) : odtText(bytes, zipLimits);
  } else if (container === 'zip') {
    if (!zipMagic) throw new ExtractError('parse', "That archive is damaged, or it isn't really a .zip file. Paste the text or save it as PDF or a doc.");
    const files = readZip(bytes, (n) => /(^|\/)conversations\.json$/.test(n) && !n.startsWith('/') && !/(^|\/)\.\.(\/|$)/.test(n), zipLimits);
    const json = [...files.values()][0];
    let parsed = null;
    try { parsed = json ? JSON.parse(utf8(json)) : null; } catch { parsed = null; }
    const conversations = parsed ? chatExport(parsed, limits) : null;
    if (!conversations) throw new ExtractError('unsupported', unsupported('zip'));
    return { type: 'chat', conversations };
  } else if (zipMagic) {
    // Zip bytes under a text name (.txt/.md/.json/...): refuse as what it is; never decode archive bytes as text.
    throw new ExtractError('parse', `That file is really a zip archive, not a .${ext} file. Unzip it and bring the file inside, or paste the text.`);
  } else if (ext === 'rtf') text = rtfText(utf8(bytes));
  else if (ext === 'html' || ext === 'htm') text = htmlText(utf8(bytes));
  else if (ext === 'xml') text = xmlText(utf8(bytes));
  else if (ext === 'json') {
    const raw = utf8(bytes);
    let parsed;
    try { parsed = JSON.parse(raw); } catch { parsed = undefined; }
    const conversations = parsed === undefined ? null : chatExport(parsed, limits);
    if (conversations) return { type: 'chat', conversations };
    text = raw;
  } else if (TEXT_EXTS.has(ext) || /^text\//i.test(mime) || (!ext && looksLikeText(bytes))) {
    if (!looksLikeText(bytes)) {
      throw new ExtractError('parse', ext
        ? `That .${ext} file doesn't look like readable text, so it may be damaged or saved in another format. Paste the text or save it as ${saveAsAdvice(ext)}.`
        : "That file doesn't look like readable text, so it may be damaged or saved in another format. Paste the text or save it as PDF or a doc.");
    }
    text = utf8(bytes);
  } else throw new ExtractError('unsupported', unsupported(ext));
  text = cleanText(text);
  if (!text) throw new ExtractError('empty', `We couldn't find any text in that file. Paste the text or save it as ${saveAsAdvice(ext)}.`);
  return { type: 'text', text };
}

// The save-as advice must never name the format the reader already has: a refused .pdf is not fixed by saving it
// as PDF, and a refused .docx is not fixed by saving it as a doc.
function saveAsAdvice(ext) {
  if (ext === 'pdf') return 'a doc';
  if (ext === 'docx' || ext === 'doc' || ext === 'odt') return 'PDF';
  return 'PDF or a doc';
}

export function unsupported(ext) {
  return ext ? `We can't read .${ext} files yet. Paste the text or save it as ${saveAsAdvice(ext)}.` : "We can't read that file yet. Paste the text or save it as PDF or a doc.";
}

// PDF through unpdf (a serverless build of Mozilla's pdf.js). No eval, no font loading, no fetching anything: the
// document is given as bytes, and only its text content is read.
async function pdfText(bytes) {
  let getDocumentProxy, extractText;
  try {
    // The import is separate on purpose: if unpdf itself cannot load in this shape (bundled function, missing
    // external), that is our failure, not a damaged PDF and never "can't read .pdf files yet". The real error
    // rides along as log-only detail so production can name it.
    ({ getDocumentProxy, extractText } = await import('unpdf'));
  } catch (error) {
    throw new ExtractError('worker_error', WORKER_FAILURE, errorDetail(error));
  }
  let pdf;
  try {
    pdf = await getDocumentProxy(new Uint8Array(bytes), { isEvalSupported: false, disableFontFace: true, useSystemFonts: false, stopAtErrors: false,
      verbosity: 0, disableAutoFetch: true, disableStream: true, enableXfa: false, isOffscreenCanvasSupported: false, isImageDecoderSupported: false });
    const { text } = await extractText(pdf, { mergePages: true });
    return text;
  } catch (error) {
    throw new ExtractError('parse', "We couldn't read that PDF. Paste the text or save it as a doc.", errorDetail(error));
  } finally { try { await pdf?.destroy(); } catch {} }
}
