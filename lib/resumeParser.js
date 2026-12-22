'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff']);
const OCR_SCRIPT = path.join(__dirname, 'ocr.ps1');

function runWindowsOCR(filePath) {
  if (process.platform !== 'win32' || !fs.existsSync(OCR_SCRIPT)) {
    return { text: '', error: 'Built-in Windows OCR requires Windows 10/11. On Linux/macOS, install Tesseract OCR.' };
  }
  try {
    const out = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', OCR_SCRIPT, '-FilePath', filePath],
      { encoding: 'utf8', timeout: 45000, maxBuffer: 5 * 1024 * 1024 }
    );
    return { text: String(out || '').trim(), error: null };
  } catch (err) {
    return { text: '', error: err.message };
  }
}

// Decode XML entities for DOCX text extraction
function decodeXmlEntities(str) {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)));
}

// Pure-Node ZIP entry reader for DOCX (no external dependencies)
function extractZipEntry(buffer, targetName) {
  // Scan local file headers (signature 0x04034b50) — also check central directory fallback
  const eocdSig = 0x06054b50;
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
    if (buffer.readUInt32LE(i) === eocdSig) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) return null;

  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  const cdEntries = buffer.readUInt16LE(eocdOffset + 10);
  let ptr = cdOffset;

  for (let i = 0; i < cdEntries; i++) {
    if (ptr + 46 > buffer.length || buffer.readUInt32LE(ptr) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(ptr + 10);
    const compSize = buffer.readUInt32LE(ptr + 20);
    const nameLen = buffer.readUInt16LE(ptr + 28);
    const extraLen = buffer.readUInt16LE(ptr + 30);
    const commentLen = buffer.readUInt16LE(ptr + 32);
    const localHeaderOffset = buffer.readUInt32LE(ptr + 42);
    const name = buffer.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8');

    if (name === targetName) {
      const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
      const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
      const compData = buffer.subarray(dataStart, dataStart + compSize);
      if (method === 0) return compData;
      if (method === 8) return zlib.inflateRawSync(compData);
      throw new Error(`Unsupported ZIP compression method: ${method}`);
    }
    ptr += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

function extractDocxText(buffer) {
  const xmlBuf = extractZipEntry(buffer, 'word/document.xml');
  if (!xmlBuf) return '';
  let xml = xmlBuf.toString('utf8');
  xml = xml
    .replace(/<w:tab\b[^>]*\/>/g, '\t')
    .replace(/<w:br\b[^>]*\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, '');
  return decodeXmlEntities(xml)
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Decode PDF literal strings inside (...) respecting backslash escapes
function unescapePdfString(s) {
  return s
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\([()\\])/g, '$1')
    .replace(/\\([0-7]{1,3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)));
}

function extractTextFromPdfStream(str) {
  const parts = [];
  // Match text-showing operators in BT...ET blocks
  const btBlocks = str.match(/BT[\s\S]*?ET/g) || [str];
  for (const block of btBlocks) {
    // Handle TJ arrays: [(Hello) -20 (World)] TJ
    const tjArrays = block.match(/\[([\s\S]*?)\]\s*TJ/g) || [];
    for (const arr of tjArrays) {
      const inner = arr.match(/\((?:\\.|[^\\()])*\)/g) || [];
      const line = inner.map((lit) => unescapePdfString(lit.slice(1, -1))).join('');
      if (line.trim()) parts.push(line);
    }
    // Handle simple Tj strings: (Hello World) Tj
    const tjSimple = block.match(/\((?:\\.|[^\\()])*\)\s*Tj/g) || [];
    for (const tok of tjSimple) {
      const match = tok.match(/\(([\s\S]*)\)\s*Tj/);
      if (match) {
        const line = unescapePdfString(match[1]);
        if (line.trim()) parts.push(line);
      }
    }
    if (parts.length && parts[parts.length - 1] !== '\n') parts.push('\n');
  }
  return parts
    .join(' ')
    .replace(/ *\n */g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Pure-Node PDF text extractor for standard text-based PDFs (FlateDecode streams + raw text streams)
function extractPdfText(buffer) {
  const latin = buffer.toString('latin1');
  const chunks = [];
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match;

  while ((match = streamRegex.exec(latin)) !== null) {
    const rawSlice = buffer.subarray(match.index + match[0].indexOf(match[1]), match.index + match[0].indexOf(match[1]) + match[1].length);
    const headerBefore = latin.slice(Math.max(0, match.index - 250), match.index);
    let decoded = null;

    if (/\/FlateDecode/.test(headerBefore)) {
      try {
        decoded = zlib.inflateSync(rawSlice).toString('latin1');
      } catch {
        // Fallback: some PDFs have trailing bytes
        try {
          decoded = zlib.inflateSync(rawSlice.subarray(0, rawSlice.length - 1)).toString('latin1');
        } catch {
          decoded = null;
        }
      }
    } else if (/BT[\s\S]*ET/.test(match[1])) {
      decoded = match[1];
    }

    if (decoded && (decoded.includes('Tj') || decoded.includes('TJ'))) {
      const txt = extractTextFromPdfStream(decoded);
      if (txt) chunks.push(txt);
    }
  }

  return chunks.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function extractTextFromBuffer(buffer, originalName = '') {
  const ext = path.extname(originalName).toLowerCase();
  try {
    if (ext === '.txt') {
      return { text: buffer.toString('utf8').trim(), method: 'plain-text' };
    }
    if (ext === '.docx') {
      const text = extractDocxText(buffer);
      return { text, method: text ? 'docx-xml' : 'docx-empty' };
    }
    if (IMAGE_EXTS.has(ext)) {
      const tmpPath = path.join(os.tmpdir(), `ascenso_ocr_${Date.now()}_${Math.random().toString(36).slice(2)}${ext}`);
      try {
        fs.writeFileSync(tmpPath, buffer);
        const ocr = runWindowsOCR(tmpPath);
        return { text: ocr.text, method: ocr.text ? 'image-ocr' : 'image-ocr-empty', error: ocr.error };
      } finally {
        try { fs.unlinkSync(tmpPath); } catch {}
      }
    }
    if (ext === '.pdf') {
      const text = extractPdfText(buffer);
      if (text && text.length >= 30) {
        return { text, method: 'pdf-text' };
      }
      // Scanned / image-based PDF fallback -> Windows OCR (renders pages via Windows.Data.Pdf)
      const tmpPath = path.join(os.tmpdir(), `ascenso_pdf_${Date.now()}_${Math.random().toString(36).slice(2)}.pdf`);
      try {
        fs.writeFileSync(tmpPath, buffer);
        const ocr = runWindowsOCR(tmpPath);
        if (ocr.text) return { text: ocr.text, method: 'pdf-ocr' };
        return { text: text || '', method: 'pdf-scanned-or-unsupported', error: ocr.error };
      } finally {
        try { fs.unlinkSync(tmpPath); } catch {}
      }
    }
    return { text: '', method: 'unsupported-binary' };
  } catch (err) {
    return { text: '', method: 'parse-error', error: err.message };
  }
}

function extractTextFromFile(filePath, originalName = '') {
  if (!filePath || !fs.existsSync(filePath)) return { text: '', method: 'missing' };
  const ext = path.extname(originalName || filePath).toLowerCase();
  if (IMAGE_EXTS.has(ext)) {
    const ocr = runWindowsOCR(filePath);
    return { text: ocr.text, method: ocr.text ? 'image-ocr' : 'image-ocr-empty', error: ocr.error };
  }
  const buf = fs.readFileSync(filePath);
  if (ext === '.pdf') {
    const text = extractPdfText(buf);
    if (text && text.length >= 30) return { text, method: 'pdf-text' };
    const ocr = runWindowsOCR(filePath);
    if (ocr.text) return { text: ocr.text, method: 'pdf-ocr' };
    return { text: text || '', method: 'pdf-scanned-or-unsupported', error: ocr.error };
  }
  return extractTextFromBuffer(buf, originalName || filePath);
}

module.exports = { extractTextFromBuffer, extractTextFromFile, IMAGE_EXTS };
