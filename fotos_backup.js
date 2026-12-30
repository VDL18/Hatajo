/**
 * Hatajo (Control Ganadero) — Respaldo opcional separado de fotografías (ZIP STORE)
 * Exportación e importación en micro-lotes sin compresión (método 0) para proteger la RAM.
 * Cero dependencias externas · ES6+ estándar · 100 % offline
 */
(function (global) {
  'use strict';

  const MANIFEST_FILENAME = 'hatajo_fotos_manifest.json';
  const MANIFEST_FORMAT = 'hatajo-fotos-zip';
  const MANIFEST_VERSION = 1;
  const MANIFEST_MAX_BYTES = 16 * 1024 * 1024;

  const EXPORT_BATCH_SIZE = 8;
  const IMPORT_BATCH_SIZE = 6;
  const MAX_PHOTOS_PER_ANIMAL = 3;
  const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
  const SHARE_SIZE_WARN_BYTES = 25 * 1024 * 1024;
  const EOCD_SEARCH_WINDOW = 65557;
  const MAX_ZIP_UINT32 = 0xFFFFFFFF;
  const MAX_ZIP_ENTRIES = 0xFFFF;
  const URL_REVOKE_DELAY_MS = 30000;

  const SIG_LOCAL_HEADER = 0x04034b50;
  const SIG_CENTRAL_HEADER = 0x02014b50;
  const SIG_EOCD = 0x06054b50;
  const SIG_ZIP64_LOCATOR = 0x07064b50;
  const ZIP_VERSION_STORE = 20;
  const ZIP_METHOD_STORE = 0;
  const ZIP_FLAG_ENCRYPTED = 0x0001;
  const ZIP_FLAG_UTF8 = 0x0800;

  const HOST_VIEWS = Object.freeze(['reportes-copias', 'reportes-fusionar']);

  /* ========================================================================
     Tabla CRC-32 estándar (polinomio 0xEDB88320)
     ======================================================================== */

  const CRC32_TABLE = (function buildCrc32Table() {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
      let c = i;
      for (let k = 0; k < 8; k += 1) {
        c = (c & 1) !== 0 ? ((0xEDB88320 ^ (c >>> 1)) >>> 0) : (c >>> 1);
      }
      table[i] = c >>> 0;
    }
    return table;
  })();

  function computeCrc32(bytes) {
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i += 1) {
      crc = (CRC32_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8)) >>> 0;
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  /* ========================================================================
     Codificación UTF-8 y utilidades puras
     ======================================================================== */

  const textEncoder = typeof TextEncoder === 'function' ? new TextEncoder() : null;
  const textDecoder = typeof TextDecoder === 'function' ? new TextDecoder('utf-8', { fatal: false }) : null;

  function encodeUtf8(str) {
    const text = String(str === null || typeof str === 'undefined' ? '' : str);
    if (textEncoder) {
      return textEncoder.encode(text);
    }
    const out = [];
    for (let i = 0; i < text.length; i += 1) {
      let code = text.charCodeAt(i);
      if (code < 0x80) {
        out.push(code);
      } else if (code < 0x800) {
        out.push(0xC0 | (code >> 6), 0x80 | (code & 0x3F));
      } else if (code >= 0xD800 && code <= 0xDBFF && i + 1 < text.length) {
        const next = text.charCodeAt(i + 1);
        code = 0x10000 + (((code & 0x3FF) << 10) | (next & 0x3FF));
        i += 1;
        out.push(
          0xF0 | (code >> 18),
          0x80 | ((code >> 12) & 0x3F),
          0x80 | ((code >> 6) & 0x3F),
          0x80 | (code & 0x3F)
        );
      } else {
        out.push(
          0xE0 | (code >> 12),
          0x80 | ((code >> 6) & 0x3F),
          0x80 | (code & 0x3F)
        );
      }
    }
    return new Uint8Array(out);
  }

  function decodeUtf8(bytes) {
    if (textDecoder) {
      return textDecoder.decode(bytes);
    }
    let out = '';
    for (let i = 0; i < bytes.length; i += 1) {
      out += String.fromCharCode(bytes[i]);
    }
    try {
      return decodeURIComponent(escape(out));
    } catch (_e) {
      return out;
    }
  }

  function isPlainObject(val) {
    return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
  }

  function isValidISODate(val) {
    if (typeof val !== 'string' || val.trim().length < 10) {
      return false;
    }
    return !Number.isNaN(Date.parse(val));
  }

  function getLocalDateStamp(dateObj) {
    const d = dateObj instanceof Date && !Number.isNaN(dateObj.getTime()) ? dateObj : new Date();
    const year = String(d.getFullYear());
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  function buildZipFileName(dateObj) {
    return `hatajo_fotos_${getLocalDateStamp(dateObj)}.zip`;
  }

  function encodeDosDateTime(dateObj) {
    const d = dateObj instanceof Date && !Number.isNaN(dateObj.getTime()) ? dateObj : new Date();
    const year = Math.min(2107, Math.max(1980, d.getFullYear()));
    const month = d.getMonth() + 1;
    const day = d.getDate();
    const hours = d.getHours();
    const minutes = d.getMinutes();
    const seconds = Math.floor(d.getSeconds() / 2);
    const dosTime = ((hours & 0x1F) << 11) | ((minutes & 0x3F) << 5) | (seconds & 0x1F);
    const dosDate = (((year - 1980) & 0x7F) << 9) | ((month & 0x0F) << 5) | (day & 0x1F);
    return { dosTime: dosTime & 0xFFFF, dosDate: dosDate & 0xFFFF };
  }

  function formatSizeMB(bytes) {
    const n = Number(bytes) || 0;
    if (n <= 0) return '0.00 MB';
    const mb = n / (1024 * 1024);
    return `${mb < 0.01 ? '0.01' : mb.toFixed(2)} MB`;
  }

  function escapeHTML(value) {
    if (host && typeof host.escapeHTML === 'function') {
      return host.escapeHTML(value);
    }
    const str = String(value === null || typeof value === 'undefined' ? '' : value);
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isQuotaError(err) {
    if (!err) return false;
    const name = err.name ? String(err.name) : '';
    const code = err.code ? String(err.code) : '';
    const msg = err.message ? String(err.message) : '';
    return name === 'QuotaExceededError' || code === 'QUOTA_EXCEEDED' || /quota/i.test(msg);
  }

  function makeCodedError(message, code, name) {
    const err = new Error(message);
    if (code) err.code = code;
    if (name) err.name = name;
    return err;
  }

  function yieldToMain() {
    if (typeof requestAnimationFrame === 'function') {
      return new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        const timer = setTimeout(finish, 32);
        requestAnimationFrame(() => {
          clearTimeout(timer);
          setTimeout(finish, 0);
        });
      });
    }
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  function readBlobArrayBuffer(blob) {
    if (!blob) {
      return Promise.reject(new Error('No se encontró contenido binario para leer.'));
    }
    if (typeof blob.arrayBuffer === 'function') {
      return blob.arrayBuffer();
    }
    return new Promise((resolve, reject) => {
      if (typeof FileReader !== 'function') {
        reject(new Error('Este entorno no permite leer datos binarios.'));
        return;
      }
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('No fue posible leer el binario de la fotografía.'));
      reader.readAsArrayBuffer(blob);
    });
  }

  function base64ToUint8Array(b64) {
    const clean = String(b64 || '').replace(/\s+/g, '');
    if (typeof atob === 'function') {
      const binary = atob(clean);
      const len = binary.length;
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i += 1) {
        bytes[i] = binary.charCodeAt(i) & 0xFF;
      }
      return bytes;
    }
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const lookup = new Uint8Array(128);
    for (let i = 0; i < chars.length; i += 1) {
      lookup[chars.charCodeAt(i)] = i;
    }
    const stripped = clean.replace(/=+$/, '');
    const outLen = Math.floor((stripped.length * 3) / 4);
    const bytes = new Uint8Array(outLen);
    let p = 0;
    for (let i = 0; i < stripped.length; i += 4) {
      const a = lookup[stripped.charCodeAt(i) & 0x7F];
      const b = lookup[stripped.charCodeAt(i + 1) & 0x7F];
      const c = i + 2 < stripped.length ? lookup[stripped.charCodeAt(i + 2) & 0x7F] : 0;
      const d = i + 3 < stripped.length ? lookup[stripped.charCodeAt(i + 3) & 0x7F] : 0;
      if (p < outLen) bytes[p++] = (a << 2) | (b >> 4);
      if (p < outLen) bytes[p++] = ((b & 0x0F) << 4) | (c >> 2);
      if (p < outLen) bytes[p++] = ((c & 0x03) << 6) | d;
    }
    return bytes;
  }

  function dataUrlToBytesAndMime(dataUrl) {
    const raw = String(dataUrl || '');
    const commaIdx = raw.indexOf(',');
    if (commaIdx < 0) {
      throw new Error('Formato de imagen data URL inválido.');
    }
    const header = raw.slice(5, commaIdx);
    const body = raw.slice(commaIdx + 1);
    const isBase64 = /;base64/i.test(header);
    const mimeMatch = header.match(/^([^;,]+)/);
    const mime = mimeMatch ? mimeMatch[1].trim().toLowerCase() : 'application/octet-stream';
    if (isBase64) {
      return { bytes: base64ToUint8Array(body), mime };
    }
    return { bytes: encodeUtf8(decodeURIComponent(body)), mime };
  }

  function detectImageMime(bytes) {
    if (!(bytes instanceof Uint8Array)) return '';
    // WebP: RIFF....WEBP
    if (
      bytes.length >= 12 &&
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
    ) {
      return 'image/webp';
    }
    // JPEG: FF D8 FF
    if (
      bytes.length >= 3 &&
      bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF
    ) {
      return 'image/jpeg';
    }
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
      bytes.length >= 8 &&
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47 &&
      bytes[4] === 0x0D && bytes[5] === 0x0A && bytes[6] === 0x1A && bytes[7] === 0x0A
    ) {
      return 'image/png';
    }
    return '';
  }

  function mimeToExtension(mime) {
    const clean = String(mime || '').toLowerCase();
    if (clean.indexOf('webp') !== -1) return 'webp';
    if (clean.indexOf('jpeg') !== -1 || clean.indexOf('jpg') !== -1) return 'jpg';
    if (clean.indexOf('png') !== -1) return 'png';
    return 'img';
  }

  function isSafeZipEntryName(name) {
    if (typeof name !== 'string' || name.length === 0 || name.length > 512) {
      return false;
    }
    if (/[\x00-\x1F\x7F]/.test(name)) {
      return false;
    }
    if (name.charAt(0) === '/' || name.charAt(0) === '\\') {
      return false;
    }
    if (/^[A-Za-z]:/.test(name)) {
      return false;
    }
    if (name.indexOf('\\') !== -1) {
      return false;
    }
    if (name.indexOf('..') !== -1) {
      return false;
    }
    return true;
  }

  function sanitizeAsciiSlug(raw, fallback) {
    const str = String(raw === null || typeof raw === 'undefined' ? '' : raw);
    const clean = str
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^A-Za-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40);
    return clean || fallback || 'foto';
  }

  function buildPhotoZipPath(photo, chapetaByAnimalId, mime, usedPaths) {
    const animalId = photo && photo.animal_id ? String(photo.animal_id) : 'animal';
    const chapeta = (chapetaByAnimalId && chapetaByAnimalId.get(animalId)) || '';
    const prefix = sanitizeAsciiSlug(chapeta || animalId.slice(0, 12), 'animal');
    const shortId = sanitizeAsciiSlug(photo && photo.id ? String(photo.id).slice(0, 8) : 'id', 'id');
    const ext = mimeToExtension(mime);
    let candidate = `fotos/${prefix}_${shortId}.${ext}`;
    let counter = 2;
    while (usedPaths.has(candidate)) {
      candidate = `fotos/${prefix}_${shortId}_${counter}.${ext}`;
      counter += 1;
    }
    usedPaths.add(candidate);
    return candidate;
  }

  function canShareZipFile(file) {
    try {
      if (
        !file ||
        typeof navigator === 'undefined' ||
        typeof navigator.share !== 'function' ||
        typeof navigator.canShare !== 'function' ||
        typeof File !== 'function'
      ) {
        return false;
      }
      return Boolean(navigator.canShare({ files: [file] }));
    } catch (_e) {
      return false;
    }
  }

  function getActiveDB() {
    return global.CG_DB || null;
  }

  function getActiveFotosModule() {
    return global.CG_FOTOS || null;
  }

  function getActiveHatoModule() {
    return global.CG_HATO || null;
  }

  /* ========================================================================
     Motor ZIP STORE (método 0) — Escritura incremental y lectura file.slice()
     ======================================================================== */

  function buildLocalHeaderBytes(nameBytes, crc32, size, dosTime, dosDate) {
    const header = new Uint8Array(30 + nameBytes.length);
    const dv = new DataView(header.buffer);
    dv.setUint32(0, SIG_LOCAL_HEADER, true);
    dv.setUint16(4, ZIP_VERSION_STORE, true);
    dv.setUint16(6, ZIP_FLAG_UTF8, true);
    dv.setUint16(8, ZIP_METHOD_STORE, true);
    dv.setUint16(10, dosTime, true);
    dv.setUint16(12, dosDate, true);
    dv.setUint32(14, crc32 >>> 0, true);
    dv.setUint32(18, size >>> 0, true);
    dv.setUint32(22, size >>> 0, true);
    dv.setUint16(26, nameBytes.length, true);
    dv.setUint16(28, 0, true);
    header.set(nameBytes, 30);
    return header;
  }

  function buildCentralHeaderBytes(entry) {
    const header = new Uint8Array(46 + entry.nameBytes.length);
    const dv = new DataView(header.buffer);
    dv.setUint32(0, SIG_CENTRAL_HEADER, true);
    dv.setUint16(4, ZIP_VERSION_STORE, true);
    dv.setUint16(6, ZIP_VERSION_STORE, true);
    dv.setUint16(8, ZIP_FLAG_UTF8, true);
    dv.setUint16(10, ZIP_METHOD_STORE, true);
    dv.setUint16(12, entry.dosTime, true);
    dv.setUint16(14, entry.dosDate, true);
    dv.setUint32(16, entry.crc32 >>> 0, true);
    dv.setUint32(20, entry.size >>> 0, true);
    dv.setUint32(24, entry.size >>> 0, true);
    dv.setUint16(28, entry.nameBytes.length, true);
    dv.setUint16(30, 0, true);
    dv.setUint16(32, 0, true);
    dv.setUint16(34, 0, true);
    dv.setUint16(36, 0, true);
    dv.setUint32(38, 0, true);
    dv.setUint32(42, entry.localHeaderOffset >>> 0, true);
    header.set(entry.nameBytes, 46);
    return header;
  }

  function createZipStoreBuilder() {
    const parts = [];
    const centralEntries = [];
    let offset = 0;

    function assertCanAdd(nameBytes, size) {
      if (centralEntries.length >= MAX_ZIP_ENTRIES) {
        throw makeCodedError('El respaldo excede el máximo de archivos soportados en formato ZIP estándar.', 'ZIP_LIMIT');
      }
      if (size < 0 || size > MAX_ZIP_UINT32) {
        throw makeCodedError('Una fotografía excede el tamaño soportado por el formato ZIP estándar.', 'ZIP_LIMIT');
      }
      const nextOffset = offset + 30 + nameBytes.length + size;
      if (nextOffset > MAX_ZIP_UINT32) {
        throw makeCodedError('El respaldo de fotos supera el límite de 4 GB del formato ZIP estándar.', 'ZIP_LIMIT');
      }
    }

    function addBlobEntry(name, blob, crc32, size, dateObj) {
      const nameBytes = encodeUtf8(name);
      assertCanAdd(nameBytes, size);
      const dt = encodeDosDateTime(dateObj);
      const localHeader = buildLocalHeaderBytes(nameBytes, crc32, size, dt.dosTime, dt.dosDate);
      const localHeaderOffset = offset;

      parts.push(localHeader);
      parts.push(blob);
      offset += localHeader.byteLength + size;

      centralEntries.push({
        nameBytes,
        crc32: crc32 >>> 0,
        size: size >>> 0,
        dosTime: dt.dosTime,
        dosDate: dt.dosDate,
        localHeaderOffset
      });
    }

    function addBytesEntry(name, bytes, dateObj) {
      const nameBytes = encodeUtf8(name);
      const size = bytes.byteLength;
      assertCanAdd(nameBytes, size);
      const crc32 = computeCrc32(bytes);
      const dt = encodeDosDateTime(dateObj);
      const localHeader = buildLocalHeaderBytes(nameBytes, crc32, size, dt.dosTime, dt.dosDate);
      const localHeaderOffset = offset;

      parts.push(localHeader);
      parts.push(bytes);
      offset += localHeader.byteLength + size;

      centralEntries.push({
        nameBytes,
        crc32: crc32 >>> 0,
        size: size >>> 0,
        dosTime: dt.dosTime,
        dosDate: dt.dosDate,
        localHeaderOffset
      });
    }

    function finalize() {
      const cdOffset = offset;
      let cdSize = 0;

      for (let i = 0; i < centralEntries.length; i += 1) {
        const ch = buildCentralHeaderBytes(centralEntries[i]);
        parts.push(ch);
        cdSize += ch.byteLength;
      }

      if (cdOffset + cdSize + 22 > MAX_ZIP_UINT32) {
        throw makeCodedError('El respaldo de fotos supera el límite de 4 GB del formato ZIP estándar.', 'ZIP_LIMIT');
      }

      const eocd = new Uint8Array(22);
      const dv = new DataView(eocd.buffer);
      dv.setUint32(0, SIG_EOCD, true);
      dv.setUint16(4, 0, true);
      dv.setUint16(6, 0, true);
      dv.setUint16(8, centralEntries.length, true);
      dv.setUint16(10, centralEntries.length, true);
      dv.setUint32(12, cdSize >>> 0, true);
      dv.setUint32(16, cdOffset >>> 0, true);
      dv.setUint16(20, 0, true);
      parts.push(eocd);

      const sizeBytes = cdOffset + cdSize + 22;
      const blob = new Blob(parts, { type: 'application/zip' });
      const entryCount = centralEntries.length;
      parts.length = 0;
      centralEntries.length = 0;
      return { blob, sizeBytes, entryCount };
    }

    return {
      addBlobEntry,
      addBytesEntry,
      finalize
    };
  }

  async function readSliceBytes(file, start, end) {
    if (!file || typeof file.slice !== 'function') {
      throw makeCodedError('No se puede leer parcialmente el archivo ZIP en este navegador.', 'INVALID_ZIP');
    }
    if (start < 0 || end < start || end > file.size) {
      throw makeCodedError('El archivo ZIP está truncado o sus posiciones internas son inválidas.', 'INVALID_ZIP');
    }
    const slice = file.slice(start, end);
    const buffer = await readBlobArrayBuffer(slice);
    return new Uint8Array(buffer);
  }

  async function findEocd(file) {
    if (!file || typeof file.size !== 'number' || file.size < 22) {
      throw makeCodedError('El archivo seleccionado no es un respaldo ZIP válido.', 'INVALID_ZIP');
    }

    const tailSize = Math.min(file.size, EOCD_SEARCH_WINDOW);
    const tailStart = file.size - tailSize;
    const tail = await readSliceBytes(file, tailStart, file.size);
    const dv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);

    let eocdPos = -1;
    for (let i = tail.length - 22; i >= 0; i -= 1) {
      if (dv.getUint32(i, true) === SIG_EOCD) {
        const commentLen = dv.getUint16(i + 20, true);
        if (i + 22 + commentLen === tail.length) {
          eocdPos = i;
          break;
        }
      }
    }

    if (eocdPos < 0) {
      throw makeCodedError('No se encontró la cabecera de cierre ZIP (EOCD). Verifique que el archivo esté completo.', 'INVALID_ZIP');
    }

    if (eocdPos >= 20 && dv.getUint32(eocdPos - 20, true) === SIG_ZIP64_LOCATOR) {
      throw makeCodedError('El formato ZIP64 no está soportado para restauración de fotos.', 'ZIP64_UNSUPPORTED');
    }

    const diskNo = dv.getUint16(eocdPos + 4, true);
    const cdDiskNo = dv.getUint16(eocdPos + 6, true);
    const entriesOnDisk = dv.getUint16(eocdPos + 8, true);
    const totalEntries = dv.getUint16(eocdPos + 10, true);
    const cdSize = dv.getUint32(eocdPos + 12, true);
    const cdOffset = dv.getUint32(eocdPos + 16, true);

    if (
      entriesOnDisk === MAX_ZIP_ENTRIES ||
      totalEntries === MAX_ZIP_ENTRIES ||
      cdSize === MAX_ZIP_UINT32 ||
      cdOffset === MAX_ZIP_UINT32
    ) {
      throw makeCodedError('El formato ZIP64 no está soportado para restauración de fotos.', 'ZIP64_UNSUPPORTED');
    }

    if (diskNo !== 0 || cdDiskNo !== 0 || entriesOnDisk !== totalEntries) {
      throw makeCodedError('No se admiten archivos ZIP divididos en múltiples partes.', 'INVALID_ZIP');
    }

    const eocdAbsOffset = tailStart + eocdPos;
    if (cdOffset + cdSize > eocdAbsOffset) {
      throw makeCodedError('El índice interno del archivo ZIP está dañado o fuera de rango.', 'INVALID_ZIP');
    }

    return {
      diskNo,
      cdDiskNo,
      totalEntries,
      cdSize,
      cdOffset,
      eocdAbsOffset
    };
  }

  async function parseZipCentralDirectory(file) {
    const eocd = await findEocd(file);
    const cdBytes = await readSliceBytes(file, eocd.cdOffset, eocd.cdOffset + eocd.cdSize);
    const dv = new DataView(cdBytes.buffer, cdBytes.byteOffset, cdBytes.byteLength);

    const entries = [];
    const entriesByName = new Map();
    let ptr = 0;

    for (let idx = 0; idx < eocd.totalEntries; idx += 1) {
      if (ptr + 46 > cdBytes.length) {
        throw makeCodedError('El directorio central del archivo ZIP está truncado.', 'INVALID_ZIP');
      }
      if (dv.getUint32(ptr, true) !== SIG_CENTRAL_HEADER) {
        throw makeCodedError('Se encontró una entrada corrupta en el directorio central del ZIP.', 'INVALID_ZIP');
      }

      const flags = dv.getUint16(ptr + 8, true);
      const compressionMethod = dv.getUint16(ptr + 10, true);
      const crc32 = dv.getUint32(ptr + 16, true) >>> 0;
      const compressedSize = dv.getUint32(ptr + 20, true) >>> 0;
      const uncompressedSize = dv.getUint32(ptr + 24, true) >>> 0;
      const nameLen = dv.getUint16(ptr + 28, true);
      const extraLen = dv.getUint16(ptr + 30, true);
      const commentLen = dv.getUint16(ptr + 32, true);
      const localHeaderOffset = dv.getUint32(ptr + 42, true) >>> 0;

      const entryEnd = ptr + 46 + nameLen + extraLen + commentLen;
      if (entryEnd > cdBytes.length) {
        throw makeCodedError('Los metadatos de una entrada ZIP están truncados.', 'INVALID_ZIP');
      }

      if (
        compressedSize === MAX_ZIP_UINT32 ||
        uncompressedSize === MAX_ZIP_UINT32 ||
        localHeaderOffset === MAX_ZIP_UINT32
      ) {
        throw makeCodedError('El formato ZIP64 no está soportado para restauración de fotos.', 'ZIP64_UNSUPPORTED');
      }

      const nameBytes = cdBytes.subarray(ptr + 46, ptr + 46 + nameLen);
      const name = decodeUtf8(nameBytes);

      if (!isSafeZipEntryName(name)) {
        throw makeCodedError('El archivo ZIP contiene una ruta no permitida o insegura.', 'UNSAFE_ZIP_PATH');
      }

      const entry = {
        name,
        flags,
        compressionMethod,
        crc32,
        compressedSize,
        uncompressedSize,
        localHeaderOffset
      };
      entries.push(entry);
      if (!entriesByName.has(name)) {
        entriesByName.set(name, entry);
      }

      ptr = entryEnd;
    }

    return { eocd, entries, entriesByName };
  }

  async function readZipEntryBytes(file, cdEntry, eocd, options = {}) {
    const maxBytes = (options && Number(options.maxBytes) > 0) ? Number(options.maxBytes) : MAX_PHOTO_BYTES;

    if (!cdEntry) {
      throw makeCodedError('No se encontró la entrada solicitada dentro del ZIP.', 'ENTRY_MISSING');
    }
    if ((cdEntry.flags & ZIP_FLAG_ENCRYPTED) !== 0) {
      throw makeCodedError('No se admiten archivos ZIP cifrados con contraseña.', 'ENCRYPTED_ENTRY');
    }
    if (cdEntry.compressionMethod !== ZIP_METHOD_STORE) {
      throw makeCodedError(
        `Método de compresión no soportado (${cdEntry.compressionMethod}). Este respaldo solo admite ZIP sin compresión (STORE).`,
        'UNSUPPORTED_COMPRESSION'
      );
    }
    if (cdEntry.compressedSize !== cdEntry.uncompressedSize) {
      throw makeCodedError('Los tamaños comprimido y original no coinciden en una entrada STORE.', 'INVALID_SIZE');
    }
    if (cdEntry.uncompressedSize <= 0 || cdEntry.uncompressedSize > maxBytes) {
      throw makeCodedError('El tamaño de la entrada está fuera del rango permitido.', 'INVALID_SIZE');
    }
    if (cdEntry.localHeaderOffset + 30 > eocd.cdOffset || cdEntry.localHeaderOffset + 30 > file.size) {
      throw makeCodedError('La cabecera local de la entrada está fuera de rango.', 'INVALID_LOCAL_HEADER');
    }

    const localHeader = await readSliceBytes(file, cdEntry.localHeaderOffset, cdEntry.localHeaderOffset + 30);
    const lhv = new DataView(localHeader.buffer, localHeader.byteOffset, localHeader.byteLength);
    if (lhv.getUint32(0, true) !== SIG_LOCAL_HEADER) {
      throw makeCodedError('Firma de cabecera local ZIP inválida.', 'INVALID_LOCAL_HEADER');
    }

    const localNameLen = lhv.getUint16(26, true);
    const localExtraLen = lhv.getUint16(28, true);
    const dataStart = cdEntry.localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + cdEntry.uncompressedSize;

    if (dataStart < cdEntry.localHeaderOffset + 30 || dataEnd > eocd.cdOffset || dataEnd > file.size) {
      throw makeCodedError('Los datos de la entrada exceden los límites del archivo ZIP.', 'INVALID_LOCAL_HEADER');
    }

    const dataBytes = await readSliceBytes(file, dataStart, dataEnd);
    if (dataBytes.byteLength !== cdEntry.uncompressedSize) {
      throw makeCodedError('La lectura de la entrada resultó incompleta.', 'INVALID_SIZE');
    }

    const actualCrc = computeCrc32(dataBytes);
    if ((actualCrc >>> 0) !== (cdEntry.crc32 >>> 0)) {
      throw makeCodedError('El archivo falló la verificación de integridad (CRC-32 no coincide).', 'CRC_MISMATCH');
    }

    return dataBytes;
  }

  /* ========================================================================
     Acceso IndexedDB liviano (sin cargar todos los blobs en RAM)
     ======================================================================== */

  async function getAllPhotoKeys() {
    const DB = getActiveDB();
    if (!DB || typeof DB.openDB !== 'function') {
      throw new Error('La base de datos local no está disponible.');
    }
    const db = await DB.openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('fotos', 'readonly');
      const store = tx.objectStore('fotos');
      let keys = [];

      if (typeof store.getAllKeys === 'function') {
        const req = store.getAllKeys();
        req.onsuccess = () => {
          keys = Array.isArray(req.result) ? req.result.slice() : [];
        };
      } else {
        const cursorReq = store.openKeyCursor();
        cursorReq.onsuccess = (event) => {
          const cursor = event.target.result;
          if (!cursor) return;
          keys.push(cursor.primaryKey);
          cursor.continue();
        };
      }

      tx.oncomplete = () => resolve(keys);
      tx.onerror = () => reject(new Error(`Error leyendo llaves de fotos: ${tx.error ? tx.error.message : 'fallo'}`));
      tx.onabort = () => reject(new Error(`Lectura de llaves de fotos abortada: ${tx.error ? tx.error.message : 'abortada'}`));
    });
  }

  async function getPhotosBatchByKeys(keys) {
    if (!Array.isArray(keys) || keys.length === 0) {
      return [];
    }
    const DB = getActiveDB();
    const db = await DB.openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('fotos', 'readonly');
      const store = tx.objectStore('fotos');
      const results = new Array(keys.length);

      for (let i = 0; i < keys.length; i += 1) {
        const idx = i;
        const req = store.get(keys[idx]);
        req.onsuccess = () => {
          results[idx] = req.result || null;
        };
      }

      tx.oncomplete = () => resolve(results);
      tx.onerror = () => reject(new Error(`Error leyendo lote de fotos: ${tx.error ? tx.error.message : 'fallo'}`));
      tx.onabort = () => reject(new Error(`Lectura de lote de fotos abortada: ${tx.error ? tx.error.message : 'abortada'}`));
    });
  }

  async function getAnimalChapetaMap() {
    const DB = getActiveDB();
    const animals = await DB.getAll('animales');
    const map = new Map();
    if (Array.isArray(animals)) {
      for (let i = 0; i < animals.length; i += 1) {
        const a = animals[i];
        if (a && a.id && a.deleted !== true) {
          map.set(String(a.id), a.chapeta ? String(a.chapeta).trim() : '');
        }
      }
    }
    return map;
  }

  async function getValidAnimalIdsSet() {
    const DB = getActiveDB();
    const animals = await DB.getAll('animales');
    const validIds = new Set();
    if (Array.isArray(animals)) {
      for (let i = 0; i < animals.length; i += 1) {
        const a = animals[i];
        if (a && a.id && a.deleted !== true) {
          validIds.add(String(a.id));
        }
      }
    }
    return validIds;
  }

  async function getLocalPhotoIndexSummary() {
    const DB = getActiveDB();
    const db = await DB.openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('fotos', 'readonly');
      const store = tx.objectStore('fotos');
      const existingIds = new Set();
      const countByAnimal = new Map();

      if (typeof store.getAllKeys === 'function') {
        const keysReq = store.getAllKeys();
        keysReq.onsuccess = () => {
          const allKeys = Array.isArray(keysReq.result) ? keysReq.result : [];
          for (let i = 0; i < allKeys.length; i += 1) {
            if (typeof allKeys[i] === 'string' && allKeys[i]) {
              existingIds.add(allKeys[i]);
            }
          }
        };
      } else {
        const pkReq = store.openKeyCursor();
        pkReq.onsuccess = (event) => {
          const cursor = event.target.result;
          if (!cursor) return;
          if (typeof cursor.primaryKey === 'string' && cursor.primaryKey) {
            existingIds.add(cursor.primaryKey);
          }
          cursor.continue();
        };
      }

      const animalIdx = store.index('animal_id');
      const idxCursorReq = animalIdx.openKeyCursor();
      idxCursorReq.onsuccess = (event) => {
        const cursor = event.target.result;
        if (!cursor) return;
        const animalId = typeof cursor.key === 'string' ? cursor.key : '';
        if (animalId) {
          countByAnimal.set(animalId, (countByAnimal.get(animalId) || 0) + 1);
        }
        cursor.continue();
      };

      tx.oncomplete = () => resolve({ existingIds, countByAnimal });
      tx.onerror = () => reject(new Error(`Error leyendo índice de fotos: ${tx.error ? tx.error.message : 'fallo'}`));
      tx.onabort = () => reject(new Error(`Lectura de índice de fotos abortada: ${tx.error ? tx.error.message : 'abortada'}`));
    });
  }

  function pickAvailableOrderSlot(preferredOrder, usedSlots) {
    const num = Number(preferredOrder);
    if (Number.isInteger(num) && num >= 1 && num <= MAX_PHOTOS_PER_ANIMAL && !usedSlots.has(num)) {
      return num;
    }
    for (let slot = 1; slot <= MAX_PHOTOS_PER_ANIMAL; slot += 1) {
      if (!usedSlots.has(slot)) {
        return slot;
      }
    }
    return 1;
  }

  async function writePhotosMicroBatch(preparedRecords) {
    if (!Array.isArray(preparedRecords) || preparedRecords.length === 0) {
      return { imported: 0, alreadyExists: 0, capped: 0, writtenIds: [], writtenAnimalCounts: new Map() };
    }

    const DB = getActiveDB();
    const db = await DB.openDB();

    const uniqueAnimalIds = [];
    const seenAnimals = new Set();
    for (let i = 0; i < preparedRecords.length; i += 1) {
      const aid = preparedRecords[i].animal_id;
      if (!seenAnimals.has(aid)) {
        seenAnimals.add(aid);
        uniqueAnimalIds.push(aid);
      }
    }

    return new Promise((resolve, reject) => {
      const tx = db.transaction('fotos', 'readwrite');
      const store = tx.objectStore('fotos');
      const animalIdx = store.index('animal_id');

      const existsById = new Map();
      const animalState = new Map();
      let pendingReads = preparedRecords.length + uniqueAnimalIds.length;
      let commitStarted = false;
      let lastError = null;
      let rejected = false;

      const outcome = {
        imported: 0,
        alreadyExists: 0,
        capped: 0,
        writtenIds: [],
        writtenAnimalCounts: new Map()
      };

      const rejectOnce = (err) => {
        if (rejected) return;
        rejected = true;
        reject(err);
      };

      const buildTxError = (fallbackMsg) => {
        const rawErr = lastError || tx.error;
        if (isQuotaError(rawErr)) {
          return makeCodedError(
            'El teléfono se quedó sin espacio disponible para seguir guardando fotografías.',
            'QUOTA_EXCEEDED',
            'QuotaExceededError'
          );
        }
        const detail = rawErr && rawErr.message ? `: ${rawErr.message}` : '';
        return new Error(`${fallbackMsg}${detail}`);
      };

      const tryCommitBatch = () => {
        if (commitStarted || pendingReads > 0 || rejected) return;
        commitStarted = true;

        try {
          for (let i = 0; i < preparedRecords.length; i += 1) {
            const rec = preparedRecords[i];
            if (existsById.get(rec.id)) {
              outcome.alreadyExists += 1;
              continue;
            }
            let st = animalState.get(rec.animal_id);
            if (!st) {
              st = { count: 0, usedSlots: new Set() };
              animalState.set(rec.animal_id, st);
            }
            if (st.count >= MAX_PHOTOS_PER_ANIMAL) {
              outcome.capped += 1;
              continue;
            }

            const assignedOrden = pickAvailableOrderSlot(rec.orden, st.usedSlots);
            const finalRecord = Object.assign({}, rec, {
              orden: assignedOrden,
              deleted: false
            });

            store.put(finalRecord);
            existsById.set(finalRecord.id, true);
            st.count += 1;
            st.usedSlots.add(assignedOrden);
            outcome.imported += 1;
            outcome.writtenIds.push(finalRecord.id);
            outcome.writtenAnimalCounts.set(finalRecord.animal_id, st.count);
          }
        } catch (err) {
          lastError = err;
          try {
            tx.abort();
          } catch (_abortErr) { /* noop */ }
          rejectOnce(buildTxError('No se pudo guardar el lote de fotos'));
        }
      };

      try {
        for (let i = 0; i < preparedRecords.length; i += 1) {
          const id = preparedRecords[i].id;
          const req = typeof store.getKey === 'function' ? store.getKey(id) : store.get(id);
          req.onsuccess = () => {
            existsById.set(id, typeof req.result !== 'undefined' && req.result !== null);
            pendingReads -= 1;
            tryCommitBatch();
          };
          req.onerror = (event) => {
            lastError = (event && event.target && event.target.error) ? event.target.error : req.error;
          };
        }

        for (let j = 0; j < uniqueAnimalIds.length; j += 1) {
          const animalId = uniqueAnimalIds[j];
          const req = animalIdx.getAll(animalId);
          req.onsuccess = () => {
            const rows = Array.isArray(req.result) ? req.result : [];
            const usedSlots = new Set();
            let count = 0;
            for (let k = 0; k < rows.length; k += 1) {
              const row = rows[k];
              if (!row || row.deleted === true) continue;
              count += 1;
              const ord = Number(row.orden);
              if (Number.isInteger(ord) && ord >= 1 && ord <= MAX_PHOTOS_PER_ANIMAL) {
                usedSlots.add(ord);
              }
            }
            animalState.set(animalId, { count, usedSlots });
            pendingReads -= 1;
            tryCommitBatch();
          };
          req.onerror = (event) => {
            lastError = (event && event.target && event.target.error) ? event.target.error : req.error;
          };
        }
      } catch (err) {
        lastError = err;
        try {
          tx.abort();
        } catch (_abortErr) { /* noop */ }
        rejectOnce(buildTxError('No se pudo preparar el lote de fotos'));
        return;
      }

      tx.onerror = (event) => {
        if (event && event.target && event.target.error) {
          lastError = event.target.error;
        } else if (tx.error) {
          lastError = tx.error;
        }
      };

      tx.onabort = () => {
        rejectOnce(buildTxError('La escritura del lote de fotos fue revertida'));
      };

      tx.oncomplete = () => {
        resolve(outcome);
      };
    });
  }

  /* ========================================================================
     Conversión unitaria de registros y lógica principal (Exportar / Importar)
     ======================================================================== */

  async function extractPhotoBinaryForExport(record) {
    if (!record || record.deleted === true) {
      return null;
    }

    const rawBlob = record.blob;
    const fallbackMime = typeof record.mime === 'string' && record.mime.trim()
      ? record.mime.trim().toLowerCase()
      : 'image/webp';

    if (typeof Blob === 'function' && rawBlob instanceof Blob) {
      const buffer = await readBlobArrayBuffer(rawBlob);
      const bytes = new Uint8Array(buffer);
      if (bytes.byteLength === 0) return null;
      const detectedMime = detectImageMime(bytes);
      const mime = detectedMime || rawBlob.type || fallbackMime;
      const crc32 = computeCrc32(bytes);
      const size = bytes.byteLength;
      return { blob: rawBlob, crc32, size, mime };
    }

    if (rawBlob instanceof Uint8Array) {
      if (rawBlob.byteLength === 0) return null;
      const detectedMime = detectImageMime(rawBlob);
      const mime = detectedMime || fallbackMime;
      const crc32 = computeCrc32(rawBlob);
      const size = rawBlob.byteLength;
      return { blob: new Blob([rawBlob], { type: mime }), crc32, size, mime };
    }

    if (rawBlob instanceof ArrayBuffer) {
      const bytes = new Uint8Array(rawBlob);
      if (bytes.byteLength === 0) return null;
      const detectedMime = detectImageMime(bytes);
      const mime = detectedMime || fallbackMime;
      const crc32 = computeCrc32(bytes);
      const size = bytes.byteLength;
      return { blob: new Blob([bytes], { type: mime }), crc32, size, mime };
    }

    if (typeof rawBlob === 'string' && rawBlob.indexOf('data:') === 0) {
      const parsed = dataUrlToBytesAndMime(rawBlob);
      if (parsed.bytes.byteLength === 0) return null;
      const detectedMime = detectImageMime(parsed.bytes);
      const mime = detectedMime || parsed.mime || fallbackMime;
      const crc32 = computeCrc32(parsed.bytes);
      const size = parsed.bytes.byteLength;
      return { blob: new Blob([parsed.bytes], { type: mime }), crc32, size, mime };
    }

    return null;
  }

  function buildManifestEntry(photo, zipPath, mime, sizeBytes) {
    const ordenNum = Number(photo.orden);
    const orden = Number.isInteger(ordenNum) && ordenNum >= 1 && ordenNum <= MAX_PHOTOS_PER_ANIMAL
      ? ordenNum
      : 1;
    const widthNum = Number(photo.width);
    const heightNum = Number(photo.height);
    const nowISO = new Date().toISOString();
    const createdAt = isValidISODate(photo.created_at) ? photo.created_at : nowISO;
    const updatedAt = isValidISODate(photo.updated_at) ? photo.updated_at : createdAt;

    return {
      zip_path: zipPath,
      id: String(photo.id).trim(),
      animal_id: String(photo.animal_id).trim(),
      orden,
      mime: String(mime || photo.mime || 'image/webp'),
      size_bytes: sizeBytes,
      width: Number.isFinite(widthNum) && widthNum >= 0 ? Math.trunc(widthNum) : 0,
      height: Number.isFinite(heightNum) && heightNum >= 0 ? Math.trunc(heightNum) : 0,
      created_at: createdAt,
      updated_at: updatedAt,
      deleted: false
    };
  }

  async function exportPhotosToZip(options = {}) {
    const onProgress = options && typeof options.onProgress === 'function' ? options.onProgress : null;
    const shouldCancel = options && typeof options.shouldCancel === 'function' ? options.shouldCancel : () => false;
    const nowDate = (options && options.now instanceof Date) ? options.now : new Date();

    const keys = await getAllPhotoKeys();
    if (!keys || keys.length === 0) {
      throw makeCodedError('No hay fotografías guardadas en este teléfono para exportar.', 'NO_PHOTOS');
    }

    const chapetaByAnimalId = await getAnimalChapetaMap();
    const zipBuilder = createZipStoreBuilder();
    const usedPaths = new Set();
    const manifestEntries = [];

    const total = keys.length;
    let processed = 0;
    let exported = 0;
    let skipped = 0;
    let cancelled = false;

    for (let start = 0; start < total; start += EXPORT_BATCH_SIZE) {
      if (shouldCancel()) {
        cancelled = true;
        break;
      }

      const batchKeys = keys.slice(start, start + EXPORT_BATCH_SIZE);
      // Transacción readonly corta; se cierra antes de calcular CRC-32
      const records = await getPhotosBatchByKeys(batchKeys);

      for (let i = 0; i < records.length; i += 1) {
        if (shouldCancel()) {
          cancelled = true;
          break;
        }

        const photo = records[i];
        processed += 1;

        if (!photo || photo.deleted === true || !photo.id || !photo.animal_id) {
          skipped += 1;
          continue;
        }

        const binary = await extractPhotoBinaryForExport(photo);
        if (!binary) {
          skipped += 1;
          continue;
        }

        const zipPath = buildPhotoZipPath(photo, chapetaByAnimalId, binary.mime, usedPaths);
        zipBuilder.addBlobEntry(zipPath, binary.blob, binary.crc32, binary.size, nowDate);
        manifestEntries.push(buildManifestEntry(photo, zipPath, binary.mime, binary.size));
        exported += 1;
      }

      if (onProgress) {
        onProgress({ processed, total, exported, skipped });
      }

      if (cancelled) {
        break;
      }

      await yieldToMain();
    }

    if (cancelled) {
      return {
        cancelled: true,
        blob: null,
        fileName: '',
        totalPhotos: exported,
        skipped,
        sizeBytes: 0
      };
    }

    if (exported === 0) {
      throw makeCodedError('No se encontraron fotografías activas válidas para exportar.', 'NO_PHOTOS');
    }

    const manifest = {
      format: MANIFEST_FORMAT,
      version: MANIFEST_VERSION,
      created_at: nowDate.toISOString(),
      app: 'Hatajo',
      total_fotos: manifestEntries.length,
      entries: manifestEntries
    };
    const manifestBytes = encodeUtf8(JSON.stringify(manifest));
    zipBuilder.addBytesEntry(MANIFEST_FILENAME, manifestBytes, nowDate);

    const finalized = zipBuilder.finalize();
    const fileName = buildZipFileName(nowDate);

    return {
      cancelled: false,
      blob: finalized.blob,
      fileName,
      totalPhotos: manifestEntries.length,
      skipped,
      sizeBytes: finalized.sizeBytes
    };
  }

  function validateManifestStructure(parsed) {
    if (!isPlainObject(parsed)) {
      throw makeCodedError('El manifiesto del respaldo de fotos no tiene un formato JSON válido.', 'INVALID_MANIFEST');
    }
    if (parsed.format !== MANIFEST_FORMAT) {
      throw makeCodedError('Este archivo ZIP no corresponde a un respaldo de fotos de Hatajo.', 'INVALID_MANIFEST');
    }
    if (parsed.version !== MANIFEST_VERSION) {
      throw makeCodedError(`Versión de respaldo de fotos no compatible (${String(parsed.version)}).`, 'INVALID_MANIFEST');
    }
    if (!Array.isArray(parsed.entries)) {
      throw makeCodedError('El manifiesto del archivo ZIP no contiene la lista de fotografías.', 'INVALID_MANIFEST');
    }
    return parsed;
  }

  function normalizeManifestEntryRef(rawEntry) {
    if (!isPlainObject(rawEntry)) return null;
    const id = typeof rawEntry.id === 'string' ? rawEntry.id.trim() : '';
    const animalId = typeof rawEntry.animal_id === 'string' ? rawEntry.animal_id.trim() : '';
    const zipPath = typeof rawEntry.zip_path === 'string' ? rawEntry.zip_path : '';
    if (!id || !animalId || !zipPath || !isSafeZipEntryName(zipPath)) {
      return null;
    }
    const ordenNum = Number(rawEntry.orden);
    const orden = Number.isInteger(ordenNum) && ordenNum >= 1 && ordenNum <= MAX_PHOTOS_PER_ANIMAL ? ordenNum : 1;
    const widthNum = Number(rawEntry.width);
    const heightNum = Number(rawEntry.height);
    return {
      id,
      animal_id: animalId,
      zip_path: zipPath,
      orden,
      mime: typeof rawEntry.mime === 'string' ? rawEntry.mime.trim().toLowerCase() : '',
      width: Number.isFinite(widthNum) && widthNum >= 0 ? Math.trunc(widthNum) : 0,
      height: Number.isFinite(heightNum) && heightNum >= 0 ? Math.trunc(heightNum) : 0,
      created_at: isValidISODate(rawEntry.created_at) ? rawEntry.created_at : '',
      updated_at: isValidISODate(rawEntry.updated_at) ? rawEntry.updated_at : ''
    };
  }

  async function inspectPhotoBackupZip(file) {
    if (!file || typeof file.size !== 'number' || file.size <= 0) {
      throw makeCodedError('Seleccione un archivo ZIP válido.', 'INVALID_ZIP');
    }

    const zipIndex = await parseZipCentralDirectory(file);
    const manifestEntry = zipIndex.entriesByName.get(MANIFEST_FILENAME);
    if (!manifestEntry) {
      throw makeCodedError(`El archivo ZIP no contiene el manifiesto "${MANIFEST_FILENAME}".`, 'INVALID_MANIFEST');
    }

    const manifestBytes = await readZipEntryBytes(file, manifestEntry, zipIndex.eocd, {
      maxBytes: MANIFEST_MAX_BYTES
    });

    let parsedManifest;
    try {
      parsedManifest = JSON.parse(decodeUtf8(manifestBytes));
    } catch (_e) {
      throw makeCodedError('No se pudo leer el manifiesto JSON dentro del archivo ZIP.', 'INVALID_MANIFEST');
    }
    const manifest = validateManifestStructure(parsedManifest);

    const validAnimalIds = await getValidAnimalIdsSet();
    const localSummary = await getLocalPhotoIndexSummary();
    const projectedCounts = new Map(localSummary.countByAnimal);
    const seenIds = new Set();

    let toImport = 0;
    let importBytes = 0;
    let totalZipPhotoBytes = 0;
    let alreadyExists = 0;
    let orphans = 0;
    let capped = 0;
    let invalidInZip = 0;

    for (let i = 0; i < manifest.entries.length; i += 1) {
      const ref = normalizeManifestEntryRef(manifest.entries[i]);
      if (!ref) {
        invalidInZip += 1;
        continue;
      }

      const cdEntry = zipIndex.entriesByName.get(ref.zip_path);
      if (cdEntry && cdEntry.uncompressedSize > 0) {
        totalZipPhotoBytes += cdEntry.uncompressedSize;
      }

      if (localSummary.existingIds.has(ref.id) || seenIds.has(ref.id)) {
        alreadyExists += 1;
        continue;
      }
      seenIds.add(ref.id);

      if (!validAnimalIds.has(ref.animal_id)) {
        orphans += 1;
        continue;
      }

      const isEntryUsable = Boolean(
        cdEntry &&
        (cdEntry.flags & ZIP_FLAG_ENCRYPTED) === 0 &&
        cdEntry.compressionMethod === ZIP_METHOD_STORE &&
        cdEntry.compressedSize === cdEntry.uncompressedSize &&
        cdEntry.uncompressedSize > 0 &&
        cdEntry.uncompressedSize <= MAX_PHOTO_BYTES
      );
      if (!isEntryUsable) {
        invalidInZip += 1;
        continue;
      }

      const currentCount = projectedCounts.get(ref.animal_id) || 0;
      if (currentCount >= MAX_PHOTOS_PER_ANIMAL) {
        capped += 1;
        continue;
      }

      projectedCounts.set(ref.animal_id, currentCount + 1);
      toImport += 1;
      importBytes += cdEntry.uncompressedSize;
    }

    let storageWarning = false;
    let storageAvailableBytes = null;
    try {
      if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.estimate === 'function') {
        const estimate = await navigator.storage.estimate();
        if (estimate && typeof estimate.quota === 'number' && estimate.quota > 0) {
          const usage = typeof estimate.usage === 'number' && estimate.usage >= 0 ? estimate.usage : 0;
          const available = Math.max(0, estimate.quota - usage);
          storageAvailableBytes = available;
          const required = Math.max(Math.ceil(importBytes * 1.25), importBytes + 5 * 1024 * 1024);
          if (importBytes > 0 && available < required) {
            storageWarning = true;
          }
        }
      }
    } catch (_estErr) { /* noop */ }

    return {
      fileName: file.name ? String(file.name) : 'respaldo_fotos.zip',
      fileSizeBytes: file.size,
      manifestCreatedAt: isValidISODate(manifest.created_at) ? manifest.created_at : '',
      totalInZip: manifest.entries.length,
      totalZipPhotoBytes,
      toImport,
      importBytes,
      alreadyExists,
      orphans,
      capped,
      invalidInZip,
      storageWarning,
      storageAvailableBytes,
      manifest,
      zipIndex
    };
  }

  async function importPhotosFromZip(file, previewArg, options = {}) {
    const onProgress = options && typeof options.onProgress === 'function' ? options.onProgress : null;
    const shouldCancel = options && typeof options.shouldCancel === 'function' ? options.shouldCancel : () => false;

    const preview = previewArg || await inspectPhotoBackupZip(file);
    const validAnimalIds = await getValidAnimalIdsSet();
    const localSummary = await getLocalPhotoIndexSummary();
    const existingIds = new Set(localSummary.existingIds);
    const countByAnimal = new Map(localSummary.countByAnimal);
    const seenIds = new Set();

    const entries = preview.manifest.entries;
    const total = entries.length;
    const nowISO = new Date().toISOString();

    let processed = 0;
    let imported = 0;
    let alreadyExists = 0;
    let orphans = 0;
    let capped = 0;
    let corrupted = 0;
    let cancelled = false;
    let quotaExceeded = false;
    let batch = [];

    const flushBatch = async () => {
      if (batch.length === 0) return;
      const toWrite = batch;
      batch = [];
      try {
        const res = await writePhotosMicroBatch(toWrite);
        imported += res.imported;
        alreadyExists += res.alreadyExists;
        capped += res.capped;
        for (let i = 0; i < res.writtenIds.length; i += 1) {
          existingIds.add(res.writtenIds[i]);
        }
        res.writtenAnimalCounts.forEach((cnt, aid) => {
          countByAnimal.set(aid, cnt);
        });
      } catch (err) {
        if (isQuotaError(err)) {
          quotaExceeded = true;
          return;
        }
        throw err;
      }
    };

    for (let i = 0; i < total; i += 1) {
      if (shouldCancel()) {
        cancelled = true;
        break;
      }

      processed += 1;
      const ref = normalizeManifestEntryRef(entries[i]);
      if (!ref) {
        corrupted += 1;
        continue;
      }

      if (existingIds.has(ref.id) || seenIds.has(ref.id)) {
        alreadyExists += 1;
        continue;
      }
      seenIds.add(ref.id);

      if (!validAnimalIds.has(ref.animal_id)) {
        orphans += 1;
        continue;
      }

      if ((countByAnimal.get(ref.animal_id) || 0) >= MAX_PHOTOS_PER_ANIMAL) {
        capped += 1;
        continue;
      }

      const cdEntry = preview.zipIndex.entriesByName.get(ref.zip_path);
      let bytes = null;
      try {
        bytes = await readZipEntryBytes(file, cdEntry, preview.zipIndex.eocd, {
          maxBytes: MAX_PHOTO_BYTES
        });
      } catch (_readErr) {
        corrupted += 1;
        continue;
      }

      const detectedMime = detectImageMime(bytes);
      if (!detectedMime) {
        corrupted += 1;
        continue;
      }

      const createdAt = ref.created_at || nowISO;
      const updatedAt = ref.updated_at || createdAt;
      const photoRecord = {
        id: ref.id,
        animal_id: ref.animal_id,
        orden: ref.orden,
        blob: new Blob([bytes], { type: detectedMime }),
        mime: detectedMime,
        size_bytes: bytes.byteLength,
        width: ref.width,
        height: ref.height,
        created_at: createdAt,
        updated_at: updatedAt,
        deleted: false
      };
      // Suelta referencia inmediata al Uint8Array tras envolver en Blob
      bytes = null;

      batch.push(photoRecord);

      if (batch.length >= IMPORT_BATCH_SIZE) {
        if (shouldCancel()) {
          cancelled = true;
          batch = [];
          break;
        }
        await flushBatch();
        if (onProgress) {
          onProgress({ processed, total, imported, corrupted, alreadyExists, orphans, capped });
        }
        if (quotaExceeded) {
          break;
        }
        await yieldToMain();
      }
    }

    if (!cancelled && !quotaExceeded && batch.length > 0) {
      if (shouldCancel()) {
        cancelled = true;
        batch = [];
      } else {
        await flushBatch();
      }
    }

    if (onProgress) {
      onProgress({ processed, total, imported, corrupted, alreadyExists, orphans, capped });
    }

    return {
      totalEvaluated: total,
      processed,
      imported,
      alreadyExists,
      orphans,
      capped,
      corrupted,
      cancelled,
      quotaExceeded
    };
  }

  /* ========================================================================
     Estado UI, ciclo de vida y renderizado de la tarjeta
     ======================================================================== */

  let host = null;

  const state = {
    isExporting: false,
    isImporting: false,
    isAnalyzing: false,
    cancelRequested: false,
    viewSession: 0,
    activeOpSession: 0,
    progressText: '',
    progressPercent: 0,
    pendingFile: null,
    pendingPreview: null,
    lastExportResult: null,
    lastExportBlob: null,
    lastImportResult: null,
    lastError: '',
    lastNotice: '',
    photoCount: 0
  };

  function init(hostApi) {
    host = hostApi || null;
  }

  function showToast(msg) {
    if (host && typeof host.showToast === 'function') {
      host.showToast(msg);
    }
  }

  function reportError(err, ctx) {
    if (host && typeof host.reportError === 'function') {
      host.reportError(err, ctx);
    } else {
      console.error(ctx, err);
    }
  }

  function rerenderHostView() {
    if (host && typeof host.rerenderCurrentView === 'function') {
      host.rerenderCurrentView(false);
    }
  }

  function isHostViewName(viewName) {
    return typeof viewName === 'string' && HOST_VIEWS.indexOf(viewName) !== -1;
  }

  function updateProgressDOM(text, current, total) {
    const safeTotal = total > 0 ? total : 1;
    const pct = Math.min(100, Math.max(0, Math.round((current / safeTotal) * 100)));
    state.progressText = text;
    state.progressPercent = pct;

    if (typeof document === 'undefined') return;
    const textEl = document.getElementById('fotos-backup-progress-text');
    const pctEl = document.getElementById('fotos-backup-progress-pct');
    const barEl = document.getElementById('fotos-backup-progress-bar');
    const trackEl = document.getElementById('fotos-backup-progress-track');
    if (textEl) textEl.textContent = text;
    if (pctEl) pctEl.textContent = `${pct}%`;
    if (barEl) barEl.style.width = `${pct}%`;
    if (trackEl) trackEl.setAttribute('aria-valuenow', String(pct));
  }

  function triggerBlobDownload(blob, fileName) {
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    try {
      anchor.click();
    } finally {
      if (anchor.parentNode) {
        anchor.parentNode.removeChild(anchor);
      }
      setTimeout(() => {
        try {
          URL.revokeObjectURL(objectUrl);
        } catch (_e) { /* noop */ }
      }, URL_REVOKE_DELAY_MS);
    }
  }

  function clearPendingPreview() {
    state.pendingFile = null;
    state.pendingPreview = null;
  }

  function isBusy() {
    return Boolean(state.isExporting || state.isImporting || state.isAnalyzing);
  }

  function hasUnsavedChanges() {
    return Boolean(isBusy() || state.pendingPreview);
  }

  function getLeaveConfirmOptions() {
    if (isBusy()) {
      return {
        title: 'Operación de fotos en curso',
        message: 'Hay un respaldo o restauración de fotos en progreso. Si sales ahora se cancelará el proceso. ¿Deseas salir?',
        stayLabel: 'Seguir aquí',
        leaveLabel: 'Cancelar y salir'
      };
    }
    return {
      title: 'Restauración pendiente',
      message: 'Tienes una vista previa de fotos pendiente de confirmar. Si sales ahora se descartará sin guardar cambios. ¿Deseas salir?',
      stayLabel: 'Revisar fotos',
      leaveLabel: 'Descartar y salir'
    };
  }

  function discardUnsavedChanges() {
    state.cancelRequested = true;
    state.viewSession += 1;
    clearPendingPreview();
    state.isExporting = false;
    state.isImporting = false;
    state.isAnalyzing = false;
    state.progressText = '';
    state.progressPercent = 0;
  }

  function teardown() {
    state.cancelRequested = true;
    state.viewSession += 1;
    clearPendingPreview();
    state.lastExportBlob = null;
    state.isExporting = false;
    state.isImporting = false;
    state.isAnalyzing = false;
    state.progressText = '';
    state.progressPercent = 0;
  }

  async function refreshCachesAfterImport() {
    const fotosMod = getActiveFotosModule();
    if (fotosMod && typeof fotosMod.revokeScope === 'function') {
      const fichaScope = fotosMod.SCOPES && fotosMod.SCOPES.FICHA ? fotosMod.SCOPES.FICHA : 'ficha';
      fotosMod.revokeScope(fichaScope);
    }
    const hatoMod = getActiveHatoModule();
    if (hatoMod && typeof hatoMod.reloadFromDB === 'function') {
      await hatoMod.reloadFromDB({ includePhotos: true });
    }
    if (host && typeof host.refreshStats === 'function') {
      await host.refreshStats();
    }
  }

  async function handleExportClick() {
    if (isBusy()) return;
    if (state.photoCount === 0) {
      state.lastError = '';
      state.lastNotice = 'Aún no hay fotografías guardadas para respaldar.';
      rerenderHostView();
      return;
    }

    const opSession = state.viewSession;
    state.activeOpSession = opSession;
    state.isExporting = true;
    state.cancelRequested = false;
    state.lastError = '';
    state.lastNotice = '';
    state.lastImportResult = null;
    state.lastExportResult = null;
    state.lastExportBlob = null;
    clearPendingPreview();
    state.progressText = 'Preparando fotografías…';
    state.progressPercent = 0;
    rerenderHostView();

    try {
      const result = await exportPhotosToZip({
        shouldCancel: () => state.cancelRequested || state.viewSession !== opSession,
        onProgress: (info) => {
          if (state.viewSession !== opSession) return;
          updateProgressDOM(
            `Exportando ${info.processed} de ${info.total} fotos…`,
            info.processed,
            info.total
          );
        }
      });

      if (state.viewSession !== opSession) return;

      if (result.cancelled) {
        state.lastNotice = 'Exportación cancelada. No se generó ningún archivo.';
        state.isExporting = false;
        rerenderHostView();
        showToast('Exportación de fotos cancelada.');
        return;
      }

      const shareFile = typeof File === 'function'
        ? new File([result.blob], result.fileName, { type: 'application/zip' })
        : null;
      const canShare = canShareZipFile(shareFile);

      state.lastExportBlob = canShare ? shareFile : null;
      state.lastExportResult = {
        fileName: result.fileName,
        totalPhotos: result.totalPhotos,
        skipped: result.skipped,
        sizeBytes: result.sizeBytes,
        canShare,
        exceedsShareHint: result.sizeBytes > SHARE_SIZE_WARN_BYTES
      };

      triggerBlobDownload(result.blob, result.fileName);

      state.isExporting = false;
      state.progressText = '';
      state.progressPercent = 0;
      rerenderHostView();
      showToast(`Respaldo de ${result.totalPhotos} foto(s) descargado (${formatSizeMB(result.sizeBytes)}).`);
    } catch (err) {
      if (state.viewSession !== opSession) return;
      state.isExporting = false;
      state.progressText = '';
      state.progressPercent = 0;
      state.lastError = err && err.message ? err.message : 'No se pudo generar el respaldo de fotos.';
      if (!err || err.code !== 'NO_PHOTOS') {
        reportError(err, 'Error exportando fotos ZIP');
      }
      rerenderHostView();
      showToast('No se pudo exportar el respaldo de fotos.');
    } finally {
      if (state.activeOpSession === opSession) {
        state.isExporting = false;
      }
    }
  }

  async function handleShareZipClick() {
    const file = state.lastExportBlob;
    if (!file) {
      showToast('Exporte primero el respaldo ZIP para compartirlo.');
      return;
    }
    try {
      if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') {
        throw new Error('Este navegador no permite compartir archivos ZIP directamente.');
      }
      if (!canShareZipFile(file)) {
        throw new Error('Este dispositivo no admite compartir este archivo ZIP.');
      }
      await navigator.share({
        files: [file],
        title: 'Respaldo de fotos Hatajo'
      });
      showToast('Respaldo de fotos compartido.');
    } catch (err) {
      if (err && err.name === 'AbortError') {
        return;
      }
      reportError(err, 'Error compartiendo respaldo ZIP');
      showToast('No se pudo compartir el archivo ZIP.');
    }
  }

  async function handleImportFileSelected(event) {
    const input = event && event.target ? event.target : null;
    const file = input && input.files && input.files[0] ? input.files[0] : null;
    if (!file) return;
    if (isBusy()) {
      input.value = '';
      return;
    }

    const opSession = state.viewSession;
    state.activeOpSession = opSession;
    state.isAnalyzing = true;
    state.cancelRequested = false;
    state.lastError = '';
    state.lastNotice = '';
    state.lastImportResult = null;
    state.lastExportResult = null;
    state.lastExportBlob = null;
    clearPendingPreview();
    state.progressText = 'Leyendo índice del archivo ZIP…';
    state.progressPercent = 15;
    rerenderHostView();

    try {
      const preview = await inspectPhotoBackupZip(file);
      if (state.viewSession !== opSession || state.cancelRequested) {
        return;
      }

      state.pendingFile = file;
      state.pendingPreview = preview;
      state.isAnalyzing = false;
      state.progressText = '';
      state.progressPercent = 0;
      rerenderHostView();
    } catch (err) {
      if (state.viewSession !== opSession) return;
      state.isAnalyzing = false;
      state.progressText = '';
      state.progressPercent = 0;
      clearPendingPreview();
      state.lastError = err && err.message ? err.message : 'El archivo ZIP no es válido para restaurar fotos.';
      rerenderHostView();
      showToast('Archivo ZIP rechazado: revise el detalle en pantalla.');
    } finally {
      if (input) input.value = '';
      if (state.activeOpSession === opSession) {
        state.isAnalyzing = false;
      }
    }
  }

  async function handleConfirmImportClick() {
    if (isBusy() || !state.pendingFile || !state.pendingPreview) return;
    if (state.pendingPreview.toImport === 0) {
      showToast('No hay fotos nuevas elegibles para importar desde este archivo.');
      return;
    }

    const file = state.pendingFile;
    const preview = state.pendingPreview;
    const opSession = state.viewSession;
    state.activeOpSession = opSession;
    state.isImporting = true;
    state.cancelRequested = false;
    state.lastError = '';
    state.lastNotice = '';
    state.lastImportResult = null;
    clearPendingPreview();
    state.progressText = `Importando 0 de ${preview.totalInZip}…`;
    state.progressPercent = 0;
    rerenderHostView();

    try {
      const summary = await importPhotosFromZip(file, preview, {
        shouldCancel: () => state.cancelRequested || state.viewSession !== opSession,
        onProgress: (info) => {
          if (state.viewSession !== opSession) return;
          updateProgressDOM(
            `Importando ${info.processed} de ${info.total}…`,
            info.processed,
            info.total
          );
        }
      });

      if (state.viewSession !== opSession) return;

      await refreshCachesAfterImport();
      if (state.viewSession !== opSession) return;

      state.lastImportResult = summary;
      state.isImporting = false;
      state.progressText = '';
      state.progressPercent = 0;
      rerenderHostView();

      if (summary.quotaExceeded) {
        showToast(`Espacio agotado: se guardaron ${summary.imported} foto(s).`);
      } else if (summary.cancelled) {
        showToast(`Importación cancelada: ${summary.imported} foto(s) guardadas.`);
      } else {
        showToast(`Importación lista: ${summary.imported} foto(s) restauradas.`);
      }
    } catch (err) {
      if (state.viewSession !== opSession) return;
      state.isImporting = false;
      state.progressText = '';
      state.progressPercent = 0;
      state.lastError = err && err.message ? err.message : 'Ocurrió un error al restaurar las fotografías.';
      reportError(err, 'Error restaurando fotos ZIP');
      rerenderHostView();
      showToast('No se pudo completar la restauración de fotos.');
    } finally {
      if (state.activeOpSession === opSession) {
        state.isImporting = false;
      }
    }
  }

  function handleCancelClick() {
    if (isBusy()) {
      state.cancelRequested = true;
      const textEl = typeof document !== 'undefined' ? document.getElementById('fotos-backup-progress-text') : null;
      if (textEl) textEl.textContent = 'Cancelando tras el lote actual…';
      return;
    }
    if (state.pendingPreview) {
      clearPendingPreview();
      state.lastNotice = 'Restauración cancelada. No se modificaron las fotografías locales.';
      rerenderHostView();
    }
  }

  function renderPreviewPanel() {
    const p = state.pendingPreview;
    if (!p) return '';

    const orphanAlert = p.orphans > 0
      ? `<div class="warning-box fotos-backup-warning" role="alert">
          Se omitirán ${p.orphans} fotos porque sus animales no están en este teléfono. Importa primero el respaldo .json del hato si deseas restaurarlas.
        </div>`
      : '';

    const storageAlert = p.storageWarning
      ? `<div class="warning-box fotos-backup-warning" role="alert">
          <strong>Espacio justo en este teléfono</strong>
          <div class="fotos-backup-warning__body">
            Se requieren aprox. ${escapeHTML(formatSizeMB(p.importBytes))} y el navegador estima ${escapeHTML(formatSizeMB(p.storageAvailableBytes || 0))} libres. Libere espacio si la restauración se detiene.
          </div>
        </div>`
      : '';

    const invalidLine = p.invalidInZip > 0
      ? `<p class="form-hint fotos-backup-hint">Entradas no utilizables o con tamaño fuera de límite detectadas en el archivo: <strong>${p.invalidInZip}</strong>.</p>`
      : '';

    return `
      <div class="fotos-backup-preview" id="fotos-backup-preview">
        <div class="fotos-backup-preview__head">
          <h3 class="fotos-backup-preview__title">Vista previa del archivo</h3>
          <span class="fotos-backup-preview__meta">${escapeHTML(p.fileName)} · ${escapeHTML(formatSizeMB(p.fileSizeBytes))} · ${p.totalInZip} foto(s)</span>
        </div>

        <div class="fotos-backup-metrics">
          <div class="metric-box metric-box--added">
            <span class="metric-box__num">${p.toImport}</span>
            <span class="metric-box__label">Se importarán</span>
          </div>
          <div class="metric-box">
            <span class="metric-box__num">${p.alreadyExists}</span>
            <span class="metric-box__label">Ya existentes</span>
          </div>
          <div class="metric-box metric-box--updated">
            <span class="metric-box__num">${p.orphans}</span>
            <span class="metric-box__label">Huérfanas</span>
          </div>
          <div class="metric-box">
            <span class="metric-box__num">${p.capped}</span>
            <span class="metric-box__label">Tope de 3</span>
          </div>
        </div>

        <p class="form-hint fotos-backup-hint">
          Peso estimado de fotos nuevas: <strong>${escapeHTML(formatSizeMB(p.importBytes))}</strong>.
          No se sobrescriben ni borran fotos locales.
        </p>

        ${invalidLine}
        ${orphanAlert}
        ${storageAlert}

        <div class="btn-row fotos-backup-actions">
          <button type="button" id="btn-fotos-confirm-import" class="btn btn--primary"${p.toImport === 0 ? ' disabled' : ''}>
            <span>Confirmar importación (${p.toImport})</span>
          </button>
          <button type="button" id="btn-fotos-cancel-preview" class="btn btn--secondary">
            <span>Cancelar</span>
          </button>
        </div>
      </div>
    `;
  }

  function renderExportResultBanner() {
    const r = state.lastExportResult;
    if (!r) return '';

    const shareHint = r.exceedsShareHint
      ? `<p class="fotos-backup-size-note">Este archivo supera 25 MB; WhatsApp u otras apps de mensajería suelen rechazarlo. Prefiere guardarlo o pasarlo por cable USB o Quick Share.</p>`
      : '';

    const skippedNote = r.skipped > 0
      ? ` (${r.skipped} omitida(s) sin binario válido)`
      : '';

    return `
      <div id="fotos-export-result-banner" class="status-banner status-banner--ok" role="status">
        <div>
          <strong>Respaldo ZIP generado</strong>
          <div class="fotos-backup-banner-detail">
            ${r.totalPhotos} foto(s) exportadas${escapeHTML(skippedNote)} · ${escapeHTML(formatSizeMB(r.sizeBytes))}
          </div>
          <div class="fotos-backup-banner-file">${escapeHTML(r.fileName)}</div>
        </div>
        ${r.canShare ? `
          <div class="btn-row fotos-backup-banner-actions">
            <button type="button" id="btn-fotos-share-zip" class="btn btn--secondary">
              <span>Compartir ZIP</span>
            </button>
          </div>
        ` : ''}
        ${shareHint}
      </div>
    `;
  }

  function renderImportResultBanner() {
    const s = state.lastImportResult;
    if (!s) return '';

    const isWarning = Boolean(s.quotaExceeded || s.cancelled);
    const bannerClass = isWarning ? 'warning-box fotos-backup-warning' : 'status-banner status-banner--ok';
    let title = 'Restauración de fotos completada';
    if (s.quotaExceeded) {
      title = 'Espacio agotado en el teléfono';
    } else if (s.cancelled) {
      title = 'Restauración cancelada';
    }

    const extraNote = s.quotaExceeded
      ? `<div class="fotos-backup-banner-detail">Se guardaron ${s.imported} foto(s) antes de quedarse sin espacio. Libere almacenamiento para continuar.</div>`
      : '';

    return `
      <div id="fotos-import-result-banner" class="${bannerClass}" role="status">
        <strong>${escapeHTML(title)}</strong>
        ${extraNote}
        <ul class="spec-list fotos-backup-summary-list">
          <li class="spec-list__item">
            <span class="spec-list__key">Importadas</span>
            <span class="spec-list__val">${s.imported}</span>
          </li>
          <li class="spec-list__item">
            <span class="spec-list__key">Ya existentes (omitidas)</span>
            <span class="spec-list__val">${s.alreadyExists}</span>
          </li>
          <li class="spec-list__item">
            <span class="spec-list__key">Huérfanas (omitidas)</span>
            <span class="spec-list__val">${s.orphans}</span>
          </li>
          <li class="spec-list__item">
            <span class="spec-list__key">Omitidas por tope de 3</span>
            <span class="spec-list__val">${s.capped}</span>
          </li>
          <li class="spec-list__item">
            <span class="spec-list__key">Dañadas o inválidas</span>
            <span class="spec-list__val">${s.corrupted}</span>
          </li>
        </ul>
      </div>
    `;
  }

  function renderCard(options = {}) {
    const count = (typeof options.photoCount === 'number' && options.photoCount >= 0)
      ? options.photoCount
      : state.photoCount;
    state.photoCount = count;

    const busy = isBusy();
    const exportDisabled = busy || count === 0;
    const importDisabled = busy;
    const badgeLabel = `${count} ${count === 1 ? 'foto' : 'fotos'}`;

    const emptyNotice = count === 0 && !busy && !state.pendingPreview && !state.lastImportResult
      ? `<p class="form-hint fotos-backup-empty">No hay fotografías guardadas en este teléfono todavía. Puedes restaurar un archivo ZIP recibido desde otro equipo.</p>`
      : '';

    const progressBlock = busy
      ? `<div class="fotos-backup-progress" role="status" aria-live="polite">
          <div class="fotos-backup-progress__row">
            <span id="fotos-backup-progress-text" class="fotos-backup-progress__text">${escapeHTML(state.progressText || 'Procesando…')}</span>
            <span id="fotos-backup-progress-pct" class="fotos-backup-progress__pct">${state.progressPercent}%</span>
          </div>
          <div id="fotos-backup-progress-track" class="fotos-backup-progress__track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${state.progressPercent}">
            <div id="fotos-backup-progress-bar" class="fotos-backup-progress__bar" style="width: ${state.progressPercent}%;"></div>
          </div>
          <div class="btn-row fotos-backup-actions">
            <button type="button" id="btn-fotos-cancel-op" class="btn btn--secondary btn--full">
              <span>Cancelar</span>
            </button>
          </div>
        </div>`
      : '';

    const errorBanner = state.lastError
      ? `<div id="fotos-backup-error-banner" class="status-banner status-banner--error" role="alert">${escapeHTML(state.lastError)}</div>`
      : '';

    const noticeBanner = state.lastNotice
      ? `<div id="fotos-backup-notice-banner" class="status-banner" role="status">${escapeHTML(state.lastNotice)}</div>`
      : '';

    return `
      <article class="field-card fotos-backup-card" id="fotos-backup-card" data-fotos-backup-root>
        <div class="field-card__header">
          <div>
            <h2 class="field-card__title">Respaldo de fotos (ZIP)</h2>
            <p class="field-card__subtitle">Copia separada solo para las fotografías de los animales, sin comprimir y por lotes para cuidar la memoria del teléfono.</p>
          </div>
          <span class="phase-badge${count > 0 ? ' phase-badge--active' : ''}">${escapeHTML(badgeLabel)}</span>
        </div>

        <div class="btn-row fotos-backup-actions">
          <button type="button" id="btn-fotos-export-zip" class="btn btn--primary fotos-backup-btn"${exportDisabled ? ' disabled' : ''}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
              <polyline points="7 10 12 15 17 10"/>
              <line x1="12" y1="15" x2="12" y2="3"/>
            </svg>
            <span>Exportar fotos (.zip)</span>
          </button>

          <button type="button" id="btn-fotos-import-zip" class="btn btn--earth fotos-backup-btn"${importDisabled ? ' disabled' : ''}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
              <polyline points="17 8 12 3 7 8"/>
              <line x1="12" y1="3" x2="12" y2="15"/>
            </svg>
            <span>Restaurar fotos (.zip)</span>
          </button>

          <input
            type="file"
            id="input-fotos-backup-zip"
            class="sr-only"
            accept=".zip,application/zip"
          >
        </div>

        ${emptyNotice}
        ${progressBlock}
        ${errorBanner}
        ${noticeBanner}
        ${renderPreviewPanel()}
        ${renderExportResultBanner()}
        ${renderImportResultBanner()}
      </article>
    `;
  }

  function bindEvents(container) {
    const root = container || (typeof document !== 'undefined' ? document.getElementById('view-outlet') : null);
    if (!root) return;

    const exportBtn = root.querySelector('#btn-fotos-export-zip');
    if (exportBtn) {
      exportBtn.addEventListener('click', handleExportClick);
    }

    const importBtn = root.querySelector('#btn-fotos-import-zip');
    const fileInput = root.querySelector('#input-fotos-backup-zip');
    if (importBtn && fileInput) {
      importBtn.addEventListener('click', () => {
        if (isBusy()) return;
        fileInput.click();
      });
      fileInput.addEventListener('change', handleImportFileSelected);
    }

    const cancelOpBtn = root.querySelector('#btn-fotos-cancel-op');
    if (cancelOpBtn) {
      cancelOpBtn.addEventListener('click', handleCancelClick);
    }

    const confirmBtn = root.querySelector('#btn-fotos-confirm-import');
    if (confirmBtn) {
      confirmBtn.addEventListener('click', handleConfirmImportClick);
    }

    const cancelPreviewBtn = root.querySelector('#btn-fotos-cancel-preview');
    if (cancelPreviewBtn) {
      cancelPreviewBtn.addEventListener('click', handleCancelClick);
    }

    const shareBtn = root.querySelector('#btn-fotos-share-zip');
    if (shareBtn) {
      shareBtn.addEventListener('click', handleShareZipClick);
    }
  }

  global.CG_FOTOS_BACKUP = Object.freeze({
    MANIFEST_FILENAME,
    MANIFEST_FORMAT,
    MANIFEST_VERSION,
    EXPORT_BATCH_SIZE,
    IMPORT_BATCH_SIZE,
    MAX_PHOTOS_PER_ANIMAL,
    MAX_PHOTO_BYTES,
    SHARE_SIZE_WARN_BYTES,
    init,
    isHostViewName,
    renderCard,
    bindEvents,
    teardown,
    hasUnsavedChanges,
    getLeaveConfirmOptions,
    discardUnsavedChanges,
    computeCrc32,
    detectImageMime,
    isSafeZipEntryName,
    buildZipFileName,
    createZipStoreBuilder,
    parseZipCentralDirectory,
    readZipEntryBytes,
    exportPhotosToZip,
    inspectPhotoBackupZip,
    importPhotosFromZip,
    isBusy: () => isBusy(),
    getStateSnapshot: () => ({
      isExporting: state.isExporting,
      isImporting: state.isImporting,
      isAnalyzing: state.isAnalyzing,
      hasPendingPreview: Boolean(state.pendingPreview)
    })
  });
})(window);
