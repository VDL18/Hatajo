/**
 * Hatajo — Módulo de Rotación de Potreros
 * Almacén: potreros (ControlGanaderoDB v1)
 * Cero dependencias externas · ES6+ compatible con Android WebView antiguo · Rutas estrictamente relativas
 */
(function (global) {
  'use strict';

  const DB = global.CG_DB;
  if (!DB) {
    throw new Error('El módulo de base de datos (CG_DB) no está disponible para Potreros.');
  }

  /* ========================================================================
     Constantes de Dominio
     ======================================================================== */

  const POTREROS_TABS = Object.freeze([
    { id: 'potreros', label: 'Potreros' },
    { id: 'historial', label: 'Historial' }
  ]);

  const STATUS_FILTERS = Object.freeze([
    'Todos',
    'Ocupado',
    'En descanso',
    'Disponible',
    'Mantenimiento'
  ]);

  const STATUS_PRIORITY = Object.freeze({
    Ocupado: 0,
    'En descanso': 1,
    Disponible: 2,
    Mantenimiento: 3
  });

  const HISTORY_PAGE_SIZE = 60;
  const MS_PER_DAY = 86400000;
  const HECTAREAS_REGEX = /^\d+([.,]\d{1,2})?$/;
  const INTERNAL_TOKEN_REGEX = /^__[A-Z0-9_]+__$/;

  /* ========================================================================
     Puente con app.js y Estado Interno
     ======================================================================== */

  let host = {
    navigateToView: () => {},
    navigateBackOrTo: (viewId, _params, opts) => host.navigateToView(viewId, opts),
    showToast: () => {},
    reportError: (err, ctx) => console.error(ctx, err),
    escapeHTML: (v) => String(v === null || typeof v === 'undefined' ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;'),
    formatDateTimeLocal: (iso) => String(iso || ''),
    refreshStats: async () => {},
    rerenderCurrentView: () => {},
    openConfirmModal: (opts) => {
      if (opts && typeof opts.onLeave === 'function') opts.onLeave();
    }
  };

  const state = {
    loaded: false,
    activeView: null,
    activeTab: 'potreros',
    viewSession: 0,

    // Caché en memoria del almacén 'potreros' y lecturas de apoyo
    potreros: [],
    estancias: [],
    allPotrerosById: new Map(),
    configLotes: [],
    fallbackAnimals: [],

    // Indicadores de operaciones en curso
    isSaving: false,
    isDeleting: false,
    notice: '',
    error: '',

    // Filtros de pestaña Potreros
    statusFilter: 'Todos',
    searchQuery: '',

    // Paneles en línea: null | 'move' | 'potrero' | 'exit'
    activePanel: null,
    editingPotreroId: null,
    exitingEstanciaId: null,
    panelDraft: null,
    panelInitialSnapshot: '',
    panelError: '',

    // Filtros de pestaña Historial
    histFilterPotreroId: 'Todos',
    histFilterLote: 'Todos',
    histVisibleLimit: HISTORY_PAGE_SIZE
  };

  let delegatedOutletEl = null;
  let activeOutletClick = null;
  let activeOutletChange = null;
  let activeOutletInput = null;
  let activeOutletSubmit = null;
  let searchDebounceTimer = null;
  let exitFocusTimer = null;
  let activeLoadPromise = null;

  /* ========================================================================
     Utilidades Puras de Texto, Fechas Locales y Hectáreas
     ======================================================================== */

  function esc(val) {
    return host.escapeHTML(val);
  }

  function normalizeText(str) {
    return String(str === null || typeof str === 'undefined' ? '' : str)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();
  }

  function isValidLoteName(raw) {
    const clean = String(raw === null || typeof raw === 'undefined' ? '' : raw).trim();
    if (!clean) return false;
    if (INTERNAL_TOKEN_REGEX.test(clean)) return false;
    return true;
  }

  function getTodayLocalISO(nowDate) {
    const dt = nowDate instanceof Date ? nowDate : new Date();
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const d = String(dt.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function parseCalendarDateParts(isoDate) {
    if (typeof isoDate !== 'string') return null;
    const match = isoDate.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return null;
    const y = Number(match[1]);
    const m = Number(match[2]);
    const d = Number(match[3]);
    const dt = new Date(y, m - 1, d);
    if (
      Number.isNaN(dt.getTime()) ||
      dt.getFullYear() !== y ||
      dt.getMonth() !== m - 1 ||
      dt.getDate() !== d
    ) {
      return null;
    }
    return { y, m, d };
  }

  function diffCalendarDays(startISO, endISO) {
    const a = parseCalendarDateParts(startISO);
    const b = parseCalendarDateParts(endISO);
    if (!a || !b) return null;
    const utcA = Date.UTC(a.y, a.m - 1, a.d);
    const utcB = Date.UTC(b.y, b.m - 1, b.d);
    return Math.round((utcB - utcA) / MS_PER_DAY);
  }

  function formatDateDisplay(isoDate) {
    const p = parseCalendarDateParts(isoDate);
    if (!p) return isoDate ? String(isoDate) : '';
    const dt = new Date(p.y, p.m - 1, p.d, 12, 0, 0);
    return dt.toLocaleDateString('es-CO', {
      day: '2-digit',
      month: 'short',
      year: 'numeric'
    });
  }

  function parseHectareas(raw) {
    if (raw === null || typeof raw === 'undefined') return null;
    if (typeof raw === 'number') {
      if (!Number.isFinite(raw) || raw <= 0) return null;
      const rounded = Math.round(raw * 100) / 100;
      return rounded > 0 ? rounded : null;
    }
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (!HECTAREAS_REGEX.test(trimmed)) return null;
    const normalized = trimmed.replace(',', '.');
    const num = Number(normalized);
    if (!Number.isFinite(num) || num <= 0) return null;
    const rounded = Math.round(num * 100) / 100;
    return rounded > 0 ? rounded : null;
  }

  function validateHectareasInput(raw) {
    if (raw === null || typeof raw === 'undefined') {
      return { valid: true, value: null, error: '' };
    }
    if (typeof raw === 'string' && raw.trim() === '') {
      return { valid: true, value: null, error: '' };
    }
    const parsed = parseHectareas(raw);
    if (parsed === null) {
      return {
        valid: false,
        value: null,
        error: 'Hectáreas inválidas. Use un número positivo con máximo 2 decimales (ej. 12,5 o 12.50).'
      };
    }
    return { valid: true, value: parsed, error: '' };
  }

  function formatHectareas(val) {
    const num = parseHectareas(val);
    if (num === null) return '';
    if (Number.isInteger(num)) return `${num} ha`;
    return `${num.toFixed(2).replace(/0$/, '').replace(/\.$/, '')} ha`;
  }

  function formatHectareasExact(val) {
    const num = parseHectareas(val);
    if (num === null) return '';
    return String(num);
  }

  function formatDiasOcupacion(dias) {
    if (dias === null || typeof dias === 'undefined' || !Number.isFinite(dias)) return '—';
    if (dias <= 0) return 'Hoy (0 d)';
    return dias === 1 ? '1 día' : `${dias} días`;
  }

  function formatDiasDuracion(dias) {
    if (dias === null || typeof dias === 'undefined' || !Number.isFinite(dias)) return '—';
    const safe = Math.max(0, dias);
    return safe === 1 ? '1 día' : `${safe} días`;
  }

  function formatCabezas(count) {
    const n = Number(count) || 0;
    return n === 1 ? '1 animal' : `${n} animales`;
  }

  function isStayOpen(estancia) {
    if (!estancia || typeof estancia !== 'object') return false;
    if (estancia.fecha_salida === null || typeof estancia.fecha_salida === 'undefined') return true;
    return String(estancia.fecha_salida).trim() === '';
  }

  function compareNombreES(a, b) {
    return String(a || '').localeCompare(String(b || ''), 'es-CO', {
      numeric: true,
      sensitivity: 'base'
    });
  }

  /* ========================================================================
     Derivación Pura de Estado y Planificación de Operaciones
     ======================================================================== */

  function countActiveAnimalsByLote(animals) {
    const counts = new Map();
    const list = Array.isArray(animals) ? animals : [];
    for (let i = 0; i < list.length; i += 1) {
      const a = list[i];
      if (!a || a.deleted === true) continue;
      const estado = (typeof a.estado === 'string' && a.estado.trim() !== '')
        ? a.estado.trim()
        : 'Activo';
      if (estado !== 'Activo') continue;
      const key = normalizeText(a.lote);
      if (!key) continue;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return counts;
  }

  function compareOpenStayAsc(a, b) {
    const fa = String(a && a.fecha_entrada ? a.fecha_entrada : '');
    const fb = String(b && b.fecha_entrada ? b.fecha_entrada : '');
    if (fa !== fb) return fa < fb ? -1 : 1;

    const la = compareNombreES(a && a.lote ? a.lote : '', b && b.lote ? b.lote : '');
    if (la !== 0) return la;

    const ca = String(a && a.estancia && a.estancia.created_at ? a.estancia.created_at : '');
    const cb = String(b && b.estancia && b.estancia.created_at ? b.estancia.created_at : '');
    if (ca !== cb) return ca < cb ? -1 : 1;

    const ia = String(a && a.id ? a.id : '');
    const ib = String(b && b.id ? b.id : '');
    if (ia !== ib) return ia < ib ? -1 : 1;
    return 0;
  }

  function derivePotrerosState(records, animals, todayISOArg) {
    const todayISO = parseCalendarDateParts(todayISOArg) ? todayISOArg.trim() : getTodayLocalISO();
    const list = Array.isArray(records) ? records : [];
    const activeCountByLoteKey = countActiveAnimalsByLote(animals);

    const activePotreros = [];
    const activeEstanciasByPotrero = new Map();
    const openEstanciasByLoteKey = new Map();

    for (let i = 0; i < list.length; i += 1) {
      const r = list[i];
      if (!r || r.deleted === true) continue;
      if (r.tipo === 'potrero' && r.id) {
        activePotreros.push(r);
      } else if (r.tipo === 'estancia' && r.potrero_id) {
        if (!activeEstanciasByPotrero.has(r.potrero_id)) {
          activeEstanciasByPotrero.set(r.potrero_id, []);
        }
        activeEstanciasByPotrero.get(r.potrero_id).push(r);

        if (isStayOpen(r) && isValidLoteName(r.lote)) {
          const loteKey = normalizeText(r.lote);
          if (!openEstanciasByLoteKey.has(loteKey)) {
            openEstanciasByLoteKey.set(loteKey, []);
          }
          openEstanciasByLoteKey.get(loteKey).push(r);
        }
      }
    }

    const items = [];
    const byId = new Map();
    const summary = {
      total: 0,
      ocupados: 0,
      enDescanso: 0,
      disponibles: 0,
      mantenimiento: 0
    };

    for (let i = 0; i < activePotreros.length; i += 1) {
      const potrero = activePotreros[i];
      const stays = activeEstanciasByPotrero.get(potrero.id) || [];
      const estanciasAbiertas = [];
      let ultimaFechaSalida = null;
      let closedCount = 0;

      for (let j = 0; j < stays.length; j += 1) {
        const st = stays[j];
        if (isStayOpen(st)) {
          const fechaEntrada = typeof st.fecha_entrada === 'string' ? st.fecha_entrada.trim() : '';
          const loteClean = String(st.lote || '').trim();
          const loteKey = normalizeText(loteClean);
          estanciasAbiertas.push({
            estancia: st,
            id: st.id,
            lote: loteClean,
            loteKey,
            animalesActivos: loteKey ? (activeCountByLoteKey.get(loteKey) || 0) : 0,
            fecha_entrada: fechaEntrada,
            diasOcupacion: diffCalendarDays(fechaEntrada, todayISO),
            notas: String(st.notas || '').trim()
          });
        } else {
          const fechaSalida = typeof st.fecha_salida === 'string' ? st.fecha_salida.trim() : '';
          if (parseCalendarDateParts(fechaSalida)) {
            closedCount += 1;
            if (!ultimaFechaSalida || fechaSalida > ultimaFechaSalida) {
              ultimaFechaSalida = fechaSalida;
            }
          }
        }
      }

      estanciasAbiertas.sort(compareOpenStayAsc);

      let maxDiasOcupacion = null;
      for (let j = 0; j < estanciasAbiertas.length; j += 1) {
        const d = estanciasAbiertas[j].diasOcupacion;
        if (d !== null && (maxDiasOcupacion === null || d > maxDiasOcupacion)) {
          maxDiasOcupacion = d;
        }
      }

      let estado = 'Disponible';
      let diasDescanso = null;
      const enMantenimiento = potrero.en_mantenimiento === true;

      if (estanciasAbiertas.length > 0) {
        estado = 'Ocupado';
        summary.ocupados += 1;
      } else if (enMantenimiento) {
        estado = 'Mantenimiento';
        summary.mantenimiento += 1;
      } else if (ultimaFechaSalida) {
        estado = 'En descanso';
        diasDescanso = diffCalendarDays(ultimaFechaSalida, todayISO);
        summary.enDescanso += 1;
      } else {
        estado = 'Disponible';
        summary.disponibles += 1;
      }
      summary.total += 1;

      const derived = {
        id: potrero.id,
        potrero,
        nombre: String(potrero.nombre || '').trim(),
        hectareas: parseHectareas(potrero.hectareas),
        pasto: String(potrero.pasto || '').trim(),
        notas: String(potrero.notas || '').trim(),
        enMantenimiento,
        estado,
        estanciasAbiertas,
        maxDiasOcupacion,
        closedCount,
        ultimaFechaSalida,
        diasDescanso
      };

      items.push(derived);
      byId.set(potrero.id, derived);
    }

    items.sort((a, b) => {
      const pa = Object.prototype.hasOwnProperty.call(STATUS_PRIORITY, a.estado)
        ? STATUS_PRIORITY[a.estado]
        : 9;
      const pb = Object.prototype.hasOwnProperty.call(STATUS_PRIORITY, b.estado)
        ? STATUS_PRIORITY[b.estado]
        : 9;
      if (pa !== pb) return pa - pb;

      if (a.estado === 'Ocupado') {
        const da = a.maxDiasOcupacion === null ? -1 : a.maxDiasOcupacion;
        const db = b.maxDiasOcupacion === null ? -1 : b.maxDiasOcupacion;
        if (da !== db) return db - da;
      } else if (a.estado === 'En descanso') {
        const da = a.diasDescanso === null ? -1 : a.diasDescanso;
        const db = b.diasDescanso === null ? -1 : b.diasDescanso;
        if (da !== db) return db - da;
      }

      return compareNombreES(a.nombre, b.nombre);
    });

    return {
      items,
      byId,
      summary,
      activeCountByLoteKey,
      openEstanciasByLoteKey
    };
  }

  function validatePotreroDraft(draft, existingRecords, editingId) {
    const src = draft && typeof draft === 'object' ? draft : {};
    const nombre = String(src.nombre === null || typeof src.nombre === 'undefined' ? '' : src.nombre).trim();
    if (!nombre) {
      return {
        ok: false,
        error: 'El nombre del potrero es obligatorio.',
        normalized: null
      };
    }

    const nombreKey = normalizeText(nombre);
    const list = Array.isArray(existingRecords) ? existingRecords : [];
    const editIdClean = editingId ? String(editingId).trim() : '';

    for (let i = 0; i < list.length; i += 1) {
      const r = list[i];
      if (!r || r.deleted === true || r.tipo !== 'potrero') continue;
      if (editIdClean && r.id === editIdClean) continue;
      if (normalizeText(r.nombre) === nombreKey) {
        return {
          ok: false,
          error: `Ya existe un potrero activo llamado "${String(r.nombre || '').trim()}".`,
          normalized: null
        };
      }
    }

    const haCheck = validateHectareasInput(src.hectareas);
    if (!haCheck.valid) {
      return {
        ok: false,
        error: haCheck.error,
        normalized: null
      };
    }

    const pasto = String(src.pasto === null || typeof src.pasto === 'undefined' ? '' : src.pasto).trim();
    const notas = String(src.notas === null || typeof src.notas === 'undefined' ? '' : src.notas).trim();
    const enMantenimiento = src.en_mantenimiento === true;

    return {
      ok: true,
      error: '',
      normalized: {
        nombre,
        hectareas: haCheck.value,
        pasto,
        en_mantenimiento: enMantenimiento,
        notas
      }
    };
  }

  function buildPotreroPersistenceRecord(normalized, existingRecord) {
    const nowId = (existingRecord && existingRecord.id)
      ? existingRecord.id
      : DB.generateUUIDv4();
    const rec = {
      id: nowId,
      tipo: 'potrero',
      nombre: normalized.nombre,
      hectareas: normalized.hectareas,
      pasto: normalized.pasto,
      en_mantenimiento: normalized.en_mantenimiento === true,
      notas: normalized.notas,
      deleted: false
    };
    if (existingRecord && existingRecord.created_at) {
      rec.created_at = existingRecord.created_at;
    }
    return rec;
  }

  function planMoveLote(params) {
    const opts = params && typeof params === 'object' ? params : {};
    const todayISO = parseCalendarDateParts(opts.todayISO) ? opts.todayISO.trim() : getTodayLocalISO();
    const loteClean = String(opts.lote === null || typeof opts.lote === 'undefined' ? '' : opts.lote).trim();
    if (!isValidLoteName(loteClean)) {
      return {
        ok: false,
        error: 'Seleccione un lote válido para mover.',
        warnings: [],
        requiresConfirm: false,
        closedCount: 0,
        potreroDestino: null,
        recordsToPut: []
      };
    }

    const destId = String(opts.potreroDestinoId === null || typeof opts.potreroDestinoId === 'undefined' ? '' : opts.potreroDestinoId).trim();
    const list = Array.isArray(opts.records) ? opts.records : [];

    let potreroDestino = null;
    for (let i = 0; i < list.length; i += 1) {
      const r = list[i];
      if (r && r.deleted !== true && r.tipo === 'potrero' && r.id === destId) {
        potreroDestino = r;
        break;
      }
    }
    if (!potreroDestino) {
      return {
        ok: false,
        error: 'Seleccione un potrero destino activo.',
        warnings: [],
        requiresConfirm: false,
        closedCount: 0,
        potreroDestino: null,
        recordsToPut: []
      };
    }

    const fechaClean = String(opts.fecha === null || typeof opts.fecha === 'undefined' ? '' : opts.fecha).trim();
    if (!parseCalendarDateParts(fechaClean)) {
      return {
        ok: false,
        error: 'Ingrese una fecha válida (AAAA-MM-DD).',
        warnings: [],
        requiresConfirm: false,
        closedCount: 0,
        potreroDestino,
        recordsToPut: []
      };
    }
    if (fechaClean > todayISO) {
      return {
        ok: false,
        error: 'La fecha del movimiento no puede ser futura.',
        warnings: [],
        requiresConfirm: false,
        closedCount: 0,
        potreroDestino,
        recordsToPut: []
      };
    }

    const loteKey = normalizeText(loteClean);
    const openStaysOfLote = [];
    const otherOpenStaysInDest = [];

    for (let i = 0; i < list.length; i += 1) {
      const r = list[i];
      if (!r || r.deleted === true || r.tipo !== 'estancia') continue;
      if (!isStayOpen(r)) continue;
      const stayLoteKey = normalizeText(r.lote);
      if (stayLoteKey && stayLoteKey === loteKey) {
        openStaysOfLote.push(r);
      } else if (r.potrero_id === potreroDestino.id) {
        otherOpenStaysInDest.push(r);
      }
    }

    for (let i = 0; i < openStaysOfLote.length; i += 1) {
      if (openStaysOfLote[i].potrero_id === potreroDestino.id) {
        return {
          ok: false,
          error: `El lote "${loteClean}" ya está en el potrero "${potreroDestino.nombre}".`,
          warnings: [],
          requiresConfirm: false,
          closedCount: 0,
          potreroDestino,
          recordsToPut: []
        };
      }
    }

    for (let i = 0; i < openStaysOfLote.length; i += 1) {
      const stay = openStaysOfLote[i];
      const entryDate = typeof stay.fecha_entrada === 'string' ? stay.fecha_entrada.trim() : '';
      if (parseCalendarDateParts(entryDate) && fechaClean < entryDate) {
        return {
          ok: false,
          error: `La fecha del movimiento (${formatDateDisplay(fechaClean)}) no puede ser anterior a la entrada actual del lote (${formatDateDisplay(entryDate)}).`,
          warnings: [],
          requiresConfirm: false,
          closedCount: 0,
          potreroDestino,
          recordsToPut: []
        };
      }
    }

    const warnings = [];
    if (otherOpenStaysInDest.length > 0) {
      const seenNames = new Set();
      const names = [];
      for (let i = 0; i < otherOpenStaysInDest.length; i += 1) {
        const nm = String(otherOpenStaysInDest[i].lote || '').trim();
        const k = normalizeText(nm);
        if (!nm || seenNames.has(k)) continue;
        seenNames.add(k);
        names.push(nm);
      }
      if (names.length === 1) {
        warnings.push({
          code: 'POTRERO_OCUPADO',
          message: `Este potrero ya tiene al lote ${names[0]}.`
        });
      } else if (names.length > 1) {
        warnings.push({
          code: 'POTRERO_OCUPADO',
          message: `Este potrero ya tiene a los lotes ${names.join(', ')}.`
        });
      }
    }

    if (potreroDestino.en_mantenimiento === true) {
      warnings.push({
        code: 'POTRERO_MANTENIMIENTO',
        message: `El potrero "${potreroDestino.nombre}" está marcado en mantenimiento.`
      });
    }

    const notasClean = String(opts.notas === null || typeof opts.notas === 'undefined' ? '' : opts.notas).trim();
    const recordsToPut = [];

    for (let i = 0; i < openStaysOfLote.length; i += 1) {
      const stay = openStaysOfLote[i];
      const closedRecord = {
        id: stay.id,
        tipo: 'estancia',
        potrero_id: stay.potrero_id,
        lote: String(stay.lote || '').trim(),
        fecha_entrada: typeof stay.fecha_entrada === 'string' ? stay.fecha_entrada.trim() : '',
        fecha_salida: fechaClean,
        notas: String(stay.notas || '').trim(),
        deleted: false
      };
      if (stay.created_at) {
        closedRecord.created_at = stay.created_at;
      }
      recordsToPut.push(closedRecord);
    }

    recordsToPut.push({
      id: DB.generateUUIDv4(),
      tipo: 'estancia',
      potrero_id: potreroDestino.id,
      lote: loteClean,
      fecha_entrada: fechaClean,
      fecha_salida: null,
      notas: notasClean,
      deleted: false
    });

    return {
      ok: true,
      error: '',
      warnings,
      requiresConfirm: warnings.length > 0,
      closedCount: openStaysOfLote.length,
      potreroDestino,
      recordsToPut
    };
  }

  function planCloseEstancia(params) {
    const opts = params && typeof params === 'object' ? params : {};
    const estancia = opts.estancia;
    const todayISO = parseCalendarDateParts(opts.todayISO) ? opts.todayISO.trim() : getTodayLocalISO();

    if (!estancia || estancia.deleted === true || estancia.tipo !== 'estancia' || !isStayOpen(estancia)) {
      return {
        ok: false,
        error: 'La estancia seleccionada ya está cerrada o no existe.',
        record: null
      };
    }

    const fechaSalida = String(opts.fechaSalida === null || typeof opts.fechaSalida === 'undefined' ? '' : opts.fechaSalida).trim();
    if (!parseCalendarDateParts(fechaSalida)) {
      return {
        ok: false,
        error: 'Ingrese una fecha de salida válida (AAAA-MM-DD).',
        record: null
      };
    }
    if (fechaSalida > todayISO) {
      return {
        ok: false,
        error: 'La fecha de salida no puede ser futura.',
        record: null
      };
    }

    const fechaEntrada = typeof estancia.fecha_entrada === 'string' ? estancia.fecha_entrada.trim() : '';
    if (parseCalendarDateParts(fechaEntrada) && fechaSalida < fechaEntrada) {
      return {
        ok: false,
        error: `La fecha de salida (${formatDateDisplay(fechaSalida)}) no puede ser anterior a la entrada (${formatDateDisplay(fechaEntrada)}).`,
        record: null
      };
    }

    const prevNotas = String(estancia.notas || '').trim();
    const exitNotas = String(opts.notasSalida === null || typeof opts.notasSalida === 'undefined' ? '' : opts.notasSalida).trim();
    let mergedNotas = prevNotas;
    if (exitNotas) {
      mergedNotas = prevNotas ? `${prevNotas} · Salida: ${exitNotas}` : exitNotas;
    }

    const record = {
      id: estancia.id,
      tipo: 'estancia',
      potrero_id: estancia.potrero_id,
      lote: String(estancia.lote || '').trim(),
      fecha_entrada: fechaEntrada,
      fecha_salida: fechaSalida,
      notas: mergedNotas,
      deleted: false
    };
    if (estancia.created_at) {
      record.created_at = estancia.created_at;
    }

    return {
      ok: true,
      error: '',
      record
    };
  }

  function canDeletePotrero(potreroId, records) {
    const targetId = String(potreroId === null || typeof potreroId === 'undefined' ? '' : potreroId).trim();
    const list = Array.isArray(records) ? records : [];
    let openCount = 0;

    for (let i = 0; i < list.length; i += 1) {
      const r = list[i];
      if (!r || r.deleted === true || r.tipo !== 'estancia') continue;
      if (r.potrero_id === targetId && isStayOpen(r)) {
        openCount += 1;
      }
    }

    if (openCount > 0) {
      return {
        allowed: false,
        openCount,
        error: 'Saca o mueve el lote antes de eliminar este potrero.'
      };
    }

    return {
      allowed: true,
      openCount: 0,
      error: ''
    };
  }

  /* ========================================================================
     Caché Local e Integración con Hato y Config
     ======================================================================== */

  function getCombinedActiveRecords() {
    return state.potreros.concat(state.estancias);
  }

  function rebuildMemoryFromAllRows(rows) {
    const allPotrerosById = new Map();
    const potreros = [];
    const estancias = [];
    const list = Array.isArray(rows) ? rows : [];

    for (let i = 0; i < list.length; i += 1) {
      const rec = list[i];
      if (!rec || !rec.id) continue;
      if (rec.tipo === 'potrero') {
        allPotrerosById.set(rec.id, rec);
        if (rec.deleted !== true) {
          potreros.push(rec);
        }
      } else if (rec.tipo === 'estancia') {
        if (rec.deleted !== true) {
          estancias.push(rec);
        }
      }
    }

    state.allPotrerosById = allPotrerosById;
    state.potreros = potreros;
    state.estancias = estancias;
  }

  function upsertRecordsInMemory(savedList) {
    const items = Array.isArray(savedList) ? savedList : [savedList];
    for (let i = 0; i < items.length; i += 1) {
      const rec = items[i];
      if (!rec || !rec.id) continue;
      if (rec.tipo === 'potrero') {
        state.allPotrerosById.set(rec.id, rec);
        const idx = state.potreros.findIndex((p) => p && p.id === rec.id);
        if (rec.deleted === true) {
          if (idx >= 0) state.potreros.splice(idx, 1);
        } else if (idx >= 0) {
          state.potreros[idx] = rec;
        } else {
          state.potreros.push(rec);
        }
      } else if (rec.tipo === 'estancia') {
        const idx = state.estancias.findIndex((e) => e && e.id === rec.id);
        if (rec.deleted === true) {
          if (idx >= 0) state.estancias.splice(idx, 1);
        } else if (idx >= 0) {
          state.estancias[idx] = rec;
        } else {
          state.estancias.push(rec);
        }
      }
    }
  }

  async function reloadFromDB() {
    const hasHato = Boolean(global.CG_HATO && typeof global.CG_HATO.getAnimals === 'function');
    const tasks = [
      DB.getAll('potreros', { includeDeleted: true }),
      DB.getConfigValue('lotes', [])
    ];
    if (!hasHato) {
      tasks.push(DB.getAll('animales'));
    }

    const results = await Promise.all(tasks);
    rebuildMemoryFromAllRows(results[0]);
    state.configLotes = Array.isArray(results[1])
      ? results[1].filter((item) => typeof item === 'string' && isValidLoteName(item))
      : [];
    if (!hasHato) {
      state.fallbackAnimals = Array.isArray(results[2]) ? results[2] : [];
    }
    state.loaded = true;
    syncValidHistorialFilters();
  }

  async function ensureLoaded() {
    if (state.loaded) return;
    if (!activeLoadPromise) {
      activeLoadPromise = reloadFromDB().finally(() => {
        activeLoadPromise = null;
      });
    }
    await activeLoadPromise;
  }

  function getAllAnimals() {
    if (global.CG_HATO && typeof global.CG_HATO.getAnimals === 'function') {
      const list = global.CG_HATO.getAnimals();
      if (Array.isArray(list)) return list;
    }
    return state.fallbackAnimals;
  }

  function getAvailableLotes() {
    const seen = new Set();
    const out = [];
    const push = (raw) => {
      if (typeof raw !== 'string') return;
      const clean = raw.trim();
      if (!isValidLoteName(clean)) return;
      const key = normalizeText(clean);
      if (seen.has(key)) return;
      seen.add(key);
      out.push(clean);
    };

    const hasEffectiveLotes = Boolean(
      global.CG_HATO && typeof global.CG_HATO.getEffectiveLotes === 'function'
    );
    if (hasEffectiveLotes) {
      const hatoLotes = global.CG_HATO.getEffectiveLotes();
      if (Array.isArray(hatoLotes)) hatoLotes.forEach(push);
    } else {
      state.configLotes.forEach(push);
    }

    const animals = getAllAnimals();
    for (let i = 0; i < animals.length; i += 1) {
      const a = animals[i];
      if (!a || a.deleted === true) continue;
      const estado = (typeof a.estado === 'string' && a.estado.trim() !== '') ? a.estado.trim() : 'Activo';
      if (estado !== 'Activo') continue;
      if (a.lote) push(a.lote);
    }

    for (let i = 0; i < state.estancias.length; i += 1) {
      const st = state.estancias[i];
      if (st && st.deleted !== true && isStayOpen(st) && st.lote) {
        push(st.lote);
      }
    }

    out.sort(compareNombreES);
    return out;
  }

  function getPotreroDisplayInfo(potreroId) {
    const rec = potreroId ? state.allPotrerosById.get(potreroId) : null;
    if (!rec) {
      return {
        nombre: 'Potrero desconocido',
        deleted: false
      };
    }
    return {
      nombre: String(rec.nombre || '').trim() || 'Sin nombre',
      deleted: rec.deleted === true
    };
  }

  function getCurrentDerived(todayISO) {
    return derivePotrerosState(getCombinedActiveRecords(), getAllAnimals(), todayISO || getTodayLocalISO());
  }

  function getOperationFlags() {
    return {
      isSaving: state.isSaving,
      isDeleting: state.isDeleting
    };
  }

  /* ========================================================================
     Borradores, Paneles y Cambios Sin Guardar
     ======================================================================== */

  function buildPanelSnapshot() {
    if (!state.activePanel || !state.panelDraft) return '';
    return JSON.stringify({
      panel: state.activePanel,
      editingPotreroId: state.editingPotreroId || '',
      exitingEstanciaId: state.exitingEstanciaId || '',
      draft: state.panelDraft
    });
  }

  function clearExitFocusTimer() {
    if (exitFocusTimer) {
      clearTimeout(exitFocusTimer);
      exitFocusTimer = null;
    }
  }

  function focusExitForm() {
    clearExitFocusTimer();
    if (typeof document === 'undefined') return;
    const reqSession = state.viewSession;
    const targetEstanciaId = state.exitingEstanciaId;
    exitFocusTimer = setTimeout(() => {
      exitFocusTimer = null;
      if (!canRerenderCurrent(reqSession) || state.activePanel !== 'exit' || state.exitingEstanciaId !== targetEstanciaId) {
        return;
      }
      const formEl = document.getElementById('potreros-exit-form');
      if (formEl && typeof formEl.scrollIntoView === 'function') {
        try {
          formEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        } catch (_err) {
          formEl.scrollIntoView();
        }
      }
      const focusTarget = document.getElementById('pot-exit-fecha') || document.getElementById('pot-exit-notas');
      if (focusTarget && typeof focusTarget.focus === 'function') {
        focusTarget.focus();
      }
    }, 30);
  }

  function closePanelInternal() {
    clearExitFocusTimer();
    state.activePanel = null;
    state.editingPotreroId = null;
    state.exitingEstanciaId = null;
    state.panelDraft = null;
    state.panelInitialSnapshot = '';
    state.panelError = '';
  }

  function hasUnsavedChanges() {
    if (state.activeView !== 'manejo-potreros') return false;
    if (!state.activePanel || !state.panelDraft) return false;
    return buildPanelSnapshot() !== state.panelInitialSnapshot;
  }

  function discardUnsavedChanges() {
    closePanelInternal();
  }

  function openNewPotreroPanel() {
    state.activeTab = 'potreros';
    state.activePanel = 'potrero';
    state.editingPotreroId = null;
    state.exitingEstanciaId = null;
    state.panelDraft = {
      nombre: '',
      hectareas: '',
      pasto: '',
      en_mantenimiento: false,
      notas: ''
    };
    state.panelInitialSnapshot = buildPanelSnapshot();
    state.panelError = '';
    state.error = '';
    state.notice = '';
  }

  function openEditPotreroPanel(potreroId) {
    const target = state.potreros.find((p) => p && p.id === potreroId && p.deleted !== true);
    if (!target) return;
    state.activeTab = 'potreros';
    state.activePanel = 'potrero';
    state.editingPotreroId = target.id;
    state.exitingEstanciaId = null;
    state.panelDraft = {
      nombre: String(target.nombre || ''),
      hectareas: formatHectareasExact(target.hectareas),
      pasto: String(target.pasto || ''),
      en_mantenimiento: target.en_mantenimiento === true,
      notas: String(target.notas || '')
    };
    state.panelInitialSnapshot = buildPanelSnapshot();
    state.panelError = '';
    state.error = '';
    state.notice = '';
  }

  function openMovePanel(defaultPotreroId) {
    const lotes = getAvailableLotes();
    const firstDest = defaultPotreroId && state.potreros.some((p) => p.id === defaultPotreroId)
      ? defaultPotreroId
      : '';
    state.activeTab = 'potreros';
    state.activePanel = 'move';
    state.editingPotreroId = null;
    state.exitingEstanciaId = null;
    state.panelDraft = {
      lote: lotes[0] || '',
      potrero_destino_id: firstDest,
      fecha: getTodayLocalISO(),
      notas: ''
    };
    state.panelInitialSnapshot = buildPanelSnapshot();
    state.panelError = '';
    state.error = '';
    state.notice = '';
  }

  function openExitPanel(estanciaId) {
    const stay = state.estancias.find((e) => e && e.id === estanciaId && e.deleted !== true && isStayOpen(e));
    if (!stay) return;
    state.activeTab = POTREROS_TABS.some((t) => t.id === state.activeTab) ? state.activeTab : 'potreros';
    state.activePanel = 'exit';
    state.editingPotreroId = null;
    state.exitingEstanciaId = stay.id;
    state.panelDraft = {
      fecha_salida: getTodayLocalISO(),
      notas: ''
    };
    state.panelInitialSnapshot = buildPanelSnapshot();
    state.panelError = '';
    state.error = '';
    state.notice = '';
  }

  function syncDraftFromPanelForm(formEl) {
    if (!formEl || !state.activePanel || !state.panelDraft) return;
    if (state.activePanel === 'potrero') {
      const nombreEl = formEl.querySelector('#pot-form-nombre');
      const haEl = formEl.querySelector('#pot-form-hectareas');
      const pastoEl = formEl.querySelector('#pot-form-pasto');
      const mantEl = formEl.querySelector('#pot-form-mant');
      const notasEl = formEl.querySelector('#pot-form-notas');
      state.panelDraft.nombre = nombreEl ? nombreEl.value : state.panelDraft.nombre;
      state.panelDraft.hectareas = haEl ? haEl.value : state.panelDraft.hectareas;
      state.panelDraft.pasto = pastoEl ? pastoEl.value : state.panelDraft.pasto;
      state.panelDraft.en_mantenimiento = mantEl ? Boolean(mantEl.checked) : state.panelDraft.en_mantenimiento;
      state.panelDraft.notas = notasEl ? notasEl.value : state.panelDraft.notas;
    } else if (state.activePanel === 'move') {
      const loteEl = formEl.querySelector('#pot-move-lote');
      const destEl = formEl.querySelector('#pot-move-destino');
      const fechaEl = formEl.querySelector('#pot-move-fecha');
      const notasEl = formEl.querySelector('#pot-move-notas');
      state.panelDraft.lote = loteEl ? loteEl.value : state.panelDraft.lote;
      state.panelDraft.potrero_destino_id = destEl ? destEl.value : state.panelDraft.potrero_destino_id;
      state.panelDraft.fecha = fechaEl ? fechaEl.value : state.panelDraft.fecha;
      state.panelDraft.notas = notasEl ? notasEl.value : state.panelDraft.notas;
    } else if (state.activePanel === 'exit') {
      const fechaEl = formEl.querySelector('#pot-exit-fecha');
      const notasEl = formEl.querySelector('#pot-exit-notas');
      state.panelDraft.fecha_salida = fechaEl ? fechaEl.value : state.panelDraft.fecha_salida;
      state.panelDraft.notas = notasEl ? notasEl.value : state.panelDraft.notas;
    }
  }

  /* ========================================================================
     Operaciones Persistentes (con Liberación de Flags Antes del Re-render)
     ======================================================================== */

  function canRerenderCurrent(reqSession) {
    return state.activeView === 'manejo-potreros' && state.viewSession === reqSession;
  }

  async function executeSavePotrero(draft, editingId) {
    if (state.isSaving) {
      return { ok: false, skipped: true, error: 'Guardado en curso.' };
    }
    const reqSession = state.viewSession;
    const validation = validatePotreroDraft(draft, state.potreros, editingId);
    if (!validation.ok) {
      if (state.viewSession === reqSession) {
        state.panelError = validation.error;
        if (canRerenderCurrent(reqSession)) {
          host.rerenderCurrentView(false);
        }
      }
      return { ok: false, error: validation.error, record: null };
    }

    const existing = editingId
      ? (state.potreros.find((p) => p && p.id === editingId && p.deleted !== true) || null)
      : null;
    if (editingId && !existing) {
      const msg = 'El potrero que intenta editar ya no está disponible.';
      if (state.viewSession === reqSession) {
        state.panelError = msg;
        if (canRerenderCurrent(reqSession)) {
          host.rerenderCurrentView(false);
        }
      }
      return { ok: false, error: msg, record: null };
    }

    const rec = buildPotreroPersistenceRecord(validation.normalized, existing);
    state.isSaving = true;
    state.panelError = '';
    state.error = '';

    try {
      const saved = await DB.put('potreros', rec);
      upsertRecordsInMemory(saved);
      const noticeText = existing
        ? `Potrero "${saved.nombre}" actualizado.`
        : `Potrero "${saved.nombre}" registrado.`;
      if (state.viewSession === reqSession) {
        closePanelInternal();
        state.notice = noticeText;
      }
      await host.refreshStats();
      host.showToast(noticeText);
      state.isSaving = false;
      if (canRerenderCurrent(reqSession)) {
        host.rerenderCurrentView(false);
      }
      return { ok: true, error: '', record: saved };
    } catch (err) {
      host.reportError(err, 'Error guardando potrero');
      const errMsg = (err && err.message) ? err.message : 'No se pudo guardar el potrero.';
      state.isSaving = false;
      if (state.viewSession === reqSession) {
        state.panelError = errMsg;
        if (canRerenderCurrent(reqSession)) {
          host.rerenderCurrentView(false);
        }
      }
      return { ok: false, error: errMsg, record: null };
    } finally {
      state.isSaving = false;
    }
  }

  async function executeToggleMaintenance(potreroId) {
    if (state.isSaving) {
      return { ok: false, skipped: true, error: 'Operación en curso.' };
    }
    const reqSession = state.viewSession;
    const target = state.potreros.find((p) => p && p.id === potreroId && p.deleted !== true);
    if (!target) {
      return { ok: false, error: 'Potrero no encontrado.', record: null };
    }

    const nextMant = !(target.en_mantenimiento === true);
    const rec = {
      id: target.id,
      tipo: 'potrero',
      nombre: String(target.nombre || '').trim(),
      hectareas: parseHectareas(target.hectareas),
      pasto: String(target.pasto || '').trim(),
      en_mantenimiento: nextMant,
      notas: String(target.notas || '').trim(),
      deleted: false
    };
    if (target.created_at) {
      rec.created_at = target.created_at;
    }

    state.isSaving = true;
    state.error = '';

    try {
      const saved = await DB.put('potreros', rec);
      upsertRecordsInMemory(saved);
      const msg = nextMant
        ? `"${saved.nombre}" marcado en mantenimiento.`
        : `"${saved.nombre}" fuera de mantenimiento.`;
      if (state.viewSession === reqSession) {
        state.notice = msg;
      }
      await host.refreshStats();
      host.showToast(msg);
      state.isSaving = false;
      if (canRerenderCurrent(reqSession)) {
        host.rerenderCurrentView(false);
      }
      return { ok: true, error: '', record: saved };
    } catch (err) {
      host.reportError(err, 'Error actualizando mantenimiento de potrero');
      const errMsg = (err && err.message) ? err.message : 'No se pudo actualizar el mantenimiento.';
      state.isSaving = false;
      if (state.viewSession === reqSession) {
        state.error = errMsg;
        if (canRerenderCurrent(reqSession)) {
          host.rerenderCurrentView(false);
        }
      }
      return { ok: false, error: errMsg, record: null };
    } finally {
      state.isSaving = false;
    }
  }

  async function executeMoveLote(draft, options) {
    if (state.isSaving) {
      return { ok: false, skipped: true, error: 'Movimiento en curso.' };
    }
    const opts = options && typeof options === 'object' ? options : {};
    const reqSession = state.viewSession;
    const plan = planMoveLote({
      lote: draft ? draft.lote : '',
      potreroDestinoId: draft ? draft.potrero_destino_id : '',
      fecha: draft ? draft.fecha : '',
      notas: draft ? draft.notas : '',
      records: getCombinedActiveRecords(),
      todayISO: opts.todayISO || getTodayLocalISO()
    });

    if (!plan.ok) {
      if (state.viewSession === reqSession) {
        state.panelError = plan.error;
        if (canRerenderCurrent(reqSession)) {
          host.rerenderCurrentView(false);
        }
      }
      return { ok: false, error: plan.error, warnings: [], requiresConfirm: false, saved: [] };
    }

    if (plan.requiresConfirm && !opts.confirmed) {
      return {
        ok: false,
        error: '',
        warnings: plan.warnings,
        requiresConfirm: true,
        potreroDestino: plan.potreroDestino,
        saved: []
      };
    }

    state.isSaving = true;
    state.panelError = '';
    state.error = '';

    try {
      const saved = await DB.putMany('potreros', plan.recordsToPut);
      upsertRecordsInMemory(saved);
      const msg = plan.closedCount > 0
        ? `Lote "${String(draft.lote || '').trim()}" movido a "${plan.potreroDestino.nombre}".`
        : `Lote "${String(draft.lote || '').trim()}" asignado a "${plan.potreroDestino.nombre}".`;
      if (state.viewSession === reqSession) {
        closePanelInternal();
        state.notice = msg;
      }
      await host.refreshStats();
      host.showToast(msg);
      state.isSaving = false;
      if (canRerenderCurrent(reqSession)) {
        host.rerenderCurrentView(false);
      }
      return { ok: true, error: '', warnings: plan.warnings, requiresConfirm: false, saved };
    } catch (err) {
      host.reportError(err, 'Error moviendo lote de potrero');
      const errMsg = (err && err.message) ? err.message : 'No se pudo registrar el movimiento del lote.';
      state.isSaving = false;
      if (state.viewSession === reqSession) {
        state.panelError = errMsg;
        if (canRerenderCurrent(reqSession)) {
          host.rerenderCurrentView(false);
        }
      }
      return { ok: false, error: errMsg, warnings: plan.warnings, requiresConfirm: false, saved: [] };
    } finally {
      state.isSaving = false;
    }
  }

  async function executeCloseEstancia(estanciaId, draft, options) {
    if (state.isSaving) {
      return { ok: false, skipped: true, error: 'Operación en curso.' };
    }
    const opts = options && typeof options === 'object' ? options : {};
    const reqSession = state.viewSession;
    const stay = state.estancias.find((e) => e && e.id === estanciaId && e.deleted !== true && isStayOpen(e));
    const plan = planCloseEstancia({
      estancia: stay,
      fechaSalida: draft ? draft.fecha_salida : '',
      notasSalida: draft ? draft.notas : '',
      todayISO: opts.todayISO || getTodayLocalISO()
    });

    if (!plan.ok) {
      if (state.viewSession === reqSession) {
        state.panelError = plan.error;
        if (canRerenderCurrent(reqSession)) {
          host.rerenderCurrentView(false);
        }
      }
      return { ok: false, error: plan.error, record: null };
    }

    state.isSaving = true;
    state.panelError = '';
    state.error = '';

    try {
      const saved = await DB.put('potreros', plan.record);
      upsertRecordsInMemory(saved);
      const potInfo = getPotreroDisplayInfo(saved.potrero_id);
      const msg = `Salida registrada: "${saved.lote}" salió de "${potInfo.nombre}".`;
      if (state.viewSession === reqSession) {
        closePanelInternal();
        state.notice = msg;
      }
      await host.refreshStats();
      host.showToast(msg);
      state.isSaving = false;
      if (canRerenderCurrent(reqSession)) {
        host.rerenderCurrentView(false);
      }
      return { ok: true, error: '', record: saved };
    } catch (err) {
      host.reportError(err, 'Error cerrando estancia de potrero');
      const errMsg = (err && err.message) ? err.message : 'No se pudo sacar el lote del potrero.';
      state.isSaving = false;
      if (state.viewSession === reqSession) {
        state.panelError = errMsg;
        if (canRerenderCurrent(reqSession)) {
          host.rerenderCurrentView(false);
        }
      }
      return { ok: false, error: errMsg, record: null };
    } finally {
      state.isSaving = false;
    }
  }

  async function executeDeletePotrero(potreroId) {
    if (state.isDeleting) {
      return { ok: false, skipped: true, error: 'Eliminación en curso.' };
    }
    const reqSession = state.viewSession;
    const guard = canDeletePotrero(potreroId, getCombinedActiveRecords());
    if (!guard.allowed) {
      if (state.viewSession === reqSession) {
        state.error = guard.error;
        state.notice = '';
        if (canRerenderCurrent(reqSession)) {
          host.rerenderCurrentView(false);
        }
      }
      host.showToast(guard.error);
      return { ok: false, error: guard.error, deleted: null };
    }

    const target = state.potreros.find((p) => p && p.id === potreroId && p.deleted !== true);
    if (!target) {
      return { ok: false, error: 'Potrero no encontrado.', deleted: null };
    }

    state.isDeleting = true;
    state.error = '';

    try {
      const deleted = await DB.softDelete('potreros', target.id);
      if (deleted) {
        upsertRecordsInMemory(deleted);
      } else {
        await reloadFromDB();
      }
      if (state.viewSession === reqSession) {
        syncValidHistorialFilters();
        if (state.activePanel === 'potrero' && state.editingPotreroId === target.id) {
          closePanelInternal();
        }
        if (state.activePanel === 'move' && state.panelDraft && state.panelDraft.potrero_destino_id === target.id) {
          state.panelDraft.potrero_destino_id = '';
        }
        state.notice = `Potrero "${target.nombre}" eliminado.`;
      }
      await host.refreshStats();
      host.showToast(`Potrero "${target.nombre}" eliminado.`);
      state.isDeleting = false;
      if (canRerenderCurrent(reqSession)) {
        host.rerenderCurrentView(false);
      }
      return { ok: true, error: '', deleted };
    } catch (err) {
      host.reportError(err, 'Error eliminando potrero');
      const errMsg = (err && err.message) ? err.message : 'No se pudo eliminar el potrero.';
      state.isDeleting = false;
      if (state.viewSession === reqSession) {
        state.error = errMsg;
        if (canRerenderCurrent(reqSession)) {
          host.rerenderCurrentView(false);
        }
      }
      return { ok: false, error: errMsg, deleted: null };
    } finally {
      state.isDeleting = false;
    }
  }

  async function executeDeleteEstancia(estanciaId) {
    if (state.isDeleting) {
      return { ok: false, skipped: true, error: 'Eliminación en curso.' };
    }
    const reqSession = state.viewSession;
    const target = state.estancias.find((e) => e && e.id === estanciaId && e.deleted !== true);
    if (!target) {
      return { ok: false, error: 'Movimiento no encontrado.', deleted: null };
    }

    state.isDeleting = true;
    state.error = '';

    try {
      const deleted = await DB.softDelete('potreros', target.id);
      if (deleted) {
        upsertRecordsInMemory(deleted);
      } else {
        await reloadFromDB();
      }
      if (state.viewSession === reqSession) {
        syncValidHistorialFilters();
        if (state.activePanel === 'exit' && state.exitingEstanciaId === target.id) {
          closePanelInternal();
        }
        state.notice = 'Registro de estancia eliminado del historial.';
      }
      await host.refreshStats();
      host.showToast('Estancia eliminada.');
      state.isDeleting = false;
      if (canRerenderCurrent(reqSession)) {
        host.rerenderCurrentView(false);
      }
      return { ok: true, error: '', deleted };
    } catch (err) {
      host.reportError(err, 'Error eliminando estancia');
      const errMsg = (err && err.message) ? err.message : 'No se pudo eliminar el registro.';
      state.isDeleting = false;
      if (state.viewSession === reqSession) {
        state.error = errMsg;
        if (canRerenderCurrent(reqSession)) {
          host.rerenderCurrentView(false);
        }
      }
      return { ok: false, error: errMsg, deleted: null };
    } finally {
      state.isDeleting = false;
    }
  }

  /* ========================================================================
     Renderizado de la Interfaz (2 Sub-pestañas sin mutar URL)
     ======================================================================== */

  function getStatusPillClass(estado) {
    if (estado === 'Ocupado') return 'repro-pill repro-pill--info';
    if (estado === 'En descanso') return 'repro-pill repro-pill--ok';
    if (estado === 'Mantenimiento') return 'repro-pill repro-pill--warn';
    return 'repro-pill repro-pill--muted';
  }

  function getCardStatusClass(derived) {
    if (derived.estado === 'Ocupado') return 'potreros-card--ocupado';
    if (derived.estado === 'En descanso') return 'potreros-card--descanso';
    if (derived.estado === 'Mantenimiento') return 'potreros-card--mantenimiento';
    return 'potreros-card--disponible';
  }

  function buildMoveLotInfoHTML(loteName, derived) {
    const clean = String(loteName || '').trim();
    if (!isValidLoteName(clean)) {
      return '<p class="potreros-info-box__text">Seleccione un lote para ver su ubicación actual.</p>';
    }
    const key = normalizeText(clean);
    const activeCount = derived.activeCountByLoteKey.get(key) || 0;
    const openStays = derived.openEstanciasByLoteKey.get(key) || [];
    let locationText = 'Sin potrero asignado';
    if (openStays.length > 0) {
      const potNames = [];
      const seen = new Set();
      for (let i = 0; i < openStays.length; i += 1) {
        const info = getPotreroDisplayInfo(openStays[i].potrero_id);
        const pk = normalizeText(info.nombre);
        if (seen.has(pk)) continue;
        seen.add(pk);
        potNames.push(info.nombre);
      }
      locationText = potNames.join(', ');
    }
    return `
      <p class="potreros-info-box__text">
        <strong>${esc(clean)}</strong> · ${esc(formatCabezas(activeCount))}
      </p>
      <p class="potreros-info-box__sub">
        Ubicación actual: <strong>${esc(locationText)}</strong>
      </p>
    `;
  }

  function buildMoveWarningHTML(draft, todayISO) {
    if (!draft || !draft.potrero_destino_id || !draft.lote) return '';
    const plan = planMoveLote({
      lote: draft.lote,
      potreroDestinoId: draft.potrero_destino_id,
      fecha: draft.fecha || todayISO,
      notas: draft.notas || '',
      records: getCombinedActiveRecords(),
      todayISO
    });

    if (!plan.ok) {
      return `<div class="status-banner status-banner--error" role="alert" style="margin:8px 0 0;">${esc(plan.error)}</div>`;
    }
    if (plan.warnings.length > 0) {
      return `
        <div class="potreros-warn-box" role="status">
          ${plan.warnings.map((w) => `<p class="potreros-warn-box__line">${esc(w.message)}</p>`).join('')}
          <p class="potreros-warn-box__hint">Al guardar se pedirá confirmación para continuar.</p>
        </div>
      `;
    }
    return '';
  }

  function renderMovePanelHTML(derived, todayISO) {
    const draft = state.panelDraft || {
      lote: '',
      potrero_destino_id: '',
      fecha: todayISO,
      notas: ''
    };
    const lotes = getAvailableLotes();
    const activePotreros = derived.items.slice().sort((a, b) => compareNombreES(a.nombre, b.nombre));

    if (lotes.length === 0) {
      return `
        <section class="field-card potreros-panel-card no-print" aria-label="Mover lote">
          <div class="potreros-panel-card__head">
            <h2 class="field-card__title">Mover lote</h2>
            <button type="button" class="btn btn--secondary btn--sm" data-action="close-panel">Cerrar</button>
          </div>
          <p class="form-hint" style="margin:8px 0 0;">Aún no hay lotes registrados. Cree un lote o asigne animales a un lote en Hato antes de moverlo.</p>
        </section>
      `;
    }

    if (activePotreros.length === 0) {
      return `
        <section class="field-card potreros-panel-card no-print" aria-label="Mover lote">
          <div class="potreros-panel-card__head">
            <h2 class="field-card__title">Mover lote</h2>
            <button type="button" class="btn btn--secondary btn--sm" data-action="close-panel">Cerrar</button>
          </div>
          <p class="form-hint" style="margin:8px 0 0;">Primero registre al menos un potrero para poder asignar o mover lotes.</p>
        </section>
      `;
    }

    const loteKey = normalizeText(draft.lote);
    const loteOptions = lotes.map((l) => (
      `<option value="${esc(l)}"${loteKey && normalizeText(l) === loteKey ? ' selected' : ''}>${esc(l)}</option>`
    )).join('');

    const destOptions = [
      `<option value=""${!draft.potrero_destino_id ? ' selected' : ''}>Seleccione un potrero…</option>`,
      ...activePotreros.map((item) => {
        const flags = [];
        if (item.estanciasAbiertas.length > 0) {
          flags.push(`Ocupado: ${item.estanciasAbiertas.map((e) => e.lote).join(', ')}`);
        } else if (item.enMantenimiento) {
          flags.push('Mantenimiento');
        } else if (item.estado === 'En descanso') {
          flags.push(`Descanso ${formatDiasOcupacion(item.diasDescanso)}`);
        } else {
          flags.push('Disponible');
        }
        if (item.estanciasAbiertas.length > 0 && item.enMantenimiento) {
          flags.push('Mantenimiento');
        }
        return `<option value="${esc(item.id)}"${draft.potrero_destino_id === item.id ? ' selected' : ''}>${esc(item.nombre)} (${esc(flags.join(' · '))})</option>`;
      })
    ].join('');

    return `
      <section class="field-card potreros-panel-card no-print" aria-label="Mover lote">
        <div class="potreros-panel-card__head">
          <h2 class="field-card__title">Mover lote</h2>
          <button type="button" class="btn btn--secondary btn--sm" data-action="close-panel"${state.isSaving ? ' disabled' : ''}>Cancelar</button>
        </div>

        ${state.panelError ? `<div class="status-banner status-banner--error" role="alert" style="margin:0 0 10px;">${esc(state.panelError)}</div>` : ''}

        <form id="potreros-move-form" class="potreros-form" novalidate>
          <div class="form-field">
            <label class="form-label" for="pot-move-lote">Lote</label>
            <select id="pot-move-lote" class="form-input form-select">${loteOptions}</select>
          </div>

          <div id="pot-move-lote-info" class="potreros-info-box">
            ${buildMoveLotInfoHTML(draft.lote, derived)}
          </div>

          <div class="form-grid form-grid--two">
            <div class="form-field">
              <label class="form-label" for="pot-move-destino">Potrero destino</label>
              <select id="pot-move-destino" class="form-input form-select">${destOptions}</select>
            </div>
            <div class="form-field">
              <label class="form-label" for="pot-move-fecha">Fecha del movimiento</label>
              <input id="pot-move-fecha" type="date" class="form-input" value="${esc(draft.fecha || todayISO)}" max="${esc(todayISO)}" required>
            </div>
          </div>

          <div id="pot-move-warning-slot">
            ${buildMoveWarningHTML(draft, todayISO)}
          </div>

          <div class="form-field">
            <label class="form-label" for="pot-move-notas">Notas (opcional)</label>
            <textarea id="pot-move-notas" class="form-input form-textarea" rows="2" placeholder="Observaciones del corral o rotación…">${esc(draft.notas || '')}</textarea>
          </div>

          <div class="btn-row">
            <button type="submit" id="btn-pot-move-submit" class="btn btn--primary"${state.isSaving ? ' disabled' : ''}>
              ${state.isSaving ? 'Guardando…' : 'Confirmar movimiento'}
            </button>
            <button type="button" class="btn btn--secondary" data-action="close-panel"${state.isSaving ? ' disabled' : ''}>Cancelar</button>
          </div>
        </form>
      </section>
    `;
  }

  function renderPotreroFormPanelHTML() {
    const draft = state.panelDraft || {
      nombre: '',
      hectareas: '',
      pasto: '',
      en_mantenimiento: false,
      notas: ''
    };
    const isEdit = Boolean(state.editingPotreroId);

    return `
      <section class="field-card potreros-panel-card no-print" aria-label="${isEdit ? 'Editar potrero' : 'Nuevo potrero'}">
        <div class="potreros-panel-card__head">
          <h2 class="field-card__title">${isEdit ? 'Editar potrero' : 'Nuevo potrero'}</h2>
          <button type="button" class="btn btn--secondary btn--sm" data-action="close-panel"${state.isSaving ? ' disabled' : ''}>Cancelar</button>
        </div>

        ${state.panelError ? `<div class="status-banner status-banner--error" role="alert" style="margin:0 0 10px;">${esc(state.panelError)}</div>` : ''}

        <form id="potreros-potrero-form" class="potreros-form" novalidate>
          <div class="form-field">
            <label class="form-label" for="pot-form-nombre">Nombre del potrero</label>
            <input id="pot-form-nombre" type="text" class="form-input" value="${esc(draft.nombre || '')}" placeholder="Ej. Potrero La Palma" maxlength="100" required>
          </div>

          <div class="form-grid form-grid--two">
            <div class="form-field">
              <label class="form-label" for="pot-form-hectareas">Hectáreas (opcional)</label>
              <input id="pot-form-hectareas" type="text" inputmode="decimal" class="form-input" value="${esc(draft.hectareas || '')}" placeholder="Ej. 12,5">
              <span class="form-hint">Máximo 2 decimales. Sin separador de miles.</span>
            </div>
            <div class="form-field">
              <label class="form-label" for="pot-form-pasto">Tipo de pasto (opcional)</label>
              <input id="pot-form-pasto" type="text" class="form-input" value="${esc(draft.pasto || '')}" placeholder="Ej. Brachiaria, Llanero" maxlength="80">
            </div>
          </div>

          <label class="potreros-checkbox-row" for="pot-form-mant">
            <input id="pot-form-mant" type="checkbox"${draft.en_mantenimiento === true ? ' checked' : ''}>
            <span>Marcar en mantenimiento (cerca, maleza, riego o arreglo)</span>
          </label>

          <div class="form-field">
            <label class="form-label" for="pot-form-notas">Notas (opcional)</label>
            <textarea id="pot-form-notas" class="form-input form-textarea" rows="2" placeholder="Bebedero, sombra, estado del cercado…">${esc(draft.notas || '')}</textarea>
          </div>

          <div class="btn-row">
            <button type="submit" id="btn-pot-form-submit" class="btn btn--primary"${state.isSaving ? ' disabled' : ''}>
              ${state.isSaving ? 'Guardando…' : (isEdit ? 'Guardar cambios' : 'Crear potrero')}
            </button>
            <button type="button" class="btn btn--secondary" data-action="close-panel"${state.isSaving ? ' disabled' : ''}>Cancelar</button>
          </div>
        </form>
      </section>
    `;
  }

  function renderExitPanelHTML(todayISO) {
    const stay = state.estancias.find((e) => e && e.id === state.exitingEstanciaId && e.deleted !== true && isStayOpen(e));
    if (!stay) return '';
    const potInfo = getPotreroDisplayInfo(stay.potrero_id);
    const draft = state.panelDraft || { fecha_salida: todayISO, notas: '' };

    return `
      <section class="field-card potreros-panel-card no-print" aria-label="Sacar lote del potrero">
        <div class="potreros-panel-card__head">
          <h2 class="field-card__title">Sacar lote</h2>
          <button type="button" class="btn btn--secondary btn--sm" data-action="close-panel"${state.isSaving ? ' disabled' : ''}>Cancelar</button>
        </div>

        <div class="potreros-info-box">
          <p class="potreros-info-box__text">
            <strong>${esc(stay.lote)}</strong> en <strong>${esc(potInfo.nombre)}${potInfo.deleted ? ' (eliminado)' : ''}</strong>
          </p>
          <p class="potreros-info-box__sub">
            Entrada: ${esc(formatDateDisplay(stay.fecha_entrada))}
          </p>
        </div>

        ${state.panelError ? `<div class="status-banner status-banner--error" role="alert" style="margin:0 0 10px;">${esc(state.panelError)}</div>` : ''}

        <form id="potreros-exit-form" class="potreros-form" novalidate>
          <div class="form-field">
            <label class="form-label" for="pot-exit-fecha">Fecha de salida</label>
            <input
              id="pot-exit-fecha"
              type="date"
              class="form-input"
              value="${esc(draft.fecha_salida || todayISO)}"
              min="${esc(stay.fecha_entrada || '')}"
              max="${esc(todayISO)}"
              required
            >
          </div>

          <div class="form-field">
            <label class="form-label" for="pot-exit-notas">Nota de salida (opcional)</label>
            <textarea id="pot-exit-notas" class="form-input form-textarea" rows="2" placeholder="Motivo o estado del pasto al salir…">${esc(draft.notas || '')}</textarea>
          </div>

          <div class="btn-row">
            <button type="submit" id="btn-pot-exit-submit" class="btn btn--primary"${state.isSaving ? ' disabled' : ''}>
              ${state.isSaving ? 'Guardando…' : 'Registrar salida'}
            </button>
            <button type="button" class="btn btn--secondary" data-action="close-panel"${state.isSaving ? ' disabled' : ''}>Cancelar</button>
          </div>
        </form>
      </section>
    `;
  }

  function filterDerivedItems(items) {
    const statusFilter = STATUS_FILTERS.includes(state.statusFilter) ? state.statusFilter : 'Todos';
    const q = normalizeText(state.searchQuery);

    return (items || []).filter((item) => {
      if (statusFilter === 'Mantenimiento') {
        if (!item.enMantenimiento) return false;
      } else if (statusFilter !== 'Todos') {
        if (item.estado !== statusFilter) return false;
      }

      if (q) {
        const hayNombre = normalizeText(item.nombre).indexOf(q) >= 0;
        const hayPasto = normalizeText(item.pasto).indexOf(q) >= 0;
        const hayLote = item.estanciasAbiertas.some((st) => normalizeText(st.lote).indexOf(q) >= 0);
        if (!hayNombre && !hayPasto && !hayLote) return false;
      }
      return true;
    });
  }

  function renderPotrerosListHTML(derived) {
    if (derived.items.length === 0) {
      return `
        <div class="field-card empty-state">
          <h2 class="empty-state__title">Sin potreros registrados</h2>
          <p class="empty-state__desc">Cree el primer potrero para llevar el control de ocupación y descanso de sus pasturas.</p>
          <div class="btn-row" style="justify-content:center;">
            <button type="button" class="btn btn--primary btn--sm no-print" data-action="open-new-potrero">+ Nuevo potrero</button>
          </div>
        </div>
      `;
    }

    const filtered = filterDerivedItems(derived.items);
    if (filtered.length === 0) {
      return `
        <div class="field-card empty-state">
          <h2 class="empty-state__title">Sin coincidencias</h2>
          <p class="empty-state__desc">No hay potreros que coincidan con el filtro actual.</p>
          <div class="btn-row" style="justify-content:center;">
            <button type="button" class="btn btn--secondary btn--sm no-print" data-action="clear-potrero-filters">Ver todos</button>
          </div>
        </div>
      `;
    }

    return filtered.map((item) => {
      const metaParts = [];
      if (item.pasto) metaParts.push(item.pasto);
      if (item.hectareas !== null) metaParts.push(formatHectareas(item.hectareas));

      let statusBodyHTML = '';
      if (item.estado === 'Ocupado') {
        statusBodyHTML = `
          <div class="potreros-stays-list">
            ${item.estanciasAbiertas.map((st) => `
              <div class="potreros-stay-row">
                <div class="potreros-stay-row__body">
                  <div class="potreros-stay-row__title">
                    <strong>${esc(st.lote)}</strong>
                    <span class="potreros-stay-row__count">${esc(formatCabezas(st.animalesActivos))}</span>
                  </div>
                  <div class="potreros-stay-row__meta">
                    <span>Ocupación: <strong>${esc(formatDiasOcupacion(st.diasOcupacion))}</strong></span>
                    ·
                    <span>Entrada: ${esc(formatDateDisplay(st.fecha_entrada))}</span>
                  </div>
                  ${st.notas ? `<p class="potreros-stay-row__notes">${esc(st.notas)}</p>` : ''}
                </div>
                <button
                  type="button"
                  class="btn btn--earth btn--sm no-print"
                  data-action="open-exit"
                  data-estancia-id="${esc(st.id)}"
                  ${state.isSaving || state.isDeleting ? ' disabled' : ''}
                >Sacar lote</button>
              </div>
            `).join('')}
          </div>
        `;
      } else if (item.estado === 'En descanso') {
        statusBodyHTML = `
          <p class="potreros-card__state-line">
            Descanso: <strong>${esc(formatDiasOcupacion(item.diasDescanso))}</strong>
            · Última salida: ${esc(formatDateDisplay(item.ultimaFechaSalida))}
          </p>
        `;
      } else if (item.estado === 'Mantenimiento') {
        const lastOut = item.ultimaFechaSalida
          ? ` · Última salida: ${esc(formatDateDisplay(item.ultimaFechaSalida))}`
          : '';
        statusBodyHTML = `
          <p class="potreros-card__state-line">
            En mantenimiento (sin lotes adentro)${lastOut}
          </p>
        `;
      } else {
        statusBodyHTML = '<p class="potreros-card__state-line">Sin historial de ocupación.</p>';
      }

      const showExtraMantBadge = item.estado === 'Ocupado' && item.enMantenimiento;

      return `
        <article class="field-card potreros-card ${getCardStatusClass(item)}">
          <div class="potreros-card__head">
            <div class="potreros-card__heading">
              <h2 class="potreros-card__name">${esc(item.nombre)}</h2>
              ${metaParts.length > 0 ? `<p class="potreros-card__meta">${esc(metaParts.join(' · '))}</p>` : ''}
            </div>
            <div class="potreros-card__badges">
              <span class="${getStatusPillClass(item.estado)}">${esc(item.estado)}</span>
              ${showExtraMantBadge ? '<span class="repro-pill repro-pill--warn">Mantenimiento</span>' : ''}
            </div>
          </div>

          ${statusBodyHTML}

          ${item.notas ? `<p class="potreros-card__notes">${esc(item.notas)}</p>` : ''}

          <div class="potreros-card__actions no-print">
            <button
              type="button"
              class="btn btn--secondary btn--sm"
              data-action="edit-potrero"
              data-potrero-id="${esc(item.id)}"
              ${state.isSaving || state.isDeleting ? ' disabled' : ''}
            >Editar</button>
            <button
              type="button"
              class="btn btn--secondary btn--sm"
              data-action="toggle-mant"
              data-potrero-id="${esc(item.id)}"
              ${state.isSaving || state.isDeleting ? ' disabled' : ''}
            >${item.enMantenimiento ? 'Quitar mant.' : 'Mantenimiento'}</button>
            <button
              type="button"
              class="btn btn--danger-outline btn--sm"
              data-action="delete-potrero"
              data-potrero-id="${esc(item.id)}"
              ${state.isSaving || state.isDeleting ? ' disabled' : ''}
            >Eliminar</button>
          </div>
        </article>
      `;
    }).join('');
  }

  function renderPotrerosTabHTML(derived, todayISO) {
    const s = derived.summary;
    let mantCountTotal = 0;
    for (let i = 0; i < derived.items.length; i += 1) {
      if (derived.items[i].enMantenimiento) mantCountTotal += 1;
    }

    const activeFilter = state.statusFilter || 'Todos';
    const tile = (filterKey, num, label, modClass) => {
      const isSelected = activeFilter === filterKey;
      return `
        <button
          type="button"
          class="potreros-summary-tile ${modClass}${isSelected ? ' is-selected' : ''}"
          data-status-filter="${esc(filterKey)}"
          aria-pressed="${isSelected ? 'true' : 'false'}"
        >
          <span class="potreros-summary-tile__num">${num}</span>
          <span class="potreros-summary-tile__label">${esc(label)}</span>
        </button>
      `;
    };

    let panelHTML = '';
    if (state.activePanel === 'move') {
      panelHTML = renderMovePanelHTML(derived, todayISO);
    } else if (state.activePanel === 'potrero') {
      panelHTML = renderPotreroFormPanelHTML();
    } else if (state.activePanel === 'exit') {
      panelHTML = renderExitPanelHTML(todayISO);
    }

    const hasFilters = activeFilter !== 'Todos' || String(state.searchQuery || '').trim() !== '';

    return `
      <section class="field-card potreros-summary-card" aria-label="Resumen de potreros">
        <div class="potreros-summary-grid">
          ${tile('Ocupado', s.ocupados, s.ocupados === 1 ? 'Ocupado' : 'Ocupados', 'potreros-summary-tile--ocupado')}
          ${tile('En descanso', s.enDescanso, 'En descanso', 'potreros-summary-tile--descanso')}
          ${tile('Disponible', s.disponibles, s.disponibles === 1 ? 'Disponible' : 'Disponibles', 'potreros-summary-tile--disponible')}
          ${tile('Mantenimiento', mantCountTotal, 'Mantenimiento', 'potreros-summary-tile--mant')}
        </div>
      </section>

      <div class="potreros-actions-bar no-print">
        <button type="button" class="btn btn--primary" data-action="open-move-panel"${state.isSaving || state.isDeleting ? ' disabled' : ''}>Mover lote</button>
        <button type="button" class="btn btn--secondary" data-action="open-new-potrero"${state.isSaving || state.isDeleting ? ' disabled' : ''}>+ Nuevo potrero</button>
      </div>

      ${panelHTML}

      ${derived.items.length > 0 ? `
        <div class="potreros-search-row no-print">
          <input
            id="potreros-search-input"
            type="search"
            class="form-input"
            value="${esc(state.searchQuery || '')}"
            placeholder="Buscar potrero, pasto o lote…"
            aria-label="Buscar potrero, pasto o lote"
          >
          ${hasFilters ? '<button type="button" class="btn btn--secondary btn--sm" data-action="clear-potrero-filters">Limpiar</button>' : ''}
        </div>
      ` : ''}

      <div id="potreros-cards-list" class="potreros-list">
        ${renderPotrerosListHTML(derived)}
      </div>
    `;
  }

  function compareEstanciaDesc(a, b) {
    const fa = String(a && a.fecha_entrada ? a.fecha_entrada : '');
    const fb = String(b && b.fecha_entrada ? b.fecha_entrada : '');
    if (fa !== fb) return fa > fb ? -1 : 1;

    const oa = isStayOpen(a) ? 0 : 1;
    const ob = isStayOpen(b) ? 0 : 1;
    if (oa !== ob) return oa - ob;

    const sa = String(a && a.fecha_salida ? a.fecha_salida : '');
    const sb = String(b && b.fecha_salida ? b.fecha_salida : '');
    if (sa !== sb) return sa > sb ? -1 : 1;

    const ca = String(a && a.created_at ? a.created_at : '');
    const cb = String(b && b.created_at ? b.created_at : '');
    if (ca !== cb) return ca > cb ? -1 : 1;

    const ua = String(a && a.updated_at ? a.updated_at : '');
    const ub = String(b && b.updated_at ? b.updated_at : '');
    if (ua !== ub) return ua > ub ? -1 : 1;

    const ia = String(a && a.id ? a.id : '');
    const ib = String(b && b.id ? b.id : '');
    if (ia !== ib) return ia > ib ? -1 : 1;
    return 0;
  }

  function buildHistorialFilterOptions() {
    const estancias = state.estancias.filter((e) => e && e.deleted !== true);

    // Opciones de potrero: activos + los referenciados aunque hayan sido eliminados lógicamente
    const potreroOptionsList = [];
    const potSeen = new Set();
    const pushPotOption = (id) => {
      if (!id || potSeen.has(id)) return;
      potSeen.add(id);
      const info = getPotreroDisplayInfo(id);
      potreroOptionsList.push({
        id,
        nombre: info.nombre,
        deleted: info.deleted
      });
    };
    state.potreros.forEach((p) => { if (p && p.id) pushPotOption(p.id); });
    estancias.forEach((e) => { if (e && e.potrero_id) pushPotOption(e.potrero_id); });
    potreroOptionsList.sort((a, b) => compareNombreES(a.nombre, b.nombre));

    // Opciones de lote desde el historial + lotes disponibles
    const lotesSeen = new Set();
    const loteOptionsList = [];
    const pushLoteOpt = (raw) => {
      const clean = String(raw || '').trim();
      if (!isValidLoteName(clean)) return;
      const key = normalizeText(clean);
      if (lotesSeen.has(key)) return;
      lotesSeen.add(key);
      loteOptionsList.push(clean);
    };
    estancias.forEach((e) => { if (e && e.lote) pushLoteOpt(e.lote); });
    getAvailableLotes().forEach(pushLoteOpt);
    loteOptionsList.sort(compareNombreES);

    return { estancias, potreroOptionsList, loteOptionsList };
  }

  function syncValidHistorialFilters(optionsObj) {
    const opts = optionsObj || buildHistorialFilterOptions();
    if (state.histFilterPotreroId && state.histFilterPotreroId !== 'Todos') {
      const hasPot = opts.potreroOptionsList.some((p) => p.id === state.histFilterPotreroId);
      if (!hasPot) {
        state.histFilterPotreroId = 'Todos';
      }
    } else {
      state.histFilterPotreroId = 'Todos';
    }

    if (state.histFilterLote && state.histFilterLote !== 'Todos') {
      const targetKey = normalizeText(state.histFilterLote);
      const hasLote = Boolean(targetKey) && opts.loteOptionsList.some((l) => normalizeText(l) === targetKey);
      if (!hasLote) {
        state.histFilterLote = 'Todos';
      }
    } else {
      state.histFilterLote = 'Todos';
    }

    return opts;
  }

  function renderHistorialTabHTML(todayISO) {
    const opts = syncValidHistorialFilters();
    const estancias = opts.estancias;
    const potreroOptionsList = opts.potreroOptionsList;
    const loteOptionsList = opts.loteOptionsList;

    const filterPotrero = state.histFilterPotreroId || 'Todos';
    const filterLote = state.histFilterLote || 'Todos';
    const filterLoteKey = filterLote !== 'Todos' ? normalizeText(filterLote) : '';

    const filtered = estancias
      .filter((e) => {
        if (filterPotrero !== 'Todos' && e.potrero_id !== filterPotrero) return false;
        if (filterLoteKey && normalizeText(e.lote) !== filterLoteKey) return false;
        return true;
      })
      .sort(compareEstanciaDesc);

    const visible = filtered.slice(0, state.histVisibleLimit);
    const hasMore = filtered.length > visible.length;

    const potSelectOptions = [
      `<option value="Todos"${filterPotrero === 'Todos' ? ' selected' : ''}>Todos los potreros</option>`,
      ...potreroOptionsList.map((p) => {
        const suffix = p.deleted ? ' (eliminado)' : '';
        return `<option value="${esc(p.id)}"${filterPotrero === p.id ? ' selected' : ''}>${esc(p.nombre + suffix)}</option>`;
      })
    ].join('');

    const loteSelectOptions = [
      `<option value="Todos"${filterLote === 'Todos' ? ' selected' : ''}>Todos los lotes</option>`,
      ...loteOptionsList.map((l) => (
        `<option value="${esc(l)}"${filterLoteKey && normalizeText(l) === filterLoteKey ? ' selected' : ''}>${esc(l)}</option>`
      ))
    ].join('');

    const exitPanelHTML = state.activePanel === 'exit' ? renderExitPanelHTML(todayISO) : '';

    const listHTML = visible.length === 0
      ? `
        <div class="field-card empty-state">
          <h2 class="empty-state__title">Sin movimientos registrados</h2>
          <p class="empty-state__desc">Use "Mover lote" en la pestaña Potreros para comenzar a registrar rotaciones.</p>
        </div>
      `
      : visible.map((ev) => {
        const potInfo = getPotreroDisplayInfo(ev.potrero_id);
        const open = isStayOpen(ev);
        const endRef = open ? todayISO : String(ev.fecha_salida || '').trim();
        const durDays = diffCalendarDays(ev.fecha_entrada, endRef);

        return `
          <article class="field-card potreros-history-item">
            <div class="potreros-history-item__head">
              <div>
                <div class="potreros-history-item__top">
                  <strong>${esc(potInfo.nombre)}${potInfo.deleted ? ' <span class="potreros-deleted-tag">(eliminado)</span>' : ''}</strong>
                  <span class="meta-pill meta-pill--cat">${esc(ev.lote || 'Sin lote')}</span>
                  ${open
                    ? '<span class="repro-pill repro-pill--info">En curso</span>'
                    : '<span class="repro-pill repro-pill--muted">Cerrada</span>'}
                </div>
                <div class="potreros-history-item__meta">
                  <span>Entrada: ${esc(formatDateDisplay(ev.fecha_entrada))}</span>
                  ·
                  <span>Salida: ${open ? 'En curso' : esc(formatDateDisplay(ev.fecha_salida))}</span>
                  ·
                  <span>Duración: <strong>${esc(formatDiasDuracion(durDays))}</strong></span>
                </div>
              </div>
              <div class="potreros-history-item__actions no-print">
                ${open ? `
                  <button
                    type="button"
                    class="btn btn--earth btn--sm"
                    data-action="open-exit"
                    data-estancia-id="${esc(ev.id)}"
                    ${state.isDeleting || state.isSaving ? ' disabled' : ''}
                  >Sacar lote</button>
                ` : ''}
                <button
                  type="button"
                  class="btn btn--danger-outline btn--sm"
                  data-action="delete-estancia"
                  data-estancia-id="${esc(ev.id)}"
                  ${state.isDeleting || state.isSaving ? ' disabled' : ''}
                >Eliminar</button>
              </div>
            </div>
            ${ev.notas ? `<p class="potreros-history-item__notes">${esc(ev.notas)}</p>` : ''}
          </article>
        `;
      }).join('');

    return `
      ${exitPanelHTML}

      <section class="field-card potreros-filters-card no-print" aria-label="Filtros del historial">
        <div class="form-grid form-grid--two">
          <div class="form-field">
            <label class="form-label" for="ph-filter-potrero">Potrero</label>
            <select id="ph-filter-potrero" class="form-input form-select">${potSelectOptions}</select>
          </div>
          <div class="form-field">
            <label class="form-label" for="ph-filter-lote">Lote</label>
            <select id="ph-filter-lote" class="form-input form-select">${loteSelectOptions}</select>
          </div>
        </div>
        <p class="form-hint" style="margin:8px 0 0;">Mostrando ${visible.length} de ${filtered.length} ${filtered.length === 1 ? 'estancia' : 'estancias'}.</p>
      </section>

      <div class="potreros-list">
        ${listHTML}
      </div>

      ${hasMore ? `
        <div class="btn-row no-print" style="justify-content:center;margin-top:12px;">
          <button type="button" class="btn btn--secondary btn--sm" data-action="ph-load-more">Mostrar más registros</button>
        </div>
      ` : ''}
    `;
  }

  function renderMainPotrerosView() {
    const todayISO = getTodayLocalISO();
    const activeTab = POTREROS_TABS.some((t) => t.id === state.activeTab) ? state.activeTab : 'potreros';
    const derived = getCurrentDerived(todayISO);

    const tabsHTML = POTREROS_TABS.map((t) => {
      const isActive = t.id === activeTab;
      return `
        <button
          type="button"
          class="ficha-tab${isActive ? ' is-active' : ''}"
          role="tab"
          aria-selected="${isActive ? 'true' : 'false'}"
          data-potreros-tab="${esc(t.id)}"
        >
          <span>${esc(t.label)}</span>
        </button>
      `;
    }).join('');

    const bodyHTML = activeTab === 'historial'
      ? renderHistorialTabHTML(todayISO)
      : renderPotrerosTabHTML(derived, todayISO);

    return `
      <header class="view-header">
        <span class="view-header__kicker">Manejo y Sanidad</span>
        <h1 class="view-header__title">Rotación de potreros</h1>
        <p class="view-header__desc">Estado actual de ocupación, días de descanso y movimientos de lotes.</p>
      </header>

      <div class="ficha-tabs-wrap potreros-tabs-wrap no-print">
        <div class="ficha-tabs" role="tablist" aria-label="Secciones de potreros">
          ${tabsHTML}
        </div>
      </div>

      ${state.notice ? `<div class="status-banner status-banner--ok" role="status" style="margin-top:0;margin-bottom:12px;">${esc(state.notice)}</div>` : ''}
      ${state.error ? `<div class="status-banner status-banner--error" role="alert" style="margin-top:0;margin-bottom:12px;">${esc(state.error)}</div>` : ''}

      <section id="potreros-tab-panel" role="tabpanel" aria-live="polite">
        ${bodyHTML}
      </section>
    `;
  }

  /* ========================================================================
     Cambio de Sub-pestañas y Eventos del DOM
     ======================================================================== */

  function requestTabChange(tabId) {
    const nextTab = POTREROS_TABS.some((t) => t.id === tabId) ? tabId : 'potreros';
    if (state.activeTab === nextTab) return;

    const applySwitch = () => {
      closePanelInternal();
      state.activeTab = nextTab;
      state.error = '';
      state.notice = '';
      if (nextTab === 'historial') {
        state.histVisibleLimit = HISTORY_PAGE_SIZE;
      }
      host.rerenderCurrentView(true);
    };

    if (hasUnsavedChanges()) {
      host.openConfirmModal({
        pushHistory: true,
        unwindBeforeLeave: true,
        title: 'Cambios sin guardar',
        message: 'Tiene datos sin guardar en el formulario actual. ¿Desea descartarlos para cambiar de pestaña?',
        stayLabel: 'Seguir editando',
        leaveLabel: 'Descartar',
        onLeave: applySwitch
      });
      return;
    }

    applySwitch();
  }

  function runWithDirtyGuard(nextAction, message) {
    if (hasUnsavedChanges()) {
      host.openConfirmModal({
        pushHistory: true,
        unwindBeforeLeave: true,
        title: 'Cambios sin guardar',
        message: message || 'Tiene datos sin guardar en el formulario actual. ¿Desea descartarlos?',
        stayLabel: 'Seguir editando',
        leaveLabel: 'Descartar',
        onLeave: nextAction
      });
      return;
    }
    nextAction();
  }

  function handleMoveFormSubmit(formEl) {
    if (state.isSaving) return;
    syncDraftFromPanelForm(formEl);
    const draftCopy = Object.assign({}, state.panelDraft);
    const todayISO = getTodayLocalISO();
    const plan = planMoveLote({
      lote: draftCopy.lote,
      potreroDestinoId: draftCopy.potrero_destino_id,
      fecha: draftCopy.fecha,
      notas: draftCopy.notas,
      records: getCombinedActiveRecords(),
      todayISO
    });

    if (!plan.ok) {
      state.panelError = plan.error;
      host.rerenderCurrentView(false);
      return;
    }

    if (plan.requiresConfirm) {
      const warnText = plan.warnings.map((w) => w.message).join(' ');
      host.openConfirmModal({
        pushHistory: true,
        unwindBeforeLeave: true,
        title: 'Confirmar movimiento',
        message: `${warnText} ¿Desea mover el lote "${draftCopy.lote}" a "${plan.potreroDestino.nombre}" de todos modos?`,
        stayLabel: 'Cancelar',
        leaveLabel: 'Mover lote',
        onLeave: () => {
          executeMoveLote(draftCopy, { confirmed: true, todayISO });
        }
      });
      return;
    }

    executeMoveLote(draftCopy, { confirmed: true, todayISO });
  }

  function resetOutletListeners() {
    clearExitFocusTimer();
    if (searchDebounceTimer) {
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
    }
    if (delegatedOutletEl) {
      if (activeOutletClick) delegatedOutletEl.removeEventListener('click', activeOutletClick);
      if (activeOutletChange) delegatedOutletEl.removeEventListener('change', activeOutletChange);
      if (activeOutletInput) delegatedOutletEl.removeEventListener('input', activeOutletInput);
      if (activeOutletSubmit) delegatedOutletEl.removeEventListener('submit', activeOutletSubmit);
    }
    delegatedOutletEl = null;
    activeOutletClick = null;
    activeOutletChange = null;
    activeOutletInput = null;
    activeOutletSubmit = null;
  }

  function updateMoveDynamicHints() {
    if (state.activePanel !== 'move' || !state.panelDraft) return;
    const todayISO = getTodayLocalISO();
    const derived = getCurrentDerived(todayISO);
    const infoEl = document.getElementById('pot-move-lote-info');
    if (infoEl) {
      infoEl.innerHTML = buildMoveLotInfoHTML(state.panelDraft.lote, derived);
    }
    const warnEl = document.getElementById('pot-move-warning-slot');
    if (warnEl) {
      warnEl.innerHTML = buildMoveWarningHTML(state.panelDraft, todayISO);
    }
  }

  /* ========================================================================
     Contrato del Enrutador (app.js)
     ======================================================================== */

  function init(hostApi) {
    if (hostApi && typeof hostApi === 'object') {
      host = Object.assign({}, host, hostApi);
    }
  }

  function match(viewName) {
    return viewName === 'manejo-potreros';
  }

  function onBeforeEnter() {
    state.error = '';
    state.notice = '';
    state.panelError = '';
  }

  function renderView(_viewName, _params, outletArg) {
    const outlet = outletArg || (typeof document !== 'undefined' ? document.getElementById('view-outlet') : null);
    if (!outlet) return;
    state.activeView = 'manejo-potreros';

    if (!state.loaded) {
      const reqSession = state.viewSession;
      outlet.innerHTML = `
        <header class="view-header">
          <span class="view-header__kicker">Manejo y Sanidad</span>
          <h1 class="view-header__title">Rotación de potreros</h1>
        </header>
        <div class="field-card"><p class="form-hint" style="margin:0;">Cargando potreros…</p></div>
      `;
      ensureLoaded()
        .then(() => {
          if (canRerenderCurrent(reqSession)) {
            host.rerenderCurrentView(false);
          }
        })
        .catch((err) => host.reportError(err, 'Error cargando potreros'));
      return;
    }

    outlet.innerHTML = renderMainPotrerosView();
  }

  function bindViewEvents(_viewName, _params, outletArg) {
    const outlet = outletArg || (typeof document !== 'undefined' ? document.getElementById('view-outlet') : null);
    if (!outlet) return;
    resetOutletListeners();
    delegatedOutletEl = outlet;

    activeOutletInput = (event) => {
      if (event.target.id === 'potreros-search-input') {
        state.searchQuery = event.target.value;
        if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
        const reqSession = state.viewSession;
        searchDebounceTimer = setTimeout(() => {
          if (!canRerenderCurrent(reqSession)) return;
          const listEl = document.getElementById('potreros-cards-list');
          if (listEl) {
            listEl.innerHTML = renderPotrerosListHTML(getCurrentDerived(getTodayLocalISO()));
          }
        }, 120);
        return;
      }

      const formEl = event.target.closest('#potreros-potrero-form, #potreros-move-form, #potreros-exit-form');
      if (formEl) {
        syncDraftFromPanelForm(formEl);
        state.panelError = '';
        if (formEl.id === 'potreros-move-form') {
          updateMoveDynamicHints();
        }
      }
    };

    activeOutletChange = (event) => {
      if (event.target.id === 'ph-filter-potrero') {
        state.histFilterPotreroId = event.target.value || 'Todos';
        state.histVisibleLimit = HISTORY_PAGE_SIZE;
        host.rerenderCurrentView(false);
        return;
      }

      if (event.target.id === 'ph-filter-lote') {
        state.histFilterLote = event.target.value || 'Todos';
        state.histVisibleLimit = HISTORY_PAGE_SIZE;
        host.rerenderCurrentView(false);
        return;
      }

      const formEl = event.target.closest('#potreros-potrero-form, #potreros-move-form, #potreros-exit-form');
      if (formEl) {
        syncDraftFromPanelForm(formEl);
        state.panelError = '';
        if (formEl.id === 'potreros-move-form') {
          updateMoveDynamicHints();
        }
      }
    };

    activeOutletSubmit = (event) => {
      const formEl = event.target.closest('#potreros-potrero-form, #potreros-move-form, #potreros-exit-form');
      if (!formEl) return;
      event.preventDefault();

      if (formEl.id === 'potreros-potrero-form') {
        syncDraftFromPanelForm(formEl);
        executeSavePotrero(Object.assign({}, state.panelDraft), state.editingPotreroId);
      } else if (formEl.id === 'potreros-move-form') {
        handleMoveFormSubmit(formEl);
      } else if (formEl.id === 'potreros-exit-form') {
        syncDraftFromPanelForm(formEl);
        executeCloseEstancia(state.exitingEstanciaId, Object.assign({}, state.panelDraft));
      }
    };

    activeOutletClick = (event) => {
      const tabBtn = event.target.closest('[data-potreros-tab]');
      if (tabBtn) {
        const nextTab = tabBtn.getAttribute('data-potreros-tab');
        if (nextTab) requestTabChange(nextTab);
        return;
      }

      const filterBtn = event.target.closest('[data-status-filter]');
      if (filterBtn) {
        const nextFilter = filterBtn.getAttribute('data-status-filter') || 'Todos';
        state.statusFilter = state.statusFilter === nextFilter ? 'Todos' : nextFilter;
        host.rerenderCurrentView(false);
        return;
      }

      if (event.target.closest('[data-action="clear-potrero-filters"]')) {
        state.statusFilter = 'Todos';
        state.searchQuery = '';
        host.rerenderCurrentView(false);
        return;
      }

      if (event.target.closest('[data-action="open-new-potrero"]')) {
        if (state.isSaving || state.isDeleting) return;
        runWithDirtyGuard(() => {
          openNewPotreroPanel();
          host.rerenderCurrentView(false);
          const input = document.getElementById('pot-form-nombre');
          if (input && typeof input.focus === 'function') input.focus();
        });
        return;
      }

      if (event.target.closest('[data-action="open-move-panel"]')) {
        if (state.isSaving || state.isDeleting) return;
        runWithDirtyGuard(() => {
          openMovePanel('');
          host.rerenderCurrentView(false);
        });
        return;
      }

      if (event.target.closest('[data-action="close-panel"]')) {
        if (state.isSaving) return;
        runWithDirtyGuard(() => {
          closePanelInternal();
          host.rerenderCurrentView(false);
        });
        return;
      }

      const editBtn = event.target.closest('[data-action="edit-potrero"]');
      if (editBtn) {
        if (state.isSaving || state.isDeleting) return;
        const potId = editBtn.getAttribute('data-potrero-id');
        if (!potId) return;
        runWithDirtyGuard(() => {
          openEditPotreroPanel(potId);
          host.rerenderCurrentView(false);
          const input = document.getElementById('pot-form-nombre');
          if (input && typeof input.focus === 'function') input.focus();
        });
        return;
      }

      const exitBtn = event.target.closest('[data-action="open-exit"]');
      if (exitBtn) {
        if (state.isSaving || state.isDeleting) return;
        const estId = exitBtn.getAttribute('data-estancia-id');
        if (!estId) return;
        runWithDirtyGuard(() => {
          openExitPanel(estId);
          host.rerenderCurrentView(false);
          focusExitForm();
        });
        return;
      }

      const mantBtn = event.target.closest('[data-action="toggle-mant"]');
      if (mantBtn) {
        if (state.isSaving || state.isDeleting) return;
        const potId = mantBtn.getAttribute('data-potrero-id');
        if (potId) executeToggleMaintenance(potId);
        return;
      }

      const delPotBtn = event.target.closest('[data-action="delete-potrero"]');
      if (delPotBtn) {
        if (state.isDeleting || state.isSaving) return;
        const potId = delPotBtn.getAttribute('data-potrero-id');
        if (!potId) return;
        const guard = canDeletePotrero(potId, getCombinedActiveRecords());
        if (!guard.allowed) {
          state.error = guard.error;
          state.notice = '';
          host.showToast(guard.error);
          host.rerenderCurrentView(false);
          return;
        }
        const target = state.potreros.find((p) => p && p.id === potId && p.deleted !== true);
        if (!target) return;
        host.openConfirmModal({
          pushHistory: true,
          unwindBeforeLeave: true,
          title: 'Eliminar potrero',
          message: `¿Desea eliminar el potrero "${target.nombre}"? Su historial pasado se conservará.`,
          stayLabel: 'Cancelar',
          leaveLabel: 'Eliminar',
          onLeave: () => {
            executeDeletePotrero(potId);
          }
        });
        return;
      }

      if (event.target.closest('[data-action="ph-load-more"]')) {
        state.histVisibleLimit += HISTORY_PAGE_SIZE;
        host.rerenderCurrentView(false);
        return;
      }

      const delEstBtn = event.target.closest('[data-action="delete-estancia"]');
      if (delEstBtn) {
        if (state.isDeleting || state.isSaving) return;
        const estId = delEstBtn.getAttribute('data-estancia-id');
        if (!estId) return;
        const target = state.estancias.find((e) => e && e.id === estId && e.deleted !== true);
        if (!target) return;
        const potInfo = getPotreroDisplayInfo(target.potrero_id);
        host.openConfirmModal({
          pushHistory: true,
          unwindBeforeLeave: true,
          title: 'Eliminar estancia',
          message: `¿Desea eliminar del historial la estancia de "${target.lote}" en "${potInfo.nombre}"?`,
          stayLabel: 'Cancelar',
          leaveLabel: 'Eliminar',
          onLeave: () => {
            executeDeleteEstancia(estId);
          }
        });
      }
    };

    outlet.addEventListener('input', activeOutletInput);
    outlet.addEventListener('change', activeOutletChange);
    outlet.addEventListener('submit', activeOutletSubmit);
    outlet.addEventListener('click', activeOutletClick);
  }

  function teardown() {
    state.viewSession += 1;
    clearExitFocusTimer();
    resetOutletListeners();
    state.activeView = null;
  }

  global.CG_POTREROS = Object.freeze({
    id: 'potreros',
    match,
    init,
    bootstrap: ensureLoaded,
    onBeforeEnter,
    onAfterDataSync: reloadFromDB,
    renderView,
    bindViewEvents,
    teardown,
    hasUnsavedChanges,
    discardUnsavedChanges,
    reloadFromDB,

    // Funciones puras y auxiliares exportadas para pruebas
    normalizeText,
    getTodayLocalISO,
    parseCalendarDateParts,
    diffCalendarDays,
    parseHectareas,
    validateHectareasInput,
    formatHectareas,
    formatDiasOcupacion,
    derivePotrerosState,
    validatePotreroDraft,
    planMoveLote,
    planCloseEstancia,
    canDeletePotrero,

    // Acciones operativas y diagnóstico de banderas
    executeSavePotrero,
    executeToggleMaintenance,
    executeMoveLote,
    executeCloseEstancia,
    executeDeletePotrero,
    executeDeleteEstancia,
    getOperationFlags,
    getPotreroDisplayInfo,
    getAvailableLotes,
    openNewPotreroPanel,
    openEditPotreroPanel,
    openMovePanel,
    openExitPanel,
    getActiveTab: () => state.activeTab,
    setActiveTab: (tabId) => {
      state.activeTab = POTREROS_TABS.some((t) => t.id === tabId) ? tabId : 'potreros';
    },
    getHistorialFilters: () => ({
      potreroId: state.histFilterPotreroId,
      lote: state.histFilterLote
    }),
    setHistorialFilters: (opts) => {
      if (!opts || typeof opts !== 'object') return;
      if (typeof opts.potreroId === 'string') state.histFilterPotreroId = opts.potreroId;
      if (typeof opts.lote === 'string') state.histFilterLote = opts.lote;
    },
    syncValidHistorialFilters,
    renderHistorialTabHTML
  });
})(window);
