/**
 * Control Ganadero — Capa de Base de Datos Offline-First (IndexedDB)
 * Base de datos fija: ControlGanaderoDB (Versión 1)
 * Cero dependencias externas · ES6+ estándar
 */
(function (global) {
  'use strict';

  const DB_NAME = 'ControlGanaderoDB';
  const DB_VERSION = 1;
  const SCHEMA_VERSION = 1;

  /**
   * Definición inmutable del esquema v1 preparado para todas las fases.
   */
  const STORE_DEFINITIONS = Object.freeze({
    animales: {
      keyPath: 'id',
      operational: true,
      indices: ['chapeta', 'estado', 'lote', 'updated_at']
    },
    reproduccion: {
      keyPath: 'id',
      operational: true,
      indices: ['animal_id', 'tipo', 'fecha', 'updated_at']
    },
    termo_semen: {
      keyPath: 'id',
      operational: true,
      indices: ['toro', 'updated_at']
    },
    manejo_sanidad: {
      keyPath: 'id',
      operational: true,
      indices: ['animal_id', 'tipo', 'fecha', 'updated_at']
    },
    pesajes: {
      keyPath: 'id',
      operational: true,
      indices: ['animal_id', 'fecha', 'updated_at']
    },
    potreros: {
      keyPath: 'id',
      operational: true,
      indices: ['nombre', 'updated_at']
    },
    fotos: {
      keyPath: 'id',
      operational: true,
      indices: ['animal_id']
    },
    config: {
      keyPath: 'clave',
      operational: false,
      indices: []
    }
  });

  const ALL_STORES = Object.freeze(Object.keys(STORE_DEFINITIONS));
  // Excluye 'fotos' intencionalmente para mantener respaldos JSON livianos en campo
  const TEXT_BACKUP_STORES = Object.freeze(
    ALL_STORES.filter((name) => name !== 'fotos')
  );
  // Claves de config propias de cada teléfono que no se sobrescriben al fusionar si ya existen localmente
  const LOCAL_ONLY_CONFIG_KEYS = Object.freeze(['operador_nombre', 'ultimo_hierro']);
  // Tolerancia de reloj adelantado al importar respaldos (10 minutos)
  const FUTURE_CLOCK_TOLERANCE_MS = 10 * 60 * 1000;
  // Configuración sincronizable de reproducción y termo (clave config: 'repro_config')
  const DEFAULT_REPRO_CONFIG = Object.freeze({
    nitrogeno_min_cm: 15,
    nitrogeno_dias_medicion: 7,
    nitrogeno_tasa_default_cm_dia: 0.35,
    stock_bajo_umbral: 5,
    dias_puerperio_min: 40,
    dias_diagnostico_eco: 30,
    dias_diagnostico_palp: 45,
    dias_gestacion_default: 289
  });
  const REPRO_CONFIG_SEED_TIMESTAMP = '2020-01-01T00:00:00.000Z';

  let dbInstance = null;
  let openPromise = null;

  /**
   * Genera un UUID v4 compatible incluso en contextos sin crypto.randomUUID.
   */
  function generateUUIDv4() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    const bytes = new Uint8Array(16);
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < 16; i += 1) {
        bytes[i] = Math.floor(Math.random() * 256);
      }
    }
    // RFC 4122 versión 4 y variante 10xx
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;

    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0'));
    return (
      hex[0] + hex[1] + hex[2] + hex[3] + '-' +
      hex[4] + hex[5] + '-' +
      hex[6] + hex[7] + '-' +
      hex[8] + hex[9] + '-' +
      hex[10] + hex[11] + hex[12] + hex[13] + hex[14] + hex[15]
    );
  }

  function isPlainObject(val) {
    return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
  }

  function isValidISODate(val) {
    if (typeof val !== 'string' || val.trim().length < 10) {
      return false;
    }
    const parsed = Date.parse(val);
    return !Number.isNaN(parsed);
  }

  function assertValidStore(storeName) {
    if (!Object.prototype.hasOwnProperty.call(STORE_DEFINITIONS, storeName)) {
      throw new Error(`Almacén IndexedDB desconocido: "${storeName}".`);
    }
    return STORE_DEFINITIONS[storeName];
  }

  /**
   * Serialización JSON determinista con claves ordenadas recursivamente
   * para desempate lexicográfico estable entre dispositivos.
   */
  function canonicalStringify(value) {
    if (value === null || typeof value !== 'object') {
      return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
      const items = value.map((item) => (typeof item === 'undefined' ? 'null' : canonicalStringify(item)));
      return `[${items.join(',')}]`;
    }
    const keys = Object.keys(value)
      .filter((k) => typeof value[k] !== 'undefined')
      .sort();
    const pairs = keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(value[k])}`);
    return `{${pairs.join(',')}}`;
  }

  /**
   * Une dos arreglos de lotes sin duplicados comparando trim().toLowerCase(),
   * conservando el formato original recortado del primer encuentro.
   */
  function mergeLotesArrays(localList, incomingList) {
    const seen = new Set();
    const merged = [];

    const appendList = (list) => {
      let added = false;
      if (!Array.isArray(list)) return added;
      list.forEach((raw) => {
        if (typeof raw !== 'string') return;
        const clean = raw.trim();
        if (!clean) return;
        const norm = clean.toLowerCase();
        if (seen.has(norm)) return;
        seen.add(norm);
        merged.push(clean);
        added = true;
      });
      return added;
    };

    appendList(localList);
    const addedAny = appendList(incomingList);
    return { merged, addedAny };
  }

  /**
   * Normaliza una chapeta para comparación consistente entre formulario y fusión.
   */
  function normalizeChapeta(value) {
    return String(value === null || typeof value === 'undefined' ? '' : value)
      .trim()
      .replace(/\s+/g, ' ')
      .toUpperCase();
  }

  /**
   * Detecta chapetas repetidas únicamente entre animales activos (!deleted y estado === 'Activo').
   */
  function findDuplicateChapetas(animals) {
    const groups = new Map();
    if (!Array.isArray(animals)) return [];

    animals.forEach((animal) => {
      if (!animal || animal.deleted === true) return;
      const estado = typeof animal.estado === 'string' ? animal.estado.trim() : '';
      if (estado !== 'Activo') return;
      const norm = normalizeChapeta(animal.chapeta);
      if (!norm) return;
      if (!groups.has(norm)) {
        groups.set(norm, []);
      }
      groups.get(norm).push(animal);
    });

    const duplicates = [];
    groups.forEach((items, normalized) => {
      if (items.length <= 1) return;
      const firstChapeta = typeof items[0].chapeta === 'string'
        ? items[0].chapeta.trim()
        : String(items[0].chapeta || '').trim();
      duplicates.push({
        normalized,
        chapeta: firstChapeta,
        count: items.length,
        animals: items.map((a) => ({
          id: a.id,
          chapeta: typeof a.chapeta === 'string' ? a.chapeta.trim() : String(a.chapeta || '').trim(),
          nombre: a.nombre ? String(a.nombre).trim() : '',
          estado: a.estado ? String(a.estado).trim() : ''
        }))
      });
    });

    duplicates.sort((a, b) => a.chapeta.localeCompare(b.chapeta, 'es-CO', { numeric: true, sensitivity: 'base' }));
    return duplicates;
  }

  /**
   * Inspecciona sin efectos secundarios si el respaldo contiene registros
   * con updated_at o created_at más de 10 minutos en el futuro.
   */
  function inspectBackupClockSkew(payload, nowMs = Date.now()) {
    const stores = payload && isPlainObject(payload.stores) ? payload.stores : {};
    const futureThresholdMs = nowMs + FUTURE_CLOCK_TOLERANCE_MS;
    let futureClockCount = 0;
    let maxFutureDiffMs = 0;
    let maxFutureTimestamp = '';

    TEXT_BACKUP_STORES.forEach((storeName) => {
      const rows = Array.isArray(stores[storeName]) ? stores[storeName] : [];
      rows.forEach((record) => {
        if (!isPlainObject(record)) return;

        let recordMaxTime = -Infinity;
        let recordMaxISO = '';

        ['updated_at', 'created_at'].forEach((field) => {
          const val = record[field];
          if (!isValidISODate(val)) return;
          const parsed = Date.parse(val);
          if (parsed > futureThresholdMs && parsed > recordMaxTime) {
            recordMaxTime = parsed;
            recordMaxISO = val;
          }
        });

        if (recordMaxTime > futureThresholdMs) {
          futureClockCount += 1;
          const diffMs = recordMaxTime - nowMs;
          if (diffMs > maxFutureDiffMs) {
            maxFutureDiffMs = diffMs;
            maxFutureTimestamp = recordMaxISO;
          }
        }
      });
    });

    return {
      detected: futureClockCount > 0,
      future_records_count: futureClockCount,
      max_ahead_minutes: futureClockCount > 0 ? Math.max(1, Math.round(maxFutureDiffMs / 60000)) : 0,
      max_timestamp: maxFutureTimestamp
    };
  }

  /**
   * Abre (o reutiliza) la conexión a ControlGanaderoDB v1.
   */
  function openDB() {
    if (dbInstance) {
      return Promise.resolve(dbInstance);
    }
    if (openPromise) {
      return openPromise;
    }

    openPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        openPromise = null;
        reject(new Error('Este navegador no soporta IndexedDB o el almacenamiento local está bloqueado.'));
        return;
      }

      let request;
      try {
        request = indexedDB.open(DB_NAME, DB_VERSION);
      } catch (err) {
        openPromise = null;
        reject(new Error(`No se pudo iniciar IndexedDB: ${err.message || err}`));
        return;
      }

      request.onupgradeneeded = (event) => {
        const db = event.target.result;

        ALL_STORES.forEach((storeName) => {
          const def = STORE_DEFINITIONS[storeName];
          let store;
          if (!db.objectStoreNames.contains(storeName)) {
            store = db.createObjectStore(storeName, { keyPath: def.keyPath });
          } else {
            store = event.target.transaction.objectStore(storeName);
          }

          def.indices.forEach((indexName) => {
            if (!store.indexNames.contains(indexName)) {
              store.createIndex(indexName, indexName, { unique: false });
            }
          });
        });
      };

      request.onsuccess = (event) => {
        dbInstance = event.target.result;

        dbInstance.onversionchange = () => {
          if (dbInstance) {
            dbInstance.close();
            dbInstance = null;
          }
        };

        dbInstance.onclose = () => {
          dbInstance = null;
        };

        openPromise = null;
        resolve(dbInstance);
      };

      request.onerror = (event) => {
        openPromise = null;
        const reason = event.target && event.target.error
          ? event.target.error.message
          : 'Error desconocido al abrir IndexedDB';
        reject(new Error(`Error abriendo ${DB_NAME}: ${reason}`));
      };

      request.onblocked = () => {
        openPromise = null;
        reject(new Error(`La base de datos ${DB_NAME} está bloqueada por otra pestaña abierta. Ciérrela y recargue.`));
      };
    });

    return openPromise;
  }

  /**
   * Obtiene todos los registros de un object store.
   * Por defecto filtra los borrados lógicos (deleted === true) en almacenes operativos.
   * Pase { includeDeleted: true } para incluir tombstones (p. ej. en respaldos).
   */
  async function getAll(storeName, options = {}) {
    const def = assertValidStore(storeName);
    const includeDeleted = Boolean(options && options.includeDeleted);
    const db = await openDB();

    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const req = store.getAll();
      let records = [];

      req.onsuccess = () => {
        records = Array.isArray(req.result) ? req.result : [];
      };

      tx.oncomplete = () => {
        if (def.operational && !includeDeleted) {
          resolve(records.filter((item) => item && item.deleted !== true));
        } else {
          resolve(records);
        }
      };

      tx.onerror = () => {
        reject(new Error(`Error al leer "${storeName}": ${tx.error ? tx.error.message : 'transacción fallida'}`));
      };

      tx.onabort = () => {
        reject(new Error(`Lectura abortada en "${storeName}": ${tx.error ? tx.error.message : 'abortada'}`));
      };
    });
  }

  /**
   * Obtiene un registro puntual por su clave primaria ("id" o "clave" en config).
   * En almacenes operativos retorna null si está marcado con deleted: true,
   * salvo que se indique { includeDeleted: true }.
   */
  async function getById(storeName, key, options = {}) {
    const def = assertValidStore(storeName);
    if (typeof key !== 'string' || key.trim() === '') {
      throw new Error(`Clave inválida al consultar "${storeName}".`);
    }
    const includeDeleted = Boolean(options && options.includeDeleted);
    const db = await openDB();

    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const req = store.get(key);
      let record = null;

      req.onsuccess = () => {
        record = req.result || null;
      };

      tx.oncomplete = () => {
        if (record && def.operational && record.deleted === true && !includeDeleted) {
          resolve(null);
          return;
        }
        resolve(record);
      };

      tx.onerror = () => {
        reject(new Error(`Error al consultar "${storeName}" [${key}]: ${tx.error ? tx.error.message : 'fallo'}`));
      };
    });
  }

  /**
   * Inserta o actualiza un registro asegurando metadatos obligatorios:
   * - Almacenes operativos: id (UUID v4), created_at (ISO), updated_at (ISO), deleted (boolean)
   * - Almacén config: clave (string), created_at (ISO), updated_at (ISO)
   */
  async function put(storeName, data, options = {}) {
    const def = assertValidStore(storeName);
    if (!isPlainObject(data)) {
      throw new Error(`El registro para "${storeName}" debe ser un objeto válido.`);
    }

    const preserveTimestamps = Boolean(options && options.preserveTimestamps);
    const db = await openDB();
    const nowISO = new Date().toISOString();

    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      let savedRecord = null;

      try {
        if (def.operational) {
          const id = (typeof data.id === 'string' && data.id.trim() !== '')
            ? data.id.trim()
            : generateUUIDv4();

          const getReq = store.get(id);
          getReq.onsuccess = () => {
            const existing = getReq.result || null;
            const createdAt = (existing && isValidISODate(existing.created_at))
              ? existing.created_at
              : (isValidISODate(data.created_at) ? data.created_at : nowISO);

            const updatedAt = (preserveTimestamps && isValidISODate(data.updated_at))
              ? data.updated_at
              : nowISO;

            const deleted = typeof data.deleted === 'boolean'
              ? data.deleted
              : (existing && typeof existing.deleted === 'boolean' ? existing.deleted : false);

            savedRecord = Object.assign({}, existing || {}, data, {
              id,
              created_at: createdAt,
              updated_at: updatedAt,
              deleted
            });

            store.put(savedRecord);
          };
        } else {
          // Almacén config (keyPath: "clave")
          const clave = typeof data.clave === 'string' ? data.clave.trim() : '';
          if (!clave) {
            tx.abort();
            reject(new Error('El almacén "config" requiere una propiedad "clave" no vacía.'));
            return;
          }

          const getReq = store.get(clave);
          getReq.onsuccess = () => {
            const existing = getReq.result || null;
            const createdAt = (existing && isValidISODate(existing.created_at))
              ? existing.created_at
              : (isValidISODate(data.created_at) ? data.created_at : nowISO);

            const updatedAt = (preserveTimestamps && isValidISODate(data.updated_at))
              ? data.updated_at
              : nowISO;

            savedRecord = Object.assign({}, existing || {}, data, {
              clave,
              created_at: createdAt,
              updated_at: updatedAt
            });

            store.put(savedRecord);
          };
        }
      } catch (err) {
        tx.abort();
        reject(err);
        return;
      }

      tx.oncomplete = () => {
        resolve(savedRecord);
      };

      tx.onerror = () => {
        reject(new Error(`Error guardando en "${storeName}": ${tx.error ? tx.error.message : 'transacción fallida'}`));
      };

      tx.onabort = () => {
        if (tx.error) {
          reject(new Error(`Escritura abortada en "${storeName}": ${tx.error.message}`));
        }
      };
    });
  }

  /**
   * Borrado lógico (soft delete): marca deleted = true y actualiza updated_at (ISO).
   * Conserva el registro como tombstone para sincronización segura entre teléfonos.
   */
  async function softDelete(storeName, id) {
    const def = assertValidStore(storeName);
    if (!def.operational) {
      throw new Error(`El borrado lógico (softDelete) aplica solo a almacenes operativos, no a "${storeName}".`);
    }
    if (typeof id !== 'string' || id.trim() === '') {
      throw new Error(`Se requiere un "id" válido para eliminar en "${storeName}".`);
    }

    const db = await openDB();
    const nowISO = new Date().toISOString();

    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      const getReq = store.get(id.trim());
      let updatedRecord = null;
      let notFound = false;

      getReq.onsuccess = () => {
        const existing = getReq.result;
        if (!existing) {
          notFound = true;
          return;
        }
        updatedRecord = Object.assign({}, existing, {
          deleted: true,
          created_at: isValidISODate(existing.created_at) ? existing.created_at : nowISO,
          updated_at: nowISO
        });
        store.put(updatedRecord);
      };

      tx.oncomplete = () => {
        if (notFound) {
          resolve(null);
          return;
        }
        resolve(updatedRecord);
      };

      tx.onerror = () => {
        reject(new Error(`Error en borrado lógico de "${storeName}" [${id}]: ${tx.error ? tx.error.message : 'fallo'}`));
      };
    });
  }

  /**
   * Helpers específicos para el store "config"
   */
  async function getConfigValue(clave, fallback = '') {
    const entry = await getById('config', clave);
    if (!entry || typeof entry.valor === 'undefined') {
      return fallback;
    }
    return entry.valor;
  }

  async function setConfigValue(clave, valor) {
    return put('config', { clave, valor });
  }

  /**
   * Normaliza la configuración sincronizable de reproducción y termo ('repro_config').
   */
  function normalizeReproConfig(raw) {
    const src = isPlainObject(raw) ? raw : {};

    const rawMinCm = Number(src.nitrogeno_min_cm);
    const nitrogenoMinCm = (
      src.nitrogeno_min_cm !== '' &&
      src.nitrogeno_min_cm !== null &&
      typeof src.nitrogeno_min_cm !== 'undefined' &&
      Number.isFinite(rawMinCm) &&
      rawMinCm >= 0
    ) ? Math.round(rawMinCm * 10) / 10 : DEFAULT_REPRO_CONFIG.nitrogeno_min_cm;

    const rawDias = Number(src.nitrogeno_dias_medicion);
    const nitrogenoDiasMedicion = (
      Number.isFinite(rawDias) &&
      Math.trunc(rawDias) >= 1
    ) ? Math.trunc(rawDias) : DEFAULT_REPRO_CONFIG.nitrogeno_dias_medicion;

    const rawTasa = Number(src.nitrogeno_tasa_default_cm_dia);
    const nitrogenoTasaDefault = (
      Number.isFinite(rawTasa) &&
      rawTasa > 0
    ) ? Math.round(rawTasa * 1000) / 1000 : DEFAULT_REPRO_CONFIG.nitrogeno_tasa_default_cm_dia;

    const rawStockBajo = Number(src.stock_bajo_umbral);
    const stockBajoUmbral = (
      src.stock_bajo_umbral !== '' &&
      src.stock_bajo_umbral !== null &&
      typeof src.stock_bajo_umbral !== 'undefined' &&
      Number.isFinite(rawStockBajo) &&
      Math.trunc(rawStockBajo) >= 0
    ) ? Math.trunc(rawStockBajo) : DEFAULT_REPRO_CONFIG.stock_bajo_umbral;

    const normalizePositiveInt = (value, fallback) => {
      const parsed = Number(value);
      return (
        value !== '' &&
        value !== null &&
        typeof value !== 'undefined' &&
        Number.isFinite(parsed) &&
        Math.trunc(parsed) >= 1
      ) ? Math.trunc(parsed) : fallback;
    };

    const diasPuerperioMin = normalizePositiveInt(src.dias_puerperio_min, DEFAULT_REPRO_CONFIG.dias_puerperio_min);
    const diasDiagnosticoEco = normalizePositiveInt(src.dias_diagnostico_eco, DEFAULT_REPRO_CONFIG.dias_diagnostico_eco);
    const diasDiagnosticoPalp = normalizePositiveInt(src.dias_diagnostico_palp, DEFAULT_REPRO_CONFIG.dias_diagnostico_palp);
    const diasGestacionDefault = normalizePositiveInt(src.dias_gestacion_default, DEFAULT_REPRO_CONFIG.dias_gestacion_default);

    return {
      nitrogeno_min_cm: nitrogenoMinCm,
      nitrogeno_dias_medicion: nitrogenoDiasMedicion,
      nitrogeno_tasa_default_cm_dia: nitrogenoTasaDefault,
      stock_bajo_umbral: stockBajoUmbral,
      dias_puerperio_min: diasPuerperioMin,
      dias_diagnostico_eco: diasDiagnosticoEco,
      dias_diagnostico_palp: diasDiagnosticoPalp,
      dias_gestacion_default: diasGestacionDefault
    };
  }

  /**
   * Siembra 'repro_config' con fecha antigua si no existe para no sobrescribir
   * ediciones reales recibidas desde otro teléfono durante una fusión.
   */
  async function ensureReproConfigSeeded() {
    const entry = await getById('config', 'repro_config');
    if (entry && isPlainObject(entry.valor)) {
      return normalizeReproConfig(entry.valor);
    }
    const seed = normalizeReproConfig(DEFAULT_REPRO_CONFIG);
    await put('config', {
      clave: 'repro_config',
      valor: seed,
      created_at: REPRO_CONFIG_SEED_TIMESTAMP,
      updated_at: REPRO_CONFIG_SEED_TIMESTAMP
    }, { preserveTimestamps: true });
    return seed;
  }

  async function getReproConfig() {
    return ensureReproConfigSeeded();
  }

  async function setReproConfig(values) {
    const existingEntry = await getById('config', 'repro_config');
    const existingVal = (existingEntry && isPlainObject(existingEntry.valor)) ? existingEntry.valor : {};
    const merged = Object.assign({}, existingVal, isPlainObject(values) ? values : {});
    const normalized = normalizeReproConfig(merged);
    await setConfigValue('repro_config', normalized);
    return normalized;
  }

  /**
   * Obtiene conteos en vivo de todos los stores para diagnóstico e interfaz.
   */
  async function getDatabaseStats() {
    const db = await openDB();

    return new Promise((resolve, reject) => {
      const tx = db.transaction(ALL_STORES, 'readonly');
      const stats = {};

      ALL_STORES.forEach((storeName) => {
        const def = STORE_DEFINITIONS[storeName];
        const store = tx.objectStore(storeName);

        if (storeName === 'fotos' || !def.operational) {
          const countReq = store.count();
          countReq.onsuccess = () => {
            const total = Number(countReq.result) || 0;
            stats[storeName] = { active: total, deleted: 0, total };
          };
          return;
        }

        const countReq = store.count();
        countReq.onsuccess = () => {
          const total = Number(countReq.result) || 0;
          if (total === 0) {
            stats[storeName] = { active: 0, deleted: 0, total: 0 };
            return;
          }

          let active = 0;
          let deleted = 0;
          const cursorReq = store.openCursor();
          cursorReq.onsuccess = (event) => {
            const cursor = event.target.result;
            if (!cursor) {
              stats[storeName] = { active, deleted, total: active + deleted };
              return;
            }
            const record = cursor.value;
            if (record && record.deleted === true) {
              deleted += 1;
            } else {
              active += 1;
            }
            cursor.continue();
          };
        };
      });

      tx.oncomplete = () => resolve(stats);
      tx.onerror = () => reject(new Error('No se pudieron obtener las estadísticas de la base de datos.'));
      tx.onabort = () => reject(new Error(`Consulta de estadísticas abortada: ${tx.error ? tx.error.message : 'abortada'}`));
    });
  }

  /**
   * Genera el objeto completo de respaldo excluyendo el store "fotos".
   */
  async function exportBackupData() {
    const db = await openDB();

    return new Promise((resolve, reject) => {
      const tx = db.transaction(TEXT_BACKUP_STORES, 'readonly');
      const storesPayload = {};
      let totalRecords = 0;

      TEXT_BACKUP_STORES.forEach((storeName) => {
        const req = tx.objectStore(storeName).getAll();
        req.onsuccess = () => {
          const rows = Array.isArray(req.result) ? req.result : [];
          storesPayload[storeName] = rows;
          totalRecords += rows.length;
        };
      });

      tx.oncomplete = () => {
        const configRows = storesPayload.config || [];
        const fincaEntry = configRows.find((c) => c && c.clave === 'finca_nombre');
        const operadorEntry = configRows.find((c) => c && c.clave === 'operador_nombre');

        resolve({
          app: 'ControlGanadero',
          schema_version: SCHEMA_VERSION,
          db_name: DB_NAME,
          db_version: DB_VERSION,
          exported_at: new Date().toISOString(),
          meta: {
            finca_nombre: fincaEntry ? String(fincaEntry.valor || '') : '',
            operador_nombre: operadorEntry ? String(operadorEntry.valor || '') : '',
            excluded_stores: ['fotos'],
            total_records: totalRecords
          },
          stores: storesPayload
        });
      };

      tx.onerror = () => {
        reject(new Error(`Error al exportar respaldo: ${tx.error ? tx.error.message : 'fallo de lectura'}`));
      };
    });
  }

  /**
   * Valida de manera estricta y sin efectos secundarios un archivo de respaldo ANTES de tocar IndexedDB.
   * Retorna los registros normalizados listos para fusionar o lanza un Error descriptivo.
   */
  function validateBackupPayload(payload) {
    if (!isPlainObject(payload)) {
      throw new Error('Formato inválido: el respaldo debe ser un objeto JSON.');
    }

    if (typeof payload.schema_version !== 'number' || !Number.isInteger(payload.schema_version)) {
      throw new Error('Falta "schema_version" numérico en el archivo de respaldo.');
    }

    if (payload.schema_version > SCHEMA_VERSION || payload.schema_version < 1) {
      throw new Error(
        `Versión de esquema no compatible (${payload.schema_version}). Esta aplicación soporta hasta la versión ${SCHEMA_VERSION}.`
      );
    }

    if (!isValidISODate(payload.exported_at)) {
      throw new Error('El respaldo no contiene una fecha de exportación ("exported_at") válida en formato ISO.');
    }

    if (!isPlainObject(payload.stores)) {
      throw new Error('Estructura inválida: falta el bloque "stores" con los almacenes de datos.');
    }

    const incomingStoreNames = Object.keys(payload.stores);
    if (incomingStoreNames.length === 0) {
      throw new Error('El bloque "stores" del archivo está vacío.');
    }

    for (let i = 0; i < incomingStoreNames.length; i += 1) {
      const storeName = incomingStoreNames[i];
      if (storeName === 'fotos') {
        throw new Error('El archivo incluye el almacén binario "fotos", el cual no está permitido en respaldos livianos JSON.');
      }
      if (!TEXT_BACKUP_STORES.includes(storeName)) {
        throw new Error(`El archivo contiene un almacén desconocido o no permitido: "${storeName}".`);
      }
      if (!Array.isArray(payload.stores[storeName])) {
        throw new Error(`El almacén "${storeName}" dentro del respaldo debe ser una lista (array).`);
      }
    }

    const normalizedStores = {};
    let totalValidRecords = 0;

    TEXT_BACKUP_STORES.forEach((storeName) => {
      const rawList = Array.isArray(payload.stores[storeName]) ? payload.stores[storeName] : [];
      const def = STORE_DEFINITIONS[storeName];
      const normalizedList = [];

      rawList.forEach((item, idx) => {
        if (!isPlainObject(item)) {
          throw new Error(`Registro inválido en "${storeName}" (posición ${idx + 1}): no es un objeto.`);
        }

        const primaryKey = item[def.keyPath];
        if (typeof primaryKey !== 'string' || primaryKey.trim() === '') {
          throw new Error(
            `Registro inválido en "${storeName}" (posición ${idx + 1}): falta "${def.keyPath}" de tipo texto.`
          );
        }

        if (!isValidISODate(item.updated_at)) {
          throw new Error(
            `Registro "${primaryKey}" en "${storeName}" no tiene una fecha "updated_at" ISO válida.`
          );
        }

        if (typeof item.created_at !== 'undefined' && !isValidISODate(item.created_at)) {
          throw new Error(
            `Registro "${primaryKey}" en "${storeName}" tiene una fecha "created_at" corrupta.`
          );
        }

        if (def.operational) {
          if (typeof item.deleted !== 'undefined' && typeof item.deleted !== 'boolean') {
            throw new Error(
              `Registro "${primaryKey}" en "${storeName}" tiene un campo "deleted" que no es booleano.`
            );
          }

          normalizedList.push(
            Object.assign({}, item, {
              id: primaryKey.trim(),
              created_at: isValidISODate(item.created_at) ? item.created_at : item.updated_at,
              updated_at: item.updated_at,
              deleted: typeof item.deleted === 'boolean' ? item.deleted : false
            })
          );
        } else {
          // config
          normalizedList.push(
            Object.assign({}, item, {
              clave: primaryKey.trim(),
              created_at: isValidISODate(item.created_at) ? item.created_at : item.updated_at,
              updated_at: item.updated_at
            })
          );
        }

        totalValidRecords += 1;
      });

      normalizedStores[storeName] = normalizedList;
    });

    return {
      schema_version: payload.schema_version,
      exported_at: payload.exported_at,
      meta: isPlainObject(payload.meta) ? payload.meta : {},
      stores: normalizedStores,
      total_records: totalValidRecords
    };
  }

  /**
   * Valida y fusiona atómicamente un respaldo JSON contra IndexedDB.
   * Reglas deterministas de conflicto por "id" (o "clave" en config):
   * - Claves locales en config (operador_nombre, ultimo_hierro): se conservan si ya existen localmente
   * - config.lotes: unión sin duplicados (comparando trim().toLowerCase())
   * - Si no existe localmente => AGREGADO
   * - Si incoming.updated_at > local.updated_at => ACTUALIZADO
   * - Si incoming.updated_at === local.updated_at => desempate determinista por JSON canónico
   * - Si incoming.updated_at < local.updated_at => OMITIDO
   * Detecta también fechas en el futuro (> 10 min) y chapetas duplicadas activas post-fusión.
   */
  async function importAndMergeBackup(rawPayload, options = {}) {
    // Paso 1: Validación 100% previa antes de abrir transacción de escritura
    const validated = validateBackupPayload(rawPayload);
    const nowMs = Date.now();
    const nowISO = new Date(nowMs).toISOString();

    // Paso 2: Revisar reloj adelantado ANTES de abrir la transacción readwrite
    const clockSkewWarning = inspectBackupClockSkew(validated, nowMs);
    if (clockSkewWarning.detected && !(options && options.allowFutureClock === true)) {
      const skewErr = new Error(
        `El respaldo contiene ${clockSkewWarning.future_records_count} registro(s) con fecha adelantada (~${clockSkewWarning.max_ahead_minutes} min en el futuro). Confirme antes de fusionar.`
      );
      skewErr.code = 'FUTURE_CLOCK_DETECTED';
      skewErr.clock_skew_warning = clockSkewWarning;
      throw skewErr;
    }

    const db = await openDB();

    const summary = await new Promise((resolve, reject) => {
      const tx = db.transaction(TEXT_BACKUP_STORES, 'readwrite');

      const mergeSummary = {
        schema_version: validated.schema_version,
        source_exported_at: validated.exported_at,
        source_finca: validated.meta && validated.meta.finca_nombre ? String(validated.meta.finca_nombre) : '',
        evaluated: 0,
        added: 0,
        updated: 0,
        skipped: 0,
        by_store: {}
      };

      TEXT_BACKUP_STORES.forEach((storeName) => {
        const incomingRows = validated.stores[storeName];
        const def = STORE_DEFINITIONS[storeName];
        const keyField = def.keyPath;

        mergeSummary.by_store[storeName] = {
          evaluated: incomingRows.length,
          added: 0,
          updated: 0,
          skipped: 0
        };

        if (incomingRows.length === 0) {
          return;
        }

        const store = tx.objectStore(storeName);
        const getAllReq = store.getAll();

        getAllReq.onsuccess = () => {
          const existingRows = Array.isArray(getAllReq.result) ? getAllReq.result : [];
          const localMap = new Map();
          existingRows.forEach((row) => {
            if (row && typeof row[keyField] === 'string') {
              localMap.set(row[keyField], row);
            }
          });

          // Seguimiento de registros recién insertados en este mismo lote por si el JSON trae claves repetidas
          const newlyAddedInBatch = new Set();

          incomingRows.forEach((incoming) => {
            mergeSummary.evaluated += 1;
            const key = incoming[keyField];
            const current = localMap.get(key);
            const incomingTime = Date.parse(incoming.updated_at);

            // Claves locales propias de cada dispositivo: no sobrescribir si ya existen localmente
            if (storeName === 'config' && LOCAL_ONLY_CONFIG_KEYS.includes(key)) {
              if (!current) {
                store.put(incoming);
                localMap.set(key, incoming);
                newlyAddedInBatch.add(key);
                mergeSummary.added += 1;
                mergeSummary.by_store[storeName].added += 1;
              } else {
                mergeSummary.skipped += 1;
                mergeSummary.by_store[storeName].skipped += 1;
              }
              return;
            }

            // Unión sin duplicados para el arreglo config.lotes
            if (storeName === 'config' && key === 'lotes' && Array.isArray(incoming.valor)) {
              if (!current) {
                const { merged } = mergeLotesArrays([], incoming.valor);
                const newRecord = Object.assign({}, incoming, {
                  clave: 'lotes',
                  valor: merged
                });
                store.put(newRecord);
                localMap.set(key, newRecord);
                newlyAddedInBatch.add(key);
                mergeSummary.added += 1;
                mergeSummary.by_store[storeName].added += 1;
                return;
              }

              if (Array.isArray(current.valor)) {
                const { merged, addedAny } = mergeLotesArrays(current.valor, incoming.valor);
                if (addedAny) {
                  const mergedRecord = Object.assign({}, current, {
                    clave: 'lotes',
                    valor: merged,
                    created_at: isValidISODate(current.created_at)
                      ? current.created_at
                      : (isValidISODate(incoming.created_at) ? incoming.created_at : nowISO),
                    updated_at: nowISO
                  });
                  store.put(mergedRecord);
                  localMap.set(key, mergedRecord);
                  if (newlyAddedInBatch.has(key)) {
                    mergeSummary.skipped += 1;
                    mergeSummary.by_store[storeName].skipped += 1;
                  } else {
                    mergeSummary.updated += 1;
                    mergeSummary.by_store[storeName].updated += 1;
                  }
                } else {
                  mergeSummary.skipped += 1;
                  mergeSummary.by_store[storeName].skipped += 1;
                }
                return;
              }
            }

            if (!current) {
              store.put(incoming);
              localMap.set(key, incoming);
              newlyAddedInBatch.add(key);
              mergeSummary.added += 1;
              mergeSummary.by_store[storeName].added += 1;
              return;
            }

            const currentTime = Date.parse(current.updated_at);
            let shouldReplace = false;

            if (incomingTime > currentTime) {
              shouldReplace = true;
            } else if (incomingTime === currentTime) {
              const canonIncoming = canonicalStringify(incoming);
              const canonCurrent = canonicalStringify(current);
              if (canonIncoming !== canonCurrent && canonIncoming > canonCurrent) {
                shouldReplace = true;
              }
            }

            if (shouldReplace) {
              store.put(incoming);
              localMap.set(key, incoming);
              if (newlyAddedInBatch.has(key)) {
                // El registro ya se había contado como agregado en este mismo lote;
                // actualizamos el valor final pero contamos el duplicado previo como omitido
                mergeSummary.skipped += 1;
                mergeSummary.by_store[storeName].skipped += 1;
              } else {
                mergeSummary.updated += 1;
                mergeSummary.by_store[storeName].updated += 1;
              }
            } else {
              mergeSummary.skipped += 1;
              mergeSummary.by_store[storeName].skipped += 1;
            }
          });
        };
      });

      tx.oncomplete = () => {
        mergeSummary.clock_skew_warning = clockSkewWarning;
        resolve(mergeSummary);
      };

      tx.onerror = () => {
        reject(new Error(`Fusión abortada por error de escritura: ${tx.error ? tx.error.message : 'error desconocido'}`));
      };

      tx.onabort = () => {
        reject(new Error(`La fusión fue revertida automáticamente para proteger sus datos: ${tx.error ? tx.error.message : 'abortada'}`));
      };
    });

    // Verificar chapetas duplicadas solo en animales activos (!deleted y estado === 'Activo')
    try {
      const nonDeletedAnimals = await getAll('animales');
      summary.duplicate_chapetas = findDuplicateChapetas(nonDeletedAnimals);
    } catch (dupErr) {
      console.warn('No se pudo completar la verificación post-fusión de chapetas duplicadas:', dupErr);
      summary.duplicate_chapetas = [];
    }
    return summary;
  }

  /**
   * Consulta registros por un índice existente del object store.
   * En almacenes operativos filtra borrados lógicos salvo { includeDeleted: true }.
   */
  async function getByIndex(storeName, indexName, key, options = {}) {
    const def = assertValidStore(storeName);
    if (!def.indices.includes(indexName)) {
      throw new Error(`Índice desconocido "${indexName}" en "${storeName}".`);
    }
    const includeDeleted = Boolean(options && options.includeDeleted);
    const db = await openDB();

    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const index = store.index(indexName);
      const req = index.getAll(key);
      let records = [];

      req.onsuccess = () => {
        records = Array.isArray(req.result) ? req.result : [];
      };

      tx.oncomplete = () => {
        if (def.operational && !includeDeleted) {
          resolve(records.filter((item) => item && item.deleted !== true));
        } else {
          resolve(records);
        }
      };

      tx.onerror = () => {
        reject(new Error(`Error consultando índice "${indexName}" en "${storeName}": ${tx.error ? tx.error.message : 'fallo'}`));
      };

      tx.onabort = () => {
        reject(new Error(`Consulta por índice abortada en "${storeName}": ${tx.error ? tx.error.message : 'abortada'}`));
      };
    });
  }

  /**
   * Inserta o actualiza múltiples registros en una sola transacción atómica.
   * Conserva exactamente las reglas de metadatos de put().
   */
  async function putMany(storeName, records, options = {}) {
    const def = assertValidStore(storeName);
    if (!Array.isArray(records)) {
      throw new Error(`putMany en "${storeName}" requiere una lista (array) de registros.`);
    }
    if (records.length === 0) {
      return [];
    }

    const preserveTimestamps = Boolean(options && options.preserveTimestamps);
    const db = await openDB();
    const nowISO = new Date().toISOString();

    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      const savedRecords = new Array(records.length);

      try {
        records.forEach((data, idx) => {
          if (!isPlainObject(data)) {
            throw new Error(`Registro inválido en posición ${idx + 1} para "${storeName}".`);
          }

          if (def.operational) {
            const id = (typeof data.id === 'string' && data.id.trim() !== '')
              ? data.id.trim()
              : generateUUIDv4();

            const getReq = store.get(id);
            getReq.onsuccess = () => {
              const existing = getReq.result || null;
              const createdAt = (existing && isValidISODate(existing.created_at))
                ? existing.created_at
                : (isValidISODate(data.created_at) ? data.created_at : nowISO);

              const updatedAt = (preserveTimestamps && isValidISODate(data.updated_at))
                ? data.updated_at
                : nowISO;

              const deleted = typeof data.deleted === 'boolean'
                ? data.deleted
                : (existing && typeof existing.deleted === 'boolean' ? existing.deleted : false);

              const savedRecord = Object.assign({}, existing || {}, data, {
                id,
                created_at: createdAt,
                updated_at: updatedAt,
                deleted
              });

              savedRecords[idx] = savedRecord;
              store.put(savedRecord);
            };
          } else {
            const clave = typeof data.clave === 'string' ? data.clave.trim() : '';
            if (!clave) {
              throw new Error(`Registro en "config" (posición ${idx + 1}) requiere "clave" no vacía.`);
            }

            const getReq = store.get(clave);
            getReq.onsuccess = () => {
              const existing = getReq.result || null;
              const createdAt = (existing && isValidISODate(existing.created_at))
                ? existing.created_at
                : (isValidISODate(data.created_at) ? data.created_at : nowISO);

              const updatedAt = (preserveTimestamps && isValidISODate(data.updated_at))
                ? data.updated_at
                : nowISO;

              const savedRecord = Object.assign({}, existing || {}, data, {
                clave,
                created_at: createdAt,
                updated_at: updatedAt
              });

              savedRecords[idx] = savedRecord;
              store.put(savedRecord);
            };
          }
        });
      } catch (err) {
        tx.abort();
        reject(err);
        return;
      }

      tx.oncomplete = () => {
        resolve(savedRecords);
      };

      tx.onerror = () => {
        reject(new Error(`Error guardando lote en "${storeName}": ${tx.error ? tx.error.message : 'transacción fallida'}`));
      };

      tx.onabort = () => {
        if (tx.error) {
          reject(new Error(`Escritura por lote abortada en "${storeName}": ${tx.error.message}`));
        }
      };
    });
  }

  /**
   * Elimina físicamente una fotografía del store binario local "fotos" (excluido de respaldos JSON).
   * Restringida exclusivamente a "fotos" para liberar espacio real de Blobs.
   */
  async function deletePhoto(photoId) {
    if (typeof photoId !== 'string' || photoId.trim() === '') {
      throw new Error('Se requiere un "id" válido para eliminar una foto.');
    }

    const db = await openDB();
    const targetId = photoId.trim();

    return new Promise((resolve, reject) => {
      const tx = db.transaction('fotos', 'readwrite');
      const store = tx.objectStore('fotos');
      store.delete(targetId);

      tx.oncomplete = () => {
        resolve(true);
      };

      tx.onerror = () => {
        reject(new Error(`Error eliminando foto [${targetId}]: ${tx.error ? tx.error.message : 'fallo'}`));
      };

      tx.onabort = () => {
        reject(new Error(`Eliminación de foto abortada [${targetId}]: ${tx.error ? tx.error.message : 'abortada'}`));
      };
    });
  }

  /**
   * Obtiene un Map(animal_id -> foto principal activa con menor "orden")
   * recorriendo el store "fotos" con cursor para no retener todas las imágenes en memoria.
   */
  async function getPrimaryPhotosMap() {
    const db = await openDB();

    return new Promise((resolve, reject) => {
      const tx = db.transaction('fotos', 'readonly');
      const store = tx.objectStore('fotos');
      const primaryMap = new Map();
      const cursorReq = store.openCursor();

      cursorReq.onsuccess = (event) => {
        const cursor = event.target.result;
        if (!cursor) {
          return;
        }
        const photo = cursor.value;
        if (photo && photo.deleted !== true && photo.animal_id && photo.id) {
          const existing = primaryMap.get(photo.animal_id);
          const ord = Number(photo.orden) || 99;
          const existingOrd = existing ? (Number(existing.orden) || 99) : Infinity;
          if (!existing || ord < existingOrd) {
            primaryMap.set(photo.animal_id, photo);
          }
        }
        cursor.continue();
      };

      tx.oncomplete = () => {
        resolve(primaryMap);
      };

      tx.onerror = () => {
        reject(new Error(`Error leyendo fotos principales: ${tx.error ? tx.error.message : 'transacción fallida'}`));
      };

      tx.onabort = () => {
        reject(new Error(`Lectura de fotos principales abortada: ${tx.error ? tx.error.message : 'abortada'}`));
      };
    });
  }

  /**
   * Guarda un animal y actualiza/elimina sus fotografías en UNA SOLA transacción
   * readwrite sobre ['animales', 'fotos']. No ejecutar awaits externos dentro.
   * Si ocurre un error (p. ej. QuotaExceededError), la transacción se revierte completa.
   */
  async function saveAnimalWithPhotos(animalRecord, photosToPut = [], photoIdsToDelete = []) {
    if (!isPlainObject(animalRecord)) {
      throw new Error('El registro del animal debe ser un objeto válido.');
    }
    if (!Array.isArray(photosToPut)) {
      throw new Error('La lista de fotos a guardar debe ser un array.');
    }
    if (!Array.isArray(photoIdsToDelete)) {
      throw new Error('La lista de fotos a eliminar debe ser un array.');
    }

    const db = await openDB();
    const nowISO = new Date().toISOString();
    const animalId = (typeof animalRecord.id === 'string' && animalRecord.id.trim() !== '')
      ? animalRecord.id.trim()
      : generateUUIDv4();

    const normalizedDeletes = photoIdsToDelete
      .filter((id) => typeof id === 'string' && id.trim() !== '')
      .map((id) => id.trim());

    const normalizedPuts = photosToPut.map((photoData, idx) => {
      if (!isPlainObject(photoData)) {
        throw new Error(`La foto en posición ${idx + 1} no es un objeto válido.`);
      }
      const photoId = (typeof photoData.id === 'string' && photoData.id.trim() !== '')
        ? photoData.id.trim()
        : generateUUIDv4();
      return { photoId, photoData };
    });

    return new Promise((resolve, reject) => {
      const tx = db.transaction(['animales', 'fotos'], 'readwrite');
      const animalesStore = tx.objectStore('animales');
      const fotosStore = tx.objectStore('fotos');
      let savedAnimal = null;
      const savedPhotos = new Array(normalizedPuts.length);
      let lastError = null;
      let rejected = false;

      const rejectOnce = (err) => {
        if (rejected) return;
        rejected = true;
        reject(err);
      };

      const buildTxError = (fallbackMsg) => {
        const rawErr = lastError || tx.error;
        const errName = rawErr && rawErr.name ? rawErr.name : '';
        const errMsg = rawErr && rawErr.message ? rawErr.message : '';
        const isQuota = errName === 'QuotaExceededError' || /quota/i.test(errMsg);

        if (isQuota) {
          const quotaErr = new Error(
            'No hay espacio suficiente en el teléfono para guardar el animal con sus fotos. No se guardó nada a medias; libere espacio o reduzca la cantidad de fotos e intente nuevamente.'
          );
          quotaErr.name = 'QuotaExceededError';
          quotaErr.code = 'QUOTA_EXCEEDED';
          return quotaErr;
        }
        return new Error(`${fallbackMsg}${errMsg ? `: ${errMsg}` : ''}`);
      };

      try {
        const getAnimalReq = animalesStore.get(animalId);
        getAnimalReq.onsuccess = () => {
          const existing = getAnimalReq.result || null;
          const createdAt = (existing && isValidISODate(existing.created_at))
            ? existing.created_at
            : (isValidISODate(animalRecord.created_at) ? animalRecord.created_at : nowISO);
          const deleted = typeof animalRecord.deleted === 'boolean'
            ? animalRecord.deleted
            : (existing && typeof existing.deleted === 'boolean' ? existing.deleted : false);

          savedAnimal = Object.assign({}, existing || {}, animalRecord, {
            id: animalId,
            created_at: createdAt,
            updated_at: nowISO,
            deleted
          });

          animalesStore.put(savedAnimal);
        };

        normalizedDeletes.forEach((delId) => {
          fotosStore.delete(delId);
        });

        normalizedPuts.forEach(({ photoId, photoData }, idx) => {
          const getPhotoReq = fotosStore.get(photoId);
          getPhotoReq.onsuccess = () => {
            const existingPhoto = getPhotoReq.result || null;
            const createdAt = (existingPhoto && isValidISODate(existingPhoto.created_at))
              ? existingPhoto.created_at
              : (isValidISODate(photoData.created_at) ? photoData.created_at : nowISO);

            const savedPhoto = Object.assign({}, existingPhoto || {}, photoData, {
              id: photoId,
              animal_id: animalId,
              created_at: createdAt,
              updated_at: nowISO,
              deleted: false
            });

            savedPhotos[idx] = savedPhoto;
            fotosStore.put(savedPhoto);
          };
        });
      } catch (err) {
        lastError = err;
        try {
          tx.abort();
        } catch (_abortErr) { /* noop */ }
        rejectOnce(buildTxError('No se pudo guardar el animal y sus fotos; la operación fue revertida'));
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
        rejectOnce(
          buildTxError('No se pudo guardar el animal con sus fotos y todos los cambios fueron revertidos')
        );
      };

      tx.oncomplete = () => {
        resolve({
          animal: savedAnimal,
          photos: savedPhotos.filter(Boolean)
        });
      };
    });
  }

  /**
   * Guarda una IA (store 'reproduccion') y su movimiento de pajillas (-1 o -2 en 'termo_semen')
   * en UNA SOLA transacción readwrite, validando el stock disponible dentro de la misma transacción.
   * No ejecutar awaits externos dentro de la transacción.
   */
  async function saveIAWithStrawMovement(iaRecord, movementMeta = {}) {
    if (!isPlainObject(iaRecord)) {
      throw new Error('El registro de IA debe ser un objeto válido.');
    }

    const loteId = String(iaRecord.lote_pajilla_id || '').trim();
    if (!loteId) {
      const err = new Error('Debe seleccionar un lote de pajillas del termo.');
      err.code = 'LOTE_REQUIRED';
      throw err;
    }

    const rawPajillas = Number(iaRecord.pajillas_usadas);
    if (!Number.isFinite(rawPajillas) || !Number.isInteger(rawPajillas) || (rawPajillas !== 1 && rawPajillas !== 2)) {
      const err = new Error('La cantidad de pajillas usadas debe ser 1 o 2.');
      err.code = 'INVALID_STRAW_COUNT';
      throw err;
    }
    const pajillasUsadas = rawPajillas;

    const db = await openDB();
    const nowISO = new Date().toISOString();
    const iaId = (typeof iaRecord.id === 'string' && iaRecord.id.trim() !== '')
      ? iaRecord.id.trim()
      : generateUUIDv4();
    const movId = (typeof iaRecord.movimiento_pajilla_id === 'string' && iaRecord.movimiento_pajilla_id.trim() !== '')
      ? iaRecord.movimiento_pajilla_id.trim()
      : generateUUIDv4();

    return new Promise((resolve, reject) => {
      const tx = db.transaction(['reproduccion', 'termo_semen'], 'readwrite');
      const reproStore = tx.objectStore('reproduccion');
      const termoStore = tx.objectStore('termo_semen');
      let savedIA = null;
      let savedMov = null;
      let resultingStock = 0;
      let lastError = null;
      let rejected = false;

      const rejectOnce = (err) => {
        if (rejected) return;
        rejected = true;
        reject(err);
      };

      const abortWith = (err) => {
        lastError = err;
        try {
          tx.abort();
        } catch (_abortErr) { /* noop */ }
        rejectOnce(err);
      };

      try {
        const allTermoReq = termoStore.getAll();
        allTermoReq.onsuccess = () => {
          const allTermo = Array.isArray(allTermoReq.result) ? allTermoReq.result : [];
          const lote = allTermo.find((rec) => (
            rec &&
            rec.id === loteId &&
            rec.tipo === 'lote_pajillas' &&
            rec.deleted !== true
          )) || null;

          if (!lote) {
            const notFoundErr = new Error('El lote de pajillas seleccionado no existe o fue eliminado.');
            notFoundErr.code = 'LOTE_NOT_FOUND';
            abortWith(notFoundErr);
            return;
          }

          const rawInit = Number(lote.cantidad_inicial);
          const inicial = Number.isFinite(rawInit) ? Math.trunc(rawInit) : 0;
          let movSum = 0;
          for (let i = 0; i < allTermo.length; i += 1) {
            const m = allTermo[i];
            if (!m || m.deleted === true) continue;
            if (m.tipo !== 'movimiento_pajilla') continue;
            if (m.lote_id !== loteId) continue;
            if (m.id === movId) continue;
            const qty = Number(m.cantidad);
            if (Number.isFinite(qty)) {
              movSum += Math.trunc(qty);
            }
          }

          const currentStock = inicial + movSum;
          if (currentStock < pajillasUsadas) {
            const stockErr = new Error(
              `Stock insuficiente en "${lote.toro_nombre || 'Lote'}". Disponible: ${currentStock} pajilla(s); requeridas: ${pajillasUsadas}.`
            );
            stockErr.code = 'INSUFFICIENT_STOCK';
            stockErr.available = currentStock;
            stockErr.required = pajillasUsadas;
            abortWith(stockErr);
            return;
          }

          const rawCC = iaRecord.condicion_corporal;
          let condicionCorporal = null;
          if (rawCC !== '' && rawCC !== null && typeof rawCC !== 'undefined') {
            const parsedCC = Number(rawCC);
            if (Number.isFinite(parsedCC)) {
              condicionCorporal = Math.round(parsedCC * 100) / 100;
            }
          }

          const protocoloIatfId = (typeof iaRecord.protocolo_iatf_id === 'string' && iaRecord.protocolo_iatf_id.trim() !== '')
            ? iaRecord.protocolo_iatf_id.trim()
            : null;
          const animalId = String(iaRecord.animal_id || '').trim();

          const commitIAAndMovement = () => {
            savedIA = Object.assign({}, iaRecord, {
              id: iaId,
              tipo: 'ia',
              animal_id: animalId,
              fecha: String(iaRecord.fecha || '').trim(),
              lote_pajilla_id: loteId,
              movimiento_pajilla_id: movId,
              pajillas_usadas: pajillasUsadas,
              inseminador: String(iaRecord.inseminador || '').trim(),
              condicion_corporal: condicionCorporal,
              notas: String(iaRecord.notas || '').trim(),
              toro_nombre: String(iaRecord.toro_nombre || lote.toro_nombre || '').trim(),
              toro_codigo: String(iaRecord.toro_codigo || lote.toro_codigo || '').trim(),
              toro_raza: String(iaRecord.toro_raza || lote.raza || '').trim(),
              celo_id: iaRecord.celo_id ? String(iaRecord.celo_id).trim() : null,
              protocolo_iatf_id: protocoloIatfId,
              created_at: isValidISODate(iaRecord.created_at) ? iaRecord.created_at : nowISO,
              updated_at: nowISO,
              deleted: false
            });

            savedMov = {
              id: movId,
              tipo: 'movimiento_pajilla',
              lote_id: loteId,
              subtipo: 'ia',
              cantidad: -pajillasUsadas,
              fecha: savedIA.fecha,
              reproduccion_id: iaId,
              motivo: String((movementMeta && movementMeta.motivo) || '').trim(),
              created_at: nowISO,
              updated_at: nowISO,
              deleted: false
            };

            resultingStock = currentStock - pajillasUsadas;
            reproStore.put(savedIA);
            termoStore.put(savedMov);
          };

          if (protocoloIatfId && movementMeta && movementMeta.preventDuplicateInProtocol === true) {
            const animalIdx = reproStore.index('animal_id');
            const byAnimalReq = animalIdx.getAll(animalId);
            byAnimalReq.onsuccess = () => {
              const existingRows = Array.isArray(byAnimalReq.result) ? byAnimalReq.result : [];
              const duplicate = existingRows.find((r) => (
                r &&
                r.deleted !== true &&
                r.tipo === 'ia' &&
                r.id !== iaId &&
                r.protocolo_iatf_id === protocoloIatfId
              ));
              if (duplicate) {
                const dupErr = new Error('Esta hembra ya tiene una inseminación registrada en este protocolo IATF.');
                dupErr.code = 'ALREADY_INSEMINATED_IN_PROTOCOL';
                abortWith(dupErr);
                return;
              }
              commitIAAndMovement();
            };
            return;
          }

          commitIAAndMovement();
        };
      } catch (err) {
        abortWith(err);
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
        if (lastError) {
          rejectOnce(lastError);
          return;
        }
        const rawErr = tx.error;
        const msg = rawErr && rawErr.message ? rawErr.message : 'transacción revertida';
        rejectOnce(new Error(`No se pudo registrar la IA y descontar pajillas: ${msg}`));
      };

      tx.oncomplete = () => {
        resolve({
          ia: savedIA,
          movimiento: savedMov,
          resultingStock
        });
      };
    });
  }

  /**
   * Borrado lógico atómico de una IA y de su movimiento de pajillas asociado
   * en UNA SOLA transacción readwrite sobre ['reproduccion', 'termo_semen'].
   */
  async function softDeleteIAWithStrawMovement(iaId) {
    if (typeof iaId !== 'string' || iaId.trim() === '') {
      throw new Error('Se requiere un "id" válido para eliminar la IA.');
    }

    const db = await openDB();
    const targetId = iaId.trim();
    const nowISO = new Date().toISOString();

    return new Promise((resolve, reject) => {
      const tx = db.transaction(['reproduccion', 'termo_semen'], 'readwrite');
      const reproStore = tx.objectStore('reproduccion');
      const termoStore = tx.objectStore('termo_semen');
      let updatedIa = null;
      let updatedMov = null;
      let notFound = false;
      let lastError = null;
      let rejected = false;

      const rejectOnce = (err) => {
        if (rejected) return;
        rejected = true;
        reject(err);
      };

      try {
        const getIaReq = reproStore.get(targetId);
        getIaReq.onsuccess = () => {
          const existingIa = getIaReq.result;
          if (!existingIa) {
            notFound = true;
            return;
          }

          updatedIa = Object.assign({}, existingIa, {
            deleted: true,
            created_at: isValidISODate(existingIa.created_at) ? existingIa.created_at : nowISO,
            updated_at: nowISO
          });
          reproStore.put(updatedIa);

          const movId = (typeof existingIa.movimiento_pajilla_id === 'string' && existingIa.movimiento_pajilla_id.trim() !== '')
            ? existingIa.movimiento_pajilla_id.trim()
            : '';

          if (movId) {
            const getMovReq = termoStore.get(movId);
            getMovReq.onsuccess = () => {
              const existingMov = getMovReq.result;
              if (!existingMov) return;
              updatedMov = Object.assign({}, existingMov, {
                deleted: true,
                created_at: isValidISODate(existingMov.created_at) ? existingMov.created_at : nowISO,
                updated_at: nowISO
              });
              termoStore.put(updatedMov);
            };
          } else {
            const scanReq = termoStore.getAll();
            scanReq.onsuccess = () => {
              const allTermo = Array.isArray(scanReq.result) ? scanReq.result : [];
              allTermo.forEach((m) => {
                if (
                  m &&
                  m.deleted !== true &&
                  m.tipo === 'movimiento_pajilla' &&
                  m.reproduccion_id === targetId
                ) {
                  const delMov = Object.assign({}, m, {
                    deleted: true,
                    created_at: isValidISODate(m.created_at) ? m.created_at : nowISO,
                    updated_at: nowISO
                  });
                  if (!updatedMov) updatedMov = delMov;
                  termoStore.put(delMov);
                }
              });
            };
          }
        };
      } catch (err) {
        lastError = err;
        try {
          tx.abort();
        } catch (_abortErr) { /* noop */ }
        rejectOnce(err);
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
        if (lastError) {
          rejectOnce(lastError);
          return;
        }
        const msg = tx.error && tx.error.message ? tx.error.message : 'transacción revertida';
        rejectOnce(new Error(`Error eliminando la IA y restaurando pajillas: ${msg}`));
      };

      tx.oncomplete = () => {
        if (notFound) {
          resolve(null);
          return;
        }
        resolve({ ia: updatedIa, movimiento: updatedMov });
      };
    });
  }

  /**
   * Valida formato de fecha calendario local YYYY-MM-DD sin usar new Date('YYYY-MM-DD').
   */
  function isValidCalendarDateString(val) {
    if (typeof val !== 'string') return false;
    const match = val.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return false;
    const y = Number(match[1]);
    const m = Number(match[2]);
    const d = Number(match[3]);
    const dt = new Date(y, m - 1, d);
    return (
      !Number.isNaN(dt.getTime()) &&
      dt.getFullYear() === y &&
      dt.getMonth() === m - 1 &&
      dt.getDate() === d
    );
  }

  /**
   * Guarda múltiples diagnósticos reproductivos en UNA sola transacción readwrite sobre 'reproduccion'.
   * No ejecuta awaits externos dentro de la transacción.
   */
  async function saveBulkDiagnosticos(records) {
    if (!Array.isArray(records)) {
      throw new Error('saveBulkDiagnosticos requiere una lista (array) de diagnósticos.');
    }
    if (records.length === 0) {
      return [];
    }

    const nowISO = new Date().toISOString();
    const validResultados = new Set(['prenada', 'vacia', 'dudosa']);
    const normalizedItems = records.map((rec, idx) => {
      if (!isPlainObject(rec)) {
        throw new Error(`Diagnóstico inválido en posición ${idx + 1}.`);
      }
      const animalId = typeof rec.animal_id === 'string' ? rec.animal_id.trim() : '';
      if (!animalId) {
        throw new Error(`Diagnóstico en posición ${idx + 1}: falta animal_id.`);
      }
      const fecha = typeof rec.fecha === 'string' ? rec.fecha.trim() : '';
      if (!isValidCalendarDateString(fecha)) {
        throw new Error(`Diagnóstico en posición ${idx + 1}: fecha inválida (YYYY-MM-DD).`);
      }
      const metodo = rec.metodo === 'palpacion' ? 'palpacion' : (rec.metodo === 'eco' ? 'eco' : '');
      if (!metodo) {
        throw new Error(`Diagnóstico en posición ${idx + 1}: método inválido.`);
      }
      const resultado = typeof rec.resultado === 'string' ? rec.resultado.trim() : '';
      if (!validResultados.has(resultado)) {
        throw new Error(`Diagnóstico en posición ${idx + 1}: resultado inválido.`);
      }

      let diasGestacion = null;
      let fechaConcepcionEstimada = '';
      let servicioId = null;
      let servicioTipo = '';
      let diasGestacionRaza = null;
      let fpp = '';

      if (resultado === 'prenada') {
        if (rec.dias_gestacion !== null && rec.dias_gestacion !== '' && typeof rec.dias_gestacion !== 'undefined') {
          const parsedDias = Number(rec.dias_gestacion);
          if (!Number.isFinite(parsedDias) || !Number.isInteger(parsedDias) || parsedDias < 1 || parsedDias > 320) {
            throw new Error(`Diagnóstico en posición ${idx + 1}: días de gestación fuera de rango (1..320).`);
          }
          diasGestacion = parsedDias;
        }
        const rawConc = typeof rec.fecha_concepcion_estimada === 'string' ? rec.fecha_concepcion_estimada.trim() : '';
        if (rawConc) {
          if (!isValidCalendarDateString(rawConc)) {
            throw new Error(`Diagnóstico en posición ${idx + 1}: fecha de concepción inválida (YYYY-MM-DD).`);
          }
          fechaConcepcionEstimada = rawConc;
        }
        if (typeof rec.servicio_id === 'string' && rec.servicio_id.trim() !== '') {
          servicioId = rec.servicio_id.trim();
        }
        if (rec.servicio_tipo === 'ia' || rec.servicio_tipo === 'repaso_toro') {
          servicioTipo = rec.servicio_tipo;
        }
        if (rec.dias_gestacion_raza !== null && rec.dias_gestacion_raza !== '' && typeof rec.dias_gestacion_raza !== 'undefined') {
          const parsedRaza = Number(rec.dias_gestacion_raza);
          if (Number.isFinite(parsedRaza) && Number.isInteger(parsedRaza) && parsedRaza >= 1) {
            diasGestacionRaza = parsedRaza;
          }
        }
        const rawFpp = typeof rec.fpp === 'string' ? rec.fpp.trim() : '';
        if (rawFpp) {
          if (!isValidCalendarDateString(rawFpp)) {
            throw new Error(`Diagnóstico en posición ${idx + 1}: FPP inválida (YYYY-MM-DD).`);
          }
          fpp = rawFpp;
        }
      }

      return {
        id: (typeof rec.id === 'string' && rec.id.trim() !== '') ? rec.id.trim() : generateUUIDv4(),
        tipo: 'diagnostico',
        animal_id: animalId,
        fecha,
        metodo,
        resultado,
        dias_gestacion: diasGestacion,
        fecha_concepcion_estimada: fechaConcepcionEstimada,
        servicio_id: servicioId,
        servicio_tipo: servicioTipo,
        dias_gestacion_raza: diasGestacionRaza,
        fpp,
        notas: String(rec.notas || '').trim(),
        created_at: isValidISODate(rec.created_at) ? rec.created_at : nowISO,
        updated_at: nowISO,
        deleted: false
      };
    });

    const db = await openDB();

    return new Promise((resolve, reject) => {
      const tx = db.transaction('reproduccion', 'readwrite');
      const store = tx.objectStore('reproduccion');
      let lastError = null;
      let rejected = false;

      const rejectOnce = (err) => {
        if (rejected) return;
        rejected = true;
        reject(err);
      };

      try {
        normalizedItems.forEach((item) => {
          store.put(item);
        });
      } catch (err) {
        lastError = err;
        try {
          tx.abort();
        } catch (_abortErr) { /* noop */ }
        rejectOnce(err);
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
        if (lastError) {
          rejectOnce(lastError);
          return;
        }
        const msg = tx.error && tx.error.message ? tx.error.message : 'transacción revertida';
        rejectOnce(new Error(`No se pudo guardar la jornada de palpación: ${msg}`));
      };

      tx.oncomplete = () => {
        resolve(normalizedItems);
      };
    });
  }

  /**
   * Crea la ficha de una cría en 'animales' y actualiza 'crias_ids' en el registro 'parto'
   * dentro de UNA sola transacción readwrite sobre ['animales', 'reproduccion'].
   * Valida límite de crías del parto y chapeta única en animales activos.
   */
  async function createCalfFromCalving(partoId, calfData) {
    const cleanPartoId = typeof partoId === 'string' ? partoId.trim() : '';
    if (!cleanPartoId) {
      const err = new Error('Se requiere el identificador del parto para crear la cría.');
      err.code = 'PARTO_REQUIRED';
      throw err;
    }
    if (!isPlainObject(calfData)) {
      throw new Error('Los datos de la cría deben ser un objeto válido.');
    }

    const chapeta = String(calfData.chapeta || '').trim();
    if (!chapeta) {
      const err = new Error('La chapeta de la cría es obligatoria.');
      err.code = 'CHAPETA_REQUIRED';
      throw err;
    }

    const targetChapetaNorm = normalizeChapeta(chapeta);
    const sexo = calfData.sexo === 'Macho' ? 'Macho' : 'Hembra';
    const allowedCats = sexo === 'Macho'
      ? ['Ternero', 'Novillo', 'Toro']
      : ['Vaca', 'Novilla', 'Ternera'];
    const categoria = allowedCats.includes(calfData.categoria)
      ? calfData.categoria
      : (sexo === 'Macho' ? 'Ternero' : 'Ternera');

    const db = await openDB();
    const nowISO = new Date().toISOString();
    const calfId = generateUUIDv4();

    return new Promise((resolve, reject) => {
      const tx = db.transaction(['animales', 'reproduccion'], 'readwrite');
      const animalesStore = tx.objectStore('animales');
      const reproStore = tx.objectStore('reproduccion');
      let savedCalf = null;
      let updatedParto = null;
      let lastError = null;
      let rejected = false;

      const rejectOnce = (err) => {
        if (rejected) return;
        rejected = true;
        reject(err);
      };

      const abortWith = (err) => {
        lastError = err;
        try {
          tx.abort();
        } catch (_abortErr) { /* noop */ }
        rejectOnce(err);
      };

      try {
        const getPartoReq = reproStore.get(cleanPartoId);
        getPartoReq.onsuccess = () => {
          const parto = getPartoReq.result || null;
          if (!parto || parto.deleted === true || parto.tipo !== 'parto') {
            const err = new Error('El registro de parto no existe o fue eliminado.');
            err.code = 'CALVING_NOT_FOUND';
            abortWith(err);
            return;
          }

          if (parto.resultado === 'muerta') {
            const err = new Error('No se pueden crear fichas de cría para un parto registrado como cría muerta.');
            err.code = 'CALVING_STILLBIRTH';
            abortWith(err);
            return;
          }

          const maxCrias = parto.resultado === 'mellizos' ? 2 : 1;
          const existingCriasIds = Array.isArray(parto.crias_ids)
            ? parto.crias_ids.filter((id) => typeof id === 'string' && id.trim() !== '')
            : [];

          if (existingCriasIds.length >= maxCrias) {
            const err = new Error('Este parto ya alcanzó el máximo de fichas de cría permitidas.');
            err.code = 'CALVING_LIMIT_REACHED';
            abortWith(err);
            return;
          }

          const getAnimalsReq = animalesStore.getAll();
          getAnimalsReq.onsuccess = () => {
            const allAnimals = Array.isArray(getAnimalsReq.result) ? getAnimalsReq.result : [];
            const dup = allAnimals.find((a) => {
              if (!a || a.deleted === true) return false;
              const est = typeof a.estado === 'string' ? a.estado.trim() : '';
              if (est !== '' && est !== 'Activo') return false;
              return normalizeChapeta(a.chapeta) === targetChapetaNorm;
            }) || null;

            if (dup) {
              const dupErr = new Error(
                `Ya existe un animal activo con la chapeta "#${dup.chapeta}"${dup.nombre ? ` (${dup.nombre})` : ''}. Use una chapeta distinta.`
              );
              dupErr.code = 'DUPLICATE_CHAPETA';
              dupErr.duplicateAnimal = {
                id: dup.id,
                chapeta: dup.chapeta,
                nombre: dup.nombre || ''
              };
              abortWith(dupErr);
              return;
            }

            savedCalf = {
              id: calfId,
              chapeta,
              nombre: String(calfData.nombre || '').trim(),
              sexo,
              categoria,
              raza: String(calfData.raza || '').trim(),
              fecha_nacimiento: String(calfData.fecha_nacimiento || parto.fecha || '').trim(),
              hierro: String(calfData.hierro || '').trim(),
              lote: String(calfData.lote || '').trim(),
              madre_id: String(calfData.madre_id || '').trim(),
              madre: String(calfData.madre || '').trim(),
              padre_id: String(calfData.padre_id || '').trim(),
              padre: String(calfData.padre || '').trim(),
              estado: 'Activo',
              observaciones: String(calfData.observaciones || '').trim(),
              created_at: nowISO,
              updated_at: nowISO,
              deleted: false
            };

            updatedParto = Object.assign({}, parto, {
              crias_ids: existingCriasIds.concat([calfId]),
              created_at: isValidISODate(parto.created_at) ? parto.created_at : nowISO,
              updated_at: nowISO,
              deleted: false
            });

            animalesStore.put(savedCalf);
            reproStore.put(updatedParto);
          };
        };
      } catch (err) {
        abortWith(err);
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
        if (lastError) {
          rejectOnce(lastError);
          return;
        }
        const msg = tx.error && tx.error.message ? tx.error.message : 'transacción revertida';
        rejectOnce(new Error(`No se pudo crear la ficha de la cría: ${msg}`));
      };

      tx.oncomplete = () => {
        resolve({ animal: savedCalf, parto: updatedParto });
      };
    });
  }

  global.CG_DB = Object.freeze({
    DB_NAME,
    DB_VERSION,
    SCHEMA_VERSION,
    STORE_DEFINITIONS,
    ALL_STORES,
    TEXT_BACKUP_STORES,
    generateUUIDv4,
    normalizeChapeta,
    openDB,
    getAll,
    getById,
    getByIndex,
    put,
    putMany,
    softDelete,
    deletePhoto,
    getPrimaryPhotosMap,
    saveAnimalWithPhotos,
    saveIAWithStrawMovement,
    softDeleteIAWithStrawMovement,
    saveBulkDiagnosticos,
    createCalfFromCalving,
    getConfigValue,
    setConfigValue,
    DEFAULT_REPRO_CONFIG,
    normalizeReproConfig,
    ensureReproConfigSeeded,
    getReproConfig,
    setReproConfig,
    getDatabaseStats,
    exportBackupData,
    validateBackupPayload,
    inspectBackupClockSkew,
    importAndMergeBackup
  });
})(window);
