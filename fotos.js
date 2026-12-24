/**
 * Control Ganadero (Hatajo) — Módulo Reutilizable de Fotografías
 * Compresión vía Canvas en memoria (máx. 800 px, WebP con respaldo a JPEG) y
 * caché/revocación segura de ObjectURL separada por ámbitos ('lista', 'ficha', 'formulario').
 * Cero dependencias externas · ES6+ estándar · Independiente de IndexedDB
 */
(function (global) {
  'use strict';

  const MAX_PHOTO_SIDE = 800;
  const PHOTO_QUALITY_INITIAL = 0.72;
  const PHOTO_QUALITY_RETRY = 0.60;
  const PHOTO_RETRY_THRESHOLD_BYTES = 140 * 1024;
  const DEFAULT_SCOPE = 'default';

  const SCOPES = Object.freeze({
    LISTA: 'lista',
    FICHA: 'ficha',
    FORMULARIO: 'formulario'
  });

  // Mapa: scope -> Map<photoId, { url: string, updated_at: string }>
  const scopedCaches = new Map();

  function normalizeScope(scope) {
    return (typeof scope === 'string' && scope.trim()) ? scope.trim() : DEFAULT_SCOPE;
  }

  function getScopeMap(scope, createIfMissing = false) {
    const key = normalizeScope(scope);
    let map = scopedCaches.get(key);
    if (!map && createIfMissing) {
      map = new Map();
      scopedCaches.set(key, map);
    }
    return map || null;
  }

  /* ========================================================================
     Helpers puros de validación, formato y ordenamiento
     ======================================================================== */

  function formatBytesKB(bytes) {
    const n = Number(bytes) || 0;
    if (n <= 0) return '';
    return `${Math.max(1, Math.round(n / 1024))} KB`;
  }

  function getPhotoFormatLabel(mime) {
    if (!mime) return 'IMG';
    if (mime.includes('webp')) return 'WEBP';
    if (mime.includes('jpeg') || mime.includes('jpg')) return 'JPEG';
    if (mime.includes('png')) return 'PNG';
    return String(mime).replace('image/', '').toUpperCase();
  }

  function isLikelyImageFile(file) {
    if (!file) return false;
    if (file.type && file.type.startsWith('image/')) return true;
    return /\.(jpe?g|png|webp|gif|bmp|heic|heif|avif)$/i.test(file.name || '');
  }

  function isValidPhotoRecord(photoRecord) {
    return Boolean(photoRecord && photoRecord.id && photoRecord.blob instanceof Blob);
  }

  function sortPhotosByOrder(photos) {
    if (!Array.isArray(photos)) return [];
    return photos
      .filter((p) => p && p.deleted !== true)
      .slice()
      .sort((x, y) => (Number(x.orden) || 99) - (Number(y.orden) || 99));
  }

  /* ========================================================================
     Creación, caché por ámbito y revocación segura de ObjectURL
     ======================================================================== */

  function createObjectUrl(blob) {
    if (!(blob instanceof Blob)) return '';
    return URL.createObjectURL(blob);
  }

  function revokeObjectUrl(url) {
    if (!url) return;
    try {
      URL.revokeObjectURL(url);
    } catch (_e) { /* noop */ }
  }

  function getOrCreateUrl(photoRecord, scope = DEFAULT_SCOPE) {
    if (!isValidPhotoRecord(photoRecord)) {
      return '';
    }
    const scopeMap = getScopeMap(scope, true);
    const id = String(photoRecord.id);
    const stamp = photoRecord.updated_at || '';
    const cached = scopeMap.get(id);

    if (cached && cached.updated_at === stamp) {
      return cached.url;
    }
    if (cached && cached.url) {
      revokeObjectUrl(cached.url);
    }

    const url = URL.createObjectURL(photoRecord.blob);
    scopeMap.set(id, {
      url,
      updated_at: stamp
    });
    return url;
  }

  function revokeInScope(scope, photoId) {
    if (photoId === null || typeof photoId === 'undefined' || photoId === '') return;
    const scopeMap = getScopeMap(scope, false);
    if (!scopeMap) return;
    const id = String(photoId);
    const cached = scopeMap.get(id);
    if (cached) {
      revokeObjectUrl(cached.url);
      scopeMap.delete(id);
    }
    if (scopeMap.size === 0) {
      scopedCaches.delete(normalizeScope(scope));
    }
  }

  function revokeById(photoId) {
    if (photoId === null || typeof photoId === 'undefined' || photoId === '') return;
    const id = String(photoId);
    Array.from(scopedCaches.entries()).forEach(([scopeKey, scopeMap]) => {
      const cached = scopeMap.get(id);
      if (cached) {
        revokeObjectUrl(cached.url);
        scopeMap.delete(id);
      }
      if (scopeMap.size === 0) {
        scopedCaches.delete(scopeKey);
      }
    });
  }

  function pruneScope(scope, keepIds) {
    const scopeMap = getScopeMap(scope, false);
    if (!scopeMap) return;
    const keepSet = keepIds instanceof Set
      ? keepIds
      : new Set(keepIds ? Array.from(keepIds, (v) => String(v)) : []);

    Array.from(scopeMap.keys()).forEach((photoId) => {
      if (!keepSet.has(photoId)) {
        const cached = scopeMap.get(photoId);
        if (cached) revokeObjectUrl(cached.url);
        scopeMap.delete(photoId);
      }
    });
    if (scopeMap.size === 0) {
      scopedCaches.delete(normalizeScope(scope));
    }
  }

  function revokeScope(scope) {
    const key = normalizeScope(scope);
    const scopeMap = scopedCaches.get(key);
    if (!scopeMap) return;
    scopeMap.forEach((entry) => {
      if (entry && entry.url) revokeObjectUrl(entry.url);
    });
    scopeMap.clear();
    scopedCaches.delete(key);
  }

  function revokeAll() {
    scopedCaches.forEach((scopeMap) => {
      scopeMap.forEach((entry) => {
        if (entry && entry.url) revokeObjectUrl(entry.url);
      });
      scopeMap.clear();
    });
    scopedCaches.clear();
  }

  function getScopeSize(scope) {
    const scopeMap = getScopeMap(scope, false);
    return scopeMap ? scopeMap.size : 0;
  }

  function getTotalCachedCount() {
    let total = 0;
    scopedCaches.forEach((scopeMap) => {
      total += scopeMap.size;
    });
    return total;
  }

  /* ========================================================================
     Compresión en memoria vía Canvas (máx. 800 px, WebP -> respaldo JPEG)
     Debe ejecutarse SIEMPRE antes de abrir cualquier transacción IndexedDB.
     ======================================================================== */

  async function decodeImageSource(file) {
    if (typeof createImageBitmap === 'function') {
      try {
        const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          cleanup: () => {
            if (typeof bitmap.close === 'function') bitmap.close();
          }
        };
      } catch (_err) {
        // Algunos navegadores móviles rechazan opciones en createImageBitmap; intentar sin opciones o con <img>
        try {
          const bitmap = await createImageBitmap(file);
          return {
            source: bitmap,
            width: bitmap.width,
            height: bitmap.height,
            cleanup: () => {
              if (typeof bitmap.close === 'function') bitmap.close();
            }
          };
        } catch (_err2) {
          // Continuar con respaldo <img>
        }
      }
    }

    return new Promise((resolve, reject) => {
      const objectUrl = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        resolve({
          source: img,
          width: img.naturalWidth || img.width,
          height: img.naturalHeight || img.height,
          cleanup: () => {
            revokeObjectUrl(objectUrl);
          }
        });
      };
      img.onerror = () => {
        revokeObjectUrl(objectUrl);
        reject(new Error('No fue posible decodificar la imagen seleccionada.'));
      };
      img.src = objectUrl;
    });
  }

  function canvasToBlobPromise(canvas, mime, quality) {
    return new Promise((resolve) => {
      try {
        canvas.toBlob((blob) => resolve(blob || null), mime, quality);
      } catch (_e) {
        resolve(null);
      }
    });
  }

  async function compressImageFile(file, options = {}) {
    if (!isLikelyImageFile(file)) {
      throw new Error('Seleccione un archivo de imagen válido (JPG, PNG, WebP).');
    }

    const maxSide = Number(options.maxSide) > 0 ? Number(options.maxSide) : MAX_PHOTO_SIDE;
    const qualityInitial = (typeof options.qualityInitial === 'number' && options.qualityInitial > 0 && options.qualityInitial <= 1)
      ? options.qualityInitial
      : PHOTO_QUALITY_INITIAL;
    const qualityRetry = (typeof options.qualityRetry === 'number' && options.qualityRetry > 0 && options.qualityRetry <= 1)
      ? options.qualityRetry
      : PHOTO_QUALITY_RETRY;
    const retryThresholdBytes = Number(options.retryThresholdBytes) > 0
      ? Number(options.retryThresholdBytes)
      : PHOTO_RETRY_THRESHOLD_BYTES;

    const decoded = await decodeImageSource(file);
    try {
      const origW = decoded.width || 1;
      const origH = decoded.height || 1;
      const scale = Math.min(1, maxSide / Math.max(origW, origH));
      const targetW = Math.max(1, Math.round(origW * scale));
      const targetH = Math.max(1, Math.round(origH * scale));

      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('No se pudo inicializar el lienzo Canvas para comprimir la foto.');
      }

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(decoded.source, 0, 0, targetW, targetH);

      // Intentar WebP primero; respaldo automático a JPEG si no hay soporte real
      let outputMime = 'image/webp';
      let blob = await canvasToBlobPromise(canvas, 'image/webp', qualityInitial);

      if (!blob || blob.type !== 'image/webp') {
        outputMime = 'image/jpeg';
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, targetW, targetH);
        ctx.drawImage(decoded.source, 0, 0, targetW, targetH);
        blob = await canvasToBlobPromise(canvas, 'image/jpeg', qualityInitial);
      }

      if (!blob) {
        throw new Error('El navegador no pudo comprimir la fotografía.');
      }

      // Segunda pasada opcional para mantener el peso cerca de 60–120 KB
      if (blob.size > retryThresholdBytes) {
        const retryBlob = await canvasToBlobPromise(canvas, outputMime, qualityRetry);
        if (retryBlob && retryBlob.type === outputMime && retryBlob.size < blob.size) {
          blob = retryBlob;
        }
      }

      return {
        blob,
        mime: blob.type || outputMime,
        size_bytes: blob.size,
        width: targetW,
        height: targetH
      };
    } finally {
      decoded.cleanup();
    }
  }

  global.CG_FOTOS = Object.freeze({
    MAX_PHOTO_SIDE,
    PHOTO_QUALITY_INITIAL,
    PHOTO_QUALITY_RETRY,
    PHOTO_RETRY_THRESHOLD_BYTES,
    SCOPES,
    formatBytesKB,
    getPhotoFormatLabel,
    isLikelyImageFile,
    isValidPhotoRecord,
    sortPhotosByOrder,
    compressImageFile,
    createObjectUrl,
    revokeObjectUrl,
    getOrCreateUrl,
    revokeInScope,
    revokeById,
    pruneScope,
    revokeScope,
    revokeAll,
    getScopeSize,
    getTotalCachedCount
  });
})(window);
